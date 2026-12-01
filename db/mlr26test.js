/* =============================================================================
 * LGERP build 26: the staff testing list of 16 November.
 *
 *   Maps load (the library ships inside the app), Google Maps gets the addresses,
 *   the 360 view shows a booking's whole fee and keeps its button words on hover,
 *   venues browse as a list, the calendar key says tentative once, activity tags
 *   are gone, the incomplete list fixes things, the property save bar stays in
 *   view, one waste booking form everywhere with what is collected required, the
 *   noticeboard never shows the crew's notes, the collection days show on the
 *   slots screen, the dashboard bars open their own requests, drafts offer draft
 *   actions, the Kanban asks for a comment, the monthly chart shows numbers, the
 *   request's Communications shows what the customer was sent, an asset location
 *   finds the venues, and the Home Open button opens the module's main list.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr26-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr26test';
const PORT = 4433;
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
  console.log('LGERP 26 self-test, building a throwaway test database…');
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
    const vw = read(path.join(WEB, 'VenueWorkspace.tsx')), ww = read(path.join(WEB, 'WasteWorkspace.tsx')), sw = read(path.join(WEB, 'ServiceRequestsWorkspace.tsx'));
    /* ===================================================================== */
    section('1. Maps');
    const mv = read(path.join(WEB, 'MapView.tsx'));
    ok('The map library ships inside the app, so the security policy (scripts from the app only) lets it load', /LEAFLET_BASE = '\/vendor\/leaflet\/'/.test(mv) && !/unpkg/.test(code(path.join(WEB, 'MapView.tsx'))) && fs.existsSync(path.join(ROOT, 'apps', 'web', 'public', 'vendor', 'leaflet', 'leaflet.js')) && fs.existsSync(path.join(ROOT, 'apps', 'web', 'public', 'vendor', 'leaflet', 'LICENSE.txt')));
    ok('…with its marker images', fs.existsSync(path.join(ROOT, 'apps', 'web', 'public', 'vendor', 'leaflet', 'images', 'marker-icon.png')) && /Icon\.Default\.imagePath = LEAFLET_BASE \+ 'images\/'/.test(mv));
    ok('…and the staff web server still allows scripts from the app, and otherwise only Google Maps (build 39)', /"script-src 'self'" \+ GOOGLE_MAPS_SCRIPT/.test(read(path.join(ROOT, 'apps', 'web', 'serve.cjs'))) && !/GOOGLE_MAPS_SCRIPT = '[^']*\bhttps?:(?!\/\/(maps\.googleapis|\*\.googleapis|\*\.gstatic|\*\.google|\*\.ggpht|\*\.googleusercontent)\.)/.test(read(path.join(ROOT, 'apps', 'web', 'serve.cjs'))));
    ok('When the street tiles cannot be fetched, the venue map, the run plan and My Jobs swap to their plain plan', ['VenueWorkspace.tsx', 'WasteWorkspace.tsx', 'WorksScheduling.tsx'].every((f) => /watchTiles\(L\.tileLayer/.test(read(path.join(WEB, f)))) && /export function watchTiles/.test(mv));
    ok('Google Maps is given each stop\'s address, not its pin', /encodeURIComponent\(String\(s\.address\)\)/.test(ww));

    /* ===================================================================== */
    section('2. Venues and the 360 view');
    const cv = read(path.join(WEB, 'CustomerView.tsx'));
    ok('The 360 view shows a booking\'s whole fee, as the booking does', /fmtMoney\(r\.total \?\? r\.hireFee\)/.test(cv) && /'Fees', 'Bond'/.test(cv));
    const bk = (await G('/api/venue/bookings')).body || [];
    ok('…and the list it reads carries that total', bk.length === 0 || bk.every((r) => r.total != null));
    ok('The 360 action buttons keep their words under the pointer', /\.lg-customer-view__button-2:not\(:disabled\):hover \{[^}]*color: var\(--lg-white\)/.test(read(path.join(WEB, 'styles', 'screens', 'batch4.css'))));
    ok('Venues can be browsed as a list as well as cards, remembered for the officer', /aria-label="Show the venues as"/.test(vw) && /gridId="venue-browse-list"/.test(vw) && /lg\.venues\.view/.test(vw));
    ok('The calendar key explains tentative once', !/Dashed: tentative, held or not paid yet/.test(vw) && /Tentative \(a hold, or not paid yet\)/.test(vw));
    ok('Activity tags are gone from the venue form; event types are what is searched', !/Activity tags \(comma-separated\)/.test(vw));
    ok('Incomplete Hours or Fees opens the venue at its Hours tab, or its fee schedule', /Set hours<\/button>/.test(vw) && /Set fees<\/button>/.test(vw) && /initialTab="hours"/.test(vw) && /initialVenueId=\{goOpts\?\.venueId\}/.test(vw));

    /* ===================================================================== */
    section('3. Properties');
    const pf = read(path.join(WEB, 'PropertyForm.tsx'));
    ok('Save changes stays in view and says when there are changes not saved', /lg-property-form__savebar/.test(pf) && /not saved yet/.test(pf) && /position: sticky/.test(read(path.join(WEB, 'styles', 'screens', 'batch3.css')).split('lg-property-form__savebar')[1] || ''));

    /* ===================================================================== */
    section('4. Waste bookings');
    const pa = read(path.join(WEB, 'PropertyActionModals.tsx'));
    ok('A property\'s Book a waste collection opens the waste module\'s own form, which asks the type\'s questions', /<WasteBookingDrawer id=\{null\} initialPropertyId=\{propertyId\}/.test(pa) && !/function WasteBookingForm\(/.test(pa));
    ok('What is being collected is required', /form\.require\('item0'/.test(ww) && /What is being collected <RequiredMark \/>/.test(ww));
    ok('The Collection Slots screen shows the days a booking can be made for, from Annual Parameters', /Collection days from Annual Parameters/.test(ww) && /onAnnual=\{\(\) => go\('annual'\)\}/.test(ww));
    const bulky = await one(`SELECT id FROM property.waste_booking_type WHERE is_active ORDER BY name LIMIT 1`);
    await tdb.query(`UPDATE property.waste_booking_type SET iwasteless_enabled=true WHERE id=$1`, [bulky.id]).catch(() => {});
    const prop = await one(`SELECT id FROM property.property ORDER BY created_at LIMIT 1`);
    const cust = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);
    const fields = (await G(`/api/waste/booking-types/${bulky.id}/fields`)).body || [];
    const intake = {}; for (const f of fields) if (f.isRequired) intake[f.fieldKey] = 'Front kerb';
    let wb = null;
    /* The first collection day 40 or more days out: a fixed 40 fell on a day
       collections do not run (found 20 November 2026). */
    for (let n = 40; n < 48 && !(wb && wb.status < 300); n++) wb = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'Please park in the laneway', items: [{ description: 'Sofa', quantity: 2 }], intakeData: intake, iwasteless: true, collectionDate: plusDays(n) });
    ok('A booking offered on the noticeboard is made', wb.status < 300, msgOf(wb));
    const board = (await G('/api/waste/noticeboard')).body || [];
    const mine = board.find((l) => l.bookingId === wb.body?.id);
    ok('The noticeboard describes the items', !!mine && /2× Sofa/.test(mine.description || ''), JSON.stringify(mine || {}).slice(0, 200));
    ok('…and never the notes for the crew', !!mine && !/laneway/i.test(mine.description || ''));
    // A listing published before build 26 with the notes as its description is corrected by 0490.
    await tdb.query(`UPDATE property.waste_noticeboard SET description='Please park in the laneway' WHERE booking_id=$1`, [wb.body.id]);
    await tdb.query(read(path.join(__dirname, 'migrations', '0490_staff_testing_26.sql')));
    const fixed = await one(`SELECT description FROM property.waste_noticeboard WHERE booking_id=$1`, [wb.body.id]);
    ok('Migration 0490 replaces a listing\'s description that was the crew\'s notes with the items', fixed && fixed.description === '2× Sofa', JSON.stringify(fixed));
    ok('The staff and resident forms say the notes are never shown on the noticeboard', /The notes for the crew are never shown on the noticeboard/.test(ww)
      && [MOB, MOB2].every((m) => /Your notes for the crew are never shown/.test(read(path.join(m, 'screens', 'NewWasteBookingScreen.tsx'))) && !/if \(notes\) return notes/.test(read(path.join(m, 'screens', 'NewWasteBookingScreen.tsx')))));

    /* ===================================================================== */
    section('5. Service requests');
    const type = await one(`SELECT id FROM property.sr_request_type WHERE is_active AND COALESCE(kind,'service')='service' ORDER BY name LIMIT 1`);
    const srIntake = {}; for (const f of (await tdb.query(`SELECT field_key, field_type, options FROM property.sr_type_field WHERE type_id=$1 AND is_required`, [type.id])).rows) srIntake[f.field_key] = f.field_type === 'select' ? String(f.options || 'x').split(',')[0].trim() : f.field_type === 'number' ? 1 : f.field_type === 'date' ? plusDays(1) : f.field_type === 'checkbox' ? true : 'ABC123';
    const sr = await P('/api/sr/requests', { typeId: type.id, customerId: cust.id, location: '5 Test Street', locationKind: 'address', description: 'Build 26 check', intakeData: srIntake });
    ok('A request is lodged', sr.status < 300 && !!sr.body?.id, msgOf(sr));
    const age = (await G('/api/sr/requests?scope=age-0-7')).body || [];
    const old = (await G('/api/sr/requests?scope=age-30-plus')).body || [];
    ok('The dashboard\'s age bars open their own requests', age.some((r) => r.id === sr.body.id) && !old.some((r) => r.id === sr.body.id));
    ok('…as does Not started', ((await G('/api/sr/requests?scope=not-started')).body || []).some((r) => r.id === sr.body.id));
    ok('…and each bar is wired to its own list', /onGo\('age-0-7'\)/.test(sw) && /onGo\('age-30-plus'\)/.test(sw) && /item: 'not-started'/.test(sw));
    const det = (await G(`/api/sr/requests/${sr.body.id}`)).body;
    ok('The request\'s Communications shows what the customer was sent when it was lodged, channel by channel', (det.communications || []).some((c) => c.kind === 'notice to the customer' && /received/i.test(c.subject || '')), JSON.stringify(det.communications || []).slice(0, 300));
    const mv2 = await P(`/api/sr/requests/${sr.body.id}/stage`, { stage: 'investigation', comment: 'Crew booked for Thursday.' });
    const comments = (await G(`/api/sr/requests/${sr.body.id}/comments`)).body || [];
    ok('A move on the Kanban board can carry a comment, recorded on the request', mv2.status < 300 && comments.some((c) => /Crew booked for Thursday/.test(c.body || '')), msgOf(mv2));
    ok('…and the board asks for it on every move', /function MoveCommentDialog/.test(sw) && /setMoving\(\{ id: d\.id/.test(sw));
    ok('A draft offers no status change, finalise, assign or reallocate', /hide: \(r\) => !canEdit \|\| isDraftRow\(r\) \}/.test(sw) && /canEdit && !r\.isDraft && \(/.test(sw));
    ok('The monthly chart shows its numbers on the bars and in a table', /aria-label="Requests received and finalised by month"/.test(sw) && /aria-hidden="true">\{m\.received\}/.test(sw));
    const venue = await one(`SELECT name FROM property.venue WHERE is_active ORDER BY name LIMIT 1`);
    const hits = venue ? (await G(`/api/sr/location-search?q=${encodeURIComponent(venue.name.slice(0, 5))}&kind=asset`)).body || [] : [];
    ok('A council asset, park or reserve location finds the venues and fields', !venue || hits.some((h) => h.kind === 'venue' && h.label.startsWith(venue.name)), JSON.stringify(hits).slice(0, 200));

    ok('Pay my rates opens on the property it was pressed from, choosing among the ratepayer\'s own accounts only', [MOB, MOB2].every((m) => {
      const pr = read(path.join(m, 'screens', 'PayRatesScreen.tsx')), pd = read(path.join(m, 'screens', 'PropertyDetailScreen.tsx')), ps = read(path.join(m, 'screens', 'PropertiesScreen.tsx'));
      return /accounts\.find\(\(a\) => a\.propertyId === fromProperty\)/.test(pr) && /navigate\('PayRates', \{ propertyId: id \}\)/.test(pd) && /navigate\('PayRates', \{ propertyId: p\.propertyId \}\)/.test(ps);
    }));
    const ro = (await G('/api/portal/rates-payment-options')).status;
    ok('…and the accounts it chooses from are still the signed-in resident\'s (staff are refused the resident route)', ro === 401 || ro === 403, String(ro));

    ok('My Properties only offers what the council takes in the app, or what the resident already has', [MOB, MOB2].every((m) => {
      const ps = read(path.join(m, 'screens', 'PropertiesScreen.tsx'));
      return /\{offers\.certificates && <PillButton title="Certificates & maps"/.test(ps) && /\{offers\.numbering && <PillButton title="Street numbering"/.test(ps) && /\{offers\.natureStrip && <PillButton title="Nature strip help"/.test(ps);
    }));

    /* ===================================================================== */
    section('6. Home dashboards');
    const hd = read(path.join(WEB, 'HomeDashboards.tsx'));
    ok('The Open button opens the module\'s main list, and dashboards without one have no button', /\{cur && cur\.main && <button onClick=\{\(\) => onOpen\(cur\.key, cur\.main\)\}/.test(hd) && /key: 'permits', label: 'Permits & Approvals', perm: 'permits\.view', main: 'register', mainLabel: 'All Permits'/.test(hd));

    /* ===================================================================== */
    section('7. The stamp and the wording');
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-26', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-26'));
    const words = [wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update')), read(path.join(__dirname, 'migrations', '0490_staff_testing_26.sql'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
