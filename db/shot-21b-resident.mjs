/* Resident app screenshots for build 21b. Usage: DATABASE_URL=… node shot-21b-resident.mjs */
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
const TEST_DB = 'lgerp_shot21b_res', API_PORT = 3000, WEB_PORT = 4299;
const OUT = process.env.SHOT_OUT || '/root/shots21b'; fs.mkdirSync(OUT, { recursive: true });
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
  const pr = (await db.query(`SELECT r.customer_id AS id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.email IS NOT NULL AND c.is_active ORDER BY r.created_at LIMIT 1`)).rows[0];
  const cust = pr;
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);
  const prop = (await db.query(`SELECT property_id FROM property.resident_property_access WHERE customer_id=$1 LIMIT 1`, [cust.id])).rows[0].property_id;
  for (const c of ['S603', 'S735A', 'S121ZP']) await call('PUT', `/api/certificate-orders/types/${c}`, { residentOrderable: true, autoIssue: c === 'S603' }, tok);
  for (const [k, a] of [['map_extract_fee', 45], ['numbering_fee', 120], ['gipa_formal_fee', 30], ['gipa_formal_days', 20], ['gipa_review_fee', 40], ['gipa_review_days', 15], ['gipa_review_lodge_days', 20], ['gipa_hourly_charge', 30]]) { await call('PUT', `/api/certificate-orders/rules/${k}`, { amount: a }, tok); await call('POST', `/api/certificate-orders/rules/${k}/confirm`, {}, tok); }
  const o1 = await call('POST', '/api/certificate-orders', { kind: 'certificate', propertyId: prop, typeCode: 'S603', customerId: cust.id }, tok);
  await db.query(`UPDATE property.ar_invoice SET balance=0, status='paid' WHERE invoice_number=$1`, [o1.invoiceNumber]); await call('GET', '/api/certificate-orders', null, tok);
  await call('POST', '/api/certificate-orders', { kind: 'certificate', propertyId: prop, typeCode: 'S735A', customerId: cust.id }, tok);
  const a1 = await call('POST', '/api/address-requests', { kind: 'new_dwellings', propertyId: prop, customerId: cust.id, consentNumber: 'DA2026/0123', dwellings: 2, reason: 'Two townhouses at the rear of the lot.' }, tok);
  await call('POST', `/api/address-requests/${a1.id}/allocate`, { allocated: '1/12 and 2/12 Example Street', note: 'Display the numbers where they can be seen from the street.' }, tok);
  const g1 = await call('POST', '/api/gipa', { kind: 'formal', customerId: cust.id, informationSought: 'All correspondence about the drainage easement at my property since 2020.' }, tok);
  await call('POST', `/api/gipa/${g1.id}/decide`, { decision: 'released_part', decisionNote: 'Released in part. Personal information of neighbours has been removed.', processingHours: 2 }, tok);
  await call('POST', '/api/gipa', { kind: 'informal', customerId: cust.id, informationSought: 'The approved plans for the fence on my common boundary.' }, tok);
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
  await safe('certs', async () => { if (await openMenu('My Properties')) { if (await tap('Certificates & maps', true)) await shot('07-resident-certificates-and-maps.png'); } });
  await safe('order', async () => { if (await tap('Order a certificate', true)) { await shot('08-resident-order-a-certificate.png'); await tap('Cancel', true); } });
  await safe('num', async () => { if (await openMenu('My Properties')) { if (await tap('Street numbering', true)) await shot('09-resident-street-numbering.png'); } });
  await safe('gipa', async () => { if (await openMenu('My Account')) { if (await tap('Information access', true)) await shot('10-resident-information-access.png'); } });
  await safe('gipaa', async () => { if (await tap('Ask for information', true)) { await tap('Kind of request', false); await sleep(600); await shot('11-resident-ask-for-information.png'); } });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
