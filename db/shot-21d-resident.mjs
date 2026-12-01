/* Resident app screenshots for build 21d. Usage: DATABASE_URL=… node shot-21d-resident.mjs */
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
const TEST_DB = 'lgerp_shot21d_res', API_PORT = 3000, WEB_PORT = 4304;
const OUT = process.env.SHOT_OUT || '/root/shots21d'; fs.mkdirSync(OUT, { recursive: true });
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
  const plus = (n) => { const d = new Date(); const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const pr = (await db.query(`SELECT r.customer_id AS id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.email IS NOT NULL AND c.is_active ORDER BY r.created_at LIMIT 1`)).rows[0];
  const cust = pr;
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);
  const other = (await db.query(`SELECT id FROM property.customer WHERE is_active AND id<>$1 ORDER BY created_at LIMIT 1`, [cust.id])).rows[0].id;
  await call('PUT', '/api/animal-requests/rules/animal_permit_renew_days', { amount: 30 }, tok); await call('POST', '/api/animal-requests/rules/animal_permit_renew_days/confirm', {}, tok);
  await call('PUT', '/api/assisted-bins/rules/assisted_bin_review_months', { amount: 24 }, tok); await call('POST', '/api/assisted-bins/rules/assisted_bin_review_months/confirm', {}, tok);
  const mine = (await db.query(`INSERT INTO property.animal (animal_number, species, name, breed, customer_id, status, is_desexed) VALUES ('RSH21D1','cat','Tom','Domestic shorthair',$1,'active',false) RETURNING id`, [cust.id])).rows[0].id;
  const fee = (await db.query(`SELECT id FROM property.fee WHERE fee_code='CA_PERMIT_CAT_ENTIRE'`)).rows[0];
  await db.query(`INSERT INTO property.animal_registration (animal_id, kind, category_code, fee_id, amount, starts_on, expires_on) VALUES ($1,'annual_permit','cat_not_desexed',$2,0,current_date-345,current_date+20)`, [mine, fee?.id || null]);
  const theirs = (await db.query(`INSERT INTO property.animal (animal_number, species, name, breed, customer_id, status) VALUES ('RSH21D2','dog','Bella','Kelpie',$1,'active') RETURNING id`, [other])).rows[0].id;
  await db.query(`INSERT INTO property.animal_request (request_number, animal_id, customer_id, kind, new_owner_email, new_owner_customer_id, status) VALUES ('AQ-SHOT',$1,$2,'change_owner',$3,$4,'awaiting_new_owner')`, [theirs, other, cust.email, cust.id]);
  const prop = (await db.query(`SELECT property_id FROM property.resident_property_access WHERE customer_id=$1 LIMIT 1`, [cust.id])).rows[0].property_id;
  const b = await call('POST', '/api/assisted-bins', { propertyId: prop, customerId: cust.id, reason: 'I use a walking frame and the driveway is steep.', noOneElse: true, binLocation: 'Beside the side gate' }, tok);
  await call('POST', `/api/assisted-bins/${b.id}/decide`, { status: 'approved' }, tok);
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
  await safe('animals', async () => { if (await openMenu('Animals')) { await shot('05-resident-animal-transferred-to-you.png'); } });
  await safe('animal', async () => { if (await tap('Tom', true)) { await page.mouse.wheel(0, 2400); await sleep(800); await shot('06-resident-animal-changes-and-renewal.png'); } });
  await safe('ab', async () => { if (await openMenu('Waste Bookings')) { if (await tap('Assisted bin service', true)) await shot('07-resident-assisted-bins.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
