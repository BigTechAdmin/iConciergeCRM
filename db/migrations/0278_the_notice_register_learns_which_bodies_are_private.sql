-- =============================================================================
-- 0278_the_notice_register_learns_which_bodies_are_private.sql
--
-- A NOTICE'S WORDING CAN BE MORE THAN THE NOTICE, AND THE REGISTER HAD NO WAY TO
-- SAY SO.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS READABLE, AND BY WHOM
-- -----------------------------------------------------------------------------
-- `rates.hardship_read` was created (migration-free, in code, see
-- apps/api/src/rates/hardship-access.ts and db/seed/0126) because `rates.view`
-- reached a resident's financial circumstances. Deciding an application then
-- writes the officer's own reason into the notice the resident receives, because
-- a refusal with no reason is the thing people ring the council about:
--
--     "Your application for rates hardship assistance has not been approved.
--      Reason: <the officer's own words>. Please contact the council if your
--      circumstances change…"
--
-- That sentence lands in `property.notification_message.body`, and the staff
-- notifications register reads that column on `notifications.view` alone. So the
-- disclosure that was closed on four doors in the rates module was open on a
-- fifth, to a different population entirely: `notifications.view` is what a
-- council gives a communications officer, and it carries no rates permission of
-- any kind.
--
-- -----------------------------------------------------------------------------
-- AND IT IS A PROPERTY OF THE REGISTER, NOT OF HARDSHIP
-- -----------------------------------------------------------------------------
-- Every module in this product raises notices through the one fan-out
-- (NotificationsService.notifyCustomer): a service request changing status, a
-- permit approaching expiry, an invoice falling due, a bin day moved by a public
-- holiday, a hardship application decided. Every one of those bodies is a row in
-- THIS table, read by THAT screen, on THAT permission. A filter written about
-- hardship would not be looking the day the next module writes something private
-- into a notice, so what this migration adds is a general fact the register can
-- carry rather than a special case.
--
-- -----------------------------------------------------------------------------
-- WHY A COLUMN AND NOT A LOOKUP FROM `module_code`
-- -----------------------------------------------------------------------------
-- This table has recorded a message's origin since 0183 — `module_code`,
-- `source_record_id`, `source` — and 0259 added `event_key`. So the obvious
-- version of this needs no column at all: gate the body on the permission of the
-- module named on the row.
--
-- IT DOES NOT CLOSE THE HOLE. The module here is `rates` and the module
-- permission is `rates.view`, which is exactly the permission that was measured
-- as insufficient: gating the body on it hands the reason straight back to the
-- shipped `read_only` and `records_officer` roles. Closing it properly that way
-- would mean the notifications module keeping its own map from module code to
-- "the permission that module really uses" — a second copy of every module's
-- access rule, living in a module that has no business knowing any of them. That
-- is the drift apps/api/src/records/register-record-rules.ts names by hand and
-- refuses to create again: A MODULE PERMISSION IS NOT ALWAYS THE WHOLE RULE.
--
-- So the marking is decided by the module that knows — from the event, through
-- apps/api/src/notifications/message-sensitivity.ts, which imports the permission
-- string from the one file that names it — and written onto the ROW at the moment
-- the notice is raised.
--
-- ON THE ROW, and that is the second half of the decision. A sent notice is the
-- record of what the council said and to whom. If the register resolved the
-- marking at READ time from a table of events, then editing that table next year
-- would retrospectively re-mark, or unmark, messages that have already gone out —
-- and the register would be answering a question about today's configuration
-- instead of about what was sent. It is the same rule `merge` is captured under
-- (0259): values are captured when the thing happened, not looked up again.
--
-- -----------------------------------------------------------------------------
-- WHAT THE COLUMN MEANS, EXACTLY
-- -----------------------------------------------------------------------------
--   NULL      ordinary council business. Every row written before this migration,
--             and almost every row written after it. The behaviour is unchanged:
--             `notifications.view` reads the body.
--   a string  a permission a reader must hold as well as `notifications.view`
--             before the register will show them the BODY of this notice.
--
-- THE TITLE IS NEVER WITHHELD, deliberately. "Hardship application not approved"
-- is the FACT of an application and its outcome, which is precisely the tier
-- rates/hardship-access.ts keeps on `rates.view` so a counter officer can see
-- that an arrangement is or is not in place. It is the REASON that is the
-- household's circumstances, and the reason is the body.
--
-- NOR IS ANYTHING ABOUT THE SEND. Who it went to, on which channels, when, and
-- whether it was read are facts about the delivery and not about the wording; an
-- officer chasing "did she get it?" is answered exactly as before.
--
-- NOT AN ACCESS CONTROL ON THE RESIDENT'S OWN COPY. The resident is the one
-- person entitled to that sentence and reads it in their own app, through
-- `NotificationsService.inbox`, scoped to their own customer_id. This column is
-- read by the STAFF register only. That is also why the reason was not simply
-- taken out of the body: removing it would degrade the notice for the only person
-- who should have it, in order to hide it from somebody else, and would leave the
-- council sending "a decision has been made, sign in to read it", which is what a
-- council writes when it does not want to put something in writing.
--
-- -----------------------------------------------------------------------------
-- THE BACKFILL, AND WHY IT IS NOT A TEXT MATCH
-- -----------------------------------------------------------------------------
-- A council upgrading has hardship decision notices already in this table, and a
-- column that only marks new ones would leave every existing reason readable —
-- the upgrade would look like a fix and not be one. So the rows are marked here.
--
-- TWO PREDICATES, both structural, neither of them a guess at the wording:
--
--   • `event_key = 'rates.hardship_decided'` — the catalogue key the fan-out has
--     written since 0259, and the exact key the new table is designed on.
--   • `module_code = 'rates' AND source_record_id IN (SELECT id FROM
--     property.hardship_application)` — for a notice raised BEFORE 0259 existed,
--     which therefore has no event key at all. `source_record_id` is the hardship
--     application's own id (RatesService.decideHardship passes it), so this is a
--     join and not a resemblance. Matching on the title text was the alternative
--     and was rejected: a council that has reworded its notices would be missed,
--     silently, and there would be nothing to see.
--
-- A notice about a hardship application that is neither of those cannot be
-- identified by anything on the row, and this migration does not pretend
-- otherwise. There is no such notice in any build of this product.
--
-- Forward-only and idempotent, like every migration here. `body_permission IS
-- NULL` in the UPDATE's guard means re-running marks nothing twice and never
-- overwrites a marking.
-- =============================================================================

ALTER TABLE property.notification_message
  ADD COLUMN IF NOT EXISTS body_permission text;

COMMENT ON COLUMN property.notification_message.body_permission IS
  'A permission a STAFF reader must hold, as well as notifications.view, before the register will show them the BODY of this notice. NULL on ordinary council business, which is almost every row. Written at the moment the notice is raised, from the event, by apps/api/src/notifications/message-sensitivity.ts — never resolved at read time, because a sent notice is a record of what the council said and a table edited later must not re-mark it. The title, and everything about the delivery, are never withheld. The resident''s own copy is unaffected.';

/* NO INDEX, and that is measured rather than assumed.
   The column is NULL on essentially every row, so it has no selectivity worth
   indexing and no query starts from it. It is read back on rows the register has
   already chosen by status, category and date (a 300-row page) and it appears in
   the `q` predicate only as `body_permission IS NULL OR body_permission = ANY($n)`
   — a disjunct on rows the ILIKE has already reached. An index here would be one
   more thing for every INSERT in a 40,000-recipient fan-out to maintain, for a
   read nothing performs. */

-- ---- THE BACKFILL -----------------------------------------------------------
DO $$
DECLARE
  n int;
BEGIN
  /* Guarded on the hardship register existing. It always does in this product,
     but a migration that assumes another module's table is a migration that
     fails on the one install where a module was never brought across. */
  IF to_regclass('property.hardship_application') IS NULL THEN
    UPDATE property.notification_message
       SET body_permission = 'rates.hardship_read'
     WHERE body_permission IS NULL
       AND event_key = 'rates.hardship_decided';
  ELSE
    UPDATE property.notification_message
       SET body_permission = 'rates.hardship_read'
     WHERE body_permission IS NULL
       AND (event_key = 'rates.hardship_decided'
            OR (module_code = 'rates'
                AND source_record_id IS NOT NULL
                AND source_record_id IN (SELECT h.id FROM property.hardship_application h)));
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    RAISE NOTICE '0278: marked % hardship decision notice(s) as carrying the applicant''s circumstances.', n;
  END IF;
END $$;
