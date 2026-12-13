import json
import hmac
from typing import Any, Dict

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from backend.cloud_db import cloud_get_whatsapp_jobs
from backend.whatsapp import (
    get_admin_whatsapp_settings,
    get_webhook_verify_token,
    process_webhook_payload,
    retry_whatsapp_job,
    save_whatsapp_settings,
    send_test_invoice,
    sanitize_whatsapp_error,
    test_whatsapp_connection,
    verify_webhook_signature,
)

router = APIRouter(prefix="/api/whatsapp", tags=["WhatsApp Invoice Automation"])


class TestMessageSchema(BaseModel):
    phone: str


def _require_admin(request: Request) -> Dict[str, Any]:
    from backend.routers.system import _require_admin as require_admin
    return require_admin(request)


@router.get("/webhook")
def verify_webhook(
    mode: str = Query(default="", alias="hub.mode"),
    verify_token: str = Query(default="", alias="hub.verify_token"),
    challenge: str = Query(default="", alias="hub.challenge"),
):
    expected = get_webhook_verify_token()
    if mode == "subscribe" and expected and hmac.compare_digest(verify_token, expected):
        return PlainTextResponse(challenge)
    raise HTTPException(status_code=403, detail="WhatsApp webhook verification failed.")


@router.post("/webhook")
async def receive_webhook(request: Request):
    raw_body = await request.body()
    signature = request.headers.get("X-Hub-Signature-256", "")
    if not verify_webhook_signature(raw_body, signature):
        raise HTTPException(status_code=403, detail="Invalid webhook signature.")
    try:
        payload = json.loads(raw_body)
    except (ValueError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Webhook payload must be valid JSON.") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Webhook payload must be a JSON object.")
    try:
        processed = process_webhook_payload(payload)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail="WhatsApp delivery status could not be saved; Meta should retry the webhook.") from exc
    return {"status": "ok", "processed": processed}


@router.get("/admin/settings")
def get_admin_settings(request: Request):
    _require_admin(request)
    return get_admin_whatsapp_settings()


@router.put("/admin/settings")
def update_admin_settings(payload: Dict[str, Any], request: Request):
    user = _require_admin(request)
    try:
        settings = save_whatsapp_settings(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    log_activity("WHATSAPP_SETTINGS_UPDATE", "Admin updated WhatsApp automation settings.", user=user.get("name", "Admin"))
    return settings


@router.post("/admin/test-connection")
def admin_test_connection(request: Request):
    _require_admin(request)
    try:
        result = test_whatsapp_connection()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_whatsapp_error(exc)) from exc
    return {"status": "connected", **result}


@router.post("/admin/test-message")
def admin_test_message(payload: TestMessageSchema, request: Request):
    _require_admin(request)
    try:
        result = send_test_invoice(payload.phone)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_whatsapp_error(exc)) from exc
    return result


@router.get("/admin/history")
def admin_dispatch_history(request: Request, limit: int = Query(default=100, ge=1, le=500)):
    _require_admin(request)
    jobs = cloud_get_whatsapp_jobs(limit=limit)
    if jobs is None:
        raise HTTPException(status_code=503, detail="WhatsApp queue is unavailable. Check Supabase connectivity and schema.")
    history = []
    for job in jobs:
        row = dict(job)
        phone = str(row.pop("customer_phone", "") or "")
        row["customer_phone_masked"] = ("*" * max(0, len(phone) - 4)) + phone[-4:] if phone else ""
        history.append(row)
    return {"jobs": history}


@router.post("/admin/jobs/{job_id}/retry")
def admin_retry_dispatch(job_id: str, request: Request):
    user = _require_admin(request)
    try:
        result = retry_whatsapp_job(job_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    log_activity("WHATSAPP_RETRY", f"Admin queued WhatsApp retry {job_id}.", user=user.get("name", "Admin"))
    return result
