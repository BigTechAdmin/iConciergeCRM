/* =============================================================================
 * noticeprodtest.js: rates notices through a notice production supplier
 * (migration 0355; M06 WP01.01 and WP01.27).
 *
 * Out: the print file for annual and instalment notices, in the record layout
 * and the flat CSV, with the email choice carried. Back: the supplier's status
 * file and each notice's PDF, matched by notice number. Then the ratepayer opens
 * their own notice in the resident app, and nobody else can.
 *
 * Routes this suite names:
 *   POST /api/rates/notices/generate
 *   POST /api/rates/notice-production/extract
 *   GET  /api/rates/notice-production/runs
 *   POST /api/rates/notice-production/status
 *   POST /api/rates/notice-production/documents
 *   GET  /api/rates/notice-production/returns
 *   POST /api/rates/notice-production/customers/:id/delivery
 *   GET  /api/portal/assessments/:id/notices
 *   GET  /api/portal/rate-notices/:id/document
 *   GET  /api/portal/rates-notice-delivery
 *   POST /api/portal/rates-notice-delivery
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_noticeprodtest';
const PORT = 4263;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function raw(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  return fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
}
async function api(method, p, body, tok) {
  const r = await raw(method, p, body, tok);
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const PDF = (s) => Buffer.from(`%PDF-1.4\n% ${s}\n%%EOF\n`, 'latin1').toString('base64');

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
  console.log('LGERP notice production self-test, building a throwaway test database…');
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
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const year = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    /* A ratepayer with a postal address, who will ask for email later. */
    const asmt = (await tdb.query(
      `SELECT ra.id, ra.assessment_number, ra.property_id
         FROM property.rate_assessment ra
        WHERE ra.status='active' AND ra.property_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id AND ac.financial_year_id=$1)
        ORDER BY ra.assessment_number LIMIT 1`, [year])).rows[0];
    if (asmt) {
      asmt.cust = await val(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
      await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [asmt.id, asmt.cust]);
    }
    ok('The sample council has a levied assessment with a ratepayer', !!asmt);
    await tdb.query(`UPDATE property.customer SET postal_line1='PO Box 12', postal_suburb='Narrogin', postal_state='WA', postal_postcode='6312', email='ratepayer.np@example.com' WHERE id=$1`, [asmt.cust]);

    section('1. The print file');
    let r = await api('POST', '/api/rates/notices/generate', { financialYearId: year, noticeType: 'annual' }, gloria);
    ok('Annual notices are raised', r.status < 300 && r.body.generated > 0, JSON.stringify(r.body));
    const raised = r.body.generated;
    r = await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual' }, gloria);
    ok('The annual notices are extracted for the supplier', r.status === 200 && r.body.noticeCount === raised, msgOf(r));
    const recs = r.body.content.trim().split('\r\n');
    const N = recs.filter((x) => x.startsWith('N|')), L = recs.filter((x) => x.startsWith('L|')), T = recs[recs.length - 1].split('|');
    ok('…a header, one N record per notice and a trailer', recs[0].startsWith('H|LGERP|DEMO|') && N.length === raised && T[0] === 'T' && Number(T[1]) === raised);
    ok('…the trailer carries the line count and the total due, so the supplier can prove it has the whole run', Number(T[2]) === L.length && Number(T[3]).toFixed(2) === Number(r.body.total).toFixed(2));
    const mine = N.map((x) => x.split('|')).find((f) => f[2] === asmt.assessment_number);
    ok('…the notice carries the postal address and goes by post', !!mine && mine[7] === 'PO Box 12' && mine[9] === 'Narrogin' && mine[11] === '6312' && mine[13] === 'P', mine && mine.slice(0, 16).join('|'));
    ok('…with every charge line of the year and the BPAY reference', L.some((x) => x.split('|')[1] === mine[1]) && mine[25] === asmt.assessment_number);
    ok('No field can break the record layout: no stray delimiter or line break', recs.every((x) => !/\r|\n/.test(x)) && N.every((x) => x.split('|').length === 27));
    ok('The run is recorded with its hash', /^[0-9a-f]{64}$/.test(r.body.sha256) && Number(await val(`SELECT count(*) FROM property.notice_extract_run WHERE file_sha256=$1`, [r.body.sha256])) === 1);
    r = await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual' }, gloria);
    ok('A second extract does not send the same notices twice', r.status === 400 && /already been extracted/.test(msgOf(r)), msgOf(r));

    section('2. The ratepayer chooses email');
    r = await api('POST', `/api/rates/notice-production/customers/${asmt.cust}/delivery`, { byEmail: true }, gloria);
    ok('A rates officer records a ratepayer\'s choice of email', r.status === 200 && r.body.byEmail === true);
    r = await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual', includeExtracted: true, layout: 'flat_csv' }, gloria);
    ok('The flat CSV layout is offered, and can resend a run', r.status === 200 && r.body.layout === 'flat_csv' && r.body.byEmail >= 1, msgOf(r));
    const rows = r.body.content.trim().split('\r\n');
    const head = rows[0].split(',');
    const splitCsv = (x) => { const out = []; let f = '', q = false; for (let i = 0; i < x.length; i++) { const c = x[i]; if (q) { if (c === '"') { if (x[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ',') { out.push(f); f = ''; } else f += c; } out.push(f); return out; };
    const line = splitCsv(rows.slice(1).find((x) => x.includes(asmt.assessment_number)));
    ok('…the notice now goes by email, to the ratepayer\'s address', line[head.indexOf('delivery')] === 'email' && line[head.indexOf('email')] === 'ratepayer.np@example.com');
    ok('…and it says Annual, with the instalments in their own columns', line[head.indexOf('notice_type')] === 'Annual' && head.includes('instalment_4_amount'));
    r = await api('GET', '/api/rates/notice-production/runs', null, gloria);
    ok('Both runs are listed', r.status === 200 && r.body.length === 2);

    section('3. What the supplier sends back');
    const numbers = await tdb.query(`SELECT notice_number FROM property.rate_notice WHERE notice_type='annual' ORDER BY notice_number`);
    const myNum = await val(`SELECT notice_number FROM property.rate_notice WHERE assessment_id=$1 AND notice_type='annual'`, [asmt.id]);
    const other = numbers.rows.map((x) => x.notice_number).find((x) => x !== myNum);
    const status = `notice_number,status,channel,date,note\r\n${myNum},emailed,email,2026-11-01,\r\n${other},returned,mail,2026-11-01,"Left address, no forwarding"\r\nNOPE-1,printed,mail,2026-11-01,\r\n${other},teleported,mail,,`;
    r = await api('POST', '/api/rates/notice-production/status', { fileName: 'zipform-status.csv', content: status }, gloria);
    ok('The status file is matched notice by notice', r.status === 200 && r.body.matched === 2 && r.body.unmatched === 2, JSON.stringify(r.body));
    ok('…a notice number LGERP never issued, and a status it does not know, are both reported', r.body.problems.some((p) => p.noticeNumber === 'NOPE-1') && r.body.problems.some((p) => /teleported/.test(p.problem)));
    ok('…the emailed notice is marked sent', (await val(`SELECT production_status||'/'||status FROM property.rate_notice WHERE notice_number=$1`, [myNum])) === 'emailed/sent');
    ok('…and returned mail is kept with its reason, for the rates officer to follow up', (await val(`SELECT production_status||'/'||production_note FROM property.rate_notice WHERE notice_number=$1`, [other])) === 'returned/Left address, no forwarding');
    r = await api('POST', '/api/rates/notice-production/documents', { fileName: `notice-${myNum}.pdf`, dataBase64: Buffer.from('not a pdf').toString('base64') }, gloria);
    ok('A file that is not a PDF is refused', r.status === 400 && /not a PDF/.test(msgOf(r)));
    r = await api('POST', '/api/rates/notice-production/documents', { fileName: 'mystery.pdf', dataBase64: PDF('x') }, gloria);
    ok('A PDF that names no notice is refused, and says how to name it', r.status === 400 && /notice number/.test(msgOf(r)));
    r = await api('POST', '/api/rates/notice-production/documents', { fileName: `Zipform_${myNum}_2026.pdf`, dataBase64: PDF('my notice') }, gloria);
    ok('The notice PDF is matched by the number in its file name', r.status === 200 && r.body.noticeNumber === myNum, msgOf(r));
    ok('…and filed against the assessment as a rates notice', (await val(`SELECT entity_code||'/'||field_code FROM property.attachment WHERE id=$1`, [r.body.attachmentId])) === 'rate_assessment/rates_notice');
    r = await api('GET', '/api/rates/notice-production/returns', null, gloria);
    ok('Every return is logged', r.status === 200 && r.body.some((x) => x.kind === 'status' && x.matched === 2) && r.body.some((x) => x.kind === 'documents'));

    section('4. The ratepayer, in the resident app');
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [asmt.property_id, asmt.cust]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
                     VALUES ($1,'ratepayer.np@example.com', crypt('Pebble-Harbour-77', gen_salt('bf',10)), true, now())`, [asmt.cust]);
    const res = (await api('POST', '/api/portal/login', { email: 'ratepayer.np@example.com', password: 'Pebble-Harbour-77' })).body?.token;
    const stranger = (await api('POST', '/api/portal/register', { email: 'stranger.np@example.com', password: 'Gravel-Lantern-58', firstName: 'Stan', lastName: 'Ger' })).body?.token;
    ok('The ratepayer and a stranger sign in to the resident app', !!res && !!stranger);
    r = await api('GET', `/api/portal/assessments/${asmt.id}/notices`, null, res);
    const n = r.body?.find((x) => x.noticeNumber === myNum);
    ok('The ratepayer sees their notice, with its document', r.status === 200 && !!n && n.hasDocument === true && n.delivery === 'email', JSON.stringify(r.body).slice(0, 200));
    const doc = await raw('GET', `/api/portal/rate-notices/${n.id}/document`, null, res);
    const bytes = Buffer.from(await doc.arrayBuffer()).toString('latin1');
    ok('…and opens the PDF the supplier produced', doc.status === 200 && doc.headers.get('content-type') === 'application/pdf' && bytes.includes('my notice'));
    ok('The stranger cannot list the ratepayer\'s notices', (await api('GET', `/api/portal/assessments/${asmt.id}/notices`, null, stranger)).status === 403);
    const s1 = await api('GET', `/api/portal/rate-notices/${n.id}/document`, null, stranger);
    const s2 = await api('GET', '/api/portal/rate-notices/00000000-0000-0000-0000-000000000000/document', null, stranger);
    ok('…nor open the PDF, and is told the same as for a notice that does not exist', s1.status === 404 && s2.status === 404 && msgOf(s1) === msgOf(s2));
    r = await api('GET', '/api/portal/rates-notice-delivery', null, res);
    ok('The ratepayer sees they get their notices by email', r.status === 200 && r.body.byEmail === true && r.body.hasEmail === true);
    r = await api('POST', '/api/portal/rates-notice-delivery', { byEmail: false }, res);
    ok('…and switches back to post themselves', r.status < 300 && r.body.byEmail === false && (await val(`SELECT rates_notice_by_email FROM property.customer WHERE id=$1`, [asmt.cust])) === false);
    r = await api('POST', '/api/portal/rates-notice-delivery', { byEmail: true }, stranger);
    ok('The stranger\'s choice changes only the stranger\'s record', r.status < 300 && (await val(`SELECT rates_notice_by_email FROM property.customer WHERE id=$1`, [asmt.cust])) === false);

    section('5. Who may');
    const role = (await api('POST', '/api/roles', { name: 'Rates reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'ratesreader', password: 'copper-kettle-marigold-4', displayName: 'ratesreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'ratesreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Reading the runs needs only rates.view', (await api('GET', '/api/rates/notice-production/runs', null, reader)).status === 200);
    ok('Making a print file of every ratepayer\'s name and address needs rates.edit', (await api('POST', '/api/rates/notice-production/extract', { financialYearId: year, noticeType: 'annual', includeExtracted: true }, reader)).status === 403);
    ok('Every run is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='notice_extract_run'`)) >= 2);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  NOTICE PRODUCTION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
