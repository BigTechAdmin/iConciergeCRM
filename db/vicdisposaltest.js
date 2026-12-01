/* =============================================================================
 * vicdisposaltest.js: the Victorian local government disposal authority
 * (PROV PROS 09/05, Variation 2) and the common administrative functions
 * authority (PROS 07/01), with the financial and procurement (PROS 25/06) and
 * human resources (PROS 24/03) authorities PROV moved out of it, shipped,
 * transcribed and in force only for a Victorian council (BTC-SPEC-CRM-001,
 * CRM-12; migration 0341, seeds 0180 to 0183).
 *
 * Routes this suite names:
 *   PATCH /api/config/council-identity
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_vicdisposaltest';
const PORT = 4319;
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
  console.log('iConciergeCRM Victorian disposal authority self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
  const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };

  try {
    section('1. Transcribed from the file PROV publishes, not typed');
    let gen = '';
    try { gen = execSync('node gen-vic-authority-seed.js --check', { cwd: __dirname, encoding: 'utf8' }); } catch (e) { gen = String(e.stdout || e.message); }
    ok('The shipped seed is exactly what the PROV file produces', /matches/.test(gen), gen.trim());
    const a = await one(`SELECT * FROM disposal.authority WHERE number='PROS 09/05'`);
    ok('PROS 09/05 ships, named and attributed to Public Record Office Victoria', a?.title === 'Retention and Disposal Authority for Records of Local Government Functions'
      && a.issuer === 'Public Record Office Victoria' && a.jurisdiction === 'VIC' && a.is_shipped && a.class_load_state === 'loaded');
    const n = await one(`SELECT count(*)::int AS rows, count(*) FILTER (WHERE is_heading)::int AS heads, count(*) FILTER (WHERE requires_review)::int AS review,
      count(*) FILTER (WHERE disposal_action='required_as_state_archive')::int AS archives FROM disposal.class WHERE authority_id=$1`, [a.id]);
    ok('Every row of the authority is there: 251 rows, 62 headings (12 functions and their activities)', n.rows === 251 && n.heads === 62, JSON.stringify(n));
    ok('…33 classes required as State archives', n.archives === 33);
    ok('…and 9 retention periods that run from a named event', Number(await val(`SELECT count(*) FROM disposal.class_trigger t JOIN disposal.class c ON c.id=t.class_id WHERE c.authority_id=$1`, [a.id])) === 9);
    ok('Every NSW class is still there too', Number(await val(`SELECT count(*) FROM disposal.class c JOIN disposal.authority x ON x.id=c.authority_id WHERE x.jurisdiction='NSW'`)) === 1491);
    ok('…and the WA one', Number(await val(`SELECT count(*) FROM disposal.class c JOIN disposal.authority x ON x.id=c.authority_id WHERE x.number='DA 2023-005'`)) === 590);
    const c731 = await one(`SELECT c.*, t.years, t.months, t.trigger_field FROM disposal.class c JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='7.3.1'`, [a.id]);
    ok('Class 7.3.1 is destroyed 15 years after action completed', c731?.disposal_action === 'destroy' && c731.years === 15 && c731.months === 0 && c731.trigger_field === 'action_completed'
      && /Destroy 15 years after action completed/.test(c731.retention_note));
    const c911 = await one(`SELECT t.years, t.trigger_field FROM disposal.class c JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='9.1.1'`, [a.id]);
    ok('"Superseded" is its own trigger', c911?.years === 0 && c911.trigger_field === 'DateSuperseded');
    const c111 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='1.1.1'`, [a.id]);
    ok('A period whose event is stated only in words (25 years after the dog was first registered) is left for an officer, never turned into a date',
      c111?.requires_review === true && c111.retention_years == null && /25 years after initial registration of the dog/.test(c111.retention_note)
      && Number(await val(`SELECT count(*) FROM disposal.class_trigger WHERE class_id=$1`, [c111.id])) === 0);
    const c841 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='8.4.1'`, [a.id]);
    ok('Council minutes are required as State archives', c841?.disposal_action === 'required_as_state_archive' && c841.retain_style === 1 && /Master set of minutes/.test(c841.description));
    const h12 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='12.1'`, [a.id]);
    ok('Activities are headings under their function', h12?.is_heading && h12.parent_class_no === '12'
      && (await one(`SELECT parent_class_no FROM disposal.class WHERE authority_id=$1 AND class_no='12.1.1'`, [a.id]))?.parent_class_no === '12.1');
    section('1b. PROS 07/01, common administrative functions, transcribed from PROV\'s file too');
    let gen2 = '';
    try { gen2 = execSync('node gen-vic-common-authority-seed.js --check', { cwd: __dirname, encoding: 'utf8' }); } catch (e) { gen2 = String(e.stdout || e.message); }
    ok('The shipped PROS 07/01 seed is exactly what the PROV file produces', /matches/.test(gen2), gen2.trim());
    const ca = await one(`SELECT * FROM disposal.authority WHERE number='PROS 07/01'`);
    ok('PROS 07/01 ships, named and attributed to Public Record Office Victoria', ca?.title === 'General Retention and Disposal Authority for Records of Common Administrative Functions'
      && ca.issuer === 'Public Record Office Victoria' && ca.jurisdiction === 'VIC' && ca.is_shipped && ca.class_load_state === 'loaded');
    const n2 = await one(`SELECT count(*)::int AS rows, count(*) FILTER (WHERE is_heading)::int AS heads, count(*) FILTER (WHERE NOT is_active)::int AS off,
      count(*) FILTER (WHERE requires_review AND is_active)::int AS review, count(*) FILTER (WHERE disposal_action='required_as_state_archive')::int AS archives
      FROM disposal.class WHERE authority_id=$1`, [ca.id]);
    ok('Every row of the file is there: 357 rows, 107 headings', n2.rows === 357 && n2.heads === 107, JSON.stringify(n2));
    ok('…49 classes required as State archives, however the file spells it', n2.archives === 49);
    ok('…53 retention periods that run from a named event', Number(await val(`SELECT count(*) FROM disposal.class_trigger t JOIN disposal.class c ON c.id=t.class_id WHERE c.authority_id=$1`, [ca.id])) === 53);
    ok('…and 133 classes whose event is in words, left for an officer', n2.review === 133);
    const v710 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='7.10'`, [ca.id]);
    ok('The activity the spreadsheet held as the number 7.1 is 7.10 (Visits), with its own classes beneath it, and the real 7.1 is still 7.1',
      v710?.title === 'Visits' && v710.is_heading
      && (await one(`SELECT parent_class_no FROM disposal.class WHERE authority_id=$1 AND class_no='7.10.1'`, [ca.id]))?.parent_class_no === '7.10'
      && (await one(`SELECT title FROM disposal.class WHERE authority_id=$1 AND class_no='7.1'`, [ca.id]))?.title === 'Addresses (presentations)');
    ok('…as are 9.10, 14.10 and 19.10', Number(await val(`SELECT count(*) FROM disposal.class WHERE authority_id=$1 AND class_no IN ('9.10','14.10','19.10') AND is_heading`, [ca.id])) === 3);
    const fin = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='5'`, [ca.id]);
    ok('Financial management, which PROV moved to PROS 25/06, is kept with PROV\'s pointer but switched off, so nothing can be sentenced to it',
      fin && !fin.is_active && !fin.is_heading && fin.disposal_action === 'retain_in_agency' && /PROS 25\/06/.test(fin.retention_note));
    ok('…15 such pointers in all (replaced functions and activities, and two "use" cross-references)', n2.off === 15);
    const c1422 = await one(`SELECT * FROM disposal.class WHERE authority_id=$1 AND class_no='14.2.2'`, [ca.id]);
    ok('Property deeds pass to the new owner, and an officer decides when', c1422?.disposal_action === 'transfer' && c1422.requires_review && /Transfer to new owner/.test(c1422.retention_note));
    const c112 = await one(`SELECT c.*, t.years, t.trigger_field FROM disposal.class c JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no='1.1.2'`, [ca.id]);
    ok('Class 1.1.2 (unsuccessful committee nominations) is destroyed 2 years after action completed', c112?.disposal_action === 'destroy' && c112.years === 2 && c112.trigger_field === 'action_completed');
    ok('Committee minutes (1.1.3) are required as State archives', (await one(`SELECT disposal_action FROM disposal.class WHERE authority_id=$1 AND class_no='1.1.3'`, [ca.id]))?.disposal_action === 'required_as_state_archive');
    ok('No HTML or non-breaking space survives in PROS 07/01 either', Number(await val(`SELECT count(*) FROM disposal.class WHERE authority_id=$1 AND (description ~ '<[a-z/]' OR description ~ E'\\u00a0')`, [ca.id])) === 0);
    ok('A NSW council has PROS 07/01, but not in force', ca.status === 'draft');
    ok('No HTML or non-breaking space from the publisher\'s system survives in a description', Number(await val(`SELECT count(*) FROM disposal.class WHERE authority_id=$1 AND (description ~ '<[a-z/]' OR description ~ E'\\u00a0')`, [a.id])) === 0);

    section('1c. PROS 25/06 (finance and procurement) and PROS 24/03 (human resources), transcribed from PROV\'s files');
    let gen3 = '';
    try { gen3 = execSync('node gen-vic-finance-hr-authority-seed.js --check', { cwd: __dirname, encoding: 'utf8' }); } catch (e) { gen3 = String(e.stdout || e.message); }
    ok('Both shipped seeds are exactly what the PROV files produce', (gen3.match(/matches/g) || []).length === 2, gen3.trim());
    const fp = await one(`SELECT * FROM disposal.authority WHERE number='PROS 25/06'`);
    const hr = await one(`SELECT * FROM disposal.authority WHERE number='PROS 24/03'`);
    ok('PROS 25/06 ships, named and attributed to Public Record Office Victoria', fp?.title === 'Retention and Disposal Authority for Financial and Procurement Records'
      && fp.issuer === 'Public Record Office Victoria' && fp.jurisdiction === 'VIC' && fp.is_shipped && fp.status === 'draft');
    ok('PROS 24/03 ships, named and attributed to Public Record Office Victoria', hr?.title === 'Retention and Disposal Authority for Human Resources and Employee Records'
      && hr.issuer === 'Public Record Office Victoria' && hr.jurisdiction === 'VIC' && hr.is_shipped && hr.status === 'draft');
    const cnt = async (id) => one(`SELECT count(*) FILTER (WHERE is_heading)::int AS heads, count(*) FILTER (WHERE NOT is_heading)::int AS classes,
      count(*) FILTER (WHERE requires_review)::int AS review, count(*) FILTER (WHERE disposal_action='required_as_state_archive')::int AS archives FROM disposal.class WHERE authority_id=$1`, [id]);
    const nf = await cnt(fp.id); const nh = await cnt(hr.id);
    ok('PROS 25/06: 5 functions, 11 classes, 1 left for an officer, no State archives', nf.heads === 5 && nf.classes === 11 && nf.review === 1 && nf.archives === 0, JSON.stringify(nf));
    ok('PROS 24/03: 5 functions, 18 classes, 4 left for an officer, 2 State archives', nh.heads === 5 && nh.classes === 18 && nh.review === 4 && nh.archives === 2, JSON.stringify(nh));
    const leg = async (id, no) => one(`SELECT c.*, t.years, t.months, t.trigger_field, t.user_date_name FROM disposal.class c LEFT JOIN disposal.class_trigger t ON t.class_id=c.id WHERE c.authority_id=$1 AND c.class_no=$2`, [id, no]);
    const q13 = await leg(fp.id, '1.3');
    ok('Cardholder data (25/06 1.3) keeps PROV\'s 3 months and its event in words, for an officer', q13?.requires_review && q13.disposal_action === 'destroy' && /3 months: last business, legal and\/or regulatory action/.test(q13.retention_note));
    const q31 = await leg(fp.id, '3.1');
    ok('Asset records (25/06 3.1) are destroyed 30 years after the asset\'s disposal date', q31?.years === 30 && q31.trigger_field === 'UserDefined' && q31.user_date_name === 'Disposal Date');
    const q12 = await leg(fp.id, '1.2');
    ok('Financial records (25/06 1.2) are destroyed 7 years after action completed, under Financial Management', q12?.years === 7 && q12.trigger_field === 'action_completed' && q12.function_name === 'FINANCIAL MANAGEMENT' && q12.parent_class_no === '1');
    const p12 = await leg(hr.id, '1.2');
    ok('The personnel file (24/03 1.2) is kept until 100 years after date of birth', p12?.title === 'Long-Term Records' && p12.years === 100 && p12.user_date_name === 'Date of Birth');
    const p13 = await leg(hr.id, '1.3');
    ok('Medium-term employment records (24/03 1.3) are kept 15 years after separation', p13?.years === 15 && p13.user_date_name === 'Date of Separation');
    const p16 = await leg(hr.id, '1.6');
    ok('Unsuccessful job applications (24/03 1.6) are kept 6 months', p16?.years === 0 && p16.months === 6 && p16.trigger_field === 'action_completed');
    ok('Summary employment details and industrial relations records of continuing value are State archives', (await leg(hr.id, '1.1'))?.disposal_action === 'required_as_state_archive' && (await leg(hr.id, '3.1'))?.disposal_action === 'required_as_state_archive');
    ok('Police checks (24/03 1.7) follow the service provider agreement, so an officer sentences them', (await leg(hr.id, '1.7'))?.requires_review);
    ok('No HTML entity, non-breaking space or garbled character survives in either', Number(await val(`SELECT count(*) FROM disposal.class WHERE authority_id IN ($1,$2) AND (description ~ '&[a-z]+;' OR description ~ E'\\u00a0' OR description ~ E'\\u00e2')`, [fp.id, hr.id])) === 0);

    section('2. In force only for a Victorian council');
    ok('A NSW council has it, but not in force', a.status === 'draft');
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    let r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'VIC' }, tok);
    ok('Council Details changes the council\'s state to Victoria', r.status < 300, String(r.body?.message || r.text).slice(0, 200));
    ok('…and PROS 09/05 comes into force', (await one(`SELECT status FROM disposal.authority WHERE number='PROS 09/05'`))?.status === 'in_force');
    ok('…and PROS 07/01 with it', (await one(`SELECT status FROM disposal.authority WHERE number='PROS 07/01'`))?.status === 'in_force');
    ok('…and PROS 25/06 and PROS 24/03 too', Number(await val(`SELECT count(*) FROM disposal.authority WHERE number IN ('PROS 25/06','PROS 24/03') AND status='in_force'`)) === 2);
    ok('…and the NSW and WA authorities go out of force', Number(await val(`SELECT count(*) FROM disposal.authority WHERE jurisdiction IN ('NSW','WA') AND is_shipped AND status='in_force'`)) === 0);
    ok('The privacy breach register follows the state too', (await api('GET', '/api/privacy/breaches/options', null, tok)).body?.defaultScheme === 'vic_ovic');
    const cls = await api('GET', `/api/disposal/classes?authorityId=${a.id}&limit=1000`, null, tok);
    ok('Its classes can be listed for assigning to records', cls.status === 200 && JSON.stringify(cls.body).includes('7.3.1'), `HTTP ${cls.status}`);
    ok('"Victoria" written out in full works too', (await api('PATCH', '/api/config/council-identity', { jurisdiction: 'Victoria' }, tok)).status < 300
      && (await one(`SELECT status FROM disposal.authority WHERE number='PROS 09/05'`))?.status === 'in_force');
    r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'NSW' }, tok);
    ok('Back to NSW, PROS 09/05 is out of force and the NSW authorities are in force again',
      r.status < 300 && (await one(`SELECT status FROM disposal.authority WHERE number='PROS 09/05'`))?.status === 'draft'
      && Number(await val(`SELECT count(*) FROM disposal.authority WHERE jurisdiction='NSW' AND is_shipped AND status='in_force'`)) === 10);
    ok('…and PROS 07/01 is out of force too', (await one(`SELECT status FROM disposal.authority WHERE number='PROS 07/01'`))?.status === 'draft');
    ok('…and PROS 25/06 and PROS 24/03', Number(await val(`SELECT count(*) FROM disposal.authority WHERE number IN ('PROS 25/06','PROS 24/03') AND status='draft'`)) === 2);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  VIC DISPOSAL AUTHORITY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
