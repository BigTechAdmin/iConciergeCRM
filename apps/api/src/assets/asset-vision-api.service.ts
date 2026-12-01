import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { secrets, SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';
import { MaintenanceService } from '../jobs/maintenance.service';
import { AssetFeedService } from './asset-feed.service';

/* =============================================================================
 * ASSET VISION BY API, BOTH WAYS (WP10.24, WP10.25; migration 0438)
 *
 * Off by default; LGERP's own asset module is the recommended register. When a
 * council keeps Asset Vision:
 *   pull  GET the lifecycle path and the forecast path, map each record with
 *         the council's field map, and load them through the SAME loaders as an
 *         Asset Vision file (asset-feed.service), so a pull and a file land the
 *         same way: matched by external reference, an unmatched asset kept for
 *         an officer, a forecast refused whole if any row is bad.
 *   push  POST LGERP's register changes since the last push: assets added,
 *         changed or disposed, with their latest condition, keyed by the Asset
 *         Vision id where the asset has one.
 * Paths, authentication and field names are settings, from the council's own
 * Asset Vision API documentation.
 * ========================================================================== */
const REF: (c: string) => SecretRef = (council) => ({ council, table: 'property.asset_vision_api', column: 'secret', rowKey: '1' });
if (!SECRET_SLOTS.some((s) => s.key === 'assets.assetVisionKey')) {
  SECRET_SLOTS.push({
    key: 'assets.assetVisionKey', label: 'Asset Vision API key', table: 'property.asset_vision_api', column: 'secret',
    async select(c) { const r = await c.query(`SELECT '1' AS "rowKey", secret AS value FROM property.asset_vision_api WHERE id=1`); return r.rows.filter((x: any) => x.value); },
    async update(c, _k, v) { await c.query(`UPDATE property.asset_vision_api SET secret=$1 WHERE id=1`, [v]); },
  });
}
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const pick = (o: any, path: string) => String(path || '').split('.').reduce((x: any, k) => (x == null ? undefined : x[k]), o);
const PATH = /^\/[A-Za-z0-9_\-./{}?=&]*$/;

@Injectable()
export class AssetVisionApiService implements OnApplicationBootstrap {
  private readonly log = new Logger('AssetVisionApi');
  constructor(private readonly tenant: TenantService, private readonly feed: AssetFeedService, private readonly maintenance: MaintenanceService) {}

  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('assetvision.sync', async (council) => {
      const s = await this.row(council).catch(() => null);
      if (!s?.enabled) return;
      if (s.last_pull_at && Date.now() - new Date(s.last_pull_at).getTime() < s.pull_hours * 3600_000) return;
      await this.sync(council, null).catch((e) => this.log.warn(`Asset Vision sync for ${council}: ${e?.message || e}`));
    });
  }

  private async row(council: string) { return (await this.tenant.query<any>(council, `SELECT * FROM property.asset_vision_api WHERE id=1`))[0] || {}; }

  async settings(council: string) {
    const s = await this.row(council);
    return { enabled: !!s.enabled, baseUrl: s.base_url || '', authType: s.auth_type, authHeader: s.auth_header, hasSecret: !!s.secret, lifecyclePath: s.lifecycle_path || '', forecastPath: s.forecast_path || '', pushPath: s.push_path || '',
      fieldMap: s.field_map, pullHours: s.pull_hours, lastPullAt: s.last_pull_at, lastPushAt: s.last_push_at, lastResult: s.last_result || null };
  }

  async save(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const vals: any[] = [];
    const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (dto.baseUrl !== undefined) { const v = String(dto.baseUrl || '').trim(); if (v) await assertConfiguredUrl(v, 'Asset Vision', { requireHttps: true, when: 'saving' }); put('base_url', v || null); }
    if (dto.authType !== undefined) { if (!['bearer', 'api_key', 'basic'].includes(dto.authType)) throw new BadRequestException('Authentication is a bearer token, an API key header or basic.'); put('auth_type', dto.authType); }
    if (dto.authHeader !== undefined) { if (!/^[A-Za-z][A-Za-z0-9-]{1,60}$/.test(String(dto.authHeader))) throw new BadRequestException('The header is a name such as Authorization or X-Api-Key.'); put('auth_header', dto.authHeader); }
    for (const [k, col] of [['lifecyclePath', 'lifecycle_path'], ['forecastPath', 'forecast_path'], ['pushPath', 'push_path']] as const) {
      if (dto[k] === undefined) continue; const v = String(dto[k] || '').trim();
      if (v && !PATH.test(v)) throw new BadRequestException('A path starts with / and is part of an address, such as /api/v1/assets/condition.');
      put(col, v || null);
    }
    if (dto.fieldMap !== undefined) put('field_map', JSON.stringify(dto.fieldMap || {}));
    if (dto.pullHours !== undefined) put('pull_hours', Math.max(1, Math.min(168, Number(dto.pullHours) || 24)));
    if (dto.enabled !== undefined) put('enabled', !!dto.enabled);
    if (dto.secret !== undefined) put('secret', dto.secret ? await secrets.seal(this.tenant, council, REF(council), String(dto.secret)) : null);
    if (sets.length) { put('updated_by', user); await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.asset_vision_api SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals)); }
    return this.settings(council);
  }

  private async call(council: string, s: any, method: 'GET' | 'POST', path: string, body?: any) {
    const url = await assertConfiguredUrl(`${String(s.base_url).replace(/\/$/, '')}${path}`, 'Asset Vision', { requireHttps: true, when: 'sending' });
    const key = s.secret ? await secrets.readOrNull(this.tenant, council, REF(council), s.secret) : null;
    if (!key) throw new BadRequestException('The Asset Vision API key is not set, or could not be read on this server.');
    const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json' };
    headers[s.auth_header || 'Authorization'] = s.auth_type === 'bearer' ? `Bearer ${key}` : s.auth_type === 'basic' ? `Basic ${Buffer.from(key).toString('base64')}` : key;
    const r = await fetchWithTimeout(url.toString(), { method, headers, body: body ? JSON.stringify(body) : undefined, timeoutMs: 60_000 });
    const text = await r.text();
    if (!r.ok) throw new BadRequestException(`Asset Vision answered HTTP ${r.status} for ${path}.`);
    try { return text ? JSON.parse(text) : null; } catch { throw new BadRequestException(`Asset Vision's answer for ${path} was not JSON.`); }
  }

  private items(data: any, fm: any) { const list = Array.isArray(data) ? data : pick(data, fm.items || 'items') ?? data?.data ?? data?.results; return Array.isArray(list) ? list : []; }

  /** Pull, then push. */
  async sync(council: string, user: string | null) {
    const s = await this.row(council);
    if (!s.base_url) throw new BadRequestException('Enter Asset Vision\'s API address first.');
    const fm = s.field_map || {};
    const result: any = { at: new Date().toISOString() };
    if (s.lifecycle_path) {
      const rows = this.items(await this.call(council, s, 'GET', s.lifecycle_path), fm);
      const head = 'assetid,condition,remaininglife,replacementcost,costtosatisfactory,assessmentdate';
      const text = [head, ...rows.map((x) => [pick(x, fm.assetId), pick(x, fm.condition), pick(x, fm.remainingLife), pick(x, fm.replacementCost), pick(x, fm.costToSatisfactory), String(pick(x, fm.assessedOn) ?? '').slice(0, 10)].map(csvCell).join(','))].join('\n');
      result.lifecycle = rows.length ? await this.feed.loadLifecycle(council, user, { text, fileName: `API ${s.lifecycle_path}`, sourceSystem: 'Asset Vision API' }) : { rows: 0 };
    }
    if (s.forecast_path) {
      const rows = this.items(await this.call(council, s, 'GET', s.forecast_path), fm);
      const text = ['assetclass,financialyear,worktype,amount', ...rows.map((x) => [pick(x, fm.assetClass), pick(x, fm.financialYear), pick(x, fm.workType) || 'renewal', pick(x, fm.amount)].map(csvCell).join(','))].join('\n');
      result.forecast = rows.length ? await this.feed.loadForecast(council, user, { text, fileName: `API ${s.forecast_path}`, sourceSystem: 'Asset Vision API' }) : { rows: 0 };
    }
    if (s.push_path) result.push = await this.push(council, user, s);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.asset_vision_api SET last_pull_at=now(), last_result=$1 WHERE id=1`, [JSON.stringify(result)]));
    return result;
  }

  /** LGERP's register changes since the last push. */
  private async push(council: string, user: string | null, s: any) {
    const since = s.last_push_at || '1970-01-01';
    const assets = await this.tenant.query<any>(council,
      `SELECT a.asset_number AS "assetNumber", a.external_ref AS "assetVisionId", a.name, k.code AS "assetClass", a.status,
              (SELECT ca.condition FROM property.asset_condition_assessment ca WHERE ca.asset_id=a.id ORDER BY ca.assessment_date DESC, ca.created_at DESC LIMIT 1) AS condition,
              a.updated_at AS "changedAt"
         FROM property.asset a LEFT JOIN property.asset_class k ON k.id=a.class_id
        WHERE a.updated_at > $1 OR EXISTS (SELECT 1 FROM property.asset_condition_assessment ca WHERE ca.asset_id=a.id AND ca.created_at > $1)
        ORDER BY a.asset_number LIMIT 5000`, [since]);
    if (!assets.length) return { sent: 0 };
    const answer = await this.call(council, s, 'POST', s.push_path, { source: 'LGERP', changedSince: since, assets });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.asset_vision_api SET last_push_at=now() WHERE id=1`));
    return { sent: assets.length, answer: answer && typeof answer === 'object' ? { accepted: answer.accepted ?? null, rejected: answer.rejected ?? null } : null };
  }
}
