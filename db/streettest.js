/* =============================================================================
 * LGERP Streets register self-test.
 *
 * Builds a throwaway database, boots the server, and proves the streets register
 * works end to end: create a street (the All Streets page and left-menu "Create
 * Street" both post here), edit it, that the register cog menu offers a Delete
 * action, deletion (with the in-use guard that protects addresses), and access
 * control — mirroring the iConciergeCRM staff workflow.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_streettest';
const PORT = 4101;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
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
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP streets self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    section('1. Reference lists for the create form');
    const suburbs = (await G('/api/registers/suburbs')).body || [];
    const types = (await G('/api/registers/street-types')).body || [];
    ok('Suburbs load for the Suburb picker', Array.isArray(suburbs) && suburbs.length >= 1, `${suburbs.length}`);
    ok('Street types load for the Street Type picker', Array.isArray(types) && types.length >= 1, `${types.length}`);
    const suburb = suburbs[0]; const stype = types.find((t) => /street/i.test(t.name)) || types[0];

    section('2. Create a street (All Streets page / left-menu both post here)');
    let r = await api('POST', '/api/registers/streets', { name: 'AAA Test', streetTypeId: stype.id, suburbId: suburb.id }, tok);
    ok('Create a street', r.status < 300 && !!r.body?.id, `status ${r.status}`);
    const streetId = r.body.id;
    r = await G(`/api/registers/streets/${streetId}`);
    ok('The new street reads back with its type + suburb', r.status === 200 && r.body.name === 'AAA Test' && r.body.suburbId === suburb.id);
    r = await api('POST', '/api/registers/streets', { name: 'No Suburb' }, tok);
    ok('A street requires a suburb', r.status >= 400);

    section('3. Edit a street (action menu → Edit → Save)');
    r = await api('PATCH', `/api/registers/streets/${streetId}`, { name: 'AAA Renamed' }, tok);
    ok('Edit the street name', r.status < 300);
    ok('The rename persisted', (await G(`/api/registers/streets/${streetId}`)).body.name === 'AAA Renamed');

    section('4. The Streets register offers a Delete action');
    const acts = (await tdb.query(`SELECT row_actions FROM meta.grid_view WHERE code='STREETS'`)).rows[0].row_actions;
    ok('The STREETS cog menu includes Edit and Delete', Array.isArray(acts) && acts.some((a) => a.code === 'edit') && acts.some((a) => a.code === 'delete'), JSON.stringify(acts.map((a) => a.code)));

    section('5. Delete a street (action menu → Delete → Yes)');
    ok('Delete an unused street', (await api('DELETE', `/api/registers/streets/${streetId}`, null, tok)).status < 300);
    ok('The deleted street is gone from the register', (await tdb.query(`SELECT 1 FROM property.street WHERE id=$1`, [streetId])).rowCount === 0);
    // a street that has properties on it cannot be deleted
    const inUse = (await tdb.query(`SELECT s.id, count(*)::int n FROM property.street s JOIN property.property p ON p.street_id=s.id GROUP BY s.id ORDER BY n DESC LIMIT 1`)).rows[0];
    ok('There is a street with properties on it', !!inUse && inUse.n >= 1, JSON.stringify(inUse));
    r = await api('DELETE', `/api/registers/streets/${inUse.id}`, null, tok);
    ok('A street with properties on it cannot be deleted', r.status >= 400, `status ${r.status}`);

    section('6. Access control');
    ok('Creating a street requires authentication', (await api('POST', '/api/registers/streets', { name: 'X', suburbId: suburb.id })).status === 401);
    ok('Deleting a street requires authentication', (await api('DELETE', `/api/registers/streets/${inUse.id}`)).status === 401);

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  STREETS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The streets register works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Streets self-test could not run:', e.message); process.exit(2); });
