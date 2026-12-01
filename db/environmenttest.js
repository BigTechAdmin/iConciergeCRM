// =============================================================================
// LGERP self-test — A TEST ENVIRONMENT AND A PRODUCTION ENVIRONMENT.
//
// -----------------------------------------------------------------------------
// WHAT IS ACTUALLY BEING PROTECTED
// -----------------------------------------------------------------------------
// A test environment is only useful with real data in it. A council rehearses an
// upgrade, a rates run or a notification campaign against a COPY OF PRODUCTION —
// which is every resident's email address, every mobile number and every push
// subscription the council holds.
//
// So the failure this suite exists to make impossible is:
//
//     somebody exercises an overdue-rates reminder run, a rates notice batch or
//     a service-request broadcast in TEST, and four thousand residents get it.
//
// That is not a defect report. It is the council's front page, an OAIC
// notification, and a year of residents switching notifications off.
//
// Everything below is aimed at that one sentence. In particular the suite
// REFUSES TO PROVE IT BY INSPECTION: it stands up two complete environments side
// by side, points both of them at mock services on loopback that record every
// byte they receive, drives the real notification path in each, and then asserts
// what those mock services did and did not receive. A test that only checked a
// flag would pass on the day somebody added a sender that never reads it.
//
// -----------------------------------------------------------------------------
// WHAT IS RUNNING WHILE THIS SUITE RUNS
// -----------------------------------------------------------------------------
//   * two databases — one stamped production, one stamped test;
//   * two API processes, on two ports, one of each environment;
//   * a mock Microsoft Graph endpoint (the API's `graphApiBase` override points
//     at it), which is how "did an email actually leave?" is answered;
//   * a mock Web Push service, which is how "did a phone actually buzz?" is;
//   * the resident PWA's own static server, twice, to check its band.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/environmenttest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync, execFileSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
/* THE ONE COMMENT STRIPPER (db/stripcomments.js), for every read of a .ts/.tsx
   file below. This suite reads seven of the product's own source files and
   asserts things about them, and both directions of that are unsafe raw: a
   positive check finds the rule written out in the file's own header and passes
   over a screen that does none of it, and a negative check finds the defect
   NAMED in the sentence explaining its absence and fails a file that is right.
   Two private strippers used to sit in this file — the familiar pair of regular
   expressions at the chip, and a hand-rolled "is there a `*` in the preceding
   400 characters" at the band. Both are gone. See db/stripcomments.js.

   NOT applied to refresh-test-windows.ps1 further down: that is PowerShell, and
   a JavaScript lexer has no business reading it. That read stays raw and says so
   at its own site. */
const { code: stripComments } = require('./stripcomments.js');

const PUSH_DIST = path.join(__dirname, '..', 'apps', 'api', 'dist', 'push');
const webpush = require(path.join(PUSH_DIST, 'web-push-crypto.js'));

const PROD_DB = 'lgerp_environmenttest_prod';
const TEST_DB = 'lgerp_environmenttest_test';
// Two APIs at once, so both ports are this suite's own. 4193 and 4199 are unused
// by every other suite (see the block comment in notificationtest.js about why
// that matters even though the gate runs suites one at a time).
const PROD_PORT = 4199;
const TEST_PORT = 4193;
// Auxiliary listeners well clear of every suite's API range.
const AUX = (n) => 4980 + n;
const GRAPH_PORT = AUX(0);       // mock Microsoft Graph — "did an email leave?"
const PUSH_PORT = AUX(1);        // mock Web Push service — "did a phone buzz?"
const PWA_TEST_PORT = AUX(2);    // resident app served as TEST
const PWA_PROD_PORT = AUX(3);    // resident app served as PRODUCTION

const PROD = `http://127.0.0.1:${PROD_PORT}`;
const TEST = `http://127.0.0.1:${TEST_PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const prodUrl = new URL(src); prodUrl.pathname = '/' + PROD_DB;
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(base, method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
}

async function waitFor(fn, timeoutMs = 25_000, everyMs = 300) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* keep waiting */ }
    if (Date.now() > until) return null;
    await sleep(everyMs);
  }
}

/* ---------------------------------------------------------------------------
 * A tiny recording HTTP server, used twice.
 *
 * It records every request in full so the assertions can say what actually went
 * over the wire rather than what the code intended to send. That distinction is
 * the whole suite: "the API says it withheld the email" and "no email left this
 * machine" are different claims, and only the second one matters to a resident.
 * ------------------------------------------------------------------------- */
function recorder(port, handler) {
  const rec = {
    received: [], server: null,
    reset() { this.received = []; },
    start() {
      return new Promise((resolve) => {
        this.server = http.createServer((req, res) => {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            const body = Buffer.concat(chunks);
            rec.received.push({ url: req.url, method: req.method, headers: req.headers, body });
            handler(req, res, body);
          });
        });
        this.server.listen(port, '127.0.0.1', resolve);
      });
    },
    stop() { try { this.server && this.server.close(); } catch { /* shutting down */ } },
  };
  return rec;
}

// Microsoft Graph, as far as EmailService is concerned: a token endpoint and a
// sendMail endpoint. `graphLoginBase` / `graphApiBase` are real product settings
// (they exist for sovereign-cloud tenants), so nothing here is a test-only hook.
const graph = recorder(GRAPH_PORT, (req, res, _body) => {
  if (/oauth2\/v2\.0\/token/.test(req.url)) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ access_token: 'mock-token', expires_in: 3600 }));
  }
  res.writeHead(202); res.end();
});
/** Emails only — the token fetch is not a message reaching anybody. */
const graphSendMails = () => graph.received.filter((r) => /sendMail/.test(r.url));

const push = recorder(PUSH_PORT, (_req, res) => { res.writeHead(201); res.end(); });

/* ---------------------------------------------------------------------------
 * Run a snippet against the SHIPPED, COMPILED guard in a child process with a
 * chosen environment.
 *
 * A child process rather than `require` here, for one reason that matters: the
 * environment is resolved ONCE per process and cached deliberately (a value that
 * could change under a running process is a value somebody could change under a
 * running process). So the only honest way to exercise both answers is two
 * processes — which is also exactly how a council runs them.
 * ------------------------------------------------------------------------- */
function inEnvironment(envValue, snippet) {
  const dist = path.join(__dirname, '..', 'apps', 'api', 'dist');
  const code = `
    const guard = require(${JSON.stringify(path.join(dist, 'common', 'outbound-guard.js'))});
    const env   = require(${JSON.stringify(path.join(dist, 'config', 'environment.js'))});
    const out = (${snippet})({ guard, env });
    // Marked, and on its own line. The guard logs through Nest's logger when it
    // installs itself — at warn level, deliberately, because a test environment
    // that nobody realises is a test environment is the whole problem — and that
    // goes to stdout too. Parsing "whatever the child printed" would make this
    // suite fail because the product said something it is supposed to say.
    process.stdout.write('\\n__LGERP_JSON__' + JSON.stringify(out) + '\\n');
  `;
  const childEnv = { ...process.env };
  if (envValue === null) delete childEnv.LGERP_ENVIRONMENT;
  else childEnv.LGERP_ENVIRONMENT = envValue;
  const r = spawnSync(process.execPath, ['-e', code], { env: childEnv, encoding: 'utf8' });
  if (r.status !== 0) return { __error: ((r.stderr || '') + (r.stdout || '')).slice(0, 400) };
  const line = String(r.stdout || '').split('\n').find((l) => l.startsWith('__LGERP_JSON__'));
  if (!line) return { __error: String(r.stdout || '').slice(0, 400) };
  try { return JSON.parse(line.slice('__LGERP_JSON__'.length)); } catch { return { __error: line.slice(0, 400) }; }
}

/* ---------------------------------------------------------------------------
 * RENDER THE STAFF APP'S CHROME AND LOOK AT THE DOM IT PRODUCES.
 *
 * The band and the chip are the only two things in this product whose whole job
 * is to be SEEN, and until now the only thing asserting them was a regular
 * expression over the source. A regular expression cannot tell the difference
 * between a component that renders "Production environment" and one that has
 * the words in a comment, and it cannot tell you what a component renders when
 * the API has not answered yet, which is the case that matters most.
 *
 * So this bundles the real components with esbuild (the staff app's own build
 * tool, already in apps/web/node_modules, no new dependency) and renders them
 * to static markup with react-dom/server in a child process. What comes back is
 * the DOM a browser would be handed.
 *
 * `./api` is stubbed rather than bundled, for one reason and not for
 * convenience: api.ts reads window.location and localStorage when the module is
 * evaluated, and offline.ts opens IndexedDB, none of which exist in node. The
 * stub is one function, `fetchEnvironment`, and the suite controls what it
 * returns. Everything else in the two components is the shipped code.
 *
 * react-dom/server does not run effects, which is exactly what makes the
 * "before the answer arrives" case testable: the first paint is what it renders.
 * ------------------------------------------------------------------------- */
function renderStaffChrome() {
  const web = path.join(__dirname, '..', 'apps', 'web');
  const esbuildPath = path.join(web, 'node_modules', 'esbuild');
  if (!fs.existsSync(esbuildPath)) {
    return { __error: 'apps/web/node_modules/esbuild is missing, so the staff chrome could not be rendered. '
      + 'Run npm install in apps/web; this suite renders the real components rather than reading their source.' };
  }
  const esbuild = require(esbuildPath);
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lgerp-render-'));
  // The `./api` stand-in. A promise that never settles is the honest shape of
  // "the server has not answered yet".
  fs.writeFileSync(path.join(dir, 'api.js'),
    'exports.fetchEnvironment = async function () { return new Promise(function () {}); };\n');

  const chip = JSON.stringify(path.join(web, 'src', 'EnvironmentChip'));
  const band = JSON.stringify(path.join(web, 'src', 'EnvironmentBanner'));
  const driver = `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { EnvironmentChip, ChipView, chipFor, UNKNOWN_CHIP } from ${chip};
    import { EnvironmentBanner } from ${band};
    // Both components read window.__LGERP__, which is what the static web server
    // writes into the page before any JavaScript runs.
    globalThis.window = globalThis;
    const r = (el) => renderToStaticMarkup(el);
    const answer = (o) => ({ environment: 'production', environmentLabel: 'Production',
      isProduction: true, banner: '', databaseStampMismatch: false, ...o });
    const out = {};
    // The chip, in every state it has.
    out.chipProduction = r(React.createElement(ChipView, { chip: chipFor(answer({})) }));
    out.chipTest = r(React.createElement(ChipView, { chip: chipFor(answer({
      environment: 'test', environmentLabel: 'Test', isProduction: false,
      banner: 'You are logged into the Test environment' })) }));
    out.chipMismatch = r(React.createElement(ChipView, { chip: chipFor(answer({
      databaseStampMismatch: true,
      mismatchWarning: 'This server is configured as "production" but the database it is connected to is stamped "test".' })) }));
    out.chipUnknown = r(React.createElement(ChipView, { chip: UNKNOWN_CHIP }));
    // THE WHOLE COMPONENT, with nothing known yet: no runtime config, and an
    // API that never answers. This is the first frame of a real page load.
    out.chipBeforeAnswer = r(React.createElement(EnvironmentChip));
    // The band, driven by the runtime config exactly as a browser drives it.
    globalThis.__LGERP__ = { environment: 'test', environmentLabel: 'Test',
      environmentBanner: 'You are logged into the Test environment' };
    out.bandTest = r(React.createElement(EnvironmentBanner));
    out.chipTestFirstFrame = r(React.createElement(EnvironmentChip));
    globalThis.__LGERP__ = { environment: 'production', environmentLabel: 'Production' };
    out.bandProduction = r(React.createElement(EnvironmentBanner));
    out.chipProductionFirstFrame = r(React.createElement(EnvironmentChip));
    delete globalThis.__LGERP__;
    out.bandUnset = r(React.createElement(EnvironmentBanner));
    process.stdout.write('\\n__LGERP_RENDER__' + JSON.stringify(out) + '\\n');
  `;
  const outfile = path.join(dir, 'render.cjs');
  try {
    esbuild.buildSync({
      stdin: { contents: driver, resolveDir: path.join(web, 'src'), loader: 'tsx', sourcefile: 'driver.tsx' },
      bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', outfile,
      // Left as a literal `require("./api")`, resolved beside the bundle, which
      // is where the stub above was written.
      external: ['./api'], logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
  } catch (e) {
    return { __error: 'could not bundle the staff chrome: ' + String(e && e.message || e).slice(0, 300) };
  }
  const r = spawnSync(process.execPath, [outfile], { encoding: 'utf8' });
  if (r.status !== 0) return { __error: ((r.stderr || '') + (r.stdout || '')).slice(0, 400) };
  const line = String(r.stdout || '').split('\n').find((l) => l.startsWith('__LGERP_RENDER__'));
  if (!line) return { __error: String(r.stdout || '').slice(0, 400) };
  try { return JSON.parse(line.slice('__LGERP_RENDER__'.length)); } catch { return { __error: line.slice(0, 400) }; }
}

let prodProc = null, testProc = null, pwaTestProc = null, pwaProdProc = null;
let prodDb = null, testDb = null;

async function cleanup(admin) {
  for (const p of [prodProc, testProc, pwaTestProc, pwaProdProc]) { try { p && p.kill(); } catch { /* going away */ } }
  graph.stop(); push.stop();
  try { prodDb && await prodDb.end(); } catch { /* going away */ }
  try { testDb && await testDb.end(); } catch { /* going away */ }
  await sleep(800);
  for (const d of [PROD_DB, TEST_DB]) { try { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } catch { /* going away */ } }
  try { await admin.end(); } catch { /* going away */ }
}

function startApi(port, dbUrl, environmentValue) {
  const env = {
    ...process.env,
    DATABASE_URL: dbUrl,
    PORT: String(port),
    DEFAULT_COUNCIL: 'DEMO',
    TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: dbUrl }]),
    // The mock push service is on loopback, and the API refuses a non-https push
    // endpoint by default. Same switch notificationtest uses, and it defaults off.
    PUSH_ALLOW_LOOPBACK_ENDPOINT: 'true',
    PUSH_VAPID_SUBJECT: 'mailto:notifications@council.test',
  };
  if (environmentValue === null) delete env.LGERP_ENVIRONMENT;
  else env.LGERP_ENVIRONMENT = environmentValue;
  return spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env, stdio: 'ignore' });
}

/** Everything a council would set up to actually notify somebody: an email
 *  provider, a resident with contact details, a subscribed device, and the
 *  channel preferences that say yes to all three. Identical on both sides —
 *  the ONLY difference between the two environments is LGERP_ENVIRONMENT. */
async function arrange(base, db, label) {
  const sTok = (await call(base, 'POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  if (!sTok) throw new Error(`${label}: could not sign in as staff`);

  // Point the council's email at the mock Graph endpoint. `graphLoginBase` and
  // `graphApiBase` are shipped settings for sovereign-cloud tenants, so this is
  // the product's own configuration surface, not a test hook.
  const cfg = await call(base, 'PATCH', '/api/email/settings', {
    provider: 'graph', enabled: true,
    tenantId: 'mock-tenant', clientId: 'mock-client', clientSecret: 'mock-secret',
    senderUpn: 'noreply@council.test', fromEmail: 'noreply@council.test', fromName: 'Council',
    graphLoginBase: `http://127.0.0.1:${GRAPH_PORT}`,
    graphApiBase: `http://127.0.0.1:${GRAPH_PORT}/v1.0`,
  }, sTok);
  if (cfg.status >= 300) throw new Error(`${label}: could not configure email (${cfg.status})`);

  const email = `resident-${label}@example.com`;
  const rTok = (await call(base, 'POST', '/api/portal/register',
    { email, password: 'quokka-lantern-41', firstName: 'Ada', lastName: 'Resident' }, null)).body?.token;
  if (!rTok) throw new Error(`${label}: could not register a resident`);
  const custId = (await db.query(
    `SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email=$1`,
    [email])).rows[0]?.customer_id;
  await db.query(`UPDATE property.customer SET email=$2, mobile='0400111222' WHERE id=$1`, [custId, email]);

  // A browser-shaped push subscription pointed at the recording service.
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const sub = await call(base, 'POST', '/api/portal/push/subscribe', {
    endpoint: `http://127.0.0.1:${PUSH_PORT}/push/${label}`,
    keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(crypto.randomBytes(16)) },
    deviceLabel: 'Phone',
  }, rTok);
  if (sub.status >= 300) throw new Error(`${label}: could not subscribe a device (${sub.status})`);

  const cats = (await call(base, 'GET', '/api/notifications/categories', null, sTok)).body || [];
  const general = cats.find((c) => c.code === 'general');
  for (const ch of ['email', 'sms', 'push']) {
    await call(base, 'POST', '/api/portal/notification-channels', { categoryId: general.id, channel: ch, enabled: true }, rTok);
  }
  return { sTok, rTok, custId, categoryId: general.id, email };
}

/** Compose and send one notice on all four channels, and wait for the queue. */
async function broadcast(base, db, sTok, categoryId, title) {
  const draft = await call(base, 'POST', '/api/notifications/messages',
    { categoryId, title, body: 'Your bin day has changed. Put it out on Wednesday from next week.', audience: 'all' }, sTok);
  if (draft.status >= 300) throw new Error(`could not compose (${draft.status}) ${JSON.stringify(draft.body)}`);
  const id = draft.body.id;
  const sent = await call(base, 'POST', `/api/notifications/messages/${id}/send`, {}, sTok);
  // Every optional-channel delivery leaves 'queued' exactly once, one way or
  // another: delivered, withheld, failed or skipped. Waiting on that rather than
  // on a fixed sleep is what keeps this suite from being timing-dependent.
  await waitFor(async () => {
    const r = await db.query(
      `SELECT count(*)::int AS n FROM property.notification_delivery
        WHERE message_id=$1 AND channel <> 'inapp' AND status = 'queued'`, [id]);
    return r.rows[0].n === 0;
  });
  const rows = (await db.query(
    `SELECT channel, status, sent_to, error FROM property.notification_delivery
      WHERE message_id=$1 ORDER BY channel`, [id])).rows;
  return { id, sent: sent.body, rows };
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  console.log('LGERP environment self-test — building TWO throwaway databases…');
  try {
    for (const d of [PROD_DB, TEST_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${d}`);
    }
  } catch (e) { console.error('Could not create the test databases:', e.message); process.exit(2); }

  try {
    // The production database is loaded with NOTHING set, exactly as every
    // install that exists today is. The test database is loaded with
    // LGERP_ENVIRONMENT=test, exactly as Setup-Test would.
    const prodEnv = { ...process.env, DATABASE_URL: prodUrl.toString() };
    delete prodEnv.LGERP_ENVIRONMENT;
    const testEnv = { ...process.env, DATABASE_URL: testUrl.toString(), LGERP_ENVIRONMENT: 'test' };
    for (const env of [prodEnv, testEnv]) {
      execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
      execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
    }
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  await graph.start();
  await push.start();
  prodProc = startApi(PROD_PORT, prodUrl.toString(), null);       // nothing set at all
  testProc = startApi(TEST_PORT, testUrl.toString(), 'test');

  for (const [base, label] of [[PROD, 'production'], [TEST, 'test']]) {
    const up = await waitFor(async () => (await fetch(base + '/health')).ok, 40_000, 500);
    if (!up) { console.error(`The ${label} server did not start.`); await cleanup(admin); process.exit(2); }
  }

  prodDb = quietPool({ connectionString: prodUrl.toString() });
  testDb = quietPool({ connectionString: testUrl.toString() });

  try {
    // =========================================================================
    section('1. What an install IS, when nobody has said');
    // =========================================================================
    // The asymmetry is the whole design and it is easy to get backwards. Every
    // install that exists today has no LGERP_ENVIRONMENT and every one of them
    // is real: if absent meant "test", this build would ship and silently stop
    // every rate notice and every reminder in the field, at every council, with
    // nothing on any screen saying why.
    const unset = inEnvironment(null, '({env}) => env.resolveEnvironment({})');
    ok('Nothing configured means PRODUCTION', unset.isProduction === true && unset.name === 'production',
      JSON.stringify(unset));
    ok('…and there is no banner to draw', unset.banner === '');

    const blank = inEnvironment('', '({env}) => env.resolveEnvironment({ LGERP_ENVIRONMENT: "   " })');
    ok('A blank setting is the same as no setting', blank.isProduction === true);

    for (const word of ['production', 'PROD', 'live']) {
      const p = inEnvironment(null, `({env}) => env.resolveEnvironment({ LGERP_ENVIRONMENT: ${JSON.stringify(word)} })`);
      ok(`"${word}" means production`, p.isProduction === true && p.banner === '');
    }

    const t = inEnvironment(null, '({env}) => env.resolveEnvironment({ LGERP_ENVIRONMENT: "test" })');
    ok('"test" is a non-production environment', t.isProduction === false && t.name === 'test');
    ok('…and it says iConcierge\'s own sentence',
      t.banner === 'You are logged into the Test environment', t.banner);

    const train = inEnvironment(null, '({env}) => env.resolveEnvironment({ LGERP_ENVIRONMENT: "training" })');
    ok('A non-production environment keeps its OWN name', train.name === 'training'
      && train.banner === 'You are logged into the Training environment', train.banner);

    // The other half of the asymmetry, and the more interesting half. Somebody
    // typed the variable on purpose — nobody adds a line to local-config.ps1 to
    // say the thing that is already true by default — so a value this build does
    // not recognise is treated as NOT production. Guessing "production" on a typo
    // is the guess that emails four thousand residents.
    const typo = inEnvironment(null, '({env}) => env.resolveEnvironment({ LGERP_ENVIRONMENT: "tset" })');
    ok('A MISSPELLED environment is treated as non-production, not production',
      typo.isProduction === false, JSON.stringify(typo));
    ok('…and says so, so a council whose live system stopped sending can find out why',
      typo.unrecognised === true);

    // =========================================================================
    section('2. The outbound gate fails CLOSED');
    // =========================================================================
    const channels = ['email', 'sms', 'push', 'push-native', 'payment-gateway', 'm365'];
    const gatedInTest = inEnvironment('test',
      `({guard}) => (${JSON.stringify(channels)}).map((c) => guard.outboundGate(c, 'someone@example.com'))`);
    for (let i = 0; i < channels.length; i++) {
      ok(`In test, ${channels[i]} is refused`, gatedInTest[i] && gatedInTest[i].allowed === false,
        JSON.stringify(gatedInTest[i]));
    }
    ok('…and the refusal is a sentence a person can read, naming the environment',
      /Withheld: the Test environment does not send/.test(gatedInTest[0].reason), gatedInTest[0].reason);
    ok('…and says plainly that nothing left the machine',
      /Nothing left this machine/.test(gatedInTest[0].reason));

    // THE FAIL-CLOSED TEST. A channel invented today, that the guard has never
    // heard of, standing in for the one somebody adds in 2027 without reading
    // this file. It must be refused by code that predates it.
    const invented = inEnvironment('test',
      '({guard}) => guard.outboundGate("carrier-pigeon", "someone@example.com")');
    ok('An outbound channel the guard has NEVER HEARD OF is refused, not allowed',
      invented.allowed === false, JSON.stringify(invented));
    ok('…and the refusal says it was unrecognised, so it reads as the guard working',
      /unrecognised channel/.test(invented.reason), invented.reason);

    const inProd = inEnvironment(null,
      `({guard}) => (${JSON.stringify(channels.concat(['carrier-pigeon']))}).map((c) => guard.outboundGate(c).allowed)`);
    ok('In production every channel is allowed, including one nobody has declared',
      Array.isArray(inProd) && inProd.every((v) => v === true), JSON.stringify(inProd));

    // ---- THE SECOND LAYER: THE SOCKET ITSELF -------------------------------
    // The gate above protects code that ASKS. This protects the code that does
    // not — a `fetch()` written next year, a dependency that opens its own
    // connection, a sender nobody remembered to guard. Exercised against the two
    // hosts that would actually do the damage: Apple's push service and a
    // Microsoft mail server.
    const backstop = inEnvironment('test', `({guard}) => {
      const installed = guard.installOutboundGuard();
      const net = require('node:net');
      const out = { installed: installed.installed };
      try { net.connect({ host: 'smtp.office365.com', port: 587 }); out.smtp = 'NOT BLOCKED'; }
      catch (e) { out.smtp = e.code; }
      try { net.connect({ host: 'api.push.apple.com', port: 443 }); out.apns = 'NOT BLOCKED'; }
      catch (e) { out.apns = e.code; }
      try { const s = net.connect({ host: '127.0.0.1', port: 5432 }); s.destroy(); out.loopback = 'allowed'; }
      catch (e) { out.loopback = 'BLOCKED: ' + e.code; }
      out.blocked = guard.blockedConnectionCount();
      return out;
    }`);
    ok('A raw connection to a MAIL SERVER is refused at the socket, with no sender involved',
      backstop.smtp === 'LGERP_OUTBOUND_BLOCKED', JSON.stringify(backstop));
    ok('…and so is one to Apple\'s push service', backstop.apns === 'LGERP_OUTBOUND_BLOCKED');
    ok('…while the database on loopback is still reachable', backstop.loopback === 'allowed',
      'a guard that took the API down instead of protecting it would be worse than the problem');
    ok('…and the refusals are counted, so the block is visible rather than assumed',
      backstop.blocked >= 2, String(backstop.blocked));

    const prodBackstop = inEnvironment(null, `({guard}) => {
      const installed = guard.installOutboundGuard();
      const net = require('node:net');
      let smtp = 'unknown';
      // Not actually connecting to anything: the question is only whether the
      // guard threw synchronously, which is what it does when it refuses.
      try { const s = net.connect({ host: 'smtp.office365.com', port: 587 }); s.on('error', () => {}); s.destroy(); smtp = 'allowed'; }
      catch (e) { smtp = 'BLOCKED: ' + e.code; }
      return { installed: installed.installed, smtp };
    }`);
    ok('In production the guard is not installed at all', prodBackstop.installed === false,
      'a council\'s real system runs on the unmodified Node networking stack');
    ok('…so nothing is refused there', prodBackstop.smtp === 'allowed', JSON.stringify(prodBackstop));

    // =========================================================================
    section('3. /health says which environment answered');
    // =========================================================================
    const prodHealth = (await call(PROD, 'GET', '/health')).body;
    const testHealth = (await call(TEST, 'GET', '/health')).body;
    ok('/health on the production server reports production',
      prodHealth?.environment === 'production' && prodHealth?.isProduction === true, JSON.stringify(prodHealth));
    ok('…beside the build stamp, so one answer identifies the running system',
      typeof prodHealth?.build === 'string' && prodHealth.build.length > 0);
    ok('/health on the test server reports test',
      testHealth?.environment === 'test' && testHealth?.isProduction === false, JSON.stringify(testHealth));
    ok('…and says outbound sending is blocked, rather than leaving it to be inferred',
      testHealth?.outboundBlocked === true);
    ok('/ready reports the environment too', (await call(TEST, 'GET', '/ready')).body?.environment === 'test');

    const prodEnvDoc = (await call(PROD, 'GET', '/environment')).body;
    const testEnvDoc = (await call(TEST, 'GET', '/environment')).body;
    ok('The database stamped itself production when nothing was set at load time',
      prodEnvDoc?.databaseStamp === 'production', JSON.stringify(prodEnvDoc));
    ok('…and test when LGERP_ENVIRONMENT said so', testEnvDoc?.databaseStamp === 'test');
    ok('…and neither reports a mismatch, because neither has one',
      prodEnvDoc?.databaseStampMismatch === false && testEnvDoc?.databaseStampMismatch === false);

    // =========================================================================
    section('4. The banner');
    // =========================================================================
    ok('In production there is no banner text at all', prodEnvDoc?.banner === '',
      'a band that appears on every install is a band nobody reads');
    ok('In test the banner is present and worded like iConcierge',
      testEnvDoc?.banner === 'You are logged into the Test environment', testEnvDoc?.banner);
    ok('The banner endpoint is public — it has to cover the SIGN-IN page',
      (await fetch(TEST + '/environment')).status === 200,
      'signing in is the moment somebody has two windows open and is choosing between them');

    // The staff app's band, as SHIPPED. Reading the source proves the rules; the
    // built bundle proves the rules actually reached the zip.
    /* COMMENTS OUT, THROUGH THE ONE SHARED LEXER (db/stripcomments.js).
     *
     * Everything below reads the band's source, and both directions of that are
     * unsafe raw. The POSITIVE checks — role="alert", aria-live="assertive",
     * --lg-chrome-top — are all quoted verbatim in EnvironmentBanner.tsx's own
     * header, where it explains why it has them, so read raw they pass over a
     * band that has lost every one of them. The NEGATIVE check is worse: the
     * file explains in prose that it deliberately has no dismiss control, so
     * `!/dismiss/i` fails a file that is CORRECT.
     *
     * That is why the line below used to carry a hand-rolled comment detector:
     * it blanked a "dismiss" if there was a `*` anywhere in the preceding 400
     * characters. That is a private comment stripper, wrong in both directions —
     * it silences a real `onDismiss` written 399 characters after any `*` in the
     * file, including one inside a string, and it misses a comment longer than
     * 400 characters. It is the same mistake as the twenty-three regular-
     * expression strippers, in miniature, and it is gone. */
    const bannerSrc = stripComments(
      fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'EnvironmentBanner.tsx'), 'utf8'));
    ok('The staff banner is an ALERT, not merely a colour', /role="alert"/.test(bannerSrc)
      && /aria-live="assertive"/.test(bannerSrc),
      'a pink strip communicates nothing to a screen reader (WCAG 1.4.1)');
    ok('…and it CANNOT be dismissed', !/<button/i.test(bannerSrc) && !/onClick/.test(bannerSrc)
      && !/dismiss/i.test(bannerSrc),
      'the person who would dismiss it is the person about to forget which system they are in');
    ok('…and it drives the sidebar\'s own layout hook rather than fighting it',
      /--lg-chrome-top/.test(bannerSrc));
    /* AND THE THREE ABOVE ARE NOT VACUOUS. Every one of them is a bare `.test`
       on one file's source; if that file were emptied, renamed or moved, the two
       positives would fail (which is right) but the NEGATIVE would go green over
       nothing at all, and "it cannot be dismissed" is precisely the check that
       must never pass because the band is missing. */
    ok('…and the band this was measured on is really the band', bannerSrc.length > 400
      && /EnvironmentBanner/.test(bannerSrc), `${bannerSrc.length} bytes of code`);
    const webDist = path.join(__dirname, '..', 'apps', 'web', 'dist', 'assets');
    const bundle = fs.existsSync(webDist)
      ? fs.readdirSync(webDist).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(webDist, f), 'utf8')).join('')
      : '';
    ok('…and it is in the built staff app a council actually installs',
      bundle.includes('You are logged into the') && bundle.includes('lg-chrome-top'),
      'source that never reached dist protects nobody');

    // The RESIDENT app. It ships pre-built with no toolchain on the council PC,
    // so its band is injected by the static server — which means it can be
    // checked by asking that server for the page.
    const pwaRoot = path.join(__dirname, '..', 'apps', 'mobile');
    const startPwa = (port, environmentValue) => {
      const env = { ...process.env, PORT: String(port), LGERP_COUNCIL: 'DEMO' };
      if (environmentValue === null) delete env.LGERP_ENVIRONMENT; else env.LGERP_ENVIRONMENT = environmentValue;
      return spawn('node', [path.join(pwaRoot, 'serve.cjs')], { cwd: pwaRoot, env, stdio: 'ignore' });
    };
    pwaTestProc = startPwa(PWA_TEST_PORT, 'test');
    pwaProdProc = startPwa(PWA_PROD_PORT, null);
    const pwaHtml = async (port) => {
      const got = await waitFor(async () => {
        const r = await fetch(`http://127.0.0.1:${port}/`);
        return r.ok ? r.text() : null;
      }, 20_000, 300);
      return got || '';
    };
    const testPwa = await pwaHtml(PWA_TEST_PORT);
    const prodPwa = await pwaHtml(PWA_PROD_PORT);
    ok('The resident app served as TEST carries the band', /id="lg-env-band"/.test(testPwa),
      'a resident given a test URL sees their own real data and must know it is a copy');
    ok('…as an alert, announced', /role="alert"/.test(testPwa) && /aria-live="assertive"/.test(testPwa));
    ok('…saying plainly that nothing here reaches the council',
      /will not reach the council/.test(testPwa));
    ok('…with nothing to dismiss it with', !/lg-env-band[\s\S]{0,400}<button/i.test(testPwa));
    ok('The resident app served as PRODUCTION is untouched', !/lg-env-band/.test(prodPwa),
      'a real council\'s app must be byte-for-byte what it was');

    // =========================================================================
    section('4b. The staff environment chip says which system this is, BOTH ways');
    // =========================================================================
    // The band is a deliberate asymmetry: loud for a copy, silent for the real
    // system. That is right for safety and wrong for the person looking at the
    // screen, because the ONLY signal production has is an absence, and an
    // absence is indistinguishable from a band that failed to render, a web
    // server started from a stale config, or an install where LGERP_ENVIRONMENT
    // was never set (which is most of them: only Setup-Test.bat writes it).
    //
    // "I still cannot tell if I am in the test or production environment
    // clearly" is the report this section exists to keep answered. Everything
    // here is RENDERED, not read: these are the two components in the product
    // whose entire job is to be seen.
    const dom = renderStaffChrome();
    ok('The staff chrome renders, so the DOM below is the one a browser is handed',
      !dom.__error, dom.__error || '');

    const chipText = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const chipState = (html) => (String(html || '').match(/data-lg-environment-chip="([^"]*)"/) || [, ''])[1];

    ok('In PRODUCTION the chip is rendered and SAYS SO',
      chipState(dom.chipProduction) === 'production' && /Production environment/.test(chipText(dom.chipProduction)),
      chipText(dom.chipProduction));
    ok('…as a status rather than an alert, so it does not interrupt on every page load',
      /role="status"/.test(dom.chipProduction) && /aria-live="polite"/.test(dom.chipProduction)
      && !/role="alert"/.test(dom.chipProduction),
      'a calm chip that fires an assertive announcement on every load is worse than nothing');
    ok('…and quietly: no non-brand warning colour on the normal case',
      !/a4004b/i.test(dom.chipProduction), 'production is furniture, not a warning');

    ok('In a TEST environment the chip is rendered too, and says something DIFFERENT',
      chipState(dom.chipTest) === 'nonproduction' && /Test environment/.test(chipText(dom.chipTest))
      && chipText(dom.chipTest) !== chipText(dom.chipProduction), chipText(dom.chipTest));
    ok('…as a calm restatement beside the band, not a second alarm',
      !/role="alert"/.test(dom.chipTest) && !/a4004b/i.test(dom.chipTest),
      'the band is the loud one; two loud things beside each other are one thing nobody reads');

    // THE POINT OF THE WHOLE CHIP. A confident wrong answer here is worse than
    // the silence it replaces, so before the API has answered it must not have
    // guessed, and it must not have guessed the dangerous way.
    ok('BEFORE the answer arrives the chip does NOT claim production',
      chipState(dom.chipBeforeAnswer) === 'checking'
      && !/Production/i.test(chipText(dom.chipBeforeAnswer)), chipText(dom.chipBeforeAnswer));
    ok('…it says it is still checking, rather than rendering nothing',
      /Checking environment/.test(chipText(dom.chipBeforeAnswer)),
      'an empty space is the absence this whole change exists to delete');
    ok('When the server never answers at all, the chip says UNKNOWN, not production',
      chipState(dom.chipUnknown) === 'unknown'
      && /Environment unknown/.test(chipText(dom.chipUnknown))
      && !/Production environment/.test(chipText(dom.chipUnknown)), chipText(dom.chipUnknown));

    // The case the band CANNOT cover: isProduction is true, so the band renders
    // nothing, while the database this server is attached to says otherwise.
    ok('A server and database that DISAGREE are never reported as production',
      chipState(dom.chipMismatch) === 'mismatch'
      && /Environment mismatch/.test(chipText(dom.chipMismatch))
      && !/Production environment/.test(chipText(dom.chipMismatch)), chipText(dom.chipMismatch));

    /* Since styling S5 the band's look is a class, and its colour is the token
       --lg-magenta-700, which is #a4004b in tokens.css and which no council
       theme may change (FIXED in theme.schema.ts). So "the band is #a4004b"
       reads the markup's own inline style OR its classes' rules. */
    const STYLES_DIR = path.join(__dirname, '..', 'apps', 'web', 'src', 'styles');
    const allCss = [STYLES_DIR, path.join(STYLES_DIR, 'screens')].flatMap((d) => fs.readdirSync(d).filter((n) => n.endsWith('.css')).map((n) => fs.readFileSync(path.join(d, n), 'utf8'))).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
    const magentaFixed = /--lg-magenta-700:\s*#a4004b/i.test(allCss)
      && /FIXED = new Set\(\[[^\]]*'--lg-magenta-700'/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'theme', 'theme.schema.ts'), 'utf8'));
    const ruleText = (html) => [...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/))
      .map((c) => (allCss.match(new RegExp(`\\.${c.replace(/[-]/g, '\\-')}\\s*\\{([^}]*)\\}`)) || [])[1] || '').join(';').replace(/\s+/g, '');
    const isMagenta = (html) => /a4004b/i.test(html) || (magentaFixed && /var\(--lg-magenta-700\)/.test(html + ruleText(html)));
    const styled = (html, re) => re.test(html) || re.test(ruleText(html));
    ok('…and that one is allowed the non-brand colour, because nothing else is saying it',
      isMagenta(dom.chipMismatch),
      'a production-configured server on a test-stamped database raises no band at all');

    // The chip must never become a control. It has nothing to dismiss, nothing
    // to open, and no reason to sit between a keyboard user and the app.
    for (const [name, html] of [['production', dom.chipProduction], ['test', dom.chipTest],
      ['unknown', dom.chipUnknown], ['mismatch', dom.chipMismatch]]) {
      ok(`The ${name} chip is not interactive and not in the tab order`,
        !/<button/i.test(html) && !/tabindex/i.test(html) && !/<a /i.test(html), html.slice(0, 120));
    }

    // ---- The band still does exactly what it did ---------------------------
    ok('A NON-production install still raises the pink band',
      /role="alert"/.test(dom.bandTest) && /aria-live="assertive"/.test(dom.bandTest)
      && isMagenta(dom.bandTest) && /You are logged into the Test environment/.test(chipText(dom.bandTest)),
      chipText(dom.bandTest).slice(0, 120));
    ok('…across the full width, and fixed, so it cannot be scrolled past',
      styled(dom.bandTest, /position:fixed/) && styled(dom.bandTest, /left:0/) && styled(dom.bandTest, /right:0/));
    ok('PRODUCTION still raises NO band, which is the asymmetry the chip exists beside',
      dom.bandProduction === '' && dom.bandUnset === '',
      `production rendered ${JSON.stringify(dom.bandProduction)}, unset rendered ${JSON.stringify(dom.bandUnset)}`);
    ok('…and that is exactly why production gets the chip instead',
      chipState(dom.chipProductionFirstFrame) === 'checking'
      && chipState(dom.chipTestFirstFrame) === 'nonproduction',
      'the chip is the only thing on a production screen that names the environment');

    // ---- It is actually mounted, in both of the places it has to be --------
    // Built and unreachable is the defect class this project keeps hitting. A
    // component nobody renders protects nobody.
    const appSrc = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'App.tsx'), 'utf8'));
    const loginSrc = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'Login.tsx'), 'utf8'));
    // Since 12 November (Changes v3, Gloria's choice) production is said at the
    // foot of the menu beside the build, and every other state at the top.
    ok('The chip is mounted in the staff menu: production at its foot beside the build, every other state at the top',
      /<EnvironmentChip/.test(appSrc) && /import \{ EnvironmentChip\b[^}]*\}/.test(appSrc) && /<ChipView chip=\{envChip\}/.test(appSrc),
      'a chip nobody renders is the "built and unreachable" defect this product keeps shipping');
    ok('…and on the sign-in card, which is the moment somebody chooses between two windows',
      /<EnvironmentChip/.test(loginSrc) && /import \{ EnvironmentChip \}/.test(loginSrc));
    /* Comments out first. The file's own header EXPLAINS that it has no button
     * and no tabIndex, in those words, so a check reading the comments would
     * find the defect written out in prose and fail for ever. A guard a sentence
     * about the guard can trip is not a guard, which is the same lesson
     * db/residentmoduletest.js records against its own source checks.
     *
     * The stripper is the ONE shared lexer, db/stripcomments.js. The private pair
     * of regular expressions that used to do it here was blind to string
     * literals, so a comment marker inside one opened a comment that ran to the
     * next real terminator — and its line-comment half required whitespace
     * before the marker, so it left a trailing comment after `)` or `;` standing
     * altogether. Twenty-three copies of that pair hid 92 lines of the staff app
     * from every source check in the gate. */
    const chipCode = stripComments(
      fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'EnvironmentChip.tsx'), 'utf8'));
    ok('…and it cannot be dismissed, hidden behind a hover, or put in a menu',
      !/<button/i.test(chipCode) && !/onClick/.test(chipCode) && !/onMouseOver/i.test(chipCode)
      && !/tabIndex/.test(chipCode),
      'the person who would dismiss it is the person about to forget which system they are in');
    /* …over the real chip. Four negatives in a row go green over an empty
       string, so the subject is asserted before the absences are believed. */
    ok('…and the chip this was measured on is really the chip',
      chipCode.length > 300 && /EnvironmentChip/.test(chipCode), `${chipCode.length} bytes of code`);
    ok('…and the band was left alone: it still clears itself on an explicit production answer',
      /setEnv\(answer\.isProduction \? null : answer\)/.test(bannerSrc),
      'a stale web-server setting must not keep a band up on a real system');
    ok('The chip reached the built staff app a council actually installs',
      bundle.includes('Production environment') && bundle.includes('Checking environment'),
      'source that never reached dist protects nobody');

    // =========================================================================
    section('4c. The withheld ledger is on a screen, not only in the API');
    // =========================================================================
    // GET /api/environment/withheld has answered since the environment work
    // shipped and NO STAFF SCREEN RENDERED ANY OF IT. The block was real and
    // invisible, which teaches a council that the notification feature works
    // having never exercised it.
    /* Comments out, like everywhere else in this suite. Every check on these two
       is a positive `.test`, which is the shape that a sentence describing the
       screen satisfies: SystemHealth.tsx's own header explains that it renders
       the statement, the totals by channel and the recent list, and names the
       failure sentence it shows. Read raw, this whole block passes over a screen
       that renders none of it. */
    const healthSrc = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'SystemHealth.tsx'), 'utf8'));
    const apiSrc = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'api.ts'), 'utf8'));
    ok('System Health calls the withheld endpoint', /envWithheld/.test(healthSrc)
      && /envWithheld:[\s\S]{0,200}\/api\/environment\/withheld/.test(apiSrc),
      'the endpoint existed and nothing in the staff app had ever called it');
    ok('…and renders the STATEMENT, first and prominent',
      /data\.statement/.test(healthSrc),
      'the sentence is composed once in environment.service.ts so the screens cannot drift from it');
    ok('…then the totals by channel, then the recent list',
      /byChannel/.test(healthSrc) && /recent/.test(healthSrc) && /totalWithheld/.test(healthSrc));
    ok('…and a failed read says so rather than looking like an empty ledger',
      /Could not read what this environment has withheld/.test(healthSrc),
      '"nothing was withheld" and "we could not find out" must never look the same');
    ok('…and the empty case is words, not a blank',
      /Nothing has been withheld/.test(healthSrc));

    /* THE PERMISSION, READ FROM THE CONTROLLER RATHER THAN WRITTEN DOWN HERE.
     *
     * This product has repeatedly shipped a control gated on one permission
     * whose endpoint required another: the officer gets a menu item, opens it,
     * and every request answers 403. So the required permission is PARSED out of
     * the route that enforces it, and the staff app is then checked against
     * that, which means a controller that changes its mind fails this suite
     * instead of quietly making the screen wrong. */
    /* Comments out here too. This one is the good shape already — the permission
       is PARSED out of the route and a parse that finds nothing fails loudly on
       the next line rather than passing — but a decorator quoted in a comment
       above the route is exactly how a parse finds the wrong answer confidently,
       and the screen would then be checked against a permission no route
       enforces. */
    const ctrlSrc = stripComments(fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'config', 'environment.controller.ts'), 'utf8'));
    const withheldPerm = (ctrlSrc.match(
      /@RequirePermission\('([^']+)'\)\s*@Get\('api\/environment\/withheld'\)/) || [, ''])[1];
    ok('The withheld route states the permission it requires', !!withheldPerm, withheldPerm || 'none found');
    ok(`…and the System Health SCREEN is gated on the same one ("${withheldPerm}")`,
      !!withheldPerm
      && new RegExp(`nav === 'systemhealth' && can\\('${withheldPerm.replace('.', '\\.')}'\\) && <SystemHealth`).test(appSrc),
      'a screen gated on one permission whose endpoint requires another is a 403 with a menu item in front of it');
    ok('…and so is the MENU ENTRY that opens it',
      !!withheldPerm
      && new RegExp(`can\\('${withheldPerm.replace('.', '\\.')}'\\) \\? \\[\\{ key: 'systemhealth'`).test(appSrc));

    // =========================================================================
    section('5. In TEST, nothing reaches a real person');
    // =========================================================================
    const testSetup = await arrange(TEST, testDb, 'test');
    graph.reset(); push.reset();
    const testRun = await broadcast(TEST, testDb, testSetup.sTok, testSetup.categoryId, 'Bin day is changing');

    const byChannel = Object.fromEntries(testRun.rows.map((r) => [r.channel, r]));
    ok('The in-app copy is still delivered — it is the record, and it reaches nobody outside',
      byChannel.inapp?.status === 'delivered');
    for (const ch of ['email', 'sms', 'push']) {
      ok(`The ${ch} copy is recorded as WITHHELD`, byChannel[ch]?.status === 'withheld',
        JSON.stringify(byChannel[ch] || null));
    }
    ok('…not as "failed", which would dead-letter it and fill the queue with red rows',
      testRun.rows.every((r) => r.status !== 'failed'));
    ok('…and each withheld row says why, in a sentence',
      /Withheld: the Test environment does not send/.test(byChannel.email?.error || ''),
      byChannel.email?.error);
    ok('…and names who WOULD have been contacted, so staff can see the blast radius',
      byChannel.email?.sent_to === testSetup.email && byChannel.sms?.sent_to === '0400111222');

    // THE ASSERTION THE WHOLE SUITE EXISTS FOR. Not "the API says it withheld" —
    // "nothing arrived at the other end". Both mock services are on loopback and
    // both were perfectly reachable throughout.
    ok('NO EMAIL LEFT THE MACHINE', graphSendMails().length === 0,
      `${graphSendMails().length} sendMail request(s) arrived at the mock Graph endpoint`);
    ok('NO PUSH ALERT LEFT THE MACHINE', push.received.length === 0,
      `${push.received.length} request(s) arrived at the mock push service`);
    ok('…and no text message was written to anybody\'s timeline either',
      (await testDb.query(
        `SELECT count(*)::int AS n FROM property.communication WHERE kind='sms' AND direction='outbound'`)).rows[0].n === 0);

    // A SILENT block teaches a council the feature works when it has never been
    // exercised. This is where the block says what it stopped, with a number.
    const ledger = (await call(TEST, 'GET', '/api/environment/withheld', null, testSetup.sTok)).body;
    ok('The environment can say what it withheld', ledger?.totalWithheld >= 3, JSON.stringify(ledger?.totalWithheld));
    ok('…in a sentence with the number in it',
      /withheld \d+ outbound message/.test(String(ledger?.statement || '')), ledger?.statement);
    ok('…and none of them left this machine, said out loud',
      /no resident received anything/.test(String(ledger?.statement || '')));
    ok('…broken down by channel', (ledger?.byChannel || []).some((c) => c.channel === 'email'));
    ok('…and the recipients are MASKED in the ledger',
      (ledger?.recent || []).every((r) => !String(r.recipient || '').includes(testSetup.email)),
      'a ledger proving nothing was sent must not become a second copy of the contact register');

    // The other outbound thing that is not a message: money.
    const gwTest = inEnvironment('test', '({guard}) => guard.outboundGate("payment-gateway", "MERCHANT-1")');
    ok('A live payment gateway is refused in test as well', gwTest.allowed === false);

    // =========================================================================
    section('6. In PRODUCTION, everything still sends');
    // =========================================================================
    // The block is only worth having if it is provably absent from the real
    // system. Same setup, same broadcast, same mock services — one variable
    // different.
    const prodSetup = await arrange(PROD, prodDb, 'production');
    graph.reset(); push.reset();
    const prodRun = await broadcast(PROD, prodDb, prodSetup.sTok, prodSetup.categoryId, 'Bin day is changing');
    const prodByChannel = Object.fromEntries(prodRun.rows.map((r) => [r.channel, r]));

    ok('The email is DELIVERED', prodByChannel.email?.status === 'delivered',
      JSON.stringify(prodByChannel.email || null));
    ok('…and it actually arrived at the mail provider', graphSendMails().length >= 1,
      `${graphSendMails().length} sendMail request(s)`);
    ok('…addressed to the resident', graphSendMails().some((r) => r.body.toString('utf8').includes(prodSetup.email)));
    ok('The push alert is DELIVERED', prodByChannel.push?.status === 'delivered',
      JSON.stringify(prodByChannel.push || null));
    ok('…and it actually arrived at the push service', push.received.length >= 1);
    /*
     * The text is SIMULATED, and that is the correct answer even in production.
     *
     * This section's job is to prove that production withholds nothing, and it
     * still does that: the email really reached the mail provider and the push
     * really reached the push service, both checked above. SMS is different in
     * kind, and the difference has nothing to do with environments. There is no
     * SMS gateway in this product, so no council in any environment has ever
     * sent a text; asserting 'delivered' here was asserting that a simulator had
     * reached a phone. What production must guarantee is that the outcome is not
     * 'withheld', and that is what is checked.
     */
    ok('The text message is SIMULATED, not delivered: there is no SMS gateway',
      prodByChannel.sms?.status === 'simulated', JSON.stringify(prodByChannel.sms || null));
    ok('…and production withheld it from nobody', prodByChannel.sms?.status !== 'withheld');
    ok('…and is on the resident\'s communications timeline',
      (await prodDb.query(
        `SELECT count(*)::int AS n FROM property.communication WHERE kind='sms' AND direction='outbound'`)).rows[0].n >= 1);
    const prodLedger = (await call(PROD, 'GET', '/api/environment/withheld', null, prodSetup.sTok)).body;
    ok('Nothing at all is withheld in production', prodLedger?.totalWithheld === 0);
    // The OTHER half of the statement, and the half System Health puts at the
    // top of its panel. A ledger that can only describe a block cannot tell a
    // council its real system is working; this one says so in both directions.
    ok('…and the ledger says so in a sentence, rather than leaving a zero to be interpreted',
      /This is the production environment\. Notifications, emails, text messages and payments are sent normally\./
        .test(String(prodLedger?.statement || '')), prodLedger?.statement);

    // =========================================================================
    section('7. Nothing may ever be restored over production');
    // =========================================================================
    // The dangerous mistake inside a refresh is doing it backwards: naming
    // production as the target and overwriting a live register with yesterday's
    // copy. There is no undo, and nobody notices until a resident rings.
    const stampTool = path.join(__dirname, 'environment-stamp.js');
    const runStamp = (dbUrl, args) => {
      const r = spawnSync(process.execPath, [stampTool, ...args],
        { env: { ...process.env, DATABASE_URL: dbUrl }, encoding: 'utf8' });
      return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
    };

    const refuse = runStamp(prodUrl.toString(), ['--refuse-production']);
    ok('A restore aimed at the PRODUCTION database is refused', refuse.code !== 0, `exit ${refuse.code}`);
    ok('…and says what it would have destroyed, not just "no"',
      /replace the council's live register/.test(refuse.out), refuse.out.slice(0, 120));
    ok('…and points at the likely cause: the two databases the wrong way round',
      /wrong way round/.test(refuse.out));

    const allow = runStamp(testUrl.toString(), ['--refuse-production']);
    ok('A restore aimed at the TEST database is allowed', allow.code === 0, allow.out.slice(0, 120));

    ok('A refresh confirms its SOURCE is production before it copies anything',
      runStamp(prodUrl.toString(), ['--require', 'production']).code === 0);
    ok('…and refuses to treat the test copy as a source of production data',
      runStamp(testUrl.toString(), ['--require', 'production']).code !== 0);

    // An UNSTAMPED database is refused too. "We could not tell" is not "it is
    // safe": a copy of production is indistinguishable from production by
    // looking at the data in it.
    await testDb.query(`UPDATE platform.environment_stamp SET superseded_at = now() WHERE superseded_at IS NULL`);
    const unstamped = runStamp(testUrl.toString(), ['--refuse-production']);
    ok('An UNSTAMPED database is refused as well as a production one', unstamped.code !== 0,
      `exit ${unstamped.code}`);
    ok('…because "we could not tell" is not "it is safe"',
      /cannot be shown to be a test/.test(unstamped.out), unstamped.out.slice(0, 120));
    // Put it back the way the refresh script would.
    ok('Re-stamping is what a refresh does last, and it works',
      runStamp(testUrl.toString(), ['test', '--by', 'refresh-test', '--note', 'restored from production']).code === 0);
    ok('…and the old stamp is KEPT as history, not overwritten',
      (await testDb.query(`SELECT count(*)::int AS n FROM platform.environment_stamp`)).rows[0].n >= 2,
      '"this was production until Tuesday" is the question asked after an incident');
    ok('…with exactly one stamp in force at a time',
      (await testDb.query(`SELECT count(*)::int AS n FROM platform.environment_stamp WHERE superseded_at IS NULL`)).rows[0].n === 1,
      'an ambiguous answer would have to be resolved by a guess, and the guess that sends cannot be undone');

    // The stamp is the SECOND OPINION, and it can only make the system safer.
    // A server that says production, connected to a database stamped test, sends
    // nothing — which is the state of a production install pointed at the copy.
    const mismatch = await call(PROD, 'GET', '/environment');
    ok('A production server on a production database is not in a mismatch state',
      mismatch.body?.databaseStampMismatch === false);

    // =========================================================================
    section('8. Two environments at once, holding different data');
    // =========================================================================
    // The point of the whole feature: a council runs both, side by side, and
    // work done in one is invisible in the other.
    // Keyed on customer_number, not full_name: a trigger composes full_name from
    // the name parts, so a marker written there would be quietly rewritten and
    // the assertion would be testing the trigger rather than the two databases.
    const marker = `ONLY-IN-TEST-${Date.now()}`;
    await testDb.query(`INSERT INTO property.customer (customer_number, full_name, first_name, last_name, is_active)
                        VALUES ($1, 'Only Test', 'Only', 'Test', true)`, [marker]);
    ok('A record created in test exists in test',
      (await testDb.query(`SELECT count(*)::int AS n FROM property.customer WHERE customer_number=$1`, [marker])).rows[0].n === 1);
    ok('…and does not exist in production',
      (await prodDb.query(`SELECT count(*)::int AS n FROM property.customer WHERE customer_number=$1`, [marker])).rows[0].n === 0,
      'two environments that shared a database would be one environment');
    ok('…and neither server has stopped answering',
      (await call(PROD, 'GET', '/health')).status === 200 && (await call(TEST, 'GET', '/health')).status === 200);
    ok('Each still reports its own identity while both are running',
      (await call(PROD, 'GET', '/health')).body?.environment === 'production'
      && (await call(TEST, 'GET', '/health')).body?.environment === 'test');
    ok('…and the production one is still sending while the test one is still not',
      (await call(PROD, 'GET', '/api/environment/withheld', null, prodSetup.sTok)).body?.totalWithheld === 0
      && (await call(TEST, 'GET', '/api/environment/withheld', null, testSetup.sTok)).body?.totalWithheld >= 3);

    // =========================================================================
    section('9. A scrambled copy keeps NO contact details, and cannot quietly stop');
    // =========================================================================
    // Refresh-Test.bat offers to SCRAMBLE the copy, and tells the operator three
    // times that every email address and mobile number in it has been replaced.
    // That sentence is what a council relies on when it hands a test environment
    // to an implementation partner, an external tester or a training room.
    //
    // For a long time it was not true. The scramble touched property.customer,
    // property.customer_contact and the two device tables, and nothing else - so
    // the copy still held every registered resident's PORTAL LOGIN, every staff
    // and job applicant address, every consultation submitter, and, in
    // notification_delivery, a per-message record of exactly where each notice
    // had gone. Nobody could have seen that by reading the script, because the
    // script does not say what it is not doing.
    //
    // So this does not read the script's list. It asks the DATABASE what contact
    // columns exist, reads the statements out of the shipped .ps1, and fails if
    // the two disagree. Add a contact column in a migration next year and this
    // goes red on the build machine, which is the last cheap place to catch it.
    const refreshPath = path.join(__dirname, '..', 'refresh-test-windows.ps1');
    const refreshSrc = fs.readFileSync(refreshPath, 'utf8');
    const scrambleSql = (refreshSrc.match(/\$sql = @"\r?\n([\s\S]*?)\r?\n"@/) || [])[1] || '';

    // The covered set is DERIVED, not copied. A second hand-written list here is
    // the failure mode this is meant to close, not a way of closing it.
    //
    // The parse is deliberately strict: an assignment only counts when it is
    // written `column = CASE ... END`, the one shape the script's own comment
    // requires. A future statement written some other way is reported as
    // uncovered rather than assumed to be fine, which is the direction to fail in.
    const coveredColumns = new Set();
    const emptiedTables = new Set();
    for (const m of scrambleSql.matchAll(/^DELETE\s+FROM\s+([a-z_]+\.[a-z_]+)\s*;/gim)) {
      emptiedTables.add(m[1].toLowerCase());
    }
    for (const m of scrambleSql.matchAll(/^UPDATE\s+([a-z_]+\.[a-z_]+)\b([\s\S]*?);\s*$/gim)) {
      const table = m[1].toLowerCase();
      for (const a of m[2].matchAll(/(?:\bSET\b|,)\s*([a-z_][a-z0-9_]*)\s*=\s*CASE\b/gi)) {
        coveredColumns.add(`${table}.${a[1].toLowerCase()}`);
      }
    }
    // A column may also be declared exempt IN THE SAME FILE, with its reason
    // written beside it. Keeping the exemptions there rather than here is what
    // makes this one list rather than two.
    const exemptColumns = new Set(
      [...refreshSrc.matchAll(/^\s*#\s*SCRAMBLE-EXEMPT:\s*([a-z_]+\.[a-z_]+\.[a-z0-9_]+)\s*$/gim)]
        .map((m) => m[1].toLowerCase()));

    ok('The scramble statements were read out of the shipped refresh-test-windows.ps1',
      coveredColumns.size >= 40 && emptiedTables.size >= 2,
      `${coveredColumns.size} column(s) and ${emptiedTables.size} emptied table(s) parsed`
      + ' - a parser that matched nothing would otherwise report perfect coverage');

    // What a contact-shaped column IS, stated once. Exact names for the columns
    // that hold an address or a number outright, plus anything ending in one of
    // them (contact_email, person_phone, officer_email). `to_address`, `sent_to`
    // and `recipient` are in because a snapshot of where a message actually went
    // is the contact register with a timestamp on it.
    const contactColumns = (await testDb.query(`
      SELECT table_schema || '.' || table_name AS tbl, column_name
        FROM information_schema.columns
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
         -- The reporting schema (0331) is read-only views over the tables
         -- below, so scrambling a table scrambles its view with it. Counting
         -- the view as a second column to scramble would only ever ask for a
         -- statement that cannot be written (a view is not updated).
         AND table_schema <> 'reporting'
         AND udt_name IN ('text', 'varchar', 'bpchar', 'citext')
         AND (column_name IN ('email','mobile','phone','telephone','fax','msisdn',
                              'to_address','sent_to','recipient')
              OR column_name ~ '_(email|mobile|phone|telephone|fax)$')
       ORDER BY 1, 2`)).rows;

    ok('The database was asked what contact columns it has, and answered',
      contactColumns.length >= 40, `${contactColumns.length} found`);

    const uncovered = contactColumns
      .map((r) => ({ tbl: r.tbl, col: r.column_name, key: `${r.tbl}.${r.column_name}` }))
      .filter((c) => !coveredColumns.has(c.key) && !emptiedTables.has(c.tbl) && !exemptColumns.has(c.key));
    ok('EVERY contact-shaped column in the database is scrambled, emptied or declared exempt',
      uncovered.length === 0,
      uncovered.length
        ? `not covered: ${uncovered.map((c) => c.key).join(', ')}`
          + ' - add it to the $sql block in refresh-test-windows.ps1, or declare it'
          + ' SCRAMBLE-EXEMPT there with the reason'
        : '');

    // An exemption for a column that no longer exists is a reason nobody can
    // check any more, and it is how the list starts drifting back apart.
    const staleExemptions = [...exemptColumns]
      .filter((k) => !contactColumns.some((r) => `${r.tbl}.${r.column_name}` === k));
    ok('…and no exemption names a column that is no longer there', staleExemptions.length === 0,
      staleExemptions.join(', '));

    // THE ASSERTION THAT IS NOT ABOUT LISTS. Run the shipped statements against
    // this test database and then look for the address this suite registered
    // with earlier. It is in property.customer, in property.portal_account and,
    // because section 5 sent a notice, in property.notification_delivery. After
    // the scramble it must be in none of them - and a column that is exempt for
    // the wrong reason is caught here rather than being taken on trust.
    //
    // Last in the file on purpose: it rewrites the test database.
    let scrambleRan = '';
    try { await testDb.query(scrambleSql); } catch (e) { scrambleRan = e.message; }
    ok('The scramble statements run against a real LGERP schema', scrambleRan === '', scrambleRan);

    const survived = [];
    for (const c of contactColumns) {
      const n = (await testDb.query(
        `SELECT count(*)::int AS n FROM ${c.tbl} WHERE "${c.column_name}"::text = $1`,
        [testSetup.email])).rows[0].n;
      if (n > 0) survived.push(`${c.tbl}.${c.column_name} (${n} row(s))`);
    }
    ok('The address this suite registered with is gone from every contact column',
      survived.length === 0, survived.join(', '));
    ok('…including the resident\'s portal login, which is the account itself',
      (await testDb.query(
        `SELECT count(*)::int AS n FROM property.portal_account WHERE email::text = $1`,
        [testSetup.email])).rows[0].n === 0,
      'a partner handed a scrambled copy would otherwise hold every resident\'s sign-in name');
    ok('…and every registered device has gone with it',
      (await testDb.query('SELECT count(*)::int AS n FROM platform.push_subscription')).rows[0].n === 0);

    // BR-E05: names, postal addresses and identity numbers, the second block of
    // the same script. Run it and look for any real name or number left behind.
    const identitySql = (refreshSrc.match(/\$identitySql = @"\r?\n([\s\S]*?)\r?\n"@/) || [])[1] || '';
    ok('The name and address masking was read out of the shipped refresh-test-windows.ps1',
      /UPDATE property\.customer\b/.test(identitySql) && /UPDATE property\.employee\b/.test(identitySql), `${identitySql.length} characters`);
    await testDb.query(`UPDATE property.customer SET postal_line1='12 Real Road', first_name=coalesce(first_name,'Real'), last_name=coalesce(last_name,'Person') WHERE kind='person'`);
    await testDb.query(`UPDATE property.employee SET tfn='123456782', bank_account_number='99887766' WHERE id IN (SELECT id FROM property.employee LIMIT 3)`).catch(() => {});
    let identityRan = '';
    try { await testDb.query(identitySql); } catch (e) { identityRan = e.message; }
    ok('The name and address masking runs against a real LGERP schema', identityRan === '', identityRan);
    const realNames = (await testDb.query(
      `SELECT count(*)::int AS n FROM property.customer WHERE kind='person' AND (full_name NOT LIKE 'Test Resident %' OR last_name NOT LIKE 'Resident %' OR postal_line1 = '12 Real Road')`)).rows[0].n;
    ok('Every person in the resident register now has an invented name and postal address', realNames === 0, `${realNames} left`);
    const people = (await testDb.query(`SELECT count(*)::int AS n FROM property.customer WHERE kind='person'`)).rows[0].n;
    ok('…and there were people in it to mask', people > 0, `${people}`);
    const staffLeft = (await testDb.query(
      `SELECT count(*)::int AS n FROM property.employee WHERE tfn = '123456782' OR bank_account_number = '99887766' OR (last_name IS NOT NULL AND last_name NOT LIKE 'Member %')`)).rows[0].n;
    ok('No staff name, tax file number or bank account survives', staffLeft === 0, `${staffLeft} left`);
    const sameTwice = (await testDb.query(
      `SELECT count(DISTINCT full_name)::int AS names, count(*)::int AS n FROM property.customer WHERE kind='person'`)).rows[0];
    ok('Each person keeps their own invented name (not one name for everybody)', sameTwice.names > 1 || sameTwice.n <= 1, JSON.stringify(sameTwice));

    // =========================================================================
    section('10. A third environment, and the point in the year each copy is of (WP18.02)');
    // =========================================================================
    const rootDir = path.join(__dirname, '..');
    const read = (f) => fs.readFileSync(path.join(rootDir, f), 'utf8');
    const setupSrc = read('setup-windows.ps1');
    ok('Setup builds a training install with its own database, ports and settings file',
      /\[switch\]\$Training/.test(setupSrc) && /LGERP_TRAINING/.test(setupSrc) && /local-config-training\.ps1/.test(setupSrc)
      && /\{ 3200 \}/.test(setupSrc) && /\{ 5373 \}/.test(setupSrc) && /\{ 8281 \}/.test(setupSrc));
    ok('…and writes its own environment name into it, not a copy of test\'s',
      /LGERP_ENVIRONMENT = '\$envName'/.test(setupSrc) && !/LGERP_ENVIRONMENT = 'test'`r`n/.test(setupSrc));
    ok('…and refuses -Test and -Training together', /Choose one: -Test or -Training, not both/.test(setupSrc));
    const refreshSrc2 = read('refresh-test-windows.ps1');
    ok('The refresh takes a target of Test or Training, and never production',
      /\[ValidateSet\('Test','Training'\)\]/.test(refreshSrc2) && /--refuse-production/.test(refreshSrc2));
    ok('…reads the target\'s own settings file and stamps the copy as the target',
      /\. "\$root\\\$targetConfig"; \$testUrl = \$env:DATABASE_URL/.test(refreshSrc2) && /environment-stamp\.js" \$targetEnv --by/.test(refreshSrc2));
    ok('…and records the point in the year: year end, rate strike, revaluation or as needed',
      /\[ValidateSet\('YearEnd','RateStrike','Revaluation','AsNeeded'\)\]/.test(refreshSrc2) && /refresh_point\)/.test(refreshSrc2));
    for (const [bat, needle] of [['Setup-Training.bat', 'setup-windows.ps1" -Training'], ['Refresh-Training.bat', 'refresh-test-windows.ps1" -Target Training'],
      ['Start-Training.bat', 'start-training-windows.ps1'], ['Start-Resident-App-Training.bat', 'start-resident-app-training-windows.ps1']]) {
      ok(`${bat} starts the training ${bat.startsWith('Setup') ? 'setup' : bat.startsWith('Refresh') ? 'refresh' : 'launcher'}`, read(bat).includes(needle));
    }
    const startTrain = read('start-training-windows.ps1');
    ok('The training launcher uses the training settings and ports', /local-config-training\.ps1/.test(startTrain) && /-ApiPort 3200/.test(startTrain) && /-WebPort 5373/.test(startTrain));
    const resTrain = read('start-resident-app-training-windows.ps1');
    ok('The training resident app talks to the training API', /local-config-training\.ps1/.test(resTrain) && /'8281'/.test(resTrain) && /'3200'/.test(resTrain) && !/local-config-test\.ps1/.test(resTrain));
    ok('The training settings file, which holds a password, never ships', /-x "\$FOLDER\/local-config-training\.ps1"/.test(read('package.sh')));
    let badPoint = '';
    try { await testDb.query(`INSERT INTO platform.environment_refresh (source_label, finished_at, outcome, refresh_point) VALUES ('x', now(), 'ok', 'whenever')`); } catch (e) { badPoint = e.message; }
    ok('A refresh point the scripts do not offer is refused by the database', /environment_refresh_point_chk/.test(badPoint), badPoint);
    await testDb.query(`INSERT INTO platform.environment_refresh (source_label, backup_file, contact_handling, finished_at, outcome, refresh_point)
      VALUES ('LGERP', 'lgerp-2027-07-01.dump', 'scrambled', '2027-07-01T09:00:00+10:00', 'ok', 'rate_strike')`);
    const copyDoc = (await call(TEST, 'GET', '/environment')).body;
    ok('The band on the copy says when it was taken and at which point in the year',
      copyDoc?.copyTaken === 'Copied from production on 1 July 2027, after the rate strike.', JSON.stringify(copyDoc?.copyTaken));
    ok('…and says nothing about which database it came from, because it shows before sign-in',
      !String(copyDoc?.copyTaken).includes('LGERP') && !JSON.stringify(copyDoc).includes('lgerp-2027-07-01.dump'));
    ok('Production carries no such sentence', (await call(PROD, 'GET', '/environment')).body?.copyTaken === '');
    const banner = read('apps/web/src/EnvironmentBanner.tsx');
    ok('The staff band shows it', /env\.copyTaken/.test(banner));

  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n${pass} passed, ${fail} failed.`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
