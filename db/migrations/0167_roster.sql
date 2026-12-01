-- =============================================================================
-- 0167 — Rostering / scheduling.
-- A roster is a set of shifts placed on employees across a week. Each shift has
-- a date, start/end (minutes-from-midnight) and break, an optional role and
-- location, and a draft → published state so staff only see a finalised roster.
-- An unassigned shift (employee_id NULL) is an "open shift" waiting to be filled.
-- Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.roster_shift (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  uuid REFERENCES property.employee(id) ON DELETE CASCADE,
  org_unit_id  uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  work_date    date NOT NULL,
  start_min    integer NOT NULL,
  end_min      integer NOT NULL,
  break_min    integer NOT NULL DEFAULT 0,
  role         text,
  location     text,
  note         text,
  status       text NOT NULL DEFAULT 'draft',   -- draft | published
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roster_status_chk CHECK (status IN ('draft','published')),
  CONSTRAINT roster_time_chk CHECK (end_min > start_min)
);
CREATE INDEX IF NOT EXISTS idx_roster_date ON property.roster_shift(work_date);
CREATE INDEX IF NOT EXISTS idx_roster_emp ON property.roster_shift(employee_id, work_date);

DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_roster_shift_ts ON property.roster_shift';
  EXECUTE 'CREATE TRIGGER trg_roster_shift_ts BEFORE INSERT OR UPDATE ON property.roster_shift FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
  EXECUTE 'DROP TRIGGER IF EXISTS trg_audit_roster_shift ON property.roster_shift';
  EXECUTE 'CREATE TRIGGER trg_audit_roster_shift AFTER INSERT OR UPDATE OR DELETE ON property.roster_shift FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
END $$;
