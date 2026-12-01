-- =============================================================================
-- 0208_privacy_retention.sql
--
-- RETENTION MARKERS for the two places the last week's work left a permanent
-- copy of personal information with nothing to expire it.
--
-- Neither of these is a new store of anything. They are the columns that let a
-- background sweep say "this batch has already been de-identified" and "this
-- transcript has already been disposed of" — which is what makes the sweep
-- IDEMPOTENT and cheap. Without a marker, a retention sweep either rescans
-- every row of every load a council ever ran on every tick, or it re-writes
-- rows it has already emptied and reports work it did not do.
--
-- -----------------------------------------------------------------------------
-- 1. THE MIGRATION LEDGER (imports.import_batch.ledger_redacted_at)
--
-- imports.import_row.raw is every row of every file a council ever loaded, as
-- jsonb, for ever. On a cutover that is a complete second copy of the resident
-- register, the employee register and the staff-account file, sitting outside
-- every access control that protects the real tables.
--
-- The ledger is worth keeping — re-run, revert and per-row error review are
-- real, and they are the reason the design stores the verdict per row. But a
-- council does all three in the DAYS after a load, not the years. So after a
-- stated window the row keeps everything a re-run needs (natural_key, action,
-- status, target_table, target_id) and loses the copy of the register (raw,
-- mapped, error_message). This column records that it happened, per batch, so
-- the sweep does one pass over a batch and never touches it again.
--
-- -----------------------------------------------------------------------------
-- 2. MEETING TRANSCRIPTS (property.gov_transcript.disposed_at)
--
-- A transcript is the verbatim record of everything said in a council chamber,
-- INCLUDING the closed session — a named officer's personnel matter, a named
-- ratepayer's hardship, privileged legal advice. It is not the statutory
-- record: the MINUTES are, and they are kept permanently. The transcript is a
-- working reference for drafting and defending them, and that purpose ends when
-- the minutes are confirmed by resolution.
--
-- So the words are disposed of a stated period after confirmation, and the
-- transcript ROW survives to say that a transcript existed, where it came from,
-- who filed it, how large it was and when it was disposed of — which is the
-- record that it was held lawfully and disposed of deliberately, rather than
-- the silence of a row that was deleted.
--
-- Additive and idempotent.
-- =============================================================================

-- TWO markers, because an ERROR row and an APPLIED row do not deserve the same
-- treatment and therefore do not expire together.
--
--   An APPLIED row has done its job the moment the load is committed and
--   reconciled. What a re-run needs from it afterwards is its natural key, its
--   verdict and the record it produced — never the original text.
--
--   An ERROR row is the one verdict a human still has to read: "row 41,207 was
--   rejected" is useless without the row. Fixing 300 rejected rows out of
--   80,000 is weeks of work in a council, not days, so it keeps its text for a
--   longer window and expires on its own.
--
-- Each phase gets its own marker so the sweep is a single bounded pass per
-- batch per phase and never rescans a batch it has finished with.
ALTER TABLE imports.import_batch
    ADD COLUMN IF NOT EXISTS ledger_redacted_at       timestamptz,
    ADD COLUMN IF NOT EXISTS ledger_error_redacted_at timestamptz;

COMMENT ON COLUMN imports.import_batch.ledger_redacted_at IS
  'When the raw and mapped copies of this batch''s APPLIED / skipped / reverted rows were replaced by an erasure notice under the migration ledger retention. Set by the maintenance sweep; NULL means the batch still carries its raw text. A batch redacted here can no longer be reverted, because import_artifact.before_data went with it.';
COMMENT ON COLUMN imports.import_batch.ledger_error_redacted_at IS
  'When the raw text of this batch''s ERROR rows was redacted, on the longer of the two ledger windows. An error row is the one verdict somebody still has to read, so it outlives the applied rows and then expires on its own.';

-- The sweep asks "which finished batches are past their window and not yet
-- redacted?". Partial, so each index holds only the batches that still have
-- work to do — on a council with years of loads that is a handful of rows, not
-- all of them, and each index empties itself as the sweep catches up.
CREATE INDEX IF NOT EXISTS idx_import_batch_unredacted
    ON imports.import_batch (processed_at)
    WHERE ledger_redacted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_import_batch_unredacted_errors
    ON imports.import_batch (ledger_redacted_at)
    WHERE ledger_redacted_at IS NOT NULL AND ledger_error_redacted_at IS NULL;

ALTER TABLE property.gov_transcript
    ADD COLUMN IF NOT EXISTS disposed_at timestamptz;

COMMENT ON COLUMN property.gov_transcript.disposed_at IS
  'When the verbatim text of this transcript was destroyed under the transcript retention, counted from the confirmation of the minutes it was taken for. The row survives as the record that a transcript was held and disposed of; raw_text and every gov_transcript_segment are gone. NULL means the transcript is still held.';

CREATE INDEX IF NOT EXISTS idx_gov_transcript_undisposed
    ON property.gov_transcript (created_at)
    WHERE disposed_at IS NULL;
