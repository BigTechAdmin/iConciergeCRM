/* =============================================================================
 * breachtest.js: the information breach register under the PRIS Act (WA) and
 * the NSW mandatory notification scheme (migration 0338; WP18.08).
 *
 * Routes this suite names:
 *   GET   /api/privacy/breaches/options
 *   GET   /api/privacy/breaches
 *   POST  /api/privacy/breaches
 *   GET   /api/privacy/breaches/:id
 *   PATCH /api/privacy/breaches/:id
 *   GET   /api/privacy/breaches/:id/statement
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_breachtest';
const PORT = 4187;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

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
  console.log('LGERP information breach self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.BREACH_API_LOG ? ['ignore', fs.openSync(process.env.BREACH_API_LOG, 'w'), fs.openSync(process.env.BREACH_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    section('1. The scheme follows the council, and both are offered');
    let r = await api('GET', '/api/privacy/breaches/options', null, gloria);
    ok('A NSW council records under the NSW mandatory notification scheme by default', r.status === 200 && r.body.defaultScheme === 'nsw_mndb' && r.body.assessDays === 30, JSON.stringify(r.body?.defaultScheme));
    ok('Both schemes are offered, each naming its Act and Commissioner',
      r.body.schemes.some((s) => s.key === 'wa_pris' && /Privacy and Responsible Information Sharing Act 2024 \(WA\)/.test(s.act) && /Information Commissioner/.test(s.commissioner))
      && r.body.schemes.some((s) => s.key === 'nsw_mndb' && /Part 6A/.test(s.act)));
    await tdb.query(`UPDATE platform.council SET jurisdiction='WA' WHERE upper(code)='DEMO'`);
    r = await api('GET', '/api/privacy/breaches/options', null, gloria);
    ok('A WA council records under the PRIS Act by default', r.body?.defaultScheme === 'wa_pris');

    section('2. Recorded the moment it is suspected');
    const suspected = new Date(Date.now() - 40 * 864e5);
    r = await api('POST', '/api/privacy/breaches', { title: 'Rates notices posted to the wrong addresses', description: 'A mail merge shifted by one row.',
      suspectedAt: suspected.toISOString(), occurredAt: new Date(suspected.getTime() - 864e5).toISOString(), kinds: ['Name', 'Address', 'Rates or account details'], individualsAffected: 212, reportedBy: 'Customer service' }, gloria);
    const b1 = r.body;
    ok('A suspected breach is recorded with the next reference', r.status === 201 || r.status === 200 ? /^IB-\d{4}-0001$/.test(b1?.reference) : false, `${r.status} ${msgOf(r)}`);
    ok('It is under the council\'s scheme, PRIS for a WA council', b1?.scheme === 'wa_pris' && b1?.schemeLabel === 'WA notifiable information breach');
    const due = new Date(suspected.getTime() + 30 * 864e5).toISOString().slice(0, 10);
    ok('It must be assessed within 30 days of the suspicion', b1?.assessmentDue === due, `${b1?.assessmentDue} vs ${due}`);
    ok('Forty days on, the assessment is overdue and says so', b1?.assessmentOverdue === true && b1?.status === 'suspected');
    r = await api('GET', '/api/privacy/breaches', null, gloria);
    ok('The register counts it as open and overdue', r.body?.open === 1 && r.body?.overdue === 1);
    r = await api('POST', '/api/privacy/breaches', { title: 'x', kinds: ['Star sign'] }, gloria);
    ok('A kind of information not on the list is refused', r.status === 400 && /Star sign/.test(msgOf(r)));
    r = await api('POST', '/api/privacy/breaches', { title: 'x', occurredAt: new Date().toISOString(), suspectedAt: suspected.toISOString() }, gloria);
    ok('It cannot have happened after it was suspected', r.status === 400);
    r = await api('POST', '/api/privacy/breaches', { title: 'x', suspectedAt: new Date(Date.now() + 864e5).toISOString() }, gloria);
    ok('A suspicion in the future is refused', r.status === 400);
    r = await api('POST', '/api/privacy/breaches', { kinds: [] }, gloria);
    ok('A breach needs a title', r.status === 400);
    r = await api('POST', '/api/privacy/breaches', { title: 'x', scheme: 'gdpr' }, gloria);
    ok('Only the two schemes are accepted', r.status === 400);

    section('3. Assessed, notified, closed');
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { commissionerNotifiedAt: 'now' }, gloria);
    ok('The Commissioner cannot be recorded as notified before the assessment', r.status === 400 && /assessment first/.test(msgOf(r)));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { seriousHarmLikely: true }, gloria);
    ok('An assessment needs its written report', r.status === 400 && /written report/.test(msgOf(r)));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { containedAt: new Date(suspected.getTime() - 5 * 864e5).toISOString() }, gloria);
    ok('Containment cannot be dated before the suspicion', r.status === 400);
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { containedAt: new Date(suspected.getTime() + 3600e3).toISOString(), containmentSteps: 'Mail run stopped, Australia Post asked to return the rest.',
      seriousHarmLikely: true, assessmentReport: 'Names, addresses and balances went to neighbours. Financial and reputational harm is likely for some.' }, gloria);
    ok('Assessed as likely to cause serious harm, it becomes notifiable', r.status === 200 && r.body.status === 'notifiable' && !!r.body.assessedAt && r.body.notificationsOutstanding === true, msgOf(r));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { close: true, preventionSteps: 'A second officer checks every merge.' }, gloria);
    ok('It cannot close until the Commissioner and the people affected are notified', r.status === 400 && /Information Commissioner \(WA\)/.test(msgOf(r)), msgOf(r));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { commissionerNotifiedAt: 'now', commissionerReference: 'OIC-2027-0042', individualsNotifiedAt: 'now', notificationMethod: 'letter and phone call', mitigationSteps: 'Offered to reissue notices.', estimatedCost: 1840.5 }, gloria);
    ok('Both notifications are recorded', r.status === 200 && !!r.body.commissionerNotifiedAt && !!r.body.individualsNotifiedAt && r.body.notificationsOutstanding === false);
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { close: true }, gloria);
    ok('It cannot close without saying what will stop it happening again', r.status === 400 && /stop it happening again/.test(msgOf(r)));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { close: true, preventionSteps: 'A second officer checks every merge.' }, gloria);
    ok('Then it closes', r.status === 200 && r.body.status === 'closed' && !!r.body.closedAt, msgOf(r));
    r = await api('PATCH', `/api/privacy/breaches/${b1.id}`, { title: 'Changed later' }, gloria);
    ok('A closed breach stands as it was closed', r.status === 400);
    let dbErr = '';
    try { await tdb.query(`UPDATE property.information_breach SET individuals_notified_at=NULL, exception_relied_on=NULL WHERE id=$1`, [b1.id]); } catch (e) { dbErr = e.message; }
    ok('The database itself refuses a closed, notifiable breach with a notification missing', /information_breach_notified_chk/.test(dbErr), dbErr);

    r = await api('POST', '/api/privacy/breaches', { title: 'Laptop left on a train', scheme: 'nsw_mndb', kinds: ['Employment record'] }, gloria);
    const b2 = r.body;
    ok('A breach can be recorded under the other scheme', b2?.scheme === 'nsw_mndb' && /-0002$/.test(b2?.reference));
    r = await api('PATCH', `/api/privacy/breaches/${b2.id}`, { seriousHarmLikely: false, assessmentReport: 'The disk was encrypted and the laptop was recovered within an hour.', containedAt: 'now' }, gloria);
    ok('Assessed as not likely to cause serious harm, it is not notifiable', r.body?.status === 'not_notifiable' && r.body.notificationsOutstanding === false);
    r = await api('PATCH', `/api/privacy/breaches/${b2.id}`, { individualsNotifiedAt: 'now' }, gloria);
    ok('People are not recorded as notified of a breach that is not notifiable', r.status === 400);
    r = await api('PATCH', `/api/privacy/breaches/${b2.id}`, { close: true, preventionSteps: 'Laptops are locked in the car boot rule reissued.' }, gloria);
    ok('It closes without notifications, with prevention recorded', r.body?.status === 'closed');

    r = await api('POST', '/api/privacy/breaches', { title: 'Records shared with police', kinds: ['Name'] }, gloria);
    const b3 = r.body;
    await api('PATCH', `/api/privacy/breaches/${b3.id}`, { seriousHarmLikely: true, assessmentReport: 'Serious harm is likely.', containedAt: 'now' }, gloria);
    r = await api('PATCH', `/api/privacy/breaches/${b3.id}`, { close: true, exceptionReliedOn: 'Notifying would prejudice a law enforcement investigation; the Commissioner has been told of the exception.', preventionSteps: 'Disclosure requests now go through the privacy officer.' }, gloria);
    ok('A notifiable breach can close on a recorded exception instead of notifications', r.body?.status === 'closed' && !!r.body.exceptionReliedOn, msgOf(r));

    section('4. The statement for the Commissioner');
    const st = await fetch(`${BASE}/api/privacy/breaches/${b1.id}/statement`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const text = await st.text();
    ok('The statement downloads as a text file named for the breach', st.status === 200 && /IB-\d{4}-0001 breach statement\.txt/.test(st.headers.get('content-disposition') || ''));
    ok('It holds what the scheme asks for: what, how and when, how many, which kinds, the steps and the cost',
      /To: the Information Commissioner \(WA\)/.test(text) && /212 people/.test(text) && /Name, Address, Rates or account details/.test(text)
      && /Mail run stopped/.test(text) && /\$1,840\.50/.test(text) && /A second officer checks every merge/.test(text) && /Serious harm likely: yes/.test(text), text.slice(0, 400));
    ok('It names nobody affected', !/Hilda|Smith/.test(text));

    section('5. Who may do what');
    const viewRole = (await api('POST', '/api/roles', { name: 'Breach viewer', permissions: ['privacy.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'brv', password: 'copper-kettle-marigold-4', displayName: 'Breach Viewer', roleId: viewRole, mustChangePassword: false }, gloria);
    const viewer = (await api('POST', '/api/auth/login', { username: 'brv', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', '/api/privacy/breaches', null, viewer);
    ok('An officer with Privacy can read the register', r.status === 200 && r.body.rows.length === 3);
    r = await api('POST', '/api/privacy/breaches', { title: 'x' }, viewer);
    ok('but cannot record a breach without privacy.breach', r.status === 403);
    r = await api('PATCH', `/api/privacy/breaches/${b3.id}`, { title: 'x' }, viewer);
    ok('nor change one', r.status === 403);
    const roles = (await api('GET', '/api/roles', null, gloria)).body || [];
    ok('The Privacy Officer role holds privacy.breach', roles.find((x) => x.code === 'privacy_officer')?.permissions?.includes('privacy.breach'));
    r = await api('GET', '/api/privacy/breaches', null, null);
    ok('Nobody signed out can read it', r.status === 401);
    ok('Every change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='information_breach'`)) >= 10);
    ok('…attributed to the officer who made it', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='information_breach' AND changed_by IS NULL`)) === 0);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  BREACH REGISTER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
