/* Register-chrome screenshots — one band, one rule.
 *
 * Captures the register/search screens whose header chrome the "Option 2: one
 * rule" pass touches, at 1x, so a BEFORE/AFTER pair can be compared pixel for
 * pixel:
 *   • Consultations   — DataGrid (in-memory rows)
 *   • Search Customers — EntityGrid (server-paged)
 *   • Search Properties / Assessments — the two screens that hand-rolled their
 *     own header + filter <thead>
 *   • Asset Register  — a workspace register with its own local `th` style
 *   • Search Properties, scrolled — proves the pinned filter row sits UNDER the
 *     column labels rather than riding up over them.
 *
 * Usage:  DATABASE_URL=… node shot-chrome.mjs BEFORE      (or AFTER)
 *         REUSE_DB=1 skips migrate/seed and keeps the database afterwards.
 */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
// playwright-core is a CommonJS package outside this repo's module tree — it is
// imported by absolute path (default export) so nothing has to be symlinked
// into db/node_modules, which package.sh would reject.
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_chrome';
const API_PORT = 3101, WEB_PORT = 4176;
const PHASE = (process.argv[2] || 'AFTER').toUpperCase();
const REUSE = process.env.REUSE_DB === '1';
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}
let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch { /* ignore */ }
  try { if (webServer) webServer.close(); } catch { /* ignore */ }
  await sleep(400);
  if (!REUSE) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch { /* ignore */ } }
  try { await admin.end(); } catch { /* ignore */ }
}
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [TEST_DB])).rowCount;
  if (!(REUSE && exists)) {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  }
  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch { /* retry */ } if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  // Same hook the static server uses (window.__LGERP__.apiUrl) so the built
  // bundle talks to this run's API rather than the baked-in localhost:3000.
  await page.addInitScript((p) => { window.__LGERP__ = { apiUrl: p }; }, `http://127.0.0.1:${API_PORT}`);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(800);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1000);
  }
  const search = page.getByPlaceholder(/Search menu/i).first();
  const navSearch = async (label) => {
    try { await search.fill(''); await sleep(200); await search.fill(label); } catch (e) { console.log('  search note', e.message); return false; }
    await sleep(800);
    const item = page.getByText(label, { exact: true }).filter({ visible: true });
    if (!(await item.count())) { console.log('  (no result)', label); return false; }
    await item.first().click(); await sleep(2200); return true;
  };
  const shot = async (name) => {
    const f = path.join(OUT, `chrome-1x-${name}-${PHASE}.png`);
    await page.screenshot({ path: f });
    console.log('  saved', path.basename(f));
  };

  const screens = [
    ['Consultations', 'consultations'],
    ['Search Customers', 'customers'],
    ['Search Properties', 'properties'],
    ['Assessments', 'rates'],
    ['Asset Register', 'assets'],
    ['Work Orders', 'assets-workorders'],
    ['Chart of Accounts', 'finance-coa'],
    ['Rates Configuration', 'rates-config'],
    ['Event Search', 'eventsearch'],
  ];
  for (const [label, name] of screens) {
    if (await navSearch(label)) { await sleep(900); await shot(name); }
  }

  // Scrolled registers — the pinned filter row must sit UNDER the column labels.
  // The window is shortened rather than the seed lengthened: a register's scroll
  // box is `calc(100vh - 150px)`, so a short window makes the demo rows overflow
  // it and the sticky header do its job.
  const scrollShot = async (label, name, height) => {
    if (!(await navSearch(label))) return;
    await sleep(600);
    await page.setViewportSize({ width: 1440, height });
    await sleep(1200);
    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(d).overflowY));
      const box = boxes[boxes.length - 1];
      if (box) box.scrollTop = 200;
    });
    await sleep(700);
    await shot(name);
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(500);
  };
  // Customers is the telling one: its column labels are sortable, so the header
  // row is 43px tall and a filter row pinned at a literal 31px rides up over it.
  await scrollShot('Search Customers', 'customers-scrolled', 430);
  await scrollShot('Search Properties', 'properties-scrolled', 560);

  await browser.close(); await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('Chrome screenshot failed:', e.message); try { await cleanup(); } catch { /* ignore */ } process.exit(1); });
