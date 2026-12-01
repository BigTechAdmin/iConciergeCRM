-- =============================================================================
-- 0280_the_timeline_carries_the_marking_too.sql
--
-- THE WORDS OF A MARKED NOTICE ARE ALSO IN THE RESIDENT'S COMMUNICATIONS
-- TIMELINE, AND THE TIMELINE HAD NO WAY TO SAY SO.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS READABLE, AND BY WHOM
-- -----------------------------------------------------------------------------
-- Migration 0278 marked the notice register: the body of a rates hardship
-- decision notice — the officer's own reason, which is the household's financial
-- circumstances in the council's words — now needs `rates.hardship_read` as well
-- as `notifications.view` before the staff register will show it.
--
-- The same sentence is written into `property.communication.body` twice more, by
-- two paths, and neither of them went anywhere near that column:
--
--   • THE SMS CHANNEL. NotificationsService.sendSms writes the text of the
--     message straight onto the customer's timeline as the body of a
--     communication row. That is the whole of what the SMS channel does in this
--     build, so the reason is there in full.
--
--   • THE EMAIL CHANNEL. CommunicationsService.logOutboundEmail writes a
--     transcript row for every active customer whose email address matches the
--     recipient. The body is the plain-text alternative part where the sender
--     supplied one, and the fan-out always supplies one:
--     `${title}\n\n${body}\n\n— ${councilName}`. So again, the reason in full.
--
-- That timeline opens on `customers.view` (the entity's module permission, see
-- ENTITY_MODULE in apps/api/src/communications/communications.controller.ts),
-- which carries no rates permission of any kind — so the disclosure closed on
-- the notice register was open on the resident's own file, to a population that
-- overlaps the first hardly at all. `customers.view` is what a council gives
-- every officer who answers the telephone.
--
-- The SENT COPY is the same words again, in `property.sent_message_part`, and it
-- is reached only through a communication row. It is dealt with WITHOUT a column:
-- see "AND THE ARCHIVE GETS NO COLUMN AT ALL" below.
--
-- -----------------------------------------------------------------------------
-- WHY A COLUMN HERE AS WELL, WHEN THE LINK ALREADY EXISTS
-- -----------------------------------------------------------------------------
-- A row written by the fan-out carries `notification_delivery_id` (0255 for SMS,
-- 0276/the email path for email), and a delivery names its message, and the
-- message carries the marking. So the obvious version of this needs no column:
-- join through the link and read `notification_message.body_permission`.
--
-- THE READ DOES EXACTLY THAT, and it is the STRONGER of the two halves — see the
-- next section. What the join alone does not reach is three kinds of row that
-- carry the same words:
--
--   1. THE SECOND PERSON IN THE HOUSEHOLD. `logOutboundEmail` writes ONE row per
--      customer whose address matches, and `uq_communication_notification_delivery`
--      is unique, so the delivery id can go on at most one of them. Two people on
--      one mailbox: the first row is linked, the second is not, and the second
--      carries the identical body. A join-only rule would withhold the wording
--      from one timeline and print it on the other — which is not a redaction,
--      it is a coin toss.
--
--   2. A ROW THAT HAS OUTLIVED ITS DELIVERY. The comment on
--      `property.communication.notification_delivery_id` says it in so many
--      words: "The timeline entry is the record of what the resident was sent and
--      outlives the delivery row's retention", which is why there is no foreign
--      key. The day notification housekeeping removes the delivery row, a
--      join-only rule stops withholding and nobody finds out.
--
--   3. A ROW WHOSE DELIVERY IS THERE AND WHOSE MESSAGE IS NOT. Same reasoning,
--      one link further along.
--
-- So the marking is written onto the row at the moment the row is written, from
-- the message the send belongs to — a value ALREADY CAPTURED at send time by
-- 0278, not a fresh look-up in the events table. That matters: this is a copy of
-- a captured fact, so it cannot be re-marked or un-marked next year by editing
-- SENSITIVE_MESSAGE_BODIES, which is the property 0278 chose the column for.
--
-- -----------------------------------------------------------------------------
-- AND THE READ TAKES THE STRONGER OF THE TWO, WHICH IS THE POINT
-- -----------------------------------------------------------------------------
-- `CommunicationsService.list` reads
--
--     COALESCE(c.body_permission, nm.body_permission)
--
-- through `notification_delivery` to `notification_message`. Both halves, never
-- one, and the reason is the thing 0278 wrote down as the honest cost of its own
-- design: SILENCE MEANT "NOT SENSITIVE", with no mechanism to catch a writer who
-- put a private sentence in a body and added no marking.
--
-- Here that gap is genuinely narrower, for the rows that came out of the fan-out:
--
--   • The COLUMN can be forgotten. A new delivery path written next year that
--     inserts a timeline row and does not pass the marking leaves NULL behind,
--     and NULL is readable.
--   • The JOIN cannot be forgotten. It costs the writer nothing and holds for
--     every row that carries a delivery id, including every row written before
--     this migration existed and every row a future path forgets to mark.
--
-- Neither is sufficient alone; together, a fan-out row is withheld if EITHER
-- says so. That is not one fact in two places drifting apart — the stored value
-- is a copy of the joined one, they are written from the same source at the same
-- moment, and the read is a disjunction, so a disagreement between them fails in
-- the direction of withholding rather than in the direction of disclosure.
--
-- WHAT IS STILL NOT CAUGHT, said plainly. A row with no delivery id and no
-- marking — an officer's hand-logged note, a portal submission, a module writing
-- its own timeline entry — is unmarked and its body is read on the entity's
-- module permission, exactly as it always was. An officer who types a household's
-- circumstances into a file note is not reachable by anything in this migration,
-- and pretending otherwise by guessing at the text would be worse than saying so.
-- The narrowing claimed here is for MACHINE-WRITTEN rows only, and that is the
-- whole of the claim.
--
-- -----------------------------------------------------------------------------
-- AND THE ARCHIVE GETS NO COLUMN AT ALL
-- -----------------------------------------------------------------------------
-- `property.sent_message` is reached by exactly one read,
-- `SentMessageService.forCommunication(communicationId)`, whose FROM clause
-- STARTS at `property.communication`. The sent copy is the content of a timeline
-- row; there is no route to it that does not go through one, and the download
-- route for its attachments is scoped through the same row for the same reason.
--
-- So the archive derives the marking from the communication it hangs off, with
-- the same COALESCE expression, and stores nothing. A third copy would be a third
-- thing to write, a third thing to backfill and a third thing to disagree with
-- the other two — and it would buy nothing, because a sent copy with no
-- communication row is unreachable and therefore has no reader to protect it
-- from. One fact in three places is how two of them drift.
--
-- -----------------------------------------------------------------------------
-- WHAT IS WITHHELD, AND WHAT IS NOT
-- -----------------------------------------------------------------------------
-- ONLY THE WORDS. Everything else on a timeline row stands exactly as it did:
-- who it went to, which channel it went out on, when it happened, who logged it,
-- whether the delivery succeeded, whether it failed and why, whether a sent copy
-- exists, and the SUBJECT — which for a notice is its title ("Hardship
-- application not approved"), the tier rates/hardship-access.ts deliberately
-- keeps on `rates.view` so a counter officer can see that an arrangement is or is
-- not in place. An officer looking at a resident's file has to be able to see
-- that the council wrote to them on the 14th, and that is not the same as reading
-- what it said.
--
-- NOT AN ACCESS CONTROL ON THE RESIDENT'S OWN COPY. No portal route reads
-- `property.communication` at all — the portal writes three kinds of row into it
-- and reads none — and no portal route reaches the sent-copy archive. The
-- resident reads the decision, in full, in their own app, through
-- `NotificationsService.inbox`, scoped to their own customer_id. They wrote the
-- circumstances and they received the decision; withholding it from them would be
-- the fix doing harm.
--
-- -----------------------------------------------------------------------------
-- THE BACKFILL, AND WHY IT IS NOT A TEXT MATCH
-- -----------------------------------------------------------------------------
-- A council upgrading has these rows already: every hardship decision ever sent
-- by SMS or email is on somebody's timeline. A column that only marked new rows
-- would leave every existing reason readable on the one screen an officer opens
-- most — the upgrade would look like a fix and not be one.
--
-- TWO PASSES, both structural, neither of them a guess at the wording:
--
--   1. THROUGH THE DELIVERY. `notification_delivery_id` → `notification_delivery`
--      → `notification_message.body_permission`, which 0278 has just backfilled.
--      A join, not a resemblance.
--
--   2. THROUGH THE SHARED SENT COPY. A row with no delivery id whose
--      `sent_message_id` is the same as a row pass 1 just marked. That is the
--      second person in the household, and `sent_message_id` is the identity of
--      one email to one address: `logOutboundEmail` passes the same id to every
--      customer row it writes for that send. Structural again.
--
-- Pass 2 runs after pass 1 and reads what pass 1 wrote, so it is ordered rather
-- than merely written in that order.
--
-- A timeline row carrying a marked notice's words that is reachable by NEITHER
-- pass cannot be identified by anything on the row, and this migration does not
-- pretend otherwise. There is no such row in any build of this product: both
-- writers of a fan-out timeline entry set one link or the other.
--
-- Forward-only and idempotent. `body_permission IS NULL` guards both UPDATEs, so
-- re-running marks nothing twice and never overwrites a marking.
-- =============================================================================

ALTER TABLE property.communication
  ADD COLUMN IF NOT EXISTS body_permission text;

COMMENT ON COLUMN property.communication.body_permission IS
  'A permission a STAFF reader must hold, as well as the permission of the module that owns this timeline, before the body of this entry is shown to them. NULL on ordinary correspondence, which is almost every row. Written when the row is written, copied from the notification_message the send belongs to (which captured it at send time, migration 0278) — never resolved from the events table at read time. The read ALSO joins through notification_delivery to that message and withholds if EITHER says so, so a future delivery path that forgets to set this column is still caught; this column is what reaches the rows the join cannot: the second customer on a shared mailbox, and a row that has outlived its delivery. The subject, the channel, the dates, the delivery outcome and the existence of a sent copy are never withheld. The resident''s own copy is unaffected: no portal route reads this table.';

/* NO INDEX, and that is measured rather than assumed.
   The column is NULL on essentially every row, so it has no selectivity worth
   indexing, and no query starts from it or filters on it: it is read back on the
   rows `idx_communication_entity` has already chosen for one customer or one
   property — a timeline, tens of rows — and on the single row a sent copy hangs
   off. An index here would be one more thing for every INSERT in a
   40,000-recipient fan-out to maintain, for a read nothing performs. */

-- ---- THE BACKFILL -----------------------------------------------------------
DO $$
DECLARE
  n1 int := 0;
  n2 int := 0;
BEGIN
  /* Guarded on the notice register existing. It always does in this product, but
     a migration that assumes another module's table is a migration that fails on
     the one install where a module was never brought across. */
  IF to_regclass('property.notification_message') IS NULL
     OR to_regclass('property.notification_delivery') IS NULL THEN
    RAISE NOTICE '0280: no notice register on this install, so no timeline entry can have come from one.';
    RETURN;
  END IF;

  -- PASS 1 — through the delivery this entry was written for.
  UPDATE property.communication c
     SET body_permission = m.body_permission
    FROM property.notification_delivery d
    JOIN property.notification_message m ON m.id = d.message_id
   WHERE d.id = c.notification_delivery_id
     AND c.body_permission IS NULL
     AND m.body_permission IS NOT NULL;
  GET DIAGNOSTICS n1 = ROW_COUNT;

  -- PASS 2 — the other people on that mailbox, through the shared sent copy.
  -- Reads what pass 1 wrote, so the order of these two statements is load-bearing.
  UPDATE property.communication c
     SET body_permission = s.body_permission
    FROM (SELECT DISTINCT ON (x.sent_message_id) x.sent_message_id, x.body_permission
            FROM property.communication x
           WHERE x.sent_message_id IS NOT NULL
             AND x.body_permission IS NOT NULL) s
   WHERE c.sent_message_id = s.sent_message_id
     AND c.body_permission IS NULL;
  GET DIAGNOSTICS n2 = ROW_COUNT;

  IF n1 > 0 OR n2 > 0 THEN
    RAISE NOTICE '0280: marked % timeline entr(ies) through their delivery, and % more sharing a sent copy with one.', n1, n2;
  END IF;
END $$;
