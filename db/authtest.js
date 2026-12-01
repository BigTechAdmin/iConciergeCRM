/* =============================================================================
 * LGERP access-control self-test — verifies authentication, role permissions
 * and login lockout actually protect the system.
 *
 * Like the other suites it builds a THROWAWAY database, starts the server, then:
 *   • signs in as the administrator and creates a Read-Only and a Finance user;
 *   • proves a Read-Only user can READ but is BLOCKED (403) from every kind of
 *     write across property, customer and rates;
 *   • proves a Finance user is blocked from rates config/levy but not from
 *     receipting (role boundaries hold);
 *   • proves repeated wrong passwords LOCK an account, that the lock is
 *     per-account, and that an administrator password reset clears it.
 *
 * It also covers staff SINGLE SIGN-ON (OpenID Connect) and MULTI-FACTOR
 * AUTHENTICATION (TOTP), which are the two things most likely to be wrong in a
 * way nobody notices:
 *   • the TOTP implementation is asserted against every published test vector in
 *     RFC 6238 Appendix B — all eighteen, across SHA-1, SHA-256 and SHA-512;
 *   • a complete OpenID provider (its own key pair, discovery document, JWKS,
 *     authorize and token endpoints) is stood up IN THIS PROCESS, so the whole
 *     authorization-code + PKCE round trip runs end to end against something
 *     that behaves like Entra ID — and, more importantly, can be told to
 *     misbehave: sign with an unknown key, sign with the wrong key, claim
 *     `alg: none`, use the wrong audience, the wrong issuer, an expired token,
 *     or replay a nonce. Every one of those must be REFUSED;
 *   • the degradation is proven: with nothing configured, sign-in behaves
 *     exactly as it does today.
 *
 * Run it with Test.bat (recommended) or:  node authtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

/* The encryption keyring for THIS run.
 *
 * Given to the API process through LGERP_SECRET_KEY_FILE, and read here, so the
 * suite is hermetic: it never touches (or rotates) the keyring a developer's own
 * machine is using, and two runs cannot interfere with one another. In
 * production nobody sets this — the vault creates one under %PROGRAMDATA% (or
 * ~/.lgerp) on first use, which is the whole point of the design. */
const KEYRING = path.join(os.tmpdir(), `lgerp-authtest-keyring-${process.pid}.json`);
const OTHER_KEYRING = path.join(os.tmpdir(), `lgerp-authtest-otherkey-${process.pid}.json`);

const TEST_DB = 'lgerp_authtest';
const PORT = 4104;
// Auxiliary listeners get their own block, derived from this suite's own PORT.
// Every suite owns a unique main port in 4100-4150; AUX gives each of them four
// private ports well clear of that range and of each other, so a mock server can
// never land on another suite's API. That is not hypothetical: hardeningtest
// used PORT+1..PORT+3 and notificationtest hard-coded 4148, which between them
// occupied securitytest's, notificationtest's AND journeytest's main ports. It
// only stayed invisible because the gate runs suites one at a time.
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;

const BASE = `http://127.0.0.1:${PORT}`;
// The mock identity provider's own port. Separate from the API's, because the
// point of the exercise is that they are two different servers talking to each
// other over HTTP exactly as a council's API and Entra ID would.
const IDP_PORT = AUX(0);   // was 4114 — another suite's main port
const IDP_ISSUER = `http://127.0.0.1:${IDP_PORT}`;
const IDP_CLIENT_ID = 'lgerp-test-client';
// A stand-in for the staff web app's address. Nothing ever loads it — the test
// reads the provider's redirect out of the Location header and posts the code
// back to the API itself, which is what the browser's JavaScript does.
const IDP_REDIRECT = 'http://127.0.0.1:5199/';

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// request with an explicit token (or none)
async function req(method, p, token, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
async function login(username, password) {
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username, password }) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}

/**
 * Sign in AND, where the account is still under the server's forced
 * password-change rule, complete that change so the token can actually be used.
 *
 * Every account created through POST /api/users starts with
 * must_change_password = true, and the API now ENFORCES that flag in AuthGuard:
 * until the change is done, the session answers 403 on every route except
 * /auth/me, /auth/change-password and /auth/logout. That is correct product
 * behaviour — it is what stops a documented default credential yielding a
 * privileged token to anyone with curl — so this suite has to walk the same
 * path a real new starter walks rather than pretend the flag isn't there.
 *
 * Returns the usable token AND the password the account now has, because the
 * lockout section later signs the same account in again.
 *
 * It deliberately signs in ONCE and keeps the original token rather than logging
 * in again after the change. Two reasons: changing a password does not touch the
 * session row (AuthService.validate re-reads must_change_password on every
 * request, so the same token is live again the moment the flag clears), and
 * /api/auth/login is rate-limited per IP — at one login per test user the suite
 * sits comfortably inside that budget, at two it does not, and the whole run
 * collapses into a wall of 401s that look like permission failures.
 */
let settledPasswordSeq = 0;
async function signIn(username, password) {
  const first = await login(username, password);
  const token = first.body?.token;
  if (!token) return { token: null, password };
  const me = await req('GET', '/api/auth/me', token);
  if (!me.body?.mustChange) return { token, password };
  // The replacement is deliberately UNRELATED to the temporary one.
  //
  // It used to be `password + '9x'`, which the password policy now — correctly —
  // refuses: these accounts are `ro_user` / "Read Only" with the temporary
  // password `readonly1`, so `readonly19x` is the person's own display name with
  // two characters glued on the end, and "not built from your own name" is one
  // of the rules. The helper was encoding the exact habit the policy exists to
  // break, which is a good sign that the rule is pointed at something real.
  const next = `tin-roof-lorikeet-${++settledPasswordSeq}`;
  const changed = await req('POST', '/api/auth/change-password', token, { oldPassword: password, newPassword: next });
  return { token, password: changed.status < 300 ? next : password };
}

/* ============================================================================
 * A MOCK OPENID CONNECT PROVIDER, IN THIS PROCESS.
 *
 * It has its own RSA key pair, publishes a discovery document and a JWKS,
 * implements /authorize (including PKCE bookkeeping) and /token, and issues real
 * RS256-signed ID tokens. That is what makes the round trip below a genuine
 * end-to-end test rather than a mock of our own code calling itself.
 *
 * The `mode` switch is the important half. Every one of these is a way a real
 * verifier gets compromised, and each must be REFUSED:
 *   unknownkid — signed by a key the provider does not publish
 *   wrongkey   — the published key's `kid`, but signed with a different key
 *   algnone    — the unsigned-token attack
 *   wrongaud   — a token minted for another application
 *   wrongiss   — a token from another issuer
 *   expired    — past its `exp`
 *   replay     — a previous sign-in's token, replayed into a new flow
 * ==========================================================================*/
const b64u = (b) => Buffer.from(b).toString('base64url');

function makeIdpKey(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return { kid, privateKey, jwk: { ...jwk, kid, use: 'sig', alg: 'RS256' } };
}

const idp = {
  server: null,
  key: makeIdpKey('key-1'),
  rogue: makeIdpKey('rogue-1'),      // generated, never published in the JWKS
  mode: 'ok',
  claims: {},                        // overrides merged into the next ID token
  pending: new Map(),                // authorization code -> { nonce, challenge }
  lastIdToken: null,
  authorizeRequests: [],
  rotateKey() { this.key = makeIdpKey('key-rotated-' + crypto.randomBytes(3).toString('hex')); },
};

function signIdToken(nonce) {
  const now = Math.floor(Date.now() / 1000);
  let header = { alg: 'RS256', kid: idp.key.kid, typ: 'JWT' };
  let payload = {
    iss: IDP_ISSUER, sub: 'idp-subject-1', aud: IDP_CLIENT_ID,
    iat: now, nbf: now, exp: now + 300, nonce, ...idp.claims,
  };
  let signer = idp.key.privateKey;
  switch (idp.mode) {
    case 'algnone': header = { alg: 'none', typ: 'JWT' }; break;
    case 'unknownkid': header.kid = 'a-key-that-was-never-published'; signer = idp.rogue.privateKey; break;
    case 'wrongkey': signer = idp.rogue.privateKey; break;
    case 'wrongaud': payload.aud = 'a-different-application'; break;
    case 'wrongiss': payload.iss = 'https://evil.example/v2.0'; break;
    case 'expired': payload.iat = now - 7200; payload.nbf = now - 7200; payload.exp = now - 3600; break;
    case 'replay': return idp.lastIdToken;
    default: break;
  }
  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const sig = idp.mode === 'algnone' ? '' : b64u(crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'ascii'), signer));
  const token = `${signingInput}.${sig}`;
  if (idp.mode === 'ok') idp.lastIdToken = token;
  return token;
}

function startIdp() {
  return new Promise((resolve) => {
    idp.server = http.createServer((rq, rs) => {
      const u = new URL(rq.url, IDP_ISSUER);
      const json = (o, code = 200) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(o)); };
      if (u.pathname === '/.well-known/openid-configuration') return json({
        issuer: IDP_ISSUER,
        authorization_endpoint: `${IDP_ISSUER}/authorize`,
        token_endpoint: `${IDP_ISSUER}/token`,
        jwks_uri: `${IDP_ISSUER}/jwks`,
        end_session_endpoint: `${IDP_ISSUER}/logout`,
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
      if (u.pathname === '/jwks') return json({ keys: [idp.key.jwk] });
      if (u.pathname === '/authorize') {
        const q = Object.fromEntries(u.searchParams);
        idp.authorizeRequests.push(q);
        const code = 'code-' + crypto.randomBytes(8).toString('hex');
        idp.pending.set(code, { nonce: q.nonce, challenge: q.code_challenge, method: q.code_challenge_method });
        const sep = String(q.redirect_uri || '').includes('?') ? '&' : '?';
        rs.writeHead(302, { Location: `${q.redirect_uri}${sep}code=${encodeURIComponent(code)}&state=${encodeURIComponent(q.state || '')}` });
        return rs.end();
      }
      if (u.pathname === '/token' && rq.method === 'POST') {
        let body = '';
        rq.on('data', (c) => { body += c; });
        rq.on('end', () => {
          const p = new URLSearchParams(body);
          const rec = idp.pending.get(p.get('code'));
          if (!rec) return json({ error: 'invalid_grant', error_description: 'unknown or already-redeemed code' }, 400);
          idp.pending.delete(p.get('code'));            // authorization codes are single use
          const verifier = p.get('code_verifier') || '';
          const hashed = b64u(crypto.createHash('sha256').update(verifier).digest());
          if (rec.method !== 'S256' || hashed !== rec.challenge) return json({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400);
          if (p.get('client_id') !== IDP_CLIENT_ID) return json({ error: 'invalid_client' }, 401);
          return json({ token_type: 'Bearer', expires_in: 3600, access_token: 'at-' + crypto.randomBytes(6).toString('hex'), id_token: signIdToken(rec.nonce) });
        });
        return;
      }
      return json({ error: 'not_found' }, 404);
    });
    idp.server.listen(IDP_PORT, '127.0.0.1', resolve);
  });
}

function stopIdp() {
  return new Promise((resolve) => {
    if (!idp.server) return resolve();
    try { idp.server.closeAllConnections?.(); } catch {}
    idp.server.close(() => { idp.server = null; resolve(); });
  });
}

/** Is anything answering on the test port right now? */
async function portAnswering() {
  try { const r = await fetch(BASE + '/health'); return r.ok; } catch { return false; }
}
/** Wait (bounded) for the test port to go quiet. */
async function waitForPortFree(ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (!(await portAnswering())) return true; await sleep(300); }
  return false;
}

let apiProc = null;
/**
 * Shut the test server down and WAIT for it to actually let go of the port.
 *
 * This used to kill the process and sleep 800ms. When the suite is run twice in
 * quick succession — which is exactly what happens in a release check — the old
 * process could still be listening when the next run started. The new spawn then
 * failed to bind (stdio is 'ignore', so silently), /health answered from the OLD
 * process, and the run proceeded against a server carrying the PREVIOUS run's
 * in-memory login throttle counters. Past ~100 logins per minute per IP those
 * counters start refusing sign-ins, and the second run collapses into dozens of
 * 401s that read exactly like permission failures. Two hours of a very confusing
 * bug, so: wait for the port, and refuse to start if it is still busy.
 */
async function cleanup(admin, db) {
  try { await stopIdp(); } catch {}
  try { if (db) await db.end(); } catch {}
  try { if (apiProc) apiProc.kill(); } catch {}
  // SIGTERM is asked for first; if the server is still holding the port a few
  // seconds later, take it out. A leftover process here poisons the NEXT run.
  if (!(await waitForPortFree(5000))) { try { apiProc && apiProc.kill('SIGKILL'); } catch {} await waitForPortFree(5000); }
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  // This run's own encryption keyrings. Left behind they are harmless — they
  // decrypt a database that no longer exists — but they are key material, and
  // key material nobody is responsible for is the thing this whole change is
  // about.
  for (const f of [KEYRING, OTHER_KEYRING]) { try { fs.unlinkSync(f); } catch {} }
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP access-control self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // A leftover server from a previous run would answer /health below and quietly
  // swallow this run — see cleanup().
  if (await portAnswering()) {
    console.log(`Port ${PORT} is still busy from a previous run — waiting for it to close…`);
    if (!(await waitForPortFree())) {
      console.error(`Something is still listening on port ${PORT}. Stop it and run this again.`);
      await cleanup(admin); process.exit(2);
    }
  }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  // A direct connection to the test database, used only to read back the audit
  // trail — the audit log has no HTTP surface, and "an administrator reset is
  // audited" is a claim that has to be checked where the row actually lands.
  const db = quietPool({ connectionString: testUrl.toString() });
  /* The procurement gates below approve requisitions directly in Procurement.
     Build 48 sends them through Approvals by default (tested in mlr48test). */
  await db.query(`UPDATE property.procurement_settings SET requisition_approval=false WHERE id=1`);
  await startIdp();

  try {
    // Sign in as the seeded administrator.
    const adminLogin = await login('gloria', 'lgerp');
    const adminTok = adminLogin.body?.token;
    ok('Administrator can sign in', !!adminTok);

    // Look up role ids and create test users.
    const roles = (await req('GET', '/api/roles', adminTok)).body || [];
    const roId = roles.find((r) => r.code === 'read_only')?.id;
    const finId = roles.find((r) => r.code === 'finance_officer')?.id;
    ok('Seeded roles include Read-Only and Finance', !!roId && !!finId);
    await req('POST', '/api/users', adminTok, { username: 'ro_user', password: 'readonly1', displayName: 'Read Only', roleId: roId });
    await req('POST', '/api/users', adminTok, { username: 'fin_user', password: 'finance1', displayName: 'Finance', roleId: finId });
    const ro = await signIn('ro_user', 'readonly1');
    const roTok = ro.token;
    // signIn replaces a must-change password, so the one that still works is the
    // one it came back with. Section 21 signs in as this account again.
    const roPassword = ro.password;
    const finTok = (await signIn('fin_user', 'finance1')).token;
    ok('Read-Only and Finance users can sign in', !!roTok && !!finTok);

    section('1. No token is rejected (authentication required)');
    ok('Unauthenticated read is 401', (await req('GET', '/api/rates/assessments', null)).status === 401);
    ok('Unauthenticated write is 401', (await req('POST', '/api/customers', null, { kind: 'person', first_name: 'X', last_name: 'Y' })).status === 401);

    section('2. Read-Only can READ across modules');
    ok('Read-Only can list assessments (rates.view)', (await req('GET', '/api/rates/assessments', roTok)).status === 200);
    ok('Read-Only can read the property grid', (await req('GET', '/api/grid/ALL_PROPERTIES', roTok)).status === 200);
    ok('Read-Only can read rates config', (await req('GET', '/api/rates/categories', roTok)).status === 200);

    section('3. Read-Only is BLOCKED (403) from every kind of write');
    const blocked = [
      ['POST', '/api/customers', { kind: 'person', first_name: 'A', last_name: 'B' }, 'create a customer'],
      ['POST', '/api/properties', { formatted_address: 'x' }, 'create a property'],
      ['POST', '/api/registers/suburbs', { name: 'X', postcode: '2000' }, 'create a suburb'],
      ['POST', '/api/metadata/entities/property/fields', { code: 'x', label: 'X', dataType: 'string' }, 'add a custom field'],
      ['POST', '/api/rates/levy-run', { financialYearId: '00000000-0000-0000-0000-000000000000' }, 'run a levy'],
      ['POST', '/api/rates/receipts', { amount: 1 }, 'take a receipt'],
      ['POST', '/api/rates/years', { code: '2099/00' }, 'change rates configuration'],
      ['POST', '/api/rates/gl/post', { preview: true }, 'post to the general ledger'],
      ['POST', '/api/property-ops/consolidate', { parcelIds: [] }, 'consolidate parcels'],
      ['POST', '/api/imports/records', { entity: 'property', rows: [] }, 'import records'],
    ];
    for (const [m, p, b, label] of blocked) {
      const r = await req(m, p, roTok, b);
      ok(`Read-Only cannot ${label}`, r.status === 403, `got ${r.status}`);
    }

    section('4. Finance role boundaries hold');
    ok('Finance cannot run a levy (needs rates.levy)', (await req('POST', '/api/rates/levy-run', finTok, { financialYearId: '00000000-0000-0000-0000-000000000000' })).status === 403);
    ok('Finance cannot change rates configuration', (await req('POST', '/api/rates/years', finTok, { code: '2099/00' })).status === 403);
    ok('Finance cannot create a property', (await req('POST', '/api/properties', finTok, { formatted_address: 'x' })).status === 403);
    // Finance HAS rates.receipt — the receipt endpoint must not be a permission block (it may 400 on a bad body, but never 403).
    ok('Finance is NOT permission-blocked from receipting', (await req('POST', '/api/rates/receipts', finTok, { amount: 1 })).status !== 403);

    section('4b. Grid views respect per-module permissions');
    // a custom role that can only VIEW property — not customers or rates
    const propRole = await req('POST', '/api/roles', adminTok, { name: 'Property Viewer Test', permissions: ['property.view'] });
    const propRoleId = propRole.body?.id;
    ok('Custom property-only role created', !!propRoleId);
    await req('POST', '/api/users', adminTok, { username: 'prop_user', password: 'property1', displayName: 'Prop Viewer', roleId: propRoleId });
    const propTok = (await signIn('prop_user', 'property1')).token;
    ok('Property-only user can read the property grid', (await req('GET', '/api/grid/ALL_PROPERTIES', propTok)).status < 300);
    ok('Property-only user is BLOCKED from the customers grid (403)', (await req('GET', '/api/grid/ALL_CUSTOMERS', propTok)).status === 403);
    ok('Property-only user is BLOCKED from the assessments grid (403)', (await req('GET', '/api/grid/ALL_ASSESSMENTS', propTok)).status === 403);
    ok('Property-only user is BLOCKED from exporting the customers grid (403)', (await req('GET', '/api/grid/ALL_CUSTOMERS/export.csv', propTok)).status === 403);
    ok('Read-Only user (holds customers.view) CAN read the customers grid', (await req('GET', '/api/grid/ALL_CUSTOMERS', roTok)).status < 300);

    // Import/export must respect the TARGET entity's module, not a fixed 'property'.
    const pEditRole = await req('POST', '/api/roles', adminTok, { name: 'Property Editor Test', permissions: ['property.edit', 'property.view'] });
    await req('POST', '/api/users', adminTok, { username: 'pedit_user', password: 'pedit123', displayName: 'Prop Editor', roleId: pEditRole.body?.id });
    const pEditTok = (await signIn('pedit_user', 'pedit123')).token;
    ok('Property user BLOCKED from exporting CUSTOMERS via the import API (403)', (await req('GET', '/api/imports/export/customer', propTok)).status === 403);
    ok('Property user BLOCKED from importing customer records (403)', (await req('POST', '/api/imports/records', propTok, { entity: 'customer', rows: [] })).status === 403);
    ok('Property user CAN export PROPERTIES via the import API', (await req('GET', '/api/imports/export/property', propTok)).status < 300);
    ok('Even a property-EDIT user cannot export customers via imports (per-entity gate)', (await req('GET', '/api/imports/export/customer', pEditTok)).status === 403);
    // Metadata mutations now require admin.config (property.edit is not enough).
    ok('Property-EDIT user cannot configure fields (admin.config required, 403)', (await req('POST', '/api/metadata/entities/property/fields', pEditTok, { code: 'x_hard', formLabel: 'X', dataType: 'text' })).status === 403);
    ok('Property-EDIT user cannot rewrite a numbering sequence (admin.config, 403)', (await req('PATCH', '/api/metadata/sequences/RATE_ASSESSMENT_NUMBER', pEditTok, { prefix: 'X' })).status === 403);

    section('4b2. Renaming a role does not silently empty it');
    /* `permissions` was written unconditionally from `dto.permissions || []`, so
     * a caller that did not resend the array wrote an EMPTY one and stripped
     * every access right the role carried. It sits beside `mfa_required`, which
     * was already COALESCE'd for exactly the reason written above it — a caller
     * that does not know about a column must not silently clear it — and
     * `permissions` is the same shape with a wider blast radius: it is not one
     * account, it is everybody in the role, and what they lose is their work.
     *
     * It can only ever REMOVE access, never grant it, which is why it is the
     * mild member of this family. But a role emptied by a rename is a lockout,
     * and the people it locks out are told "403" rather than "your role was
     * emptied", so nobody looks at the role.
     *
     * What is asserted is not the column but the CONSEQUENCE: a user in the role
     * can still reach a route those permissions gate after the rename. */
    const renRole = await req('POST', '/api/roles', adminTok, { name: 'Rename Test', description: 'Holds one permission', permissions: ['property.view'] });
    const renRoleId = renRole.body?.id;
    await req('POST', '/api/users', adminTok, { username: 'rename_user', password: 'rename123', displayName: 'Rename Subject', roleId: renRoleId });
    const renTok = (await signIn('rename_user', 'rename123')).token;
    const renPerms = async () => ((await req('GET', '/api/roles', adminTok)).body || []).find((x) => x.id === renRoleId);
    ok('A role holding one permission is created, and somebody in it can reach the route it gates',
      !!renRoleId && (await req('GET', '/api/grid/ALL_PROPERTIES', renTok)).status < 300, `roleId ${renRoleId}`);

    // The save the screen makes when only the name has been typed over.
    const renamed = await req('POST', '/api/roles', adminTok, { id: renRoleId, name: 'Rename Test (renamed)' });
    ok('The role can be renamed without resending its permissions', renamed.status < 300, `status ${renamed.status}`);
    ok('…and the rename really landed, so the assertions below are about the save and not about nothing happening',
      (await renPerms())?.name === 'Rename Test (renamed)', (await renPerms())?.name);
    ok('…the permissions the role carried are still on it',
      JSON.stringify((await renPerms())?.permissions) === JSON.stringify(['property.view']),
      JSON.stringify((await renPerms())?.permissions));
    ok('…and the person in that role can STILL reach the route those permissions gate, which is the half that would have been felt',
      (await req('GET', '/api/grid/ALL_PROPERTIES', renTok)).status < 300);

    // …and the array is still writable, or the three checks above would pass on a
    // save that had simply stopped writing permissions at all.
    const emptied = await req('POST', '/api/roles', adminTok, { id: renRoleId, name: 'Rename Test (renamed)', permissions: [] });
    ok('A save that DOES send an empty permission list empties the role — the guard preserves silence, it does not ignore instructions',
      emptied.status < 300 && ((await renPerms())?.permissions || []).length === 0,
      JSON.stringify((await renPerms())?.permissions));
    ok('…and then, and only then, the person in it is refused the route',
      (await req('GET', '/api/grid/ALL_PROPERTIES', renTok)).status === 403);

    section('4c. Generic attachments are authorised per owning module (no data leak)');
    // Admin attaches a document to a (sensitive) hardship application record.
    const hardRec = '11111111-2222-3333-4444-555555555555';
    const up = await req('POST', '/api/attachments', adminTok, { entityCode: 'hardship_application', recordId: hardRec, fileName: 'bank-statement.txt', contentType: 'text/plain', dataBase64: Buffer.from('SECRET financials', 'utf8').toString('base64') });
    const attId = up.body?.id;
    ok('Administrator can attach a document to a hardship application', up.status < 300 && !!attId);
    // A property-only user (no rates permission) must NOT reach hardship documents.
    ok('Property-only user BLOCKED from listing hardship documents (403)', (await req('GET', `/api/attachments?entityCode=hardship_application&recordId=${hardRec}`, propTok)).status === 403);
    ok('Property-only user BLOCKED from downloading a hardship document (403)', (await req('GET', `/api/attachments/${attId}/download`, propTok)).status === 403);
    ok('Property-only user BLOCKED from deleting a hardship document (403)', (await req('DELETE', `/api/attachments/${attId}`, propTok)).status === 403);
    ok('Property-only user BLOCKED from attaching to a hardship application (403)', (await req('POST', '/api/attachments', propTok, { entityCode: 'hardship_application', recordId: hardRec, fileName: 'x.txt', contentType: 'text/plain', dataBase64: 'eA==' })).status === 403);
    // The same user CAN reach documents in a module they DO hold (property.view).
    ok('Property-only user CAN list property documents (property.view)', (await req('GET', `/api/attachments?entityCode=property&recordId=${hardRec}`, propTok)).status < 300);
    // Unmapped entity types fail closed — even for the administrator.
    ok('An unmapped entity type is refused even for the administrator (fail-closed)', (await req('GET', `/api/attachments?entityCode=made_up_entity&recordId=${hardRec}`, adminTok)).status === 403);
    // Active-content uploads (stored-XSS vectors) are rejected.
    ok('An HTML upload is rejected', (await req('POST', '/api/attachments', adminTok, { entityCode: 'hardship_application', recordId: hardRec, fileName: 'x.html', contentType: 'text/html', dataBase64: Buffer.from('<script>1</script>').toString('base64') })).status >= 400);
    ok('An SVG upload is rejected', (await req('POST', '/api/attachments', adminTok, { entityCode: 'hardship_application', recordId: hardRec, fileName: 'x.svg', contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg/>').toString('base64') })).status >= 400);
    // Download is forced to a non-rendering attachment with no MIME sniffing.
    const dl = await fetch(BASE + `/api/attachments/${attId}/download`, { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + adminTok } });
    ok('A hardship document downloads as a non-rendering attachment', /attachment/i.test(dl.headers.get('content-disposition') || '') && dl.headers.get('x-content-type-options') === 'nosniff');
    // A malformed (non-UUID) id is a clean 4xx, not a 500 leaking internals.
    ok('A malformed attachment id is a clean client error (no 500)', (await req('GET', '/api/attachments/not-a-uuid/download', adminTok)).status < 500);

    section('4d. Tenant council code is validated (no connection-string injection / cross-tenant fallback)');
    async function loginWithCouncil(code) {
      const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': code }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
      const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
      return { status: r.status, body: j };
    }
    const inject = await loginWithCouncil('demo?host=attacker.example&sslmode=disable');
    ok('A council code with injection characters is rejected (400, no 500)', inject.status === 400);
    ok('The injection attempt did not leak internal error detail', !/postgres|connect|ECONN|password|stack/i.test(JSON.stringify(inject.body || {})));
    const ghost = await loginWithCouncil('GHOST');
    ok('An unknown (valid-charset) council fails closed — no fallback DB (404)', ghost.status === 404);
    ok('A known council still signs in normally', (await loginWithCouncil('DEMO')).body?.token ? true : false);
    // Single-tenant install (one council in the registry): a request with NO
    // X-Council-Code header still resolves to DEFAULT_COUNCIL. In a MULTI-council
    // deployment the same missing header fails closed instead (see resolveCouncilCode).
    const noHeader = await fetch(BASE + '/api/config', { headers: { 'Authorization': 'Bearer ' + adminTok } });
    ok('Single-tenant install still resolves a header-less request', noHeader.status === 200, `status ${noHeader.status}`);

    section('4e. Download links use short-lived, GET-only tickets (no session token in URLs)');
    // The long-lived session token must NOT authenticate via the URL any more.
    const viaSessionInUrl = await fetch(BASE + `/api/certificates/types?token=${encodeURIComponent(adminTok)}`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A session token in the URL is REJECTED (401)', viaSessionInUrl.status === 401);
    // A minted download ticket authenticates a GET file/print link.
    const ticketRes = await req('GET', '/api/auth/download-ticket', adminTok);
    const ticket = ticketRes.body?.ticket;
    ok('An authenticated user can mint a download ticket', !!ticket);
    const viaTicket = await fetch(BASE + `/api/certificates/types?dl=${encodeURIComponent(ticket)}`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A download ticket authenticates a GET link', viaTicket.status === 200);
    // The ticket is GET-only — it can never be used to change data.
    const ticketWrite = await fetch(BASE + `/api/properties?dl=${encodeURIComponent(ticket)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ formatted_address: 'hack' }) });
    ok('A download ticket cannot be used for a write (401)', ticketWrite.status === 401);
    // A tampered ticket is rejected.
    const tampered = await fetch(BASE + `/api/certificates/types?dl=${encodeURIComponent(ticket + 'x')}`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A tampered download ticket is rejected (401)', tampered.status === 401);
    // The ticket is still permission-scoped: a property-only user's ticket can't read certificates? (certificates need property.view — propTok HAS it, so use a customers-only gate instead)
    const roTicket = (await req('GET', '/api/auth/download-ticket', roTok)).body?.ticket;
    const roViaTicket = await fetch(BASE + `/api/grid/ALL_PROPERTIES/export.csv?dl=${encodeURIComponent(roTicket)}`, { headers: { 'X-Council-Code': 'DEMO' } });
    ok('A ticket carries the user\'s own permissions (read-only CAN export a grid they can view)', roViaTicket.status < 300);

    // -----------------------------------------------------------------------
    section('4f. Statutory actions require their own permission (segregation of duties)');
    // A role that can fully EDIT HR/people records but is NOT granted the
    // statutory permissions must still be blocked from approving pay, lodging STP,
    // submitting salary rounds or running a data migration.
    const peRole = await req('POST', '/api/roles', adminTok, { name: 'People Editor Test', permissions: ['people.view', 'people.edit'] });
    await req('POST', '/api/users', adminTok, { username: 'pe_user', password: 'people123', displayName: 'People Editor', roleId: peRole.body?.id });
    const peTok = (await signIn('pe_user', 'people123')).token;
    const DUMMY = '00000000-0000-0000-0000-000000000000';
    ok('People-editor CAN read pay runs (people.view)', (await req('GET', '/api/payroll/runs', peTok)).status === 200);
    ok('People-editor CANNOT approve a pay run (needs payroll.approve)', (await req('POST', `/api/payroll/runs/${DUMMY}/approve`, peTok)).status === 403);
    ok('People-editor CANNOT submit a salary round (needs salary.submit)', (await req('POST', `/api/salary/rounds/${DUMMY}/submit`, peTok)).status === 403);
    // `record-lodgement`, not `lodge`. Migration 0251 removed the route that set
    // status='lodged' against a fabricated submission id, because nothing was ever
    // sent to the ATO and a green "Lodged" chip over an invented reference is a
    // false record of compliance. Recording a lodgement the council really made
    // through its own channel is still the statutory act, so it still needs
    // stp.lodge. Naming the live route matters twice over: the companion check
    // below was passing on a 404 from a route that no longer exists, which is a
    // permission test proving nothing.
    ok('People-editor CANNOT record an STP lodgement (needs stp.lodge)', (await req('POST', `/api/stp/events/${DUMMY}/record-lodgement`, peTok)).status === 403);
    ok('People-editor CANNOT finalise STP (needs stp.lodge)', (await req('POST', '/api/stp/finalise', peTok, { financialYear: '2026' })).status === 403);
    ok('People-editor CANNOT run a data migration (needs migration.run)', (await req('POST', '/api/migration/accounts', peTok, { rows: [], preview: true })).status === 403);
    // Granting the statutory permission lifts the block (the action may then 404/400
    // on a dummy id, but must never be permission-blocked with a 403).
    const paRole = await req('POST', '/api/roles', adminTok, { name: 'Payroll Approver Test', permissions: ['people.view', 'payroll.approve', 'stp.lodge'] });
    await req('POST', '/api/users', adminTok, { username: 'pa_user', password: 'payroll123', displayName: 'Payroll Approver', roleId: paRole.body?.id });
    const paTok = (await signIn('pa_user', 'payroll123')).token;
    ok('Granting payroll.approve lifts the block (approve is not 403)', (await req('POST', `/api/payroll/runs/${DUMMY}/approve`, paTok)).status !== 403);
    ok('Granting stp.lodge lifts the block (recording a lodgement is not 403)', (await req('POST', `/api/stp/events/${DUMMY}/record-lodgement`, paTok)).status !== 403);
    ok('Administrator (wildcard) is never blocked from approving', (await req('POST', `/api/payroll/runs/${DUMMY}/approve`, adminTok)).status !== 403);

    // -----------------------------------------------------------------------
    section('4g. The Google Maps key is served only to map-bearing roles');
    const cfgdb = quietPool({ connectionString: testUrl.toString() });
    await cfgdb.query(`UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{maps}', '{"provider":"google","googleApiKey":"TESTKEY-DEMO-123","defaultZoom":12}'::jsonb, true)`);
    const adminCfg = (await req('GET', '/api/config', adminTok)).body;
    ok('Administrator receives the configured Maps key', adminCfg?.maps?.googleApiKey === 'TESTKEY-DEMO-123', JSON.stringify(adminCfg?.maps?.googleApiKey));
    const peCfg = (await req('GET', '/api/config', peTok)).body;
    ok('People-editor (no map permission) does NOT receive the Maps key', !peCfg?.maps?.googleApiKey, JSON.stringify(peCfg?.maps?.googleApiKey));
    ok('People-editor falls back to the keyless OSM basemap', peCfg?.maps?.provider === 'osm', JSON.stringify(peCfg?.maps?.provider));
    const roCfg = (await req('GET', '/api/config', roTok)).body;
    ok('A property-viewing role still receives the Maps key', roCfg?.maps?.googleApiKey === 'TESTKEY-DEMO-123', JSON.stringify(roCfg?.maps?.googleApiKey));
    await cfgdb.end();

    // -----------------------------------------------------------------------
    section('4h. Four-tier module access is enforced (read / edit / delete / admin)');
    // Knowledge Base is a plain @PermModule('kb') module: reads need kb.view,
    // add/edit needs kb.edit, and DELETE now needs kb.delete — so "add & edit"
    // must NOT confer delete. A module Administrator (kb.*) gets everything.
    async function mkRole(name, perms) { return (await req('POST', '/api/roles', adminTok, { name, permissions: perms })).body?.id; }
    async function mkUser(username, roleId) { await req('POST', '/api/users', adminTok, { username, password: 'tiertest1', displayName: username, roleId }); return (await signIn(username, 'tiertest1')).token; }
    const kbReadTok = await mkUser('kb_read', await mkRole('KB Read Only', ['kb.view']));
    const kbEditTok = await mkUser('kb_edit', await mkRole('KB Add & Edit', ['kb.view', 'kb.edit']));
    const kbDelTok = await mkUser('kb_del', await mkRole('KB Add, Edit & Delete', ['kb.view', 'kb.edit', 'kb.delete']));
    const kbAdminTok = await mkUser('kb_admin', await mkRole('KB Administrator', ['kb.*']));

    // Read-only tier
    ok('Read-only tier CAN read (kb.view)', (await req('GET', '/api/kb/categories', kbReadTok)).status === 200);
    ok('Read-only tier CANNOT add/edit (needs kb.edit)', (await req('POST', '/api/kb/categories', kbReadTok, { name: 'RO cat' })).status === 403);
    ok('Read-only tier CANNOT delete (needs kb.delete)', (await req('DELETE', `/api/kb/categories/${DUMMY}`, kbReadTok)).status === 403);

    // Add & Edit tier — can create, but the KEY new distinction: cannot delete
    const catA = await req('POST', '/api/kb/categories', kbEditTok, { name: 'Editor tier cat' });
    ok('Add/Edit tier CAN add (kb.edit)', (catA.status === 200 || catA.status === 201) && !!catA.body?.id, `status ${catA.status}`);
    ok('Add/Edit tier CANNOT delete (delete tier required)', (await req('DELETE', `/api/kb/categories/${catA.body.id}`, kbEditTok)).status === 403);

    // Delete tier — can delete what the editor could not
    ok('Delete tier CAN delete (kb.delete)', (await req('DELETE', `/api/kb/categories/${catA.body.id}`, kbDelTok)).status < 300);

    // Administrator tier (kb.*) — full control incl. add and delete
    const catB = await req('POST', '/api/kb/categories', kbAdminTok, { name: 'Admin tier cat' });
    ok('Administrator tier CAN add', (catB.status === 200 || catB.status === 201) && !!catB.body?.id, `status ${catB.status}`);
    ok('Administrator tier CAN delete', (await req('DELETE', `/api/kb/categories/${catB.body.id}`, kbAdminTok)).status < 300);

    // -----------------------------------------------------------------------
    section('4i. Rates is EIGHT permissions, not one');
    // The staff app used to decide the whole Rates module on `rates.view`, so a
    // Read-Only officer was shown all thirty Rates screens with every action
    // button live — Run Levy, Take Receipt, Post to GL — and every one of them
    // answered 403. The screens now gate each action on the permission the API
    // actually enforces; these checks pin down what that is, so the two cannot
    // drift apart again.
    const ratesViewTok = await mkUser('rates_view', await mkRole('Rates Read Only', ['rates.view']));
    const ratesEditTok = await mkUser('rates_edit', await mkRole('Rates Add & Edit', ['rates.view', 'rates.edit']));
    const ratesLevyTok = await mkUser('rates_levy', await mkRole('Rates Levy Officer', ['rates.view', 'rates.levy']));

    ok('Rates read-only CAN list assessments', (await req('GET', '/api/rates/assessments', ratesViewTok)).status === 200);
    const ratesBlocked = [
      ['POST', '/api/rates/levy-run', { financialYearId: DUMMY }, 'run a levy', 'rates.levy'],
      ['POST', '/api/rates/eofy', {}, 'roll the financial year over', 'rates.levy'],
      ['POST', '/api/rates/receipts', { amount: 1 }, 'take a receipt', 'rates.receipt'],
      ['POST', '/api/rates/dd-run', { preview: true }, 'process a direct-debit run', 'rates.receipt'],
      ['POST', `/api/rates/assessments/${DUMMY}/transactions`, { type: 'writeoff', amount: 1 }, 'post a write-off', 'rates.writeoff'],
      ['POST', '/api/rates/recovery/action', { assessmentId: DUMMY, stage: 'reminder' }, 'record a recovery action', 'rates.writeoff'],
      ['POST', `/api/rates/assessments/${DUMMY}/refund`, { amount: 1 }, 'refund a credit', 'rates.refund'],
      ['POST', '/api/rates/hardship', { assessmentId: DUMMY }, 'log a hardship application', 'rates.hardship'],
      ['POST', '/api/rates/gl/post', { preview: true }, 'post to the general ledger', 'rates.gl'],
      ['POST', `/api/rates/assessments/${DUMMY}/exemption`, { rateable: false }, 'grant an exemption', 'rates.config'],
      ['POST', '/api/rates/reconcile/apply', { open: [], close: [] }, 'open/close assessments', 'rates.config'],
    ];
    for (const [m, p, b, label, perm] of ratesBlocked) {
      ok(`Rates read-only cannot ${label} (needs ${perm})`, (await req(m, p, ratesViewTok, b)).status === 403);
    }
    // "Read & add/edit" is the tier the UI was most misleading about: it can
    // maintain the configuration, but NONE of the money actions.
    ok('Rates add/edit CAN maintain rates configuration', (await req('POST', '/api/rates/years', ratesEditTok, { code: '2098/99', startDate: '2098-07-01', endDate: '2099-06-30' })).status !== 403);
    for (const [m, p, b, label, perm] of ratesBlocked) {
      ok(`Rates add/edit STILL cannot ${label} (needs ${perm})`, (await req(m, p, ratesEditTok, b)).status === 403);
    }
    ok('Rates read-only cannot change rates configuration (needs rates.edit)', (await req('POST', '/api/rates/years', ratesViewTok, { code: '2097/98' })).status === 403);
    // Granting the specific permission lifts exactly that block and no other.
    ok('Granting rates.levy lifts the levy block (not 403)', (await req('POST', '/api/rates/levy-run', ratesLevyTok, { financialYearId: DUMMY })).status !== 403);
    ok('…but a levy officer still cannot take a receipt', (await req('POST', '/api/rates/receipts', ratesLevyTok, { amount: 1 })).status === 403);
    ok('…and still cannot post to the general ledger', (await req('POST', '/api/rates/gl/post', ratesLevyTok, { preview: true })).status === 403);

    // -----------------------------------------------------------------------
    section('4j. Register row actions are refused, not just hidden');
    // The Customers and Property registers took their cog-menu actions straight
    // from the grid metadata and showed every one to everybody, so a Read-Only
    // user was offered Edit, Delete, Merge and Generate Password. The menu is
    // filtered now; these checks are the other half — the server refuses them
    // whatever the menu shows.
    const custViewTok = await mkUser('cust_view', await mkRole('Customers Read Only', ['customers.view']));
    ok('Customers read-only CAN read the customers grid', (await req('GET', '/api/grid/ALL_CUSTOMERS', custViewTok)).status === 200);
    const custBlocked = [
      ['POST', '/api/customers', { kind: 'person', first_name: 'A', last_name: 'B' }, 'create a customer'],
      ['PATCH', `/api/customers/${DUMMY}`, { first_name: 'X' }, 'edit a customer'],
      ['DELETE', `/api/customers/${DUMMY}`, null, 'delete a customer'],
      ['POST', `/api/customers/${DUMMY}/merge`, { sourceIds: [DUMMY] }, 'merge duplicates'],
      ['POST', `/api/customers/${DUMMY}/portal-password`, {}, 'generate a resident-app password'],
      ['POST', `/api/customers/${DUMMY}/sms`, { body: 'hi' }, 'send an SMS'],
    ];
    for (const [m, p, b, label] of custBlocked) {
      ok(`Customers read-only cannot ${label}`, (await req(m, p, custViewTok, b || undefined)).status === 403);
    }
    ok('Property read-only cannot delete a property', (await req('DELETE', `/api/properties/${DUMMY}`, propTok)).status === 403);
    ok('Property read-only cannot subdivide', (await req('POST', '/api/property-ops/subdivide/torrens', propTok, { propertyId: DUMMY, lots: [] })).status === 403);
    // Merging is its own permission even for someone who CAN edit customers.
    const custEditTok = await mkUser('cust_edit', await mkRole('Customers Add & Edit', ['customers.view', 'customers.edit']));
    // `consentGiven` is a legal attestation the server enforces on create — the
    // read-only checks above omit it deliberately (they must be refused by the
    // PERMISSION, before any validation runs), but the positive case has to send it.
    const custCreate = await req('POST', '/api/customers', custEditTok, { kind: 'person', first_name: 'Tier', last_name: 'Test', mobile: '0400000777', email: 'tier.test@example.com', consentGiven: true });
    ok('Customers add/edit CAN create a customer', custCreate.status < 300, `status ${custCreate.status}`);
    ok('Customers add/edit still cannot merge duplicates (needs customers.merge)', (await req('POST', `/api/customers/${DUMMY}/merge`, custEditTok, { sourceIds: [DUMMY] })).status === 403);

    // -----------------------------------------------------------------------
    section('4k. Service-request CONFIGURATION is requests.admin, not requests.edit');
    // `requests.admin` is offered in the role editor as "Configure workflows &
    // types". The staff screens for the request-type catalogue, the workflows
    // and the AI intake settings are gated on it (they used to be gated on plain
    // edit, so any officer with "Read & add/edit" could rewrite the catalogue
    // every resident chooses from). The AI intake configuration is the part the
    // API enforces today.
    const srEditTok = await mkUser('sr_edit', await mkRole('SR Add & Edit', ['requests.view', 'requests.edit']));
    const srAdminTok = await mkUser('sr_admin', await mkRole('SR Administrator', ['requests.view', 'requests.edit', 'requests.admin']));
    ok('SR add/edit CAN read the request-type catalogue', (await req('GET', '/api/sr/types', srEditTok)).status === 200);
    ok('SR add/edit cannot configure AI intake (needs requests.admin)', (await req('POST', '/api/sr/ai/config', srEditTok, { provider: 'anthropic' })).status === 403);
    ok('Granting requests.admin lifts the AI-intake block (not 403)', (await req('POST', '/api/sr/ai/config', srAdminTok, { provider: 'anthropic' })).status !== 403);

    // -----------------------------------------------------------------------
    section('4l. The published low-code runtime needs lowcode.run');
    // Reports and the administrator-defined custom menu items run PUBLISHED
    // metadata queries and screens. Both were offered to every signed-in user by
    // the staff menu, with no permission check on either side. The menu now
    // requires `lowcode.run`; these check the server agrees.
    const noLowTok = await mkUser('nolow_user', await mkRole('No Low-Code', ['customers.view']));
    const lowRunTok = await mkUser('lowrun_user', await mkRole('Low-Code Runtime', ['customers.view', 'lowcode.run']));
    ok('Without lowcode.run the published SCREEN list is refused (403)', (await req('GET', '/api/meta/runtime/screens', noLowTok)).status === 403);
    ok('Without lowcode.run a screen SUBMISSION is refused (403)', (await req('POST', '/api/meta/runtime/screens/anything/submit', noLowTok, {})).status === 403);
    ok('Without lowcode.run a published QUERY is refused (403)', (await req('GET', '/api/meta/runtime/queries/anything', noLowTok)).status === 403);
    ok('With lowcode.run the published screen list is not permission-blocked', (await req('GET', '/api/meta/runtime/screens', lowRunTok)).status !== 403);

    // -----------------------------------------------------------------------
    section('4m. "Set Up Your Council" needs migration.run, not admin.config');
    // The migration wizard's menu entry was gated on admin.config while every
    // load step requires migration.run, so a configuration administrator could
    // walk the whole wizard, map their columns, press Load and only then be told
    // no. The menu entry (and the Load button) now ask for migration.run.
    const cfgAdminTok = await mkUser('cfg_admin', await mkRole('Config Administrator', ['admin.config', 'finance.view']));
    const migTok = await mkUser('mig_user', await mkRole('Migration Officer', ['admin.config', 'finance.view', 'migration.run']));
    ok('Config administrator CAN read the migration plan', (await req('GET', '/api/migration/plan', cfgAdminTok)).status === 200);
    ok('Config administrator cannot LOAD accounts (needs migration.run)', (await req('POST', '/api/migration/accounts', cfgAdminTok, { rows: [], preview: true })).status === 403);
    ok('Config administrator cannot LOAD assessments (needs migration.run)', (await req('POST', '/api/migration/assessments', cfgAdminTok, { rows: [], preview: true })).status === 403);
    ok('Granting migration.run lifts the load block (not 403)', (await req('POST', '/api/migration/accounts', migTok, { rows: [], preview: true })).status !== 403);

    /* ======================================================================
     * 4n. THE EIGHTEEN PERMISSIONS NOTHING EVER REFUSED.
     *
     * An audit of the 81 permissions the API enforces found eighteen that were
     * only ever driven by a user who HELD them. Every suite that touches them
     * signs in as an administrator (or builds a role carrying the permission on
     * purpose, which procurementtest and pentest both do), so the tests prove
     * the FEATURE works and say nothing whatever about the gate. Delete the
     * `@RequirePermission('procurement.approve')` off the approve route and not
     * one check in this folder goes red — the separation of duties that stops
     * the officer who raised a requisition approving it would simply be gone,
     * silently, and the release would ship green.
     *
     * THE SHAPE OF EVERY CASE HERE IS THE SAME, AND THE SECOND HALF IS THE
     * POINT: a role that holds everything needed to REACH the screen but not
     * the permission under test is refused, and then the very same call is made
     * by a role that differs only by that one permission and is NOT refused.
     * Without the second half a 403 proves nothing — a mistyped URL, a
     * non-existent record, a body that fails validation and a route that is
     * broken for everybody all look identical from the outside.
     *
     * Four roles, arranged as a ladder so each rung is the one below it plus the
     * permissions being tested:
     *
     *   OUTSIDER  finance.view only          — for the `.view` gates
     *   VIEWER    every `<module>.view`      — for the `.edit` gates
     *   EDITOR    VIEWER + every `.edit`     — for the elevated gates
     *   APPROVER  EDITOR + the elevated five — the positive control
     *
     * Where a positive case needs fixtures this suite has no business building
     * (a bookable venue, a permit type, a range voucher), the granted call is
     * asserted to reach the HANDLER — the handler's own refusal, quoted — rather
     * than counted as a 2xx it cannot honestly reach. A 400 saying "A booking
     * needs a venue" is the guard having let the request through; that is the
     * claim being made.
     * ==================================================================== */
    section('4n. Eighteen permissions that were only ever exercised by somebody who held them');

    const VIEWS = ['procurement.view', 'notifications.view', 'assets.view', 'permits.view',
      'appointments.view', 'messaging.view', 'venue.view', 'finance.view', 'privacy.view'];
    const EDITS = ['procurement.edit', 'notifications.edit', 'assets.edit', 'permits.edit',
      'appointments.edit', 'messaging.edit', 'venue.edit', 'finance.edit',
      'privacy.assess', 'privacy.execute'];
    // The five that are meant to sit in fewer hands than the module they belong
    // to, plus finance.delete — which the guard derives for a DELETE and which
    // `finance.edit` deliberately does NOT confer (see the chart-of-accounts
    // checks below).
    // finance.coa (migration 0328): the chart of accounts is no longer part of
    // add & edit, for the reason finance.delete is not.
    const ELEVATED = ['procurement.approve', 'notifications.send', 'notifications.admin',
      'privacy.hold', 'admin.health', 'finance.delete', 'finance.coa'];

    const outsiderTok = await mkUser('gate_outsider', await mkRole('Gate Outsider', ['finance.view']));
    const viewerTok = await mkUser('gate_viewer', await mkRole('Gate Module Viewer', VIEWS));
    const editorTok = await mkUser('gate_editor', await mkRole('Gate Module Editor', [...VIEWS, ...EDITS]));
    const approverTok = await mkUser('gate_approver', await mkRole('Gate Module Approver', [...VIEWS, ...EDITS, ...ELEVATED]));
    ok('Four ladder roles were created and can all sign in',
      !!outsiderTok && !!viewerTok && !!editorTok && !!approverTok);

    /** A 403 that names the permission the guard was looking for.
     *  AuthGuard answers "You don't have permission to do this (x.y required)",
     *  so the message is the difference between a permission refusal and a 403
     *  raised by a service for some reason of its own. */
    const refusedFor = async (label, perm, method, p, tok, body) => {
      const r = await req(method, p, tok, body);
      ok(label, r.status === 403 && String(r.body?.message || '').includes(`${perm} required`),
        `HTTP ${r.status} — ${r.body?.message || ''}`);
      return r;
    };
    /** The same call, by the role that differs only by that permission. */
    const allowed = async (label, method, p, tok, body, expect2xx = true) => {
      const r = await req(method, p, tok, body);
      ok(label, expect2xx ? r.status < 300 : r.status !== 403, `HTTP ${r.status} — ${r.body?.message || ''}`);
      return r;
    };

    // ---- 1. procurement.approve — the separation of duties in purchasing ----
    // The permission that stops the officer who raised a requisition approving
    // their own spend. Six routes carry it; `db/procurementtest.js` builds a role
    // that HOLDS it and drives the whole workflow through, so until now nothing
    // anywhere asked what happens to somebody who does not.
    const mkReq = async (title) => {
      const created = await req('POST', '/api/procurement/requisitions', editorTok, { title, justification: 'Access-control fixture' });
      if (created.body?.id) await req('POST', `/api/procurement/requisitions/${created.body.id}/submit`, editorTok);
      return created.body?.id;
    };
    const reqToApprove = await mkReq('Separation of duties — approve');
    const reqToReject = await mkReq('Separation of duties — reject');
    ok('A procurement officer (procurement.view + procurement.edit) can raise and submit a requisition',
      !!reqToApprove && !!reqToReject && (await req('GET', `/api/procurement/requisitions/${reqToApprove}`, viewerTok)).body?.status === 'submitted');
    await refusedFor('The officer who raised the requisition cannot approve it (needs procurement.approve)',
      'procurement.approve', 'POST', `/api/procurement/requisitions/${reqToApprove}/approve`, editorTok);
    await refusedFor('…nor reject it, which is the same decision with the other answer',
      'procurement.approve', 'POST', `/api/procurement/requisitions/${reqToReject}/reject`, editorTok, { reason: 'not needed' });
    await refusedFor('…nor rewrite the procurement thresholds the approval rules are made of',
      'procurement.approve', 'POST', '/api/procurement/settings', editorTok, { requisitionThreshold: 1 });
    await allowed('Granting procurement.approve lets the SAME approval through',
      'POST', `/api/procurement/requisitions/${reqToApprove}/approve`, approverTok);
    ok('…and the requisition is really approved, so the 403 above was the gate and not a broken route',
      (await req('GET', `/api/procurement/requisitions/${reqToApprove}`, viewerTok)).body?.status === 'approved');
    await allowed('Granting procurement.approve lets the SAME rejection through',
      'POST', `/api/procurement/requisitions/${reqToReject}/reject`, approverTok, { reason: 'Out of budget' });
    /* Build 59 (Changes v19): a rejected requisition goes back to the requisitioner as a draft to amend. */
    ok('…and that requisition is really rejected, back with the requisitioner as a draft to amend',
      (await req('GET', `/api/procurement/requisitions/${reqToReject}`, viewerTok)).body?.status === 'draft');

    // ---- 2. notifications.send — the button that mails every resident -------
    // One route, and the string appeared in no test file at all. There is no
    // un-send: a notice broadcast to a council's whole subscriber list has
    // reached every inbox before anybody notices the mistake.
    const notifCats = (await req('GET', '/api/notifications/categories', viewerTok)).body || [];
    const notifCatId = notifCats[0]?.id;
    ok('A notifications officer can read the category catalogue (notifications.view)',
      Array.isArray(notifCats) && notifCats.length >= 1 && !!notifCatId, `${notifCats.length} categories`);
    const draftNotice = await req('POST', '/api/notifications/messages', editorTok,
      { categoryId: notifCatId, title: 'Water main works, Poplar Avenue', body: 'Water off 9am to 2pm Thursday.', audience: 'subscribers' });
    ok('…and can COMPOSE a notice (notifications.edit)', draftNotice.status < 300 && !!draftNotice.body?.id, `HTTP ${draftNotice.status}`);
    await refusedFor('…but cannot SEND it to every resident in the audience (needs notifications.send)',
      'notifications.send', 'POST', `/api/notifications/messages/${draftNotice.body?.id}/send`, editorTok);
    await allowed('Granting notifications.send sends the SAME notice',
      'POST', `/api/notifications/messages/${draftNotice.body?.id}/send`, approverTok);
    ok('…and the notice is recorded as sent, so the refusal above was the gate',
      (await req('GET', `/api/notifications/messages/${draftNotice.body?.id}`, viewerTok)).body?.status === 'sent');
    // The other half of the claim, in the shape db/messagingtest.js uses for the
    // analogous `messaging.send`: a permission with no un-send must not be
    // bundled into the roles that merely compose.
    // `is_system` is what distinguishes a SHIPPED role from one this suite (or a
    // council) made by hand — the ladder roles above are not system roles, and
    // counting them would answer a different question.
    const sendRoles = (await db.query(
      `SELECT code FROM platform.app_role WHERE is_system AND 'notifications.send' = ANY(permissions) ORDER BY code`)).rows.map((r) => r.code);
    ok('Only the communications role ships with notifications.send — composing and broadcasting are different jobs',
      sendRoles.length === 1 && sendRoles[0] === 'communications_officer', sendRoles.join(', ') || 'no role');
    ok('…and every other shipped role that can COMPOSE a notice ships without the power to send it',
      (await db.query(
        `SELECT count(*)::int n FROM platform.app_role
          WHERE is_system AND 'notifications.edit' = ANY(permissions) AND NOT ('*' = ANY(permissions))
            AND code <> 'communications_officer' AND 'notifications.send' = ANY(permissions)`)).rows[0].n === 0);

    // ---- 3. notifications.admin — what goes out to residents en masse -------
    // Categories and topics are the catalogue every resident's notification
    // preferences are expressed against, and the thing the software raises
    // system messages into by code.
    await refusedFor('A notifications officer cannot add a resident-facing category (needs notifications.admin)',
      'notifications.admin', 'POST', '/api/notifications/categories', editorTok, { name: 'Injected Category' });
    await refusedFor('…nor add a topic to one',
      'notifications.admin', 'POST', '/api/notifications/topics', editorTok, { categoryId: notifCatId, name: 'Injected Topic' });
    await refusedFor('…nor delete a category',
      'notifications.admin', 'DELETE', `/api/notifications/categories/${DUMMY}`, editorTok);
    await refusedFor('…nor delete a topic',
      'notifications.admin', 'DELETE', `/api/notifications/topics/${DUMMY}`, editorTok);
    const newCat = await allowed('Granting notifications.admin creates the SAME category',
      'POST', '/api/notifications/categories', approverTok, { name: 'Gate Test Category', code: 'gate_test_cat' });
    const newTopic = await allowed('…and the SAME topic under it',
      'POST', '/api/notifications/topics', approverTok, { categoryId: newCat.body?.id, name: 'Gate Test Topic' });
    await allowed('…and can delete the topic again', 'DELETE', `/api/notifications/topics/${newTopic.body?.id}`, approverTok);
    await allowed('…and the category', 'DELETE', `/api/notifications/categories/${newCat.body?.id}`, approverTok);

    // ---- 4. privacy.hold — what stops records being destroyed mid-litigation
    // `privacy.assess`, `privacy.execute` and `privacy.view` all have refusal
    // tests. This one did not, and it is the one that has to be there BEFORE
    // anybody asks to be erased: a legal hold is the council's answer to a
    // subpoena, and its absence is spoliation.
    const heldCust = await req('POST', '/api/customers', adminTok,
      { kind: 'person', first_name: 'Hilda', last_name: 'Holdsworth', mobile: '0400000881', email: 'hilda.holdsworth@example.test', consentGiven: true });
    const heldId = heldCust.body?.id;
    ok('A customer exists to place a hold on', heldCust.status < 300 && !!heldId, `HTTP ${heldCust.status}`);
    /* Make that customer old enough for the retention sweep to want them.
     * `property.customer` carries a BEFORE UPDATE trigger that stamps
     * updated_at = now() (platform.set_row_timestamps), so a plain UPDATE cannot
     * put a row into the past — and, far more important, that trigger fires on
     * the legal-hold write TOO. Backdating naively would mean the customer
     * dropped out of the candidate list because the hold write refreshed their
     * timestamp, not because the hold was honoured: a green check for the wrong
     * reason. So the stamp is suppressed for the one statement that AGES the row,
     * and every hold write afterwards leaves that age exactly where it was — the
     * hold is then the only variable left. (session_replication_role is not the
     * instrument: the product deliberately promotes correctness triggers to
     * ENABLE ALWAYS, migration 0207, which is the right decision and makes
     * replica mode the wrong lever. The trigger's own enabled state is read back
     * and restored rather than assumed to be the default.) */
    const tsTrigger = (await db.query(
      `SELECT g.tgenabled FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
        WHERE c.oid = 'property.customer'::regclass AND g.tgname = 'trg_customer_ts'`)).rows[0]?.tgenabled;
    ok('The customer timestamp stamp is a trigger, which is why the fixture below has to work around it rather than through it',
      !!tsTrigger, `tgenabled ${tsTrigger}`);
    const backdate = async (id, years = 10) => {
      await db.query(`ALTER TABLE property.customer DISABLE TRIGGER trg_customer_ts`);
      try {
        await db.query(`UPDATE property.customer SET updated_at = now() - ($2 || ' years')::interval WHERE id = $1`, [id, String(years)]);
      } finally {
        await db.query(`ALTER TABLE property.customer ENABLE ${tsTrigger === 'A' ? 'ALWAYS ' : ''}TRIGGER trg_customer_ts`);
      }
    };
    const isCandidate = async () => ((await req('GET', '/api/privacy/retention/candidates?years=7&limit=500', viewerTok)).body?.candidates || [])
      .some((x) => x.id === heldId);
    await backdate(heldId);
    ok('With ten years of no activity that customer is offered up by the retention sweep', await isCandidate());
    await refusedFor('A privacy officer who may assess AND execute an erasure still cannot place a legal hold (needs privacy.hold)',
      'privacy.hold', 'PATCH', `/api/privacy/legal-hold/${heldId}`, editorTok, { until: '2099-12-31', reason: 'Subpoena in Holdsworth v Council' });
    ok('…and no hold was recorded by the attempt',
      (await db.query(`SELECT legal_hold_until FROM property.customer WHERE id=$1`, [heldId])).rows[0].legal_hold_until === null);
    const holdSet = await allowed('Granting privacy.hold places the SAME hold',
      'PATCH', `/api/privacy/legal-hold/${heldId}`, approverTok, { until: '2099-12-31', reason: 'Subpoena in Holdsworth v Council' });
    ok('…and it is recorded against the customer with the reason it was taken out',
      !!holdSet.body?.legalHoldUntil && /Subpoena/.test(holdSet.body?.legalHoldReason || ''), JSON.stringify(holdSet.body || {}));
    /* THE EFFECT, not just the write. A hold nobody consults is a field.
     *
     * The hold write refreshed updated_at (trg_customer_ts), so the row is no
     * longer old enough for the sweep on its own. Restoring its age FIRST is
     * what makes the next check mean anything: without it the customer would
     * drop out of the candidate list because they look recently active, and the
     * check would pass with the legal hold doing nothing at all. */
    await backdate(heldId);
    ok('A customer under legal hold is SKIPPED by the retention/destruction sweep, with their age put back to what it was',
      !(await isCandidate()));
    await allowed('The hold can be lifted once the matter is over',
      'PATCH', `/api/privacy/legal-hold/${heldId}`, approverTok, { until: null });
    await backdate(heldId);
    ok('…after which the same customer, at the same age, is a retention candidate again — so it was the hold that excluded them and nothing else',
      await isCandidate());

    // ---- 5. admin.health — the ledger of everything a test system suppressed
    // db/staffnavtest.js asserts, by NAME, that the string is enforced somewhere.
    // Nothing drove the route as a user without it, which is a different claim.
    await refusedFor('Without admin.health the withheld-outbound ledger is refused',
      'admin.health', 'GET', '/api/environment/withheld', editorTok);
    ok('…and a property-only role is refused it too, so it is not a finance-shaped gate',
      (await req('GET', '/api/environment/withheld', propTok)).status === 403);
    const withheld = await allowed('Granting admin.health opens the SAME ledger', 'GET', '/api/environment/withheld', approverTok);
    ok('…and it answers with the sentence the feature exists to be able to say',
      typeof withheld.body?.statement === 'string' && withheld.body.statement.length > 20, withheld.body?.statement || '');
    // Its unauthenticated sibling, which draws the "this is the Test system" band
    // ACROSS the sign-in page and therefore cannot be behind a permission. The
    // gate above must not have been put on the wrong one of the two.
    const banner = await req('GET', '/environment', null);
    ok('The banner beside it stays public, because it has to draw across the sign-in page',
      banner.status === 200 && !!banner.body?.environment, `HTTP ${banner.status}`);

    // ---- 6. finance.edit — the largest write surface in the product ----------
    // Eighty routes: creditors, bills, invoices, the chart of accounts, standing
    // charges, grants, investments, fees.
    await refusedFor('A finance READER cannot create a creditor (needs finance.edit)',
      'finance.edit', 'POST', '/api/ap/creditors', viewerTok, { name: 'Injected Supplier Pty Ltd' });
    // Debtors are receivables.* (migration 0328), which follows finance.* for a
    // role that has no receivables setting of its own, as these roles have not.
    await refusedFor('…nor raise a debtor invoice (receivables follows finance until a role sets it apart)',
      'receivables.edit', 'POST', '/api/ar/invoices', viewerTok, { customerId: DUMMY, lines: [] });
    await refusedFor('…nor add an account to the chart of accounts (its own permission)',
      'finance.coa', 'POST', '/api/finance/accounts', viewerTok, { code: '9911', name: 'Injected Account' });
    await refusedFor('…and neither can a finance EDITOR: the chart of accounts is not part of add & edit',
      'finance.coa', 'POST', '/api/finance/accounts', editorTok, { code: '9911', name: 'Injected Account' });
    const creditor = await allowed('Granting finance.edit creates the SAME creditor',
      'POST', '/api/ap/creditors', editorTok, { name: 'Gate Test Supplier Pty Ltd' });
    const glAcct = await allowed('…and a role holding finance.coa creates the SAME general-ledger account',
      'POST', '/api/finance/accounts', approverTok, { code: '9911', name: 'Gate Test Account', accountType: 'expense' });
    await allowed('…and reaches the debtor-invoice handler rather than the guard',
      'POST', '/api/ar/invoices', editorTok, { customerId: DUMMY, lines: [] }, false);
    // Removing an account from the chart is the chart of accounts permission,
    // so "add & edit" does NOT confer it.
    await refusedFor('A finance reader cannot delete a general-ledger account',
      'finance.coa', 'DELETE', `/api/finance/accounts/${glAcct.body?.id}`, viewerTok);
    await refusedFor('…and neither can a finance EDITOR',
      'finance.coa', 'DELETE', `/api/finance/accounts/${glAcct.body?.id}`, editorTok);
    await allowed('…while a role holding finance.coa removes the SAME account',
      'DELETE', `/api/finance/accounts/${glAcct.body?.id}`, approverTok);
    // finance.delete is still the third tier everywhere else in Financials.
    await refusedFor('A finance EDITOR cannot delete a standing journal: deleting is the third tier, not part of edit',
      'finance.delete', 'DELETE', `/api/finance/standing/${DUMMY}`, editorTok);
    await allowed('…which a role holding finance.delete reaches the handler for',
      'DELETE', `/api/finance/standing/${DUMMY}`, approverTok, undefined, false);
    ok('The creditor really was created, so the finance refusals above were the gate',
      ((await req('GET', '/api/ap/creditors?q=Gate Test Supplier', viewerTok)).body || []).some((x) => x.id === creditor.body?.id));
    // And the read tier of the same module, from outside it.
    ok('A property-only role cannot read the finance summary (needs finance.view)',
      (await req('GET', '/api/finance/summary', propTok)).status === 403);
    ok('…which a finance reader can', (await req('GET', '/api/finance/summary', viewerTok)).status === 200);

    // ---- 7. venue.edit — 79 routes, including the whole Range module --------
    // `db/pentest.js` builds a role that HOLDS venue.edit and checks it cannot
    // redefine the venue TYPE catalogue. Nothing checked the tier below that.
    await refusedFor('A venue READER cannot take a booking (needs venue.edit)',
      'venue.edit', 'POST', '/api/venue/bookings', viewerTok, { venueId: DUMMY, startAt: '2099-01-01T09:00:00Z', endAt: '2099-01-01T10:00:00Z' });
    await refusedFor('…nor schedule a range session — the Range module is gated on venue, not on one of its own',
      'venue.edit', 'POST', '/api/range/sessions', viewerTok, { name: 'Injected Session' });
    await refusedFor('…nor void a range voucher, which is money',
      'venue.edit', 'POST', `/api/range/vouchers/${DUMMY}/void`, viewerTok);
    // The granted calls reach the HANDLER. A bookable venue, a range program and
    // a live voucher are venuetest's and rangetest's fixtures, not this suite's,
    // so what is asserted is the handler's own answer — which is the guard having
    // let the request through.
    const bookTry = await req('POST', '/api/venue/bookings', editorTok, { venueId: DUMMY, startAt: '2099-01-01T09:00:00Z', endAt: '2099-01-01T10:00:00Z' });
    ok('Granting venue.edit puts the SAME booking in front of the booking handler, which answers about the venue rather than about permission',
      bookTry.status !== 403 && /venue/i.test(String(bookTry.body?.message || '')), `HTTP ${bookTry.status} — ${bookTry.body?.message || ''}`);
    await allowed('…and the SAME range session reaches its handler', 'POST', '/api/range/sessions', editorTok, { name: 'Gate Test Session' }, false);
    const voidTry = await req('POST', `/api/range/vouchers/${DUMMY}/void`, editorTok);
    ok('…and the SAME voucher void is no longer refused, so the 403 above came from the gate and not from the voucher id',
      voidTry.status !== 403 && voidTry.status < 500, `HTTP ${voidTry.status} — ${voidTry.body?.message || ''}`);
    ok('A venue reader can still read the bay board, so the role really does reach the screens',
      (await req('GET', '/api/range/board', viewerTok)).status === 200);

    // ---- 8-9. procurement.view and procurement.edit -------------------------
    // Tender responses, quotations and contract values are commercially
    // sensitive, and sixteen read routes sit behind one permission.
    await refusedFor('A finance reader cannot open the procurement dashboard (needs procurement.view)',
      'procurement.view', 'GET', '/api/procurement/dashboard', outsiderTok);
    await refusedFor('…nor see the tender register',
      'procurement.view', 'GET', '/api/procurement/tenders', outsiderTok);
    await allowed('Granting procurement.view opens the SAME dashboard', 'GET', '/api/procurement/dashboard', viewerTok);
    await allowed('…and the SAME tender register', 'GET', '/api/procurement/tenders', viewerTok);
    await refusedFor('A procurement reader cannot raise a requisition (needs procurement.edit)',
      'procurement.edit', 'POST', '/api/procurement/requisitions', viewerTok, { title: 'Injected requisition' });
    await refusedFor('…nor raise a purchase order',
      'procurement.edit', 'POST', '/api/procurement/orders', viewerTok, { lines: [] });
    ok('Granting procurement.edit raised the SAME requisition (the fixture above)', !!reqToApprove);

    // ---- 10-11. assets.edit and assets.view ---------------------------------
    await refusedFor('A finance reader cannot read the asset register (needs assets.view)',
      'assets.view', 'GET', '/api/assets/list', outsiderTok);
    await refusedFor('…nor the Special Schedule 7 figures the council publishes',
      'assets.view', 'GET', '/api/assets/special-schedule-7', outsiderTok);
    await allowed('Granting assets.view opens the SAME register', 'GET', '/api/assets/list', viewerTok);
    await refusedFor('An asset READER cannot add an asset class (needs assets.edit)',
      'assets.edit', 'POST', '/api/assets/classes', viewerTok, { code: 'INJ', name: 'Injected Class' });
    await refusedFor('…nor raise a work order',
      'assets.edit', 'POST', '/api/assets/work-orders', viewerTok, { description: 'Injected work order' });
    const assetClass = await allowed('Granting assets.edit creates the SAME asset class',
      'POST', '/api/assets/classes', editorTok, { code: 'GATE', name: 'Gate Test Class' });
    ok('…and it is really in the register, so the asset refusals were the gate',
      ((await req('GET', '/api/assets/classes', viewerTok)).body || []).some((x) => x.id === assetClass.body?.id));

    // ---- 12. permits.edit ---------------------------------------------------
    // pentest hands its module-officer role permits.edit and checks it cannot
    // redefine the permit TYPE catalogue; nothing checked the tier below.
    await refusedFor('A permits READER cannot lodge a permit (needs permits.edit)',
      'permits.edit', 'POST', '/api/permits', viewerTok, { permitTypeId: DUMMY, applicantName: 'Injected' });
    await refusedFor('…nor expire the overdue ones in bulk',
      'permits.edit', 'POST', '/api/permits/expire-overdue', viewerTok);
    await allowed('Granting permits.edit runs the SAME bulk expiry', 'POST', '/api/permits/expire-overdue', editorTok);
    const permitTry = await req('POST', '/api/permits', editorTok, { permitTypeId: DUMMY, applicantName: 'Gate Test' });
    ok('…and the SAME lodgement reaches the permit handler, which answers about the permit type rather than about permission',
      permitTry.status !== 403 && /permit type/i.test(String(permitTry.body?.message || '')), `HTTP ${permitTry.status} — ${permitTry.body?.message || ''}`);
    ok('A permits reader can still read the permit register', (await req('GET', '/api/permits/list', viewerTok)).status === 200);

    // ---- 13-14. notifications.view and notifications.edit -------------------
    await refusedFor('A finance reader cannot read the notification catalogue (needs notifications.view)',
      'notifications.view', 'GET', '/api/notifications/categories', outsiderTok);
    await refusedFor('…nor the register of notices sent to residents',
      'notifications.view', 'GET', '/api/notifications/messages', outsiderTok);
    await allowed('Granting notifications.view opens the SAME register', 'GET', '/api/notifications/messages', viewerTok);
    await refusedFor('A notifications READER cannot compose a notice (needs notifications.edit)',
      'notifications.edit', 'POST', '/api/notifications/messages', viewerTok, { categoryId: notifCatId, title: 'Injected notice' });
    await refusedFor('…nor ask how many residents an audience would reach',
      'notifications.edit', 'POST', '/api/notifications/audience-preview', viewerTok, { audience: 'all', categoryId: notifCatId });
    await allowed('Granting notifications.edit previews the SAME audience',
      'POST', '/api/notifications/audience-preview', editorTok, { audience: 'all', categoryId: notifCatId });
    ok('…and composed the SAME notice (the fixture above)', !!draftNotice.body?.id);

    // ---- 15-16. appointments.edit and appointments.view ---------------------
    // No test file in this folder addressed /api/appointments/* at all.
    await refusedFor('A finance reader cannot read the appointment diary (needs appointments.view)',
      'appointments.view', 'GET', '/api/appointments', outsiderTok);
    await refusedFor('…nor the list of staff who take appointments',
      'appointments.view', 'GET', '/api/appointments/hosts', outsiderTok);
    await allowed('Granting appointments.view opens the SAME diary', 'GET', '/api/appointments', viewerTok);
    await refusedFor('An appointments READER cannot add a host (needs appointments.edit)',
      'appointments.edit', 'POST', '/api/appointments/hosts', viewerTok, { name: 'Injected Host' });
    await refusedFor('…nor book an appointment',
      'appointments.edit', 'POST', '/api/appointments', viewerTok, { customerId: DUMMY, startAt: '2099-01-01T09:00:00Z' });
    const host = await allowed('Granting appointments.edit adds the SAME host',
      'POST', '/api/appointments/hosts', editorTok, { name: 'Gate Test Host' });
    ok('…and the host is really in the list, so the appointment refusals were the gate',
      ((await req('GET', '/api/appointments/hosts', viewerTok)).body || []).some((x) => x.id === host.body?.id));

    // ---- 17-18. messaging.edit and messaging.view ---------------------------
    // messaging.edit reaches the LETTERHEAD: what sits above and below every
    // email the council sends, which is the council's name on somebody's screen.
    await refusedFor('A finance reader cannot read the message-template catalogue (needs messaging.view)',
      'messaging.view', 'GET', '/api/messaging/events', outsiderTok);
    await refusedFor('…nor the council’s outbound letterhead',
      'messaging.view', 'GET', '/api/messaging/letterhead', outsiderTok);
    const letterhead = await allowed('Granting messaging.view opens the SAME letterhead', 'GET', '/api/messaging/letterhead', viewerTok);
    await refusedFor('A messaging READER cannot rewrite the letterhead on every email the council sends (needs messaging.edit)',
      'messaging.edit', 'POST', '/api/messaging/letterhead', viewerTok, { ...(letterhead.body || {}), footerExtra: 'Injected footer' });
    await refusedFor('…nor rewrite the wording of a notification template',
      'messaging.edit', 'POST', '/api/messaging/templates', viewerTok, { eventKey: 'service_request.created', subject: 'Injected' });
    const savedLetterhead = await allowed('Granting messaging.edit saves the SAME letterhead',
      'POST', '/api/messaging/letterhead', editorTok, { ...(letterhead.body || {}), footerExtra: 'Gate test footer' });
    ok('…and the new footer is really on every email the council sends, so the refusal above was the gate',
      savedLetterhead.status < 300 && (await req('GET', '/api/messaging/letterhead', viewerTok)).body?.footerExtra === 'Gate test footer',
      JSON.stringify((await req('GET', '/api/messaging/letterhead', viewerTok)).body?.footerExtra));
    // Sending a test email is a third tier again, and no ladder role holds it.
    await refusedFor('…and even a messaging editor cannot send a test email through the council’s own mail account',
      'messaging.send', 'POST', '/api/messaging/test', editorTok, { to: 'nobody@example.test', eventKey: 'service_request.created' });

    section('5. Administrator can write');
    ok('Administrator can create a suburb', (await req('POST', '/api/registers/suburbs', adminTok, { name: 'Authville', postcode: '2999', state: 'NSW' })).status < 300);

    section('6. Failed-login lockout');
    await req('POST', '/api/users', adminTok, { username: 'lock_user', password: 'correct1', displayName: 'Lock Test', roleId: roId });
    let lastStatus = 0;
    for (let i = 0; i < 5; i++) { lastStatus = (await login('lock_user', 'WRONG')).status; }
    ok('Five wrong passwords are each rejected (401)', lastStatus === 401);
    const lockedTry = await login('lock_user', 'correct1');   // correct password, but now locked
    ok('Account is locked even with the correct password', lockedTry.status === 401 && /lock/i.test(lockedTry.body?.message || ''), lockedTry.body?.message || '');
    // lockout is per-account: a different fresh account still signs in
    // `ro.password` rather than the literal: signIn() completed the account's
    // forced password change, so 'readonly1' is no longer the password.
    ok('Lockout is per-account (other users unaffected)', !!(await login('ro_user', ro.password)).body?.token);
    // admin reset clears the lock
    const lockUserId = (await req('GET', '/api/users', adminTok)).body.find((u) => u.username === 'lock_user')?.id;
    await req('POST', `/api/users/${lockUserId}/reset-password`, adminTok, { password: 'ReissuedTemp7' });
    const afterReset = await login('lock_user', 'ReissuedTemp7');
    ok('Administrator password reset clears the lock', !!afterReset.body?.token, afterReset.body?.message || '');

    section('6b. Somebody signs in with the thing they actually know: their email address');
    /* "Username" is a concept this product invented. An officer set up as
       `nabil.saleh` who types `nabil.saleh@bigtechnology.com.au` used to get
       "Incorrect username or password" - true, useless, and indistinguishable
       from a forgotten password. Both columns are citext and both are UNIQUE. */
    await req('POST', '/api/users', adminTok, {
      username: 'email_user', password: 'ByEmail99', displayName: 'Email Signin',
      email: 'email.signin@council.test', roleId: roId,
    });
    ok('Signing in with the USERNAME works', !!(await login('email_user', 'ByEmail99')).body?.token);
    const byEmail = await login('email.signin@council.test', 'ByEmail99');
    ok('Signing in with the EMAIL ADDRESS works too', !!byEmail.body?.token, byEmail.body?.message || '');
    ok('…and it is case-insensitive, like every other identifier here',
      !!(await login('Email.Signin@Council.TEST', 'ByEmail99')).body?.token);
    ok('A wrong password is still refused, whichever identifier was used',
      (await login('email.signin@council.test', 'nope')).status === 401);

    /* THE PART THAT MAKES IT SAFE RATHER THAN MERELY CONVENIENT. If one
       person's EMAIL is another person's USERNAME, the username owns it.
       Otherwise anybody could shadow an account by choosing an email address. */
    await req('POST', '/api/users', adminTok, {
      username: 'shadow_target', password: 'TargetPass9', displayName: 'Shadow Target', roleId: roId,
    });
    await req('POST', '/api/users', adminTok, {
      username: 'shadow_attacker', password: 'AttackPass9', displayName: 'Shadow Attacker',
      email: 'shadow_target', roleId: roId,
    });
    const shadow = await login('shadow_target', 'AttackPass9');
    ok('Somebody whose EMAIL is another account’s USERNAME cannot sign in as them',
      shadow.status === 401, shadow.body?.message || '');
    const rightful = await login('shadow_target', 'TargetPass9');
    ok('…and the rightful owner of that username still signs in', !!rightful.body?.token);

    section('7. System Users — login/logout events & users online');
    // the admin + other users have signed in above, so events exist
    let ev = (await req('GET', '/api/login-events', adminTok)).body || [];
    ok('The login-event log records sign-ins', Array.isArray(ev) && ev.length >= 1 && ev.some((e) => e.event === 'login'), `${ev.length} events`);
    ok('Login events can be searched by login name', (await req('GET', '/api/login-events?q=gloria', adminTok)).body.every((e) => /gloria/i.test(e.loginName || '')));
    // sign a user out → a logout event is recorded
    await req('POST', '/api/auth/logout', finTok);
    ev = (await req('GET', '/api/login-events?q=fin_user', adminTok)).body || [];
    ok('A sign-out records a logout event', ev.some((e) => e.event === 'logout'));
    const online = (await req('GET', '/api/online-users', adminTok)).body || [];
    ok('Users-online lists staff with a live session', Array.isArray(online) && online.some((u) => u.username === 'gloria'), `${online.length} online`);
    ok('A signed-out user drops off the online list', !online.some((u) => u.username === 'fin_user'));
    ok('Login events require admin.users (Read-Only blocked)', (await req('GET', '/api/login-events', roTok)).status === 403);

    section('8. Delete a system user (guards)');
    await req('POST', '/api/users', adminTok, { username: 'del_user', password: 'deleteme1', displayName: 'Delete Me', roleId: roId });
    const delId = (await req('GET', '/api/users', adminTok)).body.find((u) => u.username === 'del_user')?.id;
    ok('Delete a system user', (await req('DELETE', `/api/users/${delId}`, adminTok)).status < 300);
    ok('The deleted user is gone', !((await req('GET', '/api/users', adminTok)).body || []).some((u) => u.id === delId));
    const adminId = (await req('GET', '/api/users', adminTok)).body.find((u) => u.username === 'gloria')?.id;
    ok('You cannot delete the account you are signed in with', (await req('DELETE', `/api/users/${adminId}`, adminTok)).status >= 400);
    ok('Deleting a user requires admin.users (Read-Only blocked)', (await req('DELETE', `/api/users/${delId}`, roTok)).status === 403);

    section('9. Action groups (create / edit / delete)');
    let ag = await req('POST', '/api/sr/action-groups', adminTok, { name: 'Test Rangers', email: 'rangers@council.gov.au' });
    ok('Create an action group', ag.status < 300 && !!ag.body?.id, `status ${ag.status}`);
    const agId = ag.body.id;
    ok('The action group lists with its email', ((await req('GET', '/api/sr/action-groups', adminTok)).body || []).some((g) => g.id === agId && g.email === 'rangers@council.gov.au'));
    ok('Edit an action group', (await req('POST', '/api/sr/action-groups', adminTok, { id: agId, name: 'Test Rangers', email: 'rangers2@council.gov.au' })).status < 300);
    ok('The action-group edit persisted', ((await req('GET', '/api/sr/action-groups', adminTok)).body || []).some((g) => g.id === agId && g.email === 'rangers2@council.gov.au'));
    ok('Delete an unused action group', (await req('POST', `/api/sr/action-groups/${agId}/delete`, adminTok)).status < 300);
    ok('The deleted action group is gone', !((await req('GET', '/api/sr/action-groups', adminTok)).body || []).some((g) => g.id === agId));

    section('10. Manage Public Holidays (System Configuration)');
    /* The list response carries the jurisdiction context the screen needs — which
     * state, which years exist, the summary — with the days themselves under
     * `rows`. It used to be a bare array, back when the table could only hold one
     * flat list and could not say which state a day belonged to. */
    const phList = async () => ((await req('GET', '/api/public-holidays', adminTok)).body?.rows || []);
    let ph = await req('POST', '/api/public-holidays', adminTok, { name: 'Test Holiday', holidayDate: '2026-08-21' });
    ok('Create a public holiday', ph.status < 300 && !!ph.body?.id, `status ${ph.status}`);
    const phId = ph.body.id;
    ok('The holiday lists (date + name)', (await phList()).some((h) => h.id === phId && h.name === 'Test Holiday' && h.holidayDate === '2026-08-21'));
    /* The old rule here was "two holidays cannot share a date", enforced by a
     * global UNIQUE on the date. That was wrong and the schema no longer says it:
     * every state has Christmas Day, and one state can genuinely observe two days
     * on one date (a substitute day landing on a local show day). What must not be
     * possible is entering the SAME day twice for the same state — which is what
     * the partial unique index on (jurisdiction, date, lower(name)) enforces for
     * hand-entered rows. A test that asserts the old behaviour is not a regression
     * test; it is a record of what the code used to do. */
    ok('The same holiday cannot be entered twice for one state',
      (await req('POST', '/api/public-holidays', adminTok, { name: 'Test Holiday', holidayDate: '2026-08-21' })).status >= 400);
    ok('…but a differently-named day on the same date is allowed, because that is real',
      (await req('POST', '/api/public-holidays', adminTok, { name: 'Armidale Show Day', holidayDate: '2026-08-21' })).status < 300);
    ok('Edit a public holiday (name + date)', (await req('POST', '/api/public-holidays', adminTok, { id: phId, name: 'Test Holiday Renamed', holidayDate: '2026-08-22' })).status < 300);
    ok('The edit persisted', (await phList()).some((h) => h.id === phId && h.name === 'Test Holiday Renamed' && h.holidayDate === '2026-08-22'));
    ok('Managing public holidays requires admin.config (Read-Only blocked)', (await req('POST', '/api/public-holidays', roTok, { name: 'X', holidayDate: '2026-12-01' })).status === 403);
    ok('Delete a public holiday', (await req('DELETE', `/api/public-holidays/${phId}`, adminTok)).status < 300);
    ok('The deleted holiday is gone', !(await phList()).some((h) => h.id === phId));

    /* ======================================================================
     * 11. TOTP arithmetic — RFC 6238 Appendix B.
     *
     * The one-time-password code is hand-written (no new npm dependency is
     * allowed: the product installs on a council machine that may have no
     * internet). Hand-written means it MUST be checked against the standard's
     * own published vectors — a wrong counter encoding or truncation mask
     * produces codes that look perfectly plausible and match nothing any
     * authenticator app generates, and the only other way to find that out is a
     * support call from somebody locked out of their own system.
     * ==================================================================== */
    section('11. Time-based one-time passwords match RFC 6238 exactly');
    const totp = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'identity', 'totp.util.js'));
    {
      // Appendix B uses ASCII seeds of 20 / 32 / 64 bytes and 8-digit codes.
      const seeds = {
        sha1: Buffer.from('12345678901234567890', 'ascii'),
        sha256: Buffer.from('12345678901234567890123456789012', 'ascii'),
        sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234', 'ascii'),
      };
      const VECTORS = [
        [59, 'sha1', '94287082'], [59, 'sha256', '46119246'], [59, 'sha512', '90693936'],
        [1111111109, 'sha1', '07081804'], [1111111109, 'sha256', '68084774'], [1111111109, 'sha512', '25091201'],
        [1111111111, 'sha1', '14050471'], [1111111111, 'sha256', '67062674'], [1111111111, 'sha512', '99943326'],
        [1234567890, 'sha1', '89005924'], [1234567890, 'sha256', '91819424'], [1234567890, 'sha512', '93441116'],
        [2000000000, 'sha1', '69279037'], [2000000000, 'sha256', '90698825'], [2000000000, 'sha512', '38618901'],
        [20000000000, 'sha1', '65353130'], [20000000000, 'sha256', '77737706'], [20000000000, 'sha512', '47863826'],
      ];
      let wrong = 0;
      for (const [t, alg, expected] of VECTORS) {
        if (totp.totpAt(seeds[alg], t, { digits: 8, algorithm: alg }) !== expected) wrong++;
      }
      ok('All 18 RFC 6238 Appendix B test vectors produce the published code', wrong === 0, `${VECTORS.length - wrong}/${VECTORS.length}`);
      // The last vector is T = 20,000,000,000 — past 2**31 seconds, which is
      // where a 32-bit counter silently wraps and starts producing wrong codes
      // in the year 2038. Calling it out because "17 of 18 pass" would look fine.
      ok('The 64-bit time step (T = 20,000,000,000) is handled — no 2038 wrap', totp.totpAt(seeds.sha1, 20000000000, { digits: 8, algorithm: 'sha1' }) === '65353130');
      ok('Base32 matches RFC 4648 ("foobar" → MZXW6YTBOI)', totp.base32Encode(Buffer.from('foobar')) === 'MZXW6YTBOI');
      ok('Base32 survives a round trip', totp.base32Decode(totp.base32Encode(Buffer.from('a shared secret'))).toString() === 'a shared secret');
      ok('A typed secret with spaces and lower case still decodes', totp.base32Decode('mzxw 6ytb-oi').toString() === 'foobar');
      const secret = totp.newTotpSecret();
      ok('A generated secret is 160 bits of Base32 (what every authenticator expects)', /^[A-Z2-7]{32}$/.test(secret));
      ok('A code generated now verifies now', !!totp.verifyTotp(secret, totp.totpNow(secret)));
      ok('A code from ten minutes ago does not verify (the window is not open-ended)', !totp.verifyTotp(secret, totp.totpNow(secret, Date.now() - 600_000)));
      // ±1 step, i.e. a 90-second acceptance window: the previous code still
      // works while the user is typing, and nothing older does.
      ok('The previous 30-second code is still accepted (±1 step of clock skew)', !!totp.verifyTotp(secret, totp.totpNow(secret, Date.now() - 30_000)));
      ok('Two steps back is refused — the skew window is one step, not several', !totp.verifyTotp(secret, totp.totpNow(secret, Date.now() - 75_000)));
      ok('A five-digit code is refused outright', !totp.verifyTotp(secret, '12345'));
      ok('The otpauth URI carries issuer, algorithm, digits and period', (() => {
        const uri = totp.otpauthUri('j.smith', secret, 'Demo Council LGERP');
        return uri.startsWith('otpauth://totp/') && uri.includes('algorithm=SHA1') && uri.includes('digits=6') && uri.includes('period=30') && uri.includes(`secret=${secret}`);
      })());
    }

    /* ======================================================================
     * 12. THE DEGRADATION CONTRACT.
     *
     * A council with no identity provider and no MFA policy must see NO change
     * whatsoever. This section runs before anything is configured, and is the
     * check that stops either feature leaking into an install that did not ask
     * for it.
     * ==================================================================== */
    section('12. With nothing configured, sign-in behaves exactly as it does today');
    ok('The sign-in screen is told there is no single sign-on', (await req('GET', '/api/auth/sso/status', null)).body?.enabled === false);
    ok('Nothing about the provider is disclosed to an anonymous caller', !JSON.stringify((await req('GET', '/api/auth/sso/status', null)).body || {}).match(/issuer|client|endpoint/i));
    ok('Starting a single sign-on that was never configured fails cleanly (400, not a hang)', (await req('POST', '/api/auth/sso/start', null, {})).status === 400);
    ok('A password sign-in still returns a session token and a user', !!adminLogin.body?.token && !!adminLogin.body?.user);
    ok('...with no second-factor challenge in the response', adminLogin.body?.mfaRequired === undefined && adminLogin.body?.mfaEnrolmentRequired === undefined);
    ok('...and no multi-factor fields added to the user object', !('mfaEnrolmentDue' in (adminLogin.body?.user || {})));
    const mfaOff = await req('GET', '/api/auth/mfa/status', adminTok);
    ok('Nobody has a second factor and nobody is required to have one', mfaOff.body?.enabled === false && mfaOff.body?.required === false);
    ok('A made-up second-factor ticket is refused (401)', (await req('POST', '/api/auth/mfa/verify', null, { mfaToken: 'not.a.ticket', code: '123456' })).status === 401);

    /* ======================================================================
     * 13. Single sign-on — the whole OpenID Connect round trip.
     * ==================================================================== */
    section('13. Single sign-on — authorization code + PKCE, end to end');
    const baseSso = {
      enabled: true, providerName: 'Test Entra ID', issuer: IDP_ISSUER, clientId: IDP_CLIENT_ID,
      redirectUri: IDP_REDIRECT, scopes: 'openid profile email', allowEmailMatch: true,
      autoProvision: false, autoProvisionRoleId: null, allowedDomains: [], endSession: true,
    };
    const setSso = (patch = {}) => req('POST', '/api/admin/sso/config', adminTok, { ...baseSso, ...patch });

    /** Walk the whole flow the way a browser does: ask the API to start it, follow
     *  the provider's redirect, and post the code back. */
    async function ssoRoundTrip() {
      const started = await req('POST', '/api/auth/sso/start', null, {});
      if (started.status >= 300) return { status: started.status, body: started.body, started };
      const { authorizeUrl, state, browserToken } = started.body;
      const redirected = await fetch(authorizeUrl, { redirect: 'manual' });
      const back = new URL(redirected.headers.get('location'));
      const code = back.searchParams.get('code');
      const cb = await req('POST', '/api/auth/sso/callback', null, { code, state, browserToken });
      return { status: cb.status, body: cb.body, code, state, browserToken, returnedState: back.searchParams.get('state') };
    }

    const savedCfg = await setSso();
    ok('An administrator can configure an identity provider', savedCfg.status < 300);
    ok('The stored client secret is never returned by the read endpoint', !('clientSecret' in (savedCfg.body || {})));
    ok('Configuring single sign-on needs admin.config (Read-Only blocked)', (await req('POST', '/api/admin/sso/config', roTok, baseSso)).status === 403);
    const connTest = await req('POST', '/api/admin/sso/test', adminTok, {});
    ok('“Test connection” reaches the provider and finds its signing key', connTest.body?.ok === true && connTest.body?.keyCount === 1, connTest.body?.message);
    ok('The sign-in screen is now told to offer the provider, with the council’s own label', (await req('GET', '/api/auth/sso/status', null)).body?.providerName === 'Test Entra ID');
    ok('Enabling single sign-on with no client ID is refused', (await req('POST', '/api/admin/sso/config', adminTok, { ...baseSso, clientId: '' })).status === 400);
    await setSso();

    // A staff account for the person about to federate.
    await req('POST', '/api/users', adminTok, { username: 'sso_user', password: 'ssopass1', displayName: 'Sam Single', email: 'sso.user@council.local', roleId: roId });
    const ssoUserId = ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'sso_user')?.id;
    idp.mode = 'ok';
    idp.claims = { sub: 'idp-sub-sam', email: 'sso.user@council.local', email_verified: true, name: 'Sam Single', amr: ['pwd'] };

    const trip1 = await ssoRoundTrip();
    ok('A full authorization-code round trip signs a staff member in', trip1.status < 300 && !!trip1.body?.token, `status ${trip1.status} ${trip1.body?.message || ''}`);
    const authReq = idp.authorizeRequests[idp.authorizeRequests.length - 1] || {};
    ok('The authorize request used PKCE with S256 (no plain, no missing challenge)', authReq.code_challenge_method === 'S256' && !!authReq.code_challenge);
    ok('The PKCE verifier never left the server', !authReq.code_verifier);
    ok('The authorize request carried a state and a nonce', !!authReq.state && !!authReq.nonce && authReq.state !== authReq.nonce);
    ok('The provider echoed the state back unchanged', trip1.returnedState === trip1.state);
    const ssoMe = await req('GET', '/api/auth/me', trip1.body?.token);
    ok('The federated session is an ordinary LGERP session', ssoMe.status === 200 && ssoMe.body?.username === 'sso_user');
    ok('A federated sign-in clears a pending forced password change (the provider is now the credential)', ssoMe.body?.mustChange === false);
    let usersNow = (await req('GET', '/api/users', adminTok)).body || [];
    ok('The account is recorded as linked to the provider', usersNow.find((u) => u.id === ssoUserId)?.ssoLinked === true);
    ok('The link is recorded in the login-event log', ((await req('GET', '/api/login-events?q=sso_user', adminTok)).body || []).some((e) => e.event === 'sso_linked'));

    // The identity is the provider's subject, not the email address.
    idp.claims = { ...idp.claims, email: 'sam.married@council.local', name: 'Sam Married' };
    const trip2 = await ssoRoundTrip();
    usersNow = (await req('GET', '/api/users', adminTok)).body || [];
    ok('The same person signs in after their email changed at the provider', trip2.status < 300 && !!trip2.body?.token);
    ok('...and it is still the SAME LGERP account (matched on the immutable subject, not the email)',
      usersNow.filter((u) => u.username === 'sso_user').length === 1 && usersNow.find((u) => u.id === ssoUserId)?.email === 'sam.married@council.local');

    // An UNVERIFIED email claim must never match an existing account.
    await req('POST', '/api/users', adminTok, { username: 'unver_user', password: 'unverif1', displayName: 'Ursula Unverified', email: 'ursula@council.local', roleId: roId });
    idp.claims = { sub: 'idp-sub-ursula', email: 'ursula@council.local', email_verified: false, name: 'Ursula Unverified' };
    const tripUnverified = await ssoRoundTrip();
    ok('An UNVERIFIED email claim cannot be used to claim an existing account', tripUnverified.status >= 400 && !tripUnverified.body?.token, `status ${tripUnverified.status}`);
    ok('...and that account is still unlinked afterwards', ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'unver_user')?.ssoLinked === false);

    // An account already linked to somebody else must not be taken over.
    idp.claims = { sub: 'idp-sub-impostor', email: 'sam.married@council.local', email_verified: true, name: 'Not Sam' };
    const tripTakeover = await ssoRoundTrip();
    ok('A different provider subject cannot take over an account already linked', tripTakeover.status >= 400 && !tripTakeover.body?.token);

    // No matching account, and provisioning is off.
    idp.claims = { sub: 'idp-sub-stranger', email: 'stranger@council.local', email_verified: true, name: 'A Stranger' };
    const tripStranger = await ssoRoundTrip();
    ok('A successful provider sign-in with no LGERP account is refused (provisioning is off by default)', tripStranger.status >= 400);
    ok('...and the message says what to ask an administrator for', /no LGERP account/i.test(tripStranger.body?.message || ''));

    // Provisioning on, with the SAFE default of no role at all.
    await setSso({ autoProvision: true, autoProvisionRoleId: null });
    const tripProvision = await ssoRoundTrip();
    ok('With provisioning on, a first sign-in creates the account', tripProvision.status < 300 && !!tripProvision.body?.token);
    ok('A provisioned account has NO permissions until an administrator grants some', (await req('GET', '/api/rates/assessments', tripProvision.body?.token)).status === 403);
    ok('The provisioning is recorded in the login-event log', ((await req('GET', '/api/login-events?q=stranger', adminTok)).body || []).some((e) => e.event === 'sso_provisioned'));
    await setSso({ autoProvision: false });

    // Domain allow-list.
    await setSso({ allowedDomains: ['council.local'] });
    idp.claims = { sub: 'idp-sub-outsider', email: 'someone@another.example', email_verified: true, name: 'Out Sider' };
    ok('An email outside the permitted domains is refused', (await ssoRoundTrip()).status >= 400);
    await setSso({ allowedDomains: [] });

    // Key rotation — the failure that takes out every sign-in at once.
    idp.claims = { sub: 'idp-sub-sam', email: 'sam.married@council.local', email_verified: true, name: 'Sam Married', amr: ['pwd'] };
    idp.rotateKey();
    const tripRotated = await ssoRoundTrip();
    ok('A provider key rotation does NOT break sign-in (the key set is refreshed, not trusted blindly)', tripRotated.status < 300 && !!tripRotated.body?.token, `status ${tripRotated.status} ${tripRotated.body?.message || ''}`);

    ok('The provider’s sign-out URL is offered for the browser to visit after signing out locally',
      /\/logout/.test((await req('GET', '/api/auth/sso/end-session', adminTok)).body?.url || ''));

    /* ======================================================================
     * 14. Single sign-on — every way it must REFUSE.
     *
     * These matter more than the happy path. A verifier that accepts a token
     * signed by the wrong key, or one claiming `alg: none`, is worse than having
     * no single sign-on at all: it is an unauthenticated route to an
     * administrator session that looks like a security feature.
     * ==================================================================== */
    section('14. Single sign-on refuses every malformed or forged identity token');
    const refuses = async (mode, label) => {
      idp.mode = mode;
      const r = await ssoRoundTrip();
      idp.mode = 'ok';
      ok(label, r.status >= 400 && !r.body?.token, `status ${r.status}: ${r.body?.message || ''}`);
      return r;
    };
    await refuses('algnone', 'An identity token claiming “alg: none” is refused');
    await refuses('wrongkey', 'A token bearing a real key id but signed with a DIFFERENT key is refused');
    await refuses('unknownkid', 'A token signed by a key the provider does not publish is refused');
    await refuses('wrongaud', 'A token issued for a different application (wrong aud) is refused');
    await refuses('wrongiss', 'A token from a different issuer is refused');
    await refuses('expired', 'An expired identity token is refused');
    await refuses('replay', 'An identity token replayed from an earlier sign-in (stale nonce) is refused');

    // state: single use, must have been issued, and bound to this browser.
    const neverIssued = await req('POST', '/api/auth/sso/callback', null, { code: 'anything', state: 'a-state-that-was-never-issued', browserToken: 'x' });
    ok('A state value that was never issued is refused', neverIssued.status >= 400);
    // A flow whose token exchange failed leaves its state consumed — replaying it
    // must be recognised as a replay rather than accepted.
    idp.mode = 'wrongaud';
    const failedFlow = await ssoRoundTrip();
    idp.mode = 'ok';
    const replayedState = await req('POST', '/api/auth/sso/callback', null, { code: failedFlow.code, state: failedFlow.state, browserToken: failedFlow.browserToken });
    ok('A state value cannot be used twice', replayedState.status >= 400 && /already been used|expired/i.test(replayedState.body?.message || ''), replayedState.body?.message || '');
    const wrongBrowser = await (async () => {
      const started = await req('POST', '/api/auth/sso/start', null, {});
      const back = new URL((await fetch(started.body.authorizeUrl, { redirect: 'manual' })).headers.get('location'));
      return req('POST', '/api/auth/sso/callback', null, { code: back.searchParams.get('code'), state: started.body.state, browserToken: 'a-token-from-another-browser' });
    })();
    ok('A callback completed from a different browser is refused (state alone is not enough)', wrongBrowser.status >= 400);
    ok('...and the message tells the person to start again in this window', /browser or tab/i.test(wrongBrowser.body?.message || ''));

    /* ======================================================================
     * 15. Multi-factor authentication.
     * ==================================================================== */
    section('15. Multi-factor authentication — enrolment, replay, recovery, lockout');
    await req('POST', '/api/users', adminTok, { username: 'mfa_user', password: 'mfapass1', displayName: 'Mia Factor', roleId: roId });
    const mfaSession = await signIn('mfa_user', 'mfapass1');
    const mfaUserId = ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'mfa_user')?.id;

    const enrol = await req('POST', '/api/auth/mfa/enrol', mfaSession.token, {});
    ok('Enrolment offers a scannable QR code', String(enrol.body?.qrDataUrl || '').startsWith('data:image/png;base64,'));
    ok('...and a typeable Base32 secret for people who cannot scan', /^[A-Z2-7]{32}$/.test(enrol.body?.secret || ''));
    const mfaSecret = enrol.body.secret;
    ok('A wrong code does NOT complete enrolment', (await req('POST', '/api/auth/mfa/enrol/confirm', mfaSession.token, { code: '000000' })).status >= 400);
    ok('...and the account still has no second factor (showing a QR code enables nothing)', (await req('GET', '/api/auth/mfa/status', mfaSession.token)).body?.enabled === false);
    const confirmed = await req('POST', '/api/auth/mfa/enrol/confirm', mfaSession.token, { code: totp.totpNow(mfaSecret) });
    ok('A valid code from the authenticator completes enrolment', confirmed.status < 300 && confirmed.body?.enabled === true, confirmed.body?.message || '');
    const recoveryCodes = confirmed.body?.recoveryCodes || [];
    ok('Recovery codes are issued once, at enrolment', recoveryCodes.length === 10);
    const mfaStatusAfter = await req('GET', '/api/auth/mfa/status', mfaSession.token);
    ok('The number of unused recovery codes is countable', mfaStatusAfter.body?.recoveryCodesRemaining === 10);
    ok('The secret is never handed back after enrolment', !JSON.stringify(mfaStatusAfter.body || {}).includes(mfaSecret));

    const challengeLogin = await login('mfa_user', mfaSession.password);
    ok('A password sign-in now returns a challenge instead of a session', challengeLogin.body?.mfaRequired === true);
    ok('NO session token is issued before the second factor is proved', !challengeLogin.body?.token);
    ok('The challenge does not leak the permission set or the user id', !challengeLogin.body?.user?.id && !challengeLogin.body?.user?.permissions);
    const challengeTok = challengeLogin.body.mfaToken;
    ok('The challenge ticket is not accepted as a session token', (await req('GET', '/api/rates/assessments', challengeTok)).status === 401);
    ok('A wrong authenticator code is refused', (await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: '000000' })).status >= 400);
    // The NEXT code the app will show, rather than the current one. Enrolment
    // consumed the current 30-second step — that is the replay guard doing its
    // job, since a code proved once is spent — so this is both what a person
    // actually types and a check that a LATER step is accepted.
    const usedCode = totp.totpNow(mfaSecret, Date.now() + 30_000);
    const verified = await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: usedCode });
    ok('The right code completes the sign-in', verified.status < 300 && !!verified.body?.token, verified.body?.message || '');
    ok('The resulting session works', (await req('GET', '/api/auth/me', verified.body?.token)).status === 200);
    const replayed = await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: usedCode });
    ok('The SAME code cannot be used again inside its own 90-second window (replay)', replayed.status >= 400 && /already been used/i.test(replayed.body?.message || ''), replayed.body?.message || '');

    const recoveryLogin = await login('mfa_user', mfaSession.password);
    const recovered = await req('POST', '/api/auth/mfa/verify', null, { mfaToken: recoveryLogin.body?.mfaToken, code: recoveryCodes[0] });
    ok('A recovery code signs in when the phone is gone', recovered.status < 300 && !!recovered.body?.token, recovered.body?.message || '');
    const reused = await req('POST', '/api/auth/mfa/verify', null, { mfaToken: recoveryLogin.body?.mfaToken, code: recoveryCodes[0] });
    ok('...and works exactly once', reused.status >= 400);
    ok('The spent recovery code is counted (9 of 10 left)', (await req('GET', '/api/auth/mfa/status', verified.body?.token)).body?.recoveryCodesRemaining === 9);
    ok('Using a recovery code is recorded in the login-event log', ((await req('GET', '/api/login-events?q=mfa_user', adminTok)).body || []).some((e) => e.event === 'mfa_recovery'));

    // Per-account lockout: five wrong codes and the factor is locked, whatever
    // address they come from. This is the limit that survives a restart.
    let lockMsg = '';
    for (let i = 0; i < 5; i++) {
      const r = await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: '111111' });
      lockMsg = r.body?.message || '';
    }
    ok('Five wrong codes lock the second factor for the account', /locked/i.test(lockMsg), lockMsg);
    ok('...and even the CORRECT code is refused while it is locked', /locked/i.test((await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: totp.totpNow(mfaSecret) })).body?.message || ''));

    // Per-address rate limit: six digits is a million possibilities, so the
    // verification endpoint must not be free to hammer.
    let sawTooMany = false;
    for (let i = 0; i < 15 && !sawTooMany; i++) {
      if ((await req('POST', '/api/auth/mfa/verify', null, { mfaToken: challengeTok, code: '222222' })).status === 429) sawTooMany = true;
    }
    ok('The verification endpoint rate-limits a burst from one address (429)', sawTooMany);

    // Administrator reset — and the audit trail that has to come with it.
    const beforeReset = Number((await db.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='app_user' AND record_id=$1`, [mfaUserId])).rows[0].n);
    const resetRes = await req('POST', `/api/admin/mfa/users/${mfaUserId}/reset`, adminTok, {});
    ok('An administrator can reset a second factor for somebody who lost their phone', resetRes.status < 300);
    ok('Resetting somebody else’s factor needs admin.users (Read-Only blocked)', (await req('POST', `/api/admin/mfa/users/${mfaUserId}/reset`, roTok, {})).status === 403);
    const auditRows = (await db.query(
      `SELECT changed_by, changed_keys, old_data->>'mfa_secret' AS old_secret, new_data->>'mfa_secret' AS new_secret
         FROM audit.audit_log
        WHERE entity_table='app_user' AND record_id=$1 AND action='update'
        ORDER BY changed_at DESC LIMIT 3`, [mfaUserId])).rows;
    ok('The reset is audited', Number((await db.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='app_user' AND record_id=$1`, [mfaUserId])).rows[0].n) > beforeReset);
    ok('...naming the administrator who did it', auditRows.some((r) => r.changed_by === adminId && (r.changed_keys || []).includes('mfa_enabled')), auditRows[0]?.changed_by || 'no actor');
    ok('...and the audit row does NOT contain the TOTP secret', auditRows.every((r) => r.old_secret === null || r.old_secret === '[redacted]'));
    ok('The reset is also visible in the login-event log', ((await req('GET', '/api/login-events?q=mfa_user', adminTok)).body || []).some((e) => e.event === 'mfa_reset'));
    ok('After the reset the account signs in with just its password again', !!(await login('mfa_user', mfaSession.password)).body?.token);

    // Requiring a second factor per ROLE, which is how a council covers the
    // people who can write off rates without covering the whole depot.
    const roRole = ((await req('GET', '/api/roles', adminTok)).body || []).find((r) => r.code === 'read_only');
    await req('POST', '/api/roles', adminTok, { id: roRole.id, name: roRole.name, description: roRole.description, permissions: roRole.permissions, mfaRequired: true });
    const roMfa = await req('GET', '/api/auth/mfa/status', roTok);
    ok('A role can require a second factor of everyone who holds it', roMfa.body?.required === true, roMfa.body?.requiredBy || '');
    ok('...and the reason names the role, so the person knows why', /role/i.test(roMfa.body?.requiredBy || ''));
    await req('POST', '/api/roles', adminTok, { id: roRole.id, name: roRole.name, description: roRole.description, permissions: roRole.permissions, mfaRequired: false });
    const finUserId = ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'fin_user')?.id;
    await req('POST', `/api/admin/mfa/users/${finUserId}/required`, adminTok, { required: true });
    ok('A single person can be required to use a second factor', ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.id === finUserId)?.mfaRequired === true);
    await req('POST', `/api/admin/mfa/users/${finUserId}/required`, adminTok, { required: false });

    /* ======================================================================
     * 16. How the two compose.
     * ==================================================================== */
    section('16. Multi-factor and single sign-on compose without asking twice');
    // Give the federated user a second factor.
    const ssoEnrol = await req('POST', '/api/auth/mfa/enrol', trip1.body?.token, {});
    await req('POST', '/api/auth/mfa/enrol/confirm', trip1.body?.token, { code: totp.totpNow(ssoEnrol.body.secret) });
    ok('The federated user now has a second factor', (await req('GET', '/api/auth/mfa/status', trip1.body?.token)).body?.enabled === true);

    idp.claims = { sub: 'idp-sub-sam', email: 'sam.married@council.local', email_verified: true, name: 'Sam Married', amr: ['pwd'] };
    const ssoNoMfa = await ssoRoundTrip();
    ok('Single sign-on that only proved a PASSWORD is still challenged for a second factor', ssoNoMfa.body?.mfaRequired === true && !ssoNoMfa.body?.token);

    idp.claims = { ...idp.claims, amr: ['pwd', 'mfa'] };
    const ssoWithMfa = await ssoRoundTrip();
    ok('Single sign-on that ALREADY did multi-factor is not asked to do it twice', ssoWithMfa.status < 300 && !!ssoWithMfa.body?.token, `status ${ssoWithMfa.status}`);
    ok('...and the session it produces is a full one', (await req('GET', '/api/auth/me', ssoWithMfa.body?.token)).status === 200);

    // Trust in the provider is a setting, for a council whose auditor wants both.
    await req('POST', '/api/admin/sso/policy', adminTok, { localPasswordPolicy: 'allow', ssoUnreachableGraceMinutes: 10, mfaRequiredAll: false, mfaGraceDays: 7, mfaTrustIdp: false, mfaAcceptedAcr: [] });
    const ssoDistrust = await ssoRoundTrip();
    ok('A council can switch that off and be challenged by LGERP as well', ssoDistrust.body?.mfaRequired === true);
    await req('POST', '/api/admin/sso/policy', adminTok, { localPasswordPolicy: 'allow', ssoUnreachableGraceMinutes: 10, mfaRequiredAll: false, mfaGraceDays: 7, mfaTrustIdp: true, mfaAcceptedAcr: [] });

    /* ======================================================================
     * 17. The lockout risk in "single sign-on only", and what protects it.
     * ==================================================================== */
    section('17. "Single sign-on only" cannot lock the council out of its own system');
    // Link the administrator too, and take away their break-glass flag, so that
    // NOBODY could get in without the provider.
    idp.claims = { sub: 'idp-sub-gloria', email: 'gloria@council.local', email_verified: true, name: 'Gloria Jean', amr: ['pwd'] };
    const adminLinked = await ssoRoundTrip();
    ok('The administrator can federate their own account', adminLinked.status < 300 && !!adminLinked.body?.token);
    await req('POST', `/api/admin/mfa/users/${adminId}/break-glass`, adminTok, { allowed: false });
    const refusedPolicy = await req('POST', '/api/admin/sso/policy', adminTok, { localPasswordPolicy: 'sso_only', ssoUnreachableGraceMinutes: 0, mfaRequiredAll: false, mfaGraceDays: 7, mfaTrustIdp: true, mfaAcceptedAcr: [] });
    ok('“Single sign-on only” is REFUSED while no administrator could still get in without the provider', refusedPolicy.status === 400);
    ok('...and the message says exactly what to do about it', /break-glass|Always allow local password/i.test(refusedPolicy.body?.message || ''), refusedPolicy.body?.message || '');
    ok('...and the policy was not changed', (await req('GET', '/api/admin/sso/policy', adminTok)).body?.localPasswordPolicy === 'allow');

    await req('POST', `/api/admin/mfa/users/${adminId}/break-glass`, adminTok, { allowed: true });
    const acceptedPolicy = await req('POST', '/api/admin/sso/policy', adminTok, { localPasswordPolicy: 'sso_only', ssoUnreachableGraceMinutes: 0, mfaRequiredAll: false, mfaGraceDays: 7, mfaTrustIdp: true, mfaAcceptedAcr: [] });
    ok('Once a break-glass administrator exists, the policy can be set', acceptedPolicy.status < 300, acceptedPolicy.body?.message || '');
    ok('A linked staff account is now refused a local password (403)', (await login('sso_user', 'ssopass1')).status === 403);
    ok('The break-glass administrator can still sign in with a password', !!(await login('gloria', 'lgerp')).body?.token);

    // The failure this is really about: the provider stops answering.
    await stopIdp();
    // A council's server needs outbound HTTPS to the provider, and the one thing
    // that must not happen when it does not have it is a sign-in that hangs. The
    // administrator's own test says so, in words, within seconds — every
    // outbound call carries a timeout.
    const downAt = Date.now();
    const downTest = await req('POST', '/api/admin/sso/test', adminTok, {});
    ok('An unreachable provider is reported clearly rather than hanging', downTest.body?.ok === false && /identity provider/i.test(downTest.body?.message || ''), downTest.body?.message || '');
    ok('...and it says so within seconds, not after a stalled connection', Date.now() - downAt < 20_000, `${Date.now() - downAt}ms`);
    const rescued = await login('sso_user', 'ssopass1');
    ok('With the provider unreachable, local passwords are accepted again rather than locking everybody out',
      rescued.status < 300 || rescued.body?.mfaRequired === true, `status ${rescued.status} ${rescued.body?.message || ''}`);
    ok('...and the suspension is recorded, so it is visible rather than silent',
      Number((await db.query(`SELECT count(*)::int n FROM platform.login_event WHERE event='sso_only_suspended'`)).rows[0].n) > 0);
    ok('...while the second factor is still required (falling back is not a bypass)', rescued.body?.mfaRequired === true);

    // Put the council back the way it was.
    await req('POST', '/api/admin/sso/policy', adminTok, { localPasswordPolicy: 'allow', ssoUnreachableGraceMinutes: 10, mfaRequiredAll: false, mfaGraceDays: 7, mfaTrustIdp: true, mfaAcceptedAcr: [] });
    const offAgain = await req('POST', '/api/admin/sso/config', adminTok, { ...baseSso, enabled: false });
    ok('Single sign-on can be switched off again, and the sign-in screen goes back to exactly what it was',
      offAgain.status < 300 && (await req('GET', '/api/auth/sso/status', null)).body?.enabled === false);

    /* ======================================================================
     * 18. THE PASSWORD POLICY.
     *
     * The finding this closes: the staff minimum was FIVE characters and the
     * resident minimum SIX, with no blocklist, no reuse check and no context
     * check. Every other control in this suite — single sign-on, the second
     * factor, the lockout, the permission audit — sits behind that number.
     *
     * The rules are argued from NIST SP 800-63B, which is deliberately NOT
     * "three character classes, rotated quarterly": length, a blocklist, and
     * nothing that pushes a person towards `Password1!`. So the checks below
     * come in two halves — every rule fires, AND the rules that were
     * deliberately NOT adopted are absent.
     * ==================================================================== */
    section('18. Passwords — length, blocklist, context, reuse, and no theatre');

    const policyRes = await req('POST', '/api/auth/password-check', null, {});
    const policy = policyRes.body?.policy;
    ok('The password rules can be read before anybody signs in, so a screen can state them rather than refuse afterwards',
      policyRes.status < 300 && !!policy, `status ${policyRes.status}`);
    ok('...and the shipped minimum is at least the eight characters the standard requires',
      Number(policy?.minLength) >= 8, `minimum ${policy?.minLength}`);
    ok('...and the size of the blocked-password list is disclosed while its contents are not',
      Number(policy?.commonPasswordsBlocked) > 100 && !JSON.stringify(policyRes.body).includes('qwerty'),
      `${policy?.commonPasswordsBlocked} entries`);
    ok('...and the rules say plainly that no mixture of capitals, digits and symbols is demanded',
      (policy?.notRequired || []).some((r) => /capitals, digits and symbols/i.test(r)));
    ok('...and that passwords do NOT expire on a timer',
      (policy?.notRequired || []).some((r) => /do not expire/i.test(r)));

    // A throwaway account to try every rejection against. It is created by an
    // administrator, so its own password is a hand-over secret; everything below
    // is that person then choosing their OWN, which is the strict path.
    await req('POST', '/api/users', adminTok, { username: 'pw_user', password: 'HandoverTemp42', displayName: 'Pat Wordsworth', roleId: roId });
    const pwSession = await signIn('pw_user', 'HandoverTemp42');
    let pwCurrent = pwSession.password;
    const change = async (next) => {
      const r = await req('POST', '/api/auth/change-password', pwSession.token, { oldPassword: pwCurrent, newPassword: next });
      if (r.status < 300) pwCurrent = next;
      return r;
    };
    const refusedBecause = async (label, candidate, pattern) => {
      const r = await change(candidate);
      ok(label, r.status === 400 && pattern.test(r.body?.message || ''), `status ${r.status} — ${r.body?.message || ''}`);
    };

    await refusedBecause('A seven-character password is refused, because length is the rule that actually matters', 'tin7roo', /at least \d+ characters/i);
    await refusedBecause('"Password1" is refused — it is on the list attackers try first', 'Password1', /attackers try first/i);
    await refusedBecause('...and so is "Passw0rd!23", because decorating a listed password does not make it a different one', 'Passw0rd!23', /attackers try first/i);
    await refusedBecause('...and "welcome2026", for the same reason', 'welcome2026', /attackers try first/i);
    await refusedBecause('A straight run along the keyboard is refused', 'qwertyuiop', /keyboard/i);
    await refusedBecause('...and so is a run of digits', '1234567890', /keyboard|attackers try first/i);
    await refusedBecause('The same few characters repeated is refused', 'abcabcabcabc', /repeated/i);
    await refusedBecause('A password built from the person’s own sign-in name is refused', 'pw_user-lorikeet', /knows your name/i);
    await refusedBecause('...and one built from their display name too', 'wordsworth-tin-roof', /knows your name/i);
    await refusedBecause('A password built from the council’s own name is refused', 'demo-council-2026', /council’s own name/i);
    await refusedBecause('A password longer than the store can hold is refused rather than silently truncated', 'x'.repeat(80), /as much as the password store can hold/i);
    ok('A blank password is refused', (await change('')).status === 400);

    // ...and now one that is actually good.
    const goodOne = 'tin-roof-lorikeet-verandah';
    const accepted = await change(goodOne);
    ok('A long, ordinary passphrase — no capitals, no digits, no symbols — is accepted',
      accepted.status < 300, accepted.body?.message || '');
    ok('...and it signs the person in', !!(await login('pw_user', goodOne)).body?.token);

    // REUSE. Not a NIST requirement; an ISO 27002 §5.17 expectation, and the
    // one a council's own ISMS always names.
    const secondOne = 'quokka-lantern-verandah';
    ok('A second, different passphrase is accepted', (await change(secondOne)).status < 300);
    const backAgain = await req('POST', '/api/auth/change-password', pwSession.token, { oldPassword: secondOne, newPassword: goodOne });
    ok('Going back to a password this account has used before is refused',
      backAgain.status === 400 && /used that password before/i.test(backAgain.body?.message || ''), backAgain.body?.message || '');
    const sameAgain = await req('POST', '/api/auth/change-password', pwSession.token, { oldPassword: secondOne, newPassword: secondOne });
    ok('...and so is "changing" it to the one it already has', sameAgain.status === 400);
    ok('The reuse history stores hashes, never anything that could be read back',
      (await db.query(`SELECT password_hash FROM platform.password_history WHERE password_hash LIKE '$2%'`)).rows.length ===
      (await db.query(`SELECT password_hash FROM platform.password_history`)).rows.length);
    ok('...and it is trimmed to the configured depth rather than growing forever',
      Number((await db.query(
        `SELECT count(*)::int n FROM platform.password_history h
          JOIN platform.app_user u ON u.id=h.user_id WHERE u.username='pw_user'`)).rows[0].n) <= 5);

    // THE ORACLE. The reuse history must not become a way to ask "has this
    // account ever used X?" from outside.
    const oracle = await req('POST', '/api/auth/change-password', pwSession.token, { oldPassword: 'not-the-current-password', newPassword: goodOne });
    ok('A wrong current password is refused BEFORE the new one is assessed, so the history cannot be interrogated',
      oracle.status === 400 && /current password is incorrect/i.test(oracle.body?.message || ''), oracle.body?.message || '');

    // ADMINISTRATOR-SET passwords are hand-over secrets, so the personal checks
    // do not apply — but the floor and the blocklist still do.
    ok('An administrator cannot hand out a password from the blocked list',
      (await req('POST', '/api/users', adminTok, { username: 'weak_user', password: 'password123', displayName: 'Wendy Eak', roleId: roId })).status === 400);
    ok('...nor one below the minimum length',
      (await req('POST', '/api/users', adminTok, { username: 'weak_user', password: 'short1', displayName: 'Wendy Eak', roleId: roId })).status === 400);
    ok('...but may hand out one that resembles the new starter’s own name, because it lives for about ninety seconds',
      (await req('POST', '/api/users', adminTok, { username: 'wendy_eak', password: 'wendy-eak-temp-1', displayName: 'Wendy Eak', roleId: roId })).status < 300);
    ok('An administrator reset is held to the same floor',
      (await req('POST', `/api/users/${lockUserId}/reset-password`, adminTok, { password: 'qwerty' })).status === 400);

    // THE STRENGTH METER. One implementation, so it cannot disagree with the
    // server — a meter that says "Strong" about something the server refuses is
    // worse than no meter at all.
    const meterWeak = await req('POST', '/api/auth/password-check', null, { password: 'Password1' });
    ok('The strength meter refuses what the server refuses, with the same reason',
      meterWeak.body?.strength?.ok === false && meterWeak.body?.strength?.reasons?.includes('common'));
    const meterGood = await req('POST', '/api/auth/password-check', null, { password: 'jarrah-verandah-tin-roof' });
    ok('...and rates a long passphrase as strong',
      meterGood.body?.strength?.ok === true && meterGood.body?.strength?.score >= 3, `score ${meterGood.body?.strength?.score}`);
    ok('...and offers help rather than a scolding when a password is weak',
      /three or four unrelated words/i.test(meterWeak.body?.strength?.hint || ''), meterWeak.body?.strength?.hint || '');
    ok('...and says nothing at all once the answer is good, instead of nagging',
      (meterGood.body?.strength?.hint || '') === '');
    ok('The meter never echoes the candidate back', !JSON.stringify(meterGood.body).includes('jarrah-verandah-tin-roof'));

    /* --------------------------------------------------------------------
     * NOBODY IS LOCKED OUT. An account whose password predates the policy —
     * which on an upgrade is every account — must keep working, be told, and
     * transition at its next change rather than at 9am on Monday.
     * ------------------------------------------------------------------ */
    await db.query(
      `UPDATE platform.app_user SET password_hash=crypt('short', gen_salt('bf',4)), must_change_password=false, password_changed_at=NULL
        WHERE username='pw_user'`);
    await db.query(`DELETE FROM platform.password_history WHERE user_id=(SELECT id FROM platform.app_user WHERE username='pw_user')`);
    const legacyLogin = await login('pw_user', 'short');
    ok('An account whose password predates the policy — five characters — still signs in, and is not locked out',
      !!legacyLogin.body?.token, legacyLogin.body?.message || '');
    ok('...and is told its password predates the rules, as advice rather than a barrier',
      legacyLogin.body?.user?.passwordPredatesPolicy === true);
    const legacyTok = legacyLogin.body.token;
    ok('...and its session works normally in the meantime',
      (await req('GET', '/api/auth/me', legacyTok)).status === 200);
    ok('...but the moment it changes its password, the full policy applies',
      (await req('POST', '/api/auth/change-password', legacyTok, { oldPassword: 'short', newPassword: 'letmein' })).status === 400);
    const transitioned = await req('POST', '/api/auth/change-password', legacyTok, { oldPassword: 'short', newPassword: 'wattle-gate-tin-roof' });
    ok('...and a good one is accepted', transitioned.status < 300, transitioned.body?.message || '');
    ok('...after which the flag is gone, because there is nothing left to transition',
      (await req('GET', '/api/auth/me', legacyTok)).body?.passwordPredatesPolicy === undefined);
    ok('The seeded administrator, whose password predates all of this, still signs in',
      !!(await login('gloria', 'lgerp')).body?.token);

    // The deliberate way to finish the transition, for a council whose ISMS
    // says every credential must have been set under the current policy.
    await db.query(`UPDATE platform.app_user SET password_changed_at=NULL WHERE username='fin_user'`);
    const forced = await req('POST', '/api/users/require-password-change', adminTok, {});
    ok('An administrator can ask everybody whose password predates the policy to choose a new one',
      forced.status < 300 && Number(forced.body?.required) >= 1, `${forced.body?.required} account(s)`);
    ok('...without locking themselves into the change-password screen while they do it',
      (await req('GET', '/api/users', adminTok)).status === 200);
    ok('...and the person is then asked at their next sign-in',
      ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'fin_user')?.mustChange === true);

    /* ======================================================================
     * 19. SECRETS ARE ENCRYPTED AT REST.
     *
     * The finding: five values sat in this database in clear text — the OIDC
     * client secret, every TOTP seed, the mail password and Graph client
     * secret, the AI provider key, and the VAPID private key. `Backup.bat`
     * writes an unencrypted pg_dump fourteen times over, so a dump is not a
     * theoretical artefact; it is a file in a folder.
     *
     * The TOTP seed is the sharpest, and the reason the checks below go
     * further than "is it ciphertext": with the seed, an attacker generates
     * valid codes forever, and nothing — no failed attempt, no lockout, no
     * login event — looks wrong.
     * ==================================================================== */
    section('19. The five stored secrets are encrypted at rest, and bound to their row');

    /* The second-factor VERIFY endpoint is rate limited to twelve attempts a
     * minute per address, and §15 deliberately burns that budget to prove the
     * limit works. Two checks below have to reach that endpoint for real, so the
     * clock is started here and awaited only when they are — everything else in
     * this section runs while it ticks, which costs the suite seconds rather
     * than a minute. */
    const mfaBudgetRestored = sleep(62_000);

    const vaultMod = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'identity', 'secret-vault.js'));
    const storeMod = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'identity', 'secret-store.js'));
    const { SecretVault, SecretUnavailableError } = vaultMod;

    // Put a real value into every one of the five, through the endpoints an
    // administrator uses — never with a direct UPDATE, because the whole point
    // is that the application is the only thing that can write one.
    const PLAIN = {
      sso: 'oidc-client-secret-9f2a',
      smtp: 'sup3r-secret-mailbox-password',
      graph: 'entra-app-client-secret-xyz',
      ai: 'sk-ant-authtest-key',
    };
    await setSso({ clientSecret: PLAIN.sso });
    await req('PATCH', '/api/email/settings', adminTok, {
      provider: 'smtp', host: 'smtp.example.test', port: 587, user: 'mail@example.test',
      pass: PLAIN.smtp, clientSecret: PLAIN.graph, fromEmail: 'noreply@example.test', fromName: 'Demo Council',
    });
    await req('POST', '/api/sr/ai/config', adminTok, { enabled: false, provider: 'anthropic', endpoint: 'https://example.test/v1', model: 'x', apiKey: PLAIN.ai });
    // Push mints its own keypair the first time a resident's app asks for the
    // application server key, so a throwaway resident is the honest way to make
    // that happen — the private half is what we are here to look at.
    const pushProbe = await req('POST', '/api/portal/register', null,
      { email: 'push.probe@example.test', password: 'wattle-gate-lorikeet-2', firstName: 'Peta', lastName: 'Prober' });
    ok('A resident account can be registered under the new password rules', !!pushProbe.body?.token, pushProbe.body?.message || '');
    await req('GET', '/api/portal/push/config', pushProbe.body?.token);
    // Section 17 stopped the mock identity provider; the round trip below needs
    // it back.
    await startIdp();

    // A second-factor seed, freshly enrolled — mfa_user's was reset in §15.
    await req('POST', '/api/users', adminTok, { username: 'seed_owner', password: 'HandoverTemp43', displayName: 'Sam Sealed', roleId: roId });
    const ownerSession = await signIn('seed_owner', 'HandoverTemp43');
    const ownerId = ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'seed_owner')?.id;
    const ownerEnrol = await req('POST', '/api/auth/mfa/enrol', ownerSession.token, {});
    const ownerSeed = ownerEnrol.body?.secret;
    ok('A second factor can be enrolled while the seed is encrypted at rest',
      (await req('POST', '/api/auth/mfa/enrol/confirm', ownerSession.token, { code: totp.totpNow(ownerSeed) })).body?.enabled === true);

    // ---- What is actually in the database ------------------------------
    const stored = {
      sso: (await db.query(`SELECT client_secret AS v FROM platform.sso_config WHERE id=1`)).rows[0]?.v,
      smtp: (await db.query(`SELECT settings#>>'{email,pass}' AS v FROM platform.council`)).rows[0]?.v,
      graph: (await db.query(`SELECT settings#>>'{email,clientSecret}' AS v FROM platform.council`)).rows[0]?.v,
      ai: (await db.query(`SELECT api_key AS v FROM property.sr_ai_config WHERE id=1`)).rows[0]?.v,
      push: (await db.query(`SELECT private_key AS v FROM platform.push_config WHERE id=1`)).rows[0]?.v,
      mfa: (await db.query(`SELECT mfa_secret AS v FROM platform.app_user WHERE id=$1`, [ownerId])).rows[0]?.v,
    };
    for (const [name, label] of [['sso', 'single sign-on client secret'], ['smtp', 'mail password'], ['graph', 'Graph client secret'],
                                 ['ai', 'AI provider key'], ['push', 'Web Push private key'], ['mfa', 'second-factor seed']]) {
      ok(`The ${label} is stored as an encrypted envelope, not as itself`,
        String(stored[name] || '').startsWith('lgs1.'), String(stored[name] || '').slice(0, 20));
    }
    // The blunt version of the same question, asked of the WHOLE database the
    // way somebody reading a dump would ask it.
    const dumpish = JSON.stringify(Object.values(stored)) + JSON.stringify(
      (await db.query(`SELECT settings::text AS s FROM platform.council`)).rows) + ownerSeed;
    ok('None of the plaintext values appears anywhere in the rows that used to hold them',
      !dumpish.includes(PLAIN.sso) && !dumpish.includes(PLAIN.smtp) && !dumpish.includes(PLAIN.graph) && !dumpish.includes(PLAIN.ai));
    ok('...and the second-factor seed is not sitting beside its ciphertext either',
      !String(stored.mfa).includes(ownerSeed));

    // ---- They still work, which is the other half of the claim ----------
    const mailUi = await req('GET', '/api/email/settings', adminTok);
    ok('The mail settings still report that a password and a client secret are stored',
      mailUi.body?.hasPassword === true && mailUi.body?.hasClientSecret === true);
    ok('...and still never hand either of them to the browser',
      !JSON.stringify(mailUi.body).includes(PLAIN.smtp) && !JSON.stringify(mailUi.body).includes(PLAIN.graph));
    ok('The single sign-on screen reports a client secret is stored, and does not return it',
      (await req('GET', '/api/admin/sso/config', adminTok)).body?.hasClientSecret === true &&
      !JSON.stringify((await req('GET', '/api/admin/sso/config', adminTok)).body).includes(PLAIN.sso));
    ok('The AI intake settings report a key is stored, and do not return it',
      (await req('GET', '/api/sr/ai/config', adminTok)).body?.hasKey === true &&
      !JSON.stringify((await req('GET', '/api/sr/ai/config', adminTok)).body).includes(PLAIN.ai));
    const ssoAfterEncryption = await ssoRoundTrip();
    ok('The federated sign-in round trip still completes with an encrypted client secret',
      !!ssoAfterEncryption.body?.token || ssoAfterEncryption.body?.mfaRequired === true,
      `status ${ssoAfterEncryption.status} ${ssoAfterEncryption.body?.message || ''}`);
    ok('Web Push still publishes an application server key to the resident app',
      /^[A-Za-z0-9_-]{80,}$/.test((await req('GET', '/api/portal/push/config', pushProbe.body?.token)).body?.publicKey || ''));

    // ---- It survives a restart, because the key is a FILE, not a process --
    const restarted = new SecretVault(KEYRING);          // what a fresh process does
    const ownerRef = { council: 'DEMO', table: 'platform.app_user', column: 'mfa_secret', rowKey: ownerId };
    ok('A freshly started process reads the same keyring file and decrypts what the running one wrote',
      restarted.open(stored.mfa, ownerRef) === ownerSeed);
    ok('The keyring lives outside the database, where a pg_dump cannot reach it', fs.existsSync(KEYRING));
    ok('...and it is a small file of keys, not the secrets themselves',
      !fs.readFileSync(KEYRING, 'utf8').includes(ownerSeed) && !fs.readFileSync(KEYRING, 'utf8').includes(PLAIN.smtp));
    ok('...and it says, in the file itself, that it must be backed up separately',
      /back.*up|safe/i.test(JSON.parse(fs.readFileSync(KEYRING, 'utf8'))._readme || ''));

    // ---- A WRONG KEY FAILS CLOSED. It never returns garbage. -------------
    const wrongVault = new SecretVault(OTHER_KEYRING);
    let wrongErr = null;
    try { wrongVault.open(stored.mfa, ownerRef); } catch (e) { wrongErr = e; }
    ok('A server holding a DIFFERENT key refuses to decrypt rather than returning nonsense',
      wrongErr instanceof SecretUnavailableError, wrongErr?.detail || String(wrongErr));
    ok('...and says which key the value was sealed with, so the diagnosis is two minutes rather than a fortnight',
      /keyring/i.test(wrongErr?.detail || ''));

    // ---- TAMPERING IS DETECTED. AEAD, not raw encryption. ---------------
    const parts = String(stored.mfa).split('.');
    // The FIRST character of the ciphertext, not the last: the last base64url
    // character of a value whose length is not a multiple of three carries spare
    // bits, so changing it can decode to the very same bytes and the test would
    // pass for the wrong reason.
    const flip = (str) => (str[0] === 'A' ? 'B' : 'A') + str.slice(1);
    let tamperErr = null;
    try { restarted.open([parts[0], parts[1], parts[2], flip(parts[3]), parts[4]].join('.'), ownerRef); } catch (e) { tamperErr = e; }
    ok('A single altered byte of ciphertext is detected and refused, not decrypted into rubbish',
      tamperErr instanceof SecretUnavailableError);

    // ---- IT CANNOT BE MOVED BETWEEN ROWS. This is the attack that the
    //      encryption alone would leave wide open: copy the administrator's
    //      TOTP row from an account you control, then sign in as them with
    //      your own authenticator app.
    const otherUserId = ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'wendy_eak')?.id;
    for (const [label, ref] of [
      ['another user’s row', { ...ownerRef, rowKey: otherUserId }],
      ['the half-finished-enrolment column beside it', { ...ownerRef, column: 'mfa_pending_secret' }],
      ['another council', { ...ownerRef, council: 'ALT' }],
      ['a different table entirely', { ...ownerRef, table: 'platform.sso_config' }],
    ]) {
      let moveErr = null;
      try { restarted.open(stored.mfa, ref); } catch (e) { moveErr = e; }
      ok(`A sealed value copied into ${label} refuses to decrypt`, moveErr instanceof SecretUnavailableError);
    }

    // The two checks that need the real verification endpoint, once its
    // per-address budget has come back (see the top of this section).
    await mfaBudgetRestored;
    const ownerChallenge = await login('seed_owner', ownerSession.password);
    const ownerVerify = await req('POST', '/api/auth/mfa/verify', null,
      { mfaToken: ownerChallenge.body?.mfaToken, code: totp.totpNow(ownerSeed, Date.now() + 30_000) });
    ok('The encrypted second-factor seed still verifies a real code from a real authenticator',
      ownerVerify.status < 300 && !!ownerVerify.body?.token, `status ${ownerVerify.status} ${ownerVerify.body?.message || ''}`);

    // The moving attack, end to end through the running server rather than
    // against the library: paste the owner's seed onto another account and try
    // to sign in as them with a code from the owner's authenticator.
    await db.query(
      `UPDATE platform.app_user SET mfa_secret=$2, mfa_enabled=true, mfa_last_step=NULL, mfa_failed_count=0, mfa_locked_until=NULL WHERE id=$1`,
      [otherUserId, stored.mfa]);
    const stolenChallenge = await login('wendy_eak', 'wendy-eak-temp-1');
    const stolen = await req('POST', '/api/auth/mfa/verify', null,
      { mfaToken: stolenChallenge.body?.mfaToken, code: totp.totpNow(ownerSeed, Date.now() + 60_000) });
    ok('A second-factor seed pasted onto ANOTHER account does not let a correct code sign in as them',
      stolen.status >= 400 && !stolen.body?.token, `status ${stolen.status} ${stolen.body?.message || ''}`);
    ok('...and the refusal names the remedy instead of silently waving the sign-in through',
      /ask an administrator to reset it/i.test(stolen.body?.message || ''), stolen.body?.message || '');
    ok('...and it is recorded, so an unreadable factor is visible rather than silent',
      ((await req('GET', '/api/login-events?q=wendy_eak', adminTok)).body || []).some((e) => e.event === 'mfa_unreadable'));
    await db.query(`UPDATE platform.app_user SET mfa_secret=NULL, mfa_enabled=false WHERE id=$1`, [otherUserId]);

    // ---- The administration view, which is what somebody opens the morning
    //      after restoring a backup onto a new machine.
    const health = await req('GET', '/api/admin/secrets', adminTok);
    ok('An administrator can see which stored secrets this server can actually read',
      health.status === 200 && Array.isArray(health.body?.secrets) && health.body.secrets.length >= 5);
    ok('...and every one of them reads correctly here', (health.body?.secrets || []).every((x) => x.readable));
    ok('...and the page names the active key by fingerprint without ever showing key material',
      /^[0-9a-f]{12}$/.test(health.body?.key?.activeKeyId || '') &&
      !JSON.stringify(health.body).includes(fs.readFileSync(KEYRING, 'utf8').match(/"key": "([^"]+)"/)[1]));
    ok('The status page needs admin.users, like a password reset does',
      (await req('GET', '/api/admin/secrets', roTok)).status === 403);

    /* ======================================================================
     * 20. THE ONE-TIME CONVERSION, AND KEY ROTATION.
     *
     * Migration 0195 cannot encrypt anything — the key is deliberately not in
     * the database — so the conversion is done once by the application, under
     * an advisory lock, in one transaction, BEFORE any of the five can be
     * read. This section drives that code directly against a database that has
     * been put back into its pre-upgrade state, which is the only way to prove
     * there is no window in which some values are sealed and some are not.
     * ==================================================================== */
    section('20. The upgrade converts every stored secret exactly once, and the key can be rotated');

    // A TenantService-shaped object over this suite's own pool, so the
    // conversion runs against a real database with real transactions.
    const shimTenant = {
      query: async (_council, text, params = []) => (await db.query(text, params)).rows,
      withUser: async (_council, userId, fn) => {
        const c = await db.connect();
        try {
          await c.query('BEGIN');
          await c.query('SELECT set_config($1,$2,true)', ['app.current_user_id', userId ?? '']);
          const r = await fn(c);
          await c.query('COMMIT');
          return r;
        } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
      },
    };

    // Put the database back the way an un-upgraded council's looks.
    const LEGACY = { sso: 'legacy-oidc-secret', ai: 'legacy-ai-key', push: 'legacy-vapid-scalar', smtp: 'legacy-mailbox-pw', mfa: 'LEGACYSEEDBASE32AAAAAAAAAAAAAAAA' };
    await db.query(`UPDATE platform.sso_config SET client_secret=$1 WHERE id=1`, [LEGACY.sso]);
    await db.query(`UPDATE property.sr_ai_config SET api_key=$1 WHERE id=1`, [LEGACY.ai]);
    await db.query(`UPDATE platform.push_config SET private_key=$1 WHERE id=1`, [LEGACY.push]);
    await db.query(`UPDATE platform.app_user SET mfa_secret=$2 WHERE id=$1`, [ownerId, LEGACY.mfa]);
    await db.query(`UPDATE platform.council SET settings = jsonb_set(settings, '{email,pass}', to_jsonb($1::text), true)`, [LEGACY.smtp]);
    await db.query(`UPDATE platform.secret_state SET migrated_at=NULL, key_id=NULL`);
    ok('A council that has not upgraded yet has all five sitting in clear text — which is the finding',
      (await db.query(`SELECT client_secret AS v FROM platform.sso_config WHERE id=1`)).rows[0].v === LEGACY.sso);

    const freshStore = new storeMod.SecretStore(restarted);
    const mode = await freshStore.ensureMigrated(shimTenant, 'DEMO');
    ok('The first thing that touches a secret after the upgrade converts every one of them', mode === 'done');
    const after = {
      sso: (await db.query(`SELECT client_secret AS v FROM platform.sso_config WHERE id=1`)).rows[0].v,
      ai: (await db.query(`SELECT api_key AS v FROM property.sr_ai_config WHERE id=1`)).rows[0].v,
      push: (await db.query(`SELECT private_key AS v FROM platform.push_config WHERE id=1`)).rows[0].v,
      smtp: (await db.query(`SELECT settings#>>'{email,pass}' AS v FROM platform.council`)).rows[0].v,
      mfa: (await db.query(`SELECT mfa_secret AS v FROM platform.app_user WHERE id=$1`, [ownerId])).rows[0].v,
    };
    ok('...so none of the five is left in clear text',
      Object.values(after).every((v) => String(v).startsWith('lgs1.')));
    ok('...and every one of them still decrypts to exactly what it was',
      restarted.open(after.sso, { council: 'DEMO', table: 'platform.sso_config', column: 'client_secret', rowKey: '1' }) === LEGACY.sso &&
      restarted.open(after.ai, { council: 'DEMO', table: 'property.sr_ai_config', column: 'api_key', rowKey: '1' }) === LEGACY.ai &&
      restarted.open(after.push, { council: 'DEMO', table: 'platform.push_config', column: 'private_key', rowKey: '1' }) === LEGACY.push &&
      restarted.open(after.mfa, ownerRef) === LEGACY.mfa);
    ok('...and the database records that it has been converted, and under which key',
      !!(await db.query(`SELECT migrated_at FROM platform.secret_state WHERE id=1`)).rows[0].migrated_at &&
      (await db.query(`SELECT key_id FROM platform.secret_state WHERE id=1`)).rows[0].key_id === restarted.activeKeyId());
    // Running it again must be a no-op — a second pass that re-encrypted the
    // ciphertext would leave a value nothing could ever read.
    const twice = new storeMod.SecretStore(restarted);
    await twice.ensureMigrated(shimTenant, 'DEMO');
    ok('Running the conversion a second time changes nothing, so two instances starting together cannot double-encrypt',
      (await db.query(`SELECT client_secret AS v FROM platform.sso_config WHERE id=1`)).rows[0].v === after.sso);

    // ---- ROTATION -------------------------------------------------------
    const keyBefore = restarted.activeKeyId();
    const rotateRefused = await req('POST', '/api/admin/secrets/rotate', adminTok, {});
    ok('Rotating the key without confirming it is refused, because it rewrites every protected value',
      rotateRefused.body?.ok === false);
    const rotated = await req('POST', '/api/admin/secrets/rotate', adminTok, { confirm: 'ROTATE' });
    ok('An administrator can rotate the encryption key', rotated.status < 300 && rotated.body?.ok === true, rotated.body?.message || '');
    ok('...to a genuinely different key', !!rotated.body?.keyId && rotated.body.keyId !== keyBefore, `${keyBefore} → ${rotated.body?.keyId}`);
    ok('...re-sealing everything that was stored', Number(rotated.body?.resealed) >= 5, `${rotated.body?.resealed} value(s)`);
    const rotatedStore = (await db.query(`SELECT client_secret AS v FROM platform.sso_config WHERE id=1`)).rows[0].v;
    ok('...so what is in the database is different bytes than before', rotatedStore !== after.sso && rotatedStore.startsWith('lgs1.'));
    const afterRotation = new SecretVault(KEYRING);
    ok('...which the new key opens to the same value', 
      afterRotation.open(rotatedStore, { council: 'DEMO', table: 'platform.sso_config', column: 'client_secret', rowKey: '1' }) === LEGACY.sso);
    ok('...while the OLD key is kept, so nothing sealed under it becomes unreadable at the moment of rotation',
      JSON.parse(fs.readFileSync(KEYRING, 'utf8')).keys.some((k) => k.id === keyBefore));
    ok('...and everything the application reads still works afterwards',
      (await req('GET', '/api/email/settings', adminTok)).body?.hasPassword === true &&
      (await req('GET', '/api/admin/secrets', adminTok)).body?.secrets.every((x) => x.readable));

    /* =====================================================================
     * 21. THE PUBLISHED CREDENTIAL
     *
     * Every delivered zip seeds one staff account that can sign in: `gloria`,
     * with the password `lgerp`, holding ARRAY['*']. That password is printed in
     * README.md and in the installation guide, so it is public knowledge. Right
     * for an evaluation; wrong for a council that went live and did not get
     * round to it.
     *
     * The answer is two files and no new flag:
     *
     *   • seed 0082 clears must_change_password inside a `-- @demo-begin` fence,
     *     so a DEMONSTRATION install (and every suite in this folder, which is
     *     why this one can sign in as gloria at all) keeps the published
     *     sign-in, and a CLEAN install does not.
     *   • migration 0250 sets the flag on installs that already exist, while
     *     and only while the password is still the published one. Seeds that
     *     have run are never re-run, so a migration is the only thing that can
     *     reach them.
     *
     * The enforcement is AuthGuard's, and it is already proven above for
     * ordinary accounts. What is proven here is that it applies to THIS account,
     * that the two files above say what they are claimed to say, and that the
     * way out cannot lead back to the published password.
     *
     * This section is LAST in the file on purpose: it ends with gloria holding a
     * password of its own, which invalidates every token taken out above.
     * ===================================================================== */
    console.log('\n--- 21. The published credential ---');

    // The demonstration profile is what this suite loads, so the starting state
    // is the one an evaluator gets: the flag cleared, the password published.
    const shipped0 = (await db.query(
      `SELECT must_change_password AS mustchange,
              (password_hash = crypt('lgerp', password_hash)) AS shipped
         FROM platform.app_user WHERE username = 'gloria'`)).rows[0];
    ok('On a DEMONSTRATION install the shipped account signs in and works, which is what an evaluation needs',
      shipped0.mustchange === false && shipped0.shipped === true);

    // The two files, read rather than described. A fence that got deleted, or a
    // migration whose condition got widened to every account, is a change that
    // would go unnoticed until a council could not sign in at all.
    const seed0082 = fs.readFileSync(path.join(__dirname, 'seed', '0082_first_run_administrator.sql'), 'utf8');
    // lastIndexOf, because the header comment above the fence explains the fence
    // and names both markers. indexOf would slice out that sentence instead.
    const clearStmt = seed0082.slice(seed0082.lastIndexOf('-- @demo-begin'), seed0082.lastIndexOf('-- @demo-end'));
    ok('The clearing of must_change_password lives inside the demonstration fence, so a clean install never runs it',
      seed0082.includes('-- @demo-begin') && seed0082.includes('-- @demo-end')
      && /must_change_password\s*=\s*false/.test(clearStmt));
    ok('...and nothing outside that fence clears it',
      !/must_change_password\s*=\s*false/.test(seed0082.replace(clearStmt, '')));

    const mig0250 = fs.readFileSync(
      path.join(__dirname, 'migrations', '0250_shipped_credential_must_change.sql'), 'utf8');
    const mig0250Sql = mig0250.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n').trim();
    ok('Migration 0250 is scoped to the one shipped username and to the published password only',
      /username\s*=\s*'gloria'/.test(mig0250Sql)
      && /crypt\('lgerp',\s*password_hash\)/.test(mig0250Sql)
      && !/DELETE|DROP|is_active\s*=/i.test(mig0250Sql), mig0250Sql.replace(/\s+/g, ' ').slice(0, 160));

    // Now run the migration's own statement, out of the shipped file, against
    // this database. Not a retyped equivalent: a retyped one would go on passing
    // after somebody edited the file.
    const locked0250 = await db.query(mig0250Sql);
    ok('Running it on an install that still has the published password locks that account to a password change',
      locked0250.rowCount === 1);
    // The same statement a second time. An upgrade re-runs nothing, but a
    // council rebuilding a database does, and a migration that is not idempotent
    // is one that fails the second time somebody needs it.
    ok('...and running it again changes nothing', (await db.query(mig0250Sql)).rowCount === 0);

    // THE ENFORCEMENT, ON THIS ACCOUNT, THROUGH HTTP. The password still works;
    // it is what the session may then DO that has changedPw, and it is the server
    // that decides, not a screen.
    const lockedLogin = await login('gloria', 'lgerp');
    const lockedTok = lockedLogin.body?.token;
    ok('The published password still signs in, so a council is never locked out of its own system',
      !!lockedTok && lockedLogin.body?.user?.mustChange === true,
      JSON.stringify({ token: !!lockedTok, mustChange: lockedLogin.body?.user?.mustChange }));
    const gatedRead = await req('GET', '/api/users', lockedTok);
    ok('...but that session can no longer read the user register',
      gatedRead.status === 403, `HTTP ${gatedRead.status}`);
    ok('...and the refusal says what to do rather than looking like an expired session',
      /change your password/i.test(String(gatedRead.body?.message || '')), String(gatedRead.body?.message || ''));
    ok('...while the three things somebody needs in order to finish and leave still work',
      (await req('GET', '/api/auth/me', lockedTok)).status === 200);

    // THE WAY OUT MUST NOT LEAD BACK. If the published password could simply be
    // ownPassword again, everything above would be a formality.
    const reuseSame = await req('POST', '/api/auth/change-password', lockedTok,
      { oldPassword: 'lgerp', newPassword: 'lgerp' });
    ok('The published password cannot be chosen as the new password', reuseSame.status >= 400,
      `HTTP ${reuseSame.status}`);
    const reuseDressedUp = await req('POST', '/api/auth/change-password', lockedTok,
      { oldPassword: 'lgerp', newPassword: 'Lgerp2026' });
    ok('...nor can it be got past by adding capitals and a year to it', reuseDressedUp.status >= 400,
      `HTTP ${reuseDressedUp.status}`);

    const ownPassword = 'Bellingen-Quarry-77';
    const changedPw = await req('POST', '/api/auth/change-password', lockedTok,
      { oldPassword: 'lgerp', newPassword: ownPassword });
    ok('A password of the council\'s own is accepted', changedPw.status < 300 && changedPw.body?.ok === true,
      JSON.stringify(changedPw.body || {}));
    const freeTok = (await login('gloria', ownPassword)).body?.token;
    ok('...and the account is a full administrator again immediately',
      !!freeTok && (await req('GET', '/api/users', freeTok)).status === 200);
    ok('...and the published password no longer signs in at all',
      (await login('gloria', 'lgerp')).status === 401);

    // And the migration must now leave that council alone for ever. Re-running
    // it against a ownPassword password would sign the administrator out of their own
    // system at the next request, for no reason.
    ok('The migration never touches an account whose password the council has already changed',
      (await db.query(mig0250Sql)).rowCount === 0);

    /* ---- 21. A SESSION THAT SHOULD HAVE ENDED, HAS -------------------------
     *
     * Found by mutation, and both of these were caught by nothing at all. The
     * staff session lookup carries two conditions beside the token hash,
     * `s.expires_at > now()` and `u.is_active`, and either could be dropped in a
     * refactor with every suite in this gate staying green.
     *
     * Every pass on this system has asked "can a resident get into the staff
     * surface", which is well defended: breaking that separation lights up
     * twenty-eight assertions. Nobody had asked the opposite question, which is
     * the one a council asks on an ordinary Tuesday. When somebody leaves, or is
     * suspended, or simply goes home, does their session actually stop?
     *
     * `/api/auth/me` is the probe rather than a register, deliberately: the
     * question here is whether the SESSION is still a session, and a permissioned
     * route would answer with that question tangled up in what the role may read.
     *
     * Both states are produced by reaching into the tables directly, because
     * neither can be made over HTTP: a session cannot be aged from outside and an
     * officer cannot deactivate themselves mid-request. The token is proved to
     * WORK first in each case, so the refusal that follows is the product
     * refusing a live credential rather than rejecting rubbish — the standard the
     * resident-side credential sweeps already hold themselves to. */
    {
      /* The Read-Only account the suite already has, and this section runs LAST
         for that reason: it deactivates the account to prove the point, and doing
         that in the middle would make every later assertion about that role pass
         or fail for a reason that has nothing to do with what it is testing. */
      const doomed = await signIn('ro_user', roPassword);
      ok('A fresh staff session works, which is what makes the two refusals below mean something',
        !!doomed.token && (await req('GET', '/api/auth/me', doomed.token)).status === 200,
        `token ${!!doomed.token}`);

      // 1. Age it past its expiry. Nothing else about it changes.
      await db.query(`UPDATE platform.app_session SET expires_at = now() - interval '1 minute'
                       WHERE token_hash = encode(digest($1, 'sha256'), 'hex')`, [doomed.token]);
      const afterExpiry = await req('GET', '/api/auth/me', doomed.token);
      ok('AN EXPIRED STAFF SESSION IS REFUSED, so a token that was valid once does not stay valid',
        afterExpiry.status === 401, `status ${afterExpiry.status}`);

      // 2. A fresh session for an officer the council then deactivates. This is
      //    the leaver case, and the one with a date attached to it.
      const leaver = await signIn('ro_user', doomed.password || roPassword);
      ok('…and that officer’s new session works before they are deactivated',
        !!leaver.token && (await req('GET', '/api/auth/me', leaver.token)).status === 200,
        `token ${!!leaver.token}`);
      await db.query(`UPDATE platform.app_user SET is_active=false WHERE username='ro_user'`);
      const afterDeactivate = await req('GET', '/api/auth/me', leaver.token);
      ok('A DEACTIVATED OFFICER’S EXISTING SESSION IS REFUSED, so deactivating an account ends it '
        + 'rather than merely stopping the next sign-in',
        afterDeactivate.status === 401, `status ${afterDeactivate.status}`);
      await db.query(`UPDATE platform.app_user SET is_active=true WHERE username='ro_user'`);
      ok('…and re-activating the account lets a session work again, so the refusal above was about the '
        + 'account being off and not about the token being broken',
        (await req('GET', '/api/auth/me', leaver.token)).status === 200);
    }

    /* ======================================================================
     * 21. THE ROUTES THAT TURN A SECURITY CONTROL OFF
     *
     * Found by asking the route-coverage ratchet which WRITES nothing in db/
     * drives, and then reading the list for the ones that matter. Six of them
     * were in this area, and they are the six that a person who had got hold of
     * an administrator's session would reach for first: the list of who has a
     * second factor, turning one's own factor off, replacing the recovery codes,
     * requiring a factor of a whole role, breaking a federated link, and
     * deactivating an account.
     *
     * Every one of them worked. None of them was tested. An untested write that
     * removes a control is the worst kind of hole in a suite this size, because
     * nothing would have said a word if one of them had stopped auditing, or
     * started accepting a read-only session, or begun handing back the secret.
     * ==================================================================== */
    section('21. The routes that turn a security control off');

    /* ---- THE LIST AN ADMINISTRATOR WORKS FROM --------------------------- */
    const factorList = await req('GET', '/api/admin/mfa/users', adminTok);
    ok('An administrator can see who has a second factor and who does not',
      factorList.status === 200 && Array.isArray(factorList.body)
      && factorList.body.some((u) => u.username === 'mfa_user'),
      `status ${factorList.status}, ${(factorList.body || []).length} user(s)`);
    /* THE ASSERTION THAT MATTERS ON THIS ROUTE. It is a list of second factors,
       which is to say a list of the most sensitive column in the user table, and
       a careless SELECT * would put every TOTP seed in the council on one screen
       for anybody holding admin.users. */
    ok('…and the list carries NO seed, no recovery code and no password hash: it says who, not what',
      !/mfa_secret|mfaSecret|password_hash|passwordHash|recoveryCodes"|recovery_code_hash/i.test(JSON.stringify(factorList.body || []))
      && !JSON.stringify(factorList.body || []).includes(mfaSecret),
      Object.keys((factorList.body || [])[0] || {}).join(', '));
    ok('…and a Read-Only session cannot read it, because it is user administration',
      (await req('GET', '/api/admin/mfa/users', roTok)).status === 403);
    {
      const anon = await req('GET', '/api/admin/mfa/users', null);
      ok('…nor can a caller with no session at all', anon.status === 401, String(anon.status));
    }

    /* ---- TURNING YOUR OWN FACTOR OFF, WHICH NEEDS THE CURRENT CODE ------
     *
     * The account was reset by an administrator above, so it enrols again here.
     * That also makes the point that a reset leaves the person able to enrol a
     * new device rather than locked out of their own account. */
    const reSess = await signIn('mfa_user', mfaSession.password);
    const reEnrol = await req('POST', '/api/auth/mfa/enrol', reSess.token, {});
    const reSecret = reEnrol.body?.secret;
    const reConfirm = await req('POST', '/api/auth/mfa/enrol/confirm', reSess.token, { code: totp.totpNow(reSecret) });
    ok('Somebody whose factor was reset can enrol a new device, so a reset is not a lockout',
      reConfirm.status < 300 && reConfirm.body?.enabled === true, reConfirm.body?.message || '');
    const reRecovery = reConfirm.body?.recoveryCodes || [];

    const wrongDisable = await req('POST', '/api/auth/mfa/disable', reSess.token, { code: '000000' });
    ok('TURNING YOUR OWN SECOND FACTOR OFF NEEDS THE CURRENT CODE, so a borrowed session cannot do it',
      wrongDisable.status >= 400, `status ${wrongDisable.status}`);
    ok('…and the factor is still on afterwards, which is the part that matters',
      (await req('GET', '/api/auth/mfa/status', reSess.token)).body?.enabled === true);

    /* ---- REPLACING THE RECOVERY CODES ----------------------------------
     *
     * Ten codes that each bypass the second factor once. Replacing them has to
     * KILL the old set: a council that printed a sheet, lost it, and generated a
     * new one would otherwise have twenty live bypasses and no idea. */
    const wrongRegen = await req('POST', '/api/auth/mfa/recovery-codes', reSess.token, { code: '000000' });
    ok('Replacing the recovery codes needs the current code too',
      wrongRegen.status >= 400, `status ${wrongRegen.status}`);
    /* THE CODE IS FROM THE NEXT STEP, deliberately. A code this product has
       already accepted cannot be replayed — which section 15 proves and which
       makes every later assertion in this section depend on using a code the
       account has not seen. One step ahead is inside the skew window and is a
       higher step than the one enrolment just consumed. */
    const regen = await req('POST', '/api/auth/mfa/recovery-codes', reSess.token,
      { code: totp.totpNow(reSecret, Date.now() + 30_000) });
    const newRecovery = regen.body?.recoveryCodes || [];
    ok('…and with it, a fresh set of ten is issued',
      regen.status < 300 && newRecovery.length === 10, `status ${regen.status}, ${newRecovery.length} code(s)`);
    ok('…which are not the old ones',
      newRecovery.length === 10 && reRecovery.length === 10
      && !newRecovery.some((c) => reRecovery.includes(c)));
    ok('…and the count is back to ten rather than counting both sets',
      (await req('GET', '/api/auth/mfa/status', reSess.token)).body?.recoveryCodesRemaining === 10);
    /* THE OLD SHEET IS DEAD. Driven through the sign-in challenge, because that
       is the only place a recovery code is ever accepted. */
    {
      const challenge = await login('mfa_user', mfaSession.password);
      const oldCode = await req('POST', '/api/auth/mfa/verify', null,
        { mfaToken: challenge.body?.mfaToken, code: reRecovery[0] });
      ok('A RECOVERY CODE FROM THE OLD SHEET NO LONGER WORKS, so replacing the set revokes it',
        oldCode.status >= 400, `status ${oldCode.status}`);
      const newCode = await req('POST', '/api/auth/mfa/verify', null,
        { mfaToken: challenge.body?.mfaToken, code: newRecovery[0] });
      ok('…and one from the new sheet does, so the refusal above was about the code and not the ticket',
        newCode.status < 300 && !!newCode.body?.token, `status ${newCode.status}`);
    }

    /* And the next one after that, which means waiting for the clock: two steps
       ahead of now is outside the skew window, so the only honest way to get a
       third unused code is to let thirty seconds pass. */
    await sleep(31_000);
    const goodDisable = await req('POST', '/api/auth/mfa/disable', reSess.token,
      { code: totp.totpNow(reSecret, Date.now() + 30_000) });
    ok('With the current code, a person can take their own second factor off',
      goodDisable.status < 300, `status ${goodDisable.status}`);
    ok('…and the account signs in with just its password again',
      !!(await login('mfa_user', mfaSession.password)).body?.token);
    ok('…and the removal is audited, so an account that quietly lost its factor can be found',
      (await db.query(
        `SELECT count(*)::int n FROM audit.audit_log
          WHERE entity_table='app_user' AND record_id=$1 AND action='update'
            AND 'mfa_enabled' = ANY(changed_keys)`, [mfaUserId])).rows[0].n > 0);

    /* ---- REQUIRING A FACTOR OF A WHOLE ROLE, through its own route -------
     *
     * The suite already proved the BEHAVIOUR by saving the role with the flag
     * set. The dedicated route is what an administrator's screen actually calls,
     * and it was driven by nothing. */
    {
      const role = ((await req('GET', '/api/roles', adminTok)).body || []).find((r) => r.code === 'read_only');
      const setOn = await req('POST', `/api/admin/mfa/roles/${role.id}/required`, adminTok, { required: true });
      ok('A second factor can be required of everyone holding a role, through the route the screen calls',
        setOn.status < 300, `status ${setOn.status}`);
      ok('…and the person holding that role is told they must, and why',
        (await req('GET', '/api/auth/mfa/status', roTok)).body?.required === true);
      ok('…and a Read-Only session cannot set it on its own role, which would be the whole point of trying',
        (await req('POST', `/api/admin/mfa/roles/${role.id}/required`, roTok, { required: false })).status === 403);
      await req('POST', `/api/admin/mfa/roles/${role.id}/required`, adminTok, { required: false });
      ok('…and switching it back off releases them',
        (await req('GET', '/api/auth/mfa/status', roTok)).body?.required !== true);
    }

    /* ---- BREAKING A FEDERATED LINK -------------------------------------- */
    {
      const linked = (await db.query(
        `SELECT id FROM platform.app_user WHERE external_subject IS NOT NULL ORDER BY sso_linked_at LIMIT 1`)).rows[0]?.id;
      ok('There is a federated account to unlink, from the single sign-on section above', !!linked);
      ok('A Read-Only session cannot break somebody\'s federated link',
        (await req('POST', `/api/admin/sso/unlink/${linked}`, roTok, {})).status === 403);
      const unlinked = await req('POST', `/api/admin/sso/unlink/${linked}`, adminTok, {});
      ok('An administrator can break a federated link, for somebody whose provider account is gone',
        unlinked.status < 300, `status ${unlinked.status}`);
      ok('…and the link really is gone from the account rather than merely marked',
        (await db.query(
          `SELECT count(*)::int n FROM platform.app_user
            WHERE id=$1 AND (external_idp IS NOT NULL OR external_subject IS NOT NULL OR sso_linked_at IS NOT NULL)`,
          [linked])).rows[0].n === 0);
    }

    /* ---- DEACTIVATING AN ACCOUNT, THROUGH THE ROUTE ---------------------
     *
     * Section 20 proves what a deactivated account's live session does, and it
     * proves it with an UPDATE straight to the table. That is the right way to
     * test the session layer and it leaves the route itself undriven, which is
     * how a leaver process that calls this and silently does nothing would never
     * be noticed. */
    {
      const victim = await req('POST', '/api/users', adminTok,
        { username: 'leaver_user', password: 'leaverpass1', displayName: 'Lee Ver', roleId: roId });
      const victimId = victim.body?.id
        || ((await req('GET', '/api/users', adminTok)).body || []).find((u) => u.username === 'leaver_user')?.id;
      const victimSess = await signIn('leaver_user', 'leaverpass1');
      ok('A new officer\'s session works', !!victimSess.token
        && (await req('GET', '/api/auth/me', victimSess.token)).status === 200);
      ok('A Read-Only session cannot deactivate an account',
        (await req('PATCH', `/api/users/${victimId}/active`, roTok, { isActive: false })).status === 403);
      const off = await req('PATCH', `/api/users/${victimId}/active`, adminTok, { isActive: false });
      ok('AN ADMINISTRATOR DEACTIVATES THE ACCOUNT THROUGH THE ROUTE the leaver screen calls',
        off.status < 300, `status ${off.status}`);
      ok('…and the officer\'s live session stops working at once, rather than at its expiry',
        (await req('GET', '/api/auth/me', victimSess.token)).status === 401);
      ok('…and they cannot sign in again',
        !(await login('leaver_user', victimSess.password)).body?.token);
      const back = await req('PATCH', `/api/users/${victimId}/active`, adminTok, { isActive: true });
      ok('…and the same route puts them back, for the officer who comes back from leave',
        back.status < 300 && !!(await login('leaver_user', victimSess.password)).body?.token,
        `status ${back.status}`);
      ok('…and both acts are on the account\'s audit trail',
        (await db.query(
          `SELECT count(*)::int n FROM audit.audit_log
            WHERE entity_table='app_user' AND record_id=$1 AND 'is_active' = ANY(changed_keys)`,
          [victimId])).rows[0].n >= 2);
    }

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ACCESS-CONTROL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Authentication, permissions and lockout are working.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin, db);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Access-control self-test could not run:', e.message); process.exit(2); });
