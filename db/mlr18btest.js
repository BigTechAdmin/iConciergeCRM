/* =============================================================================
 * LGERP build 18b: driver licences and photo identity cards.
 *
 *   1. Fees and rules the council confirms.
 *   2. Tests (a fail never counts) and issuing a licence on them.
 *   3. Renewing, demerit points to the council's threshold, an officer's
 *      suspension and its lifting, and printing the card in versions.
 *   4. Photo identity cards on proof of identity, and the council's rule.
 *   5. The resident's side: only their own licence, renewing on the same rule.
 *   6. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr18b-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr18btest';
const PORT = 4419;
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
  console.log('LGERP 18b self-test, building a throwaway test database…');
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



    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
    const [cA, cB, cC] = custs.map((r) => r.id);
    const today = plusDays(0);
    const inYears = (n, from = today) => { const [y, m, d] = from.split('-').map(Number); return ymd(new Date(y + n, m - 1, d)); };

    /* ===================================================================== */
    section('1. Fees and rules the council confirms');
    const f0 = await G('/api/driver-licences/fees');
    ok('Every licensing fee and rule is there, none confirmed', f0.status === 200 && f0.body.length === 14 && f0.body.every((f) => !f.confirmed));
    const early = await P('/api/driver-licences/tests', { customerId: cA, kind: 'knowledge', classCode: 'C', testedOn: today, examiner: 'x', result: 'pass' });
    ok('A test is not recorded until the council confirms its fee', early.status === 400 && /not confirmed the fee for a knowledge test/.test(msgOf(early)));
    const badRule = await PUT('/api/driver-licences/fees/photo_id_needs_no_licence', { amount: 3 });
    ok('A yes or no rule is 1 or 0', badRule.status === 400);
    for (const [code, amt] of [['licence:5', 180], ['licence:1', 60], ['class_add', 40], ['test:knowledge', 30], ['test:driving', 60], ['replacement', 25], ['photo_id:5', 50], ['photo_id_replacement', 20], ['test_valid_days', 180], ['eyesight_valid_days', 90], ['demerit_threshold', 13], ['demerit_years', 3], ['photo_id_needs_no_licence', 1]]) {
      await PUT(`/api/driver-licences/fees/${encodeURIComponent(code)}`, { amount: amt }); await P(`/api/driver-licences/fees/${encodeURIComponent(code)}/confirm`, {});
    }
    ok('The council sets and confirms them', (await G('/api/driver-licences/fees')).body.filter((f) => f.confirmed).length === 13);

    /* ===================================================================== */
    section('2. Tests and issuing');
    const t = (b) => P('/api/driver-licences/tests', { customerId: cA, examiner: 'Senior Examiner', testedOn: today, ...b });
    const noClass = await t({ kind: 'driving', result: 'pass' });
    ok('A knowledge or driving test is for a class', noClass.status === 400);
    const fut = await t({ kind: 'eyesight', result: 'pass', testedOn: plusDays(3) });
    ok('A test cannot be dated in the future', fut.status === 400);
    await t({ kind: 'knowledge', classCode: 'C', result: 'pass', testedOn: plusDays(-20) });
    await t({ kind: 'driving', classCode: 'C', result: 'fail', notes: 'Failed to give way' });
    const noEye = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C'], termYears: 5 });
    ok('A licence needs a recent passed eyesight check', noEye.status === 400 && /eyesight check in the last 90 days/.test(msgOf(noEye)), msgOf(noEye));
    await t({ kind: 'eyesight', result: 'pass', testedOn: plusDays(-10) });
    const noDrive = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C'], termYears: 5 });
    ok('…and a passed driving test for each class (a failed one never counts)', noDrive.status === 400 && /the driving test is missing/.test(msgOf(noDrive)), msgOf(noDrive));
    await t({ kind: 'driving', classCode: 'C', result: 'pass', testedOn: plusDays(-2) });
    const noR = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C', 'R'], termYears: 5 });
    ok('A class with no tests at all is named', noR.status === 400 && /Class R needs .*neither is on record/.test(msgOf(noR)));
    const badTerm = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C'], termYears: 3 });
    ok('A term whose fee is not confirmed cannot be issued', badTerm.status === 400 && /3 year licence/.test(msgOf(badTerm)));
    const iss = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C'], termYears: 5, conditions: 'S' });
    ok('A five year class C licence is issued with its own number, expiring five years from today', iss.status < 300 && /^DL\d+$/.test(iss.body.licenceNumber) && iss.body.expiresOn === inYears(5) && iss.body.classes.length === 1, msgOf(iss));
    const L = iss.body.id;
    const again = await P('/api/driver-licences/licences', { customerId: cA, classes: ['C'], termYears: 5 });
    ok('A person holds one live licence; a second is refused', again.status === 400 && /already holds licence/.test(msgOf(again)));
    await t({ kind: 'knowledge', classCode: 'R', result: 'pass' }); await t({ kind: 'driving', classCode: 'R', result: 'pass' });
    const addR = await P(`/api/driver-licences/licences/${L}/classes`, { classCode: 'R' });
    ok('Adding a class on its tests', addR.status < 300 && addR.body.classes.filter((c) => c.current).map((c) => c.classCode).sort().join() === 'C,R');
    const addAgain = await P(`/api/driver-licences/licences/${L}/classes`, { classCode: 'R' });
    ok('…not twice', addAgain.status === 400);
    ok('The tests are listed for the person', (await G(`/api/driver-licences/tests?customerId=${cA}`)).body.length === 6);

    /* ===================================================================== */
    section('3. Renewing, demerit points, suspension, cards');
    const q = await G(`/api/driver-licences/licences/${L}/quote?years=5`);
    ok('A renewal is quoted from the current expiry', q.status === 200 && q.body.renewTo === inYears(5, inYears(5)) && q.body.eyesightOk);
    const ren = await P(`/api/driver-licences/licences/${L}/renew`, { termYears: 1 });
    ok('Renewing early adds the term to the current expiry, so nothing is lost', ren.status < 300 && ren.body.renewedTo === inYears(1, inYears(5)) && ren.body.expiresOn === inYears(1, inYears(5)), msgOf(ren));
    const d1 = await P(`/api/driver-licences/licences/${L}/demerits`, { points: 6, offence: 'Speeding 30 km/h over', offenceDate: plusDays(-40), reference: 'PN-1001' });
    ok('Demerit points are recorded, counting for the council\'s three years', d1.status < 300 && d1.body.demerits[0].countsUntil === inYears(3, plusDays(-40)) && d1.body.points === 6 && d1.body.upForSuspension === false);
    const d2 = await P(`/api/driver-licences/licences/${L}/demerits`, { points: 7, offence: 'Mobile phone use', offenceDate: plusDays(-5) });
    ok('Reaching the threshold brings the licence up for suspension, but does not suspend it', d2.status < 300 && d2.body.points === 13 && d2.body.upForSuspension === true && d2.body.status === 'current');
    const badPts = await P(`/api/driver-licences/licences/${L}/demerits`, { points: 0, offence: 'x', offenceDate: today });
    ok('Points are 1 to 20', badPts.status === 400);
    const susNoEnd = await P(`/api/driver-licences/licences/${L}/suspend`, { kind: 'demerit', reason: '13 points in three years' });
    ok('A suspension (other than a disqualification) says when it ends', susNoEnd.status === 400);
    const sus = await P(`/api/driver-licences/licences/${L}/suspend`, { kind: 'demerit', fromDate: today, toDate: plusDays(90), reason: '13 demerit points within three years' });
    ok('An officer suspends it; from today it shows as suspended', sus.status < 300 && sus.body.status === 'suspended');
    const renSus = await P(`/api/driver-licences/licences/${L}/renew`, { termYears: 1 });
    ok('A suspended licence is not renewed', renSus.status === 400 && /suspended/.test(msgOf(renSus)));
    const cardSus = await P(`/api/driver-licences/licences/${L}/card`, {});
    ok('…and no card is printed for it', cardSus.status === 400);
    await tdb.query(`UPDATE property.dl_suspension SET from_date = current_date - 100, to_date = current_date - 1 WHERE licence_id = $1`, [L]);
    const runR = await P('/api/driver-licences/run', {});
    ok('When the suspension ends, the nightly run lifts it and the licence is current again', runR.status < 300 && runR.body.lifted === 1 && (await G(`/api/driver-licences/licences/${L}`)).body.status === 'current', JSON.stringify(runR.body));
    const c1 = await P(`/api/driver-licences/licences/${L}/card`, {});
    ok('The first card is version 1 with the classes and conditions, and no fee', c1.status < 300 && c1.body.card.version === 1 && c1.body.card.classes.join() === 'C,R' && c1.body.card.conditions === 'S');
    const invBefore = Number((await one(`SELECT count(*) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cA])).n);
    const c2 = await P(`/api/driver-licences/licences/${L}/card`, {});
    const invAfter = Number((await one(`SELECT count(*) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cA])).n);
    ok('A reprint is version 2, charged as a replacement', c2.status < 300 && c2.body.card.version === 2 && invAfter === invBefore + 1);

    /* ===================================================================== */
    section('4. Photo identity cards');
    const pc0 = await P('/api/driver-licences/photo-cards', { customerId: cB, poiDocuments: 'Passport', photoTaken: true });
    ok('A photo card needs two proof of identity documents', pc0.status === 400 && /at least two/.test(msgOf(pc0)));
    const pc1 = await P('/api/driver-licences/photo-cards', { customerId: cB, poiDocuments: ['Australian passport', 'Electricity account'] });
    ok('…and the photograph taken', pc1.status === 400 && /photograph/.test(msgOf(pc1)));
    const pcLic = await P('/api/driver-licences/photo-cards', { customerId: cA, poiDocuments: ['Passport', 'Medicare card'], photoTaken: true });
    ok('Under the council\'s rule, someone with a current driver licence is not issued a photo card', pcLic.status === 400 && /council’s rule/.test(msgOf(pcLic)));
    const pc = await P('/api/driver-licences/photo-cards', { customerId: cB, poiDocuments: ['Australian passport', 'Electricity account'], photoTaken: true });
    ok('A photo card is issued for five years, printed as version 1', pc.status < 300 && /^PID\d+$/.test(pc.body.cardNumber) && pc.body.expiresOn === inYears(5) && pc.body.card.version === 1, msgOf(pc));
    const rep = await P(`/api/driver-licences/photo-cards/${pc.body.id}/replace`, {});
    ok('Replacing it reprints version 2', rep.status < 300 && rep.body.cardVersion === 2);
    ok('The cards and the licences are listed, and the dashboard counts them', (await G('/api/driver-licences/photo-cards')).body.length === 1 && (await G(`/api/driver-licences/photo-cards/${pc.body.id}`)).status === 200 && (await G('/api/driver-licences/licences')).body.length === 1 && (await G('/api/driver-licences/dashboard')).body.photoCards === 1);
    const cx = await P(`/api/driver-licences/photo-cards/${pc.body.id}/cancel`, { status: 'lost' });
    ok('A lost card is recorded as lost', cx.status < 300 && cx.body.status === 'lost');

    /* ===================================================================== */
    const tmpLic = (await one(`INSERT INTO property.dl_licence (licence_number, customer_id, issued_on, expires_on) VALUES ('DLTEST9', $1, current_date - 10, current_date + 300) RETURNING id`, [cB])).id;
    const cnNo = await P(`/api/driver-licences/licences/${tmpLic}/cancel`, {});
    const cn = await P(`/api/driver-licences/licences/${tmpLic}/cancel`, { reason: 'Surrendered on leaving the island' });
    ok('Cancelling a licence needs the reason, and records it', cnNo.status === 400 && cn.status < 300 && cn.body.status === 'cancelled' && cn.body.suspensions.some((x) => /Surrendered/.test(x.reason)));
    section('5. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'dl.a@example.test', crypt('DlA1!xxx', gen_salt('bf',10)), true, now()), ($2,'dl.c@example.test', crypt('DlC1!xxx', gen_salt('bf',10)), true, now())`, [cA, cC]);
    const tA = (await api('POST', '/api/portal/login', { email: 'dl.a@example.test', password: 'DlA1!xxx' })).body?.token;
    const tC = (await api('POST', '/api/portal/login', { email: 'dl.c@example.test', password: 'DlC1!xxx' })).body?.token;
    const mA = await api('GET', '/api/portal/licence', null, tA), mC = await api('GET', '/api/portal/licence', null, tC);
    ok('A resident sees their own licence, classes, expiry and points', mA.status === 200 && mA.body.licence.licenceNumber === iss.body.licenceNumber && mA.body.licence.points === 13 && mA.body.licence.classes.length === 2);
    ok('…and someone with none sees none', mC.status === 200 && mC.body.licence === null && mC.body.photoCard === null);
    const qA = await api('GET', '/api/portal/licence/quote?years=1', null, tA);
    ok('The resident gets a renewal quote', qA.status === 200 && qA.body.canRenew === true);
    const rC = await api('POST', '/api/portal/licence/renew', { termYears: 1 }, tC);
    ok('Someone without a licence cannot renew one', rC.status === 404);
    const rA = await api('POST', '/api/portal/licence/renew', { termYears: 1 }, tA);
    ok('The holder renews in the app', rA.status < 300 && rA.body.renewedTo === inYears(1, inYears(1, inYears(5))), msgOf(rA));
    await tdb.query(`UPDATE property.dl_test SET tested_on = current_date - 200 WHERE customer_id=$1 AND kind='eyesight'`, [cA]);
    const rStale = await api('POST', '/api/portal/licence/renew', { termYears: 1 }, tA);
    ok('…but not once the eyesight check is too old', rStale.status === 400 && /eyesight/.test(msgOf(rStale)));
    const anon = await api('GET', '/api/portal/licence');
    ok('Nobody signed out sees a licence', anon.status === 401 || anon.status === 403);

    /* ===================================================================== */
    section('6. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'driver-licences', 'driver-licences.controller.ts'));
    ok('Suspending and cancelling need the register permission; fees need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\('licences\/:id\/suspend'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\('licences\/:id\/cancel'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('fees\/:code'\)/.test(ctl));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has Driver Licences and Photo Identity Cards, and Licensing Fees under Setup and Maintenance', /label: 'Driver Licences'/.test(ws) && /label: 'Photo Identity Cards'/.test(ws) && /label: 'Licensing Fees'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:licences', 'councilsvc:photocards', 'councilsvc:dlfees'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic licence and photo card services are gone from the pack, and named where they are handled', !/NIRC-DRIVER/.test(pack) && !/NIRC-PHOTOID/.test(pack) && /Driver licence', where: 'Utilities, Registry & Enterprises, Driver Licences/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the register', ['dl_test', 'dl_licence', 'photo_id_card'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident licence routes', /p: '\/api\/portal\/licence', how: 'session'/.test(sec) && /p: '\/api\/portal\/licence\/renew', how: 'session'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has My licence, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyLicence'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyLicenceScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyLicenceScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyLicenceScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-18b', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('driver licences and photo identity cards: build crm-2026-11-18b'));
    const words = [read(path.join(WEB, 'DriverLicences.tsx')), read(path.join(MOB, 'screens', 'MyLicenceScreen.tsx')), read(path.join(API, 'driver-licences', 'driver-licences.service.ts')), read(path.join(__dirname, 'migrations', '0478_driver_licences_photo_id_18b.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
