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
const TEST_DB = 'lgerp_shot17a';
const API_PORT = 3171, WEB_PORT = 4271;
const OUT = process.env.SHOT_OUT || '/root/shots17a'; fs.mkdirSync(OUT, { recursive: true });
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
  const custs = (await db.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
  const LT = '/api/land-titles';
  for (const [k, a] of [['transfer', 150], ['mortgage', 120], ['discharge_of_mortgage', 80], ['caveat', 90], ['lease', 120], ['search', 30]]) { await call('PUT', `${LT}/fees/${k}`, { amount: a, taxable: false }, tok); await call('POST', `${LT}/fees/${k}/confirm`, {}, tok); }
  const props = (await db.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 3`)).rows.map((r) => r.id);
  const t1 = await call('POST', `${LT}/titles`, { titleRef: 'Portion 44a', landDescription: 'Portion 44a, Queen Elizabeth Avenue, Burnt Pine', areaSqm: 2024, propertyId: props[0], proprietors: [{ name: custs[0].full_name, customerId: custs[0].id }] }, tok);
  await call('POST', `${LT}/titles`, { titleRef: 'Portion 12', landDescription: 'Portion 12, Taylors Road', proprietors: [{ name: 'J and M Christian' }] }, tok);
  await call('POST', `${LT}/titles`, { titleRef: 'Portion 7b', landDescription: 'Portion 7b, Cascade Road', proprietors: [{ name: 'P Quintal', shareNum: 1, shareDen: 2 }, { name: 'R Quintal', shareNum: 1, shareDen: 2 }] }, tok);
  const m = await call('POST', `${LT}/dealings`, { titleId: t1.id, kind: 'mortgage', partyName: 'Island Bank', lodgedByCustomerId: custs[0].id, details: 'Securing a home loan' }, tok);
  await call('POST', `${LT}/dealings/${m.id}/register`, {}, tok);
  await call('POST', `${LT}/dealings`, { titleId: t1.id, kind: 'caveat', partyName: 'Burnt Pine Builders', lodgerName: 'Smith Lawyers', details: 'Claims an interest under a building contract' }, tok);
  await call('POST', `${LT}/dealings`, { titleId: t1.id, kind: 'transfer', proprietors: [{ name: custs[1].full_name, customerId: custs[1].id }], lodgerName: 'Jones Conveyancing', consideration: 650000 }, tok);
  await call('POST', `${LT}/searches`, { titleRef: 'Portion 44a', requesterName: 'Due Diligence Ltd', issueNow: true }, tok);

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

  await safe('register', async () => { await menu('Utilities, Registry & Enterprises', 'Land Titles Register'); await shot('01-land-titles-register'); });
  await safe('title', async () => { await page.locator('td', { hasText: 'Portion 44a' }).first().click(); await sleep(1500); await shot('02-title-proprietors-interests-dealings'); await page.keyboard.press('Escape'); await sleep(600); });
  await safe('dealings', async () => { await menu('Utilities, Registry & Enterprises', 'Land Dealings'); await shot('03-land-dealings-waiting'); });
  await safe('dealing', async () => { await page.locator('td', { hasText: 'Transfer' }).first().click(); await sleep(1500); await shot('04-transfer-waiting-behind-caveat'); await page.keyboard.press('Escape'); await sleep(600); });
  await safe('searches', async () => { await menu('Utilities, Registry & Enterprises', 'Title Searches'); await page.locator('select').first().selectOption('issued').catch(() => {}); await sleep(1200); await page.locator('td', { hasText: 'Portion 44a' }).first().click(); await sleep(1500); await shot('05-title-search-certificate'); await page.keyboard.press('Escape'); await sleep(600); });
  await safe('fees', async () => { await menu('Utilities, Registry & Enterprises', 'Land Title Fees', 'Setup and Maintenance'); await shot('06-land-title-fees'); });

  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
