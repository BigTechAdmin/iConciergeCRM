/* Screenshots for build 20b.
 * Usage: DATABASE_URL=… node shot-20b.mjs */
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
const TEST_DB = 'lgerp_shot20b';
const API_PORT = 3195, WEB_PORT = 4295;
const OUT = process.env.SHOT_OUT || '/root/shots20b'; fs.mkdirSync(OUT, { recursive: true });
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
  const ES = '/api/enterprise-services';
  for (const [k, a] of [['ltr_per_ft', 45], ['ltr_min', 60], ['ltr_dg_loading', 50], ['air_per_tonne', 12], ['air_min', 80], ['air_park_day', 25], ['air_free_days', 1], ['radio:breakfast', 15], ['radio:daytime', 8], ['radio:drive', 12], ['radio_max_days', 60]]) { await call('PUT', `${ES}/rates/${encodeURIComponent(k)}`, { amount: a }, tok); await call('POST', `${ES}/rates/${encodeURIComponent(k)}/confirm`, {}, tok); }
  const c1 = await call('POST', `${ES}/calls`, { vessel: 'MV Southern Cross', callDate: plus(-2), landingPlace: 'Kingston' }, tok);
  const c2 = await call('POST', `${ES}/calls`, { vessel: 'MV Norfolk Trader', callDate: plus(5), landingPlace: 'Cascade' }, tok);
  for (const [cid, b] of [[c1.id, { direction: 'inbound', customerId: custs[0].id, description: 'Building supplies, 2 pallets', tonnes: 1.8, cubicMetres: 3.2 }], [c1.id, { direction: 'inbound', customerId: custs[1].id, description: 'Car, Toyota Corolla', tonnes: 1.4, cubicMetres: 9 }], [c1.id, { direction: 'outbound', consigneeName: 'Island Fuel Co', description: 'Empty gas cylinders', tonnes: 0.6, cubicMetres: 1.1, dangerous: true }],
    [c2.id, { direction: 'inbound', customerId: custs[2].id, description: 'Furniture, household move', tonnes: 2.1, cubicMetres: 14 }], [c2.id, { direction: 'inbound', customerId: custs[0].id, description: 'Groceries, refrigerated container', tonnes: 6, cubicMetres: 28 }], [c2.id, { direction: 'outbound', customerId: custs[3].id, description: 'Honey for export, 40 cases', tonnes: 0.8, cubicMetres: 1.2 }]]) await call('POST', `${ES}/calls/${cid}/consignments`, b, tok);
  await call('POST', `${ES}/calls/${c1.id}/complete`, {}, tok);
  const l1 = await call('POST', `${ES}/movements`, { registration: 'VH-NLK', aircraftType: 'Beech King Air', mtowKg: 5670, customerId: custs[0].id, landedOn: plus(-4) }, tok);
  await call('POST', `${ES}/movements/${l1.id}/depart`, {}, tok);
  await call('POST', `${ES}/movements`, { registration: 'VH-QQA', aircraftType: 'Boeing 737-800', mtowKg: 79010, operatorName: 'Qantas', landedOn: plus(0) }, tok);
  await call('POST', `${ES}/movements`, { registration: 'VH-PVT', aircraftType: 'Cessna 182', mtowKg: 1406, customerId: custs[3].id, landedOn: plus(-1) }, tok);
  const b1 = await call('POST', `${ES}/radio`, { customerId: custs[2].id, slot: 'breakfast', spotsPerDay: 3, startDate: plus(0), endDate: plus(6), script: 'The Bowls Club barefoot bowls is on Saturday from 2pm. All welcome, bring a hat.' }, tok);
  await call('POST', `${ES}/radio/${b1.id}/decide`, { decision: 'approve' }, tok);
  const b2 = await call('POST', `${ES}/radio`, { customerId: custs[1].id, slot: 'daytime', spotsPerDay: 2, startDate: plus(0), endDate: plus(13), script: 'Island Builders: new homes, renovations and repairs. Call 22 1234.' }, tok);
  await call('POST', `${ES}/radio/${b2.id}/decide`, { decision: 'approve' }, tok);
  await call('POST', `${ES}/radio`, { customerId: custs[3].id, slot: 'drive', spotsPerDay: 1, startDate: plus(2), endDate: plus(4), script: 'Garage sale, 12 Queen Elizabeth Avenue, Sunday 8am. Tools, books and a dinghy.' }, tok);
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

  await safe('ltr', async () => { await menu('Utilities, Registry & Enterprises', 'Lighterage'); await shot('01-lighterage-ship-calls'); });
  await safe('call', async () => { await page.locator('td', { hasText: 'MV Southern Cross' }).first().click(); await sleep(1500); await shot('02-ship-call-charged-by-freight-tonne'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('air', async () => { await menu('Utilities, Registry & Enterprises', 'Airport Movements'); await shot('03-airport-movements'); });
  await safe('radio', async () => { await menu('Utilities, Registry & Enterprises', 'Radio Advertising'); await shot('04-radio-bookings-and-schedule', { fullPage: true }); });
  await safe('radiod', async () => { await page.locator('tr', { hasText: 'Waiting for approval' }).first().click(); await sleep(1500); await shot('05-radio-script-to-approve'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('rates', async () => { await menu('Utilities, Registry & Enterprises', 'Enterprise Rates', 'Setup and Maintenance'); await shot('06-enterprise-rates'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
