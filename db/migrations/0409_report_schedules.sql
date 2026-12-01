/* =============================================================================
 * 0409 SCHEDULED REPORTS (BR-22)
 *
 * Any saved list (a published query) can be sent on a schedule: daily, weekly
 * or monthly at a set hour, to named staff, as an Excel workbook or a CSV file.
 *
 * PERMISSIONS ARE THE RECIPIENT'S. The list is run once for each recipient with
 * that person's own permissions, so somebody who could not open the list on
 * screen does not receive it by email. Each send is recorded: who, how many
 * rows, and whether it went, was withheld (a test environment does not email
 * anyone) or was not permitted.
 *
 * A schedule can be paused and edited by its owner or an administrator.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.report_schedule (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  query_key     text NOT NULL,
  frequency     text NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  day_of_week   int CHECK (day_of_week IS NULL OR day_of_week BETWEEN 0 AND 6),
  day_of_month  int CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 28),
  hour          int NOT NULL DEFAULT 7 CHECK (hour BETWEEN 0 AND 23),
  format        text NOT NULL DEFAULT 'xlsx' CHECK (format IN ('xlsx','csv')),
  is_paused     boolean NOT NULL DEFAULT false,
  owner_id      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  last_run_at   timestamptz,
  next_run_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.report_schedule_recipient (
  schedule_id  uuid NOT NULL REFERENCES property.report_schedule(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY (schedule_id, user_id)
);
CREATE TABLE IF NOT EXISTS property.report_schedule_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id  uuid NOT NULL REFERENCES property.report_schedule(id) ON DELETE CASCADE,
  ran_at       timestamptz NOT NULL DEFAULT now(),
  user_id      uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  email        text,
  status       text NOT NULL CHECK (status IN ('sent','withheld','not_permitted','no_email','failed')),
  row_count    int,
  reason       text
);
CREATE INDEX IF NOT EXISTS idx_report_schedule_run ON property.report_schedule_run (schedule_id, ran_at DESC);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['report_schedule','report_schedule_recipient'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
