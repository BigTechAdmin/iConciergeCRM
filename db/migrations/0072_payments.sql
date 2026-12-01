-- =============================================================================
-- 0072_payments.sql  —  unified payment transactions register.
--
-- Every payment and refund across the system lands in one register, capturing
-- full payment-gateway integration details (BPOINT / eWAY / counter / manual):
-- card holder, bank receipt, bank transaction number, original transaction
-- number (for refunds), auth code, CRN, response code/text, card type/last-4.
-- Refunds (full, partial and bond refunds) link back to the original payment.
-- Payments attach to a fee_charge (from the fees module) or stand alone.
-- =============================================================================

-- Council receipt numbering (sequential, like a counter receipt book).
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PAYMENT_RECEIPT_NUMBER', 'Payment Receipt Number', '', 1, 0)
ON CONFLICT (code) DO NOTHING;

-- --- Payment gateway settings (integration configuration) --------------------
CREATE TABLE IF NOT EXISTS property.payment_gateway (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext UNIQUE NOT NULL,     -- BPOINT | EWAY | COUNTER | MANUAL | ...
  name         text NOT NULL,
  merchant_id  text,                        -- gateway merchant / customer number
  biller_code  text,                        -- BPAY / BPOINT biller code
  surcharge_percent numeric,                -- optional card surcharge %
  is_active    boolean NOT NULL DEFAULT true,
  is_default   boolean NOT NULL DEFAULT false,
  config       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- endpoint/username/etc (no secrets stored here in the demo)
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- at most one default gateway
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_gateway_default ON property.payment_gateway (is_default) WHERE is_default;

-- --- Payment transactions (the register) ------------------------------------
CREATE TABLE IF NOT EXISTS property.payment_transaction (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_receipt       text NOT NULL,                 -- our receipt number
  action                text NOT NULL DEFAULT 'payment', -- payment | refund | bond_refund
  status                text NOT NULL DEFAULT 'approved', -- approved | declined | pending | reversed
  customer_id           uuid REFERENCES property.customer(id) ON DELETE SET NULL,  -- payer
  card_holder           text,                          -- name on card / payer name
  fee_charge_id         uuid REFERENCES property.fee_charge(id) ON DELETE SET NULL,
  payment_for           text,                          -- what is being paid for (fee name / booking)
  regarding             text,                          -- extra reference (facility, note)
  module_code           text,
  source_record_id      uuid,
  amount                numeric NOT NULL,              -- signed: + payment, - refund
  gst_amount            numeric NOT NULL DEFAULT 0,
  surcharge_amount      numeric NOT NULL DEFAULT 0,
  is_bond               boolean NOT NULL DEFAULT false,
  method                text NOT NULL DEFAULT 'card',  -- card | eftpos | cash | bpay | eft | cheque | gateway | other
  gateway_code          text,                          -- BPOINT | EWAY | COUNTER | MANUAL
  bank_receipt          text,                          -- gateway receipt number
  bank_trans_no         text,                          -- gateway transaction id
  original_trans_no     text,                          -- (refunds) the original bank_trans_no
  original_transaction_id uuid REFERENCES property.payment_transaction(id) ON DELETE SET NULL,
  card_type             text,                          -- Visa | Mastercard | ...
  card_last4            text,
  auth_code             text,
  crn                   text,                          -- customer reference number
  gateway_response_code text,
  gateway_response_text text,
  refunded_amount       numeric NOT NULL DEFAULT 0,    -- (payments) total refunded so far
  processed_on          timestamptz NOT NULL DEFAULT now(),
  gl_journal_id         uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES platform.app_user(id),
  CONSTRAINT payment_action_chk CHECK (action IN ('payment','refund','bond_refund')),
  CONSTRAINT payment_status_chk CHECK (status IN ('approved','declined','pending','reversed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_receipt ON property.payment_transaction (council_receipt);
CREATE INDEX IF NOT EXISTS idx_payment_customer ON property.payment_transaction (customer_id);
CREATE INDEX IF NOT EXISTS idx_payment_charge ON property.payment_transaction (fee_charge_id);
CREATE INDEX IF NOT EXISTS idx_payment_original ON property.payment_transaction (original_transaction_id);
CREATE INDEX IF NOT EXISTS idx_payment_processed ON property.payment_transaction (processed_on DESC);
CREATE INDEX IF NOT EXISTS idx_payment_action ON property.payment_transaction (action);

DROP TRIGGER IF EXISTS trg_payment_gateway_ts ON property.payment_gateway;
CREATE TRIGGER trg_payment_gateway_ts BEFORE INSERT OR UPDATE ON property.payment_gateway FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_payment_transaction_ts ON property.payment_transaction;
CREATE TRIGGER trg_payment_transaction_ts BEFORE INSERT OR UPDATE ON property.payment_transaction FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- --- Seed the common gateways ------------------------------------------------
INSERT INTO property.payment_gateway (code, name, is_active, is_default) VALUES
  ('BPOINT', 'BPOINT (Commonwealth Bank)', true, true)
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.payment_gateway (code, name, is_active, is_default) VALUES
  ('COUNTER', 'Counter / EFTPOS', true, false),
  ('EWAY', 'eWAY', true, false),
  ('MANUAL', 'Manual / Other', true, false)
ON CONFLICT (code) DO NOTHING;
