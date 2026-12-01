-- =============================================================================
-- 0038_rates_ledger_functions.sql
-- Backbone for the rates functions: a financial ledger plus disputes and notices.
--   * assessment_transaction — the ledger (payments, write-offs, interest,
--     adjustments, refunds). Signed amount: negative reduces the balance
--     (payment / write-off), positive increases it (interest / refund).
--     Balance = current-year charges + SUM(ledger).
--   * rate_dispute — objections / appeals against an assessment.
--   * rate_notice — generated rate/instalment/reminder notices (numbered).
--   * assessment_charge gains supplementary flags (pro-rata interim rates).
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('RATE_NOTICE_NUMBER', 'Rate Notice Number', 'RN', 1, 8)
ON CONFLICT (code) DO NOTHING;

-- ---- Ledger ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.assessment_transaction (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  financial_year_id  uuid REFERENCES property.financial_year(id),
  txn_type           text NOT NULL,                    -- payment | writeoff | interest | adjustment | refund
  amount             numeric NOT NULL,                 -- signed: - reduces balance, + increases it
  method             text,                             -- for payments: bpay | auspost | eftpos | card | eft | centrepay | cash
  reference          text,
  reason             text,
  effective_date     date NOT NULL DEFAULT current_date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  CONSTRAINT assessment_txn_type_chk CHECK (txn_type IN ('payment','writeoff','interest','adjustment','refund'))
);
CREATE INDEX IF NOT EXISTS idx_assessment_txn ON property.assessment_transaction (assessment_id, effective_date DESC);

-- ---- Disputes / objections ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_dispute (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  dispute_type       text NOT NULL DEFAULT 'valuation', -- valuation | rating_category | charge | other
  status             text NOT NULL DEFAULT 'open',      -- open | under_review | upheld | rejected | withdrawn
  lodged_date        date NOT NULL DEFAULT current_date,
  description        text,
  outcome            text,
  resolved_date      date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_dispute_type_chk CHECK (dispute_type IN ('valuation','rating_category','charge','other')),
  CONSTRAINT rate_dispute_status_chk CHECK (status IN ('open','under_review','upheld','rejected','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_rate_dispute_asmt ON property.rate_dispute (assessment_id);

-- ---- Notices -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.rate_notice (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  financial_year_id  uuid REFERENCES property.financial_year(id),
  notice_number      text UNIQUE,
  notice_type        text NOT NULL DEFAULT 'annual',    -- annual | instalment | reminder | final | supplementary
  amount             numeric NOT NULL DEFAULT 0,
  issued_date        date NOT NULL DEFAULT current_date,
  status             text NOT NULL DEFAULT 'issued',    -- draft | issued | sent
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_notice_type_chk CHECK (notice_type IN ('annual','instalment','reminder','final','supplementary'))
);
CREATE INDEX IF NOT EXISTS idx_rate_notice_asmt ON property.rate_notice (assessment_id, issued_date DESC);
CREATE INDEX IF NOT EXISTS idx_rate_notice_year ON property.rate_notice (financial_year_id);

-- ---- Supplementary flags on charges -----------------------------------------
ALTER TABLE property.assessment_charge
  ADD COLUMN IF NOT EXISTS is_supplementary boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS period_from date,
  ADD COLUMN IF NOT EXISTS period_to   date;

-- ---- Timestamps + audit ------------------------------------------------------
CREATE TRIGGER trg_dispute_ts BEFORE INSERT OR UPDATE ON property.rate_dispute FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_assessment_txn ON property.assessment_transaction;
CREATE TRIGGER trg_audit_assessment_txn AFTER INSERT OR UPDATE OR DELETE ON property.assessment_transaction FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_rate_dispute ON property.rate_dispute;
CREATE TRIGGER trg_audit_rate_dispute AFTER INSERT OR UPDATE OR DELETE ON property.rate_dispute FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_rate_notice ON property.rate_notice;
CREATE TRIGGER trg_audit_rate_notice AFTER INSERT OR UPDATE OR DELETE ON property.rate_notice FOR EACH ROW EXECUTE FUNCTION audit.log_change();
