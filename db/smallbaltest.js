/* =============================================================================
 * smallbaltest.js: small balance write-offs with approval, and prepaid rates
 * posted to a liability (migration 0368; M06 WP01.29).
 *
 * Routes this suite names:
 *   GET  /api/rates/small-balances
 *   POST /api/rates/small-balances
 *   GET  /api/rates/small-balances/:id/lines
 *   POST /api/rates/small-balances/:id/approve
 *   POST /api/rates/small-balances/:id/decline
 *   GET  /api/rates/small-balances/prepaid
 *   POST /api/rates/small-balances/prepaid
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_smallbaltest';
const PORT = 4276;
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
  console.log('LGERP small balances self-test, building a throwaway test database…');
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
    const mk = async (u, perms) => { const role = (await api('POST', '/api/roles', { name: 'SB ' + u, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: u, roleId: role, mustChangePassword: false }, gloria); return (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token; };
    const proposer = await mk('sbprop', ['rates.view', 'rates.writeoff']);
    const approver = await mk('sbappr', ['rates.view', 'rates.writeoff']);
    const reader = await mk('sbread', ['rates.view', 'rates.edit']);
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    const asm = (await tdb.query(`SELECT id, assessment_number AS n FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 4`)).rows;
    /* Four assessments: 0.45 and 3.80 owing, 250 owing, and 60 in credit; nothing else owes anything. */
    for (const a of asm) for (const t of ['assessment_charge', 'assessment_instalment', 'assessment_arrears', 'assessment_transaction']) await tdb.query(`DELETE FROM property.${t} WHERE assessment_id=$1`, [a.id]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=0`);
    const set = async (a, amt) => { await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reason) VALUES ($1,$2,'adjustment',$3,'Test')`, [a.id, fy, amt]); await tdb.query(`UPDATE property.rate_assessment SET balance=$2 WHERE id=$1`, [a.id, amt]); };
    await set(asm[0], 0.45); await set(asm[1], 3.8); await set(asm[2], 250); await set(asm[3], -60);

    section('1. Proposing a batch');
    r = await api('POST', '/api/rates/small-balances', { threshold: 150 }, proposer);
    ok('A threshold over $100 is refused', r.status === 400);
    r = await api('POST', '/api/rates/small-balances', { threshold: 5 }, reader);
    ok('Proposing needs the write-off permission', r.status === 403);
    r = await api('POST', '/api/rates/small-balances', { threshold: 5, reason: 'Cents left after payment' }, proposer);
    ok('A $5 batch picks up the two small balances, $4.25 in all', r.status < 300 && r.body.assessments === 2 && near(r.body.total, 4.25), JSON.stringify(r.body));
    const B = r.body.id;
    r = await api('POST', '/api/rates/small-balances', { threshold: 5 }, proposer);
    ok('A second batch cannot take balances already waiting in one', r.status === 400);
    ok('Nothing is written off yet', Number(await val(`SELECT count(*) FROM property.assessment_transaction WHERE txn_type='writeoff'`)) === 0);
    r = await api('GET', `/api/rates/small-balances/${B}/lines`, null, reader);
    ok('The batch lists its assessments', r.body.length === 2 && r.body.every((l) => !l.writtenOff));

    section('2. Approval by somebody else');
    r = await api('POST', `/api/rates/small-balances/${B}/approve`, {}, proposer);
    ok('The proposer cannot approve it', r.status === 403);
    await set(asm[1], 13.8);   // a further charge after the batch was proposed
    r = await api('POST', `/api/rates/small-balances/${B}/approve`, {}, approver);
    ok('Another officer approves it: one written off, one left because it moved', r.status < 300 && r.body.writtenOff === 1 && r.body.skipped === 1 && near(r.body.writtenTotal, 0.45), JSON.stringify(r.body));
    ok('The written-off assessment is at nil', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asm[0].id]), 0));
    ok('The one that moved is untouched, with the reason recorded', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asm[1].id]), 13.8) && /moved/.test(await val(`SELECT skipped_reason FROM property.rate_small_balance_line WHERE batch_id=$1 AND assessment_id=$2`, [B, asm[1].id])));
    r = await api('GET', '/api/rates/small-balances', null, reader);
    ok('The batch shows as approved, by whom', r.body.some((b) => b.id === B && b.status === 'approved' && b.approvedBy === 'sbappr'));
    r = await api('POST', '/api/rates/small-balances', { threshold: 20 }, proposer);
    const B2 = r.body.id;
    r = await api('POST', `/api/rates/small-balances/${B2}/decline`, { reason: 'Policy review first' }, approver);
    ok('A batch can be declined with a reason', r.status < 300 && (await val(`SELECT status FROM property.rate_small_balance_batch WHERE id=$1`, [B2])) === 'declined');

    section('3. Prepaid rates as a liability');
    r = await api('GET', '/api/rates/small-balances/prepaid', null, reader);
    ok('The credit balances held are $60', r.status === 200 && near(r.body.creditBalances, 60) && /2150/.test(r.body.rule?.cr || ''), JSON.stringify(r.body.rule));
    r = await api('POST', '/api/rates/small-balances/prepaid', {}, reader);
    ok('Posting them needs the general ledger permission', r.status === 403);
    const recon0 = (await api('GET', '/api/rates/gl/reconciliation', null, gloria)).body;
    r = await api('POST', '/api/rates/small-balances/prepaid', {}, gloria);
    ok('They are posted: debtors control debited, Rates Received in Advance credited', r.status < 300 && near(r.body.amount, 60) && !!r.body.journalNumber, msgOf(r));
    const liab = async () => Number(await val(`SELECT COALESCE(sum(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='2150'`));
    ok('The liability holds $60', near(await liab(), 60));
    const recon1 = (await api('GET', '/api/rates/gl/reconciliation', null, gloria)).body;
    ok('The debtors reconciliation is unchanged by the posting, because it counts the liability', near(recon1.difference, recon0.difference) && near(recon1.prepaidHeld, 60), `${recon0.difference} / ${recon1.difference}`);
    await set(asm[3], -100);
    r = await api('POST', '/api/rates/small-balances/prepaid', {}, gloria);
    ok('Posted again, the previous posting is reversed and the new total posted', r.status < 300 && near(r.body.amount, 100) && !!r.body.reversedJournal);
    ok('…so the liability holds $100, not $160', near(await liab(), 100));
    ok('Only one posting is live', Number(await val(`SELECT count(*) FROM property.rate_prepaid_posting WHERE reversed_at IS NULL`)) === 1);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  SMALL BALANCES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
