-- =============================================================================
-- 0328  FINANCE ACCESS: the chart of accounts, the high-risk functions, the
--       ledger by account, receivables on its own, temporary access, and
--       journals approved by somebody other than the person who prepared them.
--
-- Requirements list v0.1, Release 1, M01: WP04.01, 02, 03, 04, 05 and 18.
--
-- 1. finance.coa      creating and amending GL accounts, cost centres and the
--                     account code format. It used to ride on finance.edit,
--                     which every accounts officer holds.
-- 2. finance.admin    year-end close and opening or closing a period, and the
--                     journal approval settings. They used to ride on
--                     finance.edit too.
-- 3. Account ranges   a role can be limited to journals on some accounts only
--                     (platform.role_gl_scope). A role with no ranges is not
--                     limited, which is every role on upgrade.
-- 4. Receivables      read and process permissions of their own. A role with
--                     no receivables permission at all follows its finance
--                     permission, which is every role on upgrade, so nobody
--                     loses the debtors screen the day this goes in.
-- 5. Temporary access an administrator can give somebody a second role for a
--                     date range, with a reason (platform.access_grant). It
--                     ends on its own.
-- 6. Journal approval a council can require manual journals to be approved by
--                     a different person before they post, routed by value
--                     through the approvals engine (kind 'journal').
-- =============================================================================

-- ---- 1 and 2. Nobody loses what they had the day this goes in ----------------
/* A role that could maintain the chart of accounts through finance.edit keeps
   that through finance.coa, so the upgrade changes nothing until a council
   decides who should have it. finance.admin is deliberately NOT carried over:
   restricting year-end close to senior finance officers is the point of it.
   Roles holding finance.* or * have both already, through the wildcard. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'finance.coa')
 WHERE ('finance.edit' = ANY(permissions) OR 'finance.delete' = ANY(permissions))
   AND NOT ('finance.coa' = ANY(permissions))
   AND NOT ('finance.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

-- ---- 3. Account ranges per role ---------------------------------------------
CREATE TABLE IF NOT EXISTS platform.role_gl_scope (
  role_id      uuid NOT NULL REFERENCES platform.app_role(id) ON DELETE CASCADE,
  code_prefix  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   text,
  PRIMARY KEY (role_id, code_prefix),
  CONSTRAINT role_gl_scope_prefix_chk CHECK (code_prefix ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,39}$')
);
COMMENT ON TABLE platform.role_gl_scope IS
  'The GL account code prefixes a role may put on a journal. No rows for a role means it is not limited.';

-- ---- 5. Temporary access ----------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.access_grant (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  role_id        uuid NOT NULL REFERENCES platform.app_role(id) ON DELETE CASCADE,
  starts_on      date NOT NULL,
  ends_on        date NOT NULL,
  reason         text NOT NULL,
  granted_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_by     text,
  revoke_reason  text,
  CONSTRAINT access_grant_dates_chk  CHECK (ends_on >= starts_on AND ends_on <= starts_on + 366),
  CONSTRAINT access_grant_reason_chk CHECK (length(btrim(reason)) >= 5)
);
CREATE INDEX IF NOT EXISTS idx_access_grant_user ON platform.access_grant (user_id) WHERE revoked_at IS NULL;
COMMENT ON TABLE platform.access_grant IS
  'A second role given to a user for a date range (acting in a role), with a reason. Active from the start of starts_on to the end of ends_on, unless revoked.';

/* EVERYTHING A USER MAY DO TODAY: their own role, and every role they have
   been lent for today. Every sign-in path reads permissions through this, so
   a grant starts and ends on its date without a job having to run.
   The dates are read in the server's time zone, which is the council's. */
CREATE OR REPLACE FUNCTION platform.user_permissions(p_user uuid, p_role_permissions text[])
RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT p ORDER BY p), '{}'::text[])
    FROM (
      SELECT unnest(COALESCE(p_role_permissions, '{}'::text[])) AS p
      UNION
      SELECT unnest(r.permissions)
        FROM platform.access_grant g
        JOIN platform.app_role r ON r.id = g.role_id
       WHERE g.user_id = p_user AND g.revoked_at IS NULL
         AND current_date BETWEEN g.starts_on AND g.ends_on
    ) x
$$;

/* The account ranges a user is held to today. NULL means not limited: the
   user's own role, or any role lent to them today, has no ranges. */
CREATE OR REPLACE FUNCTION platform.user_gl_scope(p_user uuid)
RETURNS text[] LANGUAGE sql STABLE AS $$
  WITH roles AS (
    SELECT u.role_id AS role_id FROM platform.app_user u WHERE u.id = p_user AND u.role_id IS NOT NULL
    UNION
    SELECT g.role_id FROM platform.access_grant g
     WHERE g.user_id = p_user AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on
  )
  SELECT CASE
           WHEN NOT EXISTS (SELECT 1 FROM roles) THEN NULL
           WHEN EXISTS (SELECT 1 FROM roles r WHERE NOT EXISTS (SELECT 1 FROM platform.role_gl_scope s WHERE s.role_id = r.role_id)) THEN NULL
           ELSE (SELECT array_agg(DISTINCT s.code_prefix ORDER BY s.code_prefix) FROM platform.role_gl_scope s JOIN roles r ON r.role_id = s.role_id)
         END
$$;

-- ---- 6. Journals approved by somebody else -----------------------------------
INSERT INTO property.approval_kind (code, label, is_system, route_rule, due_days, escalate_after_days)
VALUES ('journal', 'Journal', true, 'purchase_limit', 2, 2)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS approval_id     uuid REFERENCES property.approval_request(id) ON DELETE SET NULL;
ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS approval_status text;
ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS prepared_by     text;
ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS approved_by     text;
ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS approved_at     timestamptz;
ALTER TABLE property.gl_journal ADD COLUMN IF NOT EXISTS approved_via    text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gl_journal_approval_status_chk') THEN
    ALTER TABLE property.gl_journal ADD CONSTRAINT gl_journal_approval_status_chk
      CHECK (approval_status IS NULL OR approval_status IN ('pending','approved','declined','withdrawn'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_gl_journal_approval ON property.gl_journal (approval_id) WHERE approval_id IS NOT NULL;

-- ---- Audited -----------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_role_gl_scope ON platform.role_gl_scope;
CREATE TRIGGER trg_audit_role_gl_scope
  AFTER INSERT OR UPDATE OR DELETE ON platform.role_gl_scope
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('role_id,code_prefix', '');

DROP TRIGGER IF EXISTS trg_audit_access_grant ON platform.access_grant;
CREATE TRIGGER trg_audit_access_grant
  AFTER INSERT OR UPDATE OR DELETE ON platform.access_grant
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');

/* Who was lent which role, and which accounts a role may post to, are part of
   the security model, so their history cannot be switched off by a session
   that sets session_replication_role (the same rule 0207 applies to roles). */
ALTER TABLE platform.access_grant  ENABLE ALWAYS TRIGGER trg_audit_access_grant;
ALTER TABLE platform.role_gl_scope ENABLE ALWAYS TRIGGER trg_audit_role_gl_scope;
