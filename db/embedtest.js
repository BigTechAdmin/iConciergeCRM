/* =============================================================================
 * LGERP — the payment form a council puts on its own website.
 *
 * =============================================================================
 * WHY THIS IS ITS OWN SUITE
 * =============================================================================
 * This is the only new PUBLIC surface in the product: a page, with no session
 * and no credential, that a page the council controls is allowed to frame.
 * Every other route in this system answers `frame-ancestors 'none'` and
 * `X-Frame-Options: DENY`, and those two headers are what stop a page nobody
 * vetted from framing the staff application and driving it with a signed-in
 * officer's own session.
 *
 * So this suite is not really about payments. It is about four questions, and it
 * asks each of them from the attacker's side rather than the happy path's:
 *
 *   1. CAN ANYTHING ELSE BE FRAMED NOW? The regression that would matter most is
 *      not that the embed fails — it is that the staff app became framable while
 *      nobody was looking. Asserted directly, on staff routes, the resident
 *      portal and the API root.
 *
 *   2. CAN A PAGE THE COUNCIL DID NOT REGISTER FRAME A PAYMENT? Including the
 *      suffix trick, which is how an allowlist gets defeated in practice:
 *      `https://www.council.nsw.gov.au.attacker.example` ends with the council's
 *      own domain.
 *
 *   3. DOES THE FRAME KNOW ANYTHING IT SHOULD NOT? The design claim is that it
 *      reads nothing at all — the council's own server states the amount and the
 *      description, and the frame renders them back. If that claim holds, a
 *      payment link cannot be a way to read somebody's account. It is checked by
 *      putting a resident's real name, balance and assessment number in the
 *      database and then searching the served page for them.
 *
 *   4. CAN THE TOKEN DO ANYTHING ELSE? It is tried as a bearer token on staff
 *      and resident routes, used twice, used after expiry, and used to complete a
 *      payment it does not belong to.
 *
 * Ports 4239 (the API) and 4240 (the bank), both clear of the 4100-4150 main
 * block and the 4200+ AUX block the other suites derive.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_embedtest';
const PORT = 4239, BANK_PORT = 4240;
const BASE = `http://127.0.0.1:${PORT}`;
const BANK = `http://127.0.0.1:${BANK_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-embedtest-keyring-${process.pid}.json`);
const DUMP = path.join(os.tmpdir(), `lgerp-embedtest-dump-${process.pid}.sql`);

/** The council's own website, as it would be registered. */
const SITE = 'https://www.example-shire.nsw.gov.au';
/** A second registered site, so "one origin per payment" can be told apart from
 *  "the whole allowlist on every response". Without a second one the two
 *  behaviours are indistinguishable and the assertion would be worthless. */
const SITE2 = 'https://pay.example-shire.nsw.gov.au';
/** Ends with the council's own domain. The suffix test is how an allowlist gets
 *  defeated in practice, so it is checked rather than assumed. */
const LOOKALIKE = 'https://www.example-shire.nsw.gov.au.attacker.example';

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
const section = (t) => console.log('\n== ' + t + ' ==');

async function req(method, p, token, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...extraHeaders };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}
/** A raw GET, with no council header at all, as a browser loading a frame. */
async function page(p) {
  const r = await fetch(BASE + p);
  return { status: r.status, text: await r.text(), headers: r.headers };
}

// ---- the bank ---------------------------------------------------------------
const bank = { seen: [], tokenSeq: 1, txnSeq: 500, reset() { this.seen = []; } };
function startBank() {
  return http.createServer((rq, res) => {
    let raw = '';
    rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, BANK);
      let parsed = null;
      if (String(rq.headers['content-type'] || '').includes('x-www-form-urlencoded')) parsed = Object.fromEntries(new URLSearchParams(raw));
      else if (raw) { try { parsed = JSON.parse(raw); } catch {} }
      bank.seen.push({ method: rq.method, path: u.pathname, body: parsed, raw });
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (u.pathname === '/payway/single-use-tokens') return json(200, { singleUseTokenId: `SUT-${bank.tokenSeq++}` });
      if (u.pathname === '/payway/transactions') {
        const id = String(++bank.txnSeq);
        return json(200, {
          transactionId: id, receiptNumber: `R${id}`, status: 'approved', responseCode: '08',
          responseText: 'Honour with identification', principalAmount: Number(parsed?.principalAmount || 0),
          creditCard: { cardNumber: '456471...0004', cardScheme: 'visa', expiryDateMonth: '02', expiryDateYear: '29' },
          settlementDate: '22 Oct 2026', isRefundable: true, isVoidable: true,
        });
      }
      json(404, { message: 'no such endpoint' });
    });
  }).listen(BANK_PORT);
}

let apiProc, db, bankServer;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (bankServer) bankServer.close(); } catch {}
  try { if (db) await db.end(); } catch {}
  for (const f of [KEYRING, DUMP]) { try { fs.unlinkSync(f); } catch {} }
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
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: KEYRING,
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });
  bankServer = startBank();

  try {
    const adminTok = (await login('gloria', 'lgerp')).body?.token;
    ok('Administrator can sign in', !!adminTok);

    // =======================================================================
    section('1. Nothing else in the product became framable');
    // =======================================================================
    /* THE REGRESSION THAT WOULD MATTER MOST. The risk of this feature is not
       that the embed fails; it is that `frame-ancestors` got relaxed globally
       and the staff application became framable while nobody was looking. Asked
       first, before the feature is even switched on. */
    for (const [label, p] of [
      ['the API root', '/health'],
      ['a staff payments route', '/api/payments/gateways'],
      ['a staff rates route', '/api/rates/assessments'],
      ['a resident portal route', '/api/portal/rates-payment-options'],
    ]) {
      const r = await req('GET', p, adminTok);
      const csp = String(r.headers.get('content-security-policy') || r.headers.get('content-security-policy-report-only') || '');
      ok(`${label} still refuses to be framed by anybody`,
        String(r.headers.get('x-frame-options')) === 'DENY' && /frame-ancestors 'none'/.test(csp),
        `XFO ${r.headers.get('x-frame-options')}, ${csp.match(/frame-ancestors [^;]*/)?.[0] || 'no frame-ancestors'}`);
    }

    // =======================================================================
    section('2. Registering a site: what is refused, and why');
    // =======================================================================
    const cfgUrl = '/api/payments/embed/config';
    const off = (await req('GET', cfgUrl, adminTok)).body;
    ok('Embedded payments are OFF until somebody asks for them', off?.enabled === false && (off?.allowedOrigins || []).length === 0);

    const refusals = [
      ['a wildcard', '*', /wildcard/i],
      ['a wildcard subdomain', 'https://*.example-shire.nsw.gov.au', /wildcard/i],
      ['a plain http site', 'http://www.example-shire.nsw.gov.au', /https/i],
      ['a page rather than a site', 'https://www.example-shire.nsw.gov.au/pay/rates', /site's address only/i],
      ['something that is not an address', 'example-shire', /not a web address/i],
    ];
    for (const [label, value, pattern] of refusals) {
      const r = await req('POST', cfgUrl, adminTok, { enabled: true, allowedOrigins: [value] });
      ok(`${label} is refused, with a message that says what to do instead`,
        r.status >= 400 && pattern.test(r.text || ''), `${r.status}: ${String(r.text).slice(0, 110)}`);
    }
    ok('Switching it on with no sites at all is refused, because it would do nothing',
      (await req('POST', cfgUrl, adminTok, { enabled: true, allowedOrigins: [] })).status >= 400);

    const saved = await req('POST', cfgUrl, adminTok, {
      enabled: true, allowedOrigins: [SITE, SITE2], tokenTtlSeconds: 900, rotateApiKey: true,
    });
    ok('Two council sites can be registered', saved.status < 300 && (saved.body?.allowedOrigins || []).length === 2,
      `status ${saved.status} ${String(saved.text).slice(0, 140)}`);
    const API_KEY = saved.body?.apiKey;
    ok('A key is minted and shown ONCE, at the moment it is created', !!API_KEY && API_KEY.length >= 24);

    /* The same rule the gateway credential follows, for the same reason: a key
       that can be read back is a key that leaks out of a screenshot or a support
       ticket. Losing it costs a button press. */
    const readBack = await req('GET', cfgUrl, adminTok);
    ok('No endpoint hands the key back, not even to an administrator',
      !String(readBack.text).includes(API_KEY) && readBack.body?.hasApiKey === true);
    const rawKey = (await db.query(`SELECT api_key FROM property.payment_embed_config WHERE id=1`)).rows[0]?.api_key;
    ok('The stored key is not the key', !!rawKey && !String(rawKey).includes(API_KEY), String(rawKey || '').slice(0, 22) + '…');
    execSync(`pg_dump --no-owner --no-privileges -f ${JSON.stringify(DUMP)} ${JSON.stringify(testUrl.toString())}`, { stdio: 'ignore' });
    ok('…and it does not appear in a pg_dump of the whole database', !fs.readFileSync(DUMP, 'utf8').includes(API_KEY));

    ok('A finance officer cannot register a site or mint a key',
      (await (async () => {
        const role = (await req('GET', '/api/roles', adminTok)).body?.find((r) => r.code === 'finance_officer');
        await req('POST', '/api/users', adminTok, { username: 'emb_fin', password: 'finance1', displayName: 'Finance', roleId: role?.id });
        let t = (await login('emb_fin', 'finance1')).body?.token;
        if ((await req('GET', '/api/auth/me', t)).body?.mustChange) {
          await req('POST', '/api/auth/change-password', t, { oldPassword: 'finance1', newPassword: 'tin-roof-lorikeet-2' });
          t = (await login('emb_fin', 'tin-roof-lorikeet-2')).body?.token;
        }
        return req('POST', cfgUrl, t, { enabled: true, allowedOrigins: [SITE] });
      })()).status === 403);

    // A gateway to pay through: PayWay, live, pointed at the local bank.
    const gwSaved = await req('POST', '/api/payments/gateways', adminTok, {
      code: 'PAYWAY', name: 'PayWay', mode: 'live', isActive: true, isDefault: true,
      merchantId: 'TEST', apiUrl: `${BANK}/payway`, secret: 'T1S_SECRET_abcdefghijkl', publishableKey: 'T1P_PUBLISHABLE',
    });
    ok('A gateway is configured to pay through', gwSaved.status < 300, `status ${gwSaved.status}`);

    // =======================================================================
    section('3. The council\'s own server is the only thing that can start one');
    // =======================================================================
    const mk = (body, key = API_KEY) =>
      req('POST', '/api/payments/embed/requests', null, body, key ? { 'X-LGERP-Embed-Key': key } : {});

    ok('With no key at all, refused', (await mk({ parentOrigin: SITE, amount: 10, description: 'Dog registration' }, null)).status === 403);
    ok('With the wrong key, refused', (await mk({ parentOrigin: SITE, amount: 10, description: 'Dog registration' }, 'not-the-key-aaaaaaaaaaaa')).status === 403);
    /* The suffix trick, which is how an allowlist is actually defeated. An
       `endsWith` check would let this through, and the message would say
       "allowed". */
    const look = await mk({ parentOrigin: LOOKALIKE, amount: 10, description: 'Dog registration' });
    ok('A site whose name merely ENDS with the council\'s domain is refused', look.status === 403, `${look.status}: ${String(look.text).slice(0, 120)}`);
    ok('An unregistered site is refused and named, so an administrator can fix it',
      (await mk({ parentOrigin: 'https://someone-else.example', amount: 10, description: 'x' })).status === 403);
    ok('A payment for nothing is refused', (await mk({ parentOrigin: SITE, amount: 0, description: 'x' })).status >= 400);
    ok('A negative payment is refused', (await mk({ parentOrigin: SITE, amount: -40, description: 'x' })).status >= 400);
    ok('A payment with nothing said about what it is for is refused',
      (await mk({ parentOrigin: SITE, amount: 10, description: '   ' })).status >= 400);

    const created = await mk({ parentOrigin: SITE, amount: 42.5, description: 'Dog registration 2026/27', reference: 'DOG-8812' });
    ok('A payment form can be asked for', created.status < 300 && !!created.body?.token, `status ${created.status} ${String(created.text).slice(0, 140)}`);
    const TOKEN = created.body?.token;
    const REF = created.body?.reference;
    ok('…and comes back as a path for the council to frame, not a URL we invented from a header',
      created.body?.embedPath === `/api/payments/embed/DEMO/${encodeURIComponent(TOKEN)}`, created.body?.embedPath);

    /* The token travels in a URL, through the council's web server, into browser
       history. Its hash is what is stored, so a database backup is not a set of
       live payment links. */
    const stored = (await db.query(`SELECT embed_token_hash, embed_parent_origin, embed_description FROM property.gateway_request WHERE reference=$1`, [REF])).rows[0];
    ok('The token itself is never stored, only its hash',
      !!stored?.embed_token_hash && /^[0-9a-f]{64}$/.test(stored.embed_token_hash) && stored.embed_token_hash !== TOKEN);
    ok('The ONE origin this payment is for is recorded against it', stored?.embed_parent_origin === SITE, stored?.embed_parent_origin);
    ok('…and the council\'s own words for what it is', stored?.embed_description === 'Dog registration 2026/27');

    // =======================================================================
    section('4. The frame\'s headers, which are the whole of the security');
    // =======================================================================
    const frame = await page(`/api/payments/embed/DEMO/${encodeURIComponent(TOKEN)}`);
    ok('The frame loads with no session, no cookie and no council header', frame.status === 200, `status ${frame.status}`);
    const csp = String(frame.headers.get('content-security-policy') || '');

    /* THE assertion. One origin, the one this payment was created for - not the
       council's whole allowlist, so even the council's OTHER registered site
       cannot frame this particular payment. */
    ok('frame-ancestors names ONE origin: the one this payment was created for',
      new RegExp(`frame-ancestors ${SITE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(;|$)`).test(csp),
      csp.match(/frame-ancestors [^;]*/)?.[0]);
    ok('…and NOT the council\'s whole list of sites', !csp.includes(SITE2), csp.match(/frame-ancestors [^;]*/)?.[0]);
    ok('…and never a wildcard', !/frame-ancestors[^;]*\*/.test(csp));

    /* X-Frame-Options has no allowlist form: it is DENY, SAMEORIGIN or nothing.
       The global middleware sets DENY on everything, which would stop this page
       loading at all, so it is REMOVED on this one response and
       `frame-ancestors` above does the work. An older browser that only
       understands the old header would otherwise refuse the frame outright. */
    ok('X-Frame-Options is absent on this response, and only this one',
      frame.headers.get('x-frame-options') === null, String(frame.headers.get('x-frame-options')));

    ok('The page cannot reach anything that is not named', /default-src 'none'/.test(csp));
    ok('Scripts are limited to a per-response nonce and the bank\'s own address',
      /script-src 'nonce-[A-Za-z0-9+/=]+' http:\/\/127\.0\.0\.1:4240/.test(csp), csp.match(/script-src [^;]*/)?.[0]);
    ok('The one request it makes can only come back here', /connect-src 'self'/.test(csp));
    ok('It cannot be made to post anywhere', /form-action 'none'/.test(csp));
    ok('It cannot have its base address rewritten', /base-uri 'none'/.test(csp));
    ok('It is not cached and not indexed',
      /no-store/.test(String(frame.headers.get('cache-control'))) && /noindex/.test(String(frame.headers.get('x-robots-tag'))));
    ok('No cookie is set on it, so there is nothing cross-site to block and nothing to forge',
      frame.headers.get('set-cookie') === null);

    // =======================================================================
    section('5. The frame knows only what the council told it');
    // =======================================================================
    /* The design claim, checked by putting real resident information in the
       database and then searching the served page for it. A frame that reads
       nothing cannot show one resident another resident's information, which is
       this product's central rule satisfied by construction. */
    const victim = (await db.query(
      `SELECT c.id, c.full_name, c.email, c.mobile FROM property.customer c WHERE c.is_active ORDER BY c.created_at LIMIT 1`)).rows[0];
    const asmt = (await db.query(
      `SELECT assessment_number, balance FROM property.rate_assessment WHERE balance > 0 ORDER BY balance DESC LIMIT 1`)).rows[0];
    ok('There is a real resident and a real balance in the database to leak', !!victim && !!asmt);

    ok('The page shows the amount and the words the council supplied',
      frame.text.includes('Dog registration 2026/27') && frame.text.includes('42.50'));
    const leaks = [];
    for (const [what, value] of [
      ['a resident\'s name', victim?.full_name], ['a resident\'s email', victim?.email],
      ['a resident\'s mobile', victim?.mobile], ['a customer id', victim?.id],
      ['an assessment number', asmt?.assessment_number], ['an account balance', String(asmt?.balance)],
      ['the gateway credential', 'T1S_SECRET_abcdefghijkl'], ['the embed key', API_KEY],
    ]) {
      if (value && String(value).length > 3 && frame.text.includes(String(value))) leaks.push(what);
    }
    ok('…and nothing else at all: no name, no balance, no customer id, no credential', leaks.length === 0, leaks.join(', '));
    ok('The bank\'s PUBLISHABLE key is in the page, which is correct, and the secret one is not',
      frame.text.includes('T1P_PUBLISHABLE') && !frame.text.includes('T1S_SECRET_abcdefghijkl'));

    /* A postMessage to '*' from inside a frame is readable by whatever framed
       it, and whatever framed it is the thing an attacker controls. */
    ok('Every message to the parent page is addressed to that one exact origin',
      frame.text.includes(JSON.stringify(SITE)) && !/postMessage\([^)]*,\s*['"]\*['"]/.test(frame.text));

    /* Two values on that page come from a council administrator rather than from
       the product: the gateway's publishable key and its address. JSON.stringify
       is correct JSON and not safe inside a script block, because it leaves "<"
       alone - so a key containing a closing script tag would end the block and
       whatever followed would be markup. The page's nonce means an injected
       script would not run, and both are asserted, because a page that depends on
       exactly one of them breaks badly the day somebody edits the other. */
    const gwId = (await db.query(`SELECT id FROM property.payment_gateway WHERE upper(code::text)='PAYWAY'`)).rows[0]?.id;
    await req('POST', '/api/payments/gateways', adminTok, {
      id: gwId, name: 'PayWay', mode: 'live', isActive: true, isDefault: true,
      publishableKey: 'T1P</script><script>window.__pwned=1</script>',
    });
    const injected = await mk({ parentOrigin: SITE, amount: 9, description: 'Injection probe' });
    const injectedPage = await page(`/api/payments/embed/DEMO/${encodeURIComponent(injected.body?.token)}`);
    const configBlock = injectedPage.text.slice(injectedPage.text.indexOf('__lgerpStart'));
    ok('An administrator cannot break out of the page\'s script block',
      !/<\/script><script>window\.__pwned/.test(injectedPage.text) && configBlock.includes('\\u003c'),
      configBlock.slice(0, 120));
    ok('…and even if they could, nothing without the nonce would run',
      /script-src 'nonce-/.test(String(injectedPage.headers.get('content-security-policy'))));
    await req('POST', '/api/payments/gateways', adminTok, {
      id: gwId, name: 'PayWay', mode: 'live', isActive: true, isDefault: true, publishableKey: 'T1P_PUBLISHABLE',
    });

    // =======================================================================
    section('6. The token can do one thing and nothing else');
    // =======================================================================
    ok('A token that is not ours gets a plain page and NO message to any parent',
      await (async () => {
        const r = await page('/api/payments/embed/DEMO/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
        return r.status === 404 && /frame-ancestors 'none'/.test(String(r.headers.get('content-security-policy')))
          && !r.text.includes('postMessage');
      })(),
      'no origin is known for an unknown token, and posting to "*" would hand the outcome to an unknown page');
    ok('A malformed token is refused the same way',
      (await page('/api/payments/embed/DEMO/short')).status === 404);

    /* Tried as a credential, which is the first thing anybody would do with a
       token they found in a URL. */
    for (const [label, p] of [
      ['the staff payments register', '/api/payments/transactions'],
      ['the gateway settings', '/api/payments/gateways'],
      ['the resident portal', '/api/portal/rates-payment-options'],
      ['the staff user list', '/api/users'],
    ]) {
      const r = await req('GET', p, TOKEN);
      ok(`The embed token is useless as a credential on ${label}`, r.status === 401 || r.status === 403, `status ${r.status}`);
    }
    ok('An embed token cannot start another payment either',
      (await mk({ parentOrigin: SITE, amount: 5, description: 'x' }, TOKEN)).status === 403);

    /* A staff-created payment request has no embed token, so the embed's own
       completion route cannot reach it. Checked by trying its REFERENCE as a
       token, which is the thing a staff screen does show. */
    const staffReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 11 });
    ok('A staff payment reference is not an embed token',
      (await page(`/api/payments/embed/DEMO/${staffReq.body?.reference}`)).status === 404);

    // =======================================================================
    section('7. Paying, once');
    // =======================================================================
    bank.reset();
    const completeUrl = `/api/payments/embed/DEMO/${encodeURIComponent(TOKEN)}/complete`;
    const paid = await fetch(BASE + completeUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ singleUseToken: 'SUT-from-the-browser' }),
    });
    const paidBody = await paid.json().catch(() => null);
    ok('The payment goes through', paid.status < 300 && paidBody?.approved === true, `status ${paid.status} ${JSON.stringify(paidBody).slice(0, 160)}`);
    ok('…and the bank was given the token the browser got from it, with the right amount',
      bank.seen.some((s) => s.path === '/payway/transactions' && s.body?.singleUseTokenId === 'SUT-from-the-browser' && s.body?.principalAmount === '42.50'),
      JSON.stringify(bank.seen.find((s) => s.path === '/payway/transactions')?.body || {}));
    ok('…and the answer tells the payer what they need and nothing about the council\'s records',
      !!paidBody?.receiptNumber && paidBody?.councilReference === 'DOG-8812'
      && !JSON.stringify(paidBody).includes(String(victim?.full_name || 'zzz')));

    const again = await fetch(BASE + completeUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ singleUseToken: 'SUT-second-attempt' }),
    });
    const againBody = await again.json().catch(() => null);
    ok('Paying a second time with the same link does not charge again',
      bank.seen.filter((s) => s.path === '/payway/transactions').length === 1,
      `${bank.seen.filter((s) => s.path === '/payway/transactions').length} transaction(s) at the bank`);
    ok('…and the second attempt is answered with the first result rather than an error',
      again.status < 300 && againBody?.approved === true);
    /* The second half of the two-step, and a separate claim from the first. The
       gateway claim stops the bank being charged twice; it does NOT stop the
       loser - who is handed an APPROVED result - going on to write a second
       receipt. One payment, two receipts, and a reconciliation that will not
       balance by the amount of the payment. */
    ok('…and it writes ONE receipt, not two, which is a different claim from not charging twice',
      (await db.query(`SELECT count(*)::int AS n FROM property.payment_transaction WHERE payment_for = $1`, ['Dog registration 2026/27'])).rows[0].n === 1,
      `${(await db.query(`SELECT count(*)::int AS n FROM property.payment_transaction WHERE payment_for=$1`, ['Dog registration 2026/27'])).rows[0].n} receipt(s)`);
    ok('…and both attempts quote the same receipt number back to the payer',
      !!paidBody?.receiptNumber && againBody?.receiptNumber === paidBody?.receiptNumber,
      `${paidBody?.receiptNumber} vs ${againBody?.receiptNumber}`);

    /* The money has to be in the register, with the council's own words on it,
       or the council has taken a payment it cannot account for. */
    const receipt = (await db.query(
      `SELECT payment_for, amount, method, gateway_code, card_last4, notes
         FROM property.payment_transaction ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('The money is in the payments register, described in the council\'s own words',
      receipt?.payment_for === 'Dog registration 2026/27' && Number(receipt?.amount) === 42.5,
      `${receipt?.payment_for} ${receipt?.amount}`);
    ok('…marked as having come from the council website', /website/i.test(receipt?.notes || ''), receipt?.notes);
    ok('…keeping only the last four digits of the card', receipt?.card_last4 === '0004');

    // =======================================================================
    section('8. A card number is never accepted on this surface');
    // =======================================================================
    /* A council's own staff screen can knowingly choose the wide PCI scope. A
       frame on a public web page cannot make that choice on the council's
       behalf, so whatever is posted here, a card number is not forwarded. */
    bank.reset();
    const cardAttempt = await mk({ parentOrigin: SITE, amount: 12, description: 'Certificate' });
    const PAN = '4564710000000004';
    await fetch(`${BASE}/api/payments/embed/DEMO/${encodeURIComponent(cardAttempt.body?.token)}/complete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' }),
    });
    ok('A card number posted to the frame is never sent to the bank',
      !bank.seen.some((s) => JSON.stringify(s.body || {}).includes(PAN)),
      bank.seen.map((s) => s.path).join(', '));
    const q1 = (s) => '"' + String(s).replace(/"/g, '""') + '"';
    const cols = (await db.query(
      `SELECT table_schema, table_name, column_name FROM information_schema.columns
        WHERE table_schema IN ('property','platform','meta') AND data_type IN ('text','character varying','citext','jsonb','json')`)).rows;
    const hits = [];
    for (const c of cols) {
      try {
        if ((await db.query(`SELECT 1 FROM ${q1(c.table_schema)}.${q1(c.table_name)} WHERE ${q1(c.column_name)}::text LIKE $1 LIMIT 1`, [`%${PAN}%`])).rows.length) {
          hits.push(`${c.table_schema}.${c.table_name}.${c.column_name}`);
        }
      } catch { /* a view, or a column a plain select cannot reach */ }
    }
    ok('…and appears in no column anywhere in the database', hits.length === 0, hits.join(', '));

    // =======================================================================
    section('9. A form left open stops working');
    // =======================================================================
    const stale = await mk({ parentOrigin: SITE, amount: 25, description: 'Hall hire' });
    await db.query(`UPDATE property.gateway_request SET expires_at = now() - interval '1 minute' WHERE reference=$1`, [stale.body?.reference]);
    const stalePage = await page(`/api/payments/embed/DEMO/${encodeURIComponent(stale.body?.token)}`);
    ok('An expired form says so, and says nothing was charged',
      stalePage.status === 200 && /timed out/i.test(stalePage.text) && /Nothing has been charged/i.test(stalePage.text));
    /* It DOES message the parent here, because the token resolved and the origin
       is known. That is the difference from an unknown token above. */
    ok('…and tells the council\'s page, because here we know which page to tell',
      stalePage.text.includes(JSON.stringify(SITE)) && /"status":"expired"/.test(stalePage.text));
    bank.reset();
    const staleDone = await fetch(`${BASE}/api/payments/embed/DEMO/${encodeURIComponent(stale.body?.token)}/complete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ singleUseToken: 'SUT-late' }),
    });
    ok('An expired form cannot be used to pay', staleDone.status >= 400 && bank.seen.length === 0, `status ${staleDone.status}, ${bank.seen.length} call(s)`);

    // =======================================================================
    section('10. The gateways this surface will not use');
    // =======================================================================
    /* A scoping decision stated out loud rather than a silent failure. NAB's
       flow needs our page to post a form to NAB and NAB's result to land on a
       framable page of ours - a third-party form target and a second framable
       page, neither of which belongs in the same change as a new public surface.
       BPOINT would mean a card typed into a frame on a public page and posted to
       this API. */
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'NABTRANSACT', name: 'NAB Transact', mode: 'live', isActive: true,
      username: 'ABC0010', secret: 'pw', apiUrl: `${BANK}/nab`, publicBaseUrl: BASE,
    });
    bank.reset();
    const nabEmbed = await mk({ parentOrigin: SITE, amount: 30, description: 'Rates instalment', gateway: 'NABTRANSACT' });
    const nabPage = nabEmbed.body?.token
      ? await page(`/api/payments/embed/DEMO/${encodeURIComponent(nabEmbed.body.token)}`)
      : { status: 0, text: '', headers: new Map() };
    ok('A gateway this surface does not support says so, rather than failing oddly',
      nabPage.status === 200 && /does not take card payments on its website/i.test(nabPage.text),
      `status ${nabPage.status}`);
    ok('…and charges nothing', bank.seen.filter((s) => s.path.includes('transactions')).length === 0);
    ok('…and the refusal page still cannot be framed by anybody but that one site',
      new RegExp(`frame-ancestors ${SITE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(String(nabPage.headers.get('content-security-policy'))));

    // =======================================================================
    section('11. Settling an invoice the council named');
    // =======================================================================
    /* Raised through the ordinary AR screens rather than with an INSERT, so the
       invoice this settles is a real one with its revenue and GST recognised the
       way the ledger expects. The seed does not ship an open sundry invoice, and
       hand-building one in SQL would mean testing the embed against a row no
       part of the product would ever produce. */
    let inv = (await db.query(
      `SELECT id, balance, invoice_number FROM property.ar_invoice WHERE balance > 0 AND status <> 'cancelled' ORDER BY balance DESC LIMIT 1`)).rows[0];
    if (!inv) {
      let debtorId = (await req('GET', '/api/ar/debtors', adminTok)).body?.[0]?.id;
      if (!debtorId) {
        debtorId = (await req('POST', '/api/ar/debtors', adminTok, { name: 'Embed Test Debtor', termsDays: 30 })).body?.id;
      }
      const made = await req('POST', '/api/ar/invoices', adminTok, {
        debtorId, description: 'Hall hire, embedded payment test',
        lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 150, taxable: true }],
      });
      ok('An open invoice can be raised to settle', made.status < 300, `status ${made.status} ${String(made.text).slice(0, 160)}`);
      inv = (await db.query(
        `SELECT id, balance, invoice_number FROM property.ar_invoice WHERE balance > 0 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    }
    if (!inv) {
      ok('There is an open invoice to settle', false, 'none could be raised');
    } else {
      ok('An invoice that does not exist is refused before any money moves',
        (await mk({ parentOrigin: SITE, amount: 10, description: 'x', arInvoiceId: '00000000-0000-0000-0000-000000000000' })).status >= 400);
      const payPart = Math.min(20, round2(Number(inv.balance)));
      const invReq = await mk({ parentOrigin: SITE, amount: payPart, description: `Invoice ${inv.invoice_number}`, arInvoiceId: inv.id, reference: inv.invoice_number });
      ok('A payment can be created against an open invoice', invReq.status < 300, `status ${invReq.status} ${String(invReq.text).slice(0, 140)}`);
      const before = round2(Number(inv.balance));
      const r = await fetch(`${BASE}/api/payments/embed/DEMO/${encodeURIComponent(invReq.body?.token)}/complete`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ singleUseToken: 'SUT-inv' }),
      });
      const rb = await r.json().catch(() => null);
      ok('…and it goes through', rb?.approved === true, JSON.stringify(rb).slice(0, 160));
      const after = round2(Number((await db.query(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv.id])).rows[0]?.balance));
      ok('…and the invoice is written down by what was paid, through the ledger that already existed',
        Math.abs((before - payPart) - after) < 0.01, `${before} - ${payPart} should be ${after}`);
    }

    // =======================================================================
    section('12. Switching it off switches it off');
    // =======================================================================
    await req('POST', '/api/payments/embed/config', adminTok, { enabled: false, allowedOrigins: [SITE, SITE2] });
    ok('With the feature off, the council\'s own server cannot start a payment',
      (await mk({ parentOrigin: SITE, amount: 10, description: 'x' })).status === 403);
    /* A form already issued keeps working, which is the right answer: the
       alternative is a resident mid-payment being told their link is invalid
       because an administrator changed a setting. New ones stop. */
    ok('…but a form already issued is not broken under somebody mid-payment',
      (await page(`/api/payments/embed/DEMO/${encodeURIComponent(cardAttempt.body?.token)}`)).status === 200);
    await req('POST', '/api/payments/embed/config', adminTok, { enabled: true, allowedOrigins: [SITE] });
    ok('Removing a site from the list stops payments being created for it',
      (await mk({ parentOrigin: SITE2, amount: 10, description: 'x' })).status === 403);

    // =======================================================================
    section('13. And still nothing else is framable');
    // =======================================================================
    /* Asked again at the END, after the feature has been switched on, configured
       and used. The first section proved the posture before the feature was
       touched; this proves using it did not change it. */
    for (const [label, p] of [
      ['a staff payments route', '/api/payments/gateways'],
      ['the resident portal', '/api/portal/rates-payment-options'],
      ['the NAB result page', `/api/payments/nab-result/DEMO/${REF}`],
    ]) {
      const r = p.includes('nab-result')
        ? await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'rescode=08' })
        : await fetch(BASE + p, { headers: { 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + adminTok } });
      const c = String(r.headers.get('content-security-policy') || r.headers.get('content-security-policy-report-only') || '');
      ok(`${label} still refuses to be framed`,
        /frame-ancestors 'none'/.test(c) && String(r.headers.get('x-frame-options')) === 'DENY',
        `XFO ${r.headers.get('x-frame-options')}, ${c.match(/frame-ancestors [^;]*/)?.[0] || 'none set'}`);
    }

  } catch (e) {
    fail++;
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  }

  console.log(`\nEmbedded payment form: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();

function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

async function login(username, password) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' },
    body: JSON.stringify({ username, password }),
  });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
