-- 0297_an_arrangement_that_came_from_the_data_load.sql
-- Idempotent.
--
-- =============================================================================
-- WHERE A PAYMENT SCHEDULE CAME FROM, WHEN THE ANSWER IS "THE OLD SYSTEM"
--
-- `property.payment_arrangement.source` records who set a schedule up, and it
-- has had exactly two answers since it was added: 'staff', for one an officer
-- entered, and 'resident', for one lodged through the app. Both are true and
-- between them they used to cover every arrangement that could exist.
--
-- They stopped covering it the moment the setup wizard could load a council's
-- existing direct debit mandates. Those arrangements were set up by neither:
-- they came across at cutover from whatever the council ran before, and an
-- officer looking at a fortnightly debit nobody in the office remembers
-- creating is asking precisely this question.
--
-- Recording them as 'staff' would answer it wrongly, and quietly: it would say
-- an officer in this council keyed it, which nobody did, on the one record that
-- moves a ratepayer's money.
--
-- Widening a CHECK is not free, so the value is added rather than the
-- constraint dropped: every existing row still satisfies it, nothing already
-- written changes meaning, and a value outside the three is still refused.
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'arrangement_source_chk') THEN
    ALTER TABLE property.payment_arrangement DROP CONSTRAINT arrangement_source_chk;
  END IF;
  ALTER TABLE property.payment_arrangement
    ADD CONSTRAINT arrangement_source_chk
    CHECK (source IN ('staff', 'resident', 'migration'));
END $$;
