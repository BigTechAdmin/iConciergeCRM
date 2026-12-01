/* =============================================================================
 * LGERP OUTCOME SENTENCING self-test — the class follows the outcome.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * db/typemappingtest.js proves that a council can decide ONCE where a kind of
 * record files and have every one of them inherit it. That is the whole answer
 * for most registers and it is only half the answer for development
 * applications, because FA450 does not class them by what they ARE. It classes
 * them by WHAT HAPPENED TO THEM:
 *
 *   FA450-09.02  Applications - Significant                 required as State archives
 *   FA450-09.03  Applications - other                       destroy 10y
 *   FA450-09.04  Approved applications - subdivisions       destroy 20y
 *   FA450-09.06  Refused, withdrawn, cancelled or abandoned destroy  7y
 *   FA450-09.07  Lapsed development consents                destroy  5y
 *
 * None of that is knowable when an application is lodged. Before this feature
 * every application of a type got the same class, so a subdivision was kept for
 * ten years instead of twenty and a SIGNIFICANT application — which must be kept
 * for ever as a State archive — would have been destroyed at ten years by a
 * system that believed it was doing the right thing, silently, with a clean
 * certificate behind it. That last one is the failure this suite exists for.
 *
 * ===================== WHAT IS ASSERTED, AND WHAT IT PREVENTS ================
 *
 *  1. THE FACT VOCABULARY IS PUBLISHED AND IS HONEST. A rule can only be built
 *     out of facts the register genuinely answers, and the two facts a
 *     significance rule would be built from — significance itself, and the
 *     estimated cost of works — are deliberately NOT published, so that rule
 *     cannot be written rather than merely being discouraged.
 *
 *  2. A REFUSED APPLICATION MOVES FROM THE LODGEMENT CLASS TO FA450-09.06, AND
 *     ITS DOCUMENTS FOLLOW — including a document attached AFTER the
 *     determination, which is the case that makes half a file sentenced two ways.
 *
 *  3. AN APPROVED SUBDIVISION MOVES TO FA450-09.04 and is applied without
 *     anybody being asked to confirm anything.
 *
 *  4. A LAPSED CONSENT MOVES TO FA450-09.07 — and a lapse is RECORDED by a
 *     person, never inferred from a date having passed.
 *
 *  5. THE SIGNIFICANCE RULE ASKS AND NEVER ASSIGNS. No rule can put a record
 *     into FA450-09.02 on its own; a person answers, and only then does the
 *     State-archive class apply.
 *
 *  6. SAFETY RULE 1. Determining a seventeen-year-old application does not hand
 *     its file to the next disposal run: the class is applied, the date the
 *     period runs from is withheld, the record does NOT appear as due, and it is
 *     not proposable in a disposal run.
 *
 *  6b. AND A RELEASE IS FINAL FOR THAT CLASS. Re-running the same outcome does
 *     not put a record a person has already released back into the review queue.
 *     Getting that wrong fails safe and empties the queue of meaning: every
 *     release becomes provisional and the same files keep returning until nobody
 *     reads it. Moving the record to a DIFFERENT class does ask again, because a
 *     release is agreement about the period of the class it was on.
 *
 *  7. A HAND-MADE SENTENCE IS NOT MOVED by an outcome rule — migration 0225's
 *     trigger, inherited rather than reimplemented.
 *
 *  8. RULE ORDER DECIDES. Reordering two rules changes the class a record gets,
 *     which is what proves the rules are DATA and not code with a table in front
 *     of it.
 *
 *  9. THE EXPLANATION NAMES THE RULE THAT MATCHED. A records officer must be
 *     able to ask "why is this file kept for twenty years" and get an answer.
 *
 * 10. A RULE NAMING A CLASS THAT IS NOT LOADED IS REPORTED, NOT SILENTLY
 *     SKIPPED — by the seed as it runs, and on the rules screen afterwards. A
 *     missing rule is invisible: the applications it would have caught fall to
 *     the catch-all and every screen looks finished.
 *
 * 11. TWO PARTIAL UNIQUE INDEXES. In PostgreSQL NULL does not collide with
 *     itself, so nothing stops fifteen catch-alls for one register except an
 *     index that says so, and the winner would be whichever the planner returned
 *     first. Exercised against the DATABASE, because that is what is being
 *     tested.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/outcomesentencingtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const { Client } = require('pg');
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
/* The one shared comment stripper, db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');
const os = require('os');

const TEST_DB = 'lgerp_outcometest';
const PORT = 4198;                       // 4198 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-outcome-'));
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

/** A small, valid PDF. The bytes do not matter; that a document EXISTS does. */
const PDF_B64 = Buffer.from('%PDF-1.4\nLGERP outcome sentencing self-test\n', 'ascii').toString('base64');

/** Today, and a date n years from it — the arithmetic every assertion below
 *  checks a due date against. Computed the same way the database does (a whole
 *  number of years off a calendar date) rather than in milliseconds, because
 *  a leap year in the middle of twenty is a day of drift and a failing test
 *  nobody can explain. */
const iso = (d) => d.toISOString().slice(0, 10);
/** A date column as a calendar date. `pg` hands a DATE back as a JS Date on the
 *  raw pool (the API's own tenant pool parses them to strings), and
 *  `String(new Date())` is "Tue Sep 08 2009 …" — which slices to nonsense and
 *  fails an assertion that is actually passing. */
const ymd = (v) => (v == null ? null
  : v instanceof Date ? iso(v)
  : String(v).slice(0, 10));
const plusYears = (date, n) => {
  const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
  return iso(new Date(Date.UTC(y + n, m - 1, d)));
};
const today = iso(new Date());

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(500); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // Every sentencing pass below is run SYNCHRONOUSLY through
      // /api/disposal/sentence/pass, so no assertion is racing a background
      // worker that may or may not have got there.
      JOB_POLL_MS: '5000',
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
  console.log('LGERP outcome sentencing self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  /* SQL is used for READS, and — in sections 10 and 11 only — to attack the
   * database's own guards directly, because a partial unique index and a seed's
   * warning are properties of the DATABASE and a service that happens to behave
   * proves nothing about them. Every application, document, determination,
   * withdrawal, lapse and answer below goes through the endpoints a council
   * uses. */
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;

  /** What a document's sentence actually carries — the class, where the sentence
   *  came from, the date its period runs from and when it falls due. This is the
   *  before/after of every assertion in this suite. */
  const sentenceOf = async (attachmentId) => one(
    `SELECT c.class_no, c.retention_years, s.state, s.sentence_source, s.trigger_date, s.due_on,
            s.awaiting_outcome_review, s.outcome_review_note, s.sentence_reason,
            -- 0236: the release is a FACT ON THE ROW, so safety rule 1 can tell
            -- "nobody has looked" from "somebody looked and said yes". The raw
            -- class id and the date ARRAY are here for the same reason — the
            -- assertions about re-holding and about the placeholder date are
            -- about the stored values, not about how they are rendered.
            s.class_id, s.trigger_dates, s.outcome_review_released_at,
            r.label AS rule_label
       FROM disposal.record_sentence s
       LEFT JOIN disposal.class c ON c.id = s.class_id
       LEFT JOIN disposal.outcome_rule r ON r.id = s.outcome_rule_id
      WHERE s.row_id = $1`, [attachmentId]);

  const printSentence = (label, s) => note(
    `${label}: ${s ? `${s.class_no} (${s.retention_years ?? '—'}y) · source=${s.sentence_source} · runs from ${ymd(s.trigger_date) || '—'} `
      + `· due ${ymd(s.due_on) || '—'} · state=${s.state}${s.awaiting_outcome_review ? ' · HELD for outcome review' : ''}`
      : 'no sentence row'}`);

  const classIdOf = async (no) => (await one(
    `SELECT c.id FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
      WHERE upper(a.number)='FA450' AND upper(c.class_no) = upper($1)`, [no]))?.id;

  try {
    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    // Preflight. A 404 here would make every assertion below report the wrong
    // thing — "the outcome did not apply" reads as a failing feature when in
    // fact the route is not mounted at all.
    const pre = await G('/api/disposal/outcome/rules/planning_application');
    if (pre.status === 404) { console.error('The outcome sentencing routes are not mounted.'); await cleanup(admin); process.exit(2); }

    // =====================================================================
    section('1. The shipped rules, and the vocabulary they are built from');
    // =====================================================================
    const rules0 = pre.body || [];
    ok('FA450’s outcome distinctions ship as rules for planning applications',
      rules0.length >= 6, `${rules0.length} rules`);
    for (const r of rules0) note(`rule ${r.seq}: ${r.label} → ${r.action === 'review' ? 'ASKS' : r.classRef}`);

    ok('Every shipped rule is marked as a starting point, not as this council’s decision',
      rules0.every((r) => r.needsConfirmation && /starting point/i.test(r.provenance || '')),
      rules0[0]?.provenance);
    ok('The catch-all is LAST — a rule below it could never be reached',
      rules0.filter((r) => !r.factCode).length === 1
      && rules0[rules0.length - 1].factCode === null,
      `catch-all at seq ${rules0.find((r) => !r.factCode)?.seq} of ${rules0.length}`);
    ok('No shipped rule ASSIGNS the State-archive class — the only rule that names FA450-09.02 asks',
      rules0.filter((r) => /09\.02/.test(r.classRef || '')).every((r) => r.action === 'review'));

    const facts = (await G('/api/disposal/outcome/facts/planning_application')).body || [];
    const factCodes = facts.map((f) => f.factCode);
    ok('The register publishes the facts a rule can be built from',
      ['determination', 'is_determined', 'is_subdivision', 'is_lapsed', 'status', 'outcome_date'].every((c) => factCodes.includes(c)),
      factCodes.join(', '));
    /* SAFETY RULE 2, MADE STRUCTURAL. Significance turns on precedent, public
     * interest and heritage, and the field a council would reach for to
     * approximate it is the estimated cost of works — which is wrong in both
     * directions and destroys a State archive on the day it is wrong. Neither is
     * published, so neither rule can be written. */
    ok('“Significant” is NOT a published fact — it is asked, never inferred',
      !factCodes.some((c) => /signific/i.test(c)));
    ok('The estimated cost of works is NOT published either — a significance rule cannot be built out of a threshold',
      !factCodes.some((c) => /cost/i.test(c)));
    const statusFact = facts.find((f) => f.factCode === 'status');
    ok('A fact with a closed set of values offers the council’s OWN catalogue rather than a hard-coded list',
      Array.isArray(statusFact?.allowedValues) && statusFact.allowedValues.includes('lapsed')
      && statusFact.allowedValues.length === (await all(`SELECT 1 FROM property.da_status WHERE is_active`)).length,
      `${statusFact?.allowedValues?.length} values`);

    // =====================================================================
    section('2. The fixture — a lodgement mapping, exactly as a council makes it');
    // =====================================================================
    const types = (await G('/api/planning/types')).body || [];
    const daType = types.find((t) => t.code === 'DA');
    const c03 = await classIdOf('FA450-09.03');
    const c04 = await classIdOf('FA450-09.04');
    const c06 = await classIdOf('FA450-09.06');
    const c07 = await classIdOf('FA450-09.07');
    const c02 = await classIdOf('FA450-09.02');

    const mapped = await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: 'DA', classId: c03,
    });
    ok('A Development Application is mapped at lodgement to FA450-09.03 (applications - other, 10 years)',
      mapped.status < 300 && mapped.body?.applied === true, mapped.body?.message || mapped.text);

    const prop = (await one(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`))?.id;
    const cust = (await one(`SELECT id FROM property.customer LIMIT 1`))?.id;

    /** Lodge an application and attach a document to it, through the endpoints. */
    const lodge = async (what, extra = {}) => {
      const r = await P('/api/planning/applications', {
        typeId: daType.id, propertyId: prop, applicantCustomerId: cust, ownerCustomerId: cust,
        applicantName: 'Test Applicant', ownerConsent: true, description: what,
        estimatedCost: 500000, ...extra,
      });
      const id = r.body?.id;
      const att = await P('/api/attachments', {
        entityCode: 'planning_application', recordId: id,
        filename: 'lodged-plans.pdf', contentType: 'application/pdf', dataBase64: PDF_B64,
      });
      return { id, number: r.body?.applicationNumber, docId: att.body?.id };
    };
    const attach = async (appId, name) => (await P('/api/attachments', {
      entityCode: 'planning_application', recordId: appId,
      filename: name, contentType: 'application/pdf', dataBase64: PDF_B64,
    })).body?.id;
    const clearChecklist = async (appId) => {
      const app = (await G(`/api/planning/applications/${appId}`)).body;
      for (const i of (app?.checklist || []).filter((x) => x.isRequired && !x.isSatisfied)) {
        await P(`/api/planning/checklist-items/${i.id}`, { satisfied: true });
      }
    };
    const sentencePass = () => P('/api/disposal/sentence/pass?limit=1000', {});

    // =====================================================================
    section('3. A refused application — FA450-09.06, and its documents follow');
    // =====================================================================
    const refused = await lodge('Single dwelling — to be refused');
    await sentencePass();
    const beforeRefused = await sentenceOf(refused.docId);
    printSentence(`BEFORE  ${refused.number}`, beforeRefused);
    ok('At lodgement the file carries the class its TYPE is mapped to',
      beforeRefused?.class_no === 'FA450-09.03' && Number(beforeRefused.retention_years) === 10);

    const det = await P(`/api/planning/applications/${refused.id}/determine`,
      { determination: 'refused', refusalReason: 'Non-compliant with the LEP height control' });
    ok('The application is refused through the ordinary determination endpoint', det.status < 300, det.body?.determination || det.text);

    const afterRefused = await sentenceOf(refused.docId);
    printSentence(`AFTER   ${refused.number}`, afterRefused);
    ok('A refused application moves from the lodgement class to FA450-09.06 (7 years)',
      afterRefused?.class_no === 'FA450-09.06' && Number(afterRefused.retention_years) === 7,
      `${beforeRefused?.class_no} → ${afterRefused?.class_no}`);
    ok('…re-sentenced rather than hand-filed, so migration 0225’s manual-override guard still applies to it',
      afterRefused?.sentence_source === 'resentenced');
    ok('…with the date its period runs from taken from the register (the determination date)',
      ymd(afterRefused?.trigger_date) === today, ymd(afterRefused?.trigger_date));
    ok('…and a due date seven years after it, computed by the database and not by this test',
      ymd(afterRefused?.due_on) === plusYears(today, 7),
      `${ymd(afterRefused?.due_on)} (expected ${plusYears(today, 7)})`);
    ok('…and the sentence carries WHY, in words, on the record',
      /09\.06/.test(afterRefused?.sentence_reason || '') && /refused/i.test(afterRefused?.sentence_reason || ''),
      afterRefused?.sentence_reason?.slice(0, 90));
    ok('The rule that decided it is named on the sentence',
      /refused/i.test(afterRefused?.rule_label || ''), afterRefused?.rule_label);

    /* THE CASE THAT MAKES HALF A FILE SENTENCED TWO WAYS. The refusal letter is
     * attached AFTER the determination — nothing re-runs the outcome for it — so
     * unless the outcome is recorded on the RECORD and consulted before the type
     * mapping, this document is sentenced as an application in general and the
     * file ends up half at 09.06 and half at 09.03. */
    const laterDoc = await attach(refused.id, 'notice-of-refusal.pdf');
    await sentencePass();
    const laterSentence = await sentenceOf(laterDoc);
    printSentence('AFTER   a document attached after the refusal', laterSentence);
    ok('A document attached AFTER the determination inherits the OUTCOME class, not the lodgement class',
      laterSentence?.class_no === 'FA450-09.06', laterSentence?.class_no);

    const panel = (await G(`/api/disposal/record/planning_application/${refused.id}`)).body;
    ok('The record’s own Records tab says what its outcome filed it as, and which rule decided',
      panel?.outcome?.classRef === 'FA450-09.06' && /refused/i.test(panel?.outcome?.ruleLabel || ''),
      `${panel?.outcome?.classRef} · ${panel?.outcome?.ruleLabel}`);
    ok('…and both documents on the file are counted as inheriting it',
      Number(panel?.totals?.inheriting) === 2, `inheriting=${panel?.totals?.inheriting} of ${panel?.totals?.documents}`);

    // =====================================================================
    section('4. An approved subdivision — FA450-09.04, twenty years, applied without asking');
    // =====================================================================
    const sub = await lodge('Four-lot Torrens title subdivision', { numberOfLots: 4 });
    await sentencePass();
    const beforeSub = await sentenceOf(sub.docId);
    printSentence(`BEFORE  ${sub.number}`, beforeSub);
    await clearChecklist(sub.id);
    const detSub = await P(`/api/planning/applications/${sub.id}/determine`, { determination: 'approved' });
    ok('The subdivision is approved through the ordinary determination endpoint', detSub.status < 300, detSub.text?.slice(0, 120));

    const afterSub = await sentenceOf(sub.docId);
    printSentence(`AFTER   ${sub.number}`, afterSub);
    ok('An approved subdivision moves to FA450-09.04 — twenty years, not the ten its type was mapped to',
      afterSub?.class_no === 'FA450-09.04' && Number(afterSub.retention_years) === 20,
      `${beforeSub?.class_no} (${beforeSub?.retention_years}y) → ${afterSub?.class_no} (${afterSub?.retention_years}y)`);
    ok('…kept LONGER than it was, which is the direction that is never harmful',
      Number(afterSub.retention_years) > Number(beforeSub.retention_years));
    ok('…due twenty years after the determination', ymd(afterSub?.due_on) === plusYears(today, 20),
      `${ymd(afterSub?.due_on)} (expected ${plusYears(today, 20)})`);

    const applyAgain = (await P(`/api/disposal/outcome/apply/planning_application/${sub.id}`, {})).body;
    ok('Applying it was not held behind a confirmation — the authority’s own rule about a record that changed',
      applyAgain?.applied === true && applyAgain?.requiresConfirmation === false, applyAgain?.message);
    ok('…and re-running it is idempotent: nothing moves a second time',
      Number(applyAgain?.documentsMoved) === 0, `moved=${applyAgain?.documentsMoved}`);

    // =====================================================================
    section('5. A lapsed consent — FA450-09.07, and a lapse is recorded, never inferred');
    // =====================================================================
    const lapsed = await lodge('Shed — consent to lapse');
    await clearChecklist(lapsed.id);
    await P(`/api/planning/applications/${lapsed.id}/determine`, { determination: 'approved' });
    await sentencePass();
    const beforeLapse = await sentenceOf(lapsed.docId);
    printSentence(`BEFORE  ${lapsed.number}`, beforeLapse);
    ok('An ordinary approval falls to the catch-all — FA450-09.03, ten years',
      beforeLapse?.class_no === 'FA450-09.03', beforeLapse?.class_no);

    const lapseOn = plusYears(today, -1);
    const lap = await P(`/api/planning/applications/${lapsed.id}/lapse`, { lapsedOn: lapseOn, note: 'Works never commenced' });
    ok('A consent is recorded as lapsed by a person — LGERP never infers it from a date having passed',
      lap.status < 300, lap.body?.status || lap.text?.slice(0, 120));
    const afterLapse = await sentenceOf(lapsed.docId);
    printSentence(`AFTER   ${lapsed.number}`, afterLapse);
    ok('A lapsed consent moves to FA450-09.07 (5 years)',
      afterLapse?.class_no === 'FA450-09.07' && Number(afterLapse.retention_years) === 5,
      `${beforeLapse?.class_no} → ${afterLapse?.class_no}`);
    ok('…running from the date the consent ceased, not from the determination',
      ymd(afterLapse?.trigger_date) === lapseOn, ymd(afterLapse?.trigger_date));

    // =====================================================================
    section('6. Significance is ASKED, never assigned');
    // =====================================================================
    let queue = (await G('/api/disposal/outcome/queue')).body;
    const askedFor = (id) => (queue.asked || []).find((q) => q.recordId === id);
    ok('Every determined application raises the significance question exactly once',
      !!askedFor(refused.id) && !!askedFor(sub.id)
      && (queue.asked || []).filter((q) => q.recordId === refused.id).length === 1,
      `${queue.totals.asked} question(s) waiting`);
    ok('…and the question is the records judgement, not a field on a form',
      /significant/i.test(askedFor(sub.id)?.question || ''), askedFor(sub.id)?.question);

    const archived = await all(
      `SELECT 1 FROM disposal.record_sentence s JOIN disposal.class c ON c.id = s.class_id WHERE c.id = $1`, [c02]);
    ok('NO record has been put into FA450-09.02 by any rule — a State archive is never assigned automatically',
      archived.length === 0, `${archived.length} records at 09.02`);
    ok('…and no outcome decision anywhere names it either',
      Number((await one(`SELECT count(*)::int n FROM disposal.record_outcome WHERE class_id=$1`, [c02])).n) === 0);

    // A person answers. Only now does the State-archive class apply.
    const q = askedFor(sub.id);
    const ans = await P(`/api/disposal/outcome/questions/${q.id}/answer`, { answer: 'yes', note: 'Precedent — first Torrens subdivision in the new zone' });
    ok('Answering "yes" applies the class the rule named', ans.status < 300 && ans.body?.applied === true, ans.body?.message);
    const afterYes = await sentenceOf(sub.docId);
    printSentence(`AFTER   ${sub.number} answered significant`, afterYes);
    ok('…so a significant application IS kept for ever as a State archive, once a person has said so',
      afterYes?.class_no === 'FA450-09.02');
    /* A STATE ARCHIVE IS NOT A DESTRUCTION. 09.02's period is "state archive, 0
     * years after the date the file became inactive", so it DOES get a date —
     * the date it becomes due for transfer to State Archives. What must never
     * happen is that date being read as a destruction, and the due list's own
     * categories are where that is decided. */
    const archiveRow = ((await G('/api/disposal/due?limit=500')).body?.items || [])
      .find((i) => i.rowId === sub.docId);
    ok('…and a State archive is never proposable as a destruction, whatever date it carries',
      archiveRow?.category === 'not_destroy' && archiveRow?.disposalAction === 'required_as_state_archive',
      `${archiveRow?.category} · ${archiveRow?.disposalAction} · due ${ymd(afterYes?.due_on)}`);

    const noAns = await P(`/api/disposal/outcome/questions/${askedFor(refused.id).id}/answer`, { answer: 'no' });
    ok('Answering "no" changes nothing about the class and is recorded', noAns.status < 300 && noAns.body?.applied === false, noAns.body?.message);
    ok('…and the refused application keeps FA450-09.06',
      (await sentenceOf(refused.docId))?.class_no === 'FA450-09.06');
    await P(`/api/disposal/outcome/apply/planning_application/${refused.id}`, {});
    queue = (await G('/api/disposal/outcome/queue')).body;
    ok('…and the question is never asked again',
      !(queue.asked || []).some((x) => x.recordId === refused.id), `${queue.totals.asked} still waiting`);

    // =====================================================================
    section('7. SAFETY RULE 1 — determining an old application does not hand its file to the next run');
    // =====================================================================
    const old = await lodge('A 2009 application caught up in a backlog');
    await sentencePass();
    const beforeOld = await sentenceOf(old.docId);
    printSentence(`BEFORE  ${old.number}`, beforeOld);
    // Backdated the way a real catch-up is: the application was lodged years ago
    // and is only being determined now, with the determination date it actually
    // had. FA450-09.06 then produces a retention that ended a decade ago.
    await tdb.query(`UPDATE property.da_application SET lodged_date = $2 WHERE id=$1`, [old.id, plusYears(today, -17)]);
    const oldDet = plusYears(today, -17);
    const detOld = await P(`/api/planning/applications/${old.id}/determine`,
      { determination: 'refused', determinationDate: oldDet, refusalReason: 'Refused in 2009; never recorded in the system' });
    ok('A seventeen-year-old application can still be determined — the records rule must not block the statutory act',
      detOld.status < 300, detOld.text?.slice(0, 120));

    const afterOld = await sentenceOf(old.docId);
    printSentence(`AFTER   ${old.number}`, afterOld);
    ok('The class IS applied — the class is the class, and FA450 says a refused application is 09.06',
      afterOld?.class_no === 'FA450-09.06');
    ok('…but the file is HELD for an outcome review rather than made destroyable today',
      afterOld?.awaiting_outcome_review === true);
    ok('…with the date its period would run from NOT recorded, so nothing about it is due',
      afterOld?.trigger_date === null && afterOld?.due_on === null && afterOld?.state === 'awaiting_trigger',
      `runs from ${afterOld?.trigger_date} · due ${afterOld?.due_on} · ${afterOld?.state}`);
    ok('…and the reason says exactly what was withheld and why',
      /has NOT been recorded/i.test(afterOld?.outcome_review_note || ''), afterOld?.outcome_review_note?.slice(0, 120));

    const dueList = (await G('/api/disposal/due?category=due&limit=500')).body;
    ok('The held record does NOT appear on the due list',
      !(dueList?.items || []).some((i) => i.rowId === old.docId),
      `${(dueList?.items || []).length} record(s) due`);
    const runPreview = (await P('/api/disposal/runs/preview', { filter: {} })).body;
    ok('…and it is NOT proposable in a disposal run',
      !(runPreview?.items || []).some((i) => i.rowId === old.docId),
      `${runPreview?.total ?? 0} proposable`);

    queue = (await G('/api/disposal/outcome/queue')).body;
    const heldRow = (queue.held || []).find((h) => h.recordId === old.id);
    ok('It is in the review queue, named, with the class it is on and why it is held',
      !!heldRow && heldRow.classRef === 'FA450-09.06' && Number(heldRow.documents) >= 1,
      heldRow ? `${heldRow.reference} · ${heldRow.documents} document(s)` : 'not in the queue');

    const relPre = (await P(`/api/disposal/outcome/release/planning_application/${old.id}`, {})).body;
    ok('Releasing it asks first, and writes nothing until it is confirmed',
      relPre?.requiresConfirmation === true && Number(relPre?.released) === 0, relPre?.message);
    ok('…and the record is still held after the unconfirmed call',
      (await sentenceOf(old.docId))?.awaiting_outcome_review === true);
    const rel = (await P(`/api/disposal/outcome/release/planning_application/${old.id}`, { confirm: true })).body;
    ok('A records officer who has looked can start the retention', Number(rel?.released) >= 1, rel?.message);
    const released = await sentenceOf(old.docId);
    printSentence(`AFTER   ${old.number} released by a records officer`, released);
    ok('…and only then does the file carry the date its period runs from, and fall due',
      ymd(released?.trigger_date) === oldDet
      && ymd(released?.due_on) === plusYears(oldDet, 7)
      && released?.awaiting_outcome_review === false,
      `runs from ${ymd(released?.trigger_date)} · due ${ymd(released?.due_on)}`);

    // =====================================================================
    section('7b. SAFETY RULE 1 SURVIVES A RECOMPUTE — the class whose date the database can work out for itself');
    // -------------------------------------------------------------------------
    // Section 7 above proves safety rule 1 against FA450-09.06, whose trigger is
    // "Completed Date" — which `disposal.trigger_auto_source` maps to a SERVICE
    // REQUEST's finalised date, and a planning document is not one, so the date
    // stays off once it has been taken off. That made the whole of section 7
    // pass while the rule was only holding by accident.
    //
    // 502 of the 1,087 shipped class triggers HAVE an automatic source, and
    // seven of them ("Created", "Date Created") resolve to the document's own
    // date, which every record has. For those, taking the date off the sentence
    // held nothing: `disposal.recompute` rebuilds trigger dates through
    // `disposal.auto_trigger_date`, and OutcomeSentencingService recomputes
    // immediately after applying safety rule 1 — so the date came back inside
    // the same transaction, the file was `due`, and a disposal run offered it
    // for destruction while the outcome review queue showed it as held.
    //
    // The due list said protected and the run said destroy. That is the one
    // disagreement disposal-run.sql.ts exists to make impossible, and it is now
    // impossible because the FLAG is read by the query both paths embed
    // (base_category 'outcome_review') rather than a cleared date being trusted
    // to stay cleared.
    // =====================================================================
    const autoClass = await one(
      `SELECT c.id, c.class_no, c.retention_years, c.disposal_action, a.number AS authority, a.class_load_state
         FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
         JOIN disposal.class_trigger t ON t.class_id = c.id
        WHERE c.disposal_action = 'destroy' AND c.is_active AND NOT c.is_heading
          AND a.status = 'in_force' AND a.class_load_state = 'loaded'
          AND disposal.trigger_auto_source(t.trigger_field, t.user_date_name) = 'record.document_date'
        ORDER BY c.retention_years DESC NULLS LAST
        LIMIT 1`);
    ok('A shipped class whose retention runs from a date the database can work out for itself exists',
      !!autoClass?.id, autoClass ? `${autoClass.class_no} · destroy ${autoClass.retention_years}y` : 'none found');

    if (autoClass?.id) {
      const autoApp = await lodge('An application whose outcome class dates itself');
      await sentencePass();
      /* The document's own date is what the automatic trigger reads, and it is a
       * decade old — so the outcome class's period ended years ago and safety
       * rule 1 must engage. Set in SQL because the point is the DATE the trigger
       * resolves, not the upload path, which section 3 already exercises. */
      const autoDocDate = plusYears(today, -10);
      await tdb.query(`UPDATE platform.record_metadata SET document_date = $2 WHERE row_id = $1::uuid`,
        [autoApp.docId, autoDocDate]);
      /* Pointing a shipped rule at a different class is what a council does on
       * the rules screen. Done in SQL for the same reason sections 10 and 11
       * are: what is being tested is the DATABASE's behaviour under a class of
       * this shape, and the rule editor is not the subject. Restored below so
       * the sections after this one still see FA450's own classes. */
      const refusedRule = (await one(
        `SELECT id, class_id FROM disposal.outcome_rule WHERE label ILIKE 'Refused%'`));
      await tdb.query(`UPDATE disposal.outcome_rule SET class_id = $2 WHERE id = $1`, [refusedRule.id, autoClass.id]);

      await P(`/api/planning/applications/${autoApp.id}/determine`,
        { determination: 'refused', determinationDate: plusYears(today, -9), refusalReason: 'Refused years ago' });
      const autoSentence = await sentenceOf(autoApp.docId);
      printSentence(`AFTER   ${autoApp.number} on a self-dating class`, autoSentence);
      ok('The outcome class is applied, and the file is flagged as held for an outcome review',
        autoSentence?.class_no === autoClass.class_no && autoSentence?.awaiting_outcome_review === true,
        `${autoSentence?.class_no} · held=${autoSentence?.awaiting_outcome_review}`);

      const autoDue = (await G('/api/disposal/due?limit=500')).body;
      const autoRow = (autoDue?.items || []).find((i) => i.rowId === autoApp.docId);
      ok('THE DUE LIST AGREES THAT IT IS HELD — it is not "due", whatever date the recompute worked out',
        autoRow?.category === 'outcome_review' && autoRow?.baseCategory === 'outcome_review',
        `category=${autoRow?.category} · due ${ymd(autoRow?.dueOn)}`);
      ok('…and says which class was applied and what it would have made due, rather than a generic sentence',
        /would make the file due/i.test(String(autoRow?.reason || '')), String(autoRow?.reason || '').slice(0, 90));
      const autoPreview = (await P('/api/disposal/runs/preview', { filter: {} })).body;
      ok('…and a disposal run does not offer it for destruction',
        !(autoPreview?.items || []).some((i) => i.rowId === autoApp.docId),
        `${autoPreview?.total ?? 0} proposable`);

      /* THE RECOMPUTE THE MAINTENANCE TICK RUNS. This is the statement that used
       * to undo safety rule 1 — it re-derives the trigger date from the document
       * itself for any class with an automatic source. */
      await tdb.query(`SELECT disposal.recompute(NULL, NULL, NULL, NULL, true)`);
      const afterTick = (await P('/api/disposal/runs/preview', { filter: {} })).body;
      ok('…and it is STILL not proposable after the nightly recompute, which is what used to put the date back',
        !(afterTick?.items || []).some((i) => i.rowId === autoApp.docId),
        `${afterTick?.total ?? 0} proposable`);

      const autoRel = (await P(`/api/disposal/outcome/release/planning_application/${autoApp.id}`, { confirm: true })).body;
      ok('A records officer releasing it makes it destroyable — the hold is a decision, not a dead end',
        Number(autoRel?.released) >= 1, autoRel?.message);
      const afterRelease = (await P('/api/disposal/runs/preview', { filter: {} })).body;
      ok('…and only then does a disposal run offer it',
        (afterRelease?.items || []).some((i) => i.rowId === autoApp.docId));

      await tdb.query(`UPDATE disposal.outcome_rule SET class_id = $2 WHERE id = $1`,
        [refusedRule.id, refusedRule.class_id]);
    }

    // =====================================================================
    section('7c. A RELEASE IS FINAL FOR THAT CLASS — re-applying the outcome does not re-hold it');
    /* -------------------------------------------------------------------------
     * `applySafetyRuleOne` used to re-decide the hold from the due date alone.
     * So ANY later run of the same outcome — a rule re-run, a question answered,
     * an operator pressing apply a second time, the outcome recorded again after
     * a correction elsewhere on the file — put a record a person had already
     * released straight back into the review queue.
     *
     * The class had not changed. The dates had not changed. Nothing new had been
     * learned. The only thing that happened was that somebody's decision was
     * thrown away — and it fails SAFE, which is exactly why it would have gone
     * unnoticed: nothing is destroyed early by a record that is held. What it
     * destroys is the QUEUE. Every release becomes provisional, the same files
     * keep coming back, and a queue that refills itself stops being read. The
     * records that genuinely need a decision are the ones in it.
     *
     * `old` was released a few assertions ago on FA450-09.06, carrying a due date
     * seventeen years in the past — precisely the shape that got re-held.
     * ===================================================================== */
    const relBefore = await sentenceOf(old.docId);
    ok('The released record carries a due date already long past — the shape that used to be re-held',
      relBefore?.awaiting_outcome_review === false
      && !!relBefore?.due_on && ymd(relBefore.due_on) < today,
      `due ${ymd(relBefore?.due_on)} · held=${relBefore?.awaiting_outcome_review}`);
    ok('…and the release is RECORDED on the sentence rather than inferred from the absence of a flag',
      !!relBefore?.outcome_review_released_at,
      relBefore?.outcome_review_released_at ? ymd(relBefore.outcome_review_released_at) : 'not recorded');

    const reapply = await P(`/api/disposal/outcome/apply/planning_application/${old.id}`, {});
    ok('The same outcome can be applied again — re-running it is not refused',
      reapply.status < 300, String(reapply.body?.message || '').slice(0, 90));
    const afterReapply = await sentenceOf(old.docId);
    printSentence(`AFTER   ${old.number} re-applied`, afterReapply);
    ok('…and the record a person released is NOT put back into the review queue',
      afterReapply?.awaiting_outcome_review === false && Number(reapply.body?.heldForReview ?? 0) === 0,
      `held=${afterReapply?.awaiting_outcome_review} · heldForReview=${reapply.body?.heldForReview}`);
    ok('…and it keeps the date its period runs from and the due date that follows',
      ymd(afterReapply?.trigger_date) === ymd(relBefore?.trigger_date)
      && ymd(afterReapply?.due_on) === ymd(relBefore?.due_on),
      `runs from ${ymd(afterReapply?.trigger_date)} · due ${ymd(afterReapply?.due_on)}`);
    queue = (await G('/api/disposal/outcome/queue')).body;
    ok('…so the review queue does not grow a second copy of a decision already made',
      !(queue.held || []).some((h) => h.recordId === old.id), `${queue.totals?.held ?? 0} held`);
    ok('…and a disposal run still offers it, because the officer said it could be destroyed',
      ((await P('/api/disposal/runs/preview', { filter: {} })).body?.items || []).some((i) => i.rowId === old.docId));

    /* THE OTHER HALF. A release is agreement about THAT class's period, so moving
     * the record to a DIFFERENT class has to ask again — otherwise a person's
     * agreement about a seven-year rule is read as agreement about a five-year
     * one, which is a file destroyed two years early on somebody else's say-so. */
    /* The rule that decided this record is repointed at a different class, which
     * is what a records manager does on the rules screen when they disagree with
     * a shipped mapping. Done in SQL for the same reason sections 7b, 10 and 11
     * do it: the subject is the DATABASE's behaviour when a record moves class,
     * not the rule editor. Restored below, so the sections after this one still
     * see FA450's own classes. */
    const refRule = await one(`SELECT id, class_id FROM disposal.outcome_rule WHERE label ILIKE 'Refused%'`);
    const lapsedClass = await one(
      `SELECT c.id, c.class_no FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
        WHERE c.class_no = 'FA450-09.07' AND c.is_active AND NOT c.is_heading AND a.class_load_state = 'loaded'`);
    ok('A different destroy class exists to move the record onto', !!lapsedClass?.id, lapsedClass?.class_no);
    await tdb.query(`UPDATE disposal.outcome_rule SET class_id = $2 WHERE id = $1`, [refRule.id, lapsedClass.id]);
    const movedOn = await P(`/api/disposal/outcome/apply/planning_application/${old.id}`, {});
    const afterClassMove = await sentenceOf(old.docId);
    printSentence(`AFTER   ${old.number} moved to a different class`, afterClassMove);
    ok('Moving the record to a DIFFERENT class forgets the release — a new class is a new question',
      afterClassMove?.class_id !== relBefore?.class_id && !afterClassMove?.outcome_review_released_at,
      `${relBefore?.class_no} → ${afterClassMove?.class_no} · released=${afterClassMove?.outcome_review_released_at ?? 'no'}`);
    ok('…so safety rule 1 is free to hold it again on a class nobody has looked at',
      afterClassMove?.awaiting_outcome_review === true && Number(movedOn.body?.heldForReview ?? 0) >= 1,
      `held=${afterClassMove?.awaiting_outcome_review} · ${movedOn.body?.heldForReview} document(s)`);

    await P(`/api/disposal/outcome/release/planning_application/${old.id}`, { confirm: true });
    await P(`/api/disposal/outcome/apply/planning_application/${old.id}`, {});
    ok('…and once released on the NEW class, re-applying that outcome does not re-hold it either',
      (await sentenceOf(old.docId))?.awaiting_outcome_review === false);
    await tdb.query(`UPDATE disposal.outcome_rule SET class_id = $2 WHERE id = $1`, [refRule.id, refRule.class_id]);

    // =====================================================================
    section('7d. A RELEASE WITH NO OUTCOME DATE WRITES NOTHING, NOT A PLACEHOLDER');
    /* -------------------------------------------------------------------------
     * `release()` used to write `trigger_dates = ARRAY[$3::date]` with no test on
     * $3, so releasing a record whose outcome date is NULL stored `{NULL}` — a
     * one-element array holding nothing — where NULL was meant.
     *
     * Traced, `{NULL}` and NULL are the same answer to every reader:
     * `due_on_multi` and `undated_triggers` both test `p_dates IS NULL OR
     * array_length(...) IS NULL OR t.seq > array_length(...) OR p_dates[t.seq]
     * IS NULL`; `trigger_dates_for` applies the same three tests per leg before
     * falling back; `sentence_state` never sees the array at all, only
     * `undated_triggers`'s answer. That equivalence is ASSERTED here rather than
     * assumed, because it is the only reason the old code was not producing wrong
     * due dates, and it is exactly what a later reader written against
     * `trigger_dates IS NULL` would break — in a module where the difference is a
     * destruction date.
     *
     * The code now writes a date only when there IS one, and leaves the array's
     * shape to `disposal.recompute`, which is the one place it is built.
     * ===================================================================== */
    const eqRows = await all(
      `SELECT c.id,
              disposal.due_on_multi(c.id, NULL, c.use_earliest) IS NOT DISTINCT FROM
                disposal.due_on_multi(c.id, ARRAY[NULL]::date[], c.use_earliest)          AS due_same,
              disposal.undated_triggers(c.id, NULL) IS NOT DISTINCT FROM
                disposal.undated_triggers(c.id, ARRAY[NULL]::date[])                      AS undated_same,
              disposal.trigger_dates_for(c.id, NULL, NULL, 'property.attachment', $1::uuid, NULL, NULL)
                IS NOT DISTINCT FROM
                disposal.trigger_dates_for(c.id, ARRAY[NULL]::date[], NULL, 'property.attachment', $1::uuid, NULL, NULL)
                                                                                          AS dates_same
         FROM disposal.class c
        WHERE c.is_active AND NOT c.is_heading
          AND EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
        LIMIT 400`, [old.docId]);
    ok('An empty date array and no date array at all are the SAME answer to every reader of trigger_dates',
      eqRows.length > 100 && eqRows.every((r) => r.due_same && r.undated_same && r.dates_same),
      `${eqRows.length} classes checked over due_on_multi, undated_triggers and trigger_dates_for`);

    /* ------------------------------------------------------------------
     * AND THE PART THAT WAS NOT MERELY A SPELLING PROBLEM.
     *
     * `ARRAY[$3::date]` with $3 NULL does not just store a different spelling of
     * "no date" — it OVERWRITES whatever was there, and it cleared the legacy
     * `trigger_date` column beside it. So a held record that already carried the
     * date its period runs from lost it on release, and released to no due date
     * at all: the officer pressed the button that says "record the date and let
     * this fall due", and the system answered by erasing the date it had.
     *
     * Safe, and useless — the file goes back to `awaiting_trigger` with nothing
     * saying why, and the release the officer made is undone by the statement
     * that was supposed to carry it out.
     *
     * The state is constructed here rather than driven through a determination,
     * for the reason sections 7b, 10 and 11 give: the subject is what the
     * STATEMENT does with the row in front of it. The class is FA450-09.06,
     * whose "Completed Date" trigger has no automatic source for a planning
     * document (see 7b) — so if the date is lost, nothing puts it back.
     * ------------------------------------------------------------------ */
    const undated = await lodge('An application held with no outcome date recorded');
    await sentencePass();
    const heldFrom = plusYears(today, -9);
    await tdb.query(
      `UPDATE disposal.record_sentence
          SET awaiting_outcome_review = true, outcome_review_note = 'held with no outcome date',
              outcome_review_released_at = NULL, outcome_review_released_by = NULL,
              class_id = (SELECT id FROM disposal.class WHERE class_no = 'FA450-09.06' LIMIT 1),
              authority_id = (SELECT authority_id FROM disposal.class WHERE class_no = 'FA450-09.06' LIMIT 1),
              trigger_dates = ARRAY[$2::date], trigger_date = $2::date
        WHERE row_id = $1::uuid`, [undated.docId, heldFrom]);
    await tdb.query(`SELECT disposal.recompute(NULL, 'property.attachment', 'content', $1::uuid)`, [undated.docId]);
    const beforeUndatedRel = await sentenceOf(undated.docId);
    printSentence('BEFORE  a held record that already knows the date its period runs from', beforeUndatedRel);
    ok('The held record carries the date its period runs from, and the application has no outcome date',
      ymd(beforeUndatedRel?.trigger_date) === heldFrom
      && !(await one(`SELECT determination_date FROM property.da_application WHERE id=$1`, [undated.id]))?.determination_date,
      `runs from ${ymd(beforeUndatedRel?.trigger_date)}`);

    const undatedRel = (await P(`/api/disposal/outcome/release/planning_application/${undated.id}`, { confirm: true })).body;
    ok('A record with no outcome date can still be released — the officer has looked either way',
      Number(undatedRel?.released) >= 1, String(undatedRel?.message || '').slice(0, 100));
    const afterUndated = await sentenceOf(undated.docId);
    printSentence('AFTER   released with no outcome date to record', afterUndated);
    ok('RELEASING WITH NO OUTCOME DATE DOES NOT ERASE THE DATE THE RECORD ALREADY HAD',
      ymd(afterUndated?.trigger_date) === heldFrom
      && (afterUndated?.trigger_dates || []).map(ymd)[0] === heldFrom,
      `runs from ${ymd(afterUndated?.trigger_date)} · array ${JSON.stringify((afterUndated?.trigger_dates || []).map(ymd))}`);
    ok('…so the release does what the officer pressed it for: the file falls due on the date that follows',
      ymd(afterUndated?.due_on) === plusYears(heldFrom, 7) && afterUndated?.awaiting_outcome_review === false,
      `due ${ymd(afterUndated?.due_on)} · state=${afterUndated?.state}`);

    /* And with genuinely nothing recorded, nothing is invented: no date, no due
     * date, not due. Destroyed is destroyed — every choice fails toward not-due. */
    const blank = await lodge('An application held with nothing recorded at all');
    await sentencePass();
    await tdb.query(
      `UPDATE disposal.record_sentence
          SET awaiting_outcome_review = true, outcome_review_note = 'held with nothing recorded',
              outcome_review_released_at = NULL, outcome_review_released_by = NULL,
              class_id = (SELECT id FROM disposal.class WHERE class_no = 'FA450-09.06' LIMIT 1),
              authority_id = (SELECT authority_id FROM disposal.class WHERE class_no = 'FA450-09.06' LIMIT 1),
              trigger_dates = NULL, trigger_date = NULL, due_on = NULL
        WHERE row_id = $1::uuid`, [blank.docId]);
    await P(`/api/disposal/outcome/release/planning_application/${blank.id}`, { confirm: true });
    const afterBlank = await sentenceOf(blank.docId);
    ok('…and where there genuinely is no date, none is invented — the file is not due',
      afterBlank?.trigger_date === null && afterBlank?.due_on === null
      && afterBlank?.state === 'awaiting_trigger',
      `runs from ${afterBlank?.trigger_date} · due ${afterBlank?.due_on} · ${afterBlank?.state}`);

    // =====================================================================
    section('8. A hand-made sentence is not moved by an outcome rule');
    // =====================================================================
    const manual = await lodge('Application with one document filed elsewhere by hand');
    const other = await attach(manual.id, 'legal-advice.pdf');
    await sentencePass();
    // Filed somewhere else ON PURPOSE, through the override the Records tab uses.
    const ov = await P(`/api/disposal/record-document/property.attachment/content/${other}/override`,
      { classId: c04, confirmShorter: true, note: 'Legal advice — kept with the subdivision records' });
    ok('One document is filed elsewhere by hand', ov.status < 300 && ov.body?.applied === true, ov.body?.message?.slice(0, 90));
    const beforeManual = await sentenceOf(other);
    printSentence('BEFORE  the hand-filed document', beforeManual);

    await P(`/api/planning/applications/${manual.id}/determine`,
      { determination: 'refused', refusalReason: 'Withdrawn at the applicant’s request' });
    const afterManual = await sentenceOf(other);
    const afterOrdinary = await sentenceOf(manual.docId);
    printSentence('AFTER   the hand-filed document', afterManual);
    printSentence('AFTER   the ordinary document on the same file', afterOrdinary);
    ok('The outcome moves the ordinary documents on the file',
      afterOrdinary?.class_no === 'FA450-09.06');
    ok('…and does NOT move the one a records officer filed by hand — 0225’s guard, inherited not reimplemented',
      afterManual?.class_no === beforeManual?.class_no && afterManual?.sentence_source === 'manual',
      `${beforeManual?.class_no} → ${afterManual?.class_no} (${afterManual?.sentence_source})`);

    // =====================================================================
    section('9. Order is the rule — reordering two rules changes the outcome');
    // =====================================================================
    /* A subdivision consent that later lapsed matches BOTH "approved
     * subdivision" (20 years) and "lapsed consent" (5 years). LGERP ships the
     * longer one above the shorter one, because the short direction is the one a
     * wrong guess cannot be recovered from — and a records manager who reads it
     * the other way moves one row. If that did not change the answer, the rules
     * would not be data. */
    const both = await lodge('Two-lot subdivision whose consent then lapsed', { numberOfLots: 2 });
    await clearChecklist(both.id);
    await P(`/api/planning/applications/${both.id}/determine`, { determination: 'approved' });
    await P(`/api/planning/applications/${both.id}/lapse`, { lapsedOn: plusYears(today, -1) });
    await sentencePass();
    const shipped = await sentenceOf(both.docId);
    printSentence('BEFORE  with the shipped order (subdivision above lapsed)', shipped);
    ok('With the shipped order it is an approved subdivision — the longer retention',
      shipped?.class_no === 'FA450-09.04', shipped?.class_no);

    const current = (await G('/api/disposal/outcome/rules/planning_application')).body;
    const subRule = current.find((r) => r.label === 'Approved subdivision');
    const lapRule = current.find((r) => r.label === 'Lapsed consent');
    const swapped = current.map((r) => (r.id === subRule.id ? lapRule.id : r.id === lapRule.id ? subRule.id : r.id));
    const re = await P('/api/disposal/outcome/rules/planning_application/reorder', { ruleIds: swapped });
    ok('The two rules can be reordered', re.status < 300 && (re.body || []).find((r) => r.label === 'Lapsed consent')?.seq < (re.body || []).find((r) => r.label === 'Approved subdivision')?.seq,
      (re.body || []).map((r) => `${r.seq}:${r.label}`).join(' | '));

    await P(`/api/disposal/outcome/apply/planning_application/${both.id}`, {});
    const reordered = await sentenceOf(both.docId);
    printSentence('AFTER   with the two rules swapped', reordered);
    ok('With the lapsed rule on top the SAME record is sentenced as a lapsed consent — the rules are data',
      reordered?.class_no === 'FA450-09.07',
      `${shipped?.class_no} → ${reordered?.class_no}`);
    // Put it back, so the sections below read against the shipped order.
    await P('/api/disposal/outcome/rules/planning_application/reorder', { ruleIds: current.map((r) => r.id) });

    // =====================================================================
    section('10. "Why is this file kept for twenty years?"');
    // =====================================================================
    const why = (await G(`/api/disposal/outcome/explain/planning_application/${sub.id}`)).body;
    ok('The explanation names the rule that matched, by number and by name',
      why?.wouldSentence?.label === 'Approved subdivision' && /09\.04/.test(why?.wouldSentence?.classRef || ''),
      why?.explanation?.slice(0, 120));
    ok('…shows every rule in order with whether it matched and why',
      (why?.trace || []).length >= 6 && why.trace.some((t) => t.decided)
      && why.trace.every((t) => typeof t.why === 'string' && t.why.length > 0),
      why?.trace?.map((t) => `${t.seq}${t.matched ? '✓' : '✗'}`).join(' '));
    ok('…and shows the facts the register answered, so the answer can be checked rather than believed',
      why?.facts?.is_subdivision === true && why.facts.determination === 'approved',
      JSON.stringify(why?.facts));
    ok('…including the rules it never reached, which is a different thing from "did not match"',
      why.trace.some((t) => /not reached/i.test(t.why)));

    // =====================================================================
    section('11. A rule naming a class that is not loaded is REPORTED, not skipped');
    // =====================================================================
    /* Two halves, because there are two moments it can happen: as the rules are
     * seeded onto a council whose class list is not loaded, and afterwards when
     * somebody switches a class off underneath a rule that names it. Both are
     * silent failures by default — the applications the rule would have caught
     * fall to the catch-all and every screen looks finished. */
    const noticeClient = new Client({ connectionString: testUrl.toString() });
    const notices = [];
    noticeClient.on('notice', (n) => notices.push(String(n.message || '')));
    await noticeClient.connect();
    await noticeClient.query('BEGIN');
    await noticeClient.query(`DELETE FROM disposal.outcome_rule WHERE entity_code='planning_application'`);
    await noticeClient.query(`UPDATE disposal.class SET is_active=false WHERE id=$1`, [c04]);
    await noticeClient.query(fs.readFileSync(path.join(__dirname, 'seed', '0102_outcome_rules_planning.sql'), 'utf8'));
    const created = Number((await noticeClient.query(`SELECT count(*)::int n FROM disposal.outcome_rule WHERE entity_code='planning_application'`)).rows[0].n);
    await noticeClient.query('ROLLBACK');
    await noticeClient.end();
    ok('Seeding against a class that is not loaded WARNS, naming the class it could not use',
      notices.some((m) => /09\.04/.test(m) && /not loaded/i.test(m)),
      notices.find((m) => /09\.04/.test(m))?.slice(0, 140) || `no warning (${notices.length} notices)`);
    ok('…and creates the rules it CAN, rather than failing the whole load',
      created >= 4 && created < 6, `${created} rules created`);

    await tdb.query(`UPDATE disposal.class SET is_active=false WHERE id=$1`, [c07]);
    const withBroken = (await G('/api/disposal/outcome/rules/planning_application')).body || [];
    const broken = withBroken.find((r) => r.label === 'Lapsed consent');
    ok('A rule whose class has been switched off is reported ON THE RULES SCREEN with what is wrong',
      !!broken?.problem && /switched off/i.test(broken.problem), broken?.problem);
    const lapsed2 = await lodge('Another consent to lapse, with 09.07 switched off');
    await clearChecklist(lapsed2.id);
    await P(`/api/planning/applications/${lapsed2.id}/determine`, { determination: 'approved' });
    await P(`/api/planning/applications/${lapsed2.id}/lapse`, { lapsedOn: plusYears(today, -1) });
    await sentencePass();
    const fellThrough = await sentenceOf(lapsed2.docId);
    ok('…and the record falls through to a class the council DID choose rather than being sentenced by nothing',
      fellThrough?.class_no === 'FA450-09.03', fellThrough?.class_no);
    await tdb.query(`UPDATE disposal.class SET is_active=true WHERE id=$1`, [c07]);

    // =====================================================================
    section('12. Two partial unique indexes, not one composite UNIQUE');
    // =====================================================================
    /* In PostgreSQL NULL does not collide with itself, so `UNIQUE (entity_code,
     * fact_code)` would happily accept fifteen catch-alls for one register and
     * the winner would be whichever the planner returned first — a retention
     * that changes between two runs of the same query, with nothing on any
     * screen to show it. */
    let secondCatchAll = null;
    try {
      await tdb.query(
        `INSERT INTO disposal.outcome_rule (entity_code, seq, label, action, class_id)
         VALUES ('planning_application', 99, 'A second catch-all', 'sentence', $1)`, [c06]);
      secondCatchAll = 'accepted';
    } catch (e) { secondCatchAll = e.message; }
    ok('A SECOND catch-all for one register is refused by the database',
      /unique|duplicate/i.test(secondCatchAll || ''), String(secondCatchAll).slice(0, 110));

    let dupQuestion = null;
    const anyOpen = await one(`SELECT * FROM disposal.outcome_question WHERE answered_at IS NULL LIMIT 1`);
    if (anyOpen) {
      try {
        await tdb.query(
          `INSERT INTO disposal.outcome_question (entity_code, record_id, rule_id, question)
           VALUES ($1,$2,$3,'asked twice')`, [anyOpen.entity_code, anyOpen.record_id, anyOpen.rule_id]);
        dupQuestion = 'accepted';
      } catch (e) { dupQuestion = e.message; }
    }
    ok('…and one record cannot collect two OPEN copies of the same question',
      /unique|duplicate/i.test(dupQuestion || ''), String(dupQuestion).slice(0, 110));
    const answeredTwice = await one(
      `SELECT count(*)::int n FROM disposal.outcome_question WHERE answered_at IS NOT NULL`);
    ok('…while ANSWERED questions are deliberately not unique, because the history is the evidence',
      Number(answeredTwice.n) >= 2, `${answeredTwice.n} answered`);

    // =====================================================================
    section('14. A COUNCIL WRITES ITS OWN RULES — the half that used to need SQL');
    // -------------------------------------------------------------------------
    // Until the editor existed, OutcomeController offered `confirm` and
    // `reorder` and nothing else. A council could agree with LGERP, and change
    // its mind about the ORDER, and that was all: `is_shipped = false` —
    // "Created by this council" — was a provenance the rules screen printed for
    // a row no council could produce, and a council that DISAGREED with a
    // shipped rule had no remedy but SQL against the table that decides how long
    // development files are kept.
    //
    // Everything below goes through the endpoints a council uses. What is
    // asserted is not only that a rule can be written, but that the refusals are
    // SENTENCES: a records manager configuring a destruction decision who is
    // shown `duplicate key value violates unique constraint
    // "uq_outcome_rule_catchall"` has been told the name of an index, not what
    // they did, what the product will not do, or what to do instead.
    // =====================================================================
    const RULES = '/api/disposal/outcome/rules/planning_application';
    const msgOf = (r) => String(r.body?.message ?? r.text ?? '');
    /** A refusal a person can act on: it says something, and it is not a
     *  PostgreSQL error leaking through with an index or a constraint in it. */
    const readable = (r) => r.status >= 400 && msgOf(r).length > 40
      && !/violates|constraint|duplicate key|syntax error|null value in column/i.test(msgOf(r));

    const heading = await one(
      `SELECT c.id, c.class_no FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
        WHERE upper(a.number) = 'FA450' AND c.is_heading AND c.is_active LIMIT 1`);
    const headRule = await P(`${RULES}/create`, {
      label: 'Pointed at a heading', factCode: 'determination', operator: 'eq', value: 'deferred',
      action: 'sentence', classId: heading?.id,
    });
    ok('A HEADING CANNOT BE CHOSEN for a rule — it carries no retention period and authorises nothing',
      readable(headRule) && /heading/i.test(msgOf(headRule)), msgOf(headRule).slice(0, 130));

    const noClass = await P(`${RULES}/create`, {
      label: 'Files it nowhere', factCode: 'determination', operator: 'eq', value: 'deferred', action: 'sentence',
    });
    ok('A "file it" rule with NO CLASS is refused, in words — it sentences nothing while reading like a decision',
      readable(noClass) && /class/i.test(msgOf(noClass)), msgOf(noClass).slice(0, 130));

    const noQuestion = await P(`${RULES}/create`, {
      label: 'Asks nothing', factCode: 'is_determined', operator: 'is_true', action: 'review', classId: c02,
    });
    ok('A rule that ASKS with no question is refused, in words',
      readable(noQuestion) && /question/i.test(msgOf(noQuestion)), msgOf(noQuestion).slice(0, 130));

    const twoCatchAll = await P(`${RULES}/create`, { label: 'A second catch-all', action: 'sentence', classId: c06 });
    ok('A SECOND ACTIVE CATCH-ALL is refused by the API with a sentence, naming the one that already exists',
      readable(twoCatchAll) && /catch-all/i.test(msgOf(twoCatchAll))
      && /other determined application/i.test(msgOf(twoCatchAll)),
      msgOf(twoCatchAll).slice(0, 150));

    const badValue = await P(`${RULES}/create`, {
      label: 'A determination that does not exist', factCode: 'determination', operator: 'eq',
      value: 'rejected', action: 'sentence', classId: c06,
    });
    ok('…and a value outside the fact’s published set is refused, because a rule that matches nothing is invisible',
      readable(badValue) && /refused|approved/i.test(msgOf(badValue)), msgOf(badValue).slice(0, 140));

    const badOperator = await P(`${RULES}/create`, {
      label: 'Alphabetical retention', factCode: 'determination', operator: 'gte',
      value: 'refused', action: 'sentence', classId: c06,
    });
    ok('…and ordering a TEXT fact is refused — "approved" is not greater than "refused"',
      readable(badOperator) && /text/i.test(msgOf(badOperator)), msgOf(badOperator).slice(0, 140));

    // ---- and now one that works ---------------------------------------------
    const mineLabel = 'Refused — this council keeps them with the subdivisions';
    const made = await P(`${RULES}/create`, {
      label: mineLabel, factCode: 'determination', operator: 'eq', value: 'refused',
      action: 'sentence', classId: c04,
      reason: 'This council files refused applications with the subdivision records.',
    });
    ok('A COUNCIL CAN CREATE A RULE AND POINT IT AT A CLASS', made.status < 300 && made.body?.created === true,
      msgOf(made).slice(0, 150));
    const afterCreate = made.body?.rules || [];
    const mine = afterCreate.find((r) => r.label === mineLabel);
    ok('…and it is marked as this council’s own — the provenance that used to be unreachable',
      /created by this council/i.test(mine?.provenance || '') && mine?.isShipped !== true, mine?.provenance);
    const catchAllRow = afterCreate.find((r) => r.isCatchAll);
    ok('…and it is placed ABOVE the catch-all, because a rule below the catch-all can never fire',
      mine && catchAllRow && mine.seq < catchAllRow.seq && !mine.unreachable,
      `new rule at ${mine?.seq}, catch-all at ${catchAllRow?.seq}`);

    const beforeMove = await lodge('Refused while the council’s own rule is below the shipped one');
    await sentencePass();
    await P(`/api/planning/applications/${beforeMove.id}/determine`,
      { determination: 'refused', refusalReason: 'Setback' });
    ok('It does NOT jump the queue: the shipped rule above it still decides',
      (await sentenceOf(beforeMove.docId))?.class_no === 'FA450-09.06',
      (await sentenceOf(beforeMove.docId))?.class_no);

    // ---- reorder it to the top, and it fires ---------------------------------
    const order = (afterCreate.map((r) => r.id));
    order.splice(0, 0, order.splice(order.indexOf(mine.id), 1)[0]);
    const moved = await P(`${RULES}/reorder`, { ruleIds: order });
    ok('The council’s rule can be moved to the top', moved.status < 300
      && (moved.body || []).find((r) => r.label === mineLabel)?.seq === 1,
      (moved.body || []).map((r) => `${r.seq}:${r.label}`).join(' | ').slice(0, 160));

    const afterMove = await lodge('Refused once the council’s own rule is on top');
    await sentencePass();
    await P(`/api/planning/applications/${afterMove.id}/determine`,
      { determination: 'refused', refusalReason: 'Setback' });
    const firedRow = await sentenceOf(afterMove.docId);
    printSentence('AFTER   the council’s own rule is first', firedRow);
    ok('A RULE A COUNCIL WROTE, POINTED AT ITS OWN CLASS AND MOVED TO THE TOP, FIRES',
      firedRow?.class_no === 'FA450-09.04' && Number(firedRow.retention_years) === 20
      && firedRow?.rule_label === mineLabel,
      `${firedRow?.class_no} via "${firedRow?.rule_label}"`);

    // ---- a rule below the catch-all is reported as unreachable ---------------
    const spare = await P(`${RULES}/create`, {
      label: 'A rule that will be buried', factCode: 'determination', operator: 'eq', value: 'deferred',
      action: 'sentence', classId: c07,
    });
    const spareId = spare.body?.id;
    const buried = (spare.body?.rules || []).map((r) => r.id);
    buried.push(buried.splice(buried.indexOf(spareId), 1)[0]);   // move it last, below the catch-all
    const buriedRules = (await P(`${RULES}/reorder`, { ruleIds: buried })).body || [];
    const dead = buriedRules.find((r) => r.id === spareId);
    ok('A RULE MADE UNREACHABLE BY A CATCH-ALL ABOVE IT IS REPORTED AS UNREACHABLE',
      !!dead?.unreachable && /never fire/i.test(dead.unreachable), dead?.unreachable?.slice(0, 140));
    ok('…and the catch-all itself is not reported as unreachable, nor is anything above it',
      buriedRules.filter((r) => r.unreachable).length === 1,
      buriedRules.filter((r) => r.unreachable).map((r) => r.label).join(', '));

    const spareGone = await P(`/api/disposal/outcome/rules/${spareId}/delete`, {});
    ok('A rule this council created and never used can be removed outright',
      spareGone.status < 300 && !(spareGone.body?.rules || []).some((r) => r.id === spareId), msgOf(spareGone).slice(0, 110));

    // ---- switching a SHIPPED rule off ---------------------------------------
    const shippedRefused = (await G(RULES)).body.find((r) => r.label === 'Refused, withdrawn or cancelled');
    const off = await P(`/api/disposal/outcome/rules/${shippedRefused.id}/active`, { active: false });
    ok('A SHIPPED RULE A COUNCIL DISAGREES WITH CAN BE SWITCHED OFF', off.status < 300 && off.body?.changed === true,
      msgOf(off).slice(0, 140));
    const stillThere = await one(
      `SELECT is_active, is_shipped, label FROM disposal.outcome_rule WHERE id = $1`, [shippedRefused.id]);
    ok('…and it is DEACTIVATED, NOT DELETED — what BTC shipped from FA450 stays legible',
      !!stillThere && stillThere.is_active === false && stillThere.is_shipped === true,
      stillThere ? `is_active=${stillThere.is_active}, is_shipped=${stillThere.is_shipped}` : 'the row is gone');
    ok('…and it is still ON the rules screen, marked off rather than missing',
      (off.body?.rules || []).some((r) => r.id === shippedRefused.id && r.isActive === false));
    const noDelete = await P(`/api/disposal/outcome/rules/${shippedRefused.id}/delete`, {});
    ok('…and it cannot be deleted, with a sentence saying to switch it off instead',
      readable(noDelete) && /switched off/i.test(msgOf(noDelete)), msgOf(noDelete).slice(0, 130));

    // With the council's rule first AND the shipped one off, a refusal now lands
    // where the COUNCIL said. Switch the council's own off too and it falls to
    // the catch-all — which is what "it stops firing" has to mean.
    await P(`/api/disposal/outcome/rules/${mine.id}/active`, { active: false });
    const orphan = await lodge('Refused with every refusal rule switched off');
    await sentencePass();
    await P(`/api/planning/applications/${orphan.id}/determine`,
      { determination: 'refused', refusalReason: 'Setback' });
    const fellToCatchAll = await sentenceOf(orphan.docId);
    printSentence('AFTER   with both refusal rules off', fellToCatchAll);
    ok('A SWITCHED-OFF RULE STOPS FIRING — the refusal falls through to the catch-all',
      fellToCatchAll?.class_no === 'FA450-09.03', fellToCatchAll?.class_no);

    const usedDelete = await P(`/api/disposal/outcome/rules/${mine.id}/delete`, {});
    ok('A council rule that has already DECIDED something cannot be deleted either — the records would lose their explanation',
      readable(usedDelete) && /decided/i.test(msgOf(usedDelete)), msgOf(usedDelete).slice(0, 130));

    // ---- editing a shipped rule retires its confirmation ---------------------
    await P(`/api/disposal/outcome/rules/${shippedRefused.id}/confirm`, {});
    const edited = await P(`/api/disposal/outcome/rules/${shippedRefused.id}/update`, {
      label: 'Refused, withdrawn or cancelled', factCode: 'determination', operator: 'in',
      value: 'refused,withdrawn', action: 'sentence', classId: c06,
      reason: 'FA450-09.06, as read by this council.',
    });
    const editedRow = (edited.body?.rules || []).find((r) => r.id === shippedRefused.id);
    ok('Editing a rule retires its confirmation — a confirmation is about the rule AS IT STOOD',
      edited.status < 300 && editedRow?.needsConfirmation === true, msgOf(edited).slice(0, 130));

    // Put the register back the way section 15 and the shipped order expect it.
    await P(`/api/disposal/outcome/rules/${shippedRefused.id}/active`, { active: true });
    const restore = (await G(RULES)).body;
    await P(`${RULES}/reorder`,
      { ruleIds: [...restore.filter((r) => r.id !== mine.id), ...restore.filter((r) => r.id === mine.id)].map((r) => r.id) });

    // =====================================================================
    section('15. THE NUMBER ON THE SCREEN IS THE NUMBER THAT HAPPENS');
    // -------------------------------------------------------------------------
    // Administration → Disposal Authorities reported "Due for disposal" as
    // `count(record_sentence.state = 'due')`. That is the SENTENCING half's own
    // count and it knows nothing about a hold, an EDRMS custody, a withdrawn
    // class, a superseded authority, an undescribed record or safety rule 1's
    // outcome review — so a council with a GIPA hold over forty records was told
    // "40 due for disposal" while the due list offered none of them, and nothing
    // on either screen connected the two.
    //
    // The fix is NOT a second count with the exclusions written out again: two
    // places independently deciding "may this be destroyed" is precisely what
    // disposal-run.sql.ts exists to prevent. `dueNow` is grouped out of the SAME
    // candidate query the due list and the execution embed, so a third opinion
    // cannot exist. The register's own number is KEPT beside it, because "what
    // has the register sentenced as due" is a different and also real question —
    // and db/disposalintegrationtest.js pins it to the state machine.
    //
    // Asserted with all three exclusions live at once.
    // =====================================================================
    const posBefore = (await G('/api/disposal/position')).body;
    const dueBefore = (await G('/api/disposal/due?limit=500')).body;
    ok('Before anything is in the way, "can be disposed of now" is what the due list offers',
      Number(posBefore?.counts?.dueNow) === Number(dueBefore?.counts?.due ?? 0),
      `dueNow=${posBefore?.counts?.dueNow}, due list=${dueBefore?.counts?.due ?? 0}`);

    /* (1) AN OUTCOME REVIEW. A seventeen-year-old application determined this
     *     morning: the class is applied and the file is held out of the due list
     *     until a person looks. Safety rule 1, made by the ordinary endpoints. */
    const ancient = await lodge('Determined seventeen years after it was lodged');
    await sentencePass();
    await P(`/api/planning/applications/${ancient.id}/determine`,
      { determination: 'refused', determinationDate: plusYears(today, -17), refusalReason: 'Refused long ago' });
    ok('An old determination is held for an outcome review',
      (await sentenceOf(ancient.docId))?.awaiting_outcome_review === true);

    /* (2) A RECORD IN EDRMS CUSTODY. Written straight onto the description
     *     because what is being tested is the CANDIDATE QUERY's treatment of
     *     `custodian`, not the EDRMS integration that sets it. */
    const anyDoc = await one(
      `SELECT m.row_id FROM platform.record_metadata m
         JOIN disposal.record_sentence s ON s.row_id = m.row_id
        WHERE s.state = 'due' AND COALESCE(m.custodian, 'lgerp') <> 'edrms' LIMIT 1`);
    if (anyDoc) {
      /* 0214's `record_metadata_custody_chk`: custody cannot pass to the EDRMS
       * without the number that proves it did — a pointer to nothing is how a
       * council discovers at audit that a capture "succeeded" and nothing is
       * there. So the fixture writes a complete custody row, not a flag. */
      await tdb.query(
        `UPDATE platform.record_metadata
            SET custodian = 'edrms', edrms_record_number = 'CM-TEST-0001', edrms_captured_at = now()
          WHERE row_id = $1`, [anyDoc.row_id]);
    }

    /* (3) A HOLD. A GIPA application over the whole planning register — the one
     *     that produced "40 due for disposal" beside an empty due list. */
    const gipa = await P('/api/disposal/holds', {
      kind: 'gipa', scopeKind: 'register', registerCode: 'planning_application',
      reference: 'GIPA-2026-014', reason: 'Access application over the development files',
    });
    ok('A GIPA hold can be placed over the whole planning register', gipa.status < 300,
      `covering ${gipa.body?.coveredNow ?? '?'} record(s)`);

    const pos = (await G('/api/disposal/position')).body;
    const dueNowList = (await G('/api/disposal/due?limit=500')).body;
    const registerDue = Number((await one(
      `SELECT count(*)::int AS n FROM disposal.record_sentence WHERE state = 'due'`)).n);

    ok('THE SCREEN’S NUMBER IS WHAT THE DUE LIST ACTUALLY OFFERS, with a hold, an EDRMS custody and an outcome review all live',
      Number(pos?.counts?.dueNow) === Number(dueNowList?.counts?.due ?? 0),
      `dueNow=${pos?.counts?.dueNow}, due list offers ${dueNowList?.counts?.due ?? 0}`);
    ok('…and "held" agrees with the due list too',
      Number(pos?.counts?.heldNow) === Number(dueNowList?.counts?.held ?? 0),
      `heldNow=${pos?.counts?.heldNow}, due list held=${dueNowList?.counts?.held ?? 0}`);
    ok('THE REGISTER’S OWN COUNT STILL REPORTS WHAT IT ALWAYS DID — the state machine, unchanged',
      Number(pos?.counts?.due) === registerDue, `${pos?.counts?.due} vs record_sentence.state='due' = ${registerDue}`);
    ok('…and the two numbers now DIFFER, which is the whole point of reporting both',
      Number(pos?.counts?.due) > Number(pos?.counts?.dueNow),
      `${pos?.counts?.due} due in the register, ${pos?.counts?.dueNow} can be acted on`);
    const frozenBy = new Set((pos?.frozen || []).map((f) => f.category));
    ok('…and the screen says WHAT is in the way, by name, for each one',
      frozenBy.has('held') && frozenBy.has('outcome_review')
      && (pos.frozen || []).every((f) => f.count > 0 && String(f.label || '').length > 2 && String(f.reason || '').length > 30),
      (pos?.frozen || []).map((f) => `${f.count} ${f.label}`).join(' · '));
    /* THE HOLD MUST NOT SWALLOW THE OTHER REASONS. A register-wide GIPA hold
     * makes every one of these records `category = 'held'`, so a summary built
     * on the collapsed category would say "14 held" and nothing else — and the
     * day the hold is released the EDRMS record and the outcome-review record
     * still would not be disposable, with nothing having said why. */
    ok('…including the EDRMS custody, which the register-wide hold would otherwise have hidden',
      frozenBy.has('edrms') || !anyDoc, [...frozenBy].join(', '));
    ok('…and the reasons are counted per REASON, not collapsed into the hold',
      (pos?.frozen || []).length >= 3, (pos?.frozen || []).map((f) => f.category).join(', '));

    /* RELEASING A HOLD REQUIRES A REASON, AND THE SERVER IS THE ONE THAT SAYS
     * SO. The staff screen used to ask through `window.prompt`, which cannot
     * require anything — Cancel and an empty box come back identically, and a
     * single space passed the `if (!reason)` guard the screen had. The screen
     * now refuses an empty or whitespace-only answer in its own dialog, and
     * this is the assertion that the SERVER refuses it too, so the requirement
     * survives any client at all. */
    const heldHold = (await G('/api/disposal/holds')).body.find((h) => h.reference === 'GIPA-2026-014');
    if (heldHold) {
      const noReason = await P(`/api/disposal/holds/${heldHold.id}/release`, { reason: '' });
      ok('RELEASING A HOLD WITH NO REASON IS REFUSED, in words a records officer can act on',
        noReason.status >= 400 && /say why|reason/i.test(String(noReason.body?.message ?? '')),
        `HTTP ${noReason.status} — ${String(noReason.body?.message ?? '').slice(0, 110)}`);
      const spaceOnly = await P(`/api/disposal/holds/${heldHold.id}/release`, { reason: '   ' });
      ok('…and whitespace is not a reason either — the one a `prompt` would have accepted',
        spaceOnly.status >= 400, `HTTP ${spaceOnly.status}`);
      const stillHeld = await one(
        `SELECT released_at, release_reason FROM disposal.hold WHERE id = $1`, [heldHold.id]);
      ok('…and the hold is still in force after both refusals — nothing was released on an empty reason',
        !stillHeld?.released_at, stillHeld?.released_at ? 'RELEASED' : 'still in force');
      const released = await P(`/api/disposal/holds/${heldHold.id}/release`, { reason: 'Access application finalised' });
      ok('A hold released WITH a reason keeps that reason on it — it is the evidence, not a formality',
        released.status < 300
        && /finalised/i.test(String((await one(
          `SELECT release_reason FROM disposal.hold WHERE id = $1`, [heldHold.id]))?.release_reason ?? '')));
    }

    // =====================================================================
    section('16. THE RULES SCREEN WORKS FOR EVERY REGISTER THAT PUBLISHES FACTS');
    // -------------------------------------------------------------------------
    // `GET /api/disposal/outcome/entities` has always listed more than one
    // register, and the staff rules tab was hard-wired to `planning_application`
    // — every fetch, the create path and the reorder path. Permits publish the
    // same shape of facts and had NO SCREEN AT ALL: a council could write permit
    // rules through the API and then had nowhere to see them, which is
    // configuration you can make and cannot check.
    //
    // The second half of this section is the part that matters more. A register
    // with no rules has to say what that MEANS, and the meaning is different per
    // register: for planning applications an empty list means the shipped rules
    // have been removed and significant applications are being destroyed at ten
    // years; for permits it means nothing is wrong, because FA450 does not class
    // permits by outcome and LGERP ships none. One generic "no rules yet" would
    // report a correctly-configured council as broken.
    // =====================================================================
    const ents = await G('/api/disposal/outcome/entities');
    const entOf = (code) => (ents.body || []).find((e) => e.entityCode === code);
    ok('The rules screen is offered a CHOICE of registers, not one',
      ents.status < 300 && (ents.body || []).length >= 2,
      (ents.body || []).map((e) => e.entityCode).join(', '));
    ok('…and every one of them names itself, its records and how many facts it answers',
      (ents.body || []).every((e) => String(e.label || '').length > 3
        && String(e.recordLabelPlural || '').length > 3 && Number(e.facts) > 0),
      (ents.body || []).map((e) => `${e.label} (${e.facts} facts)`).join(' · '));

    const permitRules = await G('/api/disposal/outcome/rules/permit');
    ok('PERMITS HAVE NO SHIPPED RULES, and the API answers for them anyway',
      permitRules.status < 300 && Array.isArray(permitRules.body) && permitRules.body.length === 0,
      `HTTP ${permitRules.status}, ${(permitRules.body || []).length} rule(s)`);
    const permitNote = String(entOf('permit')?.noRulesNote ?? '');
    ok('…and the empty list EXPLAINS ITSELF: FA450 does not class permits by outcome, so none ship',
      /FA450/.test(permitNote) && /deliberate|on purpose|rather than unfinished/i.test(permitNote)
      && permitNote.length > 120, permitNote.slice(0, 150));
    ok('…and it says what happens instead, so "no rules" is not read as "not sentenced"',
      /permit type is mapped to/i.test(permitNote) && /Records Mapping/i.test(permitNote));
    ok('…and it is NOT the planning register\u2019s sentence — the meaning of an empty list differs per register',
      permitNote !== String(entOf('planning_application')?.noRulesNote ?? '')
      && /State archive/i.test(String(entOf('planning_application')?.noRulesNote ?? '')));

    // ---- a council writes, reorders and switches off a PERMIT rule ----------
    const PRULES = '/api/disposal/outcome/rules/permit';
    const permitEditor = await G('/api/disposal/outcome/editor/permit');
    const permitFacts = (permitEditor.body?.facts || []).map((f) => f.factCode);
    ok('The rule editor offers the facts a PERMIT answers, not a planning application\u2019s',
      permitEditor.status < 300 && permitFacts.includes('permit_type') && !permitFacts.includes('is_subdivision'),
      permitFacts.join(', '));

    const pRefused = await P(`${PRULES}/create`, {
      label: 'Refused permits', factCode: 'status', operator: 'eq', value: 'refused',
      action: 'sentence', classId: c06,
      reason: 'This council files refused permits with its refused applications.',
    });
    ok('A COUNCIL CAN WRITE A PERMIT RULE THROUGH THE SAME SCREEN',
      pRefused.status < 300 && pRefused.body?.created === true, msgOf(pRefused).slice(0, 140));
    const pCatchAll = await P(`${PRULES}/create`, {
      label: 'Every other permit', action: 'sentence', classId: c07,
      reason: 'The catch-all this council chose for permits.',
    });
    ok('…and a catch-all for permits, which is a separate catch-all from the planning one',
      pCatchAll.status < 300 && (pCatchAll.body?.rules || []).some((r) => r.isCatchAll),
      msgOf(pCatchAll).slice(0, 140));

    const pAfter = pCatchAll.body?.rules || [];
    ok('…both are marked as this council\u2019s own, so the provenance is real for permits too',
      pAfter.length === 2 && pAfter.every((r) => /created by this council/i.test(r.provenance || '')),
      pAfter.map((r) => `${r.seq}:${r.label}`).join(' | '));

    const pOrder = [...pAfter].map((r) => r.id).reverse();
    const pMoved = await P(`${PRULES}/reorder`, { ruleIds: pOrder });
    ok('…they can be REORDERED on the permit register, which is the control the screen could not reach',
      pMoved.status < 300 && (pMoved.body || [])[0]?.id === pOrder[0],
      (pMoved.body || []).map((r) => `${r.seq}:${r.label}`).join(' | '));
    /* AND THE REORDER MUST BE SAYING SOMETHING. Put the catch-all first and the
     * refusal rule below it is unreachable — the same reporting the planning
     * register gets, proving this is one implementation and not a special
     * case bolted on for the second register. */
    ok('…and a permit rule buried under the permit catch-all is reported as unreachable, exactly as a planning one is',
      (pMoved.body || []).filter((r) => r.unreachable).length === 1,
      (pMoved.body || []).filter((r) => r.unreachable).map((r) => r.label).join(', '));

    const pOff = await P(`/api/disposal/outcome/rules/${pAfter[0].id}/active`, { active: false });
    ok('…and one can be SWITCHED OFF, and stays on the screen marked off rather than vanishing',
      pOff.status < 300 && (pOff.body?.rules || []).some((r) => r.id === pAfter[0].id && r.isActive === false),
      msgOf(pOff).slice(0, 120));

    // ---- and the two registers stay separate --------------------------------
    const planningStill = (await G('/api/disposal/outcome/rules/planning_application')).body || [];
    ok('WRITING PERMIT RULES CHANGED NOTHING ON THE PLANNING REGISTER — the rule sets are per register',
      planningStill.length > 0 && !planningStill.some((r) => /permit/i.test(r.label || '')),
      `${planningStill.length} planning rule(s), none of them the permit ones`);
    ok('…and the permit rules are not on the planning register\u2019s list either',
      !planningStill.some((r) => (pAfter || []).some((p) => p.id === r.id)));

    // ---- the SCREEN, read from its source -----------------------------------
    /* A static check, and the established pattern in this repo: the API being
     * right is what sections above prove, and this is what stops the staff
     * screen going back to reading one register while the API answers for
     * several. It reads apps/web/src/DisposalRuns.tsx. */
    /* Comments out, through the ONE shared lexer (db/stripcomments.js), and
       this site needs it in BOTH directions. The first check COUNTS occurrences
       of a hard-wired path and asserts the count is zero — so the sentence
       recording that the hard-wiring was removed, which names the path it
       removed, keeps that count above zero for ever and fails a screen that is
       correct. The three that follow are positives the file's own header quotes
       while explaining them. */
    const runsSrc = stripComments(fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'DisposalRuns.tsx'), 'utf8'));
    ok('The rules tab was really read before anything was concluded from what is missing from it',
      runsSrc.length > 2000, `${runsSrc.length} bytes of code`);
    const hardWired = [...runsSrc.matchAll(/outcome\/(?:rules|editor)\/planning_application/g)].length;
    ok('THE STAFF RULES TAB IS NO LONGER HARD-WIRED TO PLANNING APPLICATIONS',
      hardWired === 0, `${hardWired} hard-wired path(s) left`);
    ok('…it fetches the register list from the server rather than keeping one of its own',
      /outcome\/entities/.test(runsSrc) && /ruleEntities/.test(runsSrc));
    ok('…and offers it as a labelled control, so a council can actually get to the permit rules',
      /aria-label="Which register\u2019s outcome rules"/.test(runsSrc));
    ok('…and the "no rules" sentence comes from the SERVER, so it is the register\u2019s own explanation',
      /noRulesNote/.test(runsSrc) && /entityNote/.test(runsSrc));

    /* Put the permit register back the way it was found, so nothing after this
     * section is reading rules this section wrote. */
    for (const r of (pOff.body?.rules || [])) await P(`/api/disposal/outcome/rules/${r.id}/delete`, {});
    ok('…and the permit rules this section wrote can all be removed again — none of them decided anything',
      ((await G(PRULES)).body || []).length === 0);

    // =====================================================================
    section('13. Two administrators writing rules at the same moment');
    // =====================================================================
    /*
     * `seq` was allocated with an unlocked max()+1:
     *
     *     SELECT COALESCE(max(seq),0) FROM disposal.outcome_rule WHERE entity_code=$1
     *     INSERT ... VALUES (..., max+1, ...)
     *
     * inside a transaction, with nothing holding the register's rule set. Two
     * administrators adding a rule to the same register both read the same max,
     * both insert the same seq, `uq_outcome_rule_seq` rejects the second with a
     * bare 23505, and it reaches the screen that decides how long a development
     * file is kept as a 500 and the words "Something went wrong". The first
     * administrator's rule is in, the second's is not, and nothing on the screen
     * says which.
     *
     * The interleaving is FORCED rather than hoped for. A catch-all is created
     * first, so that adding a conditional rule renumbers the set and therefore
     * UPDATEs the catch-all row. This suite then holds that row open, which parks
     * the first create inside its transaction with its INSERT already done and
     * uncommitted, and the second create walks into exactly the window the defect
     * lives in. Releasing the row lets both finish, the same way every time.
     *
     * The permit register is used because section 12 leaves it empty, and its
     * being empty is itself part of what is tested below: a row lock over "the
     * rules for this entity" locks nothing when there are none, so the first two
     * rules a council ever writes are the pair most likely to collide.
     */
    const RRULES = '/api/disposal/outcome/rules/permit';
    ok('The permit register starts this section empty', ((await G(RRULES)).body || []).length === 0);

    // ---- the case a row lock would not have covered: an EMPTY register ------
    const burstStates = ['draft', 'lodged', 'under_review', 'cancelled'];
    const burst = await Promise.all(burstStates.map((st, i) => P(`${RRULES}/create`, {
      label: `Simultaneous rule ${i + 1}`, factCode: 'status', operator: 'eq', value: st,
      action: 'sentence', classId: c06,
      reason: `Written by administrator ${i + 1} at the same moment as the others.`,
    })));
    ok('FOUR ADMINISTRATORS WRITING THE FIRST RULES AT ONCE ARE ALL ACCEPTED',
      burst.every((r) => r.status < 300 && r.body?.created === true),
      burst.map((r) => `${r.status}:${msgOf(r).slice(0, 60)}`).join(' | '));
    ok('…none of them is shown a database constraint name',
      burst.every((r) => !/violates|duplicate key|uq_outcome_rule/i.test(JSON.stringify(r.body || ''))));
    let rset = (await G(RRULES)).body || [];
    ok('…and the register holds four rules with four different sequence numbers',
      rset.length === 4 && new Set(rset.map((r) => r.seq)).size === 4,
      rset.map((r) => `${r.seq}:${r.label}`).join(' | '));

    // ---- the forced interleaving, on a register that already has rules ------
    const rCatchAll = await P(`${RRULES}/create`, {
      label: 'Every other permit, again', action: 'sentence', classId: c07,
      reason: 'The catch-all, so that adding a conditional rule renumbers the set.',
    });
    ok('A catch-all is in place, so a new conditional rule renumbers the register',
      rCatchAll.status < 300, msgOf(rCatchAll).slice(0, 120));
    const catchAllId = ((rCatchAll.body?.rules) || []).find((r) => r.isCatchAll)?.id;
    ok('…and it can be identified to hold open', !!catchAllId);

    const holder = await tdb.connect();
    let raceA, raceB;
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM disposal.outcome_rule WHERE id=$1 FOR UPDATE`, [catchAllId]);
      // A gets as far as the renumber and stops there, holding its own INSERT
      // uncommitted. B then starts, and on the old code read the same max().
      const pA = P(`${RRULES}/create`, {
        label: 'Administrator A rule', factCode: 'status', operator: 'eq', value: 'approved',
        action: 'sentence', classId: c06, reason: 'Administrator A was first by a fraction of a second.',
      });
      await sleep(600);
      const pB = P(`${RRULES}/create`, {
        label: 'Administrator B rule', factCode: 'status', operator: 'eq', value: 'issued',
        action: 'sentence', classId: c06, reason: 'Administrator B pressed Add at the same moment.',
      });
      await sleep(600);
      await holder.query('COMMIT');
      [raceA, raceB] = await Promise.all([pA, pB]);
    } finally { holder.release(); }

    ok('BOTH SIMULTANEOUS RULES ARE WRITTEN, AND NEITHER ADMINISTRATOR GETS A 500',
      raceA.status < 300 && raceB.status < 300,
      `A ${raceA.status} ${msgOf(raceA).slice(0, 80)} / B ${raceB.status} ${msgOf(raceB).slice(0, 80)}`);
    ok('…and neither is shown "duplicate key" or an index name',
      ![raceA, raceB].some((r) => /violates|duplicate key|uq_outcome_rule/i.test(JSON.stringify(r.body || ''))),
      'the screen that decides how long a development file is kept must not answer with a constraint');

    rset = (await G(RRULES)).body || [];
    ok('…both rules are on the register', rset.length === 7
      && rset.some((r) => r.label === 'Administrator A rule')
      && rset.some((r) => r.label === 'Administrator B rule'),
      rset.map((r) => `${r.seq}:${r.label}`).join(' | '));
    ok('…every rule still has its own sequence number, because order is meaning',
      new Set(rset.map((r) => r.seq)).size === rset.length,
      rset.map((r) => r.seq).join(','));
    ok('…and they run 1..n with no gap, so the screen and the evaluation agree',
      rset.map((r) => Number(r.seq)).sort((a, b) => a - b).join(',')
        === rset.map((_, i) => i + 1).join(','),
      rset.map((r) => r.seq).join(','));
    // A rule below the catch-all can never fire, and the whole placement rule
    // exists to stop that. A create that raced must not land there either.
    const raceCatchAllSeq = Number(rset.find((r) => r.isCatchAll)?.seq ?? 0);
    ok('…and neither of them was parked below the catch-all, where it could never fire',
      rset.filter((r) => /Administrator [AB] rule/.test(r.label)).every((r) => Number(r.seq) < raceCatchAllSeq),
      `catch-all at ${raceCatchAllSeq}`);

    /* Put the permit register back the way section 12 left it. */
    for (const r of rset) await P(`/api/disposal/outcome/rules/${r.id}/delete`, {});
    ok('…and this section cleans up after itself', ((await G(RRULES)).body || []).length === 0);

    // =====================================================================
    section('14. Nothing here reaches a resident');
    // =====================================================================
    const portal = await G('/api/disposal/outcome/queue', null);
    ok('The review queue cannot be read without a signed-in staff session', portal.status === 401 || portal.status === 403,
      `HTTP ${portal.status}`);

    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) { console.log('Failures:'); fails.forEach((f) => console.log('  - ' + f)); }
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('\nThe suite could not finish:', e && e.stack || e);
    await cleanup(admin);
    process.exit(2);
  }
})();
