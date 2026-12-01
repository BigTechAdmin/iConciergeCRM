import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { environment } from '../config/environment';
import { APP_BUILD } from '../version';
import {
  CLAIM_FILE, DropRefusedError, DropRoot, dropRoots, prepareDropRoot, readClaim, requireDropRoot,
} from './drop-destination';
import { EDRMS_DROP_STALE_MS, edrmsAutoResumeAt } from './drop-schedule';

/* =============================================================================
 * EdrmsDropService — the configuration, the queue and the work lists.
 *
 * Everything on this screen exists to answer one question a records officer will
 * be asked at audit: WHERE IS THAT DOCUMENT. 0238's rule 4 names the failure —
 * "a council discovering at audit that eighteen months of documents were never
 * captured, because every error was swallowed by something trying to be tidy" —
 * and the way a queue stays honest is that nothing here hides a row. A capture
 * that failed, one the EDRMS refused, one a person skipped and one that has been
 * waiting a fortnight are all on a list with a sentence saying which and why.
 *
 * -----------------------------------------------------------------------------
 * TWO THINGS THIS SERVICE IS DELIBERATELY NOT
 * -----------------------------------------------------------------------------
 * It never transfers custody. That happens in `platform.edrms_take_custody()`,
 * called from the return reader and nowhere else, and every refusal below says
 * so out loud — a requeue or a skip of a `captured` row is refused HERE rather
 * than being allowed to produce a second record in the council's EDRMS for one
 * document.
 *
 * It never learns a path. `root_id` names one of the folders declared in
 * EDRMS_DROP_ROOTS in the environment file; a path typed on a screen and handed
 * to an unattended writer is arbitrary file write, which is the whole argument
 * in export-destination.ts's fence (a) and applies here with a schedule attached.
 * ===========================================================================*/

/** The values the CHECK constraints on `platform.edrms_drop_config` permit,
 *  restated here so a bad one is refused as a sentence a person can act on
 *  rather than as a Postgres 23514 arriving in the browser. */
const ENUMS: Record<string, { values: string[]; label: string }> = {
  profile: { values: ['generic', 'content_manager', 'objective', 'technologyone'], label: 'ingestion profile' },
  sidecarFormat: { values: ['json', 'xml', 'none'], label: 'sidecar format' },
  manifestFormat: { values: ['csv', 'tsv_utf16', 'none'], label: 'manifest format' },
  folderLayout: { values: ['flat', 'by_register', 'by_container'], label: 'folder layout' },
};

const CAPTURE_STATUSES = ['pending', 'written', 'captured', 'failed', 'rejected', 'skipped'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUEUE_LIMIT_MAX = 200;

/** Every column of the queue, spelled once. Two spellings of this list is two
 *  chances for the work list and the document tab to show different facts about
 *  the same row. */
const CAPTURE_COLUMNS = `
  c.id, c.capture_token AS "captureToken",
  c.blob_table AS "blobTable", c.blob_column AS "blobColumn", c.row_id AS "rowId",
  c.register_code AS "registerCode", c.external_container AS "externalContainer",
  c.title, c.security_marking AS "securityMarking",
  c.status, c.status_detail AS "statusDetail", c.attempts, c.last_error AS "lastError",
  c.batch_id AS "batchId", c.document_path AS "documentPath", c.sidecar_path AS "sidecarPath",
  c.checksum_sha256 AS "checksumSha256", c.byte_size AS "byteSize",
  c.queued_at AS "queuedAt", c.written_at AS "writtenAt", c.returned_at AS "returnedAt",
  c.edrms_record_number AS "edrmsRecordNumber", c.edrms_uri AS "edrmsUri",
  c.requeued_by AS "requeuedBy", c.requeued_at AS "requeuedAt"`;

/**
 * WHAT MAKES A CAPTURE STALE, written once.
 *
 * Both halves of `stale()` need it: the rows a records officer works through, and
 * the total printed above them. They used to be one statement and a
 * `rows.length`, which made the headline figure the size of the page rather than
 * the size of the problem. Two copies of this predicate would be the same defect
 * in a different shape - the tile would count one thing and the list would show
 * another, which is precisely what the summary view exists to prevent.
 *
 * It reads `edrms_drop_config` for the threshold, so both statements must have
 * `platform.edrms_drop_config cfg` in scope.
 */
const STALE_PREDICATE = `cfg.id = 1
  AND c.status = 'written'
  AND c.written_at < now() - make_interval(days => cfg.stale_after_days)`;

/** How many of the oldest stale captures the work list returns. The total beside
 *  it is counted in the database, so this bounds the payload rather than the
 *  council's knowledge of how bad the backlog is. */
const STALE_CAP = 500;

/**
 * WHICH DATABASE OWNS THIS DROP FOLDER.
 *
 * Rule 5's claim file names an environment AND the database behind it, because
 * "test" and "production" are not enough on their own: two councils on one server
 * are two production databases, and pointing both at one ingestion folder would
 * interleave two councils' documents in a single outbox. The database name is the
 * identity that distinguishes them, and it is the one thing a copied environment
 * file cannot bring with it.
 *
 * Exported so the writer and the reader ask the same question the same way.
 * Cached per council: it cannot change without a restart, and it is asked on
 * every pass.
 */
const instanceKeys = new Map<string, string>();
export async function instanceKeyFor(tenant: TenantService, council: string): Promise<string> {
  const key = String(council || '').toUpperCase();
  const hit = instanceKeys.get(key);
  if (hit) return hit;
  const rows = await tenant.query<any>(council, `SELECT current_database() AS db`);
  const value = `${key}@${rows[0]?.db ?? 'unknown'}`;
  instanceKeys.set(key, value);
  return value;
}

@Injectable()
export class EdrmsDropService {
  private readonly log = new Logger('EdrmsDrop');

  constructor(private readonly tenant: TenantService) {}

  // ===========================================================================
  // CONFIGURATION
  // ===========================================================================

  async getConfig(council: string): Promise<Record<string, any>> {
    const row = (await this.tenant.query<any>(council,
      `SELECT * FROM platform.edrms_drop_config WHERE id = 1`))[0] ?? null;
    return row ? shapeConfig(row) : shapeConfig({});
  }

  /**
   * Save part of the configuration without blanking the rest.
   *
   * COALESCE on every field, the same draft-preservation rule
   * RecordMetadataService.update() follows: a screen that sends three fields must
   * not silently clear the other twelve. The three OPTIONAL return columns are
   * the exception and are written with a three-state param — absent leaves them,
   * an empty string CLEARS them — because a council that stops receiving an error
   * column has to be able to say so, and COALESCE(NULLIF(...)) makes clearing
   * impossible.
   *
   * The merged row is validated in TypeScript BEFORE the update, not because the
   * CHECK constraints are untrusted but because a 23514 reaching a browser is not
   * something anybody can act on. Every constraint on the table has a sentence
   * here that says what to change.
   */
  async saveConfig(council: string, patch: Record<string, any>, userId: string | null): Promise<Record<string, any>> {
    const current = await this.getConfig(council);
    const p = patch || {};
    const has = (k: string) => Object.prototype.hasOwnProperty.call(p, k) && p[k] !== undefined;
    const merged: Record<string, any> = { ...current };
    for (const k of Object.keys(current)) if (has(k)) merged[k] = p[k];

    for (const [field, spec] of Object.entries(ENUMS)) {
      const v = String(merged[field] ?? '');
      if (!spec.values.includes(v)) {
        throw new BadRequestException(
          `"${v}" is not a ${spec.label} this adapter can write. Choose one of: ${spec.values.join(', ')}.`);
      }
    }
    const batchSize = Number(merged.batchSize);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 2000) {
      throw new BadRequestException(
        'One pass must write between 1 and 2000 documents. A pass holds a batch row open while it runs, and a council\'s '
        + 'corpus is six figures — the queue is worked off in passes, not in one run.');
    }
    const staleAfterDays = Number(merged.staleAfterDays);
    if (!Number.isInteger(staleAfterDays) || staleAfterDays < 1 || staleAfterDays > 365) {
      throw new BadRequestException(
        'Set "chase after" to between 1 and 365 days. This is the number that decides when a document written into the '
        + 'outbox and never heard of again reaches the work list, so it is the difference between finding out in a fortnight '
        + 'and finding out at audit.');
    }
    if (merged.sidecarFormat === 'none' && merged.manifestFormat === 'none') {
      throw new BadRequestException(
        'A document written with no sidecar and no manifest is a FILE, not a record, and an ingestion that takes it will '
        + 'invent the metadata from the filename. Keep at least one of the two — the sidecar beside each document, or the '
        + 'manifest for the batch — whichever the council\'s ingestion is configured to read.');
    }
    if (merged.returnEnabled && (!String(merged.returnTokenColumn ?? '').trim() || !String(merged.returnNumberColumn ?? '').trim())) {
      throw new BadRequestException(
        'A return file has to name both LGERP\'s token and the council\'s record number, so both column names are required. '
        + 'Custody never passes on a line that carries only one of them: our token with no record number is an acknowledgement, '
        + 'and an acknowledgement is not custody.');
    }

    if (merged.enabled) {
      /* TURNING THIS ON IS A MOMENT THAT DESERVES AN ANSWER.
       *
       * An enabled configuration pointing at a folder that does not resolve, or
       * at one another environment has claimed, is a writer that looks on and
       * silently does nothing — which is exactly how rule 4's eighteen months
       * start. So the save itself proves the folder: the root must resolve, and
       * `prepareDropRoot` must be able to claim it for this environment and this
       * database. Refused here, in front of the person who pressed Save, rather
       * than discovered by the first scheduled pass at 2am. */
      const rootId = String(merged.rootId ?? '').trim();
      if (!rootId) {
        const roots = await dropRoots();
        throw new BadRequestException(
          'Choose which declared drop folder this council\'s documents are written into before switching the adapter on. '
          + (roots.length
            ? `The folders this server has been given are: ${roots.map((r) => `${r.id} (${r.path})`).join(', ')}.`
            : 'No drop folder has been declared on this server. The administrator who installed LGERP sets EDRMS_DROP_ROOTS in '
              + 'the environment file to the council\'s ingestion folder and restarts the API — a path is deliberately not typed '
              + 'on this screen, because this writer runs unattended.'));
      }
      try {
        const root = await requireDropRoot(rootId);
        await prepareDropRoot(root, {
          environment: environment().name, instanceKey: await instanceKeyFor(this.tenant, council),
          council, build: APP_BUILD,
        });
      } catch (e: any) {
        if (e instanceof DropRefusedError) {
          throw new BadRequestException(
            `The adapter has not been switched on, because the drop folder cannot be used. ${e.message}`);
        }
        throw e;
      }
    }

    const sql = `
      UPDATE platform.edrms_drop_config SET
        enabled                = COALESCE($2::boolean, enabled),
        root_id                = CASE WHEN $3::text IS NULL THEN root_id ELSE NULLIF(btrim($3), '') END,
        profile                = COALESCE(NULLIF($4, ''), profile),
        sidecar_format         = COALESCE(NULLIF($5, ''), sidecar_format),
        manifest_format        = COALESCE(NULLIF($6, ''), manifest_format),
        completion_marker      = COALESCE($7::boolean, completion_marker),
        folder_layout          = COALESCE(NULLIF($8, ''), folder_layout),
        batch_size             = COALESCE($9::int, batch_size),
        stale_after_days       = COALESCE($10::int, stale_after_days),
        require_access_mapping = COALESCE($11::boolean, require_access_mapping),
        access_control_map     = COALESCE($12::jsonb, access_control_map),
        record_type_map        = COALESCE($13::jsonb, record_type_map),
        return_enabled         = COALESCE($14::boolean, return_enabled),
        return_token_column    = COALESCE(NULLIF($15, ''), return_token_column),
        return_number_column   = COALESCE(NULLIF($16, ''), return_number_column),
        return_uri_column      = CASE WHEN $17::text IS NULL THEN return_uri_column      ELSE NULLIF(btrim($17), '') END,
        return_checksum_column = CASE WHEN $18::text IS NULL THEN return_checksum_column ELSE NULLIF(btrim($18), '') END,
        return_error_column    = CASE WHEN $19::text IS NULL THEN return_error_column    ELSE NULLIF(btrim($19), '') END,
        auto_run               = COALESCE($20::boolean, auto_run),
        updated_by = $1, updated_at = now()
      WHERE id = 1
      RETURNING *`;

    const jsonParam = (v: any) => (v === undefined || v === null ? null : JSON.stringify(v));
    const row = await this.tenant.withUser(council, userId, async (c) => (await c.query<any>(sql, [
      userId,
      has('enabled') ? !!p.enabled : null,
      has('rootId') ? String(p.rootId ?? '') : null,
      has('profile') ? String(p.profile ?? '') : '',
      has('sidecarFormat') ? String(p.sidecarFormat ?? '') : '',
      has('manifestFormat') ? String(p.manifestFormat ?? '') : '',
      has('completionMarker') ? !!p.completionMarker : null,
      has('folderLayout') ? String(p.folderLayout ?? '') : '',
      has('batchSize') ? batchSize : null,
      has('staleAfterDays') ? staleAfterDays : null,
      has('requireAccessMapping') ? !!p.requireAccessMapping : null,
      has('accessControlMap') ? jsonParam(p.accessControlMap) : null,
      has('recordTypeMap') ? jsonParam(p.recordTypeMap) : null,
      has('returnEnabled') ? !!p.returnEnabled : null,
      has('returnTokenColumn') ? String(p.returnTokenColumn ?? '') : '',
      has('returnNumberColumn') ? String(p.returnNumberColumn ?? '') : '',
      has('returnUriColumn') ? String(p.returnUriColumn ?? '') : null,
      has('returnChecksumColumn') ? String(p.returnChecksumColumn ?? '') : null,
      has('returnErrorColumn') ? String(p.returnErrorColumn ?? '') : null,
      has('autoRun') ? !!p.autoRun : null,
    ])).rows[0]);

    if (!row) throw new BadRequestException('The EDRMS drop configuration row is missing from this database. Run the migrations.');
    return shapeConfig(row);
  }

  // ===========================================================================
  // STATUS
  // ===========================================================================

  /**
   * Everything the screen opens with.
   *
   * `roots` and `claim` are here beside the configuration on purpose. The
   * question rule 5 exists for — "which environment owns this folder" — is asked
   * by a person looking at a screen, and an answer that lives only in a file on
   * a share nobody opens is not an answer. `claim` is read live rather than
   * cached, because the way this actually goes wrong is somebody copying an
   * environment file between machines, and the folder is the only witness.
   */
  async status(council: string): Promise<Record<string, any>> {
    const env = environment();
    const config = await this.getConfig(council);
    const roots = await dropRoots();
    const [summary] = await this.tenant.query<any>(council, `SELECT * FROM platform.edrms_capture_summary`);
    const [lastBatch] = await this.tenant.query<any>(council,
      `SELECT ${BATCH_COLUMNS} FROM platform.edrms_batch b ORDER BY b.started_at DESC LIMIT 1`);
    const [lastReturn] = await this.tenant.query<any>(council,
      `SELECT ${RETURN_FILE_COLUMNS} FROM platform.edrms_return_file f ORDER BY f.read_at DESC LIMIT 1`);
    /* The last pass NOBODY started — `started_by IS NULL` is what an automatic
     * pass looks like. Asked separately from `lastBatch` because the two answer
     * different questions: `lastBatch` is "what happened last", which is a
     * records officer's hand-run pass as often as not, and this is "is the thing
     * that is supposed to run by itself running". A screen that answered the
     * second with the first would say the schedule was healthy on the strength of
     * a pass a person ran. */
    /* `reaped_at IS NULL` for the same reason the scheduler's own copy of this
     * question carries it (drop-schedule.service.ts): a batch the reaper ended is
     * 'failed', and `edrmsAutoResumeAt` stands the schedule down for an hour after
     * a failure. The scheduler does not stand down for an interruption, so a
     * screen that said "paused until 14:20" over one would be describing a pause
     * that is not happening. The two predicates have to agree or the screen and
     * the schedule are answering the same question differently. */
    const [lastAuto] = await this.tenant.query<any>(council,
      `SELECT b.status, COALESCE(b.finished_at, b.started_at) AS at
         FROM platform.edrms_batch b
        WHERE b.started_by IS NULL AND b.reaped_at IS NULL
        ORDER BY b.started_at DESC LIMIT 1`);

    return {
      environment: { name: env.name, label: env.label, isProduction: env.isProduction },
      enabled: !!config.enabled,
      roots,
      config,
      summary: summary ?? null,
      lastBatch: lastBatch ?? null,
      lastReturn: lastReturn ?? null,
      /** Whether this is running by itself, and when it last did. Derived from
       *  the rows already fetched above — no extra query, because the cost of
       *  this screen is paid by a records officer waiting for it. */
      automatic: automaticStatus(config, summary ?? null, lastAuto ?? null, lastBatch ?? null),
      claim: await this.claimFor(roots, config.rootId),
    };
  }

  private async claimFor(roots: DropRoot[], rootId: string | null): Promise<Record<string, any>> {
    const picked = rootId ? roots.find((r) => r.id === rootId) ?? null : null;
    const base = { rootId: rootId ?? null, realPath: picked?.realPath ?? null, file: CLAIM_FILE, present: false, claim: null as unknown, detail: '' };
    if (!rootId) return { ...base, detail: 'No drop folder has been chosen yet.' };
    if (!picked) {
      return { ...base, detail: `This council is configured for drop folder "${rootId}", which this server has not been given. `
        + 'Either EDRMS_DROP_ROOTS has changed since the configuration was saved, or this is a different machine.' };
    }
    if (!picked.ok || !picked.realPath) return { ...base, detail: picked.detail };
    try {
      const claim = await readClaim(picked.realPath);
      return claim
        ? { ...base, present: true, claim, detail: 'This folder carries a claim naming the environment and database that own it.' }
        : { ...base, detail: 'This folder carries no claim yet. One is written the first time a pass runs, and from then on an '
            + 'instance whose environment does not match it refuses the whole run.' };
    } catch (e: any) {
      return { ...base, detail: `The claim file in this folder could not be read (${e?.code || e?.message}).` };
    }
  }

  // ===========================================================================
  // THE QUEUE
  // ===========================================================================

  /**
   * The queue, newest first, keyset-paginated.
   *
   * Keyset rather than OFFSET because this list is watched while a pass is
   * running: rows change status underneath the reader, and an OFFSET page would
   * show the same row twice and skip another. `(queued_at, id)` is a total order
   * — `id` is a uuid primary key, so ties cannot exist — and it reads backwards
   * along `idx_edrms_capture_work` when a status filter is applied.
   *
   * `held` is the third filter and not a fourth status. A held document IS
   * pending — rule 3 holds it on the queue rather than failing it, because
   * nothing is wrong with the document — so it cannot be a value of `status`
   * without the statuses stopping being the ones the table's CHECK permits. What
   * makes it answerable here is `platform.edrms_capture_is_held` (migration
   * 0239): the SAME expression `platform.edrms_capture_summary.held` counts
   * through, so the Held tile and the work list it opens cannot disagree about
   * which documents are stuck. That is the summary view's own stated reason for
   * existing, and `held` was the count that did not have it.
   */
  async queue(
    council: string,
    opts: { status?: string | null; register?: string | null; q?: string | null; limit?: number | null;
            cursor?: string | null; held?: boolean | null },
  ): Promise<Record<string, any>> {
    const limit = Math.min(Math.max(Number(opts.limit ?? 50) || 50, 1), QUEUE_LIMIT_MAX);
    const status = String(opts.status ?? '').trim().toLowerCase();
    if (status && status !== 'all' && !CAPTURE_STATUSES.includes(status)) {
      throw new BadRequestException(
        `"${status}" is not a capture status. The statuses are: ${CAPTURE_STATUSES.join(', ')} — or leave it empty for everything.`);
    }
    const held = opts.held ?? null;
    /* Held is a property of a WAITING document, so asking for held captures that
     * are also 'captured' is a question with no answer. It is refused in words
     * rather than answered with an empty list: a work list that says "nothing
     * matches" about documents that plainly exist is the thing rule 4 is written
     * against. */
    if (held !== null && status && status !== 'all' && status !== 'pending') {
      throw new BadRequestException(
        `A held document is one that is waiting, so "held" cannot be combined with "${status}". `
        + 'Filter on the status, or on held, or on held together with "pending" — they say the same thing.');
    }
    const cursor = decodeCursor(opts.cursor);
    const q = String(opts.q ?? '').trim();

    const rows = await this.tenant.query<any>(council,
      `SELECT ${CAPTURE_COLUMNS}
         FROM platform.edrms_capture c
        WHERE ($1::text IS NULL OR c.status = $1)
          AND ($2::text IS NULL OR c.register_code = $2)
          AND ($3::text IS NULL OR c.title ILIKE '%' || $3 || '%' OR c.external_container ILIKE '%' || $3 || '%'
               OR c.capture_token = $3 OR c.edrms_record_number ILIKE '%' || $3 || '%')
          AND ($4::timestamptz IS NULL OR (c.queued_at, c.id) < ($4::timestamptz, $5::uuid))
          -- held = false means "waiting, and NOT held", not "everything that is
          -- not held": a captured document is not held either, and returning it
          -- under that filter would answer a different question.
          AND ($7::boolean IS NULL
               OR (c.status = 'pending' AND platform.edrms_capture_is_held(c.status, c.status_detail) = $7))
        ORDER BY c.queued_at DESC, c.id DESC
        LIMIT $6`,
      [status && status !== 'all' ? status : null,
       String(opts.register ?? '').trim() || null,
       q || null,
       cursor?.at ?? null, cursor?.id ?? null,
       limit + 1,
       held]);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      rows: page,
      limit,
      /** Null when this is the last page. Hand it straight back as `cursor`. */
      nextCursor: rows.length > limit && last ? encodeCursor(last.queuedAt, last.id) : null,
    };
  }

  /**
   * RULE 4'S WORK LIST: written into the outbox, and never heard of again.
   *
   * The threshold comes from `stale_after_days` in the configuration and is read
   * in the same statement as the rows, so this list and the `stale` count on the
   * summary view cannot disagree about which documents are stuck. A work list and
   * a dashboard tile showing different numbers is how a council stops believing
   * either of them.
   *
   * ---- THE NUMBER BESIDE THE LIST WAS THE LENGTH OF THE LIST ----------------
   *
   * `count` was `rows.length`, over a query ending LIMIT 500, and the drop-folder
   * screen prints it at 30px as the headline figure for "documents the EDRMS has
   * never answered for" — with the sentence below it built from the same number.
   * So a council whose ingestion had been silently down for a month, with three
   * thousand documents sitting in the outbox, read "500" and the words "500
   * documents went into the outbox and no return line has ever named them".
   *
   * Both were wrong, and wrong in the direction that stops somebody escalating:
   * 500 looks like a bad afternoon, 3,000 looks like what it is. Worse, the tile
   * is the one thing on that screen a council would quote to the EDRMS vendor.
   *
   * So the total is counted in the database over the WHOLE predicate, which is
   * now written once in STALE_PREDICATE and shared by both statements — a count
   * with its own copy of "what counts as stale" is a second bug waiting, because
   * the tile would then mean something different from the rows under it. The rows
   * are still capped, and `truncated` is derived from asking for one more than the
   * cap rather than inferred from the row count being exactly it. See
   * common/register-cap.ts.
   */
  async stale(council: string): Promise<Record<string, any>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${CAPTURE_COLUMNS},
              EXTRACT(EPOCH FROM (now() - c.written_at))::bigint AS "waitedSeconds"
         FROM platform.edrms_capture c, platform.edrms_drop_config cfg
        WHERE ${STALE_PREDICATE}
        ORDER BY c.written_at ASC
        LIMIT ${STALE_CAP + 1}`);
    const truncated = rows.length > STALE_CAP;
    if (truncated) rows.length = STALE_CAP;
    /* One statement for the threshold and the total, so the figure and the words
       under it come from the same read of the configuration. */
    const [tot] = await this.tenant.query<any>(council,
      `SELECT cfg.stale_after_days AS "staleAfterDays",
              (SELECT count(*)::int FROM platform.edrms_capture c
                WHERE ${STALE_PREDICATE}) AS n
         FROM platform.edrms_drop_config cfg WHERE cfg.id = 1`);
    const total = tot ? Number(tot.n || 0) : null;
    const shown = rows.length;
    const one = total === 1;
    return {
      staleAfterDays: tot?.staleAfterDays ?? null,
      /* The true number, not the length of the page. `shown` is what is listed
         below it, and `cap`/`truncated` let the screen say which it is looking at
         without keeping a second copy of the server's ceiling. */
      count: total,
      shown,
      cap: STALE_CAP,
      truncated,
      rows: rows.map((r) => ({ ...r, waiting: waitingWords(Number(r.waitedSeconds || 0)) })),
      detail: total
        ? `${total} document${one ? '' : 's'} went into the outbox and no return line has ever named ${one ? 'it' : 'them'}. `
          + 'LGERP still holds custody of every one of them, so nothing has been lost — but the council\'s ingestion is either not '
          + 'watching the outbox or not writing a return file, and that is the thing to check before this list gets any longer.'
          + (truncated
            ? ` The ${shown} oldest are listed below; the rest are the same problem and need the same fix.`
            : '')
        : 'Nothing has been waiting longer than the chase-after period. Every document written into the outbox has been answered for.',
    };
  }

  /**
   * Put failed or rejected rows back on the queue.
   *
   * A requeue is a DECISION — the EDRMS said no once already — so it is recorded
   * with who made it, and `attempts` goes back to zero because the count that
   * matters is how many times this attempt has been tried, not how many times
   * the document has ever been sent.
   *
   * Per-row refusals, never a whole-call abort: a batch of twenty ids where one
   * has since been captured must requeue the other nineteen and SAY what happened
   * to the twentieth. That is the same bargain the exporter and the importer both
   * make, for the same reason.
   */
  async requeue(council: string, ids: string[], userId: string | null): Promise<Record<string, any>> {
    const wanted = this.checkIds(ids);
    return this.tenant.withUser(council, userId, async (c) => {
      const rows = (await c.query<any>(
        `SELECT id, capture_token, status, title FROM platform.edrms_capture WHERE id = ANY($1::uuid[]) FOR UPDATE`,
        [wanted])).rows;
      const found = new Map<string, any>(rows.map((r) => [r.id, r]));
      const refused: Array<Record<string, any>> = [];
      const doable: string[] = [];

      for (const id of wanted) {
        const row = found.get(id);
        if (!row) { refused.push({ id, detail: 'There is no capture row with that id. It may have been re-captured under a new token.' }); continue; }
        if (row.status === 'captured') {
          /* CUSTODY HAS PASSED. Re-sending this document would create a SECOND
           * record in the council's EDRMS for one document — two record numbers,
           * two retention decisions, and no way to tell later which one the
           * council is supposed to keep. */
          refused.push({
            id, captureToken: row.capture_token, status: row.status,
            detail: 'The council\'s records system has already taken custody of this document and given it a record number, so it '
              + 'cannot be sent again — a second copy would become a second record with its own retention. If the record in the EDRMS '
              + 'is wrong, that is fixed in the EDRMS.',
          });
          continue;
        }
        if (row.status !== 'failed' && row.status !== 'rejected') {
          refused.push({
            id, captureToken: row.capture_token, status: row.status,
            detail: row.status === 'written'
              ? 'This document is already in the outbox and is waiting for the records system to answer for it. Requeueing it would '
                + 'write it a second time. If it has been waiting too long, it is on the chase-up list.'
              : `This document is "${row.status}" and is not waiting on a decision, so there is nothing to put back on the queue.`,
          });
          continue;
        }
        doable.push(id);
      }

      let requeued = 0;
      if (doable.length) {
        const done = await c.query<any>(
          `UPDATE platform.edrms_capture
              SET status = 'pending', last_error = NULL, status_detail = NULL, attempts = 0,
                  batch_id = NULL, requeued_by = $2, requeued_at = now(), updated_at = now()
            WHERE id = ANY($1::uuid[]) AND status IN ('failed','rejected')
            RETURNING id`, [doable, userId]);
        requeued = done.rows.length;
      }
      return {
        requeued, refused,
        detail: requeued
          ? `${requeued} document${requeued === 1 ? '' : 's'} put back on the queue. ${requeued === 1 ? 'It' : 'They'} will be written on the next pass.`
          : 'Nothing was put back on the queue.',
      };
    });
  }

  /**
   * Take rows off the queue with a reason.
   *
   * The reason is required and is stored, because "skipped" with nothing beside
   * it is indistinguishable at audit from a document that was quietly lost —
   * which is the whole failure rule 4 describes. Nothing is deleted (rule 6): the
   * row stays, with the decision on it.
   */
  async skip(council: string, ids: string[], reason: string, userId: string | null): Promise<Record<string, any>> {
    const wanted = this.checkIds(ids);
    const why = String(reason ?? '').trim();
    if (!why) {
      throw new BadRequestException(
        'Say why these documents are not going to the records system. A skipped document with no reason is indistinguishable at '
        + 'audit from one that was quietly lost, and the reason is what answers that question years later.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const rows = (await c.query<any>(
        `SELECT id, capture_token, status FROM platform.edrms_capture WHERE id = ANY($1::uuid[]) FOR UPDATE`, [wanted])).rows;
      const found = new Map<string, any>(rows.map((r) => [r.id, r]));
      const refused: Array<Record<string, any>> = [];
      const doable: string[] = [];
      for (const id of wanted) {
        const row = found.get(id);
        if (!row) { refused.push({ id, detail: 'There is no capture row with that id.' }); continue; }
        if (row.status === 'captured') {
          refused.push({
            id, captureToken: row.capture_token, status: row.status,
            detail: 'The records system already holds this document and LGERP has stood back from it. There is nothing left to skip — '
              + 'the EDRMS is the custodian, and what LGERP still has is a cache.',
          });
          continue;
        }
        doable.push(id);
      }
      let skipped = 0;
      if (doable.length) {
        const done = await c.query<any>(
          `UPDATE platform.edrms_capture
              SET status = 'skipped', status_detail = $2, updated_at = now()
            WHERE id = ANY($1::uuid[]) AND status <> 'captured'
            RETURNING id`, [doable, `Skipped: ${why}`.slice(0, 1000)]);
        skipped = done.rows.length;
      }
      return {
        skipped, refused,
        detail: skipped
          ? `${skipped} document${skipped === 1 ? '' : 's'} taken off the queue. The reason is on each row and stays there.`
          : 'Nothing was taken off the queue.',
      };
    });
  }

  private checkIds(ids: string[]): string[] {
    const list = Array.isArray(ids) ? ids.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
    if (!list.length) throw new BadRequestException('Choose at least one document first.');
    if (list.length > 500) throw new BadRequestException('Up to 500 documents at a time. Work a long queue off in pages so a mistake is a small one.');
    const bad = list.find((x) => !UUID_RE.test(x));
    if (bad) throw new BadRequestException(`"${bad}" is not a capture id.`);
    return Array.from(new Set(list));
  }

  // ===========================================================================
  // HISTORY
  // ===========================================================================

  /** Every pass, including the ones that refused — a refusal has a result and it
   *  belongs on the same screen as the passes that wrote. */
  async batches(council: string, limit?: number | null): Promise<Record<string, any>> {
    const n = Math.min(Math.max(Number(limit ?? 25) || 25, 1), 200);
    const rows = await this.tenant.query<any>(council,
      `SELECT ${BATCH_COLUMNS} FROM platform.edrms_batch b ORDER BY b.started_at DESC LIMIT $1`, [n]);
    return { rows, limit: n };
  }

  async returns(council: string, limit?: number | null): Promise<Record<string, any>> {
    const n = Math.min(Math.max(Number(limit ?? 25) || 25, 1), 200);
    const rows = await this.tenant.query<any>(council,
      `SELECT ${RETURN_FILE_COLUMNS} FROM platform.edrms_return_file f ORDER BY f.read_at DESC LIMIT $1`, [n]);
    return { rows, limit: n };
  }

  /**
   * Every line of one return file, matched or not.
   *
   * Unbounded by design as far as a page is concerned — the lines of ONE file are
   * what somebody is looking at when they are asked "what did the EDRMS say about
   * these twenty-three documents", and paginating that answer is how the
   * twenty-fourth gets missed. Capped only against a file nobody meant to send.
   */
  async returnLines(council: string, returnFileId: string): Promise<Record<string, any>> {
    const id = String(returnFileId ?? '').trim();
    if (!UUID_RE.test(id)) throw new BadRequestException('That is not a return file id.');
    const [file] = await this.tenant.query<any>(council,
      `SELECT ${RETURN_FILE_COLUMNS} FROM platform.edrms_return_file f WHERE f.id = $1`, [id]);
    const lines = await this.tenant.query<any>(council,
      `SELECT l.id, l.line_no AS "lineNo", l.capture_token AS "captureToken", l.record_number AS "recordNumber",
              l.uri, l.checksum, l.error_text AS "errorText", l.outcome, l.detail, l.raw_line AS "rawLine",
              l.created_at AS "createdAt"
         FROM platform.edrms_return_line l
        WHERE l.return_file_id = $1
        ORDER BY l.line_no
        LIMIT 20000`, [id]);
    return { file: file ?? null, lines };
  }

  /**
   * WHAT HAPPENED TO THIS DOCUMENT — the Records tab's question.
   *
   * The identity is (table, column, row_id), the same triple the encryption uses
   * as its AAD and `platform.record_metadata` uses as its key, because a fourth
   * spelling of "which document" would be a fourth chance for two parts of this
   * product to disagree about which one they meant.
   *
   * The custody line from `record_metadata` comes back beside the capture rows on
   * purpose: "the EDRMS holds this record" is the fact that explains why LGERP's
   * disposal run will not propose it and why an erasure is reported rather than
   * executed, and a screen that showed the queue without it would leave a person
   * wondering why nothing can be done here.
   */
  async forDocument(council: string, blobTable: string, blobColumn: string, rowId: string): Promise<Record<string, any>> {
    const t = String(blobTable ?? '').trim();
    const col = String(blobColumn ?? '').trim();
    const id = String(rowId ?? '').trim();
    if (!t || !col) throw new BadRequestException('Name the table and column the document is stored in.');
    if (!UUID_RE.test(id)) throw new BadRequestException('That is not a document row id.');

    const captures = await this.tenant.query<any>(council,
      `SELECT ${CAPTURE_COLUMNS}
         FROM platform.edrms_capture c
        WHERE c.blob_table = $1 AND c.blob_column = $2 AND c.row_id = $3
        ORDER BY c.queued_at DESC`, [t, col, id]);

    const tokens = captures.map((r) => r.captureToken).filter(Boolean);
    const lines = tokens.length
      ? await this.tenant.query<any>(council,
          `SELECT l.id, l.return_file_id AS "returnFileId", f.file_name AS "fileName", f.read_at AS "readAt",
                  l.line_no AS "lineNo", l.capture_token AS "captureToken", l.record_number AS "recordNumber",
                  l.uri, l.checksum, l.error_text AS "errorText", l.outcome, l.detail
             FROM platform.edrms_return_line l
             JOIN platform.edrms_return_file f ON f.id = l.return_file_id
            WHERE l.capture_token = ANY($1::text[])
            ORDER BY f.read_at DESC, l.line_no`, [tokens])
      : [];

    const [metadata] = await this.tenant.query<any>(council,
      `SELECT m.custodian, m.edrms_record_number AS "edrmsRecordNumber", m.edrms_uri AS "edrmsUri",
              m.edrms_captured_at AS "edrmsCapturedAt", m.title, m.register_code AS "registerCode",
              m.external_container AS "externalContainer"
         FROM platform.record_metadata m
        WHERE m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = $3`, [t, col, id]);

    const open = captures.find((r) => r.status !== 'captured') ?? null;
    const captured = captures.find((r) => r.status === 'captured') ?? null;
    return {
      captures, returnLines: lines, metadata: metadata ?? null,
      detail: captured
        ? `The council's records system holds this document as ${captured.edrmsRecordNumber}. LGERP has stood back from it: `
          + 'it will not be proposed for disposal here, and an erasure or GIPA action against it is reported for the records team rather than carried out.'
        : open
          ? describeOpen(open)
          : metadata
            ? 'This document has never been queued for the records system. Documents are queued by being described, so this one was '
              + 'described before the drop folder was switched on — use "Queue the backlog" to send it.'
            : 'This document has no records description, so it has never been queued.',
    };
  }
}

/* =============================================================================
 * Shapes and words
 * ===========================================================================*/

const BATCH_COLUMNS = `
  b.id, b.status, b.environment, b.root_id AS "rootId", b.root_real_path AS "rootRealPath",
  b.started_at AS "startedAt", b.finished_at AS "finishedAt", b.started_by AS "startedBy",
  b.written, b.failed, b.skipped, b.bytes, b.manifest_path AS "manifestPath", b.detail,
  /* Migration 0241. The heartbeat is how the screen tells a pass that is still
   * writing a large document from a pass whose process stopped — the two look
   * identical from started_at, which is the arithmetic that used to make this
   * screen warn about a stall that is now repaired automatically. reaped_at says
   * the batch was ended by the reaper rather than by the pass that opened it. */
  b.heartbeat_at AS "heartbeatAt", b.reaped_at AS "reapedAt"`;

const RETURN_FILE_COLUMNS = `
  f.id, f.file_name AS "fileName", f.sha256, f.byte_size AS "byteSize", f.read_at AS "readAt",
  f.read_by AS "readBy", f.line_count AS "lineCount", f.matched, f.unmatched,
  f.moved_to AS "movedTo", f.status, f.detail`;

/** The configuration as the screen sees it. Defaults spelled out so a database
 *  whose singleton row is somehow missing still renders a usable form rather
 *  than a page of blanks. */
function shapeConfig(row: any): Record<string, any> {
  return {
    enabled: !!row.enabled,
    rootId: row.root_id ?? null,
    profile: row.profile ?? 'generic',
    sidecarFormat: row.sidecar_format ?? 'json',
    manifestFormat: row.manifest_format ?? 'csv',
    completionMarker: !!row.completion_marker,
    folderLayout: row.folder_layout ?? 'flat',
    batchSize: row.batch_size ?? 200,
    staleAfterDays: row.stale_after_days ?? 14,
    requireAccessMapping: row.require_access_mapping === undefined ? true : !!row.require_access_mapping,
    accessControlMap: row.access_control_map ?? {},
    recordTypeMap: row.record_type_map ?? {},
    returnEnabled: row.return_enabled === undefined ? true : !!row.return_enabled,
    returnTokenColumn: row.return_token_column ?? 'lgerp_token',
    returnNumberColumn: row.return_number_column ?? 'record_number',
    returnUriColumn: row.return_uri_column ?? null,
    returnChecksumColumn: row.return_checksum_column ?? null,
    returnErrorColumn: row.return_error_column ?? null,
    /** Migration 0240. True where the column is missing as well as where it is
     *  true, because the only database without the column is one that has not
     *  been migrated yet, and "this adapter does not run by itself" is the one
     *  thing it must not say by accident. */
    autoRun: row.auto_run === undefined ? true : !!row.auto_run,
    updatedBy: row.updated_by ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/** Opaque on purpose: a cursor is this service's business, and a caller that
 *  built one by hand would be depending on the sort order never changing. */
function encodeCursor(at: any, id: string): string {
  const iso = at instanceof Date ? at.toISOString() : String(at);
  return Buffer.from(`${iso}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw: string | null | undefined): { at: string; id: string } | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let decoded = '';
  try { decoded = Buffer.from(s, 'base64url').toString('utf8'); } catch { decoded = ''; }
  const at = decoded.slice(0, decoded.lastIndexOf('|'));
  const id = decoded.slice(decoded.lastIndexOf('|') + 1);
  if (!at || !UUID_RE.test(id) || Number.isNaN(Date.parse(at))) {
    throw new BadRequestException('That page marker is not one of ours. Start the list again from the first page.');
  }
  return { at, id };
}

/* -----------------------------------------------------------------------------
 * IS THIS ACTUALLY RUNNING BY ITSELF?
 *
 * The whole adapter is argued on the grounds that it is unattended, so the one
 * question the status block has to be able to answer is whether it is — and a
 * screen that could only say "the adapter is on" was the screen that let the
 * adapter be on for eighteen months with nothing running it.
 *
 * PREFERRED OVER NEW MACHINERY, deliberately. There is no heartbeat table and no
 * new watchdog check: the facts are already here. `lastBatch` says when a pass
 * last happened, the summary says how many documents are waiting, and the two
 * together say the only thing worth alarming about — documents waiting, and no
 * pass. A council with an empty queue legitimately goes days without a pass (the
 * scheduler does not open a batch row to write nothing), so "the last pass was 9
 * days ago" must NOT read as a fault on its own, or the one sentence that matters
 * is the one everybody has learnt to ignore.
 * -------------------------------------------------------------------------- */

/** Documents waiting with no pass for longer than this is worth a sentence. The
 *  scheduler ticks every minute, so an hour is many missed opportunities and not
 *  a slow afternoon. */
const AUTO_QUIET_MS = 60 * 60 * 1000;

function automaticStatus(
  config: Record<string, any>,
  summary: Record<string, any> | null,
  lastAuto: { status?: string | null; at?: string | Date | null } | null,
  lastBatch: Record<string, any> | null,
): Record<string, any> {
  const on = !!config.enabled && config.autoRun !== false;
  const at = lastAuto?.at ?? null;
  const lastPassAt = at instanceof Date ? at.toISOString() : (at ? String(at) : null);
  const resume = edrmsAutoResumeAt({ status: lastAuto?.status ?? null, at });
  const sinceMs = lastPassAt ? Date.now() - Date.parse(lastPassAt) : null;
  // Held documents are not waiting on a pass, they are waiting on a mapping, so
  // they must not make a quiet scheduler look broken.
  const waiting = Math.max(0, Number(summary?.pending ?? 0) - Number(summary?.held ?? 0));

  const base = { on, autoRun: config.autoRun !== false, pausedUntil: resume ? resume.toISOString() : null, lastPassAt };

  if (!config.enabled) {
    return { ...base, detail: 'The adapter is switched off, so nothing is written and nothing runs by itself. Switch it on above once a drop folder has been chosen.' };
  }
  if (config.autoRun === false) {
    return { ...base, detail: 'Automatic passes are switched off for this council, so documents are written only when somebody presses "Run one pass now". '
      + 'Turn them back on in Settings if the records team would rather this happened on its own.' };
  }
  if (resume) {
    return { ...base, detail: `The last pass did not run — its reason is on it in the pass list below. Automatic passes are paused until `
      + `${resume.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' })} so the same refusal is not recorded every minute. `
      + 'Fix the cause and press "Run one pass now" if you would rather not wait.' };
  }
  /* A PASS THAT WAS INTERRUPTED — reported, not warned about.
   *
   * This used to be the screen's alarm: a batch left at 'running' by an API that
   * stopped mid-pass held every row it had claimed, `claimRows` would not take a
   * pending row stamped with a running batch, and nothing in the product ever
   * looked at those documents again. The sentence here told a records officer to
   * ring somebody.
   *
   * Migration 0241 made that condition repair itself — the pass heartbeats, the
   * tick reaps a batch that stopped breathing, and the documents it had claimed
   * and not written go back on the queue. So the screen must no longer warn about
   * it, or it warns about something the system has already fixed and teaches
   * everybody to ignore the one sentence that matters. It does still REPORT it:
   * an interruption happened, documents moved, and a person reading this screen
   * an hour later should be able to see why the numbers jumped. */
  if (lastBatch?.reapedAt) {
    return { ...base, detail: `${String(lastBatch.detail || 'A pass was interrupted before it finished and its documents were put back on the queue.')} `
      + 'Nothing needs doing — the next pass picks them up.' };
  }
  /* A PASS THAT IS STILL GOING. `heartbeatAt` is what separates a live pass from
   * a dead one; `startedAt` cannot, because a pass writing a 400 MB document
   * across a slow share and a pass whose process was killed look identical from
   * when it began. A pass that is still breathing is not a fault however long it
   * has been running, and saying so is what stops somebody restarting the service
   * in the middle of it. */
  const beatMs = lastBatch?.heartbeatAt ? Date.now() - Date.parse(String(lastBatch.heartbeatAt instanceof Date ? lastBatch.heartbeatAt.toISOString() : lastBatch.heartbeatAt)) : null;
  const stuckMs = lastBatch?.startedAt ? Date.now() - Date.parse(String(lastBatch.startedAt instanceof Date ? lastBatch.startedAt.toISOString() : lastBatch.startedAt)) : null;
  if (lastBatch?.status === 'running' && stuckMs !== null && stuckMs > AUTO_QUIET_MS) {
    const alive = beatMs !== null && beatMs < EDRMS_DROP_STALE_MS;
    return { ...base, detail: alive
      ? `A pass has been writing since ${agoWords(stuckMs)} and is still going — it last reported ${agoWords(beatMs!)}. `
        + 'Large documents across a slow file share take a while. Leave it be; if it stops, the documents it has claimed go back on the '
        + 'queue by themselves and the next pass writes them.'
      : `A pass has been marked as running since ${agoWords(stuckMs)} and has stopped reporting, which means the API was restarted while `
        + 'it was writing. It is dealt with automatically within a few minutes: the documents it had claimed go back on the queue and the '
        + 'next pass writes them. Everything it had already written is in the outbox and is untouched.' };
  }
  if (!lastPassAt) {
    return { ...base, detail: 'Automatic passes are on, and none has run yet. The first one happens within a minute or two of a document being described.' };
  }
  if (waiting > 0 && sinceMs !== null && sinceMs > AUTO_QUIET_MS) {
    return { ...base, detail: `${waiting.toLocaleString('en-AU')} document(s) are waiting to be written and the last pass was ${agoWords(sinceMs)}. `
      + 'Automatic passes run every minute while there is work, so this usually means the API has not been running. Check that the service is up, '
      + 'and press "Run one pass now" to write them immediately.' };
  }
  return { ...base, detail: `Automatic passes are on. The last one was ${agoWords(sinceMs ?? 0)}`
    + (waiting ? `, and ${waiting.toLocaleString('en-AU')} document(s) are waiting for the next one.` : ', and there is nothing waiting to be written.') };
}

/** "3 hours ago" — the same reason `waitingWords` exists: a timestamp is a thing
 *  somebody has to do arithmetic on. */
function agoWords(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 2) return 'in the last minute';
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** "written 19 days ago, no answer" — the work list reads as sentences, because
 *  a column of timestamps is a thing somebody has to do arithmetic on. */
function waitingWords(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  if (days >= 1) return `written ${days} day${days === 1 ? '' : 's'} ago, no answer`;
  const hours = Math.floor(seconds / 3600);
  if (hours >= 1) return `written ${hours} hour${hours === 1 ? '' : 's'} ago, no answer`;
  return 'written in the last hour, no answer yet';
}

function describeOpen(row: any): string {
  switch (row.status) {
    case 'pending':
      return row.statusDetail
        ? `This document is waiting: ${row.statusDetail}`
        : 'This document is on the queue and will be written into the drop folder on the next pass.';
    case 'written':
      return 'This document is in the outbox and the council\'s records system has not answered for it yet. LGERP still holds custody — '
        + 'writing a file into a folder proves it left, not that it arrived.';
    case 'failed':
      return `This document could not be written: ${row.lastError || 'no reason was recorded.'} Put it back on the queue once the cause is fixed.`;
    case 'rejected':
      return `The council's records system refused this document: ${row.lastError || 'no reason was given.'}`;
    case 'skipped':
      return row.statusDetail || 'This document was taken off the queue by a records officer.';
    default:
      return `This document is "${row.status}".`;
  }
}
