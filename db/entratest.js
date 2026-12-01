/* =============================================================================
 * entratest.js: roles from Microsoft Entra groups, SCIM provisioning and
 * leaver deprovisioning, and privileged sign-ins on their own (migration 0335;
 * WF-H8).
 *
 * A mock OpenID Connect provider in this process issues real RS256 ID tokens
 * carrying a groups claim; the SCIM calls are shaped the way Entra's
 * provisioning service sends them (application/scim+json, PATCH Operations
 * with capitalised op names, string "False").
 *
 * Routes this suite names:
 *   POST   /api/admin/sso/config
 *   GET    /api/admin/sso/config
 *   GET    /api/admin/sso/group-roles
 *   POST   /api/admin/sso/group-roles
 *   DELETE /api/admin/sso/group-roles/:id
 *   POST   /api/admin/sso/scim-token
 *   POST   /api/auth/sso/start
 *   POST   /api/auth/sso/callback
 *   GET    /api/scim/:council/v2/ServiceProviderConfig
 *   GET    /api/scim/:council/v2/ResourceTypes
 *   GET    /api/scim/:council/v2/Users
 *   GET    /api/scim/:council/v2/Users/:id
 *   POST   /api/scim/:council/v2/Users
 *   PUT    /api/scim/:council/v2/Users/:id
 *   PATCH  /api/scim/:council/v2/Users/:id
 *   DELETE /api/scim/:council/v2/Users/:id
 *   GET    /api/scim/:council/v2/Groups
 *   GET    /api/scim/:council/v2/Groups/:id
 *   POST   /api/scim/:council/v2/Groups
 *   PUT    /api/scim/:council/v2/Groups/:id
 *   PATCH  /api/scim/:council/v2/Groups/:id
 *   DELETE /api/scim/:council/v2/Groups/:id
 *   GET    /api/audit-trail/sign-ins.csv
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const TEST_DB = 'lgerp_entratest';
const PORT = 4184;
const IDP_PORT = 4984;
const BASE = `http://127.0.0.1:${PORT}`;
const IDP_ISSUER = `http://127.0.0.1:${IDP_PORT}`;
const IDP_CLIENT_ID = 'lgerp-entra-test';
const IDP_REDIRECT = 'http://127.0.0.1:5198/';
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
let scimToken = null;
async function scim(method, p, body, token = scimToken) {
  const headers = { 'Content-Type': 'application/scim+json', Accept: 'application/scim+json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, type: r.headers.get('content-type') || '' };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.body?.detail || r?.text || '').slice(0, 240);

// ---- a mock OpenID Connect provider -----------------------------------------
const b64u = (b) => Buffer.from(b).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const idp = { server: null, claims: {}, pending: new Map() };
function idToken(nonce) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'k1', typ: 'JWT' };
  const payload = { iss: IDP_ISSUER, aud: IDP_CLIENT_ID, iat: now, nbf: now, exp: now + 300, nonce, ...idp.claims };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  return `${input}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(input), privateKey))}`;
}
function startIdp() {
  return new Promise((resolve) => {
    idp.server = http.createServer((rq, rs) => {
      const u = new URL(rq.url, IDP_ISSUER);
      const json = (o, code = 200) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(o)); };
      if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: IDP_ISSUER, authorization_endpoint: `${IDP_ISSUER}/authorize`, token_endpoint: `${IDP_ISSUER}/token`, jwks_uri: `${IDP_ISSUER}/jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
      if (u.pathname === '/jwks') return json({ keys: [jwk] });
      if (u.pathname === '/authorize') {
        const q = Object.fromEntries(u.searchParams);
        const code = 'code-' + crypto.randomBytes(8).toString('hex');
        idp.pending.set(code, { nonce: q.nonce, challenge: q.code_challenge });
        rs.writeHead(302, { Location: `${q.redirect_uri}?code=${code}&state=${encodeURIComponent(q.state)}` }); return rs.end();
      }
      if (u.pathname === '/token' && rq.method === 'POST') {
        let body = ''; rq.on('data', (c) => { body += c; });
        rq.on('end', () => {
          const p = new URLSearchParams(body); const rec = idp.pending.get(p.get('code'));
          if (!rec) return json({ error: 'invalid_grant' }, 400);
          idp.pending.delete(p.get('code'));
          if (b64u(crypto.createHash('sha256').update(p.get('code_verifier') || '').digest()) !== rec.challenge) return json({ error: 'invalid_grant' }, 400);
          return json({ token_type: 'Bearer', expires_in: 3600, access_token: 'at', id_token: idToken(rec.nonce) });
        });
        return;
      }
      return json({ error: 'not_found' }, 404);
    });
    idp.server.listen(IDP_PORT, '127.0.0.1', resolve);
  });
}
async function ssoSignIn(claims) {
  idp.claims = claims;
  const started = await api('POST', '/api/auth/sso/start', {});
  if (started.status >= 300) return started;
  const { authorizeUrl, state, browserToken } = started.body;
  const back = new URL((await fetch(authorizeUrl, { redirect: 'manual' })).headers.get('location'));
  return api('POST', '/api/auth/sso/callback', { code: back.searchParams.get('code'), state, browserToken });
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-entra-'));
const KEYRING = path.join(work, 'keyring.json');
let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  try { idp.server?.closeAllConnections?.(); idp.server?.close(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Entra groups and SCIM self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await startIdp();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING },
      stdio: process.env.EN_API_LOG ? ['ignore', fs.openSync(process.env.EN_API_LOG, 'w'), fs.openSync(process.env.EN_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const finRole = (await api('POST', '/api/roles', { name: 'EN Finance officer', permissions: ['finance.view', 'finance.edit'] }, gloria)).body?.id;
    const mgrRole = (await api('POST', '/api/roles', { name: 'EN Finance manager', permissions: ['finance.view', 'finance.edit', 'finance.admin'] }, gloria)).body?.id;
    const staffRole = (await api('POST', '/api/roles', { name: 'EN All staff', permissions: ['people.view'] }, gloria)).body?.id;
    ok('Three roles to map', !!(finRole && mgrRole && staffRole));
    const GROUP_FIN = '1f2e3d4c-0000-4000-8000-00000000f1a0';
    const GROUP_MGR = '1f2e3d4c-0000-4000-8000-00000000f1a1';
    const GROUP_ALL = '1f2e3d4c-0000-4000-8000-00000000a11a';

    section('1. The group to role mapping');
    let r = await api('POST', '/api/admin/sso/group-roles', { groupId: GROUP_FIN, groupName: 'Finance Officers', roleId: finRole, priority: 20 }, gloria);
    ok('An Entra group is mapped to a role', r.status < 300 && !!r.body?.id, msgOf(r));
    await api('POST', '/api/admin/sso/group-roles', { groupId: GROUP_MGR, groupName: 'Finance Managers', roleId: mgrRole, priority: 10 }, gloria);
    await api('POST', '/api/admin/sso/group-roles', { groupId: 'All Staff', groupName: 'All Staff (SCIM)', roleId: staffRole, priority: 100 }, gloria);
    const allMap = await api('POST', '/api/admin/sso/group-roles', { groupId: GROUP_ALL, groupName: 'All Staff', roleId: staffRole, priority: 100 }, gloria);
    r = await api('POST', '/api/admin/sso/group-roles', { groupId: GROUP_FIN.toUpperCase(), roleId: staffRole }, gloria);
    ok('The same group cannot be mapped twice, whatever its case', r.status === 400 && /already mapped/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/admin/sso/group-roles', { groupId: 'x', roleId: staffRole, priority: 'high' }, gloria);
    ok('Priority must be a whole number', r.status === 400, msgOf(r));
    r = await api('GET', '/api/admin/sso/group-roles', null, gloria);
    ok('The mapping lists in priority order', r.status === 200 && r.body?.length === 4 && r.body[0].groupName === 'Finance Managers', JSON.stringify((r.body || []).map((x) => x.groupName)));
    ok('…and a mapping is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='sso_group_role'`)) >= 4);

    section('2. Roles follow Entra groups at sign-in');
    const sso = { enabled: true, providerName: 'Test Entra', issuer: IDP_ISSUER, clientId: IDP_CLIENT_ID, redirectUri: IDP_REDIRECT,
      scopes: 'openid profile email', allowEmailMatch: true, autoProvision: true, autoProvisionRoleId: null, allowedDomains: [], endSession: true,
      groupSync: true, noGroupAction: 'refuse', groupClaim: 'groups', scimEnabled: false };
    r = await api('POST', '/api/admin/sso/config', sso, gloria);
    ok('Single sign-on is set with roles following groups', r.status < 300 && r.body?.groupSync === true && r.body?.noGroupAction === 'refuse', msgOf(r));
    r = await ssoSignIn({ sub: 'sub-pat', email: 'pat.finance@council.test', email_verified: true, name: 'Pat Finance', groups: [GROUP_FIN, 'some-unmapped-group'] });
    ok('A finance officer signs in and an account is made', r.status < 300 && !!r.body?.token, msgOf(r));
    const pat = await one(`SELECT u.id, r.name AS role, u.role_source FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id WHERE u.email='pat.finance@council.test'`);
    ok('…holding the role their group gives', pat?.role === 'EN Finance officer' && pat.role_source === 'groups', JSON.stringify(pat));
    ok('…and the sign-in log says why', Number(await val(`SELECT count(*) FROM platform.login_event WHERE user_id=$1 AND event='role_from_groups'`, [pat?.id])) === 1);
    r = await ssoSignIn({ sub: 'sub-pat', email: 'pat.finance@council.test', email_verified: true, name: 'Pat Finance', groups: [GROUP_FIN, GROUP_MGR] });
    ok('Promoted in Entra, the next sign-in gives the higher role (lowest priority number)', r.status < 300 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [pat.id])) === 'EN Finance manager');
    r = await ssoSignIn({ sub: 'sub-pat', email: 'pat.finance@council.test', email_verified: true, name: 'Pat Finance', roles: [GROUP_ALL] });
    ok('App roles in the roles claim are matched too', r.status < 300 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [pat.id])) === 'EN All staff');
    const before = Number(await val(`SELECT count(*) FROM platform.app_user`));
    r = await ssoSignIn({ sub: 'sub-guest', email: 'guest@council.test', email_verified: true, name: 'A Guest', groups: ['not-mapped'] });
    ok('Someone in none of the mapped groups is refused, saying why', r.status === 403 && /not in any Microsoft Entra group/.test(msgOf(r)), msgOf(r));
    ok('…and no account was made for them', Number(await val(`SELECT count(*) FROM platform.app_user`)) === before);
    await api('POST', '/api/admin/sso/config', { ...sso, noGroupAction: 'keep' }, gloria);
    r = await ssoSignIn({ sub: 'sub-pat', email: 'pat.finance@council.test', email_verified: true, name: 'Pat Finance', groups: [] });
    ok('Set to keep, they sign in with the role they already hold', r.status < 300 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [pat.id])) === 'EN All staff', msgOf(r));
    // Break glass
    await api('POST', '/api/users', { username: 'en_breakglass', password: 'copper-kettle-marigold-4', displayName: 'Break Glass', email: 'bg@council.test', roleId: mgrRole, mustChangePassword: false }, gloria);
    await tdb.query(`UPDATE platform.app_user SET local_login_always_allowed=true WHERE username='en_breakglass'`);
    r = await ssoSignIn({ sub: 'sub-bg', email: 'bg@council.test', email_verified: true, name: 'Break Glass', groups: [GROUP_ALL] });
    ok('A break-glass administrator signing in is never given a lesser role by a group', r.status < 300 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.username='en_breakglass'`)) === 'EN Finance manager', msgOf(r));
    await api('POST', '/api/admin/sso/config', { ...sso, groupSync: false }, gloria);
    r = await ssoSignIn({ sub: 'sub-pat', email: 'pat.finance@council.test', email_verified: true, name: 'Pat Finance', groups: [GROUP_MGR] });
    ok('Switched off, groups change nothing', r.status < 300 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [pat.id])) === 'EN All staff');

    section('3. SCIM: switched off until the council turns it on');
    r = await scim('GET', '/api/scim/DEMO/v2/Users', null, 'anything');
    ok('With provisioning off, every SCIM call is refused', r.status === 403 && /scim\+json/.test(r.type), `${r.status} ${r.type}`);
    await api('POST', '/api/admin/sso/config', { ...sso, groupSync: true, noGroupAction: 'refuse', scimEnabled: true }, gloria);
    r = await api('POST', '/api/admin/sso/scim-token', {}, gloria);
    scimToken = r.body?.token;
    ok('The administrator makes a provisioning token, shown once', r.status === 200 && /^lgscim_/.test(scimToken || '') && r.body.hint === scimToken.slice(-4));
    ok('…and only its hash is stored', (await val(`SELECT scim_token_hash FROM platform.sso_config`)) === crypto.createHash('sha256').update(scimToken).digest('hex'));
    ok('…and the hash is redacted from the audit trail', !JSON.stringify((await tdb.query(`SELECT new_data FROM audit.audit_log WHERE entity_table='sso_config' ORDER BY id DESC LIMIT 3`)).rows).includes(crypto.createHash('sha256').update(scimToken).digest('hex')));
    r = await api('GET', '/api/admin/sso/config', null, gloria);
    ok('The settings show the token\'s last four characters, never the token', r.body?.scimTokenHint === scimToken.slice(-4) && !JSON.stringify(r.body).includes(scimToken));
    r = await scim('GET', '/api/scim/DEMO/v2/Users', null, null);
    ok('No token: 401', r.status === 401);
    r = await scim('GET', '/api/scim/DEMO/v2/Users', null, 'lgscim_wrong');
    ok('A wrong token: 401', r.status === 401);
    r = await fetch(`${BASE}/api/scim/NOSUCH/v2/Users`, { headers: { Authorization: 'Bearer ' + scimToken } });
    ok('Another council\'s path does not accept this council\'s token', r.status >= 400 && r.status !== 200);
    r = await scim('GET', '/api/scim/DEMO/v2/ServiceProviderConfig');
    ok('Discovery: patch and filter supported, bulk not', r.status === 200 && r.body?.patch?.supported === true && r.body?.bulk?.supported === false);
    r = await scim('GET', '/api/scim/DEMO/v2/ResourceTypes');
    ok('…Users and Groups', r.status === 200 && r.body?.Resources?.length === 2);

    section('4. SCIM users: created, matched, kept current');
    r = await scim('GET', '/api/scim/DEMO/v2/Users?filter=' + encodeURIComponent('userName eq "jo.rates@council.test"'));
    ok('Entra first asks whether the user exists: no', r.status === 200 && r.body?.totalResults === 0 && r.body.schemas[0].includes('ListResponse'));
    r = await scim('POST', '/api/scim/DEMO/v2/Users', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'jo.rates@council.test', externalId: 'ext-jo', active: true,
      displayName: 'Jo Rates', emails: [{ primary: true, type: 'work', value: 'Jo.Rates@council.test' }], name: { givenName: 'Jo', familyName: 'Rates' } });
    const joId = r.body?.id;
    ok('Then creates them (201, SCIM shape, application/scim+json)', r.status === 201 && !!joId && r.body.userName === 'jo.rates@council.test' && r.body.active === true && /scim\+json/.test(r.type), msgOf(r));
    const jo = await one(`SELECT * FROM platform.app_user WHERE id=$1`, [joId]);
    ok('…an account with no local password, marked as provisioned', jo && jo.password_hash == null && jo.scim_managed === true && jo.scim_external_id === 'ext-jo' && jo.email === 'jo.rates@council.test');
    ok('…and no role until a group gives one', jo?.role_id == null);
    r = await scim('GET', '/api/scim/DEMO/v2/Users?filter=' + encodeURIComponent('userName eq "JO.RATES@council.test"'));
    ok('The filter finds them without regard to case', r.body?.totalResults === 1 && r.body.Resources[0].id === joId);
    r = await scim('GET', `/api/scim/DEMO/v2/Users/${joId}`);
    ok('…and by id', r.status === 200 && r.body?.emails?.[0]?.value === 'jo.rates@council.test');
    r = await scim('POST', '/api/scim/DEMO/v2/Users', { userName: 'jo.rates@council.test', active: true });
    ok('Creating them again is a 409 uniqueness error', r.status === 409 && r.body?.scimType === 'uniqueness');
    await api('POST', '/api/users', { username: 'kim', password: 'copper-kettle-marigold-4', displayName: 'Kim Hand', email: 'kim.made@council.test', roleId: staffRole, mustChangePassword: false }, gloria);
    r = await scim('POST', '/api/scim/DEMO/v2/Users', { userName: 'kim.made@council.test', externalId: 'ext-kim', active: true, displayName: 'Kim Made', emails: [{ primary: true, value: 'kim.made@council.test' }] });
    ok('An account made by hand before provisioning is linked by its email, not duplicated', r.status === 201 &&
      Number(await val(`SELECT count(*) FROM platform.app_user WHERE lower(email)='kim.made@council.test'`)) === 1 && (await val(`SELECT scim_managed FROM platform.app_user WHERE username='kim'`)) === true, msgOf(r));
    const kimId = r.body?.id;
    r = await scim('PATCH', `/api/scim/DEMO/v2/Users/${joId}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [
      { op: 'Replace', path: 'displayName', value: 'Jo Rates-Smith' }, { op: 'Replace', path: 'emails[type eq "work"].value', value: 'jo.smith@council.test' }] });
    ok('A name and email change in Entra reaches LGERP', r.status === 200 && r.body?.displayName === 'Jo Rates-Smith' && (await val(`SELECT email FROM platform.app_user WHERE id=$1`, [joId])) === 'jo.smith@council.test', msgOf(r));
    r = await scim('PATCH', `/api/scim/DEMO/v2/Users/${joId}`, { Operations: [{ op: 'Add', value: { 'name.familyName': 'Smith' } }] });
    ok('…including a family name sent on its own', r.status === 200 && r.body?.displayName === 'Jo Smith', r.body?.displayName);
    r = await scim('GET', '/api/scim/DEMO/v2/Users?filter=' + encodeURIComponent('title eq "x"'));
    ok('An unsupported filter is a 400 invalidFilter', r.status === 400 && r.body?.scimType === 'invalidFilter');
    r = await scim('GET', '/api/scim/DEMO/v2/Users/not-a-uuid');
    ok('An unknown user is 404 in SCIM\'s shape', r.status === 404 && r.body?.schemas?.[0]?.includes('Error'));

    section('5. SCIM groups set the role');
    r = await scim('POST', '/api/scim/DEMO/v2/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'All Staff', externalId: 'ent-all', members: [{ value: joId }] });
    const allGroup = r.body?.id;
    ok('Entra creates a group with a member', r.status === 201 && r.body?.members?.length === 1, msgOf(r));
    ok('…and the member gets the role mapped to that group\'s name', (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [joId])) === 'EN All staff');
    r = await scim('POST', '/api/scim/DEMO/v2/Groups', { displayName: 'Finance Officers', externalId: GROUP_FIN });
    const finGroup = r.body?.id;
    r = await scim('PATCH', `/api/scim/DEMO/v2/Groups/${finGroup}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Add', path: 'members', value: [{ value: joId }] }] });
    ok('Added to Finance Officers (mapped by its Entra object id), they get that role', r.status === 204 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [joId])) === 'EN Finance officer');
    r = await scim('PATCH', `/api/scim/DEMO/v2/Groups/${finGroup}`, { Operations: [{ op: 'Remove', path: `members[value eq "${joId}"]` }] });
    ok('Removed from it, they fall back to the role of the group they are still in', r.status === 204 &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [joId])) === 'EN All staff');
    r = await scim('GET', '/api/scim/DEMO/v2/Groups?filter=' + encodeURIComponent('displayName eq "all staff"'));
    ok('Groups are found by name', r.status === 200 && r.body?.totalResults === 1 && r.body.Resources[0].id === allGroup);
    r = await scim('GET', `/api/scim/DEMO/v2/Groups/${allGroup}`);
    ok('…and read with their members', r.status === 200 && r.body?.members?.[0]?.value === joId);
    r = await scim('PUT', `/api/scim/DEMO/v2/Groups/${finGroup}`, { displayName: 'Finance Officers', members: [{ value: kimId }] });
    ok('A group replaced whole takes its new members', r.status === 200 && r.body?.members?.length === 1 && r.body.members[0].value === kimId &&
      (await val(`SELECT r.name FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [kimId])) === 'EN Finance officer');
    ok('Group membership changes are in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='scim_group_member'`)) >= 3);

    section('6. Leavers are switched off, not deleted');
    // Give Jo a local password (the same hash as Kim's) so a session can be opened and then watched end.
    await tdb.query(`UPDATE platform.app_user SET password_hash = (SELECT password_hash FROM platform.app_user WHERE username='kim') WHERE id=$1`, [joId]);
    const joTok = (await api('POST', '/api/auth/login', { username: 'jo.rates@council.test', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Jo has a session open', !!joTok && (await api('GET', '/api/auth/me', null, joTok)).status === 200);
    r = await scim('PATCH', `/api/scim/DEMO/v2/Users/${joId}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    ok('Entra marks Jo inactive (a leaver)', r.status === 200 && r.body?.active === false, msgOf(r));
    const joAfter = await one(`SELECT is_active, deprovisioned_at FROM platform.app_user WHERE id=$1`, [joId]);
    ok('…the account is switched off and the time recorded', joAfter?.is_active === false && !!joAfter.deprovisioned_at);
    ok('…the session Jo had open stops working at once', (await api('GET', '/api/auth/me', null, joTok)).status === 401);
    ok('…Jo cannot sign in again', (await api('POST', '/api/auth/login', { username: 'jo.rates@council.test', password: 'copper-kettle-marigold-4' })).status >= 400);
    ok('…the sign-in log records the deprovisioning', Number(await val(`SELECT count(*) FROM platform.login_event WHERE user_id=$1 AND event='scim_deprovisioned'`, [joId])) === 1);
    ok('…and the audit trail records the account switched off', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='app_user' AND record_id=$1 AND new_data->>'is_active'='false'`, [joId])) >= 1);
    r = await scim('PATCH', `/api/scim/DEMO/v2/Users/${joId}`, { Operations: [{ op: 'replace', value: { active: true } }] });
    ok('Re-hired, Entra switches them back on', r.status === 200 && r.body?.active === true && (await val(`SELECT is_active FROM platform.app_user WHERE id=$1`, [joId])) === true);
    r = await scim('DELETE', `/api/scim/DEMO/v2/Users/${kimId}`);
    ok('A DELETE from Entra switches the account off (204) and keeps it', r.status === 204 &&
      (await val(`SELECT is_active FROM platform.app_user WHERE id=$1`, [kimId])) === false && Number(await val(`SELECT count(*) FROM platform.app_user WHERE id=$1`, [kimId])) === 1);
    r = await scim('PUT', `/api/scim/DEMO/v2/Users/${kimId}`, { userName: 'kim', active: true, displayName: 'Kim Made', emails: [{ value: 'kim.made@council.test', primary: true }] });
    ok('A full replace with active true switches it back on', r.status === 200 && r.body?.active === true);
    const bgId = await val(`SELECT id::text FROM platform.app_user WHERE username='en_breakglass'`);
    r = await scim('PATCH', `/api/scim/DEMO/v2/Users/${bgId}`, { Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    ok('A break-glass administrator cannot be switched off by provisioning', r.status === 409 && (await val(`SELECT is_active FROM platform.app_user WHERE id=$1`, [bgId])) === true, msgOf(r));
    r = await scim('POST', '/api/scim/DEMO/v2/Users', { userName: 'en_breakglass', active: true });
    ok('…nor taken over by a create', r.status === 409);
    const svcId = await val(`SELECT id::text FROM platform.app_user WHERE is_service_account LIMIT 1`);
    if (svcId) { r = await scim('GET', `/api/scim/DEMO/v2/Users/${svcId}`); ok('Service accounts are invisible to provisioning', r.status === 404); }
    r = await scim('DELETE', `/api/scim/DEMO/v2/Groups/${finGroup}`);
    ok('A group deleted in Entra is removed here, and its members\' roles worked out again', r.status === 204 && Number(await val(`SELECT count(*) FROM platform.scim_group WHERE id=$1`, [finGroup])) === 0);

    section('7. Privileged sign-ins on their own');
    const today = new Date().toISOString().slice(0, 10);
    const res = await fetch(`${BASE}/api/audit-trail/sign-ins.csv?from=${today}&to=${today}&privileged=1`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const csv = await res.text();
    ok('The privileged sign-ins export lists the administrators', res.status === 200 && /privileged accounts/.test(csv) && /,gloria,/.test(csv), String(res.status));
    ok('…and not ordinary staff', !/pat\.finance@council\.test,/.test(csv) && !/jo\.rates/.test(csv));
    const all = await (await fetch(`${BASE}/api/audit-trail/sign-ins.csv?from=${today}&to=${today}`, { headers: { ...H, Authorization: 'Bearer ' + gloria } })).text();
    ok('…while the full export has everyone', /pat\.finance@council\.test/.test(all) && /SCIM: switched off by provisioning/.test(all));

    r = await api('DELETE', `/api/admin/sso/group-roles/${allMap.body?.id}`, null, gloria);
    ok('A mapping can be removed', r.status < 300 && Number(await val(`SELECT count(*) FROM platform.sso_group_role`)) === 3);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  ENTRA RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
