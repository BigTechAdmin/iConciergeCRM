/* =============================================================================
 * 0391 CREW ENTRY (M12 WF-C4)
 *
 * A supervisor or leading hand enters one set of hours for a crew. Each
 * worker's own draft timesheet gets the line, marked as entered for them and
 * by whom, and each worker confirms it or disputes it with a note. A disputed
 * line holds the timesheet back from submission until it is settled.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.crew_entry (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date    date NOT NULL,
  start_min    int NOT NULL,
  end_min      int NOT NULL,
  break_min    int NOT NULL DEFAULT 0,
  work_type    text,
  location     text,
  job_id       uuid,
  note         text,
  entered_by   uuid,
  entered_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_min > start_min)
);
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS crew_entry_id uuid REFERENCES property.crew_entry(id) ON DELETE SET NULL;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS worker_response text;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS worker_note text;
DO $$ BEGIN
  ALTER TABLE property.timesheet_entry ADD CONSTRAINT timesheet_entry_worker_response_chk CHECK (worker_response IS NULL OR worker_response IN ('confirmed', 'disputed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DROP TRIGGER IF EXISTS trg_audit_crew_entry ON property.crew_entry;
CREATE TRIGGER trg_audit_crew_entry AFTER INSERT OR UPDATE OR DELETE ON property.crew_entry FOR EACH ROW EXECUTE FUNCTION audit.log_change();
