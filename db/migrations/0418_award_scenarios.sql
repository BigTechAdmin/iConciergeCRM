/* =============================================================================
 * 0418 THE SCENARIO LIBRARY (WF-B14)
 *
 * The award engine was tested by the developers' own suites. A council now
 * keeps its own scenarios: a week of timesheet lines and the employee's
 * settings, under the rules in force on a date, at a base rate, with the hours
 * and amounts it expects. Any of them, or all of them, are run on demand
 * through the same engine a pay run uses, and the results print for sign-off
 * when a new rule set is approved.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.award_scenario (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL UNIQUE,
  description   text,
  rule_code     text,
  as_at         date NOT NULL,
  instrument    text,
  base_rate     numeric(12,4) NOT NULL CHECK (base_rate > 0),
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  lines         jsonb NOT NULL DEFAULT '[]'::jsonb,
  expected      jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_run_at   timestamptz,
  last_passed   boolean,
  last_result   jsonb,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_audit_award_scenario ON property.award_scenario;
CREATE TRIGGER trg_audit_award_scenario AFTER INSERT OR UPDATE OR DELETE ON property.award_scenario FOR EACH ROW EXECUTE FUNCTION audit.log_change();
