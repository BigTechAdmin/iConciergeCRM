/* =============================================================================
 * photolinktest.js: a resident's photograph shows in the app on an install with
 * more than one council, and a photo taken in the web app gets a list preview.
 *
 * Gloria Jean, 4 November 2026: "when i take a photo in the app it is not
 * visible and I don't know why I cant see them at all". Two causes, both fixed:
 *
 *   1. The photo is drawn by a browser <img>, which cannot send the
 *      X-Council-Code header. A single-council install fell back to
 *      DEFAULT_COUNCIL, so it worked on the demo; with two or more councils
 *      registered there is (rightly) no fallback, so every photo link answered
 *      401 and every card said "Photo unavailable". The signed link now names its
 *      council as `c`, which is safe because the ticket is signed over it.
 *   2. A photo taken through a web page's camera button is re-encoded by the
 *      browser without its EXIF block, so it had no thumbnail and each card pulled
 *      the full original. The app now sends a small preview it drew on the phone,
 *      believed only if it is a whole JPEG no larger than a thumbnail.
 *
 * Routes this suite names:
 *   POST /api/portal/register
 *   POST /api/portal/service-requests
 *   GET  /api/portal/service-requests
 *   GET  /api/portal/service-request-types
 *   GET  /api/portal/service-requests/:id/photo
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const crypto = require('crypto');

const TEST_DB = 'lgerp_photolinktest';
const PORT = 4327;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
/** A JPEG-shaped file of `n` bytes with no EXIF block: what Safari hands a web
 *  page from its camera button, as far as the server can tell. */
function jpeg(n) {
  const b = crypto.randomBytes(n);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xdb; b[n - 2] = 0xff; b[n - 1] = 0xd9;
  for (let i = 4; i < n - 2; i++) if (b[i] === 0xff) b[i] = 0xfe;
  return b;
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('iConciergeCRM resident photo link self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  try {
    // Two councils registered, as on a hosted install serving more than one.
    const registry = JSON.stringify([
      { code: 'DEMO', connectionString: testUrl.toString() },
      { code: 'OTHER', connectionString: testUrl.toString() },
    ]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');

    const email = `photolink${Date.now()}@example.com`;
    const reg = await api('POST', '/api/portal/register', { email, password: 'Secret123!x', firstName: 'Pat', lastName: 'Photo' });
    const tok = reg.body?.token;
    ok('A resident registers', !!tok, `HTTP ${reg.status}`);
    const types = (await api('GET', '/api/portal/service-request-types', null, tok)).body;
    const pothole = (types?.items || types || []).find((t) => /pothole/i.test(t.name));
    ok('The pothole request type is offered', !!pothole);

    section('1. The photo shows on an install with two councils');
    const big = jpeg(300 * 1024);
    const made = await api('POST', '/api/portal/service-requests', { typeId: pothole.id, description: 'Pothole outside number 9', location: '9 Test Street',
      images: [{ dataBase64: big.toString('base64'), contentType: 'image/jpeg', filename: 'photo.jpg' }] }, tok);
    ok('A request is lodged with a full-size phone photo', made.status < 300, `HTTP ${made.status} ${String(made.body?.message || '').slice(0, 120)}`);
    const list = (await api('GET', '/api/portal/service-requests', null, tok)).body;
    const row = (list?.items || list || []).find((r) => r.id === made.body?.id);
    ok('The card has a photo link', typeof row?.photoUrl === 'string' && row.photoUrl.includes('/photo?t='), String(row?.photoUrl).slice(0, 70));
    ok('…which names its council', /[?&]c=DEMO(&|$)/.test(row?.photoUrl || ''));
    const res = await fetch(BASE + row.photoUrl);   // exactly what an <img> sends: no headers at all
    const bytes = Buffer.from(await res.arrayBuffer());
    ok('The link loads the photo with no headers at all, as an <img> asks for it', res.status === 200 && bytes.equals(big), `HTTP ${res.status}`);
    const noC = row.photoUrl.replace(/&c=DEMO/, '');
    ok('Without the council on the link, a two-council install cannot tell whose photo it is, and refuses', (await fetch(BASE + noC)).status === 401);
    ok('A link edited to name the other council is refused: the ticket is signed over the council', (await fetch(BASE + row.photoUrl.replace('c=DEMO', 'c=OTHER'))).status !== 200);
    ok('A council named on an address with no ticket opens nothing', (await fetch(`${BASE}/api/portal/service-requests/${made.body.id}/photo?c=DEMO`)).status === 401);
    ok('Nor does a council on any other resident route', (await fetch(`${BASE}/api/portal/service-requests?c=DEMO`)).status === 401);
    ok('A council code that is not a code is ignored', (await fetch(BASE + row.photoUrl.replace('c=DEMO', 'c=DEMO%3Bdrop'))).status === 401);

    section('2. A photo the web app took gets a preview on the card');
    ok('A web camera photo with no preview of its own has no thumbnail (the card falls back to the link)', row.thumb == null);
    const small = jpeg(6 * 1024);
    const withThumb = await api('POST', '/api/portal/service-requests', { typeId: pothole.id, description: 'Second pothole', location: '11 Test Street',
      images: [{ dataBase64: big.toString('base64'), contentType: 'image/jpeg', filename: 'photo.jpg', thumbBase64: small.toString('base64') }] }, tok);
    const list2 = (await api('GET', '/api/portal/service-requests', null, tok)).body;
    const row2 = (list2?.items || list2 || []).find((r) => r.id === withThumb.body?.id);
    ok('The preview the phone drew is the card\'s thumbnail', typeof row2?.thumb === 'string' && row2.thumb === 'data:image/jpeg;base64,' + small.toString('base64'), String(row2?.thumb).slice(0, 40));
    const full2 = Buffer.from(await (await fetch(BASE + row2.photoUrl)).arrayBuffer());
    ok('…and the original is kept untouched, full size', full2.equals(big));
    const lodge = async (thumbBase64) => {
      const r = await api('POST', '/api/portal/service-requests', { typeId: pothole.id, description: 'Pothole', location: '13 Test Street',
        images: [{ dataBase64: big.toString('base64'), contentType: 'image/jpeg', filename: 'p.jpg', thumbBase64 }] }, tok);
      const l = (await api('GET', '/api/portal/service-requests', null, tok)).body;
      return (l?.items || l || []).find((x) => x.id === r.body?.id);
    };
    ok('A "preview" that is not a JPEG is not believed', (await lodge(Buffer.from('<svg onload=alert(1)>').toString('base64')))?.thumb == null);
    ok('A "preview" larger than a thumbnail is not believed', (await lodge(jpeg(70 * 1024).toString('base64')))?.thumb == null);
    const cut = jpeg(6 * 1024); cut[cut.length - 1] = 0x00;
    ok('A truncated JPEG is not believed', (await lodge(cut.toString('base64')))?.thumb == null);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  PHOTO LINK RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
