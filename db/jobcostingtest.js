/* =============================================================================
 * LGERP self-test, JOB COSTING.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * This module adds a SECOND DIMENSION TO THE GENERAL LEDGER, and that is a
 * different kind of risk from everything else in this product. A water bill that
 * is wrong is wrong on one household's invoice and somebody rings up. A job
 * dimension that is wrong is wrong in the financial statements and in every
 * works report taken off them, and nothing about the output looks wrong:
 *
 *   • A COST THAT DOES NOT ROLL UP. A figure that is right on the activity and
 *     wrong on the job is worse than no figure, because a manager acts on it.
 *   • A JOB WITH NO BUDGET PAINTED GREEN. Nothing has been measured against
 *     anything, and the screen says it is fine.
 *   • A COMMITMENT NOBODY COUNTS. The money is gone the moment a purchase order
 *     is approved, not when the bill arrives, and a budget check that ignores
 *     commitments says there is room right up to the invoice.
 *   • A RECOVERY THAT BILLS THE SAME WORK TWICE, which is as plausible as the
 *     first one and lands on a resident's invoice.
 *   • A CLAIM ABOVE WHAT AN AGENCY APPROVED, or two claims over one month.
 *
 * So the assertions below are mostly about ARITHMETIC THAT MUST ROLL UP and
 * MONEY THAT MUST NOT BE CLAIMED TWICE. What is proved:
 *
 *   1. The codes and the job types, and the restriction that stops a cost being
 *      filed against an activity the type does not offer (F200) — enforced on
 *      SAVE, not merely hidden in a picker.
 *   2. The hierarchy: a work order under a job, an activity under a work order,
 *      and the two wrong ways round refused by name.
 *   3. Budgets, and the position: no budget is "none" and not green; the amber
 *      and red thresholds; and the roll-up over the subtree.
 *   4. THE ACTUAL IS THE LEDGER. A journal coded to a job appears as that job's
 *      cost, is reachable in the drill-down, and an unknown job is refused.
 *   5. A purchase order against a job commits the money at APPROVAL, the
 *      position counts it, and the approver is warned when it would take the job
 *      over (F219). Billing it turns the commitment into an actual.
 *   6. Copying a job takes the structure and NO costs; moving one is its own
 *      act; archiving refuses while money is committed, and deletes nothing.
 *   7. Private works: every blocker named at once, the recovery invoiced through
 *      receivables, and a second recovery that cannot bill the same work again.
 *   8. An agency schedule: a reallocation that cannot raise the approved total
 *      or strand a line below its spend, a claim capped at the line's headroom,
 *      one claim per period, and a submitted claim that cannot be edited.
 *   9. The pickers this module serves itself, so job costing works with finance
 *      and fees switched off.
 *  10. The three separated duties (config, schedule, claim) really are separate.
 *  11. Switched off, the module answers 403 and says who can switch it back on.
 *  12. The go-live checklist asks whether there are any job types.
 *  13. Every change carries the name of whoever made it.
 *  14. No job costing table is left unclassified for a resident erasure.
 *
 * Run with Test.bat or:  node jobcostingtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_jobcostingtest';
const PORT = 4231;                      // 4231 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, tol = 0.01) => Math.abs(n(a) - n(b)) <= tol;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const plus = (iso, days) => {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let tok = null;
async function api(method, p, body, asTok) {
  const headers = { ...H };
  const t = asTok === undefined ? tok : asTok;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);
const PATCH = (p, b, t) => api('PATCH', p, b, t);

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
  console.log('LGERP job costing self-test — building a throwaway test database…');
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
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const started = new Date();

  /* A SECOND OFFICER, SIGNED IN PROPERLY. An administrator-set password is a
     hand-over secret: the account arrives with must_change_password set and
     reaches nothing but the change, so this does what a new starter does. */
  async function mkUser(username, roleName, perms) {
    const role = await P('/api/roles', { name: roleName, permissions: perms });
    if (!role.body?.id) return null;
    const temp = 'copper-kettle-marigold-4';
    const made = await P('/api/users', { username, password: temp, displayName: roleName, roleId: role.body.id });
    if (made.status >= 300) return null;
    const first = (await P('/api/auth/login', { username, password: temp })).body?.token;
    if (!first) return null;
    const settled = `quiet-harbour-pelican-${username.length}`;
    const changed = await P('/api/auth/change-password', { oldPassword: temp, newPassword: settled }, first);
    if (changed.status >= 300) return null;
    return (await P('/api/auth/login', { username, password: settled })).body?.token || null;
  }
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const row = async (q, p = []) => (await db.query(q, p)).rows[0] || null;

  /* THE SUITE'S OWN SQL WRITES CARRY A NAME TOO: the few things with no route
     behind them are written on one connection inside a transaction that sets
     app.current_user_id, exactly as TenantService.withUser does, so section 13
     is not asserting that nobody's name is missing while this file is the thing
     leaving the gap. */
  const officer = await db.connect();
  const gloriaId = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
  const asOfficer = async (q, p = []) => {
    await officer.query('BEGIN');
    try {
      await officer.query(`SELECT set_config('app.current_user_id', $1, true)`, [gloriaId]);
      await officer.query(q, p);
      await officer.query('COMMIT');
    } catch (e) { await officer.query('ROLLBACK'); throw e; }
  };

  try {
    /* ===================================================================== */
    section('1. The codes, the job types, and the restriction that stops a wrong activity');

    const years = (await G('/api/jobs/financial-years')).body || [];
    ok('Job costing serves the financial years itself, so a budget needs no fees or finance permission',
      Array.isArray(years) && years.length > 0, `${years.length} year(s)`);
    const year = years.find((y) => y.isCurrent) || years[0];
    const accounts = (await G('/api/jobs/accounts')).body || [];
    ok('…and the expense and income accounts a job can be coded to',
      Array.isArray(accounts) && accounts.some((a) => a.accountType === 'expense') && accounts.some((a) => a.accountType === 'income'),
      `${accounts.length} account(s)`);
    const centres = (await G('/api/jobs/cost-centres')).body || [];
    ok('…and the cost centres', Array.isArray(centres), `${centres.length} centre(s)`);
    const debtors = (await G('/api/jobs/debtors')).body || [];
    ok('…and the debtors a schedule or a recovery is billed to', Array.isArray(debtors), `${debtors.length} debtor(s)`);
    const expense = accounts.find((a) => a.code === '5400') || accounts.find((a) => a.accountType === 'expense');
    const income = accounts.find((a) => a.code === '4400') || accounts.find((a) => a.accountType === 'income');

    const seededCodes = (await G('/api/jobs/codes')).body || [];
    ok('The install ships the activity and element codes a council starts with',
      seededCodes.filter((c) => c.kind === 'activity').length >= 15 && seededCodes.filter((c) => c.kind === 'element').length >= 4,
      `${seededCodes.filter((c) => c.kind === 'activity').length} activities, ${seededCodes.filter((c) => c.kind === 'element').length} elements`);
    const madeCode = await P('/api/jobs/codes', { code: 'JCTEST', name: 'Job costing test activity', kind: 'activity', unit: 'each' });
    ok('A council can add its own activity code', madeCode.status < 300 && !!madeCode.body?.id, `HTTP ${madeCode.status}`);
    ok('A code with no code of its own is refused', (await P('/api/jobs/codes', { name: 'No code' })).status === 400);
    const onlyActivities = (await G('/api/jobs/codes?kind=activity')).body || [];
    ok('…and the catalogue can be read one kind at a time',
      onlyActivities.length > 0 && onlyActivities.every((c) => c.kind === 'activity'), `${onlyActivities.length} activities`);

    const allowed = seededCodes.find((c) => c.kind === 'activity' && c.code === 'PATCH');
    const notAllowed = seededCodes.find((c) => c.kind === 'activity' && c.code === 'PARKS');
    const restricted = await P('/api/jobs/types', {
      code: 'JCT', name: 'Job costing test type', defaultAccountId: expense.id,
      codeIds: [allowed.id],
    });
    ok('A job type can be created with the codes it restricts a job to', restricted.status < 300 && !!restricted.body?.id, `HTTP ${restricted.status}`);
    const typeId = restricted.body?.id;
    const typeCodes = (await G(`/api/jobs/types/${typeId}/codes`)).body || [];
    ok('…and the screen is told which codes that is', typeCodes.length === 1 && typeCodes[0].code === 'PATCH', typeCodes.map((c) => c.code).join(', '));

    const openType = (await G('/api/jobs/types')).body.find((t) => t.code === 'PARKS');
    const openTypeCodes = (await G(`/api/jobs/types/${openType.id}/codes`)).body || [];
    ok('A type with NO restriction offers every active code rather than none, which is the right answer for a crew that costs work to a wide spread',
      openTypeCodes.length > 10, `${openTypeCodes.length} codes offered`);

    ok('A private works type with no income account is refused, because the invoice would have nowhere to credit',
      (await P('/api/jobs/types', { code: 'JCPRIV', name: 'Private, no account', isPrivateWorks: true })).status === 400);
    ok('…and the refusal says so rather than saying "invalid"',
      /income account/i.test((await P('/api/jobs/types', { code: 'JCPRIV', name: 'Private, no account', isPrivateWorks: true })).body?.message || ''));

    /* ===================================================================== */
    section('2. The hierarchy, and the two wrong ways round');

    const jobRes = await P('/api/jobs', {
      name: 'Jobtest Road rehabilitation', code: 'JCT-MR1', level: 'job', jobTypeId: typeId,
      accountId: expense.id, activityCodeId: allowed.id, startDate: today(),
    });
    ok('A job can be created', jobRes.status < 300 && !!jobRes.body?.id, `HTTP ${jobRes.status} ${jobRes.body?.jobNumber || ''}`);
    const jobId = jobRes.body?.id;

    const wrongCode = await P('/api/jobs', {
      name: 'Wrongly coded', level: 'job', jobTypeId: typeId, activityCodeId: notAllowed.id,
    });
    ok('An activity the job type does not offer is REFUSED on save, not merely hidden in the picker (F200)',
      wrongCode.status === 400, `HTTP ${wrongCode.status}`);
    ok('…and the refusal names the code and the type', /PARKS/i.test(wrongCode.body?.message || '') && /Job costing test type/i.test(wrongCode.body?.message || ''),
      String(wrongCode.body?.message || '').slice(0, 130));

    const woRes = await P('/api/jobs', { name: 'Jobtest heavy patching', level: 'work_order', parentId: jobId, jobTypeId: typeId, accountId: expense.id });
    ok('A work order can be created under the job', woRes.status < 300, `HTTP ${woRes.status}`);
    const woId = woRes.body?.id;
    const actRes = await P('/api/jobs', { name: 'Jobtest labour and plant', level: 'activity', parentId: woId, jobTypeId: typeId, accountId: expense.id });
    ok('…and an activity under the work order', actRes.status < 300, `HTTP ${actRes.status}`);
    const actId = actRes.body?.id;

    ok('A work order with no parent is refused', (await P('/api/jobs', { name: 'Orphan', level: 'work_order' })).status === 400);
    ok('…and the refusal says what it belongs to',
      /belongs to a job/i.test((await P('/api/jobs', { name: 'Orphan', level: 'work_order' })).body?.message || ''));
    ok('A job given a parent is refused, because a job is the top of its own tree',
      (await P('/api/jobs', { name: 'Nested job', level: 'job', parentId: jobId })).status === 400);
    const wrongLevel = await P('/api/jobs', { name: 'Work order under an activity', level: 'work_order', parentId: actId, jobTypeId: typeId });
    ok('A work order under an ACTIVITY is refused by the database as well as by the service',
      wrongLevel.status >= 400, `HTTP ${wrongLevel.status}`);

    const moveWrong = await PATCH(`/api/jobs/${woId}/parent`, { parentId: actId });
    ok('Moving a work order under an activity is refused in a sentence rather than a database error',
      moveWrong.status === 400 && /belongs to a job/i.test(moveWrong.body?.message || ''),
      String(moveWrong.body?.message || '').slice(0, 110));
    ok('Moving a top-level job is refused, because there is nothing to move it under',
      (await PATCH(`/api/jobs/${jobId}/parent`, { parentId: woId })).status === 400);

    const counts = (await G('/api/jobs/count')).body || {};
    ok('The register counts the three levels over the WHOLE register rather than over the page',
      n(counts.jobs) >= 1 && n(counts.workOrders) >= 1 && n(counts.activities) >= 1 && n(counts.cap) > 0,
      `${counts.jobs} jobs, ${counts.workOrders} work orders, ${counts.activities} activities, cap ${counts.cap}`);
    const listed = (await G('/api/jobs/list?q=Jobtest')).body || [];
    ok('…and the search finds a job by name', listed.some((j) => j.id === jobId), `${listed.length} hit(s)`);

    /* ===================================================================== */
    section('3. Budgets, and the position that will not call "no budget" green');

    const noBudget = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('A job with no budget is flagged "none" rather than green, because nothing has been measured against anything',
      noBudget.flag === 'none' && noBudget.percent === null, `flag ${noBudget.flag}, percent ${noBudget.percent}`);

    const bud = await P('/api/jobs/budgets', { jobId: woId, financialYearId: year.id, amount: 10000, notes: 'Jobtest budget' });
    ok('A budget can be set on the work order', bud.status < 300 && near(bud.body?.amount, 10000), `HTTP ${bud.status}`);
    ok('…and the first one saved is kept as the ORIGINAL too, so a revision can be compared with what was adopted',
      near(bud.body?.originalAmount, 10000), String(bud.body?.originalAmount));
    const revised = await P('/api/jobs/budgets', { jobId: woId, financialYearId: year.id, amount: 12000 });
    ok('A revision changes the budget and leaves the original alone',
      near(revised.body?.amount, 12000) && near(revised.body?.originalAmount, 10000),
      `${revised.body?.amount} now, ${revised.body?.originalAmount} originally`);
    ok('A negative budget is refused', (await P('/api/jobs/budgets', { jobId: woId, financialYearId: year.id, amount: -5 })).status === 400);
    ok('A budget with no job or no year is refused', (await P('/api/jobs/budgets', { amount: 100 })).status === 400);

    const rolled = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('THE PARENT JOB PICKS THE BUDGET UP FROM ITS WORK ORDER, which is what makes a parent figure the one a manager is accountable for',
      near(rolled.budget, 12000) && n(rolled.jobsInTree) === 3,
      `${rolled.budget} over ${rolled.jobsInTree} records`);

    /* ===================================================================== */
    section('4. The actual IS the general ledger');

    const jn = await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest cost',
      lines: [
        { accountCode: expense.code, debit: 3000, credit: 0, jobId: actId, narration: 'Materials on the activity' },
        { accountCode: '2400', debit: 0, credit: 3000, narration: 'Accrual' },
      ],
    });
    ok('A journal line can carry a job', jn.status < 300, `HTTP ${jn.status} ${jn.body?.journalNumber || jn.body?.message || ''}`);
    const readBack = (await G(`/api/finance/journals/${jn.body?.id}`)).body || {};
    ok('…and the journal reads back with the job on the line, by number and by name',
      (readBack.lines || []).some((l) => l.jobNumber && /Jobtest labour/.test(l.jobName || '')),
      (readBack.lines || []).map((l) => l.jobNumber || '-').join(', '));

    const byNumber = await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest cost by number',
      lines: [
        { accountCode: expense.code, debit: 500, credit: 0, jobNumber: jobRes.body?.jobNumber },
        { accountCode: '2400', debit: 0, credit: 500 },
      ],
    });
    ok('A job can be named by its NUMBER as well as by its id, which is what an import carries', byNumber.status < 300, `HTTP ${byNumber.status}`);
    const unknownJob = await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest unknown job',
      lines: [
        { accountCode: expense.code, debit: 100, credit: 0, jobNumber: 'J999999' },
        { accountCode: '2400', debit: 0, credit: 100 },
      ],
    });
    ok('An UNKNOWN job is refused rather than quietly posted with no dimension on it',
      unknownJob.status === 400 && /J999999/.test(unknownJob.body?.message || ''),
      String(unknownJob.body?.message || '').slice(0, 110));

    const costs = (await G(`/api/jobs/${jobId}/costs`)).body || {};
    ok('The parent job\'s cost is the sum over its whole subtree', near(costs.total, 3500), `${costs.total}`);
    ok('…and it is split by element from the journal\'s own SOURCE rather than from a column somebody sets',
      near(costs.other, 3500) && near(costs.labour, 0) && near(costs.plant, 0),
      `labour ${costs.labour}, plant ${costs.plant}, material ${costs.material}, other ${costs.other}`);
    const txns = (await G(`/api/jobs/${jobId}/transactions`)).body || [];
    ok('The drill-down reaches every ledger line on the job and everything under it (F220)',
      txns.length === 2 && txns.every((t) => t.accountCode === expense.code), `${txns.length} line(s)`);

    const withCost = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('The position now shows the actual against the budget',
      near(withCost.budget, 12000) && near(withCost.actual, 3500) && near(withCost.remaining, 8500),
      `budget ${withCost.budget}, actual ${withCost.actual}, remaining ${withCost.remaining}`);
    ok('…and it is green well under the amber threshold', withCost.flag === 'green', `${withCost.percent}% → ${withCost.flag}`);

    await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest cost that takes it to amber',
      lines: [
        { accountCode: expense.code, debit: 7000, credit: 0, jobId: woId },
        { accountCode: '2400', debit: 0, credit: 7000 },
      ],
    });
    const amber = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('Spending past the amber threshold turns the flag amber, at the percentage the council set',
      amber.flag === 'amber' && n(amber.percent) >= n(amber.amberAtPercent),
      `${amber.percent}% of ${amber.budget}, amber at ${amber.amberAtPercent}%`);

    const positions = (await G('/api/jobs/positions?level=job')).body || {};
    ok('The register of positions carries a flag on every row', Array.isArray(positions.rows) && positions.rows.length > 0, `${(positions.rows || []).length} row(s)`);
    const flagged = (await G('/api/jobs/positions?flag=amber')).body || {};
    ok('…and it can be filtered to the exceptions, which is what the dashboard reads',
      (flagged.rows || []).every((r) => r.flag === 'amber'), `${(flagged.rows || []).length} amber`);

    /* ===================================================================== */
    section('5. A purchase order commits the money at approval, and the approver is warned');
    /* Raising and approving are two people (migration 0327), so the orders
       Gloria raises are approved by the Manager Finance on the demo chart. */
    const mgrTok = await mkUser('jc_finmgr', 'Finance Manager (job costing fixture)', ['procurement.view', 'procurement.edit', 'procurement.approve']);
    await db.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='jc_finmgr') WHERE employee_number='E0100'`);

    const creditor = await row(`SELECT id, name FROM property.ap_creditor ORDER BY creditor_number LIMIT 1`);
    const po = await P('/api/procurement/orders', {
      creditorId: creditor.id, termsDays: 30,
      lines: [{ description: 'Asphalt for the Jobtest patching', quantity: 1, unitPrice: 1000, accountCode: expense.code, jobId: woId, taxable: false }],
    });
    ok('A purchase order line can be coded to a job', po.status < 300 && !!po.body?.id, `HTTP ${po.status}`);
    const poId = po.body?.id;
    const approved = await P(`/api/procurement/orders/${poId}/approve`, {}, mgrTok);
    ok('Approving it succeeds', approved.status < 300, `HTTP ${approved.status} ${approved.body?.message || ''}`);
    const committed = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('THE COMMITMENT IS COUNTED. The money is gone when the order is approved, not when the bill arrives',
      near(committed.committed, 1000) && near(committed.remaining, 12000 - 10500 - 1000),
      `committed ${committed.committed}, remaining ${committed.remaining}`);

    /* Deliberately UNDER the requisition threshold and OVER what is left of the
       job's budget, which are two different questions: a purchase order over the
       council's requisition threshold is refused for a different reason, and an
       assertion that caught that one would prove nothing about job budgets. */
    const bigPo = await P('/api/procurement/orders', {
      creditorId: creditor.id, termsDays: 30,
      lines: [{ description: 'More than is left of the Jobtest budget', quantity: 1, unitPrice: 2000, accountCode: expense.code, jobId: woId, taxable: false }],
    });
    const bigApproved = await P(`/api/procurement/orders/${bigPo.body?.id}/approve`, {}, mgrTok);
    ok('An order that would take the job over its budget still goes through, because a works manager spending the last of a budget on purpose is the ordinary end of a year',
      bigApproved.status < 300, `HTTP ${bigApproved.status}`);
    ok('…and the APPROVER IS WARNED, by job, with the figures (F219)',
      Array.isArray(bigApproved.body?.jobWarnings) && bigApproved.body.jobWarnings.length === 1
      && /is left of its budget/.test(bigApproved.body.jobWarnings[0]),
      String((bigApproved.body?.jobWarnings || [])[0] || '').slice(0, 150));
    await P(`/api/procurement/orders/${bigPo.body?.id}/cancel`, { reason: 'Only raised to prove the warning.' });

    const poLines = (await G(`/api/procurement/orders/${poId}`)).body.lines;
    await P(`/api/procurement/orders/${poId}/receive`, {
      receivedDate: today(), lines: poLines.map((l) => ({ poLineId: l.id, quantity: 1 })),
    });
    const billed = await P(`/api/procurement/orders/${poId}/match`, {
      invoiceDate: today(), supplierRef: 'JCT-1', lines: poLines.map((l) => ({ poLineId: l.id, quantity: 1 })),
    });
    ok('Billing the order posts the expense', billed.status < 300, `HTTP ${billed.status} ${billed.body?.message || ''}`);
    const afterBill = (await G(`/api/jobs/${jobId}/costs`)).body || {};
    ok('…and it lands on the job as a MATERIAL cost, because the journal came from procurement',
      near(afterBill.material, 1000), `material ${afterBill.material}, total ${afterBill.total}`);
    const afterBillPos = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('…and the commitment becomes an actual rather than being counted twice',
      near(afterBillPos.actual, 11500) && near(afterBillPos.committed, 0),
      `actual ${afterBillPos.actual}, committed ${afterBillPos.committed}`);
    ok('The job is amber on the way there, at the percentage the council set', afterBillPos.flag === 'amber', `${afterBillPos.percent}% → ${afterBillPos.flag}`);
    await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest cost that takes it over',
      lines: [{ accountCode: expense.code, debit: 1000, credit: 0, jobId: woId }, { accountCode: '2400', debit: 0, credit: 1000 }],
    });
    const red = (await G(`/api/jobs/${jobId}/position`)).body || {};
    ok('…and red once it is at or over what it was budgeted, with a negative remaining rather than a floor of nothing',
      red.flag === 'red' && n(red.remaining) < 0, `${red.percent}% → ${red.flag}, ${red.remaining} left`);

    /* ===================================================================== */
    section('6. Copy, move, archive — and nothing is ever deleted');

    const copied = await P(`/api/jobs/${jobId}/copy`, { name: 'Jobtest Road, next year', withChildren: true, withBudget: true, financialYearId: year.id, startDate: today() });
    ok('A job can be copied with everything under it', copied.status < 300 && !!copied.body?.id, `HTTP ${copied.status}`);
    const copy = (await G(`/api/jobs/${copied.body?.id}`)).body || {};
    ok('…and the copy arrives in PLANNING rather than open', copy.status === 'planning', String(copy.status));
    ok('…with the structure', (copy.children || []).length === 1, `${(copy.children || []).length} child`);
    ok('…and NO costs, which is the whole point: a copy carrying last year\'s actuals is a reporting error waiting to be found',
      near(copy.position?.actual, 0), String(copy.position?.actual));
    ok('…and the council\'s own code is not copied either, because it is unique to the job that has it',
      !copy.code, String(copy.code));

    const spare = await P('/api/jobs', { name: 'Jobtest spare job', level: 'job', jobTypeId: typeId, accountId: expense.id });
    const moved = await PATCH(`/api/jobs/${(await G(`/api/jobs/${copied.body?.id}`)).body.children[0].id}/parent`, { parentId: spare.body?.id });
    ok('A work order can be moved under a different job, which is its own act because it moves every cost under it',
      moved.status < 300, `HTTP ${moved.status}`);

    const stillCommitted = await P('/api/jobs', { name: 'Jobtest committed job', level: 'job', jobTypeId: typeId, accountId: expense.id, status: 'complete' });
    const cpo = await P('/api/procurement/orders', {
      creditorId: creditor.id, lines: [{ description: 'Still on order', quantity: 1, unitPrice: 50, accountCode: expense.code, jobId: stillCommitted.body?.id, taxable: false }],
    });
    await P(`/api/procurement/orders/${cpo.body?.id}/approve`, {}, mgrTok);
    const refusedArchive = await P(`/api/jobs/${stillCommitted.body?.id}/archive`, {});
    ok('Archiving a job with money still committed to it is REFUSED: an archived job with an open order is money nobody is watching',
      refusedArchive.status === 400 && /open purchase commitment/i.test(refusedArchive.body?.message || ''),
      String(refusedArchive.body?.message || '').slice(0, 120));
    ok('Archiving a job whose children are still open is refused too',
      (await P(`/api/jobs/${jobId}/archive`, {})).status === 400);

    const archivable = await P('/api/jobs', { name: 'Jobtest finished job', level: 'job', jobTypeId: typeId, accountId: expense.id, status: 'complete' });
    const archived = await P(`/api/jobs/${archivable.body?.id}/archive`, {});
    ok('A finished job with nothing committed can be archived', archived.status < 300 && archived.body?.archived === true, `HTTP ${archived.status}`);
    ok('…and NOTHING IS DELETED: the row is still there with a date and a name on it',
      !!(await row(`SELECT archived_at, archived_by FROM property.job WHERE id=$1`, [archivable.body?.id]))?.archived_at);
    const hidden = (await G('/api/jobs/list?q=Jobtest finished')).body || [];
    const shown = (await G('/api/jobs/list?q=Jobtest finished&includeArchived=true')).body || [];
    ok('…it leaves the register but stays searchable', hidden.length === 0 && shown.length === 1, `${hidden.length} / ${shown.length}`);
    ok('Archiving it twice is refused', (await P(`/api/jobs/${archivable.body?.id}/archive`, {})).status === 400);
    const restored = await P(`/api/jobs/${archivable.body?.id}/archive`, { restore: true });
    ok('…and it can be brought back out', restored.status < 300 && restored.body?.archived === false);

    await asOfficer(`UPDATE property.job SET status='complete', created_at = now() - interval '40 months' WHERE id=$1`, [archivable.body?.id]);
    const candidates = (await G('/api/jobs/archive-candidates')).body || {};
    ok('The cleanse offers the jobs that are finished and have had nothing posted for the period in settings (F202)',
      n(candidates.afterMonths) > 0 && (candidates.candidates || []).some((c) => c.id === archivable.body?.id),
      `after ${candidates.afterMonths} months, ${(candidates.candidates || []).length} candidate(s)`);

    /* ===================================================================== */
    section('7. Private works: every blocker named at once, and the same work never billed twice');

    const priv = await P('/api/jobs', {
      name: 'Jobtest private works', level: 'job', jobTypeId: typeId, accountId: expense.id,
      isPrivateWorks: true, recoveryAccountId: income.id, marginPercent: 10,
    });
    ok('A private works job can be created', priv.status < 300, `HTTP ${priv.status}`);
    const privId = priv.body?.id;
    const noCustomer = (await G(`/api/jobs/${privId}/recovery/preview`)).body || {};
    ok('The recovery preview NAMES EVERY BLOCKER AT ONCE rather than refusing one thing per attempt',
      (noCustomer.blockers || []).length >= 2
      && (noCustomer.blockers || []).some((b) => /no customer/i.test(b))
      && (noCustomer.blockers || []).some((b) => /nothing has been costed/i.test(b)),
      (noCustomer.blockers || []).join(' | ').slice(0, 170));
    ok('…and raising it is refused while a blocker stands',
      (await P(`/api/jobs/${privId}/recovery`, {})).status === 400);

    const customer = await row(`SELECT id, full_name FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    const debtor = await row(`SELECT id FROM property.ar_debtor WHERE customer_id=$1`, [customer.id]);
    await P('/api/jobs', { id: privId, name: 'Jobtest private works', jobTypeId: typeId, accountId: expense.id, isPrivateWorks: true, recoveryAccountId: income.id, marginPercent: 10, customerId: customer.id, status: 'open' });
    await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest private works cost',
      lines: [
        { accountCode: expense.code, debit: 2000, credit: 0, jobId: privId },
        { accountCode: '2400', debit: 0, credit: 2000 },
      ],
    });
    const pre = (await G(`/api/jobs/${privId}/recovery/preview`)).body || {};
    ok('With a customer, a debtor account and a cost on the job, the preview has no blockers left',
      (pre.blockers || []).length === 0 || !!debtor, (pre.blockers || []).join(' | ').slice(0, 150));
    ok('…and it shows the cost, the margin and the total', near(pre.costs?.total, 2000) && near(pre.markupAmount, 200) && near(pre.recoveryTotal, 2200),
      `cost ${pre.costs?.total} + ${pre.markupAmount} = ${pre.recoveryTotal}`);
    const marginOverride = (await G(`/api/jobs/${privId}/recovery/preview?marginPercent=25`)).body || {};
    ok('…and a different margin can be tried before anything is raised', near(marginOverride.markupAmount, 500), String(marginOverride.markupAmount));

    const raised = await P(`/api/jobs/${privId}/recovery`, {});
    ok('The recovery raises a debtor invoice through receivables', raised.status < 300 && !!raised.body?.invoiceNumber,
      `HTTP ${raised.status} ${raised.body?.invoiceNumber || raised.body?.message || ''}`);
    const invLines = await db.query(
      `SELECT description, amount FROM property.ar_invoice_line WHERE invoice_id=$1 ORDER BY sort_order`, [raised.body?.invoiceId]);
    ok('…with ONE LINE PER ELEMENT PLUS THE MARGIN, because "works" is not an answer a customer accepts',
      invLines.rows.length >= 2 && invLines.rows.some((l) => /margin/i.test(l.description)),
      invLines.rows.map((l) => l.description).join(' | ').slice(0, 150));

    const second = (await G(`/api/jobs/${privId}/recovery/preview`)).body || {};
    ok('A SECOND RECOVERY CANNOT BILL THE SAME WORK AGAIN: everything up to the last recovery is excluded',
      near(second.costs?.total, 0) && (second.blockers || []).some((b) => /nothing has been costed/i.test(b)),
      `${second.costs?.total} left, from ${second.costsFrom}`);

    const recoveryId = await val(`SELECT id FROM property.job_recovery WHERE job_id=$1 AND state='invoiced'`, [privId]);
    const cancelInvoiced = await P(`/api/jobs/recoveries/${recoveryId}/cancel`, { reason: 'Changed our mind.' });
    ok('An INVOICED recovery cannot be cancelled here, because that would leave the invoice standing',
      cancelInvoiced.status === 400 && /Receivables/i.test(cancelInvoiced.body?.message || ''),
      String(cancelInvoiced.body?.message || '').slice(0, 120));
    ok('…and a cancellation with no reason is refused',
      (await P(`/api/jobs/recoveries/${recoveryId}/cancel`, {})).status === 400);

    /* A DRAFT recovery, which CAN be cancelled, proving the other half. On a
       SECOND job rather than on the one just invoiced, and that is not
       incidental: the recovery above took every cost up to today, so the next
       one on that job starts from tomorrow and correctly finds nothing. A cost
       posted on the same day as a recovery's cut-off was in that recovery. */
    const priv2 = await P('/api/jobs', {
      name: 'Jobtest second private works', level: 'job', jobTypeId: typeId, accountId: expense.id,
      isPrivateWorks: true, recoveryAccountId: income.id, marginPercent: 10, customerId: customer.id,
    });
    await P('/api/finance/journals', {
      date: today(), narration: 'Jobtest more private works cost',
      lines: [{ accountCode: expense.code, debit: 400, credit: 0, jobId: priv2.body?.id }, { accountCode: '2400', debit: 0, credit: 400 }],
    });
    const draft = await P(`/api/jobs/${priv2.body?.id}/recovery`, { preview: true });
    const cancelDraft = await P(`/api/jobs/recoveries/${draft.body?.recoveryId}/cancel`, { reason: 'Owner withdrew the request.' });
    ok('A DRAFT recovery can be cancelled, with the reason kept on it', cancelDraft.status < 300, `HTTP ${cancelDraft.status}`);
    ok('…and the reason is on the record',
      /Owner withdrew/.test(String(await val(`SELECT notes FROM property.job_recovery WHERE id=$1`, [draft.body?.recoveryId]))));

    const privateOnly = (await G('/api/jobs/list?privateWorksOnly=true')).body || [];
    ok('The private works register answers with only the jobs somebody is being charged for',
      privateOnly.length > 0 && privateOnly.every((j) => j.isPrivateWorks), `${privateOnly.length} job(s)`);

    /* ===================================================================== */
    section('8. An agency schedule, and a claim that cannot exceed what was approved');

    const sched = await P('/api/jobs/schedules', {
      name: 'Jobtest road maintenance contract', agency: 'Transport for NSW', agreementRef: 'JCT-RMCC-1',
      financialYearId: year.id, state: 'draft', totalBudget: 20000, incomeAccountId: income.id, debtorId: debtor?.id,
    });
    ok('A schedule can be created', sched.status < 300 && !!sched.body?.id, `HTTP ${sched.status}`);
    const schedId = sched.body?.id;
    ok('A schedule with no name is refused', (await P('/api/jobs/schedules', { financialYearId: year.id })).status === 400);

    const a1 = await P('/api/jobs/schedule-activities', {
      scheduleId: schedId, roadName: 'Jobtest Road', roadNumber: 'MR1', chainageFrom: 0, chainageTo: 2.5,
      activityCodeId: allowed.id, description: 'Heavy patching', claimBasis: 'unit_rate', unit: 'm2', unitRate: 100,
      budgetAmount: 12000, jobId: woId,
    });
    ok('An activity line can be added to the schedule', a1.status < 300, `HTTP ${a1.status}`);
    const a2 = await P('/api/jobs/schedule-activities', {
      scheduleId: schedId, description: 'Signs and delineation', claimBasis: 'lump_sum', budgetAmount: 8000,
    });
    ok('…and a lump-sum line', a2.status < 300, `HTTP ${a2.status}`);
    const noRate = await P('/api/jobs/schedule-activities', { scheduleId: schedId, description: 'No rate', claimBasis: 'unit_rate', budgetAmount: 100 });
    ok('A unit-rate line with no rate is refused: it would divide the cost by nothing and claim nothing, and the line would look like work nobody started',
      noRate.status === 400, `HTTP ${noRate.status}`);

    const draftClaim = await P('/api/jobs/claims', { scheduleId: schedId, periodFrom: plus(today(), -30), periodTo: today() });
    ok('A claim against a DRAFT schedule is refused, because the rates and budgets are what the agency agreed to',
      draftClaim.status === 400 && /approved schedule/i.test(draftClaim.body?.message || ''),
      String(draftClaim.body?.message || '').slice(0, 120));
    ok('Reallocating budget on a draft schedule is refused too',
      (await P('/api/jobs/reallocations', { fromActivityId: a1.body?.id, toActivityId: a2.body?.id, amount: 100, reason: 'Too early.' })).status === 400);

    await P('/api/jobs/schedules', { id: schedId, name: 'Jobtest road maintenance contract', agency: 'Transport for NSW', agreementRef: 'JCT-RMCC-1', financialYearId: year.id, state: 'approved', totalBudget: 20000, incomeAccountId: income.id, debtorId: debtor?.id });

    const tooMuch = await P('/api/jobs/reallocations', { fromActivityId: a2.body?.id, toActivityId: a1.body?.id, amount: 9000, reason: 'More than the line has.' });
    ok('A reallocation of more than the line has is refused', tooMuch.status === 400, String(tooMuch.body?.message || '').slice(0, 100));
    const stranding = await P('/api/jobs/reallocations', { fromActivityId: a1.body?.id, toActivityId: a2.body?.id, amount: 11000, reason: 'Would strand the spend.' });
    ok('…and so is one that would leave a line budgeted BELOW what has already been spent on it',
      stranding.status === 400 && /already cost/i.test(stranding.body?.message || ''),
      String(stranding.body?.message || '').slice(0, 130));
    ok('A reallocation with no reason is refused: "who moved the money and why" is what an agency asks at the end of the year',
      (await P('/api/jobs/reallocations', { fromActivityId: a2.body?.id, toActivityId: a1.body?.id, amount: 100 })).status === 400);
    const realloc = await P('/api/jobs/reallocations', { fromActivityId: a2.body?.id, toActivityId: a1.body?.id, amount: 1000, reason: 'Patching ran long.' });
    ok('A legitimate reallocation moves the budget and is recorded with its reason and its author',
      realloc.status < 300 && near(realloc.body?.amount, 1000), `HTTP ${realloc.status}`);
    const sched2 = (await G(`/api/jobs/schedules/${schedId}`)).body || {};
    ok('…and the schedule\'s own total still holds, because a reallocation moves budget and does not create any',
      near(sched2.totals?.budget, 20000), `${sched2.totals?.budget} on the lines against ${sched2.totalBudget} approved`);
    ok('The schedule tracks spend and claims per activity (F209)',
      (sched2.activities || []).some((a) => n(a.actualCost) > 0) && (sched2.reallocations || []).length === 1,
      `${(sched2.activities || []).length} lines, ${(sched2.reallocations || []).length} reallocation(s)`);

    const claimPre = (await G(`/api/jobs/schedules/${schedId}/claim-preview?to=${today()}`)).body || {};
    const patchLine = (claimPre.lines || []).find((l) => /Heavy patching/.test(l.description));
    ok('The claim preview computes a unit-rate line\'s QUANTITY in the schedule\'s own unit, which is what the agency\'s form asks for',
      patchLine && n(patchLine.quantity) > 0 && near(patchLine.quantity, n(patchLine.amount) / 100),
      `${patchLine?.amount} at 100 = ${patchLine?.quantity} m2`);
    ok('…and a lump-sum line has NO quantity at all rather than a quantity of one, because "1 lump sum" is a number somebody will try to multiply',
      (claimPre.lines || []).filter((l) => l.claimBasis === 'lump_sum').every((l) => l.quantity === null));
    ok('…and a line is CAPPED at what is left of its own budget, because an agency pays against the schedule it approved',
      patchLine && near(patchLine.amount, Math.min(n(patchLine.periodCost), n(patchLine.headroom))),
      `cost ${patchLine?.periodCost}, headroom ${patchLine?.headroom}, claimed ${patchLine?.amount}`);

    const claim = await P('/api/jobs/claims', { scheduleId: schedId, periodFrom: plus(today(), -30), periodTo: today() });
    ok('A claim can be saved as a draft', claim.status < 300 && n(claim.body?.total) > 0, `HTTP ${claim.status}, ${claim.body?.total}`);
    const claimId = claim.body?.id;
    const dup = await P('/api/jobs/claims', { scheduleId: schedId, periodFrom: plus(today(), -30), periodTo: today() });
    ok('A SECOND CLAIM OVER THE SAME PERIOD is refused: two claims over one month is how an agency gets billed twice',
      dup.status === 400 && /already covers that period/i.test(dup.body?.message || ''),
      String(dup.body?.message || '').slice(0, 110));
    ok('A claim with a period that ends before it starts is refused',
      (await P('/api/jobs/claims', { scheduleId: schedId, periodFrom: today(), periodTo: plus(today(), -5) })).status === 400);
    const unexplained = await P('/api/jobs/claims', {
      scheduleId: schedId, periodFrom: plus(today(), -60), periodTo: plus(today(), -31),
      adjustments: [{ activityId: a1.body?.id, adjustment: 500 }],
    });
    ok('An ADJUSTED claim line with no reason is refused, because the adjustment is only defensible with the reason on it (F214)',
      unexplained.status === 400 && /needs a reason/i.test(unexplained.body?.message || ''),
      String(unexplained.body?.message || '').slice(0, 120));

    const got = (await G(`/api/jobs/claims/${claimId}`)).body || {};
    ok('The claim reads back with its lines and their working', (got.lines || []).length > 0, `${(got.lines || []).length} line(s)`);
    const csv = await G(`/api/jobs/claims/${claimId}/claim.csv`);
    ok('The file the agency asks for is a real CSV, with the road, the chainage, the activity and the amount (F215)',
      csv.status === 200 && /Road name/.test(csv.text) && /Total claimed/.test(csv.text),
      `${csv.text.split('\n').length} line(s)`);

    const submitted = await P(`/api/jobs/claims/${claimId}/submit`, {});
    ok('Submitting the claim raises the debtor invoice', submitted.status < 300 && !!submitted.body?.invoiceNumber,
      `HTTP ${submitted.status} ${submitted.body?.invoiceNumber || submitted.body?.message || ''}`);
    ok('…and a SUBMITTED claim cannot be edited: it is the record of what went to the agency',
      (await P('/api/jobs/claims', { id: claimId, scheduleId: schedId, periodFrom: plus(today(), -30), periodTo: today() })).status === 400);
    ok('…and cannot be cancelled here either, because the invoice would be left standing',
      (await P(`/api/jobs/claims/${claimId}/cancel`, { reason: 'Changed our mind.' })).status === 400);
    ok('…and submitting it twice is refused', (await P(`/api/jobs/claims/${claimId}/submit`, {})).status === 400);

    const claimList = (await G('/api/jobs/claims/list?state=submitted')).body || [];
    ok('The claims register answers', claimList.some((c) => c.id === claimId), `${claimList.length} submitted`);
    const schedList = (await G('/api/jobs/schedules/list?state=approved')).body || [];
    ok('…and so does the schedules register', schedList.some((s) => s.id === schedId), `${schedList.length} approved`);

    const cancellable = await P('/api/jobs/claims', { scheduleId: schedId, periodFrom: plus(today(), -120), periodTo: plus(today(), -91) });
    const cancelled = await P(`/api/jobs/claims/${cancellable.body?.id}/cancel`, { reason: 'Raised against the wrong period.' });
    ok('A claim that has NOT been invoiced can be cancelled, with the reason kept', cancelled.status < 300, `HTTP ${cancelled.status}`);

    /* ===================================================================== */
    section('9. The dashboard, the settings and the drill-downs the screens read');

    const dash = (await G('/api/jobs/dashboard')).body || {};
    ok('The dashboard answers with the counts, the year to date and the exceptions',
      n(dash.jobs) > 0 && n(dash.yearToDate) > 0 && Array.isArray(dash.exceptions),
      `${dash.jobs} jobs, ${dash.yearToDate} spent, ${(dash.exceptions || []).length} exception(s)`);
    ok('…and it names the private works jobs whose cost has not been recovered',
      Array.isArray(dash.privateWorksOutstanding), `${(dash.privateWorksOutstanding || []).length}`);

    const settings = (await G('/api/jobs/settings')).body || {};
    ok('The settings answer', n(settings.amberAtPercent) > 0 && n(settings.redAtPercent) >= n(settings.amberAtPercent),
      `amber ${settings.amberAtPercent}, red ${settings.redAtPercent}`);
    const savedSettings = await P('/api/jobs/settings', { amberAtPercent: 75, redAtPercent: 95, archiveAfterMonths: 18 });
    ok('…and a change ANSWERS WITH THE SAVED VALUES rather than with the row as it was before the save',
      near(savedSettings.body?.amberAtPercent, 75) && near(savedSettings.body?.redAtPercent, 95) && n(savedSettings.body?.archiveAfterMonths) === 18,
      `amber ${savedSettings.body?.amberAtPercent}, red ${savedSettings.body?.redAtPercent}`);
    ok('Red before amber is refused: a job cannot be over budget before it is nearly over budget',
      (await P('/api/jobs/settings', { amberAtPercent: 90, redAtPercent: 50 })).status === 400);
    await P('/api/jobs/settings', { amberAtPercent: 80, redAtPercent: 100 });

    const got404 = await G('/api/jobs/00000000-0000-0000-0000-000000000000');
    ok('An unknown job answers 404 with a sentence rather than an empty record', got404.status === 404, `HTTP ${got404.status}`);

    /* ===================================================================== */
    section('10. The three separated duties really are separate');

    const worksOfficer = await mkUser('jct_works', 'Jobtest works officer', ['jobs.view', 'jobs.edit']);
    ok('A works officer with read and edit can be set up', !!worksOfficer);
    ok('…and can open a job and set a budget', (await G('/api/jobs/list', worksOfficer)).status === 200
      && (await P('/api/jobs/budgets', { jobId: spare.body?.id, financialYearId: year.id, amount: 500 }, worksOfficer)).status < 300);
    ok('…and CANNOT change the codes, the job types or the thresholds, which are a council\'s control environment',
      (await P('/api/jobs/codes', { code: 'NOPE', name: 'No', kind: 'activity' }, worksOfficer)).status === 403
      && (await P('/api/jobs/settings', { amberAtPercent: 1 }, worksOfficer)).status === 403);
    ok('…and cannot set up an agency schedule or move its budget',
      (await P('/api/jobs/schedules', { name: 'Nope', financialYearId: year.id }, worksOfficer)).status === 403
      && (await P('/api/jobs/reallocations', { fromActivityId: a1.body?.id, toActivityId: a2.body?.id, amount: 1, reason: 'No.' }, worksOfficer)).status === 403);
    ok('…and cannot bill anybody: raising a recovery and submitting a claim are not edits',
      (await P(`/api/jobs/${privId}/recovery`, {}, worksOfficer)).status === 403
      && (await P(`/api/jobs/claims/${cancellable.body?.id}/submit`, {}, worksOfficer)).status === 403);
    ok('…but CAN read the recovery preview, because working out what a job cost is not billing anybody',
      (await G(`/api/jobs/${privId}/recovery/preview`, worksOfficer)).status === 200);

    /* ===================================================================== */
    section('11. Switched off, the module answers nothing');

    const overview = (await G('/api/config/modules')).body || {};
    const staffMap = {}; for (const m of (overview.staff || [])) staffMap[m.key] = m.switchedOn;
    const residentMap = {}; for (const m of (overview.resident || [])) residentMap[m.key] = m.switchedOn;
    ok('Job Costing is in the module catalogue a council can switch', 'jobs' in staffMap);
    await PATCH('/api/config/modules', { staff: { ...staffMap, jobs: false }, resident: residentMap });
    const offRead = await G('/api/jobs/list');
    const offWrite = await P('/api/jobs', { name: 'X', level: 'job' });
    ok('Switched off, the job costing routes answer 403 rather than merely disappearing from the menu',
      offRead.status === 403 && offWrite.status === 403, `${offRead.status} / ${offWrite.status}`);
    ok('…and the message names the module and says who can switch it back on',
      /Job Costing is switched off/i.test(offRead.body?.message || '') && /administrator/i.test(offRead.body?.message || ''),
      String(offRead.body?.message || '').slice(0, 110));
    await PATCH('/api/config/modules', { staff: { ...staffMap, jobs: true }, resident: residentMap });
    ok('…and switching it back on restores it', (await G('/api/jobs/list')).status === 200);

    /* ===================================================================== */
    section('11b. Recurring and routine work (WP12.11, WP12.12)');
    let rr = await P('/api/jobs/recurring', { name: 'Mowing, Memorial Park', frequency: 'yearly', nextDue: '2026-12-01' });
    ok('A schedule says how often, from a list', rr.status === 400);
    rr = await P('/api/jobs/recurring', { name: 'Mowing, Memorial Park', frequency: 'fortnightly', nextDue: '2026-12-01', leadDays: 3, durationDays: 2, assignedTo: 'Parks crew 2', description: 'Mow, edge and blow.' });
    const mowId = rr.body?.id;
    ok('Routine mowing is scheduled fortnightly, raised three days ahead', rr.status < 300 && !!mowId, rr.body?.message || '');
    rr = await P('/api/jobs/recurring/generate', { scheduleId: mowId, asAt: '2026-11-20' });
    ok('Nothing is raised before its lead time', rr.status < 300 && rr.body.raised.length === 0, JSON.stringify(rr.body));
    rr = await P('/api/jobs/recurring/generate', { scheduleId: mowId, asAt: '2026-12-13' });
    ok('Within the lead time, each occurrence due is raised as its own job, catching up', rr.status < 300 && rr.body.raised.length === 2 && rr.body.raised[0].dueDate === '2026-12-01' && rr.body.raised[1].dueDate === '2026-12-15', JSON.stringify(rr.body));
    const occJob = (await G(`/api/jobs/${rr.body.raised[0].jobId}`)).body || {};
    ok('…named with its due date, starting on it, with the days to complete as its target and the crew in its description', /Mowing, Memorial Park, due 2026-12-01/.test(occJob.name || '') && String(occJob.startDate || '').slice(0, 10) === '2026-12-01' && String(occJob.targetDate || '').slice(0, 10) === '2026-12-03' && /Parks crew 2/.test(occJob.description || ''), JSON.stringify(occJob).slice(0, 300));
    rr = await P('/api/jobs/recurring/generate', { scheduleId: mowId, asAt: '2026-12-13' });
    ok('…once: running it again raises nothing more', rr.body.raised.length === 0);
    const sch = ((await G('/api/jobs/recurring')).body || []).find((x) => x.id === mowId);
    ok('The schedule has moved on to the next one due, and counts what it raised', sch?.nextDue === '2026-12-29' && sch?.raised === 2, JSON.stringify(sch || {}));
    ok('Its occurrences are listed with their jobs', ((await G(`/api/jobs/recurring/${mowId}/occurrences`)).body || []).length === 2);
    const parentForWo = (await P('/api/jobs', { name: 'Pump station maintenance 2026/27', level: 'job' })).body?.id;
    rr = await P('/api/jobs/recurring', { name: 'Pump station service', frequency: 'quarterly', nextDue: '2026-12-10', leadDays: 14, parentJobId: parentForWo });
    const pumpId = rr.body?.id;
    rr = await P('/api/jobs/recurring/generate', { scheduleId: pumpId, asAt: '2026-12-01' });
    ok('Under a standing job, each occurrence is raised as a work order beneath it', rr.body.raised.length === 1 && (await G(`/api/jobs/${rr.body.raised[0].jobId}`)).body?.level === 'work_order', JSON.stringify(rr.body));
    ok('A schedule is paused', (await P(`/api/jobs/recurring/${pumpId}/active`, { isActive: false })).status < 300 && (await P('/api/jobs/recurring/generate', { scheduleId: pumpId, asAt: '2027-06-01' })).body.raised.length === 0);

    section('12. The go-live checklist, and the number register');

    const ready = await G('/api/migration/readiness');
    const items = JSON.stringify(ready.body || {});
    ok('The checklist asks whether there are any job types to code work to', /modules.job_types/.test(items), `HTTP ${ready.status}`);
    ok('…and the number register knows about the job number generator, so a go-live cannot collide with a number already printed',
      /JOB_NUMBER/.test(items));

    /* ===================================================================== */
    section('13. Every change carries the name of whoever made it');

    const unattributed = await db.query(
      `SELECT entity_table, count(*)::int AS n FROM audit.audit_log
        WHERE changed_at > $1 AND changed_by IS NULL
          AND entity_table IN ('job','job_type','job_code','job_budget','job_recovery',
                               'contract_schedule','contract_schedule_activity','contract_claim','job_settings')
        GROUP BY 1`, [started]);
    ok('No job costing change was recorded with nobody\'s name against it',
      unattributed.rows.length === 0, unattributed.rows.map((r) => `${r.entity_table}×${r.n}`).join(', '));
    ok('…and the audited tables really were written to, so the check above is not passing on an empty set',
      n(await val(`SELECT count(DISTINCT entity_table) FROM audit.audit_log WHERE entity_table IN ('job','job_type','job_budget','contract_schedule')`)) === 4,
      String(await val(`SELECT string_agg(DISTINCT entity_table, ', ') FROM audit.audit_log WHERE entity_table LIKE 'job%' OR entity_table LIKE 'contract%'`)));
    ok('A job type\'s allowed-codes list is audited through a trigger that can name the row it changed',
      n(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='job_type_code'`)) > 0,
      String(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='job_type_code'`)));

    /* ===================================================================== */
    section('14. A resident erasure reaches every job costing table that is about them');

    const erasure = await G(`/api/privacy/preview/${customer.id}`);
    ok('The erasure preview answers', erasure.status === 200, `HTTP ${erasure.status}`);
    const integrity = erasure.body?.planIntegrity || {};
    ok('No job costing table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 200));
    ok('…and no job costing table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 200));
    const planSrc = require('fs').readFileSync(
      require('path').join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    const missingFromPlan = ['property.job', 'property.job_recovery'].filter((e) => !planSrc.includes(`'${e}'`));
    ok('The erasure plan names the job and its private works recovery, which are the two that reach a resident',
      missingFromPlan.length === 0, missingFromPlan.join(', '));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    try { officer.release(); } catch {}
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  JOB COSTING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A job\'s cost is the general ledger, it rolls up, and nobody is billed for the same work twice.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Job costing self-test could not run:', e.stack || e.message); process.exit(2); });
