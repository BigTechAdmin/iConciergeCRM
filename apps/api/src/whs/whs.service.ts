import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';

/**
 * WhsService — Work Health & Safety incident & hazard reporting. A worker (or a
 * supervisor on their behalf) logs an injury, near miss, hazard or property
 * event; the service auto-numbers it (WHS-####), decides notifiability, and
 * tracks corrective actions and attached evidence (photos, reports) in the
 * shared hr_document store under entity_code='whs_incident'.
 */
@Injectable()
export class WhsService {
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService) {}

  // ---- register -------------------------------------------------------------
  incidents(council: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.reference, i.kind, i.severity, i.status, i.location,
              i.occurred_at AS "occurredAt", i.notifiable, i.classification,
              NULLIF(trim(concat(inj.first_name,' ',inj.last_name)),'') AS "injuredName",
              NULLIF(trim(concat(rep.first_name,' ',rep.last_name)),'') AS "reporterName",
              (SELECT count(*)::int FROM property.whs_action a WHERE a.incident_id=i.id) AS "actionCount",
              (SELECT count(*)::int FROM property.whs_action a WHERE a.incident_id=i.id AND a.status='open') AS "openActionCount"
         FROM property.whs_incident i
         LEFT JOIN property.employee inj ON inj.id = i.injured_employee_id
         LEFT JOIN property.employee rep ON rep.id = i.reporter_employee_id
        ORDER BY i.created_at DESC`);
  }

  // ---- detail ---------------------------------------------------------------
  async incident(council: string, id: string) {
    const i = (await this.tenant.query<any>(council,
      `SELECT i.id, i.reference, i.kind, i.occurred_at AS "occurredAt", i.location, i.description,
              i.reporter_employee_id AS "reporterEmployeeId", i.injured_employee_id AS "injuredEmployeeId",
              i.body_part AS "bodyPart", i.treatment, i.severity, i.notifiable, i.classification, i.status,
              i.created_at AS "createdAt",
              NULLIF(trim(concat(inj.first_name,' ',inj.last_name)),'') AS "injuredName",
              NULLIF(trim(concat(rep.first_name,' ',rep.last_name)),'') AS "reporterName"
         FROM property.whs_incident i
         LEFT JOIN property.employee inj ON inj.id = i.injured_employee_id
         LEFT JOIN property.employee rep ON rep.id = i.reporter_employee_id
        WHERE i.id = $1`, [id]))[0];
    if (!i) throw new NotFoundException('Incident not found');
    i.actions = await this.tenant.query(council,
      `SELECT id, title, assigned_to AS "assignedTo", due_on AS "dueOn", status, created_at AS "createdAt"
         FROM property.whs_action WHERE incident_id=$1 ORDER BY created_at`, [id]);
    i.documents = await this.listDocuments(council, id);
    return i;
  }

  // ---- create ---------------------------------------------------------------
  private static readonly CLASSIFICATION: Record<string, string> = {
    injury: 'Personal injury',
    near_miss: 'Near miss',
    hazard: 'Hazard / unsafe condition',
    property: 'Property / plant damage',
  };
  async createIncident(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const kind = ['injury', 'near_miss', 'hazard', 'property'].includes(dto?.kind) ? dto.kind : 'injury';
      const severity = ['minor', 'medical', 'serious'].includes(dto?.severity) ? dto.severity : 'minor';
      if (!dto?.description) throw new BadRequestException('Please describe what happened.');
      const notifiable = severity === 'serious';
      const classification = WhsService.CLASSIFICATION[kind] || 'Personal injury';
      // WHS-#### from a sequence. count(*)+1 re-issued a used incident reference
      // after any incident was deleted, and one serious event reported by several
      // people at once produced duplicate references. An incident reference ends
      // up on regulator correspondence, so it must never be reused. Format is
      // unchanged.
      const ref = (await c.query(`SELECT meta.next_ref('seq_whs_incident','WHS-',4) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.whs_incident
           (reference, kind, occurred_at, location, description, reporter_employee_id, injured_employee_id,
            body_part, treatment, severity, notifiable, classification, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'reported',$13) RETURNING id`,
        [ref, kind, dto.occurredAt || null, dto.location || null, dto.description,
         dto.reporterEmployeeId || null, dto.injuredEmployeeId || null,
         dto.bodyPart || null, dto.treatment || null, severity, notifiable, classification, user]);
      return { id: r.rows[0].id, reference: ref, notifiable };
    });
  }

  // ---- corrective actions ---------------------------------------------------
  async addAction(council: string, user: string | null, incidentId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.title) throw new BadRequestException('An action title is required.');
      const exists = (await c.query(`SELECT id FROM property.whs_incident WHERE id=$1`, [incidentId])).rows[0];
      if (!exists) throw new NotFoundException('Incident not found');
      const r = await c.query(
        `INSERT INTO property.whs_action (incident_id, title, assigned_to, due_on, status)
         VALUES ($1,$2,$3,$4,'open') RETURNING id`,
        [incidentId, String(dto.title).slice(0, 300), dto.assignedTo || null, dto.dueOn || null]);
      return { id: r.rows[0].id };
    });
  }

  async setStatus(council: string, user: string | null, incidentId: string, status: string) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!['reported', 'investigating', 'closed'].includes(status)) throw new BadRequestException('Unknown status');
      const r = await c.query(
        `UPDATE property.whs_incident SET status=$2, updated_at=now() WHERE id=$1`, [incidentId, status]);
      if (!r.rowCount) throw new NotFoundException('Incident not found');
      return { ok: true, status };
    });
  }

  // ---- documents (attachments on an incident) -------------------------------
  private static readonly DOC_MAX = 12 * 1024 * 1024;
  private docAllowed(ct: string): boolean {
    const c = (ct || '').toLowerCase();
    return c.startsWith('image/') || c === 'application/pdf' || c.startsWith('text/')
      || c === 'application/msword' || c === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      || c === 'application/vnd.ms-excel' || c === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      || c === 'text/csv' || c === 'application/octet-stream';
  }
  listDocuments(council: string, incidentId: string) {
    return this.tenant.query(council,
      `SELECT id, doc_type AS "docType", filename, content_type AS "contentType", byte_size AS "byteSize",
              is_verified AS "isVerified", uploaded_name AS "uploadedBy", created_at AS "createdAt",
              -- A file on the share leaves the data column NULL, so this can no
              -- longer be a test of that column alone. See org.service.ts.
              (data IS NOT NULL OR storage_key IS NOT NULL) AS "hasFile", ('/api/org/documents/' || id) AS "url"
         FROM property.hr_document WHERE entity_code='whs_incident' AND record_id=$1 ORDER BY created_at`,
      [incidentId]);
  }
  async addDocument(council: string, user: string | null, incidentId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const exists = (await c.query(`SELECT id FROM property.whs_incident WHERE id=$1`, [incidentId])).rows[0];
      if (!exists) throw new NotFoundException('Incident not found');
      const b64 = String(dto?.dataBase64 || dto?.data || '').replace(/^data:[^;]+;base64,/, '');
      const buf = b64 ? Buffer.from(b64, 'base64') : null;
      if (buf && buf.length > WhsService.DOC_MAX) throw new BadRequestException('That file is larger than the 12 MB limit');
      const ct = dto.contentType || 'application/octet-stream';
      if (buf && !this.docAllowed(ct)) throw new BadRequestException(`Files of type ${ct} are not accepted`);
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      // Third of the three writers into property.hr_document, sealed on exactly
      // the same terms as the other two (see org.service.ts) — with the id minted
      // here so the ciphertext is bound to its row. All three are read back
      // through OrgService.getDocument, which is where the decryption lives.
      const docId = randomUUID();
      // Through AttachmentStorageService, like the other two writers, so
      // ATTACHMENT_STORAGE applies here as well. A null buffer (a document row
      // created before the file arrives) never reaches the store.
      const placed = buf
        ? await this.storage.put({ council, table: 'property.hr_document', column: 'data', rowKey: docId }, 'hr', buf, ct)
        : { storage: 'database' as const, key: null, inline: null, sealedKeyId: null };
      const r = await c.query(
        `INSERT INTO property.hr_document (id, entity_code, record_id, doc_type, filename, content_type, byte_size, data, storage, storage_key, storage_sealed, uploaded_by, uploaded_name)
         VALUES ($1,'whs_incident',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [docId, incidentId, dto.docType || null, String(dto.filename || 'file').slice(0, 200), ct,
         buf ? buf.length : null,
         placed.inline, placed.storage, placed.key, placed.sealedKeyId,
         user, me?.display_name || dto.uploadedName || null]);
      // Describe it as a RECORD while we still know what it is. A document row
      // with no file is legitimate here and is not a record yet — there is
      // nothing to describe until the scan arrives, and the backfill will pick
      // it up when it does.
      //
      // Capture takes the open client so a metadata failure rolls back to its
      // own savepoint rather than aborting this transaction and losing the
      // document. It never throws. See RecordMetadataService.
      if (buf) {
        await this.records.capture(council, {
          blobTable: 'property.hr_document', blobColumn: 'data', rowId: docId,
          documentType: dto.docType || null, registeredBy: user, metadataSource: 'captured', client: c,
        });
      }
      return { id: r.rows[0].id };
    });
  }
}
