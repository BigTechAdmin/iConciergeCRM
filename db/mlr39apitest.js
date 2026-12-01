#!/usr/bin/env node
/* =============================================================================
 * Build 39 through the running API: the Claude model list, the request
 * structure, Backups, and Bing Mail, EftSure and Credit Sense against a stand-in
 * for each provider on this machine (LGERP_BING_BASE, LGERP_EFTSURE_BASE and
 * LGERP_CREDITSENSE_BASE point the server at it; nothing leaves the machine).
 * ========================================================================== */
const { Pool } = require('pg');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_DB = 'lgerp_mlr39api', API_PORT = 5491, MOCK_PORT = 5492;
const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
const API = `http://127.0.0.1:${API_PORT}`, MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const ok = (n, c, d) => { if (c) { passed++; console.log(`  ✓  ${n}`); } else { failed++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };

/* ---- the stand-in providers ------------------------------------------------ */
const seen = [];
let creditSenseAsked = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' });
    const json = (o, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer test-key') return json({ error: 'no' }, 401);
    const u = new URL(req.url, MOCK);
    if (u.pathname === '/apiv2/jsonrpc') {
      const r = JSON.parse(body || '{}');
      if (r.method === 'addr_check') return json({ jsonrpc: '2.0', id: 1, result: { status: 'matched', nation: 'AUS', address: r.params.address } });
      if (r.method === 'recent_uploads') return json({ jsonrpc: '2.0', id: 1, result: [{ epid: 'EP1', uploaded: 1700000000, uploaded_s: 'today', letters: [{ reference: 'R1', idx: 1 }] }] });
      if (r.method === 'get_letter_status') return json({ jsonrpc: '2.0', id: 1, result: { letters: r.params.refs.map((ref) => ({ ref, status: 'Lodged', transport: 'POST', received_ts: 1700000000 })) } });
      return json({ jsonrpc: '2.0', id: 1, error: { message: 'unknown method' } });
    }
    if (u.pathname === '/apiv2/returnedmail.json') return json([{ customer_reference: 'NOTICE-39', epid: 'EP1', idx: 1, dbid: 501, reason: 'Left address', returned_posix: 1700000000 }]);
    if (u.pathname === '/apiv2/failovers.json') return json([{ customer_reference: 'NOTICE-40', epid: 'EP2', idx: 1, dbid: 502, failover_reason: 'mailbox unavailable', failover_posix_ts: 1700000000, transport: ['EMAIL', 'POST'] }]);
    if (u.pathname.startsWith('/publicinterface/get_session_id')) return json({ session_id: 'SESSION39' });
    if (u.pathname.startsWith('/direct_upload/SESSION39/')) { res.writeHead(201); return res.end(); }
    if (u.pathname.startsWith('/publicinterface/end_session')) return json({ status: 'ok', files: ['mailing.json', 'letter.pdf'] });
    if (u.pathname === '/eft/verify') return json({ status: 'verified', reference: 'EFT-1', message: 'Account matches the ABN' });
    if (u.pathname === '/cs/quicklink') return json({ status: 'pending', applicationId: 'APP-7', quickLinkUrl: 'https://example.creditsense.com.au/l/APP-7' });
    if (u.pathname === '/cs/result/APP-7') { creditSenseAsked++; return json({ status: 'verified' }); }
    if (u.pathname === '/' || u.pathname === '') return json({ ok: true });
    json({ error: 'not found' }, 404);
  });
});

async function call(method, p, body, tok) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}

let apiProc, admin, db;
(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  await new Promise((r) => mock.listen(MOCK_PORT, r));
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp39-'));
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO',
    TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]), JOB_WORKER: 'false', SIEM_FORWARD: 'false', SFTP_DISPATCH: 'false', FIELD_SERVICE_AUTO: 'false', AGENCY_DISPATCH: 'false',
    LGERP_BING_BASE: MOCK, LGERP_EFTSURE_BASE: MOCK, LGERP_CREDITSENSE_BASE: MOCK, BACKUP_DIR: backupDir }, stdio: 'ignore' });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(API + '/health')).ok) break; } catch {} await sleep(500); }
  let login = await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
  const tok = login.body.token;
  ok('signed in', !!tok, JSON.stringify(login.body).slice(0, 120));
  db = new Pool({ connectionString: testUrl.toString() });
  const G = (p) => call('GET', p, null, tok), P = (p, b) => call('POST', p, b, tok), PA = (p, b) => call('PATCH', p, b, tok);

  console.log('\nClaude models and the request structure');
  const models = await G('/api/sr/ai/models');
  ok('GET /api/sr/ai/models lists Claude Haiku 5.5', models.status === 200 && JSON.stringify(models.body).includes('claude-haiku-5-5'), JSON.stringify(models.body).slice(0, 160));
  const st = await G('/api/sr/structure');
  /* Build 48 (Changes v12): the structure is the Org Structure in People & Payroll, not a choice. */
  ok('GET /api/sr/structure names the Org Structure and its levels', st.status === 200 && !!st.body.structureId && (st.body.levels || []).length === 4, JSON.stringify(st.body).slice(0, 160));
  const sid = (st.body.structures || [])[0]?.id || null;
  const saved = await P('/api/sr/structure', { structureId: sid });
  ok('POST /api/sr/structure saves the chosen structure', saved.status < 300, JSON.stringify(saved.body).slice(0, 160));
  if (sid) {
    const n = (await db.query(`SELECT count(*)::int AS n FROM property.sr_org_unit WHERE org_unit_id IS NOT NULL AND is_active`)).rows[0].n;
    ok('…and the request divisions, departments, sections and teams follow it', n > 0, String(n));
  }

  console.log('\nBackups');
  const b0 = await G('/api/ops/backups');
  ok('GET /api/ops/backups says which database it backs up', b0.status === 200 && /database/.test(b0.body.database || ''), JSON.stringify(b0.body).slice(0, 160));
  const b1 = await P('/api/ops/backups/run', {});
  ok('POST /api/ops/backups/run starts a backup', b1.status < 300 && b1.body.started === true, JSON.stringify(b1.body).slice(0, 160));
  let done = null; for (let i = 0; i < 60 && !done; i++) { await sleep(1000); const s = await G('/api/ops/backups'); if (!s.body.running && s.body.last) done = s.body.last; }
  ok('…and it finishes and is recorded', !!done && done.ok === true, JSON.stringify(done).slice(0, 200));

  console.log('\nBing Mail');
  const v0 = await G('/api/integrations/vendor/bingmail');
  ok('GET /api/integrations/vendor/bingmail never shows a key', v0.status === 200 && v0.body.hasKey === false && !('apiKey' in v0.body));
  const refuse = await PA('/api/integrations/vendor/bingmail', { enabled: true });
  ok('switching it on without a key is refused', refuse.status === 400);
  const badHost = await PA('/api/integrations/vendor/eftsure', { apiBase: 'https://intranet.council.local' });
  ok('an address off the provider\'s own domain is refused', badHost.status === 400 && /own domain/.test(JSON.stringify(badHost.body)));
  const v1 = await PA('/api/integrations/vendor/bingmail', { account: 'TES00584', apiKey: 'test-key', useForNotices: true, enabled: true });
  ok('PATCH /api/integrations/vendor/bingmail saves the account and seals the key', v1.status === 200 && v1.body.hasKey === true && v1.body.enabled === true, JSON.stringify(v1.body).slice(0, 160));
  const raw = (await db.query(`SELECT api_key FROM property.vendor_integration WHERE code='bingmail'`)).rows[0].api_key;
  ok('…and the stored key is not the key', !!raw && raw !== 'test-key');
  const t = await P('/api/integrations/vendor/bingmail/test', {});
  ok('POST /api/integrations/vendor/bingmail/test connects (recent_uploads)', t.body.ok === true, JSON.stringify(t.body));
  const ac = await P('/api/integrations/bing/address-check', { address: ['Mr A Sample', '1 Sample St', 'SUBURB NSW 2000'] });
  ok('POST /api/integrations/bing/address-check: EasyPost Address Check', ac.body.status === 'matched', JSON.stringify(ac.body));
  const ls = await P('/api/integrations/bing/letter-status', { refs: ['R1', 'R2'] });
  ok('POST /api/integrations/bing/letter-status: JSON Mailing Queries', Array.isArray(ls.body) && ls.body.length === 2 && ls.body[0].status === 'Lodged', JSON.stringify(ls.body).slice(0, 160));
  const up = await G('/api/integrations/bing/uploads');
  ok('GET /api/integrations/bing/uploads: recent uploads', Array.isArray(up.body) && up.body[0]?.epid === 'EP1');
  const ret = await P('/api/integrations/bing/fetch/returned', {});
  ok('POST /api/integrations/bing/fetch/returned brings in and clears the Returned Mail Listing', ret.body.new === 1 && seen.some((s) => /returnedmail\.json\?_method=PUT&account=TES00584&reset=true/.test(s.url)), JSON.stringify(ret.body));
  const again = await P('/api/integrations/bing/fetch/returned', {});
  ok('…and the same record twice is kept once', again.body.new === 0);
  const fo = await P('/api/integrations/bing/fetch/failover', {});
  ok('POST /api/integrations/bing/fetch/failover brings in the Failover Listing', fo.body.new === 1, JSON.stringify(fo.body));
  const ev = await G('/api/integrations/bing/events');
  ok('GET /api/integrations/bing/events lists both', Array.isArray(ev.body) && ev.body.length === 2);
  const pdf = Buffer.from('%PDF-1.4\n%test\n').toString('base64');
  const u1 = await P('/api/integrations/bing/upload', { title: 'Test mailing', files: [{ name: 'letter.pdf', contentBase64: pdf }] });
  ok('POST /api/integrations/bing/upload: EasyPost Direct Upload, session, PUT and end', u1.body.epid === 'SESSION39' && seen.some((s) => s.method === 'PUT' && /direct_upload\/SESSION39\/mailing\.json/.test(s.url)) && seen.some((s) => /end_session/.test(s.url)), JSON.stringify(u1.body).slice(0, 160));
  ok('every Bing call carried the key as a bearer token', seen.filter((s) => !s.url.startsWith('/eft') && !s.url.startsWith('/cs')).every((s) => s.auth === 'Bearer test-key'));

  console.log('\nEftSure and Credit Sense');
  const cred = (await db.query(`SELECT id FROM property.ap_creditor ORDER BY creditor_number LIMIT 1`)).rows[0];
  await db.query(`UPDATE property.ap_creditor SET payment_method='eft', bank_bsb='062-000', bank_account='12345678', bank_account_name='Probe Pty Ltd' WHERE id=$1`, [cred.id]);
  const c0 = await G(`/api/integrations/bank/supplier/${cred.id}`);
  ok('GET /api/integrations/bank/supplier/:id: not verified to start with', c0.status === 200 && c0.body.verified === false && c0.body.hasDetails === true, JSON.stringify(c0.body).slice(0, 160));
  await PA('/api/integrations/vendor/eftsure', { apiBase: 'https://api.eftsure.com.au', verifyPath: '/eft/verify', apiKey: 'test-key', enabled: true });
  const e1 = await P(`/api/integrations/bank/supplier/${cred.id}/verify`, { provider: 'eftsure' });
  ok('POST /api/integrations/bank/supplier/:id/verify with EftSure verifies the current details', e1.body.verified === true && e1.body.verifiedBy === 'eftsure', JSON.stringify(e1.body).slice(0, 200));
  const row = (await db.query(`SELECT account_last4, bsb FROM property.bank_verification WHERE subject_id=$1`, [cred.id])).rows[0];
  ok('…and only the last four digits of the account are kept', row.account_last4 === '5678');
  const pr = await G('/api/ap/payment-run/preview?asAt=2099-12-31');
  ok('the payment run preview carries bankVerified for EFT suppliers', pr.status === 200 && pr.body.creditors.every((c) => c.paymentMethod !== 'eft' || typeof c.bankVerified === 'boolean'));
  await db.query(`UPDATE property.ap_creditor SET bank_account='12345679' WHERE id=$1`, [cred.id]);
  const c1 = await G(`/api/integrations/bank/supplier/${cred.id}`);
  ok('a changed account number reads as not verified', c1.body.verified === false);
  const m1 = await P(`/api/integrations/bank/supplier/${cred.id}/manual`, { note: 'Rang the supplier on the number on file' });
  ok('POST /api/integrations/bank/supplier/:id/manual records an officer\'s confirmation', m1.body.verified === true && m1.body.verifiedBy === 'manual');
  await PA('/api/integrations/vendor/creditsense', { apiBase: 'https://api.creditsense.com.au', verifyPath: '/cs/quicklink', resultPath: '/cs/result/{reference}', apiKey: 'test-key', enabled: true });
  await db.query(`UPDATE property.ap_creditor SET bank_account='22223333' WHERE id=$1`, [cred.id]);
  const cs = await P(`/api/integrations/bank/supplier/${cred.id}/verify`, { provider: 'creditsense' });
  const pending = (cs.body.checks || []).find((c) => c.status === 'pending');
  ok('Credit Sense starts a check, pending, with the link for the account holder', !!pending && /APP-7/.test(pending.linkUrl || ''), JSON.stringify(cs.body).slice(0, 200));
  const rf = await P(`/api/integrations/bank/checks/${pending?.id}/refresh`, {});
  ok('POST /api/integrations/bank/checks/:id/refresh reads the result', rf.body.verified === true && creditSenseAsked === 1, JSON.stringify(rf.body).slice(0, 200));
  const t2 = await P('/api/integrations/vendor/creditsense/test', {});
  ok('POST /api/integrations/vendor/creditsense/test reaches the provider', t2.body.ok === true, JSON.stringify(t2.body));

  console.log(`\n${passed} passed, ${failed} failed`);
  await finish(failed ? 1 : 0);
})().catch(async (e) => { console.error(e); failed++; await finish(1); });

async function finish(code) {
  try { apiProc?.kill(); } catch {}
  try { mock.close(); } catch {}
  try { await db?.end(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end(); } catch {}
  process.exit(code);
}
