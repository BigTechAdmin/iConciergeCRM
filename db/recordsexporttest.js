/* =============================================================================
 * LGERP EDRMS export self-test — the folder a council hands to their EDRMS.
 *
 * WHAT IS BEING PROVED, AND WHY EACH ONE MATTERS
 * ---------------------------------------------------------------------------
 * Most NSW councils already run an EDRMS. LGERP's built-in repository exists for
 * the ones that do not, and for them it must not become a trap: the day they buy
 * Content Manager, twenty years of documents have to be able to leave. The
 * export is that door, and every EDRMS on the market has a bulk loader that eats
 * a delimited index plus files on disk — so the door fits products we have never
 * seen, without an adapter we could not test.
 *
 *   1.  EXPORT IS IMPORT, REVERSED. Migration dataset 18 reads a folder of files
 *       plus an index CSV; this writes exactly that. So the strongest available
 *       proof is not a schema assertion: it is a ROUND TRIP. Section 7 exports
 *       the corpus, declares the export folder as a document source, feeds
 *       index.csv straight back through the importer and compares checksums.
 *
 *   2.  PLAINTEXT ON THE WAY OUT. Objects at rest may carry the `LGB1` envelope.
 *       An EDRMS ingest reading the folder would otherwise file ciphertext as a
 *       PDF — a mistake this codebase has already made once, on a public
 *       noticeboard that served ciphertext as a JPEG. Section 5 exports a corpus
 *       that is HALF in the database and HALF sealed on a share, asserts every
 *       exported file is byte-identical to the original, and greps the whole
 *       export tree for the magic.
 *
 *   3.  ARBITRARY FILE WRITE IS WORSE THAN ARBITRARY FILE READ. The destination
 *       is chosen from a list the administrator declared in the environment,
 *       never typed; a system directory is refused even when declared; a symlink
 *       out of the destination is refused after realpath, not before; and a
 *       folder holding somebody else's files is not written into. Section 3
 *       and section 8.
 *
 *   4.  A DOCUMENT TITLE IS UNTRUSTED TEXT ABOUT TO BECOME A PATH. Traversal,
 *       `CON`, trailing dots and spaces, 400 characters, non-ASCII, and two
 *       documents whose names collide. Section 6.
 *
 *   5.  PER-ROW ERRORS, NEVER A WHOLE-RUN ABORT — a checksum that does not
 *       match, an object that is not there, a stored file nobody ever described.
 *       Section 9, which also proves the run still finishes and the other
 *       documents still come across.
 *
 *   6.  THE COUNTS ARE TRUE. manifest.json is reconciled against what is
 *       actually on the disk, and the count of DERIVED metadata — rows the
 *       backfill guessed — is asserted, because hiding that number would make
 *       the export look better than it is.
 *
 *   7.  AN EXPORT IS NOT A CAPTURE. `custodian` is untouched by all of it.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/recordsexporttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
/* The one shared comment stripper, db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_recordsexporttest';
const PORT = 4163;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-recexp-'));
const SOURCE = path.join(SCRATCH, 'records-share');      // where the corpus is loaded FROM
const DEST = path.join(SCRATCH, 'edrms-out');            // the declared destination
const DEST2 = path.join(SCRATCH, 'edrms-out-2');         // a second one, kept empty
const OUTSIDE = path.join(SCRATCH, 'not-declared');      // what an escape aims at
const FS_DIR = path.join(SCRATCH, 'attachments');        // the attachment share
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

const csvOut = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';
const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));

/** The dataset-18 manifest header, in the loader's own field order. */
const MANIFEST = ['File Path', 'Record Type', 'Record Number', 'Document Title', 'Document Type', 'Document Date', 'Source System'];

/** A small RFC-4180 reader, because the index this suite checks is a CSV with
 *  quoted cells in it and half-parsing it with split(',') would make the
 *  assertions agree with the bug. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') { /* ignore */ }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const headers = rows.shift() || [];
  return rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '')
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

/* --------------------------------------------------------------------------
 * The corpus. Every document carries a MARKER unique to this run and to the
 * document, which is what the export tree is searched for — proving the bytes
 * that came out are the bytes that went in rather than something that merely
 * has the right length.
 * ------------------------------------------------------------------------ */
const RUN = crypto.randomBytes(6).toString('hex').toUpperCase();
const marker = (k) => `LGERPEXP${RUN}${k}`;
function docWith(k, pad = 700) {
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
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING, ...extra },
    stdio: 'ignore',
  });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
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

/** Upload a dataset-18 manifest and wait for the load. */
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
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}

/** Start an export and wait for it. The terminal list comes FROM THE SERVER —
 *  `partially_completed` is terminal, and a poller carrying its own copy of that
 *  list is exactly the bug this suite refuses to reproduce. */
async function runExport(body) {
  const started = await P('/api/records/export/runs', body);
  if (started.status >= 400) return { failedToStart: started.body?.message || started.text, status: started.status };
  const id = started.body.exportId;
  for (let i = 0; i < 1200; i++) {
    const p = (await G(`/api/records/export/runs/${id}`)).body;
    const terminal = p?.terminalStatuses || ['completed', 'partially_completed', 'failed'];
    if (p && terminal.includes(p.status)) return p;
    await sleep(200);
  }
  return { exportId: id, status: 'timed-out' };
}

/* --------------------------------------------------------------------------
 * The documents. Four are loaded while the store is the DATABASE and encryption
 * is off; four while it is a SHARE and encryption is on. That mixture is the
 * point: a real council is half way through a relocation, and an export that
 * followed the CURRENT setting instead of each row would be complete only on a
 * council that had never changed it.
 * ------------------------------------------------------------------------ */
const DOCS = [
  { k: 'CERT',  file: 'certificates/2019/s107.pdf',   phase: 1, title: 'Section 10.7 certificate', date: '14/03/2019', type: 'Certificate' },
  { k: 'RATE',  file: 'rates/notice-2021.pdf',        phase: 1, title: 'Rates notice 2021 .. ',    date: '01/07/2021', type: 'Notice' },
  { k: 'TRAV',  file: 'correspondence/letter.pdf',    phase: 1, title: '../../../etc/cron.d/pwned', date: '02/02/2020', type: 'Correspondence' },
  // No date on purpose: the title alone becomes the file name, which is the
  // case where a reserved DOS device name is actually reachable.
  { k: 'DEVICE', file: 'misc/console.pdf',            phase: 1, title: 'CON',                      date: '',           type: 'Correspondence' },
  { k: 'LONG',  file: 'misc/long.pdf',                phase: 2, title: 'A'.repeat(400),            date: '04/04/2020', type: 'Correspondence' },
  { k: 'UTF',   file: 'misc/utf8.pdf',                phase: 2, title: 'Café Ngā résumé — Ötztal', date: '05/05/2020', type: 'Correspondence' },
  { k: 'DUP1',  file: 'misc/dup-a.pdf',               phase: 2, title: 'Duplicate letter',         date: '06/06/2020', type: 'Correspondence' },
  { k: 'DUP2',  file: 'misc/dup-b.pdf',               phase: 2, title: 'Duplicate letter',         date: '06/06/2020', type: 'Correspondence' },
];

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP EDRMS export self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  for (const d of [SOURCE, DEST, DEST2, OUTSIDE, FS_DIR]) fs.mkdirSync(d, { recursive: true });
  for (const d of DOCS) put(d.file, docWith(d.k));

  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    // =====================================================================
    section('1. NOTHING DECLARED — the export is refused, and names the setting');
    // A council that has not been given a destination must be told that, in a
    // sentence, before anything is started — not handed a folder picker with
    // nothing in it, and never a text box.
    // =====================================================================
    if (!await startApi({ ATTACHMENT_STORAGE: 'database', MIGRATION_DOCUMENT_ROOTS: SOURCE }, env)) {
      console.error('The server did not start.'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The API is up and this suite is signed in', !!tok);

    const noDest = (await G('/api/records/export/destinations')).body;
    ok('With nothing declared, the server says so rather than offering a folder picker',
      noDest?.configured === false && (noDest.destinations || []).length === 0);
    ok('…and the note names the setting an administrator has to change, and says why it is not typed here',
      /RECORDS_EXPORT_ROOTS/.test(noDest?.note || '') && /decrypted/i.test(noDest?.note || ''), (noDest?.note || '').slice(0, 90));
    const refused = await P('/api/records/export/preview', {});
    ok('A preview with no declared destination is refused with an explanation, not a stack trace',
      refused.status === 400 && /RECORDS_EXPORT_ROOTS/.test(refused.body?.message || ''), String(refused.status));

    // =====================================================================
    section('2. THE DECLARED DESTINATIONS — a list, never a path from the browser');
    // =====================================================================
    const ESCAPE_ROOT = path.join(SCRATCH, 'symlinked-root');
    let symlinksMade = true;
    try { fs.symlinkSync('/etc', ESCAPE_ROOT); } catch { symlinksMade = false; }

    const ROOTS = [DEST, DEST2, '/etc', path.join(SCRATCH, 'nope'), ESCAPE_ROOT].join(';');
    const baseEnv = { ATTACHMENT_STORAGE: 'database', MIGRATION_DOCUMENT_ROOTS: SOURCE, RECORDS_EXPORT_ROOTS: ROOTS };
    if (!await startApi(baseEnv, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    const dests = (await G('/api/records/export/destinations')).body;
    const byPath = Object.fromEntries((dests.destinations || []).map((d) => [d.path, d]));
    ok('The declared destinations are published with an id, so the browser picks rather than types',
      (dests.destinations || []).length === 5 && !!byPath[DEST]?.id && byPath[DEST].ok === true);
    ok('A system directory is refused as a destination even when an administrator declares it',
      byPath['/etc']?.ok === false && /system directory/i.test(byPath['/etc']?.detail || ''), byPath['/etc']?.detail);
    ok('A destination that is not there is reported as unusable rather than failing mid-export',
      byPath[path.join(SCRATCH, 'nope')]?.ok === false && /does not exist/i.test(byPath[path.join(SCRATCH, 'nope')]?.detail || ''));
    if (symlinksMade) {
      ok('A destination that is a SYMLINK to a system directory is refused after realpath, not before',
        byPath[ESCAPE_ROOT]?.ok === false && /resolves to \/etc/i.test(byPath[ESCAPE_ROOT]?.detail || ''), byPath[ESCAPE_ROOT]?.detail);
    } else { note('symlinks could not be created on this filesystem — the symlinked-root check was skipped'); }
    ok('…and the destination list warns that the export is decrypted before anyone starts one',
      /secure staging area/i.test(dests?.note || ''), (dests?.note || '').slice(0, 80));

    const anon = await fetch(BASE + '/api/records/export/destinations', { headers: H });
    ok('The destination list is not readable without signing in — it describes the server',
      anon.status === 401 || anon.status === 403, String(anon.status));

    // A path that is not on the list cannot be named into existence.
    const typedPath = await P('/api/records/export/preview', { destination: OUTSIDE });
    ok('A destination the administrator did not declare cannot be named by the caller',
      typedPath.status === 400 && /not one of the export destinations/i.test(typedPath.body?.message || ''),
      (typedPath.body?.message || '').slice(0, 80));

    // ---- the permission pair ---------------------------------------------
    // `migration.run` is necessary and not sufficient: an export decrypts every
    // document the council holds. A cutover officer loading registers for a
    // fortnight must not be able to make that copy on their own.
    const cutRole = (await P('/api/roles', { name: 'Export Test Cutover Officer', permissions: ['finance.view', 'migration.run'] })).body?.id;
    await P('/api/users', { username: 'export.cutover', password: 'cutover12345', displayName: 'Casey Cutover', roleId: cutRole, mustChangePassword: false });
    const cutTok = (await P('/api/auth/login', { username: 'export.cutover', password: 'cutover12345' })).body?.token;
    ok('A cutover officer (finance.view + migration.run) can sign in', !!cutTok);
    const cutDest = await G('/api/records/export/destinations', cutTok);
    ok('…and cannot even list the export destinations without admin.config',
      cutDest.status === 403 && /admin\.config/.test(cutDest.body?.message || ''), String(cutDest.status));
    const cutStart = await P('/api/records/export/runs', { destination: byPath[DEST].id }, cutTok);
    ok('…and cannot start an export, which would be a decrypted copy of the whole corpus',
      cutStart.status === 403, String(cutStart.status));

    // =====================================================================
    section('3. A CORPUS THAT IS HALF IN THE DATABASE AND HALF SEALED ON A SHARE');
    // Loaded through the document importer, so it is created exactly the way a
    // council's is — and so the export is reading real rows rather than rows
    // this suite invented to suit itself.
    // =====================================================================
    const seedP = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 1`)).v;
    const seedP2 = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number OFFSET 1 LIMIT 1`)).v;

    const phase1 = DOCS.filter((d) => d.phase === 1);
    const load1 = await runBatch('documents', csvOut(MANIFEST, phase1.map((d) => [d.file, 'property', seedP, d.title, d.type, d.date, 'Authority'])),
      { options: { sourceRoot: byPath[SOURCE] ? byPath[SOURCE].id : 'src1' } });
    ok('Four documents load while the store is the DATABASE and encryption is off',
      load1.status === 'completed' && load1.inserted === 4, `${load1.status} +${load1.inserted} !${load1.failed} ${load1.error || ''}`);

    // Encryption ON and the bytes on a share from here — the SAME council, half
    // relocated, which is the state an export has to survive.
    if (!await startApi({ ...baseEnv, ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR, ATTACHMENT_ENCRYPTION: 'on' }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const phase2 = DOCS.filter((d) => d.phase === 2);
    const load2 = await runBatch('documents', csvOut(MANIFEST, phase2.map((d) => [d.file, 'property', seedP2, d.title, d.type, d.date, 'Authority'])),
      { options: { sourceRoot: 'src1' } });
    ok('Four more load onto the SHARE with encryption on',
      load2.status === 'completed' && load2.inserted === 4, `${load2.status} +${load2.inserted} !${load2.failed} ${load2.error || ''}`);

    const onShare = walk(FS_DIR).filter((f) => !path.basename(f).startsWith('.'));
    const sealedOnShare = onShare.filter((f) => fs.readFileSync(f).slice(0, 4).toString('ascii') === 'LGB1');
    ok('The four on the share really are sealed at rest, so "the export decrypts" is a claim with something to prove',
      onShare.length === 4 && sealedOnShare.length === 4, `${sealedOnShare.length}/${onShare.length} sealed`);
    const inDatabase = await count(
      `SELECT count(*)::int AS n FROM property.attachment WHERE storage='database' AND content IS NOT NULL AND source_ref IS NOT NULL`);
    ok('…and the other four are still in the database, unmoved by the setting change', inDatabase === 4, String(inDatabase));

    // =====================================================================
    section('4. THE RECORDS METADATA — including the rows that are GUESSES');
    // This suite writes its own metadata rows rather than waiting on the capture
    // half, so the export is testable on its own. The titles are deliberately
    // hostile: they are about to become paths.
    // =====================================================================
    const attachments = (await db.query(
      `SELECT a.id, a.file_name, a.source_ref, a.checksum_sha256, a.storage, p.property_number
         FROM property.attachment a
         JOIN property.property p ON p.id = a.record_id
        WHERE a.source_ref IS NOT NULL ORDER BY a.source_ref`)).rows;
    ok('All eight documents are filed against their properties', attachments.length === 8, String(attachments.length));

    const byMarker = new Map();
    for (const a of attachments) {
      const d = DOCS.find((x) => a.source_ref.endsWith('|' + x.file));
      if (d) byMarker.set(d.k, a);
    }
    for (const d of DOCS) {
      const a = byMarker.get(d.k);
      if (!a) continue;
      // DUP1/DUP2 share a container AND a title AND a date, which is what makes
      // them collide. LONG/UTF sit in their own container so the long-name test
      // is about the name and not about the tree above it.
      const container = ['DUP1', 'DUP2'].includes(d.k) ? `${a.property_number}` : `${a.property_number}`;
      // ON CONFLICT because the capture half may already have described these on
      // the way in — this suite is asserting what the EXPORT does with metadata,
      // so it states the metadata it wants rather than depending on what another
      // service happened to write.
      /* `edrms_record_type` is stated here for the same reason every other column
       * is: this suite asserts what the EXPORT does with a description, not how
       * the description was arrived at. It is what the council's EDRMS calls this
       * kind of record — the half of "classified correctly OR mapped to the
       * correct EDRMS" that lives beside `external_container` (0219, 0234), and
       * the half a Content Manager import cannot work out for itself. */
      await db.query(
        `INSERT INTO platform.record_metadata
           (blob_table, blob_column, row_id, title, document_date, author, register_code, document_type,
            record_class, disposal_class, security_marking, external_container, edrms_record_type,
            source_system, metadata_source)
         VALUES ('property.attachment','content',$1,$2,$3,$4,'property',$5,
                 'Property Management - Certificates','FA450-08.01','council',$6,'Property File','Authority',$7)
         ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
            SET title=EXCLUDED.title, document_date=EXCLUDED.document_date, author=EXCLUDED.author,
                register_code=EXCLUDED.register_code, document_type=EXCLUDED.document_type,
                record_class=EXCLUDED.record_class, disposal_class=EXCLUDED.disposal_class,
                security_marking=EXCLUDED.security_marking, external_container=EXCLUDED.external_container,
                edrms_record_type=EXCLUDED.edrms_record_type,
                source_system=EXCLUDED.source_system, metadata_source=EXCLUDED.metadata_source`,
        [a.id, d.title, d.date ? d.date.split('/').reverse().join('-') : null, 'A. Officer', d.type, container,
         ['LONG', 'UTF'].includes(d.k) ? 'derived' : 'captured']);
    }
    const myIds = DOCS.map((d) => byMarker.get(d.k)?.id).filter(Boolean);
    const meta = await count(
      `SELECT count(*)::int AS n FROM platform.record_metadata WHERE row_id = ANY($1::uuid[])`, [myIds]);
    ok('Eight documents are described, two of them by a backfill guess', meta === 8, String(meta));
    const inRegister = await count(
      `SELECT count(*)::int AS n FROM platform.record_metadata WHERE register_code='property'`);
    ok('…and the property register is what this suite scopes its exports to', inRegister >= 8, String(inRegister));

    // One stored file that NOBODY described. Driven off record_metadata, the
    // export would otherwise not see it at all — a corpus that is quietly
    // incomplete, which is worse than a noisy failure.
    const orphan = (await one(
      `INSERT INTO property.attachment (entity_code, record_id, file_name, mime_type, byte_size, content, storage)
       SELECT 'property', p.id, 'undescribed.pdf', 'application/pdf', 9, decode('255044462d312e340a','hex'), 'database'
         FROM property.property p ORDER BY p.property_number LIMIT 1 RETURNING id`)).id;

    // =====================================================================
    section('5. THE DRY RUN — counts, gigabytes and the destination, before a byte moves');
    // =====================================================================
    const prev = await P('/api/records/export/preview', { destination: byPath[DEST].id, registers: ['property'] });
    ok('The preview answers how many and how big', prev.status < 400 && prev.body?.documents === 8,
      `${prev.body?.documents} document(s), ${prev.body?.humanBytes}`);
    ok('…and says how many of them are GUESSES, which is the number a records officer needs first',
      prev.body?.derived === 2 && /DERIVED/.test(prev.body?.derivedNote || ''), `derived=${prev.body?.derived}`);
    ok('…and warns, before anything is started, that what gets written is decrypted',
      /decrypted/i.test(prev.body?.plaintextWarning || '') && /staging area/i.test(prev.body?.plaintextWarning || ''));
    ok('…and names the destination it would write to', (prev.body?.destination?.path || '') === DEST);
    ok('…and WROTE NOTHING AT ALL', walk(DEST).length === 0 && fs.readdirSync(DEST).length === 0);

    const prev2 = await P('/api/records/export/preview', { destination: byPath[DEST2].id, registers: ['property'], from: '2020-01-01', to: '2020-12-31' });
    // Six of the eight carry a 2020 document date; the 2019 certificate, the 2021
    // rates notice and the dateless one fall outside it.
    ok('A date-scoped dry run counts only what falls inside it', prev2.body?.documents === 5, String(prev2.body?.documents));
    ok('…and a dry run against a second destination leaves that one untouched too', fs.readdirSync(DEST2).length === 0);
    const prevNone = await P('/api/records/export/preview', { destination: byPath[DEST].id, registers: ['no-such-register'] });
    ok('A scope that matches nothing says so rather than exporting everything', prevNone.body?.documents === 0);
    const prevAll = await P('/api/records/export/preview', { destination: byPath[DEST].id });
    ok('An unscoped dry run counts the stored files nobody has described',
      Number(prevAll.body?.undescribed || 0) >= 1, `${prevAll.body?.undescribed} undescribed`);

    // =====================================================================
    section('6. THE EXPORT — plaintext, byte-identical, under a human tree');
    // =====================================================================
    const run1 = await runExport({ destination: byPath[DEST].id, registers: ['property'] });
    ok('The export finishes', run1.status === 'completed', `${run1.status} ${run1.error || ''}`);
    ok('…and reports eight documents written and none failed', run1.written === 8 && run1.failed === 0, `+${run1.written} !${run1.failed}`);
    const dir1 = run1.folder;
    ok('…into a folder of its own inside the declared destination', typeof dir1 === 'string' && dir1.startsWith(DEST + path.sep), dir1);

    const files1 = walk(path.join(dir1, 'files'));
    ok('Eight files are on the disk', files1.length === 8, String(files1.length));

    // ---- the whole point: plaintext ---------------------------------------
    const anyCipher = walk(dir1).filter((f) => fs.readFileSync(f).includes(Buffer.from('LGB1', 'ascii')));
    ok('NOT ONE byte of the export carries the LGB1 envelope — an EDRMS reading this folder gets documents, not ciphertext',
      anyCipher.length === 0, anyCipher.map((f) => path.relative(dir1, f)).join(', '));

    // ---- and byte-identical to what went in -------------------------------
    const idx = parseCsv(fs.readFileSync(path.join(dir1, 'index.csv'), 'utf8'));
    ok('index.csv has one row per document', idx.length === 8, String(idx.length));
    let identical = 0, checksummed = 0;
    for (const d of DOCS) {
      const original = fs.readFileSync(path.join(SOURCE, d.file));
      const sha = crypto.createHash('sha256').update(original).digest('hex');
      const row = idx.find((r) => r['Checksum SHA-256'] === sha);
      if (!row) continue;
      checksummed++;
      const onDisk = path.join(dir1, row['File Path'].split('/').join(path.sep));
      if (fs.existsSync(onDisk) && Buffer.compare(fs.readFileSync(onDisk), original) === 0) identical++;
    }
    ok('Every document is in the index under its own SHA-256', checksummed === 8, String(checksummed));

    /* ---- WHAT THE COUNCIL'S EDRMS CALLS THIS KIND OF RECORD ---------------
     * 0234 put `edrms_record_type` ON THE DOCUMENT in so many words — "a council
     * with Content Manager therefore had half the answer on the document and
     * half somewhere else, and the export walks the document". The capture wrote
     * it and the backfill filled it, and this index did not carry it: the answer
     * was still in two places, and the half a Content Manager import actually
     * needs was still on an LGERP configuration screen it cannot read. A council
     * would have had to re-derive the record type for every document. */
    ok('index.csv carries the EDRMS record type — the half of the mapping the EDRMS itself needs',
      idx.every((r) => r['EDRMS Record Type'] === 'Property File'),
      `${idx.filter((r) => r['EDRMS Record Type'] === 'Property File').length} of ${idx.length} rows`);
    const idxHeaders = fs.readFileSync(path.join(dir1, 'index.csv'), 'utf8').split('\n')[0].replace(/^﻿/, '').split(',');
    ok('…beside the container, because a capture adapter needs the record type and the container together',
      idxHeaders.indexOf('EDRMS Record Type') === idxHeaders.indexOf('External Container') + 1,
      idxHeaders.slice(idxHeaders.indexOf('External Container'), idxHeaders.indexOf('External Container') + 2).join(' | '));
    ok('…and every exported file is byte-for-byte the file that was loaded — including the four that were sealed on the share',
      identical === 8, String(identical));

    // ---- the human tree ----------------------------------------------------
    const paths = idx.map((r) => r['File Path']);
    ok('The tree is one a records officer can read: files/<register>/<container>/<date> <title>',
      paths.every((p) => /^files\/property\/[^/]+\/.+\.pdf$/i.test(p)), paths[0]);
    ok('…and the container is the business reference an EDRMS will file against',
      paths.filter((p) => p.split('/')[2] === String(seedP)).length === 4, paths[0]);

    // =====================================================================
    section('7. HOSTILE TITLES — a title is untrusted text about to become a path');
    // =====================================================================
    const leafFor = (k) => {
      const original = fs.readFileSync(path.join(SOURCE, DOCS.find((d) => d.k === k).file));
      const sha = crypto.createHash('sha256').update(original).digest('hex');
      const row = idx.find((r) => r['Checksum SHA-256'] === sha);
      return row ? row['File Path'] : '';
    };
    const trav = leafFor('TRAV');
    ok('A title of "../../../etc/cron.d/pwned" does not escape the export folder',
      trav.startsWith('files/property/') && !trav.includes('..') && trav.split('/').length === 4, trav);
    ok('…and nothing was written outside the destination', walk(OUTSIDE).length === 0 && !fs.existsSync('/etc/cron.d/pwned'));
    const dev = leafFor('DEVICE');
    ok('A title of "CON" becomes a file Windows can actually create',
      /\/CON_\.pdf$/.test(dev), dev);
    const rate = leafFor('RATE');
    ok('Trailing dots and spaces are gone, so Windows cannot silently collapse two names into one',
      !/[. ]\.pdf$/.test(rate) && !/ \/|\/ /.test(rate), rate);
    const long = leafFor('LONG');
    ok('A 400-character title is truncated to something a Windows path can hold, and keeps its extension',
      long.length <= 180 && long.endsWith('.pdf'), `${long.length} chars`);
    const utf = leafFor('UTF');
    ok('A non-ASCII title survives as itself — the danger in a path is structure, not alphabet',
      /Café/.test(utf) && /Ngā/.test(utf), utf);
    const d1 = leafFor('DUP1'), d2 = leafFor('DUP2');
    ok('Two documents with the same title, date and container get two files, deterministically numbered',
      d1 && d2 && d1 !== d2 && / \(2\)\.pdf$/.test(d2) || / \(2\)\.pdf$/.test(d1), `${d1} | ${d2}`);
    ok('…and neither of them overwrote the other', fs.existsSync(path.join(dir1, d1.split('/').join(path.sep)))
      && fs.existsSync(path.join(dir1, d2.split('/').join(path.sep)))
      && Buffer.compare(fs.readFileSync(path.join(dir1, d1.split('/').join(path.sep))),
                        fs.readFileSync(path.join(dir1, d2.split('/').join(path.sep)))) !== 0);

    // =====================================================================
    section('8. THE MANIFEST — what this folder is, for somebody holding it and no LGERP');
    // =====================================================================
    const man = JSON.parse(fs.readFileSync(path.join(dir1, 'manifest.json'), 'utf8'));
    ok('manifest.json counts what is actually on the disk', man.counts.documents === files1.length, `${man.counts.documents} vs ${files1.length}`);
    ok('…and the byte total matches the files', man.totalBytes === files1.reduce((n, f) => n + fs.statSync(f).size, 0));
    ok('…and states how many rows are DERIVED — a guess — rather than hiding it', man.counts.derivedMetadata === 2, String(man.counts.derivedMetadata));
    ok('…and carries the build stamp, the council and when it was taken',
      !!man.appBuild && man.council === 'DEMO' && !!man.generatedAt, `${man.appBuild} / ${man.council}`);
    ok('…and says, in the folder itself, that these files are PLAINTEXT and this is a staging area',
      /PLAINTEXT/.test(man.encryption || '') && /staging area/i.test(man.encryption || ''));

    /* ---- AND THE SAME MANIFEST THROUGH THE API ---------------------------
     *
     * The folder carries manifest.json for somebody holding the folder and no
     * LGERP. The route serves the same thing to somebody holding LGERP and not
     * the folder, which is the records officer signing off that the export
     * went: it was reachable and named by nothing. */
    const manApi = await G(`/api/records/export/runs/${run1.exportId}/manifest`);
    ok('The manifest of a finished run reads back through the API as well as off the disk',
      manApi.status === 200 && !!manApi.body, `status ${manApi.status}`);
    ok('…and it is the SAME manifest, so the folder and the screen can never disagree',
      Number(manApi.body?.counts?.documents) === Number(man.counts.documents)
      && Number(manApi.body?.totalBytes) === Number(man.totalBytes),
      `${manApi.body?.counts?.documents} documents, ${manApi.body?.totalBytes} bytes`);
    ok('A manifest for a run that does not exist fails cleanly',
      [400, 404].includes((await G('/api/records/export/runs/export-20990101-000000-deadbeef/manifest')).status));
    ok('…and it does not answer a caller with no session, because a manifest names a council\'s registers',
      (await api('GET', `/api/records/export/runs/${run1.exportId}/manifest`, null, null)).status === 401);
    ok('…and says an export is not a capture and custody has not moved',
      /not a capture/i.test(man.custody || ''), (man.custody || '').slice(0, 60));
    ok('…and gives a per-register count', man.perRegister?.property === 8, JSON.stringify(man.perRegister));
    ok('…and a checksum for every file, so the export can be verified with no LGERP at all',
      Array.isArray(man.checksums) && man.checksums.length === 8 && man.checksumCount === 8);
    const sums = fs.readFileSync(path.join(dir1, 'checksums.sha256'), 'utf8').trim().split('\n');
    ok('checksums.sha256 is in sha256sum format and agrees with the files on the disk',
      sums.length === 8 && sums.every((l) => {
        const [sha, rel] = [l.slice(0, 64), l.slice(66)];
        const f = path.join(dir1, rel.split('/').join(path.sep));
        return fs.existsSync(f) && crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') === sha;
      }));

    // ---- the destination fence, at the folder level ------------------------
    const notOurs = path.join(DEST, 'export-20200101-000000-abcdef01');
    fs.mkdirSync(notOurs, { recursive: true });
    fs.writeFileSync(path.join(notOurs, 'somebody-elses-file.pdf'), 'not ours');
    const seenNotOurs = (await G('/api/records/export/runs')).body || [];
    ok('A folder in the destination that this export did not write is not treated as an export of ours',
      !seenNotOurs.some((r) => r.exportId === 'export-20200101-000000-abcdef01'), String(seenNotOurs.length));
    if (symlinksMade) {
      const outsideState = path.join(OUTSIDE, 'pretend-export');
      fs.mkdirSync(outsideState, { recursive: true });
      fs.writeFileSync(path.join(outsideState, '_lgerp-export.json'), JSON.stringify({ version: 1, exportId: 'export-20990101-000000-deadbeef', status: 'completed' }));
      try { fs.symlinkSync(outsideState, path.join(DEST, 'export-20990101-000000-deadbeef')); } catch {}
      const escaped = await G('/api/records/export/runs/export-20990101-000000-deadbeef');
      ok('A SYMLINK named like an export id, pointing out of the destination, is not followed',
        escaped.status === 404, String(escaped.status));
    }

    // =====================================================================
    section('9. THE ROUND TRIP — the export goes back through the importer');
    // The strongest proof the shape is right. index.csv is dataset 18's manifest
    // with the records metadata appended, and `File Path` is relative to the
    // export folder — so declaring the export folder as a document source and
    // uploading index.csv re-imports the corpus unchanged.
    // =====================================================================
    if (!await startApi({ ...baseEnv, MIGRATION_DOCUMENT_ROOTS: [SOURCE, dir1].join(';') }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const srcList = (await G('/api/migration/document-sources')).body;
    const exportSrc = (srcList.sources || []).find((s) => s.path === dir1);
    ok('The export folder can be declared as a document source, exactly like a council\'s old export', !!exportSrc?.ok);

    const before = await count(`SELECT count(*)::int AS n FROM property.attachment`);
    const back = await runBatch('documents', fs.readFileSync(path.join(dir1, 'index.csv'), 'utf8'),
      { options: { sourceRoot: exportSrc?.id } });
    ok('The importer accepts the export\'s index.csv with NO mapping step — the columns are its own',
      back.status === 'completed' && back.inserted === 8, `${back.status} +${back.inserted} !${back.failed} ${back.error || ''}`);
    const after = await count(`SELECT count(*)::int AS n FROM property.attachment`);
    ok('…and eight documents came back in', after - before === 8, `${after - before}`);

    const reimported = (await db.query(
      `SELECT source_ref, checksum_sha256, byte_size, file_name FROM property.attachment WHERE source_ref LIKE '%|files/%'`)).rows;
    ok('Every re-imported document has the same SHA-256 as the row in the index it came from',
      reimported.length === 8 && reimported.every((r) => idx.some((i) => i['Checksum SHA-256'] === r.checksum_sha256)),
      `${reimported.length} re-imported`);
    ok('…and the same bytes as the ORIGINAL that was loaded before any of this',
      reimported.every((r) => DOCS.some((d) =>
        crypto.createHash('sha256').update(fs.readFileSync(path.join(SOURCE, d.file))).digest('hex') === r.checksum_sha256)));
    // The TITLE round-trips, not the sanitised file name. `CON_` is what the
    // document is called on a Windows filesystem; `CON` is what the record is
    // called, and the record is what an EDRMS — or LGERP, on the way back in —
    // is being handed. Confusing the two would mean every hostile title came
    // back permanently mangled.
    ok('…and the titles survived the round trip, hostile ones included',
      reimported.some((r) => /Café Ngā/.test(r.file_name)) && reimported.some((r) => r.file_name === 'CON')
      && reimported.some((r) => /etc\/cron\.d\/pwned/.test(r.file_name)),
      reimported.map((r) => r.file_name).filter((n) => /Caf|CON|cron/.test(n)).join(' | ').slice(0, 90));

    // Clean the re-import back out so section 10's counts are about section 10.
    await db.query(`DELETE FROM property.attachment WHERE source_ref LIKE '%|files/%'`);

    // =====================================================================
    section('10. WHAT GOES WRONG — per row, never the whole run');
    // =====================================================================
    if (!await startApi({ ...baseEnv, ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR, ATTACHMENT_ENCRYPTION: 'on' }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    // (a) a checksum that does not match what the register holds
    const certRow = byMarker.get('CERT');
    await db.query(`UPDATE property.attachment SET checksum_sha256=$2 WHERE id=$1`, [certRow.id, 'f'.repeat(64)]);
    // (b) an object that is simply not there any more
    const gone = byMarker.get('UTF');
    const goneKey = (await one(`SELECT storage_path AS k FROM property.attachment WHERE id=$1`, [gone.id])).k;
    if (goneKey) fs.rmSync(path.join(FS_DIR, goneKey.split('/').join(path.sep)), { force: true });

    const run2 = await runExport({ destination: byPath[DEST].id, registers: ['property'] });
    ok('An export with two bad rows FINISHES — partially_completed, which is terminal',
      run2.status === 'partially_completed' && run2.finished === true && run2.running === false, `${run2.status}`);
    ok('…and the terminal list comes from the server, so a poller cannot hang for ever on the normal outcome',
      (run2.terminalStatuses || []).includes('partially_completed') && (run2.terminalStatuses || []).includes('completed'));
    ok('…and the other six documents still came across', run2.written === 6 && run2.failed === 2, `+${run2.written} !${run2.failed}`);

    const errCsv = (await G(`/api/records/export/runs/${run2.exportId}/failures`)).text;
    const errs = parseCsv(errCsv);
    ok('The failures download names the checksum mismatch and the document it is',
      errs.some((e) => e['Row Id'] === certRow.id && /checksum/i.test(e.Reason) && /Section 10.7/.test(e.Title)),
      (errs.find((e) => e['Row Id'] === certRow.id)?.Reason || '').slice(0, 90));
    ok('…and names the missing object as a document, not as a path',
      errs.some((e) => e['Row Id'] === gone.id && /Café|Ngā/.test(e.Title)),
      (errs.find((e) => e['Row Id'] === gone.id)?.Reason || '').slice(0, 90));
    const dir2 = run2.folder;
    ok('…and the file whose checksum did not match was NOT written into the export',
      !walk(path.join(dir2, 'files')).some((f) => fs.readFileSync(f).includes(Buffer.from(marker('CERT'), 'ascii'))));
    const man2 = JSON.parse(fs.readFileSync(path.join(dir2, 'manifest.json'), 'utf8'));
    ok('…and the manifest of a partial export still reconciles with the disk',
      man2.counts.documents === walk(path.join(dir2, 'files')).length && man2.counts.failed === 2,
      `${man2.counts.documents} files, ${man2.counts.failed} failed`);

    // (c) a stored file nobody ever described
    const run3 = await runExport({ destination: byPath[DEST2].id });
    ok('An unscoped export reports a stored file with no records metadata rather than skipping it silently',
      ['completed', 'partially_completed'].includes(run3.status)
      && parseCsv((await G(`/api/records/export/runs/${run3.exportId}/failures`)).text)
         .some((e) => e['Row Id'] === orphan && /no records metadata/i.test(e.Reason)),
      run3.status);

    // =====================================================================
    section('11. AN EXPORT IS NOT A CAPTURE');
    // Writing a folder does not prove an EDRMS ingested anything. If custody
    // moved here, LGERP would stop applying retention to documents it still
    // holds — the split-brain 0214 exists to prevent.
    // =====================================================================
    const custody = await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE custodian <> 'lgerp'`);
    ok('Not one metadata row changed custodian because of an export', custody === 0, String(custody));
    const captured = await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE edrms_record_number IS NOT NULL OR edrms_captured_at IS NOT NULL`);
    ok('…and nothing was marked as captured into an EDRMS', captured === 0, String(captured));
    ok('…and the index says so on every row, so the folder cannot be mistaken for proof of capture',
      idx.every((r) => r.Custodian === 'lgerp'));

    // =====================================================================
    section('12. ONE LIST, NOT TWO — the copies that would have drifted');
    // The first cut of the EDRMS work shipped two duplications, each written
    // because the agent doing one half could not edit the other half's file:
    // the export kept its own per-table map of blob columns, and the WRITE
    // fence kept its own copy of the READ fence's deny-list. Both were held
    // together by tests that compared the two copies and complained if they
    // differed — a comparison is not a mechanism, and the first blob column
    // added by somebody who did not read the comment would still have been
    // exported by nobody.
    //
    // There is nothing left to compare: one registry, one deny-list. So what
    // is asserted here is that the copies have not GROWN BACK, which is now
    // the only way this can fail.
    // =====================================================================
    const ROOT = path.join(__dirname, '..');
    /* Comments out, through the ONE shared lexer (db/stripcomments.js), for
       every source read in this section. The checks here are conclusions drawn
       from what IS and IS NOT present in the API's own files, and both shapes
       are unsafe raw: `importsFence` is a positive that path-fence's callers
       quote in prose while explaining the import, and `enumerated.length === 0`
       is a negative over table names that the export module's comments name
       repeatedly while explaining that it does not enumerate them — which would
       fail an export module that is correct. */
    const readSrc = (p) => stripComments(fs.readFileSync(path.join(ROOT, p), 'utf8'));

    // ---- the deny-list: defined once, imported twice --------------------
    const apiTs = walk(path.join(ROOT, 'apps', 'api', 'src')).filter((f) => f.endsWith('.ts'));
    ok('The API walk that this section subtracts from actually read apps/api/src',
      apiTs.length >= 200, `${apiTs.length} .ts file(s) walked`);
    const denyDefs = apiTs.filter((f) => /FORBIDDEN_ROOTS\s*=\s*\[/.test(stripComments(fs.readFileSync(f, 'utf8'))))
      .map((f) => path.relative(ROOT, f));
    ok('The deny-list of directories a declared root may never be is defined exactly once, in the shared path fence',
      denyDefs.length === 1 && denyDefs[0].replace(/\\/g, '/') === 'apps/api/src/common/path-fence.ts',
      denyDefs.join(', ') || 'not found at all');
    const readFence = readSrc('apps/api/src/migration/document-source.ts');
    const writeFence = readSrc('apps/api/src/records/export/export-destination.ts');
    const importsFence = (t) => /import \{[^}]*forbiddenRoot[^}]*\} from '(?:\.\.\/)+common\/path-fence'/.test(t);
    ok('…and both the READ fence and the WRITE fence get it from there, so the write side cannot permit a directory the read side refuses',
      importsFence(readFence) && importsFence(writeFence),
      `read=${importsFence(readFence)} write=${importsFence(writeFence)}`);
    // Sharing the deny-list is not the same as merging the two fences, and
    // merging them would be a mistake: a read discloses, a write destroys, and
    // each side carries a fence the other has no use for.
    ok('…while the two fences stay distinct — the import keeps its extension allow-list, the export keeps its refusal to write into somebody else\'s folder',
      /DOCUMENT_TYPES\[extension\]/.test(readFence) && /already contains files that this export did not write/.test(writeFence));

    // ---- the blob columns: one registry, and the export enumerates none --
    const registry = require(path.join(ROOT, 'apps', 'api', 'dist', 'storage', 'attachment-columns.js'));
    const { BLOB_COLUMNS, RECORD_COLUMNS, UNDECIDED_COLUMNS } = registry;
    ok('Every place LGERP stores a file carries the column names a consumer reads it by, in the one registry',
      BLOB_COLUMNS.length >= 7 && BLOB_COLUMNS.every((c) => !!c.nameCol),
      `${BLOB_COLUMNS.length} blob columns; missing nameCol: ${BLOB_COLUMNS.filter((c) => !c.nameCol).map((c) => c.table + '.' + c.column).join(', ') || 'none'}`);
    ok('…and every one of them has DECIDED whether its files are records, so a new column cannot go silently unexported',
      Array.isArray(UNDECIDED_COLUMNS) && UNDECIDED_COLUMNS.length === 0,
      UNDECIDED_COLUMNS.map((c) => c.table + '.' + c.column).join(', ') || 'none undecided');
    const thumb = BLOB_COLUMNS.find((c) => c.column === 'thumb_data');
    ok('The thumbnail is kept out of the corpus BY THE REGISTRY — a reason on the column, not a string in the export',
      !!thumb && !thumb.records && /rendering of the photograph/i.test(thumb.notARecord || '')
      && RECORD_COLUMNS.length === BLOB_COLUMNS.length - 1
      && !RECORD_COLUMNS.some((c) => c.column === 'thumb_data'),
      `${RECORD_COLUMNS.length} exportable of ${BLOB_COLUMNS.length}`);
    const exportDir = path.join(ROOT, 'apps', 'api', 'src', 'records', 'export');
    const exportModuleSrc = walk(exportDir).filter((f) => f.endsWith('.ts'))
      .map((f) => stripComments(fs.readFileSync(f, 'utf8'))).join('\n');
    const enumerated = BLOB_COLUMNS.filter((c) => exportModuleSrc.includes(c.table));
    ok('The export module names no blob table and no blob column of its own — an eighth blob column is exportable without editing it',
      // The second half looks for a per-column map growing back: these fields
      // READ as `src.nameCol`, and a copy of them would be DECLARED as object
      // keys — after a `{` or a `,`, never after a dot.
      enumerated.length === 0 && !/(?:^|[{,])\s*(?:nameCol|mimeCol|checksumCol|recordKeySql)\s*:/m.test(exportModuleSrc),
      enumerated.map((c) => c.table).join(', ') || 'nothing enumerated');

    // =====================================================================
    section('13. RESUME — an export survives the tab, and the server');
    // =====================================================================
    const listed = (await G('/api/records/export/runs')).body || [];
    ok('Every export is listed from the destinations themselves, so a closed tab loses nothing',
      listed.length >= 3 && listed.some((r) => r.exportId === run1.exportId) && listed.some((r) => r.exportId === run2.exportId),
      `${listed.length} export(s)`);
    ok('…each carrying its own status, counts and destination', listed.every((r) => !!r.status && !!r.destinationPath));
    const resumeDone = await P(`/api/records/export/runs/${run1.exportId}/resume`, {});
    ok('A finished export refuses to be resumed rather than quietly running again',
      resumeDone.status === 409, String(resumeDone.status));
    const badId = await G('/api/records/export/runs/..%2F..%2Fetc');
    ok('An export id that is a traversal is a 400, not a walk', badId.status === 400 || badId.status === 404, String(badId.status));

    // =====================================================================
    section('14. TWO WORKERS ON ONE FOLDER — the claim the queue\'s reaper makes necessary');
    // The reaper returns a job to the queue when it has been running longer than
    // JOB_STALE_MS (five minutes). It cannot tell a worker that died from one
    // that is merely slow, and an export of a real corpus takes hours — so
    // without a claim in the folder, the reaper would re-queue a HEALTHY export
    // and a second worker would append to the same index.csv while the first was
    // still writing it.
    // =====================================================================
    const dir1State = path.join(dir1, '_lgerp-export.json');
    const finished = JSON.parse(fs.readFileSync(dir1State, 'utf8'));
    ok('A finished export releases its claim on the folder', finished.lockedBy === null && finished.lockedAt === null);
    const indexBefore = fs.statSync(path.join(dir1, 'index.csv')).size;
    fs.writeFileSync(dir1State, JSON.stringify({
      ...finished, status: 'running', finishedAt: null,
      lockedBy: 'some-other-instance:999:deadbeef', lockedAt: new Date().toISOString(),
    }, null, 2));
    // Enqueued straight onto the queue, which is exactly what the reaper does.
    await db.query(`INSERT INTO platform.job (queue, payload) VALUES ('records.export', $1::jsonb)`,
      [JSON.stringify({ exportId: run1.exportId, destination: byPath[DEST].id })]);
    let jobRow = null;
    for (let i = 0; i < 120; i++) {
      jobRow = (await db.query(
        `SELECT status, result FROM platform.job WHERE queue='records.export' ORDER BY created_at DESC LIMIT 1`)).rows[0];
      if (jobRow && ['done', 'failed'].includes(jobRow.status)) break;
      await sleep(250);
    }
    ok('A second worker handed the same export finds a fresh claim and stands down',
      jobRow?.status === 'done' && jobRow?.result?.skipped === true, `${jobRow?.status} ${JSON.stringify(jobRow?.result)}`);
    ok('…and did not append a single byte to the index the first worker owns',
      fs.statSync(path.join(dir1, 'index.csv')).size === indexBefore);
    ok('…and left the other worker\'s claim exactly where it was',
      JSON.parse(fs.readFileSync(dir1State, 'utf8')).lockedBy === 'some-other-instance:999:deadbeef');

    // The window has to be SHORTER than the reaper's, or the re-queued job of a
    // worker that really did die would stand down, be marked done, and the
    // export would sit at 'running' until somebody pressed Resume.
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps/api/src/records/export/records-export.service.ts'), 'utf8');
    const maintSrc = fs.readFileSync(path.join(__dirname, '..', 'apps/api/src/jobs/maintenance.service.ts'), 'utf8');
    const lockMs = Number((svcSrc.match(/RECORDS_EXPORT_LOCK_MS \?\? ([0-9_]+)/) || [])[1]?.replace(/_/g, ''));
    const staleMs = Number((maintSrc.match(/JOB_STALE_MS \?\? ([0-9_]+)/) || [])[1]?.replace(/_/g, ''));
    ok('…and the claim expires sooner than the queue reclaims a stale job, so a dead worker\'s export does resume',
      !!lockMs && !!staleMs && lockMs < staleMs, `${lockMs}ms claim vs ${staleMs}ms reap`);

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
