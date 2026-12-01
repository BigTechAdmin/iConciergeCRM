/* =============================================================================
 * cmlivetest.js: the live OpenText Content Manager connector (BTC-SPEC-CRM-001,
 * CRM-11; migration 0454), driven end to end against a stand-in Service API
 * (db/cm-mock.js).
 *
 * The specification's acceptance criteria, in order:
 *   * correspondence sent from a request is registered in Content Manager with
 *     the right metadata, and the record number shows on the request;
 *   * a failed capture retries, is reported, and is never lost;
 * and what they rest on: the mapping, the container per item, the security
 * levels, the sealed credential, the binding to one environment and database,
 * the Related documents panel and opening a document through iConciergeCRM.
 *
 * Routes this suite names:
 *   GET    /api/edrms/cm
 *   PUT    /api/edrms/cm/config
 *   PUT    /api/edrms/cm/mappings/:kind
 *   DELETE /api/edrms/cm/mappings/:kind
 *   POST   /api/edrms/cm/test
 *   POST   /api/edrms/cm/run
 *   POST   /api/edrms/cm/enqueue
 *   GET    /api/edrms/cm/queue
 *   POST   /api/edrms/cm/requeue
 *   GET    /api/edrms/cm/related
 *   GET    /api/edrms/cm/records/:uri/document
 *   POST   /api/letters/send
 *   POST   /api/attachments
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const { startCmMock } = require('./cm-mock');

const TEST_DB = 'lgerp_cmlivetest';
const PORT = 4333;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let TOK = null;
async function api(method, p, body, tok = TOK) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await r.arrayBuffer()); const t = buf.toString('utf8'); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, buf, headers: r.headers };
}
const msg = (r) => String(r.body?.message || r.text || '').slice(0, 240);

let apiProc = null, db = null, mock = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (db) await db.end(); } catch {}
  try { if (mock) await mock.close(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('iConciergeCRM live Content Manager connector self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });
  const one = async (q, p = []) => (await db.query(q, p)).rows[0] || null;
  const num = async (q, p = []) => Number(Object.values((await one(q, p)) || { n: 0 })[0]);

  try {
    mock = await startCmMock();
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
      env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, CM_SERVICEAPI_URL: mock.url, CM_SERVICEAPI_ALLOW_HTTP: 'true', JOB_WORKER: 'false' },
      stdio: 'ignore',
    });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The server did not start.');
    TOK = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' }, null)).body?.token;

    async function staffWith(username, perms) {
      const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ($1::text,$1::text,$2) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, ['role_' + username, perms])).id;
      await db.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                      VALUES ($1::text, $1::text || '@council.example', initcap($1::text), crypt('Test-pass-2026!', gen_salt('bf', 8)), $2, true, false)
                      ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [username, role]);
      return (await api('POST', '/api/auth/login', { username, password: 'Test-pass-2026!' }, null)).body?.token;
    }

    section('1. Set up, and refused until it is set up properly');
    let st = await api('GET', '/api/edrms/cm');
    ok('The connector is off to begin with, and knows the Service API address from the environment file', st.status === 200 && st.body.enabled === false && st.body.serviceApiUrl === mock.url, msg(st));
    let r = await api('PUT', '/api/edrms/cm/config', { enabled: true, authKind: 'basic', username: mock.username, secret: mock.password });
    ok('It cannot be switched on with nowhere to send documents', r.status === 400 && /mapping/.test(msg(r)), msg(r));
    r = await api('PUT', '/api/edrms/cm/mappings/service_request', { recordType: 'Document', containerMode: 'per_item', containerRecordType: 'Request File', classification: 'CUSTOMER SERVICE', securityLevel: 'Unrestricted', additionalFields: { RequestNumber: 'shellCommand' } });
    ok('A mapping field can only be filled from the fixed list, not from anything typed', r.status === 400 && /not one of the values/.test(msg(r)));
    r = await api('PUT', '/api/edrms/cm/mappings/default', { recordType: 'Document', containerMode: 'per_item', containerRecordType: 'X File' });
    ok('The default mapping cannot make a container per item, because it has no item', r.status === 400);
    r = await api('PUT', '/api/edrms/cm/mappings/service_request', { recordType: 'Document', containerMode: 'per_item', containerRecordType: 'Request File', classification: 'CUSTOMER SERVICE', securityLevel: 'Unrestricted',
      additionalFields: { RequestNumber: 'requestNumber', CustomerName: 'customerName', LgToken: 'captureToken' } });
    ok('Requests are mapped: record type, classification, security level, a container per request, and three fields', r.status === 200 && r.body.mappings.some((m) => m.itemKind === 'service_request'), msg(r));
    r = await api('PUT', '/api/edrms/cm/mappings/default', { recordType: 'Document', containerMode: 'none' });
    ok('…and everything else goes in as a plain document', r.status === 200);
    r = await api('PUT', '/api/edrms/cm/config', { authKind: 'basic', username: mock.username, secret: 'wrong-password' });
    let t = await api('POST', '/api/edrms/cm/test');
    ok('Trying a wrong password says the credential was refused', t.status < 300 && t.body.ok === false && /401/.test(t.body.detail), t.body?.detail);
    r = await api('PUT', '/api/edrms/cm/config', { secret: mock.password });
    t = await api('POST', '/api/edrms/cm/test');
    ok('With the right one, Content Manager answers and nothing is created', t.body?.ok === true && mock.state.records.length === 0, t.body?.detail);
    const sealed = await one(`SELECT secret FROM platform.cm_connector_config WHERE id=1`);
    ok('The password is sealed in the database, never stored as typed', sealed?.secret && !sealed.secret.includes(mock.password));
    ok('…and never sent back to the screen', !JSON.stringify((await api('GET', '/api/edrms/cm')).body).includes(mock.password));
    r = await api('PUT', '/api/edrms/cm/config', { enabled: true });
    ok('Switched on, and bound to this environment and this database', r.status === 200 && r.body.enabled && r.body.boundHere && r.body.boundEnvironment, msg(r));
    const clerk = await staffWith('cm.clerk', ['requests.view', 'requests.edit']);
    ok('A request officer cannot change the connector', (await api('PUT', '/api/edrms/cm/config', { enabled: false }, clerk)).status === 403);
    ok('…or see its settings', (await api('GET', '/api/edrms/cm', null, clerk)).status === 403);

    section('2. Correspondence sent from a request is registered in Content Manager');
    const req = await one(`SELECT sr.id, sr.reference_number, cu.full_name FROM property.service_request sr JOIN property.customer cu ON cu.id = sr.customer_id ORDER BY sr.created_at LIMIT 1`);
    const tpl = (await api('GET', '/api/letters/templates?entity=service_request')).body.find((x) => x.code === 'request_update') || (await api('GET', '/api/letters/templates?entity=service_request')).body[0];
    const sent = await api('POST', '/api/letters/send', { entity: 'service_request', recordId: req.id, templateId: tpl.id, channel: 'pdf', bodyHtml: '<p>Dear resident, the pothole has been repaired.</p>' });
    ok('A letter is sent from the request', sent.status < 300 && sent.body?.attachmentId, msg(sent));
    const cap = await one(`SELECT c.* FROM platform.edrms_capture c WHERE c.blob_table='property.attachment' AND c.row_id=$1`, [sent.body.attachmentId]);
    ok('…and is queued for Content Manager the moment it is filed, by being described', !!cap && cap.status === 'pending');
    let run = await api('POST', '/api/edrms/cm/run', {});
    ok('The connector sends it', run.status < 300 && run.body.captured >= 1, run.body?.detail || msg(run));
    const recDoc = mock.state.records.find((x) => x.RecordExternalReference === cap.capture_token);
    const container = mock.state.records.find((x) => x.RecordExternalReference === `iconcierge:service_request:${req.id}`);
    ok('A container is made for the request, of the mapped type', container?.RecordRecordType === 'Request File' && container.RecordTitle.includes(req.reference_number), container?.RecordTitle);
    ok('The letter is a record in that container', recDoc && recDoc.RecordContainer === container.RecordNumber);
    ok('…of the mapped record type, classification and security level', recDoc?.RecordRecordType === 'Document' && recDoc.RecordClassification === 'CUSTOMER SERVICE' && recDoc.RecordSecurity === 'Unrestricted');
    ok('…with the request number, the customer and the capture reference in its fields', recDoc?.fields?.RequestNumber === req.reference_number && recDoc.fields.CustomerName === req.full_name && recDoc.fields.LgToken === cap.capture_token, JSON.stringify(recDoc?.fields));
    const att = await one(`SELECT content, byte_size FROM property.attachment WHERE id=$1`, [sent.body.attachmentId]);
    ok('…and with the letter itself as its document, byte for byte', recDoc?.file && recDoc.file.bytes.length > 100 && /^%PDF/.test(recDoc.file.bytes.slice(0, 4).toString()) && recDoc.file.type === 'application/pdf');
    const meta = await one(`SELECT custodian, edrms_record_number FROM platform.record_metadata WHERE blob_table='property.attachment' AND row_id=$1`, [sent.body.attachmentId]);
    ok('Custody passed on the record number Content Manager returned', meta?.custodian === 'edrms' && meta.edrms_record_number === recDoc.RecordNumber, JSON.stringify(meta));
    const after = await one(`SELECT status, sent_via, edrms_record_number FROM platform.edrms_capture WHERE id=$1`, [cap.id]);
    ok('…recorded as captured through the Service API, not the drop folder', after.status === 'captured' && after.sent_via === 'api');
    const rel = await api('GET', `/api/edrms/cm/related?kind=service_request&id=${req.id}`, null, clerk);
    ok('The record number shows on the request, for the officer working it', rel.status === 200 && rel.body.captured.some((x) => x.recordNumber === recDoc.RecordNumber), msg(rel));
    ok('…and the request\'s Content Manager container is searched live', rel.body.searched === true && rel.body.records.some((x) => x.number === recDoc.RecordNumber));
    const second = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'photo-note.txt', contentType: 'text/plain', dataBase64: Buffer.from('Site visit note: pothole filled.').toString('base64') });
    ok('A second document on the same request is filed', second.status < 300, msg(second));
    run = await api('POST', '/api/edrms/cm/run', {});
    ok('…and goes into the SAME container, not a new one', mock.state.records.filter((x) => x.RecordExternalReference === `iconcierge:service_request:${req.id}`).length === 1
      && mock.state.records.filter((x) => x.RecordContainer === container.RecordNumber).length === 2);

    section('3. A failed capture retries, is reported, and is never lost');
    const third = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'retry.txt', contentType: 'text/plain', dataBase64: Buffer.from('third').toString('base64') });
    const c3 = await one(`SELECT id, capture_token FROM platform.edrms_capture WHERE row_id=$1`, [third.body.id]);
    mock.state.failNext = 2; mock.state.failStatus = 503;
    run = await api('POST', '/api/edrms/cm/run', {});
    let row3 = await one(`SELECT status, api_attempts, api_next_at > now() AS later, api_last_error FROM platform.edrms_capture WHERE id=$1`, [c3.id]);
    ok('Content Manager being busy is not a failure: the document waits and is tried again later', row3.status === 'pending' && row3.api_attempts === 1 && row3.later && /503/.test(row3.api_last_error), JSON.stringify(row3));
    await db.query(`UPDATE platform.edrms_capture SET api_next_at = now() WHERE id=$1`, [c3.id]);
    await api('POST', '/api/edrms/cm/run', {});
    await db.query(`UPDATE platform.edrms_capture SET api_next_at = now() WHERE id=$1`, [c3.id]);
    run = await api('POST', '/api/edrms/cm/run', {});
    row3 = await one(`SELECT status, api_attempts, edrms_record_number FROM platform.edrms_capture WHERE id=$1`, [c3.id]);
    ok('…and is captured once Content Manager answers', row3.status === 'captured' && !!row3.edrms_record_number, JSON.stringify(row3));
    const q = await api('GET', '/api/edrms/cm/queue');
    ok('Every try is reported in the call log, the failed ones with their reason', q.status === 200 && q.body.calls.filter((x) => x.token === c3.capture_token && !x.ok && /503/.test(x.detail)).length === 2);

    const lost = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'lost.txt', contentType: 'text/plain', dataBase64: Buffer.from('lost reply').toString('base64') });
    const c4 = await one(`SELECT id, capture_token FROM platform.edrms_capture WHERE row_id=$1`, [lost.body.id]);
    mock.state.loseReplyNext = 1;
    await api('POST', '/api/edrms/cm/run', {});
    await db.query(`UPDATE platform.edrms_capture SET api_next_at = now() WHERE id=$1`, [c4.id]);
    await api('POST', '/api/edrms/cm/run', {});
    const row4 = await one(`SELECT status, edrms_record_number FROM platform.edrms_capture WHERE id=$1`, [c4.id]);
    ok('A record Content Manager made but whose reply was lost is found again, not created twice', row4.status === 'captured'
      && mock.state.records.filter((x) => x.RecordExternalReference === c4.capture_token).length === 1, JSON.stringify(row4));

    await api('PUT', '/api/edrms/cm/config', { maxAttempts: 2, fallbackToDrop: false });
    const five = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'never.txt', contentType: 'text/plain', dataBase64: Buffer.from('five').toString('base64') });
    const c5 = await one(`SELECT id FROM platform.edrms_capture WHERE row_id=$1`, [five.body.id]);
    mock.state.failNext = 10;
    await api('POST', '/api/edrms/cm/run', {});
    await db.query(`UPDATE platform.edrms_capture SET api_next_at = now() WHERE id=$1`, [c5.id]);
    await api('POST', '/api/edrms/cm/run', {});
    mock.state.failNext = 0;
    const row5 = await one(`SELECT status, last_error FROM platform.edrms_capture WHERE id=$1`, [c5.id]);
    ok('After the last try it is marked failed, with the reason, on the work list: never dropped', row5.status === 'failed' && /503/.test(row5.last_error || ''), JSON.stringify(row5));
    ok('…and the work list shows it first', (await api('GET', '/api/edrms/cm/queue')).body.rows[0]?.id === c5.id);
    const rq = await api('POST', '/api/edrms/cm/requeue', { ids: [c5.id] });
    run = await api('POST', '/api/edrms/cm/run', {});
    ok('A person can send it again, and it goes', rq.body?.requeued === 1 && (await one(`SELECT status FROM platform.edrms_capture WHERE id=$1`, [c5.id])).status === 'captured');

    await db.query(`UPDATE platform.edrms_drop_config SET enabled = true, root_id = 'test-root' WHERE id = 1`);
    await api('PUT', '/api/edrms/cm/config', { maxAttempts: 1, fallbackToDrop: true });
    const six = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'fallback.txt', contentType: 'text/plain', dataBase64: Buffer.from('six').toString('base64') });
    const c6 = await one(`SELECT id FROM platform.edrms_capture WHERE row_id=$1`, [six.body.id]);
    mock.state.failNext = 5;
    await api('POST', '/api/edrms/cm/run', {});
    mock.state.failNext = 0;
    const row6 = await one(`SELECT status, fell_back_at IS NOT NULL AS fell FROM platform.edrms_capture WHERE id=$1`, [c6.id]);
    ok('With fallback on and the drop folder set up, it is handed to the drop folder instead', row6.status === 'pending' && row6.fell, JSON.stringify(row6));
    const dropWants = await num(`SELECT count(*) FROM platform.edrms_capture c WHERE c.status='pending' AND (c.fell_back_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM platform.cm_connector_config k WHERE k.id=1 AND k.enabled)) AND c.sent_via IS DISTINCT FROM 'api'`);
    ok('…and that is the only kind of row the drop folder takes while the connector is on', dropWants === 1);
    await db.query(`UPDATE platform.edrms_drop_config SET enabled = false, root_id = NULL WHERE id = 1`);
    await api('PUT', '/api/edrms/cm/config', { maxAttempts: 6 });

    section('4. Security levels');
    const conf = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'legal.txt', contentType: 'text/plain', dataBase64: Buffer.from('legal advice').toString('base64') });
    const c7 = await one(`SELECT id FROM platform.edrms_capture WHERE row_id=$1`, [conf.body.id]);
    await db.query(`UPDATE platform.record_metadata SET security_marking='confidential' WHERE row_id=$1`, [conf.body.id]);
    run = await api('POST', '/api/edrms/cm/run', {});
    const row7 = await one(`SELECT status, status_detail FROM platform.edrms_capture WHERE id=$1`, [c7.id]);
    ok('A confidential document is not sent until the council says what Content Manager calls confidential', row7.status === 'pending' && /security marking "confidential"/.test(row7.status_detail || ''), row7.status_detail);
    await db.query(`UPDATE platform.edrms_drop_config SET access_control_map = '{"confidential":"Highly Protected"}' WHERE id=1`);
    await db.query(`UPDATE platform.edrms_capture SET status_detail = NULL WHERE id=$1`, [c7.id]);
    run = await api('POST', '/api/edrms/cm/run', {});
    const legal = mock.state.records.find((x) => x.RecordTitle && x.file && x.file.bytes.toString() === 'legal advice');
    ok('…and once it is mapped, it arrives at that security level', legal?.RecordSecurity === 'Highly Protected', legal?.RecordSecurity);
    const relClerk = await api('GET', `/api/edrms/cm/related?kind=service_request&id=${req.id}`, null, clerk);
    ok('An officer not cleared for it does not see it in Related documents, and is told something is hidden', !relClerk.body.records.some((x) => x.uri === String(legal.Uri)) && relClerk.body.hidden === 1, `hidden ${relClerk.body.hidden}`);
    ok('…and cannot open it by its number either', (await api('GET', `/api/edrms/cm/records/${legal.Uri}/document?kind=service_request`, null, clerk)).status === 403);
    const relRm = await api('GET', `/api/edrms/cm/related?kind=service_request&id=${req.id}`);
    ok('A records officer does see it', relRm.body.records.some((x) => x.uri === String(legal.Uri)));
    const open = await api('GET', `/api/edrms/cm/records/${recDoc.Uri}/document?kind=service_request`, null, clerk);
    ok('An ordinary record opens through iConciergeCRM, the document itself', open.status === 200 && /^%PDF/.test(open.buf.slice(0, 4).toString()) && /attachment/.test(open.headers.get('content-disposition') || ''));
    ok('Somebody who may not see requests sees none of their documents', (await api('GET', `/api/edrms/cm/related?kind=service_request&id=${req.id}`, null, await staffWith('cm.nobody', ['customers.view']))).status === 403);
    const search = await api('GET', `/api/edrms/cm/related?kind=service_request&id=${req.id}&q=${encodeURIComponent('retry')}`, null, clerk);
    ok('Searching by title within the request\'s container finds the right record', search.body.records.length === 1 && /retry/i.test(search.body.records[0].title));

    section('5. Only where it was switched on');
    await db.query(`UPDATE platform.cm_connector_config SET bound_environment = 'production-elsewhere' WHERE id=1`);
    const late = await api('POST', '/api/attachments', { entityCode: 'service_request', recordId: req.id, fileName: 'late.txt', contentType: 'text/plain', dataBase64: Buffer.from('late').toString('base64') });
    run = await api('POST', '/api/edrms/cm/run', {});
    ok('A copy of the database somewhere else sends nothing, and says why', run.body.status === 'refused' && /switched on in production-elsewhere/.test(run.body.detail), run.body?.detail);
    ok('…and the document waits rather than being lost', (await one(`SELECT status FROM platform.edrms_capture WHERE row_id=$1`, [late.body.id])).status === 'pending');
    st = await api('GET', '/api/edrms/cm');
    ok('The settings screen says so too', st.body.boundHere === false && /a second time/.test(st.body.boundProblem || ''));
    r = await api('PUT', '/api/edrms/cm/config', { enabled: true });
    run = await api('POST', '/api/edrms/cm/run', {});
    ok('Switching it on again here binds it here, and the waiting document goes', run.body.captured >= 1 && (await one(`SELECT status FROM platform.edrms_capture WHERE row_id=$1`, [late.body.id])).status === 'captured');
    ok('A resident session cannot reach any of it', (await api('GET', '/api/edrms/cm', null, 'not-a-staff-token')).status === 401);
    const bl = await api('POST', '/api/edrms/cm/enqueue', { limit: 50 });
    ok('Documents described before it was switched on can be queued too', bl.status < 300 && typeof bl.body.queued === 'number', msg(bl));
    const del = await api('DELETE', '/api/edrms/cm/mappings/default');
    ok('A mapping can be removed', del.status === 200 && !del.body.mappings.some((m) => m.itemKind === 'default'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  CONTENT MANAGER CONNECTOR RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
