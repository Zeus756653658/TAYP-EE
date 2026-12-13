import copy
import json
import shutil
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from backend.config import DATA_DIR, BACKUP_DIR
from backend.cloud_db import (
    cloud_fetch_table, 
    cloud_fetch_setting,
    cloud_save_setting,
    export_cloud_backup_zip,
    get_cloud_config,
    _http_session,
    _cloud_headers
)

_lock = threading.Lock()
_mem_cache: Dict[str, Tuple[float, Any]] = {}
_CACHE_TTL_SECONDS = 45.0


def invalidate_cache(table_name: Optional[str] = None) -> None:
    """Clears in-memory cache for a specific table or all tables."""
    with _lock:
        if table_name:
            _mem_cache.pop(table_name.replace(".json", ""), None)
        else:
            _mem_cache.clear()


def _sync_to_cloud_async(table_name: str, data: Any) -> None:
    """Pushes saved JSON data to Supabase Cloud in a background thread so API responses stay instant."""
    def _worker():
        try:
            conf = get_cloud_config()
            if not conf.get("is_connected"):
                return
            if table_name == "users":
                cloud_save_setting("registered_users", data)
            elif conf.get("tables_created"):
                url = conf["supabase_url"]
                headers = _cloud_headers(conf["supabase_key"])
                headers["Prefer"] = "resolution=merge-duplicates"
                _http_session.post(f"{url}/rest/v1/{table_name}", headers=headers, json=data, timeout=6)
        except Exception as e:
            print(f"[Cloud Sync Error] {table_name}: {e}")

    threading.Thread(target=_worker, daemon=True).start()


def get_file_path(filename: str) -> Path:
    if not filename.endswith(".json"):
        filename = f"{filename}.json"
    return DATA_DIR / filename

def load_json(filename: str, default: Any = None) -> Any:
    table_name = filename.replace(".json", "")

    # 0. Fast In-Memory TTL Cache (avoids repeated Supabase HTTP roundtrips)
    with _lock:
        cached = _mem_cache.get(table_name)
        if cached is not None:
            ts, cached_val = cached
            if (time.monotonic() - ts) < _CACHE_TTL_SECONDS:
                return copy.deepcopy(cached_val)

    path = get_file_path(filename)
    local_data = None
    if path.exists():
        try:
            with open(path, "r", encoding="utf-8") as f:
                local_data = json.load(f)
        except Exception as e:
            print(f"[DB Error] Failed to read {filename}: {e}")

    # 1. If Cloud is active, attempt to read from Cloud
    # Special Cloud Handling for Users (stored in Supabase 'settings' table under key='registered_users')
    if table_name == "users":
        cloud_users = cloud_fetch_setting("registered_users")
        if cloud_users is not None and isinstance(cloud_users, list) and len(cloud_users) > 0:
            save_json(filename, cloud_users, skip_cloud=True)
            return cloud_users
        if local_data is not None:
            with _lock:
                _mem_cache[table_name] = (time.monotonic(), copy.deepcopy(local_data))
            return local_data
        if default is not None:
            return default
        return []

    cloud_data = cloud_fetch_table(table_name)
    if cloud_data is not None:
        # Guard: Do not wipe non-empty local catalog/data if cloud table is brand-new & empty
        if isinstance(cloud_data, list) and len(cloud_data) == 0 and isinstance(local_data, list) and len(local_data) > 0:
            with _lock:
                _mem_cache[table_name] = (time.monotonic(), copy.deepcopy(local_data))
            return local_data

        # Merge local metadata attributes (like staff email) not in cloud schema
        if table_name == "staff" and isinstance(local_data, list):
            local_by_id = {s.get("id"): s for s in local_data if isinstance(s, dict) and "id" in s}
            for s in cloud_data:
                if isinstance(s, dict) and s.get("id") in local_by_id:
                    loc = local_by_id[s["id"]]
                    for k in ("email", "user_id", "enable_login", "login_role"):
                        if k in loc and (k not in s or not s.get(k)):
                            s[k] = loc[k]

        save_json(filename, cloud_data, skip_cloud=True)
        return cloud_data

    # 2. Local buffer fallback
    if local_data is not None:
        with _lock:
            _mem_cache[table_name] = (time.monotonic(), copy.deepcopy(local_data))
        return local_data
    if default is not None:
        save_json(filename, default, skip_cloud=True)
        return default
    return []

def save_json(filename: str, data: Any, skip_cloud: bool = False) -> bool:
    table_name = filename.replace(".json", "")
    with _lock:
        path = get_file_path(filename)
        temp_path = path.with_suffix(".tmp")
        try:
            with open(temp_path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
            temp_path.replace(path)
            _mem_cache[table_name] = (time.monotonic(), copy.deepcopy(data))
        except Exception as e:
            print(f"[DB Error] Failed to write {filename}: {e}")
            if temp_path.exists():
                temp_path.unlink()
            return False

    # Sync to Supabase Cloud asynchronously (non-blocking)
    if not skip_cloud:
        _sync_to_cloud_async(table_name, data)

    return True

def log_activity(action: str, details: str, user: str = "Admin") -> None:
    logs = load_json("activity_log", [])
    entry = {
        "timestamp": datetime.now().isoformat(),
        "user": user,
        "action": action,
        "details": details
    }
    logs.insert(0, entry)
    save_json("activity_log", logs[:500])


def log_crash(error_type: str, message: str, path: str = "", method: str = "INTERNAL",
              source: str = "backend", traceback_text: str = "", status_code: int = 500,
              context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    logs = load_json("crash_log", [])
    if not isinstance(logs, list):
        logs = []
    entry = {
        "timestamp": datetime.now().isoformat(),
        "source": source,
        "method": method,
        "path": path,
        "status_code": status_code,
        "error_type": error_type,
        "message": str(message)[:4000],
        "traceback": str(traceback_text)[:12000],
        "context": context or {}
    }
    logs.insert(0, entry)
    save_json("crash_log", logs[:500])
    log_activity("WEB_CRASH", f"{source} {status_code}: {error_type} — {path}", user="system")
    return entry

def create_full_backup(tag: str = "scheduled_5pm") -> str:
    """Exports full cloud/server data into a local ZIP backup."""
    zip_path = export_cloud_backup_zip()
    log_activity("SYSTEM_BACKUP", f"Created cloud data backup archive: {zip_path.name}")
    return str(zip_path)
