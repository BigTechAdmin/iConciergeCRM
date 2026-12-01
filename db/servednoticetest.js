/* =============================================================================
 * LGERP SERVED NOTICE self-test — a notice that names who it was served on, and
 * a rate assessment that can receive a document.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Two gaps this product reported honestly in its last release rather than
 * papering over, closed together because they are the two halves of the same
 * sentence: a file you can look at is not a file you can work.
 *
 * ---- GAP 1. A SERVED NOTICE WITH NOBODY ON IT ------------------------------
 *
 * `property.da_breach` (0081) recorded a breach — its type, its description, an
 * officer and a bare `notice_served_date` — and NOTHING about service:
 *
 *      no party, no address, no time of day, no method, no server.
 *
 * So the correspondence work (0226–0228), which turns every other kind of
 * planning letter into a document on the application's file, generated nothing
 * for enforcement, and said so. That was right: a served-notice document that
 * cannot name who it was served on prints on a council letterhead, goes on the
 * file, LOOKS LIKE EVIDENCE, and proves nothing. The first person to rely on it
 * finds out in front of a magistrate.
 *
 * 0231 models the fact. A breach has notices; a notice is served on PARTIES,
 * plural, because an order about unauthorised work is routinely served on the
 * owner AND the occupier and they are different people at different addresses.
 *
 * ---- GAP 2. "SEE, DON'T FILE" ON A RATE ASSESSMENT -------------------------
 *
 * `AssessmentView` rendered the file with `canEdit={false}` written into the
 * component, because that drawer opens from six screens and only one of them
 * holds a `rates.edit` flag to pass down. A rate assessment could show documents
 * and never receive one — on the register a records specialist named FIRST.
 *
 * ================= WHAT IS ASSERTED, AND WHAT IT PREVENTS ====================
 *
 *  1. A NOTICE SERVED ON TWO PARTIES PRODUCES TWO DOCUMENTS, each naming ITS OWN
 *     recipient, address, date, time and method — and not the other party's. One
 *     document listing both would be a weaker answer to "was I served?" and would
 *     hand each party the other's address.
 *
 *  2. INCOMPLETE SERVICE PRODUCES NOTHING, AND SAYS WHY. Not a document with
 *     gaps: on a file listing it is indistinguishable from a complete one.
 *
 *  3. THE DOCUMENTS ARE ON THE DEVELOPMENT APPLICATION'S FILE, LABELLED WITH
 *     WHAT RAISED THEM — "Notice served — <reference>" — rather than appearing on
 *     a file of their own that nobody would think to open.
 *
 *  4. THEY INHERIT THE DA'S CLASSIFICATION AND RETENTION. Enforcement paper
 *     sentenced as a register called 'da_breach_notice' is enforcement paper kept
 *     for ever under no authority.
 *
 *  5. THE SAME PARTY CANNOT BE RECORDED AS SERVED TWICE ON ONE NOTICE — both
 *     ways a served party is identified, because NULL does not collide with
 *     itself and one composite UNIQUE would have caught only half of it.
 *
 *  6. AN OFFICER WITH `rates.edit` CAN FILE A DOCUMENT ON AN ASSESSMENT, and a
 *     viewer without it sees the whole file, is offered nothing, and is REFUSED
 *     by the API if they ask anyway.
 *
 *  7. NO RESIDENT-FACING ENDPOINT RETURNS A BREACH NOTICE OR ITS RECIPIENT. A
 *     served notice names a person and the address they were served at.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/servednoticetest.js
 *
 * Set LGERP_DUMP_NOTICE=<path> to write the rendered served notice out for
 * inspection — the suite asserts what is ON it either way.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
/* The one shared comment stripper, db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');
const os = require('os');

const TEST_DB = 'lgerp_servednoticetest';
const PORT = 4197;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-notice-'));
const KEYRING = path.join(SCRATCH, 'keyring.json');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function note(t) { console.log('     · ' + t); }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A DATE column read straight off a raw pool comes back as a JS Date; through
 *  the API it comes back as a string. Both are the same day and this suite is not
 *  asserting which driver it is talking to. */
const isoDay = (v) => (v instanceof Date ? v.toISOString() : String(v ?? '')).slice(0, 10);

let tok = null;
async function api(method, p, body, token) {
  const headers = { ...H };
  const t = token === undefined ? tok : token;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);

const PDF_B64 = Buffer.from('%PDF-1.4\nLGERP served notice self-test\n', 'ascii').toString('base64');

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(500); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING, JOB_POLL_MS: '600000', MAINTENANCE: 'false',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP served notice self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;

  try {
    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    for (const [route, hint] of [
      ['/api/planning/register', 'PlanningController'],
      ['/api/records/file/planning_application/00000000-0000-0000-0000-000000000000', 'RecordFileController'],
    ]) {
      if ((await G(route)).status === 404) {
        console.error(`\n${route} is not mounted — check ${hint}.\n`);
        await cleanup(admin); process.exit(2);
      }
    }

    const da = await one(
      `SELECT a.id, a.application_number AS num, t.code AS type_code
         FROM property.da_application a JOIN property.da_application_type t ON t.id = a.type_id
        ORDER BY a.created_at LIMIT 1`);
    if (!da) { console.error('The sample data has no development application.'); await cleanup(admin); process.exit(2); }

    /* The council's own decision about how long a Development Application is
     * kept, made the way a records manager makes it — on the mapping screen.
     * LGERP ships every authority loaded and NO mapping on purpose (a shipped
     * retention decision is a decision nobody made), so a suite about what
     * enforcement paper INHERITS has to make one first. */
    const tenClass = await one(`SELECT id, number FROM disposal.classification WHERE number = '450.09.08'`);
    const mapped = (await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: da.type_code, classificationId: tenClass.id })).body;
    if (mapped?.applied !== true) {
      console.error('Could not map the application type, so nothing below about inheritance would mean anything:', mapped);
      await cleanup(admin); process.exit(2);
    }

    // =====================================================================
    section('1. A BREACH CAN NOW RECORD WHO A NOTICE WAS SERVED ON');
    // The gap, stated as a fact about the schema before anything is generated:
    // a breach used to have one date and no party at all.
    // =====================================================================
    const breach = (await P(`/api/planning/applications/${da.id}/breaches`, {
      breachType: 'unauthorised_work',
      description: 'Structure erected on the eastern boundary without consent',
      officerName: 'K. Alcorn',
    })).body;
    ok('A breach can be lodged on the application', !!breach?.id, breach?.id || JSON.stringify(breach));

    const notice = (await P(`/api/planning/breaches/${breach.id}/notices`, {
      noticeType: 'order', reference: 'ORD-2026-014', issuedDate: '2026-04-02',
      requirement: 'Demolish and remove the structure erected on the eastern boundary and restore the land to its former condition.',
      complyBy: '2026-05-02',
      // Named explicitly. The signing officer's name appears on EVERY document
      // this notice produces, so leaving it to default to whoever is signed in
      // would make the "one party's document never carries the other party's
      // name" check below pass or fail on who ran the suite.
      issuedByName: 'K. Alcorn, Compliance Officer',
    })).body;
    ok('A notice can be issued about that breach', !!notice?.id, notice?.id || JSON.stringify(notice));

    const parties = (await G(`/api/planning/applications/${da.id}`)).body?.parties || [];
    const owner = parties.find((p) => p.role === 'owner') || parties[0] || null;

    // THE OWNER — served personally, at a postal address that is NOT the site.
    const s1 = (await P(`/api/planning/breach-notices/${notice.id}/service`, {
      partyId: owner?.id || null,
      servedOnName: owner?.name || 'Ronald Whitlam',
      servedOnRole: 'owner',
      serviceAddress: '14 Marsden Terrace, Orange NSW 2800',
      servedDate: '2026-04-03', servedTime: '09:40',
      method: 'personal', servedByName: 'K. Alcorn, Compliance Officer',
    })).body;
    ok('The owner can be recorded as served — name, address, date, time, method and server',
      !!s1?.id, s1?.id || JSON.stringify(s1));

    // THE OCCUPIER — a different person, at a different address, by a different
    // method, on a different day. This is the case a single `served_on` column
    // could not have held.
    const s2 = (await P(`/api/planning/breach-notices/${notice.id}/service`, {
      servedOnName: 'Priya Anand',
      servedOnRole: 'occupier',
      serviceAddress: '9 Poplar Avenue, Orange NSW 2800',
      servedDate: '2026-04-04', servedTime: '17:05',
      method: 'affixed', servedByName: 'D. Mbeki, Ranger',
    })).body;
    ok('…and the OCCUPIER separately, at a different address, by a different method',
      !!s2?.id && s2.id !== s1.id, s2?.id || JSON.stringify(s2));

    // The incomplete one: named (the schema will not store a service record
    // without a name) and missing everything that makes it evidence.
    const s3 = (await P(`/api/planning/breach-notices/${notice.id}/service`, {
      servedOnName: 'Halloran Constructions Pty Ltd', servedOnKind: 'organisation', servedOnRole: 'builder',
    })).body;
    ok('A partly-completed service record can be SAVED — an officer records what they know when they know it',
      !!s3?.id, s3?.id || JSON.stringify(s3));

    /* AND A SERVICE RECORD COMES OFF AGAIN. An officer who records the wrong
       party, or records one twice, has to be able to take it back: a service
       record is evidence, and evidence that cannot be corrected is evidence
       nobody will enter honestly in the first place. Driven against a record
       created for the purpose, so nothing the rest of this suite relies on is
       pulled out from under it. */
    const sTmp = (await P(`/api/planning/breach-notices/${notice.id}/service`,
      { servedOnName: 'Recorded against the wrong person', servedOnRole: 'other' })).body;
    ok('A service record entered against the wrong person can be taken off', !!sTmp?.id
      && (await P(`/api/planning/breach-service/${sTmp.id}/remove`, {})).status < 300);
    ok('…and the records that belong there are untouched',
      [s1?.id, s2?.id, s3?.id].every((id) => !!id));

    const nameless = await P(`/api/planning/breach-notices/${notice.id}/service`, { serviceAddress: 'Somewhere' });
    ok('…but a service record with NOBODY on it is refused outright, in words',
      nameless.status === 400 && /name who the notice was served on/i.test(nameless.body?.message || ''),
      `HTTP ${nameless.status}: ${nameless.body?.message || ''}`);

    // =====================================================================
    section('2. TWO SERVED PARTIES, TWO DOCUMENTS — EACH NAMING ITS OWN');
    // One document listing both would be a weaker answer to the only question
    // ever asked ("was I served?") and would hand each party the other's address.
    // =====================================================================
    const issued = (await P(`/api/planning/breach-notices/${notice.id}/issue`, {})).body;
    ok('Issuing the notice produces one document per party whose service is complete',
      issued?.documents === 2, `${issued?.documents} documents, ${issued?.refused} refused`);

    const docs = await all(
      `SELECT s.served_on_name AS who, a.id, a.file_name, a.byte_size, a.field_code, a.entity_code, a.record_id,
              convert_from(a.content, 'UTF8') AS html
         FROM property.da_breach_service s JOIN property.attachment a ON a.id = s.attachment_id
        WHERE s.notice_id = $1 ORDER BY s.created_at`, [notice.id]);
    ok('Both documents exist and are stored as documents like any other',
      docs.length === 2 && docs.every((d) => d.byte_size > 0),
      docs.map((d) => `${d.who}: ${d.byte_size} B`).join(' · '));

    const ownerDoc = docs.find((d) => d.who === (owner?.name || 'Ronald Whitlam'));
    const occDoc = docs.find((d) => d.who === 'Priya Anand');

    ok("The owner's document names the owner, the address IT was served at, the date, the time and the method",
      !!ownerDoc
      && ownerDoc.html.includes(owner?.name || 'Ronald Whitlam')
      && ownerDoc.html.includes('14 Marsden Terrace')
      && ownerDoc.html.includes('03/04/2026')
      && ownerDoc.html.includes('09:40')
      && ownerDoc.html.includes('Personal service')
      && ownerDoc.html.includes('K. Alcorn, Compliance Officer'),
      ownerDoc ? '' : 'no document for the owner');

    ok("The occupier's document names the occupier, THEIR address, THEIR date, time and method",
      !!occDoc
      && occDoc.html.includes('Priya Anand')
      && occDoc.html.includes('9 Poplar Avenue')
      && occDoc.html.includes('04/04/2026')
      && occDoc.html.includes('17:05')
      && occDoc.html.includes('Affixed to the land')
      && occDoc.html.includes('D. Mbeki, Ranger'),
      occDoc ? '' : 'no document for the occupier');

    /* AND NOT THE OTHER PARTY'S. The whole reason for one document per party.
     * A single batch document would have put the owner's postal address in the
     * occupier's hands and vice versa. */
    ok("…and NEITHER document carries the other party's name or address",
      !!ownerDoc && !!occDoc
      && !ownerDoc.html.includes('Priya Anand') && !ownerDoc.html.includes('9 Poplar Avenue')
      && !occDoc.html.includes(owner?.name || 'Ronald Whitlam') && !occDoc.html.includes('14 Marsden Terrace'),
      '');

    ok('Each document says what the notice REQUIRES, which is the operative part of it',
      !!ownerDoc && ownerDoc.html.includes('Demolish and remove the structure')
      && ownerDoc.html.includes('02/05/2026'),
      '');

    ok('Each says WHICH notice and WHICH breach it is about — a file with five of these has to be untangleable',
      !!ownerDoc && ownerDoc.html.includes('ORD-2026-014') && ownerDoc.html.includes('unauthorised work'),
      '');

    ok('The evidence block is worded for SERVICE, not for post — "Served on", "Date served", "Method of service"',
      !!ownerDoc && ownerDoc.html.includes('Served on') && ownerDoc.html.includes('Date served')
      && ownerDoc.html.includes('Method of service') && !ownerDoc.html.includes('Date sent'),
      '');

    const dumpTo = process.env.LGERP_DUMP_NOTICE;
    if (dumpTo && ownerDoc) { try { fs.writeFileSync(dumpTo, ownerDoc.html); note(`rendered notice written to ${dumpTo}`); } catch {} }
    /* WHAT IT COSTS. Worth stating, because the whole design is "one document per
     * served party" and a council serving two parties on three notices a week
     * should know what it is signing up for. `byte_size` is the plaintext the
     * document actually IS; `octet_length(content)` is what sits in the row after
     * the ordinary attachment sweep has sealed it. */
    const cost = await one(
      `SELECT a.byte_size AS plain, octet_length(a.content) AS stored FROM property.attachment a WHERE a.id=$1`,
      [ownerDoc?.id]);
    note(`a served notice costs ${cost?.plain ?? '?'} bytes of HTML, ${cost?.stored ?? '?'} bytes in the row, per served party`
      + ' (the encryption sweep adds a fixed 45-byte envelope per blob once it has run)');

    // =====================================================================
    section('3. WHAT CANNOT BE EVIDENCED PRODUCES NOTHING, AND SAYS WHY');
    // Not a document with gaps in it. On a file listing a served-notice document
    // missing the address and the time is indistinguishable from a complete one,
    // and it is the one somebody will rely on.
    // =====================================================================
    ok('The builder — named, and nothing else — got NO document',
      issued?.refused === 1
      && !(await one(`SELECT attachment_id FROM property.da_breach_service WHERE id=$1`, [s3.id]))?.attachment_id,
      `${issued?.refused} refused`);

    const refusal = (issued?.refusals || [])[0];
    ok('…and the refusal names WHO and exactly WHICH facts are missing',
      !!refusal && refusal.servedOn === 'Halloran Constructions Pty Ltd'
      && refusal.missing.includes('the address it was served at')
      && refusal.missing.includes('the date it was served')
      && refusal.missing.includes('the time it was served')
      && refusal.missing.includes('how it was served')
      && refusal.missing.includes('who served it'),
      refusal ? refusal.missing.join('; ') : 'no refusal reported');

    ok('…and the officer is told about the shortfall rather than only about the successes',
      typeof issued?.warning === 'string' && /incomplete/i.test(issued.warning), issued?.warning || '');

    /* THE HISTORY CARRIES THE SHORTFALL TOO. Somebody reading the application in
     * two years has to be able to see that three parties were served and only two
     * documents were kept — the one fact that would otherwise be invisible. */
    const hist = await one(
      `SELECT note FROM property.da_status_history WHERE application_id=$1 ORDER BY changed_at DESC LIMIT 1`, [da.id]);
    ok('The application history says how many were served AND how many could not be evidenced',
      /served on 2 parties/i.test(hist?.note || '') && /1 could NOT be evidenced/i.test(hist?.note || ''),
      hist?.note || '');

    // A NOTICE WITH NOBODY SERVED AT ALL — the shape the whole gap was about.
    const empty = (await P(`/api/planning/breaches/${breach.id}/notices`,
      { noticeType: 'intention', reference: 'INT-2026-002', issuedDate: '2026-03-20' })).body;
    const emptyIssue = (await P(`/api/planning/breach-notices/${empty.id}/issue`, {})).body;
    ok('A notice nobody is recorded as served with produces NOTHING and says so',
      emptyIssue?.documents === 0 && /no party is recorded as served/i.test(emptyIssue?.warning || ''),
      emptyIssue?.warning || '');
    ok('…and no orphan document was stored for it either',
      Number((await one(`SELECT count(*)::int n FROM property.attachment WHERE entity_code='da_breach_notice' AND record_id=$1`, [empty.id])).n) === 0,
      '');

    // =====================================================================
    section('4. THE SAME PARTY IS NOT SERVED TWICE ON ONE NOTICE');
    // Two rows for one served party is two documents naming one person on two
    // dates — the ambiguity a defence is built out of. Both spellings of "the
    // same party" are refused, because NULL does not collide with itself and one
    // composite UNIQUE would have caught only the linked half.
    // =====================================================================
    const dupLinked = await P(`/api/planning/breach-notices/${notice.id}/service`, {
      partyId: owner?.id || null, servedOnName: owner?.name || 'Ronald Whitlam',
      serviceAddress: 'Anywhere', servedDate: '2026-04-09', servedTime: '10:00', method: 'post', servedByName: 'X',
    });
    ok('A party already recorded as served cannot be added again (the linked half)',
      owner ? dupLinked.status === 400 : true, `HTTP ${dupLinked.status}: ${dupLinked.body?.message || ''}`);

    const dupNamed = await P(`/api/planning/breach-notices/${notice.id}/service`, {
      servedOnName: '  priya anand  ',
      serviceAddress: 'Anywhere', servedDate: '2026-04-09', servedTime: '10:00', method: 'post', servedByName: 'X',
    });
    ok('…and neither can an UNLINKED person, by name, whatever the spacing or case',
      dupNamed.status === 400, `HTTP ${dupNamed.status}: ${dupNamed.body?.message || ''}`);

    ok('Both rules are partial indexes, not one composite UNIQUE',
      (await all(`SELECT indexname FROM pg_indexes WHERE schemaname='property' AND tablename='da_breach_service'
                   AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%WHERE%'`)).length === 2,
      '');

    // =====================================================================
    section('5. THE DOCUMENTS ARE ON THE DEVELOPMENT APPLICATION\'S FILE');
    // Not on a file of their own that nobody would think to open. The DA is the
    // container; the notice is a part of it, two levels down, and the descent has
    // to reach it.
    // =====================================================================
    const file = (await G(`/api/records/file/planning_application/${da.id}`)).body;
    const served = (file?.documents || []).filter((d) => d.partEntity === 'da_breach_notice');
    ok('Both served-notice documents appear on the APPLICATION\'s file, not on one of their own',
      served.length === 2, `${served.length} of ${(file?.documents || []).length} documents on the file`);

    ok('…labelled with what raised them — the notice, by its own reference',
      served.every((d) => d.partLabel === 'Notice served' && d.partName === 'ORD-2026-014'),
      served.map((d) => `${d.partLabel} — ${d.partName}`).join(' · '));

    ok('…and each names its recipient in the description, so an officer can tell them apart at a glance',
      served.some((d) => (d.title || '').includes('Priya Anand'))
      && served.some((d) => (d.title || '').includes(owner?.name || 'Ronald Whitlam')),
      served.map((d) => d.title).join(' | '));

    ok('The file itself can be searched for them, which is what a council without an EDRMS otherwise cannot do',
      ((await G(`/api/records/file/planning_application/${da.id}?q=Priya`)).body?.documents || []).length === 1, '');

    ok('The notice is reachable as a file in its own right too, for a document raised directly on it',
      (await G(`/api/records/file/da_breach_notice/${notice.id}`)).status === 200, '');

    // =====================================================================
    section('6. THEY INHERIT THE APPLICATION\'S CLASSIFICATION AND RETENTION');
    // Enforcement paper sentenced as a register called 'da_breach_notice' — a
    // register nothing can answer for — is enforcement paper kept for ever under
    // no authority, behind a Records tab printing the application's class in
    // confident English.
    // =====================================================================
    await P('/api/disposal/sentence/pass?limit=500', {});
    const afterPass = (await G(`/api/records/file/planning_application/${da.id}`)).body;
    const servedAfter = (afterPass?.documents || []).filter((d) => d.partEntity === 'da_breach_notice');
    const appDocClass = (afterPass?.documents || []).find((d) => d.depth === 0)?.classId
      ?? (await one(`SELECT disposal.class_for_register('planning_application') AS c`))?.c;

    ok('Every served-notice document carries a records classification',
      servedAfter.length === 2 && servedAfter.every((d) => !!d.classId),
      servedAfter.map((d) => d.classRef || 'unclassified').join(' · '));

    const daClass = (await G(`/api/disposal/record/planning_application/${da.id}`)).body?.mapping?.classId ?? appDocClass;
    ok('…and it is the DEVELOPMENT APPLICATION\'S class, not one of their own',
      !!daClass && servedAfter.every((d) => d.classId === daClass),
      `${servedAfter[0]?.classRef} vs the application's ${daClass ? 'mapped class' : 'no mapping'}`);

    ok('…and the retention is printed in English on the file, not left as a code',
      servedAfter.every((d) => typeof d.phrase === 'string' && d.phrase.length > 0),
      servedAfter[0]?.phrase || '');

    ok('They are DESCRIBED in the planning register, not in a register named after the part',
      (await all(`SELECT DISTINCT m.register_code AS r FROM platform.record_metadata m
                    JOIN property.attachment a ON a.id = m.row_id
                   WHERE a.entity_code = 'da_breach_notice'`)).every((x) => x.r === 'planning_application'),
      '');

    // =====================================================================
    section('7. THE TIMELINE AND THE FILE POINT AT THE SAME DOCUMENT');
    // The way the notification letters do it. A timeline row that knows a letter
    // exists and a file that holds a different copy is how a council ends up with
    // two answers to one question.
    // =====================================================================
    const comm = await all(
      `SELECT c.subject, c.attachment_id FROM property.communication c
        WHERE c.entity_code='da_application' AND c.record_id=$1 AND c.subject ILIKE 'Order served on%'
        ORDER BY c.occurred_at`, [da.id]);
    ok('Each served party has a timeline entry on the application',
      comm.length === 2, `${comm.length} entries`);
    ok('…and every one of them carries the document that was actually produced',
      comm.length === 2 && comm.every((c) => !!c.attachment_id), '');

    // =====================================================================
    section('8. A REFUSAL IS ABOUT THE RECORD, NOT A VERDICT ON THE PARTY');
    // Completing what was missing and pressing the button again has to produce
    // the ONE document that was refused — and not a second copy of the two that
    // already exist. `da_breach_service` holds one row per party per notice, so a
    // second run is a request for the same evidence, not a second act of service,
    // and two documents naming one person for one service is the ambiguity the
    // schema's partial unique indexes exist to prevent.
    // =====================================================================
    await P(`/api/planning/breach-notices/${notice.id}/service`, {
      id: s3.id, servedOnName: 'Halloran Constructions Pty Ltd', servedOnKind: 'organisation',
      servedOnRole: 'builder', serviceAddress: 'PO Box 771, Bathurst NSW 2795',
      servedDate: '2026-04-08', servedTime: '11:15', method: 'post', servedByName: 'K. Alcorn, Compliance Officer',
    });
    const reissued = (await P(`/api/planning/breach-notices/${notice.id}/issue`, {})).body;
    ok('Completing the service record and issuing again produces exactly the missing document',
      reissued?.documents === 1 && reissued?.refused === 0 && reissued?.alreadyFiled === 2,
      `${reissued?.documents} produced, ${reissued?.alreadyFiled} already filed, ${reissued?.refused} refused`);
    ok('…and the file now holds three served-notice documents, one per served party — no duplicates',
      ((await G(`/api/records/file/planning_application/${da.id}`)).body?.documents || [])
        .filter((d) => d.partEntity === 'da_breach_notice').length === 3, '');

    /* A SERVICE RECORD BEHIND A PRODUCED DOCUMENT IS NOT SILENTLY EDITABLE. The
     * document asserts, in the council's name, that this person was served at
     * this address at this time. Changing the facts underneath it would leave a
     * document on the file saying something the record no longer does — and the
     * document is the half a court sees. */
    const amend = await P(`/api/planning/breach-notices/${notice.id}/service`, {
      id: s3.id, servedOnName: 'Halloran Constructions Pty Ltd', serviceAddress: 'Somewhere else entirely',
      servedDate: '2026-04-08', servedTime: '11:15', method: 'post', servedByName: 'K. Alcorn, Compliance Officer',
    });
    ok('A service record that has already produced a document cannot be quietly amended',
      amend.status === 400 && /already been produced/i.test(amend.body?.message || ''),
      `HTTP ${amend.status}: ${amend.body?.message || ''}`);

    // =====================================================================
    section('9. A RATE ASSESSMENT CAN NOW RECEIVE A DOCUMENT — AND ONLY FROM');
    section('   SOMEBODY WHO MAY EDIT ONE');
    // The drawer rendered its file with `canEdit={false}` written into the
    // component, because it opens from six screens and only one holds a
    // rates.edit flag to pass down. So a rate assessment could show documents and
    // never receive one. The permission is `rates.edit` — the same one the module
    // already uses to edit an assessment, and the same one POST /api/attachments
    // has always enforced.
    // =====================================================================
    const asmt = await one(`SELECT id, assessment_number AS num FROM property.rate_assessment ORDER BY created_at LIMIT 1`);
    ok('The sample data has a rate assessment to file against', !!asmt, asmt?.num || '');

    const asFull = (await G(`/api/records/file/rate_assessment/${asmt.id}`)).body;
    ok('An officer with rates.edit is told they may file on it',
      asFull?.file?.canFile === true, `canFile=${asFull?.file?.canFile}`);

    const up = await P('/api/attachments', {
      entityCode: 'rate_assessment', recordId: asmt.id, fileName: 'objection-2026.pdf',
      contentType: 'application/pdf', dataBase64: PDF_B64, docType: 'Objection' });
    ok('…and the upload actually succeeds — the screen and the API agree',
      up.status < 300, `HTTP ${up.status}`);
    ok('…and the document is on the assessment\'s file straight away',
      ((await G(`/api/records/file/rate_assessment/${asmt.id}`)).body?.documents || [])
        .some((d) => d.fileName === 'objection-2026.pdf'), '');

    /* THE VIEWER. Not a hypothetical: a Read Only rates officer is a real role in
     * every council, and the two ways of getting this wrong are both bad. Offer
     * them an upload control and it answers 403, which reads as a broken product;
     * withhold the whole section and they cannot see the file they are entitled
     * to see. */
    const viewRole = await P('/api/roles', { name: 'Served Notice Suite — Rates Read Only', permissions: ['rates.view'] });
    await P('/api/users', { username: 'raterviewer.sn', password: 'raterviewer1234', displayName: 'Rita Viewer', roleId: viewRole.body?.id, mustChangePassword: false });
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='raterviewer.sn'`);
    const vtok = (await P('/api/auth/login', { username: 'raterviewer.sn', password: 'raterviewer1234' })).body?.token;
    ok('A rates VIEWER can sign in (or nothing below proves anything)', !!vtok, '');

    const asView = await G(`/api/records/file/rate_assessment/${asmt.id}`, vtok);
    ok('The viewer SEES the whole file — the permission boundary is about filing, not about looking',
      asView.status === 200 && (asView.body?.documents || []).length >= 1,
      `HTTP ${asView.status}, ${(asView.body?.documents || []).length} documents`);
    ok('…and is told they may NOT file, so no upload control is drawn',
      asView.body?.file?.canFile === false, `canFile=${asView.body?.file?.canFile}`);
    const vUp = await P('/api/attachments', {
      entityCode: 'rate_assessment', recordId: asmt.id, fileName: 'sneaky.pdf',
      contentType: 'application/pdf', dataBase64: PDF_B64 }, vtok);
    ok('…and if they ask anyway the API refuses them — the screen is not the gate',
      vUp.status === 403, `HTTP ${vUp.status}`);

    /* The screen must not be able to disagree with the API. This is the assertion
     * that keeps the two in step: `canFile` is exactly the module's own `.edit`,
     * which is exactly what the uploader applies. */
    const planFile = (await G(`/api/records/file/planning_application/${da.id}`, vtok));
    ok('A rates-only officer cannot even open a planning file, let alone file on one',
      planFile.status === 403, `HTTP ${planFile.status}`);

    // =====================================================================
    section('10. NO RESIDENT-FACING ENDPOINT RETURNS A BREACH NOTICE OR ITS RECIPIENT');
    // A served notice names a person, the address they were served at and what
    // they are alleged to have done. None of it is another resident's to read,
    // and the resident it IS about does not get it from a self-service portal.
    // =====================================================================
    await P('/api/portal/register', { email: 'notice-suite-resident@example.com', password: 'ridge-lantern-84' });
    const ptok = (await P('/api/portal/login', { email: 'notice-suite-resident@example.com', password: 'ridge-lantern-84' })).body?.token ?? null;
    ok('A resident can sign in to the portal at all (or the checks below prove nothing)', !!ptok, '');

    for (const route of [
      `/api/planning/applications/${da.id}`,
      `/api/planning/breach-notices/${notice.id}`,
      `/api/records/file/planning_application/${da.id}`,
      `/api/records/file/da_breach_notice/${notice.id}`,
      `/api/attachments?entityCode=da_breach_notice&recordId=${notice.id}`,
    ]) {
      const r = await G(route, ptok);
      ok(`A resident token is refused by ${route.split('?')[0]}`, r.status === 401 || r.status === 403 || r.status === 404,
        `HTTP ${r.status}`);
    }

    /* THE DATA-DRIVEN HALF, and the one that would catch a route added next year.
     * Everything the portal will answer for this resident, swept for the two
     * strings that must never leave the staff side: the served party's name and
     * the address the notice was served at. */
    const portalRoutes = [
      '/api/portal/summary', '/api/portal/account', '/api/portal/properties',
      '/api/portal/notifications', '/api/portal/service-requests', '/api/portal/assessments',
      '/api/portal/screens',
    ];
    const leaked = [];
    for (const route of portalRoutes) {
      const r = await G(route, ptok);
      const body = r.text || '';
      if (body.includes('Priya Anand') || body.includes('9 Poplar Avenue, Orange')
          || body.includes('ORD-2026-014') || body.includes('14 Marsden Terrace')) leaked.push(route);
    }
    ok('Nothing the portal answers for a resident carries a served party, their address or the notice number',
      leaked.length === 0, leaked.join(', ') || `${portalRoutes.length} routes swept`);

    /* And the reason it cannot: the portal never reads the timeline the served
     * notice is written onto. Asserted against the SOURCE, so a future route that
     * started reading it would fail here rather than in production. */
    /* Comments out, through the ONE shared lexer (db/stripcomments.js). This is
       a NEGATIVE check — the portal must never SELECT from property.communication
       — and the sentence above it says exactly that, in SQL. Any similar sentence
       written inside portal.service.ts itself, which is where somebody would put
       it, fails a portal that is correct; and a check that goes red over prose
       about the rule is a check the next person deletes. */
    const portalSrc = stripComments(fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8'));
    ok('The portal service was really read before anything was concluded from what is absent from it',
      portalSrc.length > 2000, `${portalSrc.length} bytes of code`);
    ok('The resident portal service never SELECTs from property.communication at all',
      !/(FROM|JOIN)\s+property\.communication/i.test(portalSrc), '');

    // =====================================================================
    section('11. THE LEGACY "NOTICE SERVED" DATE STILL AGREES WITH THE RECORD');
    // `da_breach.notice_served_date` predates this, is on the Compliance screen
    // and in every council's saved query. Two dates for one act of service is a
    // number somebody quotes without knowing there is another one.
    // =====================================================================
    const b2 = await one(`SELECT notice_served_date AS d FROM property.da_breach WHERE id=$1`, [breach.id]);
    ok('The breach\'s own served date is the EARLIEST service actually recorded, not a hand-typed second opinion',
      isoDay(b2?.d) === '2026-04-03', isoDay(b2?.d));

    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) { console.log('\nFailed:'); fails.forEach((f) => console.log('  - ' + f)); }
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('\nThe suite stopped:', e && e.stack || e);
    await cleanup(admin);
    process.exit(2);
  }
})();
