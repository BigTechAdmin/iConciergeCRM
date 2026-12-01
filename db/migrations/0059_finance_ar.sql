-- =============================================================================
-- 0059_finance_ar.sql  —  Finance module: Accounts Receivable (debtors).
--
-- Billing for anyone who owes the council money other than rates — sundry
-- debtors, hire fees, commercial charges. Every invoice, receipt and credit
-- note posts a balanced journal to the general ledger, so the Sundry Debtors
-- Control account (1210) always reconciles to the sum of debtor balances.
--
--   * ar_debtor_category — debtor categories, each with a default revenue account
--   * ar_debtor          — the debtor master (optionally linked to a customer)
--   * ar_invoice / _line — invoices with GST
--   * ar_transaction     — the debtor ledger (invoice / receipt / credit / …)
--   * ar_allocation      — open-item matching (which payment clears which invoice)
--   * ar_standing_invoice— recurring invoice templates
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.ar_debtor_category (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text UNIQUE NOT NULL,
  name               text NOT NULL,
  revenue_account_id uuid REFERENCES property.gl_account(id),
  is_active          boolean NOT NULL DEFAULT true,
  sort_order         int NOT NULL DEFAULT 100,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.ar_debtor (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debtor_number   text UNIQUE NOT NULL,
  customer_id     uuid REFERENCES property.customer(id),
  name            text NOT NULL,
  email           text,
  phone           text,
  abn             text,
  category_id     uuid REFERENCES property.ar_debtor_category(id),
  terms_days      int NOT NULL DEFAULT 30,
  interest_applies boolean NOT NULL DEFAULT true,
  postal_line1    text, postal_line2 text, postal_suburb text, postal_state text, postal_postcode text,
  balance         numeric NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ar_debtor_customer ON property.ar_debtor (customer_id);

CREATE TABLE IF NOT EXISTS property.ar_invoice (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number text UNIQUE NOT NULL,
  debtor_id      uuid NOT NULL REFERENCES property.ar_debtor(id),
  invoice_date   date NOT NULL DEFAULT current_date,
  due_date       date NOT NULL DEFAULT current_date,
  description    text,
  subtotal       numeric NOT NULL DEFAULT 0,
  gst            numeric NOT NULL DEFAULT 0,
  total          numeric NOT NULL DEFAULT 0,
  balance        numeric NOT NULL DEFAULT 0,   -- outstanding
  status         text NOT NULL DEFAULT 'issued',  -- issued | part_paid | paid | cancelled
  gl_journal_id  uuid REFERENCES property.gl_journal(id),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ar_invoice_debtor ON property.ar_invoice (debtor_id);
CREATE INDEX IF NOT EXISTS idx_ar_invoice_status ON property.ar_invoice (status);

CREATE TABLE IF NOT EXISTS property.ar_invoice_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id         uuid NOT NULL REFERENCES property.ar_invoice(id) ON DELETE CASCADE,
  description        text,
  quantity           numeric NOT NULL DEFAULT 1,
  unit_price         numeric NOT NULL DEFAULT 0,
  amount             numeric NOT NULL DEFAULT 0,
  taxable            boolean NOT NULL DEFAULT true,
  gst_amount         numeric NOT NULL DEFAULT 0,
  revenue_account_id uuid REFERENCES property.gl_account(id),
  sort_order         int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ar_line_invoice ON property.ar_invoice_line (invoice_id);

CREATE TABLE IF NOT EXISTS property.ar_transaction (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debtor_id     uuid NOT NULL REFERENCES property.ar_debtor(id),
  invoice_id    uuid REFERENCES property.ar_invoice(id),
  txn_type      text NOT NULL,                 -- invoice | receipt | credit | adjustment | interest | refund
  txn_date      date NOT NULL DEFAULT current_date,
  amount        numeric NOT NULL DEFAULT 0,    -- signed: invoice/interest/refund +, receipt/credit −
  unallocated   numeric NOT NULL DEFAULT 0,    -- for receipts/credits: amount not yet matched to an invoice
  reference     text,
  narration     text,
  method        text,                          -- receipt method (cash/eftpos/eft/bpay)
  gl_journal_id uuid REFERENCES property.gl_journal(id),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ar_txn_debtor ON property.ar_transaction (debtor_id);
CREATE INDEX IF NOT EXISTS idx_ar_txn_invoice ON property.ar_transaction (invoice_id);

CREATE TABLE IF NOT EXISTS property.ar_allocation (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES property.ar_transaction(id) ON DELETE CASCADE,  -- the payment/credit
  invoice_id     uuid NOT NULL REFERENCES property.ar_invoice(id),
  amount         numeric NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ar_alloc_invoice ON property.ar_allocation (invoice_id);

CREATE TABLE IF NOT EXISTS property.ar_standing_invoice (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debtor_id     uuid NOT NULL REFERENCES property.ar_debtor(id),
  description   text,
  frequency     text NOT NULL DEFAULT 'monthly',   -- monthly | quarterly | annual
  lines         jsonb NOT NULL DEFAULT '[]',
  is_active     boolean NOT NULL DEFAULT true,
  next_run_date date,
  last_run_date date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_ardebtor_ts   BEFORE INSERT OR UPDATE ON property.ar_debtor          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_arinvoice_ts  BEFORE INSERT OR UPDATE ON property.ar_invoice         FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_arcat_ts      BEFORE INSERT OR UPDATE ON property.ar_debtor_category FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_arstanding_ts BEFORE INSERT OR UPDATE ON property.ar_standing_invoice FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('AR_DEBTOR_NUMBER',  'Debtor Number',      'DR', 1, 6),
  ('AR_INVOICE_NUMBER', 'Sales Invoice Number','INV', 1, 6),
  ('AR_RECEIPT_NUMBER', 'AR Receipt Number',   'ARR', 1, 6),
  ('AR_CREDIT_NUMBER',  'Credit Note Number',  'CN', 1, 6)
ON CONFLICT (code) DO NOTHING;
