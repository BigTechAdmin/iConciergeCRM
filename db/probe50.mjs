/* Probe for build 50: Changes v13. */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import pw from '/opt/node-tools/node_modules/playwright-core/index.js';
const { chromium } = pw;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = (() => { for (const d of fs.readdirSync('/opt/pw-browsers').filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const p = `/opt/pw-browsers/${d}/${sub}`; if (fs.existsSync(p)) return p; } return null; })();
const TEST_DB = 'lgerp_shot50', API_PORT = Number(process.env.SHOT_API_PORT || 5397), WEB_PORT = 5398, RES_PORT = 5399;
const OUT = process.env.SHOT_OUT || '/root/work50/png'; fs.mkdirSync(OUT, { recursive: true });
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const API = `http://127.0.0.1:${API_PORT}`;
async function call(method, p, body, tok) { const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }
const serve = (dir, port) => http.createServer((req, res) => { const p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(dir, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dir, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(port);
let apiProc, web, res, admin, browser, db;
(async () => {
  const net = await import('net');
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false', SIEM_FORWARD: 'false', SFTP_DISPATCH: 'false', FIELD_SERVICE_AUTO: 'false', AGENCY_DISPATCH: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  web = serve(path.join(ROOT, 'apps', 'web', 'dist'), WEB_PORT);
  res = serve(path.join(ROOT, 'apps', 'mobile', 'dist'), RES_PORT);
  const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).token;
  db = new Pool({ connectionString: testUrl.toString() });
  const cust = (await db.query(`SELECT r.customer_id AS id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.email IS NOT NULL AND c.is_active ORDER BY r.created_at LIMIT 1`)).rows[0];
  await db.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]).catch(() => {});
  await db.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, API);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
  { const inputs = page.locator('input'); await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp'); }
  await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
  if (await page.getByText('Change your password').count()) { const ci = page.locator('input'); await ci.nth(0).fill('lgerp'); await ci.nth(1).fill('Thistle-Harbour-77'); await ci.nth(2).fill('Thistle-Harbour-77'); await page.getByText('Change password', { exact: true }).click(); await sleep(2500); }
  const shot = async (name, opts = {}) => { await sleep(1300); await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }); console.log('shot', name); };
  const sectionBox = async (section) => { const nav = page.locator('#lg-sidebar'); const sec = nav.getByRole('button', { name: new RegExp(`^\\s*${section}`, 'i') }).first(); if ((await sec.getAttribute('aria-expanded')) !== 'true') { await sec.click(); await sleep(500); } return sec.locator('xpath=..'); };
  const menu = async (section, item, folder) => { const box = await sectionBox(section); if (folder) { const f = box.getByRole('button', { name: new RegExp(folder) }).first(); if ((await f.getAttribute('aria-expanded')) !== 'true') { await f.click(); await sleep(500); } } if (item) { await box.getByRole('button', { name: item, exact: true }).first().click(); await sleep(2200); } };
  const safe = async (name, fn) => { try { await fn(); } catch (e) { console.log('skip', name, String(e).slice(0, 160)); for (let k = 0; k < 3; k++) { await page.keyboard.press('Escape').catch(() => {}); await sleep(300); } } };

  const go = async (label) => { const box = page.getByPlaceholder('Search menu or records…'); await box.click(); await box.fill(label); await sleep(1200);
    const nav = page.locator('#lg-sidebar').getByRole('button', { name: label, exact: true }).last(); if (await nav.count()) await nav.click(); else await page.keyboard.press('Enter'); await sleep(2500);
    const clr = page.getByRole('button', { name: /Clear/ }).first(); if (await page.getByPlaceholder('Search menu or records…').inputValue().catch(() => '')) { await page.getByPlaceholder('Search menu or records…').fill('').catch(() => {}); } };

  const P = (p, b, t = tok) => call('POST', p, b, t), G = (p) => call('GET', p, null, tok);
  const one = async (q, a = []) => (await db.query(q, a)).rows[0];
  const tok0 = tok;
  page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 300)));
  const goLabel = async (label) => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'domcontentloaded' }); await sleep(2200);
    const box = page.getByPlaceholder('Search menu or records…'); await box.fill(label); await sleep(1000);
    const items = page.locator('#lg-sidebar [data-menu-key]'); const n = await items.count(); let hit = null;
    for (let i = 0; i < n; i++) { const t = ((await items.nth(i).innerText().catch(() => '')) || '').trim(); if (t === label) { hit = items.nth(i); break; } }
    if (!hit) hit = items.filter({ hasText: label }).first();
    await hit.click(); await sleep(2600); await box.fill('').catch(() => {});
  };
  const val = async (q, a = []) => { const r = (await db.query(q, a)).rows[0]; return r ? Object.values(r)[0] : null; };
  /* ---- An Org Structure with managers, and cost centres linked to it. */
  const op = await val(`SELECT property.operational_structure()`);
  const infra = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 AND name='Infrastructure'`, [op]);
  const dirInfraPos = await val(`SELECT id FROM property.position WHERE title='Director Infrastructure'`);
  const unit = (code, name, kind, parent) => val(`INSERT INTO property.org_unit (code, name, kind, parent_id, structure_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [code, name, kind, parent, op]);
  const WORKS = await unit('WORKS', 'Works & Operations', 'branch', infra), ROADS = await unit('ROADS', 'Roads', 'section', WORKS);
  const position = (num, title, u, up, limit) => val(`INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, purchase_limit, is_manager) VALUES ($1,$2,$3,$4,$5,true) RETURNING id`, [num, title, u, up, limit]);
  const pMgr = await position('P-101', 'Manager Works & Operations', WORKS, dirInfraPos, 20000), pCoord = await position('P-102', 'Coordinator Roads', ROADS, pMgr, 2000);
  const pOff = await position('P-103', 'Roads Officer', ROADS, pCoord, 500);
  await db.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [WORKS, pMgr]); await db.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [ROADS, pCoord]);
  await db.query(`UPDATE property.position SET purchase_limit=100000 WHERE id=$1`, [dirInfraPos]);
  const role = await val(`SELECT id FROM platform.app_role WHERE code='administrator'`);
  const users = {}, emps = {};
  for (const [u, fn, ln, pos] of [['morgan', 'Morgan', 'Ellis', pMgr], ['riley', 'Riley', 'Chen', pCoord], ['robin', 'Robin', 'Tran', pOff]]) {
    users[u] = await val(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password) VALUES ($1,$2,$3,crypt('Test-pass-2026!',gen_salt('bf',6)),$4,true,false) RETURNING id`, [u, `${u}@council.example`, `${fn} ${ln}`, role]);
    emps[u] = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, app_user_id, status, start_date) VALUES ($1,$2,$3,$4,$5,$6,'active','2025-01-01') RETURNING id`, [`E-${u}`, fn, ln, `${u}@council.example`, pos, users[u]]);
  }
  await db.query(`INSERT INTO property.gl_cost_centre (code, name, kind, level, org_unit_id, sort_order) VALUES ('2100','Roads and drainage','function','cost_centre',$1,2100), ('2050','Works & Operations office','function','service_area',$2,2050)`, [ROADS, WORKS]);
  const cc2000 = await val(`SELECT id FROM property.gl_cost_centre WHERE code='2000'`);
  await db.query(`UPDATE property.gl_cost_centre SET parent_id=(SELECT id FROM property.gl_cost_centre WHERE code='2050') WHERE code='2100'`);
  await db.query(`UPDATE property.gl_cost_centre SET parent_id=$1 WHERE code='2050'`, [cc2000]);
  /* Projects and sub projects. */
  const pj = (await P('/api/finance/projects', { code: '0101', name: 'Main Street upgrade', kind: 'capital', approvedBudget: 2400000, startDate: '2026-07-01', endDate: '2028-06-30' })).id;
  for (const [c, n, b] of [['0001', 'Design and approvals', 180000], ['0002', 'Stormwater and kerbs', 920000], ['0003', 'Pavement and footpaths', 1300000]]) await P(`/api/finance/projects/${pj}/sub-projects`, { code: c, name: n, kind: 'stage', approvedBudget: b });
  const pj2 = (await P('/api/finance/projects', { code: '0202', name: 'Timber bridge replacement program', kind: 'grant', approvedBudget: 3100000 })).id;
  for (const [c, n] of [['0001', 'Jones Creek bridge'], ['0002', 'Mill Road bridge']]) await P(`/api/finance/projects/${pj2}/sub-projects`, { code: c, name: n, kind: 'asset' });
  await P('/api/finance/projects', { code: '0305', name: 'Australia Day event', kind: 'program', approvedBudget: 45000 });
  await P('/api/finance/journals', { date: new Date().toISOString().slice(0, 10), narration: 'Design consultant, stage 1', category: 'general', post: true, lines: [{ accountString: '2100-5810-0101-0001', debit: 64500 }, { accountCode: '1100', credit: 64500 }] });
  /* A budget version, by the four parts, month by month. */
  const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
  const vid = (await P('/api/budget/versions', { financialYearId: fy, code: 'OB27', name: 'Original budget 2026-27', kind: 'adopted' })).id;
  const L = (a, d, months, amount) => P(`/api/budget/versions/${vid}/lines`, { accountString: a, description: d, basis: 'incremental', ...(months ? { months } : { amount }) });
  await L('2100-5810-0101-0001', 'Design and approvals', [15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000]);
  await L('2100-5810-0101-0002', 'Stormwater and kerbs', [0, 0, 0, 40000, 60000, 80000, 80000, 80000, 80000, 60000, 40000, 20000]);
  await L('2100-5810-0202-0001', 'Jones Creek bridge', null, 850000);
  await L('2100-5300', 'Road maintenance crew wages', null, 1240000);
  await L('2100-4550', 'Fixing Local Roads grant', null, 600000);
  await L('2050-5400', 'Office materials', null, 38000);
  await L('2050-5300', 'Works office salaries', null, 412000);
  const rtok = (await call('POST', '/api/auth/login', { username: 'riley', password: 'Test-pass-2026!' })).token;
  const line = await val(`SELECT id FROM property.budget_line WHERE version_id=$1 AND description='Stormwater and kerbs'`, [vid]);
  await call('POST', `/api/budget/versions/${vid}/variations`, { lineId: line, reviewKind: 'quarterly', reviewPeriod: 'Q2', amount: 65000, reason: 'More rock than the geotechnical report showed in the stormwater trench' }, rtok);
  const line2 = await val(`SELECT id FROM property.budget_line WHERE version_id=$1 AND description='Road maintenance crew wages'`, [vid]);
  const v2 = await call('POST', `/api/budget/versions/${vid}/variations`, { lineId: line2, reviewKind: 'monthly', reviewPeriod: 'October', amount: -20000, reason: 'Two positions vacant until January' }, rtok);
  const mtok = (await call('POST', '/api/auth/login', { username: 'morgan', password: 'Test-pass-2026!' })).token;
  const a2 = await val(`SELECT approval_id FROM property.budget_variation WHERE reference=$1`, [v2.reference]);
  await call('POST', `/api/approvals/${a2}/approve`, {}, mtok);
  console.log('data', !!vid, !!pj);

  await safe('types', async () => { await goLabel('Manage Request Types'); await sleep(1500);
    await page.locator('tr', { hasText: 'Dog Barking' }).first().getByRole('button').last().click(); await sleep(800);
    await page.getByText('Edit', { exact: true }).filter({ visible: true }).first().click(); await sleep(1800);
    await page.getByRole('button', { name: 'SLA & Routing' }).click(); await sleep(1500);
    const h = page.locator('#sr-officer'); await h.scrollIntoViewIfNeeded(); await page.mouse.wheel(0, 120); await shot('s01-request-type-responsible-officer');
    await page.keyboard.press('Escape'); });
  await safe('setup', async () => { await page.setViewportSize({ width: 1600, height: 1000 }); await goLabel('Set Up Your Council'); await sleep(3500); await shot('s04-set-up-your-council-before-you-start');
    const wb = page.getByText('Workbooks with every dataset').first(); await wb.scrollIntoViewIfNeeded(); await sleep(500); await shot('s05-before-you-start-workbooks-and-civica');
    await page.locator('nav[aria-label="Migration steps"]').getByRole('button', { name: /Chart of Accounts/ }).first().click(); await sleep(2500); await shot('s06-step-export-and-import');
    await page.locator('nav[aria-label="Migration steps"]').getByRole('button', { name: /^Projects/ }).first().click(); await sleep(2000);
    const csv = path.join('/tmp', 'Projects.csv'); fs.writeFileSync(csv, 'Project Code,Name,Kind,Cost Centre,Approved Budget,Start Date,End Date\n0410,Library refurbishment,capital,2050,780000,01/07/2026,30/06/2027\n0411,Playground renewals,capital,2100,240000,01/07/2026,30/06/2027\n0412,Street tree planting,program,2100,95000,01/08/2026,31/05/2027\n');
    await page.locator('input[type="file"]').first().setInputFiles(csv); await sleep(3000);
    for (const label of [/^Next/, /^Continue/]) { const b = page.getByRole('button', { name: label }).first(); if (await b.count()) { await b.click().catch(() => {}); await sleep(1500); } }
    for (const label of [/Check|Preview|Try it/]) { const b = page.getByRole('button', { name: label }).first(); if (await b.count()) { await b.click().catch(() => {}); await sleep(5000); } }
    const real = page.getByRole('button', { name: /Load it for real/ }).first(); if (await real.count()) { await real.click(); await sleep(6000); }
    const dec = page.getByText('Check the results, then accept the import or rewind it').first(); if (await dec.count()) await dec.scrollIntoViewIfNeeded(); await sleep(800);
    await shot('s07-import-results-accept-or-rewind');
    await page.setViewportSize({ width: 1440, height: 900 }); });
  await safe('projects', async () => { await goLabel('Projects and Sub Projects'); await sleep(2500); await shot('s08-projects-and-sub-projects');
    await page.getByText('Main Street upgrade').first().click(); await sleep(2000); await shot('s09-project-and-its-sub-projects'); await page.keyboard.press('Escape'); });
  await safe('cc', async () => { await goLabel('Cost Centres'); await sleep(2500); await shot('s10-cost-centres-numbered-with-org-unit'); });
  await safe('journal', async () => { await goLabel('Journal Entry'); await sleep(2000);
    const first = page.locator('input[aria-label^="Journal line 1 account, Cost centre"]').first(); await first.fill('2100-5810-0101-0003'); await sleep(400);
    await page.locator('input[aria-label^="Journal line 2 account, Natural account"]').first().fill('1100').catch(() => {});
    await page.getByLabel('Reason').fill('Pavement design brought forward from stage 3').catch(() => {});
    const amts = page.locator('input.lg-finance-workspace__journal-entry-input'); await amts.nth(0).fill('12500').catch(() => {}); await amts.nth(3).fill('12500').catch(() => {}); await sleep(800);
    await shot('s11-journal-four-part-account'); });
  await safe('budget', async () => { await page.setViewportSize({ width: 1700, height: 950 }); await goLabel('Budget Preparation'); await sleep(2500);
    await page.locator('select').nth(1).selectOption({ label: 'OB27 Original budget 2026-27 (Adopted)' }).catch(() => {}); await sleep(2500);
    await shot('s12-budget-lines-four-part');
    await page.getByRole('button', { name: 'Edit' }).nth(1).click().catch(() => {}); await sleep(1500); const m = page.getByText('Enter each month').first(); await m.scrollIntoViewIfNeeded().catch(() => {}); await sleep(500); await shot('s13-budget-line-month-by-month');
    await page.getByRole('button', { name: 'Cancel' }).first().click().catch(() => {}); await sleep(600);
    await page.getByRole('button', { name: 'Reviews and variations' }).click(); await sleep(2500); await shot('s14-budget-reviews-and-variations');
    await page.getByRole('button', { name: 'Budget report' }).click(); await sleep(3000); await shot('s15-budget-report-for-council');
    await page.getByRole('button', { name: 'Responsibility' }).click(); await sleep(2500); await shot('s16-budget-responsibility-org-structure');
    await page.setViewportSize({ width: 1440, height: 900 }); });
  await safe('reportpage', async () => {
    const html = await (await fetch(`${API}/api/budget/versions/${vid}/council-report.html`, { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + tok0 } })).text();
    const p2 = await ctx.newPage(); await p2.setViewportSize({ width: 1500, height: 1000 }); await p2.setContent(html); await sleep(800); await p2.screenshot({ path: path.join(OUT, 's17-budget-report-printed.png'), fullPage: true }); await p2.close(); console.log('shot s17'); });
  await safe('req', async () => {
    const rtk = (await call('POST', '/api/auth/login', { username: 'robin', password: 'Test-pass-2026!' })).token;
    const cred = (await call('POST', '/api/ap/creditors', { name: 'Road Supplies Pty Ltd', abn: '53004085616', email: 'sales@roadsupplies.example', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' }, tok0)).id;
    const rq = (await call('POST', '/api/procurement/requisitions', { title: 'Kerb and gutter precast units', suggestedCreditorId: cred, nominatedApproverId: emps.riley, lines: [{ description: 'Precast kerb units', quantity: 120, unitPrice: 42.5, accountString: '2100-5810-0101-0002' }, { description: 'Delivery', quantity: 1, unitPrice: 380, accountString: '2100-5810-0101-0002' }] }, rtk)).id;
    await page.evaluate(() => { try { localStorage.clear(); } catch {} });
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1200);
    await page.evaluate(() => { try { sessionStorage.clear(); } catch {} });
    const signout = page.getByRole('button', { name: /Sign out/ }).first(); if (await signout.count()) { await signout.click().catch(() => {}); await sleep(1500); }
    { const inputs = page.locator('input'); await inputs.nth(0).fill('robin'); await inputs.nth(1).fill('Test-pass-2026!'); }
    await page.getByText('Sign in', { exact: true }).click(); await sleep(3000);
    await goLabel('Requisitions'); await sleep(1500); await page.getByText('Kerb and gutter precast units').first().click(); await sleep(3500);
    await shot('s02-requisition-organisational-unit-delegation-four-part', { fullPage: false });
    const ln = page.getByText('Lines', { exact: true }).first(); await ln.scrollIntoViewIfNeeded().catch(() => {}); await sleep(600); await shot('s03-requisition-lines-four-part-account');
    await page.keyboard.press('Escape'); });
  await browser.close(); web.close(); res.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); res?.close(); apiProc?.kill(); } catch {} process.exit(1); });
