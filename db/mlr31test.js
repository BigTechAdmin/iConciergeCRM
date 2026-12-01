/* =============================================================================
 * LGERP build 31: street, level and unit types the council defines, and address
 * matching that reads the street type list.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr31-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr31test';
const PORT = 4437;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 31 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);
    const key = async (a) => (await one(`SELECT property.address_key($1) AS k`, [a])).k;

    /* ===================================================================== */
    section('1. Each council has the defaults');
    const st = await G('/api/address-types/street');
    const codes = (st.body || []).map((t) => t.code);
    ok('The six street types it had are kept', ['ST', 'RD', 'AVE', 'LANE', 'PL', 'CRES'].every((c) => codes.includes(c)));
    const extra = ['DR','CCT','BLVD','CT','CL','PDE','HWY','TCE','WAY','TRK','WALK','ESP','GR','RISE','ROW','SQ','LOOP','PKT','PROM','PWY','GDNS','HTS','VW','RDG'];
    ok('…and the 24 more asked for are there, with their names and abbreviations', extra.every((c) => codes.includes(c)) && (st.body || []).some((t) => t.code === 'ESP' && t.name === 'Esplanade' && t.abbreviation === 'Esp') && (st.body || []).some((t) => t.code === 'RDG' && t.name === 'Ridge' && t.abbreviation === 'Rdg'), `${codes.length} types`);
    ok('Each shows how many streets and properties use it', (st.body || []).every((t) => Number.isInteger(t.properties) && Number.isInteger(t.streets)) && (st.body || []).some((t) => t.properties > 0));
    const lv = (await G('/api/address-types/level')).body || [], un = (await G('/api/address-types/unit')).body || [];
    ok('Level and unit types are the same kind of list, with their defaults', ['L', 'G', 'B'].every((c) => lv.some((t) => t.code === c)) && ['U', 'SHOP', 'SE'].every((c) => un.some((t) => t.code === c)) && lv.every((t) => Number.isInteger(t.properties)));
    ok('The other spellings the old matching knew are kept (av, cr, bvd, ln)', [['AVE', 'av'], ['CRES', 'cr'], ['BLVD', 'bvd'], ['LANE', 'ln']].every(([c, a]) => (st.body || []).find((t) => t.code === c)?.aliases?.includes(a)));
    const bad = await G('/api/address-types/colour');
    ok('A list that is not one of the three is refused', bad.status === 404);

    /* ===================================================================== */
    section('2. Address matching reads the list');
    const pairs = [['2 Worth St, Chullora NSW 2190', '2 worth street chullora'], ['9 Poplar Av Elizabeth Hills', '9 poplar avenue elizabeth hills'], ['3 Kurrajong Cr', '3 kurrajong crescent'],
      ['1 Grand Bvd', '1 grand boulevard'], ['4 Dog Ln', '4 dog lane'], ['8 Lake Cct', '8 lake circuit'], ['12 Ocean Esp', '12 ocean esplanade'], ['2/14 High St, Camden NSW 2570', '2/14 high street camden']];
    let same = true; for (const [a, b] of pairs) if ((await key(a)) !== (await key(b))) { same = false; console.log('   differs:', a, '|', await key(a), '|', await key(b)); }
    ok('Every abbreviation the old matching spelt out still matches, and Esp now does too', same);
    ok('Before a council adds Glen, "5 Ferny Gln" does not match "5 Ferny Glen"', (await key('5 Ferny Gln, Armidale')) !== (await key('5 Ferny Glen Armidale')));
    const prop = await one(`SELECT id FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    // A street whose name was written with "Gln" before the council had a Glen type.
    const sub = await one(`SELECT s.suburb_id, su.name AS suburb FROM property.property p JOIN property.street s ON s.id=p.street_id JOIN property.suburb su ON su.id=s.suburb_id WHERE p.id=$1`, [prop.id]);
    const fern = await one(`INSERT INTO property.street (name, street_type_id, suburb_id) VALUES ('Ferny Gln', NULL, $1) RETURNING id`, [sub.suburb_id]);
    await tdb.query(`UPDATE property.property SET street_id=$2, house_number='5' WHERE id=$1`, [prop.id, fern.id]).catch(async () => tdb.query(`UPDATE property.property SET street_id=$2 WHERE id=$1`, [prop.id, fern.id]));
    const stored = (await one(`SELECT formatted_address FROM property.property WHERE id=$1`, [prop.id])).formatted_address;
    const find = async (typed) => { await tdb.query('SET enable_seqscan = off'); const r = (await tdb.query(`SELECT id FROM property.property WHERE status='active' AND property.address_key(formatted_address) = property.address_key($1)`, [typed])).rows; await tdb.query('SET enable_seqscan = on'); return r.map((x) => x.id); };
    ok('…and a resident typing it is not linked to the property', !(await find(stored.replace(/Gln/, 'Glen'))).includes(prop.id), stored);
    const gln = await P('/api/address-types/street', { code: 'GLN', name: 'Glen', abbreviation: 'Gln', aliases: 'gl' });
    ok('An administrator adds Glen, abbreviation Gln, with "gl" as another spelling', gln.status < 300, msgOf(gln));
    ok('Now "5 Ferny Glen" and "5 Ferny Gl" match "5 Ferny Gln"', (await key('5 Ferny Gln, Armidale')) === (await key('5 Ferny Glen Armidale')) && (await key('5 ferny gl armidale')) === (await key('5 Ferny Glen Armidale')));
    ok('…and the address index was rebuilt, so the resident is linked to the property', (await find(stored.replace(/Gln/, 'Glen'))).includes(prop.id));

    /* ===================================================================== */
    section('3. The rules of the form');
    const dup = await P('/api/address-types/street', { code: 'gln', name: 'Glen again', abbreviation: 'Gn' });
    ok('A code already used is refused, whatever its case', dup.status === 400 && /already used by Glen/.test(msgOf(dup)), msgOf(dup));
    const clash = await P('/api/address-types/street', { code: 'DRV', name: 'Driveway', abbreviation: 'Dr' });
    ok('An abbreviation another type already stands for is refused, so "Dr" means one thing', clash.status === 400 && /already stands for Drive/.test(msgOf(clash)), msgOf(clash));
    const noName = await P('/api/address-types/unit', { code: 'X', abbreviation: 'X' });
    ok('A name is required', noName.status === 400 && /name/.test(msgOf(noName)));
    const badCode = await P('/api/address-types/unit', { code: 'A B', name: 'Bad', abbreviation: 'B' });
    ok('A code is letters and numbers only', badCode.status === 400);
    const kiosk = await P('/api/address-types/unit', { code: 'CPK', name: 'Car Park', abbreviation: 'Cpk' });
    ok('A unit type is added the same way', kiosk.status < 300 && ((await G('/api/address-types/unit')).body || []).some((t) => t.code === 'CPK'), msgOf(kiosk));
    const glnId = gln.body.id;
    const rename = await PUT(`/api/address-types/street/${glnId}`, { code: 'GLEN', name: 'Glen', abbreviation: 'Gln' });
    ok('The code cannot be changed once it exists', rename.status === 400 && /cannot be changed/.test(msgOf(rename)));
    const edit = await PUT(`/api/address-types/street/${glnId}`, { name: 'Glen', abbreviation: 'Gln', aliases: ['gl', 'glenn'] });
    ok('The other spellings can be changed', edit.status < 300 && (await key('5 Ferny Glenn Armidale')) === (await key('5 Ferny Glen Armidale')));

    /* ===================================================================== */
    section('4. Deactivate, never delete');
    const stType = ((await G('/api/address-types/street')).body || []).find((t) => t.code === 'ST');
    const before = stType.properties;
    const de = await P(`/api/address-types/street/${stType.id}/deactivate`, {});
    ok('Street is deactivated', de.status < 300 && de.body.isActive === false, msgOf(de));
    const after = ((await G('/api/address-types/street')).body || []).find((t) => t.code === 'ST');
    ok('…it is still on the list, and every street and property that has it keeps it', !!after && after.isActive === false && after.properties === before && before > 0, `${before} properties`);
    const offered = (await G('/api/registers/street-types')).body || [];
    ok('…it is no longer offered on forms', !offered.some((t) => t.code === 'ST'));
    ok('…and addresses that carry it still match', (await key('2 Worth St, Chullora')) === (await key('2 worth street chullora')));
    const re = await P(`/api/address-types/street/${stType.id}/activate`, {});
    ok('It can be reactivated', re.status < 300 && re.body.isActive === true);
    const routes = read(path.join(API, 'grid', 'address-types.controller.ts'));
    ok('There is no route to delete a type', !/@Delete/.test(routes));

    /* ===================================================================== */
    section('5. Administrators only, and every change logged');
    const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ('role_viewer31','Viewer 31',$1) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, [['property.view', 'property.edit']])).id;
    await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password) VALUES ('viewer31','viewer31@council.example','Viewer', crypt('Test-pass-2026!', gen_salt('bf', 8)), $1, true, false) ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [role]);
    const vt = await login('viewer31', 'Test-pass-2026!');
    const vList = await G('/api/address-types/street', vt);
    const vAdd = await P('/api/address-types/street', { code: 'NOOK', name: 'Nook', abbreviation: 'Nk' }, vt);
    const vDe = await P(`/api/address-types/street/${glnId}/deactivate`, {}, vt);
    ok('A property officer who is not an administrator can see the lists', !!vt && vList.status === 200);
    ok('…but cannot add, change or deactivate a type', vAdd.status === 403 && vDe.status === 403, `${vAdd.status} ${vDe.status}`);
    const gloria = await one(`SELECT id FROM platform.app_user WHERE username='gloria'`);
    const logged = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE changed_by IS NULL)::int AS anon FROM audit.audit_log WHERE entity_table='street_type' AND record_id=$1::text`, [glnId]);
    ok('Every change to a type is in the audit log, against the officer who made it', logged.n >= 2 && logged.anon === 0, JSON.stringify(logged));
    const who = await one(`SELECT created_by, updated_by FROM property.street_type WHERE id=$1`, [glnId]);
    ok('…and the type records who added it and who last changed it', who.created_by === gloria.id && who.updated_by === gloria.id);

    /* ===================================================================== */
    section('6. The resident request matcher reads the list too');
    const ps = read(path.join(API, 'portal', 'portal.service.ts'));
    ok('The address pattern is built from the council\'s street types, and read again at once after a change', /addressPatternFor\(council\)/.test(ps) && /onStreetTypesChanged\(\(council\) => this\.streetPatternCache\.delete\(council\)\)/.test(ps));
    ok('…every place that finds or strips an address uses it', /this\.extractAddress\(text, addrPat\.re\)/.test(ps) && /this\.stripAddressForClassify\(text, addrPat\.re\)/.test(ps) && /this\.polishDescription\(text, address, addrPat\.words\)/.test(ps) && /this\.heuristicExtract\(text, intakeFields, addrPat\.re\)/.test(ps));
    ok('…and leaves out everyday words, so "20 sq metres" is never an address', /EVERYDAY_WORDS = new Set\(\[[^\]]*'sq'/.test(ps));
    const imp = read(path.join(API, 'imports', 'imports.service.ts'));
    ok('An import finds a street type by its other spellings too', /lower\(\$1\) = ANY\(aliases\)/.test(imp));

    /* ===================================================================== */
    section('7. The screen, the migration and the words');
    const ws = read(path.join(WEB, 'AddressTypes.tsx'));
    const app = code(path.join(WEB, 'App.tsx'));
    ok('Streets has Address Types, with tabs for street, level and unit types', /key: 'addresstypes', label: 'Address Types'/.test(app) && /label: 'Street Types'/.test(ws) && /label: 'Level Types'/.test(ws) && /label: 'Unit Types'/.test(ws));
    ok('…editing is for administrators', /<AddressTypes key=\{viewKey\} canEdit=\{can\('admin\.config'\)\} \/>/.test(app));
    ok('…the list shows the code, name, abbreviation and how many streets and properties use each', ["key: 'code'", "key: 'name'", "key: 'abbreviation'", "key: 'streets'", "key: 'properties'"].every((k) => ws.includes(k)));
    ok('…deactivating asks first and says the records keep their type', /Deactivate the \$\{list\.one\}/.test(ws) && /keep it/.test(ws));
    ok('…and the code is read only once a type exists', /readOnly aria-readonly="true"/.test(ws));
    const mig = read(path.join(__dirname, 'migrations', '0493_address_types_31.sql'));
    ok('The migration adds the defaults without touching a type the council already has', /ON CONFLICT \(code\) DO NOTHING/.test(mig) && !/DELETE FROM|\bTRUNCATE\b|DROP TABLE/i.test(mig));
    await tdb.query(mig);
    ok('…and running it again is harmless (Glen and the council\'s changes stay)', !!(await one(`SELECT 1 FROM property.street_type WHERE code='GLN' AND aliases @> ARRAY['glenn']`)));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-31', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-31'));
    const words = [ws, mig, read(path.join(API, 'grid', 'address-types.service.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
