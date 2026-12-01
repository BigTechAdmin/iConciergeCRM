/* Screenshots for build 20a.
 * Usage: DATABASE_URL=… node shot-20a.mjs */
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
const TEST_DB = 'lgerp_shot20a';
const API_PORT = 3194, WEB_PORT = 4294;
const OUT = process.env.SHOT_OUT || '/root/shots20a'; fs.mkdirSync(OUT, { recursive: true });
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
  const unit = (await db.query(`SELECT id FROM property.stock_unit WHERE lower(code)='each'`)).rows[0].id;
  const cogs = (await db.query(`SELECT id FROM property.gl_account WHERE code='5420'`)).rows[0].id;
  const loc = async (code, name) => (await call('POST', '/api/stores/locations', { code, name, kind: 'store' }, tok)).id;
  const BOND = await loc('BOND', 'Bonded store, Burnt Pine'), YARD = await loc('TIMBER', 'Timber plant yard');
  const item = async (name, code) => { const r = await call('POST', '/api/stores/items', { name, code, unitId: unit }, tok); await db.query(`UPDATE property.stock_item SET expense_account_id=$2 WHERE id=$1`, [r.id, cogs]); return r.id; };
  const rum = await item('Island rum 700ml', 'RUM700'), wine = await item('Shiraz 750ml', 'SHZ750'), beer = await item('Lager, carton of 24', 'LAG24'), post = await item('Treated pine post 100x100 2.4m', 'POST24'), rail = await item('Treated pine rail 75x50 4.8m', 'RAIL48'), lap = await item('Treated pine lattice panel', 'LAT12');
  const receive = async (l, lines) => { const r = await call('POST', '/api/stores/receipts', { locationId: l, receiptDate: plus(-10) }, tok); for (const [i, q, c] of lines) await call('POST', '/api/stores/receipt-lines', { receiptId: r.id, stockItemId: i, quantity: q, unitCost: c }, tok); await call('POST', `/api/stores/receipts/${r.id}/post`, {}, tok); };
  await receive(BOND, [[rum, 48, 18], [wine, 36, 9], [beer, 60, 38]]); await receive(YARD, [[post, 120, 12], [rail, 90, 15], [lap, 2, 20]]);
  const ES = '/api/enterprise-sales';
  await call('PUT', `${ES}/outlets/bonded_store`, { stockLocationId: BOND, statementTermsDays: 14 }, tok); await call('PUT', `${ES}/outlets/timber_plant`, { stockLocationId: YARD }, tok);
  for (const [o, i, p, t] of [['bonded_store', rum, 30, true], ['bonded_store', wine, 15, false], ['bonded_store', beer, 55, true], ['timber_plant', post, 22, false], ['timber_plant', rail, 28, false]]) { await call('PUT', `${ES}/outlets/${o}/prices/${i}`, { unitPrice: p, tradeOnly: t }, tok); await call('POST', `${ES}/outlets/${o}/prices/${i}/confirm`, {}, tok); }
  await call('PUT', `${ES}/outlets/timber_plant/prices/${lap}`, { unitPrice: 35 }, tok);
  const lic = (await db.query(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, expires_on) VALUES ('LIQ000101','general',$1,'Burnt Pine Hotel','Burnt Pine Hotel',current_date + 300) RETURNING id`, [custs[0].id])).rows[0].id;
  const a1 = await call('POST', `${ES}/accounts`, { outletCode: 'bonded_store', customerId: custs[0].id, businessName: 'Burnt Pine Hotel', liqLicenceId: lic, creditLimit: 5000 }, tok);
  await call('POST', `${ES}/accounts`, { outletCode: 'timber_plant', customerId: custs[1].id, businessName: 'Island Builders' }, tok);
  await call('POST', `${ES}/outlets/bonded_store/sales`, { tradeAccountId: a1.id, lines: [{ stockItemId: rum, quantity: 12 }, { stockItemId: beer, quantity: 10 }] }, tok);
  await call('POST', `${ES}/outlets/bonded_store/sales`, { tradeAccountId: a1.id, lines: [{ stockItemId: wine, quantity: 12 }] }, tok);
  await call('POST', `${ES}/outlets/bonded_store/sales`, { customerId: custs[2].id, lines: [{ stockItemId: wine, quantity: 2 }] }, tok);
  await call('POST', `${ES}/outlets/timber_plant/sales`, { customerId: custs[3].id, lines: [{ stockItemId: post, quantity: 8 }, { stockItemId: rail, quantity: 6 }] }, tok);
  const o1 = await call('POST', `${ES}/orders`, { outletCode: 'timber_plant', customerId: custs[2].id, wantedBy: plus(4), lines: [{ stockItemId: post, quantity: 12 }, { stockItemId: rail, quantity: 10 }], note: 'For a fence at the back of the block' }, tok);
  await call('POST', `${ES}/orders`, { outletCode: 'timber_plant', customerId: custs[3].id, wantedBy: plus(7), lines: [{ stockItemId: post, quantity: 4 }] }, tok);
  await call('POST', `${ES}/orders/${o1.id}/ready`, { note: 'Collect from the plant gate on Taylors Road' }, tok);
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

  await safe('bond', async () => { await menu('Utilities, Registry & Enterprises', 'Bonded Liquor Store'); await shot('01-bonded-store-sales'); });
  await safe('sell', async () => { await page.getByRole('button', { name: 'Make a sale' }).first().click(); await sleep(1200); const sel = page.locator('[role="dialog"] select'); await sel.nth(0).selectOption({ index: 1 }); await sleep(600); await sel.nth(1).selectOption({ index: 1 }); await page.locator('[role="dialog"] input[type="number"]').first().fill('6'); await sleep(800); await shot('02-make-a-sale-on-account'); await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await sleep(800); });
  await safe('acc', async () => { await menu('Utilities, Registry & Enterprises', 'Trade Accounts'); await shot('03-trade-accounts'); await page.locator('td', { hasText: 'Burnt Pine Hotel' }).first().click(); await sleep(1500); await shot('04-trade-account-next-statement'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('orders', async () => { await menu('Utilities, Registry & Enterprises', 'Orders for Collection'); await shot('05-orders-for-collection'); await page.locator('tr', { hasText: 'Ready to collect' }).first().click(); await sleep(1500); await shot('06-order-ready-to-collect'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('prices', async () => { await menu('Utilities, Registry & Enterprises', 'Enterprise Price Lists', 'Setup and Maintenance'); await shot('07-price-list-bonded'); await page.locator('#ent-outlet').selectOption('timber_plant'); await sleep(1500); await shot('08-price-list-timber'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
