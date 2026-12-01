-- =============================================================================
-- 0240_edrms_auto_pass.sql
--
-- THE ADAPTER THAT NOTHING RAN.
--
-- 0238 argues its fences on the grounds that the writer "runs unattended on a
-- schedule". drop-destination.ts says it. edrms-drop.service.ts says it. The
-- screen says it, in bold, as the reason a path cannot be typed into a browser.
-- None of it was true: the only callers of the writer and the return reader were
-- POST /api/edrms/drop/run and POST /api/edrms/drop/returns — two buttons.
--
-- That is not a small omission, because the ENTIRE value of this adapter over
-- 0213's hand-run export is that a document captured on Tuesday is a record in
-- the council's EDRMS on Tuesday. A writer somebody has to remember to press is
-- the hand-run export with extra steps, and its failure mode is the one rule 4
-- and property.gov_records_capture's header both describe in as many words: a
-- council discovering at audit that eighteen months of documents were never
-- captured.
--
-- So the passes now run themselves, on the maintenance tick this product already
-- has (apps/api/src/jobs/maintenance.service.ts — one timer, deliberately, and
-- its header says why there is not a second one). This migration is the one
-- thing that could not live in code: the council's own say in whether that
-- happens.
--
-- -----------------------------------------------------------------------------
-- WHY A COUNCIL WOULD TURN IT OFF, AND WHY IT IS ON BY DEFAULT
-- -----------------------------------------------------------------------------
-- Some records teams will want to watch the first few passes go into their
-- ingestion before letting a schedule loose on twenty years of documents, and
-- some run their EDRMS ingestion on a window — overnight, or after a nightly
-- index rebuild — and want to choose the moment themselves. Both are legitimate,
-- and neither is served by an adapter whose only two settings are "off" and
-- "off, but a person presses a button".
--
-- DEFAULT TRUE, and that is a decision rather than a convenience: a council that
-- switched the adapter on meant for documents to go. A column defaulting to
-- false would have switched off the automatic half for every council that had
-- already enabled the adapter, at the exact moment this migration was applied,
-- with nothing on any screen to say that anything had changed — which is the
-- silent stall this module exists to prevent, introduced by the migration meant
-- to end it.
--
-- It is NOT paired with `enabled` by a CHECK. The two answer different questions
-- and an adapter that is off does not reach the scheduler at all, so a row with
-- enabled = false and auto_run = true is not a contradiction: it is a council
-- that will resume automatic passes when they turn the adapter back on, which is
-- what they will expect.
--
-- Additive and idempotent. One column.
-- =============================================================================

ALTER TABLE platform.edrms_drop_config
  ADD COLUMN IF NOT EXISTS auto_run boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN platform.edrms_drop_config.auto_run IS
  'Do the writer pass and the return read run by themselves on the maintenance tick, or does a records officer press the button? Default true, because a council that switched the adapter on meant for documents to go. Meaningless while `enabled` is false — the scheduler stops at `enabled` and never reads this.';
