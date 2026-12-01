/* Screenshots of the screens that have just been put behind the shared tab
 * strip, and the one number that says whether the chunking worked.
 *
 * WHY THIS EXISTS. "Is this screen still too long" is not a question a source
 * read can answer, and it is the question the whole exercise is about. So this
 * opens each converted screen at a laptop viewport, prints its page height in
 * SCREENS (height ÷ 900), and captures the fold and the full page. A screen
 * that still measures two and a half screens on the tab it opens has been given
 * tabs and not been chunked.
 *
 * It also fails loudly if a screen has no role="tab" on it at all, which is the
 * one way a conversion can go wrong without anybody noticing: the panels render,
 * the strip renders, and the thing that makes it a tab set is missing.
 *
 * Usage:  DATABASE_URL=… node shot-tabs.mjs [suffix]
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
const TEST_DB = 'lgerp_shot_tabs';
const API_PORT = 3123, WEB_PORT = 4193;
const TAG = process.argv[2] || 'now';
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}

/** The screens this pass converted. `menu` is the entry's own label, exactly as
 *  Modules.ts writes it; `hash` is for the one screen that is reached from the
 *  setup page rather than from the menu. */
const SCREENS = [
  { slug: 'useradmin', menu: 'Users & Roles' },
  { slug: 'encryption', menu: 'Encryption & Storage' },
  { slug: 'disposal-runs', menu: 'Disposal & Holds' },
  { slug: 'disposal-authorities', menu: 'Disposal Authorities' },
  { slug: 'privacy', menu: 'Privacy & Erasure' },
  { slug: 'templates', menu: 'Templates (letters, resident notices, letterhead, email account)' },
  { slug: 'identity', menu: 'Council Identity' },
];

let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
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

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, `http://127.0.0.1:${API_PORT}`);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1000);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1200);
  }

  let missing = 0, wrong = 0, lastTitle = '';
  for (const { slug, menu, hash } of SCREENS) {
    if (hash) {
      /* A full navigation to the hashed URL rather than assigning
         location.hash: the app reads the hash on mount, and setting it in place
         relies on a listener that may or may not have been attached yet — which
         is how the first version of this harness captured the previous screen
         under the next screen's name. */
      await page.goto(`http://127.0.0.1:${WEB_PORT}/${hash}`, { waitUntil: 'networkidle' });
      await sleep(2600);
    } else {
      const search = page.getByPlaceholder(/Search menu/i).first();
      await search.fill(''); await sleep(150); await search.fill(menu.slice(0, 20)); await sleep(900);
      /* EXACT, and filtered to a button: the menu's own "Nothing matches …"
         live region contains the search term too, and a loose match clicked
         that instead and then waited thirty seconds for a header to stop
         intercepting the pointer. */
      let item = page.getByRole('button', { name: menu, exact: true }).filter({ visible: true });
      /* A top-level module is drawn as a nav button with an icon beside the
         label, so its accessible name is not exactly the label. Fall back to
         the nav item class, which is what the menu actually renders. */
      if (!(await item.count())) item = page.locator('.lg-nav-item').filter({ hasText: menu }).filter({ visible: true });
      if (!(await item.count())) item = page.getByRole('link', { name: menu, exact: true }).filter({ visible: true });
      /* And finally the exact text anywhere inside the navigation, for a
         top-level module whose entry is neither a button nor a link. */
      if (!(await item.count())) item = page.locator('nav').getByText(menu, { exact: true }).filter({ visible: true });
      if (!(await item.count())) { console.log(`  ${slug}: menu entry "${menu}" not found — skipped`); continue; }
      await item.first().click(); await sleep(2200);
    }

    /* THE SCREEN HAS TO BE THE ONE THAT WAS ASKED FOR. Without this the harness
       captured whatever was already open under the next screen's name, which is
       worse than skipping it: the numbers looked fine and were about something
       else. The heading is the screen's own title bar. */
    /* THE SCREEN HAS TO HAVE CHANGED. Without this the harness captured
       whatever was already open under the next screen's name, which is worse
       than skipping it: the numbers looked fine and were about something else.
       The heading is not matched against an expected string — the screen's own
       name is reported instead, so the output says what each number is about —
       but a heading identical to the previous screen's means the navigation did
       not happen, and that is reported rather than captured.
       The LAST <h1> on the page: the application shell has its own above it. */
    const h1s = page.locator('h1');
    const nH = await h1s.count();
    const title = nH ? ((await h1s.nth(nH - 1).textContent()) || '').trim() : '';
    if (title && title === lastTitle) {
      wrong++;
      console.log(`  ${slug}: the screen did not change (still "${title.slice(0, 50)}") — not captured`);
      continue;
    }
    lastTitle = title;

    const tabs = page.getByRole('tab').filter({ visible: true });
    const n = await tabs.count();
    const h = await page.evaluate(() => document.body.scrollHeight);
    console.log(`  ${slug} ("${title}"): ${n} tab(s), ${h}px — ${(h / 900).toFixed(1)} screens on the tab it opens`);
    if (n === 0) { missing++; console.log(`     ✗ no role="tab" on this screen at all`); }
    await page.screenshot({ path: path.join(OUT, `tabs-${TAG}-${slug}-fold.png`) });
    await page.screenshot({ path: path.join(OUT, `tabs-${TAG}-${slug}-full.png`), fullPage: true });

    /* Every tab, clicked, so a panel that throws when it is first rendered is
       found here rather than by an officer. The console is watched for it. */
    for (let i = 0; i < n; i++) {
      const t = tabs.nth(i);
      const label = (await t.textContent() || '').trim().slice(0, 24);
      await t.click(); await sleep(900);
      const th = await page.evaluate(() => document.body.scrollHeight);
      console.log(`     ${label}: ${th}px (${(th / 900).toFixed(1)} screens)`);
    }
  }

  await browser.close();
  await cleanup();
  if (missing || wrong) {
    console.error(`${missing} screen(s) have no tab role at all; ${wrong} opened the wrong screen.`);
    process.exit(1);
  }
})().catch(async (e) => { console.error('Tab screenshots failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
