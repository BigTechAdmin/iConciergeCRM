/* =============================================================================
 * LGERP build 27: a report read from a photo, and the appointments calendar.
 *
 *   A photo gives the request type, a description and the urgency (with the
 *   council's AI) and the address (from where it was taken, with no AI), for the
 *   resident and for staff. Nothing is lodged until the person submits.
 *   The appointments calendar has Day, Week and Month views, with List kept.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr27-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr27test';
const PORT = 4434;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 27 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);
    /* A JPEG that says where it was taken, built as the EXIF specification lays it out. */
    function jpegAt(latDeg, lngDeg) {
      const w16 = (v) => { const x = Buffer.alloc(2); x.writeUInt16LE(v); return x; };
      const w32 = (v) => { const x = Buffer.alloc(4); x.writeUInt32LE(v >>> 0); return x; };
      const rat = (n, d) => Buffer.concat([w32(n), w32(d)]);
      const dms = (v) => { const a = Math.abs(v); const d = Math.floor(a); const m = Math.floor((a - d) * 60); const s = ((a - d) * 60 - m) * 60; return Buffer.concat([rat(d, 1), rat(m, 1), rat(Math.round(s * 10000), 10000)]); };
      const entry = (tag, type, count, val) => { const v = Buffer.alloc(4); val.copy(v, 0, 0, Math.min(4, val.length)); return Buffer.concat([w16(tag), w16(type), w32(count), v]); };
      const IFD0 = 8, GPS = IFD0 + 18, VALS = GPS + 2 + 4 * 12 + 4;
      const lat = dms(latDeg), lng = dms(lngDeg);
      const tiff = Buffer.concat([Buffer.from('II'), w16(42), w32(IFD0), w16(1), entry(0x8825, 4, 1, w32(GPS)), w32(0),
        w16(4), entry(1, 2, 2, Buffer.from((latDeg < 0 ? 'S' : 'N') + '\0')), entry(2, 5, 3, w32(VALS)), entry(3, 2, 2, Buffer.from((lngDeg < 0 ? 'W' : 'E') + '\0')), entry(4, 5, 3, w32(VALS + 24)), w32(0), lat, lng]);
      const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
      const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
      return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, payload, Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9])]);
    }
    const plain = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9]);

    /* ===================================================================== */
    section('1. Where: the address from where the photo was taken');
    const prop = await one(`SELECT p.id, p.formatted_address FROM property.property p WHERE p.formatted_address IS NOT NULL ORDER BY p.created_at LIMIT 1`);
    await tdb.query(`UPDATE property.property SET geometry=NULL WHERE geometry->>'type'='Point'`);
    await tdb.query(`UPDATE property.property SET geometry='{"type":"Point","coordinates":[151.209300,-33.868800]}'::jsonb WHERE id=$1`, [prop.id]);
    const at = await P('/api/sr/ai/photo-read', { image: { dataBase64: jpegAt(-33.86882, 151.20932).toString('base64'), contentType: 'image/jpeg' } });
    ok('A photo taken beside a property in the register gives that property\'s address', at.status < 300 && at.body?.location?.propertyId === prop.id && at.body.location.label === prop.formatted_address, JSON.stringify(at.body).slice(0, 300));
    ok('…with how far it was taken from it', at.body?.location?.distanceM != null && at.body.location.distanceM < 25);
    ok('…and with no AI set up, the type is left to the person, and they are told why', at.body?.engine === 'none' && !at.body.typeId && /did not read this photo/.test(at.body.aiNote || ''));
    const noGps = await P('/api/sr/ai/photo-read', { image: { dataBase64: plain.toString('base64'), contentType: 'image/jpeg' } });
    ok('A photo with no location says so, and asks for the address', noGps.status < 300 && !noGps.body.location && /does not say where it was taken/.test(noGps.body.locationNote || ''));
    const abroad = await P('/api/sr/ai/photo-read', { image: { dataBase64: jpegAt(-17.71, 178.06).toString('base64'), contentType: 'image/jpeg' } });
    ok('A photo taken outside Australia is not used for the address (a holiday photo)', abroad.status < 300 && !abroad.body.location && /outside Australia/.test(abroad.body.locationNote || ''));
    ok('No photo is refused with a sentence', (await P('/api/sr/ai/photo-read', {})).status === 400);

    /* ===================================================================== */
    section('2. What and how urgent: the reading, with a stand-in for the AI');
    const { readPhoto } = require(path.join(ROOT, 'apps', 'api', 'dist', 'servicerequests', 'photo-read.js'));
    const types = [{ id: 't1', code: 'POTHOLE', name: 'Pothole', category: 'Roads' }, { id: 't2', code: 'GRAFFITI', name: 'Graffiti', category: 'Cleansing' }];
    let seen = null;
    const fakeAi = (reply) => ({ diagnose: async () => ({ ok: true, reason: null }), lastFailure: () => null, completeJson: async (c, s, u, o) => { seen = { s, u, o }; return reply; } });
    const deps = (reply) => ({ ai: fakeAi(reply), reverseGeocode: async () => ({ property: { id: 'p1', label: '9 Poplar Avenue, Example', street: 'Poplar Avenue', distanceM: 8 }, alternatives: [] }), types: async () => types });
    const img = { image: { dataBase64: jpegAt(-33.87, 151.21).toString('base64'), contentType: 'image/jpeg' } };
    const r1 = await readPhoto(deps({ typeCode: 'POTHOLE', description: 'A deep pothole in the left lane — about 40 cm across.', priority: 'high', isHazard: true }), 'DEMO', img);
    ok('The AI is shown the photo itself and the types the person may lodge', seen && seen.o?.images?.length === 1 && seen.o.images[0].mediaType === 'image/jpeg' && /POTHOLE: Pothole/.test(seen.u));
    ok('…and told never to describe people or number plates, or guess an address', /Never describe or identify people, faces or number plates, and never guess an address/.test(seen.s));
    ok('Its answer becomes the type, a description (no long dashes) and the urgency', r1.typeId === 't1' && r1.priority === 'high' && r1.isHazard === true && r1.engine === 'llm' && !/[–—]/.test(r1.description || '') && /pothole/i.test(r1.description));
    ok('…with the address from the photo beside it', r1.location?.label === '9 Poplar Avenue, Example');
    const r2 = await readPhoto(deps({ typeCode: 'NONE', description: 'A picture of a cat.', priority: 'nonsense' }), 'DEMO', img);
    ok('A photo that matches no type leaves the type to the person, and an odd urgency becomes normal', !r2.typeId && r2.notAnIssue === true && r2.priority === 'normal' && /choose the type yourself/.test(r2.aiNote || ''));
    const r3 = await readPhoto(deps(null), 'DEMO', img);
    ok('When the AI does not answer, the person is told and the address still comes from the photo', !r3.typeId && r3.engine === 'none' && /could not read this photo/.test(r3.aiNote || '') && !!r3.location);
    const big = { image: { dataBase64: 'A'.repeat(5_000_000), contentType: 'image/jpeg' }, preview: { dataBase64: plain.toString('base64') } };
    seen = null; await readPhoto(deps({ typeCode: 'GRAFFITI', description: 'Graffiti on a wall.', priority: 'low' }), 'DEMO', big);
    ok('A photo too large for the AI is read from the smaller copy the app sends', seen && seen.o.images[0].dataBase64 === plain.toString('base64'));
    const ai = read(path.join(API, 'ai', 'ai.service.ts'));
    ok('The shared AI call sends images to both kinds of provider', /type: 'image', source: \{ type: 'base64'/.test(ai) && /type: 'image_url', image_url: \{ url: `data:/.test(ai));

    /* ===================================================================== */
    section('3. The resident\'s report from a photo');
    const pr = (await tdb.query(`SELECT r.customer_id FROM property.property_role r WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)='pr.a@example.test'`);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'pr.a@example.test', crypt('PrA1!xxx', gen_salt('bf',10)), true, now())`, [pr.customer_id]);
    const tA = (await api('POST', '/api/portal/login', { email: 'pr.a@example.test', password: 'PrA1!xxx' })).body?.token;
    ok('A resident signs in', !!tA);
    const rr = await api('POST', '/api/portal/service-requests/photo-read', { image: { dataBase64: jpegAt(-33.86882, 151.20932).toString('base64'), contentType: 'image/jpeg' } }, tA);
    ok('The resident\'s photo gives the address of where it was taken', rr.status < 300 && rr.body?.location?.label === prop.formatted_address, JSON.stringify(rr.body).slice(0, 200));
    ok('…and the reading carries nothing about anybody else', rr.status < 300 && !JSON.stringify(rr.body).match(/customer|full_name|email|mobile/i));
    ok('Signed out, it is refused', (await api('POST', '/api/portal/service-requests/photo-read', { image: { dataBase64: plain.toString('base64'), contentType: 'image/jpeg' } })).status >= 400);
    const type = await one(`SELECT id FROM property.sr_request_type WHERE is_active AND is_public AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=sr_request_type.id AND f.is_required) ORDER BY name LIMIT 1`);
    const made = await api('POST', '/api/portal/service-requests', { typeId: type.id, description: 'Deep pothole', location: '1 Test Street', locationKind: 'address', priority: 'high' }, tA);
    const stored = made.body?.id ? await one(`SELECT priority FROM property.service_request WHERE id=$1`, [made.body.id]) : null;
    ok('The urgency read from the photo is kept on the resident\'s request', made.status < 300 && stored?.priority === 'high', JSON.stringify(made.body).slice(0, 200));
    const odd = await api('POST', '/api/portal/service-requests', { typeId: type.id, description: 'x', location: '1 Test Street', locationKind: 'address', priority: 'P1' }, tA);
    ok('…and anything that is not one of the four urgencies is the ordinary "normal"', odd.status < 300 && (await one(`SELECT priority FROM property.service_request WHERE id=$1`, [odd.body.id])).priority === 'normal');
    for (const m of [MOB, MOB2]) {
      const sc = read(path.join(m, 'screens', 'NewServiceRequestScreen.tsx'));
      ok(`The app offers Report from a photo, adds the photo to the report and reads it through the same AI path as typing (${m.includes('MobileApp') ? 'MobileApp' : 'mobile'})`, /accessibilityLabel="Report from a photo"/.test(sc) && /addPhoto\(image\);/.test(sc) && /await classifyWithAi\(text\);/.test(sc) && /priority: priority \|\| undefined/.test(sc));
    }
    const sw = read(path.join(WEB, 'ServiceRequestsWorkspace.tsx'));
    ok('Staff can read a photo in the AI request screen, and it is attached to the request', /Read a photo<\/button>/.test(sw) && /_files: \[photo\.file\]/.test(sw) && /useState<any\[\]>\(\(\) => prefill\?\._files \|\| \[\]\)/.test(sw));

    /* ===================================================================== */
    section('4. The appointments calendar');
    const aw = read(path.join(WEB, 'AppointmentsWorkspace.tsx'));
    ok('Day, Week, Month and List, with Week first and remembered', /\(\['day', 'week', 'month', 'list'\] as CalView\[\]\)/.test(aw) && /: 'week'; \} catch \{ return 'week'; \}/.test(aw));
    ok('Appointments are drawn in their time on the day, side by side when they overlap, coloured by status', /lg-appt-cal__event lg-appt-cal__event--\$\{a\.status\}/.test(aw) && /const lanes = /.test(aw) && fs.existsSync(path.join(WEB, 'styles', 'screens', 'appointments-calendar.css')));
    ok('An empty time books an appointment at that time', /onClick=\{\(\) => book\(d, h\)\}/.test(aw) && /const t0 = \/\^\\d\{2\}:\\d\{2\}\$\/\.test\(initial\.time/.test(aw));
    ok('The month shows each day\'s appointments and opens a day', /lg-appt-cal__month/.test(aw) && /\+\{list\.length - 3\} more/.test(aw));
    ok('The old agenda is kept as List', /function AppointmentAgenda\(/.test(aw) && /<AppointmentAgenda canEdit=\{canEdit\} \/>/.test(aw));
    const css = read(path.join(WEB, 'styles', 'screens', 'appointments-calendar.css'));
    ok('The calendar\'s colours are the council theme\'s, with no colour typed in', !/#[0-9a-f]{3,6}\b/i.test(css));

    /* ===================================================================== */
    section('5. The stamp and the wording');
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-27', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-27'));
    const words = [wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update')), read(path.join(API, 'servicerequests', 'photo-read.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words.replace(/\\u2013\\u2014/g, '')));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
