/* =============================================================================
 * 0388 CLOSING A PAY PERIOD (M12 WF-C1, WF-C8, WF-F1 to WF-F5, WF-G3)
 *
 * THE PAY CALENDAR. Each pay group's periods, with the pay date, and whether
 * the period is open or locked. A period is locked when it is sent to the
 * external payroll (or by hand); after that its timesheets cannot be edited,
 * only corrected.
 *
 * CORRECTIONS. Amending an approved timesheet keeps the original entries, the
 * corrected ones and the reason, needs approval, and once approved for a
 * locked period is flagged so the difference goes in the next export as
 * adjustment lines.
 *
 * PARALLEL RUNS. The interpretation for a period compared line by line with
 * the payroll system's own results, within agreed tolerances, kept so the
 * comparison can be shown at sign-off.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.pay_calendar (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_group_id  uuid REFERENCES property.pay_group(id) ON DELETE CASCADE,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  pay_date      date,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked')),
  locked_at     timestamptz,
  locked_by     uuid,
  lock_reason   text,
  export_id     uuid REFERENCES property.external_pay_export(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_calendar ON property.pay_calendar (COALESCE(pay_group_id, '00000000-0000-0000-0000-000000000000'::uuid), period_start);

CREATE TABLE IF NOT EXISTS property.timesheet_correction (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timesheet_id    uuid NOT NULL REFERENCES property.timesheet(id) ON DELETE CASCADE,
  original        jsonb NOT NULL,
  corrected       jsonb NOT NULL,
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'declined')),
  requested_by    uuid,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  for_next_export boolean NOT NULL DEFAULT false,
  exported_in     uuid REFERENCES property.external_pay_export(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_timesheet_correction_ts ON property.timesheet_correction (timesheet_id);

CREATE TABLE IF NOT EXISTS property.payroll_parallel_run (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_group_id     uuid REFERENCES property.pay_group(id) ON DELETE SET NULL,
  period_start     date NOT NULL,
  period_end       date NOT NULL,
  tolerance_hours  numeric(8,2) NOT NULL DEFAULT 0,
  lines_compared   int NOT NULL,
  lines_matched    int NOT NULL,
  lines_differ     int NOT NULL,
  result           jsonb NOT NULL,
  run_by           uuid,
  run_at           timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_audit_pay_calendar ON property.pay_calendar;
CREATE TRIGGER trg_audit_pay_calendar AFTER INSERT OR UPDATE OR DELETE ON property.pay_calendar FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_timesheet_correction ON property.timesheet_correction;
CREATE TRIGGER trg_audit_timesheet_correction AFTER INSERT OR UPDATE OR DELETE ON property.timesheet_correction FOR EACH ROW EXECUTE FUNCTION audit.log_change();
