import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CmLiveService } from '../edrms/cm-live.service';

/* =============================================================================
 * DOCUMENTS ON A REQUISITION OR ORDER (build 59, Changes for Claude version 19).
 *
 * "When creating requisitions, the system must provide the option to attach
 *  relevant documents, such as quotes, contract etc… Or lookup the documents and
 *  link them if they already exist in a document repository. If Document
 *  Management system integration is enabled, then the attachments must be saved
 *  in the document management system with links to open them when making
 *  requisition enquiries, specifically during the requisition approval step."
 *
 * A file attached here is an ordinary attachment (property.attachment), so it is
 * described as a record and, when the council's Content Manager connector is on,
 * filed in Content Manager by the connector; its record number and the link that
 * opens it come back onto the list. A document that already exists is LINKED, not
 * copied: another procurement document already in the system, a Content Manager
 * record found by title, or a record number or address typed in.
 * ========================================================================== */
const ENTITIES = ['purchase_requisition', 'purchase_order'];
/* Where an existing document can be found to link: procurement's own records and the
   supplier, contract and tender documents beside them. Never a resident's file. */
const SEARCHABLE = ['purchase_requisition', 'purchase_order', 'ap_creditor', 'ap_invoice', 'contract', 'contract_variation', 'procurement_tender', 'rfq'];

@Injectable()
export class DocumentLinksService {
  constructor(private readonly tenant: TenantService, @Optional() private readonly cm?: CmLiveService) {}

  private check(entityCode: string, recordId: string) {
    if (!ENTITIES.includes(String(entityCode))) throw new BadRequestException('Documents can be linked to a requisition or a purchase order here.');
    if (!/^[0-9a-f-]{36}$/i.test(String(recordId || ''))) throw new BadRequestException('That is not a record.');
  }

  async list(council: string, entityCode: string, recordId: string) {
    this.check(entityCode, recordId);
    const attachments = await this.tenant.query<any>(council,
      `SELECT a.id, a.file_name AS "fileName", a.mime_type AS "contentType", a.byte_size AS "byteSize", a.created_at AS "uploadedAt", u.display_name AS "uploadedBy",
              m.edrms_record_number AS "edrmsRecordNumber", m.edrms_uri AS "edrmsUri"
         FROM property.attachment a LEFT JOIN platform.app_user u ON u.id=a.uploaded_by
         LEFT JOIN platform.record_metadata m ON m.blob_table='property.attachment' AND m.row_id=a.id
        WHERE a.entity_code=$1 AND a.record_id=$2 ORDER BY a.created_at`, [entityCode, recordId]).catch(() => [] as any[]);
    for (const a of attachments) a.openUrl = await this.cm?.openUrlFor(council, a.edrmsUri).catch(() => null) ?? null;
    const links = await this.tenant.query<any>(council,
      `SELECT l.id, l.title, l.note, l.attachment_id AS "attachmentId", l.edrms_number AS "edrmsNumber", l.url, l.linked_at AS "linkedAt", u.display_name AS "linkedBy",
              a.file_name AS "fileName"
         FROM property.document_link l LEFT JOIN platform.app_user u ON u.id=l.linked_by LEFT JOIN property.attachment a ON a.id=l.attachment_id
        WHERE l.entity_code=$1 AND l.record_id=$2 AND l.removed_at IS NULL ORDER BY l.linked_at`, [entityCode, recordId]);
    return { attachments, links, edrmsEnabled: await this.cmEnabled(council) };
  }

  private async cmEnabled(council: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT enabled FROM platform.cm_connector_config WHERE id = 1`).catch(() => [] as any[]);
    return !!r?.enabled;
  }

  /** Existing documents to link: procurement, supplier, contract and tender documents in
   *  this system, and, when the connector is on, Content Manager records by title. */
  async search(council: string, user: any, q: string) {
    const term = String(q || '').trim().slice(0, 80);
    if (term.length < 2) return { documents: [], edrms: { enabled: await this.cmEnabled(council), records: [] } };
    const documents = await this.tenant.query<any>(council,
      `SELECT a.id, a.file_name AS "fileName", a.entity_code AS "entityCode", a.record_id AS "recordId", a.created_at AS "uploadedAt"
         FROM property.attachment a WHERE a.entity_code = ANY($1) AND a.file_name ILIKE '%' || $2 || '%' ORDER BY a.created_at DESC LIMIT 50`, [SEARCHABLE, term]);
    const edrms = this.cm ? await this.cm.searchTitles(council, user, term).catch((e: any) => ({ enabled: true, records: [], problem: String(e?.message || e) })) : { enabled: false, records: [] };
    return { documents, edrms };
  }

  async link(council: string, user: string | null, dto: any) {
    this.check(dto?.entityCode, dto?.recordId);
    const title = String(dto?.title || '').trim().slice(0, 200);
    const url = String(dto?.url || '').trim();
    const edrmsNumber = String(dto?.edrmsNumber || '').trim().slice(0, 60);
    const attachmentId = dto?.attachmentId && /^[0-9a-f-]{36}$/i.test(dto.attachmentId) ? dto.attachmentId : null;
    if (!attachmentId && !url && !edrmsNumber) throw new BadRequestException('Choose a document to link, or enter its record number or address.');
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new BadRequestException('A link must be a web address starting with https:// or http://.');
    let name = title;
    if (attachmentId) {
      const [a] = await this.tenant.query<any>(council, `SELECT file_name, entity_code FROM property.attachment WHERE id=$1`, [attachmentId]);
      if (!a || !SEARCHABLE.includes(a.entity_code)) throw new NotFoundException('That document is not one that can be linked here.');
      name = name || a.file_name;
    }
    if (!name) name = edrmsNumber ? `Record ${edrmsNumber}` : url;
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.document_link (entity_code, record_id, attachment_id, edrms_number, url, title, note, linked_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [dto.entityCode, dto.recordId, attachmentId, edrmsNumber || null, url || null, name, String(dto?.note || '').trim().slice(0, 300) || null, user]));
    return { id: r.rows[0].id };
  }

  async unlink(council: string, user: string | null, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new BadRequestException('That is not a link.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.document_link SET removed_at=now(), removed_by=$2 WHERE id=$1 AND removed_at IS NULL`, [id, user]));
    if (!r.rowCount) throw new NotFoundException('There is no such link.');
    return { removed: true };
  }

  /** The documents of the requisition or order an approval is for, for the approver. */
  async forApproval(council: string, approvalId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(String(approvalId))) throw new BadRequestException('That is not an approval.');
    const [q] = await this.tenant.query<any>(council, `SELECT id, req_number AS number FROM property.purchase_requisition WHERE approval_id=$1`, [approvalId]);
    const [po] = q ? [] : await this.tenant.query<any>(council, `SELECT id, po_number AS number FROM property.purchase_order WHERE approval_id=$1`, [approvalId]);
    const owner = q ? { entityCode: 'purchase_requisition', id: q.id, number: q.number, kind: 'Requisition' } : po ? { entityCode: 'purchase_order', id: po.id, number: po.number, kind: 'Purchase order' } : null;
    if (!owner) return { owner: null, attachments: [], links: [] };
    return { owner, ...(await this.list(council, owner.entityCode, owner.id)) };
  }
}
