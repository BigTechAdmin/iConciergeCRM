/* =============================================================================
 * LGERP build 29: Utilities, Registry & Enterprises rechecked against the
 * council's forms pages; one-off applications; how to apply made obvious for
 * staff and residents.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr29-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr29test';
const PORT = 4436;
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
  console.log('LGERP 29 self-test, building a throwaway test database…');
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

    /* ===================================================================== */
    section('1. The pack, rechecked against the council\'s forms pages');
    const packs = await G('/api/council-services/packs');
    const pk = (packs.body || [])[0] || { names: [], handledElsewhere: [] };
    const codes = pk.names.map((n) => n.code);
    ok('The pack has the electricity forms: supply, change of occupier, solar, ready to test, contractor licence, prohibited article, seniors rebate',
      ['NIRC-ELEC', 'NIRC-ELEC-MOVE', 'NIRC-SOLAR', 'NIRC-ELEC-TEST', 'NIRC-ELEC-CONTR', 'NIRC-ELEC-PROHIB', 'NIRC-ELEC-SENIOR'].every((c) => codes.includes(c)), codes.join(' '));
    ok('…the telecom forms: a new service, and a change, move or end of one', ['NIRC-TELECOM', 'NIRC-TEL-CHANGE'].every((c) => codes.includes(c)));
    ok('…financial hardship and the authority to share account information', ['NIRC-HARDSHIP', 'NIRC-INFO-AUTH'].every((c) => codes.includes(c)));
    ok('…the registry forms: associations, lotteries, brands, conservator permits, transcripts, boards and the cheques duty return',
      ['NIRC-ASSOC', 'NIRC-LOTTERY', 'NIRC-BRAND', 'NIRC-CONSERV', 'NIRC-TRANSCRIPT', 'NIRC-BOARD', 'NIRC-CHEQUE-DUTY'].every((c) => codes.includes(c)));
    ok('…the four fuel levy forms', ['NIRC-FUEL-IMP', 'NIRC-FUEL-STORE', 'NIRC-FUEL-EXEMPT', 'NIRC-FUEL-RETURN'].every((c) => codes.includes(c)));
    ok('…and sale of rock and the hire of plant, under Council Enterprises', pk.names.filter((n) => ['NIRC-ROCK', 'NIRC-PLANT-HIRE'].includes(n.code)).every((n) => n.category === 'Council enterprises' && n.kind === 'booking') && codes.includes('NIRC-ROCK'));
    ok('Every service sits in one of the three menu groups', pk.names.every((n) => ['Utilities', 'Registry and licensing', 'Council enterprises'].includes(n.category)));
    ok('No service is named after a council, and nor is the pack or its source', pk.names.every((n) => !/norfolk|lockhart|nirc/i.test(n.name)) && !/norfolk|lockhart|nirc/i.test(`${pk.council} ${pk.source}`), pk.source);
    const he = pk.handledElsewhere || [];
    const where = (re) => (he.find((h) => re.test(h.service)) || {}).where || '';
    ok('The forms another module handles are named with it: rates forms, the rates certificate, hairdressers, dogs, driveways, road closure, sanitary facilities',
      /^Rates$/.test(where(/transfer of land/i)) && /Certificates/.test(where(/Rates and charges certificate/i)) && /Health/.test(where(/Hairdresser/i)) && /Companion Animals/.test(where(/Dog registration/i))
      && /Vehicle crossing/.test(where(/Driveway/i)) && /road closure/i.test(where(/close a road/i)) && /Building and Planning/.test(where(/sanitary/i)));
    ok('…court and tribunal forms are said to be lodged in person with the registry, not online', /court registry/.test(where(/violence order/i)));
    ok('…and no "where" carries an internal build number', he.every((h) => !/build \d/i.test(h.where)));
    const fuelReturn = await one(`SELECT 1`); void fuelReturn;

    /* ===================================================================== */
    section('2. One-off applications, end to end');
    const ld = await P('/api/council-services/packs/norfolk/load', {});
    ok('The pack loads every service, unconfirmed and with no fee', ld.status < 300 && ld.body.added === pk.names.length, msgOf(ld));
    const unconf = await one(`SELECT count(*)::int AS n FROM property.csvc_type WHERE confirmed_at IS NULL AND fee_amount IS NULL`);
    ok('…none is confirmed or charged until the council says so', unconf.n === pk.names.length, String(unconf.n));
    const types = (await G('/api/council-services/types')).body || [];
    const T = (c) => types.find((t) => t.code === c);
    ok('The change of occupier, solar and telecom change are one-off applications', ['NIRC-ELEC-MOVE', 'NIRC-SOLAR', 'NIRC-TEL-CHANGE'].every((c) => T(c)?.kind === 'request'));
    const own = await P('/api/council-services/types', { code: 'OWN-REQ', name: 'Own request', kind: 'request', category: 'Utilities' });
    ok('An officer can add a one-off application by hand', own.status < 300, msgOf(own));
    const badKind = await P('/api/council-services/types', { code: 'OWN-BAD', name: 'Bad', kind: 'subscription' });
    ok('…and a kind that is not one of the five is refused, naming the one-off application', badKind.status === 400 && /one-off application/.test(msgOf(badKind)));
    const solar = T('NIRC-SOLAR');
    await PUT(`/api/council-services/types/${solar.id}`, { ...solar, feeAmount: 80, feeTaxable: false });
    const conf = await P(`/api/council-services/types/${solar.id}/confirm`, {});
    ok('The council confirms the solar application with its fee', conf.status < 300, msgOf(conf));
    const move = T('NIRC-ELEC-MOVE');
    await P(`/api/council-services/types/${move.id}/confirm`, {});

    // Two residents.
    const cs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 2`)).rows;
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email) IN ('cs29.one@example.test','cs29.two@example.test')`);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'cs29.one@example.test', crypt('Cs29One!', gen_salt('bf',10)), true, now()), ($2,'cs29.two@example.test', crypt('Cs29Two!', gen_salt('bf',10)), true, now())`, [cs[0].id, cs[1].id]);
    const r1 = (await api('POST', '/api/portal/login', { email: 'cs29.one@example.test', password: 'Cs29One!' })).body?.token;
    const r2 = (await api('POST', '/api/portal/login', { email: 'cs29.two@example.test', password: 'Cs29Two!' })).body?.token;
    ok('Two residents sign in to the app', !!r1 && !!r2);
    const offered = (await api('GET', '/api/portal/council-services/types', null, r1)).body || [];
    ok('The app offers the two confirmed applications and nothing unconfirmed', offered.some((t) => t.name === solar.name) && offered.some((t) => t.name === move.name) && !offered.some((t) => t.name === T('NIRC-BRAND').name), offered.map((t) => t.name).join('; '));
    ok('…with their kind, so the app can say "Application or notice"', offered.find((t) => t.name === solar.name)?.kind === 'request');
    const missing = await api('POST', '/api/portal/council-services/apply', { typeId: solar.id, details: { action: 'Relocate the solar panels' } }, r1);
    ok('A required answer left out is refused, naming the question', missing.status === 400 && /Registered electrical contractor|Proposed date/.test(msgOf(missing)), msgOf(missing));
    const ap = await api('POST', '/api/portal/council-services/apply', { typeId: solar.id, customerId: cs[1].id, details: { action: 'Relocate the solar panels', contractor: 'Island Sparks', on: plusDays(10), kw: '5', battery: 'Yes', detail: 'Move to the shed roof' } }, r1);
    ok('A resident applies to relocate solar panels', ap.status < 300 && ap.body.status === 'applied', msgOf(ap));
    const rec = await one(`SELECT customer_id, status FROM property.csvc_record WHERE reference=$1`, [ap.body?.reference]);
    ok('…for themselves, whatever customer the request names', rec && rec.customer_id === cs[0].id);
    const mine1 = (await api('GET', '/api/portal/council-services/mine', null, r1)).body || [];
    const mine2 = (await api('GET', '/api/portal/council-services/mine', null, r2)).body || [];
    ok('The resident sees it, and the other resident does not', mine1.some((m) => m.reference === ap.body.reference && m.kind === 'request') && !mine2.some((m) => m.reference === ap.body.reference));
    const recId = (await one(`SELECT id FROM property.csvc_record WHERE reference=$1`, [ap.body.reference])).id;
    const view = await G(`/api/council-services/records/${recId}`);
    ok('Staff open it and each answer comes with its question, not its internal key', view.status === 200 && view.body.fieldLabels?.contractor === 'Registered electrical contractor' && view.body.fieldLabels?.on === 'Proposed date', JSON.stringify(view.body?.fieldLabels || {}).slice(0, 200));
    const dec = await P(`/api/council-services/records/${recId}/decide`, { decision: 'approve' });
    ok('Approving it makes it live, with no term', dec.status < 300 && dec.body.status === 'active' && !dec.body.expiresOn, msgOf(dec));
    ok('…and raises its fee on the resident\'s account', !!dec.body.feeInvoiceId && Number(dec.body.invoiceTotal) === 80, JSON.stringify({ inv: dec.body.feeInvoiceId, total: dec.body.invoiceTotal }));
    const renew = await P(`/api/council-services/records/${recId}/renew`, {});
    ok('A one-off application is not renewed', renew.status === 400);
    const done = await P(`/api/council-services/records/${recId}/status`, { status: 'completed' });
    ok('The officer marks it done', done.status < 300 && done.body.status === 'completed', msgOf(done));
    const run = await P('/api/council-services/runs/preview', { typeId: solar.id, periodFrom: plusDays(-30), periodTo: plusDays(0) });
    ok('A billing run is refused for it', run.status === 400);
    const mv = await api('POST', '/api/portal/council-services/apply', { typeId: move.id, details: { notice: 'Ceasing to occupy the premises', account: 'E-1001', on: plusDays(14), reading: 'Yes' } }, r2);
    ok('The second resident gives notice of moving out', mv.status < 300, msgOf(mv));
    const declineNoNote = await P(`/api/council-services/records/${(await one(`SELECT id FROM property.csvc_record WHERE reference=$1`, [mv.body.reference])).id}/decide`, { decision: 'decline' });
    ok('…which cannot be declined without saying why', declineNoNote.status === 400);
    const regs = await G('/api/council-services/records?group=utilities');
    ok('Both are listed under Utility Accounts', regs.status === 200 && regs.body.filter((r) => r.kind === 'request').length === 2);

    /* ===================================================================== */
    section('3. The migration');
    const mig = read(path.join(__dirname, 'migrations', '0492_council_services_requests_29.sql'));
    const chk = await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname='csvc_type_kind_chk'`);
    ok('The kind check now allows a one-off application', /request/.test(chk?.d || ''), chk?.d);
    await tdb.query(mig);
    ok('…and running the migration again is harmless', true);
    ok('It deletes no rows', !/\bDELETE\b|\bTRUNCATE\b|DROP TABLE/i.test(mig));

    /* ===================================================================== */
    section('4. How to apply, for staff');
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    const app = code(path.join(WEB, 'App.tsx'));
    ok('Each group opens with "Apply or lodge": a card for every service with a button to lodge it', /Apply or lodge/.test(ws) && /setCreate\(x\.id\)/.test(ws) && /Lodge for a customer/.test(ws));
    ok('…the lodging form opens on the service chosen', /initialTypeId=\{create \|\| undefined\}/.test(ws) && /useState\(initialTypeId \|\| ''\)/.test(ws));
    ok('…and the registers with a screen of their own are cards that open them', /Registers with a screen of their own/.test(ws) && /onSetup\(g\.tab\)/.test(ws) && /tab: 'vehicles'/.test(ws) && /tab: 'lighterage'/.test(ws));
    ok('The button to add services from the pack is offered only when the pack has some left for that group', /packLeft > 0 &&/.test(ws));
    ok('A record shows each answer against its question', /fieldLabels/.test(ws));
    ok('A one-off application says "Approved, being actioned" and can be marked done', /Approved, being actioned/.test(ws) && /r\.kind === 'request'\) && <button/.test(ws));
    ok('Booked for and Until are shown only where a group has bookings, licences or memberships', /defaultHidden: dueOnly \|\| !hasKind\('booking'\)/.test(ws));
    ok('The menu shows six everyday screens, with the registers and enterprise screens in folders', /\['dashboard', 'utilities', 'registry', 'enterprises', 'records', 'due'\]\.includes/.test(app) && /sub: 'Registers', closed: true/.test(app) && /sub: 'Enterprise Operations', closed: true/.test(app));
    ok('Every register on the menu still has its screen', ['licences', 'photocards', 'vehicles', 'mvdue', 'biznames', 'liquor', 'wcemployers', 'wcclaims', 'wcdue', 'titles', 'dealings', 'searches', 'bonded', 'timber', 'entaccounts', 'entorders', 'lighterage', 'airport', 'radio'].every((k) => new RegExp(`'${k}'`).test(app)));
    ok('The Service Packs screen groups the services by menu group and says when every one is loaded', /Every service is loaded/.test(ws) && /SERVICE_GROUP_TABS\.map\(\(g\) => \{ const list = p\.names/.test(ws));
    const css = read(path.join(WEB, 'styles', 'screens', 'council-services.css'));
    ok('The cards are styled from the council theme, with no fixed colours', !/#[0-9a-f]{3,6}\b/i.test(css) && /var\(--lg-brand\)/.test(css));

    /* ===================================================================== */
    section('5. How to apply, for residents');
    for (const dir of [MOB, MOB2]) {
      const scr = read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'));
      const tag = path.basename(path.dirname(dir));
      ok(`The screen opens with Apply for a service, then Your services, then the registers (${tag})`, scr.indexOf('Apply online</Text>') > 0 && /title="Apply for a service" onPress/.test(scr) && scr.indexOf('Apply online</Text>') < scr.indexOf('<SectionTitle>Your services</SectionTitle>') && scr.indexOf('<SectionTitle>Your services</SectionTitle>') < scr.lastIndexOf('{REGISTERS.map(registerRow)}'));
      ok(`…each register says what can be done there (${tag})`, /sub: 'Register a vehicle, renew or transfer a registration'/.test(scr) && /sub: 'Apply for a business name, see your liquor licences'/.test(scr));
      ok(`…the list of services ends each card in Apply, under plain headings, and offers the registers too (${tag})`, /<Text style=\{styles\.applyText\}>Apply<\/Text>/.test(scr) && /HEADING\[c\] \|\| c/.test(scr) && (scr.match(/REGISTERS\.map\(registerRow\)/g) || []).length === 2);
      ok(`…the form says what happens once it is sent (${tag})`, /an officer looks at it and decides/.test(scr));
      ok(`…a one-off application reads Approved, then Done (${tag})`, /'Approved'/.test(scr) && /'Done'/.test(scr) && /request: 'Application or notice'/.test(scr));
      ok(`…and every register is still reached from it (${tag})`, ['LandTitles', 'MyVehicles', 'MyLicence', 'MyBusiness', 'MyWorkersComp', 'MyEnterprises', 'MyEnterpriseServices'].every((r) => scr.includes(`navigate('${r}')`)) && /title="Utilities & Registry"/.test(scr));
    }
    ok('The two resident app folders are identical for the screen', read(path.join(MOB, 'screens', 'CouncilServicesScreen.tsx')) === read(path.join(MOB2, 'screens', 'CouncilServicesScreen.tsx')));

    /* ===================================================================== */
    section('6. The document, the stamp and the words');
    const doc = read(path.join(ROOT, 'docs', 'lgerp-council-services.md'));
    ok('The document maps every form on the council\'s forms pages', /Rechecked 20 November 2026/.test(doc) && /106 Application for Supply of Electricity/.test(doc) && /Fuel Levy Form 4/.test(doc) && /Telecom: relocation/.test(doc) && /Association forms/.test(doc) && /Sale of Rock/.test(doc));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-29', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('crm-2026-11-29'));
    const words = [ws, doc, mig, css, read(path.join(API, 'council-services', 'council-packs.ts')), read(path.join(MOB, 'screens', 'CouncilServicesScreen.tsx'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
