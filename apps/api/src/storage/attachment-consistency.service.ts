import { Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from './attachment-storage.service';
import { EXTERNAL_COLUMNS } from './attachment-columns';

/* =============================================================================
 * DO THE ROWS AND THE FILES STILL AGREE?
 *
 * ========================= THE PROBLEM THIS EXISTS FOR ======================
 *
 * While attachments are `bytea`, `Backup.bat` is the whole backup system and it
 * cannot be wrong: one pg_dump, one pg_restore, and a row and its bytes can
 * never disagree because they are the same write. That property is not a
 * convenience — it is the reason a council with no database administrator can
 * operate this system at all.
 *
 * Moving bytes to a file server destroys it, permanently and by construction.
 * The database and the store are two systems with two clocks and two backup
 * regimes, and NOTHING in PostgreSQL notices when they drift:
 *
 *   • restore the database to Tuesday, share still at Thursday
 *       → rows pointing at files that do not exist, plus files nothing
 *         references (everything uploaded Wed–Thu).
 *   • restore the share to Tuesday, database still at Thursday
 *       → every file uploaded Wed–Thu is GONE, and the only symptom is a
 *         resident clicking their own photograph and getting an error.
 *   • a privacy erasure that ran while the share was unreachable
 *       → the row is gone and the file is still there. The council believes it
 *         destroyed something it did not.
 *   • a half-finished relocation, an interrupted upload, a lifecycle rule on the
 *     bucket that somebody scoped one prefix too wide.
 *
 * None of these announce themselves. All of them are cheap to detect and
 * expensive to discover late. So the check is deliberate, bounded, and run on a
 * schedule; its answer is written to platform.attachment_store_check so the
 * System Health screen can go red on it without re-running it every minute.
 *
 * ============================= WHAT IT REPORTS ==============================
 *
 * Three findings, and each one has a DIFFERENT right answer, which is why they
 * are counted separately rather than rolled into "problems":
 *
 *   missing   A row says its file is on the share; the file is not there.
 *             This is data loss. Restore the store from the backup that matches
 *             this database, or accept that the file is gone and delete the row
 *             so residents stop being shown a broken link.
 *
 *   orphan    A file is on the share; no row points at it. Usually harmless
 *             (an interrupted relocation), sometimes not: it can be a file a
 *             privacy erasure was supposed to destroy and could not. Never
 *             delete these automatically — see the warning below.
 *
 *   mismatch  The file is there and is not the size the row says. Truncation:
 *             a disk that filled mid-write, or a copy that was interrupted.
 *             Silent, and the file will not open.
 *
 * ============ THE WARNING THAT MATTERS MORE THAN ANY OF THE COUNTS ==========
 *
 * ORPHANS ARE ONLY MEANINGFUL IF THIS DATABASE IS THE ONLY ONE USING THIS
 * STORE. Run this against a test restore — `Restore.bat -Into lgerp_restore_test`
 * — and it will report every file uploaded since that backup as an orphan,
 * because the scratch database genuinely does not reference them. They are the
 * LIVE council's files. Deleting them on the strength of this report would
 * destroy production data from a database nobody thought was production.
 *
 * That is why nothing here deletes anything, ever, and why the note travels with
 * the result rather than living only in a runbook nobody has open at the time.
 * ===========================================================================*/

/** 'LGB1' | ver(1) | key id (12) | iv (12) | tag (16). See secret-vault.ts. */
const ENVELOPE_BYTES = 45;

export type Finding = {
  kind: 'missing' | 'orphan' | 'mismatch';
  table?: string;
  column?: string;
  rowId?: string;
  key: string;
  detail: string;
  advice: string;
};

@Injectable()
export class AttachmentConsistencyService {
  private readonly log = new Logger('AttachmentConsistency');

  constructor(
    private readonly tenant: TenantService,
    private readonly storage: AttachmentStorageService,
  ) {}

  /**
   * Run the check.
   *
   * Cheap by construction, because it has to be runnable nightly on a hundred
   * thousand files: every probe is a `stat` or a HEAD, so nothing is downloaded,
   * and `limit` bounds the number of rows probed in one pass. `rowsChecked`
   * against `rowsExternal` says how much of the holding this pass actually
   * covered — "I checked the first five hundred" and "there are five hundred"
   * are different statements and only one of them is true.
   */
  async check(council: string, opts: { limit?: number; orphans?: boolean; record?: boolean } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 500) || 500, 1), 20_000);
    const wantOrphans = opts.orphans !== false;
    const target = this.storage.describe();
    const findings: Finding[] = [];

    // Nothing external means nothing can disagree. Say so plainly rather than
    // returning a page of zeroes that looks like a check that did not run.
    const rowsExternal = await this.countExternal(council);
    if (rowsExternal === 0 && target.kind === 'database') {
      const result = {
        ok: true, reachable: true, store: target, rowsExternal: 0, rowsChecked: 0,
        missing: 0, orphans: 0, mismatches: 0, orphansChecked: true, findings: [],
        message: 'Attachments are stored in the database, so a row and its bytes are the same write and cannot disagree. ' +
          'One pg_dump is the whole backup. There is nothing to check.',
        note: null as string | null,
      };
      if (opts.record !== false) await this.record(council, result);
      return result;
    }

    // Reachability FIRST. A store that cannot be reached must never be reported
    // as a hundred thousand missing files — that is the single most alarming and
    // least useful thing this code could produce, and an operator who sees it
    // once will not trust the check again.
    const probe = await this.storage.probe(0);
    if (!probe.ok) {
      const result = {
        ok: false, reachable: false, store: target, rowsExternal, rowsChecked: 0,
        missing: 0, orphans: 0, mismatches: 0, orphansChecked: false, findings: [],
        message: `The attachment store could not be reached, so nothing could be checked. ${probe.detail}`,
        note: 'This is NOT a report that files are missing. Until the store answers, whether the files are there is unknown.',
      };
      if (opts.record !== false) await this.record(council, result);
      return result;
    }

    /* ---- 1. Rows whose file should be there ------------------------------ */
    let rowsChecked = 0, missing = 0, mismatches = 0;
    const referenced = new Set<string>();
    let budget = limit;

    for (const spec of EXTERNAL_COLUMNS) {
      const ext = spec.external;
      let rows: any[];
      try {
        rows = await this.tenant.query<any>(council, `
          SELECT id, ${ext.storageCol} AS storage, ${ext.keyCol} AS key, ${ext.sealedCol} AS sealed
                 ${spec.sizeCol ? `, ${spec.sizeCol} AS size` : ', NULL::bigint AS size'}
            FROM ${spec.table}
           WHERE ${ext.storageCol} <> 'database' AND ${ext.keyCol} IS NOT NULL
           ORDER BY id
           LIMIT $1`, [Math.max(budget, 0)]);
      } catch (e: any) {
        this.log.warn(`Skipping ${spec.table}.${spec.column}: ${e?.message || e}`);
        continue;
      }
      for (const row of rows) {
        if (budget <= 0) break;
        budget--; rowsChecked++;
        referenced.add(row.key);
        let st: { size: number } | null;
        try {
          st = await this.storage.stat(row.storage, row.key);
        } catch (e: any) {
          // The store stopped answering PART WAY THROUGH. Stop and say so
          // rather than converting the rest of the run into "missing".
          const result = {
            ok: false, reachable: false, store: target, rowsExternal, rowsChecked,
            missing, orphans: 0, mismatches, orphansChecked: false, findings: findings.slice(0, 50),
            message: `The attachment store stopped answering part way through the check (${String(e?.message || e).slice(0, 200)}). ` +
              `${rowsChecked} row(s) were checked before that; the rest are unknown, not missing.`,
            note: null as string | null,
          };
          if (opts.record !== false) await this.record(council, result);
          return result;
        }
        if (!st) {
          missing++;
          if (findings.length < 50) findings.push({
            kind: 'missing', table: spec.table, column: spec.column, rowId: String(row.id), key: row.key,
            detail: `The row says its file is at ${row.storage}:${row.key}; the store does not have it.`,
            advice: 'Restore the attachment store from the copy that matches this database. If the file is genuinely gone, ' +
              'delete the row so residents and staff stop being shown a link that cannot work — but not before you are sure, ' +
              'because for a resident-uploaded photograph this row is the only record it ever existed.',
          });
          continue;
        }
        // Size, when the table records one. The stored object is the plaintext
        // plus the encryption envelope when it is sealed, and the row remembers
        // which — so the expected size is exact rather than a tolerance.
        if (row.size != null && st.size >= 0) {
          const expected = Number(row.size) + (row.sealed ? ENVELOPE_BYTES : 0);
          if (st.size !== expected) {
            mismatches++;
            if (findings.length < 50) findings.push({
              kind: 'mismatch', table: spec.table, column: spec.column, rowId: String(row.id), key: row.key,
              detail: `The row records ${row.size} bytes${row.sealed ? ' (plus a 45-byte encryption envelope)' : ''}, ` +
                `so the stored file should be ${expected} bytes. It is ${st.size}.`,
              advice: st.size < expected
                ? 'Short: the write was interrupted, usually by a full disk. The file will not open. Restore it from the store\'s own backup.'
                : 'Longer than the row says. Something other than iConciergeCRM has written to this key. Restore it from the store\'s own backup and check who else has write access.',
            });
          }
        }
      }
      if (budget <= 0) break;
    }

    /* ---- 2. Files nothing points at -------------------------------------- */
    let orphans = 0, orphansChecked = false;
    let listNote: string | null = null;
    if (wantOrphans && target.kind !== 'database') {
      try {
        const listed = await this.storage.listKeys(council, 20_000);
        if (!listed.complete) {
          listNote = `The store holds more than ${listed.keys.length} files for this council; only the first ${listed.keys.length} were compared, ` +
            'so the orphan count is a floor, not a total.';
        }
        // Every key the DATABASE references, across every column — not just the
        // page of rows probed above, or every file beyond the limit would be
        // reported as an orphan.
        const all = await this.allReferencedKeys(council);
        for (const k of listed.keys) {
          if (all.has(k.key)) continue;
          orphans++;
          if (findings.length < 50) findings.push({
            kind: 'orphan', key: k.key,
            detail: `${k.key} (${k.size} bytes) is in the store and no row in this database points at it.`,
            advice: 'Usually harmless — an interrupted relocation or upload leaves one. DO NOT delete it on the strength of this report ' +
              'unless you are certain this database is the only one using this store: run this against a test restore and every file ' +
              'uploaded since that backup looks like an orphan, and they are the live council\'s files. It can also be a file a privacy ' +
              'erasure was meant to destroy while the store was unreachable — check the erasure register before dismissing it.',
          });
        }
        orphansChecked = true;
      } catch (e: any) {
        listNote = `The store could not be listed, so orphan files were not checked: ${String(e?.message || e).slice(0, 200)}. ` +
          'Some object stores do not grant list permission to the key iConciergeCRM uses; that is a legitimate configuration, ' +
          'and it means orphans have to be found some other way.';
      }
    }

    const ok = missing === 0 && mismatches === 0;
    const result = {
      ok, reachable: true, store: target, rowsExternal, rowsChecked,
      missing, orphans, mismatches, orphansChecked,
      findings: findings.slice(0, 50),
      message: ok
        ? `Checked ${rowsChecked} of ${rowsExternal} externally-stored file(s) against ${target.location}. ` +
          `Every one is present and the right size.` +
          (orphansChecked ? (orphans ? ` ${orphans} file(s) in the store are not referenced by any row.` : ' Nothing in the store is unreferenced.') : '')
        : `${missing} file(s) recorded in the database are NOT in the attachment store` +
          (mismatches ? `, and ${mismatches} are the wrong size` : '') +
          `. This is the database and the file store disagreeing — see RUNBOOK section 7.3.`,
      note: [
        listNote,
        orphansChecked && orphans > 0
          ? 'Orphans are only meaningful if this database is the ONLY one using this store. A test restore will report the live council\'s files as orphans.'
          : null,
        rowsChecked < rowsExternal
          ? `Only ${rowsChecked} of ${rowsExternal} rows were probed in this pass. Raise the limit, or run it again — it starts from the same place, so a repeated run at the same limit checks the same files.`
          : null,
      ].filter(Boolean).join(' ') || null,
    };
    if (opts.record !== false) await this.record(council, result);
    return result;
  }

  /** The last recorded result, for the health screen and the watchdog — so a red
   *  light costs one row read rather than a re-run over the whole store. */
  async lastCheck(council: string) {
    return (await this.tenant.query<any>(council, `
      SELECT ran_at AS "ranAt", store_kind AS "storeKind", store_location AS "storeLocation",
             rows_checked AS "rowsChecked", rows_external AS "rowsExternal",
             missing_files AS "missing", orphan_files AS "orphans", size_mismatches AS "mismatches",
             orphans_checked AS "orphansChecked", ok, findings, note
        FROM platform.attachment_store_check WHERE id=1`).catch(() => [] as any[]))[0] ?? null;
  }

  /* ----------------------------------------------------------------------- */

  private async countExternal(council: string): Promise<number> {
    let n = 0;
    for (const spec of EXTERNAL_COLUMNS) {
      const ext = spec.external;
      try {
        const r = (await this.tenant.query<any>(council,
          `SELECT count(*)::int AS n FROM ${spec.table} WHERE ${ext.storageCol} <> 'database' AND ${ext.keyCol} IS NOT NULL`))[0];
        n += r?.n ?? 0;
      } catch { /* a table this install does not have */ }
    }
    return n;
  }

  /** Every storage key referenced anywhere in this council's database. Text
   *  columns over a partial index; it is a few megabytes at a million files. */
  private async allReferencedKeys(council: string): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const spec of EXTERNAL_COLUMNS) {
      const ext = spec.external;
      try {
        const rows = await this.tenant.query<any>(council,
          `SELECT ${ext.keyCol} AS key FROM ${spec.table} WHERE ${ext.storageCol} <> 'database' AND ${ext.keyCol} IS NOT NULL`);
        for (const r of rows) keys.add(r.key);
      } catch { /* a table this install does not have */ }
    }
    return keys;
  }

  private async record(council: string, r: any): Promise<void> {
    try {
      await this.tenant.query(council, `
        UPDATE platform.attachment_store_check
           SET ran_at = now(), store_kind = $1, store_location = $2,
               rows_checked = $3, rows_external = $4, missing_files = $5, orphan_files = $6,
               size_mismatches = $7, orphans_checked = $8, ok = $9, findings = $10::jsonb,
               note = $11, updated_at = now()
         WHERE id = 1`,
        [r.store?.kind ?? null, r.store?.location ?? null, r.rowsChecked, r.rowsExternal,
         r.missing, r.orphans, r.mismatches, r.orphansChecked, r.ok,
         JSON.stringify(r.findings ?? []), [r.message, r.note].filter(Boolean).join(' ').slice(0, 2000)]);
    } catch (e: any) {
      // Recording the check must never fail the check.
      this.log.warn(`Could not record the attachment store check: ${e?.message || e}`);
    }
  }
}
