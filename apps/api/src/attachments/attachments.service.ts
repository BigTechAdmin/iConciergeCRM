import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { M365Service } from '../m365/m365.service';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { fileRegisterOf } from '../records/file-parts';
import { FileRegistryService } from '../records/file-registry.service';
import { createHash, randomUUID } from 'node:crypto';
import { ordinaryAttachmentType } from '../common/upload-types';

/**
 * Generic document / file attachments, stored in the tenant database against any
 * record via (entity_code, record_id) — e.g. a hardship application, a permit, a
 * service request. Files are uploaded as base64 JSON and streamed back on
 * download. `docType` (stored in field_code) optionally classifies the file
 * (e.g. a hardship "Centrelink income statement").
 */
@Injectable()
export class AttachmentsService {
  private static readonly MAX = 15 * 1024 * 1024; // 15 MB per file
  constructor(private readonly m365: M365Service, private readonly tenant: TenantService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService,
              /** The containment registry must be in the database BEFORE the
               *  first document is attached to a part of a file: everything that
               *  resolves a document to its file — the file view, the Records
               *  panel and the sentencing pass — reads `records.file_parent`, and
               *  a document that lands before the registry does would be
               *  sentenced as though it belonged to a register named after the
               *  part. Ensuring it here makes that ordering impossible rather
               *  than unlikely. */
              private readonly fileRegistry: FileRegistryService) {}

  /* This one was already right. It now shares the rule rather than keeping its
     own copy of it, so "the attachment service refuses SVG" is a statement about
     one function instead of a thing that happened to be true here and false two
     directories away. */
  private allowed(ct: string): boolean {
    return ordinaryAttachmentType(ct);
  }

  private static readonly UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  private assertId(id: string, label = 'id'): void {
    if (!id || !AttachmentsService.UUID.test(id)) throw new BadRequestException(`Invalid ${label}`);
  }

  /**
   * WHICH RECORD an attachment belongs to — used to authorise access.
   *
   * It returns the record_id as well as the entity_code, and that is not padding:
   * authorising a delete against the entity code alone was only ever half the
   * question, because some entity types carry a RECORD-LEVEL rule as well as a
   * module permission (a report to council is the one that has one today — see
   * attachments.controller.ts). A route that knows the type but not the record
   * cannot ask that rule at all.
   */
  async ownerOf(council: string, id: string): Promise<{ entityCode: string; recordId: string } | null> {
    this.assertId(id);
    const r = (await this.tenant.query<any>(council,
      `SELECT entity_code AS "entityCode", record_id::text AS "recordId" FROM property.attachment WHERE id=$1`, [id]))[0];
    return r ? { entityCode: r.entityCode, recordId: r.recordId } : null;
  }

  list(council: string, entityCode: string, recordId: string) {
    if (!entityCode || !recordId) throw new BadRequestException('entityCode and recordId are required');
    this.assertId(recordId, 'recordId');
    return this.tenant.query(council,
      `SELECT a.id, a.file_name AS "fileName", a.mime_type AS "contentType", a.byte_size AS "byteSize",
              a.field_code AS "docType", a.created_at AS "createdAt", u.display_name AS "uploadedBy",
              (a.mime_type LIKE 'image/%') AS "isImage"
         FROM property.attachment a
         LEFT JOIN platform.app_user u ON u.id=a.uploaded_by
        WHERE a.entity_code=$1 AND a.record_id=$2 ORDER BY a.created_at`, [entityCode, recordId]);
  }

  async upload(council: string, user: string | null, dto: any) {
    if (!dto?.entityCode || !dto?.recordId) throw new BadRequestException('entityCode and recordId are required');
    this.assertId(dto.recordId, 'recordId');
    const b64 = String(dto.dataBase64 || dto.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) throw new BadRequestException('The file had no data');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw new BadRequestException('The file was empty');
    if (buf.length > AttachmentsService.MAX) throw new BadRequestException('That file is larger than the 15 MB limit');
    const ct = dto.contentType || 'application/octet-stream';
    if (!this.allowed(ct)) throw new BadRequestException(`Files of type ${ct} are not accepted`);
    // Before anything is written: the containment registry has to be in this
    // council's database, or a document attached to a part of a file would be
    // described and sentenced as though the part were a register of its own.
    await this.fileRegistry.ensure(council);
    // property.attachment has carried `storage` and `storage_path` columns, and a
    // CHECK constraint tying them together, since the schema was first written —
    // but nothing ever wrote anything except 'database', so the branch was dead.
    // It is now live, driven by AttachmentStorageService, with 'database' still
    // the default.
    //
    // The id is minted here rather than by the database because it forms part of
    // the AAD that binds this file's ciphertext to this row when attachment
    // encryption is on (see storage/blob-crypto.ts). This table holds hardship
    // applications, income statements and medical certificates, so binding a
    // file to the record it belongs to is worth the two extra lines.
    const id = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.attachment', column: 'content', rowKey: id }, 'doc', buf, ct);
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.attachment (id, entity_code, record_id, field_code, file_name, mime_type, byte_size, checksum_sha256, storage, storage_path, content, uploaded_by, storage_sealed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [id, dto.entityCode, dto.recordId, dto.docType || null, String(dto.fileName || dto.filename || 'file').slice(0, 200), ct, buf.length,
         // THE CHECKSUM OF THE PLAINTEXT, taken before anything is stored.
         //
         // Only the cutover loader used to compute one, so every document an
         // OFFICER uploaded had none — and the disposal register (0215) records
         // the checksum of what it destroyed precisely so a council can answer
         // "was THIS the document?" years later. Without it the register can say
         // what was destroyed and how big it was, but cannot identify it, which
         // is most of the point of keeping the register at all.
         //
         // Plaintext, not ciphertext: the envelope carries a random nonce, so
         // the same file sealed twice hashes differently and the value would
         // prove nothing. This is also what makes the EDRMS export's
         // verify-after-write meaningful for interactively uploaded files.
         createHash('sha256').update(buf).digest('hex'),
         placed.storage, placed.key, placed.inline, user, placed.sealedKeyId]);
      // Describe it as a RECORD, while the two facts that classify it are still
      // in front of us: the register (`entity_code` — a hardship application and
      // a DA file have different retention answers) and the officer's own filing
      // category (`docType`, stored as `field_code`). Nobody is shown a
      // thesaurus; the classification falls out of those two.
      //
      // The open client is passed so a metadata failure rolls back to its own
      // savepoint. Rejecting a resident's hardship document because a title
      // could not be composed would be a far worse outcome than a thin one.
      //
      // THE REGISTER IS THE FILE'S, NOT THE ROW'S. `entity_code` says what the
      // document is attached UNDER, and since documents can be raised on parts of
      // a file that can be 'da_referral'. Describing it under a register of that
      // name would put every referral response, submission and inspection report
      // in the council into a register no mapping screen has ever offered and no
      // `class_for_register` can answer — described, counted, exported, and
      // sentenced by nobody. `fileRegisterOf` is the same walk the database makes
      // in `records.file_of`, done without a round trip because naming the
      // register needs no rows: the registry's parent chain is static.
      await this.records.capture(council, {
        blobTable: 'property.attachment', blobColumn: 'content', rowId: id,
        registerCode: fileRegisterOf(dto.entityCode), documentType: dto.docType || null,
        registeredBy: user, metadataSource: 'captured', client: c,
      });
      return { id: r.rows[0].id };
    }).then(async (out) => {
      /* WP17.15: filed in SharePoint too, where the council has asked for this
         register. After the commit and never able to fail the upload. */
      await this.m365.copyAttachment(council, user, id, buf, String(dto.fileName || dto.filename || 'file'), ct, dto.entityCode, dto.recordId);
      return out;
    });
  }

  /** Try again every attachment SharePoint did not take (WP17.15). */
  async retrySharePoint(council: string, user: string | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, record_id AS "recordId" FROM property.attachment WHERE sharepoint_error IS NOT NULL AND sharepoint_item_id IS NULL ORDER BY created_at LIMIT 50`);
    let filed = 0;
    for (const r of rows) {
      const g = await this.get(council, r.id);
      await this.m365.copyAttachment(council, user, r.id, g.data, g.fileName, g.contentType, g.entityCode, r.recordId);
      const [done] = await this.tenant.query<any>(council, `SELECT sharepoint_item_id FROM property.attachment WHERE id=$1`, [r.id]);
      if (done?.sharepoint_item_id) filed++;
    }
    return { tried: rows.length, filed };
  }

  async get(council: string, id: string) {
    this.assertId(id);
    const a = (await this.tenant.query<any>(council,
      `SELECT file_name AS "fileName", mime_type AS "contentType", entity_code AS "entityCode", content, storage, storage_path AS "storagePath"
         FROM property.attachment WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Attachment not found');
    const data = await this.storage.get(
      { council, table: 'property.attachment', column: 'content', rowKey: id }, a.storage, a.storagePath, a.content);
    return { fileName: a.fileName as string, contentType: a.contentType as string, entityCode: a.entityCode as string, data };
  }

  /**
   * Open an attachment FOR DOWNLOAD.
   *
   * Two things separate this from `get` above, and both of them are about not
   * having the whole file in the heap:
   *
   *   1. The row is read WITHOUT its `content` column. Every download used to
   *      select the bytea alongside the file name, which meant the bytes were in
   *      memory before anybody had decided the requester was allowed to see
   *      them, and stayed there for as long as the response took. The metadata
   *      comes back first, the controller authorises against `entityCode`, and
   *      only then does `body()` fetch anything.
   *   2. `body()` returns a STREAM where it can. A file on the share or in the
   *      bucket is piped straight to the response; a file in the database, or
   *      one encrypted at rest, is read whole but BOUNDED — see
   *      AttachmentStorageService.openExternal for why an AES-GCM envelope
   *      cannot honestly be streamed, and what it would take to change that.
   *
   * The database case is bounded BEFORE the bytes are fetched, using the
   * recorded `byte_size`, so an oversized file is refused without ever being
   * loaded. (`byte_size` is the plaintext length written at upload; a sealed
   * column is 45 bytes longer, which does not matter at this scale.)
   */
  async open(council: string, id: string): Promise<{
    fileName: string; contentType: string; entityCode: string; recordId: string; byteSize: number;
    body: () => Promise<BlobDelivery>;
  }> {
    this.assertId(id);
    /* `record_id` comes back with the entity code for the reason given on
       ownerOf: the download authorises against the OWNING RECORD, not merely
       against its type, wherever the owning module has a record-level rule. It is
       a column on a row that is already being read, so it costs nothing. */
    const a = (await this.tenant.query<any>(council,
      `SELECT file_name AS "fileName", mime_type AS "contentType", entity_code AS "entityCode",
              record_id::text AS "recordId", byte_size AS "byteSize", storage, storage_path AS "storagePath"
         FROM property.attachment WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Attachment not found');
    const ref = { council, table: 'property.attachment', column: 'content', rowKey: id };
    const max = AttachmentStorageService.bufferCeiling();
    return {
      fileName: a.fileName as string,
      contentType: a.contentType as string,
      entityCode: a.entityCode as string,
      recordId: a.recordId as string,
      byteSize: Number(a.byteSize || 0),
      /* The bound that used to be written out here now lives in
         `AttachmentStorageService.openStored`, word for word, because the other
         five download paths need the identical one and an operator who raised
         ATTACHMENT_BUFFER_MAX_BYTES must not find that one path quotes a
         different ceiling than the next. The ORDER is unchanged, which is the
         part that matters: the size is judged from the row, and the
         `SELECT content` below runs only once it has passed. */
      body: (): Promise<BlobDelivery> => this.storage.openStored(
        ref, a.storage, a.storagePath, Number(a.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT content FROM property.attachment WHERE id=$1`, [id]))[0]?.content ?? null,
        max),
    };
  }

  async remove(council: string, user: string | null, id: string) {
    this.assertId(id);
    let copy: string | null = null;
    const out = await this.tenant.withUser(council, user, async (c) => {
      // Read where the bytes live before deleting the row that points at them.
      const a = (await c.query(`SELECT storage, storage_path, sharepoint_item_id FROM property.attachment WHERE id=$1`, [id])).rows[0];
      const n = (await c.query(`DELETE FROM property.attachment WHERE id=$1`, [id])).rowCount;
      if (!n) throw new NotFoundException('Attachment not found');
      await this.storage.remove(a?.storage, a?.storage_path);
      copy = a?.sharepoint_item_id || null;
      return { ok: true };
    });
    /* And its SharePoint copy, once the removal has committed (WP17.15). */
    await this.m365.removeAttachmentCopy(council, copy);
    return out;
  }
}
