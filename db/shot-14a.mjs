/* Screenshots for build 14a: council services, possible duplicate customers,
 * the menu folders, the venue fixes. Usage: DATABASE_URL=… node shot-14a.mjs */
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
const TEST_DB = 'lgerp_shot14a';
const API_PORT = 3141, WEB_PORT = 4211;
const OUT = process.env.SHOT_OUT || '/root/shots14a'; fs.mkdirSync(OUT, { recursive: true });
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
  await call('POST', '/api/council-services/packs/lockhart/load', {}, tok);
  await call('POST', '/api/council-services/packs/norfolk/load', {}, tok);
  const types = await call('GET', '/api/council-services/types', null, tok);
  const T = (c) => types.find((t) => t.code === c);
  const cust = (await db.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows.map((r) => r.id);
  for (const [c, patch] of [['LSC-POOLPASS', { feeAmount: 120, residentOnline: true }], ['LSC-BUS', { feeAmount: 5, unitRate: 5, dailyCapacity: 12 }], ['LSC-ROADOPEN', { feeAmount: 250, feeTaxable: false }], ['NIRC-ELEC', { feeAmount: 55, unitRate: 0.4, feeTaxable: false }], ['NIRC-LIQLIC', { feeAmount: 450, feeTaxable: false }]]) {
    await call('PUT', `/api/council-services/types/${T(c).id}`, { ...T(c), ...patch }, tok); await call('POST', `/api/council-services/types/${T(c).id}/confirm`, {}, tok);
  }
  await call('POST', '/api/council-services/records', { typeId: T('LSC-POOLPASS').id, customerId: cust[0], details: { pool: 'Lockhart', pass: 'Family', holders: 'The Citizen family' } }, tok);
  const rop = await call('POST', '/api/council-services/records', { typeId: T('LSC-ROADOPEN').id, customerId: cust[1], details: { location: 'Green Street, Lockhart', purpose: 'Water service connection', from: plus(7), to: plus(9), tcp: 'Yes' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('LSC-BUS').id, customerId: cust[2], bookedFor: plus(2), quantity: 2, details: { pickup: '12 Green St', destination: 'Wagga Wagga Base Hospital', return: 'Yes', mobility: 'No' } }, tok);
  await call('POST', '/api/council-services/records', { typeId: T('NIRC-LIQLIC').id, customerId: cust[0], details: { premises: 'Burnt Pine Hotel', class: 'General', nominee: 'J Citizen' } }, tok);
  const acc = await call('POST', '/api/council-services/records', { typeId: T('NIRC-ELEC').id, customerId: cust[1], details: { meter: 'M-1001', tariff: 'Domestic', solar: 'Yes' } }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/decide`, { decision: 'approve', startsOn: plus(-80) }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/readings`, { readOn: plus(-75), reading: 10230 }, tok);
  await call('POST', `/api/council-services/records/${acc.id}/readings`, { readOn: plus(-2), reading: 10912 }, tok);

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

  await safe('menu', async () => { await menu('Venues & Fields', null, 'Setup and Maintenance'); await sleep(600); await page.locator('#lg-sidebar').screenshot({ path: path.join(OUT, '01-menu-folders.png') }); console.log('shot menu'); });
  await safe('footer', async () => { const list = page.locator('#lg-sidebar .lg-nav-copyright'); await list.scrollIntoViewIfNeeded(); await sleep(500); await page.locator('#lg-sidebar').screenshot({ path: path.join(OUT, '02-menu-footer-logo.png') }); console.log('shot footer'); });
  await safe('cs-dash', async () => { await menu('Council Services', 'Dashboard'); await shot('03-council-services-dashboard'); });
  await safe('cs-packs', async () => { await menu('Council Services', 'Council Packs', 'Setup and Maintenance'); await shot('04-council-packs'); });
  await safe('cs-types', async () => { await menu('Council Services', 'Service Types', 'Setup and Maintenance'); await shot('05-service-types'); });
  await safe('cs-typeform', async () => { await page.locator('td', { hasText: 'Road opening permit' }).first().click(); await sleep(1500); await shot('06-service-type-form'); await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await sleep(600); });
  await safe('cs-records', async () => { await menu('Council Services', 'Applications and Records'); await shot('07-applications-and-records'); });
  await safe('cs-record', async () => { await page.locator('td', { hasText: rop.reference }).first().click(); await sleep(1500); await shot('08-record-waiting-for-decision'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(500); });
  await safe('cs-run', async () => {
    await menu('Council Services', 'Billing Runs', 'Processing'); await sleep(800);
    const sel = page.locator('main select').first(); await sel.selectOption({ label: 'Electricity supply account' });
    const dates = page.locator('main input[type=date]'); await dates.nth(0).fill(plus(-90)); await dates.nth(1).fill(plus(0));
    await page.getByRole('button', { name: 'Preview the run', exact: true }).click(); await sleep(1500); await shot('09-billing-run-preview');
  });
  await safe('dups', async () => { await menu('Customers', 'Possible Duplicate Customers'); await sleep(1500); const boxes = page.getByLabel('Merge this group'); if (await boxes.count()) await boxes.first().check(); await shot('10-possible-duplicate-customers'); await page.keyboard.press('Escape'); await sleep(600); });
  await safe('venue-dash', async () => { await menu('Venues & Fields', 'Dashboard'); await shot('11-venues-dashboard'); });
  await safe('venue-tentative', async () => { await page.locator('main button', { hasText: 'Tentative Bookings' }).first().click(); await sleep(2000); await shot('12-tentative-tile-opens-holds'); });
  await safe('venue-halls', async () => { await menu('Venues & Fields', 'Dashboard'); await page.locator('main button', { hasText: 'Halls & Community Centres' }).first().click(); await sleep(2000); await shot('13-halls-tile-opens-halls'); });
  await safe('venue-create', async () => { await menu('Venues & Fields', 'Dashboard'); await page.locator('main button', { hasText: 'Create a Booking' }).last().click(); await sleep(1800); await shot('14-create-a-booking-opens-form'); await page.keyboard.press('Escape'); await sleep(600); });
  await safe('venue-cal', async () => { await menu('Venues & Fields', 'Bookings Calendar'); await page.getByRole('button', { name: 'week', exact: true }).click(); await sleep(1500); const cell = page.locator('.lg-cal-cell').nth(3); await cell.hover(); await sleep(400); await shot('15-calendar-new-booking'); });
  await safe('venue-map', async () => { await menu('Venues & Fields', 'Venues & Fields Map'); await sleep(6000); await shot('16-venues-map-offline-plan'); });
  await safe('venue-fees', async () => { await menu('Venues & Fields', 'Fee Schedules', 'Setup and Maintenance'); await sleep(800); const s = page.locator('main select').first(); const opts = await s.locator('option').allTextContents(); if (opts.length > 1) await s.selectOption({ index: 1 }); await sleep(1500); await shot('17-fee-schedule-copy-optional'); });
  await safe('kb', async () => { await menu('Knowledge Base', 'Articles'); await shot('18-knowledge-base-favourites'); });
  await safe('sr-dash', async () => { await menu('Service Requests', 'Dashboard'); await page.mouse.wheel(0, 3000); await sleep(800); await shot('19-service-requests-dashboard-drafts'); });

  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
