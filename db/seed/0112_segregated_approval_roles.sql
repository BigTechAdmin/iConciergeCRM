-- =============================================================================
-- 0112_segregated_approval_roles.sql
--
-- FIVE PERMISSIONS THE API ENFORCES THAT NO SHIPPED ROLE HELD.
--
-- On a fresh install, `node run.js migrate && node run.js seed` produces twelve
-- roles. Asked which of them can hold each of these five permissions, the answer
-- was the same every time:
--
--     notifications.send    administrator
--     notifications.admin   administrator
--     payroll.approve       administrator
--     salary.submit         administrator
--     stp.lodge             administrator
--
-- and `administrator` is the role that holds '*'. So out of the box the ONLY
-- person who could do any of these things was the one person who can do
-- everything. That is not a locked-down default, it is the absence of a default,
-- and for three of them it inverts the control they exist to provide:
--
--   • A SEGREGATION OF DUTY THAT ONLY THE SUPERUSER CAN EXERCISE IS NOT ONE.
--     payroll.controller.ts says approving a pay run "commits real payments, a
--     segregation-of-duties action gated by its own permission, so merely being
--     able to edit HR records (people.edit) is NOT enough to authorise a
--     payroll", and salary.controller.ts says the same of submitting a salary
--     round. The only account that could do either was the System Administrator,
--     who also holds people.edit, so the council's choices were "nobody can run
--     a pay fortnight" or "the one account that prepares it also approves it".
--     Both are worse than having no permission at all, because the product reads
--     as though the control is there.
--
--   • A NOTIFICATIONS OFFICER WHO CANNOT SEND. Migration 0183 granted
--     notifications.view + notifications.edit to `records_officer` and wrote, in
--     as many words, "Customer-service staff can compose and read; only a
--     communications role sends and administers." That communications role was
--     never created. So the officer who composes the resident broadcast reaches
--     the Send button, presses it, and gets a 403, the one step of the job the
--     notice exists for.
--
-- ---- WHY A SEED, AND WHY A NEW ONE -----------------------------------------
-- `db/run.js` applies every migration BEFORE any seed, and the roles these
-- grants have to reach are created by seeds (0086, 0091, 0097) and by migration
-- 0055. A grant written into a migration would match zero rows on a fresh
-- install, which is the exact mistake db/seed/0110 exists to correct.
--
-- And a NEW file rather than an edit to 0086/0091/0097: a seed that has already
-- run is never re-run, tracked by filename, so a correction written into an old
-- file would reach a fresh install and skip every council that installed before
-- today. A new file runs everywhere it has not run yet, which is the population
-- that needs it.
--
-- Every statement is a UNION over the existing array, so re-seeding changes
-- nothing, and none of them can REMOVE a permission an administrator granted by
-- hand. The role insert is ON CONFLICT (code) DO NOTHING for the same reason.
--
-- ---- WHO GETS WHAT, AND WHY THAT PERSON ------------------------------------
-- The rule throughout is that the approver must not be the preparer, decided by
-- what each role already holds rather than by what sounds senior:
--
--   payroll.approve  → general_manager. The role exists to authorise (0091), and
--   salary.submit      it holds people.view and deliberately NOT people.edit, so
--                      the officer who builds the pay run and the person who
--                      approves it cannot be the same account. Granting these to
--                      records_officer, the role that holds people.edit, would
--                      have handed one role both halves and dissolved the very
--                      control payroll.controller.ts describes.
--
--   stp.lodge        → finance_officer. What this permission now allows is
--                      RECORDING that the council lodged with the ATO, and
--                      preparing the year-end finalisation (see the note on
--                      stp.controller.ts, LGERP does not lodge). That is
--                      statutory reporting, which is finance's work, and
--                      finance_officer holds people.view but not people.edit, so
--                      the person who PREPARES the STP event (people.edit) is
--                      still a different person from the one who records that it
--                      was lodged.
--
--   notifications.send  → a new `communications_officer` role, which is the role
--   notifications.admin   migration 0183 described and never created. It is a new
--                         role rather than a grant onto records_officer because
--                         0183's whole point is that composing and BROADCASTING
--                         are different acts that many councils will want in
--                         different hands; folding them back into one role would
--                         undo that on every install. The role carries the
--                         module outright plus customers.view, because an
--                         audience preview names who a notice would reach.
-- =============================================================================

-- ---- Payroll and salary: the authoriser is not the preparer -----------------
UPDATE platform.app_role
   SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['payroll.approve','salary.submit']))
 WHERE code = 'general_manager'
   AND NOT (permissions @> ARRAY['payroll.approve','salary.submit'])
   AND NOT ('*' = ANY(permissions));

-- ---- Recording an ATO lodgement and the year-end finalisation ---------------
UPDATE platform.app_role
   SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['stp.lodge']))
 WHERE code = 'finance_officer'
   AND NOT (permissions @> ARRAY['stp.lodge'])
   AND NOT ('*' = ANY(permissions));

-- ---- The communications role migration 0183 assumed would exist -------------
INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES
  ('communications_officer', 'Communications Officer',
   'Sends notifications to residents and maintains the notification categories and topics. Separate from the officers who COMPOSE a notice: writing one and broadcasting it to every resident in the council are different acts, and there is no un-send.',
   ARRAY['notifications.view','notifications.edit','notifications.send','notifications.admin',
         'customers.view'], true)
ON CONFLICT (code) DO NOTHING;

-- An install that already has a role by that code (a council that made one by
-- hand before this seed reached them) gets the two permissions added to it
-- rather than a second role appearing beside it.
UPDATE platform.app_role
   SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['notifications.send','notifications.admin']))
 WHERE code = 'communications_officer'
   AND NOT (permissions @> ARRAY['notifications.send','notifications.admin'])
   AND NOT ('*' = ANY(permissions));
