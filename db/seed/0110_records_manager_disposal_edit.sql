-- =============================================================================
-- 0110_records_manager_disposal_edit.sql
--
-- THE RECORDS MANAGER GETS `disposal.edit` ON A FRESH INSTALL TOO.
--
-- Migration 0244 moved the two routes that record a trigger date and a review
-- decision off `admin.config` and onto `disposal.edit`, which is the module's own
-- write permission, and granted it to the shipped Records Manager role in the
-- same file:
--
--     UPDATE platform.app_role
--        SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['disposal.edit']))
--      WHERE code = 'records_manager' AND NOT (permissions @> ARRAY['disposal.edit']);
--
-- That is right for a council upgrading in place, where the role is already
-- there. It reaches NOTHING on a fresh install, because `db/run.js` applies every
-- migration before it applies any seed, and `records_manager` is created by
-- db/seed/0086_privacy_erasure_roles.sql. The UPDATE matched zero rows, and the
-- role shipped without the one permission the work needs: the officer whose job
-- it is to record that the file was closed on the 14th of August could not, the
-- routes answered 403, the button was not drawn for them at all, and the record
-- sat at awaiting_trigger for ever with nothing in the product able to move it.
--
-- THE SEED IS NEW RATHER THAN 0097 BEING EDITED, which is the same rule the
-- header of 0244 states for not editing 0097: a seed that has already run is
-- never re-run, tracked by filename, so a correction written into 0097 would
-- reach a fresh install and skip every council that installed before today. A
-- NEW file runs everywhere it has not run yet, which is exactly the population
-- that needs it. The migration keeps its grant for the databases it did reach,
-- and the two are the same idempotent statement, so whichever of them arrives
-- first the other changes nothing.
--
-- Written as a union, the way 0097 and 0244 write it: it cannot remove a
-- permission an administrator granted by hand, and re-seeding changes nothing.
-- =============================================================================

UPDATE platform.app_role
   SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['disposal.edit']))
 WHERE code = 'records_manager'
   AND NOT (permissions @> ARRAY['disposal.edit']);
