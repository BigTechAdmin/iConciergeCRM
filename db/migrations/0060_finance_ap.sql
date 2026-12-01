-- =============================================================================
-- 0060_finance_ap.sql  —  Finance module: Accounts Payable (creditors).
--
-- The mirror of AR: what the council owes its suppliers. Every bill and payment
-- posts a balanced journal to the general ledger, so the Creditors Control
-- account (2100) reconciles to the sum of creditor balances.
--
--   * ap_creditor_category — categories, each with a default expense account
--   * ap_creditor          — the creditor (supplier) master + EFT bank details
--   * ap_invoice / _line   — supplier bills with GST (GST paid = input credit)
--   * ap_transaction       — the creditor ledger (bill / payment / credit / …)
--   * ap_payment / _alloc  — payment runs and which bills each payment clears
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.ap_creditor_category (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text UNIQUE NOT NULL,
  name               text NOT NULL,
  expense_account_id uuid REFERENCES property.gl_account(id),
  is_active          boolean NOT NULL DEFAULT true,
  sort_order         int NOT NULL DEFAULT 100,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.ap_creditor (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creditor_number text UNIQUE NOT NULL,
  name            text NOT NULL,
  email           text,
  phone           text,
  abn             text,
  category_id     uuid REFERENCES property.ap_creditor_category(id),
  terms_days      int NOT NULL DEFAULT 30,
  payment_method  text NOT NULL DEFAULT 'eft',   -- eft | cheque
  bank_bsb        text, bank_account text, bank_account_name text,
  postal_line1    text, postal_line2 text, postal_suburb text, postal_state text, postal_postcode text,
  balance         numeric NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.ap_invoice (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number    text UNIQUE NOT NULL,             -- our reference
  supplier_ref   text,                             -- the supplier's invoice number
  creditor_id    uuid NOT NULL REFERENCES property.ap_creditor(id),
  invoice_date   date NOT NULL DEFAULT current_date,
  due_date       date NOT NULL DEFAULT current_date,
  description    text,
  subtotal       numeric NOT NULL DEFAULT 0,
  gst            numeric NOT NULL DEFAULT 0,
  total          numeric NOT NULL DEFAULT 0,
  balance        numeric NOT NULL DEFAULT 0,        -- unpaid
  status         text NOT NULL DEFAULT 'approved',  -- approved | part_paid | paid | cancelled
  gl_journal_id  uuid REFERENCES property.gl_journal(id),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_invoice_creditor ON property.ap_invoice (creditor_id);
CREATE INDEX IF NOT EXISTS idx_ap_invoice_status ON property.ap_invoice (status);

CREATE TABLE IF NOT EXISTS property.ap_invoice_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id         uuid NOT NULL REFERENCES property.ap_invoice(id) ON DELETE CASCADE,
  description        text,
  amount             numeric NOT NULL DEFAULT 0,    -- net (ex GST)
  taxable            boolean NOT NULL DEFAULT true,
  gst_amount         numeric NOT NULL DEFAULT 0,
  expense_account_id uuid REFERENCES property.gl_account(id),
  sort_order         int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ap_line_invoice ON property.ap_invoice_line (invoice_id);

CREATE TABLE IF NOT EXISTS property.ap_transaction (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creditor_id   uuid NOT NULL REFERENCES property.ap_creditor(id),
  invoice_id    uuid REFERENCES property.ap_invoice(id),
  txn_type      text NOT NULL,                 -- bill | payment | credit | adjustment
  txn_date      date NOT NULL DEFAULT current_date,
  amount        numeric NOT NULL DEFAULT 0,    -- signed: bill +, payment/credit −
  reference     text,
  narration     text,
  gl_journal_id uuid REFERENCES property.gl_journal(id),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_txn_creditor ON property.ap_transaction (creditor_id);

CREATE TABLE IF NOT EXISTS property.ap_payment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_number text UNIQUE NOT NULL,
  creditor_id    uuid NOT NULL REFERENCES property.ap_creditor(id),
  payment_date   date NOT NULL DEFAULT current_date,
  amount         numeric NOT NULL DEFAULT 0,
  method         text NOT NULL DEFAULT 'eft',
  reference      text,
  gl_journal_id  uuid REFERENCES property.gl_journal(id),
  run_id         uuid,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_payment_creditor ON property.ap_payment (creditor_id);

CREATE TABLE IF NOT EXISTS property.ap_allocation (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id  uuid NOT NULL REFERENCES property.ap_payment(id) ON DELETE CASCADE,
  invoice_id  uuid NOT NULL REFERENCES property.ap_invoice(id),
  amount      numeric NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ap_alloc_invoice ON property.ap_allocation (invoice_id);

CREATE TRIGGER trg_apcreditor_ts BEFORE INSERT OR UPDATE ON property.ap_creditor          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_apinvoice_ts  BEFORE INSERT OR UPDATE ON property.ap_invoice           FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_apcat_ts      BEFORE INSERT OR UPDATE ON property.ap_creditor_category FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('AP_CREDITOR_NUMBER', 'Creditor Number',  'CR', 1, 6),
  ('AP_BILL_NUMBER',     'Purchase Bill Number', 'BILL', 1, 6),
  ('AP_PAYMENT_NUMBER',  'AP Payment Number', 'PAY', 1, 6)
ON CONFLICT (code) DO NOTHING;
