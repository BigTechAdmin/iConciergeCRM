/* =============================================================================
 * LGERP: the street and suburb on a property (Gloria, 10 November: "I need to
 * be able to list a street and suburb correctly when setting up a new
 * property"). The street search reads an address the way it is written, and a
 * street (and its suburb) not yet in the register is added from the form.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_addresstest';
const PORT = 4381;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 220);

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
  console.log('\nBuilding a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const labels = async (q) => ((await api('GET', `/api/properties/search/address?q=${encodeURIComponent(q)}`, null, gloria)).body || []).map((x) => x.label);

    section('1. A street is found the way an address is written');
    ok('Street name, type and suburb together find the street', (await labels('Rusden St Armidale')).some((l) => /^Rusden St, Armidale/.test(l)));
    ok('…with the type written out and a comma', (await labels('rusden street, armidale')).some((l) => /^Rusden St, Armidale/.test(l)));
    ok('…with a house number typed in front, which is ignored', (await labels('9 Beardy St 2350')).some((l) => /^Beardy St, Armidale 2350/.test(l)));
    ok('…and a word that is in no street finds nothing', (await labels('Rusden Zzyzx')).length === 0);
    ok('A % typed into the box is a character, not a wildcard', (await labels('%%')).length === 0);

    section('2. A street that is not in the register can be added from the property form');
    const sub = await api('POST', '/api/registers/suburbs', { name: 'Blossom Ridge', postcode: '2351' }, gloria);
    ok('A new suburb is added', sub.status < 300 && !!sub.body?.id, msgOf(sub));
    const types = (await api('GET', '/api/registers/street-types', null, gloria)).body || [];
    const ave = types.find((t) => /avenue/i.test(t.name));
    const st = await api('POST', '/api/registers/streets', { name: 'Wattle Grove', streetTypeId: ave?.id, suburbId: sub.body?.id }, gloria);
    ok('…and a street on it', st.status < 300 && !!st.body?.id, msgOf(st));
    ok('…and the new street is found straight away', (await labels('Wattle Grove Avenue Blossom Ridge')).some((l) => /^Wattle Grove Ave, Blossom Ridge 2351/.test(l)));
    const form = read('apps/web/src/StructuredAddress.tsx');
    ok('The property form offers to add a street that is not listed', /Add it as a new street/.test(form) && /api\.createStreet\(/.test(form));
    ok('…with its suburb, from the list or new', /A suburb that is not in this list/.test(form) && /api\.createSuburb\(/.test(form));
    ok('…and picks the new street once it is added', /pickStreet\(\{ label, streetId: made\.id \}\)/.test(form));
  } catch (e) {
    fail++; fails.push('crashed: ' + e.message); console.error(e);
  }
  await cleanup(admin);
  console.log(`\n  PROPERTY ADDRESS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
