import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { appendFile, readFile, readdir, rename, rm, stat, truncate, writeFile } from 'fs/promises';
import { join } from 'path';
import { TenantService } from '../../database/tenant.service';
import { JobService, permanentFailure } from '../../jobs/job.service';
import { JobRegistry } from '../../jobs/job.registry';
import { AttachmentStorageService } from '../../storage/attachment-storage.service';
import { csvCell, parseDelimited } from '../../migration/csv';
import { APP_BUILD } from '../../version';
import {
  EXPORT_ID_RE, ExportRefusedError, ExportRoot, STATE_FILE,
  exportRoots, newExportId, openExportDir, requireExportRoot, resolveInsideExport,
} from './export-destination';
import { claimUniquePath, documentSegments } from './export-paths';
import { RECORD_COLUMNS, RecordColumn, UNDECIDED_COLUMNS } from '../../storage/attachment-columns';

/* =============================================================================
 * RecordsExportService — THE EDRMS ON-RAMP, AND THE DISASTER-RECOVERY COPY.
 *
 * -----------------------------------------------------------------------------
 * WHY THIS EXISTS BEFORE ANY EDRMS ADAPTER DOES
 * -----------------------------------------------------------------------------
 * Most NSW councils already run an EDRMS. LGERP's built-in repository is for the
 * ones that do not, and for THEM it must not become a trap: the day they buy
 * Content Manager, moving twenty years of documents into it has to be an
 * operation rather than a project.
 *
 * The instinct is to write an adapter. That is the wrong first move, for a
 * reason that is about the market rather than about code: EVERY EDRMS ON THE
 * MARKET ALREADY HAS A BULK LOADER THAT EATS A DELIMITED INDEX PLUS FILES ON
 * DISK — Content Manager's DataPort, and the equivalents in Objective,
 * TechnologyOne and RecordPoint. A council can therefore migrate to ANY of them,
 * including products we have never seen, using their own vendor's supported tool
 * run by their own records consultant. An adapter we cannot test offline against
 * a product we do not have would be a worse answer honestly described, and a
 * much worse one dishonestly described.
 *
 * It is also the disaster-recovery answer. An export is a self-describing copy
 * of the corpus that does not need LGERP to read: a folder of ordinary files in
 * a human tree, an index, and a checksum for every one of them.
 *
 * -----------------------------------------------------------------------------
 * EXPORT IS IMPORT, REVERSED — WHICH IS WHY THE SHAPE IS ALREADY DECIDED
 * -----------------------------------------------------------------------------
 * Migration dataset 18 (migration/loaders.ts, migration/document-source.ts)
 * reads a folder of files plus an index CSV naming what each file belongs to.
 * This writes exactly that shape, with the records metadata columns appended. So
 * the strongest available proof that the shape is right is not an assertion
 * about a schema: it is that an export can be fed back through the importer and
 * produce the same documents. db/recordsexporttest.js does precisely that.
 *
 * -----------------------------------------------------------------------------
 * FOUR THINGS THAT ARE EASY TO GET WRONG, AND WHAT EACH ONE COSTS
 * -----------------------------------------------------------------------------
 * 1. DECRYPT ON THE WAY OUT. Objects at rest may carry the `LGB1` envelope
 *    (storage/blob-crypto.ts). An EDRMS ingest reading a share directly would
 *    take the ciphertext and file it as a PDF — and this codebase has ALREADY
 *    made that exact mistake once, where a public noticeboard endpoint served
 *    ciphertext as a JPEG. So the export writes plaintext. The consequence is
 *    stated everywhere a person can see it: the destination folder is a SECURE
 *    STAGING AREA, not a repository, and it is purged after the load.
 *
 * 2. READS FOLLOW THE ROW, NOT THE CONFIGURATION. Bytes may be in the database,
 *    on a share or in a bucket, per row, because a council can be half way
 *    through a relocation. Every read goes through AttachmentStorageService with
 *    the row's own `storage` / `storage_key`, exactly as an officer's download
 *    does. An export that used the CURRENT setting would be complete only on a
 *    council that had never changed it.
 *
 * 3. VERIFY WHAT WAS WRITTEN. The file is read back off the disk and hashed
 *    after it is written. An export that silently wrote a truncated file is the
 *    worst outcome available here — worse than failing, because the council
 *    would discover it years later inside their EDRMS, with the original gone.
 *
 * 4. PER-ROW ERRORS, NEVER A WHOLE-RUN ABORT. A missing object, an unreadable
 *    one, a row nobody ever described: each is one line on a downloadable
 *    failure list and the other four hundred thousand documents carry on. This
 *    is the same bargain the importer makes, for the same reason.
 *
 * -----------------------------------------------------------------------------
 * WHERE THE RUN STATE LIVES, AND WHY IT IS NOT A TABLE
 * -----------------------------------------------------------------------------
 * Everything about a run — its scope, its counts, its cursor, the byte lengths
 * of the files it has appended to — is in `_lgerp-export.json` INSIDE the export
 * folder, and the durable scheduling is an ordinary `platform.job`.
 *
 * That is not squeamishness about migrations. It is the property that makes the
 * export a disaster-recovery artefact: the folder describes itself completely,
 * so a council holding the folder and no LGERP can still tell what it is, when
 * it was taken, which build wrote it, what is in it and what failed. A run
 * record in a table the council no longer has would be exactly the wrong place
 * for that. It also means an export folder that is copied to a different machine
 * arrives complete.
 *
 * The trade is real and worth naming: there is no cross-destination list of runs
 * in SQL, so `list()` reads the declared roots. That is bounded by the number of
 * export folders an operator has made, which is small.
 *
 * `partially_completed` is TERMINAL. A poller that treats it as still running
 * hangs for ever on the NORMAL outcome of a real corpus — one that had a row
 * nobody had described. That bug has been made in this codebase before; the
 * progress response therefore ships `finished` and `terminalStatuses` rather
 * than leaving a client to keep its own copy of the list.
 * ===========================================================================*/

const QUEUE = 'records.export';

/** How many documents are read, written and verified between state flushes. A
 *  flush is one small file rewrite; 25 keeps a resume cheap without making the
 *  state file the thing the export spends its time on. */
const BATCH = Number(process.env.RECORDS_EXPORT_BATCH ?? 25);

/** How many rows are fetched from the database at a time. Metadata only — the
 *  bytes are fetched per row, so a chunk of a hundred 60 MB TIFFs is never held
 *  in memory at once. */
const PAGE = 200;

/**
 * HOW LONG A RUN'S CLAIM ON ITS OWN FOLDER IS BELIEVED.
 *
 * The queue's reaper returns a job to 'queued' when it has been 'running' for
 * longer than JOB_STALE_MS (five minutes by default) — it cannot tell a worker
 * that died from a worker that is simply slow, and an export of a real corpus
 * takes hours. Without something here, the reaper would re-queue a HEALTHY
 * export and a second worker would start appending to the same index.csv and
 * truncating it under the first one.
 *
 * So the folder carries its own claim: `lockedBy` and `lockedAt` in the state
 * file, refreshed as the run works. A second runner that finds a FRESH claim
 * held by somebody else stands down; one that finds a stale claim takes over,
 * which is the genuine "the worker died" case.
 *
 * Deliberately SHORTER than JOB_STALE_MS. If it were longer, the re-queued job
 * of a worker that really did die would stand down, be marked done, and the
 * export would sit at 'running' until a person pressed Resume.
 */
const LOCK_MS = Number(process.env.RECORDS_EXPORT_LOCK_MS ?? 240_000);

/** How long a run may go without writing its state file. A batch of 25 very
 *  large files from a slow bucket can take minutes, and a claim that is only
 *  refreshed at a batch boundary would look dead in the middle of working. */
const TOUCH_MS = Number(process.env.RECORDS_EXPORT_TOUCH_MS ?? 15_000);

/** Above this many files the per-file checksum list is left out of manifest.json
 *  and lives only in `checksums.sha256` beside it. A manifest is something a
 *  person opens; a 400,000-entry JSON array is not. */
const MANIFEST_CHECKSUM_LIMIT = Number(process.env.RECORDS_EXPORT_MANIFEST_CHECKSUMS ?? 5000);

export const INDEX_FILE = 'index.csv';
export const ERRORS_FILE = 'errors.csv';
export const CHECKSUM_FILE = 'checksums.sha256';
export const MANIFEST_FILE = 'manifest.json';

/**
 * THE INDEX SCHEMA. The first seven columns are dataset 18's manifest, in its
 * own field order and under its own labels, so an export maps onto the importer
 * with no mapping step at all. Everything after them is the records metadata
 * that migration/0214 exists to carry — the columns an EDRMS actually asks for.
 *
 * Changing an early heading breaks the round trip; the test that feeds an export
 * back through the importer is what notices.
 */
export const INDEX_COLUMNS = [
  'File Path', 'Record Type', 'Record Number', 'Document Title', 'Document Type', 'Document Date', 'Source System',
  'Register', 'Author', 'Record Class', 'Disposal Class', 'Security Marking', 'External Container',
  /**
   * WHAT THE COUNCIL'S EDRMS CALLS THIS KIND OF RECORD.
   *
   * Beside 'External Container' because they are one decision asked once (0219,
   * and 0234's header says it again): a capture adapter needs the record type
   * and the container TOGETHER — "file this as a Development Application File,
   * in container DA-2026/0001" — and one without the other is half an
   * instruction.
   *
   * 0234 put `edrms_record_type` on the document precisely so that the export
   * would carry it, in its own words: "a council with Content Manager therefore
   * had half the answer on the document and half somewhere else, and the export
   * walks the document." The column was added, the capture wrote it, the backfill
   * filled it — and the export did not emit it, so the answer was still in two
   * places and the half that mattered was still on a configuration screen. A
   * council loading this folder into Content Manager would have had to re-derive
   * the record type for every document, from a mapping table LGERP holds and the
   * EDRMS does not.
   *
   * Appended rather than inserted among the first seven: those are dataset 18's
   * manifest in its own field order and the round trip depends on them. The
   * importer matches headings by NAME (migration-batch.service.ts, matchField)
   * after stripping non-alphanumerics, so 'EDRMS Record Type' normalises to
   * 'edrmsrecordtype' and cannot be mistaken for its 'Record Type' field.
   */
  'EDRMS Record Type',
  'Custodian', 'Metadata Source', 'Checksum SHA-256', 'Byte Size',
];

const ERROR_COLUMNS = ['Table', 'Column', 'Row Id', 'Register', 'Container', 'Title', 'Reason'];

export type ExportScope = {
  /** Register codes to include. Empty / absent = every register. */
  registers?: string[] | null;
  /** Inclusive document-date bounds, ISO. */
  from?: string | null;
  to?: string | null;
};

export type RunState = {
  version: 1;
  exportId: string;
  runId: string;
  council: string;
  appBuild: string;
  destinationId: string;
  destinationPath: string;
  scope: ExportScope;
  status: 'queued' | 'running' | 'completed' | 'partially_completed' | 'failed';
  createdBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt: string | null;
  /** Which process is working on this folder, and when it last said so. See
   *  LOCK_MS — this is what stops the queue's reaper starting a second worker
   *  on a healthy long-running export. */
  lockedBy: string | null;
  lockedAt: string | null;
  planned: number;
  written: number;
  failed: number;
  bytes: number;
  derived: number;
  perRegister: Record<string, number>;
  cursor: { sourceIndex: number; lastRowId: string | null; undescribedDone: boolean };
  indexBytes: number;
  errorBytes: number;
  checksumBytes: number;
  error: string | null;
};

/** Terminal statuses, published to the client so nothing keeps a private copy of
 *  the list and waits for 'completed' on an export that has already finished. */
export const TERMINAL_EXPORT_STATUSES = ['completed', 'partially_completed', 'failed'];

const isTerminal = (s: string) => TERMINAL_EXPORT_STATUSES.includes(s);

function humanBytes(n: number): string {
  const b = Number(n) || 0;
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} bytes`;
}

@Injectable()
export class RecordsExportService implements OnModuleInit {
  private readonly log = new Logger('RecordsExport');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly storage: AttachmentStorageService,
  ) {}

  onModuleInit(): void {
    // The payload carries the export id and the destination and nothing else:
    // everything the run needs it reads out of the state file, so a retry after
    // a restart picks up where the folder actually is rather than replaying a
    // stale copy of the operator's choices.
    this.registry.register(QUEUE, async ({ council, payload }) => this.runExport(council, payload?.exportId, payload?.destination));
  }

  // =========================================================================
  //  What the screen may be told
  // =========================================================================
  /**
   * The declared destinations. Takes NO parameter, exactly like the migration's
   * document-source list: the caller cannot ask about a path, it can only be
   * told which folders the administrator declared.
   */
  async destinations(): Promise<{
    configured: boolean; usable: number; destinations: ExportRoot[]; note: string;
  }> {
    const roots = await exportRoots();
    return {
      configured: roots.length > 0,
      usable: roots.filter((r) => r.ok).length,
      destinations: roots,
      note: roots.length
        ? 'An export writes DECRYPTED files. Treat the destination as a secure staging area: restrict it to the records team, '
          + 'load it into your EDRMS, verify it, then delete it. See EDRMS.md.'
        : 'No export destination has been declared. An administrator sets RECORDS_EXPORT_ROOTS in the environment file to the folder '
          + 'an export should be written into, and restarts the API. A path cannot be typed here on purpose — an export writes a '
          + 'decrypted copy of every document the council holds.',
    };
  }

  /** The registers there is anything to export from, for the scope control. */
  async registers(council: string): Promise<Array<{ register: string; documents: number; derived: number }>> {
    return this.tenant.query(council,
      `SELECT register_code AS register, count(*)::int AS documents,
              count(*) FILTER (WHERE metadata_source = 'derived')::int AS derived
         FROM platform.record_metadata
        GROUP BY register_code
        ORDER BY register_code`);
  }

  // =========================================================================
  //  The dry run — counts, gigabytes and the destination, before a byte moves
  // =========================================================================
  /**
   * WHAT EARNS THE TRUST TO PRESS THE BUTTON. A council does not export 200 GB
   * to find out what shape it is. This answers "how many, how big, where to, and
   * how many of these are guesses" and WRITES NOTHING AT ALL — no folder, no
   * state file, nothing. The test asserts the destination is untouched
   * afterwards, because "the preview writes nothing" is the sort of claim that
   * quietly stops being true.
   */
  async preview(council: string, dto: { destination?: string } & ExportScope) {
    const root = await this.requireRootOrThrow(dto?.destination);
    const scope = this.normaliseScope(dto);
    const perRegister: Array<{ register: string; documents: number; bytes: number; derived: number }> = [];
    let documents = 0, bytes = 0, derived = 0;
    for (const src of RECORD_COLUMNS) {
      const { where, params } = this.scopeSql(src, scope, 3);
      const rows = await this.tenant.query<any>(council,
        `SELECT m.register_code AS register, count(*)::int AS documents,
                COALESCE(SUM(${src.sizeCol ? `COALESCE(t.${src.sizeCol}, 0)` : '0'})::bigint, 0) AS bytes,
                count(*) FILTER (WHERE m.metadata_source = 'derived')::int AS derived
           FROM platform.record_metadata m
           JOIN ${src.table} t ON t.id = m.row_id
          WHERE m.blob_table = $1 AND m.blob_column = $2${where}
          GROUP BY m.register_code`,
        [src.table, src.column, ...params]);
      for (const r of rows) {
        documents += Number(r.documents); bytes += Number(r.bytes); derived += Number(r.derived);
        const found = perRegister.find((p) => p.register === r.register);
        if (found) { found.documents += Number(r.documents); found.bytes += Number(r.bytes); found.derived += Number(r.derived); }
        else perRegister.push({ register: r.register, documents: Number(r.documents), bytes: Number(r.bytes), derived: Number(r.derived) });
      }
    }
    const undescribed = await this.countUndescribed(council, scope);
    perRegister.sort((a, b) => a.register.localeCompare(b.register));
    return {
      destination: { id: root.id, path: root.path },
      scope,
      documents, bytes, derived, perRegister, undescribed,
      humanBytes: humanBytes(bytes),
      /* The number a records officer needs BEFORE a migration, and the reason
       * `metadata_source` exists. A 'derived' row was reconstructed by the
       * backfill from a filename and a timestamp — it is a GUESS. Hiding the
       * count would make the export look better than it is, and the person
       * paying for the migration would find out from their EDRMS. */
      derivedNote: derived
        ? `${derived.toLocaleString()} of these ${documents.toLocaleString()} document(s) have metadata that was DERIVED — reconstructed by the `
          + 'backfill from a file name and a timestamp rather than described by a person. Those titles, dates and classifications are guesses. '
          + 'Review them before a migration, or accept that your EDRMS will hold guesses.'
        : 'Every document in scope has metadata that was captured, migrated or corrected by a person — none of it is a backfill guess.',
      plaintextWarning:
        'The export is written DECRYPTED, because an EDRMS ingest reading the folder would otherwise file ciphertext as a PDF. '
        + `Everything written to ${root.path} is readable by anyone who can read that folder. Treat it as a secure staging area: `
        + 'load it, verify it, then delete it.',
      note: `Nothing has been written. ${documents.toLocaleString()} document(s), ${humanBytes(bytes)}, would be written to a new folder inside ${root.path}.`,
    };
  }

  // =========================================================================
  //  Starting, resuming and watching
  // =========================================================================
  async start(council: string, userId: string | null, dto: { destination?: string } & ExportScope) {
    const root = await this.requireRootOrThrow(dto?.destination);
    const scope = this.normaliseScope(dto);
    const exportId = newExportId(new Date(), randomUUID().replace(/-/g, ''));
    let dir: string;
    try { dir = await openExportDir(root.realPath, exportId, false); }
    catch (e: any) { throw new BadRequestException(String(e?.message || e)); }

    const state: RunState = {
      version: 1, exportId, runId: randomUUID(), council, appBuild: APP_BUILD,
      destinationId: root.id, destinationPath: root.path, scope,
      status: 'queued', createdBy: userId,
      startedAt: null, finishedAt: null, heartbeatAt: new Date().toISOString(),
      lockedBy: null, lockedAt: null,
      planned: 0, written: 0, failed: 0, bytes: 0, derived: 0, perRegister: {},
      cursor: { sourceIndex: 0, lastRowId: null, undescribedDone: false },
      indexBytes: 0, errorBytes: 0, checksumBytes: 0, error: null,
    };
    await this.writeState(dir, state);
    // The header rows go down before the job runs, so a folder that is looked at
    // while queued still says what it is going to be.
    await writeFile(join(dir, INDEX_FILE), INDEX_COLUMNS.map(csvCell).join(',') + '\n', 'utf8');
    await writeFile(join(dir, ERRORS_FILE), ERROR_COLUMNS.map(csvCell).join(',') + '\n', 'utf8');
    await writeFile(join(dir, CHECKSUM_FILE), '', 'utf8');
    state.indexBytes = Buffer.byteLength(INDEX_COLUMNS.map(csvCell).join(',') + '\n', 'utf8');
    state.errorBytes = Buffer.byteLength(ERROR_COLUMNS.map(csvCell).join(',') + '\n', 'utf8');
    await this.writeState(dir, state);

    const job = await this.jobs.enqueue(council, QUEUE, { exportId, destination: root.id }, { maxAttempts: 3, priority: 60, userId });
    await this.audit(council, userId, state, 'started');
    return { exportId, destination: { id: root.id, path: root.path }, folder: dir, status: 'queued', jobId: job.id };
  }

  /** Pick up an export that was interrupted — a restart, a full disk, a worker
   *  that was killed. Rows already written are skipped, so this is a resume and
   *  not a second copy. */
  async resume(council: string, userId: string | null, exportId: string) {
    const found = await this.locate(exportId);
    if (isTerminal(found.state.status)) throw new ConflictException(`That export is ${found.state.status}; there is nothing to resume.`);
    found.state.status = 'queued';
    found.state.error = null;
    // An operator pressing Resume has decided the previous worker is gone, so
    // the claim goes with it. Without this a resume would stand down against
    // the claim of a process that no longer exists.
    found.state.lockedBy = null;
    found.state.lockedAt = null;
    await this.writeState(found.dir, found.state);
    const job = await this.jobs.enqueue(council, QUEUE, { exportId, destination: found.state.destinationId }, { maxAttempts: 3, priority: 60, userId });
    return { exportId, status: 'queued', jobId: job.id };
  }

  /** What the screen polls. Safe to poll: one small file read. */
  async progress(exportId: string) {
    const { dir, state } = await this.locate(exportId);
    const finished = isTerminal(state.status);
    return {
      ...state,
      folder: dir,
      finished,
      running: !finished,
      terminalStatuses: TERMINAL_EXPORT_STATUSES,
      humanBytes: humanBytes(state.bytes),
      failuresAvailable: state.failed > 0,
    };
  }

  /** Every export in every declared destination, newest first. */
  async list(): Promise<any[]> {
    const out: any[] = [];
    for (const root of (await exportRoots()).filter((r) => r.ok && r.realPath)) {
      let entries: string[] = [];
      try { entries = await readdir(root.realPath!); } catch { continue; }
      for (const name of entries) {
        if (!EXPORT_ID_RE.test(name)) continue;
        // Through the same fence as locate(): a symlink named like an export id
        // is a path that passes the id check and then is not in the folder.
        const dir = await openExportDir(root.realPath!, name, true).catch(() => null);
        if (!dir) continue;
        const state = await this.readState(dir).catch(() => null);
        if (!state) continue;
        out.push({
          exportId: state.exportId, status: state.status, finished: isTerminal(state.status),
          destinationId: root.id, destinationPath: root.path, folder: dir,
          startedAt: state.startedAt, finishedAt: state.finishedAt, heartbeatAt: state.heartbeatAt,
          written: state.written, failed: state.failed, bytes: state.bytes, derived: state.derived,
          scope: state.scope, appBuild: state.appBuild, error: state.error,
        });
      }
    }
    out.sort((a, b) => String(b.exportId).localeCompare(String(a.exportId)));
    return out;
  }

  /** The failure list, as a CSV an operator downloads — exactly what the
   *  importer offers, because it is exactly the same job: the rows that need a
   *  person, separated from the ones that do not. */
  async failures(exportId: string): Promise<string> {
    const { dir } = await this.locate(exportId);
    return readFile(join(dir, ERRORS_FILE), 'utf8').catch(() => ERROR_COLUMNS.map(csvCell).join(',') + '\n');
  }

  /** The manifest, read back through the API so the screen can show it without
   *  anybody having to open the folder. */
  async manifest(exportId: string): Promise<any> {
    const { dir } = await this.locate(exportId);
    const raw = await readFile(join(dir, MANIFEST_FILE), 'utf8').catch(() => null);
    if (!raw) throw new NotFoundException('That export has not finished, so it has no manifest yet.');
    return JSON.parse(raw);
  }

  // =========================================================================
  //  The run
  // =========================================================================
  async runExport(council: string, exportId: string, destinationId: string) {
    if (!exportId || !EXPORT_ID_RE.test(String(exportId))) throw permanentFailure(new Error('No export id'));
    let root: ExportRoot & { realPath: string };
    let dir: string;
    try {
      root = await requireExportRoot(destinationId);
      dir = await openExportDir(root.realPath, exportId, true);
    } catch (e: any) {
      // A destination that is no longer declared, or a folder that has been
      // moved, will refuse identically on every attempt. Retrying it three times
      // shows an operator their refused export apparently starting again, twice.
      throw permanentFailure(e instanceof Error ? e : new Error(String(e)));
    }
    const state = await this.readState(dir);
    if (isTerminal(state.status)) return { skipped: true, status: state.status };

    // THE CLAIM. See LOCK_MS. A second worker on a healthy run stands down; one
    // that finds a stale claim takes over, because that is a worker that died.
    const me = `${this.jobs.instanceId}`;
    const heldFor = state.lockedAt ? Date.now() - Date.parse(state.lockedAt) : Infinity;
    if (state.lockedBy && state.lockedBy !== me && heldFor < LOCK_MS) {
      this.log.log(`Export ${exportId} is already being written by ${state.lockedBy}; standing down.`);
      return { skipped: true, status: state.status, reason: 'another worker is writing this export' };
    }
    state.status = 'running';
    state.lockedBy = me;
    state.startedAt = state.startedAt ?? new Date().toISOString();
    state.lockedAt = state.heartbeatAt = new Date().toISOString();
    await this.writeState(dir, state);

    try {
      // A crash between an append and a state flush leaves a partial last line.
      // Truncating to the recorded lengths is what makes a resume produce a
      // valid CSV rather than one with half a row in the middle of it.
      await this.truncateTo(join(dir, INDEX_FILE), state.indexBytes);
      await this.truncateTo(join(dir, ERRORS_FILE), state.errorBytes);
      await this.truncateTo(join(dir, CHECKSUM_FILE), state.checksumBytes);

      // The claimed-name set is rebuilt FROM THE INDEX, not kept in memory, so a
      // resumed export numbers its collisions the same way an uninterrupted one
      // does. The index is the record of what was written; nothing else is.
      const claimed = await this.claimedFromIndex(dir);

      for (let si = state.cursor.sourceIndex; si < RECORD_COLUMNS.length; si++) {
        const src = RECORD_COLUMNS[si];
        if (si !== state.cursor.sourceIndex) { state.cursor = { sourceIndex: si, lastRowId: null, undescribedDone: false }; }
        for (;;) {
          const rows = await this.page(council, src, state.scope, state.cursor.lastRowId);
          if (!rows.length) break;
          for (let i = 0; i < rows.length; i += BATCH) {
            const slice = rows.slice(i, i + BATCH);
            for (const row of slice) {
              await this.exportOne(council, dir, src, row, claimed, state);
              // Refresh the claim mid-batch when a batch is taking a long time.
              // The cursor is NOT advanced here: a crash must re-do this batch
              // rather than skip the rows it had not written yet.
              if (Date.now() - Date.parse(state.heartbeatAt || '') > TOUCH_MS) {
                state.lockedAt = state.heartbeatAt = new Date().toISOString();
                await this.writeState(dir, state);
              }
            }
            state.cursor.lastRowId = slice[slice.length - 1].row_id;
            state.lockedAt = state.heartbeatAt = new Date().toISOString();
            await this.writeState(dir, state);
          }
        }
      }
      state.cursor.sourceIndex = RECORD_COLUMNS.length;

      // ---- the files nobody described -----------------------------------
      // Driven off record_metadata, a stored file with no metadata row is
      // INVISIBLE to this export — which would make the corpus quietly
      // incomplete, the one failure mode worse than a noisy one. So they are
      // counted and listed as errors naming the table and the row.
      if (!state.cursor.undescribedDone) {
        await this.reportUndescribed(council, dir, state);
        state.cursor.undescribedDone = true;
        await this.writeState(dir, state);
      }

      const status = state.failed ? 'partially_completed' : 'completed';
      state.status = status;
      state.lockedBy = null;
      state.lockedAt = null;
      state.finishedAt = new Date().toISOString();
      await this.writeManifest(dir, state);
      await this.writeState(dir, state);
      await this.audit(council, state.createdBy, state, status);
      this.log.log(`Export ${exportId}: ${state.written} document(s), ${humanBytes(state.bytes)}, ${state.failed} failure(s) → ${dir}`);
      return { exportId, status, written: state.written, failed: state.failed, bytes: state.bytes };
    } catch (e: any) {
      state.status = 'failed';
      state.error = String(e?.message || e).slice(0, 2000);
      state.lockedBy = null;
      state.lockedAt = null;
      state.finishedAt = new Date().toISOString();
      await this.writeState(dir, state).catch(() => undefined);
      // A refusal is a decision about the run and never improves on a retry;
      // anything else (a full disk, a dropped connection) resumes from the
      // cursor exactly where it stopped.
      throw e instanceof ExportRefusedError ? permanentFailure(e) : e;
    }
  }

  /**
   * ONE DOCUMENT: read it wherever it lives, decrypt it, write it under the
   * human tree, read it back and prove it.
   *
   * Every failure in here is one row on the failure list. Nothing thrown from
   * this method escapes to the run, which is the difference between "eleven
   * documents could not be read" and "the export died on document eleven".
   */
  private async exportOne(council: string, dir: string, src: RecordColumn, row: any, claimed: Set<string>, state: RunState): Promise<void> {
    const ref = { council, table: src.table, column: src.column, rowKey: String(row.row_id) };
    try {
      // ---- 1. the bytes, following the ROW ------------------------------
      let plain: Buffer;
      const where = String(row.storage || 'database');
      if (where === 'database') {
        // Fetched here rather than in the page query so a page of two hundred
        // rows is two hundred descriptions and never two hundred files.
        const got = await this.tenant.query<any>(council,
          `SELECT ${src.column} AS blob FROM ${src.table} WHERE id = $1`, [row.row_id]);
        const stored: Buffer | null = got[0]?.blob ?? null;
        if (!stored) throw new Error('The row says its bytes are in the database and the column is empty.');
        plain = await this.storage.get(ref, 'database', null, stored);
      } else {
        if (!row.storage_key) throw new Error(`The row says its bytes are in ${where} storage but records no key for them.`);
        // The underlying error is reworded rather than passed through. A raw
        // ENOENT carries the absolute path of the object on the server, and this
        // message ends up in a CSV a records officer downloads and forwards —
        // the internal layout of the file share is not theirs to hold, and the
        // fact they need is that the object the row points at is not there.
        plain = await this.storage.get(ref, where, String(row.storage_key), null).catch((e: any) => {
          const code = e?.code || (/ENOENT/.test(String(e?.message)) ? 'ENOENT' : '');
          throw new Error(code === 'ENOENT'
            ? `The bytes for this document are not in ${where} storage — the row points at an object that is not there. Run the attachment consistency check.`
            : `The bytes for this document could not be read from ${where} storage (${String(e?.message || e).replace(/\/[^\s]*/g, '').trim() || code || 'unknown error'}).`);
        }) as Buffer;
      }

      // ---- 2. is this what the register says it is? ---------------------
      const actual = createHash('sha256').update(plain).digest('hex');
      if (row.checksum_sha256 && String(row.checksum_sha256) !== actual) {
        // Not a crash and not a silent pass. The bytes on the share are not the
        // bytes the register recorded, and a records officer has to know which
        // document before it goes into an EDRMS as evidence.
        throw new Error(
          `The stored file does not match the checksum the register holds for it (expected ${String(row.checksum_sha256).slice(0, 16)}…, got ${actual.slice(0, 16)}…). `
          + 'It was NOT exported. Run the attachment consistency check.');
      }

      // ---- 3. where it goes in the human tree ---------------------------
      const segments = claimUniquePath(claimed, documentSegments({
        registerCode: row.register_code, externalContainer: row.external_container,
        documentDate: row.document_date ?? null,
        title: row.title, fileName: row.file_name, mimeType: row.mime_type,
      }));
      const full = await resolveInsideExport(dir, segments);
      await writeFile(full, plain);

      // ---- 4. prove what landed on the disk ------------------------------
      // Read back, not trusted. A short write, a full disk that reported
      // success, a share that dropped the tail: all of them produce a file that
      // looks present and is not the document.
      const back = createHash('sha256').update(await readFile(full)).digest('hex');
      if (back !== actual) {
        await rm(full, { force: true }).catch(() => undefined);
        throw new Error(`The file was written but read back different (${back.slice(0, 16)}… instead of ${actual.slice(0, 16)}…). It was removed rather than left as a bad copy.`);
      }

      const rel = segments.join('/');
      await this.appendIndex(dir, state, [
        // Dataset 18's seven columns, in its order. `File Path` is relative to
        // the EXPORT FOLDER — it begins `files/` — so declaring the export
        // folder itself as a document source root and uploading index.csv
        // re-imports the export unchanged. That is the round trip, and it is
        // why the path is not relative to `files/` instead.
        rel,
        row.record_type ?? '', row.record_key ?? '',
        row.title ?? '', row.document_type ?? '',
        row.document_date ?? '',
        row.source_system ?? '',
        // Then the records metadata.
        row.register_code ?? '', row.author ?? '', row.record_class ?? '', row.disposal_class ?? '',
        row.security_marking ?? '', row.external_container ?? '',
        // Empty where the council has not told LGERP what its EDRMS calls this
        // kind of record — which is a different statement from "Correspondence"
        // and stays a different statement. See INDEX_COLUMNS.
        row.edrms_record_type ?? '',
        row.custodian ?? '', row.metadata_source ?? '', actual, String(plain.length),
      ]);
      await this.appendChecksum(dir, state, actual, rel);
      state.written++;
      state.bytes += plain.length;
      if (row.metadata_source === 'derived') state.derived++;
      const reg = String(row.register_code ?? 'unclassified');
      state.perRegister[reg] = (state.perRegister[reg] ?? 0) + 1;
    } catch (e: any) {
      await this.appendError(dir, state, [
        src.table, src.column, String(row.row_id), row.register_code ?? '', row.external_container ?? '',
        row.title ?? row.file_name ?? '', String(e?.message || e).slice(0, 500),
      ]);
    }
  }

  // =========================================================================
  //  Reading the corpus
  // =========================================================================
  /** One page of documents for one blob column, keyset-paginated by row id.
   *  Ordered by the primary key rather than by anything human, because the
   *  ordering has to be STABLE across a resume — it is what makes a collision
   *  suffix deterministic. */
  private async page(council: string, src: RecordColumn, scope: ExportScope, after: string | null): Promise<any[]> {
    const params: any[] = [src.table, src.column];
    let where = '';
    if (after) { params.push(after); where += ` AND m.row_id > $${params.length}`; }
    const scoped = this.scopeSql(src, scope, params.length + 1);
    params.push(...scoped.params);
    return this.tenant.query<any>(council,
      // `document_date` is cast to text IN THE DATABASE, deliberately. node-pg
      // hands a `date` column back as a JavaScript Date in the SERVER's local
      // time zone, and `String(new Date(...)).slice(0, 10)` is "Wed Aug 14" —
      // a date column that silently becomes a weekday in the index of every
      // exported document. to_char settles it where the value is.
      `SELECT m.blob_table, m.blob_column, m.row_id, m.title,
              to_char(m.document_date, 'YYYY-MM-DD') AS document_date, m.author,
              m.register_code, m.document_type, m.record_class, m.disposal_class, m.security_marking,
              -- The container and the EDRMS record type together, off the one
              -- row that decided both (0219, 0234). Read here rather than
              -- re-resolved through the mapping at export time: the document was
              -- described under a mapping that may since have changed, and an
              -- index that disagrees with the document's own description is two
              -- answers to one question.
              m.external_container, m.edrms_record_type, m.source_system, m.custodian, m.metadata_source,
              t.${src.nameCol} AS file_name,
              ${src.mimeCol ? `t.${src.mimeCol}` : 'NULL'} AS mime_type,
              ${src.checksumCol ? `t.${src.checksumCol}` : 'NULL'} AS checksum_sha256,
              ${src.external ? `t.${src.external.storageCol}` : `'database'`} AS storage,
              ${src.external ? `t.${src.external.keyCol}` : 'NULL'} AS storage_key
              ${src.recordKeySql ? ',' + src.recordKeySql : ''}
         FROM platform.record_metadata m
         JOIN ${src.table} t ON t.id = m.row_id
        WHERE m.blob_table = $1 AND m.blob_column = $2${where}${scoped.where}
        ORDER BY m.row_id
        LIMIT ${PAGE}`, params);
  }

  /** The scope filter, shared by the preview and the run so the two can never
   *  disagree about what "in scope" means — which is the whole value of a dry
   *  run. The date bound falls back to `registered_at` for a document whose own
   *  date is unknown, because excluding those silently would make a date-scoped
   *  export quietly incomplete. */
  private scopeSql(_src: RecordColumn, scope: ExportScope, nextParam: number): { where: string; params: any[] } {
    const params: any[] = [];
    let where = '';
    let n = nextParam;
    if (scope.registers && scope.registers.length) { params.push(scope.registers); where += ` AND m.register_code = ANY($${n++})`; }
    if (scope.from) { params.push(scope.from); where += ` AND COALESCE(m.document_date, m.registered_at::date) >= $${n++}`; }
    if (scope.to) { params.push(scope.to); where += ` AND COALESCE(m.document_date, m.registered_at::date) <= $${n++}`; }
    return { where, params };
  }

  /** Stored files with no records metadata at all. See the call site. */
  private async countUndescribed(council: string, scope: ExportScope): Promise<number> {
    // A register scope cannot apply to a row that has no register, so a scoped
    // export does not claim anything about them. Said in the UI, not implied.
    if (scope.registers && scope.registers.length) return 0;
    let total = 0;
    for (const src of RECORD_COLUMNS) {
      const r = await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n
           FROM ${src.table} t
           LEFT JOIN platform.record_metadata m
             ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
          WHERE m.row_id IS NULL
            AND ${src.external ? `(t.${src.column} IS NOT NULL OR t.${src.external.storageCol} <> 'database')` : `t.${src.column} IS NOT NULL`}`,
        [src.table, src.column]);
      total += Number(r[0]?.n || 0);
    }
    return total;
  }

  private async reportUndescribed(council: string, dir: string, state: RunState): Promise<void> {
    if (state.scope.registers && state.scope.registers.length) return;
    for (const src of RECORD_COLUMNS) {
      const rows = await this.tenant.query<any>(council,
        `SELECT t.id, t.${src.nameCol} AS file_name
           FROM ${src.table} t
           LEFT JOIN platform.record_metadata m
             ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
          WHERE m.row_id IS NULL
            AND ${src.external ? `(t.${src.column} IS NOT NULL OR t.${src.external.storageCol} <> 'database')` : `t.${src.column} IS NOT NULL`}
          ORDER BY t.id`, [src.table, src.column]);
      for (const r of rows) {
        await this.appendError(dir, state, [
          src.table, src.column, String(r.id), '', '', r.file_name ?? '',
          'This file has no records metadata, so it has no title, document date or classification and could not be exported as a record. '
          + 'Describe it, or run the records metadata backfill, and export again.',
        ]);
      }
    }
    // A blob column that has been added to the storage registry without anyone
    // saying whether its files are records would otherwise be invisible in both
    // directions — no metadata, no export, no message. Reported once, loudly,
    // rather than silently omitted. See UNDECIDED_COLUMNS.
    for (const undecided of UNDECIDED_COLUMNS) {
      await this.appendError(dir, state, [
        undecided.table, undecided.column, '', '', '', '',
        'This place where LGERP stores files has not been declared either a record or deliberately not a record, '
        + 'so nothing in it was described or exported. Give it a `records` spec, or a `notARecord` reason, '
        + 'in apps/api/src/storage/attachment-columns.ts.',
      ]);
    }
  }

  // =========================================================================
  //  The folder
  // =========================================================================
  private async appendIndex(dir: string, state: RunState, cells: string[]): Promise<void> {
    const line = cells.map((c) => csvCell(String(c ?? ''))).join(',') + '\n';
    await appendFile(join(dir, INDEX_FILE), line, 'utf8');
    state.indexBytes += Buffer.byteLength(line, 'utf8');
  }

  private async appendError(dir: string, state: RunState, cells: string[]): Promise<void> {
    const line = cells.map((c) => csvCell(String(c ?? ''))).join(',') + '\n';
    await appendFile(join(dir, ERRORS_FILE), line, 'utf8');
    state.errorBytes += Buffer.byteLength(line, 'utf8');
    state.failed++;
  }

  /** `sha256sum` format — two spaces, hash first — so a council can verify the
   *  whole export with a tool they already have and no LGERP at all. */
  private async appendChecksum(dir: string, state: RunState, sha: string, rel: string): Promise<void> {
    const line = `${sha}  ${rel}\n`;
    await appendFile(join(dir, CHECKSUM_FILE), line, 'utf8');
    state.checksumBytes += Buffer.byteLength(line, 'utf8');
  }

  private async truncateTo(file: string, bytes: number): Promise<void> {
    const s = await stat(file).catch(() => null);
    if (s && s.size > bytes) await truncate(file, bytes);
  }

  /** Rebuild the set of file names already used, from the index. */
  private async claimedFromIndex(dir: string): Promise<Set<string>> {
    const claimed = new Set<string>();
    const raw = await readFile(join(dir, INDEX_FILE), 'utf8').catch(() => '');
    if (!raw.trim()) return claimed;
    const parsed = parseDelimited(raw, ',');
    const col = parsed.headers.indexOf('File Path');
    if (col < 0) return claimed;
    for (const r of parsed.rows) { const v = r[col]; if (v) claimed.add(String(v).toLowerCase()); }
    return claimed;
  }

  /**
   * The state file, written atomically. A half-written state file is a folder
   * that cannot be resumed and cannot be explained, so it is written to a
   * temporary name and renamed over the top — rename within one directory is
   * atomic on every filesystem this will meet.
   */
  private async writeState(dir: string, state: RunState): Promise<void> {
    const tmp = join(dir, `${STATE_FILE}.tmp`);
    await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await rename(tmp, join(dir, STATE_FILE));
  }

  private async readState(dir: string): Promise<RunState> {
    const raw = await readFile(join(dir, STATE_FILE), 'utf8');
    return JSON.parse(raw) as RunState;
  }

  /**
   * Find an export by id across every declared destination.
   *
   * Two fences, and both are load-bearing. The id is matched against
   * EXPORT_ID_RE first, so `../../etc` is a 400 rather than a walk. Then the
   * folder is opened through openExportDir, which REALPATHS it and insists it is
   * still inside the destination — because a symlink named like an export id,
   * planted in a destination folder, is precisely a path that passes the id
   * check and then reads somewhere else. Reading the state file straight off
   * `join(root, id)` would have followed it.
   */
  private async locate(exportId: string): Promise<{ root: ExportRoot; dir: string; state: RunState }> {
    if (!EXPORT_ID_RE.test(String(exportId ?? ''))) throw new BadRequestException('That is not an export id.');
    for (const root of (await exportRoots()).filter((r) => r.ok && r.realPath)) {
      const dir = await openExportDir(root.realPath!, exportId, true).catch(() => null);
      if (!dir) continue;
      const state = await this.readState(dir).catch(() => null);
      if (state) return { root, dir, state };
    }
    throw new NotFoundException('No such export in any of the declared destinations.');
  }

  /**
   * manifest.json — WHAT THIS FOLDER IS, for somebody holding it and nothing
   * else. Counts, bytes, when, which build, which council, per-register totals,
   * and the number of rows whose metadata is a guess.
   */
  private async writeManifest(dir: string, state: RunState): Promise<void> {
    const checksums: Array<{ path: string; sha256: string }> = [];
    const raw = await readFile(join(dir, CHECKSUM_FILE), 'utf8').catch(() => '');
    const lines = raw.split('\n').filter(Boolean);
    if (lines.length <= MANIFEST_CHECKSUM_LIMIT) {
      for (const l of lines) {
        const sp = l.indexOf('  ');
        if (sp > 0) checksums.push({ sha256: l.slice(0, sp), path: l.slice(sp + 2) });
      }
    }
    const manifest = {
      lgerpExport: 1,
      exportId: state.exportId,
      council: state.council,
      appBuild: state.appBuild,
      generatedAt: new Date().toISOString(),
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      status: state.status,
      scope: state.scope,
      counts: {
        documents: state.written,
        failed: state.failed,
        /* The number a records officer needs before signing off a migration.
         * 'derived' means the backfill reconstructed this row from a file name
         * and a timestamp — a guess. See 0214_record_metadata.sql. */
        derivedMetadata: state.derived,
      },
      totalBytes: state.bytes,
      totalBytesHuman: humanBytes(state.bytes),
      perRegister: state.perRegister,
      files: {
        index: INDEX_FILE, documents: 'files/', failures: ERRORS_FILE, checksums: CHECKSUM_FILE, state: STATE_FILE,
      },
      indexColumns: INDEX_COLUMNS,
      checksumAlgorithm: 'sha256',
      checksumCount: lines.length,
      checksums: lines.length <= MANIFEST_CHECKSUM_LIMIT ? checksums : null,
      checksumsNote: lines.length <= MANIFEST_CHECKSUM_LIMIT
        ? `One entry per exported file. ${CHECKSUM_FILE} holds the same list in sha256sum format.`
        : `${lines.length.toLocaleString()} files — too many to inline. The full list is in ${CHECKSUM_FILE}, in sha256sum format: "sha256sum -c ${CHECKSUM_FILE}".`,
      encryption:
        'PLAINTEXT. The files in this folder are decrypted copies, because an EDRMS ingest reading them directly would otherwise file '
        + 'ciphertext. This folder is a secure staging area, not a repository: restrict it, load it, verify it, then delete it.',
      custody:
        'LGERP still holds these records. An export is not a capture: no custody has transferred, the disposal of every document listed '
        + 'here is still LGERP\'s, and nothing in this folder proves an EDRMS ingested anything.',
    };
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2), 'utf8');
  }

  // =========================================================================
  //  Odds and ends
  // =========================================================================
  private async requireRootOrThrow(choice: string | null | undefined): Promise<ExportRoot & { realPath: string }> {
    try { return await requireExportRoot(choice); }
    catch (e: any) { throw new BadRequestException(String(e?.message || e)); }
  }

  private normaliseScope(dto: ExportScope): ExportScope {
    const registers = Array.isArray(dto?.registers)
      ? dto.registers.map((r) => String(r).trim()).filter(Boolean).slice(0, 100)
      : [];
    const iso = (v: any) => { const s = String(v ?? '').trim().slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
    const from = iso(dto?.from);
    const to = iso(dto?.to);
    if (dto?.from && !from) throw new BadRequestException('The "from" date must be written as YYYY-MM-DD.');
    if (dto?.to && !to) throw new BadRequestException('The "to" date must be written as YYYY-MM-DD.');
    if (from && to && from > to) throw new BadRequestException('The "from" date is after the "to" date.');
    return { registers, from, to };
  }

  /** ONE audit row per export, not one per document. Four hundred thousand rows
   *  saying "an export read this" is a copy of the index, not an audit trail —
   *  and the index is a better record of it. What matters for audit is that a
   *  decrypted copy of the corpus was made, by whom, of what, and to where. */
  private async audit(council: string, userId: string | null, state: RunState, event: string): Promise<void> {
    await this.tenant.query(council,
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data)
       VALUES ('platform','record_export',$1,'insert',$2,$3::jsonb)`,
      [state.runId, userId, JSON.stringify({
        event, exportId: state.exportId, destination: state.destinationPath, scope: state.scope,
        written: state.written, failed: state.failed, bytes: state.bytes, derived: state.derived,
        appBuild: state.appBuild, plaintext: true,
      })]).catch((e) => this.log.warn(`export audit failed: ${e.message}`));
  }
}
