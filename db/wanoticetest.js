/* =============================================================================
 * wanoticetest.js: WA notice content (the ESL and deferred rates), the mail
 * house's presorted file with the Australia Post 4-state barcode, and the
 * print-ready batch (M06 WP01.32).
 *
 * Routes this suite names:
 *   POST /api/rates/notice-production/extract
 *   GET  /api/rates/notice-production/print
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_wanoticetest';
const PORT = 4279;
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
  console.log('LGERP WA notice content self-test, building a throwaway test database…');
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
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const year = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const [A, B] = (await tdb.query(`SELECT ra.id, ra.assessment_number AS n FROM property.rate_assessment ra WHERE ra.status='active' AND EXISTS (SELECT 1 FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id AND ac.financial_year_id=$1) ORDER BY ra.assessment_number LIMIT 2`, [year])).rows;
    const [c1, c2] = (await tdb.query(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 2`)).rows.map((x) => x.id);
    await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [A.id, c1]);
    await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [B.id, c2]);
    await tdb.query(`UPDATE property.customer SET postal_line1='12 Hill St', postal_suburb='Narrogin', postal_state='WA', postal_postcode='6312', postal_dpid='56439111', rates_notice_by_email=false WHERE id=$1`, [c1]);
    await tdb.query(`UPDATE property.customer SET postal_line1='3 Bay Rd', postal_suburb='Albany', postal_state='WA', postal_postcode='6330', postal_dpid=NULL, rates_notice_by_email=false WHERE id=$1`, [c2]);
    const ESL = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method) VALUES ('ESL-N','Emergency Services Levy','esl','fixed') RETURNING id`);
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount) VALUES ($1,$2,$3,180)`, [A.id, year, ESL]);
    await tdb.query(`INSERT INTO property.rate_deferment (assessment_id, financial_year_id, kind, amount, reason) VALUES ($1,$2,'deferred',320,'Pensioner deferment')`, [A.id, year]);
    r = await api('POST', '/api/rates/notices/generate', { financialYearId: year, noticeType: 'annual' }, gloria);
    ok('Annual notices are raised', r.status < 300 && r.body.generated > 0, msgOf(r));

    section('1. The record file');
    r = await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual', presort: true }, gloria);
    const recs = r.body.content.trim().split('\r\n');
    const N = recs.filter((x) => x.startsWith('N|')).map((x) => x.split('|'));
    const nA = N.find((f) => f[2] === A.n)[1];
    const W = recs.filter((x) => x.startsWith('W|')).map((x) => x.split('|'));
    ok('A W record carries the ESL and the deferred rates', W.some((f) => f[1] === nA && f[2] === '180.00' && f[3] === '320.00'), JSON.stringify(W.slice(0, 2)));
    const Bc = recs.filter((x) => x.startsWith('B|')).map((x) => x.split('|'));
    const bA = Bc.find((f) => f[1] === nA);
    ok('A B record carries the 4-state barcode for an address with a DPID', bA && bA[2] === '11' && bA[3] === '56439111' && /^[ADFT]{37}$/.test(bA[4]), JSON.stringify(bA));
    ok('…and only for addresses with one', Bc.length === Number(await val(`SELECT count(*) FROM property.rate_notice n JOIN property.rate_assessment ra ON ra.id=n.assessment_id JOIN property.customer c ON c.id=ra.ratepayer_customer_id WHERE n.notice_type='annual' AND c.postal_dpid ~ '^[0-9]{8}$'`)));
    ok('Presorted: the barcoded notice comes before those without a barcode', N.findIndex((f) => f[2] === A.n) < N.findIndex((f) => f[2] === B.n));
    ok('The trailer is still last', recs[recs.length - 1].startsWith('T|'));

    section('2. The flat file');
    r = await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual', layout: 'flat_csv', includeExtracted: true }, gloria);
    const rows = r.body.content.trim().split('\r\n'); const head = rows[0].split(',');
    const splitCsv = (t) => { const out = []; let cur = '', q = false; for (let i = 0; i < t.length; i++) { const ch = t[i]; if (q) { if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
    const line = splitCsv(rows.find((x) => x.includes(A.n)));
    ok('The flat file has the ESL, deferred rates, DPID and barcode columns', line[head.indexOf('esl')] === '180.00' && line[head.indexOf('deferred_rates')] === '320.00' && line[head.indexOf('dpid')] === '56439111' && /^[ADFT]{37}$/.test(line[head.indexOf('barcode')]));

    section('3. The print-ready batch');
    r = await raw(`/api/rates/notice-production/print?financialYearId=${year}&noticeType=annual`, gloria);
    const html = r.buf.toString();
    ok('Paper notices print a page each', r.status === 200 && (html.match(/<section class="notice">/g) || []).length >= 2);
    ok('…with the barcode above the address where there is a DPID', html.indexOf('Australia Post barcode') > -1 && html.indexOf('Australia Post barcode') < html.indexOf('12 Hill St'));
    ok('…and the WA lines: the ESL and the deferred rates', html.includes('emergency services levy included above is $180.00') && html.includes('Rates deferred on this land: $320.00'));
    await tdb.query(`UPDATE property.customer SET rates_notice_by_email=true, email='c2@example.com' WHERE id=$1`, [c2]);
    const html2 = (await raw(`/api/rates/notice-production/print?financialYearId=${year}&noticeType=annual`, gloria)).buf.toString();
    ok('A notice going by email is not in the paper batch', !html2.includes('3 Bay Rd'));
    r = await raw(`/api/rates/notice-production/print?financialYearId=${year}&noticeType=annual&format=pdf`, gloria);
    ok('The batch prints as a PDF for the mail house', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-');
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  WA NOTICE CONTENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
