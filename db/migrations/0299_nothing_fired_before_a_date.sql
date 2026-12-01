-- =============================================================================
-- 0299 — nothing in this product ever fired BEFORE a date.
--
-- ---- WHAT WAS MISSING -------------------------------------------------------
-- This product computes "due" and "overdue" in nineteen places and acts on
-- almost none of them. A development application has a statutory clock; a
-- service request has a due date and a 48-hour "nearly due" filter; a permit has
-- an expiry date and a count of permits expiring within thirty days; an asset
-- work order, a WHS action, a governance action and a process review all have a
-- due date and an overdue flag. Every one of those is DISPLAYED. Not one of them
-- sends anything, to anybody, ever.
--
-- Three consequences, each found by reading the code rather than guessed at:
--
--   1. A RATEPAYER IS TOLD NOTHING UNTIL THEY ARE LATE. An instalment due date
--      exists, the interest run reads it, and the first contact the ratepayer has
--      about it is a notice that interest has been charged.
--   2. `PermitsService.expireOverdue` DESCRIBES ITSELF AS A SCHEDULED SWEEP AND
--      IS NOT ONE. Its own comment says "this is an unattended overnight sweep,
--      so it is also the one place where a notification failure has nobody
--      watching", and its only caller is a button on a screen. So a permit past
--      its expiry date keeps `status='active'` until an officer presses it, while
--      the register's own `isExpired` flag reads correctly off the date — the
--      screen shows a permit as expired while the record says it is current.
--   3. NOTHING EVER EXPIRES A CONTRACT. `procurement_contract.end_date` is
--      selected for display and never compared to anything. No code anywhere
--      moves a contract's status to 'expired', so the contracts register — which
--      is a public document under GIPA s.27E — lists contracts as active years
--      after they ended.
--
-- One pattern in this product does the thing properly, and this migration is
-- built in its shape: `property.community_reminder` (0145, 0194) carries a due
-- date, a LEAD TIME in days, an `auto_send` flag that defaults to FALSE so an
-- upgrade does not start emailing, and a `last_run_at` that makes it fire once.
--
-- ---- WHAT THIS ADDS --------------------------------------------------------
-- Two tables and no new mechanism. The sweep is a hook on the maintenance tick
-- that already exists (MaintenanceService.onCouncilTick), which is how the
-- watchdog, the public-holiday recompute, the EDRMS drop and the community
-- reminders all run.
--
--   property.due_watch     one row per THING THAT FALLS DUE, holding the
--                          council's decision: whether to watch it, how many
--                          days ahead, and where a staff-facing one is sent.
--   property.due_reminder  one row per NOTICE ACTUALLY SENT. This is the table
--                          this product did not have: there is no sent_notice,
--                          reminder_log, notified_at or last_reminder column
--                          anywhere in it, so "have we already told them?" had
--                          no answer and a reminder written without this table
--                          would have been sent again every sixty seconds.
--
-- ---- WHY EVERY WATCH IS OFF ON INSTALL -------------------------------------
-- `is_enabled` defaults to false and the seeded rows ship disabled, exactly as
-- `community_reminder.auto_send` does and for the same reason stated there: an
-- upgrade must not start sending mail to residents because somebody installed a
-- release. A council turns each one on in Administration → Reminders, which is
-- also where the lead time is theirs to set — fourteen days before a permit
-- expires is a guess, and a council that posts letters needs twenty-eight.
--
-- The two STATUS sweeps (a permit that has expired, a contract that has ended)
-- are different and are deliberately ON: they do not send anything to anybody.
-- They make the record agree with the date it already carries, which is a
-- correction and not a message, and the register being wrong is the defect.
-- =============================================================================

/* ---------------------------------------------------------------------------
 * 1. WHAT THE COUNCIL WATCHES.
 *
 * `watch_key` is free text and is NOT a foreign key to anything, on the same
 * reasoning as `disposal.type_sentence.entity_code` (0219): a watch added next
 * year is registered in code and wants no migration. A key that no longer exists
 * in code is listed as unknown on the screen rather than deleted, because
 * deleting it would throw away a council's lead time.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.due_watch (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watch_key      text NOT NULL,
  is_enabled     boolean NOT NULL DEFAULT false,
  lead_days      int NOT NULL DEFAULT 14,
  -- A second, closer reminder. NULL is "one reminder only", which is what most
  -- councils want and all of them should start with.
  second_lead_days int,
  -- Where a STAFF-facing watch is sent. A resident-facing one ignores it: the
  -- resident is told through the one fan-out that consults their preferences and
  -- puts a copy in their app (NotificationsService.notifyCustomer).
  notify_email   text,
  notes          text,
  updated_by     uuid REFERENCES platform.app_user(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT due_watch_lead_chk CHECK (lead_days >= 0 AND lead_days <= 365),
  CONSTRAINT due_watch_second_chk CHECK (second_lead_days IS NULL
    OR (second_lead_days >= 0 AND second_lead_days < lead_days))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_due_watch_key ON property.due_watch (watch_key);

COMMENT ON TABLE property.due_watch IS
  'One row per thing that falls due, holding the council''s decision about it: whether to watch '
  'it, how many days ahead, and where a staff-facing reminder goes. Every row ships DISABLED so '
  'that installing a release never starts sending mail — the same rule property.community_reminder '
  'follows with auto_send.';
COMMENT ON COLUMN property.due_watch.second_lead_days IS
  'A second, closer reminder, or NULL for one only. Must be fewer days than lead_days: two '
  'reminders at the same distance are one reminder sent twice.';

/* ---------------------------------------------------------------------------
 * 2. WHAT WAS ACTUALLY SENT.
 *
 * The unique index is the whole point. A maintenance tick runs every sixty
 * seconds; the thing that stops a ratepayer getting the same reminder sixty times
 * an hour is a row here, written in the same transaction as the notice, with a
 * constraint behind it rather than a flag somebody remembers to set.
 *
 * KEYED ON THE DUE DATE AS WELL AS THE RECORD, so that a permit whose expiry is
 * extended is reminded about again — the new date is a different obligation — and
 * on the lead time, so the second closer reminder is not mistaken for the first
 * one having already gone.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.due_reminder (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watch_key      text NOT NULL,
  entity_code    text NOT NULL,
  record_id      uuid NOT NULL,
  due_date       date NOT NULL,
  lead_days      int NOT NULL,
  -- Who was told. NULL on a staff-facing watch, where the recipient is an
  -- address on the watch row and not a person on the customer register.
  customer_id    uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  -- The notice this produced, so the register can be read back from either end.
  message_id     uuid,
  channel        text NOT NULL DEFAULT 'notification',
  sent_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT due_reminder_channel_chk CHECK (channel IN ('notification', 'email'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_due_reminder_once
  ON property.due_reminder (watch_key, record_id, due_date, lead_days);
CREATE INDEX IF NOT EXISTS idx_due_reminder_customer
  ON property.due_reminder (customer_id, sent_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_due_reminder_sent ON property.due_reminder (sent_at DESC);

COMMENT ON TABLE property.due_reminder IS
  'One row per reminder actually sent. The unique index on (watch_key, record_id, due_date, '
  'lead_days) is what stops a sweep that runs every sixty seconds sending the same reminder sixty '
  'times an hour: it is a constraint rather than a flag somebody remembers to set. The due date is '
  'part of the key on purpose, so extending a permit''s expiry is a new obligation and is reminded '
  'about again.';

/* ---------------------------------------------------------------------------
 * 3. TIMESTAMPS, the way every other table in this schema gets them.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['due_watch'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

/* The council's decision about what it sends residents is a change an auditor
   asks about, so it is audited. `due_reminder` is NOT: it is already a permanent
   record of one event, and an audit row per reminder would be a second copy of
   the same fact — the same reasoning 0276 gives for not auditing the sent-message
   archive. */
DROP TRIGGER IF EXISTS trg_audit_due_watch ON property.due_watch;
CREATE TRIGGER trg_audit_due_watch AFTER INSERT OR UPDATE OR DELETE ON property.due_watch
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 4. NO NEW PERMISSION, AND THAT IS A DECISION.
 *
 * The screen is held to `admin.config`, which already exists, is already in the
 * role editor as "System configuration", and is already what gates the field
 * designer, the lookup sets, the public-holiday register and the kerbside setup.
 * Deciding what the council sends residents and how many days ahead is exactly
 * that kind of decision.
 *
 * A new permission string would have been the tidier model and the worse change:
 * `platform.app_role.permissions` is a text array with no catalogue table behind
 * it, so a new string has to be added to the role editor in apps/web by hand
 * (UserAdmin.tsx), and a permission that exists in the API and not in the editor
 * is one nobody can grant. There is no row to insert here.
 *
 * ---- AND NO SEED ROWS EITHER -----------------------------------------------
 *
 * property.due_watch is filled in by the service on the maintenance tick, from
 * the registry in code (DueRemindersService.WATCHES), the same way
 * records.file_parent is kept in step with records/file-parts.ts. One list, in
 * one place, and a watch added next release appears on the screen disabled
 * without a migration.
 * ------------------------------------------------------------------------- */
