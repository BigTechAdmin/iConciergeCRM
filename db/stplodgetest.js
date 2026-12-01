/* =============================================================================
 * LGERP STP lodgement through to the ATO: self-test (WP08.03, WP08.20).
 *
 * Proves the path from a prepared pay event to the ATO's answer, against a
 * stand-in for the ATO built here in the test (a security token service and
 * an SBR ebMS3 endpoint on 127.0.0.1). The stand-in does what the real one
 * does to a message: it checks the XML signature against the machine
 * credential's certificate, recomputes every digest (timestamp, Messaging
 * header, body, each attachment), reads the service, action and Submission
 * Id, and checks each payee's TFN. It then answers with a receipt, a partial
 * rejection naming a payee, a rejection, or a server error, as the test asks.
 *
 * What this cannot prove is that the ATO accepts the message: that is BTC's
 * conformance run in the ATO's External Vendor Test Environment. What it does
 * prove is everything LGERP controls: that nothing is sent without the
 * declaration and the readiness checks, that a test lodgement never marks a
 * pay event lodged, that only a production receipt does and the receipt is
 * the ATO's, that TFNs are sent in full and stored masked, that a resend uses
 * the same Submission Id, and that a change after the declaration stops it.
 *
 * Run:  node stplodgetest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_stplodgetest';
const PORT = 4310;
const SIM_PORT = 4390;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const h = { ...H }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
const msgOf = (r) => String(r?.body?.message || JSON.stringify(r?.body || '')).slice(0, 300);

/* ---------------------------------------------------------------------------
 * THE STAND-IN FOR THE ATO
 * ------------------------------------------------------------------------- */
const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const testCert = new crypto.X509Certificate(fx('ato-test-credential.pem').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)[0]);
const sim = { mode: 'receive', received: [], sts: 0 };
const b64sha = (b) => crypto.createHash('sha256').update(b).digest('base64');
function checkSignature(envelope, parts) {
  const si = (envelope.match(/<ds:SignedInfo[\s\S]*?<\/ds:SignedInfo>/) || [])[0];
  const sv = (envelope.match(/<ds:SignatureValue>([\s\S]*?)<\/ds:SignatureValue>/) || [])[1];
  if (!si || !sv) return 'no signature';
  if (!crypto.verify('sha256', Buffer.from(si), testCert.publicKey, Buffer.from(sv, 'base64'))) return 'signature does not verify';
  const pieces = {
    '#ts': (envelope.match(/<wsu:Timestamp[\s\S]*?<\/wsu:Timestamp>/) || [])[0],
    '#messaging': (envelope.match(/<eb:Messaging[\s\S]*?<\/eb:Messaging>/) || [])[0],
    '#body': (envelope.match(/<s:Body[\s\S]*?<\/s:Body>/) || [])[0],
  };
  for (const ref of si.matchAll(/<ds:Reference URI="([^"]+)">[\s\S]*?<ds:DigestValue>([^<]+)<\/ds:DigestValue>/g)) {
    const [, uri, digest] = ref;
    const content = uri.startsWith('cid:') ? parts.find((p) => p.cid === uri.slice(4))?.body : pieces[uri];
    if (content == null) return `nothing for ${uri}`;
    if (b64sha(Buffer.from(content)) !== digest) return `digest of ${uri} does not match`;
  }
  return null;
}
function parseMime(body, contentType) {
  const boundary = (contentType.match(/boundary="([^"]+)"/) || [])[1];
  const segs = body.split('--' + boundary).slice(1, -1);
  return segs.map((s) => { const i = s.indexOf('\r\n\r\n'); const head = s.slice(0, i); return { cid: ((head.match(/Content-ID: <([^>]+)>/) || [])[1]), body: s.slice(i + 4, s.length - 2) }; });
}
const simServer = http.createServer((req, res) => {
  let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => {
    if (req.url === '/sts') {
      sim.sts++;
      const err = checkSignature(data, []);
      if (err) { res.writeHead(500); res.end(`<Fault>${err}</Fault>`); return; }
      res.writeHead(200, { 'content-type': 'application/soap+xml' });
      res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><wst:RequestSecurityTokenResponseCollection xmlns:wst="http://docs.oasis-open.org/ws-sx/ws-trust/200512"><wst:RequestedSecurityToken><saml2:Assertion xmlns:saml2="urn:oasis:names:tc:SAML:2.0:assertion" ID="_sim-assertion-1" Version="2.0" IssueInstant="${new Date().toISOString()}"><saml2:Issuer>sim-sts</saml2:Issuer></saml2:Assertion></wst:RequestedSecurityToken></wst:RequestSecurityTokenResponseCollection></s:Body></s:Envelope>`);
      return;
    }
    const parts = parseMime(data, req.headers['content-type'] || '');
    const envelope = parts[0]?.body || '';
    const sigErr = checkSignature(envelope, parts.slice(1));
    const action = (envelope.match(/<eb:Action>([^<]+)<\/eb:Action>/) || [])[1];
    const conv = (envelope.match(/<eb:ConversationId>([^<]+)<\/eb:ConversationId>/) || [])[1];
    const tfns = parts.slice(2).map((p) => (p.body.match(/<tns:TaxFileNumberId>([^<]+)</) || [])[1]);
    const payrollIds = parts.slice(2).map((p) => (p.body.match(/<tns:EmploymentPayrollNumberId>([^<]+)</) || [])[1]);
    const submissionInPayer = (parts[1]?.body.match(/<tns:InteractionTransactionId>([^<]+)</) || [])[1];
    sim.received.push({ action, conv, sigErr, tfns, payrollIds, submissionInPayer, saml: /saml2:Assertion/.test(envelope), payer: parts[1]?.body || '' });
    if (sim.mode === '503') { res.writeHead(503); res.end('busy'); return; }
    res.writeHead(200, { 'content-type': 'application/soap+xml' });
    if (sigErr || sim.mode === 'reject') {
      res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Header><eb:Messaging xmlns:eb="http://docs.oasis-open.org/ebxml-msg/ebms/v3.0/ns/core/200704/"><eb:SignalMessage><eb:MessageInfo><eb:MessageId>sig-1</eb:MessageId></eb:MessageInfo><eb:Error errorCode="EBMS:0101" severity="failure" shortDescription="FailedAuthentication"><eb:ErrorDetail>${sigErr || 'CMN.ATO.GEN.XML03 The message could not be processed'}</eb:ErrorDetail></eb:Error></eb:SignalMessage></eb:Messaging></s:Header><s:Body/></s:Envelope>`);
      return;
    }
    const receipt = `ATO-RCT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const items = sim.mode === 'partial' ? `<EventItem><Error.Code>CMN.ATO.PAYEVNTEMP.000123</Error.Code><Severity>Error</Severity><Short.Description>The payee's date of birth is not valid.</Short.Description><Parameters><Parameter><Parameter.Identifier>PayrollID</Parameter.Identifier><Value>${payrollIds[0]}</Value></Parameter></Parameters></EventItem>` : '';
    res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Header><eb:Messaging xmlns:eb="http://docs.oasis-open.org/ebxml-msg/ebms/v3.0/ns/core/200704/"><eb:SignalMessage><eb:MessageInfo><eb:MessageId>${receipt}</eb:MessageId></eb:MessageInfo><eb:Receipt/></eb:SignalMessage></eb:Messaging></s:Header><s:Body><BusinessResponse><ReceiptID>${receipt}</ReceiptID>${items}</BusinessResponse></s:Body></s:Envelope>`);
  });
});

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { simServer.close(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP STP lodgement self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => simServer.listen(SIM_PORT, '127.0.0.1', r));
  const mainJs = path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  const keyring = path.join(require('os').tmpdir(), `lgerp-stplodge-keyring-${process.pid}.json`);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: keyring }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const login = async (u, p) => (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: u, password: p }) })).json())?.token;
  const gloria = await login('gloria', 'lgerp');
  if (!gloria) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
  try {
    const mk = async (username, name, perms) => { const role = (await api('POST', '/api/roles', { name, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: name, roleId: role, mustChangePassword: false }, gloria); return login(username, 'copper-kettle-marigold-4'); };
    const clerk = await mk('stp_clerk', 'STP clerk', ['people.view', 'people.edit']);

    section('1. A prepared pay event, and nothing can be sent before the channel is ready');
    const tsId = await val(`SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`);
    await api('POST', `/api/time/timesheets/${tsId}/submit`, null, gloria);
    const runId = await val(`SELECT id FROM property.pay_run WHERE reference='PR-2026-14'`);
    let r = await api('POST', `/api/payroll/runs/${runId}/approve`, null, gloria);
    ok('Pay run approved', r.status === 200 || r.status === 201, msgOf(r));
    r = await api('POST', `/api/stp/runs/${runId}/prepare`, null, gloria);
    const evId = r.body?.id;
    ok('STP pay event prepared', !!evId, msgOf(r));
    const DECL = (await api('GET', '/api/stp/sbr/settings', null, gloria)).body?.declaration;
    let st = (await api('GET', '/api/stp/sbr/settings', null, clerk)).body || {};
    ok('Anyone in People can see whether LGERP can lodge, and it cannot yet', st.readiness && st.readiness.ready === false && st.readiness.items.length >= 5, JSON.stringify(st.readiness || st).slice(0, 200));
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, gloria);
    ok('Lodging is refused while the channel is not set up, and says what is missing', r.status === 400 && /software ID|machine credential/i.test(msgOf(r)), msgOf(r));
    ok('Lodging needs stp.lodge', (await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, clerk)).status === 403);
    ok('…and so does changing the channel', (await api('POST', '/api/stp/sbr/settings', { softwareId: 'X1234' }, clerk)).status === 403);

    section('2. Setting up the channel: software ID, machine credential, endpoints, the council\'s notification');
    r = await api('POST', '/api/stp/sbr/settings', { credential: { format: 'ato_keystore', base64: Buffer.from(fx('ato-test-keystore.xml')).toString('base64'), password: 'wrong' } }, gloria);
    ok('A keystore with the wrong password is refused', r.status === 400 && /password/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/stp/sbr/settings', { credential: { format: 'ato_keystore', base64: Buffer.from(fx('ato-test-keystore.xml')).toString('base64'), password: 'test-only-password' } }, gloria);
    ok('The ATO keystore format is read: the private key decrypted with its password and matched to its certificate', r.status === 200 && r.body.credential && /LGERP Test Machine Credential/.test(r.body.credential.subject) && r.body.credential.fingerprint === testCert.fingerprint256, msgOf(r));
    ok('…and the credential file and password are sealed, never stored in clear', !/protectedPrivateKey|test-only-password/.test(await val(`SELECT coalesce(credential_blob,'') || coalesce(credential_password,'') FROM property.stp_sbr_settings`)));
    ok('…and never returned', !JSON.stringify(r.body).includes('protectedPrivateKey') && !JSON.stringify(r.body).includes('test-only-password'));
    r = await api('POST', '/api/stp/sbr/settings', { credential: { format: 'pem', text: fx('ato-test-credential.pem'), password: 'test-only-password' } }, gloria);
    ok('A certificate and encrypted key as PEM text are read too', r.status === 200 && r.body.credential?.fingerprint === testCert.fingerprint256, msgOf(r));
    r = await api('POST', '/api/stp/sbr/settings', { environment: 'production' }, gloria);
    ok('Production cannot be chosen until BTC has passed the ATO\'s conformance testing', r.status === 400 && /conformance/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/stp/sbr/settings', { softwareId: 'LGERP-TEST-1', softwareVersion: '2026.11', sbrEndpoint: `http://127.0.0.1:${SIM_PORT}/sbr`, stsEndpoint: `http://127.0.0.1:${SIM_PORT}/sts`, clientNotifiedOn: '2026-10-30', enabled: true }, gloria);
    ok('With the software ID, endpoints, the council\'s notification and the switch on, the test environment is ready', r.status === 200 && r.body.readiness.ready === true && r.body.environment === 'evte', JSON.stringify(r.body?.readiness || r.body).slice(0, 300));

    section('3. The declaration, and the payee details Phase 2 needs');
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: 'yes' }, gloria);
    ok('Nothing is sent without the declaration, in its exact words', r.status === 400 && /declaration/i.test(msgOf(r)));
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, gloria);
    ok('A payee with no full TFN, date of birth or home address stops it, naming them', r.status === 400 && /tax file number|date of birth|home address/.test(msgOf(r)), msgOf(r));
    const payees = (await tdb.query(`SELECT DISTINCT employee_id FROM property.stp_payee_line WHERE pay_event_id=$1`, [evId])).rows.map((x) => x.employee_id);
    const goodTfns = ['123456782', '876543210', '459599230', '111111111'].filter((t) => { const w = [1, 4, 3, 7, 5, 8, 6, 9, 10]; return t.split('').reduce((a, c, i) => a + Number(c) * w[i], 0) % 11 === 0; });
    for (const [i, id] of payees.entries()) {
      await tdb.query(`UPDATE property.employee SET tfn=$2, date_of_birth=COALESCE(date_of_birth,'1985-03-14'), home_address_line1='1 Civic Place', home_suburb='Demoville', home_state='NSW', home_postcode='2000' WHERE id=$1`, [id, goodTfns[i % goodTfns.length]]);
    }
    ok('(test) every payee now has a valid TFN, a date of birth and an address', payees.length > 0 && goodTfns.length > 0);
    const before = await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId]);

    section('4. A test lodgement to the ATO\'s test environment (EVTE)');
    sim.mode = 'receive'; sim.received = []; sim.sts = 0;
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, gloria);
    const got = sim.received[0] || {};
    ok('The message reaches the ATO with a valid signature over the timestamp, the Messaging header, the body and every attachment', r.status === 200 || r.status === 201 ? got.sigErr === null : false, `${msgOf(r)} ${got.sigErr}`);
    ok('…after a token from the ATO\'s security token service, which checked the signature on its own request', sim.sts === 1 && got.saml === true);
    ok('…as payevnt.0004.2020.submit, with the Submission Id in the conversation and the payer record', got.action === 'payevnt.0004.2020.submit' && got.conv === r.body?.submissionId && got.submissionInPayer === r.body?.submissionId, JSON.stringify({ a: got.action, c: got.conv, s: r.body?.submissionId }));
    ok('…with one payee record per payee, each with the payee\'s full TFN', got.tfns?.length === payees.length && got.tfns.every((t) => /^\d{9}$/.test(t)), JSON.stringify(got.tfns));
    ok('…and the payer\'s period totals, as a submit carries', /PayAsYouGoWithholdingTaxWithheldA/.test(got.payer) && /TotalGrossPaymentsWithholdingA/.test(got.payer) && /StatementAcceptedI>true/.test(got.payer));
    ok('The ATO\'s receipt is recorded against the test lodgement', r.body?.status === 'received' && /^ATO-RCT-/.test(r.body?.receiptId || '') && r.body.environment === 'evte', msgOf(r));
    ok('A TEST lodgement never marks the pay event lodged', r.body?.payEventMarkedLodged === false && await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId]) === before && !(await val(`SELECT ato_receipt_reference FROM property.stp_pay_event WHERE id=$1`, [evId])));
    const lodg = await tdb.query(`SELECT * FROM property.stp_lodgement WHERE pay_event_id=$1`, [evId]);
    const L1 = lodg.rows[0];
    ok('The stored copy of the message has every TFN masked; no full TFN is in the table', !!L1 && !got.tfns.some((t) => L1.message_masked.includes(`>${t}<`)) && /XXXXXX\d{3}/.test(L1.message_masked));
    {
      const auditRows = await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='stp_lodgement'`);
      const leaks = await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='stp_lodgement' AND (${got.tfns.map((_, i) => `(coalesce(old_data::text,'') || coalesce(new_data::text,'')) LIKE $${i + 1}`).join(' OR ')})`, got.tfns.map((t) => `%>${t}<%`));
      ok('…nor in the audit trail, which does record the lodgement', auditRows > 0 && leaks === 0, `${auditRows} rows, ${leaks} with a TFN`);
    }
    ok('The declaration is recorded with who made it, in its words', L1?.declared_by && L1.declaration_text === DECL && L1.declared_name);
    r = await api('GET', `/api/stp/events/${evId}/lodgements`, null, clerk);
    ok('The lodgements of a pay event are listed for People', r.status === 200 && r.body.length === 1 && r.body[0].submissionId === L1.submission_id);

    section('5. Production: a receipt marks the pay event lodged, with the ATO\'s receipt');
    r = await api('POST', '/api/stp/sbr/settings', { conformancePassedOn: '2026-11-01', conformanceReference: 'EVTE-CONF-TEST-001', environment: 'production' }, gloria);
    ok('With BTC\'s conformance pass recorded, production can be chosen', r.status === 200 && r.body.environment === 'production', msgOf(r));
    sim.mode = '503'; sim.received = [];
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, gloria);
    const failedId = r.body?.id; const subId = r.body?.submissionId;
    ok('The ATO\'s channel being down leaves the lodgement failed, with the reason, and the pay event untouched', r.body?.status === 'failed' && /503/.test(r.body?.error || '') && await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId]) === before, msgOf(r));
    sim.mode = 'receive'; sim.received = [];
    r = await api('POST', `/api/stp/lodgements/${failedId}/retry`, null, gloria);
    ok('Sent again: the SAME Submission Id, so the ATO sees one submission, not two', sim.received[0]?.conv === subId && r.body?.submissionId === subId, `${sim.received[0]?.conv} vs ${subId}`);
    const rec = r.body?.receiptId;
    ok('The production receipt marks the pay event lodged', r.body?.status === 'received' && r.body.payEventMarkedLodged === true && await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId]) === 'ato_received', msgOf(r));
    ok('…and the receipt reference is the one the ATO sent, not one LGERP made up', await val(`SELECT ato_receipt_reference FROM property.stp_pay_event WHERE id=$1`, [evId]) === rec && /^ATO-RCT-/.test(rec));
    ok('…through the LGERP channel, said in words', await val(`SELECT lodgement_channel FROM property.stp_pay_event WHERE id=$1`, [evId]) === 'lgerp_sbr' && /SBR channel/.test(await val(`SELECT status_detail FROM property.stp_pay_event WHERE id=$1`, [evId])));
    ok('The payload view now says it went through LGERP', (await api('GET', `/api/stp/events/${evId}/payload`, null, gloria)).body?.lodgedThroughLgerp === true);
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL }, gloria);
    ok('A lodged pay event is not submitted twice: an update or a full file replacement is asked for', r.status === 400 && /update|full file replacement/i.test(msgOf(r)));
    sim.received = [];
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL, fullFileReplacement: true }, gloria);
    ok('A full file replacement reuses the original Submission Id, as the ATO\'s rules say', r.body?.status === 'received' && sim.received[0]?.conv === subId && /AmendmentI>true/.test(sim.received[0]?.payer || ''), msgOf(r));
    sim.mode = 'partial'; sim.received = [];
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL, action: 'update' }, gloria);
    ok('An update goes as payevnt.0004.2020.update and carries no payer totals', sim.received[0]?.action === 'payevnt.0004.2020.update' && !/TotalGrossPaymentsWithholdingA/.test(sim.received[0]?.payer || ''), sim.received[0]?.action);
    ok('A partial rejection is recorded with the payee it names, and the pay event says so', r.body?.status === 'partial' && r.body.messages.some((m) => m.payrollId && /date of birth/.test(m.text)) && await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId]) === 'ato_partial', msgOf(r));

    section('6. A change after the declaration, and a rejection');
    sim.mode = '503'; sim.received = [];
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL, action: 'update' }, gloria);
    const f2 = r.body?.id;
    await tdb.query(`UPDATE property.employee SET home_postcode='2001' WHERE id=$1`, [payees[0]]);
    sim.mode = 'receive'; sim.received = [];
    r = await api('POST', `/api/stp/lodgements/${f2}/retry`, null, gloria);
    ok('A record changed after the declaration stops the resend: the declaration has to be made again', r.status === 400 && /declaration/i.test(msgOf(r)) && sim.received.length === 0, msgOf(r));
    sim.mode = 'reject'; sim.received = [];
    r = await api('POST', `/api/stp/events/${evId}/lodge-to-ato`, { declare: true, declaration: DECL, action: 'update' }, gloria);
    ok('A rejection is recorded with the ATO\'s words, and no receipt', r.body?.status === 'rejected' && !r.body.receiptId && r.body.messages.some((m) => /could not be processed/.test(m.text)), msgOf(r));
    ok('…and a pay event already lodged stays lodged: a rejected update does not undo the receipt', ['ato_partial', 'ato_received'].includes(await val(`SELECT status FROM property.stp_pay_event WHERE id=$1`, [evId])));
    ok('The database will not hold a received lodgement without a receipt', await tdb.query(`UPDATE property.stp_lodgement SET ato_receipt_id=NULL WHERE status='received'`).then(() => false).catch(() => true));
    ok('The message as declared can be read back, TFNs masked', /XXXXXX/.test((await api('GET', `/api/stp/lodgements/${L1.id}/message`, null, gloria)).body?.xml || ''));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  STP LODGEMENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  try { await tdb.end(); } catch {}
  try { fs.unlinkSync(keyring); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
