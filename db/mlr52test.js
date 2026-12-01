#!/usr/bin/env node
/* =============================================================================
 * Build 52: Changes for Claude, version 15.
 *
 *   1  Financials has Budgeting, GL Setup and Financial Statements folders
 *   2  Budget vs Actual and My Budgets follow the Budget Preparation model;
 *      the old Budgets screen and account-based quarterly panel are gone
 *   3  The financial year runs 1 July to 30 June (a council setting), and its
 *      periods are built from it
 *   4  Payroll costing by the four-part account number, project optional
 *   5  Buttons line up; long drop-downs search as you type
 *   6  The parts of the account number are named by the council
 *   7  Tracking categories: values, rules per natural account, validation on
 *      posting, balancing per fund, flow from order to bill to ledger, and the
 *      enquiry with AND / OR, roll-ups and CSV
 *
 * A throwaway database and the API started on it. Email stays off.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr52';
const PORT = 5580;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr52-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer()); const t = buf.toString('utf8'); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, buf, type: r.headers.get('content-type') || '' };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.MLR52_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0513_fiscal_year_tracking_payroll_coding_52.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const fw = read('apps/web/src/FinanceWorkspace.tsx');
  ok('Financials has a Budgeting folder: Budget Preparation, Budget vs Actual, My Budgets and the Quarterly Review', /'Budgeting': \['budgetprep', 'budget', 'mybudget', 'qbrs'/.test(fw));
  ok('…a Financial Statements folder with the statements, BAS and the annual statements', /'Financial Statements': \['statements', 'annual'[^\]]*'bas'/.test(fw));
  ok('…and a GL Setup folder with cost centres, finance controls, fiscal periods, projects and tracking categories', /'GL Setup': \[[^\]]*'costcentres'[^\]]*'projects'[^\]]*'periods'[^\]]*'controls'[^\]]*'tracking'/.test(fw));
  ok('The old Budgets screen, which changed the ledger budget directly, is gone', !/\{ key: 'budgets'/.test(fw) && !/function BudgetEntry/.test(fw));
  ok('Budget vs Actual and My Budgets both read the Budget Preparation budget', /<BudgetActualView /.test(fw) && /<BudgetActualView mine/.test(read('apps/web/src/BudgetPrep.tsx')));
  ok('The Quarterly Review is the Budget Preparation review, not a second one', /<QuarterlyReviewsHub /.test(fw));
  const app = read('apps/web/src/App.tsx');
  ok('The left menu builds the folders from the same list', /FINANCE_FOLDERS/.test(app) && /keep: true/.test(app));
  const gs = read('apps/web/src/GlSetup.tsx');
  ok('GL Setup sets the financial year and names the four parts of the account number', /export function FinancialYearSetup/.test(gs) && /export function AccountPartsSetup/.test(gs));
  ok('…and keeps the tracking categories, their values and rules', /export function TrackingSetup/.test(gs) && /HIDDEN/.test(gs) && /REQUIRED/.test(gs));
  ok('Ledger, order, bill and invoice lines offer the tags the account asks for', ['FinanceWorkspace', 'ProcurementWorkspace', 'ApWorkspace', 'ArWorkspace'].every((f) => /<TrackingFields /.test(read(`apps/web/src/${f}.tsx`))));
  const px = read('apps/web/src/PayrollExtras.tsx');
  ok('Payroll costing uses the four-part account number and splits', /export function PayrollCosting/.test(px) && /<AccountCode4 /.test(px));
  ok('The account number entry names the parts the council\'s way', /names/.test(read('apps/web/src/AccountCode4.tsx')));
  const ss = read('apps/web/src/selectSearch.ts');
  ok('Every long drop-down searches as you type', /const THRESHOLD = 10/.test(ss) && /installSelectSearch\(\)/.test(read('apps/web/src/main.tsx')) && /role', 'listbox'/.test(ss));
  const css = read('apps/web/src/styles/components.css');
  ok('Boxes and buttons in a row line up, and a drop-down is sized to its choices', /align-items: flex-end/.test(css) && /min-height: 38px/.test(css) && /select\.lg-input \{ min-width: 11rem/.test(css));
  ok('Nothing new is written with long dashes', ![gs, ss].some((t) => /[–—]/.test(t)));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR52_LOG ? ['ignore', fs.openSync(process.env.MLR52_LOG, 'w'), fs.openSync(process.env.MLR52_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    const cfo = gloria;
    section('2. The financial year runs 1 July to 30 June');
    let r = await api('GET', '/api/finance/setup/settings', null, gloria);
    ok('The council\'s year starts on 1 July', r.status === 200 && r.body.fyStartMonth === 7 && r.body.fyStartDay === 1 && /1 July to the last day of June/.test(r.body.fyDescription), msg(r));
    const years = (await api('GET', '/api/finance/setup/years', null, gloria)).body || [];
    const cur = years.find((y) => y.isCurrent) || years[0];
    ok('Each year is dated 1 July to 30 June, with its twelve periods', years.length && years.every((y) => y.datesRight && y.periodsRight), JSON.stringify(years.map((y) => [y.code, y.startDate, y.endDate, y.periods, y.offPeriods])));
    const p1 = await row(`SELECT start_date::text AS s, end_date::text AS e FROM property.gl_period WHERE financial_year_id=$1 AND period_no=1`, [cur.id]);
    const p12 = await row(`SELECT start_date::text AS s, end_date::text AS e FROM property.gl_period WHERE financial_year_id=$1 AND period_no=12`, [cur.id]);
    ok('Period 1 is July, period 12 is June', /-07-01$/.test(p1.s) && /-07-31$/.test(p1.e) && /-06-01$/.test(p12.s) && /-06-30$/.test(p12.e), JSON.stringify([p1, p12]));
    /* A year dated like hers, 29/06 to 28/06, is put right by rebuilding its periods. */
    const yr = await val(`INSERT INTO property.financial_year (code, label, start_date, end_date, is_current) VALUES ('FY52T', 'FY 2030-31 (test)', '2030-06-29', '2031-06-28', false) RETURNING id`);
    const bad = (await api('GET', '/api/finance/setup/years', null, gloria)).body.find((y) => y.id === yr);
    ok('A year dated 29 June to 28 June is shown as not following the council\'s year', bad && !bad.datesRight && bad.expectedStart === '2030-07-01' && bad.expectedEnd === '2031-06-30', JSON.stringify(bad));
    r = await api('POST', `/api/finance/setup/years/${yr}/rebuild-periods`, { fixDates: true }, gloria);
    const fixed = await row(`SELECT start_date::text AS s, end_date::text AS e, (SELECT min(start_date)::text FROM property.gl_period WHERE financial_year_id=$1) AS p1 FROM property.financial_year WHERE id=$1`, [yr]);
    ok('…and finance puts its dates right and rebuilds its periods from 1 July', r.status < 300 && fixed.s === '2030-07-01' && fixed.e === '2031-06-30' && fixed.p1 === '2030-07-01' && r.body.periods?.length === 12, `${msg(r)} ${JSON.stringify(fixed)}`);
    ok('A new year gets its periods as soon as it is made', Number(await val(`SELECT count(*) FROM property.gl_period WHERE financial_year_id=$1`, [yr])) === 12);
    r = await api('PUT', '/api/finance/setup/settings', { fyStartMonth: 13 }, gloria);
    ok('The start month is checked', r.status === 400);

    section('3. The parts of the account number are the council\'s to name');
    r = await api('PUT', '/api/finance/setup/settings', { segmentNames: { costCentre: 'Cost Centre', account: 'Account or Resource', project: 'Service', subProject: 'Sub Service' } }, gloria);
    ok('Finance names the four parts', r.status < 300 && r.body.segmentNames.project === 'Service', msg(r));
    const seg = (await api('GET', '/api/finance/coding-segments', null, gloria)).body;
    ok('…and every account number entry uses the names', seg?.names?.account === 'Account or Resource' && seg.names.subProject === 'Sub Service', JSON.stringify(seg?.names));
    await api('PUT', '/api/finance/setup/settings', { segmentNames: { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project' } }, gloria);

    section('4. Tracking categories and values');
    let cats = (await api('GET', '/api/finance/setup/tracking', null, gloria)).body || [];
    const cat = (code) => cats.find((k) => k.code === code);
    ok('FUND, GRANT, ASSET, WARD, WORK_TYPE and FLEET are there', ['FUND', 'GRANT', 'ASSET', 'WARD', 'WORK_TYPE', 'FLEET'].every((c) => cat(c)), cats.map((k) => k.code).join(','));
    ok('…FUND balances by value, with the council\'s funds as its values', cat('FUND').balancePerValue && ['GENERAL', 'WATER', 'SEWER', 'DEVCON'].every((v) => cat('FUND').values.some((x) => x.code === v)));
    r = await api('POST', `/api/finance/setup/tracking/categories/${cat('WARD').id}/import`, { source: 'ward' }, gloria);
    ok('Values can be brought in from the council\'s own registers', r.status < 300 && typeof r.body.found === 'number', msg(r));
    const G = cat('GRANT').id;
    const gParent = (await api('POST', '/api/finance/setup/tracking/values', { categoryId: G, code: 'ROADS', description: 'Roads grants' }, gloria)).body?.id;
    const gR2R = (await api('POST', '/api/finance/setup/tracking/values', { categoryId: G, code: 'R2R', description: 'Roads to Recovery', parentId: gParent }, gloria)).body?.id;
    const gOld = (await api('POST', '/api/finance/setup/tracking/values', { categoryId: G, code: 'OLD', description: 'A finished grant', validFrom: '2020-07-01', validTo: '2021-06-30' }, gloria)).body?.id;
    ok('Finance adds values, one rolling up into another, with dates they are valid', gParent && gR2R && gOld);
    ok('…a value cannot be valid to a date before it is valid from', (await api('POST', '/api/finance/setup/tracking/values', { categoryId: G, code: 'BAD', description: 'Backwards', validFrom: '2026-07-01', validTo: '2026-01-01' }, gloria)).status === 400);
    ok('…and rolls up only into a value of its own category', (await api('POST', '/api/finance/setup/tracking/values', { categoryId: cat('WARD').id, code: 'W9', description: 'Wrong parent', parentId: gParent }, gloria)).status === 400);
    const wt = cat('WORK_TYPE').id;
    const wtCap = cat('WORK_TYPE').values.find((v) => v.code === 'CAPITAL').id;
    const wtOff = (await api('POST', '/api/finance/setup/tracking/values', { categoryId: wt, code: 'RETIRED', description: 'No longer used' }, gloria)).body?.id;
    await api('POST', '/api/finance/setup/tracking/values', { id: wtOff, categoryId: wt, code: 'RETIRED', description: 'No longer used', isActive: false }, gloria);
    ok('A category needs a proper code', (await api('POST', '/api/finance/setup/tracking/categories', { code: '9X', name: 'Bad' }, gloria)).status === 400);
    const proj = (await api('POST', '/api/finance/setup/tracking/categories', { code: 'PROGRAM', name: 'Program', description: 'Council program' }, gloria));
    ok('…and a council adds its own category', proj.status < 300 && proj.body.id, msg(proj));

    section('5. Rules by natural account');
    const a5400 = await val(`SELECT id FROM property.gl_account WHERE code='5400'`);
    const a1100 = await val(`SELECT id FROM property.gl_account WHERE code='1100'`);
    r = await api('POST', '/api/finance/setup/tracking/rules', { accountId: a5400, categoryId: G, requirement: 'REQUIRED' }, gloria);
    ok('Finance makes GRANT required on an account', r.status < 300, msg(r));
    await api('POST', '/api/finance/setup/tracking/rules', { accountId: a5400, categoryId: wt, requirement: 'OPTIONAL', defaultValueId: wtCap }, gloria);
    await api('POST', '/api/finance/setup/tracking/rules', { accountId: a5400, categoryId: cat('FLEET').id, requirement: 'HIDDEN' }, gloria);
    ok('…a default must be a value of the same category', (await api('POST', '/api/finance/setup/tracking/rules', { accountId: a5400, categoryId: wt, requirement: 'OPTIONAL', defaultValueId: gR2R }, gloria)).status === 400);
    let fields = (await api('GET', '/api/finance/setup/tracking/fields?accountCode=5400', null, gloria)).body || [];
    ok('The entry form for that account asks for GRANT, offers WORK_TYPE with its default, and hides FLEET', fields.find((f) => f.code === 'GRANT')?.requirement === 'REQUIRED' && fields.find((f) => f.code === 'WORK_TYPE')?.defaultValueId === wtCap && !fields.some((f) => f.code === 'FLEET'), JSON.stringify(fields.map((f) => [f.code, f.requirement])));
    ok('…and offers only values valid that day', !fields.find((f) => f.code === 'GRANT').values.some((v) => v.code === 'OLD') && (await api('GET', '/api/finance/setup/tracking/fields?accountCode=5400&date=2021-01-01', null, gloria)).body.find((f) => f.code === 'GRANT').values.some((v) => v.code === 'OLD'));
    const rules = (await api('GET', `/api/finance/setup/tracking/rules?accountId=${a5400}`, null, gloria)).body || [];
    ok('The rules are listed for the account', rules.length >= 3, JSON.stringify(rules).slice(0, 200));

    section('6. Validation when a journal is posted');
    const jr = (narr, l1, l2) => api('POST', '/api/finance/journals', { narration: narr, lines: [{ accountCode: '5400', debit: 120, costCentreCode: '5020', ...l1 }, { accountCode: '1100', credit: 120, ...l2 }] }, cfo);
    r = await jr('No grant tag');
    ok('A line on an account that requires GRANT is refused without it', r.status === 400 && /needs a .*Grant/i.test(msg(r)), msg(r));
    r = await jr('An old grant', { tracking: { GRANT: 'OLD' } });
    ok('…a value outside its dates is refused', r.status === 400 && /valid 2020-07-01 to 2021-06-30/.test(msg(r)), msg(r));
    r = await jr('A retired work type', { tracking: { GRANT: 'R2R', WORK_TYPE: 'RETIRED' } });
    ok('…a value switched off is refused', r.status === 400 && /switched off/.test(msg(r)), msg(r));
    r = await jr('A wrong category', { tracking: { NOPE: 'X', GRANT: 'R2R' } });
    ok('…so is a category that does not exist', r.status === 400 && /no tracking category/.test(msg(r)), msg(r));
    r = await jr('Roads to Recovery repairs', { tracking: { GRANT: 'R2R', WARD: undefined } });
    ok('A tagged journal posts', r.status < 300, msg(r));
    const j1 = r.body?.id;
    const tags1 = (await tdb.query(`SELECT k.code AS cat, v.code FROM property.transaction_line_tracking t JOIN property.gl_entry e ON e.id=t.line_id AND t.line_type='GL' JOIN property.tracking_category k ON k.id=t.category_id JOIN property.tracking_value v ON v.id=t.value_id WHERE e.journal_id=$1 AND e.account_id=$2`, [j1, a5400])).rows;
    ok('…its line carries the GRANT tag and the default WORK_TYPE', tags1.some((t) => t.cat === 'GRANT' && t.code === 'R2R') && tags1.some((t) => t.cat === 'WORK_TYPE' && t.code === 'CAPITAL'), JSON.stringify(tags1));
    const det = (await api('GET', `/api/finance/journals/${j1}`, null, gloria)).body;
    ok('…and the journal shows its tags', JSON.stringify(det || {}).includes('R2R'), JSON.stringify(det).slice(0, 300));

    section('7. Balancing by fund');
    r = await api('POST', '/api/finance/journals', { narration: 'Developer contributions half tagged', lines: [{ accountCode: '1100', debit: 80, tracking: { FUND: 'DEVCON' } }, { accountCode: '4400', credit: 80 }] }, cfo);
    ok('Lines tagged with a fund that is not a ledger fund must balance among themselves', r.status === 400 && /do not balance/.test(msg(r)), msg(r));
    r = await api('POST', '/api/finance/journals', { narration: 'Developer contributions received', lines: [{ accountCode: '1100', debit: 80, tracking: { FUND: 'DEVCON' } }, { accountCode: '4400', credit: 80, tracking: { FUND: 'DEVCON' } }] }, cfo);
    ok('…and post when they do', r.status < 300, msg(r));
    const mkA = async (code, name, accountType) => { await api('POST', '/api/finance/accounts', { code, name, accountType }, gloria); return val(`SELECT id FROM property.gl_account WHERE code=$1`, [code]); };
    const ifG = await mkA('1891', 'Interfund, Water Fund (in the General Fund)', 'asset');
    const ifW = await mkA('2891', 'Interfund, General Fund (in the Water Fund)', 'liability');
    await api('POST', '/api/finance/interfund', { fund: 'water', fundAccountId: ifW, generalAccountId: ifG }, gloria);
    r = await api('POST', '/api/finance/journals', { narration: 'Water fund pays for general fund work', lines: [{ accountCode: '5400', debit: 60, costCentreCode: '5020', tracking: { GRANT: 'R2R', FUND: 'GENERAL' } }, { accountCode: '1100', credit: 60, tracking: { FUND: 'WATER' } }] }, cfo);
    const jw = r.body?.id;
    const funds = jw ? (await tdb.query(`SELECT fund, sum(debit)::numeric(14,2) AS d, sum(credit)::numeric(14,2) AS c FROM property.gl_entry WHERE journal_id=$1 GROUP BY fund ORDER BY fund`, [jw])).rows : [];
    ok('Across the council\'s funds, the inter-fund lines are added so each fund balances', r.status < 300 && funds.length >= 2 && funds.every((f) => f.d === f.c), `${msg(r)} ${JSON.stringify(funds)}`);

    section('8. From order to bill to ledger, and invoices');
    const creditorId = await val(`SELECT id FROM property.ap_creditor ORDER BY created_at LIMIT 1`);
    r = await api('POST', '/api/procurement/orders', { creditorId, lines: [{ description: 'Gravel for R2R', quantity: 10, unitPrice: 50, accountId: a5400, costCentreCode: '5020', tracking: { GRANT: 'R2R', WORK_TYPE: 'RENEWAL' } }] }, gloria);
    ok('An order line carries its tags', r.status < 300, msg(r));
    const poId = r.body?.id;
    const poLine = await val(`SELECT id FROM property.purchase_order_line WHERE po_id=$1 LIMIT 1`, [poId]);
    const po = (await api('GET', `/api/procurement/orders/${poId}`, null, gloria)).body;
    ok('…and shows them', JSON.stringify(po?.lines || []).includes('R2R'), JSON.stringify(po?.lines).slice(0, 300));
    r = await api('POST', '/api/ap/bills', { creditorId, supplierRef: 'TRK-52', invoiceDate: new Date().toISOString().slice(0, 10), lines: [{ description: 'Gravel for R2R', amount: 500, taxable: false, expenseAccountCode: '5400', costCentreCode: '5020', poLineId: poLine }] }, gloria);
    ok('The bill for the order is entered with no tags typed', r.status < 300, msg(r));
    const bill = (await api('GET', `/api/ap/bills/${r.body?.id}`, null, gloria)).body;
    ok('…its line takes the order line\'s tags', JSON.stringify(bill?.lines || []).includes('RENEWAL'), JSON.stringify(bill?.lines).slice(0, 300));
    const billJ = await val(`SELECT gl_journal_id FROM property.ap_invoice WHERE id=$1`, [r.body?.id]);
    const billTags = (await tdb.query(`SELECT v.code FROM property.transaction_line_tracking t JOIN property.gl_entry e ON e.id=t.line_id AND t.line_type='GL' JOIN property.tracking_value v ON v.id=t.value_id WHERE e.journal_id=$1`, [billJ])).rows.map((x) => x.code);
    ok('…and so does its ledger line', billTags.includes('R2R') && billTags.includes('RENEWAL'), JSON.stringify(billTags));
    r = await api('POST', '/api/ap/bills', { creditorId, supplierRef: 'TRK-52b', invoiceDate: new Date().toISOString().slice(0, 10), lines: [{ description: 'Untagged gravel', amount: 100, taxable: false, expenseAccountCode: '5400', costCentreCode: '5020' }] }, gloria);
    ok('A bill line on that account without a GRANT is refused', r.status === 400 && /Grant/.test(msg(r)), msg(r));
    const debtorId = await val(`SELECT id FROM property.ar_debtor ORDER BY created_at LIMIT 1`);
    r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: new Date().toISOString().slice(0, 10), description: 'Ward hall hire', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 200, taxable: false, accountString: '5020-4400', tracking: { WORK_TYPE: 'OPERATING' } }] }, gloria);
    ok('An invoice line takes a four-part account number and tags', r.status < 300, msg(r));
    const inv = (await api('GET', `/api/ar/invoices/${r.body?.id}`, null, gloria)).body;
    ok('…and keeps them', /5020-4400/.test(JSON.stringify(inv?.lines || [])) && JSON.stringify(inv?.lines || []).includes('OPERATING'), JSON.stringify(inv?.lines).slice(0, 300));

    section('9. Payroll costing by the four-part account number');
    await api('POST', '/api/finance/projects', { code: '0521', name: 'Pathway renewal (52)', kind: 'capital', capitalCategory: 'renewal', fundingSource: 'reserves_internal' }, gloria);
    const emp = await val(`SELECT id FROM property.employee WHERE employee_number='E0500'`);
    r = await api('PUT', `/api/payroll/employees/${emp}/costing`, { splits: [{ accountString: '5020-5300', percent: 60 }, { accountString: '5020-5300-0521', percent: 30 }] }, gloria);
    ok('A split of wages must add up to 100%', r.status === 400 && /100%/.test(msg(r)), msg(r));
    r = await api('PUT', `/api/payroll/employees/${emp}/costing`, { accountString: '5020-5300', tracking: { WORK_TYPE: 'ROUTINE' }, splits: [{ accountString: '5020-5300', percent: 60 }, { accountString: '5020-5300-0521', percent: 40, tracking: { WORK_TYPE: 'CAPITAL' } }] }, gloria);
    ok('Payroll codes an employee\'s wages to a four-part account number, split 60/40 with a project', r.status < 300 && r.body.splits?.length === 2, msg(r));
    const costing = (await api('GET', `/api/payroll/employees/${emp}/costing`, null, gloria)).body;
    ok('…and the costing reads back', /5020-5300/.test(costing?.accountString || '') && costing.splits.some((s) => /0521/.test(s.accountString)), JSON.stringify(costing).slice(0, 300));
    const ts = await val(`SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`);
    if (ts) await api('POST', `/api/time/timesheets/${ts}/submit`, {}, gloria);
    const runId = await val(`SELECT id FROM property.pay_run WHERE reference='PR-2026-14'`);
    r = await api('POST', `/api/payroll/runs/${runId}/approve`, {}, gloria);
    ok('The pay run is approved', r.status < 300, msg(r));
    const pj = await val(`SELECT gl_journal_id FROM property.pay_run WHERE id=$1`, [runId]).catch(() => null);
    const pid = await val(`SELECT id FROM property.gl_project WHERE code='0521'`);
    const projLines = Number(await val(`SELECT count(*) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id WHERE e.project_id=$1 AND j.source='payroll'`, [pid]));
    ok('…and Daniel\'s wages reach the ledger on the project, with the split\'s tag', projLines >= 1 && Number(await val(`SELECT count(*) FROM property.transaction_line_tracking t JOIN property.gl_entry e ON e.id=t.line_id AND t.line_type='GL' JOIN property.gl_journal j ON j.id=e.journal_id WHERE j.source='payroll' AND e.project_id=$1`, [pid])) >= 1, `journal ${pj} lines ${projLines}`);
    r = await api('PUT', `/api/payroll/employees/${emp}/costing`, { accountString: '9999-9999' }, gloria);
    ok('An account number that is not in the chart is refused', r.status === 400, msg(r));

    section('10. The tracking enquiry');
    let q = (await api('GET', '/api/finance/setup/tracking/enquiry?tags=GRANT:R2R', null, gloria)).body;
    ok('The enquiry finds the lines tagged Roads to Recovery', q?.lines?.length >= 3 && q.lines.every((l) => l.tracking.GRANT === 'R2R'), JSON.stringify(q).slice(0, 300));
    q = (await api('GET', '/api/finance/setup/tracking/enquiry?tags=GRANT:ROADS', null, gloria)).body;
    ok('…asking for the parent value finds its children, and the total rolls up', q?.lines?.length >= 3 && q.totals.some((t) => t.tag === 'GRANT:ROADS' && t.rollup), JSON.stringify(q?.totals));
    const and = (await api('GET', '/api/finance/setup/tracking/enquiry?tags=GRANT:R2R,WORK_TYPE:RENEWAL&mode=and', null, gloria)).body;
    const or = (await api('GET', '/api/finance/setup/tracking/enquiry?tags=GRANT:R2R,WORK_TYPE:RENEWAL&mode=or', null, gloria)).body;
    ok('Two tags together (AND) finds fewer lines than either tag (OR)', and.lines.length >= 1 && or.lines.length > and.lines.length && and.lines.every((l) => l.tracking.WORK_TYPE === 'RENEWAL'), `${and?.lines?.length} / ${or?.lines?.length}`);
    ok('…a tag that does not exist is said so', (await api('GET', '/api/finance/setup/tracking/enquiry?tags=GRANT:NOPE', null, gloria)).status === 400);
    const csv = await api('GET', '/api/finance/setup/tracking/enquiry.csv?tags=GRANT:R2R', null, gloria);
    ok('The enquiry exports to CSV with a column for each category', csv.status === 200 && /text\/csv/.test(csv.type) && /Grant/.test(csv.text.split('\n')[0]) && /Work type/.test(csv.text.split('\n')[0]) && /R2R/.test(csv.text), csv.text.slice(0, 200));
    r = await api('DELETE', `/api/finance/setup/tracking/values/${gR2R}`, null, gloria);
    ok('A value that has been used is switched off, not removed', r.status < 300 && r.body.switchedOff, msg(r));
    const unused = (await api('POST', '/api/finance/setup/tracking/values', { categoryId: G, code: 'UNUSED', description: 'Never used' }, gloria)).body?.id;
    r = await api('DELETE', `/api/finance/setup/tracking/values/${unused}`, null, gloria);
    ok('…one never used is removed', r.status < 300 && r.body.removed, msg(r));
    const rid = rules.find((x) => x.code === 'FLEET' || x.categoryId === cat('FLEET').id)?.id;
    if (rid) { r = await api('DELETE', `/api/finance/setup/tracking/rules/${rid}`, null, gloria); ok('A rule can be removed', r.status < 300, msg(r)); }

    section('11. Budget vs Actual and My Budgets follow Budget Preparation');
    r = await api('POST', '/api/budget/versions', { financialYearId: cur.id, code: 'B52', name: 'Budget (build 52)', kind: 'adopted' }, gloria);
    const vid = r.body?.id;
    await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '5020-5400', description: 'Materials', amount: 12000 }, gloria);
    const ba = (await api('GET', `/api/budget/actuals?financialYearId=${cur.id}&versionId=${vid}`, null, gloria)).body;
    const b5400 = ba?.rows?.find((x) => /^5020-5400(-0000)*$/.test(x.key));
    ok('Budget vs Actual reads the Budget Preparation version, by the ledger\'s periods', ba?.version?.id === vid && ba.periodLabels?.length === 12 && b5400?.annual === 12000, JSON.stringify(ba?.rows?.map((x) => x.key)));
    ok('…with actual, committed, variance, available and subtotals', b5400 && ['actual', 'committed', 'variance', 'available', 'usedPct'].every((k) => k in b5400) && ba.subtotals.some((s) => s.key === '5020') && 'netCost' in ba.totals, JSON.stringify(b5400));
    ok('…variance is budget to date less actual, favourable when positive', b5400 && Math.abs(b5400.variance - (b5400.budgetYtd - b5400.actual)) < 0.01);
    const mine = (await api('GET', `/api/budget/actuals/mine?financialYearId=${cur.id}&versionId=${vid}`, null, gloria)).body;
    ok('My Budgets is the same view, for the cost centres the officer is responsible for', mine && typeof mine.mine === 'boolean' && Array.isArray(mine.rows) && mine.version?.id === vid, JSON.stringify(mine).slice(0, 200));
    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-/.test(JSON.stringify(health)));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 52: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
