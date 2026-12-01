/* Screenshots for build 14a: council services, possible duplicate customers,
 * Usage: DATABASE_URL=… node shot-14a.mjs */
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
const TEST_DB = 'lgerp_shot15a';
const API_PORT = 3151, WEB_PORT = 4251;
const OUT = process.env.SHOT_OUT || '/root/shots15a'; fs.mkdirSync(OUT, { recursive: true });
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
  for (const [n, name, email, mob] of [['DUP0101', 'Dana Dupe', 'dana.dupe@example.test', '0400 111 222'], ['DUP0102', 'Dana Dupe', 'dana.dupe@example.test', '0400 333 444'], ['DUP0103', 'Dana M Dupe', 'dmd@example.test', '0400 333 444'], ['DUP0104', 'Sam Same', 'sam@example.test', '0411 000 001'], ['DUP0105', 'Samuel Same', 'sam@example.test', '0411 000 002']]) {
    await db.query(`INSERT INTO property.customer (customer_number, full_name, first_name, last_name, kind, email, mobile, is_active) VALUES ($1,$2,split_part($2,' ',1),split_part($2,' ',2),'person',$3,$4,true)`, [n, name, email, mob]);
  }
  await call('POST', '/api/council-services/packs/norfolk/load', {}, tok);
  const types = await call('GET', '/api/council-services/types', null, tok);
  const T = (c) => types.find((t) => t.code === c);
  const cust = (await db.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows.map((r) => r.id);
  for (const [c, patch] of [['NIRC-ELEC', { feeAmount: 55, unitRate: 0.4 }], ['NIRC-TELECOM', { feeAmount: 49 }], ['NIRC-MVREG', { feeAmount: 310 }], ['NIRC-LIQLIC', { feeAmount: 450 }], ['NIRC-DRIVER', { feeAmount: 95 }], ['NIRC-LIGHTER', { feeAmount: 0, unitRate: 62 }], ['NIRC-RADIO', { feeAmount: 0, unitRate: 22 }], ['NIRC-TANALITH', { feeAmount: 0, unitRate: 980 }]]) {
    await call('PUT', `/api/council-services/types/${T(c).id}`, { ...T(c), ...patch, feeTaxable: false }, tok); await call('POST', `/api/council-services/types/${T(c).id}/confirm`, {}, tok);
  }
  const acc = await call('POST', '/api/council-services/records', { typeId: T('NIRC-ELEC').id, customerId: cust[1], details: { meter: 'M-1001', tariff: 'Domestic', solar: 'Yes' } }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/decide`, { decision: 'approve', startsOn: plus(-80) }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/readings`, { readOn: plus(-75), reading: 10230 }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/readings`, { readOn: plus(-2), reading: 10912 }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-TELECOM').id, customerId: cust[0], details: { service: 'Internet', plan: 'Home 50' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-MVREG').id, customerId: cust[0], details: { plate: 'NI 1234', make: 'Toyota Hilux', vin: 'JTF123456789', vehicle: 'Car' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-LIQLIC').id, customerId: cust[2], details: { premises: 'Burnt Pine Hotel', class: 'General', nominee: 'J Citizen' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-DRIVER').id, customerId: cust[1], details: { class: 'Car' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-LIGHTER').id, customerId: cust[2], bookedFor: plus(4), quantity: 6, details: { vessel: 'MV Island Trader voyage 112', cargo: 'Building materials, 3 pallets', consignee: 'Island Hardware', tonnes: 6 } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-RADIO').id, customerId: cust[0], bookedFor: plus(3), quantity: 4, details: { text: 'Hall sale Saturday 9am', spots: 4 } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-TANALITH').id, customerId: cust[1], bookedFor: plus(10), quantity: 2, details: { sizes: '90x45 in 4.8m lengths', cubic: 2 } }, tok);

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

  await safe('menu', async () => { await menu('Utilities, Registry & Enterprises', null, 'Processing'); await menu('Utilities, Registry & Enterprises', null, 'Setup and Maintenance'); await sleep(600); await page.locator('#lg-sidebar').screenshot({ path: path.join(OUT, '01-menu-utilities-registry-enterprises.png') }); console.log('shot menu'); });
  await safe('dash', async () => { await menu('Utilities, Registry & Enterprises', 'Dashboard'); await shot('02-dashboard'); });
  await safe('util', async () => { await menu('Utilities, Registry & Enterprises', 'Utility Accounts'); await shot('03-utility-accounts'); });
  await safe('reg', async () => { await menu('Utilities, Registry & Enterprises', 'Registry & Licensing'); await shot('04-registry-and-licensing'); });
  await safe('ent', async () => { await menu('Utilities, Registry & Enterprises', 'Council Enterprises'); await shot('05-council-enterprises'); });
  await safe('types', async () => { await menu('Utilities, Registry & Enterprises', 'Service Types', 'Setup and Maintenance'); await shot('06-service-types'); });
  await safe('typeform', async () => { await page.locator('td', { hasText: 'Motor Vehicle Registration' }).first().click(); await sleep(1500); await shot('07-service-type-form-menu-group'); await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await sleep(600); });
  await safe('packs', async () => { await menu('Utilities, Registry & Enterprises', 'Service Packs', 'Setup and Maintenance'); await shot('08-service-pack'); await page.locator('main').getByText('Already handled in another module').scrollIntoViewIfNeeded(); await sleep(500); await shot('09-handled-in-another-module'); });
  await safe('run', async () => {
    await menu('Utilities, Registry & Enterprises', 'Billing Runs', 'Processing'); await sleep(800);
    const sel = page.locator('main select').first(); await sel.selectOption({ label: 'Electricity Supply Account (metered)' });
    const dates = page.locator('main input[type=date], main input[placeholder*="DD"]'); await dates.nth(0).fill(plus(-90)); await dates.nth(1).fill(plus(0));
    await page.getByRole('button', { name: 'Preview the run', exact: true }).click(); await sleep(1500); await shot('10-billing-run-preview');
  });

  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
