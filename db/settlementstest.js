/* =============================================================================
 * settlementstest.js: BPAY and Australia Post settlement files, and Payble
 * payments by signed webhook (migration 0333; WP17.03, WP17.04, WP17.13).
 *
 * Routes this suite names:
 *   POST  /api/settlements/:channel/preview
 *   POST  /api/settlements/:channel/import
 *   GET   /api/settlements/files
 *   GET   /api/settlements/unmatched
 *   POST  /api/settlements/items/:id/apply
 *   GET   /api/settlements/payble
 *   PATCH /api/settlements/payble
 *   POST  /api/integration/payble/webhook
 *   GET   /api/integration/payble/balances/:ref
 *   POST  /api/integration/clients
 *   POST  /api/integration/token
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const { createHmac } = require('crypto');
const path = require('path');

const TEST_DB = 'lgerp_settlementstest';
const PORT = 4182;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}, raw = null) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: raw != null ? raw : body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/* One BPAY detail record in the common biller file layout. */
function bpay50({ crn, type = '05', ref, amountCents, date }) {
  const pad = (s, n) => String(s).padEnd(n, ' ').slice(0, n);
  const num = (s, n) => String(s).padStart(n, '0').slice(-n);
  return '50' + pad('1234567', 10) + pad(crn, 20) + type + pad(ref, 21) + pad('', 21) + '000' + num(amountCents, 12) + date + '120000' + date + pad('', 20);
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP payment settlements self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.ST_API_LOG ? ['ignore', require('fs').openSync(process.env.ST_API_LOG, 'w'), require('fs').openSync(process.env.ST_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const asmts = (await tdb.query(`SELECT id::text, assessment_number AS num FROM property.rate_assessment WHERE is_active ORDER BY assessment_number LIMIT 3`)).rows;
    const [A, B, C] = asmts;
    const bal = async (id) => Number(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [id]));
    const balA0 = await bal(A.id), balB0 = await bal(B.id);
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');

    // ---------------------------------------------------------------------
    section('1. A BPAY biller file (WP17.04)');
    const file1 = ['00' + ' '.repeat(40),
      bpay50({ crn: A.num, ref: 'BP000000000000000001', amountCents: 25000, date: today }),
      bpay50({ crn: B.num + '7', ref: 'BP000000000000000002', amountCents: 10050, date: today }),
      bpay50({ crn: 'NOSUCH999', ref: 'BP000000000000000003', amountCents: 4000, date: today }),
      '50BADLINE',
      '99' + ' '.repeat(10) + '000000003' + '000000000039050'].join('\n');
    const clerkRole = (await api('POST', '/api/roles', { name: 'ST rates reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'st_reader', password: 'copper-kettle-marigold-4', displayName: 'st_reader', roleId: clerkRole, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'st_reader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Loading a file needs the receipting permission', (await api('POST', '/api/settlements/bpay/import', { content: file1 }, reader)).status === 403);
    let r = await api('POST', '/api/settlements/bpay/preview', { content: file1, fileName: 'bpay-today.txt' }, gloria);
    ok('A preview reads the fixed-width file', r.status === 200 && /fixed width/.test(r.body?.format || '') && r.body?.items?.length === 3, msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    const items = r.body?.items || [];
    ok('…matches an assessment number', items[0]?.assessmentNumber === A.num && items[0]?.outcome === 'post');
    ok('…and a CRN that is the assessment number with a check digit', items[1]?.assessmentNumber === B.num && items[1]?.outcome === 'post', JSON.stringify(items[1]));
    ok('…says which payment matches nothing', items[2]?.outcome === 'unmatched');
    ok('…and lists the line it could not read, with why', (r.body?.errors || []).some((e) => e.line === 5));
    ok('…and nothing has posted', (await bal(A.id)) === balA0);
    r = await api('POST', '/api/settlements/bpay/import', { content: file1, fileName: 'bpay-today.txt' }, gloria);
    ok('Loaded: two posted, one kept as unmatched', r.status < 300 && r.body?.applied === 2 && r.body?.unmatched === 1 && r.body?.duplicates === 0, msgOf(r) || JSON.stringify(r.body));
    ok('…the balances move by exactly the payments', Math.abs((await bal(A.id)) - (balA0 - 250)) < 0.005 && Math.abs((await bal(B.id)) - (balB0 - 100.5)) < 0.005, `${await bal(A.id)} ${await bal(B.id)}`);
    ok('…posted as BPAY with the bank\'s reference', (await val(`SELECT count(*)::int FROM property.assessment_transaction WHERE assessment_id=$1 AND method='bpay' AND reference='BP000000000000000001'`, [A.id])) === 1);
    r = await api('POST', '/api/settlements/bpay/import', { content: file1 }, gloria);
    ok('The same file a second time is refused, posting nothing', r.status === 400 && /already|loaded on/.test(msgOf(r)) && Math.abs((await bal(A.id)) - (balA0 - 250)) < 0.005, msgOf(r));
    const file2 = [bpay50({ crn: A.num, ref: 'BP000000000000000001', amountCents: 25000, date: today }),
      bpay50({ crn: A.num, type: '25', ref: 'BP000000000000000009', amountCents: 25000, date: today })].join('\n');
    r = await api('POST', '/api/settlements/bpay/import', { content: file2, fileName: 'bpay-next.txt' }, gloria);
    ok('A payment repeated in a different file is recognised and not posted twice', r.status < 300 && r.body?.duplicates === 1, JSON.stringify(r.body));
    ok('A reversal is posted as the opposite of the payment', r.body?.applied === 1 && Math.abs((await bal(A.id)) - balA0) < 0.005, `${await bal(A.id)} vs ${balA0}`);

    // ---------------------------------------------------------------------
    section('2. Unmatched payments are kept, and applied by an officer');
    const um = (await api('GET', '/api/settlements/unmatched', null, gloria)).body || [];
    const u1 = um.find((x) => x.receiptRef === 'BP000000000000000003');
    ok('The unmatched payment is listed, with its reference and amount', !!u1 && u1.amount === 40 && u1.customerRef === 'NOSUCH999');
    ok('Applying it needs an assessment that exists', (await api('POST', `/api/settlements/items/${u1?.id}/apply`, { assessmentNumber: 'ZZZ' }, gloria)).status === 400);
    const balC0 = await bal(C.id);
    r = await api('POST', `/api/settlements/items/${u1?.id}/apply`, { assessmentNumber: C.num }, gloria);
    ok('An officer applies it to the right assessment', r.status < 300 && Math.abs((await bal(C.id)) - (balC0 - 40)) < 0.005, msgOf(r));
    ok('…and it leaves the unmatched list', !((await api('GET', '/api/settlements/unmatched', null, gloria)).body || []).some((x) => x.id === u1?.id));
    ok('…and cannot be applied twice', (await api('POST', `/api/settlements/items/${u1?.id}/apply`, { assessmentNumber: C.num }, gloria)).status === 400);
    const files = (await api('GET', '/api/settlements/files', null, gloria)).body || [];
    ok('Each file is listed with what it posted', files.some((f) => f.fileName === 'bpay-today.txt' && f.applied === 2 && f.unmatched === 1));

    // ---------------------------------------------------------------------
    section('3. An Australia Post Billpay file (WP17.04)');
    const csv = ['Receipt Number,Billpay Reference,Amount,Payment Date',
      `AP-77001,${C.num},$1,000.00,`.replace('$1,000.00', '"$1,000.00"') + today.slice(6, 8) + '/' + today.slice(4, 6) + '/' + today.slice(0, 4),
      `AP-77002,${A.num},55.10,${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}`,
      `AP-77003,${A.num},not money,${today}`].join('\n');
    r = await api('POST', '/api/settlements/auspost/preview', { content: csv }, gloria);
    ok('The columns are found by their names', r.status === 200 && r.body?.items?.length === 2 && /Australia Post/.test(r.body?.format || ''), msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    ok('…amounts with a dollar sign and a thousands separator, and both date styles, are read', r.body?.items?.[0]?.amount === 1000 && r.body?.items?.[1]?.amount === 55.1);
    ok('…and the row with no real amount is listed as unreadable', (r.body?.errors || []).some((e) => e.line === 4 && /not an amount/.test(e.message)));
    r = await api('POST', '/api/settlements/auspost/import', { content: csv, fileName: 'billpay.csv' }, gloria);
    ok('Loaded', r.status < 300 && r.body?.applied === 2, msgOf(r) || JSON.stringify(r.body));
    ok('…posted as Australia Post', (await val(`SELECT count(*)::int FROM property.assessment_transaction WHERE method='auspost'`)) === 2);
    ok('A header with no amount column is refused, saying what it found', ((await api('POST', '/api/settlements/auspost/preview', { content: 'Ref,Date\nX,2026-01-01' }, gloria)).body?.errors || [])[0]?.message?.includes('no column for'));

    // ---------------------------------------------------------------------
    section('4. Payble, by signed webhook (WP17.03, WP17.13)');
    const secret = 'whsec_test_' + 'x'.repeat(24);
    const hook = async (payload, opts = {}) => {
      const raw = JSON.stringify(payload);
      const t = opts.t ?? Math.floor(Date.now() / 1000);
      const sig = opts.sig ?? createHmac('sha256', opts.key || secret).update(`${t}.${raw}`).digest('hex');
      return api('POST', '/api/integration/payble/webhook', null, null, { 'X-Payble-Signature': `t=${t},v1=${sig}` }, raw);
    };
    const pay1 = { id: 'pbl_0001', reference: B.num, amount: 75.25, paidAt: new Date().toISOString(), type: 'payment' };
    r = await hook(pay1);
    ok('Switched off, Payble\'s webhook is refused', r.status === 403, msgOf(r));
    ok('A short secret is refused', (await api('PATCH', '/api/settlements/payble', { webhookSecret: 'short' }, gloria)).status === 400);
    r = await api('PATCH', '/api/settlements/payble', { webhookSecret: secret }, gloria);
    ok('The webhook secret is stored', r.status < 300 && r.body?.hasSecret === true, msgOf(r));
    ok('…sealed, not in clear', !String(await val(`SELECT webhook_secret FROM property.payble_config WHERE id=1`)).includes('whsec_test'));
    await api('PATCH', '/api/settlements/payble', { enabled: true }, gloria);
    ok('Only a rates configuration officer changes it', (await api('PATCH', '/api/settlements/payble', { enabled: false }, reader)).status === 403);
    const balB1 = await bal(B.id);
    ok('A webhook signed with the wrong secret is refused', (await hook(pay1, { key: 'not-the-secret-at-all-000000' })).status === 401);
    ok('…and an unsigned one', (await api('POST', '/api/integration/payble/webhook', pay1)).status === 401);
    ok('…and one signed ten minutes ago', (await hook(pay1, { t: Math.floor(Date.now() / 1000) - 600 })).status === 401);
    ok('…and nothing posted', (await bal(B.id)) === balB1);
    r = await hook(pay1);
    ok('A correctly signed payment posts at once, with no file', r.status === 200 && r.body?.outcome === 'applied' && Math.abs((await bal(B.id)) - (balB1 - 75.25)) < 0.005, msgOf(r) || JSON.stringify(r.body));
    r = await hook(pay1);
    ok('Payble delivering the same payment again is recognised, and not posted twice', r.status === 200 && r.body?.outcome === 'duplicate' && Math.abs((await bal(B.id)) - (balB1 - 75.25)) < 0.005);
    r = await hook({ id: 'pbl_0002', reference: B.num, amount: 75.25, paidAt: new Date().toISOString(), type: 'refund' });
    ok('A refund reverses it', r.body?.outcome === 'applied' && Math.abs((await bal(B.id)) - balB1) < 0.005);
    r = await hook({ id: 'pbl_0003', reference: 'NOT-REAL', amount: 10, paidAt: new Date().toISOString() });
    ok('A Payble payment with an unknown reference waits as unmatched', r.body?.outcome === 'unmatched' && ((await api('GET', '/api/settlements/unmatched', null, gloria)).body || []).some((x) => x.receiptRef === 'pbl_0003'));
    ok('A payment missing its amount is refused', (await hook({ id: 'pbl_0004', reference: B.num, paidAt: new Date().toISOString() })).status === 400);
    // Payble's own message shape, set on the connection rather than in code.
    ok('A field map that is not a field name is refused', (await api('PATCH', '/api/settlements/payble', { fieldMap: { id: 'a b', reference: 'ref', amount: 'amt', paidAt: 'when' } }, gloria)).status === 400);
    r = await api('PATCH', '/api/settlements/payble', { fieldMap: { id: 'payment.id', reference: 'payment.customerReference', amount: 'payment.amountCents', paidAt: 'payment.settledAt', type: 'event' }, amountUnit: 'cents', signatureHeader: 'X-Signature', signatureScheme: 'hex_body' }, gloria);
    ok('Payble\'s field names, cents and its signature header and form are set on the connection', r.status < 300 && r.body?.fieldMap?.amount === 'payment.amountCents' && r.body.amountUnit === 'cents' && r.body.signatureHeader === 'x-signature' && r.body.signatureScheme === 'hex_body', msgOf(r));
    {
      const balB2 = await bal(B.id);
      const raw2 = JSON.stringify({ event: 'payment.succeeded', payment: { id: 'pbl_n_01', customerReference: B.num, amountCents: 4210, settledAt: new Date().toISOString() } });
      const sig2 = createHmac('sha256', secret).update(raw2).digest('hex');
      ok('…the old header is no longer what it reads', (await api('POST', '/api/integration/payble/webhook', null, null, { 'X-Payble-Signature': `t=${Math.floor(Date.now() / 1000)},v1=${sig2}` }, raw2)).status === 401);
      r = await api('POST', '/api/integration/payble/webhook', null, null, { 'X-Signature': sig2 }, raw2);
      ok('A payment in that shape posts: nested fields read, cents turned into dollars ($42.10)', r.status === 200 && r.body?.outcome === 'applied' && Math.abs((await bal(B.id)) - (balB2 - 42.10)) < 0.005, msgOf(r) || JSON.stringify(r.body));
      ok('…and a wrong signature in that form is refused', (await api('POST', '/api/integration/payble/webhook', null, null, { 'X-Signature': createHmac('sha256', 'nope-nope-nope-nope').update(raw2).digest('hex') }, raw2)).status === 401);
      await api('PATCH', '/api/settlements/payble', { fieldMap: { id: 'id', reference: 'reference', amount: 'amount', paidAt: 'paidAt', type: 'type' }, amountUnit: 'dollars', signatureHeader: 'X-Payble-Signature', signatureScheme: 'timestamped' }, gloria);
    }

    section('5. The balance Payble shows (WP17.03)');
    const balRole = (await api('POST', '/api/roles', { name: 'ST Payble', permissions: ['integration.balances'] }, gloria)).body?.id;
    const cl = (await api('POST', '/api/integration/clients', { name: 'Payble', roleId: balRole }, gloria)).body;
    const ctok = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: cl.clientId, client_secret: cl.clientSecret })).body?.access_token;
    r = await api('GET', `/api/integration/payble/balances/${encodeURIComponent(A.num)}`, null, ctok);
    ok('Payble reads an assessment\'s balance by its reference', r.status === 200 && r.body?.assessmentNumber === A.num && typeof r.body?.balance === 'number', msgOf(r));
    ok('…with nothing about the ratepayer', !JSON.stringify(r.body).match(/name|address|email|customer/i));
    ok('…by CRN with its check digit too', (await api('GET', `/api/integration/payble/balances/${encodeURIComponent(B.num + '7')}`, null, ctok)).body?.assessmentNumber === B.num);
    ok('Without the balances permission it cannot', (await api('GET', `/api/integration/payble/balances/${encodeURIComponent(A.num)}`, null, reader)).status === 403);
    ok('Every payment received is in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='payment_settlement_item'`)) >= 9);
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  SETTLEMENTS RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
