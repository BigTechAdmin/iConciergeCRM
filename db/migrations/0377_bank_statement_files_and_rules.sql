/* =============================================================================
 * 0377 BANK STATEMENT FILES AND BANK RULES (M08 WP07.05, WP07.12)
 *
 * The bank's own electronic statement file (OFX, QIF, CAMT.053, BAI2 or the
 * bank's CSV export) is uploaded straight into a reconciliation. Each file is
 * kept by its hash so the same file is never loaded twice, and each line keeps
 * the bank's own transaction id so a line that appears in two overlapping
 * files is loaded once.
 *
 * A bank rule says what a recurring item the ledger does not yet know about is
 * (a monthly account fee, merchant fees, interest earned) and which account it
 * belongs to. Applying the rules raises the ledger entry for each statement
 * line a rule fits and matches the line to it, so these never sit unmatched.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.bank_statement_file (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reconciliation_id uuid NOT NULL REFERENCES property.bank_reconciliation(id) ON DELETE CASCADE,
  file_name         text,
  format            text NOT NULL,
  file_hash         text NOT NULL,
  account_in_file   text,
  lines             int NOT NULL DEFAULT 0,
  duplicates        int NOT NULL DEFAULT 0,
  total             numeric(14,2) NOT NULL DEFAULT 0,
  uploaded_by       uuid,
  uploaded_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_statement_file_hash ON property.bank_statement_file (reconciliation_id, file_hash);

ALTER TABLE property.bank_statement_line ADD COLUMN IF NOT EXISTS file_id uuid REFERENCES property.bank_statement_file(id) ON DELETE SET NULL;
ALTER TABLE property.bank_statement_line ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE property.bank_statement_line ADD COLUMN IF NOT EXISTS rule_id uuid;
ALTER TABLE property.bank_statement_line ADD COLUMN IF NOT EXISTS rule_journal_id uuid;

CREATE TABLE IF NOT EXISTS property.bank_rule (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  match_text     text NOT NULL,
  direction      text NOT NULL DEFAULT 'out',
  amount_min     numeric(14,2),
  amount_max     numeric(14,2),
  bank_account_id uuid REFERENCES property.gl_account(id),
  account_id     uuid NOT NULL REFERENCES property.gl_account(id),
  gst_inclusive  boolean NOT NULL DEFAULT false,
  narration      text,
  is_active      boolean NOT NULL DEFAULT true,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_rule_direction_chk CHECK (direction IN ('in', 'out', 'either')),
  CONSTRAINT bank_rule_amounts_chk CHECK (amount_min IS NULL OR amount_max IS NULL OR amount_min <= amount_max)
);
DROP TRIGGER IF EXISTS trg_bank_rule_ts ON property.bank_rule;
CREATE TRIGGER trg_bank_rule_ts BEFORE INSERT OR UPDATE ON property.bank_rule FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_bank_rule ON property.bank_rule;
CREATE TRIGGER trg_audit_bank_rule AFTER INSERT OR UPDATE OR DELETE ON property.bank_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON TABLE property.bank_rule IS 'What a recurring bank statement item is and which ledger account it belongs to; applying the rules raises the entry and matches the line (WP07.12).';
COMMENT ON TABLE property.bank_statement_file IS 'Bank statement files uploaded into a reconciliation, kept by hash so the same file is never loaded twice (WP07.05).';
