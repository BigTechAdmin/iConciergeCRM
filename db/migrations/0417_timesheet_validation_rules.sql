/* =============================================================================
 * 0417 TIMESHEET CHECKS THE COUNCIL SETS (WF-B13)
 *
 * The checks a timesheet passes before it is submitted were end-after-start and
 * hours-above-nothing. A council now sets its own: a meal break after so many
 * hours, the most hours in a day, the rest between one day's finish and the
 * next day's start, a job or cost centre on every line, lines that overlap,
 * higher duties claimed without an approved period, and work entered past the
 * leave balance. Each check either stops the timesheet being submitted or warns
 * and lets it go, as the council chooses.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.timesheet_check (
  code        text PRIMARY KEY,
  label       text NOT NULL,
  value       numeric(10,2),
  severity    text NOT NULL DEFAULT 'warn' CHECK (severity IN ('block','warn')),
  is_active   boolean NOT NULL DEFAULT false,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.timesheet_check (code, label, value, severity, is_active) VALUES
  ('break_after_hours', 'A meal break of at least 30 minutes on a line longer than this many hours', 5, 'warn', true),
  ('max_daily_hours', 'No more than this many hours in a day', 12, 'warn', true),
  ('min_rest_hours', 'At least this many hours between one day''s finish and the next day''s start', 10, 'warn', true),
  ('overlap', 'Lines on the same day do not overlap', NULL, 'warn', true),
  ('cost_code_required', 'Every work line has a job or a cost centre', NULL, 'warn', false),
  ('higher_duties_approved', 'Higher duties claimed on a line are covered by an approved higher duties period', NULL, 'warn', true)
ON CONFLICT (code) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_timesheet_check ON property.timesheet_check;
CREATE TRIGGER trg_audit_timesheet_check AFTER INSERT OR UPDATE OR DELETE ON property.timesheet_check FOR EACH ROW EXECUTE FUNCTION audit.log_change();
