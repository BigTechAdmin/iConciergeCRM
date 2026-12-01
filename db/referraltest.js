/* =============================================================================
 * LGERP — the other authorities, and what the council does with a report that
 * is theirs.
 *
 * =============================================================================
 * THE GAP THIS FEATURE CLOSES, AND THEREFORE WHAT THIS SUITE IS FOR
 * =============================================================================
 * A resident whose water main is leaking opens the app, looks for "water main
 * leak", and finds nothing — because the council does not own water mains, so
 * the type is not public. The honest reading of an empty search is "this council
 * does not deal with this and the app is no use", and they are half right. But
 * there IS an answer, the council's counter staff know it, and the app was the
 * one place the knowledge was not.
 *
 * So the feature is a reference register the council maintains, mapped to the
 * council's OWN request types, with referrals recorded rather than forwarded.
 * Which gives this suite four jobs, in descending order of how badly they fail:
 *
 *   1. NOTHING IS TRANSMITTED, AND NOTHING CLAIMS TO BE. There is no integration
 *      with any of these organisations. A status meaning "handed over" on a
 *      system that handed nothing over would leave the council believing a job
 *      was dealt with, the authority never hearing about it, and the burst main
 *      still running in the morning. So: no 'forwarded' method, and a referral
 *      does not close the request.
 *   2. THE RESIDENT PROJECTION IS AN ALLOW-LIST. The register holds an internal
 *      notes column and an officers' lodgement mailbox, and neither may reach a
 *      resident. Asserted as "only these fields", not as "not those fields",
 *      because every leak this product has had came from a shared query growing
 *      a column.
 *   3. A REFERRAL TYPE CANNOT BE A DEAD END. A type shown to residents with no
 *      authority behind it tells them the council does not handle this and not
 *      who does — which is the original complaint with extra steps. So it is
 *      refused on the way in and reported when a boundary change silences it.
 *   4. THE CONFIDENTIAL HALF OF THE CATALOGUE STAYS UNENUMERABLE. The
 *      non-public types also include Asbestos Complaint, Illegal Building Work
 *      and Dog Attack. Opting one type into the resident list must not publish
 *      the rest.
 *
 * Port 4242, the next one clear of the 4100-4150 main block and the 4200+ AUX
 * block (4241 is the reporting suite).
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_referraltest';
const PORT = 4242;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-referral-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
const section = (t) => console.log('\n== ' + t + ' ==');

async function req(method, p, token, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}

/* =============================================================================
 * A MAIL SERVER THAT COUNTS WHAT IT WAS SENT.
 *
 * The same reasoning as the fake bank in db/gatewaytest.js, and for the same
 * reason: this feature's whole claim is that something REALLY LEFT THE BUILDING,
 * and the only way to assert that is to be the thing on the other end. A suite
 * that asserted `{ sent: true }` out of the service would be asserting the
 * service's own opinion of itself.
 *
 * So this speaks just enough SMTP for nodemailer to complete a conversation,
 * keeps every message verbatim, and lets the suite ask what the authority
 * actually received: whether the resident's name is in the body, whether the
 * photographs arrived, and how many messages a double press produced.
 *
 * Deliberately NO AUTH advertised in the EHLO response, so the client does not
 * try to authenticate against a server that cannot check anything.
 * ========================================================================== */
const net = require('net');

function fakeMailServer() {
  const received = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let inData = false;
    let message = '';
    sock.write('220 lgerp-test ESMTP ready\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          /* The end of DATA is CRLF.CRLF. Checked on the accumulated buffer
             rather than per chunk, because a 6 MB attachment arrives in many
             chunks and the terminator can straddle two of them. */
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          message += buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          received.push(message);
          message = '';
          sock.write(`250 2.0.0 Ok: queued as TEST${received.length}\r\n`);
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') { sock.write('250-lgerp-test\r\n250 8BITMIME\r\n'); continue; }
        if (verb === 'MAIL' || verb === 'RCPT') { sock.write('250 2.1.0 Ok\r\n'); continue; }
        if (verb === 'DATA') { inData = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); continue; }
        if (verb === 'QUIT') { sock.write('221 2.0.0 Bye\r\n'); sock.end(); return; }
        if (verb === 'RSET' || verb === 'NOOP') { sock.write('250 2.0.0 Ok\r\n'); continue; }
        sock.write('250 2.0.0 Ok\r\n');
      }
    });
    sock.on('error', () => undefined);
  });
  return {
    received,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/* An SMTP body is quoted-printable and base64 encoded in places, so a plain
   `includes` on the raw message misses a name that has been soft-wrapped. The
   text part is quoted-printable: decoding the two things that matter (soft line
   breaks and =XX escapes) is enough to search it honestly. */
function decodeQp(s) {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

let apiProc, db, mail;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (mail) await mail.close(); } catch {}
  try { if (db) await db.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });

  try {
    const staff = (await req('POST', '/api/auth/login', null, { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('An officer can sign in', !!staff);

    // =======================================================================
    section('1. The register arrives populated, and nothing is mapped for the council');
    // =======================================================================
    /* The division the whole design rests on. The REGISTER is a list of
       organisations that exist in NSW, with the numbers printed on their bills
       and on the side of their vans — safe to ship to every council because a
       row in it is invisible to every resident. A MAPPING is this council saying
       "a water main leak HERE is Sydney Water", which is a statement only
       somebody who knows the area can make. */
    const reg = (await req('GET', '/api/sr/authorities', staff)).body || [];
    ok('The register ships with the authorities a NSW council actually deals with',
      Array.isArray(reg) && reg.length >= 12, `${reg.length} in the register`);
    const byCode = new Map(reg.map((a) => [a.code, a]));
    for (const code of ['SYDNEYWATER', 'HUNTERWATER', 'AUSGRID', 'ENDEAVOUR', 'ESSENTIAL', 'TFNSW', 'NBNCO', 'EPA']) {
      ok(`…including ${code}`, byCode.has(code));
    }
    /* THE AFTER-HOURS NUMBER IS ITS OWN COLUMN, and the reason is not tidiness.
       A resident standing in front of a burst main at two in the morning needs
       the line that is answered now, and an app that prints a business-hours
       switchboard then has failed at the only moment it was needed. */
    const withAfterHours = reg.filter((a) => a.afterHoursPhone && a.afterHoursPhone !== a.phone);
    ok('Several carry a DIFFERENT after-hours number, which is the column that matters at 2am',
      withAfterHours.length >= 4, `${withAfterHours.length} with a distinct after-hours line`);
    ok('Every authority in the register can actually be reached somehow',
      reg.every((a) => a.phone || a.afterHoursPhone || a.website || a.reportUrl || a.email || a.code === 'RMS_TROLLEY'),
      reg.filter((a) => !a.phone && !a.afterHoursPhone && !a.website && !a.reportUrl && !a.email).map((a) => a.code).join(', ') || 'all reachable');

    /* THE THREE ELECTRICITY DISTRIBUTORS ARE ALL SEEDED ON. A council is in
       exactly one of them and there is no overlap, so two of the three are wrong
       for any given council — and this product cannot know which, because it has
       no boundary data and is not going to acquire any. Seeding all three and
       saying so is the honest version; the alternative is guessing. */
    ok('All three electricity distributors are in the register, because the product cannot know which one serves this council',
      ['AUSGRID', 'ENDEAVOUR', 'ESSENTIAL'].every((c) => byCode.get(c)?.isActive === true));

    // =======================================================================
    section('2. The mapping is what makes this work with no boundary data');
    // =======================================================================
    const powerType = (await db.query(
      `SELECT id::text AS id, name, is_public, show_as_referral FROM property.sr_request_type WHERE code='POWER_LINE'`)).rows[0];
    ok('The fallen power line is a type the council does NOT take online', powerType?.is_public === false);
    ok('…and the demo council has opted it into the resident list as a referral', powerType?.show_as_referral === true);
    const mapped = (await req('GET', `/api/sr/types/${powerType.id}/referrals`, staff)).body || [];
    ok('…pointed at all three distributors, each with the area it covers written out',
      mapped.length === 3 && mapped.every((m) => typeof m.appliesWhen === 'string' && m.appliesWhen.length > 20),
      mapped.map((m) => m.name).join(', '));
    /* THE CONDITION IS A SENTENCE AND NOT A RULE, and that is the better answer
       rather than a shortcut. Deciding "which distribution area is this street
       in" from a typed description would need boundary data this product does
       not have and would still be confidently wrong at the edges — and being
       confidently wrong here means somebody rings the wrong organisation about a
       live wire. A sentence the resident reads is what the customer service
       officer says on the phone today. */
    ok('…in a stated order, so the resident is not shown three organisations in whatever order the index felt like',
      mapped.map((m) => m.seq).join(',') === '1,2,3', mapped.map((m) => m.seq).join(','));

    // =======================================================================
    section('3. A resident FINDS the type, and is told who looks after it');
    // =======================================================================
    const regRes = await req('POST', '/api/portal/register', null,
      { email: 'referral.reporter@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Ray', lastName: 'Reporter' });
    const tok = regRes.body?.token;
    ok('A resident can sign in', !!tok, String(regRes.text).slice(0, 140));

    const cat = (await req('GET', '/api/portal/service-request-types', tok)).body || [];
    const refRow = cat.find((t) => String(t.id) === powerType.id);
    /* THE WHOLE POINT, in one assertion. Before this, a resident scrolling the
       list for a fallen power line found NOTHING and concluded the app was no
       use. */
    ok('The type the council does not take is now IN the resident catalogue', !!refRow, `${cat.length} rows`);
    ok('…marked as not lodgeable, so no client can open a form on it',
      refRow?.lodgeable === false && refRow?.isPublic !== true);
    ok('…carrying all three authorities and what each covers',
      Array.isArray(refRow?.referTo) && refRow.referTo.length === 3
      && refRow.referTo.every((a) => !!a.name && !!a.appliesWhen));
    ok('…and the lodgeable types still say they are lodgeable, so the flag is stated on both kinds',
      cat.filter((t) => t.lodgeable !== false).every((t) => t.lodgeable === true && t.isPublic === true));

    /* THE OTHER MAPPING, which proves the distinction the design rests on: the
       mapping is the KNOWLEDGE and the show flag is only PRESENTATION. Waterways
       Pollution is mapped to the EPA and deliberately not opted into the browse
       list, because the council handles the small end of pollution itself. */
    const waterPoll = (await db.query(
      `SELECT id::text AS id, show_as_referral FROM property.sr_request_type WHERE code='WATER_POLL'`)).rows[0];
    ok('Waterways pollution is mapped to the EPA but NOT shown in the list', waterPoll?.show_as_referral === false);
    ok('…so it is absent from the resident catalogue', !cat.some((t) => String(t.id) === waterPoll.id));

    // =======================================================================
    section('4. The authority a resident is handed is an ALLOW-LIST');
    // =======================================================================
    /* Two columns on the register must never reach a resident, and both are set
       on a row made here so this is a check about data that is really present
       rather than about an empty column.
     *
     * `notes` is written by officers for officers. `email` is the lodgement
     * mailbox an OFFICER refers through: handing one officer an address is a
     * different act from printing it in an app a hundred thousand residents
     * hold, because a mailbox used for correspondence between authorities is
     * monitored on that assumption. */
    await db.query(
      `UPDATE property.external_authority
          SET notes='Internal: ring their account manager Dave first, the published line is hopeless.',
              email='interauthority@ausgrid.invalid'
        WHERE code='AUSGRID'`);
    const resAuth = await req('GET', `/api/portal/service-request-types/${powerType.id}/authorities`, tok);
    ok('A resident can read who looks after it', resAuth.status < 300 && (resAuth.body || []).length === 3, `status ${resAuth.status}`);
    const authBlob = JSON.stringify(resAuth.body || []);
    ok('…and it carries no internal note', !/Dave|Internal:|"notes"/.test(authBlob));
    ok('…and no officers’ lodgement mailbox', !/interauthority|"email"/.test(authBlob));
    const ALLOWED = new Set(['id', 'code', 'name', 'responsibility', 'phone', 'afterHoursPhone', 'website', 'reportUrl', 'appliesWhen']);
    const extra = [...new Set((resAuth.body || []).flatMap((a) => Object.keys(a)))].filter((k) => !ALLOWED.has(k));
    ok('The projection is an allow-list, so a column added to the register next year cannot reach a resident',
      extra.length === 0, `unexpected: ${extra.join(', ')}`);
    /* The same answer in the catalogue list as on the per-type route. Two
       projections of the same thing is how one of them ends up wider. */
    const listBlob = JSON.stringify(refRow.referTo);
    ok('…and the catalogue list says exactly the same thing as the per-type route',
      !/Dave|interauthority|"notes"|"email"/.test(listBlob)
      && [...new Set(refRow.referTo.flatMap((a) => Object.keys(a)))].every((k) => ALLOWED.has(k)));

    // =======================================================================
    section('5. The confidential half of the catalogue stays unenumerable');
    // =======================================================================
    /* Opting one type into the resident list must not publish the rest. The
       non-public half also holds Asbestos Complaint, Illegal Building Work,
       Illegal Business and Dog Attack — publishing that list would tell anybody
       with an account what a council's confidential intake categories are. */
    const confidential = (await db.query(
      `SELECT id::text AS id, code, name FROM property.sr_request_type
        WHERE NOT is_public AND NOT show_as_referral AND is_active AND COALESCE(kind,'service')='service'`)).rows;
    ok('There are still confidential types the council has not opted in', confidential.length >= 5, `${confidential.length}`);
    ok('…and none of them is in the resident catalogue',
      !confidential.some((c) => cat.some((t) => String(t.id) === c.id)),
      confidential.filter((c) => cat.some((t) => String(t.id) === c.id)).map((c) => c.code).join(', ') || 'none leaked');
    const probe = await req('GET', `/api/portal/service-request-types/${confidential[0].id}/authorities`, tok);
    ok('…and asking this route for one of them is refused, rather than confirming the id exists',
      probe.status === 404, `status ${probe.status} for ${confidential[0].code}`);

    // =======================================================================
    section('6. The AI names the authority, and never loses the 000 sentence');
    // =======================================================================
    const ai = (await req('POST', '/api/portal/service-requests/ai-create', tok,
      { text: 'there is a fallen power line in my street and it is sparking' })).body;
    const ref = ai?.notLodgeableOnline;
    ok('A described power line is still named as the electrical service, not filed as a road defect',
      !ai?.typeId && /power line|electrical/i.test(ref?.typeName || ''),
      `type ${ai?.typeName} referral ${ref?.typeName}`);
    ok('…and now comes back with all three distributors rather than "phone the council"',
      Array.isArray(ref?.authorities) && ref.authorities.length === 3,
      `${(ref?.authorities || []).length} authorities`);
    /* THE REGRESSION THIS ASSERTION EXISTS FOR, written down because it happened.
     * The first version of the instruction builder read the hazard flag only on
     * the single-authority branch. A hazard type with three authorities — which
     * the fallen power line is, one per distributor — therefore LOST "call 000
     * first" at the exact moment the feature made the answer better. The urgent
     * half of a sentence must not be a property of whichever branch somebody
     * wrote first. */
    ok('…and still says to call 000 first, which is the half that must survive having three authorities rather than one',
      /000/.test(ref?.instructions || ''), JSON.stringify(ref?.instructions));
    ok('…and still tells them to phone somebody, because being named at is not an answer',
      /phone/i.test(ref?.instructions || '') && /\.$/.test(String(ref?.instructions || '').trim()),
      JSON.stringify(ref?.instructions));
    ok('…and the authorities in the AI answer carry no internal note or mailbox either',
      !/Dave|interauthority|"notes"|"email"/.test(JSON.stringify(ref?.authorities || [])));

    /* THE OTHER HALF OF "mapping is knowledge, the switch is presentation": a
       type that is NOT in the browse list still gets its authority named when a
       resident describes it. */
    const epa = (await req('POST', '/api/portal/service-requests/ai-create', tok,
      { text: 'there is an oil spill polluting the creek' })).body;
    ok('A type the council has not opted into the list still names its authority when described',
      !epa?.typeId && (epa?.notLodgeableOnline?.authorities || []).some((a) => /environment protection/i.test(a.name)),
      `${epa?.notLodgeableOnline?.typeName}: ${(epa?.notLodgeableOnline?.authorities || []).map((a) => a.name).join(', ')}`);

    /* THE CONTROL, and it is what makes the rest safe. A counter-only type with
       NO authority mapped must still get the honest old answer rather than an
       empty card. */
    const dog = (await req('POST', '/api/portal/service-requests/ai-create', tok, { text: 'a dog went for my child' })).body;
    const dogRef = dog?.notLodgeableOnline;
    ok('A counter-only type with no authority mapped still gets the honest "phone the council" answer',
      !dog?.typeId && /dog attack|menacing/i.test(dogRef?.typeName || '')
      && (dogRef?.authorities || []).length === 0 && /phone/i.test(dogRef?.instructions || ''),
      JSON.stringify(dogRef?.instructions));

    // =======================================================================
    section('7. A referral type cannot be a dead end');
    // =======================================================================
    const bare = confidential.find((c) => c.code === 'STORMWATER') || confidential[0];
    const refuse = await req('POST', `/api/sr/types/${bare.id}/show-as-referral`, staff, { show: true });
    ok('A type with no authority named cannot be shown to residents as a referral',
      refuse.status >= 400 && /no authority/i.test(JSON.stringify(refuse.body)), `status ${refuse.status}`);
    /* BOTH states are refused, and for opposite reasons. A PUBLIC type cannot
       also be a referral: the resident would meet two entries for the same
       thing, one opening a form and one saying the council does not take it. */
    const pub = (await db.query(
      `SELECT id::text AS id, name FROM property.sr_request_type WHERE is_public AND is_active LIMIT 1`)).rows[0];
    const auth1 = (await db.query(`SELECT id::text AS id FROM property.external_authority WHERE code='TFNSW'`)).rows[0];
    await req('POST', `/api/sr/types/${pub.id}/referrals`, staff, { authorities: [{ authorityId: auth1.id }] });
    const bothWays = await req('POST', `/api/sr/types/${pub.id}/show-as-referral`, staff, { show: true });
    ok('A type residents CAN lodge cannot also be shown as a referral',
      bothWays.status >= 400 && /lodge/i.test(JSON.stringify(bothWays.body)), `status ${bothWays.status}`);

    /* A SWITCHED-OFF authority is refused at mapping time rather than filtered
       out later. Filtering would mean an officer mapping Sydney Water to a type
       in a New England council, seeing it accepted, and nothing ever appearing
       in the app — the worst kind of configuration bug, because the screen
       agrees with them. */
    const syd = (await db.query(`SELECT id::text AS id FROM property.external_authority WHERE code='SYDNEYWATER'`)).rows[0];
    await req('POST', '/api/sr/authorities', staff, { id: syd.id, name: 'Sydney Water', phone: '13 20 92', isActive: false });
    const offMap = await req('POST', `/api/sr/types/${bare.id}/referrals`, staff, { authorities: [{ authorityId: syd.id }] });
    ok('Mapping a type to a switched-off authority is refused, not silently accepted and then invisible',
      offMap.status >= 400 && /switched off/i.test(JSON.stringify(offMap.body)), `status ${offMap.status}`);
    await req('POST', '/api/sr/authorities', staff, { id: syd.id, name: 'Sydney Water', phone: '13 20 92', isActive: true });

    /* AND THE WARNING THE SCREEN MUST GIVE. Switching Sydney Water off is what a
       council outside greater Sydney SHOULD do. If a referral type was pointed
       only at it, that correct action has just silently removed the answer a
       resident gets — the original complaint, back again, caused by doing the
       right thing. */
    await db.query(`UPDATE property.external_authority SET is_active=false WHERE code IN ('AUSGRID','ENDEAVOUR','ESSENTIAL')`);
    const silenced = (await req('GET', '/api/sr/authorities/silenced', staff)).body || [];
    ok('A referral type whose every authority has been switched off is REPORTED, not left to a complaint',
      silenced.some((t) => String(t.id) === powerType.id), JSON.stringify(silenced.map((t) => t.name)));
    const catSilenced = (await req('GET', '/api/portal/service-request-types', tok)).body || [];
    ok('…and it drops out of the resident list rather than opening to a blank answer',
      !catSilenced.some((t) => String(t.id) === powerType.id));
    await db.query(`UPDATE property.external_authority SET is_active=true WHERE code IN ('AUSGRID','ENDEAVOUR','ESSENTIAL')`);
    const catBack = (await req('GET', '/api/portal/service-request-types', tok)).body || [];
    ok('…and comes back when the right distributor is switched on again',
      catBack.some((t) => String(t.id) === powerType.id));

    // =======================================================================
    section('8. A referral is RECORDED. Nothing is sent, and nothing closes.');
    // =======================================================================
    const plainType = (await db.query(
      `SELECT t.id::text AS id FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active
          AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)
          AND COALESCE(t.location_mode,'optional') <> 'none' LIMIT 1`)).rows[0];
    const lodged = await req('POST', '/api/portal/service-requests', tok, {
      typeId: plainType.id, description: 'Water running down the gutter from a burst main.',
      location: 'Kentucky Street near the bridge', locationKind: 'address',
    });
    const reqId = lodged.body?.id;
    ok('A resident lodges an ordinary request', lodged.status < 300 && !!reqId, `status ${lodged.status}`);
    const before = (await req('GET', `/api/sr/requests/${reqId}`, staff)).body;
    ok('…which starts with no referral against it', before?.referral == null);

    const hunter = (await db.query(`SELECT id::text AS id FROM property.external_authority WHERE code='HUNTERWATER'`)).rows[0];
    const referred = await req('POST', `/api/sr/requests/${reqId}/refer`, staff, {
      authorityId: hunter.id, method: 'phoned', note: 'Hunter Water job 4471, attending Thursday.',
    });
    ok('An officer records the referral', referred.status < 300, `status ${referred.status} ${String(referred.text).slice(0, 200)}`);

    const after = (await req('GET', `/api/sr/requests/${reqId}`, staff)).body;
    ok('The request names where it went', /hunter water/i.test(after?.referral?.authority || ''), after?.referral?.authority);
    ok('…how the authority came to know', after?.referral?.method === 'phoned', after?.referral?.method);
    ok('…when', !!after?.referral?.referredAt);
    ok('…and who did it, because an officer picking this up in six months should not have to reconstruct it',
      !!after?.referral?.by, after?.referral?.by);

    /* NOT A STATUS CHANGE, and this is the assertion the feature exists to
     * protect. Whether a referred request is finished is the COUNCIL'S decision
     * and it differs by authority and by type: a pit lid referred to NBN Co is
     * often done, a burst main the council also has to barricade is not. The
     * council's own workflow owns closure, with its SLA clock, its finalisation
     * reasons and its resident notification, and a second route to closed that
     * skipped all of that is how a request ends up finalised with no reason and
     * no clock stopped. */
    ok('Referring does NOT close the request', after?.isFinal !== true && after?.statusId === before?.statusId,
      `${before?.status} → ${after?.status}`);
    ok('…and does not stop the clock', after?.finalisedDate == null);

    /* THE CLOSED LIST, AND WHAT IS NOT IN IT. Four values, every one a thing a
       PERSON did. There is deliberately no 'forwarded', 'transmitted' or 'sent',
       because nothing is. */
    const forwarded = await req('POST', `/api/sr/requests/${reqId}/refer`, staff,
      { authorityId: hunter.id, method: 'forwarded' });
    ok('There is no referral method meaning "forwarded", because nothing is forwarded',
      forwarded.status >= 400, `status ${forwarded.status}`);
    const chk = (await db.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname='service_request_referral_method_chk'`)).rows[0]?.def || '';
    ok('…and the database says so too, rather than only the service layer',
      /told_resident/.test(chk) && !/forward|transmit|'sent'/.test(chk), chk.slice(0, 160));

    /* WHAT HAS BEEN REFERRED WHERE, which is the number a council actually
       wants off this feature. Not "how many referrals" but "which organisation
       are we sending our residents to most", because that is the conversation to
       have with that organisation — and an authority with two hundred referrals
       and no service agreement is a gap worth naming. */
    const summary = (await req('GET', '/api/sr/authorities/summary', staff)).body || [];
    const hunterRow = summary.find((s) => /hunter water/i.test(s.name || ''));
    ok('The register reports which authorities the council is sending residents to',
      !!hunterRow && Number(hunterRow.referrals) === 1, JSON.stringify(summary.map((s) => [s.name, s.referrals])));
    ok('…broken down by how each one came to know, because "we rang them" and "we gave the resident the number" are not the same council',
      Number(hunterRow?.phoned) === 1 && Number(hunterRow?.emailed) === 0, JSON.stringify(hunterRow));
    ok('…and when it last happened', !!hunterRow?.lastReferredAt);

    const hist = (await req('GET', `/api/sr/requests/${reqId}/history`, staff)).body || [];
    ok('The referral is one line in the request history, with the authority and the method in words',
      hist.some((h) => /Referred to Hunter Water/.test(h.note || '') && /rang them/i.test(h.note || '')),
      JSON.stringify(hist.map((h) => h.note)));

    // =======================================================================
    section('9. The resident is told, and sees only what they should');
    // =======================================================================
    const mine = (await req('GET', `/api/portal/service-requests/${reqId}`, tok)).body;
    const timeline = JSON.stringify(mine);
    ok('The resident sees that it was referred, with the reference number the council was given',
      /Hunter Water/.test(timeline) && /4471/.test(timeline));
    /* The resident's copy is a visible comment rather than only a push
       notification, so what they were told survives after the notification is
       swiped away. */
    const shared = (await db.query(
      `SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1 AND NOT is_internal`, [reqId])).rows[0].n;
    ok('…as a note on their own request, not only as a notification they may have swiped away', shared >= 1, `${shared} shared note(s)`);
    ok('…and the resident is never handed the officers’ internal working with it',
      !/officerUserId|"officer"|referralMethod|"notes"/.test(timeline));

    /* AND THE OFFICER CAN CHOOSE NOT TO. Default is on, unlike an ordinary
       comment, because a referral the resident is never told about is a request
       that looks ignored — but a note that says "spoke to Dave, probably the
       neighbour's tap" is not for them. */
    const quiet = await req('POST', '/api/portal/service-requests', tok, {
      typeId: plainType.id, description: 'Second report, kept quiet.', location: 'Elsewhere', locationKind: 'address',
    });
    const quietId = quiet.body?.id;
    await req('POST', `/api/sr/requests/${quietId}/refer`, staff,
      { authorityId: hunter.id, method: 'told_resident', note: 'Internal only: spoke to Dave.', shareWithResident: false });
    const quietMine = JSON.stringify((await req('GET', `/api/portal/service-requests/${quietId}`, tok)).body);
    ok('An officer can record a referral without telling the resident, and then they are not told',
      !/spoke to Dave/.test(quietMine));
    const quietStaff = (await req('GET', `/api/sr/requests/${quietId}`, staff)).body;
    ok('…while the officer still sees it on the request', /spoke to Dave/.test(quietStaff?.referral?.note || ''));

    // =======================================================================
    section('10. Correcting a referral, which is the common mistake');
    // =======================================================================
    /* The commonest error is referring to the wrong one of three electricity
       distributors. The honest correction is to refer again, and the history has
       to keep the wrong turn rather than quietly replacing it: "it went to
       Ausgrid, then to Essential Energy" is a different story from "it went to
       Essential Energy", and the second loses something somebody should learn
       from. */
    const ess = (await db.query(`SELECT id::text AS id FROM property.external_authority WHERE code='ESSENTIAL'`)).rows[0];
    await req('POST', `/api/sr/requests/${reqId}/refer`, staff, { authorityId: ess.id, method: 'emailed' });
    const again = (await req('GET', `/api/sr/requests/${reqId}`, staff)).body;
    ok('Re-referring moves it to the new authority', /essential/i.test(again?.referral?.authority || ''), again?.referral?.authority);
    const hist2 = (await req('GET', `/api/sr/requests/${reqId}/history`, staff)).body || [];
    ok('…and the history keeps the wrong turn, naming what it was before',
      hist2.some((h) => /previously Hunter Water/i.test(h.note || '')),
      JSON.stringify(hist2.map((h) => h.note).filter((n) => /Referred/.test(n || ''))));

    const cleared = await req('POST', `/api/sr/requests/${reqId}/refer/clear`, staff);
    ok('A referral can be withdrawn', cleared.status < 300, `status ${cleared.status}`);
    const gone = (await req('GET', `/api/sr/requests/${reqId}`, staff)).body;
    ok('…and the request then carries none', gone?.referral == null);
    /* THE PAIRED CHECK. A referral is an authority AND a moment; one without the
       other is a half-written record, and the half that goes missing is always
       the date. */
    const pairRow = (await db.query(
      `SELECT referred_authority_id, referred_at FROM property.service_request WHERE id=$1`, [reqId])).rows[0];
    ok('…with the date cleared alongside the authority, which the schema insists on',
      pairRow.referred_authority_id === null && pairRow.referred_at === null);
    const halfWritten = await db.query(
      `UPDATE property.service_request SET referred_at=now() WHERE id=$1`, [reqId]).then(() => null).catch((e) => e);
    ok('…and the database refuses a date with no authority against it',
      !!halfWritten, halfWritten ? 'refused' : 'ACCEPTED A HALF-WRITTEN REFERRAL');

    const hist3 = (await req('GET', `/api/sr/requests/${reqId}/history`, staff)).body || [];
    ok('The withdrawal is in the history too, so the record does not simply forget',
      hist3.some((h) => /withdrawn/i.test(h.note || '')));

    // =======================================================================
    section('11. The register cannot lose the answer to "where did this go"');
    // =======================================================================
    /* Deleting an authority is refused for two different reasons, and they are
       not the same kind of thing. A MAPPING is configuration the council can
       unpick, so the refusal names the types. A REFERRAL is history: a request
       whose file says it went to Hunter Water on the 14th, and deleting the row
       behind that turns an answered question back into an open one. */
    await req('POST', `/api/sr/requests/${quietId}/refer`, staff, { authorityId: hunter.id, method: 'phoned' });
    const delReferred = await req('DELETE', `/api/sr/authorities/${hunter.id}`, staff);
    ok('An authority that something was referred to cannot be deleted',
      delReferred.status >= 400 && /Switch it off/i.test(JSON.stringify(delReferred.body)), `status ${delReferred.status}`);
    const delMapped = await req('DELETE', `/api/sr/authorities/${ess.id}`, staff);
    ok('…and one a request type is still pointed at is refused naming the types, which is a different problem',
      delMapped.status >= 400 && /request type/i.test(JSON.stringify(delMapped.body)), `status ${delMapped.status}`);

    /* A row with no way to reach the organisation is worse than no row, because
       the whole purpose is handing a resident a route. */
    const unreachable = await req('POST', '/api/sr/authorities', staff, { name: 'Nobody At All' });
    ok('An authority with no phone, website, reporting page or email is refused',
      unreachable.status >= 400 && /no way to reach/i.test(JSON.stringify(unreachable.body)), `status ${unreachable.status}`);

    const made = await req('POST', '/api/sr/authorities', staff,
      { name: 'Trolley Collection (Testing)', phone: '1800 000 000', responsibility: 'Abandoned trolleys.' });
    ok('…and one that can be reached is accepted, with a code derived from its name',
      made.status < 300 && /TROLLEY/.test(String(made.body?.code)), String(made.body?.code));
    const delFree = await req('DELETE', `/api/sr/authorities/${made.body?.id}`, staff);
    ok('…and an authority nothing points at can be removed', delFree.status < 300, `status ${delFree.status}`);

    // =======================================================================
    section('12. Only an administrator may change the register');
    // =======================================================================
    /* The register and the mappings are catalogue configuration: a front-line
       officer who may work requests must not be able to change the number a
       resident standing in front of a burst main is given, or point a type at
       the wrong water authority. READING it is not admin, because an officer
       referring a request needs the list to choose from, and RECORDING a
       referral is not admin either — the person who rang Essential Energy has to
       be able to write down that they rang Essential Energy. */
    const srcCtl = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'servicerequests', 'sr.controller.ts'), 'utf8');
    const line = (needle) => (srcCtl.split('\n').find((l) => l.includes(needle)) || '');
    ok('Saving an authority needs requests.admin', /requests\.admin/.test(line("@Post('authorities')")));
    ok('Deleting one needs requests.admin', /requests\.admin/.test(line("@Delete('authorities/:id')")));
    ok('Pointing a type at an authority needs requests.admin', /requests\.admin/.test(line("@Post('types/:id/referrals')")));
    ok('Showing a type to residents as a referral needs requests.admin', /requests\.admin/.test(line("@Post('types/:id/show-as-referral')")));
    ok('Reading the register does NOT, so an officer can refer a request',
      !/requests\.admin/.test(line("@Get('authorities')")));
    ok('Recording a referral does NOT, because it is a note about what a person did',
      !/requests\.admin/.test(line("@Post('requests/:id/refer')")));

    // =======================================================================
    section('13. The screens say the things that must be said');
    // =======================================================================
    /* Three sentences carry the whole safety argument of this feature, and all
       three are in front of the person about to act rather than in a document
       nobody opens. Asserted against the shipped source because a comment in a
       service file protects nobody. */
    const staffSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'OtherAuthorities.tsx'), 'utf8');
    ok('The refer dialog says, before the form, that this sends nothing',
      /This sends nothing/.test(staffSrc) && /no connection to any of these organisations/.test(staffSrc));
    ok('…and explains why there is no "forwarded" option, so an officer does not pick the nearest thing',
      /no "forwarded"/.test(staffSrc) && /still running in the morning/.test(staffSrc));
    ok('…and tells the council to check the numbers against the current bills',
      /against the current bills/.test(staffSrc));
    ok('The register screen reports the referral types a boundary change has silenced',
      /can no longer answer/.test(staffSrc));

    const cardSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'components', 'AuthorityCard.tsx'), 'utf8');
    ok('The resident card tells them nothing has been sent to the authority',
      /Nothing has been sent to them/.test(cardSrc));
    ok('…puts the after-hours number first, because that is the one that matters at 2am',
      /Urgent, any hour/.test(cardSrc) && cardSrc.indexOf('afterHoursPhone') < cardSrc.indexOf('{!!a.phone && !sameNumber'));
    ok('…and makes every number tappable, so nobody copies ten digits between two apps',
      /tel:\$\{dialable/.test(cardSrc));
    ok('…and shows the condition ABOVE the contact details, so a resident is not given a number and then told it may be the wrong one',
      cardSrc.indexOf('When this one applies') < cardSrc.indexOf('Urgent, any hour'));

    const lodgeSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens', 'NewServiceRequestScreen.tsx'), 'utf8');
    ok('The resident app marks a referral row in the type list, so a tap is never a surprise',
      /\(another authority\)/.test(lodgeSrc));
    ok('…and refuses to carry a referral type into the form, in both places that could',
      (lodgeSrc.match(/chosenReferral/g) || []).length >= 4);

    // =======================================================================
    section('14. Sending the request ON, and being the thing on the other end');
    // =======================================================================
    /* THE CLAIM THIS SECTION EXISTS TO TEST. Everything above records a referral
     * somebody made out of band. This is the council actually sending the
     * request to the authority, and the assertion that matters is not "the
     * service said it sent" but "the mail server received it, and here is what
     * was in it". So the suite becomes the mail server.
     *
     * Still no integration with anybody: what is being proved is that an email
     * composed from the request reached a mailbox, which is the mechanism a
     * council already uses for this every day. */
    mail = fakeMailServer();
    const mailPort = await mail.listen();
    /* WHICH AUTHORITIES CAN ACTUALLY BE EMAILED, read before anything is sent.
       A council that has pointed a request type at an authority with no address
       should learn that from the register screen rather than from an officer
       mid-job with a resident waiting, so the screen asks this and so does the
       send dialog, which offers only the ones that can be reached. */
    const sendableList = (await req('GET', '/api/sr/authorities/sendable', staff)).body || [];
    ok('The register says which authorities can be emailed a request',
      sendableList.length >= 12 && sendableList.every((s) => typeof s.canEmail === 'boolean'),
      `${sendableList.length} rows, ${sendableList.filter((s) => s.canEmail).length} with an address`);
    ok('…and counts the request types pointed at each, so a mapped one with no address is visible',
      sendableList.some((s) => Number(s.mappedTypes) > 0),
      JSON.stringify(sendableList.filter((s) => Number(s.mappedTypes) > 0).map((s) => [s.name, s.mappedTypes, s.canEmail])));

    const cfg = await req('PATCH', '/api/email/settings', staff, {
      enabled: true, provider: 'smtp', host: '127.0.0.1', port: mailPort, secure: false,
      fromName: 'Demo Council', fromEmail: 'requests@democouncil.example',
    });
    ok('The council\'s mail server is configured', cfg.status < 300, `status ${cfg.status} ${String(cfg.text).slice(0, 160)}`);
    await db.query(
      `UPDATE property.external_authority SET email='faults@hunterwater.invalid' WHERE code='HUNTERWATER'`);

    /* A request with a photograph and a named reporter, which is what makes the
       disclosure assertions below about real data rather than about absent
       columns. */
    const sendable = await req('POST', '/api/portal/service-requests', tok, {
      typeId: plainType.id, description: 'Water bubbling up through the footpath outside the shops.',
      location: 'Kentucky Street near the bridge', locationKind: 'address',
      images: [{ dataBase64: Buffer.from('fake-jpeg-bytes-for-the-referral-suite').toString('base64'), contentType: 'image/jpeg', filename: 'leak.jpg' }],
    });
    const sendReqId = sendable.body?.id;
    ok('A resident lodges a report with a photograph', sendable.status < 300 && !!sendReqId, `status ${sendable.status}`);
    const reporter = (await db.query(
      `SELECT cu.full_name AS name, COALESCE(cu.mobile, cu.phone) AS phone
         FROM property.service_request sr JOIN property.customer cu ON cu.id = sr.customer_id
        WHERE sr.id = $1`, [sendReqId])).rows[0];
    ok('…and the council knows who they are, so withholding it is a real choice', !!reporter?.name, reporter?.name);

    // ---- The preview, which is the email ---------------------------------
    /* THE PREVIEW IS COMPOSED BY THE SERVER AND IS THE STRING THAT GOES. The
       only moment a disclosure is visible before it becomes irreversible is that
       screen, so the thing an officer reads and the thing that is sent must be
       one string rather than two renderings of one intention. */
    const prev = (await req('POST', `/api/sr/requests/${sendReqId}/refer/preview`, staff,
      { authorityId: hunter.id })).body;
    ok('The preview names the authority and the mailbox it would go to',
      prev?.authority === 'Hunter Water' && prev?.to === 'faults@hunterwater.invalid', `${prev?.authority} / ${prev?.to}`);
    ok('…and carries what the authority needs to act: the reference, the kind of problem and where it is',
      /Our reference/.test(prev?.text || '') && /Kentucky Street/.test(prev?.text || ''),
      (String(prev?.text || '').match(/^(Our reference|Kind of problem|Location):.*$/gm) || []).join(' | '));
    /* EVERY LABEL HAS A SPACE AFTER IT, which sounds like nothing and is the
       difference between a readable email and "Kind of problem:Bees on Council
       Land". The pad width is fixed in the service and the longest label is
       sixteen characters, so this is the check that keeps the two in step when
       somebody adds a longer one. */
    ok('…laid out so every label has a space after it, whatever the longest one is',
      (String(prev?.text || '').match(/^[A-Z][a-z][^:\n]*:\S/gm) || []).length === 0,
      (String(prev?.text || '').match(/^[A-Z][a-z][^:\n]*:\S.*$/gm) || []).join(' | ') || 'all padded');
    /* THE DATE IS WRITTEN OUT RATHER THAN LEFT AS A TIMESTAMP, and it is checked
       because an empty "Reported:" line reads as a system that does not know
       when it received the report. Asserted on the year so the check does not
       break the day this runs in a different month. */
    ok('…and says when it was reported, written out as a person would read it',
      new RegExp(`Reported:\\s+\\d{1,2} \\w+ ${new Date().getFullYear()}`).test(prev?.text || ''),
      (String(prev?.text || '').match(/^Reported:.*$/m) || [])[0] || '(no Reported line)');
    /* THE DEFAULT IS THE WHOLE POINT. Nothing about the person unless somebody
       ticks it, and the withholding said out loud rather than the section simply
       left out: "withheld" is information the authority can act on, and an
       absent section reads as an oversight and invites a reply asking. */
    ok('…and by default says nothing about the person who reported it',
      !new RegExp(reporter.name, 'i').test(prev?.text || ''), 'reporter not named');
    ok('…while SAYING that it is withheld, so the authority knows not to ask',
      /Withheld/.test(prev?.text || ''));
    ok('…and tells them what to do if the asset is not theirs, which is the correction loop',
      /not yours/i.test(prev?.text || ''));
    ok('…and says plainly that the council cannot do the work itself',
      /not able to carry out the work/i.test(prev?.text || ''));
    ok('The photograph is attached by default, because the picture is usually the point of sending',
      (prev?.photos || []).length === 1 && prev.photos[0].selected === true);
    ok('…and nothing has been sent by asking for a preview',
      ((await req('GET', `/api/sr/requests/${sendReqId}/refer/sends`, staff)).body || []).length === 0
      && mail.received.every((m) => !/faults@hunterwater\.invalid/.test(m)));

    const named = (await req('POST', `/api/sr/requests/${sendReqId}/refer/preview`, staff,
      { authorityId: hunter.id, includeReporterName: true })).body;
    ok('Ticking the name puts it in the email, and only then',
      new RegExp(reporter.name, 'i').test(named?.text || ''));
    ok('…and the name alone does not drag the phone number in with it',
      !reporter.phone || !String(named?.text || '').includes(reporter.phone),
      `phone ${reporter.phone}`);

    // ---- The send --------------------------------------------------------
    const sent = await req('POST', `/api/sr/requests/${sendReqId}/refer/send`, staff,
      { authorityId: hunter.id, includeReporterName: true });
    ok('The request is sent on', sent.status < 300 && sent.body?.sent === true, `status ${sent.status} ${String(sent.text).slice(0, 200)}`);
    /* PICKED OUT BY RECIPIENT. The whole API is pointed at this one fake mailbox
       for the length of the suite, so a nightly sweep firing mid-run lands in it
       too; what is being asserted is what THE AUTHORITY was sent. */
    const authorityMail = () => mail.received.filter((m) => /faults@hunterwater\.invalid/.test(m));
    ok('…and the mail server really received one message for the authority',
      authorityMail().length === 1, `${authorityMail().length} of ${mail.received.length} received`);
    const msg = decodeQp(authorityMail()[0] || '');
    ok('…addressed to the authority\'s own mailbox', /faults@hunterwater\.invalid/.test(authorityMail()[0] || ''));
    ok('…carrying the description the resident wrote', /bubbling up through the footpath/i.test(msg));
    ok('…and the name, because this send disclosed it', new RegExp(reporter.name, 'i').test(msg));
    /* THE PHOTOGRAPH REALLY TRAVELLED. Asserted on the wire rather than on the
       count the service reported: an attachment that was counted and not encoded
       is exactly the bug the base64 note in EmailService.send is about. */
    ok('…with the photograph as a real attachment rather than a count of one',
      /Content-Disposition:\s*attachment/i.test(authorityMail()[0] || '')
      && /leak\.jpg/.test(authorityMail()[0] || ''));

    const sends = (await req('GET', `/api/sr/requests/${sendReqId}/refer/sends`, staff)).body || [];
    ok('The send is recorded against the request', sends.length === 1 && sends[0].outcome === 'sent', JSON.stringify(sends.map((s) => s.outcome)));
    ok('…holding the email verbatim, so what was disclosed can be read a year later rather than reconstructed',
      new RegExp(reporter.name, 'i').test(sends[0]?.bodyText || ''));
    /* WHAT WAS DISCLOSED, AS A FACT AND NOT AS PROSE. The question "which of our
       referrals named the reporter" has to be a query rather than a read of four
       hundred email bodies. */
    ok('…and recording which personal details went, as flags rather than only inside the text',
      sends[0]?.includedReporterName === true && sends[0]?.includedReporterContact === false
      && sends[0]?.includedIntakeAnswers === false);
    ok('…and how many photographs went', Number(sends[0]?.photoCount) === 1);

    const afterSend = (await req('GET', `/api/sr/requests/${sendReqId}`, staff)).body;
    /* THE FIFTH METHOD VALUE, and the only thing in the product that writes it. */
    ok('The request now says the SYSTEM emailed them, which is a different claim from "an officer emailed them"',
      afterSend?.referral?.method === 'system_emailed', afterSend?.referral?.method);
    ok('…and sending still does not close the request or stop the clock',
      afterSend?.isFinal !== true && afterSend?.finalisedDate == null, String(afterSend?.status));
    const sendHist = (await req('GET', `/api/sr/requests/${sendReqId}/history`, staff)).body || [];
    ok('The history line says where it went, how many photographs, and what was disclosed',
      sendHist.some((h) => /Sent to Hunter Water by email/.test(h.note || '') && /Reporter's details disclosed: their name/.test(h.note || '')),
      JSON.stringify(sendHist.map((h) => h.note)));

    // ---- The resident is told WHAT was shared ----------------------------
    const mineAfter = JSON.stringify((await req('GET', `/api/portal/service-requests/${sendReqId}`, tok)).body);
    ok('The resident is told it was sent on', /Hunter Water/.test(mineAfter) && /sent your report on/.test(mineAfter));
    /* NOT MERELY THAT SOMETHING WAS SHARED. "We referred it" leaves them
       wondering what the other organisation now knows about them, and the answer
       is a fact the council holds and they do not. */
    ok('…and told WHAT was shared, which is the fact only the council holds',
      /gave them their name|gave them your name|their name/i.test(mineAfter), 'disclosure named');
    ok('…and the resident is still never handed the officers\' internal working',
      !/includedReporterName|outcomeReason|"notes"/.test(mineAfter));

    // ---- A double press is not two reports -------------------------------
    /* A chase-up a fortnight later is a real thing a council does, so a second
       send is allowed. A second send four seconds later is a double-click, and
       the authority receiving two identical reports makes the council look like
       it is not reading its own screen. */
    const twice = await req('POST', `/api/sr/requests/${sendReqId}/refer/send`, staff,
      { authorityId: hunter.id, includeReporterName: true });
    ok('A second send is refused unless it is asked for, so a double press is not two reports',
      twice.status >= 400 && /already sent/i.test(JSON.stringify(twice.body)), `status ${twice.status}`);
    /* COUNTED BY RECIPIENT, not by everything the server happened to receive.
       This fake mailbox is the one the whole API is pointed at for the length of
       the suite, so a nightly sweep that fires mid-run — the permit expiry
       notice, say — lands in it too and has nothing to do with referrals. The
       assertion is about how many copies THE AUTHORITY got. */
    const toAuthority = () => authorityMail().length;
    ok('…and the mail server was not sent a second copy', toAuthority() === 1, `${toAuthority()} to the authority`);
    const chase = await req('POST', `/api/sr/requests/${sendReqId}/refer/send`, staff,
      { authorityId: hunter.id, resend: true });
    ok('…while a deliberate chase-up goes, and is recorded as a second send',
      chase.body?.sent === true && toAuthority() === 2
      && ((await req('GET', `/api/sr/requests/${sendReqId}/refer/sends`, staff)).body || []).length === 2,
      `${toAuthority()} to the authority`);
    /* AND THE SECOND SEND'S DISCLOSURE IS ITS OWN. The chase above did not tick
       the name, so its row must say so even though the first one did. This is
       the reason the record is a row per send rather than columns on the
       request. */
    const bothSends = (await req('GET', `/api/sr/requests/${sendReqId}/refer/sends`, staff)).body || [];
    ok('…with its own disclosure record, because what was shared differs from send to send',
      bothSends[0]?.includedReporterName === false && bothSends[1]?.includedReporterName === true,
      JSON.stringify(bothSends.map((s) => s.includedReporterName)));

    // ---- The five refusals -----------------------------------------------
    section('15. What the send refuses, and what it records when it cannot go');
    /* AN AUTHORITY WITH NO ADDRESS. A council that mapped a type to an authority
       it cannot email finds out here, with the alternative named, rather than
       being told "failed". */
    const noEmail = (await db.query(`SELECT id::text AS id FROM property.external_authority WHERE code='WATERNSW'`)).rows[0];
    const noAddr = await req('POST', `/api/sr/requests/${sendReqId}/refer/send`, staff, { authorityId: noEmail.id });
    ok('An authority with no email address is refused, naming what to do instead',
      noAddr.status >= 400 && /no email address/i.test(JSON.stringify(noAddr.body)) && /ring them/i.test(JSON.stringify(noAddr.body)),
      `status ${noAddr.status}`);

    /* THE VALUE THAT CANNOT BE TYPED. `system_emailed` asserts that an email
       really went, so the only thing entitled to assert it is the code that
       watched the mail server accept one. */
    const forged = await req('POST', `/api/sr/requests/${reqId}/refer`, staff,
      { authorityId: hunter.id, method: 'system_emailed' });
    ok('An officer cannot claim by hand that the system emailed them',
      forged.status >= 400 && /cannot be recorded by hand/i.test(JSON.stringify(forged.body)), `status ${forged.status}`);
    ok('…and is pointed at the button that would actually do it',
      /Send this request to them/i.test(JSON.stringify(forged.body)));

    /* A FAILED SEND IS RECORDED AND DOES NOT MARK THE REQUEST AS SENT. A council
       that believes it sent something it did not is in exactly the position this
       whole feature exists to avoid, so the attempt is kept and the request is
       left alone. */
    await mail.close(); mail = null;
    const failReq = await req('POST', '/api/portal/service-requests', tok, {
      typeId: plainType.id, description: 'A second leak, for the failure case.',
      location: 'Somewhere else', locationKind: 'address',
    });
    const failId = failReq.body?.id;
    const failed = await req('POST', `/api/sr/requests/${failId}/refer/send`, staff, { authorityId: hunter.id });
    ok('A send the mail server refuses comes back as a sentence rather than a stack trace',
      failed.status < 300 && failed.body?.sent === false && /could not be sent/i.test(failed.body?.message || ''),
      `status ${failed.status} ${String(failed.body?.message || '').slice(0, 120)}`);
    ok('…and tells the officer to ring them instead',
      /[Rr]ing them instead/.test(failed.body?.message || ''), failed.body?.message);
    const failSends = (await req('GET', `/api/sr/requests/${failId}/refer/sends`, staff)).body || [];
    ok('…the attempt is recorded, so an officer can see it was tried',
      failSends.length === 1 && failSends[0].outcome === 'failed', JSON.stringify(failSends.map((s) => s.outcome)));
    const failView = (await req('GET', `/api/sr/requests/${failId}`, staff)).body;
    ok('…and the request is NOT marked as sent on, because nothing reached them',
      failView?.referral == null, JSON.stringify(failView?.referral));
    const failMine = JSON.stringify((await req('GET', `/api/portal/service-requests/${failId}`, tok)).body);
    ok('…and the resident is not told something was sent when it was not',
      !/sent your report on/.test(failMine));

    // =======================================================================
    section('16. What the send screens say, and the one thing they must not');
    // =======================================================================
    const sendSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'OtherAuthorities.tsx'), 'utf8');
    ok('The send dialog says it is not an integration, before the form',
      /not<\/b> an integration/.test(sendSrc) || /not an integration/.test(sendSrc));
    ok('…says the personal details are all off by default and why',
      /All off by default/.test(sendSrc) && /is a disclosure/.test(sendSrc));
    ok('…warns that a photograph can show a person, a house or a number plate',
      /a person, a house or a number plate/.test(sendSrc));
    ok('…shows the email the server composed rather than one the browser assembled',
      /preview\.text/.test(sendSrc) && /srReferralPreview/.test(sendSrc));
    ok('The sends list shows the attempts that did NOT go, which are the ones an officer needs',
      /Deliberately not sent/.test(sendSrc) && /Failed to send/.test(sendSrc));
    ok('…and says on each row what was disclosed, rather than leaving it in the body',
      /was disclosed|were disclosed/.test(sendSrc));
    ok('The register screen warns that some mapped authorities cannot be emailed',
      /cannot be emailed a request/.test(sendSrc));

    const wsSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'ServiceRequestsWorkspace.tsx'), 'utf8');
    /* TWO BUTTONS, NOT ONE, and the words are the difference. Conflating
       "record that somebody rang them" with "send it to them" is how an officer
       comes to believe that recording a referral sent something. */
    ok('The request screen offers recording a referral and sending it on as two different buttons',
      /Refer to another authority…/.test(wsSrc) && /Send this request to them…/.test(wsSrc));

  } catch (e) {
    fail++;
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  }

  console.log(`\nOther authorities and referrals: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
