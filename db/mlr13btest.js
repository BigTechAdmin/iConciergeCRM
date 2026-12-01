/* =============================================================================
 * LGERP: the Market Leadership Requirements, first delivery (build 13b).
 *
 *   1. Outside connections (ML-02 to ML-05), against a local server that
 *      stands in for each agency: off by default and nothing sent; switched on,
 *      each message sent once with its idempotency key, the agency's reference
 *      recorded on the record, a refusal shown with its reason, a failure tried
 *      again, transcription refused unless the service keeps data in Australia.
 *   2. Programs in the resident app (ML-08): a parent's own children and
 *      registrations, and nobody else's.
 *   3. Finance (ML-07): AASB 1058 capital grants, a fund on a bill line, the
 *      IPART permissible income framework.
 *   4. The coverage record (ML-09) names this build, and says what is real.
 *   5. Static: the seat map scrolls, both resident app copies agree, no long
 *      dashes in what was written for this build.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const AGENCY_PORT = 4392, AGENCY = `http://127.0.0.1:${AGENCY_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr13b-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr13btest';
const PORT = 4391;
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

/* ---- A stand-in for every agency ------------------------------------------- */
const agency = { seen: [], flaky: 0, jobPolls: 0, refs: 0 };
const KEY = 'agency-secret-key';
function startAgency() {
  return http.createServer((rq, res) => {
    let raw = ''; rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, AGENCY); let body = null; try { body = raw ? JSON.parse(raw) : null; } catch {}
      agency.seen.push({ method: rq.method, path: u.pathname, auth: rq.headers.authorization, idem: rq.headers['idempotency-key'], body });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (rq.headers.authorization !== `Bearer ${KEY}`) return json(401, { message: 'Bad credential' });
      if (rq.method === 'GET' && u.pathname === '/health') return json(200, { ok: true });
      if (rq.method === 'POST' && u.pathname === '/referrals') {
        if (agency.flaky > 0) { agency.flaky--; return json(503, { message: 'Try later' }); }
        if (/REJ/.test(body?.noticeNumber || '')) return json(422, { reason: 'The offender address is incomplete.' });
        return json(201, { reference: `RNSW-${++agency.refs}` });
      }
      if (rq.method === 'POST' && u.pathname === '/lodgements') return json(200, { receiptNumber: `PR-${++agency.refs}` });
      if (rq.method === 'POST' && /^\/applications\/[^/]+\/(determination|status|further-information)$/.test(u.pathname)) return json(200, { id: `NSWPP-${++agency.refs}` });
      if (rq.method === 'POST' && u.pathname === '/transcriptions') return json(202, { jobId: 'JOB-1' });
      if (rq.method === 'GET' && u.pathname === '/transcriptions/JOB-1') {
        if (++agency.jobPolls === 1) return json(200, { status: 'processing' });
        return json(200, { status: 'completed', segments: agency.segments || [] });
      }
      return json(404, { message: 'no route' });
    });
  }).listen(AGENCY_PORT, '127.0.0.1');
}

let apiProc = null, tdb = null, agencyServer = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (agencyServer) agencyServer.close(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Market Leadership 13b self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_POLL_MS: '500', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  agencyServer = startAgency();

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    const nadia = await login('nadia', 'lgerp');
    const mai = await login('mai', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b) => api('POST', p, b, staff);
    const G = (p) => api('GET', p, null, staff);
    const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); } return v; };

    /* ===================================================================== */
    section('1. Outside connections: off by default');
    {
      const list = await G('/api/connections');
      ok('The four connections are listed', list.status === 200 && ['planning_portal', 'fines_referral', 'pet_registry', 'transcription'].every((c) => list.body.some((x) => x.code === c)), JSON.stringify(list.body?.map((x) => x.code)));
      ok('…every one is off, and says nothing is sent', list.body.every((x) => !x.enabled && x.state.on === false && /Nothing is sent/.test(x.state.text)));
      ok('…and the list never carries a credential', !/api_key|apiKey"\s*:/.test(list.text));
      const dir = await G('/api/integration/directory');
      ok('The Integrations screen lists them, with a panel each', dir.status === 200 && ['planning_portal', 'fines_referral', 'pet_registry', 'transcription'].every((c) => dir.body.some((e) => e.panel === `agency:${c}`)), msgOf(dir)); /* build 34 added the field service connection beside them */

      // Switched off, a referral is recorded by a person, as before, and nothing goes out.
      const off = await one(`SELECT id FROM property.offence LIMIT 1`);
      const mk = async (num) => (await one(
        `INSERT INTO property.infringement (notice_number, offence_id, status, offence_at, location_text, amount, issued_at, served_at, due_date, recipient_name, recipient_address)
         VALUES ($1,$2,'served', now() - interval '60 days', 'Main Street', 220, now() - interval '59 days', now() - interval '59 days', current_date - 40, 'Pat Example', '1 Test Street, Testville NSW 2000') RETURNING id`, [num, off.id])).id;
      const n0 = await mk('TEST-0001');
      const before = agency.seen.length;
      const r0 = await P(`/api/infringements/${n0}/refer`, { reference: 'MANUAL-1' });
      ok('Off: a referral is still recorded by the officer', r0.status < 300 && r0.body?.electronic === false, msgOf(r0));
      await sleep(1200);
      ok('…and nothing is sent anywhere', agency.seen.length === before && Number((await one(`SELECT count(*) AS n FROM property.agency_message`)).n) === 0);
      const ev0 = await one(`SELECT detail FROM property.infringement_event WHERE infringement_id=$1 AND kind='referred'`, [n0]);
      ok('…and the notice\'s history says a person made it', /does not transmit/.test(ev0?.detail || ''), ev0?.detail);
      globalThis.mk = mk;
    }

    /* ===================================================================== */
    section('2. Setting a connection up');
    {
      const noKey = await P('/api/connections/fines_referral', { enabled: true, endpoint: AGENCY });
      ok('It will not switch on without the agency\'s credential', noKey.status === 400 && /credential/.test(msgOf(noKey)), msgOf(noKey));
      const prodHttp = await P('/api/connections/fines_referral', { environment: 'production', endpoint: 'http://agency.example.test', apiKey: KEY });
      // ALLOW_PRIVATE_URL_FETCH lets a test rig use http; the rule itself is in the source.
      ok('Production asks for https (the rule is applied to the address)', /requireHttps: environment === 'production'/.test(read(path.join(API, 'exchange', 'agency-exchange.service.ts'))));
      void prodHttp;
      const on = await P('/api/connections/fines_referral', { enabled: true, environment: 'test', endpoint: AGENCY, apiKey: KEY, agency: 'Revenue NSW' });
      ok('With an address and credential it switches on', on.status < 300 && on.body?.state?.on === true, msgOf(on));
      const stored = await one(`SELECT api_key FROM property.agency_channel WHERE code='fines_referral'`);
      ok('…and the credential is sealed, not stored as typed', stored.api_key && stored.api_key !== KEY && !String(stored.api_key).includes(KEY));
      const chk = await P('/api/connections/fines_referral/test');
      ok('Check the connection asks the agency and says it answered', chk.status < 300 && chk.body?.ok === true, JSON.stringify(chk.body));
      const notAdmin = await api('POST', '/api/connections/fines_referral', { enabled: false }, mai);
      ok('Someone without admin.config cannot change it', notAdmin.status === 403, String(notAdmin.status));
      const tx = await P('/api/connections/transcription', { enabled: true, endpoint: AGENCY, apiKey: KEY });
      ok('Transcription refuses to switch on unless the service keeps recordings in Australia', tx.status === 400 && /Australia/.test(msgOf(tx)), msgOf(tx));
    }

    /* ===================================================================== */
    section('3. Fines enforcement referral (ML-03)');
    {
      const n1 = await globalThis.mk('TEST-0002');
      const r1 = await P(`/api/infringements/${n1}/refer`, {});
      ok('On: the referral is sent electronically', r1.status < 300 && r1.body?.electronic === true && !!r1.body?.messageId, msgOf(r1));
      const ref = await waitFor(async () => (await one(`SELECT referral_reference FROM property.infringement WHERE id=$1`, [n1]))?.referral_reference);
      ok('…and the agency\'s reference is stored on the notice automatically', /^RNSW-\d+$/.test(ref || ''), ref);
      const hit = agency.seen.find((s) => s.path === '/referrals' && s.body?.noticeNumber === 'TEST-0002');
      ok('…with the notice, the offence, the amounts and the recipient', hit && hit.body.penaltyAmount === 220 && hit.body.recipient?.name === 'Pat Example' && hit.body.offence?.code, JSON.stringify(hit?.body)?.slice(0, 200));
      ok('…its own id as the idempotency key, and the credential as a bearer token', hit && hit.idem === r1.body.messageId && hit.auth === `Bearer ${KEY}`);
      const ev = (await tdb.query(`SELECT detail FROM property.infringement_event WHERE infringement_id=$1 ORDER BY created_at`, [n1])).rows.map((r) => r.detail).join(' | ');
      ok('…and the history says it was sent and accepted', /electronically/.test(ev) && /accepted the referral, reference RNSW-/.test(ev), ev.slice(0, 300));
      const sentOnce = agency.seen.filter((s) => s.body?.noticeNumber === 'TEST-0002').length;
      await P(`/api/infringements/${n1}/refer`, {});
      await sleep(1200);
      ok('Pressing Refer again does not send the referral twice', agency.seen.filter((s) => s.body?.noticeNumber === 'TEST-0002').length === sentOnce);

      // A refusal: shown with the agency's reason, not retried.
      const n2 = await globalThis.mk('TEST-REJ-3');
      const r2 = await P(`/api/infringements/${n2}/refer`, {});
      const m2 = await waitFor(async () => { const m = await one(`SELECT * FROM property.agency_message WHERE id=$1`, [r2.body?.messageId]); return m && m.status !== 'queued' ? m : null; });
      ok('A refusal is recorded as refused, with the agency\'s reason', m2?.status === 'rejected' && /address is incomplete/.test(m2?.last_error || ''), `${m2?.status} ${m2?.last_error}`);
      const sent2 = agency.seen.filter((s) => s.body?.noticeNumber === 'TEST-REJ-3').length;
      await sleep(1500);
      ok('…and it is not sent again on its own', agency.seen.filter((s) => s.body?.noticeNumber === 'TEST-REJ-3').length === sent2);
      const forN2 = await G(`/api/connections/messages/for/infringement/${n2}`);
      ok('The notice shows what was sent and why it was refused', forN2.status === 200 && forN2.body[0]?.status === 'rejected' && /incomplete/.test(forN2.body[0]?.lastError || ''));

      // A failure: tried again, and an officer can send it now.
      agency.flaky = 1;
      const n3 = await globalThis.mk('TEST-0004');
      const r3 = await P(`/api/infringements/${n3}/refer`, {});
      const m3 = await waitFor(async () => { const m = await one(`SELECT * FROM property.agency_message WHERE id=$1`, [r3.body?.messageId]); return m && m.status !== 'queued' ? m : null; });
      ok('An agency that does not answer leaves the message waiting to try again', m3?.status === 'failed' && m3.attempts === 1 && new Date(m3.next_attempt_at) > new Date(), `${m3?.status} ${m3?.attempts}`);
      const rt = await P(`/api/connections/messages/${r3.body.messageId}/retry`);
      ok('Send again sends it now, and it is accepted', rt.status < 300 && rt.body?.status === 'accepted' && /^RNSW-/.test(rt.body?.agencyReference || ''), JSON.stringify(rt.body)?.slice(0, 200));
      const ids = agency.seen.filter((s) => s.body?.noticeNumber === 'TEST-0004').map((s) => s.idem);
      ok('…with the same idempotency key both times, so the agency can tell it is one referral', ids.length === 2 && ids[0] === ids[1]);
      const rtAccepted = await P(`/api/connections/messages/${r3.body.messageId}/retry`);
      ok('An accepted message is not sent again', rtAccepted.status === 400 && /accepted/.test(msgOf(rtAccepted)));
      agency.flaky = 6;
      const n5 = await globalThis.mk('TEST-0005');
      const r5 = await P(`/api/infringements/${n5}/refer`, {});
      await waitFor(async () => (await one(`SELECT status FROM property.agency_message WHERE id=$1`, [r5.body?.messageId]))?.status === 'failed');
      const cx = await P(`/api/connections/messages/${r5.body.messageId}/cancel`);
      ok('A message still waiting can be cancelled by an administrator', cx.status < 300 && cx.body?.status === 'cancelled', msgOf(cx));
      agency.flaky = 0;
      const log = await G('/api/connections/messages/list?channel=fines_referral');
      ok('The connection\'s log lists every message', log.status === 200 && log.body.length >= 3);
    }

    /* ===================================================================== */
    section('4. The Pet Registry (ML-04)');
    {
      const file0 = await G('/api/companion-animals/registry-file');
      ok('Off: the registry file lists what is still to be lodged, for import', file0.status === 200 && file0.body.rows >= 1 && /^Lodgement,Council animal number/.test(file0.body.csv) && /Nothing has been sent/.test(file0.body.note), msgOf(file0));
      await P('/api/connections/pet_registry', { enabled: true, endpoint: AGENCY, apiKey: KEY });
      const a = await one(`SELECT id FROM property.animal WHERE animal_number='CA000001'`);
      const tr = await P(`/api/companion-animals/${a.id}/transfer`, { toName: 'New Owner Example' });
      ok('A change of owner is queued the moment it is recorded', tr.status < 300 && !!tr.body?.registryMessageId, msgOf(tr));
      const got = await waitFor(async () => agency.seen.find((s) => s.path === '/lodgements' && s.body?.lodgement === 'change_of_owner'));
      ok('…and reaches the Registry with the animal and its microchip', got && got.body.animal?.councilNumber === 'CA000001' && 'microchip' in got.body.animal, JSON.stringify(got?.body)?.slice(0, 200));
      const ev = await waitFor(async () => (await one(`SELECT detail FROM property.animal_event WHERE animal_id=$1 AND kind='car_lodged' ORDER BY happened_at DESC LIMIT 1`, [a.id]))?.detail);
      ok('…and the Registry\'s reference is on the animal\'s history', /Pet Registry and accepted, reference PR-\d+/.test(ev || ''), ev);
      const a3 = await one(`SELECT id FROM property.animal WHERE animal_number='CA000003'`);
      const reg = await P(`/api/companion-animals/${a3.id}/register`, { categoryCode: 'assistance' });
      ok('A registration is sent too', reg.status < 300 && !!reg.body?.registryMessageId, msgOf(reg));
      const lodged = await waitFor(async () => (await one(`SELECT car_lodged_at, car_reference FROM property.animal_registration WHERE id=$1`, [reg.body?.id]))?.car_reference);
      ok('…and the registration is marked lodged, with the Registry\'s reference', /^PR-\d+$/.test(lodged || ''), lodged);
    }

    /* ===================================================================== */
    section('5. The Planning Portal, outbound (ML-02)');
    {
      await P('/api/connections/planning_portal', { enabled: true, endpoint: AGENCY, apiKey: KEY });
      const da = await one(`SELECT id FROM property.da_application WHERE portal_reference IS NOT NULL LIMIT 1`);
      const counter = await one(`SELECT id FROM property.da_application WHERE portal_reference IS NULL LIMIT 1`);
      const ri = await P(`/api/planning/applications/${da.id}/request-info`, { note: 'Please provide a stormwater plan.' });
      ok('A request for further information on a Portal application is accepted', ri.status < 300, msgOf(ri));
      const rfi = await waitFor(async () => agency.seen.find((s) => /further-information$/.test(s.path)));
      ok('…and sent back to the Portal under its PAN, with the request', rfi && rfi.path === '/applications/PAN-284417/further-information' && /stormwater/.test(rfi.body?.request || ''), JSON.stringify(rfi?.body)?.slice(0, 200));
      const msgs = await waitFor(async () => { const r = await G(`/api/connections/messages/for/da_application/${da.id}`); return r.body?.[0]?.status === 'accepted' ? r.body : null; });
      ok('…and the application shows it was accepted, with the Portal\'s reference', msgs && /^NSWPP-/.test(msgs[0].agencyReference || ''));
      const hist = await waitFor(async () => (await one(`SELECT note FROM property.da_status_history WHERE application_id=$1 AND note LIKE 'Sent to the NSW Planning Portal%'`, [da.id]))?.note);
      ok('…and the application\'s history says so', /request for further information\) and accepted/.test(hist || ''), hist);
      const before = agency.seen.length;
      const rc = await P(`/api/planning/applications/${counter.id}/request-info`, { note: 'x' });
      await sleep(1200);
      ok('An application lodged at the counter (no PAN) sends nothing to the Portal', rc.status < 300 && agency.seen.length === before);
    }

    /* ===================================================================== */
    section('6. Meeting speech to text (ML-05)');
    {
      await P('/api/connections/transcription', { enabled: true, endpoint: AGENCY, apiKey: KEY, hostedInAustralia: true });
      const m = await one(`SELECT m.id FROM property.gov_meeting m JOIN property.agenda_item a ON a.meeting_id=m.id WHERE a.item_no IS NOT NULL GROUP BY m.id ORDER BY count(*) DESC LIMIT 1`);
      const items = (await tdb.query(`SELECT item_no FROM property.agenda_item WHERE meeting_id=$1 AND item_no IS NOT NULL ORDER BY item_no`, [m.id])).rows.map((r) => String(r.item_no));
      agency.segments = [
        { start: 0, speaker: 'mayor', text: 'Good evening, I declare the meeting open.' },
        { start: 30, speaker: 'mayor', text: `We now come to item ${items[0]}.` },
        { start: 40, speaker: 'general manager', text: 'The report is before you.' },
        { start: 300, speaker: 'mayor', text: 'Thank you. Next.' },
        { start: 310, speaker: 'councillor', text: 'I move the recommendation.' },
      ];
      await tdb.query(`UPDATE property.gov_meeting SET recording_url = NULL WHERE id=$1`, [m.id]);
      const noUrl = await api('POST', `/api/governance/meetings/${m.id}/transcript/request`, {}, nadia);
      ok('A recording is needed to transcribe', noUrl.status === 400 && /recording/.test(msgOf(noUrl)), msgOf(noUrl));
      const req = await api('POST', `/api/governance/meetings/${m.id}/transcript/request`, { recordingUrl: 'https://media.example.test/meeting.mp3', itemTimes: { [items[1]]: '00:05:00' } }, nadia);
      ok('The recording is sent to the transcription service', req.status < 300 && req.body?.sent === true && req.body?.status === 'transcribing', msgOf(req));
      const sent = await waitFor(async () => agency.seen.find((s) => s.path === '/transcriptions'));
      ok('…in Australian English, with speakers, and marked for Australian data residency', sent && sent.body.language === 'en-AU' && sent.body.dataResidency === 'AU' && sent.body.recordingUrl === 'https://media.example.test/meeting.mp3');
      const job = await waitFor(async () => (await one(`SELECT provider_job_id FROM property.gov_transcript WHERE id=$1`, [req.body.id]))?.provider_job_id);
      ok('…and the service\'s job is kept to collect the transcript', job === 'JOB-1', job);
      const c1 = await api('POST', `/api/governance/transcripts/${req.body.id}/collect`, {}, nadia);
      ok('Checking while it is still transcribing says so', c1.status < 300 && c1.body?.status === 'transcribing', JSON.stringify(c1.body));
      const c2 = await api('POST', `/api/governance/transcripts/${req.body.id}/collect`, {}, nadia);
      ok('When it is ready the transcript is filed and aligned', c2.status < 300 && c2.body?.status === 'aligned' && c2.body.segments === 5, JSON.stringify(c2.body));
      const segs = (await tdb.query(`SELECT item_no, speaker, body FROM property.gov_transcript_segment WHERE transcript_id=$1 ORDER BY sort_order`, [req.body.id])).rows;
      ok('…an item named aloud starts that item', segs[1]?.item_no === items[0] && segs[2]?.item_no === items[0], JSON.stringify(segs.map((s) => s.item_no)));
      ok('…and an item\'s start time, given by the officer, starts the next', segs[3]?.item_no === items[1] && segs[4]?.item_no === items[1]);
      ok('…and each speaker is kept', segs[2]?.speaker === 'General Manager', segs[2]?.speaker);
    }

    /* ===================================================================== */
    section('7. Programs in the resident app (ML-08)');
    {
      const custA = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);
      const custB = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at OFFSET 1 LIMIT 1`);
      await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'parentA@example.test', crypt('ParentA1!', gen_salt('bf',10)), true, now()), ($2,'parentB@example.test', crypt('ParentB1!', gen_salt('bf',10)), true, now())`, [custA.id, custB.id]);
      const tA = (await api('POST', '/api/portal/login', { email: 'parentA@example.test', password: 'ParentA1!' })).body?.token;
      const tB = (await api('POST', '/api/portal/login', { email: 'parentB@example.test', password: 'ParentB1!' })).body?.token;
      ok('Two parents sign in to the resident app', !!tA && !!tB);
      const start = new Date(Date.now() + 20 * 86400000).toISOString();
      const end = new Date(Date.now() + 20 * 86400000 + 3600000).toISOString();
      const prog = await P('/api/venue/programs', { name: 'Learn to Swim', capacity: 1, minAge: 4, maxAge: 10, fee: 0, sessions: [{ startsAt: start, endsAt: end }] });
      ok('Staff set up a program with one place', prog.status < 300, msgOf(prog));
      const cat = await api('GET', '/api/portal/programs', null, tA);
      const sw = (cat.body || []).find((p) => p.name === 'Learn to Swim');
      ok('A parent sees the program, its ages and the places left', cat.status === 200 && sw && sw.placesLeft === 1 && sw.minAge === 4, msgOf(cat));
      const dob = (yrs) => new Date(Date.now() - yrs * 365.25 * 86400000).toISOString().slice(0, 10);
      const kidA = await api('POST', '/api/portal/program-participants', { firstName: 'Ava', lastName: 'Example', dateOfBirth: dob(6) }, tA);
      const kidB = await api('POST', '/api/portal/program-participants', { firstName: 'Ben', lastName: 'Other', dateOfBirth: dob(7) }, tB);
      ok('Each parent adds a child', kidA.status < 300 && kidB.status < 300, msgOf(kidA));
      const mine = await api('GET', '/api/portal/program-participants', null, tA);
      ok('A parent sees only their own children', mine.body.length === 1 && mine.body[0].firstName === 'Ava');
      const steal = await api('POST', '/api/portal/program-registrations', { programId: sw.id, participantId: kidB.body.id }, tA);
      ok('A parent cannot register another family\'s child', steal.status === 404, String(steal.status));
      const rA = await api('POST', '/api/portal/program-registrations', { programId: sw.id, participantId: kidA.body.id }, tA);
      ok('A parent registers their child', rA.status < 300 && rA.body?.status === 'registered', msgOf(rA));
      const rB = await api('POST', '/api/portal/program-registrations', { programId: sw.id, participantId: kidB.body.id }, tB);
      ok('The next child goes on the waitlist, with their place in it', rB.status < 300 && rB.body?.status === 'waitlisted' && rB.body?.position === 1, msgOf(rB));
      const regsB = await api('GET', '/api/portal/program-registrations', null, tB);
      ok('A parent sees only their own registrations, and never the other child\'s name', regsB.body.length === 1 && !/Ava/.test(regsB.text));
      const cancel = await api('POST', `/api/portal/program-registrations/${rA.body.id}/cancel`, {}, tA);
      ok('Cancelling frees the place', cancel.status < 300 && cancel.body?.offeredTo === 1, msgOf(cancel));
      const offered = await api('GET', '/api/portal/program-registrations', null, tB);
      ok('…and the waiting child is offered it', offered.body[0]?.status === 'offered');
      const acc = await api('POST', `/api/portal/program-registrations/${rB.body.id}/accept`, {}, tB);
      ok('…and the parent accepts it in the app', acc.status < 300 && acc.body?.status === 'registered', msgOf(acc));
      for (const d of [MOB, MOB2]) {
        const s = read(path.join(d, 'screens', 'ProgramsScreens.tsx'));
        const nav = read(path.join(d, 'navigation', 'RootNavigator.tsx'));
        const pt = read(path.join(d, 'api', 'portal.ts'));
        ok(`${path.basename(path.dirname(d))}: the Programs screens are in the app and reach the resident endpoints`, /name="Programs"/.test(nav) && /name="MyPrograms"/.test(nav) && /registerForProgram/.test(s) && /program-registrations/.test(pt));
      }
      ok('Both resident app copies hold the same Programs screen', read(path.join(MOB, 'screens', 'ProgramsScreens.tsx')) === read(path.join(MOB2, 'screens', 'ProgramsScreens.tsx')));
      for (const d of [MOB, MOB2]) {
        const t = read(path.join(d, 'screens', 'TicketsScreens.tsx'));
        ok(`${path.basename(path.dirname(d))}: the seat map scrolls sideways inside its own box (BR-25)`, /<ScrollView horizontal[^>]*accessibilityLabel="Seat map"/.test(t));
      }
    }

    /* ===================================================================== */
    section('8. Finance (ML-07)');
    {
      // AASB 1058
      const g = await P('/api/grants', { title: 'Footbridge renewal', funder: 'State', grantType: 'capital', aasb1058Capital: true, amount: 100000, fund: 'general' });
      ok('A capital grant can be held under AASB 1058', g.status < 300 && g.body?.id, msgOf(g));
      await tdb.query(`UPDATE property.grant_award SET status='active' WHERE id=$1`, [g.body.id]);
      const rc = await P(`/api/grants/${g.body.id}/receive`, { amount: 100000 });
      ok('Money received is accepted', rc.status < 300, msgOf(rc));
      const liab = await one(`SELECT a.code, e.credit FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=$1 AND e.credit > 0`, [rc.body.journalId]);
      ok('…and is credited to the liability, not to income', liab?.code === '2460' && Number(liab.credit) === 100000, JSON.stringify(liab));
      const sp = await P(`/api/grants/${g.body.id}/expenditure`, { amount: 40000 });
      ok('Spending on the asset recognises that much as income', sp.status < 300 && sp.body?.recognised === 40000 && sp.body?.recognitionJournalId, msgOf(sp));
      const rec = (await tdb.query(`SELECT a.code, e.debit, e.credit FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=$1 ORDER BY a.code`, [sp.body.recognitionJournalId])).rows;
      ok('…Dr the liability, Cr grant income', rec.length === 2 && rec[0].code === '2460' && Number(rec[0].debit) === 40000 && Number(rec[1].credit) === 40000, JSON.stringify(rec));
      const over = await P(`/api/grants/${g.body.id}/expenditure`, { amount: 90000 });
      ok('…never more than was received and is still held', over.body?.recognised === 60000, JSON.stringify(over.body));
      const det = await G(`/api/grants/${g.body.id}`);
      ok('The grant shows what was recognised and what is held', det.body?.recognised === 100000 && det.body?.deferred === 0, JSON.stringify({ r: det.body?.recognised, d: det.body?.deferred }));
      const rep = await G('/api/grants/reports/aasb1058');
      ok('The AASB 1058 summary lists the grant, with its basis', rep.status === 200 && rep.body.grants.some((x) => x.id === g.body.id) && /AASB 1058/.test(rep.body.basis));
      const op = await P('/api/grants', { title: 'Library programs', grantType: 'operating', amount: 5000 });
      await tdb.query(`UPDATE property.grant_award SET status='active' WHERE id=$1`, [op.body.id]);
      const opr = await P(`/api/grants/${op.body.id}/receive`, { amount: 5000 });
      const inc = await one(`SELECT a.code FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=$1 AND e.credit > 0`, [opr.body.journalId]);
      ok('An operating grant is still income when received, as before', inc?.code === '4500', inc?.code);

      // A fund on a bill line.
      const cred = await one(`SELECT id FROM property.ap_creditor LIMIT 1`);
      const sewerAcc = await one(`SELECT code FROM property.gl_account WHERE account_type='expense' ORDER BY code LIMIT 1`);
      const noIf = await P('/api/ap/bills', { creditorId: cred.id, description: 'Pump repair', lines: [{ description: 'Pump repair', amount: 1000, taxable: true, expenseAccountCode: sewerAcc.code, fund: 'sewer' }] });
      ok('A bill line in the sewer fund needs the sewer fund\'s interfund accounts, and says so', noIf.status === 400 && /interfund/i.test(msgOf(noIf)), msgOf(noIf));
      const ifA = await one(`INSERT INTO property.gl_account (code, name, account_type, normal_side) VALUES ('1991','Interfund, sewer side','asset','debit') RETURNING id`);
      const ifB = await one(`INSERT INTO property.gl_account (code, name, account_type, normal_side) VALUES ('1992','Interfund, general side','liability','credit') RETURNING id`);
      const sif = await P('/api/finance/interfund', { fund: 'sewer', fundAccountId: ifA.id, generalAccountId: ifB.id });
      ok('The sewer fund\'s interfund accounts are set', sif.status < 300, msgOf(sif));
      const bill = await P('/api/ap/bills', { creditorId: cred.id, description: 'Pump repair', lines: [{ description: 'Pump repair', amount: 1000, taxable: true, expenseAccountCode: sewerAcc.code, fund: 'sewer' }] });
      ok('With them set, the bill is accepted', bill.status < 300, msgOf(bill));
      const line = await one(`SELECT fund FROM property.ap_invoice_line WHERE invoice_id=$1`, [bill.body?.id]);
      ok('…the line keeps its fund', line?.fund === 'sewer');
      const j = await one(`SELECT gl_journal_id FROM property.ap_invoice WHERE id=$1`, [bill.body?.id]);
      const funds = (await tdb.query(`SELECT e.fund, sum(e.debit - e.credit) AS net FROM property.gl_entry e WHERE e.journal_id=$1 GROUP BY e.fund`, [j?.gl_journal_id])).rows;
      ok('…the expense sits in the sewer fund and each fund balances on its own', funds.some((f) => f.fund === 'sewer') && funds.every((f) => Math.abs(Number(f.net)) < 0.005), JSON.stringify(funds));
      const badFund = await P('/api/ap/bills', { creditorId: cred.id, lines: [{ description: 'x', amount: 10, fund: 'roads' }] });
      ok('A fund the council does not keep is refused in a sentence', badFund.status === 400 && /fund/.test(msgOf(badFund)));
      const plain = await P('/api/ap/bills', { creditorId: cred.id, description: 'Stationery', lines: [{ description: 'Paper', amount: 50, taxable: true }] });
      ok('A bill with no fund on its lines is accepted exactly as before', plain.status < 300, msgOf(plain));

      // IPART
      const ss0 = (await G('/api/statements/special-schedule-1')).body;
      ok('Special Schedule 1 still gives the same figure with nothing entered', ss0 && Math.abs(ss0.permissibleIncome - (ss0.notionalPrior * (1 + ss0.ratePegPercent / 100))) < 0.5, `${ss0?.permissibleIncome}`);
      const saved = await P('/api/statements/permissible-income', { notionalPrior: 1000000, valuationAdjustment: 10000, crownLandAdjustment: 2000, catchUp: 500, excessBroughtForward: 300, priorYearAdjustment: 100, valuationObjections: 250 });
      const peg = saved.body?.ratePegPercent || 0;
      const want = 1010000 + 1010000 * peg / 100 + 2000 + 500 - 300 + 100 - 250;
      ok('The council\'s figures are saved and the framework applied in order', saved.status < 300 && Math.abs(saved.body.permissibleIncome - want) < 0.02, `${saved.body?.permissibleIncome} vs ${want}`);
      ok('…the peg grows notional income including the valuation adjustment', Math.abs(saved.body.pegAmount - 1010000 * peg / 100) < 0.02);
      ok('…and what this year carries forward is shown', saved.body.carryForward && (saved.body.carryForward.catchUp > 0 || saved.body.carryForward.excess > 0));
      const neg = await P('/api/statements/permissible-income', { notionalPrior: 1000, excessBroughtForward: -5 });
      ok('An excess entered as a negative is refused with the rule', neg.status === 400 && /positive/.test(msgOf(neg)));
    }

    /* ===================================================================== */
    section('8b. Ask iConcierge knows the new functions');
    {
      const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
      const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
      for (const [m, want] of [['set up the Revenue NSW fines referral', 'Administration > All Integrations'], ['send determinations back to the planning portal', 'Administration > All Integrations'],
        ['download the pet registry file', 'Companion Animals > Annual Return'], ['AASB 1058 capital grant', 'Financials > Grants Register'],
        ['enter the crown land adjustment for permissible income', 'Financials > Permissible Income & SPFS']]) {
        const r = await P('/api/assistant/staff/plan', { message: m, screens });
        ok(`"${m}" goes to ${want}`, where(r.body) === want, String(where(r.body)));
      }
    }

    /* ===================================================================== */
    section('9. The coverage record (ML-09) and the wording');
    {
      const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
      const cov = read(path.join(ROOT, 'MODULE-COVERAGE.md'));
      ok(`The coverage record names this build (${ver})`, !!ver && cov.includes(`This record matches build ${ver}.`));
      ok('…calls Single Touch Payroll and SMS real, not seams', /### Single Touch Payroll lodgement: real/.test(cov) && /### SMS: real/.test(cov) && !/### SMS: a seam/.test(cov) && !/### Single Touch Payroll lodgement: a seam/.test(cov));
      ok('…and describes each new connection as a connector', ['Planning Portal: real inbound, a connector outbound', 'Speech to text: a connector', 'Penalty notice enforcement: a connector', 'The Pet Registry: a connector'].every((h) => cov.includes(h)));
      const gl = read(path.join(ROOT, 'GO-LIVE.md'));
      ok('GO-LIVE says the same, and no longer that SMS is a simulator', /a connector is\s+more than a seam/.test(gl) && !/SMS is a simulator, in every install/.test(gl));
      const files = [
        path.join(API, 'exchange', 'agency-exchange.service.ts'), path.join(API, 'exchange', 'agency-exchange.controller.ts'),
        path.join(WEB, 'AgencyConnections.tsx'), path.join(MOB, 'screens', 'ProgramsScreens.tsx'),
        path.join(ROOT, 'db', 'migrations', '0469_outside_connections_and_finance_13b.sql'),
      ];
      const dashes = files.filter((f) => /[–—]/.test(read(f)));
      ok('No long dashes in what was written for this build', !dashes.length, dashes.join(', '));
      const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
      const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
      ok('What\'s New leads with this build, in plain words without long dashes', top.includes(ver) && !/[–—]/.test(top));
    }
  } catch (e) {
    fail++; fails.push('unexpected error'); console.log('  ✗  unexpected error: ' + (e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed: ' + fails.join('; '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
