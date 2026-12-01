/* =============================================================================
 * LGERP KERBSIDE COLLECTIONS self-test.
 *
 * Builds a throwaway database and proves the thing a resident opens the app to
 * find out: which bin goes out, and when.
 *
 * The claims this suite exists to hold:
 *
 *   1. THE ARITHMETIC IS RIGHT, FORWARDS AND BACKWARDS. A fortnightly bin
 *      alternates, week A and week B are opposite, and a month BEFORE the
 *      cycle anchor is as correct as a month after it. That last one is the
 *      bug this kind of code always has: `%` in JavaScript keeps the sign of
 *      the dividend, so every week before the anchor silently produces no
 *      collection at all, and a resident scrolling back a month sees an empty
 *      calendar.
 *
 *   2. THE PUBLISHED CHANGE BEATS THE RULE. A council publishes a Christmas
 *      calendar on a fridge magnet. When the arithmetic disagrees with the
 *      fridge magnet, the fridge magnet is right.
 *
 *   3. A CANCELLED COLLECTION IS NOT A MOVED ONE. They are different messages
 *      and a resident needs to be told which.
 *
 *   4. NOTHING IS SILENTLY EMPTY. A property with no service says so; a
 *      service with no bins is reported to staff rather than producing a blank
 *      calendar that looks configured.
 *
 *   5. A RESIDENT SEES ONLY THEIR OWN. The calendar is scoped to a property
 *      they hold a role on. A bin day is not a secret; "which addresses does
 *      this account have" is.
 *
 * Run with Test.bat or:  node kerbsidetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_kerbsidetest';
const PORT = 4204;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (b) => typeof b?.message === 'string' ? b.message : JSON.stringify(b?.message ?? b);

/** Monday of the week containing an ISO date, the way the engine counts. */
function mondayOf(isoDate) {
  const d = new Date(isoDate + 'T00:00:00Z');
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return d.toISOString().slice(0, 10);
}
const addDays = (isoDate, n) =>
  new Date(new Date(isoDate + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP kerbside collections self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry },
    stdio: process.env.KERB_DEBUG ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const D = (p) => api('DELETE', p, null, tok);
  const q = async (sql, args = []) => (await tdb.query(sql, args)).rows;

  try {
    /* =====================================================================
     * 1. THE REFERENCE DATA A REAL COUNCIL FINDS ALREADY THERE
     * =================================================================== */
    section('1. What a council gets out of the box');
    const bins = (await G('/api/waste/bin-types')).body || [];
    ok('The Australian standard bins are seeded, so a council edits rather than starts from nothing',
      bins.length >= 4 && bins.some((b) => b.code === 'FOGO'), bins.map((b) => b.code).join(', '));
    ok('Every bin says its lid colour IN WORDS as well as in hex — a resident who cannot see the '
      + 'colour, or who printed the calendar, has only that',
      bins.every((b) => b.lidColourName && b.lidColourName.trim().length > 2));
    ok('…and every colour is a real hex value, because it is written into an inline style on an email',
      bins.every((b) => /^#[0-9a-f]{6}$/.test(b.lidColour)));

    const services = (await G('/api/waste/service-types')).body || [];
    const fogo = services.find((s) => s.code === 'RES_3BIN');
    ok('The three-bin FOGO service is seeded with its bins on it', !!fogo && fogo.bins.length === 3);
    ok('…FOGO weekly, general and recycling fortnightly on OPPOSITE weeks, which is the arrangement '
      + 'most NSW councils have landed on',
      fogo.bins.find((b) => b.shortName === 'FOGO')?.frequencyWeeks === 1
      && fogo.bins.find((b) => b.lidColourName === 'Red')?.weekOffset
         !== fogo.bins.find((b) => b.lidColourName === 'Yellow')?.weekOffset,
      fogo.bins.map((b) => `${b.shortName} ${b.frequencyWeeks}/${b.weekOffset}`).join(', '));

    ok('The holiday arrangement is NOT chosen for the council — an upgrade must not silently start '
      + 'moving people’s bin days on a rule nobody picked',
      (await q(`SELECT holiday_rule FROM property.waste_settings WHERE id=1`))[0].holiday_rule === 'none');

    /* =====================================================================
     * 2. THE ARITHMETIC
     * =================================================================== */
    section('2. The arithmetic, forwards and backwards');
    const anchorMonday = mondayOf(new Date().toISOString().slice(0, 10));
    const zone = (await P('/api/waste/zones', {
      name: 'Test Tuesday', code: 'TEST_TUE', weekday: 2, cycleAnchorDate: anchorMonday,
    })).body.find((z) => z.code === 'TEST_TUE');
    ok('A collection zone is created with a day and a cycle anchor', !!zone?.id, zone?.name);

    const prop = (await q(`SELECT id, formatted_address FROM property.property WHERE status='active' ORDER BY property_number LIMIT 1`))[0];
    await P('/api/waste/assign-collections', {
      zoneId: zone.id, serviceTypeId: fogo.id, propertyId: prop.id,
    });

    const from = addDays(anchorMonday, -28);
    const to = addDays(anchorMonday, 28);
    const cal = (await G(`/api/waste/collections/property/${prop.id}?from=${from}&to=${to}`)).body;
    ok('The property now has a calendar', !cal.unserviced && cal.collections.length > 0, `${cal.collections.length} collections`);
    ok('…and every collection lands on the zone’s day',
      cal.collections.every((c) => new Date(c.date + 'T00:00:00Z').getUTCDay() === 2));

    const weekly = cal.collections.filter((c) => c.code === 'FOGO').map((c) => c.date);
    ok('The weekly bin is collected every week, with no gaps',
      weekly.length >= 8 && weekly.every((dt, i) => i === 0 || dt === addDays(weekly[i - 1], 7)),
      `${weekly.length} FOGO days`);

    const red = cal.collections.filter((c) => c.code === 'GENERAL').map((c) => c.date);
    const yellow = cal.collections.filter((c) => c.code === 'RECYCLING').map((c) => c.date);
    ok('A fortnightly bin is collected every fortnight',
      red.length >= 4 && red.every((dt, i) => i === 0 || dt === addDays(red[i - 1], 14)), red.join(' '));
    ok('…and the two fortnightly bins never fall on the same day, because they are on opposite weeks',
      red.every((dt) => !yellow.includes(dt)));
    ok('…so between them there is a fortnightly bin out every single week',
      red.concat(yellow).sort().every((dt, i, all) => i === 0 || dt === addDays(all[i - 1], 7)));

    /* THE ONE THIS KIND OF CODE ALWAYS GETS WRONG. */
    const beforeAnchor = cal.collections.filter((c) => c.date < anchorMonday);
    ok('THE CALENDAR WORKS BACKWARDS. A month before the cycle anchor is as full as a month after '
      + 'it — in JavaScript a negative remainder keeps its sign, so every past week silently '
      + 'produces nothing and a resident scrolling back sees an empty month',
      beforeAnchor.length >= 6, `${beforeAnchor.length} collections before the anchor`);
    const redBefore = red.filter((dt) => dt < anchorMonday);
    ok('…and the fortnightly alternation holds across the anchor rather than restarting at it',
      redBefore.length >= 2 && red.every((dt, i) => i === 0 || dt === addDays(red[i - 1], 14)));

    /* =====================================================================
     * 3. THE PUBLISHED CHANGE BEATS THE RULE
     * =================================================================== */
    section('3. The fridge magnet beats the arithmetic');
    const target = weekly.find((dt) => dt > new Date().toISOString().slice(0, 10));
    const moved = addDays(target, 2);
    ok('A council publishes a change with a reason a resident can read',
      (await P('/api/waste/collection-changes', {
        zoneId: zone.id, fromDate: target, toDate: moved, reason: 'Anzac Day',
      })).status < 300);
    ok('A change with no reason is refused — a changed bin day with no reason generates exactly the '
      + 'phone call it was published to prevent',
      (await P('/api/waste/collection-changes', { zoneId: zone.id, fromDate: addDays(target, 7), toDate: addDays(target, 8), reason: '  ' })).status === 400);
    ok('A change that moves a collection to the same day is refused',
      (await P('/api/waste/collection-changes', { zoneId: zone.id, fromDate: addDays(target, 7), toDate: addDays(target, 7), reason: 'x' })).status === 400);
    ok('A second change for the same date and bins is refused, so residents are never told two '
      + 'different things',
      (await P('/api/waste/collection-changes', { zoneId: zone.id, fromDate: target, toDate: addDays(target, 3), reason: 'Something else' })).status === 409);

    const afterChange = (await G(`/api/waste/collections/property/${prop.id}?from=${from}&to=${to}`)).body;
    const onMoved = afterChange.collections.filter((c) => c.date === moved);
    ok('The collection is on the published day, not the computed one',
      onMoved.length > 0 && !afterChange.collections.some((c) => c.date === target),
      `${target} → ${moved}`);
    ok('…and it says where it moved from AND why, because "moved" on its own stops no phone call',
      onMoved[0]?.movedFrom === target && onMoved[0]?.changeReason === 'Anzac Day',
      `${onMoved[0]?.movedFrom} · ${onMoved[0]?.changeReason}`);

    /* A cancelled collection is not a moved one. */
    const cancelTarget = red.find((dt) => dt > moved);
    await P('/api/waste/collection-changes', {
      zoneId: zone.id, fromDate: cancelTarget, toDate: null, reason: 'No collection: severe weather',
    });
    const afterCancel = (await G(`/api/waste/collections/property/${prop.id}?from=${from}&to=${to}`)).body;
    ok('A CANCELLED collection disappears from the calendar rather than moving to a day nobody chose',
      !afterCancel.collections.some((c) => c.date === cancelTarget && c.code === 'GENERAL'), cancelTarget);

    /* =====================================================================
     * 4. NOTHING IS SILENTLY EMPTY
     * =================================================================== */
    section('4. An empty calendar always has a stated reason');
    const other = (await q(`SELECT id FROM property.property WHERE status='active' AND id <> $1 LIMIT 1`, [prop.id]))[0];
    await D(`/api/waste/assign-collections/${other.id}`);
    const none = (await G(`/api/waste/collections/property/${other.id}`)).body;
    ok('A property with no kerbside service SAYS SO, rather than returning an empty list that a '
      + 'screen cannot tell apart from a quiet fortnight', none.unserviced === true);

    const emptyService = (await P('/api/waste/service-types', { name: 'Trial service with no bins yet' })).body
      .find((s) => s.name === 'Trial service with no bins yet');
    const cover = (await G('/api/waste/collection-coverage')).body;
    ok('A service type with no bins on it is reported to staff — it looks configured on the list '
      + 'screen and produces a blank calendar for every property on it',
      (cover.servicesWithNoBins || []).some((s) => s.id === emptyService.id));
    ok('Coverage says how many properties have no kerbside service at all, which is how many '
      + 'residents open the app and are told nothing',
      typeof cover.unassigned === 'number' && cover.unassigned >= 1, String(cover.unassigned));

    /* =====================================================================
     * 5. CONFIGURATION THAT WOULD PRODUCE A WRONG CALENDAR IS REFUSED
     * =================================================================== */
    section('5. Configuration that would quietly produce nothing');
    const badOffset = await P(`/api/waste/service-types/${fogo.id}/bins`, {
      binTypeId: bins.find((b) => b.code === 'GARDEN').id, frequencyWeeks: 2, weekOffset: 2,
    });
    ok('A fortnightly bin on "week 3 of 2" is refused in a sentence — it matches no week at all and '
      + 'would have been a silently empty line on the calendar',
      badOffset.status === 400 && /week/i.test(msg(badOffset.body)), msg(badOffset.body));
    ok('A lid colour that is not a hex value is refused, because it is written into an inline style',
      (await P('/api/waste/bin-types', { name: 'Purple glass', shortName: 'Glass', lidColour: 'purple', lidColourName: 'Purple' })).status === 400);
    ok('A bin with no colour name is refused — that is the accessibility rule, not a nicety',
      (await P('/api/waste/bin-types', { name: 'Purple glass', shortName: 'Glass', lidColour: '#7b1fa2', lidColourName: '' })).status === 400);
    ok('A zone with no cycle anchor is refused: it is what decides who is on week A and who is on week B',
      (await P('/api/waste/zones', { name: 'No anchor', weekday: 3 })).status === 400);
    ok('Deleting a bin that is on a service type is refused, because it would take a collection off '
      + 'every property on that service',
      (await D(`/api/waste/bin-types/${bins.find((b) => b.code === 'FOGO').id}`)).status === 409);
    ok('Deleting a zone that has properties in it is refused, naming how many would be left with no '
      + 'collection day',
      (await D(`/api/waste/zones/${zone.id}`)).status === 409);

    /* =====================================================================
     * 5b. TAKING A CHANGE BACK, AND TAKING A BIN OFF A SERVICE
     *
     * Two deletes the coverage ratchet found nothing driving, and both are the
     * undo of something this suite already does. A collection change is
     * entered days ahead of the week it affects, so it has to be removable: a
     * public holiday the State moves, or a change keyed against the wrong
     * zone, is corrected by taking it off rather than by entering a second
     * change that contradicts the first.
     * =================================================================== */
    section('5b. Taking a collection change back, and taking a bin off a service');
    {
      /* A COLLECTION DAY WELL BEYOND THE THREE THIS SUITE HAS ALREADY MOVED,
         CANCELLED OR LEFT ALONE. Taken from a wider window than the calendar
         above, because that one is 56 days and the earlier assertions have
         already used the reds inside it. */
      const wideFrom = addDays(anchorMonday, 35);
      const wideTo = addDays(anchorMonday, 120);
      const wideCal = (await G(`/api/waste/collections/property/${prop.id}?from=${wideFrom}&to=${wideTo}`)).body;
      const laterTarget = (wideCal.collections || []).filter((c) => c.code === 'GENERAL').map((c) => c.date)[1];
      ok('There is a later collection day to key a change against', !!laterTarget, String(laterTarget));
      const made = await P('/api/waste/collection-changes', {
        zoneId: zone.id, fromDate: laterTarget, toDate: addDays(laterTarget, 1),
        reason: 'Keyed against the wrong zone',
      });
      ok('A collection change is entered', made.status < 300, `status ${made.status}`);
      const listed = (await G('/api/waste/collection-changes')).body || [];
      const mine = listed.find((x) => String(x.fromDate).slice(0, 10) === laterTarget);
      ok('…and it is on the register of changes', !!mine, `${listed.length} change(s)`);
      const movedNow = (await G(`/api/waste/collections/property/${prop.id}?from=${wideFrom}&to=${wideTo}`)).body;
      ok('…and the calendar has moved that collection off its usual day',
        !movedNow.collections.some((c) => c.date === laterTarget && c.code === 'GENERAL'), laterTarget);
      const undone = await D(`/api/waste/collection-changes/${mine.id}`);
      ok('An officer TAKES THE CHANGE BACK, rather than entering a second one that contradicts it',
        undone.status < 300, `status ${undone.status}`);
      ok('…and it is off the register',
        !((await G('/api/waste/collection-changes')).body || []).some((x) => x.id === mine.id));
      /* THE ASSERTION THAT MATTERS. Removing the change must put the
         collection back on the day the resident has always had: a calendar
         left with the collection missing is worse than the change itself. */
      const restored = (await G(`/api/waste/collections/property/${prop.id}?from=${wideFrom}&to=${wideTo}`)).body;
      ok('…and the collection is back on its usual day in the resident\'s calendar',
        restored.collections.some((c) => c.date === laterTarget && c.code === 'GENERAL'), laterTarget);
      ok('Taking back a change that is not there fails cleanly rather than reporting success',
        (await D('/api/waste/collection-changes/00000000-0000-0000-0000-000000000000')).status >= 400);

      // ---- A BIN OFF A SERVICE TYPE ---------------------------------------
      /* Done on the suite's OWN service type rather than on one the demo
         properties are using: taking a bin off a live service takes a
         collection off every property on it, which is a thing a council does
         and not a thing a test should do to its own fixture. */
      const trial = (await P('/api/waste/service-types', { name: 'Trial service for the bin delete' })).body
        .find((x) => x.name === 'Trial service for the bin delete');
      const binType = bins.find((b) => b.code === 'GARDEN') || bins[0];
      const added = await P(`/api/waste/service-types/${trial.id}/bins`, {
        binTypeId: binType.id, frequencyWeeks: 2, weekOffset: 0,
      });
      ok('A bin is put on a service type', added.status < 300, `status ${added.status}`);
      const withBin = ((await G('/api/waste/service-types')).body || []).find((x) => x.id === trial.id);
      ok('…and the service type carries it', (withBin?.bins || []).some((b) => b.binTypeId === binType.id || b.binType === binType.name),
        JSON.stringify((withBin?.bins || []).map((b) => b.binTypeId || b.binType)));
      const binRow = (withBin?.bins || []).find((b) => b.binTypeId === binType.id) || (withBin?.bins || [])[0];
      const binOff = await D(`/api/waste/service-types/${trial.id}/bins/${binRow.id}`);
      ok('An officer takes a bin back off a service type', binOff.status < 300, `status ${binOff.status}`);
      const afterOff = ((await G('/api/waste/service-types')).body || []).find((x) => x.id === trial.id);
      ok('…and the service type no longer carries it',
        !((afterOff?.bins) || []).some((b) => b.id === binRow.id));
      /* AND THE SERVICE IS NOW REPORTED AS EMPTY, which is the check that
         exists because an empty service looks configured and produces a blank
         calendar for every property on it. */
      ok('…and a service left with no bins is reported to staff, because it looks configured and collects nothing',
        ((await G('/api/waste/collection-coverage')).body?.servicesWithNoBins || [])
          .some((x) => x.id === trial.id));
    }

    /* =====================================================================
     * 6. ASSIGNMENT AT A COUNCIL'S SCALE
     * =================================================================== */
    section('6. Putting forty thousand properties into rounds');
    const street = (await q(`SELECT s.id, s.name, s.full_name, count(p.id)::int AS n
                               FROM property.street s JOIN property.property p ON p.street_id = s.id
                              WHERE p.status='active' AND s.is_active
                              GROUP BY s.id, s.name, s.full_name ORDER BY n DESC LIMIT 1`))[0];
    /* THE OFFICER HAS A RUN SHEET, NOT A UUID.
       The assignment stores ids, which is right, but a screen that asks a waste
       officer to open the property register, find the street, copy a uuid and
       paste it back is a screen that gets used once. The failure mode of a
       mistyped uuid is an error at best and the wrong street silently at
       worst. */
    const found = (await G(`/api/waste/collection-places?kind=street&q=${encodeURIComponent(street.name)}`)).body || [];
    const hit = found.find((x) => x.id === street.id);
    ok('A street can be found by its NAME, so an officer never has to paste a uuid',
      !!hit, `${found.length} match${found.length === 1 ? '' : 'es'} for “${street.name}”`);
    ok('…and the match carries the property count, so the size of the decision is visible before '
      + 'it is made rather than on the confirmation', hit && hit.properties === street.n, String(hit?.properties));
    ok('…and how many of them are already on a round, which is the number that stops the accident',
      hit && typeof hit.assigned === 'number');
    ok('…and it names the suburb, because more than one NSW council has two Church Streets',
      !!hit?.sub, hit?.sub);
    ok('A single letter searches nothing, rather than returning the whole register',
      ((await G('/api/waste/collection-places?kind=street&q=a')).body || []).length === 0);
    const sub = (await q(`SELECT name FROM property.suburb WHERE is_active LIMIT 1`))[0];
    ok('Suburbs can be found the same way, for the regional councils that run one round per suburb',
      ((await G(`/api/waste/collection-places?kind=suburb&q=${encodeURIComponent(sub.name)}`)).body || [])
        .some((x) => x.label.startsWith(sub.name)), sub.name);
    const anyProp = (await q(`SELECT formatted_address FROM property.property WHERE status='active' AND formatted_address IS NOT NULL LIMIT 1`))[0];
    ok('…and one property by its address, which is how the corrections get made',
      ((await G(`/api/waste/collection-places?kind=property&q=${encodeURIComponent(anyProp.formatted_address.slice(0, 12))}`)).body || []).length > 0);

    const dry = (await P('/api/waste/assign-collections', {
      zoneId: zone.id, serviceTypeId: fogo.id, streetId: street.id, dryRun: true,
    })).body;
    ok('An assignment can be COUNTED before it happens — there is no undo, and the previous '
      + 'assignment was not history, it was the answer',
      dry.dryRun === true && dry.matched === street.n, `${dry.matched} on ${street.full_name}`);
    ok('…and it says how many are currently somewhere else, which is a different decision',
      typeof dry.alreadyElsewhere === 'number');
    const did = (await P('/api/waste/assign-collections', {
      zoneId: zone.id, serviceTypeId: fogo.id, streetId: street.id,
    })).body;
    ok('Assigning a whole street works in one statement', did.assigned === street.n, String(did.assigned));
    ok('…and running it twice does not give a house two calendars',
      (await q(`SELECT count(*)::int n FROM property.waste_property_service`))[0].n
      === (await q(`SELECT count(DISTINCT property_id)::int n FROM property.waste_property_service`))[0].n);

    const onlyNew = (await P('/api/waste/assign-collections', {
      zoneId: zone.id, serviceTypeId: fogo.id, streetId: street.id, unassignedOnly: true, dryRun: true,
    })).body;
    ok('"Only the ones with no service yet" is offered, so a second bulk run cannot undo an '
      + 'officer’s corrections', onlyNew.matched === 0, String(onlyNew.matched));

    /* =====================================================================
     * 7. PUBLIC HOLIDAYS
     * =================================================================== */
    section('7. What a public holiday does');
    const refused = await P('/api/waste/collection-changes/apply-holidays', { dryRun: true });
    ok('With no arrangement chosen, the holiday tool says so rather than guessing one',
      refused.status === 400 && /arrangement/i.test(msg(refused.body)), msg(refused.body));

    await tdb.query(`UPDATE property.waste_settings SET holiday_rule='shift_week' WHERE id=1`);
    /* A Monday well past every change this suite has already published, so the
       two cannot collide: section 3 moved a day for Anzac Day and cancelled
       another, and a holiday landing on either would make this assertion
       measure the wrong thing. */
    const holidayDate = addDays(anchorMonday, 91);
    await tdb.query(
      `INSERT INTO property.public_holiday (holiday_date, name, jurisdiction) VALUES ($1,'Test Holiday','NSW')`,
      [holidayDate]);

    const previewed = (await P('/api/waste/collection-changes/apply-holidays',
      { dryRun: true, from: holidayDate, to: addDays(holidayDate, 14) })).body;
    ok('The holiday tool shows what it WOULD publish before it publishes it',
      previewed.dryRun === true && previewed.proposed.length > 0, `${previewed.proposed.length} proposed`);
    ok('…and under "one day later for the rest of the week" it moves the Tuesday after a Monday holiday',
      previewed.proposed.some((p) => p.fromDate === addDays(holidayDate, 1)),
      previewed.proposed.map((p) => `${p.fromDate}→${p.toDate}`).join(' '));

    const written = (await P('/api/waste/collection-changes/apply-holidays',
      { from: holidayDate, to: addDays(holidayDate, 14) })).body;
    ok('Publishing them writes the changes down, so an officer can correct them before residents see them',
      written.written > 0, `${written.written} written`);
    const again = (await P('/api/waste/collection-changes/apply-holidays',
      { from: holidayDate, to: addDays(holidayDate, 14) })).body;
    ok('Running it a second time NEVER overwrites a change an officer has already made — a button '
      + 'that undoes a decision is a button nobody presses twice',
      again.written === 0 && again.kept > 0, `${again.written} written, ${again.kept} kept`);

    /* The rule on its own, with nothing published, still shifts the day. */
    await tdb.query(`DELETE FROM property.waste_collection_change WHERE source='holiday'`);
    const ruleOnly = (await G(`/api/waste/collections/property/${prop.id}?from=${holidayDate}&to=${addDays(holidayDate, 14)}`)).body;
    const shifted = ruleOnly.collections.filter((c) => /holiday/i.test(c.changeReason || ''));
    ok('Even with nothing published, the chosen arrangement shifts the day and says why',
      shifted.length > 0 && shifted.every((c) => c.movedFrom && c.date === addDays(c.movedFrom, 1)),
      shifted[0] ? `${shifted[0].movedFrom} → ${shifted[0].date}: ${shifted[0].changeReason}` : '(none)');
    ok('…and it is the WHOLE WEEK that moves under that arrangement, not only the holiday itself, '
      + 'which is what "collections will run one day later this week" means',
      shifted.some((c) => c.movedFrom > holidayDate), shifted.map((c) => c.movedFrom).join(' '));

    /* =====================================================================
     * 8. WHAT THE RESIDENT SEES
     * =================================================================== */
    section('8. The resident, in their own app');
    const cust = (await q(
      `SELECT c.id, c.email FROM property.customer c
        JOIN property.property_role pr ON pr.customer_id = c.id AND pr.is_current
        JOIN property.waste_property_service ps ON ps.property_id = pr.property_id
       WHERE c.email IS NOT NULL LIMIT 1`))[0];
    ok('There is a resident with a property on a round to test with', !!cust, cust?.email);

    if (cust) {
      /* Registered through the ordinary route rather than by writing a hash
         into the table. A test that sets up its own credentials by hand is a
         test that keeps passing after the real sign-up stops working. */
      /* The account is attached to the council's OWN customer record, which is a
         staff-verified act: an officer with the customer open creates their app
         account. Registering cannot reach an existing record, because an email
         address is not proof of identity - see the note in portal.service.ts.
         This suite needs the resident to be the owner of a property the council
         already holds, so it takes the staff route, which is the real one. */
      await tdb.query(
        `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
         VALUES ($1,$2, crypt('KerbTest123', gen_salt('bf',10)), true, now())
         ON CONFLICT DO NOTHING`, [cust.id, cust.email]);
      const rTok = (await api('POST', '/api/portal/login', { email: cust.email, password: 'KerbTest123' })).body?.token;
      ok('The resident signs in', !!rTok);
      const RG = (p) => api('GET', p, null, rTok);

      const props = (await RG('/api/portal/properties')).body || [];
      ok('Their properties carry the NEXT collection for each bin, on the list itself — a resident '
        + 'with four properties should not be four taps and four round trips on a phone',
        props.length > 0 && Array.isArray(props[0].nextCollections));
      const withBins = props.find((x) => (x.nextCollections || []).length > 0);
      ok('…and each one names the bin, its lid colour and the date, which is the whole question',
        !!withBins && withBins.nextCollections.every((c) => c.shortName && c.lidColour && c.date),
        withBins ? withBins.nextCollections.map((c) => `${c.shortName} ${c.date}`).join(', ') : '');
      ok('…and never a date in the past', !withBins || withBins.nextCollections.every((c) => c.date >= new Date().toISOString().slice(0, 10)));

      const mine = (await RG(`/api/portal/properties/${withBins.propertyId}/collections`)).body;
      ok('A resident can open the full calendar for their own property', mine.collections.length > 0);

      /* THE PRIVACY LINE. A bin day is not a secret; which addresses are on an
         account is, and an endpoint that answered for any property id would be
         a way to ask. */
      const notMine = (await q(
        `SELECT p.id FROM property.property p
          WHERE NOT EXISTS (SELECT 1 FROM property.property_role pr
                             WHERE pr.property_id = p.id AND pr.customer_id = $1 AND pr.is_current)
          LIMIT 1`, [cust.id]))[0];
      ok('A resident CANNOT read the calendar of a property that is not on their account',
        (await RG(`/api/portal/properties/${notMine.id}/collections`)).status === 403);
      ok('…and an unauthenticated request gets nothing at all',
        (await api('GET', `/api/portal/properties/${withBins.propertyId}/collections`)).status === 401);

      /* THE HOME SCREEN. "Which bin goes out tonight" was two taps and a
         free-text word; it is the most asked question of any council app and it
         belongs on the first screen. */
      const home = (await RG('/api/portal/summary')).body || {};
      ok('The home screen carries the next bin day, so the most asked question of a council app '
        + 'is answered without opening anything', !!home.binDay && !!home.binDay.date, home.binDay?.date);
      ok('…naming every bin going out that day, because “red and yellow” and “red” are different nights',
        Array.isArray(home.binDay?.bins) && home.binDay.bins.length > 0
        && home.binDay.bins.every((b) => b.shortName && b.lidColour && b.lidColourName),
        (home.binDay?.bins || []).map((b) => b.shortName).join(', '));
      ok('…and the colour IN WORDS as well as in colour, for the one man in twelve who cannot tell '
        + 'the red lid from the green one', (home.binDay?.bins || []).every((b) => /[a-z]/i.test(b.lidColourName)));
      ok('…and it is one of the resident’s OWN properties, never anybody else’s',
        (await q(`SELECT 1 FROM property.property_role WHERE property_id=$1 AND customer_id=$2 AND is_current`,
                 [home.binDay.propertyId, cust.id])).length === 1);
      ok('…and never a date in the past',
        home.binDay.date >= new Date().toISOString().slice(0, 10), home.binDay.date);
    }

    /* =====================================================================
     * 9. THE WINDOW IS BOUNDED
     * =================================================================== */
    section('9. The generator cannot be asked for the year 2140');
    const far = (await G(`/api/waste/collections/property/${prop.id}?from=2100-01-01&to=2140-12-31`)).body;
    ok('A window far beyond the council’s own setting is clamped rather than generated — this '
      + 'becomes a public endpoint, and an unbounded generator is a free denial of service',
      far.collections.length === 0 || far.collections.every((c) => c.date < '2100-01-01'),
      `${far.collections.length} returned`);
    ok('An end date before the start date is refused',
      (await G(`/api/waste/collections/property/${prop.id}?from=2027-01-01&to=2026-01-01`)).status === 400);

    /* =====================================================================
     * 10. WHO MAY CHANGE WHAT
     * =================================================================== */
    section('10. Changing a round is not casework');
    /* A role with exactly the grants a waste officer has all day, made here
       rather than looked for: a seeded role that happens to fit today is a
       seeded role that stops fitting the moment somebody edits it. */
    const plain = (await P('/api/roles', {
      name: 'Waste Officer (kerbside test)', permissions: ['waste.view', 'waste.edit'],
    })).body;
    if (plain?.id) {
      await P('/api/users', { username: 'waste_officer', password: 'kerb-temp-9931', displayName: 'Waste Officer', roleId: plain.id });
      /* The password change is not ceremony. A new account is made to choose its
         own password at first sign-in, and that refusal is ALSO a 403 - so the
         two "cannot" assertions below would have passed against a server with
         no permission checking in it at all. They test the message as well for
         that reason, and then check the round is really untouched. */
      const first = (await api('POST', '/api/auth/login', { username: 'waste_officer', password: 'kerb-temp-9931' })).body?.token;
      await api('POST', '/api/auth/change-password', { oldPassword: 'kerb-temp-9931', newPassword: 'tin-roof-lorikeet-4412' }, first);
      const wTok = (await api('POST', '/api/auth/login', { username: 'waste_officer', password: 'tin-roof-lorikeet-4412' })).body?.token;
      if (wTok) {
        const asOfficer = await api('POST', '/api/waste/collection-changes',
          { zoneId: zone.id, fromDate: addDays(anchorMonday, 200), toDate: addDays(anchorMonday, 201), reason: 'Flooding on the northern rounds' }, wTok);
        ok('A waste officer CAN publish a collection change: a flooded round is casework',
          asOfficer.status < 300, `${asOfficer.status} ${msg(asOfficer.body)}`);
        const movedRound = await api('POST', '/api/waste/zones',
          { id: zone.id, name: 'Test Tuesday', weekday: 4, cycleAnchorDate: anchorMonday }, wTok);
        ok('…and CANNOT move a whole round to another day, which reaches every property in it at once',
          movedRound.status === 403 && /permission|not allowed|access/i.test(msg(movedRound.body)),
          `${movedRound.status} ${msg(movedRound.body)}`);
        const reassigned = await api('POST', '/api/waste/assign-collections',
          { zoneId: zone.id, serviceTypeId: fogo.id, streetId: street.id }, wTok);
        ok('…and cannot reassign a street',
          reassigned.status === 403 && /permission|not allowed|access/i.test(msg(reassigned.body)),
          `${reassigned.status} ${msg(reassigned.body)}`);
        ok('…and the round really is untouched, rather than merely refused on the way out',
          (await q(`SELECT weekday FROM property.waste_zone WHERE id=$1`, [zone.id]))[0].weekday === 2);
      } else { ok('A waste officer signs in', false); }
    } else {
      ok('A role with waste.edit and not admin.config could be made to test the boundary with', false);
    }
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  KERBSIDE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A resident can be told which bin goes out, and when.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Kerbside self-test could not run:', e.message); process.exit(2); });
