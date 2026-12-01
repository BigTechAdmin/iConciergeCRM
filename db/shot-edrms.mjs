/* Screenshots of Administration → EDRMS Drop Folder.
 *
 * Exists because this screen is being redesigned for density and the only
 * honest way to judge density is to look at it. Captures the whole screen at a
 * laptop viewport, full page, and then each tab.
 *
 * Usage:  DATABASE_URL=… node shot-edrms.mjs [suffix]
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
const TEST_DB = 'lgerp_shot_edrms';
const API_PORT = 3121, WEB_PORT = 4191;
const TAG = process.argv[2] || 'now';
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p);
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
  const search = page.getByPlaceholder(/Search menu/i).first();
  await search.fill(''); await sleep(150); await search.fill('EDRMS'); await sleep(900);
  const item = page.getByText('EDRMS Drop Folder', { exact: true }).filter({ visible: true });
  if (!(await item.count())) { console.error('menu entry not found'); await cleanup(); process.exit(2); }
  await item.first().click(); await sleep(2200);

  await page.screenshot({ path: path.join(OUT, `edrms-${TAG}-full.png`), fullPage: true });
  console.log(`  saved edrms-${TAG}-full.png`);
  await page.screenshot({ path: path.join(OUT, `edrms-${TAG}-fold.png`) });
  console.log(`  saved edrms-${TAG}-fold.png`);
  const h = await page.evaluate(() => document.body.scrollHeight);
  console.log(`  page height ${h}px at a 900px viewport — ${(h / 900).toFixed(1)} screens`);

  // Each tab, if the redesigned screen has them.
  for (const t of ['Queue', 'Send documents', 'Read answers', 'Settings', 'Overview']) {
    const tab = page.getByRole('tab', { name: t }).filter({ visible: true });
    if (!(await tab.count())) continue;
    await tab.first().click(); await sleep(1200);
    const slug = t.toLowerCase().replace(/[^a-z]+/g, '-');
    await page.screenshot({ path: path.join(OUT, `edrms-${TAG}-${slug}.png`), fullPage: true });
    const th = await page.evaluate(() => document.body.scrollHeight);
    console.log(`  saved edrms-${TAG}-${slug}.png  (${th}px)`);
  }

  await browser.close();
  await cleanup();
})().catch(async (e) => { console.error('EDRMS screenshot failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
