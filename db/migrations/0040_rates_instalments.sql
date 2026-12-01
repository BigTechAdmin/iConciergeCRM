-- =============================================================================
-- 0040_rates_instalments.sql  —  Rates Tier-1 #2: instalment schedules.
--
-- NSW rates are payable by four quarterly instalments (31 Aug, 30 Nov, 28 Feb,
-- 31 May) or in full by the first due date. This adds:
--   * instalment_plan       — a named plan (number of instalments, grace days).
--   * instalment_plan_line  — the per-instalment due month/day + percentage.
--   * rate_assessment.instalment_plan_id — optional per-assessment override
--                              (null = use the council default plan).
--   * assessment_instalment — the actual instalments generated for an
--                              assessment × financial year, with computed due
--                              dates and amounts (a share of the net levy).
-- Due dates are derived from the financial year's start: months >= July fall in
-- the year the rating year starts; Jan–Jun fall in the following calendar year.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.instalment_plan (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text UNIQUE NOT NULL,
  name                  text NOT NULL,
  jurisdiction          text NOT NULL DEFAULT 'NSW',
  number_of_instalments int  NOT NULL DEFAULT 4,
  grace_days            int  NOT NULL DEFAULT 0,        -- days after due date before it counts as overdue
  is_default            boolean NOT NULL DEFAULT false,
  is_active             boolean NOT NULL DEFAULT true,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- only one default plan at a time
CREATE UNIQUE INDEX IF NOT EXISTS uq_instalment_plan_default ON property.instalment_plan (is_default) WHERE is_default;

CREATE TABLE IF NOT EXISTS property.instalment_plan_line (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid NOT NULL REFERENCES property.instalment_plan(id) ON DELETE CASCADE,
  seq          int  NOT NULL,                            -- 1..n
  due_month    int  NOT NULL,                            -- 1-12
  due_day      int  NOT NULL,                            -- 1-31
  percent      numeric NOT NULL DEFAULT 25,              -- % of the year's net levy
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_instalment_plan_line UNIQUE (plan_id, seq),
  CONSTRAINT instalment_line_month_chk CHECK (due_month BETWEEN 1 AND 12),
  CONSTRAINT instalment_line_day_chk   CHECK (due_day BETWEEN 1 AND 31)
);

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS instalment_plan_id uuid REFERENCES property.instalment_plan(id);

CREATE TABLE IF NOT EXISTS property.assessment_instalment (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  financial_year_id  uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  seq                int  NOT NULL,
  due_date           date NOT NULL,
  amount             numeric NOT NULL DEFAULT 0,          -- this instalment's share of the net levy
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assessment_instalment UNIQUE (assessment_id, financial_year_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_assessment_instalment ON property.assessment_instalment (assessment_id, financial_year_id);
CREATE INDEX IF NOT EXISTS idx_assessment_instalment_due ON property.assessment_instalment (due_date);

-- ---- Timestamps + audit ------------------------------------------------------
CREATE TRIGGER trg_instplan_ts     BEFORE INSERT OR UPDATE ON property.instalment_plan      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_instplanline_ts BEFORE INSERT OR UPDATE ON property.instalment_plan_line FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_asmtinst_ts     BEFORE INSERT OR UPDATE ON property.assessment_instalment FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_instalment_plan ON property.instalment_plan;
CREATE TRIGGER trg_audit_instalment_plan AFTER INSERT OR UPDATE OR DELETE
  ON property.instalment_plan FOR EACH ROW EXECUTE FUNCTION audit.log_change();
