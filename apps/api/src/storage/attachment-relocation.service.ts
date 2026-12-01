import { Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, StorageKind } from './attachment-storage.service';
import { sealedBlobKeyId } from './blob-crypto';
import { BlobColumn, EXTERNAL_COLUMNS, ExternalSpec } from './attachment-columns';

/* =============================================================================
 * MOVING THE FILES A COUNCIL ALREADY HAS.
 *
 * ATTACHMENT_STORAGE decides where the NEXT upload goes. It has never had
 * anything to say about the previous three hundred thousand, and until now there
 * was no way to move them at all — a council that switched to a file share got a
 * database that stopped growing and a database that never shrank.
 *
 * This is the other half, and it is deliberately shaped exactly like the
 * encryption sweep (attachment-crypto.service.ts), because the constraints are
 * the same ones and they were already thought through there:
 *
 *   • BOUNDED — one call moves at most `limit` files and returns how many are
 *     left. Nothing runs unattended, nothing holds a long transaction, and a
 *     council on a single Windows box is never in the position of having started
 *     something enormous that they cannot see and cannot stop.
 *   • RESUMABLE, FROM THE DATA — the work queue is "rows whose bytes are not
 *     where they should be", derived from the rows themselves, not from a
 *     cursor. An interrupted run leaves fewer to do next time. Two operators
 *     running it at once waste effort and cannot corrupt anything.
 *   • SAFE TO STOP AT ANY INSTANT — at every moment, in both directions, every
 *     file in the table is readable, because the read path follows the ROW and
 *     the row is only ever updated once the bytes are provably at their new home.
 *
 * ============================ THE ORDER OF OPERATIONS =======================
 *
 * This is the whole of the safety argument, and it is worth reading twice
 * because getting it wrong destroys a resident's only copy of something.
 *
 * DATABASE → SHARE, per file:
 *      1. read the bytea                          (row still authoritative)
 *      2. write the object at a NEW key           (two copies now exist)
 *      3. READ IT BACK AND COMPARE EVERY BYTE     ← the step that must not be skipped
 *      4. UPDATE the row: storage/key set, bytea NULL   (one atomic statement)
 *      5. (nothing to delete — step 4 removed the old copy)
 *   Interrupted before 4 → the row still points at the database, the file is
 *   still there, and the object written at step 2 is an orphan the consistency
 *   check will report. Wasted space, never lost data.
 *
 * SHARE → DATABASE, per file:
 *      1. read the object                         (row still authoritative)
 *      2. UPDATE the row: bytea set, storage='database', key NULL
 *      3. delete the object
 *   Interrupted between 2 and 3 → an orphan object. Same trade, same direction:
 *   ALWAYS leave a spare copy rather than a gap.
 *
 * Note what step 3 of the first list is NOT: it is not "the write returned 200".
 * A write can return success to an NFS client whose server then fills up, and an
 * object store can accept a PUT that a mis-scoped lifecycle rule deletes an hour
 * later. Verification reads the bytes back through the same path a resident
 * would, and compares them. A byte that fails to verify leaves the row exactly
 * as it was, removes the half-written object, and is REPORTED.
 *
 * ========================= WHY THE BYTES ARE NEVER OPENED ===================
 *
 * The relocation moves the stored envelope VERBATIM — it does not decrypt and it
 * does not re-encrypt. Two consequences, both wanted:
 *
 *   • A council can relocate files it currently cannot decrypt. A file sealed
 *     under a key missing from the keyring is still the council's file; refusing
 *     to move it would strand it, and needing the key to move it would make the
 *     move require a privilege it has no business requiring.
 *   • Relocation and re-keying stay separate operations with separate progress.
 *     `storage_sealed` is carried across from the envelope's own header, so the
 *     encryption sweep picks up where it left off either way.
 * ===========================================================================*/

export type Direction = 'external' | 'database';

type Failure = { where: string; id: string; problem: string };

@Injectable()
export class AttachmentRelocationService {
  private readonly log = new Logger('AttachmentRelocation');

  constructor(
    private readonly tenant: TenantService,
    private readonly storage: AttachmentStorageService,
  ) {}

  /**
   * Where every stored file currently is, per table, and what would move.
   *
   * Counted with `count(*) FILTER`, never by fetching bytes — the difference
   * between a status page and a status page that reads the council's entire
   * image library each time somebody opens it.
   */
  async status(council: string) {
    const target = this.storage.describe();
    const columns: any[] = [];
    for (const spec of EXTERNAL_COLUMNS) {
      const ext = spec.external;
      try {
        const r = (await this.tenant.query<any>(council, `
          SELECT count(*) FILTER (WHERE ${spec.column} IS NOT NULL)::int AS "inDatabase",
                 count(*) FILTER (WHERE ${ext.storageCol} = 'filesystem')::int   AS "onFilesystem",
                 count(*) FILTER (WHERE ${ext.storageCol} = 'object_store')::int AS "inObjectStore",
                 COALESCE(sum(pg_column_size(${spec.column})) FILTER (WHERE ${spec.column} IS NOT NULL), 0)::bigint AS "databaseBytes"
            FROM ${spec.table}`))[0];
        columns.push({
          table: spec.table, column: spec.column, label: spec.label,
          inDatabase: r.inDatabase, onFilesystem: r.onFilesystem, inObjectStore: r.inObjectStore,
          databaseBytes: Number(r.databaseBytes),
        });
      } catch (e: any) {
        // A table a given install never migrated is not a reason to fail a
        // status page.
        columns.push({ table: spec.table, column: spec.column, label: spec.label, error: String(e?.message || e).slice(0, 200) });
      }
    }
    const thumbNote =
      'property.sr_attachment.thumb_data stays in the database in every mode, deliberately: a thumbnail is read on every list ' +
      'render, it is capped at 65,600 bytes by a CHECK constraint, and moving it would turn one query into that query plus six ' +
      'round trips to the share. See apps/api/src/storage/attachment-columns.ts.';

    const inDatabase = columns.reduce((n, c) => n + (c.inDatabase ?? 0), 0);
    const external = columns.reduce((n, c) => n + (c.onFilesystem ?? 0) + (c.inObjectStore ?? 0), 0);
    const databaseBytes = columns.reduce((n, c) => n + (c.databaseBytes ?? 0), 0);
    const st = (await this.tenant.query<any>(council, `
      SELECT last_direction AS "lastDirection", last_target AS "lastTarget", last_location AS "lastLocation",
             moved_total AS "movedTotal", bytes_total AS "bytesTotal", last_run_at AS "lastRunAt",
             last_run_moved AS "lastRunMoved", last_run_failed AS "lastRunFailed", last_error AS "lastError",
             completed_at AS "completedAt"
        FROM platform.attachment_relocation_state WHERE id=1`).catch(() => [] as any[]))[0] ?? {};

    return {
      configured: target.kind,
      location: target.location,
      columns,
      inDatabase,
      external,
      databaseBytes,
      thumbnails: thumbNote,
      relocation: st,
      message: target.kind === 'database'
        ? (external > 0
            ? `No external store is configured on this instance, but ${external} file(s) are recorded as living outside the database. ` +
              'Those files CANNOT BE READ from here — set ATTACHMENT_STORAGE (and ATTACHMENT_DIR or the S3 settings) back to what they were, ' +
              'or run the relocation in the "database" direction from an instance that can reach the store.'
            : 'Attachments are stored in the database. Set ATTACHMENT_STORAGE to move new uploads elsewhere, then run this to move the history.')
        : inDatabase === 0
          ? `Every attachment is in ${target.kind} storage (${target.location}).`
          : `${inDatabase} file(s) are still in the database (${(databaseBytes / 1_073_741_824).toFixed(2)} GB). ` +
            'Run POST /api/admin/attachments/relocate until it reports nothing left. It is safe to repeat and safe to stop.',
    };
  }

  /**
   * Move one bounded batch.
   *
   * `direction: 'external'` moves database → the configured share or bucket.
   * `direction: 'database'` moves it back — a council that tries a share and
   * abandons it must not be stranded on it, and that is not a hypothetical:
   * the commonest reason to abandon one is that it turned out to be a single
   * machine's local disk that nothing backs up.
   */
  async relocate(council: string, user: string | null, opts: { direction?: Direction; limit?: number } = {}) {
    const direction: Direction = opts.direction === 'database' ? 'database' : 'external';
    const limit = Math.min(Math.max(Number(opts.limit ?? 200) || 200, 1), 2000);
    const target = this.storage.describe();

    if (direction === 'external' && target.kind === 'database') {
      return {
        ok: false, direction, moved: 0, failed: 0, remaining: 0,
        message: 'No external attachment store is configured on this instance, so there is nowhere to move files to. ' +
          'Set ATTACHMENT_STORAGE=filesystem (with ATTACHMENT_DIR) or ATTACHMENT_STORAGE=object_store (with the S3 settings) ' +
          'in .env, restart, and run this again.',
      };
    }

    // Refuse to start a move into a store we cannot demonstrably write to and
    // read back. Discovering the share is read-only on file four hundred, having
    // already reported three hundred and ninety-nine successes, is a worse
    // outcome than not starting.
    if (direction === 'external') {
      const probe = await this.storage.probe(0);
      if (!probe.ok) {
        return {
          ok: false, direction, moved: 0, failed: 0, remaining: 0,
          message: `Not starting: ${probe.detail} Fix the store and run this again — nothing has been moved.`,
        };
      }
    }

    let moved = 0, failed = 0, bytes = 0;
    const failures: Failure[] = [];

    for (const spec of EXTERNAL_COLUMNS) {
      if (moved + failed >= limit) break;
      const budget = limit - moved - failed;
      try {
        const r = direction === 'external'
          ? await this.toExternal(council, user, spec, budget, failures)
          : await this.toDatabase(council, user, spec, budget, failures);
        moved += r.moved; failed += r.failed; bytes += r.bytes;
      } catch (e: any) {
        // A whole column failing (the table does not exist on this install, the
        // share vanished mid-run) stops THAT column and no other. The run
        // reports it and the remaining count still tells the truth.
        this.log.warn(`Relocation of ${spec.table}.${spec.column} stopped: ${e?.message || e}`);
        failures.push({ where: `${spec.table}.${spec.column}`, id: '-', problem: String(e?.message || e).slice(0, 300) });
        failed++;
      }
    }

    const remaining = await this.countPending(council, direction);

    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`
        UPDATE platform.attachment_relocation_state
           SET last_direction=$1, last_target=$2, last_location=$3,
               moved_total = moved_total + $4, bytes_total = bytes_total + $5,
               last_run_at = now(), last_run_moved = $4, last_run_failed = $6, last_error = $7,
               completed_at = CASE WHEN $8::int = 0 AND $6::int = 0 THEN now() ELSE NULL END,
               updated_at = now()
         WHERE id=1`,
        [direction, target.kind, target.location, moved, bytes, failed,
         failures.length ? failures[0].problem.slice(0, 500) : null, remaining]);
    });

    return {
      ok: true, direction, moved, failed, bytes, remaining,
      target: direction === 'external' ? target : { kind: 'database' as StorageKind, location: null },
      failures: failures.length ? failures.slice(0, 10) : undefined,
      message: remaining === 0 && failed === 0
        ? `${moved} file(s) moved. Nothing is left to move${direction === 'external' ? ` — every attachment is now in ${target.kind} storage.` : ' — every attachment is back in the database.'}`
        : failed > 0
          ? `${moved} file(s) moved, ${failed} could not be and were LEFT WHERE THEY WERE — every one of them is still readable. ` +
            `${remaining} still to do. See the "failures" list, fix the cause, and run this again.`
          : `${moved} file(s) moved, ${remaining} still to do. Run this again — it is safe to repeat and safe to stop.`,
    };
  }

  /* ----------------------------------------------------------------------- */

  /** Database → the configured external store, for one column. */
  private async toExternal(
    council: string, user: string | null, spec: BlobColumn & { external: ExternalSpec }, budget: number, failures: Failure[],
  ): Promise<{ moved: number; failed: number; bytes: number }> {
    const ext = spec.external;
    const rows = await this.tenant.query<any>(council, `
      SELECT id, ${spec.column} AS blob
        FROM ${spec.table}
       WHERE ${ext.storageCol} = 'database' AND ${spec.column} IS NOT NULL
       ORDER BY id
       LIMIT $1`, [budget]);

    let moved = 0, failed = 0, bytes = 0;
    for (const row of rows) {
      const blob: Buffer = row.blob;
      let placed: { storage: StorageKind; key: string } | null = null;
      try {
        // (2) Two copies exist from here until the UPDATE.
        placed = await this.storage.putRaw(council, spec.kind, blob);

        // (3) THE STEP THAT MUST NOT BE SKIPPED. Read it back through the same
        // path a resident's download would take and compare every byte. A write
        // that returned success is not evidence that a file is retrievable: an
        // NFS server can accept a write and then fill up, and an object store
        // can accept a PUT that a mis-scoped lifecycle rule removes an hour
        // later. This is the difference between "we moved your documents" and
        // "we deleted your documents".
        const back = await this.storage.getRaw(placed.storage, placed.key);
        if (back.length !== blob.length || Buffer.compare(back, blob) !== 0) {
          throw new Error(`the file did not read back identically (${blob.length} bytes written, ${back.length} bytes returned)`);
        }

        // (4) One statement. The bytea goes and the pointer arrives together, so
        // there is no instant at which the row is readable from neither place.
        // The WHERE clause re-asserts the precondition, so two operators running
        // this at once cannot both claim the same row.
        const sealedKeyId = sealedBlobKeyId(blob);
        const done = await this.tenant.withUser(council, user, async (c) => {
          const r = await c.query(
            `UPDATE ${spec.table}
                SET ${ext.storageCol} = $2, ${ext.keyCol} = $3, ${ext.sealedCol} = $4, ${spec.column} = NULL
              WHERE id = $1 AND ${ext.storageCol} = 'database' AND ${spec.column} IS NOT NULL`,
            [row.id, placed!.storage, placed!.key, sealedKeyId]);
          return r.rowCount || 0;
        });
        if (!done) {
          // Somebody else moved it while we were writing. Ours is now the
          // orphan; take it away rather than leave it for the consistency check.
          await this.storage.remove(placed.storage, placed.key);
          continue;
        }
        moved++; bytes += blob.length;
      } catch (e: any) {
        // Nothing has been changed in the database, so the row is exactly as
        // readable as it was a moment ago. Clean up the half-written object so a
        // failed run does not accumulate orphans, and say what happened.
        if (placed) await this.storage.remove(placed.storage, placed.key).catch(() => undefined);
        failed++;
        if (failures.length < 10) failures.push({ where: `${spec.table}.${spec.column}`, id: String(row.id), problem: String(e?.message || e).slice(0, 300) });
        // A store that is full or gone will fail on every remaining file too.
        // Stop this column rather than produce four hundred identical failures.
        if (this.looksTerminal(e)) throw e;
      }
    }
    return { moved, failed, bytes };
  }

  /** The external store → back into the database, for one column. */
  private async toDatabase(
    council: string, user: string | null, spec: BlobColumn & { external: ExternalSpec }, budget: number, failures: Failure[],
  ): Promise<{ moved: number; failed: number; bytes: number }> {
    const ext = spec.external;
    const rows = await this.tenant.query<any>(council, `
      SELECT id, ${ext.storageCol} AS storage, ${ext.keyCol} AS key
        FROM ${spec.table}
       WHERE ${ext.storageCol} <> 'database' AND ${ext.keyCol} IS NOT NULL
       ORDER BY id
       LIMIT $1`, [budget]);

    let moved = 0, failed = 0, bytes = 0;
    for (const row of rows) {
      try {
        // (1) Read the envelope as stored. No decryption: see the header.
        const blob = await this.storage.getRaw(row.storage, row.key);
        if (!blob?.length) throw new Error('the stored file is empty');

        // (2) The bytes land in the row and the pointer clears in one statement.
        const done = await this.tenant.withUser(council, user, async (c) => {
          const r = await c.query(
            `UPDATE ${spec.table}
                SET ${spec.column} = $2, ${ext.storageCol} = 'database', ${ext.keyCol} = NULL, ${ext.sealedCol} = NULL
              WHERE id = $1 AND ${ext.storageCol} <> 'database'`,
            [row.id, blob]);
          return r.rowCount || 0;
        });
        if (!done) continue;   // somebody else brought it back first
        moved++; bytes += blob.length;

        // (3) ONLY NOW is the external copy removed, and even this is
        // best-effort: an object that survives is an orphan the consistency
        // check reports, which is a cost. An object deleted before the row
        // committed would be a loss.
        await this.storage.remove(row.storage, row.key).catch(() => undefined);
      } catch (e: any) {
        failed++;
        if (failures.length < 10) failures.push({ where: `${spec.table}.${spec.column}`, id: String(row.id), problem: String(e?.message || e).slice(0, 300) });
        if (this.looksTerminal(e)) throw e;
      }
    }
    return { moved, failed, bytes };
  }

  /**
   * Is this failure about THIS file, or about the store?
   *
   * A full disk, a vanished share and a rejected credential will fail on every
   * remaining file in exactly the same way. Grinding through four hundred of
   * them to produce four hundred identical lines wastes the operator's time and
   * buries the one sentence that matters.
   */
  private looksTerminal(e: any): boolean {
    const code = String(e?.code || '');
    const msg = String(e?.message || e);
    return ['ENOSPC', 'EDQUOT', 'EROFS', 'ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'ESTALE', 'ENETDOWN', 'EHOSTUNREACH', 'ECONNREFUSED'].includes(code)
      || /HTTP 40[13]|HTTP 5\d\d|no space left|timed out|not configured on this instance/i.test(msg);
  }

  /** How many files are still on the wrong side, in the given direction. */
  async countPending(council: string, direction: Direction): Promise<number> {
    let n = 0;
    for (const spec of EXTERNAL_COLUMNS) {
      const ext = spec.external;
      const where = direction === 'external'
        ? `${ext.storageCol} = 'database' AND ${spec.column} IS NOT NULL`
        : `${ext.storageCol} <> 'database' AND ${ext.keyCol} IS NOT NULL`;
      try {
        const r = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM ${spec.table} WHERE ${where}`))[0];
        n += r?.n ?? 0;
      } catch { /* a table this install does not have */ }
    }
    return n;
  }

  /** How many files this council holds outside the database, for the backup
   *  and health paths that need the number without the whole status page. */
  async externalCount(council: string): Promise<number> {
    return this.countPending(council, 'database');
  }
}
