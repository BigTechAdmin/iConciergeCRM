import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { BrandService } from '../brand/brand.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { printTheme, printButton } from '../common/print-theme';
import { printedAttachment } from '../common/pdf-attachment';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mammoth = require('mammoth');

/**
 * Council document templates + the documents generated from them against a
 * property. A template is text/HTML with {{merge_fields}}; generating a document
 * fills the fields from the property and gives the officer an editable copy they
 * can modify and save, then print.
 */
@Injectable()
export class DocumentsService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService,
              private readonly brand: BrandService, private readonly templates: MessageTemplateService) {}

  /**
   * THE COVERING NOTE, IN THE COUNCIL'S OWN WORDS.
   *
   * The DOCUMENT is produced by this service and attached; the template governs
   * the subject and the words above it. That split is deliberate: a council
   * should be able to say how it sends a document without being able to alter
   * the document itself.
   *
   * An officer's own typed message still wins where they wrote one, and no
   * template written means exactly what happened before.
   */
  private async cover(council: string, eventKey: string, values: Record<string, any>,
                      fallbackSubject: string, documentHtml: string, note?: string) {
    const intro = note
      ? `<p style="white-space:pre-wrap">${String(note).replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m])}</p><hr>`
      : '';
    const t = await this.templates
      .render(council, eventKey, { ...values, message: note || '' }, { appendHtml: documentHtml })
      .catch(() => null);
    return { subject: t ? t.subject : fallbackSubject, html: t ? t.html : intro + documentHtml };
  }


  /** Email a generated document to a recipient (HTML body + attached copy). */
  async emailDocument(council: string, userId: string | null, id: string, dto: { to: string; subject?: string; message?: string }) {
    const d = await this.getDocument(council, id);
    const html = await this.printHtml(council, id);
    const subject = dto.subject || d.title || 'Document';
    const c = await this.cover(council, 'document.sent', { documentTitle: d.title || '' }, subject, html, dto.message);
    return this.email.send(council, {
      to: dto.to, subject: c.subject,
      html: c.html,
      attachments: [printedAttachment(html, (d.title || 'document').replace(/[^\w.-]+/g, '_'))],
    }, { userId, commsBody: `Document “${subject}” emailed to ${dto.to}.${dto.message ? '\n\n' + dto.message : ''}` });
  }

  // ---- Templates ------------------------------------------------------------
  listTemplates(council: string, includeInactive = false) {
    return this.tenant.query(council,
      `SELECT id, name, category, body, is_active AS "isActive", updated_at AS "updatedAt"
         FROM property.document_template ${includeInactive ? '' : 'WHERE is_active'}
        ORDER BY category NULLS LAST, name`);
  }

  async createTemplate(council: string, userId: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Template name is required');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.document_template (name, category, body, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
        [dto.name.trim(), dto.category || null, dto.body || '', userId]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Change a template.
   *
   * ---- SWITCHING ONE ON IS SWITCHING THE OTHER ONE OFF --------------------
   * A template carrying a `correspondence_kind` is the wording ONE statutory
   * letter is generated from, and the schema says so with a unique index over
   * the ACTIVE rows only: a retired wording keeps its kind on purpose, because
   * somebody will one day be asked to produce the letter that was actually
   * sent.
   *
   * Nothing here knew that. Switching on a second determination wording raised
   * the index as an unhandled database error, and what reached the officer was
   * `duplicate key value violates unique constraint
   * "uq_document_template_correspondence_kind"`, which told them neither what
   * was wrong nor what to do. It became far easier to reach the moment letter
   * templates could be LOADED (loaders.concierge.ts): a loaded template arrives
   * switched off, and switching it on is exactly the step the operator is told
   * to take next.
   *
   * So the swap happens here, in the same transaction, and the answer names the
   * wording that was retired. That is what a council means by switching one on,
   * and it is the only reading of it the index allows.
   */
  async updateTemplate(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      for (const [k, col] of [['name', 'name'], ['category', 'category'], ['body', 'body'], ['isActive', 'is_active']] as const) {
        if (dto[k] !== undefined) { sets.push(`${col}=$${i++}`); vals.push(dto[k]); }
      }
      if (!sets.length) return { updated: id };
      let retired: string | null = null;
      if (dto.isActive === true) {
        const mine = (await c.query(
          `SELECT correspondence_kind AS kind FROM property.document_template WHERE id=$1`, [id])).rows[0];
        if (mine?.kind) {
          const other = (await c.query(
            `UPDATE property.document_template SET is_active=false, updated_at=now()
              WHERE correspondence_kind=$1 AND is_active AND id <> $2
              RETURNING name`, [mine.kind, id])).rows[0];
          retired = other?.name || null;
        }
      }
      sets.push(`updated_at=now()`);
      await c.query(`UPDATE property.document_template SET ${sets.join(', ')} WHERE id=$1`, vals);
      return {
        updated: id,
        retired,
        note: retired
          ? `"${retired}" has been switched off, because only one wording can be in use for a letter this product generates. It is kept rather than deleted, so the letters already sent from it can still be produced.`
          : null,
      };
    });
  }

  /**
   * Remove a template.
   *
   * A CORRESPONDENCE template is refused. These four (0228) are the wording
   * statutory letters are generated from — a neighbour notification, a notice of
   * determination, a request for further information, a referral — and deleting
   * one is unrecoverable: every send afterwards records the notification with no
   * document on the file, which is the exact gap that work closed. Deactivating
   * it says the same thing reversibly and keeps the wording that older letters
   * were generated from, which somebody will one day be asked to produce.
   */
  async deleteTemplate(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(`SELECT name, correspondence_kind FROM property.document_template WHERE id=$1`, [id])).rows[0];
      if (row?.correspondence_kind) {
        throw new BadRequestException(
          `“${row.name}” is the wording Council's ${row.correspondence_kind.replace(/^da_/, '').replace(/_/g, ' ')} letters are generated from. `
          + `Deleting it would mean every future notification is recorded with no letter on the file, and would lose the wording the `
          + `letters already sent were generated from. Edit it, or switch it off, instead.`);
      }
      await c.query(`DELETE FROM property.document_template WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  /** Turn an uploaded file into template body. Word (.docx) is converted to HTML
   *  via mammoth (formatting kept); text/HTML is used as-is. Merge fields the
   *  council typed in the document (e.g. {{propertyAddress}}) are preserved. */
  async extractTemplate(fileBase64: string, fileName: string): Promise<{ body: string }> {
    if (!fileBase64) throw new BadRequestException('No file provided');
    const buffer = Buffer.from(fileBase64, 'base64');
    const lower = (fileName || '').toLowerCase();
    if (lower.endsWith('.docx')) {
      try { const r = await mammoth.convertToHtml({ buffer }); return { body: r.value || '' }; }
      catch (e: any) { throw new BadRequestException('Could not read that Word file: ' + (e?.message || e)); }
    }
    if (lower.endsWith('.doc')) {
      throw new BadRequestException('Old .doc format isn’t supported — please save as .docx, or paste the text.');
    }
    // text / html / md
    return { body: buffer.toString('utf8') };
  }

  // ---- Merge fields ---------------------------------------------------------
  private async mergeValues(council: string, propertyId: string): Promise<Record<string, string>> {
    const p = (await this.tenant.query(council,
      `SELECT p.property_number AS "number", p.formatted_address AS "address", cls.label AS "zoning",
              p.rate_assessment_number AS "rateAssessment"
         FROM property.property p LEFT JOIN meta.lookup_value cls ON cls.id=p.classification_id
        WHERE p.id=$1`, [propertyId]))[0];
    if (!p) throw new NotFoundException('Property not found');
    const owners = await this.tenant.query(council,
      `SELECT cu.full_name AS name FROM property.property_role r JOIN property.customer cu ON cu.id=r.customer_id
        WHERE r.property_id=$1 AND r.is_current ORDER BY r.role`, [propertyId]);
    const parcels = await this.tenant.query(council,
      `SELECT par.formatted_title AS title FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id WHERE pp.property_id=$1`, [propertyId]);
    const council_ = (await this.tenant.query(council, `SELECT name FROM platform.council LIMIT 1`))[0];
    const today = new Date().toISOString().slice(0, 10);
    return {
      today,
      councilName: council_?.name || 'Council',
      propertyAddress: p.address || '',
      propertyNumber: p.number || '',
      zoning: p.zoning || '',
      rateAssessment: p.rateAssessment || '',
      titles: parcels.map((x: any) => x.title).filter(Boolean).join('; '),
      owners: owners.map((o: any) => o.name).filter(Boolean).join('\n') || 'Property Owner',
    };
  }
  private applyMerge(body: string, vals: Record<string, string>): string {
    return String(body || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (vals[k] !== undefined ? vals[k] : `{{${k}}}`));
  }

  // ---- Property documents ---------------------------------------------------
  listForProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.title, d.category, d.status, d.template_id AS "templateId",
              t.name AS "templateName", d.updated_at AS "updatedAt"
         FROM property.document d LEFT JOIN property.document_template t ON t.id=d.template_id
        WHERE d.property_id=$1 ORDER BY d.updated_at DESC`, [propertyId]);
  }

  async getDocument(council: string, id: string) {
    const rows = await this.tenant.query(council,
      `SELECT id, property_id AS "propertyId", template_id AS "templateId", title, category, body, status, updated_at AS "updatedAt"
         FROM property.document WHERE id=$1`, [id]);
    if (!rows.length) throw new NotFoundException('Document not found');
    return rows[0];
  }

  /** Create a document for a property — from a template (fields merged) or blank. */
  async createDocument(council: string, userId: string | null, dto: any) {
    if (!dto.propertyId) throw new BadRequestException('propertyId is required');
    let title = dto.title || 'Untitled document';
    let category = dto.category || null;
    let body = dto.body || '';
    let templateId: string | null = null;
    if (dto.templateId) {
      const t = (await this.tenant.query(council, `SELECT name, category, body FROM property.document_template WHERE id=$1`, [dto.templateId]))[0];
      if (!t) throw new BadRequestException('Unknown template');
      templateId = dto.templateId;
      title = dto.title || t.name;
      category = dto.category || t.category;
      const vals = await this.mergeValues(council, dto.propertyId);
      body = this.applyMerge(t.body, vals);
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.document (property_id, template_id, title, category, body, status, created_by)
         VALUES ($1,$2,$3,$4,$5,'draft',$6) RETURNING id`,
        [dto.propertyId, templateId, title, category, body, userId]);
      return { id: r.rows[0].id };
    });
  }

  async updateDocument(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      /* The document is read FIRST, and that is not a formality here: this is
         a selective update, so with no recognised field in the body it used to
         return `{ updated: id }` without running any statement at all. A
         document that is not there and a body with nothing in it both answered
         "updated", which between them cover both ways an officer can press
         Save and have nothing happen. */
      const exists = (await c.query(`SELECT id FROM property.document WHERE id=$1`, [id])).rows[0];
      if (!exists) throw new NotFoundException('Document not found');
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      for (const [k, col] of [['title', 'title'], ['category', 'category'], ['body', 'body'], ['status', 'status']] as const) {
        if (dto[k] !== undefined) { sets.push(`${col}=$${i++}`); vals.push(dto[k]); }
      }
      if (!sets.length) return { updated: id };
      sets.push(`updated_at=now()`);
      await c.query(`UPDATE property.document SET ${sets.join(', ')} WHERE id=$1`, vals);
      return { updated: id };
    });
  }

  async deleteDocument(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM property.document WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Document not found');
      return { deleted: id };
    });
  }

  /**
   * Print a document.
   *
   * The body here is COUNCIL-AUTHORED: it comes from a `document_template` the
   * council wrote, in their own words and often with their own styling. This
   * page is only the chrome around it — and the chrome used to be a hardcoded
   * `h1{color:#4b2367}`, the product's abandoned legacy purple, painted on top of
   * a council's own letter. A council that had set their template up carefully
   * got it back in somebody else's brand and could do nothing about it short of
   * writing an inline style onto every heading.
   *
   * Two things change. The colour is theirs. And it stays a DEFAULT — a style
   * rule in this block, so anything the template declares inline still wins.
   * Their document, our paper.
   */
  async printHtml(council: string, id: string): Promise<string> {
    const d = await this.getDocument(council, id);
    const T = printTheme(await this.brand.tokens(council));
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    // Body may already contain HTML (from an HTML template); if it looks like plain
    // text, preserve line breaks.
    const looksHtml = /<\w+[^>]*>/.test(d.body || '');
    const bodyHtml = looksHtml ? d.body : `<div style="white-space:pre-wrap">${esc(d.body)}</div>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.title)}</title>
<style>body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:820px;margin:24px auto;padding:0 24px;line-height:1.55;font-size:14px}
h1{font-size:18px;color:${T.brand}}@media print{body{margin:0}.noprint{display:none}}</style></head><body>
${bodyHtml}
${printButton(T)}
</body></html>`;
  }
}
