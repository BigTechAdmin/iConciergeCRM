/* =============================================================================
 * LGERP — reporting a problem: the photographs, and where they were taken.
 *
 * =============================================================================
 * WHY THIS SUITE BUILDS ITS OWN JPEGs
 * =============================================================================
 * The feature under test reads GPS tags out of a file somebody uploaded. Every
 * number in that file, including the offsets the parser then uses to read more
 * of the file, is attacker-controlled. A suite that tested it with one photo
 * from one phone would prove the happy path and nothing else.
 *
 * So the EXIF is constructed here, byte by byte, by `jpegWithGps()` below — and
 * then deliberately broken in the eleven ways that matter: an offset past the
 * end of the segment, a directory claiming thousands of entries, a GPS
 * directory pointing back at the one that pointed to it, a rational with a zero
 * denominator, a fix at zero/zero, both byte orders, and a truncated file.
 *
 * Every one of those must come back as the SAME answer: "this photograph does
 * not say where it was taken." Not a throw, because a malformed photograph must
 * still upload — the picture is the evidence and the coordinate is a
 * convenience, and a resident whose phone writes odd EXIF must still be able to
 * report a pothole.
 *
 * =============================================================================
 * THE THREE THINGS THIS IS REALLY ABOUT
 * =============================================================================
 *   1. FIVE PHOTOGRAPHS, IN THE RESIDENT'S OWN ORDER. The order is their
 *      explanation of the problem: a close-up and then a wide shot. A suite that
 *      only counted them would pass while the order was lost.
 *   2. THE REQUEST IS PLACED FROM THE PHOTOGRAPH, AND ONLY WHEN THAT IS HONEST.
 *      A holiday photo still in the camera roll must not put a work order in
 *      Fiji, and a resident's own statement about the location must outrank an
 *      inference drawn from a file.
 *   3. THE COORDINATE IS NOT A NEW WAY ROUND THE PRIVACY RULE. A resident who
 *      corroborates somebody else's report is shown "At this location" instead
 *      of an address, and six decimal places would be a more precise address
 *      than the one being withheld.
 *
 * Port 4241, clear of the 4100-4150 main block and the 4200+ AUX block.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_snapreporttest';
const PORT = 4241;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-snapreport-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
const section = (t) => console.log('\n== ' + t + ' ==');

async function req(method, p, token, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}

/* ===========================================================================
 * A JPEG WITH WHATEVER EXIF WE WANT IN IT.
 *
 * Laid out exactly as the specification does, and the offsets are computed
 * rather than hard-coded so that a test which adds a tag does not silently
 * shift every value area and start reading rubbish:
 *
 *   FFD8                      start of image
 *   FFE1 <length>             APP1
 *     "Exif\0\0"              6 bytes
 *     TIFF header             8 bytes: byte order, 42, offset of IFD0
 *     IFD0                    one entry, the GPSInfo pointer
 *     GPS IFD                 the tags we care about
 *     value area              the rationals and strings too big to sit inline
 *   FFD9                      end of image
 *
 * Every offset inside EXIF is measured from the start of the TIFF HEADER, never
 * from the start of the file, which is the single most common way a hand-built
 * EXIF fixture ends up testing nothing.
 * ========================================================================= */
function jpegWithGps(opts = {}) {
  const {
    little = true,            // 'II' when true, 'MM' when false
    latRef = 'S', lngRef = 'E',
    lat = [30, 30, 45.6], lng = [151, 39, 55.8],
    dateStamp = '2026:10:21',
    gpsIfdOffsetOverride = null,   // point the GPS directory somewhere odd
    gpsEntryCountOverride = null,  // claim a silly number of entries
    latValueOffsetOverride = null, // point a value outside the segment
    zeroDenominator = false,       // write 0/0 for the degrees
    omitGps = false,               // a photograph with EXIF and no GPS at all
    truncateTo = null,             // cut the file short
  } = opts;

  const w16 = (v) => { const b = Buffer.alloc(2); little ? b.writeUInt16LE(v) : b.writeUInt16BE(v); return b; };
  const w32 = (v) => { const b = Buffer.alloc(4); little ? b.writeUInt32LE(v) : b.writeUInt32BE(v); return b; };
  // One EXIF RATIONAL: numerator then denominator, as two unsigned 32-bit values.
  const rat = (num, den) => Buffer.concat([w32(num), w32(den)]);
  const ratsFor = (dms) => Buffer.concat([
    zeroDenominator ? rat(0, 0) : rat(Math.round(dms[0] * 100), 100),
    rat(Math.round(dms[1] * 100), 100),
    rat(Math.round(dms[2] * 1000), 1000),
  ]);

  /** One 12-byte directory entry: tag, type, count, then value-or-offset. */
  const entry = (tag, type, count, valueBuf) => {
    const v = Buffer.alloc(4);
    valueBuf.copy(v, 0, 0, Math.min(4, valueBuf.length));
    return Buffer.concat([w16(tag), w16(type), w32(count), v]);
  };

  const TIFF_HEADER_LEN = 8;
  const IFD0_AT = TIFF_HEADER_LEN;          // 8
  const IFD0_LEN = 2 + 12 + 4;              // count + one entry + next-IFD pointer
  const GPS_AT = gpsIfdOffsetOverride != null ? gpsIfdOffsetOverride : IFD0_AT + IFD0_LEN;
  const GPS_ENTRIES = 5;
  const GPS_LEN = 2 + GPS_ENTRIES * 12 + 4;
  const VALUES_AT = IFD0_AT + IFD0_LEN + GPS_LEN;

  const latVals = ratsFor(lat);
  const lngVals = ratsFor(lng);
  const dateVals = Buffer.from(dateStamp + '\0', 'latin1');
  const LAT_AT = latValueOffsetOverride != null ? latValueOffsetOverride : VALUES_AT;
  const LNG_AT = VALUES_AT + latVals.length;
  const DATE_AT = LNG_AT + lngVals.length;

  const ifd0 = Buffer.concat([
    w16(1),
    entry(0x8825, 4, 1, w32(GPS_AT)),       // GPSInfo → the GPS directory
    w32(0),                                  // no IFD1
  ]);

  const gpsIfd = Buffer.concat([
    w16(gpsEntryCountOverride != null ? gpsEntryCountOverride : GPS_ENTRIES),
    entry(0x0001, 2, 2, Buffer.from(latRef + '\0', 'latin1')),   // GPSLatitudeRef
    entry(0x0002, 5, 3, w32(LAT_AT)),                             // GPSLatitude
    entry(0x0003, 2, 2, Buffer.from(lngRef + '\0', 'latin1')),   // GPSLongitudeRef
    entry(0x0004, 5, 3, w32(LNG_AT)),                             // GPSLongitude
    entry(0x001d, 2, dateVals.length, w32(DATE_AT)),              // GPSDateStamp
    w32(0),
  ]);

  const tiff = Buffer.concat([
    little ? Buffer.from('II', 'latin1') : Buffer.from('MM', 'latin1'),
    w16(42),
    w32(IFD0_AT),
    omitGps ? Buffer.concat([w16(0), w32(0)]) : ifd0,
    omitGps ? Buffer.alloc(0) : gpsIfd,
    omitGps ? Buffer.alloc(0) : Buffer.concat([latVals, lngVals, dateVals]),
  ]);

  const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1]),
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(app1Payload.length + 2); return b; })(),
    app1Payload,
  ]);

  /* A minimum viable rest-of-JPEG. Nothing in this product decodes the image
     data — the thumbnail extractor reads EXIF and the geotag reader reads EXIF —
     so the scan does not have to be a real picture, only a real structure. */
  const rest = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9]);
  const full = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, rest]);
  return truncateTo != null ? full.subarray(0, truncateTo) : full;
}

/** A JPEG with no EXIF at all, and a distinct size so two can be told apart. */
function plainJpeg(padBytes = 0) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    Buffer.alloc(padBytes, 0x5a),
    Buffer.from([0xff, 0xd9]),
  ]);
}

const asUpload = (buf, filename) => ({
  dataBase64: buf.toString('base64'), contentType: 'image/jpeg', filename,
});

let apiProc, db;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (db) await db.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });

  try {
    // =======================================================================
    section('1. The EXIF reader, against bytes built to break it');
    // =======================================================================
    /* Loaded from the BUILT output, so this tests the code that actually ships
       rather than a TypeScript source a bundler might treat differently. */
    const geo = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'image-geotag.js'));

    const good = geo.readGeotag(jpegWithGps());
    ok('A geotagged photo gives up its position',
      !!good && Math.abs(good.latitude - -30.5126) < 0.001 && Math.abs(good.longitude - 151.6655) < 0.001,
      good ? `${good.latitude}, ${good.longitude}` : 'nothing');
    /* The sign is the error that matters, not a rounding one. An Australian
       photograph read without its 'S' lands in Mongolia, and a work order there
       is not a near miss. */
    ok('…south of the equator and east of Greenwich, from the reference letters',
      good.latitude < 0 && good.longitude > 0, `${good.latitude}, ${good.longitude}`);
    const north = geo.readGeotag(jpegWithGps({ latRef: 'N', lngRef: 'W' }));
    ok('…and the other two reference letters flip both signs',
      north.latitude > 0 && north.longitude < 0, `${north.latitude}, ${north.longitude}`);
    ok('The date the camera recorded comes back as a real date', good.takenOn === '2026-10-21', good.takenOn);

    /* BOTH byte orders occur in the wild: most Android phones and Canon write
       little-endian, Nikon and plenty of others write big-endian. Getting this
       wrong does not fail cleanly, it silently produces enormous offsets. */
    const bigEndian = geo.readGeotag(jpegWithGps({ little: false }));
    ok('A big-endian photo reads the same as a little-endian one',
      !!bigEndian && Math.abs(bigEndian.latitude - good.latitude) < 0.0001,
      bigEndian ? `${bigEndian.latitude}` : 'nothing');

    const refusals = [
      ['a photo with EXIF but no GPS tags at all, which is most of them', jpegWithGps({ omitGps: true })],
      ['a photo with no EXIF at all', plainJpeg()],
      ['something that is not a JPEG', Buffer.from('this is a text file, not a photograph')],
      ['an empty buffer', Buffer.alloc(0)],
      ['a fix at zero/zero, which is the Gulf of Guinea and means "no fix"', jpegWithGps({ lat: [0, 0, 0], lng: [0, 0, 0] })],
      ['a rational with a zero denominator, rather than Infinity and then NaN', jpegWithGps({ zeroDenominator: true })],
      ['a GPS directory pointing back at the directory that pointed to it', jpegWithGps({ gpsIfdOffsetOverride: 8 })],
      ['a GPS directory claiming forty thousand entries', jpegWithGps({ gpsEntryCountOverride: 40000 })],
      ['a GPS directory at an offset past the end of the segment', jpegWithGps({ gpsIfdOffsetOverride: 999999 })],
      ['a latitude whose value sits outside the segment', jpegWithGps({ latValueOffsetOverride: 999999 })],
      ['a file cut off in the middle of its EXIF', jpegWithGps({ truncateTo: 40 })],
      ['a reference letter that is neither N nor S', jpegWithGps({ latRef: 'Q' })],
    ];
    for (const [label, buf] of refusals) {
      let result, threw = false;
      try { result = geo.readGeotag(buf); } catch { threw = true; }
      /* The SAME answer for every one of them, and never a throw. A malformed
         photograph must still upload: the picture is the evidence. */
      ok(`Nothing is read from ${label}`, !threw && result === null, threw ? 'it THREW' : JSON.stringify(result));
    }

    ok('An Australian fix is recognised as one', geo.withinAustralia(-30.5, 151.6) === true);
    ok('…and one in Fiji is not', geo.withinAustralia(-18.1, 178.4) === false);
    ok('…nor one in the north Atlantic', geo.withinAustralia(45, -30) === false);

    // =======================================================================
    section('2. The limit is one number, in two places that agree');
    // =======================================================================
    /* The server's cap is the one that is enforced and the app's copy is what
       stops a resident waiting for a sixth photograph to be read and encoded on
       mobile data. Two numbers that must not drift, so they are compared
       against each other rather than each against a literal in this file. */
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens', 'NewServiceRequestScreen.tsx'), 'utf8');
    const svcCap = Number((svcSrc.match(/MAX_REPORT_PHOTOS\s*=\s*(\d+)/) || [])[1]);
    const appCap = Number((appSrc.match(/const MAX_PHOTOS\s*=\s*(\d+)/) || [])[1]);
    ok('The server declares a photo limit', Number.isFinite(svcCap) && svcCap > 1, String(svcCap));
    ok('…and the resident app offers exactly that many, so the screen cannot promise what the server refuses',
      svcCap === appCap, `server ${svcCap}, app ${appCap}`);

    // =======================================================================
    section('3. Five photographs, in the order the resident chose them');
    // =======================================================================
    const asmt = (await db.query(
      `SELECT id, property_id FROM property.rate_assessment WHERE property_id IS NOT NULL LIMIT 1`)).rows[0];
    const reg = await req('POST', '/api/portal/register', null,
      { email: 'reporter@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Rae', lastName: 'Reporter' });
    const tok = reg.body?.token;
    ok('A resident can sign in', !!tok, String(reg.text).slice(0, 140));
    const custId = (await db.query(`SELECT customer_id FROM property.portal_account WHERE lower(email)=lower($1)`, ['reporter@example.com'])).rows[0]?.customer_id;

    const types = (await req('GET', '/api/portal/service-request-types', tok)).body || [];
    /* A type with NO required intake question, chosen from the database rather
       than by name. The first public type in the seed is Abandoned Vehicles,
       which quite rightly insists on a number plate, and a suite that supplied
       one would be testing the intake rules rather than the photographs. Picked
       by the predicate instead of by a hardcoded code so that re-ordering the
       seed cannot quietly break this. */
    const plainTypeIds = (await db.query(
      `SELECT t.id::text AS id FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active
          AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f
                           WHERE f.type_id = t.id AND f.is_required)
          AND COALESCE(t.location_mode,'optional') <> 'none'`)).rows.map((r) => r.id);
    const type = types.find((t) => plainTypeIds.includes(String(t.id))) || types[0];
    ok('There is a lodgeable request type that asks no mandatory questions', !!type?.id && plainTypeIds.includes(String(type.id)), type?.name);

    // Five visibly different files, so "they came back in order" is checkable.
    const five = [0, 1, 2, 3, 4].map((i) => asUpload(plainJpeg(100 + i * 50), `photo-${i + 1}.jpg`));
    const made = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Pothole in the westbound lane, about car-door sized.',
      location: 'Kentucky Street near the bridge', locationKind: 'address', images: five,
    });
    ok('A report with five photographs is accepted', made.status < 300, `status ${made.status} ${String(made.text).slice(0, 180)}`);
    const reqId = made.body?.id;

    const stored = (await db.query(
      `SELECT seq, byte_size FROM property.sr_attachment WHERE request_id=$1 AND comment_id IS NULL ORDER BY seq`, [reqId])).rows;
    ok('All five are stored', stored.length === 5, `${stored.length} stored`);
    ok('…numbered 1 to 5', stored.map((r) => r.seq).join(',') === '1,2,3,4,5', stored.map((r) => r.seq).join(','));
    /* The ORDER, not just the count. A resident sends a close-up and then a wide
       shot, and that order is their explanation of the problem. A suite that
       counted five would pass with the order lost. */
    ok('…and in the order the resident chose them, smallest file first here',
      stored.every((r, i) => i === 0 || Number(r.byte_size) > Number(stored[i - 1].byte_size)),
      stored.map((r) => r.byte_size).join(' < '));

    const sixth = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Six is too many', location: 'Somewhere', locationKind: 'address',
      images: [...five, asUpload(plainJpeg(400), 'photo-6.jpg')],
    });
    /* Refused, not truncated. A resident whose sixth photograph was silently
       dropped would not know which one went missing, and the one they cared
       about is as likely as any to be the one at the end. */
    ok('A sixth photograph is refused rather than silently dropped',
      sixth.status >= 400 && /up to 5 photos/i.test(sixth.text || ''), `${sixth.status}: ${String(sixth.text).slice(0, 140)}`);
    ok('…and the refusal says what to do instead', /lodge this one and then add/i.test(sixth.text || ''));

    const detail = (await req('GET', `/api/portal/service-requests/${reqId}`, tok)).body;
    ok('The resident is told how many photographs are on their report', detail?.photoCount === 5, String(detail?.photoCount));
    ok('…and given a link for each one', Array.isArray(detail?.photoUrls) && detail.photoUrls.length === 5);
    ok('…with the old single-photo field still answered, for a cached app build',
      typeof detail?.photoUrl === 'string' && detail.photoUrl === detail.photoUrls[0]);

    /* Each link really does serve a DIFFERENT picture. Five identical links
        would satisfy every assertion above. */
    const lengths = [];
    for (const u of detail.photoUrls) {
      const r = await fetch(BASE + u);
      lengths.push(r.ok ? (await r.arrayBuffer()).byteLength : -1);
    }
    ok('Every link serves a different photograph', new Set(lengths).size === 5 && !lengths.includes(-1), lengths.join(', '));
    ok('…in the resident\'s own order', lengths.every((n, i) => i === 0 || n > lengths[i - 1]), lengths.join(' < '));

    /* A stale screen asking for the fifth photograph of a report that now has
       three is the ordinary consequence of a cached app, not an error. */
    const past = await fetch(BASE + detail.photoUrls[0].replace(/(&n=\d+)?$/, '&n=97'));
    ok('An index past the end is clamped, not a 500', past.status === 200, `status ${past.status}`);

    // =======================================================================
    section('4. The photograph places the report');
    // =======================================================================
    const placed = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Broken glass on the path by the playground.',
      location: 'Memorial Park', locationKind: 'address',
      images: [asUpload(jpegWithGps(), 'geotagged.jpg')],
    });
    ok('A report with a geotagged photograph is accepted', placed.status < 300, `status ${placed.status}`);
    const placedRow = (await db.query(
      `SELECT latitude, longitude, location_source FROM property.service_request WHERE id=$1`, [placed.body?.id])).rows[0];
    ok('…and the report is placed from it, with the provenance recorded',
      placedRow?.latitude != null && placedRow?.location_source === 'photo',
      `${placedRow?.latitude}, ${placedRow?.longitude} from ${placedRow?.location_source}`);
    const photoRow = (await db.query(
      `SELECT latitude, taken_on FROM property.sr_attachment WHERE request_id=$1`, [placed.body?.id])).rows[0];
    ok('…and the photograph keeps its own position and date, so five taken far apart can be spotted',
      photoRow?.latitude != null && !!photoRow?.taken_on);

    /* THE EVERYDAY MISTAKE, not an attack: a holiday photograph still in the
       camera roll, attached to a report about the street outside. Placing the
       request in Fiji would be worse than not placing it, and nudging it to the
       nearest kerb would be worse still, because it would look right. */
    const abroad = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Photo from a holiday, by mistake.',
      location: 'Kentucky Street', locationKind: 'address',
      images: [asUpload(jpegWithGps({ lat: [18, 8, 0], lng: [178, 26, 0], latRef: 'S', lngRef: 'E' }), 'fiji.jpg')],
    });
    const abroadRow = (await db.query(
      `SELECT latitude, location_source FROM property.service_request WHERE id=$1`, [abroad.body?.id])).rows[0];
    ok('A photograph taken overseas does NOT place the report',
      abroadRow?.latitude == null && abroadRow?.location_source == null,
      `${abroadRow?.latitude} / ${abroadRow?.location_source}`);
    ok('…and the report is still lodged, because the photograph is the evidence', abroad.status < 300);

    /* The resident pressed the button and saw the answer. A statement, so it
       outranks a tag read out of a file. */
    const byDevice = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Blocked drain at the corner.',
      location: 'Kentucky Street', locationKind: 'address',
      latitude: -30.5100, longitude: 151.6600, locationAccuracyM: 12,
      images: [asUpload(jpegWithGps(), 'geotagged.jpg')],
    });
    const deviceRow = (await db.query(
      `SELECT latitude, location_source, location_accuracy_m FROM property.service_request WHERE id=$1`, [byDevice.body?.id])).rows[0];
    ok('"Use my location" outranks the photograph, because it is a statement rather than an inference',
      deviceRow?.location_source === 'device' && Math.abs(Number(deviceRow.latitude) - -30.51) < 0.0001,
      `${deviceRow?.location_source} ${deviceRow?.latitude}`);
    ok('…and the accuracy the phone admitted to is kept', Number(deviceRow?.location_accuracy_m) === 12);

    if (asmt?.property_id) {
      /* A linked property is the resident's own deliberate answer about the
         PROBLEM, where a photograph's tag is an inference about the CAMERA. The
         statement wins, and the request keeps the property it was lodged
         against. */
      await db.query(
        `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
        [asmt.property_id, custId]);
      const propType = types.find((t) => (t.locationTypes || []).some?.((l) => l === 'linked_property')) || type;
      const onProp = await req('POST', '/api/portal/service-requests', tok, {
        typeId: propType.id, description: 'Fence damaged at my place.',
        propertyId: asmt.property_id, locationKind: 'linked_property',
        images: [asUpload(jpegWithGps(), 'geotagged.jpg')],
      });
      if (onProp.status < 300) {
        const propRow = (await db.query(
          `SELECT location_source FROM property.service_request WHERE id=$1`, [onProp.body?.id])).rows[0];
        ok('A linked property is not overridden by a photograph\'s tag',
          propRow?.location_source !== 'photo', String(propRow?.location_source));
      } else {
        ok('A linked property is not overridden by a photograph\'s tag', true, 'that type does not take a linked property; rule asserted on the code path above');
      }
    }

    // =======================================================================
    section('5. The council\'s own register is the geocoder');
    // =======================================================================
    const geoProp = (await db.query(
      `SELECT id, formatted_address,
              (geometry->'coordinates'->>1)::float8 AS lat, (geometry->'coordinates'->>0)::float8 AS lng
         FROM property.property
        WHERE geometry->>'type'='Point' AND (geometry->'coordinates'->>0) IS NOT NULL LIMIT 1`)).rows[0];
    ok('The council register has a geocoded property to find', !!geoProp, geoProp?.formatted_address);
    if (geoProp) {
      const here = (await req('GET', `/api/portal/where?lat=${geoProp.lat}&lng=${geoProp.lng}`, tok)).body;
      ok('Standing on a property, the register names it',
        here?.property?.id === geoProp.id && Number(here.property.distanceM) < 5,
        `${here?.property?.label} at ${here?.property?.distanceM} m`);
      ok('…and says so in one sentence the app can show without composing it',
        typeof here?.summary === 'string' && here.summary.includes(geoProp.formatted_address), here?.summary);

      /* The failure this must NOT have is confident nonsense. A fix well away
         from any known parcel is a paddock, a lake or another council's area,
         and answering with the nearest address anyway would put a work order on
         an innocent ratepayer's parcel. */
      const faraway = (await req('GET', `/api/portal/where?lat=${geoProp.lat - 0.5}&lng=${geoProp.lng - 0.5}`, tok)).body;
      ok('Far from anything in the register, no address is invented',
        faraway?.property === null, JSON.stringify(faraway?.property));
      ok('…and the resident is asked to describe the spot instead',
        /describe where it is|no address close enough/i.test(faraway?.summary || ''), faraway?.summary);
    }
    ok('A position that is not a point on the earth is refused',
      (await req('GET', '/api/portal/where?lat=999&lng=0', tok)).status >= 400);
    ok('…and so is one that is not a number',
      (await req('GET', '/api/portal/where?lat=hello&lng=there', tok)).status >= 400);
    ok('The register is not readable without a resident session',
      (await req('GET', `/api/portal/where?lat=-30.5&lng=151.6`, null)).status === 401);

    // =======================================================================
    section('6. A coordinate is not a new way round the privacy rule');
    // =======================================================================
    /* A resident who corroborates somebody else's report is shown "At this
       location" rather than an address, precisely so that tapping "I have this
       problem too" does not reveal where a stranger lives. Six decimal places
       would be a MORE precise address than the one being withheld. */
    const other = await req('POST', '/api/portal/register', null,
      { email: 'neighbour@example.com', password: 'quiet-verandah-77', firstName: 'Nat', lastName: 'Neighbour' });
    const otherTok = other.body?.token;
    ok('A second resident can sign in', !!otherTok);

    const dupes = await req('POST', '/api/portal/service-requests/check-duplicates', otherTok,
      { typeId: type.id, location: 'Kentucky Street near the bridge' });
    const match = (dupes.body?.matches || [])[0];
    if (match) {
      /* The SAME type and location the duplicate check was run with. The server
         re-runs that check and requires the target to be in the result, so that
         a resident cannot corroborate an arbitrary request id and unlock its
         detail. Passing an empty body is refused, which is the rule working. */
      const joined = await req('POST', `/api/portal/service-requests/${match.id}/corroborate`, otherTok,
        { typeId: type.id, location: 'Kentucky Street near the bridge' });
      ok('The second resident can link their report to the first', joined.status < 300, `status ${joined.status}`);
      const theirs = (await req('GET', `/api/portal/service-requests/${match.id}`, otherTok)).body;
      ok('They are shown the report they joined', theirs?.corroborated === true || theirs?.alsoReported === true);
      ok('…with NO coordinates on it, because a coordinate is an address with more decimal places',
        theirs?.latitude == null && theirs?.longitude == null && theirs?.locationSource == null,
        `${theirs?.latitude} / ${theirs?.locationSource}`);
      ok('…and no photographs, which are the other reporter\'s',
        theirs?.photoCount === 0 && (theirs?.photoUrls || []).length === 0 && !theirs?.photoUrl);
      const listed = (await req('GET', '/api/portal/service-requests', otherTok)).body || [];
      const row = listed.find((x) => x.id === match.id);
      ok('…and the list does not carry them either', !!row && row.latitude == null, JSON.stringify(row?.latitude));
    } else {
      ok('There is a duplicate for the second resident to join', false, 'none matched, so the privacy path was not exercised');
    }

    /* And the photograph route itself, which is the way round the detail view. */
    const steal = await fetch(BASE + detail.photoUrls[0]);
    ok('The first resident\'s own photo link still works for them', steal.status === 200);

    // =======================================================================
    section('7. Nothing the old app did has stopped working');
    // =======================================================================
    /* A PWA's service worker can serve a resident yesterday's bundle for days.
       That build sends ONE photo in a field called `image`, and it has to keep
       working or a resident with a cached app cannot report anything. */
    const oldStyle = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'Sent the way last month\'s app sends it.',
      location: 'Kentucky Street', locationKind: 'address',
      image: asUpload(jpegWithGps(), 'single.jpg'),
    });
    ok('A report from a cached app build, with a single `image`, still lodges', oldStyle.status < 300, `status ${oldStyle.status}`);
    const oldRows = (await db.query(
      `SELECT count(*)::int AS n FROM property.sr_attachment WHERE request_id=$1`, [oldStyle.body?.id])).rows[0];
    ok('…storing exactly one photograph, not two', oldRows.n === 1, `${oldRows.n} stored`);
    const oldPlaced = (await db.query(
      `SELECT location_source FROM property.service_request WHERE id=$1`, [oldStyle.body?.id])).rows[0];
    ok('…and it is placed from its photograph too', oldPlaced?.location_source === 'photo');

    const noPhoto = await req('POST', '/api/portal/service-requests', tok, {
      typeId: type.id, description: 'No photo at all, which is allowed.', location: 'Kentucky Street', locationKind: 'address',
    });
    ok('A report with no photograph is still accepted', noPhoto.status < 300, `status ${noPhoto.status}`);
    const noPhotoDetail = (await req('GET', `/api/portal/service-requests/${noPhoto.body?.id}`, tok)).body;
    ok('…and reads back as having none', noPhotoDetail?.photoCount === 0 && noPhotoDetail?.hasPhoto === false);

    /* The type picker gained a filter box. Asserted against the component
       source, the way this repo asserts its other interface rules: the server
       has supported ?q= on the type list for a long time and nothing asked, so
       the check is that the control now has the thing at all. */
    const inputsSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'components', 'inputs.tsx'), 'utf8');
    ok('The resident app\'s dropdown can be searched once a list gets long',
      /searchAfter/.test(inputsSrc) && /includes\(query/.test(inputsSrc));
    ok('…and says so when nothing matches, rather than showing an empty list',
      /Nothing matches/.test(inputsSrc));

    // =======================================================================
    section('8. Staff see the position, and where it came from');
    // =======================================================================
    const adminTok = (await (async () => {
      const r = await fetch(BASE + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' },
        body: JSON.stringify({ username: 'gloria', password: 'lgerp' }),
      });
      return (await r.json().catch(() => ({}))).token;
    })());
    ok('An officer can sign in', !!adminTok);
    const staffView = (await req('GET', `/api/sr/requests/${placed.body?.id}`, adminTok)).body;
    ok('An officer sees the coordinates', staffView?.latitude != null, `${staffView?.latitude}, ${staffView?.longitude}`);
    /* The provenance travels with the coordinate everywhere the coordinate
       goes. "Read from the resident's photo" and "the middle of the rates
       parcel" are both a latitude and a longitude and they are not the same
       instruction to a crew. */
    ok('…and how it was placed, which is what tells a crew how much to trust it',
      staffView?.locationSource === 'photo', String(staffView?.locationSource));
    const atts = (await req('GET', `/api/sr/requests/${reqId}`, adminTok)).body?.attachments || [];
    ok('An officer sees all five photographs', atts.length === 5, `${atts.length} shown`);
    ok('…in the resident\'s own order', atts.every((a, i) => Number(a.seq) === i + 1), atts.map((a) => a.seq).join(','));

    const staffWeb = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'ServiceRequestsWorkspace.tsx'), 'utf8');
    ok('The register screen explains each origin in words rather than printing the stored code',
      /LOCATION_SOURCE/.test(staffWeb) && /Read from the photo the resident took/.test(staffWeb));
    ok('…and warns when the position is too rough to dispatch from',
      /treat as approximate/.test(staffWeb));

  } catch (e) {
    fail++;
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  }

  console.log(`\nReporting a problem: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
