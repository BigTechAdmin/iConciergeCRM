-- =============================================================================
-- 0335  ROLES FROM ENTRA GROUPS, AND LEAVERS SWITCHED OFF BY SCIM
--
-- Requirements list v0.1, Release 1, M03: WF-H8 (Entra group to role mapping,
-- automatic leaver deprovisioning, privileged access logged separately).
--
-- Two ways the council's Microsoft Entra ID can decide who holds what in
-- LGERP, used together or apart:
--
--   * At sign-in. With "roles follow Entra groups" on, the groups (or app
--     roles) in the sign-in token are matched against the mapping below and
--     the person is given the mapped role, every sign-in. Someone in none of
--     the mapped groups is refused, or keeps their role, as the council chose.
--
--   * By SCIM provisioning. Entra's provisioning service creates, updates and
--     switches off LGERP accounts, and keeps group membership, through
--     /api/scim/<council>/v2. A leaver removed from the application in Entra
--     is switched off in LGERP within the provisioning cycle and every session
--     they hold ends. Nobody is deleted: the account and its history stay.
--
-- Break-glass accounts (local_login_always_allowed) and service accounts are
-- never changed by either path, so a misconfigured mapping cannot lock the
-- council out of its own system.
-- =============================================================================

ALTER TABLE platform.sso_config
  ADD COLUMN IF NOT EXISTS group_sync       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS group_claim      text    NOT NULL DEFAULT 'groups',
  ADD COLUMN IF NOT EXISTS no_group_action  text    NOT NULL DEFAULT 'refuse',
  ADD COLUMN IF NOT EXISTS scim_enabled     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS scim_token_hash  text,
  ADD COLUMN IF NOT EXISTS scim_token_hint  text,
  ADD COLUMN IF NOT EXISTS scim_token_at    timestamptz;
ALTER TABLE platform.sso_config DROP CONSTRAINT IF EXISTS sso_config_no_group_action_chk;
ALTER TABLE platform.sso_config ADD CONSTRAINT sso_config_no_group_action_chk CHECK (no_group_action IN ('refuse','keep'));

ALTER TABLE platform.app_user
  ADD COLUMN IF NOT EXISTS role_source       text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS scim_external_id  text,
  ADD COLUMN IF NOT EXISTS scim_managed      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deprovisioned_at  timestamptz;
ALTER TABLE platform.app_user DROP CONSTRAINT IF EXISTS app_user_role_source_chk;
ALTER TABLE platform.app_user ADD CONSTRAINT app_user_role_source_chk CHECK (role_source IN ('manual','groups'));

/* Which Entra group (by object id, or an app role value, or a SCIM group's
   name) gives which LGERP role. Where a person is in several, the lowest
   priority number wins, so "Finance Managers" can outrank "All Staff". */
CREATE TABLE IF NOT EXISTS platform.sso_group_role (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id    text NOT NULL,
  group_name  text,
  role_id     uuid NOT NULL REFERENCES platform.app_role(id) ON DELETE CASCADE,
  priority    integer NOT NULL DEFAULT 100,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sso_group_role_group ON platform.sso_group_role (lower(group_id));

/* Groups as SCIM provisioning sends them, and who is in each. */
CREATE TABLE IF NOT EXISTS platform.scim_group (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id   text,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_scim_group_name ON platform.scim_group (lower(display_name));
CREATE TABLE IF NOT EXISTS platform.scim_group_member (
  group_id  uuid NOT NULL REFERENCES platform.scim_group(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  added_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

-- The SCIM token is a credential; it is redacted from the audit trail like the client secret.
DROP TRIGGER IF EXISTS trg_audit_sso_config ON platform.sso_config;
CREATE TRIGGER trg_audit_sso_config
  AFTER INSERT OR UPDATE OR DELETE ON platform.sso_config
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'client_secret,scim_token_hash');
DO $$ BEGIN
  EXECUTE 'ALTER TABLE platform.sso_config ENABLE ALWAYS TRIGGER trg_audit_sso_config';
EXCEPTION WHEN OTHERS THEN NULL; END $$;

DROP TRIGGER IF EXISTS trg_audit_sso_group_role ON platform.sso_group_role;
CREATE TRIGGER trg_audit_sso_group_role AFTER INSERT OR UPDATE OR DELETE ON platform.sso_group_role
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
DROP TRIGGER IF EXISTS trg_audit_scim_group ON platform.scim_group;
CREATE TRIGGER trg_audit_scim_group AFTER INSERT OR UPDATE OR DELETE ON platform.scim_group
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
DROP TRIGGER IF EXISTS trg_audit_scim_group_member ON platform.scim_group_member;
CREATE TRIGGER trg_audit_scim_group_member AFTER INSERT OR UPDATE OR DELETE ON platform.scim_group_member
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('group_id', '');

-- The sign-in log can say how an account was switched off.
ALTER TABLE platform.login_event DROP CONSTRAINT IF EXISTS login_event_kind_chk;
ALTER TABLE platform.login_event ADD CONSTRAINT login_event_kind_chk
  CHECK (event IN (
    'login','logout','login_failed',
    'sso_login','sso_failed','sso_linked','sso_provisioned',
    'mfa_failed','mfa_recovery','mfa_enabled','mfa_disabled','mfa_reset',
    'mfa_unreadable',
    'sso_only_suspended',
    'role_from_groups',       -- the role was set from Entra groups at sign-in or by SCIM
    'scim_provisioned',       -- SCIM created or linked the account
    'scim_deprovisioned',     -- SCIM switched the account off; sessions ended
    'scim_reactivated'        -- SCIM switched it back on
  ));
