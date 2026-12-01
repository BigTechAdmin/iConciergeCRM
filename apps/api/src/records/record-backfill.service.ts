import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { RECORD_COLUMNS } from '../storage/attachment-columns';
import { RecordMetadataService } from './record-metadata.service';

/* =============================================================================
 * DESCRIBING THE DOCUMENTS A COUNCIL ALREADY HOLDS.
 *
 * ========================== WHAT THIS IS AND IS NOT ========================
 *
 * Capture describes a document at the moment it arrives. An upgrading council
 * already holds four hundred thousand that arrived before this code existed, and
 * nobody is going to describe those by hand. So they are RECONSTRUCTED from what
 * the row actually carries: the file name becomes the title, `created_at`
 * becomes the document date, the owning register becomes the register code, and
 * the record's business number becomes the container.
 *
 * Every one of those is a GUESS, and that is why these rows are written as
 * `metadata_source='derived'` rather than as ordinary captures. A records
 * officer preparing an EDRMS migration has to be able to ask "which of these did
 * we guess?" and get an answer — otherwise a register of 400,000 documents looks
 * equally trustworthy throughout and is trusted accordingly. The count is on the
 * administration screen and on `position()`, and 0214 carries a partial index
 * on `metadata_source = 'derived'` specifically so asking is cheap.
 *
 * `created_at` as the document date is the weakest of the guesses and is worth
 * naming: on a council that has already migrated documents into LGERP it means
 * "the night of the cutover", which is true and useless. It is still better than
 * NULL — a date that is wrong by a known mechanism can be corrected in bulk; an
 * absent one cannot be distinguished from a document that never had one. Where
 * `property.attachment.document_date` exists (0213) it is preferred, and the
 * contextSql for that column already does.
 *
 * ============================== HOW IT RUNS ================================
 *
 * IDEMPOTENT, RESUMABLE AND BATCHED — all three from ONE property: a pass only
 * ever looks at rows that have no record_metadata row at all (an anti-join on
 * the primary key), and it inserts with ON CONFLICT DO NOTHING. There is no
 * cursor to store, nothing to resume from, and no state that can go stale. Kill
 * it half way and the next pass carries on from where the data is, not from
 * where a bookmark said it was. Run it twice and the second run changes nothing.
 *
 * It therefore CANNOT overwrite a captured or an edited row, because it never
 * selects one: a described document is not in the candidate set. That is
 * belt-and-braces with the DO NOTHING in RecordMetadataService.insertMany.
 *
 * On the queue rather than on a timer, and one BATCH per job rather than one
 * document per job. The measured ceiling is 2.5 jobs per second per instance, so
 * a job per document would take a day and a half to describe 400,000 of them and
 * would crowd out every notification and every email while it did. A job per
 * batch of five hundred is roughly a thousand jobs, at a rate the queue does not
 * notice, and it re-enqueues itself only while there is more to do.
 * ===========================================================================*/

const QUEUE = 'records.backfill';

/** Documents described per job. Big enough that a council's whole holding is a
 *  thousand jobs rather than four hundred thousand; small enough that one job is
 *  one short transaction and a restart loses at most this many rows of work
 *  (which cost nothing, because the next pass simply finds them again). */
const BATCH = Number(process.env.RECORDS_BACKFILL_BATCH ?? 500);

/** A pause between self-enqueued passes. The queue ceiling is 2.5 jobs/s per
 *  instance and this work is never urgent — it is describing documents that have
 *  been sitting undescribed for years. */
const PASS_DELAY_MS = Number(process.env.RECORDS_BACKFILL_DELAY_MS ?? 2000);

/**
 * HOW OFTEN THE CATCH-UP LOOKS, PER COUNCIL.
 *
 * The same number, for the same reason, as `DISPOSAL_SENTENCE_SWEEP_MS` in
 * sentence-backfill.service.ts. The two hooks are siblings and a council
 * operator reading one should not have to work out why the other is different.
 *
 * The maintenance tick fires every minute. Asking this question every minute
 * would be a per-column anti-join against every blob table a council holds,
 * sixty times an hour, for ever, answering "no" every time once the backfill has
 * finished, which on a council that has completed its implementation is always.
 * That is not a background task, it is the load.
 *
 * Fifteen minutes is chosen against what the delay actually costs. Nothing is
 * lost by a document being undescribed for a quarter of an hour: the ordinary
 * path is capture, which describes the document in the same transaction that
 * stores it, and this only ever picks up what capture could not. A council that
 * wants it sooner still has the button.
 */
const SWEEP_MS = Number(process.env.RECORDS_BACKFILL_SWEEP_MS ?? 900_000);

@Injectable()
export class RecordBackfillService implements OnModuleInit {
  private readonly log = new Logger('RecordBackfill');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly meta: RecordMetadataService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council, payload }) => this.runJob(council, payload));

    /* ------------------------------------------------------------------------
     * PRUNING IS A PRIVACY OBLIGATION, SO IT CANNOT WAIT FOR SOMEBODY TO PRESS
     * A BUTTON.
     *
     * `record_metadata` is keyed by the polymorphic (table, column, row) AAD
     * identity, which means there is no foreign key and therefore NOTHING
     * removes a description when the document itself goes — an attachment
     * deleted by an officer, a migration reverted, or a resident erasure that
     * clears the blob.
     *
     * A title is not a neutral label. It carries a property address or a service
     * request's location by design, because that is what makes it a usable
     * record. So a description left behind after an erasure is a resident's
     * address sitting in a register the council has been told is empty — and
     * they would find out at the worst possible moment, from the resident.
     *
     * `prune()` was written as the exact inverse of the backfill's candidate
     * query, but it only ran when a backfill pass ran, which is to say when an
     * administrator opened a screen. That is not an erasure guarantee. It now
     * runs on the ordinary maintenance tick, where the rest of the retention
     * housekeeping already lives.
     *
     * Not leader-gated, deliberately, and safe to race: the DELETE takes a
     * LIMITed set and reports what it actually removed, so two instances pruning
     * at once delete the same rows once and disagree only about the count.
     * ---------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('records.prune', async (council) => {
      const pruned = await this.prune(council);
      if (pruned > 0) this.log.log(`Pruned ${pruned} description(s) whose document is gone (${council}).`);
    });

    /* ------------------------------------------------------------------------
     * AND DESCRIBING THEM, BECAUSE A BUTTON IS NOT A GUARANTEE EITHER.
     *
     * `prune` above was moved onto the tick precisely because "it only ran when
     * an administrator opened a screen" is not an erasure guarantee. Describing
     * had exactly the same defect and it was never noticed, because the pass it
     * needs was already written: `start()` was reached from ONE button on
     * Administration → Records & Classification, and nothing else queued this
     * work at all.
     *
     * What that costs, precisely. A resident uploads a photograph;
     * `RecordMetadataService.captureBatch` hits a transient error, rolls back to
     * its savepoint and returns `{ captured: false }`, correctly, because a
     * failed description must never take the document down with it. The file is
     * stored with no `record_metadata` row, and from that moment it is invisible
     * to everything:
     *
     *   • it is never sentenced, because the disposal catch-up selects FROM
     *     platform.record_metadata and an undescribed document is not in it;
     *   • it is never queued to the EDRMS, because
     *     `platform.edrms_enqueue_described` is an AFTER INSERT trigger on that
     *     same table;
     *   • and it shows only as a count on a screen a records officer does not
     *     hold the permission for.
     *
     * record-metadata.service.ts promises the opposite in words, "a capture
     * that failed this morning is picked up by the next backfill pass", and
     * there was no next pass. There is now.
     *
     * SAME SHAPE AS `disposal.sentence.catchup`, deliberately: a cheap probe, a
     * sweep clock, and an ENQUEUE rather than the work itself. A tick hook that
     * described a batch of five hundred inline would hold the maintenance sweep
     * for every other council behind it. Not leader-gated and safe to race: a
     * pass is an anti-join plus ON CONFLICT DO NOTHING, so the cost of two
     * overlapping chains is duplicated work for one batch, never duplicated rows.
     *
     * THE DEDUPE KEY IS RIGHT HERE AND WRONG ON THE SELF-ENQUEUE. `uq_job_dedupe`
     * (0179) is partial over status IN ('queued','running'), so the key gives
     * at-most-one-pending: a tick that fires while a chain is still working adds
     * nothing, which is exactly what is wanted. See `runJob` for the other half
     * of that sentence, and for the bug it used to be: a key on the
     * self-enqueue killed the chain after one pass, because the job holding the
     * key was itself still running.
     *
     * The cheap probe first, and it is `anyUndescribed()` rather than
     * `remaining()`. `remaining()` is the honest question the button asks and it
     * COUNTS, over every blob column; asking for a full count on a schedule
     * makes a council with a large permanent remainder pay for it for ever.
     * "Is there ANY stored file with no description" stops at the first row, and
     * when the answer is no (the steady state), nothing else runs.
     * ---------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('records.backfill.catchup', async (council) => {
      const last = this.lastSweep.get(council) ?? 0;
      if (Date.now() - last < SWEEP_MS) return;
      this.lastSweep.set(council, Date.now());
      if (!await this.anyUndescribed(council)) return;
      const r = await this.jobs.enqueue(council, QUEUE, {}, { dedupeKey: QUEUE, maxAttempts: 3 });
      if (!r.deduped) this.log.log(`Records description catch-up queued for ${council}: stored files are waiting to be described.`);
    });
  }

  /** When this instance last let the catch-up look, per council. In memory on
   *  purpose: it is a rate limit on a cheap query, not a fact about the council,
   *  and a restart that makes one extra sweep happen costs one query. */
  private readonly lastSweep = new Map<string, number>();

  /**
   * IS THERE ANY STORED FILE WITH NO DESCRIPTION AT ALL?
   *
   * The probe the tick asks, and deliberately not `remaining()`: this stops at
   * the first row of the first column that has one, where `remaining()` counts
   * every row of every column. On the steady state, everything described, both
   * do the same work, and the one that matters is a council midway through
   * a four-hundred-thousand-document backfill, where the count is a scan and
   * this is an index probe.
   *
   * Iterating RECORD_COLUMNS rather than a list of its own, for the same reason
   * `runPass` does: a seventh blob column is covered because it is in that list,
   * not because somebody remembered this file existed.
   */
  async anyUndescribed(council: string): Promise<boolean> {
    for (const col of RECORD_COLUMNS) {
      const r = (await this.tenant.query<{ any: boolean }>(council,
        `SELECT EXISTS (
           SELECT 1
             FROM ${col.table} t
             LEFT JOIN platform.record_metadata m
                    ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
            WHERE m.row_id IS NULL AND ${col.records.presentSql}) AS any`,
        [col.table, col.column]))[0];
      if (r?.any) return true;
    }
    return false;
  }

  /**
   * Ask for the backfill to run. `dedupeKey` gives at-most-one-pending, so an
   * administrator pressing the button four times gets one backfill, not four
   * competing ones inserting the same rows.
   */
  async start(council: string, userId: string | null) {
    const remaining = await this.remaining(council);
    // Stale descriptions are work too — see `prune`. A council that has just run
    // a privacy erasure or reverted a migration has nothing to DESCRIBE and
    // something to throw away, and refusing to start would leave an address
    // sitting in a register the council believes it emptied.
    const stale = await this.stale(council);
    if (!remaining && !stale) {
      return { started: false, remaining: 0, stale: 0, message: 'Every stored document already has a records description, and none of them point at a file that has gone. There is nothing to do.' };
    }
    const r = await this.jobs.enqueue(council, QUEUE, {}, { dedupeKey: QUEUE, maxAttempts: 3, userId });
    return {
      started: !r.deduped,
      remaining, stale,
      message: r.deduped
        ? 'A backfill is already running. It will work through the remaining documents on its own.'
        : `Describing ${remaining.toLocaleString('en-AU')} document(s) that were stored before records metadata existed`
          + (stale ? `, and removing ${stale.toLocaleString('en-AU')} description(s) of files that are no longer there` : '')
          + '. Reconstructed descriptions are marked as such, so a records officer can see which ones are guesses.',
    };
  }

  /** One job = one pass, plus a re-enqueue while there is more to do. */
  private async runJob(council: string, _payload: any) {
    const pass = await this.runPass(council, BATCH);
    if (pass.described > 0 || pass.pruned > 0) {
      /* ----------------------------------------------------------------------
       * NO DEDUPE KEY ON THE SELF-ENQUEUE, AND THIS IS THE WHOLE CHAIN.
       *
       * The bug this fixes: the re-enqueue used to carry `dedupeKey: QUEUE`,
       * exactly like `start()` does. But `uq_job_dedupe` (0179) is partial over
       * `status IN ('queued','running')`, and at this moment THIS job is still
       * 'running' and still holds the key — so the insert hit ON CONFLICT DO
       * NOTHING and returned nothing. The chain therefore died after ONE pass:
       * a council pressed "Reconstruct them in the background", 500 documents
       * were described, and the remaining 399,500 were silently never touched.
       * Nothing failed and nothing said so; the count on the screen simply
       * stopped moving.
       *
       * `start()` keeps its key, which is what actually prevents a second chain:
       * a chain always has a job queued or running (this enqueue happens before
       * the current job completes), so an administrator pressing the button
       * again during a chain is still deduped by it.
       *
       * And if two chains ever did overlap, a pass is an anti-join plus ON
       * CONFLICT DO NOTHING — the cost is duplicated work for one batch, not
       * duplicated rows.
       * -------------------------------------------------------------------- */
      await this.jobs.enqueue(council, QUEUE, {}, {
        maxAttempts: 3,
        runAt: new Date(Date.now() + PASS_DELAY_MS),
      });
    } else {
      this.log.log(`Records backfill for ${council} has nothing left to describe.`);
    }
    return pass;
  }

  /**
   * Describe up to `limit` documents PER RECORD COLUMN.
   *
   * Iterating RECORD_COLUMNS rather than a list of its own is the point of
   * putting the records spec in attachment-columns.ts: a seventh blob column is
   * backfilled because it is in that list, not because somebody remembered this
   * file existed.
   */
  async runPass(council: string, limit = BATCH) {
    const perColumn: Array<{ table: string; column: string; described: number }> = [];
    let described = 0;
    const pruned = await this.prune(council, limit);

    for (const col of RECORD_COLUMNS) {
      // The candidate set: rows that hold a file and have no description.
      // `presentSql` and not `data IS NOT NULL` — a file on the share leaves the
      // column NULL, and describing only the ones still in the database would
      // silently omit every relocated document.
      const ids = (await this.tenant.query<{ id: string }>(council,
        `SELECT t.id
           FROM ${col.table} t
           LEFT JOIN platform.record_metadata m
                  ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
          WHERE m.row_id IS NULL
            AND ${col.records.presentSql}
          ORDER BY t.id
          LIMIT $3`,
        [col.table, col.column, limit])).map((r) => r.id);
      if (!ids.length) { perColumn.push({ table: col.table, column: col.column, described: 0 }); continue; }

      // ONE context query and ONE insert for the whole batch, with the class
      // lookups memoised across it — see RecordMetadataService.captureBatch.
      // 'derived' is what makes the write ON CONFLICT DO NOTHING, so even if a
      // capture landed between the SELECT above and this INSERT, the described
      // row wins and the guess is discarded.
      const r = await this.meta.captureBatch(council, col.table, col.column,
        ids.map((id) => ({ blobTable: col.table, blobColumn: col.column, rowId: id, metadataSource: 'derived' as const })),
        'derived', null);
      perColumn.push({ table: col.table, column: col.column, described: r.captured });
      described += r.captured;
    }

    return { described, pruned, perColumn, batch: limit };
  }

  /**
   * THROW AWAY THE DESCRIPTION OF A FILE THAT IS NO LONGER THERE.
   *
   * record_metadata is keyed by (table, column, row) — the same polymorphic AAD
   * identity the encryption uses — which means it has no foreign key to the blob
   * tables and nothing deletes its rows when a document goes. That matters more
   * than it looks:
   *
   *   • A record's TITLE carries a property address or a service-request
   *     location. A privacy erasure that clears a resident's attachment would
   *     otherwise leave that address sitting in a table the export walks, and
   *     the council would believe it had destroyed something it had not.
   *   • A migration REVERT deletes the rows and the files it created. The
   *     descriptions would survive it, and the next export would offer an EDRMS
   *     four hundred thousand records that point at nothing.
   *
   * The test is the exact inverse of the backfill's candidate query: a
   * description survives only while a row still exists AND still holds a file.
   * That covers both cases in one predicate — a deleted attachment row, and a
   * venue booking whose certificate was cleared by an erasure while the booking
   * itself remains.
   *
   * There is no window where this could delete a live description: every capture
   * writes its metadata on the SAME transaction as the blob row, so a document
   * and its description become visible together or not at all.
   */
  async prune(council: string, limit = BATCH): Promise<number> {
    let pruned = 0;
    for (const col of RECORD_COLUMNS) {
      const r = await this.tenant.query<{ n: number }>(council,
        `DELETE FROM platform.record_metadata m
          WHERE (m.blob_table, m.blob_column, m.row_id) IN (
                SELECT x.blob_table, x.blob_column, x.row_id
                  FROM platform.record_metadata x
                 WHERE x.blob_table = $1 AND x.blob_column = $2
                   AND NOT EXISTS (SELECT 1 FROM ${col.table} t
                                    WHERE t.id = x.row_id AND ${col.records.presentSql})
                 LIMIT $3)
          RETURNING 1 AS n`,
        [col.table, col.column, limit]);
      pruned += r.length;
    }
    return pruned;
  }

  /** How many stored files still have no description at all. */
  async remaining(council: string): Promise<number> {
    let n = 0;
    for (const col of RECORD_COLUMNS) {
      const r = (await this.tenant.query<{ n: number }>(council,
        `SELECT count(*)::int AS n
           FROM ${col.table} t
           LEFT JOIN platform.record_metadata m
                  ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
          WHERE m.row_id IS NULL AND ${col.records.presentSql}`,
        [col.table, col.column]))[0];
      n += Number(r?.n ?? 0);
    }
    return n;
  }

  /** How many descriptions point at a file that is no longer there. See `prune`. */
  async stale(council: string): Promise<number> {
    let n = 0;
    for (const col of RECORD_COLUMNS) {
      const r = (await this.tenant.query<{ n: number }>(council,
        `SELECT count(*)::int AS n
           FROM platform.record_metadata m
          WHERE m.blob_table = $1 AND m.blob_column = $2
            AND NOT EXISTS (SELECT 1 FROM ${col.table} t
                             WHERE t.id = m.row_id AND ${col.records.presentSql})`,
        [col.table, col.column]))[0];
      n += Number(r?.n ?? 0);
    }
    return n;
  }
}
