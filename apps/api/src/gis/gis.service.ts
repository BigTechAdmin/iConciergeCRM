import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl } from '../common/http-client';

export interface GisCandidate { label: string; lat?: number; lng?: number; score?: number; streetId?: string; attributes?: any; }

/**
 * GIS address connector. Councils integrate a GIS to source addresses; the
 * provider is configured per council (platform.council.settings.gis):
 *   - "arcgis"    → Esri ArcGIS REST geocoder (findAddressCandidates)
 *   - "intramaps" → IntraMaps / generic REST search (configurable URL)
 *   - "generic"   → any REST endpoint returning address candidates
 *   - "register"  → the internal Streets register (default; the register is
 *                   itself populated from the GIS via import/sync)
 * Any live call falls back to the register on error, so the UI keeps working.
 */
@Injectable()
export class GisService {
  constructor(private readonly tenant: TenantService) {}

  private async cfg(council: string): Promise<any> {
    const rows = await this.tenant.query(council, `SELECT settings->'gis' AS gis FROM platform.council LIMIT 1`);
    return rows[0]?.gis || { enabled: false, provider: 'register', url: '' };
  }

  async search(council: string, q: string): Promise<{ provider: string; candidates: GisCandidate[]; error?: string }> {
    q = (q || '').trim();
    if (!q) return { provider: 'register', candidates: [] };
    const g = await this.cfg(council);
    const provider = g?.enabled ? (g.provider || 'register') : 'register';
    if (provider !== 'register' && g?.url) {
      try {
        const candidates = provider === 'arcgis' ? await this.arcgis(g.url, q) : await this.generic(g.url, q);
        return { provider, candidates };
      } catch (e: any) {
        // fall back to the register so the address picker still works
        return { provider, error: String(e?.message || e), candidates: await this.register(council, q) };
      }
    }
    return { provider: 'register', candidates: await this.register(council, q) };
  }

  /** Esri ArcGIS REST geocoding service — findAddressCandidates. */
  private async arcgis(baseUrl: string, q: string): Promise<GisCandidate[]> {
    const url = `${baseUrl.replace(/\/+$/, '')}/findAddressCandidates?f=json&maxLocations=8&outFields=*&SingleLine=${encodeURIComponent(q)}`;
    const r = await this.fetchJson(url);
    return (r.candidates || []).map((c: any) => ({
      label: c.address, lat: c.location?.y, lng: c.location?.x, score: c.score, attributes: c.attributes || {},
    }));
  }

  /** Generic / IntraMaps REST — expects a URL with {q} (or ?q= is appended). */
  private async generic(url: string, q: string): Promise<GisCandidate[]> {
    const full = url.includes('{q}') ? url.replace('{q}', encodeURIComponent(q)) : `${url}${url.includes('?') ? '&' : '?'}q=${encodeURIComponent(q)}`;
    const r = await this.fetchJson(full);
    const arr: any[] = Array.isArray(r) ? r : (r.results || r.candidates || r.features || r.suggestions || []);
    return arr.map((x: any) => ({
      label: x.label || x.address || x.text || x.name || x.properties?.address || (typeof x === 'string' ? x : JSON.stringify(x).slice(0, 80)),
      lat: x.lat ?? x.y ?? x.location?.y ?? x.geometry?.coordinates?.[1],
      lng: x.lng ?? x.x ?? x.location?.x ?? x.geometry?.coordinates?.[0],
      attributes: x,
    }));
  }

  /** Internal Streets register (the register is fed from the GIS). */
  private async register(council: string, q: string): Promise<GisCandidate[]> {
    return this.tenant.query(council,
      `SELECT s.id AS "streetId", s.full_name AS label
         FROM property.street s
        WHERE s.is_active AND s.full_name ILIKE '%'||$1||'%'
        ORDER BY s.full_name LIMIT 8`, [q]);
  }

  /* Checked again here, and this is the check that counts: the value can reach
     the settings column by a route that never passed through the controller (a
     restore, a migration, a support script, a hand edit), and the guard that
     protects an outbound request belongs beside the outbound request. */
  private async fetchJson(url: string): Promise<any> {
    await assertConfiguredUrl(url, 'GIS address service');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`GIS responded ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  }
}
