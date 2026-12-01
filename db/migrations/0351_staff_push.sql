-- =============================================================================
-- 0351  PUSH NOTIFICATIONS FOR STAFF
--
-- Requirements list v0.1, Release 1, M01 WF-E7: email AND push notifications
-- for submissions, approvals, returns and reminders. Email has been sent since
-- build approvals-2026-10-31a; this adds push to a staff member's browser or
-- installed staff app, using the council's same Web Push keys as the resident
-- app (platform.push_config).
--
-- A staff subscription belongs to a staff user, not to a customer, so it has a
-- table of its own: nothing that pushes to residents can reach a staff device,
-- and nothing that pushes to staff can reach a resident's.
-- =============================================================================
CREATE TABLE IF NOT EXISTS platform.staff_push_subscription (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  endpoint        text NOT NULL,
  endpoint_hash   text NOT NULL UNIQUE,
  p256dh          text NOT NULL,
  auth            text NOT NULL,
  device_label    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_error      text,
  failure_count   int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_staff_push_user ON platform.staff_push_subscription (user_id);
