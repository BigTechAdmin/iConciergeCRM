/* Screenshots for build 21d.
 * Usage: DATABASE_URL=… node shot-21d.mjs */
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
const TEST_DB = 'lgerp_shot21d';
const API_PORT = 3202, WEB_PORT = 4302;
const OUT = process.env.SHOT_OUT || '/root/shots21d'; fs.mkdirSync(OUT, { recursive: true });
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
  const props = (await db.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 4`)).rows.map((r) => r.id);
  await call('PUT', '/api/animal-requests/rules/animal_permit_renew_days', { amount: 30 }, tok); await call('POST', '/api/animal-requests/rules/animal_permit_renew_days/confirm', {}, tok);
  await call('PUT', '/api/assisted-bins/rules/assisted_bin_review_months', { amount: 24 }, tok); await call('POST', '/api/assisted-bins/rules/assisted_bin_review_months/confirm', {}, tok);
  const mk = async (num, name, species, i) => (await db.query(`INSERT INTO property.animal (animal_number, species, name, breed, customer_id, status) VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`, [num, species, name, species === 'dog' ? 'Kelpie' : 'Domestic shorthair', custs[i].id])).rows[0].id;
  const a1 = await mk('SH21D1', 'Rex', 'dog', 0), a2 = await mk('SH21D2', 'Tom', 'cat', 1), a3 = await mk('SH21D3', 'Bella', 'dog', 2);
  await call('POST', `/api/animal-requests/animals/${a1}`, { kind: 'change_owner', newOwnerEmail: 'new.owner@example.test' }, tok);
  await call('POST', `/api/animal-requests/animals/${a2}`, { kind: 'microchip', microchipNumber: '956000099887766', microchipImplanter: 'Example Vet Clinic', microchipImplantedOn: plus(-20) }, tok);
  await call('POST', `/api/animal-requests/animals/${a3}`, { kind: 'change_address', newAddress: '4 Example Road, Example NSW 2000' }, tok);
  const b1 = await call('POST', '/api/assisted-bins', { propertyId: props[0], customerId: custs[0].id, reason: 'I use a walking frame and the driveway is steep.', noOneElse: true, binLocation: 'Beside the side gate' }, tok);
  await call('POST', `/api/assisted-bins/${b1.id}/decide`, { status: 'approved' }, tok);
  await call('POST', '/api/assisted-bins', { propertyId: props[1], customerId: custs[1].id, reason: 'Both residents use wheelchairs and live alone.', noOneElse: true, binLocation: 'In the carport' }, tok);
  await call('POST', '/api/assisted-bins', { propertyId: props[2], customerId: custs[2].id, reason: 'Recovering from a hip replacement for the next few months.', binLocation: 'Down the side path' }, tok);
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

  await safe('chg', async () => { await menu('Companion Animals', 'Changes from the App'); await shot('01-animal-changes-from-the-app', { fullPage: true }); });
  await safe('chgd', async () => { await page.locator('td', { hasText: 'Microchip' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Complete…' }).click(); await sleep(800); await shot('02-verifying-a-microchip'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('ab', async () => { await menu('Waste Bookings', 'Assisted Bin Services'); await shot('03-assisted-bin-services', { fullPage: true }); });
  await safe('abd', async () => { await page.locator('td', { hasText: 'AB000002' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Approve…' }).click(); await sleep(800); await shot('04-approving-an-assisted-service'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
