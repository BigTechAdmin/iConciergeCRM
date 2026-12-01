// =============================================================================
// LGERP self-test — NATIVE PUSH: Apple (APNs) and Google (FCM HTTP v1).
//
// WHY THIS SUITE EXISTS, AND WHY IT IS NOT OPTIONAL
// -----------------------------------------------------------------------------
// NATIVE-APP.md says the single thing a store build genuinely buys is iOS push
// that works without a ritual. Push is therefore the whole case for one app per
// council, which makes it the one part that cannot be shipped on the strength of
// "it looked right". And it is the part that is hardest to be sure of, because
// there is no sandbox anybody can reach from here: no Apple developer account,
// no Firebase project, no device, and no route to either service.
//
// "We could not test it" is not an answer for the feature the whole decision
// rests on. So this suite is Apple and Google. It stands up:
//
//   * a real HTTP/2 server that speaks enough of the APNs protocol to accept a
//     request, VERIFY the provider token's ES256 signature against the key the
//     council configured, and answer with any status and reason Apple documents;
//   * a real HTTP server that speaks enough of Google's OAuth2 token exchange to
//     verify the RS256 service-account assertion, issue an access token, and
//     then require that token on the send.
//
// Everything from the resident tapping a switch, through consent, the delivery
// row and the job queue, to the bytes on the wire and back, is the shipped code
// path. The council's server cannot tell the difference.
//
// WHAT IS STILL NOT PROVEN HERE, said plainly rather than left to be discovered:
// that Apple and Google accept what we send. A mock cannot establish that. What
// it CAN establish — and what this suite does — is that every byte we send is
// the shape their published documentation describes, that our signatures verify
// against the keys we claim to have signed with, that every documented failure
// is handled the way it should be, and that the privacy rule holds identically
// on both. A real device will be the first to find anything left.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/nativepushtest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const http = require('http');
const http2 = require('http2');
const crypto = require('crypto');

const API_ROOT = path.join(__dirname, '..', 'apps', 'api');
// Nest decorators emit `design:paramtypes` through Reflect.metadata, so the
// polyfill has to be in place before any compiled provider is required.
require(path.join(API_ROOT, 'node_modules', 'reflect-metadata'));

// The SHIPPED modules, required straight out of the build the API is about to
// run. Deliberately not copies: a known-answer test that exercises a
// re-implementation proves nothing about what a council installs.
const PUSH_DIST = path.join(API_ROOT, 'dist', 'push');
const apnsMod = require(path.join(PUSH_DIST, 'apns.js'));
const fcmMod = require(path.join(PUSH_DIST, 'fcm.js'));
const payloadMod = require(path.join(PUSH_DIST, 'native-payload.js'));
const pushMod = require(path.join(PUSH_DIST, 'push.service.js'));
const webpush = require(path.join(PUSH_DIST, 'web-push-crypto.js'));

const TEST_DB = 'lgerp_nativepushtest';
const PORT = 4155;
// Auxiliary listeners get their own block, derived from this suite's own PORT,
// exactly as notificationtest.js does — every suite owns a unique main port in
// 4100-4160 and four private ports well clear of every other suite's.
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;
const APNS_PORT = AUX(0);
const FCM_PORT = AUX(1);
// A stand-in for Mozilla's or Google's WEB push service. This suite is about the
// native transports, but a resident's web subscriptions are half of every
// de-duplication case, and a web endpoint that could not be reached would make
// every delivery retry — which would then make the "one connection, one provider
// token" counts below measure the retries rather than the design.
const WEBPUSH_PORT = AUX(2);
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
const unb64 = (s) => webpush.unb64url(s);
const claimsOf = (jwt) => JSON.parse(unb64(String(jwt).split('.')[1]).toString('utf8'));
const headerOf = (jwt) => JSON.parse(unb64(String(jwt).split('.')[0]).toString('utf8'));

async function api(method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
}

async function waitFor(fn, timeoutMs = 25_000, everyMs = 250) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* keep waiting */ }
    if (Date.now() > until) return null;
    await sleep(everyMs);
  }
}

/* ---------------------------------------------------------------------------
 * The council's credentials, generated here.
 *
 * A real .p8 is a PKCS#8 PEM holding a P-256 private key, and a real Firebase
 * service account holds a 2048-bit RSA key in the same PEM shape. Generating
 * them means the mock services can VERIFY the signatures the shipped code
 * produces, which is the whole point: an unverified signature is a string with
 * two dots in it.
 * ------------------------------------------------------------------------- */
const appleKey = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const googleKey = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const APNS_KEY_ID = 'ABCD1234EF';
const APNS_TEAM_ID = 'TEAM123456';
const APNS_TOPIC = 'au.gov.nsw.demo.resident';
const FCM_PROJECT = 'demo-council-12345';
const FCM_CLIENT_EMAIL = 'lgerp-push@demo-council-12345.iam.gserviceaccount.com';

/* ---------------------------------------------------------------------------
 * The mock APNs service — a real HTTP/2 server.
 *
 * `http2.createServer` speaks plaintext HTTP/2 (h2c), and `http2.connect` over
 * an http:// address speaks it back, so the shipped ApnsClient runs unmodified
 * against this with only its host redirected. Everything else about it — the
 * long-lived session, the multiplexed streams, the provider token, the header
 * names, the `/3/device/<token>` path — is exactly what would go to Apple.
 *
 * It counts SESSIONS as well as requests, because "one connection, many
 * messages" is a property Apple enforces and one that is invisible in any
 * assertion about a single send.
 * ------------------------------------------------------------------------- */
const apns = {
  received: [], sessions: 0, server: null,
  next: null,           // one-shot { status, reason }
  reset() { this.received = []; this.next = null; },
  start() {
    return new Promise((resolve) => {
      this.server = http2.createServer();
      this.server.on('session', () => { this.sessions++; });
      this.server.on('stream', (stream, headers) => {
        const chunks = [];
        stream.on('data', (c) => chunks.push(c));
        stream.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const auth = String(headers['authorization'] || '');
          const jwt = auth.replace(/^bearer\s+/i, '');
          let verified = false, claims = null, header = null;
          try {
            const [h, p, s] = jwt.split('.');
            header = headerOf(jwt); claims = claimsOf(jwt);
            verified = crypto.verify('sha256', Buffer.from(`${h}.${p}`),
              { key: crypto.createPublicKey(appleKey.publicKey), dsaEncoding: 'ieee-p1363' }, unb64(s));
          } catch { verified = false; }
          this.received.push({ path: String(headers[':path'] || ''), headers, raw, jwt, verified, claims, header });
          const n = this.next; this.next = null;
          if (n && n.status >= 300) {
            stream.respond({ ':status': n.status, 'content-type': 'application/json' });
            stream.end(JSON.stringify(n.reason ? { reason: n.reason } : {}));
          } else {
            stream.respond({ ':status': 200, 'apns-id': crypto.randomUUID() });
            stream.end();
          }
        });
      });
      this.server.listen(APNS_PORT, '127.0.0.1', resolve);
    });
  },
  stop() { try { this.server && this.server.close(); } catch {} },
};

/* ---------------------------------------------------------------------------
 * The mock FCM service — the OAuth2 token exchange AND the send endpoint.
 *
 * Both halves matter. The token exchange is where the RS256 service-account
 * assertion is verified, and the send is where the access token that came out of
 * it has to be presented — so a client that skipped the exchange, cached
 * nothing, or sent the assertion itself as a bearer token would fail here rather
 * than at Google months later.
 * ------------------------------------------------------------------------- */
const fcm = {
  sends: [], tokenRequests: [], server: null, issued: 0,
  next: null, nextTokenStatus: null,
  reset() { this.sends = []; this.tokenRequests = []; this.next = null; this.nextTokenStatus = null; },
  start() {
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (req.url === '/token') {
            const form = new URLSearchParams(raw);
            const assertion = String(form.get('assertion') || '');
            let verified = false, claims = null, header = null;
            try {
              const [h, p, s] = assertion.split('.');
              header = headerOf(assertion); claims = claimsOf(assertion);
              verified = crypto.verify('sha256', Buffer.from(`${h}.${p}`), crypto.createPublicKey(googleKey.publicKey), unb64(s));
            } catch { verified = false; }
            this.tokenRequests.push({ grantType: String(form.get('grant_type') || ''), assertion, verified, claims, header });
            const st = this.nextTokenStatus; this.nextTokenStatus = null;
            if (st && st >= 300) { res.writeHead(st, { 'Content-Type': 'application/json' }); return res.end('{"error":"invalid_grant"}'); }
            this.issued++;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ access_token: `ya29.mock-${this.issued}`, token_type: 'Bearer', expires_in: 3600 }));
          }
          if (/\/v1\/projects\/[^/]+\/messages:send$/.test(req.url || '')) {
            let body = null; try { body = JSON.parse(raw); } catch { body = null; }
            this.sends.push({ url: req.url, headers: req.headers, body, raw });
            const n = this.next; this.next = null;
            if (n && n.status >= 300) {
              res.writeHead(n.status, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({
                error: { code: n.status, status: n.status === 404 ? 'NOT_FOUND' : 'UNKNOWN', message: 'mock',
                  details: n.errorCode ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: n.errorCode }] : [] },
              }));
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ name: `projects/${FCM_PROJECT}/messages/0:1` }));
          }
          res.writeHead(404); res.end();
        });
      });
      this.server.listen(FCM_PORT, '127.0.0.1', resolve);
    });
  },
  stop() { try { this.server && this.server.close(); } catch {} },
};

/** The web push service, which only has to accept opaque bytes and answer 201. */
const webPushMock = {
  received: [], server: null,
  reset() { this.received = []; },
  start() {
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => { this.received.push({ url: req.url }); res.writeHead(201); res.end(); });
      });
      this.server.listen(WEBPUSH_PORT, '127.0.0.1', resolve);
    });
  },
  stop() { try { this.server && this.server.close(); } catch {} },
};

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  apns.stop(); fcm.stop(); webPushMock.stop();
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

const hexToken = (seed) => crypto.createHash('sha256').update(seed).digest('hex');

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP native push self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  await apns.start();
  await fcm.start();
  await webPushMock.start();
  apiProc = spawn('node', [path.join(API_ROOT, 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      // The single switch that lets a loopback address stand in for a push
      // service. It defaults OFF, it gates the Apple and Google host overrides
      // below as well as the web-push endpoint check, and it must stay off
      // anywhere real.
      PUSH_ALLOW_LOOPBACK_ENDPOINT: 'true',
      PUSH_APNS_HOST: `http://127.0.0.1:${APNS_PORT}`,
      PUSH_FCM_BASE_URL: `http://127.0.0.1:${FCM_PORT}`,
      PUSH_VAPID_SUBJECT: 'mailto:notifications@council.test',
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const aTok = (await api('POST', '/api/portal/register', { email: 'native-a@example.com', password: 'quokka-lantern-51', firstName: 'Ada', lastName: 'Resident' })).body?.token;
    const bTok = (await api('POST', '/api/portal/register', { email: 'native-b@example.com', password: 'quokka-lantern-52', firstName: 'Bob', lastName: 'Resident' })).body?.token;
    const sTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!aTok || !bTok || !sTok) { console.error('Could not establish the test sessions.'); await cleanup(admin); process.exit(2); }
    const A = (m, p, b) => api(m, p, b, aTok);
    const B = (m, p, b) => api(m, p, b, bTok);
    const S = (m, p, b) => api(m, p, b, sTok);
    const custA = (await tdb.query(`SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email='native-a@example.com'`)).rows[0]?.customer_id;
    const custB = (await tdb.query(`SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email='native-b@example.com'`)).rows[0]?.customer_id;

    // =========================================================================
    section('1. base64url, against the RFC 4648 §10 test vectors');
    // =========================================================================
    // Everything below is a JWT, and a JWT is base64url with the padding
    // stripped. If this is wrong nothing else can be right, and it is the one
    // piece with published constants that do not depend on a key.
    const B64 = [['', ''], ['f', 'Zg'], ['fo', 'Zm8'], ['foo', 'Zm9v'], ['foob', 'Zm9vYg'], ['fooba', 'Zm9vYmE'], ['foobar', 'Zm9vYmFy']];
    ok('base64url encodes the RFC 4648 vectors, unpadded',
      B64.every(([plain, enc]) => webpush.b64url(Buffer.from(plain, 'utf8')) === enc),
      JSON.stringify(B64.map(([p]) => webpush.b64url(Buffer.from(p, 'utf8')))));
    ok('…and decodes them back', B64.every(([plain, enc]) => unb64(enc).toString('utf8') === plain));

    // =========================================================================
    section('2. The Apple provider token — ES256, verified rather than assumed');
    // =========================================================================
    // A provider token that does not verify is answered by Apple with a bare
    // 403, and by our mock with nothing at all, so the only way to know is to be
    // the verifier. The ORACLE is checked first: a signature this test makes
    // itself, with node's own `crypto.sign`, must verify under exactly the call
    // the assertions below use. Only then does verifying our own output mean
    // anything.
    const oracleInput = Buffer.from('oracle');
    const oracleSig = crypto.sign('sha256', oracleInput, { key: appleKey.privateKey, dsaEncoding: 'ieee-p1363' });
    ok('The ES256 verification used below is itself correct',
      crypto.verify('sha256', oracleInput, { key: crypto.createPublicKey(appleKey.publicKey), dsaEncoding: 'ieee-p1363' }, oracleSig)
      && oracleSig.length === 64,
      'checking our own signature with a broken checker would pass for the wrong reason');

    const at = apnsMod.signApnsToken({ keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, privateKeyPem: appleKey.privateKey });
    const [ah, ap_, as_] = at.split('.');
    ok('The token says ES256 and names the key', headerOf(at).alg === 'ES256' && headerOf(at).kid === APNS_KEY_ID,
      JSON.stringify(headerOf(at)));
    ok('…and is issued by the Apple team', claimsOf(at).iss === APNS_TEAM_ID);
    ok('…and carries `iat` and NOTHING else',
      typeof claimsOf(at).iat === 'number' && Object.keys(claimsOf(at)).sort().join(',') === 'iat,iss',
      `Apple derives the hour from iat and answers 403 to a token carrying exp — claims were ${JSON.stringify(claimsOf(at))}`);
    ok('The signature is 64 raw bytes, not DER', unb64(as_).length === 64,
      'Node signs to DER and JWS wants R||S; hand over the DER and Apple answers a bare 403');
    ok('…and it verifies against the .p8 the council configured',
      crypto.verify('sha256', Buffer.from(`${ah}.${ap_}`),
        { key: crypto.createPublicKey(appleKey.publicKey), dsaEncoding: 'ieee-p1363' }, unb64(as_)));
    ok('A tampered token does not verify',
      !crypto.verify('sha256', Buffer.from(`${ah}.${ap_}x`),
        { key: crypto.createPublicKey(appleKey.publicKey), dsaEncoding: 'ieee-p1363' }, unb64(as_)));
    // Roughly one signature in 256 has a short R or S, so a DER conversion
    // written against fixed offsets passes on Tuesday and fails on Thursday.
    let all64 = true, allVerify = true;
    for (let i = 0; i < 80; i++) {
      const t = apnsMod.signApnsToken({ keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, privateKeyPem: appleKey.privateKey, now: Date.now() + i * 1000 });
      const [h, p, s] = t.split('.');
      if (unb64(s).length !== 64) all64 = false;
      if (!crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: crypto.createPublicKey(appleKey.publicKey), dsaEncoding: 'ieee-p1363' }, unb64(s))) allVerify = false;
    }
    ok('Every one of 80 signatures is 64 bytes, however small R or S happens to be', all64);
    ok('…and every one of them verifies', allVerify);
    ok('An RSA key pasted into the Apple box is refused, by name',
      (() => { try { apnsMod.signApnsToken({ keyId: 'x', teamId: 'y', privateKeyPem: googleKey.privateKey }); return false; } catch (e) { return /elliptic-curve|Google service account/i.test(e.message); } })(),
      'the two credentials look alike in a form and are not interchangeable');

    // ---- the twenty-minute rule -------------------------------------------
    // Apple refuses a provider that mints tokens more often than once every 20
    // minutes, with an error that reads like a rate limit on MESSAGES.
    const client = new apnsMod.ApnsClient({
      keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, topic: APNS_TOPIC,
      privateKeyPem: appleKey.privateKey, environment: 'production',
    }, `http://127.0.0.1:${APNS_PORT}`);
    const t0 = Date.now();
    const first = client.token(false, t0);
    ok('A provider token is reused rather than re-minted for the next message',
      client.token(false, t0 + 60_000) === first);
    ok('…and is still reused ten minutes later', client.token(false, t0 + 10 * 60_000) === first);
    ok('…and is refreshed once it is nearly an hour old',
      client.token(false, t0 + 55 * 60_000) !== first, 'Apple gives a provider token one hour');
    const second = client.token(false, t0 + 55 * 60_000);
    ok('…but a forced refresh inside twenty minutes is refused',
      client.token(true, t0 + 55 * 60_000 + 60_000) === second,
      'Apple answers TooManyProviderTokenUpdates, which reads like a message rate limit and is not');
    client.close();

    // ---- Apple's two services are two different hosts ---------------------
    // `api.push.apple.com` and `api.sandbox.push.apple.com` hold DIFFERENT token
    // namespaces. A council piloting on TestFlight has sandbox tokens and live
    // ones at the same time, and the device row says which — so the send has to
    // honour the DEVICE's environment over the council's default. Getting this
    // wrong is invisible: it comes back as BadDeviceToken, which reads exactly
    // like a handset that has uninstalled the app.
    const routed = new apnsMod.ApnsClient({
      keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, topic: APNS_TOPIC,
      privateKeyPem: appleKey.privateKey, environment: 'production',
    });
    const hostFor = (env) => (routed)['hostFor'](env);
    ok('A device with no recorded environment goes to the council\'s configured service',
      hostFor(undefined) === apnsMod.APNS_HOST_PRODUCTION, hostFor(undefined));
    ok('…and a TestFlight device\'s sandbox token goes to the SANDBOX service instead',
      hostFor('sandbox') === apnsMod.APNS_HOST_SANDBOX, hostFor('sandbox'));
    ok('…which are two different Apple hosts, not one with a flag',
      apnsMod.APNS_HOST_PRODUCTION !== apnsMod.APNS_HOST_SANDBOX
      && /^https:\/\/api\.push\.apple\.com$/.test(apnsMod.APNS_HOST_PRODUCTION)
      && /^https:\/\/api\.sandbox\.push\.apple\.com$/.test(apnsMod.APNS_HOST_SANDBOX),
      `${apnsMod.APNS_HOST_PRODUCTION} / ${apnsMod.APNS_HOST_SANDBOX}`);
    routed.close();

    // =========================================================================
    section('3. The Google assertion — RS256, compared byte for byte');
    // =========================================================================
    // RSASSA-PKCS1-v1_5 is DETERMINISTIC, which makes this a stronger check than
    // the Apple one: the signature our code produces must equal, byte for byte,
    // the signature node produces over the same input. That pins the signing
    // input — the exact header, the exact claims, the exact dot — and not merely
    // the fact that something verifies.
    const assertion = fcmMod.signFcmAssertion({
      clientEmail: FCM_CLIENT_EMAIL, privateKeyPem: googleKey.privateKey,
      tokenUri: `http://127.0.0.1:${FCM_PORT}/token`, now: 1_700_000_000_000,
    });
    const [gh, gp, gs] = assertion.split('.');
    ok('The assertion says RS256', headerOf(assertion).alg === 'RS256' && headerOf(assertion).typ === 'JWT');
    const gc = claimsOf(assertion);
    ok('…is issued by, and subject to, the service account', gc.iss === FCM_CLIENT_EMAIL && gc.sub === FCM_CLIENT_EMAIL);
    ok('…asks for the messaging scope and nothing wider',
      gc.scope === 'https://www.googleapis.com/auth/firebase.messaging', gc.scope);
    ok('…is addressed to the token endpoint it will be sent to', gc.aud === `http://127.0.0.1:${FCM_PORT}/token`);
    ok('…and lives at most an hour, which is Google\'s cap', gc.exp - gc.iat === 3600, `${gc.exp - gc.iat}s`);
    ok('The signature is exactly what an independent signer produces over the same input',
      unb64(gs).equals(crypto.sign('sha256', Buffer.from(`${gh}.${gp}`), googleKey.privateKey)),
      'RS256 is deterministic, so this pins the signing input and not just that something verifies');
    ok('…and it verifies against the service account\'s public key',
      crypto.verify('sha256', Buffer.from(`${gh}.${gp}`), crypto.createPublicKey(googleKey.publicKey), unb64(gs)));
    ok('A key pasted with the JSON\'s escaped newlines still works',
      fcmMod.normalisePem(googleKey.privateKey.replace(/\n/g, '\\n')) === googleKey.privateKey.trim(),
      'copying "private_key" out of the downloaded JSON is how everybody does it, and it arrives with literal backslash-n');
    ok('An elliptic-curve key pasted into the Google box is refused, by name',
      (() => { try { fcmMod.signFcmAssertion({ clientEmail: 'x@y.z', privateKeyPem: appleKey.privateKey }); return false; } catch (e) { return /RSA|Apple \.p8/i.test(e.message); } })());

    // =========================================================================
    section('4. The payloads, against Apple\'s and Google\'s documented schemas');
    // =========================================================================
    const notice = pushMod.lockScreenPayload({
      councilName: 'Demo Council', categoryName: 'My Service updates',
      title: 'Your rates hardship application was declined',
      body: 'We assessed your application against clause 4 and were unable to approve it.',
      audience: 'customer', messageId: 'abc-123',
      linkScreen: 'ServiceRequestDetail', linkParams: { id: 'sr-999' },
    });
    const aps = payloadMod.apnsBody(notice);
    ok('The Apple payload puts the text where Apple renders it',
      typeof aps.aps?.alert?.title === 'string' && typeof aps.aps?.alert?.body === 'string');
    ok('…and asks for a sound, a thread and an ordinary interruption level',
      aps.aps.sound === 'default' && aps.aps['thread-id'] === notice.tag && aps.aps['interruption-level'] === 'active',
      'time-sensitive would break through a resident\'s focus mode, which a road closure is not entitled to do');
    ok('…and never asks for a silent push',
      aps.aps['content-available'] === undefined && aps.aps['mutable-content'] === undefined,
      'a background push wakes the app without telling the resident; the council has no business wanting one');
    ok('…and fits inside Apple\'s 4 KB ceiling with room to spare',
      Buffer.byteLength(JSON.stringify(aps), 'utf8') < 1024, `${Buffer.byteLength(JSON.stringify(aps), 'utf8')} bytes`);

    const msg = payloadMod.fcmMessage('tok', notice, 86_400).message;
    ok('The Google payload is an HTTP v1 message with a token and a notification',
      msg.token === 'tok' && typeof msg.notification?.title === 'string' && typeof msg.notification?.body === 'string');
    ok('…with the Android block Google documents',
      msg.android?.priority === 'NORMAL' && msg.android?.collapse_key === notice.tag
      && /^\d+s$/.test(String(msg.android?.ttl)) && msg.android?.notification?.tag === notice.tag,
      JSON.stringify(msg.android));
    ok('…and every data value is a string, which FCM requires',
      Object.values(msg.data).every((v) => typeof v === 'string'), JSON.stringify(msg.data));

    // ---- THE LOCK-SCREEN RULE, on Apple and Google ------------------------
    // This is the check the whole feature is constrained by. A push renders on a
    // locked screen in front of whoever is holding the phone — and on APNs and
    // FCM it is additionally read, in clear, by Apple and Google, because they
    // are the ones that draw it. Web Push is encrypted end to end and they are
    // not. So the native rule is the stricter of the two.
    const apsJson = JSON.stringify(aps);
    const fcmJson = JSON.stringify(payloadMod.fcmMessage('tok', notice, 86_400));
    ok('A notice about ONE resident sends no staff-written title to Apple or Google',
      !apsJson.includes('hardship') && !fcmJson.includes('hardship'),
      '"Your rates hardship application was declined" on a lock screen in front of somebody\'s family is a harm this product would cause itself');
    ok('…and the body is not sent on either',
      !apsJson.includes('clause 4') && !fcmJson.includes('clause 4'));
    ok('…what IS sent is the council and the category',
      aps.aps.alert.title === 'Demo Council · My Service updates' && /open the app/i.test(aps.aps.alert.body),
      aps.aps.alert.title);
    ok('…and the destination screen is withheld from Apple and Google entirely',
      !apsJson.includes('ServiceRequestDetail') && !fcmJson.includes('ServiceRequestDetail')
      && !apsJson.includes('sr-999') && !fcmJson.includes('sr-999'),
      'the web payload carries it happily because that payload is encrypted end to end; this one is not, and "this device\'s owner has an open service request" is not Apple\'s to know');

    const bcast = pushMod.lockScreenPayload({
      councilName: 'Demo Council', categoryName: 'Events and alerts',
      title: 'Bridge Street closed on Tuesday',
      body: 'Closed between 7am and 4pm for resurfacing.',
      audience: 'all', messageId: 'bc-1',
    });
    const bJson = JSON.stringify(payloadMod.apnsBody(bcast)) + JSON.stringify(payloadMod.fcmMessage('t', bcast, 60));
    ok('A council-wide broadcast MAY show its headline on a lock screen',
      payloadMod.apnsBody(bcast).aps.alert.title === 'Bridge Street closed on Tuesday'
      && payloadMod.fcmMessage('t', bcast, 60).message.notification.title === 'Bridge Street closed on Tuesday',
      'the identical sentence went to the whole local government area, so it cannot be about the person holding the phone');
    ok('…but never its body, on either transport', !bJson.includes('resurfacing'));

    // =========================================================================
    section('5. Every documented failure, and which one deletes a registration');
    // =========================================================================
    const APPLE = [
      [200, '', 'delivered', 'accepted'],
      [410, '{"reason":"Unregistered"}', 'gone', 'the app has been uninstalled — the only definitive answer'],
      [400, '{"reason":"BadDeviceToken"}', 'failed', 'ALSO what a good token looks like sent to the wrong one of Apple\'s two hosts'],
      [400, '{"reason":"DeviceTokenNotForTopic"}', 'failed', 'the token belongs to a different app'],
      [400, '{"reason":"TopicDisallowed"}', 'failed', 'the topic is not this key\'s bundle identifier'],
      [400, '{"reason":"PayloadTooLarge"}', 'failed', 'our message, not their device'],
      [403, '{"reason":"InvalidProviderToken"}', 'failed', 'the council\'s key, team or key id is wrong'],
      [403, '{"reason":"ExpiredProviderToken"}', 'retry', 'one fresh signature and try again'],
      [429, '{"reason":"TooManyRequests"}', 'retry', 'Apple is throttling'],
      [429, '{"reason":"TooManyProviderTokenUpdates"}', 'retry', 'we minted tokens too fast'],
      [500, '{"reason":"InternalServerError"}', 'retry', 'Apple\'s problem'],
      [503, '{"reason":"ServiceUnavailable"}', 'retry', 'Apple\'s problem'],
    ];
    const appleWrong = APPLE.filter(([st, body, want]) =>
      apnsMod.interpret(st, body, { environment: 'production', topic: APNS_TOPIC }).result !== want);
    ok(`All ${APPLE.length} documented Apple answers are handled as they should be`,
      appleWrong.length === 0,
      appleWrong.map(([st, b, want]) => `${st} ${b} wanted ${want} got ${apnsMod.interpret(st, b, { environment: 'production', topic: APNS_TOPIC }).result}`).join(' | '));
    ok('BadDeviceToken does NOT delete the resident\'s registration',
      apnsMod.interpret(400, '{"reason":"BadDeviceToken"}', { environment: 'sandbox', topic: APNS_TOPIC }).result === 'failed',
      'it is what a perfectly good production token looks like sent to the sandbox host, and deleting on it would silently unregister a whole council\'s iPhones because somebody ticked the wrong box');
    ok('…and it says which environment it was tried against, so it is diagnosable',
      /sandbox/.test(apnsMod.interpret(400, '{"reason":"BadDeviceToken"}', { environment: 'sandbox', topic: APNS_TOPIC }).detail || ''));
    ok('ExpiredProviderToken asks for a new signature rather than a new device',
      apnsMod.interpret(403, '{"reason":"ExpiredProviderToken"}', { environment: 'production', topic: 'x' }).retryWithNewToken === true);

    const GOOGLE = [
      [200, '{}', 'delivered'],
      [404, '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}', 'gone'],
      [400, '{"error":{"status":"INVALID_ARGUMENT","message":"bad token"}}', 'failed'],
      [403, '{"error":{"status":"PERMISSION_DENIED","details":[{"errorCode":"SENDER_ID_MISMATCH"}]}}', 'failed'],
      [401, '{"error":{"status":"UNAUTHENTICATED"}}', 'failed'],
      [429, '{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"errorCode":"QUOTA_EXCEEDED"}]}}', 'retry'],
      [503, '{"error":{"status":"UNAVAILABLE"}}', 'retry'],
      [500, '{"error":{"status":"INTERNAL"}}', 'retry'],
    ];
    const googleWrong = GOOGLE.filter(([st, body, want]) => fcmMod.interpretFcm(st, body, FCM_PROJECT).result !== want);
    ok(`All ${GOOGLE.length} documented Google answers are handled as they should be`,
      googleWrong.length === 0,
      googleWrong.map(([st, b, want]) => `${st} wanted ${want} got ${fcmMod.interpretFcm(st, b, FCM_PROJECT).result}`).join(' | '));
    ok('SENDER_ID_MISMATCH is a configuration mismatch, not a device that went away',
      fcmMod.interpretFcm(403, '{"error":{"details":[{"errorCode":"SENDER_ID_MISMATCH"}]}}', FCM_PROJECT).result === 'failed'
      && /project/.test(fcmMod.interpretFcm(403, '{"error":{"details":[{"errorCode":"SENDER_ID_MISMATCH"}]}}', FCM_PROJECT).detail || ''));
    ok('A proxy\'s HTML error page does not crash the interpreter',
      fcmMod.interpretFcm(502, '<html>Bad Gateway</html>', FCM_PROJECT).result === 'retry');

    // =========================================================================
    section('6. A council with no Apple or Google credentials works exactly as today');
    // =========================================================================
    const before = await S('GET', '/api/push/native/settings');
    ok('Staff can see both transports before anything is configured', before.status < 300
      && (before.body?.transports || []).length === 2, `status ${before.status}`);
    const apnsBefore = (before.body?.transports || []).find((t) => t.transport === 'apns');
    ok('…each reported as unavailable WITH A REASON, rather than silently doing nothing',
      apnsBefore?.available === false && /not configured/i.test(apnsBefore?.reason || ''),
      apnsBefore?.reason);
    ok('…and the reason names what is still missing', /key id/i.test(apnsBefore?.reason || ''), apnsBefore?.reason);

    // A resident subscribes a browser AND registers a store-app installation on
    // the same class of device. With no Apple credential the native one cannot be
    // reached at all, so the browser must still be the target — this is the check
    // that a half-configured council does not go completely silent.
    const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
    const uaAuth = crypto.randomBytes(16);
    const webEndpoint = `http://127.0.0.1:${WEBPUSH_PORT}/push/ada-iphone`;
    ok('A resident can sign a browser up for alerts',
      (await A('POST', '/api/portal/push/subscribe', {
        endpoint: webEndpoint, keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
        deviceLabel: 'iPhone', deviceClass: 'iphone',
      })).status < 300);
    const appleToken = hexToken('ada-iphone-app');
    const reg = await A('POST', '/api/portal/push/register-device', {
      transport: 'apns', token: appleToken, deviceClass: 'iphone', deviceLabel: 'iPhone',
      installationId: 'install-ada-0001', bundleId: APNS_TOPIC, environment: 'production', appVersion: '1.0.0',
    });
    ok('…and register the store app on the same phone', reg.status < 300 && reg.body?.registered === true, `status ${reg.status}`);
    const unconfigured = (await tdb.query(`SELECT transport, device_class FROM platform.v_push_target WHERE customer_id=$1`, [custA])).rows;
    ok('With no Apple credential, the store registration is not a target at all',
      !unconfigured.some((r) => r.transport === 'apns'), JSON.stringify(unconfigured));
    ok('…and the browser is STILL the target — the council does not go silent',
      unconfigured.length === 1 && unconfigured[0].transport === 'web',
      'a native row that cannot be sent to must never be allowed to suppress one that can');

    // =========================================================================
    section('7. The credentials go in, and never come back out');
    // =========================================================================
    const savedApns = await S('PATCH', '/api/push/native/settings/apns', {
      keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, topic: APNS_TOPIC,
      environment: 'production', credential: appleKey.privateKey, isActive: true,
    });
    ok('Staff can save the Apple key', savedApns.status < 300, `status ${savedApns.status} ${JSON.stringify(savedApns.body).slice(0, 200)}`);
    const savedFcm = await S('PATCH', '/api/push/native/settings/fcm', {
      projectId: FCM_PROJECT, clientEmail: FCM_CLIENT_EMAIL,
      tokenUri: `http://127.0.0.1:${FCM_PORT}/token`, credential: googleKey.privateKey, isActive: true,
    });
    ok('…and the Google service account', savedFcm.status < 300, `status ${savedFcm.status} ${JSON.stringify(savedFcm.body).slice(0, 200)}`);

    const settings = (await S('GET', '/api/push/native/settings')).body;
    const settingsJson = JSON.stringify(settings);
    ok('The settings screen never receives the private key',
      !settingsJson.includes('PRIVATE KEY') && !settingsJson.includes(appleKey.privateKey.split('\n')[1])
      && !settingsJson.includes(googleKey.privateKey.split('\n')[1]),
      'GET /api/email/settings once returned the council\'s mailbox password to every staff member who opened the screen; this is the shape that fixed it');
    ok('…only whether one is stored', (settings.transports || []).every((t) => typeof t.hasCredential === 'boolean')
      && (settings.transports || []).every((t) => t.hasCredential === true));
    ok('…and both transports now report themselves usable',
      (settings.transports || []).every((t) => t.available === true && t.reason === null), settingsJson.slice(0, 300));
    ok('…and the identifying half IS shown, because that is what makes a mistake findable',
      (settings.transports || []).find((t) => t.transport === 'apns')?.apnsKeyId === APNS_KEY_ID
      && (settings.transports || []).find((t) => t.transport === 'fcm')?.fcmProjectId === FCM_PROJECT);

    const stored = (await tdb.query(`SELECT transport, credential FROM platform.push_credential ORDER BY transport`)).rows;
    ok('What is in the database is not the key',
      stored.every((r) => r.credential && !String(r.credential).includes('PRIVATE KEY')),
      'sealed by the same AES-256-GCM vault as the mail password and the single sign-on secret');
    ok('…and it is bound to its own row, so one transport\'s key cannot be moved to the other',
      (await (async () => {
        const vault = require(path.join(API_ROOT, 'dist', 'identity', 'secret-vault.js'));
        const apnsCipher = stored.find((r) => r.transport === 'apns').credential;
        try { vault.vault.open(apnsCipher, { council: 'DEMO', table: 'platform.push_credential', column: 'credential', rowKey: 'fcm' }); return false; }
        catch { return true; }
      })()),
      'the additional authenticated data binds council, table, column and row key');
    const secretsReport = await S('GET', '/api/admin/secrets');
    const nativeItem = (secretsReport.body?.secrets || []).find((s) => s.key === 'push.nativeCredential');
    ok('…and names it among the council\'s stored secrets',
      !!nativeItem && nativeItem.stored === true && nativeItem.readable === true,
      JSON.stringify(nativeItem));

    ok('Saving the form again with a blank key does not wipe the stored one',
      (await S('PATCH', '/api/push/native/settings/apns', { topic: APNS_TOPIC })).status < 300
      && (await tdb.query(`SELECT credential FROM platform.push_credential WHERE transport='apns'`)).rows[0].credential != null,
      'the screen cannot read the secret back, so it cannot send it back either — a literal blank would wipe it on every save');
    ok('Something that is not a private key is refused before it is sealed',
      (await S('PATCH', '/api/push/native/settings/apns', { credential: 'AAAA-not-a-key' })).status === 400);
    ok('A non-https Google token address is refused',
      (await S('PATCH', '/api/push/native/settings/fcm', { tokenUri: 'http://evil.example/token' })).status === 400,
      'it is a URL the council\'s own server posts a signed assertion to, from inside the council network');
    ok('…and the one that was already saved is untouched by the refusal',
      (await tdb.query(`SELECT fcm_token_uri AS u FROM platform.push_credential WHERE transport='fcm'`)).rows[0].u
        === `http://127.0.0.1:${FCM_PORT}/token`);

    // =========================================================================
    section('8. De-duplication — the store app and the PWA on one phone');
    // =========================================================================
    const targets = (await tdb.query(
      `SELECT transport, device_class FROM platform.v_push_target WHERE customer_id=$1 ORDER BY transport`, [custA])).rows;
    ok('One resident with the app AND the PWA on one iPhone is ONE target',
      targets.length === 1 && targets[0].transport === 'apns',
      JSON.stringify(targets));
    ok('…and it is the native one that wins',
      targets[0].transport === 'apns',
      'it is the channel that works on iOS without the home-screen ritual, and the one that reports its own death back');

    // A DIFFERENT class of device is untouched. This is why the vocabulary
    // distinguishes an iPhone from an iPad rather than collapsing both to 'ios'.
    await A('POST', '/api/portal/push/subscribe', {
      endpoint: `http://127.0.0.1:${WEBPUSH_PORT}/push/ada-ipad`,
      keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
      deviceLabel: 'iPad', deviceClass: 'ipad',
    });
    const withIpad = (await tdb.query(`SELECT transport, device_class FROM platform.v_push_target WHERE customer_id=$1 ORDER BY device_class`, [custA])).rows;
    ok('The same resident\'s iPad is a separate target and is still reached',
      withIpad.length === 2 && withIpad.some((r) => r.device_class === 'ipad' && r.transport === 'web'),
      JSON.stringify(withIpad));

    // 'other' is the bucket for "we could not tell", and an unknown must never
    // win an argument it cannot describe.
    const ub = crypto.createECDH('prime256v1'); ub.generateKeys();
    const ubAuth = crypto.randomBytes(16);
    await B('POST', '/api/portal/push/subscribe', {
      endpoint: `http://127.0.0.1:${WEBPUSH_PORT}/push/bob-unknown`,
      keys: { p256dh: webpush.b64url(ub.getPublicKey()), auth: webpush.b64url(ubAuth) },
    });
    await B('POST', '/api/portal/push/register-device', {
      transport: 'fcm', token: 'fcm-' + hexToken('bob-unknown-app'), installationId: 'install-bob-0001',
    });
    const bobTargets = (await tdb.query(`SELECT transport, device_class FROM platform.v_push_target WHERE customer_id=$1`, [custB])).rows;
    ok('An unclassified registration never suppresses another unclassified one',
      bobTargets.length === 2 && bobTargets.every((r) => r.device_class === 'other'),
      JSON.stringify(bobTargets));

    // Another resident's registrations are nobody's business but theirs.
    ok('De-duplication is per resident and never reaches across residents',
      (await tdb.query(`SELECT count(*)::int AS n FROM platform.v_push_target WHERE customer_id=$1`, [custB])).rows[0].n === 2);

    // The resident's own device list has to say which of their entries is live,
    // because otherwise this rule is invisible to the one person it affects.
    const devList = (await A('GET', '/api/portal/push/config')).body?.devices || [];
    const browserIphone = devList.find((d) => d.kind === 'browser' && d.deviceLabel === 'iPhone');
    ok('The resident\'s device list shows the browser entry as NOT receiving alerts',
      browserIphone && browserIphone.receivesAlerts === false,
      'the app on the same phone is getting them instead, and a list that showed both as live would be lying');
    ok('…while the app entry is', devList.find((d) => d.kind === 'app')?.receivesAlerts === true);
    ok('…and no device token or endpoint ever appears in it',
      !JSON.stringify(devList).includes(appleToken) && !JSON.stringify(devList).includes('127.0.0.1'),
      'a device token is a bearer capability, exactly like a push endpoint');

    // =========================================================================
    section('9. An Apple push goes out, end to end, through consent and the queue');
    // =========================================================================
    const cats = (await S('GET', '/api/notifications/categories')).body || [];
    const general = cats.find((c) => c.code === 'general');
    await A('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: true });
    await B('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: false });

    // A stale registration nobody has heard from in a year, planted so that the
    // opportunistic prune — which runs at most once an hour per council per
    // process — is exercised by this, the first send of the suite.
    await tdb.query(
      `INSERT INTO platform.push_device (customer_id, transport, token, token_hash, device_class, device_label, last_seen_at)
       VALUES ($1,'apns',$2,$3,'mac','Old Mac', now() - interval '400 days')`,
      [custB, hexToken('long-gone'), crypto.createHash('sha256').update(hexToken('long-gone')).digest('hex')]);

    apns.reset();
    const sessionsBefore = apns.sessions;
    const msg1 = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Tip closed this Sunday', body: 'The waste facility is closed for maintenance.', audience: 'all',
    });
    const sent1 = await S('POST', `/api/notifications/messages/${msg1.body.id}/send`, {});
    ok('Sending reports the alerts queued alongside email and text',
      sent1.status < 300 && Number(sent1.body?.pushQueued) >= 1, JSON.stringify(sent1.body));

    const got = await waitFor(() => (apns.received.length ? apns.received[0] : null));
    ok('The notification reaches Apple', !!got, 'through the same consent check, delivery row and job queue as email');
    if (got) {
      ok('…addressed to /3/device/<token>', got.path === `/3/device/${appleToken}`, got.path);
      ok('…with the app\'s bundle identifier as the topic', got.headers['apns-topic'] === APNS_TOPIC);
      ok('…declared as an alert, not a silent background push', got.headers['apns-push-type'] === 'alert');
      ok('…at ordinary priority', String(got.headers['apns-priority']) === '5',
        'priority 10 asks the phone to wake from low power; spending that on a road closure is how a sender gets throttled');
      ok('…with an expiry in the future rather than "try once and discard"',
        Number(got.headers['apns-expiration']) > Math.floor(Date.now() / 1000), String(got.headers['apns-expiration']));
      ok('…and a collapse id, so two notices about one message do not stack',
        String(got.headers['apns-collapse-id'] || '').length > 0 && String(got.headers['apns-collapse-id']).length <= 64,
        got.headers['apns-collapse-id']);
      ok('Apple could verify the provider token\'s signature', got.verified === true,
        'this is the check that cannot be made anywhere else — a token that does not verify gets a bare 403 with no explanation');
      ok('…and it was issued by the configured team, for the configured key',
        got.claims?.iss === APNS_TEAM_ID && got.header?.kid === APNS_KEY_ID);

      const bodyJson = JSON.parse(got.raw);
      ok('The lock screen gets the broadcast headline and nothing else',
        bodyJson.aps?.alert?.title === 'Tip closed this Sunday' && !got.raw.includes('maintenance'),
        got.raw.slice(0, 200));
    }
    ok('The registration nobody has heard from in a year was pruned',
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE device_label='Old Mac'`)).rows[0].n) === 0,
      'neither Apple nor Google tells you about a phone that was factory reset — only age finds those');

    const row1 = await waitFor(async () => {
      const r = (await tdb.query(
        `SELECT status, sent_to FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
        [msg1.body.id, custA])).rows[0];
      return r && r.status !== 'queued' ? r : null;
    });
    ok('The delivery is recorded on its own row, like every other channel', row1?.status === 'delivered', JSON.stringify(row1));
    ok('…and "where it went" is a de-duplicated count of devices, never a token',
      row1?.sent_to === '2 devices',
      `the app on the iPhone and the browser on the iPad — the PWA on the iPhone is deliberately not counted. Got "${row1?.sent_to}"`);

    // ---- one connection, many messages ------------------------------------
    apns.reset();
    for (let i = 0; i < 3; i++) {
      const m = await S('POST', '/api/notifications/messages', {
        categoryId: general.id, title: `Reuse probe ${i}`, body: 'x', audience: 'all',
      });
      await S('POST', `/api/notifications/messages/${m.body.id}/send`, {});
    }
    await waitFor(() => apns.received.length >= 3);
    ok('Three more notifications went out', apns.received.length >= 3, `${apns.received.length}`);
    ok('…over ONE HTTP/2 connection, not one per message',
      apns.sessions === sessionsBefore + 1, `${apns.sessions - sessionsBefore} connections opened`);
    ok('…reusing one provider token rather than minting one per message',
      new Set(apns.received.map((r) => r.jwt)).size === 1,
      'Apple refuses a provider that mints them more often than once every twenty minutes');

    // ---- 410: the app has been uninstalled --------------------------------
    apns.reset();
    apns.next = { status: 410, reason: 'Unregistered' };
    const goneMsg = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Sent to a phone that deleted the app', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${goneMsg.body.id}/send`, {});
    const deleted = await waitFor(async () =>
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE customer_id=$1 AND transport='apns'`, [custA])).rows[0].n) === 0);
    ok('A 410 Unregistered deletes the registration for good', !!deleted,
      'it will never work again, and a table of dead tokens makes every future broadcast slower and every delivery row look like a failure');

    // …and now that the native registration is gone, the PWA on that iPhone is
    // the target again. This is the half of the de-duplication rule that makes
    // it safe: it is derived, not stored, so it un-does itself.
    const backToWeb = (await tdb.query(
      `SELECT transport, device_class FROM platform.v_push_target WHERE customer_id=$1 AND device_class='iphone'`, [custA])).rows;
    ok('…and the browser on that same phone becomes the target again, on its own',
      backToWeb.length === 1 && backToWeb[0].transport === 'web',
      'the rule is a view over what exists, not a flag somebody has to remember to clear');

    // ---- 400 BadDeviceToken: NOT a reason to delete anything ---------------
    await A('POST', '/api/portal/push/register-device', {
      transport: 'apns', token: appleToken, deviceClass: 'iphone', deviceLabel: 'iPhone',
      installationId: 'install-ada-0001', bundleId: APNS_TOPIC, environment: 'production',
    });
    apns.reset();
    apns.next = { status: 400, reason: 'BadDeviceToken' };
    const badMsg = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Sent to the wrong Apple service', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${badMsg.body.id}/send`, {});
    const keptRow = await waitFor(async () => {
      const r = (await tdb.query(`SELECT last_error, failure_count FROM platform.push_device WHERE customer_id=$1 AND transport='apns'`, [custA])).rows[0];
      return r && r.failure_count > 0 ? r : null;
    });
    ok('BadDeviceToken records the failure and KEEPS the registration', !!keptRow,
      'a production token sent to the sandbox host fails exactly like this, and deleting would lose a working device');
    ok('…with a message that names the environment it was tried against',
      /production/.test(keptRow?.last_error || ''), keptRow?.last_error);
    ok('…and the council\'s own settings screen shows what Apple last said',
      /production|device token/i.test(((await S('GET', '/api/push/native/settings')).body?.transports || [])
        .find((t) => t.transport === 'apns')?.lastError || ''),
      '"it stopped working three weeks ago" is the support call this feature generates');

    // ---- 500: try again later ---------------------------------------------
    // The iPad's browser subscription is removed first, and the reason is worth
    // stating because it is the design and not a convenience: a delivery row is
    // per resident per channel, so ANY device accepting the notice makes the
    // whole delivery `delivered`. A resident with a working tablet and a phone
    // whose push service is having a bad ten minutes HAS been reached, and
    // retrying would send it to the tablet twice. To watch the retry itself,
    // Apple has to be the only way to this resident.
    await tdb.query(`DELETE FROM platform.push_subscription WHERE customer_id=$1 AND device_class='ipad'`, [custA]);
    apns.reset();
    apns.next = { status: 500, reason: 'InternalServerError' };
    const flaky = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Apple is having a bad day', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${flaky.body.id}/send`, {});
    const flakyDeliveryId = await waitFor(async () => (await tdb.query(
      `SELECT id FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
      [flaky.body.id, custA])).rows[0]?.id);
    const failedRow = await waitFor(async () => {
      const r = (await tdb.query(`SELECT status FROM property.notification_delivery WHERE id=$1`, [flakyDeliveryId])).rows[0];
      return r?.status === 'failed' ? r : null;
    });
    ok('A 500 from Apple records the failure on the delivery row', !!failedRow);
    ok('…and the registration is KEPT — the device is fine, the service was not',
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE customer_id=$1 AND transport='apns'`, [custA])).rows[0].n) === 1);
    const requeued = await waitFor(async () => (await tdb.query(
      `SELECT status, attempts, run_at > now() AS "backingOff" FROM platform.job
        WHERE queue='notify.send' AND payload->>'deliveryId' = $1`, [flakyDeliveryId])).rows[0]);
    ok('…and the job is queued again, backing off before it tries',
      requeued?.status === 'queued' && Number(requeued.attempts) >= 1 && requeued.backingOff === true,
      JSON.stringify(requeued));
    await tdb.query(`UPDATE platform.job SET run_at=now() WHERE payload->>'deliveryId' = $1`, [flakyDeliveryId]);
    ok('…and the retry gets through once Apple recovers',
      !!(await waitFor(async () => (await tdb.query(
        `SELECT status FROM property.notification_delivery WHERE id=$1`, [flakyDeliveryId])).rows[0]?.status === 'delivered')),
      'a push service having a bad ten minutes must not lose the notice');

    // =========================================================================
    section('10. A Google push goes out, through the OAuth2 exchange');
    // =========================================================================
    // Resident B holds the only FCM registration. Switch their alerts on.
    await B('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: true });
    fcm.reset();
    const gMsg = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Kerbside clean-up week', body: 'Put your pile out by 6am on Monday.', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${gMsg.body.id}/send`, {});
    const gSend = await waitFor(() => (fcm.sends.length ? fcm.sends[0] : null));
    ok('The notification reaches Google', !!gSend);
    if (gSend) {
      ok('…at the HTTP v1 endpoint for the configured project',
        gSend.url === `/v1/projects/${FCM_PROJECT}/messages:send`, gSend.url);
      ok('An access token was obtained first, by the OAuth2 assertion exchange',
        fcm.tokenRequests.length >= 1 && fcm.tokenRequests[0].grantType === 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        JSON.stringify(fcm.tokenRequests[0] && fcm.tokenRequests[0].grantType));
      ok('…and Google could verify the assertion\'s RS256 signature', fcm.tokenRequests[0]?.verified === true,
        'the legacy static server key is deprecated and is deliberately not implemented anywhere in this codebase');
      ok('…and the send presented THAT token, not the assertion',
        String(gSend.headers['authorization'] || '') === `Bearer ya29.mock-${fcm.issued}`,
        String(gSend.headers['authorization'] || '').slice(0, 40));
      ok('The message is the documented HTTP v1 shape',
        typeof gSend.body?.message?.token === 'string'
        && gSend.body?.message?.notification?.title === 'Kerbside clean-up week'
        && /^\d+s$/.test(String(gSend.body?.message?.android?.ttl || '')),
        JSON.stringify(gSend.body).slice(0, 200));
      ok('…and the body of the notice is not in it', !gSend.raw.includes('6am'),
        'the rule is the same on every transport, and on this one Google reads it too');
    }
    const tokenCallsAfterFirst = fcm.tokenRequests.length;
    fcm.reset();
    const gMsg2 = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Second notice', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${gMsg2.body.id}/send`, {});
    await waitFor(() => fcm.sends.length >= 1);
    ok('A second message reuses the cached access token rather than exchanging again',
      fcm.tokenRequests.length === 0,
      `minting one per notification would triple a broadcast's outbound traffic and be rate-limited long before the messages were (${tokenCallsAfterFirst} exchanges so far)`);

    // ---- 404 UNREGISTERED -------------------------------------------------
    fcm.reset();
    fcm.next = { status: 404, errorCode: 'UNREGISTERED' };
    const gGone = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'To an uninstalled Android app', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${gGone.body.id}/send`, {});
    ok('A 404 UNREGISTERED deletes the Android registration',
      !!(await waitFor(async () =>
        Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE customer_id=$1 AND transport='fcm'`, [custB])).rows[0].n) === 0)));

    // ---- 401: the access token, not the message ---------------------------
    await B('POST', '/api/portal/push/register-device', {
      transport: 'fcm', token: 'fcm-' + hexToken('bob-android-2'), deviceClass: 'android-phone',
      deviceLabel: 'Android phone', installationId: 'install-bob-0002',
    });
    fcm.reset();
    fcm.next = { status: 401 };
    const gAuth = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Stale access token', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${gAuth.body.id}/send`, {});
    await waitFor(() => fcm.sends.length >= 2);
    ok('A 401 makes the client mint a new access token and try again',
      fcm.tokenRequests.length >= 1 && fcm.sends.length >= 2,
      `${fcm.tokenRequests.length} token exchanges, ${fcm.sends.length} sends`);
    ok('…and the retry carries the NEW token',
      fcm.sends.length >= 2 && fcm.sends[1].headers['authorization'] !== fcm.sends[0].headers['authorization'],
      'a 401 answered with the same token is an infinite loop, and answering it by deleting the device is worse');
    ok('…and the Android registration survives it',
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE customer_id=$1 AND transport='fcm'`, [custB])).rows[0].n) === 1);

    // =========================================================================
    section('11. Token lifecycle');
    // =========================================================================
    const rotated = 'fcm-' + hexToken('bob-android-rotated');
    await B('POST', '/api/portal/push/register-device', {
      transport: 'fcm', token: rotated, deviceClass: 'android-phone', installationId: 'install-bob-0002',
    });
    const afterRotate = (await tdb.query(
      `SELECT token FROM platform.push_device WHERE customer_id=$1 AND transport='fcm'`, [custB])).rows;
    ok('A rotated token REPLACES the old row rather than adding one',
      afterRotate.length === 1 && afterRotate[0].token === rotated,
      'Apple and Google reissue tokens on their own schedule; without this the resident grows a phantom device per rotation and every send pays for a token that will never deliver');

    ok('Registering the same token twice is one device, not two',
      (await B('POST', '/api/portal/push/register-device', { transport: 'fcm', token: rotated, installationId: 'install-bob-0002' })).status < 300
      && Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_device WHERE customer_id=$1`, [custB])).rows[0].n) === 1,
      'the app re-registers on every launch, which is what keeps last_seen_at current');

    const seenBefore = (await tdb.query(`SELECT last_seen_at FROM platform.push_device WHERE customer_id=$1`, [custB])).rows[0].last_seen_at;
    await tdb.query(`UPDATE platform.push_device SET last_seen_at = now() - interval '10 days' WHERE customer_id=$1`, [custB]);
    await B('POST', '/api/portal/push/register-device', { transport: 'fcm', token: rotated, installationId: 'install-bob-0002' });
    const seenAfter = (await tdb.query(`SELECT last_seen_at FROM platform.push_device WHERE customer_id=$1`, [custB])).rows[0].last_seen_at;
    ok('…and every launch keeps it from being pruned as stale', new Date(seenAfter) > new Date(seenBefore) - 1
      && new Date(seenAfter).getTime() > Date.now() - 60_000);

    ok('A resident can unregister this installation',
      (await B('POST', '/api/portal/push/unregister-device', { token: rotated })).body?.removed === 1);
    await B('POST', '/api/portal/push/register-device', { transport: 'fcm', token: rotated, installationId: 'install-bob-0002' });
    ok('…and another resident cannot unregister it for them',
      (await A('POST', '/api/portal/push/unregister-device', { token: rotated })).body?.removed === 0,
      'scoped in the WHERE clause, so a guessed token removes nothing');
    const bobDevice = ((await B('GET', '/api/portal/push/config')).body?.devices || []).find((d) => d.kind === 'app');
    ok('…nor remove it from their device list', (await A('DELETE', `/api/portal/push/devices/${bobDevice.id}`)).body?.removed === 0);
    ok('…and the owner can', (await B('DELETE', `/api/portal/push/devices/${bobDevice.id}`)).body?.removed === 1);

    ok('An Apple token that is not hexadecimal is refused at the door',
      (await A('POST', '/api/portal/push/register-device', { transport: 'apns', token: 'not-a-hex-token-at-all' })).status === 400,
      'better a clear error here than a background job failing every time this resident is notified, months later');
    ok('…and a registration that does not say which service it is for',
      (await A('POST', '/api/portal/push/register-device', { token: hexToken('x') })).status === 400);
    ok('…and one with an environment that is neither of Apple\'s two',
      (await A('POST', '/api/portal/push/register-device', { transport: 'apns', token: hexToken('y'), environment: 'staging' })).status === 400);

    // =========================================================================
    section('12. Switching a transport off, and the routes themselves');
    // =========================================================================
    await S('PATCH', '/api/push/native/settings/apns', { isActive: false });
    const offTargets = (await tdb.query(
      `SELECT transport FROM platform.v_push_target WHERE customer_id=$1 AND device_class='iphone'`, [custA])).rows;
    ok('Switching Apple off makes its registrations stop being targets',
      !offTargets.some((r) => r.transport === 'apns'));
    ok('…and hands that phone back to the PWA rather than silencing it',
      offTargets.some((r) => r.transport === 'web'), JSON.stringify(offTargets));
    await S('PATCH', '/api/push/native/settings/apns', { isActive: true });

    ok('Clearing a credential removes it',
      (await S('POST', '/api/push/native/settings/fcm/clear-secret', {})).status < 300
      && (await tdb.query(`SELECT credential FROM platform.push_credential WHERE transport='fcm'`)).rows[0].credential == null);
    ok('…and the transport reports itself unavailable again, with the reason',
      /not configured/i.test((((await S('GET', '/api/push/native/settings')).body?.transports || [])
        .find((t) => t.transport === 'fcm')?.reason) || ''));

    ok('The credentials screen needs a staff session', (await api('GET', '/api/push/native/settings')).status === 401);
    ok('…and a resident token is not a staff token', (await A('GET', '/api/push/native/settings')).status === 401);
    ok('Registering a device needs a resident session',
      (await api('POST', '/api/portal/push/register-device', { transport: 'apns', token: hexToken('z') })).status === 401);
    ok('…and so does unregistering one', (await api('POST', '/api/portal/push/unregister-device', { token: 'x' })).status === 401);

    // =========================================================================
    section('13. The app\'s half of the contract');
    // =========================================================================
    // Everything above is the council's server. The other end of every one of
    // these registrations is apps/mobile/src/startup/nativeNotifications.ts,
    // which is the only file in the resident app that can produce a device
    // token, and until it was written nothing anywhere called
    // setNativeNotificationModule() at all, so none of the code above was ever
    // reached by a real installation. A client that sends a shape this server
    // refuses is a store build whose residents are never registered, discovered
    // on somebody's handset months later.
    //
    // So the CLIENT's own rules are lifted out of its source and put through
    // THIS server, rather than being described in a comment on each side.
    {
      const MOBILE_SRC = path.join(__dirname, '..', 'apps', 'mobile', 'src');
      const readSrc = (p) => { try { return require('fs').readFileSync(p, 'utf8'); } catch { return ''; } };
      const adapter = readSrc(path.join(MOBILE_SRC, 'startup/nativeNotifications.ts'));
      /* The one stripper, from db/stripcomments.js, rather than a private pair of
         regular expressions. A regex cannot strip comments, because it does not know
         about string literals: twenty-three copies of this line across the suites hid
         233 lines of the two apps from every source check in the gate, and four real
         defects were sitting in them. See the long note in db/stripcomments.js. */
      const code = require('./stripcomments').code(adapter);

      ok('The resident app has a file that can actually produce a device token',
        !!adapter && /setNativeNotificationModule\s*\(/.test(code) && /expo-notifications/.test(code),
        'without one, util/nativePush.ts answers `unsupported` for ever and nothing on this server is ever reached');

      // The two token shapes the client screens for, read out of the client.
      const shapes = [...code.matchAll(/\/\^\[([^\]]+)\]\{(\d+),(\d+)\}\$\//g)]
        .map((m) => new RegExp(`^[${m[1]}]{${m[2]},${m[3]}}$`));
      ok('…and it screens the token before sending it, for both transports',
        shapes.length === 2, `found ${shapes.length} token shape(s) in the adapter`);

      if (shapes.length === 2) {
        const [apnsShape, fcmShape] = shapes;
        const realApns = hexToken('client-agreement');
        const realFcm = 'cLiEnTaGrEeMeNt:APA91b' + 'x'.repeat(60);
        ok('The client accepts the tokens Apple and Google actually issue',
          apnsShape.test(realApns) && fcmShape.test(realFcm));
        ok('…and this server accepts exactly the same ones',
          (await A('POST', '/api/portal/push/register-device',
            { transport: 'apns', token: realApns, installationId: 'install-agree-0001', environment: 'production' })).status < 300
          && (await A('POST', '/api/portal/push/register-device',
            { transport: 'fcm', token: realFcm, installationId: 'install-agree-0002' })).status < 300);
        // The malformed case matters more than the good one: a client laxer
        // than the server means a real handset refused at the door on every
        // launch, and a resident who is simply never registered.
        ok('A token the SERVER would refuse is one the client never sends',
          !apnsShape.test('not-a-token')
          && (await A('POST', '/api/portal/push/register-device', { transport: 'apns', token: 'not-a-token' })).status === 400);
      }

      // Apple's two services, as the client names them. The server refuses any
      // third word (section 11), and the client has exactly these two.
      const envWords = [...new Set([...code.matchAll(/'(sandbox|production)'/g)].map((m) => m[1]))].sort();
      ok('The client speaks the server\'s two words for Apple\'s two services',
        envWords.join(',') === 'production,sandbox', envWords.join(',') || 'none');
      ok('…and both of them are accepted here',
        (await A('POST', '/api/portal/push/register-device',
          { transport: 'apns', token: hexToken('env-sandbox'), installationId: 'install-agree-0003', environment: 'sandbox' })).status < 300
        && (await A('POST', '/api/portal/push/register-device',
          { transport: 'apns', token: hexToken('env-prod'), installationId: 'install-agree-0004', environment: 'production' })).status < 300);
      ok('…and a sandbox registration is STORED as sandbox, so the send picks the sandbox host',
        (await tdb.query(
          `SELECT environment FROM platform.push_device WHERE installation_id='install-agree-0003'`)).rows[0]?.environment === 'sandbox',
        'this is the whole value of the field: hostFor() in section 3 routes on it, and getting it wrong reads as BadDeviceToken');

      // The installation identifier has to satisfy the server's rule, or token
      // rotation stops working: the server refuses the registration outright
      // rather than letting the resident grow a phantom device per rotation.
      ok('The installation identifier the app generates is in the form this server requires',
        /\[A-Za-z0-9_-\]\{8,64\}/.test(readSrc(path.join(MOBILE_SRC, 'util/nativePush.ts')))
        && (await A('POST', '/api/portal/push/register-device',
          { transport: 'apns', token: hexToken('install-rule'), installationId: 'AbCd1234_-efGH' })).status < 300
        && (await A('POST', '/api/portal/push/register-device',
          { transport: 'apns', token: hexToken('install-bad'), installationId: 'no' })).status === 400);

      // And the one thing the client must NOT do. `getExpoPushTokenAsync()`
      // would route every council's notifications through Expo's servers: a
      // third party in the middle of a council's communications with their
      // residents, and an internet dependency in a product whose premise is
      // that it has none. This server sends with the COUNCIL's own APNs key and
      // the COUNCIL's own Firebase service account, and nothing else.
      ok('The app asks Apple and Google for the token, not Expo\'s push service',
        !!adapter && !/getExpoPushTokenAsync/.test(code),
        'an Expo push token would put a third party in the middle of every council notification');
    }

  } catch (e) {
    console.error('\nUnexpected error:', e.stack || e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  NATIVE PUSH RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Apple and Google are reached correctly, and told nothing they should not be.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Native push self-test could not run:', e.stack || e.message); process.exit(2); });
