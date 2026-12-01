/* =============================================================================
 * budgettest.js: budget versions with retained workings and phasing, the
 * cost centre hierarchy and responsible officers preparing only their own,
 * submission and approval, locking, pushing into the ledger and job budgets,
 * overheads allocated in the budget, the salary model with structure changes,
 * sensitivity, the officer's own budget against actual with drill-down, and
 * the long term financial plan with scenarios, inflators, reconciliation and
 * acceptance (migration 0396; M18 WP15.01 to WP15.17; WP16.08).
 *
 * Routes this suite names:
 *   GET    /api/budget/years
 *   GET    /api/budget/officers
 *   GET    /api/budget/hierarchy
 *   PUT    /api/budget/hierarchy/:id
 *   GET    /api/budget/phasing
 *   POST   /api/budget/phasing
 *   GET    /api/budget/versions
 *   POST   /api/budget/versions
 *   GET    /api/budget/versions/:id
 *   POST   /api/budget/versions/:id/lock
 *   POST   /api/budget/versions/:id/unlock
 *   POST   /api/budget/versions/:id/push
 *   POST   /api/budget/versions/:id/allocate
 *   GET    /api/budget/versions/:id/sensitivity
 *   GET    /api/budget/versions/:id/history
 *   POST   /api/budget/versions/:id/lines
 *   GET    /api/budget/lines/:id/detail
 *   DELETE /api/budget/lines/:id
 *   POST   /api/budget/versions/:id/submissions/:ccId/submit
 *   POST   /api/budget/versions/:id/submissions/:ccId/decision
 *   GET    /api/budget/salary/settings
 *   PUT    /api/budget/salary/settings
 *   POST   /api/budget/versions/:id/salary-changes
 *   DELETE /api/budget/salary-changes/:id
 *   GET    /api/budget/versions/:id/salary-model
 *   POST   /api/budget/versions/:id/salary-model
 *   GET    /api/budget/mine
 *   GET    /api/budget/ltfp/:id/register-feeds
 *   POST   /api/budget/ltfp/scenarios/:scenarioId/register-feeds
 *   POST   /api/budget/ltfp/scenarios/:scenarioId/overrides
 *   GET    /api/budget/transactions
 *   GET    /api/budget/ltfp
 *   POST   /api/budget/ltfp
 *   GET    /api/budget/ltfp/:id
 *   POST   /api/budget/ltfp/:id/scenarios
 *   PUT    /api/budget/ltfp/scenarios/:sid/assumptions
 *   GET    /api/budget/ltfp/:id/projection
 *   GET    /api/budget/ltfp/:id/compare
 *   GET    /api/budget/ltfp/:id/reconcile
 *   POST   /api/budget/ltfp/:id/accept
 *   POST   /api/budget/ltfp/:id/copy
 *   GET    /api/budget/ltfp/:id/history
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_budgettest';
const PORT = 4302;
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
  console.log('LGERP budgeting and LTFP self-test, building a throwaway test database…');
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
    const mkUser = async (username, perms) => {
      const role = (await api('POST', '/api/roles', { name: `B ${username}`, permissions: perms }, gloria)).body?.id;
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false }, gloria);
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token;
    };
    const officer = await mkUser('budget_officer', ['budget.view', 'budget.edit']);
    ok('A responsible officer signs in with budget preparation only', !!officer);
    const officerId = await val(`SELECT id FROM platform.app_user WHERE username='budget_officer'`);
    const acc = async (code) => val(`SELECT id FROM property.gl_account WHERE code=$1`, [code]);
    const cc = async (code) => val(`SELECT id FROM property.gl_cost_centre WHERE code=$1`, [code]);
    const [a4100, a5400, a5500, a5600, a5300] = [await acc('4100'), await acc('5400'), await acc('5500'), await acc('5600'), await acc('5300')];
    const [GOV, ADMIN, ORDER] = [await cc('5010'), await cc('5020'), await cc('5030')];
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    ok('The chart, the cost centres and a current year are there', !!(a4100 && a5400 && GOV && ADMIN && ORDER && fy));

    section('1. The cost centre hierarchy and who is responsible');
    r = await api('GET', '/api/budget/years', null, gloria);
    ok('The financial years are listed', r.status === 200 && r.body.some((x) => x.id === fy && x.isCurrent));
    r = await api('GET', '/api/budget/officers', null, gloria);
    ok('Finance chooses the responsible officer from the staff', r.status === 200 && r.body.some((x) => x.id === officerId));
    ok('An officer cannot list the staff', (await api('GET', '/api/budget/officers', null, officer)).status === 403);
    r = await api('PUT', `/api/budget/hierarchy/${GOV}`, { level: 'directorate', responsibleUserId: officerId }, gloria);
    ok('A directorate is given its responsible officer', r.status < 300, msgOf(r));
    r = await api('PUT', `/api/budget/hierarchy/${ADMIN}`, { level: 'service_area', parentId: GOV }, gloria);
    ok('A service area sits under it', r.status < 300, msgOf(r));
    ok('A cost centre cannot be put under one of its own', (await api('PUT', `/api/budget/hierarchy/${GOV}`, { parentId: ADMIN }, gloria)).status === 400);
    ok('An officer cannot change who is responsible', (await api('PUT', `/api/budget/hierarchy/${ORDER}`, { responsibleUserId: officerId }, officer)).status === 403);
    r = await api('GET', '/api/budget/hierarchy', null, gloria);
    ok('The hierarchy shows each level and its officer', r.body.some((x) => x.code === '5010' && x.level === 'directorate' && x.responsibleOfficer === 'budget_officer') && r.body.some((x) => x.code === '5020' && x.parentId === GOV));

    section('2. Phasing profiles');
    r = await api('GET', '/api/budget/phasing', null, gloria);
    const prof = Object.fromEntries((r.body || []).map((p) => [p.code, p.id]));
    ok('Even, seasonal and rates instalment profiles are supplied', !!(prof.even && prof.summer && prof.quarterly_rates));
    ok('A profile needs twelve weights', (await api('POST', '/api/budget/phasing', { code: 'bad', name: 'Bad', weights: [1, 2] }, gloria)).status === 400);
    r = await api('POST', '/api/budget/phasing', { code: 'school_terms', name: 'School terms', weights: [1, 1, 1, 0.5, 1, 1, 0, 1, 1, 1, 0.5, 1] }, gloria);
    ok('A council adds its own', r.status < 300 && !!r.body.id);

    section('3. A draft version with retained workings');
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'D1', name: 'Draft budget' }, gloria);
    const D1 = r.body?.id;
    ok('Finance creates a draft version', r.status < 300 && !!D1, msgOf(r));
    ok('The same code twice in a year is refused', (await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'D1', name: 'Again' }, gloria)).status === 409);
    ok('An officer cannot create versions', (await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'X', name: 'X' }, officer)).status === 403);
    ok('A zero-based line needs its workings', (await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5400, costCentreId: ADMIN, basis: 'zero_based' }, gloria)).status === 400);
    r = await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5400, costCentreId: ADMIN, basis: 'zero_based', description: 'Office supplies', details: [{ description: 'Paper, boxes', quantity: 3, unitRate: 1000 }, { description: 'Toner', quantity: 2, unitRate: 250.5 }] }, gloria);
    const zbLine = r.body?.id;
    ok('A zero-based line is the sum of its workings', r.status < 300 && near(r.body.amount, 3501), JSON.stringify(r.body));
    r = await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a4100, costCentreId: GOV, description: 'General rates', amount: 1200000, phasingProfileId: prof.quarterly_rates }, gloria);
    ok('An incremental line takes its amount', r.status < 300);
    r = await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5600, costCentreId: ORDER, description: 'Rangers running costs', amount: 50000 }, gloria);
    const orderLine = r.body?.id;
    r = await api('GET', `/api/budget/versions/${D1}`, null, gloria);
    const rates = r.body.lines.find((l) => l.accountCode === '4100');
    ok('The rates line is phased on the instalment months', near(rates.months[1], 300000) && near(rates.months[0], 0) && near(rates.months[10], 300000), JSON.stringify(rates.months));
    const zb = r.body.lines.find((l) => l.id === zbLine);
    ok('An unphased line spreads evenly, with the cents in June', near(zb.months.reduce((t, x) => t + x, 0), 3501) && near(zb.months[0], 291.75), JSON.stringify(zb.months));
    ok('The version totals income, expense and the operating result', near(r.body.totals.income, 1200000) && near(r.body.totals.expense, 53501) && near(r.body.totals.operatingResult, 1146499), JSON.stringify(r.body.totals));
    r = await api('GET', `/api/budget/lines/${zbLine}/detail`, null, gloria);
    ok('The workings are kept', (r.body || []).length === 2 && near(r.body.find((d) => d.description === 'Toner').amount, 501));

    section('4. A responsible officer prepares only their own');
    r = await api('GET', `/api/budget/versions/${D1}`, null, officer);
    ok('The officer sees the lines of their directorate and what is under it, not the rangers', r.status === 200 && r.body.scope === 'mine' && r.body.lines.length === 2 && !r.body.lines.some((l) => l.costCentre === '5030'), JSON.stringify(r.body.lines?.map((l) => l.costCentre)));
    ok('The officer cannot add a line to a cost centre that is not theirs', (await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5600, costCentreId: ORDER, amount: 1 }, officer)).status === 403);
    ok('…or one with no cost centre at all', (await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5600, amount: 1 }, officer)).status === 403);
    ok('…nor read the workings of another cost centre\'s line', (await api('GET', `/api/budget/lines/${orderLine}/detail`, null, officer)).status === 403);
    ok('…nor remove it', (await api('DELETE', `/api/budget/lines/${orderLine}`, null, officer)).status === 403);
    r = await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5600, costCentreId: ADMIN, description: 'Training', amount: 4000 }, officer);
    const trainLine = r.body?.id;
    ok('The officer adds a line to their own service area', r.status < 300, msgOf(r));

    section('5. Submitting and approving');
    r = await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/submit`, null, officer);
    ok('The officer submits the service area\'s lines', r.status < 300 && r.body.status === 'submitted', msgOf(r));
    ok('Once submitted, the officer cannot change them', (await api('POST', `/api/budget/versions/${D1}/lines`, { id: trainLine, accountId: a5600, costCentreId: ADMIN, amount: 9000 }, officer)).status === 409);
    ok('An officer cannot approve', (await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/decision`, { decision: 'approve' }, officer)).status === 403);
    ok('Returning needs a reason', (await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/decision`, { decision: 'return' }, gloria)).status === 400);
    r = await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/decision`, { decision: 'return', comment: 'Training is in the corporate budget' }, gloria);
    ok('Finance returns it with the reason', r.body?.status === 'returned');
    r = await api('DELETE', `/api/budget/lines/${trainLine}`, null, officer);
    ok('The officer can change returned lines', r.status < 300, msgOf(r));
    await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/submit`, null, officer);
    r = await api('POST', `/api/budget/versions/${D1}/submissions/${ADMIN}/decision`, { decision: 'approve' }, gloria);
    ok('…resubmits, and Finance approves', r.body?.status === 'approved');
    r = await api('GET', `/api/budget/versions/${D1}`, null, officer);
    ok('The officer sees the decision on their submission', r.body.submissions.some((s) => s.costCentre === '5020' && s.status === 'approved'));
    ok('A cost centre with no lines cannot be submitted', (await api('POST', `/api/budget/versions/${D1}/submissions/${await cc('5040')}/submit`, null, gloria)).status === 400);

    section('6. Sensitivity');
    r = await api('GET', `/api/budget/versions/${D1}/sensitivity?steps=-10,0,10`, null, gloria);
    ok('Income ten per cent lower moves the operating result by that much', near(r.body.incomeChange[0].operatingResult, 1080000 - 53501), JSON.stringify(r.body.incomeChange));
    ok('Costs ten per cent higher too', near(r.body.expenseChange[2].operatingResult, 1200000 - 53501 * 1.1));
    ok('With a grid of both', r.body.grid.length === 3 && r.body.grid[0].results.length === 3);

    section('7. Overheads allocated in the budget');
    await tdb.query(`UPDATE property.allocation_group SET is_active=false`);
    const g = (await tdb.query(`INSERT INTO property.allocation_group (code, name, basis, allocation_percent, sequence) VALUES ('BUDOH','Ranger overhead','percentage',20,1) RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.allocation_group_source (group_id, account_id) VALUES ($1,$2)`, [g, a5600]);
    await tdb.query(`INSERT INTO property.allocation_group_target (group_id, account_id, percent) VALUES ($1,$2,60),($1,$3,40)`, [g, a5400, a5500]);
    r = await api('POST', `/api/budget/versions/${D1}/allocate`, { preview: true }, gloria);
    ok('A preview shows the pool and the shares without writing', r.status < 300 && near(r.body.groups[0].pool, 10000) && Number(await val(`SELECT count(*) FROM property.budget_line WHERE version_id=$1 AND source='allocation'`, [D1])) === 0, JSON.stringify(r.body).slice(0, 200));
    await api('POST', `/api/budget/versions/${D1}/allocate`, {}, gloria);
    r = await api('POST', `/api/budget/versions/${D1}/allocate`, {}, gloria);
    const alloc = (await tdb.query(`SELECT a.code, sum(l.amount) AS s FROM property.budget_line l JOIN property.gl_account a ON a.id=l.account_id WHERE l.version_id=$1 AND l.source='allocation' GROUP BY a.code`, [D1])).rows;
    const am = Object.fromEntries(alloc.map((x) => [x.code, Number(x.s)]));
    ok('Applied twice, the allocation is there once: 6,000 and 4,000 to the targets, 10,000 off the source', near(am['5400'], 6000) && near(am['5500'], 4000) && near(am['5600'], -10000), JSON.stringify(am));
    ok('…and the total expense is unchanged by it', near((await api('GET', `/api/budget/versions/${D1}`, null, gloria)).body.totals.expense, 53501));
    ok('An officer cannot run allocations', (await api('POST', `/api/budget/versions/${D1}/allocate`, {}, officer)).status === 403);

    section('8. The salary model');
    await api('PUT', '/api/budget/salary/settings', { wageIncreasePercent: 0, hoursPerWeek: 35, superPercent: 12, leaveLoadingPercent: 1.35, workersCompPercent: 2.5, payrollTaxPercent: 0 }, gloria);
    r = await api('GET', '/api/budget/salary/settings', null, gloria);
    ok('The salary settings carry the on-cost rates and the accounts', Number(r.body.superPercent) === 12 && r.body.salaryAccountId === a5300, JSON.stringify(r.body));
    ok('A month outside the year is refused', (await api('PUT', '/api/budget/salary/settings', { increaseMonth: 13 }, gloria)).status === 400);
    const pos = (await tdb.query(`INSERT INTO property.position (position_number, title, grade, step, cost_centre, fte) VALUES ('P9001','Budget Test Officer','Grade 5',1,'5010',1) RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.employee (employee_number, first_name, last_name, position_id, status, start_date) VALUES ('E9001','Bea','Budget',$1,'active','2020-10-15')`, [pos]);
    const y = (h) => h * 35 * 52.1786;
    r = await api('GET', `/api/budget/versions/${D1}/salary-model`, null, gloria);
    let row = r.body.rows.find((x) => x.position === 'P9001');
    ok('Each position is costed month by month from the award rate for its grade and step', row && near(row.months[0], y(36.10) / 12), JSON.stringify(row?.months?.slice(0, 5)));
    ok('…with the step increment from the person\'s anniversary in October', near(row.months[2], y(36.10) / 12) && near(row.months[3], y(37.10) / 12));
    ok('…and the on-costs: super, leave loading and workers compensation', near(row.oncost, row.salary * 0.1585));
    await api('PUT', '/api/budget/salary/settings', { wageIncreasePercent: 3, increaseMonth: 7 }, gloria);
    row = (await api('GET', `/api/budget/versions/${D1}/salary-model`, null, gloria)).body.rows.find((x) => x.position === 'P9001');
    ok('The general increase applies from its month', near(row.months[5], y(37.10) / 12) && near(row.months[6], y(37.10) * 1.03 / 12), `${row.months[5]} ${row.months[6]}`);
    await api('PUT', '/api/budget/salary/settings', { wageIncreasePercent: 0 }, gloria);
    ok('A new position needs a title', (await api('POST', `/api/budget/versions/${D1}/salary-changes`, { kind: 'add' }, gloria)).status === 400);
    r = await api('POST', `/api/budget/versions/${D1}/salary-changes`, { kind: 'add', title: 'Mistaken', fromMonth: 3 }, gloria);
    ok('A structure change entered by mistake is removed', (await api('DELETE', `/api/budget/salary-changes/${r.body?.id}`, null, gloria)).status < 300 && Number(await val(`SELECT count(*) FROM property.budget_salary_change WHERE version_id=$1`, [D1])) === 0);
    r = await api('POST', `/api/budget/versions/${D1}/salary-changes`, { kind: 'add', title: 'Strategic Planner', grade: 'Grade 6', step: 1, fte: 0.5, allowances: 1200, fromMonth: 7, costCentreId: ADMIN }, gloria);
    ok('A new position is added part way through the year', r.status < 300, msgOf(r));
    await api('POST', `/api/budget/versions/${D1}/salary-changes`, { kind: 'remove', positionId: pos, fromMonth: 10 }, gloria);
    r = await api('GET', `/api/budget/versions/${D1}/salary-model`, null, gloria);
    const np = r.body.rows.find((x) => x.title === 'Strategic Planner');
    ok('…costed only from the month it starts, at its fraction, with its allowances', np && np.months[5] === 0 && near(np.months[6], (y(40.20) * 0.5 + 1200) / 12), JSON.stringify(np?.months));
    row = r.body.rows.find((x) => x.position === 'P9001');
    ok('A position removed from April costs nothing after it', row.months[9] === 0 && row.months[8] > 0);
    ok('An officer cannot apply the salary model', (await api('POST', `/api/budget/versions/${D1}/salary-model`, null, officer)).status === 403);
    r = await api('POST', `/api/budget/versions/${D1}/salary-model`, null, gloria);
    const sl = (await tdb.query(`SELECT cost_centre_id, sum(amount) AS s FROM property.budget_line WHERE version_id=$1 AND source='salary_model' GROUP BY 1`, [D1])).rows;
    ok('Applied, the salary model writes salary and on-cost lines by cost centre', r.body.applied && near(sl.reduce((t, x) => t + Number(x.s), 0), r.body.totals.total) && sl.some((x) => x.cost_centre_id === ADMIN), JSON.stringify(sl));
    await api('POST', `/api/budget/versions/${D1}/salary-model`, null, gloria);
    ok('Applied again, it replaces its own lines', near((await tdb.query(`SELECT sum(amount) AS s FROM property.budget_line WHERE version_id=$1 AND source='salary_model'`, [D1])).rows[0].s, r.body.totals.total));

    section('9. Locking a round');
    ok('An officer cannot lock', (await api('POST', `/api/budget/versions/${D1}/lock`, null, officer)).status === 403);
    await api('POST', `/api/budget/versions/${D1}/lock`, null, gloria);
    ok('A locked version refuses changes', (await api('POST', `/api/budget/versions/${D1}/lines`, { accountId: a5600, costCentreId: ORDER, amount: 1 }, gloria)).status === 409);
    await api('POST', `/api/budget/versions/${D1}/unlock`, null, gloria);
    ok('Unlocked, it takes them again', (await api('POST', `/api/budget/versions/${D1}/lines`, { id: orderLine, accountId: a5600, costCentreId: ORDER, description: 'Rangers running costs', amount: 50000 }, gloria)).status < 300);

    section('10. Into the ledger and the job budgets');
    const job = (await api('POST', '/api/jobs/car', { system: 'BUD', carNumber: 'B-1', title: 'Footpath renewal' }, gloria)).body?.id;
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'ADOPTED', name: 'Adopted budget', kind: 'adopted', copyFromVersionId: D1 }, gloria);
    const AD = r.body?.id;
    ok('The adopted budget is copied from the draft, workings and all', r.status < 300 && r.body.copied >= 4 && Number(await val(`SELECT count(*) FROM property.budget_line_detail d JOIN property.budget_line l ON l.id=d.line_id WHERE l.version_id=$1`, [AD])) === 2, msgOf(r));
    await api('POST', `/api/budget/versions/${AD}/lines`, { accountId: a5400, jobId: job, description: 'Footpath renewal', amount: 80000 }, gloria);
    ok('An officer cannot push a budget into the ledger', (await api('POST', `/api/budget/versions/${AD}/push`, null, officer)).status === 403);
    r = await api('POST', `/api/budget/versions/${AD}/push`, null, gloria);
    ok('Finance pushes the adopted budget into the ledger', r.status < 300 && r.body.jobs === 1, msgOf(r));
    const gb = (await tdb.query(`SELECT period_no, amount, original_amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 ORDER BY period_no NULLS FIRST`, [a4100, fy])).rows;
    ok('The ledger budget holds the year and each month, as the original and current figure', near(gb[0].amount, 1200000) && near(gb[0].original_amount, 1200000) && near(gb.find((x) => x.period_no === 2).amount, 300000) && gb.length === 13, JSON.stringify(gb.slice(0, 3)));
    ok('The job budget is set from its lines', near(await val(`SELECT amount FROM property.job_budget WHERE job_id=$1 AND financial_year_id=$2`, [job, fy]), 80000));
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'Q2', name: 'December review', kind: 'revised', copyFromVersionId: AD, inflatePercent: 10 }, gloria);
    const RV = r.body?.id;
    await api('POST', `/api/budget/versions/${RV}/push`, null, gloria);
    const gb2 = (await tdb.query(`SELECT amount, original_amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [a4100, fy])).rows[0];
    ok('A revision changes the current figure and keeps the adopted one', near(gb2.amount, 1320000) && near(gb2.original_amount, 1200000), JSON.stringify(gb2));
    r = await api('GET', `/api/finance/budget?yearId=${fy}`, null, gloria);
    ok('The ledger budget report shows the revised figure', r.status === 200 && (r.body || []).some((x) => x.code === '4100' && near(x.budget, 1320000)), r.status);
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'F1', name: 'First forecast', kind: 'forecast', copyFromVersionId: RV }, gloria);
    const FC = r.body?.id;
    await api('POST', `/api/budget/versions/${FC}/lines`, { accountId: a5400, costCentreId: ADMIN, description: 'Expected overspend', amount: 2500 }, gloria);
    ok('A forecast is not pushed into the ledger budget', (await api('POST', `/api/budget/versions/${FC}/push`, null, gloria)).status === 400);
    r = await api('GET', `/api/budget/versions?financialYearId=${fy}`, null, gloria);
    ok('The year\'s versions are listed with their kind and round', r.body.length === 4 && r.body.some((v) => v.code === 'F1' && v.round === 'forecast') && r.body.some((v) => v.code === 'ADOPTED' && v.pushedAt));

    section('11. The officer\'s own budget, and what is behind it');
    r = await api('POST', '/api/finance/journals', { narration: 'Stationery order', lines: [{ accountCode: '5400', debit: 1234.5, costCentreCode: '5020' }, { accountCode: '1100', credit: 1234.5 }] }, gloria);
    ok('A cost is posted to the service area', r.status < 300, msgOf(r));
    r = await api('GET', '/api/budget/mine', null, officer);
    const mine = r.body?.rows || [];
    ok('The officer sees budget, actual, forecast and what is left for their own cost centres only', r.status === 200 && r.body.scope === 'mine' && mine.length > 0 && mine.every((x) => ['5010', '5020'].includes(x.costCentre)), JSON.stringify(mine.map((x) => x.costCentre)));
    const row5400 = mine.find((x) => x.accountCode === '5400' && x.costCentre === '5020');
    ok('…the actual is the ledger\'s', row5400 && near(row5400.actual, 1234.5) && row5400.forecast != null && near(row5400.available, row5400.budget - 1234.5), JSON.stringify(row5400));
    const roll = r.body.rollup || [];
    const rGov = roll.find((x) => x.code === '5010'), rAdmin = roll.find((x) => x.code === '5020');
    ok('The figures roll up the hierarchy: the directorate includes its service area', rGov && rAdmin && rGov.level === 'directorate' && near(rGov.actual, rAdmin.actual + (mine.filter((x) => x.costCentre === '5010').reduce((t, x) => t + (x.accountType === 'income' ? -x.actual : x.actual), 0))) && rGov.officer === 'budget_officer', JSON.stringify(roll).slice(0, 300));
    r = await api('GET', '/api/budget/mine', null, gloria);
    ok('Finance sees every cost centre', r.body.scope === 'all' && r.body.rows.some((x) => x.costCentre === '5030'));
    r = await api('GET', `/api/budget/transactions?accountId=${a5400}&costCentreId=${ADMIN}`, null, officer);
    ok('The officer drills from the line to the transactions behind it', r.status === 200 && r.body.some((t) => near(t.debit, 1234.5) && t.journal === 'Stationery order'), JSON.stringify(r.body).slice(0, 200));
    ok('…but not into another cost centre\'s', (await api('GET', `/api/budget/transactions?accountId=${a5600}&costCentreId=${ORDER}`, null, officer)).status === 403);
    const month = Number(await val(`SELECT (EXTRACT(year FROM current_date) - EXTRACT(year FROM start_date)) * 12 + EXTRACT(month FROM current_date) - EXTRACT(month FROM start_date) + 1 FROM property.financial_year WHERE id=$1`, [fy]));
    r = await api('GET', `/api/budget/transactions?accountId=${a5400}&costCentreId=${ADMIN}&period=${month}`, null, gloria);
    ok('A drill can be narrowed to one month', r.body.length >= 1);
    await tdb.query(`UPDATE property.job SET cost_centre_id=$1, responsible_officer='budget_officer' WHERE id=$2`, [ADMIN, job]);
    await tdb.query(`INSERT INTO property.gl_commitment (reference, account_id, financial_year_id, amount, status, job_id) VALUES ('PO-B1', $1, $2, 500, 'open', $3)`, [a5400, fy, job]);
    r = await api('GET', '/api/budget/mine', null, officer);
    const c5400 = (r.body?.rows || []).find((x) => x.accountCode === '5400' && x.costCentre === '5020');
    ok('An open commitment is shown against the cost centre, and comes off what is left (WP16.08)', c5400 && near(c5400.committed, 500) && near(c5400.available, c5400.budget - c5400.actual - 500), JSON.stringify(c5400));
    ok('…and rolls up the hierarchy', near((r.body.rollup || []).find((x) => x.code === '5010')?.committed, 500) && near((r.body.rollup || []).find((x) => x.code === '5020')?.committed, 500));
    const myJob = (r.body?.jobs || []).find((x) => x.jobId === job);
    ok('The officer\'s jobs are rows of their own, with budget, actual, committed and what is left (WP15.07)', myJob && near(myJob.budget, await val(`SELECT amount FROM property.job_budget WHERE job_id=$1 AND financial_year_id=$2`, [job, fy])) && near(myJob.committed, 500) && near(myJob.available, myJob.budget - myJob.actual - 500), JSON.stringify(r.body?.jobs || []).slice(0, 200));

    section('12. Who changed what');
    r = await api('GET', `/api/budget/versions/${D1}/history`, null, gloria);
    ok('The version\'s history shows the lines added, changed and removed, and by whom', r.status === 200 && r.body.some((h) => h.table === 'budget_line' && h.action === 'delete') && r.body.some((h) => h.table === 'budget_submission'), `${r.body?.length} entries`);

    section('13. The long term financial plan');
    ok('A plan runs four to ten years', (await api('POST', '/api/budget/ltfp', { name: 'Too short', baseVersionId: RV, years: 3 }, gloria)).status === 400);
    r = await api('POST', '/api/budget/ltfp', { name: 'LTFP 2026', baseVersionId: RV, years: 5 }, gloria);
    const LT = r.body?.id, baseSc = r.body?.baseScenarioId;
    ok('Finance builds a five year plan from the revised budget', r.status < 300 && !!LT);
    r = await api('GET', `/api/budget/ltfp/${LT}/projection`, null, gloria);
    const p4100 = r.body.accounts.find((a) => a.code === '4100'), p5600 = r.body.accounts.find((a) => a.code === '5600'), p5300 = r.body.accounts.find((a) => a.code === '5300');
    ok('Year one is the budget', near(p4100.years[0], 1320000) && r.body.labels.length === 5);
    ok('Rates income follows the rate increase', near(p4100.years[1], 1320000 * 1.035), `${p4100.years[1]}`);
    ok('Employee costs follow wages, and other costs CPI', near(p5300.years[1], p5300.years[0] * 1.035) && near(p5600.years[1], p5600.years[0] * 1.025));
    ok('The summary gives income, expense and the operating result each year', r.body.summary.length === 5 && near(r.body.summary[1].operatingResult, r.body.summary[1].income - r.body.summary[1].expense));
    r = await api('POST', `/api/budget/ltfp/${LT}/scenarios`, { code: 'high', name: 'High cost', copyFromScenarioId: baseSc }, gloria);
    const HI = r.body?.id;
    ok('A scenario is copied from the base', r.status < 300 && Number(await val(`SELECT count(*) FROM property.ltfp_assumption WHERE scenario_id=$1`, [HI])) === 3);
    ok('An inflator is a percentage', (await api('PUT', `/api/budget/ltfp/scenarios/${HI}/assumptions`, { assumptions: [{ scope: 'global', driver: 'cpi', percent: 500 }] }, gloria)).status === 400);
    r = await api('PUT', `/api/budget/ltfp/scenarios/${HI}/assumptions`, { assumptions: [
      { scope: 'global', driver: 'cpi', percent: 2.5 }, { scope: 'global', driver: 'rate_increase', percent: 3.5 }, { scope: 'global', driver: 'wages', percent: 3.5 },
      { scope: 'account_type', accountType: 'expense', driver: 'other', yearNo: 2, percent: 5 },
      { scope: 'account', accountId: a4100, driver: 'rate_increase', percent: 4 },
      { scope: 'global', driver: 'growth', percent: 1 },
    ] }, gloria);
    ok('Its assumptions are set: global, by account type for one year, and for one account', r.status < 300 && r.body.saved === 6, msgOf(r));
    r = await api('GET', `/api/budget/ltfp/${LT}/projection?scenarioId=${HI}`, null, gloria);
    const h5600 = r.body.accounts.find((a) => a.code === '5600'), h4100 = r.body.accounts.find((a) => a.code === '4100');
    ok('An account assumption beats the driver, with growth on top', near(h4100.years[1], 1320000 * 1.05), `${h4100.years[1]}`);
    ok('An account type assumption for year two applies only in year two', near(h5600.years[1], h5600.years[0] * 1.06) && near(h5600.years[2], h5600.years[1] * 1.035), `${h5600.years.slice(0, 3)}`);
    for (let i = 0; i < 8; i++) await api('POST', `/api/budget/ltfp/${LT}/scenarios`, { code: `s${i}`, name: `Scenario ${i}` }, gloria);
    ok('A plan holds ten scenarios at most', (await api('POST', `/api/budget/ltfp/${LT}/scenarios`, { code: 'eleven', name: 'Eleven' }, gloria)).status === 400);
    r = await api('GET', `/api/budget/ltfp/${LT}/compare`, null, gloria);
    ok('The ten scenarios are compared side by side', r.status === 200 && r.body.scenarios.length === 10 && r.body.scenarios.every((s) => s.summary.length === 5));
    r = await api('GET', `/api/budget/ltfp/${LT}/reconcile`, null, gloria);
    ok('Year one reconciles to the ledger budget, account by account', r.status === 200 && near(r.body.rows.find((x) => x.code === '4100').difference, 0), JSON.stringify(r.body.rows.find((x) => x.code === '4100')));
    ok('…and names the accounts that differ', typeof r.body.differences === 'number' && 'reconciled' in r.body);
    ok('Acceptance needs the resolution', (await api('POST', `/api/budget/ltfp/${LT}/accept`, {}, gloria)).status === 400);
    ok('An officer cannot record it', (await api('POST', `/api/budget/ltfp/${LT}/accept`, { resolution: 'x' }, officer)).status === 403);
    r = await api('POST', `/api/budget/ltfp/${LT}/accept`, { resolution: 'OCM 24/06 item 9.2', date: '2026-06-24' }, gloria);
    ok('The council\'s acceptance is recorded', r.body?.status === 'accepted');
    ok('An accepted plan\'s assumptions cannot change', (await api('PUT', `/api/budget/ltfp/scenarios/${HI}/assumptions`, { assumptions: [] }, gloria)).status === 409);
    r = await api('POST', `/api/budget/ltfp/${LT}/copy`, { name: 'LTFP 2027', baseVersionId: FC }, gloria);
    const L2 = r.body?.id;
    r = await api('GET', `/api/budget/ltfp/${L2}`, null, gloria);
    ok('A plan is rebuilt for next year by copying it onto a new base', r.status === 200 && r.body.status === 'draft' && r.body.scenarios.length === 10 && r.body.scenarios.find((s) => s.code === 'high').assumptions.length === 6);
    /* WP15.18 to WP15.21: the registers feed the plan, and an officer's figure wins. */
    const L2base = r.body.scenarios.find((s) => s.isBase || s.is_base)?.id || r.body.scenarios[0].id;
    const fyStartY = Number(String(await val(`SELECT start_date::text FROM property.financial_year WHERE id=(SELECT financial_year_id FROM property.budget_version WHERE id=$1)`, [FC])).slice(0, 4));
    const y2 = (m, d) => `${fyStartY + 1}-${m}-${d}`;
    const bor = (await tdb.query(`INSERT INTO property.borrowing (reference, lender, principal, interest_rate, drawdown_date, term_months, status, interest_account_code) VALUES ('LN-T','WATC',500000,4.5,$1::date,120,'active','5600') RETURNING id`, [`${fyStartY}-07-01`])).rows[0].id;
    await tdb.query(`INSERT INTO property.borrowing_repayment (borrowing_id, seq, due_date, opening_balance, principal, interest, total, closing_balance) VALUES ($1,1,$2::date,500000,40000,22500,62500,460000),($1,2,$3::date,460000,40000,20700,60700,420000)`, [bor, y2('09', '30'), `${fyStartY + 2}-03-31`]);
    await tdb.query(`INSERT INTO property.grant_award (reference, title, amount, start_date, end_date, income_account_code, grant_type, status) VALUES ('GR-T','Roads to Recovery',300000,$1::date,$2::date,'4100','operating','active')`, [`${fyStartY + 1}-07-01`, `${fyStartY + 4}-06-30`]);
    r = await api('GET', `/api/budget/ltfp/${L2}/register-feeds`, null, gloria);
    const loanLine = (r.body.lines || []).find((l) => l.source === 'borrowings' && l.accountCode === '5600'), grantLine = (r.body.lines || []).find((l) => l.source === 'grants' && l.accountCode === '4100');
    ok('The registers are offered to the plan year by year: loan interest from the schedule and grant income over its term (WP15.18, WP15.19)', r.status === 200 && near(loanLine?.values[1], 43200) && near(loanLine?.values[0], 0) && near(grantLine?.values[1], 100000) && near(grantLine?.values[2], 100000), JSON.stringify((r.body.lines || []).filter((l) => l.source === 'grants' || l.source === 'borrowings')).slice(0, 900));
    ok('…with the loan principal shown for the cash position, not put into an account', (r.body.lines || []).some((l) => /principal/.test(l.label) && Number(l.values[1]) >= 80000 && !l.accountId));
    {
      const avImp = (await tdb.query(`INSERT INTO property.asset_feed_import (import_number, kind, row_count, applied_count, is_current) VALUES ('AVF-BT-1','forecast',1,1,true) RETURNING id`)).rows[0].id;
      await tdb.query(`INSERT INTO property.asset_forecast (import_id, class_id, fy_end_year, work_type, amount) SELECT $1, id, $2, 'renewal', 777777 FROM property.asset_class WHERE code='ROADS'`, [avImp, fyStartY + 2]);
      const fr = await api('GET', `/api/budget/ltfp/${L2}/register-feeds`, null, gloria);
      const afl = (fr.body.lines || []).find((l) => l.source === 'asset_forecast');
      ok('WP10.16: the asset renewal forecast, Asset Vision\'s for the classes it covers, is offered to the plan year by year', !!afl && Number(afl.values[1]) >= 777777 && /not both/.test(afl.note), JSON.stringify(afl || null).slice(0, 300));
      const both = await api('POST', `/api/budget/ltfp/scenarios/${L2base}/register-feeds`, { sources: ['asset_forecast', 'works_program'] }, gloria);
      ok('…and a scenario cannot take both it and the works program, which would count the same renewals twice', both.status === 400);
    }
    r = await api('POST', `/api/budget/ltfp/scenarios/${L2base}/overrides`, { accountId: a5600, yearNo: 3, amount: 99999, note: 'Refinancing expected' }, gloria);
    ok('An officer puts in their own figure for an account and year', r.status < 300);
    r = await api('POST', `/api/budget/ltfp/scenarios/${L2base}/register-feeds`, { sources: ['borrowings', 'grants'] }, gloria);
    ok('The register figures go into the scenario, and the officer\'s own figure is kept (WP15.20, WP15.21)', r.status < 300 && r.body.figures > 0 && r.body.keptManual === 1, JSON.stringify(r.body));
    r = await api('GET', `/api/budget/ltfp/${L2}/projection?scenarioId=${L2base}`, null, gloria);
    const pr5600 = r.body.accounts.find((a) => a.code === '5600');
    ok('The projection uses them: the scheduled interest in year two and the officer\'s figure in year three', near(pr5600.years[1], 43200) && near(pr5600.years[2], 99999) && pr5600.sources[1] === 'borrowings' && pr5600.sources[2] === 'manual', JSON.stringify(pr5600).slice(0, 300));
    r = await api('GET', '/api/budget/ltfp', null, gloria);
    ok('The plans are listed with their status', r.body.length === 2 && r.body.some((m) => m.status === 'accepted' && m.resolution));
    r = await api('GET', `/api/budget/ltfp/${LT}/history`, null, gloria);
    ok('The plan\'s history shows every assumption change', r.status === 200 && r.body.filter((h) => h.table === 'ltfp_assumption').length >= 9 && r.body.some((h) => h.table === 'ltfp_model' && h.status === 'accepted'), `${r.body?.length} entries`);

    section('14. Nobody else');
    const reg = await api('POST', '/api/portal/register', { email: 'budgetres@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Res', lastName: 'Ident' });
    ok('A resident cannot reach any of it', (await api('GET', '/api/budget/versions', null, reg.body?.token)).status >= 400 && (await api('GET', '/api/budget/mine', null, reg.body?.token)).status >= 400);
    ok('Nor can nobody', (await api('GET', '/api/budget/ltfp', null, null)).status >= 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  BUDGETING AND LTFP RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
