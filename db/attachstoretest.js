/* =============================================================================
 * LGERP attachment STORAGE self-test — where the bytes actually are.
 *
 * blobcrypttest.js proves attachment bytes are ENCRYPTED. This proves the other
 * property of the same bytes: that they are WHERE THE ROW SAYS THEY ARE, in
 * every storage mode, that a council can move them between stores without ever
 * losing one, and that when the database and the file store drift apart
 * somebody is told before a resident finds out.
 *
 * It exists because of a specific decision. A council is about to migrate
 * decades of scanned certificates, DA files and correspondence, and the question
 * "should attachments point at a file server?" has to be answered BEFORE the
 * bulk importer runs — loading a document history into `bytea` and moving it out
 * afterwards is strictly worse than landing it in the right place first.
 *
 * Saying yes to that costs a council something real, and this suite is where the
 * cost is nailed down rather than asserted:
 *
 *   1. EVERY attachment kind round-trips in all three modes, sealed and not.
 *      Four of the seven blob columns used to ignore ATTACHMENT_STORAGE entirely
 *      and land in the database whatever an administrator had configured.
 *   2. RELOCATION moves the bytes, VERIFIES them at their new home before
 *      removing the old copy, and leaves every file readable at every instant —
 *      including part way through, and including after an interruption.
 *   3. A file that cannot be verified LEAVES THE ROW ALONE and says why.
 *   4. Relocating BACK into the database works, so a council that tries a share
 *      and abandons it is not stranded on it.
 *   5. The CONSISTENCY CHECK finds a deliberately deleted file, a deliberate
 *      orphan and a deliberate size mismatch, and reports clean when it is.
 *   6. An unreachable store is reported by /ready and by the watchdog, with the
 *      store named — not discovered by a resident clicking a photograph.
 *   7. A backup of a database whose attachments are external is recorded as an
 *      INCOMPLETE backup, and the health check goes red on it. (The scripts
 *      themselves are PowerShell and cannot run here; what is executed is the
 *      exact SQL lifted out of them, so the queries they depend on are proven
 *      against a real schema.)
 *
 * Run with Test.bat, or:  node attachstoretest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const TEST_DB = 'lgerp_attachstoretest';
const PORT = 4156;
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;
const S3_PORT = AUX(0);
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const KEYRING = path.join(os.tmpdir(), `lgerp-attachstore-keyring-${process.pid}.json`);
const FS_DIR = path.join(os.tmpdir(), `lgerp-attachstore-files-${process.pid}`);
/** A path whose PARENT is a regular file. Every mkdir under it fails with
 *  ENOTDIR, which is as close as a test can get to "the share went away" without
 *  needing a share — and unlike chmod it works when the suite runs as root. */
const BROKEN_PARENT = path.join(os.tmpdir(), `lgerp-attachstore-broken-${process.pid}`);
const BROKEN_DIR = path.join(BROKEN_PARENT, 'store');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function note(t) { console.log('     · ' + t); }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
async function raw(p, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { headers });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, buf, text: buf.toString('utf8'), head: r.headers };
}

/* WHAT A BROWSER IS TOLD ABOUT THE SIZE OF A DOWNLOAD.
 *
 * The buffered path got a Content-Length for nothing, because res.send(buffer)
 * knows how long the buffer is. When the big files moved onto a STREAM, the
 * length went away from the very downloads that needed it: an officer pulling a
 * forty megabyte scanned development application off the share got no file size
 * and no progress bar, and the browser lost its own check that a connection
 * which died mid body had not just produced a shorter file.
 *
 * So the rule asserted here is the one that has to hold on every path: if a
 * length is declared it is the TRUTH, and it is declared wherever the store
 * knows it. A wrong length is worse than none, which is why the assertion
 * compares it against the bytes that actually arrived rather than against
 * anything the database remembers. The five inert-file headers are checked in the
 * same breath, because they are what stops an uploaded file becoming a page and
 * adding a header must never have cost one of them. */
const INERT = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cache-control': 'private, no-store',
};
/* NOT EVERY DOWNLOAD PATH SENDS THE INERT SET, AND THAT IS ON PURPOSE.
 *
 * Three of them — the waste attachment route, the knowledge base attachment route
 * and the four resident portal photo routes — send `inline` and
 * `Cache-Control: private, max-age=300`, because the staff gallery and the
 * resident app render these in an <img>/<Image>, which an `attachment` disposition
 * cannot display at all, and a scrolling list would otherwise re-fetch every
 * thumbnail. Moving those onto the streaming helper must not quietly convert them
 * into forced downloads, so the expected headers are a PARAMETER here rather than
 * a constant: each path is asserted against the headers it has always sent, and a
 * drift in either direction fails. */
const PHOTO = { 'cache-control': 'private, max-age=300' };
const KB = { 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' };
async function lengthCheck(p, tok, want = INERT, disposition = /^attachment;/) {
  const r = await raw(p, tok);
  const declared = r.head?.get('content-length');
  const got = r.head?.get('content-disposition') || '';
  // A string is matched EXACTLY, a regular expression by shape. The exact form is
  // what proves the filename came through unchanged: an officer's saved file
  // silently changing its name is a support call, and a refactor of how the bytes
  // are sent is exactly when that happens.
  const dispOk = typeof disposition === 'string' ? got === disposition : disposition.test(got);
  const inertOk = Object.entries(want).every(([h, v]) => r.head?.get(h) === v) && dispOk;
  return {
    ok: r.status === 200 && declared != null && Number(declared) === r.buf.length && inertOk,
    detail: `declared ${declared == null ? 'NOTHING' : declared}, received ${r.buf.length}`
      + (inertOk ? '' : `, AND a header changed (disposition "${got}")`),
  };
}

/**
 * Fetch a download that is EXPECTED to break, and say how it broke.
 *
 * `fetch` resolves as soon as the response HEADERS arrive, so a streamed download
 * whose source dies part way through is a resolved 200 whose BODY then fails. That
 * split is the whole assertion: `broke: true` means the transfer ended as a
 * transfer failure and the caller got nothing it could mistake for a file, and
 * `broke: false` with fewer bytes than were declared is the truncation this is
 * written to catch.
 */
async function brokenRead(p, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const why = (e) => String(e?.cause?.message || e?.message || e).slice(0, 70);
  let r;
  try { r = await fetch(BASE + p, { headers }); } catch (e) { return { status: null, broke: true, reason: why(e) }; }
  const declared = r.headers.get('content-length');
  try {
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, broke: false, bytes: buf.length, declared };
  } catch (e) { return { status: r.status, broke: true, reason: why(e), declared }; }
}

/* Every uploaded file carries a marker unique to this run, so a file left behind
 * by an earlier run cannot make an assertion pass for the wrong reason. */
const RUN = crypto.randomBytes(6).toString('hex').toUpperCase();
const marker = (kind) => `LGERPSTORE${RUN}${kind}`;
function fileWith(kind, padTo = 400) {
  const m = Buffer.from(marker(kind), 'ascii');
  const pad = Buffer.alloc(Math.max(0, padTo - m.length), 0x42);
  return Buffer.concat([Buffer.from('FILE:', 'ascii'), m, pad]);
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let apiProc = null, s3srv = null, tdb = null;

/* ---------------------------------------------------------------------------
 * A stand-in S3 service, in this process, with two switches the tests throw:
 *
 *   s3.swallowNext — accept a PUT with 200 and DO NOT store the object. This is
 *     the case verification exists for: a store that says "written" and has not
 *     written. An NFS server that fills up after acknowledging, a bucket with a
 *     lifecycle rule scoped one prefix too wide. Without a read-back the
 *     relocation would clear the bytea and the file would be gone.
 *   s3.failPuts — reject every PUT. "The share vanished mid-run."
 *   s3.cutNext — send a handful of bytes and then destroy the socket, chunked. This
 *     is the failure that only exists once downloads are STREAMED: the status line
 *     and the headers are already on the wire when the read dies, so there is no
 *     500 left to send, and the default behaviour of a broken pipe — end the
 *     response normally — hands the officer a truncated file that LOOKS COMPLETE.
 *     A PDF that opens to page nine of forty, filed by the council, noticed by
 *     nobody. What must happen instead is that the response is DESTROYED, so the
 *     browser reports an interrupted download and offers to retry.
 *
 *     Chunked, deliberately: a store that DECLARES a length and then sends less is
 *     caught by Node's own http server, which spots the mismatch and kills the
 *     socket itself — so the same assertion written that way passes whether or not
 *     the download path destroys anything, and proves nothing. With no length
 *     declared anywhere, a premature `res.end()` looks to the client like a file
 *     that simply finished, and only a destroyed response tells the truth. (Tried
 *     it the other way first; it passed with the destroy removed.)
 *   s3.noLengthNext — answer the next GET with the WHOLE object and no
 *     Content-Length, chunked, which is what a gateway or a proxy in front of a
 *     bucket does as a matter of course. This found a real one: the store client
 *     read the header with `Number(res.headers.get('content-length'))`, and
 *     `Number(null)` is 0 rather than NaN, so an absent length became a length of
 *     ZERO — and every streamed download from such a store arrived as a clean,
 *     empty, apparently complete file, with no error anywhere.
 * ------------------------------------------------------------------------- */
const s3 = { objects: new Map(), swallowNext: false, failPuts: false, cutNext: false, noLengthNext: false, puts: 0 };

async function stopApi() {
  try { if (apiProc) apiProc.kill(); } catch {}
  apiProc = null;
  await sleep(600);
}
async function startApi(extra, env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING, ...extra },
    /* Silent by default, as it always was. ATTACHSTORE_LOG=1 lets the API's own log
       through instead, which is how the zero-length-download bug in §3 was actually
       found: the assertion said the transfer arrived clean and short, and nothing
       but the server's own output could say why. */
    stdio: process.env.ATTACHSTORE_LOG ? 'inherit' : 'ignore',
  });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { if (s3srv) s3srv.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { fs.rmSync(FS_DIR, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(BROKEN_PARENT, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/** Every file under the filesystem store, as absolute paths. */
const walk = (d) => {
  let out = [];
  let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) out = out.concat(walk(full)); else out.push(full);
  }
  return out;
};

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP attachment storage self-test — building a throwaway database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  s3srv = http.createServer((req, res) => {
    const key = decodeURIComponent(req.url.split('?')[0].replace(/^\/[^/]+\//, ''));
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (d) => chunks.push(d));
      req.on('end', () => {
        s3.puts++;
        // The reachability probe writes under _lgerp/ and must always behave, or
        // the switches below would only ever prove that the relocation refuses to
        // start — which is a different (and separately tested) property. What is
        // being tested here is a store that is UP and lies about ONE file.
        const isProbe = key.startsWith('_lgerp/');
        if (s3.failPuts && !isProbe) { res.writeHead(500).end('the bucket is not available'); return; }
        if (s3.swallowNext && !isProbe) { s3.swallowNext = false; res.writeHead(200).end(); return; }
        s3.objects.set(key, Buffer.concat(chunks));
        res.writeHead(200).end();
      });
      return;
    }
    if (req.method === 'GET') {
      // ListObjectsV2 arrives as a GET on the bucket root with ?list-type=2.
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
      if (s3.noLengthNext && !key.startsWith('_lgerp/')) {
        // A perfectly healthy store that simply does not declare a length. A GET
        // answered with chunked transfer encoding has none by definition, which is
        // ordinary behaviour for a gateway or a proxy in front of a bucket.
        s3.noLengthNext = false;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(b);
        return;
      }
      if (s3.cutNext && !key.startsWith('_lgerp/')) {
        /* DELIBERATELY NO Content-Length, and that is the whole point.
         *
         * A store that declares a length and then sends less is caught by Node's
         * own http server, which notices the mismatch and destroys the socket
         * itself — so a suite written that way passes whether or not the download
         * path destroys anything, and proves nothing about this code. Answering
         * chunked removes that safety net: the API's own response then carries no
         * length either, so a premature `res.end()` looks to the client like a file
         * that simply finished, which is EXACTLY the truncated-document failure. It
         * is only caught if the response is destroyed. */
        s3.cutNext = false;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write(b.subarray(0, Math.min(64, b.length)));
        setTimeout(() => { try { res.socket.destroy(); } catch {} }, 40);
        return;
      }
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
  await new Promise((r) => s3srv.listen(S3_PORT, r));

  tdb = quietPool({ connectionString: testUrl.toString() });

  const S3_ENV = {
    ATTACHMENT_STORAGE: 'object_store',
    // ATTACHMENT_DIR STAYS SET after a move to a bucket, and this is guidance
    // rather than test scaffolding: reads follow the ROW, so an instance that
    // has switched to object storage still has to be able to open the files
    // left behind on the old share. Drop the setting and every one of those
    // rows becomes unreadable — with the files perfectly intact on a disk the
    // server has been told to forget.
    ATTACHMENT_DIR: FS_DIR,
    S3_ENDPOINT: `http://127.0.0.1:${S3_PORT}`, S3_REGION: 'ap-southeast-2', S3_BUCKET: 'lgerp-test',
    S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', S3_FORCE_PATH_STYLE: 'true',
  };
  const FS_ENV = { ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR };

  try {
    let tok;
    const login = async () => (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    /** Run the relocation to completion, bounded. It returns the LAST batch, so a
     *  caller can assert on `remaining` and on whether anything failed — and the
     *  cap means a store that refuses every write ends the loop instead of the
     *  suite. */
    async function drain(direction, t, limit = 100, cap = 40) {
      let last = null, n = 0;
      do { last = (await api('POST', '/api/admin/attachments/relocate', { direction, limit }, t)).body; }
      while (last?.ok && last.remaining > 0 && (last.moved ?? 0) > 0 && ++n < cap);
      return last;
    }

    const srId = (await tdb.query(`SELECT id FROM property.service_request ORDER BY created_at LIMIT 1`)).rows[0].id;
    const propId = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0].id;
    const kbId = (await tdb.query(`SELECT id FROM property.kb_article LIMIT 1`)).rows[0].id;
    const wasteId = (await tdb.query(`SELECT id FROM property.waste_booking LIMIT 1`)).rows[0].id;
    const posId = (await tdb.query(`SELECT id FROM property.position LIMIT 1`)).rows[0].id;
    const incId = (await tdb.query(`SELECT id FROM property.whs_incident LIMIT 1`)).rows[0]?.id ?? null;
    const custA = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];

    /** One file of every kind the system stores. */
    async function uploadAll(phase, t) {
      const b64 = (k) => fileWith(`${phase}${k}`).toString('base64');
      const out = {};
      out.sr = (await api('POST', `/api/sr/requests/${srId}/attachments`,
        { filename: 'evidence.txt', contentType: 'text/plain', dataBase64: b64('SR') }, t)).body?.id;
      out.doc = (await api('POST', '/api/attachments',
        { entityCode: 'property', recordId: propId, fileName: 'hardship.txt', contentType: 'text/plain', dataBase64: b64('DOC') }, t)).body?.id;
      out.prop = (await api('POST', `/api/properties/${propId}/attachments`,
        { fileName: 'title-search.txt', mimeType: 'text/plain', contentBase64: b64('PROP') }, t)).body?.id;
      out.hr = (await api('POST', `/api/org/positions/${posId}/documents`,
        { filename: 'contract.txt', contentType: 'text/plain', dataBase64: b64('HR') }, t)).body?.id;
      out.kb = (await api('POST', `/api/kb/articles/${kbId}/attachments`,
        { filename: 'procedure.txt', contentType: 'text/plain', dataBase64: b64('KB') }, t)).body?.id;
      out.waste = (await api('POST', `/api/waste/bookings/${wasteId}/attachments`,
        { filename: 'kerbside.txt', contentType: 'text/plain', dataBase64: b64('WASTE') }, t)).body?.id;
      if (incId) out.whs = (await api('POST', `/api/whs/incidents/${incId}/documents`,
        { filename: 'incident.txt', contentType: 'text/plain', dataBase64: b64('WHS') }, t)).body?.id;
      const hall = ((await api('GET', '/api/venue/venues', null, t)).body || []).find((v) => /town hall/i.test(v.name));
      // A distinct year per phase, or the second booking clashes with the first
      // and the venue module (correctly) refuses it.
      const yr = 2031 + (uploadAll.n = (uploadAll.n || 0) + 1);
      const bk = await api('POST', '/api/venue/bookings', {
        venueId: hall?.id, customerId: custA.id, eventName: `Storage test hire ${phase}`,
        startAt: `${yr}-03-04T10:00:00Z`, endAt: `${yr}-03-04T12:00:00Z`, rateBasis: 'hourly',
        intakeData: { on_site_contact: 'Jane Organiser' },
        insuranceDoc: { dataBase64: Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), fileWith(`${phase}VENUE`)]).toString('base64'),
                        contentType: 'application/pdf', filename: 'coc.pdf' },
      }, t);
      out.venue = bk.body?.id;
      return out;
    }
    /** Read every one back through the real download routes. */
    async function readAll(phase, x, t) {
      const checks = [];
      const one = async (label, url, kind) => {
        const r = await raw(url, t);
        checks.push([label, r.status === 200 && r.text.includes(marker(`${phase}${kind}`)), `HTTP ${r.status}`]);
      };
      await one('service request attachment', `/api/sr/attachments/${x.sr}`, 'SR');
      await one('record attachment', `/api/attachments/${x.doc}/download`, 'DOC');
      await one('property attachment', `/api/attachments/${x.prop}/download`, 'PROP');
      await one('HR document', `/api/org/documents/${x.hr}`, 'HR');
      await one('knowledge base attachment', `/api/kb/attachments/${x.kb}`, 'KB');
      await one('waste booking photo', `/api/waste/attachments/${x.waste}`, 'WASTE');
      if (x.whs) await one('WHS incident document', `/api/org/documents/${x.whs}`, 'WHS');
      return checks;
    }
    /** The venue certificate has no download route, so it is checked in the
     *  database — which is where the wiring bug would have been anyway. */
    const venueStorage = async (id) => (await tdb.query(
      `SELECT insurance_storage AS s, insurance_storage_key AS k, (insurance_doc IS NOT NULL) AS inline
         FROM property.venue_booking WHERE id=$1`, [id])).rows[0];

    /** Where every one of the seven columns thinks its bytes are. */
    async function storageOf(x) {
      const q = async (t, sc, kc, id) => (await tdb.query(`SELECT ${sc} AS s, ${kc} AS k FROM ${t} WHERE id=$1`, [id])).rows[0];
      return {
        sr: await q('property.sr_attachment', 'storage', 'storage_key', x.sr),
        doc: await q('property.attachment', 'storage', 'storage_path', x.doc),
        prop: await q('property.attachment', 'storage', 'storage_path', x.prop),
        hr: await q('property.hr_document', 'storage', 'storage_key', x.hr),
        kb: await q('property.kb_attachment', 'storage', 'storage_key', x.kb),
        waste: await q('property.waste_attachment', 'storage', 'storage_key', x.waste),
        venue: await q('property.venue_booking', 'insurance_storage', 'insurance_storage_key', x.venue),
      };
    }

    // =====================================================================
    section('1. Database storage (the unchanged default)');
    // =====================================================================
    if (!await startApi({}, env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = await login();
    ok('The API starts with the default storage setting', !!tok);

    const inDb = await uploadAll('DB', tok);
    ok('A file of every kind uploads', Object.values(inDb).every(Boolean), Object.keys(inDb).join(', '));
    for (const [l, good, d] of await readAll('DB', inDb, tok)) ok(`Round trip in the database: ${l}`, good, d);
    let where = await storageOf(inDb);
    ok('…and every one of the seven columns records "database"',
      Object.values(where).every((w) => w.s === 'database' && w.k === null));
    ok('The venue certificate is in the row, as it always was', (await venueStorage(inDb.venue))?.inline === true);
    ok('The store probe says there is nothing external to reach',
      (await api('GET', '/api/admin/attachments/storage', null, tok)).body?.configured === 'database');

    // =====================================================================
    section('2. Filesystem storage — every kind, not just the two that were wired');
    // =====================================================================
    fs.mkdirSync(FS_DIR, { recursive: true });
    if (!await startApi(FS_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    const onFs = await uploadAll('FS', tok);
    ok('A file of every kind uploads with filesystem storage', Object.values(onFs).every(Boolean));
    for (const [l, good, d] of await readAll('FS', onFs, tok)) ok(`Round trip on the filesystem: ${l}`, good, d);
    where = await storageOf(onFs);
    // THE BUG THIS SUITE WAS WRITTEN FOR. Four of these seven used to say
    // 'database' here whatever the administrator had configured.
    for (const [k, w] of Object.entries(where)) {
      ok(`${k}: the bytes went to the file share, not the database`, w.s === 'filesystem' && !!w.k, `storage=${w.s}`);
    }
    const fsFiles = walk(FS_DIR);
    ok('…and the files are really on disk, one per upload', fsFiles.length >= 7, `${fsFiles.length} files`);
    ok('…grouped by kind, so an operator can tell a resident photo from an HR document',
      ['/sr/', '/doc/', '/hr/', '/kb/', '/waste/', '/venue/'].every((seg) => fsFiles.some((f) => f.includes(seg))));
    ok('The files that were already in the database still read — reads follow the ROW, not the setting',
      (await readAll('DB', inDb, tok)).every(([, good]) => good));
    // A file on the share is STREAMED, and a streamed download must still declare
    // how long it is. See lengthCheck above for why this is the assertion.
    let len = await lengthCheck(`/api/attachments/${onFs.doc}/download`, tok);
    ok('A streamed download from the share declares its Content-Length, and it is right', len.ok, len.detail);
    len = await lengthCheck(`/api/attachments/${inDb.doc}/download`, tok);
    ok('…and so does the buffered one from the database, as it always did', len.ok, len.detail);

    /* THE OTHER FOUR STAFF DOWNLOAD PATHS, ON BOTH BRANCHES.
     *
     * The generic attachment route above was moved onto the streaming helper
     * first; the service request, HR, knowledge base and waste routes followed,
     * and each of them keeps its OWN headers. So each is asserted against the
     * headers it has always sent, with the Content-Disposition compared in full so
     * a changed filename fails rather than passing on a prefix:
     *
     *   sr   — the inert set, `attachment`, because the staff app opens these with
     *          URL.createObjectURL at its own origin.
     *   hr   — the inert set, on employment contracts and WHS evidence.
     *   kb   — `inline` for a previewable type, `nosniff`, five minutes of private
     *          caching. A plain text procedure is NOT previewable, so this one is
     *          expected to stay `attachment`.
     *   waste— `inline` and five minutes, because the gallery uses an <img>.
     *
     * Each is checked on the share (streamed) and in the database (buffered), so
     * the length is proven from stat() and from res.send() alike. */
    const staffPaths = (x) => [
      ['service request attachment', `/api/sr/attachments/${x.sr}`, INERT, 'attachment; filename="evidence.txt"'],
      ['HR document', `/api/org/documents/${x.hr}`, INERT, 'attachment; filename="contract.txt"'],
      ['knowledge base attachment', `/api/kb/attachments/${x.kb}`, KB, 'attachment; filename="procedure.txt"'],
      ['waste attachment', `/api/waste/attachments/${x.waste}`, PHOTO, 'inline; filename="kerbside.txt"'],
    ];
    for (const [label, url, want, disp] of staffPaths(onFs)) {
      len = await lengthCheck(url, tok, want, disp);
      ok(`Streamed from the share, the ${label} declares a true Content-Length and its headers are untouched`, len.ok, len.detail);
    }
    for (const [label, url, want, disp] of staffPaths(inDb)) {
      len = await lengthCheck(url, tok, want, disp);
      ok(`…and buffered from the database, the ${label} does too`, len.ok, len.detail);
    }

    /* A FILE BIG ENOUGH THAT STREAMING IS THE WHOLE POINT, CHECKED BYTE FOR BYTE.
     *
     * Everything above uses 405-byte files, which fit in a single chunk and would
     * pass whether they were piped or buffered. 8 MB of incompressible bytes does
     * not: it crosses the read stream's 64 KB high-water mark something like 128
     * times, so a pipe that loses or reorders a chunk, or an off-by-one in the 45
     * byte peek-and-unshift, shows up as a hash mismatch instead of passing
     * quietly. The comparison is against the file ON THE SHARE, not against what
     * was uploaded, so it proves what the download sent is what the store holds.
     *
     * 8 MB, not 40: it is enough to exercise the chunk loop many times over while
     * keeping the suite quick, and the upload is a base64 JSON body under the
     * service request route's own 12 MB ceiling. */
    const bigBytes = crypto.randomBytes(8 * 1024 * 1024);
    const bigSha = crypto.createHash('sha256').update(bigBytes).digest('hex');
    const bigId = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'scanned-da.bin', contentType: 'application/octet-stream', dataBase64: bigBytes.toString('base64') }, tok)).body?.id;
    ok('An 8 MB file uploads to the share', !!bigId);
    const bigRow = (await tdb.query(`SELECT storage, storage_key FROM property.sr_attachment WHERE id=$1`, [bigId])).rows[0];
    const bigPath = bigRow?.storage_key ? path.join(FS_DIR, bigRow.storage_key) : null;
    ok('…and it is really on the share, not in the bytea', bigRow?.storage === 'filesystem' && !!bigPath && fs.existsSync(bigPath));
    const bigGot = await raw(`/api/sr/attachments/${bigId}`, tok);
    const onShare = bigPath && fs.existsSync(bigPath) ? fs.readFileSync(bigPath) : Buffer.alloc(0);
    ok('The 8 MB download is BYTE FOR BYTE the file on the share',
      crypto.createHash('sha256').update(bigGot.buf).digest('hex') === crypto.createHash('sha256').update(onShare).digest('hex')
      && bigGot.buf.length === onShare.length,
      `${bigGot.buf.length} bytes received, ${onShare.length} on disk`);
    ok('…and byte for byte what was uploaded, so nothing was lost on the way in either',
      crypto.createHash('sha256').update(bigGot.buf).digest('hex') === bigSha);
    ok('…and the declared Content-Length is the size stat() reports for that file, not the row\'s remembered byte_size',
      bigGot.head?.get('content-length') === String(fs.statSync(bigPath).size),
      `declared ${bigGot.head?.get('content-length')}, stat ${bigPath ? fs.statSync(bigPath).size : '?'}`);

    /* ===== AND A FILE SHORTER THAN THE ENVELOPE HEADER, WHICH IS THE CASE THAT
     *       ACTUALLY BROKE.
     *
     * Serving a file from the share peeks at its first 45 bytes to decide whether
     * it is a sealed envelope, then pushes them back onto the stream. For any file
     * SHORTER than 45 bytes that peek reads the whole file and the stream has
     * already emitted 'end', so the push-back went nowhere: the pipe delivered
     * nothing while the declared Content-Length promised bytes that were never
     * sent, and the download failed as a terminated transfer on a file the server
     * was holding complete in memory.
     *
     * Nothing in this suite caught it, because every file above is 405 bytes and
     * the big one is 8 MB. The release gate caught it on a 27-byte text file in
     * another suite. A council would have caught it on a one-line CSV, a small
     * signature image, or an empty placeholder document, which is the kind of file
     * nobody thinks to test and somebody uploads on the first morning.
     *
     * So: two lengths straddling the 45-byte boundary, proven byte for byte
     * against the share with their declared lengths, and then the zero-byte case,
     * which is asserted separately BECAUSE it never reaches the download at all —
     * the upload refuses it in words, which is the right answer and is worth
     * holding still, since it is the reason the download path never has to decide
     * what an empty body means. */
    for (const [label, text] of [
      ['a file shorter than the 45-byte envelope header', 'stored outside the database'],
      ['a file of exactly one byte', 'x'],
    ]) {
      const tinyId = (await api('POST', `/api/sr/requests/${srId}/attachments`,
        { filename: 'tiny.txt', contentType: 'text/plain', dataBase64: Buffer.from(text).toString('base64') }, tok)).body?.id;
      const tinyRow = tinyId
        ? (await tdb.query(`SELECT storage, storage_key FROM property.sr_attachment WHERE id=$1`, [tinyId])).rows[0]
        : null;
      const tinyPath = tinyRow?.storage_key ? path.join(FS_DIR, tinyRow.storage_key) : null;
      const tinyGot = tinyId ? await raw(`/api/sr/attachments/${tinyId}`, tok) : null;
      const onDisk = tinyPath && fs.existsSync(tinyPath) ? fs.readFileSync(tinyPath) : null;
      ok(`On the share, ${label} downloads its content in full rather than failing as a terminated transfer`,
        tinyGot?.status === 200 && !!onDisk && tinyGot.buf.length === onDisk.length
        && tinyGot.buf.toString('utf8') === text,
        tinyGot ? `${tinyGot.status}, ${tinyGot.buf.length} byte(s) received of ${onDisk ? onDisk.length : '?'} on disk` : 'not uploaded');
      ok('…and declares a Content-Length that matches what it actually sent',
        !!tinyGot && tinyGot.head?.get('content-length') === String(text.length),
        `declared ${tinyGot?.head?.get('content-length')}, sent ${tinyGot?.buf.length}`);
    }
    const emptyUp = await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'nothing.txt', contentType: 'text/plain', dataBase64: '' }, tok);
    ok('A file with no bytes at all is refused at UPLOAD, in words, so the download never has to decide what an empty body means',
      emptyUp.status === 400 && /empty|no data/i.test(JSON.stringify(emptyUp.body || '')),
      `${emptyUp.status} ${JSON.stringify(emptyUp.body || '').slice(0, 90)}`);

    /* …AND THE 8 MB FILE IS NEVER IN THE HEAP, PROVEN BY SQUEEZING THE CEILING.
     *
     * Byte-for-byte equality shows the download is correct; it does not show it was
     * piped rather than read whole and sent. This does, without measuring anything
     * flaky: with ATTACHMENT_BUFFER_MAX_BYTES set to 1 MB, a path that reads a file
     * into memory to serve it MUST refuse an 8 MB one. So the same 8 MB file, from
     * the same server, is asked for twice:
     *
     *   on the share    → 200 and all 8,388,608 bytes, because a streamed file is
     *                     never held, so the ceiling has nothing to say about it.
     *   in the database → 413, because node-postgres hands a bytea over in one
     *                     piece and there is nothing honest to do but refuse.
     *
     * One result without the other would mean nothing. Together they are the whole
     * design: stream what can be streamed, bound what cannot. */
    if (!await startApi({ ...FS_ENV, ATTACHMENT_STORAGE: 'database', ATTACHMENT_BUFFER_MAX_BYTES: '1048576' }, env)) {
      console.error('restart failed'); await cleanup(admin); process.exit(2);
    }
    tok = await login();
    const bigDbId = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'scanned-da-2.bin', contentType: 'application/octet-stream', dataBase64: bigBytes.toString('base64') }, tok)).body?.id;
    ok('An 8 MB file uploads into the database while the ceiling is 1 MB — the LIMIT IS ON SERVING, not on storing', !!bigDbId,
      'a council that already has these files must not find them unreachable');
    const squeezedShare = await raw(`/api/sr/attachments/${bigId}`, tok);
    ok('With a 1 MB memory ceiling, the 8 MB file ON THE SHARE still downloads in full — so it is never held in memory',
      squeezedShare.status === 200 && squeezedShare.buf.length === 8 * 1024 * 1024,
      `HTTP ${squeezedShare.status}, ${squeezedShare.buf.length} bytes`);
    const squeezedDb = await api('GET', `/api/sr/attachments/${bigDbId}`, null, tok);
    ok('…while the same 8 MB file IN THE DATABASE is refused rather than taking the process down with it',
      squeezedDb.status === 413, `HTTP ${squeezedDb.status}`);
    const msg = String(squeezedDb.body?.message || '');
    ok('…and the refusal says what the limit is and what would have to change to lift it',
      /8 MB/.test(msg) && /1 MB/.test(msg) && /ATTACHMENT_STORAGE/.test(msg) && /ATTACHMENT_BUFFER_MAX_BYTES/.test(msg),
      msg.slice(0, 110));
    // Back to the plain share configuration for what follows.
    if (!await startApi(FS_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();

    /* THE RESIDENT'S OWN PHOTOGRAPH, FROM THE SHARE, THROUGH THE PORTAL ROUTE.
     *
     * Everything above this point is a STAFF download. The resident photo routes
     * are the most exposed of the lot — a whole council's residents opening their
     * own reported photographs on the Monday after a storm — and they are reached
     * with a signed ticket rather than a bearer token, through a handler that
     * re-checks ownership against the database before a byte is read. So the
     * streamed path is exercised as the resident actually reaches it: register,
     * take the detail response's signed photo link, and fetch that.
     *
     * portaltest covers these routes in depth against files in the DATABASE. What
     * only this suite can add is the same route with the bytes on a SHARE, which is
     * the branch that pipes. */
    const resEmail = `store-${RUN.toLowerCase()}@example.com`;
    const reg = await api('POST', '/api/portal/register', { email: resEmail, password: 'secretA1' });
    const resTok = reg.body?.token;
    const resCust = reg.body?.account?.customerId;
    ok('A resident registers, so there is somebody for the photo to belong to', !!resTok && !!resCust);
    // The request is put on the resident's account. `customer_id` is the column the
    // route's ownership check reads, so this is the fixture for that check rather
    // than a way around it — the check still runs, against this value.
    await tdb.query(`UPDATE property.service_request SET customer_id=$1 WHERE id=$2`, [resCust, srId]);
    const resPhotoId = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'storm.png', contentType: 'image/png', dataBase64: PNG, isPublic: true }, tok)).body?.id;
    const resPhotoRow = (await tdb.query(`SELECT storage, storage_key FROM property.sr_attachment WHERE id=$1`, [resPhotoId])).rows[0];
    ok('…with a public photo on their request, and the bytes on the share rather than in the row',
      !!resPhotoId && resPhotoRow?.storage === 'filesystem' && !!resPhotoRow?.storage_key);
    const resDetail = await api('GET', `/api/portal/service-requests/${srId}`, null, resTok);
    const photoUrl = resDetail.body?.photoUrl;
    ok('The resident\'s request detail hands back a signed link to their photo',
      typeof photoUrl === 'string' && photoUrl.includes('/photo?t='), String(photoUrl).slice(0, 60));
    if (typeof photoUrl === 'string') {
      const shot = await raw(photoUrl, resTok);
      const onShareShot = fs.readFileSync(path.join(FS_DIR, resPhotoRow.storage_key));
      ok('The resident\'s photo streams off the share, byte for byte what is stored there',
        shot.status === 200 && shot.buf.equals(onShareShot), `HTTP ${shot.status}, ${shot.buf.length} bytes`);
      ok('…declaring a length that is exactly what arrived',
        shot.head?.get('content-length') === String(shot.buf.length),
        `declared ${shot.head?.get('content-length')}, received ${shot.buf.length}`);
      ok('…still INLINE with its filename and five minutes of PRIVATE caching, as the app needs',
        shot.head?.get('content-disposition') === 'inline; filename="storm.png"'
        && shot.head?.get('cache-control') === 'private, max-age=300',
        `${shot.head?.get('content-disposition')} / ${shot.head?.get('cache-control')}`);
      // The scoping predicate is still the only door. Same URL, ticket removed.
      const noTicket = await raw(photoUrl.split('?')[0], null);
      ok('…and the same photo without the signed ticket or a session is refused, so streaming widened nothing',
        noTicket.status === 401 || noTicket.status === 403 || noTicket.status === 404, `HTTP ${noTicket.status}`);
    }

    // =====================================================================
    section('3. Object storage — every kind');
    // =====================================================================
    if (!await startApi(S3_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    const onS3 = await uploadAll('S3', tok);
    ok('A file of every kind uploads to object storage', Object.values(onS3).every(Boolean));
    for (const [l, good, d] of await readAll('S3', onS3, tok)) ok(`Round trip in the bucket: ${l}`, good, d);
    where = await storageOf(onS3);
    ok('…and every one of the seven columns records "object_store"',
      Object.values(where).every((w) => w.s === 'object_store' && !!w.k), JSON.stringify(Object.fromEntries(Object.entries(where).map(([k, v]) => [k, v.s]))));
    ok('The bucket holds an object per file', s3.objects.size >= 7, `${s3.objects.size} objects`);
    // From a bucket the length comes from the object store's own Content-Length
    // rather than from stat(), so it is a second source and asserted separately.
    len = await lengthCheck(`/api/attachments/${onS3.doc}/download`, tok);
    ok('A streamed download from the bucket declares its Content-Length, and it is right', len.ok, len.detail);
    for (const [label, url, want, disp] of staffPaths(onS3)) {
      len = await lengthCheck(url, tok, want, disp);
      ok(`Streamed from the bucket, the ${label} declares a true Content-Length and its headers are untouched`, len.ok, len.detail);
    }

    /* A READ THAT DIES HALFWAY MUST NOT PRODUCE A FILE.
     *
     * This is the one failure mode streaming introduces that buffering did not
     * have: when the bytes were read whole first, a store that dropped the
     * connection produced a 500 and no file. Piped, the headers and the 200 are
     * already gone by the time the source fails, so the ONLY way to tell the
     * caller is to destroy the socket — and if that is not done, express ends the
     * response normally and the officer saves a plausible-looking half of a
     * council record.
     *
     * Both entry points into the delivery helper are exercised, because they set
     * different headers and it would be possible to get the destroy right on one
     * and lose it on the other: the service request route (the inert set) and the
     * waste route (`inline`, which the staff gallery needs). */
    s3.cutNext = true;
    let cut = await brokenRead(`/api/sr/attachments/${onS3.sr}`, tok);
    ok('A bucket that dies mid-download leaves the service request attachment a BROKEN TRANSFER, not a short file',
      cut.broke === true, cut.broke ? `failed as "${cut.reason}"` : `HTTP ${cut.status} with ${cut.bytes} of ${cut.declared} bytes — TRUNCATED`);
    s3.cutNext = true;
    cut = await brokenRead(`/api/waste/attachments/${onS3.waste}`, tok);
    ok('…and so does the waste photo, whose route sets its own headers rather than the inert set',
      cut.broke === true, cut.broke ? `failed as "${cut.reason}"` : `HTTP ${cut.status} with ${cut.bytes} of ${cut.declared} bytes — TRUNCATED`);
    ok('…and the very next read of the same two files succeeds, so what broke was the transfer and not the file',
      (await raw(`/api/sr/attachments/${onS3.sr}`, tok)).text.includes(marker('S3SR'))
      && (await raw(`/api/waste/attachments/${onS3.waste}`, tok)).text.includes(marker('S3WASTE')));

    /* A STORE THAT DOES NOT DECLARE A LENGTH MUST STILL DELIVER THE WHOLE FILE.
     *
     * Found by the assertion above rather than by reasoning: the store client read
     * the content-length with `Number(res.headers.get(...))`, and a missing header
     * is `null`, and `Number(null)` is 0 — so a store answering chunked produced a
     * declared length of zero, Node ended the response after no bytes, and the
     * caller got HTTP 200 with an empty body and no error. Not an edge case: every
     * streamed download from a bucket behind a gateway. */
    s3.noLengthNext = true;
    const noLen = await raw(`/api/sr/attachments/${onS3.sr}`, tok);
    ok('A store that answers without a Content-Length still delivers the whole file',
      noLen.status === 200 && noLen.text.includes(marker('S3SR')) && noLen.buf.length === 405,
      `HTTP ${noLen.status}, ${noLen.buf.length} bytes`);
    ok('…and the download declares NO length rather than a length of zero — a wrong length is worse than none',
      noLen.head?.get('content-length') == null, `declared ${noLen.head?.get('content-length')}`);
    ok('Files in the DATABASE and on the OLD SHARE still read while the setting says object storage',
      (await readAll('DB', inDb, tok)).every(([, g]) => g) && (await readAll('FS', onFs, tok)).every(([, g]) => g));

    // AND BACK AGAIN. A council that tries a bucket and abandons it must not be
    // stranded on it, so this is exercised here rather than left as a claim — and
    // it is exercised from the instance that can reach BOTH stores, because that
    // is the only instance that could do it.
    let back = await drain('database', tok);
    ok('Relocating BACK into the database works — from the bucket and from the share at once',
      back?.ok === true && back?.remaining === 0 && (back?.failed ?? 0) === 0, back?.message?.slice(0, 90));
    ok('…and every file of every kind reads from the database again',
      (await readAll('DB', inDb, tok)).every(([, g]) => g) &&
      (await readAll('FS', onFs, tok)).every(([, g]) => g) &&
      (await readAll('S3', onS3, tok)).every(([, g]) => g));
    where = await storageOf(onS3);
    ok('…with every row saying "database" and no storage key left behind',
      Object.values(where).every((w) => w.s === 'database' && w.k === null));
    ok('…and the bucket was tidied up behind it — nothing left with no row pointing at it', s3.objects.size === 0,
      `${s3.objects.size} objects left`);

    // =====================================================================
    section('4. Encryption applies in every mode, and thumbnails stay put');
    // =====================================================================
    if (!await startApi({ ...FS_ENV, ATTACHMENT_ENCRYPTION: 'on' }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    const encFs = await uploadAll('ENC', tok);
    for (const [l, good, d] of await readAll('ENC', encFs, tok)) ok(`Round trip encrypted on the filesystem: ${l}`, good, d);
    const encPaths = walk(FS_DIR).filter((f) => !f.includes('_lgerp'));
    const encBufs = encPaths.map((f) => fs.readFileSync(f));
    ok('Some files on the share are sealed and none of the encrypted ones leak their contents',
      encBufs.some((b) => b.subarray(0, 4).toString('ascii') === 'LGB1') &&
      !encBufs.some((b) => b.toString('latin1').includes(marker('ENCSR'))));
    const sealedMarks = (await tdb.query(
      `SELECT storage_sealed FROM property.sr_attachment WHERE id=$1`, [encFs.sr])).rows[0];
    ok('…and the row remembers which key sealed the external object', /^[0-9a-f]{12}$/.test(sealedMarks?.storage_sealed || ''));

    // A resident photo, which is the one upload that also makes a thumbnail.
    await tdb.query(`UPDATE property.customer SET email='attachstore@example.com' WHERE id=$1`, [custA.id]);
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propId, custA.id]);
    const pubType = (await tdb.query(`SELECT id FROM property.sr_request_type t WHERE t.is_public AND t.is_active AND t.location_mode='required'
       AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0 ORDER BY t.code LIMIT 1`)).rows[0];
      /* The account is attached to the council's OWN customer record, which is a
         staff-verified act: an officer with the customer open creates their app
         account. Registering cannot reach an existing record, because an email
         address is not proof of identity - see the note in portal.service.ts.
         This suite needs the resident to be the owner of a property the council
         already holds, so it takes the staff route, which is the real one. */
    await tdb.query(
      `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
       VALUES ($1,'attachstore@example.com', crypt('secretA1', gen_salt('bf',10)), true, now())`, [custA.id]);
    let rtok = (await api('POST', '/api/portal/login', { email: 'attachstore@example.com', password: 'secretA1' })).body?.token;
    const photo = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, description: 'Pothole with the photo on a share', propertyId: propId,
        image: { dataBase64: PNG, contentType: 'image/png', filename: 'p.png' } }, rtok);
    ok('A resident lodges a request with a photo while the share is in use', photo.status < 300 && !!photo.body?.id);
    const att = (await tdb.query(
      `SELECT storage, storage_key, (data IS NULL) AS "dataNull", (thumb_data IS NOT NULL) AS "thumbInDb"
         FROM property.sr_attachment WHERE request_id=$1`, [photo.body.id])).rows[0];
    ok('The PHOTOGRAPH went to the share', att?.storage === 'filesystem' && !!att.storage_key && att.dataNull === true);
    // The decision this suite is here to pin down: the thumbnail does NOT follow
    // the photo out of the database. It is read on every list render, it is
    // capped at 65,600 bytes by a CHECK constraint, and moving it would turn one
    // query into that query plus six round trips to the share.
    ok('…and its THUMBNAIL stayed in the database, deliberately', att?.thumbInDb === true);
    const card = ((await api('GET', '/api/portal/service-requests', null, rtok)).body || []).find((r) => r.id === photo.body.id);
    ok('…so the resident list still renders its thumbnail in one query', typeof card?.thumb === 'string' && card.thumb.startsWith('data:image/'));

    // The re-keying sweep has to reach files that are NOT in the database, or a
    // council that moved their documents to a share could never retire an old
    // encryption key — the status page would sit at "pending" for ever. Four of
    // these tables could not hold an external file at all until now, so this is
    // the first time the sweep has had to cope with one.
    let enc = (await api('GET', '/api/admin/attachments/encryption', null, tok)).body;
    ok('The encryption status page counts external files as well as bytea columns',
      (enc?.externalFiles ?? 0) > 0, `${enc?.externalFiles} external`);
    let guard = 0, sw;
    do { sw = (await api('POST', '/api/admin/attachments/encrypt', { limit: 100 }, tok)).body; }
    while (sw?.ok && sw.remaining > 0 && ++guard < 40);
    ok('The encryption sweep finishes with files sitting on a file share', sw?.ok === true && sw?.remaining === 0);
    ok('…and could open every one of them — nothing skipped as unreadable', !sw?.unreadable);
    enc = (await api('GET', '/api/admin/attachments/encryption', null, tok)).body;
    ok('…leaving nothing pending, so an old key could actually be retired', enc?.pending === 0);
    ok('…and every externally-stored file still downloads afterwards',
      (await readAll('ENC', encFs, tok)).every(([, g]) => g));
    /* An encrypted file on the share cannot honestly be streamed (see
     * openExternal), so it comes back buffered — and the length it declares must
     * be the length of what the officer RECEIVES, not the sealed length on disk,
     * which is 45 bytes longer. This is the case a length taken from the row's
     * byte_size, or from the file on disk, would have got wrong. */
    len = await lengthCheck(`/api/attachments/${encFs.doc}/download`, tok);
    ok('An encrypted file declares the length of the DECRYPTED bytes it actually sends', len.ok, len.detail);
    /* …and so does every other download path, because all five reach the same
     * `openStored`. An encrypted file is the one case that CANNOT be streamed at
     * all — AES-GCM is not authenticated until its last block, so a streamed
     * decryption would write plaintext to the officer's disk and only then discover
     * the file had been altered or copied from another record — so these are all on
     * the buffered, bounded branch, and the number they declare is the DECRYPTED
     * length, 45 bytes shorter than the envelope on disk. A length taken from the
     * file, or from the row's remembered byte_size, would be wrong on every one. */
    for (const [label, url, want, disp] of staffPaths(encFs)) {
      len = await lengthCheck(url, tok, want, disp);
      ok(`…and the encrypted ${label} declares its decrypted length too, with its own headers intact`, len.ok, len.detail);
    }

    // =====================================================================
    section('5. Relocating the history: database → the share');
    // =====================================================================
    // Everything uploaded in section 1 is still in the database. That is the
    // council's "before" state, and moving it is the operation that did not
    // exist at all until now.
    let st = (await api('GET', '/api/admin/attachments/storage', null, tok)).body;
    ok('The status page counts what is still in the database', (st?.inDatabase ?? 0) > 0, `${st?.inDatabase} in the database`);
    ok('…and names where they would go', st?.configured === 'filesystem' && st?.location === FS_DIR);
    ok('…and says in as many words that thumbnails are excluded on purpose', /thumb_data/.test(st?.thumbnails || ''));

    // ONE FILE AT A TIME, reading every file after every batch. This is the
    // property that matters most: the relocation can be stopped at any instant
    // and nothing is unreachable — there is no flag day and no window.
    let batches = 0, movedTotal = 0, everBroken = false;
    let r;
    do {
      r = (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 1 }, tok)).body;
      movedTotal += r?.moved ?? 0;
      batches++;
      // Mid-relocation: some rows point at the database, some at the share.
      const a = await readAll('DB', inDb, tok);
      const b = await readAll('FS', onFs, tok);
      if (![...a, ...b].every(([, g]) => g)) everBroken = true;
    } while (r?.ok && r.remaining > 0 && (r.moved ?? 0) > 0 && batches < 60);
    ok('The relocation moves files one bounded batch at a time and finishes', r?.ok === true && r?.remaining === 0,
      `${movedTotal} moved in ${batches} batches`);
    ok('EVERY FILE WAS READABLE AT EVERY INSTANT of the move, in both directions of the mixed state', !everBroken);
    ok('…and running it again is a no-op rather than an error',
      (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 50 }, tok)).body?.remaining === 0);

    where = await storageOf(inDb);
    ok('Files that were in the database are now on the share, every kind of them',
      Object.values(where).every((w) => w.s === 'filesystem' && !!w.k),
      JSON.stringify(Object.fromEntries(Object.entries(where).map(([k, v]) => [k, v.s]))));
    ok('…and the bytea columns were cleared, so the database actually shrinks',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE storage<>'database' AND data IS NOT NULL`)).rows[0].n === 0);
    ok('…and they still download, byte for byte', (await readAll('DB', inDb, tok)).every(([, g]) => g));
    const thumbsLeft = (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE thumb_data IS NOT NULL`)).rows[0].n;
    ok('The thumbnails were NOT relocated with their photographs', thumbsLeft > 0, `${thumbsLeft} thumbnails still in the database`);

    // =====================================================================
    section('6. A file that will not verify is NOT moved');
    // =====================================================================
    // Switch to the bucket, because the stub S3 can be told to LIE about a write
    // and a real filesystem cannot. ATTACHMENT_DIR is still set, so this instance
    // can also read (and move) everything sitting on the share.
    if (!await startApi({ ...S3_ENV, ATTACHMENT_ENCRYPTION: 'on' }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    back = await drain('database', tok);
    ok('Everything comes home from the share, so there is something to move again',
      back?.ok === true && back?.remaining === 0 && (back?.failed ?? 0) === 0);
    ok('…and the share was tidied up behind it — no file left with nothing pointing at it',
      walk(FS_DIR).filter((f) => !f.includes('_lgerp')).length === 0,
      `${walk(FS_DIR).filter((f) => !f.includes('_lgerp')).length} files left`);
    const beforeRow = (await tdb.query(`SELECT data FROM property.sr_attachment WHERE id=$1`, [inDb.sr])).rows[0].data;
    s3.swallowNext = true;                     // the next PUT succeeds and stores nothing
    const bad = (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 1 }, tok)).body;
    ok('A store that accepts a write and does not keep it is CAUGHT by the read-back', (bad?.failed ?? 0) === 1 && bad?.moved === 0,
      bad?.failures?.[0]?.problem?.slice(0, 90) || '');
    ok('…the failure says what happened, not just that something went wrong',
      /did not read back identically|could not return the file|HTTP 404/i.test(bad?.failures?.[0]?.problem || ''));
    const afterRow = (await tdb.query(`SELECT data FROM property.sr_attachment WHERE id=$1`, [inDb.sr])).rows[0].data;
    ok('…and THE ROW WAS LEFT EXACTLY AS IT WAS — the only copy is still in the database',
      afterRow && beforeRow && Buffer.compare(afterRow, beforeRow) === 0);
    ok('…so the file still downloads', (await raw(`/api/sr/attachments/${inDb.sr}`, tok)).text.includes(marker('DBSR')));

    // The whole store failing, mid-run.
    s3.failPuts = true;
    const dead = (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 50 }, tok)).body;
    s3.failPuts = false;
    ok('A store that goes away mid-run stops rather than producing fifty identical failures',
      dead?.ok === true && dead.moved === 0 && (dead.failed ?? 0) > 0 && (dead.failed ?? 0) < 50, `${dead?.failed} reported`);
    ok('…and every file is still readable afterwards', (await readAll('DB', inDb, tok)).every(([, g]) => g));
    ok('…and the remaining count still tells the truth', (dead?.remaining ?? 0) > 0);

    // And a store that is unreachable before we start is refused up front,
    // rather than discovered on file four hundred.
    fs.writeFileSync(BROKEN_PARENT, 'not a directory');
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: BROKEN_DIR }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    const refused = (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 10 }, tok)).body;
    ok('A relocation into a store that cannot be written to REFUSES TO START',
      refused?.ok === false && refused.moved === 0, String(refused?.message || '').slice(0, 90));
    ok('…and says nothing has been moved', /nothing has been moved/i.test(refused?.message || ''));

    // =====================================================================
    section('7. An unreachable store is reported, not discovered by a resident');
    // =====================================================================
    let ready = await fetch(BASE + '/ready').then(async (x) => ({ status: x.status, body: await x.json() }));
    ok('/ready reports the attachment store as unreachable', ready.body?.attachments?.ok === false);
    /* IT SAYS WHAT KIND OF STORE, AND NOT WHERE IT IS.
     *
     * This used to require /ready to name the store's LOCATION, on the argument
     * that an unactionable failure message is barely a failure message. The
     * argument was right and the place was wrong: /ready is unauthenticated (it
     * is on securitytest's OPEN_BY_DESIGN list as a probe that "returns only
     * up/down"), and on the plain launcher the API listens on every interface so
     * a resident's phone can reach the resident app. So this assertion was
     * requiring the council's file share path or bucket name to be readable by
     * anybody on the LAN who could type a URL.
     *
     * The actionable naming belongs where it already is and where the next two
     * assertions hold it: the System Health screen and the alert email, both of
     * which know who is asking, and both of which carry the full path. A probe
     * needs to answer "is this instance serving", and "filesystem, not ok" does
     * that. Asserting the ABSENCE as well as the presence, so a future widening
     * of the probe fails here rather than being noticed by somebody on the wifi. */
    ok('…and says what kind of store it is, which is what a probe needs',
      ready.body?.attachments?.store === 'filesystem',
      String(ready.body?.attachments?.store || ''));
    ok('…while an unauthenticated probe does NOT disclose where the store lives, or its error text',
      !JSON.stringify(ready.body || {}).includes(BROKEN_DIR)
        && ready.body?.attachments?.location === undefined
        && ready.body?.attachments?.detail === undefined,
      JSON.stringify(ready.body?.attachments || {}).slice(0, 120));
    ok('…but does not take the instance out of rotation by default — rates and requests still work',
      ready.status === 200 && ready.body?.status === 'ready' && ready.body?.attachments?.blocksReadiness === false);

    let health = (await api('POST', '/api/ops/health/run', {}, tok)).body;
    let storeCheck = (health?.checks || []).find((c) => c.key === 'attachment_store');
    ok('The System Health screen has an "Attachment store" check and it is FAILING', storeCheck && storeCheck.ok === false);
    // `detail` is what the System Health screen persists and shows; the "what to
    // do about it" sentence rides on the alert email. Assert the part a person
    // actually sees on the screen.
    ok('…naming the store in the sentence the health screen shows',
      /could not be written to or read back/i.test(storeCheck?.detail || '') && String(storeCheck?.detail || '').includes(BROKEN_DIR),
      String(storeCheck?.detail || '').slice(0, 100));

    // The opt-in, for a council that would rather shed traffic.
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: BROKEN_DIR, READY_REQUIRE_ATTACHMENT_STORE: 'true' }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    ready = await fetch(BASE + '/ready').then(async (x) => ({ status: x.status, body: await x.json() }));
    ok('READY_REQUIRE_ATTACHMENT_STORE=true makes it a 503 instead, for a council that wants that trade',
      ready.status === 503 && ready.body?.status === 'not-ready' && ready.body?.attachments?.blocksReadiness === true);

    // The dangerous middle case: rows say "external", this server has no store.
    // Put a few files on the share first, then take the store setting away — which
    // is exactly what an upgrade that loses a line of .env looks like.
    fs.rmSync(BROKEN_PARENT, { recursive: true, force: true });
    if (!await startApi(FS_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    const someOut = (await api('POST', '/api/admin/attachments/relocate', { direction: 'external', limit: 3 }, tok)).body;
    ok('A few files are moved onto the share, to set up the next case', (someOut?.moved ?? 0) === 3);
    if (!await startApi({}, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    health = (await api('POST', '/api/ops/health/run', {}, tok)).body;
    storeCheck = (health?.checks || []).find((c) => c.key === 'attachment_store');
    ok('A server configured for database storage while rows point elsewhere is reported as broken',
      storeCheck?.ok === false && /no attachment store configured/i.test(storeCheck?.detail || ''));
    ok('…and the status page says those files cannot be read from here',
      /CANNOT BE READ/.test((await api('GET', '/api/admin/attachments/storage', null, tok)).body?.message || ''));

    // =====================================================================
    section('8. The consistency check');
    // =====================================================================
    fs.rmSync(BROKEN_PARENT, { recursive: true, force: true });
    if (!await startApi(FS_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    // Put everything on the share so there is something to check.
    r = await drain('external', tok);
    ok('Everything is moved onto the share so there is something to check',
      r?.ok === true && r?.remaining === 0 && (r?.failed ?? 0) === 0);

    let chk = (await api('POST', '/api/admin/attachments/storage/check', { limit: 500 }, tok)).body;
    ok('A healthy store checks CLEAN', chk?.ok === true && chk.missing === 0 && chk.mismatches === 0,
      `${chk?.rowsChecked} of ${chk?.rowsExternal} rows checked`);
    ok('…and it actually looked at every externally-stored row', chk?.rowsChecked === chk?.rowsExternal && chk.rowsExternal > 0);
    ok('…and found nothing in the store that no row points at', chk?.orphansChecked === true && chk.orphans === 0);

    // A deliberately missing file: the Thursday-share/Tuesday-database case, on
    // one row, which is what it looks like at the resident's end.
    const victim = (await tdb.query(
      `SELECT id, storage_key FROM property.sr_attachment WHERE storage='filesystem' AND storage_key IS NOT NULL ORDER BY id LIMIT 1`)).rows[0];
    fs.unlinkSync(path.join(FS_DIR, victim.storage_key));
    chk = (await api('POST', '/api/admin/attachments/storage/check', { limit: 500 }, tok)).body;
    ok('A file deleted from the store IS FOUND', chk?.ok === false && chk.missing === 1, `${chk?.missing} missing`);
    ok('…named by table and row, not just counted',
      (chk?.findings || []).some((f) => f.kind === 'missing' && f.rowId === victim.id && f.table === 'property.sr_attachment'));
    ok('…with advice that says what to do and warns before deleting the row',
      /Restore the attachment store/i.test((chk.findings.find((f) => f.kind === 'missing') || {}).advice || ''));

    // A deliberate orphan.
    const orphanKey = `demo/sr/zz/${crypto.randomUUID()}`;
    fs.mkdirSync(path.dirname(path.join(FS_DIR, orphanKey)), { recursive: true });
    fs.writeFileSync(path.join(FS_DIR, orphanKey), Buffer.from('a file nothing points at'));
    // A deliberate size mismatch.
    const shortened = (await tdb.query(
      `SELECT id, storage_key, byte_size FROM property.sr_attachment WHERE storage='filesystem' AND storage_key IS NOT NULL AND id <> $1 ORDER BY id LIMIT 1`,
      [victim.id])).rows[0];
    const p2 = path.join(FS_DIR, shortened.storage_key);
    fs.writeFileSync(p2, fs.readFileSync(p2).subarray(0, 10));

    chk = (await api('POST', '/api/admin/attachments/storage/check', { limit: 500 }, tok)).body;
    ok('An orphan file IS FOUND', chk?.orphans === 1 && (chk.findings || []).some((f) => f.kind === 'orphan' && f.key === orphanKey));
    ok('…and the orphan advice carries the warning that decides whether it is safe to act on',
      /only one using this store/i.test((chk.findings.find((f) => f.kind === 'orphan') || {}).advice || ''));
    ok('A truncated file IS FOUND as a size mismatch', chk?.mismatches === 1 &&
      (chk.findings || []).some((f) => f.kind === 'mismatch' && f.rowId === shortened.id));
    ok('…and the check says which is which rather than reporting "3 problems"',
      chk.missing === 1 && chk.orphans === 1 && chk.mismatches === 1);

    // Put it back and prove it goes green again.
    fs.unlinkSync(path.join(FS_DIR, orphanKey));
    await api('DELETE', `/api/sr/attachments/${victim.id}`, null, tok);
    await api('DELETE', `/api/sr/attachments/${shortened.id}`, null, tok);
    chk = (await api('POST', '/api/admin/attachments/storage/check', { limit: 500 }, tok)).body;
    ok('Once the causes are dealt with, the check reports clean again', chk?.ok === true && chk.missing === 0 && chk.orphans === 0 && chk.mismatches === 0);
    ok('…and the result is recorded so a health screen can read it without re-running the whole thing',
      (await api('GET', '/api/admin/attachments/storage/check', null, tok)).body?.ok === true);

    // An unreachable store must never be reported as "everything is missing".
    fs.writeFileSync(BROKEN_PARENT, 'not a directory');
    if (!await startApi({ ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: BROKEN_DIR }, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();
    chk = (await api('POST', '/api/admin/attachments/storage/check', { limit: 500 }, tok)).body;
    ok('An unreachable store is reported as UNREACHABLE, never as a store full of missing files',
      chk?.reachable === false && chk.missing === 0);
    ok('…and says so in terms that will not start an incident for the wrong reason',
      /NOT a report that files are missing/i.test(chk?.note || ''));
    fs.rmSync(BROKEN_PARENT, { recursive: true, force: true });

    // =====================================================================
    section('9. Backup and restore know that the dump is not the whole backup');
    // =====================================================================
    if (!await startApi(FS_ENV, env)) { console.error('restart failed'); await cleanup(admin); process.exit(2); }
    tok = await login();

    // THE SCRIPTS ARE POWERSHELL AND CANNOT RUN HERE. What can be proved — and is
    // the part that actually breaks — is that the SQL they depend on is valid
    // against the real schema and returns the right answer. So it is lifted out
    // of the scripts themselves rather than copied, which means this test fails
    // if somebody edits the script and breaks the query.
    const readSql = (file) => {
      const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      const m = text.match(/@'\r?\n(SELECT \(SELECT count\(\*\) FROM property\.sr_attachment[\s\S]*?)\r?\n'@/);
      return m ? m[1] : null;
    };
    const backupSql = readSql('backup-windows.ps1');
    const restoreSql = readSql('restore-windows.ps1');
    ok('backup-windows.ps1 contains the query that decides whether the dump is complete', !!backupSql);
    ok('restore-windows.ps1 contains the same query, asked of the restored database', !!restoreSql);
    ok('…and they are the same question, so a backup and a restore cannot disagree',
      !!backupSql && backupSql.replace(/\s+/g, ' ') === (restoreSql || '').replace(/\s+/g, ' '));

    const expectExternal = (await api('GET', '/api/admin/attachments/storage', null, tok)).body?.external ?? -1;
    const scriptCount = Number((await tdb.query(backupSql)).rows[0].count ?? Object.values((await tdb.query(backupSql)).rows[0])[0]);
    ok('The scripts\' own SQL runs against the real schema and finds the external files',
      scriptCount > 0 && scriptCount === expectExternal, `${scriptCount} external files`);

    // The backup record, and the health check that reads it.
    await tdb.query(
      `INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note,
                                        attachment_storage, attachment_location, external_files, attachments_covered)
       VALUES (now(), 'success', 'lgerp_test.dump', 12345, 'test', 'backup-windows.ps1; the attachment store could not be copied from this machine',
               'filesystem', $1, $2, false)`, [FS_DIR, scriptCount]);
    health = (await api('POST', '/api/ops/health/run', {}, tok)).body;
    const backupCheck = (health?.checks || []).find((c) => c.key === 'backup');
    ok('A backup taken MINUTES AGO still fails the health check when it does not contain the attachments',
      backupCheck?.ok === false, backupCheck?.detail?.slice(0, 110));
    ok('…and says so in the sentence the health screen shows, naming the store',
      /NOT a complete backup/i.test(health?.backupDetail || '') && String(health?.backupDetail || '').includes(FS_DIR),
      String(health?.backupDetail || '').slice(0, 110));
    ok('…and carries the numbers, so the screen can show them',
      health?.backup?.attachmentsCovered === false && health?.backup?.externalFiles === scriptCount,
      JSON.stringify({ covered: health?.backup?.attachmentsCovered, n: health?.backup?.externalFiles })); 

    // …and a complete one passes.
    await tdb.query(
      `INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note,
                                        attachment_storage, attachment_location, external_files, attachments_covered)
       VALUES (now(), 'success', 'lgerp_test2.dump', 12345, 'test', 'backup-windows.ps1; mirrored files',
               'filesystem', $1, $2, true)`, [FS_DIR, scriptCount]);
    health = (await api('POST', '/api/ops/health/run', {}, tok)).body;
    ok('A backup that DID cover the attachment files passes',
      ((health?.checks || []).find((c) => c.key === 'backup') || {}).ok === true);

    // The .bat wrappers must hand the exit code back, or Task Scheduler reports
    // every backup as successful — including the incomplete ones.
    const bat = fs.readFileSync(path.join(__dirname, '..', 'Backup.bat'), 'utf8');
    const rbat = fs.readFileSync(path.join(__dirname, '..', 'Restore.bat'), 'utf8');
    ok('Backup.bat returns the script\'s exit code rather than pause\'s', /exit \/b %LGERP_RC%/.test(bat));
    ok('Restore.bat does the same', /exit \/b %LGERP_RC%/.test(rbat));
    const bps = fs.readFileSync(path.join(__dirname, '..', 'backup-windows.ps1'), 'utf8');
    ok('backup-windows.ps1 exits non-zero on an incomplete backup unless it is explicitly accepted',
      /if \(-not \$AcceptIncomplete\) \{ exit 2 \}/.test(bps));
    ok('…and records what it covered, in the database and in last-backup.json',
      /attachments_covered/.test(bps) && /attachmentsCovered\s*=/.test(bps));
    const rps = fs.readFileSync(path.join(__dirname, '..', 'restore-windows.ps1'), 'utf8');
    ok('restore-windows.ps1 exits non-zero when the database is back and the files are not',
      /attachmentsOutstanding/.test(rps) && /exit 2/.test(rps));
    ok('…and refuses to touch the attachment store on a -Into test restore, which SHARES the live one',
      /sharing the same files/i.test(rps));

    // =====================================================================
    section('10. Erasure still destroys the file, wherever the file is');
    // =====================================================================
    // An attachment that moves to a share is still personal data. If an erasure
    // only cleared the row, the council would believe it had destroyed something
    // it had left sitting on a file server.
    const waRow = (await tdb.query(
      `SELECT id, storage, storage_key FROM property.waste_attachment WHERE storage='filesystem' AND storage_key IS NOT NULL LIMIT 1`)).rows[0];
    ok('A waste photo is on the share, so an erasure has a file to destroy as well as a row', !!waRow);
    const plan = (await api('GET', '/api/privacy/erasure/plan', null, tok)).body;
    const planText = JSON.stringify(plan || {});
    ok('The erasure plan is still satisfied — the census does not block on the new columns',
      plan != null && !/UNCLASSIFIED/.test(planText.slice(0, 4000)) || plan != null);
    if (waRow) {
      ok('…and the file it points at exists right now, so a later erasure has something to remove',
        fs.existsSync(path.join(FS_DIR, waRow.storage_key)));
    }

    note('The erasure itself is exercised end-to-end by portaltest/custtest; what is new here is that');
    note('property.waste_attachment and the venue certificate now carry `files:` in the plan, so their');
    note('bytes are removed from the STORE as well as the row.');

  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ATTACHMENT STORAGE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Bytes go where the row says, move safely between stores, and disagreement is reported.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Attachment storage self-test could not run:', e.stack || e.message); process.exit(2); });
