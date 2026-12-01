-- =============================================================================
-- 0195_password_policy_and_secret_encryption.sql
--
-- Two ISO 27001 findings, closed together because they are the same finding
-- twice: the system's own credentials were not being protected to the standard
-- it asks of everyone else's.
--
--   GAP 1  The staff password minimum was FIVE characters and the resident
--          minimum SIX, with no blocklist, no reuse check and no context check.
--          Every other control in this system — single sign-on, the second
--          factor, permission auditing, the lockout — sits behind that.
--
--   GAP 2  Five values were stored in clear text: the OIDC client secret, every
--          TOTP seed (`mfa_secret`, and `mfa_pending_secret` mid-enrolment), the
--          SMTP password and Graph client secret, the AI provider key, and the
--          VAPID private key. `Backup.bat` writes an unencrypted pg_dump into
--          .\backups fourteen times over, so "someone with a database dump" is
--          now "someone who can read a folder".
--
-- WHAT THIS FILE DOES AND DOES NOT DO
-- -----------------------------------------------------------------------------
-- It adds the policy dials, the password history, and the marker row that the
-- application's one-time encryption sweep stamps.
--
-- It does NOT encrypt anything. It cannot: the encryption key is deliberately
-- NOT in this database — that is the entire control, because a key stored beside
-- the ciphertext protects nothing from the dump it is sitting in. The conversion
-- is done once by the API (apps/api/src/identity/secret-store.ts) under an
-- advisory lock, in one transaction, before any of the five can be read. See
-- that file for why that is the shape that leaves no window in which some of the
-- five are sealed and some are not.
--
-- NOBODY IS LOCKED OUT BY THIS MIGRATION
-- -----------------------------------------------------------------------------
-- Existing passwords are untouched and existing sign-ins keep working. The new
-- rules apply at the moment a password is SET, which is the only moment a
-- verifier can apply them anyway — all we hold is a bcrypt hash, so there is no
-- way to know whether an existing password would pass, and forcing everybody to
-- change on the morning of an upgrade is a help-desk outage, not a security
-- improvement. `password_changed_at` is left NULL on every existing account,
-- which is the honest record: "set under rules we cannot reconstruct". A council
-- that wants to force the transition has POST /api/users/require-password-change.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- The dials, on the auth policy row 0191 already created.
-- -----------------------------------------------------------------------------
-- They live there rather than in a table of their own because a council's
-- administrator thinks of "how people sign in" as one page, and because
-- AuthPolicyService already caches, invalidates and audits that row.
ALTER TABLE platform.auth_policy
  -- EIGHT, and the number is a decision rather than a default.
  --
  -- NIST SP 800-63B's rule for a verifier is "SHALL require a minimum of eight
  -- characters, SHOULD require fifteen". Eight is the standard's floor and it is
  -- what ships, because the controls that actually stop the attacks against a
  -- system like this one are the ones sitting beside it: the blocklist (which is
  -- how weak passwords are really broken — guessed from a list, not cracked),
  -- the five-attempt lockout, bcrypt at cost 10, the reuse ban, and an optional
  -- second factor. A twelve-character minimum with none of those is a worse
  -- system than an eight-character minimum with all of them.
  --
  -- It is configurable UPWARDS to 64 and cannot be set below 8 (the API clamps
  -- it, so a hand-edited row cannot weaken the standard's floor either). A
  -- council whose own ISMS specifies twelve or fourteen sets it here and the
  -- whole system — staff, residents, the strength meter, the message shown
  -- before anybody types — follows from this one number.
  ADD COLUMN IF NOT EXISTS password_min_length int NOT NULL DEFAULT 8,
  -- How many previous passwords an account may not go back to. Five is the
  -- number nearly every council ISMS already specifies. Zero switches the check
  -- off, which is the honest way to offer "we do not want this" rather than
  -- having somebody discover the history table and wonder what it is for.
  --
  -- Note what is deliberately ABSENT: there is no expiry setting. Forced
  -- rotation is the control NIST specifically tells verifiers not to impose,
  -- because it produces `Autumn2026!` followed by `Summer2027!` and a workforce
  -- that writes passwords down. `password_changed_at` below records the AGE of
  -- every password so a council can report on it for their ISMS without anybody
  -- being made to change one on a timer.
  ADD COLUMN IF NOT EXISTS password_history_depth int NOT NULL DEFAULT 5;

ALTER TABLE platform.auth_policy
  DROP CONSTRAINT IF EXISTS auth_policy_password_min_length_chk;
ALTER TABLE platform.auth_policy
  ADD CONSTRAINT auth_policy_password_min_length_chk
  CHECK (password_min_length BETWEEN 8 AND 64);
ALTER TABLE platform.auth_policy
  DROP CONSTRAINT IF EXISTS auth_policy_password_history_chk;
ALTER TABLE platform.auth_policy
  ADD CONSTRAINT auth_policy_password_history_chk
  CHECK (password_history_depth BETWEEN 0 AND 24);

-- -----------------------------------------------------------------------------
-- When each password was last set.
-- -----------------------------------------------------------------------------
-- NULL means "before this migration, under rules we cannot reconstruct". That is
-- the transitional state, and it is deliberately distinguishable from "changed
-- long ago" so an administrator can see who has never chosen a password under
-- the current policy without that being an accusation of anything.
ALTER TABLE platform.app_user      ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
ALTER TABLE property.portal_account ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;

-- -----------------------------------------------------------------------------
-- Password history — bcrypt hashes only, and BOTH tables live in `platform`.
-- -----------------------------------------------------------------------------
-- The resident one belongs in `platform` even though `portal_account` is in
-- `property`, and the reason is the same one migration 0190 gives for
-- push_subscription: the low-code query runtime enumerates the `property` schema
-- and can publish a list over any table in it. A table of password hashes must
-- not be reachable by a mechanism whose job is to make tables reachable. The
-- foreign key crosses schemas, which PostgreSQL is happy with, and the
-- customer-merge routine discovers referencing tables from pg_constraint rather
-- than a hand-kept list, so a merged resident's history follows them.
--
-- Hashes, never anything reversible. A history table is by definition a list of
-- every password a person has ever chosen; held in any recoverable form it would
-- be a far worse thing to lose than the current password, and people reuse
-- passwords across systems. So the reuse check is a bcrypt comparison per
-- remembered password, paid only when somebody changes one.
CREATE TABLE IF NOT EXISTS platform.password_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  set_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_history_user ON platform.password_history (user_id, set_at DESC);

CREATE TABLE IF NOT EXISTS platform.portal_password_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  set_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_password_history_account ON platform.portal_password_history (account_id, set_at DESC);

-- Seed the history with each account's CURRENT hash.
--
-- Without this, the very first change after the upgrade would let somebody swap
-- to their previous password and back again: the history would be empty, so
-- "have you used this before?" would have nothing to compare against, and the
-- password they had yesterday would be free to return to tomorrow. Backfilling
-- makes the rule true from the first change rather than from the second.
INSERT INTO platform.password_history (user_id, password_hash, set_at)
SELECT u.id, u.password_hash, COALESCE(u.updated_at, u.created_at, now())
  FROM platform.app_user u
 WHERE u.password_hash IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM platform.password_history h WHERE h.user_id = u.id);

INSERT INTO platform.portal_password_history (account_id, password_hash, set_at)
SELECT a.id, a.password_hash, COALESCE(a.updated_at, a.created_at, now())
  FROM property.portal_account a
 WHERE a.password_hash IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM platform.portal_password_history h WHERE h.account_id = a.id);

-- -----------------------------------------------------------------------------
-- The encryption marker.
-- -----------------------------------------------------------------------------
-- One row, written once by the application's sweep. `migrated_at` is what makes
-- the reader strict afterwards: before it is set, a plaintext value is simply a
-- database that has not been converted yet; after it is set, a plaintext value
-- is a value somebody wrote directly to the database behind the application's
-- back, and is reported as an error rather than quietly used.
--
-- `key_id` is a fingerprint DERIVED from the key (the first 12 hex of a salted
-- SHA-256 of it), never the key. It is here so that "which key is this database
-- expecting?" can be answered from a dump without the dump containing anything
-- useful — and so that restoring onto a machine with a different keyring
-- produces a clear diagnosis instead of a fortnight of odd symptoms.
CREATE TABLE IF NOT EXISTS platform.secret_state (
  id           int PRIMARY KEY DEFAULT 1,
  migrated_at  timestamptz,
  rotated_at   timestamptz,
  key_id       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT secret_state_singleton CHECK (id = 1)
);
INSERT INTO platform.secret_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_secret_state_ts') THEN
    CREATE TRIGGER trg_secret_state_ts BEFORE INSERT OR UPDATE
      ON platform.secret_state FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Keep the new history tables out of the audit log.
-- -----------------------------------------------------------------------------
-- Migration 0188 audits access-control changes and 0191 extended it, redacting
-- password_hash and the MFA seeds so the audit trail never becomes a second copy
-- of the credential. These two tables are nothing BUT credentials, so they carry
-- no audit trigger at all — auditing them would file a full copy of every hash
-- into audit.audit_log, which is exactly the mistake the redaction list exists
-- to prevent. The fact that a password changed is already recorded, in
-- platform.login_event and on the account row itself.
COMMENT ON TABLE platform.password_history IS
  'Previous bcrypt hashes, newest first, trimmed to auth_policy.password_history_depth. Deliberately un-audited: it is credential material only.';
COMMENT ON TABLE platform.portal_password_history IS
  'Previous bcrypt hashes for resident portal accounts. Deliberately un-audited: it is credential material only.';
COMMENT ON TABLE platform.secret_state IS
  'Marker for the one-time encryption of stored secrets. key_id is a fingerprint of the key, never the key — the key is outside the database on purpose.';

-- -----------------------------------------------------------------------------
-- One new kind of login event: 'mfa_unreadable'.
-- -----------------------------------------------------------------------------
-- When a second-factor seed cannot be decrypted — the keyring was lost when this
-- database was restored onto a new machine, or somebody moved a ciphertext
-- between rows — MfaService FAILS CLOSED: it refuses the sign-in rather than
-- treating the account as having no second factor. That refusal has to be
-- visible, because the person on the phone will describe it as "my authenticator
-- has stopped working" and the answer ("this server does not have the key that
-- seed was encrypted with") is not one they can reach on their own.
--
-- The CHECK below is why this is a migration rather than just a new string:
-- `MfaService.logEvent` deliberately swallows its own errors — nobody's sign-in
-- should fail because an event could not be written — so an event kind missing
-- from this list is written nowhere and reported nowhere. That is the same
-- silent shape that hid the notification channel bug in 0184, and the same
-- remedy: widen the vocabulary in the migration that introduces the event.
ALTER TABLE platform.login_event DROP CONSTRAINT IF EXISTS login_event_kind_chk;
ALTER TABLE platform.login_event ADD CONSTRAINT login_event_kind_chk
  CHECK (event IN (
    'login','logout','login_failed',
    'sso_login','sso_failed','sso_linked','sso_provisioned',
    'mfa_failed','mfa_recovery','mfa_enabled','mfa_disabled','mfa_reset',
    'mfa_unreadable',   -- the stored seed could not be decrypted; sign-in refused
    'sso_only_suspended'
  ));
