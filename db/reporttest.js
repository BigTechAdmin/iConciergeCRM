/* =============================================================================
 * reporttest.js: the list of payments, creditor payments, BAS G3 from the tax
 * on each transaction, program income and expenditure, interest by account,
 * the WA Statement of Financial Activity, the statement by nature and type,
 * function and activity, assets by function, reserves with budget and prior
 * year, drill-down, and finance dashboards an officer builds (migration 0400;
 * M20 WP16.01 to WP16.17).
 *
 * Routes this suite names:
 *   GET    /api/finance/statutory/list-of-payments
 *   GET    /api/reports/schedules
 *   GET    /api/reports/schedules/recipients
 *   POST   /api/reports/schedules
 *   POST   /api/reports/schedules/:id/pause
 *   POST   /api/reports/schedules/:id/resume
 *   POST   /api/reports/schedules/:id/run
 *   GET    /api/reports/schedules/:id/runs
 *   GET    /api/reports/schedules/:id/file
 *   DELETE /api/reports/schedules/:id
 *   GET    /api/finance/statutory/list-of-payments.html
 *   GET    /api/finance/statutory/list-of-payments.csv
 *   GET    /api/finance/statutory/creditor-payments
 *   GET    /api/finance/statutory/program
 *   GET    /api/finance/statutory/interest
 *   GET    /api/finance/statutory/sfa
 *   GET    /api/finance/statutory/sfa.html
 *   GET    /api/finance/statutory/nature-type
 *   GET    /api/finance/statutory/function-activity
 *   GET    /api/finance/statutory/assets-by-function
 *   GET    /api/finance/statutory/reserves
 *   GET    /api/finance/statutory/drill
 *   GET    /api/finance/statutory/settings
 *   PUT    /api/finance/statutory/settings
 *   GET    /api/finance/statutory/measures
 *   GET    /api/finance/statutory/dashboards
 *   POST   /api/finance/statutory/dashboards
 *   GET    /api/finance/statutory/dashboards/:id
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_reporttest';
const PORT = 4306;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP statutory reporting self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const P = (p, b, t = gloria) => api('POST', p, b, t), G = (p, t = gloria) => api('GET', p, null, t);
    const today = new Date().toISOString().slice(0, 10);
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const fyStart = String(await val(`SELECT start_date::text FROM property.financial_year WHERE id=$1`, [fy]));
    const q = `from=${fyStart}&to=${today}`;

    section('1. Classifications and thresholds');
    r = await G('/api/finance/statutory/settings');
    ok('Accounts come classified by nature and type, cost centres by WA program', r.status === 200 && r.body.accounts.some((a) => a.code === '4100' && a.waNature === 'rates') && r.body.costCentres.some((c) => c.code === '5100' && c.waProgram === 'recreation_culture'), JSON.stringify(r.body.accounts?.slice(0, 3)));
    ok('The natures and programs are listed for the screen', r.body.natures.length === 15 && r.body.programs.length === 11);
    ok('A nature that is not one is refused', (await api('PUT', '/api/finance/statutory/settings', { accounts: [{ id: r.body.accounts[0].id, waNature: 'wages' }] }, gloria)).status === 400);
    const a5600 = r.body.accounts.find((a) => a.code === '5600');
    r = await api('PUT', '/api/finance/statutory/settings', { materialVariancePercent: 5, materialVarianceAmount: 1000, accounts: [{ id: a5600.id, waNature: 'insurance' }] }, gloria);
    ok('Finance sets the material variance threshold and reclassifies an account', r.status === 200 && Number(r.body.materialVariancePercent) === 5 && r.body.accounts.find((a) => a.code === '5600').waNature === 'insurance');

    const basBefore = (await G(`/api/finance/bas?from=${fyStart}&to=${today}`)).body;
    const intBefore = (await G(`/api/finance/statutory/interest?${q}`)).body.total;
    const natBefore = (await G(`/api/finance/statutory/nature-type?${q}`)).body;
    const J = (narration, lines) => P('/api/finance/journals', { narration, lines });
    section('2. Activity to report on');
    ok('Rates are raised (GST-free)', (await J('Rates levy test', [{ accountCode: '1100', debit: 10000 }, { accountCode: '4100', credit: 10000, costCentreCode: '5010' }])).status < 300);
    ok('A hall hire is receipted with GST', (await J('Hall hire', [{ accountCode: '1100', debit: 1100 }, { accountCode: '4400', credit: 1000, costCentreCode: '5100' }, { accountCode: '2200', credit: 100 }])).status < 300);
    ok('Interest is received', (await J('Term deposit interest', [{ accountCode: '1100', debit: 2000 }, { accountCode: '4600', credit: 2000 }])).status < 300);
    ok('A capital grant arrives', (await J('Footpath grant', [{ accountCode: '1100', debit: 5000 }, { accountCode: '4550', credit: 5000, costCentreCode: '5120' }])).status < 300);
    ok('Pool staff are paid', (await J('Pool wages', [{ accountCode: '5300', debit: 3000, costCentreCode: '5100' }, { accountCode: '1100', credit: 3000 }])).status < 300);

    section('3. BAS: G3 from the tax on each transaction (WP16.02)');
    r = await G(`/api/finance/bas?from=${fyStart}&to=${today}`);
    ok('GST-free sales (rates, interest) are G3', near(r.body.g3GstFreeSales - basBefore.g3GstFreeSales, 12000), `${r.body.g3GstFreeSales - basBefore.g3GstFreeSales}`);
    ok('G1 is every sale including GST, and the capital grant is not a sale', near(r.body.g1TotalSales - basBefore.g1TotalSales, 13100), `${r.body.g1TotalSales - basBefore.g1TotalSales}`);

    section('4. Payments (WP16.01, WP16.03, WP16.06)');
    const cr = (await P('/api/ap/creditors', { name: 'Westside Mowing', termsDays: 30, paymentMethod: 'eft' })).body?.id;
    const bill = (await P('/api/ap/bills', { creditorId: cr, supplierRef: 'WM-77', invoiceDate: today, description: 'Oval mowing October', lines: [{ description: 'Mowing', amount: 800, taxable: true, accountCode: '5400' }] })).body;
    r = await P('/api/ap/payments', { creditorId: cr, amount: 880, method: 'eft', reference: 'EFT-1' });
    ok('A supplier is paid', r.status < 300, msgOf(r));
    const holder = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
    const card = (await tdb.query(`INSERT INTO property.pcard_card (card_last4, holder_user_id, holder_name, monthly_limit, transaction_limit) VALUES ('4321',$1,'Gloria Card',5000,1000) RETURNING id`, [holder]).catch(() => tdb.query(`INSERT INTO property.pcard_card (card_last4, holder_user_id, holder_name) VALUES ('4321',$1,'Gloria Card') RETURNING id`, [holder]))).rows[0].id;
    await tdb.query(`INSERT INTO property.pcard_txn (card_id, bank_ref, txn_date, supplier, description, amount, status, business_purpose) VALUES ($1,'BR-1',current_date,'Bunnings','Hose fittings',45.50,'posted','Depot repairs')`, [card]);
    r = await G(`/api/finance/statutory/list-of-payments?${q}`);
    const sec = (k) => r.body.sections.find((s) => s.key === k);
    ok('The list of payments has the supplier payment with its invoice', sec('creditors').rows.some((x) => x.payee === 'Westside Mowing' && near(x.amount, 880) && /WM-77/.test(x.invoices)), JSON.stringify(sec('creditors').rows).slice(0, 300));
    ok('…and the purchasing card transactions with the cardholder', sec('cards').rows.some((x) => x.payee === 'Bunnings' && x.cardholder === 'Gloria Card' && near(x.amount, 45.5)));
    ok('…with totals for each section and overall', near(r.body.total, r.body.sections.reduce((t, s) => t + s.total, 0)));
    r = await G(`/api/finance/statutory/list-of-payments.html?${q}`);
    ok('It prints for Council, citing regulation 13', r.status === 200 && /List of payments/.test(r.text) && /r\. 13/.test(r.text) && /Westside Mowing/.test(r.text));
    r = await G(`/api/finance/statutory/list-of-payments.csv?${q}`);
    ok('…and exports', r.status === 200 && /Westside Mowing/.test(r.text) && r.text.startsWith('Section,Date'));
    r = await G(`/api/finance/statutory/creditor-payments?${q}`);
    ok('The creditors payment listing groups payments by creditor', r.body.rows.some((x) => x.name === 'Westside Mowing' && x.payments === 1 && near(x.total, 880) && x.detail.length === 1));

    section('5. Program, interest and drill-down (WP16.04, WP16.05, WP16.15)');
    const recr = await val(`SELECT id FROM property.gl_cost_centre WHERE code='5100'`);
    r = await G(`/api/finance/statutory/program?costCentreId=${recr}&${q}`);
    ok('Income and expenditure for a program for the period', r.status === 200 && near(r.body.rows.find((x) => x.code === '5300')?.actual, 3000) && near(r.body.rows.find((x) => x.code === '4400')?.actual, 1000), JSON.stringify(r.body.rows).slice(0, 300));
    r = await G(`/api/finance/statutory/program?waProgram=recreation_culture&${q}`);
    ok('…or for a WA program', r.status === 200 && near(r.body.net, r.body.income - r.body.expenditure));
    ok('A program report needs a program', (await G(`/api/finance/statutory/program?${q}`)).status === 400);
    r = await G(`/api/finance/statutory/interest?${q}`);
    ok('Interest received by account', near(r.body.total - intBefore, 2000) && r.body.rows.some((x) => x.code === '4600' && x.detail.some((d) => /Term deposit interest/.test(d.narration))));
    r = await G(`/api/finance/statutory/drill?nature=rates&${q}`);
    ok('Any figure drills to its transactions', r.body.rows.some((x) => x.narration === 'Rates levy test' && near(x.credit, 10000)));
    ok('A drill needs something to drill into', (await G(`/api/finance/statutory/drill?${q}`)).status === 400);

    section('6. Statutory statements (WP16.07, WP16.10, WP16.11, WP16.12, WP16.13)');
    const v = (await P('/api/budget/versions', { financialYearId: fy, code: 'ADOPT', name: 'Adopted', kind: 'adopted' })).body.id;
    const acc = async (c) => val(`SELECT id FROM property.gl_account WHERE code=$1`, [c]);
    await P(`/api/budget/versions/${v}/lines`, { accountId: await acc('4100'), amount: 120000 });
    await P(`/api/budget/versions/${v}/lines`, { accountId: await acc('5300'), amount: 24000 });
    await P(`/api/budget/versions/${v}/push`, {});
    const period = ((new Date(today).getUTCFullYear() - new Date(fyStart).getUTCFullYear()) * 12 + new Date(today).getUTCMonth() - new Date(fyStart).getUTCMonth()) + 1;
    r = await G(`/api/finance/statutory/sfa?financialYearId=${fy}&period=${period}`);
    const rates = r.body.operating?.revenue.find((x) => x.code === 'rates');
    ok('The Statement of Financial Activity gives the adopted budget, the budget and actual to date and the variance, by nature', rates && near(rates.annualBudget, 120000) && near(rates.ytdBudget, 120000 * period / 12) && rates.ytdActual >= 10000, JSON.stringify(rates));
    ok('…and flags material variances over the council\'s threshold', r.body.materialVariances.length > 0 && rates.material === true);
    ok('…with investing and financing activities and the surplus to date', 'capitalGrants' in r.body.investing && near(r.body.investing.capitalGrants.ytdActual, 5000) && 'transfersToReserves' in r.body.financing && typeof r.body.closingSurplus === 'number');
    r = await G(`/api/finance/statutory/sfa.html?financialYearId=${fy}&period=${period}`);
    ok('It prints in the regulation 34 layout', r.status === 200 && /Statement of Financial Activity/.test(r.text) && /Regulation 34/.test(r.text) && /Material/.test(r.text));
    r = await G(`/api/finance/statutory/nature-type?${q}`);
    const nr = (code) => r.body.rows.find((x) => x.code === code);
    ok('Income and expenditure by nature and type, with budget and prior year columns', near(nr('rates').actual - natBefore.rows.find((x) => x.code === 'rates').actual, 10000) && 'priorYear' in nr('rates') && near(nr('grants_capital').actual - natBefore.rows.find((x) => x.code === 'grants_capital').actual, 5000));
    ok('…and capital grants sit below the operating result', near(r.body.totals.actual.net - r.body.totals.actual.operating, (nr('grants_capital').actual + nr('profit_disposal').actual - nr('loss_disposal').actual)));
    r = await G(`/api/finance/statutory/function-activity?${q}`);
    const rc = r.body.rows.find((x) => x.program === 'recreation_culture'), tr = r.body.rows.find((x) => x.program === 'transport');
    ok('Operating income and expenditure, capital income and expenditure, and assets by function and activity', rc && rc.operatingExpenditure >= 3000 && rc.operatingIncome >= 1000 && tr && tr.capitalIncome >= 5000, JSON.stringify(rc));
    r = await G(`/api/finance/statutory/assets-by-function?${q}`);
    ok('Carrying amount and depreciation by function', r.status === 200 && 'carryingAmount' in r.body.totals && Array.isArray(r.body.byProgram));

    section('7. Reserves with budget and prior year (WP16.14)');
    const rid = (await P('/api/reserves', { name: 'Pool renewal reserve', reserveType: 'internal', openingBalance: 0, purpose: 'Pool renewal' })).body?.id;
    await P(`/api/reserves/${rid}/transfer`, { movementType: 'transfer_to', amount: 2500, reason: 'Annual transfer' });
    await tdb.query(`INSERT INTO property.reserve_budget (reserve_id, financial_year_id, transfers_to, transfers_from, interest) VALUES ($1,$2,3000,0,100)`, [rid, fy]);
    r = await G(`/api/finance/statutory/reserves?financialYearId=${fy}`);
    const pr = r.body.rows.find((x) => x.id === rid);
    ok('Each reserve shows opening, transfers to and from and closing: actual, budget and prior year', pr && near(pr.actual.transfersTo, 2500) && near(pr.actual.closing, 2500) && near(pr.budget.transfersTo, 3100) && 'priorYear' in pr, JSON.stringify(pr));

    section('8. Finance dashboards an officer builds (WP16.16, WP16.17)');
    r = await G('/api/finance/statutory/measures');
    ok('A catalogue of measures to build from', r.body.length >= 8 && r.body.some((m) => m.code === 'rates_income_ytd'));
    ok('A dashboard needs a tile', (await P('/api/finance/statutory/dashboards', { name: 'Empty', tiles: [] })).status === 400);
    ok('…and a measure that exists', (await P('/api/finance/statutory/dashboards', { name: 'Bad', tiles: [{ measure: 'nope' }] })).status === 400);
    r = await P('/api/finance/statutory/dashboards', { name: 'My finance view', tiles: [{ measure: 'rates_income_ytd', chart: 'monthly' }, { measure: 'cash_at_bank' }, { measure: 'operating_result_ytd', label: 'Result' }] });
    const dash = r.body.id;
    ok('An officer builds their own dashboard', r.status < 300 && !!dash);
    r = await G(`/api/finance/statutory/dashboards/${dash}`);
    ok('The dashboard renders', r.status === 200 && Array.isArray(r.body?.tiles), JSON.stringify(r.body).slice(0, 300));
    const t0 = (r.body?.tiles || [])[0] || {};
    ok('Its tiles have their values, a monthly series and a drill-down', r.body.tiles.length === 3 && t0.value >= 10000 && t0.monthly.length >= 1 && t0.drill.measure === 'rates_income_ytd' && r.body.tiles[2].label === 'Result');
    r = await G(`/api/finance/statutory/drill?measure=${t0.drill.measure}&from=${t0.drill.from}&to=${t0.drill.to}`);
    ok('…and the drill-down lists the transactions behind the tile', r.body.rows.some((x) => x.narration === 'Rates levy test'));
    const role = (await P('/api/roles', { name: 'Finance reader', permissions: ['finance.view'] })).body?.id;
    await P('/api/users', { username: 'finreader', password: 'copper-kettle-marigold-4', displayName: 'Fin Reader', roleId: role, mustChangePassword: false });
    const fr = (await api('POST', '/api/auth/login', { username: 'finreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Another officer does not see a dashboard that is not shared', !((await G('/api/finance/statutory/dashboards', fr)).body || []).some((d) => d.id === dash) && (await G(`/api/finance/statutory/dashboards/${dash}`, fr)).status === 404);
    await P('/api/finance/statutory/dashboards', { id: dash, name: 'My finance view', isShared: true, tiles: [{ measure: 'rates_income_ytd' }] });
    ok('…until it is shared, and then cannot change it', ((await G('/api/finance/statutory/dashboards', fr)).body || []).some((d) => d.id === dash && !d.mine) && (await P('/api/finance/statutory/dashboards', { id: dash, name: 'Hijack', tiles: [{ measure: 'cash_at_bank' }] }, fr)).status === 404);
    ok('A finance reader cannot change the classifications', (await api('PUT', '/api/finance/statutory/settings', { materialVariancePercent: 50 }, fr)).status === 403);

    /* BR-22: scheduled reports, run with each recipient's own permissions. */
    const reqRole = (await P('/api/roles', { name: 'Requests reader', permissions: ['requests.view', 'lowcode.run'] })).body?.id;
    await P('/api/users', { username: 'reqreader', password: 'copper-kettle-marigold-4', displayName: 'Req Reader', email: 'req.reader@example.com', roleId: reqRole, mustChangePassword: false });
    const rrId = await val(`SELECT id FROM platform.app_user WHERE username='reqreader'`), frId = await val(`SELECT id FROM platform.app_user WHERE username='finreader'`);
    ok('Someone who cannot run lists cannot schedule one', (await P('/api/reports/schedules', { name: 'X', queryKey: 'recent_service_requests', frequency: 'daily', recipients: [frId] }, fr)).status === 403);
    ok('A schedule needs a recipient and a list the person can run', (await P('/api/reports/schedules', { name: 'X', queryKey: 'recent_service_requests', frequency: 'daily', recipients: [] })).status === 400 && (await P('/api/reports/schedules', { name: 'X', queryKey: 'no_such_list', frequency: 'daily', recipients: [rrId] })).status === 400);
    r = await P('/api/reports/schedules', { name: 'Weekly requests', queryKey: 'recent_service_requests', frequency: 'weekly', dayOfWeek: 1, hour: 7, format: 'xlsx', recipients: [rrId, frId] });
    const sch = r.body?.id;
    ok('A list is scheduled weekly, on a Monday at 7, as Excel, to two members of staff (BR-22)', r.status < 300 && !!sch && new Date(r.body.nextRunAt).getDay() === 1 && new Date(r.body.nextRunAt).getHours() === 7, JSON.stringify(r.body));
    r = await P(`/api/reports/schedules/${sch}/run`, {});
    const rrOut = (r.body?.recipients || []).find((x) => x.userId === rrId), frOut = (r.body?.recipients || []).find((x) => x.userId === frId);
    ok('Run, the recipient who can see service requests has the list run for them (not delivered here: a test environment emails nobody)', r.status < 300 && typeof rrOut?.rowCount === 'number' && (rrOut.status === 'withheld' || (rrOut.status === 'failed' && /email/i.test(rrOut.reason || ''))), JSON.stringify(rrOut));
    ok('…and the recipient who cannot is sent nothing', frOut?.status === 'not_permitted', JSON.stringify(frOut));
    ok('Each send is recorded', (await G(`/api/reports/schedules/${sch}/runs`)).body.length === 2);
    const pdfSch = await P('/api/reports/schedules', { name: 'Requests as a PDF', queryKey: 'recent_service_requests', frequency: 'monthly', dayOfMonth: 1, hour: 7, format: 'pdf', recipients: [rrId] });
    ok('A schedule can send its list as a PDF as well as Excel or CSV (BR-22)', pdfSch.status < 300 && !!pdfSch.body?.id, JSON.stringify(pdfSch.body));
    const pdfFile = await G(`/api/reports/schedules/${pdfSch.body?.id}/file`);
    const pdfBytes = Buffer.from(pdfFile.body?.contentBase64 || '', 'base64');
    ok('…and the file a recipient receives is a real PDF, named for the report and the day',
      pdfFile.status === 200 && pdfFile.body.contentType === 'application/pdf' && /\.pdf$/.test(pdfFile.body.filename) && pdfBytes.slice(0, 5).toString() === '%PDF-' && /%%EOF\s*$/.test(pdfBytes.slice(-16).toString()),
      `${pdfFile.body?.filename}, ${pdfBytes.length} bytes`);
    const xlsFile = await G(`/api/reports/schedules/${sch}/file`);
    ok('…and an Excel schedule still produces a workbook', xlsFile.status === 200 && /\.xlsx$/.test(xlsFile.body?.filename || '') && Buffer.from(xlsFile.body.contentBase64, 'base64').slice(0, 2).toString() === 'PK');
    ok('…and only the person who set it up, or an administrator, can look at the file', (await G(`/api/reports/schedules/${pdfSch.body?.id}/file`, (await api('POST', '/api/auth/login', { username: 'reqreader', password: 'copper-kettle-marigold-4' })).body?.token)).status === 403);
    await api('DELETE', `/api/reports/schedules/${pdfSch.body?.id}`, null, gloria);
    ok('A schedule is paused and resumed', (await P(`/api/reports/schedules/${sch}/pause`, {})).body.isPaused === true && (await val(`SELECT next_run_at FROM property.report_schedule WHERE id=$1`, [sch])) === null && (await P(`/api/reports/schedules/${sch}/resume`, {})).body.isPaused === false);
    const rr = (await api('POST', '/api/auth/login', { username: 'reqreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('A recipient sees the schedule, but cannot pause or change somebody else\'s', ((await G('/api/reports/schedules', rr)).body || []).some((x) => x.id === sch && !x.mine) && (await P(`/api/reports/schedules/${sch}/pause`, {}, rr)).status === 403);
    ok('The people a report can go to are listed, names only', ((await G('/api/reports/schedules/recipients')).body || []).some((x) => x.id === rrId && x.displayName === 'Req Reader' && !('email' in x)));
    ok('The owner deletes it', (await api('DELETE', `/api/reports/schedules/${sch}`, null, gloria)).status < 300);
    ok('Nobody signed out can read any of it', (await G(`/api/finance/statutory/list-of-payments?${q}`, null)).status >= 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  STATUTORY REPORTING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
