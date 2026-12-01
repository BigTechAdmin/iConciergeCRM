#!/usr/bin/env node
/* =============================================================================
 * Build 54: Changes for Claude, version 17.
 *
 *   1  The list of the product's wording (apps/api/i18n), the award packs and
 *      the user manuals go into every release, including the API's container
 *   2  Waste collections and bookings in the staff mobile view
 *   3  The mobile view's tiles in the council's order (Administration, Modules),
 *      and in each officer's own order, dragged on their phone
 *
 * A throwaway database and the API started on it. Email stays off.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr54';
const PORT = 5584;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr54-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer()); const t = buf.toString('utf8'); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, buf, type: r.headers.get('content-type') || '' };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.MLR54_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0515_staff_mobile_order_waste_54.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const df = read('apps/api/Dockerfile');
  ok('The API\'s container carries the list of the product\'s wording, the award packs and the user manuals', ['i18n', 'award-packs', 'docs'].every((d) => df.includes(`COPY --from=build /app/${d} ./${d}`)) && /mkdir -p i18n award-packs docs\/manuals/.test(df));
  const pk = read('package.sh');
  ok('A package without the wording list is refused, and the manuals are copied in beside the API', /PACKAGE REFUSED: apps\/api\/i18n\/catalogue\.json is missing/.test(pk) && /cp "\$REPO_DIR"\/docs\/manuals\/\*\.md "\$REPO_DIR\/apps\/api\/docs\/manuals\/"/.test(pk) && /does not copy \$need into the running image/.test(pk));
  ok('The wording list is in the repository, ready to ship', fs.statSync(path.join(ROOT, 'apps/api/i18n/catalogue.json')).size > 100000);
  ok('The manuals are read from the outermost docs/manuals, so the installed folder and the container agree', /the OUTERMOST docs\/manuals wins/.test(read('apps/api/src/manuals/manuals.service.ts')));
  const la = read('apps/web/src/LanguagesAdmin.tsx');
  ok('Languages says a missing list once, in red, and Translate everything now waits for it', /err !== rows\.find\(\(r\) => r\.catalogueProblem\)\?\.catalogueProblem/.test(la) && /disabled=\{!r\.catalogue\}/.test(la));
  const sm = read('apps/web/src/StaffMobile.tsx');
  ok('Waste collections in the field: the day\'s bookings in route order, mark collected, photo, could not collect, directions', /export function MobileWasteRun/.test(sm) && /wasteNavigationPlan/.test(sm) && /wasteCollect/.test(sm) && /capture="environment"/.test(sm) && /Could not collect/.test(sm) && /Directions/.test(sm));
  ok('…opened from its tile', /nav === 'mobilewaste' && can\('waste.view'\) && <MobileWasteRun/.test(read('apps/web/src/App.tsx')));
  ok('Each officer arranges their own tiles by dragging, or with arrows, and can go back to the council\'s order', /Arrange tiles/.test(sm) && /onPointerMove/.test(sm) && /staffMobileSaveOrder/.test(sm) && /Use the council's order/.test(sm));
  ok('Administration, Modules orders the tiles, by dragging a row or the arrows', /draggable onDragStart/.test(sm) && /staffMobileSaveCouncil\(\{ order/.test(sm));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR54_LOG ? ['ignore', fs.openSync(process.env.MLR54_LOG, 'w'), fs.openSync(process.env.MLR54_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('2. The container layout finds the wording list and the manuals');
    {
      /* Lay the API out as the container does: dist, i18n, award-packs and docs
         beside each other, and nothing else of the repository. */
      const img = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-img54-'));
      const cp = (a, b) => execSync(`cp -r "${path.join(ROOT, a)}" "${path.join(img, b)}"`);
      cp('apps/api/dist', 'dist'); cp('apps/api/i18n', 'i18n'); cp('apps/api/award-packs', 'award-packs');
      fs.mkdirSync(path.join(img, 'docs', 'manuals'), { recursive: true });
      for (const f of fs.readdirSync(path.join(ROOT, 'docs/manuals')).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(ROOT, 'docs/manuals', f), path.join(img, 'docs/manuals', f));
      fs.symlinkSync(path.join(ROOT, 'apps/api/node_modules'), path.join(img, 'node_modules'));
      fs.writeFileSync(path.join(img, 'package.json'), fs.readFileSync(path.join(ROOT, 'apps/api/package.json')));
      const P2 = PORT + 1, B2 = `http://127.0.0.1:${P2}`;
      const reg = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
      const p2 = spawn('node', ['dist/main.js'], { cwd: img, env: { ...process.env, DATABASE_URL: testUrl.toString(), PORT: String(P2), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: reg, MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
      let up2 = false; for (let i = 0; i < 120 && !up2; i++) { try { if ((await fetch(B2 + '/health')).ok) up2 = true; } catch {} if (!up2) await sleep(500); }
      ok('The API starts from the container\'s layout', up2);
      if (up2) {
        const tok = (await (await fetch(B2 + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json()).token;
        const langs = await (await fetch(B2 + '/api/i18n/admin/languages', { headers: { ...H, Authorization: 'Bearer ' + tok } })).json();
        ok('…Languages has the product\'s wording to translate (not "0 of 0")', Array.isArray(langs) && langs.some((l) => l.catalogue > 1000 && l.catalogueProblem === null), JSON.stringify(langs).slice(0, 200));
        const mans = await (await fetch(B2 + '/api/manuals', { headers: { ...H, Authorization: 'Bearer ' + tok } })).json().catch(() => null);
        const want = fs.readdirSync(path.join(ROOT, 'docs/manuals')).filter((x) => /^[a-z0-9-]+\.md$/.test(x)).length;
        ok('…and every user manual', Array.isArray(mans) ? mans.length === want : Array.isArray(mans?.manuals) && mans.manuals.length === want, `${JSON.stringify(mans).slice(0, 120)} want ${want}`);
      }
      try { p2.kill(); } catch {}
      await sleep(500);
      try { fs.rmSync(img, { recursive: true, force: true }); } catch {}
    }

    section('3. Waste in the staff mobile view');
    let me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('The phone offers Waste collections and Waste bookings', me.features.some((f) => f.key === 'waste_run' && f.nav === 'mobilewaste') && me.features.some((f) => f.key === 'waste_bookings' && f.nav === 'waste' && f.tab === 'bookings'), JSON.stringify(me.features.map((f) => f.key)));
    const role = (await api('POST', '/api/roles', { name: 'Field viewer (build 54)', permissions: ['requests.view', 'property.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'field54', password: 'copper-kettle-marigold-4', displayName: 'Fran Field', email: 'field54@council.example', roleId: role, mustChangePassword: false }, gloria);
    const field = (await api('POST', '/api/auth/login', { username: 'field54', password: 'copper-kettle-marigold-4' })).body?.token;
    const fme = (await api('GET', '/api/staff-mobile/me', null, field)).body;
    ok('…only to a role that may see waste bookings', !fme.features.some((f) => /^waste/.test(f.key)) && fme.features.some((f) => f.key === 'my_requests'));
    const today = new Date().toISOString().slice(0, 10);
    const day = (await api('GET', `/api/waste/collections?date=${today}`, null, gloria));
    const plan = (await api('GET', `/api/waste/navigation-plan?date=${today}`, null, gloria));
    ok('The day\'s collections and its route are there for the crew', day.status === 200 && Array.isArray(day.body.rows) && plan.status === 200 && Array.isArray(plan.body.stops));

    section('4. The order of the tiles');
    let r = await api('PUT', '/api/staff-mobile/modules', { order: ['waste_run', 'my_requests'] }, gloria);
    ok('Administration, Modules puts Waste collections first', r.status < 300 && r.body[0].key === 'waste_run' && r.body[0].position === 1 && r.body[1].key === 'my_requests', JSON.stringify((r.body || []).slice(0, 3)));
    me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('…and every officer who has not arranged their own sees that order', me.features[0].key === 'waste_run' && !me.arranged);
    ok('…a switch saved on its own keeps the order', (await api('PUT', '/api/staff-mobile/modules', { enabled: { knowledge: true } }, gloria)).body[0].key === 'waste_run');
    ok('…only an administrator orders them', (await api('PUT', '/api/staff-mobile/modules', { order: ['my_requests'] }, field)).status === 403);
    r = await api('PUT', '/api/staff-mobile/my-order', { keys: ['my_workspace', 'approvals', 'not-a-tile'] }, gloria);
    me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('An officer arranges their own: their order first, the rest after in the council\'s order', r.status < 300 && me.arranged && me.features[0].key === 'my_workspace' && me.features[1].key === 'approvals' && me.features[2].key === 'waste_run', JSON.stringify(me.features.map((f) => f.key)));
    const other = (await api('GET', '/api/staff-mobile/me', null, field)).body;
    ok('…which is theirs alone', other.features[0].key !== 'my_workspace' && !other.arranged);
    r = await api('DELETE', '/api/staff-mobile/my-order', null, gloria);
    me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('…and goes back to the council\'s order when they ask', r.status < 300 && !me.arranged && me.features[0].key === 'waste_run');
    ok('Arranging needs a list of tiles', (await api('PUT', '/api/staff-mobile/my-order', { keys: 'x' }, gloria)).status === 400);
    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-/.test(JSON.stringify(health)));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 54: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
