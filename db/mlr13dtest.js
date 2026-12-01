/* =============================================================================
 * LGERP: the Market Leadership Requirements, third delivery (build 13d).
 *
 *   1. The state rules (ML-10 to ML-15): a pack for every state, the council's
 *      own state chosen from its setting, every area awaiting a practitioner
 *      check until one is recorded, a check that belongs to its state, and
 *      only an administrator may read or record them.
 *   2. What follows the state: the default fines agency and the levy name on
 *      the rate notice, with a council's own entries left alone.
 *   3. Ask iConcierge and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr13d-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr13dtest';
const PORT = 4394;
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


let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Market Leadership 13d self-test, building a throwaway test database…');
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
    const nadia = await login('nadia', 'lgerp');
    const mai = await login('mai', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);

    section('1. The state rules (ML-10 to ML-15)');
    const R = '/api/config/state-rules';
    // The routes, in full: GET /api/config/state-rules/states, GET /api/config/state-rules/VIC,
    // POST /api/config/state-rules/NSW/rating/check and DELETE /api/config/state-rules/NSW/rating/check.
    {
      const cur = await G(R);
      ok('The council\'s own state is shown, NSW for the demonstration council', cur.status === 200 && cur.body.state === 'NSW' && cur.body.current === true, msgOf(cur));
      ok('…with all seven areas, each awaiting a practitioner check', cur.body.areas.length === 7 && cur.body.areas.every((a) => a.status === 'awaiting' && /Awaiting practitioner check by/.test(a.statusText)) && cur.body.checked === 0);
      const fines = cur.body.areas.find((a) => a.key === 'fines');
      ok('NSW unpaid fines go to Revenue NSW', fines.rows.some(([k, v]) => k === 'Enforcement agency' && v === 'Revenue NSW'));
      const st = await G('/api/config/state-rules/states');
      ok('There is a pack for every state and territory', st.status === 200 && ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'].every((s) => st.body.some((x) => x.state === s)));
      const vic = await G('/api/config/state-rules/VIC');
      ok('Victoria can be looked at without changing anything, and says it does not apply', vic.status === 200 && vic.body.current === false && vic.body.areas.find((a) => a.key === 'levy').rows.some(([, v]) => /Emergency Services and Volunteers Fund/.test(v)));
      const act = await G(`${R}/ACT`);
      ok('The ACT says it has no local councils', act.body.hasCouncils === false);
      const bad = await G(`${R}/XYZ`);
      ok('A state that does not exist is refused, naming the packs', bad.status === 404 && /NSW, VIC/.test(msgOf(bad)));
      const noName = await P(`${R}/NSW/rating/check`, { checkedOn: '2026-11-01' });
      ok('A check without the practitioner\'s name is refused in a sentence', noName.status === 400 && /name of the practitioner/.test(msgOf(noName)));
      const future = await P(`${R}/NSW/rating/check`, { checkedName: 'Robin Rates', checkedOn: '2999-01-01' });
      ok('…and one dated in the future', future.status === 400 && /future/.test(msgOf(future)));
      const badArea = await P(`${R}/NSW/parking/check`, { checkedName: 'x', checkedOn: '2026-11-01' });
      ok('…and an area that does not exist', badArea.status === 400);
      const c1 = await P('/api/config/state-rules/NSW/rating/check', { checkedName: 'Robin Rates', checkedRole: 'Rates Coordinator', checkedOn: '2026-11-01', reference: 'FN-2026/114' });
      const ra = c1.body?.areas?.find((a) => a.key === 'rating');
      ok('The rates practitioner\'s check is recorded, with who, role, date and reference', c1.status === 200 && ra.status === 'checked' && ra.statusText === 'Checked by Robin Rates (Rates Coordinator) on 01/11/2026, FN-2026/114.' && c1.body.checked === 1, ra?.statusText);
      const audit = await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table='jurisdiction_check' AND changed_by IS NOT NULL`);
      ok('…and the check is in the audit trail with the officer who recorded it', Number(audit.n) >= 1);
      const again = await P(`${R}/NSW/rating/check`, { checkedName: 'Robin Rates', checkedOn: '2026-11-02' });
      ok('Recording it again replaces the check rather than adding a second', Number((await one(`SELECT count(*) AS n FROM property.jurisdiction_check WHERE state='NSW' AND area='rating'`)).n) === 1 && again.body.areas.find((a) => a.key === 'rating').check.checkedOn === '2026-11-02');
      const cl = await api('DELETE', '/api/config/state-rules/NSW/rating/check', null, staff);
      ok('A check can be cleared, and the area awaits a check again', cl.status === 200 && cl.body.areas.find((a) => a.key === 'rating').status === 'awaiting');
      await P(`${R}/NSW/fines/check`, { checkedName: 'Casey Compliance', checkedOn: '2026-11-01' });
      const m = await G(R, mai);
      const mp = await P(`${R}/NSW/fines/check`, { checkedName: 'x', checkedOn: '2026-11-01' }, mai);
      ok('Only an administrator reads or records the state rules', m.status === 403 && mp.status === 403, `${m.status} ${mp.status}`);
    }

    /* ===================================================================== */
    section('2. What follows the state');
    {
      const s0 = await G('/api/infringements/settings');
      ok('In NSW the enforcement agency is Revenue NSW, as before', s0.body?.enforcementAgency === 'Revenue NSW' && !s0.body.agencyFromStatePack);
      await tdb.query(`UPDATE platform.council SET jurisdiction='VIC'`);
      const cur = await G(R);
      ok('With the council in Victoria, the Victorian pack is the council\'s', cur.body.state === 'VIC' && cur.body.current === true);
      ok('…and the NSW check does not carry over: a check belongs to its state', cur.body.checked === 0);
      const s1 = await G('/api/infringements/settings');
      ok('A Victorian council that has not typed its own agency is given Fines Victoria, and told why', s1.body?.enforcementAgency === 'Fines Victoria' && s1.body.agencyFromStatePack === true, JSON.stringify(s1.body));
      const upd = await tdb.query(`UPDATE property.infringement_settings SET enforcement_agency='Our own agency' WHERE id=1`);
      if (!upd.rowCount) await api('PUT', '/api/infringements/settings', { enforcementAgency: 'Our own agency' }, staff);
      const s2 = await G('/api/infringements/settings');
      ok('…but an agency the council typed itself is left alone', s2.body?.enforcementAgency === 'Our own agency' && !s2.body.agencyFromStatePack);
      await tdb.query(`UPDATE platform.council SET jurisdiction='QLD'`);
      await tdb.query(`UPDATE property.infringement_settings SET enforcement_agency='Revenue NSW'`);
      const s3 = await G('/api/infringements/settings');
      ok('In Queensland it is SPER', /SPER/.test(s3.body?.enforcementAgency || ''));
      await tdb.query(`UPDATE platform.council SET jurisdiction='NSW'`);
      const np = read(path.join(API, 'rates', 'notice-production.service.ts'));
      ok('The rate notice names the state\'s own levy, and keeps the WA wording when there is none', /levy\.noticeName \|\| 'emergency services levy'/.test(np) && /The \$\{esc\(d\.levyName/.test(np));
      const prof = read(path.join(API, 'config', 'jurisdiction-profiles.ts'));
      ok('Western Australia\'s levy is still called the emergency services levy on the notice', /noticeName: 'emergency services levy'/.test(prof));
      ok('NSW and the NT put no state levy on the notice', /NSW:[\s\S]*?levy: \{ name: null, onNotice: false/.test(prof) && /NT:[\s\S]*?levy: \{ name: null, onNotice: false/.test(prof));
      ok('Every pack says it is awaiting a practitioner check until one is recorded', /AWAITING PRACTITIONER CHECK/.test(prof));
    }

    /* ===================================================================== */
    section('3. Ask iConcierge and the wording');
    {
      const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
      const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
      for (const m of ['record the practitioner check of the state rules', 'what is the fines agency for a victorian council', 'set up the emergency management levy']) {
        const r = await P('/api/assistant/staff/plan', { message: m, screens });
        ok(`"${m}" goes to Administration > Council Identity`, where(r.body) === 'Administration > Council Identity', String(where(r.body)));
      }
      const files = [path.join(API, 'config', 'jurisdiction-profiles.ts'), path.join(API, 'config', 'jurisdiction.service.ts'), path.join(WEB, 'StateRules.tsx'), path.join(ROOT, 'db', 'migrations', '0471_state_packs_13d.sql')];
      const dashes = files.filter((f) => /[–—]/.test(read(f)));
      ok('No long dashes in what was written for this build', !dashes.length, dashes.join(', '));
      const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
      const cov = read(path.join(ROOT, 'MODULE-COVERAGE.md'));
      ok(`The coverage record names this build (${ver}) and the state packs`, cov.includes(`This record matches build ${ver}.`) && /State packs \(since build crm-2026-11-13d\)/.test(cov));
      const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
      const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
      ok('What\'s New leads with this build without long dashes', top.includes(ver) && !/[–—]/.test(top));
    }
  } catch (e) {
    fail++; fails.push('unexpected error'); console.log('  ✗  unexpected error: ' + (e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed: ' + fails.join('; '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
