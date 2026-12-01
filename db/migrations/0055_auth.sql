-- =============================================================================
-- 0055_auth.sql  —  Staff logins, roles & permissions.
--
-- Adds authentication and role-based access control:
--   * app_role      — named roles with a set of permission keys (wildcards ok)
--   * app_user      — extended with a role, a bcrypt password (via pgcrypto),
--                     and a "must change password" flag
--   * app_session   — opaque login sessions (only a hash of the token is stored)
-- Passwords are hashed and verified with pgcrypto's crypt()/gen_salt('bf') —
-- bcrypt, entirely in the database, so a plaintext password is never stored.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.app_role (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL UNIQUE,
  name         text NOT NULL,
  description  text,
  permissions  text[] NOT NULL DEFAULT '{}',   -- e.g. {'rates.*','property.view'}; '*' = everything
  is_system    boolean NOT NULL DEFAULT false,  -- system roles can't be deleted
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE platform.app_user
  ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES platform.app_role(id),
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS platform.app_session (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,             -- sha-256 of the bearer token
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  user_agent  text
);
CREATE INDEX IF NOT EXISTS idx_app_session_user ON platform.app_session (user_id);
CREATE INDEX IF NOT EXISTS idx_app_session_expires ON platform.app_session (expires_at);

-- Standard roles (council-editable, but these are seeded and marked system).
INSERT INTO platform.app_role (code, name, description, permissions, is_system) VALUES
  ('administrator', 'Administrator', 'Full access to every function and to user administration.', ARRAY['*'], true),
  ('rates_officer', 'Rates Officer', 'Runs the rates module; can view property and customers.', ARRAY['rates.*','property.view','customers.view','customers.edit'], true),
  ('finance_officer', 'Finance Officer', 'Receipting, write-offs, refunds, hardship and the general ledger.', ARRAY['rates.view','rates.receipt','rates.writeoff','rates.refund','rates.gl','rates.hardship','property.view','customers.view'], true),
  ('records_officer', 'Records Officer', 'Maintains the property and customer registers.', ARRAY['property.*','customers.*','rates.view'], true),
  ('read_only', 'Read Only', 'Can view records across the system but make no changes.', ARRAY['property.view','customers.view','rates.view'], true)
ON CONFLICT (code) DO NOTHING;

-- Seed an Administrator sign-in (default password — the user is prompted to change
-- it on first login). The pre-existing "system" service account keeps automated /
-- seed attribution and cannot sign in (no password).
INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
SELECT 'gloria', 'gloria@council.local', 'Gloria Jean', crypt('lgerp', gen_salt('bf', 10)), r.id, true, true
FROM platform.app_role r WHERE r.code='administrator'
ON CONFLICT (username) DO NOTHING;

-- Give the existing system account the administrator role too (for seeds/automation).
UPDATE platform.app_user u SET role_id = r.id FROM platform.app_role r
 WHERE u.username='system' AND r.code='administrator' AND u.role_id IS NULL;
