-- =============================================================================
-- 0081_lowcode_run_permission.sql
--
-- Grants the new `lowcode.run` permission to the council's existing roles.
--
-- WHY THIS EXISTS
-- The low-code RUNTIME (`/api/meta/runtime/screens`, `/api/meta/runtime/queries`)
-- used to carry no permission decorator at all — any live session reached it. A
-- published query is a SELECT over almost any business table, so that made it a
-- way around every other module permission: a role holding NOTHING was refused
-- by the customer search and served the whole customer register, with emails and
-- mobile numbers, by the query runtime.
--
-- The runtime now requires `lowcode.run` (plus, for a query, the permission of
-- the data it actually reads — see lowcode.query.ts). This seed keeps the
-- councils that already use configurable lists working: their roles get the new
-- baseline, so nothing a person could legitimately open yesterday is refused
-- today, while an account with no permissions is stopped dead.
--
-- WHY A SEED AND NOT A MIGRATION
-- Migrations run BEFORE seeds, and a seed may add roles of its own. Doing this
-- in a migration would miss any role a later seed created, which is the failure
-- this project has already had three times (seeds 0076, 0079, 0080).
--
-- WHY ONLY ROLES THAT ALREADY HOLD SOMETHING
-- A role created with an empty permission list was given nothing deliberately —
-- it is how a council parks an account or builds a role up from scratch. Handing
-- it a new permission it never asked for would be the opposite of the point of
-- this change. Administrators (`*`) already match by wildcard and are untouched.
--
-- Idempotent: the WHERE clause skips any role that already has it, so
-- re-seeding, or seeding after an administrator granted it by hand, is a no-op.
-- =============================================================================

UPDATE platform.app_role
   SET permissions = permissions || ARRAY['lowcode.run']
 WHERE cardinality(permissions) > 0
   AND NOT ('lowcode.run' = ANY(permissions))
   AND NOT ('*' = ANY(permissions))
   AND NOT ('lowcode.*' = ANY(permissions));
