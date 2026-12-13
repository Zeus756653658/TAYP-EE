# WhatsApp Invoice Automation Setup

The POS sends a PDF invoice through the Meta WhatsApp Business Cloud API only after a bill is fully paid and the customer has opted in. It does not send for pending UPI/Card payments. The existing manual WhatsApp sharing action remains available.

## 1. Prepare Meta WhatsApp

1. Create/configure a Meta Business app with WhatsApp Cloud API and a production phone number.
2. Create and obtain approval for a WhatsApp message template with a **document header**. Use these five body variables, in order:
   1. Customer name
   2. Shop name
   3. Invoice number
   4. Invoice date
   5. Invoice amount
3. Keep the approved body aligned with the editable message preview in Admin. Editing the preview does not edit Meta's approved template; submit changed copy for Meta approval before using it.
4. Subscribe the app to the `messages` webhook field for delivery/read/failure status updates.

The default body preview is:

```text
Hello {{customer_name}}!
1. Thank you for choosing {{shop_name}}.
2. Your payment has been successfully received.
3. Invoice {{invoice_number}} dated {{invoice_date}} for {{invoice_amount}} is attached.
4. We appreciate your trust in our business.
5. Your satisfaction is our priority.
6. We are grateful for your support.
7. We look forward to serving you again.
8. Contact us anytime for assistance.
9. We hope to see you again soon.
10. Have a wonderful day!
Thank You! ❤️
```

## 2. Prepare Supabase

1. Use a server-only Supabase **service-role** key in `SUPABASE_KEY`; never expose it to frontend code.
2. Run `backend/schema.sql` in the Supabase SQL Editor. It adds bill payment fields, the durable dispatch queue, and a private WhatsApp credential table.
3. The queue and credential tables have row-level security enabled with no browser-role policies. The backend service role is required to access them.

The Meta access token, app secret, and webhook verify token can be entered in the Admin Console. They are stored in the private `whatsapp_credentials` table when the protected Supabase tables are available; the Admin API returns only configured/masked state. In local development without those tables, credentials are stored in the server `.env` file. Do not copy secrets into source control.

## 3. Configure the Admin Console

In **Admin Console → Website & Backend Settings → WhatsApp Invoice Automation**, enter:

- Phone Number ID, Business Account ID, Graph API version, approved template name and language.
- The access token, Meta app secret, and webhook verify token. Secret fields can be left blank to keep saved credentials.
- The approved template body preview.

Use **Test Meta Connection** to check the phone number/token. **Send Test PDF to This Number** sends one real test message to the number entered; use an administrator-controlled number. Enable automation only after the queue is ready and the Meta template is approved.

Set Meta's webhook callback URL to:

```text
https://YOUR_PUBLIC_HOST/api/whatsapp/webhook
```

Use the same webhook verify token saved in Admin. Meta's `X-Hub-Signature-256` is checked with the app secret. The callback is public for Meta but rejects unsigned or invalid POST payloads.

## Payment and delivery behavior

- Cash is confirmed by the cashier during checkout.
- UPI/Card remain pending until the cashier uses **Confirm Payment Received** after checking the actual payment.
- Split payments require confirmation and must exactly match the invoice total across Cash, UPI, and Card.
- The migration preserves legacy `Paid` invoices because historical UPI/Card receipts cannot be reconstructed automatically. Reconcile historical records separately; new invoices use the corrected states.
- Wallet and Khata features and balances are removed. Applying the updated schema deletes unpaid Khata invoices, clears related payment-history entries and customer balances, and drops their database fields. Existing backup archives are not rewritten.
- WhatsApp requires recorded opt-in at checkout and checks the customer's current opt-in again before sending.
- The queue deduplicates by invoice number. Transient API failures use exponential backoff; unknown send outcomes are not retried automatically to avoid duplicate messages. Failed/retryable jobs can be retried from Admin; unknown outcomes must first be checked in WhatsApp Manager.
- `sent` means Meta accepted the message. `delivered` and `read` are set only from signed Meta webhooks. A WhatsApp failure never changes the invoice payment state.
- The PDF is generated in memory and uploaded to Meta; it is not served from a public application URL or retained on disk.

Automated tests mock Meta responses and do not send real WhatsApp messages. A real end-to-end send should be done only after configuring the production credentials, approved template, webhook, and an administrator test number.
