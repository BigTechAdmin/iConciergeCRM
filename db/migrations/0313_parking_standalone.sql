-- ===========================================================================
-- 0313  PARKING BECOMES ITS OWN MODULE
-- ===========================================================================
-- Parking shipped as a set of screens inside Permits & Approvals, sharing its
-- permission module. That was the wrong trade: a council staffs a parking
-- scheme separately, and the officers who run it are not the officers who
-- assess a food premises approval.
--
-- So the routes now derive `parking.view` / `parking.edit` / `parking.delete`
-- instead of the permits equivalents. Nobody must lose access on upgrade, so
-- this migration grants the new permissions to every role that holds the old
-- ones. It is written as an append that checks first, never as a replace: a
-- council has edited these roles since install and this must not undo that.
--
-- WHY THE OLD PERMISSION IS NOT REMOVED FROM ANY ROLE. `permits.view` still
-- means something — the permit register is still there and still uses it — so
-- stripping it would take away access to a module this migration is not about.
-- A role ends up holding both, which is correct: somebody who ran parking
-- yesterday under the permits module runs parking and permits today.
-- ===========================================================================

/* READ becomes read. Every role that can see permits can see parking, which is
   exactly what was true before this migration. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'parking.view')
 WHERE 'permits.view' = ANY(permissions)
   AND NOT ('parking.view' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* WRITE becomes write. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'parking.edit')
 WHERE 'permits.edit' = ANY(permissions)
   AND NOT ('parking.edit' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* DELETE becomes delete. Narrower than the two above on purpose: deleting an
   area or a fee tier is configuration, and the routes that do it carry an
   explicit admin.config of their own, so this only matters for a role that was
   granted permits.delete deliberately. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'parking.delete')
 WHERE 'permits.delete' = ANY(permissions)
   AND NOT ('parking.delete' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* A MODULE ADMINISTRATOR of permits becomes one of parking. `permits.*` is the
   wildcard the role editor grants as "Administrator" for the module, and it
   would otherwise stop covering the parking screens it covered yesterday. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'parking.*')
 WHERE 'permits.*' = ANY(permissions)
   AND NOT ('parking.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

-- ---------------------------------------------------------------------------
-- THE MODULE SWITCH
-- ---------------------------------------------------------------------------
/* A council that is already running parking must keep running it. The switch
   maps carry only what an administrator has explicitly set, and an unset
   module is ON, so there is nothing to write for the normal case.

   The one case that DOES need writing is a council that explicitly switched
   PERMITS off: parking was off with it, and after this migration parking would
   silently come back on, because its own switch has never been set. So where
   staffApp.modules.permits is explicitly false, parking is set explicitly false
   to match. A council that wants parking without permits can switch it on, and
   the dependency in the catalogue will tell them what that needs. */
UPDATE platform.council
   SET settings = jsonb_set(
         settings,
         '{staffApp,modules,parking}',
         'false'::jsonb,
         true)
 WHERE settings #> '{staffApp,modules,permits}' = 'false'::jsonb
   AND settings #> '{staffApp,modules,parking}' IS NULL;

/* The same for the resident side. The resident parking module is new, so it is
   on by default; a council that had switched the resident permits module off
   had no parking screens in its app and must not acquire some. */
UPDATE platform.council
   SET settings = jsonb_set(
         settings,
         '{residentApp,modules,parking_permits}',
         'false'::jsonb,
         true)
 WHERE settings #> '{residentApp,modules,permits}' = 'false'::jsonb
   AND settings #> '{residentApp,modules,parking_permits}' IS NULL;
