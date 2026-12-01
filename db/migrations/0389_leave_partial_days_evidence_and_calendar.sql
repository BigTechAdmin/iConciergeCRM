/* =============================================================================
 * 0389 LEAVE: PART DAYS, EVIDENCE, AMENDMENTS, COUNCIL TYPES AND THE TIMESHEET
 * (M12 WF-B12, WF-D1 to WF-D5)
 *
 * PART DAYS. A leave request for part of a day carries its start and finish
 * times, so the timesheet knows which hours are leave and which are work.
 *
 * EVIDENCE. A medical certificate or other evidence is filed on the
 * employee's personnel file and linked to the request; a type that requires a
 * certificate after so many days cannot be approved without one.
 *
 * AMENDMENTS. Changing approved leave puts the hours back, records what it
 * was and why, and sends it for approval again.
 *
 * COUNCIL TYPES. A council adds its own leave types (wellbeing days, My Leave)
 * with who is eligible: employment types and a minimum length of service.
 * ========================================================================== */
ALTER TABLE property.leave_request ADD COLUMN IF NOT EXISTS start_time int;
ALTER TABLE property.leave_request ADD COLUMN IF NOT EXISTS end_time int;
DO $$ BEGIN
  ALTER TABLE property.leave_request ADD CONSTRAINT leave_request_times_chk CHECK ((start_time IS NULL AND end_time IS NULL) OR (start_time >= 0 AND end_time <= 1440 AND end_time > start_time AND start_date = end_date));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS eligible_employment_types text[];
ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS min_service_months int NOT NULL DEFAULT 0;
ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS council_defined boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS property.leave_request_evidence (
  leave_request_id uuid NOT NULL REFERENCES property.leave_request(id) ON DELETE CASCADE,
  hr_document_id   uuid NOT NULL REFERENCES property.hr_document(id) ON DELETE CASCADE,
  added_by         uuid,
  added_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (leave_request_id, hr_document_id)
);

CREATE TABLE IF NOT EXISTS property.leave_request_amendment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leave_request_id uuid NOT NULL REFERENCES property.leave_request(id) ON DELETE CASCADE,
  before           jsonb NOT NULL,
  after            jsonb NOT NULL,
  reason           text NOT NULL,
  amended_by       uuid,
  amended_at       timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_audit_leave_request_amendment ON property.leave_request_amendment;
CREATE TRIGGER trg_audit_leave_request_amendment AFTER INSERT OR UPDATE OR DELETE ON property.leave_request_amendment FOR EACH ROW EXECUTE FUNCTION audit.log_change();
