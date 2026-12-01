-- =============================================================================
-- 0191_sso_mfa.sql — Staff single sign-on (OpenID Connect) and multi-factor
--                    authentication (TOTP, RFC 6238).
--
-- WHY
-- GO-LIVE.md open item 1: `platform.app_user.external_idp` has existed since
-- migration 0001 and nothing ever implemented it. NSW councils on Entra ID
-- expect to federate staff sign-in, and a security reviewer asks about MFA.
--
-- ON THE EXISTING `external_idp` COLUMN
-- It is the right idea and half the shape. A federated identity is a PAIR —
-- the issuer AND the subject identifier the issuer assigned — and only the pair
-- is unique. `external_idp` alone can record THAT an account is federated but
-- not WHICH person at the provider it is, so on its own it cannot answer the
-- only question that matters at sign-in ("which LGERP user is this token
-- about?") without falling back to matching on email, which is precisely the
-- match that must not be authoritative (an email address is reassignable, and
-- at some providers settable by the user). So: `external_idp` is kept and now
-- holds the ISSUER, and `external_subject` is added to hold the `sub` claim.
-- The pair is uniquely indexed. Nothing about the old column changes, and an
-- install with no IdP configured has both columns null, exactly as today.
--
-- EVERYTHING HERE IS OFF BY DEFAULT. A council with no identity provider and no
-- MFA policy gets byte-identical sign-in behaviour: sso_config.enabled is false,
-- auth_policy requires nothing, and app_user.mfa_enabled is false everywhere.
--
-- Additive and idempotent throughout.
-- =============================================================================

-- ---- 1. Federated identity on the staff account -----------------------------
ALTER TABLE platform.app_user
  -- The provider's immutable subject identifier (Entra ID: the `oid`-backed
  -- `sub`). This, not the email address, is the identity.
  ADD COLUMN IF NOT EXISTS external_subject text,
  ADD COLUMN IF NOT EXISTS sso_linked_at    timestamptz,
  ADD COLUMN IF NOT EXISTS sso_last_login_at timestamptz,
  -- Break-glass: this account may always sign in with its local password, even
  -- when the council has set the policy to "single sign-on only". See the note
  -- on platform.auth_policy.local_password_policy below — without at least one
  -- of these, a broken IdP is a permanent, total lockout.
  ADD COLUMN IF NOT EXISTS local_login_always_allowed boolean NOT NULL DEFAULT false,
  -- ---- TOTP factor ----
  ADD COLUMN IF NOT EXISTS mfa_enabled      boolean NOT NULL DEFAULT false,
  -- The active shared secret, Base32. Two notes:
  --  * it is stored recoverable, not hashed, because TOTP verification needs the
  --    secret itself — that is inherent to the algorithm, not a shortcut. It is
  --    therefore treated like a credential everywhere it could otherwise leak:
  --    never returned by any read endpoint after enrolment, and REDACTED in the
  --    audit trigger below.
  --  * `mfa_pending_secret` is separate on purpose. A secret only becomes the
  --    account's factor once the person has proved they can generate a code from
  --    it; until then it lives in the pending column and protects nothing. See
  --    the enrolment note in mfa.service.ts.
  ADD COLUMN IF NOT EXISTS mfa_secret       text,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret text,
  ADD COLUMN IF NOT EXISTS mfa_pending_at   timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_enabled_at   timestamptz,
  -- Replay protection: the highest RFC 6238 time step this account has ever had
  -- accepted. A code is only accepted for a step STRICTLY GREATER than this, so
  -- a code observed (over a shoulder, in a log, on a phishing page) cannot be
  -- used a second time inside its own 90-second window.
  ADD COLUMN IF NOT EXISTS mfa_last_step    bigint,
  -- Per-user requirement, independent of the person's role.
  ADD COLUMN IF NOT EXISTS mfa_required     boolean NOT NULL DEFAULT false,
  -- Per-account throttle on the second factor. The in-process RateLimitGuard
  -- blunts a burst; this is what survives a restart and covers an attacker who
  -- rotates source addresses.
  ADD COLUMN IF NOT EXISTS mfa_failed_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mfa_locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_reset_at     timestamptz;

-- The federated identity is (issuer, subject) and must be unique. Partial, so
-- the overwhelming majority of rows (no IdP) are not in the index at all.
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_user_external_identity
  ON platform.app_user (external_idp, external_subject)
  WHERE external_idp IS NOT NULL AND external_subject IS NOT NULL;

-- ---- 2. Per-role MFA requirement --------------------------------------------
-- "Require a second factor of anyone who can write off rates or run a payment
-- file, without imposing it on the whole depot." The requirement is a property
-- of the role because that is where those powers already live.
ALTER TABLE platform.app_role
  ADD COLUMN IF NOT EXISTS mfa_required boolean NOT NULL DEFAULT false;

-- ---- 3. Single-use recovery codes -------------------------------------------
-- Hashed with pgcrypto bcrypt, exactly like a password, because that is what
-- they are: a credential that grants a session. Shown once at generation and
-- never again; the UI can only ever say how many are left.
CREATE TABLE IF NOT EXISTS platform.app_user_recovery_code (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recovery_code_user ON platform.app_user_recovery_code (user_id) WHERE used_at IS NULL;

-- ---- 4. OpenID Connect provider configuration (singleton) -------------------
-- Per council, like every other integration in this product (cf.
-- property.sr_ai_config). Nothing is read from environment variables, so a
-- council administrator can configure federation from the Administration screen
-- without a restart and without editing a .env on a server they cannot reach.
CREATE TABLE IF NOT EXISTS platform.sso_config (
  id             int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled        boolean NOT NULL DEFAULT false,
  -- What the sign-in button says. Councils call it different things and the
  -- staff member should recognise their own.
  provider_name  text NOT NULL DEFAULT 'Microsoft Entra ID',
  -- The issuer, exactly as it appears in the `iss` claim, e.g.
  -- https://login.microsoftonline.com/<tenant-id>/v2.0
  issuer         text,
  -- Optional override for providers whose metadata is not at
  -- <issuer>/.well-known/openid-configuration.
  discovery_url  text,
  client_id      text,
  -- Optional: with PKCE a public client needs no secret, and not having one to
  -- store is strictly better. Present for providers (and app registrations)
  -- that insist on a confidential client.
  client_secret  text,
  scopes         text NOT NULL DEFAULT 'openid profile email',
  -- Where the provider sends the browser back to. This is the STAFF WEB APP's
  -- address, not the API's: the app reads ?code=&state= and posts them to the
  -- API. That keeps the redirect target something a council already publishes,
  -- avoids a cross-origin redirect chain, and means the API never has to serve
  -- HTML. It must match the provider's app registration character for character.
  redirect_uri   text,

  -- ---- Account-linking policy (the security decisions; see oidc.service.ts) --
  -- May a first-time federated sign-in be matched to an existing local account
  -- by EMAIL? Only ever with a verified email claim, only to exactly one active
  -- account, and only when that account is not already linked to a different
  -- subject. On (the default) because without it nobody can ever complete a
  -- first sign-in unless an administrator hand-enters provider object ids.
  allow_email_match     boolean NOT NULL DEFAULT true,
  -- May a successful sign-in CREATE an account? Off by default: everyone in a
  -- council's Entra tenant includes contractors, shared mailboxes and the
  -- library's guest accounts, and "read only" in this product means every
  -- resident's name, address and financial position.
  auto_provision        boolean NOT NULL DEFAULT false,
  -- The role a provisioned account gets. NULL means no role at all — an account
  -- that exists and can sign in but can do nothing until an administrator grants
  -- something. That is the safe answer and it is the default.
  auto_provision_role_id uuid REFERENCES platform.app_role(id),
  -- Optional allow-list of email domains, applied to matching and provisioning.
  allowed_domains       text[] NOT NULL DEFAULT '{}',
  -- Call the provider's end-session endpoint on sign-out (see the sign-out note
  -- in sso.controller.ts). On by default: on a shared counter PC, leaving the
  -- provider session alive means the next click of the SSO button silently
  -- signs the next person in as the previous one.
  end_session           boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.sso_config (id, enabled) VALUES (1, false) ON CONFLICT (id) DO NOTHING;

-- ---- 5. Authentication policy (singleton) -----------------------------------
CREATE TABLE IF NOT EXISTS platform.auth_policy (
  id                  int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- 'allow'    — local passwords always work (today's behaviour, the default).
  -- 'sso_only' — an account LINKED to the identity provider must use it.
  --
  -- The lockout risk is the whole design problem here, and it is dealt with in
  -- three layers rather than by refusing to offer the setting:
  --   1. Accounts flagged local_login_always_allowed are never blocked, and the
  --      API REFUSES to switch this to 'sso_only' unless at least one active
  --      full administrator is either flagged or not linked at all. You cannot
  --      configure yourself out of the building.
  --   2. 'sso_only' is SUSPENDED automatically while the provider is unreachable
  --      (see sso_unreachable_grace_minutes). An expired IdP certificate is a
  --      far more likely event than an attacker who holds a valid local password
  --      AND can take Entra ID offline; the suspension is recorded in
  --      platform.login_event so it is visible rather than silent.
  --   3. The environment variable AUTH_SSO_BREAK_GLASS=1 disables the
  --      restriction outright for whoever can restart the service.
  local_password_policy text NOT NULL DEFAULT 'allow'
    CHECK (local_password_policy IN ('allow','sso_only')),
  sso_unreachable_grace_minutes int NOT NULL DEFAULT 10,

  -- Require a second factor of everybody. Off by default; the per-role and
  -- per-user flags are the finer-grained answer.
  mfa_required_all    boolean NOT NULL DEFAULT false,
  -- Days a person may keep signing in after MFA becomes required for them
  -- before enrolment is compulsory. 0 = compulsory immediately. This exists
  -- because switching the policy on for 400 staff at 9am on a Monday with no
  -- grace period is a help-desk outage, not a security improvement.
  mfa_grace_days      int NOT NULL DEFAULT 7,
  -- If the identity provider already performed multi-factor authentication,
  -- don't ask again. See the composition note in mfa.service.ts: this only
  -- suppresses the LGERP challenge when the ID token actually evidences a
  -- second factor (an `amr` value, or a matching `acr`), never merely because
  -- the sign-in came through SSO.
  mfa_trust_idp       boolean NOT NULL DEFAULT true,
  mfa_accepted_acr    text[] NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.auth_policy (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---- 6. In-flight authorization requests (state / nonce / PKCE) -------------
-- WHY A TABLE AND NOT A MAP IN MEMORY
-- state, nonce and the PKCE verifier have to survive between the redirect out
-- and the redirect back — which, behind a load balancer, is very often a
-- DIFFERENT API instance. A process-local map would fail roughly (N-1)/N of all
-- sign-ins on a multi-instance install, intermittently, with an error that reads
-- like "your sign-in expired". It would also lose every in-flight sign-in on a
-- restart. The row is tiny, lives for minutes, and is deleted on use.
--
-- BROWSER BINDING. Each row also carries the hash of a `browser_token` handed
-- only to the JavaScript that started the flow (kept in sessionStorage — per
-- tab, never sent to the provider, gone when the tab closes). The callback must
-- present it. Without that, an attacker who can obtain a valid code+state pair
-- could complete the flow in their own browser; with it, a state value alone is
-- useless. It is the cookie-less equivalent of binding state to the session.
CREATE TABLE IF NOT EXISTS platform.sso_auth_request (
  state              text PRIMARY KEY,
  nonce              text NOT NULL,
  code_verifier      text NOT NULL,
  browser_token_hash text NOT NULL,
  redirect_uri       text NOT NULL,
  issuer             text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  -- Single use. The row is deleted on a successful exchange; this column exists
  -- so a REPLAY can be distinguished from a state that never existed, which is
  -- the difference between "your sign-in timed out" and something worth logging.
  consumed_at        timestamptz,
  ip                 text
);
CREATE INDEX IF NOT EXISTS idx_sso_auth_request_expiry ON platform.sso_auth_request (expires_at);

-- ---- 7. Event log kinds -----------------------------------------------------
-- platform.login_event already records login / logout / login_failed. Federated
-- and second-factor events belong in the same log — an administrator looking for
-- "how did this person get in" should not have to know which mechanism was used
-- to know where to look.
ALTER TABLE platform.login_event DROP CONSTRAINT IF EXISTS login_event_kind_chk;
ALTER TABLE platform.login_event ADD CONSTRAINT login_event_kind_chk
  CHECK (event IN (
    'login','logout','login_failed',
    'sso_login',        -- a session established through the identity provider
    'sso_failed',       -- the provider round trip was rejected (and why, in user_agent-adjacent detail)
    'sso_linked',       -- a federated identity was bound to an account for the first time
    'sso_provisioned',  -- a new account was created from a federated sign-in
    'mfa_failed',       -- a wrong / replayed second factor
    'mfa_recovery',     -- a single-use recovery code was spent
    'mfa_enabled','mfa_disabled','mfa_reset',
    'sso_only_suspended'  -- local passwords re-permitted because the IdP was unreachable
  ));

-- ---- 8. Keep the access-control audit honest about the new columns ----------
-- Migration 0188 put platform.app_user under audit.log_change_ex with
-- password_hash redacted. Two things must change now, and both are easy to miss:
--
--   1. REDACTION. The audit function stores a full jsonb snapshot of the row.
--      app_user now carries mfa_secret and mfa_pending_secret, so ANY audited
--      update to the row — a role change, say — would otherwise copy the live
--      TOTP secret into a table kept for years. That would turn the
--      accountability record into a credential archive a second time, which is
--      exactly the mistake 0188 was written to avoid.
--
--   2. COVERAGE. An administrator resetting somebody's second factor, linking an
--      account to an identity provider, or making MFA compulsory for one person
--      are all access-control acts and must appear in the history. They are
--      added to the UPDATE trigger's WHEN clause. Deliberately NOT added:
--      mfa_last_step, mfa_failed_count, mfa_locked_until and the sso_last_login
--      timestamp, which change on ordinary sign-ins and would bury the rows that
--      matter (the same reasoning 0188 applied to last_login_at).
DROP TRIGGER IF EXISTS trg_audit_app_user_ins_del ON platform.app_user;
CREATE TRIGGER trg_audit_app_user_ins_del
  AFTER INSERT OR DELETE ON platform.app_user
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'password_hash,mfa_secret,mfa_pending_secret');

DROP TRIGGER IF EXISTS trg_audit_app_user_upd ON platform.app_user;
CREATE TRIGGER trg_audit_app_user_upd
  AFTER UPDATE ON platform.app_user
  FOR EACH ROW WHEN (
       OLD.role_id              IS DISTINCT FROM NEW.role_id
    OR OLD.is_active            IS DISTINCT FROM NEW.is_active
    OR OLD.is_service_account   IS DISTINCT FROM NEW.is_service_account
    OR OLD.username             IS DISTINCT FROM NEW.username
    OR OLD.email                IS DISTINCT FROM NEW.email
    OR OLD.display_name         IS DISTINCT FROM NEW.display_name
    OR OLD.password_hash        IS DISTINCT FROM NEW.password_hash
    OR OLD.external_idp         IS DISTINCT FROM NEW.external_idp
    OR OLD.external_subject     IS DISTINCT FROM NEW.external_subject
    OR OLD.mfa_enabled          IS DISTINCT FROM NEW.mfa_enabled
    OR OLD.mfa_required         IS DISTINCT FROM NEW.mfa_required
    OR OLD.local_login_always_allowed IS DISTINCT FROM NEW.local_login_always_allowed
    OR OLD.must_change_password IS DISTINCT FROM NEW.must_change_password)
  EXECUTE FUNCTION audit.log_change_ex('id', 'password_hash,mfa_secret,mfa_pending_secret');

-- The provider configuration decides who may sign in at all, so changes to it
-- are audited in full. client_secret is redacted for the same reason
-- password_hash is.
DROP TRIGGER IF EXISTS trg_audit_sso_config ON platform.sso_config;
CREATE TRIGGER trg_audit_sso_config
  AFTER INSERT OR UPDATE OR DELETE ON platform.sso_config
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'client_secret');

DROP TRIGGER IF EXISTS trg_audit_auth_policy ON platform.auth_policy;
CREATE TRIGGER trg_audit_auth_policy
  AFTER INSERT OR UPDATE OR DELETE ON platform.auth_policy
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

-- ---- 9. Timestamp triggers (mirror the rest of the schema) ------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sso_config','auth_policy'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON platform.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON platform.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
