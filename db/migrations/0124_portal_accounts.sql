-- =============================================================================
-- 0124_portal_accounts.sql — Customer self-service portal identity.
--
--   The FIRST layer of the resident-facing native app / PWA. A portal account is
--   a login identity for a RESIDENT (customer), completely separate from staff
--   `platform.app_user` accounts and their roles. A portal account is bound 1:1
--   to a `property.customer`, so everything the resident can see or do is scoped
--   to their own customer record (their account, their properties, their service
--   requests). Passwords are hashed with pgcrypto (bcrypt) exactly like staff,
--   and sessions are opaque bearer tokens of which only a SHA-256 hash is stored.
--
--   Nothing here touches staff auth — the two authentication systems are
--   independent and gated by different guards.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.portal_account (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id                 uuid NOT NULL UNIQUE REFERENCES property.customer(id) ON DELETE CASCADE,
  email                       citext NOT NULL UNIQUE,      -- the login identity
  password_hash               text,                        -- bcrypt via pgcrypto
  is_active                   boolean NOT NULL DEFAULT true,
  email_verified              boolean NOT NULL DEFAULT false,
  receive_email_notifications boolean NOT NULL DEFAULT true, -- "Receive email notifications" toggle
  failed_login_count          int NOT NULL DEFAULT 0,
  locked_until                timestamptz,
  last_login_at               timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_account_customer ON property.portal_account (customer_id);

CREATE TABLE IF NOT EXISTS property.portal_session (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  token_hash   text NOT NULL,
  expires_at   timestamptz NOT NULL,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_portal_session_token ON property.portal_session (token_hash);
CREATE INDEX IF NOT EXISTS idx_portal_session_account ON property.portal_session (account_id);

-- Keep updated_at fresh on the account.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname='set_row_timestamps' AND pronamespace='platform'::regnamespace) THEN
    DROP TRIGGER IF EXISTS trg_portal_account_ts ON property.portal_account;
    CREATE TRIGGER trg_portal_account_ts BEFORE INSERT OR UPDATE ON property.portal_account
      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;
