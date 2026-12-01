/* =============================================================================
 * LGERP — THE COUNCIL'S OWN MENU, END TO END.
 *
 * WHAT THIS IS ABOUT. The resident app's menu used to be compiled into it: the
 * labels, the sub-lines, the order and the home-screen headings were a fixed
 * array in apps/mobile/src/components/AppHeader.tsx and a fixed set of tiles in
 * HomeScreen.tsx. A council that wanted "Concierge" called something else, or
 * wanted one of its own published forms on the home screen rather than two taps
 * down inside Council Forms, needed a NEW BUILD of the resident app — an export
 * and a repackage of the PWA, or a store resubmission and a review.
 *
 * meta.nav_item has existed for this since migration 0129, whose own header
 * says "the staff web sidebar; the resident app menu later". Migration 0294 is
 * later: an audience, a fourth target kind naming a built-in part of the app, a
 * home-screen flag and a sub-line.
 *
 * This suite exercises the whole path through the real HTTP doors: the staff
 * Navigation designer writes, and GET /api/portal/nav is what a resident app
 * reads. It is written around the four things that could go wrong, in order of
 * how much they would cost:
 *
 *   1. A RESIDENT SEEING SOMETHING THAT IS NOT THEIRS. A low-code LIST is a
 *      query over the whole council's records with no way to narrow it to the
 *      resident reading it, so a resident-facing list is a list of other
 *      residents' records. Refused at the designer, dropped by the runtime, and
 *      refused by a CHECK constraint in the database — all three are checked
 *      here, including the constraint directly, because the first two are code
 *      and code gets edited.
 *
 *   2. A MENU RE-OPENING A DOOR A SWITCH CLOSED. An entry pointing at a module
 *      the council has switched off must not put the tile back.
 *
 *   3. A FORM A RESIDENT MAY NOT SEE. meta.screen.resident_facing exists
 *      because the portal once served every published screen, including staff
 *      dashboards (migration 0283). A nav entry is a second door onto the same
 *      renderer and asks the same question.
 *
 *   4. NOTHING MOVING FOR THE COUNCIL THAT NEVER TOUCHED IT. Every pre-0294
 *      row defaults to the staff audience, so a council's upgrade must leave
 *      their sidebar exactly as it was and leave the resident app as shipped.
 *
 * Run:  DATABASE_URL=… node residentnavtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_resnavtest';
const PORT = 4147;
const BASE = `http://127.0.0.1:${PORT}`;

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { /* not json */ }
  return { status: r.status, body: j, raw: t };
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP resident-menu test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const staff = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!staff) { console.error('Could not sign in as staff.'); await cleanup(admin); process.exit(2); }
    const reg = await api('POST', '/api/portal/register', { email: 'navtest@example.com', password: 'secret-tin-roof-9' });
    const resident = reg.body?.token;
    if (!resident) { console.error('Could not register a resident:', reg.raw); await cleanup(admin); process.exit(2); }

    /* Every assertion below counts a DELTA or looks for a named entry rather
       than asserting an absolute size, so the suite does not break the next
       time a row is added to the demonstration seed. */
    const navOf = async (tok = resident) => {
      const r = await api('GET', '/api/portal/nav', null, tok);
      return { status: r.status, items: (r.body && r.body.items) || [], raw: r.raw };
    };
    const find = (items, label) => items.find((i) => i.label === label) || null;
    const save = (dto) => api('POST', '/api/meta/nav', dto, staff);

    /* The council's switches as they stand, so the suite can put them back
       after it has moved one. Read once: `switchedOn` is what the
       administrator stored, which is what a save expects back. */
    const overview = (await api('GET', '/api/config/modules', null, staff)).body || {};
    const residentMap = {}; for (const m of (overview.resident || [])) residentMap[m.key] = m.switchedOn;
    const staffMap = {}; for (const m of (overview.staff || [])) staffMap[m.key] = m.switchedOn;

    /* ---- HOW THIS SUITE MAKES TIME PASS ---------------------------------
     * The resident menu is cached for thirty seconds in the COUNCIL namespace,
     * and every write that could change it bumps that namespace — which is the
     * whole point: an administrator's change has to reach residents on their
     * next look rather than after a TTL.
     *
     * Several checks below reach PAST the designer and change a row or a screen
     * flag with SQL, to prove the runtime re-checks things the designer already
     * validated. Those writes bump nothing, so the suite bumps the namespace
     * itself by re-saving the switches unchanged. Without this the assertions
     * would be racing a thirty-second cache and would pass or fail by how
     * quickly the machine ran.
     */
    const bump = () => api('PATCH', '/api/config/modules', { staff: staffMap, resident: residentMap }, staff);

    // ======================================================================
    section('1. Who is allowed to read it');
    let r = await api('GET', '/api/portal/nav');
    ok('A resident menu is not readable without a session', r.status === 401, `HTTP ${r.status}`);
    r = await api('GET', '/api/portal/nav', null, staff);
    ok('…and a STAFF session does not unlock it either — a different token store, as everywhere else in the portal',
      r.status === 401, `HTTP ${r.status}`);
    const first = await navOf();
    ok('A signed-in resident can read it', first.status === 200, `HTTP ${first.status} ${first.raw.slice(0, 120)}`);
    ok('…and it answers with a list of items', Array.isArray(first.items), first.raw.slice(0, 120));

    // ======================================================================
    section('2. The council that has never touched it — nothing moves');
    /* The seed (migration 0129) puts two items in this table, both of them
       placed in the STAFF sidebar before an audience column existed. The whole
       risk of this change is that an upgrade silently publishes a council's
       internal list to every resident, so this is the assertion that matters
       most on the morning after. */
    const seeded = (await api('GET', '/api/meta/nav', null, staff)).body || [];
    ok('The seeded menu items are all marked for staff, which is what every pre-upgrade row becomes',
      seeded.length >= 2 && seeded.every((i) => i.audience === 'staff'),
      JSON.stringify(seeded.map((i) => [i.label, i.audience])));
    ok('So a resident sees none of them', first.items.length === 0, JSON.stringify(first.items.map((i) => i.label)));
    const staffRuntime = await api('GET', '/api/meta/runtime/nav', null, staff);
    const staffLabels = (staffRuntime.body || []).flatMap((s) => s.items.map((i) => i.label));
    ok('…and the staff sidebar still carries them, unchanged',
      staffLabels.includes('Report a Complaint') && staffLabels.includes('Recent Service Requests'),
      JSON.stringify(staffLabels));

    // ======================================================================
    section('3. Renaming a part of the app, which is the commonest ask');
    const concierge = await save({
      audience: 'resident', section: 'My Bookings', label: 'Book an appointment',
      subLabel: 'See a rates officer at the counter',
      targetType: 'module', targetKey: 'appointments', sortOrder: 5, isActive: true,
    });
    ok('An entry can be pointed at a built-in part of the resident app', concierge.status < 300, `HTTP ${concierge.status} ${concierge.raw.slice(0, 160)}`);
    let items = (await navOf()).items;
    const appt = find(items, 'Book an appointment');
    ok('The resident app is told the new label', !!appt, JSON.stringify(items.map((i) => i.label)));
    ok('…with the key of the part of the app it renames, and no route — the app resolves the destination itself',
      appt && appt.target && appt.target.kind === 'module' && appt.target.key === 'appointments'
      && !('route' in (appt.target || {})) && !('screen' in (appt.target || {})),
      JSON.stringify(appt && appt.target));
    ok('…and the line underneath, the section and the order the council typed',
      appt && appt.sub === 'See a rates officer at the counter' && appt.section === 'My Bookings' && appt.order === 5,
      JSON.stringify(appt));
    ok('A renaming carries NO home-screen answer — where a built-in module shows is the placement map and nothing else, '
      + 'so there is one answer to that question rather than two that can disagree',
      appt && appt.home === null, JSON.stringify(appt && appt.home));
    ok('The change reaches a resident on the next read rather than after a cache expiry — the save bumps the namespace',
      !!appt, 'read immediately after the save, with no wait');
    const runtime2 = await api('GET', '/api/meta/runtime/nav', null, staff);
    ok('…and a part of the RESIDENT app never appears in the staff sidebar',
      !(runtime2.body || []).flatMap((s) => s.items.map((i) => i.label)).includes('Book an appointment'),
      JSON.stringify((runtime2.body || []).flatMap((s) => s.items.map((i) => i.label))));

    section('3b. …and it cannot name something that is not there');
    ok('An unknown part of the app is refused, with the reason, rather than saved as an entry that goes nowhere',
      (await save({ audience: 'resident', section: 'My Services', label: 'Nope', targetType: 'module', targetKey: 'teleportation' })).status === 400);
    ok('A part of the resident app cannot be put in the STAFF sidebar — there is no screen there for it',
      (await save({ audience: 'staff', section: 'Custom Menu', label: 'Nope', targetType: 'module', targetKey: 'rates' })).status === 400);
    ok('An entry with no label at all is refused',
      (await save({ audience: 'resident', section: 'My Services', label: '   ', targetType: 'module', targetKey: 'rates' })).status === 400);

    // ======================================================================
    section('4. A menu may not re-open a door a switch closed');
    const permitEntry = await save({
      audience: 'resident', section: 'My Services', label: 'Apply for a permit',
      targetType: 'module', targetKey: 'permits', sortOrder: 20, isActive: true,
    });
    ok('An entry for Permits saves while Permits is on', permitEntry.status < 300, `HTTP ${permitEntry.status}`);
    ok('…and the resident app is told about it', !!find((await navOf()).items, 'Apply for a permit'));

    const off = await api('PATCH', '/api/config/modules', { staff: staffMap, resident: { ...residentMap, permits: false } }, staff);
    ok('Permits can be switched off for the resident app', off.status < 300, `HTTP ${off.status}`);
    items = (await navOf()).items;
    ok('THE MENU ENTRY GOES WITH IT. A council that switched Permits off must not get the tile back because somebody '
      + 'had typed a menu entry for it — the endpoints behind it refuse anyway, which is exactly why it must not be offered',
      !find(items, 'Apply for a permit'), JSON.stringify(items.map((i) => i.label)));
    ok('…and the entry the council typed is still on file rather than deleted, so switching the module back on restores it',
      ((await api('GET', '/api/meta/nav', null, staff)).body || []).some((i) => i.label === 'Apply for a permit'));
    const on = await api('PATCH', '/api/config/modules', { staff: staffMap, resident: { ...residentMap, permits: true } }, staff);
    ok('Switching Permits back on brings the entry back', on.status < 300 && !!find((await navOf()).items, 'Apply for a permit'));

    // ======================================================================
    section('5. A form the council published, placed where residents will find it');
    const place = await save({
      audience: 'resident', section: 'My Services', label: 'Report a complaint',
      subLabel: 'Tell us what happened', targetType: 'screen', targetKey: 'resident_complaint',
      sortOrder: 10, showOnHome: true, isActive: true,
    });
    ok('A published, resident-facing form can be placed in the resident menu', place.status < 300, `HTTP ${place.status} ${place.raw.slice(0, 160)}`);
    items = (await navOf()).items;
    const form = find(items, 'Report a complaint');
    ok('The resident app is told about it, by form key', form && form.target.kind === 'form' && form.target.key === 'resident_complaint', JSON.stringify(form));
    ok('…and that it belongs on the home screen, because somebody ticked the box', form && form.home === true, JSON.stringify(form && form.home));
    ok('…with the line underneath, so it is not the one tile on the screen with nothing under it',
      form && form.sub === 'Tell us what happened');

    /* The privacy half of migration 0283, asked again at this second door. */
    await tdb.query(`UPDATE meta.screen SET resident_facing = false WHERE key = 'resident_complaint'`);
    await bump();
    ok('A form NOT marked for residents is dropped from the resident menu, even though a council had placed it — '
      + 'the same question migration 0283 asks at the forms list, asked again at this second door onto the same renderer',
      !find((await navOf()).items, 'Report a complaint'), 'resident_facing set false behind the designer');
    await tdb.query(`UPDATE meta.screen SET resident_facing = true WHERE key = 'resident_complaint'`);
    await bump();
    ok('…and it comes back when the tick comes back', !!find((await navOf()).items, 'Report a complaint'));

    await tdb.query(`UPDATE meta.screen SET is_active = false WHERE key = 'resident_complaint'`);
    await bump();
    ok('A form that has been made inactive is dropped rather than drawn and then refused on the tap',
      !find((await navOf()).items, 'Report a complaint'));
    await tdb.query(`UPDATE meta.screen SET is_active = true WHERE key = 'resident_complaint'`);
    await bump();

    /* A form with a draft and no published version. The designer's picker only
       offers published ones, so this is the row that gets there by the form
       being UNPUBLISHED after it was placed. */
    await tdb.query(
      `INSERT INTO meta.screen (key, name, screen_type, description, resident_facing)
       VALUES ('navtest_draft_only', 'Draft Only Form', 'form', 'Never published.', true)`);
    await tdb.query(
      `INSERT INTO meta.screen_version (screen_id, version, state, layout)
       SELECT id, 1, 'draft', '{"type":"screen","children":[]}'::jsonb FROM meta.screen WHERE key='navtest_draft_only'`);
    const draftPlaced = await tdb.query(
      `INSERT INTO meta.nav_item (section, label, target_type, target_key, audience, sort_order, show_on_home)
       VALUES ('My Services', 'Draft Only Form', 'screen', 'navtest_draft_only', 'resident', 60, true) RETURNING id`);
    ok('A form with only a DRAFT version is dropped — a resident tapping it would meet a 404 on a screen the '
      + 'council believes they published', !find((await navOf()).items, 'Draft Only Form'));
    await tdb.query(
      `UPDATE meta.screen_version SET state='published', published_at=now()
         WHERE screen_id = (SELECT id FROM meta.screen WHERE key='navtest_draft_only')`);
    await bump();
    ok('…and publishing it is all it takes for the entry the council already placed to start working',
      !!find((await navOf()).items, 'Draft Only Form'));
    await tdb.query(`DELETE FROM meta.nav_item WHERE id=$1`, [draftPlaced.rows[0].id]);

    /* A key naming nothing at all. This is what a council on a newer server
       than their app looks like from the other direction, and it is also what
       a renamed form key leaves behind. */
    const ghost = await tdb.query(
      `INSERT INTO meta.nav_item (section, label, target_type, target_key, audience, sort_order)
       VALUES ('My Services', 'Ghost Form', 'screen', 'no_such_form_anywhere', 'resident', 70) RETURNING id`);
    await bump();
    ok('An entry whose form does not exist at all is dropped', !find((await navOf()).items, 'Ghost Form'));
    await tdb.query(`DELETE FROM meta.nav_item WHERE id=$1`, [ghost.rows[0].id]);

    // ======================================================================
    section('6. A LIST CANNOT GO TO RESIDENTS, and it is refused three times');
    const asList = await save({
      audience: 'resident', section: 'My Services', label: 'Recent requests',
      targetType: 'query', targetKey: 'recent_service_requests',
    });
    ok('The designer refuses to put a list in the resident menu', asList.status === 400, `HTTP ${asList.status}`);
    ok('…and says WHY, in terms of what it would cost rather than as a validation error',
      /whole council|every resident|everybody else/i.test(String(asList.body && asList.body.message)),
      JSON.stringify(asList.body && asList.body.message));
    ok('…and names what the council CAN have instead, because the ask is usually satisfiable',
      /form/i.test(String(asList.body && asList.body.message)));
    ok('The same list in the STAFF sidebar is still perfectly fine — this is about audience, not about lists',
      (await save({ audience: 'staff', section: 'Custom Menu', label: 'Recent requests (office)', targetType: 'query', targetKey: 'recent_service_requests' })).status < 300);
    ok('"Both" is refused too, which is the spelling somebody reaches for next',
      (await save({ audience: 'both', section: 'Custom Menu', label: 'Recent requests (both)', targetType: 'query', targetKey: 'recent_service_requests' })).status === 400);

    /* THE DATABASE ITSELF, because the two checks above are code. A future
       route that forgets the rule must not be able to write the row. */
    let constraintHeld = false;
    try {
      await tdb.query(
        `INSERT INTO meta.nav_item (section, label, target_type, target_key, audience)
         VALUES ('My Services', 'Straight past the service', 'query', 'recent_service_requests', 'resident')`);
    } catch (e) { constraintHeld = /nav_item_resident_not_a_list|check constraint/i.test(e.message); }
    ok('And the DATABASE refuses it, so a future route that forgets cannot store one',
      constraintHeld, 'migration 0294, constraint nav_item_resident_not_a_list');

    /* And the runtime drops one anyway, which is the third of the three. The
       row can only be made by lifting the constraint, so that is what this
       does, and puts it straight back. */
    await tdb.query(`ALTER TABLE meta.nav_item DROP CONSTRAINT nav_item_resident_not_a_list`);
    const smuggled = await tdb.query(
      `INSERT INTO meta.nav_item (section, label, target_type, target_key, audience, sort_order)
       VALUES ('My Services', 'Smuggled list', 'query', 'recent_service_requests', 'resident', 80) RETURNING id`);
    await bump();
    ok('…and even with the constraint lifted and the row forced in, the resident runtime still drops it',
      !find((await navOf()).items, 'Smuggled list'), 'the third of the three refusals');
    await tdb.query(`DELETE FROM meta.nav_item WHERE id=$1`, [smuggled.rows[0].id]);
    await tdb.query(
      `ALTER TABLE meta.nav_item ADD CONSTRAINT nav_item_resident_not_a_list
         CHECK (audience = 'staff' OR target_type <> 'query')`);

    // ======================================================================
    section('7. A web link opens beside the app, and only ever http(s)');
    ok('A link with no scheme is refused',
      (await save({ audience: 'resident', section: 'My Services', label: 'Our website', targetType: 'url', url: 'council.nsw.gov.au' })).status === 400);
    ok('A javascript: link is refused — the oldest trick there is, and this is the line that would execute it',
      (await save({ audience: 'resident', section: 'My Services', label: 'Bad', targetType: 'url', url: 'javascript:alert(1)' })).status === 400);
    ok('An empty link is refused',
      (await save({ audience: 'resident', section: 'My Services', label: 'Bad', targetType: 'url', url: '   ' })).status === 400);
    const link = await save({
      audience: 'resident', section: 'My Details', label: 'Our website',
      subLabel: 'News, forms and contact details', targetType: 'url',
      url: 'https://example.gov.au/library', sortOrder: 30, showOnHome: false, isActive: true,
    });
    ok('An https link saves', link.status < 300, `HTTP ${link.status} ${link.raw.slice(0, 160)}`);
    items = (await navOf()).items;
    const web = find(items, 'Our website');
    ok('…and reaches the resident app as a link', web && web.target.kind === 'url' && web.target.url === 'https://example.gov.au/library', JSON.stringify(web));
    ok('…in the menu but not on the home screen, because nobody ticked the box', web && web.home === false, JSON.stringify(web && web.home));

    /* The scheme is re-checked on the way out as well, for the same reason the
       list is: the save is one route and the row outlives it. */
    await tdb.query(`UPDATE meta.nav_item SET url='javascript:alert(1)' WHERE label='Our website'`);
    await bump();
    ok('A link rewritten behind the designer to something that is not http(s) is dropped on the way out too',
      !find((await navOf()).items, 'Our website'), 'checked at the door and again at the runtime');
    await tdb.query(`UPDATE meta.nav_item SET url='https://example.gov.au/library' WHERE label='Our website'`);
    await bump();
    ok('…and comes back when the address is an address again', !!find((await navOf()).items, 'Our website'));

    // ======================================================================
    section('8. The two menus are two menus');
    const both = await save({
      audience: 'both', section: 'Shared', label: 'Report a complaint (shared)',
      targetType: 'screen', targetKey: 'resident_complaint', sortOrder: 40, isActive: true,
    });
    ok('A form can be put in both menus at once', both.status < 300, `HTTP ${both.status}`);
    ok('…and the resident sees it', !!find((await navOf()).items, 'Report a complaint (shared)'));
    const runtime3 = await api('GET', '/api/meta/runtime/nav', null, staff);
    const labels3 = (runtime3.body || []).flatMap((s) => s.items.map((i) => i.label));
    ok('…and so does the office', labels3.includes('Report a complaint (shared)'), JSON.stringify(labels3));
    ok('A resident-only entry never appears in the office sidebar', !labels3.includes('Our website'), JSON.stringify(labels3));
    ok('A staff-only entry never appears in the resident app',
      !find((await navOf()).items, 'Recent requests (office)'));

    // ======================================================================
    section('9. Hidden, ordered, and removed');
    const hide = (await api('GET', '/api/meta/nav', null, staff)).body.find((i) => i.label === 'Our website');
    ok('A council can un-tick Active on a resident entry',
      (await save({ ...hide, isActive: false })).status < 300);
    ok('…and it stops being sent to the app at all. "Shown in neither place" is this tick and nothing else, so an '
      + 'entry can never be in the table, switched on, and reachable from nowhere',
      !find((await navOf()).items, 'Our website'));
    ok('Ticking it back brings it back', (await save({ ...hide, isActive: true })).status < 300 && !!find((await navOf()).items, 'Our website'));

    items = (await navOf()).items;
    const orders = items.map((i) => i.order);
    ok('The app is handed the entries already in order, so it is not sorting a list it did not compose',
      orders.every((o, i) => i === 0 || orders[i - 1] <= o), JSON.stringify(items.map((i) => [i.label, i.order])));
    ok('Every entry carries an id, a label and a target, which is the whole of what the app needs',
      items.length > 0 && items.every((i) => !!i.id && !!i.label && !!i.target && !!i.target.kind),
      JSON.stringify(items[0]));

    const toGo = (await api('GET', '/api/meta/nav', null, staff)).body.find((i) => i.label === 'Book an appointment');
    ok('A renaming can be removed', (await api('DELETE', `/api/meta/nav/${toGo.id}`, null, staff)).status < 300);
    ok('…and the app goes back to the wording it ships with, because nothing is sent for that module any more',
      !find((await navOf()).items, 'Book an appointment'));

    // ======================================================================
    section('10. What the resident app is NOT told');
    items = (await navOf()).items;
    const anyRoute = items.filter((i) => {
      const t = JSON.stringify(i.target || {});
      return /Screen"|route"|navigate/i.test(t);
    });
    ok('No entry carries a route, a screen name or anything navigable. RootNavigator.tsx checks a destination from '
      + 'outside the app against an allow-list rather than trusting it, and a menu typed by staff into a database '
      + 'is outside the app — so a module entry carries a KEY and the app resolves the rest',
      anyRoute.length === 0, JSON.stringify(anyRoute));
    const residentOnlyShapes = items.every((i) => ['module', 'form', 'url'].includes(i.target.kind));
    ok('…and the only three shapes that reach the app are a module key, a form key and a web address',
      residentOnlyShapes, JSON.stringify(items.map((i) => i.target.kind)));

    // ======================================================================
    section('11. The app-config half: a change has to be readable without a relaunch');
    /* The menu is only half the problem. Which modules are on was read once at
       launch and never again, and a resident who has added the app to their home
       screen does not cold-start it. The app now re-reads both when it comes
       back to the foreground; what this asserts is the server half — that the
       answer changes immediately after the save rather than after a TTL. */
    const cfgBefore = (await api('GET', '/api/portal/app-config', null, resident)).body || {};
    ok('App-config answers a resident', !!cfgBefore.modules, JSON.stringify(Object.keys(cfgBefore)));
    await api('PATCH', '/api/config/modules', { staff: staffMap, resident: { ...residentMap, waste_noticeboard: false } }, staff);
    const cfgAfter = (await api('GET', '/api/portal/app-config', null, resident)).body || {};
    ok('…and a module switched off a moment ago is already off when the app next looks',
      cfgAfter.modules.waste_noticeboard === false, JSON.stringify(cfgAfter.modules.waste_noticeboard));
    await bump();
    const cfgBack = (await api('GET', '/api/portal/app-config', null, resident)).body || {};
    ok('…and back on again the same way', cfgBack.modules.waste_noticeboard !== false);
    ok('Placement still comes back beside the switches, and is still a separate answer — a module shown only in the '
      + 'menu is fully usable, so it has to stay true in the map the endpoints are gated on',
      !!cfgBack.placement && typeof cfgBack.placement === 'object', JSON.stringify(Object.keys(cfgBack.placement || {})).slice(0, 80));

    // ======================================================================
    section('12. The designer tells the screen what it may point at');
    const mods = (await api('GET', '/api/meta/nav/resident-modules', null, staff)).body || [];
    ok('The parts of the resident app are served from the catalogue the save is validated against, rather than a '
      + 'second copy typed into the screen that could only ever disagree with it',
      Array.isArray(mods) && mods.length >= 10, `${mods.length} entries`);
    ok('…each with a key and the name a resident would recognise',
      mods.every((m) => !!m.key && !!m.label) && mods.some((m) => m.key === 'appointments'),
      JSON.stringify(mods.slice(0, 3)));
    const modKeys = new Set(mods.map((m) => m.key));
    const cfgKeys = Object.keys(cfgBack.modules || {});
    ok('…and every one of them is a module the resident app-config also knows about, so a council cannot be offered '
      + 'a part of the app that nothing switches',
      cfgKeys.length === 0 || [...modKeys].every((k) => cfgKeys.includes(k)),
      JSON.stringify([...modKeys].filter((k) => !cfgKeys.includes(k))));

  } catch (e) {
    fail++; fails.push('UNCAUGHT: ' + e.message);
    console.error('\n  ✗  Suite threw:', e.message, '\n', e.stack);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\nresident-menu test: ${pass} passed, ${fail} failed.`);
  if (fails.length) console.log('Failed:\n - ' + fails.join('\n - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
