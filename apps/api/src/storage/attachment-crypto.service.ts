import { Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { vault } from '../identity/secret-vault';
import { AttachmentStorageService } from './attachment-storage.service';
import { BlobRef, blobEncryptionOn, openBlob, sealBlob, sealedBlobKeyId } from './blob-crypto';
import { BlobColumn, BLOB_COLUMNS, MAGIC_SQL } from './attachment-columns';

/* =============================================================================
 * The sweep: converting the files a council ALREADY HAS.
 *
 * blob-crypto.ts seals what is uploaded from now on. This is the other half of
 * the upgrade story, and the reason there is no migration that does it:
 *
 *   A council switching this on has years of resident photographs already in
 *   property.sr_attachment — tens or hundreds of gigabytes of TOASTed bytea. An
 *   UPDATE across that table rewrites every page, writes the whole lot to the
 *   WAL a second time, runs for hours, and leaves a half-converted table if it
 *   is interrupted. Doing that inside the upgrade window, on the one operation a
 *   council is most nervous about, would be trading a real risk for a
 *   theoretical one.
 *
 * So the conversion is: bounded, resumable, restartable, and driven by the
 * council at a time of their choosing.
 *
 *   • BOUNDED — one call converts at most `limit` files (default 200) and
 *     returns how many are left. Nothing runs unattended and nothing holds a
 *     long transaction; each batch is its own.
 *   • RESUMABLE — the work queue is derived from the data itself ("files that
 *     are not sealed under the active key"), not from a cursor, so an
 *     interrupted run simply leaves fewer to do next time. Two operators running
 *     it at once waste effort but cannot corrupt anything, because re-sealing a
 *     file that has just been re-sealed is a no-op.
 *   • SAFE TO STOP — at every instant, every file in the table is readable,
 *     because the read path follows the bytes rather than the setting. There is
 *     no flag day and no window in which a photograph is unreachable.
 *
 * IT IS ALSO THE RE-KEY OPERATION, AND THAT IS WORTH SAYING PLAINLY.
 * Rotating the vault key (POST /api/admin/secrets/rotate) re-seals the five
 * stored SECRETS in one transaction — five rows, instantly. Attachments are not
 * that operation. A million sealed files are a million decrypt-and-re-encrypt
 * passes over the whole byte volume of the council's holding, and the honest
 * answer is: rotation does not touch them, they keep opening because the vault
 * keeps the old key, and re-keying them is this sweep run again — over hours or
 * days — after which the old key can be retired. `pending` reaching zero is what
 * says it is finished, and it is the ONLY thing that says so.
 * ===========================================================================*/

/*
 * The catalogue of blob columns lives in attachment-columns.ts now, shared with
 * the relocation and the consistency check. Three copies of "every place a file
 * is stored" would be three chances for a table to be encrypted but never
 * relocated, or relocated but never checked — silently, in every direction.
 *
 * That sharing is also what carried the four tables wired up in 0212 into this
 * sweep for nothing: HR documents, waste photos, knowledge-base files and venue
 * certificates can now hold their bytes on a share, and re-sealing an external
 * object is the same code path sr_attachment already used.
 */

@Injectable()
export class AttachmentCryptoService {
  private readonly log = new Logger('AttachmentCrypto');
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService) {}

  /**
   * How much of this council's stored file volume is encrypted, and under which
   * key.
   *
   * The counts are done with `substring(col from 1 for 4)`, which reads the
   * first four bytes rather than detoasting whole photographs — the difference
   * between a status page and a status page that reads the council's entire
   * image library every time somebody opens it.
   */
  async status(council: string) {
    const active = vault.activeKeyId();
    const columns: any[] = [];
    for (const spec of BLOB_COLUMNS) {
      const ext = spec.external ? `OR (${spec.external.storageCol} <> 'database' AND ${spec.external.keyCol} IS NOT NULL)` : '';
      const has = spec.external
        ? `(${spec.column} IS NOT NULL ${ext})`
        : `${spec.column} IS NOT NULL`;
      try {
        const r = (await this.tenant.query<any>(council, `
          SELECT count(*) FILTER (WHERE ${has})::int AS total,
                 count(*) FILTER (WHERE substring(${spec.column} from 1 for 4) = ${MAGIC_SQL})::int AS sealed,
                 count(*) FILTER (WHERE substring(${spec.column} from 1 for 4) = ${MAGIC_SQL}
                                    AND encode(substring(${spec.column} from 6 for 12), 'escape') <> $1)::int AS "underOldKey",
                 count(*) FILTER (WHERE ${spec.column} IS NOT NULL
                                    AND substring(${spec.column} from 1 for 4) <> ${MAGIC_SQL})::int AS "notEncrypted"
            FROM ${spec.table}`, [active ?? '']))[0];
        // Externally-stored files cannot be inspected from SQL — the bytes are in
        // a bucket or on a share — so the row's own marker is what is counted.
        const external = spec.external
          ? (await this.tenant.query<any>(council,
              `SELECT count(*)::int AS total,
                      count(*) FILTER (WHERE ${spec.external.sealedCol} = $1)::int AS sealed
                 FROM ${spec.table}
                WHERE ${spec.external.storageCol} <> 'database' AND ${spec.external.keyCol} IS NOT NULL`, [active ?? '']))[0]
          : { total: 0, sealed: 0 };
        columns.push({ ...spec, ...r, externalTotal: external.total, externalSealed: external.sealed, label: spec.label });
      } catch (e: any) {
        // A table that does not exist on this install (a module never migrated)
        // is not an error worth failing a status page over.
        columns.push({ table: spec.table, column: spec.column, label: spec.label, error: e?.message || String(e) });
      }
    }
    const st = (await this.tenant.query<any>(council,
      `SELECT last_key_id AS "lastKeyId", sealed_total AS "sealedTotal", last_run_at AS "lastRunAt",
              last_run_sealed AS "lastRunSealed", completed_at AS "completedAt"
         FROM platform.attachment_encryption_state WHERE id=1`).catch(() => [] as any[]))[0] ?? {};
    const pending = columns.reduce((n, c) => n + (c.notEncrypted ?? 0) + (c.underOldKey ?? 0)
      + Math.max(0, (c.externalTotal ?? 0) - (c.externalSealed ?? 0)), 0);
    return {
      enabled: blobEncryptionOn(),
      activeKeyId: active,
      keyring: vault.status(),
      columns,
      pending,
      externalFiles: columns.reduce((n, c) => n + (c.externalTotal ?? 0), 0),
      sweep: st,
      message: !blobEncryptionOn()
        ? 'Attachment encryption is OFF. New files are stored unencrypted. Set ATTACHMENT_ENCRYPTION=on in .env and restart — but read RUNBOOK section 7.1 first: with encryption on, losing the keyring file means losing every attachment permanently.'
        : pending === 0
          ? 'Every stored attachment is encrypted under the current key.'
          : `${pending} attachment(s) are not yet encrypted under the current key. Run POST /api/admin/attachments/encrypt until this reaches zero.`,
    };
  }

  /**
   * Convert one bounded batch.
   *
   * Each file is read, opened (which returns a plaintext buffer whether it was
   * sealed under an old key or never sealed at all), re-sealed under the active
   * key, and written back. A file that cannot be opened — sealed under a key
   * this server does not have — is COUNTED AND SKIPPED, never overwritten:
   * re-sealing a file we could not decrypt would mean writing garbage over the
   * only copy of somebody's photograph.
   */
  async sweep(council: string, user: string | null, limit = 200) {
    if (!blobEncryptionOn()) {
      return {
        ok: false,
        message: 'Attachment encryption is off (ATTACHMENT_ENCRYPTION is not set to "on"), so there is nothing to convert. ' +
          'Turn it on in .env and restart first — and back up the keyring file before you do.',
      };
    }
    const active = vault.activeKeyId();
    if (!active) {
      return { ok: false, message: `No encryption key is available (${vault.status().error ?? 'unknown reason'}), so no file can be sealed. Fix the keyring first — see RUNBOOK section 7.1.` };
    }

    let sealed = 0, skipped = 0, remaining = 0;
    const unreadable: string[] = [];

    for (const spec of BLOB_COLUMNS) {
      if (sealed >= limit) { remaining += await this.countPending(council, spec, active); continue; }
      const budget = limit - sealed;
      const extSel = spec.external ? `, ${spec.external.storageCol} AS storage, ${spec.external.keyCol} AS storage_key` : '';
      // An external object is picked up only while the row says it is not yet
      // sealed under the active key. Without that the same two hundred objects
      // would be downloaded on every run and the sweep would never advance.
      const extWhere = spec.external
        ? `OR (${spec.external.storageCol} <> 'database' AND ${spec.external.keyCol} IS NOT NULL
               AND (${spec.external.sealedCol} IS NULL OR ${spec.external.sealedCol} <> $1))`
        : '';
      let rows: any[];
      try {
        rows = await this.tenant.query<any>(council, `
          SELECT id, ${spec.column} AS blob ${extSel}
            FROM ${spec.table}
           WHERE (${spec.column} IS NOT NULL
                    AND (substring(${spec.column} from 1 for 4) <> ${MAGIC_SQL}
                         OR encode(substring(${spec.column} from 6 for 12), 'escape') <> $1))
                 ${extWhere}
           ORDER BY id
           LIMIT $2`, [active, budget]);
      } catch (e: any) {
        this.log.warn(`Skipping ${spec.table}.${spec.column}: ${e?.message || e}`);
        continue;
      }

      for (const row of rows) {
        const ref: BlobRef = { council, table: spec.table, column: spec.column, rowKey: String(row.id) };
        try {
          if (spec.external && row.storage && row.storage !== 'database') {
            // The bytes are on a share or in a bucket. Re-seal them where they
            // are, under the SAME key, so nothing else in the row changes and an
            // interrupted run leaves an object that is either wholly old or
            // wholly new — never a truncated one.
            const changed = await this.storage.resealExternal(ref, row.storage, row.storage_key);
            // The marker is written whether or not the object changed, because
            // "already sealed under this key" is exactly the state it records —
            // and not writing it would make the row eligible again next run.
            await this.tenant.withUser(council, user, async (c) => {
              await c.query(`UPDATE ${spec.table} SET ${spec.external!.sealedCol}=$2 WHERE id=$1`, [row.id, active]);
            });
            if (changed) sealed++; else skipped++;
            continue;
          }
          if (row.blob == null) { skipped++; continue; }
          const already = sealedBlobKeyId(row.blob);
          if (already === active) { skipped++; continue; }
          const plain = openBlob(row.blob as Buffer, ref) as Buffer;
          const resealed = sealBlob(plain, ref);
          await this.tenant.withUser(council, user, async (c) => {
            await c.query(`UPDATE ${spec.table} SET ${spec.column}=$2 WHERE id=$1`, [row.id, resealed]);
          });
          sealed++;
        } catch (e: any) {
          // Never overwrite what we could not read. Report it instead: an
          // unreadable file is a keyring problem, and quietly replacing it with
          // a freshly-sealed copy of nothing would destroy the evidence.
          skipped++;
          if (unreadable.length < 10) unreadable.push(`${spec.table}.${spec.column} ${row.id}: ${e?.message || e}`);
        }
      }
      remaining += await this.countPending(council, spec, active);
    }

    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`
        UPDATE platform.attachment_encryption_state
           SET last_key_id=$1, sealed_total = sealed_total + $2, last_run_at = now(), last_run_sealed = $2,
               completed_at = CASE WHEN $3::int = 0 THEN now() ELSE NULL END, updated_at = now()
         WHERE id=1`, [active, sealed, remaining]);
    });

    return {
      ok: true, sealed, skipped, remaining, keyId: active,
      unreadable: unreadable.length ? unreadable : undefined,
      message: remaining === 0
        ? `${sealed} file(s) encrypted. Nothing is left to convert` +
          (unreadable.length
            ? ', but some files could not be opened — see the "unreadable" list. Do not delete them; restore the keyring that sealed them.'
            : '.')
        : `${sealed} file(s) encrypted, ${remaining} still to do. Run this again — it is safe to repeat and safe to stop.`,
    };
  }

  private async countPending(council: string, spec: BlobColumn, active: string): Promise<number> {
    const ext = spec.external
      ? ` OR (${spec.external.storageCol} <> 'database' AND ${spec.external.keyCol} IS NOT NULL
              AND (${spec.external.sealedCol} IS NULL OR ${spec.external.sealedCol} <> $1))`
      : '';
    try {
      const r = (await this.tenant.query<any>(council, `
        SELECT count(*)::int AS n FROM ${spec.table}
         WHERE (${spec.column} IS NOT NULL
                AND (substring(${spec.column} from 1 for 4) <> ${MAGIC_SQL}
                     OR encode(substring(${spec.column} from 6 for 12), 'escape') <> $1))${ext}`, [active]))[0];
      return r?.n ?? 0;
    } catch { return 0; }
  }
}
