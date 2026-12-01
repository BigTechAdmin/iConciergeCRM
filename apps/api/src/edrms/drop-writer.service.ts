import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { open, readFile, rename, rm } from 'fs/promises';
import { relative, sep } from 'path';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RECORD_COLUMNS, RecordColumn } from '../storage/attachment-columns';
import { extensionFor, sanitiseSegment } from '../records/export/export-paths';
import { CLASS_COLUMNS, classRef } from '../disposal/disposal.sql';
import { retentionPhrase } from '../disposal/disposal.vocabulary';
import { environment } from '../config/environment';
import { APP_BUILD } from '../version';
import {
  DropClaim, DropFolders, DropRefusedError, DropRoot,
  prepareDropRoot, readClaim, requireDropRoot,
  resolveInsideDrop,
} from './drop-destination';
import { instanceKeyFor } from './edrms-drop.service';
import {
  CaptureRecord, DropProfile, ManifestFormat, SidecarConfig,
  encodeManifest, manifestExtension, manifestRows, sidecarJson, sidecarXml,
} from './drop-sidecar';
import { EDRMS_DROP_HEARTBEAT_MS, EDRMS_DROP_STALE_MS } from './drop-schedule';

/* =============================================================================
 * EdrmsDropWriterService — THE HALF OF THE MARKET THAT ALREADY HAS AN EDRMS.
 *
 * Migration 0238's header is the specification for this file and is not repeated
 * here. What follows is only the part that is about the CODE: which of its six
 * rules each decision below is serving, and what goes wrong if it is written the
 * obvious way instead.
 *
 * -----------------------------------------------------------------------------
 * 1. A REFUSAL IS A RESULT (rule 5, and `edrms_batch.status = 'refused'`)
 * -----------------------------------------------------------------------------
 * This writer runs unattended. A pass that declines to run — because the folder
 * is claimed by production and this is test, because no root is declared, because
 * the outbox holds somebody else's files — has an ANSWER, and that answer belongs
 * on the same screen as the passes that wrote. So a DropRefusedError is caught,
 * written to a batch row with the sentence in `detail`, and RETURNED. An
 * exception thrown out of here would be a log line on a server nobody opens, and
 * a council would go on believing documents were being captured.
 *
 * -----------------------------------------------------------------------------
 * 2. ONE BAD DOCUMENT MUST NEVER STOP THE PASS (rule 4)
 * -----------------------------------------------------------------------------
 * The same bargain the export and the importer make. A missing object, a checksum
 * that does not match, a title that will not make a file name: each is one row
 * marked `failed` with a sentence on it, and the other hundred and ninety-nine
 * documents in the batch carry on. The difference between "eleven documents could
 * not be written" and "the pass died on document eleven" is the difference
 * between a work list and an outage.
 *
 * -----------------------------------------------------------------------------
 * 3. THE ORDER FILES APPEAR IN IS THE INTEGRATION (rule 2)
 * -----------------------------------------------------------------------------
 * A folder watcher fires on CREATE, not on close. Every byte therefore lands in
 * `staging/` first, is fsynced, read back and re-hashed, and only then RENAMED
 * into the outbox — rename within one filesystem is atomic, so the council's
 * ingestion never sees a file that is still being written. Then, in this order
 * and for this reason:
 *
 *     the DOCUMENT, then the SIDECAR, then the marker.
 *
 * The sidecar is what most ingestions are configured to trigger on, so a sidecar
 * that appears before its document is an ingestion reading a file that is not
 * there yet — and the manifest is the same bug one level up, which is why it is
 * written after every document in the batch has landed rather than as the batch
 * goes along.
 *
 * -----------------------------------------------------------------------------
 * 4. THIS SERVICE DELETES NOTHING (rule 6)
 * -----------------------------------------------------------------------------
 * Not a document, not a capture row, not a return file. The single `rm` in this
 * file removes a STAGING temp file whose read-back did not match — a file that
 * has never been visible to anybody and is not a copy of anything. Everything
 * else stays. After custody passes, what LGERP still holds is a cache, and
 * purging a cache is a deliberate act with its own screen; it is not a tidy-up
 * this adapter performs on the way past.
 * ===========================================================================*/

/**
 * HOW MANY TIMES ONE DOCUMENT IS TRIED BEFORE IT NEEDS A PERSON.
 *
 * A document that has failed five times is not failing because of weather. It is
 * failing because its bytes are not on the share, or its checksum does not match,
 * or its row points at something that is not a file — and none of those are fixed
 * by a sixth attempt. Retrying for ever would mean the same five documents at the
 * front of every pass for the next year, which is how a work list stops being
 * read. Past this ceiling the row stays `failed` and waits to be requeued by
 * somebody who has looked at it; the requeue is the decision, and it resets
 * `attempts` because it is a person saying "try this again".
 */
export const MAX_WRITE_ATTEMPTS = 5;

/** How long an error message may be on a capture row. Bounded because it is
 *  shown in a list and exported in a CSV, and a stack trace in a cell makes the
 *  other thirty rows unreadable. */
const MAX_ERROR_CHARS = 500;

/**
 * An error, as a records officer will read it: one line, bounded, and with no
 * absolute path in it.
 *
 * The path scrubbing is not cosmetic. This text is shown in the work list, on the
 * pass history and downloaded as a CSV that gets forwarded to a vendor or
 * attached to a ticket, and an ENOENT from the object store carries the full
 * server-side path of the council's document share.
 *
 * A function rather than only a method, because the scheduler
 * (drop-schedule.service.ts) writes a refused batch row of its own when a cycle
 * cannot finish, and a second spelling of "an error, tidied" would be a second
 * place a path could reach the screen from.
 */
export function tidyDropError(e: unknown): string {
  const raw = String((e as any)?.message ?? e ?? 'unknown error');
  return raw
    .replace(/[A-Za-z]:[\\/][^\s'"]*/g, '(a path on this server)')
    .replace(/(^|[\s'"(])[\\/][^\s'"]+/g, '$1(a path on this server)')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_CHARS);
}

type DropConfig = {
  enabled: boolean;
  root_id: string | null;
  profile: DropProfile;
  sidecar_format: 'json' | 'xml' | 'none';
  manifest_format: 'csv' | 'tsv_utf16' | 'none';
  completion_marker: boolean;
  folder_layout: 'flat' | 'by_register' | 'by_container';
  batch_size: number;
  stale_after_days: number;
  require_access_mapping: boolean;
  access_control_map: Record<string, string>;
  record_type_map: Record<string, string>;
};

export type DropRowResult = {
  token: string;
  status: 'written' | 'failed' | 'held';
  title: string | null;
  register: string | null;
  /** Relative to the drop root, never absolute. See migration 0238. */
  documentPath: string | null;
  bytes: number;
  detail: string | null;
};

export type DropPassResult = {
  /** Null where no pass row survives to be looked at: the adapter is switched
   *  off, or this was an automatic pass that changed nothing and did not leave a
   *  row behind (see `discardIdleBatch`). */
  batchId: string | null;
  status: 'finished' | 'refused' | 'failed';
  written: number;
  failed: number;
  /** Held by rule 3: described, queued, and waiting on the council to say what
   *  their EDRMS calls a marking. Not written, not failed, and no attempt used. */
  skipped: number;
  bytes: number;
  manifestPath: string | null;
  detail: string;
  rows: DropRowResult[];
};

export type DropPreview = {
  enabled: boolean;
  environment: string;
  profile: DropProfile;
  folderLayout: string;
  sidecarFormat: string;
  manifestFormat: string;
  destination: { id: string; path: string; claim: DropClaim | null } | null;
  counts: Record<string, number>;
  /** How many documents the next pass would actually attempt. */
  wouldWrite: number;
  /** Markings on pending documents that `access_control_map` has no entry for,
   *  with how many documents each is holding up. This is the number that turns
   *  rule 3 from "nothing is happening" into "tell us what you call these". */
  unmappedMarkings: Array<{ marking: string; documents: number }>;
  /** The sentence a pass would refuse with, or null if it would run. */
  refusal: string | null;
  note: string;
};

@Injectable()
export class EdrmsDropWriterService {
  private readonly log = new Logger('EdrmsDropWriter');

  constructor(
    private readonly tenant: TenantService,
    private readonly storage: AttachmentStorageService,
  ) {}

  // =========================================================================
  //  The dry run — WRITES NOTHING AT ALL
  // =========================================================================
  /**
   * What a council is shown before anything is switched on: where documents would
   * go, who already owns that folder, how many are waiting, and which markings are
   * holding rows up.
   *
   * It deliberately does NOT call prepareDropRoot. Preparing creates the four
   * subfolders and claims the folder, and a preview that claimed a folder would
   * mean that looking at the screen from a test environment took the claim the
   * production environment was about to need. So the claim is READ (readClaim) and
   * the mismatch is reported as the sentence a pass would refuse with.
   */
  async preview(council: string): Promise<DropPreview> {
    const cfg = await this.config(council);
    const env = environment().name;
    const summary = (await this.tenant.query<Record<string, string>>(council,
      `SELECT * FROM platform.edrms_capture_summary`))[0] ?? {};
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(summary)) if (v !== null && !k.startsWith('last_')) counts[k] = Number(v) || 0;

    const marks = await this.tenant.query<{ marking: string; documents: number }>(council,
      `SELECT COALESCE(NULLIF(btrim(security_marking), ''), 'council') AS marking, count(*)::int AS documents
         FROM platform.edrms_capture
        WHERE status = 'pending'
        GROUP BY 1
        ORDER BY 2 DESC`);
    const unmapped = cfg.require_access_mapping
      ? marks.filter((m) => !this.accessFor(cfg, m.marking)).map((m) => ({ marking: m.marking, documents: Number(m.documents) }))
      : [];
    const heldCount = unmapped.reduce((n, m) => n + m.documents, 0);
    const pending = Number(counts.pending || 0);
    const wouldWrite = Math.max(0, Math.min(cfg.batch_size, pending - heldCount));

    let destination: DropPreview['destination'] = null;
    let refusal: string | null = null;
    if (!cfg.enabled) {
      refusal = 'The EDRMS drop is switched off, so nothing is being written. Turn it on in Administration → EDRMS once a drop folder has been declared.';
    } else {
      try {
        const root = await requireDropRoot(cfg.root_id);
        const claim = await readClaim(root.realPath);
        destination = { id: root.id, path: root.path, claim };
        if (claim && claim.environment && claim.environment.toLowerCase() !== env.toLowerCase()) {
          refusal = `That folder is claimed by the ${claim.environment} environment of LGERP and this is the ${env} environment. `
            + 'A pass would refuse rather than write, because a copy of production writing into the live ingestion folder would push the '
            + 'council\'s whole corpus through their EDRMS a second time.';
        }
      } catch (e) {
        refusal = e instanceof DropRefusedError ? e.message : this.tidy(e);
      }
    }

    return {
      enabled: cfg.enabled,
      environment: env,
      profile: cfg.profile,
      folderLayout: cfg.folder_layout,
      sidecarFormat: cfg.sidecar_format,
      manifestFormat: cfg.manifest_format,
      destination,
      counts,
      wouldWrite,
      unmappedMarkings: unmapped,
      refusal,
      note: refusal
        ? 'Nothing has been written, and nothing would be.'
        : `Nothing has been written. The next pass would attempt ${wouldWrite.toLocaleString()} document(s)`
          + `${heldCount ? `, and would hold ${heldCount.toLocaleString()} more until their security marking has been mapped` : ''}.`,
    };
  }

  // =========================================================================
  //  One pass
  // =========================================================================
  /** `limit` narrows one pass below `batch_size` — a records officer trying a
   *  handful of documents into a test container before letting the schedule loose
   *  on the corpus. Null is accepted as well as absent because that is what a
   *  request body with no limit in it produces, and a writer that treated the two
   *  differently would write the whole batch for one caller and nothing for the
   *  other. */
  async runPass(council: string, opts: { userId: string | null; limit?: number | null }): Promise<DropPassResult> {
    const cfg = await this.config(council);
    const env = environment().name;

    // 1. Switched off. A result, not an exception — and deliberately NOT a batch
    //    row: this is called on a schedule, and a disabled adapter that wrote a
    //    refusal row every few minutes would bury the refusals that matter.
    if (!cfg.enabled) {
      return this.emptyResult('refused',
        'The EDRMS drop is switched off, so nothing was written. Turn it on in Administration → EDRMS once a drop folder has been declared.');
    }

    // 2. Where, and whose folder is it. Both of these refuse the WHOLE RUN.
    let root: DropRoot & { realPath: string };
    let folders: DropFolders;
    /* WHICH DATABASE IS CLAIMING THE FOLDER — asked through the one accessor the
     * whole module shares (`instanceKeyFor`), never spelled a second time here.
     * The claim file is written by whichever of the configuration screen, this
     * writer and the return reader touches the folder first, and read by all
     * three: two spellings of "which database" would have the writer refuse a
     * folder the Save screen had just claimed, and the refusal would read as a
     * second LGERP writing into the folder — which is precisely the alarm that
     * must not be able to go off for an internal reason. */
    const instanceKey = await instanceKeyFor(this.tenant, council);
    try {
      root = await requireDropRoot(cfg.root_id);
      folders = await prepareDropRoot(root, { environment: env, instanceKey, council, build: APP_BUILD });
    } catch (e) {
      const detail = e instanceof DropRefusedError ? e.message : this.tidy(e);
      if (!(e instanceof DropRefusedError)) this.log.error(`EDRMS drop could not start: ${detail}`);
      const id = await this.openBatch(council, env, cfg.root_id, null, opts.userId, 'refused', detail);
      return { batchId: id, status: 'refused', written: 0, failed: 0, skipped: 0, bytes: 0, manifestPath: null, detail, rows: [] };
    }

    // 3. The batch row. `environment` and `root_real_path` are recorded ON IT
    //    because rule 5's question — which environment wrote into this folder —
    //    has to be answerable from the database as well as from a claim file that
    //    anyone with the folder open can delete.
    const batchId = await this.openBatch(council, env, root.id, root.realPath, opts.userId, 'running', null);

    /* 3b. AND IT BREATHES WHILE IT WORKS. A batch is only ever moved off
     *     'running' by the code below, so a pass the API stops in the middle of
     *     — a restart, a deploy, the nightly reboot — leaves its batch at
     *     'running' for ever and every row it had claimed invisible to every
     *     later pass (`claimRows` will not take a row stamped with a running
     *     batch). `reapInterrupted` is what ends that, and the ONLY thing that
     *     tells it a pass is dead rather than slow is this heartbeat stopping.
     *     See migration 0241 and JobService.heartbeat. */
    const stopBeating = this.beat(council, batchId);

    const wanted = Math.max(1, Math.min(cfg.batch_size, Number(opts.limit) > 0 ? Number(opts.limit) : cfg.batch_size));
    const rows: DropRowResult[] = [];
    const written: CaptureRecord[] = [];
    let manifestPath: string | null = null;
    let detail = '';
    let failedHard = false;
    /* Did this pass do ANYTHING? A row written, a row failed, or a row that was
     * not already held and is now. A pass that re-tested the same held documents
     * and found them still held changed nothing at all — see `discardIdleBatch`
     * for why that particular pass must not leave a row behind. */
    let changed = false;

    try {
      const claimed = await this.claimRows(council, batchId, wanted);
      for (const cap of claimed) {
        // `status_detail` comes back off `claimRows` as it was BEFORE this pass
        // touched the row, because the claim only stamps the batch id — so a row
        // that arrives carrying a sentence was already held when we found it.
        const wasHeld = cap.status_detail !== null && cap.status_detail !== undefined;
        const result = await this.writeOne(council, cfg, root, folders, batchId, cap, written);
        if (result.status !== 'held' || !wasHeld) changed = true;
        rows.push(result);
      }

      // 11. THE MANIFEST IS WRITTEN LAST, after every document in the batch has
      //     landed. A manifest naming a file that is not there yet is the
      //     sidecar-before-document bug at batch scale: the loader reads the
      //     index, goes looking for row 40's document, and fails the whole load.
      if (written.length && cfg.manifest_format !== 'none') {
        manifestPath = await this.writeManifest(cfg, root, folders, batchId, written);
      }
    } catch (e) {
      // Something outside any one row — the manifest could not be written, the
      // share went away mid-pass. The documents that already landed STAY: they are
      // in the outbox, their rows say so, and rule 6 means nothing here removes
      // them. The batch is marked failed so a person looks.
      failedHard = true;
      changed = true;
      detail = `The pass stopped before it finished: ${this.tidy(e)}`;
      this.log.error(`EDRMS drop batch ${batchId} failed: ${detail}`);
    } finally {
      // The pass is over either way, so it stops saying it is still here. Left
      // running, this timer would keep a dead batch's heartbeat fresh and the
      // reaper would never touch it — the interval holds no work, only the
      // promise that something is happening.
      stopBeating();
    }

    // 12. THE COUNTS COME BACK OFF THE CAPTURE ROWS, not off the counters above.
    //     An in-memory tally counts what this code BELIEVES it did; the rows
    //     count what was actually recorded, and where those two disagree the rows
    //     are right and the disagreement is the bug worth finding.
    const tally = (await this.tenant.query<{ written: string; failed: string; held: string; bytes: string }>(council,
      `SELECT count(*) FILTER (WHERE status = 'written')::int                      AS written,
              count(*) FILTER (WHERE status = 'failed')::int                       AS failed,
              count(*) FILTER (WHERE status = 'pending' AND status_detail IS NOT NULL)::int AS held,
              COALESCE(SUM(byte_size) FILTER (WHERE status = 'written'), 0)::bigint AS bytes
         FROM platform.edrms_capture
        WHERE batch_id = $1`, [batchId]))[0];
    const counts = {
      written: Number(tally?.written || 0),
      failed: Number(tally?.failed || 0),
      skipped: Number(tally?.held || 0),
      bytes: Number(tally?.bytes || 0),
    };

    // A pass that wrote nothing and failed something is a failure; a pass that
    // wrote some and failed some is a finished pass with a work list, which is the
    // normal shape of a real corpus and must not read as an outage.
    const status: DropPassResult['status'] = failedHard || (counts.written === 0 && counts.failed > 0) ? 'failed' : 'finished';
    if (!detail) {
      detail = counts.written === 0 && counts.failed === 0 && counts.skipped === 0
        ? 'There was nothing waiting to be written.'
        : `${counts.written.toLocaleString()} document(s) written`
          + `${counts.failed ? `, ${counts.failed.toLocaleString()} failed` : ''}`
          + `${counts.skipped ? `, ${counts.skipped.toLocaleString()} held until their security marking is mapped` : ''}.`
          + ' Nothing has been captured yet: custody passes only when the EDRMS returns a record number.';
    }
    await this.closeBatch(council, batchId, status, counts, manifestPath, detail);
    const kept = await this.discardIdleBatch(council, batchId,
      { userId: opts.userId, status, changed, written: counts.written, failed: counts.failed, manifestPath });

    return { batchId: kept ? batchId : null, status, ...counts, manifestPath, detail, rows };
  }

  // =========================================================================
  //  Filling the queue for documents that were described before it existed
  // =========================================================================
  /**
   * Migration 0238 queues a document BY DESCRIBING IT — the trigger on
   * `platform.record_metadata` — so nothing captured from now on can be missed.
   * This is the other end: everything the council already holds, described before
   * the drop was configured, which the trigger will never see.
   *
   * The insert uses the SAME conflict clause as the trigger, partial index and
   * all. Two spellings of "one open capture per document" is two chances for this
   * to insert a second open row for a document the trigger already queued, and a
   * second open row means the document is written to the EDRMS twice.
   */
  async enqueueBacklog(
    council: string,
    scope: { registers?: string[]; from?: string; to?: string; limit?: number },
  ): Promise<{ queued: number; alreadyOpen: number; alreadyCaptured: number; held: number }> {
    const params: any[] = [];
    let where = '';
    const registers = Array.isArray(scope?.registers) ? scope.registers.map((r) => String(r).trim()).filter(Boolean).slice(0, 100) : [];
    if (registers.length) { params.push(registers); where += ` AND m.register_code = ANY($${params.length})`; }
    // The date bound falls back to `registered_at` for a document with no date of
    // its own, exactly as the export's scope does — excluding those silently would
    // make a date-scoped backfill quietly incomplete.
    if (scope?.from) { params.push(String(scope.from).slice(0, 10)); where += ` AND COALESCE(m.document_date, m.registered_at::date) >= $${params.length}`; }
    if (scope?.to) { params.push(String(scope.to).slice(0, 10)); where += ` AND COALESCE(m.document_date, m.registered_at::date) <= $${params.length}`; }

    const requested = Number(scope?.limit);
    // Bounded in both directions. A backlog pass that tried to queue four hundred
    // thousand rows in one statement would hold a long transaction against the
    // table the capture trigger writes into, which stalls every upload in the
    // building.
    const limit = Math.max(1, Math.min(10_000, Number.isFinite(requested) && requested > 0 ? requested : 1000));
    params.push(limit);

    const inserted = await this.tenant.query<{ id: string }>(council,
      `INSERT INTO platform.edrms_capture
         (capture_token, blob_table, blob_column, row_id, register_code, external_container, title, security_marking)
       SELECT 'lg-' || encode(gen_random_bytes(4), 'hex') || '-' || encode(gen_random_bytes(4), 'hex'),
              m.blob_table, m.blob_column, m.row_id,
              m.register_code, m.external_container, m.title, m.security_marking
         FROM platform.record_metadata m
        WHERE m.custodian = 'lgerp'${where}
          AND NOT EXISTS (
                -- "No OPEN capture row", which is what uq_edrms_capture_open
                -- means: a document that was genuinely captured and has since
                -- been handed back to LGERP (custodian reset, a deliberate
                -- re-capture) is queueable again, and one still on its way is not.
                SELECT 1 FROM platform.edrms_capture c
                 WHERE c.blob_table = m.blob_table AND c.blob_column = m.blob_column
                   AND c.row_id = m.row_id AND c.status <> 'captured')
        ORDER BY m.registered_at
        LIMIT $${params.length}
       ON CONFLICT (blob_table, blob_column, row_id) WHERE status <> 'captured' DO NOTHING
       RETURNING id`, params);

    const seen = (await this.tenant.query<{ open: string; captured: string; held: string }>(council,
      `SELECT count(*) FILTER (WHERE c.status NOT IN ('captured'))::int AS open,
              count(*) FILTER (WHERE c.status = 'captured')::int        AS captured,
              count(*) FILTER (WHERE c.status = 'pending' AND c.status_detail IS NOT NULL)::int AS held
         FROM platform.record_metadata m
         JOIN platform.edrms_capture c
           ON c.blob_table = m.blob_table AND c.blob_column = m.blob_column AND c.row_id = m.row_id
        WHERE true${where}`, params.slice(0, params.length - 1)))[0];

    return {
      queued: inserted.length,
      // Counted AFTER the insert, so "already open" is every open row in scope
      // including the ones this call just made — which is what the number means to
      // somebody reading it: this is how much work is now waiting.
      alreadyOpen: Number(seen?.open || 0),
      alreadyCaptured: Number(seen?.captured || 0),
      held: Number(seen?.held || 0),
    };
  }

  // =========================================================================
  //  One document
  // =========================================================================
  /**
   * Read it wherever it lives, decrypt it, prove it is what the register says,
   * stage it, prove what landed, and only then let the council's watcher see it.
   *
   * Nothing thrown in here escapes to the pass. See the header, point 2.
   */
  private async writeOne(
    council: string,
    cfg: DropConfig,
    root: DropRoot & { realPath: string },
    folders: DropFolders,
    batchId: string,
    cap: any,
    written: CaptureRecord[],
  ): Promise<DropRowResult> {
    const token = String(cap.capture_token);
    const base: DropRowResult = {
      token, status: 'failed', title: cap.title ?? null, register: cap.register_code ?? null,
      documentPath: null, bytes: 0, detail: null,
    };
    let staged: string | null = null;

    try {
      // ---- 5. the description and the row beside the bytes -----------------
      // The blob column is looked up in the storage registry rather than
      // enumerated here. attachment-columns.ts's header is three paragraphs about
      // why: the eleventh blob column must become capturable by appearing in that
      // list, not by anybody remembering this file exists.
      const src = RECORD_COLUMNS.find((c) => c.table === cap.blob_table && c.column === cap.blob_column);
      if (!src) {
        throw new Error(
          `${cap.blob_table}.${cap.blob_column} is not one of the places LGERP stores documents as records, so this row cannot be written. `
          + 'It was queued against a blob column that no longer has a records specification.');
      }
      const row = await this.describe(council, src, String(cap.row_id));
      if (!row) throw new Error('This document no longer has a records description, so there is nothing to tell the EDRMS about it. Describe it, or run the records metadata backfill.');

      // ---- 6. RULE 3: a marking with no mapping is not dropped --------------
      const marking = String(row.security_marking ?? cap.security_marking ?? 'council');
      const access = this.accessFor(cfg, marking);
      if (cfg.require_access_mapping && !access) {
        // The row WAITS. Not failed (nothing is wrong with it), not skipped
        // (it is still going), and no attempt consumed — an attempt is a try that
        // did not work, and this has not been tried. A confidential legal advice
        // arriving in an EDRMS with whatever the ingestion's default access
        // happens to be, which on most installs is "everyone", is the outcome
        // this branch exists to make impossible.
        const why = `Waiting: this council has not said what its EDRMS calls the security marking "${marking}". `
          + 'Add it to the access mapping in Administration → EDRMS, and this document is written on the next pass. '
          + 'Until then it is not sent, because a document sent with no access control takes the ingestion\'s default, which is usually everyone.';
        await this.tenant.query(council,
          `UPDATE platform.edrms_capture SET status_detail = $2, batch_id = $3, updated_at = now() WHERE id = $1`,
          [cap.id, why, batchId]);
        return { ...base, status: 'held', detail: why };
      }

      // ---- 5b. the bytes, FOLLOWING THE ROW --------------------------------
      // `storage` and `storage_key` come off the row, never off the current
      // configuration, exactly as records-export.service.ts does it: a council can
      // be half way through a relocation, and a writer that used the current
      // setting would be complete only on a council that had never changed it.
      const ref = { council, table: src.table, column: src.column, rowKey: String(cap.row_id) };
      const where = String(row.storage || 'database');
      let plain: Buffer;
      if (where === 'database') {
        const got = await this.tenant.query<{ blob: Buffer | null }>(council,
          `SELECT ${src.column} AS blob FROM ${src.table} WHERE id = $1`, [cap.row_id]);
        const stored = got[0]?.blob ?? null;
        if (!stored) throw new Error('The row says its bytes are in the database and the column is empty.');
        plain = await this.storage.get(ref, 'database', null, stored);
      } else {
        if (!row.storage_key) throw new Error(`The row says its bytes are in ${where} storage but records no key for them.`);
        // The underlying error is REWORDED rather than passed through. A raw
        // ENOENT carries the absolute path of the object on this server, and this
        // message is shown on a screen and downloaded in a CSV that gets
        // forwarded — the internal layout of the council's file share is not the
        // records officer's to hold, and the fact they need is that the object
        // the row points at is not there.
        plain = await this.storage.get(ref, where, String(row.storage_key), null).catch((e: any) => {
          const code = e?.code || (/ENOENT/.test(String(e?.message)) ? 'ENOENT' : '');
          throw new Error(code === 'ENOENT'
            ? `The bytes for this document are not in ${where} storage — the row points at an object that is not there. Run the attachment consistency check.`
            : `The bytes for this document could not be read from ${where} storage (${this.tidy(e) || code || 'unknown error'}).`);
        });
      }

      // ---- 7. is this what the register says it is? ------------------------
      const sha = createHash('sha256').update(plain).digest('hex');
      if (row.checksum_sha256 && String(row.checksum_sha256) !== sha) {
        throw new Error(
          `The stored file does not match the checksum the register holds for it (expected ${String(row.checksum_sha256).slice(0, 16)}…, got ${sha.slice(0, 16)}…). `
          + 'It was NOT written to the EDRMS drop folder. Run the attachment consistency check.');
      }

      // ---- 8. stage, fsync, read back, and only then let it be seen ---------
      const ext = extensionFor(row.file_name, row.mime_type);
      const stem = sanitiseSegment(String(row.title ?? '').trim() || String(row.file_name ?? '').replace(/\.[^.]*$/, ''), 'document');
      const leaf = `${token}-${stem}.${ext}`;
      staged = await resolveInsideDrop(folders.staging, [`${token}.${ext}`]);
      await this.writeDurable(staged, plain);

      // Read back, not trusted. A short write, a full disk that reported success,
      // a network share that dropped the tail: all of them produce a file that
      // looks present and is not the document. A truncated PDF ingested as a
      // record is worse than no record — it is a record that says it is the
      // document and is not.
      const back = createHash('sha256').update(await readFile(staged)).digest('hex');
      if (back !== sha) {
        // The ONE delete in this service, and it is of a staging temp file that
        // nothing has ever seen. See the header, point 4.
        await rm(staged, { force: true }).catch(() => undefined);
        staged = null;
        throw new Error(`The file was written but read back different (${back.slice(0, 16)}… instead of ${sha.slice(0, 16)}…). It was not put in the outbox.`);
      }

      // ---- the layout, every segment sanitised and then checked again -------
      const folderSegs = this.layoutSegments(cfg, row, cap);
      const target = await resolveInsideDrop(folders.outbox, [...folderSegs, leaf]);

      // THE DOCUMENT FIRST. Rename within one filesystem is atomic, so the
      // council's watcher sees a complete file or no file — never a growing one.
      await rename(staged, target);
      staged = null;

      const rec = this.captureRecord(cfg, cap, row, {
        documentPath: this.relPath(root.realPath, target),
        checksum: sha,
        bytes: plain.length,
        access,
      });

      // THEN THE SIDECAR, because the sidecar is what most ingestions are
      // configured to trigger on. A sidecar that lands first is an ingestion
      // reading a document that is not there yet.
      let sidecarRel: string | null = null;
      if (cfg.sidecar_format !== 'none') {
        const sidecarExt = cfg.sidecar_format === 'xml' ? 'xml' : 'json';
        const body = cfg.sidecar_format === 'xml' ? sidecarXml(rec, this.sidecarCfg(cfg, council)) : sidecarJson(rec, this.sidecarCfg(cfg, council));
        const sidecarStaged = await resolveInsideDrop(folders.staging, [`${token}.${sidecarExt}`]);
        await this.writeDurable(sidecarStaged, Buffer.from(body, 'utf8'));
        const sidecarTarget = await resolveInsideDrop(folders.outbox, [...folderSegs, `${leaf}.${sidecarExt}`]);
        await rename(sidecarStaged, sidecarTarget);
        sidecarRel = this.relPath(root.realPath, sidecarTarget);
      }

      // AND THE MARKER LAST OF ALL, for an ingestion that wants an explicit
      // signal rather than trusting file order. Zero bytes: it says "both of the
      // files above are complete" and nothing else.
      if (cfg.completion_marker) {
        const markerStaged = await resolveInsideDrop(folders.staging, [`${token}.done`]);
        await this.writeDurable(markerStaged, Buffer.alloc(0));
        await rename(markerStaged, await resolveInsideDrop(folders.outbox, [...folderSegs, `${token}.done`]));
      }

      // ---- 9. what was written, relative to the drop root ------------------
      await this.tenant.query(council,
        `UPDATE platform.edrms_capture
            SET status = 'written', status_detail = NULL, last_error = NULL,
                document_path = $2, sidecar_path = $3, checksum_sha256 = $4, byte_size = $5,
                written_at = now(), batch_id = $6, updated_at = now()
          WHERE id = $1`,
        [cap.id, rec.documentPath, sidecarRel, sha, plain.length, batchId]);

      written.push(rec);
      return { ...base, status: 'written', documentPath: rec.documentPath, bytes: plain.length, detail: null };
    } catch (e) {
      // A staging file left behind by a failure between the write and the rename
      // would sit in `staging/` for ever. It has never been visible to the
      // council's watcher, so removing it is not a disposal of anything — see the
      // header, point 4.
      if (staged) await rm(staged, { force: true }).catch(() => undefined);
      const message = this.tidy(e);
      await this.tenant.query(council,
        `UPDATE platform.edrms_capture
            SET status = 'failed', attempts = attempts + 1, last_error = $2, batch_id = $3, updated_at = now()
          WHERE id = $1`,
        [cap.id, message, batchId]).catch((err) => this.log.warn(`Could not record an EDRMS drop failure for ${token}: ${err.message}`));
      return { ...base, status: 'failed', detail: message };
    }
  }

  // =========================================================================
  //  The pieces
  // =========================================================================
  private async config(council: string): Promise<DropConfig> {
    const row = (await this.tenant.query<any>(council,
      `SELECT enabled, root_id, profile, sidecar_format, manifest_format, completion_marker, folder_layout,
              batch_size, stale_after_days, require_access_mapping, access_control_map, record_type_map
         FROM platform.edrms_drop_config WHERE id = 1`))[0];
    // The singleton row is inserted by migration 0238, so its absence means a
    // database that has not been migrated. Defaults that are switched OFF are the
    // only safe reading of that: an adapter that invented a configuration would be
    // an adapter writing documents somewhere nobody asked it to.
    return {
      enabled: !!row?.enabled,
      root_id: row?.root_id ?? null,
      profile: (row?.profile ?? 'generic') as DropProfile,
      sidecar_format: (row?.sidecar_format ?? 'json'),
      manifest_format: (row?.manifest_format ?? 'csv'),
      completion_marker: !!row?.completion_marker,
      folder_layout: (row?.folder_layout ?? 'flat'),
      batch_size: Number(row?.batch_size ?? 200),
      stale_after_days: Number(row?.stale_after_days ?? 14),
      require_access_mapping: row?.require_access_mapping !== false,
      access_control_map: (row?.access_control_map ?? {}) as Record<string, string>,
      record_type_map: (row?.record_type_map ?? {}) as Record<string, string>,
    };
  }

  /** What the council's EDRMS calls the access this marking implies, or null when
   *  they have not said. Matched case-insensitively because a marking is typed in
   *  one place and mapped in another, and 'Confidential' and 'confidential' being
   *  two different answers would hold rows up for a reason nobody can see. */
  private accessFor(cfg: DropConfig, marking: string): string | null {
    const map = cfg.access_control_map || {};
    const want = String(marking ?? '').trim();
    if (!want) return null;
    const direct = map[want];
    if (direct != null && String(direct).trim() !== '') return String(direct).trim();
    const hit = Object.keys(map).find((k) => k.trim().toLowerCase() === want.toLowerCase());
    const v = hit == null ? null : map[hit];
    return v != null && String(v).trim() !== '' ? String(v).trim() : null;
  }

  /**
   * The documents this pass will work on, claimed so a second pass cannot take
   * them. `FOR UPDATE ... SKIP LOCKED` inside an UPDATE ... FROM is the repo's
   * competing-consumers pattern (jobs/job.service.ts) — the select and the claim
   * are ONE statement, so there is no window in which two passes claim one row.
   *
   * There is no 'claimed' status on `edrms_capture` and there should not be — the
   * statuses in migration 0238 are about the DOCUMENT's journey, not about which
   * worker is holding it. So the claim is the batch id: a pending row stamped with
   * this batch belongs to this pass. A row left stamped by a pass that died is
   * picked up again once that batch is no longer 'running', which is what the
   * second arm of the batch test below is for.
   */
  private async claimRows(council: string, batchId: string, limit: number): Promise<any[]> {
    // Rows HELD by rule 3 are deliberately claimed again on every pass. The thing
    // that unblocks them is a council adding a mapping, and nothing else would
    // ever re-test that — a held row excluded from the queue would stay held after
    // the mapping was added, which is the silent stall this module exists to avoid.
    return this.tenant.query<any>(council,
      `UPDATE platform.edrms_capture c
          SET batch_id = $1, updated_at = now()
         FROM (
              SELECT id FROM platform.edrms_capture
               WHERE status = 'pending'
                 -- Past the ceiling a row waits for a person. See MAX_WRITE_ATTEMPTS.
                 AND attempts < $2
                 AND (batch_id IS NULL
                      OR batch_id IN (SELECT id FROM platform.edrms_batch WHERE status <> 'running'))
                 -- The live Content Manager connector (0454) owns the queue while
                 -- it is on; the folder takes only what it handed over.
                 AND (fell_back_at IS NOT NULL
                      OR NOT EXISTS (SELECT 1 FROM platform.cm_connector_config k WHERE k.id = 1 AND k.enabled))
                 AND sent_via IS DISTINCT FROM 'api'
               ORDER BY queued_at
               LIMIT $3
                 FOR UPDATE SKIP LOCKED
         ) AS due
        WHERE c.id = due.id
    RETURNING c.id, c.capture_token, c.blob_table, c.blob_column, c.row_id,
              c.register_code, c.external_container, c.title, c.security_marking, c.status_detail`,
      [batchId, MAX_WRITE_ATTEMPTS, limit]);
  }

  /** Everything about one document that is not its bytes: its description, the row
   *  beside the bytes, and the sentence that decides how long it is kept. */
  private async describe(council: string, src: RecordColumn, rowId: string): Promise<any | null> {
    const rows = await this.tenant.query<any>(council,
      // `document_date` is cast to text IN THE DATABASE for the reason
      // records-export.service.ts gives: node-pg hands a `date` column back as a
      // JavaScript Date in the server's local time zone, and slicing its string
      // form yields a weekday rather than a date.
      `SELECT m.title, to_char(m.document_date, 'YYYY-MM-DD') AS document_date, m.author,
              m.register_code, m.document_type, m.record_class, m.disposal_class, m.security_marking,
              m.external_container, m.edrms_record_type, m.source_system, m.source_reference, m.custodian,
              t.${src.nameCol} AS file_name,
              ${src.mimeCol ? `t.${src.mimeCol}` : 'NULL'} AS mime_type,
              ${src.checksumCol ? `t.${src.checksumCol}` : 'NULL'} AS checksum_sha256,
              ${src.external ? `t.${src.external.storageCol}` : `'database'`} AS storage,
              ${src.external ? `t.${src.external.keyCol}` : 'NULL'} AS storage_key,
              s.trigger_code AS "sentenceTrigger",
              ${CLASS_COLUMNS}
         FROM platform.record_metadata m
         JOIN ${src.table} t ON t.id = m.row_id
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id
         LEFT JOIN disposal.class     c ON c.id = s.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = $3`,
      [src.table, src.column, rowId]);
    return rows[0] ?? null;
  }

  /** One document as the EDRMS will hold it. */
  private captureRecord(
    cfg: DropConfig,
    cap: any,
    row: any,
    landed: { documentPath: string; checksum: string; bytes: number; access: string | null },
  ): CaptureRecord {
    const legs: Array<{ name?: string | null }> = Array.isArray(row.triggers) ? row.triggers : [];
    const register = row.register_code ?? cap.register_code ?? null;
    return {
      token: String(cap.capture_token),
      documentPath: landed.documentPath,
      title: String(row.title ?? cap.title ?? row.file_name ?? 'Document'),
      documentDate: row.document_date ?? null,
      author: row.author ?? null,
      register,
      documentType: row.document_type ?? null,
      /* The document's OWN answer wins. `record_type_map` is the council's
       * register-level fallback for documents described before a type mapping
       * existed — a fallback, not a second answer: 0234 put `edrms_record_type` on
       * the document precisely so that what was decided at capture is what is
       * sent, even after the mapping behind it has changed. */
      edrmsRecordType: row.edrms_record_type ?? (register ? (cfg.record_type_map || {})[register] ?? null : null),
      recordClass: row.record_class ?? null,
      /* The class the SENTENCE resolved to, spelled the way every other screen
       * spells it (`classRef` — one rule, so 'FA450 FA450-12.01' cannot appear on
       * half the screens and not the other half). `m.disposal_class` is the text
       * the description carries and is the fallback for a document nothing has
       * sentenced. */
      disposalClass: row.classId ? classRef(row.authority, row.classNo) : (row.disposal_class ?? null),
      retentionStatement: row.classId
        ? retentionPhrase({
            disposalAction: row.disposalAction, requiresReview: row.requiresReview,
            retentionYears: row.retentionYears, triggers: row.triggers, useEarliest: row.useEarliest,
          })
        : null,
      disposalTrigger: legs.map((l) => String(l?.name ?? '').trim()).filter(Boolean).join('; ') || (row.sentenceTrigger ?? null),
      container: row.external_container ?? cap.external_container ?? null,
      businessReference: row.external_container ?? cap.external_container ?? null,
      accessControl: landed.access,
      securityMarking: row.security_marking ?? cap.security_marking ?? null,
      fileName: row.file_name ?? null,
      mimeType: row.mime_type ?? null,
      checksumSha256: landed.checksum,
      byteSize: landed.bytes,
      sourceSystem: row.source_system ?? null,
      sourceReference: row.source_reference ?? null,
    };
  }

  private sidecarCfg(cfg: DropConfig, council: string): SidecarConfig {
    return { profile: cfg.profile, council, build: APP_BUILD };
  }

  /**
   * The folders inside the outbox, per `folder_layout`.
   *
   * Every segment goes through `sanitiseSegment` — the export's, not a second one
   * — because a register code and a container are free text an officer typed, and
   * `by_container` turns both of them into folder names on a Windows share. It
   * handles traversal, the reserved DOS device names, trailing dots and spaces and
   * the length budget; resolveInsideDrop then measures containment independently,
   * because a sanitiser is code and containment is a fact.
   */
  private layoutSegments(cfg: DropConfig, row: any, cap: any): string[] {
    if (cfg.folder_layout === 'flat') return [];
    const register = sanitiseSegment(row.register_code ?? cap.register_code, 'Unclassified');
    if (cfg.folder_layout === 'by_register') return [register];
    // A document with no container at all goes under `_Unfiled`, named so it sorts
    // to the top: those are the rows a records officer needs to look at.
    return [register, sanitiseSegment(row.external_container ?? cap.external_container, '_Unfiled')];
  }

  /**
   * Write bytes and make sure they are actually on the disk.
   *
   * `fh.sync()` flushes the file's own data; the DIRECTORY is fsynced separately
   * because on a crash a file whose data is durable but whose directory entry is
   * not simply is not there — and a rename out of a staging folder that was never
   * durable would move a file that does not exist. Both are what rule 2's "read it
   * back and prove it" is standing on.
   */
  private async writeDurable(path: string, bytes: Buffer): Promise<void> {
    const fh = await open(path, 'w');
    try {
      await fh.writeFile(bytes);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await this.fsyncDir(path.slice(0, path.lastIndexOf(sep)) || sep);
  }

  /** Fsync a directory, where the platform allows it.
   *
   *  Windows does not let a process open a directory as a file, so this is a
   *  no-op there and must be — throwing would make every single document fail on
   *  the platform this product is actually installed on. The read-back check after
   *  every write is what carries the guarantee in either case; the directory
   *  fsync narrows the window on a power loss on POSIX and is worth having where
   *  it works. */
  private async fsyncDir(dir: string): Promise<void> {
    let fh: Awaited<ReturnType<typeof open>> | null = null;
    try {
      fh = await open(dir, 'r');
      await fh.sync();
    } catch {
      /* not supported on this platform or this filesystem — see above */
    } finally {
      if (fh) await fh.close().catch(() => undefined);
    }
  }

  /** The manifest of one batch, staged and renamed like everything else — a
   *  half-written manifest is exactly as dangerous as a half-written document,
   *  because it is the file the loader reads. */
  private async writeManifest(
    cfg: DropConfig,
    root: DropRoot & { realPath: string },
    folders: DropFolders,
    batchId: string,
    written: CaptureRecord[],
  ): Promise<string> {
    const format = cfg.manifest_format as ManifestFormat;
    const { header, rows } = manifestRows(written, { profile: cfg.profile, build: APP_BUILD });
    const bytes = encodeManifest(header, rows, format);
    const name = `_lgerp-manifest-${batchId}.${manifestExtension(format)}`;
    const staged = await resolveInsideDrop(folders.staging, [name]);
    await this.writeDurable(staged, bytes);
    const target = await resolveInsideDrop(folders.outbox, [name]);
    await rename(staged, target);
    return this.relPath(root.realPath, target);
  }

  // =========================================================================
  //  The batch row
  // =========================================================================
  private async openBatch(
    council: string, env: string, rootId: string | null, rootReal: string | null,
    userId: string | null, status: 'running' | 'refused', detail: string | null,
  ): Promise<string> {
    const rows = await this.tenant.query<{ id: string }>(council,
      `INSERT INTO platform.edrms_batch (status, environment, root_id, root_real_path, started_by, detail, finished_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $1 = 'refused' THEN now() END)
       RETURNING id`,
      [status, env, rootId, rootReal, userId, detail]);
    return rows[0].id;
  }

  private async closeBatch(
    council: string, batchId: string, status: 'finished' | 'failed',
    counts: { written: number; failed: number; skipped: number; bytes: number },
    manifestPath: string | null, detail: string,
  ): Promise<void> {
    const done = await this.tenant.query<{ id: string }>(council,
      `UPDATE platform.edrms_batch
          SET status = $2, finished_at = now(), written = $3, failed = $4, skipped = $5,
              bytes = $6, manifest_path = $7, detail = $8
        -- A PASS THAT HAS ALREADY BEEN REAPED DOES NOT GET TO SAY IT FINISHED.
        -- This only happens where a pass went quiet for a quarter of an hour and
        -- then came back, which means the reaper has already put its unwritten
        -- rows on the queue and told a records officer so. Overwriting that with
        -- "finished" would take the interruption off the screen while leaving the
        -- released rows released, and the next pass would then look like it had
        -- written documents twice for no reason anybody could see.
        WHERE id = $1 AND reaped_at IS NULL
    RETURNING id`,
      [batchId, status, counts.written, counts.failed, counts.skipped, counts.bytes, manifestPath, detail]);
    if (!done.length) {
      this.log.warn(
        `EDRMS drop batch ${batchId} finished after it had already been treated as interrupted, so its result was not recorded over `
        + 'the interruption. The pass went quiet for longer than the reaping threshold; check whether the file share is stalling.');
    }
  }

  // =========================================================================
  //  Still here / no longer here
  // =========================================================================
  /**
   * Say "still here" until the returned function is called.
   *
   * The same shape as JobWorker's beat and for the same reason: `heartbeat_at`
   * written once when the batch is opened would measure how long ago the pass
   * STARTED, not whether anything is still happening in it, and the reaper would
   * then release the rows of a live pass writing one large document across a slow
   * share — which writes that document into the council's ingestion folder twice.
   *
   * `unref` so a pass in flight when the process is asked to stop does not hold
   * the event loop open; the reaper is what covers a pass that ends that way.
   */
  private beat(council: string, batchId: string): () => void {
    let lost = false;
    const timer = setInterval(() => {
      void this.tenant.query<{ ok: boolean }>(council,
        `UPDATE platform.edrms_batch SET heartbeat_at = now()
          WHERE id = $1 AND status = 'running' RETURNING true AS ok`, [batchId])
        .then((held) => {
          if (held.length || lost) return;
          lost = true;
          // We no longer own this batch: it went quiet long enough to be reaped,
          // and the rows it had claimed and not written are back on the queue.
          // Nothing here can stop the pass, but an operator must not have to
          // infer this from a document arriving twice.
          this.log.warn(
            `EDRMS drop batch ${batchId} was treated as interrupted while this pass was still running. `
            + 'The pass stopped reporting for longer than the reaping threshold, which usually means the file share stalled.');
        })
        .catch(() => undefined);
    }, EDRMS_DROP_HEARTBEAT_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /**
   * End batches whose pass stopped breathing, and put the documents they were
   * holding back on the queue.
   *
   * WHAT THIS REPAIRS. `runPass` opens a batch at 'running' and only `closeBatch`
   * moves it off that, so an API stopped mid-pass leaves the batch at 'running'
   * for ever — and `claimRows` refuses any pending row stamped with a running
   * batch, so every document that pass had claimed and not yet written is
   * invisible to every later pass. `requeue` will not take them either; it
   * accepts 'failed' and 'rejected' and these are 'pending'. Left alone they are
   * rule 4's failure in the writer's own claim mechanism: documents silently
   * never captured, found at audit.
   *
   * WHICH ROWS COME BACK, EXACTLY. Only `status = 'pending'` rows still pointing
   * at the dead batch. A row that batch actually WROTE is 'written', and
   * `edrms_capture_written_chk` guarantees such a row has its path, its checksum
   * and its `written_at` — its document is in the outbox and the council's
   * ingestion may already have taken it, so returning it to the queue would write
   * it a second time and make a second record. Status is therefore the whole
   * predicate and nothing widens it. A row the pass FAILED is 'failed' and stays
   * a person's decision through `requeue`, exactly as it was before.
   *
   * ONE STATEMENT, so several API instances against one database are safe: the
   * first to reach the batch row takes its lock and moves it off 'running', and
   * every other instance re-qualifies against the updated row and matches
   * nothing. There is no in-process flag anywhere in this, because an in-process
   * flag is a promise about one process and this product runs several.
   */
  async reapInterrupted(council: string): Promise<Array<{ batchId: string; released: number }>> {
    return this.tenant.query<{ batchId: string; released: number }>(council,
      /* The batch row is written ONCE, with the count folded into its sentence as
       * a subquery, rather than being updated a second time by a later CTE.
       * Postgres gives every sub-statement of one command the same snapshot and
       * says plainly that updating one row twice in a single statement has
       * unpredictable results — so the count below and the rows `released`
       * actually releases are the same set read from the same snapshot, and the
       * sentence cannot end up naming a number the statement did not do. */
      `WITH dead AS (
            UPDATE platform.edrms_batch b
               SET status = 'failed', finished_at = now(), reaped_at = now(),
                   detail = 'This pass was interrupted and did not finish — the API stopped while it was writing. '
                         || (SELECT count(*) FROM platform.edrms_capture c
                              WHERE c.batch_id = b.id AND c.status = 'pending')
                         || ' document(s) it had claimed have been put back on the queue and are written by the next pass. '
                         || 'Everything it had already written is in the outbox and has not been touched, so nothing has been lost. '
                         || 'If this keeps happening, ask whoever supports this installation when the server restarts.'
             WHERE b.status = 'running'
               AND b.heartbeat_at < now() - ($1 || ' milliseconds')::interval
         RETURNING b.id AS "batchId",
                   (SELECT count(*)::int FROM platform.edrms_capture c
                     WHERE c.batch_id = b.id AND c.status = 'pending') AS released
       ), released AS (
            /* The claim is the batch id (there is no 'claimed' status on a
             * capture row and 0238 says why), so releasing a row is clearing the
             * stamp. It has to be CLEARED rather than left pointing at a batch
             * that is now 'failed': a row still carrying a dead batch's id would
             * read on the screen as though that pass had done something with it.
             *
             * The status test below is the whole safety of this fix. A row that
             * batch WROTE is 'written' — its document is in the outbox and may
             * already have been ingested — and putting that back on the queue is
             * the second record in the council's EDRMS that 0241's header is
             * about. Nothing widens this predicate. */
            UPDATE platform.edrms_capture c
               SET batch_id = NULL, updated_at = now()
              FROM dead d
             WHERE c.batch_id = d."batchId" AND c.status = 'pending'
         RETURNING c.id
       )
       SELECT "batchId", released FROM dead`,
      [String(EDRMS_DROP_STALE_MS)]);
  }

  /**
   * An automatic pass that changed nothing does not leave a row behind.
   *
   * THE NOISE THIS ENDS. A council that has left documents held on an unmapped
   * security marking (rule 3) has a queue that never empties, so a cycle runs on
   * the return-look clock, claims the held rows, re-tests them, finds them still
   * held and writes a batch row saying so — about ninety-six rows a day, every one
   * of them the same sentence about the same twelve documents. `edrms_batch` is
   * 0238's "evidence that a pass happened at all", and evidence nobody can read
   * is not evidence: the refused row that matters ends up buried under copies of
   * a row that means nothing happened.
   *
   * THE RE-TESTING IS NOT WHAT STOPS. Held rows are still claimed and re-tested on
   * every pass, which is the only thing that releases them when a council finally
   * adds the mapping. What stops is the paperwork of a pass that found nothing to
   * do — the same reasoning `EdrmsDropScheduleService.runCycle` already applies
   * when it declines to open a pass at all for an empty queue, and the same
   * exception: a HAND-RUN pass always keeps its row, because somebody pressed a
   * button and is owed an answer even when the answer is "nothing happened".
   *
   * Deleting is safe here in a way it is nowhere else in this module. Rule 6 is
   * about documents, capture rows and return files — the things that are the
   * council's — and this removes a row this same pass created seconds ago that
   * records nothing that happened. `edrms_capture.batch_id` is ON DELETE SET NULL,
   * so the held rows it was holding come back to an unstamped queue, which is
   * where they would have been had the pass never opened.
   */
  private async discardIdleBatch(
    council: string, batchId: string,
    facts: {
      userId: string | null; status: DropPassResult['status']; changed: boolean;
      written: number; failed: number; manifestPath: string | null;
    },
  ): Promise<boolean> {
    // Every one of these has to be true. `changed` is what the pass believes;
    // `written` and `failed` are counted off the capture rows, which is the
    // authority wherever the two disagree (see point 12 above), so the discard
    // has to satisfy both before it removes anything.
    const idle = facts.userId === null
      && facts.status === 'finished'
      && !facts.changed
      && facts.written === 0
      && facts.failed === 0
      && facts.manifestPath === null;
    if (!idle) return true;
    try {
      const gone = await this.tenant.query<{ id: string }>(council,
        // Re-stated in the predicate rather than trusted from above: a row that
        // has since been reaped, or that somehow wrote something, is evidence and
        // is not removed by a pass that thinks it was idle.
        `DELETE FROM platform.edrms_batch
          WHERE id = $1 AND status = 'finished' AND reaped_at IS NULL
            AND written = 0 AND failed = 0 AND bytes = 0 AND manifest_path IS NULL
      RETURNING id`,
        [batchId]);
      return gone.length === 0;
    } catch (e: any) {
      // Best effort. A pass row that could not be tidied away is noise on a
      // screen; a pass that failed because it could not tidy up would be an
      // outage. The documents are unaffected either way.
      this.log.debug?.(`Could not discard the idle EDRMS drop batch ${batchId}: ${e?.message || e}`);
      return true;
    }
  }

  private emptyResult(status: DropPassResult['status'], detail: string): DropPassResult {
    return { batchId: null, status, written: 0, failed: 0, skipped: 0, bytes: 0, manifestPath: null, detail, rows: [] };
  }

  // =========================================================================
  //  Odds and ends
  // =========================================================================
  /** A path as it is recorded on a capture row: relative to the drop root, with
   *  forward slashes whatever the server runs on. Migration 0238 says why it is
   *  never absolute — this is shown on a screen and exported in a CSV, and the
   *  internal layout of the council's file share is not the records officer's to
   *  hold. */
  private relPath(rootReal: string, full: string): string {
    return relative(rootReal, full).split(sep).join('/');
  }

  /** See `tidyDropError` at the top of this file: one spelling of "an error, as a
   *  records officer will read it", shared with the scheduler. */
  private tidy(e: unknown): string {
    return tidyDropError(e);
  }
}
