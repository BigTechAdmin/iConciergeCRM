/* =============================================================================
 * THE THEME VISUAL REGRESSION SUITE (Styling Migration R5).
 *
 * Renders a fixed set of reference screens in BOTH apps twice, once wearing the
 * theme that is live now and once wearing the candidate version, compares them
 * pixel by pixel, and attaches the result to the version in the theme editor,
 * where the approver accepts or rejects each difference. A version cannot be
 * approved without it.
 *
 *   node db/theme-regression.mjs --version <theme version id>
 *        [--api http://localhost:3000] [--web http://localhost:5173]
 *        [--resident http://localhost:8081] [--council DEMO]
 *        [--user gloria --password ...]                 (staff, admin.config)
 *        [--resident-email ... --resident-password ...] (a test resident)
 *        [--out shots/theme-regression]
 *
 * Run it against the TEST environment (Start-Test.bat), which is a copy of
 * production. Playwright is BTC's test-time tool and is not part of the
 * council install; it is found in /opt/node-tools or the usual node paths.
 *
 * Both renders come from the same build and the same data: only the theme
 * differs, because the theme request is answered by this script. So any
 * changed pixel is the theme's doing.
 * ===========================================================================*/
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  for (const p of ['playwright', '/opt/node-tools/node_modules/playwright', '/opt/node-tools/node_modules/playwright-core']) {
    try { return require(p); } catch { /* try the next */ }
  }
  console.error('Playwright is not installed on this machine. It is BTC\'s test tool: npm install playwright in a scratch folder, or run this where it is installed.');
  process.exit(2);
}
const { chromium } = loadPlaywright();

const args = process.argv.slice(2);
const arg = (k, d = null) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const VERSION = arg('version');
const API = arg('api', 'http://localhost:3000').replace(/\/+$/, '');
const WEB = arg('web', 'http://localhost:5173').replace(/\/+$/, '');
const RES = arg('resident', 'http://localhost:8081').replace(/\/+$/, '');
const COUNCIL = arg('council', 'DEMO');
const USER = arg('user', 'gloria');
const PASS = arg('password', 'lgerp');
const REMAIL = arg('resident-email');
const RPASS = arg('resident-password');
const OUT = arg('out', path.join(process.cwd(), 'shots', 'theme-regression'));
const NO_ATTACH = args.includes('--no-attach');
if (!VERSION) { console.error('Say which version: --version <id> (the theme editor shows it).'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const H = { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL };
async function call(method, p, body, tok) {
  const r = await fetch(API + p, { method, headers: { ...H, ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ }
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j?.message || t.slice(0, 200)}`);
  return j;
}

const login = await call('POST', '/api/auth/login', { username: USER, password: PASS });
const token = login?.token;
if (!token) { console.error('Staff sign-in failed (a second factor is not supported by this script: use a test account without one).'); process.exit(2); }
const candidate = await call('GET', `/api/theme/admin/versions/${VERSION}`, null, token);
const versions = (await call('GET', '/api/theme/admin/versions', null, token)).versions;
const live = versions.find((v) => v.stage === 'published');
const baseTokens = live?.tokens || { staff: {}, resident: {} };
const candTokens = candidate.tokens || { staff: {}, resident: {} };
console.log(`Comparing ${candidate.version ? `version ${candidate.version}` : 'the candidate'} (${candidate.stage}) with ${live ? `version ${live.version}` : 'the shipped defaults'}.`);

const browser = await chromium.launch();

/** Every request for the theme is answered with the document under test. */
async function themed(ctx, tokens) {
  await ctx.route('**/api/theme', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ schemaVersion: 1, version: 0, id: 'regression', staff: tokens.staff || {} }) }));
  await ctx.route('**/api/portal/theme*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ schemaVersion: 1, version: 0, id: 'regression', resident: tokens.resident || {} }) }));
}

/* Reached through the menu, the way an officer reaches them: the app opens
   on Home whatever address it is given. */
const STAFF_SCREENS = [
  { name: 'Shell and navigation', menu: [] },
  { name: 'A register (fees)', menu: ['Fees & Charges', 'Fees'] },
  { name: 'A record (first fee)', menu: ['Fees & Charges', 'Fees'], openFirst: true },
  { name: 'A form (Council Identity)', menu: ['Administration', 'Council Identity'] },
  { name: 'The theme editor', menu: ['Administration', 'Council Identity'], tab: 'Appearance' },
  { name: 'A print view (fees register)', menu: ['Fees & Charges', 'Fees'], print: true },
];
async function shootStaff(tokens, tag) {
  const ctx = await browser.newContext({ viewport: { width: 1240, height: 900 } });
  await themed(ctx, tokens);
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = Object.assign({}, window.__LGERP__ || {}, { apiUrl: u }); }, API);
  const out = [];
  for (const s of STAFF_SCREENS) {
    await page.goto(WEB + '/', { waitUntil: 'networkidle' });
    if (await page.locator('input[type="password"]').count()) {
      const inputs = page.locator('input:visible');
      await inputs.nth(0).fill(USER); await inputs.nth(1).fill(PASS);
      await page.getByText('Sign in', { exact: true }).first().click();
      await page.waitForTimeout(2500);
    }
    try {
      // A menu group remembers whether it is open; only open it if its item is not showing.
      for (let i = 0; i < s.menu.length; i++) {
        const nav = page.locator('#lg-sidebar');
        const next = s.menu[i + 1];
        if (next && await nav.getByText(next, { exact: true }).first().isVisible().catch(() => false)) continue;
        await nav.getByText(s.menu[i], { exact: true }).first().click({ timeout: 5000 }); await page.waitForTimeout(900);
      }
      await page.waitForTimeout(1500);
      if (s.tab) { await page.getByRole('tab', { name: s.tab }).click({ timeout: 4000 }); await page.waitForTimeout(1500); }
      if (s.openFirst) {
        const open = page.locator('button.lg-rowopen');
        if (await open.count()) await open.first().click({ timeout: 4000 });
        else await page.locator('#lg-main tbody tr').first().click({ timeout: 4000 });
        await page.waitForTimeout(1500);
      }
    } catch (e) { console.log(`  ${s.name}: could not be reached (${String(e.message).split('\n')[0]}); compared as it stands.`); }
    if (s.print) await page.emulateMedia({ media: 'print' });
    const file = path.join(OUT, `staff-${slug(s.name)}-${tag}.png`);
    await page.screenshot({ path: file, fullPage: false });
    if (s.print) await page.emulateMedia({ media: 'screen' });
    out.push({ app: 'staff', name: s.name, file });
  }
  await ctx.close();
  return out;
}

const RES_SCREENS = [
  { name: 'Sign in', before: true },
  { name: 'Home' },
  { name: 'My Account', tile: 'My Account' },
  { name: 'My Properties', tile: 'My Properties' },
  { name: 'Service Requests list', tile: 'Service Requests' },
  { name: 'Service Request detail', tile: 'Service Requests', then: 'first' },
  { name: 'Lodge a request', tile: 'Service Requests', then: 'Create a Request' },
];
async function shootResident(tokens, tag) {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await themed(ctx, tokens);
  const page = await ctx.newPage();
  const out = [];
  const home = async () => { await page.goto(RES + '/', { waitUntil: 'networkidle' }); await page.waitForTimeout(1800); };
  await home();
  out.push({ app: 'resident', name: 'Sign in', file: await snap(page, 'resident', 'Sign in', tag) });
  if (!REMAIL || !RPASS) { console.log('No --resident-email/--resident-password: only the resident sign-in screen is compared.'); await ctx.close(); return out; }
  const inputs = page.locator('input:visible');
  await inputs.nth(0).fill(REMAIL); await inputs.nth(1).fill(RPASS);
  await page.getByText('Sign in', { exact: true }).first().click();
  await page.waitForTimeout(3000);
  for (const s of RES_SCREENS.slice(1)) {
    await home();
    try {
      // The home screen's tiles are buttons named after the screen they open.
      if (s.tile) await page.getByRole('button', { name: new RegExp('^' + s.tile + '\\b') }).first().click({ timeout: 8000 });
      await page.waitForTimeout(1500);
      if (s.then === 'first') {
        // The first request in the list. The test resident needs at least one.
        const row = page.getByRole('button', { name: /^(Request|SR|[A-Z]{2,4}-?\d)/ }).first();
        if (!(await row.count())) console.log('  Service Request detail: the test resident has no request yet; lodge one so this screen is compared.');
        else await row.click({ timeout: 3000 });
      }
      else if (s.then) await page.getByText(s.then, { exact: false }).first().click();
      await page.waitForTimeout(1500);
    } catch (e) { console.log(`  ${s.name}: could not be reached (${String(e.message).split('\n')[0]}); compared as it stands.`); }
    out.push({ app: 'resident', name: s.name, file: await snap(page, 'resident', s.name, tag) });
  }
  await ctx.close();
  return out;
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
async function snap(page, app, name, tag) { const f = path.join(OUT, `${app}-${slug(name)}-${tag}.png`); await page.screenshot({ path: f }); return f; }

/** Compare two PNGs in the browser (no image library needed) and draw the differences in red. */
async function compare(a, b) {
  const page = await browser.newPage();
  const res = await page.evaluate(async ([da, db]) => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const [ia, ib] = await Promise.all([load(da), load(db)]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const ca = document.createElement('canvas'); ca.width = w; ca.height = h; const xa = ca.getContext('2d'); xa.drawImage(ia, 0, 0);
    const cb = document.createElement('canvas'); cb.width = w; cb.height = h; const xb = cb.getContext('2d'); xb.drawImage(ib, 0, 0);
    const pa = xa.getImageData(0, 0, w, h), pb = xb.getImageData(0, 0, w, h);
    const out = xb.getImageData(0, 0, w, h);
    let n = 0;
    for (let i = 0; i < pa.data.length; i += 4) {
      const d = Math.abs(pa.data[i] - pb.data[i]) + Math.abs(pa.data[i + 1] - pb.data[i + 1]) + Math.abs(pa.data[i + 2] - pb.data[i + 2]);
      if (d > 24) { n++; out.data[i] = 255; out.data[i + 1] = 0; out.data[i + 2] = 0; out.data[i + 3] = 255; }
      else { out.data[i + 3] = 90; }
    }
    xb.putImageData(out, 0, 0);
    return { changed: n, total: w * h, image: n ? cb.toDataURL('image/png') : null };
  }, [`data:image/png;base64,${fs.readFileSync(a).toString('base64')}`, `data:image/png;base64,${fs.readFileSync(b).toString('base64')}`]);
  await page.close();
  return res;
}

const base = [...await shootStaff(baseTokens, 'live'), ...await shootResident(baseTokens, 'live')];
const cand = [...await shootStaff(candTokens, 'candidate'), ...await shootResident(candTokens, 'candidate')];
const screens = [];
for (const b of base) {
  const c = cand.find((x) => x.app === b.app && x.name === b.name);
  if (!c) continue;
  const r = await compare(b.file, c.file);
  screens.push({ app: b.app, name: b.name, changedPixels: r.changed, changedPercent: Math.round((r.changed / r.total) * 10000) / 100, image: r.image });
  console.log(`  ${b.app === 'staff' ? 'Staff   ' : 'Resident'} ${b.name}: ${r.changed ? `${Math.round((r.changed / r.total) * 10000) / 100}% changed` : 'no change'}`);
}
await browser.close();
fs.writeFileSync(path.join(OUT, `report-${VERSION}.json`), JSON.stringify({ version: VERSION, screens: screens.map(({ image, ...s }) => s) }, null, 2));
if (!NO_ATTACH) {
  if (candidate.stage !== 'in_test') console.log(`The version is ${candidate.stage}, not in test, so the report was saved but not attached.`);
  else { await call('POST', `/api/theme/admin/versions/${VERSION}/regression`, { baseline: live ? `version ${live.version}` : 'shipped defaults', screens }, token); console.log('Attached to the version in the theme editor.'); }
}
