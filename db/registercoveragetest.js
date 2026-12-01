/* =============================================================================
 * LGERP REGISTER COVERAGE self-test — every module that holds documents can say
 * where they file, and the record itself says what it is filed as.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * db/typemappingtest.js proves that mapping a RECORD TYPE reaches a document.
 * It is green, and it was green while three registers out of eighteen were the
 * only ones a council could map at all. A records specialist put the gap in one
 * sentence:
 *
 *      "applications don't have a mapping to the appropriate
 *       disposal/classification, same with rates notices or any other module
 *       where documents/attachments might live."
 *
 * She was right. `disposal.record_type_of` (0222) had three arms — service
 * request types, application types, permit types — and apps/api/src/disposal/
 * type-registry.ts listed the same three by hand. A rates notice, a property
 * file, a customer file, a hardship application's income statements, a personnel
 * file, a WHS incident report, a waste booking photograph, a venue hire
 * certificate and a knowledge base attachment were all described as records,
 * counted, and exported to an EDRMS — with nowhere for anybody to say how long
 * any of them is kept.
 *
 * ================= WHAT IS ASSERTED, AND WHAT IT PREVENTS ====================
 *
 *  1. EVERY RECORDS REGISTER IS MAPPABLE. The completeness assertion, and the
 *     reason this suite exists: the mappable set is DERIVED from the one list of
 *     blob columns and the one list of register codes, so this fails the day
 *     somebody adds a blob column whose register has no route. A longer
 *     hand-written list would have been the same defect with a later date on it.
 *
 *  2. THE SQL FOLD AND THE TYPESCRIPT FOLD AGREE. 'assessment' and
 *     'rate_assessment' are one register in both, or a council fills in one of
 *     two rows and believes it has finished while half its rate notices go
 *     unclassified.
 *
 *  3. A REGISTER-LEVEL MAPPING SENTENCES A DOCUMENT WITH NO RECORD TYPE. A rate
 *     assessment has no "type" to hang a decision on. One decision for the whole
 *     register has to reach its documents, or the mapping is a preference
 *     nothing acts on.
 *
 *  4. A DOCUMENT INHERITS ITS RECORD'S CLASS, END TO END, through the real
 *     endpoints — for a service request and for a planning application.
 *
 *  5. THE RECORD SAYS ITS OWN SENTENCE. What a council could only see on the
 *     type-configuration screen is on the record, in English, with where it came
 *     from and how many of its documents inherit it. A retention rule nobody can
 *     see on the record is a rule nobody checks.
 *
 *  6. A PER-DOCUMENT OVERRIDE SURVIVES A RE-SENTENCE OF THE TYPE, and is marked
 *     'manual'. One legal advice on an ordinary request genuinely belongs
 *     elsewhere; a mapping change that silently undid that decision would leave
 *     a council believing a document was filed where somebody put it.
 *
 *  7. AN UNMAPPED REGISTER IS COUNTED, NOT SILENTLY UNSENTENCED. "Silently
 *     unsentenced" is what lets a council believe it has finished.
 *
 *  8. A HEADING CANNOT BE CHOSEN FOR A REGISTER MAPPING. 429 of the 1,472
 *     classifications resolve to a heading — a function or an activity carrying
 *     no period and authorising nothing. Choosing one looks like finishing the
 *     work and sentences nothing.
 *
 *  9. OVERRIDING ONTO A SHORTER RETENTION IS REFUSED WITHOUT CONFIRMATION, by
 *     the SAME rule as a resentence and a mapping change — not a third opinion
 *     about what "shorter" means.
 *
 * 10. A MAPPING MADE AFTER THE DOCUMENT WAS FILED SAYS SO ON THE RECORD, and
 *     says it in the SAME words as the Documents list drawn immediately above
 *     it. Mapping a record type does not sentence what is already on the file at
 *     the moment it is saved. The catch-up pass does, on the maintenance tick,
 *     and for that interval the panel printed the new sentence at the top and
 *     "Not sentenced yet" against every document under it. That is what a
 *     mapping which did not work looks like, and it is the state a records
 *     officer is in for the whole of the afternoon they spend mapping.
 *
 * 11. THE RECORD-LEVEL ANSWER IS ON EVERY REGISTER, NOT ON TWO OF THEM. The
 *     classification, the disposal class, the retention and the provenance were
 *     served by one endpoint that two screens call. The Documents list is drawn
 *     on twelve registers and carried none of it, so a rates officer on a rate
 *     assessment could see what each DOCUMENT was filed under and nothing at all
 *     about the record. Asserted over the derived registry rather than a sample,
 *     and word for word against the panel, so a twelfth register added next year
 *     cannot quietly miss out.
 *
 * 12. AND A RECORDS OFFICER CAN APPLY THEIR OWN MAPPING WITHOUT WAITING.
 *     POST /api/disposal/sentence/pass had no caller anywhere in the product, so
 *     the only way to sentence what was already filed was to wait for a
 *     maintenance tick nobody can see. The count it answers with is what a
 *     screen reports, so the count is what is asserted.
 *
 * 13. "WHY IS THE DATE DUE EMPTY?" A records officer read "destroy 2 years
 *     after Completed Date" on a pothole request and found an em dash in every
 *     cell of the column headed DUE. Two correct things were happening and the
 *     screen said neither: the documents were not sentenced yet, and the request
 *     had not been completed, so the date the retention runs from did not exist.
 *     The record now answers WHEN in words, and the crux of what she asked is
 *     asserted end to end: FINALISING THE REQUEST PRODUCES THE DUE DATE WITH
 *     NOBODY TYPING ANYTHING. A class whose date nothing in the product records
 *     says a person must enter it, and a class a person has to review says that,
 *     because "we do not know" is the one answer none of them may read as.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/registercoveragetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
/* The one shared comment stripper, db/stripcomments.js. The line-preserving
   variant, because the two blocks below are parsed by INDENTATION and a comment
   collapsed to a single space would join a key onto the line above it and lose a
   register — which, in a completeness check, goes green. */
const { codeKeepingLines: stripComments } = require('./stripcomments.js');

const TEST_DB = 'lgerp_registercoveragetest';
// 4191, not 4190: port 4190 (sieve) is on the WHATWG fetch BAD PORT list, so
// Node's own fetch refuses it with "bad port" and every assertion in the suite
// would read as a server that never started.
const PORT = 4191;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-regcov-'));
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
const PDF_B64 = Buffer.from('%PDF-1.4\nLGERP register coverage self-test\n', 'ascii').toString('base64');

/* ---------------------------------------------------------------------------
 * THE SOURCE OF TRUTH FOR "WHICH REGISTERS EXIST", READ FROM THE SOURCE.
 *
 * Not from the API — that would be the derivation checking itself. These two
 * files are what a developer edits when they add a place to store a document,
 * and section 1 asserts that every register named in them has a mapping route.
 * Add a blob column with a new register and this suite fails until the
 * derivation covers it, which is exactly the alarm the old hand-written list
 * could never raise.
 * ------------------------------------------------------------------------- */
function registersFromSource() {
  const root = path.join(__dirname, '..', 'apps', 'api', 'src');
  /* COMMENTS OUT, THROUGH THE ONE SHARED LEXER (db/stripcomments.js).
     Both of these files explain their entries in place and both are quoted back
     at length in the comments around them. A commented-out blob column ADDS a
     register to the set section 1 then demands a route for, which fails a product
     that is correct; a commented-out label TAKES one away, which passes a product
     that is not. Neither was armed today, and nothing stopped either. */
  const blobs = stripComments(fs.readFileSync(path.join(root, 'storage', 'attachment-columns.ts'), 'utf8'));
  const regs = stripComments(fs.readFileSync(path.join(root, 'records', 'record-registers.ts'), 'utf8'));

  const fromBlobs = [...blobs.matchAll(/^\s*register:\s*'([a-z_]+)'/gm)].map((m) => m[1]);
  // REGISTER_LABELS is the block that names every register a folded entity_code
  // can produce; its keys are the codes.
  const labelBlock = /export const REGISTER_LABELS[\s\S]*?\n};/.exec(regs)?.[0] ?? '';
  /* ANY indentation, not exactly two spaces. These keys sit one level in today
     and `^\s{2}` said exactly that, which made a formatting habit load-bearing
     for the completeness claim this whole suite exists to make: a prettier run,
     or a block moved one level deeper, would have quietly returned FEWER
     registers, and a completeness check with fewer things to check goes green.
     Both blocks are already bounded to their own object, so any key inside one
     is a register. The `>= 15` floor in section 1 is the other half of this. */
  const fromLabels = [...labelBlock.matchAll(/^\s+([a-z_]+):\s*'/gm)].map((m) => m[1]);
  const aliases = [...(/const REGISTER_ALIASES[\s\S]*?\n};/.exec(regs)?.[0] ?? '')
    .matchAll(/^\s+([a-z_]+):\s*'([a-z_]+)'/gm)].map((m) => [m[1], m[2]]);
  return { registers: [...new Set([...fromBlobs, ...fromLabels])].sort(), aliases, fromBlobs, fromLabels };
}

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(500); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // Every sentencing pass here is run SYNCHRONOUSLY, so no assertion is ever
      // racing a background worker that may or may not have got there.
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
  console.log('LGERP register coverage self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  /* SQL is used for READS, and to reach the two SQL functions directly in
   * section 2 — a fold is a property of the DATABASE and a service that happens
   * to normalise correctly proves nothing about it. No FIXTURE is built in SQL:
   * every request, application, document, mapping, override and sentencing pass
   * below goes through the endpoints a council uses. */
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;

  const sentenceOf = async (rowId) => one(
    `SELECT c.class_no, s.state, s.sentence_source
       FROM disposal.record_sentence s
       JOIN disposal.class c ON c.id = s.class_id
      WHERE s.row_id = $1`, [rowId]);

  const classification = async (number) => one(
    `SELECT cl.id, cl.number, cl.name, cl.class_id FROM disposal.classification cl WHERE cl.number = $1`, [number]);
  const classNoOf = async (classId) => (await one(`SELECT class_no FROM disposal.class WHERE id=$1`, [classId]))?.class_no;

  try {
    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    for (const [route, hint] of [['/api/disposal/registers', 'RecordDisposalController in DisposalModule'],
                                 ['/api/disposal/mapping/overview', 'TypeMappingController in DisposalModule']]) {
      if ((await G(route)).status === 404) {
        console.error(`\n${route} is not mounted — check ${hint}.\n`);
        await cleanup(admin); process.exit(2);
      }
    }

    /* The published entries this suite maps to. All FA450, all single-trigger,
     * all running from the same date (Completed Date) so that two of them can be
     * ORDERED — `disposal.trigger_set_change` proves an ordering only leg by leg
     * on matching trigger identity, and a pair with different triggers would come
     * out 'not_comparable' and prove nothing about longer-vs-shorter. */
    const TEN   = '450.09.08';   // FA450-09.08  destroy 10 years after Completed Date
    const SEVEN = '450.09.05';   // FA450-09.05  destroy  7 years after Completed Date
    const FIVE  = '450.01.02';   // FA450-01.02  destroy  5 years after Completed Date
    const HEADING = '450.12';    // a heading — a function in the authority's tree

    // =====================================================================
    section('1. EVERY RECORDS REGISTER IS MAPPABLE — THE COMPLETENESS CHECK');
    // The one assertion this suite exists for. The mappable set is DERIVED from
    // storage/attachment-columns.ts and records/record-registers.ts, so a blob
    // column added with a register nothing routes fails HERE rather than being
    // discovered by a council whose EDRMS migration finished with a register
    // missing from it.
    // =====================================================================
    const source = registersFromSource();
    const cov = (await G('/api/disposal/registers')).body;
    const byRegister = new Map((cov?.registers || []).map((r) => [r.register, r]));

    ok('The source files name the registers this test then checks — the list was actually read',
      source.registers.length >= 15, `${source.registers.length} registers named in source`);
    /* A FLOOR UNDER EACH HALF, not only under the union. The union is fed by two
       independent scans of two different files, and the label block alone supplies
       twenty of them: if the blob-column scan retired — a renamed key, a
       reformatted entry, a file moved — the union stays comfortably over fifteen
       and the check above goes on passing while a whole class of register has
       stopped being demanded of the product. Which is the same failure the
       floor above exists to prevent, one level in. */
    ok('…and BOTH halves of it were read — the blob columns as well as the labels',
      source.fromBlobs.length >= 5 && source.fromLabels.length >= 15
      && source.fromBlobs.every((r) => source.registers.includes(r)),
      `${source.fromBlobs.length} from attachment-columns.ts, ${source.fromLabels.length} from record-registers.ts`);

    const missing = source.registers.filter((r) => !byRegister.has(r));
    ok('EVERY register a document can be stored against appears in the mappable set',
      missing.length === 0,
      missing.length ? `NOT MAPPABLE: ${missing.join(', ')}` : `${byRegister.size} registers`);

    const noRoute = (cov?.registers || []).filter((r) => !r.mappable || !(r.routes || []).length);
    ok('…and every one of them has a ROUTE — a record type to map, or the register itself',
      noRoute.length === 0, noRoute.map((r) => r.register).join(', ') || 'all routed');

    // The registers the user named by hand, asserted by name. A derivation that
    // is right in general and wrong about rates notices is not the fix she asked
    // for.
    for (const [reg, why] of [
      ['rate_assessment', 'rates notices'],
      ['planning_application', 'development applications'],
      ['property', 'property files'],
      ['customer', 'customer files'],
      ['hr_employee', 'personnel files'],
      ['whs_incident', 'WHS incident files'],
      ['waste_booking', 'waste booking photographs'],
      ['venue_booking', 'venue hire certificates'],
      ['knowledge_base', 'knowledge base attachments'],
    ]) {
      const r = byRegister.get(reg);
      ok(`${why} (${reg}) can be mapped`, !!r?.mappable,
        r ? `${(r.routes || []).map((x) => `${x.entityCode} [${x.kind}]`).join(', ')}` : 'MISSING');
    }

    ok('A typed register maps per TYPE; a register with no type concept maps as a whole',
      byRegister.get('service_request')?.routes?.[0]?.kind === 'type'
      && byRegister.get('rate_assessment')?.routes?.[0]?.kind === 'register',
      `service_request=${byRegister.get('service_request')?.routes?.[0]?.kind}, `
      + `rate_assessment=${byRegister.get('rate_assessment')?.routes?.[0]?.kind}`);

    /* THE TWO KINDS OF ENTITY CODE SHARE ONE COLUMN. A typed register's code is
     * its type table's name and ends in '_type'; a register-level code is the
     * register itself. If those ever collided, one register's mapping would
     * silently govern another register's documents. */
    const typedCodes = (cov?.registers || []).flatMap((r) => (r.routes || []).filter((x) => x.kind === 'type').map((x) => x.entityCode));
    const regCodes = (cov?.registers || []).flatMap((r) => (r.routes || []).filter((x) => x.kind === 'register').map((x) => x.entityCode));
    ok('A typed entity code and a register entity code can never be the same string',
      typedCodes.every((c) => c.endsWith('_type')) && regCodes.every((c) => !c.endsWith('_type'))
      && typedCodes.filter((c) => regCodes.includes(c)).length === 0,
      `${typedCodes.length} typed, ${regCodes.length} register-level`);

    // =====================================================================
    section('2. THE SQL FOLD AND THE TYPESCRIPT FOLD SAY THE SAME THING');
    // 'assessment' and 'rate_assessment' are ONE register, in both places, or a
    // records manager gets two rows to fill in for one register and the day they
    // fill in one of them half the rate notices are unclassified behind a screen
    // that looks finished.
    // =====================================================================
    const disagreements = [];
    for (const [from, to] of source.aliases) {
      const got = (await one(`SELECT disposal.normalise_register($1) AS r`, [from]))?.r;
      if (got !== to) disagreements.push(`${from} -> ${got} (TypeScript says ${to})`);
    }
    ok('Every alias in record-registers.ts folds the same way in SQL',
      disagreements.length === 0, disagreements.join('; ') || `${source.aliases.length} aliases`);

    const unfolded = [];
    for (const r of source.registers) {
      const got = (await one(`SELECT disposal.normalise_register($1) AS r`, [r]))?.r;
      if (got !== r) unfolded.push(`${r} -> ${got}`);
    }
    ok('…and a canonical register code folds to itself rather than to something else',
      unfolded.length === 0, unfolded.join('; ') || 'all stable');

    // =====================================================================
    section('3. A DOCUMENT INHERITS ITS RECORD\'S CLASS — SERVICE REQUEST');
    // End to end through the endpoints a council uses. Nothing here is built in
    // SQL.
    // =====================================================================
    const ten = await classification(TEN);
    const seven = await classification(SEVEN);
    const five = await classification(FIVE);
    const tenNo = await classNoOf(ten.class_id);
    const sevenNo = await classNoOf(seven.class_id);
    const fiveNo = await classNoOf(five.class_id);

    const srType = (await P('/api/sr/types', { name: 'Self-test — abandoned vehicles', isActive: true, locationMode: 'optional' })).body;
    const srReq = (await P('/api/sr/requests', { typeId: srType.id, description: 'A car left on the verge', locationText: '9 Poplar Avenue' })).body;
    const srAtt = (await P(`/api/sr/requests/${srReq.id}/attachments`,
      { filename: 'vehicle.pdf', contentType: 'application/pdf', dataBase64: PDF_B64 })).body;
    ok('A request type, a request and a photograph can all be created through the endpoints',
      !!srType.code && !!srReq.id && !!srAtt?.id, `${srType.code} · ${srReq.referenceNumber}`);

    const saveSr = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: srType.code, classificationId: seven.id })).body;
    ok('That request type can be mapped, and the consequence is stated in English',
      saveSr?.applied === true && /destroy 7 years after/i.test(String(saveSr?.consequence || '')), saveSr?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    let s = await sentenceOf(srAtt.id);
    ok('The photograph on that request inherits the request TYPE\'s class',
      s?.class_no === sevenNo, `${s?.class_no} (expected ${sevenNo})`);

    // =====================================================================
    section('4. …AND A PLANNING APPLICATION, WHICH IS THE ONE SHE OPENED');
    // =====================================================================
    const daType = (await G('/api/planning/types')).body?.find((t) => t.code === 'DA')
      ?? (await G('/api/planning/types')).body?.[0];
    const da = (await P('/api/planning/applications', {
      typeId: daType.id, description: 'Self-test — new dwelling', estimatedCost: 500000 })).body;
    const daAtt = (await P('/api/attachments', {
      entityCode: 'planning_application', recordId: da.id, fileName: 'plans.pdf',
      mimeType: 'application/pdf', dataBase64: PDF_B64 })).body;
    ok('A development application and a document on it can be created through the endpoints',
      !!da?.id && !!daAtt?.id, da?.applicationNumber);

    const saveDa = (await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: daType.code, classificationId: ten.id })).body;
    ok('The application TYPE can be mapped to a classification', saveDa?.applied === true, saveDa?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    s = await sentenceOf(daAtt.id);
    ok('The document on the application inherits the application type\'s class',
      s?.class_no === tenNo, `${s?.class_no} (expected ${tenNo})`);

    // =====================================================================
    section('5. THE RECORD ITSELF SAYS WHAT IT IS FILED AS');
    // The user opened DA-2026/0001 and there was nothing on the record saying
    // what it is filed as or how long it is kept. A retention rule visible only
    // on the type-configuration screen is a rule nobody checks.
    // =====================================================================
    const daPanel = (await G(`/api/disposal/record/planning_application/${da.id}`)).body;
    ok('The record says its classification AND its sentence, in one plain-English line',
      /^450\.09\.08/.test(String(daPanel?.mapping?.sentence || ''))
      && /destroy 10 years after/i.test(String(daPanel?.mapping?.sentence || '')),
      daPanel?.mapping?.sentence);
    ok('…and says WHERE that came from, so an unmapped type is not mistaken for a decision',
      /mapped to it/i.test(String(daPanel?.mapping?.sourceLabel || '')), daPanel?.mapping?.sourceLabel);
    ok('…and where to go and change it',
      (daPanel?.route || []).some((r) => /Application Types/i.test(String(r.configuredAt || ''))),
      daPanel?.route?.[0]?.configuredAt);
    ok('…and how many of its documents actually inherit it',
      daPanel?.totals?.documents === 1 && daPanel?.totals?.inheriting === 1,
      JSON.stringify(daPanel?.totals));
    ok('…and the document is listed with the class it carries, as a sentence not a code',
      daPanel?.documents?.[0]?.classRef === tenNo
      && /destroy 10 years after/i.test(String(daPanel?.documents?.[0]?.phrase || '')),
      `${daPanel?.documents?.[0]?.classRef} — ${daPanel?.documents?.[0]?.phrase}`);

    const srPanel = (await G(`/api/disposal/record/service_request/${srReq.id}`)).body;
    ok('A service request says the same thing about itself',
      srPanel?.mapping?.classRef === sevenNo && srPanel?.totals?.inheriting === 1,
      `${srPanel?.mapping?.sentence} · ${JSON.stringify(srPanel?.totals)}`);
    ok('…and names the record TYPE the decision hangs off',
      srPanel?.recordType?.typeKey === srType.code, srPanel?.recordType?.typeLabel);

    // =====================================================================
    section('6. A REGISTER WITH NO RECORD TYPE — RATES NOTICES');
    // A rate assessment has no "type" to hang a decision on, so the only shape
    // that fits is one decision for the whole register. Until this existed a
    // rates notice could not be mapped at all.
    // =====================================================================
    const assessment = await one(`SELECT id, assessment_number FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`);
    const notice = (await P('/api/attachments', {
      entityCode: 'rate_assessment', recordId: assessment.id, docType: 'Notice',
      fileName: 'rates-notice.pdf', mimeType: 'application/pdf', dataBase64: PDF_B64 })).body;
    ok('A rates notice can be filed against an assessment through the endpoints', !!notice?.id, assessment.assessment_number);

    // 7. is asserted here, before anything is mapped, because it is the state a
    //    council is actually in on the day they install.
    await P('/api/disposal/sentence/pass?limit=500', {});
    let unmappedSentence = await sentenceOf(notice.id);
    let cov2 = (await G('/api/disposal/registers')).body;
    let ra = (cov2?.registers || []).find((r) => r.register === 'rate_assessment');
    ok('With nothing mapped, the rates notice is NOT sentenced — nothing is guessed at',
      !unmappedSentence, unmappedSentence ? unmappedSentence.class_no : 'no sentence row');
    ok('…and its REGISTER is counted as unmapped, with the document counted too',
      ra && ra.mapped === false && ra.documents >= 1 && ra.unmappedDocuments >= 1,
      `mapped=${ra?.mapped} documents=${ra?.documents} unmapped=${ra?.unmappedDocuments}`);
    ok('…and the register-level count rolls up, so a council can see how much is unfiled',
      Number(cov2?.totals?.unmappedWithDocuments || 0) >= 1,
      `${cov2?.totals?.unmappedWithDocuments} register(s) with unmapped documents, `
      + `${cov2?.totals?.unmappedDocuments} document(s)`);

    const raPanelBefore = (await G(`/api/disposal/record/rate_assessment/${assessment.id}`)).body;
    ok('The assessment itself says it is not mapped, rather than showing a blank',
      raPanelBefore?.mapping?.classId == null
      && /nothing is mapped yet/i.test(String(raPanelBefore?.mapping?.sourceLabel || ''))
      // …and says what happens in the meantime. "Not mapped" on its own is how a
      // records officer assumes the worst about documents that are merely
      // waiting for a decision.
      && /unsentenced/i.test(String(raPanelBefore?.mapping?.sourceLabel || '')),
      raPanelBefore?.mapping?.sourceLabel);

    // Now the decision a records manager makes: everything filed against a rate
    // assessment is 450.09.05.
    const saveRa = (await P('/api/disposal/mapping', {
      entityCode: 'rate_assessment', typeKey: null, classificationId: seven.id })).body;
    ok('A REGISTER with no record type can be mapped as a whole',
      saveRa?.applied === true, saveRa?.message);

    await P('/api/disposal/sentence/pass?limit=500', {});
    s = await sentenceOf(notice.id);
    ok('The rates notice is sentenced by that register-level mapping',
      s?.class_no === sevenNo, `${s?.class_no} (expected ${sevenNo})`);

    const raPanel = (await G(`/api/disposal/record/rate_assessment/${assessment.id}`)).body;
    ok('…and the assessment now says so on the record, in English',
      /destroy 7 years after/i.test(String(raPanel?.mapping?.sentence || ''))
      && raPanel?.totals?.inheriting >= 1, raPanel?.mapping?.sentence);
    ok('…and says the decision is the REGISTER\'s, not a record type\'s, because it has none',
      raPanel?.recordType === null && /register is mapped to it/i.test(String(raPanel?.mapping?.sourceLabel || '')),
      raPanel?.mapping?.sourceLabel);

    cov2 = (await G('/api/disposal/registers')).body;
    ra = (cov2?.registers || []).find((r) => r.register === 'rate_assessment');
    ok('…and the register stops being counted as unmapped once it is mapped',
      ra?.mapped === true && ra?.unmappedDocuments === 0,
      `mapped=${ra?.mapped} unmapped documents=${ra?.unmappedDocuments}`);

    // =====================================================================
    section('7. A HEADING CANNOT BE CHOSEN FOR A REGISTER MAPPING');
    // 429 of the 1,472 classifications resolve to a heading — a function or an
    // activity carrying no period and authorising nothing. Choosing one looks
    // like finishing the work and sentences nothing, so it is refused where
    // somebody would choose it.
    // =====================================================================
    const headingCl = await classification(HEADING);
    const rHeading = await P('/api/disposal/mapping', {
      entityCode: 'customer', typeKey: null, classificationId: headingCl.id });
    ok('Mapping a whole register to a heading is refused, and the refusal says why',
      rHeading.status === 400 && /heading/i.test(String(rHeading.body?.message || '')),
      String(rHeading.body?.message || '').slice(0, 110));
    ok('…and nothing was written — the register is still unmapped rather than half-mapped',
      (await all(`SELECT 1 FROM disposal.type_sentence WHERE entity_code='customer'`)).length === 0);

    // =====================================================================
    section('8. ONE DOCUMENT CAN BE FILED SOMEWHERE ELSE, ON PURPOSE');
    // A single document on a request genuinely can belong to a different class.
    // It is a DECISION, so it is recorded as one — and it is not undone by the
    // next person to change that type's mapping.
    // =====================================================================
    const shorter = await P(`/api/disposal/record-document/property.attachment/content/${daAtt.id}/override`,
      { classificationId: five.id });
    ok('Overriding onto a SHORTER retention is refused without explicit confirmation',
      shorter.body?.applied === false && shorter.body?.verdict?.retentionChange === 'shorter',
      String(shorter.body?.message || '').slice(0, 120));
    ok('…and nothing was written — the document keeps the class it had',
      (await sentenceOf(daAtt.id))?.class_no === tenNo);
    ok('…and the refusal is the SAME rule as a resentence, quoting the same comparison',
      /shorter period/i.test(String(shorter.body?.verdict?.reason || '')),
      String(shorter.body?.verdict?.reason || '').slice(0, 100));

    const applied = await P(`/api/disposal/record-document/property.attachment/content/${daAtt.id}/override`,
      { classificationId: five.id, note: 'Legal advice, not an ordinary application document', confirmShorter: true });
    ok('With confirmation it is applied, and recorded as a MANUAL sentence',
      applied.body?.applied === true && applied.body?.sentence?.sentenceSource === 'manual',
      `${applied.body?.sentence?.classNo} (${applied.body?.sentence?.sentenceSource})`);

    const daPanel2 = (await G(`/api/disposal/record/planning_application/${da.id}`)).body;
    ok('The record shows the override as a decision rather than hiding it',
      daPanel2?.totals?.overridden === 1 && daPanel2?.documents?.[0]?.overridden === true,
      JSON.stringify(daPanel2?.totals));

    // THE POINT OF THE OVERRIDE. Re-map the application type — to a LONGER
    // class, so the mapping change itself needs no confirmation — and the
    // override must still be standing afterwards.
    const remap = (await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: daType.code, classificationId: seven.id, confirmShorter: true })).body;
    s = await sentenceOf(daAtt.id);
    ok('A later re-sentence of the TYPE does not touch the document somebody filed by hand',
      s?.class_no === fiveNo && s?.sentence_source === 'manual',
      `${s?.class_no}/${s?.sentence_source} after the type moved to ${sevenNo}`);
    ok('…and the re-sentence does not COUNT it either, so the number it reports is true',
      Number(remap?.resentenced || 0) === 0, `resentenced=${remap?.resentenced}`);

    const back = await P(`/api/disposal/record-document/property.attachment/content/${daAtt.id}/inherit`, {});
    s = await sentenceOf(daAtt.id);
    ok('Removing the override puts the document back onto its record\'s mapping',
      back.body?.applied === true && s?.class_no === sevenNo && s?.sentence_source !== 'manual',
      `${s?.class_no}/${s?.sentence_source}`);

    // =====================================================================
    section('9. NOTHING ALREADY WORKING WAS BROKEN');
    // The mapping overview is another agent's screen and reads the same
    // registry. It must still list every typed register and still count.
    // =====================================================================
    const over = (await G('/api/disposal/mapping/overview')).body;
    ok('The mapping overview still lists the typed registers, with their types',
      (over?.registers || []).filter((r) => (r.types || []).length > 0).length >= 3
      && Number(over?.totals?.types || 0) > 0,
      `${over?.totals?.types} types`);
    ok('…and every register-level entry appears there too, so one screen shows the lot',
      (over?.registers || []).length >= (cov2?.registers || []).length,
      `${(over?.registers || []).length} groups on the mapping screen`);
    const pos = (await G('/api/disposal/position')).body;
    ok('The disposal position still answers, with the unmapped count intact',
      pos?.sentencing && typeof pos.sentencing.unmapped === 'number',
      `remaining=${pos?.sentencing?.remaining} unmapped=${pos?.sentencing?.unmapped}`);

    // A second sentencing pass must change nothing: the pass is idempotent and
    // an override is not a candidate for it.
    const again = (await P('/api/disposal/sentence/pass?limit=500', {})).body;
    ok('A second sentencing pass sentences nothing new — the pass is still idempotent',
      Number(again?.sentenced || 0) === 0, `sentenced=${again?.sentenced}`);

    // =====================================================================
    section('10. A TYPE MAPPED AFTER ITS RECORDS WERE ALREADY FILED');
    // "When I map a service request to a classification and/or disposal, how do
    // I see this in the records within LGERP?" asked by the same records specialist,
    // and the answer had a hole in it. Saving a mapping does not sentence the
    // documents already on the file; the catch-up pass does, on the maintenance
    // tick. In between, this panel showed the new sentence at the top and "Not
    // sentenced yet" against every document under it, while the Documents list
    // drawn immediately ABOVE it, over the same document, said "Will be destroy
    // 7 years after Completed Date". Two answers four centimetres apart, and the
    // one titled Records classification & disposal is the one that reads as the
    // answer.
    //
    // Deliberately the LAST section: it leaves an unsentenced document behind on
    // purpose, and section 9's idempotency assertion has to run before it.
    // =====================================================================
    const lateType = (await P('/api/sr/types',
      { name: 'Self-test mapped after the fact', isActive: true, locationMode: 'optional' })).body;
    const lateReq = (await P('/api/sr/requests',
      { typeId: lateType.id, description: 'Filed before anybody mapped this type', locationText: '11 Poplar Avenue' })).body;
    const lateAtt = (await P(`/api/sr/requests/${lateReq.id}/attachments`,
      { filename: 'filed-before-the-mapping.pdf', contentType: 'application/pdf', dataBase64: PDF_B64 })).body;

    const before = (await G(`/api/disposal/record/service_request/${lateReq.id}`)).body;
    ok('With the type unmapped the document is promised nothing, and a promise is not invented',
      before?.documents?.[0]?.classRef == null && before?.documents?.[0]?.prospective === false
      && Number(before?.totals?.willInherit) === 0,
      JSON.stringify(before?.totals));

    const lateSave = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: lateType.code, classificationId: seven.id })).body;
    ok('The type can be mapped once its records are already in the register',
      lateSave?.applied === true, lateSave?.consequence);

    const promised = (await G(`/api/disposal/record/service_request/${lateReq.id}`)).body;
    // Both halves of what she asked about, as two named facts rather than one
    // run-together line: where the record FILES, and what it is then SENTENCED
    // under. They are set separately and a council coming off Content Manager
    // asks about them separately.
    ok('The record names the classification and the disposal class as two separate facts',
      promised?.mapping?.classificationNumber === SEVEN && promised?.mapping?.classRef === sevenNo,
      `classification ${promised?.mapping?.classificationNumber} · disposal class ${promised?.mapping?.classRef}`);
    ok('…and the document already on the file says what it WILL be filed as, not a blank',
      promised?.documents?.[0]?.classRef === sevenNo && promised?.documents?.[0]?.prospective === true,
      `${promised?.documents?.[0]?.classRef} · prospective=${promised?.documents?.[0]?.prospective}`);
    ok('…counted as about to inherit, not lumped in with documents nothing will ever sentence',
      Number(promised?.totals?.willInherit) === 1 && Number(promised?.totals?.inheriting) === 0,
      JSON.stringify(promised?.totals));
    // The other half of honesty. Saying "will be" must not become a claim that
    // it HAS been: nothing is in the disposal register yet, and the panel has to
    // keep counting it as unsentenced or a council would read the mapping
    // afternoon as finished work.
    ok('…and nothing has actually been written, so the promise is not reported as a sentence',
      !(await sentenceOf(lateAtt.id)) && Number(promised?.totals?.unsentenced) === 1,
      JSON.stringify(promised?.totals));

    const fileView = (await G(`/api/records/file/service_request/${lateReq.id}`)).body;
    const fRow = (fileView?.documents || [])[0], pRow = (promised?.documents || [])[0];
    ok('The Documents list and the classification panel say the SAME thing about the same document',
      fRow?.classRef === pRow?.classRef && fRow?.phrase === pRow?.phrase
      && fRow?.prospective === pRow?.prospective,
      `documents: ${fRow?.classRef}/${fRow?.prospective} · panel: ${pRow?.classRef}/${pRow?.prospective}`);

    await P('/api/disposal/sentence/pass?limit=500', {});
    const settled = (await G(`/api/disposal/record/service_request/${lateReq.id}`)).body;
    ok('Once the pass runs the promise becomes a fact and stops reading as a promise',
      settled?.documents?.[0]?.prospective === false
      && Number(settled?.totals?.inheriting) === 1 && Number(settled?.totals?.willInherit) === 0,
      JSON.stringify(settled?.totals));
    ok('…and the sentence is in the disposal register, under the class the record named',
      (await sentenceOf(lateAtt.id))?.class_no === sevenNo,
      `${(await sentenceOf(lateAtt.id))?.class_no} (expected ${sevenNo})`);


    // =====================================================================
    section('11. THE RECORD-LEVEL ANSWER IS ON EVERY REGISTER THAT HOLDS DOCUMENTS');
    // ---------------------------------------------------------------------
    // She asked it of a service request: "how do I see this in the records
    // within LGERP?" The answer existed on two registers.
    //
    // `RecordSentencePanel` (GET /api/disposal/record/...) is drawn on a service
    // request and on a planning application. The Documents list
    // (GET /api/records/file/...) is drawn on twelve registers, and carried a
    // document's own "Filed under" and nothing at all about the RECORD: no
    // classification, no disposal class, no retention, no provenance. A rates
    // officer on a rate assessment, or an HR officer on a position file, could
    // not see how the record is classified or how long it is kept.
    //
    // Her standing rule is what this section asserts:
    //
    //      "It doesn't matter where you are in the system, the way you map to
    //       the disposal/classification must be the same and clear."
    //
    // So: EVERY register, from the registry that is the authority for the list,
    // and the two endpoints word for word. Asserted against the derived list
    // rather than a sample, so a twelfth register added next year cannot quietly
    // miss out: it fails here on the day it is added.
    // =====================================================================
    const covAll = (await G('/api/disposal/registers')).body;
    const everyRegister = (covAll?.registers || []).map((r) => r.register);
    ok('The registry named the registers this section then checks, so the list was actually read',
      everyRegister.length >= 15, `${everyRegister.length} registers`);

    /* A record id no register holds. The headline is about the RECORD's mapping
     * and its route, which resolve from the register and the record's type; an
     * id nothing matches simply has no type, which is the same shape as a record
     * whose register has none. That is what lets this run over all eighteen
     * without building eighteen fixtures, and section 6 above already proves the
     * real-record case end to end for a rates notice. */
    const NOWHERE = '00000000-0000-4000-8000-0000000000ff';
    const noAnswer = [], disagreed = [], noWayBack = [];
    for (const reg of everyRegister) {
      const panel = await G(`/api/disposal/record/${reg}/${NOWHERE}`);
      const file = await G(`/api/records/file/${reg}/${NOWHERE}`);
      if (panel.status !== 200 || file.status !== 200) {
        noAnswer.push(`${reg} (panel ${panel.status}, file ${file.status})`);
        continue;
      }
      const pm = panel.body?.mapping, fm = file.body?.mapping;
      if (!fm || typeof fm.sourceLabel !== 'string' || !fm.sourceLabel.length) { noAnswer.push(`${reg} (no mapping on the file view)`); continue; }
      // WORD FOR WORD. A records officer who reads "Will be destroy 7 years after
      // Completed Date" on one screen has to read exactly that on the other, so
      // the comparison is on the printed strings and not on the class id.
      // "When it falls due" is in the comparison for the same reason the rest of
      // it is. It is the fact a records officer asks for the moment they have
      // read the retention, and it is the one that used to be a dash on one
      // screen and absent from the other.
      if (pm?.sentence !== fm.sentence || pm?.classRef !== fm.classRef || pm?.phrase !== fm.phrase
          || pm?.sourceLabel !== fm.sourceLabel || pm?.classificationNumber !== fm.classificationNumber
          || (pm?.due || {}).label !== (fm.due || {}).label
          || (pm?.due || {}).detail !== (fm.due || {}).detail) {
        disagreed.push(`${reg}: panel "${pm?.sentence} / ${pm?.sourceLabel} / ${(pm?.due || {}).label}" `
          + `vs file "${fm.sentence} / ${fm.sourceLabel} / ${(fm.due || {}).label}"`);
      }
      // The way out of "not mapped yet" travels with the answer, or the screen
      // that shows it is a dead end on ten registers instead of two.
      if (!(file.body?.route || []).length || !file.body.route[0]?.configuredAt) noWayBack.push(reg);
    }
    ok('EVERY register that can hold documents carries the record-level answer on its Documents list',
      noAnswer.length === 0,
      noAnswer.length ? `no answer: ${noAnswer.join('; ')}` : `${everyRegister.length} registers`);
    ok('…and the Documents list and the classification panel say it in the SAME WORDS, on every one of them',
      disagreed.length === 0,
      disagreed.length ? disagreed.join(' | ') : 'identical on every register');
    ok('…and every one of them names where the decision is made, so no screen is a dead end',
      noWayBack.length === 0, noWayBack.length ? `no route: ${noWayBack.join(', ')}` : 'every register routed');

    /* AND OVER A REAL RECORD WITH A REAL DOCUMENT ON IT. The pair above is the
     * completeness check; this is the one that would catch a headline resolved
     * from the register while the documents under it are resolved from the
     * record's TYPE. Section 10 left this request mapped and sentenced. */
    const bothFile = (await G(`/api/records/file/service_request/${lateReq.id}`)).body;
    const bothPanel = (await G(`/api/disposal/record/service_request/${lateReq.id}`)).body;
    ok('On a real record the file view names the record type the mapping was made on',
      bothFile?.recordType?.typeKey === lateType.code
      && bothFile?.recordType?.typeKey === bothPanel?.recordType?.typeKey,
      `file ${bothFile?.recordType?.typeKey} · panel ${bothPanel?.recordType?.typeKey}`);
    ok('…and prints the same sentence and the same provenance as the panel does',
      bothFile?.mapping?.sentence === bothPanel?.mapping?.sentence
      && bothFile?.mapping?.sourceLabel === bothPanel?.mapping?.sourceLabel
      && /destroy 7 years after/i.test(String(bothFile?.mapping?.sentence || '')),
      bothFile?.mapping?.sentence);
    ok('…and the two agree about how many documents carry the record’s class and how many only will',
      Number(bothFile?.totals?.inheriting) === Number(bothPanel?.totals?.inheriting)
      && Number(bothFile?.totals?.willInherit) === Number(bothPanel?.totals?.willInherit),
      `file ${bothFile?.totals?.inheriting}/${bothFile?.totals?.willInherit} · `
      + `panel ${bothPanel?.totals?.inheriting}/${bothPanel?.totals?.willInherit}`);

    // =====================================================================
    section('12. A RECORDS OFFICER CAN APPLY THEIR OWN MAPPING WITHOUT WAITING');
    // ---------------------------------------------------------------------
    // `POST /api/disposal/sentence/pass` runs one pass in the request and
    // answers with the number it sentenced. It existed from the day it was
    // written with NO CALLER anywhere in the product: a records officer who had
    // just spent an afternoon mapping could not apply their own work and had to
    // wait for a maintenance tick they cannot see. The record now says so in
    // terms ("will inherit it once the next records pass runs"), which made the
    // absence of a button conspicuous rather than hiding it.
    //
    // Asserted as the SHAPE the screen relies on: a count it can report, and a
    // pass that is idempotent so pressing the button twice is not a second
    // sentence.
    // =====================================================================
    const freshType = (await P('/api/sr/types',
      { name: 'Self-test pass-on-demand', isActive: true, locationMode: 'optional' })).body;
    const freshReq = (await P('/api/sr/requests',
      { typeId: freshType.id, description: 'Filed before the mapping, again', locationText: '11 Poplar Avenue' })).body;
    const freshAtt = (await P(`/api/sr/requests/${freshReq.id}/attachments`,
      { filename: 'waiting-for-the-pass.pdf', contentType: 'application/pdf', dataBase64: PDF_B64 })).body;
    await P('/api/disposal/mapping',
      { entityCode: 'service_request_type', typeKey: freshType.code, classificationId: seven.id });

    const waiting = (await G(`/api/records/file/service_request/${freshReq.id}`)).body;
    ok('Before the pass, the Documents list says the document WILL inherit rather than that it has',
      Number(waiting?.totals?.willInherit) === 1 && Number(waiting?.totals?.inheriting) === 0
      && waiting?.documents?.[0]?.prospective === true,
      JSON.stringify(waiting?.totals));

    const ranPass = await P('/api/disposal/sentence/pass?limit=500', {});
    ok('The pass can be run on demand and SAYS HOW MANY it sentenced',
      ranPass.status < 300 && Number(ranPass.body?.sentenced) >= 1
      && Number.isFinite(Number(ranPass.body?.batch)),
      `sentenced ${ranPass.body?.sentenced} of a batch of ${ranPass.body?.batch}`);
    const afterPass = (await G(`/api/records/file/service_request/${freshReq.id}`)).body;
    ok('…and the promise has become a fact on the record the officer was looking at',
      Number(afterPass?.totals?.inheriting) === 1 && Number(afterPass?.totals?.willInherit) === 0
      && (await sentenceOf(freshAtt.id))?.class_no === sevenNo,
      JSON.stringify(afterPass?.totals));
    const secondPress = await P('/api/disposal/sentence/pass?limit=500', {});
    ok('…and pressing it again sentences nothing, so a second press is not a second sentence',
      Number(secondPress.body?.sentenced) === 0, `sentenced ${secondPress.body?.sentenced}`);

    // =====================================================================
    section('13. "WHY IS THE DATE DUE EMPTY?" THE RECORD NOW SAYS WHEN, AND WHY NOT YET');
    // ---------------------------------------------------------------------
    // A records officer opened a pothole request, read "destroy 2 years after
    // Completed Date" at the top of the Records tab, and found an em dash in
    // every cell of the column headed DUE. She asked:
    //
    //      "why is the date due empty? The system should be able to calculate
    //       the correct date due from the metadata of the record"
    //
    // She was right about the metadata. There were TWO reasons for the dash and
    // the screen gave neither: the documents were not sentenced yet, and the
    // Completed Date the retention runs from had not happened because the
    // request was still open. Both are the product working correctly, and both
    // read, in a dash, as a column that is broken.
    //
    // This section walks the whole life of that answer through the endpoints,
    // and the assertion that matters most is the last pair: FINALISING THE
    // REQUEST PRODUCES THE DUE DATE WITH NOBODY TYPING ANYTHING. If that ever
    // stops being true, "not until this request is completed" becomes a promise
    // the product does not keep, which is worse than the dash was.
    // =====================================================================
    const dueType = (await P('/api/sr/types',
      { name: 'Self-test when does this fall due', isActive: true, locationMode: 'optional' })).body;
    const dueReq = (await P('/api/sr/requests',
      { typeId: dueType.id, description: 'Pothole at 9 Poplar Avenue', locationText: '9 Poplar Avenue' })).body;
    const dueAtt = (await P(`/api/sr/requests/${dueReq.id}/attachments`,
      { filename: 'pothole.jpg', contentType: 'image/jpeg', dataBase64: PDF_B64 })).body;
    await P('/api/disposal/mapping',
      { entityCode: 'service_request_type', typeKey: dueType.code, classificationId: seven.id });

    /* STATE ONE: the document is promised a class and nothing is sentenced. The
     * record still has to answer "so when", and the answer is about the EVENT
     * rather than about the pass, because the pass is a minute away and the
     * event may be months. */
    const dPromised = (await G(`/api/disposal/record/service_request/${dueReq.id}`)).body;
    ok('An open request with an unsentenced document still says WHEN it falls due, in words',
      dPromised?.documents?.[0]?.prospective === true
      && dPromised?.mapping?.due?.dueOn === null
      && /completed/i.test(String(dPromised?.mapping?.due?.label || '')),
      `"${dPromised?.mapping?.due?.label}"`);
    ok('…and says nobody has to type anything, which is the difference between waiting and work',
      /nobody has to type anything/i.test(String(dPromised?.mapping?.due?.detail || '')),
      dPromised?.mapping?.due?.detail);
    /* The Documents list is the same answer on the same record, and it is the
     * screen eleven other registers only have. Word for word, because two
     * wordings of one state is how an officer comes to believe there are two. */
    const fPromised = (await G(`/api/records/file/service_request/${dueReq.id}`)).body;
    ok('…and the Documents list one tab away says it in exactly the same words',
      fPromised?.mapping?.due?.label === dPromised?.mapping?.due?.label
      && fPromised?.mapping?.due?.detail === dPromised?.mapping?.due?.detail,
      `file "${fPromised?.mapping?.due?.label}" · panel "${dPromised?.mapping?.due?.label}"`);

    /* STATE TWO: sentenced, and still not due. This is the state the column was
     * showing a dash for, and it is a correct, safe state that can last years.
     * The sentence must be awaiting_trigger with no due date: an unknown trigger
     * date is NULL and NULL never falls due. */
    await P('/api/disposal/sentence/pass?limit=500', {});
    const sentenced = await sentenceOf(dueAtt.id);
    const dWaiting = (await G(`/api/disposal/record/service_request/${dueReq.id}`)).body;
    ok('Once sentenced and still open, the document is awaiting_trigger with NO due date, which is the safe answer',
      sentenced?.state === 'awaiting_trigger'
      && dWaiting?.documents?.[0]?.state === 'awaiting_trigger'
      && dWaiting?.documents?.[0]?.dueOn == null
      && dWaiting?.documents?.[0]?.prospective === false,
      `state=${sentenced?.state} dueOn=${dWaiting?.documents?.[0]?.dueOn}`);
    /* And the row can NAME what it is waiting for. The screen prints
     * "Waiting on Completed Date" off this leg; "awaiting a trigger" without
     * saying which is how somebody signs off a destruction that is not due. */
    ok('…and the row names the date it is waiting for rather than reporting a missing one',
      (dWaiting?.documents?.[0]?.legs || []).length === 1
      && String(dWaiting?.documents?.[0]?.legs?.[0]?.name || '').toLowerCase() === 'completed date',
      JSON.stringify(dWaiting?.documents?.[0]?.legs));
    ok('…and the record-level answer has not changed, because the event still has not happened',
      dWaiting?.mapping?.due?.dueOn === null
      && dWaiting?.mapping?.due?.label === dPromised?.mapping?.due?.label,
      `"${dWaiting?.mapping?.due?.label}"`);

    /* STATE THREE, AND THE CRUX OF WHAT SHE ASKED. Finalise the request through
     * the endpoint an officer uses. NOTHING between the finalise and the date is
     * a person typing.
     *
     * THE TICK IS NOW A BACKSTOP RATHER THAN THE MECHANISM (migration 0253).
     * This used to require that the maintenance tick's own arm moved at least
     * one sentence, because the tick was the only thing that would ever notice.
     * It is not any more: finalising the request changes `finalised_date`, and
     * that column now carries a trigger which recomputes the sentences of the
     * request's own attachments there and then. The date is right the instant
     * the officer presses the button rather than up to a minute later, so the
     * tick correctly finds nothing left to move.
     *
     * It is still run, and the assertion still reads it, for the reason it was
     * written: `disposal.recompute(NULL, NULL, NULL, NULL, true)` is character
     * for character what SentenceBackfillService.recomputeDue() runs every
     * minute, and what matters is that it AGREES with what the finalise already
     * did rather than undoing it. Nothing moved is the proof of agreement. */
    await P(`/api/sr/requests/${dueReq.id}/finalise`, { comment: 'Pothole patched by the roads crew.' });
    const moved = Number((await one(`SELECT disposal.recompute(NULL, NULL, NULL, NULL, true) AS n`))?.n ?? 0);
    /* Both dates as TEXT out of PostgreSQL. `pg` hands a `date` back as a JS
     * Date in the process's own zone, and comparing that against the ISO string
     * the API returns is a test that fails on a timezone rather than on a defect. */
    const finalised = await one(
      `SELECT to_char(finalised_date, 'YYYY-MM-DD') AS d,
              to_char(finalised_date + interval '7 years', 'YYYY-MM-DD') AS due
         FROM property.service_request WHERE id=$1`, [dueReq.id]);
    const expected = { d: finalised.due };
    const dDue = (await G(`/api/disposal/record/service_request/${dueReq.id}`)).body;
    ok('FINALISING THE REQUEST PRODUCES THE DUE DATE BY ITSELF, with nobody typing a date anywhere',
      moved === 0
      && String(dDue?.documents?.[0]?.dueOn || '').slice(0, 10) === String(expected.d).slice(0, 10)
      && dDue?.documents?.[0]?.state === 'sentenced',
      `finalised ${finalised.d} then due ${String(dDue?.documents?.[0]?.dueOn || '').slice(0, 10)} `
      + `(expected ${String(expected.d).slice(0, 10)}); the maintenance tick then moved ${moved} sentence(s), `
      + `which must be none — the date was already right and the two paths agree`);

    /* AND THE JOURNEY BACK, which is the defect migration 0253 exists for: the
     * completion is reversed, so the event the retention runs from has not
     * happened and the record must stop being due. It used to keep the date,
     * because the recompute wrote its own answer into `trigger_dates` and read
     * it back on the next pass as though a person had typed it there. Asserted
     * on the same screens as the finalise above, because a due date that
     * disappears from the register while still showing on a panel is its own
     * kind of wrong answer. */
    const openStatus = await one(
      `SELECT id FROM property.sr_status WHERE COALESCE(is_final,false)=false ORDER BY sort_order LIMIT 1`);
    await P(`/api/sr/requests/${dueReq.id}/status`,
      { statusId: openStatus.id, comment: 'Reopened: the patch failed and the works are not finished.' });
    const dReopened = (await G(`/api/disposal/record/service_request/${dueReq.id}`)).body;
    ok('REOPENING THE REQUEST TAKES THE DUE DATE AWAY AGAIN, because the completion has been undone',
      dReopened?.documents?.[0]?.dueOn == null
      && dReopened?.documents?.[0]?.state === 'awaiting_trigger'
      && dReopened?.mapping?.due?.dueOn === null,
      `document dueOn=${dReopened?.documents?.[0]?.dueOn} state=${dReopened?.documents?.[0]?.state} `
      + `· record "${dReopened?.mapping?.due?.label}"`);
    ok('…and the row goes back to naming the date it is waiting for, as it did before the request was finalised',
      String(dReopened?.documents?.[0]?.legs?.[0]?.name || '').toLowerCase() === 'completed date',
      JSON.stringify(dReopened?.documents?.[0]?.legs));
    // Put it back the way the rest of this section found it.
    await P(`/api/sr/requests/${dueReq.id}/finalise`, { comment: 'Pothole patched by the roads crew.' });
    ok('…and the record itself now answers the question with the date rather than with the event',
      String(dDue?.mapping?.due?.dueOn || '').slice(0, 10) === String(expected.d).slice(0, 10)
      && /^\d\d\/\d\d\/\d{4}$/.test(String(dDue?.mapping?.due?.label || '')),
      `"${dDue?.mapping?.due?.label}"`);
    const fDue = (await G(`/api/records/file/service_request/${dueReq.id}`)).body;
    ok('…and both screens print that date, and the same document date, in the same words',
      fDue?.mapping?.due?.label === dDue?.mapping?.due?.label
      && fDue?.mapping?.due?.detail === dDue?.mapping?.due?.detail
      && String(fDue?.documents?.[0]?.dueOn || '') === String(dDue?.documents?.[0]?.dueOn || ''),
      `file "${fDue?.mapping?.due?.label}" · panel "${dDue?.mapping?.due?.label}"`);

    /* THE OTHER HALF OF THE DISTINCTION, AND THE REASON IT MATTERS.
     *
     * `disposal.trigger_auto_source` supplies exactly three dates and refuses
     * every other one, on purpose: an auto_source naming a source nothing reads
     * would have a records officer believing dates were arriving while the
     * record sat undated for ever. FA450-02.01 runs from DateInactive, which
     * nothing in this product records, so the record must say a PERSON enters
     * it. An officer who cannot tell that apart from "it arrives by itself"
     * either waits for ever or goes looking for a field that does not exist. */
    const manualType = (await P('/api/sr/types',
      { name: 'Self-test a date nobody can supply', isActive: true, locationMode: 'optional' })).body;
    const manualReq = (await P('/api/sr/requests',
      { typeId: manualType.id, description: 'Runs from a date LGERP does not hold', locationText: '11 Poplar Avenue' })).body;
    const inactive = await classification('450.02.01');
    await P('/api/disposal/mapping',
      { entityCode: 'service_request_type', typeKey: manualType.code, classificationId: inactive.id });
    const dManual = (await G(`/api/disposal/record/service_request/${manualReq.id}`)).body;
    ok('A class running from a date NOTHING in the product records says a person has to enter it',
      dManual?.mapping?.due?.dueOn === null
      && /^waiting on: .+/i.test(String(dManual?.mapping?.due?.label || ''))
      && /records officer records it against the document/i.test(String(dManual?.mapping?.due?.detail || '')),
      `"${dManual?.mapping?.due?.label}"`);
    ok('…and it does NOT claim the date arrives by itself, which is the whole point of the distinction',
      !/nobody has to type anything/i.test(String(dManual?.mapping?.due?.detail || '')),
      dManual?.mapping?.due?.detail);

    /* AND A CLASS THAT NO DATE EVER FALLS DUE ON. FA450-21.04 is retained in the
     * agency and requires a person's review. "We do not know" would be the one
     * unacceptable answer: a records officer would go looking for a trigger date
     * to enter against a class that has none by design. */
    const reviewType = (await P('/api/sr/types',
      { name: 'Self-test reviewed by a person', isActive: true, locationMode: 'optional' })).body;
    const reviewReq = (await P('/api/sr/requests',
      { typeId: reviewType.id, description: 'Kept until somebody looks at it', locationText: '11 Poplar Avenue' })).body;
    const reviewed = await classification('450.21.04');
    await P('/api/disposal/mapping',
      { entityCode: 'service_request_type', typeKey: reviewType.code, classificationId: reviewed.id });
    const dReview = (await G(`/api/disposal/record/service_request/${reviewReq.id}`)).body;
    ok('A class a person has to review says so, rather than reading as a date nobody has worked out',
      dReview?.mapping?.due?.dueOn === null
      && /records officer decides/i.test(String(dReview?.mapping?.due?.label || ''))
      && /no date falls due by itself/i.test(String(dReview?.mapping?.due?.detail || '')),
      `"${dReview?.mapping?.due?.label}"`);

    // =====================================================================
    section('14. A REPORT TO COUNCIL IS SENTENCED BY THE BODY IT WAS TABLED AT');
    /* ---------------------------------------------------------------------
     * THE DECISION THIS SECTION IS THE PROOF OF, in the product owner's words:
     *
     *   "The retention class for a report to council: FA450-07.01 is right if
     *    every body in your committee register is councillor-only, and reports
     *    fall to GA28-01 if some have community members, which would need the
     *    mapping split by committee."
     *
     * Both halves have to be true AT ONCE for a council that has some of each,
     * which a register-level mapping cannot do: there is one `type_key IS NULL`
     * row per entity code and nowhere for a second answer to live. Migration 0277
     * records each committee's composition and makes `gov_report` a TYPED register
     * whose types are the bodies (`gov_report_body_type`).
     *
     * Four things are asserted, and the fourth is the one that matters most
     * because a disposal cannot be undone:
     *
     *   a. A report to a COUNCILLOR-ONLY committee files at FA450-07.01 and is
     *      required as State archives.
     *   b. A report to a committee WITH COMMUNITY MEMBERS files at its GA28-01
     *      class, which is a DIFFERENT class in the same register at the same
     *      time. That is the thing that was impossible before.
     *   c. A report to a meeting of the WHOLE COUNCIL is FA450-07.01, with no
     *      composition to record, because the council is comprised of
     *      councillors by definition.
     *   d. A committee whose composition NOBODY HAS RECORDED sentences nothing —
     *      not even when the register has a default, and not even when that
     *      default destroys. It is asserted against a destroying default
     *      deliberately: "unmapped is safe" is only worth asserting in the
     *      arrangement that would otherwise destroy something.
     *
     * Everything below goes through the endpoints a council uses. The committees,
     * the meetings and the reports are the DEMO council's own (seeds 0121-0123),
     * which is the point: this is the data a records officer would be looking at.
     * ------------------------------------------------------------------------- */
    const PATCH = (p, b, t) => api('PATCH', p, b, t);

    const cttees = (await G('/api/governance/committees?all=1')).body || [];
    const works = cttees.find((k) => k.code === 'WORKS');
    const aric = cttees.find((k) => k.code === 'ARIC');
    ok('The demonstration council has a committee register to work from',
      !!works && !!aric, `${cttees.map((k) => k.code).join(', ')}`);

    /* Every committee starts with its composition UNRECORDED, which is the state
     * a real council is in on the day this ships. A default of "councillors only"
     * would have filed every s.355 hall committee's reports as State archives;
     * a default the other way would have put a business paper on a destruction
     * schedule. Neither is a decision anybody made. */
    ok('Every committee starts with its composition NOT recorded, and says so rather than defaulting',
      cttees.every((k) => k.composition === 'unrecorded' && !k.bodyClass),
      cttees.map((k) => `${k.code}=${k.composition}`).join(' '));

    const reports = await all(
      `SELECT r.id::text, r.reference, r.title, m.committee_id::text AS committee_id
         FROM property.gov_report r JOIN property.gov_meeting m ON m.id = r.meeting_id
        ORDER BY r.reference`);
    const worksReport = reports.find((r) => r.committee_id === works.id);
    const aricReport = reports.find((r) => r.committee_id === aric.id);
    const councilReport = reports.find((r) => r.committee_id === null);
    ok('…and reports tabled at a committee, and at a meeting of the whole council, to sentence',
      !!worksReport && !!aricReport && !!councilReport,
      `${worksReport?.reference} (committee) · ${aricReport?.reference} (committee) · ${councilReport?.reference} (council)`);

    /* One document on each, through /api/attachments, which is the route the
     * report screen uses. These are the first documents any of these reports has
     * ever carried on some of them, which is exactly how a council's first
     * attachment arrives. */
    const attach = async (recordId, fileName) => (await P('/api/attachments', {
      entityCode: 'gov_report', recordId, fileName,
      mimeType: 'application/pdf', dataBase64: PDF_B64 })).body;
    const worksDoc = await attach(worksReport.id, 'works-committee-report-annexure.pdf');
    const aricDoc = await attach(aricReport.id, 'audit-committee-report-annexure.pdf');
    const councilDoc = await attach(councilReport.id, 'ordinary-meeting-report-annexure.pdf');
    ok('A document can be filed against a report through the endpoint the report screen uses',
      !!worksDoc?.id && !!aricDoc?.id && !!councilDoc?.id);

    /* ---- The register, as it now appears on the mapping screen -------------- */
    const covGov = (await G('/api/disposal/registers')).body;
    const govRoutes = (covGov?.registers || []).find((r) => r.register === 'gov_report')?.routes || [];
    ok('A report to Council is mapped PER BODY, not as a register — a register-level row has room for one answer',
      govRoutes.length === 1 && govRoutes[0].kind === 'type'
      && govRoutes[0].entityCode === 'gov_report_body_type',
      govRoutes.map((r) => `${r.entityCode} [${r.kind}]`).join(', '));

    const overGov = (await G('/api/disposal/mapping/overview')).body;
    const bodyReg = (overGov?.registers || []).find((r) => r.entityCode === 'gov_report_body_type');
    const bodyKeys = (bodyReg?.types || []).map((t) => t.typeKey);
    ok('…and the bodies offered are the ones the two authorities between them recognise',
      bodyKeys.includes('whole_council') && bodyKeys.includes('sub_committee')
      && bodyKeys.includes('advisory_consultative') && bodyKeys.includes('internal_operational'),
      bodyKeys.join(', '));
    ok('…and "composition not recorded" is NOT offered as a body to map, because it is a data gap and not a type',
      !bodyKeys.some((k) => /unrecorded|not_recorded/.test(String(k))),
      `${bodyKeys.length} bodies`);
    ok('…and the screen sends a records officer to the register where the fact itself is recorded',
      /Committees/i.test(String(bodyReg?.configuredAt || '')), bodyReg?.configuredAt);

    /* ---- (d), first half: nothing is recorded, so nothing is sentenced ------ */
    await P('/api/disposal/sentence/pass?limit=500', {});
    ok('With no composition recorded anywhere, NO report document is sentenced — nothing is guessed at',
      !(await sentenceOf(worksDoc.id)) && !(await sentenceOf(aricDoc.id)),
      'no sentence rows');

    const worksPanelBefore = (await G(`/api/disposal/record/gov_report/${worksReport.id}`)).body;
    ok('…and the report itself says it is not mapped rather than showing a blank',
      worksPanelBefore?.mapping?.classId == null
      && /nothing is mapped yet/i.test(String(worksPanelBefore?.mapping?.sourceLabel || '')),
      worksPanelBefore?.mapping?.sourceLabel);

    /* ---- (c) THE WHOLE COUNCIL ---------------------------------------------
     * No committee, no composition to record, and FA450-07.01 as it plainly is:
     * its scope is "Records relating to the meetings of Council" and the records
     * it lists include "submissions and reports". */
    const fa45007 = await classification('450.07.01');
    const fa45007No = await classNoOf(fa45007.class_id);
    const saveCouncil = (await P('/api/disposal/mapping', {
      entityCode: 'gov_report_body_type', typeKey: 'whole_council', classificationId: fa45007.id })).body;
    ok('A meeting of the whole council can be mapped, with no composition recorded anywhere',
      saveCouncil?.applied === true, saveCouncil?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    let s14 = await sentenceOf(councilDoc.id);
    ok('A REPORT TO A MEETING OF THE WHOLE COUNCIL is FA450-07.01, required as State archives',
      s14?.class_no === fa45007No, `${s14?.class_no} (expected ${fa45007No})`);
    ok('…and that class is the State archives disposition rather than a destruction',
      (await one(`SELECT disposal_action FROM disposal.class WHERE class_no=$1`, [fa45007No]))?.disposal_action
        === 'required_as_state_archive');

    /* ---- (a) A COUNCILLOR-ONLY SUB COMMITTEE --------------------------------
     * FA450-07.01's own note is the whole reason this fact has to be recorded:
     * "A sub-committee of Council is comprised of Council members only." */
    const recWorks = await PATCH(`/api/governance/committees/${works.id}/composition`, {
      composition: 'councillors_only',
      compositionBasis: 'Constituted by resolution of 12 December 2025; all five members are councillors.' });
    ok('A committee can be recorded as comprised of councillors only', recWorks.status === 200,
      JSON.stringify(recWorks.body).slice(0, 80));

    const worksAfter = (await G(`/api/governance/committees/${works.id}`)).body;
    ok('…and the committee record now says WHICH body it is, resolved by the same function the pass uses',
      worksAfter?.retention?.bodyClass === 'sub_committee'
      && worksAfter?.retention?.outstanding === 'none',
      `${worksAfter?.retention?.bodyClass} · ${worksAfter?.retention?.bodyClassLabel}`);
    ok('…and quotes the authority the class rests on, so an officer can check it without leaving the screen',
      /FA450-07\.01/.test(String(worksAfter?.retention?.authorityNote || ''))
      && /comprised of Council members only/i.test(String(worksAfter?.retention?.authorityNote || '')),
      String(worksAfter?.retention?.authorityNote || '').slice(0, 90));
    ok('…and says plainly that the fact is recorded and the CLASS is still nobody\'s decision yet',
      worksAfter?.retention?.mapped === null, 'mapped = null');

    const saveSub = (await P('/api/disposal/mapping', {
      entityCode: 'gov_report_body_type', typeKey: 'sub_committee', classificationId: fa45007.id })).body;
    ok('A councillor-only sub committee can be mapped to FA450-07.01', saveSub?.applied === true, saveSub?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    s14 = await sentenceOf(worksDoc.id);
    ok('A REPORT TO A COUNCILLOR-ONLY COMMITTEE is sentenced to the State archives class',
      s14?.class_no === fa45007No, `${s14?.class_no} (expected ${fa45007No})`);

    const worksMapped = (await G(`/api/governance/committees/${works.id}`)).body;
    ok('…and the committee record says so in one line, without cross-referencing the mapping screen',
      worksMapped?.retention?.mapped?.classNo === fa45007No
      && /state archives/i.test(String(worksMapped?.retention?.mapped?.phrase || '')),
      `${worksMapped?.retention?.mapped?.classNo} · ${worksMapped?.retention?.mapped?.phrase}`);

    /* ---- (d), the sharp half: an UNANSWERED committee resists a DESTROYING
     * default ---------------------------------------------------------------
     * The entity default's scope is "every report whose body class nobody has
     * mapped". An unrecorded composition resolves to no body class at all, so it
     * is not inside that scope and must not inherit it. Set to a class that
     * DESTROYS, because that is the arrangement in which being wrong cannot be
     * undone. */
    const ga2807 = await classification('028.01.00.07');
    const ga2807No = await classNoOf(ga2807.class_id);
    const saveDefault = (await P('/api/disposal/mapping', {
      entityCode: 'gov_report_body_type', typeKey: null, classificationId: ga2807.id })).body;
    ok('The register default can be set to a class that DESTROYS, which is the dangerous arrangement',
      saveDefault?.applied === true && /destroy/i.test(String(saveDefault?.consequence || '')),
      saveDefault?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    const aricUnanswered = await sentenceOf(aricDoc.id);
    ok('AN UNRECORDED COMPOSITION IS SENTENCED BY NOTHING, even with a destroying default in place',
      !aricUnanswered, aricUnanswered ? `SENTENCED TO ${aricUnanswered.class_no}` : 'no sentence row');
    ok('…while the committees that ARE recorded go on being sentenced, so this is not the pass failing',
      (await sentenceOf(worksDoc.id))?.class_no === fa45007No);

    /* AND THE DISPOSAL RUN CANNOT SEE IT. The run's candidate set is
     * `FROM disposal.record_sentence` (disposal/run/disposal-run.sql.ts), so a
     * document with no sentence row cannot appear in a due list, in a proposed
     * run, or in a certificate. Asserted through the endpoints rather than
     * inferred from the absence of a row, because "it cannot be destroyed" is the
     * claim being made and the run is what would destroy it. */
    const due = (await G('/api/disposal/due?register=gov_report&limit=500')).body;
    const dueRows = due?.rows || due?.items || (Array.isArray(due) ? due : []);
    ok('…and it is in NO disposal due list, because there is no sentence for a run to find',
      !dueRows.some((r) => String(r.rowId || r.row_id || '') === String(aricDoc.id)),
      `${dueRows.length} row(s) due in this register`);
    const previewRun = (await P('/api/disposal/runs/preview', { filter: { registerCode: 'gov_report' } })).body;
    const previewRows = previewRun?.rows || previewRun?.items || [];
    ok('…and a proposed disposal run over this register does not contain it either',
      !previewRows.some((r) => String(r.rowId || r.row_id || '') === String(aricDoc.id)),
      `${previewRows.length} candidate(s)`);

    /* ---- (b) A COMMITTEE WITH COMMUNITY MEMBERS ON IT -----------------------
     * FA450-07.00's scope note is what redirects it: "See General Retention and
     * Disposal Authority Administrative records Committees". GA28-01's classes
     * differ by what kind of body it is, so the composition alone is not enough
     * and the product asks the second question. */
    const recAricHalf = await PATCH(`/api/governance/committees/${aric.id}/composition`, {
      composition: 'includes_non_councillors',
      compositionBasis: 'Terms of reference clause 4: three independent external members and two councillors.' });
    ok('A committee can be recorded as NOT councillors only', recAricHalf.status === 200);

    const aricHalf = (await G(`/api/governance/committees/${aric.id}`)).body;
    ok('…and the product says the SECOND question is still outstanding rather than picking a GA28 class itself',
      aricHalf?.retention?.bodyClass === null && aricHalf?.retention?.outstanding === 'character',
      `bodyClass=${aricHalf?.retention?.bodyClass} outstanding=${aricHalf?.retention?.outstanding}`);

    await P('/api/disposal/sentence/pass?limit=500', {});
    ok('…and with only half the answer recorded it is STILL sentenced by nothing',
      !(await sentenceOf(aricDoc.id)),
      'GA28-01 runs from State archives to destroy after 5 years; half an answer cannot pick');

    const recAric = await PATCH(`/api/governance/committees/${aric.id}/composition`, {
      composition: 'includes_non_councillors', bodyCharacter: 'advisory_consultative' });
    ok('…and once the kind of body is recorded too, the body class resolves', recAric.status === 200);

    const ga2808 = await classification('028.01.00.08');
    const ga2808No = await classNoOf(ga2808.class_id);
    const saveAdvisory = (await P('/api/disposal/mapping', {
      entityCode: 'gov_report_body_type', typeKey: 'advisory_consultative', classificationId: ga2808.id })).body;
    ok('An advisory or consultative committee can be mapped to its own GA28-01 class',
      saveAdvisory?.applied === true, saveAdvisory?.consequence);

    await P('/api/disposal/sentence/pass?limit=500', {});
    const aricSentence = await sentenceOf(aricDoc.id);
    ok('A REPORT TO A COMMITTEE WITH COMMUNITY MEMBERS is sentenced to the GA28-01 class, not to FA450-07.01',
      aricSentence?.class_no === ga2808No && aricSentence?.class_no !== fa45007No,
      `${aricSentence?.class_no} (expected ${ga2808No}, and NOT ${fa45007No})`);
    ok('BOTH ANSWERS ARE TRUE AT ONCE IN ONE REGISTER, which is what a register-level mapping could never hold',
      (await sentenceOf(worksDoc.id))?.class_no === fa45007No
      && (await sentenceOf(councilDoc.id))?.class_no === fa45007No
      && aricSentence?.class_no === ga2808No,
      `councillor-only=${fa45007No} · whole council=${fa45007No} · community members=${ga2808No}`);

    /* ---- A REPORT NOT YET LISTED ON A MEETING -------------------------------
     * Nobody knows which body it will go to, so nothing sentences it. Reading the
     * NULL meeting as "the whole council" would file a draft under FA450-07.01 on
     * no evidence and then silently be wrong the day it was listed at a community
     * committee. */
    const draft = (await P('/api/governance/reports', { title: 'Self-test — a report not yet listed' })).body;
    const draftDoc = await attach(draft.id, 'draft-report-annexure.pdf');
    await P('/api/disposal/sentence/pass?limit=500', {});
    ok('A report not yet listed on a meeting is sentenced by nothing, even with a default in place',
      !!draft?.id && !(await sentenceOf(draftDoc.id)),
      `${draft?.reference}: no sentence row`);

    /* ---- THE COMMITTEE RECORD IS NOT A SECOND ROUTE TO A CONFIDENTIAL REPORT
     *
     * The previous delivery closed the hole where the records file view and the
     * disposal record panel authorised on the module permission or on
     * `disposal.view`, and would have handed over a CONFIDENTIAL tender report's
     * file NAME (db/recordfiletest.js §"A report to Council", which is where that
     * rule is proved, account by account). This delivery adds a retention block to
     * the committee record, reachable by a records manager holding admin.config,
     * and the thing it must never become is a third way to the same disclosure.
     *
     * So the block carries COUNTS and nothing else. The demonstration WORKS
     * committee holds a confidential tender report (RPT-00010) with a schedule of
     * tendered rates attached to it, and none of its reference, its title or its
     * document's file name may appear anywhere in this payload. Asserted against
     * the whole serialised response rather than field by field, because a field
     * added later is exactly how this kind of leak comes back. */
    const confidential = await one(
      `SELECT r.id::text, r.reference, r.title,
              (SELECT a.file_name FROM property.attachment a
                WHERE a.entity_code='gov_report' AND a.record_id = r.id LIMIT 1) AS file_name
         FROM property.gov_report r
         JOIN property.gov_meeting m ON m.id = r.meeting_id
        WHERE r.is_confidential AND m.committee_id = $1::uuid
        ORDER BY r.reference LIMIT 1`, [works.id]);
    const worksPayload = JSON.stringify((await G(`/api/governance/committees/${works.id}`)).body || {});
    ok('The committee\'s retention block names NO report — not its reference, its title or a document\'s file name',
      !!confidential
      && !worksPayload.includes(confidential.reference)
      && !worksPayload.includes(confidential.title)
      && (!confidential.file_name || !worksPayload.includes(confidential.file_name)),
      `checked against ${confidential?.reference} "${String(confidential?.title || '').slice(0, 40)}"`);
    ok('…and it counts that report\'s documents all the same, because a count is not a disclosure',
      Number(worksMapped?.retention?.reports || 0) >= 2
      && Number(worksMapped?.retention?.documents || 0) >= 3,
      `${worksMapped?.retention?.reports} reports, ${worksMapped?.retention?.documents} documents, `
      + `${worksMapped?.retention?.documentsSentenced} sentenced`);

    /* AND THE CONFIDENTIAL REPORT'S OWN DOCUMENTS ARE SENTENCED LIKE EVERY OTHER.
     * The record-level read rule gates ONE OFFICER OPENING ONE REPORT'S FILE ON A
     * SCREEN. It deliberately does not touch the sentencing pass, the disposal
     * run, the register counts or the EDRMS export, all of which read
     * platform.record_metadata directly — because a closed-session business paper
     * that nothing could sentence would be the same defect this register was made
     * mappable to fix, wearing a confidentiality label. */
    const confDoc = await attach(confidential.id, 'tender-evaluation-schedule-of-rates.csv');
    await P('/api/disposal/sentence/pass?limit=500', {});
    ok('A CONFIDENTIAL report\'s documents are sentenced by the body class like every other document',
      (await sentenceOf(confDoc.id))?.class_no === fa45007No,
      `${confidential.reference} -> ${(await sentenceOf(confDoc.id))?.class_no} (expected ${fa45007No})`);

  } catch (e) {
    fail++; fails.push('unexpected error');
    console.error('\nUnexpected error:', e && e.stack || e);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:'); fails.forEach((f) => console.log('  · ' + f)); }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
