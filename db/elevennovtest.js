/* =============================================================================
 * LGERP: Changes for Claude, Version 1 (Gloria, 11 November 2026).
 *
 * A live server with TWO council codes on one database, as on the live server
 * (BTC and DEMO), plus static checks of the two front ends.
 *
 *   1. Template downloads from "Set up your council" open in a new tab and were
 *      refused "Not signed in" on a two-council server.
 *   2. Excel, PDF and CSV from any list.
 *   3. Reporting: grouping, charts, related data, the columns offered, the key.
 *   4. Waste: unlimited bookings at no extra cost; the next available days.
 *   5. Certificates register; favourites per officer; the council's menu layout.
 *   6. Signing in to test; the copyright line.
 *   7. Static: choices with spaces, the menus, the resident app.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_elevennovtest';
const PORT = 4361;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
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
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 11 November self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }, { code: 'BTC', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_TEST_STAFF_URL: 'https://staff-test.council.example', LGERP_TRAINING_STAFF_URL: 'javascript:alert(1)' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
    const staff = login.body?.token;
    ok('The administrator signs in', !!staff);

    /* ===================================================================== */
    section('1. A template download in a new tab, on a server with two councils');
    {
      const t = await api('GET', '/api/auth/download-ticket', null, staff);
      const ticket = t.body?.ticket;
      ok('A download ticket is issued', !!ticket, msgOf(t));
      // A new tab sends no header at all: exactly what the browser does.
      let r = await fetch(`${BASE}/api/migration/template/accounts?dl=${encodeURIComponent(ticket)}`);
      let body = await r.text();
      ok('The template downloads with no council header, from the council inside the ticket', r.status === 200 && body.length > 10, `HTTP ${r.status} ${body.slice(0, 80)}`);
      r = await fetch(`${BASE}/api/migration/template/accounts`);
      ok('…and without a ticket it is still refused', r.status === 401 || r.status === 400, `HTTP ${r.status}`);
      // A ticket edited to name the other council fails its signature.
      const [payload, sig] = String(ticket).split('.');
      const parts = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').split('|');
      parts[1] = 'BTC';
      const forged = Buffer.from(parts.join('|')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + sig;
      r = await fetch(`${BASE}/api/migration/template/accounts?dl=${encodeURIComponent(forged)}`);
      ok('…and a ticket edited to name the other council is refused', r.status === 401, `HTTP ${r.status}`);
      r = await fetch(`${BASE}/api/migration/template/accounts?dl=${encodeURIComponent(ticket)}`, { method: 'POST' });
      ok('…and a ticket never opens a write', r.status >= 400, `HTTP ${r.status}`);
    }

    /* ===================================================================== */
    section('2. Excel, PDF and CSV from any list');
    {
      const table = { title: 'Waste bookings', columns: ['Reference', 'Address', 'Items'], rows: [['W1', '9 Poplar Ave, Elizabeth Hills', 2], ['W2', 'Left hand side, lane', 1]] };
      const x = await api('POST', '/api/export/table', { ...table, format: 'xlsx' }, staff);
      const xb = Buffer.from(x.body?.contentBase64 || '', 'base64');
      ok('Excel: a real .xlsx (a zip) with the list in it', x.status < 300 && xb.slice(0, 2).toString() === 'PK' && /\.xlsx$/.test(x.body?.filename || ''), msgOf(x));
      const p = await api('POST', '/api/export/table', { ...table, format: 'pdf' }, staff);
      const pb = Buffer.from(p.body?.contentBase64 || '', 'base64');
      ok('PDF: a real PDF', p.status < 300 && pb.slice(0, 5).toString() === '%PDF-' && /\.pdf$/.test(p.body?.filename || ''), msgOf(p));
      const c = await api('POST', '/api/export/table', { ...table, format: 'csv' }, staff);
      const ct = Buffer.from(c.body?.contentBase64 || '', 'base64').toString('utf8');
      ok('CSV: quoted where it has to be, with the heading row', c.status < 300 && /Reference,Address,Items/.test(ct) && /"Left hand side, lane"/.test(ct), ct.slice(0, 120));
      const no = await api('POST', '/api/export/table', { ...table, format: 'xlsx' });
      ok('…signed in only', no.status === 401, `HTTP ${no.status}`);
      const bad = await api('POST', '/api/export/table', { ...table, format: 'doc' }, staff);
      ok('…and only Excel, PDF or CSV', bad.status === 400, msgOf(bad));
    }

    /* ===================================================================== */
    section('3. Reporting');
    {
      const cat = await api('GET', '/api/meta/queries/_catalogue', null, staff);
      const sources = cat.body?.sources || [];
      const sr = sources.find((s) => s.code === 'service_requests');
      ok('The curated Service Requests source offers the rest of its table\'s columns too', !!sr && sr.columns.length > 10 && sr.columns.some((c) => c.key.startsWith('x_')), `${sr?.columns.length} columns`);
      const idCols = sources.flatMap((s) => s.columns.filter((c) => c.key === 'id' || c.key === 'x_id').map((c) => `${s.code}.${c.key}`));
      ok('No source offers the row identifiers the application uses in the background', idCols.length === 0, idCols.slice(0, 5).join(', '));
      const srCols = (sr?.columns || []).map((c) => c.key);
      ok('…nor the internal references (a request\'s type_id, customer_id)', !srCols.includes('x_type_id') && !srCols.includes('x_customer_id'));
      const wb = sources.find((s) => s.code === 'table:waste_booking');
      const rel = (wb?.relations || []).find((r) => r.fk === 'property_id');
      ok('A table offers its related records as data to bring in (waste booking → property)', !!rel && rel.columns.length > 0, (wb?.relations || []).map((r) => r.fk).join(', '));

      let r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', groupBy: 'status', aggregate: { fn: 'count' }, limit: 50 } }, staff);
      ok('Grouping: one row per status with a count', r.status < 300 && r.body?.columns?.[1]?.key === '__value' && r.body.rows.length > 0 && r.body.rows.every((x) => Number(x.__value) > 0), msgOf(r));
      const total = r.body?.rows?.reduce((t, x) => t + Number(x.__value), 0);
      const n = Number((await one(`SELECT count(*) AS n FROM property.service_request`))?.n);
      ok('…and the counts add up to every request', total === n, `${total} of ${n}`);
      r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', groupBy: 'received', groupDate: 'month', limit: 50 } }, staff);
      ok('A date groups by month', r.status < 300 && r.body.rows.every((x) => /^\d{4}-\d{2}$/.test(String(x.received || '')) || x.received == null), JSON.stringify(r.body?.rows?.slice(0, 2)));
      r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'table:waste_booking', joins: ['property_id'], columns: ['booking_number', 'property_id__formatted_address'], limit: 5 } }, staff);
      ok('Related data: a waste booking list with the property\'s address from the property table', r.status < 300 && r.body?.columns?.some((c) => c.key === 'property_id__formatted_address'), msgOf(r));
      r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', groupBy: 'status', chart: { type: 'donut' }, layout: 'both' } }, staff);
      ok('A chart and the list together are returned as the way to draw it', r.body?.presentation?.chart?.type === 'donut' && r.body?.presentation?.layout === 'both', JSON.stringify(r.body?.presentation));
      r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'service_requests', groupBy: 'status', chart: { type: 'radar' } } }, staff);
      ok('…and only bar, line, pie or donut', r.status === 400, msgOf(r));
      // A list saved, published and run with a chart.
      r = await api('POST', '/api/meta/queries', { key: 'requests_by_status', name: 'Requests by status', definition: { source: 'service_requests', groupBy: 'status', chart: { type: 'bar' }, layout: 'both' } }, staff);
      ok('A grouped list with a chart saves', r.status < 300, msgOf(r));
      await api('POST', '/api/meta/queries/requests_by_status/publish', {}, staff);
      r = await api('GET', '/api/meta/runtime/queries/requests_by_status', null, staff);
      ok('…and runs from Reports with its chart', r.status < 300 && r.body?.presentation?.chart?.type === 'bar' && r.body.rows.length > 0, msgOf(r));
      // Related data needs the related table's own permission.
      const role = await api('POST', '/api/roles', { name: 'Waste only', permissions: ['waste.view', 'lowcode.view', 'lowcode.edit', 'lowcode.run'] }, staff);
      const user = await api('POST', '/api/users', { username: 'wasteonly', displayName: 'Waste Only', password: 'copper-kettle-marigold-4', roleId: role.body?.id, mustChangePassword: false }, staff);
      const wt = (await api('POST', '/api/auth/login', { username: 'wasteonly', password: 'copper-kettle-marigold-4' })).body?.token;
      if (wt) {
        r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'table:waste_booking', columns: ['booking_number'], limit: 2 } }, wt);
        ok('A waste officer can list waste bookings', r.status < 300, msgOf(r));
        r = await api('POST', '/api/meta/queries/preview', { definition: { source: 'table:waste_booking', joins: ['customer_id'], columns: ['booking_number', 'customer_id__full_name'], limit: 2 } }, wt);
        ok('…but cannot bring in the customer register without customers.view', r.status === 403, msgOf(r));
      } else ok('A waste-only officer signs in (to check related data permissions)', false, msgOf(user));
      const qb = read(path.join(WEB, 'QueryBuilder.tsx'));
      ok('The key is made from the title, not typed', /export function keyFromTitle/.test(qb) && /Key: \{effectiveKey\}/.test(qb) && !/placeholder="list_key"/.test(qb));
    }

    /* ===================================================================== */
    section('4. Waste: unlimited at no extra cost, and the next available days');
    {
      const types = await api('GET', '/api/waste/booking-types', null, staff);
      const t = (types.body || [])[0];
      let r = await api('POST', '/api/waste/booking-types', { ...t, unlimitedFree: true, fields: undefined }, staff);
      ok('A collection type can be set to unlimited bookings at no extra cost', r.status < 300, msgOf(r));
      const back = (await api('GET', '/api/waste/booking-types', null, staff)).body.find((x) => x.id === t.id);
      ok('…and it is stored', back?.unlimitedFree === true);
      const prop = await one(`SELECT id FROM property.property LIMIT 1`);
      r = await api('GET', `/api/waste/entitlement?typeId=${t.id}&propertyId=${prop.id}`, null, staff);
      ok('…the entitlement says unlimited and never chargeable', r.body?.unlimited === true && r.body?.willBeChargeable === false, msgOf(r));
      const res = await api('GET', '/api/portal/waste-types', null, null).catch(() => null);
      ok('The resident app is told which types are unlimited', /unlimitedFree/.test(read(path.join(ROOT, 'apps', 'api', 'src', 'portal', 'portal.service.ts'))) && !!res);
      const today = new Date().toISOString().slice(0, 10);
      r = await api('GET', `/api/waste/bookable-days?from=${today}`, null, staff);
      ok('The dashboard reads the next available days from the same day verdicts as the calendar', r.status < 300 && Array.isArray(r.body?.days), msgOf(r));
      const ww = read(path.join(WEB, 'WasteWorkspace.tsx'));
      ok('The dashboard shows the first available day and a list of the next ones with what is left', /extra=\{<NextAvailable \/>\}/.test(ww) && /First available: /.test(ww) && /remaining<\/option>/.test(ww));
    }

    /* ===================================================================== */
    section('5. Certificates, favourites and the council\'s menu layout');
    {
      let r = await api('GET', '/api/certificates/register', null, staff);
      ok('A register of every certificate issued', r.status < 300 && Array.isArray(r.body), msgOf(r));
      r = await api('PUT', '/api/me/menu/favourites', { items: [{ key: 'waste:dashboard', label: 'Dashboard' }, { key: 'rates:assessments', label: 'Assessments' }, { key: '<script>', label: 'x' }] }, staff);
      ok('Favourites save on the server for the officer', r.status < 300 && r.body?.favourites?.length === 2, msgOf(r));
      const again = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
      r = await api('GET', '/api/me/menu', null, again.body?.token);
      ok('…and come back on a new sign-in (any browser)', r.body?.favourites?.map((f) => f.key).join(',') === 'waste:dashboard,rates:assessments');
      r = await api('PUT', '/api/menu-layout', { sections: { Rates: { label: 'Rating', order: 10 } }, groups: { 'Venues & Fields:Driving Range': { hidden: true } } }, staff);
      ok('An administrator saves the menu layout', r.status < 300 && r.body?.sections?.Rates?.label === 'Rating', msgOf(r));
      r = await api('GET', '/api/me/menu', null, staff);
      ok('…and every officer reads it', r.body?.layout?.sections?.Rates?.order === 10 && r.body?.layout?.groups?.['Venues & Fields:Driving Range']?.hidden === true);
      const wt = (await api('POST', '/api/auth/login', { username: 'wasteonly', password: 'copper-kettle-marigold-4' })).body?.token;
      if (wt) { r = await api('PUT', '/api/menu-layout', { sections: {} }, wt); ok('…but only an administrator may change it', r.status === 403, msgOf(r)); }
      const app = read(path.join(WEB, 'App.tsx'));
      ok('Rates is in five groups and its certificates sit under Certificates', /RATES_GROUP_ORDER\.map/.test(app) && /inMenu\('certificates'\)/.test(app) && /Section 603 Certificates/.test(app));
      ok('Driving Range is a sub heading of Venues & Fields', /\[\{ sub: 'Driving Range', items: \[/.test(app) && !/Driving Range — /.test(app));
      ok('Information Management is a menu of its own, and its rows have left Administration', /inMenu\('infomgmt'\)/.test(app)
        && app.split("inMenu('admin') && {")[1].split("sub: 'Integrations'")[0].indexOf("key: 'recordsclass'") < 0);
      ok('Query Builder and Reports are one Reporting menu', /menu: 'Reporting'/.test(read(path.join(WEB, 'Modules.ts'))) && /key: 'querybuilder', label: 'Query Builder'/.test(app));
      ok('Collapse all, favourite stars, the council\'s logo in place of its code, and the copyright line', /Collapse all<\/button>/.test(app) && /lg-nav-star/.test(app) && /<SidebarCouncilMark/.test(app) && /lg-nav-copyright/.test(app));
      const tabs = read(path.join(WEB, 'OpenTabs.tsx'));
      ok('Open tabs: arrows, every tab in a list, and Close all', /Scroll the open screens left/.test(tabs) && /All tabs \(/.test(tabs) && /Close all tabs/.test(tabs));
      ok('Every list can be exported to Excel, PDF or CSV', /<ExportMenu get=/.test(read(path.join(WEB, 'DataGrid.tsx'))) && /<ExportMenu get=/.test(read(path.join(WEB, 'QueryBuilder.tsx'))));
    }

    /* ===================================================================== */
    section('6. Signing in to test, and the copyright line');
    {
      const r = await fetch(BASE + '/environment', { headers: { 'X-Council-Code': 'DEMO' } });
      const e = await r.json();
      ok('Production offers the test environment\'s address for the sign-in tick box', (e.switchTo || []).some((x) => x.environment === 'test' && x.url === 'https://staff-test.council.example'), JSON.stringify(e.switchTo));
      ok('…and never an address that is not http(s)', !(e.switchTo || []).some((x) => x.environment === 'training'));
      const sw = read(path.join(WEB, 'EnvironmentSwitch.tsx'));
      ok('The tick box takes the officer to the test sign-in page with the username, never the password', /searchParams\.set\('user'/.test(sw) && !/password/i.test(sw.split('export function EnvironmentSwitch')[1].split('export function carriedUsername')[0].replace(/never their password|password never/gi, '')));
      ok('The test box is offered on production even before a test system exists, and then says what is needed', /A test environment has not been set up for this system yet/.test(sw));
      ok('The running build is shown at the foot of the menu', /Build \{serverBuild\}/.test(read(path.join(WEB, 'App.tsx'))));
      ok('The rates certificates sit under Rates, under a Certificates heading', /s603: 'certs', s721: 'certs'/.test(read(path.join(WEB, 'RatesWorkspace.tsx'))) && /\['certs', 'Certificates'\]/.test(read(path.join(WEB, 'RatesWorkspace.tsx'))));
      ok('An alert on arrival in a non-production system', /role="alertdialog"/.test(sw) && /<EnvironmentArrivalAlert/.test(read(path.join(WEB, 'App.tsx'))));
      const b = await api('PATCH', '/api/config/council-brand', { colour: '', shortName: '', copyright: '© 2026 Demo Regional Council' }, staff);
      const pub = await api('GET', '/api/brand', null, null);
      ok('The council sets its own copyright line for the menu', pub.body?.copyright === '© 2026 Demo Regional Council', msgOf(b));
      await api('PATCH', '/api/config/council-brand', { colour: '', shortName: '' }, staff);
      const pub2 = await api('GET', '/api/brand', null, null);
      ok('…and saving without it does not wipe it', pub2.body?.copyright === '© 2026 Demo Regional Council');
    }

    /* ===================================================================== */
    section('7. Choices with spaces, and the resident app');
    {
      const cl = read(path.join(WEB, 'ChoiceList.tsx'));
      ok('A choice box shows exactly what was typed, spaces included', /value=\{o\}/.test(cl) && !/value=\{o\.trim\(\)\}/.test(cl));
      for (const f of ['WasteWorkspace.tsx', 'VenueWorkspace.tsx', 'ServiceRequestsWorkspace.tsx', 'CommunityWorkspace.tsx', 'HrFormsWorkspace.tsx', 'ScreenBuilder.tsx']) {
        ok(`…and ${f.replace('.tsx', '')} uses it for its select choices`, /<ChoiceList /.test(read(path.join(WEB, f))));
      }
      const acc = read(path.join(MOB, 'screens', 'AccountScreen.tsx'));
      ok('Account details: the licence sits in Identification, above the date of birth', /const idGroup = dob\?\.fieldGroup \|\| 'Identification'/.test(acc) && /rest\.slice\(0, at\), \.\.\.moved, \.\.\.rest\.slice\(at\)/.test(acc));
      const wb = read(path.join(MOB, 'screens', 'NewWasteBookingScreen.tsx'));
      const iCal = wb.indexOf('<CollectionCalendar'), iType = wb.indexOf('<FieldLabel required>Collection type</FieldLabel>'), iItems = wb.indexOf('<FieldLabel>Items for collection</FieldLabel>');
      const iNotes = wb.indexOf('<FieldLabel>Notes (optional)</FieldLabel>'), iPhotos = wb.indexOf('Photos of the items (${');
      ok('Booking a collection: the type is under the calendar', iCal > 0 && iType > iCal && iItems > iType);
      ok('…the items carry a Qty heading', />Qty<\/Text>/.test(wb));
      ok('…the type\'s "Items" choice is merged into the item rows with a quantity', /const itemField = useMemo/.test(wb) && /otherFields\.map/.test(wb));
      ok('…and the notes sit directly above the photos', iNotes > iItems && iPhotos > iNotes);
      const help = read(path.join(MOB, 'components', 'AppHeader.tsx'));
      ok('Help and information is inside Ask the Concierge', /to: 'Help', onlyWhenModuleOff: 'service_requests'/.test(help));
      const asst = read(path.join(MOB, 'screens', 'AssistantScreen.tsx'));
      ok('The Concierge has two doors (find out, get it done) and labels each reply', /'Find out'/.test(asst) && /'Get it done'/.test(asst) && /Service request lodged/.test(asst) && /Browse help topics/.test(asst));
      ok('"Describe it and we\'ll sort it" is now Ask the Concierge', /title="Ask the Concierge"/.test(read(path.join(MOB, 'screens', 'ServiceRequestsScreen.tsx'))) && /navigate\('Assistant', \{ mode: 'do' \}\)/.test(read(path.join(MOB, 'screens', 'ServiceRequestsScreen.tsx'))));
      const chat = await api('POST', '/api/portal/assistant', { message: 'hello' }, null);
      ok('The assistant still answers only a signed-in resident', chat.status === 401 || chat.status === 403, `HTTP ${chat.status}`);
      ok('Concierge is called Appointments in both apps', /label: 'Appointments', icon: 'time-outline'/.test(help) && /key: 'appointments', menu: 'Appointments'/.test(read(path.join(WEB, 'Modules.ts'))));
      const changed = ['screens/NewWasteBookingScreen.tsx', 'screens/AccountScreen.tsx', 'screens/AssistantScreen.tsx', 'screens/ServiceRequestsScreen.tsx', 'screens/AppointmentsScreen.tsx', 'screens/HomeScreen.tsx', 'components/AppHeader.tsx', 'navigation/types.ts', 'api/portal.ts'];
      const drift = changed.filter((f) => read(path.join(MOB, f)) !== read(path.join(MOB2, f)));
      ok('apps/MobileApp carries the same resident app changes', drift.length === 0, drift.join(', '));
      const mig = read(path.join(ROOT, 'db', 'migrations', '0466_changes_v1_11_november.sql'));
      ok('Migration 0466 adds the unlimited flag, favourites, the menu layout and the Appointments rename', /unlimited_free/.test(mig) && /user_menu_favourite/.test(mig) && /menu_layout/.test(mig) && /'Appointments'/.test(mig));
    }
  } catch (e) {
    ok('The suite ran to the end', false, e.stack || String(e));
  }
  await cleanup(admin);
  console.log(`\n  11 NOVEMBER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
