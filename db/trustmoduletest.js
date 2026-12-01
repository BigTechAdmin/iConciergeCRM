/* =============================================================================
 * trustmoduletest.js: the trust module: categories and types, mandatory
 * receipting fields, historical monies, partial refunds to a creditor with the
 * bank details confirmed, interest, the listing and the ledger reconciliation
 * (migration 0371; M07 WP02.04 to .07, .09, .10, .15, .16, .24).
 *
 * Routes this suite names:
 *   GET  /api/trust/categories
 *   PUT  /api/trust/categories
 *   PUT  /api/trust/types
 *   POST /api/trust/historical
 *   GET  /api/trust/listing
 *   GET  /api/trust/listing.xlsx
 *   GET  /api/trust/reconciliation
 *   GET  /api/trust/refunds
 *   GET  /api/trust/:id/refund-defaults
 *   POST /api/trust/:id/refunds
 *   POST /api/trust/refunds/:id/confirm-bank
 *   POST /api/trust/refunds/:id/approve
 *   POST /api/trust/refunds/:id/decline
 *   POST /api/trust/:id/interest
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_trustmoduletest';
const PORT = 4280;
const BASE = `http://127.0.0.1:${PORT}`;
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP trust module self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const mk = async (u, perms) => { const role = (await api('POST', '/api/roles', { name: 'TR ' + u, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: u, roleId: role, mustChangePassword: false }, gloria); return (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token; };
    const officer = await mk('trofficer', ['finance.view', 'receivables.view', 'receivables.edit']);
    const approver = await mk('trapprover', ['finance.view', 'finance.edit', 'receivables.view', 'receivables.edit']);
    const today = new Date().toISOString().slice(0, 10);
    const cust = await val(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    const glBal = async (code) => Number(await val(`SELECT COALESCE(sum(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [code]));

    section('1. Categories and types');
    r = await api('GET', '/api/trust/categories', null, officer);
    const cats = r.body;
    ok('Five categories ship, including restricted money held outside trust', r.status === 200 && cats.length >= 5 && cats.some((c) => c.code === 'RESTRICTED' && c.heldOutsideTrust));
    const bonds = cats.find((c) => c.code === 'BONDS');
    const hall = bonds.types.find((t) => t.code === 'HALL');
    ok('Bonds have their types, a hall hire bond among them', !!hall);
    r = await api('PUT', '/api/trust/types', { categoryId: bonds.id, code: 'OLDKEY', name: 'Old key bond' }, officer);
    const oldType = r.body.id;
    ok('A council adds a type', r.status < 300 && !!oldType);

    section('2. Receipting');
    const base = { kind: 'bond', amount: 1000, description: 'Hall hire bond, wedding', customerId: cust };
    r = await api('POST', '/api/trust', { ...base, receivedDate: today, receiptReference: 'RCPT-1' }, officer);
    ok('A holding without its category and type is refused', r.status === 400 && /category and type/.test(msgOf(r)));
    r = await api('POST', '/api/trust', { ...base, typeId: hall.id, receiptReference: 'RCPT-1' }, officer);
    ok('…and one without its date', r.status === 400 && /date/.test(msgOf(r)));
    r = await api('POST', '/api/trust', { ...base, typeId: hall.id, receivedDate: today }, officer);
    ok('…and one neither linked to a receipt nor receipted here', r.status === 400 && /receipt/.test(msgOf(r)));
    const g0 = await glBal('2500');
    r = await api('POST', '/api/trust', { ...base, typeId: hall.id, receivedDate: today, receiptNow: true }, officer);
    ok('A bond receipted here is on the register', r.status < 300 && /^TR\d{6}$/.test(r.body.reference), msgOf(r));
    const H1 = r.body.id;
    ok('…and the ledger: the bank debited, Bonds and Deposits Held credited $1,000', near((await glBal('2500')) - g0, 1000));
    r = await api('POST', '/api/trust', { ...base, amount: 300, typeId: hall.id, receivedDate: today, receiptReference: 'RCPT-77' }, officer);
    ok('A bond linked to its existing receipt posts no second journal', r.status < 300 && near((await glBal('2500')) - g0, 1000));
    await api('PUT', '/api/trust/types', { id: oldType, categoryId: bonds.id, code: 'OLDKEY', name: 'Old key bond', archived: true }, officer);
    r = await api('POST', '/api/trust', { ...base, typeId: oldType, receivedDate: today, receiptReference: 'R2' }, officer);
    ok('An archived type takes no new holdings', r.status === 400 && /archived/.test(msgOf(r)));

    section('3. Historical trust monies');
    r = await api('POST', '/api/trust/historical', { lines: [
      { kind: 'deposit', amount: 450, description: 'Key deposit, 2019', holderName: 'Historic Holder', typeCode: 'KEY', receivedDate: '2019-03-14', originalReference: 'OLD-0091' },
      { kind: 'deposit', amount: 50, description: 'No date', holderName: 'X', typeCode: 'KEY' },
    ] }, officer);
    ok('Historical holdings come in with their original dates, and a bad line is named', r.status === 200 && r.body.added === 1 && r.body.problems.length === 1 && /Line 2/.test(r.body.problems[0]));
    ok('…with no journal, because the ledger already has them', near((await glBal('2500')) - g0, 1000) && (await val(`SELECT is_historical FROM property.trust_holding WHERE gl_reference='OLD-0091'`)) === true);

    section('4. A partial refund to a creditor');
    r = await api('GET', `/api/trust/${H1}/refund-defaults`, null, officer);
    ok('The refund fills itself: whose money and the $1,000 left to refund', r.status === 200 && near(r.body.refundable, 1000) && !!r.body.holder);
    r = await api('POST', `/api/trust/${H1}/refunds`, { amount: 600, payeeName: 'Typed In', bsb: '062000', account: '123' }, officer);
    ok('A payee cannot be typed in: a creditor must be chosen', r.status === 400 && /creditor/.test(msgOf(r)));
    const credNoBank = (await api('POST', '/api/ap/creditors', { name: 'Bond Payer No Bank' }, gloria)).body.id;
    r = await api('POST', `/api/trust/${H1}/refunds`, { amount: 600, creditorId: credNoBank }, officer);
    ok('A creditor without a bank account cannot be refunded', r.status === 400 && /bank account/.test(msgOf(r)));
    const cred = (await api('POST', '/api/ap/creditors', { name: 'Bond Payer', bankBsb: '062000', bankAccount: '12345678', bankAccountName: 'Bond Payer' }, gloria)).body.id;
    r = await api('POST', `/api/trust/${H1}/refunds`, { amount: 1200, creditorId: cred }, officer);
    ok('More than is held cannot be refunded', r.status === 400);
    r = await api('POST', `/api/trust/${H1}/refunds`, { amount: 600, creditorId: cred, reason: 'Hall left clean, $400 kept for a broken window' }, officer);
    ok('A $600 refund is raised to the creditor', r.status === 200 && /^TRF-/.test(r.body.refundNumber), msgOf(r));
    const RF = r.body.id;
    r = await api('POST', `/api/trust/refunds/${RF}/approve`, {}, approver);
    ok('It cannot be approved before the bank details are confirmed', r.status === 400);
    r = await api('POST', `/api/trust/refunds/${RF}/confirm-bank`, { method: 'call_back', note: 'Rang the number on file' }, officer);
    ok('The creditor\'s bank details are confirmed by a call back', r.status === 200);
    r = await api('POST', `/api/trust/refunds/${RF}/approve`, {}, officer);
    ok('The person who raised it cannot approve it (nor without Financials edit)', r.status === 403);
    const ap0 = await glBal('2100');
    r = await api('POST', `/api/trust/refunds/${RF}/approve`, {}, approver);
    ok('Somebody else approves it and an AP bill is raised', r.status === 200 && !!r.body.billNumber && r.body.holdingClosed === false, msgOf(r));
    ok('…debiting Bonds and Deposits Held and crediting Creditors Control $600', near(g0 + 1000 - (await glBal('2500')), 600) && near((await glBal('2100')) - ap0, 600));
    const h1 = (await tdb.query(`SELECT status, refunded_amount FROM property.trust_holding WHERE id=$1`, [H1])).rows[0];
    ok('The holding stays held for the $400 left', h1.status === 'held' && near(h1.refunded_amount, 600));

    section('5. Interest');
    r = await api('POST', `/api/trust/${H1}/interest`, { amount: 12.5, ratePercent: 2.5, periodFrom: '2026-07-01', periodTo: '2026-09-30' }, officer);
    ok('Interest is posted against the holding', r.status === 200 && near(await val(`SELECT interest_amount FROM property.trust_holding WHERE id=$1`, [H1]), 12.5));
    ok('…and owed to its owner in the ledger', near(g0 + 1000 - 600 + 12.5, await glBal('2500')));
    r = await api('GET', `/api/trust/${H1}/refund-defaults`, null, officer);
    ok('What is left to refund now includes the interest: $412.50', near(r.body.refundable, 412.5));
    r = await api('POST', `/api/trust/${H1}/refunds`, { amount: 412.5, creditorId: cred }, officer);
    const RF2 = r.body.id;
    await api('POST', `/api/trust/refunds/${RF2}/confirm-bank`, { method: 'document' }, officer);
    r = await api('POST', `/api/trust/refunds/${RF2}/approve`, {}, approver);
    ok('The rest is refunded and the holding is released in full', r.status === 200 && r.body.holdingClosed === true && (await val(`SELECT status FROM property.trust_holding WHERE id=$1`, [H1])) === 'released');

    r = await api('GET', '/api/trust/refunds', null, officer);
    ok('The refunds are listed with their bills', r.status === 200 && r.body.filter((x) => x.status === 'approved' && x.billNumber).length === 2);
    r = await api('POST', '/api/trust', { ...base, amount: 80, typeId: hall.id, receivedDate: today, receiptReference: 'RCPT-D' }, officer);
    const H3 = r.body.id;
    const RF3 = (await api('POST', `/api/trust/${H3}/refunds`, { amount: 80, creditorId: cred }, officer)).body.id;
    r = await api('POST', `/api/trust/refunds/${RF3}/decline`, {}, approver);
    ok('Declining a refund needs a reason', r.status === 400);
    r = await api('POST', `/api/trust/refunds/${RF3}/decline`, { reason: 'Damage found after inspection' }, approver);
    ok('…and a declined refund leaves the money held', r.status === 200 && (await val(`SELECT status FROM property.trust_holding WHERE id=$1`, [H3])) === 'held');

    section('6. The listing and the reconciliation');
    r = await api('GET', '/api/trust/listing?status=held', null, officer);
    ok('The listing shows every trust item with its category, type and balance', r.status === 200 && r.body.rows.every((x) => x.category && x.type) && r.body.rows.some((x) => x.historical));
    ok('…with what is in trust and what is restricted money outside it', typeof r.body.totals.inTrust === 'number' && typeof r.body.totals.outsideTrust === 'number');
    const xl = await fetch(BASE + '/api/trust/listing.xlsx', { headers: { ...H, Authorization: 'Bearer ' + officer } });
    ok('…and downloads as Excel', xl.status === 200 && Buffer.from(await xl.arrayBuffer()).slice(0, 2).toString() === 'PK');
    r = await api('GET', '/api/trust/reconciliation', null, officer);
    const acct = r.body.accounts.find((a) => a.account === '2500');
    ok('The trust trial balance compares the register with account 2500', r.status === 200 && !!acct && typeof acct.difference === 'number');
    const regHeld = Number(await val(`SELECT COALESCE(sum(amount + interest_amount - refunded_amount),0) FROM property.trust_holding WHERE status='held'`));
    ok('…the register side is every held balance', near(acct.register, regHeld));
    const before = acct.difference;
    await api('POST', '/api/trust', { ...base, amount: 250, typeId: hall.id, receivedDate: today, receiptNow: true }, officer);
    const after = (await api('GET', '/api/trust/reconciliation', null, officer)).body.accounts.find((a) => a.account === '2500').difference;
    ok('A holding receipted here moves both sides together, so the difference does not change', near(before, after), `${before} / ${after}`);

    section('7. Archiving keeps history');
    const restricted = cats.find((c) => c.code === 'RESTRICTED');
    r = await api('PUT', '/api/trust/categories', { ...restricted, archived: true }, officer);
    ok('A category is archived', r.status < 300 && (await val(`SELECT archived FROM property.trust_category WHERE id=$1`, [restricted.id])) === true);
    ok('…and old holdings still report under it', (await api('GET', `/api/trust/listing?categoryId=${bonds.id}`, null, officer)).body.rows.length > 0);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  TRUST MODULE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
