/* Prove: (1) "A large pothole outside 9 Poplar Avenue" NEVER classifies to
 * Abandoned Vehicles — even when the pothole type is weakened/removed, the way it
 * apparently is on the user's catalogue (the word "road" in Abandoned Vehicles'
 * description used to pull it in); (2) the full register address is detected and
 * candidate addresses are offered. */
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const TEST_DB = 'lgerp_potholetest';
const PORT = 4127;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
let apiProc, tdb;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('server did not start'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const cust = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='p@example.com' WHERE id=$1`, [cust.id]);
    const tok = (await api('POST', '/api/portal/register', { email: 'p@example.com', password: 'secretA1' })).body?.token;
    ok('register', !!tok);
    const TEXT = 'A large pothole outside 9 Poplar Avenue';

    console.log('\n== Normal catalogue ==');
    const r1 = await api('POST', '/api/portal/service-requests/ai-create', { text: TEXT }, tok);
    ok('classifies to a pothole/road type', /pothole|road/i.test(r1.body?.typeName || '') && !/vehicle/i.test(r1.body?.typeName || ''), `got ${r1.body?.typeName}`);
    ok('detects the FULL register address (with suburb)', /9 poplar ave/i.test(r1.body?.address || '') && /elizabeth hills/i.test(r1.body?.address || ''), `addr ${r1.body?.address}`);
    ok('offers address suggestions to pick from', Array.isArray(r1.body?.addressCandidates) && r1.body.addressCandidates.length >= 1, JSON.stringify(r1.body?.addressCandidates));

    console.log('\n== Hostile catalogue: pothole type NON-PUBLIC (the user\'s apparent state) ==');
    // Simulate a catalogue where the pothole type isn't resident-lodgeable. The OLD
    // engine would then fall to Abandoned Vehicles via the word "road" in its
    // description. The fix must NOT do that — it must decline or pick another
    // roads/footpath type, never Abandoned Vehicles.
    await tdb.query(`UPDATE property.sr_request_type SET is_public=false WHERE code='POTHOLE'`);
    const r2 = await api('POST', '/api/portal/service-requests/ai-create', { text: TEXT }, tok);
    ok('does NOT pick Abandoned Vehicles when the pothole type is unavailable', !/vehicle/i.test(r2.body?.typeName || ''), `got ${r2.body?.typeName || 'NONE (picker)'}`);
    ok('still detects the full address even if the type is uncertain', /9 poplar ave/i.test(r2.body?.address || ''), `addr ${r2.body?.address}`);

    console.log('\n== Hostile catalogue: pothole + footpath both removed from resident catalogue ==');
    await tdb.query(`UPDATE property.sr_request_type SET is_public=false WHERE code IN ('POTHOLE','FOOTPATH')`);
    const r3 = await api('POST', '/api/portal/service-requests/ai-create', { text: TEXT }, tok);
    ok('with no roads/footpath type available, STILL never picks Abandoned Vehicles', !/vehicle/i.test(r3.body?.typeName || ''), `got ${r3.body?.typeName || 'NONE (picker)'}`);
    // restore for the positive check
    await tdb.query(`UPDATE property.sr_request_type SET is_public=true WHERE code IN ('POTHOLE','FOOTPATH')`);

    /* A pothole is a road-surface defect wherever it happens to be. The place a
     * resident names — a car park, a park, a school — locates the request; it
     * must never decide what KIND of request it is. "pothole in the car park"
     * was Carpark Maintenance, because the two words "car" and "park" outscored
     * the one word "pothole". The engine now ranks on the words that name the
     * problem before the total score (apps/api/src/servicerequests/sr-vocab.ts). */
    console.log('\n== The place named never changes what the request IS ==');
    for (const [text, why] of [
      ['pothole in the car park',                     'the car park is where the pothole is, not what the request is'],
      ['pothole on the road outside the park',        'the park is a landmark in the address, not the subject'],
      ['there is a large pothole near the playground', 'a pothole beside a playground is still a road defect'],
      ['pothole in the road outside the school',      'the school is a landmark, not a request type'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → the pothole / road type`, /pothole|road/i.test(got),
        `chose "${got}" — the rule: ${why}`);
    }

    console.log('\n== A genuine abandoned-vehicle report still works ==');
    const r4 = await api('POST', '/api/portal/service-requests/ai-create', { text: 'an abandoned car has been dumped outside 9 Poplar Avenue for weeks' }, tok);
    ok('"abandoned car dumped" still classifies to Abandoned Vehicles', /vehicle/i.test(r4.body?.typeName || ''), `got ${r4.body?.typeName}`);

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  } catch (e) { console.error('ERR', e); fail++; }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
