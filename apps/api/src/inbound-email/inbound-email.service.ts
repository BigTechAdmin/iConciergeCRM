/* =============================================================================
 * EMAIL IN: SHARED MAILBOXES TO REQUESTS AND COMPLAINTS (CRM-09)
 *
 * Every maintenance tick (a minute by default) each active mailbox is read
 * through Microsoft Graph: its unread mail, oldest first. For each email:
 *
 *   1. Seen before (the same internet message id)? Marked read, nothing else.
 *   2. An automatic reply, an out of office, a bounce or a mailing list
 *      (Auto-Submitted, Precedence, X-Auto-Response-Suppress, List-Id, an
 *      empty Return-Path, or the subject)? Set aside, logged, never a request.
 *   3. From one of the council's own mailboxes, or more emails from one sender
 *      in the last hour than the council allows? A loop. Set aside.
 *   4. A reference in the subject ([SR-1041], or [CF-00012] for a complaint)
 *      that matches a request or complaint? Added to it as a communication,
 *      with its attachments.
 *   5. Otherwise the sender is matched to the customer register by email (a
 *      new customer is made when nobody has that address), and a request is
 *      made in the mailbox's default type, which the triage queue then
 *      suggests a better type for; or, for a complaints mailbox, a complaint.
 *
 * Attachments larger than the council's limit, or of a blocked type, are not
 * kept, and the communication says which were left out. Each email is logged
 * as a Communication on the customer and on the request or complaint.
 *
 * STAFF REPLIES go out FROM the shared mailbox with the reference in the
 * subject, so the customer's answer comes back to the same request.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { SrService } from '../servicerequests/sr.service';
import { ComplaintsService } from '../complaints/complaints.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
const AUTO_SUBJECT = /^\s*(auto(matic)?[ -]?reply|autoreply|out of (the )?office|ooo\b|away from (the )?office|undeliverable|undelivered mail|delivery status notification|mail delivery (failed|subsystem)|returned mail|delivery has failed)/i;
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

/** HTML to plain paragraphs, for the request's description. */
export function htmlToText(html: string): string {
  return String(html || '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** The customer's own words: what is above the quoted earlier message. */
export function stripQuoted(text: string): string {
  const lines = String(text || '').split('\n');
  const cut = lines.findIndex((l) => /^\s*(-{2,}\s*original message|from:\s.+|on .+ wrote:|_{5,})/i.test(l));
  return (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !/^\s*>/.test(l)).join('\n').trim();
}
/** Why an email is an automatic one, or null. */
export function autoReplyReason(subject: string, headers: Array<{ name: string; value: string }>): string | null {
  const h = new Map(headers.map((x) => [String(x.name || '').toLowerCase(), String(x.value || '')]));
  const as = h.get('auto-submitted');
  if (as && as.toLowerCase() !== 'no') return `Auto-Submitted: ${as}`;
  if (h.has('x-autoreply') || h.has('x-autorespond') || h.has('x-auto-response-suppress') && /all|oof|autoreply/i.test(h.get('x-auto-response-suppress')!)) return 'Marked as an automatic reply';
  const prec = (h.get('precedence') || '').toLowerCase();
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(prec)) return `Precedence: ${prec}`;
  if (h.has('list-id') || h.has('list-unsubscribe')) return 'From a mailing list';
  if (h.has('return-path') && /^<\s*>$/.test(h.get('return-path')!.trim())) return 'A bounce (empty Return-Path)';
  if (AUTO_SUBJECT.test(subject || '')) return 'The subject says it is an automatic reply';
  return null;
}

@Injectable()
export class InboundEmailService implements OnModuleInit {
  private readonly log = new Logger('InboundEmail');
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly maintenance: MaintenanceService,
    private readonly attachments: AttachmentsService,
    private readonly sr: SrService,
    private readonly complaints: ComplaintsService,
  ) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('inbound-email.poll', async (council) => { await this.pollAll(council); });
  }

  // ===========================================================================
  //  CONFIGURATION
  // ===========================================================================
  async config(council: string) {
    const mailboxes = await this.tenant.query(council,
      `SELECT m.id, m.address, m.purpose, m.default_type_id AS "defaultTypeId", t.name AS "defaultType", m.is_active AS "isActive",
              m.last_polled_at AS "lastPolledAt", m.last_error AS "lastError"
         FROM property.inbound_mailbox m LEFT JOIN property.sr_request_type t ON t.id=m.default_type_id ORDER BY m.address`);
    const [s] = await this.tenant.query<any>(council,
      `SELECT max_attachment_mb AS "maxAttachmentMb", blocked_extensions AS "blockedExtensions", loop_limit_per_hour AS "loopLimitPerHour" FROM property.inbound_email_settings WHERE id=1`);
    const types = await this.tenant.query(council,
      `SELECT id, name FROM property.sr_request_type WHERE is_active AND COALESCE(kind,'service')='service' AND COALESCE(location_mode,'optional') <> 'required' ORDER BY name`);
    return { mailboxes, settings: s, types };
  }

  async saveMailbox(council: string, user: string | null, dto: any) {
    const address = String(dto?.address || '').trim().toLowerCase();
    if (!dto?.id && !EMAIL.test(address)) throw new BadRequestException('Enter the shared mailbox\'s email address.');
    const purpose = dto?.purpose === 'complaints' ? 'complaints' : dto?.purpose === 'invoices' ? 'invoices' : 'requests';
    if (dto?.defaultTypeId) {
      const [t] = await this.tenant.query<any>(council, `SELECT location_mode FROM property.sr_request_type WHERE id=$1 AND is_active`, [dto.defaultTypeId]);
      if (!t) throw new BadRequestException('Choose an active request type.');
      if (t.location_mode === 'required') throw new BadRequestException('That request type needs a location, which an email may not give. Choose a type where the location is optional, such as a general enquiry.');
    } else if (purpose === 'requests' && !dto?.id) throw new BadRequestException('Choose the request type a new email starts as. Triage suggests a better one.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        if (!UUID.test(String(dto.id))) throw new NotFoundException('Mailbox not found');
        const r = await c.query(`UPDATE property.inbound_mailbox SET purpose=COALESCE($2,purpose), default_type_id=COALESCE($3,default_type_id), is_active=COALESCE($4,is_active), updated_at=now() WHERE id=$1 RETURNING id`,
          [dto.id, dto?.purpose ? purpose : null, dto?.defaultTypeId || null, typeof dto?.isActive === 'boolean' ? dto.isActive : null]);
        if (!r.rowCount) throw new NotFoundException('Mailbox not found');
        return { id: dto.id };
      }
      return (await c.query(`INSERT INTO property.inbound_mailbox (address, purpose, default_type_id) VALUES ($1,$2,$3) ON CONFLICT (address) DO UPDATE SET purpose=EXCLUDED.purpose, default_type_id=EXCLUDED.default_type_id, is_active=true RETURNING id`,
        [address, purpose, dto?.defaultTypeId || null])).rows[0];
    });
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const mb = dto?.maxAttachmentMb == null ? null : Math.round(Number(dto.maxAttachmentMb));
    if (mb != null && (!Number.isFinite(mb) || mb < 1 || mb > 15)) throw new BadRequestException('The largest attachment is between 1 and 15 MB.');
    const loop = dto?.loopLimitPerHour == null ? null : Math.round(Number(dto.loopLimitPerHour));
    if (loop != null && (!Number.isFinite(loop) || loop < 1 || loop > 200)) throw new BadRequestException('The loop limit is between 1 and 200 emails an hour.');
    const ext = Array.isArray(dto?.blockedExtensions) ? dto.blockedExtensions.map((x: any) => String(x).toLowerCase().replace(/^\./, '').trim()).filter(Boolean) : null;
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.inbound_email_settings SET max_attachment_mb=COALESCE($1,max_attachment_mb), loop_limit_per_hour=COALESCE($2,loop_limit_per_hour),
         blocked_extensions=COALESCE($3,blocked_extensions), updated_at=now() WHERE id=1`, [mb, loop, ext]));
    return this.config(council);
  }

  log_(council: string, q: any) {
    const p: any[] = []; const where = ['1=1'];
    if (q?.outcome) { p.push(String(q.outcome)); where.push(`e.outcome=$${p.length}`); }
    return this.tenant.query(council,
      `SELECT e.id, m.address AS mailbox, e.from_address AS "fromAddress", e.from_name AS "fromName", e.subject, e.received_at AS "receivedAt",
              e.outcome, e.reason, e.request_id AS "requestId", sr.reference_number AS "requestReference", e.complaint_id AS "complaintId",
              e.customer_id AS "customerId", e.attachments_kept AS "attachmentsKept", e.attachments_refused AS "attachmentsRefused", e.created_at AS "createdAt"
         FROM property.inbound_email e LEFT JOIN property.inbound_mailbox m ON m.id=e.mailbox_id LEFT JOIN property.service_request sr ON sr.id=e.request_id
        WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC LIMIT 300`, p);
  }

  // ===========================================================================
  //  READING THE MAILBOXES
  // ===========================================================================
  async pollAll(council: string) {
    const boxes = await this.tenant.query<any>(council, `SELECT * FROM property.inbound_mailbox WHERE is_active ORDER BY address`).catch(() => [] as any[]);
    const out: any[] = [];
    for (const b of boxes) out.push({ address: b.address, ...(await this.poll(council, b)) });
    return { mailboxes: out };
  }

  private async poll(council: string, box: any) {
    const counts: Record<string, number> = {};
    try {
      const upn = encodeURIComponent(box.address);
      const r = await this.email.graphFetch(council, 'GET',
        `/users/${upn}/mailFolders/inbox/messages?$filter=isRead%20eq%20false&$top=25&$select=id,internetMessageId,subject,from,receivedDateTime,body,hasAttachments,internetMessageHeaders`);
      if (r.status >= 300) throw new Error(r.json?.error?.message || `Microsoft 365 answered ${r.status}`);
      const msgs = [...(r.json?.value || [])].sort((a: any, b: any) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)));
      for (const m of msgs) {
        let outcome = 'error';
        try { outcome = await this.handle(council, box, m); }
        catch (e: any) {
          this.log.warn(`${council} ${box.address}: ${e?.message || e}`);
          await this.record(council, box, m, { outcome: 'error', reason: String(e?.message || e).slice(0, 500) }).catch(() => {});
        }
        counts[outcome] = (counts[outcome] || 0) + 1;
        await this.email.graphFetch(council, 'PATCH', `/users/${upn}/messages/${encodeURIComponent(m.id)}`, { isRead: true }).catch(() => {});
      }
      await this.tenant.query(council, `UPDATE property.inbound_mailbox SET last_polled_at=now(), last_error=NULL WHERE id=$1`, [box.id]);
      return { read: msgs.length, counts };
    } catch (e: any) {
      await this.tenant.query(council, `UPDATE property.inbound_mailbox SET last_polled_at=now(), last_error=$2 WHERE id=$1`, [box.id, String(e?.message || e).slice(0, 500)]).catch(() => {});
      return { read: 0, error: String(e?.message || e) };
    }
  }

  private async record(council: string, box: any, m: any, x: any) {
    const from = m?.from?.emailAddress || {};
    const rows = await this.tenant.query<any>(council,
      `INSERT INTO property.inbound_email (mailbox_id, graph_id, internet_message_id, from_address, from_name, subject, received_at, outcome, reason,
         customer_id, request_id, complaint_id, attachments_kept, attachments_refused)
       VALUES ($1,$2,$3,lower($4),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) ON CONFLICT (internet_message_id) DO NOTHING RETURNING id`,
      [box.id, m.id, m.internetMessageId || `graph:${m.id}`, from.address || null, from.name || null, String(m.subject || '').slice(0, 500), m.receivedDateTime || null,
       x.outcome, x.reason || null, x.customerId || null, x.requestId || null, x.complaintId || null, x.kept || 0, JSON.stringify(x.refused || [])]);
    return rows[0]?.id || null;
  }

  /** One email. Returns its outcome. */
  private async handle(council: string, box: any, m: any): Promise<string> {
    const mid = m.internetMessageId || `graph:${m.id}`;
    const [seen] = await this.tenant.query<any>(council, `SELECT outcome FROM property.inbound_email WHERE internet_message_id=$1`, [mid]);
    if (seen) return 'duplicate';
    const fromAddr = String(m?.from?.emailAddress?.address || '').trim().toLowerCase();
    const fromName = String(m?.from?.emailAddress?.name || '').trim();
    const subject = String(m.subject || '').trim();
    const auto = autoReplyReason(subject, m.internetMessageHeaders || []);
    if (auto) { await this.record(council, box, m, { outcome: 'auto_reply', reason: auto }); return 'auto_reply'; }
    if (!EMAIL.test(fromAddr)) { await this.record(council, box, m, { outcome: 'error', reason: 'No sender address.' }); return 'error'; }
    const ownBoxes = await this.tenant.query<any>(council, `SELECT 1 FROM property.inbound_mailbox WHERE lower(address)=$1`, [fromAddr]);
    const cfg = await this.email.getConfig(council).catch(() => null as any);
    if (ownBoxes.length || (cfg?.fromEmail && String(cfg.fromEmail).toLowerCase() === fromAddr) || (cfg?.senderUpn && String(cfg.senderUpn).toLowerCase() === fromAddr)) {
      await this.record(council, box, m, { outcome: 'loop', reason: 'Sent by one of the council\'s own mailboxes.' }); return 'loop';
    }
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.inbound_email_settings WHERE id=1`);
    const [recent] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.inbound_email WHERE lower(from_address)=$1 AND created_at > now() - interval '1 hour'`, [fromAddr]);
    if (recent.n >= Number(s?.loop_limit_per_hour ?? 10)) {
      await this.record(council, box, m, { outcome: 'loop', reason: `More than ${s.loop_limit_per_hour} emails from this sender in an hour.` }); return 'loop';
    }
    /* Build 46 (demo C8): the accounts payable mailbox. Every file attached
       goes into the invoice capture queue, read and waiting for an officer. */
    if (box.purpose === 'invoices') {
      let n = 0; const refused: any[] = [];
      if (m.hasAttachments) {
        const r = await this.email.graphFetch(council, 'GET', `/users/${encodeURIComponent(box.address)}/messages/${encodeURIComponent(m.id)}/attachments`);
        for (const a of r.json?.value || []) {
          if (a['@odata.type'] !== '#microsoft.graph.fileAttachment' || !a.contentBytes || a.isInline) continue;
          const buf = Buffer.from(a.contentBytes, 'base64');
          if (buf.length > 15 * 1024 * 1024) { refused.push({ name: a.name, why: 'Larger than 15 MB' }); continue; }
          await this.tenant.query(council, `INSERT INTO property.ap_capture_item (source, file_name, mime, bytes, content, from_email, subject) VALUES ('mailbox',$1,$2,$3,$4,$5,$6)`,
            [String(a.name || 'invoice').slice(0, 200), a.contentType || null, buf.length, buf, fromAddr, subject.slice(0, 300)]);
          n++;
        }
      }
      await this.record(council, box, m, { outcome: 'invoice_captured', reason: n ? `${n} file(s) to the capture queue` : 'No files attached', kept: n, refused });
      return 'invoice_captured';
    }
    const text = stripQuoted(m?.body?.contentType === 'html' ? htmlToText(m.body.content) : String(m?.body?.content || '')).slice(0, 8000);
    const customerId = await this.customerFor(council, fromAddr, fromName);

    // A reply to something already open.
    const srRef = /\[SR-?\s*([A-Z0-9][A-Z0-9-]*)\]/i.exec(subject);
    const cfRef = /\[(CF-\d+)\]/i.exec(subject);
    if (srRef) {
      const ref = srRef[1];
      const [req] = await this.tenant.query<any>(council, `SELECT id FROM property.service_request WHERE reference_number=$1 OR reference_number=$2 OR reference_number=$3 LIMIT 1`, [ref, `SR-${ref}`, ref.replace(/^SR-/i, '')]);
      if (req) {
        const files = await this.files(council, box, m, s, 'service_request', req.id);
        await this.communicate(council, [['service_request', req.id], ...(customerId ? [['customer', customerId]] as Array<[string, string]> : [])], subject, text, fromAddr, files);
        await this.record(council, box, m, { outcome: 'request_updated', customerId, requestId: req.id, kept: files.kept, refused: files.refused });
        return 'request_updated';
      }
    }
    if (cfRef) {
      const [cf] = await this.tenant.query<any>(council, `SELECT id FROM property.complaint WHERE upper(reference_number)=upper($1)`, [cfRef[1]]);
      if (cf) {
        const files = await this.files(council, box, m, s, 'complaint', cf.id);
        await this.communicate(council, [['complaint', cf.id], ...(customerId ? [['customer', customerId]] as Array<[string, string]> : [])], subject, text, fromAddr, files);
        await this.record(council, box, m, { outcome: 'complaint_updated', customerId, complaintId: cf.id, kept: files.kept, refused: files.refused });
        return 'complaint_updated';
      }
    }

    if (box.purpose === 'complaints') {
      const c: any = await this.complaints.create(council, null, { subject: subject.slice(0, 200) || 'Complaint by email', description: text || subject, customerId, contactName: fromName || null, contactEmail: fromAddr },
        { lodgedBy: 'staff', channel: 'email', customerId });
      const cid = c?.id;
      const files = cid ? await this.files(council, box, m, s, 'complaint', cid) : { kept: 0, refused: [] as any[] };
      if (cid) await this.communicate(council, [['complaint', cid], ...(customerId ? [['customer', customerId]] as Array<[string, string]> : [])], subject, text, fromAddr, files);
      await this.record(council, box, m, { outcome: 'complaint_created', customerId, complaintId: cid, kept: files.kept, refused: files.refused });
      return 'complaint_created';
    }

    if (!box.default_type_id) throw new Error('The mailbox has no default request type.');
    const res: any = await this.sr.saveRequest(council, null, {
      typeId: box.default_type_id, customerId, description: [subject, text].filter(Boolean).join('\n\n').slice(0, 8000) || 'Email with no text', isDraft: false,
    });
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.service_request SET channel='email' WHERE id=$1`, [res.id]));
    const files = await this.files(council, box, m, s, 'service_request', res.id);
    await this.communicate(council, [['service_request', res.id], ...(customerId ? [['customer', customerId]] as Array<[string, string]> : [])], subject, text, fromAddr, files);
    await this.record(council, box, m, { outcome: 'request_created', customerId, requestId: res.id, kept: files.kept, refused: files.refused });
    return 'request_created';
  }

  /** The sender in the customer register, by email. A new customer when
   *  nobody has the address; two with it, the oldest, as the counter would. */
  private async customerFor(council: string, address: string, name: string): Promise<string> {
    const [c] = await this.tenant.query<any>(council,
      `SELECT c.id FROM property.customer c WHERE c.erased_at IS NULL AND c.merged_into_id IS NULL
          AND (lower(c.email)=$1 OR EXISTS (SELECT 1 FROM property.customer_contact k WHERE k.customer_id=c.id AND lower(k.email)=$1))
        ORDER BY c.created_at LIMIT 1`, [address]);
    if (c) return c.id;
    const clean = name.replace(/["<>]/g, '').trim();
    const parts = clean && !clean.includes('@') ? clean.split(/\s+/) : [];
    const first = parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0] || null;
    const last = parts.length > 1 ? parts[parts.length - 1] : null;
    const full = clean && !clean.includes('@') ? clean : address;
    return (await this.tenant.withUser(council, null, (x) => x.query(
      `INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person',$1,$2,$3,$4) RETURNING id`, [first, last, full, address]))).rows[0].id;
  }

  /** The attachments that pass the council's rules, filed on the record. */
  private async files(council: string, box: any, m: any, s: any, entity: string, recordId: string) {
    const refused: Array<{ name: string; why: string }> = [];
    let kept = 0;
    if (!m.hasAttachments) return { kept, refused };
    const r = await this.email.graphFetch(council, 'GET', `/users/${encodeURIComponent(box.address)}/messages/${encodeURIComponent(m.id)}/attachments`);
    const max = Number(s?.max_attachment_mb ?? 10) * 1024 * 1024;
    const blocked = new Set<string>((s?.blocked_extensions || []).map((x: string) => x.toLowerCase()));
    for (const a of r.json?.value || []) {
      const name = String(a.name || 'attachment');
      if (a['@odata.type'] !== '#microsoft.graph.fileAttachment' || !a.contentBytes) { refused.push({ name, why: 'Not a file' }); continue; }
      if (a.isInline) continue;
      const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] || '').toLowerCase();
      if (blocked.has(ext)) { refused.push({ name, why: `A blocked file type (.${ext})` }); continue; }
      const size = Number(a.size) || Buffer.from(a.contentBytes, 'base64').length;
      if (size > max) { refused.push({ name, why: `Larger than ${s.max_attachment_mb} MB` }); continue; }
      try {
        await this.attachments.upload(council, null, { entityCode: entity, recordId, fileName: name, contentType: a.contentType || 'application/octet-stream', dataBase64: a.contentBytes, docType: 'correspondence' });
        kept++;
      } catch (e: any) { refused.push({ name, why: String(e?.message || e).slice(0, 120) }); }
    }
    return { kept, refused };
  }

  private async communicate(council: string, targets: Array<[string, string]>, subject: string, text: string, from: string, files: { kept: number; refused: any[] }) {
    const note = files.refused.length ? `\n\nNot kept: ${files.refused.map((f: any) => `${f.name} (${f.why})`).join('; ')}.` : '';
    const body = `From ${from}.${files.kept ? ` ${files.kept} attachment${files.kept === 1 ? '' : 's'} filed.` : ''}\n\n${text}${note}`.slice(0, 10000);
    await this.tenant.withUser(council, null, async (c) => {
      for (const [entity, id] of targets) {
        await c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at) VALUES ($1,$2,'email','inbound',$3,$4,now())`,
          [entity, id, subject.slice(0, 300) || '(no subject)', body]);
      }
    });
  }

  // ===========================================================================
  //  REPLYING FROM THE SHARED MAILBOX
  // ===========================================================================
  async reply(council: string, user: string | null, requestId: string, dto: any) {
    if (!UUID.test(String(requestId))) throw new NotFoundException('Request not found');
    const message = String(dto?.message || '').trim();
    if (!message) throw new BadRequestException('Write the reply.');
    const [r] = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS ref, sr.customer_id, c.email, t.name AS type FROM property.service_request sr
         LEFT JOIN property.customer c ON c.id=sr.customer_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1`, [requestId]);
    if (!r) throw new NotFoundException('Request not found');
    if (!r.email) throw new BadRequestException('The customer has no email address.');
    const [box] = await this.tenant.query<any>(council,
      `SELECT m.address FROM property.inbound_mailbox m WHERE m.is_active AND (m.id IN (SELECT mailbox_id FROM property.inbound_email WHERE request_id=$1) OR m.purpose='requests')
        ORDER BY (m.id IN (SELECT mailbox_id FROM property.inbound_email WHERE request_id=$1)) DESC, m.address LIMIT 1`, [requestId]);
    if (!box) throw new BadRequestException('No shared mailbox is set up to reply from.');
    const tag = /^SR-/i.test(r.ref) ? r.ref : `SR-${r.ref}`;
    const subject = `Re: [${tag}] ${r.type || 'Your request'}`;
    const html = message.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') + `<p style="color:#666;font-size:12px">Please keep [${esc(tag)}] in the subject if you reply.</p>`;
    const res = await this.email.graphFetch(council, 'POST', `/users/${encodeURIComponent(box.address)}/sendMail`,
      { message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: [{ emailAddress: { address: r.email } }] }, saveToSentItems: true });
    if (res.status >= 300) throw new BadRequestException(`Microsoft 365 did not send it: ${res.json?.error?.message || res.status}.`);
    await this.tenant.withUser(council, user, async (c) => {
      for (const [entity, id] of [['service_request', r.id], ['customer', r.customer_id]] as Array<[string, string]>) {
        await c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by) VALUES ($1,$2,'email','outbound',$3,$4,now(),$5)`,
          [entity, id, subject, `Sent from ${box.address} to ${r.email}.\n\n${message}`, user]);
      }
    });
    return { ok: true, from: box.address, to: r.email, subject };
  }
}
