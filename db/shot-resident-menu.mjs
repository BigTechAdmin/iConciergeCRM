/* THE WHOLE CLAIM, IN A REAL BROWSER.
 *
 * WHY THIS EXISTS. The claim this delivery makes is "a council can rename a
 * part of the resident app, move it, and add one of their own published forms,
 * and residents see it without the app being rebuilt or reinstalled". Every
 * piece of that is asserted by db/residentnavtest.js at the API, and none of it
 * answers the question that matters: DOES THE APP DRAW IT. A source read cannot
 * answer that either — the composition happens at render time, in a provider, a
 * section grouping and a drawer, across three files.
 *
 * So this runs the EXPORTED resident PWA — the very apps/mobile/dist that goes
 * into the zip and that Start-Resident-App.bat serves — against a real API with
 * a council that has composed its own menu, and looks at what a resident sees.
 *
 * It asserts, at the fold and in the drawer:
 *   1. a renamed built-in module shows the council's words and NOT the app's,
 *      in both places, which is the drift this product has had once before;
 *   2. a published form the council placed on the home screen is on the home
 *      screen, under their own heading, with their own line underneath;
 *   3. a module the council switched off is still gone, even though a menu
 *      entry names it — presentation may not re-open a door;
 *   4. and the app falls back to its OWN wording when the menu endpoint fails,
 *      which is the state every council that never opens the Navigation screen
 *      is in for ever.
 *
 * It also captures the fold and the full page, before and after, because the
 * one thing a number cannot tell you is whether the result looks like a council
 * app or like a half-composed menu.
 *
 * Usage:  DATABASE_URL=… node shot-resident-menu.mjs [suffix]
 */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_resident_menu';
const API_PORT = 3128, WEB_PORT = 4198;
const TAG = process.argv[2] || 'now';
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fails = 0, passes = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`  ✓  ${name}`); }
  else { fails++; console.log(`  ✗  ${name}${detail ? '   ' + detail : ''}`); }
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}

let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

const H = (tok) => ({ 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) });
async function call(method, p, body, tok) {
  const r = await fetch(`http://127.0.0.1:${API_PORT}${p}`, { method, headers: H(tok), body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}

(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('apps/mobile/dist is not exported. Run the expo export first.');
    process.exit(2);
  }
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  // ---- A council that has composed its own menu ---------------------------
  const staff = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  if (!staff) { console.error('staff sign-in failed'); await cleanup(); process.exit(2); }
  const reg = await call('POST', '/api/portal/register', { email: 'menushot@example.com', password: 'secret-tin-roof-9' });
  if (!reg.body?.token) { console.error('resident registration failed:', reg.raw); await cleanup(); process.exit(2); }

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, council: 'DEMO' }; }, `http://127.0.0.1:${API_PORT}`);

  const signIn = async () => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
    await sleep(1500);
    const inputs = page.locator('input');
    await inputs.nth(0).fill('menushot@example.com');
    await inputs.nth(1).fill('secret-tin-roof-9');
    await page.getByText('Sign in', { exact: true }).first().click();
    await sleep(3000);
    await page.waitForLoadState('networkidle');
    await waitForHome();
  };
  /* FOLD AND FOOT, rather than fold and "full page". The resident app scrolls
     inside a ScrollView rather than the document, so a fullPage screenshot is
     the viewport again and shows nothing below it — which is exactly where a
     council's own section lands. So the second capture scrolls the app's own
     scroller to the bottom first. */
  const shoot = async (name) => {
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find((n) => n.scrollHeight > n.clientHeight + 40
        && getComputedStyle(n).overflowY !== 'visible');
      if (el) el.scrollTop = 0;
    });
    await sleep(400);
    await page.screenshot({ path: path.join(OUT, `resmenu-${TAG}-${name}-fold.png`) });
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find((n) => n.scrollHeight > n.clientHeight + 40
        && getComputedStyle(n).overflowY !== 'visible');
      if (el) el.scrollTop = el.scrollHeight;
    });
    await sleep(600);
    await page.screenshot({ path: path.join(OUT, `resmenu-${TAG}-${name}-foot.png`) });
  };
  const bodyText = () => page.evaluate(() => document.body.innerText);
  const openDrawer = async (p = page) => {
    await p.getByRole('button', { name: 'Open the menu', exact: true }).first().click();
    await sleep(1200);
  };
  const closeDrawer = async (p = page) => { await p.keyboard.press('Escape'); await sleep(800); };

  /* MENU ENTRIES ARE COUNTED BY ROLE AND EXACT NAME, not looked for in the page
     text, and the reason is worth recording: the drawer's own footer reads
     "Powered by iConcierge CRM", so a text search for "Concierge" found the
     footer and reported that the app's shipped wording was still on the menu
     after the council had replaced it. The first version of this harness failed
     on that and the app was right. */
  const menuItem = (name, p = page) => p.getByRole('menuitem', { name, exact: true }).filter({ visible: true }).count();

  /* THE SESSION HAS TO BE BACK BEFORE ANYTHING IS MEASURED.
     A reload is this harness's stand-in for the resident foregrounding the app,
     and the saved session is restored asynchronously from localStorage after the
     first paint — so a fixed sleep measured the sign-in screen and reported the
     council's label as missing. Wait for the home screen by name instead, and
     say so plainly if it never arrives rather than failing six assertions about
     a screen that was not there. */
  const waitForHome = async (p = page) => {
    try {
      await p.getByRole('header', { name: 'Home', exact: true }).first().waitFor({ timeout: 25000 });
    } catch {
      try {
        await p.waitForFunction(() => /MY SERVICES/i.test(document.body.innerText), null, { timeout: 25000 });
      } catch (e) {
        const t = await p.evaluate(() => document.body.innerText).catch(() => '(no body)');
        console.log('  ‼  the home screen never arrived. What was on it:\n' + t.slice(0, 600));
        throw e;
      }
    }
    await sleep(1200);
  };

  // =======================================================================
  console.log('\n1. THE APP AS SHIPPED — the state every council starts in');
  await signIn();
  let text = await bodyText();
  ok('The home screen draws, signed in', /Home|My Services/i.test(text), text.slice(0, 200));
  ok('…with the app\'s own wording for Concierge', text.includes('Concierge'), 'looked for "Concierge"');
  ok('…and its own three headings', /MY SERVICES/i.test(text) && /MY BOOKINGS/i.test(text) && /MY DETAILS/i.test(text));
  await shoot('shipped-home');
  await openDrawer();
  ok('The drawer draws the app\'s own wording too', (await menuItem('Concierge')) === 1);
  await shoot('shipped-menu');
  await closeDrawer();
  /* THE SESSION HAS TO SURVIVE A RELOAD, or none of the rest of this means
     anything: a resident does not sign in again because their council renamed a
     menu entry. This is also the assertion that found the defect in
     util/storage.ts — in the exported PWA this list held one key, the
     install-prompt counter, and no session token at all. */
  const stored = await page.evaluate(() => { try { return Object.keys(localStorage); } catch { return []; } });
  ok('The signed-in session is actually persisted by the EXPORTED build, so a reload is not a sign-out',
    stored.includes('lgerp.portal.token'), JSON.stringify(stored));
  page.on('pageerror', (e) => console.log('  ‼  page error:', String(e.message).slice(0, 300)));

  // =======================================================================
  console.log('\n2. THE COUNCIL RENAMES, MOVES AND ADDS — with no new app');
  await call('POST', '/api/meta/nav', {
    audience: 'resident', section: 'My Services', label: 'Book time with an officer',
    subLabel: 'See someone at the counter about your rates',
    targetType: 'module', targetKey: 'appointments', sortOrder: 1, isActive: true,
  }, staff);
  await call('POST', '/api/meta/nav', {
    audience: 'resident', section: 'Tell us', label: 'Report a complaint',
    subLabel: 'Something we got wrong', targetType: 'screen', targetKey: 'resident_complaint',
    sortOrder: 10, showOnHome: true, isActive: true,
  }, staff);

  /* RELOADED RATHER THAN RE-SIGNED-IN, because that is the honest test: a
     resident does not sign in again when a council changes a label, and the
     whole point of reading the menu on foreground is that they do not have to.
     A reload is the web build's foreground. */
  await page.reload({ waitUntil: 'networkidle' });
  await waitForHome();
  text = await bodyText();
  ok('The resident now reads the COUNCIL\'S words for that part of the app',
    text.includes('Book time with an officer'), text.slice(0, 300));
  ok('…and the app\'s own word for it is gone, rather than both being on the screen',
    !text.includes('Concierge'), 'looked for "Concierge" and should not find it');
  ok('…with the line the council typed underneath it',
    text.includes('See someone at the counter about your rates'));
  ok('The council\'s own form is a tile on the home screen',
    text.includes('Report a complaint'), text.slice(0, 300));
  ok('…under the heading the council invented for it, which did not exist in the app',
    /TELL US/i.test(text), 'looked for a "TELL US" heading');
  ok('…and the app\'s own three headings are still in their own order above it',
    text.indexOf('MY SERVICES') < text.indexOf('TELL US'));
  await shoot('composed-home');

  await openDrawer();
  ok('The DRAWER says the same thing as the home screen — the one drift this product has had before',
    (await menuItem('Book time with an officer')) === 1 && (await menuItem('Concierge')) === 0);
  ok('…and carries the council\'s own form too', (await menuItem('Report a complaint')) === 1);
  await shoot('composed-menu');
  await closeDrawer();

  // =======================================================================
  console.log('\n3. AND A MENU STILL CANNOT RE-OPEN A DOOR A SWITCH CLOSED');
  const ov = (await call('GET', '/api/config/modules', null, staff)).body || {};
  const resident = {}; for (const m of (ov.resident || [])) resident[m.key] = m.switchedOn;
  const staffM = {}; for (const m of (ov.staff || [])) staffM[m.key] = m.switchedOn;
  await call('PATCH', '/api/config/modules', { staff: staffM, resident: { ...resident, appointments: false } }, staff);
  await page.reload({ waitUntil: 'networkidle' });
  await waitForHome();
  text = await bodyText();
  ok('The council\'s relabelled entry goes when the module is switched off, even though the entry is still on file',
    !text.includes('Book time with an officer'), text.slice(0, 300));
  await openDrawer();
  ok('…in the drawer as well as on the home screen', (await menuItem('Book time with an officer')) === 0);
  await closeDrawer();
  await call('PATCH', '/api/config/modules', { staff: staffM, resident }, staff);

  // =======================================================================
  console.log('\n4. AND WHEN THE MENU CANNOT BE READ, THE APP IS THE APP');
  /* The state of every council that never opens the Navigation screen, and of
     every resident in a tunnel. A half-composed menu would be the worst
     outcome of the three. */
  /* A CONTEXT OF ITS OWN, not just a new tab. The session now persists in
     localStorage (which is what the fix to util/storage.ts restored), so a
     second tab in the same context is already signed in and never meets the
     sign-in form. */
  const freshCtx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
  const fresh = await freshCtx.newPage();
  await fresh.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, council: 'DEMO' }; }, `http://127.0.0.1:${API_PORT}`);
  await fresh.route('**/api/portal/nav', (route) => route.fulfill({ status: 500, body: '{"message":"no"}', contentType: 'application/json' }));
  await fresh.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(1500);
  const fi = fresh.locator('input');
  await fi.nth(0).fill('menushot@example.com');
  await fi.nth(1).fill('secret-tin-roof-9');
  await fresh.getByText('Sign in', { exact: true }).first().click();
  await waitForHome(fresh);
  const ft = await fresh.evaluate(() => document.body.innerText);
  ok('With the menu endpoint refusing, the resident gets the app exactly as it ships',
    ft.includes('Concierge') && !ft.includes('Book time with an officer'), ft.slice(0, 300));
  ok('…and nothing of the council\'s half-composed arrangement leaks into it',
    !/TELL US/i.test(ft) && !ft.includes('Report a complaint'));
  await fresh.screenshot({ path: path.join(OUT, `resmenu-${TAG}-fallback-full.png`), fullPage: true });

  await browser.close();
  await cleanup();
  console.log(`\nresident menu in a browser: ${passes} passed, ${fails} failed.`);
  console.log(`Screenshots in shots/ as resmenu-${TAG}-*.png`);
  process.exit(fails ? 1 : 0);
})().catch(async (e) => { console.error('Resident menu harness failed:', e.message, '\n', e.stack); try { await cleanup(); } catch {} process.exit(1); });
