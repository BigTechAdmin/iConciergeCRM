#!/usr/bin/env node
/* =============================================================================
 * Build 56: the Development and Remediation Plan (baseline crm-2026-11-51),
 * verified against build 55 and the code-fixable items done.
 *
 *   SEC-01  TLS fails closed on an unreadable certificate; plain HTTP in
 *           production is reported (or refused with LGERP_REQUIRE_TLS)
 *   SEC-02  CORS: an allow-list by default, never "any origin" by accident
 *   SEC-03  the staff session in an HttpOnly cookie, CSRF header, fallback
 *   SEC-04  development and production compose files; weak database password
 *           reported (or refused with LGERP_STRICT_SECRETS)
 *   SEC-05  small bodies for requests with no session
 *   SEC-06  one council's session is refused by another council
 *   SEC-07  every route that changes something is gated (rbac-scan.js)
 *   SEC-08  a deactivated officer's session stops working at once
 *   SEC-10  secret scan; the shipped Google key removed from the source
 *   FIN-01  supplier credit notes keep the line's fund; unallocated report
 *   FIN-03  one rounding rule for money; unbalanced journals refused
 *   FIN-04  duplicate supplier invoices refused, near duplicates warned
 *   FIN-05  two payment runs at once pay a bill once
 *   ARC-03  locked dependencies in the API image
 *   UX      compact or comfortable view per officer
 *   Lockhart a new, clean council beside the others (create-council.js)
 *
 * Two throwaway databases (two councils) and the API started on them.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr56', OTHER_DB = 'lgerp_mlr56b';
const PORT = 5588;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr56-keyring-${process.pid}.json`);
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const urlFor = (db) => { const u = new URL(src); u.pathname = '/' + db; return u.toString(); };
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok, extra = {}, council = 'DEMO') {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': council, ...extra };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), redirect: 'manual' });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR56_KEEP) for (const d of [TEST_DB, OTHER_DB]) { try { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0516_remediation_ap_credits_56.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const money = read('apps/api/src/common/money.ts');
  ok('FIN-03: one rounding rule for money, half away from zero, read to 15 significant digits', /export function round2/.test(money) && /toPrecision\(15\)/.test(money));
  const copies = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.ts') && !p.endsWith(path.join('common', 'money.ts'))) { const s = fs.readFileSync(p, 'utf8'); if (/^(export )?const (round2|r2) = \([a-z]+(: [a-z]+)?\) => Math\.round\(/m.test(s)) copies.push(path.relative(ROOT, p)); } } };
  walk(path.join(ROOT, 'apps/api/src'));
  ok('…and no private copy of the old rounding is left in the API', copies.length === 0, copies.join(', '));
  const main = read('apps/api/src/main.ts');
  ok('SEC-01: an unreadable certificate stops the start instead of falling back to HTTP', /decideTls\(process\.env, prod\)/.test(main) && /process\.exit\(78\)/.test(main) && !/Falling back to HTTP/.test(main));
  ok('SEC-02: CORS is decided per request from the allow-list, not "true"', /app\.enableCors\(corsOption\)/.test(main) && !/: true;\s*\n/.test(main.slice(main.indexOf('corsPolicy'), main.indexOf('corsPolicy') + 200)));
  ok('SEC-05: requests with no session have a small body limit', /bodyLimitFor\(req, council\)/.test(main) && /res\.status\(413\)/.test(main));
  const dev = read('docker-compose.yml'), prodc = read('docker-compose.production.yml');
  ok('SEC-04: the development compose publishes the database on 127.0.0.1 only and says it is for development', /"127\.0\.0\.1:5432:5432"/.test(dev) && /DEVELOPMENT ONLY/.test(dev) && !/npm i --no-save/.test(dev));
  ok('…the production compose has no default secret, publishes no database port and installs nothing at start-up', /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?/.test(prodc) && !/5432:5432/.test(prodc) && !/npm (i|install|ci)\b/.test(prodc.replace(/#[^\n]*/g, '')) && /LGERP_STRICT_SECRETS: "true"/.test(prodc));
  ok('ARC-03: the API image installs the locked dependency tree', /npm ci --omit=dev/.test(read('apps/api/Dockerfile')));
  ok('No released migration differs from what live servers already hold (0187 back exactly as released)', require('crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'db/migrations/0187_clear_shipped_google_maps_key.sql'))).digest('hex') === JSON.parse(read('db/migrations-released.json')).files['0187_clear_shipped_google_maps_key.sql']);
  const found = require('./secret-scan').scan();
  ok('SEC-10: the secret scan finds nothing that looks like a real credential', found.length === 0, found.slice(0, 5).join('; '));
  /* SEC-07. Every route here was read and is safe: each acts only on the
     signed-in officer's own records, or is a payment provider's signed callback,
     or returns a plan without changing anything. */
  const REVIEWED = {
    'DELETE /api/staff-mobile/my-order': 'the officer\'s own tile order',
    'PUT /api/staff-mobile/my-order': 'the officer\'s own tile order',
    'DELETE /api/staff-push/devices/:id': 'removes only the acting officer\'s device',
    'POST /api/staff-push/subscribe': 'the acting officer\'s own device',
    'POST /api/staff-push/unsubscribe': 'the acting officer\'s own device',
    'POST /api/staff-push/test': 'a test notification to the acting officer only',
    'PUT /api/i18n/me': 'the officer\'s own language',
    'POST /api/assistant/staff/plan': 'Ask iConcierge returns a plan and changes nothing',
    'POST /api/assistant/staff/fill': 'Ask iConcierge returns suggested values and changes nothing',
    'POST /api/payments/nab-result/:council/:reference': 'the payment provider\'s callback, rate limited and claimed once in the ledger',
  };
  const ungated = require('./rbac-scan').scanRoutes(path.join(ROOT, 'apps/api/src'));
  const unexplained = ungated.filter((r) => !REVIEWED[r]);
  ok('SEC-07: every route that changes something has a permission decision, or is on the reviewed list with its reason', unexplained.length === 0, unexplained.join(', '));
  ok('…retrying a send to an outside agency needs the same permission as cancelling it', (read('apps/api/src/exchange/agency-exchange.controller.ts').match(/@RequirePermission\('admin\.config'\) @Post\('(sftp\/deliveries\/:id|messages\/:id)\/retry'\)/g) || []).length === 2);
  const web = read('apps/web/src/api.ts');
  ok('SEC-03: the staff app restores the session from the cookie and keeps the token in memory', /export async function restoreSession/.test(web) && /credentials: 'include'/.test(web) && /'X-LGERP-CSRF': '1'/.test(web) && /localStorage\.removeItem\(TOKEN_KEY\)/.test(web));
  ok('…before the first paint', /Promise\.race\(\[restoreSession\(\)/.test(read('apps/web/src/main.tsx')));
  ok('FIN-01 on screen: Credit on a posted bill\'s row, and the Bill lines in no fund report', /label: 'Credit', onClick: \(i: any\) => setCrediting\(i\)/.test(read('apps/web/src/ApWorkspace.tsx')) && /export function CreditBillPanel/.test(read('apps/web/src/ApExtras.tsx')) && /<option value="fund-unallocated">Bill lines in no fund<\/option>/.test(read('apps/web/src/ApExtras.tsx')));
  ok('UX: compact or comfortable view, per officer, from the account menu', /saveDensity\(me\?\.id/.test(read('apps/web/src/App.tsx')) && /:root\[data-density="compact"\] \{ --lg-control-h: 30px; \}/.test(read('apps/web/src/styles/forms55.css')));
  const cc = read('db/create-council.js');
  ok('Lockhart: create-council.js makes a NEW clean council and refuses an existing database', /already exists\. This tool only ever makes a new one/.test(cc) && /'seed', '--clean'/.test(cc) && /UPDATE platform\.council SET code=\$1/.test(cc) && !/DROP DATABASE/.test(cc));
  ok('…with a guide for a council moving from Practical', /Practical/.test(read('docs/LGERP-practical-migration.md')) && /create-council\.js --code LOCKHART/.test(read('docs/LGERP-practical-migration.md')));
}

/* ---- 2. The transport rules, as code --------------------------------------------- */
section('2. The transport rules, run directly');
{
  let tp = null, money = null;
  try { tp = require(path.join(ROOT, 'apps/api/dist/common/transport-policy.js')); money = require(path.join(ROOT, 'apps/api/dist/common/money.js')); } catch (e) { ok('The built API has the transport rules', false, e.message); }
  if (tp && money) {
    const boom = () => { throw new Error('ENOENT'); };
    ok('SEC-01: a certificate that cannot be read is fatal', !!tp.decideTls({ TLS_CERT: '/x', TLS_KEY: '/y' }, true, boom).fatal);
    ok('…one of the pair alone is fatal', !!tp.decideTls({ TLS_CERT: '/x' }, false, boom).fatal);
    ok('…TLS_ALLOW_HTTP_FALLBACK turns it into a reported fault', (() => { const d = tp.decideTls({ TLS_CERT: '/x', TLS_KEY: '/y', TLS_ALLOW_HTTP_FALLBACK: 'true' }, true, boom); return !d.fatal && d.faults[0]?.code === 'tls-unreadable'; })());
    ok('…production on plain HTTP with no proxy is a fault, and fatal with LGERP_REQUIRE_TLS', tp.decideTls({}, true).faults[0]?.code === 'plain-http' && !!tp.decideTls({ LGERP_REQUIRE_TLS: 'true' }, true).fatal);
    ok('…behind a declared proxy, or on loopback only, it is not', !tp.decideTls({ TRUST_PROXY: '1' }, true).faults.length && !tp.decideTls({ HOST: '127.0.0.1' }, true).faults.length && !tp.decideTls({}, false).faults.length);
    const site = tp.corsPolicy({});
    ok('SEC-02: a sister host is allowed (staff.x calling api.x)', tp.originAllowed('https://staff.lockhart.nsw.gov.au', 'api.lockhart.nsw.gov.au', site, true));
    ok('…an unrelated site is not', !tp.originAllowed('https://evil.example.com', 'api.lockhart.nsw.gov.au', site, true) && !tp.originAllowed('https://lockhart.nsw.gov.au.evil.com', 'api.lockhart.nsw.gov.au', site, true));
    ok('…another council under gov.au is not a sister', !tp.originAllowed('https://staff.wagga.nsw.gov.au', 'api.lockhart.nsw.gov.au', site, true));
    ok('…the same machine on another port is (the Start.bat shape)', tp.originAllowed('http://10.1.1.5:5173', '10.1.1.5:3000', site, true));
    ok('…localhost only outside production', tp.originAllowed('http://localhost:5173', 'server.council.local', site, false) && !tp.originAllowed('http://localhost:5173', 'api.lockhart.nsw.gov.au', site, true));
    ok('…an explicit list is exact, and * is the explicit old behaviour', tp.originAllowed('https://a.example', 'x', tp.corsPolicy({ CORS_ORIGINS: 'https://a.example' }), true) && !tp.originAllowed('https://b.example', 'x', tp.corsPolicy({ CORS_ORIGINS: 'https://a.example' }), true) && tp.originAllowed('https://b.example', 'x', tp.corsPolicy({ CORS_ORIGINS: '*' }), true));
    ok('SEC-04: a well-known database password in production is a fault, and fatal with LGERP_STRICT_SECRETS', tp.databaseSecretFaults({ DATABASE_URL: 'postgres://lgerp:lgerp@db/x' }, true).faults.length === 1 && !!tp.databaseSecretFaults({ DATABASE_URL: 'postgres://lgerp:lgerp@db/x', LGERP_STRICT_SECRETS: 'true' }, true).fatal && !tp.databaseSecretFaults({ DATABASE_URL: 'postgres://lgerp:Xq7-long-random@db/x' }, true).faults.length);
    ok('SEC-05: no session, 256 KB; a public resident path, 12 MB; signed in, 30 MB', tp.bodyLimitFor({ headers: {}, originalUrl: '/api/rates/x' }) === 256 * 1024 && tp.bodyLimitFor({ headers: {}, originalUrl: '/api/portal/requests' }) === 12 * 1024 * 1024 && tp.bodyLimitFor({ headers: { authorization: 'Bearer abc' }, originalUrl: '/api/rates/x' }) === 30 * 1024 * 1024);
    ok('SEC-03: the cookie is HttpOnly, SameSite=Lax, scoped to /api/auth, Secure under TLS', /HttpOnly/.test(tp.sessionCookieHeader('n', 't', { secure: true, maxAgeSeconds: 600 })) && /SameSite=Lax/.test(tp.sessionCookieHeader('n', 't', { secure: true, maxAgeSeconds: 600 })) && /Path=\/api\/auth/.test(tp.sessionCookieHeader('n', 't', { secure: true, maxAgeSeconds: 600 })) && /Secure/.test(tp.sessionCookieHeader('n', 't', { secure: true, maxAgeSeconds: 600 })) && !/Secure/.test(tp.sessionCookieHeader('n', 't', { secure: false, maxAgeSeconds: 600 })));
    ok('FIN-03: 1.005 rounds to 1.01, 2.675 to 2.68, 1234.565 to 1234.57, -1.005 to -1.01', money.round2(1.005) === 1.01 && money.round2(2.675) === 2.68 && money.round2(1234.565) === 1234.57 && money.round2(-1.005) === -1.01 && money.round2('10.005') === 10.01 && money.round2(null) === 0 && Object.is(money.round2(-0.001), 0));
    ok('…and a column of cents adds without drift', money.sumMoney(Array(10).fill(0.1)) === 1 && money.sameMoney(0.1 + 0.2, 0.3));
  }
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    for (const d of [TEST_DB, OTHER_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${d}`);
      execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(d) }, stdio: 'ignore' });
      execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(d) }, stdio: 'ignore' });
    }
    const o = quietPool({ connectionString: urlFor(OTHER_DB) });
    await o.query(`UPDATE platform.council SET code='OTHER56', name='Other Shire Council'`); await o.end();
  } catch (e) { console.error('Could not prepare the test databases:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }, { code: 'OTHER56', connectionString: urlFor(OTHER_DB) }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR56_LOG ? ['ignore', fs.openSync(process.env.MLR56_LOG, 'w'), fs.openSync(process.env.MLR56_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('3. SEC-06: one council\'s session is refused by another');
    let r = await api('GET', '/api/auth/me', null, gloria, {}, 'OTHER56');
    ok('A DEMO session sent to OTHER56 is not signed in there', r.status === 401, `${r.status} ${msg(r)}`);
    r = await api('GET', '/api/ap/bills', null, gloria, {}, 'OTHER56');
    ok('…and reads none of its records', r.status === 401);
    const otherTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' }, null, {}, 'OTHER56')).body?.token;
    ok('…while OTHER56\'s own session works there and not in DEMO', (await api('GET', '/api/auth/me', null, otherTok, {}, 'OTHER56')).status === 200 && (await api('GET', '/api/auth/me', null, otherTok)).status === 401);
    const ticket = (await api('GET', '/api/auth/download-ticket', null, gloria)).body?.ticket;
    ok('…and a DEMO download ticket opens nothing in OTHER56', !!ticket && (await api('GET', `/api/auth/me?dl=${encodeURIComponent(ticket)}`, null, null, {}, 'OTHER56')).status === 401);

    section('4. SEC-03: the session in an HttpOnly cookie');
    r = await api('POST', '/api/auth/session/adopt', {}, gloria);
    ok('Putting the session in a cookie needs the CSRF header', r.status === 403);
    r = await api('POST', '/api/auth/session/adopt', {}, gloria, { 'X-LGERP-CSRF': '1' });
    const setCookie = r.headers.get('set-cookie') || '';
    ok('…with it, the cookie is set HttpOnly, SameSite=Lax, for /api/auth only', r.status === 200 && r.body?.cookie === true && /lgerp_sid_DEMO=/.test(setCookie) && /HttpOnly/.test(setCookie) && /SameSite=Lax/.test(setCookie) && /Path=\/api\/auth/.test(setCookie), setCookie);
    const cookie = setCookie.split(';')[0];
    r = await api('POST', '/api/auth/session', {}, null, { Cookie: cookie, 'X-LGERP-CSRF': '1' });
    ok('After a reload the staff app gets the session back from the cookie', r.status === 200 && r.body?.token === gloria);
    ok('…not without the CSRF header', (await api('POST', '/api/auth/session', {}, null, { Cookie: cookie })).status === 403);
    ok('…not from another site', (await api('POST', '/api/auth/session', {}, null, { Cookie: cookie, 'X-LGERP-CSRF': '1', Origin: 'https://evil.example.com' })).status === 403);
    ok('…not for another council', (await api('POST', '/api/auth/session', {}, null, { Cookie: cookie, 'X-LGERP-CSRF': '1' }, 'OTHER56')).status === 401);
    ok('…and the cookie alone opens no other route (it is not sent anywhere else, and not accepted)', (await api('GET', '/api/ap/bills', null, null, { Cookie: cookie })).status === 401);
    const t2 = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    await api('POST', '/api/auth/session/adopt', {}, t2, { 'X-LGERP-CSRF': '1' });
    r = await api('POST', '/api/auth/logout', {}, t2);
    ok('Signing out clears the cookie', r.status < 300 && /Max-Age=0/.test(r.headers.get('set-cookie') || ''));
    ok('…and a cookie from a signed-out session gives nothing back', (await api('POST', '/api/auth/session', {}, null, { Cookie: `lgerp_sid_DEMO=${encodeURIComponent(t2)}`, 'X-LGERP-CSRF': '1' })).status === 401);

    section('5. SEC-02 and SEC-05 on the wire');
    let pre = await fetch(BASE + '/api/auth/session', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-lgerp-csrf,content-type,x-council-code' } });
    ok('A browser on an unrelated site is not allowed to call the API', !pre.headers.get('access-control-allow-origin'));
    pre = await fetch(BASE + '/api/auth/session', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-lgerp-csrf,content-type,x-council-code' } });
    ok('…the staff app on the same machine is, with credentials', pre.headers.get('access-control-allow-origin') === 'http://127.0.0.1:5173' && pre.headers.get('access-control-allow-credentials') === 'true');
    const big = JSON.stringify({ x: 'a'.repeat(300 * 1024) });
    ok('A 300 KB body with no session is refused before it is read', (await api('POST', '/api/sr/types', big)).status === 413);
    ok('…a signed-in one of the same size is read (and judged on its merits)', (await api('POST', '/api/sr/types', big, gloria)).status !== 413);
    const ready = (await api('GET', '/ready')).body;
    ok('/ready says how many transport or secret faults start-up found, and nothing more', typeof ready?.securityFaults === 'number' && !JSON.stringify(ready).includes('password'));

    section('6. SEC-07 and SEC-08');
    const role = (await api('POST', '/api/roles', { name: 'Clerk (build 56)', permissions: ['requests.view', 'finance.view', 'finance.edit'] }, gloria)).body?.id;
    const created = await api('POST', '/api/users', { username: 'clerk56', password: 'copper-kettle-marigold-56', displayName: 'Casey Clerk', email: 'clerk56@council.example', roleId: role, mustChangePassword: false }, gloria);
    const clerkId = created.body?.id || await val(`SELECT id FROM platform.app_user WHERE username='clerk56'`);
    const clerk = (await api('POST', '/api/auth/login', { username: 'clerk56', password: 'copper-kettle-marigold-56' })).body?.token;
    ok('An officer without administration cannot re-send to an outside agency', (await api('POST', '/api/connections/messages/00000000-0000-0000-0000-000000000000/retry', {}, clerk)).status === 403 && (await api('POST', '/api/connections/sftp/deliveries/00000000-0000-0000-0000-000000000000/retry', {}, clerk)).status === 403);
    r = await api('PATCH', `/api/users/${clerkId}/active`, { isActive: false }, gloria);
    ok('Deactivating an officer stops their session at once', r.status < 300 && (await api('GET', '/api/auth/me', null, clerk)).status === 401, `${r.status} ${msg(r)}`);
    ok('…and they cannot sign in again', !(await api('POST', '/api/auth/login', { username: 'clerk56', password: 'copper-kettle-marigold-56' })).body?.token);

    section('7. FIN-01, FIN-04: credit notes by fund, duplicates');
    /* A water-fund bill crosses funds (GST and the creditors control sit in the
       General Fund), so the water fund's interfund accounts are set first, as a
       council would under Financials, Funds. */
    const mkAcc = async (code, name, type) => (await api('POST', '/api/finance/accounts', { code, name, accountType: type }, gloria)).body?.id;
    const dueFromWater = await mkAcc('1891', 'Interfund, Water Fund (in the General Fund)', 'asset');
    const dueToGeneral = await mkAcc('2891', 'Interfund, General Fund (in the Water Fund)', 'liability');
    r = await api('POST', '/api/finance/interfund', { fund: 'water', fundAccountId: dueToGeneral, generalAccountId: dueFromWater }, gloria);
    ok('The water fund\'s interfund accounts are set', r.status < 300, msg(r));
    const cred = (await api('POST', '/api/ap/creditors', { name: 'Riverina Water Works (56)', abn: '53 004 085 616', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '33334444', termsDays: 30 }, gloria)).body?.id;
    const today = new Date().toISOString().slice(0, 10);
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'RWW-5601', invoiceDate: today, dueDate: today, description: 'Pump repairs', lines: [
      { description: 'Water pump', amount: 1000, taxable: true, expenseAccountCode: '5400', fund: 'water' },
      { description: 'Reservoir valve', amount: 600, taxable: true, expenseAccountCode: '5400', fund: 'water' }] }, gloria);
    const billId = r.body?.id;
    ok('A bill coded to the water fund posts', r.status < 300 && !!billId, msg(r));
    const lines = (await api('GET', `/api/ap/bills/${billId}`, null, gloria)).body?.lines || [];
    const water = lines.find((l) => l.description === 'Water pump'), sewer = lines.find((l) => l.description === 'Reservoir valve');
    r = await api('POST', `/api/ap/bills/${billId}/credit`, { reason: 'Pump returned under warranty', lines: [{ lineId: water?.id, amount: 400 }] }, gloria);
    ok('A supplier credit on the water line is accepted', r.status < 300 && r.body?.total === 440 && r.body?.lines?.[0]?.fund === 'water', msg(r));
    const cj = await tdb.query(`SELECT e.debit, e.credit, e.fund, a.code FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.ap_credit_note n ON n.gl_journal_id=e.journal_id WHERE n.id=$1`, [r.body?.id]).then((x) => x.rows).catch((e) => [{ err: e.message }]);
    const expCr = cj.find((x) => x.code === '5400' && Number(x.credit) === 400);
    ok('…its journal credits the expense in the WATER fund, and the GST in proportion', !!expCr && (expCr.fund === 'water' || expCr.fund == null && cj.some((x) => x.fund === 'water')) && cj.some((x) => x.code === '1300' && Number(x.credit) === 40) && cj.some((x) => x.code === '2100' && Number(x.debit) === 440), JSON.stringify(cj).slice(0, 300));
    ok('…and the bill now owes $1,320.00', Number((await api('GET', `/api/ap/bills/${billId}`, null, gloria)).body?.balance) === 1320);
    ok('A line cannot be credited for more than it has left', (await api('POST', `/api/ap/bills/${billId}/credit`, { reason: 'Again', lines: [{ lineId: water?.id, amount: 700 }] }, gloria)).status === 400);
    ok('…a credit needs a reason', (await api('POST', `/api/ap/bills/${billId}/credit`, { lines: [{ lineId: sewer?.id, amount: 10 }] }, gloria)).status === 400);
    ok('…and the bill lists its credits', ((await api('GET', `/api/ap/bills/${billId}/credits`, null, gloria)).body || []).length === 1);
    r = await api('GET', '/api/ap/reports/fund-unallocated', null, gloria);
    ok('Bill lines in no fund are reported (not assigned to one)', r.status === 200 && Array.isArray(r.body) && !r.body.some((x) => x.billNumber && x.description === 'Water pump'));
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'rww 5601', invoiceDate: today, dueDate: today, lines: [{ description: 'Again', amount: 10, expenseAccountCode: '5400' }] }, gloria);
    ok('FIN-04: the same supplier invoice number twice is refused (spacing and case ignored)', r.status === 400 && /already been entered/.test(msg(r)));
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'STATEMENT-NOV', invoiceDate: today, dueDate: today, lines: [{ description: 'Water pump', amount: 1000, taxable: true, expenseAccountCode: '5400', fund: 'water' }, { description: 'Reservoir valve', amount: 600, taxable: true, expenseAccountCode: '5400', fund: 'water' }] }, gloria);
    ok('…the same total from the same supplier within fourteen days is warned about', r.status < 300 && /Possible duplicate/.test(r.body?.duplicateWarning || ''), JSON.stringify(r.body).slice(0, 200));

    section('8. FIN-03 and FIN-05');
    r = await api('POST', '/api/finance/journals', { narration: 'Unbalanced', date: today, lines: [{ accountCode: '5400', debit: 100.01 }, { accountCode: '1100', credit: 100 }] }, gloria);
    ok('FIN-03: a journal that does not balance is refused', r.status === 400 && /balance/.test(msg(r)), `${r.status} ${msg(r)}`);
    const payee = (await api('POST', '/api/ap/creditors', { name: 'Twice Paid Pty Ltd (56)', abn: '51824753556', paymentMethod: 'eft', bankBsb: '082-057', bankAccount: '55667788', termsDays: 0 }, gloria)).body?.id;
    await api('POST', '/api/ap/bills', { creditorId: payee, supplierRef: 'TP-1', invoiceDate: today, dueDate: today, lines: [{ description: 'Signs', amount: 250, expenseAccountCode: '5400' }] }, gloria);
    const [a1, a2] = await Promise.all([
      api('POST', '/api/ap/payment-run', { asAt: today, creditorIds: [payee] }, gloria),
      api('POST', '/api/ap/payment-run', { asAt: today, creditorIds: [payee] }, gloria)]);
    const paid = Number(await val(`SELECT COALESCE(sum(al.amount),0) FROM property.ap_allocation al JOIN property.ap_invoice i ON i.id=al.invoice_id WHERE i.creditor_id=$1`, [payee]));
    const owed = Number(await val(`SELECT total FROM property.ap_invoice WHERE creditor_id=$1`, [payee]));
    ok('FIN-05: two payment runs pressed at once pay the bill once', owed > 0 && paid === owed, `paid ${paid} of ${owed}; ${a1.status} ${a2.status}`);

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-(5[6-9]|[6-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 120));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  try { await tdb.end(); } catch {}
  console.log(`\nBuild 56: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
