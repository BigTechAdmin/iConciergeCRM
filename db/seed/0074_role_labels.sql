-- Make the built-in administrator role read unambiguously as the full System
-- Administrator (the '*' wildcard role), so it's clearly distinct from a per-module
-- "Administrator" access level. Idempotent: only touches the seeded system role,
-- never a council's own custom roles, and leaves its '*' permission untouched.
UPDATE platform.app_role
   SET name = 'System Administrator',
       description = 'Full system administrator — complete access to every module and to all administration functions.'
 WHERE code = 'administrator' AND is_system = true;
