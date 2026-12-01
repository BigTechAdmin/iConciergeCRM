-- =============================================================================
-- 0165 — Offboarding (employee separation), the mirror of onboarding.
-- When an authorised user offboards a staff member, the employee is marked
-- terminated with a last day and reason, and a standard exit checklist is
-- created so nothing is missed (equipment, access, final pay, exit interview).
-- Idempotent.
-- =============================================================================

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS termination_date date;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS termination_reason text;

CREATE TABLE IF NOT EXISTS property.offboarding_case (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid REFERENCES property.employee(id) ON DELETE CASCADE,
  last_day      date,
  reason        text,
  status        text NOT NULL DEFAULT 'in_progress',   -- in_progress | complete
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offboard_status_chk CHECK (status IN ('in_progress','complete'))
);
CREATE INDEX IF NOT EXISTS idx_offboard_emp ON property.offboarding_case(employee_id);

CREATE TABLE IF NOT EXISTS property.offboarding_task (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES property.offboarding_case(id) ON DELETE CASCADE,
  label       text NOT NULL,
  category    text,
  is_done     boolean NOT NULL DEFAULT false,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_offboard_task_case ON property.offboarding_task(case_id);

DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_offboarding_case_ts ON property.offboarding_case';
  EXECUTE 'CREATE TRIGGER trg_offboarding_case_ts BEFORE INSERT OR UPDATE ON property.offboarding_case FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
  EXECUTE 'DROP TRIGGER IF EXISTS trg_audit_offboarding_case ON property.offboarding_case';
  EXECUTE 'CREATE TRIGGER trg_audit_offboarding_case AFTER INSERT OR UPDATE OR DELETE ON property.offboarding_case FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
END $$;
