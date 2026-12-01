import { Injectable, Logger, Optional, PayloadTooLargeException } from '@nestjs/common';
import { MalwareScanService } from './malware-scan.service';
import { randomUUID } from 'crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile, unlink } from 'fs/promises';
import { dirname, join, resolve, sep } from 'path';
import { Readable } from 'node:stream';
import { ObjectStore, S3Config } from './object-store';
import { BlobRef, blobEncryptionOn, isSealedBlob, openBlob, sealBlob, sealedBlobKeyId } from './blob-crypto';
import { SecretVault, vault } from '../identity/secret-vault';

export type StorageKind = 'database' | 'filesystem' | 'object_store';

/**
 * What a download gets back: bytes ready to send, or a stream to pipe.
 *
 * Two shapes rather than one, because the two cases really are different and
 * pretending otherwise is how a 40 MB file ends up in the heap anyway. See
 * `openExternal`.
 */
export type BlobDelivery =
  | { kind: 'buffer'; data: Buffer; size: number }
  | { kind: 'stream'; stream: Readable; size: number | null };

/** The answer to "is the attachment store reachable?", named so /ready and the
 *  watchdog give the operator the same words. */
export type StoreProbe = { ok: boolean; kind: StorageKind; location: string | null; detail: string };

/** The reachability probe writes one object, in its own prefix, so it can never
 *  collide with a council's files and can be excluded from an orphan listing by
 *  name rather than by guesswork. */
const PROBE_PREFIX = '_lgerp/';
const PROBE_NAME = '.lgerp-store-probe';

/**
 * Where an attachment's BYTES live.
 *
 * Today every uploaded file — resident photos above all — is stored inline in
 * PostgreSQL as `bytea`. That is genuinely the right choice for a pilot: one
 * thing to back up, one thing to restore, transactional with the record it
 * belongs to. It is the wrong choice at 100,000 residents, for reasons that
 * compound:
 *
 *   - a phone photo is 3–5 MB, and they are the single fastest-growing thing in
 *     the system;
 *   - they bloat every base backup and every WAL segment, so the backup window
 *     and the restore time grow with photos rather than with records;
 *   - they sit in the same shared buffers as the rows queries actually need.
 *
 * So the bytes become pluggable, and the DEFAULT DOES NOT CHANGE. With nothing
 * configured, files continue to be stored in the database exactly as before, and
 * a council on a single machine notices nothing. Set ATTACHMENT_STORAGE and new
 * uploads go elsewhere; existing rows keep working, because every row records
 * which store its bytes are in and reads follow that rather than an assumption.
 *
 * That last property is what makes this safe to adopt: there is no migration of
 * existing files, no flag day, and no moment where a file is unreachable.
 *
 * Drivers:
 *   database      (default) — bytea, exactly as today.
 *   filesystem    — a directory. MUST be shared storage (NFS, a mounted volume)
 *                   if more than one API instance runs, or an instance will not
 *                   find what another wrote.
 *   object_store  — any S3-compatible service: AWS S3, MinIO on the council's
 *                   own hardware, R2, Wasabi. No cloud lock-in and, deliberately,
 *                   no new npm dependency (see object-store.ts).
 */
@Injectable()
export class AttachmentStorageService {
  private readonly log = new Logger('AttachmentStorage');
  private readonly store: ObjectStore | null;

  /** The driver new uploads are written with. Reads always follow the row. */
  readonly kind: StorageKind;

  private readonly root: string;

  constructor(@Optional() private readonly scanner?: MalwareScanService) {
    const configured = (process.env.ATTACHMENT_STORAGE || 'database').toLowerCase();
    this.root = process.env.ATTACHMENT_DIR || '/var/lib/lgerp/attachments';

    if (configured === 'object_store' || configured === 's3') {
      const cfg = this.s3ConfigFromEnv();
      if (!cfg) {
        // Refusing to silently fall back is deliberate: an operator who set
        // ATTACHMENT_STORAGE=object_store and mistyped a variable would
        // otherwise get database storage and no indication of it, and would
        // discover months later that the thing they configured never ran.
        this.log.error('ATTACHMENT_STORAGE=object_store but the S3 settings are incomplete ' +
          '(need S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY). ' +
          'Falling back to database storage — fix the configuration and restart.');
        this.kind = 'database';
        this.store = null;
      } else {
        this.kind = 'object_store';
        this.store = new ObjectStore(cfg);
        this.log.log(`Attachments will be stored in object storage (bucket ${cfg.bucket}).`);
      }
    } else if (configured === 'filesystem') {
      this.kind = 'filesystem';
      this.store = null;
      this.log.log(`Attachments will be stored on disk under ${this.root}. ` +
        'If you run more than one API instance this MUST be shared storage.');
    } else {
      this.kind = 'database';
      this.store = null;
    }

    /*
     * Say it at boot, every boot, when encryption is on.
     *
     * This is the only line in the product that tells an operator the deal they
     * have accepted, and it is worth the log noise: from here on, the keyring
     * file is not merely convenient — it is the difference between a council
     * having their photographs and not having them. A council that reads this
     * once and copies the file has bought real protection for a stolen backup.
     * A council that never reads it has quietly made their attachments depend on
     * a single file nobody knows about.
     */
    if (blobEncryptionOn()) {
      const st = vault.status();
      if (!st.activeKeyId) {
        this.log.error(
          'ATTACHMENT_ENCRYPTION is ON but no encryption key could be loaded ' +
          `(${st.error ?? 'unknown reason'}). Uploads of files will FAIL rather than be stored unencrypted. ` +
          'Fix the keyring before anyone tries to attach a photo — see RUNBOOK section 7.1.');
      } else {
        this.log.warn(
          `Attachment encryption is ON (key ${st.activeKeyId}, from ${st.source}${st.path ? ' at ' + st.path : ''}). ` +
          'THAT FILE IS NOT IN YOUR DATABASE BACKUP, and it is now the only thing that can open your attachments. ' +
          'Copy it somewhere separate from the backups. If it is lost, every encrypted photograph, certificate and ' +
          'document is unrecoverable — nobody can reverse it. RUNBOOK section 7.1.');
      }
    }
  }

  private s3ConfigFromEnv(): S3Config | null {
    const endpoint = process.env.S3_ENDPOINT;
    const region = process.env.S3_REGION;
    const bucket = process.env.S3_BUCKET;
    const accessKeyId = process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
    if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) return null;
    return {
      endpoint, region, bucket, accessKeyId, secretAccessKey,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      timeoutMs: Number(process.env.S3_TIMEOUT_MS ?? 30_000),
    };
  }

  /**
   * A key for a new object. Council-scoped first, so one council's files can be
   * listed, lifecycle-managed or deleted without touching another's — and so a
   * bug in key construction cannot cross tenants. The two-character shard keeps
   * any single directory small on the filesystem driver.
   */
  private newKey(council: string, kind: string): string {
    const id = randomUUID();
    return `${council.toLowerCase()}/${kind}/${id.slice(0, 2)}/${id}`;
  }

  /** Resolve a filesystem key safely — a key must never escape the root. */
  private pathFor(key: string): string {
    const full = resolve(join(this.root, key));
    const rootResolved = resolve(this.root);
    if (full !== rootResolved && !full.startsWith(rootResolved + sep)) {
      throw new Error('Refusing to read or write outside the attachment directory');
    }
    return full;
  }

  /**
   * Store bytes. Returns what the caller must persist alongside the record: which
   * store holds the file, its key there, and the buffer to write into the column
   * (null unless the driver is `database`).
   *
   * If an external store fails, this falls back to the database rather than
   * losing the upload. A resident who has photographed a pothole should not be
   * told to try again because a bucket was briefly unreachable — and because the
   * row records where its bytes actually went, a file that lands in the database
   * during an outage is read correctly forever afterwards.
   */
  async put(ref: BlobRef, kind: string, buf: Buffer, contentType: string): Promise<{ storage: StorageKind; key: string | null; inline: Buffer | null; sealedKeyId: string | null; fellBack?: boolean; fellBackReason?: string }> {
    // Sealed ONCE, here, before the driver is chosen — so the same ciphertext is
    // what lands in the `bytea`, on the disk, or in the bucket, and no driver can
    // be the one that forgot. The external drivers are where this matters most:
    // a file on an NFS share or in somebody's S3 bucket is outside the database's
    // permissions entirely, readable by anyone who can list the directory or who
    // holds the bucket credentials. See blob-crypto.ts for the threat model and
    // for why the setting is off until a council turns it on.
    //
    // The AAD binds the ciphertext to the row it belongs to, so a file cannot be
    // moved between records — including on the object store, where the key is
    // just a string somebody with bucket access can rename.
    /* Build 34 (item 24): scanned for malware before it is kept. An infected
       file, or one that cannot be checked while scanning is on, never gets here. */
    if (this.scanner) await this.scanner.check(ref.council, buf, { source: ref.table });
    const sealed = sealBlob(buf, ref) as Buffer;
    // Which key sealed it — null when encryption is off. For database storage
    // this is derivable from the bytes; for an external store it is not, because
    // the bytes are not in the database, so the row has to remember. That column
    // is what lets the conversion sweep make progress over files in a bucket
    // instead of re-downloading the same first two hundred for ever.
    const sealedKeyId = sealedBlobKeyId(sealed);
    if (this.kind === 'database') return { storage: 'database', key: null, inline: sealed, sealedKeyId };
    const key = this.newKey(ref.council, kind);
    try {
      if (this.kind === 'object_store' && this.store) {
        // Content type is metadata for the store, not a promise about the bytes:
        // when encryption is on, what is in the bucket is ciphertext. Declaring
        // it as such stops a browser or a lifecycle rule treating it as an image.
        await this.store.put(key, sealed, sealed === buf ? (contentType || 'application/octet-stream') : 'application/octet-stream');
      } else {
        const p = this.pathFor(key);
        await mkdir(dirname(p), { recursive: true });
        await writeFile(p, sealed);
      }
      return { storage: this.kind, key, inline: null, sealedKeyId };
    } catch (e: any) {
      /* THE FALLBACK IS RIGHT. BEING SILENT ABOUT IT WAS NOT.
         Keeping the bytes rather than losing the upload is the correct call, and
         the watchdog does notice the store is unreachable. But the officer who
         uploaded was told nothing, the response was indistinguishable from an
         ordinary success, and the consistency checker has no category for "this
         row's bytes are in the database although the store is a share" - so
         afterwards nothing on any screen could list what had fallen back. During
         an outage an unknown number of council documents land somewhere the
         backup strategy, the storage policy and the EDRMS export all assume they
         are not.
         `fellBack` travels with the result so the caller can say so. */
      this.log.error(`Could not write attachment to ${this.kind} storage (${e.message}); storing it in the database instead.`);
      return { storage: 'database', key: null, inline: sealed, sealedKeyId, fellBack: true, fellBackReason: String(e?.message || e) };
    }
  }

  /**
   * Re-seal one file that lives OUTSIDE the database, in place.
   *
   * Used only by the conversion sweep (attachment-crypto.service.ts). It reads
   * the object as it actually is, opens it (which is a no-op for an object
   * written before encryption was switched on), seals it under the active key
   * and writes it back to the SAME key.
   *
   * Writing back to the same key rather than a new one is deliberate: the row
   * keeps pointing at the object it always pointed at, so an interrupted sweep
   * cannot leave a row referring to an object that was never written. The window
   * in which a PUT is in flight is the one moment this is not atomic, and it is
   * the same window any overwrite of an object has; a store with versioning
   * enabled closes even that.
   *
   * Returns true when it actually changed something.
   */
  async resealExternal(ref: BlobRef, storage: StorageKind | string, key: string | null): Promise<boolean> {
    if (!key || storage === 'database') return false;
    const raw = storage === 'object_store'
      ? await (this.store ?? (() => { throw new Error('This file is in object storage, but object storage is not configured on this instance'); })()).get(key)
      : await readFile(this.pathFor(key));
    const active = vault.activeKeyId();
    if (sealedBlobKeyId(raw) === active) return false;
    const plain = openBlob(raw, ref) as Buffer;
    const sealed = sealBlob(plain, ref) as Buffer;
    if (sealed === raw) return false;
    if (storage === 'object_store' && this.store) await this.store.put(key, sealed, 'application/octet-stream');
    else await writeFile(this.pathFor(key), sealed);
    return true;
  }

  /**
   * Read bytes back. `storage` and `key` come from the row, never from
   * configuration — so files written before a storage change are still found
   * after it.
   */
  async get(ref: BlobRef, storage: StorageKind | string | null, key: string | null, inline: Buffer | null): Promise<Buffer> {
    const where = (storage || 'database') as StorageKind;
    // Opened by looking at the BYTES, never at the current setting — so a file
    // sealed last year still opens after somebody sets ATTACHMENT_ENCRYPTION=off,
    // and a file stored before encryption was ever switched on is returned
    // untouched. Same principle as `storage` itself: follow the row, not the
    // configuration.
    if (where === 'database') {
      if (!inline) throw new Error('The attachment has no stored content');
      return openBlob(inline, ref) as Buffer;
    }
    if (!key) throw new Error('The attachment is marked as external but has no storage key');
    if (where === 'object_store') {
      if (!this.store) throw new Error('This file is in object storage, but object storage is not configured on this instance');
      return openBlob(await this.store.get(key), ref) as Buffer;
    }
    return openBlob(await readFile(this.pathFor(key)), ref) as Buffer;
  }

  /* =========================================================================
   * READING A FILE OUT TO A DOWNLOAD, WITHOUT HOLDING ALL OF IT.
   *
   * `get` above is the right shape for everything that has to WORK on the bytes
   * — hash them, re-seal them, verify them — and the wrong shape for the one
   * thing this product does with them most often, which is hand them to a
   * browser. Every download read the whole file into a Buffer and then called
   * `res.send`, so a hundred officers each opening a 40 MB scanned development
   * application was four gigabytes of Node heap, and the way that ends is an
   * out-of-memory kill of the API for everybody, not a slow download for the
   * hundred.
   *
   * So a file that CAN be streamed is streamed, and a file that cannot is
   * BOUNDED rather than allowed to take the process down with it. Which of the
   * two applies is decided by the bytes, exactly as `get` decides whether to
   * decrypt — never by configuration.
   *
   * ---- WHY AN ENCRYPTED FILE IS NOT STREAMED ------------------------------
   *
   * The envelope (secret-vault.ts) is AES-256-GCM, and its authentication tag
   * sits in the header, so `createDecipheriv` COULD be given the tag up front
   * and the ciphertext fed through it as it arrives. That would compile, and it
   * would be wrong: GCM is not authenticated until `final()`, so a streamed
   * decryption emits plaintext that has not yet been verified and only discovers
   * on the last block that the file was the wrong one, was altered, or was
   * copied here from another record. By then most of it has already been written
   * to the officer's disk.
   *
   * `openBinary` says it in its own comment: never partial, never best-effort,
   * because half a decrypted photograph is corruption a council finds months
   * later. Streaming it would defeat exactly the property the encryption is for.
   * So a sealed file is read whole, verified whole, and served whole — and is
   * refused above `maxBuffer` with a message that says so, because an honest
   * limit is better than an out-of-memory kill. What it would take to lift that
   * limit is a chunked envelope: seal in (say) 1 MB frames, each with its own
   * tag and its frame number in the AAD, so a reader can verify and release one
   * frame at a time and a reordered or truncated file still fails. That is a
   * format change, it needs a version bump and a re-seal sweep, and it is not
   * something to do inside a download path.
   * =======================================================================*/

  /** The largest file this instance will read into memory to serve it. */
  static bufferCeiling(): number {
    return Number(process.env.ATTACHMENT_BUFFER_MAX_BYTES ?? 64 * 1024 * 1024);
  }

  /**
   * Open a stored file for delivery, WHEREVER THE ROW SAYS IT IS.
   *
   * Six download paths ask the same question — service request attachments (and
   * the four resident portal photo routes behind them), waste attachments,
   * knowledge base attachments, HR documents and the generic record attachment —
   * and the answer has two halves that each have to be got right once:
   *
   *   external  →  `openExternal`, which streams plain bytes and buffers a sealed
   *                envelope, bounded either way.
   *   database  →  bounded HERE, from the recorded byte size, BEFORE anything is
   *                fetched. node-postgres has no way to read part of a `bytea`:
   *                the value arrives as one Buffer or not at all, so there is no
   *                chunking to invent that would not be a lie about what the
   *                driver is doing. Refusing is the honest answer, and the message
   *                names the two ways out — moving to PostgreSQL large objects
   *                (lo_read on an open descriptor) or to the filesystem /
   *                object_store drivers would both make this streamable, and
   *                ATTACHMENT_STORAGE is the supported one of those two.
   *
   * The refusal is decided from `byteSize`, which is the plaintext length the row
   * recorded at upload, and `fetchInline` is called only once that check has
   * passed — so an oversized file is refused without the bytes ever entering the
   * heap, which is the entire point. (A sealed column is 45 bytes longer than
   * `byteSize` says; against a 64 MB ceiling that does not matter.)
   *
   * `byteSize` of 0 is the row that never recorded one, not an empty file: it
   * passes the bound and the fetch decides, exactly as it did before there was a
   * bound at all. A row with no blob at all is refused by `get` below with "the
   * attachment has no stored content", as it always was.
   *
   * ONE CEILING, not one per path. Every one of these six serves the same kind of
   * file to the same officer over the same socket, and a second knob would mean an
   * operator who raised the limit for scanned DAs discovering months later that
   * resident photographs were still refused at 64 MB. ATTACHMENT_BUFFER_MAX_BYTES
   * is the only one.
   */
  async openStored(
    ref: BlobRef, storage: StorageKind | string | null, key: string | null,
    byteSize: number, fetchInline: () => Promise<Buffer | null>,
    maxBuffer = AttachmentStorageService.bufferCeiling(),
  ): Promise<BlobDelivery> {
    const where = (storage || 'database') as StorageKind;
    if (where !== 'database') return this.openExternal(ref, where, key, maxBuffer);
    const size = Number(byteSize || 0);
    if (size > maxBuffer) {
      throw new PayloadTooLargeException(
        `This file is ${Math.round(size / 1048576)} MB and it is stored inside the database, where it can only be `
        + `read in one piece — this server will not hold more than ${Math.round(maxBuffer / 1048576)} MB of one file in `
        + 'memory. Move the attachment store to a share or a bucket (ATTACHMENT_STORAGE, see RUNBOOK), or raise '
        + 'ATTACHMENT_BUFFER_MAX_BYTES if the machine has the memory to spare.');
    }
    const data = await this.get(ref, 'database', null, await fetchInline());
    return { kind: 'buffer', data, size: data.length };
  }

  /**
   * Open a file that lives OUTSIDE the database for delivery.
   *
   * Returns a stream when the stored bytes are plain, and a decrypted buffer
   * when they are sealed. Raises PayloadTooLargeException rather than buffering
   * past `maxBuffer`.
   */
  async openExternal(
    ref: BlobRef, storage: StorageKind | string, key: string | null,
    maxBuffer = AttachmentStorageService.bufferCeiling(),
  ): Promise<BlobDelivery> {
    if (!key) throw new Error('The attachment is marked as external but has no storage key');
    const where = storage as StorageKind;

    let src: Readable;
    let size: number | null;
    if (where === 'object_store') {
      if (!this.store) throw new Error('This file is in object storage, but object storage is not configured on this instance');
      const got = await this.store.getStream(key);
      src = got.stream; size = got.size;
    } else {
      const p = this.pathFor(key);
      size = (await stat(p)).size;
      src = createReadStream(p);
    }

    /* Look at the first 45 bytes and push them back. `Readable.unshift` is the
     * standard-library way to peek without a second request or a second open:
     * the bytes go back on the internal buffer and the consumer sees the file
     * from byte zero. 45 is the whole envelope header, which is what
     * `isSealedBlob` needs to give a definite answer. */
    let head: Buffer;
    try {
      head = await AttachmentStorageService.readAtLeast(src, SecretVault.BIN_HEADER_BYTES);
    } catch (e) {
      src.destroy();
      throw e;
    }

    /* ============ A FILE SHORTER THAN THE ENVELOPE HEADER IS ALREADY READ =====
     *
     * The peek above asks for 45 bytes and settles for fewer AT END OF FILE. So
     * for any file smaller than 45 bytes, `readAtLeast` has consumed the WHOLE
     * file and the stream has already emitted 'end'. `unshift` must not be called
     * after 'end' — Node either ignores it or raises
     * ERR_STREAM_UNSHIFT_AFTER_END_EVENT — so the bytes went back nowhere, the
     * pipe delivered nothing, and the declared Content-Length said 27 bytes were
     * coming. The client then waited for a body that never arrived and reported
     * the transfer as terminated: a download that failed, on a file the server
     * was holding in its hand.
     *
     * The release gate caught it on a 27-byte text file. A council would have
     * caught it on a one-line CSV, a tiny signature image, or an empty
     * placeholder document, which is the kind of file nobody thinks to test and
     * somebody uploads on the first morning.
     *
     * There is nothing to stream here: the file is already in memory, complete.
     * So it is delivered as the buffer it already is, and `readableEnded` is the
     * standard-library way to know that rather than a length comparison, which
     * would be a second copy of the peek's own stopping rule. A file this short
     * also cannot be sealed, because the envelope header alone is longer than it
     * is, so this branch sits above the sealed test deliberately.
     * ======================================================================= */
    if (src.readableEnded) {
      return { kind: 'buffer', data: head, size: head.length };
    }

    if (!isSealedBlob(head)) {
      if (head.length) src.unshift(head);
      return { kind: 'stream', stream: src, size };
    }

    // Sealed. Bound it, then read and verify the whole envelope.
    if (size != null && size > maxBuffer) {
      src.destroy();
      throw new PayloadTooLargeException(
        `This file is ${Math.round(size / 1048576)} MB and it is encrypted at rest, so it has to be decrypted and `
        + 'verified in full before any of it can be sent — this server will not hold more than '
        + `${Math.round(maxBuffer / 1048576)} MB of one file in memory. Raise ATTACHMENT_BUFFER_MAX_BYTES if the `
        + 'machine has the memory to spare, or store files of this size unencrypted on the share.');
    }
    if (head.length) src.unshift(head);
    const whole = await AttachmentStorageService.drain(src, maxBuffer);
    return { kind: 'buffer', data: openBlob(whole, ref) as Buffer, size: whole.length };
  }

  /** Read at least `n` bytes (fewer only at end of file), without consuming more. */
  private static readAtLeast(s: Readable, n: number): Promise<Buffer> {
    return new Promise<Buffer>((res, rej) => {
      const parts: Buffer[] = [];
      let got = 0;
      const done = (err?: Error) => {
        s.off('readable', onReadable); s.off('end', onEnd); s.off('error', onError);
        if (err) rej(err); else res(Buffer.concat(parts));
      };
      const onReadable = () => {
        let chunk: Buffer | null;
        while (got < n && (chunk = s.read()) !== null) { parts.push(chunk); got += chunk.length; }
        if (got >= n) done();
      };
      const onEnd = () => done();
      const onError = (e: Error) => done(e);
      s.on('readable', onReadable); s.on('end', onEnd); s.on('error', onError);
    });
  }

  /** Read a stream into one Buffer, refusing past `max` instead of growing. */
  private static drain(s: Readable, max: number): Promise<Buffer> {
    return new Promise<Buffer>((res, rej) => {
      const parts: Buffer[] = [];
      let total = 0;
      s.on('data', (c: Buffer) => {
        total += c.length;
        if (total > max) {
          s.destroy();
          rej(new PayloadTooLargeException(
            `This file is larger than the ${Math.round(max / 1048576)} MB this server will hold in memory to decrypt `
            + 'it. Raise ATTACHMENT_BUFFER_MAX_BYTES if the machine has the memory to spare.'));
          return;
        }
        parts.push(c);
      });
      s.on('end', () => res(Buffer.concat(parts)));
      s.on('error', rej);
    });
  }

  /* =========================================================================
   * The operations that only exist because bytes can leave the database.
   *
   * Everything above this line serves a request. Everything below serves an
   * OPERATOR: moving a council's file history between stores, proving that what
   * the rows say and what the store holds still agree, and answering "is the
   * share up?" before a resident answers it for us.
   * =======================================================================*/

  /** Where new uploads go, in words an operator can put in a ticket. */
  describe(): { kind: StorageKind; location: string | null } {
    if (this.kind === 'filesystem') return { kind: this.kind, location: this.root };
    if (this.kind === 'object_store') return { kind: this.kind, location: `s3://${process.env.S3_BUCKET} at ${process.env.S3_ENDPOINT}` };
    return { kind: 'database', location: null };
  }

  /** True when an external driver is configured and usable. */
  get external(): boolean { return this.kind !== 'database'; }

  /**
   * Write bytes to the configured EXTERNAL store, VERBATIM.
   *
   * This is the relocation's write, and it deliberately does not seal anything.
   * The bytes handed to it came out of a `bytea` exactly as they were stored —
   * sealed under whichever key sealed them, or plaintext if the council has
   * never turned encryption on — and moving a file between stores must not
   * change its encryption state. That has one property worth stating plainly:
   *
   *   A COUNCIL CAN RELOCATE FILES IT CANNOT DECRYPT.
   *
   * Which is right. A file sealed under a key that is currently missing from the
   * keyring is still the council's file; refusing to move it would strand it in
   * the database for ever, and decrypting it in order to move it would mean the
   * move needed a key it has no business needing. Re-keying is the encryption
   * sweep's job and stays there.
   */
  async putRaw(council: string, kind: string, sealed: Buffer): Promise<{ storage: StorageKind; key: string }> {
    if (this.kind === 'database') throw new Error('No external attachment store is configured on this instance');
    const key = this.newKey(council, kind);
    if (this.kind === 'object_store' && this.store) await this.store.put(key, sealed, 'application/octet-stream');
    else {
      const p = this.pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, sealed);
    }
    return { storage: this.kind, key };
  }

  /**
   * Read an external object AS STORED — no decryption.
   *
   * The relocation's read, and the mirror of putRaw for the same reason: moving
   * bytes back into the database must preserve the envelope byte for byte, or a
   * council that relocates while a key is missing would silently destroy the
   * files it could not open.
   */
  async getRaw(storage: StorageKind | string, key: string): Promise<Buffer> {
    if (storage === 'object_store') {
      if (!this.store) throw new Error('This file is in object storage, but object storage is not configured on this instance');
      return this.store.get(key);
    }
    return readFile(this.pathFor(key));
  }

  /**
   * Is the object there, and how big is it?
   *
   * `null` means ABSENT, which is a finding rather than an error. Anything that
   * means "I could not ask" — the share unmounted, a timeout, a 403 — THROWS,
   * because reporting an unreachable store as a hundred thousand missing files
   * would be the single most alarming and least useful thing this code could do.
   */
  async stat(storage: StorageKind | string, key: string): Promise<{ size: number } | null> {
    if (storage === 'object_store') {
      if (!this.store) throw new Error('This file is in object storage, but object storage is not configured on this instance');
      return this.store.head(key);
    }
    try {
      const s = await stat(this.pathFor(key));
      return { size: s.size };
    } catch (e: any) {
      // ENOENT is "not there". ENOTDIR is the same answer for a path whose
      // parent directory is gone. Everything else — EACCES, EIO, a stale NFS
      // handle — is the store failing to answer, and must not be read as a
      // missing file.
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
      throw e;
    }
  }

  /**
   * Every key this council has in the CONFIGURED store, for orphan detection.
   *
   * Scoped by the council prefix that `newKey` builds, so one council's check can
   * never report another council's files as orphans. Bounded: `limit` caps the
   * number of keys returned and the caller is told when it stopped early, because
   * "I listed the first ten thousand" and "there are ten thousand" are different
   * statements and only one of them is true.
   */
  async listKeys(council: string, limit = 5000): Promise<{ keys: Array<{ key: string; size: number }>; complete: boolean }> {
    const prefix = `${council.toLowerCase()}/`;
    const keys: Array<{ key: string; size: number }> = [];
    if (this.kind === 'object_store') {
      if (!this.store) throw new Error('Object storage is not configured on this instance');
      let token: string | null = null;
      do {
        const page: { keys: Array<{ key: string; size: number }>; next: string | null } =
          await this.store.list(prefix, { token: token ?? undefined });
        for (const k of page.keys) {
          if (keys.length >= limit) return { keys, complete: false };
          keys.push(k);
        }
        token = page.next;
      } while (token);
      return { keys, complete: true };
    }
    if (this.kind === 'filesystem') {
      const base = this.pathFor(prefix.replace(/\/$/, ''));
      const walk = async (dir: string, rel: string): Promise<boolean> => {
        let entries;
        try { entries = await readdir(dir, { withFileTypes: true }); }
        catch (e: any) { if (e?.code === 'ENOENT') return true; throw e; }
        for (const e of entries) {
          const full = join(dir, e.name);
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) { if (!await walk(full, r)) return false; continue; }
          if (!e.isFile()) continue;
          // The probe file this service writes to test reachability is ours, not
          // a council's — listing it as an orphan every time would train an
          // operator to ignore the orphan count.
          if (e.name === PROBE_NAME) continue;
          if (keys.length >= limit) return false;
          const s = await stat(full).catch(() => null);
          keys.push({ key: `${prefix}${r}`, size: s?.size ?? -1 });
        }
        return true;
      };
      const complete = await walk(base, '');
      return { keys, complete };
    }
    // Nothing to enumerate: with database storage there are no files, so an
    // empty and COMPLETE listing is the true answer.
    return { keys: [], complete: true };
  }

  /**
   * Can we actually reach the store right now?
   *
   * A share that goes offline currently shows up as a resident clicking their own
   * photograph and getting whatever error the filesystem produced. This is the
   * check that lets /ready and the watchdog say it first, and it is a REAL write
   * and read rather than a directory stat: an NFS mount that has gone read-only,
   * a bucket whose credentials were rotated, and a disk with no space left all
   * pass a stat and fail an upload.
   *
   * Cached, because /ready is hit by a load balancer several times a second and
   * a probe per hit would be a self-inflicted load test on the council's share.
   */
  private probeCache: { at: number; result: StoreProbe } | null = null;

  async probe(maxAgeMs = Number(process.env.ATTACHMENT_PROBE_CACHE_MS ?? 30_000)): Promise<StoreProbe> {
    const now = Date.now();
    if (this.probeCache && now - this.probeCache.at < maxAgeMs) return this.probeCache.result;
    const { kind, location } = this.describe();
    let result: StoreProbe;
    if (kind === 'database') {
      result = { ok: true, kind, location: null, detail: 'Attachments are stored in the database. There is no external store to reach.' };
    } else {
      const key = `${PROBE_PREFIX}${PROBE_NAME}`;
      const body = Buffer.from(`lgerp-probe ${new Date(now).toISOString()}`);
      try {
        if (kind === 'object_store' && this.store) {
          await this.store.put(key, body, 'text/plain');
          const back = await this.store.get(key);
          if (Buffer.compare(back, body) !== 0) throw new Error('the object read back did not match what was written');
        } else {
          const p = this.pathFor(key);
          await mkdir(dirname(p), { recursive: true });
          await writeFile(p, body);
          const back = await readFile(p);
          if (Buffer.compare(back, body) !== 0) throw new Error('the file read back did not match what was written');
        }
        result = { ok: true, kind, location, detail: `The attachment store (${location}) accepted a write and returned it.` };
      } catch (e: any) {
        result = {
          ok: false, kind, location,
          detail: `The attachment store (${location}) could not be written to or read back: ${String(e?.message || e).slice(0, 300)}`,
        };
      }
    }
    this.probeCache = { at: now, result };
    return result;
  }

  /** Remove the probe object. Called at shutdown of a check, not on every probe:
   *  rewriting the same key is cheaper than a write/delete pair and leaves the
   *  store tidy enough — one object per council prefix. */
  async clearProbe(): Promise<void> {
    if (this.kind === 'database') return;
    const key = `${PROBE_PREFIX}${PROBE_NAME}`;
    try {
      if (this.kind === 'object_store' && this.store) await this.store.delete(key);
      else await rm(this.pathFor(key), { force: true });
    } catch { /* the probe object is disposable by definition */ }
  }

  /**
   * Remove bytes. Best-effort by design: the record has already gone, and an
   * orphaned object costs storage, whereas a failed delete that propagated would
   * leave a record the user could not remove.
   */
  async remove(storage: StorageKind | string | null, key: string | null): Promise<void> {
    const where = (storage || 'database') as StorageKind;
    if (where === 'database' || !key) return;
    try {
      if (where === 'object_store' && this.store) await this.store.delete(key);
      else if (where === 'filesystem') await unlink(this.pathFor(key));
    } catch (e: any) {
      this.log.warn(`Could not delete stored attachment ${key}: ${e.message}`);
    }
  }
}
