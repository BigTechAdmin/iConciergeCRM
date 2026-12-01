/* Screenshots for build 19b.
 * Usage: DATABASE_URL=… node shot-19b.mjs */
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
const TEST_DB = 'lgerp_shot19b';
const API_PORT = 3193, WEB_PORT = 4293;
const OUT = process.env.SHOT_OUT || '/root/shots19b'; fs.mkdirSync(OUT, { recursive: true });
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
  const WC = '/api/workers-comp';
  const yo = (iso) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); const s = m >= 7 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
  const THIS = yo(plus(0)), s0 = +THIS.slice(0, 4), LAST = `${s0 - 1}-${String(s0 % 100).padStart(2, '0')}`;
  for (const y of [LAST, THIS]) for (const [i, p] of [['retail', 1.5], ['construction', 4], ['accommodation', 2.2], ['tourism', 1.9]]) { await call('PUT', `${WC}/rates/${y}/${i}`, { ratePct: p }, tok); await call('POST', `${WC}/rates/${y}/${i}/confirm`, {}, tok); }
  for (const [k, a] of [['min_premium', 500], ['declare_days', 60], ['claim_days', 30]]) { await call('PUT', `${WC}/settings/${k}`, { amount: a }, tok); await call('POST', `${WC}/settings/${k}/confirm`, {}, tok); }
  const e1 = await call('POST', `${WC}/employers`, { customerId: custs[0].id, employerName: 'Pine Store', industryCode: 'retail', abn: '51824753556' }, tok);
  const e2 = await call('POST', `${WC}/employers`, { customerId: custs[1].id, employerName: 'Island Builders', industryCode: 'construction' }, tok);
  const e3 = await call('POST', `${WC}/employers`, { employerName: 'Bounty Lodge', industryCode: 'accommodation' }, tok);
  const p1 = await call('POST', `${WC}/employers/${e1.id}/policies`, { policyYear: LAST, estimatedWages: 200000, estimatedWorkers: 4 }, tok);
  await call('POST', `${WC}/employers/${e1.id}/policies`, { policyYear: THIS, estimatedWages: 220000, estimatedWorkers: 5 }, tok);
  await call('POST', `${WC}/policies/${p1.id}/declare`, { declaredWages: 260000, declaredWorkers: 5 }, tok);
  await call('POST', `${WC}/employers/${e2.id}/policies`, { policyYear: LAST, estimatedWages: 150000 }, tok);
  await call('POST', `${WC}/employers/${e2.id}/policies`, { policyYear: THIS, estimatedWages: 160000 }, tok);
  await call('POST', `${WC}/employers/${e3.id}/policies`, { policyYear: THIS, estimatedWages: 90000 }, tok);
  const c1 = await call('POST', `${WC}/claims`, { employerId: e1.id, workerCustomerId: custs[2].id, injuryDate: `${s0}-03-10`, injury: 'Back strain lifting stock in the store room', lateReason: 'Thought it would heal on its own' }, tok);
  await call('POST', `${WC}/claims/${c1.id}/decide`, { decision: 'accept' }, tok);
  await call('POST', `${WC}/claims/${c1.id}/payments`, { kind: 'weekly', amount: 820, periodFrom: `${s0}-03-10`, periodTo: `${s0}-03-16`, reference: 'EFT 1001' }, tok);
  await call('POST', `${WC}/claims/${c1.id}/payments`, { kind: 'medical', amount: 245.5, payee: 'Island Physiotherapy' }, tok);
  await call('POST', `${WC}/claims`, { employerId: e2.id, workerName: 'Jo Builder', injuryDate: plus(-2), injury: 'Cut hand on a circular saw' }, tok);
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

  await safe('emp', async () => { await menu('Utilities, Registry & Enterprises', 'Workers Comp Employers'); await shot('01-workers-comp-employers'); });
  await safe('empd', async () => { await page.locator('td', { hasText: 'Island Builders' }).first().click(); await sleep(1500); await shot('02-employer-policy-years-declare'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('emp1', async () => { await page.locator('td', { hasText: 'Pine Store' }).first().click(); await sleep(1500); await shot('03-employer-adjusted-premium'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('due', async () => { await menu('Utilities, Registry & Enterprises', 'Wage Declarations Due'); await shot('04-wage-declarations-due'); });
  await safe('claims', async () => { await menu('Utilities, Registry & Enterprises', 'Workers Comp Claims'); await shot('05-workers-comp-claims'); });
  await safe('claim', async () => { await page.locator('td', { hasText: 'Back strain' }).first().click().catch(() => {}); await page.locator('tr', { hasText: 'Accepted' }).first().click(); await sleep(1500); await shot('06-claim-payments'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('rates', async () => { await menu('Utilities, Registry & Enterprises', 'Workers Comp Rates', 'Setup and Maintenance'); await shot('07-workers-comp-rates'); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
