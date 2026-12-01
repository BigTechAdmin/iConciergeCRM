-- =============================================================================
-- 0159 — People & Payroll permissions
-- Grant the new 'people' module permissions to the relevant system roles.
-- (The administrator role already holds '*'.) Idempotent.
-- =============================================================================

UPDATE platform.app_role
   SET permissions = array(SELECT DISTINCT unnest(permissions || ARRAY['people.view','people.edit']))
 WHERE code = 'records_officer';

UPDATE platform.app_role
   SET permissions = array(SELECT DISTINCT unnest(permissions || ARRAY['people.view']))
 WHERE code IN ('read_only', 'finance_officer');
