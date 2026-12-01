import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RECORD_COLUMNS, RecordColumn } from '../storage/attachment-columns';
import { CLASS_COLUMNS, classRef } from '../disposal/disposal.sql';
import { environment } from '../config/environment';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { secrets } from '../identity/secret-store';
import { hasPermission } from '../auth/auth.decorators';
import { instanceKeyFor } from './edrms-drop.service';
import { CmConn, CmError, CmRecord, cmCreateRecord, cmDownload, cmGetRecord, cmPing, cmQuote, cmSearch } from './cm-client';

/* =============================================================================
 * THE LIVE CONTENT MANAGER CONNECTOR (BTC-SPEC-CRM-001, CRM-11; migration 0454).
 *
 * A document described as a record is queued (0238's trigger). This takes it
 * off the queue, creates the record in Content Manager through the Service API
 * with its document and metadata, in the container for the customer, property,
 * request or complaint it belongs to, and passes custody on the record number
 * Content Manager returns, through platform.edrms_take_custody(), the one place
 * custody ever passes. The number is then on the item: the records register row
 * (platform.record_metadata.edrms_record_number) and the capture row both hold
 * it, and the screens read it from there.
 *
 * NEVER LOST. A capture that fails is tried again on a growing interval
 * (2, 4, 8 ... minutes, at most six hours), and every try is in
 * platform.cm_call_log. After `max_attempts` it goes to the drop folder when
 * fallback is on and the drop is set up, and otherwise is marked failed, with
 * the reason, on the work list. No row is ever deleted.
 *
 * NEVER TWICE. A record number Content Manager returned is written to the call
 * log BEFORE custody is taken, so a reply that reached us and then a database
 * that did not answer is recovered from the log on the next pass, not created a
 * second time. And a try after a timeout first searches Content Manager for the
 * capture token (the record's external reference) in case the record was made
 * and only the reply was lost.
 *
 * NEVER INTO THE WRONG SYSTEM. The address is the environment's
 * (CM_SERVICEAPI_URL), not the database's; and the connection remembers which
 * environment and which database switched it on, and refuses to run anywhere
 * else until somebody there switches it on again.
 * ===========================================================================*/

export const CM_QUEUE = 'edrms.cm';
const LEASE_MINUTES = 10;
const ITEM_KINDS = ['customer', 'property', 'service_request', 'complaint', 'default'] as const;
type ItemKind = typeof ITEM_KINDS[number];

/** The values an additional field may carry. A fixed list, not a template language. */
export const FIELD_TOKENS: Record<string, string> = {
  customerNumber: 'The customer number',
  customerName: 'The customer name',
  propertyNumber: 'The property number',
  propertyAddress: 'The property address',
  requestNumber: 'The service request number',
  complaintNumber: 'The complaint number',
  documentDate: 'The document date',
  documentType: 'The document type',
  register: 'The register it came from',
  disposalClass: 'The disposal class it was sentenced to',
  author: 'The author',
  title: 'The document title',
  captureToken: 'The iConciergeCRM capture reference',
};

/* Markings that mean "an ordinary council document". These take the mapping's
   security level. Anything else must be mapped to a Content Manager security
   level first (the access mapping shared with the drop folder), or it waits:
   a confidential document must never arrive with whatever the default is. */
const ORDINARY = new Set(['', 'council', 'public', 'unclassified', 'official', 'unrestricted']);

type Item = {
  kind: ItemKind; id: string | null;
  customerNumber?: string | null; customerName?: string | null;
  propertyNumber?: string | null; propertyAddress?: string | null;
  requestNumber?: string | null; complaintNumber?: string | null;
  containerTitle: string | null;
};

export function cmServiceApiUrl(env: NodeJS.ProcessEnv = process.env): { url: string | null; problem: string | null } {
  const raw = String(env.CM_SERVICEAPI_URL || '').trim();
  if (!raw) return { url: null, problem: 'CM_SERVICEAPI_URL is not set in the environment file, so there is no Content Manager to talk to. The person who installed iConciergeCRM sets it (see CONTENT-MANAGER.md).' };
  let u: URL;
  try { u = new URL(raw); } catch { return { url: null, problem: `CM_SERVICEAPI_URL "${raw}" is not a web address.` }; }
  if (u.username || u.password) return { url: null, problem: 'CM_SERVICEAPI_URL must not carry a user name or password. The credential is entered in the connector settings and stored sealed.' };
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && env.CM_SERVICEAPI_ALLOW_HTTP === 'true')) {
    return { url: null, problem: 'CM_SERVICEAPI_URL has to start with https://, because every call carries the Content Manager credential. A test rig on plain http can set CM_SERVICEAPI_ALLOW_HTTP=true.' };
  }
  if (u.search || u.hash) return { url: null, problem: 'CM_SERVICEAPI_URL is the Service API\'s base address only, with no ? or # part.' };
  return { url: u.toString().replace(/\/+$/, ''), problem: null };
}

const tidy = (e: unknown) => String((e as any)?.message || e || 'error').replace(/\s+/g, ' ').slice(0, 500);

@Injectable()
export class CmLiveService implements OnModuleInit {
  private readonly log = new Logger('ContentManager');
  /** Tests point this at a stand-in Service API. */
  fetchImpl: typeof fetch | undefined;

  constructor(
    private readonly tenant: TenantService,
    private readonly storage: AttachmentStorageService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    this.registry.register(CM_QUEUE, async ({ council }) => this.runPass(council, { userId: null, limit: null }));
    // On the one maintenance timer, enqueuing with a dedupe key, so several API
    // instances ticking together run one pass. Silent and cheap when it is off.
    this.maintenance.onCouncilTick('edrms.cm', async (council) => {
      try {
        const due = (await this.tenant.query<any>(council,
          `SELECT k.enabled,
                  EXISTS (SELECT 1 FROM platform.edrms_capture c
                           WHERE c.status = 'pending' AND c.fell_back_at IS NULL AND c.sent_via IS NULL
                             AND c.api_attempts < k.max_attempts
                             AND (c.api_next_at IS NULL OR c.api_next_at <= now())
                             AND (c.api_lease_until IS NULL OR c.api_lease_until < now())) AS work
             FROM platform.cm_connector_config k WHERE k.id = 1`))[0];
        if (!due?.enabled || !due.work) return;
        await this.jobs.enqueue(council, CM_QUEUE, {}, { dedupeKey: CM_QUEUE, maxAttempts: 1 });
      } catch { /* a database that is not answering is the watchdog's to report */ }
    });
  }

  // ===========================================================================
  //  Settings
  // ===========================================================================
  private async row(council: string): Promise<any> {
    return (await this.tenant.query<any>(council, `SELECT * FROM platform.cm_connector_config WHERE id = 1`))[0] || {};
  }

  private secretRef(council: string) {
    return { council, table: 'platform.cm_connector_config', column: 'secret', rowKey: '1' };
  }

  async getConfig(council: string): Promise<Record<string, any>> {
    const k = await this.row(council);
    const api = cmServiceApiUrl();
    const env = environment().name;
    const instance = await instanceKeyFor(this.tenant, council);
    const mappings = await this.tenant.query<any>(council,
      `SELECT item_kind AS "itemKind", record_type AS "recordType", classification, security_level AS "securityLevel",
              container_mode AS "containerMode", fixed_container AS "fixedContainer", container_record_type AS "containerRecordType",
              additional_fields AS "additionalFields", updated_at AS "updatedAt"
         FROM platform.cm_mapping ORDER BY array_position(ARRAY['customer','property','service_request','complaint','default'], item_kind)`);
    const summary = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status = 'pending' AND fell_back_at IS NULL AND status_detail IS NULL)::int AS waiting,
              count(*) FILTER (WHERE status = 'pending' AND fell_back_at IS NULL AND status_detail IS NOT NULL)::int AS held,
              count(*) FILTER (WHERE status = 'pending' AND fell_back_at IS NULL AND api_attempts > 0)::int AS retrying,
              count(*) FILTER (WHERE fell_back_at IS NOT NULL AND status <> 'captured')::int AS "fellBack",
              count(*) FILTER (WHERE status = 'failed' AND sent_via IS DISTINCT FROM 'drop' AND api_attempts > 0)::int AS failed,
              count(*) FILTER (WHERE status = 'captured' AND sent_via = 'api')::int AS captured
         FROM platform.edrms_capture`))[0];
    const boundHere = !k.enabled || (k.bound_environment === env && k.bound_instance === instance);
    return {
      enabled: !!k.enabled,
      serviceApiUrl: api.url, serviceApiProblem: api.problem,
      authKind: k.auth_kind || 'basic', username: k.username || '', hasSecret: !!k.secret,
      webClientUrl: k.web_client_url || '', timeoutMs: Number(k.timeout_ms || 30000), maxAttempts: Number(k.max_attempts || 6),
      fallbackToDrop: k.fallback_to_drop !== false, openSecurityLevels: k.open_security_levels || ['Unrestricted'],
      extrefClause: k.extref_clause || 'externalId',
      boundEnvironment: k.bound_environment || null, boundInstance: k.bound_instance || null,
      environment: env, instance, boundHere,
      boundProblem: boundHere ? null
        : `The connector was switched on in ${k.bound_environment} (${k.bound_instance}), and this is ${env} (${instance}). It sends nothing here until it is switched on again here. That stops a copy of the council's data sending its documents into Content Manager a second time.`,
      lastTest: k.last_test_at ? { at: k.last_test_at, ok: !!k.last_test_ok, detail: k.last_test_detail } : null,
      mappings, summary, fieldTokens: FIELD_TOKENS, itemKinds: ITEM_KINDS,
    };
  }

  async saveConfig(council: string, dto: any, userId: string | null): Promise<Record<string, any>> {
    const k = await this.row(council);
    const authKind = dto?.authKind === undefined ? (k.auth_kind || 'basic') : String(dto.authKind);
    if (!['basic', 'bearer'].includes(authKind)) throw new BadRequestException('Choose how iConciergeCRM signs in to Content Manager: a user name and password, or a token.');
    const username = dto?.username === undefined ? (k.username ?? null) : (String(dto.username || '').trim().slice(0, 200) || null);
    let web = dto?.webClientUrl === undefined ? (k.web_client_url ?? null) : (String(dto.webClientUrl || '').trim() || null);
    if (web) {
      if (!/^https?:\/\/[^\s]+$/i.test(web) || !web.includes('{uri}')) {
        throw new BadRequestException('The web client address has to be an http:// or https:// address with {uri} where the record\'s number goes, for example https://cm.council.nsw.gov.au/ContentManagerWeb/?uri={uri}.');
      }
      web = web.slice(0, 500);
    }
    const timeout = dto?.timeoutMs === undefined ? Number(k.timeout_ms || 30000) : Math.round(Number(dto.timeoutMs));
    if (!(timeout >= 2000 && timeout <= 300000)) throw new BadRequestException('The time to wait for Content Manager has to be between 2 and 300 seconds.');
    const attempts = dto?.maxAttempts === undefined ? Number(k.max_attempts || 6) : Math.round(Number(dto.maxAttempts));
    if (!(attempts >= 1 && attempts <= 50)) throw new BadRequestException('The number of tries has to be between 1 and 50.');
    const fallback = dto?.fallbackToDrop === undefined ? k.fallback_to_drop !== false : !!dto.fallbackToDrop;
    let levels: string[] = k.open_security_levels || ['Unrestricted'];
    if (dto?.openSecurityLevels !== undefined) {
      levels = (Array.isArray(dto.openSecurityLevels) ? dto.openSecurityLevels : String(dto.openSecurityLevels).split(','))
        .map((x: any) => String(x).trim()).filter(Boolean).slice(0, 20);
    }
    const extref = dto?.extrefClause === undefined ? (k.extref_clause || 'externalId') : String(dto.extrefClause || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(extref)) throw new BadRequestException('The external reference search clause is a single Content Manager search word, such as externalId.');
    const enabled = dto?.enabled === undefined ? !!k.enabled : !!dto.enabled;

    let sealed: string | null = k.secret ?? null;
    if (dto?.secret !== undefined && String(dto.secret) !== '') {
      sealed = await secrets.seal(this.tenant, council, this.secretRef(council), String(dto.secret));
    }
    if (enabled) {
      const api = cmServiceApiUrl();
      if (!api.url) throw new BadRequestException(api.problem!);
      if (!sealed) throw new BadRequestException(authKind === 'basic' ? 'Enter the Content Manager password before switching the connector on.' : 'Enter the token before switching the connector on.');
      if (authKind === 'basic' && !username) throw new BadRequestException('Enter the Content Manager user name before switching the connector on.');
      const mapped = await this.tenant.query<any>(council, `SELECT 1 FROM platform.cm_mapping LIMIT 1`);
      if (!mapped.length) throw new BadRequestException('Add at least one mapping (which record type and container documents go to) before switching the connector on. A "default" mapping catches everything.');
    }
    // Switching on HERE binds it HERE.
    const env = environment().name;
    const instance = await instanceKeyFor(this.tenant, council);
    // Switching it on (or on again, explicitly) is what binds it; saving other
    // settings leaves the binding where it was.
    const rebind = enabled && (!k.enabled || dto?.enabled === true);
    const bindEnv = rebind ? env : (k.bound_environment ?? null);
    const bindInst = rebind ? instance : (k.bound_instance ?? null);

    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `UPDATE platform.cm_connector_config
            SET enabled = $1, auth_kind = $2, username = $3, secret = $4, web_client_url = $5, timeout_ms = $6,
                max_attempts = $7, fallback_to_drop = $8, open_security_levels = $9, extref_clause = $10,
                bound_environment = $11, bound_instance = $12, updated_by = $13, updated_at = now()
          WHERE id = 1`,
        [enabled, authKind, username, sealed, web, timeout, attempts, fallback, levels, extref, bindEnv, bindInst, userId]);
      await c.query(
        `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
         VALUES ('platform','cm_connector_config','1','update',$1,$2::jsonb,$3::jsonb,$4::text[])`,
        [userId, JSON.stringify({ enabled: !!k.enabled, authKind: k.auth_kind, username: k.username, fallbackToDrop: k.fallback_to_drop }),
         JSON.stringify({ enabled, authKind, username, fallbackToDrop: fallback, secretChanged: dto?.secret ? true : false }),
         ['enabled', 'auth_kind', 'username', 'fallback_to_drop', ...(dto?.secret ? ['secret'] : [])]]);
    });
    return this.getConfig(council);
  }

  async saveMapping(council: string, kind: string, dto: any, userId: string | null): Promise<Record<string, any>> {
    if (!(ITEM_KINDS as readonly string[]).includes(kind)) throw new BadRequestException('Choose customer, property, service request, complaint or default.');
    const recordType = String(dto?.recordType || '').trim();
    if (!recordType) throw new BadRequestException('Enter the Content Manager record type documents of this kind are created as, for example Document.');
    const mode = String(dto?.containerMode || 'per_item');
    if (!['none', 'fixed', 'per_item'].includes(mode)) throw new BadRequestException('Choose no container, one fixed container, or a container for each item.');
    const fixed = String(dto?.fixedContainer || '').trim() || null;
    const ctype = String(dto?.containerRecordType || '').trim() || null;
    if (mode === 'fixed' && !fixed) throw new BadRequestException('Enter the record number of the container documents go into.');
    if (mode === 'per_item' && !ctype) throw new BadRequestException('Enter the record type for the containers iConciergeCRM creates, for example Customer File.');
    if (mode === 'per_item' && kind === 'default') throw new BadRequestException('The default mapping has no single item to make a container for. Choose no container, or one fixed container.');
    const fields: Record<string, string> = {};
    const raw = dto?.additionalFields && typeof dto.additionalFields === 'object' ? dto.additionalFields : {};
    for (const [name, token] of Object.entries(raw)) {
      const n = String(name).trim();
      if (!n) continue;
      if (!/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(n)) throw new BadRequestException(`"${n}" is not a Content Manager field name. Use the field's search name, letters and numbers only.`);
      if (!FIELD_TOKENS[String(token)]) throw new BadRequestException(`"${token}" is not one of the values iConciergeCRM can fill a field with.`);
      fields[n] = String(token);
    }
    const t = (v: any, n = 200) => (String(v ?? '').trim().slice(0, n) || null);
    await this.tenant.withUser(council, userId, (c) => c.query(
      `INSERT INTO platform.cm_mapping (item_kind, record_type, classification, security_level, container_mode, fixed_container, container_record_type, additional_fields, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,now())
       ON CONFLICT (item_kind) DO UPDATE SET record_type = EXCLUDED.record_type, classification = EXCLUDED.classification,
         security_level = EXCLUDED.security_level, container_mode = EXCLUDED.container_mode, fixed_container = EXCLUDED.fixed_container,
         container_record_type = EXCLUDED.container_record_type, additional_fields = EXCLUDED.additional_fields,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [kind, recordType.slice(0, 200), t(dto?.classification), t(dto?.securityLevel), mode, mode === 'fixed' ? fixed : null,
       mode === 'per_item' ? ctype : null, JSON.stringify(fields), userId]));
    // A held row that was waiting for exactly this is tried again on the next pass.
    await this.tenant.query(council,
      `UPDATE platform.edrms_capture SET status_detail = NULL, updated_at = now()
        WHERE status = 'pending' AND fell_back_at IS NULL AND status_detail LIKE 'Waiting for a Content Manager mapping%'`);
    return this.getConfig(council);
  }

  async deleteMapping(council: string, kind: string, userId: string | null): Promise<Record<string, any>> {
    await this.tenant.withUser(council, userId, (c) => c.query(`DELETE FROM platform.cm_mapping WHERE item_kind = $1`, [kind]));
    return this.getConfig(council);
  }

  /** The connection for this council, or the sentence saying why there is none. */
  private async conn(council: string, k: any): Promise<CmConn> {
    const api = cmServiceApiUrl();
    if (!api.url) throw new BadRequestException(api.problem!);
    const secret = await secrets.readOrNull(this.tenant, council, this.secretRef(council), k.secret);
    if (!secret) throw new BadRequestException('There is no Content Manager credential stored, or it can no longer be read (the secret key changed). Enter it again in the connector settings.');
    return {
      baseUrl: api.url,
      auth: k.auth_kind === 'bearer' ? { kind: 'bearer', secret } : { kind: 'basic', username: String(k.username || ''), secret },
      timeoutMs: Number(k.timeout_ms || 30000),
      fetchImpl: this.fetchImpl,
    };
  }

  private async logCall(council: string, e: { op: string; token?: string | null; status?: number | null; ms: number; ok: boolean; uri?: string | null; number?: string | null; detail?: string | null }) {
    try {
      await this.tenant.query(council,
        `INSERT INTO platform.cm_call_log (op, capture_token, http_status, ms, ok, record_uri, record_number, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [e.op, e.token ?? null, e.status ?? null, Math.round(e.ms), e.ok, e.uri ?? null, e.number ?? null, e.detail ? String(e.detail).slice(0, 1000) : null]);
    } catch (err) { this.log.warn(`Could not write the Content Manager call log: ${tidy(err)}`); }
  }

  /** Try the connection. Creates nothing in Content Manager. */
  async test(council: string, userId: string | null): Promise<Record<string, any>> {
    const k = await this.row(council);
    const t = Date.now();
    let ok = false; let detail: string;
    try {
      const conn = await this.conn(council, k);
      const r = await cmPing(conn);
      ok = true; detail = `Content Manager answered in ${r.ms} ms, and the credential was accepted.`;
    } catch (e) { detail = tidy(e); }
    await this.logCall(council, { op: 'test', ms: Date.now() - t, ok, detail });
    await this.tenant.withUser(council, userId, (c) => c.query(
      `UPDATE platform.cm_connector_config SET last_test_at = now(), last_test_ok = $1, last_test_detail = $2 WHERE id = 1`, [ok, detail]));
    return { ok, detail };
  }

  // ===========================================================================
  //  The pass
  // ===========================================================================
  async runPass(council: string, opts: { userId: string | null; limit?: number | null }): Promise<Record<string, any>> {
    const k = await this.row(council);
    if (!k.enabled) return { status: 'refused', detail: 'The Content Manager connector is switched off.', captured: 0, retrying: 0, failed: 0, held: 0, fellBack: 0 };
    const env = environment().name;
    const instance = await instanceKeyFor(this.tenant, council);
    if (k.bound_environment !== env || k.bound_instance !== instance) {
      return { status: 'refused', detail: `The connector was switched on in ${k.bound_environment} (${k.bound_instance}) and this is ${env} (${instance}), so nothing was sent. Switch it on again here if this is where it should run.`, captured: 0, retrying: 0, failed: 0, held: 0, fellBack: 0 };
    }
    let conn: CmConn;
    try { conn = await this.conn(council, k); }
    catch (e) { return { status: 'refused', detail: tidy(e), captured: 0, retrying: 0, failed: 0, held: 0, fellBack: 0 }; }

    const limit = Math.max(1, Math.min(500, Number(opts.limit) > 0 ? Number(opts.limit) : 100));
    const rows = await this.tenant.query<any>(council,
      `UPDATE platform.edrms_capture c
          SET api_lease_until = now() + make_interval(mins => ${LEASE_MINUTES}), updated_at = now()
         FROM (SELECT id FROM platform.edrms_capture
                WHERE status = 'pending' AND fell_back_at IS NULL AND sent_via IS NULL
                  AND api_attempts < $1
                  AND (api_next_at IS NULL OR api_next_at <= now())
                  AND (api_lease_until IS NULL OR api_lease_until < now())
                  AND (batch_id IS NULL OR batch_id IN (SELECT id FROM platform.edrms_batch WHERE status <> 'running'))
                ORDER BY queued_at LIMIT $2 FOR UPDATE SKIP LOCKED) due
        WHERE c.id = due.id
    RETURNING c.*`, [Number(k.max_attempts || 6), limit]);

    const drop = (await this.tenant.query<any>(council, `SELECT enabled, access_control_map, require_access_mapping FROM platform.edrms_drop_config WHERE id = 1`))[0] || {};
    const mappings = new Map<string, any>((await this.tenant.query<any>(council, `SELECT * FROM platform.cm_mapping`)).map((m) => [m.item_kind, m]));
    const tally = { captured: 0, retrying: 0, failed: 0, held: 0, fellBack: 0 };
    const results: any[] = [];
    for (const cap of rows) {
      const r = await this.sendOne(council, k, conn, drop, mappings, cap);
      (tally as any)[r.outcome] = ((tally as any)[r.outcome] || 0) + 1;
      results.push({ token: cap.capture_token, title: cap.title, ...r });
    }
    const detail = !rows.length ? 'There was nothing waiting to be sent.'
      : `${tally.captured} captured in Content Manager`
        + (tally.retrying ? `, ${tally.retrying} to be tried again` : '')
        + (tally.held ? `, ${tally.held} waiting for a mapping` : '')
        + (tally.fellBack ? `, ${tally.fellBack} handed to the drop folder` : '')
        + (tally.failed ? `, ${tally.failed} failed and waiting for a person` : '') + '.';
    return { status: tally.failed && !tally.captured ? 'failed' : 'finished', detail, ...tally, rows: results };
  }

  private accessFor(map: Record<string, string>, marking: string): string | null {
    const want = String(marking ?? '').trim();
    if (!want) return null;
    if (map[want] != null && String(map[want]).trim() !== '') return String(map[want]).trim();
    const hit = Object.keys(map || {}).find((x) => x.trim().toLowerCase() === want.toLowerCase());
    return hit && String(map[hit]).trim() ? String(map[hit]).trim() : null;
  }

  private async hold(council: string, cap: any, why: string) {
    await this.tenant.query(council,
      `UPDATE platform.edrms_capture SET status_detail = $2, api_lease_until = NULL, updated_at = now() WHERE id = $1`, [cap.id, why]);
    return { outcome: 'held', detail: why };
  }

  private async sendOne(council: string, k: any, conn: CmConn, drop: any, mappings: Map<string, any>, cap: any): Promise<{ outcome: string; detail: string; recordNumber?: string }> {
    const token = String(cap.capture_token);
    const started = Date.now();
    try {
      const src = RECORD_COLUMNS.find((c) => c.table === cap.blob_table && c.column === cap.blob_column);
      if (!src) throw new CmError(`${cap.blob_table}.${cap.blob_column} is not a place iConciergeCRM keeps documents as records.`, null, false);
      const row = await this.describe(council, src, String(cap.row_id));
      if (!row) throw new CmError('This document no longer has a records description, so there is nothing to tell Content Manager about it.', null, false);

      const item = await this.itemFor(council, cap, row);
      await this.tenant.query(council, `UPDATE platform.edrms_capture SET item_kind = $2, item_id = $3 WHERE id = $1`, [cap.id, item.kind, item.id]);
      const mapping = mappings.get(item.kind) || mappings.get('default');
      if (!mapping) {
        return this.hold(council, cap, `Waiting for a Content Manager mapping: there is none for ${item.kind.replace('_', ' ')} documents and no default. Add one in Administration, EDRMS, Content Manager.`);
      }

      // The security level: the ordinary marking takes the mapping's; any other
      // must be mapped, or the document waits.
      const marking = String(row.security_marking ?? cap.security_marking ?? '').trim();
      let security: string | null = mapping.security_level || null;
      if (!ORDINARY.has(marking.toLowerCase())) {
        const mapped = this.accessFor(drop.access_control_map || {}, marking);
        if (!mapped) {
          return this.hold(council, cap, `Waiting: this council has not said what Content Manager calls the security marking "${marking}". Add it to the access mapping in Administration, EDRMS, and this document is sent on the next pass. It is not sent before that, because it would arrive with Content Manager's default access.`);
        }
        security = mapped;
      }

      // The bytes, following the row, and proved against the register.
      const plain = await this.bytesFor(council, src, cap, row);
      const sha = createHash('sha256').update(plain).digest('hex');
      if (row.checksum_sha256 && String(row.checksum_sha256) !== sha) {
        throw new CmError('The stored file does not match the checksum the register holds for it, so it was not sent. Run the attachment consistency check.', null, false);
      }

      // NEVER TWICE: a number we already have for this token, from the log.
      let rec: { uri: string; number: string } | null = null;
      const logged = (await this.tenant.query<any>(council,
        `SELECT record_uri, record_number FROM platform.cm_call_log WHERE capture_token = $1 AND op = 'create' AND ok AND record_number IS NOT NULL ORDER BY at DESC LIMIT 1`, [token]))[0];
      if (logged) rec = { uri: String(logged.record_uri), number: String(logged.record_number) };
      // ...or a record Content Manager made when only its reply was lost.
      if (!rec && Number(cap.api_attempts) > 0) {
        try {
          const found = await cmSearch(conn, `${k.extref_clause || 'externalId'}:${cmQuote(token)}`, 2);
          if (found.records[0]?.number) {
            rec = { uri: found.records[0].uri, number: found.records[0].number };
            await this.logCall(council, { op: 'recover', token, ms: Date.now() - started, ok: true, uri: rec.uri, number: rec.number, detail: 'Found the record a lost reply had already created.' });
          }
        } catch { /* the search is a courtesy; the create below is the answer */ }
      }

      if (!rec) {
        const container = await this.containerFor(council, conn, k, mapping, item);
        const values = this.tokenValues(row, cap, item);
        const fields: Record<string, string> = {};
        for (const [name, tok] of Object.entries(mapping.additional_fields || {})) {
          const v = values[String(tok)];
          if (v != null && String(v) !== '') fields[name] = String(v);
        }
        const t0 = Date.now();
        const created = await cmCreateRecord(conn, {
          title: String(row.title || cap.title || row.file_name || 'Document'),
          recordType: String(row.edrms_record_type || mapping.record_type),
          container, classification: mapping.classification || null, security,
          externalReference: token, dateCreated: row.document_date || null, fields,
          file: { bytes: plain, fileName: String(row.file_name || `${token}.bin`), mimeType: String(row.mime_type || 'application/octet-stream') },
        });
        rec = { uri: created.uri, number: created.number! };
        // Written down BEFORE custody, so a database that fails now cannot make
        // the next pass create it again.
        await this.logCall(council, { op: 'create', token, status: created.status, ms: Date.now() - t0, ok: true, uri: rec.uri, number: rec.number, detail: container ? `In container ${container}.` : null });
      }

      // Custody, in the one place it ever passes.
      const result = await this.tenant.withUser(council, null, async (c) => {
        await c.query(
          `UPDATE platform.edrms_capture
              SET status = 'written', sent_via = 'api', checksum_sha256 = $2, byte_size = $3, written_at = now(),
                  status_detail = NULL, api_lease_until = NULL, api_last_error = NULL, updated_at = now()
            WHERE id = $1`, [cap.id, sha, plain.length]);
        return (await c.query(`SELECT platform.edrms_take_custody($1, $2, $3, $4) AS r`, [token, rec!.number, rec!.uri, sha])).rows[0]?.r;
      });
      if (result !== 'captured') throw new CmError(`Content Manager created record ${rec.number}, but custody could not pass (${result}). The record number is kept in the call log, so it will not be created again.`, null, true);
      return { outcome: 'captured', detail: `Record ${rec.number}`, recordNumber: rec.number };
    } catch (e) {
      const err = e instanceof CmError ? e : new CmError(tidy(e), null, true);
      const attempts = Number(cap.api_attempts || 0) + 1;
      await this.logCall(council, { op: 'create', token, status: err.status, ms: Date.now() - started, ok: false, detail: err.message });
      const max = Number(k.max_attempts || 6);
      if (attempts >= max || !err.retryable) {
        if (k.fallback_to_drop !== false && drop.enabled) {
          await this.tenant.query(council,
            `UPDATE platform.edrms_capture SET api_attempts = $2, api_last_error = $3, api_lease_until = NULL, fell_back_at = now(),
                    status_detail = NULL, updated_at = now() WHERE id = $1`, [cap.id, attempts, err.message]);
          return { outcome: 'fellBack', detail: `Handed to the drop folder after ${attempts} tr${attempts === 1 ? 'y' : 'ies'}: ${err.message}` };
        }
        await this.tenant.query(council,
          `UPDATE platform.edrms_capture SET status = 'failed', attempts = attempts + 1, api_attempts = $2, api_last_error = $3, last_error = $3,
                  api_lease_until = NULL, updated_at = now() WHERE id = $1`, [cap.id, attempts, err.message]);
        return { outcome: 'failed', detail: err.message };
      }
      const waitMin = Math.min(360, 2 ** attempts);
      await this.tenant.query(council,
        `UPDATE platform.edrms_capture SET api_attempts = $2, api_last_error = $3, api_lease_until = NULL,
                api_next_at = now() + make_interval(mins => $4), updated_at = now() WHERE id = $1`, [cap.id, attempts, err.message, waitMin]);
      return { outcome: 'retrying', detail: `Try ${attempts} of ${max} did not work, trying again in ${waitMin} minute${waitMin === 1 ? '' : 's'}: ${err.message}` };
    }
  }

  /** Put failed or handed-over rows back on the live queue. A person's decision. */
  async requeue(council: string, ids: string[], userId: string | null): Promise<Record<string, any>> {
    const clean = (ids || []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 1000);
    if (!clean.length) throw new BadRequestException('Choose the documents to try again.');
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      `UPDATE platform.edrms_capture
          SET status = 'pending', api_attempts = 0, api_next_at = NULL, api_lease_until = NULL, fell_back_at = NULL,
              status_detail = NULL, requeued_by = $2, requeued_at = now(), updated_at = now()
        WHERE id = ANY($1::uuid[]) AND status IN ('pending', 'failed') AND sent_via IS DISTINCT FROM 'drop'`, [clean, userId])).rowCount);
    return { requeued: n };
  }

  /** The work list: everything not yet captured, and the last calls. */
  async queue(council: string): Promise<Record<string, any>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, capture_token AS token, title, register_code AS register, status, status_detail AS "statusDetail",
              api_attempts AS attempts, api_next_at AS "nextTry", api_last_error AS "lastError", fell_back_at AS "fellBackAt",
              item_kind AS "itemKind", edrms_record_number AS "recordNumber", queued_at AS "queuedAt"
         FROM platform.edrms_capture
        WHERE sent_via IS DISTINCT FROM 'drop' AND status <> 'captured'
        ORDER BY (status = 'failed') DESC, (api_attempts > 0) DESC, queued_at LIMIT 300`);
    const calls = await this.tenant.query<any>(council,
      `SELECT at, op, capture_token AS token, http_status AS "httpStatus", ms, ok, record_number AS "recordNumber", detail
         FROM platform.cm_call_log ORDER BY at DESC LIMIT 100`);
    return { rows, calls };
  }

  // ===========================================================================
  //  Which item a document belongs to, and its container
  // ===========================================================================
  private async itemFor(council: string, cap: any, row: any): Promise<Item> {
    let kind: ItemKind = 'default'; let id: string | null = null;
    if (cap.blob_table === 'property.sr_attachment') {
      const r = (await this.tenant.query<any>(council, `SELECT request_id FROM property.sr_attachment WHERE id = $1`, [cap.row_id]))[0];
      if (r?.request_id) { kind = 'service_request'; id = r.request_id; }
    } else if (cap.blob_table === 'property.attachment') {
      const r = (await this.tenant.query<any>(council, `SELECT entity_code, record_id FROM property.attachment WHERE id = $1`, [cap.row_id]))[0];
      const code = String(r?.entity_code || '');
      if (['customer', 'property', 'service_request', 'complaint'].includes(code) && r?.record_id) { kind = code as ItemKind; id = r.record_id; }
    }
    const item: Item = { kind, id, containerTitle: null };
    if (!id) return item;
    if (kind === 'customer') {
      const c = (await this.tenant.query<any>(council, `SELECT customer_number, full_name FROM property.customer WHERE id = $1`, [id]))[0];
      Object.assign(item, { customerNumber: c?.customer_number, customerName: c?.full_name, containerTitle: `Customer ${c?.customer_number || ''}, ${c?.full_name || ''}`.trim() });
    } else if (kind === 'property') {
      const p = (await this.tenant.query<any>(council, `SELECT property_number, formatted_address FROM property.property WHERE id = $1`, [id]))[0];
      Object.assign(item, { propertyNumber: p?.property_number, propertyAddress: p?.formatted_address, containerTitle: `Property ${p?.property_number || ''}, ${p?.formatted_address || ''}`.trim() });
    } else if (kind === 'service_request' || kind === 'complaint') {
      const t = kind === 'service_request' ? 'property.service_request' : 'property.complaint';
      const s = (await this.tenant.query<any>(council,
        `SELECT s.reference_number, cu.customer_number, cu.full_name, pp.property_number, pp.formatted_address
           FROM ${t} s LEFT JOIN property.customer cu ON cu.id = s.customer_id LEFT JOIN property.property pp ON pp.id = s.property_id
          WHERE s.id = $1`, [id]))[0];
      Object.assign(item, {
        [kind === 'service_request' ? 'requestNumber' : 'complaintNumber']: s?.reference_number,
        customerNumber: s?.customer_number, customerName: s?.full_name, propertyNumber: s?.property_number, propertyAddress: s?.formatted_address,
        containerTitle: `${kind === 'service_request' ? 'Service request' : 'Complaint'} ${s?.reference_number || ''}${s?.formatted_address ? `, ${s.formatted_address}` : ''}`,
      });
    }
    return item;
  }

  private tokenValues(row: any, cap: any, item: Item): Record<string, string | null> {
    return {
      customerNumber: item.customerNumber ?? null, customerName: item.customerName ?? null,
      propertyNumber: item.propertyNumber ?? null, propertyAddress: item.propertyAddress ?? null,
      requestNumber: item.requestNumber ?? null, complaintNumber: item.complaintNumber ?? null,
      documentDate: row.document_date ?? null, documentType: row.document_type ?? null,
      register: row.register_code ?? cap.register_code ?? null,
      disposalClass: row.classId ? classRef(row.authority, row.classNo) : (row.disposal_class ?? null),
      author: row.author ?? null, title: row.title ?? cap.title ?? null, captureToken: String(cap.capture_token),
    };
  }

  private async containerFor(council: string, conn: CmConn, k: any, mapping: any, item: Item): Promise<string | null> {
    if (mapping.container_mode === 'none') return null;
    if (mapping.container_mode === 'fixed') return String(mapping.fixed_container);
    if (!item.id) return mapping.fixed_container || null;
    const have = (await this.tenant.query<any>(council,
      `SELECT record_number FROM platform.cm_container WHERE item_kind = $1 AND item_id = $2`, [item.kind, item.id]))[0];
    if (have) return String(have.record_number);
    const ext = `iconcierge:${item.kind}:${item.id}`;
    let rec: CmRecord | null = null;
    try { rec = (await cmSearch(conn, `${k.extref_clause || 'externalId'}:${cmQuote(ext)}`, 2)).records[0] || null; } catch { rec = null; }
    const t0 = Date.now();
    if (!rec || !rec.number) {
      const made = await cmCreateRecord(conn, {
        title: item.containerTitle || `${item.kind} ${item.id}`, recordType: String(mapping.container_record_type),
        classification: mapping.classification || null, security: mapping.security_level || null, externalReference: ext,
      });
      rec = made;
      await this.logCall(council, { op: 'container', status: made.status, ms: Date.now() - t0, ok: true, uri: made.uri, number: made.number, detail: item.containerTitle });
    }
    await this.tenant.query(council,
      `INSERT INTO platform.cm_container (item_kind, item_id, record_uri, record_number, title) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [item.kind, item.id, rec.uri, rec.number, item.containerTitle]);
    return String(rec.number);
  }

  private async describe(council: string, src: RecordColumn, rowId: string): Promise<any | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT m.title, to_char(m.document_date, 'YYYY-MM-DD') AS document_date, m.author,
              m.register_code, m.document_type, m.record_class, m.disposal_class, m.security_marking,
              m.external_container, m.edrms_record_type, m.custodian,
              t.${src.nameCol} AS file_name,
              ${src.mimeCol ? `t.${src.mimeCol}` : 'NULL'} AS mime_type,
              ${src.checksumCol ? `t.${src.checksumCol}` : 'NULL'} AS checksum_sha256,
              ${src.external ? `t.${src.external.storageCol}` : `'database'`} AS storage,
              ${src.external ? `t.${src.external.keyCol}` : 'NULL'} AS storage_key,
              ${CLASS_COLUMNS}
         FROM platform.record_metadata m
         JOIN ${src.table} t ON t.id = m.row_id
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id
         LEFT JOIN disposal.class     c ON c.id = s.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = $3`,
      [src.table, src.column, rowId]);
    return rows[0] ?? null;
  }

  private async bytesFor(council: string, src: RecordColumn, cap: any, row: any): Promise<Buffer> {
    const ref = { council, table: src.table, column: src.column, rowKey: String(cap.row_id) };
    const where = String(row.storage || 'database');
    if (where === 'database') {
      const got = await this.tenant.query<{ blob: Buffer | null }>(council, `SELECT ${src.column} AS blob FROM ${src.table} WHERE id = $1`, [cap.row_id]);
      const stored = got[0]?.blob ?? null;
      if (!stored) throw new CmError('The row says its bytes are in the database and the column is empty.', null, false);
      return this.storage.get(ref, 'database', null, stored);
    }
    if (!row.storage_key) throw new CmError(`The row says its bytes are in ${where} storage but records no key for them.`, null, false);
    return this.storage.get(ref, where, String(row.storage_key), null).catch((e: any) => {
      throw new CmError(/ENOENT/.test(String(e?.code || e?.message)) ? `The bytes for this document are not in ${where} storage. Run the attachment consistency check.` : `The bytes could not be read from ${where} storage.`, null, false);
    });
  }

  // ===========================================================================
  //  Related documents, for the customer, property and request screens
  // ===========================================================================
  private static readonly VIEW: Record<string, string> = {
    customer: 'customers.view', property: 'property.view', service_request: 'requests.view', complaint: 'complaints.view',
  };

  private assertCanSee(user: any, kind: string) {
    const need = CmLiveService.VIEW[kind];
    if (!need) throw new BadRequestException('Related documents are shown for a customer, a property, a service request or a complaint.');
    const perms: string[] = user?.permissions || [];
    if (!perms.includes('*') && !hasPermission(perms, need)) throw new ForbiddenException(`You need ${need} to see this ${kind.replace('_', ' ')}'s documents.`);
  }

  private cleared(user: any, levels: string[], security: string | null): boolean {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*') || hasPermission(perms, 'disposal.view') || hasPermission(perms, 'admin.config')) return true;
    if (!security) return true;
    return levels.some((l) => l.trim().toLowerCase() === security.trim().toLowerCase());
  }

  async related(council: string, user: any, kind: string, id: string, q?: string): Promise<Record<string, any>> {
    this.assertCanSee(user, kind);
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new BadRequestException('That is not a record.');
    const k = await this.row(council);
    const ours = await this.tenant.query<any>(council,
      `SELECT c.title, c.edrms_record_number AS "recordNumber", c.edrms_uri AS uri, c.returned_at AS "capturedAt", c.sent_via AS "sentVia",
              c.security_marking AS marking
         FROM platform.edrms_capture c WHERE c.item_kind = $1 AND c.item_id = $2 AND c.status = 'captured'
        ORDER BY c.returned_at DESC LIMIT 200`, [kind, id]);
    const container = (await this.tenant.query<any>(council,
      `SELECT record_number AS "recordNumber", record_uri AS uri, title FROM platform.cm_container WHERE item_kind = $1 AND item_id = $2`, [kind, id]))[0] || null;
    const levels: string[] = k.open_security_levels || ['Unrestricted'];
    const out: Record<string, any> = { enabled: !!k.enabled, container, captured: ours, records: [], hidden: 0, searched: false, problem: null,
      webClientUrl: k.web_client_url || null };
    if (!k.enabled) { out.problem = 'The Content Manager connector is switched off, so only documents iConciergeCRM has already sent are listed.'; return out; }
    const term = String(q || '').trim().slice(0, 120);
    let query: string | null = null;
    if (container && term) query = `container:${cmQuote(container.recordNumber)} and title:${cmQuote(term)}`;
    else if (container) query = `container:${cmQuote(container.recordNumber)}`;
    else if (term) query = `title:${cmQuote(term)}`;
    if (!query) { out.problem = 'There is no Content Manager container for this yet. Search by title to look across Content Manager.'; return out; }
    const t0 = Date.now();
    try {
      const conn = await this.conn(council, k);
      const found = await cmSearch(conn, query, 100);
      await this.logCall(council, { op: 'search', ms: Date.now() - t0, ok: true, detail: `${found.records.length} found for a ${kind.replace('_', ' ')}` });
      out.searched = true;
      for (const r of found.records) {
        if (this.cleared(user, levels, r.security)) out.records.push({ ...r, openUrl: k.web_client_url ? String(k.web_client_url).replace('{uri}', encodeURIComponent(r.uri)) : null });
        else out.hidden++;
      }
    } catch (e) {
      await this.logCall(council, { op: 'search', ms: Date.now() - t0, ok: false, detail: tidy(e) });
      out.problem = `Content Manager could not be searched just now: ${tidy(e)}`;
    }
    return out;
  }

  /** Build 59 (Changes v19): search Content Manager by title, to link an existing record
   *  to a requisition or order. Only records the officer is cleared to see are returned. */
  async searchTitles(council: string, user: any, term: string): Promise<Record<string, any>> {
    const k = await this.row(council);
    const out: Record<string, any> = { enabled: !!k.enabled, records: [], hidden: 0, problem: null };
    if (!k.enabled) return out;
    const t = String(term || '').trim().slice(0, 120);
    if (t.length < 2) return out;
    const levels: string[] = k.open_security_levels || ['Unrestricted'];
    const t0 = Date.now();
    try {
      const conn = await this.conn(council, k);
      const found = await cmSearch(conn, `title:${cmQuote(t)}`, 50);
      await this.logCall(council, { op: 'search', ms: Date.now() - t0, ok: true, detail: `${found.records.length} found to link` });
      for (const r of found.records) {
        if (this.cleared(user, levels, r.security)) out.records.push({ ...r, openUrl: k.web_client_url ? String(k.web_client_url).replace('{uri}', encodeURIComponent(r.uri)) : null });
        else out.hidden++;
      }
    } catch (e) {
      await this.logCall(council, { op: 'search', ms: Date.now() - t0, ok: false, detail: tidy(e) });
      out.problem = `Content Manager could not be searched just now: ${tidy(e)}`;
    }
    return out;
  }

  /** The address that opens a Content Manager record in its web client, when the council has set one. */
  async openUrlFor(council: string, uri: string | null): Promise<string | null> {
    if (!uri) return null;
    const k = await this.row(council).catch(() => null);
    return k?.web_client_url ? String(k.web_client_url).replace('{uri}', encodeURIComponent(uri)) : null;
  }

  /** One Content Manager document, opened through iConciergeCRM, after the same checks. */
  async document(council: string, user: any, kind: string, uri: string): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
    this.assertCanSee(user, kind);
    const k = await this.row(council);
    if (!k.enabled) throw new NotFoundException('The Content Manager connector is switched off.');
    const conn = await this.conn(council, k);
    const t0 = Date.now();
    const rec = await cmGetRecord(conn, String(uri)).catch((e) => { throw new BadRequestException(tidy(e)); });
    if (!rec) throw new NotFoundException('Content Manager has no such record.');
    if (!this.cleared(user, k.open_security_levels || ['Unrestricted'], rec.security)) {
      throw new ForbiddenException('That record\'s security level is not one you are cleared to see in iConciergeCRM.');
    }
    const doc = await cmDownload(conn, String(uri)).catch((e) => { throw new BadRequestException(tidy(e)); });
    await this.logCall(council, { op: 'open', ms: Date.now() - t0, ok: true, uri: rec.uri, number: rec.number });
    const ext = rec.extension ? `.${String(rec.extension).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}` : '';
    return { bytes: doc.bytes, contentType: doc.contentType, fileName: doc.fileName || `${rec.number || rec.uri}${ext}` };
  }
}
