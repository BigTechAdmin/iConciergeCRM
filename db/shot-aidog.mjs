/* E2E of the AI-first request with the user's exact example: "barking dog at 9
 * Poplar Avenue". Drives the SHIPPED PWA bundle, captures the prefilled screen
 * and reads back the page text so we can see exactly what the resident gets. */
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
const TEST_DB = 'lgerp_shot_aidog';
const API_PORT = 3000, WEB_PORT = 4191;
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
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
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  const tdb = new Pool({ connectionString: testUrl.toString() });
  const cust = (await tdb.query(`SELECT id, email FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
  const email = cust?.email || 'demo.resident@example.com';
  if (!cust?.email) await tdb.query(`UPDATE property.customer SET email=$1 WHERE id=$2`, [email, cust.id]);
  const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);
  await fetch(`http://127.0.0.1:${API_PORT}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1', firstName: 'Demo', lastName: 'Resident' }) });
  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  // Capture the ai-create network response.
  page.on('response', async (res) => {
    if (res.url().includes('/service-requests/ai-create')) {
      try { console.log('AI-CREATE RESPONSE:', JSON.stringify(await res.json())); } catch {}
    }
  });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  const inputs = page.locator('input');
  await inputs.nth(0).fill(email); await inputs.nth(1).fill('Resident!1');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3500);
  const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('  saved', name); };
  const tap = async (label) => { const l = page.getByText(label, { exact: false }).filter({ visible: true }); if (await l.count()) { await l.first().click(); await sleep(1600); return true; } console.log('  (no control)', label); return false; };
  await shot('62c-home.png');
  console.log('HOME TEXT:', (await page.evaluate(() => document.body.innerText)).replace(/\n+/g, ' | ').slice(0, 600));

  await tap('Service Requests'); await sleep(800);
  if (await tap('AI Request')) {
    await sleep(1000); await shot('62b-aipothole-describe.png');
    const ta = page.locator('textarea, input').filter({ visible: true });
    await ta.first().fill('big pothole outside 9 poplar');
    await sleep(400);
    if (await tap('Continue')) {
      await sleep(3000); await shot('62-aipothole-prefilled.png');
      // Turn on the photo option, then capture the WHOLE page (phone width) to show
      // it all scrolls cleanly on one page in the native app.
      const yn = page.getByText('Yes', { exact: true }).filter({ visible: true });
      if (await yn.count()) { await yn.first().click({ force: true }); await sleep(600); }
      await page.screenshot({ path: path.join(OUT, '63-aipothole-fullpage.png'), fullPage: true });
      console.log('  saved 63-aipothole-fullpage.png');
      const bodyText = await page.evaluate(() => document.body.innerText);
      console.log('\n--- PREFILLED SCREEN TEXT ---\n' + bodyText + '\n--- END ---');
    }
  }
  await browser.close(); try { await tdb.end(); } catch {} await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('AI dog e2e failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
