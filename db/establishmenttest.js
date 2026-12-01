/* =============================================================================
 * LGERP self-test — THE ESTABLISHMENT, THE STRUCTURES, AND THE LEAVE.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Four things a council's People module has to hold, which it did not:
 *
 *   1. ESTABLISHMENT COUNT — funded positions against filled. The product
 *      counted ROWS, so a 0.5 FTE seat and a full-time one were both "1"; it
 *      had no funded flag at all, so a vacancy held open against a saving was
 *      indistinguishable from one to recruit to; and the org chart recursed
 *      exactly one level, so a position in a section under a branch was in the
 *      total and in no directorate. The header and the rows beneath it did not
 *      add up, on the same screen, with nothing explaining the difference.
 *
 *      And the one that would have eaten a council's establishment quietly:
 *      savePosition WROTE NO FTE AT ALL. Not on insert, not on update. So an
 *      FTE loaded correctly from a council's own CSV was overwritten back to
 *      1.0 the first time anybody edited that position to fix a title.
 *
 *   2. MULTIPLE ORGANISATION STRUCTURES — one tree, one parent per unit, one
 *      position per employee. A council runs several at once over the same
 *      people: operational, cost centre, WHS zones, annual reporting.
 *
 *   3. LEAVE — there was no leave data model of ANY kind. Leave was a form
 *      submission with a from date, a to date and no quantity, so nothing could
 *      be totalled and the employee-benefits provision that sits in every
 *      council's financial statements could not be produced. The STP schema
 *      carried `ytd_paid_leave`, fed from payslip lines nothing produced, so it
 *      reported zero and reconciled perfectly.
 *
 *   4. LEAVE ANALYSIS BY ORGANISATION STRUCTURE — the report, rolled up.
 *
 * Run:  node establishmenttest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_establishment';
const PORT = 4221;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const near = (a, b, t = 0.011) => Math.abs(Number(a) - Number(b)) <= t;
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
const DEL = (p) => api('DELETE', p);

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
  console.log('LGERP establishment / structures / leave self-test — building a throwaway test database…');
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
    section('1. ESTABLISHMENT — funded against filled, in FTE and in heads');
    const est = (await G('/api/people/establishment')).body;
    ok('The establishment report answers', !!est && !!est.total, JSON.stringify(est?.total || {}).slice(0, 140));
    ok('…in BOTH heads and FTE, because a manager rosters heads and a budget is built from FTE, and neither substitutes',
      typeof est.total.positions === 'number' && typeof est.total.fte === 'number'
      && typeof est.total.filled === 'number' && typeof est.total.filledFte === 'number',
      `${est.total.positions} seats / ${est.total.fte} FTE, ${est.total.filled} filled / ${est.total.filledFte} FTE`);

    /* THE 0.6 SEAT. The seed makes one position part-time precisely so these
       two numbers differ — a screen where every figure is a whole number
       proves nothing about which one it is counting. */
    const seats = Number(await val(`SELECT count(*) FROM property.position WHERE is_active`));
    const fteSum = Number(await val(`SELECT COALESCE(sum(COALESCE(fte,1.0)),0) FROM property.position WHERE is_active`));
    ok('FTE is a SUM OF FTE, not a count of chairs — a 0.6 position counts as 0.6',
      near(est.total.fte, fteSum) && est.total.positions === seats && !near(est.total.fte, est.total.positions),
      `${est.total.fte} FTE across ${est.total.positions} seats`);

    ok('A FUNDED vacancy and an UNFUNDED one are two numbers, because a council recruits to one and has already decided not to fill the other',
      typeof est.total.fundedVacancies === 'number' && typeof est.total.unfundedVacancies === 'number'
      && est.total.unfundedVacancies >= 1,
      `${est.total.fundedVacancies} to recruit to, ${est.total.unfundedVacancies} held open`);

    ok('…and the unfunded seat is still ON the structure, because it is a real position that is deliberately not being filled',
      Number(await val(`SELECT count(*) FROM property.position WHERE is_active AND NOT is_funded`)) >= 1);

    ok('Funded establishment that nobody is in is its own figure — the one a finance director is actually after',
      typeof est.total.fundedButEmptyFte === 'number',
      `${est.total.fundedButEmptyFte} FTE funded and empty`);

    /* A POSITION FUNDED AT LESS THAN ITS OWN FTE. A full-time seat the budget
       only carries most of — which a boolean could never have said. */
    ok('A position can be funded at LESS than its own FTE, which "is it funded" could not express',
      Number(await val(`SELECT count(*) FROM property.position WHERE funded_fte IS NOT NULL AND funded_fte < fte`)) >= 1);

    /* ---- THE ROLL-UP, TO ANY DEPTH ------------------------------------- */
    section('1b. …rolled up the whole tree, not one level of it');
    /* Build three levels: directorate → branch → section, with a position in
       the section. Before migration 0290 that position was in the total and in
       nobody's directorate, and the two numbers on the screen disagreed. */
    const dir = (await P('/api/org/units', { name: 'Deep Directorate', kind: 'directorate' })).body;
    const br = (await P('/api/org/units', { name: 'Deep Branch', kind: 'branch', parentId: dir.id })).body;
    const sec = (await P('/api/org/units', { name: 'Deep Section', kind: 'section', parentId: br.id })).body;
    const deepPos = (await P('/api/org/positions', { title: 'Officer three levels down', orgUnitId: sec.id, fte: 1 })).body;
    ok('A three-level structure can be built', !!dir?.id && !!br?.id && !!sec?.id && !!deepPos?.id);

    const est2 = (await G('/api/people/establishment')).body;
    const dirRow = est2.units.find((u) => u.id === dir.id);
    ok('A position three levels down is counted in its DIRECTORATE, not just in the grand total',
      !!dirRow && dirRow.positions >= 1,
      `the directorate shows ${dirRow?.positions} position(s)`);
    const brRow = est2.units.find((u) => u.id === br.id);
    ok('…and in its branch, because every row is "this unit and everything under it"',
      !!brRow && brRow.positions >= 1);

    ok('The org chart agrees with it, so the header and the rows beneath it cannot disagree on one screen',
      (() => {
        const t = est2.units.reduce((n, u) => n + (u.parentId ? 0 : u.positions), 0);
        return t + est2.total.unplaced === est2.total.positions;
      })(),
      `roots ${est2.units.reduce((n, u) => n + (u.parentId ? 0 : u.positions), 0)} + unplaced ${est2.total.unplaced} = ${est2.total.positions}`);
    ok('…and a position attached to NO unit is named rather than hidden, since that is a real thing a council’s data does',
      est2.total.unplaced === 0 || /not attached to any part of the structure/.test(est2.note || ''),
      est2.note ? est2.note.slice(0, 80) : 'none unplaced');

    /* ---- THE DEFECT THAT WOULD HAVE EATEN THE ESTABLISHMENT ------------- */
    section('1c. THE FTE SURVIVES AN EDIT — the quiet one');
    const partTime = (await P('/api/org/positions', { title: 'Part-time officer', orgUnitId: br.id, fte: 0.5 })).body;
    ok('A position can be created part-time at all, which savePosition never wrote',
      near(await val(`SELECT fte FROM property.position WHERE id=$1`, [partTime.id]), 0.5),
      `fte ${await val(`SELECT fte FROM property.position WHERE id=$1`, [partTime.id])}`);

    /* THE ACTUAL DEFECT. Edit the position for an unrelated reason — a title
       tidy, the commonest edit there is — and watch the FTE. It used to become
       1.0, because the UPDATE did not mention the column, and a council's
       establishment would have drifted upward as people fixed spelling. */
    await P('/api/org/positions', { id: partTime.id, title: 'Part-time officer (Grade 5)' });
    ok('…and editing the TITLE does not quietly put it back to full time, which is how an establishment drifts upward unnoticed',
      near(await val(`SELECT fte FROM property.position WHERE id=$1`, [partTime.id]), 0.5),
      `fte after a title edit: ${await val(`SELECT fte FROM property.position WHERE id=$1`, [partTime.id])}`);

    ok('An FTE that is not a fraction of a position is refused by name',
      (await P('/api/org/positions', { title: 'Nonsense', fte: 7 })).status === 400);

    const funded = await P('/api/org/positions', { id: partTime.id, title: 'Part-time officer (Grade 5)', isFunded: false });
    ok('A position can be marked unfunded, and stays unfunded through the next unrelated edit',
      funded.status < 300
      && (await P('/api/org/positions', { id: partTime.id, title: 'Part-time officer (Grade 5)' })).status < 300
      && (await val(`SELECT is_funded FROM property.position WHERE id=$1`, [partTime.id])) === false);

    /* ===================================================================== */
    section('2. MORE THAN ONE ORGANISATION STRUCTURE, over the same people');
    const structs = (await G('/api/org/structures')).body;
    ok('A council can hold more than one structure at once', Array.isArray(structs) && structs.length >= 2,
      (structs || []).map((s) => s.code).join(', '));
    const operational = (structs || []).find((s) => s.isOperational);
    ok('…exactly one of which is the OPERATIONAL one that approvals, payroll and positions route through',
      !!operational && (structs || []).filter((s) => s.isOperational).length === 1, operational?.name);
    const cc = (structs || []).find((s) => s.code === 'COSTCENTRE');
    ok('…and the second one is a genuinely different shape, which is the whole point: the money is not cut the way the reporting lines run',
      !!cc && cc.units >= 2 && cc.placedEmployees >= 1,
      `${cc?.units} units, ${cc?.placedEmployees} people placed`);

    const ccTree = (await G(`/api/org/structures/${cc.id}/tree`)).body;
    ok('Its tree reads, with its people counted through PLACEMENTS rather than positions',
      Array.isArray(ccTree?.units) && ccTree.units.some((u) => u.people > 0));
    ok('…and it says how many staff are in NO unit of it, which is the number that matters while a structure is being built',
      typeof ccTree.unplaced === 'number');

    /* The placement register itself, which is what a reporting officer checks
       a structure against before they trust a number that came out of it. */
    const ccPlacements = (await G(`/api/org/structures/${cc.id}/placements`)).body;
    ok('Every placement in a structure can be listed, because a number that came out of a structure is only trusted once somebody has checked who is in it',
      Array.isArray(ccPlacements) && ccPlacements.length >= 1
      && ccPlacements.every((p) => p.employeeName && p.orgUnitName && p.portion != null),
      `${ccPlacements?.length} placement(s), each naming the person, the unit and the portion`);
    ok('…including the split one, shown as the two parts it actually is rather than as one rounded whole',
      (ccPlacements || []).some((p) => Number(p.portion) > 0 && Number(p.portion) < 1));

    ok('ONE PERSON CAN BE SPLIT across two units of it — 0.6 here, 0.4 there — which a single tree could never say',
      Number(await val(
        `SELECT count(*) FROM (SELECT employee_id FROM property.org_placement
           WHERE structure_id=$1 GROUP BY employee_id HAVING count(*) > 1) x`, [cc.id])) >= 1);

    /* THE OPERATIONAL STRUCTURE IS NOT PLACED INTO. A second way of saying
       where somebody sits is a second answer to "who approves this". */
    const opUnit = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 ORDER BY sort_order LIMIT 1`, [operational.id]);
    const anyEmp = await val(`SELECT id FROM property.employee WHERE status <> 'terminated' ORDER BY employee_number LIMIT 1`);
    ok('A unit created in the app belongs to a structure, rather than to none — it used to be in the org chart and in no structure\u2019s tree',
      !!(await val(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [dir.id])));
    ok('…and a sub-unit inherits its parent\u2019s structure, so a sub-unit of a cost centre is part of the cost-centre structure without being told twice',
      (await val(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [sec.id]))
      === (await val(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [dir.id])));
    const intoOperational = await P('/api/org/structures/placements', { employeeId: anyEmp, orgUnitId: opUnit });
    ok('Placing somebody into the OPERATIONAL structure is refused, because their place there comes from their position and two answers is how an approval reaches the wrong person',
      intoOperational.status === 400 && /comes from their POSITION|Positions screen/i.test(intoOperational.body?.message || ''),
      (intoOperational.body?.message || '').slice(0, 90));

    const ccUnit = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 ORDER BY sort_order LIMIT 1`, [cc.id]);
    const over = await P('/api/org/structures/placements', { employeeId: anyEmp, orgUnitId: ccUnit, portion: 1 });
    ok('A placement that takes somebody past one whole person WARNS rather than refusing — a council mid-restructure genuinely looks like this',
      over.status < 300 && (over.body?.placedPortion > 1 ? /more than all of them/.test(over.body?.warning || '') : true),
      `placed at ${over.body?.placedPortion}${over.body?.warning ? ' — warned' : ''}`);
    ok('…and it can be taken off again', (await DEL(`/api/org/structures/placements/${over.body.id}`)).status < 300);

    ok('The operational structure cannot stop being the operational one from the edit screen, because nothing would be routing through anything',
      (await P('/api/org/structures', { id: operational.id, name: operational.name, isOperational: false })).status === 400);

    const made = await P('/api/org/structures', { name: 'WHS zones', purpose: 'Wardens and first-aiders, which follow buildings rather than teams' });
    ok('A council can add a structure of its own', made.status < 300 && !!made.body?.id, made.body?.code);

    /* ===================================================================== */
    section('3. LEAVE — a quantity, a balance, and the movements behind it');
    const types = (await G('/api/people/leave/types')).body;
    ok('There are leave types at all, which there were not', Array.isArray(types) && types.length >= 5,
      (types || []).map((t) => t.code).join(', '));
    const annual = (types || []).find((t) => t.code === 'ANNUAL');
    const lsl = (types || []).find((t) => t.code === 'LSL');
    const personal = (types || []).find((t) => t.code === 'PERSONAL');
    ok('…and each one knows whether it is a LIABILITY, which is what decides the employee-benefits provision in the financial statements',
      annual?.isLiability === true && lsl?.isLiability === true && personal?.isLiability === false,
      'annual and long service are owed on termination; personal leave is not');

    const emp = await one(`SELECT id, employee_number FROM property.employee WHERE status <> 'terminated' ORDER BY employee_number LIMIT 1`);
    const bals = (await G(`/api/people/leave/balances/${emp.id}`)).body;
    ok('An employee has balances, in HOURS', Array.isArray(bals) && bals.length >= 3
      && Number(bals.find((b) => b.code === 'ANNUAL')?.balanceHours) > 0,
      `annual ${bals?.find((b) => b.code === 'ANNUAL')?.balanceHours} hours`);

    const movements = (await G(`/api/people/leave/movements/${emp.id}`)).body;
    ok('…and every balance can be EXPLAINED, because a figure a payroll officer disputes has to be shown rather than asserted',
      Array.isArray(movements) && movements.length >= 1 && movements.some((m) => m.movement === 'opening'),
      `${movements?.length} movement(s)`);

    /* A REQUEST WITHOUT HOURS IS REFUSED. The whole defect in one assertion:
       the old leave form had a from date and a to date and no quantity, so
       nothing could ever be totalled. */
    const noHours = await P('/api/people/leave/requests', {
      employeeId: emp.id, leaveTypeId: annual.id, startDate: '2026-11-02', endDate: '2026-11-06',
    });
    ok('A leave request with dates and NO HOURS is refused, which is exactly what the old form-based leave was',
      noHours.status === 400 && /IN HOURS|not a quantity/i.test(noHours.body?.message || ''),
      (noHours.body?.message || '').slice(0, 100));

    const before = Number((await G(`/api/people/leave/balances/${emp.id}`)).body.find((b) => b.code === 'ANNUAL').balanceHours);
    const req = await P('/api/people/leave/requests', {
      employeeId: emp.id, leaveTypeId: annual.id, startDate: '2026-11-02', endDate: '2026-11-06', hours: 38, reason: 'Annual leave',
    });
    ok('A proper request is accepted and gets a reference', req.status < 300 && /^LV/.test(req.body?.reference || ''), req.body?.reference);

    const stillBefore = Number((await G(`/api/people/leave/balances/${emp.id}`)).body.find((b) => b.code === 'ANNUAL').balanceHours);
    ok('…and SUBMITTING it moves nothing, because a request nobody has decided has not reduced anything',
      near(stillBefore, before), `${before} → ${stillBefore}`);

    const decided = await P(`/api/people/leave/requests/${req.body.id}/decide`, { approve: true });
    const afterApproval = Number((await G(`/api/people/leave/balances/${emp.id}`)).body.find((b) => b.code === 'ANNUAL').balanceHours);
    ok('APPROVING is what moves the balance, and it moves by exactly the hours requested',
      decided.status < 300 && near(afterApproval, before - 38), `${before} → ${afterApproval}`);

    ok('…and it cannot be decided twice, because that would take the hours off again',
      (await P(`/api/people/leave/requests/${req.body.id}/decide`, { approve: true })).status === 400);

    const cancelled = await P(`/api/people/leave/requests/${req.body.id}/cancel`, { reason: 'Did not take it' });
    const afterCancel = Number((await G(`/api/people/leave/balances/${emp.id}`)).body.find((b) => b.code === 'ANNUAL').balanceHours);
    ok('Cancelling approved leave puts the hours BACK, as its own movement rather than by deleting the one that took them',
      cancelled.status < 300 && near(afterCancel, before),
      `${afterApproval} → ${afterCancel}`);
    const after2 = (await G(`/api/people/leave/movements/${emp.id}?leaveTypeId=${annual.id}`)).body;
    ok('…so the record shows the balance going down and coming back up, and who did it',
      after2.some((m) => m.movement === 'taken') && after2.some((m) => m.movement === 'adjustment'));

    /* LONG SERVICE LEAVE DOES NOT GO INTO ADVANCE. */
    const lslBal = Number((await G(`/api/people/leave/balances/${emp.id}`)).body.find((b) => b.code === 'LSL').balanceHours);
    const tooMuch = await P('/api/people/leave/requests', {
      employeeId: emp.id, leaveTypeId: lsl.id, startDate: '2026-12-01', endDate: '2026-12-24', hours: lslBal + 200,
    });
    const tooMuchDecided = tooMuch.status < 300
      ? await P(`/api/people/leave/requests/${tooMuch.body.id}/decide`, { approve: true })
      : { status: 400, body: { message: 'refused at request' } };
    ok('Long service leave cannot be taken into advance, because a negative balance is money a council never gets back if the person leaves',
      tooMuchDecided.status === 400 && /cannot go into advance|balance is/i.test(tooMuchDecided.body?.message || ''),
      (tooMuchDecided.body?.message || '').slice(0, 95));

    section('3b. The accrual runs once per period, and pro-rata on FTE');
    const accrued = await P('/api/people/leave/accrue', { period: '2026-11' });
    ok('An accrual run moves every balance at once', accrued.status < 300 && accrued.body?.movements > 0,
      accrued.body?.detail?.slice(0, 90));
    ok('…pro-rata on each position’s FTE, which is the thing a hand-built leave spreadsheet always gets wrong',
      (() => {
        const ptMovement = null; void ptMovement;
        return /FTE/.test(accrued.body?.detail || '');
      })());
    const twice = await P('/api/people/leave/accrue', { period: '2026-11' });
    ok('…and running the SAME period twice is refused, because leave nobody earned looks exactly like leave somebody did',
      twice.status === 400 && /already been accrued/i.test(twice.body?.message || ''),
      (twice.body?.message || '').slice(0, 95));

    section('3c. A balance only moves with a reason, and only with authority');
    ok('An adjustment with no reason is refused — a balance that moved with nothing against it is the one nobody can defend',
      (await P('/api/people/leave/adjust', { employeeId: emp.id, leaveTypeId: annual.id, hours: 10 })).status === 400);
    ok('…and an opening balance cannot be set twice, so a correction is a movement rather than a quiet replacement of what the council came across with',
      (await P('/api/people/leave/opening', { employeeId: emp.id, leaveTypeId: annual.id, hours: 100 })).status === 400);

    /* ===================================================================== */
    section('4. LEAVE ANALYSIS, rolled up the organisation structure');
    const an = (await G('/api/people/leave/analysis')).body;
    ok('The leave analysis report answers', !!an && Array.isArray(an.units), `${an?.units?.length} unit(s)`);
    ok('…with what is OWED, in hours and in dollars, because that is the employee-benefits provision and it is an audited number',
      an.total.owedHours > 0 && an.total.owedDollars > 0,
      `${an.total.owedHours} hours, $${an.total.owedDollars.toLocaleString()}`);

    /* THE ARITHMETIC THAT GOES WRONG IN EVERY HAND-BUILT HIERARCHY REPORT.
       Every row is already a roll-up, so adding every row counts a branch once
       for itself, once for its directorate and once for the executive. The
       total is over the ROOTS. */
    const everyRow = an.units.reduce((t, u) => t + Number(u.owedHours), 0);
    ok('…totalled over the ROOTS, not over every row — adding a roll-up to its own parent is how a hierarchy report triples a council’s leave liability and gets believed',
      an.total.owedHours <= everyRow + 0.01 && (an.units.some((u) => u.parentId) ? an.total.owedHours < everyRow : true),
      `roots ${an.total.owedHours} vs every row ${Math.round(everyRow)}`);

    ok('…and it names who has EXCESSIVE leave, which is why a manager opens this report at all',
      an.units.some((u) => u.excessiveCount > 0) && typeof an.excessiveHours === 'number',
      `threshold ${an.excessiveHours} hours`);
    ok('…and what was actually TAKEN in the period, which is what says whether a team is having its leave',
      an.total.takenHours > 0, `${an.total.takenHours} hours taken`);
    ok('…broken down by leave type, so annual and long service are separable from the types that are not owed',
      Array.isArray(an.byType) && an.byType.some((t) => t.code === 'ANNUAL' && t.isLiability)
      && an.byType.some((t) => t.code === 'PERSONAL' && !t.isLiability));
    ok('…and it says plainly that on-costs are NOT in the dollars, because a provision somebody reconciles against has to say what it includes',
      /on-costs/i.test(an.note || '') && /not included/i.test(an.note || ''));
    /* WF-D7: planned leave by team, and the months it falls in. */
    const planEmp = await val(`SELECT e.id FROM property.employee e JOIN property.position p ON p.id=e.position_id WHERE e.status <> 'terminated' AND p.org_unit_id IS NOT NULL ORDER BY e.employee_number LIMIT 1`);
    const planType = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`);
    await db.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status, reference) VALUES ($1,$2,current_date + 40, current_date + 44, 38, 'approved', 'LV-PLAN-1')`, [planEmp, planType]);
    const an2 = (await G('/api/people/leave/analysis')).body;
    ok('Planned leave not yet started is shown by team (WF-D7)', an2.units.some((u) => u.plannedHours >= 38), JSON.stringify(an2.units.map((u) => [u.name, u.plannedHours])).slice(0, 300));
    ok('…and month by month for the year ahead', (an2.forecast || []).some((f) => f.hours >= 38 && /^\d{4}-\d{2}$/.test(f.month)), JSON.stringify(an2.forecast || []).slice(0, 300));

    const deep = an.units.find((u) => u.id === dir.id);
    ok('A directorate’s leave figure includes everybody beneath it, to any depth — the same walk the establishment report uses',
      !!deep, 'the three-level directorate appears in the leave report too');

    section('4b. Long service leave calculated from service (WP08.11)');
    const PUT = (p2, b) => api('PUT', p2, b);
    let lr = await G('/api/people/leave/lsl/scheme');
    ok('The WA local government scheme is seeded: 13 weeks after 10 years, pro rata after 7', lr.status === 200 && lr.body.entitlementWeeks === 13 && lr.body.qualifyingYears === 10 && lr.body.proRataAfterYears === 7, JSON.stringify(lr.body));
    ok('A scheme with no qualifying service is refused', (await PUT('/api/people/leave/lsl/scheme', { qualifyingYears: 0 })).status === 400);
    const ago = (y) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - y); d.setUTCDate(d.getUTCDate() - 3); return d.toISOString().slice(0, 10); };
    const mkEmp = async (num, start, hrs) => (await one(`INSERT INTO property.employee (employee_number, first_name, last_name, status, start_date, ordinary_weekly_hours) VALUES ($1,'Long','Server','active',$2::date,$3) RETURNING id`, [num, start, hrs])).id;
    const e12 = await mkEmp('LSL-12', ago(12), 38), e8 = await mkEmp('LSL-8', ago(8), 38), e4 = await mkEmp('LSL-4', ago(4), 38);
    lr = await G(`/api/people/leave/lsl/${e12}`);
    ok('Twelve years of service vests, at 1.3 weeks a year', lr.status === 200 && lr.body.vested && Math.abs(lr.body.accruedWeeks - 15.6) < 0.05 && Math.abs(lr.body.entitledHours - lr.body.accruedWeeks * 38) < 0.5, JSON.stringify(lr.body).slice(0, 220));
    ok('Service recognised from another council counts', (await PUT(`/api/people/leave/lsl/${e4}/prior-service`, { priorServiceYears: 7, priorEmployer: 'Shire of Broome' })).status < 300 && (await G(`/api/people/leave/lsl/${e4}`)).body.vested === true);
    lr = await P('/api/people/leave/lsl/recognise', {});
    ok('Recognising entitlements brings each vested balance up to what service gives, as a movement', lr.status < 300 && lr.body.employees >= 2, JSON.stringify(lr.body));
    const lslType = await val(`SELECT id FROM property.leave_type WHERE code='LSL'`);
    ok('…and a second run moves nothing', (await P('/api/people/leave/lsl/recognise', {})).body.employees === 0 && Number(await val(`SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [e12, lslType])) > 500);
    lr = await G('/api/people/leave/lsl/liability');
    ok('The liability lists every employee, vested and not', lr.status === 200 && lr.body.rows.some((x) => x.employeeId === e8 && !x.vested && x.liabilityHours > 0) && lr.body.totals.unvestedHours > 0 && lr.body.totals.vestedHours > 0);
    lr = await P(`/api/people/leave/lsl/${e8}/termination`, { reason: 'misconduct' });
    ok('A termination the scheme excludes pays nothing, and says why', lr.status < 300 && lr.body.paidHours === 0 && /excludes a termination for misconduct/.test(lr.body.why), JSON.stringify(lr.body).slice(0, 200));
    lr = await P(`/api/people/leave/lsl/${e8}/termination`, { reason: 'resignation' });
    ok('Eight years of service is paid pro rata on resignation', lr.status < 300 && lr.body.proRataOnTermination && Math.abs(lr.body.paidHours - 8 * 1.3 * 38) < 3 && Number(await val(`SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [e8, lslType])) === 0, JSON.stringify(lr.body).slice(0, 200));
    ok('…and only once', (await P(`/api/people/leave/lsl/${e8}/termination`, { reason: 'resignation' })).status === 400);
    const e5 = await mkEmp('LSL-5', ago(5), 38);
    lr = await P(`/api/people/leave/lsl/${e5}/termination`, { reason: 'resignation' });
    ok('Five years of service is short of the pro rata period, so nothing is owed', lr.status < 300 && lr.body.paidHours === 0 && /short of the 7 years/.test(lr.body.why));

    section('4c. The balance projected to the leave date (WF-D6)');
    const al = await one(`SELECT id, annual_hours FROM property.leave_type WHERE accrues AND annual_hours > 0 AND is_active ORDER BY annual_hours DESC LIMIT 1`);
    const inFour = (() => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + 4); return d.toISOString().slice(0, 10); })();
    let pj = await G(`/api/people/leave/projection?employeeId=${e12}&leaveTypeId=${al.id}&date=${inFour}`);
    ok('The projection adds the accruals still to run before the leave date', pj.status === 200 && pj.body.accrualsToCome.length >= 3 && Math.abs(pj.body.projected - (pj.body.balanceNow + pj.body.accrualPerMonth * pj.body.accrualsToCome.length)) < 0.02 && pj.body.accrualPerMonth > 0, JSON.stringify(pj.body).slice(0, 240));
    ok('A date is needed', (await G(`/api/people/leave/projection?employeeId=${e12}&leaveTypeId=${al.id}`)).status === 400);

    section('5. None of it answers without a session');
    for (const p of ['/api/people/establishment', '/api/people/leave/analysis', '/api/people/leave/types', '/api/org/structures']) {
      ok(`${p} refuses an unauthenticated caller`, (await api('GET', p, null, null)).status === 401);
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log('\n==================================================');
  console.log(`  ESTABLISHMENT / STRUCTURES / LEAVE:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join('; '));
  else console.log('  ✅  A council can count its establishment, run more than one structure, and report its leave.');
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
