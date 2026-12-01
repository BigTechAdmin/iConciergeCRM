/* =============================================================================
 * 0413 MORE THAN ONE INDUSTRIAL INSTRUMENT PER EMPLOYEE (WP08.04)
 *
 * A council employee can be covered by more than one instrument at once: two
 * enterprise agreements for two part-time roles, or an enterprise agreement and
 * a WA award for a second job. Each employee has the instruments that cover
 * them, dated, one of them primary. The award rule sets are already named by
 * instrument (award_rule.award); the pay engine now reads the set for the
 * instrument the hours were worked under, rather than whichever set it found.
 *
 * Hours on a timesheet line say which instrument they were worked under; a line
 * that says nothing is under the employee's primary instrument. Hours under a
 * second instrument are interpreted as their own week, under that instrument's
 * rules and at that instrument's rate, and appear on the payslip as their own
 * lines naming the instrument.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.employee_instrument (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  instrument    text NOT NULL,
  role_title    text,
  is_primary    boolean NOT NULL DEFAULT false,
  from_date     date NOT NULL DEFAULT current_date,
  to_date       date,
  grade         text,
  step          int,
  hourly_rate   numeric(12,4),
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_instrument_name_chk CHECK (btrim(instrument) <> ''),
  CONSTRAINT employee_instrument_dates_chk CHECK (to_date IS NULL OR to_date >= from_date),
  CONSTRAINT employee_instrument_rate_chk CHECK (hourly_rate IS NULL OR hourly_rate > 0)
);
CREATE INDEX IF NOT EXISTS idx_employee_instrument_emp ON property.employee_instrument (employee_id);

ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS instrument_id uuid REFERENCES property.employee_instrument(id) ON DELETE SET NULL;

DROP TRIGGER IF EXISTS trg_audit_employee_instrument ON property.employee_instrument;
CREATE TRIGGER trg_audit_employee_instrument AFTER INSERT OR UPDATE OR DELETE ON property.employee_instrument FOR EACH ROW EXECUTE FUNCTION audit.log_change();
