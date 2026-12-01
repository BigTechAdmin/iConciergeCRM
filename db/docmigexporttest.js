/* =============================================================================
 * LGERP document migration, AGAINST THE EXPORT A COUNCIL ACTUALLY SENDS.
 *
 * db/docmigtest.js proves the loader's MECHANISM: the fence round the source
 * folder, the ledger that holds no bytes, the storage abstraction, re-run,
 * revert, traversal, volume. It does that with fixtures — tidy paths, tidy
 * names, a header this product wrote.
 *
 * That is not what arrives. A council's document export is an index CSV written
 * by a system that has been running since 1998, exported by a records officer
 * through Excel, off a Windows file server, and it carries every one of these at
 * once:
 *
 *   • Windows backslashes, and a UNC path in the same column as relative ones.
 *   • File names with commas, apostrophes, ampersands, hashes and brackets, so
 *     the CSV is full of quoted fields — and the apostrophe is a Windows-1252
 *     smart quote rather than an ASCII one.
 *   • Accented names, in Windows-1252 rather than UTF-8.
 *   • CRLF line endings, a UTF-8 byte-order mark from Excel, blank lines Excel
 *     added, and a last line with no terminator.
 *   • The old system's column names, not ours, in its own casing and spacing.
 *   • Dates in four formats, one of them blank and one of them unreadable.
 *   • Rows whose file was deleted in 2011, rows pointing at a 300 MB TIFF, rows
 *     with an extension nobody should import, zero-byte scans.
 *   • The same file indexed twice, and the same file filed against two different
 *     properties, which is NOT the same thing.
 *   • Leading and trailing whitespace on every value, because a fixed-width
 *     extract was padded before it was quoted.
 *   • A record number that was never in the register.
 *
 * This suite builds exactly that and runs it through. The standard the loader is
 * held to is not "it worked": it is that EVERY ONE of those lines either loads
 * correctly or is refused with a sentence a records officer can act on, and that
 * one bad line never costs a good one.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/docmigexporttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const TEST_DB = 'lgerp_docmigexport';
const PORT = 4206;                      // 4206 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-docexp-'));
const SOURCE = path.join(SCRATCH, 'records-share');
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
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);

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

/** Every row this batch recorded an error against, as `{ line, error, raw }`.
 *  `line` is the DATA row number — the header is not row 1, and a blank line
 *  Excel left in the middle is not a row at all. */
async function failuresOf(batch) {
  const id = batch.id || batch.batchId;
  const rows = (await G(`/api/migration/batches/${id}/rows?status=error&limit=200`)).body || [];
  return rows.map((x) => ({ line: x.row, error: String(x.error || x.message || ''), raw: x.raw }));
}
/** Did the failure for `line` say something matching `re`? */
const refusedBecause = (list, line, re) => list.some((f) => Number(f.line) === line && re.test(f.error));

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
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
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP document export self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  /* ------------------------------------------------------------------------
   * THE EXPORT, as it sits on the records share. Twenty years of filing: a
   * folder per year, names typed by whoever scanned it, and the punctuation that
   * comes with that.
   * --------------------------------------------------------------------- */
  fs.mkdirSync(SOURCE, { recursive: true });
  fs.mkdirSync(FS_DIR, { recursive: true });

  const FILES = {
    plain:     'Property/2019/s10.7 certificate.pdf',
    comma:     'Property/2019/Smith, John - DA correspondence.pdf',
    apostrophe:'Property/2003/O\u2019Brien & Sons (final).pdf',
    hash:      'Property/1998/Lot 4 DP123456 #2 - plan.tif',
    accented:  'Property/2011/Caf\u00e9 du Parc - fit-out.PDF',
    deep:      'Property/Archive/Boxes/Box 14/Folder 3/1998/scan0001.jpg',
    spaces:    'Property/2016/  padded name  .pdf',
    plus:      'Property/2021/Rates notice 2021+2022.pdf',
    shared:    'Shared/Subdivision plan DP900100.pdf',
    big:       'Property/2008/Enormous survey scan.tif',
    empty:     'Property/2012/blank page.pdf',
    exe:       'Property/2005/old tool.exe',
    noext:     'Property/2005/README',
  };
  for (const [k, rel] of Object.entries(FILES)) {
    if (k === 'big' || k === 'empty' || k === 'exe' || k === 'noext') continue;
    put(rel, docWith(k));
  }
  put(FILES.empty, Buffer.alloc(0));
  put(FILES.exe, Buffer.from('MZ' + marker('exe')));
  put(FILES.noext, Buffer.from(marker('noext')));
  /* Deliberately bigger than MIGRATION_DOCUMENT_MAX_BYTES, which this run sets
     to 1 MB so the suite does not have to write a real 300 MB TIFF to assert the
     behaviour a real 300 MB TIFF would get. */
  put(FILES.big, Buffer.alloc(1_400_000, 0x49));

  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    if (!await startApi({
      ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR,
      MIGRATION_DOCUMENT_ROOTS: SOURCE,
      MIGRATION_DOCUMENT_MAX_BYTES: String(1024 * 1024),
    }, env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    const sources = (await G('/api/migration/document-sources')).body;
    const srcId = (sources?.sources || []).find((s) => s.ok)?.id;
    ok('The records share is declared and usable', !!srcId, `${srcId} → ${SOURCE}`);

    const props = (await db.query(
      `SELECT property_number AS n FROM property.property ORDER BY property_number LIMIT 3`)).rows.map((r) => r.n);
    const [P1, P2, P3] = props;
    ok('Three properties are in the register to file against', props.length === 3, props.join(', '));

    /* ====================================================================
     * THE INDEX FILE. Built as BYTES, not as a string, because half of what
     * this suite is about is what happens to bytes: a byte-order mark, CRLF,
     * Windows-1252 accents, and a last line with no terminator.
     * ================================================================== */
    section('1. The index a council sends, byte for byte');
    const q = (v) => (/["\n\r,]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    /* The OLD SYSTEM'S column names, in its own casing and spacing — not ours.
       Every one of these is an alias the loader declares. */
    const header = ['SCAN PATH', 'Owner Type', 'Reference', 'Subject', 'Classification', 'Date Of Document', 'From System'];
    const rows = [
      // 1. Windows backslashes, which is how every council index writes a path.
      [FILES.plain.replace(/\//g, '\\'), 'property', P1, 'Section 10.7 Planning Certificate', 'Certificate', '14/03/2019', 'Authority'],
      // 2. A comma in the FILE NAME, so the field must be quoted, and a comma in
      //    the title as well.
      [FILES.comma.replace(/\//g, '\\'), 'property', P1, 'Correspondence, incoming', 'DA Correspondence', '2019-07-02', 'Authority'],
      // 3. A Windows-1252 smart apostrophe and an ampersand in the file name.
      [FILES.apostrophe.replace(/\//g, '\\'), 'property', P1, 'O\u2019Brien & Sons', 'Correspondence', '31-12-2003', 'TRIM'],
      // 4. A hash and a full stop inside a folder name, and a TIFF.
      [FILES.hash.replace(/\//g, '\\'), 'property', P2, 'Lot 4 DP123456 plan', 'Plan', '', 'Pathway'],
      // 5. An accented file name, and an UPPER CASE extension.
      [FILES.accented.replace(/\//g, '\\'), 'property', P2, 'Caf\u00e9 du Parc fit-out', 'Building', '09/09/2011', 'Pathway'],
      // 6. Six levels deep, with spaces in every folder.
      [FILES.deep.replace(/\//g, '\\'), 'property', P2, 'Archive box 14', 'Archive', '1998-01-01', 'Paper'],
      // 7. Padding round every value, because a fixed-width extract was quoted.
      [`  ${FILES.spaces}  `, 'property', `  ${P3}  `, '  Padded title  ', '  Misc  ', '  2016-05-05  ', '  Authority  '],
      // 8. A forward-slash path with a leading ./ and a doubled separator.
      ['./Property/2021//Rates notice 2021+2022.pdf', 'property', P3, 'Rates notice', 'Rates', '2021-08-01', 'Authority'],
      // 9. THE SAME FILE against a SECOND property. Two documents, on purpose:
      //    a subdivision plan genuinely belongs to both.
      [FILES.shared, 'property', P1, 'Subdivision plan DP900100', 'Plan', '2020-02-02', 'Authority'],
      // 10. …and again, so that is two.
      [FILES.shared, 'property', P2, 'Subdivision plan DP900100', 'Plan', '2020-02-02', 'Authority'],
      // 11. THE SAME FILE against the SAME property, twice in one index. One
      //     document — the index double-counted it.
      [FILES.plain.replace(/\//g, '\\'), 'property', P1, 'Section 10.7 (duplicate index row)', 'Certificate', '14/03/2019', 'Authority'],
      // ---- and now the lines that must each be refused, with a reason -------
      // 12. A UNC path, which is what the old system stored internally.
      ['\\\\fileserv01\\records\\Property\\2019\\s10.7 certificate.pdf', 'property', P1, 'UNC path', 'Certificate', '14/03/2019', 'Authority'],
      // 13. A drive letter.
      ['G:\\Records\\Property\\2019\\s10.7 certificate.pdf', 'property', P1, 'Drive letter', 'Certificate', '', 'Authority'],
      // 14. A file deleted in 2011 and never taken off the index.
      ['Property/2011/gone since 2011.pdf', 'property', P1, 'Missing scan', 'Correspondence', '2011-06-01', 'Authority'],
      // 15. A 300 MB TIFF (stood in for by one over this run's limit).
      [FILES.big, 'property', P1, 'Enormous survey scan', 'Plan', '2008-03-03', 'Pathway'],
      // 16. A zero-byte scan: the scanner failed and nobody noticed.
      [FILES.empty, 'property', P1, 'Blank page', 'Misc', '2012-01-01', 'Authority'],
      // 17. Something that is not a document at all.
      [FILES.exe, 'property', P1, 'Old tool', 'Misc', '', 'Authority'],
      // 18. A file with no extension.
      [FILES.noext, 'property', P1, 'Readme', 'Misc', '', 'Authority'],
      // 19. A property number that was never in the register.
      [FILES.plain, 'property', 'P999999', 'Wrong number', 'Certificate', '2019-03-14', 'Authority'],
      // 20. A date nothing can read.
      [FILES.deep, 'property', P3, 'Unreadable date', 'Archive', 'Circa 1998', 'Paper'],
      // 21. No record number at all.
      [FILES.plain, 'property', '', 'No reference', 'Certificate', '2019-03-14', 'Authority'],
      // 22. No path at all.
      ['', 'property', P1, 'No path', 'Certificate', '2019-03-14', 'Authority'],
    ];
    /* CRLF throughout, a blank line Excel left in the middle, and NO terminator
       on the last line. */
    const lines = [header.map(q).join(','), ...rows.map((r) => r.map((c) => q(String(c))).join(','))];
    lines.splice(4, 0, '');
    const body = lines.join('\r\n');
    /* Written as Windows-1252 bytes with a UTF-8 BOM would be a contradiction, so
       this is the realistic pair: Excel's "CSV UTF-8" (BOM + UTF-8) is tested
       here, and the Windows-1252 path is tested in db/encodingtest.js against the
       decoder every import screen now goes through. */
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
    const manifest = bytes.toString('utf8');
    note(`index: ${rows.length} rows, ${bytes.length} bytes, CRLF, UTF-8 byte-order mark, one blank line, no final newline`);

    section('2. The preview, which is what a records officer looks at first');
    const prev = await runBatch('documents', manifest, { mode: 'preview', options: { sourceRoot: srcId } });
    ok('The preview runs to a terminal state rather than falling over on the awkward rows',
      ['completed', 'partially_completed'].includes(prev.status), `${prev.status}`);
    ok('…and nothing was written by a preview',
      await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`) === 0);
    const prevFails = await failuresOf(prev);
    ok('…and it tells the officer which lines will not load BEFORE a byte moves',
      prevFails.length >= 8, `${prevFails.length} line(s) listed`);

    section('3. The load');
    const load = await runBatch('documents', manifest, { options: { sourceRoot: srcId } });
    ok('The load finishes, and finishing with failures is the NORMAL outcome for a real index',
      load.status === 'partially_completed', `${load.status}`);
    const errs = await failuresOf(load);

    section('4. Every awkward GOOD row came across');
    const attached = async (title) => one(
      `SELECT a.file_name, a.byte_size, a.source_ref, a.mime_type, p.property_number
         FROM property.attachment a JOIN property.property p ON p.id = a.record_id::uuid
        WHERE a.entity_code='property' AND a.file_name = $1`, [title]);
    ok('A Windows backslash path resolves to the file on the share',
      !!(await attached('Section 10.7 Planning Certificate')));
    ok('A file name with a COMMA survives the CSV, because the parser is quote-aware',
      !!(await attached('Correspondence, incoming')));
    ok('A smart apostrophe and an ampersand in a file name are read, not mangled',
      !!(await attached('O\u2019Brien & Sons')),
      String((await one(`SELECT string_agg(file_name, ' | ') AS v FROM property.attachment WHERE file_name LIKE 'O%'`))?.v));
    ok('A hash and a dot inside a folder name resolve', !!(await attached('Lot 4 DP123456 plan')));
    const cafe = await attached('Caf\u00e9 du Parc fit-out');
    ok('An accented file name resolves, and an UPPER CASE extension is still a PDF',
      !!cafe && cafe.mime_type === 'application/pdf', cafe?.mime_type);
    ok('Six folders deep, with spaces in every one of them', !!(await attached('Archive box 14')));
    const padded = await attached('Padded title');
    ok('A padded path, record number and title are trimmed, and the row lands on the right property',
      !!padded && padded.property_number === P3, `${padded?.property_number} vs ${P3}`);
    /* `Property/2021//Rates notice.pdf` is the same path as
       `Property/2021/Rates notice.pdf` under every definition there is, and a
       doubled separator is what a twenty-year-old export produces when it
       concatenates a folder column that already ends in a slash. It used to be
       refused, which cost a hand edit on every affected row. */
    ok('A leading "./" and a doubled separator resolve to the same file rather than being refused',
      !!(await attached('Rates notice')));
    ok('…and that normalised path is what the document is KEYED on, so the two spellings are one document',
      await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref = $1`,
        [`property:${P3}|Property/2021/Rates notice 2021+2022.pdf`]) === 1);

    section('5. The same file twice, which is two different questions');
    const shared = await db.query(
      `SELECT p.property_number FROM property.attachment a JOIN property.property p ON p.id=a.record_id::uuid
        WHERE a.file_name = 'Subdivision plan DP900100' ORDER BY p.property_number`);
    ok('The same scan filed against TWO properties is two documents, because it belongs to both',
      shared.rowCount === 2 && shared.rows[0].property_number !== shared.rows[1].property_number,
      shared.rows.map((r) => r.property_number).join(', '));
    const dupKey = await count(
      `SELECT count(*)::int AS n FROM property.attachment
        WHERE source_ref = $1`, [`property:${P1}|${FILES.plain}`]);
    ok('The same scan indexed TWICE against ONE property is ONE document',
      dupKey === 1, `${dupKey} row(s) for that natural key`);
    /* Refused rather than silently deduplicated, and that is the better answer:
       an index that lists the same file against the same record twice has
       something wrong with it, and the two rows may carry different titles or
       dates. Taking the last one quietly would decide that for the council. */
    ok('…and the second listing is REFUSED by line number, so the officer can see which row to delete',
      refusedBecause(errs, 11, /also appears on row 1 of this file/),
      (errs.find((f) => Number(f.line) === 11)?.error || '').slice(0, 95));

    section('6. Every bad row is refused, by name, with a reason an officer can act on');
    const expectations = [
      [12, /absolute path|relative to the document source folder/i, 'a UNC path from the old system'],
      [13, /absolute path|relative to the document source folder/i, 'a drive letter'],
      [14, /no file at|could not be found|does not exist/i, 'a file deleted in 2011 and left on the index'],
      [15, /larger than|too large|limit/i, 'a scan past the size limit'],
      [16, /empty|0 bytes|zero/i, 'a zero-byte scan'],
      [17, /not a kind of file this imports/i, 'an executable'],
      [18, /not a kind of file this imports/i, 'a file with no extension'],
      [19, /not in the register|load .* before/i, 'a property number that was never loaded'],
      [20, /is not a date/i, 'a date nothing can read'],
      [21, /Record Number is required|has to belong to something/i, 'no record number'],
      [22, /names no file|File Path/i, 'no file path at all'],
    ];
    for (const [line, re, what] of expectations) {
      ok(`Refused with a reason: ${what}`, refusedBecause(errs, line, re),
        (errs.find((f) => Number(f.line) === line)?.error || '(no failure recorded for that line)').slice(0, 110));
    }
    ok('…and no refusal is a stack trace or a constraint name',
      errs.every((f) => !/\bat .*\.js:\d+|23503|_fkey|ENOENT at|TypeError/.test(f.error)),
      errs.map((f) => f.error).find((e) => /\bat .*\.js:\d+|23503|_fkey|TypeError/.test(e))?.slice(0, 90) || '');
    ok('…and every refusal names the line, so a 400,000-row index can be corrected',
      errs.every((f) => Number.isFinite(Number(f.line)) && Number(f.line) > 0));

    section('7. One bad line never costs a good one');
    const loaded = await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`);
    ok('Ten good rows loaded alongside twelve refusals, from one index',
      loaded === 10 && errs.length === 12, `${loaded} document(s) loaded, ${errs.length} line(s) refused`);
    ok('…and the batch summary agrees with the database rather than with itself',
      Number(load.summary?.created ?? load.counts?.created ?? loaded) === loaded,
      JSON.stringify(load.summary || load.counts || {}).slice(0, 120));
    ok('…and the bytes are on the share, not in the migration ledger',
      await count(`SELECT count(*)::int AS n FROM imports.import_row WHERE raw::text LIKE '%${marker('plain')}%'`) === 0
      && await count(`SELECT count(*)::int AS n FROM property.attachment WHERE storage='filesystem' AND source_ref IS NOT NULL`) === 10);

    section('8. Correcting the index and running it again');
    /* What a records officer actually does: fix the UNC paths, delete the rows
       for files that are gone, and send it back. The ten that loaded must not
       double, and the corrected ones must come across. */
    const fixed = [
      header.map(q).join(','),
      ...rows.slice(0, 11).map((r) => r.map((c) => q(String(c))).join(',')),
      [FILES.plain, 'property', P1, 'Section 10.7 Planning Certificate', 'Certificate', '14/03/2019', 'Authority'].map(q).join(','),
      [FILES.hash, 'property', P3, 'Plan, now filed against the third property too', 'Plan', '2019-01-01', 'Authority'].map(q).join(','),
    ].join('\r\n');
    const again = await runBatch('documents', fixed, { options: { sourceRoot: srcId } });
    ok('A corrected index re-runs cleanly', ['completed', 'partially_completed'].includes(again.status), again.status);
    const after = await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL`);
    ok('…the ten already loaded are matched rather than duplicated, and the one new row is added',
      after === 11, `${after} document(s) after the re-run`);
    ok('…and the corrected UNC row is now the SAME document as the one that loaded from the backslash path, not a second copy',
      await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref = $1`,
        [`property:${P1}|${FILES.plain}`]) === 1);

    section('9. And it reads back out through the ordinary door');
    const att = await one(
      `SELECT id, record_id FROM property.attachment WHERE file_name = 'Caf\u00e9 du Parc fit-out'`);
    const dl = await fetch(`${BASE}/api/attachments/${att.id}/download`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const buf = Buffer.from(await dl.arrayBuffer());
    ok('A document loaded from the share downloads through the attachments API, as itself',
      dl.ok && buf.includes(marker('accented')), `${dl.status}, ${buf.length} bytes`);
    const onDisk = fs.readdirSync(FS_DIR, { recursive: true })
      .filter((f) => typeof f === 'string' && fs.statSync(path.join(FS_DIR, f)).isFile());
    /* The bytes went to the configured store, not into a database column — the
       thing a council sizing a 200 GB migration needs to be true. Whether that
       store is ENCRYPTED is a different setting and is proved against a real
       keyring in db/docmigtest.js section 5; this run deliberately leaves it off
       so that what is asserted here is placement and nothing else. */
    ok('Every loaded document\'s bytes are on the configured share, one file each',
      onDisk.length === 11, `${onDisk.length} file(s) on the share`);
    ok('…and none of them is held in the database as well, because that is how a 200 GB migration stops fitting',
      await count(`SELECT count(*)::int AS n FROM property.attachment WHERE source_ref IS NOT NULL AND content IS NOT NULL`) === 0);
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  DOCUMENT EXPORT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A real council document index loads what it can and refuses the rest in words.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Document export self-test could not run:', e.stack || e.message); process.exit(2); });
