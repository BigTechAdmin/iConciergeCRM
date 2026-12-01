/* =============================================================================
 * venueeventtest.js: venue events with configurable status pipelines and the
 * major-event contract gate, proposals with tentative holds accepted from a
 * secure link and the hire contract, catering with per-head numbers and the
 * final numbers cut-off, event orders and run sheets with versions and
 * reissue, and reminder rules (migration 0398; M18 BR-08 to BR-12).
 *
 * Routes this suite names:
 *   GET    /api/venue/events/statuses
 *   PUT    /api/venue/events/statuses
 *   GET    /api/venue/events/pipeline
 *   POST   /api/venue/events
 *   GET    /api/venue/events/:id
 *   POST   /api/venue/events/:id/status
 *   POST   /api/venue/events/:id/bookings/:bookingId
 *   POST   /api/venue/events/:id/proposals
 *   GET    /api/venue/events/catering-items
 *   POST   /api/venue/events/catering-items
 *   PUT    /api/venue/events/:id/catering
 *   POST   /api/venue/events/:id/catering/invoice
 *   POST   /api/venue/events/:id/run-items
 *   DELETE /api/venue/events/run-items/:id
 *   GET    /api/venue/events/:id/run-sheet
 *   POST   /api/venue/events/:id/orders
 *   GET    /api/venue/events/orders
 *   GET    /api/venue/events/orders/:id
 *   GET    /api/venue/events/reminder-rules
 *   POST   /api/venue/events/reminder-rules
 *   POST   /api/venue/events/reminders/run
 *   GET    /api/public/venue-proposals/:token
 *   POST   /api/public/venue-proposals/:token/accept
 *   POST   /api/public/venue-proposals/:token/contract
 *   GET    /api/public/venue-proposals/:token/page
 *   POST   /api/public/venue-proposals/:token/accept-form
 *   POST   /api/public/venue-proposals/:token/contract-form
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_venueeventtest';
const PORT = 4304;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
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
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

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
  console.log('LGERP venue events self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const P = (p, b, t = gloria) => api('POST', p, b, t), G = (p, t = gloria) => api('GET', p, null, t), U = (p, b, t = gloria) => api('PUT', p, b, t);
    const day = (offset, dow) => { const d = new Date(); d.setDate(d.getDate() + offset); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const at = (date, hm) => new Date(`${date}T${hm}:00`).toISOString();
    const d1 = day(70, 5), d2 = day(84, 5);
    const hall = (await P('/api/venue/venues', { name: 'Events Hall', hourlyRate: 100, bondAmount: 0 })).body;
    const foyer = (await P('/api/venue/venues', { name: 'Events Foyer', hourlyRate: 40, bondAmount: 0 })).body;
    const reg = await api('POST', '/api/portal/register', { email: 'eventhirer@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Evie', lastName: 'Organiser' });
    const custId = reg.body?.account?.customerId;
    ok('Two spaces and a hirer', !!hall?.id && !!foyer?.id && !!custId);

    section('1. Status pipelines a council can change (BR-08)');
    r = await G('/api/venue/events/statuses');
    ok('The default pipeline runs enquiry to completed, with cancelled', r.body.map((s) => s.code).join(',') === 'enquiry,proposal_sent,contract_signed,confirmed,in_delivery,completed,cancelled');
    await P('/api/venue/event-types', { name: 'Exhibition' });
    const exhib = ((await G('/api/venue/event-types')).body || []).find((t) => t.name === 'Exhibition').id;
    r = await U('/api/venue/events/statuses', { eventTypeId: exhib, statuses: [{ code: 'enquiry', name: 'Enquiry' }, { code: 'curated', name: 'Curator review' }, { code: 'confirmed', name: 'Confirmed', needsContract: true }, { code: 'closed', name: 'Closed', isFinal: true }] });
    ok('An exhibition gets its own pipeline, with a curator review stage', r.status < 300);
    ok('Two statuses cannot share a code', (await U('/api/venue/events/statuses', { eventTypeId: exhib, statuses: [{ code: 'a', name: 'A' }, { code: 'a', name: 'B' }] })).status === 400);
    const ex1 = (await P('/api/venue/events', { name: 'Regional art prize', eventTypeId: exhib, customerId: custId })).body;
    r = await G(`/api/venue/events/${ex1.id}`);
    ok('A new exhibition starts at the first status of its own pipeline', r.body.status === 'enquiry' && r.body.statuses.some((s) => s.code === 'curated'));
    r = await P(`/api/venue/events/${ex1.id}/status`, { status: 'curated', note: 'Sent to the curator' });
    ok('…and moves to curator review', r.body?.status === 'curated');
    ok('A status that is not in its pipeline is refused', (await P(`/api/venue/events/${ex1.id}/status`, { status: 'proposal_sent' })).status === 400);
    r = await U('/api/venue/events/statuses', { eventTypeId: exhib, statuses: [{ code: 'enquiry', name: 'New enquiry' }, { code: 'confirmed', name: 'Confirmed' }] });
    ok('A status an event is at cannot be removed', r.status === 409 && /curated/.test(msgOf(r)));
    r = await U('/api/venue/events/statuses', { eventTypeId: exhib, statuses: [{ code: 'enquiry', name: 'New enquiry' }, { code: 'curated', name: 'Curator review' }, { code: 'confirmed', name: 'Confirmed', needsContract: true }, { code: 'closed', name: 'Closed', isFinal: true }] });
    ok('A status is renamed without a release', r.status < 300 && (await G(`/api/venue/events/statuses?eventTypeId=${exhib}`)).body[0].name === 'New enquiry');

    section('2. Major events need their contract (BR-08)');
    const gala = (await P('/api/venue/events', { name: 'Mayoral gala dinner', isMajor: true, customerId: custId, contactName: 'Evie Organiser', contactPhone: '0400 000 111', attendees: 120, dietaryNotes: '6 vegetarian, 2 coeliac', setupNotes: 'Banquet rounds of 10', staffingNotes: '2 duty officers', instructions: 'Stage on the north wall', internalTeams: 'Events, Facilities', startsAt: at(d1, '18:00'), endsAt: at(d1, '23:00') })).body;
    ok('A major event is recorded with its number', !!gala?.eventNumber);
    r = await P(`/api/venue/events/${gala.id}/status`, { status: 'confirmed' });
    ok('A major event cannot be confirmed before its contract is signed', r.status === 409 && /contract is signed/.test(msgOf(r)), msgOf(r));
    const small = (await P('/api/venue/events', { name: 'Book club', customerId: custId })).body;
    ok('A standard event can be confirmed directly', (await P(`/api/venue/events/${small.id}/status`, { status: 'confirmed' })).body?.status === 'confirmed');
    r = await G('/api/venue/events/pipeline');
    ok('Staff see every event by stage', r.body.stages.find((s) => s.code === 'enquiry').events.some((e) => e.id === gala.id) && r.body.stages.find((s) => s.code === 'confirmed').events.some((e) => e.id === small.id));

    section('3. Catering (BR-10)');
    const canape = (await P('/api/venue/events/catering-items', { venueId: hall.id, caterer: 'Hall kitchen', name: 'Three course dinner', pricing: 'per_head', price: 85, minQuantity: 40 })).body.id;
    const cake = (await P('/api/venue/events/catering-items', { venueId: hall.id, name: 'Celebration cake', pricing: 'per_item', price: 120 })).body.id;
    ok('Catering items are set up per venue', (await G(`/api/venue/events/catering-items?venueId=${hall.id}`)).body.length === 2);
    ok('A venue with no catering offers none', (await G(`/api/venue/events/catering-items?venueId=${foyer.id}`)).body.length === 0);
    r = await U(`/api/venue/events/${gala.id}/catering`, { items: [{ itemId: canape, serveAt: at(d1, '19:00'), notes: 'Alternate drop' }, { itemId: cake, quantity: 2 }] });
    ok('The gala has dinner for its 120 guests and two cakes', near(r.body.total, 120 * 85 + 240), JSON.stringify(r.body));
    await P('/api/venue/events', { id: gala.id, name: 'Mayoral gala dinner', attendees: 150 });
    r = await G(`/api/venue/events/${gala.id}`);
    ok('Changing the numbers recalculates the per-head catering', near(r.body.catering.items.find((i) => i.name === 'Three course dinner').amount, 150 * 85));
    const tiny = (await P('/api/venue/events', { name: 'Committee lunch', attendees: 12, customerId: custId })).body;
    r = await U(`/api/venue/events/${tiny.id}/catering`, { items: [{ itemId: canape }] });
    ok('Below an item\'s minimum is refused, saying the minimum', r.status === 400 && /at least 40/.test(msgOf(r)));
    await P('/api/venue/events', { id: tiny.id, name: 'Committee lunch', finalNumbersCutoff: day(-10, 1) });
    r = await U(`/api/venue/events/${tiny.id}/catering`, { items: [{ itemId: cake, quantity: 1 }] });
    ok('After the cut-off, catering cannot change without the override', r.status === 409);
    r = await P('/api/venue/events', { id: tiny.id, name: 'Committee lunch', attendees: 14 });
    ok('…nor the final numbers', r.status === 409);
    r = await U(`/api/venue/events/${tiny.id}/catering`, { items: [{ itemId: cake, quantity: 1 }], overrideCutoff: true, overrideReason: 'Chair asked on the day' });
    ok('Staff can override, and the reason is recorded', r.status < 300 && (await G(`/api/venue/events/${tiny.id}`)).body.log.some((l) => /Chair asked on the day/.test(l.note || '')));

    section('4. Proposals and the contract (BR-09)');
    const mic = (await P('/api/venue/hire/resources', { venueId: hall.id, name: 'Lectern microphone', quantity: 2, unitPrice: 20 })).body.id;
    r = await P(`/api/venue/events/${gala.id}/proposals`, { validDays: 10, message: 'Thank you for choosing the Events Hall.', spaces: [{ venueId: hall.id, startAt: at(d1, '17:00'), endAt: at(d1, '23:00'), resources: [{ resourceId: mic, quantity: 1 }] }, { venueId: foyer.id, startAt: at(d1, '17:00'), endAt: at(d1, '19:00') }] });
    const prop = r.body;
    ok('A proposal is issued with a secure link and its total', r.status < 300 && /\/api\/public\/venue-proposals\/[0-9a-f]{48}\/page$/.test(prop.link) && Number(prop.total) > 0, JSON.stringify(r.body).slice(0, 300));
    ok('Only the link\'s hash is kept', Number(await val(`SELECT count(*) FROM property.venue_proposal WHERE token_hash=$1`, [require('crypto').createHash('sha256').update(prop.token).digest('hex')])) === 1 && Number(await val(`SELECT count(*) FROM property.venue_proposal WHERE token_hash=$1`, [prop.token])) === 0);
    const holds = (await tdb.query(`SELECT status, hold_expires_at FROM property.venue_booking WHERE event_id=$1`, [gala.id])).rows;
    ok('The spaces are held tentatively until the proposal expires', holds.length === 2 && holds.every((h) => h.status === 'tentative' && new Date(h.hold_expires_at) > new Date(Date.now() + 9 * 86400000)));
    ok('The event moves to proposal sent', (await G(`/api/venue/events/${gala.id}`)).body.status === 'proposal_sent');
    r = await api('GET', `/api/public/venue-proposals/${prop.token}`, null, null);
    ok('The hirer opens it from the link without signing in, and sees the spaces, catering and total', r.status === 200 && r.body.spaces.length === 2 && r.body.catering.length === 2 && near(r.body.total, prop.total) && r.body.spaces[0].lines.some((l) => /Lectern microphone/.test(l.label)), JSON.stringify(r.body).slice(0, 300));
    ok('…and nothing about the hirer or anyone else', !JSON.stringify(r.body).includes('0400 000 111') && !JSON.stringify(r.body).includes('Evie'));
    ok('A wrong link opens nothing', (await api('GET', '/api/public/venue-proposals/abc123', null, null)).status === 404);
    ok('Accepting needs a name', (await api('POST', `/api/public/venue-proposals/${prop.token}/accept`, {}, null)).status === 400);
    ok('The contract cannot be signed before the proposal is accepted', (await api('POST', `/api/public/venue-proposals/${prop.token}/contract`, { name: 'Evie Organiser', agree: true }, null)).status === 409);
    r = await api('POST', `/api/public/venue-proposals/${prop.token}/accept`, { name: 'Evie Organiser' }, null);
    ok('Accepting turns the holds into bookings without re-keying', r.status < 300 && r.body.bookings === 2 && (await tdb.query(`SELECT status FROM property.venue_booking WHERE event_id=$1`, [gala.id])).rows.every((x) => x.status === 'requested'), JSON.stringify(r.body).slice(0, 200));
    ok('…and produces the hire contract', /HIRE CONTRACT: Mayoral gala dinner/.test(r.body.contract));
    ok('A proposal cannot be accepted twice', (await api('POST', `/api/public/venue-proposals/${prop.token}/accept`, { name: 'Evie' }, null)).status === 409);
    ok('Signing needs the name and the agreement', (await api('POST', `/api/public/venue-proposals/${prop.token}/contract`, { name: 'Evie Organiser' }, null)).status === 400);
    r = await api('POST', `/api/public/venue-proposals/${prop.token}/contract`, { name: 'Evie Organiser', agree: true }, null);
    ok('The hirer signs the contract', r.body?.signed === true);
    r = await G(`/api/venue/events/${gala.id}`);
    ok('The accepted proposal and the signed contract are on the event', r.body.status === 'contract_signed' && !!r.body.contractAcceptedAt && r.body.contractAcceptedName === 'Evie Organiser' && /HIRE CONTRACT/.test(r.body.contractText) && r.body.proposals[0].status === 'accepted');
    ok('Now the major event can be confirmed', (await P(`/api/venue/events/${gala.id}/status`, { status: 'confirmed' })).body?.status === 'confirmed');
    ok('Every status change is recorded with who and when', r.body.log.length >= 3 && r.body.log.every((l) => l.changedAt));
    // The page a hirer opens from the email: plain forms, no sign-in.
    const fe = (await P('/api/venue/events', { name: 'Form event', customerId: custId })).body;
    const fp = (await P(`/api/venue/events/${fe.id}/proposals`, { spaces: [{ venueId: foyer.id, startAt: at(d2, '15:00'), endAt: at(d2, '16:00') }] })).body;
    const form = async (path, data) => { const res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Council-Code': 'DEMO' }, body: new URLSearchParams(data).toString() }); return { status: res.status, text: await res.text() }; };
    r = await api('GET', `/api/public/venue-proposals/${fp.token}/page`, null, null);
    ok('The proposal page opens from the link with an accept form', r.status === 200 && /Form event/.test(r.text) && /accept-form/.test(r.text) && !/<script/i.test(r.text));
    r = await form(`/api/public/venue-proposals/${fp.token}/accept-form`, { name: 'Evie Organiser' });
    ok('Accepting on the page shows the contract to sign', r.status < 300 && /Your hire contract/.test(r.text) && /contract-form/.test(r.text), r.text.slice(0, 200));
    r = await form(`/api/public/venue-proposals/${fp.token}/contract-form`, { name: 'Evie Organiser' });
    ok('Signing without ticking the agreement says so', /confirm you agree/.test(r.text));
    r = await form(`/api/public/venue-proposals/${fp.token}/contract-form`, { name: 'Evie Organiser', agree: 'on' });
    ok('…and with it, the contract is signed', /contract signed/.test(r.text) && !!(await val(`SELECT contract_accepted_at FROM property.venue_event WHERE id=$1`, [fe.id])));
    const late = (await P('/api/venue/events', { name: 'Late enquiry', customerId: custId })).body;
    const lp = (await P(`/api/venue/events/${late.id}/proposals`, { validDays: 3, spaces: [{ venueId: foyer.id, startAt: at(d2, '10:00'), endAt: at(d2, '12:00') }] })).body;
    await tdb.query(`UPDATE property.venue_proposal SET expires_at=now() - interval '1 minute' WHERE proposal_number=$1`, [lp.proposalNumber]);
    await tdb.query(`UPDATE property.venue_booking SET hold_expires_at=now() - interval '1 minute' WHERE event_id=$1`, [late.id]);
    r = await api('GET', `/api/public/venue-proposals/${lp.token}`, null, null);
    ok('An expired proposal says so', r.body?.status === 'expired');
    ok('…releases its holds by itself', (await tdb.query(`SELECT status FROM property.venue_booking WHERE event_id=$1`, [late.id])).rows.every((x) => x.status === 'lapsed'));
    ok('…and cannot be accepted', (await api('POST', `/api/public/venue-proposals/${lp.token}/accept`, { name: 'Evie' }, null)).status === 409);
    ok('A proposal needs the hirer linked', (await P(`/api/venue/events/${(await P('/api/venue/events', { name: 'No hirer' })).body.id}/proposals`, { spaces: [{ venueId: foyer.id, startAt: at(d2, '13:00'), endAt: at(d2, '14:00') }] })).status === 400);

    section('5. Run sheets and event orders (BR-11)');
    const ri1 = (await P(`/api/venue/events/${gala.id}/run-items`, { startsAt: at(d1, '19:00'), activity: 'Entree served', responsible: 'Catering' })).body.id;
    await P(`/api/venue/events/${gala.id}/run-items`, { startsAt: at(d1, '17:30'), activity: 'Doors open', responsible: 'Duty officer' });
    const ri3 = (await P(`/api/venue/events/${gala.id}/run-items`, { startsAt: at(d1, '20:00'), activity: 'Speeches' })).body.id;
    ok('A run sheet item needs its time and activity', (await P(`/api/venue/events/${gala.id}/run-items`, { activity: '' })).status === 400);
    await api('DELETE', `/api/venue/events/run-items/${ri3}`, null, gloria);
    r = await G(`/api/venue/events/${gala.id}/run-sheet`);
    ok('The run sheet lists activities in time order and prints', r.status === 200 && r.text.indexOf('Doors open') < r.text.indexOf('Entree served') && !r.text.includes('Speeches'));
    r = await P(`/api/venue/events/${gala.id}/orders`, {});
    const o1 = r.body;
    ok('The banquet event order is produced in one step', o1.version === 1 && !o1.reissued);
    r = await G(`/api/venue/events/orders/${o1.id}`);
    ok('It has the contacts, spaces, set-up, catering and dietary notes, resources, staffing, instructions and run sheet', /Banquet event order/.test(r.text) && /Banquet rounds of 10/.test(r.text) && /6 vegetarian, 2 coeliac/.test(r.text) && /Three course dinner/.test(r.text) && /Lectern microphone/.test(r.text) && /2 duty officers/.test(r.text) && /Stage on the north wall/.test(r.text) && /Doors open/.test(r.text) && /Events Foyer/.test(r.text));
    ok('Issuing again with nothing changed returns the same version', (await P(`/api/venue/events/${gala.id}/orders`, {})).body.version === 1);
    await U(`/api/venue/events/${gala.id}/catering`, { items: [{ itemId: canape, serveAt: at(d1, '19:30') }, { itemId: cake, quantity: 3 }] });
    r = await G(`/api/venue/events/${gala.id}`);
    ok('Changing the catering flags the order for reissue', r.body.orderNeedsReissue === true);
    r = await G('/api/venue/events/orders?team=facilities');
    ok('The internal teams see the event and that its order needs reissuing', r.body.some((x) => x.id === gala.id && x.needsReissue));
    r = await P(`/api/venue/events/${gala.id}/orders`, {});
    ok('Reissuing makes version 2', r.body.version === 2 && r.body.reissued);
    ok('…and the flag clears', (await G(`/api/venue/events/${gala.id}`)).body.orderNeedsReissue === false);
    await P(`/api/venue/events/${gala.id}/run-items`, { id: ri1, startsAt: at(d1, '19:15'), activity: 'Entree served', responsible: 'Catering' });
    ok('Changing a timing flags it again', (await G(`/api/venue/events/${gala.id}`)).body.orderNeedsReissue === true);
    r = await P(`/api/venue/events/${gala.id}/catering/invoice`, {});
    ok('The catering is invoiced to the hirer', r.status < 300 && !!r.body.invoiceId && near(r.body.total, 150 * 85 + 360));

    section('6. Reminder rules (BR-12)');
    ok('A reminder needs its days, subject and wording', (await P('/api/venue/events/reminder-rules', { kind: 'booking' })).status === 400);
    await P('/api/venue/events/reminder-rules', { venueId: foyer.id, kind: 'booking', daysBefore: 7, subject: 'Your booking is coming up', body: 'A reminder that {venue} is booked for {date} ({booking}).' });
    ok('Reminder rules are listed', (await G('/api/venue/events/reminder-rules')).body.length === 1);
    const soon = (() => { const d = new Date(); d.setDate(d.getDate() + 3); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    const bk = (await P('/api/venue/bookings', { venueId: foyer.id, customerId: custId, eventName: 'Soon', startAt: at(soon, '10:00'), endAt: at(soon, '11:00'), rateBasis: 'hourly', overrideNotice: true })).body;
    await P(`/api/venue/bookings/${bk.id}/approve`, {});
    r = await P(`/api/venue/events/${small.id}/bookings/${bk.id}`, {});
    ok('An existing booking is linked to an event', r.status < 300 && (await tdb.query(`SELECT event_id FROM property.venue_booking WHERE id=$1`, [bk.id])).rows[0]?.event_id === small.id, msgOf(r));
    const gone = (await P('/api/venue/bookings', { venueId: foyer.id, customerId: custId, eventName: 'Gone', startAt: at(soon, '13:00'), endAt: at(soon, '14:00'), rateBasis: 'hourly', overrideNotice: true })).body;
    await P(`/api/venue/bookings/${gone.id}/cancel`, { reason: 'Changed plans' });
    r = await P('/api/venue/events/reminders/run', {});
    ok('The reminder goes for the booking inside seven days, not the cancelled one', r.body?.sent === 1, JSON.stringify(r.body));
    ok('…once', (await P('/api/venue/events/reminders/run', {})).body.sent === 0);
    ok('…and it is kept on the booking', ((await G(`/api/venue/bookings/${bk.id}/history`)).body || []).some((h) => h.eventType === 'Reminder sent' && /coming up/.test(h.detail || '')));
    ok('…and on the hirer\'s notifications', Number(await val(`SELECT count(*) FROM property.notification_message WHERE customer_id=$1 AND title='Your booking is coming up'`, [custId])) >= 1);

    section('7. Who may do this');
    ok('A resident cannot reach the staff side', (await G('/api/venue/events/pipeline', reg.body.token)).status >= 400);
    ok('Nor can nobody', (await G('/api/venue/events/pipeline', null)).status >= 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  VENUE EVENTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
