import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { buildPdf, Block } from '../common/pdf';
import { htmlToBlocks } from '../common/html-print';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { assertConfiguredUrl } from '../common/http-client';
import { secrets } from '../identity/secret-store';
import { SIGNING_TOKEN } from './signing-secret';
import { checkStrokes, deviceOf, sha256, strokesToPng } from './signature-png';

/* =============================================================================
 * DIGITAL SIGNATURES (FRM-05, build 45; migration 0507)
 *
 * A document generated from a record (a letter template, such as the hall hire
 * agreement on a venue booking) is sent for signature to its parties in order:
 * a resident signs in the app, an officer in the staff screens, anybody else
 * from a one-person link. Each signs by drawing or typing, and agrees to sign.
 *
 * WHAT IS RECORDED. For every signature: the signer's name, the date and time,
 * the IP address, the device, the method, the picture of a drawn signature,
 * and a hash. The hashes are a chain: the first starts from the SHA-256 of the
 * document as generated, and each signature's hash covers the one before it,
 * so changing the document, a signature or the order afterwards breaks every
 * hash after it. Verify recomputes the chain.
 *
 * WHEN THE LAST PARTY SIGNS the signed copy is built: the document, a page of
 * signatures, and a certificate page listing every party with the evidence and
 * the hashes. It is attached to the record it came from, which is what files
 * it to the EDRMS (Content Manager) with the record's metadata, exactly as any
 * other document on that record.
 *
 * DOCUSIGN AND ADOBE ACROBAT SIGN. Off until configured. With one switched on
 * the document goes to that service instead, the parties sign there, and the
 * completed document it returns is filed the same way. The screen says which.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 500) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const when = (d: any) => (d ? new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '');
export type PartyIn = { kind: 'customer' | 'staff' | 'email'; role: string; customerId?: string; userId?: string; name?: string; email?: string };
export type Who = { kind: 'customer' | 'staff' | 'token'; id: string; ip?: string | null; ua?: string | null };
export function signBase() { return String(process.env.PUBLIC_API_URL || process.env.LGERP_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''); }

@Injectable()
export class SigningService implements OnModuleInit {
  private readonly log = new Logger('Signing');
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    private readonly attachments: AttachmentsService,
    @Optional() private readonly maintenance?: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('signing.tick', async (council) => {
      await this.sendReminders(council).catch((e) => this.log.warn(`signing reminders ${council}: ${e?.message || e}`));
      await this.pollProvider(council).catch((e) => this.log.warn(`signing provider ${council}: ${e?.message || e}`));
    });
  }

  // ===========================================================================
  //  SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_settings WHERE id=1`);
    const ready = s.provider === 'native' || !!(s.base_url && s.account_id && s.access_token);
    return {
      provider: s.provider, baseUrl: s.base_url, accountId: s.account_id, tokenSet: !!s.access_token, reminderDays: s.reminder_days, maxReminders: s.max_reminders,
      expireDays: s.expire_days, edrmsDocType: s.edrms_doc_type, ready,
      mode: s.provider === 'native' ? 'Signatures are captured here: in the app, on the staff screens and from a one-person link. No outside service is used.'
        : ready ? `Documents go to ${s.provider === 'docusign' ? 'DocuSign' : 'Adobe Acrobat Sign'} for signature, and the completed document comes back here to be filed.`
        : `${s.provider === 'docusign' ? 'DocuSign' : 'Adobe Acrobat Sign'} is chosen but not fully set up, so nothing can be sent yet. Add its address, account and access token.`,
    };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const provider = ['native', 'docusign', 'adobe'].includes(dto?.provider) ? dto.provider : null;
    if (dto?.baseUrl) await assertConfiguredUrl(String(dto.baseUrl), 'Signing service', { requireHttps: true, when: 'saving' });
    const token = dto?.accessToken ? await secrets.seal(this.tenant, council, SIGNING_TOKEN(council), String(dto.accessToken).slice(0, 4000)) : null;
    const int = (v: any, lo: number, hi: number) => (v === undefined || v === null || v === '' ? null : Math.max(lo, Math.min(hi, Math.round(Number(v)) || lo)));
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.sign_settings SET provider=COALESCE($1,provider), base_url=CASE WHEN $2::text IS NULL THEN base_url ELSE NULLIF($2,'') END,
         account_id=CASE WHEN $3::text IS NULL THEN account_id ELSE NULLIF($3,'') END, access_token=COALESCE($4,access_token),
         reminder_days=COALESCE($5,reminder_days), max_reminders=COALESCE($6,max_reminders), expire_days=COALESCE($7,expire_days),
         edrms_doc_type=COALESCE(NULLIF($8,''),edrms_doc_type), updated_at=now() WHERE id=1`,
      [provider, dto?.baseUrl === undefined ? null : String(dto.baseUrl || ''), dto?.accountId === undefined ? null : String(dto.accountId || ''), token,
       int(dto?.reminderDays, 1, 30), int(dto?.maxReminders, 0, 10), int(dto?.expireDays, 1, 365), txt(dto?.edrmsDocType, 60)]));
    return this.settings(council);
  }

  // ===========================================================================
  //  SENDING A DOCUMENT FOR SIGNATURE
  // ===========================================================================
  async create(council: string, user: string | null, input: { title: string; html: string; entityCode?: string | null; recordId?: string | null; customerId?: string | null; parties: PartyIn[]; letterSentId?: string | null }) {
    const title = txt(input.title, 200); if (!title) throw new BadRequestException('The document needs a title.');
    if (!input.parties?.length) throw new BadRequestException('Name at least one person to sign.');
    if (input.parties.length > 10) throw new BadRequestException('At most ten people can sign one document.');
    const parties: Array<PartyIn & { name: string; email: string | null }> = [];
    for (const p of input.parties) {
      const role = txt(p.role, 80) || 'Signer';
      if (p.kind === 'customer') {
        if (!UUID.test(String(p.customerId))) throw new BadRequestException(`${role}: choose the resident who signs.`);
        const [c] = await this.tenant.query<any>(council, `SELECT full_name, email FROM property.customer WHERE id=$1 AND erased_at IS NULL`, [p.customerId]);
        if (!c) throw new BadRequestException(`${role}: that resident was not found.`);
        parties.push({ ...p, role, name: c.full_name, email: c.email || null });
      } else if (p.kind === 'staff') {
        if (!UUID.test(String(p.userId))) throw new BadRequestException(`${role}: choose the officer who signs.`);
        const [u] = await this.tenant.query<any>(council, `SELECT display_name, email FROM platform.app_user WHERE id=$1 AND is_active`, [p.userId]);
        if (!u) throw new BadRequestException(`${role}: that officer was not found.`);
        parties.push({ ...p, role, name: u.display_name, email: u.email || null });
      } else {
        const name = txt(p.name, 160); const email = txt(p.email, 200);
        if (!name || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException(`${role}: give the signer's name and email address.`);
        parties.push({ ...p, kind: 'email', role, name, email });
      }
    }
    const st = await this.settings(council);
    if (!st.ready) throw new BadRequestException(st.mode);
    const html = String(input.html || '');
    let pdf: Buffer;
    try { pdf = buildPdf(htmlToBlocks(html), { title, author: 'iConciergeCRM', masthead: null, footer: title }); }
    catch (e: any) { throw new BadRequestException(`The document could not be turned into a PDF: ${e?.message || e}`); }
    const docHash = sha256(pdf);
    const [cfg] = await this.tenant.query<any>(council, `SELECT expire_days FROM property.sign_settings WHERE id=1`);
    const out = await this.tenant.withUser(council, user, async (c) => {
      const ref = `SIG-${String((await c.query(`SELECT nextval('meta.seq_sign_request') AS n`)).rows[0].n).padStart(5, '0')}`;
      const r = await c.query(`INSERT INTO property.sign_request (reference, title, entity_code, record_id, customer_id, document_html, document_pdf, document_hash, provider, expires_on, letter_sent_id, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, current_date + $10::int, $11, $12) RETURNING id`,
        [ref, title, input.entityCode || null, input.recordId || null, input.customerId || null, html, pdf, docHash, st.provider, cfg.expire_days, input.letterSentId || null, user]);
      const id = r.rows[0].id as string;
      let seq = 0;
      for (const p of parties) {
        seq += 1;
        await c.query(`INSERT INTO property.sign_party (request_id, seq, role, kind, customer_id, user_id, name, email, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, seq, p.role, p.kind, p.kind === 'customer' ? p.customerId : null, p.kind === 'staff' ? p.userId : null, p.name, p.email, seq === 1 && st.provider === 'native' ? 'current' : 'waiting']);
      }
      await c.query(`INSERT INTO property.sign_event (request_id, event, detail) VALUES ($1,'created',$2)`, [id, `${parties.length} to sign, in order. Document SHA-256 ${docHash}.`]);
      return { id, reference: ref };
    });
    if (st.provider === 'native') await this.notifyCurrent(council, out.id);
    else await this.sendToProvider(council, out.id);
    return { ...out, documentHash: docHash, provider: st.provider };
  }

  private async event(council: string, requestId: string, event: string, detail: string | null, partyId: string | null = null, ip: string | null = null) {
    await this.tenant.withUser(council, null, (c) => c.query(`INSERT INTO property.sign_event (request_id, party_id, event, detail, ip) VALUES ($1,$2,$3,$4,$5)`, [requestId, partyId, event, detail, ip]));
  }

  /** Tell whoever signs next. */
  private async notifyCurrent(council: string, requestId: string, reminder = false) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.*, r.title, r.reference FROM property.sign_party p JOIN property.sign_request r ON r.id=p.request_id WHERE p.request_id=$1 AND p.status='current'`, [requestId]);
    if (!p) return;
    const pre = reminder ? 'Reminder: ' : '';
    if (p.kind === 'customer') {
      await this.notifications.notifyCustomer(council, { customerId: p.customer_id, title: `${pre}Please sign ${p.title}`, body: `${p.reference} is ready for you to sign in the app, under Documents to sign.`,
        categoryCode: 'service_updates', moduleCode: 'signing', linkScreen: 'Signing', linkParams: { id: requestId } } as any).catch(() => null);
    } else if (p.kind === 'staff') {
      await this.tenant.query(council, `INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'signing',$2,$3,'sign_request',$4)`,
        [p.user_id, `${pre}Please sign ${p.title}`, `${p.reference} is waiting for your signature in My Workspace, Documents to Sign.`, requestId]).catch(() => undefined);
    } else if (p.email) {
      const link = `${signBase()}/api/public/sign/${encodeURIComponent(council)}/${p.token}`;
      const r: any = await this.email.send(council, { to: p.email, subject: `${pre}Please sign: ${p.title}`, html: `<p>Hello ${esc(p.name)}</p><p>${esc(p.title)} (${esc(p.reference)}) is ready for you to sign as ${esc(p.role)}.</p><p><a href="${esc(link)}">Read and sign the document</a></p><p>The link is yours alone. If you were not expecting this, you can ignore it.</p>` },
        { logComms: false }).catch((e: any) => ({ sent: false, reason: String(e?.message || e) }));
      if (!r?.sent) await this.event(council, requestId, 'not_sent', `The email to ${p.role} was not sent: ${r?.reason || 'unknown'}`, p.id);
    }
    await this.event(council, requestId, reminder ? 'reminded' : 'sent', `${p.role} (${p.name}) was asked to sign.`, p.id);
  }

  // ===========================================================================
  //  SIGNING
  // ===========================================================================
  private async partyFor(council: string, requestId: string, who: Who) {
    if (!UUID.test(requestId)) throw new NotFoundException('That document was not found.');
    const rows = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE request_id=$1 ORDER BY seq`, [requestId]);
    const mine = rows.find((p) => (who.kind === 'customer' && p.customer_id === who.id) || (who.kind === 'staff' && p.user_id === who.id) || (who.kind === 'token' && p.token === who.id));
    return { rows, mine };
  }

  async sign(council: string, requestId: string, who: Who, dto: any) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE id=$1`, [requestId]);
    if (!r) throw new NotFoundException('That document was not found.');
    const { rows, mine } = await this.partyFor(council, requestId, who);
    if (!mine) throw new NotFoundException('That document was not found.');
    if (r.status !== 'out') throw new BadRequestException(r.status === 'completed' ? 'This document has been signed by everyone.' : `This document is ${r.status}, so it can no longer be signed.`);
    if (r.provider !== 'native') throw new BadRequestException('This document is being signed through the signing service named on it. Use the link that service sent.');
    if (mine.status === 'signed') throw new BadRequestException('You have already signed this document.');
    if (mine.status !== 'current') throw new BadRequestException(`It is not your turn to sign yet: ${rows.filter((p) => p.seq < mine.seq && p.status !== 'signed').map((p) => p.role).join(', ')} sign first.`);
    if (r.expires_on && String(r.expires_on).slice(0, 10) < new Date().toISOString().slice(0, 10)) throw new BadRequestException('This document has expired. Ask the council to send it again.');
    if (dto?.agree !== true) throw new BadRequestException('Tick to agree that this is your signature and that you agree to the document.');
    const method = dto?.method === 'typed' ? 'typed' : 'drawn';
    let png: Buffer | null = null; let typed: string | null = null;
    if (method === 'drawn') {
      const bad = checkStrokes(dto?.strokes, dto?.width, dto?.height); if (bad) throw new BadRequestException(bad);
      png = strokesToPng(dto.strokes, Number(dto.width), Number(dto.height));
    } else {
      typed = txt(dto?.typedName, 160);
      if (!typed || typed.length < 2) throw new BadRequestException('Type your full name to sign.');
    }
    const signedAt = new Date();
    const prev = rows.filter((p) => p.status === 'signed').sort((a, b) => a.seq - b.seq).pop()?.signature_hash || r.document_hash;
    const ip = txt(who.ip, 80); const device = deviceOf(who.ua);
    const hash = this.chain(prev, mine, mine.name, signedAt, method, png ? sha256(png) : sha256(typed || ''), ip, device);
    const next = rows.find((p) => p.seq > mine.seq && p.status === 'waiting');
    await this.tenant.withUser(council, who.kind === 'staff' ? who.id : null, async (c) => {
      const u = await c.query(`UPDATE property.sign_party SET status='signed', signed_at=$2, method=$3, typed_name=$4, signature_png=$5, ip=$6, device=$7, signature_hash=$8
          WHERE id=$1 AND status='current' RETURNING id`, [mine.id, signedAt, method, typed, png, ip, device, hash]);
      if (!u.rowCount) throw new BadRequestException('This signature was already recorded.');
      if (next) await c.query(`UPDATE property.sign_party SET status='current' WHERE id=$1`, [next.id]);
    });
    await this.event(council, requestId, 'signed', `${mine.role} (${mine.name}) signed by ${method === 'drawn' ? 'drawing' : 'typing'} their signature. Hash ${hash}.`, mine.id, ip);
    if (next) { await this.notifyCurrent(council, requestId); return { ok: true, completed: false, next: next.role }; }
    const done = await this.complete(council, requestId);
    return { ok: true, completed: true, signedHash: done.signedHash, attachmentId: done.attachmentId };
  }

  private chain(prev: string, party: any, name: string, at: Date, method: string, mark: string, ip: string | null, device: string | null) {
    return sha256([prev, party.id, party.seq, party.role, name, at.toISOString(), method, mark, ip || '', device || ''].join('|'));
  }

  async decline(council: string, requestId: string, who: Who, reason: any) {
    const { mine } = await this.partyFor(council, requestId, who);
    if (!mine) throw new NotFoundException('That document was not found.');
    const [r] = await this.tenant.query<any>(council, `SELECT status, created_by, reference, title FROM property.sign_request WHERE id=$1`, [requestId]);
    if (r.status !== 'out' || mine.status !== 'current') throw new BadRequestException('This document is not waiting for your signature.');
    const why = txt(reason, 1000); if (!why) throw new BadRequestException('Say why you are not signing, so the council can sort it out.');
    await this.tenant.withUser(council, who.kind === 'staff' ? who.id : null, async (c) => {
      await c.query(`UPDATE property.sign_party SET status='declined', decline_reason=$2 WHERE id=$1`, [mine.id, why]);
      await c.query(`UPDATE property.sign_request SET status='declined' WHERE id=$1`, [requestId]);
    });
    await this.event(council, requestId, 'declined', `${mine.role} (${mine.name}) declined: ${why}`, mine.id, txt(who.ip, 80));
    if (r.created_by) await this.tenant.query(council, `INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'signing',$2,$3,'sign_request',$4)`,
      [r.created_by, `${r.reference} was declined`, `${mine.role} did not sign ${r.title}: ${why}`, requestId]).catch(() => undefined);
    return { ok: true, status: 'declined' };
  }

  /** Build the signed copy and file it. */
  private async complete(council: string, requestId: string, providerPdf?: Buffer) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE id=$1`, [requestId]);
    const parties = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE request_id=$1 ORDER BY seq`, [requestId]);
    let pdf: Buffer;
    if (providerPdf) pdf = providerPdf;
    else {
      const blocks: Block[] = [...htmlToBlocks(r.document_html), { kind: 'pagebreak' }, { kind: 'heading', level: 2, text: 'Signatures' }];
      for (const p of parties) {
        blocks.push({ kind: 'para', runs: [{ text: `${p.role}: `, style: 'bold' }, { text: p.name }] });
        if (p.signature_png) blocks.push({ kind: 'image', png: p.signature_png, widthPt: 180 });
        else if (p.typed_name) blocks.push({ kind: 'para', runs: [{ text: p.typed_name, style: 'italic' }, { text: ' (typed signature)' }] });
        blocks.push({ kind: 'para', runs: [{ text: `Signed ${when(p.signed_at)}` }] }, { kind: 'rule' });
      }
      blocks.push({ kind: 'pagebreak' }, { kind: 'heading', level: 2, text: 'Signature certificate' },
        { kind: 'table', rows: [
          [[{ text: 'Reference' }], [{ text: r.reference }]], [[{ text: 'Document' }], [{ text: r.title }]],
          [[{ text: 'Document as generated, SHA-256' }], [{ text: r.document_hash }]], [[{ text: 'Sent for signature' }], [{ text: when(r.created_at) }]],
          [[{ text: 'Completed' }], [{ text: when(new Date()) }]], [[{ text: 'Signed through' }], [{ text: 'iConciergeCRM' }]],
        ] },
        { kind: 'spacer', height: 8 },
        { kind: 'table', head: ['Party', 'Name', 'Signed', 'Method', 'IP address', 'Device', 'Signature hash (SHA-256)'],
          rows: parties.map((p) => [[{ text: p.role }], [{ text: p.name }], [{ text: when(p.signed_at) }], [{ text: p.method === 'typed' ? 'Typed' : 'Drawn' }], [{ text: p.ip || '' }], [{ text: p.device || '' }], [{ text: p.signature_hash || '' }]]) },
        { kind: 'para', runs: [{ text: 'Each signature hash covers the document hash or the signature before it, with the signer, the time, the method, the signature, the IP address and the device. Changing the document or any signature after signing changes every hash after it. Verify in iConciergeCRM recomputes them.' }] });
      pdf = buildPdf(blocks, { title: `${r.title} (signed)`, author: 'iConciergeCRM', masthead: null, footer: `${r.reference} signed` });
    }
    const signedHash = sha256(pdf);
    const [cfg] = await this.tenant.query<any>(council, `SELECT edrms_doc_type FROM property.sign_settings WHERE id=1`);
    let attachmentId: string | null = null;
    if (!r.entity_code || !r.record_id) await this.event(council, requestId, 'not_filed', 'This document was not sent from a record, so the signed copy is kept here only.');
    else try {
      const att: any = await this.attachments.upload(council, r.created_by || null, {
        entityCode: r.entity_code, recordId: r.record_id, fileName: `${r.reference} ${r.title} signed.pdf`.replace(/[^\w .()-]/g, '_'),
        contentType: 'application/pdf', dataBase64: pdf.toString('base64'), docType: cfg?.edrms_doc_type || 'signed_agreement',
      });
      attachmentId = att?.id || null;
    } catch (e: any) { await this.event(council, requestId, 'not_filed', `The signed copy could not be filed on the record: ${e?.message || e}`); }
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET status='completed', completed_at=now(), signed_pdf=$2, signed_hash=$3, attachment_id=$4 WHERE id=$1`,
      [requestId, pdf, signedHash, attachmentId]));
    await this.event(council, requestId, 'completed', `Signed by everyone. Signed copy SHA-256 ${signedHash}.`);
    if (attachmentId) await this.event(council, requestId, 'filed', `Filed on the record as a ${cfg?.edrms_doc_type || 'signed agreement'}, which captures it to the EDRMS with the record.`);
    for (const p of parties.filter((x) => x.kind === 'customer')) {
      await this.notifications.notifyCustomer(council, { customerId: p.customer_id, title: `${r.title} is signed`, body: `Everyone has signed ${r.reference}. Your copy is in the app, under Documents to sign.`,
        categoryCode: 'service_updates', moduleCode: 'signing', linkScreen: 'Signing', linkParams: { id: requestId } } as any).catch(() => null);
    }
    return { signedHash, attachmentId };
  }

  /** Recompute every hash and say whether anything has changed since signing. */
  async verify(council: string, requestId: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE id=$1`, [requestId]);
    if (!r) throw new NotFoundException('That document was not found.');
    const parties = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE request_id=$1 ORDER BY seq`, [requestId]);
    const problems: string[] = [];
    if (sha256(r.document_pdf) !== r.document_hash) problems.push('The document is not the document that was sent for signature.');
    let prev = r.document_hash;
    for (const p of parties.filter((x) => x.status === 'signed' && x.method !== 'provider')) {
      const h = this.chain(prev, p, p.name, new Date(p.signed_at), p.method, p.signature_png ? sha256(p.signature_png) : sha256(p.typed_name || ''), p.ip, p.device);
      if (h !== p.signature_hash) problems.push(`The signature of ${p.role} does not match what was recorded when they signed.`);
      prev = p.signature_hash;
    }
    if (r.signed_pdf && sha256(r.signed_pdf) !== r.signed_hash) problems.push('The signed copy has changed since it was made.');
    return { valid: problems.length === 0, problems, documentHash: r.document_hash, signedHash: r.signed_hash };
  }

  async cancel(council: string, user: string | null, requestId: string, reason: any) {
    const why = txt(reason, 1000); if (!why) throw new BadRequestException('Say why the document is withdrawn.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sign_request SET status='cancelled', cancelled_reason=$2 WHERE id=$1 AND status='out' RETURNING id`, [requestId, why]));
    if (!r.rowCount) throw new BadRequestException('Only a document still out for signature can be withdrawn.');
    await this.event(council, requestId, 'cancelled', why);
    return { ok: true };
  }

  async remind(council: string, requestId: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT status, provider FROM property.sign_request WHERE id=$1`, [requestId]);
    if (r?.status !== 'out' || r.provider !== 'native') throw new BadRequestException('Only a document still out for signature here can be reminded.');
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_party SET reminded_at=now(), reminder_count=reminder_count+1 WHERE request_id=$1 AND status='current'`, [requestId]));
    await this.notifyCurrent(council, requestId, true);
    return { ok: true };
  }

  async sendReminders(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT reminder_days, max_reminders FROM property.sign_settings WHERE id=1`);
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET status='expired' WHERE status='out' AND expires_on < current_date`));
    if (!s?.max_reminders) return { reminded: 0 };
    const due = await this.tenant.query<any>(council,
      `SELECT p.request_id FROM property.sign_party p JOIN property.sign_request r ON r.id=p.request_id
        WHERE r.status='out' AND r.provider='native' AND p.status='current' AND p.reminder_count < $1
          AND coalesce(p.reminded_at, (SELECT max(at) FROM property.sign_event e WHERE e.request_id=r.id AND e.event IN ('sent','signed'))) < now() - make_interval(days => $2)`,
      [s.max_reminders, s.reminder_days]);
    for (const d of due) await this.remind(council, d.request_id).catch(() => null);
    return { reminded: due.length };
  }

  // ===========================================================================
  //  READING
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const args: any[] = []; const w: string[] = [];
    if (['out', 'completed', 'declined', 'cancelled', 'expired'].includes(q?.status)) { args.push(q.status); w.push(`r.status=$${args.length}`); }
    if (q?.entity && q?.recordId && UUID.test(q.recordId)) { args.push(q.entity, q.recordId); w.push(`r.entity_code=$${args.length - 1} AND r.record_id=$${args.length}`); }
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.entity_code AS "entityCode", r.record_id AS "recordId", r.status, r.provider, r.created_at AS "createdAt", r.completed_at AS "completedAt", r.expires_on AS "expiresOn",
              (SELECT string_agg(p.role || ': ' || p.status, ', ' ORDER BY p.seq) FROM property.sign_party p WHERE p.request_id=r.id) AS parties,
              (SELECT p.role FROM property.sign_party p WHERE p.request_id=r.id AND p.status='current') AS "waitingOn"
         FROM property.sign_request r ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY r.created_at DESC LIMIT 1000`, args);
  }

  async mineToSign(council: string, userId: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.created_at AS "createdAt", p.role, p.status
         FROM property.sign_party p JOIN property.sign_request r ON r.id=p.request_id
        WHERE p.user_id=$1 AND (p.status='current' AND r.status='out' OR p.status='signed') ORDER BY (p.status='current') DESC, r.created_at DESC LIMIT 200`, [userId]);
  }

  async detail(council: string, requestId: string, opts: { staff?: boolean } = {}) {
    if (!UUID.test(requestId)) throw new NotFoundException('That document was not found.');
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE id=$1`, [requestId]);
    if (!r) throw new NotFoundException('That document was not found.');
    const parties = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE request_id=$1 ORDER BY seq`, [requestId]);
    const events = opts.staff ? await this.tenant.query(council, `SELECT event, detail, ip, at FROM property.sign_event WHERE request_id=$1 ORDER BY at`, [requestId]) : [];
    return {
      id: r.id, reference: r.reference, title: r.title, entityCode: r.entity_code, recordId: r.record_id, status: r.status, provider: r.provider, providerStatus: r.provider_status, providerError: r.provider_error,
      documentHash: r.document_hash, signedHash: r.signed_hash, createdAt: r.created_at, completedAt: r.completed_at, expiresOn: r.expires_on, attachmentId: r.attachment_id, cancelledReason: r.cancelled_reason,
      parties: parties.map((p) => ({ id: p.id, seq: p.seq, role: p.role, kind: p.kind, userId: p.user_id, status: p.status, signedAt: p.signed_at, method: p.method,
        name: opts.staff || p.kind === 'staff' ? p.name : null, ...(opts.staff ? { email: p.email, ip: p.ip, device: p.device, signatureHash: p.signature_hash, declineReason: p.decline_reason, reminders: p.reminder_count } : {}) })),
      events,
    };
  }

  async documentFile(council: string, requestId: string, which: 'original' | 'signed') {
    const [r] = await this.tenant.query<any>(council, `SELECT reference, title, document_pdf, signed_pdf FROM property.sign_request WHERE id=$1`, [requestId]);
    if (!r) throw new NotFoundException('That document was not found.');
    const buf: Buffer | null = which === 'signed' ? r.signed_pdf : r.document_pdf;
    if (!buf) throw new NotFoundException('The signed copy is made once everyone has signed.');
    return { filename: `${r.reference} ${r.title}${which === 'signed' ? ' signed' : ''}.pdf`.replace(/[^\w .()-]/g, '_'), contentType: 'application/pdf', contentBase64: buf.toString('base64') };
  }

  async staffList(council: string) { return this.tenant.query(council, `SELECT id, display_name AS name FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY display_name LIMIT 2000`); }

  // ---- The portal: a resident's own documents ----------------------------------
  async portalList(council: string, customerId: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.status, r.created_at AS "createdAt", r.completed_at AS "completedAt", p.role, p.status AS "myStatus"
         FROM property.sign_party p JOIN property.sign_request r ON r.id=p.request_id
        WHERE p.customer_id=$1 ORDER BY (p.status='current' AND r.status='out') DESC, r.created_at DESC LIMIT 100`, [customerId]);
  }

  async portalDetail(council: string, customerId: string, requestId: string) {
    const { mine } = await this.partyFor(council, requestId, { kind: 'customer', id: customerId });
    if (!mine) throw new NotFoundException('That document was not found.');
    const d = await this.detail(council, requestId);
    const file = await this.documentFile(council, requestId, d.status === 'completed' ? 'signed' : 'original');
    await this.event(council, requestId, 'viewed', `${mine.role} opened the document in the app.`, mine.id);
    return { ...d, documentHash: d.documentHash, signedHash: d.signedHash, myRole: mine.role, myStatus: mine.status, document: file };
  }

  // ---- A one-person link -----------------------------------------------------------
  async byToken(council: string, token: string) {
    if (!UUID.test(token)) throw new NotFoundException('This signing link is not right.');
    const [p] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE token=$1 AND kind='email'`, [token]);
    if (!p) throw new NotFoundException('This signing link is not right.');
    const d = await this.detail(council, p.request_id);
    const file = await this.documentFile(council, p.request_id, 'original');
    return { requestId: p.request_id, title: d.title, reference: d.reference, status: d.status, role: p.role, name: p.name, myStatus: p.status, document: file };
  }

  // ===========================================================================
  //  DOCUSIGN AND ADOBE ACROBAT SIGN
  // ===========================================================================
  private async providerFetch(council: string, s: any, method: string, path: string, body?: any, raw = false): Promise<any> {
    const gate = await outboundGateFor(council, 'signing', s.base_url);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: s.base_url, summary: path }); throw new Error(gate.reason); }
    await assertConfiguredUrl(s.base_url, 'Signing service', { requireHttps: true });
    const token = await secrets.readOrNull(this.tenant, council, SIGNING_TOKEN(council), s.access_token);
    if (!token) throw new Error('The signing service access token could not be read. Enter it again in the signing settings.');
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${String(s.base_url).replace(/\/+$/, '')}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/pdf' : 'application/json', ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined, signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`The signing service answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    if (raw) return Buffer.from(await res.arrayBuffer());
    const t = await res.text(); return t ? JSON.parse(t) : {};
  }

  private async sendToProvider(council: string, requestId: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_settings WHERE id=1`);
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE id=$1`, [requestId]);
    const parties = await this.tenant.query<any>(council, `SELECT * FROM property.sign_party WHERE request_id=$1 ORDER BY seq`, [requestId]);
    if (parties.some((p) => !p.email)) {
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_error=$2 WHERE id=$1`, [requestId, 'Every party needs an email address to sign through the signing service.']));
      return;
    }
    try {
      let ref: string;
      if (s.provider === 'docusign') {
        const env = await this.providerFetch(council, s, 'POST', `/v2.1/accounts/${encodeURIComponent(s.account_id)}/envelopes`, {
          emailSubject: `Please sign: ${r.title}`, status: 'sent',
          documents: [{ documentId: '1', name: `${r.reference}.pdf`, fileExtension: 'pdf', documentBase64: Buffer.from(r.document_pdf).toString('base64') }],
          recipients: { signers: parties.map((p) => ({ email: p.email, name: p.name, recipientId: String(p.seq), routingOrder: String(p.seq), roleName: p.role })) },
        });
        ref = env.envelopeId;
      } else {
        const fd = new FormData();
        fd.append('File', new Blob([Buffer.from(r.document_pdf)], { type: 'application/pdf' }), `${r.reference}.pdf`);
        const tdoc = await this.providerFetch(council, s, 'POST', '/api/rest/v6/transientDocuments', fd);
        const ag = await this.providerFetch(council, s, 'POST', '/api/rest/v6/agreements', {
          fileInfos: [{ transientDocumentId: tdoc.transientDocumentId }], name: r.title, signatureType: 'ESIGN', state: 'IN_PROCESS',
          participantSetsInfo: parties.map((p) => ({ memberInfos: [{ email: p.email }], order: p.seq, role: 'SIGNER', label: p.role })),
        });
        ref = ag.id;
      }
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_ref=$2, provider_status='sent', provider_error=NULL WHERE id=$1`, [requestId, ref]));
      await this.event(council, requestId, 'provider', `Sent to ${s.provider === 'docusign' ? 'DocuSign' : 'Adobe Acrobat Sign'} as ${ref}.`);
    } catch (e: any) {
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_error=$2 WHERE id=$1`, [requestId, String(e?.message || e).slice(0, 500)]));
      await this.event(council, requestId, 'provider_failed', String(e?.message || e).slice(0, 500));
    }
  }

  /** Ask the signing service about every document out with it, and file the completed ones. */
  async pollProvider(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sign_settings WHERE id=1`);
    const out = await this.tenant.query<any>(council, `SELECT * FROM property.sign_request WHERE status='out' AND provider <> 'native' AND provider_ref IS NOT NULL LIMIT 100`);
    let completed = 0;
    for (const r of out) {
      try {
        if (r.provider === 'docusign') {
          const base = `/v2.1/accounts/${encodeURIComponent(s.account_id)}/envelopes/${encodeURIComponent(r.provider_ref)}`;
          const env = await this.providerFetch(council, s, 'GET', base);
          const rec = await this.providerFetch(council, s, 'GET', `${base}/recipients`);
          for (const sg of rec.signers || []) if (sg.status === 'completed') await this.markProviderSigned(council, r.id, Number(sg.routingOrder || sg.recipientId), sg.signedDateTime);
          if (env.status === 'declined' || env.status === 'voided') { await this.providerClosed(council, r.id, env.status); continue; }
          if (env.status === 'completed') { await this.complete(council, r.id, await this.providerFetch(council, s, 'GET', `${base}/documents/combined`, undefined, true)); completed++; }
          else await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_status=$2 WHERE id=$1`, [r.id, env.status]));
        } else {
          const base = `/api/rest/v6/agreements/${encodeURIComponent(r.provider_ref)}`;
          const ag = await this.providerFetch(council, s, 'GET', base);
          const members = await this.providerFetch(council, s, 'GET', `${base}/members`).catch(() => ({}));
          for (const set of members.participantSets || []) if (set.status === 'COMPLETED') await this.markProviderSigned(council, r.id, Number(set.order), null);
          if (['CANCELLED', 'EXPIRED'].includes(ag.status)) { await this.providerClosed(council, r.id, ag.status.toLowerCase()); continue; }
          if (ag.status === 'SIGNED') { await this.complete(council, r.id, await this.providerFetch(council, s, 'GET', `${base}/combinedDocument`, undefined, true)); completed++; }
          else await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_status=$2 WHERE id=$1`, [r.id, ag.status]));
        }
      } catch (e: any) {
        await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET provider_error=$2 WHERE id=$1`, [r.id, String(e?.message || e).slice(0, 500)]));
      }
    }
    return { checked: out.length, completed };
  }

  private async markProviderSigned(council: string, requestId: string, seq: number, at: any) {
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_party SET status='signed', method='provider', signed_at=coalesce($3::timestamptz, now()) WHERE request_id=$1 AND seq=$2 AND status <> 'signed'`, [requestId, seq, at || null]));
  }
  private async providerClosed(council: string, requestId: string, status: string) {
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sign_request SET status=$2, provider_status=$3 WHERE id=$1`, [requestId, status === 'declined' ? 'declined' : status === 'expired' ? 'expired' : 'cancelled', status]));
    await this.event(council, requestId, 'provider', `The signing service says the document was ${status}.`);
  }
}
