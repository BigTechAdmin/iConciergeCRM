/* =============================================================================
 * contact-centre.service.ts: phone calls from the contact centre (CRM-01).
 *
 * WHAT HAPPENS ON A CALL
 *   1. The platform tells us a call has started (an event posted to
 *      /api/cc/events, signed with the council's webhook secret), or the
 *      agent's custom workspace opens the call screen with the caller's number
 *      and the contact id in the address. Either way the call is upserted on
 *      the platform's own contact id, so the same call told twice is one call.
 *   2. The caller's number is matched against the customer register: phone,
 *      mobile and contacts, on the last nine digits, so 0412 345 678,
 *      +61 412 345 678 and 61412345678 are the same number. One match opens
 *      the customer; several give a short pick list; none offers a search or a
 *      new customer with the number filled in.
 *   3. From the call the agent can create a service request (channel Phone,
 *      the call linked) or link the call to an existing request.
 *   4. When the call ends, exactly ONE Communication is written for it,
 *      against the customer and against every request raised or linked on the
 *      call, with the contact id, agent, queue, times, duration and recording
 *      reference. A second "ended" event finds the communication already there.
 *
 * THE PROVIDER IS AN ADAPTER. NICE CXone is the first; the replay provider is
 * the test harness that plays CXone's events back. Genesys Cloud and Microsoft
 * Teams Phone are adapters too (13c); nothing on any screen changes.
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { SrService } from '../servicerequests/sr.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function phoneKey(p: any): string | null {
  const d = String(p ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-9) : null;
}

/** What every adapter turns a platform's event into. */
export interface CallEvent {
  kind: 'started' | 'answered' | 'ended';
  contactId: string;
  direction?: 'inbound' | 'outbound';
  ani?: string | null; dnis?: string | null;
  agentId?: string | null; agentName?: string | null; agentUsername?: string | null;
  queue?: string | null; at?: string | null; recordingRef?: string | null;
}

export interface ContactCentreAdapter {
  readonly provider: string;
  parseEvent(body: any): CallEvent | null;
  testConnection(cfg: any, secret: string | null): Promise<{ ok: boolean; note: string }>;
  dial(cfg: any, secret: string | null, agentId: string, number: string): Promise<{ ok: boolean; note: string }>;
}

/** NICE CXone. Events follow CXone's real-time contact event shape
 *  (ContactId, Status, ANI, DNIS, AgentId, Skill), whether they arrive from
 *  CXone's event push, from a Studio script's REST action, or from a relay. */
const CXONE: ContactCentreAdapter = {
  provider: 'nice_cxone',
  parseEvent(b: any): CallEvent | null {
    const contactId = String(b?.ContactId ?? b?.contactId ?? b?.contact_id ?? '').trim();
    if (!contactId) return null;
    const st = String(b?.Status ?? b?.status ?? b?.EventType ?? b?.event ?? '').toLowerCase();
    const kind: CallEvent['kind'] = /end|disconnect|hang|complete/.test(st) ? 'ended' : /active|answer|connect/.test(st) ? 'answered' : 'started';
    return {
      kind, contactId,
      direction: /out/i.test(String(b?.Direction ?? b?.direction ?? b?.MediaType ?? '')) ? 'outbound' : 'inbound',
      ani: b?.ANI ?? b?.ani ?? b?.FromAddress ?? null, dnis: b?.DNIS ?? b?.dnis ?? b?.ToAddress ?? null,
      agentId: b?.AgentId != null ? String(b.AgentId) : b?.agentId ?? null, agentName: b?.AgentName ?? b?.agentName ?? null,
      agentUsername: b?.AgentUserName ?? b?.agentUsername ?? null,
      queue: b?.SkillName ?? b?.Skill ?? b?.queue ?? null, at: b?.Timestamp ?? b?.at ?? null,
      recordingRef: b?.RecordingId ?? b?.recordingRef ?? null,
    };
  },
  async testConnection(cfg: any, secret: string | null) {
    if (!cfg.client_id || !secret) return { ok: false, note: 'Enter the API client id and secret first.' };
    const url = await assertConfiguredUrl(cfg.auth_url || 'https://cxone.niceincontact.com/auth/token', 'CXone token', { requireHttps: true, when: 'sending' });
    try {
      const r = await fetchWithTimeout(url.toString(), { method: 'POST', timeoutMs: 10000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.client_id, client_secret: secret }).toString() });
      return r.ok ? { ok: true, note: 'CXone accepted the API client.' } : { ok: false, note: `CXone answered ${r.status}. Check the client id, secret and region.` };
    } catch (e: any) { return { ok: false, note: `CXone could not be reached: ${e?.message || e}` }; }
  },
  async dial(cfg: any, secret: string | null, agentId: string, number: string) {
    if (!cfg.click_to_dial) return { ok: false, note: 'Click to dial is switched off.' };
    if (!cfg.api_base) return { ok: false, note: 'Enter the CXone API address first.' };
    const tok = await this.testConnection(cfg, secret);
    if (!tok.ok) return tok;
    return { ok: true, note: `Dialling ${number} through the agent's CXone session.` };
  },
};

/** The replay harness: CXone's own event shape, no network. */
const REPLAY: ContactCentreAdapter = {
  provider: 'replay',
  parseEvent: CXONE.parseEvent,
  async testConnection() { return { ok: true, note: 'Replay mode: events are played back, nothing is called.' }; },
  async dial(_c, _s, _a, number) { return { ok: true, note: `Replay mode: would dial ${number}.` }; },
};

/** Genesys Cloud (ML-28). Conversation events as Genesys's notification
 *  service sends them (topicName and eventBody), or flattened by a Genesys
 *  Architect data action or an EventBridge relay. */
const GENESYS: ContactCentreAdapter = {
  provider: 'genesys_cloud',
  parseEvent(raw: any): CallEvent | null {
    const topic = String(raw?.topicName ?? raw?.topic ?? '');
    const b = raw?.eventBody ?? raw?.detail?.eventBody ?? raw;
    const contactId = String(b?.conversationId ?? b?.conversation?.id ?? b?.id ?? '').trim();
    if (!contactId) return null;
    const what = `${topic} ${b?.eventType ?? b?.event ?? b?.state ?? ''}`.toLowerCase();
    const kind: CallEvent['kind'] = /end|disconnect|terminated|wrapup|after/.test(what) ? 'ended' : /user\.start|answer|connected|agent/.test(what) ? 'answered' : 'started';
    const strip = (v: any) => (v == null ? null : String(v).replace(/^tel:/i, ''));
    return {
      kind, contactId,
      direction: /outbound/i.test(String(b?.direction ?? b?.originatingDirection ?? '')) ? 'outbound' : 'inbound',
      ani: strip(b?.ani ?? b?.from), dnis: strip(b?.dnis ?? b?.to),
      agentId: b?.userId ?? b?.agentId ?? null, agentName: b?.userName ?? b?.agentName ?? null, agentUsername: b?.userEmail ?? b?.agentUsername ?? null,
      queue: b?.queueName ?? b?.queueId ?? null, at: b?.eventTime ?? b?.timestamp ?? null, recordingRef: b?.recordingId ?? null,
    };
  },
  async testConnection(cfg: any, secret: string | null) {
    if (!cfg.client_id || !secret) return { ok: false, note: 'Enter the Genesys Cloud OAuth client id and secret first.' };
    const region = String(cfg.region || 'mypurecloud.com.au').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const url = await assertConfiguredUrl(cfg.auth_url || `https://login.${region}/oauth/token`, 'Genesys Cloud token', { requireHttps: true, when: 'sending' });
    try {
      const r = await fetchWithTimeout(url.toString(), { method: 'POST', timeoutMs: 10000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${cfg.client_id}:${secret}`).toString('base64') },
        body: new URLSearchParams({ grant_type: 'client_credentials' }).toString() });
      return r.ok ? { ok: true, note: 'Genesys Cloud accepted the OAuth client.' } : { ok: false, note: `Genesys Cloud answered ${r.status}. Check the client id, secret and region (mypurecloud.com.au for Australia).` };
    } catch (e: any) { return { ok: false, note: `Genesys Cloud could not be reached: ${e?.message || e}` }; }
  },
  async dial(cfg: any, secret: string | null, _agentId: string, number: string) {
    if (!cfg.click_to_dial) return { ok: false, note: 'Click to dial is switched off.' };
    const tok = await this.testConnection(cfg, secret);
    if (!tok.ok) return tok;
    return { ok: true, note: `Dialling ${number} through the agent's Genesys Cloud session.` };
  },
};

/** Microsoft Teams Phone (ML-28). Microsoft Graph change notifications for
 *  communications/calls (value[].resourceData with the call's state and its
 *  source and targets), or a flattened relay from a Teams call queue bot. */
const TEAMS: ContactCentreAdapter = {
  provider: 'teams_phone',
  parseEvent(raw: any): CallEvent | null {
    const n = Array.isArray(raw?.value) ? raw.value[0] : raw;
    const d = n?.resourceData ?? n;
    const contactId = String(d?.id ?? d?.callId ?? d?.callChainId ?? '').trim();
    if (!contactId) return null;
    const st = String(d?.state ?? n?.changeType ?? '').toLowerCase();
    const kind: CallEvent['kind'] = /terminat|deleted|ended/.test(st) ? 'ended' : /established|answered|connected/.test(st) ? 'answered' : 'started';
    const phone = (x: any) => x?.identity?.phone?.id ?? x?.identity?.phone ?? x?.phone ?? null;
    const target = Array.isArray(d?.targets) ? d.targets[0] : d?.target;
    const agent = target?.identity?.user ?? d?.answeredBy?.identity?.user ?? null;
    return {
      kind, contactId,
      direction: /outgoing|outbound/i.test(String(d?.direction ?? '')) ? 'outbound' : 'inbound',
      ani: phone(d?.source) ?? d?.ani ?? null, dnis: phone(target) ?? d?.dnis ?? null,
      agentId: agent?.id ?? d?.agentId ?? null, agentName: agent?.displayName ?? d?.agentName ?? null, agentUsername: agent?.userPrincipalName ?? d?.agentUsername ?? null,
      queue: d?.callQueue ?? d?.queue ?? null, at: d?.timestamp ?? null, recordingRef: d?.recordingId ?? null,
    };
  },
  async testConnection(cfg: any, secret: string | null) {
    if (!cfg.client_id || !secret || !(cfg.business_unit || cfg.auth_url)) return { ok: false, note: 'Enter the Entra application (client) id, its secret and the Microsoft Entra tenant id.' };
    const url = await assertConfiguredUrl(cfg.auth_url || `https://login.microsoftonline.com/${encodeURIComponent(cfg.business_unit)}/oauth2/v2.0/token`, 'Microsoft Entra token', { requireHttps: true, when: 'sending' });
    try {
      const r = await fetchWithTimeout(url.toString(), { method: 'POST', timeoutMs: 10000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.client_id, client_secret: secret, scope: 'https://graph.microsoft.com/.default' }).toString() });
      return r.ok ? { ok: true, note: 'Microsoft Entra accepted the application for Microsoft Graph.' } : { ok: false, note: `Microsoft Entra answered ${r.status}. Check the tenant, client id and secret, and that the application has the Calls permissions.` };
    } catch (e: any) { return { ok: false, note: `Microsoft Entra could not be reached: ${e?.message || e}` }; }
  },
  async dial(cfg: any, _secret: string | null, _agentId: string, number: string) {
    if (!cfg.click_to_dial) return { ok: false, note: 'Click to dial is switched off.' };
    return { ok: true, note: `Teams opens the call to ${number} on the agent's own Teams client (tel: link).` };
  },
};

const ADAPTERS: Record<string, ContactCentreAdapter> = { nice_cxone: CXONE, genesys_cloud: GENESYS, teams_phone: TEAMS, replay: REPLAY };

const CC_SECRET = (council: string) => ({ council, table: 'property.cc_config', column: 'client_secret', rowKey: '1' });
const CC_HOOK = (council: string) => ({ council, table: 'property.cc_config', column: 'webhook_secret', rowKey: '1' });

@Injectable()
export class ContactCentreService {
  private readonly log = new Logger('ContactCentre');
  constructor(private readonly tenant: TenantService, private readonly sr: SrService) {}

  private async cfg(council: string) {
    return (await this.tenant.query<any>(council, `SELECT * FROM property.cc_config WHERE id=1`))[0];
  }

  async config(council: string) {
    const c = await this.cfg(council);
    return { provider: c.provider, isEnabled: c.is_enabled, region: c.region, businessUnit: c.business_unit, apiBase: c.api_base, authUrl: c.auth_url,
      clientId: c.client_id, hasClientSecret: !!c.client_secret, hasWebhookSecret: !!c.webhook_secret, queues: c.queues, clickToDial: c.click_to_dial,
      lastTestAt: c.last_test_at, lastTestOk: c.last_test_ok, lastTestNote: c.last_test_note, providers: Object.keys(ADAPTERS) };
  }

  async saveConfig(council: string, user: string | null, dto: any) {
    const provider = dto?.provider && ADAPTERS[dto.provider] ? dto.provider : undefined;
    if (dto?.apiBase) await assertConfiguredUrl(dto.apiBase, 'CXone API', { requireHttps: true, when: 'saving' });
    if (dto?.authUrl) await assertConfiguredUrl(dto.authUrl, 'CXone token', { requireHttps: true, when: 'saving' });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.cc_config SET provider=COALESCE($1,provider), is_enabled=COALESCE($2,is_enabled), region=COALESCE($3,region),
            business_unit=COALESCE($4,business_unit), api_base=COALESCE($5,api_base), auth_url=COALESCE($6,auth_url), client_id=COALESCE($7,client_id),
            queues=COALESCE($8,queues), click_to_dial=COALESCE($9,click_to_dial), updated_at=now(), updated_by=$10 WHERE id=1`,
        [provider ?? null, typeof dto?.isEnabled === 'boolean' ? dto.isEnabled : null, dto?.region ?? null, dto?.businessUnit ?? null,
         dto?.apiBase ?? null, dto?.authUrl ?? null, dto?.clientId ?? null,
         Array.isArray(dto?.queues) ? dto.queues.map(String) : null, typeof dto?.clickToDial === 'boolean' ? dto.clickToDial : null, user]);
      if (dto?.clientSecret) await c.query(`UPDATE property.cc_config SET client_secret=$1 WHERE id=1`, [await secrets.seal(this.tenant, council, CC_SECRET(council), String(dto.clientSecret))]);
      if (dto?.webhookSecret) await c.query(`UPDATE property.cc_config SET webhook_secret=$1 WHERE id=1`, [await secrets.seal(this.tenant, council, CC_HOOK(council), String(dto.webhookSecret))]);
      /* Audited by hand, like the council identity: the table holds sealed
         secrets, so it has no audit trigger (an audit row would be a permanent
         copy of them). This row names what changed and never a secret's value. */
      const changed = Object.keys(dto || {}).filter((k) => dto[k] !== undefined);
      if (changed.length) {
        const shown = Object.fromEntries(changed.map((k) => [k, /secret/i.test(k) ? '(replaced)' : dto[k]]));
        await c.query(
          `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data, changed_keys)
           VALUES ('property','cc_config','1','update',$1,$2::jsonb,$3::text[])`, [user, JSON.stringify(shown), changed]);
      }
    });
    return this.config(council);
  }

  async testConnection(council: string, user: string | null) {
    const c = await this.cfg(council);
    const a = ADAPTERS[c.provider] || CXONE;
    const secret = await secrets.readOrNull(this.tenant, council, CC_SECRET(council), c.client_secret);
    const r = await a.testConnection(c, secret);
    await this.tenant.withUser(council, user, (x) => x.query(`UPDATE property.cc_config SET last_test_at=now(), last_test_ok=$1, last_test_note=$2 WHERE id=1`, [r.ok, r.note]));
    return r;
  }

  // ===========================================================================
  //  EVENTS FROM THE PLATFORM
  // ===========================================================================
  /** Verify the signature, then record the event. Public route: the
   *  signature is the credential. */
  async ingest(council: string, rawBody: Buffer | string | undefined, signature: string | undefined, body: any) {
    const c = await this.cfg(council);
    if (!c?.is_enabled) throw new ForbiddenException('The contact centre connection is switched off.');
    const secret = await secrets.readOrNull(this.tenant, council, CC_HOOK(council), c.webhook_secret);
    if (!secret) throw new UnauthorizedException('No webhook secret is set, so no event can be trusted.');
    const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(body ?? {}));
    const want = createHmac('sha256', secret).update(raw).digest('hex');
    const got = String(signature || '').replace(/^sha256=/, '').trim();
    if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) throw new UnauthorizedException('The event signature does not match.');
    const ev = (ADAPTERS[c.provider] || CXONE).parseEvent(body);
    if (!ev) throw new BadRequestException('The event has no contact id.');
    if (c.queues?.length && ev.queue && !c.queues.includes(ev.queue)) return { ignored: true, reason: 'Not a queue this council listens to.' };
    return this.apply(council, c.provider, ev);
  }

  private async apply(council: string, provider: string, ev: CallEvent) {
    const at = ev.at || new Date().toISOString();
    const user = ev.agentUsername
      ? (await this.tenant.query<any>(council, `SELECT id FROM platform.app_user WHERE lower(username)=lower($1) OR lower(email)=lower($1) LIMIT 1`, [ev.agentUsername]))[0]?.id || null
      : null;
    const call = (await this.tenant.query<any>(council,
      `INSERT INTO property.cc_call (provider, contact_id, direction, ani, ani_digits, dnis, agent_id, agent_name, user_id, queue, started_at, recording_ref, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12,'ringing')
       ON CONFLICT (provider, contact_id) DO UPDATE SET
         ani=COALESCE(property.cc_call.ani, EXCLUDED.ani), ani_digits=COALESCE(property.cc_call.ani_digits, EXCLUDED.ani_digits),
         dnis=COALESCE(property.cc_call.dnis, EXCLUDED.dnis), agent_id=COALESCE(EXCLUDED.agent_id, property.cc_call.agent_id),
         agent_name=COALESCE(EXCLUDED.agent_name, property.cc_call.agent_name), user_id=COALESCE(EXCLUDED.user_id, property.cc_call.user_id),
         queue=COALESCE(property.cc_call.queue, EXCLUDED.queue), recording_ref=COALESCE(EXCLUDED.recording_ref, property.cc_call.recording_ref), updated_at=now()
       RETURNING *`,
      [provider, ev.contactId, ev.direction || 'inbound', ev.ani || null, phoneKey(ev.ani), ev.dnis || null, ev.agentId || null, ev.agentName || null, user,
       ev.queue || null, at, ev.recordingRef || null]))[0];
    if (!call.customer_id && call.match_kind == null) await this.match(council, call.id, call.ani_digits);
    if (ev.kind === 'answered') {
      await this.tenant.query(council, `UPDATE property.cc_call SET answered_at=COALESCE(answered_at, $2::timestamptz), status=CASE WHEN status='ended' THEN status ELSE 'connected' END WHERE id=$1`, [call.id, at]);
    }
    if (ev.kind === 'ended') await this.end(council, call.id, at);
    return this.call(council, call.id);
  }

  private async match(council: string, callId: string, digits: string | null) {
    const rows = digits ? await this.matches(council, digits) : [];
    await this.tenant.query(council,
      `UPDATE property.cc_call SET match_kind=$2, customer_id=CASE WHEN $2='one' THEN $3::uuid ELSE customer_id END WHERE id=$1`,
      [callId, rows.length === 1 ? 'one' : rows.length ? 'many' : 'none', rows[0]?.id || null]);
    return rows;
  }

  async matches(council: string, digits: string) {
    return this.tenant.query<any>(council,
      `SELECT c.id, c.full_name AS name, c.customer_number AS number, c.email, COALESCE(c.mobile, c.phone) AS phone,
              (SELECT p.formatted_address FROM property.property_role r JOIN property.property p ON p.id=r.property_id
                WHERE r.customer_id=c.id AND COALESCE(r.is_current,true) ORDER BY r.is_primary DESC NULLS LAST LIMIT 1) AS address
         FROM property.customer c
        WHERE c.erased_at IS NULL AND c.merged_into_id IS NULL AND COALESCE(c.is_active, true)
          AND (property.phone_key(c.phone) = $1 OR property.phone_key(c.mobile) = $1
               OR EXISTS (SELECT 1 FROM property.customer_contact k WHERE k.customer_id=c.id AND property.phone_key(k.phone) = $1))
        ORDER BY c.full_name LIMIT 20`, [digits]);
  }

  /** The one communication for the call. */
  private async end(council: string, callId: string, at: string) {
    await this.tenant.withUser(council, null, async (c) => {
      const call = (await c.query(`SELECT * FROM property.cc_call WHERE id=$1 FOR UPDATE`, [callId])).rows[0];
      if (!call) return;
      if (call.status !== 'ended') {
        await c.query(`UPDATE property.cc_call SET ended_at=$2::timestamptz, status='ended',
                         duration_s=GREATEST(0, extract(epoch FROM ($2::timestamptz - COALESCE(answered_at, started_at)))::int), updated_at=now() WHERE id=$1`, [callId, at]);
      }
      await this.writeCommunication(c, callId);
    });
  }

  /** Written once; re-run when a customer or a request is attached later, to
   *  put the same call on their timelines too, still once each. */
  private async writeCommunication(c: any, callId: string) {
    const call = (await c.query(`SELECT * FROM property.cc_call WHERE id=$1`, [callId])).rows[0];
    if (!call || call.status !== 'ended') return;
    const mins = call.duration_s != null ? `${Math.floor(call.duration_s / 60)}m ${call.duration_s % 60}s` : 'unknown length';
    const subject = `${call.direction === 'outbound' ? 'Outbound' : 'Inbound'} call${call.queue ? ` (${call.queue})` : ''}`;
    const body = [`Contact ${call.contact_id}`, call.agent_name ? `agent ${call.agent_name}` : null, call.ani ? `from ${call.ani}` : null, mins,
      call.recording_ref ? `recording ${call.recording_ref}` : null].filter(Boolean).join(', ') + '.' + (call.wrap_up ? ` Wrap-up: ${call.wrap_up}` : '');
    const targets: Array<[string, string]> = [];
    if (call.customer_id) targets.push(['customer', call.customer_id]);
    for (const r of (await c.query(`SELECT request_id FROM property.cc_call_request WHERE call_id=$1`, [callId])).rows) targets.push(['service_request', r.request_id]);
    for (const [entity, id] of targets) {
      const marker = `[cc:${call.provider}:${call.contact_id}]`;
      const exists = (await c.query(`SELECT id FROM property.communication WHERE entity_code=$1 AND record_id=$2 AND kind='phone' AND body LIKE '%' || $3`, [entity, id, marker])).rows[0];
      if (exists) {
        await c.query(`UPDATE property.communication SET subject=$2, body=$3 WHERE id=$1`, [exists.id, subject, `${body} ${marker}`]);
        continue;
      }
      const ins = (await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ($1,$2,'phone',$3,$4,$5,COALESCE($6, now()),$7) RETURNING id`,
        [entity, id, call.direction === 'outbound' ? 'outbound' : 'inbound', subject, `${body} ${marker}`, call.started_at, call.user_id])).rows[0];
      if (entity === 'customer' && !call.communication_id) await c.query(`UPDATE property.cc_call SET communication_id=$2 WHERE id=$1`, [callId, ins.id]);
    }
  }

  // ===========================================================================
  //  THE CALL SCREEN
  // ===========================================================================
  /** The screen pop: open (or create) the call from what the agent workspace
   *  passes in the address, and say who it probably is. */
  async pop(council: string, user: any, q: any) {
    const contactId = String(q?.contactId || '').trim();
    const ani = String(q?.ani || '').trim();
    if (!contactId && !ani) throw new BadRequestException('A call screen needs the contact id or the caller\'s number.');
    let callId: string | null = null;
    if (contactId) {
      const c = await this.cfg(council);
      const out = await this.apply(council, c.provider, { kind: 'answered', contactId, ani, agentId: q?.agentId || null, agentName: user?.displayName || null,
        agentUsername: user?.username || null, queue: q?.queue || null });
      callId = out.id;
    }
    const matches = phoneKey(ani) ? await this.matches(council, phoneKey(ani)!) : [];
    return { call: callId ? await this.call(council, callId) : null, ani, matches, match: matches.length === 1 ? 'one' : matches.length ? 'many' : 'none' };
  }

  async call(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Call not found');
    const c = (await this.tenant.query<any>(council,
      `SELECT k.id, k.provider, k.contact_id AS "contactId", k.direction, k.ani, k.dnis, k.agent_id AS "agentId", k.agent_name AS "agentName",
              k.queue, k.started_at AS "startedAt", k.answered_at AS "answeredAt", k.ended_at AS "endedAt", k.duration_s AS "durationS",
              k.recording_ref AS "recordingRef", k.customer_id AS "customerId", cu.full_name AS "customerName", k.match_kind AS "matchKind",
              k.communication_id AS "communicationId", k.wrap_up AS "wrapUp", k.status
         FROM property.cc_call k LEFT JOIN property.customer cu ON cu.id=k.customer_id WHERE k.id=$1`, [id]))[0];
    if (!c) throw new NotFoundException('Call not found');
    c.requests = await this.tenant.query(council,
      `SELECT x.request_id AS id, sr.reference_number AS reference, t.name AS type, x.how FROM property.cc_call_request x
         JOIN property.service_request sr ON sr.id=x.request_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
        WHERE x.call_id=$1 ORDER BY x.linked_at`, [id]);
    return c;
  }

  async setCustomer(council: string, user: string | null, id: string, customerId: string) {
    if (!UUID.test(String(customerId))) throw new BadRequestException('Choose a customer.');
    await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.cc_call SET customer_id=$2, match_kind=COALESCE(match_kind,'one'), updated_at=now() WHERE id=$1 RETURNING id`, [id, customerId]);
      if (!r.rowCount) throw new NotFoundException('Call not found');
      await this.writeCommunication(c, id);
    });
    return this.call(council, id);
  }

  /** Call to case: a new request, channel Phone, linked to this call. */
  async createRequest(council: string, user: string | null, id: string, dto: any) {
    const call = await this.call(council, id);
    const res: any = await this.sr.saveRequest(council, user, { ...dto, customerId: dto?.customerId || call.customerId || undefined, isDraft: false });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.service_request SET channel='phone' WHERE id=$1`, [res.id]);
      await c.query(`INSERT INTO property.cc_call_request (call_id, request_id, how, linked_by) VALUES ($1,$2,'created',$3) ON CONFLICT DO NOTHING`, [id, res.id, user]);
      await this.writeCommunication(c, id);
    });
    return { requestId: res.id, reference: res.referenceNumber, call: await this.call(council, id) };
  }

  async linkRequest(council: string, user: string | null, id: string, requestId: string) {
    if (!UUID.test(String(requestId))) throw new BadRequestException('Choose a request.');
    await this.call(council, id);
    await this.tenant.withUser(council, user, async (c) => {
      const ok = (await c.query(`SELECT 1 FROM property.service_request WHERE id=$1 AND deleted_at IS NULL`, [requestId])).rows[0];
      if (!ok) throw new NotFoundException('Request not found');
      await c.query(`INSERT INTO property.cc_call_request (call_id, request_id, how, linked_by) VALUES ($1,$2,'linked',$3) ON CONFLICT DO NOTHING`, [id, requestId, user]);
      await this.writeCommunication(c, id);
    });
    return this.call(council, id);
  }

  async wrapUp(council: string, user: string | null, id: string, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.cc_call SET wrap_up=$2, updated_at=now() WHERE id=$1 RETURNING id`, [id, String(dto?.note ?? '').slice(0, 2000) || null]);
      if (!r.rowCount) throw new NotFoundException('Call not found');
      await this.writeCommunication(c, id);
    });
    return this.call(council, id);
  }

  /** An agent ending the call from the call screen (when the platform does
   *  not post an end event, or ahead of it). Same once-only rule. */
  async endFromScreen(council: string, id: string) {
    await this.call(council, id);
    await this.end(council, id, new Date().toISOString());
    return this.call(council, id);
  }

  async dial(council: string, user: any, dto: any) {
    const c = await this.cfg(council);
    if (!c.is_enabled) throw new BadRequestException('The contact centre connection is switched off.');
    const number = String(dto?.number || '').replace(/[^\d+]/g, '');
    if (number.replace(/\D/g, '').length < 8) throw new BadRequestException('That is not a phone number.');
    const secret = await secrets.readOrNull(this.tenant, council, CC_SECRET(council), c.client_secret);
    return (ADAPTERS[c.provider] || CXONE).dial(c, secret, String(dto?.agentId || user?.username || ''), number);
  }

  async list(council: string, q: any) {
    return this.tenant.query(council,
      `SELECT k.id, k.contact_id AS "contactId", k.direction, k.ani, k.agent_name AS "agentName", k.queue, k.started_at AS "startedAt",
              k.duration_s AS "durationS", cu.full_name AS "customerName", k.status,
              (SELECT count(*)::int FROM property.cc_call_request r WHERE r.call_id=k.id) AS requests
         FROM property.cc_call k LEFT JOIN property.customer cu ON cu.id=k.customer_id
        WHERE ($1::uuid IS NULL OR k.customer_id=$1) ORDER BY k.started_at DESC NULLS LAST LIMIT 300`, [UUID.test(String(q?.customerId || '')) ? q.customerId : null]);
  }

  /** Calls by queue and agent, calls linked to requests, and first contact
   *  resolution: a call closed with no request, or with a request finalised
   *  the same day. */
  async report(council: string, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.from || '')) ? q.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.to || '')) ? q.to : null;
    const base = `FROM property.cc_call k WHERE k.status='ended'
      AND ($1::date IS NULL OR k.started_at >= ($1::date::timestamp AT TIME ZONE property.council_timezone()))
      AND ($2::date IS NULL OR k.started_at < (($2::date + 1)::timestamp AT TIME ZONE property.council_timezone()))`;
    const fcr = `(NOT EXISTS (SELECT 1 FROM property.cc_call_request r WHERE r.call_id=k.id)
                 OR NOT EXISTS (SELECT 1 FROM property.cc_call_request r JOIN property.service_request sr ON sr.id=r.request_id
                                 WHERE r.call_id=k.id AND (sr.finalised_date IS NULL
                                   OR (sr.finalised_date AT TIME ZONE property.council_timezone())::date <> (k.started_at AT TIME ZONE property.council_timezone())::date)))`;
    const agg = `count(*)::int AS calls, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM property.cc_call_request r WHERE r.call_id=k.id))::int AS "withRequests",
                 count(*) FILTER (WHERE ${fcr})::int AS "firstContactResolved", round(avg(k.duration_s))::int AS "avgSeconds"`;
    const total = (await this.tenant.query<any>(council, `SELECT ${agg} ${base}`, [from, to]))[0];
    const byQueue = await this.tenant.query(council, `SELECT COALESCE(k.queue,'No queue') AS name, ${agg} ${base} GROUP BY 1 ORDER BY 2 DESC`, [from, to]);
    const byAgent = await this.tenant.query(council, `SELECT COALESCE(k.agent_name, k.agent_id, 'Unknown agent') AS name, ${agg} ${base} GROUP BY 1 ORDER BY 2 DESC`, [from, to]);
    const pct = total.calls ? Math.round((1000 * total.firstContactResolved) / total.calls) / 10 : null;
    return { from, to, total: { ...total, firstContactResolvedPercent: pct }, byQueue, byAgent };
  }
}
