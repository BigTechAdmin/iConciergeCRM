/* =============================================================================
 * LGERP Fees & Charges self-test.
 *
 * Builds a throwaway database, then proves the fees module end to end:
 *   • a cross-module fee catalogue is seeded with this year's amounts;
 *   • create / edit / delete-if-unused a fee; set a year's amount;
 *   • quote a flat, a per-unit (x qty) and a bond fee, with GST split correctly;
 *   • raise a fee charge (incl. discount / waiver) — the payment link point;
 *   • an in-use fee can't be deleted; a category with fees can't be deleted;
 *   • roll fees forward into the next year with indexation (auto-create the year).
 *
 * Run it with Test.bat (recommended) or:  node feestest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_feestest';
const PORT = 4114;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Fees & Charges self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => Object.values((await tdb.query(q, p)).rows[0] || {})[0];
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const D = (p) => api('DELETE', p, null, tok);

  try {
    section('1. Catalogue is seeded across modules');
    const years = (await G('/api/fees/financial-years')).body || [];
    const curYear = years.find((y) => y.isCurrent);
    ok('Financial years load with a current year', years.length >= 1 && !!curYear);
    let fees = (await G('/api/fees/fees')).body || [];
    ok('A cross-module fee catalogue is seeded', fees.length >= 12 && new Set(fees.map((f) => f.moduleCode)).size >= 5, `${fees.length} fees`);
    ok('Fees carry a current-year amount', fees.filter((f) => f.amount != null).length >= 12);
    ok('Flat, per-unit and bond fee kinds are present', ['flat', 'per_unit', 'bond'].every((k) => fees.some((f) => f.feeKind === k)));
    const cats = (await G('/api/fees/categories')).body || [];
    ok('Fee categories are seeded and grouped by module', cats.length >= 5 && cats.every((c) => c.name));

    section('2. Quotes — GST split, per-unit multiply, bonds');
    const certFee = fees.find((f) => f.feeCode === 'CERT_10_7_2');   // flat, GST-free 67.00
    const hallHr = fees.find((f) => f.feeCode === 'HALL_HIRE_HR');   // per_unit, GST, 27.50/hr
    const bond = fees.find((f) => f.feeCode === 'HALL_BOND');        // bond 500.00
    let q = (await G(`/api/fees/quote?feeId=${certFee.id}&quantity=1`)).body;
    ok('GST-free flat fee: total = amount, no GST', near(q.total, 67) && near(q.gstAmount, 0) && near(q.netAmount, 67));
    q = (await G(`/api/fees/quote?feeId=${hallHr.id}&quantity=4`)).body;
    ok('Per-unit fee multiplies by quantity (4 × 27.50 = 110)', near(q.total, 110) && q.quantity === 4);
    ok('GST-inclusive fee splits out GST (110 → 10.00 GST, 100.00 net)', near(q.gstAmount, 10) && near(q.netAmount, 100));
    q = (await G(`/api/fees/quote?feeId=${bond.id}&quantity=1`)).body;
    ok('Bond quotes as a bond with no GST', q.isBond === true && near(q.gstAmount, 0) && near(q.total, 500));

    section('3. Raise fee charges (the payment link point)');
    let r = await P('/api/fees/charges', { feeId: hallHr.id, quantity: 4, regarding: 'Booking Reference No: 661', moduleCode: 'bookings' });
    ok('Raise a per-unit charge', r.status < 300 && !!r.body.chargeNumber, `#${r.body?.chargeNumber}`);
    ok('Charge stores net + GST + total correctly', near(r.body.netAmount, 100) && near(r.body.gstAmount, 10) && near(r.body.total, 110));
    ok('A charge number is minted (FC-prefixed)', String(r.body.chargeNumber).startsWith('FC'));
    // bond charge
    r = await P('/api/fees/charges', { feeId: bond.id, regarding: 'Booking Reference No: 661 (bond)', moduleCode: 'bookings' });
    ok('Raise a refundable bond charge', r.status < 300 && r.body.isBond === true && near(r.body.total, 500));
    // discount
    r = await P('/api/fees/charges', { feeId: certFee.id, discountAmount: 17, regarding: 'Concession applied' });
    ok('A discount reduces the charge (67 - 17 = 50)', near(r.body.total, 50));
    // waiver
    const waivableFee = fees.find((f) => f.feeCode === 'RATES_ENQUIRY'); // allow_waiver true
    r = await P('/api/fees/charges', { feeId: waivableFee.id, waive: true, waiverReason: 'Community group', regarding: 'Waived' });
    ok('A waiver zeroes the charge and marks it waived', r.body.status === 'waived' && near(r.body.total, 0));
    // a fee that disallows waiver is not waived
    const noWaive = fees.find((f) => f.feeCode === 'CERT_10_7_2'); // allow_waiver false
    r = await P('/api/fees/charges', { feeId: noWaive.id, waive: true, regarding: 'Attempted waive' });
    ok('A non-waivable fee ignores the waive flag', r.body.status !== 'waived' && near(r.body.total, 67));
    const charges = (await G('/api/fees/charges')).body || [];
    ok('Charges list returns the raised charges', charges.length >= 5 && charges.some((c) => c.regarding === 'Booking Reference No: 661'));

    section('4. Manage fees (create / edit / protected delete)');
    r = await P('/api/fees/fees', { name: 'Test Photocopy Fee', moduleCode: 'general', feeKind: 'per_unit', unitLabel: 'per page', gstTreatment: 'gst', amount: 1.10 });
    const newFeeId = r.body.id;
    ok('Create a new fee with a current-year amount', r.status < 300 && !!newFeeId);
    ok('The amount was stored for the current year', near(await val(`SELECT amount FROM property.fee_schedule s JOIN property.financial_year fy ON fy.id=s.financial_year_id AND fy.is_current WHERE s.fee_id=$1`, [newFeeId]), 1.10));
    r = await P('/api/fees/fees', { id: newFeeId, name: 'Test Photocopy Fee', moduleCode: 'general', feeKind: 'per_unit', unitLabel: 'per page', gstTreatment: 'gst', isActive: false });
    ok('Edit a fee (deactivate)', (await val(`SELECT is_active FROM property.fee WHERE id=$1`, [newFeeId])) === false);
    r = await D(`/api/fees/fees/${newFeeId}`);
    ok('An unused fee can be deleted', r.status < 300 && (await val(`SELECT count(*) FROM property.fee WHERE id=$1`, [newFeeId])) === '0');
    r = await D(`/api/fees/fees/${hallHr.id}`);
    ok('A fee that has been charged is protected from deletion', r.status >= 400);
    // set amount
    r = await P(`/api/fees/fees/${certFee.id}/amount`, { financialYearId: curYear.id, amount: 70 });
    ok('Adjust a fee amount for a year', r.status < 300 && near(await val(`SELECT amount FROM property.fee_schedule s WHERE s.fee_id=$1 AND s.financial_year_id=$2`, [certFee.id, curYear.id]), 70));
    // category delete guard
    const usedCat = cats.find((c) => c.feeCount > 0);
    ok('A category with fees can\'t be deleted', !usedCat || (await D(`/api/fees/categories/${usedCat.id}`)).status >= 400);

    section('4b. Fee Modules register (iConcierge parity)');
    let mods = (await G('/api/fees/modules')).body || [];
    ok('Modules seeded (19 from the old fixed list)', mods.length >= 19, `got ${mods.length}`);
    ok('Service Requests module present', mods.some((m) => m.code === 'requests'));
    r = await P('/api/fees/modules', { name: 'Special Events' });
    const newMod = r.body?.id;
    ok('Create a fee module', r.status < 300 && !!newMod);
    ok('New module code slugified', (await val(`SELECT code FROM property.fee_module WHERE id=$1`, [newMod])) === 'special_events');
    r = await P('/api/fees/modules', { id: newMod, name: 'Special Events & Markets', sortOrder: 55 });
    ok('Edit a fee module description', (await val(`SELECT name FROM property.fee_module WHERE id=$1`, [newMod])) === 'Special Events & Markets');
    // a fee that uses the module blocks deletion
    r = await P('/api/fees/fees', { name: 'Market Stall Fee', moduleId: newMod, feeKind: 'flat', gstTreatment: 'gst' });
    const stallFee = r.body.id;
    ok('Create a fee against the new module (by moduleId)', r.status < 300 && !!stallFee);
    ok('Fee stored module_code from the module', (await val(`SELECT module_code FROM property.fee WHERE id=$1`, [stallFee])) === 'special_events');
    ok('A module in use can\'t be deleted', (await D(`/api/fees/modules/${newMod}`)).status >= 400);
    await D(`/api/fees/fees/${stallFee}`);
    ok('An empty module can be deleted', (await D(`/api/fees/modules/${newMod}`)).status < 300 && (await val(`SELECT count(*) FROM property.fee_module WHERE id=$1`, [newMod])) === '0');

    section('4c. Fee For Financial Year line (GL, ex/GST/inc, pensioner, bond)');
    const glList = (await G('/api/fees/gl-numbers')).body || [];
    ok('GL number options serve (income/liability accounts)', Array.isArray(glList) && glList.length >= 1);
    r = await P('/api/fees/fees', { name: 'FY line fee', moduleCode: 'requests', feeKind: 'flat', gstTreatment: 'gst' });
    const fyFee = r.body.id;
    r = await P(`/api/fees/fees/${fyFee}/schedule`, { financialYearId: curYear.id, glCode: 'GL', glNumber: glList[0]?.code || '4400', startDate: '2026-08-20', endDate: '2027-10-28', amountExGst: 55, gstAmount: 5, amountIncGst: 60, pensionerDiscount: 10, bond: 200 });
    ok('Save a full FY fee line', r.status < 300, `status ${r.status}`);
    const sch = (await tdb.query(`SELECT gl_code, gl_number, start_date::text sd, end_date::text ed, amount, amount_ex_gst ex, gst_amount gst, amount_inc_gst inc, pensioner_discount pd, bond FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`, [fyFee, curYear.id])).rows[0];
    ok('GL code + number persisted', sch.gl_code === 'GL' && !!sch.gl_number, JSON.stringify(sch.gl_code));
    ok('Start/end dates persisted', sch.sd === '2026-08-20' && sch.ed === '2027-10-28', `${sch.sd}..${sch.ed}`);
    ok('Ex/GST/Inc persisted (55/5/60)', near(sch.ex, 55) && near(sch.gst, 5) && near(sch.inc, 60), JSON.stringify([sch.ex, sch.gst, sch.inc]));
    ok('Pensioner discount + bond persisted (10 / 200)', near(sch.pd, 10) && near(sch.bond, 200));
    ok('Legacy `amount` kept on the inc-GST total (60)', near(sch.amount, 60), `got ${sch.amount}`);
    // the fee then charges off the inc-GST total, as the engine has always done
    const fyq = (await G(`/api/fees/quote?feeId=${fyFee}&quantity=1`)).body;
    ok('Quote total is the inc-GST price (60)', near(fyq.total, 60), JSON.stringify(fyq));
    await D(`/api/fees/fees/${fyFee}`);

    section('5. Annual roll-forward with indexation (auto-create next year)');
    const beforeYears = ((await G('/api/fees/financial-years')).body || []).length;
    r = await P('/api/fees/roll-forward', { sourceFinancialYearId: curYear.id, createNext: true, indexationPercent: 10, roundTo: 0.01 });
    ok('Roll-forward creates the next year and copies fees', r.status < 300 && r.body.feesRolled >= 12 && !!r.body.targetYearId, `into ${r.body?.targetYear}, ${r.body?.feesRolled} fees`);
    const afterYears = ((await G('/api/fees/financial-years')).body || []).length;
    ok('The next financial year was auto-created', afterYears === beforeYears + 1);
    // 603 cert was 95.00 -> +10% = 104.50 in the new year
    const cert603 = fees.find((f) => f.feeCode === 'CERT_603');
    const newAmt = await val(`SELECT amount FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`, [cert603.id, r.body.targetYearId]);
    ok('Indexation applied (95.00 +10% = 104.50)', near(newAmt, 104.5), `got ${newAmt}`);
    // re-run without overwrite leaves them and reports skipped
    r = await P('/api/fees/roll-forward', { sourceFinancialYearId: curYear.id, targetFinancialYearId: r.body.targetYearId, indexationPercent: 50 });
    ok('Re-running without overwrite skips existing amounts', r.body.skipped >= 12 && r.body.feesRolled === 0);
    ok('Indexed amount unchanged on the skipped re-run', near(await val(`SELECT amount FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`, [cert603.id, r.body.targetYearId]), 104.5));

    section('6. Summary + access control');
    const sum = (await G('/api/fees/summary')).body;
    ok('Summary reports fees by module + charge totals', Array.isArray(sum.byModule) && sum.byModule.length >= 5 && sum.charges && n(sum.charges.count) >= 5);
    ok('Unauthenticated access is refused', (await api('GET', '/api/fees/fees')).status === 401);

    section('7. Composable fee structures — the Special Event Bins example');
    // The adopted fee items the structure draws its rates from.
    const mkFee = async (name, kind, gst, amount) => (await P('/api/fees/fees', { name, moduleCode: 'waste', feeKind: kind, gstTreatment: gst, amount })).body.id;
    const binHireFee = await mkFee('Special Event Bin Hire', 'per_unit', 'gst', 22);
    const collFee = await mkFee('Special Event Bin Collection', 'per_unit', 'gst', 45);
    const deliveryFee = await mkFee('Special Event Bins Delivery & Pickup', 'flat', 'gst', 60);
    const binBondFee = await mkFee('Special Event Bins Bond', 'bond', 'gst_free', 200);
    // Build the structure entirely through the API (as the builder UI would).
    const seb = (await P('/api/fees/structures', {
      code: 'SPECIAL_EVENT_BINS', name: 'Special Event Bins', moduleCode: 'waste',
      drivers: [{ key: 'bins', label: 'Number of bins', inputType: 'number', minValue: 1 }, { key: 'collections', label: 'Number of collections', inputType: 'number', minValue: 1 }],
      components: [
        { name: 'Bin hire', chargeType: 'per_unit', driverKey: 'bins', feeId: binHireFee },
        { name: 'Collection / admin charge', chargeType: 'per_unit', driverKey: 'collections', feeId: collFee },
        { name: 'Delivery & pickup', chargeType: 'flat', feeId: deliveryFee },
        { name: 'Bond', chargeType: 'bond', feeId: binBondFee },
      ],
    })).body;
    ok('A composable fee structure saves with drivers + components', seb.id && seb.drivers.length === 2 && seb.components.length === 4);
    // Price it for 14 bins over 3 collections.
    const qp = (await P(`/api/fees/structures/${seb.id}/preview`, { drivers: { bins: 14, collections: 3 } })).body;
    const binLine = qp.lines.find((l) => l.label === 'Bin hire');
    const collLine = qp.lines.find((l) => /Collection/.test(l.label));
    ok('Bins beyond 10 are priced (14 × $22 = $308)', binLine && n(binLine.qty) === 14 && near(n(binLine.amount), 308));
    ok('Multiple collections each carry the admin charge (3 × $45 = $135)', collLine && n(collLine.qty) === 3 && near(n(collLine.amount), 135));
    ok('The flat delivery fee is included ($60)', qp.lines.some((l) => /Delivery/.test(l.label) && near(n(l.amount), 60)));
    ok('The fee total is $503 (308 + 135 + 60)', near(n(qp.feeTotal), 503));
    ok('The bond is separated out ($200, not in the fee total)', near(n(qp.bondTotal), 200) && qp.lines.some((l) => l.isBond && near(n(l.amount), 200)));
    ok('GST is extracted correctly from the GST-inclusive fee total', near(n(qp.feeGst), 503 / 11, 0.05));
    // Re-price for a different event: 6 bins, 1 collection.
    const q2 = (await P(`/api/fees/structures/${seb.id}/preview`, { drivers: { bins: 6, collections: 1 } })).body;
    ok('Re-pricing scales with the drivers (6×22 + 1×45 + 60 = $237)', near(n(q2.feeTotal), 237));

    // Banded pricing: first 10 bins @ $22, the rest @ $18.
    const banded = (await P('/api/fees/structures', {
      code: 'BINS_BANDED', name: 'Bins (banded)', moduleCode: 'waste',
      drivers: [{ key: 'bins', label: 'Bins', inputType: 'number' }],
      components: [{ name: 'Bin hire (banded)', chargeType: 'banded', driverKey: 'bins', feeId: binHireFee, bands: [{ fromQty: 0, toQty: 10, rate: 22 }, { fromQty: 10, toQty: null, rate: 18 }] }],
    })).body;
    const qb = (await P(`/api/fees/structures/${banded.id}/preview`, { drivers: { bins: 14 } })).body;
    ok('Banded pricing tiers the quantity (10×22 + 4×18 = $292)', near(n(qb.feeTotal), 292));

    // Free allowance + percentage loading + a max cap.
    const adv = (await P('/api/fees/structures', {
      code: 'BINS_ADVANCED', name: 'Bins (advanced)', moduleCode: 'waste',
      drivers: [{ key: 'collections', label: 'Collections', inputType: 'number' }],
      components: [
        { name: 'Collections (first one free)', chargeType: 'per_unit', driverKey: 'collections', feeId: collFee, freeAllowance: 1 },
        { name: 'Admin loading 10%', chargeType: 'percentage', driverKey: 'subtotal', percent: 10, gstTreatment: 'gst' },
      ],
    })).body;
    const qa = (await P(`/api/fees/structures/${adv.id}/preview`, { drivers: { collections: 3 } })).body;
    ok('A free allowance is deducted before charging (3−1 = 2 × $45 = $90)', qa.lines.some((l) => /Collections/.test(l.label) && near(n(l.amount), 90)));
    ok('A percentage component loads a % of the running subtotal (10% of $90 = $9)', qa.lines.some((l) => /loading/.test(l.label) && near(n(l.amount), 9)) && near(n(qa.feeTotal), 99));

    // The ready-to-open worked example is seeded (so users have a finished reference).
    const seeded = ((await G('/api/fees/structures')).body || []).find((x) => x.code === 'SPECIAL_EVENT_BINS');
    ok('The Special Event Bins worked example is seeded out of the box', !!seeded && n(seeded.componentCount) === 4 && n(seeded.driverCount) === 2);
    if (seeded) {
      const sq = (await P(`/api/fees/structures/${seeded.id}/preview`, { drivers: { bins: 14, collections: 3 } })).body;
      ok('The seeded example prices to $503 fee + $200 bond (14 bins, 3 collections)', near(n(sq.feeTotal), 503) && near(n(sq.bondTotal), 200));
    }
    // A thorough category scaffold is seeded, and waste fees live in the Fees module.
    const allCats = (await G('/api/fees/categories')).body || [];
    ok('A thorough fee-category scaffold is seeded (waste, building, water, cemeteries, …)', ['WASTE', 'BUILDING', 'WATER', 'CEMETERY', 'RANGER', 'LIBRARY', 'GOVERNANCE'].every((c) => allCats.some((x) => x.code === c)));
    const wasteFees = (await G('/api/fees/fees?module=waste')).body || [];
    ok('The Special Event Bins fees live in the Fees module (per-unit hire + collection, flat delivery, bond)', ['SEB_BIN_HIRE', 'SEB_COLLECTION', 'SEB_DELIVERY', 'SEB_BOND'].every((code) => wasteFees.some((f) => f.feeCode === code)));

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  FEES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The fees module works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fees self-test could not run:', e.message); process.exit(2); });
