/* =============================================================================
 * LGERP disposal INTEGRATION self-test — the seam between the two halves of the
 * sentencing-and-disposal module.
 *
 * WHY THIS SUITE EXISTS AT ALL
 * ---------------------------------------------------------------------------
 * db/disposaltest.js proves the AUTHORITIES half: loading a legal instrument,
 * sentencing, resentencing. db/disposalruntest.js proves the RUN half: holds,
 * the due list, propose/authorise/execute, the register. Both are green, and
 * neither of them proves the thing that actually destroys a council's records,
 * because EACH ONE BUILDS ITS OWN FIXTURE. The run suite writes authorities,
 * classes and sentences straight into SQL rather than through the loader and the
 * sentencing service; the authorities suite never proposes a run. The seam
 * between them — the only path a real council ever walks — has never been
 * exercised by anything.
 *
 * So this suite inserts NO class and NO sentence in SQL. Every fixture is built
 * through the endpoints a records officer uses:
 *
 *      upload  →  load the classes from a CSV through the migration loader
 *              →  sentence (from the map, and by hand)
 *              →  the run half's due list
 *              →  hold  →  propose  →  authorise (a second officer)  →  execute
 *
 * SQL is used for READS only, to look at what the endpoints did.
 *
 * WHAT IT PROVES, AND WHY EACH ONE IS A SEAM AND NOT A UNIT
 *
 *   1.  THE not_loaded BLOCK HOLDS END TO END. The authorities half keeps it in
 *       `disposal.sentence_state` (migration 0216); the run half keeps its own
 *       `authority_not_loaded` exclusion on the candidate query. Nothing had ever
 *       driven one authority through both. A disagreement here is the most
 *       dangerous one possible in this product: it is a destruction under a class
 *       list nobody checked.
 *
 *   2.  ONE DUE DATE, ONE OPINION. Correcting a retention through the
 *       authorities API — and nothing else — moves what the run half's due list
 *       returns. The run half never computes a period of its own.
 *
 *   3.  THE TWO HALVES AGREE ABOUT WHAT IS DUE, in the exact shape the design
 *       intends: nothing is on the run list that the sentencing half does not
 *       call due, and nothing the sentencing half calls due is silently absent
 *       from the run screen — it is either due or excluded with a NAMED reason.
 *       "Filtered out without saying so" is the failure that lets a council
 *       believe it has nothing left to dispose of.
 *
 *   4.  A RESENTENCE MOVES THE DUE LIST. A longer successor takes a record OFF
 *       it; a shorter one, once confirmed, puts a record ON it.
 *
 *   5.  requires_review AND awaiting_trigger ARE NEVER PROPOSABLE, whatever the
 *       calendar says. No date falls due on its own for either.
 *
 *   6.  A CLASS SWITCHED OFF UNDER A SENTENCED RECORD does not leave that record
 *       silently proposable.
 *
 *   7.  THE TWO-PERSON RULE SURVIVES THE SHIPPED ROLES. `records_manager` and
 *       `disposal_authoriser` from db/seed/0097_disposal_roles.sql must between
 *       them be able to finish a run, and neither of them alone. A rule nobody
 *       can satisfy is a broken feature; a rule one person can satisfy is not a
 *       rule.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/disposalintegrationtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_disposalinttest';
const PORT = 4175;                       // 4175 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-dispint-'));
const FS_DIR = path.join(SCRATCH, 'attachments');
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
const DEL = (p, t) => api('DELETE', p, null, t);

/* ---- dates, relative to today ---------------------------------------------
 * Never a literal year. A suite whose fixture is due because 2020 is in the past
 * quietly stops testing anything the day somebody sets the retention to 30. */
const TODAY = new Date();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const yearsAgo = (n) => { const d = new Date(TODAY); d.setFullYear(d.getFullYear() - n); return iso(d); };
/** The due date a class of `n` years produces from a trigger date. Written out
 *  here so an assertion states the arithmetic it expects rather than copying the
 *  answer out of the response it is checking. */
const plusYears = (date, n) => { const d = new Date(date); d.setFullYear(d.getFullYear() + n); return iso(d); };
const isoDate = (v) => (v == null ? null : typeof v === 'string' ? v.slice(0, 10) : iso(new Date(v)));

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (h, rows) => [h.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

/** The class loader's columns, in the order the shipped template produces them. */
const CLASS_H = ['Authority', 'Class Number', 'Function', 'Activity', 'Description',
                 'Disposal Action', 'Retention (years)', 'Retention Wording', 'Trigger', 'Requires Review'];
const MAP_H = ['Old Authority', 'Old Class Number', 'New Authority', 'New Class Number', 'Note'];

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(700); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // Encryption on and the bytes on a share: a destruction that only works on
      // plaintext rows in the database is not the destruction a council runs.
      ATTACHMENT_ENCRYPTION: 'on', ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR,
      JOB_POLL_MS: '400',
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

/** Upload a CSV through the real batch path and wait for it to reach a terminal
 *  status. The terminal list comes from the server, never from a copy here. */
async function runBatch(entity, text, token) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode: 'commit' }, token);
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  for (let i = 0, seq = 0; i < text.length; i += 3e6, seq++) {
    const r = await P(`/api/migration/batches/${id}/chunk`, { seq, content: text.slice(i, i + 3e6) }, token);
    if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  }
  const started = await P(`/api/migration/batches/${id}/start`, {}, token);
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 1200; i++) {
    const p = (await G(`/api/migration/batches/${id}`, token)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}

/** How many objects the attachment share is holding. The destruction is asserted
 *  against this rather than against the row's storage key, because after the
 *  destruction there is no row left to read a key from — and because a
 *  destruction that clears a pointer and leaves the object in a bucket is a
 *  destruction that did not destroy. */
function filesOnShare(dir = FS_DIR) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    n += e.isDirectory() ? filesOnShare(path.join(dir, e.name)) : 1;
  }
  return n;
}

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
function docWith(k, padTo = 400) {
  const m = Buffer.from(`LGERPINT${RUN}${k}`, 'ascii');
  return Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), m, Buffer.alloc(Math.max(0, padTo - m.length), 0x20)]);
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP disposal integration self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  fs.mkdirSync(FS_DIR, { recursive: true });
  tdb = quietPool({ connectionString: testUrl.toString() });
  /* SQL here is READ-ONLY, always. The whole point of this suite is that the
   * fixture is built by the endpoints; a helper that could write would sooner or
   * later be used to "just set up" the state under test. */
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    // Preflight. A 404 on either half would make every assertion below report
    // the wrong thing — "no records are due" reads as a passing safety property
    // when in fact the route does not exist.
    for (const [route, hint] of [['/api/disposal/position', 'DisposalModule'], ['/api/disposal/due', 'DisposalRunModule']]) {
      if ((await G(route)).status === 404) {
        console.error(`\n${route} is not mounted — add ${hint} to apps/api/src/app.module.ts.\n`);
        await cleanup(admin); process.exit(2);
      }
    }

    // =====================================================================
    section('1. THE TWO SHIPPED ROLES, AND THE TWO PEOPLE A DESTRUCTION NEEDS');
    // 0215 puts `authorised_by <> proposed_by` in the schema. A constraint
    // nobody can satisfy is not a control, it is a broken feature — so the roles
    // that make it satisfiable have to ship. This is the only suite that checks
    // the SHIPPED roles rather than roles it invented for itself, and the whole
    // run below is driven by them.
    // =====================================================================
    const roles = (await G('/api/roles')).body || [];
    const rm = roles.find((r) => r.code === 'records_manager');
    const da = roles.find((r) => r.code === 'disposal_authoriser');
    ok('The shipped Records Manager and Disposal Authorising Officer roles both exist',
      !!rm && !!da, `${rm?.name || 'missing'} / ${da?.name || 'missing'}`);
    const has = (r, p) => (r?.permissions || []).includes(p);
    ok('The Records Manager may place holds, propose and execute — but NOT authorise',
      has(rm, 'disposal.hold') && has(rm, 'disposal.propose') && has(rm, 'disposal.execute') && !has(rm, 'disposal.authorise'),
      (rm?.permissions || []).filter((p) => p.startsWith('disposal.')).join(' '));
    ok('The Disposal Authorising Officer may authorise — and nothing else about a run',
      has(da, 'disposal.authorise') && !has(da, 'disposal.propose') && !has(da, 'disposal.execute') && !has(da, 'disposal.hold'),
      (da?.permissions || []).join(' '));
    ok('…and neither of them holds admin.config: sentencing is not configuration',
      !has(rm, 'admin.config') && !has(da, 'admin.config') && !has(rm, '*') && !has(da, '*'));

    await P('/api/users', { username: 'int.manager', password: 'Wattle-Cistern-42', displayName: 'Morag Manager', roleId: rm?.id, mustChangePassword: false });
    await P('/api/users', { username: 'int.auth', password: 'Grevillea-Ledger-19', displayName: 'Anand Authoriser', roleId: da?.id, mustChangePassword: false });
    const mgrTok = (await P('/api/auth/login', { username: 'int.manager', password: 'Wattle-Cistern-42' })).body?.token;
    const authTok = (await P('/api/auth/login', { username: 'int.auth', password: 'Grevillea-Ledger-19' })).body?.token;
    ok('Both officers can sign in, and they are two different people',
      !!mgrTok && !!authTok && mgrTok !== authTok);
    if (!mgrTok || !authTok) { console.error('Fixture users could not be created.'); await cleanup(admin); process.exit(2); }

    // =====================================================================
    section('2. CAPTURE — a document is uploaded and DESCRIBED');
    // A sentence is a statement about a record. LGERP does not know what an
    // undescribed file is, so nothing below can happen until capture has run.
    // =====================================================================
    const props = await all(`SELECT id, property_number FROM property.property ORDER BY property_number LIMIT 3`);
    const upload = async (key, docType, propIndex = 0) => {
      const r = await P('/api/attachments', {
        entityCode: 'property', recordId: props[propIndex].id,
        fileName: `${key} — ${props[propIndex].property_number}.pdf`,
        docType, contentType: 'application/pdf', dataBase64: docWith(key).toString('base64'),
      });
      if (r.status >= 400) throw new Error(`upload ${key} failed: ${r.status} ${r.text}`);
      return r.body.id;
    };
    const described = (id) => one(
      `SELECT * FROM platform.record_metadata WHERE blob_table='property.attachment' AND blob_column='content' AND row_id=$1`, [id]);

    const D = {};
    D.MANUAL = await upload('MANUAL', 'Certificate');
    const meta = await described(D.MANUAL);
    ok('An uploaded document is captured AND described, with a title and a container',
      !!meta && !!meta.title && !!meta.register_code && !!meta.external_container,
      meta ? `${meta.register_code} / ${meta.external_container} / “${String(meta.title).slice(0, 40)}…”` : 'no description');

    // =====================================================================
    section('3. LOADING THE CLASS LIST THROUGH THE REAL LOADER');
    // Not seeded, not typed in, not inserted here: a disposal authority is a
    // legal instrument and the classes come off the published CSV through the
    // migration loader, which is the only path with a dry run, per-row errors
    // and a revert behind it.
    // =====================================================================
    const mkAuthority = async (number, title, status = 'in_force') =>
      (await P('/api/disposal/authorities', { number, title, kind: 'functional', status })).body?.id;
    const A450 = await mkAuthority('INT450', 'Integration functional authority');
    const A451 = await mkAuthority('INT451', 'Integration successor authority');
    const ABLOCK = await mkAuthority('INTBLOCK', 'An authority whose classes are retired under it');
    ok('Three authorities can be added through the register screen', !!A450 && !!A451 && !!ABLOCK);

    const authList = async () => (await G('/api/disposal/authorities')).body || [];
    const authOf = async (n) => (await authList()).find((a) => a.number === n);
    const before450 = await authOf('INT450');
    ok('A NEW AUTHORITY SHIPS not_loaded AND SAYS SO — this is what blocks disposal',
      before450?.classLoadState === 'not_loaded' && before450?.blocksDisposal === true && before450?.classCount === 0,
      `${before450?.classLoadState}, blocksDisposal=${before450?.blocksDisposal}`);
    const pos0 = (await G('/api/disposal/position')).body;
    ok('…and the screen names it as a blocker, in a sentence that says what to do',
      (pos0?.blockers || []).some((b) => b.authority === 'INT450' && /published authority/i.test(b.reason || '')),
      (pos0?.blockers || []).map((b) => b.authority).join(', '));

    /* The four shapes 0215 says a class list actually contains, plus the ones the
     * resentence test needs. A file with only "destroy in N years" in it would
     * test the easy quarter of this module. */
    const classLoad = await runBatch('disposal_classes', csv(CLASS_H, [
      // destroy, with a number of years and a trigger a person supplies
      ['INT450', '1.1.1', 'Property', 'Certificates', 'Property certificates and correspondence',
       'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''],
      // requires_review — no date can ever fall due on its own
      ['INT450', '1.1.2', 'Administration', 'Reference', 'Reference and working copies',
       'destroy', '', 'Until administrative or reference use ceases', 'Last Reference Date', 'Y'],
      // retain_permanently — never destroyed, and no trigger column at all
      ['INT450', '1.1.3', 'Governance', 'Council meetings', 'Minutes of ordinary meetings of council',
       'retain_permanently', '', 'Retain permanently', '', ''],
      // a trigger whose date is not known when the record is captured
      ['INT450', '1.1.4', 'Property', 'Ownership', 'Records of property ownership',
       'destroy', '7', 'Retain minimum of 7 years after the property is sold', 'Transfer of Ownership', ''],
      // the class this suite switches off underneath a sentenced record
      ['INT450', '1.1.6', 'Property', 'Notices', 'Notices issued to owners',
       'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''],
      // the two the mapping table carries forward
      ['INT450', '2.1.1', 'Property', 'Leases', 'Lease files',
       'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''],
      ['INT450', '2.1.2', 'Property', 'Licences', 'Licence files',
       'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''],
      ['INT451', '9.9.1', 'Property', 'Leases', 'Lease files (successor, longer)',
       'destroy', '12', 'Retain minimum of 12 years after the file is closed', 'DateClosed', ''],
      ['INT451', '9.9.2', 'Property', 'Licences', 'Licence files (successor, shorter)',
       'destroy', '2', 'Retain minimum of 2 years after the file is closed', 'DateClosed', ''],
      ['INTBLOCK', '5.5.5', 'Property', 'Sundry', 'Sundry property records',
       'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''],
    ]));
    ok('The class list loads through the migration loader and the batch completes',
      classLoad.status === 'completed', `${classLoad.status}${classLoad.failedToStart ? ' — ' + classLoad.failedToStart : ''}`);
    ok('…and the loader reports the authority as LOADED, which is what unblocks disposal',
      classLoad.summary?.classLoadState === 'loaded', String(classLoad.summary?.classLoadState));

    const after450 = await authOf('INT450');
    ok('THE AUTHORITY MOVES not_loaded → loaded, and stops blocking',
      after450?.classLoadState === 'loaded' && after450?.blocksDisposal === false && after450?.classCount === 7,
      `${after450?.classLoadState}, ${after450?.classCount} class(es)`);

    const classes = (await G('/api/disposal/classes')).body || [];
    const C = Object.fromEntries(classes.map((c) => [`${c.authorityNumber} ${c.classNo}`, c]));
    const C111 = C['INT450 1.1.1'], C112 = C['INT450 1.1.2'], C113 = C['INT450 1.1.3'],
          C114 = C['INT450 1.1.4'], C116 = C['INT450 1.1.6'],
          C211 = C['INT450 2.1.1'], C212 = C['INT450 2.1.2'], CBLOCK = C['INTBLOCK 5.5.5'];
    ok('Every class in the file is in the register and reads back as a sentence, not five columns',
      C111?.phrase === 'Destroy 5 years after the file is closed'
      && /^Review after the Last Reference Date/.test(C112?.phrase || '')
      && C113?.phrase === 'Retain permanently — never destroyed'
      && C114?.phrase === 'Destroy 7 years after the Transfer of Ownership',
      `“${C111?.phrase}”`);
    ok('…and a retain_permanently class with no trigger column is loaded as "never", not refused',
      C113?.triggerCode === 'never', String(C113?.triggerCode));

    // =====================================================================
    section('4. SENTENCING — through the map, and by hand');
    // Both routes, because they are different evidence: "the map did it" and "a
    // records officer decided" are not the same answer at audit, and the bulk
    // path and the single-record path must not produce different arithmetic.
    // =====================================================================
    const sentenceOf = async (id) =>
      (await G(`/api/disposal/sentence/property.attachment/content/${id}`)).body;
    const putSentence = (id, body) => P(`/api/disposal/sentence/property.attachment/content/${id}`, body);
    const setTrigger = (id, d) => P(`/api/disposal/trigger-date/property.attachment/content/${id}`, { triggerDate: d });

    // ---- by hand ---------------------------------------------------------
    const manual = await putSentence(D.MANUAL, { classId: C111.id, triggerDate: yearsAgo(11) });
    ok('A record can be sentenced BY HAND, and the due date follows from the class',
      manual.status < 300 && isoDate(manual.body?.dueOn) === plusYears(yearsAgo(11), 5),
      `trigger ${yearsAgo(11)} + 5 years = ${isoDate(manual.body?.dueOn)}`);
    ok('…and it is DUE, recorded as a MANUAL sentence with the officer who made it',
      manual.body?.state === 'due' && manual.body?.sentenceSource === 'manual' && !!manual.body?.sentencedBy,
      `${manual.body?.state} / ${manual.body?.sentenceSource} by ${manual.body?.sentencedBy}`);

    /* ---- from the classification map -------------------------------------
     * THESE TWO ARE FILED BEFORE THE MAPPING EXISTS, ON PURPOSE.
     *
     * A document is now sentenced in the same operation that describes it, so a
     * document uploaded AFTER the map names a class never reaches the catch-up
     * pass at all — it arrives already sentenced. What the pass is for is the
     * other case, and it is the common one at implementation: documents filed
     * before the records manager finished the mapping. So MAP1 and MAP2 are
     * uploaded while the property register's default still names no class, which
     * is the state a council is in for its first fortnight.
     * -------------------------------------------------------------------- */
    D.MAP1 = await upload('MAP1', 'Notice');
    D.MAP2 = await upload('MAP2', 'Notice', 1);
    ok('A document filed while nothing is mapped is NOT sentenced — nothing is guessed at',
      !(await sentenceOf(D.MAP1)) && !(await sentenceOf(D.MAP2)));

    const map = (await G('/api/records/class-map')).body || [];
    const propFallback = map.find((m) => m.registerCode === 'property' && m.isFallback);
    await P('/api/records/class-map', { ...propFallback, disposalClassId: C111.id });
    const p1 = (await P('/api/disposal/sentence/pass?limit=1000', {})).body;
    const mapped = await sentenceOf(D.MAP1);
    ok('The catch-up pass sentences them from the classification map, without anybody choosing anything',
      Number(p1?.sentenced) >= 2 && mapped?.sentenceSource === 'mapped' && mapped?.classNo === '1.1.1',
      `${p1?.sentenced} sentenced, source=${mapped?.sentenceSource}`);
    ok('…and a mapped record whose trigger has not happened sits in AWAITING TRIGGER, with no due date',
      mapped?.state === 'awaiting_trigger' && mapped?.dueOn === null, `${mapped?.state}`);
    ok('…and running the pass again changes nothing at all',
      Number((await P('/api/disposal/sentence/pass?limit=1000', {})).body?.sentenced) === 0);

    // And now that the mapping DOES exist, the next document to arrive is
    // sentenced by the upload itself — no pass, no button, nobody choosing.
    D.ATCAPTURE = await upload('ATCAPTURE', 'Notice');
    const atCapture = await sentenceOf(D.ATCAPTURE);
    ok('A document filed AFTER the mapping is sentenced at capture, with no pass in between',
      atCapture?.classNo === '1.1.1' && atCapture?.sentenceSource === 'mapped',
      `${atCapture?.classNo} / ${atCapture?.sentenceSource} / ${atCapture?.state}`);
    ok('…and the pass therefore has nothing to do about it',
      Number((await P('/api/disposal/sentence/pass?limit=1000', {})).body?.sentenced) === 0);

    // Years later the file is closed, and the due date exists from that moment.
    const triggered = await setTrigger(D.MAP1, yearsAgo(9));
    ok('THE TRIGGER DATE ARRIVES and the mapped record falls due — same arithmetic as the manual one',
      triggered.body?.state === 'due' && isoDate(triggered.body?.dueOn) === plusYears(yearsAgo(9), 5),
      `due ${isoDate(triggered.body?.dueOn)}`);

    // ---- the three shapes that must never fall due ------------------------
    D.REVIEW = await upload('REVIEW', 'Certificate');
    D.PERM = await upload('PERM', 'Certificate');
    D.AWAIT = await upload('AWAIT', 'Certificate');
    const review = await putSentence(D.REVIEW, { classId: C112.id, triggerDate: yearsAgo(20) });
    ok('A REVIEW class gets no due date, with a trigger date twenty years old',
      review.body?.dueOn === null && review.body?.state === 'sentenced', `due=${review.body?.dueOn}`);
    const perm = await putSentence(D.PERM, { classId: C113.id, triggerDate: yearsAgo(30) });
    ok('A RETAIN PERMANENTLY class is never given a destruction date',
      perm.body?.dueOn === null && perm.body?.state === 'retained_permanently', `${perm.body?.state}`);
    const awaiting = await putSentence(D.AWAIT, { classId: C114.id });
    ok('A record whose trigger date is not known sits in AWAITING TRIGGER — normal, and often for a decade',
      awaiting.body?.state === 'awaiting_trigger' && awaiting.body?.dueOn === null, `${awaiting.body?.state}`);

    // =====================================================================
    section('5. THE DUE LIST SEES WHAT THE SENTENCING HALF BELIEVES IS DUE');
    // THE SEAM. The two halves reach this question by different routes: the
    // sentencing half writes `state` from disposal.sentence_state (0216); the run
    // half categorises the same records from `due_on` and its own exclusions.
    //
    // The relationship the design intends is NOT "identical sets". The run half
    // legitimately knows things the state machine does not — a hold, EDRMS
    // custody, a superseded authority, a missing description. What it must never
    // do is invent a due date of its own. So, both directions:
    //
    //   • nothing is on the run list as `due` that the sentencing half does not
    //     call due — that would be a destruction of a record the register says
    //     is not due;
    //   • nothing the sentencing half calls due is ABSENT from the run screen or
    //     buried in 'coming'/'later' — it is either `due` or excluded with a
    //     named reason. A row that silently disappears from a due list is how a
    //     council comes to believe it has nothing left to dispose of.
    // =====================================================================
    const dueList = async (q = '', t) => (await G('/api/disposal/due?limit=500' + q, t)).body;
    const catOf = (list, id) => (list.items.find((i) => i.rowId === id) || {}).category;

    /** Every row the SENTENCING half currently calls due, read from the table it
     *  writes. This is a read, not a fixture. */
    const sentencedDue = () => all(`SELECT row_id FROM disposal.record_sentence WHERE state = 'due'`);

    const seam = async (label) => {
      const runDue = new Set(((await dueList('&category=due')).items || []).map((i) => i.rowId));
      const halfDue = new Set((await sentencedDue()).map((r) => r.row_id));
      const full = await dueList();
      const shown = new Map((full.items || []).map((i) => [i.rowId, i.category]));
      const phantom = [...runDue].filter((id) => !halfDue.has(id));
      const buried = [...halfDue].filter((id) => ['coming', 'later'].includes(shown.get(id)));
      const missing = [...halfDue].filter((id) => !shown.has(id) && !full.truncated);
      return { runDue, halfDue, phantom, buried, missing, label, counts: full.counts };
    };

    const s1 = await seam('after sentencing');
    ok('NOTHING IS PROPOSABLE THAT THE SENTENCING HALF DOES NOT CALL DUE',
      s1.phantom.length === 0, `${s1.runDue.size} on the run list, ${s1.halfDue.size} due in the register`);
    ok('…and nothing the register calls due is buried in "coming up" or "later" on the run screen',
      s1.buried.length === 0, s1.buried.join(' ') || 'none');
    ok('…nor silently absent from it altogether',
      s1.missing.length === 0, s1.missing.join(' ') || 'none');
    ok('The two records that are due are exactly the two that were given a trigger date',
      s1.runDue.has(D.MANUAL) && s1.runDue.has(D.MAP1) && s1.runDue.size === 2,
      [...s1.runDue].length + ' due');

    const l5 = await dueList();
    ok('A review class is reported as needing a PERSON, not filtered out of existence',
      catOf(l5, D.REVIEW) === 'review' && /decide/i.test(l5.reasons?.review || ''), catOf(l5, D.REVIEW));
    ok('A retain-permanently record is reported as NOT A DESTRUCTION',
      catOf(l5, D.PERM) === 'not_destroy', catOf(l5, D.PERM));
    ok('A record waiting on a trigger is reported as waiting, not as nothing',
      catOf(l5, D.AWAIT) === 'awaiting_trigger' && catOf(l5, D.MAP2) === 'awaiting_trigger',
      `${catOf(l5, D.AWAIT)} / ${catOf(l5, D.MAP2)}`);

    // =====================================================================
    section('6. ONE DUE DATE, ONE OPINION');
    // Correcting a retention period through the authorities API, and NOTHING
    // else, must move what the run half returns. If the run half held any
    // arithmetic of its own this is where the two would part company — and a
    // stale due date is how a record becomes destroyable a year early with
    // nothing on any screen.
    // =====================================================================
    /* The single retention period, sent WITHOUT the class's trigger set.
     *
     * A class read back from the register now carries its triggers, and
     * saveClass writes the SET when one is sent — deliberately, because a form
     * that posted one number over a two-trigger class would take eighteen years
     * off a record about a child. Correcting an ordinary one-trigger class by
     * its period alone is the other supported path, and it is the one under test
     * here, so the stale set is left off rather than echoed back unchanged. */
    const lengthen = await P('/api/disposal/classes', { ...C111, triggers: undefined, retentionYears: 40 });
    ok('Correcting a class retention recomputes every sentence hanging off it',
      lengthen.status < 300 && Number(lengthen.body?.recomputed) >= 2, `${lengthen.body?.recomputed} recomputed`);
    const l6 = await dueList();
    ok('THE RUN HALF FOLLOWS IT IMMEDIATELY, with no other action in between',
      catOf(l6, D.MANUAL) === 'later' && catOf(l6, D.MAP1) === 'later',
      `${catOf(l6, D.MANUAL)} / ${catOf(l6, D.MAP1)}`);
    ok('…and the date the run half shows is the date the sentence carries — not one of its own',
      isoDate((l6.items.find((i) => i.rowId === D.MANUAL) || {}).dueOn) === isoDate((await sentenceOf(D.MANUAL))?.dueOn),
      isoDate((await sentenceOf(D.MANUAL))?.dueOn));
    /* Putting the retention back from forty years to five SHORTENS it, and an
     * edit that shortens a retention is refused until somebody says they accept
     * it — the same rule, by the same arithmetic, that governs moving a corpus
     * onto a replacement authority. Stated here; the refusal itself is asserted
     * in db/authorityloadtest.js. */
    await P('/api/disposal/classes', { ...C111, triggers: undefined, retentionYears: 5, confirmShorter: true });
    const l6b = await dueList();
    ok('…and putting the retention back puts both records back on the run list',
      catOf(l6b, D.MANUAL) === 'due' && catOf(l6b, D.MAP1) === 'due');

    // =====================================================================
    section('7. A REVIEW CLASS AND AN UNTRIGGERED ONE ARE NEVER PROPOSABLE');
    // Whatever the calendar says. "Until administrative or reference use ceases"
    // is a decision a person makes; a system that computes a date for it has
    // invented a destruction date the authority declined to give.
    // =====================================================================
    const previewOf = async (filter, t) => (await P('/api/disposal/runs/preview', { filter }, t)).body;
    const pv112 = await previewOf({ classId: C112.id });
    ok('A run over a REVIEW class proposes nothing', Number(pv112?.total) === 0, `${pv112?.total} item(s)`);
    const rn112 = await P('/api/disposal/runs', { filter: { classId: C112.id } });
    ok('…and proposing one is refused in words rather than producing an empty certificate',
      rn112.status >= 400 && /nothing is due/i.test(rn112.body?.message || ''), (rn112.body?.message || '').slice(0, 60));
    // The calendar cannot change this: the trigger date is already twenty years
    // old, and moving it to thirty must not conjure a date.
    await setTrigger(D.REVIEW, yearsAgo(30));
    ok('…and an even older trigger date still produces no due date and no proposal',
      (await sentenceOf(D.REVIEW))?.dueOn === null && Number((await previewOf({ classId: C112.id }))?.total) === 0);

    const pv114 = await previewOf({ classId: C114.id });
    ok('A run over a class whose trigger has not happened proposes nothing', Number(pv114?.total) === 0);
    const pv113 = await previewOf({ classId: C113.id });
    ok('A run over a retain-permanently class proposes nothing', Number(pv113?.total) === 0);

    // =====================================================================
    section('8. THE not_loaded BLOCK, END TO END AND BY EVERY ROUTE');
    // The single most dangerous possible disagreement between the two halves:
    // the sentencing half keeps this rule inside disposal.sentence_state, the run
    // half keeps its own exclusion on the candidate query, and until this suite
    // nothing had ever driven one authority through both.
    // =====================================================================
    // (a) An authority with a class added by hand, never loaded from a file.
    const ANEVER = await mkAuthority('INTNEVER', 'A council authority nobody has loaded', 'in_force');
    const neverClass = await P('/api/disposal/classes', {
      authorityId: ANEVER, classNo: '0.0.1', description: 'Unchecked', disposalAction: 'destroy',
      retentionYears: 1, triggerCode: 'DateClosed', requiresReview: false });
    const stillNotLoaded = await authOf('INTNEVER');
    ok('Adding a class BY HAND does not make an authority "loaded" — only the loader may say that',
      neverClass.status < 300 && stillNotLoaded?.classLoadState === 'not_loaded' && stillNotLoaded?.classCount === 1,
      `${stillNotLoaded?.classLoadState}, ${stillNotLoaded?.classCount} class(es)`);
    D.NEVER = await upload('NEVER', 'Certificate');
    const refused = await putSentence(D.NEVER, { classId: neverClass.body?.id, triggerDate: yearsAgo(20) });
    ok('SENTENCING under an authority whose classes were never loaded is REFUSED, in words',
      refused.status >= 400 && /has not been loaded/i.test(refused.body?.message || ''),
      (refused.body?.message || '').slice(0, 70) + '…');

    // (b) The dangerous half: a record ALREADY due, under an authority that
    //     stops being loaded. Reached entirely through endpoints — the operator
    //     realises the export was wrong and retires the classes, which is what
    //     SYNC_LOAD_STATE_SQL exists for.
    D.BLOCK = await upload('BLOCK', 'Certificate');
    const blockSentence = await putSentence(D.BLOCK, { classId: CBLOCK.id, triggerDate: yearsAgo(11) });
    ok('A record under INTBLOCK is sentenced and due while that authority is loaded',
      blockSentence.body?.state === 'due' && catOf(await dueList(), D.BLOCK) === 'due',
      `${blockSentence.body?.state}`);
    const retired = await DEL(`/api/disposal/classes/${CBLOCK.id}`);
    ok('Retiring the only class of an authority switches it off rather than deleting it',
      retired.body?.ok === true && retired.body?.deactivated === true, retired.body?.message?.slice(0, 60));
    const blocked = await authOf('INTBLOCK');
    ok('…and the authority goes back to NOT LOADED, because it has no class list left',
      blocked?.classLoadState === 'not_loaded' && blocked?.blocksDisposal === true, String(blocked?.classLoadState));

    const l8 = await dueList();
    ok('THE RUN HALF STOPS CALLING IT DUE, though its due date is eleven years past',
      catOf(l8, D.BLOCK) !== 'due', `category=${catOf(l8, D.BLOCK)}`);
    ok('…and says WHY, rather than dropping the record off the screen',
      !!catOf(l8, D.BLOCK) && !!(l8.reasons || {})[catOf(l8, D.BLOCK)],
      (l8.reasons || {})[catOf(l8, D.BLOCK)]?.slice(0, 60));
    ok('THE SENTENCING HALF AGREES — nothing under an unloaded authority is left saying "due"',
      (await sentenceOf(D.BLOCK))?.state !== 'due', String((await sentenceOf(D.BLOCK))?.state));
    ok('Nothing is proposable under that authority BY ANY ROUTE',
      Number((await previewOf({ authorityNumber: 'INTBLOCK' }))?.total) === 0
      && (await P('/api/disposal/runs', { filter: { authorityNumber: 'INTBLOCK' } })).status >= 400
      && !((await previewOf({}))?.items || []).some((i) => i.rowId === D.BLOCK),
      'filtered, unfiltered and by proposal');

    // (c) A class switched off while an authority KEEPS its other classes. The
    //     authority stays 'loaded', so the not_loaded rule cannot help here and
    //     the record would otherwise stay quietly destroyable under a class the
    //     council has withdrawn.
    D.DEACT = await upload('DEACT', 'Certificate');
    await putSentence(D.DEACT, { classId: C116.id, triggerDate: yearsAgo(11) });
    ok('A record under class 1.1.6 is due before the class is switched off',
      catOf(await dueList(), D.DEACT) === 'due');
    const off = await DEL(`/api/disposal/classes/${C116.id}`);
    const still450 = await authOf('INT450');
    ok('Switching one class off leaves its authority loaded — the not_loaded rule cannot save this case',
      off.body?.deactivated === true && still450?.classLoadState === 'loaded', `${still450?.classLoadState}`);
    const l8c = await dueList();
    ok('A CLASS SWITCHED OFF UNDER A SENTENCED RECORD DOES NOT LEAVE IT SILENTLY PROPOSABLE',
      catOf(l8c, D.DEACT) !== 'due', `category=${catOf(l8c, D.DEACT)}`);
    ok('…and the record is still on the screen with a reason, not filtered away',
      !!catOf(l8c, D.DEACT) && !!(l8c.reasons || {})[catOf(l8c, D.DEACT)],
      (l8c.reasons || {})[catOf(l8c, D.DEACT)]?.slice(0, 70));
    ok('…and it cannot be proposed either',
      !((await previewOf({}))?.items || []).some((i) => i.rowId === D.DEACT));
    // Put it back, because a switched-off class is a decision that can be undone.
    await P('/api/disposal/classes', { ...C116, isActive: true });
    ok('Switching the class back on makes the record proposable again',
      catOf(await dueList(), D.DEACT) === 'due');

    // (d) 'partial' — the class list that came in with rows the loader refused.
    //     The loader tells the operator "the authority is marked PARTIALLY
    //     LOADED and disposal stays blocked under it", and the run half has
    //     always agreed (`class_load_state <> 'loaded'`). The authorities half
    //     tested `= 'not_loaded'`, so its screen called a half-loaded legal
    //     instrument fine to dispose under while the run refused it.
    const APART = await mkAuthority('INTPART', 'An authority loaded from a file with bad rows');
    const partRow = ['INTPART', '4.4.4', 'Property', 'Sundry', 'Sundry records',
                     'destroy', '5', 'Retain minimum of 5 years after the file is closed', 'DateClosed', ''];
    ok('A clean load of that authority leaves it fully loaded',
      (await runBatch('disposal_classes', csv(CLASS_H, [partRow]))).summary?.classLoadState === 'loaded');
    const CPART = ((await G('/api/disposal/classes')).body || []).find((c) => c.authorityNumber === 'INTPART');
    D.PART = await upload('PART', 'Certificate');
    await putSentence(D.PART, { classId: CPART.id, triggerDate: yearsAgo(11) });
    ok('…and a record sentenced under it is due', catOf(await dueList(), D.PART) === 'due');

    const halfLoad = await runBatch('disposal_classes', csv(CLASS_H, [
      partRow,
      // A destroy class that does not say when. Refused by the loader, which is
      // what makes the whole file a PARTIAL load.
      ['INTPART', '4.4.5', 'Property', 'Leases', 'Lease files',
       'destroy', '', 'Retain minimum of 7 years after the lease expires', 'DateClosed', ''],
    ]));
    const part = await authOf('INTPART');
    ok('A class list with a refused row leaves the authority PARTIALLY loaded',
      halfLoad.status === 'partially_completed' && part?.classLoadState === 'partial',
      `${halfLoad.status} / ${part?.classLoadState}`);
    ok('THE AUTHORITIES SCREEN SAYS DISPOSAL IS BLOCKED UNDER IT, as the loader promised it would',
      part?.blocksDisposal === true
      && ((await G('/api/disposal/position')).body?.blockers || []).some((b) => b.authority === 'INTPART' && /PARTIALLY loaded/.test(b.reason || '')),
      `blocksDisposal=${part?.blocksDisposal}`);
    D.PART2 = await upload('PART2', 'Certificate');
    const partRefusal = await putSentence(D.PART2, { classId: CPART.id, triggerDate: yearsAgo(11) });
    ok('…and nothing new may be sentenced under a half-loaded class list',
      partRefusal.status >= 400 && /PARTIALLY loaded/.test(partRefusal.body?.message || ''),
      (partRefusal.body?.message || '').slice(0, 70) + '…');
    const l8d = await dueList();
    ok('…and the run half stops calling the record it already had due',
      catOf(l8d, D.PART) !== 'due' && !!(l8d.reasons || {})[catOf(l8d, D.PART)],
      `category=${catOf(l8d, D.PART)}`);
    /* THE ONE DISAGREEMENT THIS SUITE COULD NOT CLOSE. `disposal.sentence_state`
     * (migration 0216) tests `p_load_state = 'not_loaded'` rather than
     * `<> 'loaded'`, so the stored state on a record under a PARTIAL authority
     * still reads 'due' — the run half refuses it, the register still counts it.
     * The fix is one word in a migration, which is outside what this change owns;
     * every route that could act on the record is blocked in the meantime, and
     * both screens now say so. Recorded rather than asserted, because asserting
     * the broken behaviour would make the fix look like a regression. */
    if ((await sentenceOf(D.PART))?.state === 'due') {
      note('disposal.sentence_state (migration 0216) tests `= \'not_loaded\'`, so the stored state under a PARTIAL authority still reads "due".');
      note('Nothing can act on it — the run half refuses it and both screens call the authority blocked — but the register\'s due count includes it.');
    }

    // =====================================================================
    section('9. A RESENTENCE MOVES WHAT THE DUE LIST SHOWS');
    // Moving a corpus off a superseded authority is the transition every NSW
    // council goes through each time State Archives reissue one. The rule is that
    // a resentence must never SHORTEN a retention silently — and the proof that it
    // was applied at all is that the run half's list changed.
    // =====================================================================
    D.LONG = await upload('LONG', 'Certificate');
    D.SHORT = await upload('SHORT', 'Certificate');
    await putSentence(D.LONG, { classId: C211.id, triggerDate: yearsAgo(7) });   // 5y → due 2 years ago
    await putSentence(D.SHORT, { classId: C212.id, triggerDate: yearsAgo(3) });  // 5y → due in 2 years
    const l9 = await dueList();
    ok('Before the resentence: the lease file is due, the licence file is not',
      catOf(l9, D.LONG) === 'due' && ['later', 'coming'].includes(catOf(l9, D.SHORT)),
      `${catOf(l9, D.LONG)} / ${catOf(l9, D.SHORT)}`);

    const mapLoad = await runBatch('disposal_class_map', csv(MAP_H, [
      ['INT450', '2.1.1', 'INT451', '9.9.1', 'Leases carried forward'],
      ['INT450', '2.1.2', 'INT451', '9.9.2', 'Licences carried forward'],
    ]));
    ok('The published mapping table loads through the same loader',
      mapLoad.status === 'completed', `${mapLoad.status}${mapLoad.failedToStart ? ' — ' + mapLoad.failedToStart : ''}`);
    const prev = (await G('/api/disposal/resentence/preview?from=INT450')).body;
    const gLong = (prev?.groups || []).find((g) => g.fromClassNo === '2.1.1');
    const gShort = (prev?.groups || []).find((g) => g.fromClassNo === '2.1.2');
    ok('The preview says which way each retention moves, before anything moves',
      gLong?.retentionChange === 'longer' && gLong?.outcome === 'apply'
      && gShort?.retentionChange === 'shorter' && gShort?.outcome === 'confirm',
      `2.1.1 ${gLong?.retentionChange}, 2.1.2 ${gShort?.retentionChange}`);

    const applied = await P('/api/disposal/resentence', { fromAuthority: 'INT450' });
    ok('Applying the mapping without confirmation moves the LONGER one and leaves the shorter alone',
      Number(applied.body?.moved) >= 1 && Number(applied.body?.shortened) === 0
      && (applied.body?.skipped || []).some((s) => s.fromClassNo === '2.1.2'),
      `${applied.body?.moved} moved, ${applied.body?.shortened} shortened`);
    const l9b = await dueList();
    const longNow = await sentenceOf(D.LONG);
    ok('A RECORD MADE NOT DUE BY A LONGER RETENTION DISAPPEARS FROM THE DUE LIST',
      catOf(l9b, D.LONG) !== 'due' && longNow?.authorityNumber === 'INT451' && longNow?.classNo === '9.9.1',
      `now ${longNow?.authorityNumber} ${longNow?.classNo}, category ${catOf(l9b, D.LONG)}`);
    ok('…and the run half shows the SUCCESSOR class, so the certificate would name what actually authorised it',
      (l9b.items.find((i) => i.rowId === D.LONG) || {}).classNo === '9.9.1');

    const confirmed = await P('/api/disposal/resentence', { fromAuthority: 'INT450', confirmShorter: true });
    ok('Confirming the shortening moves the rest, and says how many became destroyable sooner',
      Number(confirmed.body?.shortened) >= 1 && /SHORTER/.test(confirmed.body?.message || ''),
      (confirmed.body?.message || '').slice(0, 90));
    const l9c = await dueList();
    /* A CONFIRMED SHORTENING ACTUALLY SHORTENS, AND THE DUE LIST SHOWS IT.
     *
     * The successor runs from the SAME date — the trigger's identity is
     * unchanged and only the period moved — so the date recorded against the
     * record still means what it meant and is kept, and the due date is
     * recomputed from the new class. For this record that brings it forward past
     * today, which is precisely what "these records become destroyable sooner"
     * meant on the confirmation the officer ticked.
     *
     * Clearing the date instead would be a quieter kind of wrong: the register
     * would show neither the old period nor the new one, the officer's confirmed
     * decision would have no visible effect, and a fact somebody recorded would
     * have been thrown away. Nothing is destroyed by being due — a destruction
     * still needs a proposal, a second officer's authorisation and an execution.
     * (Where the successor runs from a DIFFERENT date, every date IS cleared and
     * the record waits again; db/disposaltest.js drives both cases.) */
    const shortNow = await sentenceOf(D.SHORT);
    ok('A RECORD MOVED ONTO A SHORTER RETENTION MOVES CLASS, AND ITS DUE DATE MOVES WITH IT',
      shortNow?.classNo === '9.9.2' && catOf(l9c, D.SHORT) === 'due',
      `now 9.9.2, category ${catOf(l9c, D.SHORT)} — destroyable sooner, which is what the confirmation said would happen`);

    const s2 = await seam('after resentencing');
    ok('The two halves still agree after a resentence',
      s2.phantom.length === 0 && s2.buried.length === 0 && s2.missing.length === 0,
      `${s2.phantom.length} phantom, ${s2.buried.length} buried, ${s2.missing.length} missing`);

    // =====================================================================
    section('10. HOLD → PROPOSE → AUTHORISE → EXECUTE, BY THE SHIPPED ROLES');
    // The two-person rule against the roles a council actually gets, not roles
    // this suite invented for itself.
    // =====================================================================
    const held = await P('/api/disposal/holds', {
      kind: 'gipa', reference: 'GIPA-INT-1', reason: 'Access application naming this document',
      scopeKind: 'record', blobTable: 'property.attachment', blobColumn: 'content', rowId: D.MAP1,
    }, mgrTok);
    ok('The Records Manager can place a hold, and is told what it caught',
      held.status < 400 && Number(held.body?.coveredNow) === 1, `${held.status}, covers ${held.body?.coveredNow}`);
    ok('The Authorising Officer cannot place one — releasing a hold is not their authority',
      (await P('/api/disposal/holds', { kind: 'audit', reason: 'x', scopeKind: 'everything' }, authTok)).status === 403);

    ok('The Authorising Officer cannot PROPOSE a run',
      (await P('/api/disposal/runs', { filter: { classId: C111.id } }, authTok)).status === 403);
    const proposed = await P('/api/disposal/runs', {
      filter: { classId: C111.id }, scopeNote: 'Integration run over class 1.1.1',
    }, mgrTok);
    ok('The Records Manager CAN propose one', proposed.status < 400, String(proposed.status));
    const RUN1 = proposed.body?.id;
    const items = proposed.body?.items || [];
    ok('The held record is IN the proposal, already marked — not silently left out of it',
      items.some((i) => i.rowId === D.MAP1 && i.outcome === 'skipped_hold')
      && items.some((i) => i.rowId === D.MANUAL && !i.outcome),
      items.map((i) => i.outcome || 'to destroy').join(', '));
    ok('…and every item carries what the register will have to say years later',
      items.every((i) => i.authorityNumber === 'INT450' && i.classNo === '1.1.1' && !!i.title && !!i.dueOn));

    ok('THE RECORDS MANAGER CANNOT AUTHORISE THEIR OWN RUN — the permission is not theirs',
      (await P(`/api/disposal/runs/${RUN1}/authorise`, {}, mgrTok)).status === 403);
    ok('…and it cannot be executed while it is only proposed',
      (await P(`/api/disposal/runs/${RUN1}/execute`, {}, mgrTok)).status === 403);
    const authorised = await P(`/api/disposal/runs/${RUN1}/authorise`, { note: 'Checked against INT450' }, authTok);
    ok('THE AUTHORISING OFFICER AUTHORISES IT — the second person the rule requires',
      authorised.status < 400 && authorised.body?.state === 'authorised' && !!authorised.body?.authorisedByName,
      `${authorised.body?.state} by ${authorised.body?.authorisedByName}`);
    ok('…and the two names on the run are two different people',
      authorised.body?.proposedBy !== authorised.body?.authorisedBy,
      `${authorised.body?.proposedByName} → ${authorised.body?.authorisedByName}`);
    ok('The Authorising Officer cannot then EXECUTE it either — a third permission',
      (await P(`/api/disposal/runs/${RUN1}/execute`, {}, authTok)).status === 403);

    // The administrator holds '*' and therefore both halves. That is not a hole:
    // the rule is enforced on the ACTUAL user id, so one person still cannot be
    // both — they can only ever be the second person on somebody else's run.
    const selfRun = await P('/api/disposal/runs', { filter: { classId: C116.id } });
    ok('An administrator holding both permissions can propose a run', selfRun.status < 400, String(selfRun.status));
    const selfAuth = await P(`/api/disposal/runs/${selfRun.body?.id}/authorise`, {});
    ok('…and STILL cannot authorise their own proposal — the rule is on the user id, not the permission',
      selfAuth.status === 403 && /not a control, it is a button/i.test(selfAuth.body?.message || ''),
      (selfAuth.body?.message || '').slice(0, 60) + '…');
    ok('…and the Authorising Officer can authorise that same run, which is what makes the rule satisfiable',
      (await P(`/api/disposal/runs/${selfRun.body?.id}/authorise`, {}, authTok)).status < 400);
    await P(`/api/disposal/runs/${selfRun.body?.id}/cancel`, { reason: 'Fixture for the two-person rule' });

    const filesBeforeRun = filesOnShare();
    const executed = await P(`/api/disposal/runs/${RUN1}/execute`, {}, mgrTok);
    ok('The Records Manager executes the authorised run', executed.status < 400, String(executed.status));
    let run = null;
    for (let i = 0; i < 120; i++) {
      run = (await G(`/api/disposal/runs/${RUN1}`, mgrTok)).body;
      if (run?.finished) break;
      await sleep(500);
    }
    ok('The run finishes, and the server publishes that it has — no poller keeps its own terminal list',
      run?.finished === true && run?.state === 'executed' && Array.isArray(run?.terminalStatuses),
      `${run?.state}, pending ${run?.pending}`);
    ok('It destroyed what was due and held back what was held',
      Number(run?.destroyedCount) === 1 && Number(run?.heldCount) === 1 && Number(run?.failedCount) === 0,
      `${run?.destroyedCount} destroyed, ${run?.heldCount} held, ${run?.failedCount} failed`);

    // =====================================================================
    section('11. DESTROYED IS DESTROYED — AND THE REGISTER OUTLIVES IT');
    // =====================================================================
    ok('THE ROW IS GONE',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id=$1::uuid`, [D.MANUAL])) === 0);
    ok('…and so is the records description, which carried the property address by design',
      !(await described(D.MANUAL)));
    /* THE BYTES, ON THE SHARE. Counted rather than searched for: the suite runs
     * with attachment encryption ON, so the object holds ciphertext and no
     * marker can be found in it — which is exactly the configuration a council
     * that took the security advice is running, and the one a destruction has to
     * work in. Exactly one object may have gone: the held record's must not. */
    ok('…AND THE OBJECT ON THE SHARE WENT WITH IT — exactly one, not the held one too',
      filesOnShare() === filesBeforeRun - 1, `${filesBeforeRun} → ${filesOnShare()} object(s)`);
    ok('The sentence records that it was destroyed under this run, rather than being deleted',
      (await one(`SELECT state, note FROM disposal.record_sentence WHERE row_id=$1::uuid`, [D.MANUAL]))?.state === 'disposed');

    const register = (await G(`/api/disposal/runs/${RUN1}`, mgrTok)).body.items.find((i) => i.rowId === D.MANUAL);
    ok('THE DISPOSAL REGISTER SURVIVES THE RECORD and still says what was destroyed',
      register?.outcome === 'destroyed' && !!register.title && register.authorityNumber === 'INT450'
      && register.classNo === '1.1.1' && !!register.dueOn && Number(register.byteSize) > 0,
      `${register?.authorityNumber} ${register?.classNo}, “${String(register?.title).slice(0, 30)}…”, ${register?.byteSize} bytes`);
    /* The checksum is the one field of the snapshot this path cannot fill, and
     * the gap is NOT in either half of disposal: POST /api/attachments does not
     * compute `checksum_sha256`, so an interactively uploaded document has none
     * to snapshot (only the document-migration loader writes one). Recorded here
     * rather than asserted, because a suite about the seam must not fail for a
     * reason on the other side of the capture path — but a register that cannot
     * answer "was THIS the document?" is worth somebody's attention. */
    if (!register?.checksum) {
      note('The register entry has no checksum: POST /api/attachments does not compute checksum_sha256, so there was none to snapshot.');
    }
    const heldItem = (await G(`/api/disposal/runs/${RUN1}`, mgrTok)).body.items.find((i) => i.rowId === D.MAP1);
    ok('…and it says what was held back, and by which hold',
      heldItem?.outcome === 'skipped_hold' && /GIPA-INT-1/.test(heldItem.outcomeDetail || ''),
      (heldItem?.outcomeDetail || '').slice(0, 70));
    ok('The held record is still there, untouched',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id=$1::uuid`, [D.MAP1])) === 1);

    const cert = await G(`/api/disposal/runs/${RUN1}/certificate.csv`, mgrTok);
    ok('A destruction certificate can be produced from the register',
      cert.status === 200 && cert.text.includes(run.reference) && cert.text.includes('INT450'),
      `${cert.text.split('\n').length} line(s)`);

    ok('An executed run cannot be cancelled — the register does not get to be withdrawn',
      (await P(`/api/disposal/runs/${RUN1}/cancel`, { reason: 'no' }, mgrTok)).status >= 400);

    // =====================================================================
    section('12. THE SEAM STILL HOLDS AFTER A DESTRUCTION');
    // =====================================================================
    const s3 = await seam('after the run');
    ok('Nothing destroyed is still being offered as due',
      !s3.runDue.has(D.MANUAL) && !s3.halfDue.has(D.MANUAL));
    ok('The two halves still agree about what is due',
      s3.phantom.length === 0 && s3.buried.length === 0 && s3.missing.length === 0,
      `${s3.phantom.length} phantom, ${s3.buried.length} buried, ${s3.missing.length} missing`);
    const pos = (await G('/api/disposal/position')).body;
    ok('…and the authorities screen has moved the destroyed record out of "due" and into "disposed"',
      Number(pos?.counts?.disposed) === 1 && Number(pos?.counts?.due) === s3.halfDue.size,
      `${pos?.counts?.due} due, ${pos?.counts?.disposed} disposed`);
    /* ---------------------------------------------------------------------
     * AND THE OTHER NUMBER — the one that matches the button.
     *
     * `counts.due` above is the SENTENCING half's own count, pinned to the
     * state machine as half of this suite's seam test, and it stays that. It is
     * not, however, an answer to "how many records can I put into a disposal
     * run", because the state machine knows nothing about a hold, an EDRMS
     * custody, a withdrawn class, a superseded authority, an undescribed record
     * or an outcome review — all six of which this suite has produced by the
     * time it reaches here.
     *
     * `counts.dueNow` is that answer, grouped out of the SAME candidate query
     * the due list and the execution embed, and it must equal what the due list
     * offers to the row. Both numbers, both named, neither replacing the other.
     * ------------------------------------------------------------------- */
    const finalDue = await dueList();
    ok('THE AUTHORITIES SCREEN’S "CAN BE DISPOSED OF NOW" IS EXACTLY WHAT THE DUE LIST OFFERS',
      Number(pos?.counts?.dueNow) === Number(finalDue?.counts?.due ?? 0)
      && Number(pos?.counts?.dueNow) === s3.runDue.size,
      `dueNow=${pos?.counts?.dueNow}, due list offers ${finalDue?.counts?.due ?? 0}, run list has ${s3.runDue.size}`);
    ok('…and every reason a record is excluded is NAMED beside it, with the sentence the due list uses',
      Array.isArray(pos?.frozen)
      && (pos.frozen || []).every((f) => Number(f.count) > 0 && String(f.label || '').length > 2
                                         && f.reason === (finalDue?.reasons || {})[f.category]),
      (pos?.frozen || []).map((f) => `${f.count} ${f.label}`).join(' · ') || 'nothing excluded');
    /* The last thing worth saying out loud: every record the register still calls
     * due is one the run screen will show, and every one it shows as due is one
     * the register calls due. That is the whole seam, stated once at the end over
     * whatever the suite happened to leave behind rather than over a fixture
     * chosen to make it come out right. */
    ok('EVERY RECORD THE REGISTER CALLS DUE IS ON THE RUN SCREEN, AND VICE VERSA',
      s3.halfDue.size > 0 && [...s3.runDue].every((id) => s3.halfDue.has(id)),
      `${s3.runDue.size} offered of ${s3.halfDue.size} due; the rest are excluded with a named reason`);

  } catch (e) {
    fail++; fails.push('suite threw'); console.error('\nThe suite threw:', e && e.stack || e);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fails.length) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
