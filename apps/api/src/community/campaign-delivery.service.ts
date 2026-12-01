import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobRegistry } from '../jobs/job.registry';
import { EmailService } from '../email/email.service';
import { SubBrandsService } from '../subbrands/sub-brands.service';
import { MarketingService, CommunityHtml, mailBase } from './marketing.service';


/**
 * One recipient of a live email mail-out (build 44): the job behind
 * `community.campaign.send`. Renders the message in the mail-out's sub-brand
 * (or the council's own letterhead when it has none), sends it through
 * EmailService and records what happened on the recipient row and the
 * campaign's counts. Never throws: a failed address is a failed row.
 */
@Injectable()
export class CampaignDeliveryService implements OnModuleInit {
  private readonly log = new Logger('CampaignDelivery');
  constructor(private readonly tenant: TenantService, private readonly registry: JobRegistry, private readonly email: EmailService,
    @Optional() private readonly brands?: SubBrandsService, @Optional() private readonly marketing?: MarketingService) {}

  onModuleInit() { this.registry.register('community.campaign.send', async ({ council, payload }) => this.deliverOne(council, payload?.recipientId)); }

  /** The message body as HTML. A body written as plain text keeps its paragraphs. */
  static bodyHtml(body: string | null) { return CommunityHtml.bodyHtml(body); }

  async deliverOne(council: string, recipientId: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.to_address, r.status, r.token, m.id AS campaign_id, m.subject, m.name, m.body, m.html_body, m.sub_brand_id, m.tracked, m.links, c.preference_token
         FROM property.community_campaign_recipient r JOIN property.community_campaign m ON m.id=r.campaign_id
         LEFT JOIN property.community_contact c ON c.id=r.contact_id WHERE r.id=$1`, [recipientId]);
    if (!r || r.status !== 'queued') return { skipped: true };
    let status = 'failed'; let error: string | null = null;
    try {
      let html = r.html_body || CampaignDeliveryService.bodyHtml(r.body);
      /* Build 45 (MKT-04, MKT-05): the person's own unsubscribe and preference
         links, the one-click headers, and, only when the council has switched
         tracking on, counted links and an open picture with a notice saying so. */
      const base = `${mailBase()}/api/public/mail/${encodeURIComponent(council)}`;
      const unsub = `${base}/u/${r.token}`; const prefs = `${base}/p/${r.preference_token || r.token}`;
      let notice: string | null = null;
      if (r.tracked) {
        const links: Array<{ url: string }> = r.links || [];
        html = html.replace(/href="(https?:\/\/[^"]+)"/gi, (m: string, url: string) => { const i = links.findIndex((l) => l.url === url); return i >= 0 ? `href="${base}/c/${r.token}/${i}"` : m; });
        const [st] = await this.tenant.query<any>(council, `SELECT tracking_notice FROM property.community_settings WHERE id=1`);
        notice = st?.tracking_notice || null;
      }
      const footer = this.marketing ? this.marketing.footer(unsub, prefs, !!r.tracked, notice) : '';
      const pixel = r.tracked ? `<img src="${base}/o/${r.token}.gif" width="1" height="1" alt="" style="display:block;border:0" />` : '';
      html = html + pixel;
      const branded = this.brands ? await this.brands.renderEmail(council, r.sub_brand_id || null, { subject: r.subject || r.name, html }, footer)
        : { subject: r.subject || r.name, html, attachments: [], fromName: undefined, fromEmail: undefined, replyTo: undefined };
      /* No brand: the sender set on Community Engagement, Settings, unless it is
         still the delivered placeholder, in which case the email account's own. */
      let fromName = branded.fromName; let fromEmail = branded.fromEmail;
      if (!r.sub_brand_id) {
        const [cs] = await this.tenant.query<any>(council, `SELECT email_from_name, email_from_address FROM property.community_settings WHERE id=1`);
        const addr = String(cs?.email_from_address || '');
        if (addr && !/\.example$|@(.+\.)?example\.(com|org|net)$/i.test(addr)) { fromEmail = addr; fromName = cs?.email_from_name || undefined; }
      }
      const images = this.marketing ? await this.marketing.blockImages(council, branded.html) : [];
      const res: any = await this.email.send(council, { to: r.to_address, subject: branded.subject, html: branded.html, attachments: [...(branded.attachments || []), ...images],
        fromName, fromEmail, replyTo: branded.replyTo,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }, { logComms: false });
      if (res?.sent) status = 'sent'; else { status = res?.withheld || /not set up/i.test(String(res?.reason || '')) ? 'withheld' : 'failed'; error = String(res?.reason || 'Not sent.').slice(0, 500); }
    } catch (e: any) { error = String(e?.message || e).slice(0, 500); }
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.community_campaign_recipient SET status=$2, error=$3, sent_at=CASE WHEN $2='sent' THEN now() ELSE sent_at END WHERE id=$1`, [r.id, status, error]);
      await c.query(`UPDATE property.community_campaign SET delivered_count=delivered_count + ($2='sent')::int, withheld_count=withheld_count + ($2='withheld')::int,
          failed_count=failed_count + ($2='failed')::int WHERE id=$1`, [r.campaign_id, status]);
      if (status === 'sent') await c.query(`INSERT INTO property.community_campaign_event (recipient_id, campaign_id, kind, source) VALUES ($1,$2,'delivered','send')`, [r.id, r.campaign_id]);
    });
    return { status };
  }
}
