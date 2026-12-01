import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ModulesService } from '../config/modules.service';
import { hasPermission } from '../auth/auth.decorators';
import { assertConfiguredUrl } from '../common/http-client';
import { secrets } from '../identity/secret-store';
import { GIS_LAYER_TOKEN } from './gis-secret';

/* =============================================================================
 * THE COUNCIL'S ARCGIS LAYERS, LIVE, AND SELECTION BY DRAWN AREA
 *
 * Requirements list v0.1, Release 1, M04: WP14.03 / WP14.06 (real-time ArcGIS
 * property and asset layers), WP14.10 / WP14.11 (select by drawn area, and
 * updates both ways). Migration 0344.
 *
 * LIVE. A layer's features are read from ArcGIS when the map asks for them,
 * for the area on screen, so the map is what the GIS holds now. The request is
 * made by the API, not the browser: the layer's token stays on the server, the
 * layer does not need to allow the browser's origin, and every URL is checked
 * by the same outbound guard as every other integration.
 *
 * JOINED. A layer names the attribute that holds an LGERP key. Each feature the
 * officer is allowed to see the record of is returned with that record's
 * reference, so clicking a parcel on the map opens the property.
 *
 * BOTH WAYS, ON PURPOSE. A pull moves locations from the GIS into LGERP (where
 * a property or an asset is). A push writes chosen LGERP fields into the GIS
 * layer's attributes. Each can be run as a dry run first, and each run is kept
 * with what it changed. Nothing about a person is ever pushed: the fields a
 * push may write are a fixed list of property and asset facts.
 * ========================================================================== */

type Kind = 'property' | 'asset' | 'other';
type LinkTo = 'property_number' | 'assessment_number' | 'lpi_lot_id' | 'asset_number';

/** What a push may write into the GIS, per kind. Never an owner, never a debt. */
const WRITABLE: Record<'property' | 'asset', Record<string, { label: string; sql: string }>> = {
  property: {
    property_number: { label: 'Property number', sql: `p.property_number` },
    formatted_address: { label: 'Street address', sql: `p.formatted_address` },
    status: { label: 'Status', sql: `p.status` },
    assessment_number: { label: 'Rate assessment number', sql: `(SELECT a.assessment_number FROM property.rate_assessment a WHERE a.property_id=p.id AND a.is_active ORDER BY a.created_at LIMIT 1)` },
    rating_category: { label: 'Rating category', sql: `(SELECT a.rating_category FROM property.rate_assessment a WHERE a.property_id=p.id AND a.is_active ORDER BY a.created_at LIMIT 1)` },
  },
  asset: {
    asset_number: { label: 'Asset number', sql: `x.asset_number` },
    name: { label: 'Name', sql: `x.name` },
    status: { label: 'Status', sql: `x.status` },
    condition: { label: 'Condition', sql: `x.condition` },
    criticality: { label: 'Criticality', sql: `x.criticality` },
    last_assessed_date: { label: 'Last assessed', sql: `x.last_assessed_date::text` },
  },
};

const MAX_FEATURES = 2000;
const SYNC_MAX = 20000;
const PAGE = 1000;
const EDIT_BATCH = 200;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export type LatLng = [number, number];

/** Ray casting, on [lat, lng] pairs. A point on the edge may fall either way,
    which for a drawn selection is the honest answer. */
export function pointInPolygon(pt: LatLng, poly: LatLng[]): boolean {
  let inside = false;
  const [y, x] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function cleanPolygon(raw: any): LatLng[] {
  if (!Array.isArray(raw)) throw new BadRequestException('Send the area as a list of [latitude, longitude] points.');
  const pts = raw.map((p: any) => [Number(p?.[0] ?? p?.lat), Number(p?.[1] ?? p?.lng)] as LatLng)
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180);
  if (pts.length < 3) throw new BadRequestException('An area needs at least three points.');
  if (pts.length > 500) throw new BadRequestException('An area can have at most 500 points.');
  return pts;
}

function bboxOf(poly: LatLng[]) {
  const lats = poly.map((p) => p[0]), lngs = poly.map((p) => p[1]);
  return { s: Math.min(...lats), n: Math.max(...lats), w: Math.min(...lngs), e: Math.max(...lngs) };
}

@Injectable()
export class GisLayersService {
  constructor(private readonly tenant: TenantService, private readonly modules: ModulesService) {}

  /* ---- Layers --------------------------------------------------------------- */
  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, key, name, url, kind, link_field AS "linkField", link_to AS "linkTo", show_on_map AS "showOnMap",
              pull_location AS "pullLocation", writeback, is_active AS "isActive",
              (token IS NOT NULL AND token <> '') AS "hasToken", last_sync_at AS "lastSyncAt", last_sync_note AS "lastSyncNote"
         FROM property.gis_layer ORDER BY name`);
    return { layers: rows, writable: Object.fromEntries(Object.entries(WRITABLE).map(([k, v]) => [k, Object.entries(v).map(([f, d]) => ({ field: f, label: d.label }))])) };
  }

  private async layer(council: string, key: string, withToken = false) {
    const [l] = await this.tenant.query<any>(council, `SELECT * FROM property.gis_layer WHERE key=$1`, [String(key || '')]);
    if (!l) throw new NotFoundException('That map layer is not set up.');
    if (withToken && l.token) {
      await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
      l.token = await secrets.readOrNull(this.tenant, council, GIS_LAYER_TOKEN(council, l.key), l.token);
    }
    return l;
  }

  /** Blank token means keep, as for every other stored credential; clearToken removes it. */
  async save(council: string, user: string | null, dto: any) {
    const key = String(dto.key || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(key)) throw new BadRequestException('A layer key is lower-case letters, numbers, dashes or underscores, up to 40.');
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Give the layer a name officers will recognise.');
    const url = String(dto.url || '').trim().replace(/\/+$/, '').replace(/\/query$/i, '');
    if (!/\/(FeatureServer|MapServer)\/\d+$/i.test(url)) {
      throw new BadRequestException('The layer address is an ArcGIS REST layer, ending in /FeatureServer/<number> or /MapServer/<number>.');
    }
    await assertConfiguredUrl(url, 'ArcGIS layer', { when: 'saving' });
    const kind: Kind = ['property', 'asset', 'other'].includes(dto.kind) ? dto.kind : 'other';
    const linkTo: LinkTo | null = dto.linkTo ? dto.linkTo : null;
    const linkField = linkTo ? String(dto.linkField || '').trim() : null;
    if (linkTo) {
      const okLink = (kind === 'property' && ['property_number', 'assessment_number', 'lpi_lot_id'].includes(linkTo)) || (kind === 'asset' && linkTo === 'asset_number');
      if (!okLink) throw new BadRequestException('A property layer joins on a property number, assessment number or LPI lot; an asset layer on the asset number.');
      if (!linkField || !FIELD.test(linkField)) throw new BadRequestException('Name the layer attribute that holds that key, as the GIS spells it.');
    }
    const wb: Record<string, string> = {};
    for (const [gisField, lg] of Object.entries(dto.writeback || {})) {
      if (!lg) continue;
      if (!FIELD.test(gisField)) throw new BadRequestException(`"${gisField}" is not an attribute name the GIS would accept.`);
      if (kind === 'other' || !(WRITABLE as any)[kind][String(lg)]) throw new BadRequestException(`"${lg}" is not something iConciergeCRM writes to a ${kind} layer.`);
      wb[gisField] = String(lg);
    }
    if (Object.keys(wb).length && !linkTo) throw new BadRequestException('A layer is written to only when it is joined to iConciergeCRM records.');
    const supplied = dto.token != null && String(dto.token).trim() !== '' ? String(dto.token).trim() : null;
    const sealed = supplied ? await secrets.seal(this.tenant, council, GIS_LAYER_TOKEN(council, key), supplied) : null;
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.gis_layer (key, name, url, kind, link_field, link_to, token, show_on_map, pull_location, writeback, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name, url=EXCLUDED.url, kind=EXCLUDED.kind, link_field=EXCLUDED.link_field,
           link_to=EXCLUDED.link_to, token=CASE WHEN $12::boolean THEN NULL ELSE COALESCE(EXCLUDED.token, property.gis_layer.token) END,
           show_on_map=EXCLUDED.show_on_map, pull_location=EXCLUDED.pull_location, writeback=EXCLUDED.writeback,
           is_active=EXCLUDED.is_active, updated_at=now()
         RETURNING id`,
        [key, name.slice(0, 120), url, kind, linkField, linkTo, sealed, dto.showOnMap !== false, dto.pullLocation === true && !!linkTo,
         JSON.stringify(wb), dto.isActive !== false, dto.clearToken === true]);
      return { id: r.rows[0].id, key };
    });
  }

  async remove(council: string, user: string | null, key: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.gis_layer WHERE key=$1`, [key]);
      if (!r.rowCount) throw new NotFoundException('That map layer is not set up.');
      return { removed: key };
    });
  }

  /* ---- Talking to ArcGIS ---------------------------------------------------- */
  private async call(l: any, path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'GET'): Promise<any> {
    const base = `${String(l.url).replace(/\/+$/, '')}/${path}`;
    await assertConfiguredUrl(base, 'ArcGIS layer');
    const p = new URLSearchParams({ f: params.f || 'json', ...params });
    if (l.token) p.set('token', l.token);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = method === 'GET'
        ? await fetch(`${base}?${p.toString()}`, { signal: controller.signal, headers: { Accept: 'application/json' } })
        : await fetch(base, { method: 'POST', signal: controller.signal, body: p, headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!res.ok) throw new BadRequestException(`The GIS answered ${res.status} for ${l.name}.`);
      const j = await res.json();
      /* ArcGIS reports most failures as a 200 carrying an error object. */
      if (j && j.error) throw new BadRequestException(`The GIS refused the request for ${l.name}: ${j.error.message || j.error.code || 'no reason given'}.`);
      return j;
    } catch (e: any) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException(`The GIS could not be reached for ${l.name}: ${e?.name === 'AbortError' ? 'it did not answer within 15 seconds' : (e?.message || e)}.`);
    } finally { clearTimeout(timer); }
  }

  /** Features as GeoJSON, in WGS84, from the layer's own query operation. */
  private async query(l: any, opts: { bbox?: { w: number; s: number; e: number; n: number }; polygon?: LatLng[]; offset?: number; count?: number; fields?: string }) {
    const params: Record<string, string> = {
      f: 'geojson', where: '1=1', outFields: opts.fields || '*', returnGeometry: 'true', outSR: '4326',
      resultRecordCount: String(opts.count || MAX_FEATURES), resultOffset: String(opts.offset || 0),
    };
    if (opts.bbox) {
      Object.assign(params, { geometry: `${opts.bbox.w},${opts.bbox.s},${opts.bbox.e},${opts.bbox.n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' });
    } else if (opts.polygon) {
      const ring = opts.polygon.map(([la, ln]) => [ln, la]);
      ring.push(ring[0]);
      Object.assign(params, { geometry: JSON.stringify({ rings: [ring], spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryPolygon', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' });
    }
    const g = await this.call(l, 'query', params, 'POST');
    return { features: Array.isArray(g?.features) ? g.features : [], exceeded: !!(g?.exceededTransferLimit || g?.properties?.exceededTransferLimit) };
  }

  private linkSql(linkTo: LinkTo): { sql: string; kind: 'property' | 'asset' } {
    switch (linkTo) {
      case 'property_number': return { kind: 'property', sql: `SELECT p.property_number AS k, p.id, p.property_number AS ref, p.formatted_address AS label FROM property.property p WHERE p.property_number = ANY($1)` };
      case 'assessment_number': return { kind: 'property', sql: `SELECT a.assessment_number AS k, p.id, p.property_number AS ref, p.formatted_address AS label FROM property.rate_assessment a JOIN property.property p ON p.id=a.property_id WHERE a.is_active AND a.assessment_number = ANY($1)` };
      case 'lpi_lot_id': return { kind: 'property', sql: `SELECT pa.lpi_lot_id AS k, p.id, p.property_number AS ref, p.formatted_address AS label FROM property.parcel pa JOIN property.property_parcel pp ON pp.parcel_id=pa.id JOIN property.property p ON p.id=pp.property_id WHERE pa.superseded_by_transaction_id IS NULL AND pa.lpi_lot_id = ANY($1)` };
      case 'asset_number': return { kind: 'asset', sql: `SELECT x.asset_number AS k, x.id, x.asset_number AS ref, x.name AS label FROM property.asset x WHERE x.asset_number = ANY($1)` };
    }
  }

  private async canSee(council: string, perms: string[], kind: 'property' | 'asset') {
    const mod = kind === 'property' ? 'property' : 'assets';
    return hasPermission(perms, `${mod}.view`) && (await this.modules.staffOn(council, mod));
  }

  /** Attach the LGERP record to each feature the officer may see the record of. */
  private async join(council: string, perms: string[], l: any, features: any[]) {
    if (!l.link_to || !features.length) return 0;
    const { sql, kind } = this.linkSql(l.link_to);
    if (!(await this.canSee(council, perms, kind))) return 0;
    const keys = [...new Set(features.map((f) => f?.properties?.[l.link_field]).filter((v) => v != null && v !== '').map(String))];
    if (!keys.length) return 0;
    const rows = await this.tenant.query<any>(council, sql, [keys]);
    const by = new Map(rows.map((r: any) => [String(r.k), r]));
    let n = 0;
    for (const f of features) {
      const r = by.get(String(f?.properties?.[l.link_field] ?? ''));
      if (r) { f.properties._lgerp = { kind, id: r.id, ref: r.ref, label: r.label }; n++; }
    }
    return n;
  }

  /** WP14.03: what a layer holds in the area on screen, now. */
  async features(council: string, perms: string[], key: string, bbox: string) {
    const l = await this.layer(council, key, true);
    if (!l.is_active) throw new BadRequestException(`${l.name} is switched off.`);
    if (l.kind !== 'other' && !(await this.canSee(council, perms, l.kind))) {
      throw new ForbiddenException(`Your role does not open ${l.kind === 'asset' ? 'Assets' : 'Property'}, so its map layer is not shown.`);
    }
    const parts = String(bbox || '').split(',').map(Number);
    if (parts.length !== 4 || parts.some((x) => !Number.isFinite(x))) throw new BadRequestException('Send the area on screen as west,south,east,north in degrees.');
    const [w, s, e, n] = parts;
    if (e - w > 2 || n - s > 2) throw new BadRequestException('Zoom in to draw this layer: the area on screen is too large to fetch feature by feature.');
    const q = await this.query(l, { bbox: { w, s, e, n } });
    const joined = await this.join(council, perms, l, q.features);
    return { type: 'FeatureCollection', layer: { key: l.key, name: l.name, kind: l.kind }, features: q.features, joined, truncated: q.exceeded };
  }

  /* ---- WP14.10 Selecting by drawn area ------------------------------------- */
  async select(council: string, perms: string[], dto: any) {
    const poly = cleanPolygon(dto?.polygon);
    const b = bboxOf(poly);
    const want = new Set<string>(Array.isArray(dto?.kinds) && dto.kinds.length ? dto.kinds : ['properties', 'assets', 'applications', 'requests']);
    const out: Record<string, any> = {};
    const withheld: string[] = [];
    const inside = (rows: any[]) => rows.filter((r) => pointInPolygon([Number(r.lat), Number(r.lng)], poly));
    const LIMIT = 5000;

    if (want.has('properties') || want.has('applications')) {
      if (await this.canSee(council, perms, 'property')) {
        const props = inside(await this.tenant.query<any>(council,
          `SELECT p.id, p.property_number AS ref, p.formatted_address AS label,
                  (p.geometry->'coordinates'->>1)::float8 AS lat, (p.geometry->'coordinates'->>0)::float8 AS lng
             FROM property.property p
            WHERE p.geometry->>'type'='Point'
              AND (p.geometry->'coordinates'->>1)::float8 BETWEEN $1 AND $2
              AND (p.geometry->'coordinates'->>0)::float8 BETWEEN $3 AND $4
            LIMIT ${LIMIT * 4}`, [b.s, b.n, b.w, b.e])).slice(0, LIMIT);
        if (want.has('properties')) out.properties = props;
        if (want.has('applications')) {
          if (hasPermission(perms, 'planning.view') && (await this.modules.staffOn(council, 'planning'))) {
            const ids = props.map((p) => p.id);
            out.applications = ids.length ? await this.tenant.query<any>(council,
              `SELECT DISTINCT ON (a.id) a.id, a.application_number AS ref, COALESCE(t.name, a.category) AS type, a.description AS label,
                      a.determination, a.lodged_date AS "lodgedDate", p.formatted_address AS address
                 FROM property.da_application a
                 LEFT JOIN property.da_application_type t ON t.id=a.type_id
                 JOIN property.property p ON p.id = a.property_id OR p.id IN (SELECT ap.property_id FROM property.da_application_property ap WHERE ap.application_id=a.id)
                WHERE p.id = ANY($1::uuid[]) ORDER BY a.id, a.lodged_date DESC LIMIT ${LIMIT}`, [ids]) : [];
          } else withheld.push('Development and building applications');
        }
      } else { withheld.push('Properties'); if (want.has('applications')) withheld.push('Development and building applications'); }
    }
    if (want.has('assets')) {
      if (await this.canSee(council, perms, 'asset')) {
        out.assets = inside(await this.tenant.query<any>(council,
          `SELECT x.id, x.asset_number AS ref, x.name AS label, x.status, x.condition, x.latitude::float8 AS lat, x.longitude::float8 AS lng
             FROM property.asset x
            WHERE x.latitude BETWEEN $1 AND $2 AND x.longitude BETWEEN $3 AND $4 AND x.disposed_date IS NULL
            LIMIT ${LIMIT * 4}`, [b.s, b.n, b.w, b.e])).slice(0, LIMIT);
      } else withheld.push('Assets');
    }
    if (want.has('requests')) {
      if (hasPermission(perms, 'requests.view') && (await this.modules.staffOn(council, 'requests'))) {
        /* The request, never the person who reported it: a map selection is a
           place, and the people in it are not what was asked for. */
        out.requests = inside(await this.tenant.query<any>(council,
          `SELECT r.id, r.reference_number AS ref, t.name AS type, st.name AS status, r.received_date AS "receivedDate",
                  r.latitude::float8 AS lat, r.longitude::float8 AS lng
             FROM property.service_request r
             LEFT JOIN property.sr_request_type t ON t.id=r.type_id
             LEFT JOIN property.sr_status st ON st.id=r.status_id
            WHERE r.latitude BETWEEN $1 AND $2 AND r.longitude BETWEEN $3 AND $4
            ORDER BY r.received_date DESC LIMIT ${LIMIT * 4}`, [b.s, b.n, b.w, b.e])).slice(0, LIMIT);
      } else withheld.push('Service requests');
    }

    /* And the council's own layers, asked live with the same area. */
    const layerKeys: string[] = Array.isArray(dto?.layers) ? dto.layers.map(String).slice(0, 10) : [];
    const layers: any[] = [];
    for (const k of layerKeys) {
      const l = await this.layer(council, k, true);
      if (!l.is_active || (l.kind !== 'other' && !(await this.canSee(council, perms, l.kind)))) { withheld.push(l.name); continue; }
      try {
        const q = await this.query(l, { polygon: poly });
        await this.join(council, perms, l, q.features);
        layers.push({ key: l.key, name: l.name, count: q.features.length, truncated: q.exceeded,
          records: q.features.filter((f: any) => f.properties?._lgerp).map((f: any) => f.properties._lgerp) });
      } catch (e: any) {
        layers.push({ key: l.key, name: l.name, error: e?.message || String(e) });
      }
    }
    return { area: { points: poly.length, bbox: b }, ...out, layers, withheld };
  }

  /* ---- WP14.11 Both ways ----------------------------------------------------- */
  /** Every feature of a registered layer, read with its stored token. Used by
      service request routing (build 32) so ArcGIS is reached in one place. */
  async allFeaturesOf(council: string, key: string) {
    const l = await this.layer(council, key, true);
    if (!l.is_active) throw new BadRequestException('That map layer is switched off.');
    return { name: l.name as string, features: await this.allFeatures(l) };
  }

  private async allFeatures(l: any) {
    const all: any[] = [];
    for (let offset = 0; offset < SYNC_MAX; offset += PAGE) {
      const q = await this.query(l, { offset, count: PAGE });
      all.push(...q.features);
      if (q.features.length < PAGE && !q.exceeded) break;
    }
    return all;
  }

  /** The object id ArcGIS needs to update a feature: the GeoJSON id, or the attribute. */
  private oid(f: any): number | null {
    const v = f?.id ?? f?.properties?.OBJECTID ?? f?.properties?.objectid ?? f?.properties?.FID;
    return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  }

  private centroid(geom: any): LatLng | null {
    if (!geom) return null;
    if (geom.type === 'Point') return [Number(geom.coordinates[1]), Number(geom.coordinates[0])];
    const ring = geom.type === 'Polygon' ? geom.coordinates?.[0] : geom.type === 'MultiPolygon' ? geom.coordinates?.[0]?.[0] : null;
    if (!Array.isArray(ring) || !ring.length) return null;
    const pts = ring.slice(0, ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? -1 : undefined);
    const la = pts.reduce((s: number, p: any) => s + Number(p[1]), 0) / pts.length;
    const ln = pts.reduce((s: number, p: any) => s + Number(p[0]), 0) / pts.length;
    return Number.isFinite(la) && Number.isFinite(ln) ? [la, ln] : null;
  }

  async sync(council: string, user: string | null, perms: string[], key: string, dto: any) {
    const direction = dto?.direction === 'push' ? 'push' : dto?.direction === 'pull' ? 'pull' : null;
    if (!direction) throw new BadRequestException('A sync is a pull (GIS into iConciergeCRM) or a push (iConciergeCRM into the GIS).');
    const dry = dto?.dryRun !== false;
    const l = await this.layer(council, key, true);
    if (!l.link_to) throw new BadRequestException(`${l.name} is not joined to iConciergeCRM records, so there is nothing to match.`);
    const kind = l.kind as 'property' | 'asset';
    const mod = kind === 'property' ? 'property' : 'assets';
    if (!hasPermission(perms, `${mod}.edit`)) throw new ForbiddenException(`Syncing a ${kind} layer needs ${mod}.edit.`);
    if (direction === 'pull' && !l.pull_location) throw new BadRequestException(`${l.name} is not set to give iConciergeCRM its locations.`);
    const wb: Record<string, string> = l.writeback || {};
    if (direction === 'push' && !Object.keys(wb).length) throw new BadRequestException(`${l.name} has no iConciergeCRM fields chosen to write into the GIS.`);

    const features = await this.allFeatures(l);
    await this.join(council, ['*'], l, features);
    const matched = features.filter((f) => f.properties?._lgerp);
    const detail: any[] = []; let changed = 0, failed = 0;

    if (direction === 'pull') {
      for (const f of matched) {
        const c = this.centroid(f.geometry); if (!c) continue;
        const rec = f.properties._lgerp;
        const [cur] = kind === 'property'
          ? await this.tenant.query<any>(council, `SELECT (geometry->'coordinates'->>1)::float8 AS lat, (geometry->'coordinates'->>0)::float8 AS lng FROM property.property WHERE id=$1`, [rec.id])
          : await this.tenant.query<any>(council, `SELECT latitude::float8 AS lat, longitude::float8 AS lng FROM property.asset WHERE id=$1`, [rec.id]);
        /* About a metre: closer than that is the same place written twice. */
        if (cur && cur.lat != null && Math.abs(cur.lat - c[0]) < 0.00001 && Math.abs(cur.lng - c[1]) < 0.00001) continue;
        changed++;
        if (detail.length < 500) detail.push({ ref: rec.ref, from: cur?.lat != null ? [cur.lat, cur.lng] : null, to: c });
        if (!dry) {
          await this.tenant.withUser(council, user, (cx) => kind === 'property'
            ? cx.query(`UPDATE property.property SET geometry=jsonb_build_object('type','Point','coordinates',jsonb_build_array($2::float8,$3::float8)), updated_at=now(), updated_by=$4 WHERE id=$1`, [rec.id, c[1], c[0], user])
            : cx.query(`UPDATE property.asset SET latitude=$2, longitude=$3, updated_at=now() WHERE id=$1`, [rec.id, c[0], c[1]]));
        }
      }
    } else {
      const fields = Object.entries(wb);
      const ids = [...new Set(matched.map((f) => f.properties._lgerp.id))];
      const sel = fields.map(([, lg]) => `${(WRITABLE as any)[kind][lg].sql} AS "${lg}"`).join(', ');
      const vals = ids.length ? await this.tenant.query<any>(council,
        kind === 'property'
          ? `SELECT p.id, ${sel} FROM property.property p WHERE p.id = ANY($1::uuid[])`
          : `SELECT x.id, ${sel} FROM property.asset x WHERE x.id = ANY($1::uuid[])`, [ids]) : [];
      const byId = new Map(vals.map((v: any) => [v.id, v]));
      const updates: any[] = [];
      for (const f of matched) {
        const v = byId.get(f.properties._lgerp.id); const oid = this.oid(f);
        if (!v || oid == null) continue;
        const attrs: Record<string, any> = {};
        for (const [gisField, lg] of fields) {
          const want = v[lg] == null ? null : String(v[lg]);
          const have = f.properties[gisField] == null ? null : String(f.properties[gisField]);
          if (want !== have) attrs[gisField] = want;
        }
        if (Object.keys(attrs).length) {
          updates.push({ attributes: { OBJECTID: oid, ...attrs } });
          if (detail.length < 500) detail.push({ ref: f.properties._lgerp.ref, objectId: oid, set: attrs });
        }
      }
      changed = updates.length;
      if (!dry) {
        for (let i = 0; i < updates.length; i += EDIT_BATCH) {
          const batch = updates.slice(i, i + EDIT_BATCH);
          try {
            const r = await this.call(l, 'applyEdits', { f: 'json', updates: JSON.stringify(batch), rollbackOnFailure: 'false' }, 'POST');
            const res: any[] = r?.updateResults || [];
            failed += res.filter((x) => x && x.success === false).length + Math.max(0, batch.length - res.length);
          } catch (e: any) {
            failed += batch.length;
            if (detail.length < 500) detail.push({ error: e?.message || String(e) });
          }
        }
      }
    }

    const note = `${dry ? 'Dry run' : direction === 'pull' ? 'Pulled' : 'Pushed'}: ${features.length} features, ${matched.length} matched, ${changed} ${dry ? 'would change' : 'changed'}${failed ? `, ${failed} refused by the GIS` : ''}.`;
    await this.tenant.withUser(council, user, async (cx) => {
      await cx.query(
        `INSERT INTO property.gis_sync_run (layer_id, direction, dry_run, features, matched, changed, failed, detail, run_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
        [l.id, direction, dry, features.length, matched.length, dry ? 0 : changed - failed, failed, JSON.stringify(detail), user]);
      if (!dry) await cx.query(`UPDATE property.gis_layer SET last_sync_at=now(), last_sync_note=$2 WHERE id=$1`, [l.id, note]);
    });
    return { direction, dryRun: dry, features: features.length, matched: matched.length, changed, failed, detail, note };
  }

  async runs(council: string, key: string) {
    const l = await this.layer(council, key);
    return this.tenant.query(council,
      `SELECT r.id, r.direction, r.dry_run AS "dryRun", r.features, r.matched, r.changed, r.failed, r.run_at AS "runAt", u.display_name AS "runBy"
         FROM property.gis_sync_run r LEFT JOIN platform.app_user u ON u.id=r.run_by
        WHERE r.layer_id=$1 ORDER BY r.run_at DESC LIMIT 50`, [l.id]);
  }
}
