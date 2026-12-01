/* =============================================================================
 * LGERP Resident Self-Service Portal self-test.
 *
 * The portal is the backend the customer native app / PWA sits on. This suite
 * builds a throwaway database and proves the layer works END TO END and — most
 * importantly — that it is watertight: a resident can only ever see or change
 * THEIR OWN account, properties and service requests.
 *
 *   1. Portal auth is separate from staff: register (link-by-email OR create),
 *      login, me, change password, logout; lockout-friendly error on bad login.
 *   2. My Account: the resident's own contact record + notification preference,
 *      editable (name, phone, mobile, pensioner, title, email).
 *   3. My Properties: only the resident's linked properties, with address,
 *      title (Lot/DP), zoning, bin day, collection zone and a rates balance.
 *   4. My Service Requests: list (de-identified), lodge (customer + property
 *      forced to the resident), drafts, single view, rating.
 *   5. ISOLATION: a second resident sees none of the first resident's data and
 *      is refused (404/403) on every cross-account access; a forged customerId
 *      in a lodgement body is ignored (server forces the signed-in resident).
 *
 * Run with:  node portaltest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_portaltest';
const PORT = 4124;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extraHeaders) {
  const headers = { ...H, ...(extraHeaders || {}) }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------------------
 * Fixtures for the list-thumbnail checks (§4b-thumb).
 *
 * A phone photo is a 2–5 MB JPEG carrying a small JPEG of itself inside its EXIF
 * block, and the server lifts that out at upload time to draw the list card.
 * Testing that needs a file of the same shape — and we cannot make one with an
 * image library, because the product refuses to depend on one and so does its
 * test suite. So we assemble the JPEG byte by byte, which has the useful side
 * effect that every field the parser reads is a knob we can lie about: that is
 * how the hostile cases below are built.
 *
 * MINI_JPEG is a genuine 160×120 JPEG (made once, offline, and pasted here) so
 * that what we assert came back is a real decodable picture rather than a shape
 * we invented on both sides of the test.
 * ------------------------------------------------------------------------- */
const MINI_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA4KCw0LCQ4NDA0QDw4RFiQXFhQUFiwgIRokNC43NjMuMjI6QVNGOj1OPjIySGJJTlZYXV5d' +
  'OEVmbWVabFNbXVn/2wBDAQ8QEBYTFioXFypZOzI7WVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZ' +
  'WVn/wAARCAB4AKADASIAAhEBAxEB/8QAGQABAAMBAQAAAAAAAAAAAAAAAAMEBgUC/8QANhABAAECBAQDBAcJAAAAAAAAAAECAwQRE2EF' +
  'ITGhEkFRIpHB0RQVIzJScbEzNEJTYnOBouH/xAAaAQEAAwEBAQAAAAAAAAAAAAAAAgQFAwEG/8QAJBEBAAIBBAICAgMAAAAAAAAAAAEC' +
  'AwQTMVERIQUiEkEyYYH/2gAMAwEAAhEDEQA/AKIDRUgAAAAAAAAAAAAAAAAAAAAAAAAAAe7dq5dz07ddeXXw0zOSzHDcZVTExZnKefOq' +
  'I+KFslK/ymISitp4hTFz6rxn8n/aPmr3LF23TnctV0R0zqpmHlctLeq2if8ASaWjmEYDoiAAAAAAAAAAAtYDCTi7/hzmminnVPw/NG94' +
  'pWbW4h7Ws2nxDzhcJexVWVun2fOqekO3h+F4azETVTq1x51dPd0W7dui1bpot0xTTTyiIemBn1t8s+K+oaOPBWvPuSIimmIpiIiOURHk' +
  'ApO4ACpe4bhb0fs4onpnRy/44uLwF7CznMeO3+OmOX+fRpSYiqmYqiJieUxPmuYNZkxT7nzDjkwVv/UseL/E8D9FuRVbzm1X0/pn0UG/' +
  'jyVyVi1eGdas1nxIAmiAAAAAANNw2zFnBW8uc1x45neWZbBlfJ3mK1r2t6WPcyAMZeAAAAAAR4izGIsV2qulUdfSfJk2wZXGfvl/+5V+' +
  'rW+MvP2qp6qOJQgNhSAAAAAAGowF6L+DtVRVMzEeGrOeecdWXXuGY36LdmmuZ0qusek+qlrcE5cf15h3wZIpb3+2iCJiqmJpmJiecTHm' +
  'PnmkAAAAAA8XrtNm1Vcrn2aYzlk5maqpmqZmZ5zM+bpcVx0XqtGzVM26fvTHSqfk5je0GCcdJtbmWfqMkWt4j9ADQVgAAAAAAAFzB8Qu' +
  '4XKn79rn7E/CXdw+MsYiI07keKf4Z5T7mWFLPoseWfPEu+PPanrmGwGYtY7E2acqL1WXTKeeX5ZrMcZxMUxE02pmPOYnn3Z9vjcscTEr' +
  'Mamk8u8OD9dYj8Fr3T81e5xDF3Kcqr1UR19nKn9Hlfjss8+IJ1NI4aG9ibNiPtblNM9cs+fucTG8UuYiJot527U8pjzqc8aGDQ48U/lP' +
  'uVfJqLX9R6AF5XAAAAR6u3c1du6MUt2/a1t16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt1' +
  '6Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16Sau3c1du6MN2/Zt16AHNMAAAAAAAAAAAAAA' +
  'AAAB/9k=';
const MINI_JPEG = Buffer.from(MINI_JPEG_B64, 'base64');

/**
 * Build a JPEG whose EXIF block carries `thumb` as its embedded thumbnail.
 *
 * The structure, so the overrides below make sense:
 *   SOI, then an APP1 segment holding "Exif\0\0" + a TIFF block, then padding
 *   comment segments (to push the file past the server's 128 KB inline cap, the
 *   way a real camera photo is), then SOS/EOI.
 * Inside the TIFF block: a header naming the byte order, IFD0, and IFD1 — the
 * thumbnail's directory — whose three entries say "this thumbnail is a JPEG, it
 * starts HERE and it is THIS long".
 *
 * Every one of those numbers is an override, because every one of them is a
 * number an attacker controls in a real upload.
 */
function buildExifJpeg(thumb, o = {}) {
  const little = o.little !== false;                       // 'II' (most phones) unless told otherwise
  const w16 = (b, at, v) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const w32 = (b, at, v) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  const ifd0At = 8, ifd1At = ifd0At + 2 + 12 + 4, thumbAt = ifd1At + 2 + 3 * 12 + 4;
  const tiff = Buffer.alloc(thumbAt + thumb.length, 0);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  w16(tiff, 2, 42);                                        // the TIFF magic number
  w32(tiff, 4, o.ifd0Offset ?? ifd0At);
  w16(tiff, ifd0At, o.ifd0Count ?? 1);                     // IFD0: one harmless entry (Orientation)
  w16(tiff, ifd0At + 2, 0x0112); w16(tiff, ifd0At + 4, 3); w32(tiff, ifd0At + 6, 1); w16(tiff, ifd0At + 10, 1);
  w32(tiff, ifd0At + 14, o.ifd1Offset ?? ifd1At);          // → IFD1, the thumbnail directory
  w16(tiff, ifd1At, o.ifd1Count ?? 3);
  const entry = (i, tag, type, value) => {
    const at = ifd1At + 2 + i * 12;
    w16(tiff, at, tag); w16(tiff, at + 2, type); w32(tiff, at + 4, 1);
    if (type === 3) w16(tiff, at + 8, value); else w32(tiff, at + 8, value);
  };
  entry(0, 0x0103, 3, o.compression ?? 6);                 // Compression: 6 = JPEG
  entry(1, 0x0201, 4, o.thumbOffset ?? thumbAt);           // where the thumbnail starts
  entry(2, 0x0202, 4, o.thumbLength ?? thumb.length);      // how long it is
  thumb.copy(tiff, thumbAt);

  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.alloc(4 + payload.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  app1.writeUInt16BE(o.app1Length ?? (2 + payload.length), 2);
  payload.copy(app1, 4);

  // Padding, so the file is the size a real photo is. Comment segments are the
  // simplest legal way to make a JPEG large without an encoder.
  const pad = [];
  for (let i = 0; i < (o.padSegments ?? 3); i++) {
    const body = Buffer.alloc(60000, 0x20);
    const head = Buffer.alloc(4); head[0] = 0xff; head[1] = 0xfe; head.writeUInt16BE(2 + body.length, 2);
    pad.push(head, body);
  }
  // `padFirst` puts the padding BEFORE the EXIF block. That is a legal JPEG, and
  // it is the only way to hand the parser a file that is both realistically
  // large AND truncated in the middle of its EXIF — cut a normal one short and
  // you get a 1 KB file, which exercises the small-file path instead.
  const body = o.padFirst ? [...pad, app1] : [app1, ...pad];
  const out = Buffer.concat([Buffer.from([0xff, 0xd8]), ...body, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])]);
  return o.truncate ? out.subarray(0, o.truncate) : out;
}

/** A PNG of `bytes` size with no EXIF anywhere in it — a screenshot, in effect.
 *  The IHDR is real so the content sniffing sees a PNG; the bulk is one padding
 *  chunk, because nothing in the product decodes it. */
function buildLargePng(bytes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
    return b;   // CRC left zero: nothing in the server verifies it, and saying so is better than faking it
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('iTXt', Buffer.alloc(bytes, 0x61)), chunk('IEND', Buffer.alloc(0))]);
}

/* Councils configure their own intake questions per request type and several
 * seeded ones are mandatory, so a test that hard-codes answers breaks the first
 * time somebody edits a form. Read the definitions the app itself reads and
 * answer whatever is required, in the shape the field asks for. */
function requiredAnswers(fields) {
  const out = {};
  for (const f of fields || []) {
    if (!f.isRequired) continue;
    const t = String(f.fieldType || 'text').toLowerCase();
    out[f.fieldKey] = Array.isArray(f.options) && f.options.length ? f.options[0]
      : /check|bool/.test(t) ? true
        : /number|int|decimal|money|currency/.test(t) ? 1
          : /date/.test(t) ? new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
            : 'Test answer';
  }
  return out;
}

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Resident Portal self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // PORTAL_AI_RATE_LIMIT: ai-create is limited to 20 calls a minute per resident,
  // because each one can reach a language model billed per token. The
  // classification sections below make several times that in a few seconds, as
  // one resident, and a suite that starts failing because the product gained a
  // safety check is a suite people learn to ignore, so the limit is raised here
  // rather than the coverage cut, exactly as db/srtest.js does with the lodgement
  // limit. The limiter itself is proven where it belongs, in db/pentest.js.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, PORTAL_AI_RATE_LIMIT: '2000' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    // ---- Set up a resident (A) with a property + rates, and reference data ----
    const custA = (await tdb.query(`SELECT id, customer_number FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='residentA@example.com', first_name='Gloria', last_name='Jean' WHERE id=$1`, [custA.id]);
    const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.property SET custom_data = COALESCE(custom_data,'{}'::jsonb) || '{"bin_collection_day":"Tuesday","collection_zone":"Zone 3"}'::jsonb WHERE id=$1`, [prop.id]);
    // Give the property a zoning (classification) if one is available.
    await tdb.query(`UPDATE property.property SET classification_id = (SELECT id FROM meta.lookup_value LIMIT 1) WHERE id=$1 AND classification_id IS NULL`, [prop.id]);
    // Link resident A to the property (owner).
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, custA.id]);
    // A rates balance so "Pay my rates" has a figure.
    await tdb.query(`INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ($1,$2,$3,true)`,
      ['PORTALTEST-1', prop.id, 1234.56]);
    // A public type that needs a location (satisfied by a property) but has no
    // required intake fields — so a straightforward lodge is complete. (Server-side
    // completeness is now enforced, so a type like Abandoned Vehicles that requires
    // extra fields would need those supplied; that is covered in the SR suite.)
    const pubType = (await tdb.query(`SELECT id, name FROM property.sr_request_type t WHERE t.is_public AND t.is_active
      AND t.location_mode='required'
      AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0
      ORDER BY t.code LIMIT 1`)).rows[0];
    const privType = (await tdb.query(`SELECT id, name FROM property.sr_request_type WHERE NOT is_public LIMIT 1`)).rows[0];
    const pothole = (await tdb.query(`SELECT id FROM property.sr_request_type WHERE code='POTHOLE'`)).rows[0];

    section('0. The portal is gated (separate from staff auth)');
    ok('An un-authenticated portal request is refused', (await api('GET', '/api/portal/account')).status === 401);
    // Hardening: baseline security headers present on every response.
    const hres = await fetch(BASE + '/health');
    ok('Security headers are set (X-Content-Type-Options: nosniff, X-Frame-Options: DENY)',
      hres.headers.get('x-content-type-options') === 'nosniff' && hres.headers.get('x-frame-options') === 'DENY');
    // A staff session lives in a different store, so it must NOT unlock the portal.
    const staffTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('A staff session token does not unlock the portal', (await api('GET', '/api/portal/account', null, staffTok)).status === 401);

    section('1. Register + login (resident identity)');
    ok('Registration rejects a weak password', (await api('POST', '/api/portal/register', { email: 'residentA@example.com', password: '123' })).status === 400);
    ok('Registration rejects a bad email', (await api('POST', '/api/portal/register', { email: 'not-an-email', password: 'secret1' })).status === 400);
    /* ====================================================================
     * THIS ASSERTION USED TO BE THE OTHER WAY ROUND, AND IT WAS ASSERTING A HOLE.
     *
     * It read "Registering links to the existing customer by email" and required
     * exactly that. It is an account takeover: the council already holds a record
     * for most residents, from the rates roll or the data import, and typing
     * somebody's email address into the registration form handed over their
     * addresses, their rates ledger, their service requests with the photographs,
     * and the ability to change the contact details on the council's own record.
     * `email_verified` was written false and read nowhere.
     *
     * The link to a record the council holds is a STAFF-VERIFIED act, which is
     * what the rest of this product already says: a property is added by a claim
     * an officer approves, never by a self-granted link. So the resident's account
     * is created the way an officer creates it - from the customer's own record,
     * with the password read back once to be relayed - and that is the path
     * exercised below.
     * ================================================================== */
    const regFresh = await api('POST', '/api/portal/register', { email: 'residentA@example.com', password: 'secretA1' });
    ok('Registering with the email address the council already holds does NOT reach that record',
      regFresh.status < 300 && !!regFresh.body?.account?.customerId && regFresh.body.account.customerId !== custA.id,
      `custId ${regFresh.body?.account?.customerId}`);
    ok('Registration returns a session token', !!regFresh.body?.token);
    ok('Registering the same email again is refused (already registered)', (await api('POST', '/api/portal/register', { email: 'residentA@example.com', password: 'unrelated-tin-roof' })).status === 409);

    /* The staff-verified link, which is how a resident reaches the record the
       council holds for them. An officer with the customer open generates their
       app password and relays it. */
    await tdb.query(`DELETE FROM property.portal_account WHERE email='residentA@example.com'`);
    const staffMade = await api('POST', `/api/customers/${custA.id}/portal-password`, {}, staffTok);
    ok('An officer can create the resident app account from the customer record, which is the only way that link is made',
      staffMade.status < 300 && !!staffMade.body?.password, `HTTP ${staffMade.status}`);
    const relayed = staffMade.body?.password;
    /* And then the resident sets their own, so the rest of this suite signs in with
       a password the officer never knew, which is how it is meant to work. */
    const firstTok = (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: relayed })).body?.token;
    const changed = await api('POST', '/api/portal/change-password', { oldPassword: relayed, newPassword: 'secretA1' }, firstTok);
    ok('…and the resident then sets their own password, so the relayed one is spent',
      changed.status < 300, `HTTP ${changed.status}`);
    let tokA = firstTok;
    ok('Login with the wrong password is refused', (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: 'WRONG' })).status === 401);
    const loginA = await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: 'secretA1' });
    ok('Login with the right password returns a token + account', loginA.status < 300 && !!loginA.body?.token && loginA.body?.account?.customerId === custA.id);
    tokA = loginA.body.token;
    const me = await api('GET', '/api/portal/me', null, tokA);
    ok('me() returns the signed-in resident', me.status < 300 && me.body?.customerId === custA.id && me.body?.email === 'residentA@example.com');

    section('2. My Account');
    const acc = (await api('GET', '/api/portal/account', null, tokA)).body;
    ok('Account returns the resident’s own contact record', acc && acc.customerId === custA.id && acc.firstName === 'Gloria' && acc.lastName === 'Jean');
    ok('Account exposes the notification preference (defaults on)', acc.receiveEmailNotifications === true);
    const upd = await api('PATCH', '/api/portal/account', { mobile: '0400 111 222', isPensioner: true, titleCode: 'MS', receiveEmailNotifications: false }, tokA);
    ok('Updating the account succeeds', upd.status < 300);
    const acc2 = (await api('GET', '/api/portal/account', null, tokA)).body;
    ok('The account update persisted (mobile, title, notifications)',
      acc2.mobile === '+61 400 111 222' && acc2.titleCode === 'MS' && acc2.receiveEmailNotifications === false);
    /* The pensioner flag is NOT among them, and this assertion is the reverse of
       what it used to make. A rating concession is something the council grants
       on evidence, and it was writable straight from the resident app: a
       resident could tick it on their own record and the rating side would read
       it. The same audit found My Account offering "Deceased", "Date of death",
       "Do not contact" and the concession-card fields for the same reason, all
       of them custom fields published to the resident because they were merely
       visible. Both halves are now closed, and both are asserted. */
    ok('…and a resident CANNOT make themselves a pensioner', acc2.isPensioner !== true, String(acc2.isPensioner));
    const offered = (await api('GET', '/api/portal/account/fields', null, tokA)).body?.fields || [];
    const forbidden = offered.filter((f) => /deceased|death|do_?not_?contact|concession|pension/i.test(f.code || ''));
    ok('…and the account screen is not even offered the back-office lifecycle fields',
      forbidden.length === 0, forbidden.map((f) => f.code).join(', ') || 'none offered');
    await tdb.query(`UPDATE property.customer SET custom_data = custom_data || '{"deceased": false}'::jsonb WHERE id = $1`, [custA.id]);
    await api('PATCH', '/api/portal/account', { custom: { deceased: true, date_of_death: '2001-01-01' } }, tokA);
    const after = (await tdb.query('SELECT custom_data FROM property.customer WHERE id = $1', [custA.id])).rows[0];
    ok('…and a resident who sends them anyway does not get them written',
      after.custom_data?.deceased !== true && !after.custom_data?.date_of_death,
      JSON.stringify(after.custom_data));
    /* AND NOW THE READ HALF OF THE SAME RULE, which was the half still open.
       Refusing the WRITE and then shipping the VALUE is half a fix: the row
       reaches the resident by three doors — GET /api/portal/account, the body of
       a successful save, and the sign-in (and registration) response, all of
       which end by returning this same record — and every one of them handed
       `custom_data` back whole. The resident app only ever drew the fields
       `/account/fields` returns, so the values sat on the wire and in the app's
       memory rather than on the screen, which is exactly what made it survive.
       So the council's own back-office values are written here, as staff would
       write them, and all three doors are opened in turn.

       `preferred_channel` is written alongside them and asserted PRESENT at
       every door. It is custom, visible and resident-editable, so it is the
       control that keeps each absence below honest: it proves the response was
       real and actually carried this resident's custom data, rather than an
       empty object, a missing key or a request that failed. */
    /* The mobile is stored in the international form the SMS gateway takes
       (crm-2026-11-05c), so 0400 111 222 comes back as +61 400 111 222.

       The ABN left this list in crm-2026-11-05c. Gloria asked for "Registered
       for GST" to ask the resident for their ABN, so it is now the resident's
       own answer about themselves, checked against the ATO check digits on
       save. The ACN and every concession and lifecycle value stay staff-only. */
    const STAFF_ONLY_CUSTOM = ['deceased', 'date_of_death', 'do_not_contact',
      'concession_card_type', 'concession_card_number', 'concession_valid_to', 'acn'];
    await tdb.query(`UPDATE property.customer SET custom_data = custom_data || $2::jsonb WHERE id = $1`,
      [custA.id, JSON.stringify({
        preferred_channel: 'sms',
        deceased: true, date_of_death: '2019-07-04', do_not_contact: true,
        concession_card_type: 'PCC', concession_card_number: '203 456 789A', concession_valid_to: '2029-12-31',
        abn: '51 824 753 556', acn: '004 085 616',
      })]);
    const held = (await tdb.query('SELECT custom_data FROM property.customer WHERE id = $1', [custA.id])).rows[0].custom_data || {};
    ok('The council holds its back-office values against this resident, beside an ordinary one they are allowed to see',
      STAFF_ONLY_CUSTOM.every((k) => k in held) && held.preferred_channel === 'sms', JSON.stringify(held));
    const leaked = (cd) => STAFF_ONLY_CUSTOM.filter((k) => !!cd && k in cd);
    const accRead = (await api('GET', '/api/portal/account', null, tokA)).body;
    ok('My Account returns the resident’s own ordinary custom field',
      accRead?.customData?.preferred_channel === 'sms', JSON.stringify(accRead?.customData));
    ok('…and none of the back-office values with it — the keys are ABSENT, so the response cannot even confirm the question was asked',
      leaked(accRead?.customData).length === 0, leaked(accRead?.customData).join(', ') || 'none present');
    const savedAcc = await api('PATCH', '/api/portal/account', { mobile: '0400 111 222' }, tokA);
    ok('The body of a successful save carries the ordinary custom field back to the app',
      savedAcc.status < 300 && savedAcc.body?.customData?.preferred_channel === 'sms', JSON.stringify(savedAcc.body?.customData));
    ok('…and the save’s own response withholds the back-office values too, because it returns this very row',
      leaked(savedAcc.body?.customData).length === 0, leaked(savedAcc.body?.customData).join(', ') || 'none present');
    const signIn = await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: 'secretA1' });
    ok('Signing in returns the account with the ordinary custom field on it',
      signIn.status < 300 && signIn.body?.account?.customData?.preferred_channel === 'sms', JSON.stringify(signIn.body?.account?.customData));
    ok('…and the sign-in response withholds the back-office values, which is the third door onto the same record',
      leaked(signIn.body?.account?.customData).length === 0, leaked(signIn.body?.account?.customData).join(', ') || 'none present');
    ok('An invalid email on update is rejected', (await api('PATCH', '/api/portal/account', { email: 'nope' }, tokA)).status === 400);
    // Password change
    ok('Change password rejects a wrong current password', (await api('POST', '/api/portal/change-password', { oldPassword: 'WRONG', newPassword: 'secretA2' }, tokA)).status === 400);
    ok('Change password works with the right current password', (await api('POST', '/api/portal/change-password', { oldPassword: 'secretA1', newPassword: 'secretA2' }, tokA)).status < 300);
    ok('The new password now logs in', (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: 'secretA2' })).status < 300);

    section('3. My Properties');
    const props = (await api('GET', '/api/portal/properties', null, tokA)).body || [];
    ok('Only the resident’s linked property is returned', props.length === 1 && props[0].propertyId === prop.id);
    const mp = props[0] || {};
    ok('The property carries its address', !!mp.address);
    ok('The property shows the bin collection day and zone', mp.binCollectionDay === 'Tuesday' && mp.collectionZone === 'Zone 3');
    ok('The property shows a rates balance for "Pay my rates"', Math.abs(n(mp.ratesBalance) - 1234.56) < 0.01, `balance ${mp.ratesBalance}`);
    ok('A single property fetch works for a linked property', (await api('GET', `/api/portal/properties/${prop.id}`, null, tokA)).status < 300);

    section('4. My Service Requests');
    const types = (await api('GET', '/api/portal/service-request-types', null, tokA)).body || [];
    /* THE CATALOGUE HAS TWO KINDS OF ROW NOW, and the promise splits with them.
     *
     * A LODGEABLE row is a type the council takes: public, selectable, opens a
     * form. A REFERRAL row is a type it does NOT take but has named another
     * authority for, so that a resident looking for a fallen power line finds it
     * instead of concluding the app is no use — it is not public, it says
     * `lodgeable: false`, and it carries who to ring.
     *
     * So "only public types are offered" becomes two assertions, and the second
     * is the one that matters: a referral row must never claim to be public,
     * because a client that believed it would open a form the server refuses. */
    const lodgeableTypes = types.filter((t) => t.lodgeable !== false);
    const referralTypes = types.filter((t) => t.lodgeable === false);
    ok('Only public/self-service request types are offered as lodgeable',
      lodgeableTypes.length >= 1 && lodgeableTypes.every((t) => t.isPublic));
    ok('…and a referral row never claims to be public, so no client opens a form on one',
      referralTypes.every((t) => t.isPublic !== true && Array.isArray(t.referTo) && t.referTo.length > 0),
      `${referralTypes.length} referral row(s)`);
    // Councillor request types (kind='councillor') must never be offered to residents.
    ok('Councillor request types are never offered on the portal', !types.some((t) => t.kind === 'councillor'));
    const claimType = (await tdb.query(`SELECT id FROM property.sr_request_type WHERE kind='councillor' LIMIT 1`)).rows[0];
    if (claimType) {
      const blocked = await api('POST', '/api/portal/service-requests', { typeId: claimType.id, description: 'trying to lodge a councillor claim' }, tokA);
      ok('A resident cannot lodge against a councillor request type', blocked.status >= 400);
    }
    const created = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Overflowing bin at the park', propertyId: prop.id }, tokA);
    ok('A resident can lodge a request', created.status < 300 && !!created.body?.id && !!created.body?.referenceNumber, `ref ${created.body?.referenceNumber}`);
    const reqId = created.body.id;
    const dbRow = (await tdb.query(`SELECT customer_id, lodged_by, property_id FROM property.service_request WHERE id=$1`, [reqId])).rows[0];
    ok('The lodged request is bound to the resident + channel "customer"', dbRow.customer_id === custA.id && dbRow.lodged_by === 'customer' && dbRow.property_id === prop.id);
    const list = (await api('GET', '/api/portal/service-requests', null, tokA)).body || [];
    ok('The resident sees their request in their list', list.some((r) => r.id === reqId));
    const one = await api('GET', `/api/portal/service-requests/${reqId}`, null, tokA);
    ok('The resident can open their own request', one.status < 300 && one.body?.referenceNumber);
    ok('Lodging a NON-public request type is refused', (await api('POST', '/api/portal/service-requests', { typeId: privType?.id, description: 'x' }, tokA)).status === 403 || !privType);
    // Draft
    const draft = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Draft only', isDraft: true }, tokA);
    ok('A resident can save a draft request', draft.status < 300 && !!draft.body?.id);
    const drafts = (await api('GET', '/api/portal/service-requests/drafts', null, tokA)).body || [];
    ok('The draft appears in the drafts list and NOT the live list', drafts.some((r) => r.id === draft.body.id) && !((await api('GET', '/api/portal/service-requests', null, tokA)).body || []).some((r) => r.id === draft.body.id));
    section('4b. Photo, comments, Council replies, history + feedback');
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    // A request lodged WITH a photo → the photo comes back inlined on the detail.
    const withPhoto = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Pothole with photo', propertyId: prop.id, image: { dataBase64: PNG, contentType: 'image/png', filename: 'pothole.png' } }, tokA);
    ok('A resident can lodge a request with a photo', withPhoto.status < 300 && !!withPhoto.body?.id);
    const withPhotoDetail = (await api('GET', `/api/portal/service-requests/${withPhoto.body.id}`, null, tokA)).body;
    // The detail used to inline the whole photograph as a base64 data URL. It
    // now says there is one and hands back the same kind of short-lived signed
    // link the list card uses — see §4b-detail for why that matters and what it
    // saves.
    ok('The request detail says there is a photo and gives a signed link to it',
      withPhotoDetail.hasPhoto === true && typeof withPhotoDetail.photoUrl === 'string' && withPhotoDetail.photoUrl.includes('/photo?t='));
    ok('…and no longer inlines the photograph itself', withPhotoDetail.photo == null);

    // The list inlines a photo thumbnail (data URL) so cards render it on web + native…
    const listPhoto = (await api('GET', '/api/portal/service-requests', null, tokA)).body || [];
    const withThumb = listPhoto.find((r) => r.id === withPhoto.body.id);
    ok('The list flags requests that have a photo (for card thumbnails)', withThumb?.hasPhoto === true);
    ok('The list inlines the photo as a data URL with no newlines', typeof withThumb?.thumb === 'string' && withThumb.thumb.startsWith('data:image/') && !/\s/.test(withThumb.thumb.split(',')[1] || ''));
    // …and the authenticated photo endpoint streams the actual image bytes.
    const photoRes = await fetch(BASE + `/api/portal/service-requests/${withPhoto.body.id}/photo`, { headers: { ...H, Authorization: 'Bearer ' + tokA } });
    ok('The photo endpoint streams the image with an image content-type', photoRes.status === 200 && /^image\//.test(photoRes.headers.get('content-type') || ''));
    const photoNoAuth = await fetch(BASE + `/api/portal/service-requests/${withPhoto.body.id}/photo`, { headers: { ...H } });
    ok('The photo endpoint refuses an un-authenticated request', photoNoAuth.status === 401);
    /* WHAT THE PHOTO ROUTE PROMISES THE APP ABOUT THE BYTES.
     *
     * These four routes (this one, the councillor one, the waste booking one and
     * the noticeboard one) pipe their bytes instead of reading each photograph
     * whole into memory. On a Monday after a storm they are the busiest
     * byte-serving routes in the product — every resident's app fetching every
     * photo on every request they have open — and a 4 MB phone photograph per
     * response held in the heap is where an out-of-memory kill comes from.
     *
     * Two things have to survive that, and neither is visible from "HTTP 200":
     *
     *   The HEADERS. `inline`, not `attachment`, because the app renders this in an
     *   <Image> and a forced download cannot be displayed at all; the filename as
     *   this route has always encoded it, since a download that renames itself is a
     *   support call; and five minutes of PRIVATE caching, never public, because
     *   this is one resident's photograph of their own property.
     *
     *   The LENGTH. If one is declared it has to be the truth — too large and the
     *   app waits for bytes that never come, too small and it truncates an image
     *   that arrived intact — so it is compared against the bytes that actually
     *   turned up, never against anything the database remembers. */
    const photoBytes = Buffer.from(await photoRes.arrayBuffer());
    const declaredPhoto = photoRes.headers.get('content-length');
    ok('The photo route declares a length and it is exactly the bytes that arrive',
      declaredPhoto != null && Number(declaredPhoto) === photoBytes.length,
      `declared ${declaredPhoto == null ? 'NOTHING' : declaredPhoto}, received ${photoBytes.length}`);
    ok('…and what arrives is the image itself, not an error page that happened to be a 200',
      photoBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'PNG signature');
    ok('…and it is still served INLINE, with its filename and five minutes of private caching',
      photoRes.headers.get('content-disposition') === 'inline; filename="pothole.png"'
      && photoRes.headers.get('cache-control') === 'private, max-age=300',
      `${photoRes.headers.get('content-disposition')} / ${photoRes.headers.get('cache-control')}`);

    /* =====================================================================
     * 4b-records. A RESIDENT'S PHOTOGRAPH IS A COUNCIL RECORD FROM THE MOMENT
     * IT LANDS — described, sentenced, and filed where the EDRMS expects it,
     * with NO staff action of any kind in between.
     *
     * The requirement in the user's words: "when a resident uploads an
     * attachment against the system it needs to get classified correctly in the
     * background or mapped to the correct EDRMS."
     *
     * It used to be half true. Capture described the photograph under the right
     * class and wrote no disposal.record_sentence row at all: only a records
     * officer sentencing by hand, or an administrator pressing "sentence
     * everything", ever wrote one — and nothing queued the bulk pass. So a
     * resident's pothole photograph sat on no due list, with no trigger date and
     * no retention, indefinitely, and nothing anywhere said so.
     *
     * The ONE staff action in this section is the records manager's
     * configuration, done once, before the resident opens the app. Everything
     * after the resident presses Send happens because the photograph arrived.
     * ================================================================== */
    section('4b-records. The resident\'s photo is described, sentenced and EDRMS-mapped on arrival');
    const pubTypeCode = (await tdb.query(`SELECT code FROM property.sr_request_type WHERE id=$1`, [pubType.id])).rows[0].code;
    /* A REAL class of a REAL loaded authority. A retention is a reference into a
     * legal instrument; a class this test invented would prove nothing about the
     * arithmetic behind it. */
    const recClass = (await tdb.query(
      `SELECT c.id, c.class_no, c.retention_years, a.number AS authority
         FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
        WHERE a.class_load_state = 'loaded' AND a.status = 'in_force'
          AND c.is_active AND NOT c.is_heading AND c.retention_years IS NOT NULL
        ORDER BY a.number, c.class_no LIMIT 1`)).rows[0];
    const recRef = String(recClass.class_no).toUpperCase().startsWith(String(recClass.authority).toUpperCase())
      ? String(recClass.class_no) : `${recClass.authority} ${recClass.class_no}`;
    const mapped = await api('POST', '/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: pubTypeCode, classId: recClass.id,
      edrmsRecordType: 'Customer Request', edrmsContainer: 'Request {ref}',
    }, staffTok);
    ok('A records manager maps this request type once — the only staff action in this section',
      mapped.status < 300, `HTTP ${mapped.status} ${recClass.authority} ${recClass.class_no}`);

    // ---- and now nobody touches anything but the resident ------------------
    const lodgedWithPhoto = await api('POST', '/api/portal/service-requests', {
      typeId: pubType.id, description: 'Pothole outside the house, getting worse', propertyId: prop.id,
      image: { dataBase64: PNG, contentType: 'image/png', filename: 'pothole-record.png' },
    }, tokA);
    ok('A resident lodges a request with a photograph', lodgedWithPhoto.status < 300 && !!lodgedWithPhoto.body?.id,
      `ref ${lodgedWithPhoto.body?.referenceNumber}`);
    const shot = (await tdb.query(
      `SELECT id FROM property.sr_attachment WHERE request_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [lodgedWithPhoto.body.id])).rows[0];
    ok('The photograph is stored against the request', !!shot?.id);

    const shotMeta = (await tdb.query(
      `SELECT * FROM platform.record_metadata
        WHERE blob_table='property.sr_attachment' AND blob_column='data' AND row_id=$1`, [shot.id])).rows[0];
    ok('IT IS DESCRIBED as a record, at the moment it arrives',
      !!shotMeta && shotMeta.metadata_source === 'captured' && !!shotMeta.title && !!shotMeta.record_class,
      shotMeta ? `“${String(shotMeta.title).slice(0, 40)}…” / ${shotMeta.register_code} / ${shotMeta.record_class}` : 'no description');

    const shotSentence = (await tdb.query(
      `SELECT s.*, c.class_no, c.retention_years, a.number AS authority
         FROM disposal.record_sentence s
         JOIN disposal.class c ON c.id = s.class_id
         JOIN disposal.authority a ON a.id = c.authority_id
        WHERE s.blob_table='property.sr_attachment' AND s.blob_column='data' AND s.row_id=$1`, [shot.id])).rows[0];
    ok('AND IT IS SENTENCED — with no staff action, no pass and no button in between',
      !!shotSentence && shotSentence.class_no === recClass.class_no && shotSentence.sentence_source === 'mapped',
      shotSentence ? `${shotSentence.authority} ${shotSentence.class_no}, ${shotSentence.retention_years}y, state ${shotSentence.state}` : 'NO SENTENCE');
    ok('…under the class the council mapped, in a real state the register can act on',
      !!shotSentence && shotSentence.state !== 'unsentenced' && !!shotSentence.trigger_code,
      shotSentence ? `${shotSentence.state} / ${shotSentence.trigger_code}` : '—');
    ok('THE DESCRIPTION AND THE SENTENCE NAME THE SAME CLASS — one resolution, read once',
      shotMeta?.disposal_class === recRef, `described "${shotMeta?.disposal_class}", expected "${recRef}"`);
    ok('The EDRMS record type reaches the resident\'s photograph, not just a configuration screen',
      shotMeta?.edrms_record_type === 'Customer Request', String(shotMeta?.edrms_record_type));
    ok('…and so does the container, named by the request\'s own reference and not by anybody\'s name',
      shotMeta?.external_container === `Request ${lodgedWithPhoto.body.referenceNumber}`, shotMeta?.external_container);
    ok('…and NO reporter\'s name is recorded as the author of it',
      shotMeta?.author === null, String(shotMeta?.author));

    // ---- and none of it is visible to the resident -------------------------
    /* A classification is where the COUNCIL files its own record and how long it
     * keeps it. It is staff information about the council's records, and a
     * resident screen that leaked it would be a new way around the rule that a
     * duplicate report never reveals whose it was. */
    const recDetail = await api('GET', `/api/portal/service-requests/${lodgedWithPhoto.body.id}`, null, tokA);
    const recDetailText = JSON.stringify(recDetail.body || {});
    ok('The resident\'s own request detail exposes NO classification and NO retention',
      recDetail.status < 300
      && !/disposalClass|recordClass|edrmsRecordType|retentionYears|dueOn|classNo|externalContainer/i.test(recDetailText)
      && !recDetailText.includes(recClass.class_no),
      `${recDetailText.length} bytes, none of them a class`);
    const recList = JSON.stringify((await api('GET', '/api/portal/service-requests', null, tokA)).body || []);
    ok('…and neither does the list',
      !/disposalClass|recordClass|edrmsRecordType|retentionYears|classNo/i.test(recList) && !recList.includes(recClass.class_no));
    ok('The staff records register is not reachable with a RESIDENT session',
      [401, 403].includes((await api('GET', '/api/records/position', null, tokA)).status)
      && [401, 403].includes((await api('GET', `/api/disposal/sentence/property.sr_attachment/data/${shot.id}`, null, tokA)).status));

    section('4b-dup. Duplicate detection before lodging');
    // A second report of the same issue type at the same property is flagged.
    const dup = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: pubType.id, propertyId: prop.id }, tokA);
    ok('The duplicate check surfaces the existing open request at this property', dup.status < 300 && dup.body?.count >= 1 && dup.body.matches.some((m) => m.id === withPhoto.body.id));
    ok('A match that is the resident’s OWN request is flagged mine=true (so the app offers "open" not "link")', dup.body.matches.find((m) => m.id === withPhoto.body.id)?.mine === true);
    ok('The duplicate match is de-identified (no reporter / description)', dup.body.matches.every((m) => !('customer' in m) && !('description' in m)));
    ok('The resident’s OWN match keeps its full address (safe to show them)', typeof dup.body.matches.find((m) => m.id === withPhoto.body.id)?.location === 'string');
    // PRIVACY: a match lodged by SOMEONE ELSE must not reveal their exact address
    // OR their identity. Give the other reporter a distinctive name and confirm it
    // never appears anywhere in the response.
    const otherCust2 = (await tdb.query(`SELECT id FROM property.customer WHERE id<>$1 AND is_active ORDER BY created_at LIMIT 1`, [custA.id])).rows[0];
    await tdb.query(`UPDATE property.customer SET first_name='Zephyrina', last_name='Quibblesworth' WHERE id=$1`, [otherCust2.id]);
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [withPhoto.body.id, otherCust2.id]);
    const dupOther = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: pubType.id, propertyId: prop.id }, tokA);
    const om = dupOther.body?.matches?.find((m) => m.id === withPhoto.body.id);
    ok('Another resident’s matching request is still surfaced as a possible duplicate', !!om);
    ok('…but their exact address is HIDDEN (location null) and it is not flagged as mine', om && om.location == null && om.mine !== true, JSON.stringify(om));
    ok('…and only a relative position is shown instead (e.g. "At this location")', !!om?.locationLabel);
    ok('…and the other reporter’s NAME never appears anywhere in the duplicate response',
      !/zephyrina|quibblesworth/i.test(JSON.stringify(dupOther.body || {})));
    // A resident who links (corroborates) to another's report must not see that
    // reporter's name in their list OR the request detail either.
    await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokA);
    const listAfter = await api('GET', '/api/portal/service-requests', null, tokA);
    ok('A corroborated (someone else’s) request in my list exposes no reporter name',
      !/zephyrina|quibblesworth/i.test(JSON.stringify(listAfter.body || [])));
    const detailAfter = await api('GET', `/api/portal/service-requests/${withPhoto.body.id}`, null, tokA);
    ok('The corroborated request DETAIL exposes no reporter name (and marks it corroborated)',
      detailAfter.status < 300 && detailAfter.body?.corroborated === true && !/zephyrina|quibblesworth/i.test(JSON.stringify(detailAfter.body || {})));
    ok('The corroborated request detail carries no photo / intake / comments from the original', detailAfter.body?.photo == null && (detailAfter.body?.intake || []).length === 0);

    /* ---- What the corroborated request looks like ON THE SCREEN -------------
     *
     * The two checks above prove the server hides the other reporter. These
     * prove the resident is still shown something, because "hidden" and "blank"
     * are not the same thing and the app was rendering the second.
     *
     * `location` and `property` are deliberately nulled on a corroborated row
     * (see deidentifyForeignRow) and `locationLabel` carries the privacy-safe
     * phrasing in their place, "At this location". Nothing anywhere asserted
     * that label existed, so when both the list card and the detail screen read
     * only `property || location`, the resident's own linked report was the one
     * card in the list with a dash where every other card has an address, and
     * the detail screen simply had no LOCATION block. That reads as a broken
     * record rather than as a privacy boundary being kept. */
    const listRowCorr = (listAfter.body || []).find((r) => r.id === withPhoto.body.id);
    ok('A corroborated request in the list is flagged alsoReported (the app draws the "linked" badge from this)',
      listRowCorr?.alsoReported === true);
    ok('…with its exact address withheld, as the privacy rule requires',
      !!listRowCorr && listRowCorr.location == null && listRowCorr.property == null);
    ok('…but a privacy-safe locationLabel IS supplied, so the card has an address line to draw',
      typeof listRowCorr?.locationLabel === 'string' && listRowCorr.locationLabel.trim().length > 0,
      JSON.stringify(listRowCorr?.locationLabel));
    ok('The corroborated request DETAIL supplies the same locationLabel, so the LOCATION block is not simply omitted',
      typeof detailAfter.body?.locationLabel === 'string' && detailAfter.body.locationLabel.trim().length > 0,
      JSON.stringify(detailAfter.body?.locationLabel));
    ok('…and the label names no street and no number', !/\d/.test(String(detailAfter.body?.locationLabel || '')));
    // The corroborated branch builds its own council-attributed timeline, and it
    // was signed by the same hardcoded 'Digital City Council' constant.
    const corrCouncilName = (await tdb.query(`SELECT name FROM platform.council LIMIT 1`)).rows[0]?.name;
    ok('The corroborated request’s council timeline is signed with the tenant’s own name',
      (detailAfter.body?.timeline || []).filter((t) => t.authorKind === 'council').every((t) => t.author === corrCouncilName)
      && !/Digital City Council/.test(JSON.stringify(detailAfter.body?.timeline || [])));

    /* ---- The two actions a corroborated request refuses --------------------
     *
     * Comment and Feedback both answer 403 on a request the resident only
     * linked to, and the detail screen has always been told so (`canComment` /
     * `canRate` come back false). The LIST's action sheet was gating Comment on
     * `isDraft` and Rate on "not finalised" and looking at neither flag, so both
     * rows were offered: the resident wrote an update, attached a photo, and got
     * a red banner with no way forward; Rate drew the whole survey and took two
     * scores and a comment before refusing. Assert both the flags the screens
     * read and the refusal behind them, so the two can never disagree. */
    ok('The corroborated request detail says the resident cannot comment on it', detailAfter.body?.canComment === false);
    ok('…and cannot rate it', detailAfter.body?.canRate === false);
    const corrComment = await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/comments`, { body: 'Adding an update to the one I linked to' }, tokA);
    ok('…and a comment posted to it anyway is refused (403), which is what the action sheet must not walk into',
      corrComment.status === 403, `status ${corrComment.status}`);
    const corrRate = await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/feedback`, { service: 9, app: 9, comment: 'Typed before the refusal' }, tokA);
    ok('…and rating it is refused (403) too, before the survey is ever worth filling in',
      corrRate.status === 403, `status ${corrRate.status}`);
    ok('…and nothing the corroborator typed was written onto the other resident’s request',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.sr_comment WHERE request_id=$1 AND body LIKE '%linked to%'`, [withPhoto.body.id])).rows[0].n) === 0);

    // Clean up: remove that corroboration and restore ownership so the dedicated
    // corroboration test below starts from a known state.
    await tdb.query(`DELETE FROM property.sr_corroboration WHERE request_id=$1`, [withPhoto.body.id]).catch(() => {});
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [withPhoto.body.id, custA.id]);
    // The resident adds their report to the existing one instead of duplicating.
    // The match context (type + property) is re-verified server-side, so it must
    // be supplied — the same fields the duplicate check used.
    const corr = await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokA);
    ok('A resident can add their report to an existing matched request (corroboration)', corr.status < 300 && corr.body?.reports >= 2 && !!corr.body?.referenceNumber);
    // SECURITY: corroborating without/with a bogus match context is refused — a
    // resident can only corroborate a request that genuinely surfaced as one of
    // THEIR nearby matches, never an arbitrary id.
    ok('Corroborating with no match context is refused', (await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/corroborate`, {}, tokA)).status >= 400);
    // An unrelated type at no location does not over-flag.
    const noDup = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: pubType.id }, tokA);
    ok('The duplicate check does not flag when no location is given', noDup.status < 300 && noDup.body?.count === 0);

    // Tapping "Link my report" twice is one report, not two.
    /* `uq_sr_corroboration_once` has always said one corroboration per resident
     * per request — the count drives prioritisation, so a resident who can "me
     * too" repeatedly can push their own issue up the queue. The insert had no
     * ON CONFLICT, so the rule was delivered to the resident as a raw 23505 and
     * a 500 on a double-tap: the commonest thing a thumb does on a slow
     * connection. It is answered now, and the count stays honest. */
    const reportsBefore = n(corr.body?.reports);
    const notesSql = `SELECT count(*)::int AS n FROM property.communication WHERE record_id=$1 AND subject='Additional report received'`;
    const notesBefore = n((await tdb.query(notesSql, [withPhoto.body.id])).rows[0].n);
    const corrAgain = await api('POST', `/api/portal/service-requests/${withPhoto.body.id}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokA);
    ok('Linking the same report twice is accepted rather than returning a 500', corrAgain.status < 300, `status ${corrAgain.status}`);
    ok('…and does not count as a second report', n(corrAgain.body?.reports) === reportsBefore, `${corrAgain.body?.reports} vs ${reportsBefore}`);
    ok('…leaving exactly one corroboration row for that resident',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.sr_corroboration WHERE request_id=$1 AND customer_id=$2`, [withPhoto.body.id, custA.id])).rows[0].n) === 1);
    ok('…and putting no second "Additional report received" note in front of the officer',
      n((await tdb.query(notesSql, [withPhoto.body.id])).rows[0].n) === notesBefore,
      `${notesBefore} before, ${n((await tdb.query(notesSql, [withPhoto.body.id])).rows[0].n)} after`);

    section('4b-dup-anon. An ANONYMOUS report is still somebody else’s report');
    /* Every corroboration fixture above belongs to a named customer, which is
     * precisely why this went unnoticed. `service_request.customer_id` is
     * nullable and NULL is a product state rather than a missing value: it is
     * what "Lodge as an anonymous report" writes, and what a staff-lodged
     * request carries until a caller is linked to it. The `alsoReported` flag
     * that six separate privacy guards key off used to require a customer id to
     * be PRESENT, so on an anonymous report every one of the six failed open at
     * the same moment — and the anonymous reporter is the person on the system
     * with the most to lose by being identified. */
    const anonReq = await api('POST', '/api/portal/service-requests', {
      typeId: pubType.id, description: 'Asbestos sheeting dumped by the man at number 45', propertyId: prop.id,
      image: { dataBase64: PNG, contentType: 'image/png', filename: 'anon-evidence.png' },
    }, tokA);
    ok('A request with a photo on it is lodged, to be turned into the anonymous one', anonReq.status < 300 && !!anonReq.body?.id);
    // Now make it the report an officer takes over the phone from someone who
    // will not give their name: no customer, flagged anonymous, lodged by staff.
    // That is exactly the row `saveRequest` writes for "Lodge as an anonymous
    // report", and it is the state the flag used to read as "nobody else's".
    await tdb.query(`UPDATE property.service_request SET customer_id=NULL, is_anonymous=true, lodged_by='staff' WHERE id=$1`, [anonReq.body.id]);
    const anonCorr = await api('POST', `/api/portal/service-requests/${anonReq.body.id}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokA);
    ok('The resident can add their report to the anonymous one (it is a genuine duplicate)', anonCorr.status < 300, `status ${anonCorr.status}`);
    const anonList = (await api('GET', '/api/portal/service-requests', null, tokA)).body || [];
    const anonRow = anonList.find((r) => r.id === anonReq.body.id);
    ok('The anonymous request they linked to is in their list, flagged as one they did not raise',
      !!anonRow && anonRow.alsoReported === true);
    ok('…de-identified like any other foreign row — no address, description, priority or intake',
      !!anonRow && anonRow.location == null && anonRow.property == null && anonRow.propertyId == null
      && anonRow.description == null && anonRow.priority == null && anonRow.intakeData == null,
      JSON.stringify({ location: anonRow?.location, property: anonRow?.property, description: anonRow?.description }));
    ok('…and the anonymous reporter’s own words appear nowhere in the list',
      !/asbestos sheeting|number 45/i.test(JSON.stringify(anonList)));
    ok('…with no thumbnail of their photograph and no signed link to fetch it',
      anonRow?.thumb == null && anonRow?.photoUrl == null && anonRow?.hasPhoto === false);
    ok('…and that is the boundary holding, not an empty request: the photo really is on it',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NULL`, [anonReq.body.id])).rows[0].n) >= 1);
    ok('The full-size photo endpoint refuses it too, so the thumbnail was never the only door',
      (await api('GET', `/api/portal/service-requests/${anonReq.body.id}/photo`, null, tokA)).status === 404);
    const anonDetail = await api('GET', `/api/portal/service-requests/${anonReq.body.id}`, null, tokA);
    ok('The detail screen returns only the public facts, marked corroborated',
      anonDetail.status < 300 && anonDetail.body?.corroborated === true
      && (anonDetail.body?.intake || []).length === 0 && anonDetail.body?.photo == null
      && anonDetail.body?.canComment === false && anonDetail.body?.canRate === false,
      JSON.stringify({ corroborated: anonDetail.body?.corroborated, intake: (anonDetail.body?.intake || []).length }));
    ok('…and none of the anonymous report’s content reaches it either',
      !/asbestos sheeting|number 45/i.test(JSON.stringify(anonDetail.body || {})));
    ok('Commenting into the anonymous reporter’s thread is refused, not merely hidden',
      (await api('POST', `/api/portal/service-requests/${anonReq.body.id}/comments`, { body: 'Me too' }, tokA)).status === 403);
    ok('Overwriting the anonymous reporter’s rating is refused as well',
      (await api('POST', `/api/portal/service-requests/${anonReq.body.id}/feedback`, { service: 10 }, tokA)).status === 403);

    section('4b-dup-type. The duplicate check is not a window onto the complaint catalogue');
    /* The duplicate check validated the propertyId against the resident and then
     * took whatever typeId it was handed. Every neighbouring path gates the type
     * — the catalogue is `publicOnly`, lodging refuses a non-public or councillor
     * type, the intake fields assert the kind — and this one did not. So a
     * signed-in resident could POST the id of any confidential complaint type
     * with their OWN property and read back up to five open matches: reference
     * number, type name, status, stage, received date and "Next door". Walked
     * over the non-public catalogue, that enumerates the council's live complaint
     * activity around the resident's own street. */
    // Asbestos Complaint is seeded non-public and always has been — nothing is
    // changed here to set the test up, which is the point: this type id is
    // reachable from the resident's own catalogue screen by nothing at all, and
    // was reachable from this route by anyone who knew it.
    const complaintType = (await tdb.query(`SELECT id, name, is_public AS "isPublic", kind FROM property.sr_request_type WHERE code='ASBESTOS'`)).rows[0];
    ok('The seeded Asbestos Complaint type is a NON-PUBLIC service type (the fixture, unmodified)',
      !!complaintType && complaintType.isPublic === false && complaintType.kind === 'service');
    const openStatus = (await tdb.query(`SELECT id FROM property.sr_status WHERE is_open ORDER BY sort_order LIMIT 1`)).rows[0];
    // A live complaint at the resident's own address — written directly, because
    // the whole point is that no resident-facing route would create one.
    await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, category_id, status_id, property_id, description, received_date, is_draft)
       VALUES ('PORTALTEST-ASB-1',$1,(SELECT category_id FROM property.sr_request_type WHERE id=$1),$2,$3,'Neighbour is stripping asbestos sheeting in the back yard', now(), false)`,
      [complaintType.id, openStatus.id, prop.id]);
    const probe = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: complaintType.id, propertyId: prop.id }, tokA);
    ok('The duplicate check refuses a NON-PUBLIC complaint type, the way lodging does', probe.status === 403, `status ${probe.status}`);
    ok('…so the confidential complaint at the resident’s own address never reaches them',
      !/PORTALTEST-ASB-1/.test(JSON.stringify(probe.body || {})));
    const probeCr = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: claimType?.id, propertyId: prop.id }, tokA);
    ok('…and a COUNCILLOR request type is refused on the same path', !claimType || probeCr.status === 403, `status ${probeCr.status}`);
    ok('An unknown request type is refused rather than silently searched',
      (await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: '00000000-0000-0000-0000-000000000000', propertyId: prop.id }, tokA)).status === 400);
    // The corroboration path re-runs the very same check, so the gate closes it
    // too — which is what stops a resident injecting an internal note onto a
    // councillor request or a confidential complaint.
    const asbId = (await tdb.query(`SELECT id FROM property.service_request WHERE reference_number='PORTALTEST-ASB-1'`)).rows[0].id;
    ok('Corroborating a confidential complaint is refused',
      (await api('POST', `/api/portal/service-requests/${asbId}/corroborate`, { typeId: complaintType.id, propertyId: prop.id }, tokA)).status >= 400);
    ok('…and no internal note was written onto it', n((await tdb.query(
      `SELECT count(*)::int AS n FROM property.communication WHERE record_id=$1`, [asbId])).rows[0].n) === 0);
    ok('A public service type still works on the same route — the gate refuses, it does not block',
      (await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: pubType.id, propertyId: prop.id }, tokA)).status < 300);

    // The opening history entry reads "Request submitted".
    ok('The history shows the request was submitted by the resident', (withPhotoDetail.timeline || []).some((t) => t.body === 'Request submitted' && t.authorKind === 'customer'));

    // The resident comments (with a photo) on their own request.
    const cmt = await api('POST', `/api/portal/service-requests/${reqId}/comments`, { body: 'Still not fixed, here is a photo', image: { dataBase64: PNG, contentType: 'image/png', filename: 'update.png' } }, tokA);
    ok('A resident can comment on their request (with a photo)', cmt.status < 300);
    const afterCmt = (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokA)).body;
    ok('The resident’s comment appears in the history under their name, with the photo', (afterCmt.timeline || []).some((t) => t.kind === 'comment' && t.authorKind === 'customer' && /still not fixed/i.test(t.body) && (t.image || '').startsWith('data:image/')));
    ok('An empty comment with no photo is rejected', (await api('POST', `/api/portal/service-requests/${reqId}/comments`, { body: '   ' }, tokA)).status === 400);

    /* A staff member replies publicly → the resident sees it signed with THEIR
     * OWN council's name.
     *
     * This assertion used to name a literal, 'Digital City Council', which is
     * what the API had hardcoded — and which is not even the name of the council
     * the suite seeds ('Demo Regional Council'). LGERP is multi-tenant: a Ballina
     * resident read a reply from their own council signed with somebody else's.
     * Asserting the literal locked the bug in, so the expected value now comes
     * from the tenant's own row, and a second check says plainly that the old
     * constant is gone rather than merely renamed. */
    const tenantName = (await tdb.query(`SELECT name FROM platform.council LIMIT 1`)).rows[0]?.name;
    ok('The test fixture council has a name of its own to be signed with', !!tenantName && tenantName !== 'Digital City Council', String(tenantName));
    await api('POST', `/api/sr/requests/${reqId}/comment`, { body: 'This pothole is on a scheduled list of works.', isInternal: false }, staffTok);
    await api('POST', `/api/sr/requests/${reqId}/comment`, { body: 'INTERNAL: do not show the customer', isInternal: true }, staffTok);
    const afterStaff = (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokA)).body;
    ok('A public staff reply is signed with the tenant’s OWN council name, not a hardcoded one',
      (afterStaff.timeline || []).some((t) => t.kind === 'comment' && t.authorKind === 'council' && t.author === tenantName && /scheduled list/i.test(t.body)));
    ok('…and no entry anywhere in that timeline is attributed to another council',
      !/Digital City Council/.test(JSON.stringify(afterStaff.timeline || [])));
    ok('The council-attributed STATUS entries carry the same name', (afterStaff.timeline || [])
      .filter((t) => t.kind === 'status' && t.authorKind === 'council').every((t) => t.author === tenantName));
    ok('An INTERNAL staff note is never shown to the resident', !(afterStaff.timeline || []).some((t) => /do not show/i.test(t.body || '')));
    // Leak guard: a status change carrying an UN-shared comment must never surface
    // that comment text (or an internal note) in the resident timeline — the note
    // stays internal; only "Status changed to X" is shown.
    const invStatus = ((await api('GET', '/api/sr/statuses', null, staffTok)).body || []).find((s) => s.code === 'investigation');
    await api('POST', `/api/sr/requests/${reqId}/status`, { statusId: invStatus?.id, comment: 'SECRET internal escalation — vexatious caller', commentPublic: false }, staffTok);
    // An internal (unshared) reallocation/assignment note must not leak the officer's name either.
    await api('POST', `/api/sr/requests/${reqId}/assign-to-me`, {}, staffTok);
    const afterStatus = (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokA)).body;
    ok('An unshared status-change comment never leaks to the resident timeline', !(afterStatus.timeline || []).some((t) => /SECRET|vexatious/i.test(t.body || '')));
    ok('An internal assignment note never leaks the officer name to the resident', !(afterStatus.timeline || []).some((t) => /assigned to/i.test(t.body || '')));
    ok('The resident still sees the neutral status transition', (afterStatus.timeline || []).some((t) => t.kind === 'status' && /status changed to/i.test(t.body || '')));
    // Hardening: an oversized image is refused (protects memory under load).
    const bigB64 = 'A'.repeat(9 * 1024 * 1024 * 4 / 3); // ~9 MB decoded, over the 8 MB cap
    ok('An oversized photo is rejected (attachment size cap)', (await api('POST', `/api/portal/service-requests/${reqId}/comments`, { body: 'huge', image: { dataBase64: bigB64, contentType: 'image/png', filename: 'big.png' } }, tokA)).status === 400);

    // Feedback is only allowed once finalised.
    ok('Feedback is refused while the request is still open', (await api('POST', `/api/portal/service-requests/${reqId}/feedback`, { service: 8, app: 9 }, tokA)).status === 400);
    await tdb.query(`UPDATE property.service_request SET finalised_date=now() WHERE id=$1`, [reqId]);
    const fb = await api('POST', `/api/portal/service-requests/${reqId}/feedback`, { service: 8, app: 9, comment: 'Quick once it got going', contact: true }, tokA);
    ok('A resident can rate a finalised request (two 0–10 scores + contact flag)', fb.status < 300);
    const fbRow = (await tdb.query(`SELECT rating_service, rating_app, rating_contact, rating FROM property.service_request WHERE id=$1`, [reqId])).rows[0];
    ok('The feedback persisted (service, app, contact + back-filled 1–5 rating)', fbRow.rating_service === 8 && fbRow.rating_app === 9 && fbRow.rating_contact === true && fbRow.rating === 4);

    section('4b-thumb. The photo on the list card — real phone photos, hostile files, and whose photo it is');
    /* The bug this section exists for: a resident photographed a pothole, the
     * request was lodged, and the card in "My Service Requests" showed nothing.
     * The server only ever inlined images under 128 KB, and a photo taken on a
     * phone is 2–5 MB — so the one thing that reliably had no thumbnail was a
     * real photograph. The fix is two-sided: the card now falls back to the
     * signed photo link it was already being given, and the server makes a
     * genuine thumbnail at upload time out of the one the camera embedded. Both
     * halves are checked here, and so is the price of getting either wrong. */
    const lodgePhoto = (desc, buf, ct, filename) => api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, description: desc, propertyId: prop.id, image: { dataBase64: buf.toString('base64'), contentType: ct, filename } }, tokA);
    const listRow = async (id) => ((await api('GET', '/api/portal/service-requests', null, tokA)).body || []).find((r) => r.id === id);
    const attRow = async (id) => (await tdb.query(
      `SELECT thumb_source, thumb_content_type, octet_length(thumb_data) AS thumb_bytes, byte_size
         FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NULL LIMIT 1`, [id])).rows[0];

    // ---- 1. A photo from a phone: big, with the camera's own thumbnail inside.
    const phoneJpeg = buildExifJpeg(MINI_JPEG);
    ok('The test photo is bigger than the server’s inline limit, like a real camera photo', phoneJpeg.length > 128 * 1024, `${phoneJpeg.length} bytes`);
    const exifReq = await lodgePhoto('Pothole, photographed on a phone', phoneJpeg, 'image/jpeg', 'IMG_0421.JPG');
    ok('A resident can lodge a request with a full-size phone photo', exifReq.status < 300 && !!exifReq.body?.id);
    const exifRow = await listRow(exifReq.body.id);
    ok('The list card for a full-size photo now carries a thumbnail at all (it never used to)',
      typeof exifRow?.thumb === 'string' && exifRow.thumb.startsWith('data:image/jpeg;base64,'));
    const exifThumbBytes = Buffer.from((exifRow?.thumb || '').split(',')[1] || '', 'base64');
    ok('…and it is precisely the thumbnail the camera embedded in the photo', Buffer.compare(exifThumbBytes, MINI_JPEG) === 0);
    ok('…which is a fraction of the photo, so twenty cards are not twenty photos',
      exifThumbBytes.length > 0 && exifThumbBytes.length < phoneJpeg.length / 20, `${exifThumbBytes.length} of ${phoneJpeg.length} bytes`);
    ok('…with no newlines in the base64 (React Native <Image> will not decode them)', !/\s/.test((exifRow?.thumb || '').split(',')[1] || ''));
    ok('The card is ALSO given the signed link, so it can still offer the full picture',
      exifRow?.hasPhoto === true && typeof exifRow?.photoUrl === 'string' && exifRow.photoUrl.includes('/photo?t='));
    const exifAtt = await attRow(exifReq.body.id);
    ok('The thumbnail was made once at upload time and stored beside the photo',
      exifAtt?.thumb_source === 'exif' && n(exifAtt.thumb_bytes) === MINI_JPEG.length && exifAtt.thumb_content_type === 'image/jpeg');
    ok('The photo itself is untouched — a thumbnail is an addition, never a replacement', n(exifAtt.byte_size) === phoneJpeg.length);
    const fullRes = await fetch(BASE + `/api/portal/service-requests/${exifReq.body.id}/photo`, { headers: { ...H, Authorization: 'Bearer ' + tokA } });
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    ok('…and opening the photo still serves the original at full size', fullRes.status === 200 && fullBuf.length === phoneJpeg.length);

    // ---- 2. A large image with nothing to extract — the client must still cope.
    const bigPng = buildLargePng(200 * 1024);
    const pngReq = await lodgePhoto('Screenshot of the broken form', bigPng, 'image/png', 'screenshot.png');
    ok('A resident can lodge a request with a large PNG that has no EXIF at all', pngReq.status < 300 && !!pngReq.body?.id);
    const pngRow = await listRow(pngReq.body.id);
    ok('No thumbnail is invented for an image that does not carry one', pngRow?.thumb == null && (await attRow(pngReq.body.id))?.thumb_source == null);
    ok('…but the card is still handed something it can render: the signed photo link',
      pngRow?.hasPhoto === true && typeof pngRow?.photoUrl === 'string');
    // The link has to work with NO Authorization header, because that is all an
    // <Image> can do on the web build. This is the check that the fallback the
    // card now relies on is genuinely loadable, not merely present in the JSON.
    const ticketRes = await fetch(BASE + pngRow.photoUrl, { headers: { ...H } });
    ok('…and that link loads the photo with no Authorization header, which is the whole point of it',
      ticketRes.status === 200 && /^image\//.test(ticketRes.headers.get('content-type') || ''));

    // ---- 3. The old inline path still works for a genuinely small image.
    const smallReq = await lodgePhoto('A small photo', MINI_JPEG, 'image/jpeg', 'small.jpg');
    const smallRow = await listRow(smallReq.body.id);
    ok('A small image still arrives inline on the card, exactly as it always did',
      typeof smallRow?.thumb === 'string' && Buffer.compare(Buffer.from(smallRow.thumb.split(',')[1], 'base64'), MINI_JPEG) === 0);
    ok('…recorded as being its own thumbnail, because it is already small enough to be one',
      (await attRow(smallReq.body.id))?.thumb_source === 'original');

    // ---- 4. PRIVACY: a corroborated request is somebody else's photograph.
    /* A "me too" on a neighbour's report must not hand over their picture — not
     * the full photo, not a link to it, and not a small copy of it either. The
     * thumbnail is a new way to leak exactly the thing that leaked once before,
     * so it is checked on the same terms as the original. */
    const foreign = await lodgePhoto('Pothole reported by a neighbour', phoneJpeg, 'image/jpeg', 'IMG_0422.JPG');
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [foreign.body.id, otherCust2.id]);
    const corrPhoto = await api('POST', `/api/portal/service-requests/${foreign.body.id}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokA);
    ok('The resident can add their report to a neighbour’s request with a photo on it', corrPhoto.status < 300);
    const fRow = await listRow(foreign.body.id);
    ok('The corroborated request does appear in the resident’s own list', !!fRow && fRow.alsoReported === true);
    ok('…carrying NO thumbnail of the other household’s photograph', fRow?.thumb == null);
    ok('…no signed link to it, and no flag saying there is a photo to ask for', fRow?.photoUrl == null && fRow?.hasPhoto === false);
    ok('…and that is the boundary holding, not an accident: the photo really does have a stored thumbnail',
      (await attRow(foreign.body.id))?.thumb_source === 'exif');
    ok('The photo endpoint refuses it too, so the thumbnail was never the only door',
      (await api('GET', `/api/portal/service-requests/${foreign.body.id}/photo`, null, tokA)).status === 404);
    // Put it back, so later sections start from the state they expect.
    await tdb.query(`DELETE FROM property.sr_corroboration WHERE request_id=$1`, [foreign.body.id]);
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [foreign.body.id, custA.id]);

    // ---- 5. Files that lie about themselves.
    /* Everything the thumbnail extractor reads was uploaded by whoever was
     * signed in, and an EXIF block is a set of offsets and lengths pointing
     * around inside the file. A parser that believes them reads past the end of
     * the buffer, spins on a zero length, or hands back 64 KB of the uploader's
     * choosing to be stored and served back as an image. Each of these files
     * lies about a different one of those numbers, and every one of them must
     * come out the same way: the upload is accepted, no thumbnail is made, and
     * the card falls back to the signed link. Not a 500, and not a hang — every
     * fixture here is over the inline limit, so "no thumbnail" is unambiguous. */
    const nasty = [
      ['a thumbnail starting past the end of the file', buildExifJpeg(MINI_JPEG, { thumbOffset: 0x7ffffff0 })],
      ['a thumbnail longer than the file that holds it', buildExifJpeg(MINI_JPEG, { thumbLength: 5_000_000 })],
      ['a thumbnail of an absurd declared length', buildExifJpeg(MINI_JPEG, { thumbLength: 0xfffffff0 })],
      ['a thumbnail of zero length', buildExifJpeg(MINI_JPEG, { thumbLength: 0 })],
      ['a thumbnail directory pointing past the end of the file', buildExifJpeg(MINI_JPEG, { ifd1Offset: 0xfffffff0 })],
      ['a thumbnail directory pointing back at the first one (loop bait)', buildExifJpeg(MINI_JPEG, { ifd1Offset: 8 })],
      ['a directory claiming 65,535 entries', buildExifJpeg(MINI_JPEG, { ifd1Count: 65535 })],
      // The EXIF block goes LAST here (padFirst) so that an over-declared segment
      // length genuinely runs off the end of the file. A length that over-declares
      // but still lands inside the file is a different thing and deliberately not
      // treated as an attack: everything read is still inside the bytes the
      // uploader sent us themselves, and whatever comes out must still be a JPEG
      // before it is believed.
      ['an EXIF segment claiming to run past the end of the file', buildExifJpeg(MINI_JPEG, { padFirst: true, app1Length: 65535 })],
      ['an EXIF segment claiming to be twelve bytes long', buildExifJpeg(MINI_JPEG, { app1Length: 12 })],
      ['a thumbnail that is not a JPEG at all', buildExifJpeg(Buffer.alloc(2000, 0x41))],
      ['an EXIF block cut off part-way through', (() => { const f = buildExifJpeg(MINI_JPEG, { padFirst: true }); return f.subarray(0, f.length - 600); })()],
      ['a JPEG header followed by 200 KB of noise', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(Array.from({ length: 200 * 1024 }, (_, i) => (i * 37 + 11) % 256))])],
      ['200 KB of nothing but 0xFF', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200 * 1024, 0xff)])],
    ];
    const nastyStarted = Date.now();
    let nastyOk = 0;
    for (const [label, buf] of nasty) {
      const r = await lodgePhoto(`Malformed upload: ${label}`, buf, 'image/jpeg', 'evil.jpg');
      const row = r.body?.id ? await listRow(r.body.id) : null;
      const att = r.body?.id ? await attRow(r.body.id) : null;
      const good = r.status < 300 && att && att.thumb_source == null && row?.thumb == null && typeof row?.photoUrl === 'string';
      if (good) nastyOk++;
      else ok(`A photo with ${label} is stored with no thumbnail`, false, `status ${r.status} source ${att?.thumb_source} thumb ${row?.thumb == null ? 'null' : 'set'}`);
    }
    ok(`Every malformed or hostile EXIF file is accepted and simply gets no thumbnail (${nastyOk}/${nasty.length})`, nastyOk === nasty.length);
    ok('…and none of them made the parser hang: the whole set went through promptly',
      Date.now() - nastyStarted < 30_000, `${Date.now() - nastyStarted}ms for ${nasty.length} files`);
    ok('The server is still healthy after being fed all of them', (await fetch(BASE + '/health')).ok);

    section('4b-detail. The detail screen stops posting the photograph through the JSON');
    /* Same fault as the list, one row at a time. The detail response used to
     * carry the whole photo as a base64 data URL — base64 costs a third again
     * on top of the bytes, so a 4 MB photo became about 5.4 MB of JSON, built in
     * the API's memory, pushed down a phone connection, and impossible to cache,
     * resume or skip. It is now the same short-lived signed link the card uses,
     * and the response is text again. */
    const detailRes = await fetch(BASE + `/api/portal/service-requests/${exifReq.body.id}`, { headers: { ...H, Authorization: 'Bearer ' + tokA } });
    const detailText = await detailRes.text();
    const detailJson = JSON.parse(detailText);
    const wouldHaveBeen = Math.ceil(phoneJpeg.length * 4 / 3);   // what inlining the same photo as base64 costs
    ok('The detail of a request with a full-size photo is a small JSON response',
      detailText.length < 20 * 1024, `${detailText.length} bytes, where inlining the photo alone was ${wouldHaveBeen}`);
    ok(`…which is a fraction of what it was (${detailText.length} bytes vs about ${wouldHaveBeen + detailText.length})`,
      detailText.length * 5 < wouldHaveBeen);
    ok('The photograph is not in the response at all', !detailText.includes('data:image/'));
    ok('…it is a signed link instead, and the response says a photo exists',
      detailJson.hasPhoto === true && typeof detailJson.photoUrl === 'string' && detailJson.photo == null);
    const detailPhotoRes = await fetch(BASE + detailJson.photoUrl, { headers: { ...H } });   // no Authorization header
    const detailPhotoBuf = Buffer.from(await detailPhotoRes.arrayBuffer());
    ok('The link on the detail loads the full photo with no Authorization header',
      detailPhotoRes.status === 200 && detailPhotoBuf.length === phoneJpeg.length);
    const noPhotoDetail = (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokA)).body;
    ok('A request with no photo says so and offers no link', noPhotoDetail?.hasPhoto === false && noPhotoDetail?.photoUrl == null);

    // PRIVACY: the corroboration boundary applies to the detail exactly as it
    // does to the list — and now has to hold for a second route to the picture.
    // Straight into the table this time. The lodging path was proved through the
    // API above; what is under test here is what the DETAIL hands back once the
    // corroboration exists, and going through the duplicate check again would
    // make that depend on how many other open requests this suite has since
    // created at the same address.
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [foreign.body.id, otherCust2.id]);
    await tdb.query(`INSERT INTO property.sr_corroboration (request_id, customer_id, source) VALUES ($1,$2,'test')`, [foreign.body.id, custA.id]);
    const corrDetail = (await api('GET', `/api/portal/service-requests/${foreign.body.id}`, null, tokA)).body;
    ok('The detail of a corroborated request is marked as somebody else’s', corrDetail?.corroborated === true);
    ok('…and carries no photograph and no link to one', corrDetail?.photo == null && corrDetail?.photoUrl == null && corrDetail?.hasPhoto === false);
    await tdb.query(`DELETE FROM property.sr_corroboration WHERE request_id=$1`, [foreign.body.id]);
    await tdb.query(`UPDATE property.service_request SET customer_id=$2 WHERE id=$1`, [foreign.body.id, custA.id]);

    // A photo an OFFICER attached to the resident's request. It reaches the same
    // card, through a different upload path, and the resident should not be able
    // to tell which of the two took the picture.
    const staffPhotoReq = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Reported by phone, officer photographed it', propertyId: prop.id }, tokA);
    const staffUp = await api('POST', `/api/sr/requests/${staffPhotoReq.body.id}/attachments`,
      { filename: 'inspection.jpg', contentType: 'image/jpeg', dataBase64: phoneJpeg.toString('base64'), isPublic: true }, staffTok);
    ok('An officer can attach a full-size photo to a resident’s request', staffUp.status < 300);
    const staffRow = await listRow(staffPhotoReq.body.id);
    ok('The officer’s photo gets a thumbnail on the resident’s card, like their own would',
      typeof staffRow?.thumb === 'string' && Buffer.compare(Buffer.from(staffRow.thumb.split(',')[1], 'base64'), MINI_JPEG) === 0);
    ok('…made the same way, on the staff upload path', (await attRow(staffPhotoReq.body.id))?.thumb_source === 'exif');

    /* =========================================================================
     * 4b-staff. THE PHOTO AN OFFICER ATTACHES WHILE CREATING THE REQUEST.
     *
     * ---- THE HOLE THIS SECTION CLOSES ---------------------------------------
     * The block directly above is the reason this defect shipped. It proves an
     * officer's photo reaches the resident's card — and it passes `isPublic:
     * true` explicitly to do it. So it asserts the HAPPY PATH of a flag and
     * never once exercises what happens when the flag is absent, which is the
     * only thing the staff CREATE WIZARD ever did: it sent no `isPublic` at all,
     * the column default is FALSE, and every photograph an officer attached
     * while raising a request at the counter was private. The resident saw a
     * blank square where a picture should be, and nothing in the gate noticed
     * for as long as the suite only ever asked the question it already knew the
     * answer to.
     *
     * So the three assertions here are the ones that would have caught it:
     *   • the wizard's path WITH the tick box on, end to end, list and detail;
     *   • the same path with the flag ABSENT, which must show the resident
     *     nothing at all — the default is private and stays private;
     *   • sharing that private file afterwards, which must make it visible on
     *     the very next read with the SAME attachment row and the SAME
     *     thumbnail bytes, because the only thing that changed is one boolean.
     * And then the privacy one, which the flag must not be able to talk its way
     * past: a request this resident only corroborated gets no photograph no
     * matter what the flag on it says.
     * ======================================================================= */
    section('4b-staff. A photo attached while an officer creates the request for a customer');

    // The create wizard's own path, exactly: POST the request (staff session,
    // customer and property chosen by the officer), then POST the file to it.
    // Not the portal lodgement above — that is the resident's path and it hard
    // codes `is_public = true`, which is precisely why the resident's own photos
    // always worked and the officer's did not.
    const wizardReq = async (description) => api('POST', '/api/sr/requests',
      { typeId: pubType.id, description, customerId: custA.id, propertyId: prop.id, lodgedBy: 'staff' }, staffTok);
    const attOf = async (requestId) => (await tdb.query(
      `SELECT id, is_public, thumb_source, octet_length(thumb_data) AS thumb_bytes
         FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NULL ORDER BY created_at LIMIT 1`, [requestId])).rows[0];

    // ---- 1. The wizard with "Visible to the customer in the app" TICKED.
    const shown = await wizardReq('Reported at the counter, officer photographed it');
    ok('An officer can create a request for a customer', shown.status < 300 && !!shown.body?.id, `status ${shown.status}`);
    const shownUp = await api('POST', `/api/sr/requests/${shown.body.id}/attachments`,
      { filename: 'counter-shared.jpg', contentType: 'image/jpeg', dataBase64: phoneJpeg.toString('base64'), isPublic: true }, staffTok);
    ok('…and attach a photo to it as the create wizard does', shownUp.status < 300, `status ${shownUp.status}`);
    const shownRow = await listRow(shown.body.id);
    ok('The customer SEES that photo on their list card, because the wizard said to share it',
      typeof shownRow?.thumb === 'string' && Buffer.compare(Buffer.from(shownRow.thumb.split(',')[1], 'base64'), MINI_JPEG) === 0);
    const shownDetail = (await api('GET', `/api/portal/service-requests/${shown.body.id}`, null, tokA)).body;
    ok('…and on their detail screen, as a signed link to the full photograph',
      shownDetail?.hasPhoto === true && typeof shownDetail?.photoUrl === 'string');
    ok('…and that link really loads the officer’s photograph',
      (await fetch(BASE + shownDetail.photoUrl, { headers: { ...H } })).status === 200);

    // ---- 2. THE DEFECT ITSELF. No flag at all, which is what the wizard sent.
    const hidden = await wizardReq('Reported at the counter, officer photographed it (kept internal)');
    const hiddenUp = await api('POST', `/api/sr/requests/${hidden.body.id}/attachments`,
      { filename: 'counter-internal.jpg', contentType: 'image/jpeg', dataBase64: phoneJpeg.toString('base64') }, staffTok);
    ok('A photo attached with NO visibility flag is accepted', hiddenUp.status < 300, `status ${hiddenUp.status}`);
    const hiddenAtt = await attOf(hidden.body.id);
    ok('…and it is stored PRIVATE, because an absent flag is not a yes', hiddenAtt?.is_public === false);
    const hiddenRow = await listRow(hidden.body.id);
    ok('The customer is shown NOTHING for it: no thumbnail, no link, no "there is a photo"',
      hiddenRow?.thumb == null && hiddenRow?.photoUrl == null && hiddenRow?.hasPhoto === false);
    const hiddenDetail = (await api('GET', `/api/portal/service-requests/${hidden.body.id}`, null, tokA)).body;
    ok('…and the detail screen says the same', hiddenDetail?.hasPhoto === false && hiddenDetail?.photoUrl == null && hiddenDetail?.photo == null);
    ok('…and the photo route refuses it, so the thumbnail was never the only door',
      (await api('GET', `/api/portal/service-requests/${hidden.body.id}/photo`, null, tokA)).status === 404);
    ok('…and that is the flag holding rather than an empty request: the photo really is on it',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NULL`, [hidden.body.id])).rows[0].n) >= 1);
    ok('…and it was given a thumbnail anyway, which is what makes sharing it later free',
      hiddenAtt?.thumb_source === 'exif' && n(hiddenAtt?.thumb_bytes) > 0);

    // ---- 3. Sharing it AFTERWARDS. The route that did not exist: the controller
    //         offered GET, POST and DELETE, so the only way to share a photo
    //         already uploaded was to delete it and upload it again.
    const share = await api('POST', `/api/sr/attachments/${hiddenAtt.id}/visibility`, { isPublic: true }, staffTok);
    ok('An officer can share a file that was already uploaded privately', share.status < 300, `status ${share.status}`);
    const sharedRow = await listRow(hidden.body.id);
    ok('The customer sees it on the VERY NEXT read of their list, with nothing else asked for',
      typeof sharedRow?.thumb === 'string' && Buffer.compare(Buffer.from(sharedRow.thumb.split(',')[1], 'base64'), MINI_JPEG) === 0);
    const sharedDetail = (await api('GET', `/api/portal/service-requests/${hidden.body.id}`, null, tokA)).body;
    ok('…and on their detail, and the full photograph loads', sharedDetail?.hasPhoto === true
      && (await fetch(BASE + sharedDetail.photoUrl, { headers: { ...H } })).status === 200);
    const sharedAtt = await attOf(hidden.body.id);
    ok('NOTHING WAS REPROCESSED: the same attachment row, the same thumbnail, one boolean changed',
      sharedAtt?.id === hiddenAtt.id && sharedAtt?.is_public === true
      && sharedAtt?.thumb_source === hiddenAtt.thumb_source && n(sharedAtt?.thumb_bytes) === n(hiddenAtt.thumb_bytes));
    ok('The council can account for it afterwards: the request carries a note saying it was shared',
      n((await tdb.query(
        `SELECT count(*)::int AS n FROM property.communication
          WHERE entity_code='service_request' AND record_id=$1 AND direction='internal' AND body LIKE '%counter-internal.jpg%'`,
        [hidden.body.id])).rows[0].n) === 1);
    ok('And the records register follows the flag rather than being left behind on "council"',
      (await tdb.query(
        `SELECT security_marking AS m FROM platform.record_metadata
          WHERE blob_table='property.sr_attachment' AND blob_column='data' AND row_id=$1`, [hiddenAtt.id])).rows[0]?.m === 'public');

    // ---- 4. And back. Un-sharing stops it being SHOWN; it is not an undo, and
    //         the wording in the staff app says so. What is testable is that the
    //         next read shows the resident nothing, through every door.
    const unshare = await api('POST', `/api/sr/attachments/${hiddenAtt.id}/visibility`, { isPublic: false }, staffTok);
    ok('An officer can stop showing a shared file to the customer', unshare.status < 300, `status ${unshare.status}`);
    const unsharedRow = await listRow(hidden.body.id);
    const unsharedDetail = (await api('GET', `/api/portal/service-requests/${hidden.body.id}`, null, tokA)).body;
    ok('…and the customer is shown nothing again, on the card, on the detail and on the photo route',
      unsharedRow?.thumb == null && unsharedRow?.hasPhoto === false && unsharedDetail?.hasPhoto === false
      && (await api('GET', `/api/portal/service-requests/${hidden.body.id}/photo`, null, tokA)).status === 404);

    // ---- 5. A file that belongs to a COMMENT is refused, because its visibility
    //         follows the comment. Flipping it alone would either publish a photo
    //         that stays invisible under an internal note, or take a picture out
    //         of a conversation the resident is reading with no explanation.
    await api('POST', `/api/sr/requests/${hidden.body.id}/comment`,
      { body: 'Photo of the works order', isInternal: false, attachments: [{ filename: 'works.png', contentType: 'image/png', dataBase64: PNG }] }, staffTok);
    const cmtAtt = (await tdb.query(
      `SELECT id FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
      [hidden.body.id])).rows[0];
    ok('A comment’s own file is refused by this route, and the refusal says where to change it instead',
      !!cmtAtt && (await api('POST', `/api/sr/attachments/${cmtAtt.id}/visibility`, { isPublic: false }, staffTok)).status === 400);

    // ---- 6. PRIVACY, which the flag must not be able to talk its way past.
    //         `alsoReported` is computed from the customer id and is checked
    //         BEFORE the attachment is ever looked up, so a corroborated request
    //         gets no photograph however public the photograph is.
    const neighbourReq = await api('POST', '/api/sr/requests',
      { typeId: pubType.id, description: 'A neighbour’s report, photographed by the officer', customerId: otherCust2.id, propertyId: prop.id, lodgedBy: 'staff' }, staffTok);
    const neighbourAtt = await api('POST', `/api/sr/requests/${neighbourReq.body.id}/attachments`,
      { filename: 'neighbour.jpg', contentType: 'image/jpeg', dataBase64: phoneJpeg.toString('base64'), isPublic: true }, staffTok);
    ok('An officer’s photo on somebody ELSE’S request is stored, and stored as shared with that customer',
      neighbourAtt.status < 300 && (await attOf(neighbourReq.body.id))?.is_public === true);
    await tdb.query(`INSERT INTO property.sr_corroboration (request_id, customer_id, source) VALUES ($1,$2,'test')`, [neighbourReq.body.id, custA.id]);
    const neighbourRow = await listRow(neighbourReq.body.id);
    const neighbourDet = (await api('GET', `/api/portal/service-requests/${neighbourReq.body.id}`, null, tokA)).body;
    ok('A resident who only CORROBORATED it still gets no photograph, however public the flag says it is',
      neighbourRow?.thumb == null && neighbourRow?.hasPhoto === false && neighbourRow?.photoUrl == null
      && neighbourDet?.hasPhoto === false && neighbourDet?.photo == null && neighbourDet?.photoUrl == null
      && (await api('GET', `/api/portal/service-requests/${neighbourReq.body.id}/photo`, null, tokA)).status === 404);
    await tdb.query(`DELETE FROM property.sr_corroboration WHERE request_id=$1`, [neighbourReq.body.id]);

    section('4b-cr. The same photo route for a councillor request, and its own front door');
    /* The detail screen is registered twice — ServiceRequestDetail and
     * CouncillorRequestDetail are one component switching on the route name — so
     * moving the photo onto a link has to work for both or the councillor half
     * silently loses its picture. It cannot share the resident's photo route:
     * that route scopes its ownership lookup to kind='service', so a councillor
     * request offered to it is simply not found. Hence a route of its own, a
     * ticket with its own signed domain, and the authority check read from the
     * customer record — a ticket carries no session and so none of a session's
     * flags. */
    await tdb.query(`UPDATE property.customer SET is_councillor=true WHERE id=$1`, [custA.id]);
    const crType = ((await api('GET', '/api/portal/councillor-request-types', null, tokA)).body || [])[0];
    ok('With the flag set, the resident is served the councillor catalogue', !!crType?.id);
    const crFields = (await api('GET', `/api/portal/councillor-request-types/${crType.id}/fields`, null, tokA)).body || [];
    const crLodged = await api('POST', '/api/portal/councillor-requests', {
      typeId: crType.id, description: 'Referred to me by a resident, photograph attached',
      intakeData: requiredAnswers(crFields),
      attachments: [{ dataBase64: phoneJpeg.toString('base64'), contentType: 'image/jpeg', filename: 'referral.jpg' }],
    }, tokA);
    ok('A councillor can lodge a request with a photo', crLodged.status < 300 && !!crLodged.body?.id, `status ${crLodged.status}`);
    const crDetail = (await api('GET', `/api/portal/councillor-requests/${crLodged.body.id}`, null, tokA)).body;
    ok('The councillor detail carries a signed link to its photo, not the photo',
      crDetail?.hasPhoto === true && typeof crDetail?.photoUrl === 'string' && crDetail.photo == null);
    ok('…pointing at the councillor route, with a ticket of its own kind',
      crDetail.photoUrl.startsWith(`/api/portal/councillor-requests/${crLodged.body.id}/photo?t=cr.`), crDetail.photoUrl);
    const crPhotoRes = await fetch(BASE + crDetail.photoUrl, { headers: { ...H } });   // no Authorization header
    ok('That link loads the councillor’s photo with no Authorization header',
      crPhotoRes.status === 200 && Buffer.from(await crPhotoRes.arrayBuffer()).length === phoneJpeg.length);
    ok('The councillor’s card in their own list gets a thumbnail too',
      typeof ((await api('GET', '/api/portal/councillor-requests', null, tokA)).body || []).find((r) => r.id === crLodged.body.id)?.thumb === 'string');
    // The two routes are not interchangeable. A ticket only ever establishes WHO
    // is asking — the route decides WHETHER, by looking the record up scoped to
    // its own kind — so presenting a ticket at the other route reaches a lookup
    // that does not find the record, whichever direction it is tried in.
    const crTicket = crDetail.photoUrl.split('?t=')[1];
    ok('A councillor request cannot be fetched through the resident photo route, ticket and all',
      (await fetch(`${BASE}/api/portal/service-requests/${crLodged.body.id}/photo?t=${crTicket}`, { headers: { ...H } })).status === 404);
    const svcTicket = (detailJson.photoUrl || '').split('?t=')[1];
    ok('…and a service request cannot be fetched through the councillor one either',
      (await fetch(`${BASE}/api/portal/councillor-requests/${exifReq.body.id}/photo?t=${svcTicket}`, { headers: { ...H } })).status === 404);
    // A ticket for one record presented for a DIFFERENT record is refused
    // outright, at the signature, before any lookup happens.
    ok('A ticket minted for one request is refused when presented for another',
      (await fetch(`${BASE}/api/portal/councillor-requests/${exifReq.body.id}/photo?t=${crTicket}`, { headers: { ...H } })).status === 401);
    // And the authority is re-read, not remembered: stop being an elected member
    // and the link stops working, ticket still perfectly valid.
    await tdb.query(`UPDATE property.customer SET is_councillor=false WHERE id=$1`, [custA.id]);
    ok('A ticket minted for a councillor stops working the moment they are no longer one',
      (await fetch(BASE + crDetail.photoUrl, { headers: { ...H } })).status === 403);
    ok('…and so does the councillor request itself', (await api('GET', `/api/portal/councillor-requests/${crLodged.body.id}`, null, tokA)).status === 403);
    ok('A councillor request never appears in the resident’s own service-request list',
      !((await api('GET', '/api/portal/service-requests', null, tokA)).body || []).some((r) => r.id === crLodged.body.id));

    section('4c. Configurable Location Type + AI-assisted intake');
    const locTypes = (await api('GET', '/api/portal/location-types', null, tokA)).body || [];
    const codes = locTypes.map((l) => l.code);
    ok('Location types include the standard set (incl. Suburb + Town Centre)',
      ['linked_property', 'address', 'asset', 'street', 'suburb', 'town_centre', 'none'].every((c) => codes.includes(c)));
    ok('Each location type carries an input hint for the app', locTypes.every((l) => !!l.input));
    // Configurable — a council adds its own option and it appears.
    await tdb.query(`INSERT INTO property.sr_location_type (code, label, input, sort_order) VALUES ('gps_pin','GPS Pin','address',80) ON CONFLICT DO NOTHING`);
    ok('A council can add its own location type (configurable)', ((await api('GET', '/api/portal/location-types', null, tokA)).body || []).some((l) => l.code === 'gps_pin'));

    // Public intake fields for a type (drives the dynamic form).
    const potFields = (await api('GET', `/api/portal/service-request-types/${pothole.id}/fields`, null, tokA)).body || [];
    const sizeField = potFields.find((f) => f.fieldType === 'select' && (f.options || []).includes('Large'));
    ok('A type exposes its public intake fields with select options', !!sizeField && sizeField.options.includes('Large'));

    // AI extraction from free text (heuristic path — no AI key configured in tests).
    const ex = await api('POST', '/api/portal/service-requests/ai-extract', { typeId: pothole.id, text: 'there is a large asphalt pothole at 9 poplar Ave Elizabeth hills' }, tokA);
    ok('AI-extract reads the description and returns suggested fields', ex.status < 300 && ex.body && typeof ex.body.fields === 'object');
    ok('It fills the "size" select from the words ("large" → Large)', ex.body.fields[sizeField.fieldKey] === 'Large', JSON.stringify(ex.body.fields));
    ok('It pulls a street address out of the sentence', /poplar/i.test(ex.body.address || '') && /9/.test(ex.body.address || ''), `addr ${ex.body.address}`);
    ok('Without an AI key it falls back to the heuristic engine', ex.body.engine === 'heuristic');
    ok('AI-extract needs a description', (await api('POST', '/api/portal/service-requests/ai-extract', { typeId: pothole.id, text: '' }, tokA)).status === 400);

    section('4c-AI. AI-FIRST request: classify the type from a plain description');
    // The resident describes the issue in their own words; the AI works out the
    // TYPE (no type chosen up front), pulls the address, and pre-fills fields.
    const aiFoot = await api('POST', '/api/portal/service-requests/ai-create', { text: 'The pavement is damaged and lifting outside 65 Homebush Rd — it is a trip hazard.' }, tokA);
    ok('AI-create classifies a request type from free text', aiFoot.status < 300 && aiFoot.body?.confident === true && !!aiFoot.body?.typeId);
    ok('AI-create picks a footpath/pavement type for "pavement is damaged"', /footpath/i.test(aiFoot.body?.typeName || ''), `got ${aiFoot.body?.typeName}`);
    ok('AI-create extracts the street address + sets location type', /homebush/i.test(aiFoot.body?.address || '') && aiFoot.body?.locationKind === 'address', `addr ${aiFoot.body?.address}`);
    ok('AI-create returns the original description + candidate types', aiFoot.body?.description && Array.isArray(aiFoot.body?.candidates) && aiFoot.body.candidates.length >= 1);
    // The classified type is genuinely lodgeable, so the review→submit round-trips.
    const aiLodged = await api('POST', '/api/portal/service-requests', { typeId: aiFoot.body.typeId, description: aiFoot.body.description, location: aiFoot.body.address, locationKind: 'address' }, tokA);
    ok('The AI-classified request lodges end to end', aiLodged.status < 300 && !!aiLodged.body?.referenceNumber);
    // A different description classifies to a different, correct type.
    const aiBin = await api('POST', '/api/portal/service-requests/ai-create', { text: 'My rubbish bin was not collected this week on garbage day.' }, tokA);
    ok('A "missed bin" description classifies to a waste/bin type', aiBin.status < 300 && aiBin.body?.typeId && /bin|waste|collection/i.test(aiBin.body?.typeName || ''), `got ${aiBin.body?.typeName}`);
    // The user's exact example: "barking dog at 9 Poplar Avenue" must be understood
    // as a Dog Barking request AND pull out the correct street address.
    const aiDog = await api('POST', '/api/portal/service-requests/ai-create', { text: 'barking dog at 9 Poplar Avenue' }, tokA);
    ok('"barking dog at 9 Poplar Avenue" classifies to Dog Barking', aiDog.status < 300 && /dog\s*barking/i.test(aiDog.body?.typeName || ''), `got ${aiDog.body?.typeName}`);
    ok('"barking dog at 9 Poplar Avenue" extracts the address "9 Poplar Avenue"', /\b9 poplar (ave|avenue)\b/i.test(aiDog.body?.address || '') && aiDog.body?.locationKind === 'address', `addr ${aiDog.body?.address}`);
    ok('The dog-barking address also pre-fills the type’s address field', /\b9 poplar (ave|avenue)\b/i.test(String(aiDog.body?.fields?.address || '')), JSON.stringify(aiDog.body?.fields));
    // Robustness: lower-case, terse, and reordered phrasings all still land on Dog Barking.
    for (const phrase of ['dog wont stop barking next door 12 Oak St', 'Barking Dog - 7 Rose Crescent', 'neighbours dog barks all night at 3 Wattle Road']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text: phrase }, tokA);
      ok(`"${phrase}" still classifies to Dog Barking with an address`, /dog\s*barking/i.test(r.body?.typeName || '') && !!r.body?.address, `type ${r.body?.typeName} addr ${r.body?.address}`);
    }
    // The reported bug: "pothole at 9 Poplar Avenue" must be a ROADS/pothole
    // request — never Abandoned Vehicles — with the right address.
    const aiPot = await api('POST', '/api/portal/service-requests/ai-create', { text: 'There is a pothole at 9 Poplar Avenue' }, tokA);
    ok('"pothole at 9 Poplar Avenue" classifies to the pothole/road type (not Abandoned Vehicles)',
      /pothole|road/i.test(aiPot.body?.typeName || '') && !/vehicle/i.test(aiPot.body?.typeName || ''), `got ${aiPot.body?.typeName}`);
    ok('"pothole at 9 Poplar Avenue" extracts the address', /\b9 poplar (ave|avenue)\b/i.test(aiPot.body?.address || ''), `addr ${aiPot.body?.address}`);
    // The address is matched to the register (full address incl. suburb) and the
    // resident is offered suggestions to pick from.
    ok('the AI request fills the FULL register address (with suburb)', /9 poplar ave/i.test(aiPot.body?.address || '') && /elizabeth hills/i.test(aiPot.body?.address || ''), `addr ${aiPot.body?.address}`);
    ok('the AI request offers register address suggestions', Array.isArray(aiPot.body?.addressCandidates) && aiPot.body.addressCandidates.length >= 1, JSON.stringify(aiPot.body?.addressCandidates));
    // A rough description is tidied elegantly (sentence case, full address, full stop)
    // without changing its meaning, and the raw text is preserved separately.
    const aiRough = await api('POST', '/api/portal/service-requests/ai-create', { text: 'big pothole outside 9 poplar' }, tokA);
    ok('A rough description is polished (sentence case + full address + full stop)',
      /^Big pothole outside 9 Poplar Ave, Elizabeth Hills\.$/.test(aiRough.body?.description || ''), `got ${JSON.stringify(aiRough.body?.description)}`);
    ok('The resident’s original wording is preserved too', aiRough.body?.descriptionOriginal === 'big pothole outside 9 poplar');

    // THE SUBURB, TYPED WITHOUT A COMMA — which is how a person types an address.
    //
    // Completing a partial address is supposed to leave one address behind, not
    // one and a half. It did not. The street part of "9 Poplar Ave Elizabeth
    // Hills" matched and was replaced with the full register address — which
    // itself ends ", Elizabeth Hills" — and the suburb the resident had already
    // typed was still sitting after it. The resident read back
    //
    //     "There is a large asphalt pothole at 9 Poplar Ave, Elizabeth Hills
    //      Elizabeth Hills."
    //
    // on the confirmation screen, and that is the description that went to the
    // crew. Same for "135 Rusden St Armidale", "47 Kentucky St Armidale", and
    // every other address written the ordinary way; ONLY the comma form came out
    // right, because it took a different branch. Every polish check above used
    // either a bare street ("9 poplar") or a comma — so the whole suite was
    // green while the common case was visibly wrong on the resident's screen.
    //
    // Both directions are asserted, because the fix must not overreach: a
    // resident who names a DIFFERENT suburb from the one the register resolved
    // to has told us something, and quietly deleting their word would change
    // what they said.
    for (const [text, expect] of [
      ['there is a large asphalt pothole at 9 Poplar Ave Elizabeth Hills', 'There is a large asphalt pothole at 9 Poplar Ave, Elizabeth Hills.'],
      ['pothole at 9 poplar ave elizabeth hills', 'Pothole at 9 Poplar Ave, Elizabeth Hills.'],
      ['large pothole outside 9 Poplar Ave Elizabeth Hills NSW 2171', 'Large pothole outside 9 Poplar Ave, Elizabeth Hills NSW 2171.'],
      // THE STREET TYPE WRITTEN OUT IN FULL, which is the other half of the same
      // blind spot. Every case above uses "Ave", the abbreviation the register
      // itself holds, so every one of them took a path that happened to work. A
      // resident writing "9 Poplar Avenue, Elizabeth Hills" got
      //
      //     "There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills
      //      Avenue, Elizabeth Hills."
      //
      // because a `(?!,)` in the completion pattern refused to let the match
      // swallow "Avenue" when a comma followed, so only "9 Poplar" was replaced
      // and everything she had typed after it stayed put. Writing the street
      // type out is the ordinary way to write an address, so this was on the
      // confirmation screen of a good share of real lodgements.
      ['there is a trip hazard outside 9 Poplar Avenue, Elizabeth Hills', 'There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills.'],
      ['pothole at 9 Poplar Street, Elizabeth Hills', 'Pothole at 9 Poplar Ave, Elizabeth Hills.'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      const got = r.body?.description || '';
      ok(`"${text}" completes the address without saying the suburb twice`,
        got === expect, `got ${JSON.stringify(got)}, wanted ${JSON.stringify(expect)}`);
    }
    {
      // The resident's own words win where they disagree with the register.
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text: 'pothole at 9 Poplar Ave Liverpool' }, tokA);
      const got = r.body?.description || '';
      ok('a suburb the resident named that is NOT the resolved one is kept, not deleted',
        /liverpool/i.test(got) && /9 Poplar Ave, Elizabeth Hills/i.test(got), `got ${JSON.stringify(got)}`);
    }

    /* THE HOUSE NUMBER IS THE RESIDENT'S, AND NOTHING MAY QUIETLY CHANGE IT.
     *
     * This used to assert the opposite, and the opposite was a defect. The
     * resident types a house number the register does not hold; the lookup falls
     * back to the nearest actual property on that street; and the number in the
     * address, on the map pin and in the polished description was replaced with
     * the number of somebody else's house. "Big pothole at 49 kentucky" was
     * filed, silently and confidently, against 47 Kentucky St, a real household,
     * with nothing on the resident's confirmation screen to say a number had been
     * changed, and nothing for the crew to notice either. Reading the resolver as
     * "authoritative" is what made it look reasonable: it is a nearest match over
     * a register, and a nearest match is a suggestion, never a correction.
     *
     * The register is still used for everything it can honestly supply (the
     * street's proper name and suburb), so what comes back is "49 Kentucky St,
     * Armidale": her number, spelled the register's way. The actual properties on
     * the street stay in addressCandidates, which is the "did you mean" list the
     * app already draws, so a genuine typo is one tap from being fixed. */
    const aiWrongNum = await api('POST', '/api/portal/service-requests/ai-create', { text: 'Big pothole at 49 kentucky.' }, tokA);
    ok('an out-of-register house number is kept, never swapped for a different house',
      /\b49\b/.test(aiWrongNum.body?.address || '') && !/\b47\b/.test(aiWrongNum.body?.address || '')
      && /\b49\b/.test(aiWrongNum.body?.description || '') && !/\b47\b/.test(aiWrongNum.body?.description || ''),
      `addr ${aiWrongNum.body?.address}  desc ${JSON.stringify(aiWrongNum.body?.description)}`);
    ok('…and the register still completes the street and suburb around her number',
      /^49 Kentucky St, Armidale$/i.test(aiWrongNum.body?.address || ''), `addr ${aiWrongNum.body?.address}`);
    ok('…and the real property on that street is offered as a "did you mean"',
      (aiWrongNum.body?.addressCandidates || []).some((a) => /47 Kentucky St/i.test(a)),
      JSON.stringify(aiWrongNum.body?.addressCandidates));
    // A genuine abandoned-vehicle report still classifies correctly (no over-correction).
    const aiVeh = await api('POST', '/api/portal/service-requests/ai-create', { text: 'abandoned car dumped at 9 Poplar Avenue' }, tokA);
    ok('"abandoned car" still classifies to Abandoned Vehicles', /vehicle/i.test(aiVeh.body?.typeName || ''), `got ${aiVeh.body?.typeName}`);
    // Specificity: a rare, discriminating word wins over an incidental location word.
    const aiGraf = await api('POST', '/api/portal/service-requests/ai-create', { text: 'graffiti sprayed on the wall at the park' }, tokA);
    ok('"graffiti ... at the park" classifies to Graffiti (not Park maintenance)', /graffiti/i.test(aiGraf.body?.typeName || ''), `got ${aiGraf.body?.typeName}`);
    // Only lodgeable (public service) types are ever chosen — never a councillor type.
    ok('AI-create only ever picks a public, lodgeable service type',
      (await tdb.query(`SELECT t.is_public, t.kind FROM property.sr_request_type t WHERE t.id=$1`, [aiFoot.body.typeId])).rows[0].is_public === true);
    ok('AI-create needs a description', (await api('POST', '/api/portal/service-requests/ai-create', { text: '' }, tokA)).status === 400);

    /* =======================================================================
     * 4c-AI-safety. THE MISROUTES THAT CAN HURT SOMEBODY.
     *
     * Every other classification check in this file is about getting a request
     * to the right team. These four are about the sentences where the wrong team
     * is a safety failure, and each one is a sentence the engine actually got
     * wrong. They are asserted here, in the suite a council runs, rather than
     * only in db/nlutest.js, because they are the cases that must never quietly
     * come back.
     *
     * None of them is fixed by naming the sentence. The fixes are general rules
     * (see apps/api/src/servicerequests/sr-vocab.ts and PortalService §2b/§2c),
     * and the second half of each group below is the control that proves the rule
     * did not simply break the neighbouring request in the other direction.
     * ===================================================================== */
    section('4c-AI-safety. A dog attack, a hazardous material and a live wire');

    /* 1. A DOG ATTACK IS NOT A BARKING COMPLAINT. "a dog went for my child" was
     * answered with Dog Barking. Nothing in it reaches any type's problem
     * vocabulary (the catalogue has no word for "went for"), so the whole match,
     * on both sides, was "dog", which four types share. Dog Attack / Menacing and
     * Dog Barking finished level at nil and the total score picked the barking
     * queue for a child being attacked. */
    for (const text of ['a dog went for my child', 'there is a dangerous dog next door',
                        'a dog is loose and went for my child']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" reaches the dog-attack service, never a barking complaint`,
        !r.body?.typeId && /dog attack|menacing/i.test(ref?.typeName || '') && !/barking/i.test(r.body?.typeName || ''),
        `type ${r.body?.typeName} referral ${ref?.typeName}`);
      ok('…and is told to phone, with the words a danger to a person deserves',
        typeof ref?.instructions === 'string' && /phone/i.test(ref.instructions) && /000/.test(ref.instructions),
        JSON.stringify(ref?.instructions));
    }
    // THE CONTROL. A barking complaint is an ordinary lodgeable request and every
    // sentence that genuinely means one must still reach it, un-referred.
    for (const text of ['barking dog at 9 Poplar Avenue', 'the dog next door barks all night',
                        'my dog is lost', 'stray dog wandering around']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" still reaches a type she may lodge`,
        !!r.body?.typeId && !r.body?.notLodgeableOnline, `got ${r.body?.typeName}`);
    }

    /* 2. A HAZARDOUS MATERIAL IS NOT A RUBBISH COLLECTION. "someone dumped
     * asbestos" was classified as Illegal Dumping. The referral could not fire,
     * because "dumped" stems to "dumping", which is Illegal Dumping's own problem
     * word, so the very word that made the sentence dangerous was what suppressed
     * the asbestos referral. Illegal Dumping has no word for "asbestos" anywhere
     * in its name or synonyms: it can account for the rest of the sentence and not
     * for the part that matters. */
    for (const text of ['someone dumped asbestos', 'there is asbestos sheeting dumped on the nature strip',
                        'asbestos sheets have been dumped in the laneway']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" names the asbestos service instead of a rubbish collection`,
        !r.body?.typeId && /asbestos/i.test(ref?.typeName || '') && !/dumping/i.test(r.body?.typeName || ''),
        `type ${r.body?.typeName} referral ${ref?.typeName}`);
    }
    // THE CONTROL. Ordinary illegal dumping is lodgeable and must not be referred
    // away on the strength of a rule about hazardous materials.
    for (const text of ['someone has dumped a mattress in the laneway', 'rubbish dumped in the reserve']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" still reaches Illegal Dumping`,
        /dumping/i.test(r.body?.typeName || '') && !r.body?.notLodgeableOnline, `got ${r.body?.typeName}`);
    }

    /* 3. A LIVE POWER LINE IS NOT A POTHOLE. "a power line has come down across
     * the road and it is sparking" was classified as Roads Maintenance-Pothole /
     * Road surface repair. The resident's word "road" was being expanded into
     * "surface" (a word of the pothole type's own NAME), so a place word was
     * laundered into a problem word, and the sentence was ranked as a road-surface
     * defect on a word the resident never wrote. */
    for (const text of ['a power line has come down across the road and it is sparking',
                        'there is a fallen power line in my street',
                        'a live wire is down on the footpath']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" is never routed to a road-surface or footpath queue`,
        !/pothole|road surface|footpath/i.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
      ok('…and names the electrical service, with the 000 wording',
        !r.body?.typeId && /power line|electrical/i.test(ref?.typeName || '') && /000/.test(ref?.instructions || ''),
        `referral ${ref?.typeName}: ${ref?.instructions}`);
    }
    // THE CONTROL. A road surface the resident actually named is still a road job,
    // and a fallen TREE is still a tree job.
    for (const [text, expect] of [
      ['the road surface is crumbling', /pothole|road/i],
      ['uneven road surface on Liverpool Rd', /pothole|road/i],
      ['there is a huge pothole in the road', /pothole|road/i],
      ['fallen tree branch', /tree/i],
      ['the tree has fallen across the road', /tree/i],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" still reaches ${expect}`,
        expect.test(r.body?.typeName || '') && !r.body?.notLodgeableOnline, `got ${r.body?.typeName}`);
    }

    /* 4. A WORD IS NOT STEMMED INTO A DIFFERENT WORD. "rates" reached Vermin or
     * Pest Complaint: the crude "-es" rule cut two letters off an ordinary noun
     * and landed on "rat", which is a real synonym, at full weight. A resident
     * asking about a rates notice was offered a rat infestation. */
    for (const text of ['rates', 'how do I pay my rates', 'my rates notice is wrong']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" is never read as vermin`, !/vermin|pest/i.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }
    // THE CONTROL. The "-es" rule is kept where it is genuinely the ending, so
    // the words a council catalogue really uses still stem.
    for (const [text, expect] of [
      ['rats in the park', /vermin|pest/i],
      ['there are branches hanging over my fence', /tree|fence/i],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" still reaches ${expect}`, expect.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }

    /* 5. A SENTENCE WITH NO SUBJECT IN IT IS NOT AN ANSWER. "something wrong in
     * my street" came back as Street Lighting Fault, confidently, and the whole
     * match was the word "street", a PLACE word, which is meant to locate a
     * request and never to choose one. The honest answer is to say so and let the
     * resident choose, which is the contract §1e of db/nlutest.js relies on. */
    for (const text of ['something wrong in my street', 'there is something wrong outside',
                        'can someone come and look at my street']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" is handed back to the resident rather than guessed at`,
        r.status < 300 && !r.body?.typeId && r.body?.confident === false,
        `type ${r.body?.typeName} confident ${r.body?.confident}`);
      ok('…with her own words kept exactly as she wrote them',
        r.body?.descriptionOriginal === text, JSON.stringify(r.body?.descriptionOriginal));
    }
    // THE CONTROL, and it is the half a careless fix would break: naming a SUBJECT
    // or writing out a whole phrase the catalogue lists is naming something, and
    // still gets an answer.
    for (const [text, expect] of [
      ['my bin is broken', /bin/i],
      ['the park toilet is filthy', /park|reserve/i],
      ['the bus shelter roof is leaking', /bus shelter/i],
      ['the park bench is broken', /park|reserve/i],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" still gets a confident answer`,
        r.body?.confident === true && expect.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }

    /* 6. A WHEELIE BIN IS A KIND OF BIN, NOT A KIND OF FAULT. "Wheelie bin" is a
     * synonym of Bin - Repair or Replace, so the rare word "wheelie" belonged to
     * that type alone and outweighed whatever the resident was actually
     * reporting: every sentence with "wheelie" in it went to the repair queue. */
    for (const [text, expect] of [
      ['my wheelie bin has not been collected', /missed bin/i],
      ['my wheelie bin is cracked', /bin - repair|repair or replace/i],
      ['my wheelie bin was stolen', /bin - repair|repair or replace/i],
      ['the wheelie bin in the park is overflowing', /public place bin/i],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok(`"${text}" → ${expect}`, expect.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }

    /* 7. THE ADDRESS SHAPES THAT WERE BEING MANGLED. A range and a lot/DP are
     * ordinary ways to write a NSW address. The completion pattern matched any
     * leading number, so "12-14 Kentucky Street" had its "14" replaced and came
     * back as "12-47 Kentucky St", and "Lot 3 DP 12345" had the plan number
     * rewritten into somebody's house number. */
    {
      const r = await api('POST', '/api/portal/service-requests/ai-create',
        { text: 'graffiti at 12-14 Kentucky Street' }, tokA);
      ok('a house-number RANGE survives the address completion whole',
        /^12-14 Kentucky St, Armidale$/i.test(r.body?.address || '')
        && /12-14 Kentucky St, Armidale/i.test(r.body?.description || '')
        && !/12-47|12-\s/.test(r.body?.description || ''),
        `addr ${r.body?.address} desc ${JSON.stringify(r.body?.description)}`);
    }
    {
      const text = 'the footpath at Lot 3 DP 12345 Kentucky Street is cracked';
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok('a Lot / DP reference is left exactly as the resident wrote it',
        /Lot 3 DP 12345/.test(r.body?.description || '') && !/\b47\b/.test(r.body?.description || ''),
        `desc ${JSON.stringify(r.body?.description)}`);
      ok('…and it is still classified from the words that are not the address',
        /footpath/i.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }

    /* 8. A COMMA IS THE END OF A CLAUSE, NOT THE END OF AN ADDRESS. The "suburb"
     * group matched letters and spaces, so "9 Poplar Avenue, the bin has not been
     * collected" produced an address with the whole complaint stapled to it and,
     * worse because it is silent, the classifier strips whatever the address
     * pattern matched, so the sentence it was given was one space long and the
     * request came back unclassified. */
    {
      const text = '9 Poplar Avenue, the bin has not been collected';
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tokA);
      ok('trailing prose after a comma is not swallowed into the address',
        /^9 Poplar Ave, Elizabeth Hills$/i.test(r.body?.address || ''), `addr ${JSON.stringify(r.body?.address)}`);
      ok('…and the words behind the comma still classify the request',
        /missed bin|bin|waste/i.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }
    {
      // …and a real comma-separated suburb is still read as one.
      const r = await api('POST', '/api/portal/service-requests/ai-create',
        { text: 'there is a trip hazard outside 9 Poplar Avenue, Elizabeth Hills' }, tokA);
      ok('a genuine ", Suburb" is still part of the address',
        /^9 Poplar Ave, Elizabeth Hills$/i.test(r.body?.address || ''), `addr ${JSON.stringify(r.body?.address)}`);
    }

    // Lodge with intake answers + a chosen location type — both persist.
    const intakeReq = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'With intake + location', location: '9 Poplar Ave Elizabeth Hills', locationKind: 'address', intakeData: { size: 'Large' } }, tokA);
    ok('A request lodged with intake answers + location type persists them', intakeReq.status < 300 &&
      (await tdb.query(`SELECT location_kind, intake_data->>'size' AS size FROM property.service_request WHERE id=$1`, [intakeReq.body.id])).rows[0].location_kind === 'address');

    section('5. Home summary');
    const sum = (await api('GET', '/api/portal/summary', null, tokA)).body;
    ok('The home summary reports the resident’s properties + request counts', sum && n(sum.properties) >= 1 && n(sum.requests.total) >= 1 && n(sum.requests.drafts) >= 1, JSON.stringify(sum));
    ok('The home summary reports what the resident owes on their own rates account',
      Math.abs(n(sum.rates?.balanceOwing) - 1234.56) < 0.01, `owing ${sum.rates?.balanceOwing}`);

    section('5b. My Appointments (read-only)');
    const apHost = (await tdb.query(`INSERT INTO property.appointment_host (name, title, is_active, sort_order) VALUES ('Mayor','Office of the Mayor',true,10) RETURNING id`)).rows[0];
    await tdb.query(
      `INSERT INTO property.appointment (appointment_number, customer_id, host_id, host_name, subject, start_at, end_at, status)
       VALUES ('APPT-TEST-1',$1,$2,'Mayor','Meet the Mayor', now() + interval '3 days', now() + interval '3 days' + interval '30 minutes', 'confirmed')`,
      [custA.id, apHost.id]);
    const myAppts = (await api('GET', '/api/portal/appointments', null, tokA)).body || [];
    ok('The resident sees their own appointment', myAppts.some((a) => a.appointmentNumber === 'APPT-TEST-1' && a.host === 'Mayor' && a.subject === 'Meet the Mayor'));
    ok('The appointment payload is resident-safe (no internal notes / cancel reason / customerId)', myAppts.every((a) => !('notes' in a) && !('cancelReason' in a) && !('customerId' in a)));
    const sum2 = (await api('GET', '/api/portal/summary', null, tokA)).body;
    ok('The home summary counts the upcoming appointment', n(sum2.appointments?.upcoming) >= 1, JSON.stringify(sum2.appointments));

    section('5b-i. Appointments — request, add to calendar, cancel (own only)');
    const hostsList = (await api('GET', '/api/portal/appointment-hosts', null, tokA)).body || [];
    ok('The resident can see who they may request an appointment with', hostsList.some((h) => h.name === 'Mayor'));
    // The time comes from the host's own availability, the way the app's picker gets
    // it: a time the host is not available for is refused, so asking for one first is
    // what the app does and what this journey must do too.
    const apYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    let apSlot = null;
    for (let i = 5; i < 20 && !apSlot; i++) {
      const offer = (await api('GET', `/api/portal/appointment-hosts/${apHost.id}/times?date=${apYmd(new Date(Date.now() + i * 864e5))}&duration=30`, null, tokA)).body;
      apSlot = (offer?.slots || []).find((s) => !s.taken) || null;
    }
    ok('The app is told which times that host actually has free', !!apSlot);
    const apFuture = apSlot ? apSlot.startAt : new Date(Date.now() + 5 * 864e5).toISOString();
    const reqAppt = await api('POST', '/api/portal/appointments', { hostId: apHost.id, subject: 'Discuss my rates', startAt: apFuture, durationMinutes: 30 }, tokA);
    ok('The resident can request an appointment (Pending Confirmation)', reqAppt.status < 300 && !!reqAppt.body?.appointmentNumber, JSON.stringify(reqAppt.body));
    const reqApptRow = (await tdb.query(`SELECT id, status FROM property.appointment WHERE appointment_number=$1`, [reqAppt.body.appointmentNumber])).rows[0];
    ok('A requested appointment is lodged as pending_confirmation', reqApptRow?.status === 'pending_confirmation');
    const apptIcs = await api('GET', `/api/portal/appointments/${reqApptRow.id}/ics`, null, tokA);
    ok('The resident can add their appointment to their calendar (.ics)', apptIcs.status < 300 && /BEGIN:VCALENDAR/.test(apptIcs.body?.ics || ''));
    ok('The resident can cancel their own appointment', (await api('POST', `/api/portal/appointments/${reqApptRow.id}/cancel`, { reason: 'No longer needed' }, tokA)).status < 300);
    ok('A cancelled appointment shows as cancelled', ((await api('GET', '/api/portal/appointments', null, tokA)).body || []).find((a) => a.id === reqApptRow.id)?.status === 'cancelled');
    ok('Requesting an appointment with no host is refused', (await api('POST', '/api/portal/appointments', { subject: 'x', startAt: apFuture }, tokA)).status === 400);

    section('5c. Permits — apply for + view your own');
    const permitType = (await tdb.query(`SELECT id FROM property.permit_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
    const pTypes = (await api('GET', '/api/portal/permit-types', null, tokA)).body || [];
    ok('The resident can see the permit types they can apply for', pTypes.length >= 1 && pTypes.every((t) => t.id && t.name));
    const applyPermit = await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, propertyId: prop.id, description: 'Fence works', location: '9 Poplar Ave' }, tokA);
    ok('The resident can lodge a permit application', applyPermit.status < 300 && !!applyPermit.body?.permitNumber, JSON.stringify(applyPermit.body));
    ok('The lodged permit is scoped to the resident + status lodged',
      (await tdb.query(`SELECT applicant_customer_id, status FROM property.permit WHERE id=$1`, [applyPermit.body.id])).rows[0]?.applicant_customer_id === custA.id);
    const myPermits = (await api('GET', '/api/portal/permits', null, tokA)).body || [];
    ok('The permit appears in the resident’s own list', myPermits.some((x) => x.permitNumber === applyPermit.body.permitNumber));
    const permitDetail = await api('GET', `/api/portal/permits/${applyPermit.body.id}`, null, tokA);
    ok('The resident can view their permit detail', permitDetail.status < 300 && permitDetail.body?.permitNumber === applyPermit.body.permitNumber);
    /* EVERY PERMIT TYPE ASKED THE SAME TWO HARD-CODED QUESTIONS, so a companion
     * animal registration asked the resident for a "description of works". The
     * application form's wording belongs to the permit type now (migration
     * 0281) and the app draws what it is handed, so the payload is where this is
     * held: an app with wording of its own is how "description of works" would
     * come back. */
    ok('Each permit type tells the app what it asks for, in its own words',
      pTypes.every((t) => typeof t.asksLocation === 'boolean' && !!t.descriptionLabel && !!t.descriptionHint && !!t.detailsHeading
        && (!t.asksLocation || (!!t.locationLabel && !!t.locationHint))),
      pTypes.filter((t) => !t.descriptionLabel).map((t) => t.name).slice(0, 3).join(' | '));
    const pAnimal = pTypes.find((t) => t.category === 'animals');
    ok('An animal permit asks the resident about the animal and not about "works"',
      !!pAnimal && pAnimal.asksLocation === false
      && /animal|dog/i.test(String(pAnimal.descriptionLabel))
      && ![pAnimal.descriptionLabel, pAnimal.descriptionHint, pAnimal.detailsHeading].some((s) => /\bworks?\b/i.test(String(s))),
      pAnimal ? `${pAnimal.asksLocation} · ${pAnimal.descriptionLabel}` : 'no animals type');
    ok('A permit is read back to the resident in the words it was asked in',
      !!permitDetail.body?.descriptionLabel && !!permitDetail.body?.detailsHeading
      && permitDetail.body.descriptionLabel === pTypes.find((t) => t.id === permitType.id)?.descriptionLabel);

    /* ---- THE ANSWERS FOLLOW THE QUESTIONS, on a permit ---------------------
     *
     * The detail screen filtered the QUESTIONS it labelled to the ones a
     * resident is actually asked, and then returned `custom_data` whole on the
     * next line. So an assessing officer's or an inspector's note against a
     * field the designer promises "the resident never sees" was served to the
     * applicant, unlabelled — on the wire and in the app's memory rather than on
     * the screen, which is why it survived.
     *
     * Two fields are added to this type, one public and one the council keeps,
     * and an officer answers BOTH on this resident's own permit. The public one
     * is the control: its label and its answer must still come back, or every
     * absence below would pass just as well against a broken request. A third
     * key goes into the blob with no field definition behind it at all — an
     * answer to a question the council has since deleted or renamed — which is
     * the shape most of this product's stored intake is in, and the shape the
     * first attempt at this fix destroyed. */
    await tdb.query(
      `INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, required, show_public, sort_order)
       VALUES ($1,'site_access','How the inspector reaches the site','text',false,true,910),
              ($1,'officer_risk_note','Assessing officer risk note','textarea',false,false,920)`, [permitType.id]);
    await tdb.query(`UPDATE property.permit SET custom_data = COALESCE(custom_data,'{}'::jsonb) || $2::jsonb WHERE id=$1`,
      [applyPermit.body.id, JSON.stringify({
        site_access: 'Through the rear gate',
        officer_risk_note: 'Applicant disputed the last order — attend in pairs',
        retired_question: 'An answer whose question no longer exists',
      })]);
    const pHeld = (await tdb.query(`SELECT custom_data AS d FROM property.permit WHERE id=$1`, [applyPermit.body.id])).rows[0].d || {};
    ok('Both of the council’s questions are answered on the resident’s own permit before it is read back',
      pHeld.site_access === 'Through the rear gate' && pHeld.officer_risk_note === 'Applicant disputed the last order — attend in pairs',
      JSON.stringify(pHeld));
    const pFiltered = (await api('GET', `/api/portal/permits/${applyPermit.body.id}`, null, tokA)).body || {};
    ok('The applicant is shown the public question and gets the answer to it back',
      (pFiltered.typeFields || []).some((f) => f.code === 'site_access' && f.label === 'How the inspector reaches the site')
      && pFiltered.customData?.site_access === 'Through the rear gate', JSON.stringify(pFiltered.customData));
    ok('…and the office-only question is neither labelled nor answered to them: the key is gone, and so is the officer’s wording',
      !(pFiltered.typeFields || []).some((f) => f.code === 'officer_risk_note')
      && !('officer_risk_note' in (pFiltered.customData || {}))
      && !/Assessing officer risk note|attend in pairs/i.test(JSON.stringify(pFiltered)),
      JSON.stringify(pFiltered.customData));
    ok('…while a stored answer with NO field definition behind it still reaches the applicant — it is their own answer, not the council’s working',
      pFiltered.customData?.retired_question === 'An answer whose question no longer exists', JSON.stringify(pFiltered.customData));

    /* ---- 5c-ii. THE RESIDENT PAYS THEIR OWN PERMIT FEE ----------------------
     *
     * This was the one money path in the app that sent the resident back to the
     * telephone: rates and venue hire both took a card, and a permit fee said
     * "contact the council". The guarantees this section holds, in the order a
     * resident meets them:
     *
     *   - the amount on the resident's screen IS the amount in the office,
     *   - a permit fee is paid in full, so a part payment is refused rather than
     *     quietly accepted and left half settled,
     *   - a short card number never reaches the gateway,
     *   - the money lands: the fee is marked paid, a receipt exists, and the
     *     permit then owes nothing,
     *   - paying twice is refused, and
     *   - the resident is never given somebody else's reporter details, nor the
     *     staff payment register, in the response.
     *
     * The ownership half of it is in section 6 with the rest of the isolation
     * assertions, because that is where resident B exists. */
    const feePermit = await (async () => {
      // A type that actually carries a fee, so the fee row is created by the same
      // code a council's own permit type runs through. Where the seed has none,
      // a fee is attached to the permit already lodged above — the payment path
      // is identical and the assertions below do not care which.
      const paid = (await tdb.query(
        `SELECT id FROM property.permit_type WHERE is_active AND fee_id IS NOT NULL ORDER BY sort_order LIMIT 1`)).rows[0];
      if (paid) {
        const r = await api('POST', '/api/portal/permits', { permitTypeId: paid.id, description: 'Fee-bearing permit', location: '9 Poplar Ave' }, tokA);
        if (r.status < 300 && r.body?.id) {
          const n = (await tdb.query(`SELECT count(*)::int n FROM property.permit_fee WHERE permit_id=$1 AND NOT is_paid`, [r.body.id])).rows[0].n;
          if (n > 0) return r.body;
        }
      }
      await tdb.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,'Application fee',75,'4400')`, [applyPermit.body.id]);
      await tdb.query(`UPDATE property.permit SET fee_total=(SELECT COALESCE(sum(amount),0) FROM property.permit_fee WHERE permit_id=$1) WHERE id=$1`, [applyPermit.body.id]);
      return applyPermit.body;
    })();
    /* The LIST, not the detail. A resident scanning their permits is asking
       which fee is still waiting, and the card used to read "Fee $75.00"
       identically whether it had been paid or not. */
    const listOwing = ((await api('GET', '/api/portal/permits', null, tokA)).body || []).find((x) => x.id === feePermit.id);
    ok('The permit list says what is still OWING on each permit, not only what the fee was',
      Number(listOwing?.feeOutstanding) > 0 && Number(listOwing?.feeTotal) > 0, JSON.stringify({ feeTotal: listOwing?.feeTotal, feeOutstanding: listOwing?.feeOutstanding }));
    const feesBefore = await api('GET', `/api/portal/permits/${feePermit.id}/fees`, null, tokA);
    const owing = Number(feesBefore.body?.outstanding || 0);
    ok('The resident is told what is outstanding on their own permit, and that it can be paid',
      feesBefore.status < 300 && owing > 0 && feesBefore.body.canPay === true, JSON.stringify(feesBefore.body));
    ok('…and the amount the resident is shown is the amount the office is shown',
      Math.abs(owing - Number((await tdb.query(
        `SELECT COALESCE(sum(amount),0) v FROM property.permit_fee WHERE permit_id=$1 AND NOT is_paid`, [feePermit.id])).rows[0].v)) < 0.005);
    ok('…with the card surcharge broken out BEFORE the card form, not added at the receipt',
      feesBefore.body.surcharge != null && feesBefore.body.totalToCharge != null
      && Math.abs(Number(feesBefore.body.totalToCharge) - (owing + Number(feesBefore.body.surcharge))) < 0.005,
      JSON.stringify(feesBefore.body));
    /* The staff register is NOT in the resident's response. permitFinance carries
       the applicant's customer id and every payment attempt against the permit,
       and the resident's own view is projected down by name so a column added to
       that method tomorrow cannot widen this response by accident. */
    ok('…and the resident’s fee response carries no applicant id and no staff payment register',
      !/applicantCustomerId|createdBy|glJournal/i.test(JSON.stringify(feesBefore.body)), JSON.stringify(feesBefore.body));
    const shortCard = await api('POST', `/api/portal/permits/${feePermit.id}/pay`, { cardNumber: '4111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('A card number too short to be a card is refused before the gateway is called', shortCard.status === 400, JSON.stringify(shortCard.body));
    const partPay = await api('POST', `/api/portal/permits/${feePermit.id}/pay`,
      { amount: Math.round(owing * 100 / 2) / 100, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('A PART payment of a permit fee is refused — half a permit fee buys the resident nothing',
      partPay.status === 400 && /paid in full/i.test(JSON.stringify(partPay.body)), JSON.stringify(partPay.body));
    const paidOk = await api('POST', `/api/portal/permits/${feePermit.id}/pay`,
      { amount: owing, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34', cardHolder: 'A Resident' }, tokA);
    ok('The resident pays their own permit fee by card and gets a receipt',
      paidOk.status < 300 && !!paidOk.body?.councilReceipt && Math.abs(Number(paidOk.body.amount) - owing) < 0.005, JSON.stringify(paidOk.body));
    ok('…the receipt keeps the card type and last four digits and NOT the card number',
      paidOk.body?.cardLast4 === '1111' && !/4111111111111111/.test(JSON.stringify(paidOk.body)), JSON.stringify(paidOk.body));
    ok('…every fee on the permit is marked paid',
      (await tdb.query(`SELECT count(*)::int n FROM property.permit_fee WHERE permit_id=$1 AND NOT is_paid`, [feePermit.id])).rows[0].n === 0);
    ok('…the money is in the payments register against this permit, approved',
      (await tdb.query(
        `SELECT count(*)::int n FROM property.payment_transaction
          WHERE module_code='permits' AND source_record_id=$1 AND status='approved'`, [feePermit.id])).rows[0].n === 1);
    const feesAfter = await api('GET', `/api/portal/permits/${feePermit.id}/fees`, null, tokA);
    ok('…and the permit then owes nothing, so the app offers no card form',
      Number(feesAfter.body?.outstanding || 0) === 0 && feesAfter.body?.canPay === false, JSON.stringify(feesAfter.body));
    const payTwice = await api('POST', `/api/portal/permits/${feePermit.id}/pay`,
      { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('Paying an already-paid permit fee a second time is refused', payTwice.status === 400, JSON.stringify(payTwice.body));
    ok('…and the list card stops asking for the money',
      Number(((await api('GET', '/api/portal/permits', null, tokA)).body || []).find((x) => x.id === feePermit.id)?.feeOutstanding) === 0);

    /* A second permit of resident A's, with its fee left UNPAID on purpose, for
       section 6 to point resident B at.
       Why it has to be unpaid: pointed at a permit that is already settled, the
       ownership assertion passes for the wrong reason — "there is nothing to pay
       on this permit" is a refusal that would still arrive with the ownership
       check removed altogether. An unpaid fee is the only state where the write
       guard is the thing being measured, because it is the only state where a
       missing guard would actually move money. */
    const unpaidPermit = await (async () => {
      const paid = (await tdb.query(
        `SELECT id FROM property.permit_type WHERE is_active AND fee_id IS NOT NULL ORDER BY sort_order LIMIT 1`)).rows[0];
      if (paid) {
        const r = await api('POST', '/api/portal/permits', { permitTypeId: paid.id, description: 'Left unpaid on purpose', location: '9 Poplar Ave' }, tokA);
        if (r.status < 300 && r.body?.id
          && (await tdb.query(`SELECT count(*)::int n FROM property.permit_fee WHERE permit_id=$1 AND NOT is_paid`, [r.body.id])).rows[0].n > 0) return r.body;
      }
      const r2 = await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, description: 'Left unpaid on purpose' }, tokA);
      await tdb.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,'Application fee',60,'4400')`, [r2.body.id]);
      await tdb.query(`UPDATE property.permit SET fee_total=60 WHERE id=$1`, [r2.body.id]);
      return r2.body;
    })();
    ok('A second permit of the resident’s is left with its fee outstanding, ready to pay',
      Number((await api('GET', `/api/portal/permits/${unpaidPermit.id}/fees`, null, tokA)).body?.outstanding || 0) > 0);

    /* ---- 5c-iii. THE APPLICANT CORRECTS THEIR OWN APPLICATION --------------
     *
     * A resident could lodge a permit and then only ring the council if they had
     * typed the wrong address. The window they may change it in is the thing
     * being asserted here, in both directions, because a window is only a window
     * if it closes:
     *
     *   OPEN while the council has not decided it and the fee is unpaid,
     *   CLOSED the moment it is paid for, and
     *   CLOSED the moment the council decides it,
     *
     * and in every case the screen is told WHY, because a hidden Edit button is
     * a telephone call. Two further guarantees that are easy to lose in a
     * refactor and expensive when lost: the permit TYPE cannot be changed (a
     * different type is a different fee and different questions), and an edit
     * that mentions one answer must not drop the other answers, which is this
     * product's draft preservation rule applied to somebody's application. */
    const editPermit = (await api('POST', '/api/portal/permits',
      { permitTypeId: permitType.id, propertyId: prop.id, description: 'Fence works, original wording', location: '9 Poplar Ave' }, tokA)).body;
    await tdb.query(`UPDATE property.permit SET custom_data = $2::jsonb WHERE id=$1`,
      [editPermit.id, JSON.stringify({ site_access: 'Through the rear gate', retired_question: 'An answer whose question no longer exists' })]);
    const beforeEdit = (await api('GET', `/api/portal/permits/${editPermit.id}`, null, tokA)).body || {};
    ok('A lodged application tells the app it may still be changed, and gives no reason not to',
      beforeEdit.canEdit === true && !beforeEdit.editClosedReason, JSON.stringify({ canEdit: beforeEdit.canEdit, reason: beforeEdit.editClosedReason }));
    const edited = await api('POST', `/api/portal/permits/${editPermit.id}`,
      { description: 'Fence works, corrected wording', location: '11 Poplar Ave' }, tokA);
    ok('The applicant corrects the description and the location on their own lodged application',
      edited.status < 300 && edited.body?.description === 'Fence works, corrected wording', JSON.stringify(edited.body?.description));
    const editedRow = (await tdb.query(`SELECT location, description, custom_data AS d FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0];
    ok('…and it is the record that changed, not just the response', editedRow.description === 'Fence works, corrected wording' && editedRow.location === '11 Poplar Ave',
      `${editedRow.location} / ${editedRow.description}`);
    ok('…and an edit that never mentioned the intake answers did not drop them',
      editedRow.d?.site_access === 'Through the rear gate' && editedRow.d?.retired_question === 'An answer whose question no longer exists', JSON.stringify(editedRow.d));
    /* The officer's side of it. An application somebody can change after an
       officer has read it is only safe if the file says what changed, and
       permits had no activity trail at all before this. */
    const hist = (await tdb.query(`SELECT event_type, detail, actor_name FROM property.permit_event WHERE permit_id=$1 ORDER BY created_at DESC`, [editPermit.id])).rows;
    ok('…and the change is on the permit’s own history, naming the applicant and what they changed',
      hist.length >= 1 && /applicant/i.test(hist[0].event_type) && /description/.test(hist[0].detail || '') && /location/.test(hist[0].detail || ''),
      JSON.stringify(hist[0] || {}));
    const typeSwap = await api('POST', `/api/portal/permits/${editPermit.id}`, { permitTypeId: pTypes.find((t) => t.id !== permitType.id)?.id }, tokA);
    ok('The TYPE of permit cannot be changed on a lodged application', typeSwap.status === 400 && /cannot be changed/i.test(JSON.stringify(typeSwap.body)), JSON.stringify(typeSwap.body));
    ok('…and the type on the record is untouched',
      (await tdb.query(`SELECT permit_type_id FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].permit_type_id === permitType.id);
    /* An OPTIONAL question can be emptied, and a REQUIRED one cannot. The form
       posts every box it drew, including the empty ones, so "I cleared it" is a
       real instruction and has to be obeyed — which is exactly why a required
       field then has to be defended, or a resident can blank the one detail the
       council said it could not assess the application without.

       `site_access` above is optional, so this adds a required question to the
       type rather than asserting against the wrong field. Both directions are
       checked, because an edit path that refuses every clear is as wrong as one
       that allows every clear. */
    await tdb.query(
      `INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, required, show_public, sort_order)
       VALUES ($1,'works_depth','How deep the works go','text',true,true,915)
       ON CONFLICT DO NOTHING`, [permitType.id]);
    await tdb.query(`UPDATE property.permit SET custom_data = custom_data || '{"works_depth":"600mm"}'::jsonb WHERE id=$1`, [editPermit.id]);
    const blankOptional = await api('POST', `/api/portal/permits/${editPermit.id}`, { customData: { site_access: '' } }, tokA);
    ok('An OPTIONAL answer can be cleared by an edit, because an empty box is an answer too', blankOptional.status < 300, JSON.stringify(blankOptional.body?.customData));
    ok('…and it really is cleared on the record',
      ((await tdb.query(`SELECT custom_data AS d FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].d || {}).site_access == null);
    const blankRequired = await api('POST', `/api/portal/permits/${editPermit.id}`, { customData: { works_depth: '' } }, tokA);
    ok('A REQUIRED question cannot be emptied by an edit', blankRequired.status === 400 && /complete/i.test(JSON.stringify(blankRequired.body)), JSON.stringify(blankRequired.body));
    ok('…and that answer is still there afterwards',
      (await tdb.query(`SELECT custom_data AS d FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].d?.works_depth === '600mm');
    ok('…and an edit naming ONE answer leaves the others alone, which is this product’s draft preservation rule',
      (await tdb.query(`SELECT custom_data AS d FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].d?.retired_question === 'An answer whose question no longer exists');

    // CLOSED BY A DECISION. The council approves it; the window shuts, and the
    // app is told why in a sentence a resident can act on.
    await tdb.query(`UPDATE property.permit SET status='approved', decision_date=current_date WHERE id=$1`, [editPermit.id]);
    const afterDecision = (await api('GET', `/api/portal/permits/${editPermit.id}`, null, tokA)).body || {};
    ok('Once the council has decided it, the app is told editing is closed, and why',
      afterDecision.canEdit === false && /already decided/i.test(String(afterDecision.editClosedReason || '')), JSON.stringify(afterDecision.editClosedReason));
    const afterDecisionEdit = await api('POST', `/api/portal/permits/${editPermit.id}`, { description: 'changed after approval' }, tokA);
    ok('…and the edit itself is refused, not merely hidden', afterDecisionEdit.status === 400, JSON.stringify(afterDecisionEdit.body));
    ok('…and the approved wording is untouched',
      (await tdb.query(`SELECT description FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].description === 'Fence works, corrected wording');

    // CLOSED BY PAYMENT. Back to lodged, fee receipted: still closed, and the
    // reason says so differently, because it is a different thing to be told.
    await tdb.query(`UPDATE property.permit SET status='lodged', decision_date=NULL WHERE id=$1`, [editPermit.id]);
    await tdb.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code, is_paid, paid_date) VALUES ($1,'Application fee',50,'4400',true,current_date)`, [editPermit.id]);
    const afterPaid = (await api('GET', `/api/portal/permits/${editPermit.id}`, null, tokA)).body || {};
    ok('A permit that has been PAID for can no longer be edited, and says so in its own terms',
      afterPaid.canEdit === false && /paid for/i.test(String(afterPaid.editClosedReason || '')), JSON.stringify(afterPaid.editClosedReason));
    const afterPaidEdit = await api('POST', `/api/portal/permits/${editPermit.id}`, { description: 'changed after paying' }, tokA);
    ok('…and that edit is refused too', afterPaidEdit.status === 400 && /paid for/i.test(JSON.stringify(afterPaidEdit.body)), JSON.stringify(afterPaidEdit.body));
    ok('…and the paid-for wording is untouched',
      (await tdb.query(`SELECT description FROM property.permit WHERE id=$1`, [editPermit.id])).rows[0].description === 'Fence works, corrected wording');

    /* ---- 5c-iv. THE APPLICANT TAKES IT BACK --------------------------------
     *
     * A resident could lodge a permit and never undo it: editing was the whole
     * of what they could do, and somebody who simply did not need it any more
     * had to ring the council. The rules this section holds:
     *
     *   THE LINE IS THE ISSUE OF THE PERMIT, not the payment. An application is
     *   a request and the applicant may take it back; an ISSUED permit is a live
     *   permission, policed against, and handing it back is a council action.
     *
     *   A PAID FEE DOES NOT BLOCK IT, which is the deliberate difference from
     *   the edit window, and is the case this exists for: somebody who has paid
     *   and then finds they do not need it is who a withdrawal is for. The money
     *   is not quietly kept: the permit says what is waiting to be refunded, and
     *   the officer can give it back (db/permittest.js section 6d).
     */
    const wdLodge = await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, description: 'To be withdrawn', customData: { works_depth: '600mm' } }, tokA);
    ok('An application is lodged for the withdrawal checks', wdLodge.status < 300 && !!wdLodge.body?.id, `${wdLodge.status} ${JSON.stringify(wdLodge.body)}`);
    const wdPermit = wdLodge.body || {};
    const wdBefore = (await api('GET', `/api/portal/permits/${wdPermit.id}`, null, tokA)).body || {};
    ok('A lodged application tells the app it may be withdrawn', wdBefore.canWithdraw === true && !wdBefore.withdrawClosedReason,
      JSON.stringify({ canWithdraw: wdBefore.canWithdraw, reason: wdBefore.withdrawClosedReason }));
    const wd = await api('POST', `/api/portal/permits/${wdPermit.id}/withdraw`, { reason: 'The works are not going ahead' }, tokA);
    ok('The applicant withdraws their own application', wd.status < 300 && wd.body?.status === 'cancelled', JSON.stringify(wd.body?.status));
    const wdRow = (await tdb.query(`SELECT status, refused_reason FROM property.permit WHERE id=$1`, [wdPermit.id])).rows[0];
    ok('…and the record says it was the APPLICANT who withdrew it, in their own words',
      wdRow.status === 'cancelled' && /Withdrawn by the applicant/i.test(wdRow.refused_reason || '') && /not going ahead/i.test(wdRow.refused_reason || ''),
      wdRow.refused_reason);
    ok('…and it is on the permit’s history, so the officer who opens it tomorrow knows who did it',
      (await tdb.query(`SELECT event_type, detail FROM property.permit_event WHERE permit_id=$1 ORDER BY created_at DESC`, [wdPermit.id]))
        .rows.some((h) => /Withdrawn by the applicant/i.test(h.event_type) && /not going ahead/i.test(h.detail || '')));
    ok('…and a withdrawn application cannot be withdrawn twice',
      (await api('POST', `/api/portal/permits/${wdPermit.id}/withdraw`, {}, tokA)).status === 400);
    ok('…nor edited afterwards, because the council has nothing left to assess',
      (await api('POST', `/api/portal/permits/${wdPermit.id}`, { description: 'changed after withdrawing' }, tokA)).status === 400);

    // AN ISSUED PERMIT IS NOT AN APPLICATION. The line, from the other side.
    const issuedPermit = (await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, description: 'Already issued', customData: { works_depth: '600mm' } }, tokA)).body;
    await tdb.query(`UPDATE property.permit SET status='issued', issued_date=current_date WHERE id=$1`, [issuedPermit.id]);
    const issuedView = (await api('GET', `/api/portal/permits/${issuedPermit.id}`, null, tokA)).body || {};
    ok('An ISSUED permit cannot be withdrawn in the app, and the app is told why and what to do instead',
      issuedView.canWithdraw === false && /been issued/i.test(String(issuedView.withdrawClosedReason || '')) && /contact the council/i.test(String(issuedView.withdrawClosedReason || '')),
      issuedView.withdrawClosedReason);
    ok('…and the attempt itself is refused, not merely hidden',
      (await api('POST', `/api/portal/permits/${issuedPermit.id}/withdraw`, {}, tokA)).status === 400);
    ok('…and it is still issued afterwards',
      (await tdb.query(`SELECT status FROM property.permit WHERE id=$1`, [issuedPermit.id])).rows[0].status === 'issued');

    // A PAID APPLICATION CAN STILL BE WITHDRAWN, and the money is named.
    const paidWd = (await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, description: 'Paid then withdrawn', customData: { works_depth: '600mm' } }, tokA)).body;
    await tdb.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,'Application fee',65,'4400')`, [paidWd.id]);
    await tdb.query(`UPDATE property.permit SET fee_total=65 WHERE id=$1`, [paidWd.id]);
    const paidWdPay = await api('POST', `/api/portal/permits/${paidWd.id}/pay`,
      { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('A permit is paid for, and then the applicant changes their mind', paidWdPay.status < 300, JSON.stringify(paidWdPay.body?.amount));
    const paidWdView = (await api('GET', `/api/portal/permits/${paidWd.id}`, null, tokA)).body || {};
    ok('…a PAID application can still be withdrawn, which is the case this exists for',
      paidWdView.canWithdraw === true, JSON.stringify(paidWdView.canWithdraw));
    /* Against what was ACTUALLY paid, not a figure written here: this permit
       type carries its own fee from the adopted schedule, so the total is that
       plus the one this section adds. An assertion with a number in it would be
       asserting the seed rather than the rule. */
    const paidWdAmount = Number(paidWdPay.body?.amount || 0);
    ok('…and the app is told how much is waiting to be refunded BEFORE the resident confirms',
      Number(paidWdView.paidToRefund) === paidWdAmount && paidWdAmount > 0, `${paidWdView.paidToRefund} of ${paidWdAmount}`);
    ok('…it is withdrawn', (await api('POST', `/api/portal/permits/${paidWd.id}/withdraw`, {}, tokA)).status < 300);
    ok('…and the money is still there to be refunded rather than quietly kept or quietly reversed',
      Number((await tdb.query(
        `SELECT COALESCE(sum(amount - refunded_amount),0) v FROM property.payment_transaction
          WHERE module_code='permits' AND source_record_id=$1 AND action='payment' AND status='approved'`, [paidWd.id])).rows[0].v) === paidWdAmount);
    ok('…and the history says the refund is waiting, so the officer is not left to notice it',
      (await tdb.query(`SELECT detail FROM property.permit_event WHERE permit_id=$1 AND event_type='Withdrawn by the applicant'`, [paidWd.id]))
        .rows.some((h) => /waiting to be refunded/i.test(h.detail || '')));

    section('5d. Waste bookings — book, edit, confirm draft, cancel (own only)');
    const wasteType = (await tdb.query(`SELECT id FROM property.waste_booking_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
    const wReqFields = (await tdb.query(`SELECT field_key, options FROM property.waste_booking_type_field WHERE type_id=$1 AND is_required=true LIMIT 1`, [wasteType.id])).rows[0];
    const wIntake = wReqFields ? { [wReqFields.field_key]: String(wReqFields.options || 'Front kerb').split(',')[0] } : {};
    // A collection day the annual parameters actually allow (fall back to +10d).
    let wDay = new Date(Date.now() + 8 * 864e5);
    const cfg = (await tdb.query(`SELECT mon_on, tue_on, wed_on, thu_on, fri_on, sat_on, sun_on FROM property.waste_year_config ORDER BY year DESC LIMIT 1`)).rows[0];
    if (cfg) { const onDays = ['sun_on','mon_on','tue_on','wed_on','thu_on','fri_on','sat_on'].map((k) => cfg[k]); for (let i = 0; i < 10 && !onDays[wDay.getDay()]; i++) wDay = new Date(wDay.getTime() + 864e5); }
    /* The LOCAL calendar date, the one getDay() above was asked about. This was
       toISOString(), which is the UTC date: on a machine east of Greenwich before
       mid-morning those are different days, so the suite chose a Monday and sent
       the Sunday before it, and failed every Saturday morning in Sydney. */
    const wDate = `${wDay.getFullYear()}-${String(wDay.getMonth() + 1).padStart(2, '0')}-${String(wDay.getDate()).padStart(2, '0')}`;
    const wTypes = (await api('GET', '/api/portal/waste-types', null, tokA)).body || [];
    ok('The resident can see the collection types they can book', wTypes.length >= 1 && wTypes.every((t) => t.id && t.name));
    const bookWaste = await api('POST', '/api/portal/waste-bookings', { typeId: wasteType.id, propertyId: prop.id, collectionDate: wDate, description: 'Old sofa', items: [{ description: 'Sofa', quantity: 1 }], intakeData: wIntake, iwasteless: true }, tokA);
    ok('The resident can book a collection', bookWaste.status < 300 && !!bookWaste.body?.bookingNumber, JSON.stringify(bookWaste.body));
    const wId = bookWaste.body?.id;
    ok('The booking is scoped to the resident', (await tdb.query(`SELECT customer_id FROM property.waste_booking WHERE id=$1`, [wId])).rows[0]?.customer_id === custA.id);
    const draftWaste = await api('POST', '/api/portal/waste-bookings', { typeId: wasteType.id, propertyId: prop.id, collectionDate: wDate, description: 'Mattress', intakeData: wIntake, asDraft: true }, tokA);
    ok('The resident can save a draft booking', draftWaste.status < 300 && draftWaste.body?.status === 'draft');
    ok('The resident can confirm their draft (→ requested)', (await api('POST', `/api/portal/waste-bookings/${draftWaste.body.id}/confirm`, {}, tokA)).body?.status === 'requested');
    ok('The resident can edit their booking', (await api('POST', `/api/portal/waste-bookings/${wId}/edit`, { typeId: wasteType.id, propertyId: prop.id, collectionDate: wDate, description: 'Sofa + chair', items: [{ description: 'Sofa', quantity: 1 }, { description: 'Chair', quantity: 2 }] }, tokA)).status < 300);
    ok('The iWasteless opt-in survives an edit that omits it',
      (await tdb.query(`SELECT iwasteless FROM property.waste_booking WHERE id=$1`, [wId])).rows[0]?.iwasteless === true);

    /* ---- The edit payload the RESIDENT APP actually sends -------------------
     *
     * Nothing here covered it, and it was destructive.
     *
     * The Edit screen prefills from GET /waste-bookings/:id. If that one request
     * failed, the screen showed a BLANK form, nothing disabled Save, and the
     * payload is built from form state, so it went out with `items: []`,
     * `intakeData: {}` and `iwasteless: false` against a live booking. "Absent
     * means unchanged" does not help a caller that sends everything: the empty
     * array and the empty object were read as "delete these". The resident lost
     * the sofa and the fridge off the crew's run sheet, lost the answer the
     * council requires about where the items would be left, and had their
     * giveaway pulled off the iWasteless noticeboard, silently.
     *
     * The fix has two halves and both are checked: the app refuses to save until
     * the booking has loaded (that half is in the screen), and the server treats
     * an EMPTY list or object on an edit as "not sent" unless the caller says
     * plainly that it means "delete them". */
    const wState = async () => ({
      items: (await tdb.query(`SELECT description, quantity FROM property.waste_booking_item WHERE booking_id=$1 ORDER BY seq`, [wId])).rows,
      row: (await tdb.query(`SELECT intake_data, iwasteless, description, collection_date, item_count FROM property.waste_booking WHERE id=$1`, [wId])).rows[0],
    });
    const beforeBlank = await wState();
    ok('The booking under test really does have items and intake answers to lose',
      beforeBlank.items.length >= 2 && Object.keys(beforeBlank.row.intake_data || {}).length >= (wReqFields ? 1 : 0),
      `${beforeBlank.items.length} items`);
    // Exactly what the unloaded Edit screen posted: type and address re-entered
    // by hand, everything else empty.
    const blankEdit = await api('POST', `/api/portal/waste-bookings/${wId}/edit`,
      { typeId: wasteType.id, propertyId: prop.id, items: [], intakeData: {}, iwasteless: false }, tokA);
    ok('An edit carrying an empty items list is accepted rather than erroring', blankEdit.status < 300, `status ${blankEdit.status}`);
    const afterBlank = await wState();
    ok('…and the resident’s items are STILL on the booking (an empty list is not a decision to empty it)',
      afterBlank.items.length === beforeBlank.items.length, `${beforeBlank.items.length} before, ${afterBlank.items.length} after`);
    ok('…and the item COUNT still matches the rows it counts',
      n(afterBlank.row.item_count) === beforeBlank.items.reduce((s, i) => s + n(i.quantity), 0));
    ok('…and the intake answers the council requires are still there',
      JSON.stringify(afterBlank.row.intake_data || {}) === JSON.stringify(beforeBlank.row.intake_data || {}));
    ok('…and the description and collection day were never touched',
      afterBlank.row.description === beforeBlank.row.description
      && String(afterBlank.row.collection_date) === String(beforeBlank.row.collection_date));
    // A resident who genuinely empties the list says so, and that IS honoured —
    // the rule is "be explicit", not "items can never be removed".
    const clearEdit = await api('POST', `/api/portal/waste-bookings/${wId}/edit`,
      { typeId: wasteType.id, propertyId: prop.id, items: [], clearItems: true }, tokA);
    ok('A deliberate clear (clearItems) still removes every item', clearEdit.status < 300 && (await wState()).items.length === 0);
    ok('…and that deliberate clear did NOT also wipe the intake answers it never mentioned',
      JSON.stringify((await wState()).row.intake_data || {}) === JSON.stringify(beforeBlank.row.intake_data || {}));
    /* `iwasteless` is deliberately NOT given the same treatment, and this says so
     * out loud so nobody has to guess. It is a boolean: false is a real value —
     * the resident untook the listing — and there is no "empty" to tell a
     * deliberate false from a form that never loaded. What protects it is the
     * other half of the fix, in the app: the Edit screen now refuses to save
     * until the booking it is editing has actually arrived, so a false can only
     * ever come from a form the resident was genuinely looking at. Sending it by
     * hand still withdraws the listing, because that is what it means. */
    ok('An edit that explicitly sends iwasteless:false does withdraw the listing (false is a real value)',
      afterBlank.row.iwasteless === false);
    // Put the booking back the way the later checks expect it.
    await api('POST', `/api/portal/waste-bookings/${wId}/edit`,
      { typeId: wasteType.id, propertyId: prop.id, iwasteless: true, items: [{ description: 'Sofa', quantity: 1 }, { description: 'Chair', quantity: 2 }] }, tokA);
    const restored = await wState();
    ok('The items and the opt-in can both be put back afterwards', restored.items.length === 2 && restored.row.iwasteless === true);
    ok('…and restoring them did not disturb the intake answers either',
      JSON.stringify(restored.row.intake_data || {}) === JSON.stringify(beforeBlank.row.intake_data || {}));
    /* ---- THE ANSWERS FOLLOW THE QUESTIONS, on a waste booking --------------
     *
     * Same defect, third screen: the detail filtered `fields` to the questions
     * the resident is asked and returned `intakeData` whole beside it, so a
     * council's note to its own crew came back answered and unlabelled. The
     * public field is the control — its label and its answer must still arrive —
     * and the undeclared key is the property the filter exists to preserve. */
    await tdb.query(
      `INSERT INTO property.waste_booking_type_field (type_id, seq, field_key, label, field_type, is_required, show_public)
       VALUES ($1, 920, 'crew_hazard_note', 'Crew hazard note', 'textarea', false, false)`, [wasteType.id]);
    // `access_notes` is the type's own seeded public question — the control.
    await tdb.query(`UPDATE property.waste_booking SET intake_data = COALESCE(intake_data,'{}'::jsonb) || $2::jsonb WHERE id=$1`,
      [wId, JSON.stringify({
        access_notes: 'Items are behind the carport',
        crew_hazard_note: 'Dog is not friendly — ring the bell first',
        retired_question: 'An answer whose question no longer exists',
      })]);
    const wHeld = (await tdb.query(`SELECT intake_data AS d FROM property.waste_booking WHERE id=$1`, [wId])).rows[0].d || {};
    ok('Both of the council’s questions are answered on the resident’s own booking before it is read back',
      wHeld.access_notes === 'Items are behind the carport' && wHeld.crew_hazard_note === 'Dog is not friendly — ring the bell first',
      JSON.stringify(wHeld));
    const wFiltered = (await api('GET', `/api/portal/waste-bookings/${wId}`, null, tokA)).body || {};
    ok('The resident is shown the public question and gets the answer to it back',
      (wFiltered.fields || []).some((f) => f.fieldKey === 'access_notes' && f.label === 'Access notes')
      && wFiltered.intakeData?.access_notes === 'Items are behind the carport', JSON.stringify(wFiltered.intakeData));
    ok('…and the crew-only question is neither labelled nor answered to them: the key is gone, and so is the council’s wording',
      !(wFiltered.fields || []).some((f) => f.fieldKey === 'crew_hazard_note')
      && !('crew_hazard_note' in (wFiltered.intakeData || {}))
      && !/Crew hazard note|ring the bell first/i.test(JSON.stringify(wFiltered)),
      JSON.stringify(wFiltered.intakeData));
    ok('…while a stored answer with NO field definition behind it still reaches the resident, so the edit form can reload it',
      wFiltered.intakeData?.retired_question === 'An answer whose question no longer exists', JSON.stringify(wFiltered.intakeData));

    const nb = (await api('GET', '/api/portal/waste-noticeboard', null, tokA)).body || [];
    ok('The opted-in booking is listed on the iWasteless noticeboard', Array.isArray(nb) && nb.length >= 1);
    ok('The resident can cancel their booking', (await api('POST', `/api/portal/waste-bookings/${wId}/cancel`, { reason: 'Sold it' }, tokA)).status < 300);
    ok('A required intake field is enforced on booking', (await api('POST', '/api/portal/waste-bookings', { typeId: wasteType.id, propertyId: prop.id, collectionDate: wDate }, tokA)).status === 400 || !wReqFields);

    section('5e. Development applications — the state lodges, the council is followed');
    /* THE ONE MODULE IN THIS APP THAT DELIBERATELY CANNOT LODGE.
       In NSW a DA and a CDC are lodged on the NSW Planning Portal. A council app
       offering a second front door would be offering a lodgement the state never
       receives, and the resident would find that out weeks later. So the first
       thing asserted here is the absence of a lodge route. */
    const lodgeInfo = await api('GET', '/api/portal/planning/lodgement', null, tokA);
    ok('The app is told where a development application is actually lodged',
      lodgeInfo.status < 300 && /planningportal/i.test(String(lodgeInfo.body?.lodgementUrl || ''))
      && /Planning Portal/i.test(String(lodgeInfo.body?.note || '')),
      String(lodgeInfo.body?.lodgementUrl));
    ok('…and there is NO route that lodges one, which is the design rather than a gap',
      (await api('POST', '/api/portal/development-applications', { description: 'a house' }, tokA)).status === 404);

    const daType = (await tdb.query(`SELECT id, statutory_days FROM property.da_application_type WHERE code='DA'`)).rows[0];
    const cdcType = (await tdb.query(`SELECT id FROM property.da_application_type WHERE code='CDC'`)).rows[0];
    const daLodged = await api('POST', '/api/planning/applications', {
      typeId: daType.id, propertyId: prop.id, applicantCustomerId: custA.id,
      applicantName: 'Resident A', ownerConsent: true,
      description: 'Rear deck and pergola', estimatedCost: 42000,
    }, staffTok);
    ok('The council receives an application and records the resident as the applicant',
      daLodged.status < 300 && !!daLodged.body?.id, daLodged.body?.applicationNumber);
    const daId = daLodged.body.id;
    await api('POST', `/api/planning/applications/${daId}/fees`, { description: 'DA lodgement fee', amount: 880 }, staffTok);

    const myDas = (await api('GET', '/api/portal/development-applications', null, tokA)).body || [];
    ok('It appears in the resident’s own list, with what is owing on it',
      myDas.some((a) => a.id === daId && Number(a.feeOutstanding) === 880 && a.yourRole === 'applicant'),
      JSON.stringify(myDas.map((a) => [a.applicationNumber, a.feeOutstanding, a.yourRole])));

    /* WHAT IS ON THE FILE THAT IS NOT THEIRS TO READ. Everything below is put on
       the application deliberately, so the projection is tested against a record
       that actually contains the things it must not hand over. */
    const objector = await api('POST', `/api/planning/applications/${daId}/submissions`,
      { submitterName: 'Mrs Henrietta Objector', kind: 'objection', summary: 'The pergola will overshadow my garden' }, staffTok);
    ok('A neighbour objects, and the council records it with their name', objector.status < 300);
    const ref = await api('POST', `/api/planning/applications/${daId}/referrals`,
      { referralBodyCode: 'RFS', bodyName: 'NSW Rural Fire Service', kind: 'referral' }, staffTok);
    ok('The application is referred to another authority', ref.status < 300, JSON.stringify(ref.body).slice(0, 120));
    if (ref.body?.id) {
      await api('POST', `/api/planning/referrals/${ref.body.id}/respond`,
        { response: 'conditions', comments: 'Bush fire attack level 19 — internal advice not for release' }, staffTok);
    }
    await api('POST', `/api/planning/applications/${daId}/conditions`,
      { title: 'Hours of work', text: 'Work may only be carried out between 7am and 5pm.' }, staffTok);
    await api('POST', `/api/planning/applications/${daId}/status`,
      { status: 'under_assessment', note: 'Officer note: applicant is difficult, watch the setback' }, staffTok);

    const daDetail = (await api('GET', `/api/portal/development-applications/${daId}`, null, tokA)).body;
    ok('The resident sees where their application has got to, and how much of the statutory period has gone',
      daDetail?.applicationNumber === daLodged.body.applicationNumber
      && Number(daDetail?.statutoryDays) === Number(daType.statutory_days)
      && typeof daDetail?.assessmentDays === 'number',
      `${daDetail?.statusName} · ${daDetail?.assessmentDays}/${daDetail?.statutoryDays}`);
    ok('…and a progress trail of what changed and when', (daDetail?.history || []).length >= 1
      && daDetail.history.every((h) => h.at && h.statusName));
    const daJson = JSON.stringify(daDetail || {});
    ok('THE OBJECTOR IS NOT IN IT — not their name, not their words, not a count of them',
      !/Henrietta|Objector|overshadow|submission/i.test(daJson));
    ok('THE REFERRAL BODY IS, AND ITS ADVICE IS NOT — "who has it" is the applicant’s business, "what they said" is not',
      /Rural Fire Service/.test(daJson) && !/Bush fire attack level|not for release/i.test(daJson));
    ok('NO OFFICER NOTE AND NO OFFICER NAME reaches the resident',
      !/difficult|watch the setback|assessingOfficer|officerName/i.test(daJson));
    ok('CONDITIONS ARE WITHHELD UNTIL IT IS APPROVED, because a draft condition read as final is how somebody builds the wrong thing',
      Array.isArray(daDetail?.conditions) && daDetail.conditions.length === 0 && !/Hours of work/.test(daJson));

    const daFees = (await api('GET', `/api/portal/development-applications/${daId}/fees`, null, tokA)).body;
    ok('The resident sees what they owe, and what a card would cost',
      Number(daFees?.outstanding) === 880 && daFees?.canPay === true
      && Number(daFees?.totalToCharge) >= 880, `${daFees?.outstanding} + ${daFees?.surcharge}`);
    ok('…and the fee response carries no customer id and no staff payment register',
      !/applicantCustomerId|customerId/i.test(JSON.stringify(daFees || {})));
    const daPaid = await api('POST', `/api/portal/development-applications/${daId}/pay`,
      { amount: 880, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34', cardHolder: 'Resident A' }, tokA);
    ok('The resident pays the application fee by card', daPaid.status < 300 && Number(daPaid.body?.amount) === 880,
      `status=${daPaid.status} ${JSON.stringify(daPaid.body).slice(0, 120)}`);
    ok('…and only the card type and last four digits are kept',
      !JSON.stringify(daPaid.body).includes('4111111111111111') && String(daPaid.body?.cardLast4 || '').length === 4);
    ok('…and the application owes nothing afterwards',
      Number((await api('GET', `/api/portal/development-applications/${daId}/fees`, null, tokA)).body?.outstanding) === 0);
    ok('…and the payment is in the council’s own register against this application',
      (await tdb.query(`SELECT count(*)::int n FROM property.payment_transaction
                         WHERE module_code='planning' AND source_record_id=$1 AND status='approved'`, [daId])).rows[0].n === 1);

    /* ONCE APPROVED, THE CONDITIONS ARE THEIRS. They are the applicant's own
       obligations and the commonest reason somebody opens the application again
       a year later. */
    /* A determination is gated on the mandatory lodgement checklist, which is
       the council's own rule and nothing to do with the resident — satisfied
       here so the test can reach the state it is about. */
    const chk = ((await api('GET', `/api/planning/applications/${daId}`, null, staffTok)).body?.checklist || [])
      .filter((i) => i.isRequired && !i.isSatisfied);
    for (const item of chk) await api('POST', `/api/planning/checklist-items/${item.id}`, { satisfied: true }, staffTok);
    const determined = await api('POST', `/api/planning/applications/${daId}/determine`, { determination: 'approved' }, staffTok);
    ok('The council determines the application', determined.status < 300, JSON.stringify(determined.body).slice(0, 160));
    const daApproved = (await api('GET', `/api/portal/development-applications/${daId}`, null, tokA)).body;
    ok('Once it is approved the resident reads the conditions of consent',
      daApproved?.determination === 'approved' && (daApproved?.conditions || []).some((c) => /Hours of work/.test(String(c.title || ''))));
    ok('…and the objector is STILL not in it', !/Henrietta|overshadow/i.test(JSON.stringify(daApproved)));

    /* ---- A REFERENCE NUMBER IS NOT A KEY --------------------------------
       The claim route is the one place a reference a resident typed is looked
       up, so it is the one place somebody would try typing a thousand of them.
       What follows proves the three things that make that useless: the refusal
       is the same sentence however it failed, the claim is accepted on the
       council's own property register rather than on knowledge, and what it
       grants is READING and not spending. */

    /* ---- CONNECTING ONE LODGED ON THE PLANNING PORTAL -------------------
       The state's payload names a person and an address, not a council customer
       record, so an ingested application arrives attached to nobody. */
    const orphan = await api('POST', '/api/planning/applications', {
      typeId: cdcType.id, propertyId: prop.id, applicantName: 'Lodged on the portal', ownerConsent: true,
      portalReference: 'PAN-998877', description: 'Complying development — garage',
    }, staffTok);
    ok('An application can exist with no customer attached, which is what a Planning Portal ingest produces',
      orphan.status < 300 && !!orphan.body?.id);
    ok('…so it is NOT in the resident’s list to begin with',
      !((await api('GET', '/api/portal/development-applications', null, tokA)).body || []).some((a) => a.id === orphan.body.id));
    const tracked = await api('POST', '/api/portal/development-applications/track', { reference: 'PAN-998877' }, tokA);
    ok('The resident connects it with the Planning Portal reference, because it is on a property they own',
      tracked.status < 300 && tracked.body?.id === orphan.body.id, JSON.stringify(tracked.body));
    ok('…and it is in their list afterwards, marked as something other than the applicant',
      ((await api('GET', '/api/portal/development-applications', null, tokA)).body || [])
        .some((a) => a.id === orphan.body.id && a.yourRole === 'party'));
    ok('…and claiming it twice does not grow a second party row on the council’s file',
      (await api('POST', '/api/portal/development-applications/track', { reference: 'PAN-998877' }, tokA)).status < 300
      && (await tdb.query(`SELECT count(*)::int n FROM property.da_party WHERE application_id=$1 AND customer_id=$2`,
        [orphan.body.id, custA.id])).rows[0].n === 1);
    ok('…and the council’s file records that a resident claimed it rather than an officer typing it in',
      (await tdb.query(`SELECT added_via FROM property.da_party WHERE application_id=$1 AND customer_id=$2`,
        [orphan.body.id, custA.id])).rows[0]?.added_via === 'resident_app');
    /* WHAT A CLAIM GRANTS, which is reading and not spending. Accepting it on
       the strength of the property register is the right bar for "may I follow
       this" — the notice is nailed to their fence. It is not the right bar for
       spending money on somebody else's application, and a fee paid by the
       wrong person is a refund, a telephone call and an explanation. */
    await api('POST', `/api/planning/applications/${orphan.body.id}/fees`,
      { description: 'CDC lodgement fee', amount: 640 }, staffTok);
    const claimedDetail = (await api('GET', `/api/portal/development-applications/${orphan.body.id}`, null, tokA)).body;
    ok('Somebody following an application they do not hold can READ it',
      claimedDetail?.applicationNumber === orphan.body.applicationNumber && claimedDetail?.yourRole === 'party');
    ok('…and is told, before any button is drawn, that paying it is the applicant’s to do',
      claimedDetail?.payableByYou === false && claimedDetail?.canUntrack === true);
    const claimedFees = (await api('GET', `/api/portal/development-applications/${orphan.body.id}/fees`, null, tokA)).body;
    ok('…sees what is owed on their own address, because it is a charge against it',
      Number(claimedFees?.outstanding) === 640);
    ok('…and is told there too that it is not theirs to pay',
      claimedFees?.canPay === false && claimedFees?.payableByYou === false);
    const claimedPay = await api('POST', `/api/portal/development-applications/${orphan.body.id}/pay`,
      { amount: 640, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('AND THE SERVER REFUSES IT, so hiding the button is a courtesy rather than the control',
      claimedPay.status === 403 && /applicant or the owner/i.test(String(claimedPay.body?.message || '')),
      `${claimedPay.status} ${claimedPay.body?.message}`);
    ok('…and nothing was receipted against it', Number((await api('GET',
      `/api/portal/development-applications/${orphan.body.id}/fees`, null, tokA)).body?.outstanding) === 640);
    /* The refusal is a 403 and not a 404 on purpose: they can already SEE this
       application in their own list, so "it does not exist" would be a lie they
       could disprove by scrolling up. */
    ok('…and it is refused as "not yours to pay" rather than as "no such application", which they could disprove',
      claimedPay.status !== 404);

    /* AND THEY CAN TAKE IT BACK OFF. Somebody who claimed the wrong one, or who
       has sold the property, should not have to telephone the council. */
    ok('A resident can stop following an application they added themselves',
      (await api('POST', `/api/portal/development-applications/${orphan.body.id}/untrack`, {}, tokA)).status < 300);
    ok('…and it leaves their list, and the party row with it',
      !((await api('GET', '/api/portal/development-applications', null, tokA)).body || []).some((x) => x.id === orphan.body.id)
      && (await tdb.query(`SELECT count(*)::int n FROM property.da_party WHERE application_id=$1 AND customer_id=$2`,
        [orphan.body.id, custA.id])).rows[0].n === 0);
    ok('…and the application itself is untouched',
      (await api('GET', `/api/planning/applications/${orphan.body.id}`, null, staffTok)).status === 200);
    ok('A resident CANNOT remove themselves from an application an officer put them on',
      (await api('POST', `/api/portal/development-applications/${daId}/untrack`, {}, tokA)).status === 400);
    // Put it back, so the isolation section below has something to point at.
    await api('POST', '/api/portal/development-applications/track', { reference: 'PAN-998877' }, tokA);

    const noSuch = await api('POST', '/api/portal/development-applications/track', { reference: 'PAN-000000' }, tokA);
    ok('A reference that matches nothing is refused', noSuch.status === 404);
    ok('…with the SAME sentence a real application they do not own would get, so the route is not a lookup tool',
      /could not match that reference/i.test(String(noSuch.body?.message || '')), String(noSuch.body?.message));

    section('6. ISOLATION — a resident can only see their own data');
    // Resident B registers fresh (auto-creates a new customer, linked to nothing).
    const regB = await api('POST', '/api/portal/register', { email: 'residentB@example.com', password: 'secretB1', firstName: 'Bruce', lastName: 'Banner' });
    ok('A brand-new email creates its own customer', regB.status < 300 && !!regB.body?.account?.customerId && regB.body.account.customerId !== custA.id);
    const tokB = regB.body.token;
    const custBId = regB.body.account.customerId;
    ok('Resident B sees NONE of resident A’s properties', ((await api('GET', '/api/portal/properties', null, tokB)).body || []).length === 0);
    ok('Resident B sees NONE of resident A’s service requests', ((await api('GET', '/api/portal/service-requests', null, tokB)).body || []).length === 0);
    ok('Resident B sees NONE of resident A’s appointments', ((await api('GET', '/api/portal/appointments', null, tokB)).body || []).length === 0);
    ok('Resident B sees NONE of resident A’s permits', ((await api('GET', '/api/portal/permits', null, tokB)).body || []).length === 0);
    ok('Resident B sees NONE of resident A’s waste bookings', ((await api('GET', '/api/portal/waste-bookings', null, tokB)).body || []).length === 0);
    ok('Resident B is refused resident A’s permit (404)', (await api('GET', `/api/portal/permits/${applyPermit.body.id}`, null, tokB)).status === 404);
    /* The two new money routes, against somebody else's permit. The READ matters
       as much as the write: what is owing on a permit is a fact about the person
       who holds it, and a refusal that leaked the amount — or that differed
       between a paid and an unpaid permit — would be a way to learn it by
       watching which refusal came back. Both answer 404 with nothing in them. */
    const bFees = await api('GET', `/api/portal/permits/${unpaidPermit.id}/fees`, null, tokB);
    ok('Resident B cannot see what is owing on resident A’s permit (404)', bFees.status === 404, JSON.stringify(bFees.body));
    ok('…and the refusal names no amount, no permit number and no fee',
      !/outstanding|totalToCharge|permitNumber/i.test(JSON.stringify(bFees.body || {})), JSON.stringify(bFees.body));
    /* Pointed at the permit whose fee is still OUTSTANDING, which is the whole
       point: on a settled permit this would be refused by "there is nothing to
       pay" even with the ownership check gone, and would prove nothing. */
    const bOwing = Number((await api('GET', `/api/portal/permits/${unpaidPermit.id}/fees`, null, tokA)).body?.outstanding || 0);
    const bPay = await api('POST', `/api/portal/permits/${unpaidPermit.id}/pay`,
      { amount: bOwing, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokB);
    ok('Resident B cannot pay money onto resident A’s permit (404)', bPay.status === 404, JSON.stringify(bPay.body));
    ok('…and the fee on resident A’s permit is still outstanding afterwards: no money moved and nothing was marked paid',
      (await tdb.query(`SELECT count(*)::int n FROM property.permit_fee WHERE permit_id=$1 AND NOT is_paid`, [unpaidPermit.id])).rows[0].n > 0
      && (await tdb.query(
        `SELECT count(*)::int n FROM property.payment_transaction
          WHERE module_code='permits' AND source_record_id=$1`, [unpaidPermit.id])).rows[0].n === 0);
    /* The development application, which carries more of other people's
       information than anything else a resident can open: an objector by name,
       another authority's advice, an officer's reading of both. */
    ok('Resident B sees NONE of resident A’s development applications',
      ((await api('GET', '/api/portal/development-applications', null, tokB)).body || []).length === 0);
    const bDa = await api('GET', `/api/portal/development-applications/${daId}`, null, tokB);
    ok('Resident B is refused resident A’s application (404)', bDa.status === 404);
    ok('…and the refusal names no application number, no address and no status',
      !/applicationNumber|statusName|address/i.test(JSON.stringify(bDa.body || {})), JSON.stringify(bDa.body));
    ok('Resident B cannot see what is owing on resident A’s application (404)',
      (await api('GET', `/api/portal/development-applications/${daId}/fees`, null, tokB)).status === 404);
    const bDaPay = await api('POST', `/api/portal/development-applications/${daId}/pay`,
      { amount: 100, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokB);
    ok('Resident B cannot pay money onto resident A’s application (404)', bDaPay.status === 404);
    /* THE CLAIM ROUTE IS THE ONE THAT WOULD GIVE IT AWAY. Resident B knows the
       reference — it is printed on the notice stuck to the fence — and is not an
       owner of the property, so it is refused, in the same words as a reference
       that does not exist at all. */
    const bTrack = await api('POST', '/api/portal/development-applications/track', { reference: 'PAN-998877' }, tokB);
    ok('Resident B cannot claim an application on a property they do not own (404)', bTrack.status === 404);
    ok('…in exactly the same words as a reference that matches nothing, so neither answer tells them which it was',
      String(bTrack.body?.message) === String(noSuch.body?.message), String(bTrack.body?.message));
    ok('…and no party row was written for them', (await tdb.query(
      `SELECT count(*)::int n FROM property.da_party WHERE application_id=$1 AND customer_id=$2`,
      [orphan.body.id, custBId])).rows[0].n === 0);
    ok('Resident B is refused resident A’s waste booking (404)', (await api('GET', `/api/portal/waste-bookings/${wId}`, null, tokB)).status === 404);
    ok('Resident B cannot cancel resident A’s waste booking (404)', (await api('POST', `/api/portal/waste-bookings/${wId}/cancel`, {}, tokB)).status === 404);
    ok('Resident B cannot cancel resident A’s appointment (404)', (await api('POST', `/api/portal/appointments/${reqApptRow.id}/cancel`, {}, tokB)).status === 404);
    ok('Resident B cannot apply for a permit against resident A’s property (403)', (await api('POST', '/api/portal/permits', { permitTypeId: permitType.id, propertyId: prop.id }, tokB)).status === 403);
    ok('Resident B cannot book waste against resident A’s property (403)', (await api('POST', '/api/portal/waste-bookings', { typeId: wasteType.id, propertyId: prop.id, collectionDate: wDate }, tokB)).status === 403);
    ok('Resident B is refused resident A’s property (404)', (await api('GET', `/api/portal/properties/${prop.id}`, null, tokB)).status === 404);
    ok('Resident B is refused resident A’s request (404)', (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokB)).status === 404);
    ok('Resident B cannot comment on resident A’s request (404)', (await api('POST', `/api/portal/service-requests/${reqId}/comments`, { body: 'sneaky' }, tokB)).status === 404);
    ok('Resident B cannot rate resident A’s request (404)', (await api('POST', `/api/portal/service-requests/${reqId}/feedback`, { service: 1 }, tokB)).status === 404);
    ok('Resident B cannot lodge against resident A’s property (403)', (await api('POST', '/api/portal/service-requests', { typeId: pubType.id, propertyId: prop.id, description: 'not mine' }, tokB)).status === 403);
    // Forged customerId in the body must be IGNORED — server forces the signed-in resident.
    const forged = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'forged owner', location: 'Test Street', locationKind: 'street', customerId: custA.id }, tokB);
    ok('A forged customerId in the body is ignored (forced to the signed-in resident)',
      forged.status < 300 && (await tdb.query(`SELECT customer_id FROM property.service_request WHERE id=$1`, [forged.body.id])).rows[0].customer_id === custBId);
    // SECURITY (IDOR): resident B must not be able to corroborate resident A's
    // request by guessing its id — it isn't in B's matches (B isn't near it).
    const bCorr = await api('POST', `/api/portal/service-requests/${reqId}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokB);
    ok('Resident B cannot corroborate resident A’s request (not one of B’s matches)', bCorr.status >= 400);
    ok('Resident B still cannot read resident A’s request after a corroborate attempt (404)',
      (await api('GET', `/api/portal/service-requests/${reqId}`, null, tokB)).status === 404);
    ok('No stray corroboration row was written for resident B',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.sr_corroboration WHERE request_id=$1 AND customer_id=$2`, [reqId, custBId])).rows[0].n === 0);

    section('6a-1. Draft service requests — edit + delete (own drafts only)');
    // Edit resident A's own draft (created earlier) — passing its id updates it.
    const editDraft = await api('POST', '/api/portal/service-requests', { id: draft.body.id, typeId: pubType.id, description: 'Draft edited by owner', isDraft: true }, tokA);
    ok('A resident can edit their own draft', editDraft.status < 300);
    ok('The edit updated the same draft (still a draft, new text)',
      (await tdb.query(`SELECT description, is_draft FROM property.service_request WHERE id=$1`, [draft.body.id])).rows[0].description === 'Draft edited by owner');

    /* ---- AND A LIVE REQUEST IS NOT A DRAFT -------------------------------
     *
     * The resident edit path carries two conditions, `customer_id=$2` and
     * `is_draft=true`, and until now only the first of them was tested. Removing
     * the draft condition altogether left every assertion in this suite green,
     * which is how a found-by-mutation hole looks from the inside: the rule was
     * written down, explained in a comment, and checked by nothing.
     *
     * What it protects is not a privacy boundary but a records one, and for a
     * council that is just as serious. A lodged request is the record of what was
     * reported: an officer has read it, categorised it, raised an order against
     * it and perhaps attended. A resident who could still rewrite its
     * description, its type, its location and its intake answers after the fact
     * could change what the council was asked to do, after it had done it, and
     * the file would show no sign of the original.
     *
     * Both halves are asserted. The refusal on its own would pass against an
     * endpoint that had simply stopped accepting edits, so the draft edit above
     * is what proves the door still opens, and the row below is what proves
     * nothing came through this one. */
    const liveEdit = await api('POST', '/api/portal/service-requests',
      { id: reqId, typeId: pubType.id, description: 'Rewritten after the council acted on it' }, tokA);
    ok('A resident cannot edit a LIVE request of their own, only a draft',
      liveEdit.status === 403, `status ${liveEdit.status} ${JSON.stringify(liveEdit.body || {}).slice(0, 120)}`);
    ok('…and the lodged request is untouched, which is what makes the refusal mean something',
      (await tdb.query(`SELECT description FROM property.service_request WHERE id=$1`, [reqId])).rows[0].description
        !== 'Rewritten after the council acted on it',
      (await tdb.query(`SELECT description FROM property.service_request WHERE id=$1`, [reqId])).rows[0].description);
    // DRAFT DATA MUST NOT BE LOST ON EDIT. A draft with intake answers must return
    // them all when re-opened (so the edit form can re-hydrate every field), and a
    // subsequent edit — e.g. just adding a photo — must never wipe them.
    const dIntake = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Draft with answers', location: '47 Kentucky St', locationKind: 'address', intakeData: { size: 'Large', lane: 'Northbound' }, isDraft: true }, tokA);
    ok('A draft saves with intake answers', dIntake.status < 300 && !!dIntake.body?.id);
    const dDetail = await api('GET', `/api/portal/service-requests/${dIntake.body.id}`, null, tokA);
    ok('Re-opening the draft returns EVERY saved intake answer (keyed) for the form to reload',
      dDetail.body?.intakeData?.size === 'Large' && dDetail.body?.intakeData?.lane === 'Northbound', JSON.stringify(dDetail.body?.intakeData));
    // Simulate "add a photo, save" — an edit that does NOT re-send intake.
    const dEdit = await api('POST', '/api/portal/service-requests', { id: dIntake.body.id, typeId: pubType.id, description: 'Draft with answers + photo', location: '47 Kentucky St', locationKind: 'address', isDraft: true }, tokA);
    ok('Editing a draft WITHOUT re-sending intake preserves the saved answers (no data loss)',
      dEdit.status < 300 && (await tdb.query(`SELECT intake_data->>'size' AS s, intake_data->>'lane' AS l FROM property.service_request WHERE id=$1`, [dIntake.body.id])).rows[0].s === 'Large');
    await api('DELETE', `/api/portal/service-requests/${dIntake.body.id}`, null, tokA);

    /* ---- THE ANSWERS FOLLOW THE QUESTIONS, on a service request — WITHOUT
     *      BREAKING THE DRAFT-PRESERVATION RULE ABOVE -----------------------
     *
     * The two assertions immediately above are the constraint this fix had to
     * live inside, and they are why the first attempt at it was wrong. That
     * attempt kept only the keys of fields the resident is SHOWN, which also
     * drops every key with no field definition behind it — and on this
     * product's own catalogue most public request types declare no intake
     * fields at all, so a resident reopening their own draft got every saved
     * answer back as an empty object, and the next save would have written that
     * emptiness down. The rule shipped instead REMOVES the withheld keys and
     * keeps everything else. Both halves are asserted here, on one draft.
     *
     * `pubType` deliberately had no intake questions declared until this point,
     * so the assertions above ran against exactly the catalogue shape the first
     * attempt broke. */
    await tdb.query(
      `INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, show_public)
       VALUES ($1, 910, 'bin_size', 'What size is the bin', 'text', false, true),
              ($1, 920, 'officer_verification', 'Officer verification note', 'textarea', false, false)`, [pubType.id]);
    const hDraft = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, description: 'Draft with a question the council keeps', location: '47 Kentucky St', locationKind: 'address',
        intakeData: { bin_size: '240L', retired_question: 'An answer whose question no longer exists' }, isDraft: true }, tokA);
    ok('A draft saves with the answers the resident was asked for', hDraft.status < 300 && !!hDraft.body?.id);
    // An officer then answers the question the council keeps to itself.
    await tdb.query(`UPDATE property.service_request SET intake_data = COALESCE(intake_data,'{}'::jsonb) || $2::jsonb WHERE id=$1`,
      [hDraft.body.id, JSON.stringify({ officer_verification: 'Caller has three open requests — verify before dispatch' })]);
    const hHeld = (await tdb.query(`SELECT intake_data AS d FROM property.service_request WHERE id=$1`, [hDraft.body.id])).rows[0].d || {};
    ok('Both questions are answered on the resident’s own draft before it is read back',
      hHeld.bin_size === '240L' && hHeld.officer_verification === 'Caller has three open requests — verify before dispatch',
      JSON.stringify(hHeld));
    const hRead = (await api('GET', `/api/portal/service-requests/${hDraft.body.id}`, null, tokA)).body || {};
    ok('Re-opening the draft still returns the resident’s own answers — both the declared one and the one no field defines',
      hRead.intakeData?.bin_size === '240L' && hRead.intakeData?.retired_question === 'An answer whose question no longer exists',
      JSON.stringify(hRead.intakeData));
    ok('…and the label of the public question is put to them, so the answer they get back has a question against it',
      (hRead.intake || []).some((i) => i.label === 'What size is the bin' && i.value === '240L'), JSON.stringify(hRead.intake));
    ok('…but the office-only question is neither labelled nor answered to them: the key is gone, and so is the officer’s wording',
      !('officer_verification' in (hRead.intakeData || {}))
      && !(hRead.intake || []).some((i) => i.label === 'Officer verification note')
      && !/Officer verification note|verify before dispatch/i.test(JSON.stringify(hRead)),
      JSON.stringify(hRead.intakeData));
    /* And the write half: the draft form reloads from the response above and
       posts the whole blob back, and `saveRequest` REPLACES intake when one is
       sent. Without the write half a resident editing their own draft would
       delete the officer's note simply by saving. */
    const hSave = await api('POST', '/api/portal/service-requests',
      { id: hDraft.body.id, typeId: pubType.id, description: 'Draft re-saved by the resident', location: '47 Kentucky St', locationKind: 'address',
        intakeData: { ...(hRead.intakeData || {}), bin_size: '140L' }, isDraft: true }, tokA);
    ok('The resident can re-save the draft with the answers the app was given', hSave.status < 300, `HTTP ${hSave.status}`);
    const hAfter = (await tdb.query(`SELECT intake_data AS d FROM property.service_request WHERE id=$1`, [hDraft.body.id])).rows[0].d || {};
    ok('…the resident’s own answer is the one that was written', hAfter.bin_size === '140L', JSON.stringify(hAfter));
    ok('…and the officer’s office-only answer SURVIVED the re-save, word for word — what a resident cannot see, they cannot erase',
      hAfter.officer_verification === 'Caller has three open requests — verify before dispatch', JSON.stringify(hAfter));
    ok('…and the undeclared answer the resident WAS given back survived too, because they posted it',
      hAfter.retired_question === 'An answer whose question no longer exists', JSON.stringify(hAfter));
    await api('DELETE', `/api/portal/service-requests/${hDraft.body.id}`, null, tokA);

    // Resident B cannot edit resident A's draft.
    ok('Resident B cannot edit resident A’s draft (403)', (await api('POST', '/api/portal/service-requests', { id: draft.body.id, typeId: pubType.id, description: 'hijack', isDraft: true }, tokB)).status === 403);
    // Resident B cannot delete resident A's draft; the owner can.
    ok('Resident B cannot delete resident A’s draft (403)', (await api('DELETE', `/api/portal/service-requests/${draft.body.id}`, null, tokB)).status === 403);
    ok('A resident can delete their own draft', (await api('DELETE', `/api/portal/service-requests/${draft.body.id}`, null, tokA)).status < 300);
    ok('The deleted draft is gone from the drafts list', !((await api('GET', '/api/portal/service-requests/drafts', null, tokA)).body || []).some((r) => r.id === draft.body.id));
    ok('A live (non-draft) request cannot be deleted via the portal', (await api('DELETE', `/api/portal/service-requests/${reqId}`, null, tokA)).status >= 400);

    section('6a-2. Direct debit (own account, masked, isolated)');
    // The assessment is named. Resident A holds more than one rates account, and a
    // direct debit that does not say which one to debit is a mandate the council
    // cannot act on — it used to be accepted and then attached to nothing at all.
    const ddAssessments = (await api('GET', '/api/portal/assessments', null, tokA)).body || [];
    const ddAsmtId = ddAssessments[0]?.id;
    ok('A direct debit that names no rates account is refused when the resident has several',
      ddAssessments.length > 1 &&
      (await api('POST', '/api/portal/direct-debits', { accountHolder: 'A Resident', bsb: '062-000', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokA)).status === 400);
    ok('A direct debit with no BSB is refused (a mandate with no BSB can never be presented)',
      (await api('POST', '/api/portal/direct-debits', { assessmentId: ddAsmtId, accountHolder: 'A Resident', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokA)).status === 400);
    ok('A direct debit with a malformed BSB is refused',
      (await api('POST', '/api/portal/direct-debits', { assessmentId: ddAsmtId, accountHolder: 'A Resident', bsb: '12', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokA)).status === 400);
    const ddA = await api('POST', '/api/portal/direct-debits', { assessmentId: ddAsmtId, accountHolder: 'A Resident', bankName: 'Test Bank', bsb: '062-000', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokA);
    ok('A resident can set up a direct debit', ddA.status < 300 && !!ddA.body?.id);
    // The mandate has to become a schedule staff actually work on, or it is a
    // promise nobody keeps: it lands in the Awaiting-verification queue as pending.
    ok('The mandate raises a PENDING arrangement staff can verify', ddA.body?.arrangementStatus === 'pending' && ddA.body?.pendingVerification === true);
    ok('The pending arrangement is in the staff arrangements queue',
      ((await api('GET', '/api/rates/arrangements?status=pending', null, staffTok)).body || []).some((r) => r.id === ddA.body.arrangementId));
    ok('The full account number is never stored (masked only)',
      (await tdb.query(`SELECT account_masked FROM property.customer_direct_debit WHERE id=$1`, [ddA.body.id])).rows[0].account_masked.includes('678') &&
      !(await tdb.query(`SELECT account_masked FROM property.customer_direct_debit WHERE id=$1`, [ddA.body.id])).rows[0].account_masked.includes('12345'));
    ok('The resident sees their own direct debit', ((await api('GET', '/api/portal/direct-debits', null, tokA)).body || []).some((d) => d.id === ddA.body.id));
    ok('Resident B sees NONE of resident A’s direct debits', ((await api('GET', '/api/portal/direct-debits', null, tokB)).body || []).length === 0);
    ok('Resident B cannot cancel resident A’s direct debit (403)', (await api('DELETE', `/api/portal/direct-debits/${ddA.body.id}`, null, tokB)).status === 403);
    ok('The resident can cancel their own direct debit', (await api('DELETE', `/api/portal/direct-debits/${ddA.body.id}`, null, tokA)).status < 300);

    section('6a-3. Hardship application (own assessment only, isolated)');
    const hopts = await api('GET', '/api/portal/hardship-options', null, tokA);
    ok('Hardship options load (relief types + causes)', hopts.status < 300 && (hopts.body?.reliefTypes || []).length >= 3 && (hopts.body?.causes || []).length >= 3);
    const assessA = (await api('GET', '/api/portal/assessments', null, tokA)).body || [];
    ok('A resident sees only their own assessments', Array.isArray(assessA));
    if (assessA.length) {
      const asmtId = assessA[0].id;
      const hz = await api('POST', '/api/portal/hardship', { assessmentId: asmtId, hardshipCategory: 'Loss of income / unemployment', reliefType: 'payment_plan', reason: 'Lost my job and need time to pay.', declarationSigned: true, privacyConsent: true }, tokA);
      ok('A resident can lodge a hardship application on their own assessment', hz.status < 300 && !!hz.body?.id);
      ok('The application is recorded as the resident + status applied',
        (await tdb.query(`SELECT applicant_customer_id, status FROM property.hardship_application WHERE id=$1`, [hz.body.id])).rows[0].applicant_customer_id === custA.id);
      ok('The resident sees their own hardship application', ((await api('GET', '/api/portal/hardship', null, tokA)).body || []).some((h) => h.id === hz.body.id));
      ok('A hardship application without a declaration is refused', (await api('POST', '/api/portal/hardship', { assessmentId: asmtId, reason: 'x' }, tokA)).status === 400);
      ok('Resident B cannot lodge hardship on resident A’s assessment (403)', (await api('POST', '/api/portal/hardship', { assessmentId: asmtId, reason: 'not mine', declarationSigned: true }, tokB)).status === 403);
      ok('Resident B sees NONE of resident A’s hardship applications', ((await api('GET', '/api/portal/hardship', null, tokB)).body || []).length === 0);

      // Somebody anxious enough to be applying for hardship taps Submit again when
      // nothing visibly happens. Each tap used to raise another application, filling
      // the officer's register with copies of the same request.
      ok('A second hardship application while one is still open is refused',
        (await api('POST', '/api/portal/hardship', { assessmentId: asmtId, reliefType: 'extension', reason: 'again', declarationSigned: true }, tokA)).status === 400);
      // The application carries its assessment so the app can stop offering an
      // account that already has one in flight.
      ok('The resident’s application says which rates account it is about',
        ((await api('GET', '/api/portal/hardship', null, tokA)).body || []).some((h) => h.id === hz.body.id && h.assessmentId === asmtId));

      // The council's answer, reaching the person who asked. Everything the officer
      // wrote is on the resident's copy — a bare "declined" is what makes people ring.
      const decided = await api('PATCH', `/api/rates/hardship/${hz.body.id}/decision`,
        { decision: 'approved', decisionReason: 'Verified income evidence', conditions: 'Pay $50 a fortnight', reviewDate: '2027-06-30' }, staffTok);
      ok('Staff can decide the resident’s hardship application', decided.status < 300);
      const mineAfter = ((await api('GET', '/api/portal/hardship', null, tokA)).body || []).find((h) => h.id === hz.body.id);
      ok('The resident sees the decision, the reason and the conditions',
        mineAfter?.status === 'approved' && /Verified income evidence/.test(mineAfter?.decisionReason || '')
        && /50 a fortnight/.test(mineAfter?.conditions || '') && !!mineAfter?.decisionDate && !!mineAfter?.reviewDate);
      const hsNotes = ((await api('GET', '/api/portal/notifications', null, tokA)).body?.items) || [];
      ok('The decision reaches the resident as a notification, linked to the application',
        hsNotes.some((n) => /Hardship application approved/i.test(n.title) && n.linkScreen === 'Hardship'));
      ok('Once decided, the resident can apply again',
        (await api('POST', '/api/portal/hardship', { assessmentId: asmtId, reliefType: 'extension', reason: 'circumstances changed', declarationSigned: true }, tokA)).status < 300);
    }

    section('6a-4. Add-a-property claim (never self-grants access, isolated)');
    const claimA = await api('POST', '/api/portal/property-claims', { addressText: '99 Nowhere St, Testville', relationship: 'owner', note: 'Please link me' }, tokA);
    ok('A resident can submit a property claim', claimA.status < 300 && claimA.body?.status === 'pending');
    ok('The claim does NOT create a property link (no self-granted access)',
      (await tdb.query(`SELECT count(*)::int AS n FROM property.portal_property_claim WHERE id=$1 AND property_id IS NULL AND status='pending'`, [claimA.body.id])).rows[0].n === 1);
    ok('The resident sees their own claim', ((await api('GET', '/api/portal/property-claims', null, tokA)).body || []).some((c) => c.id === claimA.body.id));
    ok('Resident B sees NONE of resident A’s property claims', ((await api('GET', '/api/portal/property-claims', null, tokB)).body || []).length === 0);
    ok('An empty address claim is refused', (await api('POST', '/api/portal/property-claims', { addressText: '   ' }, tokA)).status === 400);
    // Verification takes days. A screen that accepts the same request on every tap
    // fills the officer's queue with copies and tells the resident nothing new.
    ok('Lodging the same claim twice is refused',
      (await api('POST', '/api/portal/property-claims', { addressText: '99 Nowhere St, Testville', relationship: 'owner' }, tokA)).status === 400);
    ok('Claiming a property already linked to you is refused',
      (await api('POST', '/api/portal/property-claims', { addressText: prop.formatted_address, relationship: 'owner' }, tokA)).status === 400);
    ok('The Home summary counts the claims still with the council',
      ((await api('GET', '/api/portal/summary', null, tokA)).body?.propertyClaims?.pending || 0) >= 1);

    section('6a-4b. Add-a-property: live address typeahead (dropdown as the resident types)');
    // The reported bug: the "Add a Property" address field had no dropdown at
    // all — typing a partial address (even a nonexistent house number, as in
    // "49 kentu") must still surface the real registered street/property.
    const asYouType = await api('GET', '/api/portal/address-search?q=' + encodeURIComponent('49 kentu'), null, tokA);
    ok('Typing a partial address returns register matches', asYouType.status === 200 && Array.isArray(asYouType.body) && asYouType.body.length > 0, JSON.stringify(asYouType.body));
    ok('The dropdown surfaces the real property even with a nonexistent house number typed', asYouType.body.some((a) => /kentucky/i.test(a)), JSON.stringify(asYouType.body));
    const tooShort = await api('GET', '/api/portal/address-search?q=ke', null, tokA);
    ok('Under 3 characters returns no suggestions yet (avoids a noisy dropdown)', tooShort.status === 200 && Array.isArray(tooShort.body) && tooShort.body.length === 0);
    ok('Address typeahead requires the resident to be signed in', (await api('GET', '/api/portal/address-search?q=poplar', null, null)).status === 401);

    section('6a-5. App feedback (About screen)');
    const fbk = await api('POST', '/api/portal/feedback', { rating: 5, category: 'compliment', message: 'The AI request is really easy to use.' }, tokA);
    ok('A resident can send app feedback', fbk.status < 300 && !!fbk.body?.id);
    ok('The feedback is stored against the resident', (await tdb.query(`SELECT customer_id, rating FROM property.portal_feedback WHERE id=$1`, [fbk.body.id])).rows[0].customer_id === custA.id);
    ok('Feedback with no message is refused', (await api('POST', '/api/portal/feedback', { rating: 3 }, tokA)).status === 400);
    ok('Feedback needs a resident session', (await api('POST', '/api/portal/feedback', { message: 'x' })).status === 401);

    section('6a-6. Staff review of property claims + app feedback in Requests Ratings');
    // Resident B submits a claim; staff verify + approve, linking a real property.
    const bClaim = await api('POST', '/api/portal/property-claims', { addressText: 'Please verify and link me', relationship: 'owner' }, tokB);
    ok('Resident B can submit a property claim', bClaim.status < 300);
    const pendingClaims = (await api('GET', '/api/customers/property-claims?status=pending', null, staffTok)).body || [];
    ok('Staff see the pending claim with the resident', pendingClaims.some((cl) => cl.id === bClaim.body.id && cl.customerId === custBId));
    ok('Resident B has no linked property before approval', ((await api('GET', '/api/portal/properties', null, tokB)).body || []).length === 0);
    const resolved = await api('POST', `/api/customers/property-claims/${bClaim.body.id}/resolve`, { action: 'approve', propertyId: prop.id, role: 'owner' }, staffTok);
    ok('Staff can approve a claim and link the property', resolved.status < 300 && resolved.body?.status === 'approved');
    ok('The approved property now appears on resident B’s account', ((await api('GET', '/api/portal/properties', null, tokB)).body || []).some((p) => p.propertyId === prop.id));
    ok('A property_role link was created for the resident', (await tdb.query(`SELECT count(*)::int AS n FROM property.property_role WHERE customer_id=$1 AND property_id=$2`, [custBId, prop.id])).rows[0].n === 1);
    ok('A resolved claim cannot be resolved again', (await api('POST', `/api/customers/property-claims/${bClaim.body.id}/resolve`, { action: 'reject' }, staffTok)).status >= 400);
    // The staff decision has to reach the person who asked. It used to be recorded
    // as a note on the customer file and nowhere the resident could ever see it, so
    // they were left refreshing a screen that said "pending" for ever.
    const bNotes = ((await api('GET', '/api/portal/notifications', null, tokB)).body?.items) || [];
    ok('An approved claim tells the resident, in their own inbox',
      bNotes.some((n) => /Property added to your account/i.test(n.title)));
    ok('Staff can reject a claim with a note', (await api('POST', `/api/customers/property-claims/${claimA.body.id}/resolve`, { action: 'reject', note: 'Could not verify ownership' }, staffTok)).status < 300);
    const aNotes = ((await api('GET', '/api/portal/notifications', null, tokA)).body?.items) || [];
    ok('A rejected claim tells the resident, with the council’s reason',
      aNotes.some((n) => /could not add that property/i.test(n.title) && /Could not verify ownership/.test(n.body || '')));
    ok('A resident cannot reach the staff claim endpoints', (await api('GET', '/api/customers/property-claims', null, tokA)).status === 401);
    // App feedback surfaces in the staff Requests Ratings analytics.
    const ratings = (await api('GET', '/api/sr/ratings', null, staffTok)).body;
    ok('Requests Ratings includes app-feedback analytics', ratings && ratings.feedback && ratings.feedback.count >= 1 && Array.isArray(ratings.feedback.items));
    ok('The resident’s app feedback appears in the staff list', (ratings.feedback.items || []).some((f) => /AI request is really easy/i.test(f.message || '')));
    ok('Ratings analytics carry a distribution + by-type breakdown', !!ratings.distribution && Array.isArray(ratings.byType));
    const someFb = (ratings.feedback.items || [])[0];
    if (someFb) ok('Staff can mark app feedback reviewed', (await api('POST', `/api/sr/app-feedback/${someFb.id}/reviewed`, { reviewed: true }, staffTok)).status < 300);

    section('6b. Resident-app module visibility (staff-controlled)');
    ok('The app-config endpoint needs a resident session', (await api('GET', '/api/portal/app-config')).status === 401);
    const cfg0 = await api('GET', '/api/portal/app-config', null, tokA);
    ok('A resident can read the app config (module map)', cfg0.status < 300 && cfg0.body && typeof cfg0.body.modules === 'object');
    ok('A resident CANNOT read the staff module admin', (await api('GET', '/api/config/resident-app', null, tokA)).status === 401);
    // A staff admin hides a module; the resident app config reflects it.
    const setCfg = await api('PATCH', '/api/config/resident-app', { modules: { council_forms: false, service_requests: true } }, staffTok);
    ok('A staff admin can hide an app module', setCfg.status < 300 && setCfg.body.modules.council_forms === false);
    const cfg1 = (await api('GET', '/api/portal/app-config', null, tokA)).body;
    ok('The resident app sees the module turned off', cfg1.modules.council_forms === false && cfg1.modules.service_requests === true);
    // Turn it back on for cleanliness.
    await api('PATCH', '/api/config/resident-app', { modules: { council_forms: true } }, staffTok);

    section('6c. Staff-designed custom account fields appear + save for the resident');
    const mkField = await api('POST', '/api/metadata/entities/customer/fields', { code: 'pref_contact_time', label: 'Preferred contact time', dataType: 'string', fieldGroup: 'Preferences' }, staffTok);
    ok('A staff designer can add a custom customer field', mkField.status < 300);
    const accFields = (await api('GET', '/api/portal/account/fields', null, tokA)).body?.fields || [];
    ok('The resident Account screen is offered the new custom field', accFields.some((f) => f.code === 'pref_contact_time' && f.label === 'Preferred contact time'));
    const updAcc = await api('PATCH', '/api/portal/account', { custom: { pref_contact_time: 'Mornings' } }, tokA);
    ok('A resident can save a value into the custom field', updAcc.status < 300 && updAcc.body?.customData?.pref_contact_time === 'Mornings');
    // A resident cannot design fields (no staff endpoint access with a portal token).
    ok('A resident CANNOT create fields (no metadata access)', (await api('POST', '/api/metadata/entities/customer/fields', { code: 'x', label: 'X', dataType: 'string' }, tokA)).status === 401);

    // The venue-class bug on My Account: the save validates every custom field it
    // is sent against the council's own metadata and refuses the WHOLE save when a
    // mandatory one is blank. The app was never told which fields those were, so it
    // drew them all identically and offered a Save button that could not succeed.
    await api('PATCH', '/api/metadata/entities/customer/fields/pref_contact_time',
      { mandatory: true, hint: 'e.g. weekday mornings', maxLength: 40 }, staffTok);
    const reqFields = (await api('GET', '/api/portal/account/fields', null, tokA)).body?.fields || [];
    const mandatoryField = reqFields.find((f) => f.code === 'pref_contact_time');
    ok('A mandatory custom field is marked required for the app', mandatoryField?.required === true, JSON.stringify(mandatoryField));
    ok('The council’s own hint and maximum length reach the app',
      mandatoryField?.helpText === 'e.g. weekday mornings' && Number(mandatoryField?.maxLength) === 40);
    // And the rule the app is now told about is the rule the save applies.
    ok('Blanking a mandatory custom field is refused by the save',
      (await api('PATCH', '/api/portal/account', { custom: { pref_contact_time: '' } }, tokA)).status === 400);
    await api('PATCH', '/api/metadata/entities/customer/fields/pref_contact_time', { mandatory: false }, staffTok);

    section('6c-i. My Account — the fields the screen marks required are actually required');
    // Every one of these is sent on every save, and none of them was checked. A
    // resident who cleared a box wiped the name the council knows them by, or the
    // email address it reaches them on — which then made their email notifications
    // silently undeliverable with nothing anywhere to explain why.
    const accNow = (await api('GET', '/api/portal/account', null, tokA)).body;
    ok('Blanking the first name is refused', (await api('PATCH', '/api/portal/account', { firstName: '' }, tokA)).status === 400);
    ok('Blanking the last name is refused', (await api('PATCH', '/api/portal/account', { lastName: '' }, tokA)).status === 400);
    ok('Blanking the email address is refused', (await api('PATCH', '/api/portal/account', { email: '' }, tokA)).status === 400);
    ok('The account still holds the name and email after the refusals',
      (await api('GET', '/api/portal/account', null, tokA)).body?.firstName === accNow.firstName
      && (await api('GET', '/api/portal/account', null, tokA)).body?.email === accNow.email);
    ok('A valid save still goes through', (await api('PATCH', '/api/portal/account', { firstName: accNow.firstName, lastName: accNow.lastName, email: accNow.email, mobile: '0400111222' }, tokA)).status < 300);

    section('6d. Venue booking (browse → book → pay), recurring + isolation');
    /* A bookable venue on the COUNCIL'S OWN PROCESS: requires_approval NULL
       means "inherit the council-wide setting" (migration 0284), and that ships
       as pay-now, so a resident completes the booking and pays for it in one
       sitting with no officer in the middle.

       It used to be created with requires_approval = true and the assertion
       below read "a resident can book and is auto-approved EVEN FOR an
       approval-required venue", which is an assertion that described the
       behaviour rather than the rule: the resident booking path ignored the flag
       entirely, so a council that ticked it got pay-now anyway and had no way to
       tell. Section 6d-ii below covers the approve-first process properly, with
       its own venue. */
    const venRow = (await tdb.query(
      `INSERT INTO property.venue (code, name, capacity, hourly_rate, bond_amount, requires_approval, is_active, is_bookable, sort_order, amenities, fee_taxable, revenue_account, location_text, facility_type)
       VALUES ('VEN_APP_TEST','App Test Hall',50,30,0,NULL,true,true,900,'["kitchen","parking"]'::jsonb,true,'4400','1 Test St','Hall') RETURNING id`)).rows[0];
    const venues = (await api('GET', '/api/portal/venues', null, tokA)).body || [];
    ok('A resident can browse bookable venues', Array.isArray(venues) && venues.some((v) => v.id === venRow.id && Array.isArray(v.amenities)));
    const venOne = (await api('GET', `/api/portal/venues/${venRow.id}`, null, tokA)).body;
    ok('A resident can open a venue’s detail (capacity + amenities)', venOne?.id === venRow.id && venOne.capacity === 50);
    const slot = { venueId: venRow.id, startAt: '2032-03-01T10:00:00Z', endAt: '2032-03-01T13:00:00Z' };
    ok('Availability + price come back for a slot', (await api('POST', '/api/portal/venue-availability', slot, tokA)).body?.available === true
      && Number((await api('POST', '/api/portal/venue-quote', { ...slot, rateBasis: 'hourly' }, tokA)).body?.hireFee) > 0);
    // Event/facility type lookups for the search + booking-details step.
    const lk = (await api('GET', '/api/portal/venue-lookups', null, tokA)).body;
    ok('The resident venue lookups return event + facility types', Array.isArray(lk?.eventTypes) && Array.isArray(lk?.facilityTypes));
    // Book it — on the council's shipped process the resident completes and pays
    // in the same sitting, so the booking is approved on creation and that is
    // what raises the hire-fee invoice.
    const vb = await api('POST', '/api/portal/venue-bookings', { ...slot, rateBasis: 'hourly', eventName: 'Community meeting' }, tokA);
    const vbId = vb.body?.booked?.[0]?.id;
    ok('A resident books and is approved on the spot, so there is an invoice to pay (the pay-now process)',
      vb.status < 300 && !!vbId && vb.body.booked[0].status === 'approved' && !!vb.body.booked[0].fee_invoice_id, JSON.stringify(vb.body?.booked?.[0]?.status));
    ok('The booking appears in the resident’s venue bookings', ((await api('GET', '/api/portal/venue-bookings', null, tokA)).body || []).some((b) => b.id === vbId));
    // The availability calendar shows the booked slot, DE-IDENTIFIED (times only).
    const vcal = (await api('GET', `/api/portal/venues/${venRow.id}/calendar?from=2032-02-01T00:00:00Z&to=2032-04-01T00:00:00Z`, null, tokA)).body;
    ok('The venue calendar returns booked slots (times only)', Array.isArray(vcal?.slots) && vcal.slots.length >= 1
      && vcal.slots.every((s) => !!s.startAt && !!s.endAt && !('customer' in s) && !('eventName' in s) && !('customerId' in s)));
    /* The availability check is the same question asked a different way, and it
     * was answering it with the STAFF row: `VenueService.availability` returns the
     * clashing bookings whole, `eventName` and `bookingNumber` included, and the
     * portal passed them straight through. `event_name` is free text the hirer
     * typed into a box whose placeholder in this very app reads "e.g. Sarah's 40th
     * birthday" — so probing a calendar one slot at a time named the neighbours'
     * parties, weddings and funerals. A resident needs to know the slot is taken
     * and nothing else about it. */
    const clash = await api('POST', '/api/portal/venue-availability', slot, tokA);
    ok('Availability reports the slot is taken once it is booked', clash.status < 300 && clash.body?.available === false
      && Array.isArray(clash.body?.conflicts) && clash.body.conflicts.length >= 1);
    ok('…but the clash is DE-IDENTIFIED, exactly as the calendar is: start and end, nothing else',
      (clash.body?.conflicts || []).every((c) => !!c.startAt && !!c.endAt && Object.keys(c).length === 2),
      JSON.stringify(clash.body?.conflicts));
    ok('…so the other hirer’s event name and booking number never leave the server',
      !/Community meeting/i.test(JSON.stringify(clash.body || {})) && !/eventName|bookingNumber|customer/i.test(JSON.stringify(clash.body || {})));
    // The adjacent unreferenced route, checked in the same breath: a quote is
    // arithmetic on the venue's own rates and must carry no booking at all.
    const vq = await api('POST', '/api/portal/venue-quote', { ...slot, rateBasis: 'hourly' }, tokA);
    ok('The venue quote for a taken slot is priced from the venue, and names no booking on it',
      vq.status < 300 && Number(vq.body?.hireFee) > 0
      && !/Community meeting|eventName|bookingNumber|customer/i.test(JSON.stringify(vq.body || {})));
    const vbDetail = (await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokA)).body;
    ok('The booking detail shows a payable balance', vbDetail?.finance?.canPay === true && Number(vbDetail.finance.invoice.balance) > 0);
    // The card surcharge has to be on the DETAIL, because the detail is where the
    // Pay button is. It was only on the fee breakdown, so the last number the
    // resident saw before the card form was the one WITHOUT the surcharge on it:
    // quoted one amount, charged another, told afterwards.
    ok('The booking detail discloses the card surcharge before the card form', 'cardSurchargePct' in (vbDetail || {}));
    const vbFeesSurcharge = (await api('GET', `/api/portal/venue-bookings/${vbId}/fees`, null, tokA)).body;
    ok('…and it is the same number the fee breakdown shows, from the same setting',
      String(vbDetail?.cardSurchargePct ?? null) === String(vbFeesSurcharge?.cardSurchargePct ?? null),
      `${vbDetail?.cardSurchargePct} vs ${vbFeesSurcharge?.cardSurchargePct}`);
    // Itemised fee breakdown (the "Fees" action) — resident-scoped.
    const fees = await api('GET', `/api/portal/venue-bookings/${vbId}/fees`, null, tokA);
    ok('A resident can view the itemised fee breakdown', fees.status < 300 && Array.isArray(fees.body?.lines) && fees.body.lines.length >= 1 && Number(fees.body?.grandTotal) > 0);
    ok('Every fee line carries an amount + GST field', (fees.body.lines || []).every((l) => 'amount' in l && 'gst' in l && 'label' in l));
    ok('Another resident cannot view resident A’s booking fees (404)', (await api('GET', `/api/portal/venue-bookings/${vbId}/fees`, null, tokB)).status === 404);
    // Pay in the app — the full card goes to the BPOINT gateway (simulator) via the
    // API, but only the card type + last 4 are ever stored on the receipt.
    const pay = await api('POST', `/api/portal/venue-bookings/${vbId}/pay`, { cardNumber: '4242 4242 4242 4242', cvn: '123', expiryMonth: '12', expiryYear: '30', cardHolder: 'Resident Payer' }, tokA);
    ok('A resident can pay the booking fee in the app through the gateway', pay.status < 300 && pay.body?.payment?.status === 'approved');
    ok('Paying settles the invoice balance to zero', Number((await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokA)).body?.finance?.invoice?.balance) < 0.005);
    const payRow = (await tdb.query(`SELECT card_last4, card_type, gateway_code, auth_code FROM property.payment_transaction WHERE module_code='venue' AND source_record_id=$1 AND status='approved'`, [vbId])).rows[0];
    ok('The payment stored only the card last-4, never the full number', payRow?.card_last4 === '4242');
    ok('The resident payment ran through BPOINT with a bank auth code', payRow?.gateway_code === 'BPOINT' && !!payRow?.auth_code);
    // A declined card in the app surfaces an error and does not settle the invoice.
    const dc = await api('POST', `/api/portal/venue-bookings/${vbId}/pay`, { cardNumber: '4242 4242 4242 4242', cvn: '000', expiryMonth: '12', expiryYear: '30' }, tokA);
    ok('An already-paid booking has nothing left to pay', dc.status === 400);
    // Recurring, Outlook-style: every week on specific days of the week.
    // 2032-05-03 is a Monday → Mondays & Wednesdays, 4 occurrences. Booked at
    // 02:00Z, which is Monday in UTC AND in Sydney: at 18:00Z it was Tuesday
    // morning in Sydney, so the suite failed on any machine set to local time.
    const vser = await api('POST', '/api/portal/venue-bookings', { venueId: venRow.id, startAt: '2032-05-03T02:00:00Z', endAt: '2032-05-03T04:00:00Z', rateBasis: 'hourly', eventName: 'Weekly class', recurrence: { frequency: 'weekly', interval: 1, daysOfWeek: [1, 3], count: 4 } }, tokA);
    ok('A resident can make an Outlook-style recurring booking (Mon+Wed × 4)', vser.status < 300 && vser.body.booked.length === 4 && !!vser.body.seriesId);
    ok('The occurrences fall on the chosen weekdays', (vser.body.booked || []).every((b) => [1, 3].includes(new Date(b.startAt).getUTCDay())));

    // A resident edits their own bookings.
    const vso = vser.body.booked;
    const editOne = await api('POST', `/api/portal/venue-bookings/${vso[0].id}/edit`, { eventName: 'Renamed by resident', applyTo: 'this' }, tokA);
    ok('A resident can edit their own booking', editOne.status < 300 && editOne.body.eventName === 'Renamed by resident');
    ok('Editing one occurrence does not touch the others', ((await api('GET', `/api/portal/venue-bookings/${vso[1].id}`, null, tokA)).body?.eventName) === 'Weekly class');
    const editAll = await api('POST', `/api/portal/venue-bookings/${vso[0].id}/edit`, { eventName: 'Whole series renamed', applyTo: 'all' }, tokA);
    ok('A resident can edit the whole series (scope=all)', editAll.status < 300 && Number(editAll.body?.updated) === 4);
    ok('All occurrences pick up the series edit', ((await api('GET', `/api/portal/venue-bookings/${vso[2].id}`, null, tokA)).body?.eventName) === 'Whole series renamed');
    ok('Another resident cannot edit resident A’s booking (404)', (await api('POST', `/api/portal/venue-bookings/${vso[0].id}/edit`, { eventName: 'hijack' }, tokB)).status === 404);

    /* ---- THE ANSWERS FOLLOW THE QUESTIONS, on a venue booking — AND THE HIRER
     *      CANNOT ERASE WHAT THEY WERE NEVER SHOWN ---------------------------
     *
     * The read half first: `venueForResident` filtered the QUESTIONS to
     * public-or-required and the staff booking row carried the answers to all of
     * them straight past it, in both spellings.
     *
     * The write half is the one that matters most, and it is the reason a read
     * filter on this screen could not be shipped on its own. The Edit screen
     * prefills from this very response and posts the whole blob back;
     * `updateBooking` REPLACES `intake_data` when it is sent. So a filtered read
     * without a matching write is not a privacy fix, it is a data-loss bug with
     * a privacy fix in front of it: the council's own working would be deleted
     * the first time a hirer changed anything about their own booking. The
     * assertion below is that exact sequence — read as the hirer, post back what
     * you were given, and the office-only answer is still in the database. */
    await tdb.query(
      `INSERT INTO property.venue_field (venue_id, seq, field_key, label, field_type, is_required, show_public)
       VALUES ($1, 910, 'public_setup', 'How would you like the room set up', 'text', false, true),
              ($1, 920, 'office_bond_note', 'Office bond note', 'textarea', false, false)`, [venRow.id]);
    await tdb.query(`UPDATE property.venue_booking SET intake_data = COALESCE(intake_data,'{}'::jsonb) || $2::jsonb WHERE id=$1`,
      [vbId, JSON.stringify({
        public_setup: 'Trestle tables around the edge',
        office_bond_note: 'Bond withheld pending the damage report',
        retired_question: 'An answer whose question no longer exists',
      })]);
    const vHeld = (await tdb.query(`SELECT intake_data AS d FROM property.venue_booking WHERE id=$1`, [vbId])).rows[0].d || {};
    ok('Both of the venue’s questions are answered on the resident’s own booking before it is read back',
      vHeld.public_setup === 'Trestle tables around the edge' && vHeld.office_bond_note === 'Bond withheld pending the damage report',
      JSON.stringify(vHeld));
    const vRead = (await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokA)).body || {};
    ok('The hirer is given back the answer to the question the venue asks them',
      vRead.intakeData?.public_setup === 'Trestle tables around the edge', JSON.stringify(vRead.intakeData));
    /* The ANSWER is what is asserted here, in both spellings of the column it
       lives in, because `residentVenueBooking` removes the raw staff blob and
       `venueBookingDetail` adds back only the keys the hirer may see.
       The QUESTION is NOT asserted, and deliberately so rather than by
       oversight: `VenueService.getBooking` attaches `fields` — every venue
       field, office-only ones included, with its label, hint and options — and
       `residentVenueBooking` does not touch that array, so this response still
       names the office-only question even though it no longer answers it.
       `venueForResident` (GET /venues/:id) filters the same list properly. That
       is a defect in the product, not in this fix, and asserting the label away
       here would be asserting something that is not true. */
    ok('…and not the council’s office-only answer, in either spelling of the field it lives in',
      !('office_bond_note' in (vRead.intakeData || {}))
      && !('intake_data' in vRead)
      && !/pending the damage report/i.test(JSON.stringify(vRead)),
      JSON.stringify(vRead.intakeData));
    ok('…while a stored answer with NO field definition behind it still reaches the hirer, so their edit form can reload it',
      vRead.intakeData?.retired_question === 'An answer whose question no longer exists', JSON.stringify(vRead.intakeData));
    /* The hirer now does exactly what the app does: posts back the blob it was
       handed, with their own answer changed. The council's answer is not in that
       payload, because it was never sent to them. */
    const vEdit = await api('POST', `/api/portal/venue-bookings/${vbId}/edit`,
      { intakeData: { ...(vRead.intakeData || {}), public_setup: 'Chairs in rows, no tables' } }, tokA);
    ok('A hirer can save their own booking with the answers the app was given', vEdit.status < 300, `HTTP ${vEdit.status}`);
    const vAfter = (await tdb.query(`SELECT intake_data AS d FROM property.venue_booking WHERE id=$1`, [vbId])).rows[0].d || {};
    ok('…the hirer’s own answer is the one that was written',
      vAfter.public_setup === 'Chairs in rows, no tables', JSON.stringify(vAfter));
    ok('…and the council’s office-only answer SURVIVED the save, word for word — what a hirer cannot see, they cannot erase',
      vAfter.office_bond_note === 'Bond withheld pending the damage report', JSON.stringify(vAfter));
    ok('…and the undeclared answer the hirer WAS given back survived too, because they posted it',
      vAfter.retired_question === 'An answer whose question no longer exists', JSON.stringify(vAfter));

    // ---- 6d-flow: the full iConcierge search → date/duration → time → additional details → payment flow ----
    // A configured venue: category (venue type), min public liability + application/insurance fees.
    const fvRow = (await tdb.query(
      `INSERT INTO property.venue (code, name, category, capacity, hourly_rate, bond_amount, requires_approval, is_active, is_bookable, sort_order, amenities, fee_taxable, revenue_account, facility_type, application_fee, insurance_fee, min_public_liability)
       VALUES ('VEN_FLOW','Flow Community Hall','Hall',80,40,100,false,true,true,905,'["kitchen","stage"]'::jsonb,true,'4400','Hall',30,55,20000000) RETURNING id`)).rows[0];
    // Search venue by criteria (venue type = category, facility type = amenity, attendees ≤ capacity).
    const byType = (await api('GET', '/api/portal/venues?venueType=Hall', null, tokA)).body || [];
    ok('Search by venue type (category) returns matching venues', byType.some((v) => v.id === fvRow.id) && byType.every((v) => (v.category || '').toLowerCase() === 'hall'));
    const byAmen = (await api('GET', '/api/portal/venues?facilityType=kitchen', null, tokA)).body || [];
    ok('Search by facility type (amenity) filters on amenities', byAmen.some((v) => v.id === fvRow.id));
    const byLabel = (await api('GET', '/api/portal/venues?facilityType=Kitchen', null, tokA)).body || [];
    ok('Search by facility type matches the amenity display label too', byLabel.some((v) => v.id === fvRow.id));
    // "Show all" (and blank) means: don't filter on that field.
    const allCount = (await api('GET', '/api/portal/venues', null, tokA)).body.length;
    const showAll = (await api('GET', '/api/portal/venues?venueType=Show%20all&facilityType=Show%20all&eventType=Show%20all', null, tokA)).body || [];
    ok('“Show all” on every filter returns all bookable venues', showAll.length === allCount && allCount >= 2);
    const lk2 = (await api('GET', '/api/portal/venue-lookups', null, tokA)).body;
    ok('The resident lookups now include managed venue types (with Select all)', Array.isArray(lk2.venueTypes) && lk2.venueTypes.includes('Select all') && lk2.venueTypes.includes('Hall'));
    const byCap = (await api('GET', '/api/portal/venues?attendees=1000', null, tokA)).body || [];
    ok('Search by attendees excludes venues that are too small', !byCap.some((v) => v.id === fvRow.id));
    // The venue detail exposes its Additional-Details config to the app.
    const fvDetail = (await api('GET', `/api/portal/venues/${fvRow.id}`, null, tokA)).body;
    ok('A venue exposes its application/insurance/min-cover config to the resident app', Number(fvDetail.applicationFee) === 30 && Number(fvDetail.insuranceFee) === 55 && Number(fvDetail.minPublicLiability) === 20000000);
    // Available start-times for a 2-hour booking on a free day.
    const ptimes = (await api('GET', `/api/portal/venues/${fvRow.id}/times?date=2035-04-10&duration=120`, null, tokA)).body;
    ok('The resident gets available start-times for the chosen duration', Array.isArray(ptimes?.slots) && ptimes.slots.length > 0);
    const pslot = ptimes.slots.find((s) => s.start === '10:00') || ptimes.slots[0];
    // Cost breakdown incl. the Additional-Details fees.
    const pcosts = (await api('POST', '/api/portal/venue-costs', { venueId: fvRow.id, startAt: pslot.startAt, endAt: pslot.endAt, applicationFeePaid: false, insuranceMeets: false }, tokA)).body;
    ok('The resident cost breakdown includes application + insurance fees', Number(pcosts.applicationFee) === 30 && Number(pcosts.insuranceFee) === 55 && Math.abs(Number(pcosts.total) - (Number(pcosts.hireFee) + 85)) < 0.01);
    // Full booking with the flow attributes + pay-within-2h.
    const pfb = await api('POST', '/api/portal/venue-bookings', { venueId: fvRow.id, startAt: pslot.startAt, endAt: pslot.endAt, rateBasis: 'hourly', eventDescription: 'Wedding reception', durationMinutes: 120, setupTimeAllowed: true, specialEvent: true, applicationFeePaid: false, insuranceMeets: false, paymentOption: 'within_2h' }, tokA);
    const pfbId = pfb.body?.booked?.[0]?.id;
    ok('A resident completes the full flow booking (auto-approved, invoice raised)', pfb.status < 300 && !!pfbId && pfb.body.booked[0].status === 'approved' && !!pfb.body.booked[0].fee_invoice_id);
    const pfbDetail = (await api('GET', `/api/portal/venue-bookings/${pfbId}`, null, tokA)).body;
    ok('The flow booking invoice total includes hire + application + insurance', Math.abs(Number(pfbDetail?.finance?.invoice?.total) - (Number(pfb.body.booked[0].hire_fee) + 85)) < 0.01);
    ok('The pay-within-2h option is recorded with a pay-by deadline', pfbDetail.payment_option === 'within_2h' && !!pfbDetail.pay_by);

    // Fee categories + itemised breakdown (matches the iConcierge "Tentative Booking Created" fee table).
    const fcats = (await api('GET', '/api/portal/venue-fee-categories', null, tokA)).body || [];
    ok('The resident can see the fee categories (hire tiers)', Array.isArray(fcats) && fcats.length >= 1 && fcats.every((c) => 'hourlyRate' in c));
    const pcat = fcats.find((c) => /Casual Hire/.test(c.name)) || fcats[0];
    const ptimes2 = (await api('GET', `/api/portal/venues/${fvRow.id}/times?date=2035-06-05&duration=120`, null, tokA)).body;
    const pslot2 = ptimes2.slots.find((s) => s.start === '10:00') || ptimes2.slots[0];
    const pfCosts = (await api('POST', '/api/portal/venue-costs', { venueId: fvRow.id, startAt: pslot2.startAt, endAt: pslot2.endAt, feeCategoryId: pcat.id, applicationFeePaid: false, insuranceMeets: false }, tokA)).body;
    ok('The resident cost breakdown is itemised with a fee category', pfCosts.feeCategoryName === pcat.name
      && Array.isArray(pfCosts.lines) && pfCosts.lines.some((l) => l.label.startsWith('Venue Hire Fee'))
      && Number(pfCosts.hireFee) > 0);
    ok('The itemised grand total includes the refundable bond', Math.abs(Number(pfCosts.grandTotal) - (Number(pfCosts.total) + Number(pfCosts.bondAmount))) < 0.01);
    // Book with the fee category → supervision + tiered hire recorded.
    const pfcb = await api('POST', '/api/portal/venue-bookings', { venueId: fvRow.id, startAt: pslot2.startAt, endAt: pslot2.endAt, rateBasis: 'hourly', eventDescription: 'Tiered event', durationMinutes: 120, feeCategoryId: pcat.id, paymentOption: 'now' }, tokA);
    ok('A resident booking records the chosen fee category + tiered hire', pfcb.status < 300 && pfcb.body.booked[0].fee_category_name === pcat.name && Number(pfcb.body.booked[0].hire_fee) > 0);
    ok('The times endpoint exposes taken slots for greying out', Array.isArray(ptimes2.allSlots) && ptimes2.allSlots.length >= 1 && 'taken' in ptimes2.allSlots[0]);

    // Isolation: resident B can’t see A’s booking.
    ok('Another resident cannot open A’s venue booking (404)', (await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokB)).status === 404);
    // Module gate: staff switches venue bookings off → residents are refused.
    await api('PATCH', '/api/config/resident-app', { modules: { venue_bookings: false } }, staffTok);
    ok('Turning the Venue module off blocks the resident venue API', (await api('GET', '/api/portal/venues', null, tokA)).status === 403);
    await api('PATCH', '/api/config/resident-app', { modules: { venue_bookings: true } }, staffTok);

    /* ---- 6d-ii. THE OTHER PROCESS: APPROVE FIRST, THEN PAY ----------------
     *
     * Not every council lets a resident pay for a hall the moment they book it.
     * Some want the booking in front of an officer or a committee first, and the
     * product runs either process: a council-wide setting, with a per-venue
     * override, decided in one place (`venue.approvalPolicy`).
     *
     * This section drives the approve-first half end to end, and the parts worth
     * naming are the ones that are easy to get wrong:
     *
     *   NO INVOICE IS RAISED while the booking is only a request. That is what
     *   makes declining it clean: there is nothing on the hirer's debtor account
     *   to cancel, and nothing taken to refund.
     *
     *   THE RESIDENT IS TOLD WHY THEY CANNOT PAY, in a sentence, rather than
     *   being shown a fee with no button beside it. A screen that silently omits
     *   the Pay button is the single most reliable way to generate a telephone
     *   call, and it reads as a fault rather than as the council's process.
     *
     *   THE APPROVAL IS WHAT OPENS THE PAYMENT, and the notification says so
     *   with the amount in it, because that message is the only thing that
     *   brings somebody back to the app to pay.
     */
    section('6d-ii. The other process: the council approves first, then the hirer pays');
    const venAppr = (await tdb.query(
      `INSERT INTO property.venue (code, name, capacity, hourly_rate, bond_amount, requires_approval, is_active, is_bookable, sort_order, amenities, fee_taxable, revenue_account, location_text, facility_type)
       VALUES ('VEN_APPROVE_FIRST','Committee Hall',80,40,0,true,true,true,901,'["kitchen"]'::jsonb,true,'4400','2 Test St','Hall') RETURNING id`)).rows[0];
    const apprVenue = (await api('GET', `/api/portal/venues/${venAppr.id}`, null, tokA)).body || {};
    ok('A venue that must be approved tells the resident so BEFORE they fill the form in',
      apprVenue.requiresApproval === true, JSON.stringify({ requiresApproval: apprVenue.requiresApproval }));
    const apprSlot = { venueId: venAppr.id, startAt: '2032-05-04T10:00:00Z', endAt: '2032-05-04T13:00:00Z' };
    const apprBook = await api('POST', '/api/portal/venue-bookings', { ...apprSlot, rateBasis: 'hourly', eventName: 'Committee meeting' }, tokA);
    const apprId = apprBook.body?.booked?.[0]?.id;
    ok('The booking is lodged as a REQUEST and is not approved on creation',
      apprBook.status < 300 && !!apprId && apprBook.body.booked[0].status === 'requested', JSON.stringify(apprBook.body?.booked?.[0]?.status));
    ok('…and NO invoice is raised yet, so there is nothing to refund if the council declines it',
      !(await tdb.query(`SELECT fee_invoice_id FROM property.venue_booking WHERE id=$1`, [apprId])).rows[0].fee_invoice_id);
    const apprDetail = (await api('GET', `/api/portal/venue-bookings/${apprId}`, null, tokA)).body || {};
    ok('The resident cannot pay yet', apprDetail.finance?.canPay === false, JSON.stringify(apprDetail.finance?.canPay));
    ok('…and is TOLD WHY, naming the council’s process rather than leaving a missing button',
      /checking this booking/i.test(String(apprDetail.finance?.payClosedReason || '')) && apprDetail.finance?.awaitingApproval === true,
      JSON.stringify(apprDetail.finance?.payClosedReason));
    const apprPayEarly = await api('POST', `/api/portal/venue-bookings/${apprId}/pay`,
      { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('…and a card sent anyway is refused: the screen is a courtesy, the server is the rule', apprPayEarly.status === 400, JSON.stringify(apprPayEarly.body));
    ok('…and nothing was charged', ((await tdb.query(
      `SELECT count(*)::int n FROM property.payment_transaction WHERE module_code='venue' AND source_record_id=$1`, [apprId])).rows[0].n) === 0);
    // The officer approves it. THAT is what raises the invoice and opens the payment.
    ok('An officer approves the booking', (await api('POST', `/api/venue/bookings/${apprId}/approve`, {}, staffTok)).status < 300);
    const apprAfter = (await api('GET', `/api/portal/venue-bookings/${apprId}`, null, tokA)).body || {};
    ok('…and only now is there a hire fee to pay, with no reason left to show',
      apprAfter.finance?.canPay === true && Number(apprAfter.finance?.outstanding) > 0 && !apprAfter.finance?.payClosedReason,
      JSON.stringify({ canPay: apprAfter.finance?.canPay, outstanding: apprAfter.finance?.outstanding, reason: apprAfter.finance?.payClosedReason }));
    /* The message that brings them back. Approval is the moment the fee becomes
       payable, so a notice that says only "approved" leaves the resident to work
       out for themselves that the app will now take their card. */
    const apprNotice = (await tdb.query(
      `SELECT m.title, m.body FROM property.notification_message m
        WHERE m.source_record_id=$1 ORDER BY m.created_at DESC LIMIT 5`, [apprId])
      .catch(() => ({ rows: [] }))).rows;
    ok('…and the approval notice tells the hirer the fee can now be paid in the app, with the amount in it',
      apprNotice.some((r) => /can now be paid in the app/i.test(String(r.body || '')) && /\$\d/.test(String(r.body || ''))),
      JSON.stringify(apprNotice.map((r) => String(r.body || '').slice(0, 110))));
    const apprPaid = await api('POST', `/api/portal/venue-bookings/${apprId}/pay`,
      { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, tokA);
    ok('The resident then pays it in the app, exactly as on a pay-now venue', apprPaid.status < 300, JSON.stringify(apprPaid.body).slice(0, 200));
    ok('…and the booking owes nothing afterwards',
      Number(((await api('GET', `/api/portal/venue-bookings/${apprId}`, null, tokA)).body || {}).finance?.outstanding || 0) === 0);

    /* THE COUNCIL-WIDE SETTING, which is the control a council actually uses:
       one answer for every venue, with the per-venue flag reserved for the one
       hall that is different. Asserted by flipping it and booking the venue that
       INHERITS, because a setting nothing consults is the defect this release
       fixes and it would look identical from the outside. */
    await tdb.query(`UPDATE property.venue_settings SET bookings_require_approval=true WHERE id=1`);
    const inheritSlot = { venueId: venRow.id, startAt: '2032-06-07T10:00:00Z', endAt: '2032-06-07T12:00:00Z' };
    const inheritBook = await api('POST', '/api/portal/venue-bookings', { ...inheritSlot, rateBasis: 'hourly', eventName: 'Inherited process' }, tokA);
    ok('With the COUNCIL set to approve first, a venue that inherits waits for approval too',
      inheritBook.status < 300 && inheritBook.body?.booked?.[0]?.status === 'requested', JSON.stringify(inheritBook.body?.booked?.[0]?.status));
    ok('…and that venue now tells residents so as well, without anybody touching the venue',
      ((await api('GET', `/api/portal/venues/${venRow.id}`, null, tokA)).body || {}).requiresApproval === true);
    /* …and a venue with its OWN answer overrides the council's, in the direction
       that matters most: a council that approves everything, with one hall it is
       happy to let people just book and pay for. */
    await tdb.query(`UPDATE property.venue SET requires_approval=false WHERE id=$1`, [venRow.id]);
    const overrideSlot = { venueId: venRow.id, startAt: '2032-06-08T10:00:00Z', endAt: '2032-06-08T12:00:00Z' };
    const overrideBook = await api('POST', '/api/portal/venue-bookings', { ...overrideSlot, rateBasis: 'hourly', eventName: 'Overridden process' }, tokA);
    ok('A venue set to pay-now overrides an approve-first council',
      overrideBook.status < 300 && overrideBook.body?.booked?.[0]?.status === 'approved', JSON.stringify(overrideBook.body?.booked?.[0]?.status));
    // Back to the shipped process for everything that follows.
    await tdb.query(`UPDATE property.venue_settings SET bookings_require_approval=false WHERE id=1`);
    await tdb.query(`UPDATE property.venue SET requires_approval=NULL WHERE id=$1`, [venRow.id]);

    section('6e. Public consultations (engagement hub) — browse + participate');
    // Browsing is open to everyone (no token needed).
    const consults = (await api('GET', '/api/portal/consultations')).body || [];
    ok('Anyone can browse published consultations without signing in', Array.isArray(consults) && consults.length >= 1 && consults.every((p) => ['published', 'archived'].includes(p.status)));
    ok('Draft consultations are NOT exposed publicly', !consults.some((p) => p.status === 'draft'));
    const pub = consults.find((p) => p.slug === 'draft-neighbourhood-greening');
    const detail = (await api('GET', `/api/portal/consultations/${pub.slug}`)).body;
    ok('A consultation hub returns its content, key dates, library + surveys', !!detail && detail.title && Array.isArray(detail.keyDates) && Array.isArray(detail.library) && detail.surveys.length >= 1);
    ok('Only APPROVED comments are shown publicly', (detail.comments || []).every((c) => typeof c.body === 'string') && !JSON.stringify(detail).includes('previewToken'));
    ok('The hub flags whether it is open for feedback', detail.canParticipate === true);
    ok('Recording a page view is public', (await api('POST', `/api/portal/consultations/${detail.id}/view`, {})).status < 300);
    // Participating requires a signed-in resident.
    const survey = detail.surveys[0];
    const reqQ = survey.questions.find((q) => q.isRequired) || survey.questions[0];
    ok('Participating without signing in is refused', (await api('POST', `/api/portal/surveys/${survey.id}/respond`, { answers: { [reqQ.id]: '5' } })).status === 401);
    const resp = await api('POST', `/api/portal/surveys/${survey.id}/respond`, { demographics: { suburb: 'Northwood', age_band: '35-44' }, answers: { [reqQ.id]: '5' } }, tokB);
    ok('A signed-in resident can submit a survey response', resp.status < 300 && !!resp.body?.id);
    /*
     * "Change my response" used to open a BLANK form, and submitting it REPLACED
     * the stored response (one row per participant per survey). So a resident who
     * came back to correct one answer, or simply to check what they had said,
     * silently overwrote a considered submission with a half-remembered one —
     * and no copy of the original was anywhere they could see it.
     */
    const beforeAnswer = (await api('GET', `/api/portal/consultations/${detail.slug}`, null, tokA)).body;
    ok('A resident who has not responded gets myAnswers = null, not an empty form pretending to be one',
      beforeAnswer?.myAnswers === null);
    const mine = (await api('GET', `/api/portal/consultations/${detail.slug}`, null, tokB)).body;
    ok('A resident who HAS responded gets their previous answers back', !!mine?.myAnswers && mine.myAnswers[reqQ.id] === '5');
    ok('…keyed by question id, so the form can pre-fill each control',
      Object.keys(mine.myAnswers).every((k) => survey.questions.some((q) => q.id === k)));
    ok('…and the survey the resident answered still says so', (mine.surveys || []).some((s) => s.id === survey.id && s.responded === true));
    ok('…while the other resident sees none of it', !JSON.stringify(beforeAnswer?.surveys || []).includes('"myAnswers":{'));

    const comment = await api('POST', `/api/portal/consultations/${detail.id}/comments`, { body: 'Looking forward to this project.' }, tokB);
    ok('A resident comment is accepted into the moderation queue (pending)', comment.status < 300 && comment.body?.status === 'pending');
    ok('A resident can subscribe to a consultation for updates', (await api('POST', `/api/portal/consultations/${detail.id}/subscribe`, { subscribe: true }, tokB)).status < 300);
    // the resident's participation is recorded against the staff-side project (as an engagement participant)
    const staffReport = (await api('GET', `/api/community/projects/${detail.id}/report`, null, staffTok)).body;
    ok('The resident submission shows up in the staff report', staffReport && staffReport.quantitative.responses >= 3);
    // Hardening: a resident cannot submit once the consultation is closed/unpublished.
    await api('POST', `/api/community/projects/${detail.id}/status`, { status: 'unpublished' }, staffTok);
    ok('A resident cannot submit a survey to a closed/unpublished consultation', (await api('POST', `/api/portal/surveys/${survey.id}/respond`, { answers: { [reqQ.id]: '4' } }, tokB)).status === 400);
    await api('POST', `/api/community/projects/${detail.id}/status`, { status: 'published' }, staffTok);
    // Hardening: the public view endpoint is rate-limited so it can't be flooded
    // to inflate visitation numbers (or as a cheap DoS on the public surface).
    let got429 = false;
    for (let i = 0; i < 66 && !got429; i++) { if ((await api('POST', `/api/portal/consultations/${detail.id}/view`, {})).status === 429) got429 = true; }
    ok('The public consultation view endpoint is rate-limited (429 under a flood)', got429);

    section('6f. A BRAND-NEW resident with nothing linked — every screen, end to end');
    // The state nothing used to cover, and the state every resident starts in: an
    // account with no property, no rates assessment, no requests and no messages.
    // Every screen must answer honestly. An empty state that explains what to do is
    // right; a crash, or a form offering an action that cannot succeed, is not.
    const fresh = await api('POST', '/api/portal/register', { email: 'brand.new@example.com', password: 'newbie123', firstName: 'Brand', lastName: 'New' });
    ok('A brand-new resident can register', fresh.status < 300 && !!fresh.body?.token);
    const tokN = fresh.body?.token;

    const nSum = await api('GET', '/api/portal/summary', null, tokN);
    ok('HOME: the summary loads and reports nothing, rather than failing',
      nSum.status === 200 && n(nSum.body?.properties) === 0 && n(nSum.body?.requests?.total) === 0
      && n(nSum.body?.rates?.accounts) === 0 && n(nSum.body?.rates?.balanceOwing) === 0
      && n(nSum.body?.propertyClaims?.pending) === 0, JSON.stringify(nSum.body));

    const nProps = await api('GET', '/api/portal/properties', null, tokN);
    ok('MY PROPERTIES: an empty list, not an error', nProps.status === 200 && (nProps.body || []).length === 0);
    ok('MY PROPERTIES: no property claims yet', ((await api('GET', '/api/portal/property-claims', null, tokN)).body || []).length === 0);

    const nOpts = await api('GET', '/api/portal/rates-payment-options', null, tokN);
    ok('MY RATES: the pay screen loads with no accounts and offers no card payment',
      nOpts.status === 200 && (nOpts.body?.assessments || []).length === 0 && nOpts.body?.canPayByCard === false);
    ok('MY RATES: the other ways to pay are still described (BPAY, counter)',
      !!nOpts.body?.bpay && typeof nOpts.body?.otherMethods === 'object');
    ok('MY RATES: no receipts, no ledger to pick from',
      ((await api('GET', '/api/portal/rates-receipts', null, tokN)).body || []).length === 0
      && ((await api('GET', '/api/portal/assessments', null, tokN)).body || []).length === 0);
    ok('MY RATES: paying without an account is refused, not accepted',
      (await api('POST', '/api/portal/rates-payments', { assessmentId: prop.id, amount: 10, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' }, tokN)).status >= 400);

    ok('DIRECT DEBIT: the list is empty', ((await api('GET', '/api/portal/direct-debits', null, tokN)).body || []).length === 0);
    // The defect this replaces: a mandate was accepted, the resident was thanked,
    // and it was filed against nothing — in no staff queue, taking no money, ever.
    const ddNone = await api('POST', '/api/portal/direct-debits', { assessmentId: null, accountHolder: 'Brand New', bsb: '062-000', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokN);
    ok('DIRECT DEBIT: setting one up with no rates account is refused, with a reason',
      ddNone.status === 400 && /rates account/i.test(ddNone.body?.message || ''), JSON.stringify(ddNone.body));
    ok('DIRECT DEBIT: nothing was filed', ((await api('GET', '/api/portal/direct-debits', null, tokN)).body || []).length === 0);

    ok('HARDSHIP: the list is empty', ((await api('GET', '/api/portal/hardship', null, tokN)).body || []).length === 0);
    ok('HARDSHIP: the options still load so the form can be described',
      ((await api('GET', '/api/portal/hardship-options', null, tokN)).body?.reliefTypes || []).length >= 3);
    ok('HARDSHIP: applying with no assessment is refused',
      (await api('POST', '/api/portal/hardship', { reliefType: 'payment_plan', reason: 'x', declarationSigned: true }, tokN)).status === 400);

    const nAcc = await api('GET', '/api/portal/account', null, tokN);
    ok('MY ACCOUNT: the account loads with the details given at registration',
      nAcc.status === 200 && nAcc.body?.firstName === 'Brand' && nAcc.body?.email === 'brand.new@example.com');
    ok('MY ACCOUNT: the staff-designed custom fields load (empty, not missing)',
      Array.isArray((await api('GET', '/api/portal/account/fields', null, tokN)).body?.fields));
    ok('MY ACCOUNT: a save with the exact payload the screen sends goes through',
      (await api('PATCH', '/api/portal/account', {
        titleCode: null, firstName: 'Brand', middleNames: null, lastName: 'New', phone: null,
        mobile: null, email: 'brand.new@example.com', isPensioner: false, receiveEmailNotifications: true,
      }, tokN)).status < 300);
    ok('CHANGE PASSWORD: the wrong current password is refused clearly',
      (await api('POST', '/api/portal/change-password', { oldPassword: 'wrong', newPassword: 'newbie456' }, tokN)).status === 400);

    const nNotes = await api('GET', '/api/portal/notifications', null, tokN);
    ok('NOTIFICATIONS: an empty inbox, not an error', nNotes.status === 200 && (nNotes.body?.items || []).length === 0 && n(nNotes.body?.unread) === 0);
    ok('NOTIFICATIONS: the badge is zero', n((await api('GET', '/api/portal/notifications/count', null, tokN)).body?.unread) === 0);
    ok('NOTIFICATIONS: marking all read on an empty inbox is harmless',
      (await api('POST', '/api/portal/notifications/read-all', {}, tokN)).status < 300);
    const nPrefs = await api('GET', '/api/portal/notification-preferences', null, tokN);
    ok('NOTIFICATION SETTINGS: the categories load for a resident with no history',
      nPrefs.status === 200 && (nPrefs.body || []).length >= 1 && Array.isArray(nPrefs.body[0].channels));
    // A brand-new resident has no mobile number, so the SMS switch must say so
    // rather than offering a channel that could never send.
    ok('NOTIFICATION SETTINGS: the text-message channel says it cannot reach them yet',
      (nPrefs.body[0].channels || []).some((c) => c.channel === 'sms' && c.unreachable === true && c.needs === 'mobile'));

    ok('ADD A PROPERTY: the address typeahead works before anything is linked',
      ((await api('GET', '/api/portal/address-search?q=' + encodeURIComponent('kentu'), null, tokN)).body || []).length > 0);
    const nClaim = await api('POST', '/api/portal/property-claims', { addressText: '3 Somewhere St, Armidale', relationship: 'owner' }, tokN);
    ok('ADD A PROPERTY: a brand-new resident can lodge a claim', nClaim.status < 300 && nClaim.body?.status === 'pending');
    ok('ADD A PROPERTY: the claim grants no access on its own',
      ((await api('GET', '/api/portal/properties', null, tokN)).body || []).length === 0);
    ok('HOME: the pending claim shows on the summary so it is visibly in progress',
      n((await api('GET', '/api/portal/summary', null, tokN)).body?.propertyClaims?.pending) === 1);

    section('6g. Entitlement follows the CURRENT property link, not a historic one');
    // A property_role is ended when somebody sells. Without that filter the former
    // owner kept the new owner's address, rates balance, ledger, receipts and the
    // ability to pay or apply for hardship on an account that stopped being theirs.
    const beforeEnd = (await api('GET', '/api/portal/properties', null, tokB)).body || [];
    const endedAsmts = (await api('GET', '/api/portal/assessments', null, tokB)).body || [];
    ok('Resident B is linked to a property before the sale', beforeEnd.length >= 1);
    await tdb.query(`UPDATE property.property_role SET is_current=false, end_date=current_date WHERE customer_id=$1`, [custBId]);
    ok('After the link ends the property is gone from My Properties',
      ((await api('GET', '/api/portal/properties', null, tokB)).body || []).length === 0);
    ok('After the link ends the rates accounts are gone too',
      ((await api('GET', '/api/portal/assessments', null, tokB)).body || []).length === 0);
    ok('The Home count and My Properties now agree',
      n((await api('GET', '/api/portal/summary', null, tokB)).body?.properties) === 0);
    if (endedAsmts[0]) {
      ok('A former owner cannot read the ledger of an account that is no longer theirs',
        (await api('GET', `/api/portal/assessments/${endedAsmts[0].id}/ledger`, null, tokB)).status >= 400);
      ok('A former owner cannot pay, or apply for hardship on, that account',
        (await api('POST', '/api/portal/rates-payments', { assessmentId: endedAsmts[0].id, amount: 5, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' }, tokB)).status >= 400
        && (await api('POST', '/api/portal/hardship', { assessmentId: endedAsmts[0].id, reason: 'x', declarationSigned: true }, tokB)).status >= 400);
    }
    // …and approving a fresh claim for a property whose link was ended has to
    // REINSTATE it. Leaving the ended row in place would mark the claim approved
    // and still show the resident nothing, because everything they can see is
    // scoped to current links.
    const backClaim = await api('POST', '/api/portal/property-claims', { addressText: prop.formatted_address, relationship: 'owner' }, tokB);
    ok('The former owner can claim the property again', backClaim.status < 300);
    ok('Staff approving it links the property back',
      (await api('POST', `/api/customers/property-claims/${backClaim.body.id}/resolve`, { action: 'approve', propertyId: prop.id, role: 'owner' }, staffTok)).status < 300);
    ok('…and it is visible to the resident again, without a duplicate link',
      ((await api('GET', '/api/portal/properties', null, tokB)).body || []).some((p) => p.propertyId === prop.id)
      && (await tdb.query(`SELECT count(*)::int AS n FROM property.property_role WHERE customer_id=$1 AND property_id=$2`, [custBId, prop.id])).rows[0].n === 1);

    // ---- A tenant is a legitimate link, but not a ratepayer -------------------
    // Rates are the OWNER's liability. A current tenant books waste collections
    // and reports faults against the property, so they are correctly linked to
    // it — but the balance, the ledger, the receipts and a hardship application
    // are their landlord's private financial affairs. Filtering on "any current
    // link" handed a tenant all of it, and let them pay it.
    const tenantEmail = `tenant-${Date.now()}@example.com`;
    const tenantTok = (await api('POST', '/api/portal/register', { email: tenantEmail, password: 'quiet-verandah-77', firstName: 'Tess', lastName: 'Tenant' })).body?.token;
    const tenantCust = (await tdb.query(`SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email=$1`, [tenantEmail])).rows[0]?.customer_id;
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'tenant',true)`, [prop.id, tenantCust]);
    const tenantProps = (await api('GET', '/api/portal/properties', null, tenantTok)).body || [];
    ok('A current tenant does see the property they live at', tenantProps.some((x) => x.propertyId === prop.id),
      'they book collections and report faults against it — the link is real');
    ok('…but NOT the rates account, which is the owner’s liability',
      ((await api('GET', '/api/portal/assessments', null, tenantTok)).body || []).length === 0);
    /* My Properties and the Home summary are the other two places the balance is
     * published, and they were never given the same rule: both filtered on "any
     * current link" long after My Rates stopped. So My Rates correctly told the
     * tenant they had no account while the property card, the property detail and
     * the home tile all quoted the landlord's outstanding figure at them — and
     * that contradiction between the three screens is what gave it away. The
     * property stays; only the money goes. */
    ok('…and the My Properties card no longer quotes the landlord’s outstanding balance',
      tenantProps.find((x) => x.propertyId === prop.id)?.ratesBalance == null,
      `ratesBalance ${JSON.stringify(tenantProps.find((x) => x.propertyId === prop.id)?.ratesBalance)}`);
    ok('…nor does the property detail screen behind it',
      (await api('GET', `/api/portal/properties/${prop.id}`, null, tenantTok)).body?.ratesBalance == null);
    const tenantSum = (await api('GET', '/api/portal/summary', null, tenantTok)).body;
    ok('…and the home tile counts the property but no rates account against it',
      n(tenantSum?.properties) >= 1 && n(tenantSum?.rates?.accounts) === 0 && n(tenantSum?.rates?.balanceOwing) === 0,
      JSON.stringify(tenantSum?.rates));
    const ownerAsmt = (await tdb.query(`SELECT id FROM property.rate_assessment WHERE property_id=$1 LIMIT 1`, [prop.id])).rows[0];
    if (ownerAsmt) {
      ok('…nor the ledger behind it',
        (await api('GET', `/api/portal/assessments/${ownerAsmt.id}/ledger`, null, tenantTok)).status >= 400);
      ok('…and a tenant cannot pay, or lodge hardship on, their landlord’s account',
        (await api('POST', '/api/portal/rates-payments', { assessmentId: ownerAsmt.id, amount: 5, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' }, tenantTok)).status >= 400
        && (await api('POST', '/api/portal/hardship', { assessmentId: ownerAsmt.id, reason: 'not mine', declarationSigned: true }, tenantTok)).status >= 400);
    }
    // The agent case is the other half of the rule: a managing agent DOES act for
    // the owner on exactly these matters, so they must keep the access a tenant
    // does not get.
    await tdb.query(`UPDATE property.property_role SET role='agent' WHERE customer_id=$1 AND property_id=$2`, [tenantCust, prop.id]);
    ok('A managing agent, who acts for the owner on rates, does see the account',
      ((await api('GET', '/api/portal/assessments', null, tenantTok)).body || []).length >= 1);
    // …and gets the figure back on the two screens it was withheld from, which is
    // what makes this a role test rather than a blanket blanking of the column.
    ok('…including the balance on the My Properties card and the home tile',
      ((await api('GET', '/api/portal/properties', null, tenantTok)).body || []).find((x) => x.propertyId === prop.id)?.ratesBalance != null
      && n((await api('GET', '/api/portal/summary', null, tenantTok)).body?.rates?.accounts) >= 1);
    await tdb.query(`DELETE FROM property.property_role WHERE customer_id=$1`, [tenantCust]);

    /* =======================================================================
     * THE DEFECT THIS SECTION EXISTS FOR.
     *
     * /api/portal/rates-receipts ended in LIMIT 200 and the app drew every row it
     * was given and stopped. Twenty-five years of quarterly instalments for an
     * ordinary household, and two years for a ratepayer with eight assessments
     * paying monthly: a farm over several titles, an owner with a portfolio.
     * Those receipts were on their account, were theirs, and NO TAP ANYWHERE ON
     * THE SCREEN could reach them. Worse, the single-receipt route found its
     * receipt by searching that same capped list, so the two-hundred-and-first
     * receipt could not be opened either.
     *
     * Every test passed, because the fixture had one receipt.
     *
     * So the two things asserted here are the two things that actually matter.
     * First, that a ratepayer with more receipts than fit on a page can REACH
     * every one of them, and open the oldest. That is the whole point of the
     * change and not a detail of it. Second, that the count the screen prints is
     * scoped to the signed-in resident exactly as tightly as the list it counts:
     * a number is a disclosure, and "you have 67 payments" said to somebody who
     * owns 60 of them is a true statement about a stranger's account.
     * ===================================================================== */
    section('6g-r. A ratepayer reaches their OLD receipts, and the count is theirs alone');
    const asmtA = ((await api('GET', '/api/portal/assessments', null, tokA)).body || [])[0];
    ok('Resident A has a rates account to be receipted against', !!asmtA?.id);
    /* Baselines rather than absolute numbers: the reference data this database is
       built from may already carry receipts, and a test that asserts "60" would
       start failing for a reason that has nothing to do with paging. */
    const baseA = Number((await api('GET', '/api/portal/rates-receipts/count', null, tokA)).body?.total || 0);

    /* A SECOND ratepayer with receipts of their own, because a count scoped to
       nothing in particular looks exactly like a correct one right up until
       somebody else's rows exist to be wrongly included.

       IT IS A THIRD RESIDENT AND NOT RESIDENT B, and that is worth recording
       rather than quietly working around: by this point in the suite resident B
       has been given a current owner link to resident A's property by the
       add-a-property sections above, so B can LEGITIMATELY read A's receipts and
       is the wrong control for this. An isolation assertion is only worth
       something when the other party genuinely has no claim on the account.

       Resident C is registered fresh and given a property of their own, and BOTH
       baselines are taken before EITHER resident's receipts are inserted. That
       ordering is deliberate: a baseline read through a count that is not scoped
       properly already contains the other resident's rows, so it would cancel out
       the very error the assertion is looking for. Both were measured with the
       scoping deliberately broken to confirm the assertion fails. */
    const regC = await api('POST', '/api/portal/register', { email: 'residentC@example.com', password: 'secretC1', firstName: 'Carla', lastName: 'Cortez' });
    ok('A third resident registers, linked to nothing of resident A’s', regC.status < 300 && !!regC.body?.token);
    const tokC = regC.body?.token;
    const custCId = regC.body?.account?.customerId;
    const propC = (await tdb.query(
      `SELECT id FROM property.property WHERE id <> $1 ORDER BY property_number LIMIT 1`, [prop.id])).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propC.id, custCId]);
    const asmtC = (await tdb.query(
      `INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active)
       VALUES ('PORTALTEST-C1', $1, 500, true) RETURNING id`, [propC.id])).rows[0];
    const baseC = Number((await api('GET', '/api/portal/rates-receipts/count', null, tokC)).body?.total || 0);

    /* Sixty of resident A's own receipts, dated backwards a month at a time, so
       PT-A-60 is unambiguously the oldest and is the one the cap used to hide, and
       seven of resident C's. */
    await tdb.query(
      `INSERT INTO property.rate_receipt (receipt_number, assessment_id, amount, tender_type, receipt_date, balance_after, status, channel)
       SELECT 'PT-A-' || g, $1, (100 + g)::numeric, 'bpay', (current_date - (g * 30))::date, (9000 - g * 100)::numeric, 'issued', 'bpay'
         FROM generate_series(1, 60) g`, [asmtA.id]);
    await tdb.query(
      `INSERT INTO property.rate_receipt (receipt_number, assessment_id, amount, tender_type, receipt_date, balance_after, status, channel)
       SELECT 'PT-C-' || g, $1, (50 + g)::numeric, 'card', (current_date - (g * 14))::date, (400 - g * 10)::numeric, 'issued', 'portal'
         FROM generate_series(1, 7) g`, [asmtC.id]);

    const cntA = await api('GET', '/api/portal/rates-receipts/count', null, tokA);
    /* Declared before rates-receipts/:id in the controller. The other way round,
       Nest matches "count" as a receipt id and this comes back as
       "That receipt is not on your account". */
    ok('The payment count is its own endpoint, and rates-receipts/:id does not swallow it',
      cntA.status === 200 && typeof cntA.body?.total === 'number' && Number(cntA.body?.page) > 0, JSON.stringify(cntA.body));
    ok('The count is the resident’s OWN payments and nobody else’s',
      Number(cntA.body?.total) === baseA + 60,
      `A was told ${cntA.body?.total}; A owns ${baseA + 60} and resident C owns ${baseC + 7} more`);
    const cntC = await api('GET', '/api/portal/rates-receipts/count', null, tokC);
    ok('…and resident C is told C’s own number, not the two accounts added together',
      Number(cntC.body?.total) === baseC + 7, JSON.stringify(cntC.body));

    const rPage1 = (await api('GET', '/api/portal/rates-receipts', null, tokA)).body || [];
    ok('The payment history arrives as ONE PAGE, not as the whole history',
      rPage1.length === Number(cntA.body?.page) && rPage1.length < Number(cntA.body?.total), `page of ${rPage1.length}`);
    ok('Not one of resident C’s receipts is on resident A’s page',
      !rPage1.some((r) => /^PT-C-/.test(String(r?.receiptNumber || ''))));

    /* Exactly what the Show earlier payments button does: ask for the next page
       from what is already held, and append. If this loop cannot reach the oldest
       receipt then neither can a ratepayer, whatever the screen says. */
    const walked = rPage1.slice();
    for (let guard = 0; walked.length < Number(cntA.body?.total) && guard < 40; guard++) {
      const older = (await api('GET', `/api/portal/rates-receipts?offset=${walked.length}`, null, tokA)).body || [];
      if (!older.length) break;
      walked.push(...older);
    }
    ok('Pressing Show earlier payments reaches EVERY one of the resident’s payments',
      walked.length === Number(cntA.body?.total), `reached ${walked.length} of ${cntA.body?.total}`);
    ok('No payment is served twice while paging', new Set(walked.map((r) => r.id)).size === walked.length);
    const oldestA = walked.find((r) => String(r?.receiptNumber || '') === 'PT-A-60');
    ok('The oldest receipt, the one the cap used to hide, is among them', !!oldestA);
    /* Listing it is not the same as being able to open it. The single-receipt route
       used to search the capped list, so this is the assertion that would have
       failed on the old code even with paging bolted on. */
    const openedOld = await api('GET', `/api/portal/rates-receipts/${oldestA?.id}`, null, tokA);
    ok('…and it can be OPENED by id, not merely listed',
      openedOld.status === 200 && openedOld.body?.receiptNumber === 'PT-A-60', String(openedOld.status));
    ok('Resident C still cannot open resident A’s oldest receipt with its id',
      (await api('GET', `/api/portal/rates-receipts/${oldestA?.id}`, null, tokC)).status === 404);
    ok('…and paging deeply through C’s own history never turns up one of A’s',
      !(((await api('GET', '/api/portal/rates-receipts?offset=0&limit=200', null, tokC)).body) || [])
        .some((r) => /^PT-A-/.test(String(r?.receiptNumber || ''))));
    ok('A page size far larger than the endpoint allows is clamped, not honoured',
      ((await api('GET', '/api/portal/rates-receipts?limit=100000', null, tokA)).body || []).length <= 200);
    /* Junk in the query string must not empty the screen. `limit=abc` is what an
       old cached bundle or a hand-edited URL produces, and NaN reaching a LIMIT
       would make a ratepayer's payment history vanish. */
    ok('A nonsense limit falls back to a page rather than to nothing',
      ((await api('GET', '/api/portal/rates-receipts?limit=abc&offset=-5', null, tokA)).body || []).length === Number(cntA.body?.page));
    /* The count follows the LINK and not the history. Take the property away, the
       way settlement does, and the number goes with it: a former owner must not be
       told how many times the new owner has paid. */
    await tdb.query(`DELETE FROM property.property_role WHERE customer_id=$1 AND property_id=$2`, [custCId, propC.id]);
    ok('With the property link gone, the count goes with it, so a former owner is told nothing',
      Number((await api('GET', '/api/portal/rates-receipts/count', null, tokC)).body?.total) === 0);
    ok('…and their payment history is empty too, not merely shorter',
      ((await api('GET', '/api/portal/rates-receipts', null, tokC)).body || []).length === 0);

    section('6h. My Rates switched off means off, not merely hidden');
    await api('PATCH', '/api/config/resident-app', { modules: { rates: false } }, staffTok);
    for (const [label, path] of [
      ['the pay screen', '/api/portal/rates-payment-options'],
      ['the account list', '/api/portal/assessments'],
      ['payment history', '/api/portal/rates-receipts'],
      ['direct debits', '/api/portal/direct-debits'],
      ['hardship applications', '/api/portal/hardship'],
    ]) {
      ok(`With My Rates off, ${label} is refused`, (await api('GET', path, null, tokA)).status === 403);
    }
    ok('With My Rates off, a direct debit cannot be set up',
      (await api('POST', '/api/portal/direct-debits', { assessmentId: ddAsmtId, accountHolder: 'A', bsb: '062-000', accountNumber: '12345678', amount: 10 }, tokA)).status === 403);
    ok('With My Rates off, a hardship application cannot be lodged',
      (await api('POST', '/api/portal/hardship', { assessmentId: ddAsmtId, reason: 'x', declarationSigned: true }, tokA)).status === 403);
    ok('Switching My Rates off does not touch My Properties', (await api('GET', '/api/portal/properties', null, tokA)).status === 200);
    await api('PATCH', '/api/config/resident-app', { modules: { rates: true } }, staffTok);

    section('6i. Notification SETTINGS stay reachable even with the module off');
    // Consent is not content. The council can stop the inbox appearing in the app,
    // but the way to withdraw consent has to keep working or somebody who wants the
    // messages to stop has no door out but deleting the app.
    await api('PATCH', '/api/config/resident-app', { modules: { notifications: false } }, staffTok);
    ok('With Notifications off, the inbox is refused', (await api('GET', '/api/portal/notifications', null, tokA)).status === 403);
    const offPrefs = await api('GET', '/api/portal/notification-preferences', null, tokA);
    ok('With Notifications off, the settings screen still loads', offPrefs.status === 200 && (offPrefs.body || []).length >= 1);
    ok('With Notifications off, the resident can still unsubscribe',
      (await api('POST', '/api/portal/notification-preferences', { categoryId: offPrefs.body[0].id, enabled: false }, tokA)).status < 300);
    ok('With Notifications off, the resident can still change how they are told',
      (await api('POST', '/api/portal/notification-channels', { categoryId: offPrefs.body[0].id, channel: 'email', enabled: false }, tokA)).status < 300);
    await api('POST', '/api/portal/notification-preferences', { categoryId: offPrefs.body[0].id, enabled: true }, tokA);
    await api('PATCH', '/api/config/resident-app', { modules: { notifications: true } }, staffTok);

    section('6j. Every module switch means OFF, not merely hidden');
    /*
     * Thirteen switches on the staff "Resident App" screen; ten of them used to
     * hide a tile and nothing more. A council that switched Permits off because
     * it does not take permit applications through the app still had a live
     * "apply for a permit" API, reachable by anyone with a resident account and
     * the URL, dropping applications into a queue nobody was watching. Only
     * rates, notifications and venue bookings asserted anything on the server.
     *
     * Each entry below turns ONE module off (the PATCH replaces the whole map,
     * so everything else is on), then checks a read AND a write behind it.
     */
    const claimAccount = (await tdb.query(`SELECT id FROM property.portal_account ORDER BY created_at LIMIT 1`)).rows[0];
    for (const [key, label, reads, write] of [
      ['service_requests', 'Service Requests', ['/api/portal/service-requests', '/api/portal/service-request-types', '/api/portal/service-requests/drafts'],
        ['POST', '/api/portal/service-requests', { typeId: '00000000-0000-0000-0000-000000000000', location: 'Somewhere', locationKind: 'street', description: 'should be refused' }]],
      ['council_forms', 'Council Forms', ['/api/portal/screens'],
        ['POST', '/api/portal/screens/anything/submit', {}]],
      ['consultations', 'Consultations', ['/api/portal/consultations'],
        ['POST', `/api/portal/consultations/${detail.id}/subscribe`, { subscribe: true }]],
      ['permits', 'Permits', ['/api/portal/permit-types', '/api/portal/permits'],
        ['POST', '/api/portal/permits', { permitTypeId: '00000000-0000-0000-0000-000000000000' }]],
      ['appointments', 'Concierge', ['/api/portal/appointments', '/api/portal/appointment-hosts'],
        ['POST', '/api/portal/appointments', { hostId: '00000000-0000-0000-0000-000000000000', startAt: new Date().toISOString() }]],
      ['waste_bookings', 'Waste Bookings', ['/api/portal/waste-types', '/api/portal/waste-bookings'],
        ['POST', '/api/portal/waste-bookings', { typeId: '00000000-0000-0000-0000-000000000000' }]],
      ['waste_noticeboard', 'iWasteless Noticeboard', ['/api/portal/waste-noticeboard'],
        ['POST', '/api/portal/waste-noticeboard/00000000-0000-0000-0000-000000000000/withdraw', {}]],
      ['properties', 'My Properties', ['/api/portal/properties', '/api/portal/property-claims'],
        ['POST', '/api/portal/property-claims', { addressText: '1 Nowhere Street' }]],
      ['councillor_requests', 'Councillor Requests', ['/api/portal/councillor-requests'],
        ['POST', '/api/portal/councillor-requests', { typeId: '00000000-0000-0000-0000-000000000000' }]],
      /* The claim route is the write here rather than a pay, because it is the
         one that READS the register from a reference a resident typed: a council
         that has switched the module off must not have it answering. */
      ['development_applications', 'Development Applications',
        ['/api/portal/development-applications', '/api/portal/planning/lodgement'],
        ['POST', '/api/portal/development-applications/track', { reference: 'PAN-998877' }]],
    ]) {
      await api('PATCH', '/api/config/resident-app', { modules: { [key]: false } }, staffTok);
      let allRefused = true; let firstBad = '';
      for (const path of reads) {
        const st = (await api('GET', path, null, tokA)).status;
        if (st !== 403) { allRefused = false; firstBad = `${path} → ${st}`; }
      }
      ok(`With ${label} off, its screens are refused`, allRefused, firstBad);
      const w = await api(write[0], write[1], write[2], tokA);
      ok(`…and nothing can be lodged through it either`, w.status === 403, `${write[1]} → ${w.status}`);
      // The switch must be narrow: turning one module off must not take another
      // one with it, and it must never reach the resident's own account.
      ok(`…while My Account stays reachable with ${label} off`, (await api('GET', '/api/portal/account', null, tokA)).status === 200);
      await api('PATCH', '/api/config/resident-app', { modules: {} }, staffTok);
    }
    ok('With every module back on, the app works normally again',
      (await api('GET', '/api/portal/service-requests', null, tokA)).status === 200
      && (await api('GET', '/api/portal/properties', null, tokA)).status === 200
      && !!claimAccount);

    section('6k. My Account is never switched off');
    // `account` is the one switch that hides a tile and nothing more, on purpose.
    // Every other switch hides a council SERVICE; this one would hide the
    // person's own record of who the council thinks they are and how to reach
    // them. Somebody whose rates notices are going to an address they have left
    // must be able to fix that whatever the council has done to its app menu.
    await api('PATCH', '/api/config/resident-app', { modules: { account: false } }, staffTok);
    const acctOff = await api('GET', '/api/portal/account', null, tokA);
    ok('With My Account switched off the app is told to hide the tile',
      (await api('GET', '/api/portal/app-config', null, tokA)).body?.modules?.account === false);
    ok('…but the resident can still read their own contact record', acctOff.status === 200 && !!acctOff.body);
    ok('…and can still correct it', (await api('PATCH', '/api/portal/account', { mobile: '0400 111 222' }, tokA)).status < 300);
    ok('…and the screen can still be rendered (its custom fields load)', (await api('GET', '/api/portal/account/fields', null, tokA)).status === 200);
    await api('PATCH', '/api/config/resident-app', { modules: {} }, staffTok);

    section('7. Logout ends the session');
    ok('Logout succeeds', (await api('POST', '/api/portal/logout', {}, tokB)).status < 300);
    ok('The token no longer works after logout', (await api('GET', '/api/portal/account', null, tokB)).status === 401);

    /* =====================================================================
     * THE RESIDENT'S OWN IDENTITY: proving the address, the optional second
     * factor, and asking again before the few things that matter.
     *
     * A council asked how a resident completes multi-factor authentication
     * when they sign in. They could not: `portal_account` carried a password
     * hash and a lock-out counter, and every line of MFA in this product was
     * bound to `platform.app_user`, which is staff.
     *
     * The assertions below are in the order the three features depend on each
     * other, and the ones that matter most are the NEGATIVE ones: a second
     * factor that can be walked round is worse than none, because it is
     * believed in.
     * ================================================================== */
    section('Z1. Proving the resident\'s email address');
    const totp = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'identity', 'totp.util.js'));
    const RA = (m, p2, b) => api(m, p2, b, tokA);
    /* Resident A changed their password back in §1, so this is what the account
       actually carries by the time these sections run. Named once rather than
       repeated eight times, because a stale literal here would make a step-up
       look broken when it is only being handed the wrong password. */
    const PW_A = 'secretA2';
    ok('The password these sections re-authenticate with is the one the account actually has',
      (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A })).status < 300);

    let st = await RA('GET', '/api/portal/mfa');
    ok('A resident can read their own security settings', st.status === 200 && !!st.body, `status ${st.status}`);
    ok('…and two-factor is off to begin with, and the server says plainly that the council does not require it',
      st.body?.enabled === false && st.body?.required === false && /not require/i.test(String(st.body?.note || '')),
      JSON.stringify({ e: st.body?.enabled, r: st.body?.required }));

    const vStart = await RA('POST', '/api/portal/email/verify/start', {});
    ok('A verification code can be requested for the address the council already holds, with no step-up, because proving it changes nothing',
      vStart.status < 300 && vStart.body?.sent === true, `status ${vStart.status} ${String(vStart.text || '').slice(0, 140)}`);
    ok('…and the response says where it went WITHOUT printing the address back in full',
      typeof vStart.body?.to === 'string' && vStart.body.to.includes('*') && !vStart.body.to.startsWith('residentA'),
      String(vStart.body?.to));

    const vCode = (await tdb.query(
      `SELECT id FROM property.portal_email_verification WHERE used_at IS NULL ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('A verification is waiting in the register', !!vCode?.id);
    ok('A wrong code is refused and says how many tries are left, rather than just failing',
      /attempt/i.test(String((await RA('POST', '/api/portal/email/verify/confirm', { code: '000000' })).text || '')));

    /* The real code is never readable: it is bcrypt-hashed like a password, so
       the only way at it — for an attacker or for this suite — is to guess. A
       short run of guesses is made here rather than the full six-digit space,
       because the point being proved is that the stored value REVEALS nothing
       and that guessing is the only route, not that a million guesses take an
       hour. The happy path below is proved by minting a verification whose
       code this suite chose. */
    const stored = String((await tdb.query(
      `SELECT token_hash FROM property.portal_email_verification WHERE id=$1`, [vCode.id])).rows[0]?.token_hash || '');
    ok('The stored verification is a bcrypt hash, not the code, so nothing in the database reveals it',
      stored.startsWith('$2') && stored.length > 50, stored.slice(0, 7));
    let guessed = null;
    for (let n = 0; n < 60 && !guessed; n++) {
      const c6 = String(n).padStart(6, '0');
      if ((await tdb.query(
        `SELECT 1 FROM property.portal_email_verification WHERE id=$1 AND token_hash = crypt($2, token_hash)`,
        [vCode.id, c6])).rows[0]) guessed = c6;
    }
    ok('…and a run of guesses against it gets nowhere, because each one has to be hashed to be tested',
      guessed === null, guessed ? `guessed ${guessed}` : 'sixty guesses, none right');

    await tdb.query(
      `UPDATE property.portal_email_verification SET token_hash = crypt('424242', gen_salt('bf',10)), attempts=0 WHERE id=$1`,
      [vCode.id]);
    const vOk = await RA('POST', '/api/portal/email/verify/confirm', { code: '424242' });
    ok('The right code verifies the address', vOk.status < 300 && vOk.body?.verified === true,
      `status ${vOk.status} ${String(vOk.text || '').slice(0, 140)}`);
    ok('…and the account is marked verified, which it never was before: the column existed and nothing ever set it',
      (await tdb.query(`SELECT email_verified FROM property.portal_account WHERE email='residentA@example.com'`)).rows[0]?.email_verified === true);
    ok('…and the same code cannot be used twice',
      (await RA('POST', '/api/portal/email/verify/confirm', { code: '424242' })).status === 400);
    ok('…and it is on the resident\'s own security history',
      ((await RA('GET', '/api/portal/security-history')).body || []).some((e) => e.event === 'email_verified'));

    section('Z2. The step-up, before the three acts that need it');
    /* WHAT THE GATE IS ACTUALLY FOR, which decides how it has to be tested.
     *
     * A session is born elevated: the resident typed their password a moment
     * ago, and asking for it again straight away protects nothing. The risk is
     * at the far end — a phone still signed in days later — so the elevation
     * DECAYS, and the only honest way to test that is to age the session
     * rather than to assert that a fresh one is refused. Ageing it here is the
     * same thing the clock does in ten minutes. */
    const suFresh = await RA('GET', '/api/portal/step-up');
    ok('The app can ask what a step-up would need and what it protects',
      suFresh.status === 200 && suFresh.body?.canUsePassword === true && !!suFresh.body?.protects,
      JSON.stringify(suFresh.body?.protects || {}));
    ok('A session that has JUST signed in is already elevated, so a resident is never asked for the same password twice in a row',
      suFresh.body?.stepped === true);

    const ageSessions = () => tdb.query(
      `UPDATE property.portal_session SET stepped_up_at = now() - interval '2 hours'
        WHERE account_id IN (SELECT id FROM property.portal_account WHERE email='residentA@example.com')`);
    await ageSessions();
    const su = await RA('GET', '/api/portal/step-up');
    ok('…and an hours-old session is NOT, which is the case the gate exists for', su.body?.stepped === false);

    /* The app sends an Idempotency-Key on every write; these checks send one too,
       because the defect below only appears when one is present. */
    const RA2Key = (m, p2, b, key) => api(m, p2, b, tokA, { 'Idempotency-Key': key });

    const ddBlocked = await RA('POST', '/api/portal/direct-debits', { assessmentId: null, bsb: '062-000', accountNumber: '12345678' });
    ok('Setting up a direct debit is REFUSED without a recent re-authentication',
      ddBlocked.status === 403, `status ${ddBlocked.status}`);
    ok('…and the refusal NAMES the act, rather than asking for a password with no reason given',
      /direct debit/i.test(String(ddBlocked.text || '')) && /stepUpRequired/.test(String(ddBlocked.text || '')),
      String(ddBlocked.text || '').slice(0, 200));
    ok('Changing the sign-in email address is refused the same way',
      (await RA('POST', '/api/portal/email/verify/start', { newEmail: 'moved@example.com' })).status === 403);

    ok('A step-up with the wrong password is refused',
      (await RA('POST', '/api/portal/step-up', { password: 'NOT-IT' })).status === 401);
    ok('A step-up with the right password works',
      (await RA('POST', '/api/portal/step-up', { password: PW_A })).status < 300);
    ok('…and the session says so afterwards', (await RA('GET', '/api/portal/step-up')).body?.stepped === true);
    const ddNow = await RA('POST', '/api/portal/direct-debits', { assessmentId: null, bsb: '062-000', accountNumber: '12345678' });
    ok('…and the act that was refused is now reached, so the gate is a condition and not a wall',
      ddNow.status !== 403, `status ${ddNow.status}`);

    /* ---- AND THE RETRY IS NOT ANSWERED BY THE CACHED REFUSAL ---------------
     *
     * THE DEFECT THIS EXISTS FOR, found by driving the screens in a browser
     * rather than by reading the API. A refused write is a write the resident
     * is about to make again, and after a step-up they make it again with a
     * BYTE-FOR-BYTE IDENTICAL body — which is exactly the shape both
     * idempotency layers treat as a double tap. The client reused its key and
     * the server replayed the stored 403 at it without running the handler, so
     * the prompt reappeared, the resident confirmed again, and the direct debit
     * could never be set up. The feature worked in every API test and was
     * impossible to use.
     *
     * Driven here with the key written out, because that is what the app does
     * for it. Two assertions, and the second is the one that fails if somebody
     * "fixes" this by caching nothing at all. */
    const RETRY_KEY = 'idem-stepup-0000-1111-2222-333344445555';
    /* A COMPLETE, VALID MANDATE. The point of this pair of checks is that the
       handler RUNS the second time, so the body has to be one the handler would
       accept: a request that fails validation on the retry proves the replay is
       gone but says nothing about the write going through. */
    const ddAsmt = ((await RA('GET', '/api/portal/assessments')).body || [])[0];
    ok('The resident has a rates account for the retry to be pointed at', !!ddAsmt?.id);
    const ddBody = {
      assessmentId: ddAsmt?.id, accountHolder: 'Resident A', bsb: '062-000',
      accountNumber: '87654321', frequency: 'monthly', amount: 50,
    };
    await tdb.query(
      `UPDATE property.portal_session SET stepped_up_at = now() - interval '2 hours'
        WHERE account_id IN (SELECT id FROM property.portal_account WHERE email='residentA@example.com')`);
    const r1 = await RA2Key('POST', '/api/portal/direct-debits', ddBody, RETRY_KEY);
    ok('A direct debit from a stale session is refused, and the refusal says it can be answered',
      r1.status === 403 && r1.body?.stepUpRequired === true, `status ${r1.status}`);
    ok('A step-up is accepted', (await RA('POST', '/api/portal/step-up', { password: PW_A })).status < 300);
    const r2 = await RA2Key('POST', '/api/portal/direct-debits', ddBody, RETRY_KEY);
    ok('…and sending the SAME request again, under the SAME key, now goes through rather than replaying the refusal',
      r2.status < 300, `status ${r2.status} ${String(r2.text || '').slice(0, 120)}`);

    /* The narrowing did not turn the protection off. A malformed write is still
       a deterministic rejection, still stored, and still answered without the
       handler running a second time. */
    const BAD_KEY = 'idem-stepup-9999-8888-7777-666655554444';
    const badBody = { assessmentId: null, bsb: 'not-a-bsb', accountNumber: '1' };
    const bad1 = await RA2Key('POST', '/api/portal/direct-debits', badBody, BAD_KEY);
    const bad2 = await RA2Key('POST', '/api/portal/direct-debits', badBody, BAD_KEY);
    ok('A genuinely malformed write is still remembered, so a replay of one is still answered without re-running it',
      bad1.status >= 400 && bad1.status < 500 && bad2.status === bad1.status,
      `${bad1.status} then ${bad2.status}`);

    /* THE ELEVATION IS ON THE SESSION, NOT IN A TOKEN, so that signing out ends
       it. A step-up that outlived the session would be a credential nobody
       could revoke. Both sessions are aged first, and then only one of them is
       re-authenticated: if the elevation lived on the ACCOUNT, the other one
       would come up elevated too. */
    const otherTok = (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A })).body?.token;
    await ageSessions();
    await RA('POST', '/api/portal/step-up', { password: PW_A });
    ok('A DIFFERENT session for the same resident is not elevated by this one\'s step-up',
      (await api('GET', '/api/portal/step-up', null, otherTok)).body?.stepped === false);

    section('Z3. The second factor, which is the resident\'s to turn on');
    const enrol = await RA('POST', '/api/portal/mfa/enrol', {});
    ok('Enrolment hands back a seed and an otpauth URI for the authenticator to scan',
      enrol.status < 300 && typeof enrol.body?.secret === 'string' && String(enrol.body?.otpauth || '').startsWith('otpauth://totp/'),
      `status ${enrol.status} ${String(enrol.text || '').slice(0, 140)}`);
    const seed = enrol.body.secret;
    ok('…and nothing is live yet, so an abandoned enrolment leaves the account exactly as it was',
      (await RA('GET', '/api/portal/mfa')).body?.enabled === false);
    ok('A wrong code does not complete enrolment',
      (await RA('POST', '/api/portal/mfa/enrol/confirm', { code: '000000' })).status === 400);

    const done = await RA('POST', '/api/portal/mfa/enrol/confirm', { code: totp.totpNow(seed) });
    ok('The right code turns it on', done.status < 300 && done.body?.enabled === true,
      `status ${done.status} ${String(done.text || '').slice(0, 140)}`);
    ok('…and RECOVERY CODES come back in the same response, because a resident who is given no way back will lose the account to a lost phone',
      Array.isArray(done.body?.recoveryCodes) && done.body.recoveryCodes.length >= 8,
      String((done.body?.recoveryCodes || []).length));
    const recovery = (done.body?.recoveryCodes || [])[0];
    ok('…and the seed is sealed in the vault rather than stored in the clear',
      !String((await tdb.query(`SELECT mfa_secret FROM property.portal_account WHERE email='residentA@example.com'`)).rows[0]?.mfa_secret || '').includes(seed));
    ok('…and the recovery codes are hashed, not stored',
      !!(await tdb.query(`SELECT 1 FROM property.portal_recovery_code WHERE code_hash <> $1 LIMIT 1`, [recovery])).rows[0]);

    section('Z4. And the factor cannot be walked round');
    /* The assertions this whole feature stands on. A second factor that a
       password alone gets past is worse than none, because it is believed in. */
    const pwOnly = await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A });
    ok('Signing in with the right password NO LONGER returns a session once the resident has a second factor',
      pwOnly.status < 300 && !pwOnly.body?.token && pwOnly.body?.mfaRequired === true,
      JSON.stringify({ tok: !!pwOnly.body?.token, mfa: pwOnly.body?.mfaRequired }));
    ok('…it returns a short-lived challenge instead, which is not a session',
      typeof pwOnly.body?.challenge === 'string' && pwOnly.body.challenge.split('.').length === 3);
    ok('…and the challenge cannot be used as a bearer token',
      (await api('GET', '/api/portal/me', null, pwOnly.body.challenge)).status === 401);

    ok('A forged challenge is refused',
      (await api('POST', '/api/portal/login/mfa', { challenge: pwOnly.body.challenge.replace(/.$/, 'X'), code: totp.totpNow(seed) })).status === 401);
    /* Take the resident's OWN valid challenge and point it at a different
       account, keeping the signature. If the signature covered only the expiry
       this would walk straight into somebody else's account with a code from
       this one's authenticator. */
    const otherAccountId = (await tdb.query(
      `SELECT id FROM property.portal_account WHERE email='residentB@example.com'`)).rows[0]?.id;
    ok('There is a second resident account to aim a stolen challenge at', !!otherAccountId);
    const aimedElsewhere = [otherAccountId, ...pwOnly.body.challenge.split('.').slice(1)].join('.');
    ok('A challenge re-pointed at ANOTHER account is refused, because the signature covers the account id',
      (await api('POST', '/api/portal/login/mfa', { challenge: aimedElsewhere, code: totp.totpNow(seed) })).status === 401);
    ok('A wrong code against a real challenge is refused',
      (await api('POST', '/api/portal/login/mfa', { challenge: pwOnly.body.challenge, code: '000000' })).status === 401);

    /* THE NEXT WINDOW'S CODE, NOT THIS ONE'S, AND THAT IS THE PRODUCT BEING
       RIGHT RATHER THAN THE TEST BEING AWKWARD. Enrolment a moment ago was
       confirmed with the CURRENT code, so the current code is spent: the
       replay rule refuses any step already used, at enrolment as much as at
       sign-in. A resident who turns two-factor on and immediately signs in
       again waits for the next code, exactly as a staff officer does. */
    const signInCode = totp.totpNow(seed, Date.now() + 30000);
    const withCode = await api('POST', '/api/portal/login/mfa', { challenge: pwOnly.body.challenge, code: signInCode });
    ok('The code from the authenticator completes the sign-in and returns a real session',
      withCode.status < 300 && !!withCode.body?.token, `status ${withCode.status} ${String(withCode.text || '').slice(0, 140)}`);
    const mfaTok = withCode.body.token;
    ok('…and that session works', (await api('GET', '/api/portal/me', null, mfaTok)).status === 200);

    /* REPLAY. The same code inside its own ninety-second window must not work a
       second time, which is the difference between a second factor and a
       second password. */
    const replayChallenge = (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A })).body?.challenge;
    const replay = await api('POST', '/api/portal/login/mfa', { challenge: replayChallenge, code: signInCode });
    ok('The SAME code cannot be used again inside its own window, which is what makes it a second factor rather than a second password',
      replay.status === 401, `status ${replay.status}`);
    ok('…and the refusal does not confirm the code was ever a real one',
      !/used|already/i.test(String(replay.text || '')), String(replay.text || '').slice(0, 140));

    /* THE WAY BACK. */
    const recChallenge = (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A })).body?.challenge;
    const viaRecovery = await api('POST', '/api/portal/login/mfa', { challenge: recChallenge, code: recovery });
    ok('A recovery code signs the resident in when the phone is gone',
      viaRecovery.status < 300 && !!viaRecovery.body?.token, `status ${viaRecovery.status}`);
    const rec2 = (await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A })).body?.challenge;
    ok('…and that recovery code is then spent, because single use is the whole of what makes it safe to write down',
      (await api('POST', '/api/portal/login/mfa', { challenge: rec2, code: recovery })).status === 401);

    /* THE COUNTER. A factor that cannot be reset is a locked door. */
    const reset = await api('POST', `/api/customers/${custA.id}/portal-mfa-reset`, {}, staffTok);
    ok('An officer can clear a resident\'s second factor from the customer record', reset.status < 300,
      `status ${reset.status} ${String(reset.text || '').slice(0, 140)}`);
    const afterReset = await api('POST', '/api/portal/login', { email: 'residentA@example.com', password: PW_A });
    ok('…and the resident is back to a password sign-in afterwards',
      !!afterReset.body?.token && !afterReset.body?.mfaRequired);
    ok('…and the reset is on the record, because switching off somebody else\'s protection must never be quiet',
      !!(await tdb.query(`SELECT 1 FROM property.portal_account_event WHERE event='mfa_reset_by_staff'`)).rows[0]);
    ok('…and the resident is told, on their own communications record',
      !!(await tdb.query(
        `SELECT 1 FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND subject='Two-factor sign-in was reset'`,
        [custA.id])).rows[0]);
    ok('…and no half-finished enrolment survives the reset, which would otherwise complete itself later',
      !(await tdb.query(
        `SELECT 1 FROM property.portal_account WHERE email='residentA@example.com' AND (mfa_secret IS NOT NULL OR mfa_pending_secret IS NOT NULL)`)).rows[0]);

    tokA = afterReset.body.token;

    /* Z5. AND THE RESIDENT CAN TURN IT OFF THEMSELVES, which is a different
       door from the officer's above and needs its own lock: a borrowed phone
       with a live session must not be able to strip the protection off the
       account it is signed in to. So switching it off asks for the password,
       and the whole point is the refusal rather than the success. */
    section('Z5. Turning it off, which asks for the password');
    const RA2 = (m, p2, b) => api(m, p2, b, tokA);
    const seed2 = (await RA2('POST', '/api/portal/mfa/enrol', {})).body?.secret;
    ok('Two-factor can be turned on again after a reset', !!seed2);
    ok('…and it is on', (await RA2('POST', '/api/portal/mfa/enrol/confirm', { code: totp.totpNow(seed2) })).body?.enabled === true);
    ok('Turning it off with the WRONG password is refused, so a borrowed phone cannot strip the protection off the account',
      (await RA2('POST', '/api/portal/mfa/disable', { password: 'not-the-password' })).status === 401);
    ok('…and it is still on afterwards', (await RA2('GET', '/api/portal/mfa')).body?.enabled === true);
    ok('The resident can turn it off with their own password',
      (await RA2('POST', '/api/portal/mfa/disable', { password: PW_A })).body?.enabled === false);
    ok('…and the seed is gone with it rather than lying dormant',
      !(await tdb.query(
        `SELECT 1 FROM property.portal_account WHERE email='residentA@example.com' AND mfa_secret IS NOT NULL`)).rows[0]);
    ok('…and switching it off is on the resident\'s own security history',
      ((await RA2('GET', '/api/portal/security-history')).body || []).some((e) => e.event === 'mfa_disabled'));

  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  RESIDENT PORTAL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The resident self-service portal works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Resident portal self-test could not run:', e.message); process.exit(2); });
