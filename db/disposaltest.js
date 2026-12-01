/* =============================================================================
 * LGERP sentencing-and-disposal self-test — the half that decides WHEN.
 *
 * recordstest proves every stored file is described as a record. This proves the
 * next thing, and the one a council without an EDRMS cannot discharge its
 * obligations under the State Records Act 1998 without: that a described record
 * can be SENTENCED under a real class of a real authority, that the date it
 * falls due is computed in exactly one place and stays true, and that the system
 * refuses — loudly, visibly and by default — to authorise a destruction it
 * cannot justify.
 *
 * ============ THE ASYMMETRY EVERY ASSERTION BELOW IS SHAPED BY ==============
 *
 * Being unable to dispose of a record costs a council storage and an audit
 * finding. Disposing of the WRONG record destroys evidence a court, a coroner,
 * an ombudsman or a resident may need, and no backup brings it back. So this
 * suite spends most of its checks on the refusals, and treats "the council
 * cannot dispose yet" as a pass rather than a defect.
 *
 * What is asserted, and why each one is here:
 *
 *   1.  THE SHIPPED STATE. The ten published NSW State Archives authorities
 *       ship with all 1,491 of their classes, loaded. Nobody typed them: they
 *       are transcribed from the issued exports and checked against them by
 *       db/authorityloadtest.js. A retention period keyed in from memory that
 *       comes out one year short is an unlawful destruction this system would
 *       have assured somebody was fine — which is why the transcription is
 *       mechanical and the counts are asserted rather than trusted.
 *
 *   2.  THE TRIGGER VOCABULARY IS THE AUTHORITIES', NOT OURS, and it reads as a
 *       sentence. "7 years " + the label has to produce "7 years after the
 *       Completed Date", because a records officer checking a class against the
 *       published authority reads the sentence, not five columns — and reads it
 *       in the authority's own words, not in a translation nobody wrote down.
 *       `auto_source` is set ONLY where a trigger date is genuinely wired: an
 *       auto_source naming nothing is worse than an empty column, because people
 *       would believe those dates were arriving.
 *
 *   3.  THE LOADER REFUSES WHAT IT SHOULD, and says which row and why:
 *       a `destroy` class with neither a period nor a review flag; an unknown
 *       trigger code (with the list of known ones); a duplicated class number
 *       (the whole file, once, rather than half a legal instrument).
 *
 *   4.  A FAILED LOAD DOES NOT LEAVE THE AUTHORITY LOOKING LOADED. 'partial' is
 *       not 'loaded', and 'loaded' is what unblocks disposal.
 *
 *   5.  due_on = trigger date + retention, computed in ONE place, and RECOMPUTED
 *       when the trigger date arrives and when the class's retention is
 *       corrected. A stale due_on is how a record becomes destroyable a year
 *       early — silently, with nothing on any screen.
 *
 *   6.  A SENTENCED RECORD WITH NO TRIGGER DATE sits in 'awaiting_trigger' for
 *       as long as it takes and NEVER becomes due. Normal, not an error.
 *
 *   7.  A `requires_review` CLASS NEVER FALLS DUE ON ITS OWN and appears on a
 *       review list instead.
 *
 *   8.  BULK SENTENCING is idempotent and resumable, and never overwrites a
 *       sentence a records officer made by hand.
 *
 *   9.  RESENTENCING OFF A SUPERSEDED AUTHORITY: longer applies silently,
 *       SHORTER IS REFUSED without an explicit confirmation, no successor is
 *       reported and left alone, and the trail (previous_class_id,
 *       resentenced_at) is written.
 *
 *  10.  A DECIDED STATE survives a recompute. A hold is not lifted by a date.
 *
 *  11.  RESIDENT PRIVACY. Nothing here is reachable without a staff permission.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/disposaltest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
/* THE ONE COMMENT STRIPPER, db/stripcomments.js, for every read of a .ts file in
   this suite. The line-preserving variant, because section 17 slices one query
   out of a file at an offset measured on that file and an offset that has moved
   is the wrong slice. See the long note in db/stripcomments.js for what a
   regular expression cannot do here. */
const { codeKeepingLines: stripComments } = require('./stripcomments.js');

const TEST_DB = 'lgerp_disposaltest';
const PORT = 4176;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-disposal-'));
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
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
const b64 = (k) => Buffer.from('FILE:LGERPDISP' + RUN + k + ' '.repeat(200)).toString('base64');

/**
 * A calendar date as YYYY-MM-DD, whichever side it came from.
 *
 * pg hands a DATE column back as a JS Date at LOCAL midnight, so
 * `.toISOString()` on it shifts the day west of Greenwich; an API response hands
 * the same value back as an ISO string, where slicing is exactly right. Getting
 * this wrong makes a due-date assertion fail by one day in one timezone and pass
 * in another, which is the worst kind of test.
 */
const isoDate = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (h, rows) => [h.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

/** The class loader's columns, in the order the shipped template produces them. */
const CLASS_H = ['Authority', 'Class Number', 'Function', 'Activity', 'Description',
                 'Disposal Action', 'Retention (years)', 'Retention Wording', 'Trigger', 'Requires Review'];
const MAP_H = ['Old Authority', 'Old Class Number', 'New Authority', 'New Class Number', 'Note'];

/* ---------------------------------------------------------------------------
 * READING ONE QUERY OUT OF THE SERVICE, SECTION 17.
 *
 * Section 17 asserts something about a single SQL statement inside
 * sentencing.service.ts. It used to find that statement with
 * `/SELECT s\.class_id[\s\S]*?AS class_floor/`, which is not a way of finding a
 * statement at all: the service opens ANOTHER query with those same five
 * characters five hundred lines earlier, so the lazy match ran from line 58 to
 * line 596 and handed back 32,538 characters — seventy per cent of the file. The
 * companion assertion beside it ("the row it reads actually carries the column")
 * was therefore satisfied by any occurrence of that column anywhere in those
 * seventy per cent, and there are eight of them before the floor query even
 * begins. Deleting the column from the floor query left the check green. That is
 * a check that cannot fail for the reason it exists.
 *
 * The three helpers below replace it by SLICING rather than matching: the
 * template literal that contains `AS class_floor` is exactly the one statement,
 * its select list is SELECT to FROM, and a call's arguments end at the bracket
 * that closes it. Nothing here spans a function.
 * ------------------------------------------------------------------------- */

/**
 * SQL comments out of ONE already-isolated query.
 *
 * NOT db/stripcomments.js, and deliberately not: that lexer reads JavaScript, and
 * a SQL comment inside a template literal is literal TEXT to JavaScript, which is
 * exactly why the API's queries keep their explanations (see the note in
 * db/stripcomments.js). They have to keep them. But the assertions in section 17
 * are about what this query SELECTS and what it PASSES, and the paragraph sitting
 * inside this particular query is four hundred characters about the recorded set
 * and the cleared set. A check satisfied by the paragraph explaining the fix is
 * the same defect as a check satisfied by the paragraph explaining the bug.
 *
 * It is a character scan and not a regular expression, for the reason the whole
 * of db/stripcomments.js exists: a regular expression does not know what a string
 * literal is. A single-quoted literal is data (doubled '' escapes a quote inside
 * one); `--` to end of line and a bracketed comment (which nests, in SQL) are not.
 * Dollar-quoted bodies are not handled because a service method does not contain
 * one, and section 17 asserts that rather than assuming it.
 */
function sqlCode(q) {
  let out = '';
  for (let i = 0; i < q.length;) {
    const c = q[i];
    if (c === "'") {
      let j = i + 1;
      while (j < q.length) {
        if (q[j] === "'" && q[j + 1] === "'") { j += 2; continue; }
        if (q[j] === "'") break;
        j++;
      }
      out += q.slice(i, Math.min(j + 1, q.length)); i = j + 1; continue;
    }
    if (c === '-' && q[i + 1] === '-') { while (i < q.length && q[i] !== '\n') i++; out += ' '; continue; }
    if (c === '/' && q[i + 1] === '*') {
      let depth = 1, j = i + 2;
      while (j < q.length && depth > 0) {
        if (q[j] === '/' && q[j + 1] === '*') { depth++; j += 2; continue; }
        if (q[j] === '*' && q[j + 1] === '/') { depth--; j += 2; continue; }
        j++;
      }
      out += ' '; i = j; continue;
    }
    out += c; i++;
  }
  return out;
}

/**
 * The ONE template literal containing `marker`, SQL comments taken out.
 *
 * The bounds are the backticks either side of the marker, so the result is one
 * statement and cannot be most of a file however the service is rearranged
 * around it. Returns '' when the marker is not there, which the caller asserts
 * on rather than reasoning over an empty string.
 */
function queryAround(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return '';
  const open = src.lastIndexOf('`', at);
  const close = src.indexOf('`', at);
  if (open < 0 || close <= open) return '';
  return sqlCode(src.slice(open + 1, close));
}

/** The select list of a single statement: SELECT to its FROM, and no further. */
function selectListOf(q) { return (/^\s*SELECT\b([\s\S]*?)\bFROM\b/.exec(q) || [, ''])[1]; }

/** Where `name(…)` starts and ends, ended by the bracket that closes it, not by a guess. */
function spanOfCall(q, name) {
  const at = q.indexOf(name + '(');
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + name.length; i < q.length; i++) {
    if (q[i] === '(') depth++;
    else if (q[i] === ')') { depth--; if (depth === 0) return { at, open: at + name.length + 1, close: i, end: i + 1 }; }
  }
  return null;
}

/** The argument text of `name(`. */
function callArgsOf(q, name) {
  const s = spanOfCall(q, name);
  return s ? q.slice(s.open, s.close) : '';
}

/**
 * The same text with `name(…)` cut out of it.
 *
 * Needed because a call can sit INSIDE the select list it is being compared
 * against, and then "the select list names the column" is answered by the call's
 * own argument rather than by a column the row carries. That is not hypothetical:
 * it is what the first version of this check did, and deleting
 * `s.trigger_recorded_seqs` from the floor query's columns left it green because
 * `disposal.due_on_multi(…, s.trigger_recorded_seqs, …)` a few lines below is
 * part of the same SELECT … FROM.
 */
function withoutCall(q, name) {
  const s = spanOfCall(q, name);
  return s ? q.slice(0, s.at) + ' ' + q.slice(s.end) : q;
}

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(600); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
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
 * Upload a CSV through the real batch path and wait for it.
 *
 * `partially_completed` is TERMINAL and is a normal outcome here — a class list
 * with one bad row still loads the other 499. The terminal list comes from the
 * server rather than from a copy of it in this file.
 */
async function runBatch(entity, text, mode = 'commit') {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  for (let i = 0, seq = 0; i < text.length; i += 3e6, seq++) {
    const r = await P(`/api/migration/batches/${id}/chunk`, { seq, content: text.slice(i, i + 3e6) });
    if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  }
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 1200; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}
const batchErrors = async (id) => ((await G(`/api/migration/batches/${id}/rows?status=error&limit=50`)).body) || [];

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP sentencing-and-disposal self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  /* THIS SUITE IS ABOUT THE NSW AUTHORITIES, as transcribed: every count below
     is theirs. The WA local government authority ships beside them (seed 0171)
     and is proven in db/wadisposaltest.js, so it is taken out of this throwaway
     database first rather than added into every total here. */
  await tdb.query(`DELETE FROM disposal.authority WHERE jurisdiction <> 'NSW'`);
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;
  const count = async (sql, p = []) => Number((await one(sql, p)).n);
  /** The sentence on one stored file, straight from the table. */
  const sentence = (id) => one(
    `SELECT * FROM disposal.record_sentence WHERE blob_table='property.attachment' AND blob_column='content' AND row_id=$1`, [id]);

  try {
    // =====================================================================
    section('1. WHAT SHIPS — TEN PUBLISHED AUTHORITIES, TRANSCRIBED, NOT TYPED');
    // A disposal authority is a legal instrument. A retention period typed in
    // from memory that comes out one year short is an unlawful destruction the
    // system actively assured somebody was fine, and destroyed is destroyed.
    //
    // So the ten authorities every NSW council runs ship COMPLETE, and what
    // makes that safe is that nobody typed them: they are transcribed from the
    // exports State Archives issue by one parser, and db/authorityloadtest.js
    // checks every class against its source file. This section asserts the
    // shape; that suite asserts the content.
    // =====================================================================
    const EXPECTED = { FA450: 122, GA28: 1016, FA367: 95, GA37: 82, GA40: 72,
                       FA402: 60, FA404: 15, GDA08: 13, FA428: 11, GDA17: 5 };
    const auths = await all(
      `SELECT a.number, a.status, a.class_load_state, a.is_shipped,
              (SELECT count(*)::int FROM disposal.class c WHERE c.authority_id = a.id) AS classes
         FROM disposal.authority a ORDER BY a.number`);
    const byAuth = Object.fromEntries(auths.map((a) => [a.number, a]));
    const wrong = Object.entries(EXPECTED).filter(([n, k]) => Number(byAuth[n]?.classes) !== k);
    ok('All ten published authorities ship, each with exactly its own class count',
      wrong.length === 0,
      wrong.length ? wrong.map(([n, k]) => `${n} ${byAuth[n]?.classes ?? 'missing'}≠${k}`).join(', ')
                   : Object.entries(EXPECTED).map(([n, k]) => `${n} ${k}`).join(', '));
    const shippedClasses = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    ok('…1,491 classes in total, and not one silently dropped', shippedClasses === 1491, `${shippedClasses} classes`);
    ok('…every one of them marked as shipped and fully loaded, which is what lets a record fall due',
      Object.keys(EXPECTED).every((n) => byAuth[n]?.is_shipped && byAuth[n]?.class_load_state === 'loaded'
                                        && byAuth[n]?.status === 'in_force'),
      Object.keys(EXPECTED).filter((n) => byAuth[n]?.class_load_state !== 'loaded').join(', ') || 'all loaded');

    /* THE SUPERSEDED AUTHORITY IS GONE, NOT HIDDEN.
     *
     * It shipped as an empty header while FA450's classes had to be loaded by
     * hand. Now that FA450 ships complete, an empty superseded header is a
     * SECOND answer to "what may this council destroy" and the wrong one, so
     * migration 0221 removes it — and refuses to remove it, loudly, if anything
     * is still sentenced under it. */
    ok('The superseded local-government general authority is no longer in the register at all',
      !auths.some((a) => /^GA\s?39$/i.test(String(a.number).trim())),
      auths.map((a) => a.number).join(', '));
    ok('…and nothing was left needing resentencing by removing it',
      (await count(`SELECT count(*)::int AS n FROM disposal.resentence_backlog`)) === 0,
      'disposal.resentence_backlog is empty on a fresh install, which is the proof that nothing was unsentenced');

    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    const login = await P('/api/auth/login', { username: 'gloria', password: 'lgerp' });
    tok = login.body?.token;
    ok('The API starts and a staff member can sign in', !!tok);

    const pos0 = (await G('/api/disposal/position')).body;
    ok('A shipped authority does NOT block disposal, because its class list really is loaded',
      pos0?.disposalBlocked === false && (pos0.blockers || []).length === 0,
      (pos0?.blockers || []).map((b) => b.authority).join(', ') || 'no blockers');

    // =====================================================================
    section('2. THE TRIGGER VOCABULARY — the AUTHORITIES\' words, read as a sentence');
    // A retention period is almost never "N years after creation". It runs from
    // an event, and the event is what a records officer checks — with the
    // published authority open beside them. So the words on screen have to be
    // the words on their page: 20 user-defined date names and 11 system fields,
    // taken from the ten exports, not twelve plausible ones we invented.
    // =====================================================================
    const triggers = await all(`SELECT code, label, auto_source FROM disposal.trigger_kind ORDER BY code`);
    const have = new Set(triggers.map((t) => t.code));
    const USER_DATES = ['Completed Date', 'Expiry Date', 'Last Reference Date', 'Disposal Date',
      'End of Financial Year', 'Termination Date', 'Date of Birth', 'Incident Date', 'Authorisation Ceases',
      'Donation Date', 'Date of Death', 'End of FBT Year', 'Record Returned', 'Reallocation Date',
      'Audit Completed', 'Assessment Date', 'Transfer of Ownership', 'Commencement Date',
      'Cancellation Date', 'Date Ceased'];
    const SYSTEM_FIELDS = ['DateInactive', 'DateSuperseded', 'DateLastAction', 'DateClosed',
      'ContentDateModified', 'DateCreated', 'DateArchived', 'DateFinalized', 'ContentDateCreated',
      'ContentDateFinalized'];
    ok('All 20 user-defined date names the ten authorities actually use are in the vocabulary',
      USER_DATES.every((c) => have.has(c)), USER_DATES.filter((c) => !have.has(c)).join(', ') || 'all 20 present');
    ok('…and the system fields they run from, in the authority\'s own spelling',
      SYSTEM_FIELDS.every((c) => have.has(c)), SYSTEM_FIELDS.filter((c) => !have.has(c)).join(', ') || 'all present');

    /* THE VOCABULARY IS NOT ALLOWED TO CONTAIN A CODE NO AUTHORITY USES.
     *
     * Seed 0096 used to invent twelve triggers from first principles. Four of
     * them survive and each earns it: three are the register events LGERP can
     * date without asking anybody (they are named literally inside
     * disposal.trigger_auto_source), and 'never'/'multiple' are markers rather
     * than dates. Everything else in the table must be a word out of a published
     * authority, or a records officer cannot check a class by reading it. */
    const KEPT = new Set(['created', 'registered', 'action_completed', 'never', 'multiple']);
    const authorityWords = new Set([...USER_DATES, ...SYSTEM_FIELDS]);
    const invented = triggers.filter((t) => !KEPT.has(t.code) && !authorityWords.has(t.code));
    ok('NO INVENTED TRIGGER SURVIVES — every other code is a word out of a published authority',
      invented.length === 0, invented.map((t) => t.code).join(', ') || 'none');

    const completed = triggers.find((t) => t.code === 'Completed Date');
    ok('"7 years " + the label reads as a sentence a records officer can check',
      !!completed && `7 years ${completed.label}` === '7 years after the Completed Date',
      `7 years ${completed?.label}`);
    // 'never' and 'multiple' are the two that cannot compose after a period —
    // they are not dates — and the phrase builder handles them rather than the
    // wording of the other thirty-three being bent to fit.
    const composes = triggers.filter((t) => !['never', 'multiple'].includes(t.code));
    ok('…and every trigger that IS a date is written to read after a period',
      composes.every((t) => /^after /.test(t.label)),
      composes.filter((t) => !/^after /.test(t.label)).map((t) => t.code).join(', ') || 'all of them');

    // An auto_source that names a source nothing reads is worse than an empty
    // column: a records officer would believe those dates were arriving. The
    // list must agree with disposal.trigger_auto_source(), which is the function
    // that actually supplies them.
    const autos = triggers.filter((t) => t.auto_source);
    const wiredHere = await all(
      `SELECT code, disposal.trigger_auto_source(code, NULL) AS src FROM disposal.trigger_kind`);
    const disagree = wiredHere.filter((r) => (r.src || null) !== (triggers.find((t) => t.code === r.code)?.auto_source || null));
    ok('An automatic trigger source is claimed ONLY where the function actually supplies one',
      autos.length > 0 && disagree.length === 0,
      disagree.length ? disagree.map((d) => d.code).join(', ')
                      : autos.map((t) => `${t.code}=${t.auto_source}`).join(', '));

    // =====================================================================
    section('3. THE LOADER REFUSES WHAT IT SHOULD, AND NAMES THE ROW');
    // A constraint violation out of a 4,000-row CSV says "new row for relation
    // class violates check constraint" and names neither the row nor the
    // problem. An operator cannot act on that.
    //
    // Loaded into a COUNCIL'S OWN authority rather than into FA450. FA450 ships
    // complete and correct, and a test that half-loaded rubbish over the top of
    // a published legal instrument would be testing the loader by damaging the
    // thing the loader exists to protect. A council authority is also the real
    // case for this loader now: the published ones ship, and what a council
    // hand-loads is their own.
    // =====================================================================
    await tdb.query(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, is_shipped)
       VALUES ('TESTAUTH','A council authority of its own','council','in_force','not_loaded',false)`);
    const posOwn = (await G('/api/disposal/position')).body;
    ok('An authority whose classes have NOT been loaded blocks disposal, and is named',
      posOwn?.disposalBlocked === true && (posOwn.blockers || []).some((b) => b.authority === 'TESTAUTH'),
      (posOwn?.blockers || []).map((b) => b.authority).join(', '));
    ok('…in a sentence that says what to do, not just what the column contains',
      /class list has never been loaded/i.test(posOwn?.blockers?.[0]?.reason || '')
      && /published authority/i.test(posOwn?.blockers?.[0]?.reason || ''),
      (posOwn?.blockers?.[0]?.reason || '').slice(0, 90) + '…');

    const badLoad = await runBatch('disposal_classes', csv(CLASS_H, [
      ['TESTAUTH', '1.1.1', 'Governance', 'Council meetings', 'Minutes of council meetings',
       'required_as_state_archive', '', 'Required as State archive', 'DateClosed', ''],
      ['TESTAUTH', '9.9.9', 'Property', 'Leases', 'Lease files',
       'destroy', '', 'Retain minimum of 7 years after the lease expires', 'DateClosed', ''],
    ]));
    const badRows = await batchErrors(badLoad.batchId);
    ok('A DESTROY class with neither a retention period nor a review flag is refused',
      badRows.length === 1 && /9\.9\.9/.test(badRows[0].error || ''), (badRows[0]?.error || '').slice(0, 100) + '…');
    ok('…and the refusal NAMES THE ROW and says what to do about it',
      Number(badRows[0]?.row) === 2 && /whole number of years/i.test(badRows[0]?.error || '')
      && /requiring review/i.test(badRows[0]?.error || ''),
      `row ${badRows[0]?.row}`);
    ok('…and refuses to read the period out of the authority\'s wording, and says why',
      /unlawful destruction/i.test(badRows[0]?.error || ''), '');

    // 'partial', not 'loaded'. This is the safety property: 'loaded' unblocks
    // disposal, so a class list that failed validation must not produce it.
    const afterBad = (await G('/api/disposal/authorities')).body.find((a) => a.number === 'TESTAUTH');
    ok('A class list with a refused row leaves the authority PARTLY loaded, never loaded',
      afterBad?.classLoadState === 'partial' && afterBad.classCount === 1,
      `${afterBad?.classLoadState}, ${afterBad?.classCount} class(es)`);
    ok('…and the operator is TOLD that, rather than being left to notice a column',
      /PARTIALLY LOADED/.test(badLoad.summary?.reconciliation?.note || '')
      && /disposal stays blocked/i.test(badLoad.summary?.reconciliation?.note || ''),
      (badLoad.summary?.reconciliation?.note || '').slice(0, 110) + '…');

    const badTrigger = await runBatch('disposal_classes', csv(CLASS_H, [
      ['TESTAUTH', '8.8.8', '', '', 'X', 'destroy', '7', '', 'when_the_moon_is_full', ''],
    ]));
    const trigErr = (await batchErrors(badTrigger.batchId))[0]?.error || '';
    // The list offered back is the AUTHORITIES' vocabulary, so a records officer
    // reading the refusal sees the words that are on the page in front of them.
    ok('An unknown trigger code is refused, WITH the list of known ones',
      /is not one of ours/.test(trigErr) && /Completed Date/.test(trigErr) && /in total/.test(trigErr),
      trigErr.slice(0, 110) + '…');

    // A published authority does not contain a class twice. A file that does is
    // a bad export, and loading half a legal instrument is worse than loading
    // none of it — which of two retention periods survived would depend on row
    // order.
    const beforeDup = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    const dup = await runBatch('disposal_classes', csv(CLASS_H, [
      ['TESTAUTH', '7.7.7', '', '', 'A', 'destroy', '7', '', 'DateClosed', ''],
      ['TESTAUTH', '7.7.7', '', '', 'B', 'destroy', '9', '', 'DateClosed', ''],
    ]));
    const afterDup = await count(`SELECT count(*)::int AS n FROM disposal.class`);
    ok('A duplicated class number refuses the WHOLE file, once, and writes nothing',
      dup.status === 'failed' && dup.summary?.refused === true && afterDup === beforeDup,
      `${dup.status}, refused=${dup.summary?.refused}, classes ${beforeDup}→${afterDup}`);
    ok('…and the refusal names the duplicated class and its rows',
      /7\.7\.7/.test(dup.error || '') && /rows 1, 2/.test(dup.error || ''), (dup.error || '').slice(0, 90) + '…');
    ok('…and it is NOT retried, because running the same file again produces the same decision',
      dup.stage === 'refused', `stage=${dup.stage}`);

    // =====================================================================
    section('4. A GOOD LOAD, AND WHAT IT UNBLOCKS');
    // =====================================================================
    const good = await runBatch('disposal_classes', csv(CLASS_H, [
      ['TESTAUTH', '1.1.1', 'Governance', 'Council meetings', 'Minutes of council meetings',
       'required_as_state_archive', '', 'Required as State archive', 'DateClosed', ''],
      ['TESTAUTH', '2.2.2', 'Property', 'Property management', 'Property correspondence and certificates',
       'destroy', '7', 'Retain minimum of 7 years after ownership transfers', 'Transfer of Ownership', ''],
      ['TESTAUTH', '3.3.3', 'Customer service', 'Requests', 'Routine service requests',
       'destroy', '3', 'Retain minimum of 3 years after action completed', 'Completed Date', ''],
      ['TESTAUTH', '4.4.4', 'Administration', 'Reference', 'Reference and working copies',
       'destroy', '', 'Until administrative or reference use ceases', 'Last Reference Date', 'Y'],
    ]));
    ok('A clean class list loads and marks the authority LOADED',
      good.status === 'completed' && good.summary?.classLoadState === 'loaded',
      `${good.status} / ${good.summary?.classLoadState}`);
    const classes = (await G('/api/disposal/classes?authorityId=' + afterBad.id)).body;
    const byNo = Object.fromEntries(classes.map((c) => [c.classNo, c]));
    ok('…and the class reads back as a sentence, not as five columns',
      byNo['2.2.2']?.phrase === 'Destroy 7 years after the Transfer of Ownership', byNo['2.2.2']?.phrase);
    ok('…including the ones no arithmetic can decide',
      /^Review after the Last Reference Date/.test(byNo['4.4.4']?.phrase || ''), byNo['4.4.4']?.phrase);
    ok('…and the authority\'s own wording is kept verbatim beside it',
      byNo['2.2.2']?.retentionNote === 'Retain minimum of 7 years after ownership transfers', byNo['2.2.2']?.retentionNote);

    const posLoaded = (await G('/api/disposal/position')).body;
    ok('Loading the classes clears the blocker',
      posLoaded?.disposalBlocked === false, `${(posLoaded?.blockers || []).length} blocker(s)`);

    // =====================================================================
    section('5. NOTHING MAY BE SENTENCED UNDER AN AUTHORITY WHOSE CLASSES WERE NEVER LOADED');
    // A council authority with a class in it but 'not_loaded' cannot arise
    // through the loader (the loader is what flips the state), so it is built
    // here directly — the point is that the refusal is a CONTROL, not a
    // side-effect of there being nothing to choose from.
    // =====================================================================
    const ownAuth = await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state)
       VALUES ('ZZTEST','A council authority nobody has loaded','council','in_force','not_loaded') RETURNING id`);
    const ownClass = await one(
      `INSERT INTO disposal.class (authority_id, class_no, description, retention_years, trigger_code, disposal_action)
       VALUES ($1,'0.0.1','Unchecked',1,'created','destroy') RETURNING id`, [ownAuth.id]);

    // A record to sentence: uploaded through the real service path, so it is
    // described exactly as an officer's upload would be.
    const propId = (await one(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).id;
    const upload = async (name, docType) => (await P('/api/attachments', {
      entityCode: 'property', recordId: propId, fileName: name, contentType: 'text/plain',
      docType, dataBase64: b64(name),
    })).body?.id;
    const docA = await upload('lease.txt', 'Correspondence');
    ok('A document uploads and is described as a record', !!docA);

    const blocked = await P(`/api/disposal/sentence/property.attachment/content/${docA}`, { classId: ownClass.id });
    ok('Sentencing under an authority whose classes were never loaded is REFUSED',
      blocked.status >= 400 && /has not been loaded/i.test(blocked.body?.message || ''),
      (blocked.body?.message || '').slice(0, 90) + '…');

    // And the deeper control: even a sentence written straight into the table
    // with a due date years in the past does not become 'due' under an authority
    // that was never loaded.
    await tdb.query(
      `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, authority_id, class_id,
         sentence_source, trigger_code, trigger_date, due_on, state)
       VALUES ('property.attachment','content',$1,$2,$3,'manual','created',DATE '2001-01-01',DATE '2002-01-01','sentenced')`,
      [docA, ownAuth.id, ownClass.id]);
    await P('/api/disposal/recompute', {});
    const blockedSentence = await sentence(docA);
    ok('…and nothing falls DUE under it either, however old the due date is',
      blockedSentence.state === 'sentenced', `state=${blockedSentence.state}, due ${isoDate(blockedSentence.due_on)}`);
    await tdb.query(`DELETE FROM disposal.record_sentence WHERE row_id=$1`, [docA]);
    await tdb.query(`DELETE FROM disposal.authority WHERE id=$1`, [ownAuth.id]);

    // =====================================================================
    section('6. due_on = TRIGGER DATE + RETENTION, COMPUTED IN ONE PLACE');
    // =====================================================================
    const c222 = byNo['2.2.2'], c333 = byNo['3.3.3'], c444 = byNo['4.4.4'], c111 = byNo['1.1.1'];

    const sentenced = await P(`/api/disposal/sentence/property.attachment/content/${docA}`,
      { classId: c222.id, triggerDate: '2020-01-01' });
    ok('A record can be sentenced by hand, and the due date follows from the class',
      sentenced.status < 300 && isoDate(sentenced.body?.dueOn) === '2027-01-01',
      `due ${isoDate(sentenced.body?.dueOn)} (2020-01-01 + 7 years)`);
    ok('…recorded as a MANUAL sentence with who did it — "the map did it" is not the same evidence',
      sentenced.body?.sentenceSource === 'manual' && !!sentenced.body?.sentencedBy,
      `${sentenced.body?.sentenceSource} by ${sentenced.body?.sentencedBy}`);

    // THE CASE THE WHOLE OF MIGRATION 0216 EXISTS FOR. Correcting a retention
    // period must move every due date already computed from it. A stale due_on
    // is how a record becomes destroyable a year early, with nothing on screen.
    /* The single retention period, sent WITHOUT the class's trigger set.
     *
     * A class read back from the register now carries its triggers, and
     * saveClass writes the SET when one is sent — deliberately, because a form
     * that posted one number over a two-trigger class would take eighteen years
     * off a record about a child. Correcting an ordinary one-trigger class by
     * its period alone is the other supported path, and it is the one under test
     * here, so the stale set is left off rather than echoed back unchanged. */
    /* `confirmShorter`, because seven years down to five IS a shortening, and an
     * edit that shortens a retention is refused until somebody says they accept
     * it — the same rule, by the same arithmetic, that governs moving a corpus
     * onto a replacement authority. The refusal itself is asserted in
     * db/authorityloadtest.js; what is under test here is migration 0216's
     * recompute, so this states the confirmation and gets on with it. */
    const corrected = await P('/api/disposal/classes', { ...c222, triggers: undefined, retentionYears: 5, confirmShorter: true });
    ok('CORRECTING A CLASS\'S RETENTION RECOMPUTES EVERY DUE DATE HANGING OFF IT',
      corrected.status < 300 && Number(corrected.body?.recomputed) >= 1,
      `${corrected.body?.recomputed} sentence(s) recomputed`);
    const after5 = await sentence(docA);
    ok('…so the record now falls due five years after the trigger, not seven',
      isoDate(after5.due_on) === '2025-01-01', isoDate(after5.due_on));
    ok('…and it has become DUE, because the corrected date is already past',
      after5.state === 'due', after5.state);
    await P('/api/disposal/classes', { ...c222, triggers: undefined, retentionYears: 7 });   // put it back

    // =====================================================================
    section('7. NO TRIGGER DATE IS A NORMAL STATE, NOT AN ERROR');
    // A development file sentenced today may not be triggered for a decade. The
    // system has to hold hundreds of thousands of these without pretending they
    // are due and without pretending they are finished.
    // =====================================================================
    const docB = await upload('subdivision.txt', 'Correspondence');
    const awaiting = await P(`/api/disposal/sentence/property.attachment/content/${docB}`, { classId: c222.id });
    ok('A record sentenced with no trigger date sits in AWAITING TRIGGER',
      awaiting.body?.state === 'awaiting_trigger' && awaiting.body?.dueOn === null,
      `state=${awaiting.body?.state}, due=${awaiting.body?.dueOn}`);
    await P('/api/disposal/recompute', {});
    const stillAwaiting = await sentence(docB);
    ok('…and it never becomes due, however many times the register is recomputed',
      stillAwaiting.state === 'awaiting_trigger' && stillAwaiting.due_on === null, stillAwaiting.state);

    // Years later, the property sells.
    const triggered = await P(`/api/disposal/trigger-date/property.attachment/content/${docB}`, { triggerDate: '2010-06-30' });
    ok('THE TRIGGER DATE ARRIVES and the due date exists from that moment',
      isoDate(triggered.body?.dueOn) === '2017-06-30' && triggered.body?.state === 'due',
      `due ${isoDate(triggered.body?.dueOn)}, state ${triggered.body?.state}`);
    const cleared = await P(`/api/disposal/trigger-date/property.attachment/content/${docB}`, { triggerDate: null });
    ok('…and clearing a trigger date entered against the wrong record puts it safely back',
      cleared.body?.state === 'awaiting_trigger' && cleared.body?.dueOn === null, cleared.body?.state);

    /* The once-a-minute maintenance tick uses the NARROW recompute — only the
     * rows the calendar can actually move — because a full scan of every
     * sentence a council holds, joined to three tables, once a minute for ever,
     * is not a background task on a council's single server; it is the load. It
     * still has to produce the same answer as the whole-register pass. */
    await P(`/api/disposal/trigger-date/property.attachment/content/${docB}`, { triggerDate: '2010-06-30' });
    await tdb.query(`UPDATE disposal.record_sentence SET state='sentenced' WHERE row_id=$1`, [docB]);
    const movedByTick = await count(`SELECT disposal.recompute(NULL,NULL,NULL,NULL,true)::int AS n`);
    const ticked = await sentence(docB);
    ok('The once-a-minute tick moves a record to DUE without scanning the whole register',
      movedByTick >= 1 && ticked.state === 'due', `${movedByTick} row(s) moved, state=${ticked.state}`);

    /* WHICH DATES ARRIVE BY THEMSELVES, AND WHICH NEED A PERSON.
     *
     * `disposal.trigger_auto_source` is the ONE list of trigger dates this
     * product can supply without asking anybody (migration 0220), and the
     * records screens now say which side of that line a record is on: "nobody
     * has to type anything, LGERP takes the date off the request the moment it
     * is completed" against "a records officer records this date". Reading
     * those two the same way is how somebody either waits for ever on a date
     * nothing will ever supply, or goes hunting for a field on a record that is
     * already filling itself in.
     *
     * Asserted over the SHIPPED trigger legs rather than over a fixture,
     * because it is the shipped legs the screens are read against. An
     * action-completed date resolves to a service request being finalised; a
     * fact about the world resolves to nothing at all, and most of them are one.
     */
    const autoSplit = await one(
      `SELECT count(*) FILTER (WHERE disposal.trigger_auto_source(t.trigger_field, t.user_date_name) IS NOT NULL)::int AS automatic,
              count(*) FILTER (WHERE disposal.trigger_auto_source(t.trigger_field, t.user_date_name) IS NULL)::int     AS manual,
              count(*) FILTER (WHERE disposal.trigger_auto_source(t.trigger_field, t.user_date_name)
                                     = 'service_request.finalised_date')::int                                          AS completed
         FROM disposal.class_trigger t`);
    ok('A COMPLETED DATE IS WIRED TO A SERVICE REQUEST BEING FINALISED, and it is the common case',
      Number(autoSplit.completed) > 0
      && Number(autoSplit.completed) > Number(autoSplit.automatic) - Number(autoSplit.completed)
      && Number(autoSplit.manual) > Number(autoSplit.automatic),
      `${autoSplit.completed} of ${autoSplit.automatic} automatic legs run from a request being finalised; `
      + `${autoSplit.manual} shipped legs have no automatic source at all and need a person`);
    ok('…and a date the product does not hold has NO automatic source, so no screen may say one is coming',
      Number(autoSplit.manual) > 0
      && (await one(`SELECT disposal.trigger_auto_source('UserDefined', 'Date of Birth') AS a`)).a === null
      && (await one(`SELECT disposal.trigger_auto_source('DateInactive', NULL) AS a`)).a === null
      && (await one(`SELECT disposal.trigger_auto_source('UserDefined', 'Completed Date') AS a`)).a === 'service_request.finalised_date',
      `${autoSplit.manual} shipped legs need a person to record the date`);

    // =====================================================================
    section('8. A REVIEW CLASS NEVER FALLS DUE ON ITS OWN');
    // "Until administrative or reference use ceases" is a decision a person
    // makes, not an arithmetic one. A system that computes a date for it has
    // invented a destruction date for a class whose authority declined to give
    // one — and those records would otherwise never be looked at again.
    // =====================================================================
    const docC = await upload('working-copy.txt', 'Correspondence');
    const reviewed = await P(`/api/disposal/sentence/property.attachment/content/${docC}`,
      { classId: c444.id, triggerDate: '1999-01-01' });
    ok('A record on a review class gets NO due date, even with a trigger date decades old',
      reviewed.body?.dueOn === null && reviewed.body?.state === 'sentenced',
      `due=${reviewed.body?.dueOn}, state=${reviewed.body?.state}`);
    await P('/api/disposal/recompute', {});
    const stillNotDue = await sentence(docC);
    ok('…and a recompute does not invent one', stillNotDue.due_on === null && stillNotDue.state !== 'due', stillNotDue.state);
    const reviewList = (await G('/api/disposal/review')).body;
    ok('…it appears on the REVIEW LIST instead, so it is not simply never looked at again',
      Number(reviewList?.total) >= 1 && (reviewList.rows || []).some((r) => r.rowId === docC),
      `${reviewList?.total} record(s) awaiting a person`);

    // A class that is never destroyed reads as such rather than as never due.
    const docD = await upload('minutes.txt', 'Correspondence');
    const permanent = await P(`/api/disposal/sentence/property.attachment/content/${docD}`,
      { classId: c111.id, triggerDate: '1990-01-01' });
    ok('A record required as a State archive is never given a destruction date',
      permanent.body?.dueOn === null, `state=${permanent.body?.state}`);

    // =====================================================================
    section('9. BULK SENTENCING — IDEMPOTENT, RESUMABLE, AND IT NEVER OVERWRITES A PERSON');
    // The measured queue ceiling is 2.5 jobs/s per instance, so a job per
    // document is wrong: a pass is a BATCH, and it resumes from where the data
    // is rather than from a stored cursor.
    // =====================================================================
    /* THE FIVE DOCUMENTS ARE FILED BEFORE THE MAPPING EXISTS, ON PURPOSE.
     *
     * A document is now sentenced in the same operation that describes it (see
     * RecordMetadataService.captureBatch), so one uploaded after the map names a
     * class arrives already sentenced and never reaches this pass. What the pass
     * is for is the other case — documents filed before the records manager
     * finished the mapping, which is where every council starts — and that is
     * what this section is about, so they go in first.
     *
     * 'Notice' is deliberately a document type the shipped map does not name for
     * the property register, so these fall to the register's FALLBACK mapping —
     * the one given a disposal class below. A typed mapping with no disposal
     * class is left alone rather than being sentenced under the fallback's class,
     * which is the refusal-to-be-helpful documented on SentenceBackfillService. */
    for (const n of ['bulk-1.txt', 'bulk-2.txt', 'bulk-3.txt', 'bulk-4.txt', 'bulk-5.txt']) await upload(n, 'Notice');
    ok('A document filed while its register names no disposal class is NOT sentenced at capture',
      await count(`SELECT count(*)::int AS n FROM disposal.record_sentence s
                     JOIN platform.record_metadata m
                       ON m.blob_table=s.blob_table AND m.blob_column=s.blob_column AND m.row_id=s.row_id
                    WHERE m.document_type='Notice'`) === 0);

    // Point the property register's classification mapping at a real class.
    const map = (await G('/api/records/class-map')).body;
    const propFallback = map.find((m) => m.registerCode === 'property' && m.isFallback);
    const srFallback = map.find((m) => m.registerCode === 'service_request' && m.isFallback);
    await P('/api/records/class-map', { ...propFallback, disposalClassId: c222.id });
    await P('/api/records/class-map', { ...srFallback, disposalClassId: c333.id });
    const remapped = (await G('/api/records/class-map')).body.find((m) => m.id === propFallback.id);
    ok('A classification mapping can point at a real disposal class, keeping the existing screen working',
      remapped?.disposalClassId === c222.id && remapped?.disposalClass === 'TESTAUTH 2.2.2',
      `${remapped?.disposalAuthority} ${remapped?.disposalClassNo} / text "${remapped?.disposalClass}"`);

    const before = await count(`SELECT count(*)::int AS n FROM disposal.record_sentence`);
    const p1 = (await P('/api/disposal/sentence/pass?limit=2', {})).body;
    const p2 = (await P('/api/disposal/sentence/pass?limit=2', {})).body;
    ok('A pass sentences a BATCH and the next one carries on from where the data is',
      p1?.sentenced === 2 && p2?.sentenced === 2, `${p1?.sentenced} then ${p2?.sentenced}`);
    const p3 = (await P('/api/disposal/sentence/pass?limit=500', {})).body;
    const p4 = (await P('/api/disposal/sentence/pass?limit=500', {})).body;
    ok('…and once there is nothing left, running it again changes nothing at all',
      p4?.sentenced === 0, `pass 3 sentenced ${p3?.sentenced}, pass 4 sentenced ${p4?.sentenced}`);
    const total = await count(`SELECT count(*)::int AS n FROM disposal.record_sentence`);
    ok('Every described document that the map can sentence is sentenced',
      total > before && Number((await G('/api/disposal/position')).body?.sentencing?.remaining) === 0,
      `${before} → ${total}`);

    const manualStill = await sentence(docC);
    ok('A sentence a records officer made BY HAND is never overwritten by a pass',
      manualStill.sentence_source === 'manual' && manualStill.class_id === c444.id, manualStill.sentence_source);

    // The one automatic trigger that earns the mechanism: a service request that
    // has been finalised already carries the day the action was completed.
    const srId = (await one(
      `SELECT id FROM property.service_request WHERE finalised_date IS NOT NULL ORDER BY finalised_date LIMIT 1`))?.id;
    if (srId) {
      const srDoc = (await P(`/api/sr/requests/${srId}/attachments`,
        { filename: 'photo.txt', contentType: 'text/plain', dataBase64: b64('SR') })).body?.id;
      await P('/api/disposal/sentence/pass?limit=500', {});
      const srSentence = await one(
        `SELECT s.*, sr.finalised_date FROM disposal.record_sentence s
           JOIN property.sr_attachment a ON a.id = s.row_id
           JOIN property.service_request sr ON sr.id = a.request_id
          WHERE s.blob_table='property.sr_attachment' AND s.row_id=$1`, [srDoc]);
      ok('An "after action completed" trigger date is taken from the service request itself',
        !!srSentence && srSentence.trigger_date
        && isoDate(srSentence.trigger_date) === isoDate(srSentence.finalised_date),
        srSentence ? `trigger ${isoDate(srSentence.trigger_date)} from the request's finalised date` : 'no sentence');

      /* ---- AND THE JOURNEY BACK (migration 0253) -------------------------
       *
       * REPORTED. Reopening a finalised request left its records' due date in
       * place. `disposal.recompute` writes the date it derived back into
       * `trigger_dates`, and on the next pass that column is read as `p_stored`,
       * as a date somebody ENTERED, which outranks the automatic source. So
       * the date outlived its own reason: the completion was reversed and the
       * record went on counting down to a destruction from an event that had
       * been undone. Destroyed is destroyed, and every choice here has to fail
       * toward "not due".
       *
       * The same scar as safety rule 1 in migration 0232 and as
       * `trigger_cleared_seqs` in 0244, and the same shape of fix: the thing a
       * recompute must not undo is recorded where the recompute READS. A leg a
       * person entered is listed in `trigger_recorded_seqs` and stands; every
       * other leg is derived from its register afresh, so it disappears with the
       * event.
       *
       * Driven through the status endpoint rather than by SQL, because the
       * defect is what a council SEES when an officer reopens a request. */
      const dueBefore = srSentence?.due_on;
      const openStatus = await one(
        `SELECT id FROM property.sr_status WHERE COALESCE(is_final,false)=false ORDER BY sort_order LIMIT 1`);
      const reopened = await P(`/api/sr/requests/${srId}/status`,
        { statusId: openStatus.id, comment: 'Reopened: the works were not finished after all.' });
      const afterReopen = await one(
        `SELECT s.*, sr.finalised_date FROM disposal.record_sentence s
           JOIN property.sr_attachment a ON a.id = s.row_id
           JOIN property.service_request sr ON sr.id = a.request_id
          WHERE s.blob_table='property.sr_attachment' AND s.row_id=$1`, [srDoc]);
      ok('Reopening a finalised request takes the completion date off its records',
        reopened.status < 300 && !afterReopen.finalised_date && afterReopen.trigger_date === null
        && !(afterReopen.trigger_dates || []).some((d) => d !== null),
        `status ${reopened.status}, trigger ${isoDate(afterReopen.trigger_date)}, dates ${JSON.stringify(afterReopen.trigger_dates)}`);
      ok('…so the record is not due, and is back to awaiting its trigger',
        afterReopen.due_on === null && afterReopen.state === 'awaiting_trigger',
        `was due ${isoDate(dueBefore)}, now due ${isoDate(afterReopen.due_on)} in state ${afterReopen.state}`);
      const listed = ((await G('/api/disposal/due?limit=500&horizonDays=36500')).body?.items || [])
        .find((i) => i.rowId === srDoc);
      ok('…and the due list says so too, rather than the two halves disagreeing',
        !listed || listed.category === 'awaiting_trigger',
        listed ? `the due list calls it "${listed.category}"` : 'not on the due list at all');

      /* THE HALF THAT MATTERS MORE. A date a records officer typed is their
       * recorded decision, and 0244 exists to protect it. It must survive
       * exactly the journey the derived one does not, so the same record is
       * finalised again, given a hand-entered date through the same endpoint an
       * officer uses, and reopened a second time. */
      const finalStatus = await one(`SELECT id FROM property.sr_status WHERE is_final ORDER BY sort_order LIMIT 1`);
      await P(`/api/sr/requests/${srId}/status`, { statusId: finalStatus.id, comment: 'Works completed.' });
      const typed = await P(
        `/api/disposal/trigger-date/${encodeURIComponent('property.sr_attachment')}/${srSentence.blob_column}/${srDoc}`,
        { triggerDate: '2019-03-04', note: 'Action was actually completed in 2019; the file was closed late.' });
      const entered = await one(
        `SELECT trigger_dates, trigger_recorded_seqs, due_on FROM disposal.record_sentence
          WHERE blob_table='property.sr_attachment' AND row_id=$1`, [srDoc]);
      ok('A records officer can record the completion date by hand, and it is recorded AS by hand',
        typed.status < 300 && isoDate(entered.trigger_dates?.[0]) === '2019-03-04'
        && (entered.trigger_recorded_seqs || []).includes(1),
        `dates ${JSON.stringify(entered.trigger_dates)} entered ${JSON.stringify(entered.trigger_recorded_seqs)}`);
      await P(`/api/sr/requests/${srId}/status`, { statusId: openStatus.id, comment: 'Reopened again.' });
      const afterSecond = await one(
        `SELECT s.*, sr.finalised_date FROM disposal.record_sentence s
           JOIN property.sr_attachment a ON a.id = s.row_id
           JOIN property.service_request sr ON sr.id = a.request_id
          WHERE s.blob_table='property.sr_attachment' AND s.row_id=$1`, [srDoc]);
      ok('…and reopening the request does NOT take a hand-entered date away',
        !afterSecond.finalised_date && isoDate(afterSecond.trigger_dates?.[0]) === '2019-03-04'
        && afterSecond.due_on !== null && isoDate(afterSecond.due_on) === isoDate(entered.due_on),
        `dates ${JSON.stringify(afterSecond.trigger_dates)} due ${isoDate(afterSecond.due_on)}`);
      // …and the way back from that is the one 0244 built: clear it deliberately.
      await P(
        `/api/disposal/trigger-date/${encodeURIComponent('property.sr_attachment')}/${srSentence.blob_column}/${srDoc}`,
        { triggerDate: null, note: 'Recorded against the wrong record.' });
      const afterClear = await one(
        `SELECT due_on, state, trigger_recorded_seqs, trigger_cleared_seqs FROM disposal.record_sentence
          WHERE blob_table='property.sr_attachment' AND row_id=$1`, [srDoc]);
      ok('Clearing a hand-entered date puts the record back to awaiting its trigger and STAYS cleared',
        afterClear.due_on === null && afterClear.state === 'awaiting_trigger'
        && (afterClear.trigger_cleared_seqs || []).includes(1)
        && !(afterClear.trigger_recorded_seqs || []).includes(1),
        `due ${isoDate(afterClear.due_on)} state ${afterClear.state} cleared ${JSON.stringify(afterClear.trigger_cleared_seqs)}`);

      /* ---- THE REPAIR FOR THE DATABASES 0253 ALREADY RAN ON (0254) -------
       *
       * 0253 shipped with a backfill that decided, for the records a council
       * already held, which stored trigger dates a person had put there. It
       * decided by difference:
       *
       *     COALESCE(stored, legacy) IS DISTINCT FROM derived
       *
       * and IS DISTINCT FROM is true against NULL, so on the one population the
       * migration was written for, the reopened request whose source now says
       * nothing at all, the stale date was not freed. It was marked as a records
       * officer's recorded decision, which is the one label a recompute may
       * never overturn, and the record went on counting down to a destruction
       * from a completion that had been reversed.
       *
       * 0253 is corrected in place, which is enough for a council who has not
       * installed it. Migrations are forward-only and tracked by filename, so it
       * is no use at all to one who has, and 0254 is the repair for those:
       * `disposal.repair_derived_recorded_legs` takes the mark off every leg
       * whose automatic source supplies nothing today, and the recompute that
       * follows puts the record back to awaiting its trigger.
       *
       * Both halves are asserted, because a repair that unmarked everything
       * would pass the first one on its own. The damaged rows are written here
       * in SQL: the product can no longer produce them, which is the point of
       * the correction, and this suite still has to prove the repair on them.
       * ------------------------------------------------------------------ */
      const damage = async (rowId, source, updatedAt) => tdb.query(
        `UPDATE disposal.record_sentence
            SET trigger_dates = ARRAY[DATE '2015-06-30'], trigger_date = DATE '2015-06-30',
                trigger_recorded_seqs = ARRAY[1], trigger_cleared_seqs = '{}'::int[],
                due_on = DATE '2022-06-30', state = 'due', sentence_source = $2,
                -- Written LAST and on purpose: 0254 tells a mark the backfill
                -- made from one a person made afterwards by whether the sentence
                -- has been written since 0253 was applied.
                updated_at = $3::timestamptz
          WHERE blob_table='property.sr_attachment' AND row_id=$1`,
        [rowId, source, updatedAt]);
      // The backfill's mark: nothing has touched the sentence since the upgrade.
      await damage(srDoc, 'mapped', new Date(Date.now() - 36e5).toISOString());
      // And an officer's, recorded through the manual path after it. A second
      // document on the same request, so both are on the same silent source.
      const typedDoc = (await P(`/api/sr/requests/${srId}/attachments`,
        { filename: 'officer-dated.txt', contentType: 'text/plain', dataBase64: b64('SR2') })).body?.id;
      await P('/api/disposal/sentence/pass?limit=500', {});
      await damage(typedDoc, 'manual', new Date().toISOString());

      const repaired = Number((await one(`SELECT disposal.repair_derived_recorded_legs() AS n`))?.n);
      await tdb.query(`SELECT disposal.recompute()`);
      const freed = await one(
        `SELECT state, due_on, trigger_dates, trigger_recorded_seqs FROM disposal.record_sentence
          WHERE blob_table='property.sr_attachment' AND row_id=$1`, [srDoc]);
      ok('0254 frees a leg 0253\'s backfill wrongly marked as hand dated, and the record awaits its trigger again',
        repaired >= 1 && freed.state === 'awaiting_trigger' && freed.due_on === null
        && !(freed.trigger_recorded_seqs || []).includes(1),
        `${repaired} sentence(s) repaired; due 2022-06-30 becomes ${isoDate(freed.due_on) || 'nothing'} in state ${freed.state}`);
      const kept = await one(
        `SELECT state, due_on, trigger_dates, trigger_recorded_seqs FROM disposal.record_sentence
          WHERE blob_table='property.sr_attachment' AND row_id=$1`, [typedDoc]);
      ok('…and it does NOT touch a date an officer recorded after the upgrade, which is still their decision',
        !!typedDoc && (kept.trigger_recorded_seqs || []).includes(1)
        && isoDate(kept.trigger_dates?.[0]) === '2015-06-30' && kept.due_on !== null,
        `recorded ${JSON.stringify(kept.trigger_recorded_seqs)} dates ${JSON.stringify(kept.trigger_dates)} due ${isoDate(kept.due_on)}`);
      const again = Number((await one(`SELECT disposal.repair_derived_recorded_legs() AS n`))?.n);
      ok('…and running the repair a second time changes nothing, which is what a migration has to be',
        again === 0, `${again} sentence(s) on the second run`);
    } else {
      note('No finalised service request in the sample data — the automatic trigger source was not exercised.');
    }

    // =====================================================================
    section('10. A DECIDED STATE SURVIVES A RECOMPUTE');
    // A hold beats a due date, always. A GIPA application or an investigation
    // must not be lifted because a date passed, and a record that has been
    // destroyed must not become 'due' again.
    // =====================================================================
    await tdb.query(
      `UPDATE disposal.record_sentence SET state='on_hold', due_on=DATE '2001-01-01', trigger_date=DATE '1994-01-01'
        WHERE row_id=$1`, [docA]);
    await P('/api/disposal/recompute', {});
    const held = await sentence(docA);
    ok('A record on hold stays on hold, whatever the dates say', held.state === 'on_hold', held.state);
    await tdb.query(`UPDATE disposal.record_sentence SET state='sentenced' WHERE row_id=$1`, [docA]);
    await P('/api/disposal/recompute', {});

    // =====================================================================
    section('11. RESENTENCING OFF A SUPERSEDED AUTHORITY');
    // State Archives reissue authorities, and when they do the retention periods
    // change in BOTH directions. Applying the published mapping wholesale is one
    // click that can make four years of a council's records destroyable.
    //
    // The superseded authority here is the council's own, created directly:
    // LGERP no longer ships one, because an empty superseded header is a second
    // answer to "what may this council destroy" and the wrong one. What is being
    // tested is the RULE, which applies to any pair of authorities.
    // =====================================================================
    const oldAuthId = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, superseded_by, is_shipped)
       VALUES ('ZZOLD','A superseded council authority','council','in_force','not_loaded','TESTAUTH',false) RETURNING id`)).id;
    const oldLoad = await runBatch('disposal_classes', csv(CLASS_H, [
      ['ZZOLD', '10.1.1', 'Property', 'Leases', 'Property leases (old)', 'destroy', '9', 'Retain 9 years', 'Transfer of Ownership', ''],
      ['ZZOLD', '10.2.2', 'Customer', 'Requests', 'Service requests (old)', 'destroy', '7', 'Retain 7 years', 'Completed Date', ''],
      ['ZZOLD', '10.3.3', 'Admin', 'Sundry', 'A class the new authority does not carry forward', 'destroy', '5', 'Retain 5 years', 'DateClosed', ''],
      ['ZZOLD', '10.4.4', 'Admin', 'Reference', 'Reference copies (old)', 'destroy', '4', 'Retain 4 years', 'Last Reference Date', ''],
    ]));
    ok('The superseded authority\'s classes load the same way', oldLoad.status === 'completed', oldLoad.status);
    // Marked superseded only AFTER its classes are in: a superseded authority can
    // no longer authorise anything, which includes being loaded into.
    await tdb.query(`UPDATE disposal.authority SET status='superseded' WHERE id=$1`, [oldAuthId]);

    const ga = Object.fromEntries((await G('/api/disposal/classes?authorityId=' + oldAuthId)).body
      .map((c) => [c.classNo, c]));

    // Four records, one on each old class.
    const old1 = await upload('ga-lease.txt', 'Correspondence');      // 9y → FA450 2.2.2 (7y)  SHORTER
    const old2 = await upload('ga-request.txt', 'Correspondence');    // 7y → FA450 1.1.1 (archive) LONGER
    const old3 = await upload('ga-sundry.txt', 'Correspondence');     // no successor
    const old4 = await upload('ga-reference.txt', 'Correspondence');  // 4y → FA450 4.4.4 (review) NOT COMPARABLE
    /* A superseded authority's corpus is by definition HISTORICAL — it was
     * sentenced while that authority was still in force, which is the whole
     * reason it now has to be resentenced. The API refuses to make a NEW sentence
     * under a superseded authority, so the corpus is written the way a real one
     * arrived: as rows that were already there. */
    const ga39Id = oldAuthId;
    for (const [doc, cls] of [[old1, '10.1.1'], [old2, '10.2.2'], [old3, '10.3.3'], [old4, '10.4.4']]) {
      await tdb.query(
        `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, authority_id, class_id,
           sentenced_at, sentence_source, trigger_code, trigger_date, state)
         VALUES ('property.attachment','content',$1,$2,$3, now() - interval '4 years', 'mapped', $4, DATE '2015-01-01', 'sentenced')
         ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
            SET authority_id=EXCLUDED.authority_id, class_id=EXCLUDED.class_id,
                trigger_code=EXCLUDED.trigger_code, trigger_date=EXCLUDED.trigger_date, state='sentenced',
                previous_class_id=NULL, resentenced_at=NULL`,
        [doc, ga39Id, ga[cls].id, ga[cls].triggerCode]);
    }
    await P('/api/disposal/recompute', {});
    ok('A superseded authority can no longer authorise a NEW sentence',
      (await P(`/api/disposal/sentence/property.attachment/content/${old1}`, { classId: ga['10.1.1'].id })).status >= 400,
      'which is why a superseded authority\'s corpus can only be historical');

    const mapLoad = await runBatch('disposal_class_map', csv(MAP_H, [
      ['ZZOLD', '10.1.1', 'TESTAUTH', '2.2.2', 'Period reduced'],
      ['ZZOLD', '10.2.2', 'TESTAUTH', '1.1.1', 'Now required as State archive'],
      ['ZZOLD', '10.3.3', 'TESTAUTH', '', 'No successor class'],
      ['ZZOLD', '10.4.4', 'TESTAUTH', '4.4.4', 'Now decided by review'],
    ]));
    ok('The published mapping tables load through the same CSV loader',
      mapLoad.status === 'completed', `${mapLoad.status}, ${mapLoad.summary?.inserted} mapping(s)`);
    ok('…and loading a mapping changes nothing about any record',
      Number(mapLoad.summary?.comparisons?.shorter) === 1 && Number(mapLoad.summary?.comparisons?.longer) === 1
      && Number(mapLoad.summary?.comparisons?.noSuccessor) === 1 && Number(mapLoad.summary?.comparisons?.notComparable) === 1,
      JSON.stringify(mapLoad.summary?.comparisons));

    const prev = (await G('/api/disposal/resentence/preview?from=ZZOLD')).body;
    const byFrom = Object.fromEntries((prev.groups || []).map((g) => [g.fromClassNo, g]));
    ok('The preview reports how many records move, and in which direction, before anything is written',
      prev.totals.records === 4 && prev.totals.longer === 1 && prev.totals.shorter === 1
      && prev.totals.noSuccessor === 1 && prev.totals.notComparable === 1,
      JSON.stringify(prev.totals));
    ok('…and it computes retention_change HONESTLY, including not_comparable',
      byFrom['10.1.1']?.retentionChange === 'shorter'
      && byFrom['10.2.2']?.retentionChange === 'longer'
      && byFrom['10.4.4']?.retentionChange === 'not_comparable'
      && byFrom['10.3.3']?.outcome === 'no_successor',
      Object.entries(byFrom).map(([k, v]) => `${k}=${v.retentionChange || v.outcome}`).join(' '));
    const unchangedYet = await sentence(old1);
    ok('…and the preview really did write nothing to any record',
      unchangedYet.class_id === ga['10.1.1'].id && unchangedYet.previous_class_id === null, '');

    // THE RULE.
    const applied = (await P('/api/disposal/resentence', { fromAuthority: 'ZZOLD' })).body;
    ok('A LONGER retention is applied without comment', applied.moved === 1, `${applied.moved} record(s) moved`);
    const r2 = await sentence(old2);
    ok('…and the trail is written: what it was sentenced under before, and when that changed',
      r2.class_id === c111.id && r2.previous_class_id === ga['10.2.2'].id && !!r2.resentenced_at,
      `previous ${r2.previous_class_id ? 'recorded' : 'MISSING'}, resentenced_at ${r2.resentenced_at ? 'set' : 'MISSING'}`);
    ok('…and the trigger date is CLEARED, because the new class runs from a different event',
      r2.trigger_date === null && r2.due_on === null,
      `trigger cleared — a date that meant "the action was completed" is not a date that means "the file was closed", `
      + `and a due date computed from the wrong one looks exactly as right as a correct one`);

    const r1 = await sentence(old1);
    ok('A SHORTER retention is REFUSED without an explicit confirmation',
      r1.class_id === ga['10.1.1'].id && r1.previous_class_id === null,
      'still on ZZOLD 10.1.1 — it would have become destroyable two years sooner');
    const r4 = await sentence(old4);
    ok('…and so is one that cannot be compared, because LGERP cannot prove it is not a shortening',
      r4.class_id === ga['10.4.4'].id, 'still on ZZOLD 10.4.4');
    const r3 = await sentence(old3);
    ok('A class with NO SUCCESSOR is reported and left alone, never guessed at',
      r3.class_id === ga['10.3.3'].id
      && (applied.skipped || []).some((s) => s.fromClassNo === '10.3.3' && s.outcome === 'no_successor'),
      (applied.skipped || []).find((s) => s.fromClassNo === '10.3.3')?.reason?.slice(0, 80) + '…');
    ok('…and the operator is told, in words, what was held back and why',
      /left alone because the new class would keep them for less time/i.test(applied.message || '')
      && /re-run with the confirmation/i.test(applied.message || ''), (applied.message || '').slice(0, 120) + '…');

    const confirmed = (await P('/api/disposal/resentence', { fromAuthority: 'ZZOLD', confirmShorter: true })).body;
    const r1b = await sentence(old1);
    ok('WITH the confirmation, the shortening is applied — and counted as one',
      r1b.class_id === c222.id && r1b.previous_class_id === ga['10.1.1'].id && confirmed.shortened === 2,
      `${confirmed.moved} moved, ${confirmed.shortened} onto a shorter or incomparable retention`);
    /* AND IT IS NOT LEFT CARRYING THE OLD AUTHORITY'S DUE DATE.
     *
     * The successor runs from the SAME date — a transfer of ownership — for a
     * shorter period, so the date recorded against the record still means what
     * it meant and is kept, while the due date is recomputed from the new class.
     * Clearing the date instead would throw away a fact somebody recorded AND
     * leave the confirmed shortening with no effect at all, which is a different
     * kind of dishonesty: the register would show neither the old period nor the
     * new one. What must never survive is the old DUE DATE, and it does not. */
    ok('…and the shortened record is recomputed against the NEW class, never left on the old date',
      isoDate(r1b.due_on) === '2022-01-01' && isoDate(r1b.trigger_date) === '2015-01-01',
      `due ${isoDate(r1b.due_on)} = 2015-01-01 + 7 years (it was 9 under ZZOLD), from the same transfer-of-ownership date`);
    const stillOrphan = await sentence(old3);
    ok('…and the class with no successor is STILL left alone, confirmation or not',
      stillOrphan.class_id === ga['10.3.3'].id, 'a successor is not something a confirmation can invent');

    // =====================================================================
    section('12. A CLASS THAT RUNS FROM TWO DATES — AND THE LONGER ONE GOVERNS');
    // 36 of the 1,048 shipped disposal classes carry two or three triggers at
    // once, and the authority's own rule is "whichever is the LONGER":
    //
    //     FA450-05.03  Provision of direct care and/or services
    //         Destroyed  25 years after Date of Birth
    //         Destroyed   7 years after Termination Date
    //
    // Every assertion below exists because the alternative — reading one leg of
    // that class — destroys a record about a child up to eighteen years early,
    // and the classes with two legs are precisely the ones about children,
    // patients and people in care.
    // =====================================================================
    const AUTH = afterBad.id;                       // TESTAUTH: council's own, loaded
    const saveClass = (dto) => P('/api/disposal/classes', dto);
    const classesOf = async () => (await G('/api/disposal/classes?authorityId=' + AUTH)).body || [];
    const clsBy = async (no) => (await classesOf()).find((c) => c.classNo === no);

    const twoLeg = await saveClass({
      authorityId: AUTH, classNo: '5.5.1', description: 'Provision of direct care and/or services',
      disposalAction: 'destroy', requiresReview: false, retentionNote: 'Destroy 25 years after date of birth, or 7 years after termination, whichever is the longer',
      triggers: [
        { years: 25, months: 0, field: 'UserDefined', name: 'Date of Birth' },
        { years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' },
      ],
    });
    ok('A class can be given TWO triggers, each with its own period',
      twoLeg.status < 300 && !!twoLeg.body?.id, twoLeg.body?.message || twoLeg.text?.slice(0, 90));
    const C551 = await clsBy('5.5.1');
    ok('…and it reads back as BOTH of them, with the rule that folds them',
      /25 years after Date of Birth/.test(C551?.phrase || '')
      && /7 years after Termination Date/.test(C551?.phrase || '')
      && /whichever is later/i.test(C551?.phrase || ''), C551?.phrase);

    /* THE LEGACY COLUMN MUST NOT ANSWER FOR A CLASS IT CANNOT DESCRIBE.
     * `disposal.sync_class_summary` (0218) nulls `retention_years` for a
     * multi-trigger class on purpose: anything still reading that column gets NO
     * answer, and no answer forces the caller into the trigger set. Had it
     * filled in the first leg instead, the code written before this existed
     * would carry on producing a confident, short, wrong date for exactly the
     * classes this work is about. */
    const raw551 = await one(`SELECT retention_years, trigger_code FROM disposal.class WHERE id=$1`, [C551.id]);
    ok('sync_class_summary leaves the legacy retention period NULL for a two-trigger class',
      raw551.retention_years === null && raw551.trigger_code === 'multiple',
      `retention_years=${raw551.retention_years}, trigger_code=${raw551.trigger_code}`);

    // The same class folded the other way, because the format carries the choice
    // and an authority that means the earliest must not be read as the longest.
    const earliest = await saveClass({
      authorityId: AUTH, classNo: '5.5.2', description: 'The same two triggers, folded the other way',
      disposalAction: 'destroy', requiresReview: false, useEarliest: true,
      triggers: [
        { years: 25, months: 0, field: 'UserDefined', name: 'Date of Birth' },
        { years: 7, months: 0, field: 'UserDefined', name: 'Termination Date' },
      ],
    });
    const C552 = await clsBy('5.5.2');
    ok('A class the authority says folds to the EARLIEST reads as such',
      earliest.status < 300 && /whichever is earlier/i.test(C552?.phrase || ''), C552?.phrase);

    /** due_on_multi over a set of dates, in the order of the class's triggers. */
    const dueOf = async (id, dates, earliestFold = false) =>
      isoDate((await one(`SELECT disposal.due_on_multi($1::uuid, $2::date[], $3) AS d`, [id, dates, earliestFold])).d);

    const later = await dueOf(C551.id, ['2000-01-01', '2015-01-01']);
    ok('THE LATER LEG GOVERNS: born 2000, terminated 2015 — due 2025, not 2022',
      later === '2025-01-01', `${later} (25 years after the date of birth beats 7 after termination)`);
    const earlier = await dueOf(C552.id, ['2000-01-01', '2015-01-01'], true);
    ok('…and only a class that says so folds to the earlier date',
      earlier === '2022-01-01', earlier);

    /* THE WHOLE SAFETY ARGUMENT, IN ONE ASSERTION. The termination date is
     * thirty-six years past and its leg fell due decades ago. The date of birth
     * is not recorded. The answer must be "no date", not "the ones we do know" —
     * an unknown must never resolve to "due now". */
    const poisoned = await dueOf(C551.id, [null, '1990-01-01']);
    ok('ANY UNKNOWN TRIGGER DATE POISONS THE ANSWER, however old the other leg is',
      poisoned === null, `1990 + 7 years fell due in 1997, and the class still has no due date: ${poisoned}`);
    const waiting = (await one(
      `SELECT disposal.undated_triggers($1::uuid, $2::date[]) AS w`, [C551.id, [null, '1990-01-01']])).w;
    ok('…and the register can say WHICH date it is waiting for, by name',
      Array.isArray(waiting) && waiting.length === 1 && waiting[0] === 'Date of Birth', JSON.stringify(waiting));

    /* The two answers have to agree exactly: undated_triggers is non-empty
     * precisely when due_on_multi returns NULL for want of a date. They are
     * separate functions and a drift between them would put a record in
     * 'awaiting_trigger' with a due date on it, or the reverse. */
    let disagreed = 0;
    for (const dates of [[null, null], [null, '1990-01-01'], ['2000-01-01', null], ['2000-01-01', '2015-01-01']]) {
      const d = await dueOf(C551.id, dates);
      const w = (await one(`SELECT disposal.undated_triggers($1::uuid, $2::date[]) AS w`, [C551.id, dates])).w;
      if ((d === null) !== (w.length > 0)) disagreed++;
    }
    ok('…and "waiting on a date" and "no due date" never disagree about the same record',
      disagreed === 0, `${disagreed} disagreement(s) over four combinations of two dates`);

    /* THE TWO SPELLINGS OF THE SAME COMPOSITION MUST NOT DRIFT.
     *
     * `disposal.sentence_due_on` is the named one-call form. `disposal.recompute`
     * spells the same two calls — due_is_suppressed, then due_on_multi — out
     * inline, because PostgreSQL can only inline due_on_multi into a query that
     * calls it directly and the difference over a council's whole register is
     * seventeen seconds against one. That is a measured optimisation, and the
     * price of it is that something has to check the two still agree. This is
     * that something: every class this suite has built, against every
     * combination of dates it could have. */
    const drifted = [];
    for (const c of await all(`SELECT id, class_no FROM disposal.class WHERE authority_id=$1`, [AUTH])) {
      const n = Number((await one(`SELECT disposal.trigger_count($1::uuid) AS n`, [c.id])).n);
      const combos = n === 0 ? [null] : n === 1 ? [[null], ['2010-01-01']]
        : [[null, null], ['2010-01-01', null], [null, '2010-01-01'], ['2010-01-01', '2015-01-01']];
      for (const dates of combos) {
        const r = await one(
          `SELECT disposal.sentence_due_on($1::uuid, $2::date[]) AS named,
                  CASE WHEN disposal.due_is_suppressed($1::uuid) THEN NULL
                       ELSE disposal.due_on_multi($1::uuid, $2::date[], c.use_earliest) END AS inline
             FROM disposal.class c WHERE c.id = $1::uuid`, [c.id, dates]);
        if (isoDate(r.named) !== isoDate(r.inline)) drifted.push(`${c.class_no} ${JSON.stringify(dates)}`);
      }
    }
    ok('The one-call due date and the one the register computes in bulk are the same date, every time',
      drifted.length === 0, drifted.join(', ') || 'checked every class of this authority against every combination of its dates');

    // ---- Months, and a genuine zero ---------------------------------------
    // Six shipped classes are measured in months. `retention_years` truncated
    // every one of them to zero, which reads as "destroy immediately" and is a
    // destruction up to a year early.
    await saveClass({
      authorityId: AUTH, classNo: '5.5.3', description: 'A six-month class',
      disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 0, months: 6, field: 'UserDefined', name: 'Completed Date' }],
    });
    const C553 = await clsBy('5.5.3');
    const sixMonths = await dueOf(C553.id, ['2020-01-01']);
    ok('A SIX-MONTH class is six months, not zero years',
      sixMonths === '2020-07-01' && /6 months/.test(C553?.phrase || ''), `${sixMonths} — "${C553?.phrase}"`);

    // A genuine zero is a real instruction: FA367-01.06 destroys AT the Disposal
    // Date. It must be distinguishable from "no period recorded", which is not
    // an instruction at all — one falls due, the other never can.
    await saveClass({
      authorityId: AUTH, classNo: '5.5.4', description: 'Destroy on the disposal date itself',
      disposalAction: 'destroy', requiresReview: false,
      triggers: [{ years: 0, months: 0, field: 'UserDefined', name: 'Disposal Date' }],
    });
    const C554 = await clsBy('5.5.4');
    const atTrigger = await dueOf(C554.id, ['2020-01-01']);
    ok('A genuine ZERO period falls due ON the trigger date',
      atTrigger === '2020-01-01', atTrigger);
    ok('…and reads differently from a class with NO period recorded, which never falls due at all',
      /immediately/.test(C554?.phrase || '')
      && (await dueOf((await clsBy('4.4.4')).id, ['2020-01-01'])) === null
      && !/immediately/.test((await clsBy('4.4.4'))?.phrase || ''),
      `"${C554?.phrase}" vs "${(await clsBy('4.4.4'))?.phrase}"`);

    // ---- A heading is not a class and nothing may be sentenced to it -------
    const headingId = (await one(
      `INSERT INTO disposal.class (authority_id, class_no, description, disposal_action, is_heading)
       VALUES ($1,'5.0.0','PROVISION OF CARE — a function, not a rule','retain_in_agency',true) RETURNING id`, [AUTH])).id;
    const docH = await upload('heading.txt', 'Correspondence');
    const toHeading = await P(`/api/disposal/sentence/property.attachment/content/${docH}`, { classId: headingId });
    ok('A record cannot be sentenced to a HEADING, and is told why',
      toHeading.status >= 400 && /heading/i.test(toHeading.body?.message || ''),
      (toHeading.body?.message || '').slice(0, 90) + '…');
    let headingRefused = false;
    try {
      await tdb.query(
        `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, class_id, state)
         VALUES ('property.attachment','content',$1,$2,'sentenced')`, [docH, headingId]);
    } catch (e) { headingRefused = /heading/i.test(e.message); }
    ok('…and the refusal is in the SCHEMA, not only in the service that happens to be in front of it',
      headingRefused, 'four things write disposal.record_sentence; a control in one of them is a control three paths do not have');

    // =====================================================================
    section('13. A SENTENCE HOLDS A DATE PER TRIGGER');
    // The record is about a person in care. Their termination date is known and
    // decades past; their date of birth is not recorded. Nothing about that
    // record may become due.
    // =====================================================================
    const docM = await upload('care-file.txt', 'Correspondence');
    const ambiguous = await P(`/api/disposal/sentence/property.attachment/content/${docM}`,
      { classId: C551.id, triggerDate: '1990-01-01' });
    ok('ONE date cannot answer TWO triggers, and the refusal names them both',
      ambiguous.status >= 400 && /Date of Birth/.test(ambiguous.body?.message || '')
      && /Termination Date/.test(ambiguous.body?.message || ''),
      (ambiguous.body?.message || '').slice(0, 110) + '…');

    const sentencedM = await P(`/api/disposal/sentence/property.attachment/content/${docM}`, { classId: C551.id });
    ok('Sentenced with no dates at all, it waits — and says for what',
      sentencedM.body?.state === 'awaiting_trigger' && sentencedM.body?.dueOn === null
      && /Date of Birth/.test(sentencedM.body?.awaiting || '') && /Termination Date/.test(sentencedM.body?.awaiting || ''),
      `${sentencedM.body?.state} — ${sentencedM.body?.awaiting}`);

    const noSeq = await P(`/api/disposal/trigger-date/property.attachment/content/${docM}`, { triggerDate: '1990-01-01' });
    ok('A date recorded without saying WHICH trigger it is, is refused rather than put on the first',
      noSeq.status >= 400 && /1\. Date of Birth/.test(noSeq.body?.message || ''),
      (noSeq.body?.message || '').slice(0, 100) + '…');

    const termOnly = await P(`/api/disposal/trigger-date/property.attachment/content/${docM}`,
      { seq: 2, triggerDate: '1990-01-01' });
    ok('THE TERMINATION DATE IS THIRTY-SIX YEARS PAST AND THE RECORD IS STILL NOT DUE',
      termOnly.body?.state === 'awaiting_trigger' && termOnly.body?.dueOn === null
      && /Waiting on Date of Birth/.test(termOnly.body?.awaiting || ''),
      `state=${termOnly.body?.state}, due=${termOnly.body?.dueOn}, ${termOnly.body?.awaiting}`);
    ok('…and its OWN leg is shown as long overdue beside the one that is missing, so nothing is hidden',
      (termOnly.body?.legs || []).some((t) => t.seq === 2 && isoDate(t.dueOn) === '1997-01-01')
      && (termOnly.body?.legs || []).some((t) => t.seq === 1 && !t.date),
      (termOnly.body?.legs || []).map((t) => `${t.text}=${isoDate(t.date) || 'no date'}`).join(' | '));

    // A whole-register recompute must not "helpfully" complete the set.
    await P('/api/disposal/recompute', {});
    const stillWaiting = await sentence(docM);
    ok('…and no recompute, tick or pass ever fills the missing leg in for itself',
      stillWaiting.state === 'awaiting_trigger' && stillWaiting.due_on === null, stillWaiting.state);
    ok('…and the legacy single-date column stays EMPTY on a two-trigger sentence, rather than holding one of the two',
      stillWaiting.trigger_date === null && Array.isArray(stillWaiting.trigger_dates),
      `trigger_date=${stillWaiting.trigger_date}, trigger_dates=${JSON.stringify(stillWaiting.trigger_dates)}`);

    const born = await P(`/api/disposal/trigger-date/property.attachment/content/${docM}`,
      { seq: 1, triggerDate: '1995-06-30' });
    ok('THE LAST DATE ARRIVES and the record falls due 25 years after the DATE OF BIRTH',
      isoDate(born.body?.dueOn) === '2020-06-30' && born.body?.state === 'due',
      `due ${isoDate(born.body?.dueOn)} (1995-06-30 + 25y beats 1990-01-01 + 7y)`);

    const wrongLeg = await P(`/api/disposal/trigger-date/property.attachment/content/${docM}`,
      { seq: 5, triggerDate: '2000-01-01' });
    ok('A date recorded against a trigger the class does not have is refused',
      wrongLeg.status >= 400 && /no trigger 5/i.test(wrongLeg.body?.message || ''),
      (wrongLeg.body?.message || '').slice(0, 90) + '…');

    // ---- THE TWO HALVES OF THE MODULE, ON ONE FIXTURE ----------------------
    // The due list a records officer works from and the sentence they read on
    // the record are two different queries. If they can disagree about a
    // two-trigger class, one of them is a screen somebody signs a destruction
    // off from.
    const dueNow = ((await G('/api/disposal/due?limit=500')).body?.items || []).find((i) => i.rowId === docM);
    const sentM = await sentence(docM);
    ok('THE RUN HALF AND THE SENTENCING HALF AGREE ABOUT A TWO-TRIGGER RECORD',
      dueNow?.category === 'due' && isoDate(dueNow?.dueOn) === isoDate(sentM.due_on)
      && isoDate(dueNow?.dueOn) === '2020-06-30',
      `run half: ${dueNow?.category} ${isoDate(dueNow?.dueOn)} · sentence: ${sentM.state} ${isoDate(sentM.due_on)}`);
    ok('…and the due list shows the WHOLE rule, not one leg of it',
      /25 years after Date of Birth/.test(dueNow?.phrase || '') && /7 years after Termination Date/.test(dueNow?.phrase || '')
      && (dueNow?.legs || []).length === 2,
      dueNow?.phrase);

    // Now take the date of birth away again, the way a correction would.
    await P(`/api/disposal/trigger-date/property.attachment/content/${docM}`, { seq: 1, triggerDate: null });
    const dueAfter = ((await G('/api/disposal/due?limit=500')).body?.items || []).find((i) => i.rowId === docM);
    const sentAfter = await sentence(docM);
    ok('…and when one leg is cleared, BOTH halves stop calling it due, in the same breath',
      dueAfter?.category === 'awaiting_trigger' && dueAfter?.dueOn === null && sentAfter.state === 'awaiting_trigger',
      `run half: ${dueAfter?.category} · sentence: ${sentAfter.state}`);
    ok('…and the run half says which date it is waiting for, rather than "awaiting a trigger"',
      /Date of Birth/.test(dueAfter?.reason || '') || /Date of Birth/.test(dueAfter?.awaiting || ''),
      dueAfter?.awaiting || dueAfter?.reason);

    // =====================================================================
    section('14. RESENTENCING COMPARES TRIGGER SETS, NOT PERIODS');
    // "7 years" against "25 years" says nothing when the two run from different
    // dates: 25 years after a date of birth is later than 7 years after a
    // termination date for one person and earlier for another. An ordering can
    // only be proved leg by leg on matching triggers — and anything else must
    // come out not_comparable, which needs the same explicit confirmation a
    // shortening does.
    // =====================================================================
    const legsOf = async (no, legs, earliestFold = false) => {
      await saveClass({
        authorityId: AUTH, classNo: no, description: `Comparison fixture ${no}`,
        disposalAction: 'destroy', requiresReview: false, useEarliest: earliestFold, triggers: legs,
      });
      return (await clsBy(no)).id;
    };
    const DOB = (y) => ({ years: y, months: 0, field: 'UserDefined', name: 'Date of Birth' });
    const TERM = (y) => ({ years: y, months: 0, field: 'UserDefined', name: 'Termination Date' });
    const A = await legsOf('6.0.1', [DOB(25), TERM(7)]);
    const same = await legsOf('6.0.2', [DOB(25), TERM(7)]);
    const longer = await legsOf('6.0.3', [DOB(30), TERM(7)]);
    const shorter = await legsOf('6.0.4', [DOB(20), TERM(7)]);
    const mixed = await legsOf('6.0.5', [DOB(30), TERM(3)]);
    const dropped = await legsOf('6.0.6', [DOB(25)]);
    const added = await legsOf('6.0.7', [DOB(25), TERM(7), { years: 10, months: 0, field: 'UserDefined', name: 'Expiry Date' }]);
    const different = await legsOf('6.0.8', [{ years: 40, months: 0, field: 'UserDefined', name: 'Expiry Date' }]);
    const earliestFold = await legsOf('6.0.9', [DOB(25), TERM(7)], true);

    const change = async (from, to) => (await one(`SELECT disposal.trigger_set_change($1::uuid,$2::uuid) AS c`, [from, to])).c;
    const verdicts = {
      same: await change(A, same),
      longer: await change(A, longer),
      shorter: await change(A, shorter),
      mixed: await change(A, mixed),
      dropped: await change(A, dropped),
      added: await change(A, added),
      different: await change(A, different),
      earliest: await change(A, earliestFold),
    };
    ok('Leg for leg, longer on every trigger is LONGER and shorter on any is SHORTER',
      verdicts.same === 'same' && verdicts.longer === 'longer' && verdicts.shorter === 'shorter',
      JSON.stringify({ same: verdicts.same, longer: verdicts.longer, shorter: verdicts.shorter }));
    ok('One leg longer and another shorter cannot be ordered at all',
      verdicts.mixed === 'not_comparable', verdicts.mixed);
    ok('DROPPING a leg can only bring the due date forward, so it is a SHORTENING',
      verdicts.dropped === 'shorter', `${verdicts.dropped} — the MAX is over fewer terms`);
    ok('…and ADDING one can only push it out, so it is not',
      verdicts.added === 'longer', verdicts.added);
    ok('A period against a DIFFERENT date is not a comparison, however much bigger the number is',
      verdicts.different === 'not_comparable',
      `40 years after an expiry date vs 25 after a date of birth = ${verdicts.different}`);
    ok('…and neither is the same set folded to the earliest instead of the latest',
      verdicts.earliest === 'not_comparable', verdicts.earliest);

    // ---- End to end: a shortening between two multi-trigger classes --------
    const fromAuthId = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, is_shipped)
       VALUES ('ZZMULTI','A council authority being replaced','council','in_force','loaded',false) RETURNING id`)).id;
    await saveClass({
      authorityId: fromAuthId, classNo: 'M.1', description: 'Care records (old)',
      disposalAction: 'destroy', requiresReview: false, triggers: [DOB(25), TERM(7)],
    });
    const M1 = ((await G('/api/disposal/classes?authorityId=' + fromAuthId)).body || []).find((c) => c.classNo === 'M.1');
    const docR = await upload('care-old.txt', 'Correspondence');
    await P(`/api/disposal/sentence/property.attachment/content/${docR}`, { classId: M1.id });
    await P(`/api/disposal/trigger-date/property.attachment/content/${docR}`, { seq: 1, triggerDate: '1995-06-30' });
    await P(`/api/disposal/trigger-date/property.attachment/content/${docR}`, { seq: 2, triggerDate: '1990-01-01' });
    const beforeMove = await sentence(docR);
    ok('A record under the old two-trigger class has a due date computed from its LATER leg',
      isoDate(beforeMove.due_on) === '2020-06-30', isoDate(beforeMove.due_on));

    await runBatch('disposal_class_map', csv(MAP_H, [['ZZMULTI', 'M.1', 'TESTAUTH', '6.0.4', 'One leg shortened']]));
    const prevM = (await G('/api/disposal/resentence/preview?from=ZZMULTI')).body;
    const gM = (prevM.groups || []).find((g) => g.fromClassNo === 'M.1');
    ok('The preview calls a two-trigger successor with one shorter leg a SHORTENING',
      gM?.retentionChange === 'shorter' && gM?.outcome === 'confirm',
      `${gM?.retentionChange} / ${gM?.outcome}`);
    ok('…and shows BOTH rules in full, so the person confirming it is confirming what they can read',
      /25 years after Date of Birth/.test(gM?.fromPhrase || '') && /7 years after Termination Date/.test(gM?.fromPhrase || '')
      && /20 years after Date of Birth/.test(gM?.toPhrase || ''),
      `${gM?.fromPhrase}  →  ${gM?.toPhrase}`);

    const refusedMove = (await P('/api/disposal/resentence', { fromAuthority: 'ZZMULTI' })).body;
    const afterRefusal = await sentence(docR);
    ok('IT IS NOT APPLIED WITHOUT AN EXPLICIT CONFIRMATION',
      afterRefusal.class_id === M1.id && refusedMove.moved === 0,
      `${refusedMove.moved} moved — the record is still on the class that keeps it longer`);
    const confirmedMove = (await P('/api/disposal/resentence', { fromAuthority: 'ZZMULTI', confirmShorter: true })).body;
    const afterConfirm = await sentence(docR);
    ok('…and with it, the move is made and COUNTED as a shortening',
      afterConfirm.class_id === shorter && confirmedMove.shortened === 1,
      `${confirmedMove.moved} moved, ${confirmedMove.shortened} onto a shorter retention`);
    /* THE DATES SURVIVE, BECAUSE THEY STILL MEAN WHAT THEY MEANT. Both classes
     * run from a date of birth and a termination date, in that order; only the
     * PERIODS moved. Clearing the dates here would throw away facts somebody
     * recorded and — worse — would stop the shortening taking effect at all,
     * leaving the register with no answer instead of the shorter one the person
     * just confirmed. What must move is the due date, and it moves EARLIER,
     * which is exactly why the confirmation was required. */
    ok('…and the shortening actually moves the due date EARLIER for a real record',
      isoDate(afterConfirm.due_on) === '2015-06-30' && afterConfirm.state === 'due',
      `${isoDate(beforeMove.due_on)} → ${isoDate(afterConfirm.due_on)} (25 years after the date of birth became 20)`);
    ok('…with the dates kept, because a date of birth is still a date of birth when the period beside it changes',
      Array.isArray(afterConfirm.trigger_dates) && isoDate(afterConfirm.trigger_dates[0]) === '1995-06-30'
      && isoDate(afterConfirm.trigger_dates[1]) === '1990-01-01',
      JSON.stringify((afterConfirm.trigger_dates || []).map(isoDate)));

    /* AND WHERE THE DATES THEMSELVES CHANGE, EVERYTHING RECORDED GOES. The
     * successor runs from an expiry date; the date of birth on this record says
     * nothing about when that expires. */
    await runBatch('disposal_class_map', csv(MAP_H, [['TESTAUTH', '6.0.4', 'TESTAUTH', '6.0.8', 'Runs from a different date entirely']]));
    const moved2 = (await P('/api/disposal/resentence', { fromAuthority: 'TESTAUTH', confirmShorter: true, classIds: [shorter] })).body;
    const afterSwap = await sentence(docR);
    ok('A successor that runs from DIFFERENT dates clears every date recorded, and the record waits again',
      afterSwap.class_id === different && afterSwap.state === 'awaiting_trigger' && afterSwap.due_on === null
      && (afterSwap.trigger_dates === null || afterSwap.trigger_dates.every((d) => d === null)),
      `${moved2.moved} moved · state=${afterSwap.state}, dates=${JSON.stringify(afterSwap.trigger_dates)} — `
      + 'a date of birth says nothing about when a licence expires');

    // =====================================================================
    section('15. A REISSUED AUTHORITY MUST NOT RE-POINT THE DATES ALREADY RECORDED');
    /* `record_sentence.trigger_dates` is an array aligned to `class_trigger.seq`
     * (migration 0220) and `disposal.trigger_dates_for` reads it positionally. A
     * reload replaces a class's legs in the order the FILE lists them, and the
     * class's id does not change, so nothing in the resentencing machinery is
     * consulted, and until this was fixed nothing cleared or realigned the dates
     * either.
     *
     * State Archives reissue the authority with the two legs the other way round:
     *
     *     seq 1  Date of Birth     25 years        seq 1  Termination Date   7 years
     *     seq 2  Termination Date   7 years   ->   seq 2  Date of Birth     25 years
     *
     * A record holding {2019-03-01, 2000-05-01} is due max(2044, 2007) =
     * 2044-03-01 before the load. Read against the swapped legs the SAME array
     * means a date of birth of 2000-05-01 and a due date of max(2025, 2026) =
     * 2026-03-01: a record about a child destroyable eighteen years early, with
     * nothing on any screen to say so. The load must clear the dates instead.
     * ===================================================================== */
    const SCHED_COLS = ['Triggers', 'Active date range', 'Schedule Number', 'Title', 'Notes', 'Source',
      'Agency Specific', 'Retain Style', 'Retain Jurisdictions', 'Can Only Dispose Inactive records',
      'Ignore Disposal Triggers with a blank Due Date', 'Use Earliest Disposal Date', 'Parent Schedule',
      'Unique Identifier'].join('\t');
    const schedRow = (no, triggers, title, parent, uid) => [
      triggers, '20250218|21110110', no, title, 'A class about a person in care', 'SRNSW',
      'False', '0', '', 'False', 'False', 'False', parent || '', uid,
    ].join('\t');
    const DOB25 = 'Destroyed;25;0;UserDefined;NoRounding;;Date of Birth;';
    const TERM7 = 'Destroyed;7;0;UserDefined;NoRounding;;Termination Date;';
    const reissue = (legs) => [SCHED_COLS,
      schedRow('ZZRE-00.00', '', 'ZZRE - a reissued authority', '', '990100'),
      schedRow('ZZRE-05.03', legs, 'Provision of direct care and/or services', 'ZZRE-00.00', '990103'),
    ].join('\r\n') + '\r\n';

    const firstIssue = await P('/api/disposal/authority-file/load',
      { fileName: 'ZZRE_Schedule.txt', content: reissue(`${DOB25}|${TERM7}`), commit: true });
    ok('An authority loads with its two legs in the order the file lists them',
      firstIssue.status < 300 && firstIssue.body?.status !== 'failed',
      String(firstIssue.body?.summary || firstIssue.body?.error || firstIssue.status).slice(0, 120));

    const careClass = await one(
      `SELECT c.id FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
        WHERE a.number = 'ZZRE' AND c.class_no = 'ZZRE-05.03'`);
    const docRe = await upload('care-file-reissued.txt', 'Correspondence');
    await P(`/api/disposal/sentence/property.attachment/content/${docRe}`, { classId: careClass.id });
    await P(`/api/disposal/trigger-date/property.attachment/content/${docRe}`, { seq: 1, triggerDate: '2019-03-01' });
    const beforeReload = (await P(`/api/disposal/trigger-date/property.attachment/content/${docRe}`,
      { seq: 2, triggerDate: '2000-05-01' })).body;
    ok('A record under it is due 25 years after the date of birth, in 2044',
      isoDate(beforeReload?.dueOn) === '2044-03-01',
      `due ${isoDate(beforeReload?.dueOn)}, which is max(2019+25, 2000+7)`);

    const swapped = await P('/api/disposal/authority-file/load',
      { fileName: 'ZZRE_Schedule.txt', content: reissue(`${TERM7}|${DOB25}`), commit: true });
    const afterReload = await sentence(docRe);
    /* Cleared to NULL by the load, and the recompute that follows it re-widens
     * the array to one empty slot per leg. Both spellings mean the same thing,
     * that not one date survived, and the assertion says so rather than pinning the
     * one the recompute happens to leave. */
    const noDates = (v) => v === null || (Array.isArray(v) && v.every((d) => d === null));
    ok('THE REISSUE WITH THE LEGS SWAPPED CLEARS THE DATES RATHER THAN RE-POINTING THEM',
      noDates(afterReload.trigger_dates) && afterReload.trigger_date === null,
      `trigger_dates=${JSON.stringify(afterReload.trigger_dates)}`);
    ok('…so the record is AWAITING ITS TRIGGER again, not due eighteen years early',
      afterReload.state === 'awaiting_trigger' && afterReload.due_on === null,
      `state=${afterReload.state}, due=${isoDate(afterReload.due_on)}. The wrong answer here is 2026-03-01`);
    ok('…and the load SAYS SO, because a reload that quietly erases recorded dates is its own surprise',
      /trigger dates of 1 record\(s\) were cleared/i.test(JSON.stringify(swapped.body || {})),
      JSON.stringify(swapped.body?.changedExamples || swapped.body?.summary || '').slice(0, 200));

    /* A RELOAD THAT CHANGES ONLY THE PERIODS KEEPS THE DATES. Clearing them there
     * would throw away a fact somebody recorded and would quietly stop the
     * corrected retention taking effect until they typed it in again. */
    await P(`/api/disposal/trigger-date/property.attachment/content/${docRe}`, { seq: 1, triggerDate: '2000-05-01' });
    await P(`/api/disposal/trigger-date/property.attachment/content/${docRe}`, { seq: 2, triggerDate: '2019-03-01' });
    await P('/api/disposal/authority-file/load',
      { fileName: 'ZZRE_Schedule.txt', commit: true,
        content: reissue(`${TERM7}|Destroyed;20;0;UserDefined;NoRounding;;Date of Birth;`) });
    const afterPeriodOnly = await sentence(docRe);
    ok('…while a reissue that moves only the PERIODS keeps every date that was recorded',
      Array.isArray(afterPeriodOnly.trigger_dates)
      && isoDate(afterPeriodOnly.trigger_dates[0]) === '2000-05-01'
      && isoDate(afterPeriodOnly.trigger_dates[1]) === '2019-03-01',
      JSON.stringify((afterPeriodOnly.trigger_dates || []).map(isoDate)));

    /* AND THE SAME RULE THROUGH THE HAND EDITOR. Its shortening confirmation is
     * about the class's PERIODS; it says nothing about the records' recorded
     * dates being re-pointed, and after the confirmation the same misalignment
     * used to happen. */
    const renamedLeg = await saveClass({
      id: C551.id, authorityId: AUTH, classNo: '5.5.1', description: 'Provision of direct care and/or services',
      disposalAction: 'destroy', requiresReview: false, confirmShorter: true,
      triggers: [
        { years: 20, months: 0, field: 'UserDefined', name: 'Date of Birth' },
        { years: 7, months: 0, field: 'UserDefined', name: 'Date Closed' },
      ],
    });
    const afterRename = await sentence(docM);
    ok('Renaming one leg by hand clears the dates too, and the screen is told the number',
      renamedLeg.status < 300 && Number(renamedLeg.body?.datesCleared) >= 1
      && noDates(afterRename.trigger_dates) && afterRename.state === 'awaiting_trigger',
      `datesCleared=${renamedLeg.body?.datesCleared}, state=${afterRename.state}. `
      + 'a date recorded against a Termination Date is not a Date Closed');

    // =====================================================================
    section('16. A CLEARED TRIGGER DATE STAYS CLEARED');
    /* THE SCAR, AND WHY IT HAD TO BE CLOSED BEFORE A SCREEN COULD CLEAR ANYTHING.
     *
     * SentencingService.setTriggerDate's docstring has always said that passing
     * null "puts the record back to awaiting_trigger … the safe direction". It
     * did not. `disposal.recompute` runs two lines later and re-derives every
     * leg through `disposal.auto_trigger_date`, and 502 of the 1,087 shipped
     * class triggers have an automatic source, so on one of those the date a
     * records officer had just removed came straight back INSIDE THE SAME
     * TRANSACTION, and the record was destroyable again with nothing on any
     * screen to say so.
     *
     * It is the same scar migration 0232's safety rule 1 carries, written out at
     * length in apps/api/src/disposal/run/disposal-run.sql.ts: a decision made
     * by REMOVING a date does not survive, so the decision has to be recorded
     * where a recompute reads it rather than where a recompute overwrites it.
     * Migration 0244 does that with `trigger_cleared_seqs`.
     *
     * The class below runs from DateCreated on purpose: that is one of the three
     * triggers disposal.trigger_auto_source genuinely wires, and it resolves for
     * EVERY described document. Section 7 clears a date on a Transfer of
     * Ownership class, which has no automatic source at all, so it would have
     * passed throughout.
     * =====================================================================
     */
    const autoClass = await one(
      `INSERT INTO disposal.class (authority_id, class_no, description, retention_years, trigger_code, disposal_action)
       VALUES ($1,'5.5.5','Records dated from when they were created',5,'DateCreated','destroy') RETURNING id`,
      [afterBad.id]);
    const docAuto = await upload('site-plan.txt', 'Correspondence');
    const autoSentenced = await P(`/api/disposal/sentence/property.attachment/content/${docAuto}`, { classId: autoClass.id });
    ok('A class whose trigger the register CAN answer gets its date without anybody entering one',
      autoSentenced.status < 300 && !!autoSentenced.body?.dueOn,
      `due ${isoDate(autoSentenced.body?.dueOn)}. This is the precondition, not the assertion`);

    const clearedAuto = await P(`/api/disposal/trigger-date/property.attachment/content/${docAuto}`, { triggerDate: null });
    ok('Clearing that date puts the record back to awaiting its trigger',
      clearedAuto.body?.state === 'awaiting_trigger' && clearedAuto.body?.dueOn === null,
      `state=${clearedAuto.body?.state}, due=${clearedAuto.body?.dueOn}`);

    await P('/api/disposal/recompute', {});
    const stillCleared = await sentence(docAuto);
    ok('AND IT STAYS CLEARED ACROSS A WHOLE-REGISTER RECOMPUTE: the register does not put it back',
      stillCleared.state === 'awaiting_trigger' && stillCleared.due_on === null,
      `state=${stillCleared.state}, due=${isoDate(stillCleared.due_on)}`);
    await count(`SELECT disposal.recompute(NULL,NULL,NULL,NULL,true)::int AS n`);
    const stillClearedTick = await sentence(docAuto);
    ok('…and across the once-a-minute tick, which is the one that runs unattended',
      stillClearedTick.state === 'awaiting_trigger' && stillClearedTick.due_on === null,
      `state=${stillClearedTick.state}, due=${isoDate(stillClearedTick.due_on)}`);
    ok('…and the sentence says WHICH leg a person removed, so a blank is not read as "never known"',
      Array.isArray(stillCleared.trigger_cleared_seqs) && stillCleared.trigger_cleared_seqs.map(Number).includes(1),
      JSON.stringify(stillCleared.trigger_cleared_seqs));

    /* THE WAY BACK. A control that can only be applied is not a correction. */
    const redatedPreview = await P(`/api/disposal/trigger-date/property.attachment/content/${docAuto}/preview`,
      { triggerDate: '2015-06-30' });
    const redated = await P(`/api/disposal/trigger-date/property.attachment/content/${docAuto}`,
      { triggerDate: '2015-06-30' });
    ok('Recording a date against the leg again is the way back, and it computes from the date given',
      isoDate(redated.body?.dueOn) === '2020-06-30' && redated.body?.state === 'due',
      `due ${isoDate(redated.body?.dueOn)} (2015-06-30 + 5 years), state ${redated.body?.state}`);
    ok('…and the preview said exactly that before anything was written',
      isoDate(redatedPreview.body?.dueOn) === isoDate(redated.body?.dueOn)
      && /destroyable|DUE/i.test(redatedPreview.body?.consequence || ''),
      `${isoDate(redatedPreview.body?.dueOn)} · ${(redatedPreview.body?.consequence || '').slice(0, 80)}…`);
    await P('/api/disposal/recompute', {});
    ok('…and the recorded date survives a recompute too, which is the other half of the same promise',
      isoDate((await sentence(docAuto)).due_on) === '2020-06-30', isoDate((await sentence(docAuto)).due_on));

    /* THE MULTI-TRIGGER REFUSAL, ON THE PREVIEW AS WELL AS ON THE SAVE. A
     * preview that answered where the save refuses would be a screen offering a
     * due date for a date it was about to put on the wrong leg. */
    const previewNoSeq = await P(`/api/disposal/trigger-date/property.attachment/content/${docM}/preview`,
      { triggerDate: '1990-01-01' });
    ok('The PREVIEW refuses a date that does not say which of a class\'s two triggers it is, in the same words the save does',
      previewNoSeq.status >= 400 && /1\. Date of Birth/.test(previewNoSeq.body?.message || ''),
      (previewNoSeq.body?.message || '').slice(0, 90) + '…');

    // =====================================================================
    section('17. A REVIEW CLASS CAN FINALLY BE DECIDED, AND THE DECISION STICKS');
    /* "Until administrative or reference use ceases" is a decision a person
     * makes, and section 8 proves no arithmetic invents one. What nothing in the
     * product could do was RECORD the decision: `disposal.sentence_due_on`
     * returns NULL unconditionally for a review class, `due_on` is written only
     * by `disposal.recompute`, and no endpoint or screen accepted one. Sixteen
     * shipped classes carry the flag and every record sentenced to one sat on a
     * read-only list for ever. DISPOSAL.md said the opposite: "a records officer
     * decides, and recording that decision as a due date is what makes the
     * record disposable."
     * =====================================================================
     */
    const docRev = await upload('reference-copy.txt', 'Correspondence');
    await P(`/api/disposal/sentence/property.attachment/content/${docRev}`, { classId: c444.id });
    const noReason = await P(`/api/disposal/review-decision/property.attachment/content/${docRev}`, { dueOn: '2020-01-01' });
    ok('A review decision with no reason on it is refused: it is the only due date no arithmetic stands behind',
      noReason.status >= 400 && /reason/i.test(noReason.body?.message || ''),
      (noReason.body?.message || '').slice(0, 80) + '…');

    const decided = await P(`/api/disposal/review-decision/property.attachment/content/${docRev}`,
      { dueOn: '2020-01-01', reason: 'Reference use ceased when the scheme closed in 2018' });
    ok('THE DECISION IS RECORDED, AND IT IS WHAT MAKES THE RECORD DISPOSABLE',
      decided.status < 300 && decided.body?.applied === true
      && isoDate(decided.body?.sentence?.dueOn) === '2020-01-01',
      `due ${isoDate(decided.body?.sentence?.dueOn)} · ${(decided.body?.message || '').slice(0, 70)}`);
    ok('…with the person, the moment and the reason kept beside it',
      !!decided.body?.sentence?.reviewDecisionBy && !!decided.body?.sentence?.reviewDecisionAt
      && /scheme closed/.test(decided.body?.sentence?.reviewDecisionReason || ''),
      `${decided.body?.sentence?.reviewDecisionBy} · ${decided.body?.sentence?.reviewDecisionReason}`);

    await P('/api/disposal/recompute', {});
    const decidedAfter = await sentence(docRev);
    ok('AND IT SURVIVES A RECOMPUTE, which is the whole difference between a decision and a hint',
      isoDate(decidedAfter.due_on) === '2020-01-01', isoDate(decidedAfter.due_on));
    const revDue = ((await G('/api/disposal/due?limit=500&category=due')).body?.items || []).find((i) => i.rowId === docRev);
    ok('…and the run half agrees: the record is DUE rather than "needs review"',
      revDue?.category === 'due' && isoDate(revDue?.dueOn) === '2020-01-01',
      `${revDue?.category} ${isoDate(revDue?.dueOn)}`);

    /* A DECISION IS NOT A LICENCE TO SHORTEN. Several review classes carry a
     * period as well as the words, and a decision landing before it is a
     * retention shortened by a person rather than by the authority. Allowed,
     * deliberately, and only after being told so in the same words every other
     * shortening in this module is described in. */
    const revPeriodClass = await one(
      `INSERT INTO disposal.class (authority_id, class_no, description, retention_years, trigger_code,
                                   disposal_action, requires_review)
       VALUES ($1,'6.6.6','Reference records with a period as well as a review',7,'DateCreated','destroy',true) RETURNING id`,
      [afterBad.id]);
    const docRevP = await upload('scheme-file.txt', 'Correspondence');
    await P(`/api/disposal/sentence/property.attachment/content/${docRevP}`, { classId: revPeriodClass.id });
    const tooSoon = await P(`/api/disposal/review-decision/property.attachment/content/${docRevP}`,
      { dueOn: '2020-01-01', reason: 'Use ceased years ago' });
    ok('A decision EARLIER than the class\'s own period is refused until somebody accepts the shortening',
      tooSoon.status < 300 && tooSoon.body?.applied === false && /shorter|sooner/i.test(tooSoon.body?.message || ''),
      (tooSoon.body?.message || '').slice(0, 110) + '…');
    ok('…and nothing was written by the refusal',
      (await sentence(docRevP)).due_on === null, isoDate((await sentence(docRevP)).due_on));

    /* AND THE FLOOR IT COMPARES AGAINST IS WORKED OUT FROM BOTH DECISIONS.
     *
     * `disposal.trigger_dates_for` takes the cleared set and, since migration
     * 0253, the RECORDED set, and the recorded one carries a default so the one
     * caller with no sentence row in hand keeps working. A caller that HAS a row
     * and leaves the argument off therefore gets no error: it gets a floor
     * derived afresh from the register, over the top of dates an officer had
     * already corrected. Measured on a reopened service request, the two
     * spellings gave 2025-01-01 and 2024-05-05 for the same record, so a decision
     * between those dates was either refused when it should not have been or
     * accepted when it should have been confirmed. There is no observable
     * failure to assert on, which is why this is asserted over the source: the
     * wrong call compiles, runs, and answers with a confident wrong date. */
    const sentencingPath = path.join(__dirname, '..', 'apps', 'api', 'src', 'disposal', 'sentencing.service.ts');
    const sentencingSrc = stripComments(fs.readFileSync(sentencingPath, 'utf8'));
    /* BOUNDED TO THE ONE QUERY, WHICH IS THE WHOLE ACCURACY OF WHAT FOLLOWS.
       See the note on queryAround(): the pattern this replaces spanned seventy
       per cent of the file, so the column assertion below was met by a different
       statement's select list and stayed green with the column deleted from the
       one it is about. */
    const floorQuery = queryAround(sentencingSrc, 'AS class_floor');
    const floorSelect = selectListOf(floorQuery);
    const floorCall = callArgsOf(floorQuery, 'disposal.due_on_multi');
    /* THE COLUMNS THE ROW REALLY CARRIES: the select list with the due_on_multi
       call cut out of it. The call is part of the select list, so leaving it in
       makes "the row carries the column" a restatement of "the call passes the
       column" and the two can never disagree. See withoutCall(). */
    const floorColumns = withoutCall(floorSelect, 'disposal.due_on_multi');
    ok('The one statement that computes class_floor was found, and it is a statement rather than most of a file',
      floorQuery.length > 400 && floorQuery.length < 4000
      && /AS class_floor/.test(floorQuery) && !/\$\$/.test(floorQuery)
      && floorSelect.length > 200 && floorSelect.length < floorQuery.length
      && floorColumns.length > 100 && floorColumns.length < floorSelect.length,
      floorQuery ? `${floorQuery.length} characters of SQL, ${floorSelect.length} of them the select list, `
                 + `${floorColumns.length} of those its own columns`
                 : `no class_floor statement found in ${path.basename(sentencingPath)}`);
    ok('…and the due_on_multi call inside it was found, ended by its own closing bracket',
      floorCall.length > 100 && floorCall.length < 1000 && /disposal\.trigger_dates_for\(/.test(floorCall),
      `${floorCall.length} characters of arguments`);
    ok('The review-decision floor is built from BOTH a cleared leg and a recorded one, not from the register alone',
      /\bs\.trigger_cleared_seqs\b/.test(floorCall) && /\bs\.trigger_recorded_seqs\b/.test(floorCall)
      // …and the row it reads actually carries both columns, rather than the call
      // naming ones THIS query never selected. Asserted over this statement's own
      // select list, which is the only place that can answer it.
      && /\bs\.trigger_cleared_seqs\b/.test(floorColumns) && /\bs\.trigger_recorded_seqs\b/.test(floorColumns),
      floorCall
        ? `passed: ${['cleared', 'recorded'].filter((w) => new RegExp(`\\bs\\.trigger_${w}_seqs\\b`).test(floorCall)).join('+') || 'neither'}`
          + ` · selected: ${['cleared', 'recorded'].filter((w) => new RegExp(`\\bs\\.trigger_${w}_seqs\\b`).test(floorColumns)).join('+') || 'neither'}`
        : 'no class_floor expression found in sentencing.service.ts');
    const accepted = await P(`/api/disposal/review-decision/property.attachment/content/${docRevP}`,
      { dueOn: '2020-01-01', reason: 'Use ceased years ago', confirmShorter: true });
    ok('…and it applies once they do, because that is what the review flag is for',
      accepted.body?.applied === true && isoDate(accepted.body?.sentence?.dueOn) === '2020-01-01',
      isoDate(accepted.body?.sentence?.dueOn));

    /* RESENTENCING CANCELS IT, WITHOUT KNOWING IT EXISTS. A decision about one
     * class's words says nothing about another's, and the override is pinned to
     * the class it was made against precisely so no other code path has to
     * remember that. */
    await P(`/api/disposal/sentence/property.attachment/content/${docRevP}`, { classId: c444.id });
    await P('/api/disposal/recompute', {});
    const movedOff = await sentence(docRevP);
    ok('MOVING THE RECORD ONTO ANOTHER CLASS CANCELS THE DECISION, whatever moved it',
      movedOff.due_on === null && movedOff.due_on_override !== null,
      `due=${isoDate(movedOff.due_on)}, the decision itself is kept as history (${isoDate(movedOff.due_on_override)})`);

    const withdrawn = await P(`/api/disposal/review-decision/property.attachment/content/${docRev}`, { dueOn: null });
    ok('A decision can be withdrawn, and the record goes back to having no due date at all',
      withdrawn.body?.applied === true && withdrawn.body?.sentence?.dueOn === null,
      String(withdrawn.body?.sentence?.dueOn));
    const backOnList = (await G('/api/disposal/review')).body;
    ok('…and back onto the review list, where somebody will look at it again',
      (backOnList?.rows || []).some((r) => r.rowId === docRev && !r.reviewDecisionApplies),
      `${backOnList?.total} record(s) awaiting a person`);

    // =====================================================================
    /* =====================================================================
     * 17b. THE SENTENCE AN EDITOR SHOWS BEFORE IT IS SAVED, AND THE QUEUED PASS
     *
     * Two writes the coverage ratchet found nothing driving. Neither is a
     * write in the ordinary sense, which is exactly why neither was tested and
     * why both matter:
     *
     *   `classes/describe` writes NOTHING. It exists so the class editor does
     *   not compose a retention sentence of its own. A council reads the
     *   sentence on that screen, decides the class is right, and saves it; if
     *   the screen's wording and the database's wording ever diverge, the
     *   council has approved a rule it was shown in different words from the
     *   one it got.
     *
     *   `sentence/bulk` queues the pass instead of running it. The whole
     *   corpus is sentenced by a worker, and the route's job is to say what is
     *   about to happen and not to start a second pass on top of a running one.
     * =================================================================== */
    section('17b. The sentence an editor shows before saving, and the queued pass');
    {
      const described = await P('/api/disposal/classes/describe', {
        disposalAction: 'destroy', retentionYears: 7, requiresReview: false,
        triggers: [{ seq: 1, field: 'created_at', years: 7 }],
      });
      ok('The class editor asks the SERVER what sentence a rule would carry',
        described.status < 300 && typeof described.body === 'object', `status ${described.status}`);
      ok('…and gets back the whole sentence as one phrase, which is what the screen prints',
        typeof described.body?.phrase === 'string' && /7 years/.test(described.body.phrase),
        String(described.body?.phrase || '').slice(0, 90));
      ok('…and a line per leg, each named and worded, so a two-date rule reads as two lines',
        Array.isArray(described.body?.legs) && described.body.legs.length === 1
        && typeof described.body.legs[0].name === 'string'
        && typeof described.body.legs[0].text === 'string',
        JSON.stringify((described.body?.legs || []).map((l) => `${l.name}: ${l.text}`)));
      /* IT WRITES NOTHING. Counted before and after, because "describe" that
         quietly adopted a class would be the worst possible shape for this
         route: a council browsing the editor would acquire rules. */
      const classesBefore = Number((await one(`SELECT count(*)::int AS n FROM disposal.class`)).n);
      await P('/api/disposal/classes/describe', {
        disposalAction: 'destroy', retentionYears: 11, triggers: [{ seq: 1, field: 'created_at', years: 11 }],
      });
      ok('…and it WRITES NOTHING, because describing a rule is not adopting one',
        Number((await one(`SELECT count(*)::int AS n FROM disposal.class`)).n) === classesBefore,
        `${classesBefore} class(es) before and after`);
      const describedReview = await P('/api/disposal/classes/describe', {
        disposalAction: 'retain', requiresReview: true, retentionYears: null, triggers: [],
      });
      ok('A rule that keeps records for ever is described too, rather than refused as incomplete',
        describedReview.status < 300, `status ${describedReview.status}`);

      // ---- THE QUEUED PASS ------------------------------------------------
      const bulk = await P('/api/disposal/sentence/bulk', {});
      ok('The bulk sentencing pass can be started, or says there is nothing to do',
        bulk.status < 300 && typeof bulk.body?.started === 'boolean', JSON.stringify(bulk.body).slice(0, 140));
      ok('…and it SAYS which of the two it is, in a sentence, rather than returning a bare true',
        typeof bulk.body?.message === 'string' && bulk.body.message.length > 20,
        String(bulk.body?.message || '').slice(0, 110));
      ok('…and it counts what is left and what is waiting on a mapping, so the number is visible before the wait',
        typeof bulk.body?.remaining === 'number' && typeof bulk.body?.unmapped === 'number',
        `${bulk.body?.remaining} remaining, ${bulk.body?.unmapped} unmapped`);
      const bulkAgain = await P('/api/disposal/sentence/bulk', {});
      ok('Starting it twice does not start a second pass over the same corpus',
        bulkAgain.status < 300
        && (bulkAgain.body?.started === false || /already running|nothing to do|already/i.test(bulkAgain.body?.message || '')),
        String(bulkAgain.body?.message || '').slice(0, 110));
      /* AND NEITHER IS REACHABLE WITHOUT A SESSION, which is the floor every
         other route in this file is held to in section 18 below. */
      const savedTok = tok; tok = null;
      const anonDescribe = await P('/api/disposal/classes/describe', { disposalAction: 'destroy' });
      const anonBulk = await P('/api/disposal/sentence/bulk', {});
      tok = savedTok;
      ok('Neither route answers a caller with no session',
        [401, 403].includes(anonDescribe.status) && [401, 403].includes(anonBulk.status),
        `${anonDescribe.status} / ${anonBulk.status}`);
    }

    /* =====================================================================
     * 17c. THE FOUR READS NOTHING WAS DRIVING
     *
     * The registers an officer configuring retention actually works from: what
     * a trigger can run from, what is sentenced and waiting for its trigger to
     * happen, how one authority's classes map onto another's, and what is
     * recorded against a single record. All four were reachable and named by
     * nothing.
     * =================================================================== */
    section('17c. The four disposal reads nothing was driving');
    {
      const triggers = await G('/api/disposal/triggers');
      ok('The dates a retention period can run FROM read back as a list',
        triggers.status === 200 && (Array.isArray(triggers.body) ? triggers.body.length : Object.keys(triggers.body || {}).length) > 0,
        JSON.stringify(triggers.body).slice(0, 140));
      ok('…and each one is named in words as well as by column, because that is what the editor shows',
        (Array.isArray(triggers.body) ? triggers.body : []).every((t) => typeof (t.name || t.label) === 'string'),
        JSON.stringify((Array.isArray(triggers.body) ? triggers.body : []).slice(0, 3).map((t) => t.name || t.label)));

      /* WHAT IS WAITING FOR ITS TRIGGER. A sentenced record whose clock has not
         started is the state a records officer has to be able to see: it is
         sentenced, it is not due, and nothing will ever remind them. */
      const awaiting = await G('/api/disposal/awaiting-trigger?limit=5');
      ok('What is sentenced and waiting for its trigger date reads back',
        awaiting.status === 200 && !!awaiting.body,
        JSON.stringify(awaiting.body).slice(0, 140));
      ok('…and it is bounded, so the screen cannot be asked for the whole corpus by accident',
        (Array.isArray(awaiting.body) ? awaiting.body.length : (awaiting.body?.rows || []).length) <= 5,
        String(Array.isArray(awaiting.body) ? awaiting.body.length : (awaiting.body?.rows || []).length));

      /* THE CLASS MAP, which is what a resentencing run is made of: the
         council's own classes against the authority's. */
      const classMap = await G('/api/disposal/class-map');
      ok('The class map reads back, which is what a resentencing run is made of',
        classMap.status === 200 && !!classMap.body, JSON.stringify(classMap.body).slice(0, 120));

      /* WHAT IS RECORDED AGAINST ONE RECORD, for the panel on the record.
         The register is named from the product's own list of registers that
         can be sentenced by outcome, rather than guessed from a table name. */
      const entities = await G('/api/disposal/outcome/entities');
      const firstEntity = (entities.body || [])[0];
      const entityCode = firstEntity?.entityCode || 'service_request';
      const rec = await G(`/api/disposal/outcome/record/${entityCode}/00000000-0000-0000-0000-000000000000`);
      ok('What is recorded against ONE record reads back, for the panel on the record itself',
        [200, 404].includes(rec.status), `${entityCode} → status ${rec.status}`);
      ok('…and the registers that CAN be sentenced by outcome are published, so the panel knows where to ask',
        entities.status === 200 && (entities.body || []).length > 0
        && (entities.body || []).every((e) => typeof e.entityCode === 'string' && typeof e.label === 'string'),
        JSON.stringify((entities.body || []).map((e) => e.entityCode)).slice(0, 110));
      /* A RECORD WITH NOTHING RECORDED AGAINST IT answers with nothing rather
         than inventing a sentence, which is what the panel needs: "not
         sentenced by outcome" is a real state and is different from an error. */
      ok('…and a record with nothing recorded against it answers with nothing, rather than inventing a sentence',
        rec.status !== 200 || !rec.body?.sentence,
        JSON.stringify(rec.body).slice(0, 110));

      const savedT = tok; tok = null;
      const anonReads = [
        await G('/api/disposal/triggers'),
        await G('/api/disposal/awaiting-trigger'),
        await G('/api/disposal/class-map'),
      ];
      tok = savedT;
      ok('None of the three configuration reads answers without a session',
        anonReads.every((r) => [401, 403].includes(r.status)),
        JSON.stringify(anonReads.map((r) => r.status)));
    }

    section('18. NOTHING HERE IS REACHABLE WITHOUT A STAFF PERMISSION');
    // A sentence carries the record's title, which carries a property address by
    // design. No portal route reads disposal.record_sentence and none should.
    // =====================================================================
    const saved = tok; tok = null;
    const anon = await G('/api/disposal/position');
    const anonResentence = await P('/api/disposal/resentence', { fromAuthority: 'ZZOLD', confirmShorter: true });
    tok = saved;
    ok('An unauthenticated caller cannot read the disposal register',
      anon.status === 401 || anon.status === 403, `HTTP ${anon.status}`);
    ok('…and certainly cannot resentence a council\'s records',
      anonResentence.status === 401 || anonResentence.status === 403, `HTTP ${anonResentence.status}`);

    /* A sentence carries the record's TITLE, and a record title carries a property
     * address by design — that is what makes it a usable record. The portal
     * de-identifies a duplicate service request in both directions, and a records
     * title would be a new way around that. Asserted over the source, because a
     * route that starts reading this table looks like a route doing its job. */
    /* COMMENTS OUT, THROUGH THE ONE SHARED LEXER (db/stripcomments.js). This is
       a NEGATIVE — no portal route names these tables — and the paragraph above
       says exactly that, naming them. The same sentence written inside portal/
       itself, which is precisely where somebody would put it, failed a portal
       that is correct when this read the files raw; and a portal that DOES read
       the tables, with the old line commented out above the new one, passed. */
    const portalDir = path.join(__dirname, '..', 'apps', 'api', 'src', 'portal');
    const portalFiles = fs.existsSync(portalDir) ? fs.readdirSync(portalDir).filter((f) => f.endsWith('.ts')) : [];
    const portalCode = portalFiles.map((f) => stripComments(fs.readFileSync(path.join(portalDir, f), 'utf8')));
    const DISPOSAL_TABLES = /record_sentence|disposal\.(class|authority|item|run|hold)\b/;
    const leaks = portalFiles.filter((f, i) => DISPOSAL_TABLES.test(portalCode[i]));
    /* A FLOOR. A scan that read nothing goes green identically to a scan that
       read everything and found nothing, and this one is asserting an ABSENCE. */
    ok('The portal module was really read before anything was concluded from what is absent from it',
      portalFiles.length >= 3 && portalCode.join('').length > 2000,
      `${portalFiles.length} file(s), ${portalCode.join('').length} bytes of code`);
    /* AND A COMPANION. If these tables are ever renamed, the pattern retires
       silently and an empty `leaks` reads exactly like a portal that is clean.
       So the same pattern is held against code that certainly DOES read them. */
    ok('…and the pattern that says so still matches code that does read those tables',
      DISPOSAL_TABLES.test(sentencingSrc), `held against ${path.basename(sentencingPath)}`);
    ok('No resident-portal route reads the sentencing or disposal tables',
      portalFiles.length > 0 && leaks.length === 0, leaks.join(', ') || `${portalFiles.length} portal file(s) checked`);

  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  SENTENCING AND DISPOSAL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Nothing can be destroyed that the council cannot justify destroying.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Disposal self-test could not run:', e.stack || e.message); process.exit(2); });
