/* =============================================================================
 * settlementtest.js: settlement statements worded and laid out for the
 * council's state, the WA response to orders and requisitions (migration
 * 0367; M06 WP01.17).
 *
 * Routes this suite names:
 *   GET  /api/rates/settlement/wording
 *   PUT  /api/rates/settlement/wording
 *   GET  /api/rates/settlement/assessments/:id
 *   GET  /api/rates/settlement/assessments/:id/print
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_settlementtest';
const PORT = 4275;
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
  console.log('LGERP settlement statement self-test, building a throwaway test database…');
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
    const raw = async (p, tok) => { const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } }); return { status: r.status, type: r.headers.get('content-type') || '', buf: Buffer.from(await r.arrayBuffer()) }; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const fy = (await tdb.query(`SELECT id, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e FROM property.financial_year WHERE is_current`)).rows[0];
    const settle = new Date(Date.parse(fy.s) + 200 * 86400000).toISOString().slice(0, 10);
    const A = (await tdb.query(`SELECT ra.id, ra.property_id AS pid, ra.assessment_number AS n FROM property.rate_assessment ra WHERE ra.status='active' AND ra.property_id IS NOT NULL ORDER BY ra.assessment_number LIMIT 1`)).rows[0];
    const ESL = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method) VALUES ('ESL-S','Emergency Services Levy','esl','fixed') RETURNING id`);
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount) VALUES ($1,$2,$3,250)`, [A.id, fy.id, ESL]);
    await tdb.query(`INSERT INTO property.rate_deferment (assessment_id, financial_year_id, kind, amount, reason) VALUES ($1,$2,'deferred',400,'Pensioner deferment')`, [A.id, fy.id]);
    await tdb.query(`UPDATE property.property SET landgate_valuation_number='LG-1234567' WHERE id=$1`, [A.pid]);
    const ot = await val(`SELECT id FROM property.order_type WHERE code='LG_ANIMALS'`);
    await tdb.query(`INSERT INTO property.regulatory_order (order_number, order_type_id, stage, act, provision, requires_what, property_id, recipient_name, given_at, comply_by, reasons, terms) VALUES
      ('ORD-OPEN', $1, 'given', 'lg_act', 's 3.25', 'Clear the overgrown vegetation', $2, 'Hidden Recipient', now(), current_date + 30, 'Fire risk', 'Clear within 30 days'),
      ('ORD-DONE', $1, 'given', 'lg_act', 's 3.25', 'Remove the rubbish', $2, 'Other Recipient', now(), current_date + 30, 'Amenity', 'Remove within 30 days')`, [ot, A.pid]);
    await tdb.query(`UPDATE property.regulatory_order SET complied_at=now(), compliance='complied' WHERE order_number='ORD-DONE'`);
    await tdb.query(`UPDATE platform.council SET jurisdiction='WA'`);
    const asmt = (await api('GET', `/api/rates/assessments/${A.id}`, null, gloria)).body;

    section('1. A Western Australian council answers orders and requisitions');
    r = await api('GET', `/api/rates/settlement/assessments/${A.id}?settlementDate=${settle}&reference=SA-77`, null, gloria);
    ok('The layout follows the council\'s state: WA', r.status === 200 && r.body.layout === 'WA', msgOf(r));
    const s = r.body;
    ok('It carries this year\'s ESL', near(s.currentYear.esl, 250));
    ok('…the rates deferred on the land', near(s.deferred, 400));
    ok('…and what is payable at settlement includes them', near(s.payableAtSettlement, Math.max(0, Number(asmt.balance)) + 400), `${s.payableAtSettlement}`);
    ok('The apportionment is for the settlement date', s.apportionment.settlementDate === settle && near(s.apportionment.totals.vendor + s.apportionment.totals.purchaser, s.apportionment.totals.annual));
    ok('An order not complied with is listed; a complied one is not', s.orders.some((o) => o.orderNumber === 'ORD-OPEN' && o.act === 'Local Government Act 1995') && !s.orders.some((o) => o.orderNumber === 'ORD-DONE'), JSON.stringify(s.orders.map((o) => o.orderNumber)));
    ok('…and the person it was given to is not named', !JSON.stringify(s).includes('Hidden Recipient'));
    r = await raw(`/api/rates/settlement/assessments/${A.id}/print?settlementDate=${settle}&reference=SA-77`, gloria);
    const html = r.buf.toString();
    ok('The printed response is headed as a response to orders and requisitions', r.status === 200 && html.includes('Response to orders and requisitions') && html.includes('SA-77'));
    ok('…with the WA wording: the Local Government Act 1995, the ESL Act and the deferment Act', html.includes('Local Government Act 1995') && html.includes('Fire and Emergency Services Act 1998') && html.includes('Rates and Charges (Rebates and Deferments) Act 1992'));
    ok('…the Landgate valuation number', html.includes('LG-1234567'));
    ok('…and, while the wording is unconfirmed, a draft notice', html.includes('Draft wording'));
    ok('No dashes in the printed wording', !/[–—]/.test(html.replace(/<style[\s\S]*?<\/style>/, '')));
    r = await raw(`/api/rates/settlement/assessments/${A.id}/print?settlementDate=${settle}&format=pdf`, gloria);
    ok('It prints as a PDF too', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-');
    r = await api('GET', `/api/rates/settlement/assessments/${A.id}?settlementDate=${fy.e.slice(0, 4)}-12-31`.replace(/\d{4}-12-31$/, String(Number(fy.e.slice(0, 4)) + 2) + '-12-31'), null, gloria);
    ok('A settlement date outside the rating year is refused', r.status === 400);

    section('2. The council confirms its wording');
    const role = (await api('POST', '/api/roles', { name: 'Settlement reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'setreader', password: 'copper-kettle-marigold-4', displayName: 'setreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'setreader', password: 'copper-kettle-marigold-4' })).body?.token;
    const w = (await api('GET', '/api/rates/settlement/wording', null, reader)).body;
    ok('Eight WA paragraphs, all unconfirmed', w.layout === 'WA' && w.sections.length === 8 && w.sections.every((x) => !x.confirmed));
    r = await api('PUT', '/api/rates/settlement/wording', { ...w.sections[0], confirmed: true }, reader);
    ok('Confirming wording needs rates configuration', r.status === 403);
    for (const x of w.sections) await api('PUT', '/api/rates/settlement/wording', { id: x.id, heading: x.heading, body: x.sectionKey === 'validity' ? x.body + ' Our office can be reached on 08 9000 0000.' : x.body, confirmed: true }, gloria);
    const html2 = (await raw(`/api/rates/settlement/assessments/${A.id}/print?settlementDate=${settle}`, gloria)).buf.toString();
    ok('Once every paragraph is confirmed the draft notice goes, and the council\'s own words print', !html2.includes('Draft wording') && html2.includes('08 9000 0000'));

    section('3. The NSW layout');
    r = await raw(`/api/rates/settlement/assessments/${A.id}/print?settlementDate=${settle}&layout=NSW`, gloria);
    const nsw = r.buf.toString();
    ok('Asked for, the NSW statement refers to the section 603 certificate', nsw.includes('Settlement statement') && nsw.includes('section 603 of the Local Government Act 1993'));
    ok('…and does not carry the WA deferred rates or ESL paragraphs', !nsw.includes('Rebates and Deferments') && !nsw.includes('Fire and Emergency Services Act'));
    await tdb.query(`UPDATE platform.council SET jurisdiction='NSW'`);
    ok('A NSW council gets the NSW layout without asking', (await api('GET', `/api/rates/settlement/assessments/${A.id}?settlementDate=${settle}`, null, gloria)).body.layout === 'NSW');
    ok('An unknown layout is refused', (await api('GET', `/api/rates/settlement/assessments/${A.id}?settlementDate=${settle}&layout=QLD`, null, gloria)).status === 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  SETTLEMENT STATEMENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
