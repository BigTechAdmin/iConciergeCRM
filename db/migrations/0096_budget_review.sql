-- =============================================================================
-- 0096_budget_review.sql
--
-- Original vs revised budget + Quarterly Budget Review Statement (QBRS).
-- The LG (General) Regulation cl.203 requires a council to review its budget each
-- quarter and for the responsible accounting officer to report whether the
-- financial position is satisfactory. This adds:
--   * gl_budget.original_amount  — the adopted budget (amount = the revised budget)
--   * budget_adjustment          — approved changes (revotes) by quarter, with reasons
--   * budget_review              — the RAO's quarterly statement (position + commentary)
-- Idempotent.
-- =============================================================================

ALTER TABLE property.gl_budget
  ADD COLUMN IF NOT EXISTS original_amount numeric;
-- Backfill: treat any existing budget figure as the original at adoption.
UPDATE property.gl_budget SET original_amount = amount WHERE original_amount IS NULL;

CREATE TABLE IF NOT EXISTS property.budget_adjustment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  account_id        uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  quarter           integer NOT NULL,                 -- 1..4
  amount            numeric NOT NULL DEFAULT 0,        -- signed delta to the revised budget
  reason            text,
  adjusted_by       uuid,
  adjusted_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_adjustment_qtr_chk CHECK (quarter BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_budget_adjustment ON property.budget_adjustment (financial_year_id, quarter);

CREATE TABLE IF NOT EXISTS property.budget_review (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id   uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  quarter             integer NOT NULL,               -- 1..4
  position            text NOT NULL DEFAULT 'satisfactory',  -- satisfactory | unsatisfactory
  commentary          text,
  responsible_officer text,
  reviewed_by         uuid,
  reviewed_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_review_qtr_chk CHECK (quarter BETWEEN 1 AND 4),
  CONSTRAINT budget_review_pos_chk CHECK (position IN ('satisfactory','unsatisfactory')),
  UNIQUE (financial_year_id, quarter)
);
