-- =============================================================================
-- 0376  RECEIVABLES AND CASHIERING: THE INVOICING THRESHOLD, JOB AND FEE CODING
--       ON INVOICE LINES, UNALLOCATED RECEIPTS, AGENCY PAYMENT FILES FOR
--       DEBTORS, AND THE ONE-STEP CASHIER SESSION
--
-- Requirements list v0.1, Release 2, M08 WP07.01, WP07.02, WP07.03, WP07.04,
-- WP07.06, WP07.07, WP07.08, WP07.11.
--
-- THE THRESHOLD. A council can set the smallest amount (and quantity) worth
-- invoicing; below it an item is receipted at the counter. An officer can
-- still invoice below it, with a reason that is recorded.
--
-- UNALLOCATED RECEIPTS. A receipt can be left on account and applied to
-- invoices later; an allocation can be reversed, with a reason, and the money
-- applied elsewhere. A reversed allocation is kept, marked, never deleted.
--
-- AGENCY FILES. BPOINT and Centrelink (Centrepay) settlement files join BPAY
-- and Australia Post, and a payment whose reference is a debtor's invoice or
-- debtor number is receipted to that debtor. Each line is posted on its own,
-- so one line that cannot be posted is marked failed with the reason and the
-- rest of the file still posts.
--
-- THE CASHIER SESSION. The first counter receipt an officer takes opens their
-- session at their counter; there is no start-of-day step. Every receipt they
-- take, in rates, receivables or the payments register, is tagged to it.
-- Closing off is one step: the officer enters what they counted by tender,
-- and the session records what the receipts say, the difference and who
-- closed it.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.ar_settings (
  id                     int PRIMARY KEY DEFAULT 1,
  invoice_min_amount     numeric(14,2),
  invoice_min_quantity   numeric(14,2),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_settings_one CHECK (id = 1)
);
INSERT INTO property.ar_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE property.ar_invoice
  ADD COLUMN IF NOT EXISTS threshold_override_reason text;
ALTER TABLE property.ar_invoice_line
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fee_id uuid;

ALTER TABLE property.ar_allocation
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reversed_by uuid,
  ADD COLUMN IF NOT EXISTS reversal_reason text;

ALTER TABLE property.payment_settlement_item
  ADD COLUMN IF NOT EXISTS debtor_id uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ar_transaction_id uuid REFERENCES property.ar_transaction(id) ON DELETE SET NULL;
ALTER TABLE property.payment_settlement_item DROP CONSTRAINT IF EXISTS payment_settlement_item_channel_chk;
ALTER TABLE property.payment_settlement_item ADD CONSTRAINT payment_settlement_item_channel_chk CHECK (channel IN ('bpay', 'auspost', 'payble', 'bpoint', 'centrelink'));
ALTER TABLE property.payment_settlement_file DROP CONSTRAINT IF EXISTS payment_settlement_file_channel_chk;
ALTER TABLE property.payment_settlement_file ADD CONSTRAINT payment_settlement_file_channel_chk CHECK (channel IN ('bpay', 'auspost', 'payble', 'bpoint', 'centrelink'));

CREATE TABLE IF NOT EXISTS property.cashier_location (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE,
  name       text NOT NULL,
  is_active  boolean NOT NULL DEFAULT true
);
INSERT INTO property.cashier_location (code, name) VALUES ('MAIN', 'Main administration counter') ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.cashier_assignment (
  user_id      uuid PRIMARY KEY,
  location_id  uuid NOT NULL REFERENCES property.cashier_location(id)
);

CREATE TABLE IF NOT EXISTS property.cashier_session (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL,
  location_id  uuid NOT NULL REFERENCES property.cashier_location(id),
  opened_at    timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  counted      jsonb,
  expected     jsonb,
  variance     numeric(14,2),
  close_note   text,
  status       text NOT NULL DEFAULT 'open',
  CONSTRAINT cashier_session_status_chk CHECK (status IN ('open', 'closed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cashier_session_open ON property.cashier_session (user_id) WHERE status = 'open';

ALTER TABLE property.rate_receipt ADD COLUMN IF NOT EXISTS cashier_session_id uuid REFERENCES property.cashier_session(id);
ALTER TABLE property.ar_transaction ADD COLUMN IF NOT EXISTS cashier_session_id uuid REFERENCES property.cashier_session(id);
ALTER TABLE property.payment_transaction ADD COLUMN IF NOT EXISTS cashier_session_id uuid REFERENCES property.cashier_session(id);
ALTER TABLE property.payment_transaction ADD COLUMN IF NOT EXISTS counter_transaction uuid;
ALTER TABLE property.rate_receipt ADD COLUMN IF NOT EXISTS counter_transaction uuid;
ALTER TABLE property.ar_transaction ADD COLUMN IF NOT EXISTS counter_transaction uuid;

/* The session a counter receipt belongs to: the officer's open one, opened on
   their first receipt at their counter. Online, BPAY, Australia Post and
   other channels are not counter takings and are left alone. */
CREATE OR REPLACE FUNCTION property.cashier_session_for_current_user() RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE uid uuid; sid uuid; loc uuid;
BEGIN
  BEGIN uid := NULLIF(current_setting('app.current_user_id', true), '')::uuid; EXCEPTION WHEN others THEN uid := NULL; END;
  IF uid IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO sid FROM property.cashier_session WHERE user_id = uid AND status = 'open';
  IF sid IS NOT NULL THEN RETURN sid; END IF;
  SELECT location_id INTO loc FROM property.cashier_assignment WHERE user_id = uid;
  IF loc IS NULL THEN SELECT id INTO loc FROM property.cashier_location WHERE is_active ORDER BY code = 'MAIN' DESC, code LIMIT 1; END IF;
  IF loc IS NULL THEN RETURN NULL; END IF;
  INSERT INTO property.cashier_session (user_id, location_id) VALUES (uid, loc) RETURNING id INTO sid;
  RETURN sid;
END $fn$;

CREATE OR REPLACE FUNCTION property.tag_rate_receipt_session() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.cashier_session_id IS NULL AND COALESCE(NEW.channel, 'counter') = 'counter' THEN NEW.cashier_session_id := property.cashier_session_for_current_user(); END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_rate_receipt_session ON property.rate_receipt;
CREATE TRIGGER trg_rate_receipt_session BEFORE INSERT ON property.rate_receipt FOR EACH ROW EXECUTE FUNCTION property.tag_rate_receipt_session();

CREATE OR REPLACE FUNCTION property.tag_ar_receipt_session() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.cashier_session_id IS NULL AND NEW.txn_type = 'receipt' AND COALESCE(NEW.method, '') IN ('cash', 'cheque', 'eftpos', 'money_order') THEN
    NEW.cashier_session_id := property.cashier_session_for_current_user();
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ar_receipt_session ON property.ar_transaction;
CREATE TRIGGER trg_ar_receipt_session BEFORE INSERT ON property.ar_transaction FOR EACH ROW EXECUTE FUNCTION property.tag_ar_receipt_session();

CREATE OR REPLACE FUNCTION property.tag_payment_session() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.cashier_session_id IS NULL AND COALESCE(NEW.method, '') IN ('cash', 'cheque', 'eftpos', 'money_order') THEN
    NEW.cashier_session_id := property.cashier_session_for_current_user();
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_payment_session ON property.payment_transaction;
CREATE TRIGGER trg_payment_session BEFORE INSERT ON property.payment_transaction FOR EACH ROW EXECUTE FUNCTION property.tag_payment_session();

DROP TRIGGER IF EXISTS trg_audit_cashier_session ON property.cashier_session;
CREATE TRIGGER trg_audit_cashier_session AFTER INSERT OR UPDATE OR DELETE ON property.cashier_session FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_ar_settings ON property.ar_settings;
CREATE TRIGGER trg_audit_ar_settings AFTER INSERT OR UPDATE OR DELETE ON property.ar_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();
