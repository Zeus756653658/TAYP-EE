-- ====================================================================
-- TAYP EE Web POS — Supabase Cloud Database DDL
-- Run this in your Supabase Project -> SQL Editor to initialize Cloud DB
-- ====================================================================

-- 1. Products & Services
CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    type TEXT DEFAULT 'service',
    price NUMERIC NOT NULL,
    cost_price NUMERIC DEFAULT 0,
    duration_mins INT DEFAULT 30,
    barcode TEXT,
    commission_percent NUMERIC DEFAULT 20.0,
    tax_percent NUMERIC DEFAULT 18.0
);
ALTER TABLE products DISABLE ROW LEVEL SECURITY;

-- 2. Customers CRM & Loyalty
CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT,
    address TEXT,
    loyalty_points INT DEFAULT 0,
    total_visits INT DEFAULT 0,
    total_spend NUMERIC DEFAULT 0,
    membership_tier TEXT DEFAULT 'Regular',
    notes TEXT,
    whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE
);
ALTER TABLE customers DISABLE ROW LEVEL SECURITY;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE;

-- 3. Sales & Bills
CREATE TABLE IF NOT EXISTS bills (
    invoice_number TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_at_display TEXT,
    customer JSONB,
    items JSONB NOT NULL,
    subtotal NUMERIC NOT NULL,
    discount_type TEXT DEFAULT 'flat',
    discount_value NUMERIC DEFAULT 0,
    discount_amount NUMERIC DEFAULT 0,
    tax_enabled BOOLEAN DEFAULT TRUE,
    tax_percent NUMERIC DEFAULT 18.0,
    tax_amount NUMERIC DEFAULT 0,
    grand_total NUMERIC NOT NULL,
    rounded_total NUMERIC NOT NULL,
    payment_mode TEXT NOT NULL,
    split_details JSONB,
    notes TEXT,
    cashier TEXT DEFAULT 'Admin',
    status TEXT DEFAULT 'Pending',
    amount_paid NUMERIC NOT NULL DEFAULT 0,
    outstanding_amount NUMERIC NOT NULL DEFAULT 0,
    payment_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
    payment_confirmed_at TIMESTAMPTZ,
    whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
    whatsapp_status TEXT DEFAULT 'not_requested',
    whatsapp_error TEXT,
    payment_history JSONB NOT NULL DEFAULT '[]'::jsonb
);
ALTER TABLE bills DISABLE ROW LEVEL SECURITY;
ALTER TABLE bills ALTER COLUMN status SET DEFAULT 'Pending';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS amount_paid NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS outstanding_amount NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS whatsapp_status TEXT DEFAULT 'not_requested';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS whatsapp_error TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_history JSONB NOT NULL DEFAULT '[]'::jsonb;
UPDATE bills
SET amount_paid = rounded_total, outstanding_amount = 0
WHERE status = 'Paid' AND amount_paid = 0 AND outstanding_amount = 0;

-- 10. Durable Meta WhatsApp invoice dispatch queue
CREATE TABLE IF NOT EXISTS whatsapp_dispatch_jobs (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    invoice_number TEXT NOT NULL UNIQUE,
    customer_phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sending', 'retry', 'sent', 'delivered', 'read', 'failed', 'unknown', 'skipped')),
    attempt_count INT NOT NULL DEFAULT 0,
    automatic_retry_count INT NOT NULL DEFAULT 0,
    manual_retry_count INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    provider_message_id TEXT UNIQUE,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    last_webhook_at TIMESTAMPTZ
);
ALTER TABLE whatsapp_dispatch_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_dispatch_jobs ADD COLUMN IF NOT EXISTS automatic_retry_count INT NOT NULL DEFAULT 0;
REVOKE ALL ON TABLE whatsapp_dispatch_jobs FROM anon, authenticated;
GRANT ALL ON TABLE whatsapp_dispatch_jobs TO service_role;
CREATE INDEX IF NOT EXISTS idx_whatsapp_dispatch_due
    ON whatsapp_dispatch_jobs (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_whatsapp_dispatch_created
    ON whatsapp_dispatch_jobs (created_at DESC);

CREATE TABLE IF NOT EXISTS activity_logs (
    id BIGSERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    user_name TEXT DEFAULT 'Admin',
    action TEXT NOT NULL,
    details TEXT
);
ALTER TABLE activity_logs DISABLE ROW LEVEL SECURITY;

-- Purge legacy Wallet/Khata balances, histories, and unpaid Khata invoices.
BEGIN;
DELETE FROM activity_logs AS a
USING bills AS b
WHERE a.action IN ('BILL_GENERATED', 'PAYMENT_CONFIRMED')
    AND a.details LIKE '%' || b.invoice_number || '%'
    AND (b.payment_mode = 'Khata' OR (
        b.payment_mode = 'Split'
        AND CASE
            WHEN b.split_details->>'Khata' ~ '^[0-9]+([.][0-9]+)?$'
            THEN (b.split_details->>'Khata')::NUMERIC
            ELSE 0
        END > 0
    ))
    AND (COALESCE(b.status, '') <> 'Paid' OR COALESCE(b.outstanding_amount, 0) > 0);
DELETE FROM whatsapp_dispatch_jobs
WHERE invoice_number IN (
    SELECT invoice_number
    FROM bills
    WHERE (payment_mode = 'Khata' OR (
        payment_mode = 'Split'
        AND CASE
            WHEN split_details->>'Khata' ~ '^[0-9]+([.][0-9]+)?$'
            THEN (split_details->>'Khata')::NUMERIC
            ELSE 0
        END > 0
    ))
    AND (COALESCE(status, '') <> 'Paid' OR COALESCE(outstanding_amount, 0) > 0)
);
DELETE FROM bills
WHERE (payment_mode = 'Khata' OR (
    payment_mode = 'Split'
    AND CASE
        WHEN split_details->>'Khata' ~ '^[0-9]+([.][0-9]+)?$'
        THEN (split_details->>'Khata')::NUMERIC
        ELSE 0
    END > 0
))
AND (COALESCE(status, '') <> 'Paid' OR COALESCE(outstanding_amount, 0) > 0);

UPDATE bills AS b
SET customer = CASE
        WHEN jsonb_typeof(b.customer) = 'object'
        THEN b.customer - 'wallet_balance' - 'khata_balance' - 'khata_payment_history'
        ELSE b.customer
    END,
    payment_mode = CASE
        WHEN b.payment_mode IN ('Wallet', 'Khata')
            OR (b.payment_mode = 'Split' AND (b.split_details ? 'Wallet' OR b.split_details ? 'Khata'))
        THEN 'Legacy'
        ELSE b.payment_mode
    END,
    split_details = CASE
        WHEN jsonb_typeof(b.split_details) = 'object'
        THEN b.split_details - 'Wallet' - 'Khata'
        ELSE b.split_details
    END,
    payment_history = COALESCE(
        (
            SELECT jsonb_agg(entry)
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(b.payment_history) = 'array'
                    THEN b.payment_history ELSE '[]'::jsonb END
            ) AS payment_entries(entry)
            WHERE COALESCE(entry->>'mode', '') NOT IN ('Wallet', 'Khata')
                AND COALESCE(entry->>'source', '') <> 'khata_settlement'
        ),
        '[]'::jsonb
    );

ALTER TABLE customers DROP COLUMN IF EXISTS wallet_balance;
ALTER TABLE customers DROP COLUMN IF EXISTS khata_balance;
ALTER TABLE customers DROP COLUMN IF EXISTS khata_payment_history;
ALTER TABLE bills DROP COLUMN IF EXISTS khata_settled_at;
COMMIT;

-- WhatsApp credentials are isolated from the general settings table and API roles.
CREATE TABLE IF NOT EXISTS whatsapp_credentials (
    credential_id TEXT PRIMARY KEY,
    access_token TEXT,
    app_secret TEXT,
    verify_token TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE whatsapp_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE whatsapp_credentials FROM anon, authenticated;
GRANT ALL ON TABLE whatsapp_credentials TO service_role;

-- 4. Inventory Stock
CREATE TABLE IF NOT EXISTS stock (
    product_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    current_stock INT DEFAULT 0,
    min_alert_level INT DEFAULT 5,
    cost_price NUMERIC DEFAULT 0,
    selling_price NUMERIC NOT NULL,
    supplier TEXT
);
ALTER TABLE stock DISABLE ROW LEVEL SECURITY;

-- 5. Staff Directory
CREATE TABLE IF NOT EXISTS staff (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    phone TEXT,
    base_commission NUMERIC DEFAULT 20.0,
    active BOOLEAN DEFAULT TRUE
);
ALTER TABLE staff DISABLE ROW LEVEL SECURITY;

-- 6. Daily Expenses
CREATE TABLE IF NOT EXISTS daily_expenses (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    category TEXT NOT NULL,
    amount NUMERIC NOT NULL,
    payment_mode TEXT DEFAULT 'Cash',
    description TEXT NOT NULL,
    recorded_by TEXT DEFAULT 'Admin'
);
ALTER TABLE daily_expenses DISABLE ROW LEVEL SECURITY;

-- 7. Appointments & Bookings
CREATE TABLE IF NOT EXISTS appointments (
    id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    service_name TEXT NOT NULL,
    staff_name TEXT NOT NULL,
    appointment_date TEXT NOT NULL,
    appointment_time TEXT NOT NULL,
    status TEXT DEFAULT 'Confirmed',
    notes TEXT
);
ALTER TABLE appointments DISABLE ROW LEVEL SECURITY;

-- 8. Key-Value Settings (Shop, Tax, UPI, Printer)
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    data JSONB NOT NULL
);
ALTER TABLE settings DISABLE ROW LEVEL SECURITY;

-- 9. Activity & Security Logs
CREATE TABLE IF NOT EXISTS activity_logs (
    id BIGSERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    user_name TEXT DEFAULT 'Admin',
    action TEXT NOT NULL,
    details TEXT
);
ALTER TABLE activity_logs DISABLE ROW LEVEL SECURITY;
DELETE FROM activity_logs
WHERE action IN ('WALLET_RECHARGE', 'KHATA_SETTLEMENT');
DELETE FROM activity_logs AS a
USING bills AS b
WHERE a.action IN ('BILL_GENERATED', 'PAYMENT_CONFIRMED')
    AND b.payment_mode = 'Legacy'
    AND a.details LIKE '%' || b.invoice_number || '%';
DELETE FROM activity_logs
WHERE action = 'BILL_GENERATED'
    AND (details ILIKE '%(Wallet,%' OR details ILIKE '%(Khata,%');
