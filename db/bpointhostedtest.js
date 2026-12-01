/* =============================================================================
 * bpointhostedtest.js: the card entered on BPOINT's own payment page (BR-14).
 *
 * The council's server must never hold a card. With the BPOINT payment page,
 * the card is typed on the bank's page; LGERP asks BPOINT for an AuthKey,
 * shows the page, and then asks BPOINT, server to server, what happened to the
 * ResultKey the browser comes back with. This suite stands up a server that
 * speaks BPOINT's three-party AuthKey format and drives a permit fee through
 * it, the way every staff and resident pay screen does: the same route twice,
 * once to open the bank's page and once to post the receipt.
 *
 * Like db/gatewaytest.js it cannot prove BPOINT's sandbox agrees, which needs
 * the council's own test merchant before go-live. It proves what is wrong
 * before that: the fields, the checks on the answer, the single use of an
 * approval, and that no card ever reaches LGERP.
 *
 * Routes this suite names:
 *   GET  /api/payments/card-entry
 *   GET  /api/portal/card-entry
 *   GET  /api/payments/bpoint-result/:council/:reference
 *   GET  /api/payments/hosted-sim/:council/:reference
 *   POST /api/payments/hosted-sim/:council/:reference
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_bpointhostedtest';
const PORT = 4250, BANK_PORT = 4251;
const BASE = `http://127.0.0.1:${PORT}`;
const BANK = `http://127.0.0.1:${BANK_PORT}`;
const PUBLIC = 'https://lgerp.example.test';
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-bpointhosted-keyring-${process.pid}.json`);
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

/* ---- A bank that speaks BPOINT's AuthKey flow, and counts --------------- */
const bank = { seen: [], keys: new Map(), results: new Map(), n: 0 };
const EXPECT_AUTH = 'Basic ' + Buffer.from('bpuser|5299999:bp-password').toString('base64');
function startBank() {
  return http.createServer((rq, res) => {
    let raw = ''; rq.on('data', (c) => (raw += c));
    rq.on('end', () => {
      const u = new URL(rq.url, BANK); let body = null; try { body = raw ? JSON.parse(raw) : null; } catch {}
      bank.seen.push({ method: rq.method, path: u.pathname, auth: rq.headers.authorization, body, raw });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (rq.headers.authorization !== EXPECT_AUTH) return json(401, { APIResponse: { ResponseCode: 1, ResponseText: 'Invalid credentials' } });
      if (rq.method === 'POST' && u.pathname === '/bpoint/txns/processtxnauthkey') {
        const key = `AK${(++bank.n).toString().padStart(6, '0')}abcdefgh`;
        bank.keys.set(key, body);
        return json(200, { APIResponse: { ResponseCode: 0, ResponseText: 'Success' }, AuthKey: key });
      }
      const m = u.pathname.match(/^\/bpoint\/txns\/withauthkey\/(.+)$/);
      if (rq.method === 'GET' && m) {
        const r = bank.results.get(decodeURIComponent(m[1]));
        if (!r) return json(404, { APIResponse: { ResponseCode: 1, ResponseText: 'Not found' } });
        return json(200, { APIResponse: { ResponseCode: 0, ResponseText: 'Success' }, TxnResp: r });
      }
      if (rq.method === 'POST' && u.pathname === '/bpoint/txns' && body?.TxnReq?.Action === 'refund') {
        return json(200, { APIResponse: { ResponseCode: 0 }, TxnResp: { ResponseCode: '0', ResponseText: 'Approved', ReceiptNumber: 'RF1', TxnNumber: '990001', Amount: body.TxnReq.Amount } });
      }
      return json(404, { APIResponse: { ResponseCode: 1, ResponseText: 'No route' } });
    });
  }).listen(BANK_PORT, '127.0.0.1');
}
/** The cardholder at the bank's page: the bank records an outcome for the AuthKey. */
function cardholderPays(authKey, { approve = true, forgeFrom = null } = {}) {
  const data = bank.keys.get(forgeFrom || authKey)?.ProcessTxnData || {};
  const resultKey = `RK${authKey}`;
  bank.results.set(resultKey, {
    Action: 'payment', Amount: data.Amount, Crn1: data.Crn1, MerchantReference: data.MerchantReference,
    ResponseCode: approve ? '0' : '05', ResponseText: approve ? 'Approved' : 'Do Not Honour',
    ReceiptNumber: approve ? `BP${bank.n}` : null, TxnNumber: approve ? String(800000 + bank.n) : null, AuthoriseId: approve ? 'A1' : null,
    CardType: 'VC', CardDetails: { MaskedCardNumber: '411111...1111', CardHolderName: 'A RESIDENT' },
  });
  return resultKey;
}
const keyFrom = (pageUrl) => decodeURIComponent(String(pageUrl).split('/').pop());

let apiProc = null, bankServer = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (bankServer) bankServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP BPOINT payment page self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  bankServer = startBank();

  try {
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!tok);
    const P = (p, b) => api('POST', p, b, tok);
    const G = (p) => api('GET', p, null, tok);

    section('1. The catalogue');
    const cat = (await G('/api/payments/gateways/catalogue')).body || [];
    const bh = cat.find((d) => d.code === 'BPOINT_HOSTED');
    ok('BPOINT\'s payment page is offered, with the card on the bank\'s page', bh?.capture === 'hosted-page' && /SAQ A/.test(bh.pciScope || ''));
    ok('…listed with the narrowest scopes, before NAB Transact and server-post BPOINT', cat.findIndex((d) => d.code === 'BPOINT_HOSTED') < cat.findIndex((d) => d.code === 'NABTRANSACT')
      && cat.findIndex((d) => d.code === 'BPOINT_HOSTED') < cat.findIndex((d) => d.code === 'BPOINT'));
    ok('…and it asks for the address BPOINT sends the browser back to', bh.credentials.some((c) => c.key === 'publicBaseUrl' && c.required));

    section('2. Configured, live, as the council\'s default');
    let r = await P('/api/payments/gateways', { code: 'BPOINT_HOSTED', name: 'BPOINT payment page', mode: 'live', isActive: true, isDefault: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`, publicBaseUrl: PUBLIC });
    ok('The gateway is saved', r.status < 300, msgOf(r));
    r = await G('/api/payments/card-entry');
    ok('Every staff screen is told the card goes on the bank\'s page', r.status === 200 && r.body.hosted === true && r.body.capture === 'hosted-page' && r.body.gatewayCode === 'BPOINT_HOSTED', JSON.stringify(r.body));
    const reg = await api('POST', '/api/portal/register', { email: 'hostedprobe@example.com', password: 'copper-kettle-marigold-4', firstName: 'Hana', lastName: 'Hosted' });
    const lg = await api('POST', '/api/portal/login', { email: 'hostedprobe@example.com', password: 'copper-kettle-marigold-4' });
    const resTok = lg.body?.token;
    ok('A resident signs in to the app', !!resTok, `${reg.status} ${msgOf(reg)} / ${lg.status} ${msgOf(lg)}`);
    const pr = await api('GET', '/api/portal/card-entry', null, resTok);
    ok('…and so is the resident app, from its own route', pr.status === 200 && pr.body?.hosted === true && pr.body?.capture === 'hosted-page', JSON.stringify(pr.body));
    ok('…which a resident who is not signed in cannot read', (await api('GET', '/api/portal/card-entry', null, null)).status === 401);
    ok('…and which carries no credential', !/bp-password|bpuser/.test(JSON.stringify(pr.body)));

    /* A permit with $75 outstanding, the way db/permittest.js makes one. */
    const types = (await G('/api/permits/types')).body || [];
    const foodType = types.find((t) => t.code === 'FOOD_BUSINESS') || types[0];
    async function permitOwing(fee) {
      const p = await P('/api/permits', { permitTypeId: foodType.id, applicantName: 'Hosted Eatery', location: '1 Card St', description: 'Cafe' });
      const id = p.body.id;
      await P(`/api/permits/${id}/review`, {}); await P(`/api/permits/${id}/approve`, {}); await P(`/api/permits/${id}/issue`, {});
      const fees = (await G(`/api/permits/${id}`)).body?.fees || [];
      for (const f of fees) await P(`/api/permits/fees/${f.id}/pay`, {});
      await P(`/api/permits/${id}/fees`, { description: 'Inspection fee', amount: fee });
      const fin = (await G(`/api/permits/${id}/finance`)).body;
      return { id, fin };
    }

    section('3. Opening the bank\'s page');
    const a = await permitOwing(75);
    ok('A permit has $75 outstanding', near(a.fin?.outstanding, 75), JSON.stringify(a.fin));
    r = await P(`/api/permits/${a.id}/pay`, { amount: 75, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' });
    ok('A card number sent to the council\'s server is refused', r.status === 400 && /bank's own page/.test(msgOf(r)), msgOf(r));
    r = await P(`/api/permits/${a.id}/pay`, { amount: 75, hosted: true });
    const plan = r.body?.checkout;
    ok('The pay route answers with the bank\'s page instead of a receipt', r.status === 409 && r.body?.code === 'HOSTED_CHECKOUT' && /^LG[0-9A-F]{18}$/.test(plan?.reference || ''), msgOf(r));
    ok('…on BPOINT\'s own address, for a single-use AuthKey', String(plan?.pageUrl).startsWith(`${BANK}/bpoint/txns/iframe/AK`));
    const sent = bank.keys.get(keyFrom(plan.pageUrl));
    const cents = Math.round(Number(a.fin.totalToCharge) * 100);
    ok('BPOINT was asked for exactly this payment: amount in cents, our reference, and where to send the browser back',
      sent?.ProcessTxnData?.Amount === cents && sent.ProcessTxnData.MerchantReference === plan.reference && sent.ProcessTxnData.Action === 'payment'
      && sent.RedirectionUrl === `${PUBLIC}/api/payments/bpoint-result/DEMO/${plan.reference}`, JSON.stringify(sent));
    ok('…and no card went anywhere: the AuthKey request carries none', !/CardNumber|4111/.test(JSON.stringify(sent)));
    ok('Nothing is receipted yet', near((await G(`/api/permits/${a.id}/finance`)).body?.outstanding, 75));
    r = await P(`/api/permits/${a.id}/pay`, { amount: 75, hostedReference: plan.reference });
    ok('Before the bank has finished, the payment says it is waiting, not declined', r.status === 409 && r.body?.code === 'HOSTED_PENDING');

    section('4. The bank\'s answer, fetched from the bank');
    const rk = cardholderPays(keyFrom(plan.pageUrl));
    let page = await fetch(`${BASE}/api/payments/bpoint-result/DEMO/${plan.reference}?ResultKey=${rk}&ResponseCode=0`);
    let html = await page.text();
    ok('BPOINT\'s return page says the payment was approved', page.status === 200 && /Payment approved/.test(html) && /BP\d/.test(html), html.slice(0, 200));
    ok('…after asking BPOINT itself, with the merchant credential', bank.seen.some((s) => s.method === 'GET' && s.path === `/bpoint/txns/withauthkey/${rk}` && s.auth === EXPECT_AUTH));
    ok('…and tells the frame it was opened from that it is finished, and nothing else', html.includes(`lgerpPayment:'finished',reference:"${plan.reference}"`) && !/1111|Approved'/.test(html.split('<script')[1] || ''));
    ok('…and may be framed by the apps, but not indexed or cached', page.headers.get('cache-control') === 'no-store' && /frame-ancestors/.test(page.headers.get('content-security-policy') || '') && !page.headers.get('x-frame-options'));
    r = await P(`/api/permits/${a.id}/pay`, { amount: 75, hostedReference: plan.reference });
    ok('The same pay route then posts the receipt', r.status < 300 && !!r.body?.councilReceipt && near(r.body.amount, 75), msgOf(r));
    ok('…and the permit is paid', near((await G(`/api/permits/${a.id}/finance`)).body?.outstanding, 0));
    const gr = (await tdb.query(`SELECT status, card_last4, bank_trans_no, consumed_at FROM property.gateway_request WHERE reference=$1`, [plan.reference])).rows[0];
    ok('The request records the bank\'s answer and the last four digits only', gr.status === 'approved' && gr.card_last4 === '1111' && !!gr.bank_trans_no && !!gr.consumed_at);
    r = await P(`/api/permits/${a.id}/pay`, { amount: 75, hostedReference: plan.reference });
    ok('One approval posts one receipt: using it again is refused', r.status === 400, msgOf(r));
    page = await fetch(`${BASE}/api/payments/bpoint-result/DEMO/${plan.reference}?ResultKey=${rk}`);
    ok('The bank\'s return page arriving twice charges nothing twice', page.status === 200 && bank.seen.filter((s) => s.path === '/bpoint/txns/processtxnauthkey').length === 1);

    section('5. What is refused');
    const b = await permitOwing(80);
    const pb = (await P(`/api/permits/${b.id}/pay`, { amount: 80, hosted: true })).body?.checkout;
    const c = await permitOwing(90);
    const pc = (await P(`/api/permits/${c.id}/pay`, { amount: 90, hosted: true })).body?.checkout;
    /* The ResultKey from payment C, brought back against payment B. */
    const forged = cardholderPays(keyFrom(pb.pageUrl), { forgeFrom: keyFrom(pc.pageUrl) });
    page = await fetch(`${BASE}/api/payments/bpoint-result/DEMO/${pb.reference}?ResultKey=${forged}`);
    html = await page.text();
    ok('A result for a different payment cannot settle this one', /could not confirm/.test(html) && (await tdb.query(`SELECT status FROM property.gateway_request WHERE reference=$1`, [pb.reference])).rows[0].status !== 'approved', html.slice(0, 160));
    r = await P(`/api/permits/${b.id}/pay`, { amount: 80, hostedReference: pc.reference });
    ok('A reference from another payment cannot post this one\'s receipt', r.status === 400 || r.status === 409, msgOf(r));
    const rkc = cardholderPays(keyFrom(pc.pageUrl), { approve: false });
    page = await fetch(`${BASE}/api/payments/bpoint-result/DEMO/${pc.reference}?ResultKey=${rkc}`);
    html = await page.text();
    ok('A declined card says so, and that nothing was charged', /not completed/.test(html) && /Do Not Honour/.test(html));
    r = await P(`/api/permits/${c.id}/pay`, { amount: 90, hostedReference: pc.reference });
    ok('…and the pay route reports the decline rather than a receipt', r.status === 400 && /Do Not Honour|declined/i.test(msgOf(r)), msgOf(r));
    const d = await permitOwing(60);
    const pd = (await P(`/api/permits/${d.id}/pay`, { amount: 60, hosted: true })).body?.checkout;
    await P(`/api/permits/${d.id}/fees`, { description: 'Another fee', amount: 15 });
    const rkd = cardholderPays(keyFrom(pd.pageUrl));
    await fetch(`${BASE}/api/payments/bpoint-result/DEMO/${pd.reference}?ResultKey=${rkd}`);
    r = await P(`/api/permits/${d.id}/pay`, { amount: 75, hostedReference: pd.reference });
    ok('If the amount owing changed while the card was on the bank\'s page, nothing is posted and the person is told what to do', r.status === 400 && /amount owing has changed/.test(msgOf(r)) && new RegExp(pd.reference).test(msgOf(r)));
    page = await fetch(`${BASE}/api/payments/bpoint-result/NOPE/${pd.reference}?ResultKey=x`);
    ok('A return page for a council that does not exist is refused', page.status === 400);
    page = await fetch(`${BASE}/api/payments/bpoint-result/DEMO/LG123?ResultKey=x`);
    ok('…and for a reference LGERP never issued', page.status === 400);

    section('6. Refunds go through BPOINT');
    const approvedTxn = (await tdb.query(`SELECT t.id, t.method, t.gateway_code FROM property.payment_transaction t JOIN property.gateway_request g ON g.bank_trans_no = t.bank_trans_no WHERE g.reference=$1 AND t.action='payment' LIMIT 1`, [plan.reference])).rows[0];
    ok('The permit receipt is a card payment through BPOINT\'s page, with the bank\'s transaction number', approvedTxn?.method === 'card' && approvedTxn.gateway_code === 'BPOINT_HOSTED', JSON.stringify(approvedTxn));
    r = await P(`/api/payments/transactions/${approvedTxn?.id}/refund`, { amount: 10, reason: 'Overpaid' });
    const refundCall = bank.seen.find((s) => s.path === '/bpoint/txns' && s.body?.TxnReq?.Action === 'refund');
    ok('A refund is sent to BPOINT against the original transaction, with no card', r.status < 300 && refundCall?.body?.TxnReq?.Amount === 1000 && !!refundCall.body.TxnReq.OriginalTxnNumber && !/CardNumber/.test(refundCall.raw), `${r.status} ${msgOf(r)}`);
    const rf = (await tdb.query(`SELECT bank_trans_no, original_trans_no FROM property.payment_transaction WHERE id=$1`, [r.body?.id])).rows[0];
    ok('…and the refund records BPOINT\'s own refund transaction', rf?.bank_trans_no === '990001' && !!rf.original_trans_no, JSON.stringify(rf));

    section('7. Rehearsing it with no bank');
    r = await P('/api/payments/gateways', { code: 'BPOINT_HOSTED', name: 'BPOINT payment page', mode: 'simulator', isActive: true, isDefault: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`, publicBaseUrl: PUBLIC });
    const e = await permitOwing(50);
    const pe = (await P(`/api/permits/${e.id}/pay`, { amount: 50, hosted: true })).body?.checkout;
    ok('In test mode the bank\'s page is played by LGERP itself', pe?.pageUrl === `/api/payments/hosted-sim/DEMO/${pe?.reference}`, pe?.pageUrl);
    page = await fetch(`${BASE}${pe.pageUrl}`);
    html = await page.text();
    ok('…and says in red that it is a test and takes no money', page.status === 200 && /TEST MODE: no money will be taken/.test(html) && /class="test"/.test(html));
    page = await fetch(`${BASE}${pe.pageUrl}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'cardNumber=4111111111111111&expiryMonth=12&expiryYear=34&cvn=123' });
    html = await page.text();
    ok('Paying on the test page approves it', /Payment approved/.test(html), html.slice(0, 160));
    r = await P(`/api/permits/${e.id}/pay`, { amount: 50, hostedReference: pe.reference });
    ok('…and the same pay route posts the receipt', r.status < 300 && !!r.body?.councilReceipt, msgOf(r));
    await P('/api/payments/gateways', { code: 'BPOINT_HOSTED', name: 'BPOINT payment page', mode: 'live', isActive: true, isDefault: true,
      username: 'bpuser', merchantId: '5299999', secret: 'bp-password', apiUrl: `${BANK}/bpoint`, publicBaseUrl: PUBLIC });
    const f = await permitOwing(40);
    const pf = (await P(`/api/permits/${f.id}/pay`, { amount: 40, hosted: true })).body?.checkout;
    page = await fetch(`${BASE}/api/payments/hosted-sim/DEMO/${pf.reference}`);
    ok('The test page does not exist for a live gateway', page.status === 400);

    section('8. No card anywhere in LGERP');
    const dump = (await tdb.query(`SELECT string_agg(row_to_json(g)::text, '') AS t FROM property.gateway_request g`)).rows[0].t || '';
    ok('No card number is stored in the payment requests', !/4111111111111111/.test(dump));
    ok('BPOINT was never sent a card by LGERP', !bank.seen.some((s) => /CardNumber/.test(s.raw || '')));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  BPOINT PAYMENT PAGE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
