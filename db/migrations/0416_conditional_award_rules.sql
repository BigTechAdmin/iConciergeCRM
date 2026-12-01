/* =============================================================================
 * 0416 RULES A COUNCIL DEFINES ITSELF, WITH CONDITIONS (WF-B2)
 *
 * The engine's rule codes are values a council can change, but a new kind of
 * payment (a loading for hours before 6am on a particular kind of work, an
 * amount for each call-out on a Sunday, a site allowance for work at the tip)
 * needed code. A council now defines one itself: the conditions a timesheet
 * line has to meet, and what it pays, as an amount per hour, an amount per
 * line, or a loading on the base rate. Like a rule set, a rule is a draft until
 * a second officer approves it, and it applies between its dates.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.award_custom_rule (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  instrument      text,
  conditions      jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome         text NOT NULL CHECK (outcome IN ('per_hour','per_line','loading')),
  amount          numeric(12,4) NOT NULL CHECK (amount > 0),
  clause          text,
  effective_from  date NOT NULL DEFAULT current_date,
  effective_to    date,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  created_by      uuid,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT award_custom_rule_dates_chk CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
DROP TRIGGER IF EXISTS trg_audit_award_custom_rule ON property.award_custom_rule;
CREATE TRIGGER trg_audit_award_custom_rule AFTER INSERT OR UPDATE OR DELETE ON property.award_custom_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change();
