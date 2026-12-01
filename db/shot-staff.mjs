/* Screenshots of the staff-side additions: expanded Requests Ratings (with the
 * App Feedback tab + analytics) and the Property Claims review screen. */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_staff';
const API_PORT = 3000, WEB_PORT = 4173;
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
  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  // Seed a few app feedbacks + a property claim via the resident portal API.
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  const tdb = new Pool({ connectionString: testUrl.toString() });
  const custs = (await tdb.query(`SELECT email FROM property.customer WHERE is_active AND email IS NOT NULL ORDER BY created_at LIMIT 3`)).rows;
  const fbData = [
    { rating: 5, category: 'compliment', message: 'The AI request is really easy — described the pothole and it did the rest.' },
    { rating: 4, category: 'suggestion', message: 'Would love to pay my rates in the app too.' },
    { rating: 2, category: 'problem', message: 'The venue calendar was slow to load on my phone.' },
  ];
  for (let i = 0; i < custs.length; i++) {
    const email = custs[i].email;
    const reg = await (await fetch(`http://127.0.0.1:${API_PORT}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1', firstName: 'Demo', lastName: 'Resident' }) })).json().catch(() => ({}));
    const tok = reg.token; if (!tok) continue;
    const AH = { ...H, Authorization: 'Bearer ' + tok };
    await fetch(`http://127.0.0.1:${API_PORT}/api/portal/feedback`, { method: 'POST', headers: AH, body: JSON.stringify(fbData[i]) });
    if (i === 0) await fetch(`http://127.0.0.1:${API_PORT}/api/portal/property-claims`, { method: 'POST', headers: AH, body: JSON.stringify({ addressText: '12 Bay Street, Double Bay NSW 2028', relationship: 'owner', note: 'Just bought this property.' }) });
  }
  await tdb.end();

  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1000);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500); await page.waitForLoadState('networkidle'); await sleep(1200);
  }
  const clickExact = async (label) => { const l = page.getByText(label, { exact: true }).filter({ visible: true }); if (!(await l.count())) { console.log('  (no nav)', label); return false; } await l.last().click(); return true; };
  const search = page.getByPlaceholder(/Search menu/i).first();
  const navSearch = async (label) => {
    try { await search.fill(''); await sleep(150); await search.fill(label); } catch (e) { console.log('  search note', e.message); return false; }
    await sleep(700);
    const item = page.getByText(label, { exact: true }).filter({ visible: true });
    if (!(await item.count())) { console.log('  (no result)', label); return false; }
    await item.first().click(); await sleep(1600); return true;
  };

  // Requests Ratings (via menu search)
  if (await navSearch('Requests Ratings')) {
    await page.screenshot({ path: path.join(OUT, '60-ratings-analytics.png') }); console.log('  saved 60-ratings-analytics.png');
    if (await clickExact('App Feedback')) { await sleep(1200); await page.screenshot({ path: path.join(OUT, '61-app-feedback.png') }); console.log('  saved 61-app-feedback.png'); }
  }

  // Property Claims (via menu search)
  if (await navSearch('Property Claims')) {
    await page.screenshot({ path: path.join(OUT, '62-property-claims.png') }); console.log('  saved 62-property-claims.png');
    try { await page.getByText('Review', { exact: true }).filter({ visible: true }).first().click({ timeout: 5000 }); await sleep(1500); await page.screenshot({ path: path.join(OUT, '63-claim-review.png') }); console.log('  saved 63-claim-review.png'); } catch (e) { console.log('  review note', e.message); }
  }
  await browser.close(); await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('Staff screenshot failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
