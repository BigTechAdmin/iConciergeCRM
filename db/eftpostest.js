/* =============================================================================
 * LGERP EFTPOS through Linkly: self-test (BR-23).
 *
 * A stand-in for Linkly Cloud runs on 127.0.0.1 (pairing, tokens and the
 * session endpoints) and answers as Linkly does: approve, decline, a lost
 * POST recovered by polling the session (202 then 200), and a session Linkly
 * never received (404, nothing charged). It checks every call carries a
 * current bearer token and that the amount is in cents.
 *
 * Proves: the login password is never stored and the pairing secret is
 * sealed; nothing is receipted unless the bank approved it; an approval pays
 * exactly its amount, once; a lost connection is recovered rather than
 * guessed; no full card number is stored.
 *
 * Run:  node eftpostest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');

const TEST_DB = 'lgerp_eftpostest';
const PORT = 4311;
const SIM_PORT = 4391;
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

/* ---- The stand-in for Linkly Cloud -------------------------------------- */
const sim = { mode: 'approve', tokens: new Set(), sessions: new Map(), calls: [], badAuth: 0 };
const linkly = http.createServer((req, res) => {
  let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => {
    const body = data ? JSON.parse(data) : {};
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(obj == null ? '' : JSON.stringify(obj)); };
    sim.calls.push({ method: req.method, url: req.url, body });
    if (req.url === '/auth/pairing/cloudpos') { if (body.username === 'council' && body.password === 'cloud-pass' && body.pairCode === '123456') return send(200, { secret: 'pairing-secret-xyz' }); return send(401, { message: 'bad' }); }
    if (req.url === '/auth/tokens/cloudpos') { if (body.secret !== 'pairing-secret-xyz' || !body.posId || !body.posVendorId || body.posName !== 'LGERP') return send(401, {}); const t = 'tok-' + Math.random().toString(36).slice(2); sim.tokens.add(t); return send(200, { token: t, expirySeconds: 86400 }); }
    const m = req.url.match(/^\/rest\/([0-9a-f-]{36})\/(transaction|sendkey)/);
    if (!m) return send(404, {});
    if (!sim.tokens.has(String(req.headers.authorization || '').replace('Bearer ', ''))) { sim.badAuth++; return send(401, {}); }
    const [, sid, what] = m;
    const approved = (amt) => ({ ResponseType: 'transaction', Response: { Success: true, ResponseCode: '00', ResponseText: 'APPROVED', TxnRef: 'x', AmtPurchase: amt, Pan: '492000......1234', CardType: 'VISA', AuthCode: '123456', RRN: '000111222333', Stan: 42, PurchaseAnalysisData: { RFN: 'rfn-' + sid.slice(0, 8), REF: 'REF1' } } });
    if (what === 'transaction' && req.method === 'POST') {
      const amt = body.Request?.AmtPurchase;
      if (!Number.isInteger(amt)) return send(400, { message: 'amount must be cents' });
      if (sim.mode === 'approve') { sim.sessions.set(sid, approved(amt)); return send(200, approved(amt)); }
      if (sim.mode === 'decline') { const d = { ResponseType: 'transaction', Response: { Success: false, ResponseCode: '51', ResponseText: 'DECLINED', Pan: '492000......1234', CardType: 'VISA' } }; sim.sessions.set(sid, d); return send(200, d); }
      if (sim.mode === 'lost') { sim.sessions.set(sid, { pending: 2, final: approved(amt) }); return send(503, null); }
      if (sim.mode === 'never') return send(503, null);
    }
    if (what === 'transaction' && req.method === 'GET') {
      const s = sim.sessions.get(sid);
      if (!s) return send(404, null);
      if (s.pending > 0) { s.pending--; return send(202, null); }
      return send(200, s.final || s);
    }
    if (what === 'sendkey') return send(202, null);
    send(404, {});
  });
});

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { linkly.close(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP EFTPOS (Linkly) self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => linkly.listen(SIM_PORT, '127.0.0.1', r));
  const keyring = path.join(require('os').tmpdir(), `lgerp-eftpos-keyring-${process.pid}.json`);
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: keyring, LINKLY_RECOVERY_MS: '8000' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const login = async (u, p) => (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: u, password: p }) })).json())?.token;
  const gloria = await login('gloria', 'lgerp');
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
  const waitFor = async (id) => { for (let i = 0; i < 60; i++) { const r = await api('GET', `/api/eftpos/transactions/${id}`, null, gloria); if (r.body?.status && r.body.status !== 'sending') return r.body; await sleep(500); } return (await api('GET', `/api/eftpos/transactions/${id}`, null, gloria)).body; };
  try {
    section('1. Off by default, and pairing a PIN pad');
    let r = await api('GET', '/api/eftpos/settings', null, gloria);
    ok('EFTPOS through Linkly ships switched off', r.status === 200 && r.body.enabled === false, msgOf(r));
    r = await api('POST', '/api/eftpos/settings', { authBase: `http://127.0.0.1:${SIM_PORT}/auth`, restBase: `http://127.0.0.1:${SIM_PORT}/rest`, enabled: true }, gloria);
    ok('The Linkly endpoints are set and it is switched on', r.status === 200 && r.body.enabled === true, msgOf(r));
    r = await api('POST', '/api/eftpos/terminals/pair', { name: 'Front counter 1', username: 'council', password: 'wrong', pairCode: '123456' }, gloria);
    ok('A wrong Linkly password does not pair', r.status === 400 && /refused/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/eftpos/terminals/pair', { name: 'Front counter 1', username: 'council', password: 'cloud-pass', pairCode: '123456' }, gloria);
    const term = r.body?.id;
    ok('The PIN pad pairs with the login and the code it shows', r.status === 200 && r.body.paired === true, msgOf(r));
    const stored = await val(`SELECT secret FROM property.eftpos_terminal WHERE id=$1`, [term]);
    ok('The pairing secret is sealed, and the Linkly password is stored nowhere', !!stored && !stored.includes('pairing-secret-xyz') && !(await val(`SELECT count(*)::int FROM audit.audit_log WHERE coalesce(new_data::text,'') LIKE '%cloud-pass%' OR coalesce(new_data::text,'') LIKE '%pairing-secret-xyz%'`)));

    section('2. An approval, a decline, and the receipt');
    const asmt = await val(`SELECT id FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`);
    sim.mode = 'approve';
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 125.5 }, gloria);
    ok('The amount goes to the PIN pad and the screen gets a reference straight away', r.status === 200 && r.body.status === 'sending', msgOf(r));
    let tx = await waitFor(r.body.id);
    const post = sim.calls.find((c) => c.method === 'POST' && /transaction\?async=false/.test(c.url));
    ok('Linkly is sent the amount in cents, as a purchase, with a fresh session id', post && post.body.Request.AmtPurchase === 12550 && post.body.Request.TxnType === 'P' && /^[0-9a-f-]{36}$/.test(tx.sessionId));
    ok('The bank\'s approval is recorded with its references', tx.status === 'approved' && tx.authCode === '123456' && tx.rrn === '000111222333', JSON.stringify(tx));
    ok('Only a masked card number is kept', tx.panMasked === '....1234' && !(await val(`SELECT count(*)::int FROM property.eftpos_transaction WHERE pan_masked ~ '[0-9]{7,}'`)));
    r = await api('POST', '/api/cashier/split', { tenderType: 'eftpos', eftposTransactionId: tx.id, lines: [{ kind: 'rates', assessmentId: asmt, amount: 100 }] }, gloria);
    ok('A receipt for a different amount from the approval is refused', r.status === 400 && /not \$100.00|different amount/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/cashier/split', { tenderType: 'cash', eftposTransactionId: tx.id, lines: [{ kind: 'rates', assessmentId: asmt, amount: 125.5 }] }, gloria);
    ok('A PIN pad payment can only be receipted as EFTPOS', r.status === 400);
    r = await api('POST', '/api/cashier/split', { tenderType: 'eftpos', eftposTransactionId: tx.id, lines: [{ kind: 'rates', assessmentId: asmt, amount: 125.5 }] }, gloria);
    ok('The approved payment is receipted as EFTPOS, one line is enough, with the bank\'s references on the receipt', r.status === 200 && r.body.receipts.length === 1 && await val(`SELECT reference FROM property.rate_receipt WHERE receipt_number=$1`, [r.body.receipts[0].receiptNumber]) === `EFTPOS ${tx.txnRef} auth 123456 RRN 000111222333`, msgOf(r));
    r = await api('POST', '/api/cashier/split', { tenderType: 'eftpos', eftposTransactionId: tx.id, lines: [{ kind: 'rates', assessmentId: asmt, amount: 125.5 }] }, gloria);
    ok('The same approval cannot pay twice', r.status === 400 && /already been receipted/.test(msgOf(r)), msgOf(r));
    sim.mode = 'decline';
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 40 }, gloria);
    tx = await waitFor(r.body.id);
    ok('A decline is recorded as declined, with the bank\'s words', tx.status === 'declined' && tx.responseText === 'DECLINED');
    r = await api('POST', '/api/cashier/split', { tenderType: 'eftpos', eftposTransactionId: tx.id, lines: [{ kind: 'rates', assessmentId: asmt, amount: 40 }] }, gloria);
    ok('…and nothing can be receipted against it', r.status === 400 && /not been approved/.test(msgOf(r)));
    r = await api('POST', `/api/eftpos/transactions/${tx.id}/cancel`, null, gloria);
    ok('A finished payment cannot be cancelled at the PIN pad', r.status === 400 && /already declined/.test(msgOf(r)), msgOf(r));

    section('3. A lost connection is recovered, not guessed');
    sim.mode = 'lost';
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 18.2 }, gloria);
    tx = await waitFor(r.body.id);
    const gets = sim.calls.filter((c) => c.method === 'GET' && c.url.includes(tx.sessionId)).length;
    ok('When the post is lost, LGERP asks Linkly for that session until it has the answer (202, then 200)', tx.status === 'approved' && gets >= 3, `${tx.status} after ${gets} polls`);
    sim.mode = 'never';
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 9.99 }, gloria);
    tx = await waitFor(r.body.id);
    ok('A session Linkly never received is recorded as not charged, so it can be sent again', tx.status === 'failed' && /nothing was charged/.test(tx.lastError || ''), JSON.stringify(tx));
    ok('Every call to the PIN pad carried a current token', sim.badAuth === 0);

    section('4. Refunds and permissions');
    const appr = await val(`SELECT id FROM property.eftpos_transaction WHERE status='approved' AND txn_type='P' ORDER BY created_at LIMIT 1`);
    sim.mode = 'approve';
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 999, refundOf: appr }, gloria);
    ok('A refund cannot be more than the payment', r.status === 400 && /more than the payment/.test(msgOf(r)));
    r = await api('POST', '/api/eftpos/transactions', { terminalId: term, amount: 25.5, refundOf: appr }, gloria);
    tx = await waitFor(r.body.id);
    const rp = sim.calls.filter((c) => c.method === 'POST' && c.body?.Request?.TxnType === 'R').pop();
    ok('A refund goes to the PIN pad against the original payment\'s reference', tx.status === 'approved' && rp && rp.body.Request.PurchaseAnalysisData.RFN && rp.body.Request.PurchaseAnalysisData.RFN.startsWith('rfn-'), JSON.stringify(rp?.body?.Request || {}));
    const mk = async (u, n, perms) => { const role = (await api('POST', '/api/roles', { name: n, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: n, roleId: role, mustChangePassword: false }, gloria); return login(u, 'copper-kettle-marigold-4'); };
    const cashier = await mk('eft_cashier', 'Counter cashier', ['finance.view', 'finance.edit']);
    ok('A cashier cannot pair a PIN pad or change the settings', (await api('POST', '/api/eftpos/terminals/pair', { name: 'x', username: 'council', password: 'cloud-pass', pairCode: '123456' }, cashier)).status === 403 && (await api('POST', '/api/eftpos/settings', { enabled: false }, cashier)).status === 403);
    r = await api('GET', '/api/eftpos/transactions', null, gloria);
    ok('Every EFTPOS transaction is listed for the end of day, with who took it', r.status === 200 && r.body.length >= 5 && r.body.every((x) => x.terminal));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  EFTPOS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  try { await tdb.end(); } catch {}
  try { require('fs').unlinkSync(keyring); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
