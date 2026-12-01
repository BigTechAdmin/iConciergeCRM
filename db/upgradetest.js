/* =============================================================================
 * LGERP UPGRADE-PATH self-test — a council upgrades IN PLACE, and this is the
 * only suite that builds the database they actually have.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Every other suite in this repository starts from `run.js migrate && run.js
 * seed` on an empty database. That is a fresh INSTALL, and no council after the
 * first day is running one. Migrations here are forward-only and applied in
 * place, so the state that decides whether an upgrade is safe is:
 *
 *     a database built by an OLDER build, carrying a council's documents,
 *     their descriptions and their disposal sentences, with every migration
 *     since applied on top of it.
 *
 * Nothing could construct that state — `migrate` has always meant "apply all of
 * them" — so the upgrade path was REASONED ABOUT and never RUN. That is exactly
 * how a migration that is correct on an empty database and wrong on a full one
 * reaches a council: an `ALTER TABLE … NOT NULL DEFAULT` that is instant on zero
 * rows and rewrites four hundred thousand; a backfill that assumes a column it
 * has just added is empty; a `CREATE UNIQUE INDEX` that a fresh install cannot
 * violate and a real register can.
 *
 * `run.js --upto NNNN` (added with this suite) is what makes the state
 * buildable, and it is the same command an operator should use to rehearse an
 * upgrade against a restored copy of their live database.
 *
 * ===================== WHAT IS BUILT, AND IN WHICH ORDER =====================
 *
 *   PHASE 1  migrate --upto 0213, seed --upto 0094 — the build BEFORE any of the
 *            records work. A council's documents are inserted here: six of them,
 *            across a register and three sub-objects of a development
 *            application, because those are precisely the rows the file model
 *            later has to find and could most easily lose.
 *
 *   PHASE 2  migrate --upto 0222, seed --upto 0098, then migrate --upto 0225:
 *            the build immediately BEFORE the record-file package. This is where
 *            an older LGERP had already described and sentenced those documents,
 *            so the descriptions and the sentences are written here, in SQL, the
 *            way that build wrote them. Snapshotted.
 *
 *            The seed goes in BETWEEN two migrations on purpose: the ten
 *            authorities shipped under a build whose last migration was 0222,
 *            and 0223 corrects rows that are already there. Seeding after 0225
 *            would put 0223 in front of the classes on the upgrade side too, so
 *            phase 4 would be comparing a fresh install with itself.
 *
 *   PHASE 3  the rest — every migration and seed of the records and disposal
 *            work, applied on top. Then the questions that matter:
 *
 *              • is every document still there, and still DESCRIBED with the
 *                same title, date, register and type it had?
 *              • did any sentence move — a class changed, a due date brought
 *                forward, a record that was not due becoming due? A record
 *                destroyed early is not recoverable, so the assertion is that
 *                NOTHING moved, not that it moved sensibly.
 *              • did `records.file_parent` arrive on an UPGRADE, or only on a
 *                fresh install? (It ships as seed 0105 precisely because it used
 *                to arrive only when the API booted.)
 *              • do the documents on the DA's referral, submission and
 *                inspection now resolve UP to the application — the whole point
 *                of the package — without anything having been re-sentenced?
 *              • did the ten authorities, the outcome rules and the 0236 review
 *                columns land, and did the outcome rules leave every existing
 *                record alone rather than re-sentencing the register on upgrade?
 *
 *   PHASE 4  the upgraded database is compared, row for row on the reference
 *            data, with a FRESH install built from the same repository — because
 *            "the upgrade worked" and "the upgrade lands where an install lands"
 *            are different claims and only the second one is worth anything to a
 *            council that will be supported alongside new installs.
 *
 *   PHASE 5  the CURRENT build is started against the UPGRADED database and
 *            asked for the DA's file. A schema that migrates cleanly and a
 *            product that runs on it are, again, two different claims.
 *
 *            The sign-in here is not a formality. Migration 0250 puts the
 *            published `gloria` / `lgerp` credential behind a forced password
 *            change on every install that already exists, which is a population
 *            only this suite has, so phase 5 does what the upgrading operator
 *            does: signs in, is refused, chooses a new password, and only then
 *            opens the file.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/upgradetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_upgradetest';
const FRESH_DB = 'lgerp_upgradetest_fresh';
const PORT = 4196;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-upgrade-'));
const KEYRING = path.join(SCRATCH, 'keyring.json');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const freshUrl = new URL(src); freshUrl.pathname = '/' + FRESH_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function note(t) { console.log('     · ' + t); }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
/* A pg date is local midnight: read it in local time, as toISOString() moves it a day back east of UTC. */
const ymd = (v) => (v == null ? null : v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v).slice(0, 10));

/** Apply migrations or seeds up to (and including) a numbered file, or all of
 *  them when `upto` is null. Exactly the command an operator would type. */
function applyTo(url, kind, upto) {
  const args = ['run.js', kind, ...(upto ? ['--upto', upto] : [])];
  execSync(`node ${args.join(' ')}`, {
    cwd: __dirname, stdio: 'ignore',
    env: { ...process.env, DATABASE_URL: url },
  });
}

/* This suite drops both of its databases WITH (FORCE) at the end, which
   terminates any backend still attached to them, and a pool that loses an idle
   connection emits 'error' on itself. An 'error' event with no listener is an
   uncaught exception in node, so one slow-closing connection crashed the run
   AFTER every assertion in it had already passed. See db/quietpool.js. */
const pool = (connectionString) => quietPool({ connectionString });

let apiProc = null, tdb = null, fdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(500); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // Nothing in the background may write while the "did the upgrade change
      // anything" assertions are being read. A maintenance tick that recomputed
      // a due date would be this suite testing the tick, not the upgrade.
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
  try { if (fdb) await fdb.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = pool(adminUrl.toString());
  console.log('LGERP upgrade-path self-test — building a database at an OLD migration…');
  try {
    for (const d of [TEST_DB, FRESH_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${d}`);
    }
  } catch (e) { console.error('Could not create the test databases:', e.message); process.exit(2); }

  try {
    // =====================================================================
    section('1. PHASE 1 — a database at migration 0213, before any of the records work');
    // =====================================================================
    applyTo(testUrl.toString(), 'migrate', '0213');
    applyTo(testUrl.toString(), 'seed', '0094');
    tdb = pool(testUrl.toString());
    const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
    const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;
    const count = async (sql, p = []) => Number((await one(sql, p)).n);

    const applied = await count(`SELECT count(*)::int AS n FROM public.schema_migrations WHERE filename LIKE 'migrate:%'`);
    const last = await one(
      `SELECT max(filename) AS f FROM public.schema_migrations WHERE filename LIKE 'migrate:%'`);
    ok('The database stops at 0213 — this is an OLD build, not a fresh install',
      String(last?.f || '').includes('0213_'), `${applied} migration(s), last ${String(last?.f || '').replace('migrate:', '')}`);
    ok('…and the records work is genuinely not there yet',
      !(await one(`SELECT to_regclass('records.file_parent') AS t`))?.t
      && !(await one(`SELECT to_regclass('platform.record_metadata') AS t`))?.t
      && !(await one(`SELECT to_regclass('disposal.class') AS t`))?.t,
      'no records.file_parent, no record_metadata, no disposal.class');

    /* A COUNCIL'S DOCUMENTS, PUT IN BY THE OLD BUILD.
     *
     * Six of them, chosen for what the later work has to find: one on the
     * application row itself, three on the sub-objects the file model was built
     * to stop losing (a referral, a submission, an inspection), one on a
     * property and one on a service request. Written in SQL because there is no
     * API that runs against a 0213 schema — the current build expects 0236 — and
     * that limitation is stated rather than papered over. */
    const da = await one(
      `SELECT a.id, a.application_number AS num FROM property.da_application a
        WHERE EXISTS (SELECT 1 FROM property.da_referral r WHERE r.application_id = a.id)
        ORDER BY a.created_at LIMIT 1`);
    if (!da) { console.error('The 0213 seed has no development application with a referral on it.'); await cleanup(admin); process.exit(2); }
    const referral = await one(`SELECT id FROM property.da_referral WHERE application_id=$1 ORDER BY created_at LIMIT 1`, [da.id]);
    let submission = await one(`SELECT id FROM property.da_submission WHERE application_id=$1 LIMIT 1`, [da.id]);
    if (!submission) {
      submission = await one(
        `INSERT INTO property.da_submission (application_id, submitter_name, kind, received_date, summary)
         VALUES ($1, 'A neighbour', 'objection', '2019-03-03', 'Overshadowing') RETURNING id`, [da.id]);
    }
    let inspection = await one(`SELECT id FROM property.da_inspection WHERE application_id=$1 LIMIT 1`, [da.id]);
    if (!inspection) {
      inspection = await one(
        `INSERT INTO property.da_inspection (application_id, inspection_type, scheduled_date)
         VALUES ($1, 'site', '2019-03-10') RETURNING id`, [da.id]);
    }
    const prop = await one(`SELECT id, property_number FROM property.property ORDER BY property_number LIMIT 1`);
    const sr = await one(`SELECT id FROM property.service_request ORDER BY created_at LIMIT 1`);

    const DOCS = [
      { key: 'PLANS', entity: 'planning_application', record: da.id, name: 'lodged-plans.pdf', type: 'Plans', register: 'planning_application' },
      { key: 'REFERRAL', entity: 'da_referral', record: referral.id, name: 'rfs-referral-response.pdf', type: 'Referral response', register: 'planning_application' },
      { key: 'SUBMISSION', entity: 'da_submission', record: submission.id, name: 'neighbour-submission.pdf', type: 'Submission', register: 'planning_application' },
      { key: 'INSPECTION', entity: 'da_inspection', record: inspection.id, name: 'site-inspection-report.pdf', type: 'Inspection report', register: 'planning_application' },
      { key: 'TITLE', entity: 'property', record: prop.id, name: 'title-search.pdf', type: 'Certificate', register: 'property' },
      { key: 'PHOTO', entity: 'service_request', record: sr.id, name: 'pothole.pdf', type: 'Photograph', register: 'service_request' },
    ];
    for (const d of DOCS) {
      const r = await one(
        `INSERT INTO property.attachment (entity_code, record_id, file_name, mime_type, byte_size,
                                          storage, content, document_date, created_at)
         VALUES ($1, $2::uuid, $3, 'application/pdf', 400, 'database', $4::bytea, $5::date, now() - interval '900 days')
         RETURNING id`,
        [d.entity, d.record, `${d.name}`, Buffer.from(`%PDF-1.4 UPGRADE${RUN}${d.key}`), '2019-06-30']);
      d.id = r.id;
    }
    ok('Six of the council\'s documents are in the old database, including three on parts of a DA',
      DOCS.every((d) => !!d.id), DOCS.map((d) => d.entity).join(', '));

    // =====================================================================
    section('2. PHASE 2 — up to 0225: the build that DESCRIBED and SENTENCED them');
    /* THE CLASSES GO IN AT 0222, NOT AT 0225, BECAUSE THAT IS THE ORDER A REAL
     * COUNCIL RECEIVED THEM IN.
     *
     * The ten authorities shipped as seed 0098 under a build whose last
     * migration was 0222. Migration 0223, which corrects a heading rule ACROSS
     * ROWS THAT ARE ALREADY THERE and does nothing at all against an empty
     * table, arrived afterwards.
     *
     * Running `migrate --upto 0225` first and seeding afterwards, as this phase
     * used to, puts 0223 in FRONT of the classes on both sides of phase 4's
     * comparison. The "upgrade" side then rehearses a fresh install, the two
     * agree because they are the same thing, and a correction that reaches only
     * one of the two paths passes unnoticed, which is exactly what happened to
     * the three "Required as State archives" classes. So the classes land at
     * 0222 and the remaining migrations are applied on top of them, which is
     * what an upgrade IS.
     * ================================================================== */
    applyTo(testUrl.toString(), 'migrate', '0222');
    applyTo(testUrl.toString(), 'seed', '0098');
    applyTo(testUrl.toString(), 'migrate', '0225');
    ok('The database now carries the records and disposal work as it stood before the file model',
      !!(await one(`SELECT to_regclass('platform.record_metadata') AS t`))?.t
      && !!(await one(`SELECT to_regclass('disposal.class') AS t`))?.t
      && !(await one(`SELECT to_regclass('records.file_parent') AS t`))?.t,
      'record_metadata and disposal.class exist; records.file_parent does not');

    const shippedClasses0225 = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    ok('…and the ten published authorities are already loaded, as they were at that build',
      shippedClasses0225 === 1491, `${shippedClasses0225} classes`);

    /* THE DESCRIPTIONS AND THE SENTENCES THE OLD BUILD WROTE.
     *
     * `register_code` is what that build would have derived: it had no file
     * walk, so a document on a referral was described under a register literally
     * called 'da_referral' (see migration 0227's header — this is the very state
     * it was written to end). Reproducing that is the whole point: the upgrade
     * must not lose or silently rewrite it. */
    const oldClass = await one(
      `SELECT c.id, c.class_no FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
         JOIN disposal.class_trigger t ON t.class_id = c.id
        WHERE c.disposal_action = 'destroy' AND c.is_active AND NOT c.is_heading
          AND a.number = 'FA450' AND a.class_load_state = 'loaded'
        GROUP BY c.id, c.class_no HAVING count(*) = 1
        ORDER BY c.class_no LIMIT 1`);
    ok('A shipped destroy class exists to sentence them under', !!oldClass?.id, oldClass?.class_no);

    for (const d of DOCS) {
      await tdb.query(
        `INSERT INTO platform.record_metadata
           (blob_table, blob_column, row_id, title, document_date, register_code, document_type,
            record_class, disposal_class, security_marking, external_container, metadata_source)
         VALUES ('property.attachment', 'content', $1::uuid, $2, '2019-06-30', $3, $4,
                 'An old class', $5, 'council', $6, 'captured')`,
        [d.id, `${d.type} ${RUN} ${d.key}`, d.entity, d.type, oldClass.class_no, `OLD-CONTAINER-${d.key}`]);
    }
    // Two of them sentenced: one whose retention has years to run, one long past.
    // Only two, because the third fact this suite has to be able to assert is
    // that an upgrade does not sentence anything that was NOT sentenced before.
    for (const [key, trigger] of [['PLANS', '2015-06-30'], ['REFERRAL', '2024-06-30']]) {
      const d = DOCS.find((x) => x.key === key);
      await tdb.query(
        `INSERT INTO disposal.record_sentence
           (blob_table, blob_column, row_id, authority_id, class_id, sentenced_at, sentence_source,
            trigger_code, trigger_date, trigger_dates, state)
         SELECT 'property.attachment', 'content', $1::uuid, c.authority_id, c.id, now(), 'mapped',
                c.trigger_code, $2::date, ARRAY[$2::date], 'sentenced'
           FROM disposal.class c WHERE c.id = $3::uuid`,
        [d.id, trigger, oldClass.id]);
    }
    await tdb.query(`SELECT disposal.recompute()`);

    /* ------------------------------------------------------------------
     * AND THE ONE RECORD WHOSE SOURCE HAS SINCE BEEN TAKEN AWAY.
     *
     * "Destroy 7 years after the Completed Date" takes its date off the service
     * request's `finalised_date`, and the old build STORED what it derived. Reopen
     * the request and that date goes back to NULL: the event the retention runs
     * from has not happened, and the record must go back to awaiting its trigger.
     * It did not, because the next recompute read its own stored copy back as
     * though a person had typed it, so the due date outlived the completion that
     * was reversed. That is the defect migration 0253 exists for, and it is the
     * one thing on this database that MUST move when the upgrade is applied.
     *
     * Built here, at the old build, in the state the old build left it in: the
     * date stored, the request reopened, nothing having noticed.
     * ------------------------------------------------------------------ */
    const srClass = await one(
      `SELECT c.id, c.class_no, c.authority_id, c.trigger_code
         FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
         JOIN disposal.class_trigger t ON t.class_id = c.id
        WHERE c.disposal_action = 'destroy' AND c.is_active AND NOT c.is_heading
          AND NOT c.requires_review AND a.class_load_state = 'loaded'
          AND disposal.trigger_auto_source(t.trigger_field, t.user_date_name) = 'service_request.finalised_date'
        GROUP BY c.id, c.class_no, c.authority_id, c.trigger_code HAVING count(*) = 1
        ORDER BY c.class_no LIMIT 1`);
    const reopenedSr = await one(
      `INSERT INTO property.service_request (reference_number, description)
       VALUES ($1, 'Finalised, then reopened (the completion was reversed)') RETURNING id`,
      [`SR-UPG-${RUN}`]);
    const reopenedDoc = await one(
      `INSERT INTO property.sr_attachment (request_id, filename, content_type, byte_size, data, storage)
       VALUES ($1::uuid, 'reopened-evidence.pdf', 'application/pdf', 24, $2::bytea, 'database') RETURNING id`,
      [reopenedSr.id, Buffer.from(`%PDF-1.4 REOPEN${RUN}`)]);
    await tdb.query(
      `INSERT INTO platform.record_metadata
         (blob_table, blob_column, row_id, title, document_date, register_code, document_type,
          security_marking, metadata_source)
       VALUES ('property.sr_attachment', 'data', $1::uuid, $2, '2015-01-02', 'service_request',
               'Photograph', 'council', 'captured')`,
      [reopenedDoc.id, `Reopened evidence ${RUN}`]);
    await tdb.query(
      `INSERT INTO disposal.record_sentence
         (blob_table, blob_column, row_id, authority_id, class_id, sentenced_at, sentence_source,
          trigger_code, state)
       VALUES ('property.sr_attachment', 'data', $1::uuid, $2::uuid, $3::uuid, now(), 'mapped', $4, 'sentenced')`,
      [reopenedDoc.id, srClass.authority_id, srClass.id, srClass.trigger_code]);
    /* `trigger_recorded_seqs` is read through `to_jsonb` because this runs on
       BOTH sides of the upgrade and the column does not exist on the old one.
       Absent reads as null, which is the same thing it means: nothing had
       recorded who put a trigger date there. */
    const reopenedSentence = async (pool = tdb) => {
      const r = (await pool.query(
        `SELECT s.state, s.due_on, s.trigger_dates, s.trigger_date,
                to_jsonb(s) -> 'trigger_recorded_seqs' AS recorded
           FROM disposal.record_sentence s
          WHERE s.blob_table='property.sr_attachment' AND s.row_id=$1::uuid`,
        [reopenedDoc.id])).rows[0] || {};
      return { ...r, due_on: ymd(r.due_on), trigger_date: ymd(r.trigger_date) };
    };
    await tdb.query(`UPDATE property.service_request SET finalised_date='2015-06-30' WHERE id=$1::uuid`, [reopenedSr.id]);
    await tdb.query(`SELECT disposal.recompute()`);
    const finalisedThen = await reopenedSentence();
    await tdb.query(`UPDATE property.service_request SET finalised_date=NULL WHERE id=$1::uuid`, [reopenedSr.id]);
    await tdb.query(`SELECT disposal.recompute()`);
    const reopenedBefore = await reopenedSentence();
    ok('A request FINALISED and then REOPENED still carries the due date on the old build, which is the state 0253 is for',
      finalisedThen.state === 'due' && !!finalisedThen.due_on
      && reopenedBefore.state === 'due' && reopenedBefore.due_on === finalisedThen.due_on,
      `${srClass.class_no}: finalised gives ${finalisedThen.state} due ${finalisedThen.due_on}; `
      + `reopened is still ${reopenedBefore.state} due ${reopenedBefore.due_on}, with finalised_date now NULL`);

    const snapshot = async (pool) => {
      const rows = (await pool.query(
        `SELECT m.row_id, m.title, m.document_date, m.register_code, m.document_type,
                m.record_class, m.disposal_class, m.security_marking, m.external_container,
                m.metadata_source,
                s.class_id, s.due_on, s.state, s.trigger_date, s.sentence_source
           FROM platform.record_metadata m
           LEFT JOIN disposal.record_sentence s
                  ON s.blob_table=m.blob_table AND s.blob_column=m.blob_column AND s.row_id=m.row_id
          WHERE m.row_id = ANY($1::uuid[]) ORDER BY m.row_id`, [DOCS.map((d) => d.id)])).rows;
      return Object.fromEntries(rows.map((r) => [r.row_id, {
        ...r,
        document_date: ymd(r.document_date), due_on: ymd(r.due_on), trigger_date: ymd(r.trigger_date),
      }]));
    };
    const before = await snapshot(tdb);
    ok('Every document is DESCRIBED by the old build', Object.keys(before).length === DOCS.length,
      `${Object.keys(before).length} description(s)`);
    ok('…and two of them are SENTENCED, one with years to run and one long past',
      Object.values(before).filter((r) => r.class_id).length === 2,
      Object.values(before).filter((r) => r.class_id).map((r) => `due ${r.due_on} (${r.state})`).join(' · '));
    for (const [k, v] of Object.entries(before)) {
      const d = DOCS.find((x) => x.id === k);
      note(`BEFORE  ${d.key}: register=${v.register_code} class=${v.class_id ? 'yes' : '—'} due=${v.due_on || '—'} state=${v.state || '—'}`);
    }

    // =====================================================================
    section('3. PHASE 3 — every migration and seed since, applied on top');
    // =====================================================================
    applyTo(testUrl.toString(), 'migrate', null);
    applyTo(testUrl.toString(), 'seed', null);
    /* WHAT THIS ASSERTS, AND WHY IT NO LONGER NAMES A MIGRATION.
     *
     * This used to test `/0236_/` — that the newest applied migration was the
     * newest migration that existed on the day it was written. That is not the
     * property; it is a version number pinned in a string, and it failed the
     * moment 0237 was added, naming the upgrade path as broken when nothing
     * about the upgrade had changed. A test that has to be edited every time
     * the product moves is a test people learn to edit rather than read.
     *
     * The real property is that the upgraded database ends up where the CODE
     * says it should: every migration on disk has been applied, and none is
     * left behind. That is self-updating, and it still fails loudly for the
     * thing this suite exists to catch — a migration that cannot apply to a
     * database with a council's data already in it. */
    const onDisk = fs.readdirSync(path.join(ROOT, 'db', 'migrations'))
      .filter((f) => f.endsWith('.sql')).sort();
    const appliedNames = (await tdb.query(
      `SELECT filename FROM public.schema_migrations WHERE filename LIKE 'migrate:%'`))
      .rows.map((r) => String(r.filename).replace('migrate:', ''));
    const notApplied = onDisk.filter((f) => !appliedNames.includes(f));
    ok('The upgrade applies cleanly to a database that already had a council\'s records in it',
      notApplied.length === 0,
      notApplied.length ? `never applied: ${notApplied.join(', ')}` : `all ${onDisk.length} migrations applied, through ${onDisk[onDisk.length - 1]}`);

    const after = await snapshot(tdb);

    // ---- Nothing became unreachable -----------------------------------
    ok('EVERY DOCUMENT IS STILL THERE — nothing was deleted by the upgrade',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id = ANY($1::uuid[])`,
        [DOCS.map((d) => d.id)])) === DOCS.length);

    // ---- No document lost its description ------------------------------
    const lostFields = [];
    for (const d of DOCS) {
      const b = before[d.id], a = after[d.id];
      if (!a) { lostFields.push(`${d.key}: description gone`); continue; }
      for (const f of ['title', 'document_date', 'register_code', 'document_type',
                       'record_class', 'disposal_class', 'security_marking',
                       'external_container', 'metadata_source']) {
        if (String(b[f]) !== String(a[f])) lostFields.push(`${d.key}.${f}: ${b[f]} → ${a[f]}`);
      }
    }
    ok('NO DOCUMENT LOST ITS DESCRIPTION, and not one field of one was rewritten',
      lostFields.length === 0, lostFields.join(' | ') || `${DOCS.length} descriptions, every field identical`);

    // ---- Nothing is wrongly sentenced ----------------------------------
    const moved = [];
    for (const d of DOCS) {
      const b = before[d.id], a = after[d.id];
      if (String(b.class_id) !== String(a.class_id)) moved.push(`${d.key}: class ${b.class_id} → ${a.class_id}`);
      if (String(b.due_on) !== String(a.due_on)) moved.push(`${d.key}: due ${b.due_on} → ${a.due_on}`);
      if (String(b.state) !== String(a.state)) moved.push(`${d.key}: state ${b.state} → ${a.state}`);
      if (String(b.trigger_date) !== String(a.trigger_date)) moved.push(`${d.key}: runs from ${b.trigger_date} → ${a.trigger_date}`);
    }
    /* THE RECORD THAT HAD TO MOVE, AND WHY THE ASSERTION BELOW CANNOT BE READ
     * WITHOUT IT.
     *
     * "Nothing moved" is the right answer for a sentence whose trigger source
     * still answers, and it is the WRONG answer for one whose source has been
     * taken away. The reopened request built in phase 2 is the second kind: its
     * completion was reversed, so the correct outcome of the upgrade is that its
     * due date moves, to nothing, and the record goes back to awaiting its
     * trigger. Asserting "nothing moved" on its own therefore rewards exactly the
     * defect it looks like it is guarding against, which is how migration 0253
     * shipped a backfill that marked the reopened record as hand dated and made
     * the stale date permanent. So the two are asserted together: the records
     * whose sources still answer are unchanged AND the record whose source was
     * reversed has lost its date. */
    const reopenedAfter = await reopenedSentence();
    const reopenedRepaired = reopenedAfter.state === 'awaiting_trigger'
      && reopenedAfter.due_on === null
      && Array.isArray(reopenedAfter.recorded) && reopenedAfter.recorded.length === 0;
    note(`REOPENED  before: ${reopenedBefore.state} due ${reopenedBefore.due_on}, `
      + `after: ${reopenedAfter.state} due ${reopenedAfter.due_on || 'nothing'} `
      + `recorded ${JSON.stringify(reopenedAfter.recorded)}`);
    ok('NOTHING IS WRONGLY SENTENCED: no class moved, no due date moved, no state moved, '
      + 'on every record whose trigger source still answers',
      moved.length === 0 && reopenedRepaired,
      moved.length ? moved.join(' | ')
        : reopenedRepaired ? 'every sentence identical to the one the old build wrote'
        : 'the reopened record did NOT move, and it had to: see the assertion below');
    /* THE HALF OF THAT WHICH IS NOT "NOTHING HAPPENED". A completion that was
     * reversed may not go on making a record destroyable, and the marker that
     * says "a person put this date here" may not be handed to a date the product
     * derived and then lost its source for (migrations 0253 and 0254). */
    ok('A REOPENED REQUEST LOSES THE DUE DATE ITS REVERSED COMPLETION GAVE IT, and is not recorded as hand dated',
      reopenedRepaired,
      `${reopenedBefore.state} due ${reopenedBefore.due_on} becomes ${reopenedAfter.state} `
      + `due ${reopenedAfter.due_on || 'nothing'}, recorded ${JSON.stringify(reopenedAfter.recorded)}`);
    ok('…and the upgrade SENTENCED NOTHING NEW: a record nobody had sentenced is still unsentenced',
      (await count(`SELECT count(*)::int AS n FROM disposal.record_sentence WHERE row_id = ANY($1::uuid[])`,
        [DOCS.filter((d) => !['PLANS', 'REFERRAL'].includes(d.key)).map((d) => d.id)])) === 0,
      'four described-but-unsentenced documents, still unsentenced');
    /* The register-wide version of the same question, and the one that matters:
     * "due" is what a disposal run proposes for destruction, so a record that
     * was not due before the upgrade and is due after it is a record the upgrade
     * offered up. The set is compared, not the count — one record becoming due
     * while another stopped being due would net to zero. */
    const dueAfter = (await all(`SELECT row_id FROM disposal.record_sentence WHERE state = 'due' ORDER BY row_id`))
      .map((r) => r.row_id);
    const dueBefore = Object.entries(before).filter(([, v]) => v.state === 'due').map(([k]) => k).sort();
    ok('NOTHING BECAME DUE BY BEING UPGRADED — the set of records a disposal run would offer is unchanged',
      JSON.stringify(dueAfter) === JSON.stringify(dueBefore),
      `${dueBefore.length} due before, ${dueAfter.length} after`);

    // ---- records.file_parent arrives on an UPGRADE ---------------------
    const parts = await all(`SELECT child_entity, parent_entity FROM records.file_parent WHERE is_active ORDER BY child_entity`);
    ok('records.file_parent ARRIVED ON THE UPGRADE, with no API having run — it ships as a seed',
      parts.length >= 20 && parts.some((p) => p.child_entity === 'da_referral'),
      `${parts.length} part(s) registered`);

    // ---- The walk, on the upgraded data --------------------------------
    const walk = await all(
      `SELECT a.id, a.entity_code::text AS entity, f.file_entity, f.file_record_id
         FROM property.attachment a
         CROSS JOIN LATERAL records.file_of(a.entity_code::text, a.record_id) f
        WHERE a.id = ANY($1::uuid[])`, [DOCS.map((d) => d.id)]);
    const stranded = walk.filter((w) => {
      const d = DOCS.find((x) => x.id === w.id);
      return w.file_entity !== d.register || (d.register === 'planning_application' && w.file_record_id !== da.id);
    });
    ok('EVERY DOCUMENT NOW RESOLVES TO A FILE, and the three on parts of the DA resolve UP to the application',
      stranded.length === 0,
      stranded.length ? stranded.map((w) => `${w.entity} → ${w.file_entity}`).join(', ')
                      : walk.map((w) => `${w.entity}→${w.file_entity}`).join(' '));

    const members = await all(
      `SELECT member_entity, member_record_id FROM records.file_members('planning_application', $1::uuid)`, [da.id]);
    const onFile = await count(
      `WITH mem AS (SELECT member_entity, member_record_id FROM records.file_members('planning_application', $1::uuid))
       SELECT count(*)::int AS n FROM property.attachment a JOIN mem m
         ON disposal.normalise_register(a.entity_code::text) = m.member_entity AND a.record_id = m.member_record_id
        WHERE a.id = ANY($2::uuid[])`, [da.id, DOCS.map((d) => d.id)]);
    ok('…and the application\'s FILE now holds all four of its documents, where it used to hold one',
      onFile === 4, `${onFile} of 4 on the file, over ${members.length} member(s)`);

    /* And the half of 0227 that is not the screen: a referral response is
     * RESOLVED FOR SENTENCING as part of the development application, rather than
     * through a register literally called 'da_referral' that no mapping screen
     * has ever offered and disposal.class_for_register can never answer. Left
     * alone, every referral response, submission and inspection report on every
     * DA in an upgraded council would come out unsentenced. */
    const refFile = await one(
      `SELECT entity_code, record_id FROM disposal.file_record_of('property.attachment', $1::uuid)`,
      [DOCS.find((d) => d.key === 'REFERRAL').id]);
    ok('…and a referral response now resolves for SENTENCING as the development application, not as "da_referral"',
      refFile?.entity_code === 'planning_application' && refFile?.record_id === da.id,
      `${refFile?.entity_code}`);

    // ---- The outcome rules, and what they did NOT do -------------------
    const rules = await count(`SELECT count(*)::int AS n FROM disposal.outcome_rule WHERE entity_code = 'planning_application'`);
    ok('The outcome rules arrived on the upgrade', rules >= 5, `${rules} rule(s)`);
    ok('…and they re-sentenced NOTHING by arriving — an outcome is applied by a person or a determination, never by a migration',
      (await count(`SELECT count(*)::int AS n FROM disposal.record_outcome`)) === 0
      && (await count(`SELECT count(*)::int AS n FROM disposal.record_sentence WHERE outcome_rule_id IS NOT NULL`)) === 0);

    // ---- 0236 ----------------------------------------------------------
    ok('The outcome-review RELEASE columns (0236) arrived, and no existing sentence claims to have been released',
      (await count(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_schema='disposal' AND table_name='record_sentence'
            AND column_name IN ('outcome_review_released_at','outcome_review_released_by')`)) === 2
      && (await count(`SELECT count(*)::int AS n FROM disposal.record_sentence WHERE outcome_review_released_at IS NOT NULL`)) === 0);
    ok('…and nothing was put into the outcome review queue by the upgrade',
      (await count(`SELECT count(*)::int AS n FROM disposal.record_sentence WHERE awaiting_outcome_review`)) === 0);

    // =====================================================================
    section('4. AN UPGRADED DATABASE AND A FRESH INSTALL AGREE');
    /* "The upgrade worked" and "the upgrade lands where an install lands" are
     * different claims, and only the second is worth anything to a council that
     * will be supported alongside new installs. Everything compared here is
     * REFERENCE data — what LGERP ships — so the two must be identical; the
     * council's own records are, of course, only in one of them. */
    // =====================================================================
    applyTo(freshUrl.toString(), 'migrate', null);
    applyTo(freshUrl.toString(), 'seed', null);
    fdb = pool(freshUrl.toString());

    const bothSay = async (sql, label, params = []) => {
      const a = (await tdb.query(sql, params)).rows;
      const b = (await fdb.query(sql, params)).rows;
      return { same: JSON.stringify(a) === JSON.stringify(b), a, b, label };
    };

    const fp = await bothSay(
      `SELECT child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr, is_active
         FROM records.file_parent ORDER BY child_entity`, 'file_parent');
    ok('The containment registry is IDENTICAL on an upgrade and on a fresh install',
      fp.same, `upgraded ${fp.a.length} row(s), fresh ${fp.b.length}`);

    const auth = await bothSay(
      `SELECT number, status, kind, class_load_state, is_shipped FROM disposal.authority ORDER BY number`, 'authorities');
    ok('…so are the ten shipped authorities, and their load states', auth.same,
      `${auth.a.length} authorities, class_load_state ${[...new Set(auth.a.map((r) => r.class_load_state))].join('/')}`);

    const counts = await bothSay(
      `SELECT (SELECT count(*) FROM disposal.class)               AS classes,
              (SELECT count(*) FROM disposal.class_trigger)       AS legs,
              (SELECT count(*) FROM disposal.classification)      AS classifications,
              (SELECT count(*) FROM disposal.class WHERE is_heading) AS headings`, 'counts');
    ok('…and every count of the published instruments matches, class for class and leg for leg',
      counts.same, JSON.stringify(counts.a[0]));

    /* THE CLASSES A HEADING COUNT IS ONLY A PROXY FOR.
     *
     * GA28-01.00.03, GA28-10.13.01 and GA28-15.14.03 are Required as State
     * archives and carry no trigger. The loader used to read "no trigger" as
     * "heading", and nothing can be sentenced to a heading, so records the
     * authority requires to be kept FOR EVER had nowhere to be sentenced and
     * fell through to whatever default their register carried.
     *
     * Migration 0223 corrected it for an upgrading council and seed 0107 for a
     * fresh install, and the two must land in the same place. "Selectable" is
     * the register's own test: `is_active AND NOT is_heading`. */
    const ARCHIVE_LEAVES = ['GA28-01.00.03', 'GA28-10.13.01', 'GA28-15.14.03'];
    const archives = await bothSay(
      `SELECT class_no, is_heading, disposal_action, requires_review, is_active AND NOT is_heading AS selectable
         FROM disposal.class WHERE class_no = ANY($1::text[]) ORDER BY class_no`, 'state archive leaves', [ARCHIVE_LEAVES]);
    ok('The three "Required as State archives" classes can be sentenced to on BOTH, and read identically',
      archives.same && archives.a.length === 3 && archives.b.length === 3
      && archives.a.every((r) => r.selectable && r.disposal_action === 'required_as_state_archive')
      && archives.b.every((r) => r.selectable && r.disposal_action === 'required_as_state_archive'),
      `upgraded: ${archives.a.map((r) => `${r.class_no} ${r.selectable ? 'selectable' : 'UNREACHABLE'}`).join(', ')} · `
      + `fresh: ${archives.b.map((r) => (r.selectable ? 'selectable' : 'UNREACHABLE')).join(', ')}`);

    const outcome = await bothSay(
      `SELECT entity_code, seq, label, action, fact_code, operator, is_shipped, is_active
         FROM disposal.outcome_rule ORDER BY entity_code, seq`, 'outcome rules');
    ok('…and the outcome rules, in the same order — order is the rule, so this is not cosmetic',
      outcome.same, `${outcome.a.length} rule(s)`);

    const funcs = await bothSay(
      `SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('disposal','records') ORDER BY 1,2,3`, 'functions');
    ok('…and the two databases expose exactly the same disposal and records functions',
      funcs.same, `${funcs.a.length} function(s)`);

    const cols = await bothSay(
      `SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema IN ('disposal','records','platform','property','imports')
        ORDER BY 1,2,3`, 'columns');
    ok('…and the SCHEMAS are identical, column for column, over every schema this package touches',
      cols.same,
      cols.same ? `${cols.a.length} columns compared`
                : `first difference: ${JSON.stringify(cols.a.find((r, i) => JSON.stringify(r) !== JSON.stringify(cols.b[i])))}`);

    const idx = await bothSay(
      `SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes
        WHERE schemaname IN ('disposal','records') ORDER BY 1,2,3`, 'indexes');
    ok('…and so are the indexes, which is where a partial index added on the wrong side would show',
      idx.same, `${idx.a.length} index(es)`);

    const cons = await bothSay(
      `SELECT n.nspname, t.relname, c.conname, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname IN ('disposal','records') ORDER BY 1,2,3`, 'constraints');
    ok('…and the constraints, so a CHECK that only a fresh install got could not hide here',
      cons.same, `${cons.a.length} constraint(s)`);

    // =====================================================================
    section('5. THE CURRENT BUILD RUNS ON THE UPGRADED DATABASE');
    // A schema that migrates cleanly and a product that runs on it are two
    // different claims. This is the second one, asked of the screen the whole
    // records package exists for.
    // =====================================================================
    if (!await startApi({ ...process.env, DATABASE_URL: testUrl.toString() })) {
      ok('The current build starts against the upgraded database', false, 'it did not start');
    } else {
      ok('The current build starts against the upgraded database', true);
      const login = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body;
      tok = login?.token;
      ok('…and a staff session can sign in', !!tok);

      /* THE ONE PLACE AN UPGRADE DELIBERATELY DOES NOT LAND WHERE AN INSTALL
       * LANDS, AND WHY PHASE 4 IS NOT BEING CONTRADICTED.
       *
       * Phase 4 compares REFERENCE data, which is what LGERP ships and must
       * therefore be identical on both sides. A person's password is not
       * reference data, and migration 0250 treats the two populations
       * differently on purpose:
       *
       *   a FRESH demonstration install keeps the published sign-in, because
       *   seed 0082 clears the flag inside a `-- @demo-begin` fence that only a
       *   clean install strips;
       *
       *   an install that ALREADY EXISTS gets the flag set, whatever profile it
       *   was built with, because seeds that have run are never re-run and a
       *   migration is the only thing that can reach it. That is the population
       *   that matters: an evaluation somebody liked and started using for real
       *   is exactly how a live council ends up on a password printed in the
       *   README.
       *
       * So this suite is the ONLY one that sees the flag set, every other suite
       * being a fresh install, and it is the only one that can assert 0250 does
       * what it was written to do. Asserting it here also stops the next person
       * reading a 403 as "the file model broke on upgraded data", which is how
       * this was misread once already.
       *
       * The fresh side is read straight from the database rather than through a
       * second API, because the claim is about the two DATABASES differing, and
       * standing up a second server to learn one boolean would be slower and
       * prove less. */
      const freshFlag = (await fdb.query(
        `SELECT must_change_password AS f FROM platform.app_user WHERE username = 'gloria'`)).rows[0]?.f;
      const refused = await G(`/api/records/file/planning_application/${da.id}`);
      ok('THE PUBLISHED SIGN-IN IS PUT BEHIND A PASSWORD CHANGE BY THE UPGRADE, and a fresh demonstration install keeps it',
        login?.user?.mustChange === true && refused.status === 403 && freshFlag === false,
        `upgraded: mustChange=${login?.user?.mustChange}, the file answers ${refused.status} · fresh: mustChange=${freshFlag}`);

      /* And the way out is the one the message tells the operator to take: the
       * same session, one new password, no re-install and no SQL. Chosen to be
       * something the policy accepts, since `lgerp` itself cannot be re-chosen
       * (five characters against a floor of eight, and an organisation word). */
      const changed = await P('/api/auth/change-password',
        { oldPassword: 'lgerp', newPassword: 'tin-roof-lorikeet-2026' });
      ok('…and choosing a new password is the whole of the way back in, on the session already held',
        changed.status < 300 && changed.body?.ok === true,
        changed.status < 300 ? 'changed' : `HTTP ${changed.status}: ${changed.body?.message || changed.text}`);

      const res = await G(`/api/records/file/planning_application/${da.id}`);
      const file = res.body;
      const names = (file?.documents || []).map((d) => d.fileName);
      /* The status is reported when it is not a 200, because "the file came back
       * empty" is what a refusal used to look like from here, and an assertion
       * that describes a 403 as an empty file sends the reader looking at the
       * file model instead of at the session. */
      ok('…and the development application\'s FILE shows all four of its documents, referral and submission included',
        res.status === 200
        && ['lodged-plans.pdf', 'rfs-referral-response.pdf', 'neighbour-submission.pdf', 'site-inspection-report.pdf']
          .every((n) => names.includes(n)),
        res.status !== 200 ? `HTTP ${res.status}: ${file?.message || res.text}`
                           : names.join(', ') || 'the file came back empty');
      ok('…each labelled with what raised it, on data that predates the file model entirely',
        (file?.documents || []).filter((d) => d.depth === 1).length === 3,
        (file?.documents || []).filter((d) => d.depth === 1).map((d) => d.partLabel).join(' · '));

      const afterBoot = await snapshot(tdb);
      const movedByBoot = DOCS.filter((d) => JSON.stringify(after[d.id]) !== JSON.stringify(afterBoot[d.id]));
      ok('…and opening the file changed no description and no sentence — reading a file is a read',
        movedByBoot.length === 0,
        movedByBoot.map((d) => d.key).join(', ') || 'nothing moved');
    }

  } catch (e) {
    fail++; fails.push('suite threw');
    console.error('\nThe suite threw: ' + (e && e.stack ? e.stack : e));
  }

  await cleanup(admin);
  console.log('\n' + '='.repeat(50));
  console.log(`  UPGRADE PATH RESULT:  ${pass} passed, ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join(' | '));
  else console.log('  ✅  A council upgrading in place lands where a fresh install lands, and loses nothing on the way.');
  console.log('='.repeat(50) + '\n');
  process.exit(fail ? 1 : 0);
})();
