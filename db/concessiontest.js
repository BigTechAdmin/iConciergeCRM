/* =============================================================================
 * concessiontest.js: a resident asks for the pensioner concession with the card
 * the council needs to check, and staff decide (migration 0453).
 *
 * Gloria Jean, 4 November 2026: the app asks for "the pensioner status tick box
 * but we don't include a field where they can enter their concession card
 * details". The tick also saved nothing: the server has refused it since the
 * concession stopped being something a resident could grant themselves.
 *
 * Routes this suite names:
 *   POST   /api/portal/register
 *   GET    /api/portal/concession
 *   POST   /api/portal/concession
 *   DELETE /api/portal/concession/:id
 *   PATCH  /api/portal/account
 *   POST   /api/portal/parking/apply
 *   GET    /api/customers/concession-claims
 *   POST   /api/customers/concession-claims/:id/decide
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_concessiontest';
const PORT = 4329;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const future = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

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
  console.log('iConciergeCRM pensioner concession self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;

  try {
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');
    const staff = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const reg = async (n) => (await api('POST', '/api/portal/register', { email: `concession${n}${Date.now()}@example.com`, password: 'Secret123!x', firstName: 'Pat', lastName: `Pension${n}` })).body;
    const A = await reg('a'); const B = await reg('b');
    ok('Two residents register', !!A?.token && !!B?.token);
    const [p1, p2] = (await tdb.query(`SELECT id, formatted_address FROM property.property ORDER BY property_number LIMIT 2`)).rows;
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role) VALUES ($1, $2, 'owner')`, [p1.id, A.account.customerId]);

    section('1. The tick on its own still grants nothing');
    await api('PATCH', '/api/portal/account', { isPensioner: true }, A.token);
    ok('A resident cannot make themselves a pensioner by ticking a box', (await one(`SELECT is_pensioner FROM property.customer WHERE id=$1`, [A.account.customerId]))?.is_pensioner === false);
    let st = await api('GET', '/api/portal/concession', null, A.token);
    ok('Their concession: not on record, nothing sent yet, and the cards they can choose from', st.status === 200 && st.body?.isPensioner === false && st.body.claim === null
      && (st.body.cardTypes || []).some((t) => t.code === 'pensioner_concession') && (st.body.cardTypes || []).some((t) => t.code === 'dva_gold'), JSON.stringify(st.body).slice(0, 160));

    section('2. The card is checked as it is sent');
    const good = { cardType: 'pensioner_concession', cardNumber: '123 456 789a', holderName: 'Pat Pensiona', cardExpiry: future(200), propertyId: p1.id, declared: true };
    const bad = async (patch, re) => { const r = await api('POST', '/api/portal/concession', { ...good, ...patch }, A.token); return r.status === 400 && re.test(r.body?.message || ''); };
    ok('No card chosen is refused', await bad({ cardType: 'library' }, /Choose the card/));
    ok('A phone number is not a Pensioner Concession Card number, and the resident is shown what one looks like', await bad({ cardNumber: '0412345678' }, /123456789A/));
    ok('The name on the card is needed', await bad({ holderName: '  ' }, /name exactly as it appears/));
    ok('A Pensioner Concession Card needs its expiry date', await bad({ cardExpiry: null }, /expiry date/));
    ok('An expired card is refused', await bad({ cardExpiry: '2020-01-01' }, /expired/));
    ok('The resident has to declare it is true and may be checked', await bad({ declared: false }, /confirm/));
    const notMine = await api('POST', '/api/portal/concession', { ...good, propertyId: p2.id }, A.token);
    ok('A property that is not the resident\'s cannot be named', notMine.status === 403, `HTTP ${notMine.status}`);

    section('3. Sent, and the resident sees only their own, masked');
    const sent = await api('POST', '/api/portal/concession', good, A.token);
    ok('The card is sent', sent.status < 300 && sent.body?.claim?.status === 'submitted', `HTTP ${sent.status} ${sent.body?.message || ''}`);
    ok('…stored as printed, without the spaces, in capitals', (await one(`SELECT card_number FROM property.concession_claim WHERE customer_id=$1`, [A.account.customerId]))?.card_number === '123456789A');
    ok('The resident sees it masked to its last four', sent.body?.claim?.cardNumber === '••••••789A', sent.body?.claim?.cardNumber);
    ok('…with the property it is for', sent.body?.claim?.propertyAddress === p1.formatted_address);
    ok('A second claim while the first is being checked is refused, kindly', (await api('POST', '/api/portal/concession', good, A.token)).status === 409);
    const seenByB = await api('GET', '/api/portal/concession', null, B.token);
    ok('Another resident sees none of it', seenByB.status === 200 && seenByB.body?.claim === null);
    ok('…and cannot withdraw it', (await api('DELETE', `/api/portal/concession/${sent.body.claim.id}`, null, B.token)).status === 404);
    ok('A signed-out caller reaches nothing', (await api('GET', '/api/portal/concession')).status === 401);

    section('4. Staff check it and decide');
    const list = await api('GET', `/api/customers/concession-claims?customerId=${A.account.customerId}`, null, staff);
    const row = (list.body || [])[0];
    ok('Staff see the claim with the full card number to check', list.status === 200 && row?.cardNumber === '123456789A' && row.holderName === 'Pat Pensiona', `HTTP ${list.status}`);
    ok('…in the queue of claims waiting', ((await api('GET', '/api/customers/concession-claims?status=submitted', null, staff)).body || []).some((r) => r.id === row.id));
    ok('A resident token cannot open the staff queue', (await api('GET', '/api/customers/concession-claims', null, A.token)).status === 401);
    ok('Declining needs a reason, because the resident is told it', (await api('POST', `/api/customers/concession-claims/${row.id}/decide`, { decision: 'decline' }, staff)).status === 400);
    const approved = await api('POST', `/api/customers/concession-claims/${row.id}/decide`, { decision: 'approve' }, staff);
    ok('Staff approve it', approved.status < 300 && approved.body?.status === 'approved', `HTTP ${approved.status} ${approved.body?.message || ''}`);
    ok('…and that is what makes the customer a pensioner', (await one(`SELECT is_pensioner FROM property.customer WHERE id=$1`, [A.account.customerId]))?.is_pensioner === true);
    ok('It cannot be decided twice', (await api('POST', `/api/customers/concession-claims/${row.id}/decide`, { decision: 'decline', note: 'x' }, staff)).status === 409);
    st = await api('GET', '/api/portal/concession', null, A.token);
    ok('The resident now sees the concession on record', st.body?.isPensioner === true && st.body.claim?.status === 'approved');

    section('5. A DVA Gold Card, withdrawn, and a decline with its reason');
    const gold = await api('POST', '/api/portal/concession', { cardType: 'dva_gold', cardNumber: 'NX123456', holderName: 'Pat Pensionb', declared: true }, B.token);
    ok('A DVA Gold Card with no expiry date is accepted', gold.status < 300 && gold.body?.claim?.cardType === 'dva_gold', `HTTP ${gold.status} ${gold.body?.message || ''}`);
    const wd = await api('DELETE', `/api/portal/concession/${gold.body.claim.id}`, null, B.token);
    ok('The resident can withdraw it before it is decided', wd.status === 200 && wd.body?.claim?.status === 'withdrawn');
    const again = await api('POST', '/api/portal/concession', { cardType: 'dva_gold', cardNumber: 'NX123456', holderName: 'Pat Pensionb', declared: true }, B.token);
    const declined = await api('POST', `/api/customers/concession-claims/${again.body.claim.id}/decide`, { decision: 'decline', note: 'The card number does not match DVA records.' }, staff);
    ok('Staff decline with a reason', declined.status < 300 && declined.body?.status === 'declined');
    const bView = (await api('GET', '/api/portal/concession', null, B.token)).body;
    ok('…which the resident sees, and they are not made a pensioner', bView?.isPensioner === false && bView.claim?.status === 'declined' && /does not match/.test(bView.claim.decisionNote || ''));

    section('6. A parking concession comes with its card');
    const park = await api('POST', '/api/portal/parking/apply', { propertyId: p1.id, permitTypeId: '00000000-0000-0000-0000-000000000000', concession: true }, A.token);
    ok('A parking application claiming a concession with no card details is refused, or parking is switched off',
      (park.status === 400 && /concession card/.test(park.body?.message || '')) || (park.status === 403 && /Parking permits/i.test(park.body?.message || '')), `HTTP ${park.status} ${String(park.body?.message || '').slice(0, 100)}`);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  CONCESSION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
