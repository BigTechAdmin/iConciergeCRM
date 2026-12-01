/* =============================================================================
 * 0421 RECURRING AND ROUTINE WORK (WP12.11, WP12.12)
 *
 * Mowing every fortnight, the annual service of a pump station, a quarterly
 * playground inspection: each occurrence was raised by hand. A schedule now
 * says what the work is, how it is coded, how often it falls due and how far
 * ahead to raise it; each occurrence is raised as its own job (or as a work
 * order under a standing job), once, with its due date, and the schedule moves
 * on. Raised on the nightly pass, or on demand.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.job_schedule (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  description     text,
  parent_job_id   uuid REFERENCES property.job(id) ON DELETE SET NULL,
  job_type_id     uuid REFERENCES property.job_type(id) ON DELETE SET NULL,
  cost_centre_id  uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  account_id      uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  asset_id        uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  property_id     uuid REFERENCES property.property(id) ON DELETE SET NULL,
  frequency       text NOT NULL CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly','half_yearly','annually','days')),
  interval_days   int CHECK (interval_days IS NULL OR interval_days BETWEEN 1 AND 3660),
  next_due        date NOT NULL,
  lead_days       int NOT NULL DEFAULT 7 CHECK (lead_days BETWEEN 0 AND 365),
  duration_days   int NOT NULL DEFAULT 0 CHECK (duration_days BETWEEN 0 AND 365),
  assigned_to     text,
  ends_on         date,
  is_active       boolean NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_schedule_days_chk CHECK (frequency <> 'days' OR interval_days IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS property.job_schedule_occurrence (
  schedule_id  uuid NOT NULL REFERENCES property.job_schedule(id) ON DELETE CASCADE,
  due_date     date NOT NULL,
  job_id       uuid REFERENCES property.job(id) ON DELETE SET NULL,
  raised_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, due_date)
);
DROP TRIGGER IF EXISTS trg_audit_job_schedule ON property.job_schedule;
CREATE TRIGGER trg_audit_job_schedule AFTER INSERT OR UPDATE OR DELETE ON property.job_schedule FOR EACH ROW EXECUTE FUNCTION audit.log_change();
