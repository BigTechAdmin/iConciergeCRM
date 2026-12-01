/* =============================================================================
 * warebatetest.js: WA pensioner and senior rebates, and the claim to the State
 * (migration 0357; M06 WP01.03, WP01.04).
 *
 * A pensioner and a senior, each with rates and an Emergency Services Levy.
 * Their rebates are worked out with separate caps for the rates and the ESL,
 * the senior's pro rata from the day they became entitled. The council claims
 * both from the State; the State rejects one; it is corrected and resubmitted,
 * and the register reconciles what was granted, claimed and paid.
 *
 * Routes this suite names:
 *   GET  /api/rates/wa-rebates/concessions
 *   PUT  /api/rates/wa-rebates/concessions/:assessmentId
 *   GET  /api/rates/wa-rebates/claims
 *   POST /api/rates/wa-rebates/claims
 *   POST /api/rates/wa-rebates/claims/:id/lodge
 *   GET  /api/rates/wa-rebates/claims/:id/file
 *   POST /api/rates/wa-rebates/claims/:id/response
 *   POST /api/rates/wa-rebates/lines/:id/correct
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_warebatetest';
const PORT = 4265;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;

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
  console.log('LGERP WA rebate claim self-test, building a throwaway test database…');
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
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const fy = (await tdb.query(`SELECT id, code, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e FROM property.financial_year WHERE is_current`)).rows[0];

    /* Two assessments with this year's rates and an ESL line, and nothing else. */
    const [P, Sn] = (await tdb.query(`SELECT id, assessment_number AS n FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 2`)).rows;
    const gen = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    const esl = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method, jurisdiction) VALUES ('ESL-CAT1','Emergency Services Levy','esl','fixed','WA') RETURNING id`);
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id IN ($1,$2) AND financial_year_id=$3`, [P.id, Sn.id, fy.id]);
    for (const [a, rates, levy] of [[P, 1600, 300], [Sn, 1000, 200]]) {
      await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount, rebate_eligible) VALUES ($1,$2,$3,$4,true)`, [a.id, fy.id, gen, rates]);
      await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount, rebate_eligible) VALUES ($1,$2,$3,$4,false)`, [a.id, fy.id, esl, levy]);
    }

    section('1. Turning the WA rebates on, with this year\'s caps');
    r = await api('PUT', `/api/rates/wa-rebates/concessions/${P.id}`, { rebateCode: 'WA-PEN', holder: 'Pat Pensioner', cardType: 'pensioner_concession', cardNumber: '123456789A', from: fy.s }, gloria);
    ok('A WA rebate cannot be given before the council turns it on', r.status === 400 && /turned on/.test(msgOf(r)), msgOf(r));
    await tdb.query(`UPDATE property.rate_rebate SET is_active=true, max_amount=750, esl_max_amount=100 WHERE code IN ('WA-PEN','WA-SEN')`);
    r = await api('PUT', `/api/rates/wa-rebates/concessions/${P.id}`, { rebateCode: 'WA-PEN', holder: 'Pat Pensioner', cardType: 'pensioner_concession', cardNumber: '12', from: fy.s }, gloria);
    ok('A card number that is not one is refused', r.status === 400 && /card number/.test(msgOf(r)));

    section('2. The rebate, with its two caps');
    r = await api('PUT', `/api/rates/wa-rebates/concessions/${P.id}`, { rebateCode: 'WA-PEN', holder: 'Pat Pensioner', cardType: 'pensioner_concession', cardNumber: '123 456 789a', from: fy.s }, gloria);
    ok('The pensioner\'s rates rebate is half the rates, capped at $750', r.status === 200 && near(r.body.ratesRebate, 750), JSON.stringify(r.body));
    ok('…and the ESL rebate is half the levy, capped separately at $100: a charge of the ESL kind is the ESL', near(r.body.eslRebate, 100));
    ok('…recorded on the charges as wholly the State\'s, so the bill drops by $850', near(await val(`SELECT sum(rebate_gov) FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [P.id, fy.id]), 850)
      && near(await val(`SELECT sum(rebate_council) FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [P.id, fy.id]), 0));
    /* The senior became entitled part way through the year: pro rata. */
    const days = (Date.parse(fy.e) - Date.parse(fy.s)) / 86400000 + 1;
    const from = new Date(Date.parse(fy.s) + Math.floor(days / 2) * 86400000).toISOString().slice(0, 10);
    const factor = ((Date.parse(fy.e) - Date.parse(from)) / 86400000 + 1) / days;
    r = await api('PUT', `/api/rates/wa-rebates/concessions/${Sn.id}`, { rebateCode: 'WA-SEN', holder: 'Sam Senior', cardType: 'seniors', cardNumber: 'S9988776', from }, gloria);
    ok('The senior\'s quarter of the rates and the ESL runs from the day they became entitled', r.status === 200 && near(r.body.ratesRebate, Math.round(250 * factor * 100) / 100) && near(r.body.eslRebate, Math.round(50 * factor * 100) / 100), `${JSON.stringify(r.body)} factor ${factor.toFixed(4)}`);
    r = await api('GET', '/api/rates/wa-rebates/concessions', null, gloria);
    const pat = r.body.rows.find((x) => x.id === P.id);
    ok('The concessions list shows each, the card masked to its last four', r.status === 200 && r.body.rows.length === 2 && pat.cardNumber === '•••789A' && pat.cardLabel === 'Pensioner Concession Card' && pat.claimStatus === 'unclaimed');
    ok('The card number is stored as printed, without spaces', (await val(`SELECT concession_card_number FROM property.rate_assessment WHERE id=$1`, [P.id])) === '123456789A');

    section('3. Claiming from the State');
    r = await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id }, gloria);
    ok('A claim is made for both', r.status < 300 && r.body.lineCount === 2 && r.body.claimNumber === `WAR-${fy.code}-001`, msgOf(r));
    const claim1 = r.body.claimId;
    const total1 = r.body.ratesTotal + r.body.eslTotal;
    r = await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id }, gloria);
    ok('Nobody is claimed twice', r.status === 400 && /already been claimed/.test(msgOf(r)));
    r = await api('POST', `/api/rates/wa-rebates/claims/${claim1}/response`, { content: 'line,status\n1,accepted' }, gloria);
    ok('A response cannot be recorded before the claim is lodged', r.status === 400);
    r = await api('POST', `/api/rates/wa-rebates/claims/${claim1}/lodge`, {}, gloria);
    const rows = String(r.body?.content || '').trim().split('\r\n');
    ok('Lodging gives the claim file: a line per assessment, the ESL apart from the rates, and a total', r.status === 200 && rows.length === 4 && rows[0].includes('esl_rebate') && rows[3].startsWith('TOTAL') && near(rows[3].split(',').pop(), total1), rows[3]);
    ok('…with the card number in full for the State, and the file\'s hash kept', rows[1].includes('123456789A') && /^[0-9a-f]{64}$/.test(r.body.sha256));
    r = await api('POST', `/api/rates/wa-rebates/claims/${claim1}/lodge`, {}, gloria);
    ok('A claim is lodged once', r.status === 400 && /Download its file/.test(msgOf(r)));
    r = await api('GET', `/api/rates/wa-rebates/claims/${claim1}/file`, null, gloria);
    ok('…and its file can be downloaded again', r.status === 200 && r.body.content.includes('Sam Senior'));

    section('4. The State rejects one, and it is put right');
    const resp = `line,status,reason_code,reason,amount_paid\r\n1,accepted,,,850.00\r\n2,rejected,C04,"Card number not found on Centrelink records",\r\n9,accepted,,,1`;
    r = await api('POST', `/api/rates/wa-rebates/claims/${claim1}/response`, { content: resp }, gloria);
    ok('The response is matched line by line', r.status === 200 && r.body.accepted === 1 && r.body.rejected === 1 && r.body.problems.length === 1, JSON.stringify(r.body));
    r = await api('GET', '/api/rates/wa-rebates/claims', null, gloria);
    const rej = r.body.rejections[0];
    ok('The register lists the rejection with the State\'s reason', r.status === 200 && r.body.rejections.length === 1 && rej.reasonCode === 'C04' && /Centrelink/.test(rej.reason) && rej.cardLabel === 'WA Seniors Card');
    ok('…and reconciles: granted, claimed, held back and paid', near(r.body.reconciliation.granted, total1) && near(r.body.reconciliation.paid, 850) && near(r.body.reconciliation.heldBack, rej.amount) && near(r.body.reconciliation.owedByState, 0), JSON.stringify(r.body.reconciliation));
    r = await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id, kind: 'resubmission' }, gloria);
    ok('Nothing is resubmitted until it has been corrected', r.status === 400 && /corrected/.test(msgOf(r)));
    const acceptedLine = await val(`SELECT id FROM property.wa_rebate_claim_line WHERE claim_id=$1 AND line_no=1`, [claim1]);
    ok('An accepted line cannot be corrected', (await api('POST', `/api/rates/wa-rebates/lines/${acceptedLine}/correct`, { cardNumber: '000000' }, gloria)).status === 400);
    r = await api('POST', `/api/rates/wa-rebates/lines/${rej.id}/correct`, { cardNumber: 'S9988771' }, gloria);
    ok('The rejected line is corrected with the right card number', r.status === 200 && r.body.status === 'corrected');
    ok('…which fixes the assessment too, so next year\'s claim is right', (await val(`SELECT concession_card_number FROM property.rate_assessment WHERE id=$1`, [Sn.id])) === 'S9988771');
    r = await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id, kind: 'resubmission' }, gloria);
    ok('A resubmission batch takes the corrected line', r.status < 300 && r.body.kind === 'resubmission' && r.body.lineCount === 1 && r.body.claimNumber === `WAR-${fy.code}-002`, msgOf(r));
    const claim2 = r.body.claimId;
    ok('…and the old line says where it went', (await val(`SELECT l.status || '/' || (SELECT c.claim_number FROM property.wa_rebate_claim_line n JOIN property.wa_rebate_claim c ON c.id=n.claim_id WHERE n.id=l.resubmitted_in) FROM property.wa_rebate_claim_line l WHERE l.id=$1`, [rej.id])) === `resubmitted/WAR-${fy.code}-002`);
    await api('POST', `/api/rates/wa-rebates/claims/${claim2}/lodge`, {}, gloria);
    r = await api('POST', `/api/rates/wa-rebates/claims/${claim2}/response`, { content: `assessment_number,status,amount_paid\n${Sn.n},accepted,${rej.amount}` }, gloria);
    ok('The State accepts the resubmission', r.status === 200 && r.body.accepted === 1);
    r = await api('GET', '/api/rates/wa-rebates/claims', null, gloria);
    ok('The year reconciles to nothing outstanding', r.body.rejections.length === 0 && near(r.body.reconciliation.notYetClaimed, 0) && near(r.body.reconciliation.paid, total1) && near(r.body.reconciliation.owedByState, 0), JSON.stringify(r.body.reconciliation));

    section('5. Withdrawing a rebate the ratepayer was not entitled to');
    await tdb.query(`UPDATE property.wa_rebate_claim_line SET status='rejected', rejection_reason='Not a WA resident' WHERE claim_id=$1`, [claim2]);
    const line2 = await val(`SELECT id FROM property.wa_rebate_claim_line WHERE claim_id=$1`, [claim2]);
    r = await api('POST', `/api/rates/wa-rebates/lines/${line2}/correct`, { withdraw: true }, gloria);
    ok('A rejected claim can be withdrawn, which takes the rebate off the assessment', r.status === 200 && r.body.status === 'withdrawn'
      && (await val(`SELECT rebate_id FROM property.rate_assessment WHERE id=$1`, [Sn.id])) === null
      && near(await val(`SELECT COALESCE(sum(rebate_amount),0) FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [Sn.id, fy.id]), 0));

    section('6. Who may');
    const role = (await api('POST', '/api/roles', { name: 'WA rebate officer', permissions: ['rates.view', 'rates.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'waofficer', password: 'copper-kettle-marigold-4', displayName: 'waofficer', roleId: role, mustChangePassword: false }, gloria);
    const officer = (await api('POST', '/api/auth/login', { username: 'waofficer', password: 'copper-kettle-marigold-4' })).body?.token;
    const reg = await api('GET', '/api/rates/wa-rebates/claims', null, officer);
    ok('A rates officer can read the claim register', reg.status === 200, `${reg.status} ${msgOf(reg)} tok=${!!officer}`);
    ok('…but giving a concession, which changes a bill, needs rates configuration', (await api('PUT', `/api/rates/wa-rebates/concessions/${P.id}`, { rebateCode: null }, officer)).status === 403);
    ok('…and so does claiming money from the State', (await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id }, officer)).status === 403);
    ok('Every claim line is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='wa_rebate_claim_line'`)) >= 3);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  WA REBATE CLAIM RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
