/* Screenshots for build 21a.
 * Usage: DATABASE_URL=… node shot-21a.mjs */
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
const TEST_DB = 'lgerp_shot21a';
const API_PORT = 3196, WEB_PORT = 4296;
const OUT = process.env.SHOT_OUT || '/root/shots21a'; fs.mkdirSync(OUT, { recursive: true });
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
  for (const [k, a] of [['review_days', 28], ['review_fee', 0]]) { await call('PUT', `/api/permit-reviews/rules/${k}`, { amount: a }, tok); await call('POST', `/api/permit-reviews/rules/${k}/confirm`, {}, tok); }
  const types = await call('GET', '/api/permits/types', null, tok);
  const verge = types.find((t) => t.code === 'VERGE_GARDEN'), banner = types.find((t) => t.code === 'HORIZ_BANNER'), tree = types.find((t) => t.code === 'TREE_COUNCIL_VIEW');
  for (const [t, fee] of [[verge, 85], [banner, 220], [tree, 150]]) await call('POST', '/api/permits/types', { ...t, isActive: true, defaultFee: fee }, tok);
  const mk = async (t, cust, desc, status) => {
    const id = (await db.query(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, description, decision_date, refused_reason) VALUES ('P' || lpad((floor(random()*900000)+100000)::text,6,'0'),$1,$2,$3,$4,$5,current_date-3,$6) RETURNING id`, [t.id, status, cust.id, cust.full_name, desc, status === 'refused' ? 'The structure would block the view from the lookout.' : null])).rows[0].id;
    return id;
  };
  const p1 = await mk(tree, custs[0], 'Prune the fig on the reserve to restore the harbour view', 'refused');
  const p2 = await mk(banner, custs[1], 'Banner across Main Street for the spring fair', 'issued');
  await call('POST', `/api/permit-reviews/permits/${p1}`, { grounds: 'Only the two lower limbs need lifting, which keeps the canopy and restores the view from the lookout.' }, tok);
  await call('POST', `/api/permit-reviews/permits/${p2}`, { grounds: 'Condition 4 requires a traffic controller for an overnight installation on a closed street.' }, tok);
  for (const [i, ref, desc, amt] of [[0, 'TR-BOND-101', 'Footpath restoration bond, 12 Example Street', 2500], [1, 'TR-BOND-102', 'Hall hire bond, Community Hall', 500], [2, 'TR-BOND-103', 'Kerb and gutter security, new driveway', 1800]]) {
    const h = (await db.query(`INSERT INTO property.trust_holding (reference, kind, description, amount, received_date, customer_id, holder_name) VALUES ($1,'bond',$2,$3,current_date-60,$4,$5) RETURNING id`, [ref, desc, amt, custs[i].id, custs[i].full_name])).rows[0].id;
    if (i < 2) await call('POST', `/api/bond-claims/holdings/${h}`, { worksCompletedOn: plus(-5), note: 'The works are finished and the area is restored.' }, tok);
  }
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

  await safe('types', async () => { try { await menu('Permits & Approvals', 'Configure Permit Types', 'Setup and Maintenance'); } catch { await menu('Permits & Approvals', 'Configure Permit Types', 'Setup'); } await shot('01-new-approval-types', { fullPage: true }); });
  await safe('rev', async () => { await menu('Permits & Approvals', 'Reviews of Determination'); await shot('02-reviews-of-determination'); });
  await safe('revd', async () => { await page.locator('td', { hasText: 'The refusal' }).first().click(); await sleep(1500); await page.getByRole('button', { name: 'Decide…' }).click(); await sleep(800); await shot('03-review-decided-by-another-officer'); await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await safe('bonds', async () => { try { await menu('Financials', 'Bond Refund Claims', 'Accounts Receivable'); } catch { await menu('Financials', 'Bond Refund Claims'); } await shot('04-bond-refund-claims'); });
  await safe('bondd', async () => { await page.locator('td', { hasText: 'TR-BOND-101' }).first().click(); await sleep(1500); await shot('05-bond-claim'); await page.getByRole('button', { name: 'Close', exact: true }).last().click(); await sleep(800); });
  await browser.close(); web.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); apiProc?.kill(); } catch {} process.exit(1); });
