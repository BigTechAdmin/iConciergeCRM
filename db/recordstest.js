/* =============================================================================
 * LGERP records-metadata self-test — a file store becoming a RECORD store.
 *
 * blobcrypttest proves the bytes are encrypted. attachstoretest proves they are
 * where the row says they are. This proves the third property, and the only one
 * that cannot be added afterwards: that every file the council stores is
 * DESCRIBED as a record at the moment it arrives.
 *
 * An EDRMS does not accept files, it accepts records — a title, the date ON the
 * document, an author, a classification, a container, a security marking and a
 * disposal class. Up to migration 0214 LGERP stored a file name, a MIME type, a
 * byte count and an upload timestamp. Everything else in the EDRMS work can be
 * built later and applied retrospectively to everything a council holds;
 * metadata cannot, because a document filed today with nothing but a file name
 * is a document a person has to describe by hand later.
 *
 * What is asserted, and why each one is here:
 *
 *   1.  EVERY ONE OF THE SIX TABLES captures, through the real service path.
 *       Seven blob columns, ten write sites, and the way this goes wrong is that
 *       one of them is forgotten — exactly as four of the seven ignored
 *       ATTACHMENT_STORAGE until 0212 went back for them.
 *   2.  THE CLASSIFICATION IS DERIVED, never typed, and the FALLBACK CHAIN
 *       works: a typed mapping wins, an unmapped document type falls back to the
 *       register's default, and nothing lands unclassified by accident.
 *   3.  THE TWO PARTIAL INDEXES. A second fallback row for one register is
 *       REFUSED. A plain UNIQUE(register_code, document_type) would have
 *       accepted fifteen of them, because in PostgreSQL NULL does not collide
 *       with itself — the trap this project has fallen into three times.
 *   4.  AN EDITED ROW SURVIVES RE-DERIVATION. A person's correction outranks a
 *       re-classification and a backfill, for ever.
 *   5.  THE BACKFILL IS IDEMPOTENT and never overwrites a captured or edited
 *       row. Run it twice and the second run changes nothing.
 *   6.  THE CUSTODY CHECK refuses custodian='edrms' with no record number. A
 *       pointer to nothing is how a council discovers at audit that a capture
 *       "succeeded" and nothing is there.
 *   7.  A MIGRATED DOCUMENT keeps the MANIFEST's document date and is marked
 *       'migrated' — the council supplied that, we did not guess it.
 *   8.  A THUMBNAIL IS NOT A SECOND RECORD.
 *   9.  A CAPTURE FAILURE DOES NOT FAIL AN UPLOAD. Proved by breaking the
 *       metadata table underneath a live server and uploading anyway.
 *  10.  A DESCRIPTION IS THROWN AWAY when the file it describes is deleted or
 *       cleared by an erasure. A record title carries an address, and there is
 *       no foreign key that would remove it.
 *  11.  RESIDENT PRIVACY. No portal route reads the records register, and the
 *       administration endpoints are not reachable without a staff permission.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/recordstest.js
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

const TEST_DB = 'lgerp_recordstest';
const PORT = 4171;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-records-'));
const SOURCE = path.join(SCRATCH, 'records-share');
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

/** A 1x1 PNG, so the thumbnail path is genuinely exercised. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const RUN = crypto.randomBytes(5).toString('hex').toUpperCase();
const marker = (k) => `LGERPREC${RUN}${k}`;
const b64 = (k) => Buffer.from('FILE:' + marker(k) + ' '.repeat(200)).toString('base64');

const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';
const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const MANIFEST = ['File Path', 'Record Type', 'Record Number', 'Document Title', 'Document Type', 'Document Date', 'Source System'];

let apiProc = null, tdb = null;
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
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/** Wait for a queued job to finish, so a background backfill is not raced. */
async function drainJobs(ms = 12000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const n = Number((await tdb.query(
      `SELECT count(*)::int AS n FROM platform.job WHERE queue='records.backfill' AND status IN ('queued','running')`)).rows[0].n);
    if (n === 0) return true;
    await sleep(400);
  }
  return false;
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP records-metadata self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  fs.mkdirSync(SOURCE, { recursive: true });
  fs.writeFileSync(path.join(SOURCE, 's107.pdf'), Buffer.from('%PDF-1.4\n' + marker('MIG') + ' '.repeat(400)));

  tdb = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);
  /** The records description of one stored file, by its (table, column, row). */
  const meta = (table, column, id) => one(
    `SELECT * FROM platform.record_metadata WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3`, [table, column, id]);

  try {
    // =====================================================================
    section('1. EVERY TABLE CAPTURES, THROUGH THE REAL SERVICE PATH');
    // Seven blob columns over six tables, ten write sites. The failure this
    // guards against is one of them being forgotten — which is exactly what
    // happened to four of the seven and external storage before 0212.
    // =====================================================================
    if (!await startApi({
      MIGRATION_DOCUMENT_ROOTS: SOURCE,
    }, env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The API starts and a staff member can sign in', !!tok);

    const srId = (await one(`SELECT id FROM property.service_request ORDER BY created_at LIMIT 1`)).id;
    const propId = (await one(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).id;
    const propNum = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 1`)).v;
    const kbId = (await one(`SELECT id FROM property.kb_article LIMIT 1`)).id;
    const wasteId = (await one(`SELECT id FROM property.waste_booking LIMIT 1`)).id;
    const posId = (await one(`SELECT id FROM property.position LIMIT 1`)).id;
    const incId = (await one(`SELECT id FROM property.whs_incident LIMIT 1`))?.id ?? null;
    const custA = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);

    const up = {};
    up.sr = (await P(`/api/sr/requests/${srId}/attachments`,
      { filename: 'evidence.png', contentType: 'image/png', dataBase64: PNG })).body?.id;
    up.doc = (await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'certificate.txt', contentType: 'text/plain',
        docType: 'Certificate', dataBase64: b64('DOC') })).body?.id;
    up.prop = (await P(`/api/properties/${propId}/attachments`,
      { fileName: 'title-search.txt', mimeType: 'text/plain', contentBase64: b64('PROP') })).body?.id;
    up.hr = (await P(`/api/org/positions/${posId}/documents`,
      { filename: 'contract.txt', contentType: 'text/plain', docType: 'Contract', dataBase64: b64('HR') })).body?.id;
    up.kb = (await P(`/api/kb/articles/${kbId}/attachments`,
      { filename: 'procedure.txt', contentType: 'text/plain', dataBase64: b64('KB') })).body?.id;
    up.waste = (await P(`/api/waste/bookings/${wasteId}/attachments`,
      { filename: 'kerbside.txt', contentType: 'text/plain', dataBase64: b64('WASTE') })).body?.id;
    if (incId) up.whs = (await P(`/api/whs/incidents/${incId}/documents`,
      { filename: 'incident.txt', contentType: 'text/plain', docType: 'Report', dataBase64: b64('WHS') })).body?.id;
    const hall = ((await G('/api/venue/venues')).body || []).find((v) => /town hall/i.test(v.name));
    up.venue = (await P('/api/venue/bookings', {
      venueId: hall?.id, customerId: custA.id, eventName: 'Records test hire',
      startAt: '2033-03-04T10:00:00Z', endAt: '2033-03-04T12:00:00Z', rateBasis: 'hourly',
      intakeData: { on_site_contact: 'Jane Organiser' },
      insuranceDoc: { dataBase64: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(marker('VENUE'))]).toString('base64'),
                      contentType: 'application/pdf', filename: 'coc.pdf' },
    })).body?.id;
    ok('A file of every kind uploads', Object.values(up).every(Boolean), Object.keys(up).join(', '));

    const captured = {
      'service request photo': await meta('property.sr_attachment', 'data', up.sr),
      'record attachment': await meta('property.attachment', 'content', up.doc),
      'property attachment': await meta('property.attachment', 'content', up.prop),
      'HR document': await meta('property.hr_document', 'data', up.hr),
      'knowledge base attachment': await meta('property.kb_attachment', 'data', up.kb),
      'waste booking photo': await meta('property.waste_attachment', 'data', up.waste),
      'venue certificate': await meta('property.venue_booking', 'insurance_doc', up.venue),
    };
    if (up.whs) captured['WHS incident document'] = await meta('property.hr_document', 'data', up.whs);
    for (const [label, m] of Object.entries(captured)) {
      ok(`Described as a record on upload: ${label}`, !!m && m.metadata_source === 'captured',
        m ? `source=${m.metadata_source}` : 'no metadata row');
    }
    ok('…and every one of them has a title, a register and a classification',
      Object.values(captured).every((m) => m && m.title && m.register_code && m.record_class),
      Object.values(captured).map((m) => m && m.register_code).join(', '));

    // The composed title. The point of a default that is right nine times in ten
    // is that a busy officer does not have to retype it.
    const propMeta = captured['property attachment'];
    ok('The title is COMPOSED from the register, the record and the date, not just the file name',
      /—/.test(propMeta.title) && propMeta.title.includes('/'), propMeta.title);
    ok('…and the property attachment is filed against the property\'s own business number',
      propMeta.external_container && propMeta.external_container.includes(propNum), propMeta.external_container);

    const docMeta = captured['record attachment'];
    ok('The officer\'s own filing category becomes the document type — nobody is shown a thesaurus',
      docMeta.document_type === 'Certificate', String(docMeta.document_type));

    const hrMeta = captured['HR document'];
    ok('A personnel document is confidential without anybody marking it so',
      hrMeta.security_marking === 'confidential', hrMeta.security_marking);
    ok('…and lands in its own register, from entity_code — a position file is not an employee file',
      hrMeta.register_code === 'hr_position', hrMeta.register_code);

    const srMeta = captured['service request photo'];
    ok('A private service-request photo is marked council-internal, not public',
      srMeta.security_marking === 'council', srMeta.security_marking);
    ok('…and no reporter\'s NAME is recorded as the author of a resident record',
      srMeta.author === null, String(srMeta.author));

    // =====================================================================
    section('2. A THUMBNAIL IS NOT A SECOND RECORD');
    // =====================================================================
    const thumbed = await one(
      `SELECT (thumb_data IS NOT NULL) AS has_thumb FROM property.sr_attachment WHERE id=$1`, [up.sr]);
    ok('The service-request image really did produce a thumbnail', thumbed?.has_thumb === true);
    ok('…and the thumbnail has NO records description of its own',
      await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE blob_column='thumb_data'`) === 0);
    note('It is a 64 KB copy of the same photograph with the same disposal. Two records where the council');
    note('has one would export twice and let a later disposal destroy one copy and leave the other.');

    // =====================================================================
    section('3. CLASSIFICATION IS DERIVED — THE FALLBACK CHAIN');
    // =====================================================================
    ok('A typed mapping wins: "Certificate" on a property is classified as a certificate',
      docMeta.record_class === 'Property certificates', docMeta.record_class);

    const oddId = (await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'odd.txt', contentType: 'text/plain',
        docType: 'Nobody Has Ever Mapped This', dataBase64: b64('ODD') })).body?.id;
    const oddMeta = await meta('property.attachment', 'content', oddId);
    ok('A document type nobody has mapped falls back to the REGISTER\'S default — nothing lands unclassified',
      oddMeta?.record_class === 'Property management', oddMeta?.record_class);
    ok('…and the document type it was given is still kept, so the map can be corrected later',
      oddMeta?.document_type === 'Nobody Has Ever Mapped This', oddMeta?.document_type);

    const caseId = (await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'case.txt', contentType: 'text/plain',
        docType: 'cErTiFiCaTe', dataBase64: b64('CASE') })).body?.id;
    ok('Matching ignores case — "certificate" and "Certificate" are one filing category, not two',
      (await meta('property.attachment', 'content', caseId))?.record_class === 'Property certificates');

    const seeded = (await G('/api/records/position')).body;
    ok('Every register LGERP knows about has a default classification in the shipped map',
      Array.isArray(seeded?.missingFallback) && seeded.missingFallback.length === 0,
      JSON.stringify(seeded?.missingFallback));
    ok('…and the shipped map ships NO disposal classes, because inventing an authority reference would be worse than none',
      seeded?.mappingsWithoutDisposal === seeded?.classMap?.filter((c) => !c.disposalClass).length
      && seeded.mappingsWithoutDisposal > 0, String(seeded?.mappingsWithoutDisposal));

    // =====================================================================
    section('4. TWO PARTIAL INDEXES, NOT ONE COMPOSITE UNIQUE');
    // UNIQUE (register_code, document_type) does not do what it reads like: in
    // PostgreSQL NULL does not collide with itself, so it would accept fifteen
    // fallback rows for one register and the lookup would depend on which came
    // back first. This project has been bitten by it three times.
    // =====================================================================
    let dupFallback = null;
    try {
      await tdb.query(
        `INSERT INTO platform.record_class_map (register_code, document_type, record_class)
         VALUES ('property', NULL, 'A second default that must not exist')`);
    } catch (e) { dupFallback = e.message; }
    ok('A SECOND default row for one register is refused by the database',
      !!dupFallback && /uq_record_class_default|duplicate key/i.test(dupFallback), (dupFallback || 'ACCEPTED').slice(0, 90));
    ok('…and there is still exactly one default for that register',
      await count(`SELECT count(*)::int AS n FROM platform.record_class_map WHERE register_code='property' AND document_type IS NULL`) === 1);

    let dupTyped = null;
    try {
      await tdb.query(
        `INSERT INTO platform.record_class_map (register_code, document_type, record_class)
         VALUES ('property', 'Certificate', 'A second typed row that must not exist')`);
    } catch (e) { dupTyped = e.message; }
    ok('A second TYPED row for the same register and document type is refused too',
      !!dupTyped && /uq_record_class_typed|duplicate key/i.test(dupTyped), (dupTyped || 'ACCEPTED').slice(0, 90));

    // =====================================================================
    section('5. THE CUSTODY CHECK — A POINTER TO NOTHING IS REFUSED');
    // Two systems independently applying disposal to one record is the failure
    // that ends up in an audit finding. Custody may not pass to an EDRMS
    // without the record number that proves something is actually there.
    // =====================================================================
    let custody = null;
    try {
      await tdb.query(
        `UPDATE platform.record_metadata SET custodian='edrms' WHERE blob_table='property.attachment' AND row_id=$1`, [up.doc]);
    } catch (e) { custody = e.message; }
    ok('custodian=\'edrms\' with no record number is refused',
      !!custody && /record_metadata_custody_chk/.test(custody), (custody || 'ACCEPTED').slice(0, 80));
    ok('…and the document is still in LGERP\'s custody, so the retention sweep still applies to it',
      (await meta('property.attachment', 'content', up.doc)).custodian === 'lgerp');
    await tdb.query(
      `UPDATE platform.record_metadata
          SET custodian='edrms', edrms_record_number='CM-TEST-1', edrms_captured_at=now()
        WHERE blob_table='property.attachment' AND row_id=$1`, [up.doc]);
    ok('…and it is accepted once there is a record number AND a capture time to prove it',
      (await meta('property.attachment', 'content', up.doc)).custodian === 'edrms');
    // Put it back: nothing else in this suite should see a document in EDRMS
    // custody, and this half of the work never sets it in the first place.
    await tdb.query(
      `UPDATE platform.record_metadata SET custodian='lgerp', edrms_record_number=NULL, edrms_captured_at=NULL
        WHERE blob_table='property.attachment' AND row_id=$1`, [up.doc]);

    // =====================================================================
    section('6. A MIGRATED DOCUMENT KEEPS THE MANIFEST\'S OWN DESCRIPTION');
    // A cutover manifest is the only place a council's title, DOCUMENT date and
    // filing category for a twenty-year-old scan exist. `created_at` on a
    // migrated document means "the night of the cutover" — true and useless.
    // =====================================================================
    const sources = (await G('/api/migration/document-sources')).body;
    const srcId = (sources?.sources || []).find((s) => s.path === SOURCE)?.id;
    ok('The declared document folder is available to the loader', !!srcId);

    const manifest = csv(MANIFEST, [
      ['s107.pdf', 'property', propNum, 'Section 10.7 Planning Certificate', 'Certificate', '14/03/2019', 'Authority'],
    ]);
    const created = await P('/api/migration/batches', { entity: 'documents', fileName: 'documents.csv', options: { sourceRoot: srcId }, mode: 'commit' });
    const batchId = created.body?.batchId;
    await P(`/api/migration/batches/${batchId}/chunk`, { seq: 0, content: manifest });
    await P(`/api/migration/batches/${batchId}/start`, {});
    let loaded = null;
    for (let i = 0; i < 240; i++) {
      const p = (await G(`/api/migration/batches/${batchId}`)).body;
      const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
      if (terminal.includes(p.status)) { loaded = p; break; }
      await sleep(250);
    }
    ok('The document manifest loads', loaded?.status === 'completed' && loaded.inserted === 1,
      `${loaded?.status} +${loaded?.inserted} !${loaded?.failed}`);
    const migRow = await one(`SELECT id FROM property.attachment WHERE source_ref IS NOT NULL LIMIT 1`);
    const migMeta = migRow ? await meta('property.attachment', 'content', migRow.id) : null;
    ok('A migrated document is marked as MIGRATED, not as a guess and not as a fresh capture',
      migMeta?.metadata_source === 'migrated', migMeta?.metadata_source);
    // pg hands a `date` back as a JS Date in THIS process (the API sets its own
    // parser); normalise before comparing rather than asserting on a rendering.
    /* The Date pg makes is local midnight, so it is read in local time: toISOString() moved it a day back east of UTC. */
    const isoDate = (v) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v ?? '').slice(0, 10));
    ok('…and keeps the DOCUMENT date off the manifest, not the night of the cutover',
      isoDate(migMeta?.document_date) === '2019-03-14', isoDate(migMeta?.document_date));
    ok('…and the council\'s own title, filing category and source system',
      migMeta?.title === 'Section 10.7 Planning Certificate'
      && migMeta?.document_type === 'Certificate' && migMeta?.source_system === 'Authority',
      `${migMeta?.title} | ${migMeta?.document_type} | ${migMeta?.source_system}`);
    ok('…and is classified by the same map an officer\'s upload uses',
      migMeta?.record_class === 'Property certificates', migMeta?.record_class);

    // =====================================================================
    section('7. AN EDITED RECORD SURVIVES RE-DERIVATION, FOR EVER');
    // =====================================================================
    const editKey = `/api/records/metadata/${encodeURIComponent('property.attachment')}/content/${up.prop}`;
    const edited = await api('PATCH', editKey, { title: `CORRECTED BY A PERSON ${RUN}`, recordClass: 'A class a person chose' });
    ok('A person can correct a record', edited.status < 300 && edited.body?.ok === true, String(edited.status));
    let em = await meta('property.attachment', 'content', up.prop);
    ok('…and the correction is recorded as EDITED, which is what protects it', em.metadata_source === 'edited');

    // A correction to the map has to reach the documents ALREADY filed, or a
    // council ends up with two classification regimes and no way to tell them
    // apart. `up.kb` is an ordinary captured record and must follow the map;
    // `up.prop` has been corrected by a person and must not.
    const kbFallback = (await G('/api/records/class-map')).body.find((r) => r.registerCode === 'knowledge_base' && r.isFallback);
    await P('/api/records/class-map', { ...kbFallback, recordClass: `Reclassified ${RUN}`, disposalClass: 'OUR-AUTH-9' });
    ok('Changing the map does NOT retrospectively change a document on its own',
      (await meta('property.kb_attachment', 'data', up.kb)).record_class === 'Information management');

    const reclass = await P('/api/records/reclassify', {});
    ok('Re-applying the classification map to existing documents runs', reclass.status < 300, String(reclass.status));
    ok('…and an ordinary record picks up the corrected class AND its disposal class',
      (await meta('property.kb_attachment', 'data', up.kb)).record_class === `Reclassified ${RUN}`
      && (await meta('property.kb_attachment', 'data', up.kb)).disposal_class === 'OUR-AUTH-9',
      (await meta('property.kb_attachment', 'data', up.kb)).record_class);
    em = await meta('property.attachment', 'content', up.prop);
    ok('…and the edited record is untouched by it — title AND class',
      em.title === `CORRECTED BY A PERSON ${RUN}` && em.record_class === 'A class a person chose' && em.metadata_source === 'edited',
      `${em.title} / ${em.record_class} / ${em.metadata_source}`);

    /* ------------------------------------------------------------------
     * AND THE EDRMS CONTAINER, WHICH "APPLY TO EXISTING DOCUMENTS" USED TO
     * LEAVE BEHIND.
     *
     * The container is the mapping's pattern with the record's own business
     * reference substituted — 'Property {ref}' becomes 'Property P100001'. A
     * council changes that pattern when an EDRMS is replaced or a naming
     * convention is agreed, and reclassify refreshed the class and the EDRMS
     * record type and left the container alone. The result: every document
     * captured after the change in the new container, every document captured
     * before it in the old one, on the same file, with nothing on any screen
     * saying so — and the export walks the document, so what leaves LGERP is
     * two conventions mixed together.
     *
     * The reference cannot be recovered from the stored container ('KB-KB-0001'
     * does not say which part was the pattern), so the fix reads it from the
     * record through the same query capture uses.
     * ------------------------------------------------------------------ */
    const kbRef = (await one(
      `SELECT a.article_number AS n FROM property.kb_attachment t
         JOIN property.kb_article a ON a.id = t.article_id WHERE t.id = $1`, [up.kb]))?.n;
    ok('The knowledge-base record answers a business reference for a container to be built from', !!kbRef, kbRef);

    const kbMap = () => G('/api/records/class-map').then((r) => r.body.find((x) => x.registerCode === 'knowledge_base' && x.isFallback));
    await P('/api/records/class-map', { ...(await kbMap()), containerPattern: `KB-{ref}-${RUN}` });
    await P('/api/records/reclassify', {});
    ok('A container pattern set after the fact reaches the documents ALREADY filed',
      (await meta('property.kb_attachment', 'data', up.kb)).external_container === `KB-${kbRef}-${RUN}`,
      (await meta('property.kb_attachment', 'data', up.kb)).external_container);

    // The case the bug was actually about: the pattern CHANGES.
    await P('/api/records/class-map', { ...(await kbMap()), containerPattern: `ARCHIVE/{ref}/${RUN}` });
    await P('/api/records/reclassify', {});
    ok('…and CHANGING it moves them, so one file cannot end up split across two conventions',
      (await meta('property.kb_attachment', 'data', up.kb)).external_container === `ARCHIVE/${kbRef}/${RUN}`,
      (await meta('property.kb_attachment', 'data', up.kb)).external_container);

    // A council that removes the pattern altogether wants the bare business
    // reference, which is what composeRow does at capture.
    await P('/api/records/class-map', { ...(await kbMap()), containerPattern: '' });
    await P('/api/records/reclassify', {});
    ok('…and removing the pattern leaves the bare business reference, exactly as a capture would',
      (await meta('property.kb_attachment', 'data', up.kb)).external_container === String(kbRef),
      (await meta('property.kb_attachment', 'data', up.kb)).external_container);

    /* A CORRECTION STILL OUTRANKS IT. The container a person typed is a decision
     * about where this document lives in somebody else's system, and a
     * re-derivation must not overwrite it. */
    await api('PATCH', `/api/records/metadata/${encodeURIComponent('property.kb_attachment')}/data/${up.kb}`,
      { externalContainer: `A CONTAINER A PERSON CHOSE ${RUN}` });
    await P('/api/records/class-map', { ...(await kbMap()), containerPattern: `KB-{ref}-AGAIN-${RUN}` });
    await P('/api/records/reclassify', {});
    ok('…and a container a PERSON typed is not overwritten by any of it',
      (await meta('property.kb_attachment', 'data', up.kb)).external_container === `A CONTAINER A PERSON CHOSE ${RUN}`,
      (await meta('property.kb_attachment', 'data', up.kb)).external_container);

    // A re-capture of the same document (a re-run of a manifest, a second
    // upload path) must not overwrite it either. Proved by re-running the very
    // manifest that wrote the migrated row above after editing IT.
    await api('PATCH', `/api/records/metadata/${encodeURIComponent('property.attachment')}/content/${migRow.id}`,
      { title: `MANIFEST ROW CORRECTED ${RUN}` });
    const rerun = await P('/api/migration/batches', { entity: 'documents', fileName: 'documents.csv', options: { sourceRoot: srcId }, mode: 'commit' });
    await P(`/api/migration/batches/${rerun.body.batchId}/chunk`, { seq: 0, content: manifest });
    await P(`/api/migration/batches/${rerun.body.batchId}/start`, {});
    for (let i = 0; i < 240; i++) {
      const p = (await G(`/api/migration/batches/${rerun.body.batchId}`)).body;
      const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
      if (terminal.includes(p.status)) break;
      await sleep(250);
    }
    const afterRerun = await meta('property.attachment', 'content', migRow.id);
    ok('Re-running the whole cutover manifest does NOT overwrite a record a person has corrected',
      afterRerun.title === `MANIFEST ROW CORRECTED ${RUN}` && afterRerun.metadata_source === 'edited',
      `${afterRerun.title} / ${afterRerun.metadata_source}`);

    // =====================================================================
    section('8. THE BACKFILL — IDEMPOTENT, AND IT NEVER OVERWRITES');
    // An upgrading council already holds documents. Their descriptions are
    // RECONSTRUCTED from a file name and a timestamp, which is a guess — and a
    // records officer reviewing 400,000 documents has to be able to see which
    // ones are guesses.
    // =====================================================================
    // THE DEMONSTRATION DATA IS ITSELF AN UPGRADING COUNCIL. The seed files
    // write attachments straight into the tables, so a freshly seeded database
    // already holds documents that were never captured — which is exactly the
    // shape of a council upgrading into this release, and worth describing
    // first so the assertions below are about what THIS test deleted.
    const seededUndescribed = (await G('/api/records/position')).body?.uncaptured ?? 0;
    note(`${seededUndescribed} document(s) were already stored by the seed with no description — the same`);
    note('position an upgrading council is in on the morning after the upgrade.');
    await P('/api/records/backfill/pass', {});
    const cleared = (await G('/api/records/position')).body;
    ok('The backfill describes the documents a seeded (or upgrading) council already holds',
      cleared?.uncaptured === 0 && cleared?.derived === seededUndescribed,
      `uncaptured=${cleared?.uncaptured} derived=${cleared?.derived}`);
    const derivedBase = cleared?.derived ?? 0;

    // Stand in for "filed before any of this existed": three documents lose
    // their description entirely, exactly as an upgrading council's would be.
    await tdb.query(
      `DELETE FROM platform.record_metadata
        WHERE (blob_table, blob_column, row_id) IN (
          ('property.sr_attachment','data',$1::uuid),
          ('property.kb_attachment','data',$2::uuid),
          ('property.waste_attachment','data',$3::uuid))`, [up.sr, up.kb, up.waste]);

    const before = (await G('/api/records/position')).body;
    ok('Those three are reported as stored files with no description', before?.uncaptured === 3, String(before?.uncaptured));

    const p1 = await P('/api/records/backfill/pass', {});
    ok('One backfill pass describes them', p1.body?.described === 3, JSON.stringify(p1.body?.described));
    const bf = await meta('property.sr_attachment', 'data', up.sr);
    ok('…and marks them as RECONSTRUCTED, so the guesses are visible as guesses',
      bf?.metadata_source === 'derived', bf?.metadata_source);
    ok('…with a title, a register and a classification all the same',
      !!bf?.title && bf?.register_code === 'service_request' && !!bf?.record_class, `${bf?.register_code} / ${bf?.record_class}`);

    const p2 = await P('/api/records/backfill/pass', {});
    ok('Running it again changes NOTHING — it is idempotent', p2.body?.described === 0, String(p2.body?.described));
    const totalAfter = await count(`SELECT count(*)::int AS n FROM platform.record_metadata`);
    const p3 = await P('/api/records/backfill/pass', {});
    ok('…and a third pass writes no rows either',
      p3.body?.described === 0 && await count(`SELECT count(*)::int AS n FROM platform.record_metadata`) === totalAfter);

    // The two rows it must never touch.
    await tdb.query(
      `UPDATE platform.record_metadata SET title=$2 WHERE blob_table='property.hr_document' AND row_id=$1`,
      [up.hr, `CAPTURED TITLE ${RUN}`]);
    await P('/api/records/backfill/pass', {});
    ok('The backfill never overwrites a CAPTURED record',
      (await meta('property.hr_document', 'data', up.hr)).title === `CAPTURED TITLE ${RUN}`);
    ok('…nor an EDITED one',
      (await meta('property.attachment', 'content', up.prop)).title === `CORRECTED BY A PERSON ${RUN}`);

    const posn = (await G('/api/records/position')).body;
    ok('The number of guesses is queryable, which is the whole point of marking them',
      posn?.derived === derivedBase + 3, `${posn?.derived} (${derivedBase} from the seed + 3 here)`);
    ok('…and nothing is left undescribed', posn?.uncaptured === 0, String(posn?.uncaptured));

    // The queued form of the same work, so the button on the screen is proved
    // and not only the synchronous pass the test uses.
    await tdb.query(`DELETE FROM platform.record_metadata WHERE blob_table='property.kb_attachment'`);
    const started = await P('/api/records/backfill', {});
    ok('The backfill can also be queued as a background job', started.body?.started === true, JSON.stringify(started.body?.message || '').slice(0, 80));
    await drainJobs();
    ok('…and the worker describes the outstanding documents',
      !!(await meta('property.kb_attachment', 'data', up.kb)));

    // =====================================================================
    section('9. A DESCRIPTION OF A FILE THAT HAS GONE IS THROWN AWAY');
    // record_metadata is keyed by (table, column, row) and has no foreign key to
    // the blob tables, so nothing deletes a description when the document goes.
    // A record TITLE carries an address: left behind, a privacy erasure would
    // have destroyed the file and left the address in a register the council
    // believes it emptied, and an export would offer an EDRMS records that point
    // at nothing.
    // =====================================================================
    const doomed = (await P(`/api/kb/articles/${kbId}/attachments`,
      { filename: 'doomed.txt', contentType: 'text/plain', dataBase64: b64('DOOMED') })).body?.id;
    ok('A document is described when it is uploaded', !!(await meta('property.kb_attachment', 'data', doomed)));
    await api('DELETE', `/api/kb/attachments/${doomed}`);
    ok('…and deleting the document leaves its description behind, because there is no foreign key to remove it',
      !!(await meta('property.kb_attachment', 'data', doomed)));
    ok('…which the position screen reports as stale', (await G('/api/records/position')).body?.stale >= 1);
    const pruneRun = await P('/api/records/backfill/pass', {});
    ok('The sweep removes it', pruneRun.body?.pruned >= 1 && !(await meta('property.kb_attachment', 'data', doomed)),
      `pruned=${pruneRun.body?.pruned}`);
    ok('…and running the sweep again removes nothing, because there is nothing left to remove',
      (await P('/api/records/backfill/pass', {})).body?.pruned === 0);
    ok('…and it did not touch the descriptions of documents that ARE still stored',
      !!(await meta('property.kb_attachment', 'data', up.kb)) && !!(await meta('property.hr_document', 'data', up.hr)));

    // The same predicate covers a blob that was CLEARED rather than deleted — a
    // venue booking survives a privacy erasure but its certificate does not.
    await tdb.query(
      `UPDATE property.venue_booking SET insurance_doc=NULL, insurance_storage_key=NULL, insurance_storage='database' WHERE id=$1`, [up.venue]);
    await P('/api/records/backfill/pass', {});
    ok('A certificate cleared by an erasure loses its description too, though the booking row remains',
      !(await meta('property.venue_booking', 'insurance_doc', up.venue))
      && await count(`SELECT count(*)::int AS n FROM property.venue_booking WHERE id=$1`, [up.venue]) === 1);

    // =====================================================================
    section('10. A CAPTURE FAILURE MUST NOT FAIL AN UPLOAD');
    // A metadata failure that rejects a resident's photograph is a worse
    // outcome than a document with a thin description. Proved by breaking the
    // metadata table underneath a live server — which is also the case that
    // matters, because every write site is already inside a transaction and a
    // failed statement aborts the WHOLE transaction unless it is savepointed.
    // =====================================================================
    await tdb.query(`ALTER TABLE platform.record_metadata RENAME TO record_metadata_broken`);
    const brokenUpload = await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'survives.txt', contentType: 'text/plain', dataBase64: b64('BROKEN') });
    ok('An upload still succeeds when records metadata cannot be written at all',
      brokenUpload.status < 400 && !!brokenUpload.body?.id, `HTTP ${brokenUpload.status}`);
    const brokenId = brokenUpload.body?.id;
    ok('…and the FILE is really there — the caller\'s transaction was not aborted with ours',
      brokenId ? await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id=$1 AND content IS NOT NULL`, [brokenId]) === 1 : false);
    const brokenSr = await P(`/api/sr/requests/${srId}/attachments`,
      { filename: 'survives.png', contentType: 'image/png', dataBase64: PNG });
    ok('…and so does a resident-facing service-request photo, thumbnail and all',
      brokenSr.status < 400 && !!brokenSr.body?.id, `HTTP ${brokenSr.status}`);
    await tdb.query(`ALTER TABLE platform.record_metadata_broken RENAME TO record_metadata`);

    ok('A document whose capture failed is DISCOVERABLE as undescribed rather than lost',
      (await G('/api/records/position')).body?.uncaptured === 2, String((await G('/api/records/position')).body?.uncaptured));
    await P('/api/records/backfill/pass', {});
    ok('…and the backfill picks it up on its next pass',
      !!(await meta('property.attachment', 'content', brokenId)));

    // =====================================================================
    section('11. RESIDENT PRIVACY AND WHO MAY SEE THE REGISTER');
    // A record title carries an address and a service-request location. That is
    // ordinary staff information about the council's own records, and it must
    // stay that way: a duplicate service request is de-identified in BOTH
    // directions, and a records register would be a new way around that.
    // =====================================================================
    const anon = await fetch(BASE + '/api/records/position', { headers: H });
    ok('The records register is not readable without signing in', anon.status === 401 || anon.status === 403, String(anon.status));

    const portalDir = path.join(__dirname, '..', 'apps', 'api', 'src', 'portal');
    /* Comments out, through the ONE shared lexer (db/stripcomments.js). The
       first check below is a NEGATIVE — no resident-facing portal route reads
       platform.record_metadata — and the note directly above says exactly that,
       naming the table; the same sentence written inside portal/ itself, which
       is where somebody would put it, fails a portal that is correct. The second
       is a POSITIVE and fails the other way: prose about capturing a resident's
       photo would satisfy it over a portal that captures nothing. */
    const portalFiles = fs.readdirSync(portalDir).filter((f) => f.endsWith('.ts'));
    const portalSrc = portalFiles
      .map((f) => stripComments(fs.readFileSync(path.join(portalDir, f), 'utf8'))).join('\n');
    ok('The portal module was really read before anything was concluded from what is absent from it',
      portalFiles.length >= 3 && portalSrc.length > 2000,
      `${portalFiles.length} file(s), ${portalSrc.length} bytes of code`);
    ok('No resident-facing portal route reads platform.record_metadata',
      !/record_metadata/.test(portalSrc));
    ok('…and the portal\'s only involvement is CAPTURING a resident\'s own photo',
      /records\.capture\(/.test(portalSrc));
    ok('No reporter\'s name is written as an author anywhere in the register',
      await count(`SELECT count(*)::int AS n FROM platform.record_metadata WHERE author IS NOT NULL`) === 0);
    note('`author` is populated only from a cutover manifest or by a person typing it. The uploader is not');
    note('the author, and a guess there would put a resident\'s name into a table an export walks.');

    // =====================================================================
    section('12. A COUNCIL\'S RECORDS MANAGER OWNS THE MAP');
    // =====================================================================
    const saved = await P('/api/records/class-map', {
      registerCode: 'service_request', documentType: 'Photograph',
      recordClass: 'Customer service — evidence', disposalClass: 'OUR-AUTHORITY-12.3.4',
      containerPattern: 'Request {ref}',
    });
    ok('A records manager can add a typed mapping', saved.status < 300 && !!saved.body?.id, String(saved.status));
    const newSr = (await P(`/api/sr/requests/${srId}/attachments`,
      { filename: 'later.txt', contentType: 'text/plain', dataBase64: b64('LATER') })).body?.id;
    const newSrMeta = await meta('property.sr_attachment', 'data', newSr);
    ok('…and it applies immediately to a new upload only when the document type matches',
      newSrMeta.record_class === 'Customer service requests', newSrMeta.record_class);

    const fallbackRow = (await G('/api/records/class-map')).body.find((r) => r.registerCode === 'service_request' && r.isFallback);
    const del = await api('DELETE', `/api/records/class-map/${fallbackRow.id}`);
    ok('A register\'s DEFAULT mapping cannot be deleted — without it documents land unclassified silently',
      del.body?.ok === false && /default classification/i.test(del.body?.message || ''), (del.body?.message || '').slice(0, 80));
    const typedRow = (await G('/api/records/class-map')).body.find((r) => r.documentType === 'Photograph');
    ok('…while a typed mapping can be', (await api('DELETE', `/api/records/class-map/${typedRow.id}`)).body?.ok === true);

    // The container pattern, which is what becomes the EDRMS folder.
    ok('The container is built from the class\'s pattern and the record\'s own business reference',
      /^Property /.test(String((await meta('property.attachment', 'content', up.doc)).external_container)),
      (await meta('property.attachment', 'content', up.doc)).external_container);

    // =====================================================================
    section('13. A DOCUMENT IS SENTENCED WHEN IT ARRIVES, NOT WHEN SOMEBODY PRESSES A BUTTON');
    /* Capture always resolved the right disposal class onto the description and
     * then wrote no disposal.record_sentence row at all. Only two things ever
     * wrote one — a records officer sentencing by hand, and the bulk pass — and
     * nothing ever queued the bulk pass: the maintenance tick registered
     * `disposal.recompute`, which moves sentences that ALREADY EXIST, and
     * `disposal.sentence` ran from an administrator's button.
     *
     * So every document captured since go-live sat with NO retention on it: on
     * no due list, with no trigger date, and nothing anywhere saying so. Safe —
     * nothing is destroyed early by a missing sentence — and wrong. */
    // =====================================================================
    /** The class reference as a records officer reads it — the same rule
     *  classRefSql applies, so this test cannot pass by agreeing with itself
     *  about a different spelling. */
    const classRef = (auth, no) =>
      (String(no).toUpperCase().startsWith(String(auth).toUpperCase()) ? String(no) : `${auth} ${no}`);
    const sentenceOf = (table, column, id) => one(
      `SELECT s.*, c.class_no, a.number AS authority
         FROM disposal.record_sentence s
         JOIN disposal.class c ON c.id = s.class_id
         JOIN disposal.authority a ON a.id = c.authority_id
        WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`, [table, column, id]);

    /* A REAL class of a REAL loaded authority. Not one this test invented: the
     * point of the whole module is that a retention is a reference into a legal
     * instrument, and a class this file made up would prove nothing about the
     * arithmetic behind it. */
    const realClass = await one(
      `SELECT c.id, c.class_no, a.number AS authority
         FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
        WHERE a.class_load_state = 'loaded' AND a.status = 'in_force'
          AND c.is_active AND NOT c.is_heading AND c.retention_years IS NOT NULL
        ORDER BY a.number, c.class_no LIMIT 1`);
    ok('There is a real, loaded, in-force disposal class to sentence against',
      !!realClass?.id, realClass ? `${realClass.authority} ${realClass.class_no}` : 'none');
    const realRef = classRef(realClass.authority, realClass.class_no);

    // The records manager's ONE decision: the property register files here. This
    // is the only staff action in this section, and everything after it happens
    // because a document arrived.
    const propMap = (await G('/api/records/class-map')).body.find((r) => r.registerCode === 'property' && r.isFallback);
    await P('/api/records/class-map', { ...propMap, disposalClassId: realClass.id });

    const atCapture = (await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'arrives-sentenced.txt', contentType: 'text/plain',
        docType: 'Notice', dataBase64: b64('SENTENCED') })).body?.id;
    const capSentence = await sentenceOf('property.attachment', 'content', atCapture);
    ok('A document uploaded once the register is mapped is SENTENCED BY THE UPLOAD — no pass, no button',
      !!capSentence && capSentence.class_no === realClass.class_no && capSentence.sentence_source === 'mapped',
      capSentence ? `${capSentence.authority} ${capSentence.class_no} (${capSentence.state}) source=${capSentence.sentence_source}` : 'no sentence');
    ok('…and it carries a state and the class\'s own trigger, not a bare row',
      !!capSentence?.state && capSentence.state !== 'unsentenced', `${capSentence?.state} / ${capSentence?.trigger_code}`);

    const capMeta = await meta('property.attachment', 'content', atCapture);
    ok('THE DESCRIPTION AND THE SENTENCE NAME THE SAME CLASS — one resolution, read once',
      capMeta.disposal_class === realRef && capMeta.disposal_class === classRef(capSentence.authority, capSentence.class_no),
      `described "${capMeta.disposal_class}" / sentenced ${capSentence.authority} ${capSentence.class_no}`);

    // ---- an unmapped register: counted, never guessed at -------------------
    const unmappedDoc = (await P(`/api/kb/articles/${kbId}/attachments`,
      { filename: 'nothing-maps-this.txt', contentType: 'text/plain', dataBase64: b64('UNMAPPED') })).body?.id;
    ok('A document of a register nobody has given a disposal class is DESCRIBED…',
      !!(await meta('property.kb_attachment', 'data', unmappedDoc)));
    ok('…and NOT sentenced — not under the register catch-all, not under a default nobody chose',
      !(await sentenceOf('property.kb_attachment', 'data', unmappedDoc)));
    const posn13 = (await G('/api/disposal/position')).body;
    ok('…and it is COUNTED as unmapped, which is what stops a council believing it has finished',
      Number(posn13?.sentencing?.unmapped || 0) >= 1,
      `unmapped=${posn13?.sentencing?.unmapped} remaining=${posn13?.sentencing?.remaining}`);

    // ---- the EDRMS half: record type AND container reach the document ------
    /* "Classified correctly OR mapped to the correct EDRMS" is one requirement
     * with two branches. disposal.type_sentence has carried edrms_record_type
     * beside edrms_container since 0219 as "the same decision, asked once", and
     * only the container ever reached the document — the record type stayed on a
     * configuration screen the export does not walk. */
    const edrmsSave = await P('/api/disposal/mapping', {
      entityCode: 'property', typeKey: null, classId: realClass.id,
      edrmsRecordType: 'Property File', edrmsContainer: 'Property {ref}',
    });
    ok('A council can record what its EDRMS calls this kind of record, on the register',
      edrmsSave.status < 300, `HTTP ${edrmsSave.status} ${String(edrmsSave.body?.message || '').slice(0, 60)}`);
    const edrmsDoc = (await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'for-content-manager.txt', contentType: 'text/plain',
        docType: 'Notice', dataBase64: b64('EDRMS') })).body?.id;
    const edrmsMeta = await meta('property.attachment', 'content', edrmsDoc);
    ok('THE EDRMS RECORD TYPE REACHES THE DOCUMENT, not just the configuration screen',
      edrmsMeta?.edrms_record_type === 'Property File', String(edrmsMeta?.edrms_record_type));
    ok('…and so does the container, with {ref} replaced by the record\'s own business number',
      edrmsMeta?.external_container === `Property ${propNum}`, edrmsMeta?.external_container);
    ok('…and the same document is sentenced under the class that mapping names',
      (await sentenceOf('property.attachment', 'content', edrmsDoc))?.class_no === realClass.class_no);

    // ---- a manual override is never overwritten ---------------------------
    /* A records officer decides, on ONE document, against the map — one legal
     * advice on an otherwise ordinary file. "The map did it" and "a person
     * decided" are not the same evidence at audit (0215), and migration 0225 put
     * the guard in the schema. Capture and the catch-up must both leave it. */
    const other = await one(
      `SELECT c.id, c.class_no FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id
        WHERE a.class_load_state='loaded' AND a.status='in_force'
          AND c.is_active AND NOT c.is_heading AND c.retention_years IS NOT NULL AND c.id <> $1
        ORDER BY a.number, c.class_no LIMIT 1`, [realClass.id]);
    const byHand = await P(`/api/disposal/sentence/property.attachment/content/${atCapture}`, { classId: other.id });
    ok('A records officer can sentence that same document by hand, against the map',
      byHand.status < 300 && byHand.body?.sentenceSource === 'manual', `HTTP ${byHand.status} ${byHand.body?.sentenceSource}`);
    // Re-describing it runs capture again — the same path the upload took.
    await tdb.query(`DELETE FROM platform.record_metadata WHERE blob_table='property.attachment' AND blob_column='content' AND row_id=$1`, [atCapture]);
    await P('/api/records/backfill/pass', {});
    let stillManual = await sentenceOf('property.attachment', 'content', atCapture);
    ok('CAPTURE DOES NOT OVERWRITE IT — a described document that already has a sentence is not a candidate',
      stillManual?.class_no === other.class_no && stillManual?.sentence_source === 'manual',
      `${stillManual?.class_no} / ${stillManual?.sentence_source}`);
    await P('/api/disposal/sentence/pass?limit=500', {});
    stillManual = await sentenceOf('property.attachment', 'content', atCapture);
    ok('…and neither does the catch-up pass', stillManual?.sentence_source === 'manual', stillManual?.sentence_source);

    // ---- sentencing may not fail an upload --------------------------------
    /* The same rule capture already lives by, and the same proof: break the
     * table underneath a live server and upload anyway. A sentence that cannot
     * be composed must cost the SENTENCE — never the resident's file, and never
     * the description, which is what the catch-up needs to find it again. */
    await tdb.query(`ALTER TABLE disposal.record_sentence RENAME TO record_sentence_broken`);
    const brokenSentence = await P('/api/attachments',
      { entityCode: 'property', recordId: propId, fileName: 'sentencing-was-broken.txt', contentType: 'text/plain',
        docType: 'Notice', dataBase64: b64('NOSENT') });
    const brokenSentenceId = brokenSentence.body?.id;
    ok('An upload still succeeds when the sentence cannot be written at all',
      brokenSentence.status < 400 && !!brokenSentenceId, `HTTP ${brokenSentence.status}`);
    ok('…and the FILE is really there — the caller\'s transaction was not aborted with the sentence',
      brokenSentenceId
        ? await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id=$1 AND content IS NOT NULL`, [brokenSentenceId]) === 1
        : false);
    const brokenMeta = brokenSentenceId ? await meta('property.attachment', 'content', brokenSentenceId) : null;
    ok('…and the DESCRIPTION survived too, which is what the catch-up needs to find it',
      !!brokenMeta && !!brokenMeta.title && brokenMeta.disposal_class === realRef,
      brokenMeta ? `“${String(brokenMeta.title).slice(0, 30)}…” / ${brokenMeta.disposal_class}` : 'no description');
    await tdb.query(`ALTER TABLE disposal.record_sentence_broken RENAME TO record_sentence`);
    ok('…and until the catch-up runs it has NO sentence, which is how it is discoverable',
      !(await sentenceOf('property.attachment', 'content', brokenSentenceId)));
    await P('/api/disposal/sentence/pass?limit=500', {});
    ok('THE CATCH-UP SENTENCES IT AFTERWARDS — nothing is lost by a sentencing failure',
      (await sentenceOf('property.attachment', 'content', brokenSentenceId))?.class_no === realClass.class_no,
      (await sentenceOf('property.attachment', 'content', brokenSentenceId))?.class_no);

    // =====================================================================
    section('14. THE CATCH-UP RUNS ITSELF, AND CHAINS PAST ONE BATCH');
    /* The pass was correct and nothing ever queued it. It now runs on the
     * ordinary maintenance tick beside records.prune and disposal.recompute.
     *
     * And it must not stop after one batch. The self-enqueue used to carry the
     * same dedupeKey as start(), but uq_job_dedupe (0179) is partial over
     * status IN ('queued','running') and the job doing the enqueueing is still
     * 'running' — so the insert hit ON CONFLICT DO NOTHING, the chain died after
     * one batch, and nothing said so. Batch size 2 with more than two documents
     * to do is what would catch that coming back. */
    // =====================================================================
    const toRedo = await tdb.query(
      `DELETE FROM disposal.record_sentence
        WHERE blob_table='property.attachment' AND sentence_source='mapped' RETURNING row_id`);
    ok('There are more than one batch\'s worth of documents waiting for a sentence',
      toRedo.rowCount > 2, `${toRedo.rowCount} document(s), batch size 2`);
    const jobsBefore = await count(`SELECT count(*)::int AS n FROM platform.job WHERE queue='disposal.sentence'`);

    if (!await startApi({
      MIGRATION_DOCUMENT_ROOTS: SOURCE,
      MAINTENANCE_INTERVAL_MS: '1000',
      // One sweep only, so what finishes the work is the CHAIN and not a second
      // tick quietly covering for a chain that died.
      DISPOSAL_SENTENCE_SWEEP_MS: '3600000',
      DISPOSAL_SENTENCE_BATCH: '2',
      DISPOSAL_SENTENCE_DELAY_MS: '200',
    }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    let sentencedBack = 0;
    for (let i = 0; i < 60; i++) {
      sentencedBack = await count(
        `SELECT count(*)::int AS n FROM disposal.record_sentence WHERE blob_table='property.attachment' AND sentence_source='mapped'`);
      if (sentencedBack >= toRedo.rowCount) break;
      await sleep(500);
    }
    ok('NOBODY PRESSED ANYTHING AND THEY WERE ALL SENTENCED — the tick queued the catch-up',
      sentencedBack === toRedo.rowCount, `${sentencedBack} of ${toRedo.rowCount}`);
    const jobs = await tdb.query(
      `SELECT status, created_by, dedupe_key FROM platform.job WHERE queue='disposal.sentence' ORDER BY created_at`);
    ok('…and the work was queued by the tick, with no user behind it',
      jobs.rowCount - jobsBefore >= 2 && jobs.rows.slice(jobsBefore).every((j) => j.created_by === null),
      `${jobs.rowCount - jobsBefore} job(s), created_by ${[...new Set(jobs.rows.slice(jobsBefore).map((j) => j.created_by))].join(',')}`);
    ok('…and it CHAINED past its first batch, which is the bug that killed the records backfill',
      jobs.rows.slice(jobsBefore).filter((j) => j.dedupe_key === null).length >= 1
      && jobs.rows.slice(jobsBefore).length > 1,
      `${jobs.rows.slice(jobsBefore).filter((j) => j.dedupe_key === null).length} self-enqueued pass(es)`);
    ok('…and the register agrees there is nothing left it can sentence',
      Number((await G('/api/disposal/position')).body?.sentencing?.remaining) === 0,
      String((await G('/api/disposal/position')).body?.sentencing?.remaining));

    // =====================================================================
    section('15. AND SO DOES THE DESCRIBING, WHICH IS THE STEP EVERYTHING ELSE HANGS OFF');
    /* THE FAILURE THIS CLOSES.
     *
     * captureBatch rolls back to its savepoint on a transient error and answers
     * { captured: false }, correctly, because a failed description must never
     * take the document down with it. What happened next was nothing at all. The
     * file sat stored with no record_metadata row, and from that moment it was
     * invisible to the whole of the rest of this product:
     *
     *   • never sentenced, because the sentencing catch-up selects FROM
     *     platform.record_metadata and an undescribed document is not in it.
     *     Section 14 above proves the catch-up works, and it cannot help here;
     *   • never queued to the EDRMS, because platform.edrms_enqueue_described is
     *     an AFTER INSERT trigger on that same table;
     *   • and visible only as a count on a screen a records officer does not
     *     hold the permission for.
     *
     * record-metadata.service.ts promised the opposite in words, "a capture
     * that failed this morning is picked up by the next backfill pass", and the
     * only thing that queued a pass was one button. On a council that has
     * finished its implementation nobody presses it again, ever.
     *
     * Three documents and a batch of two, for the same reason section 14 uses
     * those numbers: a chain that dies after its first batch looks exactly like
     * a chain that worked, unless there is more than one batch to do.
     * =====================================================================
     */
    const undescribed = await tdb.query(
      `DELETE FROM platform.record_metadata
        WHERE (blob_table, blob_column, row_id) IN (
              SELECT blob_table, blob_column, row_id FROM platform.record_metadata
               WHERE blob_table='property.attachment' LIMIT 3)
        RETURNING row_id`);
    ok('Three stored documents have lost their description, the way a failed capture leaves them',
      undescribed.rowCount === 3, `${undescribed.rowCount} row(s) removed`);
    const lostIds = undescribed.rows.map((r) => r.row_id);
    ok('…and the files themselves are still there, so this is an undescribed document and not a deleted one',
      (await count(`SELECT count(*)::int AS n FROM property.attachment WHERE id = ANY($1::uuid[])`, [lostIds])) === 3);
    const backfillJobsBefore = await count(`SELECT count(*)::int AS n FROM platform.job WHERE queue='records.backfill'`);

    if (!await startApi({
      MIGRATION_DOCUMENT_ROOTS: SOURCE,
      MAINTENANCE_INTERVAL_MS: '1000',
      // One sweep only, so what finishes the work is the CHAIN rather than a
      // second tick quietly covering for a chain that died after one batch.
      RECORDS_BACKFILL_SWEEP_MS: '3600000',
      RECORDS_BACKFILL_BATCH: '2',
      RECORDS_BACKFILL_DELAY_MS: '200',
      // The sentencing catch-up is held off deliberately: this section is about
      // DESCRIBING. If it ran it would prove nothing here and would make the
      // job table harder to read.
      DISPOSAL_SENTENCE_SWEEP_MS: '3600000',
    }, env)) { console.error('The server did not restart.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    let describedBack = 0;
    for (let i = 0; i < 60; i++) {
      describedBack = await count(
        `SELECT count(*)::int AS n FROM platform.record_metadata WHERE row_id = ANY($1::uuid[])`, [lostIds]);
      if (describedBack >= 3) break;
      await sleep(500);
    }
    ok('NOBODY PRESSED ANYTHING AND ALL THREE WERE DESCRIBED AGAIN: the tick queued the backfill',
      describedBack === 3, `${describedBack} of 3`);
    ok('…and the reconstructions say they are reconstructions, so nobody trusts a guess as a capture',
      (await count(`SELECT count(*)::int AS n FROM platform.record_metadata
                     WHERE row_id = ANY($1::uuid[]) AND metadata_source='derived'`, [lostIds])) === 3);

    const backfillJobs = await tdb.query(
      `SELECT status, created_by, dedupe_key FROM platform.job WHERE queue='records.backfill' ORDER BY created_at`);
    const queuedByTick = backfillJobs.rows.slice(backfillJobsBefore);
    ok('…and the work was queued by the tick, with no user behind it',
      queuedByTick.length >= 2 && queuedByTick.every((j) => j.created_by === null),
      `${queuedByTick.length} job(s), created_by ${[...new Set(queuedByTick.map((j) => j.created_by))].join(',')}`);
    /* THE SCAR record-backfill.service.ts CARRIES, ASSERTED. A dedupeKey on the
     * SELF-enqueue killed the chain after one pass, because uq_job_dedupe (0179)
     * is partial over status IN ('queued','running') and the job doing the
     * enqueueing was itself still 'running'. The tick's job keeps its key, which
     * is what stops a second chain starting, and the self-enqueued ones must
     * not have one. */
    ok('…and it CHAINED past its first batch, which is the exact bug this file already carries a scar for',
      queuedByTick.filter((j) => j.dedupe_key === null).length >= 1 && queuedByTick.length > 1,
      `${queuedByTick.filter((j) => j.dedupe_key === null).length} self-enqueued pass(es) of ${queuedByTick.length}`);
    ok('…and the register agrees there is nothing left undescribed',
      Number((await G('/api/records/position')).body?.remaining ?? 0) === 0,
      String((await G('/api/records/position')).body?.remaining));

  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  RECORDS METADATA RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Every stored file is described as a record, and the guesses say so.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Records self-test could not run:', e.stack || e.message); process.exit(2); });
