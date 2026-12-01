import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { secrets, SECRET } from '../identity/secret-store';
import { fetchWithTimeout } from '../common/http-client';

/**
 * ABN LOOKUP, THE AUSTRALIAN BUSINESS REGISTER'S WEB SERVICE (9 November).
 *
 * The staff testing notes asked for an ABN to be checked when it is entered on
 * a customer, and for the business and entity names to fill themselves in from
 * it, or the ABN from a company name. The register publishes a free JSON
 * service for exactly this (abr.business.gov.au/Tools/WebServices); a council
 * registers once and is given a GUID that goes with every call.
 *
 * What this does and does not do:
 *  - The check digit is worked out HERE, always, with no call at all, so a
 *    mistyped ABN is caught even where the service is not set up or the server
 *    is offline. It is a warning on the form, never a refusal on save: the
 *    migration rules keep a council's historical ABNs as they are.
 *  - The register is only asked when the council has switched the lookup on
 *    with its GUID. Nothing leaves the server otherwise.
 *  - The GUID is sealed like every other credential and never returned.
 *  - The address of the service is fixed (with an environment override for the
 *    test harness). A staff-editable URL would be a way to make this server
 *    fetch an address on the council's own network.
 *  - Answers are cached for a day: the register's details change rarely and a
 *    form that asks on every keystroke would otherwise be throttled.
 */
@Injectable()
export class AbrService {
  private readonly log = new Logger('AbrService');
  private readonly cache = new Map<string, { at: number; value: any }>();
  private static readonly TTL_MS = 24 * 60 * 60 * 1000;

  constructor(private readonly tenant: TenantService) {}

  /** Eleven digits whose weighted sum is divisible by 89, as the ATO defines it. */
  static validAbn(raw: string): boolean {
    const d = String(raw || '').replace(/\D/g, '');
    if (d.length !== 11) return false;
    const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const digits = d.split('').map(Number);
    digits[0] -= 1;
    return digits.reduce((s, n, i) => s + n * w[i], 0) % 89 === 0;
  }

  /** 51 824 753 556: the way the register and every invoice print it. */
  static formatAbn(raw: string): string {
    const d = String(raw || '').replace(/\D/g, '');
    return d.length === 11 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : String(raw || '').trim();
  }

  private async row(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT is_active AS "isActive", guid, api_base AS "apiBase", updated_at AS "updatedAt" FROM property.abr_config WHERE id=1`).catch(() => []))[0] || null;
  }

  /** The settings as the screen may see them: never the GUID, only whether one is saved. */
  async settings(council: string) {
    const r = await this.row(council);
    const guid = r?.guid ? await secrets.readOrNull(this.tenant, council, SECRET.abrGuid(council), r.guid) : null;
    return { isActive: !!r?.isActive, hasGuid: !!guid, guidUnreadable: !!r?.guid && !guid, updatedAt: r?.updatedAt || null };
  }

  async updateSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = ['updated_at=now()', 'updated_by=$2'];
    const args: any[] = [1, user];
    if (dto?.guid !== undefined && String(dto.guid).trim() !== '') {
      const g = String(dto.guid).trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(g)) {
        throw new BadRequestException('The GUID the register sent looks like 00000000-0000-0000-0000-000000000000. Check it was copied whole.');
      }
      args.push(await secrets.seal(this.tenant, council, SECRET.abrGuid(council), g));
      sets.push(`guid=$${args.length}`);
    }
    if (dto?.clearGuid === true) sets.push('guid=NULL', 'is_active=false');
    if (dto?.isActive !== undefined && dto?.clearGuid !== true) { args.push(!!dto.isActive); sets.push(`is_active=$${args.length}`); }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.abr_config SET ${sets.join(', ')} WHERE id=$1`, args));
    const s = await this.settings(council);
    if (s.isActive && !s.hasGuid) {
      await this.tenant.query(council, `UPDATE property.abr_config SET is_active=false WHERE id=1`);
      throw new BadRequestException('Enter the GUID the Australian Business Register sent you before switching the lookup on.');
    }
    return s;
  }

  /** The GUID and the service address, or null when the lookup is not switched on. */
  private async live(council: string): Promise<{ guid: string; base: string } | null> {
    const r = await this.row(council);
    if (!r?.isActive || !r.guid) return null;
    const guid = await secrets.readOrNull(this.tenant, council, SECRET.abrGuid(council), r.guid);
    if (!guid) return null;
    const base = (process.env.LGERP_ABR_BASE || r.apiBase || 'https://abr.business.gov.au/json').replace(/\/+$/, '');
    return { guid, base };
  }

  /** The register answers JSONP; the callback wrapper is taken off here. */
  private async call(url: string): Promise<any> {
    let res: Response;
    try { res = await fetchWithTimeout(url, { timeoutMs: 8_000 }); }
    catch (e: any) {
      throw new BadRequestException(e?.name === 'AbortError'
        ? 'The Australian Business Register did not answer in time. Type the details in, or try again.'
        : 'The Australian Business Register could not be reached from this server. Type the details in, or try again later.');
    }
    const text = await res.text();
    if (!res.ok) throw new BadRequestException(`The Australian Business Register refused the lookup (HTTP ${res.status}).`);
    const body = text.trim().replace(/^[^(]*\(/, '').replace(/\);?\s*$/, '');
    try { return JSON.parse(body); } catch { throw new BadRequestException('The Australian Business Register sent back an answer this server could not read.'); }
  }

  private cached<T>(key: string): T | undefined {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < AbrService.TTL_MS) return hit.value as T;
    if (hit) this.cache.delete(key);
    return undefined;
  }

  private remember(key: string, value: any) {
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(key, { at: Date.now(), value });
  }

  /**
   * Look an ABN up. Always says whether the number is valid; says what the
   * register holds only when the lookup is switched on.
   */
  async byAbn(council: string, raw: string) {
    const abn = String(raw || '').replace(/\D/g, '');
    const valid = AbrService.validAbn(abn);
    const base = { abn: AbrService.formatAbn(abn), valid };
    if (!valid) return { ...base, found: false, configured: !!(await this.live(council)), message: 'This is not a valid ABN. Check the eleven digits.' };
    const cfg = await this.live(council);
    if (!cfg) return { ...base, found: false, configured: false, message: null };
    const key = `${council.toUpperCase()}|abn|${abn}`;
    const hit = this.cached<any>(key);
    if (hit) return hit;
    const j = await this.call(`${cfg.base}/AbnDetails.aspx?abn=${encodeURIComponent(abn)}&callback=c&guid=${encodeURIComponent(cfg.guid)}`);
    if (j?.Message) {
      // The register says "Search text is not a valid ABN or ACN" and the like
      // in Message when it has nothing, including for an unknown GUID.
      const out = { ...base, found: false, configured: true, message: String(j.Message) };
      return out;
    }
    const businessNames: string[] = Array.isArray(j?.BusinessName) ? j.BusinessName.filter(Boolean).map(String) : [];
    const out = {
      ...base, found: !!j?.Abn, configured: true,
      entityName: j?.EntityName ? String(j.EntityName) : null,
      businessNames,
      businessName: businessNames[0] || null,
      status: j?.AbnStatus ? String(j.AbnStatus) : null,
      gst: !!j?.Gst,
      gstFrom: j?.Gst ? String(j.Gst) : null,
      state: j?.AddressState ? String(j.AddressState) : null,
      postcode: j?.AddressPostcode ? String(j.AddressPostcode) : null,
      message: j?.AbnStatus && String(j.AbnStatus).toLowerCase() !== 'active' ? `This ABN is ${String(j.AbnStatus).toLowerCase()} on the register.` : null,
    };
    this.remember(key, out);
    return out;
  }

  /** Find ABNs by name. Empty when the lookup is not switched on. */
  async byName(council: string, raw: string) {
    const name = String(raw || '').trim().slice(0, 120);
    if (name.length < 3) return { configured: !!(await this.live(council)), results: [] };
    const cfg = await this.live(council);
    if (!cfg) return { configured: false, results: [] };
    const key = `${council.toUpperCase()}|name|${name.toLowerCase()}`;
    const hit = this.cached<any>(key);
    if (hit) return hit;
    const j = await this.call(`${cfg.base}/MatchingNames.aspx?name=${encodeURIComponent(name)}&maxResults=10&callback=c&guid=${encodeURIComponent(cfg.guid)}`);
    const results = (Array.isArray(j?.Names) ? j.Names : []).slice(0, 10).map((n: any) => ({
      abn: AbrService.formatAbn(String(n?.Abn || '')),
      name: n?.Name ? String(n.Name) : '',
      nameType: n?.NameType ? String(n.NameType) : null,
      state: n?.State ? String(n.State) : null,
      postcode: n?.Postcode ? String(n.Postcode) : null,
      current: n?.IsCurrent !== false,
    })).filter((n: any) => n.abn && n.name);
    const out = { configured: true, results };
    this.remember(key, out);
    return out;
  }
}
