/* ---------------------------------------------------------------------------
 * AN OPENING BALANCE IS POSTED ONCE, AND THE DATABASE IS WHAT REMEMBERS THAT.
 *
 * A cutover load of assessments, debtors, creditors or assets posts a journal
 * that puts the opening balance into the general ledger against Accumulated
 * Surplus. The amount is computed from the batch's own artifact ledger, so it is
 * "everything this batch has ever inserted" rather than "everything this run
 * inserted".
 *
 * That made the wizard's own recovery button a way to double the council's
 * opening balances. `resumeBatch` refuses only a completed or reverted batch, so
 * a batch that finished `partially_completed` - which is what one bad row
 * produces - or `failed` could be resumed. On resume there were no pending rows
 * left to apply, so nothing was loaded a second time, but `finalize` ran again
 * and posted the whole opening journal again. Measured: three assessment rows,
 * one naming a property that does not exist, control account 1200 moves to
 * $3,000; press "Carry on from where it stopped" and it moves to $6,000 against a
 * sub-ledger of $3,000. The status also flips to `completed`, erasing the record
 * that a row had failed.
 *
 * The screen invites it. Any batch with an error shows the red banner and the
 * button labelled "Carry on from where it stopped", and resuming needs no
 * permission beyond `migration.run`.
 *
 * A guard in the service would have been a guard in one of the two places a
 * finalize can be reached from. The journal is a row in the database, so the
 * record that it has been posted belongs beside it: the column below is written
 * in the same transaction as the journal, and the poster refuses when it is
 * already set. Re-running finalize after that reports the journal it already
 * posted instead of posting another.
 * ------------------------------------------------------------------------- */

ALTER TABLE imports.import_batch
  ADD COLUMN IF NOT EXISTS opening_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL;

COMMENT ON COLUMN imports.import_batch.opening_journal_id IS
  'The opening-balance journal this batch posted, if it posted one. Written in the '
  'same transaction as the journal. A batch that already has one never posts a '
  'second, however many times it is resumed or finalized.';

/* Reverting a batch reverses its journal, and a reverted batch may legitimately
 * be loaded again, so the column is cleared by the revert rather than being
 * permanent. Nothing else clears it. */
CREATE INDEX IF NOT EXISTS idx_import_batch_opening_journal
  ON imports.import_batch (opening_journal_id) WHERE opening_journal_id IS NOT NULL;
