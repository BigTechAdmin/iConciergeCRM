-- =============================================================================
-- 0241_edrms_batch_heartbeat.sql
--
-- THE PASS THAT DIED HOLDING THE DOCUMENTS.
--
-- 0240 made the writer run by itself, which is what every fence in 0238 is
-- argued on. It also, quietly, made one of 0238's own failures survivable only
-- by luck: a pass that is INTERRUPTED strands its documents permanently.
--
-- `runPass` opens a batch at 'running' and only `closeBatch` moves it off that
-- status. If the API stops while a pass is writing — a restart, a deploy, the
-- nightly reboot a council's server does at 2am — the batch stays 'running' for
-- ever. And `claimRows` will only take a pending row whose batch is NULL or
-- whose batch is no longer 'running':
--
--     AND (batch_id IS NULL
--          OR batch_id IN (SELECT id FROM platform.edrms_batch WHERE status <> 'running'))
--
-- so every row that dead pass had claimed and not yet written is invisible to
-- every later pass, for ever. `requeue` will not take them either: it accepts
-- 'failed' and 'rejected', and these rows are 'pending'. Nothing in the product
-- ever looks at them again, nothing says so, and the queue simply stops moving
-- while the screen says the adapter is on.
--
-- That is rule 4's failure — a council discovering at audit that eighteen months
-- of documents were never captured — arriving through the writer's own claim
-- mechanism. It was survivable while a person pressed a button and watched the
-- pass die in front of them. It is not survivable now the pass runs itself
-- overnight on a server that reboots.
--
-- -----------------------------------------------------------------------------
-- WHY THIS NEEDED A COLUMN AND NOT A HEURISTIC
-- -----------------------------------------------------------------------------
-- Every repair for this needs an answer to one question: is that batch still
-- alive? Guessing it is dead when it is alive is far worse than the stall, and
-- it is worth being exact about why. Releasing a row a live pass still holds
-- lets a second pass claim it and write the SAME DOCUMENT INTO THE COUNCIL'S
-- INGESTION FOLDER A SECOND TIME, under the same capture token, while the first
-- copy is possibly already being ingested. That is two records in the council's
-- EDRMS for one document — two record numbers, two retention decisions, and no
-- way to tell later which one the council is supposed to keep. `requeue` already
-- refuses to send a captured document again for exactly this reason. LGERP
-- cannot undo it from here; a delayed document, by contrast, is repaired by the
-- next pass.
--
-- `started_at` cannot answer the question, because it measures how long ago the
-- pass BEGAN, not whether anything is still happening: a pass writing a 400 MB
-- document across a council's SMB share is indistinguishable from a pass whose
-- process was killed ten minutes ago. This product has already been bitten by
-- precisely that arithmetic and fixed it precisely this way — see
-- `JobService.heartbeat`, whose comment records that `locked_at` written once at
-- claim time reaped live `migration.load` jobs mid-cutover and handed a council's
-- document corpus to a second worker. This is the same shape for the same reason,
-- and it is deliberately not a second invention.
--
-- So the pass BREATHES. `heartbeat_at` is refreshed while the pass works, and a
-- batch is only ever reaped once the breathing stops.
--
-- -----------------------------------------------------------------------------
-- THE THRESHOLD, AND WHY IT IS FIFTEEN MINUTES
-- -----------------------------------------------------------------------------
-- The writer beats every 30 seconds (EDRMS_DROP_HEARTBEAT_MS), on a timer for the
-- life of the pass rather than once per document — a beat per document could not
-- cover the write of ONE large document, which is the exact case the paragraph
-- above names.
--
-- The reaper's threshold is fifteen minutes (EDRMS_DROP_STALE_MS), which is
-- THIRTY consecutive missed beats. It is not chosen to be tight. The two errors
-- are not the same size: reaping late costs a delay that the next tick repairs
-- by itself, and reaping early costs a duplicate record in a council's records
-- system that LGERP cannot repair at all. The number is therefore set by the
-- expensive side, and fifteen minutes is an order of magnitude beyond anything a
-- live pass can plausibly go quiet for — a 400 MB document read, decrypted,
-- hashed, staged and renamed across a slow share is a couple of minutes at worst,
-- and the beat continues throughout it regardless. It is also comfortably inside
-- the promise the whole adapter is built on: a document captured on Tuesday is a
-- record in the council's EDRMS on Tuesday.
--
-- -----------------------------------------------------------------------------
-- WHAT IS RELEASED, AND WHAT IS NEVER RELEASED
-- -----------------------------------------------------------------------------
-- Only rows that are still `pending` and still point at the dead batch. A row
-- that batch actually WROTE is 'written', and `edrms_capture_written_chk`
-- guarantees such a row carries its path, its checksum and its `written_at` — its
-- document is in the outbox and the council's ingestion may already have taken
-- it. Returning that to 'pending' is the double-write above, so status is the
-- whole predicate and nothing widens it. A row the pass failed is 'failed' and
-- belongs to a person via `requeue`, which is untouched by this migration.
--
-- Additive and idempotent. Two columns and one partial index.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. THE BREATH
-- -----------------------------------------------------------------------------
ALTER TABLE platform.edrms_batch
  ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;

/* Existing rows are backfilled from what actually happened rather than from
 * now(). A batch already sitting at 'running' when this migration is applied is
 * the very stall this exists to end — it was stranded days or weeks ago — and
 * defaulting it to now() would hand it a fresh breath it never took and make the
 * reaper wait another fifteen minutes before believing what is already true.
 * Finished rows take their finish time, which is the last moment anything was
 * happening in them. */
UPDATE platform.edrms_batch
   SET heartbeat_at = COALESCE(finished_at, started_at)
 WHERE heartbeat_at IS NULL;

ALTER TABLE platform.edrms_batch
  ALTER COLUMN heartbeat_at SET DEFAULT now();
ALTER TABLE platform.edrms_batch
  ALTER COLUMN heartbeat_at SET NOT NULL;

COMMENT ON COLUMN platform.edrms_batch.heartbeat_at IS
  'When the pass holding this batch last said it was still there. Refreshed on a timer for as long as the pass runs, so a batch still at ''running'' with an old heartbeat is a pass whose process stopped — not a pass writing a large document. The reaper releases the rows of such a batch; nothing else may guess at liveness from started_at, because guessing wrong writes a document into the council''s EDRMS twice.';

-- -----------------------------------------------------------------------------
-- 2. WHO ENDED THIS BATCH
-- -----------------------------------------------------------------------------
/*
 * A batch the reaper ended is 'failed' with a sentence on it, which is what a
 * records officer reads. This column is what CODE reads, and it exists because
 * two decisions turn on "was this pass interrupted or did it refuse", and a
 * decision that turns on matching words inside a free-text sentence breaks on the
 * day somebody improves the wording:
 *
 *  (a) THE SCHEDULE MUST NOT STAND DOWN FOR AN HOUR OVER IT. `edrmsAutoResumeAt`
 *      pauses automatic passes for an hour after a refusal or a failure, because
 *      rule 5's claim mismatch refuses identically on every pass and would
 *      otherwise fill this table with copies of one sentence. An interruption is
 *      the opposite: it has already happened, it does not repeat, and the
 *      documents it stranded are now back on the queue waiting for the pass that
 *      the stand-down would prevent. Without this column, every nightly reboot
 *      would buy an hour of silence from the mechanism meant to end the stall.
 *
 *  (b) THE SCREEN HAS TO REPORT IT. "A pass was interrupted and 12 documents were
 *      returned to the queue" is the sentence; finding the batch to say it about
 *      is this column.
 */
ALTER TABLE platform.edrms_batch
  ADD COLUMN IF NOT EXISTS reaped_at timestamptz;

COMMENT ON COLUMN platform.edrms_batch.reaped_at IS
  'Set when this batch was ended by the reaper rather than by the pass that opened it — the API stopped mid-pass and the batch was found later with a stale heartbeat. The pass''s unwritten rows were returned to the queue at this moment; everything it had already written stayed written.';

-- -----------------------------------------------------------------------------
-- 3. THE REAPER'S OWN QUERY
-- -----------------------------------------------------------------------------
/* Partial, because the answer is almost always "none". This table is nearly
 * entirely finished batches and the reaper asks its question on the maintenance
 * tick, once a minute, per council, for ever: a partial index keeps that an
 * empty index scan rather than a sequential read of every pass the council has
 * ever run. */
CREATE INDEX IF NOT EXISTS idx_edrms_batch_running
    ON platform.edrms_batch (heartbeat_at) WHERE status = 'running';

/* "Which rows did that batch have?" — asked by the reaper to release them and to
 * count them for its sentence, and asked by EVERY pass already: `runPass` tallies
 * what it actually wrote with `WHERE batch_id = $1`. That tally has been a
 * sequential scan of `edrms_capture` since 0238, once per pass, on a table that
 * holds one row per document a council has ever captured. */
CREATE INDEX IF NOT EXISTS idx_edrms_capture_batch
    ON platform.edrms_capture (batch_id);
