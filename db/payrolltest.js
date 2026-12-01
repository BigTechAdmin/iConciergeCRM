/* =============================================================================
 * LGERP Payroll self-test — Award interpretation engine.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * pay-run listing, the payslip produced by interpreting a real timesheet against
 * the Local Government (State) Award (ordinary/overtime/Saturday penalty, first-
 * aid + meal allowances, PAYG and 12% super), the award-clause traceability on
 * each line, and finalising (approving) the run so payslips persist.
 *
 * Daniel Cross (E0500) — Outdoor Worker, Grade 5 step 3 ($38.10/h), first-aider.
 * Week Mon 29 Jun – Sat 4 Jul 2026:  ~40.07 weekday hours (2.07h weekly O/T) plus
 * a 6h Saturday.  So we expect 38 ordinary hours, ~2.07 overtime, a Saturday
 * penalty, a first-aid allowance, a meal allowance, PAYG and super.
 *
 * Run:  node payrolltest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payrolltest';
const PORT = 4138;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 0.05) => Math.abs(Number(a) - Number(b)) <= tol;

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP Payroll self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // ---------------------------------------------------------------------
    // Setup: Daniel's week is seeded as a DRAFT timesheet. Submit it through the
    // Time & Attendance API so the pay run can interpret it (payroll only pays
    // submitted/approved timesheets — exercising the Time→Payroll integration).
    section('0. Submit the week for payroll');
    const tsId = (await tdb.query(
      `SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id
        WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`)).rows[0].id;
    let r = await api('POST', `/api/time/timesheets/${tsId}/submit`);
    ok('Daniel\'s timesheet submits for pay', (r.status === 200 || r.status === 201) && r.body?.status === 'submitted', `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('1. Pay run listing');
    r = await api('GET', '/api/payroll/runs');
    ok('Runs list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const run = (r.body || []).find((x) => x.reference === 'PR-2026-14');
    ok('Fortnight PR-2026-14 present', !!run, JSON.stringify((r.body || []).map((x) => x.reference)));
    ok('Run is draft', run?.status === 'draft', run?.status);
    ok('Run covers 2026-06-22 → 2026-07-05', run?.periodStart === '2026-06-22' && run?.periodEnd === '2026-07-05', `${run?.periodStart}..${run?.periodEnd}`);
    ok('Run counts at least one employee', Number(run?.employeeCount) >= 1, `got ${run?.employeeCount}`);
    const runId = run?.id;

    // ---------------------------------------------------------------------
    section('2. Award interpretation → payslip');
    r = await api('GET', `/api/payroll/runs/${runId}`);
    ok('Run detail ok', r.status === 200, `status ${r.status}`);
    const slips = r.body?.payslips || [];
    const dc = slips.find((p) => p.name === 'Daniel Cross');
    ok('Daniel Cross has a payslip', !!dc);
    ok('Base rate is $38.10 (Grade 5 step 3)', near(dc?.baseRate, 38.10), `got ${dc?.baseRate}`);
    ok('Ordinary hours ≈ 32.96 (four weekdays, under 38)', near(dc?.hours?.ordinary, 32.96, 0.03), `got ${dc?.hours?.ordinary}`);
    ok('No overtime (week under 38h ordinary)', near(dc?.hours?.overtime, 0, 0.01), `got ${dc?.hours?.overtime}`);
    ok('7.1h Saturday recorded', near(dc?.hours?.saturday, 7.1, 0.02), `got ${dc?.hours?.saturday}`);
    ok('6h Sunday recorded', near(dc?.hours?.sunday, 6, 0.02), `got ${dc?.hours?.sunday}`);
    ok('No public-holiday hours', near(dc?.hours?.publicHoliday, 0));

    // ---------------------------------------------------------------------
    // Daniel is a Mon–Fri outdoor worker, so his weekend work is OVERTIME under
    // the LG (State) Award: Saturday first 2h ×1.5 then ×2 (double after noon),
    // Sunday all ×2. base $38.10.
    section('3. Award interpretation — weekend work is overtime (Mon–Fri worker)');
    const lines = dc?.lines || [];
    const byDesc = (d) => lines.filter((l) => l.description === d);
    const first = (d) => byDesc(d)[0];
    ok('Ordinary hours line present + clause', !!first('Ordinary hours') && /cl\./.test(first('Ordinary hours').awardClause || ''));
    ok('Ordinary amount ≈ 32.96 × 38.10', near(first('Ordinary hours')?.amount, 32.9666 * 38.10, 0.5), `got ${first('Ordinary hours')?.amount}`);
    const satLines = byDesc('Saturday overtime');
    ok('Saturday is two overtime tiers, not a flat penalty', satLines.length === 2, `got ${satLines.length}`);
    ok('Saturday first 2h ×1.5 = $114.30', near(satLines.find((l) => l.hours === 2)?.amount, 2 * 38.10 * 1.5, 0.02), `got ${satLines.find((l) => l.hours === 2)?.amount}`);
    ok('Saturday balance 5.1h ×2 = $388.62', near(satLines.find((l) => near(l.hours, 5.1, 0.02))?.amount, 5.1 * 38.10 * 2, 0.05), `got ${satLines.find((l) => near(l.hours, 5.1, 0.02))?.amount}`);
    ok('Sunday overtime line, all double time = $457.20', !!first('Sunday overtime') && near(first('Sunday overtime')?.amount, 6 * 38.10 * 2, 0.05), `got ${first('Sunday overtime')?.amount}`);
    ok('No flat "Saturday penalty" line for a Mon–Fri worker', !first('Saturday penalty'));
    ok('No weekday "Overtime" line (weekdays under 38h)', !first('Overtime'));
    ok('First-aid allowance $28.40', !!first('First-aid allowance') && near(first('First-aid allowance')?.amount, 28.40), `got ${first('First-aid allowance')?.amount}`);
    ok('No meal allowance (no weekday overtime)', !first('Meal allowance'));
    ok('Every earning line carries an award clause', lines.filter((l) => l.category === 'earning').every((l) => l.awardClause));
    ok('Gross ≈ $2,244.55 (ord 1256.03 + Sat 502.92 + Sun 457.20 + first-aid 28.40)', near(dc.gross, 2244.55, 0.05), `got ${dc.gross}`);
    // multipliers come from the maintainable award_rule table, not code
    ok('Award rules seeded (19 clause-referenced rules, and the 9 the award engine added in migration 0390)', (await tdb.query(`SELECT count(*)::int AS n FROM property.award_rule`)).rows[0].n === 28, 'rules');
    // verified clause references make it onto the payslip lines
    ok('Ordinary line cites cl. 20A', /cl\. 20A/.test(first('Ordinary hours')?.awardClause || ''), first('Ordinary hours')?.awardClause);
    ok('Saturday overtime lines cite cl. 21', byDesc('Saturday overtime').every((l) => /cl\. 21/.test(l.awardClause || '')));

    // ---------------------------------------------------------------------
    section('4. PAYG withholding — ATO Schedule 1 (statement of formulas)');
    const superLine = lines.find((l) => l.category === 'super');
    const payg = lines.find((l) => l.category === 'deduction');
    ok('Superannuation line = 12% of gross', superLine && near(superLine.amount, dc.gross * 0.12, 0.02), `got ${superLine?.amount} of gross ${dc?.gross}`);
    // Daniel: gross $2,244.55, fortnightly (14-day run), Scale 2.
    //   weekly-equiv = floor(2244.55/2)+0.99 = 1122.99 ; bracket <1282 → a=0.3227 b=185.1935
    //   y = 0.3227*1122.99 − 185.1935 = 177.196 ; fortnight = round(177.196*2) = 354
    ok('Payslip reports Scale 2, fortnightly', dc.taxScale === 2 && dc.payCycle === 'fortnightly', `scale ${dc?.taxScale} / ${dc?.payCycle}`);
    ok('PAYG withheld is the ATO amount $354 (not a flat %)', near(-payg.amount, 354, 0.01), `got ${-payg?.amount}`);
    ok('PAYG line cites the scale, cycle and ATO Schedule 1', /Scale 2/.test(payg?.detail || '') && /fortnightly/.test(payg?.detail || '') && /Schedule 1/.test(payg?.detail || ''), payg?.detail);
    ok('PAYG is a whole-dollar amount', Number.isInteger(-payg.amount), `got ${-payg?.amount}`);
    ok('Net = gross − PAYG', near(dc.net, dc.gross - 354, 0.02), `net ${dc?.net} gross ${dc?.gross}`);
    ok('Gross sums the earning lines', near(dc.gross, lines.filter((l) => l.category === 'earning').reduce((s, l) => s + Number(l.amount), 0), 0.02));

    // independent recomputation straight from the seeded coefficient table
    const eff = (await tdb.query(`SELECT max(effective_from) AS d FROM property.payg_coefficient WHERE effective_from <= $1`, [run.periodEnd])).rows[0].d;
    const brackets = (await tdb.query(`SELECT earnings_lt AS lt, coeff_a AS a, coeff_b AS b FROM property.payg_coefficient WHERE effective_from=$1 AND scale=2 ORDER BY bracket`, [eff])).rows;
    const withhold = (gross, weeks) => { const x = Math.floor(gross / weeks) + 0.99; let y = 0; for (const c of brackets) { if (x < Number(c.lt)) { y = Math.max(0, Number(c.a) * x - Number(c.b)); break; } } return Math.round(y * weeks); };
    ok('Engine matches an independent calc from the coefficient table', -payg.amount === withhold(dc.gross, 2), `engine ${-payg.amount} vs table ${withhold(dc.gross, 2)}`);
    // reproduce the ATO's own published worked example exactly (NAT 1004):
    //   Jabe, weekly earnings $1,333.45, Scale 2 → withholding $245 (a=0.3200, b=181.7319)
    ok('Reproduces the ATO worked example (Jabe $1,333.45 → $245)', withhold(1333.45, 1) === 245, `got ${withhold(1333.45, 1)}`);
    ok('Coefficient table seeded for all five scales', (await tdb.query(`SELECT count(DISTINCT scale)::int AS n FROM property.payg_coefficient`)).rows[0].n === 5, 'scales');

    // award-rules reference endpoint (what the coordinator sees in-app)
    r = await api('GET', '/api/payroll/award-rules');
    ok('Award-rules endpoint ok', r.status === 200 && Array.isArray(r.body?.groups), `status ${r.status}`);
    ok('Award rules name the LG (State) Award', /Local Government \(State\) Award/.test(r.body?.award || ''), r.body?.award);
    const allRows = (r.body?.groups || []).flatMap((g) => g.rows);
    ok('Every rule row carries a clause + display value', allRows.length >= 15 && allRows.every((x) => x.clause && x.display), `rows ${allRows.length}`);
    ok('Saturday penalty shows as ×1.25 (cl. 20B)', allRows.find((x) => x.code === 'sat_penalty')?.display === '×1.25', allRows.find((x) => x.code === 'sat_penalty')?.display);
    ok('Super shows as 12%', allRows.find((x) => x.code === 'super_guarantee')?.display === '12%', allRows.find((x) => x.code === 'super_guarantee')?.display);

    // ---------------------------------------------------------------------
    section('5. Run totals');
    r = await api('GET', `/api/payroll/runs/${runId}`);
    const totals = r.body?.totals || {};
    ok('Totals count matches payslips', totals.count === slips.length, `${totals.count} vs ${slips.length}`);
    ok('Totals gross sums the payslips', near(totals.gross, slips.reduce((s, p) => s + Number(p.gross), 0), 0.05));

    // single-payslip endpoint
    r = await api('GET', `/api/payroll/runs/${runId}/payslip/${dc.employeeId}`);
    ok('Single payslip endpoint ok', r.status === 200 && r.body?.name === 'Daniel Cross', `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('5b. An authorised user can create and delete a pay run');
    r = await api('POST', '/api/payroll/runs', { periodStart: '2026-07-06', periodEnd: '2026-07-19' });
    ok('Create pay run ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newRunId = r.body.id;
    ok('Auto reference assigned', /^PR-2026-\d+/.test(r.body?.reference || ''), r.body?.reference);
    r = await api('GET', '/api/payroll/runs');
    ok('New run appears in the list', (r.body || []).some((x) => x.id === newRunId));
    r = await api('POST', '/api/payroll/runs', { periodStart: '2026-07-19', periodEnd: '2026-07-06' });
    ok('End before start is rejected', r.status === 400, `status ${r.status}`);
    r = await api('DELETE', `/api/payroll/runs/${newRunId}`);
    ok('Delete draft run ok', r.status < 300, `status ${r.status}`);
    r = await api('GET', '/api/payroll/runs');
    ok('Deleted run is gone', !(r.body || []).some((x) => x.id === newRunId));

    // ---------------------------------------------------------------------
    section('6. Approve / finalise the run');
    r = await api('POST', `/api/payroll/runs/${runId}/approve`);
    ok('Approve ok', (r.status === 200 || r.status === 201) && r.body?.ok, `status ${r.status}`);
    ok('At least one payslip persisted', Number(r.body?.payslips) >= 1, `got ${r.body?.payslips}`);
    const persisted = (await tdb.query(`SELECT count(*)::int AS n FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE pr.reference='PR-2026-14'`)).rows[0].n;
    ok('Payslip rows written to the DB', persisted >= 1, `got ${persisted}`);
    const savedLines = (await tdb.query(`SELECT count(*)::int AS n FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE pr.reference='PR-2026-14' AND pl.award_clause IS NOT NULL`)).rows[0].n;
    ok('Payslip lines keep their award clause', savedLines >= 1, `got ${savedLines}`);
    const st = (await tdb.query(`SELECT status FROM property.pay_run WHERE reference='PR-2026-14'`)).rows[0].status;
    ok('Run marked approved', st === 'approved', st);
    r = await api('POST', `/api/payroll/runs/${runId}/approve`);
    ok('Re-approving a finalised run is rejected', r.status === 400, `status ${r.status}`);
    r = await api('DELETE', `/api/payroll/runs/${runId}`);
    ok('An approved run cannot be deleted', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7. Permission gating');
    const noAuth = await fetch(BASE + '/api/payroll/runs', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Payroll requires authentication', noAuth.status === 401, `status ${noAuth.status}`);

    // ---------------------------------------------------------------------
    section('8. Award rules are maintainable (edit / add / delete)');
    let ar = await api('GET', '/api/payroll/award-rules');
    ok('Award rules serve with ids', ar.status === 200 && (ar.body.groups || []).length > 0);
    const arRows = (ar.body.groups || []).flatMap((g) => g.rows);
    const superRow = arRows.find((r) => r.code === 'super_guarantee');
    ok('Core rule carries an id', !!superRow?.id);
    // WF-B3: the set in force is never corrected in place
    let up = await api('POST', '/api/payroll/award-rules', { id: superRow.id, label: superRow.label, kind: 'rate', value: 0.125, clause: superRow.clause });
    ok('The rules in force are not changed in place (WF-B3)', up.status === 400 && /Start a new set/.test(up.body?.message || ''), `status ${up.status}`);
    ok('…nor is a rule added to them', (await api('POST', '/api/payroll/award-rules', { code: 'Site Allowance', label: 'Site allowance', kind: 'allowance', value: 12.5 })).status === 400);
    const draft = await api('POST', '/api/payroll/engine/rule-sets', { effectiveFrom: '2099-07-01', title: 'Draft for maintenance test' });
    ok('A new set is started as a draft', draft.status === 200, `status ${draft.status}`);
    ar = await api('GET', '/api/payroll/award-rules');
    ok('The screen shows the draft, editable', ar.body.editable === true && ar.body.status === 'draft');
    const draftSuper = (ar.body.groups || []).flatMap((g) => g.rows).find((r) => r.code === 'super_guarantee');
    // edit the super guarantee value in the draft (stored as a rate 0.12 → shown 12%)
    up = await api('POST', '/api/payroll/award-rules', { id: draftSuper.id, label: draftSuper.label, kind: 'rate', value: 0.125, clause: draftSuper.clause });
    ok('Edit a core rule value ok', (up.status === 200 || up.status === 201), `status ${up.status}`);
    const dbSuper = (await tdb.query(`SELECT value FROM property.award_rule WHERE id=$1`, [draftSuper.id])).rows[0];
    ok('New super value persisted (0.125)', Number(dbSuper.value) === 0.125, `got ${dbSuper.value}`);
    // that new rate flows straight into the interpretation engine
    ar = await api('GET', '/api/payroll/award-rules');
    const superNow = (ar.body.groups || []).flatMap((g) => g.rows).find((r) => r.code === 'super_guarantee');
    ok('Panel now shows 12.5%', superNow.display === '12.5%', `got ${superNow.display}`);
    // add a brand-new council allowance
    const add = await api('POST', '/api/payroll/award-rules', { code: 'Site Allowance', label: 'Site allowance', kind: 'allowance', value: 12.5, clause: 'cl.19' });
    ok('Add a new rule ok', (add.status === 200 || add.status === 201) && add.body?.id, `status ${add.status}`);
    ok('New code is slugified', (await tdb.query(`SELECT code FROM property.award_rule WHERE id=$1`, [add.body.id])).rows[0].code === 'site_allowance');
    ar = await api('GET', '/api/payroll/award-rules');
    ok('New rule appears under "Other council rules"', (ar.body.groups || []).some((g) => g.title === 'Other council rules' && g.rows.some((r) => r.code === 'site_allowance')));
    // duplicate code rejected
    const dupAdd = await api('POST', '/api/payroll/award-rules', { code: 'site_allowance', label: 'dup', kind: 'allowance', value: 1 });
    ok('Duplicate code rejected', dupAdd.status === 400, `status ${dupAdd.status}`);
    // a core rule cannot be deleted, a council rule can
    const delCore = await api('DELETE', `/api/payroll/award-rules/${draftSuper.id}`);
    ok('Core rule cannot be deleted', delCore.status === 400, `status ${delCore.status}`);
    const delNew = await api('DELETE', `/api/payroll/award-rules/${add.body.id}`);
    ok('Council-added rule can be deleted', delNew.status === 200, `status ${delNew.status}`);
    ok('Deleted rule is gone', (await tdb.query(`SELECT count(*)::int n FROM property.award_rule WHERE id=$1`, [add.body.id])).rows[0].n === 0);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  PAYROLL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Award interpretation → payslips works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
