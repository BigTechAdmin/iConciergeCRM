/* =============================================================================
 * wadisposaltest.js: the WA local government disposal authority (DA 2023-005)
 * shipped, transcribed and in force only for a WA council (WP18.09, WP18.05;
 * migration 0341, seed 0171).
 *
 * Routes this suite names:
 *   PATCH /api/config/council-identity
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_wadisposaltest';
const PORT = 4252;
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
  console.log('LGERP WA disposal authority self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
  const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };

  try {
    section('1. Transcribed from the published file, not typed');
    let gen = '';
    try { gen = execSync('node gen-wa-authority-seed.js --check', { cwd: __dirname, encoding: 'utf8' }); } catch (e) { gen = String(e.stdout || e.message); }
    ok('The shipped seed is exactly what the State Records Office file produces', /matches/.test(gen), gen.trim());
    const a = await one(`SELECT * FROM disposal.authority WHERE number='DA 2023-005'`);
    ok('The WA authority ships, named and attributed to the State Records Office', a?.title === 'General Retention and Disposal Authority for Local Government Information'
      && a.issuer === 'State Records Office of Western Australia' && a.jurisdiction === 'WA' && a.is_shipped && a.class_load_state === 'loaded');
    const n = await one(`SELECT count(*)::int AS rows, count(*) FILTER (WHERE is_heading)::int AS heads, count(*) FILTER (WHERE requires_review)::int AS review
      FROM disposal.class WHERE authority_id=$1`, [a.id]);
    ok('Every row of the authority is there: 590 rows, 137 headings', n.rows === 590 && n.heads === 137, JSON.stringify(n));
    ok('Every NSW class is still there too', Number(await val(`SELECT count(*) FROM disposal.class c JOIN disposal.authority x ON x.id=c.authority_id WHERE x.jurisdiction='NSW'`)) === 1491);
    const c22 = await one(`SELECT c.*, t.years, t.months, t.trigger_field FROM disposal.class c LEFT JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='2.2'`, [a.id]);
    ok('Child abuse incident reports are kept 100 years after action completed, then destroyed', c22?.disposal_action === 'destroy' && c22.years === 100 && c22.months === 0
      && c22.trigger_field === 'action_completed' && /Retain 100 years after action completed/.test(c22.retention_note));
    const c616 = await one(`SELECT t.years, t.months FROM disposal.class c JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='61.6'`, [a.id]);
    ok('A period in months is kept as months', c616?.years === 0 && c616.months === 6);
    const c332 = await one(`SELECT t.years, t.trigger_field FROM disposal.class c JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='33.2'`, [a.id]);
    ok('"Superseded" is its own trigger', c332?.years === 7 && c332.trigger_field === 'DateSuperseded');
    const c23 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='2.3'`, [a.id]);
    ok('A period stated only in words is left for an officer, never turned into a date', c23?.requires_review === true && c23.retention_years == null
      && /7 years after child turns 18/.test(c23.retention_note) && Number(await val(`SELECT count(*) FROM disposal.class_trigger WHERE class_id=$1`, [c23.id])) === 0);
    ok('State archives are required as State archives', (await one(`SELECT disposal_action, retain_style FROM disposal.class WHERE authority_id=$1 AND class_no='2.1'`, [a.id]))?.disposal_action === 'required_as_state_archive');
    ok('"Retain in organisation" is kept permanently by the council', (await one(`SELECT disposal_action FROM disposal.class WHERE authority_id=$1 AND class_no='11.4'`, [a.id]))?.disposal_action === 'retain_permanently');
    const c185 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='18.4'`, [a.id]);
    ok('A class with an instruction but no disposal action ("return to applicant") is kept and reviewed, never destroyed', c185?.disposal_action === 'retain_in_agency' && c185.requires_review && !c185.is_heading);
    const h27 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='27.1'`, [a.id]);
    ok('Sub-functions are headings under their function', h27?.is_heading && h27.parent_class_no === '27'
      && (await one(`SELECT parent_class_no FROM disposal.class WHERE authority_id=$1 AND class_no='27.1.4'`, [a.id]))?.parent_class_no === '27.1');
    ok('No HTML from the publisher\'s system survives in a description', Number(await val(`SELECT count(*) FROM disposal.class WHERE authority_id=$1 AND (description ~ '<[a-z/]' OR description ~ E'\\u00a0')`, [a.id])) === 0);

    section('2. In force only for a WA council');
    ok('A NSW council has it, but not in force', a.status === 'draft');
    ok('…and its NSW authorities are in force', Number(await val(`SELECT count(*) FROM disposal.authority WHERE jurisdiction='NSW' AND is_shipped AND status='in_force'`)) === 10);
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const ga28 = await one(`SELECT a.id, c.id AS class_id FROM disposal.authority a JOIN disposal.class c ON c.authority_id=a.id AND NOT c.is_heading WHERE a.number='GA28' LIMIT 1`);
    let r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'WA' }, tok);
    ok('Council Details changes the council\'s state to WA', r.status < 300, String(r.body?.message || r.text).slice(0, 200));
    ok('…and the WA authority comes into force', (await one(`SELECT status FROM disposal.authority WHERE number='DA 2023-005'`))?.status === 'in_force');
    ok('…and the NSW authorities go out of force', Number(await val(`SELECT count(*) FROM disposal.authority WHERE jurisdiction='NSW' AND is_shipped AND status='in_force'`)) === 0);
    ok('The privacy breach register follows the state too', (await api('GET', '/api/privacy/breaches/options', null, tok)).body?.defaultScheme === 'wa_pris');
    r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'NSW' }, tok);
    ok('Back to NSW, the NSW authorities are in force again and the WA one is not',
      r.status < 300 && (await one(`SELECT status FROM disposal.authority WHERE number='DA 2023-005'`))?.status === 'draft'
      && Number(await val(`SELECT count(*) FROM disposal.authority WHERE jurisdiction='NSW' AND is_shipped AND status='in_force'`)) === 10);
    /* An authority with records sentenced against it is never taken out of force. */
    const cols = (await tdb.query(`SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema='disposal' AND table_name='record_sentence'`)).rows;
    const needed = cols.filter((x) => x.is_nullable === 'NO' && x.column_default == null).map((x) => x.column_name);
    let inserted = false;
    try {
      const vals = { blob_table: 'property.attachment', blob_column: 'data', row_id: '00000000-0000-0000-0000-000000000001', authority_id: ga28.id, class_id: ga28.class_id };
      const use = [...new Set([...needed.filter((k) => k in vals), 'authority_id', 'class_id'])];
      if (needed.every((k) => k in vals)) {
        await tdb.query(`INSERT INTO disposal.record_sentence (${use.join(',')}) VALUES (${use.map((_, i) => `$${i + 1}`).join(',')})`, use.map((k) => vals[k]));
        inserted = true;
      }
    } catch (e) { inserted = false; console.log("  (fixture: " + e.message + ")"); }
    if (inserted) {
      r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'WA' }, tok);
      ok('A NSW authority that records are sentenced against stays in force, and the council is told why',
        (await one(`SELECT status FROM disposal.authority WHERE number='GA28'`))?.status === 'in_force'
        && (r.body?.disposalNotes || []).some((x) => /GA28/.test(x) && /sentenced against it/.test(x)), JSON.stringify(r.body?.disposalNotes));
      ok('…while the rest go out of force', (await one(`SELECT status FROM disposal.authority WHERE number='FA450'`))?.status === 'draft');
      await api('PATCH', '/api/config/council-identity', { jurisdiction: 'NSW' }, tok);
    } else {
      ok('A sentenced record could be set up for the in-use check', false, `needed columns: ${needed.join(', ')}`);
    }
    ok('The state can be written out in full', (await api('PATCH', '/api/config/council-identity', { jurisdiction: 'Western Australia' }, tok)).status < 300
      && (await one(`SELECT status FROM disposal.authority WHERE number='DA 2023-005'`))?.status === 'in_force');
    await api('PATCH', '/api/config/council-identity', { jurisdiction: 'NSW' }, tok);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  WA DISPOSAL AUTHORITY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
