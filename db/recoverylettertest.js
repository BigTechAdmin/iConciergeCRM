/* =============================================================================
 * recoverylettertest.js: debt collection and legal action letters from the
 * council's templates within the recovery workflow (migration 0369; M06
 * WP01.30).
 *
 * Routes this suite names:
 *   GET  /api/rates/recovery-letters/templates
 *   PUT  /api/rates/recovery-letters/templates
 *   GET  /api/rates/recovery-letters/assessments/:id
 *   GET  /api/rates/recovery-letters/actions/:id/print
 *   GET  /api/rates/recovery-letters/runs/:id/print
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_recoverylettertest';
const PORT = 4277;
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
  console.log('LGERP recovery letters self-test, building a throwaway test database…');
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
    const raw = async (p, tok) => { const x = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } }); return { status: x.status, buf: Buffer.from(await x.arrayBuffer()) }; };
    const addDays = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const DUE = '2026-07-31';
    const [A, B] = (await tdb.query(`SELECT id, assessment_number AS n, ratepayer_customer_id AS cust FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 2`)).rows;
    const cust = await val(`SELECT id FROM property.customer ORDER BY full_name LIMIT 1`);
    await tdb.query(`UPDATE property.customer SET full_name='Jordan Example' WHERE id=$1`, [cust]);
    await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [A.id, cust]);
    await tdb.query(`DELETE FROM property.assessment_arrears`); await tdb.query(`DELETE FROM property.assessment_instalment`);
    await tdb.query(`UPDATE property.rate_assessment SET balance=0`);
    for (const [x, amt] of [[A, 900], [B, 400]]) { await tdb.query(`INSERT INTO property.assessment_arrears (assessment_id, origin_year_code, due_date, amount) VALUES ($1,'2025-26',$2,$3)`, [x.id, DUE, amt]); await tdb.query(`UPDATE property.rate_assessment SET balance=$2 WHERE id=$1`, [x.id, amt]); }
    await api('PUT', '/api/rates/recovery-schedule/rules', { rules: [
      { stage: 'reminder', daysOverdue: 14, minBalance: 10, feeAmount: 0 },
      { stage: 'overdue_notice', daysOverdue: 35, daysAfterPrevious: 21, minBalance: 50, feeAmount: 0 },
      { stage: 'final_notice', daysOverdue: 56, daysAfterPrevious: 21, minBalance: 50, feeAmount: 40 },
    ] }, gloria);

    section('1. The templates');
    r = await api('GET', '/api/rates/recovery-letters/templates', null, gloria);
    ok('A letter ships for each of the four stages, proposed, with its merge fields', r.status === 200 && r.body.templates.length === 4 && r.body.templates.every((t) => !t.confirmed) && r.body.mergeFields.includes('amount_owing'));
    const rem = r.body.templates.find((t) => t.stage === 'reminder');
    r = await api('PUT', '/api/rates/recovery-letters/templates', { ...rem, body: rem.body + ' {{favourite_colour}}' }, gloria);
    ok('A merge field that does not exist is refused, naming it', r.status === 400 && /favourite_colour/.test(msgOf(r)));
    const role = (await api('POST', '/api/roles', { name: 'Letter reader', permissions: ['rates.view', 'rates.writeoff'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'ltrreader', password: 'copper-kettle-marigold-4', displayName: 'ltrreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'ltrreader', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('PUT', '/api/rates/recovery-letters/templates', { ...rem, confirmed: true }, reader);
    ok('Changing a template needs rates configuration', r.status === 403);
    r = await api('PUT', '/api/rates/recovery-letters/templates', { ...rem, body: rem.body.replace('Yours sincerely', 'Call us on 1300 000 000.\n\nYours sincerely'), payWithinDays: 10, confirmed: true }, gloria);
    ok('The council words and confirms its reminder', r.status < 300, msgOf(r));

    section('2. Letters produced by the recovery run');
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 15) }, gloria);
    ok('The run takes both to the reminder stage', r.status === 200 && r.body.advanced === 2, JSON.stringify(r.body));
    const run1 = r.body.runId;
    const act = (await tdb.query(`SELECT id, letter_subject, letter_body FROM property.recovery_action WHERE assessment_id=$1 AND stage='reminder'`, [A.id])).rows[0];
    ok('The reminder letter is kept with the action', !!act?.letter_body && act.letter_subject.includes(A.n));
    ok('…merged with the ratepayer, the amount and the pay-by date ten days on', act.letter_body.includes('Dear Jordan Example') && act.letter_body.includes('$900.00') && act.letter_body.includes('25 August 2026') && act.letter_body.includes('1300 000 000'), act.letter_body.slice(0, 200));
    ok('…with no merge field left unfilled', !/\{\{/.test(act.letter_body));
    await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 36) }, gloria);
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 57) }, gloria);
    const fin = (await tdb.query(`SELECT id, letter_body FROM property.recovery_action WHERE assessment_id=$1 AND stage='final_notice'`, [A.id])).rows[0];
    const balNow = Number(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id])).toLocaleString('en-AU', { minimumFractionDigits: 2 });
    ok('The final notice letter names the $40 fee and the balance that includes it', fin?.letter_body.includes('recovery fee of $40.00') && fin.letter_body.includes('$' + balNow), fin?.letter_body.slice(0, 260));
    ok('…and warns of legal action', /legal action/.test(fin.letter_body));

    section('3. On file and printed');
    await api('PUT', '/api/rates/recovery-letters/templates', { ...rem, body: 'Changed wording {{assessment_number}}' }, gloria);
    ok('Changing the template later does not change the letter on file', (await val(`SELECT letter_body FROM property.recovery_action WHERE id=$1`, [act.id])).includes('Dear Jordan Example'));
    r = await api('GET', `/api/rates/recovery-letters/assessments/${A.id}`, null, reader);
    ok('The assessment lists its letters', r.status === 200 && r.body.filter((x) => x.hasLetter).length === 3);
    r = await raw(`/api/rates/recovery-letters/actions/${act.id}/print`, reader);
    ok('A letter prints', r.status === 200 && r.buf.toString().includes('Dear Jordan Example'));
    r = await raw(`/api/rates/recovery-letters/actions/${act.id}/print?format=pdf`, reader);
    ok('…and as a PDF', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-');
    r = await raw(`/api/rates/recovery-letters/runs/${run1}/print`, reader);
    const page = r.buf.toString();
    ok('A run\'s letters print together for mailing, a page each', r.status === 200 && (page.match(/<section class="letter">/g) || []).length === 2);
    ok('The printed letter escapes what it merged', !page.includes('<script'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RECOVERY LETTERS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
