import hashlib
import hmac
import html
import io
import os
import re
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional

import requests
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from backend.cloud_db import (
    cloud_enqueue_whatsapp_job,
    cloud_claim_whatsapp_job,
    cloud_find_whatsapp_job,
    cloud_get_whatsapp_jobs,
    cloud_update_whatsapp_job,
    cloud_fetch_whatsapp_secrets,
    cloud_save_whatsapp_secrets,
    cloud_whatsapp_table_ready,
)
from backend.config import DATA_DIR, FRONTEND_DIR, update_env_file
from backend.database import load_json, log_activity, save_json

DEFAULT_MESSAGE_TEMPLATE = "\n".join([
    "Hello {{customer_name}}!",
    "1. Thank you for choosing {{shop_name}}.",
    "2. Your payment has been successfully received.",
    "3. Invoice {{invoice_number}} dated {{invoice_date}} for {{invoice_amount}} is attached.",
    "4. We appreciate your trust in our business.",
    "5. Your satisfaction is our priority.",
    "6. We are grateful for your support.",
    "7. We look forward to serving you again.",
    "8. Contact us anytime for assistance.",
    "9. We hope to see you again soon.",
    "10. Have a wonderful day!",
    "Thank You! ❤️",
])

_settings_lock = threading.Lock()
_settings_cache: Dict[str, Any] = {"value": None, "expires": 0.0}
_secrets_cache: Dict[str, Any] = {"value": None, "expires": 0.0}


class WhatsAppAPIError(Exception):
    def __init__(self, message: str, retryable: bool = False):
        super().__init__(message)
        self.retryable = retryable


class WhatsAppDeliveryUnknown(Exception):
    pass


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _default_settings() -> Dict[str, Any]:
    return {
        "enabled": os.getenv("WHATSAPP_ENABLED", "").strip().lower() == "true",
        "phone_number_id": os.getenv("WHATSAPP_PHONE_NUMBER_ID", "").strip(),
        "business_account_id": os.getenv("WHATSAPP_BUSINESS_ACCOUNT_ID", "").strip(),
        "graph_api_version": os.getenv("WHATSAPP_GRAPH_API_VERSION", "").strip(),
        "template_name": os.getenv("WHATSAPP_TEMPLATE_NAME", "").strip(),
        "template_language": os.getenv("WHATSAPP_TEMPLATE_LANGUAGE", "en_US").strip(),
        "message_template": DEFAULT_MESSAGE_TEMPLATE,
    }


def get_whatsapp_settings(force_refresh: bool = False) -> Dict[str, Any]:
    now = datetime.now().timestamp()
    with _settings_lock:
        if not force_refresh and _settings_cache["value"] is not None and _settings_cache["expires"] > now:
            return dict(_settings_cache["value"])

        settings = _default_settings()
        stored = None
        try:
            from backend.cloud_db import cloud_fetch_setting
            stored = cloud_fetch_setting("whatsapp_automation")
        except Exception as exc:
            print(f"[WhatsApp] Could not load cloud settings: {str(exc)[:160]}")
        if not isinstance(stored, dict):
            stored = load_json("whatsapp_automation", {})
        if isinstance(stored, dict):
            settings.update({key: value for key, value in stored.items() if key in settings})
        _settings_cache["value"] = dict(settings)
        _settings_cache["expires"] = now + 5
        return settings


def _access_token() -> str:
    return str(_get_secrets().get("access_token") or "").strip()


def _app_secret() -> str:
    return str(_get_secrets().get("app_secret") or "").strip()


def _webhook_verify_token() -> str:
    return str(_get_secrets().get("verify_token") or "").strip()


def get_webhook_verify_token() -> str:
    return _webhook_verify_token()


def sanitize_whatsapp_error(error: Any) -> str:
    message = str(error)
    for secret in _get_secrets().values():
        if secret:
            message = message.replace(secret, "[redacted]")
    return message[:500]


def _get_secrets(force_refresh: bool = False) -> Dict[str, str]:
    now = datetime.now().timestamp()
    with _settings_lock:
        if not force_refresh and _secrets_cache["value"] is not None and _secrets_cache["expires"] > now:
            return dict(_secrets_cache["value"])
        stored = cloud_fetch_whatsapp_secrets() or {}
        secrets = {
            "access_token": str(stored.get("access_token") or os.getenv("WHATSAPP_ACCESS_TOKEN", "")).strip(),
            "app_secret": str(stored.get("app_secret") or os.getenv("WHATSAPP_APP_SECRET", "")).strip(),
            "verify_token": str(stored.get("verify_token") or os.getenv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "")).strip(),
        }
        _secrets_cache["value"] = dict(secrets)
        _secrets_cache["expires"] = now + 5
        return secrets


def get_admin_whatsapp_settings() -> Dict[str, Any]:
    settings = get_whatsapp_settings()
    secrets = _get_secrets()
    token = secrets["access_token"]
    return {
        **settings,
        "credentials": {
            "access_token_configured": bool(token),
            "access_token_masked": ("••••" + token[-4:]) if len(token) >= 4 else ("configured" if token else ""),
            "app_secret_configured": bool(secrets["app_secret"]),
            "webhook_verify_token_configured": bool(secrets["verify_token"]),
        },
        "queue_ready": cloud_whatsapp_table_ready(),
    }


def validate_message_template(template: str) -> None:
    if not template or len(template) > 4000:
        raise ValueError("Message template must contain 1–4000 characters.")
    lines = template.splitlines()
    numbered = [int(match.group(1)) for line in lines if (match := re.match(r"\s*(\d+)\.", line))]
    if numbered != list(range(1, 11)):
        raise ValueError("The message must contain the numbered Thank You lines 1 through 10 in order.")
    required = ("customer_name", "shop_name", "invoice_number", "invoice_date", "invoice_amount")
    for name in required:
        if "{{" + name + "}}" not in template:
            raise ValueError(f"Message template is missing the {{{{{name}}}}} variable.")
    if not lines[0].startswith("Hello ") or not lines[-1].startswith("Thank You!"):
        raise ValueError("The message must keep the greeting first and the Thank You closing last.")


def save_whatsapp_settings(payload: Dict[str, Any]) -> Dict[str, Any]:
    settings = get_whatsapp_settings()
    allowed = (
        "enabled",
        "phone_number_id",
        "business_account_id",
        "graph_api_version",
        "template_name",
        "template_language",
        "message_template",
    )
    updated = {key: payload[key] for key in allowed if key in payload}
    settings.update(updated)

    for key in ("phone_number_id", "business_account_id", "template_name", "template_language", "graph_api_version"):
        settings[key] = str(settings.get(key, "") or "").strip()
    for key in ("phone_number_id", "business_account_id"):
        if settings[key] and not re.fullmatch(r"\d{4,30}", settings[key]):
            raise ValueError(f"{key.replace('_', ' ').capitalize()} must contain only the Meta numeric ID.")
    if settings["template_name"] and not re.fullmatch(r"[a-z0-9_]{1,512}", settings["template_name"]):
        raise ValueError("Template name must contain lowercase letters, numbers, or underscores.")
    if settings["template_language"] and not re.fullmatch(r"[a-z]{2,3}_[A-Z]{2,3}", settings["template_language"]):
        raise ValueError("Template language must use a locale such as en_US.")
    settings["enabled"] = bool(settings.get("enabled"))
    if settings.get("graph_api_version") and not re.fullmatch(r"v\d+\.\d+", settings["graph_api_version"]):
        raise ValueError("Graph API version must use a format such as v23.0.")
    validate_message_template(str(settings.get("message_template") or ""))

    current_secrets = _get_secrets()
    new_token = str(payload.get("access_token") or "").strip()
    new_app_secret = str(payload.get("app_secret") or "").strip()
    new_verify_token = str(payload.get("webhook_verify_token") or "").strip()
    for label, secret in (
        ("Access token", new_token),
        ("App secret", new_app_secret),
        ("Webhook verify token", new_verify_token),
    ):
        if len(secret) > 4096 or any(char in secret for char in ("\r", "\n", "\0")):
            raise ValueError(f"{label} contains invalid characters or exceeds the allowed length.")
    next_secrets = {
        "access_token": new_token or current_secrets["access_token"],
        "app_secret": new_app_secret or current_secrets["app_secret"],
        "verify_token": new_verify_token or current_secrets["verify_token"],
    }

    if settings["enabled"]:
        required_fields = ("phone_number_id", "graph_api_version", "template_name", "template_language")
        missing = [field for field in required_fields if not settings.get(field)]
        if not next_secrets["access_token"]:
            missing.append("access token")
        if not next_secrets["app_secret"]:
            missing.append("webhook app secret")
        if not next_secrets["verify_token"]:
            missing.append("webhook verify token")
        if missing:
            raise ValueError("Missing WhatsApp configuration: " + ", ".join(missing) + ".")
        if not cloud_whatsapp_table_ready():
            raise ValueError("The durable WhatsApp queue is unavailable. Run the Supabase schema migration before enabling automation.")

    credentials_changed = any((new_token, new_app_secret, new_verify_token))
    queue_ready = cloud_whatsapp_table_ready()
    if credentials_changed or settings["enabled"]:
        if queue_ready:
            if not cloud_save_whatsapp_secrets(next_secrets):
                raise RuntimeError("Could not save WhatsApp credentials to the protected Supabase vault.")
        elif settings["enabled"]:
            raise RuntimeError("Protected WhatsApp credential storage is unavailable.")
        elif credentials_changed:
            update_env_file({
                key: value for key, value in {
                    "WHATSAPP_ACCESS_TOKEN": new_token,
                    "WHATSAPP_APP_SECRET": new_app_secret,
                    "WHATSAPP_WEBHOOK_VERIFY_TOKEN": new_verify_token,
                }.items() if value
            })
        with _settings_lock:
            _secrets_cache["value"] = dict(next_secrets)
            _secrets_cache["expires"] = datetime.now().timestamp() + 5

    from backend.cloud_db import cloud_save_setting
    cloud_saved = cloud_save_setting("whatsapp_automation", settings)
    if settings["enabled"] and not cloud_saved:
        raise RuntimeError("Could not save WhatsApp settings to Supabase. Automation was not enabled.")

    if not save_json("whatsapp_automation", settings, skip_cloud=True):
        raise RuntimeError("Could not save WhatsApp settings locally.")
    with _settings_lock:
        _settings_cache["value"] = dict(settings)
        _settings_cache["expires"] = datetime.now().timestamp() + 5
    return {
        **get_admin_whatsapp_settings(),
        "settings_synced_to_cloud": cloud_saved,
    }


def normalize_phone(phone: str) -> str:
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) == 10:
        digits = "91" + digits
    elif len(digits) == 11 and digits.startswith("0"):
        digits = "91" + digits[1:]
    if not re.fullmatch(r"[1-9]\d{7,14}", digits):
        raise ValueError("Enter a valid phone number with country code (Indian 10-digit numbers are accepted).")
    return digits


def _phone_matches(candidate: Any, normalized: str) -> bool:
    try:
        return normalize_phone(str(candidate or "")) == normalized
    except ValueError:
        return False


def _graph_url(settings: Dict[str, Any], endpoint: str) -> str:
    return f"https://graph.facebook.com/{settings['graph_api_version']}/{endpoint.lstrip('/')}"


def _error_message(response: requests.Response) -> str:
    try:
        payload = response.json()
        error = payload.get("error", {})
        message = str(error.get("message") or "Meta rejected the request.")
        if error.get("code") is not None:
            message += f" (code {error['code']})"
    except (ValueError, AttributeError):
        message = "Meta rejected the request."
    token = _access_token()
    return message.replace(token, "[redacted]")[:500] if token else message[:500]


def test_whatsapp_connection() -> Dict[str, Any]:
    settings = get_whatsapp_settings()
    if not _access_token() or not settings.get("phone_number_id") or not settings.get("graph_api_version"):
        raise ValueError("Access token, phone number ID, and Graph API version are required.")
    try:
        response = requests.get(
            _graph_url(settings, settings["phone_number_id"]),
            headers={"Authorization": f"Bearer {_access_token()}"},
            params={"fields": "verified_name,display_phone_number,quality_rating"},
            timeout=(6, 12),
        )
    except requests.RequestException as exc:
        raise WhatsAppAPIError(f"Could not reach Meta Graph API: {type(exc).__name__}.", retryable=True) from exc
    if response.status_code >= 400:
        raise WhatsAppAPIError(_error_message(response), retryable=response.status_code == 429 or response.status_code >= 500)
    try:
        data = response.json()
    except ValueError as exc:
        raise WhatsAppAPIError("Meta returned an invalid connection response.") from exc
    return {
        "verified_name": data.get("verified_name", ""),
        "display_phone_number": data.get("display_phone_number", ""),
        "quality_rating": data.get("quality_rating", ""),
    }


def _register_invoice_font() -> str:
    candidates = [
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            try:
                pdfmetrics.registerFont(TTFont("InvoiceUnicode", str(candidate)))
                return "InvoiceUnicode"
            except Exception:
                continue
    return "Helvetica"


def _safe_paragraph(value: Any, style: ParagraphStyle) -> Paragraph:
    return Paragraph(html.escape(str(value if value is not None else "")), style)


def _shop_logo_path(shop: Dict[str, Any]) -> Optional[Path]:
    value = shop.get("logo_path")
    if value:
        candidate = Path(str(value))
        if candidate.exists():
            return candidate
    default_logo = FRONTEND_DIR / "apple-touch-icon.png"
    return default_logo if default_logo.exists() else None
    if not candidate.is_absolute():
        candidate = (FRONTEND_DIR / candidate).resolve()
    else:
        candidate = candidate.resolve()
    allowed_roots = (DATA_DIR.resolve(), FRONTEND_DIR.resolve())
    if any(root == candidate or root in candidate.parents for root in allowed_roots) and candidate.is_file():
        return candidate
    return None


def build_invoice_pdf(bill: Dict[str, Any]) -> bytes:
    if bill.get("status") != "Paid":
        raise ValueError("Only fully paid invoices can be dispatched automatically.")
    shop = load_json("shop_settings", {})
    tax = load_json("tax_settings", {})
    font_name = _register_invoice_font()
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle("InvoiceTitle", parent=styles["Title"], fontName=font_name, fontSize=17, leading=21, alignment=TA_CENTER)
    normal_style = ParagraphStyle("InvoiceNormal", parent=styles["Normal"], fontName=font_name, fontSize=8.5, leading=12)
    small_style = ParagraphStyle("InvoiceSmall", parent=normal_style, fontSize=7.5, leading=10)
    right_style = ParagraphStyle("InvoiceRight", parent=normal_style, alignment=TA_RIGHT)
    story = []

    logo = _shop_logo_path(shop)
    if logo:
        story.append(Image(str(logo), width=25 * mm, height=18 * mm, kind="proportional"))
        story.append(Spacer(1, 3 * mm))
    story.append(_safe_paragraph(shop.get("shop_name") or os.getenv("SHOP_NAME", "TAYP EE"), title_style))
    for detail in (shop.get("address"), shop.get("phone"), shop.get("email"), shop.get("gstin")):
        if detail:
            story.append(_safe_paragraph(detail, ParagraphStyle("ShopDetail", parent=small_style, alignment=TA_CENTER)))
    story.append(Spacer(1, 6 * mm))

    customer = bill.get("customer") or {}
    invoice_info = [
        [_safe_paragraph("Invoice", normal_style), _safe_paragraph(bill.get("invoice_number"), normal_style)],
        [_safe_paragraph("Date", normal_style), _safe_paragraph(bill.get("created_at_display") or bill.get("created_at"), normal_style)],
        [_safe_paragraph("Customer", normal_style), _safe_paragraph(customer.get("name") or "Walk-in Customer", normal_style)],
    ]
    if customer.get("phone"):
        invoice_info.append([_safe_paragraph("Phone", normal_style), _safe_paragraph(customer.get("phone"), normal_style)])
    invoice_info.append([_safe_paragraph("Payment", normal_style), _safe_paragraph(bill.get("payment_mode"), normal_style)])
    story.append(Table(invoice_info, colWidths=[35 * mm, 130 * mm], style=TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ])))
    story.append(Spacer(1, 5 * mm))

    item_rows = [[
        _safe_paragraph("<b>Item</b>", normal_style),
        _safe_paragraph("<b>Qty</b>", right_style),
        _safe_paragraph("<b>Rate</b>", right_style),
        _safe_paragraph("<b>Amount</b>", right_style),
    ]]
    for item in bill.get("items", []):
        quantity = float(item.get("quantity", 0) or 0)
        price = float(item.get("price", 0) or 0)
        amount = float(item.get("total", quantity * price) or 0)
        item_rows.append([
            _safe_paragraph(item.get("name", "Item"), normal_style),
            _safe_paragraph(f"{quantity:g}", right_style),
            _safe_paragraph(f"INR {price:,.2f}", right_style),
            _safe_paragraph(f"INR {amount:,.2f}", right_style),
        ])
    story.append(Table(item_rows, colWidths=[85 * mm, 18 * mm, 30 * mm, 32 * mm], repeatRows=1, style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EAF2F8")),
        ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#D4DDE5")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ])))
    story.append(Spacer(1, 5 * mm))

    totals = [
        ["Subtotal", float(bill.get("subtotal", 0) or 0)],
        ["Discount", -float(bill.get("discount_amount", 0) or 0)],
        ["Tax", float(bill.get("tax_amount", 0) or 0)],
        ["Total", float(bill.get("rounded_total", 0) or 0)],
        ["Paid", float(bill.get("amount_paid", bill.get("rounded_total", 0)) or 0)],
    ]
    summary_rows = [[_safe_paragraph(label, normal_style), _safe_paragraph(f"INR {value:,.2f}", right_style)] for label, value in totals]
    story.append(Table(summary_rows, colWidths=[118 * mm, 47 * mm], style=TableStyle([
        ("LINEABOVE", (0, 3), (-1, 3), 0.8, colors.HexColor("#425466")),
        ("FONTNAME", (0, 3), (-1, 3), font_name),
        ("BACKGROUND", (0, 3), (-1, 3), colors.HexColor("#EAF2F8")),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
    ])))
    if tax.get("gstin") and not shop.get("gstin"):
        story.append(Spacer(1, 3 * mm))
        story.append(_safe_paragraph(f"GSTIN: {tax['gstin']}", small_style))
    story.append(Spacer(1, 8 * mm))
    story.append(_safe_paragraph("Thank you for your business!", ParagraphStyle("Thanks", parent=normal_style, alignment=TA_CENTER)))
    story.append(Spacer(1, 3 * mm))
    footer_logo = FRONTEND_DIR / "favicon-32x32.png"
    try:
        if footer_logo.exists():
            footer_tbl = Table(
                [[Image(str(footer_logo), width=5 * mm, height=5 * mm, kind="proportional"), _safe_paragraph("Generated by <b>TAYP EE</b>", small_style)]],
                colWidths=[7 * mm, 45 * mm]
            )
            footer_tbl.setStyle(TableStyle([("ALIGN", (0, 0), (-1, -1), "CENTER"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
            story.append(footer_tbl)
        else:
            story.append(_safe_paragraph("Generated by <b>TAYP EE</b>", ParagraphStyle("GenBy", parent=small_style, alignment=TA_CENTER)))
    except Exception:
        story.append(_safe_paragraph("Generated by <b>TAYP EE</b>", ParagraphStyle("GenBy", parent=small_style, alignment=TA_CENTER)))

    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=A4,
        rightMargin=20 * mm,
        leftMargin=20 * mm,
        topMargin=16 * mm,
        bottomMargin=16 * mm,
        title=f"Invoice {bill.get('invoice_number', '')}",
        author=str(shop.get("shop_name") or "TAYP EE"),
    )
    document.build(story)
    return output.getvalue()


def _template_parameters(bill: Dict[str, Any]) -> list:
    customer = bill.get("customer") or {}
    shop = load_json("shop_settings", {})
    created = bill.get("created_at_display") or bill.get("created_at") or datetime.now().strftime("%d %b %Y")
    amount = float(bill.get("rounded_total", 0) or 0)
    return [
        str(customer.get("name") or "Customer")[:100],
        str(shop.get("shop_name") or os.getenv("SHOP_NAME", "TAYP EE"))[:100],
        str(bill.get("invoice_number") or "")[:50],
        str(created)[:80],
        f"INR {amount:,.2f}",
    ]


def send_invoice_pdf(bill: Dict[str, Any], recipient_phone: Optional[str] = None) -> str:
    settings = get_whatsapp_settings()
    token = _access_token()
    required = ("phone_number_id", "graph_api_version", "template_name", "template_language")
    if not token or any(not settings.get(field) for field in required):
        raise ValueError("WhatsApp access token, phone number ID, API version, approved template name, and language are required.")
    phone = normalize_phone(recipient_phone or (bill.get("customer") or {}).get("phone", ""))
    pdf_bytes = build_invoice_pdf(bill)
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", str(bill.get("invoice_number") or "invoice")) + ".pdf"
    headers = {"Authorization": f"Bearer {token}"}

    try:
        media_response = requests.post(
            _graph_url(settings, f"{settings['phone_number_id']}/media"),
            headers=headers,
            data={"messaging_product": "whatsapp", "type": "application/pdf"},
            files={"file": (filename, pdf_bytes, "application/pdf")},
            timeout=(6, 30),
        )
    except requests.RequestException as exc:
        raise WhatsAppAPIError(f"Could not upload the invoice PDF: {type(exc).__name__}.", retryable=True) from exc
    if media_response.status_code >= 400:
        raise WhatsAppAPIError(_error_message(media_response), retryable=media_response.status_code == 429 or media_response.status_code >= 500)
    try:
        media_id = media_response.json().get("id")
    except (ValueError, AttributeError) as exc:
        raise WhatsAppAPIError("Meta returned an invalid media upload response.") from exc
    if not media_id:
        raise WhatsAppAPIError("Meta did not return an invoice media ID.")

    body_parameters = [
        {"type": "text", "text": value}
        for value in _template_parameters(bill)
    ]
    payload = {
        "messaging_product": "whatsapp",
        "to": phone,
        "type": "template",
        "template": {
            "name": settings["template_name"],
            "language": {"code": settings["template_language"]},
            "components": [
                {
                    "type": "header",
                    "parameters": [{
                        "type": "document",
                        "document": {"id": media_id, "filename": filename},
                    }],
                },
                {"type": "body", "parameters": body_parameters},
            ],
        },
    }
    try:
        response = requests.post(
            _graph_url(settings, f"{settings['phone_number_id']}/messages"),
            headers={**headers, "Content-Type": "application/json"},
            json=payload,
            timeout=(6, 30),
        )
    except requests.RequestException as exc:
        raise WhatsAppDeliveryUnknown(
            f"Message submission outcome is unknown ({type(exc).__name__}); check WhatsApp Manager before retrying."
        ) from exc
    if response.status_code >= 400:
        raise WhatsAppAPIError(_error_message(response), retryable=response.status_code == 429 or response.status_code >= 500)
    try:
        messages = response.json().get("messages", [])
        message_id = messages[0].get("id") if messages else None
    except (ValueError, AttributeError, IndexError):
        message_id = None
    if not message_id:
        raise WhatsAppDeliveryUnknown("Meta accepted the request without a message ID; check WhatsApp Manager before retrying.")
    return str(message_id)


def enqueue_invoice_dispatch(bill: Dict[str, Any]) -> Dict[str, Any]:
    if bill.get("status") != "Paid":
        raise ValueError("WhatsApp dispatch is allowed only after the invoice is fully paid.")
    if not bill.get("whatsapp_opt_in"):
        return {"status": "skipped"}
    customer = bill.get("customer") or {}
    phone = normalize_phone(customer.get("phone", ""))
    settings = get_whatsapp_settings()
    if not settings.get("enabled"):
        return {"status": "disabled"}
    profiles = load_json("customers", [])
    profile = next(
        (entry for entry in profiles if _phone_matches(entry.get("phone"), phone)),
        None
    )
    if not profile or not profile.get("whatsapp_opt_in"):
        return {"status": "skipped"}
    job = {
        "id": str(uuid.uuid4()),
        "idempotency_key": f"invoice:{bill.get('invoice_number')}",
        "invoice_number": str(bill.get("invoice_number") or ""),
        "customer_phone": phone,
        "status": "queued",
        "attempt_count": 0,
        "automatic_retry_count": 0,
        "manual_retry_count": 0,
        "next_attempt_at": _utcnow().isoformat(),
        "created_at": _utcnow().isoformat(),
        "updated_at": _utcnow().isoformat(),
    }
    saved = cloud_enqueue_whatsapp_job(job)
    if not saved:
        raise RuntimeError("Could not persist WhatsApp dispatch job to Supabase.")
    return {"status": saved.get("status", "queued"), "job_id": saved.get("id")}


def _set_bill_whatsapp_status(invoice_number: str, status: str, error: str = "") -> None:
    bills = load_json("bills", [])
    for bill in bills:
        if bill.get("invoice_number") == invoice_number:
            bill["whatsapp_status"] = status
            if error:
                bill["whatsapp_error"] = error[:500]
            else:
                bill.pop("whatsapp_error", None)
            save_json("bills", bills)
            return


def process_due_whatsapp_jobs() -> int:
    settings = get_whatsapp_settings()
    if not settings.get("enabled") or not cloud_whatsapp_table_ready():
        return 0
    now = _utcnow()
    sending_jobs = cloud_get_whatsapp_jobs(limit=100, status="sending") or []
    for job in sending_jobs:
        updated = job.get("updated_at")
        try:
            updated_at = datetime.fromisoformat(str(updated).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            updated_at = now
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=timezone.utc)
        if (now - updated_at).total_seconds() > 300:
            message = "Worker stopped during send; delivery outcome is unknown. Verify in WhatsApp Manager before retrying."
            cloud_update_whatsapp_job(job["id"], {
                "status": "unknown",
                "last_error": message,
                "updated_at": now.isoformat(),
            })
            _set_bill_whatsapp_status(job.get("invoice_number", ""), "unknown", message)

    due_jobs = cloud_get_whatsapp_jobs(limit=20, due_before=now.isoformat())
    if due_jobs is None:
        return 0
    processed = 0
    for job in due_jobs:
        if job.get("status") not in ("queued", "retry"):
            continue
        attempt = int(job.get("attempt_count", 0) or 0) + 1
        started = _utcnow()
        if not cloud_claim_whatsapp_job(job["id"], attempt, started.isoformat()):
            continue
        processed += 1
        bills = load_json("bills", [])
        bill = next((entry for entry in bills if entry.get("invoice_number") == job.get("invoice_number")), None)
        if not bill:
            error = "Invoice record is not available in local/cloud storage."
            cloud_update_whatsapp_job(job["id"], {"status": "failed", "last_error": error, "updated_at": _utcnow().isoformat()})
            _set_bill_whatsapp_status(job.get("invoice_number", ""), "failed", error)
            continue
        profiles = load_json("customers", [])
        current_customer = next(
            (entry for entry in profiles if _phone_matches(entry.get("phone"), job.get("customer_phone", ""))),
            None
        )
        if not bill.get("whatsapp_opt_in") or not current_customer or not current_customer.get("whatsapp_opt_in"):
            error = "Customer WhatsApp consent is no longer recorded; dispatch skipped."
            updated = cloud_update_whatsapp_job(job["id"], {
                "status": "skipped",
                "last_error": error,
                "updated_at": _utcnow().isoformat(),
            })
            _set_bill_whatsapp_status(
                job.get("invoice_number", ""),
                "skipped" if updated else "unknown",
                error if updated else "Could not persist the consent-based cancellation; verify queue state before any retry.",
            )
            continue

        result_status = "failed"
        try:
            message_id = send_invoice_pdf(bill, job.get("customer_phone"))
            finished = _utcnow().isoformat()
            fields = {
                "status": "sent",
                "provider_message_id": message_id,
                "sent_at": finished,
                "updated_at": finished,
                "last_error": None,
            }
            updated = cloud_update_whatsapp_job(job["id"], fields)
            if updated:
                _set_bill_whatsapp_status(job.get("invoice_number", ""), "sent")
                result_status = "sent"
            else:
                error = "Meta accepted the message, but its provider ID could not be saved; verify WhatsApp Manager."
                _set_bill_whatsapp_status(job.get("invoice_number", ""), "unknown", error)
                result_status = "unknown"
        except WhatsAppDeliveryUnknown as exc:
            error = str(exc)[:500]
            updated = cloud_update_whatsapp_job(job["id"], {
                "status": "unknown",
                "last_error": error,
                "updated_at": _utcnow().isoformat(),
            })
            _set_bill_whatsapp_status(
                job.get("invoice_number", ""),
                "unknown",
                error if updated else "Send outcome is unknown and queue update failed; verify WhatsApp Manager.",
            )
            result_status = "unknown"
        except WhatsAppAPIError as exc:
            error = str(exc)[:500]
            retry_count = int(job.get("automatic_retry_count", 0) or 0) + 1
            retry = exc.retryable and retry_count < 6
            delay_seconds = min(3600, 30 * (2 ** max(0, attempt - 1)))
            fields = {
                "status": "retry" if retry else "failed",
                "automatic_retry_count": retry_count,
                "last_error": error,
                "updated_at": _utcnow().isoformat(),
                "next_attempt_at": (_utcnow() + timedelta(seconds=delay_seconds)).isoformat() if retry else None,
            }
            updated = cloud_update_whatsapp_job(job["id"], fields)
            next_status = fields["status"] if updated else "unknown"
            next_error = error if updated else "Could not persist send status; check the provider before retrying."
            _set_bill_whatsapp_status(job.get("invoice_number", ""), next_status, next_error)
            result_status = next_status
        except Exception as exc:
            error = f"{type(exc).__name__}: {sanitize_whatsapp_error(exc)}"
            updated = cloud_update_whatsapp_job(job["id"], {
                "status": "failed",
                "last_error": error,
                "updated_at": _utcnow().isoformat(),
            })
            _set_bill_whatsapp_status(
                job.get("invoice_number", ""),
                "failed" if updated else "unknown",
                error if updated else "Could not persist send failure state; verify queue state before retrying.",
            )
            result_status = "failed" if updated else "unknown"
        log_activity("WHATSAPP_DISPATCH", f"Invoice {job.get('invoice_number')} attempt {attempt}: {result_status}.")
    return processed


def retry_whatsapp_job(job_id: str) -> Dict[str, Any]:
    from backend.cloud_db import cloud_get_whatsapp_job
    job = cloud_get_whatsapp_job(job_id)
    if not job:
        raise LookupError("WhatsApp dispatch job not found.")
    if job.get("status") not in ("failed", "retry"):
        raise ValueError("Only failed or safely retryable WhatsApp jobs can be retried. Unknown sends must be checked in WhatsApp Manager first.")
    now = _utcnow().isoformat()
    fields = {
        "status": "queued",
        "automatic_retry_count": 0,
        "manual_retry_count": int(job.get("manual_retry_count", 0) or 0) + 1,
        "next_attempt_at": now,
        "updated_at": now,
        "last_error": None,
    }
    if not cloud_update_whatsapp_job(job_id, fields):
        raise RuntimeError("Could not queue WhatsApp retry.")
    _set_bill_whatsapp_status(job.get("invoice_number", ""), "queued")
    return {"status": "queued", "job_id": job_id}


def verify_webhook_signature(raw_body: bytes, signature: str) -> bool:
    secret = _app_secret()
    if not secret or not signature.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def process_webhook_payload(payload: Dict[str, Any]) -> int:
    processed = 0
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            for status_event in value.get("statuses", []):
                message_id = status_event.get("id")
                provider_status = str(status_event.get("status") or "").lower()
                job = cloud_find_whatsapp_job(str(message_id or ""))
                if not job:
                    continue
                mapped = provider_status if provider_status in ("sent", "delivered", "read", "failed") else None
                if not mapped:
                    continue
                status_rank = {"unknown": 0, "queued": 0, "sending": 0, "retry": 0, "sent": 1, "delivered": 2, "read": 3, "failed": 4, "skipped": 5}
                current = str(job.get("status", ""))
                if current == "skipped" or (current in ("delivered", "read") and mapped in ("sent", "delivered", "failed")):
                    continue
                if current == "failed" and mapped in ("sent", "delivered", "read"):
                    pass
                elif status_rank.get(mapped, 0) < status_rank.get(current, 0):
                    continue
                now = _utcnow().isoformat()
                fields: Dict[str, Any] = {
                    "status": mapped,
                    "last_webhook_at": now,
                    "updated_at": now,
                }
                if mapped in ("delivered", "read"):
                    fields[f"{mapped}_at"] = now
                if mapped == "sent":
                    fields["sent_at"] = now
                if mapped == "failed":
                    errors = status_event.get("errors", [])
                    message = errors[0].get("title") or errors[0].get("message") if errors else "Meta reported delivery failure."
                    fields["last_error"] = str(message)[:500]
                else:
                    fields["last_error"] = None
                if not cloud_update_whatsapp_job(job["id"], fields):
                    raise RuntimeError("Could not persist the WhatsApp delivery status.")
                _set_bill_whatsapp_status(job.get("invoice_number", ""), mapped, fields.get("last_error") or "")
                processed += 1
    return processed


def send_test_invoice(phone: str) -> Dict[str, Any]:
    normalized = normalize_phone(phone)
    now = _utcnow()
    bill = {
        "invoice_number": f"TEST-{now.strftime('%Y%m%d%H%M%S')}",
        "created_at": now.isoformat(),
        "created_at_display": now.strftime("%d %b %Y, %I:%M %p"),
        "customer": {"name": "Admin WhatsApp Test", "phone": normalized},
        "items": [{"name": "WhatsApp PDF delivery test", "quantity": 1, "price": 1.0, "total": 1.0}],
        "subtotal": 1.0,
        "discount_amount": 0.0,
        "tax_enabled": False,
        "tax_amount": 0.0,
        "rounded_total": 1.0,
        "amount_paid": 1.0,
        "payment_mode": "Test",
        "status": "Paid",
    }
    message_id = send_invoice_pdf(bill, normalized)
    log_activity("WHATSAPP_TEST", f"Admin sent a WhatsApp test invoice to {normalized[-4:].rjust(len(normalized), '*')}.")
    return {"status": "sent", "provider_message_id": message_id}
