/* Resident app screenshots for build 20a. Usage: DATABASE_URL=… node shot-20a-resident.mjs */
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
const CHROME = (() => { for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; } return null; })();
const TEST_DB = 'lgerp_shot20a_res', API_PORT = 3000, WEB_PORT = 4189;
const OUT = process.env.SHOT_OUT || '/root/shots20a'; fs.mkdirSync(OUT, { recursive: true });
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const API = `http://127.0.0.1:${API_PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
async function call(method, p, body, tok) { const r = await fetch(API + p, { method, headers: { ...H, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }
let apiProc, web, admin, browser;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  const db = new Pool({ connectionString: testUrl.toString() });
  const cust = (await db.query(`SELECT id, email FROM property.customer WHERE is_active AND email IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0];
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);
  const rtok = (await call('POST', '/api/portal/login', { email: cust.email, password: 'Resident!1' })).token;
  const db2 = db;
  const unit = (await db2.query(`SELECT id FROM property.stock_unit WHERE lower(code)='each'`)).rows[0].id;
  const cogs = (await db2.query(`SELECT id FROM property.gl_account WHERE code='5420'`)).rows[0].id;
  const YARD = (await call('POST', '/api/stores/locations', { code: 'TIMBER', name: 'Timber plant yard', kind: 'store' }, tok)).id;
  const item = async (name, code) => { const r = await call('POST', '/api/stores/items', { name, code, unitId: unit }, tok); await db2.query(`UPDATE property.stock_item SET expense_account_id=$2 WHERE id=$1`, [r.id, cogs]); return r.id; };
  const post = await item('Treated pine post 100x100 2.4m', 'POST24'), rail = await item('Treated pine rail 75x50 4.8m', 'RAIL48'), sleeper = await item('Treated pine sleeper 200x50 2.4m', 'SLP24');
  const r = await call('POST', '/api/stores/receipts', { locationId: YARD }, tok); for (const [i, q] of [[post, 120], [rail, 90], [sleeper, 1]]) await call('POST', '/api/stores/receipt-lines', { receiptId: r.id, stockItemId: i, quantity: q, unitCost: 12 }, tok); await call('POST', `/api/stores/receipts/${r.id}/post`, {}, tok);
  const ES = '/api/enterprise-sales';
  await call('PUT', `${ES}/outlets/timber_plant`, { stockLocationId: YARD }, tok);
  for (const [i, p] of [[post, 22], [rail, 28], [sleeper, 31]]) { await call('PUT', `${ES}/outlets/timber_plant/prices/${i}`, { unitPrice: p }, tok); await call('POST', `${ES}/outlets/timber_plant/prices/${i}/confirm`, {}, tok); }
  await db2.query(`UPDATE property.stock_item_location SET on_hand = 0 WHERE stock_item_id=$1`, [sleeper]);
  const o = await call('POST', `${ES}/orders`, { outletCode: 'timber_plant', customerId: cust.id, lines: [{ stockItemId: post, quantity: 12 }, { stockItemId: rail, quantity: 10 }] }, tok);
  await call('POST', `${ES}/orders/${o.id}/ready`, { note: 'Collect from the plant gate on Taylors Road' }, tok);
  await db2.query(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, expires_on) VALUES ('LIQ000201','on_premises',$1,'Bluewater Cafe','Bluewater Cafe, Taylors Road',current_date + 300)`, [cust.id]);
  web = http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(WEB_PORT);

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
  const inputs = page.locator('input'); await inputs.nth(0).fill(cust.email); await inputs.nth(1).fill('Resident!1');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click(); await sleep(3500);
  const shot = async (name) => { await sleep(900); await page.screenshot({ path: path.join(OUT, name) }); console.log('shot', name); };
  const tap = async (label, exact = false) => { const l = page.getByText(label, { exact }).filter({ visible: true }); if (await l.count()) { await l.first().click(); await sleep(1600); return true; } console.log('  (no control)', label); return false; };
  const safe = async (n, fn) => { try { await fn(); } catch (e) { console.log('skip', n, String(e).slice(0, 140)); } };

  const openMenu = async (label) => { await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500); return tap(label, true); };
  await safe('ent', async () => { if (await openMenu('Utilities, Registry & Enterprises')) { if (await tap('Timber and trade accounts', true)) await shot('09-resident-timber-and-accounts.png'); } });
  await safe('order', async () => { if (await tap('Order treated timber', true)) { await sleep(1500); const f = page.locator('input').filter({ visible: true }); await f.nth(0).fill('20'); await f.nth(1).fill('15'); await sleep(800); await shot('10-resident-order-timber.png'); await tap('Cancel', true); } });
  await safe('acct', async () => { if (await tap('Apply for a bonded store trade account', true)) { await sleep(1000); await shot('11-resident-apply-trade-account.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
