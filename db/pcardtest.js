/* =============================================================================
 * pcardtest.js: purchasing cards (migration 0383; M10 WP06.01 to WP06.06).
 * Cards and limits, the statement imported once, cardholder coding with the
 * receipt attached, the supervisor (or the officer acting for them, within a
 * delegation ceiling) then Finance, posting against the card liability,
 * settling the statement, and the reconciliation, monthly and unreconciled
 * reports.
 *
 * Routes this suite names:
 *   GET  /api/pcard/cards
 *   PUT  /api/pcard/cards
 *   POST /api/pcard/statements
 *   GET  /api/pcard/statements
 *   GET  /api/pcard/statements/:id/reconciliation
 *   POST /api/pcard/statements/:id/settle
 *   GET  /api/pcard/transactions
 *   POST /api/pcard/transactions/:id/code
 *   POST /api/pcard/transactions/:id/supervisor
 *   POST /api/pcard/transactions/:id/finance
 *   GET  /api/pcard/transactions/:id/history
 *   GET  /api/pcard/reports/monthly
 *   GET  /api/pcard/reports/unreconciled
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_pcardtest';
const PORT = 4289;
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
  console.log('LGERP purchasing card self-test, building a throwaway test database…');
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
    ok('The administrator signs in (Coordinator Payroll on the demo chart)', !!gloria);
    const mkUser = async (username, perms, emp) => {
      const role = (await api('POST', '/api/roles', { name: `PC ${username}`, permissions: perms }, gloria)).body?.id;
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false }, gloria);
      if (emp) await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username=$1) WHERE employee_number=$2`, [username, emp]);
      const lg = await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' }); if (!lg.body?.token) console.log('LOGIN', username, role, lg.status, msgOf(lg)); return lg.body?.token;
    };
    const mai = await mkUser('pc_mai', ['pcard.view', 'pcard.edit'], 'E0112');
    const sam = await mkUser('pc_sam', ['pcard.view', 'pcard.edit'], 'E0113');
    const fin = await mkUser('finofficer', ['finance.view', 'finance.edit', 'pcard.approve'], null);
    const nobody = await mkUser('pcnobody', ['pcard.view', 'pcard.edit'], null);
    ok('A cardholder, an acting officer and a finance officer sign in', !!mai && !!sam && !!fin && !!nobody);
    const maiId = await val(`SELECT id FROM platform.app_user WHERE username='pc_mai'`);
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const glBal = async (code) => Number(await val(`SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [code]));

    section('1. Cards (WP06.01)');
    ok('A card is the last four digits only', (await api('PUT', '/api/pcard/cards', { last4: '4111111111111111', holderUserId: maiId, singleLimit: 500, monthlyLimit: 3000 }, gloria)).status === 400);
    ok('Setting up a card needs pcard.manage', (await api('PUT', '/api/pcard/cards', { last4: '4321', holderUserId: maiId, singleLimit: 500, monthlyLimit: 3000 }, mai)).status === 403);
    r = await api('PUT', '/api/pcard/cards', { last4: '4321', holderUserId: maiId, singleLimit: 500, monthlyLimit: 3000, defaultAccountCode: '5600' }, gloria);
    ok('A card is issued to Mai with limits and a default account', r.status < 300, msgOf(r));
    ok('Mai sees her own card', ((await api('GET', '/api/pcard/cards', null, mai)).body || []).some((c) => c.last4 === '4321'));
    ok('…and an officer with no card sees none', ((await api('GET', '/api/pcard/cards', null, nobody)).body || []).length === 0);

    section('2. Importing the statement (WP06.03)');
    const csv = `Card,Date,Merchant,Description,Amount,GST,Reference\n****4321,${today},Officeworks,Stationery,121.00,11.00,TX1\n****4321,${today},Bunnings,Safety boots,650.00,59.09,TX2\n****4321,${today},Officeworks,Refund,-22.00,-2.00,TX3\n****9999,${today},Unknown,Mystery,10.00,0,TX4\n`;
    r = await api('POST', '/api/pcard/statements', { content: csv, periodEnd: today, fileTotal: 759, fileName: 'card.csv' }, gloria);
    ok('The statement loads the three lines for the known card and reports the unknown one', r.status === 200 && r.body.loaded === 3 && r.body.problems.length === 1 && /9999/.test(r.body.problems[0].reason), JSON.stringify(r.body));
    ok('…and says its total does not agree with the file (the unknown card)', r.body.agreesWithFile === false && r.body.total === 749);
    const stId = r.body.id;
    ok('The same file twice is refused', (await api('POST', '/api/pcard/statements', { content: csv, periodEnd: today }, gloria)).status === 400);
    const txns = (await api('GET', '/api/pcard/transactions', null, mai)).body || [];
    ok('Mai sees her three transactions, the boots flagged over her single limit', txns.length === 3 && txns.find((t) => t.supplier === 'Bunnings').overLimit === true);
    ok('…and the unknown card\'s officer sees nothing of hers', ((await api('GET', '/api/pcard/transactions', null, nobody)).body || []).length === 0);
    const t1 = txns.find((t) => Number(t.amount) === 121).id, t2 = txns.find((t) => Number(t.amount) === 650).id, t3 = txns.find((t) => Number(t.amount) === -22).id;

    section('3. Coding and the receipt (WP06.03, WP06.01)');
    ok('Coding needs what it was for', (await api('POST', `/api/pcard/transactions/${t1}/code`, { accountCode: '5600' }, mai)).status === 400);
    r = await api('POST', `/api/pcard/transactions/${t1}/code`, { accountCode: '5600', businessPurpose: 'Payroll office stationery' }, mai);
    ok('…and the receipt, or a reason there is none', r.status === 400 && /receipt/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/attachments', { entityCode: 'pcard_txn', recordId: t1, fileName: 'officeworks.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 receipt').toString('base64') }, mai);
    ok('Mai attaches the receipt to her transaction', r.status < 300, msgOf(r));
    ok('Somebody else cannot attach to her transaction', (await api('POST', '/api/attachments', { entityCode: 'pcard_txn', recordId: t1, fileName: 'x.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 x').toString('base64') }, nobody)).status === 403);
    ok('GST over one eleventh is refused', (await api('POST', `/api/pcard/transactions/${t1}/code`, { accountCode: '5600', businessPurpose: 'Stationery', gst: 20 }, mai)).status === 400);
    r = await api('POST', `/api/pcard/transactions/${t1}/code`, { accountCode: '5600', businessPurpose: 'Payroll office stationery' }, mai);
    ok('The coded transaction waits for the supervisor', r.status === 200 && r.body.status === 'coded', msgOf(r));
    ok('Nobody else codes Mai\'s transaction', (await api('POST', `/api/pcard/transactions/${t2}/code`, { accountCode: '5600', businessPurpose: 'x', noReceiptReason: 'x' }, nobody)).status === 403);
    await api('POST', `/api/pcard/transactions/${t2}/code`, { accountCode: '5600', businessPurpose: 'Safety boots for depot visit', noReceiptReason: 'Receipt lost; statement line is the evidence' }, mai);
    await api('POST', `/api/pcard/transactions/${t3}/code`, { accountCode: '5600', businessPurpose: 'Refund of returned stationery', noReceiptReason: 'Credit on statement' }, mai);

    section('4. The supervisor, then Finance (WP06.01, WP06.02)');
    ok('Mai cannot approve her own', (await api('POST', `/api/pcard/transactions/${t1}/supervisor`, {}, mai)).status === 403);
    ok('An officer who is not her supervisor cannot', (await api('POST', `/api/pcard/transactions/${t1}/supervisor`, {}, sam)).status === 403);
    r = await api('GET', '/api/pcard/transactions?forApproval=true', null, gloria);
    ok('Her supervisor (the Coordinator Payroll) sees her coded transactions waiting', (r.body || []).length === 3, JSON.stringify((r.body || []).map((x) => x.supplier)));
    ok('Finance cannot approve before the supervisor', (await api('POST', `/api/pcard/transactions/${t1}/finance`, {}, fin)).status === 400);
    r = await api('POST', `/api/pcard/transactions/${t1}/supervisor`, { note: 'Fine' }, gloria);
    ok('The supervisor approves the stationery', r.status === 200 && r.body.via === 'self', msgOf(r));
    const gloriaEmp = await val(`SELECT id FROM property.employee WHERE employee_number='E0110'`), samEmp = await val(`SELECT id FROM property.employee WHERE employee_number='E0113'`);
    await tdb.query(`INSERT INTO property.approval_delegation (from_employee_id, to_employee_id, starts_on, ends_on, kinds, max_amount) VALUES ($1,$2,current_date - 1, current_date + 14, ARRAY['pcard'], 100)`, [gloriaEmp, samEmp]);
    r = await api('POST', `/api/pcard/transactions/${t2}/supervisor`, {}, sam);
    ok('An officer acting for the supervisor cannot approve above their delegation', r.status === 403, msgOf(r));
    r = await api('POST', `/api/pcard/transactions/${t3}/supervisor`, {}, sam);
    ok('…but approves the refund within it, recorded as a planned delegation', r.status === 200 && r.body.via === 'planned_delegation', msgOf(r));
    r = await api('POST', `/api/pcard/transactions/${t2}/supervisor`, { decision: 'return', note: 'Boots need the stores order instead' }, gloria);
    ok('The supervisor returns the boots to Mai with a reason', r.status === 200 && r.body.status === 'returned');
    const l0 = await glBal('2160'), e0 = await glBal('5600'), g0 = await glBal('1300');
    ok('The supervisor cannot also give the Finance approval', (await api('POST', `/api/pcard/transactions/${t1}/finance`, {}, gloria)).status === 403);
    r = await api('POST', `/api/pcard/transactions/${t1}/finance`, {}, fin);
    ok('Finance approves and posts the stationery', r.status === 200 && r.body.status === 'posted' && !!r.body.journalNumber, msgOf(r));
    ok('…expense 110 and GST 11 against the card liability 121', near((await glBal('5600')) - e0, 110) && near((await glBal('1300')) - g0, 11) && near((await glBal('2160')) - l0, -121));
    await api('POST', `/api/pcard/transactions/${t3}/finance`, {}, fin);
    ok('The refund posts the other way', near((await glBal('2160')) - l0, -99));
    r = await api('GET', `/api/pcard/transactions/${t1}/history`, null, gloria);
    ok('The history shows every step with who', (r.body || []).map((e) => e.kind).join(',') === 'imported,coded,supervisor approved,finance approved and posted', JSON.stringify((r.body || []).map((e) => e.kind)));

    section('5. Reports and settling (WP06.04, WP06.05, WP06.06)');
    r = await api('GET', '/api/pcard/reports/unreconciled', null, fin);
    ok('The unreconciled report shows the returned boots and why', (r.body.rows || []).length === 1 && /Returned/.test(r.body.rows[0].waitingFor), JSON.stringify(r.body).slice(0, 200));
    ok('Settling is refused while a line is unposted', (await api('POST', `/api/pcard/statements/${stId}/settle`, {}, fin)).status === 400);
    r = await api('GET', `/api/pcard/statements/${stId}/reconciliation`, null, fin);
    ok('The reconciliation shows imported, posted and unposted, and the file disagreement', r.status === 200 && r.body.importedTotal === 749 && r.body.posted === 99 && r.body.unposted === 650 && r.body.fileAgrees === false && r.body.byCard[0].noReceipt === 2, JSON.stringify(r.body).slice(0, 300));
    await api('POST', `/api/pcard/transactions/${t2}/code`, { accountCode: '5600', businessPurpose: 'Boots, stores had none', noReceiptReason: 'Receipt lost' }, mai);
    await api('POST', `/api/pcard/transactions/${t2}/supervisor`, {}, gloria);
    await api('POST', `/api/pcard/transactions/${t2}/finance`, {}, fin);
    const b0 = await glBal('1100');
    r = await api('POST', `/api/pcard/statements/${stId}/settle`, { date: today }, fin);
    ok('With every line posted, the statement is settled from the bank', r.status === 200 && near(r.body.settled, 749) && near((await glBal('1100')) - b0, -749), msgOf(r));
    ok('…and the card liability is back to nothing', near(await glBal('2160'), 0));
    r = await api('GET', `/api/pcard/reports/monthly?month=${month}`, null, fin);
    ok('The monthly listing has date, supplier, description, amount and cardholder', (r.body.rows || []).length === 3 && r.body.rows.every((x) => x.cardholder && x.supplier && x.txnDate) && near(r.body.total, 749));
    ok('The statements are listed as settled', ((await api('GET', '/api/pcard/statements', null, fin)).body || []).some((s) => s.id === stId && s.status === 'settled'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PURCHASING CARD RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
