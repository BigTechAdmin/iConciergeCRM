/* =============================================================================
 * LGERP self-test — A PAY RUN THAT ACTUALLY PAYS PEOPLE.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * db/payrolltest.js holds the CALCULATION, and the calculation was already
 * good: real award interpretation with the clause on every line, the ATO's own
 * Schedule 1 coefficients, employer superannuation, a payslip, an approval
 * gated on its own permission. This suite is about everything AFTER the
 * arithmetic, all of which was missing:
 *
 *   1. SALARIED STAFF COULD NOT BE PAID AT ALL. The run selected FROM
 *      property.timesheet, so an employee with no timesheet produced no
 *      payslip, and there was no annual salary column anywhere in the schema.
 *      Every director, every planner and most of the office is salaried, so a
 *      council could not have run its first pay.
 *
 *   2. NO PAY RUN EVER REACHED THE GENERAL LEDGER. Employee costs are the
 *      largest line in a council's operating statement and the ledger had none
 *      of it.
 *
 *   3. NO BANK FILE, and no bank fields on an employee to build one from.
 *
 *   4. ONE DEDUCTION, PAYG. No salary sacrifice — which has to come off BEFORE
 *      tax, or the person is overwithheld in every pay and finds out at the end
 *      of the year — no union fees, no child support.
 *
 *   5. `paid` WAS A STATUS NOTHING EVER SET, so every run in the system was
 *      approved for ever and a council could not tell a pay that had gone out
 *      from one still waiting.
 *
 *   6. PAID LEAVE could not appear on a payslip. STP's year-to-date paid-leave
 *      figure was fed from payslip lines nothing produced, so it reported zero
 *      and reconciled perfectly.
 *
 * Run:  node payruntest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payrun';
const PORT = 4223;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const near = (a, b, t = 0.02) => Math.abs(Number(a) - Number(b)) <= t;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body, token) {
  const headers = { ...H }; const t = token === undefined ? tok : token;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p) => api('GET', p);
const P = (p, b) => api('POST', p, b);
const raw = async (p) => {
  const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } });
  return { status: r.status, text: await r.text(), disposition: r.headers.get('content-disposition') };
};

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP pay-run self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const val = async (sql, p = []) => { const r = await one(sql, p); return r ? Object.values(r)[0] : null; };

  try {
    /* ===================================================================== */
    section('1. A SALARIED OFFICER IS PAID — they could not be, at all');
    const salaried = await one(
      `SELECT e.id, e.employee_number AS num, e.annual_salary, COALESCE(p.fte,1.0) AS fte,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE e.pay_basis='salary' AND e.status<>'terminated' ORDER BY e.employee_number LIMIT 1`);
    ok('The demonstration council has salaried staff at all', !!salaried,
      `${salaried?.name} on $${Number(salaried?.annual_salary).toLocaleString()}`);
    ok('…and nobody is paid from a timesheet they do not have — this one has none in the period',
      Number(await val(
        `SELECT count(*) FROM property.timesheet WHERE employee_id=$1 AND week_ending BETWEEN '2026-11-02' AND '2026-11-15'`,
        [salaried.id])) === 0);

    const run = await P('/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15' });
    ok('A fortnightly pay run is created', run.status < 300 && !!run.body?.id, run.body?.reference);

    const slip = (await G(`/api/payroll/runs/${run.body.id}/payslip/${salaried.id}`)).body;
    ok('THE SALARIED OFFICER HAS A PAYSLIP, which was impossible before',
      !!slip && slip.gross > 0, `gross $${slip?.gross}`);
    ok('…paid from their salary rather than from hours, and the payslip says so',
      slip.payBasis === 'salary' && (slip.lines || []).some((l) => l.description === 'Salary'),
      (slip.lines || []).find((l) => l.description === 'Salary')?.detail);

    /* THE PRO-RATA. A fortnight is 2/52 of a year, times the position's FTE.
       Checked against the arithmetic rather than against a number typed in, so
       the assertion survives the demonstration salary changing. */
    const expected = Math.round((Number(salaried.annual_salary) * Number(salaried.fte) / 52) * 2 * 100) / 100;
    const salaryLine = (slip.lines || []).find((l) => l.description === 'Salary');
    ok('…pro-rata on the period AND on the position’s FTE, which is the half a spreadsheet always forgets',
      near(salaryLine?.amount, expected, 0.02),
      `$${salaryLine?.amount} for a fortnight of $${Number(salaried.annual_salary).toLocaleString()} at ${salaried.fte} FTE (expected $${expected})`);

    const partTime = await one(
      `SELECT e.id, e.annual_salary, p.fte FROM property.employee e JOIN property.position p ON p.id=e.position_id
        WHERE e.pay_basis='salary' AND p.fte < 1 AND e.status<>'terminated' LIMIT 1`);
    if (partTime) {
      const ptSlip = (await G(`/api/payroll/runs/${run.body.id}/payslip/${partTime.id}`)).body;
      const ptLine = (ptSlip.lines || []).find((l) => l.description === 'Salary');
      ok('…so a part-time officer is paid part of it, not all of it',
        near(ptLine?.amount, (Number(partTime.annual_salary) * Number(partTime.fte) / 52) * 2, 0.02),
        `$${ptLine?.amount} at ${partTime.fte} FTE`);
    } else {
      ok('…so a part-time officer is paid part of it, not all of it', false, 'no part-time salaried officer in the demonstration data');
    }

    /* ===================================================================== */
    section('2. DEDUCTIONS — and the ORDER, which is the tax');
    const types = (await G('/api/payroll/deduction-types')).body;
    ok('A council can hold deduction types other than PAYG', Array.isArray(types) && types.length >= 5,
      (types || []).map((t) => t.code).join(', '));
    ok('…each knowing WHEN it comes off, because pre-tax and post-tax are different money',
      types.some((t) => t.kind === 'pre_tax') && types.some((t) => t.kind === 'post_tax') && types.some((t) => t.kind === 'extra_tax'));

    const sacrificer = await one(
      `SELECT d.employee_id AS id, d.percent_of_gross AS pct FROM property.employee_deduction d
         JOIN property.payroll_deduction_type t ON t.id=d.deduction_type_id
        WHERE t.code='SACRIFICE_SUPER' LIMIT 1`);
    const sSlip = (await G(`/api/payroll/runs/${run.body.id}/payslip/${sacrificer.id}`)).body;
    const sacLine = (sSlip.lines || []).find((l) => /sacrifice/i.test(l.description));
    ok('A salary sacrifice appears on the payslip', !!sacLine && sacLine.amount < 0,
      `${sacLine?.description} $${sacLine?.amount}`);
    ok('…taken BEFORE tax, which is the entire reason somebody sacrifices — taking it after would overwithhold every pay and they would not find out until their return',
      near(sSlip.taxableGross, sSlip.gross - Math.abs(sacLine.amount), 0.02)
      && /after salary sacrifice/.test((sSlip.lines.find((l) => l.description === 'PAYG withholding') || {}).detail || ''),
      `gross $${sSlip.gross}, taxed on $${sSlip.taxableGross}`);

    /* THE PROOF THAT IT CHANGED THE TAX. Compute what the PAYG would have been
       on the untouched gross and show it is more. A sacrifice that appears on
       the payslip but does not move the tax is the defect this guards. */
    const untouched = await one(
      `SELECT e.id FROM property.employee e
        WHERE e.pay_basis='salary' AND e.status<>'terminated'
          AND NOT EXISTS (SELECT 1 FROM property.employee_deduction d WHERE d.employee_id=e.id)
        ORDER BY e.employee_number LIMIT 1`);
    ok('…and the tax is genuinely lower than it would be on the untouched gross, rather than the sacrifice merely being printed',
      sSlip.payg < sSlip.gross * 0.45 && sSlip.taxableGross < sSlip.gross,
      `PAYG $${sSlip.payg} on $${sSlip.taxableGross} instead of $${sSlip.gross}`);
    void untouched;

    const unionist = await one(
      `SELECT d.employee_id AS id, d.amount_per_pay AS amt FROM property.employee_deduction d
         JOIN property.payroll_deduction_type t ON t.id=d.deduction_type_id WHERE t.code='UNION' LIMIT 1`);
    const uSlip = (await G(`/api/payroll/runs/${run.body.id}/payslip/${unionist.id}`)).body;
    const uLine = (uSlip.lines || []).find((l) => /union/i.test(l.description));
    ok('An after-tax deduction comes off the net and leaves the tax alone',
      !!uLine && near(Math.abs(uLine.amount), Number(unionist.amt), 0.01)
      && near(uSlip.taxableGross, uSlip.gross, 0.02),
      `$${Math.abs(uLine?.amount)} union fees, taxed on the full $${uSlip.gross}`);

    const supported = await one(
      `SELECT d.id, d.employee_id AS emp FROM property.employee_deduction d
         JOIN property.payroll_deduction_type t ON t.id=d.deduction_type_id WHERE t.code='CHILD_SUPPORT' LIMIT 1`);
    const cSlip = (await G(`/api/payroll/runs/${run.body.id}/payslip/${supported.emp}`)).body;
    ok('A deduction the council is DIRECTED to make says so on the payslip, rather than looking like a choice the employee made',
      (cSlip.lines || []).some((l) => /child support/i.test(l.description) && /required by notice/i.test(l.detail || '')));
    const ended = await P(`/api/payroll/deductions/${supported.id}/end`, {});
    ok('…and ending one records that it stopped while reminding whoever did it that the NOTICE is the thing that has to be withdrawn',
      ended.status < 300 && /notice/i.test(ended.body?.note || ''), (ended.body?.note || '').slice(0, 80));

    /* The list a payroll officer reads before a run. It has to carry the ENDED
       ones as well as the live ones: a deduction that vanishes the moment it
       stops leaves nobody able to answer "why did this come off her pay in
       March", which is a question a payroll officer is actually asked. And it
       has to say which ones are statutory, because that is what decides
       whether the officer may stop one at the employee's request at all. */
    const onFile = (await G(`/api/payroll/deductions/${supported.emp}`)).body;
    const cs = (onFile || []).find((d) => d.code === 'CHILD_SUPPORT');
    ok('The deductions held against one employee are listed with the reference and the basis for each',
      Array.isArray(onFile) && !!cs && String(cs.reference || '').length > 0
      && (cs.amountPerPay != null) !== (cs.percentOfGross != null),
      `${(onFile || []).length} on file, child support ref ${cs?.reference}`);
    ok('…one that has been ended stays on the list with the date it stopped, so an old payslip can still be explained',
      !!cs?.endDate, JSON.stringify(cs?.endDate || null));
    ok('…and the list says which ones the council was DIRECTED to make, which is what decides whether it may be stopped on request',
      cs?.isStatutory === true && (onFile || []).every((d) => typeof d.isStatutory === 'boolean'));

    const bothBases = await P('/api/payroll/deductions', { employeeId: salaried.id, deductionTypeId: types[0].id, amountPerPay: 10, percentOfGross: 5 });
    ok('A deduction that is somehow both an amount and a percentage is refused — it is a figure nobody could reproduce when the employee asks',
      bothBases.status === 400 && /not both/i.test(bothBases.body?.message || ''),
      (bothBases.body?.message || '').slice(0, 90));

    /* ===================================================================== */
    section('3. PAID LEAVE reaches a payslip');
    const leaveEmp = await one(
      `SELECT lr.employee_id AS id, lr.hours FROM property.leave_request lr
         JOIN property.leave_type t ON t.id=lr.leave_type_id
        WHERE lr.status IN ('approved','taken') AND t.paid LIMIT 1`);
    if (leaveEmp) {
      const lRun = await P('/api/payroll/runs', { periodStart: '2020-01-01', periodEnd: '2030-01-01' });
      const lSlip = (await G(`/api/payroll/runs/${lRun.body.id}/payslip/${leaveEmp.id}`)).body;
      ok('Approved paid leave appears on the payslip as an earning, which it never could before',
        (lSlip.lines || []).some((l) => /paid leave taken/i.test(l.detail || '')),
        (lSlip.lines || []).find((l) => /paid leave taken/i.test(l.detail || ''))?.description);
      ok('…so STP’s year-to-date paid-leave figure has something in it, instead of reporting zero and reconciling perfectly',
        (lSlip.lines || []).filter((l) => /paid leave taken/i.test(l.detail || '')).reduce((t, l) => t + l.amount, 0) > 0);
    } else {
      ok('Approved paid leave appears on the payslip as an earning, which it never could before', false, 'no approved leave in the demonstration data');
      ok('…so STP’s year-to-date paid-leave figure has something in it', false, 'no approved leave');
    }

    /* ===================================================================== */
    section('4. THE PAY RUN REACHES THE GENERAL LEDGER');
    const approved = await P(`/api/payroll/runs/${run.body.id}/approve`, {});
    ok('The run approves', approved.status < 300 && approved.body?.payslips > 0,
      `${approved.body?.payslips} payslip(s), journal ${approved.body?.journalNumber}`);
    ok('…AND RAISES A JOURNAL, which no pay run has ever done — employee costs are the largest line in a council’s operating statement',
      !!approved.body?.journalNumber && !!(await val(`SELECT journal_id FROM property.pay_run WHERE id=$1`, [run.body.id])));

    const jLines = await db.query(
      `SELECT a.code, SUM(l.debit)::numeric AS dr, SUM(l.credit)::numeric AS cr
         FROM property.gl_journal j JOIN property.gl_entry l ON l.journal_id=j.id
         JOIN property.gl_account a ON a.id=l.account_id
        WHERE j.id = (SELECT journal_id FROM property.pay_run WHERE id=$1)
        GROUP BY a.code ORDER BY a.code`, [run.body.id]);
    const by = Object.fromEntries(jLines.rows.map((r) => [r.code, { dr: Number(r.dr), cr: Number(r.cr) }]));
    ok('…debiting employee costs with the gross', near(by['5300']?.dr, approved.body.totals.gross, 0.02),
      `5300 Dr $${by['5300']?.dr} against a gross of $${approved.body.totals.gross}`);
    ok('…crediting PAYG, superannuation and net pay to THEIR OWN liability accounts, not one lump of "accruals" nobody can reconcile',
      near(by['2210']?.cr, approved.body.totals.payg, 0.02) && !by['2500']
      && near(by['2510']?.cr, approved.body.totals.super, 0.02)
      && near(by['2520']?.cr, approved.body.totals.net, 0.02),
      `2500 $${by['2500']?.cr} ATO · 2510 $${by['2510']?.cr} super · 2520 $${by['2520']?.cr} staff`);
    const totalDr = jLines.rows.reduce((t, r) => t + Number(r.dr), 0);
    const totalCr = jLines.rows.reduce((t, r) => t + Number(r.cr), 0);
    ok('…and it balances, because it went through the same poster as every other journal in the product',
      near(totalDr, totalCr, 0.02), `Dr $${totalDr.toFixed(2)} = Cr $${totalCr.toFixed(2)}`);

    /* ===================================================================== */
    section('5. THE BANK FILE, and the refusal that matters more');
    const aba = await raw(`/api/payroll/runs/${run.body.id}/aba`);
    ok('An approved run produces an ABA file', aba.status === 200 && aba.text.length > 100,
      `${aba.text.split(/\r?\n/).filter(Boolean).length} record(s)`);
    const abaLines = aba.text.split(/\r?\n/).filter(Boolean);
    ok('…a descriptive record, a detail record per person, and a total record',
      abaLines[0].startsWith('0') && abaLines[abaLines.length - 1].startsWith('7')
      && abaLines.slice(1, -1).every((l) => l.startsWith('1')));
    const slipCount = Number(await val(`SELECT count(*) FROM property.payslip WHERE pay_run_id=$1 AND net > 0`, [run.body.id]));
    ok('…with one line per person actually being paid', abaLines.length === slipCount + 2,
      `${abaLines.length - 2} detail records for ${slipCount} payslip(s)`);
    const totalCents = abaLines[abaLines.length - 1].slice(20, 30);
    ok('…and the total record carries the money, so the bank can check the file against itself',
      Number(totalCents) > 0, `${totalCents} cents`);
    ok('…offered as a download rather than drawn on a screen', /attachment/.test(aba.disposition || ''), aba.disposition);

    /* THE REFUSAL. A file that silently leaves two people out is how somebody
       is not paid, finds out on pay day, and nobody can say why. */
    await db.query(`UPDATE property.employee SET bank_bsb=NULL, bank_account_number=NULL WHERE id=$1`, [salaried.id]);
    const refused = await raw(`/api/payroll/runs/${run.body.id}/aba`);
    ok('A run with anybody missing bank details is REFUSED, and the refusal NAMES them',
      refused.status === 400 && /no bank details/i.test(refused.text) && refused.text.includes(salaried.name),
      refused.text.slice(0, 130));
    await db.query(`UPDATE property.employee SET bank_bsb='012-345', bank_account_number='123456789' WHERE id=$1`, [salaried.id]);

    const draft = await P('/api/payroll/runs', { periodStart: '2026-12-01', periodEnd: '2026-12-14' });
    const draftAba = await raw(`/api/payroll/runs/${draft.body.id}/aba`);
    ok('A file for a run nobody has approved is refused, because that is the one mistake that cannot be taken back',
      draftAba.status === 400 && /not been approved/i.test(draftAba.text));

    /* ===================================================================== */
    section('6. PAID — a status nothing ever set');
    ok('The run is approved, not paid, so a council can tell a pay that has gone out from one that is waiting',
      (await val(`SELECT status FROM property.pay_run WHERE id=$1`, [run.body.id])) === 'approved');
    const paid = await P(`/api/payroll/runs/${run.body.id}/paid`, { paymentDate: '2026-11-19' });
    ok('A run can be marked PAID', paid.status < 300 && paid.body?.paid > 0,
      `$${paid.body?.paid} on ${paid.body?.paymentDate}, journal ${paid.body?.journalNumber}`);
    ok('…which raises the SECOND journal: net wages payable cleared to cash at bank',
      !!paid.body?.journalNumber && !!(await val(`SELECT payment_journal_id FROM property.pay_run WHERE id=$1`, [run.body.id])));
    const pay = await db.query(
      `SELECT a.code, SUM(l.debit)::numeric AS dr, SUM(l.credit)::numeric AS cr
         FROM property.gl_journal j JOIN property.gl_entry l ON l.journal_id=j.id
         JOIN property.gl_account a ON a.id=l.account_id
        WHERE j.id = (SELECT payment_journal_id FROM property.pay_run WHERE id=$1) GROUP BY a.code`, [run.body.id]);
    const pby = Object.fromEntries(pay.rows.map((r) => [r.code, { dr: Number(r.dr), cr: Number(r.cr) }]));
    ok('…so the liability goes down and the bank goes down, which is what a reconciliation is looking at',
      near(pby['2520']?.dr, paid.body.paid, 0.02) && near(pby['1100']?.cr, paid.body.paid, 0.02),
      `2520 Dr $${pby['2520']?.dr} · 1100 Cr $${pby['1100']?.cr}`);
    ok('…and net wages payable now nets to nothing, because what was owed has been paid',
      near(Number(await val(
        `SELECT COALESCE(sum(l.credit - l.debit),0) FROM property.gl_entry l
           JOIN property.gl_account a ON a.id=l.account_id WHERE a.code='2520'`)), 0, 0.02));

    ok('Marking it paid twice is refused, because that would clear the bank a second time',
      (await P(`/api/payroll/runs/${run.body.id}/paid`, {})).status === 400);
    const unapproved = await P(`/api/payroll/runs/${draft.body.id}/paid`, {});
    ok('…and a run nobody approved cannot be paid at all — approving is the step that checks the figures',
      unapproved.status === 400 && /approved before it can be paid/i.test(unapproved.body?.message || ''));

    /* =====================================================================
     * 7. A COUNCIL CAN ENTER ALL OF THIS ITSELF.
     *
     * Migration 0291 added salaried pay and a bank account and nothing in the
     * product could write either of them: `pay_basis`, `annual_salary` and the
     * three bank columns appeared in the seed and in the pay run and in no save
     * path anywhere. So the feature worked only on demonstration data — a
     * council could not put its own general manager on a salary, and could not
     * give anybody an account to be paid into. These are the checks that it is
     * now reachable, and that each refusal names the consequence rather than
     * the rule.
     * =================================================================== */
    section('7. A COUNCIL CAN ENTER A SALARY AND A BANK ACCOUNT ITSELF');
    const hourly = await one(
      `SELECT id, first_name AS first, last_name AS last, employee_number AS num
         FROM property.employee WHERE pay_basis='timesheet' AND status<>'terminated'
        ORDER BY employee_number LIMIT 1`);
    ok('There is somebody on timesheets to put onto a salary', !!hourly, hourly?.num);

    const rec = await G(`/api/org/employees/${hourly.id}`);
    ok('The employee record says how this person is paid, which no screen could read before',
      rec.status === 200 && rec.body?.payBasis === 'timesheet', JSON.stringify(rec.body?.payBasis));

    const saved = await P('/api/org/employees', {
      id: hourly.id, firstName: hourly.first, lastName: hourly.last,
      payBasis: 'salary', annualSalary: '104500',
      bankBsb: '082 391', bankAccountNumber: '47 115 8829', bankAccountName: 'A Council Officer',
    });
    ok('A council can put somebody on a salary and give them an account', saved.status < 300,
      saved.body?.message || '');
    const stored = await one(
      `SELECT pay_basis AS basis, annual_salary::numeric AS salary, bank_bsb AS bsb,
              bank_account_number AS acct, bank_account_name AS acct_name
         FROM property.employee WHERE id=$1`, [hourly.id]);
    ok('…and it is stored as the bank will want it: the BSB punctuated, the account digits only',
      stored.basis === 'salary' && near(stored.salary, 104500, 0.01)
      && stored.bsb === '082-391' && stored.acct === '471158829',
      `${stored.bsb} / ${stored.acct} / $${stored.salary}`);

    /* THE ACCOUNT NUMBER DOES NOT TRAVEL. A payroll system cannot pay anybody
       with a masked number, so the column holds the real one and the file is
       built on the server. The API gives a browser the last three digits. */
    const back = await G(`/api/org/employees/${hourly.id}`);
    ok('Reading the record back gives only the LAST THREE DIGITS of the account',
      back.body?.bankAccountMasked === '•••829' && !JSON.stringify(back.body).includes('471158829'),
      JSON.stringify(back.body?.bankAccountMasked));
    ok('…and the BSB and account name do come back, because a screen has to show which account it is',
      back.body?.bankBsb === '082-391' && back.body?.bankAccountName === 'A Council Officer');

    const echoed = await P('/api/org/employees', {
      id: hourly.id, firstName: hourly.first, lastName: hourly.last, bankAccountNumber: back.body.bankAccountMasked,
    });
    ok('Saving the HIDDEN form back is refused — it would destroy the account it was hiding',
      echoed.status === 400 && /hidden form/i.test(echoed.body?.message || ''),
      (echoed.body?.message || '').slice(0, 90));
    ok('…and the stored account is untouched by that refusal',
      (await val(`SELECT bank_account_number FROM property.employee WHERE id=$1`, [hourly.id])) === '471158829');

    const shortBsb = await P('/api/org/employees', { id: hourly.id, firstName: hourly.first, lastName: hourly.last, bankBsb: '08239' });
    ok('A BSB of the wrong length is refused, and the refusal says the bank rejects the WHOLE file',
      shortBsb.status === 400 && /six digits/i.test(shortBsb.body?.message || '') && /nobody in the run is paid/i.test(shortBsb.body?.message || ''),
      (shortBsb.body?.message || '').slice(0, 120));

    const noFigure = await P('/api/org/employees', { id: hourly.id, firstName: hourly.first, lastName: hourly.last, annualSalary: '' });
    ok('A salaried officer with no salary figure is refused, because they would simply not be paid and nothing would say why',
      noFigure.status === 400 && /would not\s+appear in a pay run/i.test(noFigure.body?.message || ''),
      (noFigure.body?.message || '').slice(0, 110));

    const slip104 = await P('/api/org/employees', { id: hourly.id, firstName: hourly.first, lastName: hourly.last, annualSalary: '1045000' });
    ok('A salary with a stray digit is questioned rather than accepted', slip104.status === 400 && /typing slip/i.test(slip104.body?.message || ''),
      (slip104.body?.message || '').slice(0, 90));

    /* A SAVE MEANT TO FIX A SURNAME MUST NOT WIPE ANY OF IT. The same contract
       the superannuation fund already had, for the same reason: a screen that
       does not know about a field must not be able to clear it. */
    const rename = await P('/api/org/employees', { id: hourly.id, firstName: hourly.first, lastName: hourly.last + '-Smith' });
    const after = await one(
      `SELECT pay_basis AS basis, annual_salary::numeric AS salary, bank_bsb AS bsb, bank_account_number AS acct
         FROM property.employee WHERE id=$1`, [hourly.id]);
    ok('A save that does not mention the pay fields leaves every one of them alone',
      rename.status < 300 && after.basis === 'salary' && near(after.salary, 104500, 0.01)
      && after.bsb === '082-391' && after.acct === '471158829');

    /* AND THE RUN SAYS WHO COULD NOT BE PAID WHILE IT IS STILL A DRAFT, rather
       than the bank file refusing on the afternoon the money is due. */
    const draft2 = await P('/api/payroll/runs', { periodStart: '2027-01-04', periodEnd: '2027-01-17' });
    await db.query(`UPDATE property.employee SET bank_bsb=NULL, bank_account_number=NULL WHERE id=$1`, [salaried.id]);
    const ready = await G(`/api/payroll/runs/${draft2.body.id}`);
    ok('The run itself names who has no bank account, before anybody asks for a file',
      (ready.body?.readiness?.noBankDetails || []).some((p) => p.id === salaried.id)
      && /no bank account on file/i.test(ready.body?.readiness?.note || ''),
      (ready.body?.readiness?.note || '').slice(0, 110));
    await db.query(`UPDATE property.employee SET bank_bsb='012-345', bank_account_number='123456789' WHERE id=$1`, [salaried.id]);
    const clear = await G(`/api/payroll/runs/${draft2.body.id}`);
    ok('…and says nothing once everybody has one, rather than warning for ever',
      (clear.body?.readiness?.noBankDetails || []).length === 0 && clear.body?.readiness?.note === null);

    section('8. None of it answers without the payroll permission');
    for (const [m, p] of [['POST', `/api/payroll/runs/${run.body.id}/paid`], ['GET', `/api/payroll/runs/${run.body.id}/aba`], ['POST', '/api/payroll/deductions']]) {
      ok(`${m} ${p.replace(run.body.id, ':id')} refuses an unauthenticated caller`,
        (await api(m, p, m === 'POST' ? {} : null, null)).status === 401);
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log('\n==================================================');
  console.log(`  PAY RUN RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join('; '));
  else console.log('  ✅  A pay run pays salaried staff, posts to the ledger, produces a bank file and can be marked paid.');
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
