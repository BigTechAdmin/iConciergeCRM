/* Screenshots for build 21b.
 * Usage: DATABASE_URL=… node shot-21b.mjs */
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
const TEST_DB = 'lgerp_shot21b';
const API_PORT = 3197, WEB_PORT = 4297;
const OUT = process.env.SHOT_OUT || '/root/shots21b'; fs.mkdirSync(OUT, { recursive: true });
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
  const pr = (await db.query(`SELECT r.customer_id, r.property_id FROM property.property_role r WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
  const props = (await db.query(`SELECT id FROM property.property ORDER BY created_at LIMIT 4`)).rows.map((r) => r.id);
  const custs = (await db.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`)).rows;
  for (const c of ['S603', 'S735A', 'S121ZP']) await call('PUT', `/api/certificate-orders/types/${c}`, { residentOrderable: true, autoIssue: c === 'S603' }, tok);
  for (const [k, a] of [['map_extract_fee', 45], ['numbering_fee', 120], ['gipa_formal_fee', 30], ['gipa_formal_days', 20], ['gipa_review_fee', 40], ['gipa_review_days', 15], ['gipa_review_lodge_days', 20], ['gipa_hourly_charge', 30]]) { await call('PUT', `/api/certificate-orders/rules/${k}`, { amount: a }, tok); await call('POST', `/api/certificate-orders/rules/${k}/confirm`, {}, tok); }
  const pay = (inv) => db.query(`UPDATE property.ar_invoice SET balance=0, status='paid' WHERE invoice_number=$1`, [inv]);
  for (const [i, t] of [[0, 'S603'], [1, 'S735A'], [2, 'S121ZP'], [3, 'S603']]) { const o = await call('POST', '/api/certificate-orders', { kind: 'certificate', propertyId: props[i], typeCode: t, customerId: custs[i].id }, tok); if (i < 3 && o.invoiceNumber) await pay(o.invoiceNumber); }
  const m = await call('POST', '/api/certificate-orders', { kind: 'map_extract', propertyId: props[1], customerId: custs[1].id, extractDetail: 'Aerial photo of the lot and neighbours, 2020, A3' }, tok); await pay(m.invoiceNumber);
  await call('GET', '/api/certificate-orders', null, tok);
  await call('POST', '/api/address-requests', { kind: 'new_dwellings', propertyId: props[0], customerId: custs[0].id, consentNumber: 'DA2026/0123', dwellings: 2, proposed: '1/12 and 2/12', reason: 'Two townhouses at the rear of the lot.' }, tok);
  const a2 = await call('POST', '/api/address-requests', { kind: 'change_number', propertyId: props[2], customerId: custs[2].id, reason: 'The house now faces the side street.' }, tok);
  await call('POST', `/api/address-requests/${a2.id}/allocate`, { allocated: '2A Example Lane' }, tok);
  const g1 = await call('POST', '/api/gipa', { kind: 'formal', customerId: custs[0].id, informationSought: 'All correspondence about the drainage easement at 12 Example Street since 2020.' }, tok);
  await call('POST', `/api/gipa/${g1.id}/extend`, { extendedTo: plus(45), reason: 'Third parties named in the correspondence are being consulted.' }, tok);
  await call('POST', '/api/gipa', { kind: 'informal', customerId: custs[1].id, informationSought: 'The approved plans for the boundary fence at 4 Example Road.' }, tok);
  const g3 = await call('POST', '/api/gipa', { kind: 'formal', applicantName: 'A journalist', informationSought: 'Contracts for the pool refurbishment let in 2025.' }, tok);
  await call('POST', `/api/gipa/${g3.id}/decide`, { decision: 'released_part', decisionNote: 'Released in part; commercial in confidence pricing removed.', processingHours: 4, disclosureLog: true }, tok);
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

  await safe('orders', async () => { await menu('Certificates', 'Certificate Orders'); await shot('01-certificate-orders', { fullPage: true }); });
  await safe('orderd', async () => { await page.locator('td', { hasText: 'Paid, ready to issue' }).first().click(); await sleep(1500); await shot('02-order-ready-to-issue'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('num', async () => { try { await menu('Streets', 'Street Numbering Requests', 'Setup and Maintenance'); } catch { await sectionBox('Streets').catch(() => {}); await page.locator('#lg-sidebar').getByText('Street Numbering Requests', { exact: true }).first().click(); await sleep(2200); } await shot('03-street-numbering-requests'); });
  await safe('numd', async () => { await page.locator('td', { hasText: 'Numbers for new dwellings' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Allocate…' }).click(); await sleep(800); await shot('04-allocating-numbers'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('gipa', async () => { await menu('Privacy & Erasure', 'Erasure Requests'); await page.getByRole('tab', { name: 'Information Access (GIPA)' }).click(); await sleep(2000); await shot('05-information-access-gipa', { fullPage: true }); });
  await safe('gipad', async () => { await page.locator('tr', { hasText: 'Lodged' }).filter({ hasText: 'Formal' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Decide…' }).click(); await sleep(800); await shot('06-gipa-decision'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
