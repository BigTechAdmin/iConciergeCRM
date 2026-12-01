-- =============================================================================
-- 0349  THE CODES A REQUISITIONING OFFICER IS OFFERED
--
-- Requirements list v0.1, Release 1, M05 WP03.10: the GL and cost centre codes
-- a purchasing or requisitioning officer may use, limited to their role or
-- budget area.
--
-- A role already carries the account code prefixes it may journal to
-- (platform.role_gl_scope, migration 0328). Purchasing now honours the same
-- account ranges, and a role can also be limited to cost centres by code
-- prefix: a parks requisitioner sees the parks cost centres and the accounts
-- parks spends on, and a requisition or order coded outside them is refused.
-- A role with no ranges is not limited, which is every role on upgrade.
-- =============================================================================
CREATE TABLE IF NOT EXISTS platform.role_cost_centre_scope (
  role_id      uuid NOT NULL REFERENCES platform.app_role(id) ON DELETE CASCADE,
  code_prefix  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   text,
  PRIMARY KEY (role_id, code_prefix),
  CONSTRAINT role_cc_scope_prefix_chk CHECK (code_prefix ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,39}$')
);
COMMENT ON TABLE platform.role_cost_centre_scope IS
  'The cost centre code prefixes a role may put on a requisition or purchase order. No rows for a role means it is not limited.';

CREATE OR REPLACE FUNCTION platform.user_cost_centre_scope(p_user uuid)
RETURNS text[] LANGUAGE sql STABLE AS $$
  WITH roles AS (
    SELECT u.role_id AS role_id FROM platform.app_user u WHERE u.id = p_user AND u.role_id IS NOT NULL
    UNION
    SELECT g.role_id FROM platform.access_grant g
     WHERE g.user_id = p_user AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on
  )
  SELECT CASE
           WHEN NOT EXISTS (SELECT 1 FROM roles) THEN NULL
           WHEN EXISTS (SELECT 1 FROM roles r WHERE NOT EXISTS (SELECT 1 FROM platform.role_cost_centre_scope s WHERE s.role_id = r.role_id)) THEN NULL
           ELSE (SELECT array_agg(DISTINCT s.code_prefix ORDER BY s.code_prefix) FROM platform.role_cost_centre_scope s JOIN roles r ON r.role_id = s.role_id)
         END
$$;
