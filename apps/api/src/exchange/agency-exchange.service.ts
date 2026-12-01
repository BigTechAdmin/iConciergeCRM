/* =============================================================================
 * OUTSIDE CONNECTIONS (the Market Leadership Requirements, ML-02 to ML-05;
 * migration 0469)
 *
 * The coverage record called four connections seams: the data, the screens and
 * the record keeping were real, and nothing reached the outside party. This is
 * the one piece of code that now sends to them:
 *
 *   planning_portal  determinations, requests for further information and
 *                    status updates, back to the NSW Planning Portal (ML-02)
 *   fines_referral   an overdue penalty notice referred to the fines
 *                    enforcement agency, Revenue NSW in NSW (ML-03)
 *   pet_registry     registrations, changes of owner and declarations to the
 *                    NSW Pet Registry (ML-04)
 *   transcription    a meeting recording sent to an Australian-hosted speech
 *                    to text service (ML-05)
 *
 * HOW A MESSAGE TRAVELS
 *   1. A feature QUEUES a message (enqueue). The same event is never queued
 *      twice: each carries an idempotency key, and the agency is sent the
 *      message id as its Idempotency-Key, so a retry never lodges twice.
 *   2. The dispatcher, every few seconds, POSTs what is due as JSON to the
 *      channel's address with the council's credential (Bearer), over HTTPS.
 *   3. The answer is recorded as it came:
 *        2xx            accepted, with the agency's reference
 *        400 to 499     rejected, with the agency's reason (no retry: the
 *                       message is wrong, and sending it again changes nothing)
 *        anything else  failed, and tried again after 30 s, 2 min, 10 min,
 *                       30 min, 2 h and 6 h, then given up on
 *      An officer sees each failure, with the reason, on the record and on the
 *      Outside Connections screen, and can send it again.
 *   4. The feature that queued it is told the outcome (onOutcome), and stores
 *      the agency's reference itself: a penalty notice gets its referral
 *      reference, an animal its registry reference.
 *
 * WHAT IT NEVER DOES
 *   A channel is OFF until a council enters its own address and credential and
 *   switches it on. Off, nothing is queued and the screens behave exactly as
 *   before: a referral is recorded by the officer, a lodgement is recorded by
 *   the officer. The product never says something was sent that was not.
 *   Production needs the address to be https://. The transcription channel will
 *   not switch on until the council has stated that the service keeps the
 *   recording in Australia.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { secrets, SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { SftpService } from './sftp.service';
import { INBOUND_SECRET } from '../identity/sealed-columns';

const TABLE = 'property.agency_channel';
const KEY_REF = (council: string, code: string): SecretRef => ({ council, table: TABLE, column: 'api_key', rowKey: code });
if (!SECRET_SLOTS.some((s) => s.key === 'exchange.apiKey')) {
  SECRET_SLOTS.push({
    key: 'exchange.apiKey', label: 'outside connection credential', table: TABLE, column: 'api_key',
    async select(c) { const r = await c.query(`SELECT code AS "rowKey", api_key AS value FROM ${TABLE}`); return r.rows.filter((x: any) => x.value != null && x.value !== ''); },
    async update(c, rowKey, value) { await c.query(`UPDATE ${TABLE} SET api_key = $2 WHERE code = $1`, [rowKey, value]); },
  });
}

export const CHANNELS = ['planning_portal', 'fines_referral', 'pet_registry', 'transcription', 'field_service'] as const;
export type ChannelCode = typeof CHANNELS[number];
const BACKOFF_S = [30, 120, 600, 1800, 7200, 21600];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where each kind of message goes, under the channel's address. */
export const PATHS: Record<string, (p: any) => string> = {
  'planning_portal:determination': (p) => `/applications/${encodeURIComponent(p.portalReference)}/determination`,
  'planning_portal:rfi': (p) => `/applications/${encodeURIComponent(p.portalReference)}/further-information`,
  'planning_portal:status': (p) => `/applications/${encodeURIComponent(p.portalReference)}/status`,
  'fines_referral:referral': () => '/referrals',
  'pet_registry:registration': () => '/lodgements',
  'pet_registry:change_of_owner': () => '/lodgements',
  'pet_registry:declaration': () => '/lodgements',
  'transcription:transcribe': () => '/transcriptions',
  /* Build 34 (item 20): a service request sent to the council's field service or works system. */
  'field_service:work_order': () => '/work-orders',
};

export type Outcome = { messageId: string; channel: string; kind: string; subjectId: string; status: 'accepted' | 'rejected' | 'gave_up'; reference: string | null; message: string | null; response: any };
type OutcomeHandler = (council: string, o: Outcome) => Promise<void>;

@Injectable()
export class AgencyExchangeService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('OutsideConnections');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly handlers = new Map<string, OutcomeHandler>();
  constructor(private readonly tenant: TenantService, private readonly sftp: SftpService) {}

  onModuleInit() {
    if (process.env.AGENCY_DISPATCH === 'false') return;
    const every = Math.max(500, Number(process.env.AGENCY_POLL_MS || 5000));
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** A feature asks to be told what happened to the messages it queued. */
  onOutcome(subjectType: string, fn: OutcomeHandler) { this.handlers.set(subjectType, fn); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.dispatch(council); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) this.log.warn(`${council}: ${e?.message || e}`); }
      }
    } finally { this.running = false; }
  }

  // ===========================================================================
  //  THE CHANNELS
  // ===========================================================================
  async channel(council: string, code: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM ${TABLE} WHERE code = $1`, [code]).catch(() => [] as any[]);
    return r || null;
  }

  /** True when the channel is switched on, so a feature knows whether to queue. */
  async isOn(council: string, code: ChannelCode): Promise<boolean> {
    const r = await this.channel(council, code);
    /* Build 34: a connection that writes files needs no address or credential, only somewhere to put them. */
    if (r && r.transport === 'file') return !!(r.enabled && (r.sftp_destination || r.file_folder));
    return !!(r && r.enabled && r.endpoint && r.api_key);
  }

  async channels(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ch.code, ch.label, ch.agency, ch.enabled, ch.environment, ch.endpoint, (ch.api_key IS NOT NULL AND ch.api_key <> '') AS "hasKey", ch.client_id AS "clientId",
              ch.hosted_in_australia AS "hostedInAustralia", ch.notes, ch.updated_at AS "updatedAt",
              ch.transport, ch.file_folder AS "fileFolder", ch.sftp_destination AS "sftpDestination", ch.auto_send AS "autoSend",
              (ch.inbound_secret IS NOT NULL AND ch.inbound_secret <> '') AS "hasInboundSecret",
              (SELECT count(*)::int FROM property.agency_message m WHERE m.channel = ch.code AND m.status = 'accepted') AS accepted,
              (SELECT count(*)::int FROM property.agency_message m WHERE m.channel = ch.code AND m.status IN ('queued','failed')) AS waiting,
              (SELECT count(*)::int FROM property.agency_message m WHERE m.channel = ch.code AND m.status IN ('rejected','gave_up')) AS problems
         FROM ${TABLE} ch ORDER BY array_position(ARRAY['planning_portal','fines_referral','pet_registry','transcription','field_service'], ch.code)`);
    return rows.map((r) => ({ ...r, state: this.stateOf(r) }));
  }
  private stateOf(r: any) {
    if (!r.enabled) return { on: false, text: `Off. Nothing is sent to ${r.agency}; officers record what they lodged themselves, as before.` };
    if (r.transport === 'file') return (r.sftpDestination || r.fileFolder)
      ? { on: true, text: `On. Each message is written as a file ${r.sftpDestination ? `and pushed to the SFTP destination ${r.sftpDestination}` : `to ${r.fileFolder}`}.` }
      : { on: false, text: 'Switched on, but there is no folder or SFTP destination for the files, so nothing is sent.' };
    if (!r.endpoint || !r.hasKey) return { on: false, text: 'Switched on, but the address or the credential is missing, so nothing is sent.' };
    return { on: true, text: `On (${r.environment === 'production' ? 'production' : 'test environment'}). Messages are sent to ${r.agency}.` };
  }

  async saveChannel(council: string, user: string | null, code: string, b: any) {
    if (!(CHANNELS as readonly string[]).includes(code)) throw new NotFoundException('There is no such connection.');
    const cur = await this.channel(council, code);
    if (!cur) throw new NotFoundException('There is no such connection.');
    const environment = b?.environment === 'production' ? 'production' : b?.environment === 'test' ? 'test' : cur.environment;
    const endpoint = b?.endpoint !== undefined ? (String(b.endpoint || '').trim().replace(/\/+$/, '') || null) : cur.endpoint;
    if (endpoint) await assertConfiguredUrl(endpoint, `${cur.agency} connection`, { requireHttps: environment === 'production', when: 'saving' });
    const hosted = b?.hostedInAustralia !== undefined ? !!b.hostedInAustralia : cur.hosted_in_australia;
    const enabled = b?.enabled !== undefined ? !!b.enabled : cur.enabled;
    /* Build 34 (item 20): how the messages travel. REST to the system's own
       interface, REST through the council's integration platform, or a file. */
    const transport = ['rest', 'platform', 'file'].includes(b?.transport) ? b.transport : (cur.transport || 'rest');
    const fileFolder = b?.fileFolder !== undefined ? (String(b.fileFolder || '').trim() || null) : cur.file_folder;
    if (fileFolder && (!isAbsolute(fileFolder) || /\.\./.test(fileFolder))) throw new BadRequestException('The folder is a full path on the server, for example D:\\Exchange\\WorkOrders.');
    const sftpDestination = b?.sftpDestination !== undefined ? (String(b.sftpDestination || '').trim() || null) : cur.sftp_destination;
    if (sftpDestination && !(await this.tenant.query(council, `SELECT 1 FROM property.sftp_destination WHERE code=$1`, [sftpDestination])).length)
      throw new BadRequestException('Choose an SFTP destination set up under Outside Connections, SFTP destinations.');
    const autoSend = b?.autoSend !== undefined ? !!b.autoSend : !!cur.auto_send;
    let inbound: string | null | undefined;
    if (typeof b?.inboundSecret === 'string' && b.inboundSecret.trim()) {
      if (b.inboundSecret.trim().length < 16) throw new BadRequestException('The signing secret is at least 16 characters.');
      inbound = await secrets.seal(this.tenant, council, INBOUND_SECRET(council, code), b.inboundSecret.trim());
    }
    if (b?.clearInboundSecret === true) inbound = null;
    let sealed: string | null | undefined;
    if (typeof b?.apiKey === 'string' && b.apiKey.trim()) sealed = await secrets.seal(this.tenant, council, KEY_REF(council, code), b.apiKey.trim());
    if (b?.clearApiKey === true) sealed = null;
    const hasKey = sealed !== undefined ? !!sealed : !!cur.api_key;
    if (enabled && transport === 'file') {
      if (!fileFolder && !sftpDestination) throw new BadRequestException('Choose a folder or an SFTP destination for the files before switching this on.');
    } else if (enabled) {
      if (!endpoint) throw new BadRequestException(`Enter the address ${cur.agency} gave the council before switching this on.`);
      if (!hasKey) throw new BadRequestException(`Enter the credential ${cur.agency} gave the council before switching this on.`);
      if (code === 'transcription' && !hosted) {
        throw new BadRequestException('Meeting recordings are sent only to a service that keeps them in Australia. Tick that the service is hosted in Australia, once the council has confirmed it in the service agreement.');
      }
    }
    const agency = b?.agency !== undefined ? (String(b.agency || '').trim().slice(0, 120) || cur.agency) : cur.agency;
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE ${TABLE} SET enabled=$2, environment=$3, endpoint=$4, client_id=$5, hosted_in_australia=$6, notes=$7, agency=$8,
              api_key = CASE WHEN $9::boolean THEN $10 ELSE api_key END, updated_by=$11, updated_at=now() WHERE code=$1`,
      [code, enabled, environment, endpoint, b?.clientId !== undefined ? (String(b.clientId || '').trim() || null) : cur.client_id, hosted,
       b?.notes !== undefined ? (String(b.notes || '').trim() || null) : cur.notes, agency, sealed !== undefined, sealed ?? null, user]));
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE ${TABLE} SET transport=$2, file_folder=$3, sftp_destination=$4, auto_send=$5,
              inbound_secret = CASE WHEN $6::boolean THEN $7 ELSE inbound_secret END WHERE code=$1`,
      [code, transport, fileFolder, sftpDestination, autoSend, inbound !== undefined, inbound ?? null]));
    return (await this.channels(council)).find((x) => x.code === code);
  }

  /** Ask the agency's address whether it answers, without sending anything. */
  async testChannel(council: string, code: string) {
    const ch = await this.channel(council, code);
    if (!ch) throw new NotFoundException('There is no such connection.');
    if (!ch.endpoint) throw new BadRequestException('Enter the address first.');
    const key = await secrets.readOrNull(this.tenant, council, KEY_REF(council, code), ch.api_key);
    try {
      await assertConfiguredUrl(ch.endpoint, `${ch.agency} connection`, { requireHttps: ch.environment === 'production', when: 'sending' });
      const res = await fetchWithTimeout(`${ch.endpoint}/health`, { method: 'GET', redirect: 'manual', timeoutMs: 8000, headers: this.headers(ch, key, null) });
      try { await res.text(); } catch { /* not kept */ }
      if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, message: `${ch.agency} answered but refused the credential (${res.status}).` };
      return { ok: res.status < 500, status: res.status, message: res.status < 300 ? `${ch.agency} answered.` : `${ch.agency} answered ${res.status}.` };
    } catch (e: any) {
      return { ok: false, status: null, message: e?.name === 'AbortError' ? `${ch.agency} did not answer within eight seconds.` : String(e?.message || e) };
    }
  }

  // ===========================================================================
  //  QUEUEING AND SENDING
  // ===========================================================================
  /** Queue a message. Returns null (and queues nothing) when the channel is off. */
  async enqueue(council: string, user: string | null, m: { channel: ChannelCode; kind: string; subjectType: string; subjectId: string; subjectLabel?: string | null; key: string; payload: any; force?: boolean }) {
    if (!m.force && !(await this.isOn(council, m.channel))) return null;
    if (!PATHS[`${m.channel}:${m.kind}`]) throw new BadRequestException(`Nothing is sent to that connection as "${m.kind}".`);
    const key = `${m.channel}:${m.kind}:${m.key}`.slice(0, 300);
    const r = await this.tenant.query<any>(council,
      `INSERT INTO property.agency_message (channel, kind, subject_type, subject_id, subject_label, idempotency_key, payload, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [m.channel, m.kind, m.subjectType, m.subjectId, m.subjectLabel || null, key, JSON.stringify(m.payload || {}), user]);
    if (r[0]) return { id: r[0].id, queued: true };
    const [ex] = await this.tenant.query<any>(council, `SELECT id, status FROM property.agency_message WHERE idempotency_key=$1`, [key]);
    return { id: ex.id, queued: false, status: ex.status };
  }

  async dispatch(council: string, limit = 25) {
    const due = await this.tenant.query<any>(council,
      `SELECT 1 FROM property.agency_message WHERE status IN ('queued','failed') AND next_attempt_at <= now() LIMIT 1`);
    if (!due.length) return { sent: 0 };
    const rows = await this.tenant.query<any>(council,
      `UPDATE property.agency_message m SET next_attempt_at = now() + interval '2 minutes'
        WHERE m.id IN (SELECT id FROM property.agency_message WHERE status IN ('queued','failed') AND next_attempt_at <= now()
                        ORDER BY next_attempt_at LIMIT ${Math.min(100, limit)} FOR UPDATE SKIP LOCKED)
        RETURNING m.*`);
    let sent = 0;
    for (const m of rows) { if (await this.attempt(council, m)) sent++; }
    return { sent };
  }

  private headers(ch: any, key: string | null, messageId: string | null): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'iConciergeCRM-Connections/1' };
    if (key) h.Authorization = `Bearer ${key}`;
    if (ch.client_id) h['X-Client-Id'] = ch.client_id;
    if (messageId) h['Idempotency-Key'] = messageId;
    return h;
  }

  /** The agency's reference from its answer, wherever it put it. */
  static referenceOf(j: any): string | null {
    if (!j || typeof j !== 'object') return null;
    const v = j.reference ?? j.agencyReference ?? j.receiptNumber ?? j.receipt ?? j.referenceNumber ?? j.jobId ?? j.id ?? null;
    return v == null ? null : String(v).slice(0, 120);
  }
  static reasonOf(j: any, fallback: string): string {
    if (j && typeof j === 'object') {
      const v = j.reason ?? j.message ?? j.error?.message ?? j.error ?? (Array.isArray(j.errors) ? j.errors.map((e: any) => e?.message || e).join('; ') : null);
      if (v) return String(v).slice(0, 500);
    }
    return fallback;
  }

  private async attempt(council: string, m: any): Promise<boolean> {
    const ch = await this.channel(council, m.channel);
    const tries = Number(m.attempts) + 1;
    let status: number | null = null; let error: string | null = null; let json: any = null; let rejected = false;
    const fileMode = ch?.transport === 'file';
    if (!ch || !ch.enabled || (!fileMode && !ch.endpoint)) error = 'The connection has been switched off, so this was not sent.';
    else if (fileMode) {
      /* Build 34 (item 20): the message as a JSON file, pushed by SFTP or written to the council's exchange folder. */
      try { json = await this.asFile(council, ch, m); status = 200; }
      catch (e: any) { error = String(e?.message || e).slice(0, 500); }
    } else {
      try {
        const key = await secrets.readOrNull(this.tenant, council, KEY_REF(council, m.channel), ch.api_key);
        if (!key) throw new Error('The connection has no credential.');
        await assertConfiguredUrl(ch.endpoint, `${ch.agency} connection`, { requireHttps: ch.environment === 'production', when: 'sending' });
        const url = ch.endpoint + PATHS[`${m.channel}:${m.kind}`](m.payload);
        const res = await fetchWithTimeout(url, { method: 'POST', redirect: 'manual', timeoutMs: 15_000, headers: this.headers(ch, key, m.id),
          body: JSON.stringify({ messageId: m.id, kind: m.kind, environment: ch.environment, ...m.payload }) });
        status = res.status;
        const text = await res.text().catch(() => '');
        try { json = text ? JSON.parse(text) : null; } catch { json = { body: text.slice(0, 500) }; }
        if (status >= 200 && status < 300) {
          if (json && (json.status === 'rejected' || json.accepted === false)) { rejected = true; error = AgencyExchangeService.reasonOf(json, `${ch.agency} did not accept it.`); }
        } else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          rejected = true; error = AgencyExchangeService.reasonOf(json, `${ch.agency} refused it (${status}).`);
        } else error = AgencyExchangeService.reasonOf(json, `${ch.agency} answered ${status}.`);
      } catch (e: any) { error = String(e?.name === 'AbortError' ? 'No answer within fifteen seconds.' : e?.message || e).slice(0, 500); }
    }
    const ok = !error;
    const off = !ch || !ch.enabled || (!fileMode && !ch.endpoint);
    const giveUp = !ok && !rejected && (tries > BACKOFF_S.length || off);
    const newStatus = ok ? 'accepted' : rejected ? 'rejected' : giveUp ? 'gave_up' : 'failed';
    const reference = ok ? AgencyExchangeService.referenceOf(json) : null;
    await this.tenant.query(council,
      `UPDATE property.agency_message SET attempts=$2, last_attempt_at=now(), last_status=$3, last_error=$4, status=$5,
              agency_reference=COALESCE($6, agency_reference), agency_message=$7, response=$8,
              completed_at=CASE WHEN $5 IN ('accepted','rejected','gave_up') THEN now() ELSE completed_at END,
              next_attempt_at=now() + make_interval(secs => $9) WHERE id=$1`,
      [m.id, tries, status, ok ? null : error, newStatus, reference, ok ? AgencyExchangeService.reasonOf(json, '') || null : error,
       json ? JSON.stringify(json).slice(0, 20000) : null, newStatus === 'failed' ? BACKOFF_S[tries - 1] : 0]);
    if (newStatus !== 'failed') await this.tell(council, { messageId: m.id, channel: m.channel, kind: m.kind, subjectId: m.subject_id, status: newStatus as any, reference, message: error, response: json }, m.subject_type);
    return ok;
  }

  /** A message as a file: its name is the message id, so the receiving system can tell a resend from a new one. */
  private async asFile(council: string, ch: any, m: any) {
    const body = Buffer.from(JSON.stringify({ messageId: m.id, kind: m.kind, environment: ch.environment, ...m.payload }, null, 2), 'utf8');
    const base = `${m.channel}-${m.kind}-${m.id}`;
    if (ch.sftp_destination) {
      const q = await this.sftp.queue(council, { destination: ch.sftp_destination, source: `connection:${m.channel}`, sourceId: m.id, name: base, ext: 'json', content: body });
      return { reference: q.fileName, status: 'accepted', message: `Queued for SFTP delivery as ${q.fileName}.` };
    }
    await mkdir(ch.file_folder, { recursive: true });
    await writeFile(join(ch.file_folder, `${base}.json`), body);
    return { reference: `${base}.json`, status: 'accepted', message: `Written to ${ch.file_folder}.` };
  }

  private async tell(council: string, o: Outcome, subjectType: string) {
    const h = this.handlers.get(subjectType);
    if (!h) return;
    try { await h(council, o); } catch (e: any) { this.log.warn(`${council}: outcome for ${subjectType} ${o.subjectId}: ${e?.message || e}`); }
  }

  // ===========================================================================
  //  WHAT THE OFFICER SEES
  // ===========================================================================
  private static readonly COLS = `m.id, m.channel, ch.agency, m.kind, m.subject_type AS "subjectType", m.subject_id AS "subjectId", m.subject_label AS "subjectLabel",
           m.status, m.attempts, m.last_attempt_at AS "lastAttemptAt", m.next_attempt_at AS "nextAttemptAt", m.last_status AS "lastStatus", m.last_error AS "lastError",
           m.agency_reference AS "agencyReference", m.agency_message AS "agencyMessage", m.created_at AS "createdAt", m.completed_at AS "completedAt"`;

  async messages(council: string, q: { channel?: string; status?: string; limit?: number } = {}) {
    const where: string[] = []; const p: any[] = [];
    if (q.channel) { p.push(q.channel); where.push(`m.channel = $${p.length}`); }
    if (q.status === 'problems') where.push(`m.status IN ('failed','rejected','gave_up')`);
    else if (q.status) { p.push(q.status); where.push(`m.status = $${p.length}`); }
    return this.tenant.query(council,
      `SELECT ${AgencyExchangeService.COLS} FROM property.agency_message m JOIN ${TABLE} ch ON ch.code = m.channel
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.created_at DESC LIMIT ${Math.min(500, Math.max(1, Number(q.limit) || 200))}`, p);
  }

  /** Everything sent about one record, for the panel on that record. */
  async forSubject(council: string, subjectType: string, subjectId: string) {
    if (!UUID.test(subjectId)) throw new BadRequestException('That is not a record id.');
    return this.tenant.query(council,
      `SELECT ${AgencyExchangeService.COLS} FROM property.agency_message m JOIN ${TABLE} ch ON ch.code = m.channel
        WHERE m.subject_type = $1 AND m.subject_id = $2 ORDER BY m.created_at DESC`, [subjectType, subjectId]);
  }

  /** Send a failed, rejected or given-up message again, now. */
  async retry(council: string, user: string | null, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a message id.');
    const [m] = await this.tenant.query<any>(council, `SELECT * FROM property.agency_message WHERE id=$1`, [id]);
    if (!m) throw new NotFoundException('There is no such message.');
    if (m.status === 'accepted') throw new BadRequestException(`This was accepted${m.agency_reference ? ` (reference ${m.agency_reference})` : ''}, so it is not sent again.`);
    if (!(await this.isOn(council, m.channel))) throw new BadRequestException('The connection is switched off. Switch it on under Outside Connections first.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.agency_message SET status='queued', next_attempt_at=now(), completed_at=NULL WHERE id=$1`, [id]));
    await this.dispatch(council);
    const [after] = await this.tenant.query<any>(council, `SELECT ${AgencyExchangeService.COLS} FROM property.agency_message m JOIN ${TABLE} ch ON ch.code = m.channel WHERE m.id=$1`, [id]);
    return after;
  }

  async cancel(council: string, user: string | null, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a message id.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.agency_message SET status='cancelled', completed_at=now() WHERE id=$1 AND status IN ('queued','failed','gave_up') RETURNING id`, [id]));
    if (!r.rowCount) throw new BadRequestException('Only a message still waiting, or given up on, can be cancelled.');
    return { id, status: 'cancelled' };
  }

  /** Ask the transcription service for a job's result (GET, not queued). */
  async fetchJob(council: string, code: ChannelCode, path: string) {
    const ch = await this.channel(council, code);
    if (!ch || !ch.enabled || !ch.endpoint) throw new BadRequestException('The connection is switched off.');
    const key = await secrets.readOrNull(this.tenant, council, KEY_REF(council, code), ch.api_key);
    await assertConfiguredUrl(ch.endpoint, `${ch.agency} connection`, { requireHttps: ch.environment === 'production', when: 'sending' });
    const res = await fetchWithTimeout(ch.endpoint + path, { method: 'GET', redirect: 'manual', timeoutMs: 15_000, headers: this.headers(ch, key, null) });
    const text = await res.text().catch(() => '');
    let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json };
  }
}
