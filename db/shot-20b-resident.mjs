/* Resident app screenshots for build 20b. Usage: DATABASE_URL=… node shot-20b-resident.mjs */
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
const TEST_DB = 'lgerp_shot20b_res', API_PORT = 3000, WEB_PORT = 4190;
const OUT = process.env.SHOT_OUT || '/root/shots20b'; fs.mkdirSync(OUT, { recursive: true });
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
  const ES = '/api/enterprise-services';
  for (const [k, a] of [['ltr_per_ft', 45], ['ltr_min', 60], ['air_per_tonne', 12], ['air_min', 80], ['air_park_day', 25], ['air_free_days', 1], ['radio:breakfast', 15], ['radio:daytime', 8], ['radio:drive', 12], ['radio_max_days', 60]]) { await call('PUT', `${ES}/rates/${encodeURIComponent(k)}`, { amount: a }, tok); await call('POST', `${ES}/rates/${encodeURIComponent(k)}/confirm`, {}, tok); }
  const pr = (n) => { const d = new Date(); const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const c1 = await call('POST', `${ES}/calls`, { vessel: 'MV Southern Cross', callDate: pr(-3) }, tok);
  await call('POST', `${ES}/calls/${c1.id}/consignments`, { direction: 'inbound', customerId: cust.id, description: 'Building supplies, 2 pallets', tonnes: 1.8, cubicMetres: 3.2 }, tok);
  await call('POST', `${ES}/calls/${c1.id}/complete`, {}, tok);
  await call('POST', `${ES}/calls`, { vessel: 'MV Norfolk Trader', callDate: pr(6) }, tok);
  await call('POST', `${ES}/calls`, { vessel: 'MV Island Trader', callDate: pr(20) }, tok);
  const b = await call('POST', `${ES}/radio`, { customerId: cust.id, slot: 'breakfast', spotsPerDay: 2, startDate: pr(1), endDate: pr(5), script: 'Bluewater Cafe now opens at 7am. Coffee and fresh scones.' }, tok);
  await call('POST', `${ES}/radio/${b.id}/decide`, { decision: 'approve' }, tok);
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
  await safe('es', async () => { if (await openMenu('Utilities, Registry & Enterprises')) { if (await tap('Cargo, landings and radio', true)) await shot('07-resident-cargo-landings-radio.png'); } });
  await safe('cargo', async () => { if (await tap('Ship cargo out', true)) { await sleep(1500); await tap('MV Norfolk Trader', false); const f = page.locator('input').filter({ visible: true }); await f.nth(0).fill('Honey for export, 40 cases'); await f.nth(1).fill('0.8'); await f.nth(2).fill('1.2'); await sleep(800); await shot('08-resident-ship-cargo.png'); await tap('Cancel', true); } });
  await safe('radio', async () => { if (await tap('Advertise on community radio', true)) { await sleep(1200); await tap('Daytime', true); await shot('09-resident-radio-booking.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
