/* =============================================================================
 * 0431 TIME IN THE FIELD: CLOCK ON AND OFF, AND ENTRIES FROM A PHONE
 *      (WP12.08, WF-C6, WF-C7)
 *
 * A clock event is the moment a person said they started or finished, as
 * their device saw it (the local date and time, and the instant), when the
 * server received it, and where the device was if the person allowed the
 * location to be read. A clock off is paired with the clock on before it and
 * becomes a line on that week's draft timesheet, start and finish, so the
 * timesheet is the one record of the hours and the clock events are the
 * evidence behind it.
 *
 * A clock event or field entry made without coverage is queued on the device
 * and sent when it reconnects, carrying the key it was made with, so it is
 * never recorded twice. The device time is kept as the person's time; the
 * received time shows how late it arrived.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.time_clock_event (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id        uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  event              text NOT NULL CHECK (event IN ('on','off')),
  local_date         date NOT NULL,
  local_minute       int NOT NULL CHECK (local_minute BETWEEN 0 AND 1439),
  device_at          timestamptz,
  received_at        timestamptz NOT NULL DEFAULT now(),
  latitude           numeric(9,6),
  longitude          numeric(9,6),
  accuracy_m         numeric,
  paired_with        uuid REFERENCES property.time_clock_event(id) ON DELETE SET NULL,
  timesheet_entry_id uuid REFERENCES property.timesheet_entry(id) ON DELETE SET NULL,
  created_by         uuid
);
CREATE INDEX IF NOT EXISTS ix_time_clock_event_emp ON property.time_clock_event (employee_id, local_date DESC, local_minute DESC);

DROP TRIGGER IF EXISTS trg_audit_time_clock_event ON property.time_clock_event;
CREATE TRIGGER trg_audit_time_clock_event AFTER INSERT OR UPDATE OR DELETE ON property.time_clock_event FOR EACH ROW EXECUTE FUNCTION audit.log_change();
