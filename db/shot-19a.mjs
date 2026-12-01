/* Screenshots for build 19a.
 * Usage: DATABASE_URL=… node shot-19a.mjs */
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
const CHROME = (() => {
  for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; }
  }
  return null;
})();
const TEST_DB = 'lgerp_shot19a';
const API_PORT = 3192, WEB_PORT = 4292;
const OUT = process.env.SHOT_OUT || '/root/shots19a'; fs.mkdirSync(OUT, { recursive: true });
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
const API = `http://127.0.0.1:${API_PORT}`;
async function call(method, p, body, tok) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

let apiProc, web, admin, browser;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  web = http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(WEB_PORT);

  // Data for the pictures.
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  const db = new Pool({ connectionString: testUrl.toString() });
  const custs = (await db.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`)).rows;
  const BN = '/api/business-names', LQ = '/api/liquor-licences';
  for (const [k, a] of [['bn:1', 45], ['bn:3', 95], ['bn_holder_change', 25], ['liq:general', 900], ['liq:on_premises', 600], ['liq:packaged', 500], ['liq:club', 400], ['liq:limited', 150], ['liq:producer', 700], ['liq_nominee_change', 80], ['liq_breach_blocks_renewal', 1]]) { await call('PUT', `${BN}/fees/${encodeURIComponent(k)}`, { amount: a }, tok); await call('POST', `${BN}/fees/${encodeURIComponent(k)}/confirm`, {}, tok); }
  await call('POST', BN, { name: 'Pine Valley Tours', entityType: 'company', abn: '51824753556', activity: 'Island tours', holderCustomerId: custs[0].id, registerNow: true, termYears: 3 }, tok);
  await call('POST', BN, { name: 'Anson Bay Kayaks', entityType: 'individual', activity: 'Kayak hire', holderCustomerId: custs[1].id, registerNow: true, termYears: 1 }, tok);
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'shot19a@example.test', crypt('Resident!1', gen_salt('bf',10)), true, now())`, [custs[2].id]);
  const rt = (await call('POST', '/api/portal/login', { email: 'shot19a@example.test', password: 'Resident!1' })).token;
  await call('POST', '/api/portal/business/names', { name: 'Kingston Gift Shop', entityType: 'partnership', activity: 'Gifts and souvenirs', termYears: 3 }, rt);
  const l1 = await call('POST', LQ, { licenceClass: 'general', premises: 'Burnt Pine Hotel', customerId: custs[0].id, nomineeName: 'Jo Manager', tradingHours: '10am to midnight, Monday to Saturday', conditions: ['No sale after midnight', 'CCTV at the entrance'] }, tok);
  await call('POST', LQ, { licenceClass: 'club', premises: 'Bowling Club', customerId: custs[3].id, nomineeName: 'Pat Secretary', tradingHours: '11am to 10pm' }, tok);
  await call('POST', `${LQ}/${l1.id}/inspections`, { inspectedOn: plus(-20), inspector: 'Officer Lee', outcome: 'compliant' }, tok);
  await call('POST', `${LQ}/${l1.id}/inspections`, { inspectedOn: plus(-5), inspector: 'Officer Lee', outcome: 'breach', findings: 'Responsible service signage missing at the bottle shop counter', rectifyBy: plus(-1) }, tok);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  const inputs = page.locator('input'); await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click(); await sleep(2500);
  }
  const shot = async (name, opts = {}) => { await sleep(1200); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
  const sectionBox = async (section) => {
    const nav = page.locator('#lg-sidebar');
    const sec = nav.getByRole('button', { name: new RegExp(`^\\s*${section}`, 'i') }).first();
    if ((await sec.getAttribute('aria-expanded')) !== 'true') { await sec.click(); await sleep(500); }
    return sec.locator('xpath=..');
  };
  const menu = async (section, item, folder) => {
    const box = await sectionBox(section);
    if (folder) { const f = box.getByRole('button', { name: new RegExp(folder) }).first(); if ((await f.getAttribute('aria-expanded')) !== 'true') { await f.click(); await sleep(500); } }
    if (item) { await box.getByRole('button', { name: item, exact: true }).first().click(); await sleep(2200); }
  };
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); } };

  await safe('names', async () => { await menu('Utilities, Registry & Enterprises', 'Business Names'); await shot('01-business-names'); });
  await safe('name', async () => { await page.locator('td', { hasText: 'Kingston Gift Shop' }).first().click(); await sleep(1500); await shot('02-name-applied-in-app'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('check', async () => { await page.getByRole('button', { name: 'Register a name' }).first().click(); await sleep(1000); await page.locator('[role="dialog"] input').first().fill('The Pine-Valley Tours'); await sleep(1500); await shot('03-name-check-not-free'); await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await sleep(800); });
  await safe('liq', async () => { await menu('Utilities, Registry & Enterprises', 'Liquor Licences'); await shot('04-liquor-licences'); });
  await safe('lic', async () => { await page.locator('td', { hasText: 'Burnt Pine Hotel' }).first().click(); await sleep(1500); await shot('05-licence-nominee-conditions-breach'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('fees', async () => { await menu('Utilities, Registry & Enterprises', 'Registry Fees', 'Setup and Maintenance'); await shot('06-registry-fees'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
