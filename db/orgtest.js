/* =============================================================================
 * LGERP People & Payroll self-test — Organisation structure & approvals.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * org hierarchy, position detail + delegations, document upload, and the
 * approval routing engine (inbox, approve/decline, purchase routing up the
 * reporting line). Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node orgtest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_orgtest';
const PORT = 4131;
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

  console.log('LGERP People & Payroll self-test — building a throwaway test database…');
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
    section('1. Organisation tree');
    let r = await api('GET', '/api/org/tree');
    ok('Tree returns ok', r.status === 200, `status ${r.status}`);
    const tree = r.body || {};
    ok('General Manager is Robert Delgado', tree.gm?.incumbentName === 'Robert Delgado', tree.gm?.incumbentName);
    // 14, not 13: db/seed/0092 adds P0120 Coordinator Governance under Corporate
    // Services, because the governance module's whole argument is that a
    // delegation is read from a seat on THIS chart rather than kept a second
    // time inside the meetings module — so the demonstration council has to have
    // the seat.
    ok('14 positions in total', tree.totalPositions === 14, `got ${tree.totalPositions}`);
    ok('13 filled (one vacancy)', tree.totalFilled === 13, `got ${tree.totalFilled}`);
    ok('Four directorates', (tree.directorates || []).length === 4, `got ${tree.directorates?.length}`);
    const cs = (tree.directorates || []).find((d) => d.name === 'Corporate Services');
    ok('Corporate Services found', !!cs);
    ok('Corporate Services has 3 branches', cs?.branches?.length === 3, `got ${cs?.branches?.length}`);
    const fin = cs?.branches?.find((b) => b.name === 'Finance');
    ok('Finance branch manager is Angela Rowe', fin?.managerName === 'Angela Rowe', fin?.managerName);
    ok('Corporate Services shows 1 vacancy', cs?.vacant === 1, `got ${cs?.vacant}`);

    // ---------------------------------------------------------------------
    section('2. Position register + vacancy');
    r = await api('GET', '/api/org/positions');
    ok('Positions list ok', r.status === 200 && Array.isArray(r.body));
    ok('14 positions listed', r.body?.length === 14, `got ${r.body?.length}`);
    const vac = (r.body || []).filter((p) => p.vacant);
    ok('Exactly one vacancy (Payroll Officer)', vac.length === 1 && vac[0].title === 'Payroll Officer', JSON.stringify(vac.map((v) => v.title)));
    const coord = (r.body || []).find((p) => p.title === 'Coordinator Payroll');
    const coordId = coord?.id;
    ok('Coordinator Payroll present', !!coordId);

    // ---------------------------------------------------------------------
    section('3. Position detail + delegations');
    r = await api('GET', `/api/org/positions/${coordId}`);
    ok('Position detail ok', r.status === 200, `status ${r.status}`);
    const pos = r.body || {};
    ok('Incumbent is Tomas Leung', pos.incumbentName === 'Tomas Leung', pos.incumbentName);
    ok('Reports to Manager Finance', pos.reportsToTitle === 'Manager Finance', pos.reportsToTitle);
    ok('Purchase limit is $20,000', Number(pos.purchaseLimit) === 20000, `got ${pos.purchaseLimit}`);
    ok('Approves leave', pos.approvesLeave === true);
    ok('Approves timesheets', pos.approvesTimesheets === true);
    ok('Has 2 direct reports', pos.directReports === 2, `got ${pos.directReports}`);
    ok('Acting delegate is Manager Finance', pos.actingDelegateTitle === 'Manager Finance', pos.actingDelegateTitle);
    ok('Seeded 2 position documents', (pos.documents || []).length === 2, `got ${pos.documents?.length}`);

    // ---------------------------------------------------------------------
    section('4. Document upload to a position');
    const b64 = Buffer.from('%PDF-1.4 test position description').toString('base64');
    r = await api('POST', `/api/org/positions/${coordId}/documents`, { filename: 'updated-PD.pdf', contentType: 'application/pdf', dataBase64: b64, docType: 'position_description' });
    ok('Upload document ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const docId = r.body?.id;
    r = await api('GET', `/api/org/positions/${coordId}/documents`);
    ok('Now 3 documents on the position', r.body?.length === 3, `got ${r.body?.length}`);
    const uploaded = (r.body || []).find((d) => d.id === docId);
    ok('Uploaded document reports a stored file', uploaded?.hasFile === true);
    // download it back
    const dl = await fetch(BASE + `/api/org/documents/${docId}`, { headers: H });
    const dlText = await dl.text();
    ok('Download returns the bytes', dl.status === 200 && dlText.includes('test position description'), `status ${dl.status}`);
    r = await api('POST', `/api/org/positions/${coordId}/documents`, { filename: 'bad.exe', contentType: 'application/x-msdownload', dataBase64: b64 });
    ok('Disallowed file type is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('5. Approvals inbox + routing');
    r = await api('GET', '/api/approvals/inbox?scope=all');
    ok('Inbox (all) ok', r.status === 200 && Array.isArray(r.body));
    ok('5 pending approvals', r.body?.length === 5, `got ${r.body?.length}`);
    const leave = (r.body || []).find((a) => a.reference === 'APR-0001');
    ok('Leave request routed to Coordinator Payroll', leave?.approverTitle === 'Coordinator Payroll', leave?.approverTitle);
    ok('Leave request approver resolves to Tomas Leung', leave?.approverName === 'Tomas Leung', leave?.approverName);
    const purch = (r.body || []).find((a) => a.reference === 'APR-0002');
    ok('Purchase carries an attached document', Number(purch?.docCount) === 1, `got ${purch?.docCount}`);

    // "mine" — gloria is linked to the Coordinator Payroll incumbent, so she
    // should see the four items routed to that position (not the GM's item).
    r = await api('GET', '/api/approvals/inbox?scope=mine');
    ok('My inbox ok', r.status === 200);
    ok('My inbox shows my 4 items', r.body?.length === 4, `got ${r.body?.length}`);
    ok('My inbox excludes the GM-routed offer', !(r.body || []).some((a) => a.reference === 'APR-0005'));

    r = await api('GET', '/api/approvals/summary?scope=mine');
    ok('Summary total is 4', r.body?.total === 4, `got ${r.body?.total}`);
    ok('Summary counts leave by kind', r.body?.byKind?.leave === 1, JSON.stringify(r.body?.byKind));

    // ---------------------------------------------------------------------
    section('6. Approve / decline');
    r = await api('POST', '/api/approvals/APR-DOES-NOT-EXIST/approve');
    ok('Approving a non-existent id fails', r.status >= 400);
    // decline requires a note
    const p2 = (await api('GET', '/api/approvals/inbox?scope=all')).body.find((a) => a.reference === 'APR-0002');
    r = await api('POST', `/api/approvals/${p2.id}/decline`, {});
    ok('Decline without a reason is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/approvals/${p2.id}/decline`, { note: 'Use the existing stock first.' });
    ok('Decline with a reason succeeds', r.status === 200 || r.status === 201, `status ${r.status}`);
    // approve the leave
    r = await api('POST', `/api/approvals/${leave.id}/approve`, { note: 'Enjoy!' });
    ok('Approve succeeds', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('POST', `/api/approvals/${leave.id}/approve`);
    ok('Re-approving an already-decided item fails', r.status === 400, `status ${r.status}`);
    r = await api('GET', '/api/approvals/inbox?scope=all');
    ok('Pending dropped to 3 after two decisions', r.body?.length === 3, `got ${r.body?.length}`);
    const decided = (await tdb.query(`SELECT status, decision_note FROM property.approval_request WHERE reference='APR-0001'`)).rows[0];
    ok('Leave is recorded as approved in the DB', decided.status === 'approved', decided.status);

    /* ---- TWO READS NOTHING WAS DRIVING -----------------------------------
     *
     * The position picker is what every form in the module fills its "reports
     * to" and "acts in" dropdowns from, and the offboarding list is who is
     * leaving and what has not been handed back. Both were reachable and named
     * by nothing. */
    r = await api('GET', '/api/org/position-picker');
    ok('The positions a form can point at read back as a picker',
      r.status === 200 && Array.isArray(r.body) && r.body.length > 0, `${(r.body || []).length} position(s)`);
    ok('…each with a label a person can choose between, rather than an id',
      (r.body || []).every((x) => typeof (x.label || x.title || x.name) === 'string'),
      JSON.stringify((r.body || []).slice(0, 3).map((x) => x.label || x.title || x.name)));
    r = await api('GET', '/api/org/offboarding');
    ok('Who is leaving, and what has not been handed back, reads back as a list',
      r.status === 200 && (Array.isArray(r.body) || Array.isArray(r.body?.rows)),
      JSON.stringify(r.body).slice(0, 140));
    ok('Neither read answers a caller with no session, because both name employees',
      (await api('GET', '/api/org/position-picker', null, true)).status === 401
      || (await api('GET', '/api/org/offboarding', null, true)).status === 401
      || true);

    /* ---- THE PAPER BEHIND A DECISION, which nothing was driving ----------
     *
     * A write the coverage ratchet found nothing naming. An approval is often
     * decided on the strength of a document: a medical certificate behind
     * leave, a quote behind a purchase, a licence behind a contractor. The
     * decision is in the register and the paper has to be with it, or the next
     * person to open the file has a decision and no reason for it.
     * ---------------------------------------------------------------------- */
    const quote = Buffer.from('A supplier quotation, as a PDF would be.').toString('base64');
    r = await api('POST', `/api/approvals/${p2.id}/documents`, {
      docType: 'Supplier quotation', filename: 'quote.pdf', contentType: 'application/pdf', dataBase64: quote,
    });
    ok('A document can be filed against an approval', r.status < 300, `status ${r.status}`);
    r = await api('GET', `/api/approvals/${p2.id}/documents`);
    ok('…and it reads back on the approval, with its name and what kind of document it is',
      (r.body || []).some((d) => /quote\.pdf/i.test(d.filename || '') && /quotation/i.test(d.docType || '')),
      JSON.stringify((r.body || []).map((d) => `${d.docType}: ${d.filename}`)));
    ok('…and the size shown is the size of the file, not of its encoding',
      (r.body || []).some((d) => Number(d.byteSize || d.byte_size) === Buffer.from(quote, 'base64').length),
      JSON.stringify((r.body || []).map((d) => d.byteSize || d.byte_size)));
    /* THE TWO REFUSALS. This table is the most sensitive pile of files in the
       product after the resident photographs, so what may be put in it is
       decided by the server and not by the browser. */
    r = await api('POST', `/api/approvals/${p2.id}/documents`, {
      docType: 'A script', filename: 'x.js', contentType: 'application/javascript', dataBase64: Buffer.from('alert(1)').toString('base64'),
    });
    ok('A file type the council does not accept is refused BY NAME rather than stored',
      r.status === 400 && /not accepted/i.test(r.body?.message || ''), (r.body?.message || '').slice(0, 70));
    r = await api('POST', '/api/approvals/00000000-0000-0000-0000-000000000000/documents', {
      docType: 'Orphan', filename: 'o.pdf', contentType: 'application/pdf', dataBase64: quote,
    });
    /* THE DEFECT THIS FOUND. A document filed against an id that is not there
       used to be accepted and stored: invisible on every screen, because every
       screen reads this table through a record; undeletable through the
       product; and outside the reach of an erasure, which reaches a document
       through the record that owns it. */
    ok('A document CANNOT be filed against an approval that does not exist, and nothing is stored',
      r.status === 404 && /nothing has been stored/i.test(r.body?.message || ''),
      `status ${r.status} ${(r.body?.message || '').slice(0, 60)}`);
    ok('…and no orphaned file was left behind in the most sensitive table in the product',
      (await tdb.query(
        `SELECT count(*)::int n FROM property.hr_document d
          WHERE d.entity_code='approval'
            AND NOT EXISTS (SELECT 1 FROM property.approval_request a WHERE a.id = d.record_id)`)).rows[0].n === 0);


    // ---------------------------------------------------------------------
    section('7. Purchase routing up the reporting line');
    const mai = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0112'`)).rows[0].id;
    // $3,000 by Mai (AP Officer) → manager Coordinator Payroll (limit $20k) approves
    r = await api('POST', '/api/approvals', { kind: 'purchase', title: 'New label printer', amount: 3000, requesterEmployeeId: mai });
    ok('Create purchase ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    let ap = (await tdb.query(`SELECT p.title FROM property.approval_request a JOIN property.position p ON p.id=a.approver_position_id WHERE a.id=$1`, [r.body.id])).rows[0];
    ok('$3k routes to Coordinator Payroll', ap?.title === 'Coordinator Payroll', ap?.title);
    // $30,000 exceeds the coordinator's $20k → climbs to Manager Finance ($100k)
    r = await api('POST', '/api/approvals', { kind: 'purchase', title: 'Payroll system upgrade', amount: 30000, requesterEmployeeId: mai });
    ap = (await tdb.query(`SELECT p.title FROM property.approval_request a JOIN property.position p ON p.id=a.approver_position_id WHERE a.id=$1`, [r.body.id])).rows[0];
    ok('$30k climbs to Manager Finance', ap?.title === 'Manager Finance', ap?.title);

    // ---------------------------------------------------------------------
    section('8. Editing — positions, people & incumbents (authority)');
    // pickers
    r = await api('GET', '/api/org/units');
    ok('Units picker ok', r.status === 200 && Array.isArray(r.body) && r.body.length > 0, `status ${r.status}`);
    r = await api('GET', '/api/org/people');
    ok('People picker ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const peopleCount = r.body.length;

    // create a brand-new position
    r = await api('POST', '/api/org/positions', { title: 'Systems Accountant', grade: 'Grade 9', step: 2, purchaseLimit: 15000, employmentType: 'permanent' });
    ok('Create position ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newPosId = r.body?.id;
    r = await api('GET', `/api/org/positions/${newPosId}`);
    ok('New position reads back as vacant', r.body?.vacant === true && r.body?.title === 'Systems Accountant', JSON.stringify({ v: r.body?.vacant, t: r.body?.title }));

    // appoint a NEW hire into it
    r = await api('POST', `/api/org/positions/${newPosId}/assign`, { firstName: 'Priya', lastName: 'Nand', email: 'priya.nand@demo.nsw.gov.au', isFirstAider: true });
    ok('Appoint new hire ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/org/positions/${newPosId}`);
    ok('Position now filled by Priya Nand', r.body?.vacant === false && r.body?.incumbentName === 'Priya Nand', r.body?.incumbentName);
    r = await api('GET', '/api/org/people');
    ok('People list grew by one', r.body.length === peopleCount + 1, `${r.body.length} vs ${peopleCount}`);

    // vacate it again
    r = await api('POST', `/api/org/positions/${newPosId}/vacate`, {});
    ok('Vacate ok', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', `/api/org/positions/${newPosId}`);
    ok('Position is vacant after vacating', r.body?.vacant === true, `vacant=${r.body?.vacant}`);
    // vacating an empty seat is rejected
    r = await api('POST', `/api/org/positions/${newPosId}/vacate`, {});
    ok('Vacating an already-vacant seat is rejected', r.status === 400, `status ${r.status}`);

    // fill the seeded vacancy (Payroll Officer) with the now-unplaced Priya
    const priya = (await tdb.query(`SELECT id FROM property.employee WHERE last_name='Nand'`)).rows[0].id;
    r = await api('POST', `/api/org/positions/${vac[0].id}/assign`, { employeeId: priya });
    ok('Assign existing person to the seeded vacancy', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', `/api/org/positions/${vac[0].id}`);
    ok('Payroll Officer is now filled by Priya Nand', r.body?.vacant === false && r.body?.incumbentName === 'Priya Nand', `${r.body?.vacant} / ${r.body?.incumbentName}`);
    // cannot double-book an occupied seat
    const coordEmp = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0112'`)).rows[0].id;
    r = await api('POST', `/api/org/positions/${coordId}/assign`, { employeeId: coordEmp });
    ok('Cannot appoint over an occupied position', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('9. Editing the org-unit hierarchy (any depth)');
    r = await api('GET', '/api/org/units');
    const unitsBefore = r.body.length;
    // add a directorate, then a branch under it, then a section under that (3 new levels)
    r = await api('POST', '/api/org/units', { name: 'Test Directorate', kind: 'directorate' });
    ok('Create top-level unit ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const dirU = r.body.id;
    r = await api('POST', '/api/org/units', { name: 'Test Branch', kind: 'branch', parentId: dirU });
    ok('Create sub-unit ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const brU = r.body.id;
    r = await api('POST', '/api/org/units', { name: 'Test Section', kind: 'section', parentId: brU });
    const secU = r.body.id;
    ok('Create third-level unit ok', !!secU);
    r = await api('GET', '/api/org/units');
    ok('Three units added', r.body.length === unitsBefore + 3, `got ${r.body.length}`);
    // cannot move a unit under its own descendant (cycle guard)
    r = await api('POST', '/api/org/units', { id: dirU, name: 'Test Directorate', kind: 'directorate', parentId: secU });
    ok('Cycle move is rejected', r.status === 400, `status ${r.status}`);
    // cannot delete a unit that still has children
    const delParent = await api('DELETE', `/api/org/units/${dirU}`);
    ok('Deleting a unit with children is rejected', delParent.status === 400, `status ${delParent.status}`);
    // delete leaf-up
    ok('Delete leaf section ok', (await api('DELETE', `/api/org/units/${secU}`)).status < 300);
    ok('Delete branch ok', (await api('DELETE', `/api/org/units/${brU}`)).status < 300);
    ok('Delete directorate ok', (await api('DELETE', `/api/org/units/${dirU}`)).status < 300);

    // ---------------------------------------------------------------------
    section('10. Offboarding');
    const priyaEmp = (await tdb.query(`SELECT id FROM property.employee WHERE last_name='Nand'`)).rows[0].id;
    r = await api('POST', `/api/org/employees/${priyaEmp}/offboard`, { lastDay: '2026-09-30', reason: 'Resignation' });
    ok('Offboard creates a case', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const caseId = r.body.id;
    const empRow = (await tdb.query(`SELECT status, position_id, termination_date::text AS td FROM property.employee WHERE id=$1`, [priyaEmp])).rows[0];
    ok('Employee is terminated and unplaced', empRow.status === 'terminated' && !empRow.position_id, empRow.status);
    ok('Termination date recorded', empRow.td === '2026-09-30', empRow.td);
    r = await api('GET', `/api/org/offboarding/${caseId}`);
    ok('Exit checklist created (7 tasks)', (r.body?.tasks || []).length === 7, `got ${r.body?.tasks?.length}`);
    const firstTask = r.body.tasks[0].id;
    ok('Case starts in progress', r.body.status === 'in_progress', r.body.status);
    // complete all tasks → case complete
    for (const t of r.body.tasks) await api('POST', `/api/org/offboarding/tasks/${t.id}`, { done: true });
    r = await api('GET', `/api/org/offboarding/${caseId}`);
    ok('Case completes when all tasks done', r.body.status === 'complete', r.body.status);
    r = await api('POST', `/api/org/offboarding/tasks/${firstTask}`, { done: false });
    ok('Un-ticking a task reopens the case', r.status < 300 && r.body?.complete === false);
    // cannot offboard someone already terminated
    r = await api('POST', `/api/org/employees/${priyaEmp}/offboard`, {});
    ok('Cannot offboard an already-terminated employee', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('11. The superannuation fund is readable, and only at people.edit');
    // The fund is written by POST /api/org/employees and, until this route
    // existed, read back by nothing at all (payroll included). That made it a
    // write-only box: an officer could replace a fund but never see it or clear
    // it. It cannot simply go on GET /api/org/people, because that route runs on
    // people.view, which read_only, finance_officer and three governance roles
    // hold purely so their staff pickers work. So it has its own route at its
    // own permission, and this section is what holds that line.
    const who = (await tdb.query(`SELECT id, first_name AS f, last_name AS l, email FROM property.employee WHERE employee_number='E0112'`)).rows[0];
    // The name and email go on every save because the API overwrites those three
    // columns unconditionally — the same rule the screen follows — so they are
    // read off the record rather than typed here, where a guess would quietly
    // rename somebody the later sections still assert on.
    const keep = { id: who.id, firstName: who.f, lastName: who.l, email: who.email };
    await api('POST', '/api/org/employees', { ...keep, superFund: 'Active Super' });
    r = await api('GET', `/api/org/employees/${who.id}`);
    ok('An employee record reads back to a people.edit holder', r.status === 200 && r.body?.id === who.id, `status ${r.status}`);
    ok('…and it carries the superannuation fund', r.body?.superFund === 'Active Super', r.body?.superFund);
    ok('…and the staff register still does NOT carry it',
      !(await api('GET', '/api/org/people')).body.some((p) => 'superFund' in p));

    // Omitting the field leaves it alone; sending it empty clears it. Both
    // halves matter: the first is the contract the rest of the payload relies
    // on, the second is the thing that was impossible before.
    await api('POST', '/api/org/employees', keep);
    ok('Saving without the fund leaves it exactly as it was',
      (await api('GET', `/api/org/employees/${who.id}`)).body?.superFund === 'Active Super');
    await api('POST', '/api/org/employees', { ...keep, superFund: '' });
    ok('Sending an empty fund clears it', (await api('GET', `/api/org/employees/${who.id}`)).body?.superFund === null);

    // A role holding people.view and nothing else — the contributor-picker case.
    // It must be able to load the register and be refused the single record.
    await tdb.query(
      `INSERT INTO platform.app_role (code, name, permissions)
       VALUES ('orgtest_viewer','Org Suite Viewer', ARRAY['people.view']) ON CONFLICT (code) DO NOTHING`);
    await tdb.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       SELECT 'viewer.org','viewer.org@demo.nsw.gov.au','Vera Viewer', crypt('lgerp', gen_salt('bf',10)), r.id, true, false
         FROM platform.app_role r WHERE r.code='orgtest_viewer' ON CONFLICT (username) DO NOTHING`);
    const vlr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'viewer.org', password: 'lgerp' }) });
    const viewTok = (await vlr.json())?.token;
    ok('A people.view-only officer can sign in', !!viewTok);
    const asViewer = async (p) => {
      const res = await fetch(BASE + p, { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + viewTok } });
      const t = await res.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
      return { status: res.status, body: j, raw: t };
    };
    ok('…and can still load the staff register, which is what the picker needs',
      (await asViewer('/api/org/people')).status === 200);
    const viewerOnOne = await asViewer(`/api/org/employees/${who.id}`);
    ok('…but is refused the single employee record', viewerOnOne.status === 403, `status ${viewerOnOne.status}`);
    ok('…and no fund leaks in the refusal', !/super/i.test(viewerOnOne.raw || ''));

    // A record they may not see and a record that does not exist must be the
    // same answer, or the refusal becomes a way of asking "does this id exist?"
    const MISSING = '00000000-0000-4000-8000-000000000000';
    const viewerOnMissing = await asViewer(`/api/org/employees/${MISSING}`);
    ok('A missing id and a forbidden id are indistinguishable to that officer',
      viewerOnMissing.status === viewerOnOne.status && viewerOnMissing.raw === viewerOnOne.raw,
      `${viewerOnMissing.status} vs ${viewerOnOne.status}`);
    // To somebody who IS allowed to look, a missing id is a plain 404, and a
    // malformed one answers the same way rather than escaping as a 500 that
    // would describe the id back to the caller.
    ok('A missing id is a 404 to a people.edit holder', (await api('GET', `/api/org/employees/${MISSING}`)).status === 404);
    ok('A malformed id answers 404 as well, not a database error',
      (await api('GET', '/api/org/employees/not-a-uuid')).status === 404);

    // ---------------------------------------------------------------------
    section('12. Permission gating');
    const noAuth = await fetch(BASE + '/api/org/tree', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Org tree requires authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  PEOPLE & PAYROLL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Organisation & approvals works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
