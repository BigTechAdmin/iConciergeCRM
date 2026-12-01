import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect as tlsConnect } from 'node:tls';
import { Socket } from 'node:net';
import { hostname } from 'node:os';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { SIEM_SECRET } from '../identity/sealed-columns';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { APP_BUILD } from '../version';

/* =============================================================================
 * SIEM FORWARDING (build 34, CRM compliance pack item 22).
 *
 * Sign-in, access, permission change, administrator and security events go to
 * the council's security information and event management system, all the
 * time, by either of two routes:
 *   syslog   RFC 5425 syslog over TLS, each event in ArcSight CEF, octet counted.
 *   sentinel Microsoft Sentinel through the Azure Monitor Logs Ingestion API:
 *            an app registration's client credentials buy a token, and the events
 *            go to the council's data collection rule and stream as JSON.
 * The council chooses which event types each destination receives.
 *
 * WHERE THE EVENTS COME FROM. Nothing new is recorded for this: the product
 * already keeps every one of them.
 *   signin      platform.login_event (sign in, sign out, failed sign in)
 *   access      audit.audit_access (exports, approvals, integrity checks)
 *   permission  audit.audit_log on roles, users' roles and access grants
 *   admin       audit.audit_log on settings and configuration tables
 *   security    platform.malware_event (harmful files refused, scanner down)
 * A cursor per destination and source (platform.siem_cursor) means each event
 * is sent once, and a destination switched on today starts from today rather
 * than sending years of history. The forwarder runs every fifteen seconds, so
 * an event reaches the SIEM within a minute. The last send, the last error and
 * the count show on the screen and on System Health.
 * ===========================================================================*/
export const EVENT_TYPES = ['signin', 'access', 'permission', 'admin', 'security'] as const;
type EventType = typeof EVENT_TYPES[number];
export type SiemEvent = { type: EventType; key: string; at: Date; name: string; severity: number; user: string | null; userId: string | null; src: string | null; outcome: string | null; detail: Record<string, any> };

const CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const BATCH = 500;
const PERMISSION_TABLES = ['app_role', 'access_grant', 'user_role', 'role_permission', 'entra_group_role'];
const NOISY_TABLES = ['app_session', 'job', 'cache_signal', 'login_event', 'backup_run', 'malware_event', 'export_request', 'siem_cursor', 'secret_state', 'metric', 'staff_notification'];

const cefEsc = (v: any) => String(v ?? '').replace(/\\/g, '\\\\').replace(/=/g, '\\=').replace(/\r?\n/g, ' ');
const cefHead = (v: any) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

/** One event as a CEF line inside an RFC 5424 syslog message. */
export function toCef(e: SiemEvent, council: string): string {
  const ext: string[] = [`rt=${e.at.getTime()}`, `cs1Label=council`, `cs1=${cefEsc(council)}`, `externalId=${cefEsc(e.key)}`];
  if (e.user) ext.push(`suser=${cefEsc(e.user)}`);
  if (e.userId) ext.push(`suid=${cefEsc(e.userId)}`);
  if (e.src) ext.push(`src=${cefEsc(e.src)}`);
  if (e.outcome) ext.push(`outcome=${cefEsc(e.outcome)}`);
  const msg = Object.entries(e.detail).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ');
  if (msg) ext.push(`msg=${cefEsc(msg.slice(0, 1000))}`);
  const pri = 8 * 10 + (e.severity >= 7 ? 3 : e.severity >= 5 ? 4 : 6); /* facility 10 (security/authorisation) */
  const cef = `CEF:0|${cefHead('Big Technology Consulting')}|iConciergeCRM|${cefHead(APP_BUILD)}|${cefHead(`${e.type}.${e.name}`)}|${cefHead(e.name.replace(/_/g, ' '))}|${e.severity}|${ext.join(' ')}`;
  return `<${pri}>1 ${e.at.toISOString()} ${hostname().replace(/\s+/g, '-') || '-'} iConciergeCRM - ${e.type} - ${cef}`;
}

@Injectable()
export class SiemService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SiemForwarding');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly tokens = new Map<string, { token: string; until: number }>();
  constructor(private readonly tenant: TenantService) {}

  onModuleInit() {
    if (process.env.SIEM_FORWARD === 'false') return;
    const every = Math.max(1000, Number(process.env.SIEM_POLL_MS || 15000));
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.forward(council); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) this.log.warn(`${council}: ${e?.message || e}`); }
      }
    } finally { this.running = false; }
  }

  // ===========================================================================
  //  DESTINATIONS
  // ===========================================================================
  async destinations(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, kind, host, port, use_tls AS "useTls", (ca_cert IS NOT NULL AND ca_cert <> '') AS "hasCaCert", tenant_id AS "tenantId", client_id AS "clientId",
              (client_secret IS NOT NULL AND client_secret <> '') AS "hasClientSecret", endpoint, dcr_id AS "dcrId", stream, event_types AS "eventTypes", is_active AS "isActive",
              last_sent_at AS "lastSentAt", last_error AS "lastError", last_error_at AS "lastErrorAt", sent_count::int AS "sentCount", updated_at AS "updatedAt"
         FROM platform.siem_destination ORDER BY name`);
  }

  async save(council: string, user: string | null, b: any) {
    const code = String(b?.code || '').trim().toLowerCase();
    if (!CODE.test(code)) throw new BadRequestException('The code is lower case letters, numbers, dashes and underscores, for example soc-syslog.');
    const [cur] = await this.tenant.query<any>(council, `SELECT * FROM platform.siem_destination WHERE code=$1`, [code]);
    const kind = b?.kind === 'sentinel' ? 'sentinel' : b?.kind === 'syslog' ? 'syslog' : cur?.kind;
    if (!kind) throw new BadRequestException('Choose syslog over TLS or Microsoft Sentinel.');
    const name = String(b?.name ?? cur?.name ?? '').trim().slice(0, 120);
    if (!name) throw new BadRequestException('Name the destination.');
    const pick = (k: string, col: string) => (b?.[k] !== undefined ? (String(b[k] ?? '').trim() || null) : cur?.[col] ?? null);
    const host = pick('host', 'host'); const endpoint = pick('endpoint', 'endpoint'); const tenantId = pick('tenantId', 'tenant_id');
    const clientId = pick('clientId', 'client_id'); const dcrId = pick('dcrId', 'dcr_id'); const stream = pick('stream', 'stream');
    const port = b?.port !== undefined ? (b.port === '' || b.port == null ? null : Math.round(Number(b.port))) : cur?.port ?? null;
    const useTls = b?.useTls !== undefined ? !!b.useTls : cur ? cur.use_tls : true;
    const caCert = b?.caCert !== undefined ? (String(b.caCert || '').trim() || null) : cur?.ca_cert ?? null;
    if (caCert && !/-----BEGIN CERTIFICATE-----/.test(caCert)) throw new BadRequestException('The certificate authority is a PEM certificate, from the BEGIN CERTIFICATE line to the END line.');
    const types: string[] = Array.isArray(b?.eventTypes) ? [...new Set(b.eventTypes.map(String))] as string[] : cur?.event_types || [...EVENT_TYPES];
    if (!types.length || types.some((t) => !(EVENT_TYPES as readonly string[]).includes(t))) throw new BadRequestException('Choose at least one kind of event to send.');
    const isActive = b?.isActive !== undefined ? !!b.isActive : cur ? cur.is_active : true;
    if (kind === 'syslog') {
      if (!host || !HOST.test(host)) throw new BadRequestException('Enter the syslog receiver\'s host name or address.');
      if (!port || port < 1 || port > 65535) throw new BadRequestException('Enter the syslog receiver\'s port, usually 6514 for syslog over TLS.');
    } else {
      if (!tenantId || !/^[0-9a-f-]{36}$/i.test(tenantId)) throw new BadRequestException('Enter the Entra tenant id (a GUID).');
      if (!clientId || !/^[0-9a-f-]{36}$/i.test(clientId)) throw new BadRequestException('Enter the app registration\'s client id (a GUID).');
      if (!endpoint) throw new BadRequestException('Enter the data collection endpoint, for example https://my-dce.australiaeast-1.ingest.monitor.azure.com.');
      await assertConfiguredUrl(endpoint, 'Logs Ingestion endpoint', { requireHttps: !/^http:\/\/(localhost|127\.0\.0\.1)/.test(endpoint), when: 'saving' });
      if (!dcrId || !/^dcr-[0-9a-f]{32}$/i.test(dcrId)) throw new BadRequestException('Enter the data collection rule\'s immutable id, which starts dcr-.');
      if (!stream || !/^Custom-[A-Za-z0-9_]+$/.test(stream)) throw new BadRequestException('Enter the stream name from the data collection rule, which starts Custom-.');
    }
    let sealed: string | null | undefined;
    if (typeof b?.clientSecret === 'string' && b.clientSecret.trim()) sealed = await secrets.seal(this.tenant, council, SIEM_SECRET(council, code), b.clientSecret.trim());
    if (b?.clearClientSecret === true) sealed = null;
    if (kind === 'sentinel' && isActive && !(sealed !== undefined ? sealed : cur?.client_secret)) throw new BadRequestException('Enter the app registration\'s client secret before switching this on.');
    await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO platform.siem_destination (code, name, kind, host, port, use_tls, ca_cert, tenant_id, client_id, client_secret, endpoint, dcr_id, stream, event_types, is_active, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now())
         ON CONFLICT (code) DO UPDATE SET name=$2, kind=$3, host=$4, port=$5, use_tls=$6, ca_cert=$7, tenant_id=$8, client_id=$9,
           client_secret = CASE WHEN $17::boolean THEN $10 ELSE platform.siem_destination.client_secret END,
           endpoint=$11, dcr_id=$12, stream=$13, event_types=$14, is_active=$15, updated_by=$16, updated_at=now() RETURNING id`,
        [code, name, kind, host, port, useTls, caCert, tenantId, clientId, sealed ?? null, endpoint ? endpoint.replace(/\/+$/, '') : null, dcrId, stream, types, isActive, user, sealed !== undefined]);
      await this.startCursors(c, r.rows[0].id);
    });
    this.tokens.delete(`${council}:${code}`);
    return (await this.destinations(council)).find((d: any) => d.code === code);
  }

  /** A new destination starts from now: the newest event of each kind is where it begins. */
  private async startCursors(c: any, id: string) {
    const start: Array<[string, string]> = [
      ['signin', `SELECT COALESCE(max(at), now()) AS at, '' AS key FROM platform.login_event`],
      ['access', `SELECT now() AS at, COALESCE(max(id),0)::text AS key FROM audit.audit_access`],
      ['permission', `SELECT now() AS at, COALESCE(max(id),0)::text AS key FROM audit.audit_log`],
      ['admin', `SELECT now() AS at, COALESCE(max(id),0)::text AS key FROM audit.audit_log`],
      ['security', `SELECT COALESCE(max(at), now()) AS at, '' AS key FROM platform.malware_event`],
    ];
    for (const [source, sql] of start) {
      const r = (await c.query(sql)).rows[0];
      await c.query(`INSERT INTO platform.siem_cursor (destination_id, source, last_at, last_key) VALUES ($1,$2,$3,$4) ON CONFLICT (destination_id, source) DO NOTHING`,
        [id, source, r.at, r.key]);
    }
  }

  // ===========================================================================
  //  READING THE EVENTS
  // ===========================================================================
  async eventsSince(council: string, source: EventType, cursor: { last_at: Date; last_key: string }): Promise<{ events: SiemEvent[]; next: { last_at: Date; last_key: string } }> {
    let rows: any[] = [];
    const lastId = /^\d+$/.test(cursor.last_key) ? cursor.last_key : '0';
    if (source === 'signin') {
      rows = await this.tenant.query<any>(council,
        `SELECT e.id::text AS key, e.at, e.event AS name, COALESCE(e.login_name, u.username) AS "user", e.user_id AS "userId", e.ip AS src, e.user_agent
           FROM platform.login_event e LEFT JOIN platform.app_user u ON u.id=e.user_id
          WHERE (e.at, e.id::text) > ($1::timestamptz, $2) ORDER BY e.at, e.id::text LIMIT ${BATCH}`, [cursor.last_at, cursor.last_key]);
      return { events: rows.map((r) => ({ type: 'signin', key: r.key, at: new Date(r.at), name: r.name, severity: r.name === 'login_failed' ? 6 : 3,
          user: r.user, userId: r.userId, src: r.src, outcome: r.name === 'login_failed' ? 'failure' : 'success', detail: { userAgent: r.user_agent } })),
        next: rows.length ? { last_at: rows[rows.length - 1].at, last_key: rows[rows.length - 1].key } : cursor };
    }
    if (source === 'security') {
      rows = await this.tenant.query<any>(council,
        `SELECT e.id::text AS key, e.at, e.kind AS name, u.username AS "user", e.user_id AS "userId", e.file_name, e.signature, e.source, e.detail
           FROM platform.malware_event e LEFT JOIN platform.app_user u ON u.id=e.user_id
          WHERE (e.at, e.id::text) > ($1::timestamptz, $2) ORDER BY e.at, e.id::text LIMIT ${BATCH}`, [cursor.last_at, cursor.last_key]);
      return { events: rows.map((r) => ({ type: 'security', key: r.key, at: new Date(r.at), name: r.name === 'infected' ? 'malware_refused' : 'scanner_unavailable',
          severity: r.name === 'infected' ? 8 : 7, user: r.user, userId: r.userId, src: null, outcome: 'blocked', detail: { file: r.file_name, signature: r.signature, where: r.source, detail: r.detail } })),
        next: rows.length ? { last_at: rows[rows.length - 1].at, last_key: rows[rows.length - 1].key } : cursor };
    }
    if (source === 'access') {
      rows = await this.tenant.query<any>(council,
        `SELECT x.id::text AS key, x.at, x.kind AS name, u.username AS "user", x.user_id AS "userId", x.detail, x.row_count
           FROM audit.audit_access x LEFT JOIN platform.app_user u ON u.id=x.user_id WHERE x.id > $1::bigint ORDER BY x.id LIMIT ${BATCH}`, [lastId]);
      return { events: rows.map((r) => ({ type: 'access', key: `access-${r.key}`, at: new Date(r.at), name: r.name, severity: /refused|export/.test(r.name) ? 4 : 3,
          user: r.user, userId: r.userId, src: null, outcome: null, detail: { rows: r.row_count, ...(r.detail || {}) } })),
        next: rows.length ? { last_at: rows[rows.length - 1].at, last_key: rows[rows.length - 1].key } : cursor };
    }
    const perm = source === 'permission';
    rows = await this.tenant.query<any>(council,
      `SELECT a.id::text AS key, a.changed_at AS at, a.action, a.entity_schema AS schema, a.entity_table AS tbl, a.record_id, a.changed_keys, u.username AS "user", a.changed_by AS "userId"
         FROM audit.audit_log a LEFT JOIN platform.app_user u ON u.id=a.changed_by
        WHERE a.id > $1::bigint AND (${perm
          ? `a.entity_table = ANY($2::text[]) OR (a.entity_table='app_user' AND (a.action <> 'update' OR a.changed_keys && ARRAY['role_id','is_active','permissions']))`
          : `NOT (a.entity_table = ANY($2::text[])) AND a.entity_table <> ALL($3::text[]) AND a.entity_table <> 'app_user'
             AND (a.entity_schema='platform' OR a.entity_table LIKE '%settings%' OR a.entity_table LIKE '%config%' OR a.entity_table LIKE '%channel%' OR a.entity_table LIKE '%destination%')`})
        ORDER BY a.id LIMIT ${BATCH}`, perm ? [lastId, PERMISSION_TABLES] : [lastId, PERMISSION_TABLES, NOISY_TABLES]);
    return { events: rows.map((r) => ({ type: source, key: `${source}-${r.key}`, at: new Date(r.at), name: `${r.tbl}_${r.action}`, severity: perm ? 6 : 5,
        user: r.user, userId: r.userId, src: null, outcome: 'success', detail: { table: `${r.schema}.${r.tbl}`, record: r.record_id, changed: r.changed_keys } })),
      next: rows.length ? { last_at: rows[rows.length - 1].at, last_key: rows[rows.length - 1].key } : cursor };
  }

  // ===========================================================================
  //  SENDING
  // ===========================================================================
  async forward(council: string) {
    const dests = await this.tenant.query<any>(council, `SELECT * FROM platform.siem_destination WHERE is_active`);
    let total = 0;
    for (const d of dests) {
      try {
        await this.tenant.withUser(council, null, (c) => this.startCursors(c, d.id));
        const cursors = await this.tenant.query<any>(council, `SELECT source, last_at, last_key FROM platform.siem_cursor WHERE destination_id=$1`, [d.id]);
        let sent = 0;
        for (const source of d.event_types as EventType[]) {
          const cur = cursors.find((x: any) => x.source === source);
          if (!cur) continue;
          const { events, next } = await this.eventsSince(council, source, cur);
          if (!events.length) continue;
          await this.deliver(council, d, events);
          await this.tenant.query(council, `UPDATE platform.siem_cursor SET last_at=$3, last_key=$4 WHERE destination_id=$1 AND source=$2`, [d.id, source, next.last_at, next.last_key]);
          sent += events.length;
        }
        if (sent) await this.tenant.withUser(council, null, (c) => c.query(`UPDATE platform.siem_destination SET last_sent_at=now(), sent_count=sent_count+$2, last_error=NULL WHERE id=$1`, [d.id, sent]));
        total += sent;
      } catch (e: any) {
        const why = String(e?.message || e).slice(0, 500);
        const [prev] = await this.tenant.query<any>(council, `SELECT last_error FROM platform.siem_destination WHERE id=$1`, [d.id]);
        await this.tenant.withUser(council, null, (c) => c.query(`UPDATE platform.siem_destination SET last_error=$2, last_error_at=now() WHERE id=$1`, [d.id, why]));
        if (!prev?.last_error) await this.tenant.query(council,
          `INSERT INTO property.staff_notification (user_id, kind, title, body)
           SELECT u.id, 'security', $1, $2 FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id
            WHERE u.is_active AND COALESCE(u.is_service_account,false)=false AND ('*' = ANY(r.permissions) OR 'admin.health' = ANY(r.permissions))`,
          ['Security events are not reaching the SIEM', `${d.name}: ${why}`]).catch(() => undefined);
      }
    }
    return { sent: total };
  }

  async deliver(council: string, d: any, events: SiemEvent[]) {
    if (d.kind === 'syslog') return this.syslog(d, events.map((e) => toCef(e, council)));
    return this.sentinel(council, d, events.map((e) => ({
      TimeGenerated: e.at.toISOString(), EventType: e.type, EventName: e.name, Severity: e.severity, Council: council,
      UserName: e.user, UserId: e.userId, SourceIp: e.src, Outcome: e.outcome, EventId: e.key, Product: 'iConciergeCRM', ProductVersion: APP_BUILD, Detail: e.detail,
    })));
  }

  /** RFC 5425: each message preceded by its length in octets and a space. */
  private syslog(d: any, lines: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const frames = Buffer.concat(lines.map((l) => { const b = Buffer.from(l, 'utf8'); return Buffer.concat([Buffer.from(`${b.length} `, 'ascii'), b]); }));
      let done = false;
      const finish = (err?: Error) => { if (done) return; done = true; sock.destroy(); if (err) reject(err); else resolve(); };
      const onConnect = () => sock.write(frames, (err) => (err ? finish(err) : sock.end(() => finish())));
      const sock: Socket = d.use_tls
        ? tlsConnect({ host: d.host, port: Number(d.port), servername: /^\d+\.\d+\.\d+\.\d+$/.test(d.host) ? undefined : d.host, ca: d.ca_cert || undefined, rejectUnauthorized: true }, onConnect)
        : new Socket().connect(Number(d.port), d.host, onConnect);
      sock.setTimeout(15_000, () => finish(new Error('The syslog receiver did not answer within fifteen seconds.')));
      sock.on('error', (e: any) => finish(new Error(`The syslog receiver could not be reached: ${e?.code || e?.message || e}`)));
    });
  }

  private async token(council: string, d: any): Promise<string> {
    const k = `${council}:${d.code}`;
    const hit = this.tokens.get(k);
    if (hit && hit.until > Date.now() + 60_000) return hit.token;
    const secret = await secrets.readOrNull(this.tenant, council, SIEM_SECRET(council, d.code), d.client_secret);
    if (!secret) throw new Error('The destination has no client secret.');
    const base = (process.env.SENTINEL_LOGIN_BASE || 'https://login.microsoftonline.com').replace(/\/+$/, '');
    const res = await fetchWithTimeout(`${base}/${encodeURIComponent(d.tenant_id)}/oauth2/v2.0/token`, { method: 'POST', timeoutMs: 15_000, redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: d.client_id, client_secret: secret, scope: 'https://monitor.azure.com/.default' }).toString() });
    const j: any = await res.json().catch(() => null);
    if (!res.ok || !j?.access_token) throw new Error(`Entra refused the sign in for the Sentinel connection (${res.status}${j?.error ? `, ${j.error}` : ''}).`);
    this.tokens.set(k, { token: j.access_token, until: Date.now() + Number(j.expires_in || 3600) * 1000 });
    return j.access_token;
  }

  private async sentinel(council: string, d: any, rows: any[]) {
    const token = await this.token(council, d);
    await assertConfiguredUrl(d.endpoint, 'Logs Ingestion endpoint', { requireHttps: !/^http:\/\/(localhost|127\.0\.0\.1)/.test(d.endpoint), when: 'sending' });
    const url = `${d.endpoint}/dataCollectionRules/${encodeURIComponent(d.dcr_id)}/streams/${encodeURIComponent(d.stream)}?api-version=2023-01-01`;
    for (let i = 0; i < rows.length; i += 200) {
      const res = await fetchWithTimeout(url, { method: 'POST', timeoutMs: 20_000, redirect: 'manual',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(rows.slice(i, i + 200)) });
      const text = await res.text().catch(() => '');
      if (res.status === 401 || res.status === 403) this.tokens.delete(`${council}:${d.code}`);
      if (res.status < 200 || res.status >= 300) throw new Error(`The Logs Ingestion API answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}.`);
    }
  }

  /** Send one test event now and say what happened. */
  async test(council: string, code: string) {
    const [d] = await this.tenant.query<any>(council, `SELECT * FROM platform.siem_destination WHERE code=$1`, [code]);
    if (!d) throw new NotFoundException('There is no such destination.');
    try {
      await this.deliver(council, d, [{ type: 'admin', key: `test-${Date.now()}`, at: new Date(), name: 'siem_test', severity: 1, user: null, userId: null, src: null, outcome: 'success', detail: { note: 'Test event from iConciergeCRM' } }]);
      return { ok: true, message: `A test event was delivered to ${d.name}.` };
    } catch (e: any) { return { ok: false, message: String(e?.message || e) }; }
  }
}
