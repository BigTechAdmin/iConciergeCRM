/* =============================================================================
 * 0407 A TIMESHEET THAT FILLS ITSELF IN (WF-C3, WF-C10)
 *
 * An office worker's week is the same week most weeks, and a rostered worker's
 * week is the roster. A timesheet can now be filled from the published roster,
 * from the person's previous timesheet, or from their standard week, so staff
 * record only what was different. Days already entered, and days of approved
 * leave, are left alone.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.timesheet_template (
  employee_id  uuid PRIMARY KEY REFERENCES property.employee(id) ON DELETE CASCADE,
  entries      jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_audit_timesheet_template ON property.timesheet_template;
CREATE TRIGGER trg_audit_timesheet_template AFTER INSERT OR UPDATE OR DELETE ON property.timesheet_template FOR EACH ROW EXECUTE FUNCTION audit.log_change();
