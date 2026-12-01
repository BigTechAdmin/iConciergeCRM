import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE MAP THE COUNCIL CHOSE, ON EVERY MAP (build 53, Changes v16)
 *
 * Build 51 let a council choose Google Maps or OpenStreetMap, but only the
 * property and asset maps followed it: every other map in the staff app (Service
 * Requests, GIS layers, venues, waste, works, assets) and the resident app's pin
 * drew OpenStreetMap tiles regardless. Those maps draw tiles, so with Google
 * chosen they now take Google's own map tiles (the Map Tiles API), through the
 * council's server: the Google key never leaves the server, a resident's
 * browser never sees it, and one session is shared by everyone.
 *
 * With OpenStreetMap chosen, or no key, nothing here is used and the maps draw
 * the tiles they always did. If Google refuses (the Map Tiles API is not
 * switched on for the key, or the server cannot reach Google), info says so and
 * the maps fall back to OpenStreetMap, rather than drawing grey squares.
 * ========================================================================== */
type Session = { token: string; expires: number; key: string; failed?: string; failedAt?: number };
const sessions = new Map<string, Session>();

@Controller('api/maps/tiles')
export class MapTilesController {
  constructor(private readonly tenant: TenantService) {}

  private async maps(council: string): Promise<any> {
    const rows = await this.tenant.query<any>(council, `SELECT settings->'maps' AS maps FROM platform.council LIMIT 1`);
    return rows[0]?.maps || {};
  }
  /** A key restricted to the council's web addresses checks the Referer, so the
   *  address of the page asking is passed on to Google with each request. */
  private ref(req: any): Record<string, string> {
    const r = String(req?.headers?.referer || req?.headers?.origin || process.env.PUBLIC_WEB_URL || '').trim();
    return /^https?:\/\//.test(r) ? { Referer: r.replace(/[?#].*$/, '') } : {};
  }
  private async session(council: string, key: string, force = false, ref: Record<string, string> = {}): Promise<Session> {
    const have = sessions.get(council);
    if (!force && have && have.key === key && !have.failed && have.expires > Date.now() + 60_000) return have;
    if (!force && have && have.key === key && have.failed && Date.now() - (have.failedAt || 0) < 5 * 60_000) return have;
    let s: Session;
    try {
      const r = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...ref },
        body: JSON.stringify({ mapType: 'roadmap', language: 'en-AU', region: 'AU' }), signal: AbortSignal.timeout(8000),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || !j.session) {
        const why = String(j?.error?.message || `Google answered ${r.status}`);
        s = { token: '', expires: 0, key, failed: /not been used|disabled|not enabled|PERMISSION_DENIED/i.test(why) ? `Google refused the map tiles: the Map Tiles API is not switched on for this key (${why.slice(0, 160)}). Switch on "Map Tiles API" for the key in the Google Cloud console.` : `Google refused the map tiles: ${why.slice(0, 200)}`, failedAt: Date.now() };
      } else s = { token: j.session, expires: Number(j.expiry) * 1000 || Date.now() + 12 * 3600_000, key };
    } catch (e: any) {
      s = { token: '', expires: 0, key, failed: `The council's server could not reach Google for map tiles (${String(e?.message || e).slice(0, 120)}). The maps use OpenStreetMap until it can.`, failedAt: Date.now() };
    }
    sessions.set(council, s);
    return s;
  }

  /** Which tiles the maps draw. Public: the resident app's map asks before drawing. */
  @Public() @Get('info')
  async info(@Council() council: string, @Req() req: any) {
    const m = await this.maps(council);
    const key = String(m.googleApiKey || '').trim();
    if (m.provider !== 'google' || !key) return { provider: 'osm', reason: m.provider === 'google' ? 'Google Maps is chosen but no key is saved, so the maps use OpenStreetMap.' : null };
    const s = await this.session(council, key, false, this.ref(req));
    if (s.failed) return { provider: 'osm', reason: s.failed };
    return { provider: 'google', attribution: 'Map data © Google', tileUrl: `/api/maps/tiles/{z}/{x}/{y}?c=${encodeURIComponent(council)}` };
  }

  /** Try Google now (GIS Integration, Test key), with a fresh session. */
  @RequirePermission('admin.config') @Get('test')
  async test(@Council() council: string, @Req() req: any) {
    const m = await this.maps(council);
    const key = String(m.googleApiKey || '').trim();
    if (!key) return { ok: false, message: 'No Google key is saved yet.' };
    const s = await this.session(council, key, true, this.ref(req));
    return s.failed ? { ok: false, message: s.failed } : { ok: true, message: 'Google map tiles work: every map in the system now draws Google Maps.' };
  }

  @Public() @RateLimit({ limit: 1500, windowMs: 60_000 }) @Get(':z/:x/:y')
  async tile(@Council() council: string, @Param('z') z: string, @Param('x') x: string, @Param('y') y: string, @Req() req: any, @Res() res: any) {
    const n = (v: string) => /^\d{1,7}$/.test(String(v).replace(/\.png$/, '')) ? String(v).replace(/\.png$/, '') : null;
    const Z = n(z), X = n(x), Y = n(y);
    if (Z == null || X == null || Y == null || Number(Z) > 22) { res.status(400).end(); return; }
    const m = await this.maps(council);
    const key = String(m.googleApiKey || '').trim();
    if (m.provider !== 'google' || !key) { res.status(404).end(); return; }
    const ref = this.ref(req);
    let s = await this.session(council, key, false, ref);
    if (s.failed) { res.status(503).end(); return; }
    const get = (t: string) => fetch(`https://tile.googleapis.com/v1/2dtiles/${Z}/${X}/${Y}?session=${encodeURIComponent(t)}&key=${encodeURIComponent(key)}`, { headers: ref, signal: AbortSignal.timeout(10_000) });
    try {
      let r = await get(s.token);
      if (r.status === 401 || r.status === 403) { s = await this.session(council, key, true, ref); if (s.failed) { res.status(503).end(); return; } r = await get(s.token); }
      if (!r.ok) { res.status(r.status === 404 ? 404 : 502).end(); return; }
      res.setHeader('Content-Type', r.headers.get('content-type') || 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch { res.status(504).end(); }
  }
}
