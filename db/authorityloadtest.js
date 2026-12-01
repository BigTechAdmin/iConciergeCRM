/* =============================================================================
 * LGERP authority-load self-test — DID WE TRANSCRIBE THE LEGAL INSTRUMENT?
 *
 * disposaltest proves the sentencing MACHINERY is safe. This suite proves the
 * DATA is right, and the two are different questions with different failure
 * modes. A perfectly safe engine fed a retention period that is one year short
 * destroys records a year early, lawfully as far as the system can tell, with
 * nothing on any screen to notice.
 *
 * LGERP now ships ten published NSW State Archives authorities with all 1,491 of
 * their classes. Nobody typed them: they are transcribed from the exports State
 * Archives issue, staged verbatim in db/authorities/, read by ONE parser
 * (apps/api/src/disposal/authority-file.ts), and turned into seed 0098 by
 * db/gen-authority-seed.js. That is a better process than typing, but it is only
 * as good as its checks — so this suite reads the SOURCE FILES and compares them
 * to what is actually in the database.
 *
 * ================= WHAT IS ASSERTED, AND WHAT EACH ONE PREVENTS =============
 *
 *   1.  EVERY AUTHORITY, WITH ITS EXACT ROW COUNT. FA450 122, GA28 1016,
 *       FA367 95, GA37 82, GA40 72, FA402 60, FA404 15, GDA08 13, FA428 11,
 *       GDA17 5 — 1,491 in total. A count that has drifted is a class of a legal
 *       instrument that was dropped, and a dropped class is a record nobody can
 *       sentence rather than a record destroyed early — but it is invisible
 *       either way without this.
 *
 *   2.  EVERY ROW OF EVERY FILE, FIELD BY FIELD, against the file it came from.
 *       Not a sample: all 1,491. This is the assertion the others are details of.
 *
 *   3.  THE 36 MULTI-TRIGGER CLASSES KEEP EVERY LEG, and FA450-05.03 keeps both
 *       the 25-year Date of Birth leg and the 7-year Termination Date leg. Those
 *       36 are the child, patient and care-recipient classes. Collapsing one to
 *       its shorter leg destroys a record about a child up to eighteen years
 *       early, and the resulting due date looks exactly as correct as a right one.
 *
 *   4.  THE SIX CLASSES MEASURED IN MONTHS KEEP THEIR MONTHS. `retention_years`
 *       truncates 3 months to 0, and 0 years is a real instruction meaning
 *       "destroy at the trigger date" — so a dropped months value is not a
 *       rounding error, it is a destruction due immediately.
 *
 *   5.  RETAIN STYLE 1 (148) == ARCHIVED TRIGGERS (148). The cross-check that
 *       catches the worst single bug this format allows: FA450 and GA37 write
 *       their booleans TRUE/FALSE while the other eight write True/False, and a
 *       parser that compares case-sensitively reads TRUE as false and turns
 *       "required as State archives" into "destroy".
 *
 *   6.  BOTH BOOLEAN DIALECTS PARSE IDENTICALLY. Fed `TRUE` and `True`, the
 *       loader must produce the same row.
 *
 *   7.  A UTF-16 FILE AND ITS UTF-8 CONVERSION PRODUCE IDENTICAL ROWS. The
 *       published exports are Excel "Unicode Text" — UTF-16LE with a BOM — and a
 *       council uploads what they downloaded.
 *
 *   8.  1,472 CLASSIFICATIONS LOAD AND 1,468 RESOLVE TO A CLASS. The four that
 *       do not are REPORTED, by number, not hidden behind a NULL.
 *
 *   9.  NO SUPERSEDED LOCAL-GOVERNMENT GENERAL AUTHORITY ANYWHERE. Not in the
 *       register, and not in the shipped source or documentation. It cannot
 *       authorise a destruction, so its presence is a second answer to "what may
 *       this council destroy" and the wrong one.
 *
 *  10.  RE-LOADING A FILE CHANGES NOTHING. An upsert, not a pile-up: a council
 *       loading a revised export must not end up with two of every class, one of
 *       which is out of date and either of which might be the one a record is
 *       sentenced under.
 *
 *  11.  THE LOADER REFUSES A FILE THAT IS NOT AN AUTHORITY, and names what it
 *       expected. There is no column mapping for a legal instrument, because a
 *       mapping screen is an invitation to point "Retain Style" at "Retention
 *       (years)".
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/authorityloadtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

/* ---------------------------------------------------------------------------
 * THE THROWAWAY DATABASE NAME IS FIXED, AND THAT IS THE HOUSE CONVENTION.
 *
 * It was raised that this name carries no per-process suffix, so two concurrent
 * runs of this suite drop each other's database. True, and the suffix is
 * deliberately NOT being added, because every one of the forty-odd suites in
 * db/testall.js names its throwaway database exactly this way — a fixed
 * `lgerp_<suite>`, unique to the suite — and a lone exception would read as a
 * rule the others had forgotten. (The two that hold two databases,
 * db/pentest.js and db/securitytest.js, name them _a and _b, which is the same
 * convention and not a suffix per run.)
 *
 * It would also not work. What actually keeps two runs apart is the PORT below,
 * and that is fixed too: every suite owns one uniquely, for the reason set out
 * in db/notificationtest.js where three suites once shared theirs. Two
 * concurrent runs of THIS suite collide on 4188 before either reaches the
 * database, so a per-process database name would move the failure rather than
 * remove it, while making it look as though concurrent runs of one suite were
 * supported. Running two DIFFERENT suites at once is already safe, and the
 * per-suite database names and per-suite ports are what make it so.
 *
 * The fixed name is worth something in its own right: after a failure the
 * throwaway database is still there under a name a person can type, rather than
 * under one containing the pid of a process that has gone.
 * ------------------------------------------------------------------------- */
const TEST_DB = 'lgerp_authorityloadtest';
const PORT = 4188;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const REPO = path.join(__dirname, '..');
const AUTH_DIR = path.join(__dirname, 'authorities');
const PARSER = path.join(REPO, 'apps', 'api', 'dist', 'disposal', 'authority-file.js');

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-authload-'));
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

if (!fs.existsSync(PARSER)) {
  console.error(`\nThe API has not been built — ${PARSER} is missing.\n` +
    `This suite reads the authority files with the SAME parser the server uses, on purpose:\n` +
    `a test with a parser of its own would agree with itself and prove nothing.\n` +
    `Build it first:  cd apps/api && npm run build\n`);
  process.exit(2);
}
const A = require(PARSER);

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(600); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(REPO, 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/**
 * Upload a file through the real batch path and wait for it.
 *
 * The content goes up as a STRING, because that is what the wizard's endpoint
 * takes — which is exactly why the parser has to repair UTF-16 text that has
 * been read as single-byte. See repairUtf16Text.
 */
async function runBatch(entity, text, mode = 'commit') {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.txt`, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  for (let i = 0, seq = 0; i < text.length; i += 3e6, seq++) {
    const r = await P(`/api/migration/batches/${id}/chunk`, { seq, content: text.slice(i, i + 3e6) });
    if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  }
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 2400; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(250);
  }
  return { batchId: id, status: 'timed-out' };
}

/** The expected class count of every shipped authority — the numbers a records
 *  specialist reads off the published instruments, stated here rather than
 *  computed, so a change in either the files or the loader is caught. */
const EXPECTED = {
  FA450: 122, GA28: 1016, FA367: 95, GA37: 82, GA40: 72,
  FA402: 60, FA404: 15, GDA08: 13, FA428: 11, GDA17: 5,
};
const EXPECTED_TOTAL = 1491;

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP authority-load self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/seed load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  /* THIS SUITE IS ABOUT THE NSW AUTHORITIES, as transcribed: every count below
     is theirs. The WA local government authority ships beside them (seed 0171)
     and is proven in db/wadisposaltest.js, so it is taken out of this throwaway
     database first rather than added into every total here. */
  await tdb.query(`DELETE FROM disposal.authority WHERE jurisdiction <> 'NSW'`);
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    // =====================================================================
    section('1. THE TEN AUTHORITIES, WITH THE EXACT COUNTS OF THE PUBLISHED INSTRUMENTS');
    // =====================================================================
    const auths = await all(
      `SELECT a.number, a.status, a.class_load_state, a.is_shipped, a.kind, a.schedule_source_file,
              (SELECT count(*)::int FROM disposal.class c WHERE c.authority_id = a.id) AS classes
         FROM disposal.authority a ORDER BY a.number`);
    const byNumber = Object.fromEntries(auths.map((a) => [a.number, a]));

    for (const [number, expected] of Object.entries(EXPECTED)) {
      const got = byNumber[number];
      ok(`${number} ships with exactly ${expected} classes`,
        Number(got?.classes) === expected,
        got ? `${got.classes} class(es), ${got.class_load_state}` : 'THE AUTHORITY IS MISSING ENTIRELY');
    }
    const total = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    ok(`ALL ${EXPECTED_TOTAL} CLASSES ARE THERE, AND NOT ONE WAS SILENTLY DROPPED`,
      total === EXPECTED_TOTAL, `${total} classes in disposal.class`);
    ok('…each authority shipped, in force, and its class list marked LOADED — which is what lets a record fall due',
      Object.keys(EXPECTED).every((n) => byNumber[n]?.is_shipped && byNumber[n]?.status === 'in_force'
                                       && byNumber[n]?.class_load_state === 'loaded'),
      Object.keys(EXPECTED).filter((n) => byNumber[n]?.class_load_state !== 'loaded').join(', ') || 'all ten loaded');
    ok('…and each names the published file it was transcribed from, so "where did this period come from" has an answer',
      Object.keys(EXPECTED).every((n) => !!byNumber[n]?.schedule_source_file),
      Object.keys(EXPECTED).map((n) => byNumber[n]?.schedule_source_file).filter(Boolean).length + ' of 10');

    // =====================================================================
    section('2. EVERY ROW OF EVERY FILE, AGAINST THE FILE IT CAME FROM');
    // Not a sample. The source files are re-read here and compared field by
    // field with what is in the database — because the seed is generated, and a
    // generated file that has drifted from its source is exactly the failure
    // nobody notices by reading it.
    // =====================================================================
    const dbClasses = new Map((await all(
      `SELECT a.number AS authority, c.class_no, c.title, c.description, c.retention_note, c.disposal_action,
              c.is_heading, c.requires_review, c.use_earliest, c.retention_years, c.trigger_code,
              c.retain_style, c.parent_class_no, c.source_identifier, c.active_from, c.active_to,
              c.agency_specific, c.source_publisher, c.is_shipped
         FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id`))
      .map((r) => [`${r.authority}|${r.class_no.toUpperCase()}`, r]));

    const dbTriggers = new Map();
    for (const t of await all(
      `SELECT a.number AS authority, c.class_no, t.seq, t.action, t.years, t.months,
              t.trigger_field, t.user_date_name
         FROM disposal.class_trigger t
         JOIN disposal.class c ON c.id = t.class_id
         JOIN disposal.authority a ON a.id = c.authority_id
        ORDER BY t.seq`)) {
      const k = `${t.authority}|${t.class_no.toUpperCase()}`;
      if (!dbTriggers.has(k)) dbTriggers.set(k, []);
      dbTriggers.get(k).push(t);
    }

    const iso = (v) => (v == null ? null : (typeof v === 'string' ? v.slice(0, 10)
      : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`));

    let compared = 0, mismatches = [], legMismatches = [], fileTotal = 0;
    let headings = 0, leaves = 0, multi = 0, monthsClasses = [], retainStyle1 = 0, archivedLegs = 0, legTotal = 0;

    for (const spec of A.SHIPPED_AUTHORITIES) {
      const parsed = A.parseAuthorityFile(fs.readFileSync(path.join(AUTH_DIR, spec.scheduleFile)));
      fileTotal += parsed.rows.length;
      for (const raw of parsed.rows) {
        const c = A.scheduleRowToClass(raw);
        const key = `${c.authorityNumber}|${c.classNo.toUpperCase()}`;
        const row = dbClasses.get(key);
        compared++;
        if (c.isHeading) headings++; else leaves++;  // a leaf is anything that is not a heading, whether or not it carries a trigger
        if (c.triggers.length > 1) multi++;
        if (A.isStateArchiveStyle(c)) retainStyle1++;
        legTotal += c.triggers.length;
        for (const t of c.triggers) { if (t.months > 0) monthsClasses.push(`${c.classNo}=${t.months}m`); if (t.action === 'state_archive') archivedLegs++; }

        if (!row) { mismatches.push(`${key} MISSING from the register`); continue; }
        const diff = [];
        if (row.title !== c.title) diff.push('title');
        if ((row.description ?? null) !== (c.description ?? null)) diff.push('description');
        if ((row.retention_note ?? null) !== (c.retentionNote ?? null)) diff.push('retention_note');
        if (row.disposal_action !== c.disposalAction) diff.push(`action(${row.disposal_action}≠${c.disposalAction})`);
        if (row.is_heading !== c.isHeading) diff.push('is_heading');
        if (row.requires_review !== c.requiresReview) diff.push('requires_review');
        if (row.use_earliest !== c.useEarliest) diff.push('use_earliest');
        if ((row.retention_years ?? null) !== (c.summaryYears ?? null)) diff.push(`years(${row.retention_years}≠${c.summaryYears})`);
        if (row.trigger_code !== c.summaryTrigger) diff.push(`trigger(${row.trigger_code}≠${c.summaryTrigger})`);
        if ((row.retain_style ?? null) !== (c.retainStyle ?? null)) diff.push('retain_style');
        if ((row.parent_class_no ?? null) !== (c.parentClassNo ?? null)) diff.push('parent');
        if ((row.source_identifier ?? null) !== (c.sourceIdentifier ?? null)) diff.push('source_identifier');
        if (iso(row.active_from) !== c.activeFrom) diff.push(`active_from(${iso(row.active_from)}≠${c.activeFrom})`);
        if (iso(row.active_to) !== c.activeTo) diff.push(`active_to(${iso(row.active_to)}≠${c.activeTo})`);
        if ((row.agency_specific ?? null) !== (c.agencySpecific ?? null)) diff.push('agency_specific');
        if ((row.source_publisher ?? null) !== (c.sourcePublisher ?? null)) diff.push('source');
        if (!row.is_shipped) diff.push('is_shipped');
        if (diff.length) mismatches.push(`${key}: ${diff.join(', ')}`);

        const legs = dbTriggers.get(key) ?? [];
        if (legs.length !== c.triggers.length) {
          legMismatches.push(`${key}: ${legs.length} trigger(s) in the register, ${c.triggers.length} in the file`);
        } else {
          for (let i = 0; i < c.triggers.length; i++) {
            const w = c.triggers[i], g = legs[i];
            if (g.action !== w.action || g.years !== w.years || g.months !== w.months
                || g.trigger_field !== w.triggerField || (g.user_date_name ?? null) !== (w.userDateName ?? null)) {
              legMismatches.push(`${key} leg ${i + 1}: ${g.years}y${g.months}m ${g.trigger_field} ${g.user_date_name ?? ''} ≠ ${w.years}y${w.months}m ${w.triggerField} ${w.userDateName ?? ''}`);
            }
          }
        }
      }
    }

    ok(`The ten staged files contain exactly ${EXPECTED_TOTAL} rows between them`,
      fileTotal === EXPECTED_TOTAL, `${fileTotal} rows read from db/authorities/`);
    ok(`ALL ${compared} CLASSES MATCH THEIR SOURCE FILE, FIELD BY FIELD`,
      mismatches.length === 0,
      mismatches.length ? `${mismatches.length} mismatch(es): ${mismatches.slice(0, 5).join(' | ')}` : 'every field of every row');
    ok(`…and all ${legTotal} trigger legs match, in order, with their periods`,
      legMismatches.length === 0,
      legMismatches.length ? `${legMismatches.length}: ${legMismatches.slice(0, 5).join(' | ')}` : `${legTotal} legs`);

    const dbHeadings = await count(`SELECT count(*)::int AS n FROM disposal.class WHERE is_heading`);
    const dbWith = await count(`SELECT count(*)::int AS n FROM disposal.class WHERE NOT is_heading`);
    /* 426, NOT 443. 443 is the number of rows that carry no disposal trigger,
     * which is what the loader used to mistake for a heading; 426 is the number
     * that have children, which is what a heading IS (migration 0223). The
     * difference is 17 ordinary leaf entries, and three of them are Required as
     * State archives. Asserted on BOTH sides of the same comparison, the files
     * and the register, because a test pinned to the old answer is how the old
     * answer survives being corrected. */
    ok('1,065 classes can be sentenced to and 426 are headings, an entry with children',
      dbWith === 1065 && dbHeadings === 426 && leaves === 1065 && headings === 426,
      `${dbWith} classes, ${dbHeadings} headings (file says ${leaves}/${headings})`);
    ok('…and nothing may be sentenced to a heading: every one of them is retain_in_agency',
      (await count(`SELECT count(*)::int AS n FROM disposal.class WHERE is_heading AND disposal_action <> 'retain_in_agency'`)) === 0,
      'the CHECK in migration 0218 says so; this proves the data agrees');

    /* ===================================================================
     * THE PROPERTY THE HEADING COUNT IS ONLY A PROXY FOR.
     *
     * These three are Retain Style 1, carry no trigger, and say "Required as
     * State archives". Filed as headings they could not be sentenced to at all,
     * so records the authority requires to be KEPT FOR EVER had nowhere to go
     * and fell through to whatever default their register carried. "Selectable"
     * is the register's own test, `is_active AND NOT is_heading`, the
     * expression type-mapping.service.ts names selectable.
     * =================================================================== */
    const ARCHIVE_LEAVES = ['GA28-01.00.03', 'GA28-10.13.01', 'GA28-15.14.03'];
    const archiveLeaves = await all(
      `SELECT c.class_no, c.is_active AND NOT c.is_heading AS selectable, c.disposal_action, c.requires_review
         FROM disposal.class c WHERE c.class_no = ANY($1::text[]) ORDER BY c.class_no`, [ARCHIVE_LEAVES]);
    ok('The three "Required as State archives" leaf entries CAN BE SENTENCED TO',
      archiveLeaves.length === 3
      && archiveLeaves.every((r) => r.selectable && r.disposal_action === 'required_as_state_archive'),
      archiveLeaves.map((r) => `${r.class_no} ${r.selectable ? 'selectable' : 'UNREACHABLE'} ${r.disposal_action}`).join(', '));
    ok('…and the other fourteen leaf entries with no computable period cannot fall due by themselves',
      (await count(
        `SELECT count(*)::int AS n FROM disposal.class c
          WHERE NOT c.is_heading AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
            AND c.disposal_action <> 'required_as_state_archive'
            AND NOT c.requires_review`)) === 0,
      'requires_review is what stops a class with no period ever becoming due; see disposal.sentence_state');

    /* ===================================================================
     * AND THE SEED THAT PUTS IT RIGHT ON A DATABASE THAT ALREADY HAS THE FAULT.
     *
     * Migration 0223 corrected this, but it is a MIGRATION and the classes
     * arrive in a SEED: on a fresh install it ran against an empty table and did
     * nothing. Every council installed from such a build still has the fault,
     * and a corrected 0098 never reaches them because seeds are tracked by
     * filename and never run twice. Seed 0107 is what does.
     *
     * The pre-0223 state is rebuilt here and the seed is applied to it, inside a
     * transaction that is rolled back, so the suite proves the repair without
     * leaving the register in a state a later section would read.
     * =================================================================== */
    const repair = await tdb.connect();
    let repaired = null, repairError = null;
    try {
      await repair.query('BEGIN');
      await repair.query(`ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_heading_not_actionable_chk`);
      await repair.query(
        `UPDATE disposal.class c
            SET is_heading = true, disposal_action = 'retain_in_agency',
                requires_review = (c.class_no !~ '(^|\\.)00$')
           FROM disposal.authority a
          WHERE a.id = c.authority_id AND a.is_shipped
            AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)`);
      await repair.query(
        `ALTER TABLE disposal.class ADD CONSTRAINT class_heading_not_actionable_chk
           CHECK (NOT is_heading OR disposal_action = 'retain_in_agency')`);
      const broken = Number((await repair.query(
        `SELECT count(*)::int AS n FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
          WHERE a.is_shipped AND c.is_heading`)).rows[0].n);
      const seed = fs.readFileSync(path.join(__dirname, 'seed', '0107_leaf_entries_are_not_headings.sql'), 'utf8');
      await repair.query(seed);
      // Applied twice on purpose: a seed is tracked by filename and never re-run,
      // but one that is not safely re-runnable is one nobody can apply by hand to
      // a council's database when they need it.
      await repair.query(seed);
      const after = (await repair.query(
        `SELECT count(*) FILTER (WHERE c.is_heading)::int AS headings,
                count(*) FILTER (WHERE c.class_no = ANY($1::text[]) AND c.is_active AND NOT c.is_heading
                                   AND c.disposal_action = 'required_as_state_archive')::int AS selectable
           FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
          WHERE a.is_shipped`, [ARCHIVE_LEAVES])).rows[0];
      repaired = { broken, ...after };
    } catch (e) { repairError = String(e.message || e); }
    finally { try { await repair.query('ROLLBACK'); } catch {} repair.release(); }
    ok('Seed 0107 repairs a database that took the pre-fix seed, and is safe to apply twice',
      !repairError && repaired && repaired.broken === 443
      && Number(repaired.headings) === 426 && Number(repaired.selectable) === 3,
      repairError ? repairError.slice(0, 160)
        : `${repaired.broken} headings before, ${repaired.headings} after, all three State archive classes selectable`);

    // =====================================================================
    section('3. THE 36 MULTI-TRIGGER CLASSES KEEP EVERY LEG');
    // These are the child, patient and care-recipient classes. A class reduced
    // to one leg produces a due date that looks exactly as correct as a right
    // one, years too early, with nothing on any screen to say so.
    // =====================================================================
    const dbMulti = await all(
      `SELECT a.number || '-' || c.class_no AS class_no, count(*)::int AS legs
         FROM disposal.class_trigger t
         JOIN disposal.class c ON c.id = t.class_id
         JOIN disposal.authority a ON a.id = c.authority_id
        GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`);
    ok('Exactly 36 classes carry more than one trigger, as the published authorities do',
      dbMulti.length === 36 && multi === 36, `${dbMulti.length} in the register, ${multi} in the files`);
    ok('…and their summary period is NULL and their trigger reads "multiple", so nothing can read one as single-trigger',
      (await count(
        `SELECT count(*)::int AS n FROM disposal.class c
          WHERE disposal.trigger_count(c.id) > 1 AND (c.retention_years IS NOT NULL OR c.trigger_code <> 'multiple')`)) === 0,
      'migration 0218 nulls the summary on purpose: no answer forces the caller into due_on_multi');

    const dob = await all(
      `SELECT t.seq, t.action, t.years, t.months, t.trigger_field, t.user_date_name
         FROM disposal.class_trigger t
         JOIN disposal.class c ON c.id = t.class_id
         JOIN disposal.authority a ON a.id = c.authority_id
        WHERE a.number = 'FA450' AND c.class_no = 'FA450-05.03' ORDER BY t.seq`);
    ok('FA450-05.03 "Provision of direct care and/or services" keeps BOTH of its legs',
      dob.length === 2
      && dob.some((t) => t.years === 25 && t.user_date_name === 'Date of Birth' && t.action === 'destroy')
      && dob.some((t) => t.years === 7 && t.user_date_name === 'Termination Date' && t.action === 'destroy'),
      dob.map((t) => `${t.years}y ${t.user_date_name || t.trigger_field}`).join(' + ') || 'NOT FOUND');
    ok('…and the 25-year leg is the one that governs, because the authority says "whichever is the longer"',
      (await count(`SELECT count(*)::int AS n FROM disposal.class WHERE use_earliest`)) === 0,
      'Use Earliest Disposal Date is False on every one of the 1,491 published rows');

    const gda17 = await all(
      `SELECT t.seq, t.years, t.trigger_field, t.user_date_name
         FROM disposal.class_trigger t JOIN disposal.class c ON c.id = t.class_id
        WHERE c.class_no = 'GDA17-01.01.01' ORDER BY t.seq`);
    ok('GDA17-01.01.01 "Group A Hospitals" keeps all THREE of its legs',
      gda17.length === 3 && gda17.some((t) => t.years === 25 && t.user_date_name === 'Date of Birth'),
      gda17.map((t) => `${t.years}y ${t.user_date_name || t.trigger_field}`).join(' + ') || 'NOT FOUND');

    // =====================================================================
    section('4. THE SIX CLASSES MEASURED IN MONTHS KEEP THEIR MONTHS');
    // `retention_years` truncates 3 months to 0 — and 0 is a REAL instruction
    // meaning "destroy at the trigger date itself". A dropped months value is
    // therefore not a rounding error; it is a destruction due immediately.
    // =====================================================================
    const dbMonths = await all(
      `SELECT c.class_no, t.years, t.months, COALESCE(t.user_date_name, t.trigger_field) AS runs_from
         FROM disposal.class_trigger t JOIN disposal.class c ON c.id = t.class_id
        WHERE t.months > 0 ORDER BY c.class_no`);
    ok('Exactly 6 trigger legs are measured in months, and every one keeps its months',
      dbMonths.length === 6 && monthsClasses.length === 6
      && dbMonths.every((m) => [1, 3, 6].includes(m.months)),
      dbMonths.map((m) => `${m.class_no} ${m.months}m`).join(', '));
    ok('…and one of them is a single month (GA28-14.04.05), which a years-only column would have made due immediately',
      dbMonths.some((m) => m.class_no === 'GA28-14.04.05' && m.months === 1 && m.years === 0),
      dbMonths.find((m) => m.class_no === 'GA28-14.04.05')
        ? `${dbMonths.find((m) => m.class_no === 'GA28-14.04.05').months} month(s) after the ${dbMonths.find((m) => m.class_no === 'GA28-14.04.05').runs_from}`
        : 'NOT FOUND');

    // A genuine ZERO period is a real instruction and must survive as one.
    const zeroes = await count(
      `SELECT count(*)::int AS n FROM disposal.class_trigger WHERE years = 0 AND months = 0`);
    ok('A period of zero survives as zero — "destroy at the trigger date" is an instruction, not a missing value',
      zeroes === 289, `${zeroes} trigger leg(s) carry a genuine zero period`);

    // =====================================================================
    section('5. RETAIN STYLE 1 == ARCHIVED TRIGGERS — the boolean-dialect cross-check');
    // The single worst bug this file format allows. Eight of the ten exports
    // write True/False; FA450 and GA37 write TRUE/FALSE. A parser comparing
    // case-sensitively reads TRUE as false, and "required as State archives"
    // silently becomes "destroy".
    // =====================================================================
    const style1 = await count(`SELECT count(*)::int AS n FROM disposal.class WHERE retain_style = 1`);
    const archived = await count(`SELECT count(*)::int AS n FROM disposal.class_trigger WHERE action = 'state_archive'`);
    ok('148 classes are Retain Style 1 and 148 trigger legs say Archived — the two agree',
      style1 === 148 && archived === 148 && retainStyle1 === 148 && archivedLegs === 148,
      `${style1} Retain Style 1, ${archived} Archived (files: ${retainStyle1} / ${archivedLegs})`);
    ok('…and every class with an Archived trigger is actioned as required as a State archive, never destroy',
      (await count(
        `SELECT count(*)::int AS n FROM disposal.class c
          WHERE EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id AND t.action = 'state_archive')
            AND c.disposal_action <> 'required_as_state_archive'`)) === 0,
      'a record required as a State archive is never given a destruction date');

    /* THE SIX ROWS WHERE THE TWO COLUMNS DISAGREE, RECORDED RATHER THAN HIDDEN.
     *
     * The TOTALS agree exactly; six individual rows do not — three GA28 classes
     * are Retain Style 1 with no trigger at all, three others are Retain Style 0
     * with an Archived trigger. Neither column may be derived from the other, so
     * both are stored, and this is the assertion that the data really is like
     * that rather than us having quietly reconciled it. */
    const disagree = await all(
      `SELECT c.class_no, c.retain_style, disposal.trigger_count(c.id) AS legs,
              EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id AND t.action = 'state_archive') AS has_arch
         FROM disposal.class c
        WHERE (c.retain_style = 1) <> EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id AND t.action = 'state_archive')
        ORDER BY c.class_no`);
    ok('The six rows where the two columns disagree are kept AS PUBLISHED, not reconciled away',
      disagree.length === 6,
      disagree.map((d) => `${d.class_no}(style ${d.retain_style}, ${d.legs} trigger${d.legs === 1 ? '' : 's'})`).join(', '));
    note('Three are Retain Style 1 with no trigger; three are Retain Style 0 with an Archived trigger. The authority says so; we do not get a vote.');

    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    const login = await P('/api/auth/login', { username: 'gloria', password: 'lgerp' });
    tok = login.body?.token;
    ok('The API starts and a staff member can sign in', !!tok);

    // =====================================================================
    section('6. BOTH BOOLEAN DIALECTS PARSE IDENTICALLY');
    // Fed TRUE and True, the loader must produce the same row. Anything else and
    // the two files that write TRUE/FALSE lose their State archives.
    // =====================================================================
    const HEAD = A.SCHEDULE_COLUMNS.join('\t');
    const row = (bools) => [
      'Archived;0;0;DateInactive;NoRounding;;;', '20250218|21110110', 'ZZDIALECT-01.01',
      'A class required as a State archive', 'Test notes', 'SRNSW',
      bools.upper ? 'TRUE' : 'True', '1', '',
      bools.upper ? 'FALSE' : 'False', bools.upper ? 'FALSE' : 'False', bools.upper ? 'FALSE' : 'False',
      '', '900001',
    ].join('\t');
    const parseOne = (text) => A.scheduleRowToClass(A.parseAuthorityFile(text).rows[0]);
    const upper = parseOne(`${HEAD}\r\n${row({ upper: true })}\r\n`);
    const lower = parseOne(`${HEAD}\r\n${row({ upper: false })}\r\n`);
    ok('TRUE/FALSE and True/False produce an IDENTICAL row',
      JSON.stringify(upper) === JSON.stringify(lower),
      `both read as agency_specific=${upper.agencySpecific}, use_earliest=${upper.useEarliest}`);
    ok('…and the class really is read as required as a State archive, not as destroy',
      upper.disposalAction === 'required_as_state_archive' && upper.agencySpecific === true
      && upper.retainStyle === 1 && upper.useEarliest === false,
      `${upper.disposalAction}, Retain Style ${upper.retainStyle}`);

    let refused = null;
    try { parseOne(`${HEAD}\r\n${row({ upper: true }).replace(/\tTRUE\t/, '\tYES\t')}\r\n`); }
    catch (e) { refused = e.message; }
    ok('A word neither dialect uses is REFUSED, not read as false',
      !!refused && /neither True nor False/i.test(refused), (refused || 'ACCEPTED — which would silently change what happens to the records').slice(0, 100) + '…');

    // =====================================================================
    section('7. UTF-16 AND UTF-8 PRODUCE IDENTICAL ROWS');
    // The published exports are Excel "Unicode Text" — UTF-16LE with a BOM — and
    // a council uploads what they downloaded. The staged copies here are UTF-8.
    // Both must read the same, or half the councils get a different instrument.
    // =====================================================================
    const utf8Bytes = fs.readFileSync(path.join(AUTH_DIR, 'GDA_17_Schedule.txt'));
    const utf8Text = utf8Bytes.toString('utf8').replace(/^﻿/, '');
    const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf8Text, 'utf16le')]);
    const fromUtf8 = A.parseAuthorityFile(utf8Bytes).rows.map(A.scheduleRowToClass);
    const fromUtf16 = A.parseAuthorityFile(utf16Bytes).rows.map(A.scheduleRowToClass);
    ok('A UTF-16LE file with a BOM and its UTF-8 conversion parse to identical rows',
      fromUtf8.length === 5 && JSON.stringify(fromUtf8) === JSON.stringify(fromUtf16),
      `${fromUtf16.length} rows, byte-identical after parsing`);

    // The shape a UTF-16 file arrives in through the WIZARD: the browser reads
    // the file as text and the endpoint takes a JSON string, so what lands on
    // the server is the real characters with a NUL between every one of them.
    const asMangledString = utf16Bytes.toString('latin1');
    const fromMangled = A.parseAuthorityFile(asMangledString).rows.map(A.scheduleRowToClass);
    ok('…and a UTF-16 file uploaded as text through the wizard is repaired rather than parsed as one giant column',
      JSON.stringify(fromMangled) === JSON.stringify(fromUtf8),
      `${fromMangled.length} rows recovered from NUL-interleaved text`);

    // =====================================================================
    section('8. THE CLASSIFICATION SCHEME, AND THE FOUR ENTRIES THAT RESOLVE TO NOTHING');
    // =====================================================================
    const classifications = await count(`SELECT count(*)::int AS n FROM disposal.classification`);
    const resolved = await count(`SELECT count(*)::int AS n FROM disposal.classification WHERE class_id IS NOT NULL`);
    ok('1,472 classification entries ship — the tree an officer actually files into',
      classifications === 1472, `${classifications} entries`);
    ok('…and 1,468 of them resolve to the disposal class that follows from filing there',
      resolved === 1468, `${resolved} resolved`);

    /* THE FOUR ARE REPORTED, NOT HIDDEN. A classification that sentences nothing
     * is a filing place that quietly does nothing, and a council must be shown
     * it rather than left to discover it when a record cannot be sentenced. */
    const unresolved = await all(
      `SELECT cl.number, cl.name, cl.schedule_class_no
         FROM disposal.classification cl WHERE cl.class_id IS NULL ORDER BY cl.number`);
    ok('The four that resolve to nothing are NAMED, not left as a silent NULL',
      unresolved.length === 4 && unresolved.every((u) => u.schedule_class_no === null),
      unresolved.map((u) => `${u.number} “${u.name}”`).join(', '));
    note('All four carry NO retention schedule reference in the published scheme at all — they are scheme roots and headings, not broken links.');
    ok('…and NOT ONE entry names a schedule class that is missing from the register',
      (await count(
        `SELECT count(*)::int AS n FROM disposal.classification
          WHERE schedule_class_no IS NOT NULL AND class_id IS NULL`)) === 0,
      'every published reference resolves — an unresolved one would be a filing place that sentences nothing');

    const sample = await one(
      `SELECT cl.number, cl.name, c.class_no, c.retention_years, c.trigger_code
         FROM disposal.classification cl JOIN disposal.class c ON c.id = cl.class_id
        WHERE cl.number = '450.01.02'`);
    ok('Choosing a filing place really does sentence the record: 450.01.02 → FA450-01.02, 5 years after the Completed Date',
      sample?.class_no === 'FA450-01.02' && Number(sample?.retention_years) === 5 && sample?.trigger_code === 'Completed Date',
      sample ? `${sample.number} “${sample.name}” → ${sample.class_no}, ${sample.retention_years}y ${sample.trigger_code}` : 'NOT FOUND');

    // =====================================================================
    section('9. THE SUPERSEDED LOCAL-GOVERNMENT GENERAL AUTHORITY IS GONE');
    // It shipped as an empty header while FA450 had to be loaded by hand. Now
    // that FA450 ships complete, an empty superseded header is a SECOND answer
    // to "what may this council destroy" and the wrong one. It cannot authorise
    // a destruction, so it does not belong in the register at all.
    // =====================================================================
    ok('No such authority is in the register',
      (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE upper(replace(number,' ','')) = 'GA39'`)) === 0,
      auths.map((a) => a.number).join(', '));
    ok('…and no class, classification or mapping refers to one',
      (await count(`SELECT count(*)::int AS n FROM disposal.class_map WHERE upper(from_authority)='GA39' OR upper(to_authority)='GA39'`)) === 0
      && (await count(`SELECT count(*)::int AS n FROM disposal.class WHERE upper(class_no) LIKE 'GA39%'`)) === 0, '');
    ok('…and nothing was unsentenced to achieve that — the resentencing backlog is empty',
      (await count(`SELECT count(*)::int AS n FROM disposal.resentence_backlog`)) === 0,
      'migration 0221 writes every affected record here BEFORE deleting anything, and refuses to delete if there are any');

    /* AND NOT IN THE SHIPPED SOURCE OR DOCUMENTATION EITHER.
     *
     * Scanned rather than asserted from memory, because a reference left in a
     * comment or a screen is what tells the next person it is still current.
     *
     * THIS SCAN READS RAW SOURCE ON PURPOSE. DO NOT PUT db/stripcomments.js
     * THROUGH IT. Every other source-reading suite in this gate strips comments
     * first, because there a rule met by a sentence describing the rule is a
     * check that has stopped working. Here the comment IS the subject: the claim
     * is that a superseded disposal authority is named NOWHERE a person will
     * read it, and a note saying "GA39 used to cover this" is exactly the thing
     * that keeps a records officer citing a repealed instrument. That is why the
     * `deferred` bucket below exists at all — it counts the references that
     * survive IN COMMENTS in files this package may not edit, and it would count
     * nothing at all if comments were stripped. It also scans .sql and .md,
     * which a JavaScript lexer has no business reading.
     *
     * TWO PLACES ARE EXEMPT, and both for the same reason: they are the only
     * places where naming it is CORRECT.
     *   • db/authorities/ and the generated seed carry FA450's own scope note,
     *     which ends "Supersedes: GA39". That is the legal instrument's own
     *     text, transcribed verbatim, and editing it would be amending an
     *     authority.
     *   • migration 0221 is the migration that REMOVES it. A removal has to name
     *     what it removes.
     */
    const scanRoots = ['apps/api/src', 'apps/web/src', 'db/seed', 'db/migrations'];
    const docs = ['DISPOSAL.md', 'EDRMS.md', 'GO-LIVE.md', 'MIGRATION.md', 'ISO27001.md', 'README.md', 'RUNBOOK.md'];
    /* THE TWO PLACES WHERE NAMING IT IS CORRECT, and nowhere else.
     *   • The staged exports and the generated seed carry FA450's own scope note,
     *     which ends "Supersedes: GA39". Editing that would be amending a legal
     *     instrument, which is the one thing this whole package exists not to do.
     *   • Migration 0221 is the migration that REMOVES it, and a removal has to
     *     name what it removes. */
    const EXEMPT = [/db[\\/]authorities[\\/]/, /0098_disposal_authority_classes\.sql$/,
                    /0221_real_authorities_and_superseded_removal\.sql$/];
    /* AND THE PLACES THIS PACKAGE IS NOT PERMITTED TO EDIT.
     *
     * Every one of these names it in a COMMENT or an explanatory string that
     * describes a permanent-retention basis or a disposal-run exclusion — none
     * of them reads the register or changes what happens to a record. They are
     * listed rather than exempted silently, and the count is asserted, so this
     * shrinks to zero when whoever owns those files rewrites the wording; it
     * cannot quietly grow. */
    const NOT_OURS = [/apps[\\/]api[\\/]src[\\/]disposal[\\/]run[\\/]/,
                      /apps[\\/]api[\\/]src[\\/]jobs[\\/]/,
                      /apps[\\/]api[\\/]src[\\/]privacy[\\/]/,
                      /0215_disposal_authorities\.sql$/];
    const hits = [], deferred = [];
    let scannedFiles = 0;
    const record = (rel, i) => (NOT_OURS.some((rx) => rx.test(rel)) ? deferred : hits).push(`${rel}:${i + 1}`);
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p); continue; }
        if (!/\.(ts|tsx|sql|md|js)$/.test(e.name)) continue;
        if (EXEMPT.some((rx) => rx.test(p))) continue;
        scannedFiles++;
        fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (/GA\s?39\b/.test(line)) record(path.relative(REPO, p), i);
        });
      }
    };
    for (const r of scanRoots) walk(path.join(REPO, r));
    for (const d of docs) { const p = path.join(REPO, d); if (fs.existsSync(p)) {
      scannedFiles++;
      fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => { if (/GA\s?39\b/.test(line)) record(d, i); });
    } }
    /* THE DETAIL LINE USED TO REPORT `scanRoots.length` AND `docs.length`, which
       are the lengths of two arrays written just above — constants, printed
       whether or not a single file was opened. "4 source trees and 7 documents
       scanned" reads like evidence and is not: this assertion is `hits.length === 0`,
       so a walk that read nothing at all produces the same green line and the
       same reassuring number. What is reported now is how many files were
       actually opened, and it is asserted, not merely printed. */
    ok('…and the scan that proves it actually read the source trees and the documents',
      scannedFiles >= 400, `${scannedFiles} file(s) opened`);
    ok('…and it is named nowhere in the disposal module, the screens, the seeds or the documentation',
      hits.length === 0,
      hits.length ? `${hits.length} reference(s) remain: ${hits.slice(0, 12).join(', ')}`
                  : `${scannedFiles} file(s) across ${scanRoots.length} source trees and ${docs.length} documents scanned`);
    ok('…and the references left in files this package may not edit have not grown',
      deferred.length <= 16,
      deferred.length ? `${deferred.length} remaining, all comments: ${deferred.join(', ')}` : 'none');
    if (deferred.length) {
      note('OUTSTANDING: the lines above name it in a comment or an explanatory string. None reads the register or changes what happens to a record,');
      note('but each one tells the next reader it is still current. They live in privacy/, jobs/, disposal/run/ and migration 0215, which this package may not edit.');
    }

    // =====================================================================
    section('10. THE PUBLISHED EXPORT LOADS THROUGH THE ORDINARY LOADER, AND RE-LOADS AS AN UPSERT');
    // The ten ship, but State Archives revise them. A council downloads the new
    // export and uploads it — and if that duplicated every class, a record would
    // be sentenced under whichever copy came back first.
    // =====================================================================
    const gda17File = fs.readFileSync(path.join(AUTH_DIR, 'GDA_17_Schedule.txt')).toString('utf8').replace(/^﻿/, '');
    const before = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    const beforeLegs = await count(`SELECT count(*)::int AS n FROM disposal.class_trigger`);
    const load1 = await runBatch('disposal_authority_schedule', gda17File);
    ok('The published GDA17 export loads through the migration loader, unedited',
      load1.status === 'completed', `${load1.status}${load1.failedToStart ? ' — ' + load1.failedToStart : ''}`);
    const after1 = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    ok('…and it does not add a single class, because those five are already there',
      after1 === before, `${before} → ${after1} classes`);

    const load2 = await runBatch('disposal_authority_schedule', gda17File);
    const after2 = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    const afterLegs = await count(`SELECT count(*)::int AS n FROM disposal.class_trigger`);
    ok('RE-LOADING THE SAME FILE CHANGES NOTHING — it is an upsert, not a pile-up',
      load2.status === 'completed' && after2 === before && afterLegs === beforeLegs,
      `${after2} classes, ${afterLegs} trigger legs — unchanged`);
    const stillThree = await count(
      `SELECT count(*)::int AS n FROM disposal.class_trigger t JOIN disposal.class c ON c.id=t.class_id
        WHERE c.class_no = 'GDA17-01.01.01'`);
    ok('…and the three-legged class still has exactly three legs after two loads',
      stillThree === 3, `${stillThree} leg(s)`);

    /* AND THE CASE THIS LOADER REALLY EXISTS FOR: an authority that is NOT in the
     * register at all. GDA17 is removed outright (nothing is sentenced under it
     * on a fresh install) and reloaded from the published export alone. The
     * authority row, its title, its in-force date and every one of its trigger
     * legs have to come back out of the file — because when State Archives issue
     * a NEW authority, the file is all a council has. */
    await tdb.query(`DELETE FROM disposal.classification WHERE authority_id IN (SELECT id FROM disposal.authority WHERE number='GDA17')`);
    await tdb.query(`DELETE FROM disposal.authority WHERE number = 'GDA17'`);
    ok('An authority can be removed while nothing is sentenced under it',
      (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE number='GDA17'`)) === 0,
      `${await count(`SELECT count(*)::int AS n FROM disposal.class`)} classes remain`);

    const dry = await runBatch('disposal_authority_schedule', gda17File, 'preview');
    ok('A DRY RUN of the export does not create the authority — a preview must not unblock disposal',
      (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE number='GDA17'`)) === 0,
      `preview ${dry.status} — validated the file and wrote nothing`);

    const fresh = await runBatch('disposal_authority_schedule', gda17File);
    const back = await one(
      `SELECT a.number, a.title, a.kind, a.class_load_state, a.active_from, a.source_identifier,
              (SELECT count(*)::int FROM disposal.class c WHERE c.authority_id = a.id) AS classes
         FROM disposal.authority a WHERE a.number = 'GDA17'`);
    ok('THE PUBLISHED EXPORT ALONE REBUILDS THE AUTHORITY — its title, its in-force date and all five classes',
      fresh.status === 'completed' && Number(back?.classes) === 5 && back?.kind === 'general'
      && back?.class_load_state === 'loaded' && !!back?.title && !!back?.active_from,
      back ? `${back.number} “${String(back.title).slice(0, 44)}…”, ${back.classes} classes, in force from ${iso(back.active_from)}`
           : 'THE AUTHORITY DID NOT COME BACK');
    const freshLegs = await all(
      `SELECT t.seq, t.years, t.months, t.trigger_field, t.user_date_name
         FROM disposal.class_trigger t JOIN disposal.class c ON c.id = t.class_id
        WHERE c.class_no = 'GDA17-01.01.01' ORDER BY t.seq`);
    ok('…including all three legs of the three-trigger patient class, with their periods intact',
      freshLegs.length === 3
      && freshLegs.some((t) => t.years === 25 && t.user_date_name === 'Date of Birth')
      && freshLegs.filter((t) => t.years === 15).length === 2,
      freshLegs.map((t) => `${t.years}y ${t.user_date_name || t.trigger_field}`).join(' + ') || 'NONE');
    ok('…and the whole register is back to 1,491 classes',
      (await count(`SELECT count(*)::int AS n FROM disposal.class`)) === EXPECTED_TOTAL,
      `${await count(`SELECT count(*)::int AS n FROM disposal.class`)} classes`);

    const cl = fs.readFileSync(path.join(AUTH_DIR, 'FA_428_Classification.txt')).toString('utf8').replace(/^﻿/, '');
    const clLoad = await runBatch('disposal_authority_classification', cl);
    ok('The published classification export loads through the same seam',
      clLoad.status === 'completed', `${clLoad.status}${clLoad.failedToStart ? ' — ' + clLoad.failedToStart : ''}`);
    ok('…and it reports what is joined and what is not, rather than reporting a total and hiding the rest',
      /joined to the disposal class/i.test(clLoad.summary?.reconciliation?.note || '')
      && /NO schedule reference/i.test(clLoad.summary?.reconciliation?.note || ''),
      (clLoad.summary?.reconciliation?.note || '').slice(0, 130) + '…');
    ok('…and the classification count is unchanged, because those eleven were already there',
      (await count(`SELECT count(*)::int AS n FROM disposal.classification`)) === 1472, '');

    // =====================================================================
    section('11. A FILE THAT IS NOT AN AUTHORITY IS REFUSED, BY NAME');
    // There is no column mapping for a legal instrument. A mapping screen for
    // this file is an invitation to point "Retain Style" at "Retention (years)"
    // and turn "required as State archives" into "destroy after one year".
    // =====================================================================
    const wrongFile = 'Assessment,Owner,Balance\n12345,A Ratepayer,102.50\n';
    const wrong = await runBatch('disposal_authority_schedule', wrongFile);
    const why = wrong.error || wrong.failedToStart || '';
    ok('A file whose columns are not the published ones is REFUSED',
      wrong.status === 'failed' || !!wrong.failedToStart, `${wrong.status || 'refused at upload'}`);
    ok('…and the refusal names the columns it expected and the ones it got',
      /Schedule Number/.test(why) && /Retain Style/.test(why) && /Assessment/.test(why),
      why.slice(0, 140) + '…');
    ok('…and it is not retried, because running the same file again produces the same decision',
      wrong.stage === 'refused' || !!wrong.failedToStart, `stage=${wrong.stage}`);

    // Two authorities pasted into one sheet would mark both fully loaded while
    // each held only part of its class list — which is what unblocks disposal.
    const mixed = [A.SCHEDULE_COLUMNS.join('\t'),
      ['', '20250218|21110110', 'ZZA-01.00', 'One', '', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', '', '900101'].join('\t'),
      ['', '20250218|21110110', 'ZZB-01.00', 'Two', '', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', '', '900102'].join('\t'),
    ].join('\r\n') + '\r\n';
    const mixedLoad = await runBatch('disposal_authority_schedule', mixed);
    ok('A file containing two authorities is refused rather than half-loading each',
      (mixedLoad.status === 'failed' || !!mixedLoad.failedToStart)
      && /different authorities/i.test(mixedLoad.error || mixedLoad.failedToStart || ''),
      (mixedLoad.error || mixedLoad.failedToStart || '').slice(0, 120) + '…');
    ok('…and nothing was written by the attempt',
      (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE number IN ('ZZA','ZZB')`)) === 0,
      'a gate runs before the first row is written, in a dry run and in a commit alike');

    // =====================================================================
    section('12. THE SEED ITSELF STILL MATCHES THE PUBLISHED FILES');
    // The generator is deterministic, so a committed seed that no longer matches
    // db/authorities/ means one of the two was edited by hand — and a legal
    // instrument amended by somebody who did not sign it is the failure this
    // whole arrangement exists to prevent.
    // =====================================================================
    let genOk = true, genMsg = '';
    try { execSync('node gen-authority-seed.js --check', { cwd: __dirname, stdio: 'pipe' }); }
    catch (e) { genOk = false; genMsg = String(e.stdout || e.stderr || e.message).slice(0, 200); }
    ok('db/seed/0098 regenerates byte-for-byte from db/authorities/',
      genOk, genOk ? 'the shipped seed is exactly what the published exports produce' : genMsg);

    ok('…and db/authorities/ ships all eighteen published files, so a council can see what they are replacing',
      fs.readdirSync(AUTH_DIR).filter((f) => f.endsWith('.txt')).length === 18,
      `${fs.readdirSync(AUTH_DIR).filter((f) => f.endsWith('.txt')).length} files`);

    // =====================================================================
    section('13. THE WALKED LOAD — A PREVIEW WRITES NOTHING, AND SAYS WHAT IT WOULD DO');
    // The complaint this package exists to answer was "make it clearer how to
    // load the disposal authorities". The screen now walks a records officer
    // through choosing the published file, seeing what it would do, and only
    // then doing it — and the whole walk is worth nothing if the preview can be
    // wrong or can write. So the preview IS the load, run inside a transaction
    // that is rolled back, and these assertions are about exactly that.
    // =====================================================================
    /** The register's own fingerprint: if any of these three move, something was
     *  written. `max(updated_at)` catches a row rewritten with identical values,
     *  which a count never would — and rewriting 1,491 rows to say the same
     *  thing is precisely what "loading it again changes nothing" must not mean. */
    const registerState = async () => one(
      `SELECT (SELECT count(*)::int FROM disposal.class)                       AS classes,
              (SELECT count(*)::int FROM disposal.class_trigger)               AS legs,
              (SELECT max(updated_at) FROM disposal.class)                     AS touched,
              (SELECT count(*)::int FROM disposal.authority)                   AS authorities`);
    const sameState = (a, b) => a.classes === b.classes && a.legs === b.legs
      && a.authorities === b.authorities && String(a.touched) === String(b.touched);

    const gda8Path = path.join(AUTH_DIR, 'GDA_8_Schedule.txt');
    const gda8 = fs.readFileSync(gda8Path).toString('utf8').replace(/^﻿/, '');
    const previewFile = (name, text) => P('/api/disposal/authority-file/preview', { fileName: name, content: text });
    const loadFile = (name, text) => P('/api/disposal/authority-file/load', { fileName: name, content: text });

    const beforePreview = await registerState();
    const pv = await previewFile('GDA_8_Schedule.txt', gda8);
    const afterPreview = await registerState();
    ok('A preview of the published export reports every class as ALREADY THE SAME',
      pv.status < 300 && pv.body?.classes?.unchanged === 13
      && pv.body?.classes?.new === 0 && pv.body?.classes?.changed === 0,
      pv.body?.classes ? `${pv.body.classes.new} new, ${pv.body.classes.changed} changed, ${pv.body.classes.unchanged} unchanged`
                       : (pv.body?.message || pv.text || '').slice(0, 120));
    ok('…AND IT WROTE NOTHING — not a class, not a trigger leg, not an updated_at',
      sameState(beforePreview, afterPreview),
      `${afterPreview.classes} classes / ${afterPreview.legs} legs, last touched ${afterPreview.touched}`);
    ok('…and it says in the operator\'s own terms that nothing is destroyed by loading an authority',
      /Nothing is destroyed by loading an authority/i.test(pv.body?.summary || ''),
      (pv.body?.summary || '').slice(-120));

    /* THE THREE OUTCOMES ON ONE FILE, AND THE ROW IT COULD NOT READ.
     *
     * A copy of the published GDA8 with three deliberate changes: one class's
     * period moved from 7 years to 9, one class added that is not in the
     * published authority, and one row whose Triggers cell is a shape the
     * format does not have. That is what a council's edited export actually
     * looks like when something has gone wrong with it, and the preview has to
     * name all three. */
    const gda8Lines = gda8.split(/\r?\n/).filter((l) => l.trim() !== '');
    const gda8Head = gda8Lines[0];
    const colIndex = (name) => gda8Head.split('\t').indexOf(name);
    const TRIG = colIndex('Triggers'), NUM = colIndex('Schedule Number');
    const rowWithTrigger = gda8Lines.slice(1).find((l) => l.split('\t')[TRIG].trim() !== '');
    const changedNo = rowWithTrigger.split('\t')[NUM];
    const bumped = rowWithTrigger.split('\t');
    const originalTrigger = bumped[TRIG];
    bumped[TRIG] = originalTrigger.replace(/^(\w+);(\d+);/, (m, a, y) => `${a};${Number(y) + 2};`);
    const addedRow = (() => {
      const r = rowWithTrigger.split('\t');
      r[NUM] = 'GDA08-99.99';
      r[colIndex('Title')] = 'A class this council added to the export';
      r[colIndex('Unique Identifier')] = '990099';
      r[colIndex('Parent Schedule')] = '';
      return r.join('\t');
    })();
    const brokenRow = (() => {
      const r = rowWithTrigger.split('\t');
      r[NUM] = 'GDA08-98.98';
      r[TRIG] = 'Destroyed;7;0;UserDefined;NoRounding;;';   // seven parts, not eight
      r[colIndex('Unique Identifier')] = '980098';
      return r.join('\t');
    })();
    const mutated = [gda8Head, ...gda8Lines.slice(1).map((l) => (l === rowWithTrigger ? bumped.join('\t') : l)),
                     addedRow, brokenRow].join('\r\n') + '\r\n';

    const beforeMutated = await registerState();
    const pv2 = await previewFile('GDA_8_Schedule (edited).txt', mutated);
    const afterMutated = await registerState();
    ok('A preview reports NEW, CHANGED and UNCHANGED separately, so an operator can see which is which',
      pv2.body?.classes?.new === 1 && pv2.body?.classes?.changed === 1 && pv2.body?.classes?.unchanged === 12,
      pv2.body?.classes ? `${pv2.body.classes.new} new, ${pv2.body.classes.changed} changed, ${pv2.body.classes.unchanged} unchanged`
                        : (pv2.body?.refusal || pv2.text || '').slice(0, 140));
    ok('…and names WHAT would change about the changed one, not just that something would',
      (pv2.body?.classes?.changedExamples ?? []).some((c) => c.classNo === changedNo && c.differences.length),
      (pv2.body?.classes?.changedExamples ?? []).map((c) => `${c.classNo}: ${c.differences.join('; ')}`).join(' | ').slice(0, 140));
    ok('…and reports the row it COULD NOT READ with its row number and the reason',
      pv2.body?.rows?.unreadable === 1
      && Number(pv2.body?.unreadable?.[0]?.line) > 1
      && /8 (parts|a State Archives)|parts rather than the 8/i.test(pv2.body?.unreadable?.[0]?.reason || ''),
      pv2.body?.unreadable?.[0]
        ? `row ${pv2.body.unreadable[0].line} (${pv2.body.unreadable[0].reference}): ${String(pv2.body.unreadable[0].reason).slice(0, 90)}…`
        : 'NO UNREADABLE ROW WAS REPORTED');
    ok('…and STILL wrote nothing, even though it found work to do',
      sameState(beforeMutated, afterMutated),
      `${afterMutated.classes} classes, last touched ${afterMutated.touched}`);

    /* ------------------------------------------------------------------
     * A ROW THE **DATABASE** REFUSES, NOT THE PARSER.
     *
     * The row above is unreadable to `authority-file.ts` — it never reaches a
     * statement, so the transaction is untouched and the per-row catch works.
     * The other half of the same promise is the row that PARSES perfectly and
     * the database then refuses: a duplicated Unique Identifier, a class that
     * says destroy and does not say when, a value too long for its column. The
     * loader's own comment says those "count as unreadable for the load state,
     * which is what marks the authority PARTIAL".
     *
     * They did not. In PostgreSQL a statement that raises ABORTS THE
     * TRANSACTION, so the catch caught the first one and then every row after
     * it, `deriveFunctionAndActivity` and `markLoaded` all failed with "current
     * transaction is aborted" — and the load came back as an unhandled 500 and
     * the words "Something went wrong. Please try again." Nothing loaded, no
     * report, and no way for a records officer to learn which line of a State
     * Archives export was the problem. Each row is now written inside its own
     * SAVEPOINT.
     *
     * A file of its own, so the assertions above and the FA450/GDA08 work below
     * are unaffected — and a PREVIEW, so this writes nothing either.
     * ---------------------------------------------------------------- */
    const dbRow = (no, title, uid) => [
      'Archived;0;0;DateInactive;NoRounding;;;', '20250218|21110110', no,
      title, 'notes', 'SRNSW', 'True', '1', '', 'False', 'False', 'False', '', uid,
    ].join('\t');
    // Line 5 repeats line 3's Unique Identifier, which uq_class_source_identifier
    // refuses — AFTER two rows have already been written and BEFORE two more.
    const dbRefused = [A.SCHEDULE_COLUMNS.join('\t'),
      dbRow('ZZDB-00.00', 'The authority root', '910000'),
      dbRow('ZZDB-01.00', 'A good class', '910001'),
      dbRow('ZZDB-02.00', 'Another good class', '910002'),
      dbRow('ZZDB-03.00', 'A class the DATABASE refuses — a repeated Unique Identifier', '910001'),
      dbRow('ZZDB-04.00', 'A good class AFTER the refused one', '910004'),
      dbRow('ZZDB-05.00', 'And another after that', '910005'),
    ].join('\r\n') + '\r\n';

    const beforeDb = await registerState();
    const pv3 = await previewFile('ZZDB_Schedule.txt', dbRefused);
    const afterDb = await registerState();
    ok('A file with a row the DATABASE refuses still produces a report, not a 500',
      pv3.status < 300 && !!pv3.body?.authority && !pv3.body?.refusal,
      `${pv3.status} ${String(pv3.body?.message || pv3.body?.refusal || '').slice(0, 90)}`);
    ok('…naming the refused row by line and by class number, with the database’s own reason',
      pv3.body?.rows?.unreadable === 1
      && pv3.body?.unreadable?.[0]?.reference === 'ZZDB-03.00'
      && /unique|duplicate/i.test(pv3.body?.unreadable?.[0]?.reason || ''),
      pv3.body?.unreadable?.[0]
        ? `row ${pv3.body.unreadable[0].line} (${pv3.body.unreadable[0].reference}): ${String(pv3.body.unreadable[0].reason).slice(0, 70)}…`
        : `${pv3.body?.rows?.unreadable} unreadable`);
    ok('…and THE ROWS AFTER IT ARE STILL LOADED — one bad row does not take the other five with it',
      pv3.body?.classes?.new === 5 && pv3.body?.rows?.written === 5,
      `${pv3.body?.classes?.new} new, ${pv3.body?.rows?.written} written of ${pv3.body?.rows?.total}`);
    ok('…and the authority is left PARTIAL, which blocks disposal under a class list with a hole in it',
      pv3.body?.authority?.loadStateAfter === 'partial' && pv3.body?.authority?.blocksDisposalAfter === true,
      `${pv3.body?.authority?.loadStateAfter} · blocks=${pv3.body?.authority?.blocksDisposalAfter}`);
    ok('…and, being a preview, it wrote nothing at all',
      sameState(beforeDb, afterDb)
      && (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE number='ZZDB'`)) === 0,
      `${afterDb.classes} classes, last touched ${afterDb.touched}`);

    // =====================================================================
    section('14. LOADING THE PUBLISHED EXPORT TWICE CHANGES NOTHING THE SECOND TIME');
    // A council loading a revised FA450 must not end up with two of every class,
    // and must not have 122 rows rewritten to say exactly what they already said
    // — a rewritten row is an audit trail that says an instrument was amended on
    // a day nobody amended it.
    // =====================================================================
    const fa450 = fs.readFileSync(path.join(AUTH_DIR, 'FA450_Schedules.txt')).toString('utf8').replace(/^﻿/, '');
    const beforeFa = await registerState();
    const fa1 = await loadFile('FA450_Schedules.txt', fa450);
    const afterFa1 = await registerState();
    ok('The published FA450 export loads through the screen\'s own door',
      fa1.status < 300 && !fa1.body?.refusal && fa1.body?.committed === true,
      fa1.body?.refusal || `${fa1.body?.classes?.unchanged} of 122 already the same`);
    ok('…and loading it over the identical shipped FA450 changes NOTHING AT ALL',
      fa1.body?.classes?.unchanged === 122 && sameState(beforeFa, afterFa1),
      `${fa1.body?.classes?.unchanged} unchanged, ${fa1.body?.classes?.changed} changed, ${fa1.body?.classes?.new} new`);
    const fa2 = await loadFile('FA450_Schedules.txt', fa450);
    const afterFa2 = await registerState();
    ok('…AND SO DOES LOADING IT A SECOND TIME — an upsert, not a pile-up, and not a rewrite either',
      fa2.body?.classes?.unchanged === 122 && sameState(afterFa1, afterFa2),
      `${afterFa2.classes} classes, ${afterFa2.legs} legs, last touched ${afterFa2.touched}`);

    // =====================================================================
    section('15. A COUNCIL\'S OWN CORRECTION SURVIVES A RE-LOAD; AN UNTOUCHED CLASS IS REPLACED');
    // Migration 0215 asked for this rule and gave `council_edited` to carry it.
    // Nothing read it: the loader replaced every row it was handed, so a records
    // officer's careful correction disappeared the next time State Archives
    // reissued the authority — silently, in the middle of a thousand other rows,
    // with the old period quietly computing due dates again.
    // =====================================================================
    const gda8Id = (await one(`SELECT id FROM disposal.authority WHERE number='GDA08'`)).id;
    /* Read back through the API, so the correction is made the way the screen
     * makes one: the whole class as it stands, with one number changed. Its
     * trigger set comes back with it, and it is sent back intact — a correction
     * that replaced the class's dates with dates of its own would not be a
     * correction of the period, it would be a different class. */
    const gdaClasses = ((await G('/api/disposal/classes?authorityId=' + gda8Id)).body || [])
      .filter((c) => !c.isHeading && (c.triggers ?? []).length === 1);
    const corrected = gdaClasses[0], untouched = gdaClasses[1];

    // The council's correction, through the ordinary editor. LONGER, so it needs
    // no confirmation — see section 17 for the other direction.
    const lengthened = Number(corrected.triggers[0].years) + 5;
    const editRes = await P('/api/disposal/classes', {
      ...corrected, authorityId: gda8Id, retentionYears: undefined,
      triggers: [{ ...corrected.triggers[0], years: lengthened }],
    });
    const signed = await one(
      `SELECT council_edited, edited_by IS NOT NULL AS signed, shipped_snapshot IS NOT NULL AS has_published
         FROM disposal.class WHERE id=$1`, [corrected.id]);
    ok('A council can correct a shipped class, and the override is marked and SIGNED',
      editRes.status < 300 && signed.council_edited && signed.signed && signed.has_published,
      `${corrected.classNo} → ${lengthened} years, ${editRes.body?.message ? 'saved' : (editRes.body?.message || editRes.text || '').slice(0, 90)}`);
    ok('…and what the AUTHORITY said is kept beside it, so the override can be read as one',
      !!(await one(`SELECT shipped_snapshot->>'retentionYears' AS y FROM disposal.class WHERE id=$1`, [corrected.id])).y
      || (await one(`SELECT shipped_snapshot->'triggers' AS t FROM disposal.class WHERE id=$1`, [corrected.id])).t !== null,
      JSON.stringify((await one(`SELECT shipped_snapshot->'triggers' AS t FROM disposal.class WHERE id=$1`, [corrected.id])).t));
    ok('…and the save says what happens next: how many records it affects, and that nothing is destroyed',
      /Nothing is destroyed by this/i.test(editRes.body?.message || '')
      && editRes.body?.affectedRecords !== undefined,
      (editRes.body?.message || '').slice(0, 120));

    // A class NOBODY touched, drifted away from the published authority — which
    // is what a previous load of a superseded export leaves behind.
    const driftedFrom = Number(untouched.triggers[0].years);
    await tdb.query(`UPDATE disposal.class SET retention_years = retention_years + 3 WHERE id = $1`, [untouched.id]);
    await tdb.query(`UPDATE disposal.class_trigger SET years = years + 3 WHERE class_id = $1`, [untouched.id]);

    const reload = await loadFile('GDA_8_Schedule.txt', gda8);
    const afterCorrected = await one(`SELECT retention_years FROM disposal.class WHERE id=$1`, [corrected.id]);
    const afterUntouched = await one(`SELECT retention_years FROM disposal.class WHERE id=$1`, [untouched.id]);
    ok('A RE-LOAD LEAVES THE COUNCIL\'S CORRECTION EXACTLY AS IT IS',
      Number(afterCorrected.retention_years) === lengthened
      && reload.body?.classes?.kept === 1,
      `${corrected.classNo} still ${afterCorrected.retention_years} years; ${reload.body?.classes?.kept} class(es) kept`);
    ok('…and it names it, so an operator knows which of their corrections survived and can check it',
      (reload.body?.classes?.keptExamples ?? []).some((k) => k.classNo === corrected.classNo),
      (reload.body?.classes?.keptExamples ?? []).map((k) => k.classNo).join(', ') || 'NONE NAMED');
    ok('…while the class NOBODY had touched is put back to what the authority says',
      Number(afterUntouched.retention_years) === driftedFrom
      && reload.body?.classes?.changed === 1,
      `${untouched.classNo}: ${driftedFrom} → drifted to ${driftedFrom + 3} → back to ${afterUntouched.retention_years}`);

    // =====================================================================
    section('16. THE MULTI-TRIGGER MODEL, THROUGH THE EDITOR A COUNCIL ACTUALLY USES');
    // Sections 3 and 4 prove the SHIPPED data carries every leg. These prove the
    // EDITOR does — that a records officer adding a second trigger gets the
    // authority's own rule ("whichever is the longer") and not one of its legs.
    // =====================================================================
    const own = await P('/api/disposal/authorities', {
      number: 'ZZOWN', title: 'This council\'s own authority, for the editor tests',
      kind: 'council', status: 'in_force' });
    const OWN = own.body?.id;
    ok('A council can add an authority of its own', own.status < 300 && !!OWN, own.body?.message || '');

    const saveOwn = (dto) => P('/api/disposal/classes', { authorityId: OWN, ...dto });
    const classOf = async (no) => one(
      `SELECT c.id, c.retention_years, c.trigger_code, c.requires_review, c.disposal_action
         FROM disposal.class c WHERE c.authority_id = $1 AND c.class_no = $2`, [OWN, no]);
    const dueOf = async (id, dates) =>
      iso((await one(`SELECT disposal.due_on_multi($1::uuid, $2::date[], false) AS d`, [id, dates])).d);

    await saveOwn({ classNo: 'E.1', description: 'Care records', disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' }] });
    const e1 = await classOf('E.1');
    const oneLegDue = await dueOf(e1.id, ['2015-01-01']);
    ok('A class with ONE trigger falls due on that one date plus its period',
      oneLegDue === '2022-01-01', oneLegDue);

    const second = await saveOwn({ id: e1.id, classNo: 'E.1', description: 'Care records',
      disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' },
                 { years: 25, months: 0, field: 'UserDefined', name: 'Date of Birth' }] });
    const twoLegDue = await dueOf(e1.id, ['2015-01-01', '2000-01-01']);
    ok('ADDING A SECOND TRIGGER MOVES THE DUE DATE TO THE LATER OF THE TWO, not to the new one',
      second.status < 300 && twoLegDue === '2025-01-01',
      `${oneLegDue} → ${twoLegDue} (25 years after a date of birth in 2000 beats 7 after a termination in 2015)`);
    ok('…and adding a leg is a LENGTHENING, so it is applied without anybody being asked',
      second.body?.shortened !== true && second.status < 300,
      `retention change: ${second.body?.retentionChange}`);
    const legs = await all(`SELECT years, user_date_name FROM disposal.class_trigger WHERE class_id=$1 ORDER BY seq`, [e1.id]);
    ok('…and BOTH legs are kept, with their own periods and their own dates',
      legs.length === 2 && legs.some((l) => l.years === 25 && l.user_date_name === 'Date of Birth'),
      legs.map((l) => `${l.years}y ${l.user_date_name}`).join(' + '));

    // A GENUINE ZERO IS AN INSTRUCTION. 289 legs in the published authorities
    // carry one — "destroy at the trigger date itself" — and it must never be
    // confused with "no period recorded", which is not an instruction at all.
    await saveOwn({ classNo: 'E.2', description: 'Destroyed at the disposal date itself',
      disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 0, months: 0, field: 'UserDefined', name: 'Disposal Date' }] });
    const e2 = await classOf('E.2');
    const zeroLeg = await one(`SELECT years, months FROM disposal.class_trigger WHERE class_id=$1`, [e2.id]);
    ok('A ZERO PERIOD IS SAVED AS ZERO — an instruction, not a missing value',
      zeroLeg && zeroLeg.years === 0 && zeroLeg.months === 0 && Number(e2.retention_years) === 0,
      `${zeroLeg?.years}y ${zeroLeg?.months}m, summary ${e2.retention_years}`);
    ok('…and it falls due ON the trigger date, not immediately and not never',
      (await dueOf(e2.id, ['2019-06-30'])) === '2019-06-30', await dueOf(e2.id, ['2019-06-30']));

    // NO PERIOD AT ALL is the other thing entirely: a person decides.
    await saveOwn({ classNo: 'E.3', description: 'Until administrative or reference use ceases',
      disposalAction: 'retain_in_agency', requiresReview: true, triggerCode: 'DateInactive', triggers: [] });
    const e3 = await classOf('E.3');
    const e3Legs = Number((await one(`SELECT disposal.trigger_count($1::uuid) AS n`, [e3.id])).n);
    ok('A class with NO period keeps no trigger at all, and is marked as needing a person',
      e3Legs === 0 && e3.requires_review === true && e3.retention_years === null,
      `${e3Legs} trigger(s), requires_review=${e3.requires_review}, years=${e3.retention_years}`);
    const e3State = await one(
      `SELECT disposal.sentence_state('sentenced', $1::uuid, ARRAY[]::text[], '2000-01-01'::date,
                                      'retain_in_agency', true, 'loaded') AS s`, [e3.id]);
    ok('…AND IT CAN NEVER FALL DUE ON ITS OWN, whatever the calendar says',
      e3State.s !== 'due' && (await dueOf(e3.id, [])) === null,
      `state stays "${e3State.s}", due_on_multi returns ${await dueOf(e3.id, [])}`);
    const e3Phrase = ((await G('/api/disposal/classes?authorityId=' + OWN)).body || []).find((c) => c.classNo === 'E.3');
    const e2Phrase = ((await G('/api/disposal/classes?authorityId=' + OWN)).body || []).find((c) => c.classNo === 'E.2');
    ok('…and the two read as different things on screen, because they ARE different things',
      /no date falls due|kept indefinitely|Review/i.test(e3Phrase?.phrase || '')
      && /immediately/i.test(e2Phrase?.phrase || '')
      && e2Phrase?.phrase !== e3Phrase?.phrase,
      `zero: “${e2Phrase?.phrase}”   |   none: “${e3Phrase?.phrase}”`);

    // =====================================================================
    section('17. AN EDIT THAT SHORTENS A RETENTION IS REFUSED UNTIL SOMEBODY SAYS SO');
    // The same rule the resentencing half enforces, by the same arithmetic:
    // correcting a class from twelve years to seven does to the records under it
    // exactly what resentencing them onto a seven-year class does, and "it was
    // typed into a different screen" is not a difference the records care about.
    // =====================================================================
    const shorten = await saveOwn({ id: e1.id, classNo: 'E.1', description: 'Care records',
      disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' }] });
    ok('Dropping a class from two legs to one is REFUSED — it is a shortening',
      shorten.status >= 400 && /LESS time|shorter/i.test(shorten.body?.message || ''),
      (shorten.body?.message || shorten.text || '').split('\n')[0].slice(0, 120));
    ok('…and the refusal quotes BOTH rules, so what is being accepted is legible',
      /Now:/.test(shorten.body?.message || '') && /Would be:/.test(shorten.body?.message || ''),
      (shorten.body?.message || '').replace(/\n+/g, ' ⏎ ').slice(0, 150));
    const stillTwo = await all(`SELECT years FROM disposal.class_trigger WHERE class_id=$1`, [e1.id]);
    ok('…AND NOTHING WAS WRITTEN: the class still runs from both dates',
      stillTwo.length === 2, `${stillTwo.length} leg(s) still on the class`);

    const confirmed = await saveOwn({ id: e1.id, classNo: 'E.1', description: 'Care records',
      disposalAction: 'destroy', requiresReview: false, confirmShorter: true,
      triggers: [{ years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' }] });
    ok('…and it goes through once the shorter retention is explicitly accepted',
      confirmed.status < 300 && confirmed.body?.shortened === true
      && (await all(`SELECT 1 FROM disposal.class_trigger WHERE class_id=$1`, [e1.id])).length === 1,
      confirmed.body?.message ? String(confirmed.body.message).slice(0, 110) : (confirmed.text || '').slice(0, 110));

    // =====================================================================
    section('18. A HEADING IS STRUCTURE — IT CANNOT BE GIVEN A RULE OR SENTENCED TO');
    // 426 of the 1,491 published entries have children. They are the shape of
    // the authority a records officer navigates, not classes of record, and a
    // retention period on one could never apply to anything.
    // =====================================================================
    const head = await one(
      `SELECT c.id, c.class_no, a.id AS authority_id FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
        WHERE a.number = 'FA450' AND c.is_heading ORDER BY c.class_no LIMIT 1`);
    const headEdit = await P('/api/disposal/classes', {
      id: head.id, authorityId: head.authority_id, classNo: head.class_no,
      disposalAction: 'retain_in_agency', requiresReview: false, retentionYears: 5,
      triggers: [{ years: 5, months: 0, field: 'DateClosed' }] });
    ok('A heading cannot be given a retention period, and the refusal says why in words',
      headEdit.status >= 400 && /heading/i.test(headEdit.body?.message || ''),
      (headEdit.body?.message || headEdit.text || '').slice(0, 130));
    ok('…and it still carries no trigger afterwards',
      Number((await one(`SELECT disposal.trigger_count($1::uuid) AS n`, [head.id])).n) === 0, '');

    let sentenceRefused = null;
    try {
      await tdb.query(
        `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, class_id, state)
         VALUES ('property.attachment', 'content', gen_random_uuid(), $1, 'sentenced')`, [head.id]);
    } catch (e) { sentenceRefused = e.message; }
    ok('…and NOTHING CAN BE SENTENCED TO IT — the register refuses it outright',
      !!sentenceRefused && /heading/i.test(sentenceRefused),
      (sentenceRefused || 'A RECORD WAS SENTENCED TO A HEADING').slice(0, 120));

    /* THE THIRD PLACE A HEADING COULD HAVE BEEN CHOSEN, and the newest one.
     * An OUTCOME RULE (migration 0232) re-sentences a record when its outcome is
     * known, and a council now writes its own. A rule pointed at a heading would
     * be the worst version of this failure rather than the mildest: it would sit
     * on the rules screen with a class beside it looking entirely configured,
     * and sentence nothing — so every application it was written for would be
     * quietly filed by the catch-all instead, with no error anywhere. Refused at
     * the point of writing, in words, rather than left to surface as a database
     * error against the sentence it eventually fails to make. */
    const headRule = await P('/api/disposal/outcome/rules/planning_application/create', {
      label: 'A rule pointed at a heading', factCode: 'determination', operator: 'eq',
      value: 'deferred', action: 'sentence', classId: head.id,
    });
    ok('…and an OUTCOME RULE cannot be pointed at one either — the third place a class is chosen',
      headRule.status >= 400 && /heading/i.test(headRule.body?.message || ''),
      (headRule.body?.message || headRule.text || '').slice(0, 130));
    ok('…and no rule was created by the attempt',
      !((await G('/api/disposal/outcome/rules/planning_application')).body || [])
        .some((r) => r.label === 'A rule pointed at a heading'));

    // =====================================================================
    section('19. PARTLY LOADED BLOCKS DISPOSAL EXACTLY AS NOT LOADED DOES');
    // The state most likely to be missed, because it reads like a caveat on a
    // working authority. It is not one: rows of the class list were REFUSED, so
    // the register holds a legal instrument with holes in it.
    // =====================================================================
    const partial = await loadFile('GDA_8_Schedule (edited).txt', mutated);
    const gda8After = await one(
      `SELECT class_load_state, class_source FROM disposal.authority WHERE number='GDA08'`);
    ok('A file with a row that could not be read leaves the authority PARTLY LOADED',
      partial.status < 300 && gda8After.class_load_state === 'partial'
      && partial.body?.authority?.blocksDisposalAfter === true,
      `${gda8After.class_load_state}, from “${gda8After.class_source}”`);
    ok('…and the load says so in words, rather than reporting a success and a count',
      /PARTIALLY LOADED|partly loaded/i.test(partial.body?.summary || '')
      && /blocked/i.test(partial.body?.summary || ''),
      (partial.body?.summary || '').slice(0, 150));

    /* THE TWO STATES, PUT TO THE ONE FUNCTION THAT DECIDES WHETHER A RECORD IS
     * DUE. Asked of `disposal.sentence_state` directly (migration 0220) because
     * that is where the answer actually comes from — the run screen, the
     * authorities screen and the maintenance tick all read it. */
    const states = await one(
      `SELECT disposal.sentence_state('sentenced', $1::uuid, ARRAY[]::text[], '2000-01-01'::date, 'destroy', false, 'partial')    AS partial,
              disposal.sentence_state('sentenced', $1::uuid, ARRAY[]::text[], '2000-01-01'::date, 'destroy', false, 'not_loaded') AS not_loaded,
              disposal.sentence_state('sentenced', $1::uuid, ARRAY[]::text[], '2000-01-01'::date, 'destroy', false, 'loaded')     AS loaded`,
      [e1.id]);
    ok('A long-overdue record under a PARTIAL authority gets exactly the answer it gets under a NOT LOADED one',
      states.partial === states.not_loaded && states.partial !== 'due',
      `partial → "${states.partial}", not_loaded → "${states.not_loaded}", loaded → "${states.loaded}"`);
    ok('…and only a FULLY loaded authority lets that same record fall due',
      states.loaded === 'due', `loaded → "${states.loaded}"`);

    const position = (await G('/api/disposal/position')).body;
    const gda8Blocker = (position?.blockers ?? []).find((b) => b.authority === 'GDA08');
    ok('…and the screen says which authority is blocking, and why, in a sentence',
      !!gda8Blocker && /PARTIALLY loaded/i.test(gda8Blocker.reason)
      && /disposed of under it|blocked/i.test(gda8Blocker.reason),
      (gda8Blocker?.reason || 'NO BLOCKER WAS REPORTED FOR GDA08').slice(0, 140));
    ok('…and every authority reads at a glance: what it is, whether it is in force, and whether it blocks',
      (position?.authorities ?? []).every((a) => typeof a.stateSentence === 'string' && a.stateSentence.length > 20)
      && /Disposal is BLOCKED/i.test((position.authorities.find((a) => a.number === 'GDA08') || {}).stateSentence || ''),
      (position?.authorities?.find((a) => a.number === 'GDA08') || {}).stateSentence?.slice(0, 150));

    // =====================================================================
    section('20. A ROW THE DATABASE REFUSES THROUGH THE MIGRATION WIZARD IS REPORTED, NOT A 500');
    /* -------------------------------------------------------------------------
     * The screen door (AuthorityFileLoadService) fences every row it writes in
     * its own SAVEPOINT, because in PostgreSQL a statement that raises ABORTS
     * THE WHOLE TRANSACTION and one refused row otherwise takes the whole load
     * with it. The migration wizard is the OTHER door to the same writer and was
     * not fenced.
     *
     * What that produced: the engine applies one CHUNK per transaction and lets
     * a throw out of apply() propagate, so the batch was marked FAILED with the
     * raw PostgreSQL message, the chunk's rows kept the status 'pending' with no
     * verdict on any of them, and the engine retried the same chunk twice more
     * and failed it the same way — with `finalize` never reached, so the
     * authority was not even marked PARTIALLY LOADED, while earlier chunks had
     * already committed. A records officer was left with a red batch quoting a
     * constraint name, no failed-row download, no line number, and an authority
     * in a state nothing on the screen described.
     *
     * The refusal here is made by a CHECK constraint added for this section,
     * because the point is a row the DATABASE will not take for a reason
     * `validate` cannot know about — a duplicate identifier, a value too long for
     * its column, a constraint a council added. Dropped again immediately after.
     * ===================================================================== */
    await tdb.query(
      `ALTER TABLE disposal.class ADD CONSTRAINT zz_refuse_one_row_chk CHECK (class_no <> 'ZZR-01.02')`);
    const trg = 'Destroyed;7;0;UserDefined;NoRounding;;Completed Date;';
    const refusedFile = [A.SCHEDULE_COLUMNS.join('\t'),
      ['', '20250218|21110110', 'ZZR-00.00', 'A test authority', 'Its scope note', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', '', '990100'].join('\t'),
      [trg, '20250218|21110110', 'ZZR-01.01', 'A class that loads', '', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', 'ZZR-00.00', '990101'].join('\t'),
      [trg, '20250218|21110110', 'ZZR-01.02', 'A class the database refuses', '', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', 'ZZR-00.00', '990102'].join('\t'),
      [trg, '20250218|21110110', 'ZZR-01.03', 'A class that loads after it', '', 'SRNSW', 'True', '0', '', 'False', 'False', 'False', 'ZZR-00.00', '990103'].join('\t'),
    ].join('\r\n') + '\r\n';

    const refusedLoad = await runBatch('disposal_authority_schedule', refusedFile);
    ok('THE BATCH FINISHES — one row the database will not take does not abandon the file',
      refusedLoad.status === 'partially_completed',
      `${refusedLoad.status}${refusedLoad.error ? ' — ' + String(refusedLoad.error).slice(0, 90) : ''}`);
    ok('…and it counts exactly ONE failure, not the whole chunk',
      Number(refusedLoad.failed) === 1, `${refusedLoad.failed} failed of ${refusedLoad.rowsSeen} row(s) seen`);

    const refusedRows = (await G(`/api/migration/batches/${refusedLoad.batchId}/rows?status=error`)).body || [];
    ok('…and the operator can download the refused ROW, by line, with the database\'s own reason on it',
      refusedRows.length === 1
      && /ZZR-01\.02/.test(JSON.stringify(refusedRows[0]?.raw ?? refusedRows[0]?.key ?? ''))
      && /zz_refuse_one_row_chk|check constraint/i.test(String(refusedRows[0]?.error || '')),
      refusedRows.length ? `line ${refusedRows[0].row}: ${String(refusedRows[0].error).slice(0, 90)}` : 'NO ROW WAS REPORTED');
    ok('…and no row is left with no verdict at all, which is what a failed chunk used to leave behind',
      (await count(`SELECT count(*)::int AS n FROM imports.import_row WHERE batch_id=$1 AND status='pending'`,
        [refusedLoad.batchId])) === 0);

    const loadedNos = (await all(
      `SELECT c.class_no FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id
        WHERE a.number='ZZR' ORDER BY c.class_no`)).map((r) => r.class_no);
    ok('THE ROWS AFTER THE REFUSED ONE STILL LOAD — the transaction was not poisoned by it',
      loadedNos.includes('ZZR-01.03') && !loadedNos.includes('ZZR-01.02'),
      loadedNos.join(', ') || 'nothing loaded');

    const zzr = await one(`SELECT class_load_state FROM disposal.authority WHERE number='ZZR'`);
    ok('…and the authority is marked PARTIALLY LOADED, so disposal stays blocked under a class list with a hole in it',
      zzr?.class_load_state === 'partial', `class_load_state=${zzr?.class_load_state}`);
    ok('…which is the SAME contract the Disposal Authorities screen gives for the same file',
      /PARTIALLY LOADED/i.test(refusedLoad.summary?.reconciliation?.note || '')
      && /blocked/i.test(refusedLoad.summary?.reconciliation?.note || ''),
      (refusedLoad.summary?.reconciliation?.note || 'NO RECONCILIATION').slice(-160));

    /* AND THE CORRECTION IS RE-RUNNABLE, which is the whole reason a per-row
     * verdict is worth more than a failed batch: the operator fixes the problem
     * and loads the file again rather than starting the authority over. */
    await tdb.query(`ALTER TABLE disposal.class DROP CONSTRAINT zz_refuse_one_row_chk`);
    const retryLoad = await runBatch('disposal_authority_schedule', refusedFile);
    const zzrClasses = await count(
      `SELECT count(*)::int AS n FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id WHERE a.number='ZZR'`);
    ok('With the problem fixed, the same file loads clean and completes the authority',
      retryLoad.status === 'completed' && zzrClasses === 4, `${retryLoad.status} · ${zzrClasses} class(es)`);
    ok('…and the authority is fully loaded once no row is refused',
      (await one(`SELECT class_load_state FROM disposal.authority WHERE number='ZZR'`))?.class_load_state === 'loaded');

    // Leave the register as it was found. Classifications first — they carry the
    // foreign key to the class — then the trigger legs, then the classes.
    await tdb.query(`DELETE FROM disposal.classification WHERE authority_id IN (SELECT id FROM disposal.authority WHERE number='ZZR')`);
    await tdb.query(
      `DELETE FROM disposal.class_trigger t USING disposal.class c, disposal.authority a
        WHERE t.class_id = c.id AND c.authority_id = a.id AND a.number = 'ZZR'`);
    await tdb.query(`DELETE FROM disposal.class WHERE authority_id IN (SELECT id FROM disposal.authority WHERE number='ZZR')`);
    await tdb.query(`DELETE FROM disposal.authority WHERE number='ZZR'`);
    ok('The test authority is removed again, leaving the published ones alone',
      (await count(`SELECT count(*)::int AS n FROM disposal.authority WHERE number='ZZR'`)) === 0
      && (await count(`SELECT count(*)::int AS n FROM disposal.class WHERE class_no LIKE 'ZZR-%'`)) === 0,
      `${await count(`SELECT count(*)::int AS n FROM disposal.class`)} classes remain`);

  } catch (e) {
    fail++; fails.push('suite threw');
    console.error('\nThe suite threw: ' + (e && e.stack ? e.stack : e));
  }

  await cleanup(admin);
  console.log('\n' + '='.repeat(50));
  console.log(`  AUTHORITY LOAD RESULT:  ${pass} passed, ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join(' | '));
  else console.log('  ✅  The ten published authorities are in the register exactly as they were issued.');
  console.log('='.repeat(50) + '\n');
  process.exit(fail ? 1 : 0);
})();
