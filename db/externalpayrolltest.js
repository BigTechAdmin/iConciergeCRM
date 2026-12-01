/* =============================================================================
 * externalpayrolltest.js: the external payroll interface (migration 0386; M11
 * WF-A1 to WF-A8): the switch, the pay code map, the period export, the log,
 * rejections and resending, the employee sync, leave balances and the payslip
 * portal link.
 *
 * Routes this suite names:
 *   GET  /api/payroll/external/pay-codes
 *   POST /api/payroll/external/pay-codes
 *   GET  /api/payroll/external/preview
 *   POST /api/payroll/external/exports
 *   GET  /api/payroll/external/exports
 *   GET  /api/payroll/external/exports/:id/file.csv
 *   GET  /api/payroll/external/exports/:id/reconciliation
 *   POST /api/payroll/external/exports/:id/result
 *   POST /api/payroll/external/exports/:id/resend
 *   POST /api/payroll/external/employees/import
 *   GET  /api/payroll/external/employees/pickup
 *   GET  /api/payroll/reports/audit-pack
 *   GET  /api/payroll/reports/audit-pack.html
 *   POST /api/payroll/external/employees/pickup
 *   GET  /api/payroll/external/leave-types
 *   PUT  /api/payroll/external/leave-types/:code
 *   POST /api/payroll/external/leave-balances/import
 *   GET  /api/payroll/external/imports
 *   GET  /api/me/payslip-portal
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fsx = require('fs');
const osx = require('os');
const PICKUP = fsx.mkdtempSync(path.join(osx.tmpdir(), 'lgerp-payroll-pickup-'));

const TEST_DB = 'lgerp_extpayrolltest';
const PORT = 4292;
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
  console.log('LGERP external payroll interface self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', PAYROLL_PICKUP_DIR: PICKUP }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });


  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const crypto = require('crypto');
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const getText = async (p, tok = gloria) => { const res = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } }); return { status: res.status, text: await res.text() }; };
    const role = (await api('POST', '/api/roles', { name: 'People viewer', permissions: ['people.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'xp_clerk', password: 'copper-kettle-marigold-4', displayName: 'People Viewer', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'xp_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND employee_number IS NOT NULL ORDER BY employee_number LIMIT 2`)).rows;
    const [A, B] = emps;
    await api('PUT', '/api/payroll/groups', { code: 'XPT', name: 'External test group', frequency: 'fortnightly' }, gloria);
    const grp = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'XPT').id;
    await tdb.query(`UPDATE property.employee SET pay_group_id=$1, ordinary_days='mon-fri' WHERE id = ANY($2::uuid[])`, [grp, [A.id, B.id]]);
    const ts = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08','approved') RETURNING id`, [A.id])).rows[0].id;
    for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']) await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,$2,480,1020,30)`, [ts, d]);
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,'2026-11-07',480,720,0)`, [ts]);
    const draft = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08','draft') RETURNING id`, [B.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,'2026-11-02',480,960,30)`, [draft]);
    const alType = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`);
    await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2026-11-10','2026-11-10',7.6,'approved')`, [A.id, alType]);
    const q = `payGroupId=${grp}&from=2026-11-02&to=2026-11-15`;

    section('1. The switch (WF-A1, WF-A8)');
    ok('With pay calculated in LGERP there is nothing to send', (await api('GET', `/api/payroll/external/preview?${q}`, null, gloria)).status === 400);
    ok('A payslip portal address must be https', (await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: true, externalPayslipUrl: 'http://pay.example' }, gloria)).status === 400);
    r = await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: true, externalSystem: 'Civica Authority', externalPayslipUrl: 'https://payslips.council.example' }, gloria);
    ok('The external payroll is switched on', r.status < 300 && r.body.externalPayroll === true, msgOf(r));
    r = await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15' }, gloria);
    ok('Pay runs are then refused, naming the external system', r.status === 400 && /Civica Authority/.test(msgOf(r)), msgOf(r));
    r = await api('GET', '/api/me/payslip-portal', null, clerk);
    ok('Staff are sent to the external payslip portal', r.body?.external === true && r.body.url === 'https://payslips.council.example', JSON.stringify(r.body));

    section('2. The pay code map (WF-A2)');
    r = await api('GET', '/api/payroll/external/pay-codes', null, gloria);
    ok('Ordinary hours map to a pay code to start with', (r.body || []).some((x) => x.bucket === 'ORD' && x.payCode === '100'));
    ok('Only an approver changes the map', (await api('POST', '/api/payroll/external/pay-codes', { bucket: 'ORD', payCode: '101', effectiveFrom: '2026-11-09' }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/external/pay-codes', { bucket: 'ORD', payCode: '101', effectiveFrom: '2026-11-09' }, gloria);
    ok('A new mapping takes effect from a date', r.status === 200, msgOf(r));
    ok('A mapping that starts before the current one is refused', (await api('POST', '/api/payroll/external/pay-codes', { bucket: 'ORD', payCode: '102', effectiveFrom: '2026-01-01' }, gloria)).status === 400);
    r = await api('GET', '/api/payroll/external/pay-codes?all=true', null, gloria);
    const ord = (r.body || []).filter((x) => x.bucket === 'ORD');
    ok('The old mapping is closed the day before, and both are kept', ord.length === 2 && ord[0].effectiveTo === '2026-11-08' && ord[1].payCode === '101', JSON.stringify(ord));
    ok('Each mapping change is audited', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='external_pay_code' AND action='update'`)) >= 1);

    section('3. The period export (WF-A3)');
    await tdb.query(`INSERT INTO property.leave_type (code, name, accrues, annual_hours, is_liability, allow_negative, paid, sort_order) VALUES ('STUDY','Study leave',false,0,false,false,true,99)`);
    const study = await val(`SELECT id FROM property.leave_type WHERE code='STUDY'`);
    await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2026-11-12','2026-11-12',3.8,'approved')`, [A.id, study]);
    r = await api('GET', `/api/payroll/external/preview?${q}`, null, gloria);
    const L = r.body.lines || [];
    const line = (b) => L.find((x) => x.bucket === b);
    ok('Approved hours are interpreted: 38 ordinary', line('ORD')?.hours === 38, JSON.stringify(L.map((x) => [x.bucket, x.hours, x.payCode])));
    ok('…overtime at time and a half and at double time, weekday and Saturday', line('OT15')?.hours === 4 && line('OT20')?.hours === 4.5);
    ok('…with the pay code in force for the week, not today', line('ORD')?.payCode === '100');
    ok('…and approved leave as its own bucket', line('LV_ANNUAL')?.hours === 7.6 && line('LV_ANNUAL')?.payCode === '300');
    ok('A draft timesheet is not sent', !L.some((x) => x.employeeNumber === B.employee_number));
    ok('A bucket with no pay code is reported', (r.body.unmapped || []).includes('LV_STUDY'));
    r = await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-02', to: '2026-11-15' }, gloria);
    ok('…and holds the export back, naming it', r.status === 400 && /LV_STUDY/.test(msgOf(r)), msgOf(r));
    await api('POST', '/api/payroll/external/pay-codes', { bucket: 'LV_STUDY', payCode: '398', effectiveFrom: '2026-01-01' }, gloria);
    ok('Only an approver sends', (await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-02', to: '2026-11-15' }, clerk)).status === 403);
    const e1 = (await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-02', to: '2026-11-15' }, gloria)).body;
    ok('The period is exported for the pay group', !!e1?.id && e1.lines === 5, JSON.stringify(e1));
    let f = await getText(`/api/payroll/external/exports/${e1.id}/file.csv`);
    ok('The file carries employee number, pay code, date and hours', f.status === 200 && f.text.startsWith('Employee number,Pay code,Date,Hours') && f.text.includes(`${A.employee_number},100,2026-11-08,38.00`), f.text.slice(0, 200));
    ok('The file hash in the log matches the file', crypto.createHash('sha256').update(f.text).digest('hex') === e1.sha256);
    r = await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-02', to: '2026-11-15' }, gloria);
    ok('Sending the same period again needs a reason', r.status === 400 && /reason/.test(msgOf(r)));
    const e2 = (await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-02', to: '2026-11-15', rerunReason: 'A timesheet was corrected' }, gloria)).body;
    ok('With a reason it is sent again', !!e2?.id);

    section('4. The log and reconciliation (WF-A4)');
    r = await api('GET', '/api/payroll/external/exports', null, gloria);
    const x1 = (r.body || []).find((x) => x.id === e1.id), x2 = (r.body || []).find((x) => x.id === e2.id);
    ok('The first export is superseded by the re-run', x1?.status === 'superseded' && x2?.kind === 'rerun' && x2.rerunReason === 'A timesheet was corrected');
    ok('The log records who, when, lines, employees, hours and the hash', !!x2.exportedBy && !!x2.exportedAt && x2.lineCount === 5 && x2.employeeCount === 1 && Number(x2.totalHours) === 57.9 && x2.sha256.length === 64, JSON.stringify(x2));
    ok('A superseded export takes no result', (await api('POST', `/api/payroll/external/exports/${e1.id}/result`, { rejections: [] }, gloria)).status === 400);

    section('5. Rejections and resending (WF-A5)');
    ok('A rejection for a line not in the file is refused', (await api('POST', `/api/payroll/external/exports/${e2.id}/result`, { rejections: [{ line: 99, reason: 'x' }] }, gloria)).status === 400);
    r = await api('POST', `/api/payroll/external/exports/${e2.id}/result`, { csv: 'Line,Reason\r\n1,Employee not found\r\n' }, gloria);
    ok('The external system\'s rejections are recorded and the rest accepted', r.status === 200 && r.body.accepted === 4 && r.body.rejected === 1, JSON.stringify(r.body));
    r = await api('GET', `/api/payroll/external/exports/${e2.id}/reconciliation`, null, gloria);
    ok('Sent against accepted reconciles', r.body.sent.lines === 5 && r.body.accepted.lines === 4 && r.body.rejected.lines === 1 && r.body.status === 'partly_rejected' && r.body.rejectedLines[0].reason === 'Employee not found', JSON.stringify(r.body).slice(0, 300));
    await tdb.query(`UPDATE property.employee SET employee_number=$2 WHERE id=$1`, [A.id, A.employee_number + 'C']);
    r = await api('POST', `/api/payroll/external/exports/${e2.id}/resend`, null, gloria);
    ok('The rejected line is corrected and resent on its own', r.status === 200 && r.body.lines === 1, msgOf(r));
    f = await getText(`/api/payroll/external/exports/${r.body.id}/file.csv`);
    ok('…with the corrected employee number', f.text.includes(A.employee_number + 'C,'), f.text);
    ok('Resending again sends nothing twice', (await api('POST', `/api/payroll/external/exports/${e2.id}/resend`, null, gloria)).status === 400);
    r = await api('GET', `/api/payroll/external/exports/${e2.id}/reconciliation`, null, gloria);
    ok('The reconciliation shows the line as resent', r.body.resent.lines === 1 && r.body.rejected.lines === 0);
    await tdb.query(`UPDATE property.employee SET employee_number=$2 WHERE id=$1`, [A.id, A.employee_number]);

    section('6. Sync from the payroll (WF-A6)');
    r = await api('POST', '/api/payroll/external/employees/import', { csv: `Employee number,Pay group,Ordinary weekly hours,Base rate\r\n${A.employee_number},XPT,38,45.5\r\n${B.employee_number},NOPE,38,40\r\nZZZ999,XPT,38,40\r\n` }, gloria);
    ok('Pay group, ordinary hours and base rate are loaded', r.status === 200 && r.body.applied === 1, JSON.stringify(r.body).slice(0, 300));
    ok('…onto the employee', Number(await val(`SELECT external_base_rate FROM property.employee WHERE id=$1`, [A.id])) === 45.5 && Number(await val(`SELECT ordinary_weekly_hours FROM property.employee WHERE id=$1`, [A.id])) === 38);
    ok('An unknown employee and an unknown pay group are exceptions', r.body.exceptions.some((x) => x.employeeNumber === 'ZZZ999') && r.body.exceptions.some((x) => x.employeeNumber === B.employee_number && /NOPE/.test(x.problem)));
    ok('Active employees missing from the payroll file are listed', r.body.exceptions.some((x) => /not in the payroll file/.test(x.problem)));

    /* The same file, picked up from the folder the payroll writes it to. */
    r = await api('GET', '/api/payroll/external/employees/pickup', null, gloria);
    ok('The pick-up folder is set on the server, not on a screen', r.status === 200 && r.body.configured === true && r.body.waiting === 0, JSON.stringify(r.body));
    const pickCsv = `Employee number,Pay group,Ordinary weekly hours,Base rate\r\n${A.employee_number},XPT,36,47.25\r\n`;
    fsx.writeFileSync(path.join(PICKUP, 'employees-2026-11.csv'), pickCsv);
    r = await api('POST', '/api/payroll/external/employees/pickup', {}, gloria);
    ok('A file the payroll left in the folder is read', r.status === 200 && r.body.files.length === 1 && r.body.files[0].status === 'read' && r.body.files[0].applied === 1, JSON.stringify(r.body).slice(0, 300));
    ok('…onto the employee', Number(await val(`SELECT external_base_rate FROM property.employee WHERE id=$1`, [A.id])) === 47.25 && Number(await val(`SELECT ordinary_weekly_hours FROM property.employee WHERE id=$1`, [A.id])) === 36);
    ok('…moved to processed, and recorded as picked up with its file name', !fsx.existsSync(path.join(PICKUP, 'employees-2026-11.csv')) && fsx.readdirSync(path.join(PICKUP, 'processed')).length === 1
      && (await api('GET', '/api/payroll/external/imports', null, gloria)).body.some((x) => x.pickedUp && x.sourceFile === 'employees-2026-11.csv'));
    fsx.writeFileSync(path.join(PICKUP, 'employees-again.csv'), pickCsv);
    r = await api('POST', '/api/payroll/external/employees/pickup', {}, gloria);
    ok('The same file left again is not read twice', r.status === 200 && r.body.files[0]?.status === 'already_read', JSON.stringify(r.body).slice(0, 200));

    section('7. Leave balances from the payroll (WF-A7)');
    ok('Which system keeps a balance is chosen per leave type', (await api('PUT', '/api/payroll/external/leave-types/ANNUAL', { balanceMaster: 'external' }, gloria)).status < 300);
    ok('…and must be one of the two', (await api('PUT', '/api/payroll/external/leave-types/ANNUAL', { balanceMaster: 'both' }, gloria)).status === 400);
    r = await api('GET', '/api/payroll/external/leave-types', null, gloria);
    ok('The leave types show where each balance is kept', (r.body || []).find((x) => x.code === 'ANNUAL')?.balanceMaster === 'external' && (r.body || []).find((x) => x.code === 'PERSONAL')?.balanceMaster === 'lgerp');
    r = await api('POST', '/api/payroll/external/leave-balances/import', { asAt: '2026-11-15', csv: `Employee number,Leave type,Balance hours\r\n${A.employee_number},ANNUAL,120.5\r\n${A.employee_number},PERSONAL,50\r\n` }, gloria);
    ok('Balances for a type the payroll keeps are loaded', r.status === 200 && r.body.applied === 1, JSON.stringify(r.body));
    ok('…as at the date given', Number(await val(`SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [A.id, alType])) === 120.5 && String(await val(`SELECT as_at::text FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [A.id, alType])) === '2026-11-15');
    ok('A type LGERP keeps is not overwritten', r.body.exceptions.some((x) => /PERSONAL balances are kept in LGERP/.test(x.problem)));
    ok('A balance date is needed', (await api('POST', '/api/payroll/external/leave-balances/import', { csv: 'a,b\r\n1,2\r\n' }, gloria)).status === 400);
    r = await api('GET', '/api/payroll/external/imports', null, gloria);
    ok('Every import is logged with its exceptions', (r.body || []).length === 3 && r.body.every((x) => x.rowsRead > 0 && x.exceptionCount >= 1));

    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: false }, gloria);
    ok('Switching back to LGERP pay allows pay runs again', (await api('POST', '/api/payroll/runs', { periodStart: '2026-12-01', periodEnd: '2026-12-14' }, gloria)).status < 300);
    ok('…and the payslip portal link goes away', (await api('GET', '/api/me/payslip-portal', null, clerk)).body?.url === null);

    section('8. The audit closure evidence pack (WF-G6)');
    r = await api('GET', '/api/payroll/reports/audit-pack?from=2026-01-01&to=2027-06-30', null, gloria);
    ok('Paper eliminated, re-keying removed, validation and reconciliation are counted for the period', r.status === 200 && r.body.paper && r.body.rekeying && r.body.validation && r.body.reconciliation, JSON.stringify(r.body).slice(0, 300));
    ok('…from the records: the exports sent, the lines rejected and resent, and the employee files loaded and picked up',
      r.body.reconciliation.exportsToPayroll >= 1 && r.body.reconciliation.linesResent >= 1 && r.body.rekeying.employeeFilesLoaded >= 2 && r.body.rekeying.employeeFilesPickedUp >= 1 && r.body.rekeying.linesSentToPayroll >= 1, JSON.stringify(r.body.reconciliation) + JSON.stringify(r.body.rekeying));
    ok('…and the timesheet checks in force are listed', Array.isArray(r.body.validation.checksInForce) && r.body.validation.checksInForce.length >= 1);
    const ap = await fetch(BASE + '/api/payroll/reports/audit-pack.html?from=2026-01-01&to=2027-06-30', { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const apText = await ap.text();
    ok('It prints for internal audit, with places to sign', ap.status === 200 && /Audit closure evidence pack/.test(apText) && /Paper eliminated/.test(apText) && /Reconciliation/.test(apText) && /Reviewed by internal audit/.test(apText));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  EXTERNAL PAYROLL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
