/* =============================================================================
 * letters.service.ts: a letter or templated email from a record (CRM-05).
 *
 * An officer on a service request, a complaint or a customer chooses a
 * template, sees it filled in, edits it if the template allows, then emails it
 * or produces a PDF letter on the council's letterhead. Either way:
 *
 *   - the item is saved as a Communication on the record, and on the
 *     customer's own timeline when there is a customer;
 *   - a PDF copy is attached to the record, which is what puts it in front of
 *     the records system (attachments are captured on upload, see
 *     AttachmentsService and the EDRMS drop);
 *   - letter_sent says which template, which version, whether it was edited.
 *
 * A MERGE FIELD WITH NO VALUE is shown in the preview as a highlighted
 * "[missing: Customer phone]" rather than left blank, and a send is refused
 * while one remains, so a letter never goes out reading "Dear ,". An officer
 * who can edit the letter can fill the gap or take the line out.
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { SigningService } from '../signing/signing.service';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { LetterheadService } from '../brand/letterhead.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { hasPermission } from '../auth/auth.decorators';
import { sanitizeRichHtml } from '../common/html-sanitize';
import { buildPdf } from '../common/pdf';
import { htmlToBlocks } from '../common/html-print';
import { PRODUCT_NAME } from '../version';

/* Build 45: a venue booking, for the hall hire agreement sent for signature. */
export const LETTER_ENTITIES = ['service_request', 'complaint', 'customer', 'venue_booking'] as const;
type Entity = typeof LETTER_ENTITIES[number];

/** Every merge field, by the kind of record. The screen lists these; the
 *  renderer fills only these. */
export const MERGE_FIELDS: Record<string, Array<{ key: string; label: string }>> = {
  common: [
    { key: 'today', label: 'Today\'s date' },
    { key: 'council.name', label: 'Council name' }, { key: 'council.phone', label: 'Council phone' },
    { key: 'council.email', label: 'Council email' }, { key: 'council.address', label: 'Council address' },
    { key: 'council.website', label: 'Council website' },
    { key: 'officer.name', label: 'Officer name' }, { key: 'officer.email', label: 'Officer email' }, { key: 'officer.title', label: 'Officer position' },
    { key: 'customer.fullName', label: 'Customer full name' }, { key: 'customer.firstName', label: 'Customer first name' },
    { key: 'customer.lastName', label: 'Customer last name' }, { key: 'customer.salutation', label: 'Customer salutation' },
    { key: 'customer.email', label: 'Customer email' }, { key: 'customer.phone', label: 'Customer phone' },
    { key: 'customer.postalAddress', label: 'Customer postal address' }, { key: 'customer.number', label: 'Customer number' },
    { key: 'property.address', label: 'Property address' }, { key: 'property.assessmentNumber', label: 'Rates assessment number' },
  ],
  service_request: [
    { key: 'request.reference', label: 'Request reference' }, { key: 'request.type', label: 'Request type' },
    { key: 'request.status', label: 'Request status' }, { key: 'request.description', label: 'Request description' },
    { key: 'request.location', label: 'Request location' }, { key: 'request.receivedDate', label: 'Date received' },
    { key: 'request.dueDate', label: 'Date due' },
  ],
  complaint: [
    { key: 'complaint.reference', label: 'Complaint reference' }, { key: 'complaint.kind', label: 'Complaint, compliment or suggestion' },
    { key: 'complaint.subject', label: 'Subject' }, { key: 'complaint.category', label: 'Category' },
    { key: 'complaint.stage', label: 'Stage' }, { key: 'complaint.receivedDate', label: 'Date received' },
    { key: 'complaint.ackDueDate', label: 'Acknowledge by' }, { key: 'complaint.dueDate', label: 'Respond by' },
    { key: 'complaint.outcome', label: 'Outcome' }, { key: 'complaint.findings', label: 'Findings' }, { key: 'complaint.remedy', label: 'Remedy' },
  ],
  customer: [],
  venue_booking: [
    { key: 'booking.number', label: 'Booking number' }, { key: 'booking.venue', label: 'Venue' }, { key: 'booking.event', label: 'Event' },
    { key: 'booking.purpose', label: 'Purpose' }, { key: 'booking.start', label: 'Starts' }, { key: 'booking.end', label: 'Ends' },
    { key: 'booking.attendees', label: 'Expected attendance' }, { key: 'booking.hireFee', label: 'Hire fee' }, { key: 'booking.bond', label: 'Bond' },
    { key: 'booking.conditions', label: 'Conditions of hire' },
  ],
};

const OUTCOME_LABEL: Record<string, string> = {
  upheld: 'Upheld', partly_upheld: 'Partly upheld', not_upheld: 'Not upheld', resolved: 'Resolved', withdrawn: 'Withdrawn', noted: 'Noted with thanks',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function longDate(v: any): string {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric' });
}
const FIELD_RE = /\{\{\s*([a-zA-Z]+(?:\.[a-zA-Z]+)?)\s*\}\}/g;

export interface Actor { id: string | null; permissions?: string[]; displayName?: string; username?: string }

@Injectable()
export class LettersService {
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly letterhead: LetterheadService,
    private readonly attachments: AttachmentsService,
    @Optional() private readonly signing?: SigningService,
  ) {}

  fields(entity?: string) {
    const e = String(entity || '');
    return { common: MERGE_FIELDS.common, specific: MERGE_FIELDS[e] || [] };
  }

  // ===========================================================================
  //  TEMPLATES
  // ===========================================================================
  async list(council: string, entity?: string) {
    /* Sanitised on the way out as well as on the way in, so a body planted
       directly in the database is still safe to render on a staff screen. */
    const rows = await this.tenant.query<any>(council,
      `SELECT id, code, name, entity, purpose, subject, body_html AS "bodyHtml", version, is_locked AS "isLocked", is_active AS "isActive", updated_at AS "updatedAt"
         FROM property.letter_template WHERE ($1::text IS NULL OR entity=$1) ORDER BY entity, name`,
      [entity && (LETTER_ENTITIES as readonly string[]).includes(entity) ? entity : null]);
    return rows.map((r) => ({ ...r, bodyHtml: sanitizeRichHtml(r.bodyHtml) }));
  }

  async versions(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT v.version, v.subject, v.body_html AS "bodyHtmlRaw", v.created_at AS "createdAt", u.display_name AS "createdBy"
         FROM property.letter_template_version v LEFT JOIN platform.app_user u ON u.id=v.created_by
        WHERE v.template_id=$1 ORDER BY v.version DESC`, [id]).then((rows: any[]) => rows.map(({ bodyHtmlRaw, ...r }) => ({ ...r, bodyHtml: sanitizeRichHtml(bodyHtmlRaw) })));
  }

  async save(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the template a name.');
    const entity = String(dto?.entity || '');
    if (!(LETTER_ENTITIES as readonly string[]).includes(entity)) throw new BadRequestException('Choose what the template is for: a service request, a complaint or a customer.');
    const subject = String(dto?.subject ?? '').trim().slice(0, 300);
    const body = sanitizeRichHtml(String(dto?.bodyHtml ?? ''));
    if (!subject) throw new BadRequestException('Give the template a subject.');
    if (!body.replace(/<[^>]+>/g, '').trim()) throw new BadRequestException('Write the body of the template.');
    const unknown = this.unknownFields(entity, subject + ' ' + body);
    if (unknown.length) throw new BadRequestException(`These merge fields are not available for this kind of record: ${unknown.map((f) => `{{${f}}}`).join(', ')}.`);
    const code = String(dto?.code || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60);
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (dto?.id) {
          const cur = (await c.query(`SELECT * FROM property.letter_template WHERE id=$1 FOR UPDATE`, [dto.id])).rows[0];
          if (!cur) throw new NotFoundException('Template not found');
          const changed = cur.subject !== subject || cur.body_html !== body;
          const version = changed ? cur.version + 1 : cur.version;
          await c.query(
            `UPDATE property.letter_template SET name=$2, entity=$3, purpose=$4, subject=$5, body_html=$6, version=$7, is_locked=$8, is_active=$9,
                    updated_by=$10, updated_at=now() WHERE id=$1`,
            [dto.id, name, entity, dto?.purpose ?? null, subject, body, version, dto?.isLocked === true, dto?.isActive !== false, user]);
          if (changed) {
            await c.query(`INSERT INTO property.letter_template_version (template_id, version, subject, body_html, created_by) VALUES ($1,$2,$3,$4,$5)`,
              [dto.id, version, subject, body, user]);
          }
          return { id: dto.id, version };
        }
        const id = (await c.query(
          `INSERT INTO property.letter_template (code, name, entity, purpose, subject, body_html, is_locked, is_active, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
          [code, name, entity, dto?.purpose ?? null, subject, body, dto?.isLocked === true, dto?.isActive !== false, user])).rows[0].id;
        await c.query(`INSERT INTO property.letter_template_version (template_id, version, subject, body_html, created_by) VALUES ($1,1,$2,$3,$4)`, [id, subject, body, user]);
        return { id, version: 1 };
      } catch (e: any) {
        if (String(e?.code) === '23505') throw new BadRequestException('There is already a template with that code.');
        throw e;
      }
    });
  }

  private unknownFields(entity: string, text: string): string[] {
    const ok = new Set([...MERGE_FIELDS.common, ...(MERGE_FIELDS[entity] || [])].map((f) => f.key));
    const out = new Set<string>();
    for (const m of text.matchAll(FIELD_RE)) if (!ok.has(m[1])) out.add(m[1]);
    return [...out];
  }

  // ===========================================================================
  //  THE VALUES FOR ONE RECORD
  // ===========================================================================
  private async values(council: string, actor: Actor, entity: Entity, recordId: string): Promise<{ values: Record<string, string>; customerId: string | null; to: string | null }> {
    if (!UUID.test(String(recordId || ''))) throw new NotFoundException('Record not found');
    let customerId: string | null = null, propertyId: string | null = null;
    const v: Record<string, string> = {};
    if (entity === 'service_request') {
      const r = (await this.tenant.query<any>(council,
        `SELECT sr.reference_number, t.name AS type, st.name AS status, sr.description, COALESCE(p.formatted_address, sr.location_text) AS location,
                sr.received_date, sr.due_date, sr.customer_id, sr.property_id
           FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
           LEFT JOIN property.sr_status st ON st.id=sr.status_id LEFT JOIN property.property p ON p.id=sr.property_id
          WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [recordId]))[0];
      if (!r) throw new NotFoundException('Service request not found');
      Object.assign(v, { 'request.reference': r.reference_number, 'request.type': r.type, 'request.status': r.status, 'request.description': r.description,
        'request.location': r.location, 'request.receivedDate': longDate(r.received_date), 'request.dueDate': longDate(r.due_date) });
      customerId = r.customer_id; propertyId = r.property_id;
    } else if (entity === 'complaint') {
      const restricted = hasPermission(actor?.permissions, 'complaints.restricted');
      const r = (await this.tenant.query<any>(council,
        `SELECT c.*, cat.name AS category, st.public_name AS stage_name FROM property.complaint c
           LEFT JOIN property.complaint_category cat ON cat.id=c.category_id LEFT JOIN property.complaint_stage st ON st.code=c.stage
          WHERE c.id=$1 AND property.complaint_can_read(c.id, $2, $3)`, [recordId, actor?.id ?? null, restricted]))[0];
      if (!r) throw new NotFoundException('Complaint not found');
      Object.assign(v, { 'complaint.reference': r.reference_number, 'complaint.kind': ({ complaint: 'complaint', compliment: 'compliment', suggestion: 'suggestion' } as any)[r.kind],
        'complaint.subject': r.subject, 'complaint.category': r.category, 'complaint.stage': r.stage_name, 'complaint.receivedDate': longDate(r.received_at),
        'complaint.ackDueDate': longDate(r.ack_due_at), 'complaint.dueDate': longDate(r.due_at), 'complaint.outcome': r.outcome ? OUTCOME_LABEL[r.outcome] : '',
        'complaint.findings': r.findings, 'complaint.remedy': r.remedy });
      customerId = r.customer_id; propertyId = r.property_id;
    } else if (entity === 'venue_booking') {
      const r = (await this.tenant.query<any>(council,
        `SELECT b.booking_number, v.name AS venue, b.event_name, b.purpose, b.start_at, b.end_at, b.attendees, b.hire_fee, b.bond_amount, b.conditions, b.customer_id, b.property_id
           FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.id=$1`, [recordId]))[0];
      if (!r) throw new NotFoundException('Venue booking not found');
      const dt = (d: any) => (d ? new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
      const money = (n: any) => (n == null ? '' : `$${Number(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      Object.assign(v, { 'booking.number': r.booking_number, 'booking.venue': r.venue, 'booking.event': r.event_name, 'booking.purpose': r.purpose, 'booking.start': dt(r.start_at),
        'booking.end': dt(r.end_at), 'booking.attendees': r.attendees == null ? '' : String(r.attendees), 'booking.hireFee': money(r.hire_fee), 'booking.bond': money(r.bond_amount),
        'booking.conditions': r.conditions || 'The council\'s standard conditions of hire for this venue.' });
      customerId = r.customer_id; propertyId = r.property_id;
    } else {
      customerId = recordId;
    }
    let to: string | null = null;
    if (customerId) {
      const cu = (await this.tenant.query<any>(council,
        `SELECT c.*, lv.label AS title FROM property.customer c LEFT JOIN meta.lookup_value lv ON lv.id=c.title_id WHERE c.id=$1 AND c.erased_at IS NULL`, [customerId]))[0];
      if (!cu && entity === 'customer') throw new NotFoundException('Customer not found');
      if (cu) {
        const postal = [cu.postal_line1, cu.postal_line2, [cu.postal_suburb, cu.postal_state, cu.postal_postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
        const salutation = cu.kind === 'person' && cu.last_name
          ? (cu.title ? `${cu.title} ${cu.last_name}` : `${cu.first_name || ''} ${cu.last_name}`.trim())
          : (cu.full_name || '');
        Object.assign(v, { 'customer.fullName': cu.full_name, 'customer.firstName': cu.first_name, 'customer.lastName': cu.last_name,
          'customer.salutation': salutation, 'customer.email': cu.email, 'customer.phone': cu.mobile || cu.phone, 'customer.postalAddress': postal,
          'customer.number': cu.customer_number });
        to = cu.email || null;
        if (!propertyId) {
          propertyId = (await this.tenant.query<any>(council,
            `SELECT property_id FROM property.property_role WHERE customer_id=$1 AND COALESCE(is_current, true) ORDER BY is_primary DESC NULLS LAST, created_at LIMIT 1`, [customerId]).catch(() => []))[0]?.property_id || null;
        }
      }
    }
    if (propertyId) {
      const p = (await this.tenant.query<any>(council, `SELECT formatted_address, rate_assessment_number FROM property.property WHERE id=$1`, [propertyId]))[0];
      if (p) Object.assign(v, { 'property.address': p.formatted_address, 'property.assessmentNumber': p.rate_assessment_number });
    }
    const lh = await this.letterhead.get(council).catch(() => null as any);
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`))[0]?.name || '';
    Object.assign(v, { 'council.name': lh?.footerName || councilName, 'council.phone': lh?.footerPhone, 'council.email': lh?.footerEmail,
      'council.address': lh?.footerAddress, 'council.website': lh?.footerWeb, today: longDate(new Date()) });
    if (actor?.id) {
      const u = (await this.tenant.query<any>(council, `SELECT display_name, username, email FROM platform.app_user WHERE id=$1`, [actor.id]))[0];
      const pos = (await this.tenant.query<any>(council,
        `SELECT p.title FROM property.employee e JOIN property.position p ON p.id=e.position_id WHERE e.app_user_id=$1 LIMIT 1`, [actor.id]).catch(() => []))[0];
      Object.assign(v, { 'officer.name': u?.display_name || u?.username, 'officer.email': u?.email, 'officer.title': pos?.title });
    }
    for (const k of Object.keys(v)) v[k] = v[k] == null ? '' : String(v[k]).trim();
    return { values: v, customerId, to };
  }

  private label(key: string): string {
    return [...MERGE_FIELDS.common, ...Object.values(MERGE_FIELDS).flat()].find((f) => f.key === key)?.label || key;
  }

  /** Fill a text. In HTML, values are escaped; a missing one is marked. */
  private fill(text: string, values: Record<string, string>, html: boolean, missing: Set<string>) {
    return text.replace(FIELD_RE, (_m, key) => {
      const val = values[key];
      if (val) return html ? esc(val).replace(/\n/g, '<br>') : val;
      missing.add(key);
      return html ? `<span data-missing="${esc(key)}" style="background:#FDE68A;color:#7C2D12;padding:0 3px;border-radius:3px">[missing: ${esc(this.label(key))}]</span>` : `[missing: ${this.label(key)}]`;
    });
  }

  private async templateFor(council: string, id: string, entity: string) {
    const t = (await this.tenant.query<any>(council, `SELECT * FROM property.letter_template WHERE id=$1 AND is_active`, [id]))[0];
    if (!t) throw new NotFoundException('Template not found');
    if (t.entity !== entity) throw new BadRequestException('That template is for a different kind of record.');
    return t;
  }

  async preview(council: string, actor: Actor, dto: any) {
    const entity = String(dto?.entity) as Entity;
    if (!(LETTER_ENTITIES as readonly string[]).includes(entity)) throw new BadRequestException('Unknown kind of record.');
    this.assertMayWrite(actor, entity);
    const t = await this.templateFor(council, dto?.templateId, entity);
    const { values, to } = await this.values(council, actor, entity, dto?.recordId);
    const missing = new Set<string>();
    const subject = this.fill(t.subject, values, false, missing);
    const bodyHtml = this.fill(sanitizeRichHtml(t.body_html), values, true, missing);
    return {
      templateId: t.id, version: t.version, isLocked: t.is_locked, subject, bodyHtml, to,
      missing: [...missing].map((k) => ({ key: k, label: this.label(k) })),
    };
  }

  private assertMayWrite(actor: Actor, entity: Entity) {
    const perm = entity === 'service_request' ? 'requests.edit' : entity === 'complaint' ? 'complaints.edit' : entity === 'venue_booking' ? 'venue.edit' : 'customers.edit';
    if (!hasPermission(actor?.permissions, perm)) throw new ForbiddenException(`Sending correspondence from this record needs ${perm}.`);
  }

  /** Send by email, or produce the PDF letter. */
  async send(council: string, actor: Actor, dto: any) {
    const entity = String(dto?.entity) as Entity;
    if (!(LETTER_ENTITIES as readonly string[]).includes(entity)) throw new BadRequestException('Unknown kind of record.');
    this.assertMayWrite(actor, entity);
    const channel = dto?.channel === 'pdf' ? 'pdf' : dto?.channel === 'signature' ? 'signature' : 'email';
    const t = await this.templateFor(council, dto?.templateId, entity);
    const { values, customerId, to: defaultTo } = await this.values(council, actor, entity, dto?.recordId);
    const missing = new Set<string>();
    let subject = this.fill(t.subject, values, false, missing);
    let bodyHtml = this.fill(sanitizeRichHtml(t.body_html), values, true, missing);
    let edited = false;
    if (dto?.bodyHtml !== undefined || dto?.subject !== undefined) {
      if (t.is_locked) throw new ForbiddenException('This template is locked, so the letter cannot be changed before it is sent.');
      const eSubject = dto.subject !== undefined ? String(dto.subject).trim().slice(0, 300) : subject;
      const eBody = dto.bodyHtml !== undefined ? sanitizeRichHtml(String(dto.bodyHtml)) : bodyHtml;
      edited = eSubject !== subject || eBody !== bodyHtml;
      subject = eSubject; bodyHtml = eBody;
      missing.clear();
      /* The marker's words, not its attribute: the sanitiser may take the
         attribute off, and a "[missing: …]" left in the text is still a gap. */
      const byLabel = new Map([...MERGE_FIELDS.common, ...Object.values(MERGE_FIELDS).flat()].map((f) => [f.label, f.key]));
      for (const m of `${subject} ${bodyHtml}`.matchAll(/\[missing: ([^\]]+)\]/g)) missing.add(byLabel.get(m[1].trim()) || m[1].trim());
    }
    if (missing.size) {
      throw new BadRequestException(`The letter still has missing values: ${[...missing].map((k) => this.label(k)).join(', ')}. Fill them in or take them out before sending.`);
    }
    const to = channel === 'email' ? String(dto?.to || defaultTo || '').trim() : null;
    if (channel === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to || '')) throw new BadRequestException('There is no email address to send this to. Add one, or produce a PDF letter instead.');

    // The printed copy, on letterhead, for both channels.
    const reference = values['request.reference'] || values['complaint.reference'] || values['booking.number'] || values['customer.number'] || 'letter';
    const pdfHtml = `<h1>${esc(values['council.name'] || PRODUCT_NAME)}</h1>`
      + [values['council.address'], values['council.phone'], values['council.email']].filter(Boolean).map((x) => `<p>${esc(x)}</p>`).join('')
      + `<hr>` + bodyHtml;
    let pdf: Buffer;
    try {
      pdf = buildPdf(htmlToBlocks(pdfHtml), { title: subject, author: values['council.name'] || PRODUCT_NAME, masthead: null,
        footer: [values['council.name'], reference].filter(Boolean).join(' | ') });
    } catch (e: any) { throw new BadRequestException(`The letter could not be turned into a PDF: ${e?.message || e}`); }
    const fileStem = `${reference}-${t.code}`.replace(/[^A-Za-z0-9_-]+/g, '-');

    /* Build 45: SENT FOR SIGNATURE. The same document goes to its parties in
       order: the record's resident first, then the officer sending it, unless
       the officer names the parties. The signed copy is filed on this record
       when the last party signs, by SigningService. */
    if (channel === 'signature') {
      if (!this.signing) throw new BadRequestException('Signing is not available on this server.');
      const parties = Array.isArray(dto?.parties) && dto.parties.length ? dto.parties
        : [...(customerId ? [{ kind: 'customer', customerId, role: entity === 'venue_booking' ? 'Hirer' : 'Customer' }] : []), ...(actor?.id ? [{ kind: 'staff', userId: actor.id, role: 'Council officer' }] : [])];
      const sentId = await this.tenant.withUser(council, actor?.id ?? null, async (c) => (await c.query(
        `INSERT INTO property.letter_sent (template_id, template_version, entity, record_id, customer_id, channel, to_address, subject, was_edited, sent_by)
         VALUES ($1,$2,$3,$4,$5,'signature',NULL,$6,$7,$8) RETURNING id`, [t.id, t.version, entity, dto.recordId, customerId, subject, edited, actor?.id ?? null])).rows[0].id);
      const req = await this.signing.create(council, actor?.id ?? null, { title: subject, html: pdfHtml, entityCode: entity, recordId: dto.recordId, customerId, parties, letterSentId: sentId });
      await this.tenant.withUser(council, actor?.id ?? null, (c) => c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ($1,$2,'letter','outbound',$3,$4,now(),$5)`, [entity, dto.recordId, subject, `"${t.name}" sent for signature as ${req.reference}.`, actor?.id ?? null]));
      return { ok: true, channel, signRequestId: req.id, reference: req.reference, letterId: sentId, edited };
    }

    let emailResult: any = null;
    if (channel === 'email') {
      const html = await this.letterhead.render(council, { title: subject, bodyHtml }).catch(() => bodyHtml);
      emailResult = await this.email.send(council, { to: to!, subject, html }, {
        userId: actor?.id ?? null,
        commsBody: `Letter "${t.name}" emailed to ${to}.`,
      });
      if (!emailResult?.sent) {
        throw new BadRequestException(`No email was sent. ${emailResult?.reason || 'Email is not set up.'} You can produce a PDF letter instead.`);
      }
    }
    const att = await this.attachments.upload(council, actor?.id ?? null, {
      entityCode: entity, recordId: dto.recordId, fileName: `${fileStem}.pdf`, contentType: 'application/pdf',
      dataBase64: pdf.toString('base64'), docType: 'correspondence',
    });
    const comm = await this.tenant.withUser(council, actor?.id ?? null, async (c) => {
      const kind = channel === 'email' ? 'email' : 'letter';
      const body = channel === 'email' ? `"${t.name}" emailed to ${to}.` : `"${t.name}" produced as a PDF letter.`;
      const commId = (await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by, attachment_id)
         VALUES ($1,$2,$3,'outbound',$4,$5,now(),$6,$7) RETURNING id`, [entity, dto.recordId, kind, subject, body, actor?.id ?? null, att.id])).rows[0].id;
      /* And on the customer's own timeline, unless the record IS the customer
         or the email path already put it there (EmailService logs an email
         against every customer whose address it went to). */
      if (customerId && entity !== 'customer' && channel === 'pdf') {
        await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by, attachment_id)
           VALUES ('customer',$1,'letter','outbound',$2,$3,now(),$4,$5)`, [customerId, subject, body, actor?.id ?? null, att.id]);
      }
      const sent = (await c.query(
        `INSERT INTO property.letter_sent (template_id, template_version, entity, record_id, customer_id, channel, to_address, subject, was_edited, communication_id, attachment_id, sent_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [t.id, t.version, entity, dto.recordId, customerId, channel, to, subject, edited, commId, att.id, actor?.id ?? null])).rows[0].id;
      return { commId, sentId: sent };
    });
    return { ok: true, channel, to, attachmentId: att.id, communicationId: comm.commId, letterId: comm.sentId, edited };
  }

  async sentFor(council: string, entity: string, recordId: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.channel, s.to_address AS "to", s.subject, s.was_edited AS "wasEdited", s.attachment_id AS "attachmentId",
              s.sent_at AS "sentAt", t.name AS "templateName", s.template_version AS "templateVersion", u.display_name AS "sentBy"
         FROM property.letter_sent s LEFT JOIN property.letter_template t ON t.id=s.template_id LEFT JOIN platform.app_user u ON u.id=s.sent_by
        WHERE s.entity=$1 AND s.record_id=$2 ORDER BY s.sent_at DESC`, [entity, recordId]);
  }
}
