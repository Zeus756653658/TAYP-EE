import copy
import hashlib
import hmac
import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from pydantic import ValidationError

from backend.routers import billing, expenses
from backend.routers.billing import ConfirmPaymentSchema, CreateBillSchema
from backend import database, whatsapp


class PaymentStateTests(unittest.TestCase):
    def setUp(self):
        self.store = {
            "shop_settings": {"invoice_prefix": "INV", "next_invoice_number": 10},
            "customers": [{
                "id": "CUST-1",
                "name": "Test Customer",
                "phone": "9876543210",
                "whatsapp_opt_in": False,
                "total_visits": 0,
                "total_spend": 0.0,
                "loyalty_points": 0,
            }],
            "bills": [],
            "stock": [],
        }

    def _load(self, key, default=None):
        return copy.deepcopy(self.store.get(key, default))

    def _save(self, key, data, skip_cloud=False):
        self.store[key] = copy.deepcopy(data)
        return True

    def _create(self, **overrides):
        body = {
            "customer": {"name": "Test Customer", "phone": "9876543210"},
            "items": [{
                "id": "SVC-1", "name": "Service", "category": "Service",
                "type": "service", "price": 100, "quantity": 1, "total": 100
            }],
            "subtotal": 100,
            "grand_total": 100,
            "rounded_total": 100,
            "payment_mode": "Cash",
            "payment_confirmed": True,
            "whatsapp_opt_in": False,
        }
        body.update(overrides)
        with patch.object(billing, "load_json", side_effect=self._load), \
             patch.object(billing, "save_json", side_effect=self._save), \
             patch.object(billing, "log_activity"), \
             patch.object(billing, "_queue_whatsapp_if_eligible"):
            return billing.create_bill(CreateBillSchema(**body))["bill"]

    def test_upi_is_pending_until_cashier_confirms_receipt(self):
        bill = self._create(payment_mode="UPI", payment_confirmed=False)
        self.assertEqual(bill["status"], "Pending")
        self.assertEqual(bill["amount_paid"], 0)
        self.assertEqual(bill["outstanding_amount"], 100)
        self.assertEqual(bill["payment_history"], [])

    def test_split_payment_tracks_cash_upi_and_card(self):
        bill = self._create(
            payment_mode="Split",
            split_details={"Cash": 30, "UPI": 20, "Card": 50},
            payment_confirmed=True,
        )
        self.assertEqual(bill["status"], "Paid")
        self.assertEqual(bill["amount_paid"], 100)
        self.assertEqual(bill["outstanding_amount"], 0)
        self.assertEqual([entry["mode"] for entry in bill["payment_history"]], ["Cash", "UPI", "Card"])

    def test_wallet_and_khata_payment_modes_are_rejected(self):
        for mode in ("Wallet", "Khata"):
            with self.subTest(mode=mode), self.assertRaises(ValidationError):
                CreateBillSchema(
                    items=[],
                    subtotal=0,
                    grand_total=0,
                    rounded_total=0,
                    payment_mode=mode,
                )

    def test_wallet_and_khata_are_rejected_as_split_methods(self):
        for mode in ("Wallet", "Khata"):
            with self.subTest(mode=mode), self.assertRaises(HTTPException) as error:
                self._create(
                    payment_mode="Split",
                    split_details={mode: 100},
                    payment_confirmed=True,
                )
            self.assertEqual(error.exception.status_code, 400)

    def test_split_payment_must_total_the_invoice(self):
        with self.assertRaises(HTTPException) as error:
            self._create(
                payment_mode="Split",
                split_details={"Cash": 99.99},
                payment_confirmed=True,
            )
        self.assertEqual(error.exception.status_code, 400)
        self.assertEqual(self.store["bills"], [])

    def test_confirm_payment_updates_state_and_queues_only_when_fully_paid(self):
        pending_bill = {
            "invoice_number": "INV-PENDING", "status": "Pending", "payment_mode": "UPI",
            "rounded_total": 100, "amount_paid": 0, "outstanding_amount": 100,
            "whatsapp_opt_in": True, "customer": {"phone": "9876543210"},
        }
        self.store["bills"] = [pending_bill]
        with patch.object(billing, "load_json", side_effect=self._load), \
             patch.object(billing, "save_json", side_effect=self._save), \
             patch.object(billing, "log_activity"), \
             patch.object(billing, "_queue_whatsapp_if_eligible") as queue:
            partial = billing.confirm_bill_payment("INV-PENDING", ConfirmPaymentSchema(amount=99.99))
            self.assertEqual(partial["bill"]["status"], "PartiallyPaid")
            queue.assert_not_called()
            paid = billing.confirm_bill_payment("INV-PENDING", ConfirmPaymentSchema())

        self.assertEqual(paid["bill"]["status"], "Paid")
        self.assertEqual(paid["bill"]["amount_paid"], 100)
        self.assertEqual(paid["bill"]["outstanding_amount"], 0)
        self.assertEqual(len(paid["bill"]["payment_history"]), 2)
        queue.assert_called_once()

    def test_eod_collection_uses_payment_events_not_outstanding_invoice_value(self):
        self.store["bills"] = [
            {
                "created_at": "2026-01-02T09:00:00",
                "rounded_total": 100,
                "payment_history": [
                    {"mode": "Cash", "amount": 40, "recorded_at": "2026-01-02T09:00:00", "source": "sale"},
                ],
            },
            {
                "created_at": "2026-01-02T11:00:00", "rounded_total": 50,
                "payment_mode": "Card", "status": "Pending", "amount_paid": 0,
            },
        ]
        self.store["bills"].append({
            "created_at": "2026-01-02T12:00:00", "rounded_total": 20,
            "payment_mode": "Legacy", "status": "Paid", "amount_paid": 20,
            "payment_history": [
                {"mode": "Wallet", "amount": 20, "recorded_at": "2026-01-02T12:00:00", "source": "legacy"}
            ],
        })
        with patch.object(expenses, "load_json", side_effect=self._load):
            report = expenses.get_eod_closing("2026-01-02")
        self.assertEqual(report["total_revenue"], 170)
        self.assertEqual(report["breakdown"]["cash_collected"], 40)
        self.assertEqual(report["breakdown"]["upi_collected"], 0)
        self.assertEqual(report["breakdown"]["card_collected"], 0)
        self.assertNotIn("wallet_collected", report["breakdown"])
        self.assertNotIn("khata_collected", report["breakdown"])


class LegacyPaymentDataRemovalTests(unittest.TestCase):
    def test_migration_removes_balances_history_and_unpaid_khata_invoices(self):
        store = {
            "customers": [{
                "id": "CUST-1", "wallet_balance": 125, "khata_balance": 80,
                "khata_payment_history": [{"amount": 80}],
            }],
            "bills": [
                {
                    "invoice_number": "INV-KHATA", "payment_mode": "Khata",
                    "status": "Unpaid", "outstanding_amount": 80,
                },
                {
                    "invoice_number": "INV-WALLET", "payment_mode": "Wallet",
                    "status": "Paid", "outstanding_amount": 0,
                    "customer": {"wallet_balance": 125, "khata_balance": 80},
                    "payment_history": [
                        {"mode": "Wallet", "amount": 100, "source": "sale"},
                        {"mode": "Cash", "amount": 10, "source": "khata_settlement"},
                    ],
                    "khata_settled_at": "2026-01-01T10:00:00",
                },
            ],
            "activity_log": [
                {"action": "WALLET_RECHARGE"},
                {"action": "KHATA_SETTLEMENT"},
                {"action": "BILL_GENERATED"},
            ],
        }

        def load(key, default=None):
            return copy.deepcopy(store.get(key, default))

        def save(key, value, skip_cloud=False):
            store[key] = copy.deepcopy(value)
            return True

        with patch.object(database, "load_json", side_effect=load), \
             patch.object(database, "save_json", side_effect=save), \
             patch.object(database, "get_cloud_config", return_value={
                 "is_connected": True, "tables_created": True,
             }), patch.object(database, "cloud_delete_record", return_value=True) as cloud_delete:
            database.purge_removed_wallet_khata_data()

        cloud_delete.assert_called_once_with("bills", "invoice_number", "INV-KHATA")
        self.assertNotIn("wallet_balance", store["customers"][0])
        self.assertNotIn("khata_balance", store["customers"][0])
        self.assertNotIn("khata_payment_history", store["customers"][0])
        self.assertEqual([bill["invoice_number"] for bill in store["bills"]], ["INV-WALLET"])
        legacy_bill = store["bills"][0]
        self.assertEqual(legacy_bill["payment_mode"], "Legacy")
        self.assertEqual(legacy_bill["payment_history"], [])
        self.assertNotIn("khata_settled_at", legacy_bill)
        self.assertEqual(legacy_bill["customer"], {})
        self.assertEqual(store["activity_log"], [{"action": "BILL_GENERATED"}])


class WhatsAppServiceTests(unittest.TestCase):
    def test_message_template_and_phone_normalization(self):
        whatsapp.validate_message_template(whatsapp.DEFAULT_MESSAGE_TEMPLATE)
        self.assertEqual(whatsapp.normalize_phone("98765 43210"), "919876543210")
        self.assertEqual(whatsapp.normalize_phone("+447911123456"), "447911123456")
        with self.assertRaises(ValueError):
            whatsapp.normalize_phone("123")
        with self.assertRaises(ValueError):
            whatsapp.validate_message_template("Hello\nThank You!")

    def test_admin_settings_never_return_full_credentials(self):
        secret = "Meta-Access-Token-Do-Not-Expose"
        with patch.object(whatsapp, "get_whatsapp_settings", return_value={"enabled": False}), \
             patch.object(whatsapp, "_get_secrets", return_value={
                 "access_token": secret, "app_secret": "app-secret", "verify_token": "verify-token",
             }), patch.object(whatsapp, "cloud_whatsapp_table_ready", return_value=True):
            result = whatsapp.get_admin_whatsapp_settings()
        self.assertNotIn(secret, repr(result))
        self.assertEqual(result["credentials"]["access_token_masked"], "••••pose")

    def test_pdf_generation_returns_a_pdf_for_paid_invoice(self):
        bill = {
            "status": "Paid", "invoice_number": "INV-42", "created_at_display": "02 Jan 2026",
            "customer": {"name": "Customer"}, "items": [{"name": "Service", "quantity": 1, "price": 10, "total": 10}],
            "subtotal": 10, "rounded_total": 10, "amount_paid": 10, "payment_mode": "Cash",
        }
        with patch.object(whatsapp, "load_json", side_effect=lambda key, default=None: {}):
            content = whatsapp.build_invoice_pdf(bill)
        self.assertTrue(content.startswith(b"%PDF-"))

    def test_sender_uploads_pdf_and_sends_document_template(self):
        media_response = MagicMock(status_code=200)
        media_response.json.return_value = {"id": "media-1"}
        message_response = MagicMock(status_code=200)
        message_response.json.return_value = {"messages": [{"id": "wamid.1"}]}
        bill = {
            "status": "Paid", "invoice_number": "INV-42", "created_at_display": "02 Jan 2026",
            "customer": {"name": "Customer", "phone": "9876543210"},
            "items": [], "rounded_total": 10,
        }
        with patch.object(whatsapp, "get_whatsapp_settings", return_value={
            "phone_number_id": "1234567890", "graph_api_version": "v23.0",
            "template_name": "paid_invoice", "template_language": "en_US",
        }), patch.object(whatsapp, "_access_token", return_value="secret"), \
             patch.object(whatsapp, "build_invoice_pdf", return_value=b"%PDF-test"), \
             patch.object(whatsapp, "load_json", return_value={"shop_name": "Test Shop"}), \
             patch.object(whatsapp.requests, "post", side_effect=[media_response, message_response]) as post:
            message_id = whatsapp.send_invoice_pdf(bill)

        self.assertEqual(message_id, "wamid.1")
        self.assertEqual(post.call_count, 2)
        payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["template"]["components"][0]["parameters"][0]["document"]["id"], "media-1")
        self.assertEqual(len(payload["template"]["components"][1]["parameters"]), 5)

    def test_enqueue_requires_opt_in_and_uses_invoice_idempotency_key(self):
        bill = {
            "status": "Paid", "invoice_number": "INV-42", "whatsapp_opt_in": False,
            "customer": {"phone": "9876543210"},
        }
        with patch.object(whatsapp, "cloud_enqueue_whatsapp_job") as enqueue:
            result = whatsapp.enqueue_invoice_dispatch(bill)
        self.assertEqual(result["status"], "skipped")
        enqueue.assert_not_called()

        bill["whatsapp_opt_in"] = True
        customer = {"phone": "9876543210", "whatsapp_opt_in": True}
        with patch.object(whatsapp, "get_whatsapp_settings", return_value={"enabled": True}), \
             patch.object(whatsapp, "cloud_whatsapp_table_ready", return_value=True), \
             patch.object(whatsapp, "load_json", return_value=[customer]), \
             patch.object(whatsapp, "cloud_enqueue_whatsapp_job", return_value={"id": "job-1", "status": "queued"}) as enqueue:
            first = whatsapp.enqueue_invoice_dispatch(bill)
            second = whatsapp.enqueue_invoice_dispatch(bill)
        self.assertEqual(first["status"], "queued")
        self.assertEqual(second["status"], "queued")
        first_key = enqueue.call_args_list[0].args[0]["idempotency_key"]
        second_key = enqueue.call_args_list[1].args[0]["idempotency_key"]
        self.assertEqual(first_key, "invoice:INV-42")
        self.assertEqual(second_key, first_key)

    def test_retryable_provider_failure_uses_backoff_and_unknown_send_is_not_retried(self):
        job = {
            "id": "job-1", "invoice_number": "INV-42", "customer_phone": "919876543210",
            "status": "queued", "attempt_count": 0,
        }
        bill = {
            "invoice_number": "INV-42", "status": "Paid", "whatsapp_opt_in": True,
            "customer": {"phone": "9876543210"},
        }
        customer = {"phone": "9876543210", "whatsapp_opt_in": True}
        updates = []
        with patch.object(whatsapp, "cloud_whatsapp_table_ready", return_value=True), \
             patch.object(whatsapp, "cloud_get_whatsapp_jobs", side_effect=[[], [job]]), \
             patch.object(whatsapp, "get_whatsapp_settings", return_value={"enabled": True}), \
             patch.object(whatsapp, "cloud_claim_whatsapp_job", return_value=True), \
             patch.object(whatsapp, "cloud_update_whatsapp_job", side_effect=lambda job_id, fields: updates.append(fields) or True), \
             patch.object(whatsapp, "load_json", side_effect=lambda key, default=None: {"bills": [bill], "customers": [customer]}.get(key, default)), \
             patch.object(whatsapp, "send_invoice_pdf", side_effect=whatsapp.WhatsAppAPIError("rate limited", retryable=True)), \
             patch.object(whatsapp, "_set_bill_whatsapp_status"), patch.object(whatsapp, "log_activity"):
            self.assertEqual(whatsapp.process_due_whatsapp_jobs(), 1)
        retry_update = next(update for update in updates if update.get("status") == "retry")
        self.assertTrue(retry_update["next_attempt_at"])

        updates.clear()
        with patch.object(whatsapp, "cloud_whatsapp_table_ready", return_value=True), \
             patch.object(whatsapp, "cloud_get_whatsapp_jobs", side_effect=[[], [job]]), \
             patch.object(whatsapp, "get_whatsapp_settings", return_value={"enabled": True}), \
             patch.object(whatsapp, "cloud_claim_whatsapp_job", return_value=True), \
             patch.object(whatsapp, "cloud_update_whatsapp_job", side_effect=lambda job_id, fields: updates.append(fields) or True), \
             patch.object(whatsapp, "load_json", side_effect=lambda key, default=None: {"bills": [bill], "customers": [customer]}.get(key, default)), \
             patch.object(whatsapp, "send_invoice_pdf", side_effect=whatsapp.WhatsAppDeliveryUnknown("outcome unknown")), \
             patch.object(whatsapp, "_set_bill_whatsapp_status"), patch.object(whatsapp, "log_activity"):
            self.assertEqual(whatsapp.process_due_whatsapp_jobs(), 1)
        self.assertTrue(any(update.get("status") == "unknown" for update in updates))
        self.assertFalse(any(update.get("status") == "retry" for update in updates))

    def test_webhook_reconciles_provider_delivery_status(self):
        job = {"id": "job-1", "invoice_number": "INV-42", "status": "sent"}
        payload = {"entry": [{"changes": [{"value": {"statuses": [{"id": "wamid.1", "status": "delivered"}]}}]}]}
        with patch.object(whatsapp, "cloud_find_whatsapp_job", return_value=job), \
             patch.object(whatsapp, "cloud_update_whatsapp_job", return_value=True) as update, \
             patch.object(whatsapp, "_set_bill_whatsapp_status") as bill_status:
            self.assertEqual(whatsapp.process_webhook_payload(payload), 1)
        self.assertEqual(update.call_args.args[0], "job-1")
        self.assertEqual(update.call_args.args[1]["status"], "delivered")
        bill_status.assert_called_once_with("INV-42", "delivered", "")

        with patch.object(whatsapp, "cloud_find_whatsapp_job", return_value={**job, "status": "read"}), \
             patch.object(whatsapp, "cloud_update_whatsapp_job") as update:
            self.assertEqual(whatsapp.process_webhook_payload(payload), 0)
        update.assert_not_called()

        with patch.object(whatsapp, "cloud_find_whatsapp_job", return_value=job), \
             patch.object(whatsapp, "cloud_update_whatsapp_job", return_value=False):
            with self.assertRaises(RuntimeError):
                whatsapp.process_webhook_payload(payload)

    def test_queued_invoice_is_skipped_after_customer_revokes_opt_in(self):
        job = {
            "id": "job-1", "invoice_number": "INV-42", "customer_phone": "919876543210",
            "status": "queued", "attempt_count": 0,
        }
        bill = {
            "invoice_number": "INV-42", "status": "Paid", "whatsapp_opt_in": True,
            "customer": {"phone": "9876543210"},
        }
        customer = {"phone": "9876543210", "whatsapp_opt_in": False}
        updates = []
        with patch.object(whatsapp, "cloud_whatsapp_table_ready", return_value=True), \
             patch.object(whatsapp, "cloud_get_whatsapp_jobs", side_effect=[[], [job]]), \
             patch.object(whatsapp, "get_whatsapp_settings", return_value={"enabled": True}), \
             patch.object(whatsapp, "cloud_claim_whatsapp_job", return_value=True), \
             patch.object(whatsapp, "cloud_update_whatsapp_job", side_effect=lambda job_id, fields: updates.append(fields) or True), \
             patch.object(whatsapp, "load_json", side_effect=lambda key, default=None: {"bills": [bill], "customers": [customer]}.get(key, default)), \
             patch.object(whatsapp, "send_invoice_pdf") as send, \
             patch.object(whatsapp, "_set_bill_whatsapp_status"), patch.object(whatsapp, "log_activity"):
            self.assertEqual(whatsapp.process_due_whatsapp_jobs(), 1)
        self.assertTrue(any(update.get("status") == "skipped" for update in updates))
        send.assert_not_called()

    def test_webhook_signature_is_compared_to_hmac(self):
        body = b'{"object":"whatsapp_business_account"}'
        expected = "sha256=" + hmac.new(b"app-secret", body, hashlib.sha256).hexdigest()
        with patch.object(whatsapp, "_app_secret", return_value="app-secret"):
            self.assertTrue(whatsapp.verify_webhook_signature(body, expected))
            self.assertFalse(whatsapp.verify_webhook_signature(body, "sha256=invalid"))


if __name__ == "__main__":
    unittest.main()
