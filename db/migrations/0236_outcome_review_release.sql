-- =============================================================================
-- 0236_outcome_review_release.sql
--
-- A RELEASE A PERSON MADE HAS TO SURVIVE THE OUTCOME BEING APPLIED AGAIN.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS WRONG
-- -----------------------------------------------------------------------------
-- Safety rule 1 (0232) holds a record back when the outcome class would make it
-- destroyable immediately: the class is applied, the date its period runs from
-- is withheld, `awaiting_outcome_review` is set, and the shared candidate query
-- reports it as `outcome_review` rather than `due`. A records officer then looks
-- at the file and RELEASES it — which records the date and is the deliberate
-- human act the whole hold exists to require.
--
-- `OutcomeSentencingService.applySafetyRuleOne` did not know that had happened.
-- It re-decided the hold from the due date alone, so ANY later run of the same
-- outcome — a rule re-run, a question answered, an operator pressing "apply" a
-- second time, the outcome recorded again after a correction elsewhere on the
-- file — put the record straight back into the review queue. The class had not
-- changed. The dates had not changed. Nothing new had been learned. The only
-- thing that had happened was that a person's decision was thrown away.
--
-- It fails SAFE — a re-held record is not destroyed — and that is exactly why it
-- would have gone unnoticed for years. What it destroys is the queue: every
-- release is provisional, the same files come back, and a queue that refills
-- itself is a queue that stops being read. A review queue nobody reads is worse
-- than no queue, because the records that genuinely need a decision are in it.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS ADDS
-- -----------------------------------------------------------------------------
-- The release becomes a FACT ON THE ROW rather than the absence of a flag.
-- `applySafetyRuleOne` then holds only what has never been released, and the
-- move in `apply()` clears the marker when — and only when — the record is moved
-- to a DIFFERENT class, because a release is a decision about the dates of the
-- class the record was on. A new class is a new question and has to be asked.
--
-- WHY THE COLUMN AND NOT A LOOKUP IN THE AUDIT TRAIL. The release is already
-- audited, and reading it back out of the audit trail to decide a destruction
-- would make an audit record load-bearing: purge or archive the trail and every
-- released file silently re-enters the queue. The decision lives beside the
-- sentence it is a decision about.
--
-- Additive and idempotent. Migrations are forward-only and councils upgrade in
-- place, so nothing here rewrites 0232.
-- =============================================================================

ALTER TABLE disposal.record_sentence
  /**
   * WHEN A PERSON RELEASED THIS RECORD FROM AN OUTCOME REVIEW HOLD.
   *
   * NULL means "never released", which is the state every existing row is in and
   * the state safety rule 1 is allowed to hold. Set once by
   * `OutcomeSentencingService.release`, and cleared only when the record is moved
   * to a different class — see the header.
   */
  ADD COLUMN IF NOT EXISTS outcome_review_released_at timestamptz,
  /** Who. A release is somebody agreeing that a file may become destroyable, so
   *  the name belongs beside the date rather than only in the audit trail. */
  ADD COLUMN IF NOT EXISTS outcome_review_released_by uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;

/* HELD AND RELEASED ARE MUTUALLY EXCLUSIVE, ENFORCED RATHER THAN INTENDED.
 *
 * A row that is both would be reported as held by the review queue and as
 * released by the safety rule, and the two screens would disagree about the same
 * file. Every writer already maintains this — release sets the marker and clears
 * the flag in one statement, the move clears both together, and the hold only
 * ever touches rows whose marker is NULL — so the constraint costs nothing and
 * names the invariant for whoever writes the next one. */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sentence_review_release_chk') THEN
    ALTER TABLE disposal.record_sentence
      ADD CONSTRAINT sentence_review_release_chk
      CHECK (NOT (awaiting_outcome_review AND outcome_review_released_at IS NOT NULL));
  END IF;
END $$;

/* WHAT WAS RELEASED, AND BY WHOM — the question an auditor asks after a
 * destruction, and the one a records manager asks when a file they released
 * turns up on a due list. Partial, because the released rows are the small
 * minority of a register of hundreds of thousands of sentences and an index over
 * all of them would be paid for on every capture. */
CREATE INDEX IF NOT EXISTS idx_sentence_outcome_released
    ON disposal.record_sentence (outcome_review_released_at)
 WHERE outcome_review_released_at IS NOT NULL;

COMMENT ON COLUMN disposal.record_sentence.outcome_review_released_at IS
  'When a person released this record from a safety-rule-1 hold. Safety rule 1 never re-holds a released record, so re-running the outcome cannot throw the decision away and refill the review queue. Cleared only when the record moves to a DIFFERENT class, because a release is a decision about the dates of the class it was on.';
COMMENT ON COLUMN disposal.record_sentence.outcome_review_released_by IS
  'Who released the record from an outcome review hold. Beside the sentence, not only in the audit trail — a decision that lets a file become destroyable is part of the disposal record.';
