import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl } from '../common/http-client';
import { secrets } from '../identity/secret-store';
import { SMS_PROVIDER_KEY } from './sms-secret';

/* =============================================================================
 * SENDING A TEXT (BR-E03; migration 0352)
 *
 * The one place a text leaves LGERP. Both SMS paths (notifications and a text
 * an officer sends from Customer 360) call send(); the outbound gate that stops
 * a test or training copy texting anybody has already run in each caller.
 * ========================================================================== */
const PROVIDERS = ['none', 'messagemedia', 'clickatell', 'generic_http'];
const MM_DEFAULT = 'https://api.messagemedia.com/v1/messages';
/* Build 40 (Changes for Claude version 10): Clickatell's One API. The key from the
   Clickatell portal goes in the Authorization header as it is (no "Bearer"), and the
   number is sent in international form without the plus. */
const CLICKATELL_DEFAULT = 'https://platform.clickatell.com/v1/message';

export function normaliseMobile(raw: string): string {
  const d = String(raw || '').replace(/[^\d+]/g, '');
  if (/^04\d{8}$/.test(d)) return '+61' + d.slice(1);
  if (/^614\d{8}$/.test(d)) return '+' + d;
  if (/^\+614\d{8}$/.test(d)) return d;
  if (/^\+\d{8,15}$/.test(d)) return d;
  throw new BadRequestException(`"${raw}" is not a mobile number a text can be sent to.`);
}

@Injectable()
export class SmsService {
  constructor(private readonly tenant: TenantService) {}

  private async row(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT sms_sender_id AS sender, gateway_mode AS mode, sms_provider AS provider, sms_api_url AS url,
              sms_api_username AS username, sms_api_key AS key, sms_data_location AS location
         FROM property.messaging_settings WHERE id=1`);
    return s || { sender: 'Council', mode: 'simulator', provider: 'none' };
  }

  /** What the administration screen may see. Never the key. */
  async settings(council: string) {
    const s = await this.row(council);
    return { senderId: s.sender, mode: s.mode, provider: s.provider, apiUrl: s.url, username: s.username,
      hasKey: !!s.key, dataLocation: s.location, live: s.mode === 'live' && s.provider !== 'none' };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const provider = dto.provider === undefined ? undefined : String(dto.provider);
    if (provider !== undefined && !PROVIDERS.includes(provider)) throw new BadRequestException('The provider is MessageMedia, Clickatell, a generic HTTPS gateway, or none.');
    const mode = dto.mode === undefined ? undefined : String(dto.mode);
    if (mode !== undefined && !['simulator', 'live'].includes(mode)) throw new BadRequestException('SMS runs in simulator or live mode.');
    const url = dto.apiUrl === undefined ? undefined : (String(dto.apiUrl || '').trim() || null);
    if (url) await assertConfiguredUrl(url, 'SMS provider', { when: 'saving', requireHttps: true });
    const sender = dto.senderId === undefined ? undefined : String(dto.senderId || '').trim();
    if (sender !== undefined && !/^([A-Za-z0-9 ]{1,11}|\+?\d{6,15})$/.test(sender)) throw new BadRequestException('A sender is up to 11 letters and numbers, or a phone number.');
    const supplied = dto.apiKey != null && String(dto.apiKey).trim() !== '' ? String(dto.apiKey).trim() : null;
    const sealed = supplied ? await secrets.seal(this.tenant, council, SMS_PROVIDER_KEY(council), supplied) : null;
    const cur = await this.row(council);
    const nextProvider = provider ?? cur.provider; const nextMode = mode ?? cur.mode;
    if (nextMode === 'live') {
      if (nextProvider === 'none') throw new BadRequestException('Choose a provider before switching texts to live.');
      if (!(sealed || (cur.key && dto.clearKey !== true))) throw new BadRequestException('Enter the provider\'s key before switching texts to live.');
      if (nextProvider === 'generic_http' && !(url ?? cur.url)) throw new BadRequestException('A generic gateway needs its address.');
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.messaging_settings SET
           sms_provider=COALESCE($1, sms_provider), gateway_mode=COALESCE($2, gateway_mode),
           sms_api_url=CASE WHEN $3::boolean THEN $4 ELSE sms_api_url END,
           sms_api_username=CASE WHEN $5::boolean THEN $6 ELSE sms_api_username END,
           sms_api_key=CASE WHEN $7::boolean THEN NULL ELSE COALESCE($8, sms_api_key) END,
           sms_sender_id=COALESCE($9, sms_sender_id),
           sms_data_location=CASE WHEN $10::boolean THEN $11 ELSE sms_data_location END,
           updated_at=now() WHERE id=1`,
        [provider ?? null, mode ?? null, dto.apiUrl !== undefined, url ?? null, dto.username !== undefined, dto.username ? String(dto.username).trim() : null,
         dto.clearKey === true, sealed, sender ?? null, dto.dataLocation !== undefined, dto.dataLocation ? String(dto.dataLocation).trim().slice(0, 200) : null]);
    });
    return this.settings(council);
  }

  /** Send one text. Returns `simulated: true` when the council has not
      switched texts to live, so callers record it honestly. */
  async send(council: string, to: string, text: string): Promise<{ simulated: boolean; providerId?: string | null; from: string }> {
    const s = await this.row(council);
    if (s.mode !== 'live') return { simulated: true, from: s.sender };
    if (s.provider === 'none') throw new Error('SMS is set to live mode but no SMS provider is configured. Set Administration → Integrations → All Integrations → SMS back to simulator, or configure a provider.');
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const key = await secrets.readOrNull(this.tenant, council, SMS_PROVIDER_KEY(council), s.key);
    if (!key) throw new Error('The SMS provider key could not be read. Enter it again in Administration → Integrations → All Integrations → SMS.');
    const dest = normaliseMobile(to);
    const body = String(text || '').slice(0, 1600);
    let res: Response;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      if (s.provider === 'messagemedia') {
        const url = s.url || MM_DEFAULT;
        await assertConfiguredUrl(url, 'SMS provider', { requireHttps: true });
        res = await fetch(url, {
          method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(`${s.username || ''}:${key}`).toString('base64') },
          body: JSON.stringify({ messages: [{ content: body, destination_number: dest, format: 'SMS', ...(s.sender && /^\+?\d+$/.test(s.sender) ? { source_number: s.sender } : s.sender ? { source_number: s.sender, source_number_type: 'ALPHANUMERIC' } : {}) }] }),
        });
      } else if (s.provider === 'clickatell') {
        const url = s.url || CLICKATELL_DEFAULT;
        await assertConfiguredUrl(url, 'SMS provider', { requireHttps: true });
        res = await fetch(url, {
          method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: key },
          body: JSON.stringify({ messages: [{ channel: 'sms', to: dest.replace(/^\+/, ''), content: body, ...(s.sender && /^\+?\d{6,15}$/.test(s.sender) ? { from: s.sender.replace(/^\+/, '') } : {}) }] }),
        });
      } else {
        await assertConfiguredUrl(s.url, 'SMS provider', { requireHttps: true });
        res = await fetch(s.url, {
          method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ to: dest, from: s.sender, text: body }),
        });
      }
    } catch (e: any) {
      throw new Error(`The SMS provider could not be reached: ${e?.name === 'AbortError' ? 'it did not answer within 15 seconds' : (e?.message || e)}`);
    } finally { clearTimeout(timer); }
    const out = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`The SMS provider refused the text (${res.status}) ${out.slice(0, 200)}`.trim());
    let id: string | null = null;
    try {
      const j = JSON.parse(out);
      // Clickatell answers 202 with each message accepted or not, so a refusal can arrive with a success status.
      const m = j?.messages?.[0];
      if (s.provider === 'clickatell' && m && (m.accepted === false || m.error)) {
        throw new Error(`Clickatell refused the text: ${typeof m.error === 'object' ? (m.error?.description || JSON.stringify(m.error)) : (m.error || m.errorDescription || 'not accepted')}`.slice(0, 300));
      }
      id = m?.message_id || m?.apiMessageId || j?.id || j?.messageId || null;
    } catch (e: any) { if (/Clickatell refused/.test(String(e?.message))) throw e; /* no body */ }
    return { simulated: false, providerId: id, from: s.sender };
  }
}
