/* =============================================================================
 * gislayertest.js: the council's ArcGIS layers, live, selection by drawn area,
 * and updates both ways (migration 0344; M04 WP14.03, WP14.06, WP14.10, WP14.11).
 *
 * A local server speaks the parts of the ArcGIS REST feature layer API LGERP
 * uses (query as GeoJSON with an envelope or a polygon, paging, applyEdits),
 * so the suite drives the real code path against something that answers the
 * way ArcGIS does, errors included.
 *
 * Routes this suite names:
 *   GET    /api/gis/layers
 *   POST   /api/gis/layers
 *   POST   /api/gis/layers/select
 *   GET    /api/gis/layers/:key/features
 *   POST   /api/gis/layers/:key/sync
 *   GET    /api/gis/layers/:key/runs
 *   DELETE /api/gis/layers/:key
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const TEST_DB = 'lgerp_gislayertest';
const PORT = 4254;
const GIS_PORT = 4255;
const BASE = `http://127.0.0.1:${PORT}`;
const GIS = `http://127.0.0.1:${GIS_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-gislayer-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

/* ---- An ArcGIS feature layer, held in memory ------------------------------ */
const gis = { features: [], seen: [], token: 'gis-secret-token-77', edits: [], refuseOid: null };
function inEnvelope(f, w, s, e, n) { const [x, y] = f.geometry.coordinates; return x >= w && x <= e && y >= s && y <= n; }
function inRing(f, ring) {
  const [x, y] = f.geometry.coordinates; let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function startGis() {
  return http.createServer((rq, res) => {
    let raw = ''; rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, GIS);
      const p = new URLSearchParams(rq.method === 'POST' ? raw : u.search);
      gis.seen.push({ method: rq.method, path: u.pathname, params: Object.fromEntries(p) });
      const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (p.get('token') !== gis.token) return json({ error: { code: 498, message: 'Invalid token.' } });
      if (u.pathname === '/arcgis/rest/services/Parcels/FeatureServer/0/query') {
        let list = gis.features;
        const g = p.get('geometry'); const gt = p.get('geometryType');
        if (g && gt === 'esriGeometryEnvelope') { const [w, s, e, n] = g.split(',').map(Number); list = list.filter((f) => inEnvelope(f, w, s, e, n)); }
        if (g && gt === 'esriGeometryPolygon') { const ring = JSON.parse(g).rings[0]; list = list.filter((f) => inRing(f, ring)); }
        const off = Number(p.get('resultOffset') || 0), cnt = Number(p.get('resultRecordCount') || 1000);
        const page = list.slice(off, off + cnt);
        return json({ type: 'FeatureCollection', features: page, ...(off + cnt < list.length ? { properties: { exceededTransferLimit: true } } : {}) });
      }
      if (u.pathname === '/arcgis/rest/services/Parcels/FeatureServer/0/applyEdits') {
        const updates = JSON.parse(p.get('updates') || '[]');
        const results = updates.map((up) => {
          const f = gis.features.find((x) => x.id === up.attributes.OBJECTID);
          if (!f || up.attributes.OBJECTID === gis.refuseOid) return { objectId: up.attributes.OBJECTID, success: false, error: { code: 1000, description: 'Locked' } };
          for (const [k, v] of Object.entries(up.attributes)) if (k !== 'OBJECTID') f.properties[k] = v;
          gis.edits.push(up);
          return { objectId: up.attributes.OBJECTID, success: true };
        });
        return json({ addResults: [], updateResults: results, deleteResults: [] });
      }
      json({ error: { code: 400, message: 'Unknown operation.' } });
    });
  });
}

let apiProc = null, tdb = null, gisServer = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (gisServer) gisServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP ArcGIS layer self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  gisServer = startGis(); await new Promise((r) => gisServer.listen(GIS_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1', LGERP_SECRET_KEY_FILE: KEYRING },
      stdio: process.env.GIS_API_LOG ? ['ignore', fs.openSync(process.env.GIS_API_LOG, 'w'), fs.openSync(process.env.GIS_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    /* Three properties placed in a small square, one outside it, and an asset in it. */
    const props = (await tdb.query(`SELECT id, property_number FROM property.property WHERE status='active' ORDER BY property_number LIMIT 4`)).rows;
    ok('The sample council has four properties to place', props.length === 4);
    const spots = [[-30.5000, 151.6500], [-30.5010, 151.6510], [-30.5020, 151.6520], [-30.6000, 151.8000]];
    for (let i = 0; i < 4; i++) {
      await tdb.query(`UPDATE property.property SET geometry=jsonb_build_object('type','Point','coordinates',jsonb_build_array($2::float8,$3::float8)) WHERE id=$1`, [props[i].id, spots[i][1], spots[i][0]]);
    }
    const asset = await one(`SELECT id, asset_number FROM property.asset WHERE disposed_date IS NULL ORDER BY asset_number LIMIT 1`);
    await tdb.query(`UPDATE property.asset SET latitude=-30.5015, longitude=151.6515 WHERE id=$1`, [asset.id]);
    const sty = await val(`SELECT id FROM property.sr_status ORDER BY sort_order LIMIT 1`);
    const rty = await val(`SELECT id FROM property.sr_request_type LIMIT 1`);
    const cust = await val(`SELECT id FROM property.customer WHERE kind='person' LIMIT 1`);
    await tdb.query(`INSERT INTO property.service_request (reference_number, customer_id, status_id, type_id, description, received_date, latitude, longitude)
                     VALUES ('GIS-SR1',$1,$2,$3,'Footpath lifted',now(),-30.5005,151.6505)`, [cust, sty, rty]);
    const daType = await val(`SELECT id FROM property.da_application_type WHERE code='DA'`);
    await tdb.query(`INSERT INTO property.da_application (application_number, type_id, property_id, description, lodged_date) VALUES ('GIS-DA1',$1,$2,'Dual occupancy',current_date)`, [daType, props[1].id]);

    /* The GIS holds the same parcels, keyed on the property number, one a few
       metres from where LGERP has it and one LGERP does not know at all. */
    gis.features = [
      { type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [151.6500, -30.5000] }, properties: { OBJECTID: 1, PROPNUM: props[0].property_number, ADDR: 'old address' } },
      { type: 'Feature', id: 2, geometry: { type: 'Point', coordinates: [151.6512, -30.5011] }, properties: { OBJECTID: 2, PROPNUM: props[1].property_number, ADDR: null } },
      { type: 'Feature', id: 3, geometry: { type: 'Point', coordinates: [151.6520, -30.5020] }, properties: { OBJECTID: 3, PROPNUM: props[2].property_number, ADDR: null } },
      { type: 'Feature', id: 4, geometry: { type: 'Point', coordinates: [151.6530, -30.5030] }, properties: { OBJECTID: 4, PROPNUM: 'NOT-IN-LGERP', ADDR: null } },
    ];
    const layerUrl = `${GIS}/arcgis/rest/services/Parcels/FeatureServer/0`;

    section('1. Setting up a layer (WP14.03)');
    let r = await api('POST', '/api/gis/layers', { key: 'parcels', name: 'Cadastre', url: `${GIS}/arcgis/rest/services/Parcels`, kind: 'property' }, gloria);
    ok('A layer address must be an ArcGIS REST layer', r.status === 400 && /FeatureServer/.test(msgOf(r)));
    r = await api('POST', '/api/gis/layers', { key: 'parcels', name: 'Cadastre', url: layerUrl, kind: 'property', linkTo: 'asset_number', linkField: 'PROPNUM' }, gloria);
    ok('A property layer cannot be joined on an asset number', r.status === 400);
    r = await api('POST', '/api/gis/layers', { key: 'parcels', name: 'Cadastre', url: layerUrl, kind: 'property', linkTo: 'property_number', linkField: 'PROPNUM', writeback: { ADDR: 'owners_display' } }, gloria);
    ok('A push can never write an owner\'s name into the GIS', r.status === 400 && /not something (LGERP|iConciergeCRM) writes/.test(msgOf(r)));
    r = await api('POST', '/api/gis/layers', { key: 'parcels', name: 'Cadastre', url: layerUrl + '/query', kind: 'property', linkTo: 'property_number', linkField: 'PROPNUM',
      token: gis.token, pullLocation: true, writeback: { ADDR: 'formatted_address' } }, gloria);
    ok('The cadastre layer is set up, joined on the property number', r.status === 201 || r.status === 200, msgOf(r));
    const stored = await val(`SELECT token FROM property.gis_layer WHERE key='parcels'`);
    ok('…with its token sealed, not stored as typed', !!stored && !String(stored).includes(gis.token));
    ok('…and the trailing /query taken off the address', await val(`SELECT url FROM property.gis_layer WHERE key='parcels'`) === layerUrl);
    r = await api('GET', '/api/gis/layers', null, gloria);
    ok('The layer list says a token is held and never shows it', r.status === 200 && r.body.layers[0].hasToken === true && !JSON.stringify(r.body).includes(gis.token));
    ok('…and lists the fields LGERP may write, with no owner among them', r.body.writable.property.some((f) => f.field === 'formatted_address') && !JSON.stringify(r.body.writable).includes('owner'));
    r = await api('POST', '/api/gis/layers', { key: 'parcels', name: 'Cadastre', url: layerUrl, kind: 'property', linkTo: 'property_number', linkField: 'PROPNUM', pullLocation: true, writeback: { ADDR: 'formatted_address' } }, gloria);
    ok('Saving again without a token keeps the token', r.status < 300 && await val(`SELECT token FROM property.gis_layer WHERE key='parcels'`) === stored);
    ok('The audit trail records the change without the token', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='gis_layer' AND (COALESCE(new_data::text,'') LIKE '%gis-secret%' OR COALESCE(old_data::text,'') LIKE '%gis-secret%')`)) === 0);

    section('2. The layer, live, for the area on screen');
    gis.seen = [];
    r = await api('GET', `/api/gis/layers/parcels/features?bbox=151.649,-30.504,151.6535,-30.4995`, null, gloria);
    ok('The map asks LGERP for the features in view', r.status === 200 && r.body.type === 'FeatureCollection' && r.body.features.length === 4, msgOf(r));
    ok('…and LGERP asked the GIS, with the token and the envelope, in WGS84',
      gis.seen.some((s) => /\/query$/.test(s.path) && s.params.token === gis.token && s.params.geometryType === 'esriGeometryEnvelope' && s.params.outSR === '4326' && s.params.f === 'geojson'));
    ok('The browser never sees the token', !r.text.includes(gis.token));
    ok('Each feature LGERP knows carries its property', r.body.joined === 3 && r.body.features.find((f) => f.id === 2).properties._lgerp?.id === props[1].id);
    ok('…and the one it does not know carries nothing', !r.body.features.find((f) => f.id === 4).properties._lgerp);
    r = await api('GET', `/api/gis/layers/parcels/features?bbox=150,-32,153,-29`, null, gloria);
    ok('An area too large to fetch feature by feature asks the officer to zoom in', r.status === 400 && /Zoom in/.test(msgOf(r)));
    r = await api('GET', `/api/gis/layers/parcels/features?bbox=nonsense`, null, gloria);
    ok('A malformed area is a 400', r.status === 400);
    const keep = gis.token; gis.token = 'rotated';
    r = await api('GET', `/api/gis/layers/parcels/features?bbox=151.649,-30.504,151.6535,-30.4995`, null, gloria);
    ok('A GIS refusal reported as a 200 with an error is reported as a refusal', r.status === 400 && /Invalid token/.test(msgOf(r)), msgOf(r));
    gis.token = keep;

    /* An officer who can open Assets and nothing else. */
    const aRole = (await api('POST', '/api/roles', { name: 'GIS asset officer', permissions: ['assets.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'gisasset', password: 'copper-kettle-marigold-4', displayName: 'GIS Asset', roleId: aRole, mustChangePassword: false }, gloria);
    const assetTok = (await api('POST', '/api/auth/login', { username: 'gisasset', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', `/api/gis/layers/parcels/features?bbox=151.649,-30.504,151.6535,-30.4995`, null, assetTok);
    ok('An officer who cannot open Property is not shown the property layer', r.status === 403);

    section('3. Selecting by drawn area (WP14.10)');
    const square = [[-30.4990, 151.6490], [-30.4990, 151.6525], [-30.5025, 151.6525], [-30.5025, 151.6490]];
    r = await api('POST', '/api/gis/layers/select', { polygon: square, layers: ['parcels'] }, gloria);
    ok('A drawn area returns what is inside it', r.status === 200, msgOf(r));
    const refs = (r.body?.properties || []).map((p) => p.id);
    ok('…the three properties in the square, and not the one outside', refs.length === 3 && refs.includes(props[0].id) && !refs.includes(props[3].id));
    ok('…the asset in it', (r.body.assets || []).some((a) => a.id === asset.id));
    ok('…the application on a property in it', (r.body.applications || []).some((a) => a.ref === 'GIS-DA1'));
    ok('…the service request in it, without the name of whoever reported it', (r.body.requests || []).some((x) => x.ref === 'GIS-SR1') && !JSON.stringify(r.body.requests).includes('customer'));
    ok('…and the GIS was asked with the same area, as a polygon', gis.seen.some((s) => s.params.geometryType === 'esriGeometryPolygon')
      && r.body.layers[0].count === 3 && r.body.layers[0].records.length === 3, JSON.stringify(r.body.layers));
    const tri = [[-30.4990, 151.6490], [-30.4990, 151.6512], [-30.5012, 151.6490]];
    r = await api('POST', '/api/gis/layers/select', { polygon: tri, kinds: ['properties'] }, gloria);
    ok('The area is the shape drawn, not the box around it', r.status === 200 && r.body.properties.length === 1 && r.body.properties[0].id === props[0].id, `${r.body?.properties?.length}`);
    r = await api('POST', '/api/gis/layers/select', { polygon: [[0, 0], [1, 1]] }, gloria);
    ok('An area of fewer than three points is refused', r.status === 400);
    r = await api('POST', '/api/gis/layers/select', { polygon: square }, assetTok);
    ok('An asset officer\'s selection holds the asset', r.status === 200 && (r.body.assets || []).some((a) => a.id === asset.id));
    ok('…and no property, application or request, each named as withheld', !r.body.properties && !r.body.applications && !r.body.requests
      && r.body.withheld.includes('Properties') && r.body.withheld.includes('Service requests'));

    section('4. Both ways (WP14.11)');
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'pull' }, gloria);
    ok('A pull is a dry run unless asked otherwise', r.status === 201 && r.body.dryRun === true && r.body.changed === 1, JSON.stringify(r.body));
    ok('…and says which property would move, from where to where', r.body.detail[0].ref === props[1].property_number && r.body.detail[0].to[0] === -30.5011);
    ok('…and moves nothing', Number(await val(`SELECT (geometry->'coordinates'->>1)::float8 FROM property.property WHERE id=$1`, [props[1].id])) === -30.5010);
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'pull', dryRun: false }, gloria);
    ok('Run for real, the property takes the GIS location', r.status === 201 && Number(await val(`SELECT (geometry->'coordinates'->>1)::float8 FROM property.property WHERE id=$1`, [props[1].id])) === -30.5011);
    ok('…attributed to the officer in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='property' AND record_id=$1::text AND changed_by IS NOT NULL`, [props[1].id])) >= 1);

    gis.edits = []; gis.refuseOid = 3;
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'push' }, gloria);
    ok('A push dry run lists the attributes it would write', r.status === 201 && r.body.dryRun && r.body.changed === 3 && r.body.detail.every((d) => 'ADDR' in d.set) && gis.edits.length === 0, JSON.stringify(r.body?.detail?.[0]));
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'push', dryRun: false }, gloria);
    ok('Run for real, LGERP\'s address is written into the GIS', r.status === 201 && gis.features.find((f) => f.id === 1).properties.ADDR === await val(`SELECT formatted_address FROM property.property WHERE id=$1`, [props[0].id]));
    ok('…as an applyEdits update keyed on the object id', gis.edits.length === 2 && gis.edits.every((e) => Number.isInteger(e.attributes.OBJECTID)));
    ok('…and a feature the GIS refused is counted, not hidden', r.body.failed === 1, JSON.stringify(r.body));
    ok('…and nothing was sent for the feature LGERP does not know', !gis.edits.some((e) => e.attributes.OBJECTID === 4));
    gis.refuseOid = null;
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'push', dryRun: false }, gloria);
    ok('Pushed again, only what still differs is sent', r.body.changed === 1 && gis.edits.length === 3);
    r = await api('GET', '/api/gis/layers/parcels/runs', null, gloria);
    ok('Every run is kept, dry runs included', r.status === 200 && r.body.length === 5 && r.body.filter((x) => x.dryRun).length === 2);
    r = await api('POST', '/api/gis/layers/parcels/sync', { direction: 'push', dryRun: false }, assetTok);
    ok('Syncing a property layer needs property.edit', r.status === 403);

    r = await api('POST', '/api/gis/layers', { key: 'drains', name: 'Stormwater pits', url: `${GIS}/arcgis/rest/services/Drains/FeatureServer/2`, kind: 'asset' }, assetTok);
    ok('Setting up a layer needs property.edit', r.status === 403);
    r = await api('DELETE', '/api/gis/layers/parcels', null, gloria);
    ok('A layer can be removed', r.status === 200 && Number(await val(`SELECT count(*) FROM property.gis_layer`)) === 0);
    r = await api('GET', '/api/gis/layers', null, null);
    ok('Nobody signed out can list the layers', r.status === 401);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  ARCGIS LAYERS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
