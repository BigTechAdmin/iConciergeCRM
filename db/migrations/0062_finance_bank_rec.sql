-- =============================================================================
-- 0062_finance_bank_rec.sql  —  Bank reconciliation.
--
-- Proves the general-ledger bank account (1100 Cash at Bank) agrees with the
-- actual bank statement. Statement lines are imported and matched against the
-- GL bank entries; anything unmatched is an unpresented/outstanding item, and
-- the reconciliation is complete when
--     GL bank balance  −  outstanding GL entries  =  statement closing balance.
--
--   * bank_reconciliation  — one reconciliation to a statement date/balance
--   * bank_statement_line   — the imported statement rows, each optionally
--                             matched to a GL entry
--   * gl_entry.bank_reconciled — marks a GL bank line as cleared by the bank
-- =============================================================================

ALTER TABLE property.gl_entry ADD COLUMN IF NOT EXISTS bank_reconciled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS property.bank_reconciliation (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES property.gl_account(id),   -- the bank GL account
  statement_date   date NOT NULL DEFAULT current_date,
  statement_balance numeric NOT NULL DEFAULT 0,                        -- closing balance per the bank
  status           text NOT NULL DEFAULT 'in_progress',                -- in_progress | completed
  reconciled_gl    numeric,                                            -- GL bank balance at completion
  outstanding      numeric,                                            -- unmatched GL entries at completion
  note             text,
  completed_at     timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bankrec_account ON property.bank_reconciliation (account_id);

CREATE TABLE IF NOT EXISTS property.bank_statement_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reconciliation_id uuid NOT NULL REFERENCES property.bank_reconciliation(id) ON DELETE CASCADE,
  txn_date         date NOT NULL DEFAULT current_date,
  description      text,
  reference        text,
  amount           numeric NOT NULL DEFAULT 0,          -- signed: +deposit (money in), −withdrawal (money out)
  matched_entry_id uuid REFERENCES property.gl_entry(id),
  is_matched       boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bankline_recon ON property.bank_statement_line (reconciliation_id);
CREATE INDEX IF NOT EXISTS idx_bankline_entry ON property.bank_statement_line (matched_entry_id);

CREATE TRIGGER trg_bankrec_ts BEFORE INSERT OR UPDATE ON property.bank_reconciliation FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
