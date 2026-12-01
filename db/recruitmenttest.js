/* =============================================================================
 * LGERP People & Payroll self-test — Recruitment & Onboarding.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * job requisition pipeline, the applicant stage moves, the PUBLIC (unauthenticated)
 * careers list + apply form, and the onboarding checklist. Tears everything down
 * and prints a PASS/FAIL summary.
 *
 * Run:  node recruitmenttest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_rectest';
const PORT = 4132;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
// A headers set WITHOUT an Authorization token, for the public careers endpoints.
const PUBLIC_H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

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
// Public API call — never sends the Authorization header.
async function pub(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: PUBLIC_H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  console.log('LGERP Recruitment & Onboarding self-test — building a throwaway test database…');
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
    section('1. Requisitions list');
    let r = await api('GET', '/api/recruitment/requisitions');
    ok('Requisitions list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const jr = (r.body || []).find((x) => x.reference === 'JR-0001');
    ok('JR-0001 present', !!jr, JSON.stringify((r.body || []).map((x) => x.reference)));
    ok('JR-0001 is Payroll Officer', jr?.title === 'Payroll Officer', jr?.title);
    ok('JR-0001 has 3 applicants', Number(jr?.applicationCount) === 3, `got ${jr?.applicationCount}`);
    ok('JR-0001 is open', jr?.status === 'open', jr?.status);

    // ---------------------------------------------------------------------
    section('2. Requisition detail + pipeline');
    r = await api('GET', `/api/recruitment/requisitions/${jr.id}`);
    ok('Requisition detail ok', r.status === 200, `status ${r.status}`);
    ok('Detail lists 3 applications', (r.body?.applications || []).length === 3, `got ${r.body?.applications?.length}`);
    const apps = r.body.applications;
    ok('Applications carry an applicant name', apps.every((a) => !!a.name), JSON.stringify(apps.map((a) => a.name)));

    // ---------------------------------------------------------------------
    section('3. Move an application through the pipeline');
    const target = apps[0];
    r = await api('POST', `/api/recruitment/applications/${target.id}/stage`, { stage: 'interview' });
    ok('Move to interview ok', (r.status === 200 || r.status === 201) && r.body?.stage === 'interview', `status ${r.status}`);
    const moved = (await tdb.query(`SELECT stage FROM property.application WHERE id=$1`, [target.id])).rows[0];
    ok('Stage recorded as interview in the DB', moved?.stage === 'interview', moved?.stage);
    r = await api('POST', `/api/recruitment/applications/${target.id}/stage`, { stage: 'not-a-stage' });
    ok('Invalid stage is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('4. Public careers (no authentication)');
    // Confirm the endpoint really is public: fetch it with NO Authorization header.
    r = await pub('GET', '/api/public/careers');
    ok('Public careers reachable without auth', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const careersBefore = r.body.length;
    ok('Careers lists the open requisition', r.body.some((x) => x.reference === 'JR-0001'), JSON.stringify(r.body.map((x) => x.reference)));
    ok('Careers does not leak internal ids', r.body.every((x) => x.id === undefined));

    // ---------------------------------------------------------------------
    section('5. Public apply (no authentication)');
    r = await pub('POST', '/api/public/apply', { requisitionId: jr.id, firstName: 'Casey', lastName: 'Nguyen', email: 'casey.nguyen@example.com', phone: '0400 111 222', rightToWork: 'citizen', coverNote: 'Keen to join the payroll team.' });
    ok('Apply without auth succeeds', (r.status === 200 || r.status === 201) && /^APP-/.test(r.body?.reference || ''), `status ${r.status} ${r.raw}`);
    r = await api('GET', `/api/recruitment/requisitions/${jr.id}`);
    ok('Application count increased to 4', (r.body?.applications || []).length === 4, `got ${r.body?.applications?.length}`);
    // apply missing required fields is rejected
    r = await pub('POST', '/api/public/apply', { requisitionId: jr.id, firstName: 'NoEmail' });
    ok('Apply without a name/email is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('6. Onboarding cases');
    r = await api('GET', '/api/recruitment/onboarding');
    ok('Onboarding list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const jordan = (r.body || []).find((c) => c.employeeNumber === 'E0600' || (c.employeeName || '').includes('Jordan Ellis'));
    ok('Jordan Ellis case present', !!jordan, JSON.stringify((r.body || []).map((c) => c.employeeName)));
    ok('Jordan Ellis case has 11 tasks', Number(jordan?.totalTasks) === 11, `got ${jordan?.totalTasks}`);
    ok('Jordan Ellis case reports a percent', typeof jordan?.percent === 'number', `got ${jordan?.percent}`);

    // ---------------------------------------------------------------------
    section('7. Onboarding checklist + mark a task done');
    r = await api('GET', `/api/recruitment/onboarding/${jordan.id}`);
    ok('Onboarding case detail ok', r.status === 200, `status ${r.status}`);
    ok('Tasks grouped into three phases', !!r.body?.phases && 'before' in r.body.phases && 'day_one' in r.body.phases && 'first_week' in r.body.phases);
    const doneBefore = r.body.doneTasks;
    const todo = (r.body.tasks || []).find((t) => t.status !== 'done');
    ok('Has an outstanding task to complete', !!todo);
    r = await api('POST', `/api/recruitment/onboarding/tasks/${todo.id}`, { status: 'done' });
    ok('Mark task done ok', (r.status === 200 || r.status === 201) && r.body?.status === 'done', `status ${r.status}`);
    r = await api('GET', `/api/recruitment/onboarding/${jordan.id}`);
    ok('Done count incremented', r.body?.doneTasks === doneBefore + 1, `was ${doneBefore}, now ${r.body?.doneTasks}`);
    const completed = (await tdb.query(`SELECT completed_at FROM property.onboarding_task WHERE id=$1`, [todo.id])).rows[0];
    ok('completed_at is stamped when done', !!completed?.completed_at);

    // ---------------------------------------------------------------------
    section('7b. Create/edit a requisition and add a candidate internally');
    r = await api('POST', '/api/recruitment/requisitions', { title: 'Records Officer', grade: 'Grade 6', employmentType: 'permanent', status: 'open', summary: 'Manages council records.' });
    ok('Create requisition ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const reqId = r.body.id;
    r = await api('POST', '/api/recruitment/requisitions', { id: reqId, title: 'Senior Records Officer', grade: 'Grade 7', employmentType: 'permanent', status: 'open' });
    ok('Edit requisition ok', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', `/api/recruitment/requisitions/${reqId}`);
    ok('Edit persisted the new title', r.body?.title === 'Senior Records Officer', r.body?.title);
    r = await api('POST', '/api/recruitment/applications', { requisitionId: reqId, firstName: 'Alex', lastName: 'Rivera', email: 'alex@example.com', stage: 'screening' });
    ok('Add a candidate internally ok', (r.status === 200 || r.status === 201) && r.body?.reference, `status ${r.status}`);
    r = await api('GET', `/api/recruitment/requisitions/${reqId}`);
    ok('Candidate appears in the pipeline', (r.body?.applications || []).some((a) => a.name === 'Alex Rivera'));
    r = await api('POST', '/api/recruitment/applications', { requisitionId: reqId, firstName: '', lastName: '' });
    ok('Candidate without a name is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7c. Start onboarding for a hire (from templates)');
    const hire = (await tdb.query(`SELECT id FROM property.employee WHERE status='active' AND position_id IS NOT NULL ORDER BY employee_number DESC LIMIT 1`)).rows[0].id;
    r = await api('POST', '/api/recruitment/onboarding', { employeeId: hire, startsOn: '2026-09-01' });
    ok('Start onboarding ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    ok('Seeds tasks from templates', Number(r.body?.tasks) >= 1, `got ${r.body?.tasks}`);
    r = await api('POST', '/api/recruitment/onboarding', { employeeId: hire });
    ok('Duplicate active onboarding is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7d. Start onboarding for a NEW starter (create the employee inline)');
    const before = (await tdb.query(`SELECT count(*)::int n FROM property.employee`)).rows[0].n;
    const pos = (await tdb.query(`SELECT id FROM property.position LIMIT 1`)).rows[0].id;
    r = await api('POST', '/api/recruitment/onboarding', { startsOn: '2026-10-06', newStarter: { firstName: 'Priya', lastName: 'Nair', email: 'priya.nair@demo.nsw.gov.au', phone: '02 6770 0000', positionId: pos } });
    ok('New-starter onboarding ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    ok('Seeds the checklist for the new starter', Number(r.body?.tasks) >= 1, `got ${r.body?.tasks}`);
    const after = (await tdb.query(`SELECT count(*)::int n FROM property.employee`)).rows[0].n;
    ok('A new employee record was created', after === before + 1, `${before} → ${after}`);
    const created = (await tdb.query(`SELECT employee_number, first_name, last_name, position_id, start_date::text AS sd FROM property.employee WHERE first_name='Priya' AND last_name='Nair'`)).rows[0];
    ok('New starter auto-numbered (E####)', /^E\d{4}$/.test(created.employee_number), created.employee_number);
    ok('New starter linked to the chosen position', created.position_id === pos);
    ok('New starter start date recorded', created.sd === '2026-10-06', `got ${created.sd}`);
    ok('The onboarding case is linked to the new employee',
      (await tdb.query(`SELECT e.first_name FROM property.onboarding_case oc JOIN property.employee e ON e.id=oc.employee_id WHERE oc.id=$1`, [r.body.id])).rows[0].first_name === 'Priya');
    // a custom employee number is honoured, and clashes are rejected
    r = await api('POST', '/api/recruitment/onboarding', { newStarter: { firstName: 'Sam', lastName: 'Doyle', employeeNumber: 'E9001' } });
    ok('Custom employee number honoured', r.status < 400 && (await tdb.query(`SELECT 1 FROM property.employee WHERE employee_number='E9001'`)).rowCount === 1, `status ${r.status}`);
    r = await api('POST', '/api/recruitment/onboarding', { newStarter: { firstName: 'Clash', lastName: 'Number', employeeNumber: 'E9001' } });
    ok('Duplicate employee number rejected', r.status === 400, `status ${r.status}`);
    // name is required
    r = await api('POST', '/api/recruitment/onboarding', { newStarter: { firstName: '', lastName: '' } });
    ok('New starter without a name is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7e. Offer and contract letters, and the new starter giving their own details (WP09.02)');
    const alexApp = (await tdb.query(`SELECT ap.id FROM property.application ap JOIN property.applicant p ON p.id=ap.applicant_id WHERE p.first_name='Alex' AND p.last_name='Rivera'`)).rows[0].id;
    await tdb.query(`UPDATE property.job_requisition SET salary_min=80000, salary_max=90000 WHERE id=$1`, [reqId]);
    const tpls = (await api('GET', '/api/recruitment/letter-templates')).body || [];
    const offerT = tpls.find((t) => t.kind === 'offer'), contractT = tpls.find((t) => t.kind === 'contract');
    ok('An offer and a contract template are there to start from', !!offerT && !!contractT);
    r = await api('POST', '/api/recruitment/letter-templates', { kind: 'offer', name: 'Bad', subject: 'x', body: 'Dear {{nickname}}' });
    ok('A template with a field a letter cannot fill is refused, naming it', r.status === 400 && /nickname/.test(r.body?.message || ''));
    r = await api('POST', `/api/recruitment/applications/${alexApp}/letters`, { templateId: offerT.id, offeredSalary: 95000, startDate: '2026-12-01' });
    ok('An offer above the top of the requisition\'s range is refused', r.status === 400, r.body?.message);
    r = await api('POST', `/api/recruitment/applications/${alexApp}/letters`, { templateId: offerT.id, offeredSalary: 86500, startDate: '2026-12-01' });
    ok('An offer letter is generated from the template for the application', (r.status === 200 || r.status === 201) && /^HRL/.test(r.body?.letterNumber || '') && /Senior Records Officer/.test(r.body?.subject || ''), JSON.stringify(r.body));
    const letterId = r.body.id;
    const body = (await tdb.query(`SELECT body FROM property.hr_letter WHERE id=$1`, [letterId])).rows[0].body;
    ok('…with the fields filled: name, position, salary and start date', /Dear Alex/.test(body) && /\$86,500/.test(body) && /01\/12\/2026/.test(body) && !/\{\{/.test(body));
    ok('…and the application moves to the offer stage', (await tdb.query(`SELECT stage FROM property.application WHERE id=$1`, [alexApp])).rows[0].stage === 'offer');
    const printed = await fetch(BASE + `/api/recruitment/letters/${letterId}/print`, { headers: H });
    ok('The letter prints', printed.status === 200 && /Dear Alex/.test(await printed.text()));
    r = await api('POST', `/api/recruitment/letters/${letterId}/send`, {});
    ok('It is emailed to the candidate (a test environment holds it back) with the letter attached', r.status < 300 && r.body?.to === 'alex@example.com', JSON.stringify(r.body));
    r = await api('POST', `/api/recruitment/letters/${letterId}/response`, { response: 'accepted' });
    ok('The candidate\'s answer is recorded', r.status < 300 && (await api('GET', `/api/recruitment/applications/${alexApp}/letters`)).body[0].response === 'accepted');
    ok('…once', (await api('POST', `/api/recruitment/letters/${letterId}/response`, { response: 'declined' })).status === 400);
    r = await api('POST', `/api/recruitment/applications/${alexApp}/letters`, { templateId: contractT.id, offeredSalary: 86500, startDate: '2026-12-01' });
    ok('A contract letter is generated the same way', (r.status === 200 || r.status === 201) && /Contract of employment/.test(r.body?.subject || ''));

    const priyaCase = (await tdb.query(`SELECT oc.id, oc.employee_id FROM property.onboarding_case oc JOIN property.employee e ON e.id=oc.employee_id WHERE e.first_name='Priya' AND e.last_name='Nair'`)).rows[0];
    r = await api('POST', `/api/recruitment/onboarding/${priyaCase.id}/new-starter-invite`, {});
    ok('The new starter is sent a link to give their own details', r.status < 300 && /\/api\/public\/new-starter\/nsd\./.test(r.body?.link || '') && r.body?.to === 'priya.nair@demo.nsw.gov.au', JSON.stringify(r.body));
    const token = String(r.body.link).split('/api/public/new-starter/')[1];
    const formGet = await fetch(BASE + `/api/public/new-starter/${token}`, { headers: { 'X-Council-Code': 'DEMO' } });
    const formHtml = await formGet.text();
    ok('The link opens a plain form with no sign-in', formGet.status === 200 && /Tax file number/.test(formHtml) && /BSB/.test(formHtml));
    const post = (fields) => fetch(BASE + `/api/public/new-starter/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }).then((x) => x.text());
    const good = { tfn: '123 456 782', residency: 'resident', claimsTaxFreeThreshold: 'yes', hasStudyDebt: 'no', superChoice: 'own', superFundName: 'Test Super', superFundUsi: 'TST0001AU', superMemberNumber: 'M123', bankBsb: '062-000', bankAccountNumber: '12345678', bankAccountName: 'P Nair', emergencyName: 'R Nair', emergencyPhone: '0400 111 222' };
    let page = await post({ ...good, tfn: '123456789' });
    ok('A tax file number that fails the ATO check is refused, and what was typed is kept on the form', /not a valid one/.test(page) && /Test Super/.test(page));
    page = await post({ ...good, bankBsb: '06200' });
    ok('A BSB that is not six digits is refused', /six digits/.test(page));
    page = await post(good);
    ok('The new starter sends their details', /Thank you/.test(page));
    ok('…and the link does not work a second time', /no longer valid/.test(await fetch(BASE + `/api/public/new-starter/${token}`).then((x) => x.text())));
    const emp0 = (await tdb.query(`SELECT tfn, bank_account_number FROM property.employee WHERE id=$1`, [priyaCase.employee_id])).rows[0];
    ok('Nothing reaches the employee record until payroll applies it', !emp0.tfn && !emp0.bank_account_number);
    const seen = (await api('GET', `/api/recruitment/onboarding/${priyaCase.id}/new-starter`)).body;
    ok('Payroll sees what was given, with the tax file number and account number only in part', seen?.status === 'submitted' && seen.tfn === '•••782' && seen.bankAccount === '•••678' && seen.bankBsb === '062-000' && seen.superFundUsi === 'TST0001AU', JSON.stringify(seen));
    r = await api('POST', `/api/recruitment/onboarding/${priyaCase.id}/new-starter/apply`, {});
    ok('Payroll applies it to the employee record, with the tax scale from the declaration', r.status < 300 && r.body?.taxScale === 2, JSON.stringify(r.body));
    const emp1 = (await tdb.query(`SELECT tfn, tax_scale, bank_bsb, bank_account_number, super_fund_usi FROM property.employee WHERE id=$1`, [priyaCase.employee_id])).rows[0];
    ok('…the tax file number, bank account and super fund are on the record', emp1.tfn === '123456782' && emp1.tax_scale === 2 && emp1.bank_bsb === '062-000' && emp1.bank_account_number === '12345678' && emp1.super_fund_usi === 'TST0001AU');
    ok('…and it cannot be applied twice', (await api('POST', `/api/recruitment/onboarding/${priyaCase.id}/new-starter/apply`, {})).status === 400);
    ok('A forged link is refused', /no longer valid/.test(await fetch(BASE + `/api/public/new-starter/${token.slice(0, -3)}abc`).then((x) => x.text())));

    // ---------------------------------------------------------------------
    section('8. Permission gating (staff endpoints)');
    const noAuth = await fetch(BASE + '/api/recruitment/requisitions', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Requisitions require authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  RECRUITMENT & ONBOARDING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Recruitment & onboarding works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
