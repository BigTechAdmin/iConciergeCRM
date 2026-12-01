-- =============================================================================
-- 0330  PAY RUNS BY DELEGATION, ACCESS REVIEWS, AND TIMESHEET REMINDERS
--
-- Requirements list v0.1, Release 1, M01: WP04.23 (payroll approval in the
-- delegation framework), WP04.19 (system-triggered access reviews), WP04.22
-- (access that no longer matches a person's role, checked when it changes),
-- WF-E2 (reminders to staff who have not submitted a timesheet).
-- =============================================================================

-- ---- 1. Pay runs through the delegation framework (WP04.23) ----------------
/* A kind row, so a council routes pay run approval the way it routes
   everything else: to a named position, the preparer's manager, or the first
   position up the line whose financial delegation covers the run's gross.
   It is enforced only when the council switches it on (approvals settings,
   payRunDelegation), because until then payroll.approve alone decided it. */
INSERT INTO property.approval_kind (code, label, is_system, route_rule, due_days, escalate_after_days)
VALUES ('pay_run', 'Pay run', true, 'manager', 1, NULL),
       ('access_review', 'Access review', true, 'manager', 10, 5)
ON CONFLICT (code) DO NOTHING;

-- ---- 2. Access reviews (WP04.19, WP04.22) -----------------------------------
/* One row per review of one person's access: periodic, or because their role
   or position changed. The review itself is an approval request routed to the
   person's manager: approve means "this access is right for what they do
   now", decline means "it needs to change", and either is recorded here.
   Nothing is removed automatically. A review that says change is needed is
   listed for a user administrator, who makes the change. */
CREATE TABLE IF NOT EXISTS property.access_review (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  employee_id   uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  reason        text NOT NULL,
  detail        text,
  role_name     text,
  permissions   text[] NOT NULL DEFAULT '{}',
  approval_id   uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'pending',
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  decided_by    uuid,
  note          text,
  actioned_at   timestamptz,
  actioned_by   uuid,
  CONSTRAINT access_review_reason_chk CHECK (reason IN ('periodic','role_change','position_change')),
  CONSTRAINT access_review_status_chk CHECK (status IN ('pending','confirmed','change_needed','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_access_review_user ON property.access_review (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_access_review_approval ON property.access_review (approval_id);

/* WHAT HAS CHANGED AND STILL NEEDS A REVIEW. Written by the database the
   moment a sign-in's role changes, or the moment the employee behind a
   sign-in moves position, whichever screen, import or script did it. The
   reminders sweep turns each row into a review request routed to the
   person's (new) manager. A trigger rather than a call in each service,
   because a position can change in four places and a role in two, and a
   check that one of them forgot is the gap WP04.22 describes. */
CREATE TABLE IF NOT EXISTS property.access_review_queue (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  reason      text NOT NULL,
  detail      text,
  queued_at   timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  CONSTRAINT access_review_queue_reason_chk CHECK (reason IN ('role_change','position_change'))
);
CREATE INDEX IF NOT EXISTS idx_access_review_queue_open ON property.access_review_queue (queued_at) WHERE processed_at IS NULL;

CREATE OR REPLACE FUNCTION property.queue_access_review_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role_id IS DISTINCT FROM OLD.role_id AND NEW.is_active AND NOT NEW.is_service_account THEN
    INSERT INTO property.access_review_queue (user_id, reason, detail)
    VALUES (NEW.id, 'role_change', 'Role changed from '
      || COALESCE((SELECT name FROM platform.app_role WHERE id = OLD.role_id), 'none') || ' to '
      || COALESCE((SELECT name FROM platform.app_role WHERE id = NEW.role_id), 'none') || '.');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_queue_access_review_role ON platform.app_user;
CREATE TRIGGER trg_queue_access_review_role AFTER UPDATE OF role_id ON platform.app_user
  FOR EACH ROW EXECUTE FUNCTION property.queue_access_review_role();

CREATE OR REPLACE FUNCTION property.queue_access_review_position() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.position_id IS DISTINCT FROM OLD.position_id AND NEW.app_user_id IS NOT NULL THEN
    INSERT INTO property.access_review_queue (user_id, reason, detail)
    SELECT NEW.app_user_id, 'position_change', 'Moved from '
      || COALESCE((SELECT title FROM property.position WHERE id = OLD.position_id), 'no position') || ' to '
      || COALESCE((SELECT title FROM property.position WHERE id = NEW.position_id), 'no position') || '.'
     WHERE EXISTS (SELECT 1 FROM platform.app_user u WHERE u.id = NEW.app_user_id AND u.is_active AND NOT u.is_service_account);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_queue_access_review_position ON property.employee;
CREATE TRIGGER trg_queue_access_review_position AFTER UPDATE OF position_id ON property.employee
  FOR EACH ROW EXECUTE FUNCTION property.queue_access_review_position();

-- ---- 3. Timesheet reminders (WF-E2) ------------------------------------------
/* One row per person reminded for one week, so the sweep reminds each
   person once per week however often it runs. */
CREATE TABLE IF NOT EXISTS property.timesheet_reminder (
  employee_id  uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  week_ending  date NOT NULL,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, week_ending)
);

-- ---- Audited -----------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_access_review ON property.access_review;
CREATE TRIGGER trg_audit_access_review AFTER INSERT OR UPDATE OR DELETE ON property.access_review
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- Pay runs: by what right it was approved ----------------------------------
ALTER TABLE property.pay_run ADD COLUMN IF NOT EXISTS approved_via      text;
ALTER TABLE property.pay_run ADD COLUMN IF NOT EXISTS approved_position text;
ALTER TABLE property.pay_run ADD COLUMN IF NOT EXISTS approval_reason   text;
