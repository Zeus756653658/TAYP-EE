import os
import json
import zipfile
import io
from pathlib import Path
from datetime import datetime
from typing import Dict, Any, List, Optional
import requests
from requests.adapters import HTTPAdapter
from backend.config import DATA_DIR, BACKUP_DIR, update_env_file

# Shared HTTP Keep-Alive session for Supabase (eliminates repeated TCP/TLS handshakes)
_http_session = requests.Session()
_adapter = HTTPAdapter(pool_connections=20, pool_maxsize=20)
_http_session.mount("https://", _adapter)
_http_session.mount("http://", _adapter)

# Runtime status cache (secrets are always loaded from .env / os.environ, never stored in code/JSON)
_cloud_status_cache: Dict[str, Any] = {
    "checked_url": None,
    "checked_key": None,
    "is_connected": False,
    "tables_created": False,
    "last_synced": None,
    "error": None,
    "message": ""
}

def get_cloud_config(force_check: bool = False) -> Dict[str, Any]:
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    key = os.getenv("SUPABASE_KEY", "").strip()

    if not url or not key:
        return {
            "supabase_url": url,
            "supabase_key": "",
            "is_connected": False,
            "tables_created": False,
            "last_synced": None,
            "error": None,
            "message": "Configure SUPABASE_URL and SUPABASE_KEY in .env"
        }

    # Test once per credential pair (or when forced)
    if force_check or _cloud_status_cache["checked_url"] != url or _cloud_status_cache["checked_key"] != key:
        status = test_cloud_connection(url, key)
        _cloud_status_cache.update({
            "checked_url": url,
            "checked_key": key,
            "is_connected": status.get("connected", False),
            "tables_created": status.get("tables_created", False),
            "last_synced": datetime.now().isoformat() if status.get("connected") else None,
            "error": status.get("error", None),
            "message": status.get("message", "")
        })

    return {
        "supabase_url": url,
        "supabase_key": key,
        "is_connected": _cloud_status_cache["is_connected"],
        "tables_created": _cloud_status_cache["tables_created"],
        "last_synced": _cloud_status_cache["last_synced"],
        "error": _cloud_status_cache["error"],
        "message": _cloud_status_cache["message"]
    }

def save_cloud_config(url: str, key: str) -> Dict[str, Any]:
    url = url.strip().rstrip("/")
    key = key.strip()
    update_env_file({
        "SUPABASE_URL": url,
        "SUPABASE_KEY": key
    })
    return get_cloud_config(force_check=True)

def test_cloud_connection(url: str, key: str) -> Dict[str, Any]:
    if not url or not key:
        return {"connected": False, "tables_created": False, "error": "Supabase URL and API Key are required."}
    try:
        headers = {
            "apikey": key,
            "Authorization": f"Bearer {key}"
        }
        res = _http_session.get(f"{url}/rest/v1/", headers=headers, timeout=6)
        if res.status_code not in (200, 204):
            return {
                "connected": False, 
                "tables_created": False, 
                "error": f"Cloud returned status {res.status_code}: {res.text[:120]}"
            }

        # Check if tables exist
        t_res = _http_session.get(f"{url}/rest/v1/products?select=id&limit=1", headers=headers, timeout=6)
        if t_res.status_code == 200:
            return {
                "connected": True,
                "tables_created": True,
                "message": "Supabase connected and database tables verified!"
            }
        else:
            return {
                "connected": True,
                "tables_created": False,
                "message": "Supabase connected successfully! However, SQL tables have not been created yet. Please execute backend/schema.sql in Supabase SQL Editor."
            }
    except Exception as e:
        return {"connected": False, "tables_created": False, "error": str(e)}

# Cloud REST Helper
def _cloud_headers(key: str) -> Dict[str, str]:
    return {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Prefer": "return=representation"
    }

def cloud_fetch_setting(key: str) -> Optional[Any]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return None
    try:
        url = f"{conf['supabase_url']}/rest/v1/settings?key=eq.{key}&select=data"
        res = _http_session.get(url, headers=_cloud_headers(conf['supabase_key']), timeout=6)
        if res.status_code == 200:
            rows = res.json()
            if isinstance(rows, list) and len(rows) > 0:
                return rows[0].get("data")
    except Exception as e:
        print(f"[Cloud Setting Error] Failed to fetch setting {key}: {e}")
    return None

def cloud_save_setting(key: str, data: Any) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return False
    try:
        url = f"{conf['supabase_url']}/rest/v1/settings"
        headers = _cloud_headers(conf['supabase_key'])
        headers["Prefer"] = "resolution=merge-duplicates"
        res = _http_session.post(url, headers=headers, json={"key": key, "data": data}, timeout=6)
        return res.status_code in (200, 201)
    except Exception as e:
        print(f"[Cloud Setting Error] Failed to save setting {key}: {e}")
    return False

def cloud_fetch_table(table: str) -> Optional[List[Dict[str, Any]]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url") or not conf.get("tables_created"):
        return None
    try:
        url = f"{conf['supabase_url']}/rest/v1/{table}?select=*"
        res = _http_session.get(url, headers=_cloud_headers(conf['supabase_key']), timeout=6)
        if res.status_code == 200:
            return res.json()
    except Exception as e:
        print(f"[Cloud Error] Failed to fetch {table}: {e}")
    return None

def cloud_insert_record(table: str, data: Dict[str, Any]) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url") or not conf.get("tables_created"):
        return False
    try:
        url = f"{conf['supabase_url']}/rest/v1/{table}"
        res = _http_session.post(url, headers=_cloud_headers(conf['supabase_key']), json=data, timeout=6)
        return res.status_code in (200, 201)
    except Exception as e:
        print(f"[Cloud Error] Failed to insert into {table}: {e}")
        return False

def cloud_update_record(table: str, id_col: str, id_val: Any, data: Dict[str, Any]) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url") or not conf.get("tables_created"):
        return False
    try:
        url = f"{conf['supabase_url']}/rest/v1/{table}?{id_col}=eq.{id_val}"
        res = _http_session.patch(url, headers=_cloud_headers(conf['supabase_key']), json=data, timeout=6)
        return res.status_code in (200, 204)
    except Exception as e:
        print(f"[Cloud Error] Failed to update {table}: {e}")
        return False

def cloud_delete_record(table: str, id_col: str, id_val: Any) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url") or not conf.get("tables_created"):
        return False
    try:
        url = f"{conf['supabase_url']}/rest/v1/{table}?{id_col}=eq.{id_val}"
        res = _http_session.delete(url, headers=_cloud_headers(conf['supabase_key']), timeout=6)
        return res.status_code in (200, 204)
    except Exception as e:
        print(f"[Cloud Error] Failed to delete from {table}: {e}")
        return False


def cloud_whatsapp_table_ready() -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return False
    try:
        headers = _cloud_headers(conf["supabase_key"])
        queue_res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=headers,
            params={"select": "id", "limit": "1"},
            timeout=6
        )
        credentials_res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_credentials",
            headers=headers,
            params={"select": "credential_id", "limit": "1"},
            timeout=6
        )
        return queue_res.status_code == 200 and credentials_res.status_code == 200
    except Exception as e:
        print(f"[Cloud Error] WhatsApp queue check failed: {e}")
        return False


def cloud_fetch_whatsapp_secrets() -> Optional[Dict[str, Any]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return None
    try:
        res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_credentials",
            headers=_cloud_headers(conf["supabase_key"]),
            params={
                "credential_id": "eq.primary",
                "select": "access_token,app_secret,verify_token",
                "limit": "1",
            },
            timeout=6
        )
        rows = res.json() if res.status_code == 200 else []
        return rows[0] if isinstance(rows, list) and rows else None
    except Exception:
        print("[Cloud Error] WhatsApp credential lookup failed.")
        return None


def cloud_save_whatsapp_secrets(secrets: Dict[str, Any]) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return False
    try:
        headers = _cloud_headers(conf["supabase_key"])
        headers["Prefer"] = "resolution=merge-duplicates,return=representation"
        res = _http_session.post(
            f"{conf['supabase_url']}/rest/v1/whatsapp_credentials",
            headers=headers,
            params={"on_conflict": "credential_id"},
            json={
                "credential_id": "primary",
                "access_token": secrets.get("access_token") or None,
                "app_secret": secrets.get("app_secret") or None,
                "verify_token": secrets.get("verify_token") or None,
                "updated_at": datetime.now().isoformat(),
            },
            timeout=8
        )
        return res.status_code in (200, 201)
    except Exception:
        print("[Cloud Error] WhatsApp credential update failed.")
        return False


def cloud_enqueue_whatsapp_job(job: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return None
    try:
        url = f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs"
        headers = _cloud_headers(conf["supabase_key"])
        headers["Prefer"] = "resolution=ignore-duplicates,return=representation"
        res = _http_session.post(
            url,
            headers=headers,
            params={"on_conflict": "idempotency_key"},
            json=job,
            timeout=8
        )
        if res.status_code not in (200, 201):
            return None
        rows = res.json()
        if isinstance(rows, list) and rows:
            return rows[0]
        existing = _http_session.get(
            url,
            headers=_cloud_headers(conf["supabase_key"]),
            params={"idempotency_key": f"eq.{job['idempotency_key']}", "select": "*", "limit": "1"},
            timeout=6
        )
        existing_rows = existing.json() if existing.status_code == 200 else []
        return existing_rows[0] if isinstance(existing_rows, list) and existing_rows else None
    except Exception as e:
        print(f"[Cloud Error] WhatsApp enqueue failed: {e}")
        return None


def cloud_get_whatsapp_jobs(
    limit: int = 100,
    status: Optional[str] = None,
    due_before: Optional[str] = None
) -> Optional[List[Dict[str, Any]]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return None
    try:
        params: Dict[str, Any] = {
            "select": "*",
            "order": "created_at.desc",
            "limit": str(max(1, min(limit, 500)))
        }
        if status:
            params["status"] = f"eq.{status}"
        if due_before:
            params["status"] = "in.(queued,retry)"
            params["next_attempt_at"] = f"lte.{due_before}"
            params["order"] = "next_attempt_at.asc"
        res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=_cloud_headers(conf["supabase_key"]),
            params=params,
            timeout=8
        )
        if res.status_code == 200:
            rows = res.json()
            return rows if isinstance(rows, list) else None
        return None
    except Exception as e:
        print(f"[Cloud Error] WhatsApp job lookup failed: {e}")
        return None


def cloud_update_whatsapp_job(job_id: str, fields: Dict[str, Any]) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return False
    try:
        res = _http_session.patch(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=_cloud_headers(conf["supabase_key"]),
            params={"id": f"eq.{job_id}"},
            json=fields,
            timeout=8
        )
        return res.status_code in (200, 204)
    except Exception as e:
        print(f"[Cloud Error] WhatsApp job update failed: {e}")
        return False


def cloud_claim_whatsapp_job(job_id: str, attempt_count: int, updated_at: str) -> bool:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return False
    try:
        res = _http_session.patch(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=_cloud_headers(conf["supabase_key"]),
            params={"id": f"eq.{job_id}", "status": "in.(queued,retry)"},
            json={
                "status": "sending",
                "attempt_count": attempt_count,
                "updated_at": updated_at,
                "last_error": None,
            },
            timeout=8
        )
        if res.status_code not in (200, 204):
            return False
        if res.status_code == 204:
            return True
        rows = res.json()
        return isinstance(rows, list) and bool(rows)
    except Exception as e:
        print(f"[Cloud Error] WhatsApp job claim failed: {e}")
        return False


def cloud_find_whatsapp_job(provider_message_id: str) -> Optional[Dict[str, Any]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        raise RuntimeError("Supabase WhatsApp queue is unavailable.")
    try:
        res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=_cloud_headers(conf["supabase_key"]),
            params={"provider_message_id": f"eq.{provider_message_id}", "select": "*", "limit": "1"},
            timeout=6
        )
        if res.status_code != 200:
            raise RuntimeError("Could not look up the WhatsApp delivery event.")
        rows = res.json()
        return rows[0] if isinstance(rows, list) and rows else None
    except requests.RequestException as e:
        print(f"[Cloud Error] WhatsApp webhook lookup failed: {type(e).__name__}")
        raise RuntimeError("Could not look up the WhatsApp delivery event.") from e


def cloud_get_whatsapp_job(job_id: str) -> Optional[Dict[str, Any]]:
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return None
    try:
        res = _http_session.get(
            f"{conf['supabase_url']}/rest/v1/whatsapp_dispatch_jobs",
            headers=_cloud_headers(conf["supabase_key"]),
            params={"id": f"eq.{job_id}", "select": "*", "limit": "1"},
            timeout=6
        )
        rows = res.json() if res.status_code == 200 else []
        return rows[0] if isinstance(rows, list) and rows else None
    except Exception as e:
        print(f"[Cloud Error] WhatsApp job lookup failed: {e}")
        return None

def push_all_local_to_cloud() -> Dict[str, Any]:
    """Uploads all local business JSON data to Supabase Cloud tables."""
    conf = get_cloud_config()
    if not conf.get("is_connected") or not conf.get("supabase_url"):
        return {"status": "error", "message": "Supabase is not connected"}
    
    url = conf["supabase_url"]
    headers = _cloud_headers(conf["supabase_key"])
    headers["Prefer"] = "resolution=merge-duplicates"

    tables_map = {
        "products": "products",
        "customers": "customers",
        "stock": "stock",
        "staff": "staff",
        "daily_expenses": "daily_expenses",
        "appointments": "appointments",
        "bills": "bills"
    }

    synced_counts = {}
    for local_file, cloud_table in tables_map.items():
        p = DATA_DIR / f"{local_file}.json"
        if p.exists():
            try:
                with open(p, "r", encoding="utf-8") as f:
                    records = json.load(f)
                if isinstance(records, list) and len(records) > 0:
                    payload = records
                    if cloud_table == "products":
                        payload = [
                            {
                                "id": p["id"],
                                "name": p["name"],
                                "category": p.get("category", "General"),
                                "type": p.get("type", "service"),
                                "price": float(p.get("price", 0.0)),
                                "cost_price": float(p.get("cost_price", 0.0)),
                                "duration_mins": int(p.get("duration_mins", 30)),
                                "barcode": str(p.get("barcode", "") or ""),
                                "commission_percent": float(p.get("commission_percent", 20.0)),
                                "tax_percent": float(p.get("tax_percent", 18.0))
                            }
                            for p in records if isinstance(p, dict) and "id" in p
                        ]
                    elif cloud_table == "staff":
                        payload = [
                            {
                                "id": s["id"],
                                "name": s["name"],
                                "role": s["role"],
                                "phone": s.get("phone", ""),
                                "base_commission": s.get("base_commission", 20.0),
                                "active": s.get("active", True)
                            }
                            for s in records if isinstance(s, dict) and "id" in s
                        ]
                    res = _http_session.post(f"{url}/rest/v1/{cloud_table}", headers=headers, json=payload, timeout=10)
                    synced_counts[cloud_table] = len(records) if res.status_code in (200, 201) else f"Error {res.status_code}"
            except Exception as e:
                synced_counts[cloud_table] = str(e)

    return {"status": "success", "synced": synced_counts}

# LOCAL DATA EXPORT: Creates a ZIP download from Server / Cloud tables
def export_cloud_backup_zip() -> Path:
    """Exports all current Cloud & Server business records into a local ZIP archive."""
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    zip_filename = f"cloud_data_backup_{timestamp}.zip"
    zip_path = BACKUP_DIR / zip_filename

    tables = [
        "bills", "products", "customers", "stock", "staff", 
        "daily_expenses", "appointments", "card_membership",
        "supplier_dealers", "supplier_payments", "shop_settings", "whatsapp_dispatch_jobs",
        "tax_settings", "upi_settings", "print_settings", "activity_log"
    ]

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zipf:
        for t in tables:
            data = None
            cloud_data = cloud_fetch_table(t)
            if cloud_data is not None:
                data = cloud_data
            else:
                local_file = DATA_DIR / f"{t}.json"
                if local_file.exists():
                    try:
                        with open(local_file, "r", encoding="utf-8") as f:
                            data = json.load(f)
                    except Exception:
                        data = []
                else:
                    data = []
            
            json_bytes = json.dumps(data, indent=2, ensure_ascii=False).encode("utf-8")
            zipf.writestr(f"{t}.json", json_bytes)

        manifest = {
            "system": "TAYP EE Web POS",
            "export_type": "Cloud Server Snapshot",
            "timestamp": datetime.now().isoformat(),
            "exported_tables": tables
        }
        zipf.writestr("manifest.json", json.dumps(manifest, indent=2))

    return zip_path
