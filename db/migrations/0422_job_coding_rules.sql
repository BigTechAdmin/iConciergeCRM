/* =============================================================================
 * 0422 THE RIGHT JOB CODING FROM THE REQUEST (WP12.10)
 *
 * A job raised from a request was coded by whoever raised it. A council now
 * writes rules: a request of this type, about an asset of this class, or in
 * this locality, is coded to this job type, activity, cost centre and account
 * (and raised under this standing job). The most specific rule that matches
 * is suggested, and is used when a job is raised from a request or from the
 * CAR system without coding of its own.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.job_coding_rule (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  priority         int NOT NULL DEFAULT 100,
  request_type_id  uuid REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  asset_class_id   uuid REFERENCES property.asset_class(id) ON DELETE CASCADE,
  locality         text,
  job_type_id      uuid REFERENCES property.job_type(id) ON DELETE SET NULL,
  activity_code_id uuid REFERENCES property.job_code(id) ON DELETE SET NULL,
  cost_centre_id   uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  account_id       uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  parent_job_id    uuid REFERENCES property.job(id) ON DELETE SET NULL,
  is_active        boolean NOT NULL DEFAULT true,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_coding_rule_when_chk CHECK (request_type_id IS NOT NULL OR asset_class_id IS NOT NULL OR btrim(COALESCE(locality,'')) <> ''),
  CONSTRAINT job_coding_rule_then_chk CHECK (job_type_id IS NOT NULL OR activity_code_id IS NOT NULL OR cost_centre_id IS NOT NULL OR account_id IS NOT NULL OR parent_job_id IS NOT NULL)
);
DROP TRIGGER IF EXISTS trg_audit_job_coding_rule ON property.job_coding_rule;
CREATE TRIGGER trg_audit_job_coding_rule AFTER INSERT OR UPDATE OR DELETE ON property.job_coding_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change();
