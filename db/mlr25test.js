/* =============================================================================
 * LGERP build 25: answers to the 18 November questions.
 *
 *   1. Utility services: when none is ready to lodge, the screen says why and
 *      where they are set up, instead of an empty list to choose from.
 *   2. One Forms heading, holding the council's forms and the Form Builder.
 *   3. Ask iConcierge lodges a permit of the type named (a typo forgiven) for
 *      the customer named, instead of offering to create a customer.
 *   4. A Field Work heading: My Jobs (the officer's day on a map), Works
 *      Scheduling, Field Records, Recurring Work and Nature Strip Help.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr25-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr25test';
const PORT = 4432;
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
  console.log('LGERP 25 self-test, building a throwaway test database…');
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
    section('1. Utility services with nothing set up');
    const cs = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The services list says when none is ready to lodge, and why', cs.includes('No services are ready to lodge here yet.'));
    ok('…offers an administrator the way to set them up', /onSetup\('packs'\)/.test(cs) && /onSetup\('types'\)/.test(cs));
    ok('…and does not offer Lodge for a customer until a service is ready', /createLabel=\{canEdit && !dueOnly && \(!group \|\| ready\.length > 0\)/.test(cs) && /const ready = types\.filter\(\(x\) => x\.isActive && x\.confirmed\)/.test(cs));
    ok('The lodge form says so too when there is nothing to choose', cs.includes('No services are set up yet'));
    const packs = (await G('/api/council-services/packs')).body;
    ok('A pack of utility services is there to load', Array.isArray(packs) && packs.some((p) => p.names.some((n) => n.category === 'Utilities')));

    /* ===================================================================== */
    section('2. One Forms heading');
    const mods = read(path.join(WEB, 'Modules.ts')), app = read(path.join(WEB, 'App.tsx'));
    ok('The Form Builder no longer has a heading of its own', /key: 'screens', menu: '', name: 'Form Builder'/.test(mods) && !/inMenu\('screens'\) && \{ label: menu\('screens'\)/.test(app));
    ok('Forms holds the forms and the Form Builder, each on its own permission', /\{ key: 'forms', label: 'Forms', onClick: \(\) => onNav\('forms'\) \}/.test(app) && /\{ key: 'screens', label: 'Form Builder', onClick: \(\) => onNav\('screens'\) \}/.test(app));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record files the Form Builder under Forms', menuRows.find((r) => r.key === 'screens')?.section === 'Forms');

    /* ===================================================================== */
    section('3. Ask iConcierge lodges the permit asked for');
    const { permitPrefill, customerFrom } = require(path.join(ROOT, 'apps', 'api', 'dist', 'staffassist', 'staffassist-permit.js'));
    const typeNames = (await tdb.query(`SELECT name FROM property.permit_type WHERE is_active ORDER BY name`)).rows.map((r) => r.name);
    const pf = permitPrefill('create a filiming application for customer gloria jean', typeNames);
    ok('A filming application for a customer, with the word mistyped, finds the filming permit and the customer', pf && /^Filming/i.test(pf.permitType || '') && pf.customer === 'Gloria Jean', JSON.stringify(pf));
    const skip = permitPrefill('lodge a skip bin permit for Sam Smith', typeNames), busk = permitPrefill('new busking permit', typeNames);
    ok('Other permits by name', /skip/i.test(skip?.permitType || '') && skip?.customer === 'Sam Smith' && /busk/i.test(busk?.permitType || ''), JSON.stringify({ skip, busk, typeNames }));
    ok('A parking permit is left to Parking Permits', permitPrefill('new resident parking permit for Sam Smith', typeNames) === null);
    ok('Other requests that happen to share a word with a permit are left alone', ['add a new street', 'book a hard waste collection for 3 Poplar Ave', 'add a hall hire fee of $85', 'set up power bi'].every((m) => permitPrefill(m, typeNames) === null));
    ok('A question about permits is not a request to lodge one', permitPrefill('where do I find the permits register', typeNames) === null);
    ok('A customer is named after "for"', customerFrom('a burning permit for the customer jo citizen') === 'Jo Citizen' && customerFrom('new busking permit') === null);
    const screens = [
      { key: 'customers:create', label: 'Create Customer', section: 'Customers' },
      { key: 'permits:register', label: 'All Permits', section: 'Permits & Approvals' },
      { key: 'parking:register', label: 'Parking Permits', section: 'Parking Permits' },
    ];
    const plan = (await P('/api/assistant/staff/plan', { message: 'create a filiming application for customer gloria jean', screens })).body;
    ok('Asked in the assistant, it opens All Permits to lodge, with the type and the customer to put in the form', plan.screenKey === 'permits:register' && plan.intent === 'create' && /^Filming/i.test(plan.prefill?.permitType || '') && plan.prefill?.customer === 'Gloria Jean', JSON.stringify(plan).slice(0, 300));
    const cust = (await P('/api/assistant/staff/plan', { message: 'create a new customer called Jo Citizen', screens })).body;
    ok('Creating a customer still goes to Create Customer', cust.screenKey === 'customers:create', JSON.stringify(cust).slice(0, 200));
    const sa = read(path.join(WEB, 'StaffAssistant.tsx'));
    ok('The assistant can open "Lodge a permit", which opens a form, but never presses "Lodge permit", which saves one', /OPENS_A_FORM = \/\^\\s\*\(\\\+\|＋\)\?\\s\*lodge \(a\|an\|for\)\\b\/i/.test(sa) && /NEVER_PRESS = .*lodge/.test(sa));
    ok('…chooses the type, types the customer into the search for the officer to pick, and leaves Lodge permit to the officer', /applyPrefill/.test(sa) && /search customers/.test(sa) && /press Lodge permit yourself/.test(sa));

    /* ===================================================================== */
    section('4. A Field Work heading');
    const jw = read(path.join(WEB, 'JobCostingWorkspace.tsx'));
    ok('Field Work is its own heading, on the Job Costing permission and switch', /key: 'fieldwork', menu: 'Field Work', name: 'Field Work'/.test(mods) && /route: \{ nav: 'jobs', tab: 'myjobs' \}, perm: \['jobs\.view'\]/.test(mods));
    ok('My Jobs comes first, then Works Scheduling, Field Records, Recurring Work and Nature Strip Help', /FIELD_TAB_KEYS = \['myjobs', 'scheduling', 'field', 'recurring', 'naturestrip'\]/.test(jw));
    ok('Job Costing keeps the costs and claims only', /JOB_TABS\.filter\(\(t\) => !FIELD_TAB_KEYS\.includes\(t\.key\)\)/.test(app) && /inMenu\('fieldwork'\)/.test(app));
    ok('The screens carry the Field Work name in their header', /moduleHeader\(FIELD_TAB_KEYS\.includes\(t\) \? 'Field Work' : 'Job Costing', label\)/.test(jw));
    ok('…and the menu record files them under Field Work', ['jobs:myjobs', 'jobs:scheduling', 'jobs:field', 'jobs:recurring', 'jobs:naturestrip'].every((k) => menuRows.find((r) => r.key === k)?.section === 'Field Work'));
    ok('My Jobs still shows the day on a map, with a plain plan when the map cannot load', /export function MyJobs/.test(read(path.join(WEB, 'WorksScheduling.tsx'))) && /function PlainPlan/.test(read(path.join(WEB, 'WorksScheduling.tsx'))));

    /* ===================================================================== */
    section('5. The stamp and the wording');
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-25', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-25'));
    const words = [read(path.join(API, 'staffassist', 'staffassist-permit.ts')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
