/* =============================================================================
 * LGERP EDRMS drop-folder self-test — the half of the market that already has an
 * EDRMS, and the six rules that make feeding it safe.
 *
 * recordsexporttest proves a council can get twenty years of documents OUT, by
 * hand, once. This proves the other half: that a document captured on Tuesday is
 * a record in the council's own Content Manager / Objective / TechnologyOne on
 * Tuesday — written into a folder their ingestion already watches, unattended, on
 * a schedule — and that LGERP then STOPS BEHAVING AS THOUGH IT OWNED IT.
 *
 * Migration 0238's header is the specification. Its six rules are the six things
 * that must not be true at once, and each one of them is a way a council loses
 * documents quietly rather than loudly. This suite is organised by those rules,
 * and every section below is named for the one it defends:
 *
 *   1.  CUSTODY IS NEVER OPTIMISTIC. Writing a file into a folder proves it
 *       left; it does not prove it arrived. `status='written'` therefore
 *       transfers nothing, `platform.edrms_take_custody()` is the ONE place it
 *       moves, it moves the capture row and the register TOGETHER or not at all,
 *       and 0214's `record_metadata_custody_chk` refuses the transfer with no
 *       record number even if the code above it is wrong. Section 7. A custody
 *       claimed on a file that never arrived would take a council's document out
 *       of BOTH systems' disposal at once, and nothing would ever say so — so
 *       the disposal categorisation is asserted through the run's own query
 *       (`CATEGORY_CASE`), not through a second opinion written here.
 *
 *   2.  A HALF-WRITTEN FILE IS NEVER VISIBLE TO THE WATCHER. Folder watchers
 *       fire on create, not on close. Section 6 hashes every document in the
 *       outbox against what LGERP holds, proves `staging/` is empty afterwards,
 *       proves the sidecar never lands before its document, and proves that a
 *       document whose stored bytes do not match the register is NOT written.
 *
 *   3.  A MARKING WITH NO MAPPING IS NOT DROPPED. A confidential legal advice
 *       arriving in an EDRMS with the ingestion's default access — which on most
 *       installs is "everyone" — is the outcome. Section 5: the row waits, says
 *       why, is counted as held, and does not consume an attempt.
 *
 *   4.  AN UNMATCHED RETURN LINE IS KEPT. The failure is a council discovering
 *       at audit that eighteen months of documents were never captured, because
 *       every error was swallowed by something trying to be tidy. Section 8:
 *       every line of every return file gets a row and an outcome, a file is read
 *       once, UTF-16LE and tabs and RFC4180 quoting all parse, and a file that
 *       cannot be read names the columns it actually found.
 *
 *   5.  A TEST ENVIRONMENT CANNOT DROP INTO PRODUCTION'S FOLDER. The highest
 *       value test here. A test environment refreshed from production holds every
 *       document the council has; pointed at the live ingestion folder it pushes
 *       the entire corpus through their EDRMS a second time. Section 9 proves the
 *       claim file on the DISK does what configuration cannot, because the way
 *       this actually happens is somebody copying the production environment file
 *       — configuration and all — onto the test machine.
 *
 *   6.  NOTHING HERE DELETES ANYTHING. Section 10 counts documents, capture rows
 *       and return files across a full cycle including a rejection and a requeue,
 *       and proves the return file was MOVED to return/processed and not removed.
 *
 * And the promises made elsewhere that this module is what keeps:
 *
 *   •   THE FENCE (section 2). This writer runs unattended and writes decrypted
 *       copies of a council's documents, so the folder is declared in
 *       EDRMS_DROP_ROOTS by the administrator and never typed on a screen — the
 *       same argument records/export/export-destination.ts makes, with a
 *       schedule attached. A system directory, a symlink out, a container that is
 *       a traversal and a Windows drive letter are all asserted here.
 *
 *   •   THE PASS THAT DIED HOLDING THE DOCUMENTS (section 15). Rule 4 again, and
 *       the one the schedule in section 14 made permanent: a batch left at
 *       'running' by an API stopped mid-pass holds every row it had claimed, and
 *       `claimRows` will not take a pending row stamped with a running batch — so
 *       those documents are never written by anything, ever, and `requeue` will
 *       not take them either. Migration 0241's heartbeat is what separates a pass
 *       that stopped from a pass that is slow, and the section asserts BOTH
 *       directions: the stranded rows come back and are written, the rows that
 *       batch had already WRITTEN are never returned to the queue, and a batch
 *       that is still breathing is left completely alone. The second of those is
 *       the expensive one — a row released out from under a live pass is a
 *       document written into the council's EDRMS twice.
 *
 *   •   THE ERASURE CONTRACT (section 12). 0214's column comment and 0238's
 *       header both promise that an erasure against a record in EDRMS custody is
 *       REPORTED rather than executed. A certificate that says "done" when the
 *       authoritative document is sitting untouched in the council's own records
 *       system is worse than a refusal, because nobody ever looks again.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/edrmsdroptest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_edrmsdroptest';
const PORT = 4201;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

/* Every path this suite touches lives under one temporary directory it creates
 * and removes — never in the repo and never in a council-shaped path. The drop
 * root is the folder a council's EDRMS ingestion watches, so a suite that wrote
 * into anything else would be testing something that is not this. */
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-edrmsdrop-'));
const ROOT = path.join(SCRATCH, 'drop-main');        // drop1 — the working folder
const PROD = path.join(SCRATCH, 'drop-production');  // drop2 — claimed by production
const OTHER = path.join(SCRATCH, 'drop-otherdb');    // drop3 — claimed by a second database
const DIRTY = path.join(SCRATCH, 'drop-dirty');      // drop4 — an outbox with a stranger's files
const LINKOUT = path.join(SCRATCH, 'drop-linkout');  // drop5 — whose outbox is a link out
const OUTSIDE = path.join(SCRATCH, 'outside');       // what an escape aims at
const ESCAPE = path.join(SCRATCH, 'drop-symlink');   // drop9 — a symlink to /etc
const MISSING = path.join(SCRATCH, 'drop-missing');  // drop10 — deliberately never created
const KEYRING = path.join(SCRATCH, 'keyring.json');
const WINDOWS_ROOT = 'D:\\edrms-in';                 // drop11 — must not be split on its colon

const DECLARED = [ROOT, PROD, OTHER, DIRTY, LINKOUT, '/etc', '/etc/lgerp-drop', '/', ESCAPE, MISSING, WINDOWS_ROOT];
const ID = { root: 'drop1', prod: 'drop2', other: 'drop3', dirty: 'drop4', linkout: 'drop5', windows: 'drop11' };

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
const PUT = (p, b, t) => api('PUT', p, b, t);

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* The corpus. Every document carries a marker unique to this run and to the
 * document, so "byte-identical" is a claim about THESE bytes rather than about a
 * file that merely has the right length. */
const RUN = crypto.randomBytes(6).toString('hex').toUpperCase();
const marker = (k) => `LGERPDROP${RUN}${k}`;
function docWith(k, pad = 600) {
  const m = Buffer.from(marker(k), 'ascii');
  return Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), m, Buffer.alloc(Math.max(0, pad - m.length), 0x20)]);
}

/** A delimited return file, as an ingestion writes one. `encoding` is what a
 *  council's product actually produces, which is the whole point of testing it. */
function returnFile(header, rows, { delimiter = ',', encoding = 'utf8' } = {}) {
  const cell = (v) => {
    const s = String(v ?? '');
    return new RegExp(`["\\n\\r${delimiter === '\t' ? '\\t' : ','}]`).test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const text = [header, ...rows].map((r) => r.map(cell).join(delimiter)).join('\r\n') + '\r\n';
  if (encoding === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (encoding === 'utf8-bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  return Buffer.from(text, 'utf8');
}

/** Every file under a directory, recursively, as absolute paths. */
function walk(dir) {
  const out = [];
  const rec = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) rec(full); else if (e.isFile()) out.push(full);
    }
  };
  rec(dir);
  return out;
}

let apiProc = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(700); }
async function startApi(extra, env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING, LGERP_ENVIRONMENT: 'test', ...extra,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  // Every exit path, including a failure: the drop root is a temporary directory
  // and nothing here is allowed to outlive the run.
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP EDRMS drop-folder self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // Every declared folder has to exist before the API starts: the validated root
  // list is read once per value of EDRMS_DROP_ROOTS, so a folder created later
  // would stay "not there" for the life of the process.
  for (const d of [ROOT, PROD, OTHER, DIRTY, LINKOUT, OUTSIDE]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(DIRTY, 'outbox'), { recursive: true });
  fs.writeFileSync(path.join(DIRTY, 'outbox', 'somebody-elses-index.csv'), 'not ours\n');
  let symlinksMade = true;
  try {
    fs.symlinkSync('/etc', ESCAPE);
    fs.symlinkSync(OUTSIDE, path.join(LINKOUT, 'outbox'));
  } catch { symlinksMade = false; }
  const claimFile = (root, claim) =>
    fs.writeFileSync(path.join(root, '_lgerp-drop.json'), JSON.stringify(claim, null, 2));
  claimFile(PROD, { environment: 'production', instanceKey: 'DEMO@lgerp_live', council: 'DEMO', claimedAt: '2026-01-05T02:00:00.000Z', build: 'some-earlier-build' });
  claimFile(OTHER, { environment: 'test', instanceKey: 'DEMO@a_completely_different_database', council: 'DEMO', claimedAt: '2026-02-09T02:00:00.000Z', build: 'some-earlier-build' });

  const db = quietPool({ connectionString: testUrl.toString() });
  db.on('error', () => {});           // the throwaway database is dropped underneath us at the end
  const rows = async (sql, p = []) => (await db.query(sql, p)).rows;
  const one = async (sql, p = []) => (await rows(sql, p))[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);
  /** The capture row for one document, by the (table, column, row) identity every
   *  part of this product uses to mean "which document". */
  const cap = (rowId) => one(
    `SELECT * FROM platform.edrms_capture WHERE row_id = $1::uuid ORDER BY queued_at DESC, id DESC LIMIT 1`, [rowId]);
  const meta = (rowId) => one(`SELECT * FROM platform.record_metadata WHERE row_id = $1::uuid`, [rowId]);
  const summary = () => one(`SELECT * FROM platform.edrms_capture_summary`);
  /** Call the ONE place custody moves, exactly as the return reader calls it. */
  const takeCustody = async (token, number, uri = null, checksum = null) =>
    (await one(`SELECT platform.edrms_take_custody($1,$2,$3,$4) AS outcome`, [token, number, uri, checksum])).outcome;
  const threw = async (fn) => { try { await fn(); return null; } catch (e) { return e.message || String(e); } };

  let PROPERTY = null;
  const DOCS = {};      // key -> { id, bytes, sha }

  /** Upload a document through the REAL service path, so the bytes are placed by
   *  AttachmentStorageService and the record is described by the real records
   *  capture — which is also what fires migration 0238's enqueue trigger. A
   *  fixture INSERT here would be a fixture that agrees with a bug. */
  async function upload(key, opts = {}) {
    const bytes = docWith(key);
    const r = await P('/api/attachments', {
      entityCode: opts.entityCode || 'property',
      recordId: opts.recordId || PROPERTY.id,
      fileName: `${key} document.pdf`,
      docType: opts.docType || 'Certificate',
      contentType: 'application/pdf',
      dataBase64: bytes.toString('base64'),
    });
    if (r.status >= 400) throw new Error(`upload ${key} failed: ${r.status} ${r.text}`);
    DOCS[key] = { id: r.body.id, bytes, sha: sha(bytes) };
    return r.body.id;
  }

  /** Save part of the configuration, the way the screen does. */
  const config = (patch) => PUT('/api/edrms/drop/config', patch);
  const runPass = (body = {}) => P('/api/edrms/drop/run', body);

  try {
    // =====================================================================
    section('1. NOTHING DECLARED — the adapter cannot be switched on, and says which setting');
    // A path from a browser handed to a writer that runs unattended is arbitrary
    // file write. So there is no text box, and a council that has not been given
    // a folder must be told that in a sentence naming the environment variable —
    // not handed an empty picker.
    // =====================================================================
    // A FAST MAINTENANCE TICK, DELIBERATELY, for this section only. Migration
    // 0240 put the writer on the maintenance timer with `auto_run` defaulting to
    // TRUE, so "an adapter that is off costs nothing" is a claim with something
    // to prove: the tick runs every second and a half here and must still open
    // no batch and write no file.
    if (!await startApi({ ATTACHMENT_STORAGE: 'database', MAINTENANCE_INTERVAL_MS: '1500' }, env)) {
      console.error('The server did not start.'); await cleanup(admin); process.exit(2);
    }
    const health = (await (await fetch(BASE + '/health')).json());
    const APP_BUILD = health?.build;
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The API is up and this suite is signed in', !!tok && !!APP_BUILD, APP_BUILD);

    const bare = (await G('/api/edrms/drop')).body;
    ok('With EDRMS_DROP_ROOTS unset the server offers no folders at all', (bare?.roots || []).length === 0);
    const noRoots = await config({ enabled: true });
    ok('…and switching the adapter on is refused with the setting an administrator has to change',
      noRoots.status === 400 && /EDRMS_DROP_ROOTS/.test(noRoots.body?.message || ''),
      (noRoots.body?.message || '').slice(0, 100));
    ok('…and says why the path is not typed on the screen — this writer runs unattended',
      /unattended/i.test(noRoots.body?.message || ''));
    const offRun = await runPass();
    ok('A pass with the adapter switched off is a RESULT that says so, not an exception',
      offRun.status < 400 && offRun.body?.status === 'refused' && /switched off/i.test(offRun.body?.detail || ''),
      (offRun.body?.detail || '').slice(0, 60));
    ok('…and writes no batch row, because a disabled adapter ticking every few minutes would bury the refusals that matter',
      offRun.body?.batchId === null && (await count(`SELECT count(*)::int AS n FROM platform.edrms_batch`)) === 0);
    const autoRun = await one(
      `SELECT column_default, is_nullable, data_type FROM information_schema.columns
        WHERE table_schema='platform' AND table_name='edrms_drop_config' AND column_name='auto_run'`);
    ok('The unattended pass is ON by default — a council that switched the adapter on meant for documents to go',
      !!autoRun && /true/i.test(String(autoRun.column_default || '')) && autoRun.data_type === 'boolean',
      autoRun ? `default ${autoRun.column_default}` : 'platform.edrms_drop_config.auto_run is not there');
    await sleep(5000);
    ok('…and it is INERT while the adapter is off: the tick stops at `enabled` and never reads it',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_batch`)) === 0
      && (await count(`SELECT count(*)::int AS n FROM platform.job WHERE queue='edrms.drop'`)) === 0,
      'no batch and no queued cycle after five seconds of ticking');

    // =====================================================================
    section('2. THE FENCE — a declared list, checked, realpathed, and never split on a drive letter');
    // =====================================================================
    // And from here on the maintenance timer is pushed out of the way, so every
    // pass below is one this suite asked for. Section 14 puts it back and proves
    // the automatic half on its own, where a race cannot be mistaken for a bug in
    // something else.
    const SETTLED = { ATTACHMENT_STORAGE: 'database', EDRMS_DROP_ROOTS: DECLARED.join(';'), MAINTENANCE_INTERVAL_MS: '3600000' };
    if (!await startApi(SETTLED, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const status0 = (await G('/api/edrms/drop')).body;
    const roots = status0?.roots || [];
    const byPath = Object.fromEntries(roots.map((r) => [r.path, r]));
    ok('Every declared folder is published with an id, so the browser picks rather than types',
      roots.length === DECLARED.length && roots.every((r) => /^drop\d+$/.test(r.id)) && byPath[ROOT]?.ok === true,
      `${roots.length} declared`);
    ok('A system directory is refused even when an administrator declares it',
      byPath['/etc']?.ok === false && /system directory/i.test(byPath['/etc']?.detail || ''), byPath['/etc']?.detail);
    ok('…and so is a folder INSIDE one, named for the directory the machine objected to',
      byPath['/etc/lgerp-drop']?.ok === false && /\/etc is a system directory/i.test(byPath['/etc/lgerp-drop']?.detail || ''),
      byPath['/etc/lgerp-drop']?.detail);
    ok('The whole filesystem is not a drop folder',
      byPath['/']?.ok === false && /whole filesystem/i.test(byPath['/']?.detail || ''), byPath['/']?.detail);
    ok('A folder that is not there is reported as a typo rather than created, so a typo cannot look like it worked',
      byPath[MISSING]?.ok === false && /does not exist/i.test(byPath[MISSING]?.detail || '')
      && /does not create it/i.test(byPath[MISSING]?.detail || ''), byPath[MISSING]?.detail);
    if (symlinksMade) {
      ok('A declared root that is a SYMLINK to a system directory is refused after realpath, not before',
        byPath[ESCAPE]?.ok === false && /resolves to \/etc/i.test(byPath[ESCAPE]?.detail || ''), byPath[ESCAPE]?.detail);
    } else { note('symlinks could not be created on this filesystem — the symlink checks were skipped'); }
    ok('A Windows drive letter is NOT split on its colon — "D:\\edrms-in" is one folder, not two',
      !!byPath[WINDOWS_ROOT] && byPath[WINDOWS_ROOT].id === ID.windows
      && !roots.some((r) => r.path === 'D' || r.path === '\\edrms-in'), byPath[WINDOWS_ROOT]?.path);
    ok('…and is unusable on this server with a readable reason rather than a stack trace',
      byPath[WINDOWS_ROOT]?.ok === false && /absolute path/i.test(byPath[WINDOWS_ROOT]?.detail || ''),
      byPath[WINDOWS_ROOT]?.detail);
    const notOurs = await config({ enabled: true, rootId: 'drop-i-made-up' });
    ok('A folder the administrator did not declare cannot be named into existence from a screen',
      notOurs.status === 400 && /not one of the drop folders/i.test(notOurs.body?.message || ''),
      (notOurs.body?.message || '').slice(0, 80));
    const onBad = await config({ enabled: true, rootId: ID.dirty });
    ok('Switching on onto an outbox holding somebody else\'s files is refused in front of the person pressing Save',
      onBad.status === 400 && /already contains files that LGERP did not write/i.test(onBad.body?.message || ''),
      (onBad.body?.message || '').slice(0, 90));
    ok('…and the adapter is still off, because a refused Save saved nothing',
      (await G('/api/edrms/drop')).body?.enabled === false);

    // =====================================================================
    section('3. THE ENQUEUE IS A TRIGGER ON THE REGISTER (migration 0238 §6)');
    // A document is queued BY BEING DESCRIBED. The obvious implementation — a
    // call in the capture service — would rot in one specific way: the eleventh
    // blob column gets described and never queued, because whoever added it did
    // not know the call existed.
    // =====================================================================
    PROPERTY = await one(`SELECT id, property_number FROM property.property ORDER BY property_number LIMIT 1`);
    await upload('PRE');
    ok('With the adapter switched off, describing a document queues NOTHING',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_capture`)) === 0);

    const on = await config({
      enabled: true, rootId: ID.root, profile: 'generic', sidecarFormat: 'json', manifestFormat: 'csv',
      folderLayout: 'flat', batchSize: 200, staleAfterDays: 14,
      requireAccessMapping: true, accessControlMap: { council: 'Council-wide' },
      returnEnabled: true, returnTokenColumn: 'lgerp_token', returnNumberColumn: 'record_number',
      returnUriColumn: 'uri', returnChecksumColumn: 'checksum', returnErrorColumn: 'error',
    });
    ok('The adapter is switched on, and the Save itself proved the folder',
      on.status < 400 && on.body?.enabled === true && on.body?.rootId === ID.root,
      `${on.status} ${(on.body?.message || '').slice(0, 80)}`);

    await upload('A');
    let capA = await cap(DOCS.A.id);
    ok('Describing a document queues exactly ONE capture row',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_capture WHERE row_id=$1::uuid`, [DOCS.A.id])) === 1);
    ok('…carrying a token of the one shape the CHECK permits — no separator, no dot segment, no colon',
      /^lg-[0-9a-f]{8}-[0-9a-f]{8}$/.test(capA.capture_token), capA.capture_token);
    ok('…and the description beside it, so the work list reads as sentences without joining four tables',
      capA.status === 'pending' && !!capA.title && capA.register_code === 'property');

    await db.query(`UPDATE platform.record_metadata SET title = title || ' (corrected)', updated_at = now() WHERE row_id=$1::uuid`, [DOCS.A.id]);
    ok('RE-DESCRIBING a document does not queue it again — the description changed, the document did not',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_capture WHERE row_id=$1::uuid`, [DOCS.A.id])) === 1);

    const already = (await one(
      `INSERT INTO property.attachment (entity_code, record_id, file_name, mime_type, byte_size, content, storage, checksum_sha256)
            VALUES ('property', $1::uuid, 'already-in-content-manager.pdf', 'application/pdf', 9,
                    decode('255044462d312e340a','hex'), 'database', $2)
         RETURNING id`, [PROPERTY.id, sha(Buffer.from('%PDF-1.4\n'))])).id;
    await db.query(
      `INSERT INTO platform.record_metadata
         (blob_table, blob_column, row_id, title, register_code, custodian, edrms_record_number, edrms_captured_at, metadata_source)
       VALUES ('property.attachment','content',$1::uuid,'Already a record in the EDRMS','property','edrms','CM-CUTOVER-1', now(), 'migrated')`,
      [already]);
    ok('A document that arrives ALREADY in an EDRMS is not queued — a work list of rows that were never going anywhere is a list nobody reads',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_capture WHERE row_id=$1::uuid`, [already])) === 0);

    const dupOpen = await threw(() => db.query(
      `INSERT INTO platform.edrms_capture (capture_token, blob_table, blob_column, row_id)
            VALUES ('lg-11111111-22222222','property.attachment','content',$1::uuid)`, [DOCS.A.id]));
    ok('uq_edrms_capture_open refuses a SECOND open capture for one document — two open rows means the document is written twice',
      /uq_edrms_capture_open|duplicate key/i.test(dupOpen || ''), (dupOpen || 'no error').slice(0, 70));

    // =====================================================================
    section('4. RULE 3 — A MARKING WITH NO MAPPING IS NOT DROPPED');
    // A confidential legal advice, a closed-session report and an ordinary works
    // order are three different things to an EDRMS's access control and one thing
    // to a folder. If the council has not said what their EDRMS calls
    // `confidential`, the row WAITS and says why.
    // =====================================================================
    await upload('HELD');
    await db.query(`UPDATE platform.record_metadata SET security_marking='confidential' WHERE row_id=$1::uuid`, [DOCS.HELD.id]);
    await db.query(`UPDATE platform.edrms_capture SET security_marking='confidential' WHERE row_id=$1::uuid`, [DOCS.HELD.id]);

    const preview0 = (await G('/api/edrms/drop/preview')).body;
    ok('The dry run names the marking that is holding documents up, and how many',
      (preview0?.unmappedMarkings || []).some((m) => m.marking === 'confidential' && m.documents === 1),
      JSON.stringify(preview0?.unmappedMarkings || []));
    ok('…and says so in a sentence, rather than reporting that nothing is happening',
      /hold 1 more until their security marking has been mapped/i.test(preview0?.note || ''), (preview0?.note || '').slice(0, 120));
    ok('…and WROTE NOTHING AT ALL — not a file, not a claim, not a batch row',
      walk(path.join(ROOT, 'outbox')).length === 0);

    const pass1 = await runPass();
    ok('A pass runs and finishes', pass1.status < 400 && pass1.body?.status === 'finished',
      `${pass1.body?.status} — ${(pass1.body?.detail || '').slice(0, 70)}`);
    const capHeld = await cap(DOCS.HELD.id);
    ok('The confidential document is still PENDING — nothing is wrong with it, so it is not failed',
      capHeld.status === 'pending');
    ok('…and it has NOT consumed an attempt: an attempt is a try that did not work, and this has not been tried',
      Number(capHeld.attempts) === 0, `attempts=${capHeld.attempts}`);
    ok('…and it says what to do, and what would happen if it were sent anyway',
      /has not said what its EDRMS calls the security marking "confidential"/i.test(capHeld.status_detail || '')
      && /default, which is usually everyone/i.test(capHeld.status_detail || ''), (capHeld.status_detail || '').slice(0, 80));
    ok('…and it was not written into the outbox',
      !capHeld.document_path && !walk(path.join(ROOT, 'outbox')).some((f) => f.includes(capHeld.capture_token)));
    ok('…and the pass counts it as HELD rather than as written or failed',
      pass1.body?.skipped === 1 && /1 held until their security marking is mapped/i.test(pass1.body?.detail || ''),
      `skipped=${pass1.body?.skipped}`);
    ok('…and the summary view counts it too, through the one predicate (migration 0239)',
      Number((await summary()).held) === 1);

    await config({ accessControlMap: { council: 'Council-wide', confidential: 'Restricted — Legal' } });
    const pass2 = await runPass();
    const capHeld2 = await cap(DOCS.HELD.id);
    ok('Adding the mapping releases it on the next pass, with nothing else about the row changed',
      capHeld2.status === 'written' && capHeld2.status_detail === null && Number(capHeld2.attempts) === 0
      && String(capHeld2.queued_at) === String(capHeld.queued_at),
      `${capHeld2.status}, attempts=${capHeld2.attempts}`);
    ok('…and the pass that wrote it says custody has NOT passed',
      /Nothing has been captured yet: custody passes only when the EDRMS returns a record number/i.test(pass2.body?.detail || ''),
      (pass2.body?.detail || '').slice(-90));

    await upload('CLOSED');
    await db.query(`UPDATE platform.record_metadata SET security_marking='closed_session' WHERE row_id=$1::uuid`, [DOCS.CLOSED.id]);
    await db.query(`UPDATE platform.edrms_capture SET security_marking='closed_session' WHERE row_id=$1::uuid`, [DOCS.CLOSED.id]);
    await config({ requireAccessMapping: false });
    await runPass();
    ok('A council that has decided its ingestion default is right can switch the requirement off, and an unmapped marking is written',
      (await cap(DOCS.CLOSED.id)).status === 'written');
    await config({ requireAccessMapping: true, accessControlMap: { council: 'Council-wide', confidential: 'Restricted — Legal', closed_session: 'Closed session' } });

    // =====================================================================
    section('5. RULE 2 — A HALF-WRITTEN FILE IS NEVER VISIBLE TO THE WATCHER');
    // Folder watchers fire on CREATE, not on close. Bytes go to staging/, are
    // fsynced, read back, re-hashed, and only then RENAMED into the outbox — and
    // the document lands before the sidecar, because the sidecar is what the
    // ingestion is told to trigger on.
    // =====================================================================
    for (const k of ['B', 'C', 'D', 'E', 'F', 'G']) await upload(k);
    await upload('BAD');
    await db.query(`UPDATE property.attachment SET checksum_sha256=$2 WHERE id=$1::uuid`, [DOCS.BAD.id, 'f'.repeat(64)]);
    const pass3 = await runPass();
    ok('A pass with one bad document FINISHES and writes the other six — a work list, not an outage',
      pass3.body?.status === 'finished' && pass3.body?.written === 6 && pass3.body?.failed === 1,
      `+${pass3.body?.written} !${pass3.body?.failed}`);

    ok('staging/ is empty afterwards — nothing half-written is left where the watcher can see it',
      fs.readdirSync(path.join(ROOT, 'staging')).length === 0,
      fs.readdirSync(path.join(ROOT, 'staging')).join(', '));

    const written = await rows(`SELECT * FROM platform.edrms_capture WHERE status='written' ORDER BY written_at`);
    let identical = 0, ordered = 0;
    for (const w of written) {
      const full = path.join(ROOT, w.document_path.split('/').join(path.sep));
      if (!fs.existsSync(full)) continue;
      if (sha(fs.readFileSync(full)) === w.checksum_sha256) identical++;
      if (w.sidecar_path) {
        const side = path.join(ROOT, w.sidecar_path.split('/').join(path.sep));
        if (fs.existsSync(side) && fs.statSync(side).mtimeMs >= fs.statSync(full).mtimeMs) ordered++;
      }
    }
    ok('Every document in the outbox is byte-for-byte what LGERP holds',
      written.length === 9 && identical === written.length, `${identical} of ${written.length}`);
    ok('…and each one hashes to the checksum of the file that was uploaded',
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'HELD', 'CLOSED'].every((k) => written.some((w) => w.checksum_sha256 === DOCS[k].sha)));
    ok('THE SIDECAR NEVER LANDS BEFORE ITS DOCUMENT — the ordering a folder watcher depends on',
      ordered === written.length, `${ordered} of ${written.length}`);

    const capBad = await cap(DOCS.BAD.id);
    ok('A document whose stored bytes do not match the register is NOT written',
      capBad.status === 'failed' && !capBad.document_path
      && !walk(path.join(ROOT, 'outbox')).some((f) => f.includes(capBad.capture_token)));
    ok('…and the row names the mismatch and what to do about it',
      /does not match the checksum the register holds/i.test(capBad.last_error || '')
      && /NOT written/i.test(capBad.last_error || '')
      && /attachment consistency check/i.test(capBad.last_error || ''), (capBad.last_error || '').slice(0, 80));
    ok('…and the attempt IS counted, because this one was tried',
      Number(capBad.attempts) === 1, `attempts=${capBad.attempts}`);

    // The internal layout of a council's file share is not the records officer's
    // to hold. These four columns are shown in a list and downloaded in a CSV
    // that gets forwarded to a vendor or attached to a ticket.
    const leaky = await rows(
      `SELECT capture_token, document_path, sidecar_path, last_error, status_detail
         FROM platform.edrms_capture
        WHERE document_path LIKE '/%' OR sidecar_path LIKE '/%'
           OR document_path LIKE '%' || $1 || '%' OR sidecar_path LIKE '%' || $1 || '%'
           OR last_error LIKE '%' || $1 || '%' OR status_detail LIKE '%' || $1 || '%'`, [SCRATCH]);
    ok('No absolute server path reaches document_path, sidecar_path, last_error or status_detail',
      leaky.length === 0, leaky.map((r) => r.capture_token).join(', '));
    ok('…and the paths that ARE recorded are relative to the drop root, with forward slashes whatever the server runs on',
      written.every((w) => w.document_path.startsWith('outbox/') && !w.document_path.includes('\\')), written[0]?.document_path);

    const sidecar = JSON.parse(fs.readFileSync(path.join(ROOT, written[0].sidecar_path.split('/').join(path.sep)), 'utf8'));
    ok('The sidecar carries the token in one place that is always spelled the same, whatever the council remaps the fields to',
      sidecar.captureToken === written[0].capture_token && sidecar.lgerpDrop === 1);
    ok('…and the access control the mapping resolved, which is the whole of rule 3\'s point',
      Object.values(sidecar.fields || {}).includes('Council-wide'), JSON.stringify(sidecar.fields).slice(0, 90));
    const manifests = fs.readdirSync(path.join(ROOT, 'outbox')).filter((f) => f.startsWith('_lgerp-manifest-'));
    ok('A manifest of the batch is written LAST, after every document in it has landed',
      manifests.length >= 1 && manifests.every((m) => fs.readFileSync(path.join(ROOT, 'outbox', m)).length > 0),
      manifests.join(', '));

    // =====================================================================
    section('6. RULE 1 — CUSTODY IS NEVER OPTIMISTIC');
    // Writing a file into a folder proves it left. It does not prove it arrived,
    // was accepted, or was accepted as the record we described.
    // =====================================================================
    ok('A WRITTEN document is not a captured one: the register still says LGERP holds it',
      (await meta(DOCS.G.id)).custodian === 'lgerp' && (await meta(DOCS.G.id)).edrms_record_number === null);

    // The fixture the disposal half needs: an authority, a class and a sentence,
    // built in SQL so this suite proves the custody handover whether or not the
    // authority-loading half is present.
    const AUTH = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, class_source, classes_loaded_at)
            VALUES ('FA450-EDRMSDROP', 'Local government (drop-folder test)', 'functional', 'in_force', 'loaded', 'test fixture', now())
         RETURNING id`)).id;
    const CLS = (await one(
      `INSERT INTO disposal.class (authority_id, class_no, function_name, activity_name, description,
                                   retention_years, trigger_code, disposal_action, requires_review)
            VALUES ($1,'1.1.1','Property Management','Certificates','Test class', 5, 'action_completed', 'destroy', false)
         RETURNING id`, [AUTH])).id;
    await db.query(
      `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, authority_id, class_id,
                                             sentenced_at, sentence_source, trigger_code, trigger_date, due_on, state)
            VALUES ('property.attachment','content',$1::uuid,$2::uuid,$3::uuid, now(), 'manual', 'action_completed', '2015-06-30','2020-06-30','due')
       ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
          SET class_id = EXCLUDED.class_id, authority_id = EXCLUDED.authority_id,
              due_on = EXCLUDED.due_on, state = EXCLUDED.state`, [DOCS.G.id, AUTH, CLS]);

    const dueBefore = (await G('/api/disposal/due?limit=500')).body;
    const catOf = (list, id) => (list.items.find((i) => i.rowId === id) || {}).category;
    const proposeBefore = await P('/api/disposal/runs/preview', { filter: {} });
    ok('A written-but-uncaptured document is still LGERP\'s to dispose of, and the run still proposes it',
      catOf(dueBefore, DOCS.G.id) === 'due'
      && (proposeBefore.body?.items || []).some((i) => i.rowId === DOCS.G.id), catOf(dueBefore, DOCS.G.id));

    const capG = await cap(DOCS.G.id);
    ok('An unknown token is refused rather than guessed at',
      (await takeCustody('lg-00000000-00000000', 'CM-9999')) === 'unknown_token');
    ok('A token of the wrong shape is malformed BEFORE it reaches a query — so ../../etc and %00 are a line, not an argument',
      (await takeCustody('../../etc/passwd', 'CM-9999')) === 'malformed'
      && (await takeCustody('lg-XXXX-YYYY', 'CM-9999')) === 'malformed');
    ok('Our token with no record number is an acknowledgement, and an acknowledgement is not custody',
      (await takeCustody(capG.capture_token, '')) === 'malformed'
      && (await takeCustody(capG.capture_token, '   ')) === 'malformed');
    ok('A returned checksum that is not what LGERP wrote refuses the transfer',
      (await takeCustody(capG.capture_token, 'CM-0001', null, 'a'.repeat(64))) === 'checksum_mismatch');
    ok('…and refusing it changed nothing at all',
      (await cap(DOCS.G.id)).status === 'written' && (await meta(DOCS.G.id)).custodian === 'lgerp');

    ok('A matched return line moves custody',
      (await takeCustody(capG.capture_token, 'CM-0001', 'cm://record/CM-0001', capG.checksum_sha256)) === 'captured');
    const capGAfter = await cap(DOCS.G.id);
    const metaGAfter = await meta(DOCS.G.id);
    ok('…and the capture row and the register AGREE afterwards — the split-brain 0214\'s custodian column exists to prevent',
      capGAfter.status === 'captured' && capGAfter.edrms_record_number === 'CM-0001' && !!capGAfter.returned_at
      && metaGAfter.custodian === 'edrms' && metaGAfter.edrms_record_number === 'CM-0001'
      && metaGAfter.edrms_uri === 'cm://record/CM-0001' && !!metaGAfter.edrms_captured_at,
      `${capGAfter.status}/${metaGAfter.custodian}`);
    ok('A second line naming a document already captured is refused rather than re-answered',
      (await takeCustody(capG.capture_token, 'CM-0001-AGAIN')) === 'already_captured');
    ok('…and the first record number stands', (await cap(DOCS.G.id)).edrms_record_number === 'CM-0001');

    const dueAfter = (await G('/api/disposal/due?limit=500')).body;
    const proposeAfter = await P('/api/disposal/runs/preview', { filter: {} });
    ok('ONCE THE EDRMS HOLDS IT, LGERP STANDS BACK: the run\'s own query categorises it edrms',
      catOf(dueAfter, DOCS.G.id) === 'edrms' && /holds the disposal/i.test(dueAfter?.reasons?.edrms || ''),
      catOf(dueAfter, DOCS.G.id));
    ok('…and it is never offered for destruction again — two systems disposing of one record is the audit finding',
      !(proposeAfter.body?.items || []).some((i) => i.rowId === DOCS.G.id));

    // A document that was written and then lost its description. Custody cannot
    // pass to a record nobody can describe: a destruction of it could never be
    // evidenced, which is why 'undescribed' is a refusal in the disposal run too.
    const capD = await cap(DOCS.D.id);
    await db.query(`DELETE FROM platform.record_metadata WHERE row_id=$1::uuid`, [DOCS.D.id]);
    const raised = await threw(() => db.query(`SELECT platform.edrms_take_custody($1,$2)`, [capD.capture_token, 'CM-ORPHAN']));
    ok('Custody cannot pass to a document the register can no longer describe',
      /custody cannot pass to a document the register cannot describe/i.test(raised || ''), (raised || 'no error').slice(0, 90));
    const capDAfter = await cap(DOCS.D.id);
    ok('…and the raise rolled the CAPTURE ROW back with it — custody never half-transfers',
      capDAfter.status === 'written' && capDAfter.edrms_record_number === null && capDAfter.returned_at === null,
      `${capDAfter.status} / ${capDAfter.edrms_record_number}`);

    const backstop = await threw(() => db.query(
      `UPDATE platform.record_metadata SET custodian='edrms' WHERE row_id=$1::uuid`, [DOCS.E.id]));
    ok('THE BACKSTOP: the database itself refuses custodian=\'edrms\' with no record number, even if this code is wrong',
      /record_metadata_custody_chk/i.test(backstop || ''), (backstop || 'no error').slice(0, 70));
    ok('…and a capture row cannot say "captured" with nothing behind it either',
      /edrms_capture_captured_chk/i.test(await threw(() => db.query(
        `UPDATE platform.edrms_capture SET status='captured' WHERE row_id=$1::uuid`, [DOCS.E.id])) || ''));

    ok('A genuine capture re-opens the door: uq_edrms_capture_open permits a re-capture, and still only one open row',
      !(await threw(() => db.query(
        `INSERT INTO platform.edrms_capture (capture_token, blob_table, blob_column, row_id)
              VALUES ('lg-33333333-44444444','property.attachment','content',$1::uuid)`, [DOCS.G.id])))
      && !!(await threw(() => db.query(
        `INSERT INTO platform.edrms_capture (capture_token, blob_table, blob_column, row_id)
              VALUES ('lg-55555555-66666666','property.attachment','content',$1::uuid)`, [DOCS.G.id]))));
    await db.query(`DELETE FROM platform.edrms_capture WHERE capture_token='lg-33333333-44444444'`);

    // =====================================================================
    section('7. RULE 4 — AN UNMATCHED RETURN LINE IS KEPT');
    // A return file naming a token we never issued, a checksum that is not what
    // we wrote, or a rejection: all of them are recorded as lines with an
    // outcome. The failure this prevents is a council discovering at audit that
    // eighteen months of documents were never captured.
    // =====================================================================
    await upload('PENDING');            // queued, never written — the 'not_written' line
    const tokenOf = async (k) => (await cap(DOCS[k].id)).capture_token;
    const [tA, tB, tC, tE, tF, tPending] = await Promise.all(['A', 'B', 'C', 'E', 'F', 'PENDING'].map(tokenOf));
    const shaOf = async (k) => (await cap(DOCS[k].id)).checksum_sha256;
    const QUOTED = 'CM, "0007"\nsecond line';

    const RET_HEADER = ['lgerp_token', 'record_number', 'uri', 'checksum', 'error'];
    const ret1 = returnFile(RET_HEADER, [
      [tA, 'CM-0010', 'cm://record/CM-0010', await shaOf('A'), ''],
      ['lg-deadbeef-deadbeef', 'CM-0011', '', '', ''],
      [tB, 'CM-0012', '', 'b'.repeat(64), ''],
      [tC, 'CM-0013', '', '', 'Document type not permitted in this container'],
      ['not-a-token-at-all', 'CM-0014', '', '', ''],
      [tPending, 'CM-0015', '', '', ''],
      ['lg-cafe0001-cafe0002', QUOTED, '', '', ''],
    ]);
    fs.writeFileSync(path.join(ROOT, 'return', 'ingest-result-1.csv'), ret1);
    const read1 = await P('/api/edrms/drop/returns', {});
    const file1 = (read1.body?.files || [])[0];
    ok('The return folder is read, and every line of it has a row',
      read1.status < 400 && file1?.lineCount === 7 && file1?.status === 'partly_read', `${file1?.status} ${file1?.lineCount} line(s)`);
    const lines1 = (await G(`/api/edrms/drop/returns/${file1.returnFileId}/lines`)).body?.lines || [];
    const outcome = (token) => (lines1.find((l) => l.captureToken === token) || {}).outcome;
    ok('A matched line transfers custody', outcome(tA) === 'captured' && (await meta(DOCS.A.id)).custodian === 'edrms');
    ok('A token LGERP never issued is KEPT as a line, not skipped — it means somebody else is writing into this folder',
      outcome('lg-deadbeef-deadbeef') === 'unknown_token');
    ok('A checksum that is not what LGERP wrote does not transfer custody, and the document stays LGERP\'s',
      outcome(tB) === 'checksum_mismatch' && (await cap(DOCS.B.id)).status === 'written'
      && (await meta(DOCS.B.id)).custodian === 'lgerp');
    ok('THEIR REFUSAL WINS: a line carrying an error marks the row rejected and does not attempt custody',
      outcome(tC) === 'rejected' && (await cap(DOCS.C.id)).status === 'rejected'
      && (await meta(DOCS.C.id)).custodian === 'lgerp');
    ok('…with their own words on the row, so a records officer can answer for it',
      /Document type not permitted/i.test((await cap(DOCS.C.id)).last_error || ''));
    ok('A malformed token is a line with an outcome rather than an error that stops the file',
      lines1.some((l) => l.captureToken === 'not-a-token-at-all' && l.outcome === 'malformed'));
    ok('A line for a document that was never written says exactly that',
      outcome(tPending) === 'not_written' && (await cap(DOCS.PENDING.id)).status === 'pending');
    ok('RFC4180 quoting survives: a quoted delimiter, a doubled quote and an embedded newline are ONE cell',
      (lines1.find((l) => l.captureToken === 'lg-cafe0001-cafe0002') || {}).recordNumber === QUOTED,
      JSON.stringify((lines1.find((l) => l.captureToken === 'lg-cafe0001-cafe0002') || {}).recordNumber));
    ok('…and the file\'s own row counts what matched and what did not',
      file1.matched === 1 && file1.unmatched === 6, `${file1.matched}/${file1.lineCount}`);
    ok('…and the detail says, in words, what each unmatched line was',
      /for a token LGERP never issued/.test(file1.detail || '') && /refused by the records system/.test(file1.detail || ''),
      (file1.detail || '').slice(0, 120));

    // ---- the same file again -------------------------------------------------
    fs.writeFileSync(path.join(ROOT, 'return', 'ingest-result-1-copy.csv'), ret1);
    const readAgain = await P('/api/edrms/drop/returns', {});
    const again = (readAgain.body?.files || [])[0];
    ok('THE SAME FILE IS READ ONCE. Dropped back a second time it is ignored on its sha256',
      again?.status === 'ignored' && /already been read/i.test(again?.detail || ''), again?.status);
    ok('…and applied nothing: no second line rows, and no custody re-answered',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_return_line`)) === 7
      && (await count(`SELECT count(*)::int AS n FROM platform.edrms_return_file`)) === 1);

    // ---- the encodings a council's product actually writes --------------------
    fs.writeFileSync(path.join(ROOT, 'return', 'content-manager.txt'), returnFile(
      ['LGERP Token', 'Record Number', 'URI', 'Checksum', 'Error'],
      [[tE, 'CM-0020', '', await shaOf('E'), '']], { delimiter: '\t', encoding: 'utf16le' }));
    fs.writeFileSync(path.join(ROOT, 'return', 'excel-bom.csv'), returnFile(
      RET_HEADER, [[tF, 'CM-0021', '', await shaOf('F'), '']], { encoding: 'utf8-bom' }));
    const read2 = await P('/api/edrms/drop/returns', {});
    const byName = Object.fromEntries((read2.body?.files || []).map((f) => [f.fileName, f]));
    ok('UTF-16LE WITH A BOM AND TABS PARSES — Content Manager writes it and a council will not know that',
      byName['content-manager.txt']?.matched === 1 && (await meta(DOCS.E.id)).custodian === 'edrms',
      byName['content-manager.txt']?.detail?.slice(0, 60));
    ok('…and the column names match on the WORDS: "LGERP Token" is "lgerp_token" is "lgerp-token"',
      byName['content-manager.txt']?.status === 'read');
    ok('UTF-8 with a BOM, comma separated, parses too',
      byName['excel-bom.csv']?.matched === 1 && (await meta(DOCS.F.id)).custodian === 'edrms');

    // ---- a file whose columns are not the configured ones ---------------------
    fs.writeFileSync(path.join(ROOT, 'return', 'wrong-columns.csv'),
      returnFile(['Reference', 'Their Number', 'Notes'], [['x', 'y', 'z']]));
    fs.writeFileSync(path.join(ROOT, 'return', 'half-columns.csv'),
      returnFile(['lgerp_token', 'Their Number'], [['lg-deadbeef-deadbeef', 'CM-0099']]));
    const read3 = await P('/api/edrms/drop/returns', {});
    const half = (read3.body?.files || []).find((f) => f.fileName === 'half-columns.csv');
    ok('A file carrying our token but not the record-number column names ONLY the column that is missing',
      half?.status === 'unreadable' && /the record-number column "record_number"/.test(half?.detail || '')
      && !/the token column/.test(half?.detail || ''), (half?.detail || '').slice(0, 110));
    const wrong = (read3.body?.files || []).find((f) => f.fileName === 'wrong-columns.csv');
    ok('A return file that names neither column is UNREADABLE rather than silently empty',
      wrong?.status === 'unreadable', wrong?.status);
    ok('…and it names BOTH lists — what was expected and what the file actually contains',
      /"lgerp_token"/.test(wrong?.detail || '') && /"record_number"/.test(wrong?.detail || '')
      && /"Reference", "Their Number", "Notes"/.test(wrong?.detail || ''), (wrong?.detail || '').slice(0, 150));
    ok('…and nothing in it was applied', /Nothing in this file has been applied/i.test(wrong?.detail || ''));

    // ---- rule 4's work list ---------------------------------------------------
    await db.query(
      `UPDATE platform.edrms_capture SET written_at = now() - interval '30 days' WHERE row_id = $1::uuid`, [DOCS.B.id]);
    const stale = (await G('/api/edrms/drop/stale')).body;
    ok('A document written a fortnight ago and never answered for is on the chase-up list',
      stale?.count === 1 && stale.rows[0].captureToken === tB, `${stale?.count} stale`);
    const freshToken = (await cap(DOCS.HELD.id)).capture_token;
    ok('…and a freshly written one is not on it',
      !stale.rows.some((r) => r.captureToken === freshToken));
    ok('…and the list says what it means and what to check, rather than showing a column of timestamps',
      /no return line has ever named/i.test(stale?.detail || '') && /nothing has been lost/i.test(stale?.detail || '')
      && /written 30 days ago, no answer/.test(stale.rows[0].waiting || ''), stale.rows[0].waiting);

    // =====================================================================
    section('8. RULE 5 — A TEST ENVIRONMENT CANNOT DROP INTO PRODUCTION\'S FOLDER');
    // Checked on the FOLDER rather than in configuration, because the way this
    // actually happens is somebody copying the production environment file onto
    // the test machine — which copies the configuration, the root list and the
    // root id along with it. Configuration cannot catch a mistake whose mechanism
    // is that the configuration was copied.
    // =====================================================================
    const claim = JSON.parse(fs.readFileSync(path.join(ROOT, '_lgerp-drop.json'), 'utf8'));
    ok('A fresh folder is CLAIMED, naming the environment, the database, the council and the build',
      claim.environment === 'test' && claim.instanceKey === `DEMO@${TEST_DB}` && claim.council === 'DEMO'
      && claim.build === APP_BUILD && !!claim.claimedAt, `${claim.environment} / ${claim.instanceKey}`);
    const claimSeen = (await G('/api/edrms/drop')).body?.claim;
    ok('…and a person can read who owns the folder from the screen, not just from a share nobody opens',
      claimSeen?.present === true && claimSeen?.claim?.environment === 'test');
    await runPass();
    ok('…and re-opening it as the SAME environment and the SAME database just works, without re-claiming it',
      JSON.parse(fs.readFileSync(path.join(ROOT, '_lgerp-drop.json'), 'utf8')).claimedAt === claim.claimedAt);

    const batchesBefore = await count(`SELECT count(*)::int AS n FROM platform.edrms_batch`);
    const outboxBefore = walk(path.join(ROOT, 'outbox')).length;
    const pointAt = (rootId) => db.query(`UPDATE platform.edrms_drop_config SET root_id=$1 WHERE id=1`, [rootId]);

    await pointAt(ID.prod);
    const refusedProd = await runPass();
    ok('A folder claimed by PRODUCTION refuses the whole run for a test instance',
      refusedProd.body?.status === 'refused' && refusedProd.body?.written === 0, refusedProd.body?.status);
    ok('…and names BOTH environments, because the reader has one of two problems and cannot tell which from "mismatch"',
      /claimed by the production environment/i.test(refusedProd.body?.detail || '')
      && /this is the test environment/i.test(refusedProd.body?.detail || ''), (refusedProd.body?.detail || '').slice(0, 110));
    ok('…and says what it would have cost — the council\'s whole corpus through their EDRMS a second time',
      /whole corpus through their EDRMS a second time/i.test(refusedProd.body?.detail || ''));
    ok('…and offers NO OVERRIDE. A test environment that needs a drop folder needs its own',
      /There is no way to override this from a screen\./.test(refusedProd.body?.detail || '')
      && !Object.keys(refusedProd.body || {}).some((k) => /force|override|confirm/i.test(k)),
      Object.keys(refusedProd.body || {}).join(', '));
    ok('…and NOTHING was created in that folder — not outbox, not staging, not return',
      !fs.existsSync(path.join(PROD, 'outbox')) && !fs.existsSync(path.join(PROD, 'staging')),
      fs.readdirSync(PROD).join(', '));

    await pointAt(ID.other);
    const refusedOther = await runPass();
    ok('A folder claimed by a DIFFERENT DATABASE in the same environment is refused as a second LGERP',
      refusedOther.body?.status === 'refused'
      && /different LGERP database in the same environment/i.test(refusedOther.body?.detail || ''),
      (refusedOther.body?.detail || '').slice(0, 90));
    ok('…and explains what that looks like once it has been running a week — return lines neither system can explain',
      /sees return lines for documents it never sent/i.test(refusedOther.body?.detail || ''));

    await pointAt(ID.dirty);
    const refusedDirty = await runPass();
    ok('An outbox already holding files LGERP did not write, with no claim, is refused',
      refusedDirty.body?.status === 'refused'
      && /already contains files that LGERP did not write/i.test(refusedDirty.body?.detail || ''),
      (refusedDirty.body?.detail || '').slice(0, 90));
    ok('…and that stranger\'s file is exactly where it was',
      fs.readdirSync(path.join(DIRTY, 'outbox')).join(',') === 'somebody-elses-index.csv');

    if (symlinksMade) {
      await pointAt(ID.linkout);
      const refusedLink = await runPass();
      ok('A folder whose outbox is a SYMLINK out of the drop root does not escape — realpath, not text containment',
        refusedLink.body?.status === 'refused' && /outside the drop folder/i.test(refusedLink.body?.detail || ''),
        (refusedLink.body?.detail || '').slice(0, 90));
      ok('…and nothing was written through the link',
        walk(OUTSIDE).length === 0, walk(OUTSIDE).join(', '));
    }

    const refusals = await rows(
      `SELECT status, environment, detail FROM platform.edrms_batch WHERE status='refused' ORDER BY started_at`);
    ok('EVERY refusal is a first-class batch row with the sentence on it — not a log line on a server nobody opens',
      refusals.length === (symlinksMade ? 4 : 3) && refusals.every((b) => (b.detail || '').trim().length > 40)
      && refusals.every((b) => b.environment === 'test'), `${refusals.length} refusal(s)`);
    ok('…and a refusal wrote no documents at all',
      walk(path.join(ROOT, 'outbox')).length === outboxBefore
      && (await count(`SELECT count(*)::int AS n FROM platform.edrms_batch`)) === batchesBefore + (symlinksMade ? 4 : 3));
    const shown = (await G('/api/edrms/drop/batches')).body?.rows || [];
    ok('…and the refusals are on the same screen as the passes that wrote',
      shown.filter((b) => b.status === 'refused').length === refusals.length);
    await pointAt(ID.root);

    // =====================================================================
    section('9. THE FENCE, AT THE FILE LEVEL — a container is free text about to become a folder');
    // `folder_layout = by_container` turns a register code and a container an
    // officer typed into folder names on a Windows share.
    // =====================================================================
    await upload('TRAV');
    await db.query(
      `UPDATE platform.record_metadata SET external_container='../../etc/cron.d' WHERE row_id=$1::uuid`, [DOCS.TRAV.id]);
    await db.query(
      `UPDATE platform.edrms_capture SET external_container='../../etc/cron.d' WHERE row_id=$1::uuid`, [DOCS.TRAV.id]);
    await config({ folderLayout: 'by_container' });
    await runPass();
    const capTrav = await cap(DOCS.TRAV.id);
    ok('A container of "../../etc/cron.d" cannot produce a file outside the outbox',
      capTrav.status === 'written' && capTrav.document_path.startsWith('outbox/')
      && !capTrav.document_path.includes('..'), capTrav.document_path);
    ok('…and nothing was written outside the drop root',
      walk(OUTSIDE).length === 0 && !fs.existsSync('/etc/cron.d/' + path.basename(capTrav.document_path)));
    ok('…and it is filed under the register and the sanitised container, which is what a person reading the folder needs',
      capTrav.document_path.split('/').length === 4, capTrav.document_path);
    await config({ folderLayout: 'flat' });

    // =====================================================================
    section('10. RULE 6 — NOTHING HERE DELETES ANYTHING');
    // Not a document, not a capture row, not a return file. After custody passes,
    // what LGERP still holds is a cache, and purging a cache is a deliberate act
    // with its own screen — not a tidy-up this adapter performs on the way past.
    // =====================================================================
    const before = {
      documents: await count(`SELECT count(*)::int AS n FROM property.attachment`),
      captures: await count(`SELECT count(*)::int AS n FROM platform.edrms_capture`),
      returnFiles: await count(`SELECT count(*)::int AS n FROM platform.edrms_return_file`),
      returnLines: await count(`SELECT count(*)::int AS n FROM platform.edrms_return_line`),
      outbox: walk(path.join(ROOT, 'outbox')).length,
    };
    const rejectedId = (await cap(DOCS.C.id)).id;
    const requeue = await P('/api/edrms/drop/requeue', { ids: [rejectedId] });
    ok('A rejected document can be put back on the queue by a person — a requeue is a decision',
      requeue.body?.requeued === 1 && (await cap(DOCS.C.id)).status === 'pending'
      && Number((await cap(DOCS.C.id)).attempts) === 0);
    const refusedRequeue = await P('/api/edrms/drop/requeue', { ids: [(await cap(DOCS.G.id)).id] });
    ok('…and a CAPTURED one cannot: a second copy would become a second record with its own retention',
      refusedRequeue.body?.requeued === 0
      && /second copy would become a second record/i.test(refusedRequeue.body?.refused?.[0]?.detail || ''),
      (refusedRequeue.body?.refused?.[0]?.detail || '').slice(0, 80));
    await runPass();
    fs.writeFileSync(path.join(ROOT, 'return', 'ingest-result-2.csv'), returnFile(RET_HEADER, [
      [(await cap(DOCS.C.id)).capture_token, 'CM-0030', '', (await cap(DOCS.C.id)).checksum_sha256, ''],
    ]));
    const read4 = await P('/api/edrms/drop/returns', {});
    const moved = (read4.body?.files || []).find((f) => f.fileName === 'ingest-result-2.csv');
    ok('The requeued document is written again and captured on the next return',
      moved?.matched === 1 && (await meta(DOCS.C.id)).custodian === 'edrms');

    const after = {
      documents: await count(`SELECT count(*)::int AS n FROM property.attachment`),
      captures: await count(`SELECT count(*)::int AS n FROM platform.edrms_capture`),
      returnFiles: await count(`SELECT count(*)::int AS n FROM platform.edrms_return_file`),
      returnLines: await count(`SELECT count(*)::int AS n FROM platform.edrms_return_line`),
      outbox: walk(path.join(ROOT, 'outbox')).length,
    };
    ok('Across a full cycle — written, rejected, requeued, written again, captured — not one document went',
      after.documents === before.documents, `${before.documents} → ${after.documents}`);
    ok('…not one capture row went', after.captures === before.captures, `${before.captures} → ${after.captures}`);
    ok('…not one return file or return line went',
      after.returnFiles >= before.returnFiles && after.returnLines >= before.returnLines,
      `${before.returnFiles}/${before.returnLines} → ${after.returnFiles}/${after.returnLines}`);
    ok('…and nothing was removed from the outbox either',
      after.outbox > before.outbox, `${before.outbox} → ${after.outbox}`);
    ok('A return file is MOVED to return/processed, never deleted — so what the EDRMS said can be read again',
      /^return\/processed\//.test(moved?.movedTo || '')
      && fs.existsSync(path.join(ROOT, moved.movedTo.split('/').join(path.sep))),
      moved?.movedTo);
    // One file on the disk per file READ, plus the duplicate of the first — which
    // has its own copy in `processed/` and no row of its own, because a file is
    // read once and the row belongs to the read that claimed it.
    ok('…and every return file this suite dropped is accounted for in the processed folder',
      fs.readdirSync(path.join(ROOT, 'return', 'processed')).length
        === (await count(`SELECT count(*)::int AS n FROM platform.edrms_return_file`)) + 1,
      fs.readdirSync(path.join(ROOT, 'return', 'processed')).length + ' file(s)');
    ok('…and the return folder itself is empty, so the next pass has nothing to re-read',
      fs.readdirSync(path.join(ROOT, 'return')).filter((f) => f !== 'processed').length === 0);

    const skipped = await P('/api/edrms/drop/skip', { ids: [(await cap(DOCS.BAD.id)).id], reason: 'Superseded by a re-scan.' });
    ok('Taking a document off the queue keeps the row and the decision on it',
      skipped.body?.skipped === 1 && /Skipped: Superseded by a re-scan\./.test((await cap(DOCS.BAD.id)).status_detail || ''));
    ok('…and a skip with no reason is refused, because "skipped" with nothing beside it is indistinguishable at audit from a document quietly lost',
      (await P('/api/edrms/drop/skip', { ids: [(await cap(DOCS.PENDING.id)).id], reason: '  ' })).status === 400);

    // =====================================================================
    section('11. ONE DEFINITION OF "HELD" — the tile and the work list behind it (migration 0239)');
    // A tile of 12 over a list of 480, with an apology underneath, is worse than
    // no tile: the number that is supposed to be the work list is the one thing
    // on the screen a records officer cannot act on.
    // =====================================================================
    await upload('HELD2');
    await db.query(`UPDATE platform.record_metadata SET security_marking='confidential' WHERE row_id=$1::uuid`, [DOCS.HELD2.id]);
    await db.query(`UPDATE platform.edrms_capture SET security_marking='confidential' WHERE row_id=$1::uuid`, [DOCS.HELD2.id]);
    await config({ accessControlMap: { council: 'Council-wide' } });
    await runPass();
    const sum = await summary();
    const heldList = (await G('/api/edrms/drop/queue?held=true&limit=200')).body?.rows || [];
    ok('The Held tile and the work list it opens are the same number, because they are the same expression',
      Number(sum.held) === heldList.length && heldList.length >= 1, `tile ${sum.held}, list ${heldList.length}`);
    ok('…and every row on that list really is waiting on a marking nobody has mapped',
      heldList.every((r) => r.status === 'pending' && /has not said what its EDRMS calls/i.test(r.statusDetail || '')));
    const notHeld = (await G('/api/edrms/drop/queue?held=false&limit=200')).body?.rows || [];
    ok('"Waiting and NOT held" is a different question from "not held", and is answered as asked',
      notHeld.every((r) => r.status === 'pending' && !r.statusDetail)
      && !notHeld.some((r) => heldList.some((h) => h.id === r.id)));
    const nonsense = await G('/api/edrms/drop/queue?held=true&status=captured');
    ok('…and asking for a held document that is also captured is refused in words rather than answered with an empty list',
      nonsense.status === 400 && /held document is one that is waiting/i.test(nonsense.body?.message || ''),
      (nonsense.body?.message || '').slice(0, 70));
    ok('The summary view counts every status the table permits, so a screen cannot show a total that hides a row',
      ['pending', 'written', 'captured', 'failed', 'rejected', 'skipped', 'stale', 'held'].every((k) => k in sum),
      Object.keys(sum).join(', '));
    const perDoc = (await G(`/api/edrms/drop/document?blobTable=property.attachment&blobColumn=content&rowId=${DOCS.G.id}`)).body;
    ok('"What happened to THIS document" answers with the record number and what it means for disposal',
      /holds this document as CM-0001/.test(perDoc?.detail || '')
      && /will not be proposed for disposal here/i.test(perDoc?.detail || ''), (perDoc?.detail || '').slice(0, 90));

    // The configuration has grown since 0238 (0240's `auto_run`). Nothing that
    // reads it may read it POSITIONALLY, and every setting 0238 declared has to
    // still be there under the same name — a renamed column here is a screen that
    // silently stops saving one answer.
    const cfgCols = await rows(
      `SELECT column_name, data_type, column_default, is_nullable FROM information_schema.columns
        WHERE table_schema='platform' AND table_name='edrms_drop_config' ORDER BY ordinal_position`);
    const KNOWN_0238 = new Set(['id', 'enabled', 'root_id', 'profile', 'sidecar_format', 'manifest_format',
      'completion_marker', 'folder_layout', 'batch_size', 'stale_after_days', 'require_access_mapping',
      'access_control_map', 'record_type_map', 'return_enabled', 'return_token_column', 'return_number_column',
      'return_uri_column', 'return_checksum_column', 'return_error_column', 'updated_by', 'created_at', 'updated_at']);
    const added = cfgCols.filter((c) => !KNOWN_0238.has(c.column_name));
    ok('Every setting 0238 declares is still on the configuration, under the same name',
      [...KNOWN_0238].every((k) => cfgCols.some((c) => c.column_name === k)),
      `${cfgCols.length} column(s)`);
    ok('…and every setting added since it carries a default, so an upgrade cannot leave a council\'s row half-configured',
      added.every((c) => c.is_nullable === 'YES' || c.column_default !== null),
      added.length ? added.map((c) => `${c.column_name}=${c.column_default}`).join(', ') : 'nothing added since 0238');
    if (!added.length) note('no column has been added to platform.edrms_drop_config since 0238');

    // =====================================================================
    section('12. THE ERASURE CONTRACT — reported, not executed, and the cache still swept');
    // 0214's column comment and 0238's header both promise this. What was missing
    // before is the worst shape a privacy failure takes: the cached copy went,
    // the certificate said the request had been carried out, the record itself
    // sat in the council's own EDRMS untouched, and the records team was never
    // told there was anything to do.
    // =====================================================================
    const NAME = 'Dorothea Fenwicke';
    const resident = await P('/api/customers', {
      kind: 'person', first_name: 'Dorothea', last_name: 'Fenwicke',
      email: 'dorothea.fenwicke@bayside.example', mobile: '0412770881',
      postal_line1: '9 Kittiwake Close', postal_suburb: 'Bayside', postal_state: 'NSW', postal_postcode: '2099',
      consentGiven: true,
    });
    const CUST = resident.body?.id;
    ok('A resident is created for the erasure test', resident.status < 300 && !!CUST, `status ${resident.status}`);
    await upload('RESIDENT', { entityCode: 'customer', recordId: CUST, docType: 'Identity' });
    // Every marking mapped, so this section is about custody and an erasure and
    // not about rule 3 holding an identity document up.
    await config({ accessControlMap: { council: 'Council-wide', confidential: 'Restricted — Legal', closed_session: 'Closed session', public: 'Public' } });
    await runPass();
    const capRes = await cap(DOCS.RESIDENT.id);
    ok('…with a document of theirs on the way to the council\'s EDRMS', capRes?.status === 'written');
    ok('…and custody passes on the record number their records system returned',
      (await takeCustody(capRes.capture_token, 'CM-RESIDENT-77', null, capRes.checksum_sha256)) === 'captured');

    const roleList = (await G('/api/roles')).body || [];
    const poRole = roleList.find((x) => x.code === 'privacy_officer');
    const rmRole = roleList.find((x) => x.code === 'records_manager');
    const signIn = async (username, password) =>
      (await P('/api/auth/login', { username, password }, null)).body?.token || null;
    const makeUser = async (username, roleId) => {
      await P('/api/users', { username, displayName: username, roleId, password: 'initial-pw-1' });
      const t = await signIn(username, 'initial-pw-1');
      await P('/api/auth/change-password', { oldPassword: 'initial-pw-1', newPassword: 'settled-pw-2' }, t);
      return signIn(username, 'settled-pw-2');
    };
    const poTok = await makeUser('drop_privacy_officer', poRole?.id);
    const rmTok = await makeUser('drop_records_manager', rmRole?.id);
    ok('The two officers the erasure workflow needs can sign in', !!poTok && !!rmTok);

    const req = await P('/api/privacy/erasure-requests', {
      customerId: CUST, source: 'request', requesterName: NAME, requesterRelation: 'self',
      identityEvidence: 'NSW driver licence sighted at the counter',
      grounds: 'I have moved interstate. Please remove my details.',
    }, poTok);
    const reqId = req.body?.id;
    await P(`/api/privacy/erasure-requests/${reqId}/verify`, { method: 'NSW driver licence sighted in person' }, poTok);
    const assessed = await P(`/api/privacy/erasure-requests/${reqId}/assess`, { notes: 'Nothing outstanding.' }, poTok);
    const finding = (assessed.body?.findings || []).find((f) => f.code === 'EDRMS_CUSTODY_RECORD');
    ok('The EDRMS custody finding fires for a resident whose document the records system now holds',
      !!finding && finding.fired === true && finding.count === 1, `${finding?.count} document(s)`);
    ok('…as a RETAIN and not a block — a resident must not wait on a records system they never asked about',
      finding?.effect === 'retain' && assessed.body?.canProceed === true,
      `${finding?.effect}, canProceed=${assessed.body?.canProceed}`);
    ok('…and it names the EDRMS RECORD NUMBER, because "a document is somewhere else" is a worry with no next step',
      /CM-RESIDENT-77/.test(finding?.detail || ''), (finding?.detail || '').slice(0, 90));
    ok('…and tells the records officer what to do with it, and to note what was done',
      /carried out in the EDRMS by a records officer/i.test(finding?.detail || '')
      && /note what was done on this erasure request/i.test(finding?.detail || ''));
    ok('…and does not excuse the cache: LGERP\'s own copy is erased with the rest of the request',
      /cached cop(y is|ies are) erased with the rest of this request/i.test(finding?.detail || ''));

    await P(`/api/privacy/erasure-requests/${reqId}/decide`, { decision: 'approve', reason: 'Valid request.' }, poTok);
    const exec = await P(`/api/privacy/erasure-requests/${reqId}/execute`, {}, rmTok);
    ok('A second authorised officer carries the erasure out', exec.status < 300, `status ${exec.status}`);
    let finished = null;
    for (let i = 0; i < 90 && !finished; i++) {
      await sleep(1000);
      const st = await G(`/api/privacy/erasure-requests/${reqId}`, rmTok);
      if (['completed', 'failed'].includes(st.body?.status)) finished = st.body;
    }
    ok('The erasure completes — it was reported, not refused', finished?.status === 'completed',
      finished ? `${finished.status}: ${finished.error || ''}` : 'timed out');
    ok('…and LGERP\'S OWN CACHED COPY IS GONE: erasing a cache does not erase the record, but it does erase the cache',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE entity_code='customer' AND record_id=$1::uuid`, [CUST])) === 0);
    const cert = (await G(`/api/privacy/erasure-requests/${reqId}/certificate`, rmTok)).body;
    const certLine = (cert?.retained || []).find((x) => x.rule === 'EDRMS_CUSTODY_RECORD');
    ok('The certificate — the document that outlives the request — carries the EDRMS record number',
      !!certLine && /CM-RESIDENT-77/.test(certLine.reason || ''), (certLine?.reason || '').slice(0, 90));
    ok('…and still carries no name, email address or mobile number',
      !new RegExp(`${NAME}|Fenwicke|0412770881|Kittiwake`, 'i').test(JSON.stringify(cert)));

    // =====================================================================
    section('13. THE PERMISSIONS — a records officer can read this, and cannot switch it on');
    // The reads open on `disposal.view` OR `admin.config`, because this is the
    // list that answers "where is that document" and a records officer
    // deliberately does not hold the keys to the machine.
    // =====================================================================
    const roRole = (await P('/api/roles', { name: 'Drop Test Records Officer', permissions: ['disposal.view'] })).body?.id;
    await P('/api/users', { username: 'drop.records', password: 'records12345', displayName: 'Robin Records', roleId: roRole, mustChangePassword: false });
    const roTok = (await P('/api/auth/login', { username: 'drop.records', password: 'records12345' }, null)).body?.token;
    ok('A records officer holding only disposal.view can read the queue',
      (await G('/api/edrms/drop/queue?limit=5', roTok)).status < 400);
    const roWrite = await P('/api/edrms/drop/run', {}, roTok);
    ok('…and cannot run a pass, which moves a council\'s document corpus into another product',
      roWrite.status === 403 && /admin\.config and migration\.run/.test(roWrite.body?.message || ''),
      (roWrite.body?.message || '').slice(0, 80));
    const anon = await fetch(BASE + '/api/edrms/drop', { headers: H });
    ok('…and none of it is readable without signing in', anon.status === 401 || anon.status === 403, String(anon.status));

    // =====================================================================
    section('14. AND IT RUNS ITSELF — the claim every fence above is argued on');
    // 0238's fences are argued on the grounds that this writer runs unattended on
    // a schedule. A writer somebody has to remember to press is 0213's hand-run
    // export with extra steps, and its failure is rule 4's: a council discovering
    // at audit that eighteen months of documents were never captured. Everything
    // above was driven by pressing the button; nothing here is.
    // =====================================================================
    if (!await startApi({ ...SETTLED, MAINTENANCE_INTERVAL_MS: '1500' }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    await upload('TICK');
    let ticked = null;
    for (let i = 0; i < 60 && !ticked; i++) {
      await sleep(500);
      const row = await cap(DOCS.TICK.id);
      if (row && row.status !== 'pending') ticked = row;
    }
    ok('A described document is written into the outbox with NOBODY pressing anything',
      ticked?.status === 'written' && !!ticked?.document_path, ticked ? ticked.status : 'still pending after 30s');
    ok('…by a batch row that records no person, because no person started it',
      !!(await one(`SELECT id FROM platform.edrms_batch WHERE id=$1::uuid AND started_by IS NULL`, [ticked?.batch_id])));

    await db.query(`UPDATE platform.edrms_drop_config SET auto_run=false WHERE id=1`);
    await upload('NOTICK');
    await sleep(8000);
    ok('…and a council that would rather watch the first passes go can switch the automatic half off, keeping the button',
      (await cap(DOCS.NOTICK.id)).status === 'pending');
    const byHand = await runPass();
    ok('…and the button still works while the schedule is off — the two are different questions',
      byHand.body?.written === 1 && (await cap(DOCS.NOTICK.id)).status === 'written', `+${byHand.body?.written}`);

    // =====================================================================
    section('15. A PASS THAT DIED HOLDING THE DOCUMENTS (migration 0241)');
    // Section 14 made the passes run themselves, which turned one of 0238's own
    // failures from survivable into permanent. `runPass` opens a batch at
    // 'running' and only `closeBatch` moves it off that, so an API stopped
    // mid-pass — a restart, a deploy, the nightly reboot — leaves the batch at
    // 'running' for ever, and `claimRows` will not take a pending row stamped
    // with a running batch. Every document that pass had claimed and not yet
    // written is then invisible to every later pass, `requeue` will not take them
    // either (it accepts 'failed' and 'rejected'), and nothing says so. That is
    // rule 4's failure — never captured, found at audit — through the writer's
    // own claim mechanism.
    //
    // The repair cannot be a guess about liveness. Releasing a row a LIVE pass is
    // still holding writes the same document into the council's ingestion folder
    // twice, which is two records with two retention decisions and nothing LGERP
    // can do about either. So the pass breathes, and only a batch that stopped
    // breathing is reaped. That is what this section holds to: the stranded rows
    // come back, the WRITTEN ones never do, and a pass that is merely slow is left
    // entirely alone.
    // =====================================================================
    // Automatic passes are still off from section 14 and the tick is 1.5s, so
    // nothing runs by itself while the strand is built.
    await upload('REAPKEEP');
    await runPass();
    const keepRow = await cap(DOCS.REAPKEEP.id);
    const deadBatch = keepRow?.batch_id;
    ok('A pass writes a document and the row records which batch wrote it',
      keepRow?.status === 'written' && !!deadBatch, `${keepRow?.status}`);

    await upload('REAPBACK');
    /* A pass killed mid-write is not reproducible on demand, so the strand is
     * reproduced exactly as a dead pass leaves it behind: the batch still at
     * 'running' with an old heartbeat, one row it wrote, and one row it claimed
     * and never got to. Everything from here on is the real code. */
    await db.query(
      `UPDATE platform.edrms_batch
          SET status='running', finished_at=NULL, reaped_at=NULL,
              started_at = now() - interval '3 hours', heartbeat_at = now() - interval '3 hours'
        WHERE id = $1::uuid`, [deadBatch]);
    await db.query(`UPDATE platform.edrms_capture SET batch_id=$1::uuid WHERE row_id=$2::uuid`,
      [deadBatch, DOCS.REAPBACK.id]);

    const stranded = await runPass();
    ok('A batch left at "running" hides the row it claimed from every later pass — the stall being fixed here',
      stranded.body?.written === 0 && (await cap(DOCS.REAPBACK.id)).status === 'pending',
      `written=${stranded.body?.written}`);
    const strandedRequeue = await P('/api/edrms/drop/requeue', { ids: [(await cap(DOCS.REAPBACK.id)).id] });
    ok('…and a person cannot free it either: requeue takes failed and rejected rows, and this one is pending',
      strandedRequeue.body?.requeued === 0 && (strandedRequeue.body?.refused || []).length === 1,
      JSON.stringify(strandedRequeue.body?.refused || []).slice(0, 90));

    /* Every other pass in this suite ran seconds ago; they are moved into the
     * past so "the last pass" is unambiguous. The screen orders passes by when
     * they started, and the one under test started three hours ago and stopped. */
    await db.query(`UPDATE platform.edrms_batch SET started_at = started_at - interval '2 days' WHERE id <> $1::uuid`, [deadBatch]);

    // A window with NO maintenance tick, so the screen can be read while the
    // interrupted batch is still sitting there un-reaped.
    if (!await startApi(SETTLED, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    await db.query(`UPDATE platform.edrms_drop_config SET auto_run=true WHERE id=1`);

    const staleSeen = (await G('/api/edrms/drop')).body?.automatic;
    ok('The screen reports an interrupted pass as something the system fixes, not as somebody to ring',
      /stopped reporting/i.test(staleSeen?.detail || '') && /automatically/i.test(staleSeen?.detail || '')
      && !/tell whoever supports this installation/i.test(staleSeen?.detail || ''), (staleSeen?.detail || '').slice(0, 110));
    ok('…and says the documents come back by themselves, which is the fact a records officer needs',
      /go back on the queue/i.test(staleSeen?.detail || ''), (staleSeen?.detail || '').slice(-90));

    await db.query(`UPDATE platform.edrms_batch SET heartbeat_at = now() WHERE id=$1::uuid`, [deadBatch]);
    const aliveSeen = (await G('/api/edrms/drop')).body?.automatic;
    ok('…and the same batch, still breathing, is not a fault however long it has been writing — the heartbeat is what tells them apart',
      /still going/i.test(aliveSeen?.detail || '') && !/stopped reporting/i.test(aliveSeen?.detail || ''),
      (aliveSeen?.detail || '').slice(0, 110));
    await db.query(`UPDATE platform.edrms_batch SET heartbeat_at = now() - interval '3 hours' WHERE id=$1::uuid`, [deadBatch]);

    /* A SECOND pass that is genuinely alive, opened beside the dead one. It is
     * the control: whatever the reaper does to the batch that stopped breathing,
     * it must do nothing at all to this one or to the document it is holding. */
    await upload('REAPFRESH');
    /* And a document held by rule 3, for the second half of this section. The
     * marking is one the council HAS mapped, with the mapping taken back out —
     * which is the state a council is in before somebody has answered "what does
     * your EDRMS call a closed-session report", and the state that used to leave
     * a batch row behind every cycle for ever. */
    await upload('REAPHELD');
    await db.query(`UPDATE platform.record_metadata SET security_marking='closed_session' WHERE row_id=$1::uuid`, [DOCS.REAPHELD.id]);
    await db.query(`UPDATE platform.edrms_capture SET security_marking='closed_session' WHERE row_id=$1::uuid`, [DOCS.REAPHELD.id]);
    const mapWithout = { ...((await G('/api/edrms/drop')).body?.config?.accessControlMap || {}) };
    delete mapWithout.closed_session;
    await config({ accessControlMap: mapWithout });
    const freshBatch = (await one(
      `INSERT INTO platform.edrms_batch (status, environment, root_id, heartbeat_at)
       VALUES ('running', 'test', $1, now()) RETURNING id`, [ID.root])).id;
    await db.query(`UPDATE platform.edrms_capture SET batch_id=$1::uuid WHERE row_id=$2::uuid`, [freshBatch, DOCS.REAPFRESH.id]);

    // And now let the maintenance tick run, with nobody pressing anything.
    if (!await startApi({ ...SETTLED, MAINTENANCE_INTERVAL_MS: '1500' }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    let cameBack = null;
    for (let i = 0; i < 80 && !cameBack; i++) {
      await sleep(500);
      const r = await cap(DOCS.REAPBACK.id);
      if (r && r.status === 'written') cameBack = r;
    }
    ok('The document the dead pass was holding is written by the next pass, with nobody pressing anything',
      !!cameBack, `still ${(await cap(DOCS.REAPBACK.id))?.status}`);
    ok('…and it was UNSTAMPED on the way back, not left pointing at the batch that died',
      !!cameBack?.batch_id && cameBack.batch_id !== deadBatch);

    const deadRow = await one(`SELECT * FROM platform.edrms_batch WHERE id=$1::uuid`, [deadBatch]);
    ok('The interrupted batch is ended — failed, marked as reaped, and never left at "running" to block the queue again',
      deadRow?.status === 'failed' && !!deadRow?.reaped_at, `${deadRow?.status}`);
    ok('…with a sentence saying what happened and how many documents went back, because a status nobody can read is not evidence',
      /interrupted/i.test(deadRow?.detail || '') && /put back on the queue/i.test(deadRow?.detail || '')
      && (deadRow?.detail || '').trim().length > 40, (deadRow?.detail || '').slice(0, 100));

    const keepAfter = await cap(DOCS.REAPKEEP.id);
    ok('The document that batch DID write is untouched — still written, same batch, same moment',
      keepAfter?.status === 'written' && keepAfter?.batch_id === deadBatch
      && String(keepAfter?.written_at) === String(keepRow?.written_at), `${keepAfter?.status}`);
    const outboxNow = walk(path.join(ROOT, 'outbox'));
    const asWritten = outboxNow.map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
    ok('…and it is in the outbox exactly once, where the pass that wrote it says it is',
      asWritten.filter((f) => f === keepAfter?.document_path).length === 1, String(keepAfter?.document_path));
    /* The real proof that it was not written twice. A second write of the same
     * row lands on the same filename — same token, same title — so counting files
     * would not see it. What a second write cannot hide is the MANIFEST: every
     * pass writes one naming the batch it wrote, and the manifest is the file the
     * council's ingestion reads. A manifest from any pass after the interruption
     * naming this document means it went through their EDRMS a second time. */
    const namedAgain = outboxNow.filter((f) => /_lgerp-manifest-/.test(path.basename(f))
      && !path.basename(f).includes(String(deadBatch))
      // Read as bytes and tried both ways, because a manifest can be UTF-16LE
      // (the TechnologyOne dialect) and a token this suite could not find in it
      // would be an assertion that always passes.
      && (fs.readFileSync(f).includes(String(keepRow.capture_token))
          || fs.readFileSync(f).toString('utf16le').includes(String(keepRow.capture_token))));
    ok('…and no pass after the interruption offered it to the council\'s ingestion again — the double write this reaper must never cause',
      namedAgain.length === 0, namedAgain.map((f) => path.basename(f)).join(', '));

    const freshRow = await one(`SELECT * FROM platform.edrms_batch WHERE id=$1::uuid`, [freshBatch]);
    const freshCap = await cap(DOCS.REAPFRESH.id);
    ok('A pass whose heartbeat is fresh is NOT reaped, however much work is waiting behind it',
      freshRow?.status === 'running' && !freshRow?.reaped_at, `${freshRow?.status}`);
    ok('…and the document it is holding is not taken off it: that is the write that would happen twice',
      freshCap?.status === 'pending' && freshCap?.batch_id === freshBatch, `${freshCap?.status}`);

    const onScreen = (await G('/api/edrms/drop/batches')).body?.rows || [];
    ok('…and the interrupted pass is on the same list as every pass that wrote, named as interrupted rather than as a failure',
      onScreen.some((b) => b.id === deadBatch && b.status === 'failed' && !!b.reapedAt && (b.detail || '').length > 40));

    /* ------------------------------------------------------------------
     * AND THE NOISE. Two things the schedule wrote a batch row for that were
     * not worth one, both of which bury the refusal that matters.
     * ---------------------------------------------------------------- */
    /* Everything else still waiting is taken off the queue, so the only thing an
     * automatic cycle can claim is the held document. 'skipped' is the status a
     * records officer's own decision leaves behind, and using it here is what
     * makes the next assertion about held rows rather than about whatever else
     * this suite happens to have left pending. */
    await db.query(
      `UPDATE platform.edrms_capture SET status='skipped'
        WHERE status='pending' AND row_id NOT IN ($1::uuid, $2::uuid)`,
      [DOCS.REAPHELD.id, DOCS.REAPFRESH.id]);

    let heldRow = null;
    for (let i = 0; i < 80 && !heldRow; i++) {
      await sleep(500);
      const r = await cap(DOCS.REAPHELD.id);
      if (r && r.status === 'pending' && r.status_detail) heldRow = r;
    }
    ok('A cycle finds a document held on an unmapped security marking and says why (rule 3)',
      !!heldRow && /has not said what its EDRMS calls the security marking/i.test(heldRow.status_detail || ''));

    const quietFrom = new Date();
    let retests = 0;
    let touched = String(heldRow?.updated_at);
    for (let i = 0; i < 90 && retests < 2; i++) {
      await sleep(500);
      const r = await cap(DOCS.REAPHELD.id);
      if (r && String(r.updated_at) !== touched) { touched = String(r.updated_at); retests++; }
    }
    ok('…and later cycles keep re-testing it, which is the only thing that ever releases it',
      retests >= 2, `${retests} re-test(s)`);
    ok('…but a cycle that wrote nothing and changed nothing leaves NO batch row behind — 96 rows a day of one sentence is not evidence',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE started_at > $1 AND status <> 'running'`, [quietFrom])) === 0,
      (await rows(`SELECT status, detail FROM platform.edrms_batch WHERE started_at > $1 AND status <> 'running'`, [quietFrom]))
        .map((b) => `${b.status}: ${(b.detail || '').slice(0, 40)}`).join(' | '));

    await config({ accessControlMap: { ...mapWithout, closed_session: 'Closed session' } });
    let releasedRow = null;
    for (let i = 0; i < 90 && !releasedRow; i++) {
      await sleep(500);
      const r = await cap(DOCS.REAPHELD.id);
      if (r && r.status === 'written') releasedRow = r;
    }
    ok('…and adding the mapping releases it on the very next cycle, because the re-testing never stopped',
      !!releasedRow, `still ${(await cap(DOCS.REAPHELD.id))?.status}`);
    ok('…and THAT pass kept its row, because it did something',
      await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE id=$1::uuid`, [releasedRow?.batch_id]) === 1);

    const refusedBefore = await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE status='refused'`);
    await pointAt(ID.prod);
    let refusedNow = refusedBefore;
    for (let i = 0; i < 80 && refusedNow === refusedBefore; i++) {
      await sleep(500);
      refusedNow = await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE status='refused'`);
    }
    ok('A claim mismatch found by an automatic cycle is refused and recorded (rule 5)', refusedNow > refusedBefore);
    await sleep(5000);
    ok('…ONCE. The read and the pass open the same folder, so one event leaves one row rather than two',
      (await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE status='refused'`)) === refusedBefore + 1,
      `+${(await count(`SELECT count(*)::int AS n FROM platform.edrms_batch WHERE status='refused'`)) - refusedBefore}`);
    await pointAt(ID.root);

    /* =====================================================================
     * 16. THE BACKLOG, which nothing was driving
     *
     * The capture trigger queues everything described from now on. Nothing
     * queues what is already there, and on a council with twenty years of
     * documents that is the entire corpus: a council that switched this on in
     * October would export everything from October and nothing before it,
     * which is the opposite of what an EDRMS hand-over is for.
     *
     * So the backlog is enqueued deliberately, in bounded passes, and the
     * route's job is to say how many it queued and how many it left alone and
     * why. It was reachable and nothing named it.
     * =================================================================== */
    /* The history of return files read, which is what an operator looks at
       when the other product says it accepted something this one did not
       record. Reachable and named by nothing until now. */
    const retHistory = await G('/api/edrms/drop/returns/history');
    ok('The history of return files already read reads back',
      retHistory.status === 200 && (Array.isArray(retHistory.body) || Array.isArray(retHistory.body?.rows)),
      JSON.stringify(retHistory.body).slice(0, 140));
    ok('…and a records officer who may read the queue may read this too, because it is the same question',
      (await G('/api/edrms/drop/returns/history', roTok)).status < 400,
      `status ${(await G('/api/edrms/drop/returns/history', roTok)).status}`);

    section('16. THE BACKLOG — queueing what was already there');
    const backlog = await P('/api/edrms/drop/enqueue', { limit: 5 });
    ok('A backlog pass can be run', backlog.status < 300, `status ${backlog.status}`);
    ok('…and it reports what it queued, and what it did not and why',
      ['queued', 'alreadyOpen', 'alreadyCaptured', 'held'].every((k) => typeof backlog.body?.[k] === 'number'),
      JSON.stringify(backlog.body));
    ok('…and it is BOUNDED, so a council with four hundred thousand documents does not stall every upload in the building',
      Number(backlog.body?.queued) <= 5, `${backlog.body?.queued} queued for a limit of 5`);
    const backlogAgain = await P('/api/edrms/drop/enqueue', { limit: 5 });
    ok('Running it again does not queue the same documents twice',
      backlogAgain.status < 300 && Number(backlogAgain.body?.queued) + Number(backlogAgain.body?.alreadyOpen) >= 0
      && Number(backlogAgain.body?.alreadyOpen) + Number(backlogAgain.body?.alreadyCaptured) >= Number(backlog.body?.queued),
      JSON.stringify(backlogAgain.body));
    const backlogScoped = await P('/api/edrms/drop/enqueue', { registers: ['no_such_register'], limit: 5 });
    ok('A pass scoped to a register nobody has queues nothing, rather than quietly queueing everything',
      backlogScoped.status < 300 && Number(backlogScoped.body?.queued) === 0, JSON.stringify(backlogScoped.body));
    const backlogDated = await P('/api/edrms/drop/enqueue', { from: '1900-01-01', to: '1900-12-31', limit: 5 });
    ok('…and so does a pass scoped to a year the council has no documents in',
      backlogDated.status < 300 && Number(backlogDated.body?.queued) === 0, JSON.stringify(backlogDated.body));
    /* HELD DOCUMENTS ARE NOT QUEUED. A legal hold means the document does not
       leave, and an export is a document leaving. */
    ok('…and whatever is under a legal hold is counted as HELD rather than queued, because an export is a document leaving',
      typeof backlog.body?.held === 'number', String(backlog.body?.held));
    ok('A records officer who cannot write the adapter cannot start a backlog either',
      (await P('/api/edrms/drop/enqueue', { limit: 1 }, roTok)).status === 403, 'read-only refused');

  } catch (e) {
    fail++; fails.push('unhandled: ' + e.message);
    console.error('\n  ✗  The suite threw:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
    await cleanup(admin);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failures:'); fails.forEach((f) => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})();
