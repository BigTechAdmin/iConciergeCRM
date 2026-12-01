-- 0295_resident_verification_mfa_stepup.sql
-- Idempotent.
--
-- =============================================================================
-- THREE THINGS A RESIDENT ACCOUNT COULD NOT DO, AND WHY EACH ONE MATTERS
--
-- A council asked how a resident completes multi-factor authentication when
-- they sign in to the resident app. The answer was that they cannot, because
-- there was nothing to complete: `property.portal_account` carried a password
-- hash, a lock-out counter and nothing else. Everything under /api/auth/mfa is
-- bound to `platform.app_user`, which is staff.
--
-- Looking at it turned up two more holes underneath that one, and they are in
-- the order they have to be fixed.
--
-- ---- 1. THE EMAIL ADDRESS HAD NEVER BEEN PROVEN -----------------------------
--
-- `portal_account.email_verified` has existed since 0124. It is WRITTEN on the
-- row and read nowhere as an authorisation input, and portal.service.ts says so
-- in as many words:
--
--     There is no verification flow in the portal, so there is nothing here
--     that could make an email address safe to trust.
--
-- Registration was changed to stop trusting a self-asserted address at all:
-- connecting a resident to the council's records is a staff-verified property
-- claim, never a self-granted link. That was right and it left the address
-- itself unproven, which matters for three things a council actually does with
-- it: send the rate notice, send the one-time password, and recover the
-- account. It also has to be fixed BEFORE anything is emailed as a factor, or
-- the factor is delivered to an address nobody checked.
--
-- A verification is its own row rather than a column, because a CHANGE of
-- address has to verify the NEW one while the OLD one still works: the pending
-- address lives on the verification until it is proven, and only then moves
-- onto the account. A column could not hold both at once, and an account
-- half-way through a change of address must still be able to receive the
-- council's post.
--
-- ---- 2. A SECOND FACTOR THE RESIDENT CHOOSES --------------------------------
--
-- Mirrors `platform.app_user` column for column, deliberately: the TOTP seed,
-- the pending seed mid-enrolment, the replay step, the per-account throttle and
-- single-use recovery codes. It is the same machinery, the same RFC 6238 and
-- the same secret vault, so there is one implementation of this in the product
-- rather than two that drift.
--
-- WITH ONE COLUMN DELIBERATELY ABSENT. `platform.app_user` has `mfa_required`
-- and so does `platform.app_role`, because a council can reasonably insist on a
-- second factor from the officer who runs the payment file. There is no
-- equivalent here and that is a decision, not an omission: a resident portal
-- that demands an authenticator app turns every resident without a smartphone
-- into a phone call or a counter visit, which is the thing the app exists to
-- prevent. A resident who wants the protection can have it; a council cannot
-- impose it. If that is ever revisited it should be revisited in the open,
-- which is why this paragraph is here rather than a column being left ready.
--
-- ---- 3. A STEP-UP, BECAUSE A SESSION IS NOT A DECISION ----------------------
--
-- Most of what a resident does in the app is read their own information and
-- report a pothole. A few things are different in kind: changing the email the
-- account signs in with, setting up a direct debit against a bank account, and
-- paying. A session that has been open on a shared or borrowed phone since last
-- Tuesday should not be enough for those on its own.
--
-- So the session records when it was last re-authenticated, and those few
-- actions require that to have been recent. It is on the SESSION rather than
-- carried in a token because a step-up has to be revocable: signing out, or an
-- administrator ending the session, must end the elevation with it.
-- =============================================================================

-- ---- 1. Email verification --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.portal_email_verification (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  -- The address being PROVEN, which on a change is the new one and is not yet
  -- on the account. On a first verification it is the account's own address.
  email       citext NOT NULL,
  -- bcrypt via pgcrypto, exactly like a password and a staff recovery code,
  -- because that is what it is: a credential that grants something.
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- How many times a code has been submitted against this verification. A
  -- six-digit code needs a per-row throttle as much as a password does.
  attempts    int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_portal_verify_account
  ON property.portal_email_verification (account_id) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_portal_verify_expiry
  ON property.portal_email_verification (expires_at) WHERE used_at IS NULL;

-- ---- 2. The resident's own second factor ------------------------------------
ALTER TABLE property.portal_account
  -- Sealed in the AES-256-GCM vault, through the same slot machinery the staff
  -- seed uses. Never returned to a browser, in any shape, at any time.
  ADD COLUMN IF NOT EXISTS mfa_secret         text,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret text,
  ADD COLUMN IF NOT EXISTS mfa_enabled        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_enabled_at     timestamptz,
  -- Replay protection, same rule as staff: a code is accepted only for a time
  -- step STRICTLY GREATER than the highest already accepted, so a code seen
  -- over a shoulder cannot be used again inside its own window.
  ADD COLUMN IF NOT EXISTS mfa_last_step      bigint,
  -- Survives a restart and covers an attacker rotating source addresses, which
  -- the in-process rate limiter cannot.
  ADD COLUMN IF NOT EXISTS mfa_failed_count   int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mfa_locked_until   timestamptz;

CREATE TABLE IF NOT EXISTS property.portal_recovery_code (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_recovery_account
  ON property.portal_recovery_code (account_id) WHERE used_at IS NULL;

-- ---- 3. The step-up marker on the session -----------------------------------
ALTER TABLE property.portal_session
  ADD COLUMN IF NOT EXISTS stepped_up_at timestamptz;

-- ---- 4. A resident event log, because there was none ------------------------
--
-- `platform.login_event` references `platform.app_user`, so it is staff only: a
-- resident's sign-ins, lock-outs and password changes have never been recorded
-- anywhere. That was survivable while the account did one thing. It stops being
-- survivable the moment the account can prove an address, carry a second factor
-- and elevate itself to change bank details, because those produce exactly the
-- questions a council is asked months later and cannot currently answer:
--
--     "Was that address ever actually verified, and when?"
--     "When did this account turn on two-factor, and who reset it?"
--     "Did somebody re-authenticate before the direct debit changed?"
--
-- Deliberately NOT a general audit table. It records that an event happened, to
-- which account, from what sort of device, and nothing a resident typed: no
-- codes, no tokens, no addresses other than the one being proven, and never the
-- content of anything. A log that holds the thing it is protecting is a second
-- copy of the risk.
CREATE TABLE IF NOT EXISTS property.portal_account_event (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES property.portal_account(id) ON DELETE SET NULL,
  -- Kept alongside the reference so the record survives the account being
  -- erased, which a resident may ask for and which must not silently delete the
  -- council's record that it happened.
  email      citext,
  event      text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  ip         text,
  user_agent text,
  -- One short sentence of context, written by the server, never by a resident.
  detail     text,
  CONSTRAINT portal_account_event_kind_chk CHECK (event IN (
    'sign_in', 'sign_in_failed', 'locked', 'sign_out', 'password_changed',
    'email_verify_sent', 'email_verified', 'email_changed',
    'mfa_enabled', 'mfa_disabled', 'mfa_failed', 'mfa_recovery_used', 'mfa_reset_by_staff',
    'stepped_up', 'step_up_failed'))
);
CREATE INDEX IF NOT EXISTS idx_portal_event_account ON property.portal_account_event (account_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_event_at ON property.portal_account_event (at DESC);
