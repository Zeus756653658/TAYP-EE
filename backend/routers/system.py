import os
import hmac
import shutil
import traceback
from pathlib import Path
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from typing import Dict, Any, Optional
from datetime import datetime
from backend.config import (
    BACKUP_DIR, 
    DATA_DIR,
    APP_VERSION, 
    APP_VERSION_STAGE, 
    APP_BUILD, 
    APP_NAME, 
    SHOP_ID,
    SHOP_NAME,
    update_env_file
)
from backend.database import load_json, save_json, log_activity, log_crash
from backend.cloud_db import (
    get_cloud_config, 
    save_cloud_config, 
    test_cloud_connection, 
    export_cloud_backup_zip,
    push_all_local_to_cloud,
    cloud_fetch_setting,
    cloud_save_setting
)
from backend.maintenance import (
    check_maintenance_status, 
    execute_daily_maintenance_tasks
)
import backend.maintenance as maint_module

router = APIRouter(prefix="/api/system", tags=["System & 3:00 PM (15:00) Maintenance Engine"])

class CloudConfigSchema(BaseModel):
    supabase_url: str
    supabase_key: str

class BypassPinSchema(BaseModel):
    pin: str

@router.post("/verify-bypass-pin")
def verify_bypass_pin(payload: BypassPinSchema):
    expected_pin = os.getenv("EMERGENCY_BYPASS_PIN", "1234").strip()
    if hmac.compare_digest(payload.pin.strip(), expected_pin):
        log_activity("MAINTENANCE_BYPASS", "Emergency cashier bypass PIN verified.")
        return {"valid": True}
    raise HTTPException(status_code=403, detail="Incorrect PIN. Maintenance window locked.")

@router.post("/security-pin")
def update_bypass_pin(payload: BypassPinSchema):
    pin = payload.pin.strip()
    if len(pin) < 4:
        raise HTTPException(status_code=400, detail="PIN must be at least 4 characters.")
    update_env_file({"EMERGENCY_BYPASS_PIN": pin})
    log_activity("SECURITY_PIN_UPDATE", "Updated Emergency Maintenance Bypass PIN in .env")
    return {"status": "success", "message": "Emergency Bypass PIN updated in .env!"}

@router.get("/cloud-status")
def get_cloud_status():
    """Returns current Cloud DB (Supabase) status and connection health (masks secret key)."""
    conf = dict(get_cloud_config())
    # Never expose raw secret key back to browser
    if conf.get("supabase_key"):
        conf["supabase_key"] = ""
        conf["has_key"] = True
    else:
        conf["has_key"] = False
    return conf

@router.post("/cloud-config")
def update_cloud_config(cfg: CloudConfigSchema, request: Request):
    """Saves Supabase Cloud URL and Key, testing connection immediately."""
    _require_admin(request)
    key = cfg.supabase_key.strip()
    if not key:
        existing = dict(get_cloud_config())
        key = os.getenv("SUPABASE_KEY", "").strip()
    result = save_cloud_config(cfg.supabase_url, key)
    log_activity("CLOUD_CONFIG_UPDATE", f"Updated Supabase connection settings. Connected: {result.get('is_connected')}")
    return result

@router.post("/sync-to-cloud")
def sync_local_to_cloud():
    """Uploads/syncs all local data records to Supabase tables."""
    res = push_all_local_to_cloud()
    log_activity("CLOUD_SYNC", "Triggered bulk sync from local buffer to Supabase.")
    return res

@router.get("/download-backup-zip")
def download_backup_zip():
    """Dumps all cloud/server business tables into a ZIP archive and triggers browser download."""
    zip_path = export_cloud_backup_zip()
    return FileResponse(
        path=str(zip_path),
        filename=zip_path.name,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={zip_path.name}"}
    )

@router.get("/maintenance")
def get_maintenance():
    """Returns live countdown and status for the scheduled 3:00 PM (15:00) daily maintenance."""
    return check_maintenance_status()

@router.post("/trigger-maintenance")
def trigger_maintenance_now():
    """Allows Admin to trigger or test the 3:00 PM (15:00) maintenance cycle immediately."""
    result = execute_daily_maintenance_tasks()
    return {
        "status": "success",
        "message": "Daily 3:00 PM (15:00) maintenance & updates routine executed successfully.",
        "details": result
    }

@router.post("/toggle-maintenance-mode")
def toggle_maintenance_mode(enable: bool, reason: str = "Manual Admin Lock", duration_minutes: int = 30):
    """Enables or disables Admin Self-Lock with custom duration (separate from daily scheduled maintenance)."""
    res = maint_module.set_self_lock(enable=enable, reason=reason, duration_minutes=duration_minutes)
    action = "ENABLED" if enable else "DISABLED"
    log_activity("MAINTENANCE_TOGGLE", f"Admin Self-Lock {action} ({duration_minutes}m): {reason}")
    return {
        "status": "success",
        **res
    }

@router.get("/backups")
def list_backups():
    backups = []
    if BACKUP_DIR.exists():
        for file in sorted(BACKUP_DIR.glob("*.zip"), reverse=True):
            stat = file.stat()
            backups.append({
                "filename": file.name,
                "size_kb": round(stat.st_size / 1024, 2),
                "created_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
            })
    return backups

@router.get("/logs")
def get_activity_logs(limit: int = 50):
    logs = load_json("activity_log", [])
    return logs[:limit]

@router.get("/search")
def global_search(q: str = ""):
    """Global search across Products, Customers, Bills, Stock, Staff, and Appointments."""
    query = q.lower().strip()
    if not query:
        return {"products": [], "customers": [], "bills": [], "staff": [], "stock": [], "appointments": []}

    products = [
        p for p in load_json("products", [])
        if query in str(p.get("name", "")).lower()
        or query in str(p.get("category", "")).lower()
        or query in str(p.get("barcode", "")).lower()
        or query in str(p.get("id", "")).lower()
    ][:8]

    customers = [
        c for c in load_json("customers", [])
        if query in str(c.get("name", "")).lower()
        or query in str(c.get("phone", "")).lower()
        or query in str(c.get("id", "")).lower()
    ][:8]

    bills = [
        b for b in load_json("bills", [])
        if query in str(b.get("invoice_number", "")).lower()
        or query in str((b.get("customer") or {}).get("name", "")).lower()
        or query in str((b.get("customer") or {}).get("phone", "")).lower()
        or query in str(b.get("payment_mode", "")).lower()
    ][:8]

    staff = [
        s for s in load_json("staff", [])
        if query in str(s.get("id", "")).lower()
        or query in str(s.get("user_id", "")).lower()
        or query in str(s.get("name", "")).lower()
        or query in str(s.get("role", "")).lower()
        or query in str(s.get("phone", "")).lower()
        or query in str(s.get("email", "")).lower()
    ][:6]

    stock = [
        s for s in load_json("stock", [])
        if query in str(s.get("name", "")).lower()
        or query in str(s.get("product_id", "")).lower()
        or query in str(s.get("supplier", "")).lower()
    ][:6]

    appointments = [
        a for a in load_json("appointments", [])
        if query in str(a.get("customer_name", "")).lower()
        or query in str(a.get("customer_phone", "")).lower()
        or query in str(a.get("service_name", "")).lower()
        or query in str(a.get("staff_name", "")).lower()
    ][:6]

    return {
        "products": products,
        "customers": customers,
        "bills": bills,
        "staff": staff,
        "stock": stock,
        "appointments": appointments
    }

@router.get("/dashboard-stats")
def get_dashboard_stats():
    today = datetime.now().strftime("%Y-%m-%d")
    month = datetime.now().strftime("%Y-%m")
    
    bills = load_json("bills", [])
    stock = load_json("stock", [])
    customers = load_json("customers", [])
    appointments = load_json("appointments", [])
    expenses = load_json("daily_expenses", [])

    today_bills = [b for b in bills if b.get("created_at", "").startswith(today)]
    month_bills = [b for b in bills if b.get("created_at", "").startswith(month)]

    today_sales = sum(b.get("rounded_total", 0.0) for b in today_bills)
    month_sales = sum(b.get("rounded_total", 0.0) for b in month_bills)

    today_expenses = sum(e.get("amount", 0.0) for e in expenses if e.get("date") == today)
    today_profit = today_sales - today_expenses

    low_stock_count = sum(1 for s in stock if s.get("current_stock", 0) <= s.get("min_alert_level", 5))
    today_appointments = sum(1 for a in appointments if a.get("appointment_date") == today and a.get("status") != "Cancelled")
    
    return {
        "today_sales": round(today_sales, 2),
        "month_sales": round(month_sales, 2),
        "today_expenses": round(today_expenses, 2),
        "today_profit": round(today_profit, 2),
        "today_bills_count": len(today_bills),
        "total_customers": len(customers),
        "low_stock_count": low_stock_count,
        "today_appointments_count": today_appointments,
        "system_version": APP_VERSION
    }

@router.get("/version")
def get_system_version_info():
    """Returns official TAYP EE Version System metadata (respecting Admin Console custom_version & beta_enabled)."""
    admin_cfg = cloud_fetch_setting("admin_console_settings") or {}
    beta_enabled = admin_cfg.get("beta_enabled", True) if isinstance(admin_cfg, dict) else True
    custom_ver = (admin_cfg.get("custom_version") or "").strip() if isinstance(admin_cfg, dict) else ""
    live_version = custom_ver or APP_VERSION
    return {
        "app_name": "TAYP EE",
        "full_name": APP_NAME,
        "version": live_version,
        "beta_enabled": bool(beta_enabled),
        "stage": "BETA" if beta_enabled else "LIVE",
        "build": APP_BUILD,
        "semver": "2.0.0.000",
        "channel": "Closed Beta Channel" if beta_enabled else "Production Channel",
        "release_date": "2026-12-11",
        "status": "up_to_date"
    }


class AdminSettingsSchema(BaseModel):
    auth_enabled: Optional[bool] = None
    closed_beta_lock: Optional[bool] = None
    beta_enabled: Optional[bool] = None
    custom_version: Optional[str] = None


def _require_admin(request: Request) -> Dict[str, Any]:
    from backend.routers.auth import get_request_user
    user = get_request_user(request)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required.")
    return user


@router.get("/admin-overview")
def get_admin_overview(request: Request):
    """Consolidated Admin Console overview (KPIs, users summary, cloud, maintenance, logs, backups)."""
    _require_admin(request)
    from backend.routers.auth import ensure_default_users, get_auth_config, is_smtp_configured, is_closed_beta_locked

    users = ensure_default_users()
    auth_conf = get_auth_config()
    cloud = dict(get_cloud_config())
    if cloud.get("supabase_key"):
        cloud["supabase_key"] = ""
        cloud["has_key"] = True
    else:
        cloud["has_key"] = False

    products = load_json("products", [])
    bills = load_json("bills", [])
    staff = load_json("staff", [])
    customers = load_json("customers", [])
    logs = load_json("activity_log", [])

    return {
        "version": get_system_version_info(),
        "cloud": cloud,
        "maintenance": check_maintenance_status(),
        "stats": get_dashboard_stats(),
        "counts": {
            "products": len(products) if isinstance(products, list) else 0,
            "bills": len(bills) if isinstance(bills, list) else 0,
            "staff": len(staff) if isinstance(staff, list) else 0,
            "customers": len(customers) if isinstance(customers, list) else 0,
        },
        "users_summary": {
            "total": len(users),
            "active": sum(1 for u in users if u.get("active", True)),
            "admins": sum(1 for u in users if u.get("role") == "admin"),
            "managers": sum(1 for u in users if u.get("role") == "manager"),
            "cashiers": sum(1 for u in users if u.get("role") == "cashier"),
        },
        "auth_config": {
            "auth_enabled": auth_conf.get("auth_enabled", True),
            "smtp_configured": is_smtp_configured(auth_conf),
            "smtp_email": auth_conf.get("smtp_email", ""),
            "has_brevo_key": bool(auth_conf.get("brevo_api_key", "").strip()),
            "has_app_password": bool(auth_conf.get("smtp_app_password", "").strip()),
            "closed_beta_lock": is_closed_beta_locked(),
            "beta_enabled": (cloud_fetch_setting("admin_console_settings") or {}).get("beta_enabled", True),
            "custom_version": (cloud_fetch_setting("admin_console_settings") or {}).get("custom_version", APP_VERSION),
        },
        "recent_logs": logs[:50] if isinstance(logs, list) else [],
        "backups": list_backups(),
    }


@router.post("/admin-settings")
def update_admin_settings(payload: AdminSettingsSchema, request: Request):
    """Updates Admin Console security toggles (2FA & Closed Beta registration lock)."""
    current = _require_admin(request)
    existing = cloud_fetch_setting("admin_console_settings")
    if not isinstance(existing, dict):
        existing = {}

    env_updates: Dict[str, str] = {}
    if payload.auth_enabled is not None:
        existing["auth_enabled"] = bool(payload.auth_enabled)
        env_updates["AUTH_ENABLED"] = "true" if payload.auth_enabled else "false"
    if payload.closed_beta_lock is not None:
        existing["closed_beta_lock"] = bool(payload.closed_beta_lock)
        env_updates["CLOSED_BETA_LOCK"] = "true" if payload.closed_beta_lock else "false"
    if payload.beta_enabled is not None:
        existing["beta_enabled"] = bool(payload.beta_enabled)
    if payload.custom_version is not None and payload.custom_version.strip():
        existing["custom_version"] = payload.custom_version.strip()
        env_updates["APP_VERSION"] = payload.custom_version.strip()

    if env_updates:
        update_env_file(env_updates)
    cloud_save_setting("admin_console_settings", existing)
    import backend.routers.auth as auth_mod
    auth_mod._admin_settings_cache = existing
    auth_mod._admin_settings_cache_ts = __import__("time").monotonic()
    log_activity("ADMIN_SETTINGS", f"Updated Admin Console settings: {existing}", user=current.get("username"))

    return {"status": "success", "settings": existing}


class ShopRegistrySchema(BaseModel):
    shop_id: Optional[str] = None
    shop_name: Optional[str] = None
    app_version: Optional[str] = None
    app_build: Optional[str] = None
    environment: Optional[str] = "production"
    database_ref: Optional[str] = None


class BrowserCrashSchema(BaseModel):
    message: str
    source: Optional[str] = "browser"
    url: Optional[str] = ""
    line: Optional[int] = None
    column: Optional[int] = None
    stack: Optional[str] = ""


class AppIdentitySchema(BaseModel):
    app_name: str
    app_version: str
    app_build: Optional[str] = None


@router.post("/update-app-identity")
def update_app_identity(payload: AppIdentitySchema, request: Request):
    current = _require_admin(request)
    app_name = payload.app_name.strip()
    app_version = payload.app_version.strip()
    if not app_name or not app_version:
        raise HTTPException(status_code=400, detail="App name and version are required.")
    env_updates = {
        "APP_NAME": app_name,
        "APP_VERSION": app_version
    }
    if payload.app_build:
        env_updates["APP_BUILD"] = payload.app_build.strip()
    update_env_file(env_updates)
    identity = {
        "app_name": app_name,
        "app_version": app_version,
        "app_build": payload.app_build.strip() if payload.app_build else APP_BUILD,
        "stage": APP_VERSION_STAGE,
        "updated_at": datetime.now().isoformat()
    }
    cloud_save_setting("app_identity", identity)
    save_json("app_identity", identity, skip_cloud=True)
    log_activity("APP_IDENTITY_UPDATE", f"Updated app identity to {app_version}", user=current.get("username"))
    return {"status": "success", "message": "App identity saved.", "identity": identity}


@router.get("/shop-registry")
def get_shop_registry(request: Request):
    _require_admin(request)
    saved = cloud_fetch_setting("shop_registry")
    entries = [
        {key: value for key, value in entry.items() if key != "model_code"}
        for entry in saved if isinstance(entry, dict)
    ] if isinstance(saved, list) else []
    current = {
        "shop_id": SHOP_ID,
        "shop_name": SHOP_NAME,
        "app_name": APP_NAME,
        "app_version": APP_VERSION,
        "app_build": APP_BUILD,
        "stage": APP_VERSION_STAGE,
        "environment": os.getenv("APP_ENVIRONMENT", "production"),
        "database_ref": os.getenv("SUPABASE_PROJECT_REF", os.getenv("SUPABASE_URL", "")),
        "is_current": True
    }
    if not any(str(e.get("shop_id")) == SHOP_ID for e in entries if isinstance(e, dict)):
        entries = [current] + entries
    else:
        entries = [
            current if str(entry.get("shop_id")) == SHOP_ID else entry
            for entry in entries
        ]
    return {"current": current, "shops": entries}


@router.post("/shop-registry")
def update_shop_registry(payload: ShopRegistrySchema, request: Request):
    current = _require_admin(request)
    shop_id = (payload.shop_id or SHOP_ID).strip()
    entry = {
        "shop_id": shop_id,
        "shop_name": (payload.shop_name or SHOP_NAME).strip(),
        "app_name": APP_NAME,
        "app_version": (payload.app_version or APP_VERSION).strip(),
        "app_build": (payload.app_build or APP_BUILD).strip(),
        "stage": APP_VERSION_STAGE,
        "environment": (payload.environment or "production").strip(),
        "database_ref": (payload.database_ref or os.getenv("SUPABASE_PROJECT_REF", os.getenv("SUPABASE_URL", ""))).strip(),
        "is_current": shop_id == SHOP_ID,
        "updated_at": datetime.now().isoformat()
    }
    saved = cloud_fetch_setting("shop_registry")
    entries = [
        {key: value for key, value in entry.items() if key != "model_code"}
        for entry in saved if isinstance(entry, dict)
    ] if isinstance(saved, list) else []
    entries = [e for e in entries if str(e.get("shop_id")) != shop_id]
    entries.insert(0, entry)
    if cloud_save_setting("shop_registry", entries):
        save_json("shop_registry", entries, skip_cloud=True)
        storage = "cloud"
    else:
        save_json("shop_registry", entries)
        storage = "local"
    log_activity("SHOP_REGISTRY_UPDATE", f"Updated shop registry for {shop_id}", user=current.get("username"))
    return {"status": "success", "storage": storage, "entry": entry}


@router.get("/database-health")
def get_database_health(request: Request):
    _require_admin(request)
    json_files = []
    total_bytes = 0
    for path in sorted(DATA_DIR.glob("*.json")):
        try:
            size = path.stat().st_size
            total_bytes += size
            record_count = 0
            try:
                value = load_json(path.name)
                if isinstance(value, list):
                    record_count = len(value)
                elif isinstance(value, dict):
                    record_count = len(value)
            except Exception:
                record_count = -1
            json_files.append({
                "file": path.name,
                "size_kb": round(size / 1024, 2),
                "record_count": record_count
            })
        except Exception:
            continue

    backup_files = []
    backup_bytes = 0
    newest_backup = None
    if BACKUP_DIR.exists():
        for path in sorted(BACKUP_DIR.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
            stat = path.stat()
            backup_bytes += stat.st_size
            item = {
                "filename": path.name,
                "size_kb": round(stat.st_size / 1024, 2),
                "created_at": datetime.fromtimestamp(stat.st_mtime).isoformat()
            }
            backup_files.append(item)
            if newest_backup is None:
                newest_backup = item

    total_mb = total_bytes / (1024 * 1024)
    warning_mb = float(os.getenv("DATABASE_WARNING_MB", "100"))
    critical_mb = float(os.getenv("DATABASE_CRITICAL_MB", "500"))
    status = "healthy"
    if total_mb >= critical_mb:
        status = "critical"
    elif total_mb >= warning_mb:
        status = "warning"

    return {
        "status": status,
        "data_size_mb": round(total_mb, 3),
        "warning_mb": warning_mb,
        "critical_mb": critical_mb,
        "file_count": len(json_files),
        "files": json_files,
        "backup_count": len(backup_files),
        "backup_size_mb": round(backup_bytes / (1024 * 1024), 3),
        "latest_backup": newest_backup,
        "cache_mode": "local_json_plus_supabase"
    }


@router.get("/crash-logs")
def get_crash_logs(request: Request, limit: int = 100):
    _require_admin(request)
    logs = load_json("crash_log", [])
    if not isinstance(logs, list):
        logs = []
    return logs[:max(1, min(limit, 500))]


@router.post("/browser-crash")
def record_browser_crash(payload: BrowserCrashSchema, request: Request):
    current = _require_admin(request)
    entry = log_crash(
        error_type="BrowserException",
        message=payload.message,
        path=payload.url or "",
        method="CLIENT",
        source=payload.source or "browser",
        traceback_text=payload.stack or "",
        status_code=599,
        context={"line": payload.line, "column": payload.column}
    )
    return {"status": "success", "entry": entry}


@router.get("/infrastructure-overview")
def get_infrastructure_overview(request: Request):
    _require_admin(request)
    cloud = dict(get_cloud_config())
    cloud["supabase_key"] = ""
    health = get_database_health(request)
    crash_logs = load_json("crash_log", [])
    if not isinstance(crash_logs, list):
        crash_logs = []
    registry = get_shop_registry(request)
    return {
        "identity": registry["current"],
        "cloud": cloud,
        "database": health,
        "maintenance": check_maintenance_status(),
        "crash": {
            "count": len(crash_logs),
            "latest": crash_logs[:10]
        },
        "version": get_system_version_info()
    }
