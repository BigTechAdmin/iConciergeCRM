/* =============================================================================
 * electionstest.js: local government elections, the owners and occupiers
 * roll, eligibility claims and candidate nominations (migration 0370; M06
 * WP01.31).
 *
 * Routes this suite names:
 *   GET  /api/governance/elections
 *   PUT  /api/governance/elections
 *   GET  /api/governance/elections/claims
 *   POST /api/governance/elections/claims
 *   POST /api/governance/elections/claims/:id/decide
 *   GET  /api/governance/elections/:id/roll
 *   GET  /api/governance/elections/:id/roll.csv
 *   GET  /api/governance/elections/:id/nominations
 *   GET  /api/governance/elections/:id/nominations/summary
 *   POST /api/governance/elections/nominations
 *   POST /api/governance/elections/nominations/:id/decide
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_electionstest';
const PORT = 4278;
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
  console.log('LGERP elections self-test, building a throwaway test database…');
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
    const raw = async (p, tok) => { const x = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } }); return { status: x.status, text: await x.text() }; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const role = (await api('POST', '/api/roles', { name: 'Elections outsider', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'eloutsider', password: 'copper-kettle-marigold-4', displayName: 'eloutsider', roleId: role, mustChangePassword: false }, gloria);
    const outsider = (await api('POST', '/api/auth/login', { username: 'eloutsider', password: 'copper-kettle-marigold-4' })).body?.token;
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const ts = (n) => new Date(Date.now() + n * 86400000).toISOString();
    /* Two rateable properties and one that is not. */
    const props = (await tdb.query(`SELECT p.id, p.property_number AS num FROM property.property p WHERE EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id=p.id AND ra.status='active') ORDER BY p.property_number LIMIT 2`)).rows;
    const nr = (await tdb.query(`SELECT p.id FROM property.property p JOIN property.rate_assessment ra ON ra.property_id=p.id WHERE p.id <> ALL($1::uuid[]) ORDER BY p.property_number LIMIT 1`, [props.map((x) => x.id)])).rows[0];
    await tdb.query(`UPDATE property.rate_assessment SET status='inactive' WHERE property_id=$1`, [nr.id]);
    const owner = await val(`SELECT customer_id FROM property.property_role WHERE property_id=$1 AND role='owner' AND is_current LIMIT 1`, [props[0].id]);

    section('1. An election');
    r = await api('PUT', '/api/governance/elections', { name: 'Ordinary election', electionDay: day(60), rollCloseDate: day(70), nominationsOpen: ts(-5), nominationsClose: ts(10) }, gloria);
    ok('The roll must close before election day', r.status === 400);
    r = await api('PUT', '/api/governance/elections', { name: 'Ordinary election', electionDay: day(60), rollCloseDate: day(20), nominationsOpen: ts(-5), nominationsClose: ts(10), depositAmount: 100, wards: [{ name: 'North', vacancies: 2 }, { name: 'South', vacancies: 1 }] }, gloria);
    ok('An election with two wards is set up', r.status < 300 && !!r.body.id, msgOf(r));
    const E = r.body.id;
    ok('Outside governance, elections cannot be read', (await api('GET', '/api/governance/elections', null, outsider)).status === 403);
    const el = (await api('GET', '/api/governance/elections', null, gloria)).body.find((x) => x.id === E);
    ok('…and it lists its wards', el && el.wards.length === 2);
    const north = el.wards.find((w) => w.name === 'North').id, south = el.wards.find((w) => w.name === 'South').id;

    section('2. Eligibility claims');
    const claim = async (b) => (await api('POST', '/api/governance/elections/claims', b, gloria));
    r = await claim({ propertyId: props[0].id, basis: 'body_corporate_nominee', claimantName: 'A Nominee' });
    ok('A nominee\'s claim names the body corporate', r.status === 400);
    const c1 = (await claim({ propertyId: props[0].id, customerId: owner, basis: 'owner', claimantName: 'Owner Claimant', postalAddress: '1 Far Away Rd, Perth WA 6000' })).body;
    const c2 = (await claim({ propertyNumber: props[1].num, basis: 'occupier', claimantName: 'Occupier Past', leaseEnds: day(5) })).body;
    const c3 = (await claim({ propertyId: props[1].id, basis: 'occupier', claimantName: 'Occupier Current', leaseEnds: day(400) })).body;
    const bcs = [];
    for (const n of ['Nominee One', 'Nominee Two', 'Nominee Three']) bcs.push((await claim({ propertyId: props[1].id, basis: 'body_corporate_nominee', claimantName: n, bodyCorporateName: 'Acme Pty Ltd' })).body);
    const c4 = (await claim({ propertyId: nr.id, basis: 'owner', claimantName: 'Not Rateable' })).body;
    ok('Claims are received and numbered', /^EC-/.test(c1.claimNumber || '') && !!c2.id && bcs.length === 3);
    const decide = (id, b) => api('POST', `/api/governance/elections/claims/${id}/decide`, b, gloria);
    r = await decide(c4.id, { decision: 'accepted' });
    ok('A claim on a property that is not rateable cannot be accepted', r.status === 400, msgOf(r));
    r = await decide(c2.id, { decision: 'rejected' });
    ok('Rejecting needs a reason', r.status === 400);
    for (const x of [c1, c2, c3, ...bcs]) await decide(x.id, { decision: 'accepted' });
    r = await decide(c1.id, { decision: 'accepted' });
    ok('A decided claim cannot be decided again', r.status === 400);
    ok('Accepted claims are listed', (await api('GET', '/api/governance/elections/claims?status=accepted', null, gloria)).body.length === 6);

    section('3. The owners and occupiers roll');
    let roll = (await api('GET', `/api/governance/elections/${E}/roll`, null, gloria)).body;
    const names = roll.entries.map((x) => x.claimantName);
    ok('The owner and the current occupier are on the roll', names.includes('Owner Claimant') && names.includes('Occupier Current'));
    ok('An occupier whose lease ends before the roll closes is not, with the reason', !names.includes('Occupier Past') && roll.excluded.some((x) => x.claimantName === 'Occupier Past' && /lease ended/.test(x.reason)));
    ok('No more than two nominees of one body corporate', names.filter((n) => /^Nominee/.test(n)).length === 2 && roll.excluded.some((x) => x.claimantName === 'Nominee Three'));
    if (owner) {
      await tdb.query(`UPDATE property.property_role SET is_current=false WHERE property_id=$1 AND customer_id=$2 AND role='owner'`, [props[0].id, owner]);
      roll = (await api('GET', `/api/governance/elections/${E}/roll`, null, gloria)).body;
      ok('An owner who has sold drops off the roll', !roll.entries.some((x) => x.claimantName === 'Owner Claimant') && roll.excluded.some((x) => /no longer an owner/.test(x.reason)));
      await tdb.query(`UPDATE property.property_role SET is_current=true WHERE property_id=$1 AND customer_id=$2 AND role='owner'`, [props[0].id, owner]);
    }
    await decide(c3.id, { decision: 'ceased', reason: 'Moved out' });
    roll = (await api('GET', `/api/governance/elections/${E}/roll`, null, gloria)).body;
    ok('A ceased claim is not on the roll', !roll.entries.some((x) => x.claimantName === 'Occupier Current'));
    const csv = await raw(`/api/governance/elections/${E}/roll.csv`, gloria);
    ok('The roll is produced as a file for the Electoral Commission', csv.status === 200 && csv.text.startsWith('Surname and given names,Basis of enrolment') && csv.text.includes('Owner Claimant'));

    section('4. Candidate nominations');
    const nominate = (b) => api('POST', '/api/governance/elections/nominations', { electionId: E, ...b }, gloria);
    r = await nominate({ wardId: north, candidateName: 'Too Late', receivedAt: ts(11) });
    ok('A nomination after the period closes is refused', r.status === 400 && /outside the nomination period/.test(msgOf(r)));
    const n1 = (await nominate({ wardId: north, candidateName: 'Alex Candidate', depositPaid: 100, depositReceipt: 'R-1', eligibilityConfirmed: true })).body;
    const n2 = (await nominate({ wardId: south, candidateName: 'Blair Candidate', depositPaid: 50 })).body;
    const n3 = (await nominate({ wardId: south, candidateName: 'Casey Candidate', depositPaid: 100, eligibilityConfirmed: true })).body;
    const nd = (id, b) => api('POST', `/api/governance/elections/nominations/${id}/decide`, b, gloria);
    r = await nd(n2.id, { decision: 'accepted' });
    ok('A nomination without the full deposit cannot be accepted', r.status === 400 && /deposit/.test(msgOf(r)));
    await tdb.query(`UPDATE property.candidate_nomination SET deposit_paid=100 WHERE id=$1`, [n2.id]);
    r = await nd(n2.id, { decision: 'accepted' });
    ok('…nor one whose eligibility has not been confirmed', r.status === 400 && /eligible/.test(msgOf(r)));
    await nd(n1.id, { decision: 'accepted' }); await nd(n3.id, { decision: 'accepted' });
    ok('The nominations are listed by ward', (await api('GET', `/api/governance/elections/${E}/nominations`, null, gloria)).body.length === 3);
    let sum = (await api('GET', `/api/governance/elections/${E}/nominations/summary`, null, gloria)).body;
    ok('While nominations are open, no outcome is declared', sum.closed === false && sum.wards.every((w) => w.outcome === 'Nominations are open'));
    await tdb.query(`UPDATE property.election SET nominations_close=now() - interval '1 minute' WHERE id=$1`, [E]);
    sum = (await api('GET', `/api/governance/elections/${E}/nominations/summary`, null, gloria)).body;
    ok('Once closed: North has one candidate for two vacancies, elected unopposed', sum.wards.find((w) => w.ward === 'North').outcome === 'Elected unopposed');
    ok('…South has one accepted candidate for one vacancy, elected unopposed', sum.wards.find((w) => w.ward === 'South').outcome === 'Elected unopposed' && sum.wards.find((w) => w.ward === 'South').candidates.length === 1);
    r = await nd(n3.id, { decision: 'withdrawn' });
    ok('A withdrawal needs a reason', r.status === 400);

  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  ELECTIONS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
