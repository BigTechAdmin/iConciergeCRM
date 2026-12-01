/* Screenshots: (1) the photo upload now on the AI review page; (2) the
 * possible-duplicate warning in the AI flow with another resident's address
 * HIDDEN. Drives the shipped PWA bundle. */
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
const TEST_DB = 'lgerp_shot_aiphoto';
const API_PORT = 3000, WEB_PORT = 4196;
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
let apiProc, webServer, admin, tdb;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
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
  tdb = new Pool({ connectionString: testUrl.toString() });
  const cust = (await tdb.query(`SELECT id, email FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
  const email = cust?.email || 'demo.resident@example.com';
  if (!cust?.email) await tdb.query(`UPDATE property.customer SET email=$1 WHERE id=$2`, [email, cust.id]);
  const prop = (await tdb.query(`SELECT id FROM property.property WHERE formatted_address ILIKE '%poplar%' ORDER BY property_number LIMIT 1`)).rows[0]
            || (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);
  // Seed ANOTHER resident's OPEN pothole request at the SAME property, so the AI
  // flow surfaces a possible duplicate — whose address must be hidden.
  const otherCust = (await tdb.query(`SELECT id FROM property.customer WHERE id<>$1 AND is_active ORDER BY created_at LIMIT 1`, [cust.id])).rows[0];
  const pothole = (await tdb.query(`SELECT id FROM property.sr_request_type WHERE code='POTHOLE'`)).rows[0];
  const openStat = (await tdb.query(`SELECT id FROM property.sr_status WHERE is_open=true ORDER BY sort_order LIMIT 1`)).rows[0];
  if (pothole && openStat && otherCust) {
    // Match by the SAME address text the AI fills, so it surfaces in the AI flow.
    await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, status_id, customer_id, property_id, location_text, is_draft, received_date)
       VALUES ('NEIGHBOUR-1',$1,$2,$3,NULL,$4,false, now())`, [pothole.id, openStat.id, otherCust.id, '9 Poplar Ave, Elizabeth Hills']);
  }
  await fetch(`http://127.0.0.1:${API_PORT}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'Resident!1', firstName: 'Demo', lastName: 'Resident' }) });
  webServer = serveWeb(); await sleep(400);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  page.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/api/portal/service-requests')) console.log('RESP', res.status(), u.replace(/^https?:\/\/[^/]+/, ''));
    if (u.includes('/check-duplicates')) { try { console.log('CHECK-DUP RESP:', JSON.stringify(await res.json())); } catch {} }
  });
  page.on('console', (m) => { if (m.type() === 'error') console.log('PAGE ERR:', m.text().slice(0, 200)); });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  const inputs = page.locator('input');
  await inputs.nth(0).fill(email); await inputs.nth(1).fill('Resident!1');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3500);
  const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('  saved', name); };
  const tap = async (label, ms = 1600) => { const l = page.getByText(label, { exact: false }).filter({ visible: true }); if (await l.count()) { await l.first().click(); await sleep(ms); return true; } console.log('  (no control)', label); return false; };

  await tap('Service Requests'); await sleep(800);
  if (await tap('AI Request')) {
    const ta = page.locator('textarea, input').filter({ visible: true });
    await ta.first().fill('There is a pothole outside 9 Poplar Avenue');
    await sleep(400);
    if (await tap('Continue')) {
      await sleep(2500);
      // 1) Submit right away to trigger the possible-duplicate warning (redacted).
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await sleep(400);
      try { await page.getByText('Submit', { exact: true }).last().click({ force: true }); } catch (e) { console.log('submit click', e.message); }
      await sleep(3000);
      await page.evaluate(() => window.scrollTo(0, 0)); await sleep(600);
      await shot('91-ai-duplicate-redacted.png');
      const t = await page.evaluate(() => document.body.innerText);
      console.log('\n--- DUP SCREEN TEXT ---\n' + t.split('\n').filter(Boolean).slice(0, 16).join(' | ') + '\n--- END ---');
      // 2) Dismiss the warning, then turn the photo option on and screenshot it.
      await tap('Cancel'); await sleep(600);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await sleep(400);
      await tap('Yes'); await sleep(600);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await sleep(600); await shot('90-ai-photo-option.png');
    }
  }
  await browser.close(); await cleanup(); console.log('Done.'); process.exit(0);
})().catch(async (e) => { console.error('aiphoto screenshot failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
