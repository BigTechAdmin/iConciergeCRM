import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { Resolver } from 'node:dns';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { SubBrandsService } from '../subbrands/sub-brands.service';
import { CommunityService } from './community.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * MAIL-OUTS AND NEWSLETTERS: APPROVAL, CONTENT, DELIVERABILITY AND ENGAGEMENT
 * (MKT-02, MKT-04, MKT-05, build 45; migration 0507)
 *
 * APPROVAL. A mail-out or newsletter goes draft, submitted, approved (or
 * returned with comments), scheduled, sent. With the two-person rule on (the
 * default) the officer who wrote or submitted it cannot approve it. With
 * approval required on (Settings), nothing is sent until it is approved.
 * Changing an approved mail-out sends it back to draft.
 *
 * NEWSLETTERS are built from blocks: heading, text, image, button, event list
 * (from the events calendar) and news item. They are shown on a phone and a
 * desktop in the brand's livery, and a test copy goes to the seed list.
 *
 * DELIVERABILITY. A hard bounce suppresses the address; a soft bounce counts,
 * and the address is suppressed at the council's limit; a complaint
 * unsubscribes the person. Bounces arrive by webhook from Amazon SES (through
 * SNS), SendGrid or Mailgun, or are read from a bounce mailbox through
 * Microsoft Graph. Every email carries RFC 8058 one-click List-Unsubscribe
 * headers and a link to the person's preference centre. A setup checker reads
 * the sending domain's SPF, DKIM and DMARC records.
 *
 * ENGAGEMENT. Open and click tracking is OFF until a council switches it on,
 * and when on, each email says so in its footer. Opens are a picture, clicks a
 * redirect through a link that only goes to an address the mail-out contained.
 * Reported per mail-out and per segment: delivered, bounced, opened, clicked
 * and unsubscribed; a click map; growth and churn of lists; best send times.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const txt = (v: any, n = 2000) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const safeUrl = (u: any) => { const s = String(u || '').trim(); return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : null; };
export const BLOCK_TYPES = ['heading', 'text', 'image', 'button', 'event_list', 'news_item'] as const;
export function mailBase() { return String(process.env.PUBLIC_API_URL || process.env.LGERP_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''); }
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

@Injectable()
export class MarketingService implements OnModuleInit {
  private readonly log = new Logger('Marketing');
  constructor(
    private readonly tenant: TenantService,
    private readonly community: CommunityService,
    private readonly email: EmailService,
    @Optional() private readonly brands?: SubBrandsService,
    @Optional() private readonly maintenance?: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('marketing.tick', async (council) => {
      await this.sendDue(council).catch((e) => this.log.warn(`scheduled mail-outs ${council}: ${e?.message || e}`));
      await this.readBounceMailbox(council).catch((e) => this.log.warn(`bounce mailbox ${council}: ${e?.message || e}`));
    });
  }

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT two_person_rule AS "twoPersonRule", approval_required AS "approvalRequired", seed_list AS "seedList", soft_bounce_limit AS "softBounceLimit",
              tracking_enabled AS "trackingEnabled", tracking_notice AS "trackingNotice", webhook_token AS "webhookToken", bounce_mailbox AS "bounceMailbox",
              sending_domain AS "sendingDomain", dkim_selectors AS "dkimSelectors" FROM property.community_settings WHERE id=1`);
    const base = `${mailBase()}/api/public/mail/${encodeURIComponent(council)}/webhook`;
    return { ...s, webhooks: { ses: `${base}/ses/${s.webhookToken}`, sendgrid: `${base}/sendgrid/${s.webhookToken}`, mailgun: `${base}/mailgun/${s.webhookToken}` },
      trackingNoticeDefault: 'This email records when it is opened and which links are followed, so the council can see what is read. Change this in your preferences.' };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const seed = Array.isArray(dto?.seedList) ? dto.seedList.map((x: any) => String(x).trim().toLowerCase()).filter((x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).slice(0, 20) : null;
    const sels = Array.isArray(dto?.dkimSelectors) ? dto.dkimSelectors.map((x: any) => String(x).trim().replace(/[^A-Za-z0-9_-]/g, '')).filter(Boolean).slice(0, 10) : null;
    const dom = dto?.sendingDomain === undefined ? undefined : String(dto.sendingDomain || '').trim().toLowerCase().replace(/^@/, '');
    if (dom && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) throw new BadRequestException('The sending domain is not a domain name.');
    const mb = dto?.bounceMailbox === undefined ? undefined : String(dto.bounceMailbox || '').trim();
    if (mb && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mb)) throw new BadRequestException('The bounce mailbox is not an email address.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.community_settings SET two_person_rule=COALESCE($1,two_person_rule), approval_required=COALESCE($2,approval_required), seed_list=COALESCE($3,seed_list),
         soft_bounce_limit=COALESCE($4,soft_bounce_limit), tracking_enabled=COALESCE($5,tracking_enabled), tracking_notice=CASE WHEN $6::text IS NULL THEN tracking_notice ELSE NULLIF($6,'') END,
         bounce_mailbox=CASE WHEN $7::text IS NULL THEN bounce_mailbox ELSE NULLIF($7,'') END, sending_domain=CASE WHEN $8::text IS NULL THEN sending_domain ELSE NULLIF($8,'') END,
         dkim_selectors=COALESCE($9,dkim_selectors) WHERE id=1`,
      [typeof dto?.twoPersonRule === 'boolean' ? dto.twoPersonRule : null, typeof dto?.approvalRequired === 'boolean' ? dto.approvalRequired : null, seed,
       dto?.softBounceLimit != null ? Math.max(1, Math.min(10, Math.round(Number(dto.softBounceLimit) || 3))) : null,
       typeof dto?.trackingEnabled === 'boolean' ? dto.trackingEnabled : null, dto?.trackingNotice === undefined ? null : String(dto.trackingNotice || '').slice(0, 500),
       mb === undefined ? null : mb, dom === undefined ? null : dom, sels]));
    return this.settings(council);
  }

  // ===========================================================================
  //  APPROVAL
  // ===========================================================================
  private async campaign(council: string, user: string | null, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Campaign not found');
    await this.community.getCampaign(council, id, user); // brand scope check
    const [c] = await this.tenant.query<any>(council, `SELECT * FROM property.community_campaign WHERE id=$1`, [id]);
    return c;
  }

  async comments(council: string, user: string | null, id: string) {
    await this.campaign(council, user, id);
    return this.tenant.query(council,
      `SELECT k.action, k.body, k.at, u.display_name AS "by" FROM property.community_campaign_comment k LEFT JOIN platform.app_user u ON u.id=k.by_user WHERE k.campaign_id=$1 ORDER BY k.at`, [id]);
  }

  async submit(council: string, user: string | null, id: string, note: any) {
    const c = await this.campaign(council, user, id);
    if (!['draft', 'returned'].includes(c.status)) throw new BadRequestException(`It is ${c.status}, so it cannot be submitted.`);
    if (!c.subject && c.channel !== 'sms') throw new BadRequestException('Give it a subject before submitting it.');
    if (!(c.body || c.html_body)) throw new BadRequestException('Write the message before submitting it.');
    await this.tenant.withUser(council, user, async (k) => {
      await k.query(`UPDATE property.community_campaign SET status='submitted', submitted_by=$2, submitted_at=now() WHERE id=$1`, [id, user]);
      await k.query(`INSERT INTO property.community_campaign_comment (campaign_id, action, body, by_user) VALUES ($1,'submitted',$2,$3)`, [id, txt(note), user]);
    });
    return { id, status: 'submitted' };
  }

  async decide(council: string, actor: { id: string | null; permissions?: string[] }, id: string, b: any) {
    if (!hasPermission(actor.permissions, 'community.approve')) throw new ForbiddenException('Approving a mail-out needs community.approve.');
    const c = await this.campaign(council, actor.id, id);
    if (c.status !== 'submitted') throw new BadRequestException('Only a submitted mail-out can be approved or returned.');
    const [s] = await this.tenant.query<any>(council, `SELECT two_person_rule FROM property.community_settings WHERE id=1`);
    const approve = b?.decision === 'approve';
    if (approve && s?.two_person_rule && actor.id && (actor.id === c.submitted_by || actor.id === c.created_by)) {
      throw new ForbiddenException('The two-person rule is on, so the officer who wrote or submitted a mail-out cannot approve it. Ask another approver.');
    }
    const note = txt(b?.comment);
    if (!approve && !note) throw new BadRequestException('Say what needs changing when returning a mail-out.');
    await this.tenant.withUser(council, actor.id, async (k) => {
      await k.query(`UPDATE property.community_campaign SET status=$2, approved_by=CASE WHEN $2='approved' THEN $3::uuid ELSE NULL END, approved_at=CASE WHEN $2='approved' THEN now() ELSE NULL END WHERE id=$1`,
        [id, approve ? 'approved' : 'returned', actor.id]);
      await k.query(`INSERT INTO property.community_campaign_comment (campaign_id, action, body, by_user) VALUES ($1,$2,$3,$4)`, [id, approve ? 'approved' : 'returned', note, actor.id]);
    });
    if (!approve && c.submitted_by) await this.tenant.query(council, `INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'community',$2,$3,'campaign',$4)`,
      [c.submitted_by, `${c.name} was returned`, note, id]).catch(() => undefined);
    return { id, status: approve ? 'approved' : 'returned' };
  }

  async schedule(council: string, user: string | null, id: string, at: any) {
    const c = await this.campaign(council, user, id);
    const [s] = await this.tenant.query<any>(council, `SELECT approval_required FROM property.community_settings WHERE id=1`);
    if (s?.approval_required && c.status !== 'approved') throw new BadRequestException('Approval is required, so it can be scheduled once it is approved.');
    if (!['draft', 'approved'].includes(c.status)) throw new BadRequestException(`It is ${c.status}, so it cannot be scheduled.`);
    const when = new Date(String(at || ''));
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000) throw new BadRequestException('Choose a time in the future.');
    await this.tenant.withUser(council, user, async (k) => {
      await k.query(`UPDATE property.community_campaign SET status='scheduled', scheduled_for=$2 WHERE id=$1`, [id, when]);
      await k.query(`INSERT INTO property.community_campaign_comment (campaign_id, action, body, by_user) VALUES ($1,'scheduled',$2,$3)`, [id, when.toISOString(), user]);
    });
    return { id, status: 'scheduled', scheduledFor: when.toISOString() };
  }

  /** Send every scheduled mail-out that is due. */
  async sendDue(council: string) {
    const due = await this.tenant.query<any>(council, `SELECT id, approved_by, submitted_by, created_by FROM property.community_campaign WHERE status='scheduled' AND scheduled_for <= now() LIMIT 20`);
    let sent = 0;
    for (const d of due) {
      try { await this.community.sendCampaign(council, d.approved_by || d.submitted_by || d.created_by || null, d.id, { scheduled: true }); sent++; }
      catch (e: any) { await this.tenant.withUser(council, null, (k) => k.query(`INSERT INTO property.community_campaign_comment (campaign_id, action, body) VALUES ($1,'comment',$2)`, [d.id, `The scheduled send did not happen: ${String(e?.message || e).slice(0, 300)}`])); }
    }
    return { due: due.length, sent };
  }

  // ===========================================================================
  //  NEWSLETTER BLOCKS
  // ===========================================================================
  async saveBlocks(council: string, user: string | null, id: string, blocks: any[]) {
    const c = await this.campaign(council, user, id);
    if (c.status === 'sent') throw new BadRequestException('A sent mail-out can no longer be edited.');
    const clean = (Array.isArray(blocks) ? blocks : []).slice(0, 60).map((b: any) => {
      const type = String(b?.type);
      if (!(BLOCK_TYPES as readonly string[]).includes(type)) throw new BadRequestException(`"${type}" is not a newsletter block.`);
      if (type === 'heading') return { type, text: txt(b.text, 200) || '' };
      if (type === 'text') return { type, text: txt(b.text, 6000) || '' };
      if (type === 'image') { if (!UUID.test(String(b.imageId || ''))) throw new BadRequestException('Upload the picture for the image block.'); return { type, imageId: b.imageId, alt: txt(b.alt, 200) || '', link: safeUrl(b.link) }; }
      if (type === 'button') { const url = safeUrl(b.url); if (!url) throw new BadRequestException('A button needs a web address starting with https://.'); return { type, label: txt(b.label, 60) || 'Find out more', url }; }
      if (type === 'event_list') return { type, title: txt(b.title, 120) || 'What is on', count: Math.max(1, Math.min(10, Number(b.count) || 3)), category: txt(b.category, 60) };
      return { type, title: txt(b.title, 160) || '', text: txt(b.text, 2000) || '', url: safeUrl(b.url) };
    });
    const html = await this.renderBlocks(council, id, clean);
    await this.tenant.withUser(council, user, (k) => k.query(`UPDATE property.community_campaign SET blocks=$2::jsonb, html_body=$3, kind='newsletter',
        status=CASE WHEN status IN ('submitted','approved','scheduled','returned') THEN 'draft' ELSE status END WHERE id=$1`, [id, JSON.stringify(clean), html]));
    return { id, blocks: clean.length, html };
  }

  async uploadImage(council: string, user: string | null, id: string, b: any) {
    await this.campaign(council, user, id);
    const type = String(b?.contentType || '');
    if (!['image/png', 'image/jpeg'].includes(type)) throw new BadRequestException('A newsletter picture is a PNG or a JPEG.');
    const buf = Buffer.from(String(b?.dataBase64 || ''), 'base64');
    if (!buf.length || buf.length > 1024 * 1024) throw new BadRequestException('A newsletter picture is up to 1 MB.');
    const r = await this.tenant.withUser(council, user, (k) => k.query(`INSERT INTO property.community_block_image (campaign_id, content_type, data, alt) VALUES ($1,$2,$3,$4) RETURNING id`, [id, type, buf, txt(b?.alt, 200)]));
    return { id: r.rows[0].id };
  }

  async image(council: string, imageId: string) {
    if (!UUID.test(imageId)) throw new NotFoundException('No picture.');
    const [r] = await this.tenant.query<any>(council, `SELECT content_type, data FROM property.community_block_image WHERE id=$1`, [imageId]);
    if (!r) throw new NotFoundException('No picture.');
    return { contentType: r.content_type, data: r.data as Buffer };
  }

  /** Blocks as email HTML. Pictures are inline attachments (cid), never fetched. */
  async renderBlocks(council: string, campaignId: string, blocks: any[]) {
    const out: string[] = [];
    for (const b of blocks) {
      if (b.type === 'heading') out.push(`<h2 style="font:bold 20px Arial,sans-serif;margin:16px 0 8px">${esc(b.text)}</h2>`);
      else if (b.type === 'text') out.push(String(b.text).split(/\r?\n\s*\r?\n/).map((p: string) => `<p style="margin:0 0 12px">${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join(''));
      else if (b.type === 'image') { const img = `<img src="cid:blk-${b.imageId}" alt="${esc(b.alt)}" style="max-width:100%;display:block;margin:8px 0" />`; out.push(b.link ? `<a href="${esc(b.link)}">${img}</a>` : img); }
      else if (b.type === 'button') out.push(`<p style="margin:16px 0"><a href="${esc(b.url)}" style="display:inline-block;padding:10px 18px;background:#1f4d78;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:bold">${esc(b.label)}</a></p>`);
      else if (b.type === 'event_list') {
        const ev = await this.tenant.query<any>(council, `SELECT title, start_at, location FROM property.community_event WHERE status <> 'cancelled' AND start_at >= now() AND ($1::text IS NULL OR category=$1) ORDER BY start_at LIMIT $2`, [b.category || null, b.count]).catch(() => []);
        out.push(`<h3 style="font:bold 16px Arial,sans-serif;margin:16px 0 6px">${esc(b.title)}</h3>` + (ev.length
          ? `<ul style="padding-left:18px;margin:0 0 12px">${ev.map((e: any) => `<li style="margin-bottom:6px"><strong>${esc(e.title)}</strong>, ${esc(new Date(e.start_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}${e.location ? `, ${esc(e.location)}` : ''}</li>`).join('')}</ul>`
          : '<p style="margin:0 0 12px">No events are listed yet.</p>'));
      } else if (b.type === 'news_item') out.push(`<div style="border-left:4px solid #1f4d78;padding:4px 12px;margin:12px 0"><strong>${esc(b.title)}</strong><p style="margin:4px 0">${esc(b.text)}</p>${b.url ? `<a href="${esc(b.url)}">Read more</a>` : ''}</div>`);
    }
    return out.join('\n');
  }

  /** The email as it will look, in its brand, for the phone and desktop preview. */
  async preview(council: string, user: string | null, id: string) {
    const c = await this.campaign(council, user, id);
    const body = c.html_body || CommunityHtml.bodyHtml(c.body);
    const branded = this.brands ? await this.brands.renderEmail(council, c.sub_brand_id || null, { subject: c.subject || c.name, html: body }, this.footer('#', '#', false, null))
      : { subject: c.subject || c.name, html: body };
    // Pictures are inline attachments in the email; the preview shows them from the staff route.
    const html = branded.html.replace(/cid:blk-([0-9a-f-]{36})/g, (_m, img) => `/api/community/marketing/images/${img}`).replace(/cid:subbrand-logo/g, c.sub_brand_id ? `/api/sub-brands/${c.sub_brand_id}/logo` : '');
    return { subject: branded.subject, html };
  }

  footer(unsub: string, prefs: string, tracked: boolean, notice: string | null) {
    return `<br><br><span style="font-size:11px;color:#52606d">${tracked ? `${esc(notice || 'This email records when it is opened and which links are followed.')} ` : ''}`
      + `<a href="${esc(prefs)}">Your email preferences</a> | <a href="${esc(unsub)}">Unsubscribe</a></span>`;
  }

  async testSend(council: string, user: string | null, id: string, extra: any) {
    const c = await this.campaign(council, user, id);
    const [s] = await this.tenant.query<any>(council, `SELECT seed_list FROM property.community_settings WHERE id=1`);
    const to = [...(s?.seed_list || []), ...(Array.isArray(extra) ? extra : [])].map((x: any) => String(x).trim().toLowerCase()).filter((x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
    if (!to.length) throw new BadRequestException('Add addresses to the seed list in the mail-out settings, or type one, to send a test.');
    const body = c.html_body || CommunityHtml.bodyHtml(c.body);
    let sent = 0, withheld = 0; const reasons: string[] = [];
    for (const a of [...new Set(to)].slice(0, 20)) {
      const branded = this.brands ? await this.brands.renderEmail(council, c.sub_brand_id || null, { subject: `[TEST] ${c.subject || c.name}`, html: body }, this.footer('#', '#', false, null))
        : { subject: `[TEST] ${c.subject || c.name}`, html: body, attachments: [] as any[], fromName: undefined, fromEmail: undefined, replyTo: undefined };
      const atts = [...((branded as any).attachments || []), ...(await this.blockImages(council, body))];
      const r: any = await this.email.send(council, { to: a, subject: branded.subject, html: branded.html, attachments: atts, fromName: (branded as any).fromName, fromEmail: (branded as any).fromEmail, replyTo: (branded as any).replyTo }, { logComms: false });
      if (r?.sent) sent++; else { withheld++; if (r?.reason) reasons.push(String(r.reason)); }
    }
    await this.tenant.withUser(council, user, (k) => k.query(`INSERT INTO property.community_campaign_comment (campaign_id, action, body, by_user) VALUES ($1,'test_sent',$2,$3)`, [id, `Test sent to ${to.length} address(es).`, user]));
    return { sent, withheld, reason: reasons[0] || null };
  }

  /** The inline pictures a body refers to, as attachments. */
  async blockImages(council: string, html: string) {
    const ids = [...new Set([...String(html || '').matchAll(/cid:blk-([0-9a-f-]{36})/g)].map((m) => m[1]))];
    if (!ids.length) return [];
    const rows = await this.tenant.query<any>(council, `SELECT id, content_type, data FROM property.community_block_image WHERE id = ANY($1::uuid[])`, [ids]);
    return rows.map((r) => ({ filename: `picture.${r.content_type === 'image/png' ? 'png' : 'jpg'}`, content: r.data, contentType: r.content_type, cid: `blk-${r.id}` }));
  }

  // ===========================================================================
  //  DELIVERABILITY
  // ===========================================================================
  async suppressions(council: string) {
    return this.tenant.query(council, `SELECT address, reason, soft_count AS "softCount", suppressed, detail, source, first_at AS "firstAt", last_at AS "lastAt" FROM property.email_suppression ORDER BY last_at DESC LIMIT 2000`);
  }

  async release(council: string, user: string | null, address: string) {
    const r = await this.tenant.withUser(council, user, (k) => k.query(`UPDATE property.email_suppression SET suppressed=false, soft_count=0, reason='manual', detail='Released by an officer', last_at=now() WHERE address=lower($1) RETURNING address`, [address]));
    if (!r.rowCount) throw new NotFoundException('That address is not on the list.');
    return { ok: true };
  }

  /** One bounce, complaint or delivery, from wherever it came. */
  async processEvent(council: string, e: { address: string; kind: 'hard' | 'soft' | 'complaint' | 'delivered' | 'open' | 'click' | 'unsubscribe'; source: string; detail?: string | null; messageId?: string | null }) {
    const address = String(e.address || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return { ignored: true };
    const [rec] = await this.tenant.query<any>(council,
      `SELECT r.id, r.campaign_id, r.contact_id FROM property.community_campaign_recipient r
        WHERE ($2::text IS NOT NULL AND r.message_id=$2) OR lower(r.to_address)=$1 ORDER BY ($2::text IS NOT NULL AND r.message_id=$2) DESC, r.sent_at DESC NULLS LAST LIMIT 1`, [address, e.messageId || null]);
    const kindMap: any = { hard: 'bounce_hard', soft: 'bounce_soft', complaint: 'complaint', delivered: 'delivered', open: 'open', click: 'click', unsubscribe: 'unsubscribe' };
    const [st] = await this.tenant.query<any>(council, `SELECT soft_bounce_limit FROM property.community_settings WHERE id=1`);
    await this.tenant.withUser(council, null, async (k) => {
      if (rec) {
        await k.query(`INSERT INTO property.community_campaign_event (recipient_id, campaign_id, kind, source) VALUES ($1,$2,$3,$4)`, [rec.id, rec.campaign_id, kindMap[e.kind], e.source]);
        if (e.kind === 'hard' || e.kind === 'soft') {
          await k.query(`UPDATE property.community_campaign_recipient SET bounced_at=coalesce(bounced_at, now()), status=CASE WHEN $2 THEN 'bounced' ELSE status END, error=coalesce($3, error) WHERE id=$1`, [rec.id, e.kind === 'hard', e.detail || null]);
          await k.query(`UPDATE property.community_campaign SET bounced_count=(SELECT count(*) FROM property.community_campaign_recipient WHERE campaign_id=$1 AND bounced_at IS NOT NULL) WHERE id=$1`, [rec.campaign_id]);
        }
        if (e.kind === 'open') await k.query(`UPDATE property.community_campaign_recipient SET first_opened_at=coalesce(first_opened_at, now()) WHERE id=$1`, [rec.id]);
        if (e.kind === 'click') await k.query(`UPDATE property.community_campaign_recipient SET first_clicked_at=coalesce(first_clicked_at, now()), first_opened_at=coalesce(first_opened_at, now()) WHERE id=$1`, [rec.id]);
        if (e.kind === 'unsubscribe' || e.kind === 'complaint') await k.query(`UPDATE property.community_campaign_recipient SET unsubscribed_at=coalesce(unsubscribed_at, now()) WHERE id=$1`, [rec.id]);
      }
      if (e.kind === 'hard' || e.kind === 'complaint' || e.kind === 'unsubscribe') {
        const reason = e.kind === 'hard' ? 'hard_bounce' : e.kind;
        await k.query(`INSERT INTO property.email_suppression (address, reason, suppressed, detail, source) VALUES ($1,$2,true,$3,$4)
            ON CONFLICT (address) DO UPDATE SET reason=EXCLUDED.reason, suppressed=true, detail=EXCLUDED.detail, source=EXCLUDED.source, last_at=now()`, [address, reason, e.detail || null, e.source]);
      } else if (e.kind === 'soft') {
        await k.query(`INSERT INTO property.email_suppression (address, reason, soft_count, suppressed, detail, source) VALUES ($1,'soft_bounce',1,$3 <= 1,$2,$4)
            ON CONFLICT (address) DO UPDATE SET soft_count=email_suppression.soft_count+1, suppressed=email_suppression.suppressed OR email_suppression.soft_count+1 >= $3,
              reason=CASE WHEN email_suppression.reason IN ('hard_bounce','complaint','unsubscribe') THEN email_suppression.reason ELSE 'soft_bounce' END, detail=EXCLUDED.detail, last_at=now()`,
          [address, e.detail || null, st?.soft_bounce_limit || 3, e.source]);
      }
      if (e.kind === 'complaint' || e.kind === 'unsubscribe') {
        await k.query(`UPDATE property.community_contact SET unsubscribed=true WHERE lower(email)=$1 AND NOT unsubscribed`, [address]);
      }
    });
    return { recorded: true, recipient: !!rec };
  }

  private async token(council: string, token: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT webhook_token FROM property.community_settings WHERE id=1`);
    if (!UUID.test(token) || String(s?.webhook_token) !== token) throw new NotFoundException('Not found.');
  }

  /** A provider's webhook. Every one is answered quickly; nothing in it is trusted beyond the address and kind. */
  async webhook(council: string, provider: string, token: string, body: any) {
    await this.token(council, token);
    let n = 0;
    if (provider === 'ses') {
      const outer = typeof body === 'string' ? JSON.parse(body) : body;
      if (outer?.Type === 'SubscriptionConfirmation') {
        return { ok: true, subscription: true, confirmAt: outer.SubscribeURL || null, note: 'Open the confirmation address once, from the AWS console or a browser, to start receiving bounces.' };
      }
      const m = typeof outer?.Message === 'string' ? JSON.parse(outer.Message) : outer?.Message || outer;
      const type = m?.notificationType || m?.eventType;
      const msgId = m?.mail?.messageId || null;
      if (type === 'Bounce') for (const r of m.bounce?.bouncedRecipients || []) { await this.processEvent(council, { address: r.emailAddress, kind: m.bounce?.bounceType === 'Permanent' ? 'hard' : 'soft', source: 'ses', detail: r.diagnosticCode || m.bounce?.bounceSubType || null, messageId: msgId }); n++; }
      if (type === 'Complaint') for (const r of m.complaint?.complainedRecipients || []) { await this.processEvent(council, { address: r.emailAddress, kind: 'complaint', source: 'ses', messageId: msgId }); n++; }
      if (type === 'Delivery') for (const a of m.delivery?.recipients || []) { await this.processEvent(council, { address: a, kind: 'delivered', source: 'ses', messageId: msgId }); n++; }
    } else if (provider === 'sendgrid') {
      for (const e of Array.isArray(body) ? body.slice(0, 1000) : []) {
        const map: any = { bounce: e.type === 'blocked' ? 'soft' : 'hard', dropped: 'hard', deferred: 'soft', spamreport: 'complaint', delivered: 'delivered', open: 'open', click: 'click', unsubscribe: 'unsubscribe', group_unsubscribe: 'unsubscribe' };
        if (!map[e.event]) continue;
        await this.processEvent(council, { address: e.email, kind: map[e.event], source: 'sendgrid', detail: e.reason || null, messageId: e.sg_message_id ? String(e.sg_message_id).split('.')[0] : null }); n++;
      }
    } else if (provider === 'mailgun') {
      const ed = body?.['event-data'] || body;
      const map: any = { failed: ed?.severity === 'temporary' ? 'soft' : 'hard', complained: 'complaint', delivered: 'delivered', opened: 'open', clicked: 'click', unsubscribed: 'unsubscribe' };
      if (map[ed?.event]) { await this.processEvent(council, { address: ed.recipient, kind: map[ed.event], source: 'mailgun', detail: ed?.['delivery-status']?.description || null, messageId: ed?.message?.headers?.['message-id'] || null }); n++; }
    } else throw new NotFoundException('Not found.');
    return { ok: true, processed: n };
  }

  /** Bounces sent back to the council's bounce mailbox, read through Microsoft Graph. */
  async readBounceMailbox(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT bounce_mailbox FROM property.community_settings WHERE id=1`);
    if (!s?.bounce_mailbox) return { read: 0, bounces: 0, note: 'No bounce mailbox is set.' };
    const mb = encodeURIComponent(s.bounce_mailbox);
    const list = await this.email.graphFetch(council, 'GET', `/users/${mb}/mailFolders/inbox/messages?$filter=isRead%20eq%20false&$top=50&$select=id,subject,body`);
    if (list.status >= 400) throw new BadRequestException(`The bounce mailbox could not be read (${list.status}).`);
    let bounces = 0;
    for (const m of list.json?.value || []) {
      const text = String(m?.body?.content || '').replace(/<[^>]+>/g, ' ');
      const rcpts = [...text.matchAll(/(?:Final|Original)-Recipient:\s*rfc822;\s*([^\s<>;]+@[^\s<>;]+)/gi)].map((x) => x[1]);
      const status = (/Status:\s*([245])\.\d{1,3}\.\d{1,3}/i.exec(text) || /\b([45])\d{2}[ -]([45])\.\d\.\d/.exec(text) || [])[1];
      const complaint = /abuse|complaint|feedback-type:\s*abuse/i.test(String(m?.subject || '') + text) && /feedback/i.test(text);
      for (const r of [...new Set(rcpts)]) {
        await this.processEvent(council, { address: r, kind: complaint ? 'complaint' : status === '4' ? 'soft' : 'hard', source: 'mailbox', detail: String(m?.subject || '').slice(0, 200) });
        bounces++;
      }
      await this.email.graphFetch(council, 'PATCH', `/users/${mb}/messages/${encodeURIComponent(m.id)}`, { isRead: true });
    }
    return { read: (list.json?.value || []).length, bounces };
  }

  /** SPF, DKIM and DMARC for the sending domain, read from DNS. */
  async checkDomain(council: string, domainIn?: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT sending_domain, dkim_selectors FROM property.community_settings WHERE id=1`);
    const domain = String(domainIn || s?.sending_domain || '').trim().toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new BadRequestException('Set the sending domain (the part after the @ in the address mail-outs come from) first.');
    const resolver = new Resolver({ timeout: 4000, tries: 2 });
    if (process.env.LGERP_DNS_SERVERS) resolver.setServers(process.env.LGERP_DNS_SERVERS.split(','));
    const txt = (name: string) => new Promise<string[]>((res) => resolver.resolveTxt(name, (err, recs) => res(err ? [] : recs.map((r) => r.join('')))));
    const cname = (name: string) => new Promise<string[]>((res) => resolver.resolveCname(name, (err, recs) => res(err ? [] : recs)));
    const spfs = (await txt(domain)).filter((r) => /^v=spf1\b/i.test(r));
    const spf = spfs.length === 1
      ? { status: /[-~]all\b/.test(spfs[0]) ? 'pass' : 'warn', record: spfs[0], says: /[-~]all\b/.test(spfs[0]) ? 'An SPF record says which servers may send for the domain.' + (/include:spf\.protection\.outlook\.com/i.test(spfs[0]) ? ' It includes Microsoft 365.' : ' Check it includes the service that sends the council\'s email.') : 'An SPF record exists but ends without -all or ~all, so it does not tell receivers to distrust other senders.' }
      : spfs.length > 1 ? { status: 'fail', record: spfs.join(' | '), says: 'There is more than one SPF record. Receivers treat that as an error; merge them into one.' }
      : { status: 'fail', record: null, says: 'There is no SPF record, so receivers cannot tell which servers may send for the domain.' };
    const dm = (await txt(`_dmarc.${domain}`)).find((r) => /^v=DMARC1\b/i.test(r)) || null;
    const policy = dm ? (/\bp=(none|quarantine|reject)\b/i.exec(dm) || [])[1]?.toLowerCase() : null;
    const dmarc = !dm ? { status: 'fail', record: null, says: 'There is no DMARC record, so receivers are not told what to do with mail that fails SPF and DKIM.' }
      : { status: policy === 'none' ? 'warn' : 'pass', record: dm, says: policy === 'none' ? 'DMARC is set to monitor only (p=none). Move to quarantine or reject once reports show the council\'s mail passes.' : `DMARC tells receivers to ${policy} mail that fails.` };
    const found: Array<{ selector: string; record: string }> = [];
    for (const sel of (s?.dkim_selectors || []).slice(0, 10)) {
      const name = `${sel}._domainkey.${domain}`;
      const t = (await txt(name)).find((r) => /\bp=/.test(r));
      if (t) { found.push({ selector: sel, record: t.slice(0, 120) }); continue; }
      const c = await cname(name);
      if (c.length) found.push({ selector: sel, record: `CNAME ${c[0]}` });
    }
    const dkim = found.length ? { status: 'pass', selectors: found, says: `DKIM keys are published for ${found.map((f) => f.selector).join(', ')}.` }
      : { status: 'fail', selectors: [], says: `No DKIM key was found for the selectors checked (${(s?.dkim_selectors || []).join(', ')}). Publish the key your email service gives you, or add its selector here.` };
    return { domain, checkedAt: new Date().toISOString(), spf, dkim, dmarc, ok: spf.status !== 'fail' && dkim.status !== 'fail' && dmarc.status !== 'fail' };
  }

  // ===========================================================================
  //  ONE-CLICK UNSUBSCRIBE, PREFERENCES AND TRACKING (public)
  // ===========================================================================
  private async recipient(council: string, token: string) {
    if (!UUID.test(token)) throw new NotFoundException('This link is not right.');
    const [r] = await this.tenant.query<any>(council, `SELECT r.*, c.preference_token FROM property.community_campaign_recipient r LEFT JOIN property.community_contact c ON c.id=r.contact_id WHERE r.token=$1`, [token]);
    if (!r) throw new NotFoundException('This link is not right.');
    return r;
  }

  async unsubscribe(council: string, token: string, source: string) {
    const r = await this.recipient(council, token);
    if (r.to_address) await this.processEvent(council, { address: r.to_address, kind: 'unsubscribe', source, messageId: r.message_id });
    if (r.contact_id) await this.tenant.withUser(council, null, (k) => k.query(`UPDATE property.community_contact SET unsubscribed=true WHERE id=$1`, [r.contact_id]));
    return { ok: true, preferencesToken: r.preference_token || null };
  }

  async preferences(council: string, token: string) {
    if (!UUID.test(token)) throw new NotFoundException('This link is not right.');
    let [c] = await this.tenant.query<any>(council, `SELECT id, first_name, consent_email, consent_sms, unsubscribed, preference_token FROM property.community_contact WHERE preference_token=$1`, [token]);
    if (!c) { const r = await this.recipient(council, token).catch(() => null); if (r?.contact_id) [c] = await this.tenant.query<any>(council, `SELECT id, first_name, consent_email, consent_sms, unsubscribed, preference_token FROM property.community_contact WHERE id=$1`, [r.contact_id]); }
    if (!c) throw new NotFoundException('This link is not right.');
    const lists = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.description, EXISTS (SELECT 1 FROM property.community_contact_segment cs WHERE cs.contact_id=$1 AND cs.segment_id=s.id) AS "member"
         FROM property.community_segment s WHERE s.is_active AND s.is_public ORDER BY s.sort_order, s.name`, [c.id]);
    return { token: c.preference_token, firstName: c.first_name || null, email: c.consent_email && !c.unsubscribed, sms: c.consent_sms && !c.unsubscribed, unsubscribed: c.unsubscribed, lists };
  }

  async savePreferences(council: string, token: string, b: any) {
    const p = await this.preferences(council, token);
    const [c] = await this.tenant.query<any>(council, `SELECT id, email FROM property.community_contact WHERE preference_token=$1`, [p.token]);
    const all = b?.unsubscribeAll === true;
    const listIds = Array.isArray(b?.lists) ? b.lists.filter((x: any) => p.lists.some((l: any) => l.id === x)) : [];
    await this.tenant.withUser(council, null, async (k) => {
      await k.query(`UPDATE property.community_contact SET consent_email=$2, consent_sms=$3, unsubscribed=$4 WHERE id=$1`, [c.id, !all && b?.email === true, !all && b?.sms === true, all]);
      for (const l of p.lists) {
        const want = !all && listIds.includes(l.id);
        if (want && !l.member) await k.query(`INSERT INTO property.community_contact_segment (contact_id, segment_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [c.id, l.id]);
        if (!want && l.member) await k.query(`DELETE FROM property.community_contact_segment WHERE contact_id=$1 AND segment_id=$2`, [c.id, l.id]);
      }
    });
    if (all && c.email) await this.processEvent(council, { address: c.email, kind: 'unsubscribe', source: 'preferences' });
    if (!all && b?.email === true && c.email) await this.tenant.withUser(council, null, (k) => k.query(`UPDATE property.email_suppression SET suppressed=false, reason='manual', detail='Opted back in from the preference centre', last_at=now() WHERE address=lower($1) AND reason='unsubscribe'`, [c.email]));
    return this.preferences(council, p.token);
  }

  async open(council: string, token: string) {
    const r = await this.recipient(council, token).catch(() => null);
    if (r) {
      const [c] = await this.tenant.query<any>(council, `SELECT tracked FROM property.community_campaign WHERE id=$1`, [r.campaign_id]);
      if (c?.tracked) await this.processEvent(council, { address: r.to_address, kind: 'open', source: 'pixel', messageId: r.message_id });
    }
    return GIF;
  }

  async click(council: string, token: string, index: number) {
    const r = await this.recipient(council, token);
    const [c] = await this.tenant.query<any>(council, `SELECT links, tracked FROM property.community_campaign WHERE id=$1`, [r.campaign_id]);
    const link = (c?.links || [])[index];
    if (!link?.url) throw new NotFoundException('This link is not right.');
    if (c.tracked) {
      await this.processEvent(council, { address: r.to_address, kind: 'click', source: 'redirect', messageId: r.message_id });
      await this.tenant.withUser(council, null, (k) => k.query(`UPDATE property.community_campaign_event SET link_index=$2 WHERE id=(SELECT max(id) FROM property.community_campaign_event WHERE recipient_id=$1 AND kind='click')`, [r.id, index]));
    }
    return link.url as string;
  }

  // ===========================================================================
  //  ENGAGEMENT
  // ===========================================================================
  async stats(council: string, user: string | null, id: string) {
    const c = await this.campaign(council, user, id);
    const recips = await this.tenant.query<any>(council,
      `SELECT r.id, r.status, r.segment_ids, r.first_opened_at, r.first_clicked_at, r.bounced_at, r.unsubscribed_at FROM property.community_campaign_recipient r WHERE r.campaign_id=$1`, [id]);
    const segs = await this.tenant.query<any>(council, `SELECT id, name FROM property.community_segment`);
    const name = new Map(segs.map((s) => [s.id, s.name]));
    const tally = (list: any[]) => ({
      recipients: list.length, delivered: list.filter((r) => r.status === 'sent' && !r.bounced_at).length, bounced: list.filter((r) => r.bounced_at).length,
      opened: list.filter((r) => r.first_opened_at).length, clicked: list.filter((r) => r.first_clicked_at).length, unsubscribed: list.filter((r) => r.unsubscribed_at).length,
    });
    const segIds = [...new Set(recips.flatMap((r) => r.segment_ids || []))];
    const clicks = await this.tenant.query<any>(council, `SELECT link_index, count(*)::int AS clicks, count(DISTINCT recipient_id)::int AS people FROM property.community_campaign_event WHERE campaign_id=$1 AND kind='click' AND link_index IS NOT NULL GROUP BY link_index`, [id]);
    const links = (c.links || []).map((l: any, i: number) => ({ index: i, url: l.url, text: l.text, clicks: clicks.find((x) => x.link_index === i)?.clicks || 0, people: clicks.find((x) => x.link_index === i)?.people || 0 }));
    return {
      campaign: { id: c.id, name: c.name, status: c.status, tracked: c.tracked, sentAt: c.sent_at },
      totals: tally(recips),
      bySegment: segIds.map((sid) => ({ segmentId: sid, segment: name.get(sid) || 'A list', ...tally(recips.filter((r) => (r.segment_ids || []).includes(sid))) })),
      clickMap: links,
      trackingNote: c.tracked ? null : 'Open and click tracking was off when this was sent, so opens and clicks are not counted. Delivered, bounced and unsubscribed are.',
    };
  }

  async engagement(council: string, user: string | null) {
    const scope = this.brands && user ? await this.brands.scope(council, user) : null;
    const growth = await this.tenant.query<any>(council,
      `SELECT s.id AS "segmentId", s.name AS segment, to_char(date_trunc('month', l.at), 'YYYY-MM') AS month,
              count(*) FILTER (WHERE l.change='joined')::int AS joined, count(*) FILTER (WHERE l.change='left')::int AS "left", count(*) FILTER (WHERE l.change='unsubscribed')::int AS unsubscribed
         FROM property.community_list_change l JOIN property.community_segment s ON s.id=l.segment_id
        WHERE l.at > now() - interval '12 months' ${scope ? 'AND s.sub_brand_id = ANY($1::uuid[])' : ''}
        GROUP BY s.id, s.name, 3 ORDER BY 3, s.name`, scope ? [scope] : []);
    const times = await this.tenant.query<any>(council,
      `SELECT extract(isodow FROM (e.at AT TIME ZONE 'Australia/Sydney'))::int AS dow, extract(hour FROM (e.at AT TIME ZONE 'Australia/Sydney'))::int AS hour, count(*)::int AS opens
         FROM property.community_campaign_event e JOIN property.community_campaign c ON c.id=e.campaign_id
        WHERE e.kind='open' ${scope ? 'AND c.sub_brand_id = ANY($1::uuid[])' : ''} GROUP BY 1, 2 ORDER BY 3 DESC`, scope ? [scope] : []);
    const DOW = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const best = times.slice(0, 3).map((t) => ({ day: DOW[t.dow], hour: t.hour, label: `${DOW[t.dow]} around ${((t.hour + 11) % 12) + 1} ${t.hour < 12 ? 'am' : 'pm'}`, opens: t.opens }));
    return { growth, opensByTime: times, bestTimes: best, note: times.length ? null : 'Best send times need opens, which are counted only while tracking is on.' };
  }
}

/** The plain body of a mail-out as HTML (shared with the delivery job). */
export class CommunityHtml {
  static bodyHtml(body: string | null) {
    const b = String(body || '');
    if (/<\s*(p|div|h[1-6]|table|ul|ol|br)\b/i.test(b)) return b;
    /* Web addresses in a plain message become links, so a reader can follow them (and, with tracking on, they are counted). */
    const link = (t: string) => t.replace(/(^|[\s(])(https?:\/\/[^\s<>"')]+)/g, (_m, pre, url) => `${pre}<a href="${url}">${url}</a>`);
    return b.split(/\r?\n\s*\r?\n/).map((para) => `<p>${link(esc(para)).replace(/\r?\n/g, '<br />')}</p>`).join('');
  }
}
