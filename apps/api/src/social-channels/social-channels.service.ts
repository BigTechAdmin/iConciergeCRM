import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { SrService } from '../servicerequests/sr.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { secrets } from '../identity/secret-store';
import { SOCIAL_SECRET, type SocialSecretColumn } from './social-secret';

/* =============================================================================
 * SOCIAL MEDIA AND OTHER INBOUND CHANNELS (build 33, CRM compliance pack item 16)
 *
 * Built the way the shared mailboxes are (inbound-email): a message from a
 * council's Facebook page, or from any other platform posting to the generic
 * endpoint, becomes a request in the channel's default type, or a
 * communication on the request its conversation is already on. The sender is
 * matched to the customer register where possible: by a link made before, or
 * by the email or phone a platform passes. Nobody is invented in the register
 * from a social profile.
 *
 * Every message is logged against the channel, and is a communication on the
 * request and the customer, so it reads like any other contact. Staff reply
 * from the request, and the reply goes back to the same conversation: through
 * the Meta Send API for a Facebook page, or to the channel's reply address
 * (signed) for anything else. The request's channel is 'social', which is how
 * it is counted in reporting.
 *
 * Trust: a Facebook webhook is believed only with Meta's signature over the raw
 * body (X-Hub-Signature-256, the channel's app secret); a generic message only
 * with X-Channel-Signature (the channel's signing secret). The same message id
 * twice is recorded once.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLATFORM_LABEL: Record<string, string> = { facebook: 'Facebook', generic: 'Social media' };
const graphBase = () => (process.env.META_GRAPH_BASE || 'https://graph.facebook.com/v19.0').replace(/\/+$/, '');

function signatureOk(raw: Buffer | undefined, secret: string | null, header: string | undefined): boolean {
  if (!raw || !secret || !header) return false;
  const got = String(header).replace(/^sha256=/i, '').trim().toLowerCase();
  const want = createHmac('sha256', secret).update(raw).digest('hex');
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

type Incoming = { conversationId: string; externalId: string | null; senderId: string; senderName: string | null; email?: string | null; phone?: string | null; text: string };

@Injectable()
export class SocialChannelsService {
  private readonly log = new Logger('SocialChannels');
  constructor(private readonly tenant: TenantService, private readonly sr: SrService) {}

  /** For the public addresses: an unknown or switched-off channel is refused the
   *  same way a bad signature is, so the address says nothing about which
   *  channels exist. */
  private async publicChannel(council: string, code: string, platform: string) {
    const ch = await this.channel(council, code, true).catch(() => null);
    if (!ch || ch.platform !== platform || !ch.is_active) throw new UnauthorizedException('The message is not accepted.');
    return ch;
  }

  private async channel(council: string, code: string, withSecrets = false) {
    const [ch] = await this.tenant.query<any>(council, `SELECT * FROM property.social_channel WHERE code=$1`, [String(code || '').toLowerCase()]);
    if (!ch) throw new NotFoundException('There is no such channel.');
    if (withSecrets) {
      await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
      for (const col of ['access_token', 'app_secret', 'verify_token', 'signing_secret'] as SocialSecretColumn[]) {
        ch[col] = await secrets.readOrNull(this.tenant, council, SOCIAL_SECRET(council, ch.code, col), ch[col]);
      }
    }
    return ch;
  }

  // ---- Set up ---------------------------------------------------------------------
  async list(council: string) {
    return this.tenant.query<any>(council,
      `SELECT ch.id, ch.code, ch.name, ch.platform, ch.page_id AS "pageId", ch.reply_url AS "replyUrl", ch.default_type_id AS "defaultTypeId",
              t.name AS "defaultType", ch.is_active AS "isActive", ch.last_message_at AS "lastMessageAt",
              (ch.access_token IS NOT NULL AND ch.access_token <> '') AS "hasAccessToken", (ch.app_secret IS NOT NULL AND ch.app_secret <> '') AS "hasAppSecret",
              (ch.verify_token IS NOT NULL AND ch.verify_token <> '') AS "hasVerifyToken", (ch.signing_secret IS NOT NULL AND ch.signing_secret <> '') AS "hasSigningSecret",
              (SELECT count(*)::int FROM property.social_message m WHERE m.channel_id=ch.id) AS messages
         FROM property.social_channel ch LEFT JOIN property.sr_request_type t ON t.id=ch.default_type_id ORDER BY ch.name`);
  }

  async save(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(code)) throw new BadRequestException('A channel code is lower case letters, numbers, dashes or underscores.');
    const name = String(dto?.name || '').trim().slice(0, 120);
    if (!name) throw new BadRequestException('A channel needs a name.');
    const platform = dto?.platform === 'facebook' ? 'facebook' : dto?.platform === 'generic' ? 'generic' : null;
    if (!platform) throw new BadRequestException('A channel is a Facebook page or a generic channel.');
    const pageId = String(dto?.pageId || '').trim() || null;
    if (platform === 'facebook' && !pageId) throw new BadRequestException('A Facebook channel needs the page id.');
    const replyUrl = String(dto?.replyUrl || '').trim() || null;
    if (replyUrl) await assertConfiguredUrl(replyUrl, 'channel reply', { when: 'saving' });
    const typeId = dto?.defaultTypeId && UUID.test(String(dto.defaultTypeId)) ? String(dto.defaultTypeId) : null;
    const sealed: Record<string, string | null> = {};
    for (const [k, col] of [['accessToken', 'access_token'], ['appSecret', 'app_secret'], ['verifyToken', 'verify_token'], ['signingSecret', 'signing_secret']] as Array<[string, SocialSecretColumn]>) {
      const v = dto?.[k] != null && String(dto[k]).trim() !== '' ? String(dto[k]).trim() : null;
      sealed[col] = v ? await secrets.seal(this.tenant, council, SOCIAL_SECRET(council, code, col), v) : null;
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.social_channel (code, name, platform, page_id, reply_url, default_type_id, is_active, access_token, app_secret, verify_token, signing_secret, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, platform=EXCLUDED.platform, page_id=EXCLUDED.page_id, reply_url=EXCLUDED.reply_url,
           default_type_id=EXCLUDED.default_type_id, is_active=EXCLUDED.is_active,
           access_token=COALESCE(EXCLUDED.access_token, property.social_channel.access_token), app_secret=COALESCE(EXCLUDED.app_secret, property.social_channel.app_secret),
           verify_token=COALESCE(EXCLUDED.verify_token, property.social_channel.verify_token), signing_secret=COALESCE(EXCLUDED.signing_secret, property.social_channel.signing_secret),
           updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING id`,
        [code, name, platform, pageId, replyUrl, typeId, dto?.isActive !== false, sealed.access_token, sealed.app_secret, sealed.verify_token, sealed.signing_secret, user]);
      return { id: r.rows[0].id, code };
    });
  }

  async messages(council: string, q: any) {
    const ch = q?.code ? String(q.code).toLowerCase() : null;
    return this.tenant.query<any>(council,
      `SELECT m.id, ch.name AS channel, m.direction, m.sender_name AS "senderName", m.body, m.outcome, m.detail, m.occurred_at AS "occurredAt",
              m.request_id AS "requestId", sr.reference_number AS reference, cu.full_name AS customer
         FROM property.social_message m JOIN property.social_channel ch ON ch.id=m.channel_id
         LEFT JOIN property.service_request sr ON sr.id=m.request_id LEFT JOIN property.customer cu ON cu.id=m.customer_id
        WHERE ($1::text IS NULL OR ch.code=$1) ORDER BY m.occurred_at DESC LIMIT 500`, [ch]);
  }

  async forRequest(council: string, requestId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT m.id, ch.name AS channel, ch.platform, m.direction, m.sender_name AS "senderName", m.body, m.occurred_at AS "occurredAt", u.display_name AS "sentBy"
         FROM property.social_message m JOIN property.social_channel ch ON ch.id=m.channel_id LEFT JOIN platform.app_user u ON u.id=m.sent_by
        WHERE m.request_id=$1 ORDER BY m.occurred_at`, [requestId]);
    return { messages: rows, canReply: rows.some((r: any) => r.direction === 'inbound') };
  }

  // ---- In ---------------------------------------------------------------------------
  /** Meta's webhook check when the page subscription is set up. */
  async verifyMeta(council: string, code: string, q: any) {
    const ch = await this.publicChannel(council, code, 'facebook');
    if (q?.['hub.mode'] !== 'subscribe' || !ch.verify_token || String(q?.['hub.verify_token'] || '') !== ch.verify_token) throw new UnauthorizedException('The verify token does not match.');
    return String(q?.['hub.challenge'] ?? '');
  }

  async ingestMeta(council: string, code: string, raw: Buffer | undefined, signature: string | undefined, body: any) {
    const ch = await this.publicChannel(council, code, 'facebook');
    if (!signatureOk(raw, ch.app_secret, signature)) throw new UnauthorizedException('The message signature does not match.');
    let taken = 0;
    for (const e of Array.isArray(body?.entry) ? body.entry : []) {
      for (const m of Array.isArray(e?.messaging) ? e.messaging : []) {
        if (!m?.message || m.message.is_echo || !m.sender?.id) continue;
        const text = String(m.message.text || (Array.isArray(m.message.attachments) ? '(a photo or file was sent)' : '')).trim();
        if (!text) continue;
        await this.intake(council, ch, { conversationId: String(m.sender.id), externalId: m.message.mid ? String(m.message.mid) : null, senderId: String(m.sender.id), senderName: null, text });
        taken++;
      }
    }
    return { ok: true, taken };
  }

  async ingestGeneric(council: string, code: string, raw: Buffer | undefined, signature: string | undefined, body: any) {
    const ch = await this.publicChannel(council, code, 'generic');
    if (!signatureOk(raw, ch.signing_secret, signature)) throw new UnauthorizedException('The message signature does not match.');
    const sender = body?.sender || {};
    const text = String(body?.text || '').trim();
    if (!sender.id) throw new BadRequestException('The message needs sender.id.');
    if (!text) throw new BadRequestException('The message needs text.');
    const out = await this.intake(council, ch, {
      conversationId: String(body?.conversationId || sender.id), externalId: body?.messageId ? String(body.messageId) : null,
      senderId: String(sender.id), senderName: sender.name ? String(sender.name).slice(0, 120) : null,
      email: sender.email ? String(sender.email).trim().toLowerCase() : null, phone: sender.phone ? String(sender.phone) : null, text,
    });
    return { ok: true, ...out };
  }

  /** Who the sender is in the customer register, where it can be told. */
  private async customerFor(council: string, ch: any, m: Incoming): Promise<string | null> {
    const [known] = await this.tenant.query<any>(council, `SELECT customer_id FROM property.social_identity WHERE channel_id=$1 AND sender_id=$2`, [ch.id, m.senderId]);
    if (known) return known.customer_id;
    let found: any = null;
    if (m.email) {
      [found] = await this.tenant.query<any>(council,
        `SELECT c.id FROM property.customer c WHERE c.erased_at IS NULL AND c.merged_into_id IS NULL
            AND (lower(c.email)=$1 OR EXISTS (SELECT 1 FROM property.customer_contact k WHERE k.customer_id=c.id AND lower(k.email)=$1)) ORDER BY c.created_at LIMIT 1`, [m.email]);
    }
    if (!found && m.phone) {
      [found] = await this.tenant.query<any>(council,
        `SELECT c.id FROM property.customer c WHERE c.erased_at IS NULL AND c.merged_into_id IS NULL
            AND (property.phone_key(c.phone)=property.phone_key($1) OR property.phone_key(c.mobile)=property.phone_key($1)) ORDER BY c.created_at LIMIT 1`, [m.phone]);
    }
    if (!found) return null;
    await this.tenant.withUser(council, null, (c) => c.query(`INSERT INTO property.social_identity (channel_id, sender_id, customer_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ch.id, m.senderId, found.id]));
    return found.id;
  }

  private async communicate(council: string, user: string | null, targets: Array<[string, string | null]>, direction: 'inbound' | 'outbound', subject: string, body: string) {
    await this.tenant.withUser(council, user, async (c) => {
      for (const [entity, id] of targets) {
        if (!id) continue;
        await c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by) VALUES ($1,$2,'social',$3,$4,$5,now(),$6)`,
          [entity, id, direction, subject.slice(0, 300), body, user]);
      }
    });
  }

  private async intake(council: string, ch: any, m: Incoming) {
    const label = PLATFORM_LABEL[ch.platform] || 'Social media';
    // Recorded first, so the same message id twice does nothing the second time.
    const ins = await this.tenant.withUser(council, null, (c) => c.query(
      `INSERT INTO property.social_message (channel_id, direction, conversation_id, external_id, sender_id, sender_name, body)
       VALUES ($1,'inbound',$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [ch.id, m.conversationId, m.externalId, m.senderId, m.senderName, m.text.slice(0, 8000)]));
    if (!ins.rows[0]) return { outcome: 'duplicate' };
    const msgId = ins.rows[0].id;
    await this.tenant.query(council, `UPDATE property.social_channel SET last_message_at=now() WHERE id=$1`, [ch.id]);
    const customerId = await this.customerFor(council, ch, m);
    const who = m.senderName || (customerId ? (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name : null) || `${label} user`;
    const finish = (outcome: string, requestId: string | null, detail: string | null = null) => this.tenant.withUser(council, null, (c) => c.query(
      `UPDATE property.social_message SET outcome=$2, request_id=$3, customer_id=$4, detail=$5, sender_name=COALESCE(sender_name, $6) WHERE id=$1`, [msgId, outcome, requestId, customerId, detail, who]));
    // The conversation already on an open request: a communication on it.
    const [open] = await this.tenant.query<any>(council,
      `SELECT m.request_id FROM property.social_message m JOIN property.service_request sr ON sr.id=m.request_id JOIN property.sr_status st ON st.id=sr.status_id
        WHERE m.channel_id=$1 AND m.conversation_id=$2 AND m.id<>$3 AND NOT st.is_final AND sr.deleted_at IS NULL ORDER BY m.occurred_at DESC LIMIT 1`, [ch.id, m.conversationId, msgId]);
    if (open) {
      await this.communicate(council, null, [['service_request', open.request_id], ['customer', customerId]], 'inbound', `${label} message from ${who}`, m.text);
      await finish('request_updated', open.request_id);
      return { outcome: 'request_updated', requestId: open.request_id };
    }
    if (!ch.default_type_id) {
      await finish('set_aside', null, 'The channel has no default request type, so the message was kept here and no request was made.');
      return { outcome: 'set_aside' };
    }
    const res: any = await this.sr.saveRequest(council, null, {
      typeId: ch.default_type_id, customerId: customerId || undefined, isDraft: false,
      description: `${m.text.slice(0, 7900)}\n\n(Sent by ${who} on ${ch.name}.)`,
    });
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.service_request SET channel='social' WHERE id=$1`, [res.id]));
    await this.communicate(council, null, [['service_request', res.id], ['customer', customerId]], 'inbound', `${label} message from ${who}`, m.text);
    await finish('request_created', res.id);
    return { outcome: 'request_created', requestId: res.id, reference: res.referenceNumber };
  }

  // ---- Out --------------------------------------------------------------------------
  async reply(council: string, user: string | null, requestId: string, dto: any) {
    if (!UUID.test(String(requestId))) throw new NotFoundException('Request not found');
    const text = String(dto?.message || '').trim();
    if (!text) throw new BadRequestException('Write the reply.');
    const [last] = await this.tenant.query<any>(council,
      `SELECT m.channel_id, m.conversation_id, m.sender_id, m.customer_id, ch.code FROM property.social_message m JOIN property.social_channel ch ON ch.id=m.channel_id
        WHERE m.request_id=$1 AND m.direction='inbound' ORDER BY m.occurred_at DESC LIMIT 1`, [requestId]);
    if (!last) throw new BadRequestException('This request did not come in on a social channel, so there is no conversation to reply to.');
    const ch = await this.channel(council, last.code, true);
    if (!ch.is_active) throw new BadRequestException(`The ${ch.name} channel is switched off.`);
    const [r] = await this.tenant.query<any>(council, `SELECT reference_number AS ref FROM property.service_request WHERE id=$1`, [requestId]);
    let sent: Response;
    if (ch.platform === 'facebook') {
      if (!ch.access_token) throw new BadRequestException(`The ${ch.name} channel has no page access token.`);
      sent = await fetchWithTimeout(`${graphBase()}/${encodeURIComponent(ch.page_id)}/messages?access_token=${encodeURIComponent(ch.access_token)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, timeoutMs: 15000,
        body: JSON.stringify({ recipient: { id: last.sender_id }, messaging_type: 'RESPONSE', message: { text: text.slice(0, 2000) } }),
      }).catch((e: any) => { throw new BadRequestException(`Facebook could not be reached (${String(e?.message || e)}).`); });
    } else {
      if (!ch.reply_url) throw new BadRequestException(`The ${ch.name} channel has no reply address, so replies cannot be sent to it.`);
      await assertConfiguredUrl(ch.reply_url, 'channel reply', { when: 'sending' });
      const payload = JSON.stringify({ conversationId: last.conversation_id, recipientId: last.sender_id, reference: r?.ref || null, text });
      const sig = ch.signing_secret ? `sha256=${createHmac('sha256', ch.signing_secret).update(payload).digest('hex')}` : '';
      sent = await fetchWithTimeout(ch.reply_url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(sig ? { 'X-Channel-Signature': sig } : {}) }, body: payload, timeoutMs: 15000 })
        .catch((e: any) => { throw new BadRequestException(`The channel could not be reached (${String(e?.message || e)}).`); });
    }
    if (!sent.ok) {
      const why = await sent.text().catch(() => '');
      this.log.warn(`Reply on ${ch.code} refused: ${sent.status} ${why.slice(0, 200)}`);
      throw new BadRequestException(`The reply was not accepted by ${ch.name} (${sent.status}).`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.social_message (channel_id, direction, conversation_id, sender_id, body, request_id, customer_id, outcome, sent_by) VALUES ($1,'outbound',$2,$3,$4,$5,$6,'sent',$7)`,
      [ch.id, last.conversation_id, last.sender_id, text.slice(0, 8000), requestId, last.customer_id, user]));
    await this.communicate(council, user, [['service_request', requestId], ['customer', last.customer_id]], 'outbound', `Reply on ${ch.name}`, text);
    return { ok: true, channel: ch.name };
  }
}
