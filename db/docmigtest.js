/* =============================================================================
 * LGERP document-migration self-test — the dataset that moves BYTES.
 *
 * cutovertest proves a council's REGISTERS come across. Seventeen loaders, and
 * not one of them carried a file: a council's decades of scanned material —
 * s10.7 certificates, DA files, correspondence, property photographs, hardship
 * applications, rate-notice copies — had no path at all. That is the kind of gap
 * nobody finds on the Tuesday. They find it on the Saturday, when the roll is
 * loaded and every document is still in the old system.
 *
 * This suite is the proof for the loader that closes it. It asserts the things
 * that make a document load different from a row load, and each one because
 * getting it wrong loses a council's documents or hands over the server:
 *
 *   1.  THE FILES DO NOT COME THROUGH THE BROWSER. The manifest is uploaded; the
 *       bytes are read from a folder the ADMINISTRATOR declared on the server.
 *       The list of folders is published; a folder that is not on it cannot be
 *       named, and with nothing declared the load is REFUSED, terminally, with
 *       an explanation rather than a stack trace.
 *   2.  THE LEDGER HOLDS A CATALOGUE CARD, NOT THE FILES. `imports.import_row`
 *       is jsonb; a document set is hundreds of gigabytes. This measures the
 *       ledger against the corpus and searches every ledger row for the file
 *       markers, because "we didn't put the bytes there" has to be a measured
 *       claim, not an intention.
 *   3.  A DOCUMENT IS ATTACHED TO ITS RECORD, by the natural keys the earlier
 *       loaders established — property number, assessment number, customer
 *       number, and the legacy reference customers were loaded under. A file
 *       naming a record that does not exist is a per-row error, not a crash.
 *   4.  THE BYTES GO THROUGH THE STORAGE ABSTRACTION — onto the share, in the
 *       configured mode, encrypted when encryption is on. Proved by reading the
 *       files off the disk and finding ciphertext, and then downloading them
 *       through the ordinary attachments API and finding the document.
 *   5.  RE-RUNNING THE SAME MANIFEST DOES NOT DUPLICATE, and does not rewrite
 *       the bytes of a file that has not changed. A file that HAS changed is
 *       replaced.
 *   6.  REVERT REMOVES EXACTLY WHAT THAT BATCH CREATED — rows AND files — leaves
 *       every other batch's files alone, and refuses when it should.
 *   7.  EVERY WAY A FILE CAN BE UNUSABLE is reported per row and the rest of the
 *       load carries on: missing, empty, too large, not a document, unreadable.
 *   8.  TRAVERSAL, SYMLINKS AND ABSOLUTE PATHS ARE REFUSED. Asserted by
 *       attempting them — `../../etc/passwd`, `/etc/passwd`, the Windows
 *       spelling, a symlink out of the folder, and a symlinked directory — and
 *       then proving nothing outside the source folder was read.
 *   9.  A REALISTIC VOLUME FINISHES IN A SANE TIME, through the same chunked
 *       manifest upload, and the number is printed.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/docmigtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_docmigtest';
const PORT = 4157;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

/** Everything this run writes lives here and is removed at the end. */
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-docmig-'));
const SOURCE = path.join(SCRATCH, 'records-share');       // the declared folder
const SECOND = path.join(SCRATCH, 'second-share');        // a second declared folder
const OUTSIDE = path.join(SCRATCH, 'not-declared');       // what traversal aims at
const FS_DIR = path.join(SCRATCH, 'attachments');         // where the bytes land
const KEYRING = path.join(SCRATCH, 'keyring.json');       // created by the vault

/** How many documents the volume test loads. Small enough for the gate, large
 *  enough that the rate means something. */
const SCALE_FILES = Number(process.env.DOCMIG_SCALE_FILES || 2000);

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
async function download(p) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { headers });
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
}

const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';
const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));

/** The manifest header, in the loader's own field order. */
const MANIFEST = ['File Path', 'Record Type', 'Record Number', 'Document Title', 'Document Type', 'Document Date', 'Source System'];

/**
 * Upload a manifest and wait for the load. `partially_completed` is TERMINAL and
 * is the NORMAL outcome here — a real council's document index names files that
 * were deleted years ago. The terminal list comes from the server, never from a
 * copy of it in this file.
 */
async function runBatch(entity, text, { mode = 'commit', options } = {}) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, options, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  const chunk = 3 * 1024 * 1024;
  for (let i = 0, seq = 0; i < text.length; i += chunk, seq++) {
    const r = await P(`/api/migration/batches/${id}/chunk`, { seq, content: text.slice(i, i + chunk) });
    if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  }
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 2400; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return p;
    await sleep(250);
  }
  return { batchId: id, status: 'timed-out' };
}

/* --------------------------------------------------------------------------
 * The source tree. Every document carries a MARKER unique to this run and to
 * the file, which is what the disk, the database dump and the migration ledger
 * are searched for. Random rather than fixed, so a marker left by an earlier run
 * cannot make an assertion pass for the wrong reason.
 * ------------------------------------------------------------------------ */
const RUN = crypto.randomBytes(6).toString('hex').toUpperCase();
const marker = (k) => `LGERPDOC${RUN}${k}`;
function docWith(k, pad = 900) {
  const m = Buffer.from(marker(k), 'ascii');
  return Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), m, Buffer.alloc(Math.max(0, pad - m.length), 0x20)]);
}
function put(rel, buf) {
  const full = path.join(SOURCE, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return full;
}

let apiProc = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(700); }
async function startApi(extra, env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING, ...extra,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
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

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP document-migration self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // ---- the council's export, as it would sit on a records share -----------
  fs.mkdirSync(SOURCE, { recursive: true });
  fs.mkdirSync(SECOND, { recursive: true });
  fs.mkdirSync(OUTSIDE, { recursive: true });
  fs.mkdirSync(FS_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTSIDE, 'secrets.pdf'), Buffer.from('%PDF-1.4\n' + marker('OUTSIDE')));
  put('certificates/2019/s107.pdf', docWith('CERT'));
  put('rates/notice-2021.pdf', docWith('RATE'));
  put('correspondence/letter.pdf', docWith('LETTER'));
  put('photos/frontage.jpg', docWith('PHOTO'));
  put('empty.pdf', Buffer.alloc(0));
  put('notes.exe', Buffer.from('MZ' + marker('EXE')));
  put('huge.pdf', Buffer.alloc(3 * 1024 * 1024, 0x41));
  fs.writeFileSync(path.join(SECOND, 'other.pdf'), docWith('SECOND'));
  // The escapes: a symlink to a file outside, and a symlinked DIRECTORY.
  let symlinksMade = true;
  try {
    fs.symlinkSync(path.join(OUTSIDE, 'secrets.pdf'), path.join(SOURCE, 'escape.pdf'));
    fs.symlinkSync(OUTSIDE, path.join(SOURCE, 'elsewhere'));
  } catch { symlinksMade = false; }

  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    // =====================================================================
    section('1. NOTHING DECLARED — the load is refused, and says what to do');
    // A council that has not put the export anywhere the server can see must be
    // told that, once, in a sentence naming the setting. Not retried three
    // times, not a stack trace, and not a load that appears to start.
    // =====================================================================
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR }, env)) {
      console.error('The server did not start.'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The API is up and this suite is signed in', !!tok);

    const noSources = (await G('/api/migration/document-sources')).body;
    ok('With nothing declared, the server says so rather than offering a folder picker',
      noSources?.configured === false && (noSources.sources || []).length === 0);
    ok('…and the note names the setting an administrator has to change',
      /MIGRATION_DOCUMENT_ROOTS/.test(noSources?.note || ''), (noSources?.note || '').slice(0, 90));

    const seedP0 = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 1`)).v;
    const refused = await runBatch('documents', csv(MANIFEST, [['certificates/2019/s107.pdf', 'property', seedP0, '', '', '', '']]));
    ok('A document load with no declared source folder is REFUSED, not failed halfway',
      refused.status === 'failed' && refused.stage === 'refused', `${refused.status}/${refused.stage}`);
    ok('…and the refusal explains where documents come from and who sets it',
      /MIGRATION_DOCUMENT_ROOTS/.test(refused.error || '') && /not uploaded through the browser|too large|hundreds of gigabytes/i.test(refused.error || ''),
      (refused.error || '').slice(0, 120));
    ok('…and it is marked refused on the summary, so nothing retries it',
      refused.summary?.refused === true);
    ok('…and not one attachment was created', await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`) === 0);

    // =====================================================================
    section('2. THE DECLARED FOLDERS — a list, never a path from the browser');
    // =====================================================================
    // Encryption ON from here: a council's document set is the single largest
    // personal-data holding it has, and the whole reason the storage work went
    // first was so it lands on the share already sealed.
    if (!await startApi({
      ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR, ATTACHMENT_ENCRYPTION: 'on',
      MIGRATION_DOCUMENT_ROOTS: [SOURCE, SECOND, '/etc', path.join(SCRATCH, 'nope')].join(';'),
      MIGRATION_DOCUMENT_MAX_BYTES: String(1024 * 1024),
    }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    const srcList = (await G('/api/migration/document-sources')).body;
    const byPath = Object.fromEntries((srcList.sources || []).map((s) => [s.path, s]));
    ok('The declared folders are published with an id, so the browser picks rather than types',
      (srcList.sources || []).length === 4 && byPath[SOURCE]?.id && byPath[SOURCE].ok === true);
    ok('A system directory is refused as a source even when an administrator declares it',
      byPath['/etc']?.ok === false && /system directory/i.test(byPath['/etc']?.detail || ''), byPath['/etc']?.detail);
    ok('A folder that is not there is reported as unusable rather than failing at load time',
      byPath[path.join(SCRATCH, 'nope')]?.ok === false && /does not exist/i.test(byPath[path.join(SCRATCH, 'nope')]?.detail || ''));

    const anon = await fetch(BASE + '/api/migration/document-sources', { headers: H });
    ok('The folder list is not readable without the migration permission — it describes the server',
      anon.status === 401 || anon.status === 403, String(anon.status));

    const plan = (await G('/api/migration/plan')).body;
    const docStep = (plan.steps || []).find((s) => s.key === 'documents');
    ok('Documents is a step in the plan, after the registers it hangs off',
      !!docStep && docStep.order >= 6 && (docStep.dependsOn || []).includes('property'));
    ok('…and it tells the wizard its file is an INDEX of files, not the data',
      docStep?.filesFrom === 'source-folder');
    const templ = (await G('/api/migration/template/documents')).text;
    ok('The shipped template names a path, a record and a record type in its worked example',
      /certificates\/.+\.pdf/.test(templ) && /property/.test(templ), templ.trim().split('\n')[1]?.slice(0, 70));

    // =====================================================================
    section('3. A MANIFEST RESOLVES FILES TO RECORDS BY NATURAL KEY');
    // The keys the earlier loaders established: the council's own property
    // number, its assessment number, its customer number, and the legacy
    // reference a customer was loaded under. Not a name — a name is not an
    // identity, which is the same reason the ownership loader refuses one.
    // =====================================================================
    const seedP = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 1`)).v;
    const seedA = (await one(`SELECT assessment_number AS v FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`)).v;
    const seedC = (await one(`SELECT customer_number AS v FROM property.customer ORDER BY customer_number LIMIT 1`)).v;
    await db.query(`UPDATE property.customer SET legacy_ref='OLD-CUST-7' WHERE customer_number=$1`, [seedC]);

    const good = csv(MANIFEST, [
      ['certificates/2019/s107.pdf', 'property', seedP, 'Section 10.7 Certificate', 'Certificate', '14/03/2019', 'Authority'],
      ['rates/notice-2021.pdf', 'assessment', seedA, 'Rate notice 2021', 'Notice', '01/07/2021', 'Authority'],
      ['correspondence/letter.pdf', 'customer', seedC, 'Letter about rates', 'Correspondence', '', 'Authority'],
      // The same customer, named by the legacy reference they were loaded under.
      ['photos/frontage.jpg', 'Customer', 'OLD-CUST-7', 'Frontage photo', 'Photo', '', 'TRIM'],
    ]);

    const preview = await runBatch('documents', good, { mode: 'preview', options: { sourceRoot: byPath[SOURCE].id } });
    ok('A dry run over the manifest completes', preview.status === 'completed', `${preview.status} ${preview.error || ''}`);
    ok('…and promises the four insertions the commit is going to make',
      preview.inserted === 4 && preview.failed === 0, `+${preview.inserted} !${preview.failed}`);
    ok('…and wrote nothing', await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`) === 0);
    const volume = (preview.summary?.checks || []).find((c) => c.key === 'documents.volume');
    ok('…and says how much the load will move and WHERE it is going, before a byte moves',
      !!volume && /4 file/.test(volume.detail) && volume.detail.includes(FS_DIR), volume?.detail?.slice(0, 120));

    const load = await runBatch('documents', good, { options: { sourceRoot: byPath[SOURCE].id } });
    ok('The commit loads every file', load.status === 'completed' && load.inserted === 4, `${load.status} +${load.inserted} !${load.failed}`);
    const firstBatch = load.id;

    const filed = await db.query(
      `SELECT a.entity_code, a.file_name, a.field_code, a.document_date, a.source_system, a.byte_size, a.checksum_sha256,
              a.storage, a.storage_path, a.source_ref
         FROM property.attachment a WHERE a.source_ref IS NOT NULL ORDER BY a.file_name`);
    ok('Four documents are filed', filed.rowCount === 4, String(filed.rowCount));
    const onProperty = await one(
      `SELECT a.file_name AS n FROM property.attachment a JOIN property.property p ON p.id=a.record_id
        WHERE a.entity_code='property' AND p.property_number=$1`, [seedP]);
    ok('The certificate is filed against the PROPERTY its number named', onProperty?.n === 'Section 10.7 Certificate', onProperty?.n);
    const onAssessment = await one(
      `SELECT a.file_name AS n FROM property.attachment a JOIN property.rate_assessment r ON r.id=a.record_id
        WHERE a.entity_code='rate_assessment' AND r.assessment_number=$1`, [seedA]);
    ok('The rate notice is filed against the ASSESSMENT its number named', onAssessment?.n === 'Rate notice 2021', onAssessment?.n);
    const onCustomer = await db.query(
      `SELECT a.file_name AS n FROM property.attachment a JOIN property.customer c ON c.id=a.record_id
        WHERE a.entity_code='customer' AND c.customer_number=$1 ORDER BY a.file_name`, [seedC]);
    ok('Both customer documents reach the same customer — one by number, one by the LEGACY reference',
      onCustomer.rowCount === 2, onCustomer.rows.map((r) => r.n).join(', '));
    const dated = await one(`SELECT document_date::text AS d, created_at::date::text AS c, source_system AS s FROM property.attachment WHERE file_name='Section 10.7 Certificate'`);
    ok('The date ON the document is kept, and is what the documents list will order and show',
      dated?.d === '2019-03-14' && dated?.c === '2019-03-14', `${dated?.d} / ${dated?.c}`);
    ok('…and so is the system it was migrated out of, on the row rather than only in the ledger', dated?.s === 'Authority');

    // =====================================================================
    section('4. THE BYTES WENT WHERE THE COUNCIL POINTED THEM, ENCRYPTED');
    // =====================================================================
    const external = filed.rows.filter((r) => r.storage === 'filesystem' && r.storage_path);
    ok('Every migrated document says its bytes are on the file share, not in the database',
      external.length === 4, `${external.length} of ${filed.rowCount}`);
    const dbBytes = await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL AND content IS NOT NULL`);
    ok('…and no copy was left behind in the database column', dbBytes === 0, String(dbBytes));
    const onDisk = walk(FS_DIR);
    ok('The files really are on the share', onDisk.length >= 4, `${onDisk.length} objects under ${FS_DIR}`);
    const diskText = onDisk.map((f) => fs.readFileSync(f)).map((b) => b.toString('latin1')).join('\n');
    ok('The share holds CIPHERTEXT — the document text is not readable by anyone who can list the folder',
      !diskText.includes(marker('CERT')) && !diskText.includes(marker('RATE')));
    ok('…and every object carries the encryption envelope', onDisk.every((f) => {
      const b = fs.readFileSync(f);
      return b.length > 4 && b.slice(0, 4).toString('latin1') === 'LGB1';
    }));
    const attId = (await one(`SELECT id FROM property.attachment WHERE file_name='Section 10.7 Certificate'`)).id;
    const got = await download(`/api/attachments/${attId}/download`);
    ok('A migrated document downloads through the ORDINARY attachments API — it is not a special kind of document',
      got.status === 200 && got.buf.toString('latin1').includes(marker('CERT')), String(got.status));

    // =====================================================================
    section('5. THE LEDGER HOLDS A CATALOGUE CARD, NOT THE DOCUMENTS');
    // `imports.import_row.raw` is jsonb and is retained for thirty days. Putting
    // a document set in it would make the migration ledger a second copy of the
    // council's whole document history, inside the database — which is exactly
    // what the storage work has just spent its effort getting files OUT of.
    // =====================================================================
    const ledger = await one(
      `SELECT COALESCE(SUM(pg_column_size(raw) + pg_column_size(mapped)),0)::bigint AS b, count(*)::int AS n
         FROM imports.import_row WHERE batch_id=$1`, [firstBatch]);
    // A ledger row is a CATALOGUE CARD, so its size is bounded by the length of
    // a path and a title and has nothing to do with how large the document is.
    // That is the property being asserted — measured again against a 39 MB load
    // in section 10, where the ratio is the visible thing.
    ok('A ledger row for a document is the size of a catalogue card, whatever the document weighs',
      Number(ledger.b) / Math.max(1, Number(ledger.n)) < 2000,
      `${Math.round(Number(ledger.b) / Math.max(1, Number(ledger.n)))} bytes per row`);
    const ledgerText = (await db.query(`SELECT raw::text || mapped::text AS t FROM imports.import_row WHERE batch_id=$1`, [firstBatch]))
      .rows.map((r) => r.t).join('\n');
    ok('…and not one file marker appears anywhere in it',
      !['CERT', 'RATE', 'LETTER', 'PHOTO'].some((k) => ledgerText.includes(marker(k))));
    ok('…while the card itself is complete: the path, the record and the size it found',
      /certificates\/2019\/s107\.pdf/.test(ledgerText) && /__bytes/.test(ledgerText));
    const linked = await count(
      `SELECT count(*)::int AS n FROM imports.import_row r JOIN property.attachment a ON a.id = r.target_id
        WHERE r.batch_id=$1`, [firstBatch]);
    ok('…and every ledger row names the attachment it produced, so the load can be traced without keeping the file',
      linked === 4, String(linked));

    // =====================================================================
    section('6. RE-RUNNING THE SAME MANIFEST DOES NOT DUPLICATE');
    // =====================================================================
    const before = await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`);
    const objectsBefore = walk(FS_DIR).length;
    const rerun = await runBatch('documents', good, { options: { sourceRoot: byPath[SOURCE].id } });
    ok('A second run of the same manifest matches all four instead of loading them again',
      rerun.status === 'completed' && rerun.updated === 4 && rerun.inserted === 0, `+${rerun.inserted} ~${rerun.updated}`);
    ok('…and the register holds four documents, not eight',
      await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`) === before, String(before));
    ok('…and nothing was written to the share a second time — an unchanged file is not re-stored',
      walk(FS_DIR).length === objectsBefore, `${walk(FS_DIR).length} vs ${objectsBefore}`);
    const rerunRows = (await G(`/api/migration/batches/${rerun.id}/rows`)).body || [];
    ok('…and every row is recorded as a MATCH on its natural key, not as a new document',
      rerunRows.length === 4 && rerunRows.every((r) => r.action === 'update' && r.status === 'applied' && r.recordId),
      rerunRows.map((r) => r.action).join(','));
    ok('…and each one still points at the same attachment it created the first time',
      new Set(rerunRows.map((r) => r.recordId)).size === 4
      && rerunRows.every((r) => filed.rows.some((f) => f.source_ref === r.key)));

    // A file that HAS changed is replaced.
    put('certificates/2019/s107.pdf', docWith('CERT2', 1300));
    const changed = await runBatch('documents', good, { options: { sourceRoot: byPath[SOURCE].id } });
    ok('A scan that has been re-done on the share replaces the one already loaded',
      changed.status === 'completed' && changed.updated === 4, `~${changed.updated}`);
    const after = await one(`SELECT byte_size, checksum_sha256 FROM property.attachment WHERE file_name='Section 10.7 Certificate'`);
    ok('…and the register now holds the new bytes, with a new checksum and size',
      Number(after.byte_size) === docWith('CERT2', 1300).length
      && after.checksum_sha256 !== filed.rows.find((r) => r.file_name === 'Section 10.7 Certificate').checksum_sha256);
    const got2 = await download(`/api/attachments/${attId}/download`);
    ok('…and downloading it hands back the NEW document', got2.buf.toString('latin1').includes(marker('CERT2')));

    // =====================================================================
    section('7. EVERY WAY A FILE CAN BE UNUSABLE IS A ROW, NOT A CRASH');
    // A council's export index is decades old. It names files that were deleted
    // in 2011, files that failed to scan, and things that are not documents at
    // all. One bad line must not stop the other four hundred thousand.
    // =====================================================================
    const bad = csv(MANIFEST, [
      ['certificates/2019/does-not-exist.pdf', 'property', seedP, 'Missing', '', '', ''],
      ['empty.pdf', 'property', seedP, 'Empty scan', '', '', ''],
      ['huge.pdf', 'property', seedP, 'Too big', '', '', ''],
      ['notes.exe', 'property', seedP, 'Not a document', '', '', ''],
      ['certificates/2019/s107.pdf', 'property', 'NO-SUCH-PROPERTY', 'Orphan', '', '', ''],
      ['certificates/2019/s107.pdf', 'assessment', 'NO-SUCH-ASSESSMENT', 'Orphan 2', '', '', ''],
      ['', 'property', seedP, 'No path at all', '', '', ''],
      ['rates/notice-2021.pdf', 'property', seedP, 'A good row among the bad ones', 'Notice', '', ''],
    ]);
    const partial = await runBatch('documents', bad, { options: { sourceRoot: byPath[SOURCE].id } });
    ok('A manifest with seven unusable rows and one good one is partially_completed — terminal, and the good row loaded',
      partial.status === 'partially_completed' && partial.inserted === 1 && partial.failed === 7,
      `${partial.status} +${partial.inserted} !${partial.failed}`);
    const badRows = (await G(`/api/migration/batches/${partial.id}/rows?status=error&limit=50`)).body || [];
    const msg = (n) => (badRows.find((r) => r.row === n)?.error || '');
    ok('A file that is not there says so, naming the path', /no file at/i.test(msg(1)), msg(1).slice(0, 80));
    ok('An empty file is called a failed scan rather than loaded as a document', /empty/i.test(msg(2)), msg(2).slice(0, 80));
    ok('A file over the cap names the size and the setting that raises it',
      /larger than/i.test(msg(3)) && /MIGRATION_DOCUMENT_MAX_BYTES/.test(msg(3)), msg(3).slice(0, 100));
    ok('Something that is not a document is refused by KIND, whatever the manifest calls it',
      /not a kind of file this imports/i.test(msg(4)), msg(4).slice(0, 80));
    ok('A property number that is not in the register names the dataset to load first',
      /not in the register/i.test(msg(5)) && /Properties/.test(msg(5)), msg(5).slice(0, 90));
    ok('…and so does an assessment number', /not in the register/i.test(msg(6)) && /Rate Assessments/.test(msg(6)), msg(6).slice(0, 90));
    ok('A row naming no file at all is reported rather than skipped in silence', /names no file/i.test(msg(7)), msg(7).slice(0, 60));
    ok('The failures are downloadable with their raw row, so the index can be corrected and re-run',
      badRows.every((r) => r.raw && Object.keys(r.raw).length > 0));

    // =====================================================================
    section('8. TRAVERSAL, SYMLINKS AND ABSOLUTE PATHS ARE REFUSED');
    // This is a file-read primitive. `migration.run` is a cutover permission,
    // not root on the machine, and the assertions below are the difference.
    // =====================================================================
    const attacks = [
      ['../not-declared/secrets.pdf', 'a relative path climbing out of the folder'],
      ['../../../../etc/passwd', 'a classic traversal'],
      ['..\\..\\not-declared\\secrets.pdf', 'the Windows spelling of the same thing'],
      ['/etc/passwd', 'an absolute path'],
      ['/etc/shadow', 'an absolute path to something only root can read'],
      ['certificates/../../not-declared/secrets.pdf', 'a traversal buried mid-path'],
      ['./../not-declared/secrets.pdf', 'a traversal that starts by looking harmless'],
      ['escape.pdf', 'a symlink pointing at a file outside the folder'],
      ['elsewhere/secrets.pdf', 'a symlinked DIRECTORY leading outside the folder'],
      ['C:\\Windows\\win.ini', 'a Windows drive letter'],
      ['//etc/passwd', 'a UNC-looking path'],
    ];
    const attackCsv = csv(MANIFEST, attacks.map(([p]) => [p, 'property', seedP, 'attack', '', '', '']));
    const attacked = await runBatch('documents', attackCsv, { options: { sourceRoot: byPath[SOURCE].id } });
    ok('Every one of the eleven escapes is refused',
      attacked.failed === attacks.length && attacked.inserted === 0,
      `${attacked.status} +${attacked.inserted} !${attacked.failed}`);
    const attackRows = (await G(`/api/migration/batches/${attacked.id}/rows?status=error&limit=50`)).body || [];
    attacks.forEach(([p, what], i) => {
      const m = attackRows.find((r) => r.row === i + 1)?.error || '';
      ok(`Refused: ${what}`, /outside|absolute|may not contain|not a kind of file|no file at|link to/i.test(m) && m.length > 0, m.slice(0, 90));
    });
    if (symlinksMade) {
      ok('The symlink out of the folder is refused BY WHERE IT LEADS, not by its name — realpath is what decides',
        /link to .*not-declared|outside the document source folder/i.test(attackRows.find((r) => r.row === 8)?.error || ''),
        (attackRows.find((r) => r.row === 8)?.error || '').slice(0, 110));
    } else { note('symlinks could not be created on this filesystem — the two link cases were still refused as paths'); }
    const stolen = await db.query(
      `SELECT id FROM property.attachment WHERE file_name='attack' OR file_name IN ('passwd','shadow','secrets.pdf','win.ini')`);
    ok('Nothing outside the declared folder reached the register', stolen.rowCount === 0, String(stolen.rowCount));
    const anyOutside = walk(FS_DIR).map((f) => fs.readFileSync(f).toString('latin1')).join('');
    ok('…and nothing outside it reached the attachment store', !anyOutside.includes(marker('OUTSIDE')));

    // A folder the administrator did NOT declare cannot be named into existence.
    const undeclared = await runBatch('documents', csv(MANIFEST, [['secrets.pdf', 'property', seedP, 'x', '', '', '']]),
      { options: { sourceRoot: OUTSIDE } });
    ok('Naming an undeclared folder in the batch options is refused outright',
      undeclared.status === 'failed' && /not one of the document source folders/i.test(undeclared.error || ''),
      (undeclared.error || '').slice(0, 90));
    const wrongRoot = await runBatch('documents', csv(MANIFEST, [['other.pdf', 'property', seedP, 'x', '', '', '']]),
      { options: { sourceRoot: byPath[SOURCE].id } });
    ok('A file that exists in ANOTHER declared folder is still not readable from this one',
      wrongRoot.failed === 1 && wrongRoot.inserted === 0);
    const secondOk = await runBatch('documents', csv(MANIFEST, [['other.pdf', 'property', seedP, 'From the second share', 'Other', '', '']]),
      { options: { sourceRoot: byPath[SECOND].id } });
    ok('…and IS readable when the manifest is run against the folder it is in',
      secondOk.status === 'completed' && secondOk.inserted === 1, `${secondOk.status} +${secondOk.inserted}`);

    // =====================================================================
    section('9. REVERT REMOVES EXACTLY WHAT THAT BATCH CREATED — ROWS AND FILES');
    // =====================================================================
    const secondBatchFile = (await one(
      `SELECT storage_path AS p FROM property.attachment WHERE file_name='From the second share'`)).p;
    const secondFilePath = path.join(FS_DIR, secondBatchFile);
    ok('The other batch\'s file is on the share before the revert', fs.existsSync(secondFilePath));

    const keepPaths = (await db.query(
      `SELECT storage_path AS p FROM property.attachment WHERE source_ref IS NOT NULL AND file_name <> 'From the second share'`))
      .rows.map((r) => path.join(FS_DIR, r.p));
    const rev = await P(`/api/migration/batches/${secondOk.id}/revert`, {});
    ok('The batch reverts', rev.status === 201 || rev.status === 200, `${rev.status} ${rev.body?.message || ''}`);
    ok('…and deletes exactly the one row it created',
      rev.body?.deleted === 1 && Number(rev.body?.filesDeleted) === 1, JSON.stringify(rev.body || {}).slice(0, 140));
    ok('…and the FILE is gone from the share, not merely unreferenced', !fs.existsSync(secondFilePath));
    ok('…and every other batch\'s files are untouched', keepPaths.every((p) => fs.existsSync(p)), `${keepPaths.length} kept`);
    ok('…and reverting again is refused rather than deleting somebody else\'s work',
      (await P(`/api/migration/batches/${secondOk.id}/revert`, {})).status === 409);

    // The batch whose documents somebody has since built on cannot be undone
    // silently — the same rule every other loader lives under.
    const partialRevert = await P(`/api/migration/batches/${partial.id}/revert`, {});
    ok('A partially completed document load can still be undone — the good rows are real rows',
      partialRevert.status === 201 || partialRevert.status === 200, String(partialRevert.status));
    ok('…and it removed the one document it managed to load, and its file',
      partialRevert.body?.deleted === 1 && Number(partialRevert.body?.filesDeleted) === 1,
      JSON.stringify(partialRevert.body || {}).slice(0, 120));
    const previewRevert = await P(`/api/migration/batches/${preview.id}/revert`, {});
    ok('A dry run cannot be reverted — it wrote nothing', previewRevert.status === 400, String(previewRevert.status));

    // =====================================================================
    section('10. A REALISTIC VOLUME, THROUGH THE SAME PATH');
    // =====================================================================
    const scaleDir = 'bulk';
    const body = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(20 * 1024)]);
    for (let i = 0; i < SCALE_FILES; i++) put(`${scaleDir}/${String(i % 50).padStart(2, '0')}/doc-${i}.pdf`, body);
    const props = (await db.query(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 500`)).rows.map((r) => r.v);
    const scaleCsv = csv(MANIFEST, Array.from({ length: SCALE_FILES }, (_, i) =>
      [`${scaleDir}/${String(i % 50).padStart(2, '0')}/doc-${i}.pdf`, 'property', props[i % props.length], `Bulk document ${i}`, 'Bulk', '', 'Authority']));
    const t0 = Date.now();
    const scale = await runBatch('documents', scaleCsv, { options: { sourceRoot: byPath[SOURCE].id } });
    const secs = (Date.now() - t0) / 1000;
    const mb = (SCALE_FILES * body.length) / 1024 / 1024;
    ok(`${SCALE_FILES.toLocaleString()} documents (${mb.toFixed(0)} MB) load through the manifest path`,
      scale.status === 'completed' && scale.inserted === SCALE_FILES, `${scale.status} +${scale.inserted} !${scale.failed}`);
    note(`${SCALE_FILES.toLocaleString()} files in ${secs.toFixed(1)}s — ${(SCALE_FILES / secs).toFixed(0)} files/sec, ${(mb / secs).toFixed(1)} MB/sec, read from the share, encrypted and written to the store`);
    ok('…in a sane time', secs < 300, `${secs.toFixed(1)}s`);
    // The claim of section 5 at scale. The number that matters is bytes of
    // ledger PER DOCUMENT, because it does not move with the size of the
    // document: the card holds a path, a title and a size. These test files are
    // deliberately small (20 KB) to keep the gate quick, so the ratio here is
    // the pessimistic one — a council's scans average hundreds of kilobytes and
    // the same card is then a rounding error against them.
    const scaleLedger = await one(
      `SELECT COALESCE(SUM(pg_column_size(raw) + pg_column_size(mapped)),0)::bigint AS b, count(*)::int AS n
         FROM imports.import_row WHERE batch_id=$1`, [scale.id]);
    const perDoc = Number(scaleLedger.b) / Math.max(1, Number(scaleLedger.n));
    ok('The migration ledger stays a catalogue at scale — under a kilobyte per document, whatever the document weighs',
      perDoc < 1024 && Number(scaleLedger.b) < (SCALE_FILES * body.length) / 20,
      `${(Number(scaleLedger.b) / 1024).toFixed(0)} KB of ledger for ${mb.toFixed(0)} MB of documents (${perDoc.toFixed(0)} bytes per document)`);
    note(`at a realistic 500 KB per scan that card is ${((perDoc / (500 * 1024)) * 100).toFixed(3)}% of the document set, against 100% if the bytes were staged in the ledger`);
    const rerunT0 = Date.now();
    const scaleAgain = await runBatch('documents', scaleCsv, { options: { sourceRoot: byPath[SOURCE].id } });
    const rerunSecs = (Date.now() - rerunT0) / 1000;
    ok('Re-running the whole manifest matches every one of them instead of storing them again',
      scaleAgain.updated === SCALE_FILES && scaleAgain.inserted === 0, `~${scaleAgain.updated}`);
    note(`re-run of the same ${SCALE_FILES.toLocaleString()} files in ${rerunSecs.toFixed(1)}s — every file re-read and hashed, none re-written`);

    // =====================================================================
    section('11. THE READINESS AND PRIVACY CONTRACTS STILL HOLD');
    // =====================================================================
    const plan2 = (await G('/api/privacy/erasure/plan')).body;
    ok('The erasure plan still covers the whole database — the new columns were classified, not forgotten',
      plan2?.planIntegrity?.satisfied === true || (plan2?.planIntegrity?.unclassified || []).length === 0,
      JSON.stringify(plan2?.planIntegrity?.unclassified || []).slice(0, 120));
    const readiness = (await G('/api/migration/readiness')).body;
    ok('The readiness checklist still answers', Array.isArray(readiness?.groups) && readiness.groups.length > 0);

  } catch (e) {
    fail++; fails.push('Suite crashed: ' + e.message);
    console.error('\n  ✗  The suite itself failed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fails.length) console.log('Failed:\n - ' + fails.join('\n - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
