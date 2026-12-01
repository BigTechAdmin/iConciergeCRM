/* =============================================================================
 * LGERP self-test, PLANT AND FLEET.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * A plant module's job is to move the cost of running a machine onto the work
 * the machine did, and almost everything that goes wrong with that goes wrong
 * SILENTLY and in the direction of a works cost that is too low:
 *
 *   • A MACHINE WITH NO CHARGE-OUT RATE. A product that posts something
 *     plausible charges the wrong number to every job it worked on; a product
 *     that skips it quietly leaves every one of them short, and nobody can say
 *     by how much.
 *   • A RATE CHANGED RATHER THAN SUPERSEDED, which silently restates a recovery
 *     posted last quarter.
 *   • A METER THAT GOES BACKWARDS, which is either a fault or a new meter, and
 *     which makes every service interval computed from it nonsense.
 *   • A SERVICE THAT CANNOT BE FORECAST reported as "not due", which is the
 *     product asserting something nobody said.
 *   • A DECOMMISSIONED MACHINE STILL BEING CHARGED OUT.
 *   • A FUEL TAX CREDIT COMPUTED AT A RATE NOBODY CHECKED, which goes onto a
 *     business activity statement.
 *   • HIRED PLANT ON THE ASSET REGISTER, which depreciates something the council
 *     does not own and lands in Special Schedule 7.
 *
 * So the assertions below are mostly about REFUSALS THAT NAME THE MACHINE, and
 * about two figures that must come from two different places and never be added
 * together. What is proved:
 *
 *   1. Groups, eligibility codes, and a rate history that supersedes rather than
 *      overwrites — for the charge-out rate and the tax-credit rate alike.
 *   2. A new plant item gets a MAINTENANCE JOB of its own, which is what makes
 *      "what has this machine cost us" a general ledger answer.
 *   3. Hired plant is managed here and REFUSED an asset link, by constraint.
 *   4. A meter reading that falls is refused unless it is declared, and the
 *      refusal says what it is about.
 *   5. The service forecast has THREE answers: due, not due, and cannot be told.
 *      A decommissioned machine has none of them.
 *   6. The tools registry and its audit, which needs somebody's name on it.
 *   7. A timesheet is costed across jobs and machines, and posting it writes TWO
 *      journals — plant and labour — because the source is what tells a job
 *      report which is which. Lines that cannot be costed are NAMED.
 *   8. The same timesheet line cannot be recovered twice, and a recovered line
 *      cannot be edited or deleted.
 *   9. A timesheet a manager REFUSED is not costed to anybody's job — and the
 *      decision reaches the timesheet at all, which nothing used to do.
 *  10. A hand-entered charge-out is refused outright where there is no rate, and
 *      cancelling a posted one REVERSES the journal rather than deleting it.
 *  11. The fuel tax credit values each litre at the rate that applied on the day,
 *      and NAMES every litre it could not value rather than leaving it out.
 *  12. Cost and recovery are two figures from two places, reported side by side,
 *      per machine and across the fleet.
 *  13. Decommissioning really stops the charge-outs and the service triggers,
 *      cancels what was unposted, and builds its checklist once.
 *  14. A disposal hands off to the asset register as a STATE, and says "not
 *      applicable" where there is no asset rather than leaving it pending.
 *  15. The two separated duties (rates, recoveries) really are separate.
 *  16. Switched off, the module answers 403; and it follows job costing off.
 *  17. The go-live checklist asks whether the fleet has any rates at all.
 *  18. Every change carries the name of whoever made it.
 *  19. Nothing in the plant module is left unclassified for a resident erasure.
 *
 * Run with Test.bat or:  node planttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_planttest';
const PORT = 4232;                      // 4232 is unused by every other suite.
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
const DEL = (p, t) => api('DELETE', p, null, t);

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
  console.log('LGERP plant and fleet self-test — building a throwaway test database…');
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

  /* THE SUITE'S OWN SQL WRITES CARRY A NAME TOO. The timesheet and its days have
     no route in this module — they belong to the people module, which a council
     can have switched off while running its fleet — so they are written on ONE
     connection inside a transaction that sets app.current_user_id, exactly as
     TenantService.withUser does. Otherwise section 17 would be asserting that
     nobody's name is missing while this file was the thing leaving the gap. */
  const officer = await db.connect();
  const gloriaId = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
  const asOfficer = async (q, p = []) => {
    await officer.query('BEGIN');
    try {
      await officer.query(`SELECT set_config('app.current_user_id', $1, true)`, [gloriaId]);
      const r = await officer.query(q, p);
      await officer.query('COMMIT');
      return r;
    } catch (e) { await officer.query('ROLLBACK'); throw e; }
  };

  try {
    /* ===================================================================== */
    section('1. Groups, eligibility codes, and rates that supersede rather than overwrite');

    const groups = (await G('/api/plant/groups')).body || [];
    ok('The install ships the plant groups a council divides its fleet into',
      groups.length >= 5 && groups.every((g) => !!g.recoveryAccountCode),
      `${groups.length} group(s), recovery to ${(groups[0] || {}).recoveryAccountCode}`);
    const heavy = groups.find((g) => g.code === 'HEAVY');
    const light = groups.find((g) => g.code === 'LIGHT');
    ok('…and a light vehicle group charged by the KILOMETRE, not by the hour',
      light && light.defaultBasis === 'kilometres', String(light && light.defaultBasis));
    const madeGroup = await P('/api/plant/groups', { code: 'PTEST', name: 'Planttest group', defaultBasis: 'hours', recoveryAccountId: null });
    ok('A council can add its own group', madeGroup.status < 300 && !!madeGroup.body?.id, `HTTP ${madeGroup.status}`);
    ok('A group with no code is refused', (await P('/api/plant/groups', { name: 'No code' })).status === 400);

    const codes = (await G('/api/plant/ftc-codes')).body || [];
    ok('The install ships the ATO eligibility categories, including one that earns NO credit so the decision is recorded rather than left blank',
      codes.length >= 4 && codes.some((c) => c.isEligible === false),
      `${codes.length} code(s), ${codes.filter((c) => !c.isEligible).length} ineligible`);
    ok('…and NOT ONE RATE, because a tax rate shipped by a software vendor is a figure nobody checked that goes onto a business activity statement',
      codes.every((c) => (c.rates || []).length === 0));
    const offRoad = codes.find((c) => c.code === 'OFF-ROAD');
    const madeFtc = await P('/api/plant/ftc-codes', { code: 'PT-FTC', name: 'Planttest eligibility', isEligible: true });
    ok('A council can add its own eligibility code', madeFtc.status < 300, `HTTP ${madeFtc.status}`);
    ok('…and one with no name is refused', (await P('/api/plant/ftc-codes', { code: 'X' })).status === 400);

    const r1 = await P('/api/plant/ftc-rates', { ftcCodeId: offRoad.id, effectiveFrom: plus(today(), -200), centsPerLitre: 20.3, note: 'The earlier ATO table.' });
    ok('A fuel tax credit rate can be entered', r1.status < 300 && r1.body?.closedPrevious === false, `HTTP ${r1.status}`);
    const r2 = await P('/api/plant/ftc-rates', { ftcCodeId: offRoad.id, effectiveFrom: plus(today(), -100), centsPerLitre: 20.9, note: 'The current ATO table.' });
    ok('…and a new one CLOSES the old one the day before, so a claim already lodged stays computed at its own rate',
      r2.status < 300 && r2.body?.closedPrevious === true, `HTTP ${r2.status}`);
    ok('…which is visible as a closed period on the earlier row, ending the day before the new one starts',
      String(await val(`SELECT to_char(effective_to, 'YYYY-MM-DD') FROM property.plant_ftc_rate WHERE id=$1`, [r1.body?.id])) === plus(today(), -101),
      String(await val(`SELECT to_char(effective_to, 'YYYY-MM-DD') FROM property.plant_ftc_rate WHERE id=$1`, [r1.body?.id])));
    const backwards = await P('/api/plant/ftc-rates', { ftcCodeId: offRoad.id, effectiveFrom: plus(today(), -150), centsPerLitre: 99 });
    ok('A rate starting BEFORE the current one is refused: two rates covering one day is a question nobody can answer, and the answer would go on a BAS',
      backwards.status === 400 && /business activity statement/i.test(backwards.body?.message || ''),
      String(backwards.body?.message || '').slice(0, 130));
    ok('A rate with no effective date is refused', (await P('/api/plant/ftc-rates', { ftcCodeId: offRoad.id, centsPerLitre: 5 })).status === 400);

    /* ===================================================================== */
    section('2. A new machine gets a maintenance job, which is what makes its cost a ledger figure');

    await P('/api/plant/settings', { commissioningNotifyEmail: 'stores@planttest.example', serviceDueLeadDays: 14 });
    const made = await P('/api/plant', {
      name: 'Planttest grader', groupId: heavy.id, chargingBasis: 'hours', registration: 'PT-001',
      make: 'Caterpillar', model: '12M', yearBuilt: 2020, fuelType: 'diesel', depot: 'Planttest depot',
      ftcCodeId: offRoad.id, operatorClassification: 'Plant Operator Grade 4', openingMeter: 1200,
    });
    ok('A plant item can be created', made.status < 300 && !!made.body?.plantNumber, `HTTP ${made.status} ${made.body?.plantNumber || ''}`);
    const plantId = made.body?.id;
    ok('…and it arrives with a MAINTENANCE JOB of its own, named after the machine',
      !!made.body?.jobId && /Planttest grader/.test(String(await val(`SELECT name FROM property.job WHERE id=$1`, [made.body?.jobId]))),
      String(await val(`SELECT name FROM property.job WHERE id=$1`, [made.body?.jobId])));
    ok('…coded to the expense account the PLANT job type carries, so a repair has somewhere to land',
      !!(await val(`SELECT account_id FROM property.job WHERE id=$1`, [made.body?.jobId])));
    ok('…and the opening meter reading is recorded, or its first service interval would be computed from zero',
      near(await val(`SELECT reading FROM property.plant_meter_reading WHERE plant_id=$1`, [plantId]), 1200));
    ok('A plant item with no name is refused', (await P('/api/plant', { groupId: heavy.id })).status === 400);

    /* THE COMMISSIONING NOTICE (F231), and the property worth asserting about it.
       Whether an email LEAVES depends on the environment and on whether the
       council has configured a mail server, neither of which this module
       decides — so what is checked here is the thing this module does decide:
       the notice is best effort in one direction only. A mail server that is
       down, or an address nobody set, must not undo a plant record, because a
       machine that exists in the yard and not in the register is the worse of
       the two failures by a long way. */
    await P('/api/plant/settings', { commissioningNotifyEmail: '' });
    const noAddress = await P('/api/plant', { name: 'Planttest machine commissioned quietly', groupId: heavy.id });
    ok('With NO notice address set, a plant item is still created: no address means no notice rather than a failure (F231)',
      noAddress.status < 300 && !!noAddress.body?.plantNumber, `HTTP ${noAddress.status} ${noAddress.body?.plantNumber || ''}`);
    await P('/api/plant/settings', { commissioningNotifyEmail: 'stores@planttest.example' });
    const withAddress = await P('/api/plant', { name: 'Planttest machine that tells stores', groupId: heavy.id });
    ok('…and with one set it is still created, because the notice is raised outside the transaction and swallowed on failure',
      withAddress.status < 300 && !!withAddress.body?.plantNumber, `HTTP ${withAddress.status} ${withAddress.body?.plantNumber || ''}`);
    ok('…and the address the notice goes to is the council\'s own, typed in settings, rather than one this product invented',
      String((await G('/api/plant/settings')).body?.commissioningNotifyEmail) === 'stores@planttest.example');

    const hired = await P('/api/plant', {
      name: 'Planttest hired excavator', groupId: heavy.id, isHired: true, hireSupplier: 'Planttest Hire',
      hireAgreementRef: 'PT-HIRE-1', hireRate: 200, hireFrom: today(),
    });
    ok('HIRED PLANT is managed in the same register, with a plant number of its own (F232)',
      hired.status < 300 && !!hired.body?.plantNumber, `HTTP ${hired.status} ${hired.body?.plantNumber || ''}`);
    const asset = await row(`SELECT id, asset_number FROM property.asset ORDER BY asset_number LIMIT 1`);
    const hiredAsset = await P('/api/plant', {
      id: hired.body?.id, name: 'Planttest hired excavator', isHired: true, assetId: asset.id,
    });
    ok('…and it is REFUSED a fixed asset link: an asset record for a machine the council does not own would appear in Special Schedule 7',
      hiredAsset.status === 400 && /not a fixed asset/i.test(hiredAsset.body?.message || ''),
      String(hiredAsset.body?.message || '').slice(0, 130));

    const counted = (await G('/api/plant/count')).body || {};
    ok('The register counts over the WHOLE register rather than over the page, and says how many are hired and how many have no asset behind them',
      n(counted.total) >= 10 && n(counted.hired) >= 1 && n(counted.withoutAsset) >= 1 && n(counted.cap) > 0,
      `${counted.total} total, ${counted.hired} hired, ${counted.withoutAsset} with no asset, cap ${counted.cap}`);
    const searched = (await G('/api/plant/list?q=Planttest grader')).body || [];
    ok('…and the search finds a machine by name', searched.some((p) => p.id === plantId), `${searched.length} hit(s)`);
    const hiredOnly = (await G('/api/plant/list?hiredOnly=true')).body || [];
    ok('…and the hired plant can be listed on its own', hiredOnly.length >= 1 && hiredOnly.every((p) => p.isHired), `${hiredOnly.length}`);

    /* ===================================================================== */
    section('3. Charge-out rates, effective dated, and a meter that may not fall quietly');

    const noRateYet = (await G('/api/plant/list?q=Planttest grader')).body[0];
    ok('A new machine has NO rate, so nothing can be recovered for it until a council sets one',
      noRateYet.rate === null, String(noRateYet.rate));
    const rate1 = await P('/api/plant/rates', { plantId, effectiveFrom: plus(today(), -60), ratePerUnit: 120, standingPerDay: 0 });
    ok('A charge-out rate can be set', rate1.status < 300, `HTTP ${rate1.status}`);
    const rate2 = await P('/api/plant/rates', { plantId, effectiveFrom: plus(today(), -30), ratePerUnit: 140, standingPerDay: 10 });
    ok('…and a new one closes the old one the day before, because a recovery posted last quarter has to stay explainable at the rate it was charged',
      rate2.status < 300 && rate2.body?.closedPrevious === true, `HTTP ${rate2.status}`);
    const rateBack = await P('/api/plant/rates', { plantId, effectiveFrom: plus(today(), -45), ratePerUnit: 999 });
    ok('A rate starting before the current one is refused', rateBack.status === 400, String(rateBack.body?.message || '').slice(0, 120));
    ok('A negative rate is refused', (await P('/api/plant/rates', { plantId, effectiveFrom: today(), ratePerUnit: -1 })).status === 400);

    const up = await P('/api/plant/meter-readings', { plantId, readingDate: plus(today(), -20), reading: 1400 });
    ok('A meter reading can be recorded', up.status < 300, `HTTP ${up.status}`);
    const down = await P('/api/plant/meter-readings', { plantId, readingDate: plus(today(), -10), reading: 900 });
    ok('A reading that FALLS is refused, because an hour meter that goes backwards is either a fault or a new meter and both need a person',
      down.status === 400 && /1400/.test(down.body?.message || ''),
      String(down.body?.message || '').slice(0, 150));
    const declared = await P('/api/plant/meter-readings', { plantId, readingDate: plus(today(), -10), reading: 900, allowDecrease: true, note: 'Replacement meter fitted.' });
    ok('…and accepted once it is DECLARED as a correction or a replaced meter', declared.status < 300, `HTTP ${declared.status}`);
    await P('/api/plant/meter-readings', { plantId, readingDate: today(), reading: 1000, allowDecrease: true });
    ok('A reading with no number at all is refused', (await P('/api/plant/meter-readings', { plantId, readingDate: today() })).status === 400);

    /* ===================================================================== */
    section('4. Tools, and an audit that needs somebody\'s name on it');

    const tool1 = await P('/api/plant/tools', { plantId, name: 'Planttest chains', quantity: 4 });
    const tool2 = await P('/api/plant/tools', { plantId, name: 'Planttest fire extinguisher', serialNumber: 'PT-FE-1' });
    ok('Tools can be recorded against a machine (F226)', tool1.status < 300 && tool2.status < 300);
    ok('A tool with no name is refused', (await P('/api/plant/tools', { plantId })).status === 400);
    const anonAudit = await P(`/api/plant/${plantId}/tool-audit`, { tools: [{ id: tool1.body?.id, status: 'present' }] });
    ok('A tools audit with nobody\'s name on it is refused, because that is not an audit',
      anonAudit.status === 400 && /not an audit/i.test(anonAudit.body?.message || ''),
      String(anonAudit.body?.message || '').slice(0, 110));
    const audit = await P(`/api/plant/${plantId}/tool-audit`, {
      auditedBy: 'Planttest officer', auditedDate: today(),
      tools: [{ id: tool1.body?.id, status: 'present' }, { id: tool2.body?.id, status: 'missing', note: 'Not on the machine.' }],
    });
    ok('…and a named audit records what was found, and counts what was not',
      audit.status < 300 && n(audit.body?.checked) === 2 && n(audit.body?.missingOrDamaged) === 1,
      `${audit.body?.checked} checked, ${audit.body?.missingOrDamaged} missing or damaged`);

    /* ===================================================================== */
    section('5. The service forecast, with its third answer: cannot be told');

    const overdue = await P('/api/plant/regimes', {
      plantId, name: 'Planttest 250 hour service', intervalUnits: 250,
      lastServiceDate: plus(today(), -300), lastServiceReading: 500, leadUnits: 25,
    });
    const soon = await P('/api/plant/regimes', {
      plantId, name: 'Planttest six monthly', intervalDays: 182, lastServiceDate: plus(today(), -175), leadDays: 14,
    });
    const unknown = await P('/api/plant/regimes', { plantId, name: 'Planttest never serviced', intervalUnits: 500 });
    ok('Service regimes can be set up on days, on units, or both', overdue.status < 300 && soon.status < 300 && unknown.status < 300);
    ok('A regime that measures NOTHING is refused, because it can never fall due and would be a line quietly doing nothing for years',
      (await P('/api/plant/regimes', { plantId, name: 'Measures nothing' })).status === 400);
    ok('A regime with no name is refused', (await P('/api/plant/regimes', { plantId, intervalDays: 30 })).status === 400);

    const due = (await G('/api/plant/service-due')).body || {};
    const dueNames = (due.due || []).map((r) => r.name);
    ok('A regime whose meter has passed its interval is OVERDUE', dueNames.includes('Planttest 250 hour service'), dueNames.join(', '));
    ok('…and one falling due on a DATE inside the lead time is due too', dueNames.includes('Planttest six monthly'), dueNames.join(', '));
    const unknownNames = (due.unknown || []).map((r) => r.name);
    ok('A regime with no last service recorded is reported as CANNOT BE TOLD rather than as not due, because that is not a machine that is fine',
      unknownNames.includes('Planttest never serviced'), unknownNames.join(', '));
    const oneMachine = (await G(`/api/plant/service-due?plantId=${plantId}&leadDays=0`)).body || {};
    ok('…and the forecast can be asked about one machine, with the lead time overridden',
      (oneMachine.regimes || []).length === 3 && n(oneMachine.leadDays) === 0, `${(oneMachine.regimes || []).length} regime(s)`);

    const serviced = await P(`/api/plant/regimes/${soon.body?.id}/service`, {});
    ok('Recording a service resets the regime from today and from the machine\'s latest reading',
      serviced.status < 300 && serviced.body?.serviceDate === today() && near(serviced.body?.reading, 1000),
      `${serviced.body?.serviceDate} at ${serviced.body?.reading}`);
    const after = (await G('/api/plant/service-due')).body || {};
    ok('…and it drops off the due list', !(after.due || []).map((r) => r.name).includes('Planttest six monthly'));

    /* ===================================================================== */
    section('6. A timesheet costed across jobs and machines, and TWO journals when it posts');

    const accounts = (await G('/api/jobs/accounts')).body || [];
    const expense = accounts.find((a) => a.code === '5400');
    const jobType = (await G('/api/jobs/types')).body.find((t) => t.code === 'ROADS');
    const worksJob = await P('/api/jobs', { name: 'Planttest works job', level: 'job', jobTypeId: jobType.id, accountId: expense.id });
    ok('A works job to charge the machine to can be created', worksJob.status < 300, `HTTP ${worksJob.status}`);
    const jobId = worksJob.body?.id;
    const unaccounted = await P('/api/jobs', { name: 'Planttest job with no account', level: 'job', jobTypeId: jobType.id });

    const emp = await row(
      `SELECT e.id, e.employee_number, p.grade, p.step, r.hourly_rate
         FROM property.employee e
         JOIN property."position" p ON p.id = e.position_id
         JOIN property.pay_rate r ON r.grade = p.grade AND r.step = p.step
        ORDER BY e.employee_number LIMIT 1`);
    const weekEnding = today();
    const ts = await asOfficer(
      `INSERT INTO property.timesheet (employee_id, week_ending, status, created_by)
       VALUES ($1, $2::date, 'draft', $3) RETURNING id`, [emp.id, weekEnding, gloriaId]);
    const tsId = ts.rows[0].id;
    const en = await asOfficer(
      `INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min)
       VALUES ($1, $2::date, 420, 900, 30) RETURNING id`, [tsId, weekEnding]);
    const entryId = en.rows[0].id;

    const work = (await G('/api/plant/timesheets')).body || [];
    ok('The timesheets a plant officer has to work through are served by THIS module, because plant does not depend on payroll being switched on',
      work.some((t) => t.id === tsId), `${work.length} timesheet(s)`);

    const line1 = await P('/api/plant/timesheet-costs', {
      timesheetEntryId: entryId, jobId, hours: 8, plantId, plantUnits: 6,
    });
    ok('A day can be costed to a job with both labour hours and machine units on it (F233, F234)', line1.status < 300, `HTTP ${line1.status}`);
    ok('…and the machine\'s REQUIRED CLASSIFICATION is captured on the line at the time, so a higher-duties calculation stays explainable after the plant record is edited',
      String(await val(`SELECT operator_classification FROM property.timesheet_cost WHERE id=$1`, [line1.body?.id])) === 'Plant Operator Grade 4');
    const noJob = await P('/api/plant/timesheet-costs', { timesheetEntryId: entryId, hours: 2 });
    ok('A line with no job is allowed to exist, because an officer codes the day in stages', noJob.status < 300, `HTTP ${noJob.status}`);
    ok('A line that books neither hours nor plant use is refused: it charges nothing',
      (await P('/api/plant/timesheet-costs', { timesheetEntryId: entryId, jobId })).status === 400);
    ok('Plant units with no machine named are refused',
      (await P('/api/plant/timesheet-costs', { timesheetEntryId: entryId, jobId, plantUnits: 3 })).status === 400);

    const costs = (await G(`/api/plant/timesheets/${tsId}/costs`)).body || {};
    ok('The timesheet reads back with its days and the lines on them',
      (costs.entries || []).length === 1 && ((costs.entries || [])[0].costs || []).length === 2,
      `${(costs.entries || []).length} day(s)`);
    ok('…and it REPORTS the difference between clocked and costed hours rather than refusing it: an operator who worked eight hours and ran the grader for six has six plant hours and eight labour hours',
      near(costs.hours?.clocked, 7.5) && near(costs.hours?.costed, 10) && near(costs.hours?.difference, -2.5),
      `clocked ${costs.hours?.clocked}, costed ${costs.hours?.costed}`);

    const preview = (await G(`/api/plant/timesheets/${tsId}/recovery-preview`)).body || {};
    ok('The recovery preview computes what would post and writes nothing', preview.preview === true, String(preview.preview));
    ok('…with the labour rate taken from the award rate for the employee\'s own grade and step, rather than from a second rate kept in this module',
      near(preview.labourRate, n(emp.hourly_rate) * (1 + n(preview.onCostPercent) / 100)),
      `${preview.labourRate} from ${emp.hourly_rate} at ${preview.onCostPercent}% on-costs`);
    ok('…and the plant line charged at the rate effective on the day of the work',
      (preview.plantRecoveries || []).length === 1 && near(preview.plantRecoveries[0].amount, 6 * 140 + 10),
      `${(preview.plantRecoveries || [])[0]?.amount}`);
    ok('…and the line with no job NAMED rather than silently dropped',
      (preview.skipped || []).some((s) => /names no job/i.test(s.why)),
      (preview.skipped || []).map((s) => `${s.what}: ${s.why}`).join(' | ').slice(0, 160));
    ok('…and nothing is written by a preview',
      n(await val(`SELECT count(*) FROM property.plant_usage WHERE timesheet_cost_id IS NOT NULL`)) === 0);

    const posted = await P(`/api/plant/timesheets/${tsId}/recover`, {});
    ok('Posting the recovery succeeds', posted.status < 300, `HTTP ${posted.status} ${posted.body?.message || ''}`);
    ok('…and writes TWO journals, one sourced "plant" and one sourced "labour", because the source is what tells a job report which is which',
      !!posted.body?.plantJournalNumber && !!posted.body?.labourJournalNumber && posted.body.plantJournalNumber !== posted.body.labourJournalNumber,
      `${posted.body?.plantJournalNumber} / ${posted.body?.labourJournalNumber}`);
    const jobCosts = (await G(`/api/jobs/${jobId}/costs`)).body || {};
    ok('…and the job\'s cost comes back split into plant and labour from those sources alone',
      near(jobCosts.plant, 850) && near(jobCosts.labour, n(preview.labourRate) * 8),
      `plant ${jobCosts.plant}, labour ${jobCosts.labour}`);
    const machineRecovery = (await G(`/api/plant/${plantId}/lifetime`)).body || {};
    ok('…and the machine\'s own recovery figure comes from the charge-out register, not from the ledger: two figures from two places, never added together',
      near(machineRecovery.lifetimeRecovery, 850), `${machineRecovery.lifetimeRecovery}`);

    const again = await P(`/api/plant/timesheets/${tsId}/recover`, {});
    ok('THE SAME TIMESHEET CANNOT BE RECOVERED TWICE: the second attempt finds nothing left to cost and says why',
      again.status === 400 && /already been posted|already been costed/i.test(again.body?.message || ''),
      String(again.body?.message || '').slice(0, 160));
    /* AND THE LABOUR HALF IS GUARDED SEPARATELY, which it was not. The plant
       half has plant_usage's unique index; the labour half writes no such row,
       so for as long as nothing recorded it the second run posted the labour
       AGAIN at full value onto the same job, and both journals looked ordinary.
       The line now carries the journal that costed its hours. */
    ok('…and the LABOUR half is guarded by its own record, not only the plant half',
      !!(await val(`SELECT labour_journal_id FROM property.timesheet_cost WHERE id=$1`, [line1.body?.id])),
      String(await val(`SELECT labour_journal_id IS NOT NULL FROM property.timesheet_cost WHERE id=$1`, [line1.body?.id])));
    ok('…so the job\'s labour cost did not double on the second attempt',
      near((await G(`/api/jobs/${jobId}/costs`)).body?.labour, n(preview.labourRate) * 8),
      String((await G(`/api/jobs/${jobId}/costs`)).body?.labour));
    const editRecovered = await P('/api/plant/timesheet-costs', { id: line1.body?.id, timesheetEntryId: entryId, jobId, hours: 99, plantId, plantUnits: 99 });
    ok('A line a recovery has been posted from cannot be edited, because the recovery would be left explaining something that is no longer there',
      editRecovered.status === 400 && /Cancel the recovery first/i.test(editRecovered.body?.message || ''),
      String(editRecovered.body?.message || '').slice(0, 120));
    ok('…and cannot be deleted either', (await DEL(`/api/plant/timesheet-costs/${line1.body?.id}`)).status === 400);
    /* WP10.18: a machine started from the purchase order line that bought it. */
    const credId = await val(`SELECT id FROM property.ap_creditor ORDER BY name LIMIT 1`);
    const ccId = await val(`SELECT id FROM property.gl_cost_centre ORDER BY code LIMIT 1`);
    const poId = await val(`INSERT INTO property.purchase_order (po_number, creditor_id, status, order_date, subtotal, total) VALUES ('PO-PT-1',$1,'approved','2026-10-15',185000,203500) RETURNING id`, [credId]);
    const poLine = await val(`INSERT INTO property.purchase_order_line (po_id, line_no, description, quantity, unit_price, cost_centre_id, line_total) VALUES ($1,1,'Tandem tipper truck',1,185000,$2,185000) RETURNING id`, [poId, ccId]);
    const fromPo = await P(`/api/plant/from-purchase-order/${poLine}`, { registration: 'CN-12-AB', make: 'Isuzu', model: 'FVZ' });
    ok('A new machine is started from the purchase order line that bought it, commissioning, with its cost, acquisition date and cost centre (WP10.18)', fromPo.status < 300 && Number(fromPo.body?.acquisitionCost) === 185000 && fromPo.body?.acquisitionDate === '2026-10-15', JSON.stringify(fromPo.body).slice(0, 200));
    const newPlant = (await G(`/api/plant/${fromPo.body?.id}`)).body || {};
    ok('…named from the line, with the registration, and pointing back at the order', newPlant.status === 'commissioning' && newPlant.registration === 'CN-12-AB' && newPlant.purchaseOrderNumber === 'PO-PT-1' && newPlant.costCentreId === ccId && /Tandem tipper truck/.test(newPlant.name || ''), JSON.stringify(newPlant).slice(0, 300));
    ok('…and the order line points at the machine, so the bill is costed to it', await val(`SELECT plant_id FROM property.purchase_order_line WHERE id=$1`, [poLine]) === fromPo.body?.id);
    ok('…once', (await P(`/api/plant/from-purchase-order/${poLine}`, {})).status === 400);
    /* WP10.20: the transactions behind the machine's figures. */
    const tx = (await G(`/api/plant/${plantId}/transactions`)).body || {};
    const lt = (await G(`/api/plant/${plantId}/lifetime`)).body || {};
    ok('A machine\'s cost and recovery figures drill down to the transactions behind them, adding up to the lifetime report (WP10.20)', near(tx.recoveryTotal, lt.lifetimeRecovery) && near(tx.costTotal, lt.lifetimeCost) && (tx.recovery || []).length >= 1, `${tx.recoveryTotal}/${lt.lifetimeRecovery} ${tx.costTotal}/${lt.lifetimeCost}`);
    ok('…for one kind at a time', ((await G(`/api/plant/${plantId}/transactions?kind=recovery`)).body?.cost || []).length === 0);
    /* WP12.07, WP12.14: the request number, and stores or fuel, raised from the line itself. */
    let locId = await val(`SELECT id FROM property.stock_location WHERE is_active IS NOT FALSE ORDER BY code LIMIT 1`).catch(() => null);
    if (!locId) locId = await val(`INSERT INTO property.stock_location (code, name) VALUES ('PTANK','Planttest tank') RETURNING id`);
    const fuel = await P('/api/stores/issues', { locationId: locId, timesheetEntryId: entryId, note: 'Diesel for the grader' });
    ok('A stores or fuel issue is raised from the timesheet line, taking its job, date and employee from it (WP12.07)', fuel.status < 300 && fuel.body?.jobId === jobId
      && !!(await val(`SELECT employee_id FROM property.stock_issue WHERE id=$1`, [fuel.body?.id])) && await val(`SELECT timesheet_entry_id FROM property.stock_issue WHERE id=$1`, [fuel.body?.id]) === entryId, JSON.stringify(fuel.body));
    const lineNow = await val(`SELECT count(*)::int FROM property.stock_issue WHERE timesheet_entry_id=$1`, [entryId]);
    ok('…and the line knows the issue raised from it', Number(lineNow) === 1);
    /* WF-G5: the same costs, consolidated across jobs, and as a file for finance. */
    const lp = (await G('/api/jobs/reports/labour-plant?by=job')).body || {};
    const lpRow = (lp.rows || []).find((x) => x.key === jobId);
    ok('Labour and plant are consolidated by job, with the hours and machine units behind the costs (WF-G5)',
      !!lpRow && near(lpRow.plant, 850) && near(lpRow.labour, n(preview.labourRate) * 8) && lpRow.labourHours > 0 && lpRow.plantUnits > 0, JSON.stringify(lpRow || lp).slice(0, 300));
    const byCc = (await G('/api/jobs/reports/labour-plant?by=cost_centre')).body || {};
    ok('…and by cost centre, project and grant, with the same total', near(byCc.totals?.total, lp.totals?.total) && near(((await G('/api/jobs/reports/labour-plant?by=project')).body || {}).totals?.total, lp.totals?.total)
      && near(((await G('/api/jobs/reports/labour-plant?by=grant')).body || {}).totals?.total, lp.totals?.total), `${byCc.totals?.total} vs ${lp.totals?.total}`);
    const lpCsv = await fetch(BASE + '/api/jobs/reports/labour-plant.csv?by=cost_centre', { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const lpText = await lpCsv.text();
    ok('…and as a file for finance', lpCsv.status === 200 && /^Cost centre,Jobs,Labour hours,Labour cost,Plant units,Plant cost,Total/.test(lpText) && /\r\nTotal,/.test(lpText), lpText.slice(0, 120));
    ok('A line nothing has been posted from CAN be removed', (await DEL(`/api/plant/timesheet-costs/${noJob.body?.id}`)).status < 300);

    /* ===================================================================== */
    section('7. A timesheet a manager refused is not costed to anybody\'s road');

    /* THE DEFECT THIS SECTION CLOSED, found while reading the path a plant
       recovery depends on. `property.timesheet` allows four statuses and
       nothing ever wrote 'approved' or 'rejected': the approval the submission
       raised was decided on its own row, the timesheet stayed 'submitted'
       whatever the manager said, and the pay run selects
       `status IN ('submitted','approved')`. So a timesheet a manager had
       DECLINED, with the reason typed in, was paid in full. */
    const ts2 = await asOfficer(
      `INSERT INTO property.timesheet (employee_id, week_ending, status, created_by)
       VALUES ($1, $2::date, 'draft', $3) RETURNING id`, [emp.id, plus(today(), -7), gloriaId]);
    const ts2Id = ts2.rows[0].id;
    const en2 = await asOfficer(
      `INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min)
       VALUES ($1, $2::date, 420, 900, 30) RETURNING id`, [ts2Id, plus(today(), -7)]);
    await P('/api/plant/timesheet-costs', { timesheetEntryId: en2.rows[0].id, jobId, hours: 7.5 });
    const approval = await P('/api/approvals', {
      kind: 'timesheet', title: `Timesheet, week ending ${plus(today(), -7)}`, requesterEmployeeId: emp.id,
    });
    await asOfficer(
      `UPDATE property.timesheet SET status='submitted', submitted_at=now(), approval_id=$2 WHERE id=$1`,
      [ts2Id, approval.body?.id]);
    const declined = await P(`/api/approvals/${approval.body?.id}/decline`, { note: 'Those hours were not worked.' });
    ok('Declining the approval a timesheet raised REACHES THE TIMESHEET, which nothing used to do',
      declined.status < 300 && n(declined.body?.timesheetsUpdated) === 1, `HTTP ${declined.status}`);
    ok('…and the timesheet is rejected rather than left sitting at "submitted", which is what the pay run selects',
      String(await val(`SELECT status FROM property.timesheet WHERE id=$1`, [ts2Id])) === 'rejected',
      String(await val(`SELECT status FROM property.timesheet WHERE id=$1`, [ts2Id])));
    const costRejected = await P(`/api/plant/timesheets/${ts2Id}/recover`, {});
    ok('…and its hours are not costed to a job either: charging them to a road would put a cost on a works report the council has decided it is not paying',
      costRejected.status === 400 && /was not approved/i.test(costRejected.body?.message || ''),
      String(costRejected.body?.message || '').slice(0, 130));
    ok('A DRAFT or SUBMITTED timesheet is still costable, because coding the work does not wait on payroll\'s decision',
      (await G(`/api/plant/timesheets/${tsId}/recovery-preview`)).status === 200);
    /* WP08.19: approving a timesheet costs its job-coded hours, with the labour
       on-cost, in the background: nobody has to press anything. */
    const ts3 = await asOfficer(
      `INSERT INTO property.timesheet (employee_id, week_ending, status, created_by)
       VALUES ($1, $2::date, 'draft', $3) RETURNING id`, [emp.id, plus(today(), -14), gloriaId]);
    const ts3Id = ts3.rows[0].id;
    const en3 = await asOfficer(
      `INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min)
       VALUES ($1, $2::date, 420, 900, 30) RETURNING id`, [ts3Id, plus(today(), -14)]);
    await P('/api/plant/timesheet-costs', { timesheetEntryId: en3.rows[0].id, jobId, hours: 6 });
    const appr3 = await P('/api/approvals', { kind: 'timesheet', title: `Timesheet, week ending ${plus(today(), -14)}`, requesterEmployeeId: emp.id });
    await asOfficer(`UPDATE property.timesheet SET status='submitted', submitted_at=now(), approval_id=$2 WHERE id=$1`, [ts3Id, appr3.body?.id]);
    const labourBefore = n((await G(`/api/jobs/${jobId}/costs`)).body?.labour);
    /* Somebody other than the officer who raised it decides it, as the
       separation of duties requires: a second administrator, as an override. */
    const adminRole = await val(`SELECT role_id FROM platform.app_user WHERE username='gloria'`);
    await P('/api/users', { username: 'approver2', password: 'copper-kettle-marigold-4', displayName: 'Second Approver', roleId: adminRole, mustChangePassword: false });
    const tok2 = (await api('POST', '/api/auth/login', { username: 'approver2', password: 'copper-kettle-marigold-4' })).body?.token;
    const approved3 = await api('POST', `/api/approvals/${appr3.body?.id}/approve`, { note: 'Hours checked against the job diary' }, tok2);
    ok('Approving a timesheet costs its job-coded hours to the job straight away, with the labour on-cost, nobody pressing anything (WP08.19)',
      approved3.status < 300 && n(approved3.body?.labourCosted) === 1 && !!(await val(`SELECT tc.labour_journal_id FROM property.timesheet_cost tc JOIN property.timesheet_entry en ON en.id=tc.timesheet_entry_id WHERE en.timesheet_id=$1`, [ts3Id])), JSON.stringify(approved3.body).slice(0, 200));
    ok('…and the job\'s labour cost goes up by the six hours at the on-cost rate', near(n((await G(`/api/jobs/${jobId}/costs`)).body?.labour) - labourBefore, n(preview.labourRate) * 6),
      `${labourBefore} then ${n((await G(`/api/jobs/${jobId}/costs`)).body?.labour)}`);

    /* ===================================================================== */
    section('8. A hand-entered charge-out, and a cancellation that reverses rather than deletes');

    const noRatePlant = await P('/api/plant', { name: 'Planttest machine with no rate', groupId: heavy.id });
    const refusedUsage = await P('/api/plant/usage', { plantId: noRatePlant.body?.id, jobId, usageDate: today(), units: 4 });
    ok('A charge-out on a machine with NO RATE on the day is refused outright, and the machine is named: nothing is recovered at a guessed rate',
      refusedUsage.status === 400 && /no charge-out rate in effect/i.test(refusedUsage.body?.message || ''),
      String(refusedUsage.body?.message || '').slice(0, 130));
    ok('A charge-out with no job is refused', (await P('/api/plant/usage', { plantId, units: 2 })).status === 400);
    ok('…and one with no units is refused', (await P('/api/plant/usage', { plantId, jobId, units: 0 })).status === 400);

    const usage = await P('/api/plant/usage', { plantId, jobId, usageDate: today(), units: 4, note: 'Ran without a timesheet.' });
    ok('A charge-out can be entered by hand for a machine that ran without a timesheet behind it',
      usage.status < 300 && near(usage.body?.amount, 4 * 140 + 10), `${usage.body?.amount}`);
    ok('…and it waits in "recorded" rather than posting itself', usage.body?.state === 'recorded', String(usage.body?.state));
    const recorded = (await G('/api/plant/usage?state=recorded')).body || [];
    ok('The unposted charge-outs can be listed', recorded.some((u) => u.id === usage.body?.id), `${recorded.length} waiting`);

    const unaccountedUsage = await P('/api/plant/usage', { plantId, jobId: unaccounted.body?.id, usageDate: today(), units: 1 });
    const postRun = await P('/api/plant/usage/post', {});
    ok('Posting the batch writes ONE journal for the lot', postRun.status < 300 && !!postRun.body?.journalNumber,
      `HTTP ${postRun.status} ${postRun.body?.journalNumber || postRun.body?.message || ''}`);
    ok('…and names what it could not post rather than failing the run: a job with no expense account has nowhere to debit',
      (postRun.body?.skipped || []).some((s) => /no expense account/i.test(s.why)),
      (postRun.body?.skipped || []).map((s) => `${s.what}: ${s.why}`).join(' | ').slice(0, 150));
    ok('…and a second run finds nothing waiting', (await P('/api/plant/usage/post', {})).status === 400);

    const beforeCancel = n((await G(`/api/jobs/${jobId}/costs`)).body?.plant);
    const cancelled = await P(`/api/plant/usage/${usage.body?.id}/cancel`, { reason: 'Charged to the wrong job.' });
    ok('Cancelling a POSTED charge-out REVERSES its journal rather than deleting it', cancelled.status < 300 && !!cancelled.body?.reversalJournal,
      `reversed by ${cancelled.body?.reversalJournal}`);
    const afterCancel = n((await G(`/api/jobs/${jobId}/costs`)).body?.plant);
    /* AND IT COMES OFF THE PLANT ELEMENT, not off "other". A reversal is posted
       with the source `reversal`, so read naively the job's total came back down
       while its PLANT figure stayed where it was for ever and an equal negative
       sat under "other" — the total right and both halves of the split wrong,
       which is the worst of the three because nothing looks odd until somebody
       adds the elements up. JobCostingService resolves the source through the
       reversal link for exactly this. */
    ok('…and the reversal carries the job on its lines, so the job\'s PLANT cost comes back down rather than landing under "other"',
      near(afterCancel, beforeCancel - n(usage.body?.amount)), `${beforeCancel} → ${afterCancel}`);
    ok('A cancellation with no reason is refused', (await P(`/api/plant/usage/${unaccountedUsage.body?.id}/cancel`, {})).status === 400);
    ok('…and a charge-out cannot be cancelled twice',
      (await P(`/api/plant/usage/${usage.body?.id}/cancel`, { reason: 'Again.' })).status === 400);

    /* ===================================================================== */
    section('9. Fuel, and a tax credit that names every litre it could not value');

    const noFtcPlant = noRatePlant.body?.id;
    const f1 = await P('/api/plant/fuel', { plantId, issueDate: plus(today(), -50), litres: 180, costAmount: 330, source: 'bowser', docketRef: 'PT-1', meterReading: 1450 });
    ok('A fuel issue can be recorded', f1.status < 300, `HTTP ${f1.status}`);
    ok('…and the meter on the docket is recorded as a reading too, which is the cheapest reading a council ever collects',
      n(await val(`SELECT count(*) FROM property.plant_meter_reading WHERE plant_id=$1 AND source='fuel'`, [plantId])) === 1);
    const f2 = await P('/api/plant/fuel', { plantId, issueDate: plus(today(), -150), litres: 100, costAmount: 180 });
    ok('…including one issued before the current tax rate took effect, which is the ordinary case every February and August', f2.status < 300);
    const f3 = await P('/api/plant/fuel', { plantId: noFtcPlant, issueDate: plus(today(), -20), litres: 50, costAmount: 95 });
    ok('…and one on a machine with no eligibility code at all', f3.status < 300);
    ok('A fuel issue with no litres is refused', (await P('/api/plant/fuel', { plantId, litres: 0 })).status === 400);

    const fuelList = (await G(`/api/plant/fuel?plantId=${plantId}`)).body || [];
    ok('The fuel register answers for one machine', fuelList.length === 2, `${fuelList.length} issue(s)`);

    const ftcPre = (await G(`/api/plant/ftc-preview?from=${plus(today(), -200)}&to=${today()}`)).body || {};
    /* Scoped to THIS suite's own machine. The demonstration data ships its own
       fleet and its own fuel, and an assertion on the totals would be an
       assertion about the demo seed rather than about the arithmetic. */
    const mineFtc = (ftcPre.lines || []).filter((l) => l.plantNumber === made.body?.plantNumber);
    ok('The entitlement values each litre at the rate that applied ON THE DAY it was issued, so a period straddling a rate change is claimed at BOTH rates and appears as two lines',
      mineFtc.length === 2
      && near(mineFtc.reduce((t, l) => t + n(l.amount), 0), (180 * 20.9 + 100 * 20.3) / 100),
      `${mineFtc.length} line(s) at ${mineFtc.map((l) => l.centsPerLitre).join(' and ')} cents, ${mineFtc.reduce((t, l) => t + n(l.amount), 0).toFixed(2)} claimed`);
    ok('…and it NAMES the litres it could not classify rather than leaving them out, because a claim is only accurate if what it cannot account for is said',
      (ftcPre.unclassified || []).some((u) => n(u.litres) === 50) && n(ftcPre.unclassifiedLitres) >= 50,
      `${ftcPre.unclassifiedLitres} litres unclassified across ${(ftcPre.unclassified || []).length} issue(s)`);
    ok('A claim period that ends before it starts is refused',
      (await G(`/api/plant/ftc-preview?from=${today()}&to=${plus(today(), -5)}`)).status === 400);

    /* And the other half of "named rather than dropped": an eligible code with
       no rate on the day. */
    await P('/api/plant/fuel', { plantId, issueDate: plus(today(), -400), litres: 70 });
    const widePre = (await G(`/api/plant/ftc-preview?from=${plus(today(), -500)}&to=${today()}`)).body || {};
    ok('An ELIGIBLE litre with no published rate for the day it was issued is named too, and left out of the figure',
      (widePre.withoutRate || []).some((u) => u.plantNumber === made.body?.plantNumber && n(u.litres) === 70),
      `${widePre.withoutRateLitres} litres with no rate across ${(widePre.withoutRate || []).length} issue(s)`);
    ok('…and the two lists are different questions: one is fuel nobody coded, the other is a code nobody has a rate for',
      (widePre.unclassified || []).every((u) => !(widePre.withoutRate || []).some((w) => w.issueDate === u.issueDate && w.plantNumber === u.plantNumber)));

    const claim = await P('/api/plant/ftc-claims', { periodFrom: plus(today(), -200), periodTo: today(), note: 'Planttest quarter.' });
    ok('The entitlement can be kept as a draft claim with its working', claim.status < 300 && !!claim.body?.id, `HTTP ${claim.status}`);
    ok('A second claim over the same period is refused',
      (await P('/api/plant/ftc-claims', { periodFrom: plus(today(), -200), periodTo: today() })).status === 400);
    const csv = await G(`/api/plant/ftc-claims/${claim.body?.id}/claim.csv`);
    ok('The working comes out as a real CSV, which is what a council keeps with its activity statement',
      csv.status === 200 && /Cents per litre/.test(csv.text) && /Credit claimed/.test(csv.text),
      `${csv.text.split('\n').length} line(s)`);
    const lodged = await P(`/api/plant/ftc-claims/${claim.body?.id}/lodge`, { basReference: 'PT-BAS-1' });
    ok('…and the claim can be marked lodged, with the activity statement reference on it', lodged.status < 300, `HTTP ${lodged.status}`);
    ok('A LODGED claim cannot be edited: it is what went onto the business activity statement',
      (await P('/api/plant/ftc-claims', { id: claim.body?.id, periodFrom: plus(today(), -200), periodTo: today() })).status === 400);
    ok('…and cannot be lodged twice', (await P(`/api/plant/ftc-claims/${claim.body?.id}/lodge`, {})).status === 400);
    const claims = (await G('/api/plant/ftc-claims')).body || [];
    ok('The claims register answers', claims.some((c) => c.id === claim.body?.id), `${claims.length} claim(s)`);

    /* ===================================================================== */
    section('10. Cost and recovery, side by side, per machine and across the fleet');

    await P('/api/finance/journals', {
      date: today(), narration: 'Planttest repair to the grader',
      lines: [
        { accountCode: expense.code, debit: 2500, credit: 0, jobId: made.body?.jobId, narration: 'Transmission repair' },
        { accountCode: '2400', debit: 0, credit: 2500 },
      ],
    });
    const lifetime = (await G(`/api/plant/${plantId}/lifetime`)).body || {};
    ok('A repair coded to the machine\'s own maintenance job IS its lifetime cost, which is the whole reason the job exists',
      near(lifetime.lifetimeCost, 2500), `${lifetime.lifetimeCost}`);
    ok('…and the two figures a plant officer argues about come out of it: what an hour costs and what it is charged at',
      lifetime.costPerUnit !== null && lifetime.recoveryPerUnit !== null,
      `${lifetime.costPerUnit} a unit to run, ${lifetime.recoveryPerUnit} recovered`);
    ok('…with litres a unit, which is the other number worth arguing about', lifetime.litresPerUnit !== null, String(lifetime.litresPerUnit));

    const fleet = (await G('/api/plant/performance')).body || [];
    const mine = fleet.find((p) => p.id === plantId);
    ok('The fleet comparison answers for every machine that is not disposed of', fleet.length >= 8, `${fleet.length} machine(s)`);
    ok('…and the machine with a cost on it carries a recovery rate rather than a blank',
      mine && mine.recoveryRate !== null, `${mine && mine.recoveryRate}%`);
    const byGroup = (await G(`/api/plant/performance?groupId=${heavy.id}&from=${plus(today(), -400)}&to=${today()}`)).body || [];
    ok('…and it can be narrowed to a group and a period', byGroup.length > 0 && byGroup.every((p) => p.groupName === heavy.name), `${byGroup.length} in ${heavy.name}`);

    const dash = (await G('/api/plant/dashboard')).body || {};
    ok('The dashboard leads with the thing that silently shortens every works cost: the machines with no charge-out rate',
      n(dash.withoutRate) >= 1, `${dash.withoutRate} with no rate`);
    ok('…and names the services it cannot forecast separately from the ones that are due',
      n(dash.serviceUnknown) >= 1 && n(dash.serviceDue) >= 1, `${dash.serviceDue} due, ${dash.serviceUnknown} unknown`);
    ok('…and the hired plant, and the owned plant with no fixed asset behind it',
      n(dash.hired) >= 1 && n(dash.ownedWithoutAsset) >= 1, `${dash.hired} hired, ${dash.ownedWithoutAsset} with no asset`);

    const plantDetail = (await G(`/api/plant/${plantId}`)).body || {};
    ok('The machine reads back with everything about it on one record',
      (plantDetail.rates || []).length === 2 && (plantDetail.meters || []).length >= 4
      && (plantDetail.tools || []).length === 2 && (plantDetail.regimes || []).length === 3
      && (plantDetail.fuel || []).length >= 2 && (plantDetail.usage || []).length >= 1,
      `${(plantDetail.rates || []).length} rates, ${(plantDetail.meters || []).length} readings, ${(plantDetail.regimes || []).length} regimes`);
    ok('An unknown machine answers 404 with a sentence', (await G('/api/plant/00000000-0000-0000-0000-000000000000')).status === 404);

    /* ===================================================================== */
    section('11. Decommissioning really stops the charge-outs and the service triggers');

    const spare = await P('/api/plant', { name: 'Planttest machine to retire', groupId: heavy.id });
    await P('/api/plant/rates', { plantId: spare.body?.id, effectiveFrom: plus(today(), -10), ratePerUnit: 50 });
    await P('/api/plant/regimes', { plantId: spare.body?.id, name: 'Planttest annual', intervalDays: 365, lastServiceDate: plus(today(), -360) });
    const waiting = await P('/api/plant/usage', { plantId: spare.body?.id, jobId, usageDate: today(), units: 2 });
    const decom = await P(`/api/plant/${spare.body?.id}/decommission`, {});
    ok('A machine can be taken off the road', decom.status < 300 && decom.body?.status === 'decommissioned', `HTTP ${decom.status}`);
    ok('…and the decommissioning checklist from settings is created against it',
      n(decom.body?.tasksCreated) >= 5, `${decom.body?.tasksCreated} task(s)`);
    ok('…and any charge-out still waiting to be posted is CANCELLED rather than left to be posted later by mistake',
      n(decom.body?.unpostedCancelled) === 1
      && String(await val(`SELECT state FROM property.plant_usage WHERE id=$1`, [waiting.body?.id])) === 'cancelled',
      `${decom.body?.unpostedCancelled} cancelled`);
    ok('A CHARGE-OUT ON A DECOMMISSIONED MACHINE IS REFUSED (F243): decommissioning stops the charge-outs, not just the screen offering them',
      (await P('/api/plant/usage', { plantId: spare.body?.id, jobId, usageDate: today(), units: 1 })).status === 400);
    ok('…and so is booking it on a timesheet',
      (await P('/api/plant/timesheet-costs', { timesheetEntryId: entryId, jobId, plantId: spare.body?.id, plantUnits: 1 })).status === 400);
    const dueAfter = (await G('/api/plant/service-due')).body || {};
    ok('…and its service regimes stop falling due',
      !(dueAfter.regimes || []).some((r) => r.plantId === spare.body?.id));
    const decomAgain = await P(`/api/plant/${spare.body?.id}/decommission`, {});
    ok('Starting the checklist again does not duplicate it: the tasks are created once, so which ones were done is not lost',
      n(decomAgain.body?.tasksCreated) === 0, `${decomAgain.body?.tasksCreated} created on the second attempt`);

    const taskId = await val(`SELECT id FROM property.plant_decommission_task WHERE plant_id=$1 ORDER BY seq LIMIT 1`, [spare.body?.id]);
    const ticked = await P(`/api/plant/decommission-tasks/${taskId}/complete`, { isDone: true, note: 'Plates returned.' });
    ok('A checklist task can be ticked off, with a name and a time on it', ticked.status < 300
      && !!(await row(`SELECT done_at, done_by FROM property.plant_decommission_task WHERE id=$1`, [taskId]))?.done_by);

    ok('Bringing a machine back needs a reason, because a machine that went off the road and came back needs it on the record',
      (await P(`/api/plant/${spare.body?.id}/reactivate`, {})).status === 400);
    const back = await P(`/api/plant/${spare.body?.id}/reactivate`, { reason: 'Replacement was delayed.' });
    ok('…and with one it comes back into service (F244)', back.status < 300 && back.body?.status === 'active', `HTTP ${back.status}`);
    ok('…with the reason kept on the record',
      /Replacement was delayed/.test(String(await val(`SELECT notes FROM property.plant WHERE id=$1`, [spare.body?.id]))));

    /* ===================================================================== */
    section('12. A disposal, and the hand-off to the asset register as a state');

    const noAssetDisposal = await P(`/api/plant/${spare.body?.id}/disposal`, { method: 'auction', disposalDate: today(), salePrice: 1200, purchaser: 'Planttest Auctions' });
    ok('A disposal can be recorded', noAssetDisposal.status < 300, `HTTP ${noAssetDisposal.status}`);
    ok('…and where there is NO fixed asset behind the machine the hand-off is "not applicable", which is a different thing from nobody having got to it',
      noAssetDisposal.body?.assetAction === 'not_applicable', String(noAssetDisposal.body?.assetAction));
    ok('…and it says how many decommissioning tasks are still outstanding rather than refusing the sale',
      n(noAssetDisposal.body?.outstandingTasks) > 0, `${noAssetDisposal.body?.outstandingTasks} outstanding`);
    ok('A disposal with no method is refused', (await P(`/api/plant/${plantId}/disposal`, { disposalDate: today() })).status === 400);
    ok('Scrapping a machine with money against it and no explanation is refused, because the two statements disagree on the face of it',
      (await P(`/api/plant/${plantId}/disposal`, { method: 'scrap', salePrice: 500 })).status === 400);
    ok('Disposing of a machine twice is refused',
      (await P(`/api/plant/${spare.body?.id}/disposal`, { method: 'scrap' })).status === 400);
    ok('…and a disposed machine cannot be reactivated: one the council no longer owns is a new plant record if it somehow comes back',
      (await P(`/api/plant/${spare.body?.id}/reactivate`, { reason: 'Came back.' })).status === 400);
    ok('…and its service regimes are switched off',
      n(await val(`SELECT count(*) FROM property.plant_service_regime WHERE plant_id=$1 AND is_active`, [spare.body?.id])) === 0);
    const noAssetId = await val(`SELECT id FROM property.plant_disposal WHERE plant_id=$1`, [spare.body?.id]);
    ok('Marking the asset register done on a machine with no asset is refused, and says what "not applicable" means',
      (await P(`/api/plant/disposals/${noAssetId}/asset-actioned`, {})).status === 400);

    const owned = await P('/api/plant', { name: 'Planttest machine with an asset', groupId: heavy.id, assetId: asset.id });
    ok('An owned machine can be linked to its fixed asset (F229)', owned.status < 300, `HTTP ${owned.status}`);
    const withAsset = await P(`/api/plant/${owned.body?.id}/disposal`, { method: 'trade_in', disposalDate: today(), salePrice: 8000 });
    ok('…and disposing of it leaves the asset side PENDING rather than assuming somebody did it (F248)',
      withAsset.body?.assetAction === 'pending', String(withAsset.body?.assetAction));
    const pending = (await G('/api/plant/asset-actions')).body || [];
    ok('…and it appears on the finance officer\'s own list, with the asset\'s written-down value on it',
      pending.some((p) => p.id === withAsset.body?.id) && pending.some((p) => p.assetNumber === asset.asset_number),
      `${pending.length} waiting`);
    const handed = await P(`/api/plant/disposals/${withAsset.body?.id}/asset-actioned`, { note: 'Written off in the asset register.' });
    ok('…and the hand-off can be marked done, with a name and a time on it', handed.status < 300 && handed.body?.assetAction === 'done', `HTTP ${handed.status}`);
    ok('…and marking it done twice is refused',
      (await P(`/api/plant/disposals/${withAsset.body?.id}/asset-actioned`, {})).status === 400);
    ok('…and the list is empty again', !((await G('/api/plant/asset-actions')).body || []).some((p) => p.id === withAsset.body?.id));

    /* ===================================================================== */
    section('13. Settings, and the two separated duties');

    const settings = (await G('/api/plant/settings')).body || {};
    ok('The settings answer, with the decommissioning checklist in them',
      (settings.decommissionChecklist || []).length >= 5 && n(settings.serviceDueLeadDays) > 0,
      `${(settings.decommissionChecklist || []).length} task(s), ${settings.serviceDueLeadDays} days`);
    const savedSettings = await P('/api/plant/settings', { serviceDueLeadDays: 21, fuelWatchLitresPerHour: 25, decommissionChecklist: ['Return the plates', 'Tell Finance'] });
    ok('…and a change ANSWERS WITH THE SAVED VALUES rather than with the row as it was before the save',
      n(savedSettings.body?.serviceDueLeadDays) === 21 && (savedSettings.body?.decommissionChecklist || []).length === 2,
      `${savedSettings.body?.serviceDueLeadDays} days, ${(savedSettings.body?.decommissionChecklist || []).length} task(s)`);

    const plantOfficer = await mkUser('pt_officer', 'Planttest plant officer', ['plant.view', 'plant.edit', 'jobs.view']);
    ok('A plant officer with read and edit can be set up', !!plantOfficer);
    ok('…and can read a meter, book a service and enter fuel, which is the day\'s work',
      (await P('/api/plant/meter-readings', { plantId, readingDate: plus(today(), 1), reading: 1500 }, plantOfficer)).status < 300
      && (await P('/api/plant/fuel', { plantId, issueDate: today(), litres: 20 }, plantOfficer)).status < 300);
    ok('…and CANNOT set a charge-out rate or a tax-credit rate: one is what every job in the council is billed at, the other goes onto an activity statement',
      (await P('/api/plant/rates', { plantId, effectiveFrom: plus(today(), 5), ratePerUnit: 1 }, plantOfficer)).status === 403
      && (await P('/api/plant/ftc-rates', { ftcCodeId: offRoad.id, effectiveFrom: plus(today(), 5), centsPerLitre: 1 }, plantOfficer)).status === 403);
    ok('…and cannot post a journal: a recovery is not the same authority as entering the usage that will be posted',
      (await P('/api/plant/usage/post', {}, plantOfficer)).status === 403
      && (await P(`/api/plant/timesheets/${tsId}/recover`, {}, plantOfficer)).status === 403
      && (await P('/api/plant/ftc-claims', { periodFrom: today(), periodTo: today() }, plantOfficer)).status === 403);
    ok('…but CAN enter the charge-out that somebody else will post, and read what would post',
      (await P('/api/plant/usage', { plantId, jobId, usageDate: today(), units: 1 }, plantOfficer)).status < 300
      && (await G(`/api/plant/timesheets/${tsId}/recovery-preview`, plantOfficer)).status === 200);

    /* ===================================================================== */
    section('14. Switched off, the module answers nothing — and it follows job costing off');

    const overview = (await G('/api/config/modules')).body || {};
    const staffMap = {}; for (const m of (overview.staff || [])) staffMap[m.key] = m.switchedOn;
    const residentMap = {}; for (const m of (overview.resident || [])) residentMap[m.key] = m.switchedOn;
    ok('Plant and Fleet is in the module catalogue a council can switch', 'plant' in staffMap);
    await PATCH('/api/config/modules', { staff: { ...staffMap, plant: false }, resident: residentMap });
    const offRead = await G('/api/plant/list');
    const offWrite = await P('/api/plant', { name: 'X' });
    ok('Switched off, the plant routes answer 403 rather than merely disappearing from the menu',
      offRead.status === 403 && offWrite.status === 403, `${offRead.status} / ${offWrite.status}`);
    ok('…and the message names the module and says who can switch it back on',
      /Plant and Fleet is switched off/i.test(offRead.body?.message || '') && /administrator/i.test(offRead.body?.message || ''),
      String(offRead.body?.message || '').slice(0, 110));
    await PATCH('/api/config/modules', { staff: { ...staffMap, plant: true, jobs: false }, resident: residentMap });
    const withoutJobs = await G('/api/plant/list');
    ok('And with JOB COSTING off, plant is off too: a machine\'s cost is its maintenance job, so plant without jobs has nowhere to put either number',
      withoutJobs.status === 403, `HTTP ${withoutJobs.status}`);
    await PATCH('/api/config/modules', { staff: { ...staffMap, plant: true, jobs: true }, resident: residentMap });
    ok('…and switching both back on restores it', (await G('/api/plant/list')).status === 200);

    /* ===================================================================== */
    section('15. The go-live checklist, and the number register');

    const ready = await G('/api/migration/readiness');
    const items = JSON.stringify(ready.body || {});
    ok('The checklist asks whether there is a fleet in the register at all', /modules\.plant"/.test(items), `HTTP ${ready.status}`);
    ok('…and counts the active machines with no charge-out rate, because that is the gap a council finds out about at the end of the month',
      /modules.plant_rates/.test(items));
    ok('…and the number register knows about the plant number generator, so a go-live cannot collide with a number already on a machine',
      /PLANT_NUMBER/.test(items));

    /* ===================================================================== */
    section('16. Every change carries the name of whoever made it');

    const unattributed = await db.query(
      `SELECT entity_table, count(*)::int AS n FROM audit.audit_log
        WHERE changed_at > $1 AND changed_by IS NULL
          AND entity_table LIKE 'plant%'
        GROUP BY 1`, [started]);
    ok('No plant change was recorded with nobody\'s name against it',
      unattributed.rows.length === 0, unattributed.rows.map((r) => `${r.entity_table}×${r.n}`).join(', '));
    ok('…and the audited plant tables really were written to, so the check above is not passing on an empty set',
      n(await val(`SELECT count(DISTINCT entity_table) FROM audit.audit_log WHERE entity_table LIKE 'plant%'`)) >= 6,
      String(await val(`SELECT string_agg(DISTINCT entity_table, ', ') FROM audit.audit_log WHERE entity_table LIKE 'plant%'`)));

    /* ===================================================================== */
    section('17. Nothing in the plant module is left unclassified for a resident erasure');

    const customer = await row(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    const erasure = await G(`/api/privacy/preview/${customer.id}`);
    ok('The erasure preview answers', erasure.status === 200, `HTTP ${erasure.status}`);
    const integrity = erasure.body?.planIntegrity || {};
    ok('No plant table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 200));
    ok('…and no plant table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 200));
    const census = (erasure.body?.personalDataRegister || []).filter((t) => t.entity.includes('plant'));
    ok('…and every plant table the census finds carries a reason, not a blank',
      census.length === 2 && census.every((t) => t.disposition !== 'UNCLASSIFIED' && (t.reason || '').length > 40),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
    ok('The plant charge-out register is classified as a STAFF record, because the person in it is the operator rather than a resident',
      census.some((t) => t.entity === 'property.plant_usage' && t.disposition === 'staff_record'),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    try { officer.release(); } catch {}
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  PLANT AND FLEET RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Nothing is charged out at a guessed rate, and what cannot be worked out is named.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Plant self-test could not run:', e.stack || e.message); process.exit(2); });
