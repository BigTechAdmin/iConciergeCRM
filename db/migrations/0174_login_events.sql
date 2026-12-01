-- =============================================================================
-- 0174 — Login / logout event log (System Users → Login and Logout Events).
--   An append-only record of sign-in and sign-out events, searchable by login
--   name. The login name + display name are copied onto each row so the history
--   survives even if the user account is later deleted.
-- Idempotent.
-- =============================================================================
CREATE TABLE IF NOT EXISTS platform.login_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  login_name  text,
  full_name   text,
  event       text NOT NULL,          -- login | logout | login_failed
  at          timestamptz NOT NULL DEFAULT now(),
  ip          text,
  user_agent  text,
  CONSTRAINT login_event_kind_chk CHECK (event IN ('login','logout','login_failed'))
);
CREATE INDEX IF NOT EXISTS idx_login_event_at ON platform.login_event(at DESC);
CREATE INDEX IF NOT EXISTS idx_login_event_name ON platform.login_event(lower(login_name));
