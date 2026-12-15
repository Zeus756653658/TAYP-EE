import math
from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime
import io
import urllib.parse
import qrcode
from backend.database import load_json, save_json, log_activity
from backend.finance import transaction_lock

router = APIRouter(prefix="/api/billing", tags=["Billing & Invoicing"])
_billing_lock = transaction_lock

class CartItemSchema(BaseModel):
    id: str
    name: str
    category: str
    type: Literal["service", "product"] = "service"
    price: float
    quantity: int = 1
    staff_id: Optional[str] = ""
    staff_name: Optional[str] = "Default"
    staff_commission: Optional[float] = 0.0
    discount_amount: Optional[float] = 0.0
    total: float

class CreateBillSchema(BaseModel):
    customer: Optional[Dict[str, Any]] = None
    items: List[CartItemSchema]
    discount_type: Literal["flat", "percent"] = "flat"
    discount_value: float = 0.0
    discount_amount: float = 0.0
    tax_enabled: bool = True
    tax_percent: float = 18.0
    tax_amount: float = 0.0
    subtotal: float
    grand_total: float
    rounded_total: float
    payment_mode: Literal["Cash", "UPI", "Card", "Split"] = "Cash"
    split_details: Optional[Dict[str, float]] = None
    payment_confirmed: bool = False
    whatsapp_opt_in: bool = False
    notes: Optional[str] = ""
    cashier: str = "Admin"

class ConfirmPaymentSchema(BaseModel):
    amount: Optional[float] = Field(default=None, gt=0)


def _money(value: float) -> float:
    if not math.isfinite(value):
        raise HTTPException(status_code=400, detail="Payment amounts must be finite numbers.")
    return round(value, 2)


def _initial_payment_history(
    payment_mode: str,
    split_details: Optional[Dict[str, float]],
    paid_amount: float,
    payment_confirmed: bool,
    recorded_at: str
) -> List[Dict[str, Any]]:
    entries = []
    if payment_mode == "Split" and payment_confirmed:
        for mode, amount in (split_details or {}).items():
            if amount > 0:
                entries.append({"mode": mode, "amount": amount, "recorded_at": recorded_at, "source": "sale"})
    elif paid_amount > 0:
        entries.append({
            "mode": payment_mode,
            "amount": paid_amount,
            "recorded_at": recorded_at,
            "source": "sale",
        })
    return entries


def _queue_whatsapp_if_eligible(bill: Dict[str, Any], bills: List[Dict[str, Any]]) -> None:
    if bill.get("status") != "Paid":
        bill["whatsapp_status"] = "waiting_payment"
    elif not bill.get("whatsapp_opt_in"):
        bill["whatsapp_status"] = "skipped"
        bill["whatsapp_error"] = "Customer has not opted in to WhatsApp invoices."
    elif not (bill.get("customer") or {}).get("phone"):
        bill["whatsapp_status"] = "skipped"
        bill["whatsapp_error"] = "Customer phone number is missing."
    else:
        try:
            from backend.whatsapp import enqueue_invoice_dispatch
            result = enqueue_invoice_dispatch(bill)
            bill["whatsapp_status"] = result.get("status", "queued")
            bill.pop("whatsapp_error", None)
        except Exception as exc:
            bill["whatsapp_status"] = "failed"
            bill["whatsapp_error"] = str(exc)[:300]
            log_activity("WHATSAPP_ENQUEUE_FAILED", f"Invoice {bill.get('invoice_number')}: {str(exc)[:200]}")
    save_json("bills", bills)


@router.get("/next-invoice")
def get_next_invoice_number():
    shop = load_json("shop_settings", {"invoice_prefix": "INV", "next_invoice_number": 1001})
    prefix = shop.get("invoice_prefix", "INV")
    next_num = shop.get("next_invoice_number", 1001)
    return {"invoice_number": f"{prefix}-{next_num}"}

@router.get("/upi-qr")
def generate_upi_qr(amount: float = Query(..., gt=0), invoice: str = "INV-0000"):
    """Generates dynamic UPI QR Code PNG for instant scan & pay."""
    upi_settings = load_json("upi_settings", {
        "upi_id": "taypee@upi",
        "merchant_name": "TAYP EE",
        "merchant_code": "5411"
    })
    vpa = upi_settings.get("upi_id", "taypee@upi")
    name = upi_settings.get("merchant_name", "TAYP EE")
    
    # UPI URI standard: upi://pay?pa=...&pn=...&am=...&tn=...&cu=INR
    params = {
        "pa": vpa,
        "pn": name,
        "am": f"{amount:.2f}",
        "tn": f"Bill {invoice}",
        "cu": "INR"
    }
    upi_string = f"upi://pay?{urllib.parse.urlencode(params)}"
    
    qr = qrcode.QRCode(
        version=1,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=2,
    )
    qr.add_data(upi_string)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0F172A", back_color="white")
    
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    return Response(content=buf.getvalue(), media_type="image/png")

@router.post("/create-bill")
def create_bill(bill_req: CreateBillSchema):
    if not bill_req.items:
        raise HTTPException(status_code=400, detail="Cart cannot be empty")
    if bill_req.rounded_total < 0:
        raise HTTPException(status_code=400, detail="Invoice total cannot be negative.")

    with _billing_lock:
        total = _money(bill_req.rounded_total)
        original_customers = load_json("customers", [])
        customers = [dict(customer) for customer in original_customers]
        customer = None
        phone = str((bill_req.customer or {}).get("phone") or "").strip()
        if phone:
            customer = next((entry for entry in customers if entry.get("phone") == phone), None)

        split = None
        if bill_req.payment_mode == "Split":
            split = {}
            for mode, value in (bill_req.split_details or {}).items():
                if mode not in ("Cash", "UPI", "Card"):
                    raise HTTPException(status_code=400, detail=f"Unsupported split payment mode: {mode}")
                amount = _money(value)
                if amount < 0:
                    raise HTTPException(status_code=400, detail="Split payment amounts cannot be negative.")
                split[mode] = amount
            if _money(sum(split.values())) != total:
                raise HTTPException(status_code=400, detail="Split payment amounts must equal the invoice total.")
            if not bill_req.payment_confirmed:
                raise HTTPException(status_code=400, detail="Confirm the received split payments before saving the invoice.")

        paid_amount = total if bill_req.payment_confirmed else 0.0

        outstanding_amount = _money(total - paid_amount)
        if outstanding_amount == 0:
            paid_amount = total
            outstanding_amount = 0.0
            payment_status = "Paid"
        elif paid_amount > 0:
            payment_status = "PartiallyPaid"
        else:
            payment_status = "Pending"

        shop = load_json("shop_settings", {"invoice_prefix": "INV", "next_invoice_number": 1001})
        original_shop = dict(shop)
        prefix = shop.get("invoice_prefix", "INV")
        next_num = int(shop.get("next_invoice_number", 1001))
        invoice_number = f"{prefix}-{next_num}"
        shop["next_invoice_number"] = next_num + 1

        now = datetime.now()
        bill_data = bill_req.model_dump()
        bill_data["split_details"] = split if split is not None else bill_req.split_details
        bill_data["invoice_number"] = invoice_number
        bill_data["created_at"] = now.isoformat()
        bill_data["created_at_display"] = now.strftime("%d %b %Y, %I:%M %p")
        bill_data["status"] = payment_status
        bill_data["amount_paid"] = paid_amount
        bill_data["outstanding_amount"] = outstanding_amount
        bill_data["payment_confirmed"] = bill_req.payment_confirmed
        bill_data["payment_confirmed_at"] = now.isoformat() if paid_amount > 0 else None
        bill_data["payment_history"] = _initial_payment_history(
            bill_req.payment_mode,
            split,
            paid_amount,
            bill_req.payment_confirmed,
            now.isoformat(),
        )
        bill_data["whatsapp_status"] = "waiting_payment" if payment_status != "Paid" else "not_queued"

        if customer is not None:
            customer["total_visits"] = customer.get("total_visits", 0) + 1
            customer["total_spend"] = _money(customer.get("total_spend", 0.0) + total)
            customer["loyalty_points"] = customer.get("loyalty_points", 0) + int(total // 100)
            customer["whatsapp_opt_in"] = bool(bill_req.whatsapp_opt_in)
            customers[customers.index(next(entry for entry in customers if entry.get("phone") == phone))] = customer
        elif phone:
            customer = {
                "id": f"CUST-{len(customers) + 1:03d}",
                "name": (bill_req.customer or {}).get("name", "Guest"),
                "phone": phone,
                "email": (bill_req.customer or {}).get("email", ""),
                "address": (bill_req.customer or {}).get("address", ""),
                "notes": (bill_req.customer or {}).get("notes", ""),
                "whatsapp_opt_in": bool(bill_req.whatsapp_opt_in),
                "loyalty_points": int(total // 100),
                "total_visits": 1,
                "total_spend": total,
                "membership_tier": "Regular"
            }
            customers.append(customer)
            bill_data["customer"] = customer

        bills = load_json("bills", [])
        bills.insert(0, bill_data)
        if not save_json("shop_settings", shop):
            raise HTTPException(status_code=500, detail="Could not reserve the next invoice number.")
        if customer is not None and not save_json("customers", customers):
            save_json("shop_settings", original_shop)
            raise HTTPException(status_code=500, detail="Could not update customer payment data.")
        if not save_json("bills", bills):
            if customer is not None:
                save_json("customers", original_customers)
            save_json("shop_settings", original_shop)
            raise HTTPException(status_code=500, detail="Could not save invoice.")

        stock = load_json("stock", [])
        stock_modified = False
        for item in bill_req.items:
            if item.type == "product":
                for stock_item in stock:
                    if stock_item["product_id"] == item.id:
                        stock_item["current_stock"] = max(0, stock_item.get("current_stock", 0) - item.quantity)
                        stock_modified = True
        if stock_modified:
            save_json("stock", stock)

        log_activity(
            "BILL_GENERATED",
            f"Invoice {invoice_number} created for ₹{total} ({bill_req.payment_mode}, {payment_status}) by {bill_req.cashier}"
        )
        if payment_status == "Paid":
            _queue_whatsapp_if_eligible(bill_data, bills)

        return {
            "status": "success",
            "invoice_number": invoice_number,
            "bill": bill_data
        }


@router.post("/bills/{invoice_number}/confirm-payment")
def confirm_bill_payment(invoice_number: str, payment: ConfirmPaymentSchema):
    with _billing_lock:
        bills = load_json("bills", [])
        bill = next((entry for entry in bills if entry.get("invoice_number") == invoice_number), None)
        if bill is None:
            raise HTTPException(status_code=404, detail="Invoice not found.")
        if bill.get("status") == "Paid":
            return {"status": "success", "bill": bill, "already_paid": True}
        if bill.get("payment_mode") not in ("Cash", "UPI", "Card", "Split"):
            raise HTTPException(status_code=400, detail="This legacy payment method cannot be confirmed. Create a new invoice using a supported payment method.")

        outstanding = _money(float(bill.get("outstanding_amount", bill.get("rounded_total", 0)) or 0))
        amount = outstanding if payment.amount is None else _money(payment.amount)
        if amount <= 0 or amount > outstanding:
            raise HTTPException(status_code=400, detail="Confirmed payment must be greater than zero and no more than the outstanding amount.")

        bill["amount_paid"] = _money(float(bill.get("amount_paid", 0) or 0) + amount)
        bill["outstanding_amount"] = _money(max(0, outstanding - amount))
        bill["status"] = "Paid" if bill["outstanding_amount"] == 0 else "PartiallyPaid"
        confirmed_at = datetime.now().isoformat()
        bill["payment_confirmed"] = True
        bill["payment_confirmed_at"] = confirmed_at
        history = bill.get("payment_history")
        if not isinstance(history, list):
            history = []
            bill["payment_history"] = history
        history.append({
            "mode": bill.get("payment_mode", "Cash"),
            "amount": amount,
            "recorded_at": confirmed_at,
            "source": "payment_confirmation",
        })
        if not save_json("bills", bills):
            raise HTTPException(status_code=500, detail="Could not save payment confirmation.")
        log_activity("PAYMENT_CONFIRMED", f"Invoice {invoice_number}: received ₹{amount}; outstanding ₹{bill['outstanding_amount']}.")
        if bill["status"] == "Paid":
            _queue_whatsapp_if_eligible(bill, bills)
        return {"status": "success", "bill": bill}

@router.get("/bills")
def list_bills(limit: int = 50, date_filter: Optional[str] = None):
    bills = load_json("bills", [])
    if date_filter:
        bills = [b for b in bills if b.get("created_at", "").startswith(date_filter)]
    return bills[:limit]

@router.get("/bills/{invoice_number}")
def get_bill(invoice_number: str):
    bills = load_json("bills", [])
    for b in bills:
        if b.get("invoice_number") == invoice_number:
            return b
    raise HTTPException(status_code=404, detail="Invoice not found")


@router.get("/bills/{invoice_number}/pdf")
def get_bill_pdf(invoice_number: str):
    """Generates and streams the live A4 Invoice PDF inline for viewing/printing."""
    from fastapi.responses import Response
    from backend.whatsapp import build_invoice_pdf_bytes
    bills = load_json("bills", [])
    for b in bills:
        if b.get("invoice_number") == invoice_number:
            pdf_bytes = build_invoice_pdf_bytes(b)
            return Response(
                content=pdf_bytes,
                media_type="application/pdf",
                headers={"Content-Disposition": f"inline; filename={invoice_number}.pdf"}
            )
    raise HTTPException(status_code=404, detail="Invoice not found")


class EditInvoiceSchema(BaseModel):
    customer_name: Optional[str] = None
    customer_phone: Optional[str] = None
    payment_mode: Optional[str] = None
    discount_amount: Optional[float] = None
    notes: Optional[str] = None


@router.put("/bills/{invoice_number}")
def edit_bill_admin(invoice_number: str, payload: EditInvoiceSchema, request: Request):
    """Allows Administrator to edit an existing invoice's details & recalculate total."""
    from backend.routers.auth import get_request_user
    user = get_request_user(request)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only Administrator can edit saved invoices.")

    bills = load_json("bills", [])
    for b in bills:
        if b.get("invoice_number") == invoice_number:
            cust = b.get("customer") or {}
            if payload.customer_name is not None and payload.customer_name.strip():
                cust["name"] = payload.customer_name.strip()
            if payload.customer_phone is not None:
                cust["phone"] = payload.customer_phone.strip()
            b["customer"] = cust

            if payload.payment_mode is not None and payload.payment_mode.strip():
                b["payment_mode"] = payload.payment_mode.strip()
            if payload.discount_amount is not None:
                disc = max(0.0, float(payload.discount_amount))
                b["discount_amount"] = disc
                subtotal = float(b.get("subtotal", 0.0))
                tax_amt = float(b.get("tax_amount", 0.0))
                b["rounded_total"] = round(max(0.0, subtotal - disc + tax_amt))
            if payload.notes is not None:
                b["notes"] = payload.notes.strip()

            save_json("bills", bills)
            log_activity("INVOICE_EDIT", f"Admin edited invoice {invoice_number}", user=user.get("username", "Admin"))
            return {"status": "success", "bill": b}
    raise HTTPException(status_code=404, detail="Invoice not found")
