// =============================================================================
// LGERP self-test — Councillor Requests + the iWasteless noticeboard photo.
//
// Councillor Requests are service requests whose TYPE is kind='councillor'. That
// shared machinery is the point — one queue, one workflow, one SLA clock — but
// it means the two catalogues must never cross, in either direction, and that
// authority to use the councillor side has to be enforced on the SERVER rather
// than by hiding a menu item. Most of what follows is about proving exactly
// that.
//
// The noticeboard section covers a bug that was invisible for a long time: the
// resident app was given a STAFF attachment URL, relative, which the PWA's own
// static server answered with index.html and a 200 — so the <Image> silently
// failed to decode and showed a grey rectangle with no error anywhere.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/councillortest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_councillortest';
const PORT = 4144;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

// A 1x1 PNG and a minimal PDF, for the attachment rules.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok, extraHeaders) {
  const headers = { ...H, ...(extraHeaders || {}) };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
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
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP councillor-requests self-test — building a throwaway test database…');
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
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // The seed ships a councillor to sign in as; a resident registers normally.
    const cLogin = await api('POST', '/api/portal/login', { email: 'councillor@demo.nsw.gov.au', password: 'councillor' });
    const cTok = cLogin.body?.token;
    const rEmail = `resident-${Date.now()}@example.test`;
    const rTok = (await api('POST', '/api/portal/register', { email: rEmail, password: 'quokka-lantern-31', name: 'Ordinary Resident' })).body?.token;
    const staffTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!cTok || !rTok || !staffTok) { console.error('Could not establish the test sessions.'); await cleanup(admin); process.exit(2); }
    const C = (m, p, b, h) => api(m, p, b, cTok, h);
    const R = (m, p, b) => api(m, p, b, rTok);
    const S = (m, p, b) => api(m, p, b, staffTok);

    // -----------------------------------------------------------------------
    section('1. Who a councillor is');
    ok('The seeded councillor can sign in', !!cTok);
    const me = (await C('GET', '/api/portal/account')).body;
    ok('Their account reports them as an elected member', me?.isCouncillor === true);
    const rMe = (await R('GET', '/api/portal/account')).body;
    ok('An ordinary resident is not', !rMe?.isCouncillor);

    // -----------------------------------------------------------------------
    section('2. Authority is enforced on the server, not by hiding a menu');
    // This is the assertion that matters most. The app hides Councillor Requests
    // from residents, but that is presentation; a resident who calls the
    // endpoints directly must be refused by the API.
    for (const [label, req] of [
      ['list the request types', () => R('GET', '/api/portal/councillor-request-types')],
      ['list councillor requests', () => R('GET', '/api/portal/councillor-requests')],
      ['lodge a councillor request', () => R('POST', '/api/portal/councillor-requests', { typeId: '00000000-0000-0000-0000-000000000000' })],
    ]) {
      const res = await req();
      ok(`A resident cannot ${label}`, res.status === 403, `status ${res.status}`);
    }
    ok('An unauthenticated caller cannot either', (await api('GET', '/api/portal/councillor-requests')).status === 401);

    // -----------------------------------------------------------------------
    section('3. The catalogue');
    const types = (await C('GET', '/api/portal/councillor-request-types')).body || [];
    ok('A councillor sees the councillor catalogue', Array.isArray(types) && types.length >= 10, `${types.length} types`);
    ok('Every type carries the guidance shown above the form', types.every((t) => !!t.instructions));
    const info = types.find((t) => /request for information/i.test(t.name));
    ok('“Request for Information” is offered', !!info);
    // The catalogues must not cross, in either direction.
    const residentTypes = (await R('GET', '/api/portal/service-request-types')).body || [];
    ok('None of them leak into the resident catalogue',
      !residentTypes.some((t) => types.some((c) => c.id === t.id)), `${residentTypes.length} resident types`);
    const kinds = (await tdb.query(`SELECT DISTINCT kind FROM property.sr_request_type WHERE id = ANY($1::uuid[])`, [types.map((t) => t.id)])).rows;
    ok('…because every one of them is kind=councillor', kinds.length === 1 && kinds[0].kind === 'councillor');
    ok('…and none of them is public', (await tdb.query(
      `SELECT count(*)::int n FROM property.sr_request_type WHERE kind='councillor' AND is_public`)).rows[0].n === 0);
    const searched = (await C('GET', '/api/portal/councillor-request-types?q=Councillor%20Request%20For%20Information')).body || [];
    ok('Searching the old product’s label still finds the type (kept as a synonym)',
      searched.some((t) => /request for information/i.test(t.name)), `${searched.length} matches`);

    // -----------------------------------------------------------------------
    section('4. The intake form');
    const fields = (await C('GET', `/api/portal/councillor-request-types/${info.id}/fields`)).body || [];
    ok('The type asks for the detail of the request, and requires it',
      fields.some((f) => f.fieldKey === 'details' && f.isRequired && f.fieldType === 'textarea'));
    ok('It asks for the resident’s details as real fields, not a sentence of instruction',
      fields.some((f) => f.fieldKey === 'resident_name') && fields.some((f) => f.fieldKey === 'resident_contact'));
    ok('A checkbox field is offered as a checkbox', fields.some((f) => f.fieldKey === 'resident_consent' && f.fieldType === 'checkbox'));
    ok('A date field is offered as a date', fields.some((f) => f.fieldKey === 'needed_by' && f.fieldType === 'date'));
    ok('A resident cannot enumerate a councillor form',
      (await R('GET', `/api/portal/service-request-types/${info.id}/fields`)).status === 403);

    // -----------------------------------------------------------------------
    section('5. Lodging a request');
    const created = await C('POST', '/api/portal/councillor-requests', {
      typeId: info.id,
      description: 'Can I have a copy of the HR policy',
      intakeData: { details: 'A resident has asked whether the HR policy is published. Could I get a copy?', resident_name: 'J. Citizen', resident_consent: 'Yes' },
      attachments: [{ dataBase64: TINY_PDF, contentType: 'application/pdf', filename: 'letter.pdf' }],
    });
    ok('A councillor can lodge a request', created.status < 300 && !!created.body?.id, `status ${created.status}`);
    ok('…and is given a reference number to quote', !!created.body?.referenceNumber, created.body?.referenceNumber);
    const crId = created.body?.id;

    const list = (await C('GET', '/api/portal/councillor-requests')).body || [];
    const mine = list.find((x) => x.id === crId);
    ok('It appears in their list', !!mine);
    ok('…with a status and a due date, like any other request', !!mine?.status && !!mine?.dueDate);

    const detail = (await C('GET', `/api/portal/councillor-requests/${crId}`)).body;
    ok('The detail shows the intake answers back', Array.isArray(detail?.intake) && detail.intake.some((i) => /HR policy/i.test(i.value)));
    ok('…and a timeline that opens with the submission', Array.isArray(detail?.timeline) && detail.timeline.length >= 1);
    ok('A PDF attachment is accepted on a councillor request',
      (await tdb.query(`SELECT count(*)::int n FROM property.sr_attachment WHERE request_id=$1 AND content_type='application/pdf'`, [crId])).rows[0].n === 1);

    // -----------------------------------------------------------------------
    section('6. The two kinds stay apart');
    const residentList = (await C('GET', '/api/portal/service-requests')).body || [];
    ok('The councillor’s own resident view does NOT show it', !residentList.some((x) => x.id === crId));
    ok('A resident cannot open it by id', (await R('GET', `/api/portal/councillor-requests/${crId}`)).status === 403);
    // A councillor asking for it through the RESIDENT endpoint must also miss:
    // the kind check is at the choke point, not at each call site.
    ok('Even the councillor cannot open it through the resident endpoint',
      (await C('GET', `/api/portal/service-requests/${crId}`)).status === 404);
    const svcType = residentTypes[0];
    ok('A service type cannot be lodged through the councillor endpoint',
      (await C('POST', '/api/portal/councillor-requests', { typeId: svcType.id, intakeData: {} })).status === 403);
    ok('A councillor type cannot be lodged through the resident endpoint',
      (await C('POST', '/api/portal/service-requests', { typeId: info.id })).status === 403);

    // -----------------------------------------------------------------------
    section('7. Staff see it in the councillor queue');
    const staffCr = (await S('GET', '/api/sr/requests?kind=councillor')).body || [];
    ok('It reaches the staff Councillor Requests list', staffCr.some((x) => x.id === crId));
    const staffSvc = (await S('GET', '/api/sr/requests?kind=service')).body || [];
    ok('…and not the Service Requests list', !staffSvc.some((x) => x.id === crId));

    /* ---- AND NOT ON THE FOUR BOARDS EITHER -------------------------------
       The list above has been scoped since this suite was written. Four other
       staff queries over the same table were not, and nothing named them:
       the Kanban board, the breakdown, its drill-down, and the
       service-standards report. An elected member's request to the
       organisation sat on the general service-request board beside the
       potholes, and in a report a council publishes its SLA performance from.

       Each is asserted in BOTH directions. A refusal on its own would pass
       against a board that had simply stopped returning anything, which is
       the commonest way an exclusion assertion goes wrong, so each check also
       proves the board still carries the request that belongs on it. */
    const svcId = staffSvc[0]?.id;
    ok('There is a service request to compare against, so the checks below mean something', !!svcId);

    const kanban = (await S('GET', '/api/sr/kanban')).body || [];
    const kanbanIds = kanban.flatMap((l) => (l.cards || []).map((x) => x.id));
    ok('The Kanban board does not carry a councillor request', !kanbanIds.includes(crId));
    ok('…and does carry service requests, so it is not simply empty', kanbanIds.length > 0 && (!svcId || kanbanIds.includes(svcId)),
      `${kanbanIds.length} card(s)`);
    const crKanban = (await S('GET', '/api/sr/kanban?kind=councillor')).body || [];
    const crKanbanIds = crKanban.flatMap((l) => (l.cards || []).map((x) => x.id));
    ok('…and the councillor board, asked for by name, carries it and not the service requests',
      crKanbanIds.includes(crId) && (!svcId || !crKanbanIds.includes(svcId)));
    ok('An unrecognised kind is read as the service register rather than returning an empty board',
      JSON.stringify((await S('GET', '/api/sr/kanban?kind=nonsense')).body) === JSON.stringify(kanban));

    const crTypeName = (await S('GET', `/api/sr/requests/${crId}`)).body?.type;
    ok('The councillor request has a type name to look for in a breakdown', !!crTypeName);
    const bd = (await S('GET', '/api/sr/breakdown?by=type')).body || [];
    ok('The breakdown by type does not list a councillor request type',
      !bd.some((r) => r.label === crTypeName || r.name === crTypeName),
      `${bd.length} row(s)`);
    ok('…and is not simply empty', bd.length > 0);
    const crBd = (await S('GET', '/api/sr/breakdown?by=type&kind=councillor')).body || [];
    ok('…while the councillor breakdown does list it',
      crBd.some((r) => r.label === crTypeName || r.name === crTypeName), `${crBd.length} row(s)`);

    const drill = (await S('GET', `/api/sr/breakdown/requests?by=type&value=${encodeURIComponent(crTypeName || 'x')}`)).body || [];
    ok('The breakdown drill-down cannot be used to reach a councillor request through its type name',
      !drill.some((x) => x.id === crId), `${drill.length} row(s)`);
    const crDrill = (await S('GET', `/api/sr/breakdown/requests?by=type&value=${encodeURIComponent(crTypeName || 'x')}&kind=councillor`)).body || [];
    ok('…and the councillor drill-down reaches it, so the exclusion above is a filter and not a broken query',
      crDrill.some((x) => x.id === crId));

    const std = (await S('GET', '/api/sr/service-standards')).body || [];
    ok('The service-standards report does not report on a councillor request type',
      !std.some((r) => r.type === crTypeName), `${std.length} row(s)`);
    ok('…and reports on something, so it is not simply empty', std.length > 0);

    // -----------------------------------------------------------------------
    section('8. Drafts');
    const draft = await C('POST', '/api/portal/councillor-requests', {
      typeId: info.id, description: 'Half-written', intakeData: { details: 'Started this', resident_name: 'Someone' }, isDraft: true,
    });
    ok('A request can be saved as a draft', draft.status < 300 && !!draft.body?.id);
    const draftId = draft.body?.id;
    const drafts = (await C('GET', '/api/portal/councillor-requests?scope=drafts')).body || [];
    ok('It appears under drafts', drafts.some((x) => x.id === draftId));
    ok('…and not among the submitted ones', !((await C('GET', '/api/portal/councillor-requests')).body || []).some((x) => x.id === draftId));
    // The draft-preservation rule: re-saving without re-sending every answer must
    // not silently drop the ones the form did not show.
    await C('POST', '/api/portal/councillor-requests', { id: draftId, typeId: info.id, description: 'Half-written, now titled', isDraft: true });
    const reopened = (await C('GET', `/api/portal/councillor-requests/${draftId}`)).body;
    ok('Re-saving a draft preserves answers the form did not resend',
      reopened?.intakeData?.resident_name === 'Someone' && /Started this/.test(reopened?.intakeData?.details || ''),
      JSON.stringify(reopened?.intakeData));
    ok('A councillor can delete their own draft', (await C('DELETE', `/api/portal/councillor-requests/${draftId}`)).status < 300);

    // -----------------------------------------------------------------------
    section('9. Comments');
    const cm = await C('POST', `/api/portal/councillor-requests/${crId}/comments`, { body: 'Adding the resident’s reference number.' });
    ok('A councillor can comment on their own request', cm.status < 300);
    ok('A resident cannot comment on it',
      (await R('POST', `/api/portal/councillor-requests/${crId}/comments`, { body: 'hello' })).status === 403);
    const after = (await C('GET', `/api/portal/councillor-requests/${crId}`)).body;
    ok('The comment appears on the timeline', (after?.timeline || []).some((t) => /reference number/i.test(t.body || '')));

    // -----------------------------------------------------------------------
    section('10. A double tap cannot create two requests');
    // The resident app sent no Idempotency-Key at all, so a double tap — easy on
    // a phone, and likely when a slow connection makes the first tap look
    // ignored — created two records. The clients now key per SUBMISSION rather
    // than per call; this proves the server honours it.
    const key = `councillor-test-${Date.now()}`;
    const body = { typeId: info.id, description: 'Double tap', intakeData: { details: 'Only one of these should exist.' } };
    const first = await C('POST', '/api/portal/councillor-requests', body, { 'Idempotency-Key': key });
    const second = await C('POST', '/api/portal/councillor-requests', body, { 'Idempotency-Key': key });
    ok('The first submission succeeds', first.status < 300 && !!first.body?.id);
    ok('The replay returns the SAME request rather than creating another',
      second.body?.id === first.body?.id, `${first.body?.id} vs ${second.body?.id}`);
    ok('…and only one row exists',
      (await tdb.query(`SELECT count(*)::int n FROM property.service_request WHERE description='Double tap'`)).rows[0].n === 1);

    // -----------------------------------------------------------------------
    section('11. EVERY councillor type can actually be lodged from the app');
    // The sections above prove ONE type works. This proves the CATALOGUE does —
    // and pins down why most of it was only half usable.
    //
    // Eight of the eleven types were seeded with location_mode='address', which
    // is not one of the three values any reader recognises, so it behaved as
    // 'optional' while telling the form nothing at all. The form, told nothing,
    // drew no location field — on exactly the types (roads, construction, DAs,
    // parks) whose own guidance asks the councillor to include the address. The
    // catalogue now states the mode, and migration 0186 constrains the column so
    // a fourth value cannot be seeded again.
    const MODES = ['required', 'optional', 'none'];
    ok('Every councillor type tells the form whether it wants a location',
      types.every((t) => MODES.includes(t.locationMode)),
      types.filter((t) => !MODES.includes(t.locationMode)).map((t) => `${t.name}=${t.locationMode}`).join(' | '));
    ok('…and the column itself only ever holds one of the three',
      (await tdb.query(`SELECT count(*)::int n FROM property.sr_request_type WHERE location_mode NOT IN ('required','optional','none')`)).rows[0].n === 0);
    ok('The types whose guidance asks for an address do ask for one',
      types.filter((t) => /roads|construction|development|parks|waste|environment/i.test(t.name)).every((t) => t.locationMode !== 'none'));

    // 0186 run over a database a council has been editing by hand for years. The
    // column has been plain text for the whole life of the product, so 'Required'
    // and ' none ' are shapes a real installation genuinely carries. Reading
    // 'Required' as unrecognised — and so falling back to 'optional' — would take
    // a mandatory location field off a form the council had made mandatory, which
    // is a worse outcome than the value it set out to repair. Only a value that
    // means nothing at all is guessed at.
    {
      const M0186 = require('fs').readFileSync(path.join(__dirname, 'migrations', '0186_sr_location_mode_repair.sql'), 'utf8');
      const PLANTED = [['Required', 'required'], ['  none  ', 'none'], ['OPTIONAL', 'optional'],
                       ['address', 'optional'], ['', 'optional'], ['whatever', 'optional']];
      const victims = (await tdb.query(`SELECT id FROM property.sr_request_type ORDER BY code LIMIT ${PLANTED.length}`)).rows;
      await tdb.query(`ALTER TABLE property.sr_request_type DROP CONSTRAINT IF EXISTS sr_request_type_location_mode_ck`);
      for (let i = 0; i < PLANTED.length; i++) await tdb.query(`UPDATE property.sr_request_type SET location_mode=$2 WHERE id=$1`, [victims[i].id, PLANTED[i][0]]);
      let migrationFailed = null;
      try { await tdb.query(M0186); } catch (e) { migrationFailed = e.message; }
      ok('0186 applies cleanly over hand-edited location modes', !migrationFailed, migrationFailed || '');
      const repaired = [];
      for (let i = 0; i < PLANTED.length; i++) repaired.push((await tdb.query(`SELECT location_mode FROM property.sr_request_type WHERE id=$1`, [victims[i].id])).rows[0].location_mode);
      ok('…and a value that differs only in case or spacing keeps the meaning the council gave it',
        PLANTED.every(([, want], i) => repaired[i] === want),
        PLANTED.map(([was, want], i) => `${JSON.stringify(was)}→${repaired[i]} (want ${want})`).join(' | '));
      ok('…leaving nothing outside the three modes',
        (await tdb.query(`SELECT count(*)::int n FROM property.sr_request_type WHERE location_mode IS NULL OR location_mode NOT IN ('required','optional','none')`)).rows[0].n === 0);
      let secondRun = null;
      try { await tdb.query(M0186); } catch (e) { secondRun = e.message; }
      ok('…and running it a second time is a no-op rather than an error', !secondRun, secondRun || '');
      ok('The constraint it leaves behind rejects a fourth mode',
        await tdb.query(`UPDATE property.sr_request_type SET location_mode='address' WHERE id=$1`, [victims[0].id]).then(() => false).catch(() => true));
      for (let i = 0; i < PLANTED.length; i++) await tdb.query(`UPDATE property.sr_request_type SET location_mode=$2 WHERE id=$1`, [victims[i].id, PLANTED[i][1]]);
    }

    const answerFor = (f) => f.fieldType === 'select' ? (f.options || [])[0] || 'x'
      : f.fieldType === 'date' ? '2026-10-01'
        : f.fieldType === 'checkbox' ? 'Yes'
          : f.fieldType === 'number' ? '2' : 'Raised with me by a resident.';
    const failedTypes = []; const noReference = []; const lostLocation = [];
    for (const t of types) {
      const tf = (await C('GET', `/api/portal/councillor-request-types/${t.id}/fields`)).body || [];
      const intakeData = {};
      for (const f of tf) if (f.isRequired) intakeData[f.fieldKey] = answerFor(f);
      const wantsLocation = t.locationMode !== 'none';
      const res = await C('POST', '/api/portal/councillor-requests', {
        typeId: t.id, description: `Regression: ${t.name}`,
        location: wantsLocation ? '14 Sample Street, Armidale' : undefined,
        intakeData, isDraft: false,
      });
      if (res.status >= 300) { failedTypes.push(`${t.name}: ${res.body?.message || res.status}`); continue; }
      if (!res.body?.referenceNumber) noReference.push(t.name);
      if (wantsLocation) {
        const d = (await C('GET', `/api/portal/councillor-requests/${res.body.id}`)).body;
        if (!/Sample Street/.test(String(d?.location || d?.property || ''))) lostLocation.push(t.name);
      }
    }
    ok('Every councillor type in the catalogue can be lodged', failedTypes.length === 0, failedTypes.slice(0, 4).join(' | '));
    ok('…each returning a reference number to quote', noReference.length === 0, noReference.join(' | '));
    ok('…and the location the form collected is kept and shown back', lostLocation.length === 0, lostLocation.join(' | '));

    // Submitting a SAVED DRAFT used to return no reference number at all, so
    // the confirmation screen thanked the councillor and left the reference box
    // empty — on the one path where they most needed to write it down.
    const lateDraft = await C('POST', '/api/portal/councillor-requests', {
      typeId: info.id, description: 'Saved now, sent later', location: '2 Draft Lane',
      intakeData: { details: 'Finish this tomorrow.' }, isDraft: true });
    const lateDetail = (await C('GET', `/api/portal/councillor-requests/${lateDraft.body.id}`)).body;
    ok('A draft returns its location so the form can reload it', /Draft Lane/.test(String(lateDetail?.location || lateDetail?.property || '')));
    const sentLater = await C('POST', '/api/portal/councillor-requests', {
      id: lateDraft.body.id, typeId: info.id, description: 'Saved now, sent later', location: '2 Draft Lane',
      intakeData: { details: 'Finish this tomorrow.' }, isDraft: false });
    ok('Submitting a saved draft still returns its reference number',
      sentLater.status < 300 && !!sentLater.body?.referenceNumber, `ref ${sentLater.body?.referenceNumber}`);

    // -----------------------------------------------------------------------
    section('12. iWasteless noticeboard photos');
    const board = (await R('GET', '/api/portal/waste-noticeboard')).body || [];
    ok('The noticeboard has demo listings out of the box', board.length >= 2, `${board.length} listings`);
    const withPhoto = board.find((n) => n.hasPhoto);
    const withoutPhoto = board.find((n) => !n.hasPhoto);
    ok('At least one listing has a photo', !!withPhoto);
    ok('…and at least one has none, so the placeholder is exercised', !!withoutPhoto);
    ok('A listing with no photo carries no photo link', withoutPhoto?.photoPath == null);
    ok('A listing with a photo carries a portal path, not the staff attachment route',
      typeof withPhoto?.photoPath === 'string' && withPhoto.photoPath.startsWith('/api/portal/waste-noticeboard/'));
    // The point of the whole change: a browser <img> sends NO headers. The old
    // URL could never have loaded for a resident.
    const img = await fetch(BASE + withPhoto.photoPath, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('The photo loads with no Authorization header at all, as an <img> does', img.status === 200, `status ${img.status}`);
    ok('…and really is image bytes', (img.headers.get('content-type') || '').startsWith('image/'));
    const bytes = Buffer.from(await img.arrayBuffer());
    ok('…of a sensible size', bytes.length > 1000, `${bytes.length} bytes`);
    const forged = await fetch(`${BASE}/api/portal/waste-noticeboard/${withPhoto.id}/photo?t=nb.9999999999.forged`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A forged ticket is refused', forged.status === 401, `status ${forged.status}`);
    const wrongItem = await fetch(`${BASE}/api/portal/waste-noticeboard/${withoutPhoto.id}/photo?t=${withPhoto.photoPath.split('t=')[1]}`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A ticket for one listing cannot fetch another’s photo', wrongItem.status === 401, `status ${wrongItem.status}`);
  } catch (e) {
    console.error('\nUnexpected error:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  COUNCILLOR REQUESTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Councillor Requests work end to end, and stay separate from resident requests.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Councillor self-test could not run:', e.message); process.exit(2); });
