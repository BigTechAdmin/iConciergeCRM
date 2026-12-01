/* =============================================================================
 * LGERP — payment gateways.
 *
 * Three banks, one adapter each, and the thing that actually protects the money:
 * a request ledger that can be completed exactly once.
 *
 * =============================================================================
 * WHAT THIS SUITE CAN AND CANNOT PROVE, SAID FIRST
 * =============================================================================
 * It CANNOT prove a council will be able to take a payment. Each bank issues
 * test merchant credentials against its own sandbox and this build has never
 * held a set, so a sandbox run with the council's own credentials remains a
 * required step before anybody goes live. Nothing in software can skip it.
 *
 * What it CAN prove — and does, by standing up a server that speaks each bank's
 * documented wire format and counting what arrives — is everything that is
 * wrong before the credentials are even involved:
 *
 *   • the right fields, in the right encoding, with the right authentication
 *     header, to the right path;
 *   • that an approval is read as an approval, a decline as a decline, and —
 *     the one that costs residents money — that "the bank has not decided" is
 *     read as NEITHER;
 *   • that the card number reaches the bank and nothing else: not the database,
 *     not a log, not a pg_dump, and not the second request in the same flow;
 *   • that the credential that can take money is encrypted at rest, is never
 *     returned by any endpoint, and will not open against a different gateway's
 *     row;
 *   • that completing the same payment request twice charges once.
 *
 * The bank in this suite COUNTS TRANSACTIONS. That is the point of it being a
 * real server rather than a stub: almost every assertion below is ultimately
 * "and the bank was sent exactly one", which a mocked function call cannot tell
 * you.
 *
 * Ports: 4237 for the API and 4238 for the bank. Both deliberately outside the
 * 4100-4150 main block and the 4200+ AUX block the other suites derive, so this
 * one cannot land on another suite's API.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_gatewaytest';
const PORT = 4237, BANK_PORT = 4238;
const BASE = `http://127.0.0.1:${PORT}`;
const BANK = `http://127.0.0.1:${BANK_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-gatewaytest-keyring-${process.pid}.json`);
const DUMP = path.join(os.tmpdir(), `lgerp-gatewaytest-dump-${process.pid}.sql`);

const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
const section = (t) => console.log('\n== ' + t + ' ==');

async function req(method, p, token, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
async function login(username, password) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' },
    body: JSON.stringify({ username, password }),
  });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}

/* ===========================================================================
 * THE BANK.
 *
 * One server, two dialects, because that is what a council's estate looks like:
 * PayWay under /payway speaking form-encoded REST, BPOINT under /bpoint
 * speaking JSON. Every request is recorded in full — path, headers and parsed
 * body — so the assertions can be about what was SENT rather than about what a
 * function returned.
 *
 * `seen` is the most important variable in this file. A test that proves a
 * retried payment "returns the first result" is worthless if the bank was
 * charged twice and the second answer was thrown away, and the only way to know
 * is to count on the bank's side.
 * ========================================================================= */
const bank = {
  seen: [],
  /** What /transactions should answer next: a PayWay `status` value. */
  nextStatus: 'approved',
  /** When set, /transactions answers with this HTTP status and body instead. */
  nextHttp: null,
  /** What a search-by-order-number should return. */
  searchResult: [],
  /** When true, NAB's genfingerprint answers with its documented error shape. */
  nabFingerprintError: false,
  txnSeq: 1000,
  tokenSeq: 1,
  reset() { this.seen = []; this.nextStatus = 'approved'; this.nextHttp = null; this.searchResult = []; this.nabFingerprintError = false; },
  of(pathPart) { return this.seen.filter((s) => s.path.startsWith(pathPart)); },
  countTxns() { return this.seen.filter((s) => s.path === '/payway/transactions' && s.method === 'POST').length; },
};

function paywayTxn(status, over = {}) {
  const id = String(++bank.txnSeq);
  const approved = String(status).startsWith('approved');
  return {
    transactionId: id,
    receiptNumber: `R${id}`,
    status,
    responseCode: approved ? '08' : status === 'declined' ? '51' : '00',
    responseText: approved ? 'Honour with identification' : status === 'declined' ? 'Insufficient funds' : 'Being processed',
    transactionType: 'payment',
    principalAmount: 100.0,
    surchargeAmount: 0,
    paymentAmount: 100.0,
    paymentMethod: 'creditCard',
    creditCard: {
      cardNumber: '456471...0004',
      expiryDateMonth: '02', expiryDateYear: '29',
      cardScheme: 'visa', cardType: 'credit', cardholderName: 'A Ratepayer',
    },
    settlementDate: '21 Oct 2026',
    isVoidable: true, isRefundable: true,
    ...over,
  };
}

function startBank() {
  return http.createServer((rq, res) => {
    let raw = '';
    rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, BANK);
      let parsed = null;
      const ct = String(rq.headers['content-type'] || '');
      if (ct.includes('x-www-form-urlencoded')) parsed = Object.fromEntries(new URLSearchParams(raw));
      else if (raw) { try { parsed = JSON.parse(raw); } catch { parsed = null; } }
      bank.seen.push({ method: rq.method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: rq.headers, body: parsed, raw });

      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      // ---- PayWay ----------------------------------------------------------
      if (u.pathname === '/payway/single-use-tokens' && rq.method === 'POST') {
        return json(200, { singleUseTokenId: `SUT-${bank.tokenSeq++}` });
      }
      if (u.pathname === '/payway/transactions' && rq.method === 'POST') {
        if (bank.nextHttp) { const h = bank.nextHttp; bank.nextHttp = null; return json(h.status, h.body); }
        if (parsed?.transactionType === 'refund') {
          return json(200, paywayTxn('approved', { transactionType: 'refund', principalAmount: Number(parsed.principalAmount) }));
        }
        return json(200, paywayTxn(bank.nextStatus));
      }
      if (/^\/payway\/transactions\/[^/]+\/void$/.test(u.pathname) && rq.method === 'POST') {
        return json(200, paywayTxn('voided'));
      }
      if (u.pathname === '/payway/transactions/search-order' && rq.method === 'GET') {
        return json(200, { data: bank.searchResult });
      }
      // ---- NAB Transact, Direct Post ---------------------------------------
      /* NAB does not publish its fingerprint algorithm. Its guide gives an
         endpoint that returns one, so the adapter asks rather than computing a
         guess, and this stands in for that endpoint. `nabFingerprintError` lets
         a test exercise the failure shape NAB actually uses: a 200 with a body
         that begins "error =", which a client checking only the status would put
         straight into the form. */
      /* Both legs, because NAB keeps test and live on one host under different
         path segments and the adapter picks the segment from the gateway's
         operating mode. A fake bank that only served one leg would have quietly
         proved the adapter works in whichever mode the test happened to use. */
      if (/^\/nab\/(test|live)\/directpost\/genfingerprint$/.test(u.pathname) && rq.method === 'POST') {
        if (bank.nabFingerprintError) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          return res.end('error =Invalid merchant and invalid fingerprint');
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('MC0CFQCQnNRvziCb1o3q2XPWPljH8qbqpQIUQm9TpDX1NHutXYuxkbUk9AfV+/M=');
      }
      // ---- BPOINT ----------------------------------------------------------
      /* THE CONNECTION TEST'S OWN ENDPOINT. A GET rather than a POST, because
         the whole point of it is that it sends no card and moves no money: it
         signs in, reads nothing of consequence, and the HTTP status is the
         answer. The fake bank refuses a wrong credential exactly as a real one
         does, so the two states the button has to tell apart are both real
         here. */
      if (u.pathname === '/bpoint/txns' && rq.method === 'GET') {
        const cred = Buffer.from(
          String(rq.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
        if (cred !== 'bpuser|5299999:bp-password') return json(401, { message: 'Unauthorised' });
        return json(200, { APIResponse: { ResponseCode: '0' }, Txns: [] });
      }
      if (u.pathname === '/bpoint/txns' && rq.method === 'POST') {
        /* THE CREDENTIAL IS CHECKED ON THE PAYMENT TOO, not only on the
           connection test, because the thing a council actually meets is a
           payment refused for a reason nobody could see. A 401 here is what
           BPOINT returns and what this product used to report as "Declined". */
        const cred = Buffer.from(
          String(rq.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
        if (cred !== 'bpuser|5299999:bp-password') return json(401, { APIResponse: { ResponseCode: '1', ResponseText: 'Unauthorised' } });
        /* AND THE TWO FIELDS BPOINT EXPECTS. A request without them is at the
           bank's discretion rather than the council's, and this stands in for
           a bank that refuses one. */
        const t = parsed?.TxnReq || {};
        if (!t.Type || !t.SubType) {
          return json(400, { APIResponse: { ResponseCode: '21', ResponseText: 'Type and SubType are required' } });
        }
        if (bank.nextHttp) { const h = bank.nextHttp; bank.nextHttp = null; return json(h.status, h.body); }
        return json(200, {
          APIResponse: { ResponseCode: '0', ResponseText: 'Success' },
          TxnResp: {
            ResponseCode: '0', ResponseText: t.TestMode ? 'Approved (test)' : 'Approved', AuthoriseId: '654321',
            ReceiptNumber: 'BP-77', TxnNumber: 987654, CardType: 'VI', SettlementDate: '20261021',
          },
        });
      }
      json(404, { message: 'no such endpoint on this bank' });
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
  /* ALLOW_PRIVATE_URL_FETCH: the gateway endpoint is validated as a public https
     address before any credential is sent to it, which is exactly right in
     production and makes a loopback bank unreachable in a test. The flag is the
     product's own documented escape hatch for a deployment with internal
     endpoints, it is an environment variable so no signed-in user can reach it,
     and it is what db/nlutest.js already uses to point the AI client at a mock.

     LGERP_ENVIRONMENT is deliberately NOT set, so this process is 'production'
     and the outbound guard does not substitute the simulator for the live call.
     Proving the live call is the entire purpose of the suite; the substitution
     itself is proven in db/environmenttest.js, where it belongs. */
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
    section('1. The catalogue says what choosing a bank costs the council');
    // =======================================================================
    const cat = (await req('GET', '/api/payments/gateways/catalogue', adminTok)).body || [];
    ok('The catalogue lists the three banks a NSW council actually uses',
      ['PAYWAY', 'NABTRANSACT', 'BPOINT'].every((c) => cat.some((d) => d.code === c)),
      cat.map((d) => d.code).join(', '));

    /* The compliance sentence is the reason the catalogue exists at all. A
       gateway without one is a dropdown entry that silently commits a council
       to an annual assessment, which is the failure this replaced. */
    ok('Every gateway carries a capture model and a plain-English compliance sentence',
      cat.length > 0 && cat.every((d) => d.capture && typeof d.pciScope === 'string' && d.pciScope.length > 40),
      cat.filter((d) => !d.pciScope).map((d) => d.code).join(', ') || 'all present');

    /* Narrowest scope first, so the order of the list is itself a
       recommendation. Asserted rather than left to whoever edits the array
       next. */
    const captureRank = { 'hosted-fields': 0, 'hosted-page': 0, 'browser-post': 1, 'server-post': 2, none: 3 };
    const ranks = cat.map((d) => captureRank[d.capture]);
    ok('The catalogue is ordered narrowest PCI scope first', ranks.every((r, i) => i === 0 || ranks[i - 1] <= r), ranks.join(' '));

    /* A credential the screen can draw and the save endpoint cannot store is a
       field that silently does nothing. The form is generated from this list,
       so the list has to be honest about what is honoured. */
    const SAVEABLE = new Set(['apiUrl', 'username', 'secret', 'publishableKey', 'merchantId', 'billerCode', 'publicBaseUrl', 'resultAllowFrom']);
    const bogus = cat.flatMap((d) => (d.credentials || []).filter((f) => !SAVEABLE.has(f.key)).map((f) => `${d.code}.${f.key}`));
    ok('Every credential a gateway declares is one the save endpoint honours', bogus.length === 0, bogus.join(', '));

    ok('PayWay is hosted-fields and BPOINT is server-post, which is the whole difference between them',
      cat.find((d) => d.code === 'PAYWAY')?.capture === 'hosted-fields'
      && cat.find((d) => d.code === 'BPOINT')?.capture === 'server-post');

    // =======================================================================
    section('2. Only an administrator can point the council at a bank');
    // =======================================================================
    /* A deliberate tightening, and the one change in this delivery that takes
       something away. What this endpoint writes is the credential that can take
       money from residents' cards and the address every live authorisation is
       sent to; until now it needed the same permission as editing a fee. */
    const finRole = (await req('GET', '/api/roles', adminTok)).body?.find((r) => r.code === 'finance_officer');
    await req('POST', '/api/users', adminTok, { username: 'gw_fin', password: 'finance1', displayName: 'Finance Officer', roleId: finRole?.id });
    let finTok = (await login('gw_fin', 'finance1')).body?.token;
    const finMe = await req('GET', '/api/auth/me', finTok);
    if (finMe.body?.mustChange) {
      await req('POST', '/api/auth/change-password', finTok, { oldPassword: 'finance1', newPassword: 'tin-roof-lorikeet-1' });
      finTok = (await login('gw_fin', 'tin-roof-lorikeet-1')).body?.token;
    }
    ok('A finance officer can READ the gateways and the comparison',
      (await req('GET', '/api/payments/gateways', finTok)).status < 300
      && (await req('GET', '/api/payments/gateways/catalogue', finTok)).status < 300);
    ok('A finance officer CANNOT store a gateway credential (admin.config, 403)',
      (await req('POST', '/api/payments/gateways', finTok, { code: 'PAYWAY', name: 'PayWay', secret: 'stolen' })).status === 403);
    ok('A finance officer cannot make the system ring the bank either (403)',
      (await req('POST', '/api/payments/reconcile-unanswered', finTok, {})).status === 403);

    // =======================================================================
    section('3. The credential that can take money is encrypted at rest');
    // =======================================================================
    const SECRET_KEY = 'T10000S_SECRET_KEY_bHcKq7vX2nR4';
    const saved = await req('POST', '/api/payments/gateways', adminTok, {
      code: 'PAYWAY', name: 'PayWay (St George)', mode: 'live', isActive: true, isDefault: true,
      merchantId: 'TEST', apiUrl: `${BANK}/payway`,
      secret: SECRET_KEY, publishableKey: 'T10000P_PUBLISHABLE',
    });
    ok('PayWay can be configured', saved.status < 300, `status ${saved.status} ${saved.text?.slice(0, 160) || ''}`);

    const rawCol = (await db.query(`SELECT api_secret, api_publishable, config FROM property.payment_gateway WHERE upper(code::text)='PAYWAY'`)).rows[0];
    ok('The stored credential is not the credential', rawCol?.api_secret && !String(rawCol.api_secret).includes(SECRET_KEY),
      String(rawCol?.api_secret || '').slice(0, 24) + '…');
    ok('It is a sealed envelope, not just mangled', /^[A-Za-z0-9_.:$-]+$/.test(String(rawCol?.api_secret || '')) && String(rawCol.api_secret).length > 40);
    /* The publishable key is NOT sealed, and that is correct rather than an
       oversight: it goes into a resident's web page, where it can tokenise a
       card and do nothing else. Asserted so that a later "encrypt everything"
       tidy-up cannot quietly make the browser unable to read it. */
    ok('The PUBLISHABLE key is stored in clear, because a browser has to read it',
      rawCol?.api_publishable === 'T10000P_PUBLISHABLE');
    ok('The old plaintext home in the config blob is empty', !rawCol?.config?.password);

    /* The claim people actually care about: a pg_dump on a USB stick is not a
       set of merchant credentials. Same assertion style as db/blobcrypttest.js,
       because this is the same threat. */
    execSync(`pg_dump --no-owner --no-privileges -f ${JSON.stringify(DUMP)} ${JSON.stringify(testUrl.toString())}`, { stdio: 'ignore' });
    const dump = fs.readFileSync(DUMP, 'utf8');
    ok('The credential does not appear in a pg_dump of the whole database', !dump.includes(SECRET_KEY));

    const listed = (await req('GET', '/api/payments/gateways', adminTok)).body || [];
    const pw = listed.find((g) => g.code?.toUpperCase() === 'PAYWAY');
    ok('No endpoint hands the credential back — not even to an administrator',
      !JSON.stringify(listed).includes(SECRET_KEY) && pw?.hasSecret === true);
    ok('…and the screen is told a credential IS stored, so nobody re-types one needlessly', pw?.hasPassword === true);
    ok('The gateway list carries the compliance sentence through to the screen',
      typeof pw?.pciScope === 'string' && pw.pciScope.length > 40 && pw.capture === 'hosted-fields');

    // =======================================================================
    section('4. PayWay: the wire format, against a bank that checks it');
    // =======================================================================
    bank.reset();
    const PAN = '4564710000000004';
    const paid = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 100 });
    ok('A payment request can be opened and comes back with a reference', paid.status < 300 && /^LG[0-9A-F]{18}$/.test(paid.body?.reference || ''), paid.body?.reference);
    const ref = paid.body?.reference;
    ok('The capture plan tells the browser to load the BANK\'s script, not ours',
      paid.body?.plan?.capture === 'hosted-fields'
      && paid.body?.plan?.scriptUrl === `${BANK}/payway/payway.js`,
      paid.body?.plan?.scriptUrl);
    ok('…and hands it the PUBLISHABLE key only', paid.body?.plan?.publishableKey === 'T10000P_PUBLISHABLE' && !JSON.stringify(paid.body).includes(SECRET_KEY));

    const done = await req('POST', `/api/payments/requests/${ref}/complete`, adminTok, {
      cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029', cardHolder: 'A Ratepayer',
    });
    ok('The payment is approved', done.status < 300 && done.body?.approved === true, `status ${done.status} ${done.body?.responseText || done.text?.slice(0, 120)}`);

    const tokenCall = bank.of('/payway/single-use-tokens')[0];
    const txnCall = bank.of('/payway/transactions')[0];
    ok('The card is exchanged for a token FIRST', !!tokenCall && !!txnCall && bank.seen.indexOf(tokenCall) < bank.seen.indexOf(txnCall));
    ok('Both calls are form-encoded, as PayWay requires',
      String(tokenCall?.headers['content-type'] || '').includes('x-www-form-urlencoded')
      && String(txnCall?.headers['content-type'] || '').includes('x-www-form-urlencoded'));
    /* The API key is the Basic USERNAME and the password is EMPTY. The trailing
       colon is not a typo and every request fails without it, which is the kind
       of thing that is obvious once and invisible forever after. */
    ok('Authentication is Basic with the secret key as the username and a blank password',
      Buffer.from(String(txnCall?.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString() === `${SECRET_KEY}:`,
      Buffer.from(String(txnCall?.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString().replace(SECRET_KEY, '<key>'));
    ok('An Idempotency-Key is sent, and it is a UUID',
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(txnCall?.headers['idempotency-key'] || '')),
      txnCall?.headers['idempotency-key']);
    ok('The transaction carries the documented field names',
      txnCall?.body?.transactionType === 'payment'
      && txnCall?.body?.principalAmount === '100.00'
      && txnCall?.body?.currency === 'aud'
      && txnCall?.body?.orderNumber === ref
      && !!txnCall?.body?.singleUseTokenId,
      JSON.stringify(txnCall?.body || {}).replace(/"singleUseTokenId":"[^"]+"/, '"singleUseTokenId":"<tok>"'));
    ok('PayWay\'s order number is within its documented 20-character limit', String(txnCall?.body?.orderNumber || '').length <= 20);

    /* THE ASSERTION THIS WHOLE INTEGRATION MODEL EXISTS FOR. The card reached
       the tokenisation call and the charging call never saw it. */
    ok('The CARD NUMBER is sent to the tokenisation call and to nothing else',
      tokenCall?.body?.cardNumber === PAN
      && bank.seen.filter((s) => JSON.stringify(s.body || {}).includes(PAN)).length === 1,
      `${bank.seen.filter((s) => JSON.stringify(s.body || {}).includes(PAN)).length} call(s) carried it`);
    ok('The expiry year is trimmed from the END, so 2029 is 29 and not 20',
      tokenCall?.body?.expiryDateYear === '29', tokenCall?.body?.expiryDateYear);
    /* Staff keyed this card, so PayWay's own instruction applies: do not send
       the IP. Sending the officer's address as the cardholder's would poison the
       bank's fraud screening for every counter payment the council takes. */
    ok('No customer IP is claimed for a card a staff member keyed', !txnCall?.body?.customerIpAddress);

    ok('The bank\'s masked card number becomes a card type and four digits, and nothing more',
      done.body?.cardType === 'Visa' && done.body?.cardLast4 === '0004',
      `${done.body?.cardType} ••••${done.body?.cardLast4}`);
    ok('The receipt number and transaction id come back for the ledger',
      !!done.body?.bankReceipt && !!done.body?.bankTransNo);

    // =======================================================================
    section('5. The card number is nowhere but the bank');
    // =======================================================================
    /* Not "we did not mean to store it" but "it is not there". Searched across
       every text and jsonb column in the database rather than the two tables
       somebody remembered, because the way a PAN gets persisted is always a
       column nobody was thinking about. */
    const textCols = (await db.query(
      `SELECT table_schema, table_name, column_name
         FROM information_schema.columns
        WHERE table_schema IN ('property','platform','meta')
          AND data_type IN ('text','character varying','citext','jsonb','json')`)).rows;
    const q1 = (s) => '"' + String(s).replace(/"/g, '""') + '"';
    const hits = [];
    for (const c of textCols) {
      const q = `SELECT 1 FROM ${q1(c.table_schema)}.${q1(c.table_name)} WHERE ${q1(c.column_name)}::text LIKE $1 LIMIT 1`;
      try { if ((await db.query(q, [`%${PAN}%`])).rows.length) hits.push(`${c.table_schema}.${c.table_name}.${c.column_name}`); } catch { /* a view, or a column a plain select cannot reach */ }
    }
    ok('The card number appears in NO text or jsonb column anywhere in the database', hits.length === 0, hits.join(', '));
    execSync(`pg_dump --no-owner --no-privileges -f ${JSON.stringify(DUMP)} ${JSON.stringify(testUrl.toString())}`, { stdio: 'ignore' });
    ok('…and not in a pg_dump either', !fs.readFileSync(DUMP, 'utf8').includes(PAN));

    const ledger = (await db.query(`SELECT * FROM property.gateway_request WHERE reference=$1`, [ref])).rows[0];
    ok('The ledger kept the four digits and the brand, which is the permitted set',
      ledger?.card_last4 === '0004' && ledger?.card_type === 'Visa');
    ok('The ledger recorded the bank\'s own references against our reference',
      ledger?.status === 'approved' && !!ledger?.bank_trans_no && !!ledger?.bank_receipt);

    // =======================================================================
    section('6. Completing the same request twice charges once');
    // =======================================================================
    /* The headline. Proven by counting on the BANK's side, because an assertion
       that the second call "returned the first answer" would also pass if the
       bank had been charged twice and the second answer discarded. */
    bank.reset();
    const twice = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 55 });
    const ref2 = twice.body?.reference;
    const first = await req('POST', `/api/payments/requests/${ref2}/complete`, adminTok, { cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' });
    const second = await req('POST', `/api/payments/requests/${ref2}/complete`, adminTok, { cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' });
    ok('The first completion is approved', first.body?.approved === true);
    ok('The second completion is answered, not refused', second.status < 300, `status ${second.status}`);
    ok('…with the SAME bank transaction as the first', second.body?.bankTransNo === first.body?.bankTransNo,
      `${first.body?.bankTransNo} vs ${second.body?.bankTransNo}`);
    ok('THE BANK WAS SENT EXACTLY ONE TRANSACTION', bank.countTxns() === 1, `${bank.countTxns()} sent`);
    ok('…and the card was tokenised once, not twice', bank.of('/payway/single-use-tokens').length === 1);

    // A third attempt, now that the request is terminal, still must not charge.
    await req('POST', `/api/payments/requests/${ref2}/complete`, adminTok, { cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' });
    ok('A third attempt still does not reach the bank', bank.countTxns() === 1, `${bank.countTxns()} sent`);

    // =======================================================================
    section('7. Approved, declined, and the one in between');
    // =======================================================================
    async function payOnce(amount, status) {
      bank.nextStatus = status;
      const r = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount });
      return (await req('POST', `/api/payments/requests/${r.body?.reference}/complete`, adminTok,
        { cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' })).body;
    }
    const declined = await payOnce(12, 'declined');
    ok('A declined transaction is not approved and not pending', declined?.approved === false && declined?.pending === false, declined?.responseText);

    /* PayWay's marker for "approved, but still inside the window where a direct
       debit can be dishonoured". The money moved, so it IS an approval — which
       is why the adapter tests the prefix rather than comparing to 'approved'. */
    const star = await payOnce(13, 'approved*');
    ok('PayWay\'s "approved*" is read as APPROVED, because the money moved', star?.approved === true, star?.responseText);

    /* The outcome a council cannot produce on demand at a real bank, and the one
       most likely to be handled badly. Flattening it into "declined" is how a
       resident gets charged and told it failed. */
    const pending = await payOnce(14, 'pending');
    ok('"pending" is read as NEITHER approved nor declined', pending?.approved === false && pending?.pending === true, pending?.responseText);
    const suspended = await payOnce(15, 'suspended');
    ok('A payment held by the bank\'s fraud screening is pending, never declined',
      suspended?.approved === false && suspended?.pending === true);

    /* A pending payment stays OPEN in the ledger. Marking it declined would
       close the only record that something needs chasing. */
    const pendRow = (await db.query(
      `SELECT status FROM property.gateway_request WHERE amount=14 ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('A pending payment stays open in the ledger, not closed as declined', pendRow?.status === 'authorising', pendRow?.status);

    // =======================================================================
    section('8. When the bank misbehaves');
    // =======================================================================
    bank.reset();
    bank.nextHttp = { status: 422, body: [{ fieldName: 'principalAmount', message: 'Amount exceeds the merchant limit.' }] };
    const rejected = await payOnce(21, 'approved');
    ok('A field error from the bank becomes a sentence a person can read',
      rejected?.approved === false && /merchant limit/i.test(rejected?.responseText || ''), rejected?.responseText);
    ok('…and never the word "undefined"', !/undefined/i.test(rejected?.responseText || ''));

    bank.nextHttp = { status: 503, body: { message: 'Service unavailable' } };
    const unreachable = await payOnce(22, 'approved');
    /* A 5xx is NOT a decline: it means nobody knows, and telling a resident
       "declined" for a payment that may have gone through is the failure this
       distinction exists to prevent. */
    ok('A 5xx from the bank is reported as "no payment was taken", not as a decline',
      unreachable?.approved === false && /HTTP_503|could not/i.test(`${unreachable?.responseCode} ${unreachable?.responseText}`),
      `${unreachable?.responseCode}: ${unreachable?.responseText}`);

    // =======================================================================
    section('9. Asking the bank what happened to a payment it never answered');
    // =======================================================================
    bank.reset();
    const strandedReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'rates', amount: 300, reference: 'A12345' });
    const strandedRef = strandedReq.body?.reference;
    /* Forced into the state a timeout leaves behind: handed to the bank, no
       answer, and backdated so the sweep's own age filter lets it through. */
    await db.query(
      `UPDATE property.gateway_request SET status='authorising', authorised_at = now() - interval '10 minutes' WHERE reference=$1`,
      [strandedRef]);
    const beforeAsk = (await req('GET', '/api/payments/unanswered', adminTok)).body || [];
    ok('An unanswered payment is visible to the council', beforeAsk.some((r) => r.reference === strandedRef));

    // (a) the bank has no record of it: nothing was charged.
    bank.searchResult = [];
    const askA = await req('POST', '/api/payments/reconcile-unanswered', adminTok, { olderThanSeconds: 60 });
    ok('The sweep searches the bank by OUR unique reference', bank.of('/payway/transactions/search-order')[0]?.query?.orderNumber === strandedRef,
      bank.of('/payway/transactions/search-order')[0]?.query?.orderNumber);
    ok('"The bank has no record of it" is reported as nothing charged',
      askA.body?.results?.some((r) => r.reference === strandedRef && /nothing was charged/i.test(r.outcome)),
      JSON.stringify(askA.body?.results || []).slice(0, 180));
    ok('…and the request is closed as failed rather than left hanging',
      (await db.query(`SELECT status FROM property.gateway_request WHERE reference=$1`, [strandedRef])).rows[0]?.status === 'failed');

    // (b) the bank DID take it. The money is real and the receipt is not.
    const stranded2 = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'rates', amount: 301 });
    const ref3 = stranded2.body?.reference;
    await db.query(`UPDATE property.gateway_request SET status='authorising', authorised_at = now() - interval '10 minutes' WHERE reference=$1`, [ref3]);
    bank.searchResult = [paywayTxn('approved')];
    const askB = await req('POST', '/api/payments/reconcile-unanswered', adminTok, { olderThanSeconds: 60 });
    const found = askB.body?.results?.find((r) => r.reference === ref3);
    ok('A payment the bank DID take is reported as taken', /money was taken/i.test(found?.outcome || ''), found?.outcome);
    /* The most important sentence the sweep produces. The money is real and the
       council's ledger does not know about it, and the only safe thing software
       can do is say so loudly rather than post a receipt it cannot justify. */
    ok('…and says plainly that it has NOT been receipted and must be done by hand',
      /not been receipted/i.test(found?.detail || ''), found?.detail);
    ok('…and the request is marked reconciled, so it is asked about once',
      (await db.query(`SELECT status FROM property.gateway_request WHERE reference=$1`, [ref3])).rows[0]?.status === 'reconciled');

    // =======================================================================
    section('10. Refunds and voids go to the right endpoint');
    // =======================================================================
    bank.reset();
    const gw = (await req('GET', '/api/payments/gateways', adminTok)).body?.find((g) => g.code?.toUpperCase() === 'PAYWAY');
    ok('PayWay is the council\'s default gateway', gw?.isDefault === true);
    const feePay = await req('POST', '/api/payments/take', adminTok, {
      amount: 40, paymentFor: 'Certificate', method: 'card', gateway: 'PAYWAY',
      bankTransNo: '2001', bankReceipt: 'R2001', cardType: 'Visa', cardLast4: '0004',
    });
    ok('A payment can be recorded against the register', feePay.status < 300, `status ${feePay.status}`);
    const refunded = await req('POST', `/api/payments/transactions/${feePay.body?.id}/refund`, adminTok, { amount: 10, reason: 'Overpaid' });
    ok('A partial refund is accepted', refunded.status < 300, `status ${refunded.status} ${refunded.text?.slice(0, 120)}`);

    // =======================================================================
    section('11. BPOINT still works, and still speaks BPOINT');
    // =======================================================================
    /* The gateway a council may already be live on. The whole point of moving it
       behind the adapter contract was that nothing it sends changed, so this
       asserts the BPOINT dialect specifically: cents not dollars, the
       pipe-separated Basic credential, and ResponseCode '0' as the approval. */
    bank.reset();
    const bpSaved = await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });
    ok('BPOINT can be configured', bpSaved.status < 300, `status ${bpSaved.status} ${bpSaved.text?.slice(0, 140) || ''}`);
    const bpReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'BPOINT', purpose: 'counter', amount: 107.95, crn: 'ASSESS-9' });
    ok('A BPOINT capture plan says the card comes through this council, which is the honest answer',
      bpReq.body?.plan?.capture === 'server-post' && /collected by this council/i.test(bpReq.body?.plan?.notice || ''),
      bpReq.body?.plan?.notice);
    const bpDone = await req('POST', `/api/payments/requests/${bpReq.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029', cardHolder: 'A Ratepayer' });
    ok('A BPOINT payment is approved', bpDone.body?.approved === true, bpDone.body?.responseText);
    const bpCall = bank.of('/bpoint/txns')[0];
    ok('BPOINT is sent JSON, not a form', String(bpCall?.headers['content-type'] || '').includes('application/json'));
    ok('Amounts are sent to BPOINT in CENTS', bpCall?.body?.TxnReq?.Amount === 10795, String(bpCall?.body?.TxnReq?.Amount));
    ok('BPOINT\'s Basic credential is username|merchant:password',
      Buffer.from(String(bpCall?.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString() === 'bpuser|5299999:bp-password');
    ok('The CRN reaches BPOINT', bpCall?.body?.TxnReq?.Crn1 === 'ASSESS-9');
    ok('BPOINT\'s ResponseCode 0 is read as approved, and the auth code is kept',
      bpDone.body?.responseCode === '0' && bpDone.body?.authCode === '654321');

    /* ---- CAN THE COUNCIL REACH ITS BANK, BEFORE A RESIDENT FINDS OUT ------
     * There was no way to answer this. An administrator typed a password they
     * can never read back, and the only test available was a resident trying
     * to pay: a typo in a merchant number was discovered at the till, with a
     * card in somebody's hand.
     *
     * The test sends NO CARD and moves NO MONEY, and it has to tell apart the
     * three things that have three different fixes: the bank refused the
     * credential, nothing answered at all, and there is nothing to contact. */
    bank.reset();
    const bpTest = await req('POST', '/api/payments/gateways/BPOINT/test', adminTok, {});
    ok('An administrator can ask whether the council can actually reach its bank',
      bpTest.status < 300 && bpTest.body?.state === 'reachable',
      `${bpTest.body?.state}: ${String(bpTest.body?.detail || '').slice(0, 120)}`);
    const testCall = bank.of('/bpoint/txns')[0];
    ok('…and it sends no card and no payment: one authenticated read, nothing else',
      bank.of('/bpoint/txns').length === 1 && testCall?.method === 'GET'
      && !/CardNumber|Cvn/i.test(testCall?.raw || ''),
      `${bank.of('/bpoint/txns').length} call(s), ${testCall?.method}`);
    ok('…signed in with the same pipe-separated credential a payment uses',
      Buffer.from(String(testCall?.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString()
        === 'bpuser|5299999:bp-password');

    /* A WRONG PASSWORD IS A DIFFERENT ANSWER FROM A DEAD NETWORK, and the
       sentence has to say which, because one is retyped and the other is a
       firewall. */
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'wrong-password', apiUrl: `${BANK}/bpoint`,
    });
    const bpBad = await req('POST', '/api/payments/gateways/BPOINT/test', adminTok, {});
    ok('A credential the bank refuses is reported as refused, not as a network problem',
      bpBad.body?.state === 'rejected' && bpBad.body?.status === 401,
      `${bpBad.body?.state}: ${String(bpBad.body?.detail || '').slice(0, 130)}`);
    ok('…and the sentence says all three parts of a BPOINT credential look the same from here',
      /merchant number/i.test(bpBad.body?.detail || ''),
      String(bpBad.body?.detail || '').slice(0, 140));

    const bpDead = await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password',
      apiUrl: `${BANK.replace(/:\d+$/, ':1')}/bpoint`,
    });
    ok('A bank address can be pointed somewhere nothing is listening', bpDead.status < 300, bpDead.text?.slice(0, 120));
    const bpUnreach = await req('POST', '/api/payments/gateways/BPOINT/test', adminTok, {});
    ok('…and nothing answering is reported as a network problem rather than a bad password',
      bpUnreach.body?.state === 'unreachable' && /firewall|route out|proxy/i.test(bpUnreach.body?.detail || ''),
      `${bpUnreach.body?.state}: ${String(bpUnreach.body?.detail || '').slice(0, 130)}`);

    /* AND A SIMULATOR HAS NOTHING TO CONTACT, which is a third answer again:
       the credentials are stored and correct and there is simply no bank at
       the other end yet. */
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'simulator', isActive: true,
      username: 'bpuser', merchantId: '5299999', apiUrl: `${BANK}/bpoint`,
    });
    bank.reset();
    const bpSim = await req('POST', '/api/payments/gateways/BPOINT/test', adminTok, {});
    ok('A gateway in simulator mode says there is no bank to contact, rather than passing or failing',
      bpSim.body?.state === 'unsupported' && /simulator/i.test(bpSim.body?.detail || ''),
      String(bpSim.body?.detail || '').slice(0, 130));
    ok('…and nothing at all was sent', bank.of('/bpoint/txns').length === 0);

    /* AND IT IS BEHIND admin.config, like configuring one, because it signs in
       to the council's own merchant facility. */
    const bpNoPerm = await req('POST', '/api/payments/gateways/BPOINT/test', finTok, {});
    ok('…and a finance officer without system configuration cannot run it',
      bpNoPerm.status === 403, `status ${bpNoPerm.status}`);

    /* Put it back the way section 11 left it, so nothing after this inherits a
       simulator where it expected a bank. */
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });

    // =======================================================================
    section('11c. Proving a gateway works, before a resident finds out it does not');
    // =======================================================================
    /* ---- WHAT THE COUNCIL ACTUALLY MEETS --------------------------------
     * A council configuring BPOINT for the first time had two ways to find out
     * whether it worked: take a real payment from a real resident, or guess.
     * And when something was wrong, every answer the bank gave that was not a
     * transaction response reached them as the single word "Declined" with no
     * code beside it, so a refused merchant credential, a malformed request and
     * a genuinely declined card were indistinguishable. */
    bank.reset();
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });

    /* THE TWO FIELDS THAT WERE NEVER SENT. BPOINT's transaction request takes a
       Type and a SubType, and this adapter sent neither, which leaves the shape
       of every payment at the bank's discretion rather than the council's. */
    const typedReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'BPOINT', purpose: 'counter', amount: 12.34 });
    await req('POST', `/api/payments/requests/${typedReq.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    const typedCall = bank.of('/bpoint/txns').filter((c) => c.method === 'POST').pop();
    ok('BPOINT is told what kind of transaction this is, which it was never told before',
      typedCall?.body?.TxnReq?.Type === 'internet' && typedCall?.body?.TxnReq?.SubType === 'single',
      `Type ${typedCall?.body?.TxnReq?.Type}, SubType ${typedCall?.body?.TxnReq?.SubType}`);

    /* A REFUSED CREDENTIAL IS NOT A DECLINED CARD, and saying so is the whole
       difference between a council that can fix it and one that cannot. */
    bank.reset();
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true,
      username: 'bpuser', merchantId: '5299999', secret: 'wrong-password', apiUrl: `${BANK}/bpoint`,
    });
    const badCredReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'BPOINT', purpose: 'counter', amount: 9.5 });
    const badCredPay = await req('POST', `/api/payments/requests/${badCredReq.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    ok('A payment refused on the CREDENTIAL says so, rather than reporting a declined card',
      badCredPay.body?.approved === false
      && String(badCredPay.body?.responseCode || '').startsWith('HTTP_401')
      && /refused the council|credential/i.test(badCredPay.body?.responseText || ''),
      `${badCredPay.body?.responseCode}: ${String(badCredPay.body?.responseText || '').slice(0, 130)}`);
    ok('…and it says the three parts of a BPOINT credential look the same from here, so all three get checked',
      /merchant number/i.test(badCredPay.body?.responseText || ''),
      String(badCredPay.body?.responseText || '').slice(0, 150));
    ok('…and no card number is anywhere in what comes back',
      !new RegExp(PAN).test(JSON.stringify(badCredPay.body || {})));

    /* THE BANK'S OWN TEST FACILITY, which is NOT this product's simulator. The
       simulator answers payments itself and contacts nobody; this is a real
       call to the real bank where no money moves. It is the step every council
       does first and it could not be done at all. */
    bank.reset();
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true, testMode: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });
    const liveGw = ((await req('GET', '/api/payments/gateways', adminTok)).body || [])
      .find((g) => g.code === 'BPOINT');
    ok('A council can put a live gateway into the bank’s test facility, and the screen can read it back',
      liveGw?.testMode === true && liveGw?.mode === 'live',
      `mode ${liveGw?.mode}, testMode ${liveGw?.testMode}`);
    const testModeReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'BPOINT', purpose: 'counter', amount: 20 });
    const testModePay = await req('POST', `/api/payments/requests/${testModeReq.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    const tmCall = bank.of('/bpoint/txns').filter((c) => c.method === 'POST').pop();
    ok('…and the bank is told it is a test, which it was never told before',
      tmCall?.body?.TxnReq?.TestMode === true, String(tmCall?.body?.TxnReq?.TestMode));
    ok('…the payment is still approved and still reaches the bank, so the whole path is exercised',
      testModePay.body?.approved === true, testModePay.body?.responseText);

    /* ---- THE TEST TRANSACTION -------------------------------------------
     * The connection test signs in and reads nothing, which proves the
     * credential and the network. This proves the other half: that this
     * product builds a request the bank accepts. */
    bank.reset();
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true, testMode: false,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });
    const txnBefore = (await db.query(`SELECT count(*)::int AS n FROM property.payment_transaction`)).rows[0].n;
    const reqBefore = (await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n;
    const oneTest = await req('POST', '/api/payments/gateways/BPOINT/test-transaction', adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029', amount: 1 });
    ok('An administrator can send ONE real transaction to the bank and see what it says',
      oneTest.status < 300 && oneTest.body?.approved === true,
      `${oneTest.body?.responseCode}: ${String(oneTest.body?.responseText || '').slice(0, 110)}`);
    const oneCall = bank.of('/bpoint/txns').filter((c) => c.method === 'POST').pop();
    ok('…TEST MODE IS FORCED ON for it, whatever the gateway’s own setting says, so no money can move',
      oneCall?.body?.TxnReq?.TestMode === true && oneTest.body?.testMode === true,
      String(oneCall?.body?.TxnReq?.TestMode));
    ok('…and nothing is recorded as a payment, so a test leaves no receipt for an auditor to ask about',
      oneTest.body?.recorded === false
      && Number((await db.query(`SELECT count(*)::int AS n FROM property.payment_transaction`)).rows[0].n) === txnBefore
      && Number((await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n) === reqBefore,
      `${txnBefore} transactions and ${reqBefore} requests before and after`);
    ok('…and what comes back carries the card TYPE and last four, and the card itself nowhere',
      oneTest.body?.cardLast4 === PAN.slice(-4) && !new RegExp(PAN).test(JSON.stringify(oneTest.body || {})),
      `${oneTest.body?.cardType} ending ${oneTest.body?.cardLast4}`);

    /* THE AMOUNT IS CAPPED. There is no reason for a connection test to be
       larger and every reason for it not to be. */
    const bigTest = await req('POST', '/api/payments/gateways/BPOINT/test-transaction', adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029', amount: 900 });
    const bigCall = bank.of('/bpoint/txns').filter((c) => c.method === 'POST').pop();
    ok('A test transaction cannot be made large, however it is asked for',
      Number(bigCall?.body?.TxnReq?.Amount) <= 500, `${bigCall?.body?.TxnReq?.Amount} cents`);

    /* AND THE THREE REFUSALS, each naming what to do instead. */
    const noCard = await req('POST', '/api/payments/gateways/BPOINT/test-transaction', adminTok, { cardNumber: '' });
    ok('…and it is refused without a card, naming the bank’s own test card as what to use',
      noCard.status === 400 && /test card/i.test(noCard.text || ''), String(noCard.text || '').slice(0, 130));
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'simulator', isActive: true,
      username: 'bpuser', merchantId: '5299999', apiUrl: `${BANK}/bpoint`,
    });
    bank.reset();
    const simTest = await req('POST', '/api/payments/gateways/BPOINT/test-transaction', adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    ok('A gateway in simulator mode refuses it, because answering itself would prove nothing',
      simTest.status === 400 && /simulator/i.test(simTest.text || ''), String(simTest.text || '').slice(0, 130));
    ok('…and nothing was sent', bank.of('/bpoint/txns').length === 0);
    const finTxn = await req('POST', '/api/payments/gateways/BPOINT/test-transaction', finTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    ok('…and a finance officer without system configuration cannot send one',
      finTxn.status === 403, `status ${finTxn.status}`);

    /* THE CONNECTION TEST CHECKS THE GATE THE PAYMENT MEETS. It used to ask
       about a channel this product has never had, so a test install was told
       about "an outbound message on the unrecognised channel payment" instead
       of about its payment gateway, and the synchronous gate it used skips the
       database's own environment stamp that a real payment is held by. */
    const gwSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'payments', 'gateway.service.ts'), 'utf8');
    ok('The connection test asks the same guard, on the same channel, as a real payment',
      /outboundGateFor\(council, 'payment-gateway'/.test(gwSrc)
      && !/outboundGate\('payment'/.test(gwSrc));

    /* Put it back the way section 11 left it. */
    await req('POST', '/api/payments/gateways', adminTok, {
      code: 'BPOINT', name: 'BPOINT (CommBank)', mode: 'live', isActive: true, testMode: false,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`,
    });

    /* ---- AND THE SCREEN IT ALL LIVES ON ---------------------------------
     * It was a drawer behind a button on Payment Transactions, which put the
     * council's merchant credentials inside a register of money that has
     * already moved, on a screen half the people who could open it could not
     * use: the button needed finance.edit and saving needs admin.config. */
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'App.tsx'), 'utf8');
    const paySrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'PaymentsWorkspace.tsx'), 'utf8');
    ok('Payment gateways are an Administration screen rather than a button on the transaction register',
      /key: 'paygateways', label: 'Payment Gateways'/.test(appSrc)
      && !/onClick=\{\(\) => setShowGw\(true\)\}/.test(paySrc));
    ok('…gated on the permission its save route has always needed, so it is not offered to somebody who cannot use it',
      /nav === 'paygateways' && \(can\('admin\.config'\)/.test(appSrc));
    ok('…and it is the SAME screen, wrapped rather than copied, so the two cannot drift apart',
      /function Shell\(\{ onClose, children \}/.test(paySrc));

    // =======================================================================
    section('11b. NAB Transact: the card goes to NAB and never comes here');
    // =======================================================================
    bank.reset();
    const nabSaved = await req('POST', '/api/payments/gateways', adminTok, {
      code: 'NABTRANSACT', name: 'NAB Transact', mode: 'simulator', isActive: true,
      username: 'ABC0010', secret: 'nab-txn-password', apiUrl: `${BANK}/nab`,
      publicBaseUrl: BASE, resultAllowFrom: '',
    });
    ok('NAB Transact can be configured', nabSaved.status < 300, `status ${nabSaved.status} ${nabSaved.text?.slice(0, 160) || ''}`);
    /* Live mode, because the whole point of this section is the real wire
       format, and the simulator deliberately does not produce NAB's form. */
    const nabId = (await db.query(`SELECT id FROM property.payment_gateway WHERE upper(code::text)='NABTRANSACT'`)).rows[0]?.id;
    await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'live', isActive: true, username: 'ABC0010', publicBaseUrl: BASE });

    const nabReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'NABTRANSACT', purpose: 'rates', amount: 107.95, reference: 'ASSESS-9' });
    ok('A NAB payment request produces a form pointed at NAB', nabReq.status < 300 && nabReq.body?.plan?.capture === 'browser-post',
      `status ${nabReq.status} ${nabReq.text?.slice(0, 160)}`);
    const nabRef = nabReq.body?.reference;
    const plan = nabReq.body?.plan || {};
    ok('The form posts to NAB\'s own authorise address, not to ours',
      plan.formAction === `${BANK}/nab/live/directpost/authorise`, plan.formAction);

    const fpCall = bank.of('/nab/live/directpost/genfingerprint')[0] || bank.of('/nab/test/directpost/genfingerprint')[0];
    /* The fingerprint is ASKED FOR, not computed. NAB's guide publishes no
       algorithm - no field order, no separator, no hash function - and a locally
       computed guess that goes stale fails every payment at the worst possible
       moment. One extra round trip, and it cannot drift. */
    ok('The fingerprint is obtained from NAB rather than computed locally', !!fpCall);
    ok('…by posting the five fields NAB\'s own example posts',
      fpCall && fpCall.body?.EPS_MERCHANT === 'ABC0010' && fpCall.body?.EPS_PASSWORD === 'nab-txn-password'
      && fpCall.body?.EPS_AMOUNT === '107.95' && fpCall.body?.EPS_REFERENCEID === nabRef
      && /^\d{14}$/.test(String(fpCall.body?.EPS_TIMESTAMP || '')),
      JSON.stringify({ ...fpCall?.body, EPS_PASSWORD: '<pw>' }));
    /* Dollars with a decimal point, because NAB's guide says so, while BPOINT
       three files away takes the same money in cents. That difference is the
       reason there is an adapter per gateway rather than one with flags. */
    ok('NAB is sent DOLLARS, where BPOINT is sent cents', fpCall?.body?.EPS_AMOUNT === '107.95' && plan.formFields?.EPS_AMOUNT === '107.95');
    ok('The transaction password reaches NAB and never the browser',
      !JSON.stringify(nabReq.body).includes('nab-txn-password'));
    ok('The form carries NAB\'s documented hidden fields',
      plan.formFields?.EPS_MERCHANT === 'ABC0010'
      && plan.formFields?.EPS_REFERENCEID === nabRef
      && plan.formFields?.EPS_TXNTYPE === 'PAYMENT'
      && /^\d{14}$/.test(String(plan.formFields?.EPS_TIMESTAMP || ''))
      && !!plan.formFields?.EPS_FINGERPRINT,
      JSON.stringify(plan.formFields || {}));
    /* The council code is in the result URL, not left to a header. NAB sends no
       council header, and deriving the tenant from a Host header would be a
       council code whoever posts to the endpoint gets to choose. */
    ok('The result URL names the council and this one payment',
      plan.formFields?.EPS_RESULTURL === `${BASE}/api/payments/nab-result/DEMO/${nabRef}`, plan.formFields?.EPS_RESULTURL);
    ok('…and nothing in the plan is a URL of ours that accepts a card',
      !JSON.stringify(plan).includes('/complete'));

    /* The guard that stops a front end quietly undoing the reason this gateway
       was chosen. NAB's own guide forbids card numbers reaching the merchant's
       server, so a card offered here is refused rather than forwarded. */
    const nabCard = await req('POST', `/api/payments/requests/${nabRef}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    ok('A card posted to OUR server for NAB is refused, not forwarded',
      nabCard.status >= 400 && /bank's own form|directly/i.test(nabCard.text || ''), nabCard.text?.slice(0, 140));

    // ---- the result coming back -------------------------------------------
    async function nabResult(council, reference, fields, extraHeaders = {}) {
      const r = await fetch(`${BASE}/api/payments/nab-result/${council}/${reference}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders },
        body: new URLSearchParams(fields).toString(),
      });
      return { status: r.status, headers: r.headers, text: await r.text() };
    }
    const approvedResult = await nabResult('DEMO', nabRef, {
      refid: nabRef, rescode: '08', restext: 'Honour with ID', txnid: '100036', authid: '151678', settdate: '20261021',
    });
    ok('NAB\'s result is accepted and shows the resident a page, not JSON',
      approvedResult.status === 200 && /<!doctype html/i.test(approvedResult.text), `status ${approvedResult.status}`);
    ok('…saying the payment went through', /went through/i.test(approvedResult.text), approvedResult.text.slice(0, 0) || '');
    ok('rescode 08 is read as APPROVED, as NAB\'s own guide states',
      (await db.query(`SELECT status, bank_trans_no FROM property.gateway_request WHERE reference=$1`, [nabRef])).rows[0]?.status === 'approved');
    ok('…and NAB\'s transaction id is kept, because a refund is keyed on it',
      (await db.query(`SELECT bank_trans_no FROM property.gateway_request WHERE reference=$1`, [nabRef])).rows[0]?.bank_trans_no === '100036');
    /* The page a bank proxies to a resident gets its own headers rather than
       relying on the global middleware, because it discusses somebody's money. */
    ok('The result page cannot be framed and cannot load anything',
      String(approvedResult.headers.get('x-frame-options')) === 'DENY'
      && /frame-ancestors 'none'/.test(String(approvedResult.headers.get('content-security-policy')))
      && /default-src 'none'/.test(String(approvedResult.headers.get('content-security-policy'))),
      String(approvedResult.headers.get('content-security-policy')));
    ok('…and is not cached or indexed', /no-store/.test(String(approvedResult.headers.get('cache-control'))) && /noindex/.test(String(approvedResult.headers.get('x-robots-tag'))));

    /* NAB does not sign its results, so a replay is a real scenario. The
       ledger's single-use claim is what makes it harmless. */
    const replay = await nabResult('DEMO', nabRef, { refid: nabRef, rescode: '08', txnid: '999999' });
    ok('A replayed result is answered and settles nothing a second time',
      replay.status === 200
      && (await db.query(`SELECT bank_trans_no FROM property.gateway_request WHERE reference=$1`, [nabRef])).rows[0]?.bank_trans_no === '100036');

    async function nabPay(amount, fields, council = 'DEMO') {
      const r = await req('POST', '/api/payments/requests', adminTok, { gateway: 'NABTRANSACT', purpose: 'rates', amount });
      const reference = r.body?.reference;
      const page = await nabResult(council, reference, { refid: reference, ...fields });
      const row = (await db.query(`SELECT status, response_code, response_text FROM property.gateway_request WHERE reference=$1`, [reference])).rows[0];
      return { reference, page, row };
    }
    const dec = await nabPay(31, { rescode: '51', restext: 'Insufficient Funds' });
    ok('rescode 51 is a decline, and the page says nothing was charged',
      dec.row?.status === 'declined' && /not completed/i.test(dec.page.text) && /Nothing has been charged/i.test(dec.page.text));
    const noCode = await nabPay(32, { restext: 'something happened' });
    /* The answer that must never read as a failure. A resident told "declined"
       for a payment the bank is still holding pays again. */
    ok('A result with no code at all is PENDING, not declined',
      noCode.row?.status === 'authorising' && noCode.row?.response_code === 'NO_RESULT');
    ok('…and the page tells the resident not to pay again',
      /still being processed/i.test(noCode.page.text) && /do not pay again/i.test(noCode.page.text));

    /* A result naming a different payment. Applying it would settle one
       resident's payment with another's approval. */
    const wrongRef = await nabPay(33, { refid: 'LG000000000000000000', rescode: '08', txnid: '1' });
    ok('A result whose refid names a DIFFERENT payment is refused',
      wrongRef.row?.status !== 'approved', wrongRef.row?.status);

    /* Identical wording for "no such payment" and "not valid", on purpose: a
       different message for each is how somebody works out which references are
       real. */
    const unknownRef = await nabResult('DEMO', 'LG111111111111111111', { rescode: '08' });
    const badShape = await nabResult('DEMO', 'not-a-reference', { rescode: '08' });
    const badCouncil = await nabResult('NOTACOUNCIL', nabRef, { rescode: '08' });
    ok('An unknown reference, a malformed one and an unknown council all give the same answer',
      unknownRef.status === 400 && badShape.status === 400 && badCouncil.status === 400
      && /not valid/i.test(unknownRef.text) && /not valid/i.test(badShape.text),
      `${unknownRef.status}/${badShape.status}/${badCouncil.status}`);
    ok('…and none of them names a resident, an amount or a council',
      !/payer@example|Ratepayer/i.test(unknownRef.text + badShape.text + badCouncil.text));

    /* The source pin. NAB signs nothing, so the only way to be sure a result
       came from the bank is to know where the bank posts from. Off by default
       because a wrong value here breaks every payment and only the council can
       find out NAB's ranges. */
    await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'live', isActive: true, resultAllowFrom: '198.51.100.7' });
    const pinned = await nabPay(34, { rescode: '08', txnid: '2' });
    ok('With a source pin set, a result from anywhere else is refused',
      pinned.page.status === 403 && pinned.row?.status !== 'approved',
      `status ${pinned.page.status}, ledger ${pinned.row?.status}`);
    ok('…and the refusal does not say the payment failed, because it did not', !/not completed/i.test(pinned.page.text));
    await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'live', isActive: true, resultAllowFrom: '127.0.0.1,::1' });
    const allowed = await nabPay(35, { rescode: '00', txnid: '3' });
    ok('With the right address on the list, the result is accepted', allowed.row?.status === 'approved', allowed.row?.status);
    await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'live', isActive: true, resultAllowFrom: '' });

    /* NAB's genfingerprint signals failure with a 200 and a body beginning
       "error =". A client checking only the status would put that string into
       the form's fingerprint field and the resident would be shown an opaque
       failure by the bank. */
    bank.nabFingerprintError = true;
    const fpFail = await req('POST', '/api/payments/requests', adminTok, { gateway: 'NABTRANSACT', purpose: 'rates', amount: 36 });
    ok('A "200 error =" from NAB is treated as a failure, not put into the form',
      fpFail.status >= 400 && /invalid merchant/i.test(fpFail.text || ''), fpFail.text?.slice(0, 160));
    bank.nabFingerprintError = false;

    /* The honest limit of this gateway. NAB Transact's Direct Post has no
       documented endpoint that answers a question about a past transaction, so
       the sweep says so instead of inventing an answer - and an invented "no
       record" would close requests the bank actually charged. */
    const nabStuck = await nabPay(37, {});
    await db.query(`UPDATE property.gateway_request SET status='authorising', authorised_at=now() - interval '10 minutes' WHERE reference=$1`, [nabStuck.reference]);
    const nabAsk = await req('POST', '/api/payments/reconcile-unanswered', adminTok, { olderThanSeconds: 60 });
    const nabFound = nabAsk.body?.results?.find((r) => r.reference === nabStuck.reference);
    ok('An unanswered NAB payment is reported as one the bank cannot be asked about',
      /cannot ask/i.test(nabFound?.outcome || '') && /NAB/i.test(nabFound?.detail || ''), `${nabFound?.outcome}: ${nabFound?.detail}`);
    ok('…and it is NOT silently closed as though nothing was charged',
      (await db.query(`SELECT status FROM property.gateway_request WHERE reference=$1`, [nabStuck.reference])).rows[0]?.status === 'authorising');

    /* NAB's guide requires a refund to resend the original card details, which
       we deliberately never had. The two requirements cannot both be met, and
       the resolution is not to keep a card number "just for refunds". */
    const nabNoPublic = await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'live', isActive: true, publicBaseUrl: '' });
    ok('Clearing the public address is accepted', nabNoPublic.status < 300);
    const noPublic = await req('POST', '/api/payments/requests', adminTok, { gateway: 'NABTRANSACT', purpose: 'rates', amount: 38 });
    ok('Without the council\'s public address, NAB is refused with a message naming what to set',
      noPublic.status >= 400 && /public (web )?address/i.test(noPublic.text || ''), noPublic.text?.slice(0, 180));
    await req('POST', '/api/payments/gateways', adminTok, { id: nabId, name: 'NAB Transact', mode: 'simulator', isActive: false, publicBaseUrl: BASE });

    // =======================================================================
    section('12. A credential cannot be used by the wrong gateway');
    // =======================================================================
    /* The gateway's own code is bound into the encryption, so an envelope moved
       from one row to another fails to open. Without that, somebody with
       database access could present PayWay's credential as BPOINT's — or a
       restore could do it by accident — and the payment would be attempted at
       the wrong merchant facility. */
    bank.reset();
    const paywayEnvelope = (await db.query(`SELECT api_secret FROM property.payment_gateway WHERE upper(code::text)='PAYWAY'`)).rows[0]?.api_secret;
    await db.query(`UPDATE property.payment_gateway SET api_secret=$1 WHERE upper(code::text)='BPOINT'`, [paywayEnvelope]);
    const crossReq = await req('POST', '/api/payments/requests', adminTok, { gateway: 'BPOINT', purpose: 'counter', amount: 60 });
    const cross = await req('POST', `/api/payments/requests/${crossReq.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '123', expiryMonth: '02', expiryYear: '2029' });
    ok('A credential moved into another gateway\'s row is refused, not used', cross.status >= 400, `status ${cross.status}`);
    ok('…and nothing was sent to the bank with it', bank.of('/bpoint/txns').length === 0);
    ok('…and the attempt is recorded as never sent, so it is not chased as a lost payment',
      (await db.query(`SELECT status, response_code FROM property.gateway_request WHERE reference=$1`, [crossReq.body?.reference])).rows[0]?.status === 'failed');
    // Put it back so the simulator section below has a working gateway.
    await req('POST', '/api/payments/gateways', adminTok, { id: (await db.query(`SELECT id FROM property.payment_gateway WHERE upper(code::text)='BPOINT'`)).rows[0]?.id, name: 'BPOINT (CommBank)', mode: 'live', isActive: true, username: 'bpuser', merchantId: '5299999', secret: 'bp-password' });

    // =======================================================================
    section('13. Simulator mode reaches no bank at all');
    // =======================================================================
    bank.reset();
    const simId = (await db.query(`SELECT id FROM property.payment_gateway WHERE upper(code::text)='PAYWAY'`)).rows[0]?.id;
    await req('POST', '/api/payments/gateways', adminTok, { id: simId, name: 'PayWay (St George)', mode: 'simulator', isActive: true, isDefault: true });
    async function sim(amount, card = PAN, cvn = '847') {
      const r = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount });
      return (await req('POST', `/api/payments/requests/${r.body?.reference}/complete`, adminTok,
        { cardNumber: card, cvn, expiryMonth: '02', expiryYear: '2029' })).body;
    }
    const simOk = await sim(30);
    ok('The simulator approves and says it is a simulator', simOk?.approved === true && simOk?.mode === 'simulator');
    /* A capture plan in simulator mode must NOT hand back the bank's script.
       Loading the real payway.js against a gateway that is not going to use the
       token means a resident typing a real card into something that does
       nothing with it. */
    const simPlan = (await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 31 })).body?.plan;
    ok('A simulator capture plan does not load the bank\'s card frame', !simPlan?.scriptUrl && !simPlan?.publishableKey);
    ok('…and says so on the page the resident sees', /test mode/i.test(simPlan?.notice || ''), simPlan?.notice);
    /* Each asserts the RESPONSE CODE, not merely that it was not approved.
       The first version of this check used a test card that does not pass its own
       checksum, so it was refused as "invalid card number" and never reached the
       decline trigger at all - the assertion passed for the wrong reason, which
       is worse than failing, because it reports a path as covered that nothing
       has ever run. */
    const declined0008 = await sim(32, '4987654321070008');
    ok('A card ending 0008 declines on demand, with the bank\'s own code',
      declined0008?.approved === false && declined0008?.responseCode === '51',
      `${declined0008?.responseCode}: ${declined0008?.responseText}`);
    const declinedCvn = await sim(33, PAN, '000');
    ok('CVN 000 declines on demand, as a CVN failure', declinedCvn?.responseCode === '55', declinedCvn?.responseText);
    const declined51 = await sim(10.51);
    ok('An amount ending .51 declines on demand, as "do not honour"', declined51?.responseCode === '05', declined51?.responseText);
    /* The pending trigger exists because "the bank has not decided" is the one
       outcome a council cannot produce on demand at a real gateway, and the one
       whose handling matters most. */
    /* A CARD, not an amount. The first version of this trigger was "any amount
       whose cents are 77", and the release gate failed on a venue-hire journey
       three suites away whose fee happened to end in 77: a resident who had been
       able to pay their hall hire could not, and the message said the bank had
       not decided. A magic value in a simulator every other suite shares
       silently reclassifies some of their amounts. Both forms are asserted so
       the narrow one cannot quietly go back to being broad. */
    const simPend = await sim(30.5, '4987654321030077');
    ok('A card ending 0077 produces the PENDING outcome, so it can be rehearsed',
      simPend?.approved === false && simPend?.pending === true, simPend?.responseText);
    ok('…and so does one exact, implausible amount, for the surfaces that take no card',
      (await sim(1.77))?.pending === true);
    ok('…but an ordinary fee that merely ENDS in 77 is paid, not held',
      (await sim(10.77))?.approved === true, 'the trigger used to be any amount ending 77');
    ok('NOTHING at all reached the bank in simulator mode', bank.seen.length === 0, `${bank.seen.length} call(s)`);

    // =======================================================================
    section('14. The five existing card screens still work');
    // =======================================================================
    /* Non-regression. Rates, permits, venue hire, planning and the counter all
       call authoriseCard with a card, and that path was rewired underneath them.
       Rates is exercised end to end here because it is the one with the most
       ledger behind it; the others share the identical call. */
    /* Exercised through the RESIDENT path, which is the one that matters most
       and the one the embedded payment page will stand on next. It is also the
       only one of the five reachable without building a booking or a permit
       first, and all five make the identical authoriseCard call. */
    /* Registered FIRST, then made the ratepayer.
       The order matters and is not obvious: registering creates (or links) the
       customer record the portal account speaks for, so an ownership row written
       against a customer chosen beforehand belongs to somebody else. Read the
       account's own customer_id and give THAT customer the property. */
    const asmt = (await db.query(
      `SELECT id, balance, property_id FROM property.rate_assessment
        WHERE balance > 0 AND property_id IS NOT NULL ORDER BY balance DESC LIMIT 1`)).rows[0];
    const reg = await req('POST', '/api/portal/register', null,
      { email: 'payer@example.com', password: 'tin-roof-lorikeet-7', firstName: 'Pat', lastName: 'Payer' });
    const residentTok = reg.body?.token;
    if (!residentTok) console.log('      (registration said: ' + String(reg.text).slice(0, 200) + ')');
    const residentCust = (await db.query(
      `SELECT customer_id FROM property.portal_account WHERE lower(email)=lower($1)`, ['payer@example.com'])).rows[0]?.customer_id;
    if (asmt && residentCust) {
      await db.query(
        `INSERT INTO property.property_role (property_id, customer_id, role, is_current)
         VALUES ($1,$2,'owner',true)`, [asmt.property_id, residentCust]);
    }
    ok('A ratepayer can sign in to the resident app', !!residentTok);
    if (asmt && residentTok) {
      const before = (await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n;
      const ratePay = await req('POST', '/api/portal/rates-payments', residentTok, {
        assessmentId: asmt.id, amount: 25, cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029', cardHolder: 'A Ratepayer',
      });
      ok('A ratepayer can still pay their rates by card', ratePay.status < 300, `status ${ratePay.status} ${ratePay.text?.slice(0, 160)}`);
      ok('…and now leaves a ledger row behind it, which it never used to',
        (await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n > before);
      ok('…recording only the brand and the last four digits',
        (await db.query(`SELECT card_last4 FROM property.gateway_request ORDER BY created_at DESC LIMIT 1`)).rows[0]?.card_last4 === '0004');
      const rr = (await db.query(`SELECT card_last4, tender_type, channel FROM property.rate_receipt ORDER BY created_at DESC LIMIT 1`)).rows[0];
      ok('…and the rates receipt is written exactly as it was before',
        rr?.tender_type === 'card' && rr?.card_last4 === '0004' && rr?.channel === 'portal',
        `${rr?.tender_type}/${rr?.channel}/${rr?.card_last4}`);
      /* The resident app still cannot see a staff screen or a gateway credential,
         which is the rule this delivery must not have loosened while adding a
         payment surface. */
      ok('A resident token still cannot read the council\'s gateway settings',
        (await req('GET', '/api/payments/gateways', residentTok)).status >= 400,
        `status ${(await req('GET', '/api/payments/gateways', residentTok)).status}`);
      ok('A resident token cannot open a staff payment request either',
        (await req('POST', '/api/payments/requests', residentTok, { gateway: 'PAYWAY', amount: 1, purpose: 'counter' })).status >= 400);
    }
    /* A card that fails its own checksum has not been declined by anybody. It
       must not reach a bank and must not leave a row in a ledger of attempts. */
    bank.reset();
    const ledgerBefore = (await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n;
    const bad = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 44 });
    const badDone = await req('POST', `/api/payments/requests/${bad.body?.reference}/complete`, adminTok,
      { cardNumber: '4111111111111112', cvn: '847', expiryMonth: '02', expiryYear: '2029' });
    ok('A card that fails its checksum is refused without troubling the bank',
      (badDone.body?.approved === false || badDone.status >= 400) && bank.seen.length === 0,
      `${bank.seen.length} call(s) to the bank`);
    ok('…and leaves no row in a ledger of attempts, because nothing was attempted',
      (await db.query(`SELECT count(*)::int AS n FROM property.gateway_request`)).rows[0].n === ledgerBefore + 1,
      'one row for the request itself, none for a second attempt');

    // =======================================================================
    section('15. The ledger refuses what it cannot account for');
    // =======================================================================
    const zero = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 0 });
    ok('A payment request for nothing is refused', zero.status >= 400, `status ${zero.status}`);
    const neg = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: -50 });
    ok('A negative payment request is refused, rather than becoming a refund', neg.status >= 400, `status ${neg.status}`);
    ok('Completing a reference that does not exist is a 404, not a 500',
      (await req('POST', '/api/payments/requests/LG000000000000000000/complete', adminTok, { cardNumber: PAN })).status === 404);
    /* An expired request is dead. A payment form left open overnight must not
       charge yesterday's amount this morning. */
    const stale = await req('POST', '/api/payments/requests', adminTok, { gateway: 'PAYWAY', purpose: 'counter', amount: 70 });
    await db.query(`UPDATE property.gateway_request SET expires_at = now() - interval '1 minute' WHERE reference=$1`, [stale.body?.reference]);
    const staleDone = await req('POST', `/api/payments/requests/${stale.body?.reference}/complete`, adminTok,
      { cardNumber: PAN, cvn: '847', expiryMonth: '02', expiryYear: '2029' });
    ok('An expired payment request cannot be completed', staleDone.status >= 400 && /expired/i.test(staleDone.text || ''), staleDone.text?.slice(0, 120));
    const refs = (await db.query(`SELECT count(*)::int AS n, count(DISTINCT reference)::int AS d FROM property.gateway_request`)).rows[0];
    ok('Every request in the ledger has its own reference', refs.n === refs.d, `${refs.n} rows, ${refs.d} references`);

  } catch (e) {
    fail++;
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  }

  console.log(`\nPayment gateways: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
