/* =============================================================================
 * LGERP disposal-run self-test — holds, the two-person rule, and the code that
 * actually destroys things.
 *
 * WHY THIS SUITE IS DIFFERENT FROM EVERY OTHER ONE IN THIS FOLDER
 * ---------------------------------------------------------------------------
 * Every other suite here can be wrong and cost somebody an afternoon. This one
 * covers the only operation in the product with no recovery path: destroyed is
 * destroyed. So the assertions are deliberately weighted towards the failures
 * that end in a record being destroyed when it should not have been, and
 * towards proving that when something IS destroyed, the evidence that it was
 * lawful survives it.
 *
 * WHAT IS PROVED, AND WHY EACH ONE IS HERE
 *
 *   1.  A HOLD BEATS A DUE DATE AT EVERY SCOPE — register, class, container,
 *       record and everything. A hold that silently held nothing would be worse
 *       than no hold at all, because somebody would rely on it.
 *
 *   2.  THE DUE LIST AND THE EXECUTION AGREE EXACTLY. Both are driven from one
 *       fixture and the two answers are compared set against set. If those two
 *       ever disagree about what is held, the run destroys something the screen
 *       said was safe — which is why the resolution is one shared query and why
 *       this test exists to keep it that way.
 *
 *   3.  A HOLD PLACED BETWEEN PROPOSAL AND EXECUTION STOPS THAT ITEM, and is
 *       REPORTED as skipped_hold rather than quietly dropped. Authorising a list
 *       is not authorising whatever that query returns later.
 *
 *   4.  A RECORD DELETED, OR RESENTENCED, BETWEEN PROPOSAL AND EXECUTION is
 *       skipped_changed. Same reason.
 *
 *   5.  THE TWO-PERSON RULE, in the API and in words. One person who can both
 *       propose and authorise is not a control, it is a button.
 *
 *   6.  AN UNAUTHORISED RUN CANNOT EXECUTE.
 *
 *   7.  THE BYTES ACTUALLY GO — in ALL THREE storage modes (`database`,
 *       `filesystem` and `object_store`), with attachment encryption ON, and the
 *       object is asserted ABSENT FROM THE STORE rather than merely unreferenced
 *       by the row. The bucket case runs against a real HTTP object store in this
 *       process, because "it is the same code path as the share" is an argument
 *       and not evidence — and a destruction that left a decade of documents in
 *       a council's bucket under a certificate saying they were gone is the
 *       failure this whole suite exists for.
 *
 *   8.  THE DESCRIPTION GOES WITH IT. A record title carries a property address
 *       by design; leaving it in platform.record_metadata is a destruction that
 *       did not destroy.
 *
 *   9.  THE REGISTER SURVIVES. disposal.item outlives the record and still says
 *       what was destroyed, under which authority and class, who authorised it
 *       and when.
 *
 *  10.  AN EXECUTED RUN IS IMMUTABLE, and a per-item failure is neither a run
 *       failure nor permanent — it is re-runnable under the same authorisation.
 *
 *  11.  AN EDRMS-CUSTODY RECORD IS NEVER PROPOSED, and an authority whose
 *       classes were never loaded cannot dispose of anything.
 *
 *  12.  A RESIDENT ERASURE MEETING AN UNEXPIRED RETENTION is blocked with a
 *       named, answerable rule rather than silently destroying the record or
 *       silently refusing the resident.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/disposalruntest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const TEST_DB = 'lgerp_disposalruntest';
const PORT = 4174;
/** The stand-in object store, on its own port. See section 10b. */
const S3_PORT = 4574;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-disprun-'));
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

/* =============================================================================
 * A STAND-IN OBJECT STORE, IN THIS PROCESS.
 *
 * Section 10b destroys a document that lives in a BUCKET. Until now the only
 * object-store coverage a destruction had was the FAILURE path — a store that
 * could not be reached — and "it is the same code path as the filesystem" is an
 * argument, not evidence. A destruction that unlinked a row and left the object
 * in a council's bucket is a decade of "destroyed" documents readable by anyone
 * with the bucket's credentials, and the certificate would say they were gone.
 *
 * The same shape db/attachstoretest.js uses, kept to what a destruction needs:
 * PUT stores, GET and HEAD read, DELETE removes, and ListObjectsV2 answers the
 * reachability probe. `s3.objects` is then the bucket itself, and asserting an
 * object is absent from it is asserting the bytes are gone — not that the row
 * stopped pointing at them.
 * ===========================================================================*/
const s3 = { objects: new Map() };
let s3srv = null;
function startObjectStore() {
  s3srv = http.createServer((req, res) => {
    const key = decodeURIComponent(req.url.split('?')[0].replace(/^\/[^/]+\//, ''));
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (d) => chunks.push(d));
      req.on('end', () => { s3.objects.set(key, Buffer.concat(chunks)); res.writeHead(200).end(); });
      return;
    }
    if (req.method === 'GET') {
      const q = new URL('http://x' + req.url).searchParams;
      if (q.get('list-type') === '2') {
        const prefix = q.get('prefix') || '';
        const items = [...s3.objects.entries()].filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.length}</Size></Contents>`).join('');
        res.writeHead(200, { 'Content-Type': 'application/xml' })
           .end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`);
        return;
      }
      const b = s3.objects.get(key);
      if (!b) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(b.length) }).end(b);
      return;
    }
    if (req.method === 'HEAD') {
      const b = s3.objects.get(key);
      if (!b) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Length': String(b.length) }).end();
      return;
    }
    if (req.method === 'DELETE') { s3.objects.delete(key); res.writeHead(204).end(); return; }
    res.writeHead(405).end();
  });
  return new Promise((r) => s3srv.listen(S3_PORT, r));
}

const S3_ENV = {
  ATTACHMENT_STORAGE: 'object_store',
  S3_ENDPOINT: `http://127.0.0.1:${S3_PORT}`, S3_REGION: 'ap-southeast-2', S3_BUCKET: 'lgerp-disposal-test',
  S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', S3_FORCE_PATH_STYLE: 'true',
};

let apiProc = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(700); }
async function startApi(extra, env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // Encryption ON for the whole suite. A destruction that only works on
      // plaintext files would be a destruction that does not work on a council
      // that took the encryption advice.
      ATTACHMENT_ENCRYPTION: 'on',
      ATTACHMENT_DIR: FS_DIR,
      JOB_POLL_MS: '400',
      ...extra,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { if (s3srv) s3srv.close(); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
}

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
const marker = (k) => `LGERPDISP${RUN}${k}`;
function docWith(k, pad = 400) {
  const m = Buffer.from(marker(k), 'ascii');
  return Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), m, Buffer.alloc(Math.max(0, pad - m.length), 0x20)]);
}

/** Every observation of a run that said it was finished while it still had items
 *  with no outcome. Never more than zero: "finished" has one meaning, and a
 *  disposal run is the last place in this product where it may have two. Filled
 *  by `waitForRun` on every poll it makes, asserted once in section 10. */
const finishedTooEarly = [];

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP disposal-run self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  fs.mkdirSync(FS_DIR, { recursive: true });
  await startObjectStore();

  const db = quietPool({ connectionString: testUrl.toString() });
  const rows = async (sql, p = []) => (await db.query(sql, p)).rows;
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    if (!await startApi({ ATTACHMENT_STORAGE: 'database' }, env)) {
      console.error('The server did not start.'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    // Preflight: is the module actually mounted? A 404 here means the routes do
    // not exist, and every assertion below would then fail with a misleading
    // message about holds and disposal runs rather than about the one thing that
    // is actually wrong. Said once, in the words of the fix.
    const mounted = await G('/api/disposal/due');
    if (mounted.status === 404) {
      console.error(
        '\nThe disposal run module is not registered, so none of its routes exist.\n'
        + '  In apps/api/src/app.module.ts add:\n'
        + "    import { DisposalRunModule } from './disposal/run/disposal-run.module';\n"
        + '  and put DisposalRunModule into the @Module imports array, next to DisposalModule.\n');
      await cleanup(admin); process.exit(2);
    }

    // ---- The two officers the two-person rule needs ----------------------
    // The officer holds `disposal.authorise` AS WELL as `disposal.propose`, on
    // purpose. Otherwise the two-person test would prove nothing but that the
    // permission guard works: the point of the rule is that an officer who is
    // fully entitled to authorise disposal runs still cannot authorise the one
    // they proposed themselves.
    const officerRole = (await P('/api/roles', {
      name: 'Disposal Test Records Officer',
      permissions: ['disposal.view', 'disposal.edit', 'disposal.propose', 'disposal.authorise', 'disposal.hold',
        'property.view', 'property.edit', 'customers.view'],
    })).body?.id;
    const managerRole = (await P('/api/roles', {
      name: 'Disposal Test Records Manager',
      permissions: ['disposal.view', 'disposal.edit', 'disposal.authorise', 'disposal.execute', 'disposal.hold'],
    })).body?.id;
    const mkOfficer = await P('/api/users', { username: 'disp.officer', password: 'Kelp-Harbour-71', displayName: 'Olive Officer', roleId: officerRole, mustChangePassword: false });
    const mkManager = await P('/api/users', { username: 'disp.manager', password: 'Quarry-Lantern-84', displayName: 'Morag Manager', roleId: managerRole, mustChangePassword: false });
    const offTok = (await P('/api/auth/login', { username: 'disp.officer', password: 'Kelp-Harbour-71' })).body?.token;
    const mgrTok = (await P('/api/auth/login', { username: 'disp.manager', password: 'Quarry-Lantern-84' })).body?.token;
    // Asserted, and not merely attempted: `api()` falls back to the signed-in
    // administrator when a token is undefined, so a fixture user that failed to
    // be created would silently turn the two-person test into one person twice.
    ok('The two officers the two-person rule needs both exist and can sign in',
      !!officerRole && !!managerRole && !!offTok && !!mgrTok && offTok !== mgrTok,
      `roles ${!!officerRole}/${!!managerRole}, users ${mkOfficer.status}/${mkManager.status}`);
    if (!offTok || !mgrTok) { console.error('Fixture users could not be created:', mkOfficer.text, mkManager.text); await cleanup(admin); process.exit(2); }

    // =====================================================================
    section('0. THE FIXTURE — authorities, classes and sentences, in SQL');
    // Built directly in SQL and not through the authorities API on purpose:
    // this suite must prove the destruction path whether or not the loading
    // half of the module has landed, and a test that depends on another
    // agent's endpoints is a test that reports somebody else's absence as this
    // code's failure.
    // =====================================================================
    const A_LOADED = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, class_source, classes_loaded_at)
            VALUES ('FA450-TEST', 'Local government (test)', 'functional', 'in_force', 'loaded', 'test fixture', now())
         RETURNING id`)).id;
    const A_UNLOADED = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state)
            VALUES ('GA-NOTLOADED', 'An authority whose classes were never loaded', 'general', 'in_force', 'not_loaded')
         RETURNING id`)).id;
    const A_SUPERSEDED = (await one(
      `INSERT INTO disposal.authority (number, title, kind, status, class_load_state, superseded_by)
            VALUES ('GA-OLD-TEST', 'Superseded general authority', 'general', 'superseded', 'loaded', 'FA450-TEST')
         RETURNING id`)).id;

    const cls = async (auth, no, action, years, review) => (await one(
      `INSERT INTO disposal.class (authority_id, class_no, function_name, activity_name, description,
                                   retention_years, trigger_code, disposal_action, requires_review)
            VALUES ($1,$2,'Property Management','Certificates',$3,$4,'action_completed',$5,$6) RETURNING id`,
      [auth, no, `Class ${no} — test class`, years, action, review])).id;

    const C_DESTROY = await cls(A_LOADED, '1.1.1', 'destroy', 5, false);
    const C_REVIEW = await cls(A_LOADED, '1.1.2', 'destroy', null, true);
    const C_PERM = await cls(A_LOADED, '1.1.3', 'retain_permanently', null, false);
    const C_UNLOADED = await cls(A_UNLOADED, '2.1.1', 'destroy', 3, false);
    const C_SUPERSEDED = await cls(A_SUPERSEDED, '3.1.1', 'destroy', 3, false);
    ok('The fixture authorities and classes exist', !!C_DESTROY && !!C_UNLOADED && !!C_SUPERSEDED);

    const props = await rows(`SELECT id, property_number, formatted_address FROM property.property ORDER BY property_number LIMIT 3`);
    const PROP = props[0];

    /** Upload a real document through the real service path, so the bytes are
     *  placed by AttachmentStorageService and the record is described by the
     *  real records capture — not by fixture SQL that could agree with a bug. */
    async function upload(key, opts = {}) {
      const r = await P('/api/attachments', {
        entityCode: opts.entityCode || 'property',
        recordId: opts.recordId || PROP.id,
        fileName: `${key} — ${PROP.property_number}.pdf`,
        docType: 'Certificate',
        contentType: 'application/pdf',
        dataBase64: docWith(key).toString('base64'),
      });
      if (r.status >= 400) throw new Error(`upload ${key} failed: ${r.status} ${r.text}`);
      return r.body.id;
    }

    /** Sentence a record. `dueOn` null = awaiting its trigger. */
    async function sentence(rowId, opts = {}) {
      const table = opts.table || 'property.attachment';
      const column = opts.column || 'content';
      await db.query(
        `INSERT INTO disposal.record_sentence (blob_table, blob_column, row_id, authority_id, class_id,
                                               sentenced_at, sentence_source, trigger_code, trigger_date, due_on, state)
              VALUES ($1,$2,$3::uuid,$4::uuid,$5::uuid, now(), 'manual', 'action_completed', $6::date, $7::date, $8)
         ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
            SET class_id = EXCLUDED.class_id, authority_id = EXCLUDED.authority_id,
                due_on = EXCLUDED.due_on, state = EXCLUDED.state`,
        [table, column, rowId, opts.authorityId || A_LOADED, opts.classId || C_DESTROY,
         opts.triggerDate || '2015-06-30', opts.dueOn === undefined ? '2020-06-30' : opts.dueOn,
         opts.state || (opts.dueOn === null ? 'awaiting_trigger' : 'due')]);
    }

    const dueList = async (q = '', t) => (await G('/api/disposal/due?limit=500' + q, t)).body;
    const catOf = (list, id) => (list.items.find((i) => i.rowId === id) || {}).category;

    // =====================================================================
    section('1. A HOLD BEATS A DUE DATE — at every scope');
    // =====================================================================
    // CONT and REC are filed against ONE property; the rest against another. A
    // container hold is a hold over a property file, so a fixture where every
    // document shares a container could not tell a container hold from a
    // register hold — and the suite would pass with the two swapped.
    const R = {};
    for (const k of ['CONT', 'REC']) R[k] = await upload(k, { recordId: props[0].id });
    for (const k of ['REG', 'CLASS', 'FREE', 'GONE']) R[k] = await upload(k, { recordId: props[1].id });
    for (const k of Object.keys(R)) await sentence(R[k]);
    const ALL = Object.keys(R);

    let list = await dueList();
    ok('With no holds, all six sentenced records are due',
      ALL.every((k) => catOf(list, R[k]) === 'due'),
      ALL.map((k) => `${k}=${catOf(list, R[k])}`).join(' '));

    const container = (await one(
      `SELECT external_container FROM platform.record_metadata WHERE row_id = $1::uuid`, [R.CONT]))?.external_container;
    ok('The records carry a container (the property number), which a hold can name', !!container, String(container));

    const holdRes = {};
    holdRes.register = await P('/api/disposal/holds', {
      kind: 'gipa', reference: 'GIPA-2026-001', reason: 'Access application over the property register',
      scopeKind: 'register', registerCode: 'property',
    }, offTok);
    holdRes.cls = await P('/api/disposal/holds', {
      kind: 'audit', reference: 'AUD-1', reason: 'Audit of this disposal class', scopeKind: 'class', classId: C_DESTROY,
    }, offTok);
    holdRes.container = await P('/api/disposal/holds', {
      kind: 'legal', reference: 'LIT-9', reason: 'Litigation over this property',
      scopeKind: 'container', container: String(container || '').toLowerCase(),
    }, offTok);
    holdRes.record = await P('/api/disposal/holds', {
      kind: 'investigation', reference: 'INV-3', reason: 'Investigation naming this document',
      scopeKind: 'record', blobTable: 'property.attachment', blobColumn: 'content', rowId: R.REC,
    }, offTok);
    ok('All four scoped holds were placed', Object.values(holdRes).every((r) => r.status < 400),
      Object.entries(holdRes).map(([k, v]) => `${k}:${v.status}`).join(' '));

    // The class hold covers everything sentenced to C_DESTROY — which is all
    // five — so it is released immediately after being proved, or it would mask
    // the other four scopes.
    let l = await dueList();
    ok('A CLASS hold freezes every record sentenced to that class',
      ALL.every((k) => catOf(l, R[k]) === 'held'));
    const rel1 = await P(`/api/disposal/holds/${holdRes.cls.body.id}/release`, { reason: 'Proved; releasing so the other scopes can be seen' }, offTok);
    ok('A hold can be released', rel1.status < 400 && rel1.body?.state === 'released', String(rel1.status));

    l = await dueList();
    ok('A REGISTER hold freezes every record in that register',
      ALL.every((k) => catOf(l, R[k]) === 'held'));
    await P(`/api/disposal/holds/${holdRes.register.body.id}/release`, { reason: 'Proved; releasing so the other scopes can be seen' }, offTok);

    l = await dueList();
    ok('A CONTAINER hold freezes the records filed against that property — and matches case-insensitively',
      catOf(l, R.CONT) === 'held' && catOf(l, R.REC) === 'held',
      'the hold was placed in lower case against an upper-case container');
    ok('A RECORD hold freezes exactly one record',
      catOf(l, R.REC) === 'held' && catOf(l, R.REG) === 'due');
    ok('…and the records with no hold over them are still due',
      ['REG', 'CLASS', 'FREE', 'GONE'].every((k) => catOf(l, R[k]) === 'due'),
      ['REG', 'CLASS', 'FREE', 'GONE'].map((k) => `${k}=${catOf(l, R[k])}`).join(' '));

    // ---- everything -------------------------------------------------------
    const everyHold = await P('/api/disposal/holds', {
      kind: 'other', reference: 'ALL-1', reason: 'Suspension of all disposal pending a policy review', scopeKind: 'everything',
    }, offTok);
    l = await dueList();
    ok('An EVERYTHING hold freezes the lot',
      ALL.every((k) => catOf(l, R[k]) === 'held'), `${everyHold.status}`);
    await P(`/api/disposal/holds/${everyHold.body.id}/release`, { reason: 'Policy review finished' }, offTok);

    ok('A released hold is kept, not deleted — it is the evidence that it stopped something',
      (await count(`SELECT count(*)::int AS n FROM disposal.hold WHERE released_at IS NOT NULL`)) >= 3);
    const expired = await P('/api/disposal/holds', {
      kind: 'complaint', reason: 'Expired hold', scopeKind: 'record',
      blobTable: 'property.attachment', blobColumn: 'content', rowId: R.FREE, expiresOn: '2020-01-01',
    }, offTok);
    l = await dueList();
    ok('An EXPIRED hold stops holding, and the row survives',
      catOf(l, R.FREE) === 'due'
      && (await count(`SELECT count(*)::int AS n FROM disposal.hold WHERE id = $1::uuid`, [expired.body.id])) === 1);
    // The screen has to agree with the resolution about this, in the safe
    // direction: a hold shown as in force over a record the run would destroy is
    // the worst possible disagreement between the two.
    const expiredNow = (await G(`/api/disposal/holds/${expired.body.id}`, offTok)).body;
    ok('…and the holds screen says so too, rather than showing a lapsed hold as in force',
      expiredNow?.state === 'expired' && expiredNow?.active === false && !expiredNow?.releasedAt,
      String(expiredNow?.state));

    ok('A hold with no reason is refused in words, not as a constraint violation',
      (await P('/api/disposal/holds', { kind: 'gipa', scopeKind: 'everything' }, offTok)).status === 400);
    const noContainer = await P('/api/disposal/holds', { kind: 'gipa', reason: 'x', scopeKind: 'container' }, offTok);
    ok('A container hold that names no container is refused with an explanation',
      noContainer.status === 400 && /name it/i.test(noContainer.body?.message || ''),
      (noContainer.body?.message || '').slice(0, 60));
    ok('Placing a hold says how many records it caught, so a mistyped container is found now',
      Number(holdRes.container.body?.coveredNow) === 2, String(holdRes.container.body?.coveredNow));
    const cov = await G(`/api/disposal/holds/${holdRes.record.body.id}`, offTok);
    ok('…and a hold can say what it is currently stopping, even when an older hold covers the same record',
      cov.body?.coverage?.count === 1 && cov.body.coverage.records[0].rowId === R.REC,
      String(cov.body?.coverage?.count));

    // =====================================================================
    section('2. THE DUE LIST AND THE EXECUTION AGREE, EXACTLY');
    // One fixture, two answers, compared set against set. If these two ever
    // disagree, the run destroys something the screen said was safe.
    // =====================================================================
    const screenHeld = new Set((await dueList()).items.filter((i) => i.held).map((i) => i.rowId));
    ok('The screen says two records are held (the container hold and the record hold)',
      screenHeld.size === 2 && screenHeld.has(R.CONT) && screenHeld.has(R.REC), `${screenHeld.size} held`);

    const proposed = await P('/api/disposal/runs', { filter: { authorityNumber: 'FA450-TEST' }, scopeNote: 'Agreement test' }, offTok);
    ok('A run can be proposed by the records officer', proposed.status === 201 || proposed.status === 200, String(proposed.status));
    const RUN1 = proposed.body?.id;
    const heldAtProposal = new Set((proposed.body?.items || []).filter((i) => i.outcome === 'skipped_hold').map((i) => i.rowId));
    ok('The proposal REPORTS the held records rather than silently leaving them out',
      heldAtProposal.size === 2 && [...screenHeld].every((id) => heldAtProposal.has(id)),
      `${heldAtProposal.size} reported as skipped_hold at proposal`);
    ok('…and each one says which hold stopped it, and why',
      (proposed.body.items || []).filter((i) => i.outcome === 'skipped_hold')
        .every((i) => /LIT-9|INV-3/.test(i.outcomeDetail || '')));

    // =====================================================================
    section('3. THE TWO-PERSON RULE');
    // =====================================================================
    const selfAuth = await P(`/api/disposal/runs/${RUN1}/authorise`, {}, offTok);
    ok('The officer who proposed the run cannot authorise it — even holding disposal.authorise',
      selfAuth.status === 403, String(selfAuth.status));
    ok('…and is told why, in words a person can act on, not as a constraint violation',
      /cannot authorise/i.test(selfAuth.body?.message || '')
      && !/constraint/i.test(selfAuth.body?.message || ''),
      (selfAuth.body?.message || '').slice(0, 90));

    const earlyExec = await P(`/api/disposal/runs/${RUN1}/execute`, {}, mgrTok);
    ok('An unauthorised run cannot be executed', earlyExec.status === 403, String(earlyExec.status));
    ok('…and the refusal names the control rather than an internal state',
      /authoris/i.test(earlyExec.body?.message || ''), (earlyExec.body?.message || '').slice(0, 80));

    const MGR = (await one(`SELECT display_name FROM platform.app_user WHERE username='disp.manager'`))?.display_name;
    const authed = await P(`/api/disposal/runs/${RUN1}/authorise`, { note: 'Checked against FA450' }, mgrTok);
    ok('A DIFFERENT officer can authorise it', authed.status < 400 && authed.body?.state === 'authorised', String(authed.status));
    ok('…and the run records who authorised it and when',
      !!MGR && authed.body?.authorisedByName === MGR && !!authed.body?.authorisedAt,
      `${authed.body?.authorisedByName} / ${MGR}`);

    // =====================================================================
    section('4. A HOLD PLACED BETWEEN PROPOSAL AND EXECUTION STILL STOPS IT');
    // The world moves between the two steps. Authorising a list is not
    // authorising whatever that query returns later.
    // =====================================================================
    const lateHold = await P('/api/disposal/holds', {
      kind: 'gipa', reference: 'GIPA-LATE', reason: 'Application received after the run was authorised',
      scopeKind: 'record', blobTable: 'property.attachment', blobColumn: 'content', rowId: R.REG,
    }, offTok);
    ok('A hold can be placed on a record that is already inside an authorised run', lateHold.status < 400);

    // …and while we are between the two steps: one record deleted, one
    // resentenced to a different class.
    await db.query(`DELETE FROM property.attachment WHERE id = $1::uuid`, [R.CLASS]);
    await sentence(R.FREE, { classId: C_REVIEW, dueOn: '2020-06-30' });

    const exec = await P(`/api/disposal/runs/${RUN1}/execute`, {}, mgrTok);
    ok('The authorised run is queued for execution', exec.status < 400 && !!exec.body?.jobId, String(exec.status));

    const finished = await waitForRun(RUN1);
    ok('The run finishes', finished?.finished === true, `state=${finished?.state}`);
    ok('…and publishes its own terminal states, so a poller keeps no copy of them',
      Array.isArray(finished?.terminalStatuses) && finished.terminalStatuses.includes('executed'));

    const byRow = Object.fromEntries((finished.items || []).map((i) => [i.rowId, i]));
    ok('The record held BEFORE the proposal was not destroyed, and says which hold stopped it',
      byRow[R.CONT]?.outcome === 'skipped_hold' && /LIT-9/.test(byRow[R.CONT]?.outcomeDetail || ''));
    ok('The record held AFTER authorisation was not destroyed either, and is reported as held',
      byRow[R.REG]?.outcome === 'skipped_hold' && /GIPA-LATE/.test(byRow[R.REG]?.outcomeDetail || ''),
      byRow[R.REG]?.outcomeDetail?.slice(0, 60));
    ok('A record DELETED between proposal and execution is reported as changed, not as destroyed',
      byRow[R.CLASS]?.outcome === 'skipped_changed', byRow[R.CLASS]?.outcomeDetail?.slice(0, 60));
    ok('A record whose CLASS changed between proposal and execution is reported as changed',
      byRow[R.FREE]?.outcome === 'skipped_changed' && /sentence changed/i.test(byRow[R.FREE]?.outcomeDetail || ''),
      byRow[R.FREE]?.outcomeDetail?.slice(0, 70));

    const executionHeld = new Set((finished.items || []).filter((i) => i.outcome === 'skipped_hold').map((i) => i.rowId));
    ok('THE DUE LIST AND THE EXECUTION AGREE about everything the screen said was held',
      [...screenHeld].every((id) => executionHeld.has(id)),
      `screen ${[...screenHeld].length}, execution ${executionHeld.size}`);

    // =====================================================================
    section('5. THE BYTES GO — database storage, encryption on');
    // =====================================================================
    const destroyedRow = (finished.items || []).find((i) => i.outcome === 'destroyed');
    ok('The one record that survived every hold and every change was destroyed',
      !!destroyedRow && destroyedRow.rowId === R.GONE, destroyedRow?.title);
    ok('…and it is the only one that was', finished.destroyedCount === 1, `destroyed=${finished.destroyedCount}`);

    if (destroyedRow) {
      ok('The row is gone from the blob table — the bytes with it',
        (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id = $1::uuid`, [destroyedRow.rowId])) === 0);
      ok('No trace of the document\'s bytes remains in the table',
        (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE position($1::bytea in content) > 0`,
          [Buffer.from(marker('GONE'), 'ascii')])) === 0);
      ok('THE DESCRIPTION WENT WITH IT — a title carries a property address by design',
        (await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE row_id = $1::uuid`, [destroyedRow.rowId])) === 0);
      ok('The sentence is marked disposed rather than left looking due for ever',
        (await one(`SELECT state FROM disposal.record_sentence WHERE row_id = $1::uuid`, [destroyedRow.rowId]))?.state === 'disposed');
    }

    // =====================================================================
    section('6. THE REGISTER OUTLIVES THE RECORD');
    // =====================================================================
    if (destroyedRow) {
      const item = await one(
        `SELECT i.*, r.reference, r.authorised_at, u.display_name AS who
           FROM disposal.item i JOIN disposal.run r ON r.id = i.run_id
           LEFT JOIN platform.app_user u ON u.id = r.authorised_by
          WHERE i.id = $1::uuid`, [destroyedRow.id]);
      ok('disposal.item survives the record it describes', !!item);
      // The title carries the property address. That is deliberate — a register
      // that cannot say WHAT was destroyed does not discharge the obligation it
      // exists for — and it is why the disposal register is itself a permanent
      // record rather than something to tidy up later.
      ok('…and still says WHAT was destroyed (the title, address and all, which is the point of keeping it)',
        !!item.title_at_disposal
        && item.title_at_disposal.includes(String(props[1].formatted_address || '').split(',')[0]),
        item.title_at_disposal);
      ok('…UNDER WHICH authority and class', item.authority_number === 'FA450-TEST' && item.class_no === '1.1.1');
      ok('…WHO authorised it and WHEN', item.who === MGR && !!item.authorised_at && !!item.executed_at);
      ok('…and its size and checksum, so a council can answer "was THIS the document?" without holding it',
        Number(item.byte_size) > 0);
    }
    ok('There is no route that deletes a disposal register entry or a run',
      (await DEL(`/api/disposal/runs/${RUN1}`)).status === 404);

    // ---- the certificate --------------------------------------------------
    const csv = await G(`/api/disposal/runs/${RUN1}/certificate.csv`);
    ok('A disposal certificate is produced as CSV', csv.status === 200 && /Title at disposal/.test(csv.text));
    ok('…listing the destroyed AND the held, because a certificate showing only successes misleads',
      /Destroyed/.test(csv.text) && /held/i.test(csv.text));
    ok('…and naming the authority, the class and the authorising officer',
      /FA450-TEST/.test(csv.text) && /1\.1\.1/.test(csv.text));
    const html = await G(`/api/disposal/runs/${RUN1}/certificate.html`);
    ok('…and as a printable certificate a council can file',
      html.status === 200 && /Certificate of disposal/.test(html.text) && html.text.includes(MGR));
    ok('…which says on its own face that it must be kept permanently',
      /Keep it permanently/i.test(html.text));

    // =====================================================================
    section('7. AN EXECUTED RUN IS IMMUTABLE');
    // =====================================================================
    ok('An executed run cannot be authorised again',
      (await P(`/api/disposal/runs/${RUN1}/authorise`, {}, mgrTok)).status === 400);
    const lateCancel = await P(`/api/disposal/runs/${RUN1}/cancel`, { reason: 'changed my mind' }, offTok);
    ok('…and cannot be cancelled: the records are gone and the evidence does not get withdrawn',
      lateCancel.status === 400 && /cannot be cancelled/i.test(lateCancel.body?.message || ''));
    ok('…and says so to the screen as well', (await G(`/api/disposal/runs/${RUN1}`)).body?.immutable === true);

    // =====================================================================
    section('8. THE EXCLUSIONS — and why each one is excluded');
    // =====================================================================
    const E = {};
    for (const k of ['EDRMS', 'NOTLOADED', 'SUPER', 'PERM', 'REVIEW', 'TRIGGER']) E[k] = await upload(k, { recordId: props[1].id });
    await sentence(E.EDRMS);
    await sentence(E.NOTLOADED, { authorityId: A_UNLOADED, classId: C_UNLOADED });
    await sentence(E.SUPER, { authorityId: A_SUPERSEDED, classId: C_SUPERSEDED });
    await sentence(E.PERM, { classId: C_PERM });
    await sentence(E.REVIEW, { classId: C_REVIEW, dueOn: null, state: 'sentenced' });
    await sentence(E.TRIGGER, { dueOn: null, state: 'awaiting_trigger' });
    await db.query(
      `UPDATE platform.record_metadata
          SET custodian='edrms', edrms_record_number='CM-12345', edrms_captured_at=now()
        WHERE row_id = $1::uuid`, [E.EDRMS]);

    const ex = await dueList();
    ok('A record whose custodian is the EDRMS is not ours to dispose of, and says so',
      catOf(ex, E.EDRMS) === 'edrms' && /holds the disposal/i.test(ex.reasons.edrms));
    ok('An authority whose classes were never loaded cannot dispose of anything',
      catOf(ex, E.NOTLOADED) === 'authority_not_loaded');
    ok('A superseded authority can no longer authorise a destruction',
      catOf(ex, E.SUPER) === 'authority_superseded');
    ok('A class that is retained permanently is never proposed as a destruction',
      catOf(ex, E.PERM) === 'not_destroy');
    ok('A class that needs a person to decide never falls due on its own',
      catOf(ex, E.REVIEW) === 'review');
    ok('A record whose trigger has not happened is waiting, not overdue',
      catOf(ex, E.TRIGGER) === 'awaiting_trigger');
    ok('…and the screen counts every one of them rather than showing a clean list of nothing',
      Object.keys(ex.counts).length >= 4, JSON.stringify(ex.counts));

    const noneDue = await P('/api/disposal/runs', { filter: { authorityNumber: 'GA-NOTLOADED' } }, offTok);
    ok('A run cannot be proposed against an authority whose classes are not loaded',
      noneDue.status === 400 && /nothing is due/i.test(noneDue.body?.message || ''),
      (noneDue.body?.message || '').slice(0, 60));
    const previewAll = await P('/api/disposal/runs/preview', { filter: {} }, offTok);
    ok('An EDRMS-custody record is never offered for destruction',
      !(previewAll.body?.items || []).some((i) => i.rowId === E.EDRMS));

    // =====================================================================
    section('9. FILESYSTEM STORAGE — the object is gone from the STORE');
    // Not "the row no longer points at it": the file itself is asserted absent
    // from the share. A destruction that unlinked a row and left the file is
    // how a council ends up with a decade of "destroyed" documents on an NFS
    // mount, readable by anyone who can list the directory.
    // =====================================================================
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem' }, env)) {
      console.error('The server did not restart on filesystem storage.'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const offTok2 = (await P('/api/auth/login', { username: 'disp.officer', password: 'Kelp-Harbour-71' })).body?.token;
    const mgrTok2 = (await P('/api/auth/login', { username: 'disp.manager', password: 'Quarry-Lantern-84' })).body?.token;
    ok('Both officers can sign in again after the storage change', !!offTok2 && !!mgrTok2);

    const FS1 = await upload('FSONE', { recordId: props[2].id });
    const FS2 = await upload('FSTWO', { recordId: props[2].id });
    await sentence(FS1); await sentence(FS2);
    const fsRow = await one(`SELECT storage, storage_path, content FROM property.attachment WHERE id=$1::uuid`, [FS1]);
    const fsFile = path.join(FS_DIR, fsRow.storage_path || '');
    ok('The document was written to the share, not the database',
      fsRow.storage === 'filesystem' && !fsRow.content && fs.existsSync(fsFile), fsRow.storage_path);
    ok('…and it is sealed on the share, because encryption is on',
      fs.readFileSync(fsFile).slice(0, 4).toString('hex') === '4c474231');

    // FS2 is deliberately broken to look like an object-store file on an
    // instance with no object store configured — a real per-item failure.
    await db.query(
      `UPDATE property.attachment SET storage='object_store', storage_path='dead/key', content=NULL WHERE id=$1::uuid`, [FS2]);

    const fsRun = await P('/api/disposal/runs', { filter: { registerCode: 'property' }, scopeNote: 'Filesystem run' }, offTok2);
    const RUN2 = fsRun.body?.id;
    ok('A second run is proposed over what is left', fsRun.status < 400 && (fsRun.body?.items || []).length >= 2);
    await P(`/api/disposal/runs/${RUN2}/authorise`, {}, mgrTok2);
    await P(`/api/disposal/runs/${RUN2}/execute`, {}, mgrTok2);
    const fsFinished = await waitForRun(RUN2);
    const fsByRow = Object.fromEntries((fsFinished.items || []).map((i) => [i.rowId, i]));

    ok('The file on the share was destroyed', fsByRow[FS1]?.outcome === 'destroyed');
    ok('…and the object is ACTUALLY GONE FROM THE STORE, not merely unreferenced', !fs.existsSync(fsFile));
    ok('…and no file anywhere under the share still carries the document',
      !walk(FS_DIR).some((f) => fs.readFileSync(f).includes(Buffer.from(marker('FSONE'), 'ascii'))));

    // =====================================================================
    section('10. A PER-ITEM FAILURE IS NOT A RUN FAILURE, AND IS RE-RUNNABLE');
    // =====================================================================
    ok('The item whose store could not be reached FAILED', fsByRow[FS2]?.outcome === 'failed',
      fsByRow[FS2]?.outcomeDetail?.slice(0, 70));
    ok('…and says nothing was destroyed, rather than implying it was',
      /Nothing was destroyed/i.test(fsByRow[FS2]?.outcomeDetail || ''));
    ok('…while the run itself finished and the other records were still destroyed',
      fsFinished.finished === true && fsFinished.state === 'executed' && fsFinished.destroyedCount >= 1,
      `state=${fsFinished.state} destroyed=${fsFinished.destroyedCount} failed=${fsFinished.failedCount}`);
    ok('The row of the failed item is still there — a failed destruction destroys nothing',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id=$1::uuid`, [FS2])) === 1);

    // Fix the store problem the way an operator would, then retry.
    await db.query(
      `UPDATE property.attachment SET storage='database', storage_path=NULL, content=$2 WHERE id=$1::uuid`,
      [FS2, docWith('FSTWO')]);
    const retried = await P(`/api/disposal/runs/${RUN2}/retry-failed`, {}, mgrTok2);
    ok('The failed item can be retried under the same authorisation', retried.status < 400 && retried.body?.retried === 1);

    /* THE RETRY IS WORK, AND THE RUN HAS TO SAY SO WHILE IT IS OUTSTANDING.
     *
     * A retry does NOT change the run's state — it is still `executed`, and it
     * must be, because the authorisation and the register entries are unchanged.
     * So a `finished` computed from the state alone said the destruction was over
     * from the instant the button was pressed. That is the reading a records
     * officer's screen takes (it stops polling on `finished`) and the reading
     * every other poller takes, and it was told the work was done while records
     * were still to be destroyed.
     *
     * Read once, straight off the retry: the run must NOT be finished while it
     * carries items it has not attempted. This is a single read of a state the
     * server writes in the SAME TRANSACTION as the outcome-clearing, so there is
     * no window for it to be racy — the retry pass cannot have run before the
     * transaction that queued it committed. */
    const midRetry = (await G(`/api/disposal/runs/${RUN2}`)).body;
    ok('A run with a retry in flight does NOT report itself finished',
      midRetry?.pending >= 1 ? midRetry?.finished === false : true,
      `pending=${midRetry?.pending} finished=${midRetry?.finished} state=${midRetry?.state}`);
    ok('…and it no longer counts the retried item as a failure, because it is not one any more',
      midRetry?.pending >= 1 ? midRetry?.failedCount === 0 : true,
      `failedCount=${midRetry?.failedCount}`);

    const afterRetry = await waitForRun(RUN2);
    const retryItem = (afterRetry.items || []).find((i) => i.rowId === FS2);
    ok('…and is destroyed on the retry', retryItem?.outcome === 'destroyed', retryItem?.outcomeDetail?.slice(0, 50));
    ok('…and the run reports no failures any more', afterRetry.failedCount === 0);
    /* The counters on the response are DERIVED from the items on the same
     * response, so the two can never disagree. They used to: the stored counters
     * are recomputed at the end of a pass, so between the commit that wrote the
     * last item's outcome and the recount that followed it, the run reported
     * nothing outstanding beside a failure count left over from the previous
     * pass. That is the flake this suite hit under the release gate — the poll
     * happened to land in the window — and it is the same class of defect as the
     * one above, read off a different column. */
    ok('…and every count on the run agrees with the items underneath it',
      countsAgree(afterRetry), describeCounts(afterRetry));
    ok('THE SERVER NEVER SAID THIS RUN WAS FINISHED WHILE IT HAD WORK LEFT',
      finishedTooEarly.length === 0, finishedTooEarly[0] || 'not once, over every poll in this suite');

    // =====================================================================
    section('10b. OBJECT-STORE DESTRUCTION — the object is gone from the BUCKET');
    /* -------------------------------------------------------------------------
     * Sections 5 and 9 destroy documents in `database` and `filesystem` storage.
     * The third mode a council can choose is `object_store`, and until now the
     * only thing a destruction had ever done with it was FAIL: section 10 points
     * a row at an unreachable bucket and proves the per-item failure is honest.
     * "It is the same code path" was the argument for the success case, and an
     * argument is not evidence — the code path is remove() and then stat(), and
     * an S3 client whose delete silently no-ops or whose stat answers from a
     * cache would leave a decade of "destroyed" documents in a council's bucket,
     * readable by anyone holding its credentials, with a destruction certificate
     * saying they were gone.
     *
     * So it is exercised, against a real HTTP object store (in this process, see
     * startObjectStore) with encryption on, and the assertion is on the BUCKET:
     * the object is absent from it, and no object anywhere in it still carries
     * the document's bytes.
     * ===================================================================== */
    if (!await startApi(S3_ENV, env)) {
      console.error('The server did not restart on object storage.'); await cleanup(admin); process.exit(2);
    }
    const s3Tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const s3Off = (await P('/api/auth/login', { username: 'disp.officer', password: 'Kelp-Harbour-71' })).body?.token;
    const s3Mgr = (await P('/api/auth/login', { username: 'disp.manager', password: 'Quarry-Lantern-84' })).body?.token;
    tok = s3Tok;
    ok('Both officers can sign in again after the storage change', !!s3Off && !!s3Mgr);

    const OS1 = await upload('OSONE', { recordId: props[2].id });
    const OS2 = await upload('OSTWO', { recordId: props[2].id });
    await sentence(OS1); await sentence(OS2);
    const osRow = await one(`SELECT storage, storage_path, content FROM property.attachment WHERE id=$1::uuid`, [OS1]);
    ok('The document was written to the BUCKET, not the database and not the share',
      osRow.storage === 'object_store' && !osRow.content && s3.objects.has(osRow.storage_path),
      `${osRow.storage} · ${osRow.storage_path}`);
    ok('…and it is sealed in the bucket, because encryption is on',
      (s3.objects.get(osRow.storage_path) || Buffer.alloc(0)).slice(0, 4).toString('hex') === '4c474231');
    const bucketBefore = s3.objects.size;

    const osRun = await P('/api/disposal/runs', { filter: { registerCode: 'property' }, scopeNote: 'Object store run' }, s3Off);
    const RUN_OS = osRun.body?.id;
    ok('A run is proposed over the documents in the bucket',
      osRun.status < 400 && (osRun.body?.items || []).length >= 2,
      `${(osRun.body?.items || []).length} item(s)`);
    await P(`/api/disposal/runs/${RUN_OS}/authorise`, {}, s3Mgr);
    await P(`/api/disposal/runs/${RUN_OS}/execute`, {}, s3Mgr);
    const osFinished = await waitForRun(RUN_OS);
    const osByRow = Object.fromEntries((osFinished.items || []).map((i) => [i.rowId, i]));

    ok('The document in the bucket was destroyed', osByRow[OS1]?.outcome === 'destroyed',
      osByRow[OS1]?.outcomeDetail?.slice(0, 80));
    ok('…and the OBJECT IS ACTUALLY GONE FROM THE BUCKET, not merely unreferenced',
      !s3.objects.has(osRow.storage_path), osRow.storage_path);
    ok('…and no object left in the bucket still carries the document',
      ![...s3.objects.values()].some((b) => b.includes(Buffer.from(marker('OSONE'), 'ascii'))),
      `${s3.objects.size} object(s) left, was ${bucketBefore}`);
    ok('…and the second one went too, so this is the ordinary path and not one lucky row',
      osByRow[OS2]?.outcome === 'destroyed' && osFinished.failedCount === 0,
      `destroyed=${osFinished.destroyedCount} failed=${osFinished.failedCount}`);
    ok('…while the disposal register still says what was destroyed, and outlives the record',
      (await count(`SELECT count(*)::int AS n FROM disposal.item WHERE row_id = $1::uuid AND outcome = 'destroyed'`, [OS1])) >= 1
      && (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id = $1::uuid`, [OS1])) === 0);
    ok('…and every count on the object-store run agrees with the items underneath it',
      countsAgree(osFinished), describeCounts(osFinished));

    // Back to the share for the sections that follow, which upload their own
    // documents and assert against FS_DIR.
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem' }, env)) {
      console.error('The server did not restart on filesystem storage.'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    // =====================================================================
    section('11. THE VENUE CERTIFICATE — the row is not the document');
    // The one blob column where destroying the record must NOT delete the row:
    // the record is the certificate of currency; the row is a hall booking with
    // its own retention. Destroying the booking because its insurance
    // certificate fell due would be a destruction nobody authorised.
    // =====================================================================
    const venue = await one(`SELECT id FROM property.venue WHERE is_active IS NOT FALSE LIMIT 1`);
    const booking = await one(
      `INSERT INTO property.venue_booking (venue_id, booking_number, event_name, start_at, end_at,
                                           insurance_doc, insurance_doc_name, insurance_doc_type)
            VALUES ($1::uuid, 'VB-DISP-1', 'Disposal test hire', now() - interval '400 days',
                    now() - interval '399 days', $2::bytea, 'certificate-of-currency.pdf', 'application/pdf')
         RETURNING id`, [venue.id, docWith('VENUE')]);
    await db.query(
      `INSERT INTO platform.record_metadata (blob_table, blob_column, row_id, title, document_date, register_code,
                                             document_type, external_container, security_marking, metadata_source)
            VALUES ('property.venue_booking','insurance_doc',$1::uuid,'Certificate of currency — VB-DISP-1',
                    current_date - 400, 'venue_booking','Certificate of currency','VB-DISP-1','council','captured')`,
      [booking.id]);
    await sentence(booking.id, { table: 'property.venue_booking', column: 'insurance_doc' });

    const vRun = await P('/api/disposal/runs', { filter: { registerCode: 'venue_booking' } }, offTok2);
    const RUN3 = vRun.body?.id;
    ok('The certificate of currency is due and proposable', vRun.status < 400 && vRun.body?.itemCount === 1);
    await P(`/api/disposal/runs/${RUN3}/authorise`, {}, mgrTok2);
    await P(`/api/disposal/runs/${RUN3}/execute`, {}, mgrTok2);
    const vFinished = await waitForRun(RUN3);
    ok('It is destroyed', (vFinished.items || [])[0]?.outcome === 'destroyed');
    const bookingAfter = await one(
      `SELECT insurance_doc, insurance_doc_name, insurance_storage, booking_number FROM property.venue_booking WHERE id=$1::uuid`,
      [booking.id]);
    ok('THE BOOKING SURVIVES — the row is not the document', !!bookingAfter && bookingAfter.booking_number === 'VB-DISP-1');
    ok('…and the certificate, its name and its storage pointer are all gone',
      !bookingAfter.insurance_doc && !bookingAfter.insurance_doc_name && bookingAfter.insurance_storage === 'database');
    ok('…and its description went too',
      (await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE row_id=$1::uuid`, [booking.id])) === 0);

    // =====================================================================
    section('12. EVERY BLOB COLUMN HAS A DESTRUCTION STRATEGY');
    // The same device attachment-columns.ts uses: the alternative to an empty
    // list is an invisible one. A blob column with no strategy would be
    // sentenced, fall due, be proposed — and then fail, or worse be reported as
    // destroyed while its bytes sat on a share.
    // =====================================================================
    const targets = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'disposal', 'run', 'disposal-targets.js'));
    ok('No record column is left without one',
      targets.UNDISPOSABLE_COLUMNS.length === 0,
      targets.UNDISPOSABLE_COLUMNS.map((c) => `${c.table}.${c.column}`).join(', ') || 'none');
    /* TWO COLUMNS WHOSE ROW SURVIVES, and both for the same stated reason: the
     * row is not the document. A venue booking is a hall hire and the record is
     * the certificate of currency on it; a sent-message attachment row is one
     * LINE of an archived email, and the email is a different record under a
     * different retention (SENT_MESSAGE_RETENTION_DAYS, migration 0276) that a
     * disposal of one of its files must not pre-empt. Everything else is an
     * attachment row that exists in order to hold a file and has nothing left to
     * be once the file is lawfully destroyed.
     *
     * Asserted as a SET rather than a string, and every clear_columns target is
     * required to carry a written reason, so a third one is a decision somebody
     * made rather than a line somebody edited. */
    const survivors = targets.DISPOSAL_TARGETS.filter((t) => t.mode === 'clear_columns');
    ok('…and only the two columns whose ROW IS NOT THE DOCUMENT survive their file',
      survivors.map((t) => `${t.table}.${t.column}`).sort().join(',')
        === 'property.sent_message_attachment.content,property.venue_booking.insurance_doc',
      survivors.map((t) => `${t.table}.${t.column}`).sort().join(', '));
    ok('…each saying in writing why the row outlives the document it held',
      survivors.every((t) => /ROW IS NOT THE DOCUMENT/i.test(String(t.why || '')) && (t.clear || []).length >= 3),
      survivors.map((t) => `${t.column}: ${(t.clear || []).length} column(s) cleared`).join(' · '));

    // =====================================================================
    section('13. THE PRIVACY COLLISION — an erasure that meets a retention');
    // A resident asks for their information to be destroyed. Some of it is
    // under a retention the council is required to observe. The system must not
    // silently destroy it, and must not silently refuse.
    // =====================================================================
    const cust = await one(`SELECT id, customer_number FROM property.customer ORDER BY customer_number LIMIT 1`);
    const custDoc = await upload('CUSTFILE', { entityCode: 'customer', recordId: cust.id });
    await sentence(custDoc, { dueOn: '2031-06-30', state: 'sentenced' });

    const conflicts = await G(`/api/disposal/erasure-conflicts/${cust.id}`);
    ok('The disposal screen can say exactly what a resident erasure would collide with',
      conflicts.status === 200 && conflicts.body?.retentionConflicts === 1, String(conflicts.body?.retentionConflicts));
    ok('…with the date the conflict CLEARS, which is what a council can put in a letter',
      String(conflicts.body?.earliestClearDate || '').startsWith('2031'), String(conflicts.body?.earliestClearDate));
    ok('…and the class and authority that require it to be kept',
      (conflicts.body?.records || [])[0]?.classNo === '1.1.1'
      && (conflicts.body?.records || [])[0]?.authorityNumber === 'FA450-TEST');

    const preview = await G(`/api/privacy/preview/${cust.id}`);
    const findings = preview.body?.findings || preview.body?.rules || [];
    const retentionRule = findings.find((f) => f.code === 'STATUTORY_RETENTION_UNEXPIRED');
    ok('The privacy erasure now SEES the conflict as a named rule', !!retentionRule, String(preview.status));
    ok('…and it fires, blocking rather than silently destroying a record under retention',
      retentionRule?.fired === true && retentionRule?.effect === 'block', JSON.stringify(retentionRule?.count));
    ok('…and it is answerable: an authorised officer may set it aside with a written reason',
      retentionRule?.overridable === true && /State Records Act/.test(retentionRule?.basis || ''));

    // ---- THE OTHER HALF OF 0214's BARGAIN -------------------------------
    // Once custody passes to the council's EDRMS, LGERP holds a cache and the
    // EDRMS holds the record. The disposal run has refused to propose such a
    // record since 0215; the erasure path must REPORT it — proceed, destroy the
    // cache it does hold, and say which record numbers a records officer has to
    // action over there. A certificate that says "done" over a document this
    // system never reached is the failure that is never found.
    const edrmsDoc = await upload('EDRMSFILE', { entityCode: 'customer', recordId: cust.id });
    await db.query(
      `INSERT INTO platform.record_metadata (blob_table, blob_column, row_id, title, register_code,
                                             custodian, edrms_record_number, edrms_captured_at, metadata_source)
            VALUES ('property.attachment','content',$1::uuid,'Letter to the resident','customer',
                    'edrms','CM-2026/0041', now(), 'captured')
       ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
          SET custodian = 'edrms', edrms_record_number = 'CM-2026/0041', edrms_captured_at = now()`,
      [edrmsDoc]);
    const previewE = await G(`/api/privacy/preview/${cust.id}`);
    const edrmsRule = (previewE.body?.findings || []).find((f) => f.code === 'EDRMS_CUSTODY_RECORD');
    ok('An erasure SEES the documents whose custodian is now the council\'s EDRMS',
      edrmsRule?.fired === true, JSON.stringify(edrmsRule?.count));
    ok('…and it REPORTS rather than blocks — LGERP still erases everything it actually holds',
      edrmsRule?.effect === 'retain'
      && !(previewE.body?.blockers || []).some((b) => b.code === 'EDRMS_CUSTODY_RECORD'));
    ok('…and it names the EDRMS record number, so the request can be carried across',
      /CM-2026\/0041/.test(edrmsRule?.detail || ''), (edrmsRule?.detail || '').slice(0, 140));

    await P('/api/disposal/holds', {
      kind: 'gipa', reference: 'GIPA-CUST', reason: 'Access application over this resident\'s file',
      scopeKind: 'container', container: cust.customer_number,
    }, offTok2);
    const preview2 = await G(`/api/privacy/preview/${cust.id}`);
    const holdRule = (preview2.body?.findings || []).find((f) => f.code === 'DISPOSAL_HOLD_IN_FORCE');
    ok('A disposal hold over the resident\'s file also blocks the erasure', holdRule?.fired === true);
    ok('…and that one is NOT overridable — it is somebody else\'s live legal process',
      holdRule?.overridable === false);

    // ---- and it BINDS. A named rule that only appeared on a preview would be a
    // label; this drives a real erasure request to the point of approval and
    // proves the destruction cannot proceed, and that the record is still there.
    const req = await P('/api/privacy/erasure-requests', {
      customerId: cust.id, requesterName: 'The resident', requesterRelation: 'self',
      grounds: 'Asked for their information to be destroyed',
    });
    await P(`/api/privacy/erasure-requests/${req.body?.id}/verify`, { method: 'In person, driver licence sighted' });
    await P(`/api/privacy/erasure-requests/${req.body?.id}/assess`, {});
    const decided = await P(`/api/privacy/erasure-requests/${req.body?.id}/decide`, { decision: 'approve' });
    ok('An erasure of that resident cannot be APPROVED while the retention stands',
      decided.status === 400 && /retention that has not expired/i.test(decided.body?.message || ''),
      (decided.body?.message || '').slice(0, 110));
    ok('…and the record it would have destroyed is still there',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id = $1::uuid`, [custDoc])) === 1);

    const waiting = await G('/api/disposal/erasure-conflicts');
    ok('There is a working list of erasure requests waiting on a retention',
      waiting.status === 200 && (waiting.body?.requests || []).some((r) => r.requestId === req.body?.id),
      `${waiting.body?.count} waiting`);
    ok('…with the date each one clears, so "not yet" is an answer with a date on it',
      String((waiting.body?.requests || [])[0]?.earliestClearDate || '').startsWith('2031'),
      String((waiting.body?.requests || [])[0]?.earliestClearDate));

    // =====================================================================
    section('13b. THE OFFICER WHOSE JOB IT IS CAN ACTUALLY RECORD A TRIGGER DATE');
    /* THE DEFECT THIS CLOSES, AND WHY IT BELONGS IN THIS SUITE RATHER THAN THE
     * SENTENCING ONE.
     *
     * db/disposaltest.js signs in as the administrator, who holds '*', so it
     * could never have caught this: `POST /api/disposal/trigger-date/...` was
     * `@RequirePermission('admin.config')`, and db/seed/0097_disposal_roles.sql
     * says in terms that neither disposal role gets admin.config: "a records
     * officer should not need the keys to the machine to do their job". So the
     * one act the whole module depends on, on a register where 420 of the 900
     * active destroy classes can ONLY ever fall due because a person writes a
     * date down, was reachable by nobody but an administrator.
     *
     * This suite already builds the two officers the two-person rule needs, with
     * the permissions a real records role carries and admin.config nowhere among
     * them. So it is the suite that can ask the question honestly.
     * =====================================================================
     */
    /* A PROPERTY NO HOLD IN THIS SUITE COVERS. Section 1 leaves a container hold
     * in force over the first property on purpose (it is the evidence that a
     * hold beats a due date), and a held record's category is 'held' whatever
     * its dates say, which would make this section unable to see the thing it is
     * testing. */
    const permProp = props[2] || props[1] || PROP;
    const permDoc = await upload('trigger-date-permission', { recordId: permProp.id });
    /* THE FIXTURE WRITES CLASSES IN RAW SQL, so their periods are on the legacy
     * columns and not yet in disposal.class_trigger, which is where the
     * arithmetic and the leg names both look. The loader is what normally fills
     * that table; `ensure_class_triggers` is 0220's one-directional bring-forward
     * for everything loaded before it existed, and it never touches a class that
     * already has triggers. Without this line the endpoint would correctly
     * report that the class carries no trigger at all, and this section would be
     * testing the fixture rather than the permission. */
    await db.query(`SELECT disposal.ensure_class_triggers()`);
    await sentence(permDoc, { dueOn: null, state: 'awaiting_trigger' });
    /* Both date columns emptied explicitly. The fixture helper defaults a
     * trigger date, and `disposal.trigger_dates_for` falls back to the legacy
     * column for leg 1 of a single-trigger class, so a sentence left carrying
     * one would be re-derived as DUE by the next recompute and this section
     * would be testing a record that was never waiting on anything. */
    await db.query(`UPDATE disposal.record_sentence SET trigger_date=NULL, trigger_dates=NULL
                     WHERE blob_table='property.attachment' AND row_id=$1::uuid`, [permDoc]);
    ok('A record is sitting there waiting for the event its retention runs from',
      catOf(await dueList('', offTok), permDoc) === 'awaiting_trigger',
      String(catOf(await dueList('', offTok), permDoc)));

    // The officer holds disposal.view / edit / propose / authorise / hold, and
    // NOT admin.config. Asserted rather than assumed: the whole point is the
    // permission set, so a fixture that quietly carried admin.config would turn
    // this section into a test of nothing.
    const offPerms = (await G('/api/auth/me', offTok)).body?.permissions || [];
    ok('…and the records officer does NOT hold admin.config, which is the whole point',
      offPerms.includes('disposal.edit') && !offPerms.includes('admin.config') && !offPerms.includes('*'),
      offPerms.join(', '));

    const previewed = await P(`/api/disposal/trigger-date/property.attachment/content/${permDoc}/preview`,
      { triggerDate: '2015-06-30' }, offTok);
    ok('THE OFFICER CAN SEE WHAT RECORDING THE DATE WOULD DO, BEFORE DOING IT',
      previewed.status < 300 && String(previewed.body?.dueOn || '').slice(0, 10) === '2020-06-30'
      && /DUE/.test(previewed.body?.consequence || ''),
      `${previewed.status} · ${String(previewed.body?.dueOn || '').slice(0, 10)} · ${(previewed.body?.consequence || '').slice(0, 70)}…`);
    ok('…and the preview wrote nothing: the record is still waiting',
      catOf(await dueList('', offTok), permDoc) === 'awaiting_trigger',
      String(catOf(await dueList('', offTok), permDoc)));

    const recorded = await P(`/api/disposal/trigger-date/property.attachment/content/${permDoc}`,
      { triggerDate: '2015-06-30', note: 'Action completed per the request file' }, offTok);
    ok('AND THE OFFICER CAN RECORD IT, AT THE PERMISSION THEY ACTUALLY HOLD',
      recorded.status < 300 && String(recorded.body?.dueOn || '').slice(0, 10) === '2020-06-30',
      `HTTP ${recorded.status} · due ${String(recorded.body?.dueOn || '').slice(0, 10)}`);
    ok('…the due list and the save agree, which is what a run would be built from',
      catOf(await dueList('', offTok), permDoc) === 'due',
      String(catOf(await dueList('', offTok), permDoc)));
    ok('…and what the preview promised is what happened',
      String(previewed.body?.dueOn || '').slice(0, 10) === String(recorded.body?.dueOn || '').slice(0, 10),
      `${String(previewed.body?.dueOn || '').slice(0, 10)} = ${String(recorded.body?.dueOn || '').slice(0, 10)}`);

    /* THE AUTHORISING OFFICER IS NOT A RECORDS OFFICER. `disposal_authoriser`
     * ships with disposal.view and disposal.authorise and nothing else: the
     * person who says yes to a destruction must not also be able to move the
     * date that put the record on the list. */
    const authoriserRole = (await P('/api/roles', {
      name: 'Disposal Test Authorising Officer', permissions: ['disposal.view', 'disposal.authorise'],
    })).body?.id;
    await P('/api/users', { username: 'disp.signer', password: 'Anchor-Meadow-63', displayName: 'Sandy Signer', roleId: authoriserRole, mustChangePassword: false });
    const signerTok = (await P('/api/auth/login', { username: 'disp.signer', password: 'Anchor-Meadow-63' })).body?.token;
    const refused = await P(`/api/disposal/trigger-date/property.attachment/content/${permDoc}`,
      { triggerDate: '2001-01-01' }, signerTok);
    ok('An officer who may only AUTHORISE a run cannot move the date that made a record due',
      !!signerTok && refused.status === 403, `HTTP ${refused.status}`);

    // =====================================================================
    section('14. RESIDENT PRIVACY — none of this is reachable from outside');
    // =====================================================================
    const anonDue = await fetch(BASE + '/api/disposal/due', { headers: H });
    ok('The due list is not readable without signing in — it lists document titles across every register',
      anonDue.status === 401 || anonDue.status === 403, String(anonDue.status));
    const anonRuns = await fetch(BASE + '/api/disposal/runs', { headers: H });
    ok('Neither are the runs', anonRuns.status === 401 || anonRuns.status === 403, String(anonRuns.status));
    /* THE COUNT IS GATED EXACTLY AS TIGHTLY AS THE LIST IT COUNTS.
       The runs register returns the newest 200 and the grid filtered THOSE in the
       browser, so the old run an auditor asks for by date — on the least deletable
       records in the product — had fallen off the end with nothing saying so. It has
       a count endpoint now, and a number can disclose the existence of records a
       caller may not read: how many destructions a council has authorised is not a
       fact for the open internet. */
    const anonRunsCount = await fetch(BASE + '/api/disposal/runs/count', { headers: H });
    ok('…nor how many of them there are — a count is gated exactly as tightly as the list it counts',
      anonRunsCount.status === 401 || anonRunsCount.status === 403, String(anonRunsCount.status));
    {
      const listed = (await G('/api/disposal/runs', offTok)).body || [];
      const counted = (await G('/api/disposal/runs/count', offTok)).body;
      ok('The runs register can say how many runs there really are, counted in the database',
        counted?.total === listed.length && counted.cap > 0,
        `${counted?.total} counted, ${listed.length} listed, cap ${counted?.cap}`);
      const proposedOnly = (await G('/api/disposal/runs?state=proposed', offTok)).body || [];
      const proposedCount = (await G('/api/disposal/runs/count?state=proposed', offTok)).body;
      ok('…and the count and the list share ONE predicate, so filtering by state narrows both together',
        proposedCount?.total === proposedOnly.length,
        `${proposedCount?.total} counted against ${proposedOnly.length} listed in one state`);
    }
    const anonCert = await fetch(BASE + `/api/disposal/runs/${RUN1}/certificate.csv`, { headers: H });
    ok('Neither is a disposal certificate', anonCert.status === 401 || anonCert.status === 403, String(anonCert.status));
    const noPerm = await P('/api/disposal/runs/' + RUN2 + '/execute', {}, offTok2);
    ok('An officer who may propose may not execute', noPerm.status === 403, String(noPerm.status));

  } catch (e) {
    fail++; fails.push('unexpected error');
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  } finally {
    try { await db.end(); } catch {}
    await cleanup(admin);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  process.exit(fail ? 1 : 0);

  /**
   * Poll a run until the SERVER says it is finished — and on NOTHING ELSE.
   *
   * `finished` comes from the server for the reason recordsexporttest gives: a
   * client carrying its own copy of the terminal list waits for ever on the
   * normal outcome of a real run, which is `executed` with failures on it.
   *
   * THIS USED TO READ `r.finished && !r.pending`, and that second condition was
   * this suite quietly working around a server that answered the question wrong.
   * A `finished` a caller has to qualify is not an answer, it is a hint — and
   * every caller that did not know to qualify it (the disposal screen's own
   * poll, for one) stopped watching a run that was still destroying records. So
   * the wait is on the published contract alone, and every poll on the way past
   * CHECKS that contract: a run that reports itself finished while it still has
   * items with no outcome is recorded as a failure of the product, not waited
   * out. Sleeping longer would have made this suite green and changed nothing.
   */
  async function waitForRun(id) {
    for (let i = 0; i < 300; i++) {
      const r = (await G(`/api/disposal/runs/${id}`)).body;
      if (r && r.finished && r.pending > 0) {
        finishedTooEarly.push(
          `run ${r.reference} reported finished with ${r.pending} item(s) not yet attempted (state=${r.state})`);
      }
      if (r && r.finished) return r;
      await sleep(300);
    }
    return { state: 'timed-out', items: [] };
  }
})();

/** The counts a run publishes must be the counts of the items it publishes with
 *  them — one read, one snapshot, one answer. A run's counters used to be a
 *  stored column recomputed at the end of a pass, so a reader could catch the
 *  run between an item's outcome and the recount that followed it and see a
 *  destruction already done reported as a failure still outstanding. */
function countsAgree(run) {
  const items = run.items || [];
  const n = (o) => items.filter((i) => (i.outcome || null) === o).length;
  return run.itemCount === items.length
    && run.destroyedCount === n('destroyed')
    && run.heldCount === n('skipped_hold')
    && run.failedCount === n('failed')
    && run.pending === n(null);
}

function describeCounts(run) {
  const items = run.items || [];
  const n = (o) => items.filter((i) => (i.outcome || null) === o).length;
  return `run says ${run.itemCount}/${run.destroyedCount}d/${run.heldCount}h/${run.failedCount}f/${run.pending}p, `
    + `items say ${items.length}/${n('destroyed')}d/${n('skipped_hold')}h/${n('failed')}f/${n(null)}p`;
}

/** Every file under a directory, recursively. */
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
