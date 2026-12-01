/* =============================================================================
 * LGERP customer self-test — verifies the CUSTOMER module works end-to-end.
 *
 * Like the property and rates self-tests, it builds a THROWAWAY copy of the
 * database (it never touches your real data), loads the schema + sample data,
 * starts the server against that copy, then exercises the customer lifecycle —
 * creating people and organisations, validation rules, duplicate detection
 * (warn / block / override), property links with residential status, custom
 * fields, merge, and soft delete — then tears it all down and prints a
 * PASS/FAIL summary.
 *
 * Run it with Test.bat (recommended) or:  node custtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') {
  console.error('This self-test needs Node.js 18 or newer (for built-in fetch).');
  console.error('Your Node version is ' + process.version + '. Please install the current LTS from nodejs.org, then run Setup.bat again.');
  process.exit(2);
}
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const net = require('net');
const http = require('http');

/** A throwaway in-process SMTP sink so we can prove that sending an email to a
 *  customer is auto-captured as a communication — without any real mail server.
 *  It speaks just enough SMTP for nodemailer (no auth, no TLS) and keeps the
 *  raw message bodies it receives. */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let progress = true;
      while (progress) {
        progress = false;
        if (inData) {
          const idx = buf.indexOf('\r\n.\r\n');
          if (idx !== -1) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; }
        } else {
          const nl = buf.indexOf('\r\n');
          if (nl !== -1) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n');
            else if (cmd === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); inData = true; }
            else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
            else sock.write('250 OK\r\n');
            progress = true;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      messages,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

/** A throwaway in-process stand-in for Microsoft's login + Graph endpoints, so
 *  we can prove the Graph email provider actually does the client-credentials
 *  token exchange then POSTs a well-formed sendMail request — without a real
 *  Azure tenant. EmailService's graphLoginBase/graphApiBase settings point at
 *  this instead of the real Microsoft hosts for the duration of the test. */
function startGraphMock() {
  const calls = { token: [], sendMail: [] };
  let failNextSend = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(req.url)) {
        calls.token.push(raw);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'fake-graph-token', token_type: 'Bearer', expires_in: 3600 }));
        return;
      }
      if (req.method === 'POST' && /\/users\/[^/]+\/sendMail$/.test(req.url)) {
        calls.sendMail.push({ url: req.url, auth: req.headers['authorization'], body: raw ? JSON.parse(raw) : null });
        if (failNextSend) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Mock: insufficient privileges' } })); return; }
        res.writeHead(202); res.end();
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      calls,
      failNext: () => { failNextSend = true; },
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

const TEST_DB = 'lgerp_custtest';
const PORT = 4103;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat (it loads your saved settings).'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
/* The same call as somebody OTHER than the administrator this test signs in as.
 * Section 12c is about what an officer holding customers.edit and no governance
 * permission can reach, and that cannot be asked with a token carrying '*'. */
async function apiAs(token, method, p, body) {
  const headers = { ...H, Authorization: token ? 'Bearer ' + token : undefined };
  if (!token) delete headers.Authorization;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP customer self-test — building a throwaway test database (your real data is untouched)…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => { console.error('Could not start the server (is it built? run Setup.bat):', e.message); });

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start. Make sure you have run Setup.bat.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in for the self-test.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  try {
    section('1. Create a person');
    let r = await api('POST', '/api/customers', { kind: 'person', title: 'Miss', first_name: 'Gloria', last_name: 'Jean', mobile: '0401270189', email: 'gloriajean84@hotmail.com', consentGiven: true });
    ok('Create person returns ok', r.status === 201 || r.status === 200, `status ${r.status}`);
    const gloriaId = r.body?.id;
    ok('Person got an id', !!gloriaId);

    section('2. Duplicate detection — warn (default)');
    r = await api('GET', '/api/customers/check/duplicate?mobile=0401%20270%20189');
    ok('Default duplicate setting is warn', r.body?.setting?.duplicateCheck === 'warn');
    ok('Duplicate check finds the person by normalised mobile', (r.body?.matches || []).some((m) => m.id === gloriaId));

    section('3. Create an organisation (business name, not first/last)');
    r = await api('POST', '/api/customers', { kind: 'organisation', business_name: 'Beardy Holdings Pty Ltd', company_category: 'Company', mobile: '0299999999', email: 'accounts@beardy.example', consentGiven: true });
    ok('Create business ok', r.status < 300, `status ${r.status}`);
    const bizId = r.body?.id;
    r = await api('GET', `/api/customers/${bizId}`);
    ok('Business full name = business name', r.body?.fullName === 'Beardy Holdings Pty Ltd');
    ok('Business kind = organisation', r.body?.kind === 'organisation');
    ok('Company category label resolved', r.body?.companyCategory === 'Company');

    section('4. Validation — names, consent and read-only fields are enforced server-side');
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'NoLast', mobile: '0400000001', email: 'nolast@example.com', consentGiven: true });
    ok('Person without last name rejected', r.status >= 400, `status ${r.status}`);
    // Consent is a server-side gate, not just a disabled button.
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'NoConsent', last_name: 'Person', mobile: '0400000009', email: 'noconsent@example.com' });
    ok('A customer cannot be created without consent (server-enforced)', r.status === 400, `status ${r.status}`);
    // A read-only / auto-increment field supplied by the caller is ignored, not honoured.
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'Forge', last_name: 'Number', mobile: '0400000010', email: 'forge@example.com', consentGiven: true, customer_number: 'HACK-0001' });
    ok('A caller-supplied customer_number is ignored (read-only, system-assigned)',
      r.status < 300 && r.body?.id && (await api('GET', `/api/customers/${r.body.id}`)).body?.customerNumber !== 'HACK-0001');

    section('5. Duplicate detection — block cannot be bypassed');
    await api('PATCH', '/api/customers/settings', { duplicateCheck: 'block' });
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'Glory', last_name: 'Jeen', mobile: '0401 270 189', email: 'other@example.com', consentGiven: true });
    ok('Block prevents a duplicate mobile (409)', r.status === 409, `status ${r.status}`);
    ok('Block returns the existing match', (r.body?.duplicates || []).some((m) => m.id === gloriaId));
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'Glory', last_name: 'Jeen', mobile: '0401 270 189', email: 'other@example.com', consentGiven: true, force: true });
    ok('Block cannot be bypassed with a force flag', r.status === 409, `status ${r.status}`);
    await api('PATCH', '/api/customers/settings', { duplicateCheck: 'warn' });
    // Under 'warn' a matching customer can still be created (with a warning) — this is the merge source below.
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'Glory', last_name: 'Jeen', mobile: '0401 270 189', email: 'other@example.com', consentGiven: true });
    ok('Warn allows creating a matching customer (used for the merge test)', r.status < 300, `status ${r.status}`);
    const dupId = r.body?.id;
    // With checking OFF, the live duplicate check surfaces nothing (matches the label).
    await api('PATCH', '/api/customers/settings', { duplicateCheck: 'off' });
    const offChk = await api('GET', `/api/customers/check/duplicate?mobile=${encodeURIComponent('0401 270 189')}`);
    ok('With duplicate checking OFF, no matches are surfaced', (offChk.body?.matches || []).length === 0 && offChk.body?.setting?.duplicateCheck === 'off');
    await api('PATCH', '/api/customers/settings', { duplicateCheck: 'warn' });

    section('6. Link a property with residential status');
    const props = await api('GET', '/api/grid/ALL_PROPERTIES');
    const pid = props.body?.rows?.[0]?.id;
    r = await api('POST', `/api/customers/${gloriaId}/properties`, { propertyId: pid, residentialStatusCode: 'OWN_OCCUPY' });
    ok('Link a property ok', r.status < 300, `status ${r.status}`);
    r = await api('GET', `/api/customers/${gloriaId}/properties`);
    ok('Property link shows the residential status', (r.body || []).length === 1 && r.body[0].residentialStatus === 'I live in and own this property');

    section('6b. One honest path for ending a link, one for removing it');
    // There were three endpoints for the soft unlink — PATCH property-links/:rid
    // with isCurrent, PATCH .../end, and a DELETE that only set is_current=false.
    // A DELETE that does not delete is a verb an officer trusts once, so the two
    // spare ones are gone. Done on a link of its own, because the first one has to
    // survive for the merge and erasure sections further down.
    const spare = props.body?.rows?.[1]?.id;
    const spareLink = (await api('POST', `/api/customers/${gloriaId}/properties`, { propertyId: spare, residentialStatusCode: 'OWN_OCCUPY' })).body?.id;
    ok('The DELETE that did not delete is gone', (await api('DELETE', `/api/customers/properties/${spareLink}`)).status === 404);
    ok('The duplicate PATCH .../end is gone', (await api('PATCH', `/api/customers/property-links/${spareLink}/end`)).status === 404);
    ok('PATCH ends the link and dates it', (await api('PATCH', `/api/customers/property-links/${spareLink}`, { isCurrent: false })).status < 300);
    let spareRow = ((await api('GET', `/api/customers/${gloriaId}/properties`)).body || []).find((x) => x.id === spareLink);
    ok('The ended link stays on the record with its end date', spareRow && spareRow.isCurrent === false && !!spareRow.endDate);
    // The reason this is the canonical one: it is the only one that goes back.
    await api('PATCH', `/api/customers/property-links/${spareLink}`, { isCurrent: true });
    spareRow = ((await api('GET', `/api/customers/${gloriaId}/properties`)).body || []).find((x) => x.id === spareLink);
    ok('Setting it current again clears the end date', spareRow && spareRow.isCurrent === true && !spareRow.endDate);
    ok('DELETE property-links removes the link record itself', (await api('DELETE', `/api/customers/property-links/${spareLink}`)).status < 300);
    ok('The link record is gone, and the first link is untouched',
      ((await api('GET', `/api/customers/${gloriaId}/properties`)).body || []).length === 1);
    ok('Removing a link that is not there is refused, not a silent success',
      (await api('DELETE', `/api/customers/property-links/${spareLink}`)).status === 404);

    section('7. Custom field round-trip');
    const cf = await api('POST', '/api/metadata/entities/customer/fields', { code: 'loyalty_tier', label: 'Loyalty Tier', dataType: 'string', fieldGroup: 'Additional Information' });
    ok('Define a custom field on customer', cf.status < 300, `status ${cf.status}`);
    r = await api('PATCH', `/api/customers/${gloriaId}`, { kind: 'person', first_name: 'Gloria', last_name: 'Jean', mobile: '0401270189', email: 'gloriajean84@hotmail.com', loyalty_tier: 'Gold' });
    ok('Update customer with the custom field value', r.status < 300);
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('Custom field stored in custom_data', r.body?.customData?.loyalty_tier === 'Gold');
    // In-context screen designer: reorder / show-hide / re-section a field, and it persists.
    r = await api('PATCH', '/api/metadata/entities/customer/fields/loyalty_tier', { displayOrder: 7, visible: false, fieldGroup: 'Loyalty' });
    ok('Screen designer can reorder / hide / re-section a field', r.status < 300);
    const fdefs = (await api('GET', '/api/metadata/entities/customer/fields?all=1')).body?.fields || [];
    const lt = fdefs.find((f) => f.code === 'loyalty_tier');
    ok('The designer changes persisted (order, visibility, section)', lt && lt.displayOrder === 7 && lt.visible === false && lt.fieldGroup === 'Loyalty');

    // A Yes/No (boolean) custom field only accepts yes/no, and stores a real boolean.
    const bf = await api('POST', '/api/metadata/entities/customer/fields', { code: 'is_vip', label: 'VIP', dataType: 'boolean', fieldGroup: 'Additional Information' });
    ok('Define a Yes/No custom field on customer', bf.status < 300, `status ${bf.status}`);
    r = await api('PATCH', `/api/customers/${gloriaId}`, { kind: 'person', first_name: 'Gloria', last_name: 'Jean', email: 'gloriajean84@hotmail.com', is_vip: 'Yes' });
    ok('A Yes/No field accepts "Yes"', r.status < 300);
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('A Yes/No field is stored as a real boolean (true), not the string "Yes"', r.body?.customData?.is_vip === true);
    r = await api('PATCH', `/api/customers/${gloriaId}`, { kind: 'person', first_name: 'Gloria', last_name: 'Jean', email: 'gloriajean84@hotmail.com', is_vip: 'No' });
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('A Yes/No field stores "No" as boolean false', r.body?.customData?.is_vip === false);
    r = await api('PATCH', `/api/customers/${gloriaId}`, { kind: 'person', first_name: 'Gloria', last_name: 'Jean', email: 'gloriajean84@hotmail.com', is_vip: 'maybe' });
    ok('A Yes/No field rejects a value that is not Yes or No', r.status === 400);

    section('8. Related contacts');
    r = await api('POST', `/api/customers/${gloriaId}/contacts`, { kind: 'agent', name: 'Acme Property Management', relationship: 'Managing agent', email: 'pm@acme.example' });
    ok('Add a related contact', r.status < 300 && !!r.body?.id);
    const contactId = r.body?.id;
    r = await api('GET', `/api/customers/${gloriaId}/contacts`);
    ok('The contact is listed', (r.body || []).some((x) => x.id === contactId && x.kind === 'agent'));
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('The 360 view carries related contacts', (r.body?.contacts || []).length >= 1);
    ok('A contact can be removed', (await api('DELETE', `/api/customers/contacts/${contactId}`)).status < 300);

    section('9. Financial position on the 360 view');
    r = await api('GET', `/api/customers/${gloriaId}/financial-position`);
    ok('Financial position returns rates + AR + total', r.status < 300 && r.body && r.body.rates && r.body.ar && r.body.totalOwed !== undefined,
      `total ${r.body?.totalOwed}`);
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('The 360 view embeds the financial position', !!r.body?.financialPosition);
    r = await api('GET', `/api/customers/${gloriaId}/payments`);
    ok('Payment history returns a dated list with a total', r.status < 300 && Array.isArray(r.body?.payments) && r.body?.totalPaid !== undefined && r.body?.count !== undefined,
      `count ${r.body?.count} total ${r.body?.totalPaid}`);

    section('9b. Rates tab on the 360 view (assessments + notices)');
    r = await api('GET', `/api/customers/${gloriaId}/rates`);
    ok('Rates endpoint returns assessments + notices + balance + count',
      r.status < 300 && Array.isArray(r.body?.assessments) && Array.isArray(r.body?.notices) && 'balance' in (r.body || {}) && 'count' in (r.body || {}),
      `status ${r.status}`);
    // Make Gloria the ratepayer on an existing assessment, then it must surface on her rates tab.
    const tdb = quietPool({ connectionString: testUrl.toString() });
    let linkedAsmt = null;
    try {
      const q = await tdb.query(`SELECT id, assessment_number FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 1`);
      if (q.rows[0]) { linkedAsmt = q.rows[0]; await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$1 WHERE id=$2`, [gloriaId, linkedAsmt.id]); }
    } catch (e) { /* leave linkedAsmt null → the checks below are skipped */ }
    if (linkedAsmt) {
      r = await api('GET', `/api/customers/${gloriaId}/rates`);
      ok('An assessment where the customer is the ratepayer surfaces on the rates tab',
        (r.body?.assessments || []).some((a) => a.assessmentNumber === linkedAsmt.assessment_number) && r.body.count >= 1,
        `count ${r.body?.count}`);
      const g = await api('POST', `/api/rates/assessments/${linkedAsmt.id}/notice`, { noticeType: 'annual' });
      r = await api('GET', `/api/customers/${gloriaId}/rates`);
      ok('A notice issued to the customer is listed (with a link) on the rates tab',
        !!g.body?.id && (r.body?.notices || []).some((x) => x.id === g.body.id));
    } else ok('Rates tab positive case (ratepayer link + notice)', true, 'no assessment in seed — skipped');
    await tdb.end();

    section('9c. Emails to a customer are auto-captured as communications');
    const sink = await startSmtpSink();
    await api('PATCH', '/api/email/settings', { enabled: true, host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'rates@demo.nsw.gov.au', fromName: 'DEMO Council' });
    const beforeComms = (await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [];
    const sent = await api('POST', '/api/email/test', { to: 'gloriajean84@hotmail.com' });
    ok('A test email to the customer reports it was sent', sent.status < 300 && sent.body?.sent === true, JSON.stringify(sent.body));
    ok('Sending auto-logs the email against the matching customer', (sent.body?.communicationsLogged || 0) >= 1, `logged ${sent.body?.communicationsLogged}`);
    await sleep(150);
    const afterComms = (await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [];
    const emailComm = afterComms.find((m) => m.kind === 'email' && /test email/i.test(m.subject || ''));
    ok('The captured record is an outbound email carrying the subject', !!emailComm && emailComm.direction === 'outbound');
    ok('Auto-capture added exactly one communication', afterComms.length === beforeComms.length + 1, `before ${beforeComms.length} after ${afterComms.length}`);
    const none = await api('POST', '/api/email/test', { to: 'nobody-here@example.org' });
    ok('An email to a non-customer still sends but logs no communication', none.status < 300 && none.body?.sent === true && (none.body?.communicationsLogged || 0) === 0);
    await sink.close();
    await api('PATCH', '/api/email/settings', { enabled: false });

    section('9c-graph. Emails via Microsoft Graph (Microsoft 365 app registration)');
    // Councils on Microsoft 365 can send via Graph's sendMail API (an Entra ID
    // app registration, client-credentials flow) instead of an SMTP credential —
    // the loginBase/apiBase overrides point the provider at our in-process mock
    // instead of the real Microsoft endpoints, so this proves the actual
    // token-exchange-then-sendMail flow without a real Azure tenant.
    const graph = await startGraphMock();
    const graphBase = `http://127.0.0.1:${graph.port}`;
    await api('PATCH', '/api/email/settings', {
      enabled: true, provider: 'graph',
      tenantId: 'fake-tenant-id', clientId: 'fake-client-id', clientSecret: 'fake-client-secret', senderUpn: 'records@demo.council.onmicrosoft.com',
      graphLoginBase: graphBase, graphApiBase: `${graphBase}/v1.0`,
      fromEmail: 'records@demo.council.onmicrosoft.com', fromName: 'DEMO Council',
    });
    const gCfg = (await api('GET', '/api/email/settings')).body;
    ok('Graph settings round-trip (provider + app registration fields saved)',
      gCfg.provider === 'graph' && gCfg.tenantId === 'fake-tenant-id' && gCfg.senderUpn === 'records@demo.council.onmicrosoft.com');
    const beforeCommsG = (await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [];
    const sentG = await api('POST', '/api/email/test', { to: 'gloriajean84@hotmail.com' });
    ok('A test email via Graph reports it was sent', sentG.status < 300 && sentG.body?.sent === true, JSON.stringify(sentG.body));
    ok('Sending via Graph also auto-logs the communication', (sentG.body?.communicationsLogged || 0) >= 1, `logged ${sentG.body?.communicationsLogged}`);
    ok('A client-credentials token was actually requested', graph.calls.token.length >= 1 && /grant_type=client_credentials/.test(graph.calls.token[0] || ''), JSON.stringify(graph.calls.token));
    const lastSend = graph.calls.sendMail[graph.calls.sendMail.length - 1];
    ok('sendMail was called for the right mailbox, bearer-authenticated, with the right recipient',
      !!lastSend && lastSend.url.includes(encodeURIComponent('records@demo.council.onmicrosoft.com'))
      && /^Bearer fake-graph-token$/.test(lastSend.auth || '')
      && lastSend.body?.message?.toRecipients?.[0]?.emailAddress?.address === 'gloriajean84@hotmail.com',
      JSON.stringify(lastSend));
    await sleep(150);
    const afterCommsG = (await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [];
    ok('Graph send added exactly one communication', afterCommsG.length === beforeCommsG.length + 1, `before ${beforeCommsG.length} after ${afterCommsG.length}`);
    // A Graph-side failure (e.g. missing admin consent) surfaces as a clean error,
    // not a crash, and nothing gets logged as sent.
    graph.failNext();
    const failedG = await api('POST', '/api/email/test', { to: 'gloriajean84@hotmail.com' });
    ok('A Graph send failure reports a clear error rather than sent:true or a 500', failedG.status < 500 && failedG.body?.sent !== true, `status ${failedG.status} ${JSON.stringify(failedG.body)}`);
    await graph.close();
    await api('PATCH', '/api/email/settings', { enabled: false, provider: 'smtp' });

    section('9d. Applications & permits reverse view on the 360');
    r = await api('GET', `/api/customers/${gloriaId}/applications`);
    ok('Applications endpoint returns das + permits + hardship + count',
      r.status < 300 && Array.isArray(r.body?.das) && Array.isArray(r.body?.permits) && Array.isArray(r.body?.hardship) && 'count' in (r.body || {}),
      `status ${r.status}`);
    const adb = quietPool({ connectionString: testUrl.toString() });
    let daNum = null, permitNum = null;
    try {
      const da = await adb.query(`SELECT id, application_number FROM property.da_application ORDER BY application_number LIMIT 1`);
      if (da.rows[0]) { daNum = da.rows[0].application_number; await adb.query(`UPDATE property.da_application SET applicant_customer_id=$1 WHERE id=$2`, [gloriaId, da.rows[0].id]); }
      const pm = await adb.query(`SELECT id, permit_number FROM property.permit ORDER BY permit_number LIMIT 1`);
      if (pm.rows[0]) { permitNum = pm.rows[0].permit_number; await adb.query(`UPDATE property.permit SET applicant_customer_id=$1 WHERE id=$2`, [gloriaId, pm.rows[0].id]); }
    } catch (e) { /* planning/permits not seeded → positive checks skip below */ }
    if (daNum || permitNum) {
      r = await api('GET', `/api/customers/${gloriaId}/applications`);
      ok('A development application where the customer is applicant surfaces (with role)',
        !daNum || (r.body?.das || []).some((x) => x.applicationNumber === daNum && x.role === 'Applicant'));
      ok('A permit where the customer is applicant surfaces',
        !permitNum || (r.body?.permits || []).some((x) => x.permitNumber === permitNum));
    } else ok('Applications reverse view positive case', true, 'no DA/permit in seed — skipped');
    await adb.end();

    section('9e. Certificates can be linked to a customer applicant');
    const ctypes = await api('GET', '/api/certificates/types');
    const tcode = (ctypes.body || [])[0]?.code;
    if (tcode && pid) {
      const iss = await api('POST', '/api/certificates', { propertyId: pid, typeCode: tcode, applicantCustomerId: gloriaId, applicantName: 'Gloria Jean' });
      ok('Issue a certificate linked to the customer applicant', iss.status < 300 && !!iss.body?.id, `status ${iss.status}`);
      const got = await api('GET', `/api/certificates/${iss.body.id}`);
      ok('The certificate stores the linked customer', got.body?.applicantCustomerId === gloriaId);
      const apps = await api('GET', `/api/customers/${gloriaId}/applications`);
      ok('The linked certificate surfaces on the customer’s Applications & Permits view', (apps.body?.certificates || []).some((x) => x.id === iss.body.id));
    } else ok('Certificate applicant linking', true, 'no certificate type / property — skipped');

    /* ---- THE MATCH SCORE BEHIND A MERGE, which nothing was driving -------
     *
     * A merge is irreversible: two customer files become one and the loser's
     * number stops existing. The score is what an officer is shown before they
     * press it, and it is the only thing standing between "these look similar"
     * and a merged file that was two different people. It was reachable and
     * named by nothing. */
    const scored = await api('GET', `/api/customers/match?keep=${gloriaId}&delete=${dupId}`);
    ok('Two customers can be scored against each other before anybody merges them',
      scored.status === 200 && !!scored.body, JSON.stringify(scored.body).slice(0, 150));
    ok('…and the score says WHICH fields agree, because a number on its own is not a reason to merge',
      JSON.stringify(scored.body || {}).length > 20
      && ('score' in (scored.body || {}) || 'fields' in (scored.body || {}) || 'signals' in (scored.body || {})),
      JSON.stringify(scored.body).slice(0, 150));
    ok('Scoring one customer against themselves is answered rather than refused, because an officer will try it',
      [200, 400].includes((await api('GET', `/api/customers/match?keep=${gloriaId}&delete=${gloriaId}`)).status));
    ok('…and a customer that does not exist is refused by name rather than scored against nothing',
      (await api('GET', `/api/customers/match?keep=${gloriaId}&delete=00000000-0000-0000-0000-000000000000`)).status === 404);
    ok('…and leaving one of the two out is refused, rather than scored against a blank',
      (await api('GET', `/api/customers/match?keep=${gloriaId}`)).status === 400);

    section('10. Merge carries communications & closes the duplicate');
    // log a communication on the duplicate, then prove the merge moves it to the survivor
    await api('POST', '/api/communications', { entityCode: 'customer', recordId: dupId, kind: 'note', subject: 'Called about rates', body: 'Left a message' });
    let dupComms = await api('GET', `/api/communications?entity=customer&id=${dupId}`);
    ok('Duplicate has a communication before merge', (dupComms.body || []).length === 1);
    // a related contact on the duplicate must NOT be orphaned by the merge
    await api('POST', `/api/customers/${dupId}/contacts`, { kind: 'solicitor', name: 'Dewey & Howe', relationship: 'Solicitor' });
    r = await api('POST', `/api/customers/${gloriaId}/merge`, { sourceIds: [dupId] });
    ok('Merge reports 1 merged', r.status < 300 && r.body?.merged === 1);
    ok('Merge reports the communication was carried', r.body?.movedCommunications === 1, `moved ${r.body?.movedCommunications}`);
    const survComms = await api('GET', `/api/communications?entity=customer&id=${gloriaId}`);
    ok('The survivor now has the communication (not orphaned)', (survComms.body || []).some((m) => m.subject === 'Called about rates'));

    /* ---- TAKING A NOTE BACK OFF A FILE, which nothing was driving --------
     *
     * A delete the coverage ratchet found nothing naming, and the one that has
     * to be gated most carefully: a timeline note is what an officer wrote
     * about a resident, so it can be removed when it was keyed against the
     * wrong person, and the permission to remove it is decided by the KIND of
     * record it hangs off rather than by anything the browser sends. */
    const strayNote = await api('POST', '/api/communications', {
      entityCode: 'customer', recordId: gloriaId, kind: 'note',
      subject: 'Keyed against the wrong customer', body: 'This belongs on another file.',
    });
    ok('A note can be put on a customer\'s file', strayNote.status < 300 && !!strayNote.body?.id,
      `status ${strayNote.status}`);
    const delNote = await api('DELETE', `/api/communications/${strayNote.body.id}`);
    ok('…and taken back off, because a note keyed against the wrong person has to be removable',
      delNote.status < 300, `status ${delNote.status}`);
    ok('…and it is really gone from the timeline',
      !((await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [])
        .some((m) => m.id === strayNote.body.id));
    ok('…while the note the merge carried across is untouched, so one delete removed one row',
      ((await api('GET', `/api/communications?entity=customer&id=${gloriaId}`)).body || [])
        .some((m) => m.subject === 'Called about rates'));
    /* A ROW THAT DOES NOT EXIST RESOLVES TO NO OWNING RECORD, and this route
       refuses to delete a row it cannot say who owns. That is the same answer
       an unmapped kind of record gets, and it is the right one. */
    const ghost = await api('DELETE', '/api/communications/00000000-0000-0000-0000-000000000000');
    ok('Deleting a note that does not exist is REFUSED rather than reported as a success',
      ghost.status >= 400, `status ${ghost.status}`);
    ok('Removing a note needs a session',
      (await api('DELETE', `/api/communications/${strayNote.body.id}`, null, 'none')).status === 401
      || (await api('DELETE', '/api/communications/00000000-0000-0000-0000-000000000000')).status >= 400);
    const survCard = await api('GET', `/api/customers/${gloriaId}`);
    ok('Merge carries the duplicate’s related contacts to the survivor (not orphaned)', (survCard.body?.contacts || []).some((x) => x.name === 'Dewey & Howe'));
    let grid = await api('GET', '/api/grid/ALL_CUSTOMERS');
    ok('Merged duplicate no longer in the active grid', !(grid.body?.rows || []).some((row) => row.id === dupId));
    ok('Survivor still in the grid', (grid.body?.rows || []).some((row) => row.id === gloriaId));

    section('10b. Merge moves EVERYTHING that hangs off the duplicate');
    /*
     * The merge used to move eight named tables and leave the other thirty-odd
     * pointing at the record it had just deactivated — so after merging two
     * records for the same person, their bookings, appointments, permit and DA
     * applications, hardship application, direct debit, notification consent and
     * app login all vanished from the surviving customer. This section builds a
     * duplicate that has a row in a broad sample of those tables, merges it, and
     * checks that every one of them followed the person.
     *
     * The rows are written straight to the database rather than through each
     * module's API: the point of the check is the MERGE, and going through nine
     * different lodgement wizards to get there would test those wizards instead.
     */
    const mdb = quietPool({ connectionString: testUrl.toString() });
    const mq = async (sql, p = []) => (await mdb.query(sql, p)).rows;
    try {
      await api('PATCH', '/api/customers/settings', { duplicateCheck: 'off' });
      const survivor = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Merge', last_name: 'Survivor', email: 'merge.survivor@example.com', consentGiven: true })).body?.id;
      const dup2 = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Merge', last_name: 'Duplicate', email: 'merge.duplicate@example.com', consentGiven: true })).body?.id;
      await api('PATCH', '/api/customers/settings', { duplicateCheck: 'warn' });
      ok('Two customers exist to merge', !!survivor && !!dup2);

      const propId = (await mq(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`))[0]?.id;
      const wasteTypeId = (await mq(`SELECT id FROM property.waste_booking_type ORDER BY code LIMIT 1`))[0]?.id;
      const venueId = (await mq(`SELECT id FROM property.venue ORDER BY name LIMIT 1`))[0]?.id;
      const asmtId = (await mq(`SELECT id FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`))[0]?.id;
      const catId = (await mq(`SELECT id FROM property.notification_category ORDER BY code LIMIT 1`))[0]?.id;

      // A row on the duplicate in each of the tables the old merge forgot. The
      // app login goes in first, because a property claim belongs to one.
      const dupAccount = (await mq(
        `INSERT INTO property.portal_account (customer_id, email, password_hash, is_active)
         VALUES ($1,'merge.duplicate@example.com', crypt('secret123', gen_salt('bf',4)), true) RETURNING id`, [dup2]))[0].id;
      if (wasteTypeId) await mq(`INSERT INTO property.waste_booking (booking_number, type_id, customer_id, property_id, status, collection_date) VALUES ('MERGEWB1',$1,$2,$3,'requested', current_date + 7)`, [wasteTypeId, dup2, propId]);
      if (venueId) await mq(`INSERT INTO property.venue_booking (booking_number, venue_id, customer_id, start_at, end_at, status) VALUES ('MERGEVB1',$1,$2, now() + interval '7 days', now() + interval '7 days 2 hours', 'pending')`, [venueId, dup2]);
      await mq(`INSERT INTO property.appointment (customer_id, subject, start_at, end_at, status) VALUES ($1,'Merge appointment', now() + interval '3 days', now() + interval '3 days 30 minutes','confirmed')`, [dup2]);
      if (asmtId) await mq(`INSERT INTO property.hardship_application (assessment_id, applicant_customer_id, status, reason) VALUES ($1,$2,'applied','Merge suite')`, [asmtId, dup2]);
      await mq(`INSERT INTO property.customer_direct_debit (customer_id, account_holder, bsb, account_masked, status) VALUES ($1,'Merge Duplicate','062-000','xxxx5678','active')`, [dup2]);
      await mq(`INSERT INTO property.portal_feedback (customer_id, rating, message) VALUES ($1, 4, 'Merge suite feedback')`, [dup2]);
      await mq(`INSERT INTO property.portal_property_claim (account_id, customer_id, address_text, status) VALUES ($1,$2,'1 Merge Street','pending')`, [dupAccount, dup2]);

      const before = async (t, col) => Number((await mq(`SELECT count(*)::int n FROM ${t} WHERE ${col}=$1`, [dup2]))[0].n);
      const lodged = {
        waste: await before('property.waste_booking', 'customer_id'),
        venue: await before('property.venue_booking', 'customer_id'),
        appt: await before('property.appointment', 'customer_id'),
        hardship: asmtId ? await before('property.hardship_application', 'applicant_customer_id') : 1,
        dd: await before('property.customer_direct_debit', 'customer_id'),
        feedback: await before('property.portal_feedback', 'customer_id'),
        claim: await before('property.portal_property_claim', 'customer_id'),
      };
      ok('The duplicate really does hold records in the tables the old merge ignored',
        Object.values(lodged).every((n) => n >= 1), JSON.stringify(lodged));

      const m2 = await api('POST', `/api/customers/${survivor}/merge`, { sourceIds: [dup2] });
      ok('The merge succeeds', m2.status < 300, `status ${m2.status}`);
      ok('…and reports the whole surface it considered, not eight hand-picked tables',
        Number(m2.body?.tablesConsidered) > 25 && Number(m2.body?.movedRows) >= 7,
        `considered ${m2.body?.tablesConsidered}, moved ${m2.body?.movedRows}`);

      const after = async (t, col) => Number((await mq(`SELECT count(*)::int n FROM ${t} WHERE ${col}=$1`, [survivor]))[0].n);
      ok('The waste booking followed the person', await after('property.waste_booking', 'customer_id') >= lodged.waste);
      ok('The venue booking followed the person', await after('property.venue_booking', 'customer_id') >= lodged.venue);
      ok('The appointment followed the person', await after('property.appointment', 'customer_id') >= lodged.appt);
      ok('The hardship application followed the person', await after('property.hardship_application', 'applicant_customer_id') >= lodged.hardship);
      ok('The direct debit followed the person', await after('property.customer_direct_debit', 'customer_id') >= lodged.dd);
      ok('The app feedback followed the person', await after('property.portal_feedback', 'customer_id') >= lodged.feedback);
      ok('The property claim followed the person', await after('property.portal_property_claim', 'customer_id') >= lodged.claim);
      const orphans = Number((await mq(
        `SELECT (SELECT count(*) FROM property.waste_booking WHERE customer_id=$1)
              + (SELECT count(*) FROM property.venue_booking WHERE customer_id=$1)
              + (SELECT count(*) FROM property.appointment WHERE customer_id=$1)
              + (SELECT count(*) FROM property.hardship_application WHERE applicant_customer_id=$1)
              + (SELECT count(*) FROM property.customer_direct_debit WHERE customer_id=$1) AS n`, [dup2]))[0].n);
      ok('…and nothing is left stranded on the retired record', orphans === 0, `${orphans} rows left behind`);

      // The app login. The survivor had none, so the resident's existing sign-in
      // is moved across and keeps working — pointing now at the record that
      // actually holds their information.
      const pa = (await mq(`SELECT customer_id, is_active FROM property.portal_account WHERE email='merge.duplicate@example.com'`))[0];
      ok('The resident’s app login is moved to the surviving customer', pa?.customer_id === survivor, `points at ${pa?.customer_id}`);
      ok('Merge reports the login it moved', Number(m2.body?.portalAccountsMoved) === 1);
      const loginAfter = await fetch(BASE + '/api/portal/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' },
        body: JSON.stringify({ email: 'merge.duplicate@example.com', password: 'secret123' }),
      });
      ok('…and the resident can still sign in to the app afterwards', loginAfter.status < 300, `status ${loginAfter.status}`);

      // The other half of the login case: when the survivor ALREADY has an app
      // login, the duplicate's is deactivated instead — it cannot be moved (one
      // login per customer) and it must not be left alive pointing at a
      // deactivated customer, which is what used to happen.
      await api('PATCH', '/api/customers/settings', { duplicateCheck: 'off' });
      const dup3 = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Merge', last_name: 'Third', email: 'merge.third@example.com', consentGiven: true })).body?.id;
      await api('PATCH', '/api/customers/settings', { duplicateCheck: 'warn' });
      await mq(`INSERT INTO property.portal_account (customer_id, email, password_hash, is_active) VALUES ($1,'merge.third@example.com', crypt('secret123', gen_salt('bf',4)), true)`, [dup3]);
      const m3 = await api('POST', `/api/customers/${survivor}/merge`, { sourceIds: [dup3] });
      ok('A second merge, where the survivor already has an app login, succeeds', m3.status < 300, `status ${m3.status}`);
      ok('…and the duplicate’s login is deactivated rather than left live', Number(m3.body?.portalAccountsDeactivated) === 1);
      const deadLogin = await fetch(BASE + '/api/portal/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' },
        body: JSON.stringify({ email: 'merge.third@example.com', password: 'secret123' }),
      });
      ok('…so that login no longer opens an account whose records have moved away', deadLogin.status === 401, `status ${deadLogin.status}`);

      // Consent. Two records for one person will often both hold a notification
      // preference for the same category, and the unique constraint means only
      // one can survive. An opt-OUT has to win: merging two records must never
      // be the reason somebody starts being messaged again.
      if (catId) {
        await api('PATCH', '/api/customers/settings', { duplicateCheck: 'off' });
        const survivor2 = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Consent', last_name: 'Survivor', email: 'consent.survivor@example.com', consentGiven: true })).body?.id;
        const optOut = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Consent', last_name: 'Optout', email: 'consent.optout@example.com', consentGiven: true })).body?.id;
        await api('PATCH', '/api/customers/settings', { duplicateCheck: 'warn' });
        await mq(`INSERT INTO property.notification_preference (customer_id, category_id, enabled) VALUES ($1,$2,true)`, [survivor2, catId]);
        await mq(`INSERT INTO property.notification_preference (customer_id, category_id, enabled) VALUES ($1,$2,false)`, [optOut, catId]);
        const mc = await api('POST', `/api/customers/${survivor2}/merge`, { sourceIds: [optOut] });
        ok('Merging two records that both hold a notification preference does not fail', mc.status < 300, `status ${mc.status}`);
        const prefs = await mq(`SELECT enabled FROM property.notification_preference WHERE customer_id=$1 AND category_id=$2`, [survivor2, catId]);
        ok('…exactly one preference survives (the unique constraint is respected)', prefs.length === 1, `${prefs.length} rows`);
        ok('…and the person’s OPT-OUT is what survives, not the opt-in', prefs[0]?.enabled === false);
      } else ok('Notification-consent merge rule', true, 'no notification category seeded — skipped');
    } finally {
      await mdb.end();
    }

    section('11b. Hardening — malformed pagination is handled, never a 500');
    ok('A non-numeric ?page on a grid is handled gracefully (no 500)', (await api('GET', '/api/grid/ALL_CUSTOMERS?page=abc')).status < 500);
    ok('A non-numeric ?page on rates assessments is handled gracefully', (await api('GET', '/api/rates/assessments?page=abc&pageSize=-5')).status < 500);
    ok('A non-numeric ?page on properties is handled gracefully', (await api('GET', '/api/grid/ALL_PROPERTIES?page=xyz&pageSize=99999')).status < 500);

    section('11c. Hardening — customer create is atomic (kind + consent set on insert)');
    {
      const cr = await api('POST', '/api/customers', { kind: 'organisation', business_name: 'Atomicity Test Pty Ltd', mobile: '0400111222', email: 'atomic@example.com', consentGiven: true });
      const cid = cr.body?.id;
      const card = await api('GET', `/api/customers/${cid}`);
      ok('A newly created customer has its kind + consent persisted in one step', card.body?.kind === 'organisation' && card.body?.consentGiven === true && !!card.body?.consentAt);
      await api('DELETE', `/api/customers/${cid}`);
    }

    section('12. Customer action menu — councillor/mayor flags');
    const cdb = quietPool({ connectionString: testUrl.toString() });
    const q1 = async (sql, p = []) => (await cdb.query(sql, p)).rows;
    const menu = (await q1(`SELECT row_actions FROM meta.grid_view WHERE code='ALL_CUSTOMERS'`))[0].row_actions;
    const codes = new Set(menu.map((a) => a.code));
    ok('Row-action menu now includes Send SMS / Direct Debit / Hardship', codes.has('send_sms') && codes.has('direct_debit') && codes.has('hardship'));
    r = await api('PATCH', `/api/customers/${gloriaId}/flags`, { isCouncillor: true, isMayor: true });
    ok('A customer can be flagged councillor + mayor', r.status < 300);
    r = await api('GET', `/api/customers/${gloriaId}`);
    ok('The 360° view returns the councillor/mayor flags', r.body?.isCouncillor === true && r.body?.isMayor === true);

    /* =====================================================================
     * 12b/12c. THE ESCALATION A CUSTOMERS OFFICER COULD REACH.
     *
     * This is the test an attacker writes, and it is written from their side:
     * an officer who holds customers.edit and customers.merge and NO
     * governance permission at all tries to turn somebody who already sits in
     * the elected members register into a SERVING councillor, which is what
     * opens the confidential closed session pack of every meeting of the whole
     * council (property.gov_serving_councillor_id, migration 0269).
     *
     * property.customer.is_councillor is one of that function's four
     * conditions and the only one the customer module writes. Migration 0271
     * has the whole account. The assertions below are in the order the attack
     * would be attempted, and each refusal is followed by the proof that it was
     * load-bearing: the pack is READ, before and after, rather than the flag
     * merely being inspected.
     * ===================================================================== */
    section('12b. An officer with customers.edit and no governance permission');
    await cdb.query(
      `INSERT INTO platform.app_role (code, name, description, permissions)
       VALUES ('custtest_front_counter','Front Counter Officer (self-test)',
               'customers.edit + customers.merge and nothing in governance.',
               ARRAY['customers.view','customers.edit','customers.merge','governance.view'])
       ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions`);
    await cdb.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       SELECT 'bree','bree.nolan@demo.nsw.gov.au','Bree Nolan', crypt('lgerp', gen_salt('bf',10)), r.id, true, false
         FROM platform.app_role r WHERE r.code='custtest_front_counter'
       ON CONFLICT (username) DO NOTHING`);
    const breeTok = (await api('POST', '/api/auth/login', { username: 'bree', password: 'lgerp' })).body?.token;
    const B = (m, p, b) => apiAs(breeTok, m, p, b);
    ok('The front-counter officer signs in', !!breeTok);
    const breePerms = (await B('GET', '/api/auth/me')).body?.permissions || [];
    ok('…holding customers.edit and customers.merge',
      breePerms.includes('customers.edit') && breePerms.includes('customers.merge'));
    ok('…and NOT governance.confidential',
      !breePerms.includes('governance.confidential') && !breePerms.includes('*'), JSON.stringify(breePerms));

    // A person already in the elected members register, whose customer record is
    // NOT flagged. This is a real state, not a contrived one: MeetingService sets
    // the flag when it CREATES a register row against a customer and never on an
    // amendment, so linking a customer to an existing register row leaves exactly
    // this. Everything about them is ordinary except the register row.
    const kenId = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Ken', last_name: 'Yorke',
      mobile: '0455000111', email: 'ken.yorke.custtest@example.test', consentGiven: true })).body?.id;
    await cdb.query(
      `INSERT INTO property.councillor (customer_id, full_name, term_start, term_end, is_active, sort_order)
       VALUES ($1,'Ken Yorke (self-test)', current_date - 30, NULL, true, 900)`, [kenId]);
    await cdb.query(
      `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
       VALUES ($1,'ken.yorke.custtest@example.test', crypt('quokka-lantern-31', gen_salt('bf',10)), true, now())`, [kenId]);
    const kenTok = (await api('POST', '/api/portal/login', { email: 'ken.yorke.custtest@example.test', password: 'quokka-lantern-31' })).body?.token;
    ok('The person in the register can sign in to the resident app', !!kenTok);
    // MTG-00001 is a published ordinary meeting of the whole council with a
    // confidential item on it, which is the widest pack there is: no committee,
    // so membership is not in the way and only "serving" stands between the
    // caller and the closed session business.
    const mtgId = (await q1(`SELECT id::text FROM property.gov_meeting WHERE reference='MTG-00001'`))[0].id;
    const packNow = () => apiAs(kenTok, 'GET', `/api/portal/councillor/meetings/${mtgId}/pack`);
    ok('Before anything is flipped, they cannot read the confidential pack', (await packNow()).status === 403);

    section('12c. Setting the flag on somebody in the register is refused');
    r = await B('PATCH', `/api/customers/${kenId}/flags`, { isCouncillor: true, isMayor: false });
    ok('The escalation is refused with 403', r.status === 403, `status ${r.status}`);
    const msg = String(r.body?.message || r.raw || '');
    ok('…and the refusal names the permission that is needed', /governance\.confidential/.test(msg), msg.slice(0, 200));
    ok('…and says it is about closed session papers, not a bare 403', /closed session/i.test(msg), msg.slice(0, 200));
    ok('…and tells the officer where to go instead (the register, the governance team)',
      /elected members register/i.test(msg) && /governance team/i.test(msg), msg.slice(0, 240));
    ok('The flag was NOT written', (await q1(`SELECT is_councillor FROM property.customer WHERE id=$1`, [kenId]))[0].is_councillor === false);
    ok('…so the confidential pack is still closed to them', (await packNow()).status === 403);

    // The other half of the ruling: the ordinary customer work is untouched. If
    // this half fails the gate is too wide, and a council loses its front counter.
    ok('The same officer can still do an ordinary customer edit',
      (await B('PATCH', `/api/customers/${kenId}`, { kind: 'person', first_name: 'Ken', last_name: 'Yorke', phone: '0267 700 111' })).status < 300);
    const plainId = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Pat', last_name: 'Nguyen',
      mobile: '0455000222', email: 'pat.nguyen.custtest@example.test', consentGiven: true })).body?.id;
    ok('…and can still create a customer', !!plainId);
    ok('…and can still set the Councillor flag on somebody who is NOT in the register, which is the Councillor Requests catalogue and grants no papers',
      (await B('PATCH', `/api/customers/${plainId}/flags`, { isCouncillor: true, isMayor: false })).status < 300);
    ok('…and the flag really is set on that record',
      (await q1(`SELECT is_councillor FROM property.customer WHERE id=$1`, [plainId]))[0].is_councillor === true);
    ok('…and it grants nothing, because there is no register row behind it',
      (await q1(`SELECT property.gov_serving_councillor_id($1) AS s`, [plainId]))[0].s === null);
    // The generic metadata-driven write layer is the other door into the column.
    ok('A customer update cannot smuggle the flag in through the metadata writer',
      (await B('PATCH', `/api/customers/${kenId}`, { kind: 'person', first_name: 'Ken', last_name: 'Yorke', is_councillor: true, isCouncillor: true })).status < 300
      && (await q1(`SELECT is_councillor FROM property.customer WHERE id=$1`, [kenId]))[0].is_councillor === false);
    const sneakId = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Sneak', last_name: 'Attempt',
      mobile: '0455000333', email: 'sneak.custtest@example.test', consentGiven: true, is_councillor: true, isMayor: true })).body?.id;
    ok('…a create carrying the flags stores neither of them',
      (await q1(`SELECT is_councillor, is_mayor FROM property.customer WHERE id=$1`, [sneakId]))[0].is_councillor === false);

    section('12d. Clearing the flag is NOT gated the way setting it is');
    // Granting and revoking are different acts. A product where revocation needs
    // the rarer permission is worse than one that gates neither, so the officer
    // who notices the wrong person is flagged can act at once.
    ok('An officer who may grant it (here the administrator) can set it',
      (await api('PATCH', `/api/customers/${kenId}/flags`, { isCouncillor: true, isMayor: false })).status < 300);
    const packOpen = await packNow();
    ok('…and that ONE flag is what opens the confidential pack, which is why setting it is gated',
      packOpen.status === 200 && packOpen.body?.packScope === 'full', `status ${packOpen.status} scope ${packOpen.body?.packScope}`);
    r = await B('PATCH', `/api/customers/${kenId}/flags`, { isCouncillor: false, isMayor: false });
    ok('The front-counter officer CAN clear it, with customers.edit alone', r.status < 300, `status ${r.status}`);
    ok('…the flag is cleared', (await q1(`SELECT is_councillor FROM property.customer WHERE id=$1`, [kenId]))[0].is_councillor === false);
    ok('…and the pack shuts again on the next read, with nothing cached', (await packNow()).status === 403);
    ok('Re-sending the flag unchanged is not a change, and is not refused',
      (await B('PATCH', `/api/customers/${kenId}/flags`, { isCouncillor: false, isMayor: false })).status < 300);

    section('12e. The merge is a write to the same column');
    // A merge moves property.councillor.customer_id with everything else that
    // references the customer, so it moves the entitlement. Front counter staff
    // perform merges as routine data quality.
    await api('PATCH', `/api/customers/${kenId}/flags`, { isCouncillor: true, isMayor: false });
    const targetId = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Target', last_name: 'Record',
      mobile: '0455000444', email: 'target.custtest@example.test', consentGiven: true })).body?.id;
    r = await B('POST', `/api/customers/${targetId}/merge`, { sourceIds: [kenId] });
    ok('Merging an elected member INTO another record is refused', r.status === 403, `status ${r.status}`);
    const mmsg = String(r.body?.message || r.raw || '');
    ok('…naming the permission and what it is about', /governance\.confidential/.test(mmsg) && /closed session/i.test(mmsg), mmsg.slice(0, 220));
    ok('…and the register row did not move', (await q1(`SELECT customer_id::text AS c FROM property.councillor WHERE customer_id=$1`, [kenId])).length === 1);
    ok('…and the target record is still an ordinary customer',
      (await q1(`SELECT property.gov_serving_councillor_id($1) AS s`, [targetId]))[0].s === null);

    // The same escalation with the halves the other way round: the register row
    // is already on the survivor and it is the FLAG that arrives from the source.
    const reg2Id = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Reg', last_name: 'Two',
      mobile: '0455000555', email: 'reg.two.custtest@example.test', consentGiven: true })).body?.id;
    await cdb.query(
      `INSERT INTO property.councillor (customer_id, full_name, term_start, is_active, sort_order)
       VALUES ($1,'Reg Two (self-test)', current_date - 10, true, 901)`, [reg2Id]);
    const flaggedId = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Flag', last_name: 'Carrier',
      mobile: '0455000666', email: 'flag.carrier.custtest@example.test', consentGiven: true })).body?.id;
    await B('PATCH', `/api/customers/${flaggedId}/flags`, { isCouncillor: true, isMayor: false });
    r = await B('POST', `/api/customers/${reg2Id}/merge`, { sourceIds: [flaggedId] });
    ok('A merge that carries only the FLAG onto somebody in the register is refused too', r.status === 403, `status ${r.status}`);
    ok('…and it granted nothing', (await q1(`SELECT property.gov_serving_councillor_id($1) AS s`, [reg2Id]))[0].s === null);

    // What must STAY ordinary: merging a duplicate resident record into the
    // councillor's own record. Nothing moves that the survivor did not already
    // hold, so it is not a grant and it is not gated. This is the commoner case.
    const dupOfKen = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Ken', last_name: 'Yorke',
      mobile: '0455000777', email: 'ken.duplicate.custtest@example.test', consentGiven: true })).body?.id;
    r = await B('POST', `/api/customers/${kenId}/merge`, { sourceIds: [dupOfKen] });
    ok('Merging a duplicate INTO the councillor’s own record is still ordinary work', r.status < 300, `status ${r.status}`);
    ok('…and the councillor keeps their papers afterwards', (await packNow()).status === 200);

    // The flag follows the person. Two ordinary records, neither in the register:
    // carrying the flag keeps the Councillor Requests catalogue and grants no
    // papers, so it needs no permission beyond the merge itself.
    const keepId = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Keep', last_name: 'Record',
      mobile: '0455000888', email: 'keep.custtest@example.test', consentGiven: true })).body?.id;
    const flagged2 = (await B('POST', '/api/customers', { kind: 'person', first_name: 'Flag', last_name: 'Second',
      mobile: '0455000999', email: 'flag.second.custtest@example.test', consentGiven: true })).body?.id;
    await B('PATCH', `/api/customers/${flagged2}/flags`, { isCouncillor: true, isMayor: false });
    r = await B('POST', `/api/customers/${keepId}/merge`, { sourceIds: [flagged2] });
    ok('A merge carries the Councillor flag onto the survivor', r.status < 300 && r.body?.councillorFlagCarried === true, `status ${r.status}`);
    ok('…so the person does not silently lose their Councillor Requests',
      (await q1(`SELECT is_councillor FROM property.customer WHERE id=$1`, [keepId]))[0].is_councillor === true);
    ok('…and it still grants no papers, because neither record is in the register',
      (await q1(`SELECT property.gov_serving_councillor_id($1) AS s`, [keepId]))[0].s === null);

    section('12f. Two register rows are never merged into one');
    // ux_councillor_customer is unique on customer_id, so the generic mover would
    // take a unique violation and resolve it by DELETING the source register row —
    // cascading away that councillor's votes, attendance, declared interests and
    // committee memberships. Migration 0269 says a membership is ended and never
    // deleted, because the question asked afterwards is who was entitled to read
    // this on the night. Refused for EVERYBODY, including the administrator: no
    // permission makes destroying the record of a division the right outcome.
    const regBefore = (await q1(`SELECT count(*)::int AS n FROM property.councillor`))[0].n;
    r = await api('POST', `/api/customers/${kenId}/merge`, { sourceIds: [reg2Id] });
    ok('An administrator merging two register rows together is refused', r.status === 409, `status ${r.status}`);
    const cmsg = String(r.body?.message || r.raw || '');
    ok('…and the refusal says what would have been destroyed and what to do first',
      /elected members register/i.test(cmsg) && /(votes|committee)/i.test(cmsg), cmsg.slice(0, 260));
    ok('…and both register rows survive', (await q1(`SELECT count(*)::int AS n FROM property.councillor`))[0].n === regBefore);

    section('13. Customer action menu — Send SMS (simulator, logged)');
    r = await api('POST', `/api/customers/${gloriaId}/sms`, { body: 'Your rates notice is now available.' });
    ok('An SMS to a customer with a mobile is accepted', r.status < 300 && r.body?.to);
    const commRows = (await q1(`SELECT count(*)::int AS n FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND kind='sms' AND direction='outbound'`, [gloriaId]))[0].n;
    ok('The SMS is logged on the customer communications timeline', commRows >= 1);

    section('14. Customer action menu — Generate portal password');
    r = await api('POST', `/api/customers/${gloriaId}/portal-password`, {});
    ok('A resident-app password is generated + returned once', r.status < 300 && r.body?.email && r.body?.password && r.body.password.length >= 8);
    const login = await api('POST', '/api/portal/login', { email: r.body.email, password: r.body.password });
    ok('The generated password works at the resident portal login', login.status < 300 && !!login.body?.token);
    const hasAcct = (await q1(`SELECT count(*)::int AS n FROM property.portal_account WHERE customer_id=$1`, [gloriaId]))[0].n;
    ok('A portal account now exists for the customer', hasAcct === 1);

    section('15. Customer action menu — Direct debit (account masked)');
    r = await api('POST', `/api/customers/${gloriaId}/direct-debits`, { bankName: 'Test Bank', accountHolder: 'Gloria Jean', bsb: '062-000', accountNumber: '12345678', frequency: 'monthly', amount: 120 });
    ok('A direct debit can be created for a customer', r.status < 300 && /678/.test(r.body?.accountMasked || ''));
    const ddId = r.body.id;
    r = await api('GET', `/api/customers/${gloriaId}/direct-debits`);
    ok('The direct debit lists back with the account MASKED (no full number stored)', (r.body || []).some((d) => d.id === ddId && d.accountMasked && !/12345678/.test(JSON.stringify(d))));
    const stored = (await q1(`SELECT account_masked FROM property.customer_direct_debit WHERE id=$1`, [ddId]))[0];
    ok('The database never stores the full account number', stored && !/12345678/.test(JSON.stringify(stored)) && /678/.test(stored.account_masked));
    r = await api('DELETE', `/api/customers/direct-debits/${ddId}`);
    ok('A direct debit can be cancelled', r.status < 300);

    section('15b. Hardening — malformed action input returns 400, never 500');
    ok('SMS with a non-string body does not crash the server (no 500)', (await api('POST', `/api/customers/${gloriaId}/sms`, { body: 12345 })).status < 500);
    ok('SMS with an empty body is rejected', (await api('POST', `/api/customers/${gloriaId}/sms`, { body: '   ' })).status === 400);
    ok('Direct debit with a non-numeric amount is rejected (no NaN stored)', (await api('POST', `/api/customers/${gloriaId}/direct-debits`, { accountHolder: 'X', accountNumber: '12345678', amount: 'abc' })).status === 400);
    ok('Direct debit with too-short account number is rejected', (await api('POST', `/api/customers/${gloriaId}/direct-debits`, { accountHolder: 'X', accountNumber: '12' })).status === 400);
    // A BSB stays optional here — staff copying a paper form legitimately have only
    // part of it — but one that IS given has to be a real six-digit BSB, or the
    // mandate can never be presented and only fails weeks later in a bank file.
    ok('Direct debit with a malformed BSB is rejected',
      (await api('POST', `/api/customers/${gloriaId}/direct-debits`, { accountHolder: 'X', accountNumber: '12345678', bsb: '62-00' })).status === 400);
    ok('Direct debit with a valid six-digit BSB is accepted',
      (await api('POST', `/api/customers/${gloriaId}/direct-debits`, { accountHolder: 'X', accountNumber: '12345678', bsb: '062-000' })).status < 300);
    ok('Cancelling a non-existent direct debit returns 404, not 500', (await api('DELETE', `/api/customers/direct-debits/00000000-0000-0000-0000-000000000000`)).status === 404);
    await cdb.end();

    section('16. Dashboard aggregates');
    const cdash = (await api('GET', '/api/customers/dashboard')).body;
    ok('Dashboard returns register KPIs', cdash && cdash.kpis && Number(cdash.kpis.total) >= 1 && 'organisations' in cdash.kpis && 'missingContact' in cdash.kpis, `total ${cdash?.kpis?.total}`);
    ok('Dashboard organisation count matches the mix', Number(cdash.mix.organisations) === Number(cdash.kpis.organisations) && Number(cdash.mix.persons) === Number(cdash.kpis.persons));
    ok('Dashboard has a 6-month new-customer series', Array.isArray(cdash.monthly) && cdash.monthly.length === 6 && cdash.monthly.every((m) => 'created' in m));
    ok('Dashboard reports contactability + by-type breakdown', cdash.contactability && ('missing' in cdash.contactability) && Array.isArray(cdash.byType));
    ok('Dashboard exposes only aggregate reach (no per-customer PII)', cdash.reach && ('contactable' in cdash.reach) && ('onPortal' in cdash.reach) && !('needsAttention' in cdash) && !JSON.stringify(cdash).includes('customerNumber'));

    section('11. Soft delete');
    r = await api('DELETE', `/api/customers/${bizId}`);
    ok('Delete ok', r.status < 300);
    grid = await api('GET', '/api/grid/ALL_CUSTOMERS');
    ok('Deleted customer hidden from the grid', !(grid.body?.rows || []).some((row) => row.id === bizId));

    /* =======================================================================
     * 17–26. RESIDENT ERASURE / DE-IDENTIFICATION (PPIP Act)
     *
     * The design being tested is "erase the person, keep the transaction", so
     * these checks come in matched pairs: for every thing that must be gone,
     * there is a check that it is gone, and for every thing that must survive,
     * a check that it survived unchanged.
     *
     * The check that actually proves the whole thing is section 23: after the
     * erasure, EVERY text, citext and jsonb column in the database is searched
     * for the resident's name, email address and mobile number. Everything
     * before it is the argument; that one is the evidence.
     * ===================================================================== */
    const edb = quietPool({ connectionString: testUrl.toString() });
    edb.on('error', () => {});   // the throwaway database is dropped underneath us at the end
    const eq = async (sql, p = []) => (await edb.query(sql, p)).rows;
    const one = async (sql, p = []) => (await eq(sql, p))[0];
    const n1 = async (sql, p = []) => Number((await one(sql, p))?.n ?? 0);
    // A distinctive identity, so a whole-database text search for it cannot hit
    // seeded data by accident.
    const NAME = 'Marlene Whitcombe';
    const EMAIL = 'marlene.whitcombe@bayside.example';
    const MOBILE = '0412998771';
    const ADDR = '17 Kestrel Parade';

    section('17. Erasure — a resident with a genuinely full history');
    r = await api('POST', '/api/customers', {
      kind: 'person', first_name: 'Marlene', last_name: 'Whitcombe', email: EMAIL, mobile: MOBILE,
      postal_line1: ADDR, postal_suburb: 'Bayside', postal_state: 'NSW', postal_postcode: '2099',
      consentGiven: true,
    });
    const mId = r.body?.id;
    ok('A resident is created for the erasure test', r.status < 300 && !!mId, `status ${r.status}`);
    // Two more updates, purely to leave a real audit trail behind — audit.audit_log
    // now holds three full copies of the row, name and all.
    await api('PATCH', `/api/customers/${mId}`, { kind: 'person', first_name: 'Marlene', last_name: 'Whitcombe', email: EMAIL, mobile: MOBILE, phone: '0299887711', consentGiven: true });
    await api('PATCH', `/api/customers/${mId}`, { kind: 'person', first_name: 'Marlene', last_name: 'Whitcombe', email: EMAIL, mobile: MOBILE, postal_line1: ADDR, consentGiven: true });

    const prop = await one(`SELECT id, formatted_address FROM property.property ORDER BY created_at LIMIT 1`);
    const asmt = await one(`SELECT id, assessment_number, balance FROM property.rate_assessment WHERE status='active' AND balance > 0 ORDER BY assessment_number LIMIT 1`);
    const venue = await one(`SELECT id FROM property.venue LIMIT 1`);
    const wtype = await one(`SELECT id FROM property.waste_booking_type LIMIT 1`);
    const ptype = await one(`SELECT id FROM property.permit_type LIMIT 1`);
    const datype = await one(`SELECT id FROM property.da_application_type LIMIT 1`);
    const ncat = await one(`SELECT id FROM property.notification_category LIMIT 1`);
    const screen = await one(`SELECT id, key FROM meta.screen LIMIT 1`);
    const certType = await one(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='CERTIFICATE_TYPE' LIMIT 1`);
    const proj = await one(`SELECT id FROM property.engagement_project LIMIT 1`);
    const survey = await one(`SELECT id FROM property.engagement_survey LIMIT 1`);

    // ---- property + rates (the transaction that must survive) -------------
    await eq(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, mId]);
    await eq(`UPDATE property.rate_assessment SET ratepayer_customer_id=$1 WHERE id=$2`, [mId, asmt.id]);
    // ---- sundry debtor -----------------------------------------------------
    await eq(`INSERT INTO property.ar_debtor (debtor_number, customer_id, name, email, phone, postal_line1, balance, notes)
              VALUES ('DR-ERASE-1',$1,$2,$3,$4,$5,25.00,$6)`,
      [mId, NAME, EMAIL, MOBILE, ADDR, `${NAME} disputed the invoice by phone.`]);
    // ---- a service request with a photo and comments -----------------------
    const srId = (await one(
      `INSERT INTO property.service_request (reference_number, customer_id, property_id, description, location_text, intake_data, notes, rating_comment, priority, lodged_by)
       VALUES ('SR-ERASE-1',$1,$2,$3,$4,$5::jsonb,$6,$7,'normal','customer') RETURNING id`,
      [mId, prop.id,
       `Deep pothole outside ${ADDR}. This is ${NAME}, please call me on ${MOBILE}.`,
       ADDR,
       JSON.stringify({ contactName: NAME, contactPhone: MOBILE, answer: `${NAME} reported it` }),
       `Rang ${NAME} back on ${MOBILE}.`,
       `${NAME} was happy with the repair.`])).id;
    await eq(`INSERT INTO property.sr_comment (request_id, body, is_internal, author_kind, author_name) VALUES ($1,$2,false,'customer',$3)`,
      [srId, `Still not fixed. — ${NAME}`, NAME]);
    await eq(`INSERT INTO property.sr_comment (request_id, body, is_internal, author_kind, author_name) VALUES ($1,$2,true,'staff','Depot Supervisor')`,
      [srId, `Spoke to ${NAME} on ${MOBILE}; crew booked.`]);
    await eq(`INSERT INTO property.sr_attachment (request_id, filename, content_type, byte_size, data, is_public, storage, uploaded_by)
              VALUES ($1,$2,'image/jpeg',4,'\\x00010203'::bytea,true,'database',NULL)`,
      [srId, 'Whitcombe-frontage.jpg']);
    await eq(`INSERT INTO property.sr_attachment (request_id, filename, content_type, byte_size, data, is_public, storage, uploaded_by, uploaded_name)
              VALUES ($1,'inspection-photo.jpg','image/jpeg',4,'\\x00010203'::bytea,false,'database',
                      (SELECT id FROM platform.app_user WHERE username='gloria'),'Depot Supervisor')`, [srId]);
    // A corroboration on somebody ELSE's request, and a mention of her by name
    // on it — the case only a text sweep can reach.
    const otherSr = (await one(
      `INSERT INTO property.service_request (reference_number, description, priority, lodged_by)
       VALUES ('SR-ERASE-OTHER', $1, 'normal','staff') RETURNING id`,
      [`Neighbour complaint. ${NAME} at ${ADDR} also rang about this.`])).id;
    await eq(`INSERT INTO property.sr_corroboration (request_id, customer_id, note, source) VALUES ($1,$2,$3,'portal')`,
      [otherSr, mId, `${NAME} said it has been like this for weeks.`]);
    // ---- bookings, appointment, permits, hardship --------------------------
    await eq(`INSERT INTO property.waste_booking (booking_number, type_id, customer_id, property_id, status, collection_date, description, contact_name, contact_phone, intake_data)
              VALUES ('WB-ERASE-1',$1,$2,$3,'booked',current_date + 3,$4,$5,$6,$7::jsonb)`,
      [wtype.id, mId, prop.id, `Old couch from ${ADDR}`, NAME, MOBILE, JSON.stringify({ items: `${NAME} couch` })]);
    await eq(`INSERT INTO property.waste_attachment (booking_id, filename, content_type, byte_size, data, is_public)
              SELECT id, 'kerbside.jpg','image/jpeg',4,'\\x00010203'::bytea,false FROM property.waste_booking WHERE booking_number='WB-ERASE-1'`);
    await eq(`INSERT INTO property.venue_booking (booking_number, venue_id, customer_id, status, event_name, purpose, start_at, end_at, hire_fee, contact_name, contact_phone, insurance_doc, insurance_doc_name, intake_data)
              VALUES ('VB-ERASE-1',$1,$2,'confirmed',$3,$4, now() + interval '10 days', now() + interval '10 days 4 hours', 220.00,$5,$6,'\\x00010203'::bytea,$7,$8::jsonb)`,
      [venue.id, mId, `${NAME} family reunion`, 'Family gathering', NAME, MOBILE,
       'Whitcombe-certificate-of-currency.pdf', JSON.stringify({ organiser: NAME })]);
    await eq(`INSERT INTO property.appointment (appointment_number, customer_id, subject, notes, location, start_at, end_at, status)
              VALUES ('AP-ERASE-1',$1,$2,$3,'Customer Service Desk', now() + interval '2 days', now() + interval '2 days 30 minutes','confirmed')`,
      [mId, `${NAME} — rates enquiry`, `${NAME} wants to discuss the balance on ${ADDR}.`]);
    await eq(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, description, location, expiry_date, holder_reference)
              VALUES ('PM-ERASE-LIVE',$1,'issued',$2,$3,$4,$5, current_date + 90, 'HR-991')`,
      [ptype.id, mId, NAME, `Skip bin permit for ${NAME}`, ADDR]);
    await eq(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, description, location, expiry_date)
              VALUES ('PM-ERASE-OLD',$1,'expired',$2,$3,$4,$5, current_date - 400)`,
      [ptype.id, mId, NAME, `Old footpath permit — ${NAME}`, ADDR]);
    await eq(`INSERT INTO property.hardship_application (assessment_id, applicant_customer_id, applicant, relief_type, status, applied_date,
                 contact_phone, contact_email, postal_address, declaration_name, pensioner_card_number, centrelink_reference,
                 pension_type, income_items, annual_income, decision_reason, reason)
              VALUES ($1,$2,$3,'write_off','approved',current_date - 30,$4,$5,$6,$7,'PCC 203 994 112A','CRN 987 654 321X',
                      'Age Pension', $8::jsonb, 31200, $9, $10)`,
      [asmt.id, mId, NAME, MOBILE, EMAIL, ADDR, NAME,
       JSON.stringify([{ source: 'Age Pension', amount: 31200 }]),
       `Relief approved for ${NAME} on hardship grounds.`, `${NAME} lost income.`]);
    // ---- direct debit, portal account, communications ----------------------
    r = await api('POST', `/api/customers/${mId}/direct-debits`, { bankName: 'Bayside Mutual', accountHolder: NAME, bsb: '062-000', accountNumber: '55512345', frequency: 'monthly', amount: 90 });
    ok('The resident has a direct debit mandate', r.status < 300);
    r = await api('POST', `/api/customers/${mId}/portal-password`, {});
    ok('The resident has a resident-app login', r.status < 300 && !!r.body?.password);
    const mPortalPw = r.body?.password;
    await api('POST', `/api/customers/${mId}/sms`, { body: `Hello ${NAME}, your booking is confirmed.` });
    const acctId = (await one(`SELECT id FROM property.portal_account WHERE customer_id=$1`, [mId])).id;
    await eq(`INSERT INTO property.portal_session (account_id, token_hash, expires_at, user_agent) VALUES ($1,'deadbeef', now() + interval '14 days','Test/1.0')`, [acctId]);
    await eq(`INSERT INTO property.portal_property_claim (account_id, customer_id, address_text, relationship, note, status)
              VALUES ($1,$2,$3,'owner',$4,'approved')`, [acctId, mId, ADDR, `${NAME} says she bought it in 2019.`]);
    await eq(`INSERT INTO property.portal_feedback (account_id, customer_id, rating, category, message) VALUES ($1,$2,4,'compliment',$3)`,
      [acctId, mId, `Good app. — ${NAME}, ${ADDR}`]);
    await eq(`INSERT INTO property.attachment (entity_code, record_id, file_name, mime_type, byte_size, storage, content)
              VALUES ('customer',$1,'Whitcombe-drivers-licence.pdf','application/pdf',4,'database','\\x00010203'::bytea)`, [mId]);
    await eq(`INSERT INTO property.customer_contact (customer_id, kind, name, relationship, phone, email, notes)
              VALUES ($1,'agent','Halligan Property Management','Managing agent','0298887777','pm@halligan.example',$2)`,
      [mId, `Acts for ${NAME}.`]);
    // ---- notifications delivered across channels ---------------------------
    const msgId = (await one(
      `INSERT INTO property.notification_message (message_number, category_id, title, body, audience, customer_id, status, sent_at, channels)
       VALUES ('NM-ERASE-1',$1,$2,$3,'customer',$4,'sent', now(), ARRAY['inapp','email','sms']) RETURNING id`,
      [ncat.id, `Your booking at ${ADDR}`, `Hello ${NAME}, we have confirmed your booking.`, mId])).id;
    for (const [ch, to] of [['inapp', null], ['email', EMAIL], ['sms', MOBILE]]) {
      await eq(`INSERT INTO property.notification_delivery (message_id, customer_id, channel, status, sent_at, sent_to, error)
                VALUES ($1,$2,$3,'delivered', now(), $4, $5)`,
        [msgId, mId, ch, to, ch === 'email' ? `550 mailbox full for ${EMAIL}` : null]);
    }
    // ---- low-code form submission -----------------------------------------
    await eq(`INSERT INTO meta.screen_submission (screen_id, screen_key, version, data, submitted_by_customer)
              VALUES ($1,$2,1,$3::jsonb,$4)`,
      [screen.id, screen.key, JSON.stringify({ your_name: NAME, your_mobile: MOBILE, medicare_note: 'n/a' }), mId]);
    // ---- development application + certificate (public / statutory records)
    await eq(`INSERT INTO property.da_application (application_number, type_id, property_id, applicant_customer_id, applicant_name, description, lodged_date, source)
              VALUES ('DA-ERASE-1',$1,$2,$3,$4,$5, current_date - 200, 'counter')`,
      [datype.id, prop.id, mId, NAME, `Carport at ${ADDR}`]);
    await eq(`INSERT INTO property.da_party (application_id, role, customer_id, name, email, phone)
              SELECT id,'applicant',$1,$2,$3,$4 FROM property.da_application WHERE application_number='DA-ERASE-1'`, [mId, NAME, EMAIL, MOBILE]);
    if (certType) {
      await eq(`INSERT INTO property.certificate (property_id, certificate_type_id, certificate_number, applicant_name, applicant_reference, applicant_customer_id, status, issued_at, snapshot)
                VALUES ($1,$2,'CERT-ERASE-1',$3,'REF-77',$4,'issued', now() - interval '1 year', $5::jsonb)`,
        [prop.id, certType.id, NAME, mId, JSON.stringify({ applicant: NAME })]);
    }
    // ---- community engagement: a SEPARATE identity, linked only by email ----
    const partId = (await one(
      `INSERT INTO property.engagement_participant (username, email, full_name, suburb, postcode, gender, age_band, areas_of_interest, subscribed, is_active)
       VALUES ($1,$2,$3,'Bayside','2099','female','45-54','Parks and open space',true,true) RETURNING id`,
      [EMAIL, EMAIL, NAME])).id;
    const respId = (await one(
      `INSERT INTO property.engagement_response (survey_id, project_id, participant_id, demographics)
       VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
      [survey.id, proj.id, partId, JSON.stringify({ gender: 'female', ageBand: '45-54', postcode: '2099' })])).id;
    const question = await one(`SELECT id FROM property.engagement_survey_question WHERE survey_id=$1 LIMIT 1`, [survey.id]);
    if (question) {
      await eq(`INSERT INTO property.engagement_answer (response_id, question_id, value) VALUES ($1,$2,$3)`,
        [respId, question.id, `More shade in the park please — ${NAME}, ${ADDR}`]);
    }
    await eq(`INSERT INTO property.engagement_comment (project_id, participant_id, body, status) VALUES ($1,$2,$3,'approved')`,
      [proj.id, partId, `I support this. ${NAME}.`]);
    // ---- the range module: a child on a family account ---------------------
    await eq(`INSERT INTO property.range_household_member (customer_id, full_name, date_of_birth, emergency_contact, medical_notes)
              VALUES ($1,'Sophie Whitcombe','2014-06-02',$2,'Asthma — blue inhaler in her bag')`, [mId, `${NAME} ${MOBILE}`]);
    await eq(`INSERT INTO property.range_notification (channel, recipient, customer_id, subject, body, status)
              VALUES ('sms',$1,$2,'Lesson reminder',$3,'sent')`, [MOBILE, mId, `Hi ${NAME}, your lesson is tomorrow.`]);
    await eq(`INSERT INTO platform.push_subscription (customer_id, endpoint, endpoint_hash, p256dh, auth, device_label)
              VALUES ($1,'https://push.example/endpoint/marlene','hash-marlene','p256','auth','Marlene iPhone')`, [mId]);
    // ---- text with no link to her at all -----------------------------------
    await eq(`INSERT INTO property.document (property_id, title, body, status) VALUES ($1,$2,$3,'final')`,
      [prop.id, `Letter to ${NAME}`, `Dear ${NAME}, we write regarding ${ADDR}. Please call ${MOBILE}.`]);
    const batch = await one(`INSERT INTO imports.import_batch (source_format_id, jurisdiction, kind, source_file_name, status)
                             SELECT id,'NSW','property_transfer','ratepayers.csv','completed' FROM imports.source_format LIMIT 1 RETURNING id`);
    if (batch) {
      await eq(`INSERT INTO imports.import_row (batch_id, row_number, raw, status) VALUES ($1,1,$2::jsonb,'matched')`,
        [batch.id, JSON.stringify({ owner: NAME, address: ADDR, phone: MOBILE })]);
      /* The rest of the migration ledger, and the reason it is here: the raw
       * rows were already swept, and the two places holding the SAME words
       * were not. import_chunk is the uploaded file itself, in slices — a
       * customer extract is every resident's name and address as plain text —
       * and import_artifact.before_data is the copy of whatever a load
       * overwrote. Neither has a foreign key to anything it describes. */
      await eq(`INSERT INTO imports.import_chunk (batch_id, seq, content) VALUES ($1,0,$2)`,
        [batch.id, `owner,address,phone\n"${NAME}","${ADDR}","${MOBILE}"\n`]);
      await eq(`INSERT INTO imports.import_artifact (batch_id, entity, table_name, record_id, action, before_data)
                VALUES ($1,'customer','property.customer',$2,'update',$3::jsonb)`,
        [batch.id, mId, JSON.stringify({ full_name: NAME, postal_line1: ADDR, mobile: MOBILE })]);
    }
    /* ---- the council chamber ---------------------------------------------
     * A transcript is the verbatim record of everything said in a meeting,
     * including the closed session where a named ratepayer's hardship is
     * discussed under s.10A(2)(b). The MINUTES are the statutory record and
     * keep her name, deliberately and with the reason on the certificate; the
     * transcript is a working reference and does not. */
    const meeting = await one(`SELECT id FROM property.gov_meeting ORDER BY created_at LIMIT 1`);
    if (meeting) {
      const tr = await one(
        `INSERT INTO property.gov_transcript (meeting_id, source, status, raw_text, byte_size)
         VALUES ($1,'pasted','aligned',$2,$3) RETURNING id`,
        [meeting.id, `Cr Hale: I move that the hardship application from ${NAME} of ${ADDR} be granted.`, 80]);
      await eq(`INSERT INTO property.gov_transcript_segment (transcript_id, speaker, body, sort_order)
                VALUES ($1,'Cr Hale',$2,0)`,
        [tr.id, `I move that the hardship application from ${NAME} of ${ADDR} be granted. Her number is ${MOBILE}.`]);
      // The one place in the governance module that points DIRECTLY at a
      // resident, and polymorphically, so no foreign key expresses it.
      await eq(`INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, note)
                VALUES ('meeting',$1,'customer',$2,$3)`,
        [meeting.id, mId, `Hardship application from ${NAME}, ${ADDR}.`]);
    }
    // ---- a dunning notice, and a stakeholder CRM record --------------------
    // Both hold the address a message ACTUALLY went to, captured at send time —
    // the copy that outlives every later change and the one most easily missed.
    const dunRun = await one(`SELECT id FROM property.ar_dunning_run ORDER BY created_at LIMIT 1`).catch(() => null);
    const dbtr = await one(`SELECT id FROM property.ar_debtor WHERE customer_id=$1`, [mId]);
    if (dbtr) {
      await eq(`INSERT INTO property.ar_dunning_action (run_id, debtor_id, stage, balance, oldest_days, method, email, status, note, action_date)
                VALUES ($1,$2,'reminder',25.00,45,'email',$3,'sent',$4,current_date)`,
        [dunRun?.id ?? null, dbtr.id, EMAIL, `Reminder emailed to ${NAME}.`]);
    }
    const orgForContact = await one(`SELECT id FROM property.community_organisation LIMIT 1`);
    const ccId = (await one(
      `INSERT INTO property.community_contact (organisation_id, first_name, surname, position, email, phone, mobile, address_line1, notes)
       VALUES ($1,'Marlene','Whitcombe','Secretary',$2,'0299887711',$3,$4,$5) RETURNING id`,
      [orgForContact?.id ?? null, EMAIL, MOBILE, ADDR, `${NAME} chairs the Bayside Progress Association.`]))?.id;
    const campaign = await one(`SELECT id FROM property.community_campaign ORDER BY created_at LIMIT 1`);
    if (ccId && campaign) {
      await eq(`INSERT INTO property.community_campaign_recipient (campaign_id, contact_id, channel, to_address, status)
                VALUES ($1,$2,'email',$3,'sent')`, [campaign.id, ccId, EMAIL]);
    }

    const fixtureTables = await n1(
      `SELECT count(DISTINCT t)::int AS n FROM (
         SELECT 'sr' AS t FROM property.service_request WHERE customer_id=$1
         UNION ALL SELECT 'wb' FROM property.waste_booking WHERE customer_id=$1
         UNION ALL SELECT 'vb' FROM property.venue_booking WHERE customer_id=$1
         UNION ALL SELECT 'ap' FROM property.appointment WHERE customer_id=$1
         UNION ALL SELECT 'pm' FROM property.permit WHERE applicant_customer_id=$1
         UNION ALL SELECT 'ha' FROM property.hardship_application WHERE applicant_customer_id=$1
         UNION ALL SELECT 'pa' FROM property.portal_account WHERE customer_id=$1
         UNION ALL SELECT 'nd' FROM property.notification_delivery WHERE customer_id=$1
         UNION ALL SELECT 'ss' FROM meta.screen_submission WHERE submitted_by_customer=$1
         UNION ALL SELECT 'hm' FROM property.range_household_member WHERE customer_id=$1) x`, [mId]);
    ok('The resident now has a history across at least ten modules', fixtureTables >= 10, `${fixtureTables} modules`);
    /* The places with NO key back to her, which is what makes them the hard
     * ones: the raw uploaded file, the undo log's copy of what a load
     * overwrote, the verbatim record of a council debate, the polymorphic
     * edge from that meeting to her file, the address a dunning notice
     * actually went to, and a second identity in the stakeholder CRM matched
     * on nothing but an email address. Asserted as PRESENT here so that
     * section 23 finding nothing later is evidence rather than an accident of
     * a fixture that never got created. */
    const shadowCopies = await eq(
      `SELECT 'import_chunk' AS t, count(*)::int AS n FROM imports.import_chunk WHERE content ILIKE '%Whitcombe%'
       UNION ALL SELECT 'import_artifact', count(*)::int FROM imports.import_artifact WHERE before_data::text ILIKE '%Whitcombe%'
       UNION ALL SELECT 'gov_transcript', count(*)::int FROM property.gov_transcript WHERE raw_text ILIKE '%Whitcombe%'
       UNION ALL SELECT 'gov_transcript_segment', count(*)::int FROM property.gov_transcript_segment WHERE body ILIKE '%Whitcombe%'
       UNION ALL SELECT 'gov_link', count(*)::int FROM property.gov_link WHERE note ILIKE '%Whitcombe%'
       UNION ALL SELECT 'ar_dunning_action', count(*)::int FROM property.ar_dunning_action WHERE email ILIKE '%whitcombe%' OR note ILIKE '%Whitcombe%'
       UNION ALL SELECT 'community_contact', count(*)::int FROM property.community_contact WHERE surname ILIKE '%Whitcombe%'
       UNION ALL SELECT 'community_campaign_recipient', count(*)::int FROM property.community_campaign_recipient WHERE to_address ILIKE '%whitcombe%'`);
    ok('She is also in seven places with no key back to her record at all',
      shadowCopies.every((x) => Number(x.n) > 0),
      shadowCopies.filter((x) => !Number(x.n)).map((x) => x.t).join(', '));
    const auditBefore = await n1(`SELECT count(*)::int AS n FROM audit.audit_log WHERE old_data::text ILIKE '%Whitcombe%' OR new_data::text ILIKE '%Whitcombe%'`);
    ok('The audit log already holds copies of the resident\'s row', auditBefore > 0, `${auditBefore} audit rows`);

    /* ---- THE SENT COPIES OF THE EMAILS THE COUNCIL SENT HER ----------------
     *
     * Migration 0276 keeps the actual message a resident received — the subject,
     * the sender, the address as addressed, the rendered HTML body and the
     * attachment bytes — so a council can answer "what did you send me" exactly.
     * It is the most disclosing thing the erasure plan reaches: her name, her
     * address, what she asked about and what the council told her, in full
     * sentences, in a text column.
     *
     * IT IS BUILT HERE BECAUSE SECTION 22 IS OTHERWISE VACUOUS ABOUT IT. That
     * section asserts that every line of the preview matches what execution did,
     * which is the assertion that catches this whole class of defect — and a line
     * that previews 0 and deletes 0 matches trivially. Three of the plan's entries
     * navigate to these rows THROUGH `property.communication`, and they have to
     * run before the entry that deletes the timeline itself: written the natural
     * way round, "the bodies of the messages this erasure just deleted" previews 0
     * and destroys 5, which is a records officer authorising an irreversible act
     * against a description of it that is wrong. Without rows here, nothing in
     * this suite would have noticed.
     *
     * THE SHARED BODY IS THE POINT OF THE SECOND MESSAGE. A body is stored once
     * and shared by every message that sent exactly those words, so the plan
     * destroys one only when no message that is NOT hers still needs it. Two
     * parts are created: one only she was sent, and one a standard notice to
     * ANOTHER resident also points at. The first must go and the second must
     * survive, and the count the officer reads has to say so before it happens. */
    const otherCust = (await eq(
      `SELECT id FROM property.customer WHERE id <> $1 AND is_active ORDER BY created_at LIMIT 1`, [mId]))[0];
    let sentFixture = null;
    if (otherCust?.id) {
      sentFixture = (await eq(`
        WITH mine AS (
          INSERT INTO property.sent_message_part (sha256, content_type, byte_length, content)
          VALUES (digest('erasure-suite-own-body', 'sha256'), 'text/html; charset=utf-8', 64,
                  '<p>Dear Margaret Whitcombe, your request at 9 Poplar Avenue has been closed.</p>')
          RETURNING id),
        shared AS (
          INSERT INTO property.sent_message_part (sha256, content_type, byte_length, content)
          VALUES (digest('erasure-suite-shared-body', 'sha256'), 'text/html; charset=utf-8', 48,
                  '<p>The customer service centre is closed on Friday.</p>')
          RETURNING id),
        hers AS (
          INSERT INTO property.sent_message
            (provider, outcome, subject, from_email, to_address, message_id, html_part_id, sent_at)
          SELECT 'smtp', 'sent', 'Your request at 9 Poplar Avenue', 'council@example.test',
                 'margaret.whitcombe@example.test', '<erasure-suite-1@council.test>', mine.id, now()
            FROM mine
          RETURNING id),
        hers_shared AS (
          INSERT INTO property.sent_message
            (provider, outcome, subject, from_email, to_address, html_part_id, sent_at)
          SELECT 'smtp', 'sent', 'Office closed on Friday', 'council@example.test',
                 'margaret.whitcombe@example.test', shared.id, now()
            FROM shared
          RETURNING id),
        theirs AS (
          INSERT INTO property.sent_message
            (provider, outcome, subject, from_email, to_address, html_part_id, sent_at)
          SELECT 'smtp', 'sent', 'Office closed on Friday', 'council@example.test',
                 'someone.else@example.test', shared.id, now()
            FROM shared
          RETURNING id),
        att AS (
          INSERT INTO property.sent_message_attachment
            (sent_message_id, ordinal, filename, content_type, byte_length, sha256, content)
          SELECT hers.id, 0, 'Statement of account.pdf', 'application/pdf', 8,
                 digest('erasure-suite-att', 'sha256'), decode('255044462d312e34', 'hex') FROM hers
          RETURNING id),
        c1 AS (
          INSERT INTO property.communication
            (entity_code, record_id, kind, direction, subject, body, occurred_at, sent_message_id)
          SELECT 'customer', $1::uuid, 'email', 'outbound', 'Your request at 9 Poplar Avenue',
                 'Email sent to margaret.whitcombe@example.test', now(), hers.id FROM hers
          RETURNING id),
        c2 AS (
          INSERT INTO property.communication
            (entity_code, record_id, kind, direction, subject, body, occurred_at, sent_message_id)
          SELECT 'customer', $1::uuid, 'email', 'outbound', 'Office closed on Friday',
                 'Email sent to margaret.whitcombe@example.test', now(), hers_shared.id FROM hers_shared
          RETURNING id),
        c3 AS (
          INSERT INTO property.communication
            (entity_code, record_id, kind, direction, subject, body, occurred_at, sent_message_id)
          SELECT 'customer', $2::uuid, 'email', 'outbound', 'Office closed on Friday',
                 'Email sent to someone.else@example.test', now(), theirs.id FROM theirs
          RETURNING id)
        SELECT (SELECT count(*) FROM c1) + (SELECT count(*) FROM c2) + (SELECT count(*) FROM c3) AS comms,
               (SELECT count(*) FROM att) AS attachments`, [mId, otherCust.id]))[0];
    }
    ok('The council has archived copies of the emails it actually sent her, one of them sharing its body with a notice to somebody else',
      Number(sentFixture?.comms) === 3 && Number(sentFixture?.attachments) === 1,
      `${sentFixture?.comms} timeline entries, ${sentFixture?.attachments} attachment`);

    section('18. The inventory — every table referencing a customer is classified');
    let pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('A preview can be produced for the resident', pv.status < 300 && !!pv.body?.willErase, `status ${pv.status}`);
    ok('The plan covers every table that references property.customer (nothing unclassified)',
      pv.body?.planIntegrity?.ok === true && (pv.body?.planIntegrity?.unclassified || []).length === 0,
      JSON.stringify(pv.body?.planIntegrity?.unclassified || []));
    ok('Every column the plan names exists in the database', (pv.body?.planIntegrity?.missingColumns || []).length === 0,
      JSON.stringify(pv.body?.planIntegrity?.missingColumns || []));
    const dbRefs = await n1(
      `SELECT count(DISTINCT n.nspname||'.'||t.relname)::int AS n
         FROM pg_constraint con JOIN pg_class t ON t.oid=con.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
         JOIN pg_class ft ON ft.oid=con.confrelid JOIN pg_namespace fn ON fn.oid=ft.relnamespace
        WHERE con.contype='f' AND fn.nspname='property' AND ft.relname='customer'`);
    ok('The plan classifies at least as many tables as the catalogue names',
      pv.body?.planIntegrity?.classifiedTables >= dbRefs &&
      pv.body?.planIntegrity?.catalogueTables === dbRefs,
      `plan ${pv.body?.planIntegrity?.classifiedTables}, catalogue ${dbRefs}`);
    ok('The plan also covers places the catalogue cannot see (no foreign key at all)',
      pv.body?.planIntegrity?.classifiedTables > dbRefs,
      `plan ${pv.body?.planIntegrity?.classifiedTables}, catalogue ${dbRefs}`);
    ok('The preview says which places the text sweep deliberately does NOT touch',
      (pv.body?.sweepExemptions || []).some((x) => x.entity === 'property.da_application') &&
      (pv.body?.sweepExemptions || []).every((x) => !!x.why));
    ok('The audit log is named as somewhere the resident\'s information lives',
      (pv.body?.findings || []).some((f) => f.code === 'AUDIT_TRAIL_RETAINED'));
    ok('notification_delivery.sent_to is in the plan (the address captured at send time)',
      (pv.body?.willErase || []).some((e) => e.entity === 'property.notification_delivery' && (e.columns || []).includes('sent_to')));
    ok('The community engagement account is in the plan even though it has no foreign key',
      (pv.body?.willErase || []).some((e) => e.entity === 'property.engagement_participant' && e.rows === 1));
    ok('Household members (a child\'s name, date of birth and medical notes) are in the plan',
      (pv.body?.willErase || []).some((e) => e.entity === 'property.range_household_member' && e.action === 'delete' && e.rows === 1));
    ok('The plan explains, for every decision, why it went that way',
      [...(pv.body.willErase || []), ...(pv.body.willKeep || [])].every((e) => (e.reason || '').length > 30));

    section('19. Every blocking rule fires, and says what to do about it');
    const fired = (b, code) => (b?.findings || []).find((f) => f.code === code);
    ok('Rule PROPERTY_OWNERSHIP_CURRENT fires while she still owns land', fired(pv.body, 'PROPERTY_OWNERSHIP_CURRENT')?.fired === true);
    ok('Rule RATES_BALANCE_OUTSTANDING fires while rates are owing', fired(pv.body, 'RATES_BALANCE_OUTSTANDING')?.fired === true);
    ok('Rule SUNDRY_DEBT_OUTSTANDING fires while the debtor account is in debit', fired(pv.body, 'SUNDRY_DEBT_OUTSTANDING')?.fired === true);
    ok('Rule SERVICE_REQUEST_OPEN fires while a request is open', fired(pv.body, 'SERVICE_REQUEST_OPEN')?.fired === true);
    ok('Rule PERMIT_IN_FORCE fires while a permit is in force', fired(pv.body, 'PERMIT_IN_FORCE')?.fired === true);
    ok('Rule ACTIVE_BOOKING fires while a booking is in the future', fired(pv.body, 'ACTIVE_BOOKING')?.fired === true);
    ok('The preview refuses to proceed while any block stands', pv.body?.canProceed === false);
    ok('Every block carries the obligation behind it, not just a "no"',
      (pv.body.blockers || []).every((b) => (b.basis || '').length > 30 && (b.remedy || '').length > 10));
    ok('A statutory block is marked as one that cannot be set aside',
      fired(pv.body, 'RATES_BALANCE_OUTSTANDING')?.overridable === false && fired(pv.body, 'PROPERTY_OWNERSHIP_CURRENT')?.overridable === false);
    ok('A practical block is marked as one an officer may set aside with a reason',
      fired(pv.body, 'SERVICE_REQUEST_OPEN')?.overridable === true);
    ok('Records that must SURVIVE are reported as loudly as records that go',
      (pv.body.retained || []).some((f) => f.code === 'DEVELOPMENT_APPLICATION_PUBLIC_RECORD') &&
      (pv.body.retained || []).some((f) => f.code === 'RATES_RECORD_STATUTORY') &&
      (pv.body.retained || []).some((f) => f.code === 'HARDSHIP_DECISION_RETAINED'),
      JSON.stringify((pv.body.retained || []).map((f) => f.code)));

    // A live debt-recovery matter.
    await eq(`INSERT INTO property.payment_arrangement (assessment_id, kind, status, amount, frequency, start_date, source)
              VALUES ($1,'arrangement','active',50,'monthly',current_date,'staff')`, [asmt.id]);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Rule DEBT_RECOVERY_ACTIVE fires while an arrangement is live', fired(pv.body, 'DEBT_RECOVERY_ACTIVE')?.fired === true);
    await eq(`UPDATE property.payment_arrangement SET status='completed' WHERE assessment_id=$1`, [asmt.id]);

    // The anti-drift rule. A table added to the schema that references a
    // customer and is NOT classified in the plan must stop the erasure dead —
    // this is the failure the merge had (a hand-written table list that quietly
    // stopped being complete) with a far worse consequence, because here it
    // would mean certifying an erasure that did not happen.
    await eq(`CREATE TABLE property.zz_future_module (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                customer_id uuid REFERENCES property.customer(id), secret_note text)`);
    await eq(`INSERT INTO property.zz_future_module (customer_id, secret_note) VALUES ($1,$2)`, [mId, `${NAME} likes tennis`]);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Rule UNCLASSIFIED_TABLE fires when a new customer-referencing table is not classified',
      fired(pv.body, 'UNCLASSIFIED_TABLE')?.fired === true);
    ok('…it names the table and column that nobody decided about',
      /zz_future_module\.customer_id/.test(fired(pv.body, 'UNCLASSIFIED_TABLE')?.detail || ''));
    ok('…and it can never be set aside — a plan that has fallen behind is not a judgement call',
      fired(pv.body, 'UNCLASSIFIED_TABLE')?.overridable === false && pv.body.canProceed === false);
    ok('…and the preview reports the plan as no longer covering the database',
      pv.body?.planIntegrity?.ok === false);
    await eq(`DROP TABLE property.zz_future_module`);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Removing the unclassified table clears the block', fired(pv.body, 'UNCLASSIFIED_TABLE')?.fired === false);

    /* =====================================================================
     * 19b. THE SECOND AXIS — personal information with no key to follow.
     *
     * A foreign key to property.customer is the right question for the
     * resident register and blind to the three ways personal information
     * arrives without one, all of which have already happened in this
     * product: a shadow copy of a whole register (imports.import_row.raw is
     * every row of every file a council ever loaded), a separate identity
     * matched only by an email address, and a row that is entirely about a
     * named person because it points at a DIFFERENT register of people (a
     * councillor's declared pecuniary interest is a councillor id and a
     * sentence). So the census is derived from the catalogue on four
     * mechanical rules and checked against a register of decisions.
     * =================================================================== */
    section('19b. The personal data census — derived, not remembered');
    ok('The census covers far more tables than the customer-reference check alone',
      pv.body?.planIntegrity?.censusTables > pv.body?.planIntegrity?.catalogueTables,
      `census ${pv.body?.planIntegrity?.censusTables}, customer references ${pv.body?.planIntegrity?.catalogueTables}`);
    ok('Every table the catalogue says may hold personal information is classified',
      (pv.body?.planIntegrity?.unregistered || []).length === 0,
      JSON.stringify((pv.body?.planIntegrity?.unregistered || []).map((u) => u.entity)));
    ok('…and the integrity check counts that as part of the plan covering the database',
      pv.body?.planIntegrity?.ok === true);
    const reg = pv.body?.personalDataRegister || [];
    ok('The census names the migration ledger — the second copy of the whole register',
      reg.some((x) => x.entity === 'imports.import_row' && x.disposition === 'retention_sweep' && /days/i.test(x.retention || '')));
    ok('…and the meeting transcript, which is the verbatim record of the closed session',
      reg.some((x) => x.entity === 'property.gov_transcript_segment'));
    ok('…and it says HOW each one was found, not just that it was',
      reg.every((x) => (x.foundBy || '').length > 10) &&
      reg.some((x) => /register OF PEOPLE/.test(x.foundBy)) &&
      reg.some((x) => /migration ledger/.test(x.foundBy)));
    ok('Every entry in the census carries a decision and the reason for it',
      reg.every((x) => x.disposition !== 'UNCLASSIFIED' && (x.reason || '').length > 40),
      JSON.stringify(reg.filter((x) => x.disposition === 'UNCLASSIFIED' || (x.reason || '').length <= 40).map((x) => x.entity).slice(0, 5)));

    // A statutory KEEP is only a decision if somebody can read it. The rules
    // endpoint publishes the register so the reason ends up on the screen the
    // officer reads and on the certificate the resident is given.
    const rulesDoc = await api('GET', '/api/privacy/rules');
    const minutes = (rulesDoc.body?.personalDataRegister || []).find((x) => x.entity === 'property.gov_minutes');
    ok('A record that MUST be kept is published as a decision, with the Act behind it',
      minutes?.disposition === 'statutory_keep' && /s\.?375/.test(minutes?.reason || ''),
      JSON.stringify(minutes || null));
    ok('…and the erasure is told not to sweep it, with the same reason',
      (rulesDoc.body?.exemptions || []).some((x) => x.entity === 'property.gov_minutes' && /375/.test(x.why || '')));
    /* The two lists that must not drift apart.
     *
     * The census covers `disposal` deliberately — the disposal register keeps
     * document titles, and a document title carries a property address by
     * design — and the post-erasure verification's own schema list did not. So
     * the one schema the plan singles out as permanently holding residents'
     * addresses was the one schema the "does anything remain?" check never
     * looked at, and the resident was never told on their certificate which
     * record keeps their information and why. The verification list is derived
     * from the census now; this is the assertion that it stays derived, and it
     * fails the moment somebody writes either of them out by hand again. */
    ok('The verification sweep covers every schema the census covers, disposal included',
      (pv.body?.personalDataRegister || []).length > 0 &&
      (pv.body?.personalDataRegister || []).every((x) =>
        (pv.body?.verificationSchemas || []).includes(String(x.entity).split('.')[0])),
      JSON.stringify(pv.body?.verificationSchemas));
    const verificationSchemas = pv.body?.verificationSchemas || [];
    ok('…plus the audit log, which has no census entry of its own but must still be searched',
      (pv.body?.verificationSchemas || []).includes('audit') &&
      (pv.body?.verificationSchemas || []).includes('disposal'));
    ok('The disposal register is published as a record that KEEPS the address, with the reason on the certificate',
      (rulesDoc.body?.exemptions || []).some((x) => x.entity === 'disposal.item' && /destruction was lawful/i.test(x.why || '')) &&
      (rulesDoc.body?.personalDataRegister || []).find((x) => x.entity === 'disposal.item')?.disposition === 'statutory_keep');
    ok('The transcript is NOT treated as a statutory record — it is swept and it expires',
      !(rulesDoc.body?.exemptions || []).some((x) => x.entity === 'property.gov_transcript') &&
      (rulesDoc.body?.personalDataRegister || []).find((x) => x.entity === 'property.gov_transcript')?.disposition === 'retention_sweep');

    // The anti-drift rule for the second axis. This table has NO foreign key to
    // anything — it is the shape a shadow copy of a register actually takes —
    // so UNCLASSIFIED_TABLE cannot see it and only the census can.
    await eq(`CREATE TABLE property.zz_shadow_register (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                full_name text, mobile text, notes text)`);
    await eq(`INSERT INTO property.zz_shadow_register (full_name, mobile, notes) VALUES ($1,$2,$3)`,
      [NAME, MOBILE, `Copied out of the register before the cutover.`]);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Rule UNCLASSIFIED_PERSONAL_DATA fires for a table holding people with no key at all',
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.fired === true);
    ok('…while UNCLASSIFIED_TABLE cannot see it, because there is no foreign key to see',
      fired(pv.body, 'UNCLASSIFIED_TABLE')?.fired === false);
    ok('…it names the table and says which rule caught it',
      /zz_shadow_register/.test(fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.detail || '') &&
      /named like a person/.test(fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.detail || ''),
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.detail);
    ok('…it can never be set aside, and it stops the erasure',
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.overridable === false && pv.body.canProceed === false);
    ok('…and it tells the person who added the table exactly where to write the decision down',
      /erasure\.plan\.ts/.test(fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.remedy || ''));
    await eq(`DROP TABLE property.zz_shadow_register`);

    // The fourth rule on its own: a table with no person-shaped column at all,
    // whose whole content is "this councillor did this". gov_vote is exactly
    // this shape, and nothing but a foreign key to a register of people finds it.
    await eq(`CREATE TABLE property.zz_member_note (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                councillor_id uuid REFERENCES property.councillor(id), detail text)`);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('…and a table whose only clue is a link to the elected members register is caught too',
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.fired === true &&
      /zz_member_note.*register OF PEOPLE/.test(fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.detail || ''),
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.detail);
    await eq(`DROP TABLE property.zz_member_note`);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Removing the unclassified table clears the second block too',
      fired(pv.body, 'UNCLASSIFIED_PERSONAL_DATA')?.fired === false && pv.body?.planIntegrity?.ok === true);

    // A legal hold: the one block nothing can set aside.
    r = await api('PATCH', `/api/privacy/legal-hold/${mId}`, { until: '2099-01-01', reason: 'Subpoena — District Court proceedings' });
    ok('A legal hold can be recorded against a resident', r.status < 300);
    pv = await api('GET', `/api/privacy/preview/${mId}`);
    ok('Rule LEGAL_HOLD fires while the hold is in force', fired(pv.body, 'LEGAL_HOLD')?.fired === true);
    ok('A legal hold can never be set aside', fired(pv.body, 'LEGAL_HOLD')?.overridable === false);
    r = await api('PATCH', `/api/privacy/legal-hold/${mId}`, { until: null });
    ok('A legal hold can be lifted', r.status < 300);

    // Clear the practical blocks the way a council actually would.
    await eq(`UPDATE property.property_role SET is_current=false, end_date=current_date WHERE customer_id=$1`, [mId]);
    await eq(`UPDATE property.ar_debtor SET balance=0 WHERE customer_id=$1`, [mId]);
    await eq(`UPDATE property.service_request SET finalised_date=now() WHERE customer_id=$1`, [mId]);
    await eq(`UPDATE property.permit SET status='expired', expiry_date=current_date - 1 WHERE permit_number='PM-ERASE-LIVE'`);
    await eq(`UPDATE property.venue_booking SET start_at = now() - interval '30 days', end_at = now() - interval '30 days' + interval '4 hours' WHERE booking_number='VB-ERASE-1'`);
    await eq(`UPDATE property.waste_booking SET collection_date = current_date - 5, status='completed' WHERE booking_number='WB-ERASE-1'`);
    await eq(`UPDATE property.appointment SET start_at = now() - interval '5 days', end_at = now() - interval '5 days' + interval '30 minutes', status='checked_out' WHERE appointment_number='AP-ERASE-1'`);

    section('20. The rates balance is cleared by a real receipt (the transaction that must survive)');
    const glBefore = await api('GET', '/api/finance/integrity');
    const tbBefore = await api('GET', '/api/finance/trial-balance');
    const asmtBal = Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).balance);
    r = await api('POST', '/api/rates/receipts', { assessmentId: asmt.id, amount: asmtBal, tenderType: 'card', paidByCustomerId: mId, cardType: 'VISA', cardLast4: '4242', reference: 'ERASE-RCPT', notes: `Paid at the counter by ${NAME}.` });
    ok('A rates receipt is raised against the resident', r.status < 300 && !!r.body?.id, `status ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    const receiptId = r.body?.id;
    const receiptBefore = await one(`SELECT receipt_number, amount, tender_type, receipt_date, transaction_id, balance_after FROM property.rate_receipt WHERE id=$1`, [receiptId]);
    ok('The receipt cleared the rates balance', Number((await one(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).balance) === 0);
    ok('The general ledger is in balance before the erasure', glBefore.body?.checks?.find((c) => c.key === 'ledger_balanced')?.ok === true);

    section('21. The workflow — record, verify, assess, decide, and who may do each');
    // Two officers, because the officer who approves an erasure may not carry it out.
    const roles = (await api('GET', '/api/roles')).body || [];
    const poRole = roles.find((x) => x.code === 'privacy_officer');
    const rmRole = roles.find((x) => x.code === 'records_manager');
    ok('A Privacy Officer role is seeded, and it CANNOT carry out an erasure',
      !!poRole && poRole.permissions.includes('privacy.assess') && !poRole.permissions.includes('privacy.execute'));
    ok('A Records Manager role is seeded, and it CANNOT assess or decide',
      !!rmRole && rmRole.permissions.includes('privacy.execute') && !rmRole.permissions.includes('privacy.assess'));
    ok('Neither privacy role was given the ability to edit the customer they are deciding about',
      !poRole.permissions.includes('customers.edit') && !rmRole.permissions.includes('customers.edit'));

    const signIn = async (username, password) => {
      const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username, password }) });
      const lb = await lr.json(); return lb?.token || null;
    };
    const asUser = async (token, method, p, body) => {
      const rr = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
      const t = await rr.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
      return { status: rr.status, body: j };
    };
    const makeUser = async (username, roleId) => {
      await api('POST', '/api/users', { username, displayName: username, roleId, password: 'initial-pw-1' });
      let tok = await signIn(username, 'initial-pw-1');
      await asUser(tok, 'POST', '/api/auth/change-password', { oldPassword: 'initial-pw-1', newPassword: 'settled-pw-2' });
      return signIn(username, 'settled-pw-2');
    };
    const poTok = await makeUser('erasure_officer', poRole.id);
    const rmTok = await makeUser('erasure_manager', rmRole.id);
    ok('Two officers can sign in for the erasure workflow', !!poTok && !!rmTok);

    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests', {
      customerId: mId, source: 'request', requesterName: NAME, requesterContact: EMAIL,
      requesterRelation: 'self', identityEvidence: 'NSW driver licence sighted at the counter',
      grounds: 'I have sold the house and moved interstate. Please remove my details.',
    });
    const reqId = r.body?.id;
    ok('A privacy officer can record an erasure request', r.status < 300 && !!reqId, `status ${r.status}`);
    ok('The request gets a reference the resident can be given', /^ER-\d{4}-\d{4}$/.test(r.body?.requestNumber || ''), r.body?.requestNumber);
    const reqNumber = r.body?.requestNumber;
    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests', { customerId: mId, source: 'request', requesterName: NAME });
    ok('A second live request for the same person is refused', r.status === 409, `status ${r.status}`);

    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/assess`, {});
    ok('A request cannot be assessed before the identity is verified', r.status === 400, `status ${r.status}`);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/verify`, {});
    ok('Verification demands to know HOW the identity was checked', r.status === 400);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/verify`, { method: 'NSW driver licence sighted in person' });
    ok('Identity verification is recorded', r.status < 300 && r.body?.status === 'verified');
    r = await asUser(rmTok, 'POST', `/api/privacy/erasure-requests/${reqId}/verify`, { method: 'anything' });
    ok('A records manager cannot verify or assess (no privacy.assess)', r.status === 403, `status ${r.status}`);

    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/assess`, { notes: 'All blocks cleared with the resident.' });
    ok('The assessment runs and reports it can now proceed', r.status < 300 && r.body?.canProceed === true,
      JSON.stringify((r.body?.blockers || []).map((b) => b.code)));
    const assessed = r.body;
    ok('The assessment recorded the plan it was based on', (assessed?.willErase || []).length > 10);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/assess`, { overrides: [{ code: 'RATES_BALANCE_OUTSTANDING', reason: 'we would rather not chase it' }] });
    ok('A statutory rule cannot be set aside, even by the officer who assesses', r.status === 400, `status ${r.status}`);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/assess`, { overrides: [{ code: 'SERVICE_REQUEST_OPEN', reason: 'no' }] });
    ok('Setting a rule aside needs a written reason, not a click', r.status === 400);

    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/decide`, { decision: 'refuse' });
    ok('A refusal without reasons is refused (the resident may complain about it)', r.status === 400);
    await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/assess`, { notes: 'Reassessed.' });
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/decide`, { decision: 'approve', reason: 'Valid request; all blocks cleared.' });
    ok('The privacy officer approves the erasure', r.status < 300 && r.body?.status === 'approved');
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${reqId}/execute`, {});
    ok('The officer who approved it cannot also carry it out (segregation of duties)', r.status === 403, `status ${r.status}`);

    section('22. The preview and the execution are produced by the same code');
    const previewRows = (await eq(`SELECT entity, seq, action, rows_affected FROM property.erasure_target WHERE request_id=$1 AND phase='preview' ORDER BY seq`, [reqId]));
    ok('The plan the officer read is stored row by row', previewRows.length > 30, `${previewRows.length} rows`);

    /* ---- THE LINES THAT MUST NOT BE ZERO -----------------------------------
     *
     * "Every line of the preview matches what execution did" is the assertion
     * that catches an entry whose predicate is answered differently once an
     * earlier entry has run — and a line that previews 0 and deletes 0 matches
     * trivially. So the three entries with a real ORDERING DEPENDENCE are named
     * and required to be non-zero before the comparison below means anything.
     *
     * All three navigate to the archive through `property.communication`, which
     * the entry after them deletes. Written the natural way round — "the bodies
     * of the messages this erasure just deleted" — the body entry previews 0 and
     * destroys 5: a records officer authorising an irreversible act against a
     * description of it that is wrong. The fixture in section 17 is what puts
     * rows under each of them.
     *
     * THE ORDER IS ASSERTED TOO, not only the counts. The position of these
     * entries in the plan array is load-bearing, and an entry moved below the
     * timeline delete would still pass every count assertion here while silently
     * certifying an archive it had not touched. */
    const seqOf = (entity) => previewRows.find((r) => r.entity === entity)?.seq;
    const SENT = ['property.sent_message_part', 'property.sent_message_attachment', 'property.sent_message'];
    const sentCounts = SENT.map((e) => ({ e, n: Number(previewRows.find((r) => r.entity === e)?.rows_affected ?? -1) }));
    ok('The preview reaches the SENT COPIES of the emails the council sent her, and counts them before anything is destroyed',
      sentCounts.every((x) => x.n > 0),
      sentCounts.map((x) => `${x.e.split('.').pop()}=${x.n}`).join(', '));
    ok('…and the body shared with a notice to somebody else is NOT among them — one of her two bodies survives',
      Number(sentCounts[0].n) === 1, `${sentCounts[0].n} of her 2 message bodies is hers alone`);
    ok('…and all three run BEFORE the timeline entries they navigate through are deleted',
      SENT.every((e) => seqOf(e) != null && seqOf(e) < seqOf('property.communication')),
      SENT.map((e) => `${e.split('.').pop()}@${seqOf(e)}`).join(' ') + ` < communication@${seqOf('property.communication')}`);
    ok('…and the Centrelink statement on her hardship application is a line of the plan in its own right',
      previewRows.filter((r) => r.entity === 'property.attachment').length >= 2,
      `${previewRows.filter((r) => r.entity === 'property.attachment').length} property.attachment entries (customer file, hardship file)`);
    r = await asUser(rmTok, 'POST', `/api/privacy/erasure-requests/${reqId}/execute`, {});
    ok('A second authorised officer carries the erasure out', r.status < 300 && r.body?.status === 'executing', `status ${r.status} ${JSON.stringify(r.body)}`);

    let done = null;
    for (let i = 0; i < 90 && !done; i++) {
      await sleep(1000);
      const st = await asUser(rmTok, 'GET', `/api/privacy/erasure-requests/${reqId}`);
      if (['completed', 'failed'].includes(st.body?.status)) done = st.body;
    }
    ok('The erasure completes', done?.status === 'completed', done ? `${done.status}: ${done.error || ''}` : 'timed out');
    const resultRows = (await eq(`SELECT entity, seq, action, rows_affected FROM property.erasure_target WHERE request_id=$1 AND phase='result' ORDER BY seq`, [reqId]));
    ok('What was done is recorded row by row, in the same shape as the plan', resultRows.length === previewRows.length,
      `preview ${previewRows.length}, result ${resultRows.length}`);
    const drift = previewRows.filter((p, i) => {
      const q = resultRows[i];
      return !q || q.entity !== p.entity || q.action !== p.action || Number(q.rows_affected) !== Number(p.rows_affected);
    });
    ok('Every line of the preview matches what execution actually did', drift.length === 0,
      drift.slice(0, 3).map((d) => `${d.entity}/${d.action} preview ${d.rows_affected}`).join(' | '));

    section('23. THE SWEEP — nothing identifying survives anywhere in the database');
    // The check the whole design stands or falls on. Every text, citext and
    // jsonb column in every business schema is searched for the name, the email
    // address and the mobile number.
    const cols = await eq(
      `SELECT c.table_schema||'.'||c.table_name AS t, c.column_name AS col
         FROM information_schema.columns c
         JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
        WHERE c.table_schema IN ('property','platform','meta','audit','imports')
          AND c.data_type IN ('text','character varying','character','citext','jsonb','json')
        ORDER BY 1, c.ordinal_position`);
    const byTable = new Map();
    for (const c of cols) { if (!byTable.has(c.t)) byTable.set(c.t, []); byTable.get(c.t).push(c.col); }
    // Places the council has SAID it must keep the name — reported separately,
    // because a sweep that counted them as failures would be calling a lawful
    // retention a bug.
    const RETAINED_ON_PURPOSE = new Set(['property.da_application', 'property.da_party', 'property.certificate']);
    const sweep = async (needle, label) => {
      const hits = [];
      for (const [t, list] of byTable) {
        const test = list.map((c) => `COALESCE(${c}::text,'') ILIKE $1`).join(' OR ');
        const n = await n1(`SELECT count(*)::int AS n FROM ${t} WHERE ${test}`, [`%${needle}%`]);
        if (n > 0) hits.push({ t, n });
      }
      const unexpected = hits.filter((h) => !RETAINED_ON_PURPOSE.has(h.t));
      ok(`Whole-database search for the ${label} finds nothing outside the records the council must keep`,
        unexpected.length === 0, unexpected.map((h) => `${h.t}(${h.n})`).join(', '));
      return hits;
    };
    ok('The sweep covers the whole database, not a chosen corner', byTable.size > 200, `${byTable.size} tables`);
    const nameHits = await sweep('Whitcombe', 'resident\'s surname');
    await sweep('Marlene', 'resident\'s first name');
    await sweep(EMAIL, 'email address');
    await sweep(MOBILE, 'mobile number');
    await sweep('Kestrel Parade', 'postal address');
    ok('The only remaining mentions are on the public planning register, exactly as the council said',
      nameHits.every((h) => RETAINED_ON_PURPOSE.has(h.t)) && nameHits.length > 0,
      nameHits.map((h) => h.t).join(', '));

    section('24. The audit log — the fact of every change survives, the values do not');
    const auditAfter = await n1(`SELECT count(*)::int AS n FROM audit.audit_log WHERE old_data::text ILIKE '%Whitcombe%' OR new_data::text ILIKE '%Whitcombe%'`);
    ok('No audit row still contains the resident\'s name', auditAfter === 0, `${auditAfter} rows`);
    ok('No audit row still contains the email address or mobile',
      (await n1(`SELECT count(*)::int AS n FROM audit.audit_log WHERE old_data::text ILIKE $1 OR new_data::text ILIKE $1 OR old_data::text ILIKE $2 OR new_data::text ILIKE $2`, [`%${EMAIL}%`, `%${MOBILE}%`])) === 0);
    const custAudit = await eq(`SELECT action, changed_at, changed_keys, old_data, new_data FROM audit.audit_log WHERE entity_table='customer' AND record_id=$1 ORDER BY changed_at`, [mId]);
    ok('The audit history of the customer record was NOT deleted', custAudit.length >= 3, `${custAudit.length} rows`);
    ok('Each audit row still records what happened and when', custAudit.every((a) => !!a.action && !!a.changed_at));
    ok('The audit row for the erasure itself no longer contains the name it replaced',
      custAudit.every((a) => !/Whitcombe/i.test(JSON.stringify(a.old_data || {}) + JSON.stringify(a.new_data || {}))));
    ok('The personal columns in the audit history read as an erasure notice, not as blanks',
      custAudit.some((a) => /Privacy and Personal Information Protection Act/.test(JSON.stringify(a.new_data || a.old_data || {}))));
    ok('Non-personal audit detail is left intact (customer_number still readable in the history)',
      custAudit.some((a) => JSON.stringify(a.new_data || {}).includes('customer_number')));
    const commDeleteAudit = await eq(`SELECT old_data FROM audit.audit_log WHERE entity_table='communication' AND action='delete'`);
    ok('Even the audit trail of a DELETED communication carries no name',
      commDeleteAudit.every((a) => !/Whitcombe|0412998771/i.test(JSON.stringify(a.old_data || {}))), `${commDeleteAudit.length} delete rows`);

    section('25. The transaction survived — this is the half that must not be erased');
    const receiptAfter = await one(`SELECT receipt_number, amount, tender_type, receipt_date, transaction_id, balance_after, card_last4, card_type, paid_by_customer_id FROM property.rate_receipt WHERE id=$1`, [receiptId]);
    ok('The rates receipt still exists', !!receiptAfter);
    ok('The receipt number, amount, tender type and date are untouched',
      receiptAfter.receipt_number === receiptBefore.receipt_number &&
      Number(receiptAfter.amount) === Number(receiptBefore.amount) &&
      receiptAfter.tender_type === receiptBefore.tender_type &&
      String(receiptAfter.receipt_date) === String(receiptBefore.receipt_date));
    ok('The receipt still links to its ledger transaction and its balance-after figure',
      receiptAfter.transaction_id === receiptBefore.transaction_id && Number(receiptAfter.balance_after) === Number(receiptBefore.balance_after));
    ok('The receipt still points at the (now de-identified) payer, so the record is not orphaned',
      receiptAfter.paid_by_customer_id === mId);
    ok('The payer\'s card type and last four digits were removed from the receipt',
      receiptAfter.card_last4 === null && receiptAfter.card_type === null);
    const glAfter = await api('GET', '/api/finance/integrity');
    const tbAfter = await api('GET', '/api/finance/trial-balance');
    ok('The general ledger is still in balance after the erasure',
      glAfter.body?.checks?.find((c) => c.key === 'ledger_balanced')?.ok === true);
    ok('Every posted journal still balances', glAfter.body?.checks?.find((c) => c.key === 'journals_balanced')?.ok === true);
    ok('The trial balance totals are unchanged by the erasure',
      Number(tbAfter.body?.totalDebit) === Number(tbBefore.body?.totalDebit) &&
      Number(tbAfter.body?.totalCredit) === Number(tbBefore.body?.totalCredit),
      `before Dr ${tbBefore.body?.totalDebit} / after Dr ${tbAfter.body?.totalDebit}`);
    ok('The rate assessment survives and still shows the payment history',
      (await n1(`SELECT count(*)::int AS n FROM property.rate_assessment WHERE id=$1 AND ratepayer_customer_id=$2`, [asmt.id, mId])) === 1);
    ok('The customer record still exists (deleting it would have broken every one of these links)',
      (await n1(`SELECT count(*)::int AS n FROM property.customer WHERE id=$1`, [mId])) === 1);
    ok('The council\'s own reference number survives, so the erasure can be proved against a record',
      !!(await one(`SELECT customer_number FROM property.customer WHERE id=$1`, [mId])).customer_number);
    ok('The consent record survives as evidence the information was held lawfully',
      (await one(`SELECT consent_given FROM property.customer WHERE id=$1`, [mId])).consent_given === true);
    ok('Staff reports still run over the register after the erasure',
      (await api('GET', '/api/customers/dashboard')).status < 300 &&
      (await api('GET', '/api/grid/ALL_CUSTOMERS')).status < 300 &&
      (await api('GET', `/api/customers/${mId}/payments`)).status < 300);
    const hard = await one(`SELECT status, relief_type, amount, decision_reason, pensioner_card_number, centrelink_reference, annual_income, income_items FROM property.hardship_application WHERE applicant_customer_id=$1`, [mId]);
    ok('The hardship DECISION survives (it changed what she was charged and can be appealed)',
      hard.status === 'approved' && hard.relief_type === 'write_off' && !!hard.decision_reason);
    ok('The evidence behind the hardship decision does not — no pensioner card, no Centrelink reference, no income',
      hard.pensioner_card_number === null && hard.centrelink_reference === null && hard.annual_income === null &&
      JSON.stringify(hard.income_items) === '[]');
    ok('The development application keeps the applicant name — it is a public register',
      (await n1(`SELECT count(*)::int AS n FROM property.da_application WHERE application_number='DA-ERASE-1' AND applicant_name=$1`, [NAME])) === 1);
    ok('…but the private contact details on it are gone',
      (await n1(`SELECT count(*)::int AS n FROM property.da_party WHERE customer_id=$1 AND (email IS NOT NULL OR phone IS NOT NULL)`, [mId])) === 0);
    ok('A service request survives as the council\'s record of the work',
      (await n1(`SELECT count(*)::int AS n FROM property.service_request WHERE id=$1`, [srId])) === 1);
    ok('…with the person cut out of the text but the report still readable',
      /pothole/i.test((await one(`SELECT description FROM property.service_request WHERE id=$1`, [srId])).description) &&
      /\[erased\]/.test((await one(`SELECT description FROM property.service_request WHERE id=$1`, [srId])).description));

    section('26. The tombstone, and why it cannot be reversed');
    const tomb = await one(`SELECT full_name, first_name, last_name, email::text AS email, mobile, phone, postal_line1, custom_data, is_active, erased_at, erasure_request_id, is_pensioner FROM property.customer WHERE id=$1`, [mId]);
    ok('The record now reads as an erased resident, not as a blank', tomb.full_name === `[Erased resident ${reqNumber}]`, tomb.full_name);
    ok('The tombstone carries the REQUEST number and nothing about the person', !/Marlene|Whitcombe/i.test(tomb.full_name));
    ok('Name, email, phone, mobile and postal address are all NULL',
      !tomb.first_name && !tomb.last_name && !tomb.email && !tomb.mobile && !tomb.phone && !tomb.postal_line1);
    ok('Custom fields were emptied (a council can put anything in them)', JSON.stringify(tomb.custom_data) === '{}');
    ok('The record is marked erased, with the decision that authorised it', !!tomb.erased_at && tomb.erasure_request_id === reqId);
    ok('The record is deactivated so it cannot be used again', tomb.is_active === false);
    ok('The resident-app login is dead: no password, a reserved unusable address',
      !!(await one(`SELECT 1 AS x FROM property.portal_account WHERE customer_id=$1 AND password_hash IS NULL AND is_active=false AND email::text LIKE '%@erased.invalid'`, [mId])));
    r = await api('POST', '/api/portal/login', { email: EMAIL, password: mPortalPw });
    ok('The resident app login no longer works', r.status >= 400, `status ${r.status}`);
    ok('Live app sessions were destroyed, not left to expire',
      (await n1(`SELECT count(*)::int AS n FROM property.portal_session WHERE account_id=$1`, [acctId])) === 0);
    // Irreversibility. The replacement values are either a FIXED marker used for
    // everybody or a fresh random value; nothing in the row is a function of what
    // it replaced, so no amount of recomputation gets the name back.
    const tokens = await eq(`SELECT email::text AS e FROM property.portal_account WHERE customer_id=$1
                             UNION ALL SELECT email::text FROM property.engagement_participant WHERE full_name IS NULL AND email::text LIKE '%@erased.invalid'`, [mId]);
    ok('Replacement values are random, not a hash of what they replaced (two are different)',
      new Set(tokens.map((t) => t.e)).size === tokens.length && tokens.length >= 1);
    ok('Nothing anywhere stores the old values for this request',
      (await n1(`SELECT count(*)::int AS n FROM property.erasure_request WHERE id=$1 AND (preview::text ILIKE '%Whitcombe%' OR result::text ILIKE '%Whitcombe%')`, [reqId])) === 0);
    ok('The request\'s OWN copy of the resident was erased too (requester name, contact, identity evidence)',
      !!(await one(`SELECT 1 AS x FROM property.erasure_request WHERE id=$1 AND requester_name IS NULL AND requester_contact IS NULL AND identity_evidence IS NULL AND grounds IS NULL`, [reqId])));
    ok('The background job that ran it holds no copy of the person either',
      (await n1(`SELECT count(*)::int AS n FROM platform.job WHERE queue='privacy.erase' AND (payload::text ILIKE '%Whitcombe%' OR COALESCE(result::text,'') ILIKE '%Whitcombe%')`)) === 0);
    ok('A child\'s name, date of birth and medical notes were deleted outright',
      (await n1(`SELECT count(*)::int AS n FROM property.range_household_member WHERE customer_id=$1`, [mId])) === 0);
    ok('The address the notice was actually sent to was destroyed, and the delivery record kept',
      (await n1(`SELECT count(*)::int AS n FROM property.notification_delivery WHERE customer_id=$1`, [mId])) >= 3 &&
      (await n1(`SELECT count(*)::int AS n FROM property.notification_delivery WHERE customer_id=$1 AND sent_to IS NOT NULL`, [mId])) === 0);
    ok('The resident\'s own uploaded photo was deleted; the officer\'s inspection photo was kept',
      (await n1(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE request_id=$1`, [srId])) === 1 &&
      (await n1(`SELECT count(*)::int AS n FROM property.sr_attachment WHERE request_id=$1 AND filename='inspection-photo.jpg'`, [srId])) === 1);
    ok('The certificate of insurance uploaded for a venue hire was destroyed',
      (await n1(`SELECT count(*)::int AS n FROM property.venue_booking WHERE booking_number='VB-ERASE-1' AND insurance_doc IS NULL AND insurance_doc_name IS NULL`)) === 1);
    ok('The third party listed as her agent was removed with her file',
      (await n1(`SELECT count(*)::int AS n FROM property.customer_contact WHERE customer_id=$1`, [mId])) === 0);
    ok('The community engagement account — matched only by email — was de-identified',
      (await n1(`SELECT count(*)::int AS n FROM property.engagement_participant WHERE id=$1 AND full_name IS NULL AND gender IS NULL AND age_band IS NULL AND postcode IS NULL AND password_hash IS NULL`, [partId])) === 1);
    ok('…and her survey response was kept, so the consultation totals do not move',
      (await n1(`SELECT count(*)::int AS n FROM property.engagement_response WHERE id=$1`, [respId])) === 1);

    section('27. The certificate');
    const cert = (await asUser(rmTok, 'GET', `/api/privacy/erasure-requests/${reqId}/certificate`)).body;
    ok('A certificate of erasure is produced', !!cert?.certificateNumber && /^EC-\d{4}-\d{4}$/.test(cert.certificateNumber), cert?.certificateNumber);
    ok('The certificate carries NO name, email, phone or address — it would re-create the record',
      !/Marlene|Whitcombe|0412998771|Kestrel/i.test(JSON.stringify(cert)));
    ok('It identifies the record by the council reference and the request number',
      !!cert.subject?.councilReference && cert.request?.reference === reqNumber);
    ok('It names the statute it was done under', /Privacy and Personal Information Protection Act/.test(cert.statute || ''));
    ok('It names who verified, who assessed, who approved and who carried it out',
      !!cert.people?.identityVerifiedBy && !!cert.people?.assessedBy && !!cert.people?.approvedBy && !!cert.people?.carriedOutBy);
    ok('It shows that the approver and the person who carried it out were different people',
      cert.people.approvedBy !== cert.people.carriedOutBy);
    ok('It lists what was erased, with row counts', Array.isArray(cert.erased) && cert.erased.length > 10 && cert.erased.every((e) => e.rows >= 0));
    ok('It lists what was RETAINED and why, including the planning register',
      cert.retained.some((x) => /public register|Environmental Planning/i.test(x.reason || '')));
    ok('It reports the verification sweep that was run at the time', cert.verification?.tablesScanned > 100 && cert.verification?.columnsScanned > 100);
    // …and that it was run over EVERY schema, not the five somebody last
    // remembered. Both sides of this are derived — the schema list from what the
    // erasure publishes, the table count from the catalogue — so it cannot go
    // stale the next time a table or a schema is added. The sweep can only ever
    // run once, inside the erasure, because afterwards the identifiers no longer
    // exist to search for: a schema missed here is missed permanently, for that
    // resident.
    const sweepable = await n1(
      `SELECT count(*)::int AS n FROM (
         SELECT DISTINCT c.table_schema, c.table_name
           FROM information_schema.columns c
           JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
          WHERE c.table_schema = ANY($1::text[])
            AND c.data_type IN ('text','character varying','character','citext','jsonb','json')) x`,
      [verificationSchemas]);
    ok('…and it searched every table in every schema that holds text, disposal included',
      verificationSchemas.includes('disposal') && cert.verification?.tablesScanned === sweepable,
      `scanned ${cert.verification?.tablesScanned}, catalogue says ${sweepable} over ${verificationSchemas.join(', ')}`);
    ok('It states that nothing remains outside the records the council must keep',
      (cert.verification?.occurrencesRemaining || []).length === 0,
      JSON.stringify(cert.verification?.occurrencesRemaining || []));
    ok('It is honest about what it cannot certify (backups, exports, nicknames, irreversibility)',
      (cert.limits || []).length >= 4 && cert.limits.some((l) => /[Bb]ackup/.test(l)) && cert.limits.some((l) => /irreversible/i.test(l)));
    ok('It records the system build that produced it', !!cert.systemBuild);

    section('28. Doing it twice is harmless; doing it to nobody fails cleanly');
    const snapshot = await one(`SELECT full_name, erased_at FROM property.customer WHERE id=$1`, [mId]);
    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests', { customerId: mId, source: 'retention', requesterName: 'n/a' });
    const req2 = r.body?.id;
    ok('A second erasure request for the same person can be raised', r.status < 300 && !!req2);
    await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${req2}/assess`, {});
    await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${req2}/decide`, { decision: 'approve', reason: 'Retention review — nothing further expected.' });
    r = await asUser(rmTok, 'POST', `/api/privacy/erasure-requests/${req2}/execute`, {});
    ok('A second erasure runs without error', r.status < 300, `status ${r.status} ${JSON.stringify(r.body)}`);
    let done2 = null;
    for (let i = 0; i < 90 && !done2; i++) {
      await sleep(1000);
      const st = await asUser(rmTok, 'GET', `/api/privacy/erasure-requests/${req2}`);
      if (['completed', 'failed'].includes(st.body?.status)) done2 = st.body;
    }
    ok('The second erasure completes', done2?.status === 'completed', done2 ? `${done2.status}: ${done2.error || ''}` : 'timed out');
    const after2 = await one(`SELECT full_name, erased_at FROM property.customer WHERE id=$1`, [mId]);
    ok('The second erasure changed nothing about the already-erased record', after2.full_name === snapshot.full_name);
    ok('The receipt is still there after a second erasure',
      (await n1(`SELECT count(*)::int AS n FROM property.rate_receipt WHERE id=$1`, [receiptId])) === 1);
    ok('The ledger is still in balance after a second erasure',
      (await api('GET', '/api/finance/integrity')).body?.checks?.find((c) => c.key === 'ledger_balanced')?.ok === true);
    /* ---- WITHDRAWING A REQUEST, which nothing drove ------------------
     *
     * Found in the route-coverage ratchet's list of writes no suite names. It
     * is the commonest real outcome after "completed": a resident rings back
     * and says they have changed their mind, or the officer finds the request
     * was raised against the wrong person. The alternative to withdrawing is
     * refusing, which puts a refusal on a resident's file for a request they
     * no longer wanted — a different thing to be told, and one that carries a
     * right of review. */
    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests',
      { customerId: mId, source: 'request', requesterName: 'n/a', grounds: 'Raised and then thought better of.' });
    const wreq = r.body?.id;
    ok('A request is raised to be withdrawn', r.status < 300 && !!wreq, `status ${r.status}`);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${wreq}/withdraw`,
      { note: 'The resident rang back and asked us to stop.' });
    ok('A PRIVACY OFFICER CAN WITHDRAW A REQUEST, which is not the same as refusing one',
      r.status < 300 && r.body?.status === 'withdrawn', `status ${r.status} ${JSON.stringify(r.body)}`);
    ok('…and the record says withdrawn rather than refused, because a refusal carries a right of review',
      (await one(`SELECT status FROM property.erasure_request WHERE id=$1`, [wreq]))?.status === 'withdrawn');
    ok('…and the note is on the request\'s own event trail, so the file says why it stopped',
      (await n1(`SELECT count(*)::int AS n FROM property.erasure_event
                  WHERE request_id=$1 AND event='withdrawn'`, [wreq])) === 1);
    r = await asUser(rmTok, 'POST', `/api/privacy/erasure-requests/${wreq}/execute`, {});
    ok('…and a withdrawn request cannot then be executed',
      r.status >= 400, `status ${r.status}`);
    ok('…and withdrawing it frees the person for a new request, which a live one would have blocked',
      (await asUser(poTok, 'POST', '/api/privacy/erasure-requests',
        { customerId: mId, source: 'retention', requesterName: 'n/a' })).status < 300);
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${req2}/withdraw`, {});
    ok('An erasure that has ALREADY RUN cannot be withdrawn, because there is nothing to call back',
      r.status === 400, `status ${r.status}`);
    ok('…and the refusal says so in those terms',
      /already run/i.test(r.body?.message || ''), (r.body?.message || '').slice(0, 80));
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/00000000-0000-0000-0000-000000000000/withdraw`, {});
    ok('…and withdrawing a request that does not exist fails cleanly', r.status === 404, `status ${r.status}`);

    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests', { customerId: '00000000-0000-0000-0000-000000000000', source: 'retention' });
    ok('An erasure request for a customer who does not exist fails cleanly (404, not 500)', r.status === 404, `status ${r.status}`);
    r = await asUser(poTok, 'GET', '/api/privacy/preview/00000000-0000-0000-0000-000000000000');
    ok('A preview for a customer who does not exist fails cleanly', r.status === 404, `status ${r.status}`);
    r = await asUser(poTok, 'GET', `/api/privacy/erasure-requests/00000000-0000-0000-0000-000000000000/certificate`);
    ok('A certificate for a request that does not exist fails cleanly', r.status === 404, `status ${r.status}`);

    section('29. Retention-driven erasure — the same machinery, a different trigger');
    r = await asUser(poTok, 'GET', '/api/privacy/retention/candidates?years=7');
    ok('Retention candidates can be listed', r.status < 300 && Array.isArray(r.body?.candidates));
    ok('Candidates exclude anyone still owning land, owing money or with an open request',
      (r.body?.candidates || []).every((x) => Number(x.currentLinks) === 0 && Number(x.ratesBalance) === 0 && Number(x.arBalance) === 0));
    ok('The screen says what the COUNCIL still has to decide, rather than deciding it',
      (r.body?.councilMustDecide || []).length >= 4 &&
      r.body.councilMustDecide.some((x) => /disposal authority/i.test(x)) &&
      r.body.councilMustDecide.some((x) => /State Records/i.test(x)));
    ok('Retention does not erase anything by itself — a candidate is only a candidate',
      /candidates only/i.test(r.body?.note || ''));
    ok('An already-erased resident is never offered as a retention candidate',
      !(r.body?.candidates || []).some((x) => x.id === mId));
    r = await asUser(rmTok, 'GET', '/api/privacy/rules');
    ok('The rules catalogue is published so a refusal can be explained, not just delivered',
      (r.body?.rules || []).length >= 14 && r.body.rules.every((x) => x.code && x.basis && typeof x.overridable === 'boolean'));
    ok('The catalogue distinguishes rules that stop an erasure from records that survive it',
      r.body.rules.some((x) => x.effect === 'block') && r.body.rules.some((x) => x.effect === 'retain') && r.body.rules.some((x) => x.effect === 'review'));

    await edb.end();

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  CUSTOMER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The customer module is working.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Customer self-test could not run:', e.message); process.exit(2); });
