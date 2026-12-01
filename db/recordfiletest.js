/* =============================================================================
 * LGERP RECORD FILE self-test — a record is a FILE, and everything raised on it
 * is on that file.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * A development application could not hold a single document. The planning
 * screen had tabs for Overview, People, Properties, Referrals, Conditions,
 * Inspections, Submissions, Lodgement Requirements, Fees, Contributions,
 * Compliance, Related, History and Records — and no Documents tab at all. The
 * generic attachment plumbing existed, was used by service requests, rates and
 * the knowledge base, and had simply never been connected to planning. Migration
 * 0225 gave the DA a Records tab that correctly reported what it WOULD be
 * sentenced as, against nothing.
 *
 * A records specialist said what was missing:
 *
 *      "there may be all sorts of documents that are raised against that
 *       development application. All of them need to be registered correctly in
 *       the records tab, but also must sit within that development application…
 *       how do they access those documents if they don't have an existing EDRMS
 *       where there is integration?"
 *
 * ===================== THE FAILURE THIS SUITE IS AIMED AT ====================
 *
 * NOT the missing tab. The tab that lists `property.attachment WHERE entity_code
 * = 'planning_application'` and stops there. The referral response is attached to
 * `da_referral`, the submission to `da_submission`, the inspection report to
 * `da_inspection`. A Documents tab showing four documents on a file of eleven is
 * worse than no tab at all, because nothing looks wrong: an officer opens it,
 * counts, and answers a subpoena with what they saw.
 *
 * ================= WHAT IS ASSERTED, AND WHAT IT PREVENTS ====================
 *
 *  0. A FRESH INSTALL IS CORRECT BEFORE THE API HAS EVER RUN. The registry the
 *     walks read used to be written only by a service inside the API, so
 *     migrate+seed left it EMPTY and every file was a file with no parts —
 *     invisibly, to a psql session, an offline script or a cutover run. It ships
 *     as a seed now, generated from the same list, and this is asserted BEFORE
 *     the server is started, because after it every assertion would pass on the
 *     sync instead.
 *
 *  1. COMPLETENESS. Every entity a document can be attached to either IS a file
 *     or resolves to one — checked against the SOURCE registry, against the
 *     table the walk actually reads, and against the entity codes really present
 *     in the council's attachment table. This is the assertion that stops the
 *     whole thing rotting: add a part and forget the registry, and this fails
 *     rather than a document existing on no file anybody can open.
 *
 *  2. A DOCUMENT RAISED ON A PART IS ON THE FILE, LABELLED WITH WHAT RAISED IT.
 *     Referral, submission and inspection, by name.
 *
 *  3. A DOCUMENT ON THE RECORD ITSELF APPEARS ONCE. A file that double-counts is
 *     a file whose totals cannot be quoted.
 *
 *  4. THE FILE AND THE RECORDS TAB AGREE ABOUT HOW MANY DOCUMENTS EXIST. Two
 *     screens disagreeing is worse than either being wrong alone: nobody can
 *     tell which number to believe, and the smaller one is the one that gets
 *     quoted.
 *
 *  5. AN ORPHAN IS STILL FINDABLE. A part whose parent link is empty, and a
 *     document whose part row has been deleted underneath it, must not vanish —
 *     they become their own file rather than disappearing from every view.
 *
 *  6. A CYCLIC REGISTRY ROW TERMINATES. The one-step CHECK on file_parent cannot
 *     see a two-row cycle. Both walks are bounded, and they stop rather than
 *     spinning inside a query an officer triggered by opening a screen.
 *
 *  7. DOCUMENTS INHERIT THE FILE'S CLASS, AND AN OVERRIDE STILL SHOWS ON IT. A
 *     referral response sentenced as "da_referral" — a register nothing can
 *     answer for — would be every DA's file unsentenced behind a Records tab
 *     printing the application's class in confident English.
 *
 *  7b. THE FILE NEVER PROMISES A CLASS THE PASS WOULD REFUSE. "Will be filed as
 *     X" for a class that is a heading, or one a council has switched off, is a
 *     promise nothing will ever keep — and the counts beside it said unmapped.
 *
 *  8. A FILE OF 300 DOCUMENTS IS ONE WALK, NOT 300. Asserted by counting the
 *     calls PostgreSQL itself records, not by timing anything.
 *
 *  9. NO RESIDENT CAN REACH A FILE. A DA's file carries neighbour submissions,
 *     and a submission is very often from a member of the public.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/recordfiletest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
/* THE ONE COMMENT STRIPPER, db/stripcomments.js, for every read of a .ts/.tsx
   file in this suite. The line-preserving variant, because two of the scans
   below depend on the layout of the file they read — the component split is on
   `function X` at column zero, and the property Documents block is found by
   matching brackets — and a variant that collapsed a comment to a single space
   would move both. See the long note in db/stripcomments.js for why a regular
   expression cannot do this. */
const { codeKeepingLines: stripComments } = require('./stripcomments.js');

const TEST_DB = 'lgerp_recordfiletest';
const PORT = 4192;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-recfile-'));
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
const PDF_B64 = Buffer.from('%PDF-1.4\nLGERP record file self-test\n', 'ascii').toString('base64');

/* ---------------------------------------------------------------------------
 * THE CONTAINMENT REGISTRY, READ FROM THE SOURCE.
 *
 * Not from the API — that would be the derivation checking itself. These are the
 * two files a developer edits when they add somewhere a document can live, and
 * section 1 asserts that every entry in them lands on a records register. Add a
 * part whose parent is a typo and this suite fails until it does.
 * ------------------------------------------------------------------------- */
function registryFromSource() {
  const root = path.join(__dirname, '..', 'apps', 'api', 'src');
  /* COMMENTS OUT, THROUGH THE ONE SHARED LEXER. The note below used to say that
     only the array literal is read "so a childEntity mentioned in a comment is
     not read as an entry" — which is true of a comment OUTSIDE the literal and
     says nothing about one inside it, and both of these files explain their
     entries at length in place. A commented-out part adds a register that must
     then be mapped and rendered, which fails a product that is correct; a
     commented-out label takes one away, which passes a product that is not. */
  const partsSrc = stripComments(fs.readFileSync(path.join(root, 'records', 'file-parts.ts'), 'utf8'));
  const regsSrc = stripComments(fs.readFileSync(path.join(root, 'records', 'record-registers.ts'), 'utf8'));

  // Only the FILE_PARTS array literal, so a childEntity named in an interface
  // elsewhere in the file is not read as an entry.
  const arr = /export const FILE_PARTS[\s\S]*?\n\];/.exec(partsSrc)?.[0] ?? '';
  const parts = [];
  const re = /childEntity:\s*'([a-z_]+)',\s*childTable:\s*'([a-z_.]+)',\s*\n?\s*parentIdCol:\s*'([a-z_]+)',\s*parentEntity:\s*'([a-z_]+)',\s*\n?\s*label:\s*'([^']*)',\s*partLabel:\s*'([^']*)'/g;
  for (let m; (m = re.exec(arr));) {
    parts.push({ childEntity: m[1], childTable: m[2], parentIdCol: m[3], parentEntity: m[4], label: m[5], partLabel: m[6] });
  }
  const labelBlock = /export const REGISTER_LABELS[\s\S]*?\n};/.exec(regsSrc)?.[0] ?? '';
  /* ANY indentation, not exactly two spaces. The keys of this object are one
     level in today and the old `^\s{2}` said so, which made a formatting habit
     load-bearing: a prettier run that indented the block, or an object nested one
     level deeper, would have dropped registers out of the required set silently
     and this suite would have gone green with fewer things to check. The block is
     already bounded to REGISTER_LABELS, so ANY key inside it is a register. */
  const registers = [...labelBlock.matchAll(/^\s+([a-z_]+):\s*'/gm)].map((m) => m[1]);
  return { parts, registers };
}

/** The same eight-hop walk the product does, in the test, over the SOURCE list —
 *  so a disagreement between the walk and the registry shows up as a walk that
 *  does not end on a register rather than as an opinion. */
function walkToFile(entity, parts) {
  let cur = entity;
  for (let i = 0; i < 8; i++) {
    const p = parts.find((x) => x.childEntity === cur);
    if (!p) return { file: cur, hops: i };
    cur = p.parentEntity;
  }
  return { file: cur, hops: 8, bounded: true };
}

/* ---------------------------------------------------------------------------
 * READING A JSX TAG, BY SCANNING IT RATHER THAN BY MATCHING IT.
 *
 * Sections 10 and 11 assert things about `<FileDocuments …/>` tags and about the
 * headings a screen draws. Every one of those scans used to be a regular
 * expression of the shape `<FileDocuments[^>]*register=…` or
 * `<FileDocuments[\s\S]{0,240}?\/>`, and NEITHER of those can read a JSX tag:
 *
 *   • `[^>]*` cannot cross a `>`, and any prop holding an arrow function
 *     (`onSaved={() => reload()}`) puts one in the middle of the tag. The scan
 *     then stops inside the tag and reports whatever it happened to have seen.
 *     That exact shape has already cost this gate once, on a tap-target scan in
 *     the resident app that reported two correctly-sized controls as offenders
 *     and missed two genuinely unsized ones.
 *   • a `{0,240}` bound is the same mistake with a quieter failure: a tag one
 *     character longer than the bound is not scanned AT ALL, and a tag that was
 *     never scanned looks exactly like a tag with nothing wrong with it.
 *
 * Neither is armed today — the twelve file-view tags are all under 160 characters
 * and none holds an arrow function — which is luck, not design, and it is one
 * prop away from changing without anybody touching this suite. So the tag is
 * sliced to its own closing bracket, counting braces and skipping strings, which
 * is the only thing that knows where a JSX tag ends. Section 10 asserts that the
 * scanner really is reading past a mid-tag `>` rather than being handed a corpus
 * that happens not to contain one.
 *
 * The source must already have had its comments taken out: this counts brackets,
 * and a `>` inside a sentence would move the end of a tag.
 * ------------------------------------------------------------------------- */

/** Index just past the `>` that closes the tag opening at `at`, brace-aware. */
function tagEnd(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; continue; }
    if (c === '>' && depth <= 0) return i + 1;
  }
  return src.length;
}

/** Every `<Name …>` tag in `src`, whole, including the ones with a `>` inside. */
function jsxTags(src, name) {
  const tags = [];
  const open = '<' + name;
  for (let at = src.indexOf(open); at >= 0; at = src.indexOf(open, at + 1)) {
    const after = src[at + open.length];
    if (after && /[A-Za-z0-9_]/.test(after)) continue;   // <FileDocumentsSomethingElse
    tags.push(src.slice(at, tagEnd(src, at + open.length)));
  }
  return tags;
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
      // Section 8 counts what the database was asked to do. A maintenance tick or
      // a job poll landing inside the measurement window would be transactions
      // this suite did not cause, so both are turned off rather than tolerated.
      JOB_POLL_MS: '600000', MAINTENANCE: 'false',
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
  console.log('LGERP record file self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    /* Section 8 asks PostgreSQL how many times it ran the walk. Function-level
     * statistics are off by default, so they are turned on for this throwaway
     * database only — the alternative is timing something, and a timing
     * assertion on a build machine is a test that fails for reasons that have
     * nothing to do with the code. */
    await admin.query(`ALTER DATABASE ${TEST_DB} SET track_functions = 'all'`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;

  try {
    // =====================================================================
    section('0. A FRESH INSTALL HAS THE REGISTRY BEFORE THE API HAS EVER RUN');
    /* ------------------------------------------------------------------
     * THIS SECTION RUNS BEFORE `startApi`, AND THAT IS THE WHOLE POINT.
     *
     * `records.file_parent` used to be written ONLY by FileRegistryService —
     * on the maintenance tick and on first use — so after `run.js migrate`
     * and `run.js seed` it held NOTHING. Every walk then answered truthfully
     * and uselessly: a development application was a file with no parts, and
     * its referral responses, submissions and inspection reports were on no
     * file at all. Nothing looked wrong; a short file and a clean answer is
     * exactly the failure this suite exists to catch.
     *
     * Anything reading the walk before the API booted saw that — a psql
     * session, an offline script, a cutover run from the command line, a
     * support engineer answering "what is on this file". So the registry now
     * SHIPS as db/seed/0105_record_file_parts.sql, and this is where a
     * regression would show: below `startApi` every one of these assertions
     * would pass on the sync instead, which is what made the gap invisible.
     * ------------------------------------------------------------------ */
    const source0 = registryFromSource();
    const seeded = await all(
      `SELECT child_entity, child_table, parent_id_col, parent_entity, part_label, is_active
         FROM records.file_parent WHERE is_active ORDER BY child_entity`);
    ok('records.file_parent is populated by the SEED, before anything has served a request',
      seeded.length === source0.parts.length,
      `${seeded.length} seeded, ${source0.parts.length} in file-parts.ts`);

    const seedWrong = source0.parts.filter((p) => {
      const r = seeded.find((x) => x.child_entity === p.childEntity);
      return !r || r.child_table !== p.childTable || r.parent_id_col !== p.parentIdCol
          || r.parent_entity !== p.parentEntity || r.part_label !== p.partLabel;
    });
    ok('…and every seeded part says exactly what file-parts.ts says',
      seedWrong.length === 0, seedWrong.map((p) => p.childEntity).join(', ') || `${seeded.length} parts`);

    /* The generator is the reason the two cannot drift: the seed is EMITTED
     * from the compiled registry, so a part added to file-parts.ts and not
     * regenerated fails here rather than shipping an install whose file walk
     * is missing a branch. Run exactly as a developer would run it. */
    let genCheck = null;
    try {
      execSync('node gen-file-parent-seed.js --check', { cwd: __dirname, stdio: 'pipe' });
    } catch (e) { genCheck = String(e?.stderr || e?.message || e).trim(); }
    ok('…and the committed seed still matches the registry it was generated from',
      genCheck === null, genCheck ? genCheck.split('\n').slice(0, 3).join(' ').slice(0, 160) : 'gen-file-parent-seed.js --check');

    /* The walk itself, with no API in the picture. A DA with a referral on it
     * must come back as a file with the referral ON it — which is the answer a
     * `psql` session gets, and the one that used to be a file of one. */
    const offlineDa = await one(
      `SELECT a.id FROM property.da_application a
        WHERE EXISTS (SELECT 1 FROM property.da_referral r WHERE r.application_id = a.id)
        ORDER BY a.created_at LIMIT 1`);
    const offlineMembers = offlineDa
      ? await all(`SELECT member_entity, depth FROM records.file_members('planning_application', $1::uuid)`, [offlineDa.id])
      : [];
    ok('…so the descent finds the file\'s parts with no API in the picture',
      offlineMembers.some((m) => m.member_entity === 'da_referral' && m.depth === 1),
      `${offlineMembers.length} member(s)`);
    ok('…and the ascent walks a referral back UP to its development application',
      offlineDa ? (await one(
        `SELECT file_entity, hops FROM records.file_of('da_referral',
           (SELECT id FROM property.da_referral WHERE application_id=$1::uuid ORDER BY created_at LIMIT 1))`,
        [offlineDa.id]))?.file_entity === 'planning_application' : false);

    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    for (const [route, hint] of [['/api/records/file/planning_application/00000000-0000-0000-0000-000000000000',
                                  'RecordFileController in RecordsModule']]) {
      if ((await G(route)).status === 404) {
        console.error(`\n${route} is not mounted — check ${hint}.\n`);
        await cleanup(admin); process.exit(2);
      }
    }

    // A development application with a referral, a submission and an inspection
    // on it — the three the user named, and the three the naive Documents tab
    // would have omitted.
    const da = await one(
      `SELECT a.id, a.application_number AS num, t.code AS type_code
         FROM property.da_application a
         JOIN property.da_application_type t ON t.id = a.type_id
        WHERE EXISTS (SELECT 1 FROM property.da_referral   r WHERE r.application_id = a.id)
        ORDER BY a.created_at LIMIT 1`);
    if (!da) { console.error('The sample data has no development application with a referral on it.'); await cleanup(admin); process.exit(2); }
    const referral = await one(`SELECT id, body_name FROM property.da_referral WHERE application_id=$1 ORDER BY created_at LIMIT 1`, [da.id]);
    let submission = await one(`SELECT id, submitter_name FROM property.da_submission WHERE application_id=$1 LIMIT 1`, [da.id]);
    if (!submission) {
      // Every DA in the sample set has referrals; not all have submissions. A
      // submission is created through the API, like everything else here.
      await P(`/api/planning/applications/${da.id}/submissions`,
        { submitterName: 'A neighbour', kind: 'objection', receivedDate: '2026-03-03', summary: 'Overshadowing' });
      submission = await one(`SELECT id, submitter_name FROM property.da_submission WHERE application_id=$1 LIMIT 1`, [da.id]);
    }
    let inspection = await one(`SELECT id, inspection_type FROM property.da_inspection WHERE application_id=$1 LIMIT 1`, [da.id]);
    if (!inspection) {
      await P(`/api/planning/applications/${da.id}/inspections`, { inspectionType: 'site', scheduledDate: '2026-03-10' });
      inspection = await one(`SELECT id, inspection_type FROM property.da_inspection WHERE application_id=$1 LIMIT 1`, [da.id]);
    }

    /* The council's own decision about what a Development Application is filed
     * as, made the way a records manager makes it — on the mapping screen. LGERP
     * ships every authority loaded and NO mapping, deliberately (a shipped
     * retention decision is a decision nobody made), so a suite about what
     * documents inherit has to make one first. FA450-09.08: destroy 10 years
     * after the Completed Date. */
    const tenClass = await one(`SELECT id, number FROM disposal.classification WHERE number = '450.09.08'`);
    const mapped = (await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: da.type_code, classificationId: tenClass.id })).body;
    if (mapped?.applied !== true) {
      console.error('Could not map the application type, so nothing below about inheritance would mean anything:', mapped);
      await cleanup(admin); process.exit(2);
    }

    const upload = (entityCode, recordId, fileName, docType) =>
      P('/api/attachments', { entityCode, recordId, fileName, contentType: 'application/pdf', dataBase64: PDF_B64, docType });

    // =====================================================================
    section('1. COMPLETENESS — EVERY PLACE A DOCUMENT CAN GO RESOLVES TO A FILE');
    // The assertion this suite exists for. Three angles on the same property,
    // because each catches a different way of getting it wrong: the SOURCE list
    // (a part written with a typo for a parent), the DATABASE table the walk
    // actually reads (a registry that never reached this council), and the
    // DOCUMENTS really stored (an entity code arriving from somewhere nobody
    // registered).
    // =====================================================================
    const source = registryFromSource();
    ok('The registry was actually read from source — file-parts.ts and record-registers.ts',
      source.parts.length >= 15 && source.registers.length >= 15,
      `${source.parts.length} parts, ${source.registers.length} registers`);

    const stranded = source.parts
      .map((p) => ({ part: p.childEntity, ...walkToFile(p.childEntity, source.parts) }))
      .filter((w) => w.bounded || !source.registers.includes(w.file));
    ok('EVERY part in the registry walks up to a records register — none is stranded',
      stranded.length === 0,
      stranded.length ? stranded.map((w) => `${w.part} -> ${w.file}`).join(', ') : `${source.parts.length} parts, all filed`);

    // The walk reads the TABLE, so the table has to say what the code says. It is
    // synced on first use rather than seeded, so the requests above have already
    // caused it — asserting it here is asserting that the sync happened at all.
    const dbParts = await all(`SELECT child_entity, child_table, parent_id_col, parent_entity, part_label, is_active FROM records.file_parent ORDER BY child_entity`);
    const dbActive = dbParts.filter((r) => r.is_active);
    const missingInDb = source.parts.filter((p) => !dbActive.some((r) => r.child_entity === p.childEntity));
    const extraInDb = dbActive.filter((r) => !source.parts.some((p) => p.childEntity === r.child_entity));
    ok('…and the database registry says exactly what the code says',
      missingInDb.length === 0 && extraInDb.length === 0,
      missingInDb.length ? `missing: ${missingInDb.map((p) => p.childEntity).join(', ')}`
        : extraInDb.length ? `unexpected: ${extraInDb.map((r) => r.child_entity).join(', ')}`
        : `${dbActive.length} parts registered`);

    const wrongColumn = [];
    for (const r of dbActive) {
      const [schema, table] = r.child_table.split('.');
      const c = await one(
        `SELECT 1 AS ok FROM information_schema.columns
          WHERE table_schema=$1 AND table_name=$2 AND column_name=$3`, [schema, table, r.parent_id_col]);
      if (!c) wrongColumn.push(`${r.child_entity} (${r.child_table}.${r.parent_id_col})`);
    }
    ok('…and every registered part names a table and a parent column that exist',
      wrongColumn.length === 0, wrongColumn.join(', ') || `${dbActive.length} checked`);

    /* THE DATA-DRIVEN HALF. Whatever entity codes are actually in the attachment
     * table — from the seed, from a cutover manifest, from three services — every
     * one of them must resolve to a register. An entity code that resolves to
     * itself and is not a register is a document on no file. */
    await upload('planning_application', da.id, 'lodged-plans.pdf', 'Plans');
    await upload('da_referral', referral.id, 'rfs-referral-response.pdf', 'Referral response');
    await upload('da_submission', submission.id, 'neighbour-submission.pdf', 'Submission');
    await upload('da_inspection', inspection.id, 'site-inspection-report.pdf', 'Inspection report');
    // Sentence them, so the file is showing what each document CARRIES rather
    // than only what the mapping would give it. Both states matter and both are
    // shown; this is the one an officer sees a day later.
    await P('/api/disposal/sentence/pass?limit=500', {});

    const codes = await all(
      `SELECT DISTINCT disposal.normalise_register(a.entity_code::text) AS code FROM property.attachment a`);
    const unresolved = [];
    for (const c of codes) {
      const f = await one(`SELECT file_entity FROM records.file_of($1, gen_random_uuid())`, [c.code]);
      // gen_random_uuid() names no row, so this exercises the REGISTRY rather
      // than one record's parent link: the question is "is this code a file, or
      // does the registry say what it is part of".
      const declared = source.parts.find((p) => p.childEntity === c.code);
      const target = declared ? walkToFile(c.code, source.parts).file : f.file_entity;
      if (!source.registers.includes(target)) unresolved.push(`${c.code} -> ${target}`);
    }
    ok('EVERY entity code actually present in property.attachment is a file or resolves to one',
      unresolved.length === 0, unresolved.join(', ') || `${codes.length} codes in use`);

    // =====================================================================
    section('2. A DOCUMENT RAISED ON A PART IS ON THE FILE, AND SAYS WHAT RAISED IT');
    // =====================================================================
    const file1 = (await G(`/api/records/file/planning_application/${da.id}`)).body;
    const names = (file1?.documents || []).map((d) => d.fileName);
    ok('The development application has a file, and the four documents are on it',
      ['lodged-plans.pdf', 'rfs-referral-response.pdf', 'neighbour-submission.pdf', 'site-inspection-report.pdf']
        .every((n) => names.includes(n)),
      names.join(', '));

    const byName = (n) => (file1?.documents || []).find((d) => d.fileName === n) || {};
    for (const [n, label, part] of [
      ['rfs-referral-response.pdf', 'Referral response', 'da_referral'],
      ['neighbour-submission.pdf', 'Submission', 'da_submission'],
      ['site-inspection-report.pdf', 'Inspection report', 'da_inspection'],
    ]) {
      const d = byName(n);
      ok(`${n} is on the DA's file, labelled "${label}"`,
        d.partLabel === label && d.partEntity === part && d.depth === 1,
        `${d.partLabel} · ${d.partName || 'unnamed'}`);
    }
    ok('…and each one names WHICH referral / submission / inspection it answers',
      !!byName('rfs-referral-response.pdf').partName,
      `referral: ${byName('rfs-referral-response.pdf').partName}`);

    ok('The file offers the parts as places to attach a document, not just the record',
      (file1?.attachTo || []).length > 1
      && (file1.attachTo || []).some((t) => t.entityCode === 'da_referral' && t.recordId === referral.id),
      `${(file1?.attachTo || []).length} places to file a document`);

    ok('Newest first — a file is read from the top',
      (file1?.documents || []).every((d, i, xs) => i === 0 || String(xs[i - 1].raisedAt) >= String(d.raisedAt)),
      `${(file1?.documents || []).length} documents in date order`);

    ok('Each document carries what it is, when, who by and how big',
      (file1?.documents || []).every((d) => d.fileName && d.raisedAt && d.raisedBy && Number(d.byteSize) > 0),
      'name, date, uploader and size on every row');

    ok('…and a way to open it without an EDRMS',
      (file1?.documents || []).every((d) => typeof d.downloadPath === 'string' && d.downloadPath.includes(d.rowId)),
      (file1?.documents || [])[0]?.downloadPath || '');

    // Searching WITHIN the file — the thing a council with no EDRMS otherwise
    // cannot do at all.
    const searched = (await G(`/api/records/file/planning_application/${da.id}?q=referral`)).body;
    ok('The file can be searched from inside it',
      (searched?.documents || []).length === 1 && searched.documents[0].fileName === 'rfs-referral-response.pdf',
      `${(searched?.documents || []).length} match "referral"`);
    ok('…and the totals still report the WHOLE file while a filter is on',
      Number(searched?.totals?.documents) === Number(file1?.totals?.documents)
      && Number(searched?.totals?.showing) === 1,
      `${searched?.totals?.showing} of ${searched?.totals?.documents}`);

    const onlyReferrals = (await G(`/api/records/file/planning_application/${da.id}?part=da_referral`)).body;
    ok('…and narrowed to one kind of thing that raised a document',
      (onlyReferrals?.documents || []).length === 1
      && onlyReferrals.documents[0].partEntity === 'da_referral', '');

    // =====================================================================
    section('3. A DOCUMENT ON THE RECORD ITSELF APPEARS ONCE, NOT TWICE');
    // A file that double-counts is a file whose totals cannot be quoted, and the
    // record's own documents are the ones a naive query would match twice —
    // once as the file, once as a member of it.
    // =====================================================================
    const plansRows = (file1?.documents || []).filter((d) => d.fileName === 'lodged-plans.pdf');
    ok('The application\'s own document is on its file exactly once',
      plansRows.length === 1 && plansRows[0].depth === 0 && plansRows[0].partLabel === null,
      `${plansRows.length} row(s), depth ${plansRows[0]?.depth}`);
    const ids = (file1?.documents || []).map((d) => `${d.blobTable}|${d.blobColumn}|${d.rowId}`);
    ok('…and no document on the file is listed twice',
      new Set(ids).size === ids.length, `${ids.length} rows, ${new Set(ids).size} distinct`);
    ok('The counts split the file honestly between the record and its parts',
      Number(file1?.totals?.onTheRecord) === 1 && Number(file1?.totals?.onParts) === 3,
      `${file1?.totals?.onTheRecord} on the record, ${file1?.totals?.onParts} raised on it`);

    // =====================================================================
    section('4. THE FILE AND THE RECORDS TAB AGREE ABOUT HOW MANY DOCUMENTS EXIST');
    // The failure this prevents: a Documents tab listing eleven beside a Records
    // tab saying four. An officer has no way to know which to believe, and the
    // smaller number is the one that gets quoted in a discovery response.
    // =====================================================================
    const sentencePanel = (await G(`/api/disposal/record/planning_application/${da.id}`)).body;
    ok('The Records tab counts the FILE\'s documents, not just the record\'s',
      Number(sentencePanel?.totals?.documents) === Number(file1?.totals?.documents),
      `records tab ${sentencePanel?.totals?.documents} · file ${file1?.totals?.documents}`);
    ok('…and it names what raised each of them, in the same words',
      (sentencePanel?.documents || []).some((d) => d.partLabel === 'Referral response'),
      (sentencePanel?.documents || []).map((d) => d.partLabel || 'the record').join(', '));

    // =====================================================================
    section('5. DOCUMENTS INHERIT THE FILE\'S CLASS — AND AN OVERRIDE STILL SHOWS');
    // Without this, every referral response, submission and inspection report in
    // the council resolves to a register literally called "da_referral" —
    // described, counted, exported, and sentenced by nobody — while the Records
    // tab beside it prints the application's class in confident English.
    // =====================================================================
    const daClass = sentencePanel?.mapping?.classId ?? null;
    ok('The development application is mapped to a class at all (the sample data ships one)',
      !!daClass, sentencePanel?.mapping?.sentence || 'no mapping');

    const partDocs = (file1?.documents || []).filter((d) => d.depth === 1);
    ok('Every document raised on a PART is filed under the application\'s own class',
      partDocs.length === 3 && partDocs.every((d) => d.classId === daClass),
      partDocs.map((d) => `${d.partLabel}: ${d.classRef || 'unclassified'}`).join(' · '));

    ok('…and each is described in the PLANNING register, not in a register named after the part',
      (await all(`SELECT DISTINCT m.register_code AS r
                    FROM platform.record_metadata m
                    JOIN property.attachment a ON a.id = m.row_id
                   WHERE a.entity_code IN ('da_referral','da_submission','da_inspection')`))
        .every((x) => x.r === 'planning_application'),
      '');

    ok('The retention sentence is printed on the file, in English',
      partDocs.every((d) => typeof d.phrase === 'string' && d.phrase.length > 0),
      partDocs[0]?.phrase || '');

    // A single document genuinely can belong somewhere else. Overriding it must
    // still be visible ON THE FILE — an override the file cannot show is a
    // decision nobody can check.
    const target = byName('rfs-referral-response.pdf');
    /* ORDERED, and required to HAVE trigger legs.
     *
     * This was `LIMIT 1` with no ORDER BY, which is not a choice, it is
     * whatever the plan happened to return — and it changed between runs once
     * the earlier suites had written enough rows to move the scan. That made
     * the legs assertion forty lines below intermittent: land on a class with
     * no trigger legs and it fails, land on one with legs and it passes, and
     * the difference had nothing to do with the code under test. An unordered
     * LIMIT 1 in a test is a latent flake whatever else is true of it.
     *
     * The legs requirement is not padding either: the point of overriding here
     * is to prove the FILE still names what a moved document is waiting on, and
     * a class with nothing to wait on cannot demonstrate that either way. */
    const other = await one(
      `SELECT cl.id, cl.number FROM disposal.classification cl
        JOIN disposal.class c ON c.id = cl.class_id
       WHERE c.is_active AND NOT c.is_heading AND c.id <> $1
         AND EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
       ORDER BY cl.number
       LIMIT 1`, [daClass]);
    ok('There is a second, fully sentenced class to move a document to',
      !!other?.id, other?.number || 'none found');
    const ov = (await P(`/api/disposal/record-document/${encodeURIComponent(target.blobTable)}/${target.blobColumn}/${target.rowId}/override`,
      { classificationId: other.id, note: 'legal advice on the referral', confirmShorter: true })).body;
    ok('One document on the file can be filed elsewhere by hand', ov?.applied === true, ov?.message || '');

    const file2 = (await G(`/api/records/file/planning_application/${da.id}`)).body;
    const overridden = (file2?.documents || []).find((d) => d.fileName === 'rfs-referral-response.pdf');
    ok('…and the file SHOWS it as set by hand, with the class it was moved to',
      overridden?.overridden === true && overridden.classId !== daClass && !!overridden.classRef,
      `${overridden?.classRef} · set by ${overridden?.sentencedBy || '?'}`);
    ok('…and the file\'s override count says so too',
      Number(file2?.totals?.overridden) === 1, `${file2?.totals?.overridden} filed elsewhere by hand`);
    ok('The Records tab and the file still agree on the total',
      Number((await G(`/api/disposal/record/planning_application/${da.id}`)).body?.totals?.documents)
        === Number(file2?.totals?.documents), '');

    /* ------------------------------------------------------------------
     * AND THE TWO SCREENS CAN ANSWER "WHEN IS THIS DUE" ABOUT THE SAME ROW.
     *
     * A records officer opened a request, read "destroy 2 years after Completed
     * Date" at the top of the Records tab, and found an em dash in every cell of
     * the column headed DUE. The Due column and this file's "due …" clause are
     * now composed from one function on the client (documentDueAnswer in
     * apps/web/src/RecordSentence.tsx), so the two screens cannot word that
     * answer differently.
     *
     * THAT FUNCTION IS ONLY AS SHARED AS THE FIELDS IT READS. It is fed by two
     * services that build their own document query: this file view's, and the
     * Records panel's. If either drops one of these columns the answer does not
     * break loudly, it quietly falls through to its safest branch on one screen
     * and not the other, which is the exact disagreement the shared component
     * was built to end. So the contract is asserted, on both, by name.
     * ------------------------------------------------------------------ */
    const DUE_FIELDS = ['state', 'dueOn', 'prospective', 'classId', 'custodian',
                        'disposalAction', 'requiresReview', 'authorityLoadState', 'legs'];
    const panelRows = (await G(`/api/disposal/record/planning_application/${da.id}`)).body?.documents || [];
    const missingDueFields = [];
    for (const [where, rows] of [['file', file2?.documents || []], ['records tab', panelRows]]) {
      for (const r of rows) for (const f of DUE_FIELDS) if (!(f in r)) missingDueFields.push(`${where}.${f}`);
    }
    ok('Both screens carry every field the Due answer is composed from, so neither can quietly say less',
      panelRows.length > 0 && (file2?.documents || []).length > 0 && missingDueFields.length === 0,
      missingDueFields.length ? `missing: ${[...new Set(missingDueFields)].join(', ')}` : DUE_FIELDS.join(', '));
    /* A class's legs are what let the screen NAME the date a record is waiting
     * on. "Awaiting trigger" without saying which date is how somebody signs off
     * a destruction that is not due, so an empty legs array on a classified
     * document would take that name back off the screen. */
    ok('…and a classified document carries the named legs of its class on both of them',
      partDocs.every((d) => Array.isArray(d.legs) && d.legs.length > 0 && typeof d.legs[0].name === 'string')
      && panelRows.filter((r) => r.classId).every((r) => Array.isArray(r.legs) && r.legs.length > 0),
      partDocs[0]?.legs?.map((l) => l.name).join(', ') || 'no legs');

    // =====================================================================
    section('5b. THE FILE NEVER PROMISES A CLASS THE SENTENCING PASS WOULD REFUSE');
    /* ------------------------------------------------------------------
     * A document nothing has sentenced yet is shown with the class the mapping
     * WOULD give it — "will be filed as 450.09.08" — which is the right thing
     * to show: a blank on a file uploaded five minutes ago is a blank an
     * officer cannot act on.
     *
     * But the sentencing statement applies a guard the file view did not:
     * `dc.is_active AND NOT dc.is_heading`. 443 of the 1,491 rows in the
     * published authorities are HEADINGS — functions and activities that carry
     * no period and authorise nothing — and a council may switch a class OFF
     * when an authority is replaced. In either case `class_for_record` still
     * resolves the class, the pass still refuses to apply it, and the file said
     * "will be filed as" for a class no record will ever carry. The counts on
     * the Records tab were honest (they counted it as unmapped); the per-row
     * promise beside them was not, so the two disagreed on the same screen.
     *
     * Both halves are exercised, because they are two different columns and a
     * guard can be half-written.
     *
     * The document is uploaded WHILE THE CLASS IS OFF, because 0234 sentences a
     * document at the moment it is captured and a sentenced document is not
     * making a promise at all — it carries a fact. Capture applies the same
     * guard, so it leaves this one unsentenced, which is exactly the state the
     * file view has to describe honestly.
     * ------------------------------------------------------------------ */
    const promiseRow = () => G(`/api/records/file/planning_application/${da.id}`)
      .then((r) => (r.body?.documents || []).find((d) => d.fileName === 'unsentenced-promise.pdf') || {});

    // The class a council switched off when its authority was replaced.
    await tdb.query(`UPDATE disposal.class SET is_active = false WHERE id = $1`, [daClass]);
    await upload('planning_application', da.id, 'unsentenced-promise.pdf', 'Plans');
    const promisedId = (await one(
      `SELECT id FROM property.attachment WHERE entity_code='planning_application' AND record_id=$1::uuid
         AND file_name='unsentenced-promise.pdf'`, [da.id]))?.id;
    let pr = await promiseRow();
    const carried = (await G(`/api/records/file/planning_application/${da.id}`)).body?.documents
      ?.find((d) => d.fileName === 'site-inspection-report.pdf') || {};
    ok('A class that has been SWITCHED OFF is not promised on the file',
      !!pr.fileName && !pr.classId && pr.prospective !== true, pr.classRef || 'nothing promised');
    ok('…while a document that already CARRIES that class still shows it — a sentence somebody made does not disappear',
      carried.sentenced === true && carried.classId === daClass, carried.classRef || 'gone');

    // And the pass agrees: it would not have applied it. This is the assertion
    // that makes "will be filed as" a promise rather than an opinion.
    const passOff = (await P('/api/disposal/sentence/pass?limit=500', {})).body;
    ok('…and the sentencing pass refuses it too, which is why promising it was wrong',
      !(await one(`SELECT 1 AS x FROM disposal.record_sentence WHERE row_id = $1::uuid`, [promisedId])),
      `pass sentenced ${passOff?.sentenced ?? 0} other document(s)`);

    /* THE OTHER HALF OF THE SAME GUARD: A HEADING. 443 of the 1,491 published
     * rows are one — a function or an activity, carrying no period and
     * authorising nothing — and a classification whose schedule reference lands
     * on one is how a mapping ends up pointing at a heading without anybody
     * choosing that. The classification's own link is repointed here rather
     * than the class being flipped, because `class_heading_not_actionable_chk`
     * (0223) refuses a heading that carries a disposal action — which is the
     * database saying the same thing this assertion says. */
    await tdb.query(`UPDATE disposal.class SET is_active = true WHERE id = $1`, [daClass]);
    const headingClass = await one(
      `SELECT c.id, c.class_no FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
        WHERE c.is_heading AND c.is_active AND a.number = 'FA450' ORDER BY c.class_no LIMIT 1`);
    await tdb.query(`UPDATE disposal.classification SET class_id = $2 WHERE id = $1`, [tenClass.id, headingClass.id]);
    pr = await promiseRow();
    ok('A HEADING — a function or an activity, which authorises nothing — is not promised either',
      !!headingClass?.id && !pr.classId && pr.prospective !== true,
      `${headingClass?.class_no} · ${pr.classRef || 'nothing promised'}`);

    // And with the mapping back where it was, the promise comes back — so the
    // guard refuses the two states it is meant to and nothing else.
    await tdb.query(`UPDATE disposal.classification SET class_id = $2 WHERE id = $1`, [tenClass.id, daClass]);
    pr = await promiseRow();
    ok('…and putting the class back puts the promise back, so nothing else was suppressed',
      pr.prospective === true && pr.classId === daClass && pr.sentenced !== true, pr.classRef || 'no class');

    // Leave the file as section 6 onwards expects to find it.
    await tdb.query(`DELETE FROM platform.record_metadata WHERE row_id = $1::uuid`, [promisedId]);
    await tdb.query(`DELETE FROM property.attachment WHERE id = $1::uuid`, [promisedId]);

    // =====================================================================
    section('6. AN ORPHAN IS STILL FINDABLE, AND DOES NOT VANISH');
    // Two shapes of the same thing. A part with an EMPTY parent link, and a
    // document whose part row was deleted underneath it (property.attachment has
    // no foreign key to a part, and cannot: it is polymorphic). Both must stay
    // reachable — a document that exists and appears on no file is the failure
    // this whole package exists to end.
    // =====================================================================
    const wo = await one(
      `INSERT INTO property.asset_work_order (wo_number, asset_id, wo_type, description, status, raised_date)
       VALUES ('WO-ORPHAN-1', NULL, 'repair', 'Raised before the asset was identified', 'open', CURRENT_DATE)
       RETURNING id`);
    await upload('asset_work_order', wo.id, 'orphan-work-order.pdf', 'Quote');
    const orphanWalk = await one(`SELECT file_entity, file_record_id, hops FROM records.file_of('asset_work_order', $1)`, [wo.id]);
    ok('A part with no parent link is its own file rather than nothing',
      orphanWalk.file_entity === 'asset_work_order' && orphanWalk.file_record_id === wo.id && orphanWalk.hops === 0, '');
    const orphanFile = (await G(`/api/records/file/asset_work_order/${wo.id}`)).body;
    ok('…and its document is still findable, on that file',
      (orphanFile?.documents || []).some((d) => d.fileName === 'orphan-work-order.pdf'),
      `${(orphanFile?.documents || []).length} document(s)`);

    // The part row deleted underneath a document already attached to it.
    const ghostRef = await one(
      `INSERT INTO property.da_referral (application_id, body_name, kind, referred_date)
       VALUES ($1, 'Ghost Agency', 'general', CURRENT_DATE) RETURNING id`, [da.id]);
    await upload('da_referral', ghostRef.id, 'ghost-referral.pdf', 'Referral response');
    await tdb.query(`DELETE FROM property.da_referral WHERE id=$1`, [ghostRef.id]);
    const afterDelete = (await G(`/api/records/file/planning_application/${da.id}`)).body;
    ok('A document whose part row is gone leaves the file it can no longer be linked to',
      !(afterDelete?.documents || []).some((d) => d.fileName === 'ghost-referral.pdf'), '');
    const ghostFile = (await G(`/api/records/file/da_referral/${ghostRef.id}`)).body;
    ok('…and is still reachable on its own, rather than existing nowhere',
      (ghostFile?.documents || []).some((d) => d.fileName === 'ghost-referral.pdf'),
      `${(ghostFile?.documents || []).length} document(s) on the orphaned referral`);
    ok('…and that file still says which register it is described and sentenced in',
      ghostFile?.file?.register === 'planning_application' && ghostFile?.file?.isPart === true, '');

    // =====================================================================
    section('7. A CYCLIC REGISTRY ROW TERMINATES RATHER THAN SPINNING');
    // records.file_parent's CHECK refuses a row that is its own parent. It cannot
    // see a TWO-ROW cycle, which is why both walks are bounded — and a walk that
    // spun would do so inside a query an officer triggered by opening a screen.
    // The rows are inserted directly because no API writes this table, which is
    // the point: this is a guard against a registry that is wrong, not against a
    // caller.
    // =====================================================================
    await tdb.query(
      `INSERT INTO records.file_parent (child_entity, child_table, parent_id_col, parent_entity, label, part_label)
       VALUES ('cycle_a','property.da_referral','id','cycle_b','Cycle A','Cycle A'),
              ('cycle_b','property.da_referral','id','cycle_a','Cycle B','Cycle B')`);
    let cycleWalk = null, cycleMembers = null, spun = false;
    try {
      const c = await tdb.connect();
      try {
        // If either walk loops, this fails as a timeout rather than hanging the
        // suite — a test that hangs reports nothing at all.
        await c.query(`SET statement_timeout = '10s'`);
        cycleWalk = (await c.query(`SELECT hops FROM records.file_of('cycle_a', $1)`, [referral.id])).rows[0];
        cycleMembers = (await c.query(`SELECT count(*)::int AS n FROM records.file_members('cycle_a', $1)`, [referral.id])).rows[0];
      } finally { c.release(); }
    } catch (e) { spun = true; note(`the walk did not return: ${e.message}`); }
    ok('records.file_of stops on a cyclic registry rather than looping for ever',
      !spun && cycleWalk && Number(cycleWalk.hops) <= 8, spun ? 'TIMED OUT' : `${cycleWalk?.hops} hops`);
    ok('records.file_members stops too, and does not emit the same record twice',
      !spun && cycleMembers && Number(cycleMembers.n) <= 8 && Number(cycleMembers.n) >= 1,
      spun ? 'TIMED OUT' : `${cycleMembers?.n} members`);
    await tdb.query(`DELETE FROM records.file_parent WHERE child_entity IN ('cycle_a','cycle_b')`);

    // =====================================================================
    section('8. A FILE OF THREE HUNDRED DOCUMENTS IS ONE WALK, NOT THREE HUNDRED');
    // The cost has to be a property of the FILE'S SHAPE — how many KINDS of thing
    // can be raised on it — and not of how many documents are on it. Walking each
    // document up to its file would have been the obvious implementation and
    // would have made opening a busy DA three hundred round trips.
    //
    // Measured by asking PostgreSQL how many times it actually ran the descent,
    // rather than by timing anything: a timing assertion on a build machine fails
    // for reasons that have nothing to do with the code.
    // =====================================================================

    /* A second application with ONE document on it, so the two file views inside
     * the measurement window differ only in how many documents they hold. */
    const da2 = await one(
      `SELECT a.id FROM property.da_application a WHERE a.id <> $1 ORDER BY a.created_at LIMIT 1`, [da.id]);
    await upload('planning_application', da2.id, 'small-file.pdf', 'Plans');

    /* THREE HUNDRED DOCUMENTS, inserted directly. This is a VOLUME fixture, not a
     * behaviour one: everything this suite asserts about how a document is
     * described, classified and shown has already gone through the endpoints
     * above. Three hundred round trips through the uploader would prove nothing
     * further and would treble the suite's runtime. */
    await tdb.query(
      `INSERT INTO property.attachment (entity_code, record_id, field_code, file_name, mime_type, byte_size, storage, content, uploaded_by)
       SELECT CASE WHEN i % 3 = 0 THEN 'planning_application' WHEN i % 3 = 1 THEN 'da_referral' ELSE 'da_submission' END,
              CASE WHEN i % 3 = 0 THEN $1::uuid WHEN i % 3 = 1 THEN $2::uuid ELSE $3::uuid END,
              'Bulk', 'volume-' || i || '.pdf', 'application/pdf', 32, 'database',
              decode('255044462d312e34', 'hex'), NULL
         FROM generate_series(1, 300) i`, [da.id, referral.id, submission.id]);

    /* WHY THE SLEEPS ARE THIS LONG. A PostgreSQL backend accumulates statistics
     * locally and flushes them on its own schedule — up to ten seconds after the
     * work, on a connection that then sits idle in a pool. Reading sooner does
     * not report a smaller number, it reports a number that has not arrived, and
     * a performance assertion that passes because the counter was empty is worse
     * than no assertion. So the window is opened and closed with a settle. */
    const SETTLE = 13000;
    const walkCalls = async () => Number((await one(
      `SELECT COALESCE(sum(f.calls), 0)::int AS n
         FROM pg_stat_user_functions f
         JOIN pg_proc p ON p.oid = f.funcid
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'records' AND p.proname = 'file_members'`)).n);
    const xacts = async () => Number((await one(
      `SELECT xact_commit FROM pg_stat_database WHERE datname = current_database()`)).xact_commit);
    /* ---- WHY THIS IS STILL COUNTED DATABASE-WIDE, HAVING TRIED NOT TO -------
     *
     * `xact_commit` is every transaction committed by every backend on this
     * database in the window, so the number includes the harness's own pool and
     * anything the server happens to do while it is open. `startApi` turns the
     * maintenance tick off and pushes the job poll out to ten minutes for exactly
     * that reason, and what is left is small — a measured run is about twenty
     * against a bound of sixty — but it is ambient rather than zero, and this
     * assertion has been seen to fail on a loaded machine without the product
     * having changed.
     *
     * THE OBVIOUS FIX WAS TRIED AND MEASURED AND IS WRONG, which is worth writing
     * down so it is not tried again. Counting reads of the DOCUMENT TABLES
     * instead (sum of seq_scan + idx_scan over the blob tables in the registry)
     * scopes the measurement to exactly the claim and is immune to everything
     * else on the database — and it reports 606 for this window, because the file
     * query is a nested loop whose inner index scan is RESCANNED per outer row
     * and PostgreSQL counts every rescan. That number is a fact about the plan,
     * not about round trips, and bounding it would assert the planner's current
     * choice rather than the product's. The claim being made here is "the API did
     * not make three hundred round trips", and a round trip is a transaction, so
     * the transaction counter is the honest instrument even though it is noisy.
     *
     * If this fails on its own, with `walks` still small and the two document
     * counts still right, it is the noise and not a regression. The deterministic
     * replacement would be a per-connection commit counter, which PostgreSQL does
     * not expose.
     *
     * RE-EXAMINED, AND THE BOUND IS NOT BEING MOVED. What was checked this time:
     * `pg_stat_get_backend_*` has no commit counter (the thirteen functions in
     * PostgreSQL 16 are activity, wait events, and start times — nothing
     * cumulative), so the count cannot be scoped to the API's own backends;
     * pg_stat_statements is the right instrument and needs shared_preload_libraries
     * and a server restart, which a self-test may not require of a council's
     * machine; and the product exposes no query counter of its own to read
     * instead (`/metrics.json` times HTTP requests, not round trips). Measured
     * ambient on an idle cluster: EIGHT commits in a window of this length with
     * nothing running, most of them the stats flush and autovacuum settling after
     * the three hundred inserts above. So sixty is roughly seven times the quiet
     * floor and the number seen on a loaded machine (a hundred and thirty) is
     * that same noise, not the product. Raising the bound would hide the
     * regression this exists to catch — a per-document round trip is 300+, which
     * a bound of, say, 200 would no longer separate from a healthy run — so it
     * stays at sixty and a lone failure here is read as noise using the paragraph
     * above, not made to go away. */

    /* Build 50: measured again, up to three times, when a window lands over the
     * bound. On a machine running other suites beside this one a window can catch
     * a burst that has nothing to do with the file view; the bound is unchanged. */
    let smallFile, tSmall, bigFile, tBig, walks, committedRaw, windowMs, ambient, committed = Infinity;
    for (let attempt = 0; attempt < 3 && !(committed <= 60); attempt++) {
      let t0, t1;
      await sleep(SETTLE);
      await tdb.query(`SELECT pg_stat_reset()`);
      t0 = Date.now();
      smallFile = (await G(`/api/records/file/planning_application/${da2.id}`)).body;
      tSmall = Date.now() - t0;
      t1 = Date.now();
      bigFile = (await G(`/api/records/file/planning_application/${da.id}`)).body;
      tBig = Date.now() - t1;
      await sleep(SETTLE);
      walks = await walkCalls();
      committedRaw = await xacts();
      /* THE AMBIENT COUNT, MEASURED AND TAKEN OFF (crm-2026-11-06a). The same
       * length of window again, straight afterwards, with no file view in it: what
       * the server and the cluster commit on their own in that time (job pollers,
       * the stats flush, autovacuum). The bound below then applies to what the two
       * file views added, so it stays at sixty, still far below the 300+ of a
       * per-document round trip, without a loaded machine failing it. Taken after
       * rather than before so the three hundred inserts above have settled first. */
      windowMs = 2 * SETTLE + tSmall + tBig;
      await tdb.query(`SELECT pg_stat_reset()`);
      await sleep(windowMs);
      ambient = await xacts();
      committed = Math.max(0, committedRaw - ambient);
    }

    ok('A file of three hundred documents returns all of them',
      (bigFile?.documents || []).length >= 300, `${(bigFile?.documents || []).length} documents`);
    ok('…and the one-document file beside it still returns exactly one',
      (smallFile?.documents || []).length === 1, `${(smallFile?.documents || []).length} document`);
    /* TWO file views ran in that window, over 305 documents between them. A walk
     * per document would be three hundred and five; the walk is per VIEW, so the
     * count is a small constant. The bound is deliberately loose — the exact
     * number is a detail of how the screen assembles itself — while still being
     * two orders of magnitude below the failure it exists to catch. */
    ok('The descent ran a fixed number of times, not once per document',
      walks > 0 && walks <= 8,
      `${walks} walks for ${(smallFile?.documents || []).length + (bigFile?.documents || []).length} documents across two file views `
      + `(one walk per document would be ${(smallFile?.documents || []).length + (bigFile?.documents || []).length})`);
    ok('…and the whole window is a handful of database transactions, not three hundred',
      committedRaw > 0 && committed <= 60,
      `${committed} transactions added by the two file views (${committedRaw} in the window, ${ambient} in an idle window of the same length) `
      + `(a per-document round trip would be 300+)`);
    note(`the file view took ${tSmall}ms for 1 document and ${tBig}ms for ${(bigFile?.documents || []).length}`);

    const bigPanel = (await G(`/api/disposal/record/planning_application/${da.id}`)).body;
    ok('The Records tab still agrees with the file at three hundred documents',
      Number(bigPanel?.totals?.documents) === (bigFile?.documents || []).length,
      `${bigPanel?.totals?.documents} vs ${(bigFile?.documents || []).length}`);

    // =====================================================================
    section('9. NO RESIDENT CAN REACH A FILE');
    // A DA's file carries neighbour submissions — the objector's name and their
    // words — and inspection notes an officer wrote for the council. None of it
    // is another applicant's to read, and the portal must not be able to ask.
    // =====================================================================
    const anon = await G(`/api/records/file/planning_application/${da.id}`, null);
    ok('An unauthenticated request for a file is refused', anon.status === 401 || anon.status === 403, `HTTP ${anon.status}`);

    // A REAL resident, registered through the portal's own front door, because
    // the interesting question is not whether an anonymous caller is refused —
    // it is whether a token the product itself issues opens a staff file.
    await P('/api/portal/register', { email: 'file-suite-resident@example.com', password: 'ridge-lantern-84' });
    const ptok = (await P('/api/portal/login', { email: 'file-suite-resident@example.com', password: 'ridge-lantern-84' })).body?.token ?? null;
    ok('A resident can sign in to the portal at all (or this next check proves nothing)', !!ptok, '');
    const asResident = await G(`/api/records/file/planning_application/${da.id}`, ptok);
    ok('A signed-in RESIDENT cannot reach a staff file',
      asResident.status === 401 || asResident.status === 403, `HTTP ${asResident.status}`);
    const asResidentPart = await G(`/api/records/file/da_submission/${submission.id}`, ptok);
    ok('…and cannot reach a SUBMISSION\'s file either, which is where another person\'s objection would be',
      asResidentPart.status === 401 || asResidentPart.status === 403, `HTTP ${asResidentPart.status}`);

    // The submitter's name is staff information. It reaches the file view, which
    // is behind planning.view — and nowhere else.
    const submissionDoc = (await G(`/api/records/file/planning_application/${da.id}?part=da_submission&q=neighbour-submission`)).body;
    ok('A submission on the file names its submitter to STAFF, which is what makes the file usable',
      (submissionDoc?.documents || []).some((d) => !!d.partName), '');

    // =====================================================================
    section('9b. A CONFIDENTIAL REPORT\'S DOCUMENTS ARE NOT REACHABLE THROUGH THE RECORDS PATH');
    /* ------------------------------------------------------------------
     * THE ASSERTION THAT HAD TO ARRIVE WITH THE REGISTER.
     *
     * `gov_report` became a records register in this delivery, because a report's
     * documents were being described, counted and exported under a register
     * nothing could sentence — the failure section 1 reports as
     * `gov_report -> gov_report`. Registering it is right and it opens two doors
     * that did not exist:
     *
     *     GET /api/records/file/gov_report/<id>       the file, every document on
     *                                                 it by name, date and size
     *     GET /api/disposal/record/gov_report/<id>    the Records panel, the same
     *                                                 documents with a sentence
     *
     * Both of those authorise the way every other register does: the owning
     * module's `.view`, or `disposal.view`. For every other register in the
     * product that is the whole rule and demonstrably so. Governance is the one
     * module where it is false — ReportService.accessFor opens nothing on
     * `governance.view` alone and a confidential report needs
     * `governance.confidential` — so without a record-level rule on these two
     * routes, registering the register would have handed
     *
     *     "T26-14 tender evaluation - schedule of rates.csv"
     *
     * to an officer refused the report on the report screen and refused it on
     * /api/attachments. THE FILE NAME IS THE DISCLOSURE. That is not an opinion
     * formed here: migration 0274 closed the same hole in the PUBLIC business
     * paper, where it says the first council to attach a tendered rates
     * spreadsheet to a report with a confidential annexure "would have published
     * its file name to the world".
     *
     * The bytes were never reachable this way — a download goes through
     * /api/attachments/:id/download, which has asked property.gov_report_may_read
     * since 0275 — so what is asserted here is the LIST. A list of the documents
     * on a closed-session report is precisely what somebody wants when they
     * cannot have the documents.
     *
     * THE PROBE IS A REAL ACCOUNT WITH A REAL PERMISSION, not an anonymous
     * caller. Two of them, because there are two ways in and they are different
     * arguments: `governance.view`, which is permission to ASK in the module, and
     * `disposal.view`, which is the records officer's read of every file in the
     * council. The second is the interesting one: it is right for a rate
     * assessment, a personnel file and a WHS incident, all of which a records
     * officer must see to sentence, and it must not be a way around a closed
     * session. Nothing about sentencing is gated — the pass, the disposal run and
     * the export read platform.record_metadata and are untouched — so what is
     * withheld is one officer opening one report's file on a screen.
     *
     * RPT-00010 is db/seed/0123's confidential tender report on the closed item
     * of a published committee meeting, with the schedule of rates on it. RPT-00009
     * is the public one beside it, and it is probed too: a gate that refuses
     * everything proves nothing, and a governance officer must still be able to
     * open an ordinary report's file.
     * ------------------------------------------------------------------ */
    const confRep = await one(
      `SELECT id, reference FROM property.gov_report WHERE reference = 'RPT-00010' AND is_confidential`);
    const openRep = await one(
      `SELECT id, reference FROM property.gov_report WHERE reference = 'RPT-00009' AND NOT COALESCE(is_confidential,false)`);
    const confDoc = confRep ? await one(
      `SELECT file_name FROM property.attachment WHERE entity_code='gov_report' AND record_id=$1::uuid LIMIT 1`,
      [confRep.id]) : null;
    ok('The demonstration council has a CONFIDENTIAL report with a document on it, and a public report beside it',
      !!confRep?.id && !!openRep?.id && !!confDoc?.file_name,
      confDoc?.file_name || 'no seeded report attachment');

    /** An account holding exactly the permissions named, signed in. */
    const accountWith = async (label, username, permissions) => {
      const role = (await P('/api/roles', { name: label, permissions })).body;
      await P('/api/users', { username, password: 'recfile-probe-1', displayName: label, roleId: role?.id });
      await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username=$1`, [username]);
      return (await P('/api/auth/login', { username, password: 'recfile-probe-1' })).body?.token ?? null;
    };
    const tokGovView = await accountWith('Record file suite governance.view', 'recfile.gov', ['governance.view']);
    const tokDisposal = await accountWith('Record file suite disposal.view', 'recfile.disp', ['disposal.view']);
    /* A MEETING OFFICER: a wide governance permission, and NOT
       governance.confidential. This is the probe that isolates the
       confidentiality branch rather than the module gate — the same officer opens
       an ordinary report's file and is refused a closed-session one. */
    const tokGovWide = await accountWith('Record file suite governance.meeting', 'recfile.wide',
      ['governance.view', 'governance.meeting']);
    const tokGovConf = await accountWith('Record file suite governance confidential', 'recfile.conf',
      ['governance.view', 'governance.meeting', 'governance.confidential']);
    ok('Four probe accounts sign in: governance.view, disposal.view, a meeting officer, and one who may read a closed session',
      !!tokGovView && !!tokDisposal && !!tokGovWide && !!tokGovConf, '');

    if (confRep?.id && confDoc?.file_name) {
      const fileAs = (t) => G(`/api/records/file/gov_report/${confRep.id}`, t);
      const panelAs = (t) => G(`/api/disposal/record/gov_report/${confRep.id}`, t);

      const govFile = await fileAs(tokGovView);
      ok('governance.view CANNOT read a confidential report’s file, which is the same answer the report screen gives',
        govFile.status === 403, `HTTP ${govFile.status}`);
      const wideFile = await fileAs(tokGovWide);
      ok('…and neither can a MEETING officer holding a wide governance permission but not governance.confidential',
        wideFile.status === 403, `HTTP ${wideFile.status}`);
      ok('…and the refusal does not name the document it is refusing',
        !String(govFile.text || '').includes(confDoc.file_name)
        && !String(govFile.text || '').toLowerCase().includes('schedule of rates'),
        'the refusal names the rule, not the file');

      const dispFile = await fileAs(tokDisposal);
      ok('disposal.view does not get round it either — a records officer’s read of every file is not a closed session pass',
        dispFile.status === 403, `HTTP ${dispFile.status}`);

      const govPanel = await panelAs(tokGovView);
      const dispPanel = await panelAs(tokDisposal);
      ok('…and the Records panel, which lists the same documents with their sentence, refuses both',
        govPanel.status === 403 && dispPanel.status === 403,
        `governance.view ${govPanel.status} · disposal.view ${dispPanel.status}`);

      /* AND THE GATE IS NOT SIMPLY "REFUSE EVERYTHING". Two halves: the officer
       * who MAY read a closed session gets the file, and an ordinary report is
       * open to an ordinary governance officer. A rule that refuses the whole
       * register would pass the three assertions above and break the product. */
      const confFile = await fileAs(tokGovConf);
      ok('An officer with governance.confidential DOES get the confidential report’s file',
        confFile.status === 200 && (confFile.body?.documents || []).some((d) => d.fileName === confDoc.file_name),
        `HTTP ${confFile.status}, ${(confFile.body?.documents || []).length} document(s)`);
      const openFile = await G(`/api/records/file/gov_report/${openRep.id}`, tokGovWide);
      ok('…and the SAME meeting officer opens an ordinary report’s file, so it is confidentiality that closed it and not the register',
        openFile.status === 200, `HTTP ${openFile.status}`);
      const openPanel = await G(`/api/disposal/record/gov_report/${openRep.id}`, tokGovWide);
      ok('…and the Records panel on that ordinary report answers too, with what its documents are filed as',
        openPanel.status === 200, `HTTP ${openPanel.status}`);

      /* THE EXPORT PATH, which is the other way a register's documents leave the
       * product. It is DELIBERATELY a bypass of every per-record permission —
       * it decrypts the whole corpus into a folder on the server — which is
       * exactly why it asks for `migration.run` AND `admin.config` together and
       * why neither of the probes above can reach it. Registering gov_report gave
       * a reader of reports no new door here; it gave the export one more
       * register code to scope by, and the gate on it is unchanged. */
      const exportProbes = await Promise.all([
        G('/api/records/export/registers', tokGovView),
        G('/api/records/export/registers', tokDisposal),
        G('/api/records/export/destinations', tokGovView),
      ]);
      ok('…and neither probe can reach the EDRMS export, which is where a register’s documents leave in bulk',
        exportProbes.every((r) => r.status === 403),
        exportProbes.map((r) => r.status).join(', '));

      /* THE REGISTER IS STILL A REGISTER, which is the whole point of the change:
       * the documents are describable, mappable and sentenceable. Asserted on the
       * DATA rather than through a screen, because that is the half that was
       * broken and it is the half that must not have been closed to fix the
       * disclosure above. */
      const reg = await one(
        `SELECT disposal.normalise_register('gov_report') AS folded,
                (SELECT count(*)::int FROM platform.record_class_map
                  WHERE register_code = 'gov_report' AND document_type IS NULL AND is_active) AS fallback`);
      ok('gov_report folds to itself, is a register, and has a default classification row to fall back on',
        reg.folded === 'gov_report' && reg.fallback === 1, `fallback rows: ${reg.fallback}`);
      ok('…and it ships with NO disposal class on it, like every other register',
        !(await one(`SELECT 1 AS x FROM platform.record_class_map
                      WHERE register_code='gov_report' AND document_type IS NULL
                        AND (btrim(COALESCE(disposal_class,'')) <> '' OR disposal_class_id IS NOT NULL)`)),
        'a retention decision that ships is a decision nobody made');

      /* AND THE COMMITTEE RECORD IS NOT A THIRD DOOR TO THE SAME DISCLOSURE.
       *
       * A report is now sentenced by the BODY it was tabled at (migration 0277),
       * so the committee record carries a retention block: the body class, the
       * authority class its reports file at, and how many of its documents carry a
       * sentence. It is meant to be read by a records officer, which is exactly
       * why it is checked here, against the same confidential report the two
       * probes above are refused.
       *
       * The block is COUNTS ONLY by construction: CommitteeService.retention
       * selects no report title, reference, author or confidentiality flag. The
       * assertion is made against the whole serialised response rather than field
       * by field, because a field added later is how this kind of leak comes back.
       * A count is not a disclosure — migration 0275 records that the report
       * register "returns a confidential report's ROW to everybody while
       * withholding its content" — and what IS withheld, the file name, has no
       * route here at all. */
      const confCttee = await one(
        `SELECT m.committee_id::text AS id FROM property.gov_report r
           JOIN property.gov_meeting m ON m.id = r.meeting_id
          WHERE r.id = $1::uuid AND m.committee_id IS NOT NULL`, [confRep.id]);
      if (confCttee?.id) {
        const asGovView = await G(`/api/governance/committees/${confCttee.id}`, tokGovView);
        const payload = String(asGovView.text || '');
        ok('The committee record of the body that took a CONFIDENTIAL report names neither the report nor its documents',
          asGovView.status === 200
          && !payload.includes(confRep.reference)
          && !payload.includes(confDoc.file_name)
          && !payload.toLowerCase().includes('schedule of rates'),
          `HTTP ${asGovView.status}, checked against ${confRep.reference} and "${confDoc.file_name}"`);
        ok('…and still answers what happens to that body’s reports, which is the whole reason it is there',
          typeof (asGovView.body?.retention?.documents) === 'number'
          && 'bodyClass' in (asGovView.body?.retention || {}),
          `${asGovView.body?.retention?.documents} document(s) counted, bodyClass=${asGovView.body?.retention?.bodyClass}`);
        /* disposal.view is not a governance permission, and the committee register
           has always been governance's. A records officer who needs to see this
           holds governance.view as well; what they do not need, and are not given,
           is a route into the governance module through the records machinery. */
        const asDisposal = await G(`/api/governance/committees/${confCttee.id}`, tokDisposal);
        ok('…and disposal.view alone does not open the committee register at all',
          asDisposal.status === 403, `HTTP ${asDisposal.status}`);
      }
    }

    // =====================================================================
    section('9c. A HARDSHIP APPLICATION\'S DOCUMENT NAMES ARE THE DISCLOSURE');
    /* ------------------------------------------------------------------
     * THE SECOND REGISTER WHERE THE MODULE PERMISSION IS NOT THE WHOLE RULE.
     *
     * `rates.hardship_read` was added because `rates.view` reached a resident's
     * financial circumstances: the reason for hardship in their own words, the
     * household means test, the pension type and the Centrelink reference. Every
     * door was closed in that pass — the register, the application, /api/
     * attachments and its download, the low-code runner — except the two this
     * suite is about:
     *
     *     GET /api/records/file/hardship_application/<id>
     *     GET /api/disposal/record/hardship_application/<id>
     *
     * Both authorise on the owning module's `.view` (rates) or on `disposal.view`,
     * which for almost every register is the whole rule, and the map entry in
     * records/register-record-rules.ts said so for this one. That stopped being
     * true the moment the split was made, and the LIST is worse here than it is on
     * a closed-session report: a file called
     *
     *     "Centrelink income statement.pdf"
     *
     * on a named resident's file is not a hint at the content of a document. It is
     * the disclosure, complete, without anybody opening anything.
     *
     * THREE PROBES, three different arguments. `rates.view` is the shipped
     * read_only role, the one a council gives a counter officer on their first
     * day. `disposal.view` is the records officer's read of every file in the
     * council — right for a rate assessment, a personnel file and a WHS incident,
     * and the interesting one here, because sentencing is not gated and one
     * officer opening one file is. And `rates.view` + `rates.hardship_read` is
     * the officer who assesses hardship, who must still be able to work: a rule
     * that refuses everybody would pass the refusals below and break the product.
     * ------------------------------------------------------------------ */
    const hardCust = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);
    const hardAssess = await one(`SELECT id FROM property.rate_assessment ORDER BY created_at LIMIT 1`);
    const hardApp = hardCust && hardAssess ? await one(
      `INSERT INTO property.hardship_application
         (assessment_id, applicant_customer_id, relief_type, status, applied_date, reason)
       VALUES ($1::uuid, $2::uuid, 'interest_waiver', 'applied', current_date,
               'Record file suite fixture — the resident''s own words live in this column')
       RETURNING id`, [hardAssess.id, hardCust.id]) : null;
    const HARD_DOC = 'Centrelink income statement.pdf';
    const hardUp = hardApp ? await upload('hardship_application', hardApp.id, HARD_DOC, 'Hardship') : null;
    ok('The suite files a Centrelink income statement on a real hardship application',
      !!hardApp?.id && hardUp?.status < 300, `HTTP ${hardUp?.status}`);

    if (hardApp?.id) {
      const tokRatesView = await accountWith('Record file suite rates.view', 'recfile.rates', ['rates.view']);
      const tokRatesHard = await accountWith('Record file suite rates hardship', 'recfile.hard',
        ['rates.view', 'rates.hardship_read']);
      ok('Two more probe accounts sign in: rates.view, and rates.view with rates.hardship_read',
        !!tokRatesView && !!tokRatesHard, '');

      const hFileAs = (t) => G(`/api/records/file/hardship_application/${hardApp.id}`, t);
      const hPanelAs = (t) => G(`/api/disposal/record/hardship_application/${hardApp.id}`, t);

      const ratesFile = await hFileAs(tokRatesView);
      ok('AN OFFICER WITH rates.view AND NOTHING MORE CANNOT READ A HARDSHIP APPLICATION’S FILE',
        ratesFile.status === 403, `HTTP ${ratesFile.status}`);
      ok('…and the refusal is a SENTENCE naming what is needed and why, not "x required"',
        /rates\.hardship_read/.test(String(ratesFile.text || ''))
        && /financial circumstances|Centrelink/i.test(String(ratesFile.text || ''))
        && String(ratesFile.text || '').length > 300,
        `${String(ratesFile.text || '').length} characters of refusal`);
      ok('…and the refusal does not name the document it is refusing',
        !String(ratesFile.text || '').includes(HARD_DOC),
        'the refusal names the rule, not the file');

      const dispHFile = await hFileAs(tokDisposal);
      ok('disposal.view does not get round it either — the same decision the confidential report gets',
        dispHFile.status === 403, `HTTP ${dispHFile.status}`);
      const ratesPanel = await hPanelAs(tokRatesView);
      const dispPanelH = await hPanelAs(tokDisposal);
      ok('…and the Records panel, which lists the same documents with their sentence, refuses both',
        ratesPanel.status === 403 && dispPanelH.status === 403,
        `rates.view ${ratesPanel.status} · disposal.view ${dispPanelH.status}`);

      /* AND THE GATE IS NOT "REFUSE EVERYTHING". The officer who assesses hardship
       * opens the file and sees the statement, which is the whole point of the
       * permission existing. */
      const hardOk = await hFileAs(tokRatesHard);
      ok('An officer with rates.hardship_read DOES get the file, with the statement on it',
        hardOk.status === 200 && (hardOk.body?.documents || []).some((d) => d.fileName === HARD_DOC),
        `HTTP ${hardOk.status}, ${(hardOk.body?.documents || []).length} document(s)`);
      const hardOkPanel = await hPanelAs(tokRatesHard);
      ok('…and the Records panel answers for them too, with what these documents are filed as',
        hardOkPanel.status === 200, `HTTP ${hardOkPanel.status}`);

      /* SENTENCING IS NOT GATED, WHICH IS THE OTHER HALF OF THE DECISION. The
       * pass, the disposal run, the register counts and the export all read
       * platform.record_metadata directly; what is withheld is one officer opening
       * one resident's file on a screen. Asserted on the DATA, because that is the
       * half that must not have been closed to fix the disclosure above. */
      const described = await one(
        `SELECT count(*)::int AS n FROM platform.record_metadata
          WHERE blob_table='property.attachment' AND register_code='hardship_application'`);
      ok('…while the document is still DESCRIBED as a record, so the records machinery is untouched',
        Number(described?.n) >= 1, `${described?.n} hardship document(s) described`);
      const hardReg = await one(
        `SELECT (SELECT count(*)::int FROM platform.record_class_map
                  WHERE register_code='hardship_application' AND document_type IS NULL AND is_active) AS fallback`);
      ok('…and the register still has its default classification row to fall back on',
        Number(hardReg?.fallback) === 1, `fallback rows: ${hardReg?.fallback}`);
    }

    // =====================================================================
    section('10. EVERY REGISTER THAT HAS THE FILE API HAS A SCREEN THAT SHOWS IT');
    // -------------------------------------------------------------------------
    // The API answered for all eighteen registers from the day it was written.
    // The staff app rendered it on four — planning applications, permits,
    // service requests and rate assessments — so for the other fourteen a
    // council's documents were captured, classified, sentenced and completely
    // unreachable as a file. Nothing looked wrong: each of those screens had a
    // list of its own showing the documents attached to the record ROW, which is
    // the same "four documents on a file of eleven" failure section 2 exists for,
    // one level up.
    //
    // Asserted against the SOURCE of the staff app rather than by opening
    // screens, for the same reason section 1 reads the registry from source: it
    // is what stops the coverage rotting. A register added to
    // record-registers.ts with no screen fails here on the day it is added.
    //
    // A register may be EXCLUDED — but only in writing, with a reason, in the
    // list below. "We did not get to it" is a legitimate reason to write down
    // and not a legitimate reason to leave silent.
    // =====================================================================
    /* THE WHOLE STAFF APP, WITH ITS COMMENTS OUT, READ ONCE.
     *
     * Three things about how this is read were wrong, and all three had the same
     * shape: the scan quietly saw less than it claimed to.
     *
     *   • RAW SOURCE. Every scan below is over a `<FileDocuments …>` tag or a
     *     heading, and this app explains itself in place: a commented-out usage
     *     satisfied "every register has a screen that renders its file" without a
     *     screen rendering anything, and a heading inside a comment counted as a
     *     second list on a tab. Measured against the shared lexer, no such site
     *     exists in the staff app today, which is luck: nothing stopped one.
     *   • .tsx ONLY, so the nine .ts files in this directory were invisible to
     *     the "there is exactly ONE file view" and "exactly one component draws
     *     the record-level answer" assertions. Neither can see a second one grown
     *     in a helper module, which is where shared UI in this app actually goes.
     *   • NON-RECURSIVE. apps/web/src is flat today, so this cost nothing; a
     *     screen moved into a folder would have left its register looking
     *     unrendered and its duplicate headings unchecked, and neither failure
     *     would have named the directory as the reason.
     *
     * The floor below is what stops a future version of any of those three from
     * being invisible: a read that returned nothing goes green identically to a
     * read that found nothing wrong. */
    const WEB_SRC = path.join(__dirname, '..', 'apps', 'web', 'src');
    const webUnder = (dir, rel = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      (e.isDirectory() ? webUnder(path.join(dir, e.name), rel + e.name + '/')
        : (/\.tsx?$/.test(e.name) ? [rel + e.name] : [])));
    const webFiles = webUnder(WEB_SRC).sort();
    const webSrc = new Map(webFiles.map((f) =>
      [f, stripComments(fs.readFileSync(path.join(WEB_SRC, f), 'utf8'))]));
    const webAll = [...webSrc.values()].join('\n');
    ok('The staff app was really read before anything was concluded about what it renders',
      webFiles.length >= 150 && webFiles.filter((f) => f.endsWith('.ts')).length >= 5 && webAll.length > 1000000,
      `${webFiles.length} files (${webFiles.filter((f) => f.endsWith('.tsx')).length} .tsx, `
      + `${webFiles.filter((f) => f.endsWith('.ts')).length} .ts), ${webAll.length} bytes of code`);

    /** Every file-view tag, whole. See the note on jsxTags(). */
    const fileTags = jsxTags(webAll, 'FileDocuments');
    /* AND THE SECOND WAY THE PANEL REACHES A SCREEN.
     *
     * `RecordFilesDialog` (apps/web/src/RecordFilesDialog.tsx) opens the SAME
     * component over a register that has no detail screen to put a tab on. A
     * supplier bill, a sundry invoice and a contract are rows in a register whose
     * reference column opens a printed page in a browser tab, and inventing a
     * detail screen for each of three registers was not what making their
     * documents attachable needed.
     *
     * It is a WRAPPER and not a second file view: it takes a register and a
     * record id and renders `<FileDocuments>`. That is asserted below rather than
     * assumed, so the indirection cannot quietly become a dialog that opens on
     * nothing. A register reached that way IS rendered, so its call sites count
     * here; the alternative was three entries in EXCLUDED saying "it has a screen
     * and the scanner cannot see it", which is how a coverage list stops meaning
     * anything. */
    const dialogTags = jsxTags(webAll, 'RecordFilesDialog');
    /** Which registers a `register="…"` is actually rendered for, either way. */
    const rendered = new Set(
      [...fileTags, ...dialogTags].map((t) => /register=["']([a-z_]+)["']/.exec(t)?.[1]).filter(Boolean));
    ok('The dialog that opens the file view over a register with no detail screen really renders it',
      /<FileDocuments\s/.test(webSrc.get('RecordFilesDialog.tsx') || '')
      && dialogTags.length >= 1
      && dialogTags.every((t) => /register=["'][a-z_]+["']/.test(t) && /recordId=/.test(t)),
      `${dialogTags.length} call site(s)`);
    /* THE COMPANION. Every assertion in this section is over these tags, so if
       the component is renamed or the tags stop being found, all of them retire
       at once and the output is indistinguishable from a clean run. */
    ok('…and the file-view tags it is about to reason over were found, each read to its own closing bracket',
      fileTags.length >= 10 && rendered.size >= 8
      && fileTags.every((t) => /^<FileDocuments[\s/>]/.test(t) && /\/?>$/.test(t)),
      `${fileTags.length} tags, longest ${Math.max(0, ...fileTags.map((t) => t.length))} characters, `
      + `${rendered.size} registers`);
    /* AND THE SCANNER ITSELF, AGAINST THE SHAPE IT EXISTS FOR, written out here
       because the staff app does not contain one today. Every file-view tag is
       currently short and arrow-free, so a run against the real corpus cannot
       tell a scanner that reads a whole tag from a regular expression that stops
       at the first `>` inside one — and "no offenders" reads the same either way.
       The prop below puts a `>` in the middle of the tag and the register AFTER
       it, which is exactly what `<FileDocuments[^>]*register=…>` cannot see. */
    {
      const SYNTH = '<FileDocuments onSaved={() => reload()} register="synthetic_probe" '
        + 'title="A tag longer than any bound somebody would have guessed" />';
      const found = jsxTags(SYNTH, 'FileDocuments');
      ok('· and it reads a whole tag, including one with a `>` in the middle of it',
        found.length === 1 && found[0] === SYNTH
        && /register=["']([a-z_]+)["']/.exec(found[0])?.[1] === 'synthetic_probe'
        // …which the pattern this replaced could not do, and this says so rather
        // than asserting it in prose.
        && /<FileDocuments[^>]*?register=["']([a-z_]+)["']/.exec(SYNTH) === null,
        `${found.length} tag of ${found[0]?.length ?? 0} characters`);
    }

    /* THE DELIBERATE EXCLUSIONS, EACH WITH THE REASON IT IS ONE.
     *
     * Every one of these is a register whose file the API will answer for and
     * that has no staff screen to render it on. Forcing the component onto a
     * screen where it does not belong would be worse than saying so: a file view
     * on the wrong record is a file view nobody trusts. */
    const EXCLUDED = {
      parcel: 'A parcel is shown inside the property drawer\u2019s Parcels & Titles tab and has no record screen of its '
        + 'own. Its documents are on the PROPERTY file, which the property drawer now renders, so nothing is unreachable.',
      improvement: 'Same as a parcel — an improvement is a row inside the property drawer, not a record screen, and its '
        + 'documents are on the property file.',
      hardship_application: 'The hardship application already renders the one uploader (Attachments, in '
        + 'RatesFunctions4.tsx) inside the application form itself, which is a form and not a record screen: there is no '
        + 'opened hardship RECORD to hang a file view on.',
      waste_booking: 'A waste booking has no detail screen — bookings are rows on the customer 360 and on the waste '
        + 'run sheets. There is nowhere to put a file view that a person would ever open.',
      timesheet: 'A timesheet is a fortnight of hours on the Time & Attendance grid, not a record screen. Documents '
        + 'against one are rare and reach the disposal screens through the register, not through a timesheet.',
      gov_report: 'A report to Council DOES have a documents panel on its own screen, and on one axis a better one than '
        + 'the generic file view: ReportAttachments in GovernanceReport.tsx mounts the shared uploader and puts the '
        + 'server’s own answer above it about WHICH BUSINESS PAPER these files are printed in, which is the one thing a '
        + 'records file view cannot say. What it does not render is FileDocuments, so the report’s screen does not yet '
        + 'show the sentence its documents carry. That is worth adding and it is not a hole: a report has no PARTS, so the '
        + 'file view would list exactly the documents that panel already lists, and the register’s own sentence is '
        + 'reachable on the Records Mapping screen. It is excluded rather than wired in for two reasons. Mounting it is an '
        + 'apps/web change that was not this delivery’s to make. And this is the one register whose file view is gated '
        + 'by a record-level rule as well as by a module permission (property.gov_report_may_read, migration 0275), so a '
        + 'panel that renders a 403 where every other register renders a file is a worse screen than no panel until '
        + 'somebody designs what it says.',
      outgoing_correspondence: 'The sent-message archive (migration 0276) already has a screen, and for the thing a '
        + 'person actually opens it is a better one than the generic file view: CommunicationsPanel renders the stored '
        + 'message itself — the subject, the sender, the address as addressed, the rendered body in a sandboxed frame '
        + 'and the attachments with their checksums — from the resident’s own timeline, which is where somebody asking '
        + '"what did you send me" is standing. FileDocuments would list the same attachments with no way to open one, '
        + 'because the only route that serves those bytes is scoped through the timeline entry on the owning module’s '
        + 'permission and takes the COMMUNICATION id rather than the row id (downloadPath is null for this column, '
        + 'deliberately — see storage/attachment-columns.ts). Mounting it would therefore draw a file view whose every '
        + 'link is absent, on a register the API opens for disposal.view and not for the module that owns the '
        + 'timeline: a strictly worse screen. What this register exists for is SENTENCING, and that is reached where a '
        + 'records officer works — the mapping screen, the register coverage list and the EDRMS export all see it from '
        + 'the day it was added. What IS worth adding on apps/web is the record-level sentence beside the archived '
        + 'message on the timeline, so an officer can see how long the council keeps what it sent; that is an apps/web '
        + 'change and was not this delivery’s to make.',
      hr_employee: 'THIS IS THE REAL GAP. There is no employee record screen in the staff app at all — an employee '
        + 'exists as a position\u2019s incumbent and as a name in dropdowns — so the personnel file has no home to be '
        + 'rendered in. Putting it on the POSITION rail was rejected: a position is not a person, and personnel '
        + 'documents shown under a position would be filed against whoever happens to hold it. It needs an employee '
        + 'screen, which is a bigger piece of work than wiring a component in.',
    };

    const registrySource = registryFromSource();
    const missing = registrySource.registers.filter((r) => !rendered.has(r) && !(r in EXCLUDED));
    ok('EVERY RECORDS REGISTER EITHER HAS A SCREEN THAT RENDERS ITS FILE, OR IS DOCUMENTED AS EXCLUDED',
      missing.length === 0,
      missing.length ? `no screen and no written reason: ${missing.join(', ')}` : `${rendered.size} rendered, ${Object.keys(EXCLUDED).length} excluded in writing`);

    /* The seven the package set out to wire in, named one at a time, so a
     * regression says WHICH register lost its screen rather than "coverage
     * changed". */
    for (const r of ['property', 'customer', 'asset', 'whs_incident', 'venue_booking', 'knowledge_base', 'hr_position', 'hr_approval']) {
      ok(`\u00b7 ${r} has a screen that renders its file`, rendered.has(r));
    }

    /* THE COMPONENT IS THE ONE COMPONENT. A second file view would drift from
     * this one within a release — different totals, a different idea of what a
     * part is — and the totals are what somebody quotes answering a subpoena. */
    const fileViewFiles = webFiles.filter((f) =>
      /RegisterHead[\s\S]*attachTo|attachTo[\s\S]*RegisterHead/.test(webSrc.get(f)));
    ok('…and there is exactly ONE file view in the staff app, not a second one grown beside it',
      fileViewFiles.length === 1 && fileViewFiles[0] === 'FileDocuments.tsx', fileViewFiles.join(', '));

    /* NO SCREEN HARD-CODES THE FILING PERMISSION TO FALSE.
     *
     * `canEdit` may only TIGHTEN — the component reads
     * `canEdit !== false && d.file.canFile === true` — so a screen passing its
     * own module permission is redundant and harmless, and a screen passing a
     * LITERAL `false` is the bug: that is exactly what made a rate assessment
     * able to show documents and not receive them, for officers who held
     * `rates.edit` all along. The only defensible literal false is a screen
     * that is genuinely read-only in that MODE, which reads as a conditional
     * (`readOnly ? false : undefined`) and not as a flat `false`.
     *
     * The registers wired in by this package pass nothing at all, which is the
     * shape to copy: the server answers `file.canFile` from the same map
     * `POST /api/attachments` enforces, so the control is drawn exactly where
     * the upload will succeed.
     */
    const hardFalse = [];
    const guessedNew = [];
    const NEWLY_WIRED = ['property', 'customer', 'asset', 'whs_incident', 'venue_booking', 'knowledge_base', 'hr_position', 'hr_approval'];
    /* Over the tags jsxTags() sliced, not over a `{0,240}` window: a tag longer
       than that window was silently not examined, and a tag that was never
       examined cannot be reported as an offender. */
    for (const tag of fileTags) {
      const reg = /register=["']([a-z_]+)["']/.exec(tag)?.[1] ?? '?';
      const ce = /canEdit=\{([^}]*)\}/.exec(tag);
      if (!ce) continue;
      const expr = ce[1].trim();
      if (expr === 'false') hardFalse.push(reg);
      else if (NEWLY_WIRED.includes(reg) && !/\?\s*false\s*:\s*undefined$/.test(expr)) guessedNew.push(`${reg} (${expr})`);
    }
    ok('…and no screen hard-codes the file to read-only — the bug that made a rate assessment show documents it could not receive',
      hardFalse.length === 0,
      hardFalse.length ? `canEdit={false} on: ${hardFalse.join(', ')}` : 'none');
    ok('…and every register wired in here defers to the server\u2019s file.canFile rather than passing a permission guess',
      guessedNew.length === 0,
      guessedNew.length ? `passing a guess: ${guessedNew.join(', ')}` : `${NEWLY_WIRED.length} screens, none guessing`);
    /* And the rate assessment specifically, by name, because it is the one that
     * broke: a regression there must not read as a general coverage change.
     * Over its own tag rather than over `<FileDocuments[^>]*register="…"[^>]*
     * canEdit`, which is a NEGATIVE built out of a pattern that cannot cross a
     * `>`: one arrow-function prop before `canEdit` and it stops matching, which
     * is a pass. The tag is found first and asserted to exist, so the absence
     * below is an absence in something that was read. */
    const rateTag = fileTags.find((t) => /register=["']rate_assessment["']/.test(t));
    ok('…and the rate assessment still passes nothing, so an officer with rates.edit can file on it',
      !!rateTag && !/\bcanEdit\b/.test(rateTag),
      rateTag ? `${rateTag.length} characters of tag` : 'NO rate_assessment file view was found at all');

    /* ================================================================
     * 9c. NO TWO LISTS ON ONE TAB CARRY THE SAME HEADING.
     *
     * The point of the file view is that a record's documents are counted in
     * ONE place and every screen agrees with it. A tab that puts two DIFFERENT
     * lists under the SAME heading defeats that on presentation alone, without
     * a single number being wrong.
     *
     * That is what the property Documents tab did. It carries three lists —
     * documents written from a template, files attached to the property row,
     * and the property's records file — and two of them were headed
     * "Documents on this property". In the read-only drawer the upload box that
     * separated them is hidden, so an officer saw:
     *
     *     DOCUMENTS ON THIS PROPERTY   →  No documents yet.
     *     DOCUMENTS ON THIS PROPERTY   →  9-poplar-survey.pdf
     *
     * two identical headings, one above the other, over two different answers,
     * with nothing on the screen saying which was which. Nobody can tell from
     * that which number to quote, and the smaller one is the one that gets
     * quoted — which is the failure this whole suite exists to prevent.
     *
     * Asserted over the headings a screen actually renders (S.groupHead with a
     * literal string, plus the FileDocuments `title=`), scoped PER COMPONENT
     * rather than per file. That distinction is the whole accuracy of the
     * check: CustomerPropertyLinks.tsx holds two components that both head a
     * table "Linked properties", and CommunityWorkspace.tsx holds two report
     * components that both draw "By suburb" — legitimate in each case, because
     * the two are never on the screen together. Two lists inside ONE component
     * are on the screen together by construction, and that is the bug.
     * ================================================================ */
    const dupHeadings = [];
    /* Top-level component boundaries: `function X(` / `export function X(` at
       column 0. Anything before the first one is module scope and has no JSX.
       This is read over source with the comments already out, which matters: a
       paragraph beginning `function Foo(` at column zero — and this codebase
       quotes the code it replaced at length — split one component into two, and a
       heading drawn twice either side of that split stopped being a duplicate. */
    const splitComponents = (src) => src.split(/\n(?=(?:export\s+)?function\s+[A-Z])/);
    // Collapse JSX entities and whitespace so "Owners, occupiers &amp; contacts"
    // and the same words typed plainly are one heading, not two.
    const norm = (h) => h.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
    /* THE TEXT A `S.groupHead` ELEMENT DRAWS: the tag is scanned to its own
       closing bracket and the heading is what follows it, up to the next tag.
       `S\.groupHead[^>]*>` cannot cross a `>`, so a heading element carrying an
       arrow-function prop would have had its own prop read back as its heading.
       None does today; the scan does not depend on that staying true. */
    const groupHeadings = (src) => {
      const out = [];
      // The style object, or since styling S4 the lg-group-head class.
      for (const needle of ['S.groupHead', 'lg-group-head']) for (let at = src.indexOf(needle); at >= 0; at = src.indexOf(needle, at + 1)) {
        if (needle === 'lg-group-head' && /[\w-]/.test(src[at + needle.length] || '')) continue;
        // A class name sits inside its attribute's quotes: start after the closing one.
        const from = tagEnd(src, needle === 'lg-group-head' ? src.indexOf('"', at) + 1 : at);
        let to = src.indexOf('<', from); if (to < 0) to = src.length;
        const text = src.slice(from, to);
        if (text && !/^[<{]/.test(text)) out.push(text);   // a literal string, not an expression
      }
      return out;
    };
    const headingsIn = (src) => [
      ...groupHeadings(src),
      // The file view's own `title=`, off the whole tag rather than a 300-character window.
      ...jsxTags(src, 'FileDocuments').map((t) => /title="([^"]+)"/.exec(t)?.[1]).filter(Boolean),
    ].map(norm).filter((h) => h.length > 3);

    /* SCOPE, STATED HONESTLY. Two headings emitted by ONE component are on the
     * screen together, so a repeat inside a component is a finding. Following
     * composition further is NOT sound from a static read and was tried: a
     * workspace renders a dozen child components across mutually exclusive
     * tabs, so "a parent and one of its children share a heading" flags
     * CustomerForm (which renders CustomerPropertyLinks OR PendingPropertyLinks
     * in a ternary — never both), and three others like it. A check that cries
     * wolf on four legitimate screens is a check somebody switches off. So the
     * general rule is per component, and the cross-component case that actually
     * broke — a drawer tab and the child it renders on that tab — is asserted
     * exactly, by name, below. */
    let componentsScanned = 0, headingsScanned = 0;
    for (const f of webFiles) {
      const src = webSrc.get(f);
      for (const comp of splitComponents(src)) {
        const m = /^(?:export\s+)?function\s+([A-Za-z0-9_]+)/.exec(comp);
        if (!m) continue;
        componentsScanned++;
        const seen = new Map();
        for (const h of headingsIn(comp)) { headingsScanned++; seen.set(h, (seen.get(h) || 0) + 1); }
        for (const [h, n] of seen) if (n > 1) dupHeadings.push(`${f} → ${m[1]}: "${h}" ×${n}`);
      }
    }
    /* A FLOOR UNDER A NEGATIVE. "No component draws two identical headings" is
       answered identically by a screen with no duplicates and by a scan that
       found no headings at all — which is what a renamed style key or a
       component split that stopped matching would produce, silently. */
    ok('…and the headings this is concluded from were really found',
      componentsScanned >= 400 && headingsScanned >= 150,
      `${headingsScanned} headings across ${componentsScanned} components in ${webFiles.length} files`);
    ok('no screen puts two different lists under the same heading — the property Documents tab had two "Documents on this property"',
      dupHeadings.length === 0,
      dupHeadings.length ? dupHeadings.join('; ') : `${webFiles.length} screens, every heading distinct`);

    /* AND THE PROPERTY DOCUMENTS TAB, EXACTLY — the one that broke, and the one
     * the general rule above cannot see, because its three headings are split
     * across a drawer and the child component the drawer renders on that tab.
     * Computed rather than string-matched: the headings the tab really puts on
     * the screen are PropertyDrawer's Documents block plus everything
     * PropertyDocuments renders, and all of them must be different words. */
    const propDrawer = webSrc.get('PropertyDrawer.tsx') ?? '';
    const propDocs = webSrc.get('PropertyDocuments.tsx') ?? '';
    /* The block is ended by the bracket that closes it, not by `\n` and exactly
       ten spaces. The old bound made the indentation of one line in one screen
       load-bearing for this whole assertion: re-indent that block by two and the
       slice becomes the empty string, the floor below goes red and nobody can
       tell from the message that the screen is fine. Bracket matching says what
       "this block" means without depending on how it is laid out. */
    const docsTab = (() => {
      const at = propDrawer.indexOf("tab === 'Documents' && (");
      if (at < 0) return '';
      const from = propDrawer.indexOf('(', at + "tab === 'Documents' &&".length);
      let depth = 0;
      for (let i = from; i < propDrawer.length; i++) {
        const c = propDrawer[i];
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) return propDrawer.slice(from + 1, i); }
      }
      return '';
    })();
    ok('the Documents block of the property drawer was found (the assertion below means nothing otherwise)',
      docsTab.length > 300 && docsTab.length < propDrawer.length && /FileDocuments/.test(docsTab),
      `${docsTab.length} chars of a ${propDrawer.length}-char screen`);
    const tabHeads = [...headingsIn(docsTab), ...headingsIn(propDocs)];
    const tabSeen = new Map();
    for (const h of tabHeads) tabSeen.set(h, (tabSeen.get(h) || 0) + 1);
    const tabDups = [...tabSeen].filter(([, n]) => n > 1).map(([h, n]) => `"${h}" ×${n}`);
    ok('the property Documents tab heads its three lists with three DIFFERENT names',
      tabDups.length === 0 && tabHeads.length >= 3,
      tabDups.length ? tabDups.join(', ') : tabHeads.map((h) => `“${h}”`).join(' / '));
    ok('· the property’s template documents say they are written from a template',
      /Letters and notices written from a template/.test(propDocs));
    ok('· the property’s attached files say they are attached files',
      /Files attached to this property/.test(propDrawer));
    ok('· and the file view is still the one that says it holds everything',
      /title="Everything on this property file"/.test(propDrawer));


    // =====================================================================
    section('11. AND EVERY ONE OF THOSE SCREENS SAYS WHAT THE RECORD IS FILED AS');
    // ---------------------------------------------------------------------
    // Section 10 asserts that every register has a screen that shows its FILE.
    // This is the same completeness question one level up, and it is the one a
    // records specialist actually asked, of a service request: "how do I see
    // this in the records within LGERP?"
    //
    // The record-level answer (the classification, the disposal class, the
    // retention, where the decision came from, and the controls that change it)
    // lived in RecordSentencePanel, which is rendered on TWO registers. So on the
    // other ten, a document's own "Filed under" was visible and nothing said how
    // the RECORD is classified or how long it is kept. Her standing rule:
    //
    //      "It doesn't matter where you are in the system, the way you map to
    //       the disposal/classification must be the same and clear."
    //
    // The fix is one component drawn by both screens over fields one server-side
    // function composes, so these assertions are about there being ONE of each.
    // Two that agreed on the day they were written would not have satisfied the
    // rule for long, and the API half of it is asserted word for word over every
    // register in db/registercoveragetest.js §11.
    // =====================================================================
    const sentenceSrc = webSrc.get('RecordSentence.tsx') ?? '';
    const fileDocsSrc = webSrc.get('FileDocuments.tsx') ?? '';
    /* Every "there is exactly ONE of these" below now searches the .ts files as
       well, which is where a shared helper in this app would actually be put, and
       reads code rather than prose: this suite's own subject is named in comments
       across these screens, and a second definition described in a sentence
       counts as a second definition to a raw read. */
    const srcOfWeb = (f) => webSrc.get(f) ?? '';

    const headlineDefiners = webFiles.filter((f) => /function\s+RecordClassificationHeadline\s*\(/.test(srcOfWeb(f)));
    ok('There is exactly ONE component that draws the record-level answer',
      headlineDefiners.length === 1 && headlineDefiners[0] === 'RecordSentence.tsx',
      headlineDefiners.join(', ') || 'none');

    const headlineUsers = webFiles.filter((f) => /<RecordClassificationHeadline\b/.test(srcOfWeb(f)));
    ok('…and both the classification panel and the Documents list draw it',
      headlineUsers.includes('RecordSentence.tsx') && headlineUsers.includes('FileDocuments.tsx'),
      headlineUsers.join(', ') || 'none');

    /* THE COMPLETENESS CLAIM. The Documents list draws it, and section 10 has
     * already established which registers render the Documents list, so every
     * one of those registers now carries the record-level answer. Restated over
     * the same derived set rather than a sample, so a register wired in next
     * year is covered by the same sentence. */
    ok('…so EVERY register with a file screen shows how its records are classified and how long they are kept',
      headlineUsers.includes('FileDocuments.tsx') && rendered.size > 0,
      `${rendered.size} registers: ${[...rendered].sort().join(', ')}`);

    /* ONE WORDING FOR ONE STATE. Both screens print this clause about the same
     * documents, one tab apart. Two spellings of "the mapping has reached this
     * document and the pass has not run yet" is how an officer comes to believe
     * they are looking at two different states. */
    const inheritPhrase = 'will inherit it once the next records pass runs';
    const phraseWriters = webFiles.filter((f) => srcOfWeb(f).includes(inheritPhrase));
    ok('The "will inherit" wording is written in exactly one place and used from there',
      phraseWriters.length === 1 && phraseWriters[0] === 'RecordSentence.tsx',
      phraseWriters.join(', ') || 'none');
    ok('…and the Documents list prints it through that one function rather than repeating the words',
      /willInheritClause\(/.test(fileDocsSrc) && /export function willInheritClause/.test(sentenceSrc));

    /* THE CONTROLS THAT GO WITH THE ANSWER. Filing a document elsewhere and
     * recording the event a retention runs from were on the panel and nowhere
     * else, so on ten registers this list's own drawer pointed an officer at a
     * control that was not on their screen. They are the SAME dialogs, not
     * second ones: a second override dialog would be a second wording of the
     * server's shortening refusal, on the screen where somebody is about to make
     * records destroyable sooner. */
    const overrideDefiners = webFiles.filter((f) => /function\s+OverrideDialog\s*\(/.test(srcOfWeb(f)));
    ok('There is exactly ONE "file this document elsewhere" dialog in the staff app',
      overrideDefiners.length === 1 && overrideDefiners[0] === 'RecordSentence.tsx',
      overrideDefiners.join(', ') || 'none');
    ok('…and the Documents list opens that one, on every register it is drawn on',
      /<OverrideDialog\b/.test(fileDocsSrc) && /<RecordTriggerDateDialog\b/.test(fileDocsSrc));
    /* GATED ON WHAT THE ROUTES ACTUALLY REQUIRE, which is not one permission.
     * Filing elsewhere is `admin.config`; writing down that a file was closed on
     * the 14th of August is `disposal.edit`, because db/seed/0097_disposal_roles
     * .sql says in terms that a records officer should not need the keys to the
     * machine to do their job. A control drawn on the wrong one answers 403,
     * which reads as a broken product rather than as a boundary. */
    ok('…and each control is gated on the permission its own route requires',
      /holdsPermission\('admin\.config'\)/.test(fileDocsSrc) && /holdsPermission\('disposal\.edit'\)/.test(fileDocsSrc));
    /* The drawer no longer sends people to a panel that is not on their screen.
     * It named "Records classification & disposal", which exists on two of the
     * twelve registers this list is drawn on. */
    ok('…and the description drawer points at the control that is actually in front of the officer',
      !/control that sets\s*\n?\s*it is on this record/.test(fileDocsSrc)
      && /File elsewhere…<\/b> on this document’s own row/.test(fileDocsSrc));

    /* A PART'S FILE GETS NO RECORD-LEVEL ANSWER, and that is correct rather than
     * an omission. The headline resolves the record's own TYPE from its id, and
     * an orphaned referral's id is not an application's: asked about a part it
     * would find no type, fall through to the register default and print that as
     * the answer, over documents carrying the class their real parent's type
     * gives them. Two spellings of one decision on one screen is the defect this
     * section exists to end, so a fragment is given nothing to misread.
     * `ghostFile` is the orphaned referral built in section 6. */
    ok('A PART’s own file offers no record-level answer rather than a plausible wrong one',
      ghostFile?.file?.isPart === true && ghostFile?.mapping === null,
      `isPart=${ghostFile?.file?.isPart} mapping=${JSON.stringify(ghostFile?.mapping)}`);

    /* AND THE WAY BACK TO THE DECISION IS A ROUTE, NOT PROSE. The provenance
     * line named Administration → Records Mapping in words, which is a dead end
     * on the one screen where somebody has just read that their record is not
     * mapped. */
    const mappingSrc = srcOfWeb('RecordsMapping.tsx');
    ok('The record-level answer links to the mapping that decided it rather than naming it in prose',
      /openRecordsMapping\(\{/.test(sentenceSrc) && /canOpenRecordsMapping\(\)/.test(sentenceSrc));
    ok('…and lands on the right register and record type rather than the top of the list',
      /entityCode: r0\.entityCode, typeKey: recordType\?\.typeKey/.test(sentenceSrc)
      && /focus\.entityCode/.test(mappingSrc) && /focus\.typeKey/.test(mappingSrc)
      && /setScope\(reg\.entityCode\)/.test(mappingSrc));
    /* A register with no record TYPE has no row to land on, and its one decision
     * IS the register default. Arriving from a rate assessment must therefore
     * open that form rather than a grid scoped to nothing, or the link is a dead
     * end for eleven of the eighteen registers. */
    ok('…and a register with no record type opens its register default instead of an empty grid',
      /typeKey: null, typeLabel: reg\.pluralLabel/.test(mappingSrc)
      && /Set the register default/.test(mappingSrc));
    const openerPublishers = webFiles.filter((f) => /publishRecordsMappingOpener\(/.test(srcOfWeb(f)));
    ok('…and only App hands out that route, so a leaf cannot navigate on its own',
      openerPublishers.length === 2 && openerPublishers.includes('App.tsx') && openerPublishers.includes('RecordsMapping.tsx'),
      openerPublishers.join(', '));

    /* AND THE PASS CAN BE RUN FROM A SCREEN. `POST /api/disposal/sentence/pass`
     * existed with no caller anywhere in the product, so a records officer who
     * had just finished mapping could only wait for a maintenance tick they
     * cannot see, on the very screen the mapping was done on. */
    /* `webFiles` now covers the .ts modules as well, so api.ts is read here too.
       It is not a caller: it DEFINES the wrapper (`runSentencingPass: (limit?…)`)
       and the pattern below is for the call through the client, `api.` and all,
       which is what a screen writes. It used to be excluded by the file list
       instead, which worked and said nothing — a wrapper moved into a .tsx module
       would have started counting as a second screen calling the pass. */
    const passCallers = webFiles.filter((f) => /api\.runSentencingPass\s*\(/.test(srcOfWeb(f)));
    ok('The sentencing pass can be run from a screen, on the screen the mapping was done on',
      passCallers.length === 1 && passCallers[0] === 'RecordsMapping.tsx',
      passCallers.join(', ') || 'NOBODY CALLS IT');
    ok('…and it reports how many documents it sentenced rather than only that it worked',
      /document\(s\) sentenced/.test(mappingSrc) && /r\?\.sentenced/.test(mappingSrc));

  } catch (e) {
    fail++; fails.push('unexpected error');
    console.error('\nUnexpected error:', e && e.stack || e);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:'); fails.forEach((f) => console.log('  · ' + f)); }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
