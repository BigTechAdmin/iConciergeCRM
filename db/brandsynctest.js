/* =============================================================================
 * brandsynctest.js: a colour saved in the Brand screen reaches the staff app and
 * the resident app, however they are served.
 *
 * Gloria Jean, 4 November 2026: "We tried to change the branding eg the colours
 * and it didn't change and across the staff and resident side."
 *
 * Both apps painted only from the colour their static server injected into the
 * page. That copy is only as good as the static server: one that cannot reach
 * the API, one started for another council code, or a host serving the built
 * files on its own never learned of the change. And the staff app sent every
 * call, the Brand screen's save among them, to the council coded DEMO whatever
 * council it was installed for. Now:
 *
 *   1. the staff app uses the council code it was started with;
 *   2. the staff app repaints the moment a colour is saved, and confirms its
 *      colour with the API after start and whenever its window comes back;
 *   3. the resident app confirms its colour with the API after start, remembers
 *      it on the device and repaints once when it differs.
 *
 * The apps were driven in a browser for this change, served both by serve.cjs
 * and by a plain static server; this suite guards the pieces that make that
 * work, and drives the API half for real.
 *
 * Routes this suite names:
 *   GET   /api/brand
 *   GET   /api/brand/logo
 *   PATCH /api/config/council-brand
 *   POST  /api/config/council-brand/logo
 *   DELETE /api/config/council-brand/logo
 *
 * Later the same day: the council's NAME and LOGO had the same gap. They came
 * only from /lgerp-config.js, so a copy hosted without serve.cjs (a supplier's
 * demo site, IIS, nginx) showed "iConciergeCRM" and no logo while its colour
 * was right. Sections 3 and 5 guard the fix: both apps take the name and the uploaded
 * logo from GET /api/brand as well, by the same key-by-key rule the static
 * servers use.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_brandsynctest';
const PORT = 4331;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const ROOT = path.join(__dirname, '..');
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };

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

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  section('1. The staff app');
  const webApi = read('apps/web/src/api.ts');
  ok('Staff calls go to the council the app was started for, not always DEMO',
    !/const COUNCIL\s*=\s*'DEMO';/.test(webApi) && /__LGERP__[^\n]*councilCode/.test(webApi));
  const branding = read('apps/web/src/branding.tsx');
  ok('The staff app can repaint itself in a new colour without a reload', /export function repaintBrand\(/.test(branding) && /export async function confirmBrandWithServer\(/.test(branding));
  const main = read('apps/web/src/main.tsx');
  ok('…and confirms its colour with the API after start and when its window comes back',
    /confirmBrandWithServer\(api\.councilBrand[,)]/.test(main) && /visibilitychange/.test(main));
  ok('The Brand screen repaints the moment a colour is saved', /repaintBrand\(b\.set \? b\.colour : null\)/.test(read('apps/web/src/CouncilIdentity.tsx')));
  const webDist = path.join(ROOT, 'apps/web/dist/assets');
  const webBundle = fs.existsSync(webDist) ? fs.readdirSync(webDist).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(webDist, f), 'utf8')).join('\n') : '';
  ok('The shipped staff build carries it', webBundle.includes('/api/brand') && webBundle.includes('visibilitychange'));

  section('2. The resident app');
  for (const tree of ['apps/mobile', 'apps/MobileApp']) {
    const sync = read(`${tree}/src/startup/brandSync.web.ts`);
    ok(`${tree}: the app asks the API for its colour once it is up`, /\/api\/brand/.test(sync) && /X-Council-Code/.test(sync));
    ok(`${tree}: …remembers the answer on the device, and repaints at most once per colour`, /lgerp\.brand\./.test(sync) && /lgerp\.brand\.repainted/.test(sync));
    ok(`${tree}: …compares the corrected colour, the one the static server injects, so the two cannot disagree forever`, /b\.set \? String\(b\.colour\)/.test(sync));
    ok(`${tree}: the remembered colour is what the app starts in`, /rememberedBrand\(resolveCouncil/.test(read(`${tree}/src/apiBase.ts`)));
    ok(`${tree}: the check runs when the app starts`, /confirmBrand\(\)/.test(read(`${tree}/src/startup/Bootstrap.web.tsx`)));
  }
  const mDist = path.join(ROOT, 'apps/mobile/dist/_expo/static/js/web');
  const mBundle = fs.existsSync(mDist) ? fs.readdirSync(mDist).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(mDist, f), 'utf8')).join('\n') : '';
  ok('The shipped resident build carries it', mBundle.includes('lgerp.brand.repainted'));

  section('3. The council name and logo, on a host with no serve.cjs');
  ok('Staff app: the name, short name and logo come from the API answer too, key by key',
    /export function applyServerIdentity\(/.test(branding) && /applyServerIdentity\(b, apiBase\)/.test(branding)
    && /b\.councilName\.trim\(\) !== 'Council'/.test(branding));
  ok('…the API value wins over the injected one, which wins over the product name',
    /const name = api\.name \|\| \(cfg\.councilName \|\| ''\)\.trim\(\) \|\| PRODUCT_NAME;/.test(branding)
    && /const logoUrl = safeLogo\(api\.logoUrl\) \|\| safeLogo\(cfg\.logo\);/.test(branding));
  ok('…an uploaded logo is made absolute against the API address, as serve.cjs does',
    /String\(apiBase \|\| ''\)\.replace\(/.test(branding) && /confirmBrandWithServer\(api\.councilBrand, apiBaseUrl\(\)\)/.test(main));
  ok('…remembered on this browser so the next visit paints it first', /lgerp\.identity\./.test(branding) && /identity: CouncilIdentityView = resolveIdentity\(remembered\(\)\)/.test(branding));
  ok('…and only http(s) or a path on this site ever reaches an attribute', /function safeLogo\(/.test(branding) && !/javascript:/.test(branding.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
  const loginSrc = read('apps/web/src/Login.tsx'), appSrc = read('apps/web/src/App.tsx');
  ok('The sign-in panel and the menu re-render when the answer arrives',
    /useCouncilIdentity\(\)/.test(loginSrc) && /\{councilId\.name\}/.test(loginSrc) && /useCouncilIdentity\(\)\.shortName/.test(appSrc)
    && !/COUNCIL_NAME|COUNCIL_SHORT_NAME|LOGO_URL/.test(loginSrc + appSrc));
  ok('The browser tab follows it as well', /startTitleSync\(\(\) => councilIdentity\(\)\.name\)/.test(main) && /typeof baseOf === 'function'/.test(read('apps/web/src/a11y.ts')));
  ok('The shipped staff build carries it', webBundle.includes('lgerp.identity.'));
  for (const tree of ['apps/mobile', 'apps/MobileApp']) {
    const sync = read(`${tree}/src/startup/brandSync.web.ts`), base = read(`${tree}/src/apiBase.ts`);
    ok(`${tree}: the resident app remembers the council's name and uploaded logo with its colour`,
      /remember\.name = name/.test(sync) && /remember\.logo = logo/.test(sync) && /!== 'Council'/.test(sync));
    ok(`${tree}: …starts in them, ahead of whatever was injected`,
      /if \(r && r\.name\) return r\.name;/.test(base) && /if \(r && r\.logo\) return r\.logo;/.test(base));
    ok(`${tree}: …and repaints once when the name or logo differs, never in a loop`,
      /sameName/.test(sync) && /sameLogo/.test(sync) && /const mark = \[want, name, logo\]/.test(sync));
  }
  ok('The shipped resident build carries it', /\.name=\w+\),\w+&&\(\w+\.logo=\w+\)/.test(mBundle) || (mBundle.includes('remember.name') && mBundle.includes('remember.logo')));

  section('3b. Status labels in the resident app read at 4.5:1 on their own fill');
  // axe, 4 November 2026: the warning amber was 4.44:1 and the danger red
  // 4.47:1 on the pale fill of a StatusPill (Orders and notices, My invoices).
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const tintOf = (h) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * 0x22 / 255 + 255 * (1 - 0x22 / 255)).toString(16).padStart(2, '0')).join('');
  const darken = (h) => { let t = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const bg = tintOf(h); const hex = () => '#' + t.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''); for (let i = 0; i < 20 && ratio(hex(), bg) < 4.6; i++) t = t.map((v) => v * 0.92); return hex(); };
  for (const tree of ['apps/mobile', 'apps/MobileApp']) {
    const ui = read(`${tree}/src/components/ui.tsx`);
    ok(`${tree}: a status label darkens its text until it reads on its own fill`, /function pillText\(c: string\)/.test(ui) && /contrast\(t, tint\) < 4\.6/.test(ui) && /color: pillText\(c\)/.test(ui));
  }
  const theme = read('apps/mobile/src/theme.ts');
  for (const k of ['warn', 'danger', 'success']) {
    // Since the council theme the defaults live in theme.defaults.json.
    const defaults = JSON.parse(read('apps/mobile/src/theme.defaults.json'));
    const hex = (theme.match(new RegExp(`\\b${k}: '(#[0-9a-fA-F]{6})'`)) || [])[1] || defaults.colors?.[k];
    ok(`The ${k} label reads at 4.5:1 or better on its fill once darkened`, !!hex && ratio(darken(hex), tintOf(hex)) >= 4.5, hex ? `${hex} ${ratio(hex, tintOf(hex)).toFixed(2)} → ${ratio(darken(hex), tintOf(hex)).toFixed(2)}` : 'not found');
  }

  section('4. The API answers with the colour just saved');
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  try {
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const before = await api('GET', '/api/brand');
    ok('Before anything is chosen, the API says no colour is set', before.status === 200 && before.body?.set === false);
    const saved = await api('PATCH', '/api/config/council-brand', { colour: '#7a1f5c' }, tok);
    ok('Staff save a colour', saved.status < 300 && saved.body?.colour === '#7a1f5c', `HTTP ${saved.status}`);
    const after = await api('GET', '/api/brand');
    ok('…and the very next read, the one both apps now make, has it: no half minute to wait', after.body?.set === true && after.body.colour === '#7a1f5c');
    ok('The brand is readable before anybody signs in, so the sign-in screens follow it too', (await fetch(BASE + '/api/brand', { headers: { 'X-Council-Code': 'DEMO' } })).status === 200);
    await api('PATCH', '/api/config/council-brand', { colour: '' }, tok);
    ok('Clearing it goes back to no colour of the council\'s own', (await api('GET', '/api/brand')).body?.set === false);

    section('5. The name and logo the apps now read from the API');
    const named = await api('GET', '/api/brand');
    ok('The council\'s own name is in the answer the apps read, not a placeholder',
      typeof named.body?.councilName === 'string' && named.body.councilName.length > 0 && named.body.councilName !== 'Council', named.body?.councilName);
    // A 1x1 PNG.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const upl = await api('POST', '/api/config/council-brand/logo', { fileName: 'crest.png', dataBase64: png }, tok);
    ok('Staff upload a logo', upl.status < 300, `HTTP ${upl.status}`);
    const withLogo = await api('GET', '/api/brand');
    const lu = withLogo.body?.logoUrl;
    ok('…and the answer names where it is served, version-stamped', typeof lu === 'string' && /^\/api\/brand\/logo\?v=/.test(lu), lu);
    const bytes = lu ? await fetch(BASE + lu, { headers: { 'X-Council-Code': 'DEMO' } }) : null;
    ok('…and an app that makes it absolute against the API gets the picture, signed out', !!bytes && bytes.status === 200 && /^image\/png/.test(bytes.headers.get('content-type') || ''));
    await api('DELETE', '/api/config/council-brand/logo', null, tok);
    ok('Removing it takes it out of the answer, so the apps go back to no logo', (await api('GET', '/api/brand')).body?.logoUrl == null);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  BRAND SYNC RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
