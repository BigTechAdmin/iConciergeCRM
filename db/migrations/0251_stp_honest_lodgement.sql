-- =============================================================================
-- 0251_stp_honest_lodgement.sql
--
-- LGERP STOPS RECORDING THAT IT LODGED WITH THE ATO, BECAUSE IT NEVER DID.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS WRONG
-- -----------------------------------------------------------------------------
-- `StpService.lodge()` was, in full:
--
--     UPDATE property.stp_pay_event
--        SET status='lodged', submission_id=gen_random_uuid(), lodged_at=now()
--
-- Nothing was transmitted. There is no SBR channel in this product, no Sending
-- Service Provider credential, and on a council PC with no internet there is
-- nothing for one to reach. The row said 'lodged', the screen showed a green
-- "Lodged" chip and a submission id, and the test suite passed.
--
-- Single Touch Payroll is not a nicety. An employer must report to the ATO on or
-- before each payday, and a council that believes it has met that obligation and
-- has not is in breach. Worse than the breach is the record: `submission_id` was
-- a UUID this product invented, sitting in the column where a real ATO receipt
-- reference belongs. That is a false record of compliance, and it would survive
-- an audit right up to the moment somebody asks the ATO what they received.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS DOES
-- -----------------------------------------------------------------------------
-- 1. The fabricated identifier is removed from the register. The old value is
--    not silently dropped: it is written into `status_detail` in a sentence that
--    names it as a LGERP placeholder, so an auditor reading the row sees both
--    the correction and what was there before. No column presents it as a
--    submission reference any more, which is the whole point.
--
-- 2. Two columns hold what is actually true about a lodgement, and both can only
--    be filled in by a person who did the thing:
--       ato_receipt_reference  -- what the ATO gave the council back
--       lodgement_channel      -- who they lodged through (agent, SSP, portal)
--
-- 3. The status vocabulary says what happened rather than what we wish had:
--       'prepared'              LGERP assembled the pay event. Nothing was sent.
--       'recorded_lodged'       A named officer lodged it through their own
--                               channel and recorded the ATO's receipt here.
--       'lodgement_unverified'  Written ONLY by this migration, for rows an
--                               earlier build marked 'lodged'. Nothing in the
--                               code can produce it.
--       'finalised'             Retained so old rows still satisfy the check.
--
--    'lodgement_unverified' exists because converting those rows straight to
--    'recorded_lodged' would repeat the original lie in new words. The truth
--    about them is that nobody knows: LGERP marked them lodged, LGERP cannot
--    lodge, and whether the council separately reported that pay day is a
--    question only the council's registered channel can answer. The row says so,
--    and says what to go and check.
--
-- -----------------------------------------------------------------------------
-- RE-RUNNABLE, AND SAFE IF IT STOPS PART WAY THROUGH
-- -----------------------------------------------------------------------------
-- The correction below reads `submission_id` and then drops it, so the first
-- version of this file claimed to be idempotent and was not: a second pass died
-- on "column submission_id does not exist". Applied through `db/run.js` that is
-- harmless, because each migration runs once inside a transaction, is recorded in
-- schema_migrations, and rolls back if it fails. Applied by hand with `psql -f`,
-- which is what an operator rehearsing an upgrade against a restored copy does,
-- it failed AFTER the status check had been widened back out to allow 'lodged'
-- again, and left the database half migrated. The wide vocabulary is the exact
-- state this migration exists to abolish, so failing into it was the worst
-- available outcome.
--
-- Two changes fix that, and both are needed:
--
--   * the correction is guarded on `submission_id` still existing, so a second
--     pass skips it and the file really is re-runnable;
--
--   * the whole widen, correct, narrow sequence sits inside ONE DO block, so it
--     is a single statement and therefore a single transaction even under
--     `psql -f` with no explicit BEGIN. There is no instant at which a failure
--     can leave 'lodged' legal again, or leave the receipt pairing unenforced.
--     It all happens or none of it does.
--
-- The check constraints are added NOT VALID and VALIDATEd as a separate step,
-- the shape 0243, 0247, 0248 and 0249 all use: the difference between a scan
-- under ACCESS EXCLUSIVE (the whole table locked against readers while it runs)
-- and a scan under SHARE UPDATE EXCLUSIVE (staff keep working). The new
-- vocabulary is a strict superset of the old one, so validation cannot fail.
-- Being honest about the limit of that: inside the DO block, and inside the
-- transaction run.js wraps every migration in, the ACCESS EXCLUSIVE lock is held
-- until commit either way, so the shape buys nothing here. It is kept because
-- stp_pay_event holds roughly one row per pay run, the scan is immaterial and
-- always will be, and a file written the same way as its neighbours is one less
-- thing for the next reader to have to think about.
--
-- Idempotent: running it a second time is a no-op, and the status vocabulary is
-- left narrow either way.
-- =============================================================================

ALTER TABLE property.stp_pay_event ADD COLUMN IF NOT EXISTS status_detail        text;
ALTER TABLE property.stp_pay_event ADD COLUMN IF NOT EXISTS ato_receipt_reference text;
ALTER TABLE property.stp_pay_event ADD COLUMN IF NOT EXISTS lodgement_channel     text;
ALTER TABLE property.stp_pay_event ADD COLUMN IF NOT EXISTS lodged_by             uuid;

COMMENT ON COLUMN property.stp_pay_event.ato_receipt_reference IS
  'The receipt reference the ATO returned to the council. Only ever typed in by a person who lodged. LGERP must never generate a value here.';
COMMENT ON COLUMN property.stp_pay_event.lodgement_channel IS
  'How the council lodged: their registered agent, their Sending Service Provider, or ATO Online. LGERP does not transmit.';

-- -----------------------------------------------------------------------------
-- ONE STATEMENT, ONE TRANSACTION.
--
-- Everything that touches the status vocabulary is inside this DO block on
-- purpose. A DO block is a single statement, so `psql -f` gives it an implicit
-- transaction of its own even with autocommit on and ON_ERROR_STOP off, and the
-- widened form of stp_event_status_chk cannot outlive a failure.
-- -----------------------------------------------------------------------------
DO $stp_honest_lodgement$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'property'
       AND table_name   = 'stp_pay_event'
       AND column_name  = 'submission_id'
  ) THEN
    -- The column is still here, so this is the first pass and there may be rows
    -- an earlier build marked 'lodged'. On any later pass the whole branch is
    -- skipped, which is what makes the file re-runnable.

    -- The check has to be widened BEFORE the rows are corrected, or the UPDATE
    -- below fails against its own constraint. This widened form exists only for
    -- the next few statements and never survives the block.
    ALTER TABLE property.stp_pay_event DROP CONSTRAINT IF EXISTS stp_event_status_chk;
    ALTER TABLE property.stp_pay_event
      ADD CONSTRAINT stp_event_status_chk
      CHECK (status IN ('prepared', 'recorded_lodged', 'lodgement_unverified', 'finalised', 'lodged')) NOT VALID;
    ALTER TABLE property.stp_pay_event VALIDATE CONSTRAINT stp_event_status_chk;

    -- Correct the record, and keep the evidence of what was corrected.
    UPDATE property.stp_pay_event
       SET status = 'lodgement_unverified',
           status_detail = concat(
             'An earlier build of LGERP marked this pay event lodged and generated its own identifier',
             CASE WHEN submission_id IS NULL THEN '' ELSE ' (' || submission_id::text || ')' END,
             '. That identifier was produced by this product, not by the ATO, and nothing was ever transmitted. ',
             'Confirm with your registered agent or Sending Service Provider whether this pay day was reported, ',
             'then record the real ATO receipt reference against this event.')
     WHERE status = 'lodged';

    -- The fabricated ids are gone from the register now, and the column that held
    -- them goes with them: leaving an empty `submission_id` in place is an
    -- invitation for the next person to fill it in with something the ATO never
    -- issued.
    ALTER TABLE property.stp_pay_event DROP COLUMN submission_id;
  END IF;

  -- With no 'lodged' rows left, the value is removed from the vocabulary so it
  -- cannot come back. This runs after the correction so the UPDATE above had a
  -- legal target, and it runs on EVERY pass so that the narrow form is what the
  -- block always leaves behind.
  ALTER TABLE property.stp_pay_event DROP CONSTRAINT IF EXISTS stp_event_status_chk;
  ALTER TABLE property.stp_pay_event
    ADD CONSTRAINT stp_event_status_chk
    CHECK (status IN ('prepared', 'recorded_lodged', 'lodgement_unverified', 'finalised')) NOT VALID;
  ALTER TABLE property.stp_pay_event VALIDATE CONSTRAINT stp_event_status_chk;

  -- A receipt reference without a lodgement is meaningless, and a recorded
  -- lodgement without one is the state this whole migration exists to abolish.
  -- The database enforces the pair rather than trusting every future caller to.
  ALTER TABLE property.stp_pay_event DROP CONSTRAINT IF EXISTS stp_event_receipt_chk;
  ALTER TABLE property.stp_pay_event
    ADD CONSTRAINT stp_event_receipt_chk
    CHECK (
      (status = 'recorded_lodged' AND ato_receipt_reference IS NOT NULL AND length(btrim(ato_receipt_reference)) > 0)
      OR (status <> 'recorded_lodged' AND ato_receipt_reference IS NULL)
    ) NOT VALID;
  ALTER TABLE property.stp_pay_event VALIDATE CONSTRAINT stp_event_receipt_chk;
END
$stp_honest_lodgement$;
