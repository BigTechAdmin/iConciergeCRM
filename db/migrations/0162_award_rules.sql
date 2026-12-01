-- =============================================================================
-- 0162 — Award interpretation rules (NSW Local Government (State) Award 2023).
-- Moves the penalty/overtime multipliers, allowance amounts and thresholds out
-- of code and into maintainable, clause-referenced reference data, versioned by
-- the date they take effect. Payroll and Time & Attendance both read from this
-- table, so a council can load a new year's rates or adjust an interpretation
-- without a code change. Idempotent.
--
-- Also records each employee's ordinary working pattern, which decides whether
-- weekend work is overtime (for a Mon–Fri worker) or attracts the ordinary-hours
-- weekend penalty (for a rostered 7-day worker).
-- =============================================================================

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS ordinary_days text NOT NULL DEFAULT 'mon-fri';

CREATE TABLE IF NOT EXISTS property.award_rule (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award          text NOT NULL DEFAULT 'LG State Award 2023',
  effective_from date NOT NULL,
  code           text NOT NULL,            -- machine key the engine looks up
  label          text NOT NULL,            -- human description
  kind           text NOT NULL,            -- 'multiplier' | 'allowance' | 'rate' | 'threshold'
  value          numeric(12,4) NOT NULL,   -- the number the engine uses
  clause         text,                     -- award clause reference
  note           text,
  sort_order     integer NOT NULL DEFAULT 0,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT award_rule_unq UNIQUE (award, effective_from, code),
  CONSTRAINT award_rule_kind_chk CHECK (kind IN ('multiplier','allowance','rate','threshold'))
);
CREATE INDEX IF NOT EXISTS idx_award_rule_lookup ON property.award_rule(award, effective_from, code);

DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_award_rule_ts ON property.award_rule';
  EXECUTE 'CREATE TRIGGER trg_award_rule_ts BEFORE INSERT OR UPDATE ON property.award_rule FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
  EXECUTE 'DROP TRIGGER IF EXISTS trg_audit_award_rule ON property.award_rule';
  EXECUTE 'CREATE TRIGGER trg_audit_award_rule AFTER INSERT OR UPDATE OR DELETE ON property.award_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
END $$;
