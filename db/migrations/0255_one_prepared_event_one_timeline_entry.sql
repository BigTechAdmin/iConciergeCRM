-- =============================================================================
-- 0255_one_prepared_event_one_timeline_entry.sql
--
-- TWO BACKSTOPS THE DATABASE HAS TO PROVIDE, BECAUSE THE CODE CANNOT.
--
-- Both of the things below are properties that only hold while exactly one
-- caller is doing the work. Both were left to the shape of a method, and a
-- method's shape is not a guarantee when two officers press the same button at
-- the same moment, or one presses it twice, or a worker is reclaimed mid-job.
--
-- -----------------------------------------------------------------------------
-- 1. AT MOST ONE PREPARED STP PAY EVENT PER PAY RUN
-- -----------------------------------------------------------------------------
-- `StpService.prepare()` is DELETE-then-INSERT:
--
--     DELETE FROM property.stp_pay_event WHERE pay_run_id=$1 AND status='prepared';
--     INSERT INTO property.stp_pay_event (...) VALUES (...);
--
-- which replaces the prior event only while one transaction is doing it. Two
-- concurrent prepares of one pay run both delete (the second waits on the
-- first's row lock, then finds nothing left to delete) and both insert. 0163
-- gave `stp_pay_event` only plain indexes, so nothing objected: the register
-- then listed one pay run twice, with two different event ids, and the officer
-- who later recorded the ATO receipt recorded it against one of them. The other
-- row stayed 'prepared' for ever, saying that pay day was never reported.
--
-- The index is PARTIAL on `status = 'prepared'` and that is the whole design:
--   * a pay run keeps its history, because an event already recorded as lodged
--     is outside the index and does not block preparing the run again;
--   * the year-end finalisation events insert with `pay_run_id` NULL, and NULLs
--     are distinct in a unique index, so a council can finalise every year.
--
-- WHAT HAPPENS TO A DATABASE THAT ALREADY HAS DUPLICATES
-- This migration REFUSES TO RUN and names the pay runs. It does not choose one
-- event and delete the others, and the reason is that it cannot tell which one
-- is the right one to keep: both were assembled from the same run, an officer
-- may have opened either from the register, and the figures in an STP pay event
-- are a statutory report. Deleting the wrong one loses the row an officer is
-- about to record an ATO receipt against, silently, during an upgrade. Nobody is
-- expected to hit this (it needs two prepares of one run in the same second on a
-- build that has no backstop yet), and if somebody does, a payroll officer who
-- can see both events on the register is the one who should say which stays.
--
-- To clear it: open the STP register, decide which prepared event for the named
-- pay run is the one to keep, delete the other from that screen (or
-- `DELETE FROM property.stp_pay_event WHERE id = '<the other id>'`; its payee
-- lines cascade), then run the update again.
--
-- -----------------------------------------------------------------------------
-- 2. ONE COMMUNICATIONS TIMELINE ENTRY PER NOTIFICATION DELIVERY
-- -----------------------------------------------------------------------------
-- The SMS simulator writes the text to the resident's communications timeline.
-- The job queue is at-least-once by contract, so a `notify.send` job that is
-- reclaimed after that INSERT and before its delivery row was updated runs the
-- INSERT again, and the resident's Customer 360 communications tab grows a
-- second identical "SMS to 0412 345 678" entry, repeatable up to max_attempts.
-- The handler is now idempotent on the status column as well (see
-- notifications.service.ts), but "the handler remembers to check" is the same
-- kind of guarantee this migration exists to replace.
--
-- So the timeline row carries the delivery it was written for, and is unique on
-- it. The column is nullable and the index is partial, because almost every
-- communication row has nothing to do with a notification delivery: a phone
-- call logged by a customer service officer, a letter, a note. Those keep NULL
-- and are unaffected, and a resident can still be sent the same words twice on
-- purpose, because that is two deliveries.
--
-- Forward-only and idempotent, like every migration here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. STP: refuse to proceed if the data this index forbids is already there.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  offending text;
BEGIN
  SELECT string_agg(DISTINCT COALESCE(r.reference, ev.pay_run_id::text), ', ' ORDER BY COALESCE(r.reference, ev.pay_run_id::text))
    INTO offending
    FROM property.stp_pay_event ev
    LEFT JOIN property.pay_run r ON r.id = ev.pay_run_id
   WHERE ev.status = 'prepared'
     AND ev.pay_run_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM property.stp_pay_event o
                  WHERE o.pay_run_id = ev.pay_run_id AND o.status = 'prepared' AND o.id <> ev.id);

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'This database already holds more than one PREPARED STP pay event for the same pay run (%). LGERP cannot choose which of them to keep, because both were assembled from that run and either may be the one an officer is about to record an ATO receipt against. Open the STP register, delete the prepared event you do not want for each pay run named, then run this update again.',
      offending;
  END IF;
END $$;

-- At most one prepared pay event per pay run. Partial on status so an event that
-- has been recorded as lodged does not block re-preparing the run, and NULL
-- pay_run_id (the finalisation declarations) is outside it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stp_event_prepared_run
  ON property.stp_pay_event (pay_run_id)
  WHERE status = 'prepared' AND pay_run_id IS NOT NULL;

COMMENT ON INDEX property.uq_stp_event_prepared_run IS
  'At most one prepared STP pay event per pay run. prepare() is DELETE+INSERT, which only replaces the prior event while one caller is doing it; this is what stops two concurrent prepares listing one pay run twice in the register.';

-- -----------------------------------------------------------------------------
-- 2. Communications: one timeline entry per notification delivery.
-- -----------------------------------------------------------------------------
ALTER TABLE property.communication
  ADD COLUMN IF NOT EXISTS notification_delivery_id uuid;

-- No foreign key on purpose. The timeline entry is the record of what the
-- resident was sent and outlives the delivery row's retention; a cascade from
-- notification housekeeping must never reach into a resident's correspondence
-- history, and a RESTRICT would block that housekeeping instead.
CREATE UNIQUE INDEX IF NOT EXISTS uq_communication_notification_delivery
  ON property.communication (notification_delivery_id)
  WHERE notification_delivery_id IS NOT NULL;

COMMENT ON COLUMN property.communication.notification_delivery_id IS
  'The notification_delivery this timeline entry was written for, where it came from one. Unique, so a retried or reclaimed notify.send job cannot give the resident the same text twice. NULL for every communication logged by a person.';
