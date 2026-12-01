-- =============================================================================
-- 0095_borrowings.sql
--
-- Loans / borrowings register with an amortising repayment schedule. NSW
-- councils carry TCorp and other loans and must disclose borrowings (GPFS Note
-- 17) and debt-service ratios. Each loan generates a schedule of periodic
-- repayments split into principal + interest; recording a repayment reduces the
-- outstanding balance and can post to the general ledger (Dr Borrowings /
-- Dr Borrowing Costs / Cr Cash at Bank).
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.borrowing (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference             text UNIQUE,
  lender                text NOT NULL,                     -- TCorp / bank / other
  purpose               text,
  fund                  text NOT NULL DEFAULT 'general',   -- general|water|sewer|dwm
  principal             numeric NOT NULL DEFAULT 0,        -- original amount borrowed
  interest_rate         numeric NOT NULL DEFAULT 0,        -- % per annum
  drawdown_date         date NOT NULL,
  term_months           integer NOT NULL DEFAULT 120,
  repayment_frequency   text NOT NULL DEFAULT 'quarterly', -- monthly|quarterly|annual
  status                text NOT NULL DEFAULT 'active',    -- active|repaid|cancelled
  liability_account_code text,                             -- default 2600
  interest_account_code text,                              -- default 5700
  notes                 text,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT borrowing_fund_chk CHECK (fund IN ('general','water','sewer','dwm')),
  CONSTRAINT borrowing_freq_chk CHECK (repayment_frequency IN ('monthly','quarterly','annual')),
  CONSTRAINT borrowing_status_chk CHECK (status IN ('active','repaid','cancelled'))
);

CREATE TABLE IF NOT EXISTS property.borrowing_repayment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  borrowing_id      uuid NOT NULL REFERENCES property.borrowing(id) ON DELETE CASCADE,
  seq               integer NOT NULL,
  due_date          date NOT NULL,
  opening_balance   numeric NOT NULL,
  principal         numeric NOT NULL,
  interest          numeric NOT NULL,
  total             numeric NOT NULL,
  closing_balance   numeric NOT NULL,
  is_paid           boolean NOT NULL DEFAULT false,
  paid_date         date,
  gl_journal_id     uuid,
  UNIQUE (borrowing_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_borrowing_repayment_due ON property.borrowing_repayment (borrowing_id, due_date);

DROP TRIGGER IF EXISTS trg_borrowing_ts ON property.borrowing;
CREATE TRIGGER trg_borrowing_ts BEFORE INSERT OR UPDATE ON property.borrowing FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_borrowing ON property.borrowing;
CREATE TRIGGER trg_audit_borrowing AFTER INSERT OR UPDATE OR DELETE ON property.borrowing FOR EACH ROW EXECUTE FUNCTION audit.log_change();
