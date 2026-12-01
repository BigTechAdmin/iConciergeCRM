import { Injectable, BadRequestException, NotFoundException, ConflictException, Logger, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { JobService, permanentFailure } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MigrationLoaders } from './loaders';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { EXTERNAL_COLUMNS } from '../storage/attachment-columns';
import { parseDelimited, sniffDelimiter, CoerceOptions, mapValue } from './csv';
import {
  ApplyOutcome, BatchStats, LoadRefusedError, LoaderCheck, LoaderContext, LoaderDefinition, MappedRow,
  ResolvedRow, TERMINAL_BATCH_STATUSES, isLoadRefusal, isTerminalBatchStatus,
} from './loader.types';

/* =============================================================================
 * MigrationBatchService — the spine of the council data migration.
 *
 * THE SHAPE OF A LOAD
 *
 *   POST /api/migration/batches            → a batch id, immediately
 *   POST /api/migration/batches/:id/chunk  → raw CSV text, in slices
 *   POST /api/migration/batches/:id/start  → queue it; returns at once
 *   GET  /api/migration/batches/:id        → rows seen / applied / failed / stage
 *
 * The browser never holds a request open for the duration of a load. It uploads
 * bytes, gets an id, and polls. Closing the tab does nothing to the load: the
 * work is a row in `platform.job`, drained by the same worker that sends email
 * and runs erasures, and it resumes by itself if the process dies mid-way.
 *
 * WHY IT IS SAFE TO RUN THE SAME FILE TWICE
 *
 * Every row carries a NATURAL KEY declared by its loader. Before a chunk is
 * written the framework asks the register, in one query, which of that chunk's
 * keys already exist; the loader is handed the answer and upserts. A corrected
 * re-upload of an 80,000-row file therefore updates the twelve rows that changed
 * — the previous behaviour was 80,000 duplicates, or 79,988 "errors".
 *
 * WHY IT IS SAFE TO STOP HALFWAY
 *
 * Chunks commit independently and each row's verdict is written to
 * imports.import_row as it is decided. A load interrupted at row 47,000 has
 * 47,000 rows marked applied and the rest still pending; resuming skips the
 * applied ones. There is no "half-written mess" state because there is no state
 * that is only in memory.
 *
 * WHAT A DRY RUN IS
 *
 * The same code path with `apply()` never called. Validation, reference
 * resolution, natural-key matching and per-row errors are all identical, which
 * is the only way a preview can honestly promise what the commit will do. The
 * verdicts are written to the ledger, so an operator can leave, come back and
 * still see which rows were wrong and why.
 * ===========================================================================*/

const QUEUE = 'migration.load';

/** How many parsed rows are validated + written per transaction. Small enough
 *  that every statement finishes well inside the pool's query timeout, large
 *  enough that a 100,000-row file is 100 transactions, not 100,000. */
const APPLY_CHUNK = Number(process.env.MIGRATION_CHUNK ?? 1000);

/** How many import_row records are inserted per statement while staging. */
const STAGE_CHUNK = 2000;

/** A `gate` reads the whole staged file into memory to refuse it as a whole.
 *  That is only ever declared on small datasets (an org chart, a trial
 *  balance); this ceiling makes "only ever" true rather than aspirational. */
const MAX_GATE_ROWS = Number(process.env.MIGRATION_GATE_ROWS ?? 200_000);

/** How long a one-time-password list survives if nobody collects it. */
const CREDENTIAL_TTL_MINUTES = Number(process.env.MIGRATION_CREDENTIAL_TTL_MINUTES ?? 60);

/** Upload slice ceiling. The API body limit is 30 MB; 4 MB of text per POST
 *  leaves ample headroom for JSON escaping and keeps each request quick, so a
 *  flaky council WAN retries a slice rather than a file. There is no limit on
 *  the NUMBER of slices, so there is no limit on file size — see FILE SIZE. */
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;

/** FILE SIZE. Nothing here caps the row count; the ceiling is what a council's
 *  PostgreSQL will hold. This guard exists so a mis-click cannot fill a disk,
 *  and is deliberately far above the 30–60 MB that 100,000 properties occupy. */
const MAX_FILE_BYTES = Number(process.env.MIGRATION_MAX_BYTES ?? 512 * 1024 * 1024);

/** How many of a dataset's own loads the wizard's unfiltered list carries, PER
 *  DATASET rather than shared between them all. See the census above
 *  `listBatches` for why the ceiling moved from "the newest 100 of everything" to
 *  a per-dataset one: this list is not only displayed, it is what the step rail's
 *  dependency blocks are computed from, and a dataset starved of rows by another
 *  dataset's retries reads as a dataset that was never loaded. */
const PER_ENTITY_BATCHES_CAP = 25;
/** And how many when one dataset is named, where the whole read is that one
 *  dataset's history and 200 attempts at a single file is not a number anybody
 *  produces during a cutover. */
const ONE_ENTITY_BATCHES_CAP = 200;

type BatchRow = {
  id: string; target_entity: string; mode: 'preview' | 'commit'; status: string; stage: string;
  column_mapping: any; options: any; source_file_name: string | null; created_by: string | null;
  upload_complete: boolean; summary: any; row_count: number; reverted_at: string | null;
  ledger_redacted_at: string | null;
  accepted_at?: string | null;
};

@Injectable()
export class MigrationBatchService implements OnModuleInit {
  private readonly log = new Logger('MigrationBatch');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly loaders: MigrationLoaders,
    /** Revert has to delete BYTES as well as rows once a dataset carries files.
     *  See removeRevertedFiles. */
    private readonly storage: AttachmentStorageService,
  ) {}

  onModuleInit(): void {
    // The payload carries only the batch id: everything the run needs it reads
    // live from the ledger, so a retry after a restart picks up where it was
    // rather than replaying a stale copy of the operator's choices.
    this.registry.register(QUEUE, async ({ council, payload }) => this.runBatch(council, payload?.batchId));
  }

  // =========================================================================
  //  Upload
  // =========================================================================
  /** Open a batch. Returns immediately; nothing has been read yet. */
  async createBatch(council: string, userId: string | null, dto: {
    entity: string; fileName?: string; mapping?: Record<string, string>;
    options?: CoerceOptions & { delimiter?: string }; mode?: 'preview' | 'commit';
  }) {
    const loader = await this.loaders.full(council, dto?.entity);
    const mode = dto?.mode === 'preview' ? 'preview' : 'commit';
    const rows = await this.tenant.query<{ id: string }>(council,
      `INSERT INTO imports.import_batch
         (jurisdiction, kind, target_entity, mode, source_file_name, column_mapping, options,
          status, stage, created_by)
       VALUES ('NSW','dataset',$1,$2,$3,$4::jsonb,$5::jsonb,'uploading','uploading',$6)
       RETURNING id`,
      [loader.key, mode, dto?.fileName ?? null,
       JSON.stringify(dto?.mapping ?? {}), JSON.stringify(dto?.options ?? {}), userId]);
    return { batchId: rows[0].id, entity: loader.key, mode, maxChunkBytes: MAX_CHUNK_BYTES };
  }

  /** Append one slice of the raw file. Idempotent on (batch, seq): a retried
   *  slice replaces itself rather than duplicating, so a dropped connection
   *  costs one request and not the upload. */
  async appendChunk(council: string, batchId: string, seq: number, content: string) {
    const b = await this.batch(council, batchId);
    if (b.upload_complete) throw new ConflictException('This upload has already been closed.');
    // The upper bound matters as much as the lower one. `seq` is an int4 column,
    // so 1e18 was not a rejected slice — it was a raw PostgreSQL "integer out of
    // range" surfacing as a 500. MAX_FILE_BYTES / MAX_CHUNK_BYTES is the most
    // slices any legitimate upload can have; anything past it is a probe.
    const maxSeq = Math.ceil(MAX_FILE_BYTES / MAX_CHUNK_BYTES) + 1;
    if (!Number.isInteger(seq) || seq < 0 || seq > maxSeq) {
      throw new BadRequestException(`Chunk sequence must be a whole number between 0 and ${maxSeq}.`);
    }
    const bytes = Buffer.byteLength(content ?? '', 'utf8');
    if (bytes > MAX_CHUNK_BYTES) throw new BadRequestException(`Each upload slice must be ${Math.round(MAX_CHUNK_BYTES / 1024 / 1024)} MB or less.`);
    return this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `INSERT INTO imports.import_chunk (batch_id, seq, content) VALUES ($1,$2,$3)
         ON CONFLICT (batch_id, seq) DO UPDATE SET content = EXCLUDED.content`,
        [batchId, seq, content ?? '']);
      const tot = (await c.query(
        `UPDATE imports.import_batch b
            SET bytes_received = (SELECT COALESCE(SUM(octet_length(content)),0) FROM imports.import_chunk WHERE batch_id=$1)
          WHERE b.id=$1 RETURNING bytes_received`, [batchId])).rows[0];
      if (Number(tot.bytes_received) > MAX_FILE_BYTES) {
        throw new BadRequestException(`That file is larger than this system will accept (${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB).`);
      }
      return { batchId, seq, bytesReceived: Number(tot.bytes_received) };
    });
  }

  /** Close the upload and queue the load. Returns at once — the worker does the
   *  work, and the caller polls `progress`. */
  async startBatch(council: string, userId: string | null, batchId: string) {
    const b = await this.batch(council, batchId);
    if (b.status !== 'uploading') throw new ConflictException(`This batch is already ${b.status}.`);
    const bytes = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(octet_length(content)),0)::bigint AS n FROM imports.import_chunk WHERE batch_id=$1`, [batchId]))[0];
    if (Number(bytes.n) === 0) throw new BadRequestException('Nothing was uploaded for this batch.');
    await this.tenant.query(council,
      `UPDATE imports.import_batch SET upload_complete=true, status='queued', stage='queued' WHERE id=$1`, [batchId]);
    const job = await this.jobs.enqueue(council, QUEUE, { batchId }, { maxAttempts: 3, priority: 50, userId });
    return { batchId, status: 'queued', jobId: job.id };
  }

  /** Re-queue a batch that failed or was interrupted. Rows already applied are
   *  skipped, so this is a resume, not a restart. */
  async resumeBatch(council: string, userId: string | null, batchId: string) {
    const b = await this.batch(council, batchId);
    if (['completed', 'reverted'].includes(b.status)) throw new ConflictException(`This batch is ${b.status}; there is nothing to resume.`);
    /* A resume with no pending rows is not a resume, and the screen offers this
       button for any batch carrying an error - including one that finished
       `partially_completed` because a single row was rejected, which is the
       ordinary outcome of a real cutover file. Resuming that re-ran finalize.
       The opening journal can no longer be posted twice (migration 0263), but
       there is still nothing for a second pass to do except flip the status to
       `completed` and erase the fact that a row failed, so it is refused with the
       reason and a pointer at what the operator actually wants. */
    const pending = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM imports.import_row WHERE batch_id=$1 AND status IN ('pending','staged','queued')`,
      [batchId]))[0]?.n || 0;
    if (!pending) {
      throw new ConflictException(
        b.status === 'partially_completed'
          ? 'Every row in this load has been dealt with: the good rows are in and the rejected ones are listed against it. '
            + 'There is nothing left to carry on with. Correct the rejected rows in your file and load that file as a new batch.'
          : 'There are no rows left to apply in this load, so there is nothing to resume. '
            + 'If the load did not finish the way you expected, revert it and load the corrected file as a new batch.');
    }
    await this.tenant.query(council, `UPDATE imports.import_batch SET status='queued', stage='queued', error_message=NULL WHERE id=$1`, [batchId]);
    const job = await this.jobs.enqueue(council, QUEUE, { batchId }, { maxAttempts: 3, priority: 50, userId });
    return { batchId, status: 'queued', jobId: job.id };
  }

  // =========================================================================
  //  Progress — what the wizard polls
  // =========================================================================
  async progress(council: string, batchId: string) {
    MigrationBatchService.assertBatchId(batchId);
    const b = (await this.tenant.query<any>(council,
      `SELECT b.id, b.target_entity AS entity, b.mode, b.status, b.stage, b.source_file_name AS "fileName",
              b.row_count AS "rowsSeen", b.applied_count AS "rowsApplied", b.inserted_count AS "inserted",
              b.updated_count AS "updated", b.skipped_count AS "skipped", b.error_count AS "failed",
              b.bytes_received AS "bytesReceived", b.received_at AS "receivedAt", b.started_at AS "startedAt",
              b.processed_at AS "finishedAt", b.heartbeat_at AS "heartbeatAt", b.error_message AS "error",
              b.summary, b.reverted_at AS "revertedAt", b.ledger_redacted_at AS "ledgerRedactedAt",
              b.accepted_at AS "acceptedAt", (SELECT display_name FROM platform.app_user WHERE id = b.accepted_by) AS "acceptedBy",
              b.column_mapping AS "mapping", b.options,
              (SELECT count(*) FROM imports.import_credential ic
                WHERE ic.batch_id=b.id AND ic.expires_at > now())::int AS "credentialCount"
         FROM imports.import_batch b WHERE b.id=$1`, [batchId]))[0];
    if (!b) throw new NotFoundException('No such import batch.');
    // `partially_completed` is terminal. A caller that waits for 'completed'
    // alone waits forever on the normal outcome of a real council extract —
    // one that had a bad row in it. See loader.types.ts for the whole vocabulary.
    const finished = isTerminalBatchStatus(b.status);
    const loader = this.loaders.get(b.entity);
    return {
      ...b,
      finished,
      running: !finished,
      terminalStatuses: TERMINAL_BATCH_STATUSES,
      label: loader?.label ?? b.entity,
      naturalKey: loader?.naturalKey?.label ?? null,
      // A batch past the ledger retention has had `before_data` redacted, so
      // there is nothing left to restore an update from — see the retention in
      // MaintenanceService. The screen must stop offering revert BEFORE somebody
      // presses it, not refuse them afterwards.
      revertable: finished && b.status !== 'reverted' && b.mode === 'commit' && !b.acceptedAt
        && !b.summary?.postedJournal && !b.ledgerRedactedAt,
      ledgerRedactedAt: b.ledgerRedactedAt ?? null,
      credentialsAvailable: Number(b.credentialCount ?? 0) > 0,
    };
  }

  /** The per-row verdicts. They outlive the request that produced them, which is
   *  the point: an operator can come back tomorrow to the rows that failed. */
  async batchRows(council: string, batchId: string, opts: { status?: string; limit?: number; offset?: number } = {}) {
    MigrationBatchService.assertBatchId(batchId);
    const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 2000);
    const offset = Math.max(Number(opts.offset) || 0, 0);
    const params: any[] = [batchId];
    let where = 'batch_id=$1';
    if (opts.status) { params.push(opts.status); where += ` AND status=$${params.length}`; }
    params.push(limit, offset);
    return this.tenant.query(council,
      `SELECT row_number AS "row", natural_key AS "key", status, action, error_message AS "error",
              target_table AS "table", target_id AS "recordId", raw
         FROM imports.import_row WHERE ${where}
        ORDER BY row_number LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  }

  /**
   * The loads the migration wizard knows about: every dataset's own recent
   * history when no entity is named, or one dataset's when it is.
   *
   * ================ WHY THIS IS NOT A PLAIN "NEWEST 100" ANY MORE ============
   *
   * It was `ORDER BY received_at DESC LIMIT 100` across ALL datasets, and this is
   * the one cap in the product where a hidden row is the least of what goes
   * wrong, because MigrationWizard.tsx does not merely display this list. It
   * derives three things from it:
   *
   *   `loaded`   which datasets have been brought across. Anything with a commit
   *              batch that applied rows and was not reverted counts as loaded.
   *   `running`  which loads are still going, so an operator who closed the tab
   *              mid-load is offered the one they left rather than starting again.
   *   `history`  the per-dataset table headed "Earlier loads of this dataset".
   *
   * `loaded` is what the step rail's dependency blocks are computed from: a step
   * whose dependencies are not loaded is drawn with "needs Properties and
   * Customers first". There is a second source for it - the row COUNTS from
   * /migration/status - but that map covers nine of the nineteen dataset loaders.
   * For the other ten, ownership, valuations, arrears, the opening trial balance,
   * org units, positions, employees, sign-ins, documents, this list is the ONLY
   * evidence the wizard has that the dataset was ever loaded.
   *
   * And a hundred rows shared between nineteen datasets is about five each. A
   * real cutover does not distribute like that. An operator works one dataset at a
   * time and previews it repeatedly while they fix the extract, so the newest
   * hundred can easily be three datasets' worth of attempts from this morning -
   * at which point the sixteen datasets loaded last week vanish from the list, the
   * ten with no count fallback stop reading as loaded, and their dependents are
   * drawn as blocked. An operator is then told to load something they loaded a
   * week ago, in a wizard whose whole job is to tell them what to do next.
   *
   * ================ WHAT IT DOES INSTEAD =====================================
   *
   * Unfiltered, it returns each dataset's newest `PER_ENTITY` loads PLUS that
   * dataset's newest proof-of-load, and the guarantee is structural rather than
   * statistical: no dataset can be starved by another dataset's traffic, because
   * no dataset's rows are competing with another's for the same ceiling. The
   * second lateral is there because the first is not enough on its own - thirty
   * previews after a commit push the commit out of any fixed per-dataset window,
   * and it is the commit that proves the dataset is loaded.
   *
   * `b.summary` is GONE from this read. It is jsonb, it is unbounded (the check
   * findings and their examples, the reconciliation, the revert's own summary all
   * accumulate into it), and no caller has ever used it from this list: the wizard
   * reads `summary` from the per-batch progress response, and every other caller
   * of GET /batches in db/ is a POST or a permission probe. Carrying it here made
   * the poll below hand back a jsonb column nobody read.
   *
   * Measured on the scale database with 4,000 dataset batches across 18 entities:
   *
   *   the old blunt newest-100, WITH the jsonb summary       4.8 ms, 100 rows
   *   newest 25 per dataset + proof-of-load, no summary      8.7 ms, 450 rows
   *   one named dataset, LIMIT 200, no summary               0.4 ms, 200 rows
   *
   * 3.9 ms more, and the reason it is not more than that is idx_import_batch_entity
   * on (target_entity, received_at DESC), which serves every lateral as an index
   * scan with a LIMIT on top; the remaining cost is the DISTINCT over
   * target_entity. The wizard re-reads this every three seconds WHILE A LOAD IS
   * RUNNING, so that 3.9 ms was worth measuring rather than assuming: it is paid
   * during a cutover, by an operator watching a progress bar, and dropping the
   * jsonb from the payload gives back more than it costs.
   *
   * WHY NO COUNT ENDPOINT. Two reasons, and the first is sufficient. Nothing
   * would call one: the wizard's screen is not a register with a heading to
   * correct, it is a set of derivations, and what those needed was to stop being
   * starved rather than to be told how much they were missing. And a count line
   * on the per-dataset table would need a client method in apps/web/src/api.ts,
   * which is not this pass's file to touch. The per-dataset ceiling is stated on
   * the screen instead - see BatchHistory in MigrationWizard.tsx, which used to be
   * headed "Every load ever run against this dataset".
   */
  async listBatches(council: string, entity?: string) {
    /* One dataset asked for by name: a straight, index-served read of that
       dataset's own history, deep enough that a cutover cannot reach the end of
       it (200 attempts at ONE dataset is not a number anybody produces). */
    if (entity) {
      return this.tenant.query(council,
        `SELECT b.id, b.target_entity AS entity, b.mode, b.status, b.stage, b.source_file_name AS "fileName",
                b.row_count AS "rowsSeen", b.applied_count AS "rowsApplied", b.error_count AS "failed",
                b.received_at AS "receivedAt", b.processed_at AS "finishedAt", b.reverted_at AS "revertedAt", b.accepted_at AS "acceptedAt",
                u.username AS "startedBy"
           FROM imports.import_batch b LEFT JOIN platform.app_user u ON u.id=b.created_by
          WHERE b.kind='dataset' AND b.target_entity=$1
          ORDER BY b.received_at DESC LIMIT ${ONE_ENTITY_BATCHES_CAP}`, [entity]);
    }
    /* The whole wizard's view. The entity list is taken from the batches
       themselves rather than from `this.loaders.list()` on purpose: a council
       that loaded a dataset whose loader has since been renamed or withdrawn
       still has batches to revert, and driving the lateral off the registered
       loaders would make those disappear from the only screen that can reach
       them. */
    return this.tenant.query(council,
      `WITH ents AS (
          SELECT DISTINCT target_entity AS e FROM imports.import_batch
           WHERE kind='dataset' AND target_entity IS NOT NULL),
        picked AS (
          SELECT b.* FROM ents CROSS JOIN LATERAL (
            SELECT ib.id, ib.target_entity, ib.mode, ib.status, ib.stage, ib.source_file_name,
                   ib.row_count, ib.applied_count, ib.error_count, ib.received_at,
                   ib.processed_at, ib.reverted_at, ib.accepted_at, ib.created_by
              FROM imports.import_batch ib
             WHERE ib.kind='dataset' AND ib.target_entity = ents.e
             ORDER BY ib.received_at DESC LIMIT ${PER_ENTITY_BATCHES_CAP}) b
          UNION
          SELECT b.* FROM ents CROSS JOIN LATERAL (
            SELECT ib.id, ib.target_entity, ib.mode, ib.status, ib.stage, ib.source_file_name,
                   ib.row_count, ib.applied_count, ib.error_count, ib.received_at,
                   ib.processed_at, ib.reverted_at, ib.accepted_at, ib.created_by
              FROM imports.import_batch ib
             WHERE ib.kind='dataset' AND ib.target_entity = ents.e
               AND ib.mode='commit' AND ib.reverted_at IS NULL AND ib.applied_count > 0
             ORDER BY ib.received_at DESC LIMIT 1) b)
       SELECT p.id, p.target_entity AS entity, p.mode, p.status, p.stage, p.source_file_name AS "fileName",
              p.row_count AS "rowsSeen", p.applied_count AS "rowsApplied", p.error_count AS "failed",
              p.received_at AS "receivedAt", p.processed_at AS "finishedAt", p.reverted_at AS "revertedAt", p.accepted_at AS "acceptedAt",
              u.username AS "startedBy"
         FROM picked p LEFT JOIN platform.app_user u ON u.id=p.created_by
        ORDER BY p.received_at DESC`);
  }

  // =========================================================================
  //  The run
  // =========================================================================
  async runBatch(council: string, batchId: string) {
    if (!batchId) throw new BadRequestException('No batch id');
    const b = await this.batch(council, batchId);
    if (['completed', 'reverted', 'cancelled'].includes(b.status)) return { skipped: true, status: b.status };
    const loader = await this.loaders.full(council, b.target_entity);

    await this.tenant.query(council,
      `UPDATE imports.import_batch SET status='processing', stage='parsing',
              started_at=COALESCE(started_at, now()), heartbeat_at=now(), error_message=NULL WHERE id=$1`, [batchId]);

    try {
      // ---- 1. Stage: parse the uploaded bytes into ledger rows -------------
      // Done once; a resume finds the rows already there and goes straight on.
      const staged = Number((await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n FROM imports.import_row WHERE batch_id=$1`, [batchId]))[0].n);
      if (!staged) await this.stage(council, batchId, b, loader);

      // ---- 1b. Refuse the whole file, if the loader can tell from the file --
      // Before a row of it is written, and in a dry run exactly as in a commit.
      await this.gate(council, batchId, b, loader);

      // ---- 2. Apply, chunk by chunk ---------------------------------------
      const stats = await this.drain(council, batchId, b, loader);

      // ---- 3. Push every affected sequence past what came in --------------
      // Without this the first record created after go-live collides with one
      // the council brought across — a number already on a rate notice.
      const sequences = await this.catchUpSequences(council, batchId);

      // ---- 4. Whatever the dataset must do once (journals, reconciliation) -
      const finalized = await this.finalize(council, batchId, b, loader, stats);

      // ---- 5. Cross-row findings, in a dry run as well as a commit ---------
      const checks = await this.report(council, batchId, b, loader, stats);

      const status = stats.failed ? 'partially_completed' : 'completed';
      const summary = {
        entity: loader.key, mode: b.mode, file: b.source_file_name,
        seen: stats.seen, inserted: stats.inserted, updated: stats.updated,
        skipped: stats.skipped, failed: stats.failed,
        sequences, fastPath: stats.totals.fastPath !== 0,
        ...(checks.length ? { checks } : {}),
        ...(finalized ?? {}),
      };
      await this.tenant.query(council,
        `UPDATE imports.import_batch
            SET status=$2, stage='done', processed_at=now(), heartbeat_at=now(),
                summary = summary || $3::jsonb
          WHERE id=$1`, [batchId, status, JSON.stringify(summary)]);

      // ONE audit row for the whole load. A hundred thousand rows saying "a
      // migration inserted this" is a copy of the file, not an audit trail; the
      // per-row detail lives in imports.import_row, which is a better record.
      await this.auditSummary(council, b.created_by, batchId, summary);
      return summary;
    } catch (e: any) {
      /*
       * TWO KINDS OF FAILURE, and the queue must not confuse them.
       *
       * A REFUSAL is a decision about the file: an unbalanced opening trial
       * balance, a reporting-line cycle, a file with no header row. It will be
       * refused identically on every attempt. The load is enqueued with
       * `maxAttempts: 3`, so before this it went failed → queued → processing →
       * failed, three times — and the wizard, which polls, showed the refusal,
       * then showed the load apparently RUNNING AGAIN, then showed it again.
       * Somebody watching that waits for an outcome that has already happened,
       * and then has to wonder whether one of those attempts half-loaded the
       * file. Marked permanent, it stops on the first attempt.
       *
       * Anything else is the run breaking rather than the file being wrong — a
       * dropped connection, a lock timeout, a worker killed mid-chunk — and
       * those retry with backoff exactly as they always have, resuming from the
       * ledger rather than replaying.
       */
      const refused = isLoadRefusal(e);
      await this.tenant.query(council,
        `UPDATE imports.import_batch
            SET status='failed', stage=$3, error_message=$2, heartbeat_at=now(),
                summary = summary || $4::jsonb
          WHERE id=$1`,
        [batchId, String(e?.message || e).slice(0, 4000), refused ? 'refused' : 'failed',
         JSON.stringify(refused ? { refused: true } : {})]).catch(() => undefined);
      throw refused ? permanentFailure(e) : e;
    }
  }

  /** Parse the uploaded bytes and write one import_row per data line. */
  private async stage(council: string, batchId: string, b: BatchRow, loader: LoaderDefinition) {
    const parts = await this.tenant.query<{ content: string }>(council,
      `SELECT content FROM imports.import_chunk WHERE batch_id=$1 ORDER BY seq`, [batchId]);
    const text = parts.map((p) => p.content).join('');
    if (!text.trim()) throw new LoadRefusedError('The uploaded file was empty.');

    const delim = b.options?.delimiter || sniffDelimiter(text);
    const parsed = parseDelimited(text, delim);
    if (!parsed.headers.length) throw new LoadRefusedError('That file has no header row.');
    if (!parsed.rows.length) throw new LoadRefusedError('That file has a header but no data rows.');

    // column_mapping is { "<their header>": "<our field code>" }. An empty
    // mapping means "match by name", which is what a downloaded template gives.
    const mapping: Record<string, string> = b.column_mapping && Object.keys(b.column_mapping).length
      ? b.column_mapping
      : autoMap(parsed.headers, loader);

    const cols = parsed.headers.map((h, i) => ({ i, header: h, field: mapping[h] || mapping[String(i)] || null }));

    for (let start = 0; start < parsed.rows.length; start += STAGE_CHUNK) {
      const slice = parsed.rows.slice(start, start + STAGE_CHUNK);
      const nums: number[] = [], raws: string[] = [], mapped: string[] = [];
      slice.forEach((cells, k) => {
        const raw: Record<string, string> = {};
        const fields: Record<string, string> = {};
        for (const col of cols) {
          const v = cells[col.i] ?? '';
          raw[col.header || `column_${col.i + 1}`] = v;
          if (col.field) fields[col.field] = v;
        }
        nums.push(start + k + 1);
        raws.push(JSON.stringify(raw));
        mapped.push(JSON.stringify(fields));
      });
      await this.tenant.query(council,
        `INSERT INTO imports.import_row (batch_id, row_number, raw, mapped, status)
         SELECT $1, n, r::jsonb, m::jsonb, 'pending'
           FROM unnest($2::int[], $3::text[], $4::text[]) AS u(n, r, m)
         ON CONFLICT (batch_id, row_number) DO NOTHING`,
        [batchId, nums, raws, mapped]);
    }

    await this.tenant.query(council,
      `UPDATE imports.import_batch
          SET row_count=$2, rows_seen=$2, stage='validating', heartbeat_at=now(),
              column_mapping=$3::jsonb,
              summary = summary || $4::jsonb
        WHERE id=$1`,
      [batchId, parsed.rows.length, JSON.stringify(mapping),
       JSON.stringify({ delimiter: delim, headers: parsed.headers, raggedRows: parsed.raggedRows.slice(0, 50) })]);

    // The bytes were scaffolding; the rows are the record. Dropping them keeps a
    // council's database from carrying a second copy of every file it ever loaded.
    await this.tenant.query(council, `DELETE FROM imports.import_chunk WHERE batch_id=$1`, [batchId]);
  }

  /** Validate and (unless this is a dry run) apply, one chunk per transaction. */
  private async drain(council: string, batchId: string, b: BatchRow, loader: LoaderDefinition): Promise<BatchStats> {
    const stats: BatchStats = {
      seen: 0, valid: 0, inserted: 0, updated: 0, skipped: 0, failed: 0,
      touched: new Map(), totals: { fastPath: 0 },
    };
    const preview = b.mode === 'preview';
    const options = this.coerceOptions(b);
    // Documents are read, hashed, encrypted and stored one file at a time; a
    // thousand of them in one transaction is minutes with no progress written.
    const applyChunk = Math.max(1, Math.min(Number(loader.chunkSize || APPLY_CHUNK), APPLY_CHUNK));

    // Rows already decided by an earlier attempt are not re-decided. That is
    // what makes an interrupted load resumable rather than a half-written mess.
    let lastRow = 0;
    for (;;) {
      const pending = await this.tenant.query<any>(council,
        `SELECT id, row_number, mapped, raw FROM imports.import_row
          WHERE batch_id=$1 AND status='pending' AND row_number > $2
          ORDER BY row_number LIMIT $3`, [batchId, lastRow, applyChunk]);
      if (!pending.length) break;
      lastRow = pending[pending.length - 1].row_number;

      await this.tenant.withUser(council, b.created_by, async (c) => {
        // Long enough for a 1,000-row set-based write; short enough that a stuck
        // statement still lets go of its connection.
        await c.query(`SET LOCAL statement_timeout = '600s'`).catch(() => undefined);

        const artifacts: Array<[string, string, string, any]> = [];
        const claimed = new Map<string, string>();          // sequence code → highest value seen
        const flags = { fastPath: null as boolean | null };
        const secrets: Array<{ kind: string; rows: any[] }> = [];
        const ctx = this.context(council, b, batchId, c, preview, options, artifacts, claimed, flags, secrets);

        const prep = loader.prepare ? await loader.prepare(ctx) : undefined;

        // ---- validate ----------------------------------------------------
        let resolved: ResolvedRow[] = [];
        const errors: Array<{ id: string; line: number; message: string }> = [];
        const byLine = new Map<number, string>();
        for (const p of pending) {
          const line = p.row_number as number;
          byLine.set(line, p.id);
          const cells: Record<string, string> = {};
          for (const [k, v] of Object.entries(p.mapped || {})) cells[k] = mapValue(k, String(v ?? ''), options);
          const row: MappedRow = { line, cells, raw: p.raw || {} };
          if (!Object.values(cells).some((v) => String(v ?? '').trim() !== '')) {
            errors.push({ id: p.id, line, message: '__blank__' });     // skipped, not an error
            continue;
          }
          try {
            resolved.push(await loader.validate(ctx, row, prep));
          } catch (e: any) {
            errors.push({ id: p.id, line, message: errMsg(e) });
          }
        }
        stats.seen += pending.length;

        // ---- the same key twice in one file --------------------------------
        // Two rows carrying one natural key are not two records. Inserting both
        // would breach the unique constraint and abort the chunk; taking the
        // second silently would mean the operator never learns their extract has
        // duplicates in it. So the first wins and the second is reported.
        const dupes = dedupe(resolved);
        resolved = dupes.kept;
        for (const d of dupes.dropped) {
          const id = byLine.get(d.line);
          if (id) { errors.push({ id, line: d.line, message: d.message }); }
        }

        // ---- which of these keys does the register already hold? ----------
        const keys = resolved.map((r) => r.naturalKey).filter((k): k is string => !!k);
        const existing = keys.length ? await this.findExisting(ctx, loader, keys) : new Map<string, string>();

        // ---- apply (or, for a dry run, don't) -----------------------------
        let outcomes: ApplyOutcome[];
        if (preview) {
          outcomes = resolved.map((r) => ({
            line: r.line,
            action: (r.naturalKey && existing.has(r.naturalKey) ? 'update' : 'insert') as 'insert' | 'update',
            id: r.naturalKey ? existing.get(r.naturalKey) ?? null : null,
          }));
        } else {
          outcomes = await loader.apply(ctx, resolved, prep, existing);
        }

        // ---- write the verdicts ------------------------------------------
        const upd: Array<[string, string, string, string | null, string | null, string | null]> = [];
        for (const o of outcomes) {
          const rowId = byLine.get(o.line);
          if (!rowId) continue;
          const key = o.naturalKey !== undefined ? o.naturalKey : resolved.find((r) => r.line === o.line)?.naturalKey ?? null;
          // `error` is a verdict a loader can only reach by failing OUTSIDE the
          // database — the document loader, whose apply() reads a file that
          // validate() found a moment earlier and which may since have moved.
          // It gets exactly the treatment a validation failure gets, so a
          // half-loaded document set is downloadable, fixable and re-runnable
          // like any other partial load. No register loader returns it.
          const status = preview ? 'valid' : o.action === 'skip' ? 'skipped' : o.action === 'error' ? 'error' : 'applied';
          upd.push([rowId, status, o.action, key, o.id, o.note ?? null]);
          if (o.action === 'insert') stats.inserted++;
          else if (o.action === 'update') stats.updated++;
          else if (o.action === 'error') stats.failed++;
          else stats.skipped++;
        }
        stats.valid += resolved.length;

        // ---- facts a loader learned while validating ----------------------
        // Merged into the ledger row so `report` can read them back rather than
        // hold them in memory — which is what makes a dry run, a commit and a
        // resumed load say the same thing. See ResolvedRow.facts.
        const facts = resolved.filter((r) => r.facts && Object.keys(r.facts).length);
        if (facts.length) {
          const ids: string[] = [], payloads: string[] = [];
          for (const r of facts) {
            const id = byLine.get(r.line);
            if (!id) continue;
            ids.push(id); payloads.push(JSON.stringify(r.facts));
          }
          if (ids.length) {
            await c.query(
              `UPDATE imports.import_row r SET mapped = COALESCE(r.mapped,'{}'::jsonb) || u.f::jsonb
                 FROM unnest($1::uuid[], $2::text[]) AS u(id, f) WHERE r.id = u.id`, [ids, payloads]);
          }
        }

        for (const e of errors) {
          if (e.message === '__blank__') { upd.push([e.id, 'skipped', 'skip', null, null, 'Blank row']); stats.skipped++; }
          else { upd.push([e.id, 'error', 'error', null, null, e.message]); stats.failed++; }
        }

        if (upd.length) {
          await c.query(
            `UPDATE imports.import_row r
                SET status=u.st, action=u.act, natural_key=u.k, target_id=NULLIF(u.tid,'')::uuid,
                    error_message = CASE WHEN u.st='error' THEN u.msg ELSE NULL END,
                    target_table = $7
               FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
                    AS u(id, st, act, k, tid, msg)
              WHERE r.id = u.id`,
            [upd.map((u) => u[0]), upd.map((u) => u[1]), upd.map((u) => u[2]),
             upd.map((u) => u[3]), upd.map((u) => u[4] ?? ''), upd.map((u) => u[5]),
             loader.table ?? null]);
        }

        // ---- record what was written, so revert knows -------------------
        if (artifacts.length) {
          await c.query(
            `INSERT INTO imports.import_artifact (batch_id, entity, table_name, record_id, action, before_data)
             SELECT $1, $2, t, rid::uuid, act, NULLIF(bef,'')::jsonb
               FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS u(t, rid, act, bef)`,
            [batchId, loader.key, artifacts.map((a) => a[0]), artifacts.map((a) => a[1]),
             artifacts.map((a) => a[2]), artifacts.map((a) => a[3] ? JSON.stringify(a[3]) : '')]);
          for (const [table, id] of artifacts) {
            if (!stats.touched.has(table)) stats.touched.set(table, []);
            stats.touched.get(table)!.push(id);
          }
        }

        // ---- remember identifiers that came in from the file --------------
        for (const [code, value] of claimed) {
          await c.query(
            `INSERT INTO imports.import_batch_sequence (batch_id, sequence_code, max_value)
             VALUES ($1,$2,$3)
             ON CONFLICT (batch_id, sequence_code)
             DO UPDATE SET max_value = GREATEST(imports.import_batch_sequence.max_value, EXCLUDED.max_value)`,
            [batchId, code, value]);
        }

        await c.query(
          `UPDATE imports.import_batch
              SET applied_count=$2, inserted_count=$3, updated_count=$4, skipped_count=$5,
                  error_count=$6, stage=$7, heartbeat_at=now()
            WHERE id=$1`,
          [batchId, stats.inserted + stats.updated, stats.inserted, stats.updated,
           stats.skipped, stats.failed, preview ? 'validating' : 'applying']);

        if (flags.fastPath !== null) stats.totals.fastPath = flags.fastPath ? 1 : 0;

        // Inside the chunk's own transaction: a one-time password list must be
        // visible only if the accounts it describes were actually created.
        if (secrets.length) {
          for (const s of secrets) {
            const prior = (await c.query(
              `SELECT payload FROM imports.import_credential WHERE batch_id=$1 AND kind=$2`, [batchId, s.kind])).rows[0];
            const merged = [...(prior?.payload ?? []), ...s.rows];
            await c.query(
              `INSERT INTO imports.import_credential (batch_id, kind, payload, expires_at)
               VALUES ($1,$2,$3::jsonb, now() + ($4 || ' minutes')::interval)
               ON CONFLICT (batch_id, kind) DO UPDATE SET payload=EXCLUDED.payload, expires_at=EXCLUDED.expires_at`,
              [batchId, s.kind, JSON.stringify(merged), String(CREDENTIAL_TTL_MINUTES)]);
          }
        }
      });
    }
    return stats;
  }

  /**
   * The file-level choices, in one place.
   *
   * It used to be built inline in `drain` and as `{}` in `gate`, `report` and
   * `finalize`, which was harmless while the only choices were a date format and
   * a value map — neither of which those three use. It stopped being harmless
   * when a loader gained a choice they DO need: the document manifest's source
   * folder, without which `report` cannot say where the files it just counted
   * are going. One reader, so the four cannot disagree again.
   */
  private coerceOptions(b: BatchRow): CoerceOptions {
    return {
      dateFormat: b.options?.dateFormat || 'DMY',
      valueMap: b.options?.valueMap || {},
      sourceRoot: b.options?.sourceRoot || undefined,
    };
  }

  /** Build the context handed to a loader for one chunk. */
  private context(
    council: string, b: BatchRow, batchId: string, c: PoolClient, preview: boolean,
    options: CoerceOptions, artifacts: Array<[string, string, string, any]>, claimed: Map<string, string>,
    flags: { fastPath: boolean | null } = { fastPath: null },
    secrets: Array<{ kind: string; rows: any[] }> = [],
  ): LoaderContext {
    return {
      council, userId: b.created_by, c, batchId, preview, options,
      secret: (kind, rows) => { if (rows?.length) secrets.push({ kind, rows }); },
      record: (table, recordId, action, before) => { artifacts.push([table, recordId, action, before ?? null]); },
      seq: async (code) => (await c.query(`SELECT meta.next_sequence_value($1) AS n`, [code])).rows[0].n,
      claimSequence: (code, value) => {
        const v = String(value ?? '').trim();
        if (!v) return;
        const cur = claimed.get(code);
        // Compare on the numeric tail so 'A9' and 'A10' order correctly; the
        // database function does the authoritative shape check later.
        if (!cur || numericTail(v) > numericTail(cur)) claimed.set(code, v);
      },
      cell: (row, field) => String(row.cells[field] ?? '').trim(),
      fast: async (fn) => {
        // app.bulk_load is transaction-scoped and needs no privilege; it is what
        // stops the property→assessment auto-create even where replica role is
        // unavailable. session_replication_role is the speed half.
        await c.query(`SELECT set_config('app.bulk_load','on',true)`).catch(() => undefined);
        let suppressed = true;
        try { await c.query(`SET LOCAL session_replication_role = replica`); }
        catch { suppressed = false; this.log.warn('Bulk load could not suppress row triggers (not a superuser connection) — the load will be correct but slower.'); }
        flags.fastPath = flags.fastPath === false ? false : suppressed;
        try { await fn(); }
        finally {
          if (suppressed) await c.query(`SET LOCAL session_replication_role = DEFAULT`).catch(() => undefined);
          await c.query(`SELECT set_config('app.bulk_load','',true)`).catch(() => undefined);
        }
        return suppressed;
      },
    };
  }

  /** Which of these natural keys does the register already hold? One query for
   *  the whole chunk — a per-row lookup is what made the old loaders slow. */
  private async findExisting(ctx: LoaderContext, loader: LoaderDefinition, keys: string[]): Promise<Map<string, string>> {
    if (loader.findExisting) return loader.findExisting(ctx, keys);
    if (!loader.table || !loader.keyColumn) return new Map();
    const r = await ctx.c.query(
      `SELECT id, ${loader.keyColumn} AS k FROM ${loader.table} WHERE ${loader.keyColumn} = ANY($1::text[])`, [keys]);
    return new Map(r.rows.map((x: any) => [String(x.k), x.id as string]));
  }

  /** Advance every generator past the highest identifier the file supplied. */
  private async catchUpSequences(council: string, batchId: string) {
    const claims = await this.tenant.query<any>(council,
      `SELECT sequence_code, max_value FROM imports.import_batch_sequence WHERE batch_id=$1`, [batchId]);
    const out: Array<{ sequence: string; suppliedMax: string; nextValue: string }> = [];
    for (const cl of claims) {
      const r = await this.tenant.query<any>(council,
        `SELECT meta.advance_sequence_past($1,$2) AS n`, [cl.sequence_code, cl.max_value]);
      out.push({ sequence: cl.sequence_code, suppliedMax: cl.max_value, nextValue: String(r[0].n) });
    }
    if (out.length) await this.tenant.query(council, `UPDATE imports.import_batch SET stage='sequences' WHERE id=$1`, [batchId]);
    return out;
  }

  /**
   * Run the loader's whole-file refusal, if it has one.
   *
   * It runs in a DRY RUN as well as a commit, and it runs BEFORE the first row
   * is written, because the things a gate catches are the things that must
   * never be half-done: a trial balance whose debits do not equal its credits,
   * a reports-to cycle that would hang every approval in the product. The
   * message it throws is the one the operator reads.
   *
   * A gate raises `LoadRefusedError`, which stops the load on the FIRST attempt
   * — see the two-kinds-of-failure note in loader.types.ts. It is the gate's own
   * throw that decides, not the fact that the throw came from a gate: a gate
   * that queries the database can still hit a dropped connection, and that one
   * must retry like any other transient failure.
   */
  private async gate(council: string, batchId: string, b: BatchRow, loader: LoaderDefinition) {
    if (!loader.gate) return;
    await this.tenant.query(council, `UPDATE imports.import_batch SET stage='checking' WHERE id=$1`, [batchId]);
    const rows = await this.tenant.query<any>(council,
      `SELECT row_number, mapped, raw FROM imports.import_row WHERE batch_id=$1 ORDER BY row_number LIMIT $2`,
      [batchId, MAX_GATE_ROWS + 1]);
    if (rows.length > MAX_GATE_ROWS) {
      throw new LoadRefusedError(
        `${loader.label} is checked as a whole file before anything is written, and this file has more than ${MAX_GATE_ROWS.toLocaleString()} rows. Split it.`);
    }
    const options: CoerceOptions = this.coerceOptions(b);
    const mapped: MappedRow[] = rows.map((p) => {
      const cells: Record<string, string> = {};
      for (const [k, v] of Object.entries(p.mapped || {})) cells[k] = mapValue(k, String(v ?? ''), options);
      return { line: p.row_number as number, cells, raw: p.raw || {} };
    }).filter((r) => Object.values(r.cells).some((v) => String(v ?? '').trim() !== ''));

    await this.tenant.withUser(council, b.created_by, async (c) => {
      const ctx = this.context(council, b, batchId, c, b.mode === 'preview', options, [], new Map());
      await loader.gate!(ctx, mapped);
    });
  }

  /**
   * Cross-row findings, in a dry run as well as a commit. Reads the ledger, not
   * memory, so a resumed load reports exactly what a straight-through one does.
   */
  private async report(council: string, batchId: string, b: BatchRow, loader: LoaderDefinition, stats: BatchStats): Promise<LoaderCheck[]> {
    if (!loader.report) return [];
    try {
      return await this.tenant.withUser(council, b.created_by, async (c) => {
        const ctx = this.context(council, b, batchId, c, b.mode === 'preview', this.coerceOptions(b), [], new Map());
        const r = await loader.report!(ctx, stats);
        return r?.checks ?? [];
      });
    } catch (e: any) {
      // A report is commentary on a load that has already happened. It must
      // never turn a completed load into a failed one.
      this.log.warn(`report for batch ${batchId} failed: ${e?.message}`);
      return [{ key: 'report.failed', label: 'Post-load checks', state: 'warn',
                detail: `The cross-row checks for this dataset could not be run (${String(e?.message || e).slice(0, 200)}). The load itself is unaffected.` }];
    }
  }

  // =========================================================================
  //  One-time credentials — shown once, never on the ledger
  // =========================================================================
  /**
   * Park the one-time passwords a staff-login load generated.
   *
   * WHERE THEY DO NOT GO, and why. Not `import_batch.summary`, which is a
   * permanent record an operator can reopen next year and which is copied into
   * the audit log. Not `import_row`, which keeps the raw file. Not the audit
   * log. A migration ledger's whole value is that it is still there in six
   * months; that is precisely the wrong property for a list of passwords.
   *
   * WHERE THEY DO GO. imports.import_credential — one row, read exactly ONCE
   * (the read deletes it), and expired by the clock whether or not anybody
   * collects it. So the list is available to the administrator who ran the load
   * for as long as it takes them to print it, and after that it does not exist
   * anywhere, in any form, including in a backup taken tomorrow.
   */
  private async stashSecrets(council: string, batchId: string, secrets: Array<{ kind: string; rows: any[] }>) {
    if (!secrets.length) return;
    for (const s of secrets) {
      await this.tenant.query(council,
        `INSERT INTO imports.import_credential (batch_id, kind, payload, expires_at)
         VALUES ($1,$2,$3::jsonb, now() + ($4 || ' minutes')::interval)
         ON CONFLICT (batch_id, kind) DO UPDATE SET payload=EXCLUDED.payload, expires_at=EXCLUDED.expires_at`,
        [batchId, s.kind, JSON.stringify(s.rows), String(CREDENTIAL_TTL_MINUTES)]);
    }
  }

  /** Collect them. Once. The read is the delete. */
  async credentials(council: string, batchId: string) {
    MigrationBatchService.assertBatchId(batchId);
    await this.tenant.query(council, `DELETE FROM imports.import_credential WHERE expires_at < now()`).catch(() => undefined);
    const rows = await this.tenant.query<any>(council,
      `DELETE FROM imports.import_credential WHERE batch_id=$1 RETURNING kind, payload, created_at`, [batchId]);
    if (!rows.length) {
      return {
        batchId, available: false, items: [],
        note: 'There is nothing to collect. Either this load created no sign-ins, or the list has already been shown once — it is deleted the moment it is read, and it expires by itself, so it cannot be retrieved from the migration ledger afterwards. Reset the affected accounts in Administration → Users to issue new temporary passwords.',
      };
    }
    return {
      batchId, available: true,
      items: rows.flatMap((r) => (r.payload || []).map((x: any) => ({ ...x, kind: r.kind }))),
      note: 'Print or copy this now. It is gone from the system already — it was deleted as it was read, and it is not in the migration ledger, the batch summary or the audit log. Every account here must change its password at first sign-in.',
    };
  }

  private async finalize(council: string, batchId: string, b: BatchRow, loader: LoaderDefinition, stats: BatchStats) {
    if (!loader.finalize || b.mode === 'preview') return null;
    await this.tenant.query(council, `UPDATE imports.import_batch SET stage='finalising' WHERE id=$1`, [batchId]);
    // Rebuild the touched map from the ledger: the drain ran across many
    // transactions and a resumed run has touched rows it never held in memory.
    const touched = new Map<string, string[]>();
    for (const a of await this.tenant.query<any>(council,
      `SELECT table_name, array_agg(DISTINCT record_id)::text[] AS ids
         FROM imports.import_artifact WHERE batch_id=$1 GROUP BY table_name`, [batchId])) {
      touched.set(a.table_name, a.ids);
    }
    const totals = await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM((r.mapped->>'openingBalance')::numeric),0) AS opening
         FROM imports.import_row r WHERE r.batch_id=$1 AND r.action='insert'
           AND r.mapped ? 'openingBalance'
           AND (r.mapped->>'openingBalance') ~ '^-?[0-9.]+$'`, [batchId]).catch(() => [{ opening: 0 }]);
    return this.tenant.withUser(council, b.created_by, async (c) => {
      const ctx = this.context(council, b, batchId, c, false, this.coerceOptions(b), [], new Map());
      return loader.finalize!(ctx, { ...stats, touched, totals: { ...stats.totals, opening: Number(totals[0]?.opening || 0) } }, undefined);
    });
  }

  private async auditSummary(council: string, userId: string | null, batchId: string, summary: any) {
    await this.tenant.query(council,
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data)
       VALUES ('imports','import_batch',$1,'insert',$2,$3::jsonb)`,
      [batchId, userId, JSON.stringify(summary)]).catch((e) => this.log.warn(`audit summary failed: ${e.message}`));
  }

  // =========================================================================
  //  Revert
  // =========================================================================
  /**
   * Undo a load.
   *
   * WHAT IT DOES. Walks imports.import_artifact backwards: every record the
   * batch INSERTED is deleted, every record it UPDATED has the columns it
   * changed restored from the `before` snapshot. All of it in ONE transaction,
   * so a revert either happens or does not.
   *
   * WHAT IT WILL NOT DO, and why.
   *
   *  * It will not cascade. If anything created outside the batch now points at
   *    a record — an assessment attached to a migrated property, a service
   *    request raised against it, a receipt against a migrated debtor — the
   *    foreign key refuses the DELETE, the transaction rolls back, and the
   *    operator is told which register is holding on. Deleting the dependent
   *    work to make the undo succeed would destroy data nobody asked to lose.
   *  * It will not reverse a posted journal. A load that posted opening balances
   *    to the general ledger cannot be undone by deleting ledger entries: a
   *    ledger is not editable, it is reversible. Those batches refuse revert and
   *    say so, and the remedy is a reversing journal in Finance.
   *  * It will not undo a load that a LATER batch has since updated. The later
   *    batch's values would be silently replaced by this one's `before`
   *    snapshot. Revert the later batch first.
   *  * It cannot restore a record that has been erased under the privacy rules
   *    since the load, and does not try.
   *  * It does not restore sequences. A generator advanced past an imported
   *    number stays advanced — the numbers it skipped may already be printed on
   *    something, and rewinding a counter is how two records end up sharing one.
   */
  /** Build 50 (Changes v13): the operator has seen the results and keeps the load. */
  async acceptBatch(council: string, userId: string | null, batchId: string) {
    const b = await this.batch(council, batchId);
    if (b.mode === 'preview') throw new BadRequestException('A check wrote nothing, so there is nothing to accept. Load the file for real first.');
    if (b.reverted_at) throw new ConflictException('This load was rewound, so there is nothing to accept.');
    if (b.accepted_at) return { batchId, acceptedAt: b.accepted_at, already: true };
    if (!['completed', 'partially_completed'].includes(b.status)) throw new ConflictException(`This load is ${b.status}. It can be accepted once it has finished.`);
    const r = (await this.tenant.query<any>(council,
      `UPDATE imports.import_batch SET accepted_at = now(), accepted_by = $2 WHERE id = $1 AND accepted_at IS NULL AND reverted_at IS NULL RETURNING accepted_at`, [batchId, userId]))[0];
    return { batchId, acceptedAt: r?.accepted_at ?? null };
  }

  async revertBatch(council: string, userId: string | null, batchId: string) {
    const b = await this.batch(council, batchId);
    if (b.reverted_at) throw new ConflictException('This batch has already been reverted.');
    if (b.mode === 'preview') throw new BadRequestException('A dry run wrote nothing — there is nothing to revert.');
    /* Build 50: accepted is kept. */
    if (b.accepted_at) throw new ConflictException('This load was accepted, so it is part of the register now and is not rewound from here. Correct the records directly, or load a corrected file over them.');
    // The ledger retention has redacted this batch: import_artifact.before_data
    // was a copy of the values the load overwrote — a second copy of whatever
    // register was loaded — and it was destroyed on the stated window. Reverting
    // an UPDATE without it would write the redaction notice into the register,
    // which is worse than refusing, so this refuses and says why.
    if (b.ledger_redacted_at) {
      throw new ConflictException(
        'This load is past the migration ledger retention. The prior values a revert would restore were destroyed on '
        + new Date(b.ledger_redacted_at).toISOString().slice(0, 10)
        + ' because the ledger is not a permanent second copy of the register. Correct the records directly, or restore from a backup taken before the load.');
    }
    if (!['completed', 'partially_completed', 'failed'].includes(b.status)) {
      throw new ConflictException(`This batch is ${b.status}. Wait for it to finish, or resume it, before reverting.`);
    }
    const loader = this.loaders.require(b.target_entity);
    if (b.summary?.postedJournal) {
      throw new ConflictException(loader.revert?.blocked
        ?? `This load posted an opening journal to the general ledger (journal ${b.summary.postedJournal}). Ledger entries are never deleted — reverse the journal in Finance, then remove the records it created.`);
    }
    if (loader.revert?.blocked) throw new ConflictException(loader.revert.blocked);

    // A later batch touching the same record would have its work undone.
    const clash = (await this.tenant.query<any>(council,
      `SELECT DISTINCT later.table_name, count(*)::int AS n
         FROM imports.import_artifact a
         JOIN imports.import_artifact later
           ON later.table_name = a.table_name AND later.record_id = a.record_id AND later.batch_id <> a.batch_id
         JOIN imports.import_batch lb ON lb.id = later.batch_id AND lb.received_at > $2 AND lb.reverted_at IS NULL
        WHERE a.batch_id = $1
        GROUP BY later.table_name`, [batchId, (await this.tenant.query<any>(council, `SELECT received_at FROM imports.import_batch WHERE id=$1`, [batchId]))[0].received_at]))[0];
    if (clash) {
      throw new ConflictException(`A later import has since changed ${clash.n} of these ${clash.table_name} records. Revert that import first, or this one would quietly undo its work.`);
    }

    /* CLAIM the batch rather than announcing an intention to revert it.
     *
     * Every check above read the batch and then, separately, wrote 'reverting'.
     * Two operators pressing Undo at the same moment both read 'completed' and
     * both proceeded — and a revert DELETES ROWS, so the second one walks a list
     * of artifacts the first is in the middle of deleting. In practice they
     * mostly collide on row locks and the second finds nothing to delete, which
     * is precisely the kind of "mostly fine" that stops being fine on a bigger
     * dataset or a slower disk.
     *
     * One conditional UPDATE decides it instead: the transition to 'reverting'
     * only happens from a state that may be reverted, and whoever's UPDATE
     * changes the row is the one who does the work. Everybody else is told the
     * batch is already being reverted. */
    const claimed = await this.tenant.query<any>(council,
      `UPDATE imports.import_batch
          SET status='reverting', stage='reverting'
        WHERE id=$1 AND reverted_at IS NULL AND status = ANY($2::text[])
        RETURNING id`,
      [batchId, ['completed', 'partially_completed', 'failed']]);
    if (!claimed.length) {
      throw new ConflictException('This import is already being reverted, or has been. Refresh to see where it got to.');
    }
    try {
      const result = await this.tenant.withUser(council, userId, async (c) => {
        await c.query(`SET LOCAL statement_timeout = '600s'`).catch(() => undefined);
        const arts = (await c.query(
          `SELECT id, table_name, record_id, action, before_data FROM imports.import_artifact
            WHERE batch_id=$1 ORDER BY id DESC`, [batchId])).rows;
        let deleted = 0, restored = 0;
        const byTable: Record<string, number> = {};
        // Bytes that will need deleting AFTER this transaction commits. See
        // `removeRevertedFiles` for why not before, and why not at all until the
        // row is confirmed gone.
        const orphans: Array<{ table: string; storage: string; key: string }> = [];
        for (const a of arts) {
          if (!/^[a-z_]+\.[a-z_]+$/.test(a.table_name)) throw new BadRequestException(`Refusing to revert an unrecognised table name (${a.table_name}).`);
          if (a.action === 'insert') {
            try {
              // WHERE THE BYTES ARE, read from the row BEFORE the row that
              // points at them is deleted. A file whose row is gone is
              // unreachable and unfindable — there is nothing left that knows
              // which object belonged to it.
              const spec = EXTERNAL_COLUMNS.find((x) => x.table === a.table_name);
              let bytes: { storage: string; key: string } | null = null;
              if (spec) {
                const row = (await c.query(
                  `SELECT ${spec.external.storageCol} AS s, ${spec.external.keyCol} AS k FROM ${spec.table} WHERE id=$1`,
                  [a.record_id])).rows[0];
                if (row?.k && row.s && row.s !== 'database') bytes = { storage: String(row.s), key: String(row.k) };
              }
              const r = await c.query(`DELETE FROM ${a.table_name} WHERE id=$1`, [a.record_id]);
              deleted += r.rowCount ?? 0;
              byTable[a.table_name] = (byTable[a.table_name] ?? 0) + (r.rowCount ?? 0);
              // Only if the DELETE actually removed a row. A batch whose record
              // somebody has already deleted by hand must not take a file with
              // it: the object may since have been re-pointed at by another row.
              if (bytes && (r.rowCount ?? 0) > 0) orphans.push({ table: a.table_name, ...bytes });
            } catch (e: any) {
              if (e?.code === '23503') {
                throw new ConflictException(
                  `This load cannot be reverted: something created since now depends on it — ${describeFk(e)}. ` +
                  `Remove or reassign that work first. Nothing has been changed.`);
              }
              throw e;
            }
          } else if (a.before_data) {
            const cols = Object.keys(a.before_data);
            if (!cols.length) continue;
            if (!cols.every((k) => /^[a-z_][a-z0-9_]*$/.test(k))) throw new BadRequestException('Refusing to restore an unrecognised column name.');
            const sets = cols.map((k, i) => `${k}=$${i + 2}`).join(', ');
            const r = await c.query(`UPDATE ${a.table_name} SET ${sets} WHERE id=$1`, [a.record_id, ...cols.map((k) => a.before_data[k])]);
            restored += r.rowCount ?? 0;
            byTable[a.table_name] = (byTable[a.table_name] ?? 0) + (r.rowCount ?? 0);
          }
        }
        await c.query(`UPDATE imports.import_row SET status='reverted' WHERE batch_id=$1 AND status='applied'`, [batchId]);
        await c.query(`DELETE FROM imports.import_artifact WHERE batch_id=$1`, [batchId]);
        await c.query(
          /* opening_journal_id is cleared here and nowhere else. A reverted batch
             may legitimately be loaded again, and the marker exists to stop a
             SECOND posting of the same opening balance, not to stop a reload
             after the first one has been undone. See migration 0263. */
          `UPDATE imports.import_batch
              SET status='reverted', stage='reverted', reverted_at=now(), reverted_by=$2,
                  opening_journal_id=NULL,
                  summary = summary || $3::jsonb
            WHERE id=$1`,
          [batchId, userId, JSON.stringify({ revert: { deleted, restored, byTable } })]);
        return { batchId, deleted, restored, byTable, orphans };
      });
      // The transaction has COMMITTED. Only now are the files deleted — see
      // removeRevertedFiles.
      const { orphans, ...summary } = result as any;
      const filesDeleted = await this.removeRevertedFiles(council, orphans as any[]);
      if (filesDeleted.attempted) {
        summary.filesDeleted = filesDeleted.deleted;
        summary.filesKept = filesDeleted.kept;
        await this.tenant.query(council,
          `UPDATE imports.import_batch SET summary = summary || $2::jsonb WHERE id=$1`,
          [batchId, JSON.stringify({ revert: { ...summary } })]).catch(() => undefined);
      }
      await this.auditSummary(council, userId, batchId, { reverted: summary });
      return summary;
    } catch (e) {
      await this.tenant.query(council,
        `UPDATE imports.import_batch SET status='completed', stage='done' WHERE id=$1 AND status='reverting'`, [batchId]).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Delete the BYTES a reverted batch's rows pointed at.
   *
   * Reverting a register load deletes rows. Reverting a DOCUMENT load has to
   * delete files as well, or undoing a mistaken import of four hundred thousand
   * scans leaves four hundred thousand objects on the council's share that
   * nothing in the database knows about and nothing will ever clean up. Three
   * rules, and each one is there because the opposite is a way to lose a
   * council's documents:
   *
   *  1. AFTER THE COMMIT, NEVER DURING. The revert runs in one transaction and
   *     that transaction can still roll back at the very last artifact — a
   *     foreign key from work created since, which is exactly the case revert is
   *     designed to refuse. Deleting a file inside the transaction would destroy
   *     bytes whose row then came back. Everything is collected during, and
   *     nothing is deleted until the database has said yes.
   *
   *  2. ONLY WHAT THE BATCH CREATED, AND ONLY IF IT REALLY WENT. Rows the batch
   *     INSERTED, whose DELETE actually removed a row. A row the batch merely
   *     updated keeps its file: the revert restored the row to values that point
   *     AT that file.
   *
   *  3. VERIFY FIRST. Immediately before unlinking, the store key is looked up
   *     again across the table it came from. If ANY row still references it —
   *     a later import that reused the object, an attachment copied by some
   *     future feature — the file stays and is counted as kept. The cost of a
   *     wrong delete is a document that no longer exists; the cost of a wrong
   *     keep is a few kilobytes.
   *
   * Best-effort by design after that: the rows are already gone, so a share that
   * has gone offline must not turn a completed revert into a failed one. What is
   * left behind is an orphan, which is precisely what the attachment consistency
   * check exists to find.
   */
  private async removeRevertedFiles(council: string, orphans: Array<{ table: string; storage: string; key: string }>): Promise<{ attempted: number; deleted: number; kept: number }> {
    if (!orphans?.length) return { attempted: 0, deleted: 0, kept: 0 };
    let deleted = 0, kept = 0;
    for (const o of orphans) {
      const spec = EXTERNAL_COLUMNS.find((x) => x.table === o.table);
      if (!spec) { kept++; continue; }
      try {
        const still = (await this.tenant.query<any>(council,
          `SELECT 1 FROM ${spec.table} WHERE ${spec.external.keyCol} = $1 LIMIT 1`, [o.key]))[0];
        if (still) { kept++; continue; }
        await this.storage.remove(o.storage, o.key);
        deleted++;
      } catch (e: any) {
        kept++;
        this.log.warn(`Revert could not remove the stored file ${o.key}: ${e?.message}. The row is gone; the object is now an orphan and the attachment consistency check will list it.`);
      }
    }
    return { attempted: orphans.length, deleted, kept };
  }

  // =========================================================================
  //  The inline path — the same loaders, run synchronously
  // =========================================================================
  /**
   * Run a loader over rows already in memory, in one transaction, and return the
   * counts-and-reconciliation shape the wizard's older endpoints promise.
   *
   * This exists so there is exactly ONE implementation of every dataset. The
   * queued path and the row-POST path differ in how the rows arrive and how
   * progress is reported, not in what a row means — and two implementations of
   * "what a rate assessment row means" is how the wizard came to mint fresh
   * assessment numbers while the command-line loader preserved them.
   *
   * Intended for small loads (a few thousand rows). Anything larger should go
   * through a batch, which is what the wizard now does.
   */
  async runInline(council: string, userId: string | null, entity: string,
                  rows: Array<Record<string, any>>, preview: boolean, options: CoerceOptions = {}) {
    const loader = await this.loaders.full(council, entity);
    const data = (rows || []).filter((r) => r && Object.values(r).some((v) => v !== null && v !== undefined && String(v).trim() !== ''));

    // A ledger row even for the inline path: per-row errors that survive the
    // request are the whole point, and an operator should not have to care which
    // door the load came through.
    const batchId = (await this.tenant.query<{ id: string }>(council,
      `INSERT INTO imports.import_batch (jurisdiction, kind, target_entity, mode, status, stage, row_count, rows_seen, upload_complete, created_by)
       VALUES ('NSW','dataset',$1,$2,'processing','applying',$3,$3,true,$4) RETURNING id`,
      [loader.key, preview ? 'preview' : 'commit', data.length, userId]))[0].id;

    const errors: Array<{ row: number; message: string }> = [];
    const stats: BatchStats = { seen: data.length, valid: 0, inserted: 0, updated: 0, skipped: 0, failed: 0, touched: new Map(), totals: { fastPath: 0 } };
    const artifacts: Array<[string, string, string, any]> = [];
    const claimed = new Map<string, string>();
    const flags = { fastPath: null as boolean | null };
    const secrets: Array<{ kind: string; rows: any[] }> = [];
    let finalized: any = null;
    let checks: LoaderCheck[] = [];
    let willInsert = 0, willUpdate = 0;

    const bRow: BatchRow = {
      id: batchId, target_entity: loader.key, mode: preview ? 'preview' : 'commit', status: 'processing',
      stage: 'applying', column_mapping: {}, options: {}, source_file_name: null, created_by: userId,
      upload_complete: true, summary: {}, row_count: data.length, reverted_at: null,
      ledger_redacted_at: null,
    };

    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(`SET LOCAL statement_timeout = '600s'`).catch(() => undefined);
      const ctx = this.context(council, bRow, batchId, c, preview, options, artifacts, claimed, flags, secrets);

      // The same whole-file refusal the batch path runs, before anything else.
      if (loader.gate) {
        await loader.gate(ctx, data.map((r, i) => {
          const cells: Record<string, string> = {};
          for (const [k, v] of Object.entries(r)) cells[k] = mapValue(k, v == null ? '' : String(v), options);
          return { line: i + 1, cells, raw: cells };
        }));
      }

      const prep = loader.prepare ? await loader.prepare(ctx) : undefined;

      let resolved: ResolvedRow[] = [];
      const rowIds = new Map<number, string>();
      for (let i = 0; i < data.length; i++) {
        const line = i + 1;
        const cells: Record<string, string> = {};
        for (const [k, v] of Object.entries(data[i])) cells[k] = mapValue(k, v == null ? '' : String(v), options);
        const id = (await c.query(
          `INSERT INTO imports.import_row (batch_id, row_number, raw, mapped, status) VALUES ($1,$2,$3::jsonb,$3::jsonb,'pending') RETURNING id`,
          [batchId, line, JSON.stringify(cells)])).rows[0].id;
        rowIds.set(line, id);
        try { resolved.push(await loader.validate(ctx, { line, cells, raw: cells }, prep)); }
        catch (e: any) {
          errors.push({ row: line, message: errMsg(e) });
          stats.failed++;
          await c.query(`UPDATE imports.import_row SET status='error', action='error', error_message=$2 WHERE id=$1`, [id, errMsg(e)]);
        }
      }
      const dupes = dedupe(resolved);
      resolved = dupes.kept;
      for (const d of dupes.dropped) {
        errors.push({ row: d.line, message: d.message });
        stats.failed++;
        const id = rowIds.get(d.line);
        if (id) await c.query(`UPDATE imports.import_row SET status='error', action='error', error_message=$2 WHERE id=$1`, [id, d.message]);
      }
      stats.valid = resolved.length;

      // Facts validate() learned, onto the ledger — the same contract the batch
      // path honours, so `report` reads one thing whichever door the load came
      // through. See ResolvedRow.facts.
      for (const r of resolved) {
        if (!r.facts || !Object.keys(r.facts).length) continue;
        const id = rowIds.get(r.line);
        if (id) await c.query(`UPDATE imports.import_row SET mapped = COALESCE(mapped,'{}'::jsonb) || $2::jsonb WHERE id=$1`, [id, JSON.stringify(r.facts)]);
      }

      const keys = resolved.map((r) => r.naturalKey).filter((k): k is string => !!k);
      const existing = keys.length ? await this.findExisting(ctx, loader, keys) : new Map<string, string>();

      if (!preview) {
        const outcomes = await loader.apply(ctx, resolved, prep, existing);
        for (const o of outcomes) {
          if (o.action === 'insert') stats.inserted++;
          else if (o.action === 'update') stats.updated++;
          // Same verdict the batch path gives it — see the note there. A loader
          // whose apply() reaches outside the database can fail one row.
          else if (o.action === 'error') { stats.failed++; errors.push({ row: o.line, message: o.note || 'Failed' }); }
          else stats.skipped++;
          const id = rowIds.get(o.line);
          if (id) {
            await c.query(
              `UPDATE imports.import_row SET status=$2, action=$3, natural_key=$4, target_id=$5, target_table=$6,
                      error_message = CASE WHEN $2='error' THEN $7 ELSE NULL END
                WHERE id=$1`,
              [id, o.action === 'skip' ? 'skipped' : o.action === 'error' ? 'error' : 'applied', o.action,
               o.naturalKey !== undefined ? o.naturalKey : resolved.find((r) => r.line === o.line)?.naturalKey ?? null,
               o.id, loader.table ?? null, o.note ?? null]);
          }
        }
        if (artifacts.length) {
          await c.query(
            `INSERT INTO imports.import_artifact (batch_id, entity, table_name, record_id, action, before_data)
             SELECT $1,$2,t,rid::uuid,act,NULLIF(bef,'')::jsonb
               FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS u(t,rid,act,bef)`,
            [batchId, loader.key, artifacts.map((a) => a[0]), artifacts.map((a) => a[1]),
             artifacts.map((a) => a[2]), artifacts.map((a) => a[3] ? JSON.stringify(a[3]) : '')]);
          for (const [table, id] of artifacts) {
            if (!stats.touched.has(table)) stats.touched.set(table, []);
            stats.touched.get(table)!.push(id);
          }
        }
        for (const [code, value] of claimed) {
          await c.query(
            `INSERT INTO imports.import_batch_sequence (batch_id, sequence_code, max_value) VALUES ($1,$2,$3)
             ON CONFLICT (batch_id, sequence_code) DO UPDATE SET max_value = GREATEST(imports.import_batch_sequence.max_value, EXCLUDED.max_value)`,
            [batchId, code, value]);
        }
        if (loader.finalize) finalized = await loader.finalize(ctx, stats, prep);
      } else {
        for (const r of resolved) {
          const isUpdate = !!(r.naturalKey && existing.has(r.naturalKey));
          if (isUpdate) willUpdate++; else willInsert++;
          const id = rowIds.get(r.line);
          if (id) await c.query(`UPDATE imports.import_row SET status='valid', action=$2, natural_key=$3 WHERE id=$1`,
            [id, isUpdate ? 'update' : 'insert', r.naturalKey]);
        }
        finalized = loader.finalize ? await this.previewNote(council, loader, resolved, existing) : null;
      }
      if (loader.report) {
        try { checks = (await loader.report(ctx, stats))?.checks ?? []; }
        catch (e: any) { this.log.warn(`report for batch ${batchId} failed: ${e?.message}`); }
      }
    });

    await this.stashSecrets(council, batchId, secrets);
    errors.sort((a, b) => a.row - b.row);
    const sequences = preview ? [] : await this.catchUpSequences(council, batchId);
    const summary = {
      entity: loader.key, mode: preview ? 'preview' : 'commit',
      seen: stats.seen, inserted: stats.inserted, updated: stats.updated, skipped: stats.skipped, failed: stats.failed,
      sequences, fastPath: flags.fastPath,
      ...(checks.length ? { checks } : {}),
      ...(finalized ?? {}),
    };
    await this.tenant.query(council,
      `UPDATE imports.import_batch SET status=$2, stage='done', processed_at=now(),
              applied_count=$3, inserted_count=$4, updated_count=$5, skipped_count=$6, error_count=$7,
              summary = summary || $8::jsonb
        WHERE id=$1`,
      [batchId, stats.failed ? 'partially_completed' : 'completed', stats.inserted + stats.updated,
       stats.inserted, stats.updated, stats.skipped, stats.failed, JSON.stringify(summary)]);

    // The response shape the wizard has always had, plus the batch id so an
    // operator can come back to the per-row detail.
    const reconciliation = (finalized as any)?.reconciliation ?? null;
    const credentials = secrets.length ? { available: true, collectAt: `/api/migration/batches/${batchId}/credentials` } : undefined;
    return preview
      ? { entity: loader.key, batchId, total: data.length, valid: stats.valid,
          // `willInsert` used to report stats.inserted, which a preview never
          // increments — so a dry run always promised zero and the commit that
          // followed inserted rows nobody had been shown. It is now what the
          // preview actually decided: the rows whose natural key the register
          // does not already hold.
          willInsert, willUpdate,
          errors, reconciliation, checks }
      : { entity: loader.key, batchId, total: data.length, created: stats.inserted, updated: stats.updated,
          skipped: stats.skipped, failed: errors.length, errors, sequences,
          postedJournal: (finalized as any)?.postedJournal ?? null,
          reconciliation, checks, credentials };
  }

  /** Preview-mode reconciliation note, produced without writing anything. */
  private async previewNote(council: string, loader: LoaderDefinition, resolved: ResolvedRow[], existing: Map<string, string>) {
    const isNew = (r: ResolvedRow) => !r.naturalKey || !existing.has(r.naturalKey);
    const willInsert = resolved.filter(isNew).length;
    const willUpdate = resolved.length - willInsert;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const sum = (pick: (d: any) => any) => r2(resolved.reduce((t, r) => t + (isNew(r) ? Number(pick(r.data) ?? 0) : 0), 0));

    // Only rows the load would INSERT move a balance: a re-run corrects a name
    // or a category and leaves the ledger alone, and a preview that counted
    // matched rows would promise a journal the commit is never going to post.
    const opening = sum((d) => d.opening);
    const cost = sum((d) => d.cost);
    const accumulatedDepreciation = sum((d) => d.accum);
    const carrying = r2(cost - accumulatedDepreciation);
    const willPost = opening || carrying;

    const note = loader.tiesToAccount
      ? `${resolved.length} row(s): ${willInsert} new, ${willUpdate} matched by ${loader.naturalKey.label} and updated. `
        + `$${willPost.toFixed(2)} on the new rows will post to control account ${loader.tiesToAccount}. `
        + `Rows matched on their ${loader.naturalKey.label} do not move a balance — changing an opening balance after go-live is an adjusting journal, not an import.`
      : `${resolved.length} row(s): ${willInsert} new, ${willUpdate} matched by ${loader.naturalKey.label} and updated.`;
    return {
      reconciliation: {
        willPost, tiesToAccount: loader.tiesToAccount ?? null, willInsert, willUpdate,
        ...(opening ? { openingLoaded: opening } : {}),
        ...(cost ? { cost, accumulatedDepreciation, carrying } : {}),
        note,
      },
    };
  }

  // =========================================================================
  /**
   * A batch id is a uuid, and every route here takes one straight off the URL.
   * Without this check the string went to PostgreSQL, which refused to parse it,
   * which the exception filter turned into a 500 — so an ordinary typo looked
   * like the server falling over, and a prober could tell which routes reach the
   * database from which ones do not. Answer "no such batch" instead: it is true,
   * and it is the same answer a well-formed but absent id gets.
   */
  static assertBatchId(id: string): string {
    if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(String(id ?? ''))) {
      throw new NotFoundException('No such import batch.');
    }
    return id;
  }

  /** Which dataset a batch is loading. What the permission check needs, without
   *  making the caller read the whole row. Null when there is no such batch. */
  async entityOf(council: string, batchId: string): Promise<string | null> {
    MigrationBatchService.assertBatchId(batchId);
    const r = (await this.tenant.query<{ e: string }>(council,
      `SELECT target_entity AS e FROM imports.import_batch WHERE id=$1`, [batchId]))[0];
    return r?.e ?? null;
  }

  private async batch(council: string, batchId: string): Promise<BatchRow> {
    MigrationBatchService.assertBatchId(batchId);
    const r = (await this.tenant.query<BatchRow>(council,
      `SELECT id, target_entity, mode, status, stage, column_mapping, options, source_file_name,
              created_by, upload_complete, summary, row_count, reverted_at, ledger_redacted_at, accepted_at
         FROM imports.import_batch WHERE id=$1`, [batchId]))[0];
    if (!r) throw new NotFoundException('No such import batch.');
    if (!r.target_entity) throw new BadRequestException('That batch is a title-particulars import, not a dataset load.');
    return r;
  }
}

// ---------------------------------------------------------------------------
function errMsg(e: any): string {
  return String(e?.response?.errors?.join('; ') || e?.response?.message || e?.message || 'Failed');
}

/** Turn a foreign-key violation into a sentence about registers, not constraints. */
function describeFk(e: any): string {
  const table = e?.table || 'another record';
  const detail = String(e?.detail || '');
  const m = /table "([^"]+)"/.exec(detail);
  return m ? `a record in ${m[1]}` : `a record in ${table}`;
}

/** Keep the first row for each natural key; report the rest. Rows with no key
 *  are all kept — an entity whose loader mints its identifier has nothing to
 *  collide on, and saying "duplicate" of two blanks would be nonsense. */
function dedupe(rows: ResolvedRow[]): { kept: ResolvedRow[]; dropped: Array<{ line: number; message: string }> } {
  const seen = new Map<string, number>();
  const kept: ResolvedRow[] = [];
  const dropped: Array<{ line: number; message: string }> = [];
  for (const r of rows) {
    if (!r.naturalKey) { kept.push(r); continue; }
    const first = seen.get(r.naturalKey);
    if (first !== undefined) {
      dropped.push({ line: r.line, message: `"${r.naturalKey}" also appears on row ${first} of this file — a row was skipped rather than loaded twice` });
      continue;
    }
    seen.set(r.naturalKey, r.line);
    kept.push(r);
  }
  return { kept, dropped };
}

/** The numeric tail of an identifier, for ordering 'A9' before 'A10'. */
function numericTail(v: string): number {
  const m = /(\d+)\s*$/.exec(String(v));
  return m ? Number(m[1]) : 0;
}

/** Match their column headers onto our field codes by name. Exactly what the
 *  wizard did in the browser, moved to where the field list actually lives. */
function autoMap(headers: string[], loader: LoaderDefinition): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of headers) {
    const hit = matchField(h, loader);
    if (hit) out[h] = hit.code;
  }
  return out;
}

/** Match one of their headings onto one of our fields: code, then label, then
 *  the declared aliases — in that order, so an alias can never steal a heading
 *  that names one of our fields outright. */
export function matchField(header: string, loader: LoaderDefinition) {
  const norm = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = norm(header);
  if (!h) return undefined;
  return loader.fields.find((f) => norm(f.code) === h)
      ?? loader.fields.find((f) => norm(f.label) === h)
      ?? loader.fields.find((f) => (f.aliases ?? []).some((a) => norm(a) === h));
}
