-- =============================================================================
-- 0517: build 58, Changes for Claude version 18.
--
--   1. Receipting: receipt types a council configures, and over the counter
--      receipts with several lines (each a receipt type) paid by several
--      tenders at once (cash, cheque, EFTPOS, card, money order), printed on a
--      slip printer or A4 and emailed. Lines that pay rates or a debtor go to
--      those ledgers as their own receipts, tied to the counter receipt.
--   2. Backups: a record of every restore taken from Administration, Restore.
--   3. Languages: French, Japanese, German and Portuguese.
--   4. Structures: level names belong to each structure, so a cost centre
--      structure can say Fund, Function and Program while the operational one
--      says Directorate, Department and Section.
--
-- Add-only. Nothing is dropped, truncated or deleted.
-- =============================================================================

-- ---- 1. Receipting -----------------------------------------------------------------

/* Where a receipt type's money goes. The behaviour decides what the counter asks for:
   'ledger' posts to the receipt type's general ledger account, 'rates' needs an
   assessment and becomes a rates receipt, 'debtor' needs a debtor and becomes a
   receivables receipt. The codes and names are the council's own. */
CREATE TABLE IF NOT EXISTS property.receipt_destination (
  code            text PRIMARY KEY,
  name            text NOT NULL,
  behaviour       text NOT NULL DEFAULT 'ledger',
  reference_label text,
  sort_order      int NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  CONSTRAINT receipt_destination_behaviour_chk CHECK (behaviour IN ('ledger', 'rates', 'debtor'))
);
INSERT INTO property.receipt_destination (code, name, behaviour, reference_label, sort_order) VALUES
  ('GL', 'General ledger', 'ledger', 'Reference', 10),
  ('DD', 'Applications, certificates and deposits', 'ledger', 'Application or reference number', 20),
  ('RT', 'Rates', 'rates', NULL, 30),
  ('MA', 'Major agent', 'ledger', 'Agent reference', 40),
  ('D1', 'Accounts receivable', 'debtor', NULL, 50),
  ('D2', 'Trade waste debtors', 'debtor', NULL, 60),
  ('D3', 'Inspection fee debtors', 'debtor', NULL, 70),
  ('D4', 'Pre-school debtors', 'debtor', NULL, 80)
ON CONFLICT (code) DO NOTHING;

/* The GST codes a council's receipt types carry, and the rate each one charges. */
CREATE TABLE IF NOT EXISTS property.receipt_gst_code (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  rate        numeric(6,3) NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  CONSTRAINT receipt_gst_code_rate_chk CHECK (rate >= 0 AND rate < 100)
);
INSERT INTO property.receipt_gst_code (code, name, rate) VALUES
  ('21', 'GST 10% included in the amount', 10),
  ('23', 'Not reported for GST', 0),
  ('25', 'GST free', 0)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.receipt_type (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  description      text NOT NULL,
  destination_code text NOT NULL DEFAULT 'GL' REFERENCES property.receipt_destination(code),
  gl_account       text,
  default_amount   numeric(14,2),
  gst_code         text REFERENCES property.receipt_gst_code(code),
  is_active        boolean NOT NULL DEFAULT true,
  sort_order       int NOT NULL DEFAULT 0,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_type_default_amount_chk CHECK (default_amount IS NULL OR default_amount >= 0)
);
CREATE INDEX IF NOT EXISTS ix_receipt_type_active ON property.receipt_type (is_active, code);

/* How a council's counter receipts look and where they go. One row. */
CREATE TABLE IF NOT EXISTS property.receipting_settings (
  id                  int PRIMARY KEY DEFAULT 1,
  default_format      text NOT NULL DEFAULT 'slip',
  print_by_default    boolean NOT NULL DEFAULT true,
  email_by_default    boolean NOT NULL DEFAULT false,
  bank_account_code   text NOT NULL DEFAULT '1100',
  gst_account_code    text NOT NULL DEFAULT '2200',
  suspense_account_code text NOT NULL DEFAULT '4400',
  receipt_footer      text,
  updated_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipting_settings_one_chk CHECK (id = 1),
  CONSTRAINT receipting_settings_format_chk CHECK (default_format IN ('slip', 'a4'))
);
INSERT INTO property.receipting_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('COUNTER_RECEIPT_NUMBER', 'Counter Receipt Number', 'CR', 1, 6)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.counter_receipt (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number      text NOT NULL UNIQUE,
  receipt_date        date NOT NULL DEFAULT current_date,
  cashier_session_id  uuid REFERENCES property.cashier_session(id),
  location_id         uuid REFERENCES property.cashier_location(id),
  customer_id         uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  payer_name          text,
  payer_email         text,
  total               numeric(14,2) NOT NULL DEFAULT 0,
  gst_total           numeric(14,2) NOT NULL DEFAULT 0,
  tendered_total      numeric(14,2) NOT NULL DEFAULT 0,
  change_given        numeric(14,2) NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'issued',
  notes               text,
  gl_journal_id       uuid REFERENCES property.gl_journal(id),
  emailed_to          text,
  emailed_at          timestamptz,
  print_count         int NOT NULL DEFAULT 0,
  last_printed_at     timestamptz,
  reversed_at         timestamptz,
  reversed_by         uuid,
  reversal_reason     text,
  reversal_journal_id uuid REFERENCES property.gl_journal(id),
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT counter_receipt_status_chk CHECK (status IN ('issued', 'reversed'))
);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_date ON property.counter_receipt (receipt_date);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_session ON property.counter_receipt (cashier_session_id);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_customer ON property.counter_receipt (customer_id);

CREATE TABLE IF NOT EXISTS property.counter_receipt_line (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id          uuid NOT NULL REFERENCES property.counter_receipt(id),
  line_no             int NOT NULL,
  receipt_type_id     uuid REFERENCES property.receipt_type(id),
  receipt_type_code   text,
  description         text NOT NULL,
  reference           text,
  quantity            numeric(12,3) NOT NULL DEFAULT 1,
  unit_amount         numeric(14,2) NOT NULL DEFAULT 0,
  amount              numeric(14,2) NOT NULL,
  gst_amount          numeric(14,2) NOT NULL DEFAULT 0,
  gst_code            text,
  destination_code    text,
  gl_account          text,
  posted_account      text,
  assessment_id       uuid,
  debtor_id           uuid,
  invoice_id          uuid,
  linked_receipt_number text,
  CONSTRAINT counter_receipt_line_amount_chk CHECK (amount > 0)
);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_line_receipt ON property.counter_receipt_line (receipt_id);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_line_type ON property.counter_receipt_line (receipt_type_id);

CREATE TABLE IF NOT EXISTS property.counter_receipt_tender (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id      uuid NOT NULL REFERENCES property.counter_receipt(id),
  tender          text NOT NULL,
  amount          numeric(14,2) NOT NULL,
  cheque_number   text,
  drawer          text,
  bank_bsb        text,
  card_last4      text,
  reference       text,
  CONSTRAINT counter_receipt_tender_chk CHECK (tender IN ('cash', 'cheque', 'eftpos', 'card', 'money_order')),
  CONSTRAINT counter_receipt_tender_amount_chk CHECK (amount > 0)
);
CREATE INDEX IF NOT EXISTS ix_counter_receipt_tender_receipt ON property.counter_receipt_tender (receipt_id);

/* A rates or receivables receipt made by a counter receipt line. Its money is
   counted once, in the counter receipt's tenders, not again in its own ledger's line
   of the cashier's session. */
ALTER TABLE property.rate_receipt ADD COLUMN IF NOT EXISTS counter_receipt_id uuid REFERENCES property.counter_receipt(id);
ALTER TABLE property.ar_transaction ADD COLUMN IF NOT EXISTS counter_receipt_id uuid REFERENCES property.counter_receipt(id);

DROP TRIGGER IF EXISTS trg_audit_receipt_type ON property.receipt_type;
CREATE TRIGGER trg_audit_receipt_type AFTER INSERT OR UPDATE OR DELETE ON property.receipt_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_counter_receipt ON property.counter_receipt;
CREATE TRIGGER trg_audit_counter_receipt AFTER INSERT OR UPDATE OR DELETE ON property.counter_receipt FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_receipting_settings ON property.receipting_settings;
CREATE TRIGGER trg_audit_receipting_settings AFTER INSERT OR UPDATE OR DELETE ON property.receipting_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 2. Restores -----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.backup_restore_run (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  status             text NOT NULL DEFAULT 'running',
  file_name          text NOT NULL,
  safety_backup_file text,
  environment        text,
  host               text,
  requested_by       uuid,
  requested_by_name  text,
  reason             text,
  note               text,
  CONSTRAINT backup_restore_run_status_chk CHECK (status IN ('running', 'success', 'failed'))
);
CREATE INDEX IF NOT EXISTS ix_backup_restore_run_started ON platform.backup_restore_run (started_at DESC);

-- ---- 3. Languages ------------------------------------------------------------------------
INSERT INTO property.i18n_language (code, name, native_name, rtl, is_enabled, sort_order) VALUES
  ('fr', 'French', 'Français', false, false, 110),
  ('ja', 'Japanese', '日本語', false, false, 120),
  ('de', 'German', 'Deutsch', false, false, 130),
  ('pt', 'Portuguese', 'Português', false, false, 140)
ON CONFLICT (code) DO NOTHING;
UPDATE property.i18n_language l SET flag_code = d.flag
  FROM (VALUES ('fr','fr'),('ja','jp'),('de','de'),('pt','pt')) AS d(code, flag)
 WHERE l.code = d.code AND l.flag_code IS NULL;

-- ---- 4. Level names for each structure ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.org_structure_level (
  structure_id  uuid NOT NULL REFERENCES property.org_structure(id),
  kind          text NOT NULL,
  level_no      int NOT NULL,
  name          text NOT NULL,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (structure_id, kind),
  CONSTRAINT org_structure_level_no_chk CHECK (level_no BETWEEN 1 AND 8)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_structure_level_no ON property.org_structure_level (structure_id, level_no);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_structure_level_name ON property.org_structure_level (structure_id, lower(name));

/* Every structure starts with the council's level names as they are today. */
INSERT INTO property.org_structure_level (structure_id, kind, level_no, name)
SELECT s.id, l.kind, l.level_no, l.name FROM property.org_structure s CROSS JOIN property.org_level l
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION property.trg_org_structure_levels() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO property.org_structure_level (structure_id, kind, level_no, name)
  SELECT NEW.id, l.kind, l.level_no, l.name FROM property.org_level l
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_org_structure_levels ON property.org_structure;
CREATE TRIGGER trg_org_structure_levels AFTER INSERT ON property.org_structure FOR EACH ROW EXECUTE FUNCTION property.trg_org_structure_levels();

/* The name of a level in one structure. The operational structure's names are the
   council's own (org_level, which Service Requests and older screens read); any other
   structure has its own, falling back to the council's, then to the kind. */
CREATE OR REPLACE FUNCTION property.org_level_name(p_structure uuid, p_kind text) RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(
    (SELECT sl.name FROM property.org_structure_level sl JOIN property.org_structure s ON s.id = sl.structure_id
      WHERE sl.structure_id = p_structure AND sl.kind = p_kind AND NOT s.is_operational),
    (SELECT name FROM property.org_level WHERE kind = p_kind),
    initcap(p_kind))
$fn$;

DROP TRIGGER IF EXISTS trg_audit_org_structure_level ON property.org_structure_level;
CREATE TRIGGER trg_audit_org_structure_level AFTER INSERT OR UPDATE OR DELETE ON property.org_structure_level FOR EACH ROW EXECUTE FUNCTION audit.log_change();
