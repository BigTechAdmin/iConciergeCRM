/* Probe for build 51: Changes v14. */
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
const TEST_DB = 'lgerp_shot51', API_PORT = Number(process.env.SHOT_API_PORT || 5397), WEB_PORT = 5398, RES_PORT = 5399;
const OUT = process.env.SHOT_OUT || '/root/work51/png'; fs.mkdirSync(OUT, { recursive: true });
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
  /* ---- The council's own periods: period 1 is "Jun 2026", 29 June to 28 July. */
  const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
  const MON = ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May'];
  for (let i = 0; i < 12; i++) await db.query(`UPDATE property.gl_period SET name=$3 WHERE financial_year_id=$1 AND period_no=$2`, [fy, i + 1, `${MON[i]} ${i < 7 ? 2026 : 2027}`]);
  /* ---- An Org Structure: directorate, branch, section, and their managers. */
  const op = await val(`SELECT property.operational_structure()`);
  const unit = (code, name, kind, parent) => val(`INSERT INTO property.org_unit (code, name, kind, parent_id, structure_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [code, name, kind, parent, op]);
  const DIR = await unit('INFRA51', 'Infrastructure Services', 'directorate', null), WORKS = await unit('WORKS', 'Works & Operations', 'branch', DIR), ROADS = await unit('ROADS', 'Roads', 'section', WORKS);
  const position = (num, title, u, up) => val(`INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, is_manager) VALUES ($1,$2,$3,$4,true) RETURNING id`, [num, title, u, up]);
  const pDir = await position('P-100', 'Director Infrastructure Services', DIR, null), pMgr = await position('P-101', 'Manager Works & Operations', WORKS, pDir), pCoord = await position('P-102', 'Coordinator Roads', ROADS, pMgr);
  for (const [u, p] of [[DIR, pDir], [WORKS, pMgr], [ROADS, pCoord]]) await db.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [u, p]);
  const role = await val(`SELECT id FROM platform.app_role WHERE code='administrator'`);
  const users = {}, emps = {};
  for (const [u, fn, ln, pos] of [['dana', 'Dana', 'Whitlam', pDir], ['morgan', 'Morgan', 'Ellis', pMgr], ['riley', 'Riley', 'Chen', pCoord]]) {
    users[u] = await val(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password) VALUES ($1,$2,$3,crypt('Test-pass-2026!',gen_salt('bf',6)),$4,true,false) RETURNING id`, [u, `${u}@council.example`, `${fn} ${ln}`, role]);
    emps[u] = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, app_user_id, status, start_date) VALUES ($1,$2,$3,$4,$5,$6,'active','2025-01-01') RETURNING id`, [`E-${u}`, fn, ln, `${u}@council.example`, pos, users[u]]);
  }
  await db.query(`INSERT INTO property.gl_cost_centre (code, name, kind, level, org_unit_id, sort_order) VALUES ('2100','Roads and drainage','function','cost_centre',$1,2100), ('2050','Works & Operations office','function','service_area',$2,2050)`, [ROADS, WORKS]);
  const pj = (await P('/api/finance/projects', { code: '0101', name: 'Main Street upgrade', kind: 'capital', approvedBudget: 2400000, capitalCategory: 'renewal', fundingSource: 'grants_contributions', statusComment: 'Stormwater stage under way' })).id;
  for (const [c, n] of [['0001', 'Design and approvals'], ['0002', 'Stormwater and kerbs']]) await P(`/api/finance/projects/${pj}/sub-projects`, { code: c, name: n, kind: 'stage' });
  await P('/api/finance/projects', { code: '0202', name: 'Timber bridge replacement', kind: 'capital', capitalCategory: 'new', fundingSource: 'reserves_internal', statusComment: 'Tender awarded' });
  const vid = (await P('/api/budget/versions', { financialYearId: fy, code: 'OB27', name: 'Original budget 2026-27', kind: 'adopted' })).id;
  const L = (a, d, months, amount) => P(`/api/budget/versions/${vid}/lines`, { accountString: a, description: d, basis: 'incremental', ...(months ? { months } : { amount }) });
  await L('2100-5810-0101-0001', 'Design and approvals', Array(12).fill(15000));
  await L('2100-5810-0101-0002', 'Stormwater and kerbs', [0, 0, 0, 40000, 60000, 80000, 80000, 80000, 80000, 60000, 40000, 20000]);
  await L('2100-1400-0101-0002', 'Main Street capital works', null, 1800000);
  await L('2100-1400-0202', 'Timber bridge replacement', null, 950000);
  await L('2100-5300', 'Road maintenance crew wages', null, 1240000);
  await L('2100-4500', 'Roads to Recovery grant', null, 600000);
  await L('2050-5400', 'Office materials', null, 38000);
  await L('2050-5300', 'Works office salaries', null, 412000);
  await L('2050-4400', 'Plant hire to others', null, 85000);
  const rid = (await P(`/api/budget/versions/${vid}/reviews`, { reviewKind: 'quarterly', quarter: 1, closesOn: '2026-10-24' })).id;
  const rtok = (await call('POST', '/api/auth/login', { username: 'riley', password: 'Test-pass-2026!' })).token;
  const mtok = (await call('POST', '/api/auth/login', { username: 'morgan', password: 'Test-pass-2026!' })).token;
  const dtok = (await call('POST', '/api/auth/login', { username: 'dana', password: 'Test-pass-2026!' })).token;
  const ln = (d) => val(`SELECT id FROM property.budget_line WHERE version_id=$1 AND description=$2`, [vid, d]);
  await call('POST', `/api/budget/reviews/${rid}/variations`, { lineId: await ln('Stormwater and kerbs'), amount: 65000, reason: 'More rock than the geotechnical report showed in the stormwater trench', comment: 'Funded from the roads reserve' }, rtok);
  await call('POST', `/api/budget/reviews/${rid}/variations`, { lineId: await ln('Road maintenance crew wages'), amount: -20000, reason: 'Two positions vacant until January' }, rtok);
  await call('POST', `/api/budget/reviews/${rid}/variations`, { lineId: await ln('Roads to Recovery grant'), amount: 120000, reason: 'Additional Roads to Recovery allocation announced in August' }, rtok);
  await call('POST', `/api/budget/reviews/${rid}/variations`, { lineId: await ln('Plant hire to others'), amount: 15000, reason: 'Grader hired to the neighbouring council' }, mtok);
  const cc2100 = await val(`SELECT id FROM property.gl_cost_centre WHERE code='2100'`);
  const sub = await call('POST', `/api/budget/reviews/${rid}/submit/${cc2100}`, { comment: 'Q1 for Roads' }, rtok);
  const a1 = await val(`SELECT t.approval_id FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id WHERE s.cost_centre_id=$1 AND t.step_no=1`, [cc2100]);
  await call('POST', `/api/approvals/${a1}/approve`, {}, mtok);
  console.log('data', !!vid, sub?.approvalReference);
  /* Dead letters, as on her screen. */
  for (let i = 0; i < 8; i++) await db.query(`INSERT INTO platform.job (queue, payload, status, last_error, finished_at) VALUES ('email', '{}'::jsonb, 'failed', 'Could not reach Microsoft to authenticate', now())`);
  await db.query(`INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note) VALUES (now() - interval '3 days', 'failed', NULL, NULL, 'lgerp-api', 'Backed up from Administration, Backups. The backup FAILED (pg_dump exit code 1).'), (now() - interval '2 days', 'failed', NULL, NULL, 'lgerp-api', 'Backed up from Administration, Backups. The backup FAILED (pg_dump exit code 1).'), (now() - interval '1 day', 'success', '/backups/lgerp-production-2026-11-27.dump', 52428800, 'lgerp-api', 'Backed up from Administration, Backups. The backup finished.')`);
  await call('PATCH', '/api/gis/maps', { provider: 'osm', googleApiKey: 'AIzaSyDemoKeyForScreenshot00000000000' }, tok);

  await safe('menu', async () => { await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'domcontentloaded' }); await sleep(2500);
    await menu('Financials', null, 'General Ledger'); await sleep(800); await shot('s01-left-menu-second-level', { clip: { x: 0, y: 0, width: 420, height: 900 } }); });
  await safe('budget', async () => { await page.setViewportSize({ width: 1680, height: 1000 }); await goLabel('Budget Preparation'); await sleep(2500);
    await shot('s02-budget-worksheet-ledger-periods-four-parts');
    const cc = page.locator('fieldset.lg-bud51__segs').getByLabel('Cost Centre'); await cc.uncheck(); await sleep(2200); await shot('s03-worksheet-cost-centre-off-aggregated');
    await cc.check(); await page.locator('fieldset.lg-bud51__segs').getByLabel('Project', { exact: true }).uncheck(); await sleep(2200);
    await page.locator('table.lg-bud51__ws').getByRole('button', { name: 'Edit' }).first().click(); await sleep(1000); await shot('s04-worksheet-edit-a-row-by-period');
    await page.locator('table.lg-bud51__ws').getByRole('button', { name: 'Cancel' }).first().click(); await sleep(600);
    await page.getByRole('button', { name: 'Quarterly reviews', exact: true }).click(); await sleep(2500); await shot('s05-quarterly-review-variations-and-chain', { fullPage: true });
    const sb = page.getByRole('button', { name: 'Submit for approval' }).first(); if (await sb.count()) { await sb.click(); await sleep(2000); const box = page.getByText(/^Submit the review for/).first(); await box.scrollIntoViewIfNeeded(); await sleep(600); await shot('s06-submit-review-chain-preview-nominee'); await page.getByRole('button', { name: 'Cancel' }).last().click(); }
    await page.getByRole('button', { name: 'Budget settings', exact: true }).click(); await sleep(2500); await shot('s07-budget-settings-approval-chain', { fullPage: true });
    /* A year with no budget. */
    const fy2 = await val(`SELECT id FROM property.financial_year WHERE id <> $1 AND NOT EXISTS (SELECT 1 FROM property.budget_version v WHERE v.financial_year_id=financial_year.id) ORDER BY start_date DESC LIMIT 1`, [fy]);
    if (fy2) { await page.getByRole('button', { name: 'Worksheet', exact: true }).click(); await sleep(800); await page.getByLabel('Financial year').selectOption(fy2); await sleep(2200); await shot('s08-no-budget-yet-how-to-start'); }
    await page.setViewportSize({ width: 1440, height: 900 }); });
  await safe('qbrs', async () => {
    const html = await (await fetch(`${API}/api/budget/reviews/${rid}/qbrs.html`, { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + tok } })).text();
    const f = '/tmp/qbrs51.html'; fs.writeFileSync(f, html);
    const p2 = await ctx.newPage(); await p2.setViewportSize({ width: 1400, height: 1000 }); await p2.goto('file://' + f); await sleep(800);
    await p2.screenshot({ path: path.join(OUT, 's09-qbrs-rao-statement-and-overview.png') }); console.log('shot qbrs1');
    await p2.getByText('Income and expenses budget review statement').first().scrollIntoViewIfNeeded(); await sleep(400); await p2.screenshot({ path: path.join(OUT, 's10-qbrs-income-and-expenses.png') }); console.log('shot qbrs2');
    await p2.getByText('Capital budget review statement').first().scrollIntoViewIfNeeded(); await sleep(400); await p2.screenshot({ path: path.join(OUT, 's11-qbrs-capital-and-cash.png') }); console.log('shot qbrs3');
    await p2.getByText('Recommended variations', { exact: true }).first().scrollIntoViewIfNeeded(); await sleep(400); await p2.screenshot({ path: path.join(OUT, 's12-qbrs-kpis-recommended-variations.png') }); console.log('shot qbrs4');
    await p2.pdf?.({ path: path.join(OUT, 'QBRS-Q1-example.pdf'), landscape: true, format: 'A4', printBackground: true }).catch(() => {});
    await p2.close(); });
  await safe('gis', async () => { await goLabel('Maps, GIS, SMS & Microsoft 365'); await sleep(2000); const g = page.getByText('Default map and address search').first(); await g.scrollIntoViewIfNeeded(); await sleep(500); await shot('s13-gis-default-map-provider'); });
  await safe('integrations', async () => { await goLabel('Integrations'); await sleep(2500); const m = page.getByText('Maps and GIS', { exact: true }).first(); await m.click().catch(() => {}); await sleep(1800); await shot('s14-integrations-default-map'); });
  await safe('grid', async () => { await goLabel('Audit Trail'); await sleep(3500); await shot('s15-grid-sticky-pager-page-size'); });
  await safe('guide', async () => { await page.setViewportSize({ width: 1600, height: 1000 }); await goLabel('Set Up Your Council'); await sleep(3500);
    await page.getByRole('button', { name: 'Open the implementation guide' }).click(); await sleep(1500); await shot('s17-implementation-guide');
    await page.locator('.lg-guide__toc').getByRole('button', { name: /Data migration/ }).click(); await sleep(1000); await shot('s18-guide-data-migration-chapter');
    await page.locator('nav[aria-label="Migration steps"]').getByRole('button', { name: /Chart of Accounts/ }).first().click(); await sleep(2500);
    await page.getByRole('button', { name: /Show the implementation guide for this step/ }).click(); await sleep(1000); await shot('s19-step-with-its-guide-section');
    await page.setViewportSize({ width: 1440, height: 900 }); });
  await safe('health', async () => { await goLabel('System Health'); await sleep(2500);
    const run = page.getByRole('button', { name: 'Run checks now' }); await run.click(); await sleep(4000);
    const q = page.getByText('Background job queue').last(); await q.scrollIntoViewIfNeeded(); await sleep(500); await shot('s20-system-health-dead-letters-clear-retry');
    const clr = page.getByRole('button', { name: 'Clear' }).first(); await clr.click(); await sleep(600); await page.getByPlaceholder('Why they can be set aside').fill('Test emails sent before Microsoft 365 was connected'); await page.getByRole('button', { name: 'Set aside' }).click(); await sleep(3500);
    await page.evaluate(() => window.scrollTo(0, 0)); await sleep(500); await shot('s21-system-health-after-clearing'); });
  await safe('backups', async () => { await goLabel('Backups'); await sleep(2500);
    { const c = page.locator('tbody tr').filter({ visible: true }).first().getByRole('button', { name: 'Row actions' }); await c.scrollIntoViewIfNeeded(); await sleep(900); await c.click(); } await sleep(800);
    await page.getByRole('menuitem', { name: 'View' }).first().click(); await sleep(1200); await shot('s16-grid-view-record'); await page.keyboard.press('Escape'); await sleep(800);
    { const c = page.locator('tbody tr').filter({ visible: true }).nth(1).getByRole('button', { name: 'Row actions' }); await c.scrollIntoViewIfNeeded(); await sleep(900); await c.click(); } await sleep(800);
    await page.getByRole('menuitem', { name: 'Delete' }).first().click(); await sleep(1200); await shot('s23-backups-delete-record');
    await page.getByRole('button', { name: 'Cancel' }).last().click(); await sleep(600); await page.evaluate(() => window.scrollTo(0, 0));
    await shot('s22-backups-container-fix-steps', { fullPage: true }); });
  await browser.close(); web.close(); res.close(); apiProc.kill(); await db.end();
  await sleep(500); await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end();
})().catch(async (e) => { console.error(e); try { await browser?.close(); } catch {} try { web?.close(); res?.close(); apiProc?.kill(); } catch {} process.exit(1); });
