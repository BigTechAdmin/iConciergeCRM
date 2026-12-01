/* Resident app screenshots for build 18b. Usage: DATABASE_URL=… node shot-14a-resident.mjs */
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
const TEST_DB = 'lgerp_shot18b_res', API_PORT = 3000, WEB_PORT = 4186;
const OUT = process.env.SHOT_OUT || '/root/shots18b'; fs.mkdirSync(OUT, { recursive: true });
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
  const DL = '/api/driver-licences';
  for (const [k, a2] of [['licence:5', 180], ['licence:3', 120], ['licence:1', 60], ['test:knowledge', 30], ['test:driving', 60], ['test_valid_days', 180], ['eyesight_valid_days', 90], ['demerit_years', 3], ['demerit_threshold', 13]]) { await call('PUT', `${DL}/fees/${encodeURIComponent(k)}`, { amount: a2 }, tok); await call('POST', `${DL}/fees/${encodeURIComponent(k)}/confirm`, {}, tok); }
  const dd = new Date(); const ymd2 = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; const back = ymd2(new Date(dd.getFullYear(), dd.getMonth(), dd.getDate() - 3));
  for (const b2 of [{ kind: 'eyesight' }, { kind: 'knowledge', classCode: 'C' }, { kind: 'driving', classCode: 'C' }]) await call('POST', `${DL}/tests`, { customerId: cust.id, examiner: 'Senior Examiner', testedOn: back, result: 'pass', ...b2 }, tok);
  const lic = await call('POST', `${DL}/licences`, { customerId: cust.id, classes: ['C'], termYears: 5, conditions: 'S' }, tok);
  await call('POST', `${DL}/licences/${lic.id}/demerits`, { points: 3, offence: 'Speeding 10 km/h over the limit', offenceDate: back }, tok);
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
  await safe('lic', async () => { if (await openMenu('Utilities, Registry & Enterprises')) { if (await tap('My licence', true)) await shot('07-resident-my-licence.png'); } });
  await safe('renew', async () => { if (await tap('Renew my licence', true)) { await sleep(1500); await shot('08-resident-renew-licence.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
