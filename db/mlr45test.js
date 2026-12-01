#!/usr/bin/env node
/* =============================================================================
 * Build 45: electronic signatures, form analytics and processing, mail-out
 * approval, newsletters and deliverability, and more than one identity
 * provider (FRM-05, FRM-07, MKT-02, MKT-04, MKT-05, NF08 and NF09).
 *
 * A throwaway database and the API started on it, with stand-ins for every
 * outside service: an SMTP sink that keeps each message; one HTTP stand-in
 * that plays DocuSign, Adobe Acrobat Sign, Microsoft Graph (the bounce
 * mailbox) and an OpenID Connect provider; a DNS server on UDP for the domain
 * check; and a SAML identity provider whose responses are signed here.
 *
 *  1. The source.
 *  2. Signatures: a hire agreement signed by the hirer in the app and the
 *     officer in My Workspace, filed on the booking; a one-person email link;
 *     declining; DocuSign and Adobe Acrobat Sign.
 *  3. Forms: a signature field, events, drafts, analytics, stages and SLAs.
 *  4. Mail-outs: approval with the two-person rule, blocks, preview, tests,
 *     scheduling, tracking, one-click unsubscribe, preferences, webhooks,
 *     the bounce mailbox, suppression, the domain check and engagement.
 *  5. Identity providers: a second OIDC provider and a SAML provider, found
 *     from an email address, with their own group to role mappings.
 *  6. Privacy.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr45';
const PORT = 5571, STUB_PORT = 5572, DNS_PORT = 5573;
const BASE = `http://127.0.0.1:${PORT}`;
const STUB = `http://127.0.0.1:${STUB_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr45-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, type: r.headers.get('content-type') || '', headers: r.headers };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const STROKES = { method: 'drawn', strokes: [[[20, 80], [60, 40], [100, 90], [140, 30], [200, 85]], [[220, 60], [300, 62]]], width: 320, height: 120, agree: true };
const unfold = (m) => m.replace(/=\r?\n/g, '').replace(/=3D/g, '=');

/* ---- 1. THE SOURCE ------------------------------------------------------- */
section('1. The source');
const mig = read('db/migrations/0507_signing_forms_marketing_idp_45.sql');
const sign = read('apps/api/src/signing/signing.service.ts');
const signPng = read('apps/api/src/signing/signature-png.ts');
const insight = read('apps/api/src/lowcode/form-insight.service.ts');
const mkt = read('apps/api/src/community/marketing.service.ts');
const deliv = read('apps/api/src/community/campaign-delivery.service.ts');
const idpSvc = read('apps/api/src/identity/identity-providers.service.ts');
const webFiles = ['Signing45.tsx', 'SignaturePad.tsx', 'FormInsights45.tsx', 'Marketing45.tsx', 'IdentityProviders45.tsx'].map((f) => read(`apps/web/src/${f}`));
const mob = read('apps/mobile/src/screens/SigningScreen.tsx') + read('apps/mobile/src/components/SignaturePad.tsx');
const mobForm = read('apps/mobile/src/lowcode/DynamicForm.tsx');
const docs = ['MODULE-COVERAGE.md', 'WHATS-NEW.md', 'SYSTEM-STATUS.md', 'docs/manuals/signatures-and-mail-outs.md'].map((f) => { try { return read(f); } catch { return ''; } });
ok('The migration only adds: no DROP TABLE, DROP COLUMN, TRUNCATE or DELETE FROM', !/DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM/i.test(mig));
ok('Signatures are captured here by default; DocuSign and Adobe only when chosen', /provider\s+text NOT NULL DEFAULT 'native'/.test(mig) && /docusign/.test(sign) && /adobe/i.test(sign));
ok('Tracking and approval arrive off; once approval is on, nobody approves their own mail-out unless the council says so', /tracking_enabled boolean NOT NULL DEFAULT false/.test(mig) && /approval_required boolean NOT NULL DEFAULT false/.test(mig) && /two_person_rule boolean NOT NULL DEFAULT true/.test(mig));
ok('Each signature is hashed into a chain over the document, and the picture is drawn by the server from the strokes', /chain\(prev/.test(sign) && /strokesToPng/.test(signPng) && /sha256/.test(signPng));
ok('A signature is never kept in a form draft, and analytics never hold an answer', /never kept in a draft/.test(insight) && /No answers are kept here/.test(mig));
ok('Every outside call goes through the outbound gate', /outboundGateFor\(council, 'signing'/.test(sign) && /this\.email\.send\(/.test(mkt) && /this\.email\.send\(/.test(deliv));
ok('One-click unsubscribe headers are on every mail-out (RFC 8058)', /List-Unsubscribe-Post/.test(deliv) && /List-Unsubscribe=One-Click/.test(deliv));
ok('Home realm discovery tries the domain, then the last provider, then the policy', /why: 'domain'/.test(idpSvc) && /last_provider/.test(idpSvc) && /mode: 'choose'/.test(idpSvc));
ok('The staff screens use the shared grid, drawer and tabs', webFiles.some((w) => /DataGrid/.test(w)) && webFiles.some((w) => /<Drawer/.test(w)) && webFiles.some((w) => /ScreenTabs/.test(w)));
ok('The resident app signs documents and saves council forms for later', /SignaturePad/.test(mob) && /PanResponder/.test(mob) && /saveFormDraft/.test(mobForm) && /formEvents/.test(mobForm));
ok('…and both runtimes know the signature field, so it is drawn rather than skipped', [read('apps/mobile/src/lowcode/rules.ts'), read('apps/web/src/DynamicForm.tsx'), read('apps/api/src/lowcode/lowcode.rules.ts')].every((t) => /FIELD_TYPES = \[[^\]]*'signature'/.test(t)) && /signature: /.test(read('apps/mobile/src/lowcode/registry.tsx')));
ok('MODULE-COVERAGE, WHATS-NEW, SYSTEM-STATUS and the manual describe build 45', docs.every((d) => /signature/i.test(d)) && /crm-2026-11-45/.test(docs[0]) && /crm-2026-11-45/.test(docs[2]));
ok('No long dashes in the new screens, manual or migration', ![...webFiles, mob, mig, docs[3]].some((t) => /[–—]/.test(t)));

/* ---- Stand-ins ----------------------------------------------------------- */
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
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, messages, server })));
}

/* One HTTP stand-in for DocuSign, Adobe, Microsoft Graph and an OIDC provider. */
const b64u = (b) => Buffer.from(b).toString('base64url');
const oidcKey = (() => { const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); return { privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid: 'k45', use: 'sig', alg: 'RS256' } }; })();
const OIDC_ISS = `${STUB}/oidc`;
const stub = { seen: [], envelopes: new Map(), agreements: new Map(), graphInbox: [], graphPatched: [], pending: new Map(), claims: {} };
const signedPdf = Buffer.from('%PDF-1.4\n% signed through the provider\n%%EOF\n');
function idToken(nonce) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: OIDC_ISS, sub: 'contractor-sub-1', aud: 'idp45-client', iat: now, nbf: now, exp: now + 300, nonce, email: 'cora@contractor.example', email_verified: true, name: 'Cora Contractor', ...stub.claims };
  const input = `${b64u(JSON.stringify({ alg: 'RS256', kid: 'k45', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}`;
  return `${input}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(input), oidcKey.privateKey))}`;
}
const stubSrv = http.createServer((rq, rs) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    const raw = Buffer.concat(chunks); const u = new URL(rq.url, STUB);
    let body = null; try { body = JSON.parse(raw.toString('utf8')); } catch {}
    stub.seen.push({ method: rq.method, path: u.pathname, auth: rq.headers.authorization || '', body, size: raw.length });
    const json = (o, code = 200) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(o)); };
    const pdf = () => { rs.writeHead(200, { 'Content-Type': 'application/pdf' }); rs.end(signedPdf); };
    const p = u.pathname;
    // ---- DocuSign eSignature REST v2.1
    let m = /^\/docusign\/v2\.1\/accounts\/([^/]+)\/envelopes(?:\/([^/]+))?(\/recipients|\/documents\/combined)?$/.exec(p);
    if (m) {
      if (rq.headers.authorization !== 'Bearer ds-token') return json({ errorCode: 'AUTHORIZATION_INVALID_TOKEN' }, 401);
      if (rq.method === 'POST' && !m[2]) { const id = crypto.randomUUID(); stub.envelopes.set(id, { status: 'sent', body }); return json({ envelopeId: id, status: 'sent' }, 201); }
      const env = stub.envelopes.get(m[2]); if (!env) return json({}, 404);
      if (m[3] === '/recipients') return json({ signers: (env.body?.recipients?.signers || []).map((s) => ({ ...s, status: env.status === 'completed' ? 'completed' : 'sent', signedDateTime: env.status === 'completed' ? new Date().toISOString() : undefined })) });
      if (m[3] === '/documents/combined') return pdf();
      return json({ envelopeId: m[2], status: env.status });
    }
    // ---- Adobe Acrobat Sign REST v6
    if (p.startsWith('/adobe/api/rest/v6/')) {
      if (rq.headers.authorization !== 'Bearer adobe-token') return json({ code: 'INVALID_ACCESS_TOKEN' }, 401);
      if (p.endsWith('/transientDocuments') && rq.method === 'POST') return json({ transientDocumentId: 'td-' + raw.length });
      if (p.endsWith('/agreements') && rq.method === 'POST') { const id = 'ag-' + crypto.randomBytes(4).toString('hex'); stub.agreements.set(id, { status: 'OUT_FOR_SIGNATURE', body }); return json({ id }, 201); }
      m = /\/agreements\/([^/]+)(\/members|\/combinedDocument)?$/.exec(p);
      if (m) {
        const ag = stub.agreements.get(m[1]); if (!ag) return json({}, 404);
        if (m[2] === '/members') return json({ participantSets: (ag.body?.participantSetsInfo || []).map((s) => ({ order: s.order, status: ag.status === 'SIGNED' ? 'COMPLETED' : 'WAITING_FOR_MY_SIGNATURE' })) });
        if (m[2] === '/combinedDocument') return pdf();
        return json({ id: m[1], status: ag.status });
      }
    }
    // ---- Microsoft Graph: a token, and the bounce mailbox
    if (/^\/graph\/[^/]+\/oauth2\/v2\.0\/token$/.test(p)) return json({ access_token: 'graph-token', expires_in: 3600, token_type: 'Bearer' });
    if (p.startsWith('/graph/v1.0/users/')) {
      if (rq.method === 'GET' && p.endsWith('/mailFolders/inbox/messages')) return json({ value: stub.graphInbox.filter((x) => !x.read) });
      if (rq.method === 'PATCH') { const id = decodeURIComponent(p.split('/').pop()); const x = stub.graphInbox.find((y) => y.id === id); if (x) x.read = true; stub.graphPatched.push(id); return json({}); }
    }
    // ---- An OpenID Connect provider for the contractors
    if (p === '/oidc/.well-known/openid-configuration') return json({ issuer: OIDC_ISS, authorization_endpoint: `${OIDC_ISS}/authorize`, token_endpoint: `${OIDC_ISS}/token`, jwks_uri: `${OIDC_ISS}/jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    if (p === '/oidc/jwks') return json({ keys: [oidcKey.jwk] });
    if (p === '/oidc/authorize') {
      const q = Object.fromEntries(u.searchParams); const code = 'c-' + crypto.randomBytes(6).toString('hex');
      stub.pending.set(code, q);
      rs.writeHead(302, { Location: `${q.redirect_uri}${String(q.redirect_uri).includes('?') ? '&' : '?'}code=${code}&state=${encodeURIComponent(q.state || '')}` }); return rs.end();
    }
    if (p === '/oidc/token' && rq.method === 'POST') {
      const f = new URLSearchParams(raw.toString('utf8')); const q = stub.pending.get(f.get('code'));
      if (!q) return json({ error: 'invalid_grant' }, 400);
      stub.pending.delete(f.get('code'));
      if (b64u(crypto.createHash('sha256').update(f.get('code_verifier') || '').digest()) !== q.code_challenge) return json({ error: 'invalid_grant', error_description: 'PKCE' }, 400);
      return json({ token_type: 'Bearer', expires_in: 3600, access_token: 'at', id_token: idToken(q.nonce) });
    }
    return json({ error: 'not_found', path: p }, 404);
  });
});

/* A DNS server on UDP that answers TXT and CNAME questions from a table. */
const DNS = {
  'demo-council.nsw.gov.au': { TXT: ['v=spf1 include:spf.protection.outlook.com -all'] },
  '_dmarc.demo-council.nsw.gov.au': { TXT: ['v=DMARC1; p=quarantine; rua=mailto:dmarc@demo-council.nsw.gov.au'] },
  'selector1._domainkey.demo-council.nsw.gov.au': { CNAME: ['selector1-demo._domainkey.demo.onmicrosoft.com'] },
  'weak.example.org': { TXT: ['v=spf1 include:a.example', 'v=spf1 include:b.example'] },
  '_dmarc.weak.example.org': { TXT: ['v=DMARC1; p=none'] },
};
const dnsSeen = [];
function dnsName(buf, off) { const parts = []; while (buf[off]) { parts.push(buf.slice(off + 1, off + 1 + buf[off]).toString()); off += buf[off] + 1; } return [parts.join('.'), off + 1]; }
function dnsEncodeName(n) { return Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]); }
const dnsSrv = dgram.createSocket('udp4');
dnsSrv.on('message', (q, rinfo) => {
  const [name, off] = dnsName(q, 12); const qtype = q.readUInt16BE(off);
  dnsSeen.push(`${name}/${qtype}`);
  const rec = DNS[name.toLowerCase()] || {};
  const answers = [];
  if (qtype === 16) for (const t of rec.TXT || []) { const data = Buffer.concat([Buffer.from([t.length]), Buffer.from(t)]); answers.push({ type: 16, data }); }
  if (qtype === 5) for (const c of rec.CNAME || []) answers.push({ type: 5, data: dnsEncodeName(c) });
  const head = Buffer.alloc(12); q.copy(head, 0, 0, 2); head.writeUInt16BE(0x8180 | (answers.length || Object.keys(rec).length ? 0 : 3), 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(answers.length, 6);
  const question = q.slice(12, off + 4);
  const ans = answers.map((a) => { const h = Buffer.alloc(10); h.writeUInt16BE(a.type, 0); h.writeUInt16BE(1, 2); h.writeUInt32BE(60, 4); h.writeUInt16BE(a.data.length, 8); return Buffer.concat([Buffer.from([0xc0, 0x0c]), h, a.data]); });
  dnsSrv.send(Buffer.concat([head, question, ...ans]), rinfo.port, rinfo.address);
});

let apiProc = null, tdb = null, sink = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { stubSrv.close(); } catch {}
  try { dnsSrv.close(); } catch {}
  try { sink?.server.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  sink = await startSmtpSink();
  await new Promise((r) => stubSrv.listen(STUB_PORT, '127.0.0.1', r));
  await new Promise((r) => dnsSrv.bind(DNS_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1',
      LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_DNS_SERVERS: `127.0.0.1:${DNS_PORT}` }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  const waitFor = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };

  try {
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    // mai approves mail-outs; she has Community Engagement but did not write the mail-out.
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{community.view,community.edit,community.send,community.approve,venue.view,venue.edit}'::text[] WHERE id=(SELECT role_id FROM platform.app_user WHERE username='mai')`);
    const gloria = await login('gloria'), mai = await login('mai');
    ok('Staff sign in', [gloria, mai].every(Boolean));
    const GLORIA = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
    const MAI = await val(`SELECT id FROM platform.app_user WHERE username='mai'`);
    await tdb.query(`UPDATE platform.app_user SET email='gloria.officer@demo-council.nsw.gov.au' WHERE id=$1`, [GLORIA]);
    await api('PATCH', '/api/email/settings', { enabled: true, provider: 'smtp', host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'council@demo-council.nsw.gov.au', fromName: 'DEMO Council',
      tenantId: 'demo-tenant', clientId: 'graph-client', clientSecret: 'graph-secret', graphLoginBase: `${STUB}/graph`, graphApiBase: `${STUB}/graph/v1.0` }, gloria);
    const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active AND erased_at IS NULL ORDER BY created_at LIMIT 2`)).rows.map((r) => r.id);
    const emails = ['sg.a@example.test', 'sg.b@example.test'];
    for (let i = 0; i < 2; i++) {
      await tdb.query(`UPDATE property.customer SET email=$2 WHERE id=$1`, [custs[i], emails[i]]);
      await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('SgPass1!x', gen_salt('bf',10)), true, now()) ON CONFLICT DO NOTHING`, [custs[i], emails[i]]);
    }
    const ptok = async (e) => (await api('POST', '/api/portal/login', { email: e, password: 'SgPass1!x' })).body?.token;
    const [rA, rB] = [await ptok(emails[0]), await ptok(emails[1])];
    ok('Two residents sign in to the app', [rA, rB].every(Boolean));
    const nameA = await val(`SELECT full_name FROM property.customer WHERE id=$1`, [custs[0]]);

    /* ---- 2. SIGNATURES -------------------------------------------------- */
    section('2. Electronic signatures (FRM-05)');
    let r = await api('GET', '/api/signing/settings', null, gloria);
    ok('Signatures are captured here until a service is chosen, and the screen says so', r.status === 200 && r.body.provider === 'native' && r.body.ready === true && /No outside service/.test(r.body.mode), msg(r));
    const venue = (await row(`SELECT id FROM property.venue ORDER BY name LIMIT 1`)) || (await row(`INSERT INTO property.venue (code, name) VALUES ('HALL45','Memorial Hall') RETURNING id`));
    const booking = await row(`INSERT INTO property.venue_booking (venue_id, booking_number, customer_id, event_name, start_at, end_at, attendees, hire_fee, bond_amount, status)
      VALUES ($1,'VB-45001',$2,'Spring fair', now() + interval '20 days', now() + interval '20 days 4 hours', 120, 450, 500, 'approved') RETURNING id`, [venue.id, custs[0]]);
    r = await api('GET', '/api/letters/templates?entity=venue_booking', null, gloria);
    const hire = (r.body || []).find((t) => t.code === 'hall_hire_agreement');
    ok('A hall hire agreement template is ready for venue bookings', r.status === 200 && !!hire, msg(r));
    r = await api('GET', '/api/letters/fields?entity=venue_booking', null, gloria);
    ok('…with the booking\'s merge fields', r.status === 200 && JSON.stringify(r.body).includes('booking.hireFee'));
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature' }, gloria);
    ok('The officer sends the agreement for signature from the booking', r.status < 300 && /^SIG-/.test(r.body?.reference || ''), msg(r));
    const SIG = r.body.signRequestId;
    let d = await api('GET', `/api/signing/${SIG}`, null, gloria);
    ok('The hirer signs first, then the officer', d.body.parties.length === 2 && d.body.parties[0].role === 'Hirer' && d.body.parties[0].status === 'current' && d.body.parties[1].role === 'Council officer' && d.body.parties[1].status === 'waiting');
    ok('The resident is told in the app', !!(await val(`SELECT id FROM property.notification WHERE customer_id=$1 AND title LIKE 'Please sign%' LIMIT 1`, [custs[0]]).catch(() => null)) || !!(await val(`SELECT count(*) FROM property.sign_event WHERE request_id=$1 AND event='sent'`, [SIG])));
    r = await api('GET', `/api/signing?entity=venue_booking&recordId=${booking.id}`, null, gloria);
    ok('The register lists it against the booking', r.status === 200 && r.body.length === 1 && r.body[0].waitingOn === 'Hirer');
    r = await api('GET', '/api/signing?status=out', null, gloria);
    ok('…and among the documents out for signature', r.body.some((x) => x.id === SIG));
    r = await api('GET', `/api/letters/sent?entity=venue_booking&recordId=${booking.id}`, null, gloria);
    ok('The letter log on the booking records it as sent for signature', r.status === 200 && r.body.some((s) => s.channel === 'signature'));
    r = await api('POST', `/api/me/signing/${SIG}/sign`, { ...STROKES }, gloria);
    ok('The officer cannot sign before the hirer', r.status === 400 && /turn/.test(msg(r)), msg(r));
    r = await api('GET', '/api/portal/signing', null, rA);
    ok('The hirer sees it in the app, waiting for them', r.status === 200 && r.body.some((x) => x.id === SIG && x.myStatus === 'current'));
    r = await api('GET', '/api/portal/signing', null, rB);
    ok('Another resident does not', r.status === 200 && !r.body.some((x) => x.id === SIG));
    ok('…and cannot open it by its address', (await api('GET', `/api/portal/signing/${SIG}`, null, rB)).status === 404);
    ok('…or sign it', (await api('POST', `/api/portal/signing/${SIG}/sign`, { ...STROKES }, rB)).status === 404);
    r = await api('GET', `/api/portal/signing/${SIG}`, null, rA);
    ok('The hirer opens the document, a PDF', r.status === 200 && Buffer.from(r.body.document.contentBase64, 'base64').slice(0, 4).toString() === '%PDF' && r.body.myRole === 'Hirer');
    ok('…and sees the officer\'s role but no other resident\'s name', r.body.parties.every((p) => p.kind === 'staff' || p.name === null || p.role === 'Hirer'));
    r = await api('POST', `/api/portal/signing/${SIG}/sign`, { ...STROKES, agree: false }, rA);
    ok('Signing needs the hirer to agree', r.status === 400 && /agree/.test(msg(r)), msg(r));
    r = await api('POST', `/api/portal/signing/${SIG}/sign`, { method: 'drawn', strokes: [[[1, 1]]], width: 320, height: 120, agree: true }, rA);
    ok('A dot is not a signature', r.status === 400, msg(r));
    r = await api('POST', `/api/portal/signing/${SIG}/sign`, { ...STROKES }, rA);
    ok('The hirer signs with a finger', r.status < 300 && r.body.completed === false && r.body.next === 'Council officer', msg(r));
    const hirer = await row(`SELECT signature_png, signature_hash, ip, method FROM property.sign_party WHERE request_id=$1 AND seq=1`, [SIG]);
    ok('The drawing is kept as a picture made by the server, with the hash and where it came from', hirer.signature_png && hirer.signature_png.slice(1, 4).toString() === 'PNG' && /^[0-9a-f]{64}$/.test(hirer.signature_hash) && hirer.method === 'drawn' && !!hirer.ip);
    ok('…and the officer is told it is their turn', !!(await val(`SELECT id FROM property.staff_notification WHERE user_id=$1 AND kind='signing' LIMIT 1`, [GLORIA])));
    r = await api('GET', '/api/me/signing', null, gloria);
    ok('My Workspace lists it under Documents to Sign', r.status === 200 && r.body.some((x) => x.id === SIG && x.status === 'current'));
    r = await api('GET', `/api/me/signing/${SIG}`, null, mai);
    ok('An officer who is not a signer cannot open it from My Workspace', r.status === 404);
    r = await api('GET', `/api/me/signing/${SIG}`, null, gloria);
    ok('The officer opens it', r.status === 200 && !!r.body.document);
    r = await api('POST', `/api/me/signing/${SIG}/sign`, { method: 'typed', typedName: 'Gloria Officer', agree: true }, gloria);
    ok('The officer countersigns by typing their name', r.status < 300 && r.body.completed === true && /^[0-9a-f]{64}$/.test(r.body.signedHash), msg(r));
    d = await api('GET', `/api/signing/${SIG}`, null, gloria);
    ok('The agreement is signed by everyone', d.body.status === 'completed' && d.body.parties.every((p) => p.status === 'signed'));
    ok('…and the signed copy is filed on the booking, which takes it to the records system with the booking', !!d.body.attachmentId && !!(await val(`SELECT id FROM property.attachment WHERE id=$1 AND record_id=$2`, [d.body.attachmentId, booking.id]).catch(() => null)), JSON.stringify(d.body.events.slice(-3)));
    const file = await api('GET', `/api/signing/${SIG}/document?which=signed`, null, gloria);
    const pdfBuf = Buffer.from(file.body.contentBase64, 'base64');
    let pdfText = '';
    for (let i = pdfBuf.indexOf('stream\n'); i !== -1; i = pdfBuf.indexOf('stream\n', i + 7)) {
      const end = pdfBuf.indexOf('\nendstream', i); if (end === -1) break;
      try { pdfText += zlib.inflateSync(pdfBuf.slice(i + 7, end)).toString('latin1'); } catch {}
    }
    ok('The signed copy carries the signature page and the certificate, and is exactly the copy whose hash was recorded', /Signature certificate/.test(pdfText) && /Signatures/.test(pdfText)
      && pdfText.includes(hirer.signature_hash.slice(0, 16)) && crypto.createHash('sha256').update(pdfBuf).digest('hex') === (await val(`SELECT signed_hash FROM property.sign_request WHERE id=$1`, [SIG])));
    ok('…and the document as sent can still be read', (await api('GET', `/api/signing/${SIG}/document?which=original`, null, gloria)).status === 200);
    r = await api('GET', `/api/signing/${SIG}/verify`, null, gloria);
    ok('Checking it finds the document and every signature exactly as recorded', r.status === 200 && r.body.valid === true, JSON.stringify(r.body));
    await tdb.query(`UPDATE property.sign_party SET name=name || ' X' WHERE request_id=$1 AND seq=1`, [SIG]);
    r = await api('GET', `/api/signing/${SIG}/verify`, null, gloria);
    ok('A change to a signer after signing is found', r.body.valid === false && /Hirer/.test(r.body.problems.join(' ')), JSON.stringify(r.body));
    await tdb.query(`UPDATE property.sign_party SET name=left(name, length(name) - 2) WHERE request_id=$1 AND seq=1`, [SIG]);
    r = await api('GET', '/api/portal/signing', null, rA);
    ok('The hirer can open the signed copy in the app', r.body.find((x) => x.id === SIG)?.status === 'completed' && (await api('GET', `/api/portal/signing/${SIG}`, null, rA)).body.document.filename.includes('signed'));

    // A one-person link for someone with no account.
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature', parties: [{ kind: 'email', role: 'Co-hirer', name: 'Pat Outsider', email: 'pat.outsider@example.test' }] }, gloria);
    ok('A document can be sent to someone by email', r.status < 300, msg(r));
    const SIG2 = r.body.signRequestId;
    const linkMail = await waitFor(async () => sink.messages.some((m) => /pat\.outsider@example\.test/.test(m)));
    const lm = unfold(sink.messages.find((m) => /pat\.outsider@example\.test/.test(m)) || '');
    const tok = (/\/api\/public\/sign\/DEMO\/([0-9a-f-]{36})/.exec(lm) || [])[1];
    ok('…and the email carries their own link', linkMail && !!tok, lm.slice(0, 300));
    ok('The signing script is served', /signature/i.test((await api('GET', '/api/public/sign/sign.js')).text));
    r = await api('GET', `/api/public/sign/DEMO/${tok}`);
    ok('The link opens the signing page', r.status === 200 && /html/.test(r.type));
    r = await api('GET', `/api/public/sign/DEMO/${tok}/data`);
    ok('…which reads the document by the token alone', r.status === 200 && r.body.role === 'Co-hirer' && !!r.body.document);
    ok('A wrong token is refused', (await api('GET', `/api/public/sign/DEMO/${crypto.randomUUID()}/data`)).status === 404);
    r = await api('POST', `/api/public/sign/DEMO/${tok}/sign`, { method: 'typed', typedName: 'Pat Outsider', agree: true });
    ok('They sign from the link', r.status < 300 && r.body.completed === true, msg(r));
    // Declining, reminding and withdrawing.
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature' }, gloria);
    const SIG3 = r.body.signRequestId;
    r = await api('POST', `/api/signing/${SIG3}/remind`, {}, gloria);
    ok('An officer can remind the person whose turn it is', r.status < 300 && (await val(`SELECT reminder_count FROM property.sign_party WHERE request_id=$1 AND seq=1`, [SIG3])) === 1, msg(r));
    r = await api('POST', '/api/signing/send-reminders', {}, gloria);
    ok('Reminders also go out on their own schedule', r.status < 300 && typeof r.body.reminded === 'number', msg(r));
    r = await api('POST', `/api/portal/signing/${SIG3}/decline`, { reason: '' }, rA);
    ok('Declining needs a reason', r.status === 400);
    r = await api('POST', `/api/portal/signing/${SIG3}/decline`, { reason: 'The dates are wrong' }, rA);
    ok('The hirer declines, with a reason', r.status < 300 && r.body.status === 'declined');
    ok('…and the officer who sent it is told', !!(await val(`SELECT id FROM property.staff_notification WHERE user_id=$1 AND title LIKE '%was declined' LIMIT 1`, [GLORIA])));
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature' }, gloria);
    const SIG4 = r.body.signRequestId;
    r = await api('POST', `/api/signing/${SIG4}/cancel`, { reason: '' }, gloria);
    ok('Withdrawing needs a reason', r.status === 400);
    r = await api('POST', `/api/signing/${SIG4}/cancel`, { reason: 'Sent in error' }, gloria);
    ok('An officer withdraws a document', r.status < 300 && (await val(`SELECT status FROM property.sign_request WHERE id=$1`, [SIG4])) === 'cancelled');
    ok('…which can then no longer be signed', (await api('POST', `/api/portal/signing/${SIG4}/sign`, { ...STROKES }, rA)).status === 400);
    r = await api('POST', `/api/me/signing/${SIG2}/decline`, { reason: 'x' }, gloria);
    ok('Declining a document that is not yours is refused', r.status === 404);
    r = await api('GET', '/api/signing/staff', null, gloria);
    ok('The staff list is offered for choosing an officer to sign', r.status === 200 && r.body.some((u) => u.id === MAI));
    r = await api('POST', '/api/signing/settings', { provider: 'native' }, mai);
    ok('Changing the signing settings needs the correspondence templates permission', r.status === 403);

    // DocuSign.
    r = await api('POST', '/api/signing/settings', { provider: 'docusign', baseUrl: `${STUB}/docusign` }, gloria);
    ok('Choosing DocuSign without its account and token says it is not set up', r.status < 300 && r.body.ready === false && /not fully set up/.test(r.body.mode), msg(r));
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature' }, gloria);
    ok('…and nothing can be sent until it is', r.status === 400 && /not fully set up/.test(msg(r)), msg(r));
    r = await api('POST', '/api/signing/settings', { provider: 'docusign', baseUrl: `${STUB}/docusign`, accountId: 'acct-1', accessToken: 'ds-token' }, gloria);
    ok('DocuSign is connected, and the token is not shown again', r.status < 300 && r.body.ready === true && r.body.tokenSet === true && !JSON.stringify(r.body).includes('ds-token'));
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature', parties: [{ kind: 'customer', customerId: custs[0], role: 'Hirer' }, { kind: 'staff', userId: GLORIA, role: 'Council officer' }] }, gloria);
    const DS = r.body.signRequestId;
    const envSent = [...stub.envelopes.values()].pop();
    ok('The agreement goes to DocuSign as an envelope, with each signer in order', r.status < 300 && envSent && envSent.body.recipients.signers.length === 2 && envSent.body.recipients.signers[0].routingOrder === '1' && envSent.body.documents[0].documentBase64.length > 100, msg(r));
    ok('…and the register says so', (await val(`SELECT provider FROM property.sign_request WHERE id=$1`, [DS])) === 'docusign' && !!(await val(`SELECT provider_ref FROM property.sign_request WHERE id=$1`, [DS])));
    ok('A document out with DocuSign cannot be signed here', (await api('POST', `/api/portal/signing/${DS}/sign`, { ...STROKES }, rA)).status === 400);
    for (const e of stub.envelopes.values()) e.status = 'completed';
    r = await api('POST', '/api/signing/poll', {}, gloria);
    ok('When DocuSign says it is complete, the signed copy comes back and is filed', r.status < 300 && r.body.completed >= 1 && (await val(`SELECT status FROM property.sign_request WHERE id=$1`, [DS])) === 'completed' && !!(await val(`SELECT attachment_id FROM property.sign_request WHERE id=$1`, [DS])), msg(r));
    // Adobe Acrobat Sign.
    r = await api('POST', '/api/signing/settings', { provider: 'adobe', baseUrl: `${STUB}/adobe`, accountId: 'adobe-acct', accessToken: 'adobe-token' }, gloria);
    ok('Adobe Acrobat Sign can be chosen instead', r.status < 300 && r.body.ready === true && /Adobe/.test(r.body.mode));
    r = await api('POST', '/api/letters/send', { entity: 'venue_booking', recordId: booking.id, templateId: hire.id, channel: 'signature', parties: [{ kind: 'customer', customerId: custs[0], role: 'Hirer' }] }, gloria);
    const AD = r.body.signRequestId;
    ok('The document is uploaded to Adobe and an agreement made from it', r.status < 300 && stub.seen.some((s) => s.path.endsWith('/transientDocuments')) && stub.agreements.size === 1, msg(r));
    for (const a of stub.agreements.values()) a.status = 'SIGNED';
    await api('POST', '/api/signing/poll', {}, gloria);
    ok('…and filed when Adobe says it is signed', (await val(`SELECT status FROM property.sign_request WHERE id=$1`, [AD])) === 'completed');
    await api('POST', '/api/signing/settings', { provider: 'native' }, gloria);

    /* ---- 3. FORMS ------------------------------------------------------- */
    section('3. Council forms: signatures, analytics and processing (FRM-05, FRM-07)');
    const layout = { type: 'screen', children: [{ type: 'section', title: 'About you', children: [
      { type: 'text', key: 'club', label: 'Club name', required: true }, { type: 'textarea', key: 'details', label: 'Details' },
      { type: 'signature', key: 'sig', label: 'Signature', required: true }] }] };
    r = await api('POST', '/api/meta/screens', { key: 'hall_key_form', name: 'Hall key request', residentFacing: true, layout, rules: [] }, gloria);
    ok('A form with a signature field is saved', r.status < 300, msg(r));
    r = await api('POST', '/api/meta/screens/hall_key_form/publish', { notes: 'v1' }, gloria);
    ok('…and published', r.status < 300, msg(r));
    const S1 = crypto.randomUUID(), S2 = crypto.randomUUID(), S3 = crypto.randomUUID();
    r = await api('POST', '/api/portal/forms/hall_key_form/events', { sessionId: S1, version: 1, events: [{ event: 'view' }, { event: 'start' }, { event: 'field', page: 0, pageTitle: 'About you', field: 'club' }] }, rA);
    ok('The app reports that the form was opened and started, with no answer', r.status < 300 && r.body.recorded === 3, msg(r));
    ok('…and what was typed is never in it', !JSON.stringify((await tdb.query(`SELECT * FROM meta.screen_event WHERE session_id=$1`, [S1])).rows).includes('Secret'));
    r = await api('POST', '/api/portal/forms/hall_key_form/events', { sessionId: 'nope', events: [{ event: 'view' }] }, rA);
    ok('A session id is needed', r.status === 400);
    r = await api('POST', '/api/portal/forms/hall_key_form/draft', { data: { club: 'Bowls Club', details: 'Saturday', sig: { ...STROKES } }, sessionId: S1 }, rA);
    ok('The resident saves the form for later', r.status < 300 && r.body.saved === true, msg(r));
    r = await api('GET', '/api/portal/forms/hall_key_form/draft', null, rA);
    ok('…and picks it up again, without the signature, which is given when it is sent', r.status === 200 && r.body.data.club === 'Bowls Club' && !r.body.data.sig);
    ok('Another resident has no draft of theirs', (await api('GET', '/api/portal/forms/hall_key_form/draft', null, rB)).body === null);
    r = await api('POST', '/api/portal/screens/hall_key_form/submit?session=' + S1, { club: 'Bowls Club', sig: { ...STROKES, agree: false } }, rA);
    ok('Sending needs the signer to agree', r.status === 400 && /agree/.test(JSON.stringify(r.body)), msg(r));
    r = await api('POST', '/api/portal/screens/hall_key_form/submit?session=' + S1, { club: 'Bowls Club', details: 'Saturday', sig: { ...STROKES } }, rA);
    ok('The resident sends the form with a signature', r.status < 300 && r.body.signatures.length === 1 && r.body.signatures[0].signedBy === nameA, msg(r));
    const SUB = r.body.id;
    r = await api('POST', '/api/portal/forms/hall_key_form/draft/clear', {}, rA);
    ok('…and the draft is cleared', r.status < 300 && JSON.stringify((await api('GET', '/api/portal/forms/hall_key_form/draft', null, rA)).body?.data) === '{}');
    // A staff session, and two people who gave up part way.
    r = await api('POST', '/api/meta/runtime/screens/hall_key_form/events', { sessionId: S2, version: 1, events: [{ event: 'view' }, { event: 'start' }, { event: 'field', page: 0, field: 'club' }, { event: 'page', page: 1, pageTitle: 'Signing' }, { event: 'field', page: 1, field: 'sig' }] }, gloria);
    ok('The staff runtime reports events too', r.status < 300 && r.body.recorded === 5, msg(r));
    await api('POST', '/api/portal/forms/hall_key_form/events', { sessionId: S3, version: 1, events: [{ event: 'view' }, { event: 'start' }, { event: 'field', page: 1, pageTitle: 'Signing', field: 'sig' }] }, rB);
    await tdb.query(`UPDATE meta.screen_event SET at = at - interval '3 hours' WHERE session_id IN ($1,$2)`, [S2, S3]);
    r = await api('POST', '/api/meta/runtime/screens/hall_key_form/draft', { data: { club: 'Staff draft' } }, gloria);
    ok('An officer can save a form for later too', r.status < 300 && (await api('GET', '/api/meta/runtime/screens/hall_key_form/draft', null, gloria)).body.data.club === 'Staff draft');
    ok('…and clear it', (await api('POST', '/api/meta/runtime/screens/hall_key_form/draft/clear', {}, gloria)).status < 300);
    r = await api('POST', '/api/meta/runtime/screens/hall_key_form/submit?session=' + crypto.randomUUID(), { club: 'Staff entry', sig: { method: 'typed', typedName: 'Gloria Officer', agree: true } }, gloria);
    ok('An officer sends the form with a typed signature', r.status < 300 && r.body.signatures[0].signedBy === 'Gloria Officer', msg(r));
    r = await api('GET', '/api/meta/screens/hall_key_form/analytics', null, gloria);
    ok('Analytics count views, starts, saves and sends', r.status === 200 && r.body.views >= 3 && r.body.starts >= 3 && r.body.saves >= 1 && r.body.submissions >= 1, JSON.stringify(r.body).slice(0, 300));
    ok('…the completion rate', typeof r.body.completionRate === 'number');
    ok('…where people give up, by page and by field', r.body.abandoned === 2 && r.body.mostAbandonedPage?.title === 'Signing' && r.body.dropOffByField.some((f) => f.field === 'sig' && f.label === 'Signature'), JSON.stringify(r.body.dropOffByPage));
    ok('…version by version', r.body.byVersion.length === 1 && r.body.byVersion[0].version === 1);
    ok('…and no answer appears anywhere in them', !JSON.stringify(r.body).includes('Bowls Club'));
    r = await api('GET', '/api/meta/screens/hall_key_form/analytics?version=1&from=2020-01-01&to=2099-12-31', null, gloria);
    ok('They can be narrowed to a version and dates', r.status === 200 && r.body.starts >= 3);
    r = await api('POST', '/api/meta/screens/hall_key_form/processing', { stages: ['Received'] }, gloria);
    ok('A form needs at least two stages', r.status === 400);
    r = await api('POST', '/api/meta/screens/hall_key_form/processing', { stages: ['Received', 'Key ready', 'Collected'], slaDays: 5 }, gloria);
    ok('The stages and a five day service level are set', r.status < 300, msg(r));
    r = await api('POST', `/api/meta/screens/hall_key_form/submissions/${SUB}/stage`, { stage: 'Nowhere' }, gloria);
    ok('A stage that is not one of the form\'s is refused', r.status === 400);
    r = await api('POST', `/api/meta/screens/hall_key_form/submissions/${SUB}/stage`, { stage: 'Key ready', note: 'Cut a new key' }, gloria);
    ok('A submission moves on a stage', r.status < 300, msg(r));
    r = await api('POST', `/api/meta/screens/hall_key_form/submissions/${SUB}/stage`, { stage: 'Collected', outcome: 'Key handed over' }, gloria);
    ok('…and is closed at the last stage with its outcome', r.status < 300 && !!(await val(`SELECT closed_at FROM meta.screen_submission WHERE id=$1`, [SUB])));
    r = await api('GET', `/api/meta/screens/hall_key_form/submissions/${SUB}/history`, null, gloria);
    ok('Its history shows each stage, who moved it and the note', r.status === 200 && r.body.length === 3 && r.body[1].note === 'Cut a new key' && !!r.body[1].by);
    r = await api('GET', '/api/meta/screens/hall_key_form/analytics', null, gloria);
    ok('Processing shows time at each stage and the service level met', r.body.processing.closed === 1 && r.body.processing.slaMet === 1 && r.body.processing.slaCompliance === 100 && r.body.processing.byStage.length === 3, JSON.stringify(r.body.processing));
    r = await api('GET', '/api/meta/screens/hall_key_form/submissions', null, gloria);
    ok('The submissions list shows the stage and that it was signed', r.status === 200 && r.body.find((s) => s.id === SUB)?.stage === 'Collected' && r.body.find((s) => s.id === SUB)?.signatureFields.includes('sig'));
    r = await api('GET', `/api/meta/screens/hall_key_form/submissions/${SUB}/signatures/sig`, null, gloria);
    ok('The signature can be seen, with who, when, from where and its hash', r.status === 200 && r.body.signedBy === nameA && !!r.body.pngBase64 && /^[0-9a-f]{64}$/.test(r.body.hash) && !!r.body.ip);
    ok('Moving a submission needs lowcode.edit', (await api('POST', `/api/meta/screens/hall_key_form/submissions/${SUB}/stage`, { stage: 'Received' }, mai)).status === 403);

    /* ---- 4. MAIL-OUTS --------------------------------------------------- */
    section('4. Mail-outs: approval, newsletters and deliverability (MKT-02, MKT-04, MKT-05)');
    r = await api('GET', '/api/community/marketing/settings', null, gloria);
    ok('Approval, the two-person rule and tracking start off, and each webhook address carries the council\'s token', r.status === 200 && r.body.approvalRequired === false && r.body.trackingEnabled === false && r.body.webhooks.ses.endsWith(r.body.webhookToken));
    const WH = r.body.webhookToken;
    r = await api('POST', '/api/community/marketing/settings', { approvalRequired: true, twoPersonRule: true, trackingEnabled: true, seedList: ['seed.one@example.test', 'not an address'], softBounceLimit: 2, sendingDomain: 'demo-council.nsw.gov.au', dkimSelectors: ['selector1', 'selector2'], bounceMailbox: 'bounces@demo-council.nsw.gov.au' }, gloria);
    ok('The council switches on approval, the two-person rule and tracking', r.status < 300 && r.body.approvalRequired && r.body.twoPersonRule && r.body.trackingEnabled && r.body.seedList.length === 1, msg(r));
    ok('…which needs community.send', (await api('POST', '/api/community/marketing/settings', { trackingEnabled: false }, await login('nadia'))).status === 403);
    r = await api('POST', '/api/community/segments', { name: 'Newsletter readers', grouping: 'Council', isPublic: true }, gloria);
    const SEG = r.body.id;
    await tdb.query(`UPDATE property.community_segment SET is_public=true WHERE id=$1`, [SEG]);
    r = await api('POST', '/api/community/segments', { name: 'Events list', grouping: 'Council' }, gloria);
    const SEG2 = r.body.id;
    await tdb.query(`UPDATE property.community_segment SET is_public=true WHERE id=$1`, [SEG2]);
    const ct = async (first, email) => {
      const id = (await tdb.query(`INSERT INTO property.community_contact (first_name, surname, email, consent_email, preferred_channel) VALUES ($1,'Reader',$2,true,'email') RETURNING id`, [first, email])).rows[0].id;
      await tdb.query(`INSERT INTO property.community_contact_segment (contact_id, segment_id) VALUES ($1,$2)`, [id, SEG]); return id;
    };
    const C1 = await ct('Ada', 'ada.reader@example.test'); await ct('Ben', 'ben.reader@example.test'); await ct('Cy', 'cy.reader@example.test');
    await api('POST', '/api/community/settings', { gatewayMode: 'live', emailFromAddress: 'community@demo-council.nsw.gov.au', emailFromName: 'DEMO Community' }, gloria);
    r = await api('POST', '/api/community/campaigns', { name: 'December news', kind: 'newsletter', channel: 'email', subject: 'December at the council', body: 'Hello', audience: { segmentIds: [SEG] } }, gloria);
    const CAMP = r.body.id;
    r = await api('POST', `/api/community/campaigns/${CAMP}/send`, {}, gloria);
    ok('With approval on, an unapproved mail-out cannot be sent', r.status === 400 && /approval/.test(msg(r)), msg(r));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/blocks`, { blocks: [{ type: 'heading', text: 'December' }, { type: 'bogus' }] }, gloria);
    ok('Only the newsletter blocks offered can be used', r.status === 400);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/images`, { contentType: 'image/gif', dataBase64: PNG }, gloria);
    ok('A picture is a PNG or a JPEG', r.status === 400);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/images`, { contentType: 'image/png', dataBase64: PNG, alt: 'The library' }, gloria);
    ok('A picture is uploaded for the newsletter', r.status < 300 && !!r.body.id, msg(r));
    const IMG = r.body.id;
    ok('…and can be read back for the preview', (await fetch(`${BASE}/api/community/marketing/images/${IMG}`, { headers: { ...H, Authorization: `Bearer ${gloria}` } })).status === 200);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/blocks`, { blocks: [
      { type: 'heading', text: 'December at the council' }, { type: 'text', text: 'The pool opens on Saturday.' }, { type: 'image', imageId: IMG, alt: 'The library' },
      { type: 'button', label: 'Read more', url: 'https://www.demo-council.nsw.gov.au/news' }, { type: 'news_item', title: 'New playground', text: 'Now open.', url: 'https://www.demo-council.nsw.gov.au/playground' },
      { type: 'event_list', title: 'What is on', count: 3 }] }, gloria);
    ok('The newsletter is built from blocks', r.status < 300 && r.body.blocks === 6 && /The pool opens/.test(r.body.html), msg(r));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/blocks`, { blocks: [{ type: 'button', label: 'Bad', url: 'javascript:alert(1)' }] }, gloria);
    ok('A button must go to a web address', r.status === 400);
    r = await api('GET', `/api/community/marketing/campaigns/${CAMP}/preview`, null, gloria);
    ok('The preview shows the newsletter with its picture and the footer links', r.status === 200 && r.body.html.includes(`/api/community/marketing/images/${IMG}`) && /Unsubscribe/.test(r.body.html));
    const t0 = sink.messages.length;
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/test`, { addresses: ['extra.test@example.test'] }, gloria);
    ok('A test goes to the seed list and the address typed', r.status < 300 && r.body.sent === 2, msg(r));
    // Only the test send's own messages: an email queued by an earlier step can
    // reach the sink in the same window and is not part of this send.
    await waitFor(async () => sink.messages.slice(t0).filter((m) => /Subject: \[TEST\]/.test(m)).length >= 2);
    const testMsgs = sink.messages.slice(t0).filter((m) => /extra\.test@example\.test/.test(m));
    ok('…marked as a test', sink.messages.slice(t0).filter((m) => /Subject: \[TEST\]/.test(m)).length >= 2 && testMsgs.length >= 1 && testMsgs.every((m) => /Subject: \[TEST\]/.test(m)));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/submit`, { note: 'Ready for you' }, gloria);
    ok('The writer submits it for approval', r.status < 300, msg(r));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/decide`, { decision: 'approve' }, gloria);
    ok('With the two-person rule on, the writer cannot approve their own mail-out', r.status === 403 && /two-person/.test(msg(r)), msg(r));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/decide`, { decision: 'return' }, mai);
    ok('Returning it needs a comment', r.status === 400);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/decide`, { decision: 'return', comment: 'Add the pool hours' }, mai);
    ok('Another officer returns it with a comment', r.status < 300 && (await val(`SELECT status FROM property.community_campaign WHERE id=$1`, [CAMP])) === 'returned');
    await api('POST', `/api/community/marketing/campaigns/${CAMP}/submit`, {}, gloria);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/decide`, { decision: 'approve', comment: 'Good to go' }, mai);
    ok('…and approves it once it comes back', r.status < 300 && (await val(`SELECT status FROM property.community_campaign WHERE id=$1`, [CAMP])) === 'approved', msg(r));
    r = await api('GET', `/api/community/marketing/campaigns/${CAMP}/comments`, null, gloria);
    ok('Every step is in its history', r.status === 200 && ['submitted', 'returned', 'approved', 'test_sent'].every((a) => r.body.some((c) => c.action === a)));
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/schedule`, { at: '2001-01-01T00:00:00Z' }, gloria);
    ok('A schedule must be in the future', r.status === 400);
    r = await api('POST', `/api/community/marketing/campaigns/${CAMP}/schedule`, { at: new Date(Date.now() + 2000).toISOString() }, gloria);
    ok('It is scheduled', r.status < 300 && r.body.status === 'scheduled', msg(r));
    await sleep(2500);
    const before = sink.messages.length;
    r = await api('POST', '/api/community/marketing/send-due', {}, gloria);
    ok('When its time comes it is sent', r.status < 300 && r.body.sent === 1, msg(r));
    /* Build 49: wait for the readers' own emails, not for any three emails. */
    await waitFor(async () => sink.messages.slice(before).map(unfold).filter((m) => /reader@example\.test/.test(m)).length >= 3, 20000);
    const mails = sink.messages.slice(before).map(unfold).filter((m) => /reader@example\.test/.test(m));
    const ada = mails.find((m) => /ada\.reader@example\.test/.test(m)) || '';
    ok('Each reader gets their own email', mails.length >= 3 && !!ada);
    ok('…with one-click unsubscribe headers', /List-Unsubscribe:\s*<http[^>]+\/api\/public\/mail\/DEMO\/u\/[0-9a-f-]{36}>/i.test(ada) && /List-Unsubscribe-Post: List-Unsubscribe=One-Click/i.test(ada), ada.slice(0, 600));
    ok('…links counted through the council, the open picture, and the notice saying so', /\/api\/public\/mail\/DEMO\/c\/[0-9a-f-]{36}\/\d/.test(ada) && /\/api\/public\/mail\/DEMO\/o\/[0-9a-f-]{36}\.gif/.test(ada) && /records when it is opened/.test(ada));
    ok('…and the picture travels inside the email', /cid:blk-/.test(ada) && /Content-ID: <blk-/i.test(ada));
    const rtok = (/\/u\/([0-9a-f-]{36})/.exec(ada) || [])[1];
    const ctok = (/\/c\/([0-9a-f-]{36})\/(\d+)/.exec(ada) || []);
    r = await fetch(`${BASE}/api/public/mail/DEMO/o/${rtok}.gif`);
    ok('Opening the email records an open and returns a blank picture', r.status === 200 && /image\/gif/.test(r.headers.get('content-type') || '') && await waitFor(async () => !!(await val(`SELECT first_opened_at FROM property.community_campaign_recipient WHERE token=$1`, [rtok]))));
    r = await api('GET', `/api/public/mail/DEMO/c/${ctok[1]}/${ctok[2]}`);
    ok('A counted link goes on to the address in the email', r.status >= 300 && r.status < 400 && /demo-council\.nsw\.gov\.au/.test(r.headers.get('location') || ''), String(r.status));
    ok('…and only to an address the mail-out held', (await api('GET', `/api/public/mail/DEMO/c/${ctok[1]}/99`)).status === 404);
    r = await api('GET', `/api/community/marketing/campaigns/${CAMP}/stats`, null, gloria);
    ok('The results show delivered, opened and clicked, by list, with the click map', r.status === 200 && r.body.totals.delivered >= 3 && r.body.totals.opened >= 1 && r.body.totals.clicked >= 1 && r.body.bySegment[0].segment === 'Newsletter readers' && r.body.clickMap.some((l) => l.clicks === 1), JSON.stringify(r.body.totals));
    ok('The preferences script is served', (await api('GET', '/api/public/mail/prefs.js')).status === 200);
    r = await api('GET', `/api/public/mail/DEMO/u/${rtok}`);
    ok('The unsubscribe link opens a page', r.status === 200 && /html/.test(r.type));
    r = await api('POST', `/api/public/mail/DEMO/u/${rtok}`, {});
    ok('One click unsubscribes', r.status < 300 && (await val(`SELECT unsubscribed FROM property.community_contact WHERE id=$1`, [C1])) === true && (await val(`SELECT suppressed FROM property.email_suppression WHERE address='ada.reader@example.test'`)) === true);
    const pref = await val(`SELECT preference_token FROM property.community_contact WHERE id=$1`, [C1]);
    ok('The preferences page opens', (await api('GET', `/api/public/mail/DEMO/p/${pref}`)).status === 200);
    r = await api('GET', `/api/public/mail/DEMO/p/${pref}/data`);
    ok('…showing the public lists and which ones they are on, and nothing else about them', r.status === 200 && r.body.lists.length >= 2 && r.body.unsubscribed === true && !JSON.stringify(r.body).includes('ada.reader'));
    r = await api('POST', `/api/public/mail/DEMO/p/${pref}`, { email: true, lists: [SEG2] });
    ok('They opt back in to email and choose another list', r.status < 300 && r.body.lists.find((l) => l.id === SEG2)?.member === true && r.body.lists.find((l) => l.id === SEG)?.member === false && (await val(`SELECT suppressed FROM property.email_suppression WHERE address='ada.reader@example.test'`)) === false);
    r = await api('POST', `/api/public/mail/DEMO/webhook/ses/${crypto.randomUUID()}`, {});
    ok('A webhook without the council\'s token is refused', r.status === 404);
    r = await api('POST', `/api/public/mail/DEMO/webhook/ses/${WH}`, { Type: 'Notification', Message: JSON.stringify({ notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'ben.reader@example.test', diagnosticCode: '550 no such user' }] }, mail: { messageId: 'x' } }) });
    ok('An Amazon SES hard bounce suppresses the address', r.status < 300 && r.body.processed === 1 && (await val(`SELECT reason FROM property.email_suppression WHERE address='ben.reader@example.test'`)) === 'hard_bounce', msg(r));
    r = await api('POST', `/api/public/mail/DEMO/webhook/sendgrid/${WH}`, [{ event: 'deferred', email: 'cy.reader@example.test' }]);
    ok('A SendGrid soft bounce counts once', r.status < 300 && (await val(`SELECT suppressed FROM property.email_suppression WHERE address='cy.reader@example.test'`)) === false);
    r = await api('POST', `/api/public/mail/DEMO/webhook/mailgun/${WH}`, { 'event-data': { event: 'failed', severity: 'temporary', recipient: 'cy.reader@example.test' } });
    ok('…and a second soft bounce from Mailgun reaches the limit of two and suppresses it', r.status < 300 && (await val(`SELECT suppressed FROM property.email_suppression WHERE address='cy.reader@example.test'`)) === true);
    stub.graphInbox.push({ id: 'm1', subject: 'Undeliverable: December at the council', body: { content: '<p>Final-Recipient: rfc822; dee.gone@example.test<br>Status: 5.1.1</p>' } });
    r = await api('POST', '/api/community/marketing/read-bounces', {}, gloria);
    ok('A delivery failure in the bounce mailbox is read through Microsoft Graph and suppresses the address', r.status < 300 && r.body.read === 1 && r.body.bounces === 1 && (await val(`SELECT source FROM property.email_suppression WHERE address='dee.gone@example.test'`)) === 'mailbox' && stub.graphPatched.includes('m1'), msg(r));
    r = await api('GET', '/api/community/marketing/suppressions', null, gloria);
    ok('The suppression list shows each address and why', r.status === 200 && ['ben.reader@example.test', 'cy.reader@example.test', 'dee.gone@example.test'].every((a) => r.body.some((s) => s.address === a && s.suppressed)));
    r = await api('POST', '/api/community/audience/preview', { audience: { segmentIds: [SEG] }, channel: 'email' }, gloria);
    ok('A suppressed address is left out of the next mail-out', r.status < 300 && !(r.body.eligible || []).some?.((x) => /ben\.reader/.test(JSON.stringify(x))) && r.body.eligibleCount === 0, JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/community/marketing/suppressions/release', { address: 'cy.reader@example.test' }, gloria);
    ok('An officer can release an address once the problem is fixed', r.status < 300 && (await val(`SELECT suppressed FROM property.email_suppression WHERE address='cy.reader@example.test'`)) === false);
    r = await api('GET', '/api/community/marketing/engagement', null, gloria);
    ok('Engagement shows list growth and the best times to send', r.status === 200 && r.body.growth.some((g) => g.segment === 'Newsletter readers' && g.joined >= 3) && r.body.bestTimes.length >= 1, JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/community/marketing/check-domain', {}, gloria);
    ok('The domain check reads SPF, DKIM and DMARC from DNS', r.status < 300 && r.body.ok === true && r.body.spf.status === 'pass' && /Microsoft 365/.test(r.body.spf.says) && r.body.dkim.selectors[0].selector === 'selector1' && /quarantine/.test(r.body.dmarc.says), JSON.stringify(r.body));
    r = await api('POST', '/api/community/marketing/check-domain', { domain: 'weak.example.org' }, gloria);
    ok('…and says plainly what is wrong with a weak one', r.body.ok === false && r.body.spf.status === 'fail' && /more than one SPF/.test(r.body.spf.says) && r.body.dmarc.status === 'warn' && r.body.dkim.status === 'fail');
    await api('POST', '/api/community/settings', { gatewayMode: 'simulator' }, gloria);

    /* ---- 5. IDENTITY PROVIDERS ----------------------------------------- */
    section('5. More than one identity provider, and finding the right one (NF08, NF09)');
    r = await api('GET', '/api/auth/idp/status');
    ok('With no provider, the sign-in page stays as it is', r.status === 200 && r.body.providers.length === 0 && r.body.emailFirst === false);
    const role = (await row(`INSERT INTO platform.app_role (code, name, permissions) VALUES ('contractors45','Contractors',$1) RETURNING id`, [['requests.view']])).id;
    await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, is_active, must_change_password) VALUES ('cora','cora@contractor.example','Cora C', crypt('Test-pass-2026!', gen_salt('bf', 8)), true, false)`);
    r = await api('POST', '/api/admin/idp', { protocol: 'oidc', name: 'Contractors (Okta)' }, mai);
    ok('Adding a provider needs admin.config', r.status === 403);
    r = await api('POST', '/api/admin/idp', { protocol: 'oidc', name: 'Contractors (Okta)', buttonLabel: 'Contractor sign-in', issuer: OIDC_ISS, clientId: 'idp45-client', clientSecret: 'idp45-secret', redirectUri: 'http://127.0.0.1:5173/', hrdDomains: ['contractor.example'], enabled: true, groupSync: false }, gloria);
    ok('A second OpenID Connect provider is added', r.status < 300 && !!r.body.id, msg(r));
    const OK1 = r.body.id;
    r = await api('GET', '/api/admin/idp', null, gloria);
    ok('…ready, its secret kept and never shown', r.status === 200 && r.body.providers[0].ready === true && r.body.providers[0].clientSecretSet === true && !JSON.stringify(r.body).includes('idp45-secret'));
    r = await api('GET', '/api/auth/idp/status');
    ok('The sign-in page now offers its button and asks for an email first', r.body.providers.some((p) => p.id === OK1 && p.label === 'Contractor sign-in') && r.body.emailFirst === true);
    r = await api('POST', '/api/auth/idp/discover', { email: 'cora@contractor.example' });
    ok('An address on the contractor domain goes straight to the contractors\' provider', r.status < 300 && r.body.mode === 'redirect' && r.body.provider.id === OK1, msg(r));
    r = await api('POST', '/api/auth/idp/discover', { email: 'someone@elsewhere.example' });
    ok('Any other address is asked for a password, while passwords are allowed', r.body.mode === 'local');
    ok('Not an email address is refused', (await api('POST', '/api/auth/idp/discover', { email: 'cora' })).status === 400);
    r = await api('POST', '/api/auth/idp/start', { provider: OK1 });
    ok('Starting sends the browser to that provider, with PKCE', r.status < 300 && r.body.kind === 'oidc' && r.body.authorizeUrl.startsWith(`${OIDC_ISS}/authorize`) && /code_challenge=/.test(r.body.authorizeUrl), msg(r));
    const back = new URL((await fetch(r.body.authorizeUrl, { redirect: 'manual' })).headers.get('location'));
    const cb = await api('POST', '/api/auth/sso/callback', { code: back.searchParams.get('code'), state: r.body.state, browserToken: r.body.browserToken });
    ok('The contractor signs in through it, matched to their account', cb.status < 300 && cb.body.user?.username === 'cora', msg(cb));
    ok('…and the provider is remembered for next time', (await val(`SELECT last_provider FROM platform.app_user WHERE username='cora'`)) != null);
    ok('A provider that is not set up cannot be started', (await api('POST', '/api/auth/idp/start', { provider: crypto.randomUUID() })).status === 400);

    // A SAML provider.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samlidp45-'));
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${dir}/idp.key" -out "${dir}/idp.crt" -days 2 -subj "/CN=Shared Services IdP"`, { stdio: 'ignore' });
    const idpKey = fs.readFileSync(`${dir}/idp.key`, 'utf8'); const idpCert = fs.readFileSync(`${dir}/idp.crt`, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });
    const IDP = 'https://shared.example.test/saml'; const SP = 'urn:iconciergecrm:demo:shared';
    r = await api('POST', '/api/admin/idp', { protocol: 'saml', name: 'Shared services', idpEntityId: IDP, idpSsoUrl: 'https://shared.example.test/sso', idpCertificate: idpCert, spEntityId: SP, acsUrl: 'http://placeholder.example.test/', appUrl: 'http://127.0.0.1:5173/', hrdDomains: ['shared.example'], enabled: true, groupSync: true }, gloria);
    const SA = r.body.id;
    const ACS = `${BASE}/api/auth/saml/acs/DEMO/${SA}`;
    r = await api('POST', '/api/admin/idp', { id: SA, name: 'Shared services', acsUrl: ACS, idpEntityId: IDP, idpSsoUrl: 'https://shared.example.test/sso', idpCertificate: idpCert, spEntityId: SP, appUrl: 'http://127.0.0.1:5173/', hrdDomains: ['shared.example'], enabled: true, groupSync: true }, gloria);
    ok('A SAML provider is added beside it', r.status < 300, msg(r));
    const md = await (await fetch(`${BASE}/api/auth/saml/metadata/DEMO/${SA}`)).text();
    ok('…with its own metadata naming its own assertion address', md.includes(`entityID="${SP}"`) && md.includes(ACS));
    r = await api('POST', '/api/admin/idp/primary-domains', { oidcDomains: ['demo-council.nsw.gov.au'], samlDomains: [] }, gloria);
    ok('The council\'s own provider can be given its domains too', r.status < 300 && r.body.primary.oidcDomains[0] === 'demo-council.nsw.gov.au');
    await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, is_active, must_change_password) VALUES ('sasha','sasha@shared.example','Sasha S', crypt('Test-pass-2026!', gen_salt('bf', 8)), true, false)`);
    r = await api('POST', '/api/admin/sso/group-roles', { groupId: 'shared-officers', groupName: 'Shared officers', roleId: role, providerId: SA }, gloria);
    ok('A group to role mapping can belong to just that provider', r.status < 300 && (await val(`SELECT provider_id FROM platform.sso_group_role WHERE group_id='shared-officers'`)) === SA, msg(r));
    r = await api('POST', '/api/auth/idp/discover', { email: 'sasha@shared.example' });
    ok('A shared services address goes to the SAML provider', r.body.mode === 'redirect' && r.body.provider.id === SA);
    r = await api('POST', '/api/auth/idp/start', { provider: SA });
    const su = new URL(r.body.redirectUrl);
    const reqXml = zlib.inflateRawSync(Buffer.from(su.searchParams.get('SAMLRequest'), 'base64')).toString('utf8');
    const reqId = /ID="([^"]+)"/.exec(reqXml)[1];
    ok('Starting sends a request naming that provider\'s assertion address', reqXml.includes(`AssertionConsumerServiceURL="${ACS}"`));
    const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const DSN = 'http://www.w3.org/2000/09/xmldsig#', EXC = 'http://www.w3.org/2001/10/xml-exc-c14n#', SAML = 'urn:oasis:names:tc:SAML:2.0:assertion', SAMLP = 'urn:oasis:names:tc:SAML:2.0:protocol';
    const samlResponse = (inResponseTo) => {
      const now = Date.now(); const aid = '_a' + crypto.randomBytes(8).toString('hex');
      const inner = `<saml:Issuer>${IDP}</saml:Issuer>__SIG__<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">sasha@shared.example</saml:NameID>`
        + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" NotOnOrAfter="${iso(now + 300000)}" Recipient="${ACS}"></saml:SubjectConfirmationData></saml:SubjectConfirmation></saml:Subject>`
        + `<saml:Conditions NotBefore="${iso(now - 60000)}" NotOnOrAfter="${iso(now + 300000)}"><saml:AudienceRestriction><saml:Audience>${SP}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
        + `<saml:AuthnStatement AuthnInstant="${iso(now)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
        + `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>sasha@shared.example</saml:AttributeValue></saml:Attribute><saml:Attribute Name="displayName"><saml:AttributeValue>Sasha S</saml:AttributeValue></saml:Attribute>`
        + `<saml:Attribute Name="groups"><saml:AttributeValue>shared-officers</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>`;
      const attrs = `ID="${aid}" IssueInstant="${iso(now)}" Version="2.0"`;
      const canonical = `<saml:Assertion xmlns:saml="${SAML}" ${attrs}>${inner.replace('__SIG__', '')}</saml:Assertion>`;
      const digest = crypto.createHash('sha256').update(canonical).digest('base64');
      const signedInfo = `<ds:SignedInfo xmlns:ds="${DSN}"><ds:CanonicalizationMethod Algorithm="${EXC}"></ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>`
        + `<ds:Reference URI="#${aid}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform><ds:Transform Algorithm="${EXC}"></ds:Transform></ds:Transforms>`
        + `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
      const value = crypto.sign('sha256', Buffer.from(signedInfo), idpKey).toString('base64');
      const sigEl = `<ds:Signature xmlns:ds="${DSN}">${signedInfo.replace(` xmlns:ds="${DSN}"`, '')}<ds:SignatureValue>${value}</ds:SignatureValue></ds:Signature>`;
      const assertion = `<saml:Assertion ${attrs}>${inner.replace('__SIG__', sigEl)}</saml:Assertion>`;
      const doc = `<?xml version="1.0" encoding="UTF-8"?>\n<samlp:Response xmlns:samlp="${SAMLP}" xmlns:saml="${SAML}" ID="_r${crypto.randomBytes(6).toString('hex')}" Version="2.0" IssueInstant="${iso(now)}" Destination="${ACS}" InResponseTo="${inResponseTo}">`
        + `<saml:Issuer>${IDP}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${assertion}</samlp:Response>`;
      return Buffer.from(doc).toString('base64');
    };
    const acsRes = await fetch(ACS, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ SAMLResponse: samlResponse(reqId), RelayState: 'DEMO' }).toString(), redirect: 'manual' });
    const acsHtml = await acsRes.text();
    const code = decodeURIComponent((/#saml=([^&"]+)/.exec(acsHtml) || [])[1] || '');
    ok('A response signed by that provider is accepted at its own address', acsRes.status === 200 && !!code, acsHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));
    r = await api('POST', '/api/auth/saml/complete', { code });
    ok('…the person is signed in', r.status < 300 && r.body.user?.username === 'sasha', msg(r));
    ok('…with the role that provider\'s group gives', (await val(`SELECT r.code FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.username='sasha'`)) === 'contractors45');
    const wrongAcs = await fetch(`${BASE}/api/auth/saml/acs/DEMO/${OK1}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ SAMLResponse: samlResponse(reqId), RelayState: 'DEMO' }).toString(), redirect: 'manual' });
    ok('The same response posted to another provider\'s address is refused', !/#saml=/.test(await wrongAcs.text()));
    await tdb.query(`UPDATE platform.app_user SET email='cora.other@elsewhere.example' WHERE username='cora'`);
    r = await api('POST', '/api/auth/idp/discover', { email: 'cora.other@elsewhere.example' });
    ok('An address on no provider\'s domain goes to the provider its account used last', r.body.mode === 'redirect' && r.body.provider.id === OK1, JSON.stringify(r.body));

    /* ---- 6. PRIVACY ----------------------------------------------------- */
    section('6. Privacy');
    r = await api('GET', '/api/portal/signing', null, rB);
    ok('A resident sees only documents sent to them', r.status === 200 && r.body.length === 0);
    const sigData = await api('GET', `/api/public/sign/DEMO/${tok}/data`);
    ok('A signing link shows its own signer and nobody else\'s name or address', !JSON.stringify(sigData.body).includes(nameA) && !JSON.stringify(sigData.body).includes('sg.a@example.test'));
    const plan = read('apps/api/src/privacy/erasure.plan.ts');
    ok('Erasure covers drafts, signers who never signed, and keeps signed agreements', /meta\.screen_draft/.test(plan) && /meta\.screen_signature/.test(plan) && /property\.sign_party/.test(plan) && /property\.sign_request/.test(plan));
    ok('The test windows scramble signers and suppressed addresses', /property\.sign_party/.test(read('refresh-test-windows.ps1')) && /property\.email_suppression/.test(read('refresh-test-windows.ps1')));
  } catch (e) {
    fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`);
  }
  console.log(`\nBuild 45: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
