/* =============================================================================
 * ratesreportstest.js: rates reports as at any date, in Excel, PDF and CSV,
 * the arrears instalment arrangements reconciliation and the rates revenue
 * report (migration 0366; M06 WP01.14, WP01.21, WP01.26).
 *
 * Routes this suite names:
 *   GET  /api/rates/report-library
 *   GET  /api/rates/report-library/:key
 *   GET  /api/rates/report-library/budget
 *   PUT  /api/rates/report-library/budget
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_ratesreportstest';
const PORT = 4274;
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
  console.log('LGERP rates reports self-test, building a throwaway test database…');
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
    const raw = async (p, tok) => { const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } }); return { status: r.status, type: r.headers.get('content-type') || '', disp: r.headers.get('content-disposition') || '', buf: Buffer.from(await r.arrayBuffer()) }; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const run = async (key, asAt) => (await api('GET', `/api/rates/report-library/${key}${asAt ? `?asAt=${asAt}` : ''}`, null, gloria)).body;
    const rowOf = (rep, n) => rep.rows.find((x) => x[0] === n);

    section('1. The catalogue, and today agrees with the ledger');
    r = await api('GET', '/api/rates/report-library', null, gloria);
    ok('Seven rates reports are offered', r.status === 200 && r.body.length === 7 && ['balances', 'aged', 'credits', 'transactions', 'levy', 'revenue', 'arrangements'].every((k) => r.body.some((x) => x.key === k)));
    let rep = await run('balances');
    ok('Run for today, every balance agrees with the stored balance', /every balance agrees/.test(rep.notes.join(' ')), rep.notes.join(' '));
    r = await api('GET', `/api/rates/report-library/balances?asAt=${day(-10)}`, null, gloria);
    ok('A date in the future is refused', r.status === 400);

    /* One assessment with a history: $1,000 levied 60 days ago, $400 paid 30 days ago, $20 interest 5 days ago. */
    const fy = (await tdb.query(`SELECT id, code FROM property.financial_year WHERE is_current`)).rows[0];
    const A = (await tdb.query(`SELECT id, assessment_number AS n, rating_category_id AS cat FROM property.rate_assessment WHERE status='active' AND rating_category_id IS NOT NULL ORDER BY assessment_number LIMIT 1`)).rows[0];
    for (const t of ['assessment_charge', 'assessment_instalment', 'assessment_arrears', 'assessment_transaction', 'payment_arrangement']) await tdb.query(`DELETE FROM property.${t} WHERE assessment_id=$1`, [A.id]);
    const ORD = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, rate_in_dollar, raised_at) VALUES ($1,$2,$3,$4,1000,0.0045,$5::date)`, [A.id, fy.id, ORD, A.cat, day(60)]);
    await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date) VALUES ($1,$2,'payment',-400,'eft','Part payment',$3), ($1,$2,'interest',20,NULL,'Interest',$4)`, [A.id, fy.id, day(30), day(5)]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=620 WHERE id=$1`, [A.id]);

    section('2. Balances as at earlier days');
    ok('Before anything was levied it owed nothing', !rowOf(await run('balances', day(70)), A.n));
    ok('After the levy it owed $1,000', near(rowOf(await run('balances', day(45)), A.n)?.[4], 1000));
    ok('After the payment, $600', near(rowOf(await run('balances', day(10)), A.n)?.[4], 600));
    rep = await run('balances');
    ok('Today, $620, and still every balance agrees', near(rowOf(rep, A.n)?.[4], 620) && /every balance agrees/.test(rep.notes.join(' ')), rep.notes.join(' '));

    section('3. Aged debt');
    /* An opening balance brought in at migration, two years old. */
    const old = new Date(Date.now() - 800 * 86400000).toISOString().slice(0, 10);
    await tdb.query(`INSERT INTO property.assessment_arrears (assessment_id, origin_financial_year_id, origin_year_code, due_date, amount) VALUES ($1,NULL,'OPEN',$2,300)`, [A.id, old]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=920 WHERE id=$1`, [A.id]);
    rep = await run('aged');
    const ag = rowOf(rep, A.n);
    ok('The payment clears the oldest debt first: $300 old debt paid, $100 off this year', ag && near(ag[2], 920) && near(ag[5], 0) && near(ag[6], 920), JSON.stringify(ag));
    rep = await run('aged', day(45));
    const ag2 = rowOf(rep, A.n);
    ok('Before the payment, $300 was two or more years old and $1,000 this year\'s', ag2 && near(ag2[2], 1000) && near(Number(ag2[4]) + Number(ag2[5]), 300), JSON.stringify(ag2));

    section('4. Credits and transactions');
    await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date) VALUES ($1,$2,'payment',-1000,'eft','Overpaid',$3)`, [A.id, fy.id, day(2)]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=-80 WHERE id=$1`, [A.id]);
    ok('Today it is in credit by $80', near(rowOf(await run('credits'), A.n)?.[4], 80));
    ok('…and as at three days ago it was not', !rowOf(await run('credits', day(3)), A.n));
    rep = await run('transactions');
    ok('The transactions report lists the year\'s transactions with totals by type', rep.rows.filter((x) => x[1] === A.n).length === 3 && rep.notes.some((n) => /^payment:/.test(n)));
    ok('…and as at ten days ago leaves out what came later', (await run('transactions', day(10))).rows.filter((x) => x[1] === A.n).length === 1);

    section('5. Rates revenue');
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, is_supplementary, raised_at) VALUES ($1,$2,$3,$4,150,true,$5::date)`, [A.id, fy.id, ORD, A.cat, day(20)]);
    const catName = await val(`SELECT name FROM property.rating_category WHERE id=$1`, [A.cat]);
    const role = (await api('POST', '/api/roles', { name: 'Report reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'rptreader', password: 'copper-kettle-marigold-4', displayName: 'rptreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'rptreader', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('PUT', '/api/rates/report-library/budget', { yearId: fy.id, lines: [{ ratingCategoryId: A.cat, budgetAmount: 5000000 }] }, reader);
    ok('Setting the budget needs rates configuration', r.status === 403);
    r = await api('PUT', '/api/rates/report-library/budget', { yearId: fy.id, lines: [{ ratingCategoryId: A.cat, budgetAmount: 5000000 }] }, gloria);
    ok('The budget for the category is set', r.status < 300 && (await api('GET', `/api/rates/report-library/budget?yearId=${fy.id}`, null, reader)).body.some((x) => x.ratingCategoryId === A.cat && Number(x.budgetAmount) === 5000000));
    const levied = Number(await val(`SELECT COALESCE(sum(ac.amount - ac.rebate_amount),0) FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id WHERE ac.financial_year_id=$1 AND ac.rating_category_id=$2 AND NOT ac.is_supplementary AND ch.charge_kind IN ('general','differential','municipal','special','environmental')`, [fy.id, A.cat]));
    const received = Number(await val(`SELECT COALESCE(sum(-t.amount),0) FROM property.assessment_transaction t JOIN property.rate_assessment ra ON ra.id=t.assessment_id JOIN property.financial_year f ON f.id=$1 WHERE ra.rating_category_id=$2 AND t.txn_type='payment' AND t.effective_date BETWEEN f.start_date AND current_date`, [fy.id, A.cat]));
    rep = await run('revenue');
    const rv = rowOf(rep, catName);
    ok('The category\'s rate revenue is its annual levy', rv && near(rv[3], levied), `${rv?.[3]} vs ${levied}`);
    ok('…the interim revenue is the $150 interim line', near(rv?.[4], 150));
    ok('…the rate in the dollar is shown', String(rv?.[1] || '').includes('0.0045'));
    ok('…received is the payments in the year', near(rv?.[7], received), `${rv?.[7]} vs ${received}`);
    ok('…with the budget and the difference from it', near(rv?.[8], 5000000) && near(rv?.[9], Number(rv?.[5]) - 5000000));
    ok('As at before the interim it carries no interim revenue', near(rowOf(await run('revenue', day(30)), catName)?.[4], 0));

    section('6. Arrangements reconciled to the ledger');
    const start = day(35);
    await tdb.query(`INSERT INTO property.payment_arrangement (assessment_id, kind, status, amount, frequency, start_date, paid_to_date, reference) VALUES ($1,'arrangement','active',100,'monthly',$2,150,'ARR-T')`, [A.id, start]);
    await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date) VALUES ($1,$2,'payment',-100,'Arrangement','Payment arrangement ARR-T',$3)`, [A.id, fy.id, day(34)]);
    rep = await run('arrangements');
    const ar = rowOf(rep, A.n);
    ok('Two monthly instalments were due, $200; the ledger shows $100 paid, so $100 behind', ar && near(ar[6], 200) && near(ar[7], 100) && near(ar[8], 100), JSON.stringify(ar));
    ok('The arrangement record says $150, so the $50 difference is flagged', near(ar?.[9], 150) && near(ar?.[10], 50) && /1 arrangement record disagree/.test(rep.notes.join(' ')), rep.notes.join(' '));

    section('7. Excel, PDF and CSV');
    let f = await raw(`/api/rates/report-library/aged?asAt=${day(10)}&format=xlsx`, reader);
    ok('The aged debt report downloads as a native Excel workbook', f.status === 200 && /spreadsheetml/.test(f.type) && f.buf.slice(0, 2).toString() === 'PK' && /\.xlsx/.test(f.disp), f.type);
    f = await raw(`/api/rates/report-library/revenue?format=pdf`, reader);
    ok('The revenue report downloads as a PDF', f.status === 200 && f.type.includes('application/pdf') && f.buf.slice(0, 5).toString() === '%PDF-');
    f = await raw(`/api/rates/report-library/balances?asAt=${day(10)}&format=csv`, reader);
    ok('…and any report as CSV, as at the day asked for', f.status === 200 && f.buf.toString().startsWith('Assessment,Address') && /as at/.test(f.disp));
    for (const k of ['balances', 'aged', 'credits', 'transactions', 'levy', 'revenue', 'arrangements']) {
      const x = await raw(`/api/rates/report-library/${k}?asAt=${day(10)}&format=xlsx`, reader);
      const y = await raw(`/api/rates/report-library/${k}?asAt=${day(10)}&format=pdf`, reader);
      if (!(x.status === 200 && x.buf.slice(0, 2).toString() === 'PK' && y.status === 200 && y.buf.slice(0, 5).toString() === '%PDF-')) { ok(`Every report makes Excel and PDF (${k})`, false); break; }
      if (k === 'arrangements') ok('Every one of the seven reports makes Excel and PDF as at an earlier day', true);
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RATES REPORTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
