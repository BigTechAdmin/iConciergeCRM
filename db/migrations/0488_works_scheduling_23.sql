-- =============================================================================
-- 0488: Works scheduling and the field map (build 23), in Job Costing.
--
--   work_crew    a crew the council sends out (a road gang, the parks team),
--                with its leader and members, all staff on the system
--   job_visit    a visit to do the work on a job or work order: who goes (an
--                officer, a crew, or both), on which day, at what time, for how
--                long, where (the job's asset, service request or property,
--                unless a point is set for the visit), and how it went:
--                scheduled, on the way, on site, paused, completed, could not
--                be done, or cancelled
--
-- A field officer sees their own visits and their crew's on a map with a list,
-- and moves each through the day from their phone. A supervisor schedules from
-- a board of officers and days, with the unscheduled work beside it.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.work_crew (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  leader_user_id   uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.work_crew_member (
  crew_id          uuid NOT NULL REFERENCES property.work_crew(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY (crew_id, user_id)
);

CREATE TABLE IF NOT EXISTS property.job_visit (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_number     text NOT NULL UNIQUE,
  job_id           uuid NOT NULL REFERENCES property.job(id) ON DELETE CASCADE,
  assigned_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  crew_id          uuid REFERENCES property.work_crew(id) ON DELETE SET NULL,
  scheduled_date   date NOT NULL,
  start_time       time,
  duration_minutes int NOT NULL DEFAULT 60,
  priority         text NOT NULL DEFAULT 'normal',
  instructions     text,
  latitude         numeric(9,6),
  longitude        numeric(9,6),
  status           text NOT NULL DEFAULT 'scheduled',
  en_route_at      timestamptz,
  arrived_at       timestamptz,
  paused_at        timestamptz,
  completed_at     timestamptz,
  minutes_on_site  int NOT NULL DEFAULT 0,
  outcome_note     text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_visit_who_chk CHECK (assigned_user_id IS NOT NULL OR crew_id IS NOT NULL),
  CONSTRAINT job_visit_duration_chk CHECK (duration_minutes BETWEEN 5 AND 1440),
  CONSTRAINT job_visit_priority_chk CHECK (priority IN ('low','normal','high','urgent')),
  CONSTRAINT job_visit_status_chk CHECK (status IN ('scheduled','en_route','on_site','paused','completed','unable','cancelled')),
  CONSTRAINT job_visit_point_chk CHECK ((latitude IS NULL) = (longitude IS NULL) AND (latitude IS NULL OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))),
  CONSTRAINT job_visit_outcome_chk CHECK (status NOT IN ('unable','cancelled') OR coalesce(trim(outcome_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_job_visit_day ON property.job_visit (scheduled_date);
CREATE INDEX IF NOT EXISTS ix_job_visit_user ON property.job_visit (assigned_user_id, scheduled_date);
CREATE INDEX IF NOT EXISTS ix_job_visit_crew ON property.job_visit (crew_id, scheduled_date);
CREATE INDEX IF NOT EXISTS ix_job_visit_job ON property.job_visit (job_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['work_crew','job_visit'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('JOB_VISIT', 'Job visit number', 'V', 1, 6)
ON CONFLICT (code) DO NOTHING;
