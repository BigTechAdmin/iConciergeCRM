/* =============================================================================
 * audittrailtest.js: the audit trail can be proved, read, reported and exported
 * (migration 0326; BR-15, WP04.13 to WP04.16, WF-G2, WF-G4).
 *
 * Routes this suite names:
 *   GET  /api/audit-trail/entries
 *   GET  /api/audit-trail/entries.csv
 *   GET  /api/audit-trail/history/:table/:recordId
 *   GET  /api/audit-trail/tables
 *   GET  /api/audit-trail/users
 *   GET  /api/audit-trail/reports
 *   GET  /api/audit-trail/reports/:key
 *   GET  /api/audit-trail/reports/:key/csv
 *   GET  /api/audit-trail/integrity
 *   GET  /api/audit-trail/access-log
 *   POST /api/audit-trail/seal
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_audittrailtest';
const PORT = 4162;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, raw) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; if (!raw) { try { j = t ? JSON.parse(t) : null; } catch {} }
  return { status: r.status, body: j, text: t, type: r.headers.get('content-type') || '' };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function refused(sql, params) { try { await tdb.query(sql, params); return null; } catch (e) { return e.message; } }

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
  console.log('LGERP audit trail self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('An administrator signs in', !!tok);
    const me = (await tdb.query(`SELECT id FROM platform.app_user WHERE username='gloria'`)).rows[0].id;

    // ---------------------------------------------------------------------
    section('1. Nothing inside the system can change or remove the trail');
    const anyId = (await tdb.query(`SELECT id FROM audit.audit_log ORDER BY id LIMIT 1`)).rows[0].id;
    ok('The seeded trail is not empty', !!anyId);
    ok('An UPDATE of an audit row is refused', /append-only/.test(await refused(`UPDATE audit.audit_log SET changed_by=NULL WHERE id=$1`, [anyId]) || ''));
    ok('A DELETE of an audit row is refused', /append-only/.test(await refused(`DELETE FROM audit.audit_log WHERE id=$1`, [anyId]) || ''));
    ok('TRUNCATE is refused', /append-only/.test(await refused(`TRUNCATE audit.audit_log`) || ''));
    const forged = (await tdb.query(
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, new_data, chain_seq, row_hash)
       VALUES ('property','fixture','forged','insert','{"a":1}', 999999, 'abc') RETURNING chain_seq, row_hash, payload_hash`)).rows[0];
    ok('A row cannot arrive already sealed, and gets its content fingerprint on the way in', forged.chain_seq === null && forged.row_hash === null && /^[0-9a-f]{64}$/.test(forged.payload_hash));
    ok('The record of removed rows cannot be edited either', /append-only/.test(await refused(`DELETE FROM audit.audit_purged`) || ''));

    // ---------------------------------------------------------------------
    section('2. A real change, sealed and checked');
    const made = await api('POST', '/api/customers', { kind: 'person', first_name: 'Ada', last_name: 'Trail', mobile: '0400111222', email: 'ada.trail@example.com', consentGiven: true }, tok);
    const cust = { id: made.body?.id };
    const upd = await api('PATCH', `/api/customers/${cust.id}`, { kind: 'person', first_name: 'Audited', last_name: 'Trail', email: 'ada.trail@example.com' }, tok);
    ok('An officer changes a customer through the API', upd.status < 300, String(upd.status) + ' ' + (upd.body?.message || ''));
    const sealRes = await api('POST', '/api/audit-trail/seal', null, tok);
    ok('Seal now seals the waiting rows', sealRes.status < 300 && Number(sealRes.body?.sealed) >= 1, JSON.stringify(sealRes.body));
    let integ = (await api('GET', '/api/audit-trail/integrity', null, tok)).body;
    ok('The trail checks as intact', integ?.ok === true && integ.chainBreaks === 0 && integ.contentAltered === 0, JSON.stringify({ ok: integ?.ok, b: integ?.chainBreaks, a: integ?.contentAltered }));
    ok('…with nothing left unsealed', Number(integ?.unsealedRows) === 0);
    ok('…and the latest fingerprint and the recent seals are shown', /^[0-9a-f]{64}$/.test(integ?.headHash || '') && (integ?.recentSeals || []).length >= 1);

    // ---------------------------------------------------------------------
    section('3. The enquiry (WP04.13)');
    let e = (await api('GET', `/api/audit-trail/entries?tables=customer&recordId=${cust.id}&userId=${me}&action=update`, null, tok)).body;
    const row = (e?.rows || []).find((x) => /first_name/.test(x.change)) || (e?.rows || [])[0];
    ok('Filtering by table, record, person and action finds the change', e?.total >= 1 && row?.table === 'customer');
    ok('…named after the officer, not an id', row?.userName === 'Gloria Jean', row?.userName);
    ok('…described as a person would say it', /first_name: .* → Audited/.test(row?.change || ''), row?.change);
    ok('…and marked sealed', row?.sealed === true);
    ok('Saving a customer without the consent field leaves their consent alone (it used to withdraw it)',
      (await tdb.query(`SELECT consent_given FROM property.customer WHERE id=$1`, [cust.id])).rows[0]?.consent_given === true);
    const today = new Date().toLocaleString('en-CA', { timeZone: 'Australia/Sydney' }).slice(0, 10);
    ok('A date range that excludes today finds nothing of today', ((await api('GET', `/api/audit-trail/entries?tables=customer&recordId=${cust.id}&to=2000-01-01`, null, tok)).body?.total) === 0);
    ok('…and one that includes today finds it', ((await api('GET', `/api/audit-trail/entries?tables=customer&recordId=${cust.id}&from=${today}&to=${today}`, null, tok)).body?.total) >= 1);
    ok('Free text searches inside the record', ((await api('GET', `/api/audit-trail/entries?q=Audited&tables=customer`, null, tok)).body?.total) >= 1);
    ok('A nonsense action is refused with a sentence', (await api('GET', '/api/audit-trail/entries?action=frobnicate', null, tok)).status === 400);
    ok('A malformed date is refused', (await api('GET', '/api/audit-trail/entries?from=31/10/2026', null, tok)).status === 400);
    ok('The table and people filters are offered', ((await api('GET', '/api/audit-trail/tables', null, tok)).body || []).some((t) => t.table === 'customer')
      && ((await api('GET', '/api/audit-trail/users', null, tok)).body || []).some((u) => u.id === me));
    const hist = (await api('GET', `/api/audit-trail/history/customer/${cust.id}`, null, tok)).body || [];
    ok('One record’s whole history, oldest first', hist.length >= 1 && new Date(hist[0].changedAt) <= new Date(hist[hist.length - 1].changedAt));

    // ---------------------------------------------------------------------
    section('4. Exports are recorded (WF-G2, BR-15)');
    const before = Number((await tdb.query(`SELECT count(*)::int n FROM audit.audit_access`)).rows[0].n);
    const csv = await api('GET', `/api/audit-trail/entries.csv?tables=customer&recordId=${cust.id}`, null, tok, true);
    ok('The enquiry exports as CSV', csv.status === 200 && /text\/csv/.test(csv.type) && /^Sequence,When \(Sydney\),Who/.test(csv.text), csv.text.slice(0, 60));
    ok('…with the change in it', /Audited/.test(csv.text));
    const acc = (await api('GET', '/api/audit-trail/access-log', null, tok)).body || [];
    ok('The export is recorded, with the officer and the row count', acc.some((a) => a.kind === 'enquiry_export' && a.userName === 'Gloria Jean' && a.rowCount >= 1));
    ok('…and so is the integrity check', acc.some((a) => a.kind === 'integrity_check'));
    ok('Each export adds a row', Number((await tdb.query(`SELECT count(*)::int n FROM audit.audit_access`)).rows[0].n) > before);
    await tdb.query(`INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, new_data) VALUES ('property','fixture','csv-inject','insert','{"note":"=HYPERLINK(1)"}')`);
    const inj = await api('GET', `/api/audit-trail/entries.csv?tables=fixture&recordId=csv-inject`, null, tok, true);
    ok('A value that looks like a spreadsheet formula is exported inert', !/,=HYPERLINK/.test(inj.text) && !/,"=HYPERLINK/.test(inj.text), inj.text.split('\n')[1]);

    // ---------------------------------------------------------------------
    section('5. The formatted reports (WP04.14 to WP04.16)');
    const reps = (await api('GET', '/api/audit-trail/reports', null, tok)).body || [];
    ok('Three reports: accounts payable, purchasing approvals and payroll', ['ap', 'purchasing', 'payroll'].every((k) => reps.some((r) => r.key === k)));
    const cred = (await tdb.query(`SELECT id FROM property.ap_creditor ORDER BY created_at LIMIT 1`)).rows[0];
    if (cred) {
      await tdb.query(`SELECT set_config('app.current_user_id', $1, false)`, [me]);
      await tdb.query(`UPDATE property.ap_creditor SET bank_account_number='123456789' WHERE id=$1`, [cred.id]).catch(() => {});
      await tdb.query(`SELECT set_config('app.current_user_id', '', false)`);
    }
    const ap = (await api('GET', '/api/audit-trail/reports/ap', null, tok)).body;
    ok('The AP report runs and says what it covers', ap?.title === 'Accounts payable audit report' && /bank details/.test(ap?.covers || ''));
    ok('…listing changes to suppliers', (ap?.rows || []).some((r) => r.table === 'ap_creditor'));
    const bankRow = (ap?.rows || []).find((r) => /bank_account_number/.test(r.change));
    ok('A bank account number is shown as its last three digits only', !cred || !bankRow || (/•••789/.test(bankRow.change) && !/123456789/.test(bankRow.change)), bankRow?.change);
    const pur = (await api('GET', '/api/audit-trail/reports/purchasing', null, tok)).body;
    ok('The purchasing approvals report runs', pur?.key === 'purchasing' && Array.isArray(pur?.rows));
    const pay = (await api('GET', '/api/audit-trail/reports/payroll', null, tok)).body;
    ok('The payroll report runs', pay?.key === 'payroll' && Array.isArray(pay?.rows));
    ok('An unknown report is a 404', (await api('GET', '/api/audit-trail/reports/nonsense', null, tok)).status === 404);
    const rcsv = await api('GET', '/api/audit-trail/reports/ap/csv', null, tok, true);
    ok('A report exports with its title, what it covers and the period above the rows', rcsv.status === 200 && /^Accounts payable audit report\r\n"?Covers:/.test(rcsv.text));
    ok('…and that export is recorded too', ((await api('GET', '/api/audit-trail/access-log', null, tok)).body || []).some((a) => a.kind === 'report_export' && a.detail?.report === 'ap'));

    // ---------------------------------------------------------------------
    section('6. Privacy erasure and retention are allowed, and provable');
    await api('POST', '/api/audit-trail/seal', null, tok);
    const victim = (await tdb.query(`SELECT id FROM audit.audit_log WHERE entity_table='customer' AND record_id=$1 AND chain_seq IS NOT NULL ORDER BY id DESC LIMIT 1`, [cust.id])).rows[0].id;
    const c1 = await tdb.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT set_config('app.audit_redaction','on',true)`);
      await c1.query(`UPDATE audit.audit_log SET new_data = jsonb_set(new_data, '{first_name}', '"[removed]"') WHERE id=$1`, [victim]);
      const bad = await c1.query(`UPDATE audit.audit_log SET changed_by=gen_random_uuid() WHERE id=$1`, [victim]).then(() => null, (er) => er.message);
      ok('A redaction may not change who made the change', /cannot be altered/.test(bad || ''), bad);
      await c1.query('ROLLBACK');
      await c1.query('BEGIN');
      await c1.query(`SELECT set_config('app.audit_redaction','on',true)`);
      await c1.query(`UPDATE audit.audit_log SET new_data = jsonb_set(new_data, '{first_name}', '"[removed]"') WHERE id=$1`, [victim]);
      await c1.query('COMMIT');
    } finally { c1.release(); }
    integ = (await api('GET', '/api/audit-trail/integrity', null, tok)).body;
    ok('A redaction under an erasure is reported as a redaction, and the trail still checks as intact', integ?.ok === true && Number(integ?.redactedRows) >= 1);
    const purged = Number((await tdb.query(`SELECT audit.purge(0, 25, '{}'::text[]) AS n`)).rows[0].n);
    ok('Retention removes sealed rows through its one function', purged === 25);
    ok('…leaving each one’s fingerprint behind and no personal detail', Number((await tdb.query(`SELECT count(*)::int n FROM audit.audit_purged`)).rows[0].n) === 25);
    integ = (await api('GET', '/api/audit-trail/integrity', null, tok)).body;
    ok('…and the chain still checks end to end across the gap', integ?.ok === true && Number(integ?.purgedRows) === 25, JSON.stringify({ ok: integ?.ok, p: integ?.purgedRows, b: integ?.breaks }));

    // ---------------------------------------------------------------------
    section('7. Tampering is found');
    const target = (await tdb.query(`SELECT id, chain_seq FROM audit.audit_log WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC OFFSET 3 LIMIT 1`)).rows[0];
    await tdb.query(`ALTER TABLE audit.audit_log DISABLE TRIGGER trg_audit_guard_change`);
    await tdb.query(`UPDATE audit.audit_log SET changed_at = changed_at - interval '30 days' WHERE id=$1`, [target.id]);
    await tdb.query(`ALTER TABLE audit.audit_log ENABLE TRIGGER trg_audit_guard_change`);
    integ = (await api('GET', '/api/audit-trail/integrity', null, tok)).body;
    ok('A back-dated row (done by a database administrator with the guard switched off) breaks the seal', integ?.ok === false && (integ?.breaks || []).some((b) => Number(b.seq) === Number(target.chain_seq)), JSON.stringify(integ?.breaks));
    const t2 = (await tdb.query(`SELECT id FROM audit.audit_log WHERE chain_seq IS NOT NULL AND new_data IS NOT NULL AND redacted_at IS NULL ORDER BY chain_seq DESC OFFSET 5 LIMIT 1`)).rows[0];
    await tdb.query(`ALTER TABLE audit.audit_log DISABLE TRIGGER trg_audit_guard_change`);
    await tdb.query(`UPDATE audit.audit_log SET new_data = new_data || '{"edited":true}'::jsonb WHERE id=$1`, [t2.id]);
    await tdb.query(`ALTER TABLE audit.audit_log ENABLE TRIGGER trg_audit_guard_change`);
    integ = (await api('GET', '/api/audit-trail/integrity', null, tok)).body;
    ok('Content changed with no erasure behind it is listed', (integ?.altered || []).some((a) => Number(a.auditId) === Number(t2.id)));

    // ---------------------------------------------------------------------
    section('8. The Auditor role (WF-G4), and who cannot read the trail');
    const roles = (await api('GET', '/api/roles', null, tok)).body || [];
    const auditor = roles.find((r) => (r.code || '').toLowerCase() === 'auditor');
    ok('An Auditor role is seeded', !!auditor);
    const perms = auditor?.permissions || [];
    ok('…holding the audit trail and view on every module, and nothing that changes anything',
      perms.includes('audit.view') && perms.length > 20 && perms.every((p) => /\.view$/.test(p) || p === 'lowcode.run'), perms.filter((p) => !/\.view$/.test(p)).join(','));
    // lowcode.run is added to every role that holds anything by seed 0081; it runs
    // the council's saved read-only queries, which is reading, so it belongs here.
    await api('POST', '/api/users', { username: 'ext_auditor', password: 'Quarry-Lantern-58', displayName: 'External Auditor', roleId: auditor.id, mustChangePassword: false }, tok);
    const atok = (await api('POST', '/api/auth/login', { username: 'ext_auditor', password: 'Quarry-Lantern-58' })).body?.token;
    ok('An auditor can read the trail', (await api('GET', '/api/audit-trail/entries', null, atok)).status === 200);
    ok('…and read a register', (await api('GET', '/api/customers/dashboard', null, atok)).status === 200);
    ok('…but cannot seal', (await api('POST', '/api/audit-trail/seal', null, atok)).status === 403);
    ok('…nor change a customer', (await api('PATCH', `/api/customers/${cust.id}`, { kind: 'person', first_name: 'Nope', last_name: 'Trail', email: 'ada.trail@example.com' }, atok)).status === 403);
    const ro = roles.find((r) => (r.code || '').toLowerCase() === 'read_only');
    await api('POST', '/api/users', { username: 'ro_audit', password: 'Pebble-Orchard-41', displayName: 'Read Only Person', roleId: ro.id, mustChangePassword: false }, tok);
    const rtok = (await api('POST', '/api/auth/login', { username: 'ro_audit', password: 'Pebble-Orchard-41' })).body?.token;
    ok('Somebody without audit.view cannot read the trail', (await api('GET', '/api/audit-trail/entries', null, rtok)).status === 403);
    ok('Nobody signed out can', (await api('GET', '/api/audit-trail/entries')).status === 401);
  } catch (e) {
    fail++; fails.push('Unexpected error: ' + (e && e.message)); console.error(e);
  } finally {
    await cleanup(admin);
  }
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:\n  - ' + fails.join('\n  - ')); process.exit(1); }
})();
