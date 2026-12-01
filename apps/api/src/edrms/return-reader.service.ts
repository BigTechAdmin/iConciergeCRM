import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { readFile, readdir, rename, stat } from 'fs/promises';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { environment } from '../config/environment';
import { APP_BUILD } from '../version';
import { parseDelimited, csvCell } from '../migration/csv';
import {
  DropRefusedError, DropRoot, prepareDropRoot, requireDropRoot, resolveInsideDrop,
} from './drop-destination';
import { instanceKeyFor } from './edrms-drop.service';

/* =============================================================================
 * EdrmsReturnReaderService — THE WAY BACK, AND THE ONLY REASON ANY OF THIS IS
 * SAFE.
 *
 * 0238's rule 1: writing a file into a folder proves it left, not that it
 * arrived. Custody therefore moves HERE, on a line of a file the council's own
 * ingestion wrote, naming our token and their record number — and it moves
 * inside `platform.edrms_take_custody()`, never in this file. Nothing below
 * decides an outcome; it reads lines, hands each one to that function, and
 * writes down what came back. The moment TypeScript starts deciding what
 * "already captured" means, the screen and the database have two answers.
 *
 * -----------------------------------------------------------------------------
 * WHAT THIS HAS TO SURVIVE
 * -----------------------------------------------------------------------------
 * • BEING RUN TWICE. Two records officers pressing "Read returns" a second
 *   apart, or a scheduled pass overlapping a manual one. `uq_edrms_return_sha`
 *   is the whole defence: the file's bytes are hashed before anything is
 *   applied, and the INSERT of `platform.edrms_return_file` is what claims it.
 *   The loser of that race applies NOTHING — it reports the file as `ignored`.
 *   Re-applying a return file would re-answer decisions that are already made.
 *
 * • ONE BAD LINE IN FOUR THOUSAND. `edrms_take_custody()` RAISES when the
 *   document's records description has been deleted between the write and the
 *   return, and a raise inside a transaction poisons the whole transaction. So
 *   every custody call sits inside its own SAVEPOINT: one undescribable document
 *   costs one line with a reason on it, not the other 3,999 lines and the file
 *   row with them. That is rule 4 — an unmatched line is KEPT — and it cannot be
 *   honoured by a reader that aborts.
 *
 * • A FILE NOBODY MEANT TO HAND US. A return file from another system entirely,
 *   or from a second LGERP writing into the same folder, produces lines with
 *   `unknown_token` and is kept for somebody to look at, exactly as the migration
 *   asks. It is never an exception and never a silent skip.
 *
 * • WINDOWS, AND CONTENT MANAGER. Content Manager writes UTF-16LE with a BOM and
 *   a tab delimiter, and a council will not know that. A reader that assumed
 *   UTF-8 CSV would read one column full of NULs, match nothing, and report a
 *   perfectly healthy ingestion as broken.
 *
 * • RULE 5, ON THE WAY IN AS WELL AS THE WAY OUT. Reading a production return
 *   file from a test instance is not destructive the way writing is — but it
 *   marks documents as captured in a database that is a COPY, so the copy then
 *   says the EDRMS holds records it has never been sent. That is a misleading
 *   database rather than a lost document, and it costs one claim check to
 *   prevent, so the check is here too and a refusal is recorded rather than
 *   swallowed.
 * ===========================================================================*/

/** What one file's read came to. One of these per file found in `return/`. */
export type ReturnFileReport = {
  fileName: string;
  sha256: string;
  byteSize: number;
  /** Mirrors `edrms_return_file.status`, except that `ignored` is this PASS's
   *  verdict on a file it declined to re-apply rather than the stored row's. */
  status: 'read' | 'partly_read' | 'unreadable' | 'ignored';
  detail: string;
  lineCount: number;
  matched: number;
  unmatched: number;
  /** Relative to the drop root — the internal layout of the council's file share
   *  is not the records officer's to hold. Null when the move failed. */
  movedTo: string | null;
  returnFileId: string | null;
  /** outcome -> how many lines, so a screen can say "3 rejected, 1 unknown token"
   *  without fetching every line. */
  outcomes: Record<string, number>;
};

export type ReturnReadResult = {
  refused: boolean;
  /**
   * The FOLDER turned this read away — rule 5's claim check, a root that is not
   * declared, a share that is not mounted — and the refusal has already been
   * recorded as a refused batch row.
   *
   * It exists so a cycle can tell that apart from the other reasons a read
   * refuses, which are configuration ("returns are switched off") and leave the
   * writer perfectly able to run. The writer's first act is the same check
   * against the same folder with the same arguments, so a cycle that carried on
   * past this would record one event as TWO refused rows — the reader's and then
   * the writer's — in the table that is supposed to be the evidence of what
   * happened, doubling the noise on the one screen that answers "which
   * environment wrote into this folder".
   */
  folderRefusal: boolean;
  /** Always a sentence that says what to do next, refused or not. */
  detail: string;
  environment: string;
  rootId: string | null;
  files: ReturnFileReport[];
  matched: number;
  unmatched: number;
};

/** The outcomes `edrms_return_line_outcome_chk` permits. Listed so an outcome
 *  this code invents — rather than one the function returned — fails loudly here
 *  instead of as a 23514 halfway through a file. */
const OUTCOMES = new Set([
  'captured', 'unknown_token', 'already_captured', 'checksum_mismatch', 'rejected', 'malformed', 'not_written',
]);

const RAW_LINE_MAX = 500;
/** A ceiling on one return file. An ingestion that writes a gigabyte into the
 *  return folder is a misconfiguration, and reading it into memory to hash it
 *  would take the API down rather than report it. */
const MAX_RETURN_BYTES = 64 * 1024 * 1024;

@Injectable()
export class EdrmsReturnReaderService {
  private readonly log = new Logger('EdrmsReturnReader');

  constructor(private readonly tenant: TenantService) {}

  /**
   * Read everything sitting in `return/`, apply it, and move each file into
   * `return/processed/`.
   *
   * Safe to call twice, concurrently, on purpose — see the header. The second
   * caller's files insert nothing (`uq_edrms_return_sha`) and are reported as
   * `ignored`; no custody is transferred twice, because the transfer only ever
   * happens under a return-file row that exactly one caller managed to create.
   */
  async readReturns(council: string, opts: { userId: string | null }): Promise<ReturnReadResult> {
    const env = environment().name;
    const cfg = (await this.tenant.query<any>(council,
      `SELECT * FROM platform.edrms_drop_config WHERE id = 1`))[0] ?? null;

    if (!cfg || !cfg.enabled) {
      return this.refusal(env, null,
        'The EDRMS drop folder is switched off, so there is nothing to read return files into. '
        + 'Turn it on in Administration → EDRMS Drop Folder, choosing one of the drop folders the administrator declared.');
    }
    if (!cfg.return_enabled) {
      return this.refusal(env, cfg.root_id ?? null,
        'Return files are switched off for this council, so LGERP is writing documents out and never taking custody of them. '
        + 'Until a return file is read, every document stays at "written" and LGERP keeps behaving as though it owned the record. '
        + 'Switch returns back on in Administration → EDRMS Drop Folder, or ask the records team where their ingestion writes its result file.');
    }

    let root: DropRoot & { realPath: string };
    let dirs: { outbox: string; staging: string; returnDir: string; processedDir: string };
    try {
      root = await requireDropRoot(cfg.root_id);
      dirs = await prepareDropRoot(root, {
        environment: env, instanceKey: await instanceKeyFor(this.tenant, council), council, build: APP_BUILD,
      });
    } catch (e: any) {
      if (e instanceof DropRefusedError) {
        /* RULE 5. Recorded, not swallowed — and recorded in `edrms_batch`
         * because that is the one table that remembers WHICH ENVIRONMENT
         * addressed WHICH real path and was turned away. A refusal that only
         * ever reached a log file is an outage that looks like a configuration,
         * which is the failure the migration's `edrms_batch_refused_chk` exists
         * to make impossible for the writer; a read is the same claim check and
         * gets the same evidence. */
        await this.recordRefusal(council, env, cfg.root_id ?? null, opts.userId, e.message);
        // Marked as the FOLDER's refusal, so the cycle that called this stops
        // here rather than letting the writer record the same refusal a second
        // time. See `folderRefusal` on ReturnReadResult.
        return { ...this.refusal(env, cfg.root_id ?? null, e.message), folderRefusal: true };
      }
      throw e;
    }

    const names = await this.listReturnFiles(dirs.returnDir);
    const files: ReturnFileReport[] = [];
    for (const name of names) {
      try {
        files.push(await this.readOne(council, root.realPath, name, cfg, opts.userId));
      } catch (e: any) {
        // A file that could not even be read off the disk. It stays where it is
        // — nothing here deletes anything (rule 6) — and it is reported so the
        // next pass, or a person, picks it up.
        this.log.warn(`Return file ${name} could not be read: ${e?.message || e}`);
        files.push({
          fileName: name, sha256: '', byteSize: 0, status: 'unreadable',
          detail: `This file could not be read off the drop folder (${e?.code || e?.message}). It has been left in the return folder. `
            + 'Check that the account LGERP runs as can read it, and that the ingestion had finished writing it.',
          lineCount: 0, matched: 0, unmatched: 0, movedTo: null, returnFileId: null, outcomes: {},
        });
      }
    }

    const matched = files.reduce((n, f) => n + f.matched, 0);
    const unmatched = files.reduce((n, f) => n + f.unmatched, 0);
    return {
      refused: false,
      folderRefusal: false,
      detail: files.length
        ? `${files.length} return file${files.length === 1 ? '' : 's'} read: ${matched} document${matched === 1 ? '' : 's'} captured, `
          + `${unmatched} line${unmatched === 1 ? '' : 's'} that did not transfer custody. `
          + (unmatched ? 'Open the return history to see what each unmatched line said.' : 'Nothing needs a person.')
        : 'There were no return files waiting. The council\'s ingestion writes its result file into the return folder; '
          + 'if documents have been sitting at "written" for a fortnight, that is the thing to check.',
      environment: env,
      rootId: cfg.root_id ?? null,
      files, matched, unmatched,
    };
  }

  // ---------------------------------------------------------------------------
  // One file
  // ---------------------------------------------------------------------------

  private async readOne(
    council: string,
    rootReal: string,
    name: string,
    cfg: any,
    userId: string | null,
  ): Promise<ReturnFileReport> {
    // The second, independent containment check, the same way the export does it
    // (export-destination.ts fence (c)): `name` came from readdir so it cannot
    // hold a separator, and this is measured rather than assumed.
    const source = await resolveInsideDrop(rootReal, ['return', name]);
    const info = await stat(source);
    if (info.size > MAX_RETURN_BYTES) {
      return {
        fileName: name, sha256: '', byteSize: info.size, status: 'unreadable',
        detail: `This file is ${Math.round(info.size / 1048576)} MB, which is far larger than a return file should ever be. `
          + 'It has been left where it is. Check that the ingestion is writing its result file into the return folder and not a copy of the documents.',
        lineCount: 0, matched: 0, unmatched: 0, movedTo: null, returnFileId: null, outcomes: {},
      };
    }

    const bytes = await readFile(source);
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    const applied = await this.tenant.withUser(council, userId, (c) => this.apply(c, name, sha256, bytes, cfg, userId));

    // MOVED, NEVER DELETED (rule 6) — and moved AFTER the transaction committed,
    // so a failure to move cannot undo a transfer of custody. If the move fails
    // the read still stands: the sha256 makes the next pass a no-op, and the
    // file is reported so somebody clears it by hand.
    let movedTo: string | null = null;
    let moveNote = '';
    try {
      movedTo = await this.moveToProcessed(rootReal, source, name);
    } catch (e: any) {
      moveNote = ` The file could not be moved into return/processed (${e?.code || e?.message}), so it is still in the return folder. `
        + 'Nothing will be applied from it twice — it has already been read — but it should be moved or removed by hand so the folder stays readable.';
    }

    if (applied.returnFileId && movedTo) {
      /* COALESCE rather than an assignment: when this pass is moving a DUPLICATE
       * of a file that was read before, the row already records where the
       * original went, and that is the copy somebody settling an argument about
       * what the EDRMS said has to be able to find. The duplicate's own location
       * is in this pass's result. */
      await this.tenant.query(council,
        `UPDATE platform.edrms_return_file SET moved_to = COALESCE(moved_to, $2) WHERE id = $1`,
        [applied.returnFileId, movedTo]);
    }
    return { ...applied.report, movedTo, detail: applied.report.detail + moveNote };
  }

  /**
   * Everything that touches the database for one file, in ONE transaction —
   * so a file is either recorded with all of its lines or not recorded at all,
   * and rule 4 cannot be broken by a crash halfway down a file.
   */
  private async apply(
    c: PoolClient, name: string, sha256: string, bytes: Buffer, cfg: any, userId: string | null,
  ): Promise<{ returnFileId: string | null; report: ReturnFileReport }> {
    const base: ReturnFileReport = {
      fileName: name, sha256, byteSize: bytes.length, status: 'read', detail: '',
      lineCount: 0, matched: 0, unmatched: 0, movedTo: null, returnFileId: null, outcomes: {},
    };

    /* IDEMPOTENCE, DECIDED BY THE INDEX AND NOT BY A LOOKUP. `ON CONFLICT DO
     * NOTHING RETURNING id` gives a row back only to the caller that actually
     * claimed this file's bytes, so two passes running at once cannot both apply
     * it — there is no window between "is it there?" and "insert it". */
    const claimed = await c.query<any>(
      `INSERT INTO platform.edrms_return_file (file_name, sha256, byte_size, read_by, status)
       VALUES ($1,$2,$3,$4,'read')
       ON CONFLICT (sha256) DO NOTHING
       RETURNING id`, [name, sha256, bytes.length, userId]);

    let claimedId: string | null = claimed.rows[0]?.id ?? null;
    if (!claimedId) {
      const prev = (await c.query<any>(
        `SELECT id, status, read_at FROM platform.edrms_return_file WHERE sha256 = $1`, [sha256])).rows[0];
      /* A file we could not read the first time made NO decisions — no custody
       * moved, no capture row changed — so re-reading it is not re-answering
       * anything. This is precisely what a records officer is doing when they
       * correct the column names and drop the same file back, and refusing it as
       * "already read" would leave them with no way to ever apply it. Every
       * other stored status did make decisions and is left alone. */
      if (prev?.status === 'unreadable') {
        claimedId = String(prev.id);
        await c.query(`DELETE FROM platform.edrms_return_line WHERE return_file_id = $1`, [claimedId]);
      } else {
        return {
          returnFileId: prev?.id ?? null,
          report: {
            ...base, status: 'ignored', returnFileId: prev?.id ?? null,
            detail: 'This exact file has already been read, so nothing in it has been applied a second time. '
              + 'It has been moved into return/processed. If the council expected these lines to take effect, '
              + 'the ingestion has written the same file twice — look at what the first read did in the return history.',
          },
        };
      }
    }
    const fileId = String(claimedId);
    base.returnFileId = fileId;

    // ---- Decode, sniff, parse ----------------------------------------------
    const decoded = decodeReturnFile(bytes);
    if (!decoded) {
      return this.unreadable(c, fileId, base,
        'LGERP could not work out what text encoding this file is in. It accepts UTF-8 and UTF-16 (which is what '
        + 'Content Manager writes). Ask whoever configured the ingestion to export the return file as CSV or tab-separated UTF-8.');
    }
    const delimiter = sniffCommaOrTab(decoded.text);
    const parsed = parseDelimited(decoded.text, delimiter);
    if (!parsed.headers.length) {
      return this.unreadable(c, fileId, base,
        'This file has no header row, so there is no way to tell which column holds the record number. '
        + 'A return file\'s first line must name its columns.');
    }

    // ---- Column mapping ----------------------------------------------------
    const cols = mapColumns(parsed.headers, cfg);
    if (cols.token < 0 || cols.number < 0) {
      /* NAME WHAT WAS FOUND AND WHAT WAS EXPECTED. A records officer fixes a
       * column-name mismatch in thirty seconds if told which two lists to
       * compare, and never if the answer is "the return file could not be
       * read". */
      const missing = [
        cols.token < 0 ? `the token column "${cfg.return_token_column}"` : null,
        cols.number < 0 ? `the record-number column "${cfg.return_number_column}"` : null,
      ].filter(Boolean).join(' and ');
      return this.unreadable(c, fileId, base,
        `This file does not contain ${missing}. Its columns are: ${parsed.headers.map((h) => `"${h}"`).join(', ')}. `
        + 'Set the return column names in Administration → EDRMS Drop Folder to match what the council\'s ingestion actually writes — '
        + 'spaces, underscores and capitals do not matter, the words do. Nothing in this file has been applied.');
    }

    // ---- Every line, with what became of it (rule 4) ------------------------
    let matched = 0;
    const outcomes: Record<string, number> = {};
    for (let i = 0; i < parsed.rows.length; i++) {
      const cells = parsed.rows[i];
      // The header is line 1, so the first data row is line 2 — the number a
      // person sees when they open the file in Excel to look at it.
      const lineNo = i + 2;
      const cell = (idx: number) => (idx >= 0 ? String(cells[idx] ?? '').trim() : '');
      const token = cell(cols.token);
      const number = cell(cols.number);
      const uri = cell(cols.uri) || null;
      const checksum = cell(cols.checksum) || null;
      const errorText = cell(cols.error) || null;

      /* `raw_line` is re-serialised from the parsed cells rather than sliced out
       * of the file: the parser has already resolved the quoting, embedded
       * newlines and the encoding, and what a person needs to see is the line AS
       * IT WAS UNDERSTOOD. A line that reads oddly here is the evidence that it
       * was understood wrongly. */
      const rawLine = cells.map(csvCell).join(delimiter).slice(0, RAW_LINE_MAX);

      let outcome: string;
      let detail: string | null = null;

      if (cols.error >= 0 && errorText) {
        /* THEIR REFUSAL WINS. An ingestion that told us it would not take this
         * document must not have that overwritten by an optimistic lookup — and
         * `edrms_take_custody` would happily transfer custody on a line that
         * ALSO carried a record number and an error message. So the custody
         * function is not called at all and the capture row is marked rejected
         * with their words on it. */
        outcome = 'rejected';
        detail = `The council's records system refused this document: ${errorText}`;
        if (!TOKEN_RE.test(token)) {
          outcome = 'malformed';
          detail = `This line carries an error message (${errorText}) but its token "${token}" is not one LGERP could have issued.`;
        } else {
          const hit = await c.query<any>(
            `UPDATE platform.edrms_capture
                SET status = 'rejected', last_error = $2, status_detail = NULL, updated_at = now()
              WHERE capture_token = $1 AND status <> 'captured'
              RETURNING id`, [token, errorText.slice(0, 2000)]);
          if (!hit.rows[0]) {
            detail = `The records system refused a document LGERP has no open capture for (${errorText}). `
              + 'Either it has already been captured, or this line is not ours.';
          }
        }
      } else {
        /* THE ONE PLACE CUSTODY MOVES. The outcome is whatever the function
         * returned, written down verbatim: what the screen shows and what the
         * database decided cannot drift, because they are the same string.
         *
         * SAVEPOINT because the function RAISES for a document the register can
         * no longer describe, and an unguarded raise would roll back this file's
         * other lines and the file row with them — the exact tidiness rule 4
         * forbids. */
        await c.query('SAVEPOINT ln');
        try {
          const r = await c.query<any>(
            `SELECT platform.edrms_take_custody($1,$2,$3,$4) AS outcome`, [token || null, number || null, uri, checksum]);
          outcome = String(r.rows[0]?.outcome ?? 'malformed');
          await c.query('RELEASE SAVEPOINT ln');
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT ln');
          /* The enum has no word for "the register can no longer describe this
           * document", which is the only thing the function raises for.
           * `not_written` is the closest TRUE statement — nothing transferred —
           * and the reason is kept verbatim beside it rather than being turned
           * into a tidier lie. */
          outcome = 'not_written';
          detail = String(e?.message || e).slice(0, 2000);
        }
      }

      if (!OUTCOMES.has(outcome)) {
        // A function that returned something this build has never heard of. Kept
        // as a malformed line with the word it actually said, rather than
        // failing the file on a CHECK constraint.
        detail = `The custody function returned "${outcome}", which this build does not recognise.`;
        outcome = 'malformed';
      }
      if (outcome === 'captured') matched++;
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;

      await c.query(
        `INSERT INTO platform.edrms_return_line
           (return_file_id, line_no, capture_token, record_number, uri, checksum, error_text, outcome, detail, raw_line)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [fileId, lineNo, token || null, number || null, uri, checksum, errorText, outcome, detail, rawLine]);
    }

    const lineCount = parsed.rows.length;
    const unmatched = lineCount - matched;
    /* `partly_read` means the file parsed and every line has a row, but not
     * every line transferred custody. It is the status that puts the file on a
     * person's screen without pretending the read failed. */
    const status: ReturnFileReport['status'] = unmatched ? 'partly_read' : 'read';
    const detail = lineCount
      ? `${matched} of ${lineCount} line${lineCount === 1 ? '' : 's'} transferred custody`
        + (unmatched
          ? `. ${unmatched} did not: ${Object.entries(outcomes).filter(([k]) => k !== 'captured')
              .map(([k, n]) => `${n} ${OUTCOME_WORDS[k] ?? k}`).join(', ')}. Open the file's lines to see what each one said.`
          : '. Nothing needs a person.')
      : 'This file had a header row and no data lines. The ingestion wrote a result file with nothing in it, '
        + 'which usually means it found nothing to ingest — check that it is watching the outbox folder.';

    if (parsed.raggedRows.length) {
      // Reported rather than corrected: a line with the wrong number of cells is
      // very often a quoting bug in the ingestion's export, and silently padding
      // it would put somebody's record number in the wrong column.
      this.log.warn(`Return file ${name}: ${parsed.raggedRows.length} line(s) do not have the same number of cells as the header.`);
    }

    await c.query(
      `UPDATE platform.edrms_return_file
          SET line_count = $2, matched = $3, unmatched = $4, status = $5, detail = $6
        WHERE id = $1`, [fileId, lineCount, matched, unmatched, status, detail]);

    return { returnFileId: fileId, report: { ...base, status, detail, lineCount, matched, unmatched, outcomes } };
  }

  /** A file that parsed to nothing usable. The row is still written — rule 4 is
   *  about errors being visible, and "we could not read what they sent" is one. */
  private async unreadable(
    c: PoolClient, fileId: string, base: ReturnFileReport, detail: string,
  ): Promise<{ returnFileId: string | null; report: ReturnFileReport }> {
    await c.query(
      `UPDATE platform.edrms_return_file SET status = 'unreadable', detail = $2, line_count = 0, matched = 0, unmatched = 0
        WHERE id = $1`, [fileId, detail]);
    return { returnFileId: fileId, report: { ...base, status: 'unreadable', detail } };
  }

  // ---------------------------------------------------------------------------
  // Folder work
  // ---------------------------------------------------------------------------

  /**
   * What is waiting, and nothing else.
   *
   * NOT recursive: `processed/` lives under `return/` and everything in it has
   * already been applied. Dotfiles are the operating system's (`.DS_Store`,
   * `Thumbs.db` arrives as a real file but a hidden one on the share), and
   * anything carrying our own `_lgerp-` prefix is the claim file or a marker we
   * wrote — reading our own writing back as a return file is a loop.
   */
  private async listReturnFiles(returnDir: string): Promise<string[]> {
    let entries: any[];
    try {
      entries = await readdir(returnDir, { withFileTypes: true });
    } catch (e: any) {
      if (e?.code === 'ENOENT') return [];
      throw e;
    }
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .filter((n) => !n.startsWith('.') && !n.toLowerCase().startsWith('_lgerp-'))
      .sort();
  }

  /**
   * `return/processed/<readAt>-<name>`, collision-safe.
   *
   * The timestamp goes in front rather than on the end so the folder sorts into
   * the order the files were read, which is the order somebody settling an
   * argument about what the EDRMS said wants to read them in. If that name is
   * taken — two files of the same name read in the same second — a counter is
   * added rather than either file being overwritten. Nothing here deletes
   * anything (rule 6).
   */
  private async moveToProcessed(rootReal: string, source: string, name: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
    for (let n = 0; n < 50; n++) {
      const candidate = n === 0 ? `${stamp}-${name}` : `${stamp}-${n}-${name}`;
      const target = await resolveInsideDrop(rootReal, ['return', 'processed', candidate]);
      try {
        // Exclusive by asking: rename would happily overwrite, and the file it
        // would overwrite is the evidence of an earlier read.
        await stat(target);
        continue;
      } catch { /* not there — the name is free */ }
      await rename(source, target);
      return `return/processed/${candidate}`;
    }
    throw new Error('fifty files of this name have already been processed in the same second');
  }

  // ---------------------------------------------------------------------------

  private refusal(environmentName: string, rootId: string | null, detail: string): ReturnReadResult {
    // `folderRefusal` is false here and set by the one caller that is the
    // folder's own refusal: everything else that refuses a read — the adapter
    // switched off, returns switched off — is configuration, records no batch
    // row, and says nothing about whether the writer can run.
    return { refused: true, folderRefusal: false, detail, environment: environmentName, rootId, files: [], matched: 0, unmatched: 0 };
  }

  /** Rule 5's evidence. `edrms_batch` is where "which environment addressed this
   *  folder" is answerable from the database as well as from a claim file that
   *  anybody with the folder open can delete. */
  private async recordRefusal(
    council: string, environmentName: string, rootId: string | null, userId: string | null, detail: string,
  ): Promise<void> {
    try {
      await this.tenant.query(council,
        `INSERT INTO platform.edrms_batch (status, environment, root_id, started_by, finished_at, detail)
         VALUES ('refused', $1, $2, $3, now(), $4)`,
        [environmentName, rootId, userId, `Reading return files: ${detail}`.slice(0, 4000)]);
    } catch (e: any) {
      // Best effort. The refusal is already being returned to the caller; a
      // failure to write the evidence must not turn a clean refusal into a 500.
      this.log.error(`Could not record the return-read refusal: ${e?.message || e}`);
    }
  }
}

/* =============================================================================
 * Encoding, delimiter and columns — the three things a council gets wrong
 * ===========================================================================*/

const TOKEN_RE = /^lg-[0-9a-f]{8}-[0-9a-f]{8}$/;

const OUTCOME_WORDS: Record<string, string> = {
  unknown_token: 'for a token LGERP never issued',
  already_captured: 'already captured',
  checksum_mismatch: 'with a checksum that is not what LGERP wrote',
  rejected: 'refused by the records system',
  malformed: 'malformed',
  not_written: 'for a document that was never written',
};

/**
 * Turn the bytes into text.
 *
 * CONTENT MANAGER WRITES UTF-16LE, and a council will not know that. A reader
 * that assumed UTF-8 would see every second byte as a NUL, match no column at
 * all, and report a perfectly healthy ingestion as broken — so the BOM is
 * sniffed first and, because plenty of tools write UTF-16 with no BOM at all,
 * there is a fallback that looks at where the NUL bytes fall. In UTF-16LE ASCII
 * text the NUL is the HIGH byte of each unit, so it sits at odd offsets; in
 * UTF-16BE it sits at even ones. That is a cheap, decisive test on the only two
 * encodings that reach here, and it is far better than the alternative, which is
 * a support call about a return file full of question marks.
 */
export function decodeReturnFile(bytes: Buffer): { text: string; encoding: string } | null {
  if (bytes.length === 0) return { text: '', encoding: 'utf8' };
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: bytes.subarray(3).toString('utf8'), encoding: 'utf8-bom' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: bytes.subarray(2).toString('utf16le'), encoding: 'utf16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: swap16(bytes.subarray(2)).toString('utf16le'), encoding: 'utf16be' };
  }

  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  let odd = 0; let even = 0;
  for (let i = 0; i < sample.length; i++) { if (sample[i] === 0) { if (i % 2) odd++; else even++; } }
  const half = Math.floor(sample.length / 2);
  // A third of the units carrying a NUL in the same position is not something
  // UTF-8 text does; it is what ASCII looks like in UTF-16.
  if (half > 0 && odd > half / 3 && odd > even * 4) return { text: bytes.toString('utf16le'), encoding: 'utf16le-nobom' };
  if (half > 0 && even > half / 3 && even > odd * 4) return { text: swap16(bytes).toString('utf16le'), encoding: 'utf16be-nobom' };

  return { text: bytes.toString('utf8'), encoding: 'utf8' };
}

/** Buffer.swap16 mutates in place, which would corrupt the caller's bytes — and
 *  those bytes have already been hashed. */
function swap16(b: Buffer): Buffer {
  const copy = Buffer.from(b);
  if (copy.length % 2) return copy.subarray(0, copy.length - 1).swap16();
  return copy.swap16();
}

/**
 * Comma or tab, from the header row.
 *
 * Deliberately only those two. The wider sniff in migration/csv.ts also
 * considers `;` and `|`, which is right for a council's own extract and wrong
 * here: a record number or a title containing a semicolon would out-vote the
 * real delimiter and split the header into nonsense. Tab wins a tie because a
 * header row that contains a tab at all was almost certainly written as TSV.
 */
export function sniffCommaOrTab(text: string): string {
  let line = text;
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (inQ && text[i + 1] === '"') i++; else inQ = !inQ; }
    else if (!inQ && (ch === '\n' || ch === '\r')) { line = text.slice(0, i); break; }
  }
  let tabs = 0; let commas = 0; inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (inQ && line[i + 1] === '"') i++; else inQ = !inQ; continue; }
    if (inQ) continue;
    if (ch === '\t') tabs++;
    else if (ch === ',') commas++;
  }
  return tabs >= 1 && tabs >= commas ? '\t' : ',';
}

/** Spaces, underscores, hyphens and capitals are noise; the words are the
 *  answer. "LGERP Token", "lgerp_token" and "lgerp-token" are one column. */
function normaliseHeader(h: string): string {
  return String(h ?? '').toLowerCase().replace(/[\s_\-]+/g, '');
}

export function mapColumns(headers: string[], cfg: any): { token: number; number: number; uri: number; checksum: number; error: number } {
  const norm = headers.map(normaliseHeader);
  const find = (want: any): number => {
    const w = normaliseHeader(String(want ?? ''));
    return w ? norm.indexOf(w) : -1;
  };
  return {
    token: find(cfg?.return_token_column),
    number: find(cfg?.return_number_column),
    uri: find(cfg?.return_uri_column),
    checksum: find(cfg?.return_checksum_column),
    error: find(cfg?.return_error_column),
  };
}
