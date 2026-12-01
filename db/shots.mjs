/* Screenshot harness — spawns the API against a throwaway DB, serves the built
 * web app, logs in, and captures the new People & Payroll screens to PNG.
 * Single Node process (background launches get reaped in this sandbox). */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shots';
const API_PORT = 3000;           // web dist expects the API here
const WEB_PORT = 4173;
const OUT = path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// tiny static server for apps/web/dist (SPA fallback to index.html)
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    const ext = path.extname(f);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}

let apiProc, webServer, admin;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('Building a throwaway DB for screenshots…');
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });

  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  // pre-submit Daniel's timesheet so the payroll run has data
  const lr = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
  const token = (await lr.json()).token;
  const AH = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + token };
  const tdb = new Pool({ connectionString: testUrl.toString() });
  const tsId = (await tdb.query(`SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`)).rows[0].id;
  await fetch(`http://127.0.0.1:${API_PORT}/api/time/timesheets/${tsId}/submit`, { method: 'POST', headers: AH });
  // approve the pay run and prepare a Single Touch Payroll event so the STP screen has data
  const runId = (await tdb.query(`SELECT id FROM property.pay_run WHERE reference='PR-2026-14'`)).rows[0].id;
  await fetch(`http://127.0.0.1:${API_PORT}/api/payroll/runs/${runId}/approve`, { method: 'POST', headers: AH });
  // give gloria's linked employee (E0110) a payslip so "My Payslips" shows content
  try {
    const gid = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0110'`)).rows[0].id;
    const has = (await tdb.query(`SELECT 1 FROM property.payslip WHERE pay_run_id=$1 AND employee_id=$2`, [runId, gid])).rowCount;
    if (!has) {
      const ps = (await tdb.query(`INSERT INTO property.payslip (pay_run_id, employee_id, gross, deductions, super_amount, net) VALUES ($1,$2,3187.20,712,366.53,2475.20) RETURNING id`, [runId, gid])).rows[0].id;
      await tdb.query(`INSERT INTO property.payslip_line (payslip_id, category, description, detail, hours, rate, amount, award_clause, sort_order) VALUES
        ($1,'earning','Ordinary hours','Grade 8 Step 3', 72.6, 43.90, 3187.20, 'cl.20A', 1),
        ($1,'deduction','PAYG withholding','ATO Schedule 1 Scale 2', NULL, NULL, 712.00, NULL, 2),
        ($1,'super','Superannuation guarantee','11.5%', NULL, NULL, 366.53, 'cl.24', 3)`, [ps]);
    }
  } catch (e) { console.log('  payslip seed note:', e.message); }
  await tdb.end();
  await fetch(`http://127.0.0.1:${API_PORT}/api/stp/runs/${runId}/prepare`, { method: 'POST', headers: AH });

  webServer = serveWeb();
  await sleep(500);

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  // sign in through the UI (form has bare Username/Password inputs)
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(1000);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('gloria');
  await inputs.nth(1).fill('lgerp');
  await page.getByText('Sign in', { exact: true }).click();
  await sleep(2500);
  await page.waitForLoadState('networkidle');
  await sleep(1000);

  // gloria is forced to change her password on first login — complete it
  if (await page.getByText('Change your password').count()) {
    const ci = page.locator('input');
    await ci.nth(0).fill('lgerp');
    await ci.nth(1).fill('Thistle-Harbour-77');
    await ci.nth(2).fill('Thistle-Harbour-77');
    await page.getByText('Change password', { exact: true }).click();
    await sleep(2500);
    await page.waitForLoadState('networkidle');
    await sleep(1200);
  }

  async function clickExact(label) {
    const loc = page.getByText(label, { exact: true }).filter({ visible: true });
    const n = await loc.count();
    if (!n) { console.log('  (no nav item)', label); return false; }
    await loc.last().click();
    return true;
  }
  async function shot(name, label) {
    // expand the group only if the tab isn't already visible (avoid toggling shut)
    const vis = await page.getByText(label, { exact: true }).filter({ visible: true }).count();
    if (!vis) { await clickExact('People & Payroll'); await sleep(600); }
    await clickExact(label);
    await sleep(1500);
    await page.screenshot({ path: path.join(OUT, name), fullPage: false });
    console.log('  saved', name);
  }

  // Service Requests Kanban board (fresh sidebar, no modals yet)
  try {
    await clickExact('Service Requests'); await sleep(500);
    await clickExact('Kanban Board'); await sleep(1800);
    await page.screenshot({ path: path.join(OUT, '47-sr-kanban.png') });
    console.log('  saved 47-sr-kanban.png');
    await clickExact('Service Requests'); await sleep(300);   // collapse group
  } catch (e) { console.log('  kanban note:', e.message); }

  // Manage Public Holidays (Administration)
  try {
    await clickExact('Administration'); await sleep(500);
    await clickExact('Public Holidays'); await sleep(1500);
    await page.screenshot({ path: path.join(OUT, '48-public-holidays.png') });
    console.log('  saved 48-public-holidays.png');
    await clickExact('Administration'); await sleep(300);   // collapse group
  } catch (e) { console.log('  ph note:', e.message); }

  // My Workspace — Acting Details card (nominate acting staff member)
  try {
    await clickExact('My Workspace'); await sleep(1600);
    try { await page.getByText('Set acting staff member', { exact: true }).filter({ visible: true }).first().click({ timeout: 4000 }); await sleep(700); } catch {}
    await page.screenshot({ path: path.join(OUT, '49-acting-staff.png') });
    console.log('  saved 49-acting-staff.png');
  } catch (e) { console.log('  acting note:', e.message); }

  // 30/31 — Driving Range (captured first, while the sidebar is fresh)
  try {
    await clickExact('Venues & Fields'); await sleep(600);
    await clickExact('Driving Range — Dashboard'); await sleep(1800);
    await page.screenshot({ path: path.join(OUT, '41-range-dashboard.png') });
    console.log('  saved 41-range-dashboard.png');
    await clickExact('Driving Range — Bay Board'); await sleep(1800);
    await page.screenshot({ path: path.join(OUT, '30-range-bay-board.png') });
    console.log('  saved 30-range-bay-board.png');
    await clickExact('Driving Range — Ball Accounts'); await sleep(1500);
    await page.getByText('Open', { exact: true }).filter({ visible: true }).first().click({ timeout: 6000 }); await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '31-range-ball-account.png') });
    console.log('  saved 31-range-ball-account.png');
    await page.mouse.click(40, 40); await sleep(300);

    // phase-2 range screens
    const p2 = [
      ['Driving Range — Coaching', '32-range-coaching.png'],
      ['Driving Range — Programs', '33-range-programs.png'],
      ['Driving Range — Vouchers', '34-range-vouchers.png'],
      ['Driving Range — Payments', '35-range-payments.png'],
      ['Driving Range — Closures', '36-range-closures.png'],
      ['Driving Range — Devices', '37-range-devices.png'],
      ['Driving Range — Notifications', '38-range-notifications.png'],
      ['Driving Range — Households', '39-range-households.png'],
    ];
    for (const [label, file] of p2) {
      try {
        const okv = await page.getByText('Venues & Fields', { exact: true }).filter({ visible: true }).count();
        if (!okv) { await clickExact('Venues & Fields'); await sleep(500); }
        await clickExact(label); await sleep(1600);
        await page.screenshot({ path: path.join(OUT, file) });
        console.log('  saved', file);
      } catch (e) { console.log('  ', file, 'note:', e.message); }
    }
    // Programs — open the Kids Club program panel (sessions + enrolments)
    try {
      await clickExact('Driving Range — Programs'); await sleep(1400);
      await page.getByText('Open', { exact: true }).filter({ visible: true }).first().click({ timeout: 6000 }); await sleep(1300);
      await page.screenshot({ path: path.join(OUT, '40-range-program-detail.png') });
      console.log('  saved 40-range-program-detail.png');
      await page.mouse.click(40, 40); await sleep(300);
    } catch (e) { console.log('  program detail note:', e.message); }
  } catch (e) { console.log('  range note:', e.message); }

  // Permits — register with the staff action menu, and permit types with Edit/Delete
  try {
    await clickExact('Permits & Approvals'); await sleep(500);
    await clickExact('All Permits'); await sleep(1500);
    await page.screenshot({ path: path.join(OUT, '42-permits-register.png') });
    console.log('  saved 42-permits-register.png');
    await clickExact('Configure Permit Types'); await sleep(1500);
    await page.screenshot({ path: path.join(OUT, '43-permit-types.png') });
    console.log('  saved 43-permit-types.png');
    // open the Busking type to show the per-type custom fields manager
    try {
      const row = page.locator('tr', { hasText: 'Busking / street performance' }).first();
      await row.getByText('Edit', { exact: true }).click({ timeout: 5000 });
      await sleep(1400);
      await page.screenshot({ path: path.join(OUT, '44-permit-type-fields.png') });
      console.log('  saved 44-permit-type-fields.png');
      // close the edit modal so it doesn't block later navigation
      try { await page.getByText('Cancel', { exact: true }).filter({ visible: true }).last().click({ timeout: 3000 }); } catch {}
      await sleep(400);
    } catch (e) { console.log('  type-fields note:', e.message); }
  } catch (e) { console.log('  permits note:', e.message); }

  // Property action menu (Show Rates/SRs/Waste/Payments + dangerous dog) & the dog panel
  try {
    // ensure the Property group is expanded, then open Search Properties
    let sp = await page.getByText('Search Properties', { exact: true }).filter({ visible: true }).count();
    // The section is "Properties" now: it was "Property", the only singular
    // among Customers, Streets and Suburbs, and it was renamed together with the
    // heading it opens. See apps/web/src/Modules.ts.
    if (!sp) { try { await page.getByText('Properties', { exact: true }).filter({ visible: true }).first().click({ timeout: 4000 }); await sleep(500); } catch {} }
    await page.getByText('Search Properties', { exact: true }).filter({ visible: true }).first().click({ timeout: 6000 }); await sleep(1800);
    // open the first row action menu
    const cog = page.locator('button', { hasText: '⋯' }).filter({ visible: true }).first();
    await cog.click({ timeout: 5000 }); await sleep(700);
    await page.screenshot({ path: path.join(OUT, '45-property-action-menu.png') });
    console.log('  saved 45-property-action-menu.png');
    // click "Add a dangerous dog" to show the register form
    try {
      await page.getByText('Add a Dangerous Dog', { exact: true }).filter({ visible: true }).first().click({ timeout: 4000 });
      await sleep(1200);
      await page.screenshot({ path: path.join(OUT, '46-dangerous-dog-form.png') });
      console.log('  saved 46-dangerous-dog-form.png');
    } catch (e) { console.log('  dog-form note:', e.message); }
  } catch (e) { console.log('  property note:', e.message); }


  await shot('01-org-structure.png', 'Org Structure');
  await shot('02-positions.png', 'Positions');
  await shot('03-payroll.png', 'Payroll');
  // 11 + 18 — award rules panel (editable) and the rule editor, captured while
  // the Payroll screen is reliably open (the toolbar "Award rules" button is here)
  try {
    await page.getByRole('button', { name: 'Award rules' }).first().click({ timeout: 8000 });
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '11-award-rules.png') });
    console.log('  saved 11-award-rules.png');
    try {
      await page.getByRole('button', { name: 'Edit' }).first().click({ timeout: 6000 });
      await sleep(900);
      await page.screenshot({ path: path.join(OUT, '18-award-rule-edit.png') });
      console.log('  saved 18-award-rule-edit.png');
      await page.mouse.click(40, 40); await sleep(400);   // close editor
    } catch (e) { console.log('  award edit note:', e.message); }
    await page.mouse.click(40, 400); await sleep(400);     // close award panel
  } catch (e) { console.log('  award rules note:', e.message); }
  await shot('04-time.png', 'Time & Attendance');
  await shot('05-whs-report.png', 'WHS Report');
  await shot('06-performance.png', 'Performance');
  await shot('07-recruitment.png', 'Recruitment');
  await shot('08-salary.png', 'Salary Reviews');
  await shot('15-rostering.png', 'Rostering');

  // 12 — Single Touch Payroll register + event detail + payload (modals last-closed)
  try {
    await shot('12-stp-register.png', 'Single Touch Payroll');
    await page.getByText('Open', { exact: true }).filter({ visible: true }).first().click();
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '13-stp-payevent.png') });
    console.log('  saved 13-stp-payevent.png');
    await page.getByText('View payload', { exact: true }).filter({ visible: true }).first().click();
    await sleep(1000);
    await page.screenshot({ path: path.join(OUT, '14-stp-payload.png') });
    console.log('  saved 14-stp-payload.png');
    await page.mouse.click(40, 40); await sleep(300);   // close payload (backdrop)
    await page.mouse.click(40, 40); await sleep(300);   // close event detail (backdrop)
  } catch (e) { console.log('  stp note:', e.message); }

  // 09 — payslip award-clause traceability panel (headline feature)
  await shot('_tmp.png', 'Payroll');
  try {
    await page.getByText('Payslip', { exact: true }).filter({ visible: true }).last().click({ timeout: 6000 });
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '09-payslip-traceability.png') });
    console.log('  saved 09-payslip-traceability.png');
  } catch (e) { console.log('  payslip panel note:', e.message); }

  // 10 — position detail rail with edit / reassign / vacate (authority)
  await shot('_tmp.png', 'Org Structure');
  try {
    await page.getByText('Coordinator Payroll', { exact: true }).filter({ visible: true }).first().click();
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '10-position-editing.png') });
    console.log('  saved 10-position-editing.png');
  } catch (e) { console.log('  position rail note:', e.message); }
  try { fs.unlinkSync(path.join(OUT, '_tmp.png')); } catch {}

  // 19 — Onboarding: start onboarding for a brand-new starter (New person tab)
  await shot('_tmp.png', 'Onboarding');
  try {
    await page.getByText('+ Start onboarding', { exact: true }).filter({ visible: true }).first().click();
    await sleep(900);
    await page.getByText('New person', { exact: true }).filter({ visible: true }).first().click();
    await sleep(700);
    await page.screenshot({ path: path.join(OUT, '19-new-starter.png') });
    console.log('  saved 19-new-starter.png');
    await page.mouse.click(40, 40); await sleep(300);   // close modal
  } catch (e) { console.log('  new-starter note:', e.message); }
  try { fs.unlinkSync(path.join(OUT, '_tmp.png')); } catch {}

  // 16/17 — My Workspace (employee self-service portal): overview + payslips tab
  try {
    await clickExact('My Workspace'); await sleep(1600);
    await page.screenshot({ path: path.join(OUT, '16-my-workspace.png') });
    console.log('  saved 16-my-workspace.png');
    await page.getByText('My Payslips', { exact: true }).filter({ visible: true }).first().click();
    await sleep(1200);
    await page.screenshot({ path: path.join(OUT, '17-my-payslips.png') });
    console.log('  saved 17-my-payslips.png');
    // 27 — My Roster editable (add/edit own shifts)
    try {
      await page.getByText('My Roster', { exact: true }).filter({ visible: true }).first().click(); await sleep(1200);
      await page.screenshot({ path: path.join(OUT, '27-my-roster-edit.png') });
      console.log('  saved 27-my-roster-edit.png');
    } catch (e2) { console.log('  my-roster note:', e2.message); }
  } catch (e) { console.log('  my-workspace note:', e.message); }

  // 28 — Venue Fee Wizard (guided, clickable steps)
  try {
    await clickExact('Fees & Charges'); await sleep(500);
    await clickExact('Fees'); await sleep(1200);            // open the Fees screen first
    await clickExact('Venue Fee Wizard'); await sleep(1400);
    // pick the first venue to reveal the guided stepper
    const sel = page.locator('select').first();
    const opts = await sel.locator('option').count();
    if (opts > 1) { await sel.selectOption({ index: 1 }); await sleep(1600); }
    await page.screenshot({ path: path.join(OUT, '28-venue-fee-wizard.png') });
    console.log('  saved 28-venue-fee-wizard.png');
    // 29 — a section step with the inline "add a custom fee" control opened
    try {
      await page.getByText('Other Fees', { exact: true }).filter({ visible: true }).first().click({ timeout: 6000 }); await sleep(900);
      await page.getByText(/Add a fee to/, {}).filter({ visible: true }).first().click({ timeout: 6000 }); await sleep(700);
      await page.screenshot({ path: path.join(OUT, '29-venue-add-custom-fee.png') });
      console.log('  saved 29-venue-add-custom-fee.png');
    } catch (e2) { console.log('  venue-add note:', e2.message); }
  } catch (e) { console.log('  venue-wizard note:', e.message); }

  // 23/24/25 — Fees & Charges parity: Fee Modules, Fees list, the fee dialog
  try {
    await clickExact('Fees & Charges'); await sleep(600);
    await clickExact('Fee Modules'); await sleep(1500);
    await page.screenshot({ path: path.join(OUT, '23-fee-modules.png') });
    console.log('  saved 23-fee-modules.png');
    await clickExact('Fee Categories'); await sleep(1400);
    await page.screenshot({ path: path.join(OUT, '24-fee-categories.png') });
    console.log('  saved 24-fee-categories.png');
    await clickExact('Fees'); await sleep(1600);
    await page.screenshot({ path: path.join(OUT, '25-fees-list.png') });
    console.log('  saved 25-fees-list.png');
    // open the fee editor by clicking the first fee row → the detailed FY dialog
    try {
      await page.locator('table tbody tr').first().click({ timeout: 6000 });
      await sleep(1300);
      await page.screenshot({ path: path.join(OUT, '26-fee-dialog.png') });
      console.log('  saved 26-fee-dialog.png');
    } catch (e2) { console.log('  fee dialog note:', e2.message); }
  } catch (e) { console.log('  fees note:', e.message); }

  await browser.close();
  await cleanup();
  console.log('Done → ' + OUT);
  process.exit(0);
})().catch(async (e) => { console.error('Fatal:', e); try { await cleanup(); } catch {} process.exit(1); });
