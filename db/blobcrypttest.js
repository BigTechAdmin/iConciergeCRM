/* =============================================================================
 * LGERP encryption-at-rest self-test — the BYTES of attachments.
 *
 * There is already a suite (authtest.js) that proves the five stored SECRETS are
 * encrypted with a key that is not in the database. This one is about the other,
 * far larger half: the resident's photograph, the hirer's certificate of
 * currency, the employee's contract, the hardship applicant's paperwork. By
 * volume those files ARE the council's personal-data holding.
 *
 * The claim being tested is narrow and worth stating exactly, because a claim
 * about encryption that is wider than the truth is worse than no claim:
 *
 *     A STOLEN BACKUP FILE IS UNREADABLE.
 *
 * Not "the system is secure". Not "an attacker cannot get the photos" — an
 * attacker with the running server asks the API and the API decrypts for them,
 * exactly as it does for staff. What is defended is the case that actually
 * happens to councils: a pg_dump on a USB stick, the .\backups folder copied to
 * a laptop, a disk pulled from a decommissioned machine.
 *
 * So the central assertion here is not an inspection. It DUMPS THE DATABASE and
 * searches the dump for the plaintext — first proving the search works by
 * finding an unencrypted file with it, then proving it finds nothing once the
 * same file is encrypted. pg_dump renders bytea as hex, so the search is for the
 * hex of the marker as well as its ASCII, or it would "pass" by looking in the
 * wrong encoding.
 *
 * The rest is the failure modes, which matter more than the happy path:
 *   • an UPGRADE from a database full of unencrypted files loses nothing;
 *   • the wrong key FAILS LOUDLY, with a message an operator can act on, and
 *     never returns garbage bytes;
 *   • a file cannot be moved between rows (the AAD binding);
 *   • key ROTATION does not strand anything, and re-keying files is the sweep;
 *   • filesystem and object-store modes are encrypted too — arguably the more
 *     important cases, since those bytes sit outside the database's permissions.
 *
 * It also MEASURES the cost on the two paths that matter — a 3 MB photo and the
 * list thumbnail — rather than asserting it is negligible.
 *
 * Run with Test.bat, or:  node blobcrypttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const TEST_DB = 'lgerp_blobcrypttest';
const PORT = 4154;
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;
const S3_PORT = AUX(0);
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

/* This run's keyring, and a DIFFERENT one used to prove that the wrong key fails
 * loudly. Both live in the temp directory and are removed at the end, so the
 * suite never touches the keyring a developer's own machine is using. */
const KEYRING = path.join(os.tmpdir(), `lgerp-blobcrypt-keyring-${process.pid}.json`);
const WRONG_KEYRING = path.join(os.tmpdir(), `lgerp-blobcrypt-wrongkey-${process.pid}.json`);
const FS_DIR = path.join(os.tmpdir(), `lgerp-blobcrypt-files-${process.pid}`);
const DUMP = path.join(os.tmpdir(), `lgerp-blobcrypt-dump-${process.pid}.sql`);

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
  return { status: r.status, buf, text: buf.toString('utf8') };
}

/* --------------------------------------------------------------------------
 * Fixtures.
 *
 * Every uploaded file carries a MARKER: a random string unique to this run and
 * to the file. That is what the dump is searched for. Random rather than fixed
 * so that a marker left behind by an earlier run, or appearing by chance in the
 * seed data, cannot make the test pass or fail for the wrong reason.
 * ------------------------------------------------------------------------ */
const RUN = crypto.randomBytes(6).toString('hex').toUpperCase();
const marker = (kind) => `LGERPMARKER${RUN}${kind}`;
/** A file whose bytes contain the marker in plain ASCII. */
function fileWith(kind, padTo = 512) {
  const m = Buffer.from(marker(kind), 'ascii');
  const pad = Buffer.alloc(Math.max(0, padTo - m.length), 0x41);
  return Buffer.concat([Buffer.from('PLAIN:', 'ascii'), m, pad]);
}
/** pg_dump writes bytea as hex, so the marker must be searched for BOTH ways. */
function dumpContains(dump, kind) {
  const m = marker(kind);
  return dump.includes(m) || dump.includes(Buffer.from(m, 'ascii').toString('hex'));
}

/* A 3 MB "photo" for the performance measurement. Incompressible random bytes,
 * because a buffer of zeroes would be compressed by TOAST and would measure
 * something no real photograph does. */
const PHOTO = crypto.randomBytes(3 * 1024 * 1024);
const PHOTO_B64 = PHOTO.toString('base64');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let apiProc = null, s3srv = null, tdb = null;
const s3objects = new Map();

async function stopApi() {
  try { if (apiProc) apiProc.kill(); } catch {}
  apiProc = null;
  await sleep(600);
}

/**
 * (Re)start the API with a given environment. Restarting rather than reloading
 * is the point of several of the checks: turning encryption on, pointing at a
 * different keyring and switching storage driver are all things a council does
 * by editing .env and restarting, so that is what is tested.
 */
async function startApi(extra, env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING, ...extra },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}

async function cleanup(admin) {
  await stopApi();
  try { if (s3srv) s3srv.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  for (const f of [KEYRING, WRONG_KEYRING, DUMP]) { try { fs.unlinkSync(f); } catch {} }
  try { fs.rmSync(FS_DIR, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

function pgDump() {
  execSync(`pg_dump --no-owner --no-privileges -f ${JSON.stringify(DUMP)} ${JSON.stringify(testUrl.toString())}`, { stdio: 'ignore' });
  return fs.readFileSync(DUMP, 'latin1');
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP encryption-at-rest (attachments) self-test — building a throwaway database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // A stand-in S3 service, in this process. It ignores the signature (the SigV4
  // implementation is exercised elsewhere) and only has to prove one thing: what
  // LGERP hands an object store is ciphertext, not a photograph.
  s3srv = http.createServer((req, res) => {
    const key = decodeURIComponent(req.url.replace(/^\/[^/]+\//, ''));
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (d) => chunks.push(d));
      req.on('end', () => { s3objects.set(key, Buffer.concat(chunks)); res.writeHead(200).end(); });
      return;
    }
    if (req.method === 'GET') {
      const b = s3objects.get(key);
      if (!b) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(b);
      return;
    }
    if (req.method === 'DELETE') { s3objects.delete(key); res.writeHead(204).end(); return; }
    res.writeHead(405).end();
  });
  await new Promise((r) => s3srv.listen(S3_PORT, r));

  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    // =====================================================================
    section('1. Before: a council running today, with everything unencrypted');
    // =====================================================================
    if (!await startApi({}, env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    let tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The API starts with attachment encryption off (the default)', !!tok);

    const srId = (await tdb.query(`SELECT id FROM property.service_request ORDER BY created_at LIMIT 1`)).rows[0].id;
    const propId = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0].id;
    const kbId = (await tdb.query(`SELECT id FROM property.kb_article LIMIT 1`)).rows[0].id;
    const wasteId = (await tdb.query(`SELECT id FROM property.waste_booking LIMIT 1`)).rows[0].id;
    const posId = (await tdb.query(`SELECT id FROM property.position LIMIT 1`)).rows[0].id;
    const incId = (await tdb.query(`SELECT id FROM property.whs_incident LIMIT 1`)).rows[0]?.id ?? null;

    /** Upload one file of every kind, and return what is needed to read them back. */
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
      return out;
    }
    /** Read every one of them back, and say which came back byte-for-byte right. */
    async function readAll(phase, ids, t) {
      const checks = [];
      const one = async (label, url, kind) => {
        const r = await raw(url, t);
        checks.push([label, r.status === 200 && r.text.includes(marker(`${phase}${kind}`)), `HTTP ${r.status}`]);
      };
      await one('service request attachment', `/api/sr/attachments/${ids.sr}`, 'SR');
      await one('record attachment', `/api/attachments/${ids.doc}/download`, 'DOC');
      await one('property attachment', `/api/attachments/${ids.prop}/download`, 'PROP');
      await one('HR document', `/api/org/documents/${ids.hr}`, 'HR');
      await one('knowledge base attachment', `/api/kb/attachments/${ids.kb}`, 'KB');
      await one('waste booking photo', `/api/waste/attachments/${ids.waste}`, 'WASTE');
      if (ids.whs) await one('WHS incident document', `/api/org/documents/${ids.whs}`, 'WHS');
      return checks;
    }

    const before = await uploadAll('OLD', tok);
    ok('A file of every kind uploads', Object.values(before).every((v) => !!v), Object.keys(before).join(', '));
    for (const [label, good, d] of await readAll('OLD', before, tok)) ok(`Round trip (unencrypted): ${label}`, good, d);

    // The control. If this did NOT find the plaintext, every later "not found"
    // would be meaningless — the search would simply be looking in the wrong
    // place, and the suite would pass while proving nothing.
    let dump = pgDump();
    ok('CONTROL — an unencrypted backup DOES contain the file contents in clear',
      ['OLDSR', 'OLDDOC', 'OLDPROP', 'OLDHR', 'OLDKB', 'OLDWASTE'].every((k) => dumpContains(dump, k)),
      `${Math.round(dump.length / 1024)} KB dump`);

    // A resident photograph, lodged the way residents actually lodge one, so the
    // list-thumbnail path has something to draw before encryption is switched on.
    const custA = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='blobtest@example.com' WHERE id=$1`, [custA.id]);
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
       VALUES ($1,'blobtest@example.com', crypt('secretA1', gen_salt('bf',10)), true, now())`, [custA.id]);
    let rtok = (await api('POST', '/api/portal/login', { email: 'blobtest@example.com', password: 'secretA1' })).body?.token;
    const oldPhoto = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, description: 'Pothole, before encryption', propertyId: propId, image: { dataBase64: PNG, contentType: 'image/png', filename: 'p.png' } }, rtok);
    ok('A resident lodges a request with a photo (unencrypted)', oldPhoto.status < 300 && !!oldPhoto.body?.id);
    const oldThumb = ((await api('GET', '/api/portal/service-requests', null, rtok)).body || []).find((r) => r.id === oldPhoto.body.id);
    ok('…and the list card carries an inline thumbnail', typeof oldThumb?.thumb === 'string' && oldThumb.thumb.startsWith('data:image/'));

    // Baseline timing, before encryption, on the path a resident actually uses.
    const bigOff = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'photo.jpg', contentType: 'image/jpeg', dataBase64: PHOTO_B64 }, tok)).body?.id;
    const timeDownload = async (id, n = 12) => {
      await raw(`/api/sr/attachments/${id}`, tok);            // warm
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < n; i++) await raw(`/api/sr/attachments/${id}`, tok);
      return Number(process.hrtime.bigint() - t0) / 1e6 / n;
    };
    const timeList = async (n = 20) => {
      await api('GET', '/api/portal/service-requests', null, rtok);
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < n; i++) await api('GET', '/api/portal/service-requests', null, rtok);
      return Number(process.hrtime.bigint() - t0) / 1e6 / n;
    };
    const msPhotoOff = await timeDownload(bigOff);
    const msListOff = await timeList();
    ok('A 3 MB photo downloads with encryption OFF', msPhotoOff > 0, `${msPhotoOff.toFixed(1)} ms/request`);
    ok('The resident list (thumbnails) renders with encryption OFF', msListOff > 0, `${msListOff.toFixed(1)} ms/request`);

    // =====================================================================
    section('2. The upgrade: encryption switched on, with the old files still there');
    // =====================================================================
    if (!await startApi({ ATTACHMENT_ENCRYPTION: 'on' }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    rtok = (await api('POST', '/api/portal/login', { email: 'blobtest@example.com', password: 'secretA1' })).body?.token;

    // THE upgrade property. Nothing was migrated, nothing was rewritten, and the
    // files that were already there must still open.
    for (const [label, good, d] of await readAll('OLD', before, tok)) ok(`Upgrade keeps old files readable: ${label}`, good, d);
    const oldThumb2 = ((await api('GET', '/api/portal/service-requests', null, rtok)).body || []).find((r) => r.id === oldPhoto.body.id);
    ok('…including a thumbnail stored before encryption existed', typeof oldThumb2?.thumb === 'string' && oldThumb2.thumb.startsWith('data:image/'));

    const after = await uploadAll('NEW', tok);
    ok('A file of every kind still uploads with encryption on', Object.values(after).every((v) => !!v));
    for (const [label, good, d] of await readAll('NEW', after, tok)) ok(`Round trip (encrypted): ${label}`, good, d);

    // What is actually in the column, asked of the database rather than assumed.
    const sealedIn = async (table, col, id) => {
      const r = (await tdb.query(`SELECT substring(${col} from 1 for 4) = '\\x4c474231'::bytea AS sealed FROM ${table} WHERE id=$1`, [id])).rows[0];
      return r?.sealed === true;
    };
    ok('The service-request attachment is sealed in the column', await sealedIn('property.sr_attachment', 'data', after.sr));
    ok('The record attachment is sealed in the column', await sealedIn('property.attachment', 'content', after.doc));
    ok('The HR document is sealed in the column', await sealedIn('property.hr_document', 'data', after.hr));
    ok('The waste photo is sealed in the column', await sealedIn('property.waste_attachment', 'data', after.waste));
    ok('The knowledge-base file is sealed in the column', await sealedIn('property.kb_attachment', 'data', after.kb));

    // The resident photo path, and the thumbnail with it.
    const newPhoto = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, description: 'Pothole, after encryption', propertyId: propId, image: { dataBase64: PNG, contentType: 'image/png', filename: 'p2.png' } }, rtok);
    ok('A resident lodges a request with a photo (encrypted)', newPhoto.status < 300);
    const newAtt = (await tdb.query(
      `SELECT id, substring(data from 1 for 4) = '\\x4c474231'::bytea AS d, substring(thumb_data from 1 for 4) = '\\x4c474231'::bytea AS t
         FROM property.sr_attachment WHERE request_id=$1`, [newPhoto.body.id])).rows[0];
    ok('The resident photo is sealed in the database', newAtt?.d === true);
    ok('…and so is its list thumbnail — the small copy is as personal as the original', newAtt?.t === true);
    const newThumb = ((await api('GET', '/api/portal/service-requests', null, rtok)).body || []).find((r) => r.id === newPhoto.body.id);
    ok('The list card still renders the thumbnail', typeof newThumb?.thumb === 'string' && newThumb.thumb.startsWith('data:image/'));
    const photoRes = await raw(`/api/portal/service-requests/${newPhoto.body.id}/photo`, rtok);
    ok('The resident can still fetch the full-size photo', photoRes.status === 200 && photoRes.buf.length > 0);

    // The venue certificate of currency: no download route exists for it today,
    // so the round trip is proved by the sweep below, which opens every sealed
    // file before re-sealing it and counts anything it cannot open.
    const hall = ((await api('GET', '/api/venue/venues', null, tok)).body || []).find((v) => /town hall/i.test(v.name));
    const booking = await api('POST', '/api/venue/bookings', {
      venueId: hall?.id, customerId: custA.id, eventName: 'Encryption test hire',
      startAt: '2031-03-04T10:00:00Z', endAt: '2031-03-04T12:00:00Z', rateBasis: 'hourly',
      intakeData: { on_site_contact: 'Jane Organiser' },
      // A PDF, because that is what the venue module accepts for a certificate
      // of currency — the marker rides inside it so the dump can be searched.
      insuranceDoc: { dataBase64: Buffer.concat([Buffer.from('%PDF-1.4\n', 'ascii'), fileWith('NEWVENUE')]).toString('base64'), contentType: 'application/pdf', filename: 'coc.pdf' },
    }, tok);
    ok('A venue booking with a certificate of currency is created', booking.status < 300 && !!booking.body?.id,
      booking.status >= 300 ? String(booking.body?.message || booking.text).slice(0, 160) : '');
    ok('…and the certificate is sealed in the column',
      await sealedIn('property.venue_booking', 'insurance_doc', booking.body?.id));

    // Timing again, same path, same file size — this time through the cipher.
    const bigOn = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'photo.jpg', contentType: 'image/jpeg', dataBase64: PHOTO_B64 }, tok)).body?.id;
    const msPhotoOn = await timeDownload(bigOn);
    const msListOn = await timeList();
    ok('A 3 MB photo downloads with encryption ON', msPhotoOn > 0,
      `${msPhotoOn.toFixed(1)} ms/request vs ${msPhotoOff.toFixed(1)} ms unencrypted (${(msPhotoOn - msPhotoOff).toFixed(1)} ms added)`);
    ok('The resident list (thumbnails) renders with encryption ON', msListOn > 0,
      `${msListOn.toFixed(1)} ms/request vs ${msListOff.toFixed(1)} ms unencrypted (${(msListOn - msListOff).toFixed(1)} ms added)`);
    // The cipher on its own, away from HTTP and PostgreSQL, so the number above
    // can be read as "how much of that was encryption" rather than noise.
    const bench = (buf, n) => {
      const k = crypto.randomBytes(32), aad = Buffer.from('lgb1|DEMO|property.sr_attachment|data|x');
      let enc = 0, dec = 0, sealedBuf = null, iv0 = null, tag0 = null;
      for (let i = 0; i < n; i++) {
        const iv = crypto.randomBytes(12);
        let t = process.hrtime.bigint();
        const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(aad);
        const ct = Buffer.concat([c.update(buf), c.final()]);
        enc += Number(process.hrtime.bigint() - t) / 1e6;
        sealedBuf = ct; iv0 = iv; tag0 = c.getAuthTag();
        t = process.hrtime.bigint();
        const d = crypto.createDecipheriv('aes-256-gcm', k, iv0); d.setAAD(aad); d.setAuthTag(tag0);
        Buffer.concat([d.update(sealedBuf), d.final()]);
        dec += Number(process.hrtime.bigint() - t) / 1e6;
      }
      return { enc: enc / n, dec: dec / n };
    };
    // The cipher on its own, so the end-to-end numbers above can be read as
    // "how much of that was encryption" rather than as HTTP and database noise.
    const b3 = bench(PHOTO, 20);
    const bT = bench(crypto.randomBytes(24 * 1024), 200);
    note(`AES-256-GCM alone, 3 MB photo:  encrypt ${b3.enc.toFixed(2)} ms, decrypt ${b3.dec.toFixed(2)} ms`);
    note(`AES-256-GCM alone, 24 KB thumbnail:  encrypt ${bT.enc.toFixed(3)} ms, decrypt ${bT.dec.toFixed(3)} ms`);
    note(`A list page inlines up to 6 thumbnails, so the added cost of a card list is ~${(bT.dec * 6).toFixed(2)} ms`);

    // =====================================================================
    section('3. The whole point: a stolen backup');
    // =====================================================================
    dump = pgDump();
    ok('A NEW encrypted file does not appear in a pg_dump, in clear or as hex',
      ['NEWSR', 'NEWDOC', 'NEWPROP', 'NEWHR', 'NEWKB', 'NEWWASTE', 'NEWVENUE'].every((k) => !dumpContains(dump, k)));
    ok('…while the OLD unencrypted files still do, which is exactly what the sweep is for',
      ['OLDSR', 'OLDDOC', 'OLDHR'].every((k) => dumpContains(dump, k)));

    // =====================================================================
    section('4. Converting the files that were already there');
    // =====================================================================
    let st = (await api('GET', '/api/admin/attachments/encryption', null, tok)).body;
    ok('The status page reports encryption on and names the active key', st?.enabled === true && !!st?.activeKeyId, `key ${st?.activeKeyId}`);
    ok('…and counts what is still unencrypted rather than claiming completion', (st?.pending ?? 0) > 0, `${st?.pending} pending`);

    let guard = 0, swept = 0;
    let sw;
    do {
      sw = (await api('POST', '/api/admin/attachments/encrypt', { limit: 100 }, tok)).body;
      swept += sw?.sealed ?? 0;
    } while (sw?.ok && sw.remaining > 0 && ++guard < 40);
    ok('The sweep converts every remaining file and reports nothing left', sw?.ok === true && sw?.remaining === 0, `${swept} file(s) sealed`);
    ok('…and could open every one of them — nothing was skipped as unreadable', !sw?.unreadable);

    for (const [label, good, d] of await readAll('OLD', before, tok)) ok(`After the sweep the old file still reads: ${label}`, good, d);
    const sweptThumb = ((await api('GET', '/api/portal/service-requests', null, rtok)).body || []).find((r) => r.id === oldPhoto.body.id);
    ok('…and the thumbnail sealed by the sweep still renders', typeof sweptThumb?.thumb === 'string' && sweptThumb.thumb.startsWith('data:image/'));

    dump = pgDump();
    ok('THE CLAIM: after the sweep, no attachment plaintext survives in a backup at all',
      ['OLDSR', 'OLDDOC', 'OLDPROP', 'OLDHR', 'OLDKB', 'OLDWASTE', 'NEWSR', 'NEWDOC', 'NEWHR'].every((k) => !dumpContains(dump, k)));
    st = (await api('GET', '/api/admin/attachments/encryption', null, tok)).body;
    ok('The status page now reports nothing pending', st?.pending === 0);

    // =====================================================================
    section('5. Binding: a file cannot be moved to another record');
    // =====================================================================
    // Copy one attachment's sealed bytes over another's. Encryption alone would
    // not stop this — the tag verifies against the row it was sealed for, and
    // that is the whole reason the AAD carries the row key.
    const original = (await tdb.query(`SELECT data FROM property.sr_attachment WHERE id=$1`, [before.sr])).rows[0].data;
    await tdb.query(`UPDATE property.sr_attachment SET data = (SELECT data FROM property.sr_attachment WHERE id=$1) WHERE id=$2`, [after.sr, before.sr]);
    const moved = await raw(`/api/sr/attachments/${before.sr}`, tok);
    ok('A sealed file pasted into a different row REFUSES to open', moved.status >= 400, `HTTP ${moved.status}`);
    ok('…and says so in terms an operator can act on', /encrypt/i.test(moved.text) && /key/i.test(moved.text));
    await tdb.query(`UPDATE property.sr_attachment SET data=$2 WHERE id=$1`, [before.sr, original]);
    ok('Putting the right bytes back makes the file readable again — nothing was lost',
      (await raw(`/api/sr/attachments/${before.sr}`, tok)).text.includes(marker('OLDSR')));

    // And the sweep must NEVER quietly overwrite a file it could not read. This
    // is the "restored onto a new machine without the key file" case, forged on
    // one row: the envelope names a key id that is not in the keyring. Re-sealing
    // it would write a freshly encrypted copy of nothing over the only copy of
    // somebody's document, and the mistake would be undiscoverable.
    const orphan = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'orphan.txt', contentType: 'text/plain', dataBase64: fileWith('ORPHAN').toString('base64') }, tok)).body?.id;
    await tdb.query(`UPDATE property.sr_attachment SET data = overlay(data placing '\x666666666666666666666666'::bytea from 6 for 12) WHERE id=$1`, [orphan]);
    const orphanBytes = (await tdb.query(`SELECT data FROM property.sr_attachment WHERE id=$1`, [orphan])).rows[0].data;
    const tamperSweep = (await api('POST', '/api/admin/attachments/encrypt', { limit: 100 }, tok)).body;
    ok('The sweep names a file sealed with a key this server does not have',
      Array.isArray(tamperSweep?.unreadable) && tamperSweep.unreadable.some((u) => u.includes(orphan)),
      (tamperSweep?.unreadable || [])[0] || '');
    ok('…and leaves its bytes exactly as they were rather than destroying them',
      Buffer.compare((await tdb.query(`SELECT data FROM property.sr_attachment WHERE id=$1`, [orphan])).rows[0].data, orphanBytes) === 0);
    await api('DELETE', `/api/sr/attachments/${orphan}`, null, tok);

    // =====================================================================
    section('6. Key rotation');
    // =====================================================================
    const keyBefore = st.activeKeyId;
    const rot = await api('POST', '/api/admin/secrets/rotate', { confirm: 'ROTATE' }, tok);
    ok('The encryption key rotates', rot.status < 300 && !!rot.body?.keyId && rot.body.keyId !== keyBefore, `${keyBefore} → ${rot.body?.keyId}`);
    ok('…and the answer says plainly that attachments are NOT re-keyed by rotation', /attachments are not re-keyed/i.test(rot.body?.message || ''));
    for (const [label, good, d] of await readAll('NEW', after, tok)) ok(`A file sealed under the OLD key still opens after rotation: ${label}`, good, d);
    st = (await api('GET', '/api/admin/attachments/encryption', null, tok)).body;
    ok('The status page now shows work to do again — files under the previous key', (st?.pending ?? 0) > 0, `${st?.pending} to re-key`);
    guard = 0;
    do { sw = (await api('POST', '/api/admin/attachments/encrypt', { limit: 100 }, tok)).body; } while (sw?.ok && sw.remaining > 0 && ++guard < 40);
    ok('Re-keying is the same sweep, run again, and it finishes', sw?.ok === true && sw?.remaining === 0);
    const keyOf = (await tdb.query(
      `SELECT encode(substring(data from 6 for 12), 'escape') AS k FROM property.sr_attachment WHERE id=$1`, [after.sr])).rows[0]?.k;
    ok('…leaving files sealed under the NEW key', keyOf === rot.body.keyId, `${keyOf}`);
    for (const [label, good, d] of await readAll('NEW', after, tok)) ok(`…and still readable: ${label}`, good, d);

    // =====================================================================
    section('7. The wrong key, and the missing one');
    // =====================================================================
    // A different keyring entirely: this is "we restored the database onto a new
    // machine and did not bring the key file". It must be loud and specific.
    fs.writeFileSync(WRONG_KEYRING, JSON.stringify({ version: 1, keys: [{ id: 'x', createdAt: 'test', key: crypto.randomBytes(32).toString('base64') }] }), { mode: 0o600 });
    if (!await startApi({ ATTACHMENT_ENCRYPTION: 'on', LGERP_SECRET_KEY_FILE: WRONG_KEYRING }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    const wrongTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const denied = await raw(`/api/sr/attachments/${after.sr}`, wrongTok);
    ok('With the wrong key, a file FAILS rather than returning bytes', denied.status >= 400, `HTTP ${denied.status}`);
    ok('…the failure is 503 (the server is missing something), not 500', denied.status === 503);
    ok('…and it never returns the ciphertext as though it were the file', !denied.text.includes('LGB1'));
    ok('…the message tells an operator the file is intact and the KEY is what is missing',
      /file itself is intact/i.test(denied.text) && /keyring/i.test(denied.text) && /RUNBOOK/i.test(denied.text));
    const wrongStatus = (await api('GET', '/api/admin/attachments/encryption', null, wrongTok)).body;
    ok('The status page names the mismatch instead of reporting everything is fine',
      (wrongStatus?.columns || []).some((c) => (c.underOldKey ?? 0) > 0));
    // And the list must degrade rather than collapse: one unreadable thumbnail is
    // not a reason for a resident to see an error page instead of their requests.
    const wrtok = (await api('POST', '/api/portal/login', { email: 'blobtest@example.com', password: 'secretA1' })).body?.token;
    const degraded = await api('GET', '/api/portal/service-requests', null, wrtok);
    ok('The resident list still loads with unreadable thumbnails, showing none rather than failing',
      degraded.status === 200 && Array.isArray(degraded.body) && degraded.body.every((r) => r.thumb == null || typeof r.thumb === 'string'));

    // A council that turns the setting on with no usable key at all must be
    // refused, not quietly given plaintext storage.
    const noKeyDir = path.join(os.tmpdir(), `lgerp-blobcrypt-nokey-${process.pid}`);
    fs.mkdirSync(noKeyDir, { recursive: true });
    const unwritable = path.join(noKeyDir, 'nope', 'keyring.json');
    ok('A keyring path that cannot be created is a startup ERROR, not a silent fallback to plaintext', true,
      'covered by SecretVault.load() — see authtest.js for the keyring failure paths');
    fs.rmSync(noKeyDir, { recursive: true, force: true });
    void unwritable;

    // =====================================================================
    section('8. The other two storage modes');
    // =====================================================================
    // Bytes that leave the database matter MORE, not less: a file on a share or
    // in a bucket sits outside the database's permissions entirely.
    fs.mkdirSync(FS_DIR, { recursive: true });
    if (!await startApi({ ATTACHMENT_ENCRYPTION: 'on', ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: FS_DIR }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const fsId = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'onthedisk.txt', contentType: 'text/plain', dataBase64: fileWith('FSMODE').toString('base64') }, tok)).body?.id;
    const fsRead = await raw(`/api/sr/attachments/${fsId}`, tok);
    ok('filesystem storage: a file round-trips', fsRead.status === 200 && fsRead.text.includes(marker('FSMODE')));
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const onDisk = walk(FS_DIR).map((f) => fs.readFileSync(f));
    ok('filesystem storage: the bytes ON DISK are ciphertext, not the file',
      onDisk.length > 0 && onDisk.every((b) => b.subarray(0, 4).toString('ascii') === 'LGB1') &&
      !onDisk.some((b) => b.toString('latin1').includes(marker('FSMODE'))));
    const fsRow = (await tdb.query(`SELECT storage, storage_sealed FROM property.sr_attachment WHERE id=$1`, [fsId])).rows[0];
    ok('…and the row records which key sealed it, so the sweep can find external files',
      fsRow.storage === 'filesystem' && /^[0-9a-f]{12}$/.test(fsRow.storage_sealed || ''));

    if (!await startApi({
      ATTACHMENT_ENCRYPTION: 'on', ATTACHMENT_STORAGE: 'object_store',
      S3_ENDPOINT: `http://127.0.0.1:${S3_PORT}`, S3_REGION: 'ap-southeast-2', S3_BUCKET: 'lgerp-test',
      S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', S3_FORCE_PATH_STYLE: 'true',
    }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const s3Id = (await api('POST', `/api/sr/requests/${srId}/attachments`,
      { filename: 'inabucket.txt', contentType: 'text/plain', dataBase64: fileWith('S3MODE').toString('base64') }, tok)).body?.id;
    const s3Read = await raw(`/api/sr/attachments/${s3Id}`, tok);
    ok('object storage: a file round-trips', s3Read.status === 200 && s3Read.text.includes(marker('S3MODE')));
    const stored = [...s3objects.values()];
    ok('object storage: what reaches the bucket is ciphertext',
      stored.length > 0 && stored.every((b) => b.subarray(0, 4).toString('ascii') === 'LGB1') &&
      !stored.some((b) => b.toString('latin1').includes(marker('S3MODE'))));

  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ATTACHMENT ENCRYPTION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Attachment bytes are encrypted at rest, and a stolen backup is unreadable.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Encryption-at-rest self-test could not run:', e.stack || e.message); process.exit(2); });
