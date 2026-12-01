if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_historytest';
const PORT = 4307;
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
/* =============================================================================
 * HISTORY FROM THE OLD SYSTEM (M21 WP19.01, WP19.02, WP19.03; migration 0401)
 *
 * Routes this suite names:
 *   GET /api/legacy/ledger
 *   GET /api/legacy/ledger/lines
 *   GET /api/legacy/payroll
 *   GET /api/legacy/archive/modules
 *   GET /api/legacy/archive
 *   GET /api/legacy/archive/:id
 *
 *   1. The prior-year ledger: every journal must balance; it never touches the
 *      live ledger; it feeds prior-year comparatives; it reloads in place.
 *   2. Budget amendments: separate records, the revised budget follows, and a
 *      revert puts the budget back.
 *   3. Pay history: beside the live pay runs, for payroll officers only.
 *   4. The archive: every column kept, linked to the property, and shown only
 *      to staff who may see the module it came from.
 *   5. WA valuations: a gross rental value with no land value, from Landgate.
 * ========================================================================== */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP history from the old system self-test, building a throwaway test database…');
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
    const q = (o) => new URLSearchParams(o).toString();
    const DQ = String.fromCharCode(34);
    const csvq = (v) => { const t = String(v); return (t.includes(DQ) || t.includes(',') || t.includes('\n')) ? DQ + t.split(DQ).join(DQ + DQ) + DQ : t; };
    const csv = (head, rows) => [head.map(csvq).join(','), ...rows.map((x) => x.map(csvq).join(','))].join('\n') + '\n';
    const runBatch = async (entity, content) => {
      const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode: 'commit' });
      if (created.status >= 400) return { failed: msgOf(created) };
      const id = created.body.batchId;
      await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content });
      await P(`/api/migration/batches/${id}/start`, {});
      for (let i = 0; i < 240; i++) { const s = (await G(`/api/migration/batches/${id}`)).body; if (['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'].includes(s.status)) return { ...s, id }; await sleep(250); }
      return { status: 'timed-out', id };
    };
    const mkUser = async (username, permissions) => {
      const role = (await P('/api/roles', { name: `Role ${username}`, permissions })).body?.id;
      await P('/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false });
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token;
    };

    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const fyCode = await val(`SELECT code FROM property.financial_year WHERE id=$1`, [fy]);
    const fyStart = String(await val(`SELECT start_date::text FROM property.financial_year WHERE id=$1`, [fy]));
    const shiftY = (d, y) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCFullYear(x.getUTCFullYear() + y); return x.toISOString().slice(0, 10); };
    const addD = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const ratesAcc = await val(`SELECT code FROM property.gl_account WHERE wa_nature='rates' AND account_type='income' ORDER BY code LIMIT 1`);
    const bankAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='asset' ORDER BY code LIMIT 1`);
    const expAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='expense' ORDER BY code LIMIT 1`);
    ok('The chart has a rates income, an asset and an expense account to use', !!(ratesAcc && bankAcc && expAcc), `${ratesAcc} ${bankAcc} ${expAcc}`);

    section('1. The prior-year ledger (WP19.02)');
    const priorDate = addD(shiftY(fyStart, -1), 10), olderDate = addD(shiftY(fyStart, -2), 40);
    const GLH = ['Journal Reference', 'Line', 'Date', 'Account Code (old)', 'New Account Code', 'Cost Centre', 'Debit', 'Credit', 'Narration', 'Source (rates, payables, payroll...)', 'Source System'];
    const journalsBefore = Number(await val(`SELECT count(*) FROM property.gl_journal`));
    let b = await runBatch('gl_history', csv(GLH, [
      ['GJ-1', '1', priorDate, bankAcc, '', '', '1000.00', '', 'Rates receipts', 'rates', 'Authority'],
      ['GJ-1', '2', priorDate, ratesAcc, '', '', '', '900.00', 'Rates receipts', 'rates', 'Authority'],
    ]));
    ok('A file with a journal that does not balance is refused whole, naming the journal', b.status === 'failed' && /GJ-1 \(debits 1000\.00, credits 900\.00\)/.test(JSON.stringify(b)), JSON.stringify(b).slice(0, 300));
    ok('…and nothing of it is loaded', Number(await val(`SELECT count(*) FROM property.gl_history_line`)) === 0);
    const good = [
      ['GJ-1', '', priorDate, bankAcc, '', '', '1000.00', '', 'Rates receipts', 'rates', 'Authority'],
      ['GJ-1', '', priorDate, ratesAcc, '', '', '', '1000.00', 'Rates receipts', 'rates', 'Authority'],
      ['GJ-2', '1', olderDate, 'OLD-9999', '', '', '250.00', '', 'Old code nobody mapped', 'payables', 'Authority'],
      ['GJ-2', '2', olderDate, bankAcc, '', '', '', '250.00', 'Old code nobody mapped', 'payables', 'Authority'],
      ['GJ-3', '1', olderDate, 'OLD-7777', expAcc, '', '80.00', '', 'Old code mapped to the new chart', 'payables', 'Authority'],
      ['GJ-3', '2', olderDate, bankAcc, '', '', '', '80.00', 'Old code mapped to the new chart', 'payables', 'Authority'],
    ];
    b = await runBatch('gl_history', csv(GLH, good));
    ok('A balanced history loads, every line of it', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.gl_history_line`)) === 6, `${b.status} ${b.failed || ''}`);
    ok('…numbering lines left blank in file order', Number(await val(`SELECT count(*) FROM property.gl_history_line WHERE journal_ref='GJ-1' AND line_no IN (1,2)`)) === 2);
    const fyStartYear = Number(priorDate.slice(5, 7)) >= 7 ? Number(priorDate.slice(0, 4)) : Number(priorDate.slice(0, 4)) - 1;
    const expectFy = fyStartYear + '/' + String((fyStartYear + 1) % 100).padStart(2, '0');
    ok('…in the financial year each date falls in', await val(`SELECT financial_year FROM property.gl_history_line WHERE journal_ref='GJ-1' LIMIT 1`) === expectFy);
    ok('…mapping an old code through the New Account Code column', !!(await val(`SELECT account_id FROM property.gl_history_line WHERE journal_ref='GJ-3' AND line_no=1`)));
    ok('…keeping an unmapped old code under that code', await val(`SELECT legacy_account FROM property.gl_history_line WHERE journal_ref='GJ-2' AND line_no=1 AND account_id IS NULL`) === 'OLD-9999');
    const rep = JSON.stringify(b.summary || b);
    ok('The reconciliation gives the history by year and lists the unmapped code', /journal\(s\)/.test(rep) && /OLD-9999 \(1 line/.test(rep), rep.slice(0, 400));
    ok('The live general ledger is not touched', Number(await val(`SELECT count(*) FROM property.gl_journal`)) === journalsBefore);
    b = await runBatch('gl_history', csv(GLH, good.map((x) => x[0] === 'GJ-3' ? [...x.slice(0, 6), x[6] ? '85.00' : '', x[7] ? '85.00' : '', ...x.slice(8)] : x)));
    ok('A corrected file updates the lines it loaded rather than adding to them', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.gl_history_line`)) === 6 && Number(await val(`SELECT debit FROM property.gl_history_line WHERE journal_ref='GJ-3' AND line_no=1`)) === 85);
    r = await G('/api/legacy/ledger');
    ok('Finance sees the history by year', r.status === 200 && r.body.years.length === 2 && r.body.years.every((y) => y.debits === y.credits));
    const priorFy = r.body.years.find((y) => y.journals === 1 && y.debits === 1000)?.financialYear;
    r = await G(`/api/legacy/ledger?${q({ financialYear: priorFy })}`);
    ok('…and by account for a year', r.body.accounts.some((a) => a.code === ratesAcc && a.credits === 1000));
    r = await G(`/api/legacy/ledger/lines?${q({ financialYear: priorFy, account: ratesAcc })}`);
    ok('…down to the journal lines', r.status === 200 && r.body.length === 1 && r.body[0].journalRef === 'GJ-1' && r.body[0].credit === 1000 && r.body[0].sourceSystem === 'Authority');
    ok('A year must be chosen to see lines', (await G('/api/legacy/ledger/lines')).status === 400);
    r = await G(`/api/finance/statutory/nature-type?${q({ from: fyStart, to: addD(fyStart, 30) })}`);
    const ratesLine = r.body?.rows?.find((x) => x.code === 'rates');
    ok('The prior-year comparatives in the statutory statements include the history', r.status === 200 && Number(ratesLine?.priorYear) >= 1000, JSON.stringify(ratesLine || r.body).slice(0, 200));

    section('2. Budget amendments (WP19.03)');
    const expId = await val(`SELECT id FROM property.gl_account WHERE code=$1`, [expAcc]);
    await tdb.query(`DELETE FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2`, [expId, fy]);
    await tdb.query(`INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount, original_amount) VALUES ($1,$2,NULL,10000,10000)`, [expId, fy]);
    const BA = ['Amendment Reference', 'Account Code', 'Financial Year', 'Change', 'Quarter', 'Date', 'Reason', 'Council Resolution'];
    b = await runBatch('budget_amendments', csv(BA, [
      ['BA-1', expAcc, fyCode, '2000.00', '2', '', 'Storm clean up', 'OCM 12.3'],
      ['BA-2', expAcc, fyCode, '-500.00', '', addD(fyStart, 200), 'Fuel savings', 'OCM 14.1'],
      ['BA-3', expAcc, '1999/00', '100.00', '1', '', 'A year we never had', ''],
    ]));
    ok('Amendments load as their own records, and an unknown year is refused with a reason', b.status === 'partially_completed' && Number(await val(`SELECT count(*) FROM property.budget_adjustment WHERE legacy_ref IN ('BA-1','BA-2')`)) === 2, `${b.status}`);
    ok('…the quarter worked out from the date where it is not given', Number(await val(`SELECT quarter FROM property.budget_adjustment WHERE legacy_ref='BA-2'`)) === 3);
    ok('…with the resolution kept', await val(`SELECT resolution FROM property.budget_adjustment WHERE legacy_ref='BA-1'`) === 'OCM 12.3');
    ok('The revised budget is the adopted budget plus the amendments, and the adopted figure is kept', Number(await val(`SELECT amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [expId, fy])) === 11500
      && Number(await val(`SELECT original_amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [expId, fy])) === 10000);
    ok('The reconciliation gives adopted, amended and revised by year', /2 amendment\(s\) totalling 1,500\.00/.test(JSON.stringify(b.summary || b)), JSON.stringify(b.summary || b).slice(0, 300));
    const rev = await P(`/api/migration/batches/${b.id}/revert`, {});
    ok('Reverting the load removes the amendments and puts the budget back', rev.status < 400 && Number(await val(`SELECT count(*) FROM property.budget_adjustment WHERE legacy_ref IS NOT NULL`)) === 0
      && Number(await val(`SELECT amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [expId, fy])) === 10000, msgOf(rev));

    section('3. Pay history (WP19.01)');
    const empNo = await val(`SELECT employee_number FROM property.employee WHERE employee_number IS NOT NULL ORDER BY employee_number LIMIT 1`);
    const runsBefore = Number(await val(`SELECT count(*) FROM property.pay_run`));
    const PH = ['Payslip Reference', 'Employee Number', 'Pay Date', 'Period Start', 'Period End', 'Gross', 'Tax (PAYG)', 'Superannuation', 'Other Deductions', 'Net Pay', 'Hours', 'Payslip Lines'];
    b = await runBatch('payroll_history', csv(PH, [
      ['PS-1', empNo, priorDate, addD(priorDate, -13), priorDate, '2460.40', '412.00', '233.74', '12.50', '2035.90', '76', 'Ordinary hours=2150.40; Overtime=310.00; Union fees=-12.50'],
      ['PS-2', 'GONE-1', olderDate, '', '', '1000.00', '100.00', '', '', '', '', ''],
      ['PS-3', empNo, olderDate, '', '', '1000.00', '100.00', '', '', '950.00', '', ''],
    ]));
    ok('Payslips load, and one whose net is not gross less tax and deductions is refused', b.status === 'partially_completed' && Number(await val(`SELECT count(*) FROM property.payroll_history`)) === 2, `${b.status}`);
    ok('…a former employee not in the register keeps their history under their number, and is listed', !!(await val(`SELECT id FROM property.payroll_history WHERE employee_number='GONE-1' AND employee_id IS NULL AND net=900`)) && /GONE-1 \(1\)/.test(JSON.stringify(b.summary || b)));
    ok('…and nothing is added to the live pay runs', Number(await val(`SELECT count(*) FROM property.pay_run`)) === runsBefore);
    r = await G(`/api/legacy/payroll?${q({ employeeNumber: empNo })}`);
    ok('A payroll officer sees an employee\'s pay history with its lines', r.status === 200 && r.body.payslips.length === 1 && r.body.payslips[0].lines.length === 3 && r.body.totals.gross === 2460.4, JSON.stringify(r.body).slice(0, 200));
    ok('An employee must be chosen', (await G('/api/legacy/payroll')).status === 400);
    const hr = await mkUser('hrviewer', ['people.view']);
    ok('Someone who can see the org chart but does not approve pay cannot see it', (await G(`/api/legacy/payroll?${q({ employeeNumber: empNo })}`, hr)).status === 403);

    section('4. The archive (WP19.01)');
    const pn = await val(`SELECT property_number FROM property.property WHERE property_number IS NOT NULL ORDER BY property_number LIMIT 1`);
    const LA = ['Module', 'Record Type', 'Reference', 'Title', 'Date', 'Property Number', 'Customer Number', 'Source System', 'Notice Total', 'Instalment Plan'];
    b = await runBatch('legacy_archive', csv(LA, [
      ['rates', 'Rates notice', 'RN-2018-1', 'Rates notice 2018/19', '2018-07-20', pn, '', 'Authority', '1873.40', 'Quarterly'],
      ['animals', 'Dog registration', 'DR-77', 'Dog registration, Biscuit', '2017-03-02', '', '', 'Authority', '', ''],
      ['rates', 'Rates notice', 'RN-2018-2', 'Rates notice for a property since subdivided', '2018-07-20', 'NO-SUCH-PROP', '', 'Authority', '944.00', ''],
    ]));
    ok('Archive records load, read only', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.legacy_archive_record`)) === 3, `${b.status}`);
    ok('…every column of the file is kept, mapped or not', (await val(`SELECT data->>'Instalment Plan' FROM property.legacy_archive_record WHERE legacy_ref='RN-2018-1'`)) === 'Quarterly');
    ok('…linked to the property it is about', !!(await val(`SELECT property_id FROM property.legacy_archive_record WHERE legacy_ref='RN-2018-1'`)));
    ok('…and a property number that matches nothing is reported', /1 record\(s\) name a property number/.test(JSON.stringify(b.summary || b)));
    r = await G(`/api/legacy/archive?${q({ q: 'Quarterly' })}`);
    ok('The archive is searched on any column', r.status === 200 && r.body.total === 1 && r.body.rows[0].legacyRef === 'RN-2018-1' && r.body.rows[0].propertyNumber === pn);
    const propId = await val(`SELECT id FROM property.property WHERE property_number=$1`, [pn]);
    r = await G(`/api/legacy/archive?${q({ propertyId: propId })}`);
    ok('…and found from the property', r.body.total === 1);
    const ratesTok = await mkUser('ratesofficer', ['rates.view']);
    r = await G('/api/legacy/archive', ratesTok);
    ok('A rates officer sees the rates records and not the dog register', r.status === 200 && r.body.total === 2 && r.body.rows.every((x) => x.module === 'rates'));
    r = await G('/api/legacy/archive/modules', ratesTok);
    ok('…nor is the dog register named to them', r.status === 200 && r.body.every((m) => m.module === 'rates'));
    const dogId = await val(`SELECT id FROM property.legacy_archive_record WHERE legacy_ref='DR-77'`);
    r = await G(`/api/legacy/archive/${dogId}`, ratesTok);
    ok('…and cannot open it by its address, being told what it needs', r.status === 403 && /animals\.view/.test(msgOf(r)), msgOf(r));
    const rnId = await val(`SELECT id FROM property.legacy_archive_record WHERE legacy_ref='RN-2018-1'`);
    r = await G(`/api/legacy/archive/${rnId}`, ratesTok);
    ok('A rates record opens with every column', r.status === 200 && r.body.data['Notice Total'] === '1873.40');
    ok('Someone with no module at all sees nothing', ((await G('/api/legacy/archive', hr)).body?.total) === 0);
    ok('A finance reader cannot read pay history', (await G(`/api/legacy/payroll?${q({ employeeNumber: empNo })}`, await mkUser('finreader', ['finance.view']))).status === 403);
    ok('Someone without finance cannot read the ledger history', (await G('/api/legacy/ledger', ratesTok)).status === 403);

    section('5. WA valuations (WP19.01)');
    const VH = ['Property Number', 'Valuation Number', 'Base Date', 'Land Value', 'Gross Rental Value'];
    b = await runBatch('valuations', csv(VH, [[pn, 'LG-99', addD(fyStart, -1), '', '23400'], [pn, 'LG-98', addD(fyStart, -1), '', '']]));
    ok('A WA valuation on gross rental value loads with no land value, and a row with neither is refused', b.status === 'partially_completed' && Number(await val(`SELECT rental_value FROM property.valuation WHERE vg_reference='LG-99'`)) === 23400, `${b.status} ${b.failed || ''}`);
    ok('…recorded as from Landgate', await val(`SELECT source FROM property.valuation WHERE vg_reference='LG-99'`) === 'Landgate');

    section('6. Program registrations from the old system (BR-18)');
    const custNo = await val(`SELECT customer_number FROM property.customer WHERE customer_number IS NOT NULL ORDER BY customer_number LIMIT 1`);
    await tdb.query(`INSERT INTO property.venue_program (code, name, capacity, fee) VALUES ('JR-1','Junior coding club',1,120)`);
    const PR = ['Registration Reference', 'Program Code', 'Parent Customer Number', 'Participant First Name', 'Participant Last Name', 'Participant Date of Birth', 'Status', 'Registered On', 'Amount Paid'];
    const prRows = [['TS-1', 'JR-1', custNo, 'Ava', 'Kid', '2016-05-04', 'registered', addD(fyStart, 5), '120.00'], ['TS-2', 'JR-1', custNo, 'Ben', 'Kid', '2017-01-09', 'registered', addD(fyStart, 6), ''], ['TS-3', 'NOPE', custNo, 'Cy', 'Kid', '2017-01-09', '', '', '']];
    b = await runBatch('program_registrations', csv(PR, prRows));
    ok('Registrations come across, adding the children to the parent\'s account, and an unknown program is refused', b.status === 'partially_completed' && Number(await val(`SELECT count(*) FROM property.venue_program_registration WHERE legacy_ref IS NOT NULL`)) === 2
      && Number(await val(`SELECT count(*) FROM property.venue_participant WHERE last_name='Kid'`)) === 2, `${b.status}`);
    ok('…and a program with more registered than places is reported', /JR-1 \(2 registered for 1 places\)/.test(JSON.stringify(b.summary || b)), JSON.stringify(b.summary || b).slice(0, 300));
    b = await runBatch('program_registrations', csv(PR, [prRows[0], [...prRows[1].slice(0, 6), 'waitlisted', prRows[1][7], '']]));
    ok('A second trial load updates the registrations, without adding the child again', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.venue_program_registration WHERE legacy_ref IS NOT NULL`)) === 2
      && await val(`SELECT status FROM property.venue_program_registration WHERE legacy_ref='TS-2'`) === 'waitlisted' && Number(await val(`SELECT count(*) FROM property.venue_participant WHERE last_name='Kid'`)) === 2);

    section('7. Nobody else');
    const res = await api('POST', '/api/portal/register', { email: 'history.resident@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Hana', lastName: 'Resident' });
    const rt = res.body?.token;
    ok('A resident cannot reach the archive, the ledger history or pay history', !!rt && (await G('/api/legacy/archive', rt)).status === 401 && (await G('/api/legacy/ledger', rt)).status === 401 && (await G(`/api/legacy/payroll?${q({ employeeNumber: empNo })}`, rt)).status === 401);
    ok('Nobody signed out can read any of it', (await G('/api/legacy/archive', null)).status === 401);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  HISTORY FROM THE OLD SYSTEM RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
