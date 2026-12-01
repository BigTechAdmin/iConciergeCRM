/* =============================================================================
 * LGERP build 21c: having your say and dealing with the council (from the
 * review of a council's forms), each in the module that owns its subject.
 *
 *   1. Speaking at a meeting (Governance): only public, published agendas and
 *      their public items, closing at the council's cut-off, confirmed or
 *      declined, a cap on speakers each way, and no other speaker's name ever
 *      shown to a resident.
 *   2. Claims against the council (Organisation): lodged in the app,
 *      investigated, referred to the insurer, decided with reasons.
 *   3. Volunteering and plaques (Community Engagement): only switched-on
 *      programs; accepting puts the person on the volunteer register.
 *   4. Impounded goods and vehicle surrenders (Orders & Notices): only the
 *      owner sees what is held for them; release fee and storage invoiced,
 *      released once paid; the registered owner signs a vehicle over.
 *   5. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr21c-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr21ctest';
const PORT = 4427;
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
  console.log('LGERP 21c self-test, building a throwaway test database…');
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



    const today = plusDays(0);
    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 2`)).rows;
    const [cA, cB] = custs.map((r) => r.id);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'dc.a@example.test', crypt('DcA1!xxx', gen_salt('bf',10)), true, now()), ($2,'dc.b@example.test', crypt('DcB1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('dc.a@example.test', 'DcA1!xxx'), tB = await tok('dc.b@example.test', 'DcB1!xxx');
    ok('Two residents sign in to the app', !!tA && !!tB);
    const RA = (m, p, b) => api(m, p, b, tA), RB = (m, p, b) => api(m, p, b, tB);
    const pay = (inv) => tdb.query(`UPDATE property.ar_invoice SET balance=0, status='paid' WHERE invoice_number=$1`, [inv]);

    /* ===================================================================== */
    section('1. Speaking at a meeting');
    ok('The local planning panel and the traffic committee are meeting types', !!(await one(`SELECT 1 FROM property.meeting_type WHERE code='LPP' AND is_public`)) && !!(await one(`SELECT 1 FROM property.meeting_type WHERE code='TRAFFIC' AND is_public`)));
    const mt = async (code) => (await one(`SELECT id FROM property.meeting_type WHERE code=$1`, [code])).id;
    const M1 = (await one(`INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date, start_time, location, status, agenda_published_at) VALUES ('M21C1',$1,'Ordinary Council Meeting',current_date+14,'18:30','Council Chambers','agenda_published',now()) RETURNING id`, [await mt('ORD')])).id;
    const panel = (await one(`INSERT INTO property.committee (code, name) VALUES ('LPP21C','Local Planning Panel') RETURNING id`)).id;
    const M2 = (await one(`INSERT INTO property.gov_meeting (reference, meeting_type_id, committee_id, title, meeting_date, status) VALUES ('M21C2',$1,$2,'Local Planning Panel',current_date+7,'agenda_draft') RETURNING id`, [await mt('LPP'), panel])).id;
    const M3 = (await one(`INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date, status, agenda_published_at) VALUES ('M21C3',$1,'Councillor Workshop',current_date+5,'agenda_published',now()) RETURNING id`, [await mt('WKSP')])).id;
    const I1 = (await one(`INSERT INTO property.agenda_item (meeting_id, item_no, sort_order, title) VALUES ($1,'8.1',1,'Draft playground strategy') RETURNING id`, [M1])).id;
    const I2 = (await one(`INSERT INTO property.agenda_item (meeting_id, item_no, sort_order, title, is_confidential, confidential_reason, closure_ground_id) VALUES ($1,'12.1',2,'Tender for waste collection',true,'Commercial information',(SELECT id FROM property.governance_closure_ground ORDER BY sort_order LIMIT 1)) RETURNING id`, [M1])).id;
    let sp = (await RA('GET', '/api/portal/speak')).body;
    ok('Until the council confirms its cut-off, nobody can register in the app', sp.open === false && (await RA('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I1, summary: 'I support the new playground at the park.' })).status === 400);
    for (const [k, a] of [['speaker_close_hours', 24], ['speaker_max_per_item', 1]]) { await PUT(`/api/gov-speakers/rules/${k}`, { amount: a }); await P(`/api/gov-speakers/rules/${k}/confirm`, {}); }
    sp = (await RA('GET', '/api/portal/speak')).body;
    const m1 = sp.meetings.find((m) => m.id === M1);
    ok('Then only public meetings with a published agenda are offered (not a draft agenda, not a workshop)', sp.open && !!m1 && !sp.meetings.some((m) => m.id === M2 || m.id === M3), sp.meetings.map((m) => m.title).join());
    ok('…with only the items the public can see', m1.items.length === 1 && m1.items[0].id === I1 && !JSON.stringify(sp).includes('Tender for waste collection'));
    ok('…and when registrations close', m1.canRegister === true && !!m1.closesAt);
    ok('A confidential item cannot be chosen', (await RA('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I2, position: 'against', summary: 'I want to speak about the tender.' })).status === 400);
    ok('The speaker says what they will say', (await RA('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I1, summary: 'Yes' })).status === 400);
    const s1 = await RA('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I1, position: 'for', summary: 'I support the new playground at the park near my home.' });
    ok('A resident registers to speak for an item', s1.status < 300 && /^SP\d+$/.test(s1.body.speakerNumber) && s1.body.item === '8.1 Draft playground strategy', msgOf(s1));
    ok('…once per item', (await RA('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I1, position: 'for', summary: 'A second registration on the same item.' })).status === 400);
    const s2 = await RB('POST', '/api/portal/speak', { meetingId: M1, agendaItemId: I1, position: 'for', summary: 'I also support the playground, for my children.' });
    const s3 = await RB('POST', '/api/portal/speak', { meetingId: M1, position: 'neutral', summary: 'A question about footpaths in my street.' });
    ok('Another resident registers on the item and in the public forum', s2.status < 300 && s3.status < 300 && s3.body.item === 'Public forum');
    const mineB = (await RB('GET', '/api/portal/speak')).body.mine;
    ok('A resident sees only their own registrations, never anyone else\'s name', mineB.length === 2 && !JSON.stringify((await RB('GET', '/api/portal/speak')).body).includes(custs[0].full_name) && !('speakerName' in mineB[0] && mineB[0].speakerName === custs[0].full_name));
    ok('Somebody else cannot withdraw a registration', (await RB('POST', `/api/portal/speak/${s1.body.id}/withdraw`, {})).status === 403);
    const staffList = (await G(`/api/gov-speakers?meetingId=${M1}`)).body;
    ok('Staff see the speakers for the meeting with their names', staffList.length === 3 && staffList.some((s) => s.speakerName === custs[0].full_name));
    ok('Staff confirm the first speaker for the item', (await P(`/api/gov-speakers/${s1.body.id}/decide`, { status: 'confirmed', note: 'You have three minutes.' })).body?.status === 'confirmed');
    const cap = await P(`/api/gov-speakers/${s2.body.id}/decide`, { status: 'confirmed' });
    ok('The council\'s cap on speakers each way is held', cap.status === 400 && /already confirmed/.test(msgOf(cap)), msgOf(cap));
    ok('A decline needs the reason', (await P(`/api/gov-speakers/${s2.body.id}/decide`, { status: 'declined' })).status === 400 && (await P(`/api/gov-speakers/${s2.body.id}/decide`, { status: 'declined', note: 'Speakers in support are full for this item; you can make a written submission.' })).body?.status === 'declined');
    ok('Attendance is recorded for a confirmed speaker', (await P(`/api/gov-speakers/${s3.body.id}/decide`, { status: 'spoke' })).status === 400 && (await P(`/api/gov-speakers/${s1.body.id}/decide`, { status: 'spoke' })).body?.status === 'spoke');
    await tdb.query(`UPDATE property.gov_meeting SET meeting_date=current_date, start_time=(now() AT TIME ZONE property.council_timezone() + interval '2 hours')::time WHERE id=$1`, [M1]);
    const late = await RA('POST', '/api/portal/speak', { meetingId: M1, position: 'neutral', summary: 'A late question in the public forum.' });
    ok('Registrations close at the cut-off before the meeting', late.status === 400 && /closed/.test(msgOf(late)), msgOf(late));
    ok('The resident withdraws their own', (await RB('POST', `/api/portal/speak/${s3.body.id}/withdraw`, {})).body?.status === 'withdrawn');

    /* ===================================================================== */
    section('2. Claims against the council');
    ok('A claim says what happened, when and where', (await RA('POST', '/api/portal/claims', { kind: 'vehicle_damage', incidentOn: plusDays(-3), location: 'Example Road', description: 'Pothole.' })).status === 400);
    ok('…and not in the future', (await RA('POST', '/api/portal/claims', { kind: 'vehicle_damage', incidentOn: plusDays(3), location: 'Example Road', description: 'My car hit a deep pothole outside number 40 that had been reported weeks earlier.' })).status === 400);
    const k1 = await RA('POST', '/api/portal/claims', { kind: 'vehicle_damage', incidentOn: plusDays(-3), location: 'Outside 40 Example Road', description: 'My car hit a deep pothole outside number 40 that had been reported weeks earlier, cracking the rim.', amountClaimed: 640 });
    ok('A resident lodges a claim in the app (a right, not behind a module switch)', k1.status < 300 && /^CL\d+$/.test(k1.body.claimNumber), msgOf(k1));
    ok('Nobody else sees or withdraws it', !(await RB('GET', '/api/portal/claims')).body.some((k) => k.id === k1.body.id) && (await RB('POST', `/api/portal/claims/${k1.body.id}/withdraw`, {})).status === 403);
    ok('Staff move it to investigating', (await P(`/api/council-claims/${k1.body.id}/progress`, { status: 'investigating' })).body?.status === 'investigating');
    ok('Referral to the insurer needs its reference', (await P(`/api/council-claims/${k1.body.id}/progress`, { status: 'with_insurer' })).status === 400 && (await P(`/api/council-claims/${k1.body.id}/progress`, { status: 'with_insurer', insurerReference: 'SL-2026-1182' })).body?.status === 'with_insurer');
    ok('A resident cannot withdraw a claim already with the insurer', (await RA('POST', `/api/portal/claims/${k1.body.id}/withdraw`, {})).status === 400);
    ok('A part acceptance is for less than was claimed', (await P(`/api/council-claims/${k1.body.id}/decide`, { status: 'part_accepted', amountAccepted: 700, note: 'Part' })).status === 400);
    const kd = await P(`/api/council-claims/${k1.body.id}/decide`, { status: 'part_accepted', amountAccepted: 420, note: 'Accepted in part: the rim, not the tyre, which was already worn.' });
    ok('Staff decide it with reasons and the amount', kd.body?.status === 'part_accepted' && kd.body?.amountAccepted === 420, msgOf(kd));
    const mk = (await RA('GET', '/api/portal/claims')).body.find((k) => k.id === k1.body.id);
    ok('The resident sees the outcome, and not the council\'s risk link', mk.status === 'part_accepted' && mk.amountAccepted === 420 && !('riskId' in mk));
    const k2 = await P('/api/council-claims', { kind: 'personal_injury', claimantName: 'A walker who wrote in', incidentOn: plusDays(-10), location: 'Example Park path', description: 'Tripped on a lifted footpath slab near the playground and sprained an ankle.' });
    ok('Staff record a claim that came by letter', k2.status < 300, msgOf(k2));

    /* ===================================================================== */
    section('3. Volunteering and plaques');
    let gi = (await RA('GET', '/api/portal/get-involved')).body;
    ok('No volunteer program is offered until the council switches one on', gi.programs.length === 0);
    const progs = (await G('/api/volunteering/programs')).body;
    const bush = progs.find((p) => p.code === 'BUSHCARE');
    ok('Programs are loaded, switched off', progs.length >= 5 && progs.every((p) => !p.isActive));
    await P('/api/volunteering/programs', { ...bush, isActive: true });
    gi = (await RA('GET', '/api/portal/get-involved')).body;
    ok('Then the resident is offered it', gi.programs.length === 1 && gi.programs[0].name === bush.name);
    ok('A switched-off program is refused', (await RA('POST', '/api/portal/get-involved/volunteer', { programId: progs.find((p) => p.code === 'LIBRARY').id, availability: 'Weekends' })).status === 400);
    const v1 = await RA('POST', '/api/portal/get-involved/volunteer', { programId: bush.id, availability: 'Saturday mornings', experience: 'Garden club member' });
    ok('A resident applies to volunteer', v1.status < 300 && /^VA\d+$/.test(v1.body.applicationNumber), msgOf(v1));
    ok('…once at a time', (await RA('POST', '/api/portal/get-involved/volunteer', { programId: bush.id, availability: 'Sundays' })).status === 400);
    ok('Somebody else cannot withdraw it', (await RB('POST', `/api/portal/get-involved/volunteer/${v1.body.id}/withdraw`, {})).status === 403);
    const acc = await P(`/api/volunteering/applications/${v1.body.id}/decide`, { decision: 'accept' });
    ok('Staff accept, and the person joins the volunteer register with the program as their group', acc.body?.status === 'accepted' && !!acc.body?.memberNumber && !!(await one(`SELECT 1 FROM property.volunteer WHERE id=$1 AND brigade=$2`, [acc.body.volunteerId, bush.name])), msgOf(acc));
    ok('The resident sees their volunteer number', (await RA('GET', '/api/portal/get-involved')).body.applications[0].memberNumber === acc.body.memberNumber);
    ok('A plaque nomination explains why', (await RA('POST', '/api/portal/get-involved/plaque', { kind: 'person', honouring: 'Jane Citizen', citation: 'Nice.' })).status === 400);
    const n1 = await RA('POST', '/api/portal/get-involved/plaque', { kind: 'person', honouring: 'Jane Citizen', proposedLocation: 'Example Park rotunda', citation: 'Jane ran the Saturday sports program at the park for thirty years and coached hundreds of local children.' });
    ok('A resident nominates a person for a plaque', n1.status < 300 && /^PN\d+$/.test(n1.body.nominationNumber), msgOf(n1));
    ok('A plaque is installed only once approved', (await P(`/api/plaque-nominations/${n1.body.id}/decide`, { status: 'installed' })).status === 400);
    ok('Staff assess and approve it', (await P(`/api/plaque-nominations/${n1.body.id}/decide`, { status: 'assessing' })).body?.status === 'assessing' && (await P(`/api/plaque-nominations/${n1.body.id}/decide`, { status: 'approved', note: 'Approved under the plaque policy.' })).body?.status === 'approved');
    ok('…and record the installation', (await P(`/api/plaque-nominations/${n1.body.id}/decide`, { status: 'installed', installedOn: today })).body?.installedOn === today);

    /* ===================================================================== */
    section('4. Impounded goods and vehicle surrenders');
    const it = await P('/api/impounded', { kind: 'vehicle', description: 'Blue Holden Commodore', registration: 'abc123', foundLocation: 'Example Lane, left for 6 weeks', impoundedOn: plusDays(-5), heldAt: 'Council depot, 1 Depot Road', disposeAfter: plusDays(23) });
    ok('Staff record an impounded vehicle', it.status < 300 && it.body.registration === 'ABC123' && it.body.status === 'held', msgOf(it));
    ok('Until the owner is named, it is in nobody\'s app', (await RA('GET', '/api/portal/impounded')).body.items.length === 0 && (await RA('POST', `/api/portal/impounded/${it.body.id}/claim`, { detail: 'It is mine' })).status === 403);
    await P(`/api/impounded/${it.body.id}/owner`, { customerId: cA });
    const mi = (await RA('GET', '/api/portal/impounded')).body.items;
    ok('Once the owner is named, they see it and can claim it', mi.length === 1 && mi[0].canClaim === true && !('ownerName' in mi[0]));
    ok('Nobody else sees or claims it', (await RB('GET', '/api/portal/impounded')).body.items.length === 0 && (await RB('POST', `/api/portal/impounded/${it.body.id}/claim`, { detail: 'Mine' })).status === 403);
    ok('The claim says how ownership will be shown', (await RA('POST', `/api/portal/impounded/${it.body.id}/claim`, {})).status === 400);
    ok('The owner claims it in the app', (await RA('POST', `/api/portal/impounded/${it.body.id}/claim`, { detail: 'I will bring the registration papers.' })).body?.status === 'claimed');
    ok('Release waits for the council\'s fees', (await P(`/api/impounded/${it.body.id}/approve-release`, {})).status === 400);
    for (const [k, a] of [['impound_release_fee', 90], ['impound_vehicle_release_fee', 250], ['impound_storage_daily', 20]]) { await PUT(`/api/impounded/rules/${k}`, { amount: a }); await P(`/api/impounded/rules/${k}/confirm`, {}); }
    const ap = await P(`/api/impounded/${it.body.id}/approve-release`, {});
    const heldDays = Number((await tdb.query(`SELECT (timezone(property.council_timezone(), now())::date - $1::date) AS d`, [plusDays(-5)])).rows[0].d);
    ok('Approving the release invoices the vehicle fee and storage after the first day, counted in the council\'s calendar days', ap.body?.status === 'awaiting_payment' && ap.body?.invoiceTotal === 250 + (heldDays - 1) * 20, `${ap.body?.invoiceTotal} for ${heldDays} days ${msgOf(ap)}`);
    ok('It is not released until paid', (await P(`/api/impounded/${it.body.id}/released`, {})).status === 400);
    await pay(ap.body.invoiceNumber);
    ok('Once paid it is released', (await P(`/api/impounded/${it.body.id}/released`, { note: 'Collected by the owner with the registration papers.' })).body?.status === 'released');
    const it2 = await P('/api/impounded', { kind: 'shopping_trolley', description: 'Supermarket trolley', foundLocation: 'Creek bank', disposeAfter: plusDays(5) });
    ok('An unclaimed item is held until its date', (await P(`/api/impounded/${it2.body.id}/dispose`, { note: 'Returned to the supermarket.' })).status === 400);
    await tdb.query(`UPDATE property.impounded_item SET dispose_after=current_date-1 WHERE id=$1`, [it2.body.id]);
    ok('…then disposed of with how', (await P(`/api/impounded/${it2.body.id}/dispose`, { note: 'Returned to the supermarket.' })).body?.status === 'disposed');
    ok('Only the registered owner surrenders a vehicle', (await RA('POST', '/api/portal/vehicle-surrenders', { registration: 'XYZ789', makeModel: 'Toyota Corolla 2004', location: '12 Example Street driveway' })).status === 400);
    const vs = await RA('POST', '/api/portal/vehicle-surrenders', { registration: 'xyz789', makeModel: 'Toyota Corolla 2004', location: '12 Example Street driveway', isRegisteredOwner: true, notes: 'Keys in the letterbox' });
    ok('The owner surrenders a vehicle in the app', vs.status < 300 && /^VS\d+$/.test(vs.body.surrenderNumber), msgOf(vs));
    ok('Somebody else cannot withdraw it', (await RB('POST', `/api/portal/vehicle-surrenders/${vs.body.id}/withdraw`, {})).status === 403);
    ok('Staff book the collection with a date', (await P(`/api/impounded/surrenders/${vs.body.id}/decide`, { status: 'accepted' })).status === 400 && (await P(`/api/impounded/surrenders/${vs.body.id}/decide`, { status: 'accepted', collectionOn: plusDays(3) })).body?.status === 'accepted');
    ok('…and record it collected', (await P(`/api/impounded/surrenders/${vs.body.id}/decide`, { status: 'collected' })).body?.status === 'collected');
    ok('The resident was told at each step', Number((await one(`SELECT count(*) AS n FROM property.notification_message WHERE customer_id=$1 AND link_screen IN ('SpeakAtMeeting','Claims','GetInvolved','Impounded')`, [cA])).n) >= 6);

    /* ===================================================================== */
    section('4b. The staff side of each, end to end');
    ok('Staff read and open what they need', (await G('/api/gov-speakers/rules')).body.length === 2 && (await G('/api/gov-speakers/meetings')).body.open === true && (await G(`/api/gov-speakers/${s1.body.id}`)).body?.speakerNumber === s1.body.speakerNumber
      && (await G('/api/council-claims')).body.length === 2 && (await G(`/api/council-claims/${k2.body.id}`)).body?.claimantName === 'A walker who wrote in'
      && (await G('/api/volunteering/applications')).body.length === 1 && (await G(`/api/volunteering/applications/${v1.body.id}`)).body?.status === 'accepted'
      && (await G('/api/plaque-nominations')).body.length === 1 && (await G(`/api/plaque-nominations/${n1.body.id}`)).body?.status === 'installed'
      && (await G('/api/impounded/rules')).body.length === 3 && (await G('/api/impounded')).body.length === 2 && (await G(`/api/impounded/${it.body.id}`)).body?.status === 'released'
      && (await G('/api/impounded/surrenders')).body.length === 1 && (await G(`/api/impounded/surrenders/${vs.body.id}`)).body?.status === 'collected');
    await tdb.query(`UPDATE property.gov_meeting SET meeting_date=current_date+14, start_time='18:30' WHERE id=$1`, [M1]);
    const ss = await P('/api/gov-speakers', { meetingId: M1, speakerName: 'A person who rang', position: 'against', agendaItemId: I1, summary: 'Concerned about noise from the playground.' });
    ok('Staff register a speaker who rang, and withdraw at their request', ss.status < 300 && (await P(`/api/gov-speakers/${ss.body.id}/withdraw`, {})).body?.status === 'withdrawn', msgOf(ss));
    ok('Staff withdraw a claim at the claimant\'s request', (await P(`/api/council-claims/${k2.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const vs2 = await P('/api/volunteering/applications', { programId: bush.id, firstName: 'Sam', lastName: 'Walker', availability: 'Weekdays' });
    ok('Staff record a volunteer application and decline it with the reason', vs2.status < 300 && (await P(`/api/volunteering/applications/${vs2.body.id}/decide`, { decision: 'decline' })).status === 400 && (await P(`/api/volunteering/applications/${vs2.body.id}/decide`, { decision: 'decline', note: 'The group is full this season.' })).body?.status === 'declined');
    const vs3 = await P('/api/volunteering/applications', { programId: bush.id, firstName: 'Alex', lastName: 'Lee', availability: 'Mornings' });
    ok('…or withdraw one', (await P(`/api/volunteering/applications/${vs3.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const pn2 = await P('/api/plaque-nominations', { kind: 'event', nominatorName: 'Historical society', honouring: 'The 1921 flood', citation: 'The flood that reshaped the town centre and led to the levee that protects it today.' });
    ok('Staff record a nomination, decline with reasons, or withdraw', pn2.status < 300 && (await P(`/api/plaque-nominations/${pn2.body.id}/decide`, { status: 'declined', note: 'Already commemorated at the levee.' })).body?.status === 'declined');
    const pn3 = await P('/api/plaque-nominations', { kind: 'place', nominatorName: 'A resident', honouring: 'The old post office', citation: 'The first post office in the district, built in 1880 and still standing in the main street.' });
    ok('…withdraw at the nominator\'s request', (await P(`/api/plaque-nominations/${pn3.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const it3 = await P('/api/impounded', { kind: 'article', description: 'Bicycle', foundLocation: 'Station', impoundedOn: today });
    await P(`/api/impounded/${it3.body.id}/owner`, { customerId: cB });
    ok('A claim at the counter, released with the fee waived for a reason', (await P(`/api/impounded/${it3.body.id}/claim`, { detail: 'Showed the receipt at the counter.' })).body?.status === 'claimed'
      && (await P(`/api/impounded/${it3.body.id}/approve-release`, { waive: true })).status === 400 && (await P(`/api/impounded/${it3.body.id}/approve-release`, { waive: true, note: 'Stolen bicycle, returned to the victim of the theft.' })).body?.invoiceNumber === null);
    const vs4 = await P('/api/impounded/surrenders', { ownerName: 'An owner at the counter', registration: 'QQQ111', makeModel: 'Ford Falcon', location: 'Depot', isRegisteredOwner: true });
    ok('Staff record a surrender, decline it with the reason, or withdraw', vs4.status < 300 && (await P(`/api/impounded/surrenders/${vs4.body.id}/decide`, { status: 'declined', note: 'The vehicle is under finance.' })).body?.status === 'declined');
    const vs5 = await P('/api/impounded/surrenders', { ownerName: 'Another owner', registration: 'QQQ222', makeModel: 'Mazda 3', location: 'Depot', isRegisteredOwner: true });
    ok('…withdraw at the owner\'s request', (await P(`/api/impounded/surrenders/${vs5.body.id}/withdraw`, {})).body?.status === 'withdrawn');

    /* ===================================================================== */
    section('5. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'resident-dealings', 'resident-dealings.controller.ts'));
    ok('Each lives under its existing module', /@Controller\('api\/gov-speakers'\)\n@PermModule\('governance'\)/.test(ctl) && /@Controller\('api\/council-claims'\)\n@PermModule\('people'\)/.test(ctl) && /@Controller\('api\/volunteering'\)\n@PermModule\('community'\)/.test(ctl) && /@Controller\('api\/plaque-nominations'\)\n@PermModule\('community'\)/.test(ctl) && /@Controller\('api\/impounded'\)\n@PermModule\('orders'\)/.test(ctl));
    ok('Confirming speakers needs governance.meeting; the cut-off needs configuration; impounding fees need orders.config', /@RequirePermission\('governance\.meeting'\) @Post\(':id\/decide'\)/.test(ctl) && /@RequirePermission\('admin\.config'\) @Put\('rules\/:code'\) saveRule\(@Council\(\) c: string, @ActingUser\(\) u: string \| null, @Param\('code'\) code: string, @Body\(\) b: any\) \{ return this\.svc\.saveRule\(c, u \|\| null, SPEAKER_RULES/.test(ctl) && /@RequirePermission\('orders\.config'\) @Put\('rules\/:code'\)/.test(ctl));
    const gw = read(path.join(WEB, 'GovernanceWorkspace.tsx')), ow = read(path.join(WEB, 'OrganisationWorkspace.tsx')), cw = read(path.join(WEB, 'CommunityWorkspace.tsx')), odw = read(path.join(WEB, 'OrdersWorkspace.tsx'));
    ok('No new menu heading: each is a tab of an existing module', /label: 'Public Speakers'/.test(gw) && /label: 'Claims Against Council'/.test(ow) && /label: 'Volunteer Applications'/.test(cw) && /label: 'Plaque Nominations'/.test(cw) && /label: 'Impounded Goods'/.test(odw) && /label: 'Vehicle Surrenders'/.test(odw));
    ok('The street numbering screen sits with the everyday screens (its label has no word the menu files under Setup)', /key: 'addressing', label: 'Street Address Requests'/.test(read(path.join(WEB, 'App.tsx'))));
    ok('The volunteer register is named for everyone on it now', /key: 'volunteers', label: 'Volunteers'/.test(odw));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['governance:speakers', 'people:claims', 'community:volunteers', 'community:plaques', 'orders:impounded', 'orders:surrenders'].every((k) => menuRows.some((r) => r.key === k)));
    const cat = read(path.join(API, 'config', 'modules.catalogue.ts'));
    ok('No new resident module: Have Your Say, Orders & notices and My Account carry them', !/key: 'resident_dealings'/.test(cat) && /navigate\('SpeakAtMeeting'\)/.test(read(path.join(MOB, 'screens', 'ConsultationsScreen.tsx'))) && /navigate\('Impounded'\)/.test(read(path.join(MOB, 'screens', 'MyOrdersScreen.tsx'))) && /navigate\('Claims'\)/.test(read(path.join(MOB, 'screens', 'AccountScreen.tsx'))));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies every new table', ['gov_speaker', 'council_claim', 'volunteer_application', 'plaque_nomination', 'impounded_item', 'vehicle_surrender'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes', ['/api/portal/speak/:id/withdraw', '/api/portal/claims/:id/withdraw', '/api/portal/impounded/:id/claim', '/api/portal/get-involved/plaque/:id/withdraw', '/api/portal/vehicle-surrenders/:id/withdraw'].every((p) => sec.includes(`p: '${p}', how: 'idor'`)));
    ok('The two resident app folders are identical for the new screens', ['SpeakAtMeetingScreen.tsx', 'GetInvolvedScreen.tsx', 'ImpoundedScreen.tsx', 'ClaimsScreen.tsx'].every((f) => read(path.join(MOB, 'screens', f)) === read(path.join(MOB2, 'screens', f))));
    const cov = read(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md'));
    ok('The forms coverage record marks the 21c items done', (cov.match(/Done \(21c\)/g) || []).length === 6);
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-21c', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('having your say and dealing with the council: build crm-2026-11-21c'));
    const words = [read(path.join(WEB, 'ResidentDealings.tsx')), ...['SpeakAtMeetingScreen.tsx', 'GetInvolvedScreen.tsx', 'ImpoundedScreen.tsx', 'ClaimsScreen.tsx'].map((f) => read(path.join(MOB, 'screens', f))), read(path.join(API, 'resident-dealings', 'resident-dealings.service.ts')), read(path.join(__dirname, 'migrations', '0485_speakers_claims_volunteers_impound_21c.sql')), cov, wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
