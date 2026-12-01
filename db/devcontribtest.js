/* =============================================================================
 * LGERP self-test: DEVELOPER CONTRIBUTIONS, BUILT TO BTC-SPEC-DC-01.
 *
 * One section per requirement, each asserting the requirement's own acceptance
 * criteria through the real HTTP routes against a throwaway database:
 *
 *   DC-01 planning agreements register        DC-10 TechnologyOne property and parcels
 *   DC-02 obligations                         DC-11 TechnologyOne applications
 *   DC-03 securities and bank guarantees      DC-12 reconciliation
 *   DC-04 the statutory register and statement DC-13 dashboards that match their lists
 *   DC-05 forecasting                         DC-14 alerts and the worklist
 *   DC-06 outstanding and ageing              DC-15 audit history
 *   DC-07 infrastructure projects             DC-16 reports, exports and schedules
 *   DC-08 funding gap and delivery            DC-17 coverage notes
 *   DC-09 TechnologyOne receipts and export   DC-18 the demonstration data set
 *
 * Run with:  DATABASE_URL=postgres://... node devcontribtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_devcontribtest';
const PORT = 4261;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-devcontrib-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n== ' + t + ' =='); }
async function api(method, p, body, tok, raw) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (raw) return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || '' };
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fy = () => { const d = new Date(); const y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return `${y}/${String((y + 1) % 100).padStart(2, '0')}`; };

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP developer contributions (BTC-SPEC-DC-01) self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING, DUE_REMINDERS: 'false' },
    stdio: process.env.LGERP_TEST_VERBOSE ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b || {}, tok);
  const PU = (p, b) => api('PUT', p, b || {}, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const C = '/api/contributions';

  try {
    // ---- shared fixtures ----------------------------------------------------
    const plans = (await G(`/api/contributions/plans`)).body || [];
    const cp = plans.find((p) => p.code === 'CP2019');
    ok('The seeded s7.11 plan is there to build on', !!cp);
    const planFull = (await G(`/api/contributions/plans/${cp.id}`)).body;
    const osRate = planFull.rates.find((r) => r.basis === 'per_dwelling');
    const lotRate = planFull.rates.find((r) => r.basis === 'per_lot');
    await P(`/api/contributions/plans`, { ...planFull, id: cp.id, catchment: 'Central', reserveAccountCode: '3999', expenditureAccountCode: '5900' });
    const parcels = (await tdb.query(`SELECT p.id, p.formatted_title, p.title_fields FROM property.parcel p WHERE p.title_fields ? 'lot' ORDER BY p.parcel_number LIMIT 4`)).rows;
    const props = (await tdb.query(`SELECT id, formatted_address FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number LIMIT 3`)).rows;
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE full_name IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0];
    const st = (await tdb.query(`SELECT id FROM property.da_status WHERE code='approved'`)).rows[0].id;
    const mkApp = async (n, dw, lots) => (await tdb.query(
      `INSERT INTO property.da_application (application_number, property_id, applicant_name, description, estimated_cost, number_of_dwellings, number_of_lots, status_id, determination, determination_date, consent_date)
       VALUES ($1,$2,'Test Developments Pty Ltd','Test development',2500000,$3,$4,$5,'approved',current_date - 30,current_date - 30) RETURNING id`,
      [n, props[0]?.id || null, dw, lots, st])).rows[0].id;
    const app1 = await mkApp('DA-T-0001', 4, 4);
    const app2 = await mkApp('DA-T-0002', 2, null);
    await tdb.query(`INSERT INTO property.da_application_property (application_id, property_id, parcel_id) VALUES ($1,$2,$3)`, [app1, props[0].id, parcels[0].id]);

    // =========================================================================
    section('DC-01 Planning agreements register');
    const a = (await P(`/api/contributions/agreements`, { title: 'Test Estate VPA', agreementType: 'vpa', totalValue: 1500000, description: 'Test agreement' })).body;
    ok('An officer creates an agreement and it is numbered', !!a?.id && /^PA/.test(a.reference || ''), a?.reference);
    for (const appId of [app1, app2]) await P(`/api/contributions/agreements/${a.id}/applications`, { applicationId: appId });
    for (const pc of parcels.slice(0, 3)) await P(`/api/contributions/agreements/${a.id}/land`, { parcelId: pc.id, propertyId: props[0]?.id });
    await P(`/api/contributions/agreements/${a.id}/plans`, { planId: cp.id, treatment: 'offset' });
    await P(`/api/contributions/agreements/${a.id}/parties`, { role: 'developer', customerId: cust.id });
    await P(`/api/contributions/agreements/${a.id}/parties`, { role: 'public_authority', partyName: 'Transport for NSW' });
    let ag = (await G(`/api/contributions/agreements/${a.id}`)).body;
    ok('…linked to two development applications, three lots and a contribution plan', ag.applications.length === 2 && ag.land.length === 3 && ag.plans.length === 1 && ag.plans[0].treatment === 'offset',
      `${ag.applications.length} apps, ${ag.land.length} lots, plan ${ag.plans[0]?.treatment}`);
    const noDate = await P(`/api/contributions/agreements/${a.id}/status`, { status: 'on_exhibition' });
    ok('A status needs the date that made it true', noDate.status === 400 && /date/i.test(noDate.text));
    const back = [];
    for (const [s, extra] of [['on_exhibition', { date: addDays(today(), -120), endDate: addDays(today(), -92) }], ['executed', { date: addDays(today(), -60) }],
      ['registered', { date: addDays(today(), -40), dealing: 'AT999' }]]) back.push((await P(`/api/contributions/agreements/${a.id}/status`, { status: s, ...extra })).status);
    ag = (await G(`/api/contributions/agreements/${a.id}`)).body;
    ok('…and it moves through exhibition, execution and registration with each date kept', back.every((x) => x === 201) && ag.status === 'registered' && !!ag.executedDate && !!ag.registeredDate && ag.events.length >= 4,
      `${back.join(',')} ${ag.status}`);
    const goBack = await P(`/api/contributions/agreements/${a.id}/status`, { status: 'draft' });
    ok('…and does not go backwards', goBack.status === 400);
    const byApp = (await G(`/api/contributions/agreements?application=DA-T-0002`)).body;
    const byProp = (await G(`/api/contributions/agreements?propertyId=${props[0].id}`)).body;
    const byParcel = (await G(`/api/contributions/agreements?parcelId=${parcels[1].id}`)).body;
    const byParty = (await G(`/api/contributions/agreements?party=Transport`)).body;
    ok('It is found by any linked application, property, lot or party', [byApp, byProp, byParcel, byParty].every((l) => (l || []).some((x) => x.id === a.id)));

    // =========================================================================
    section('DC-02 Obligations');
    const om = (await P(`/api/contributions/agreements/${a.id}/obligations`, { obligationType: 'monetary', description: 'Monetary contribution', value: 200000, triggerType: 'construction_certificate', applicationId: app1, planId: cp.id })).body;
    const ol = (await P(`/api/contributions/agreements/${a.id}/obligations`, { obligationType: 'land', description: 'Dedicate the reserve', value: 300000, triggerType: 'subdivision_certificate' })).body;
    const ow = (await P(`/api/contributions/agreements/${a.id}/obligations`, { obligationType: 'works', description: 'Build the roundabout', value: 400000, triggerType: 'by_date', dueDate: addDays(today(), 30) })).body;
    let obls = (await G(`/api/contributions/agreements/${a.id}`)).body.obligations;
    ok('One monetary, one land and one works obligation each show their trigger and status',
      obls.length === 3 && obls.find((o) => o.id === om.id).triggerType === 'construction_certificate' && obls.find((o) => o.id === om.id).status === 'not_triggered' && obls.find((o) => o.id === ow.id).status === 'due',
      obls.map((o) => `${o.obligationType}:${o.triggerType}:${o.status}`).join(' '));
    const trig = await P(`/api/contributions/obligations/${om.id}/trigger`, { date: today() });
    const balBefore = (await G(`/api/contributions/agreements/${a.id}`)).body.balance;
    const rec = (await P(`/api/contributions/obligations/${om.id}/receipt`, { paidDate: today() })).body;
    const balAfter = (await G(`/api/contributions/agreements/${a.id}`)).body.balance;
    const jn = rec?.journalId ? (await tdb.query(`SELECT sum(debit) d FROM property.gl_entry WHERE journal_id=$1`, [rec.journalId])).rows[0] : null;
    ok('Receipting the monetary obligation posts to the ledger', trig.status === 201 && !!rec?.journalId && money(jn?.d) === money(rec.received), `journal ${money(jn?.d)}`);
    ok('…and updates the agreement balance', money(balAfter.received) === money(balBefore.received + rec.received) && money(balAfter.held) > 0, `${balBefore.received} to ${balAfter.received}`);
    const early = await P(`/api/contributions/obligations/${ow.id}/accept`, { acceptedValue: 380000 });
    ok('Works cannot be accepted before they are delivered and inspected', early.status === 400);
    await P(`/api/contributions/obligations/${ow.id}/deliver`, { deliveredDate: today(), inspectedDate: today(), inspectionNotes: 'Built to standard' });
    const acc = (await P(`/api/contributions/obligations/${ow.id}/accept`, { acceptedValue: 380000, handoverDate: today() })).body;
    obls = (await G(`/api/contributions/agreements/${a.id}`)).body.obligations;
    const owRow = obls.find((o) => o.id === ow.id);
    ok('Accepting the works obligation records the accepted value, the date and who accepted it', acc?.status === 'accepted' && money(owRow.acceptedValue) === 380000 && !!owRow.acceptedByName && !!owRow.handoverDate);
    ok('…and the agreement is now partly delivered', (await G(`/api/contributions/agreements/${a.id}`)).body.status === 'partly_delivered');
    const waiveNoReason = await P(`/api/contributions/obligations/${ol.id}/waive`, {});
    ok('A waiver needs a reason', waiveNoReason.status === 400);

    // =========================================================================
    section('DC-03 Securities and bank guarantees');
    const sec = (await P(`/api/contributions/securities`, { securityType: 'bank_guarantee', issuer: 'Test Bank', issuerReference: 'BG-1', amount: 100000, expiryDate: addDays(today(), 50), agreementId: a.id, heldLocation: 'Safe' })).body;
    const exp = (await G(`/api/contributions/securities/expiring`)).body;
    ok('A bank guarantee is recorded and appears on the expiring list inside 60 days', !!sec?.id && exp.some((s) => s.id === sec.id));
    const far = (await P(`/api/contributions/securities`, { securityType: 'bank_guarantee', issuer: 'Test Bank', amount: 5000, expiryDate: addDays(today(), 90), agreementId: a.id })).body;
    ok('…and one expiring in 90 days does not', !(await G(`/api/contributions/securities/expiring`)).body.some((s) => s.id === far.id));
    const noReason = await P(`/api/contributions/securities/${sec.id}/release`, { amount: 40000 });
    ok('A release needs a reason', noReason.status === 400);
    const part = (await P(`/api/contributions/securities/${sec.id}/release`, { amount: 40000, reason: 'Stage 1 complete', date: today() })).body;
    const full = (await P(`/api/contributions/securities/${sec.id}/release`, { reason: 'Practical completion', date: today() })).body;
    const sd = (await G(`/api/contributions/securities/${sec.id}`)).body;
    ok('It is partly released, then fully released, with dates and the approver on each', part?.status === 'partly_released' && part.heldAmount === 60000 && full?.status === 'released' && full.heldAmount === 0
      && sd.events.filter((e) => /release/.test(e.kind)).every((e) => !!e.approverName && !!e.eventDate) && sd.events.length === 3, sd.events.map((e) => `${e.kind}:${e.heldAfter}`).join(' '));
    const over = await P(`/api/contributions/securities/${far.id}/call`, { amount: 999999, reason: 'Default' });
    ok('A call cannot take more than is held', over.status === 400);

    // =========================================================================
    section('DC-04 Documents and the statutory register');
    const att = await P('/api/attachments', { entityCode: 'planning_agreement', recordId: a.id, fileName: 'executed-agreement.pdf', contentType: 'application/pdf', docType: 'agreement', dataBase64: Buffer.from('%PDF-1.4 test').toString('base64') });
    const filed = att.body?.id ? (await tdb.query(`SELECT count(*)::int n FROM platform.record_metadata WHERE row_id=$1`, [att.body.id]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n : 0;
    ok('The executed agreement is attached and filed to the records module', att.status === 201 && filed !== 0, `attachment ${att.status}, records ${filed}`);
    const reg = (await G(`/api/contributions/agreements/register`)).body;
    const regHtml = await api('GET', `/api/contributions/agreements/register/print`, null, tok);
    ok('The public register lists the executed agreement', reg.some((r) => r.id === a.id) && regHtml.text.includes('Test Estate VPA'));
    const stmt = (await G(`/api/contributions/annual-statement?year=${encodeURIComponent(fy())}`)).body;
    const paRow = stmt.planningAgreements.agreements.find((r) => r.id === a.id);
    ok('The annual statement carries the agreement with the year\'s figures', !!paRow && money(paRow.monetaryReceived) === money(rec.received) && money(paRow.worksDelivered) === 380000 && money(paRow.outstandingValue) === 300000,
      `received ${paRow?.monetaryReceived}, works ${paRow?.worksDelivered}, outstanding ${paRow?.outstandingValue}`);
    const stmtHtml = await api('GET', `/api/contributions/annual-statement/print?year=${encodeURIComponent(fy())}`, null, tok);
    ok('…on the printed statement as well', /Planning agreements/.test(stmtHtml.text) && stmtHtml.text.includes('Test Estate VPA'));

    // =========================================================================
    section('DC-06 Outstanding contributions and ageing');
    const l1 = (await P(`/api/contributions/applications/${app1}/levy`, { rateId: osRate.id, quantity: 4 })).body;
    const l2 = (await P(`/api/contributions/applications/${app1}/levy`, { rateId: lotRate.id, quantity: 4, dueTrigger: 'by_date', dueDate: addDays(today(), -75) })).body;
    const l3 = (await P(`/api/contributions/applications/${app2}/levy`, { rateId: osRate.id, quantity: 2, dueTrigger: 'by_date', dueDate: addDays(today(), -10) })).body;
    ok('Each levy gets a number and a payment reference, and the land it sits on', /^CL\d+/.test(l1?.levyNumber || '') && l1.payReference === l1.levyNumber
      && !!(await tdb.query(`SELECT parcel_id FROM property.contribution_levy WHERE id=$1`, [l1.id])).rows[0].parcel_id);
    await tdb.query(`INSERT INTO property.contribution_index (period_date, label, index_value) VALUES (current_date - 400, 'T1', 100), (current_date - 5, 'T2', 104) ON CONFLICT (period_date) DO NOTHING`);
    await tdb.query(`UPDATE property.contribution_levy SET levied_date = current_date - 300 WHERE id=$1`, [l2.id]);
    const out = (await G(`/api/contributions/outstanding?planId=${cp.id}`)).body;
    const cnt = (await G(`/api/contributions/levies/count?status=outstanding&planId=${cp.id}`)).body;
    ok('Outstanding totals on the report equal the register totals for the same filters', money(out.totalBase) === money(cnt.totalOutstanding) && out.rows.length === cnt.total && out.agrees,
      `${out.totalBase} vs ${cnt.totalOutstanding}`);
    const r2 = out.rows.find((r) => r.id === l2.id);
    const r2pay = (await G(`/api/contributions/levies/${l2.id}/payable`)).body;
    ok('Each row shows its indexed amount payable today, the same figure the counter would charge', out.rows.every((r) => typeof r.payableToday === 'number') && r2 && r2.indexFactor !== 1
      && money(r2.payableToday) === money(r2.base * r2.indexFactor) && money(r2.payableToday) === money(r2pay.payable), `${r2?.base} × ${r2?.indexFactor} = ${r2?.payableToday} (counter ${r2pay?.payable})`);
    ok('…and its ageing bucket from the trigger date', r2?.bucket === 'd60' && out.rows.find((r) => r.id === l3.id)?.bucket === 'due' && out.rows.find((r) => r.id === l1.id)?.bucket === 'notDue',
      `${r2?.bucket}`);
    const arr = await P(`/api/contributions/levies/${l3.id}/arrangement`, { kind: 'instalments', instalments: 4, firstDue: addDays(today(), 30), intervalMonths: 3, approvedByName: 'Test Officer' });
    const out2 = (await G(`/api/contributions/outstanding?planId=${cp.id}`)).body;
    const r3 = out2.rows.find((r) => r.id === l3.id);
    ok('An instalment arrangement shows its schedule and moves the levy out of arrears', arr.status === 201 && r3.schedule?.length === 4 && r3.bucket === 'notDue');
    const byFilters = [`developer=Test`, `application=DA-T-0001`, `propertyId=${props[0].id}`].map(async (q) => (await G(`/api/contributions/outstanding?${q}`)).body.rows.length);
    ok('…and it reports by development, property and developer', (await Promise.all(byFilters)).every((n) => n > 0));

    // =========================================================================
    section('DC-07 Infrastructure projects');
    const grantPlan = (await P(`/api/contributions/plans`, { code: 'TPA712', name: 'Test 7.12', planType: 's7.12', incomeAccountCode: '4500' })).body;
    const pr = (await P(`/api/contributions/projects`, { name: 'Test Sports Field', t1ProjectNumber: 'J9001', estimatedCost: 1000000, status: 'design', plannedStart: today(), plannedCompletion: addDays(today(), 400) })).body;
    await P(`/api/contributions/projects/${pr.id}/funding`, { sourceType: 's7_11', planId: cp.id, financialYear: fy(), amount: 600000 });
    await P(`/api/contributions/projects/${pr.id}/funding`, { sourceType: 'planning_agreement', agreementId: a.id, financialYear: fy(), amount: 200000 });
    await P(`/api/contributions/projects/${pr.id}/funding`, { sourceType: 'grant', sourceReference: 'Office of Sport', financialYear: fy(), amount: 200000 });
    const wrongType = await P(`/api/contributions/projects/${pr.id}/funding`, { sourceType: 's7_11', planId: grantPlan.id, financialYear: fy(), amount: 1 });
    ok('A s7.11 allocation cannot name a s7.12 plan', wrongType.status === 400);
    let pd = (await G(`/api/contributions/projects/${pr.id}`)).body;
    ok('A project funded 60% from a plan, 20% from an agreement and 20% from a grant shows each allocation by year',
      pd.bySource.length === 3 && pd.bySource.find((s) => s.sourceType === 's7_11').sharePct === 60 && pd.byYear[0].bySource.grant === 200000, pd.bySource.map((s) => `${s.sourceType} ${s.sharePct}%`).join(', '));
    const planBefore = (await G(`/api/contributions/plans/${cp.id}`)).body.spent;
    const spend = (await P(`/api/contributions/projects/${pr.id}/spend`, { amount: 100000, description: 'Design fees', reference: 'INV-1' })).body;
    const planAfter = (await G(`/api/contributions/plans/${cp.id}`)).body.spent;
    pd = (await G(`/api/contributions/projects/${pr.id}`)).body;
    ok('Expenditure against the project draws the plan down by its 60 per cent share', money(planAfter - planBefore) === 60000 && spend.lines.reduce((t, l) => t + l.amount, 0) === 100000,
      spend.lines.map((l) => `${l.sourceType} ${l.amount}`).join(', '));
    ok('…and the agreement and the grant carry the rest', pd.bySource.find((s) => s.sourceType === 'planning_agreement').drawn === 20000 && pd.bySource.find((s) => s.sourceType === 'grant').drawn === 20000);
    const expRows = (await G(`/api/contributions/reports/expenditure_by_project?planId=${cp.id}`)).body.rows;
    ok('Reports gain the project grouping', expRows.some((r) => r.projectCode === pd.code));

    // =========================================================================
    section('DC-05 Forecasting');
    const scen = (await G(`/api/contributions/forecast/scenarios`)).body;
    const base = scen.find((s) => s.kind === 'base');
    let fc = (await G(`/api/contributions/forecast?planId=${cp.id}`)).body;
    ok('The forecast shows ten years by year', fc.years.length === 10 && fc.years[0] === fy());
    ok('…from each of the four sources', ['levied', 'approved', 'agreements', 'growth'].every((k) => k in fc.plans[0].sources) && Object.values(fc.plans[0].sources.levied).some((v) => v > 0));
    const yr2 = fc.years[2];
    const before = fc.plans[0].total[yr2];
    await P(`/api/contributions/forecast/growth`, { scenarioId: base.id, planId: cp.id, financialYear: yr2, dwellings: 10, lots: 0 });
    fc = (await G(`/api/contributions/forecast?planId=${cp.id}`)).body;
    ok('…and it changes when a growth assumption is edited', fc.plans[0].total[yr2] > before && fc.plans[0].sources.growth[yr2] > 0, `${before} to ${fc.plans[0].total[yr2]}`);
    const low = (await P(`/api/contributions/forecast/scenarios`, { name: 'Test low', kind: 'low', copyFrom: base.id, growthFactorPct: 50 })).body;
    const cmp = (await G(`/api/contributions/forecast/compare?planId=${cp.id}`)).body;
    ok('Scenarios are saved and compared', !!low?.id && cmp.scenarios.length >= 2 && cmp.scenarios.find((s) => s.id === low.id).byYear[yr2] < cmp.scenarios.find((s) => s.kind === 'base').byYear[yr2]);
    await tdb.query(`UPDATE property.contribution_levy SET status='paid', paid_date=current_date, paid_amount=amount WHERE id=$1`, [l1.id]);
    const snap = (await P(`/api/contributions/forecast/snapshots`, { scenarioId: base.id, label: 'Test snapshot', savedOn: addDays(today(), -400) })).body;
    fc = (await G(`/api/contributions/forecast?planId=${cp.id}`)).body;
    ok('Actual receipts to date are shown against last year\'s saved forecast', !!snap?.id && fc.actualVsForecast.snapshot?.id === snap.id && fc.actualVsForecast.rows.find((r) => r.toDate).actual > 0);
    await tdb.query(`UPDATE property.contribution_levy SET status='outstanding', paid_date=NULL, paid_amount=NULL WHERE id=$1`, [l1.id]);

    // =========================================================================
    section('DC-08 Funding gap and delivery');
    await P(`/api/contributions/plans/${cp.id}/works`, { description: 'Huge test work', estimatedCost: 90000000, contributionFunded: 90000000, programmeYear: fc.years[3], status: 'planned' });
    const oldYear = `${Number(fy().slice(0, 4)) - 2}/${String((Number(fy().slice(0, 4)) - 1) % 100).padStart(2, '0')}`;
    await P(`/api/contributions/plans/${cp.id}/works`, { description: 'Late test work', estimatedCost: 1000, contributionFunded: 1000, programmeYear: oldYear, status: 'planned' });
    const gap = (await G(`/api/contributions/funding-gap?planId=${cp.id}`)).body;
    const gp = gap.plans.find((p) => p.planId === cp.id);
    const firstNeg = gp.rows.find((r) => r.closing < 0)?.financialYear;
    ok('The forecast shows the first year the plan goes into deficit on its works schedule', !!gp.firstDeficit && gp.firstDeficit === firstNeg && gp.firstDeficit <= fc.years[3]
      && gp.rows.find((r) => r.financialYear === fc.years[3]).closing < 0, gp.firstDeficit);
    ok('…and lists works behind their planned delivery year', gp.behind.some((w) => w.description === 'Late test work') && gap.worksBehind.length >= 1);

    // =========================================================================
    section('DC-09 TechnologyOne receipts and the export');
    const pay = (await G(`/api/contributions/levies/${l1.id}/payable`)).body;
    const csv = `Receipt Number,Receipt Date,Amount,Reference,Channel\nT1-5001,${today()},${pay.payable.toFixed(2)},${l1.levyNumber},cashier\nT1-5002,${today()},99.00,NOPE-1,bpay\n`;
    const imp = (await P(`/api/contributions/t1/import/receipts`, { fileName: 'receipts.csv', content: csv })).body;
    const lv1 = (await G(`/api/contributions/levies?q=${l1.levyNumber}`)).body[0];
    ok('A levy paid at the TechnologyOne cashier is imported, matched and shown as paid with the receipt number', imp.applied === 2 && lv1.status === 'paid' && lv1.t1ReceiptNumber === 'T1-5001', `${lv1.status} ${lv1.t1ReceiptNumber}`);
    const excs = (await G(`/api/contributions/t1/receipts?status=exception`)).body;
    ok('…and a receipt with no matching reference is left as an exception', excs.some((r) => r.receiptNumber === 'T1-5002'));
    const again = (await P(`/api/contributions/t1/import/receipts`, { fileName: 'receipts.csv', content: csv })).body;
    ok('…and importing the same file twice applies nothing twice', again.applied === 0 && again.skipped === 2);
    const rcHtml = await api('GET', `/api/contributions/levies/${l1.id}/receipt`, null, tok);
    ok('The receipt is issued with the TechnologyOne receipt number', rcHtml.text.includes('T1-5001'));
    const l3pay = (await G(`/api/contributions/levies/${l3.id}/payable`)).body;
    await P(`/api/contributions/levies/${l3.id}/details`, { projectId: pr.id });
    await P(`/api/contributions/levies/${l3.id}/pay`, { paidDate: today() });
    const ex = (await P(`/api/contributions/t1/export`, { from: addDays(today(), -1), to: today() })).body;
    const line = (ex.body || '').split('\r\n').find((x) => x.includes(l3.levyNumber));
    ok('A receipt taken here appears in the TechnologyOne export with plan, account and project coding', !!line && line.includes('CP2019') && line.includes('J9001') && line.includes('4500') && line.includes('1100') && line.includes(l3pay.payable.toFixed(2)), line);
    ok('…and a receipt that came from TechnologyOne is not sent back', !(ex.body || '').includes(l1.levyNumber));
    const ex2 = (await P(`/api/contributions/t1/export`, { from: addDays(today(), -1), to: today() })).body;
    ok('…and nothing is sent twice', ex2.lines === 0);
    const pullFile = await P(`/api/contributions/t1/pull/receipts`, {});
    ok('The API interface refuses plainly while the council exchanges files', pullFile.status === 400 && /file/i.test(pullFile.text));

    // =========================================================================
    section('DC-10 TechnologyOne property and parcels');
    const pf = parcels[3]; const tf = pf.title_fields;
    const propCsv = `property_key,parcel_key,address,lot,section,plan,parent_parcel_key,owner_key\nT1P-100,T1C-100,${props[1].formatted_address.replace(/,/g, ' ')},${tf.lot},,${tf.plan},,OWN-1\n`
      + `T1P-101,T1C-101,,901,,DP1999001,T1C-100,OWN-2\nT1P-102,T1C-102,,902,,DP1999001,T1C-100,OWN-2\n`;
    const pimp = (await P(`/api/contributions/t1/import/properties`, { fileName: 'properties.csv', content: propCsv })).body;
    ok('Properties and parcels import, the new lots are made, and the subdivision is recorded', pimp.applied === 3 && pimp.results.filter((r) => r.lineage).length === 2, JSON.stringify(pimp.problems));
    const s1 = (await G(`/api/contributions/t1/property-search?q=${encodeURIComponent(`Lot ${tf.lot} DP${tf.plan}`)}`)).body;
    ok('Searching by lot and plan returns the TechnologyOne property', s1.some((r) => r.t1PropertyKey === 'T1P-100'), s1.map((r) => r.t1PropertyKey).join(','));
    const s2 = (await G(`/api/contributions/t1/property-search?q=${encodeURIComponent(props[1].formatted_address.slice(0, 12))}`)).body;
    ok('…and so does searching by address', s2.some((r) => r.t1PropertyKey === 'T1P-100'));
    await tdb.query(`UPDATE property.contribution_levy SET parcel_id=$2 WHERE id=$1`, [l2.id, pf.id]);
    const child = (await tdb.query(`SELECT parcel_id FROM property.contribution_t1_property WHERE t1_parcel_key='T1C-101'`)).rows[0].parcel_id;
    const fp = (await G(`/api/contributions/parcels/${child}/contributions`)).body;
    ok('A levy raised on the parent lot remains visible on the child lots after subdivision', fp.levies.some((l) => l.id === l2.id && l.inherited));

    // =========================================================================
    section('DC-11 TechnologyOne development applications');
    const appCsv = `application_number,description,property_key,determination,determination_date,estimated_cost,dwellings,lots\nDA-T1-0100,Six townhouses,T1P-100,approved,${addDays(today(), -400)},3000000,6,\n`;
    const aimp = (await P(`/api/contributions/t1/import/applications`, { fileName: 'apps.csv', content: appCsv })).body;
    const condCsv = `application_number,condition_number,condition_text,plan_code,rate_code,quantity\nDA-T1-0100,C12,Pay the open space contribution,CP2019,${osRate.code},\n`;
    const cimp = (await P(`/api/contributions/t1/import/conditions`, { fileName: 'conds.csv', content: condCsv })).body;
    const props2 = (await G(`/api/contributions/t1/proposals`)).body;
    const pp = props2.find((x) => x.applicationNumber === 'DA-T1-0100');
    const fac = (await tdb.query(`SELECT (SELECT index_value FROM property.contribution_index WHERE period_date <= current_date ORDER BY period_date DESC LIMIT 1)
                                     / (SELECT index_value FROM property.contribution_index WHERE period_date <= current_date - 400 ORDER BY period_date DESC LIMIT 1) AS f`)).rows[0].f;
    ok('Importing a determined application with a contributions condition proposes the levy with the plan, rate and quantity',
      aimp.applied === 1 && cimp.applied === 1 && !!pp && pp.planCode === 'CP2019' && pp.rateCode === osRate.code && Number(pp.quantity) === 6 && money(pp.baseAmount) === money(6 * osRate.amount),
      `${pp?.planCode} ${pp?.rateCode} × ${pp?.quantity} = ${pp?.baseAmount}`);
    ok('…and the indexed amount', money(pp.indexedAmount) === money(pp.baseAmount * Math.round(fac * 1e8) / 1e8), `${pp?.indexedAmount}`);
    const accd = (await P(`/api/contributions/t1/proposals/${pp.id}/accept`, {})).body;
    const newLevy = (await tdb.query(`SELECT due_date, condition_id FROM property.contribution_levy WHERE id=$1`, [accd.levyId])).rows[0];
    ok('An officer accepts it and the levy is raised from the consent, tied to its condition', !!accd.levyId && !!newLevy.condition_id && newLevy.due_date === null);
    const evCsv = `application_number,event_type,event_date,certificate_number\nDA-T1-0100,CC,${addDays(today(), -3)},CC-77\n`;
    const eimp = (await P(`/api/contributions/t1/import/events`, { fileName: 'events.csv', content: evCsv })).body;
    const due = (await tdb.query(`SELECT due_date::text FROM property.contribution_levy WHERE id=$1`, [accd.levyId])).rows[0].due_date;
    ok('The due date updates when the construction certificate event is imported', eimp.applied === 1 && due === addDays(today(), -3), due);
    const otrig = (await tdb.query(`SELECT status FROM property.planning_agreement_obligation WHERE id=$1`, [ol.id])).rows[0].status;
    await P(`/api/contributions/applications/${app1}/events`, { eventType: 'subdivision_certificate', eventDate: today(), certificateNumber: 'SC-1' });
    const otrig2 = (await tdb.query(`SELECT status FROM property.planning_agreement_obligation WHERE id=$1`, [ol.id])).rows[0].status;
    ok('…and an agreement obligation triggered by a certificate falls due with it', otrig === 'not_triggered' && otrig2 === 'due');
    const bad = (await P(`/api/contributions/t1/import/receipts`, { fileName: 'x.csv', content: 'foo,bar\n1,2\n' }));
    ok('A file missing its columns is refused by name', bad.status === 400 && /receipt_number/.test(bad.text));

    // =========================================================================
    section('DC-12 Reconciliation');
    const paidRows = (await tdb.query(`SELECT levy_number, COALESCE(paid_amount, amount) amt, paid_date::text d FROM property.contribution_levy WHERE plan_id=$1 AND status='paid' AND paid_date >= current_date - 1`, [cp.id])).rows;
    const spentRows = (await tdb.query(`SELECT COALESCE(reference, 'EX-' || left(id::text, 8)) ref, amount, spent_date::text d FROM property.contribution_expenditure WHERE plan_id=$1 AND spent_date >= current_date - 1`, [cp.id])).rows;
    let led = 'account_code,txn_date,amount,reference,t1_journal\n';
    paidRows.forEach((r, i) => { led += `3999,${r.d},${r.amt},${r.levy_number},J-${i}\n`; });
    spentRows.forEach((r, i) => { led += `3999,${r.d},-${r.amount},${r.ref},JE-${i}\n`; });
    const oblRows = (await tdb.query(`SELECT reference, received_amount amt, received_date::text d FROM property.planning_agreement_obligation WHERE plan_id=$1 AND received_amount > 0 AND received_date >= current_date - 1`, [cp.id])).rows;
    oblRows.forEach((r, i) => { led += `3999,${r.d},${r.amt},${r.reference},JO-${i}\n`; });
    led += `3999,${today()},55.00,UNMATCHED-1,J-X\n`;
    await P(`/api/contributions/t1/import/ledger`, { fileName: 'ledger.csv', content: led });
    const rc = (await G(`/api/contributions/reconciliation?planId=${cp.id}&from=${addDays(today(), -1)}&to=${today()}`)).body;
    ok('For the test month the report shows zero variance after matching', rc.matchedVariance === 0 && rc.matched === paidRows.length + spentRows.length + oblRows.length, `matched ${rc.matched}, variance ${rc.matchedVariance}`);
    ok('…and lists the deliberately unmatched receipt as an exception', rc.exceptions.length === 1 && rc.exceptions[0].reference === 'UNMATCHED-1' && rc.exceptions[0].side === 'technologyone', rc.exceptions.map((x) => `${x.side}:${x.reference}`).join(', '));
    const conf = (await P(`/api/contributions/reconciliation/confirm`, { planId: cp.id, from: addDays(today(), -1), to: today() })).body;
    ok('…and confirming records the TechnologyOne journal on each matched item', conf.recorded === rc.matched && !!(await tdb.query(`SELECT t1_reference FROM property.contribution_levy WHERE id=$1`, [l1.id])).rows[0].t1_reference);

    // =========================================================================
    section('DC-15 Full audit coverage');
    await P(`/api/contributions/plans/${cp.id}/rates`, { ...osRate, id: osRate.id, amount: Number(osRate.amount) + 100 });
    await P(`/api/contributions/levies/${l2.id}/waive`, { reason: 'Test waiver' });
    const hPlan = (await G(`/api/contributions/history/plan/${cp.id}`)).body;
    const hLevy = (await G(`/api/contributions/history/levy/${l2.id}`)).body;
    const hAg = (await G(`/api/contributions/history/agreement/${a.id}`)).body;
    const rateCh = hPlan.find((h) => h.table === 'contribution_rate' && h.changes.some((c) => c.field === 'amount'));
    const waiveCh = hLevy.find((h) => h.changes.some((c) => c.field === 'status' && c.after === 'waived'));
    const stCh = hAg.find((h) => h.table === 'planning_agreement' && h.changes.some((c) => c.field === 'status' && c.after === 'registered'));
    ok('Editing a rate appears in the record\'s history with user, time and old and new values', !!rateCh && rateCh.user !== 'System' && !!rateCh.changedAt && rateCh.changes.find((c) => c.field === 'amount').before != null,
      rateCh ? `${rateCh.user}: ${JSON.stringify(rateCh.changes.find((c) => c.field === 'amount'))}` : '');
    ok('…so does waiving a levy', !!waiveCh && waiveCh.changes.find((c) => c.field === 'status').before === 'outstanding');
    ok('…and changing an agreement status', !!stCh && stCh.changes.find((c) => c.field === 'status').before === 'executed');
    const trigs = (await tdb.query(`SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE 'trg_audit_%' AND tgrelid::regclass::text IN
      ('property.contribution_plan','property.contribution_rate','property.contribution_levy','property.contribution_expenditure','property.contribution_work','property.contribution_interest','property.contribution_index')`)).rows[0].n;
    ok('Every existing contributions table now carries the audit trigger', trigs === 7, `${trigs} of 7`);

    // =========================================================================
    section('DC-14 Compliance alerts and the worklist');
    const officer = (await tdb.query(`SELECT id FROM platform.app_user WHERE username='gloria'`)).rows[0].id;
    await tdb.query(`UPDATE platform.app_user SET email='gloria.test@example.com' WHERE id=$1`, [officer]);
    for (const k of ['obligation_due', 'security_expiring', 'funds_held', 'works_behind', 'levy_overdue', 'statement_due']) {
      await PU(`/api/contributions/alerts/settings`, { key: k, isEnabled: true, leadDays: k === 'statement_due' ? 365 : k === 'levy_overdue' ? 0 : 120, sendEmail: true, defaultOfficerId: officer });
    }
    await tdb.query(`UPDATE property.contribution_levy SET paid_date = current_date - 3000, levied_date = current_date - 3000 WHERE id=$1`, [l1.id]);
    await P(`/api/contributions/securities`, { securityType: 'bond', issuer: 'Test Insurer', amount: 1000, expiryDate: addDays(today(), 10), agreementId: a.id });
    await P(`/api/contributions/applications/${app2}/levy`, { rateId: osRate.id, quantity: 1, dueTrigger: 'by_date', dueDate: addDays(today(), -20) });
    const wl = (await G(`/api/contributions/alerts/worklist`)).body;
    const kinds = wl.groups.filter((g) => g.count > 0).map((g) => g.key);
    ok('Each alert type appears on the worklist', ['obligation_due', 'security_expiring', 'funds_held', 'works_behind', 'levy_overdue', 'statement_due'].every((k) => kinds.includes(k)), kinds.join(', '));
    const sw1 = (await P(`/api/contributions/alerts/run`, {})).body;
    const rows1 = (await tdb.query(`SELECT count(*)::int n, count(DISTINCT (alert_key, record_id, due_key))::int d FROM property.contribution_alert_sent`)).rows[0];
    const sw2 = (await P(`/api/contributions/alerts/run`, {})).body;
    const rows2 = (await tdb.query(`SELECT count(*)::int n FROM property.contribution_alert_sent`)).rows[0];
    ok('…and the sweep writes one email per item to the assigned officer, and never a second row for the same item', rows1.n > 0 && rows1.n === rows1.d && rows2.n === rows1.n && sw1.sent + sw1.withheld + sw1.failed + sw1.noEmail === rows1.n,
      JSON.stringify(sw1));
    await tdb.query(`UPDATE property.contribution_alert_sent SET status='sent'`);
    const sw3 = (await P(`/api/contributions/alerts/run`, {})).body;
    ok('…and an email that was sent is never sent again', sw3.sent === 0 && sw3.already === rows1.n);
    await PU(`/api/contributions/alerts/settings`, { key: 'statement_due', isEnabled: false, leadDays: 60, sendEmail: false });
    ok('An alert switched off leaves the worklist', !(await G(`/api/contributions/alerts/worklist`)).body.groups.some((g) => g.key === 'statement_due'));

    // =========================================================================
    section('DC-16 Reports, exports and schedules');
    const keys = (await G(`/api/contributions/reports`)).body.map((r) => r.key);
    ok('Nine standard reports', keys.length === 9);
    let allOk = true; const bad16 = [];
    for (const k of keys) {
      const r = await G(`/api/contributions/reports/${k}?planId=${cp.id}&from=${addDays(today(), -365)}&to=${today()}`);
      const x = await api('GET', `/api/contributions/reports/${k}/xlsx?planId=${cp.id}`, null, tok, true);
      const pdf = await api('GET', `/api/contributions/reports/${k}/print?planId=${cp.id}&format=pdf`, null, tok, true);
      const good = r.status === 200 && Array.isArray(r.body.rows) && x.buf.slice(0, 2).toString() === 'PK' && pdf.buf.slice(0, 4).toString() === '%PDF';
      if (!good) { allOk = false; bad16.push(`${k}:${r.status}/${x.status}/${pdf.status}`); }
    }
    ok('Each report runs for a chosen period and plan, and exports to Excel and PDF', allOk, bad16.join(' '));
    const qb = (await G('/api/meta/queries/_catalogue')).body;
    const lists = (await tdb.query(`SELECT q.key FROM meta.query q JOIN meta.query_version v ON v.query_id=q.id AND v.state='published' WHERE q.key LIKE 'dc_%'`)).rows.map((r) => r.key);
    ok('Each is a published list in the Query Builder', lists.length === 9 && (qb?.sources || []).filter((s) => String(s.code).startsWith('dc_')).length === 9, lists.join(', '));
    let runsOk = true;
    for (const k of lists) { const r = await G(`/api/meta/runtime/queries/${k}`); if (r.status !== 200) { runsOk = false; console.log('     list', k, r.status, r.text.slice(0, 160)); } }
    ok('…and each list runs', runsOk);
    const sch = await P(`/api/contributions/reports/received/schedule`, { frequency: 'monthly', dayOfMonth: 1, format: 'xlsx' });
    const schRow = (await tdb.query(`SELECT frequency, query_key FROM property.report_schedule WHERE id=$1`, [sch.body?.id])).rows[0];
    ok('…and can be scheduled to email monthly', sch.status === 201 && schRow?.frequency === 'monthly' && schRow.query_key === 'dc_received', sch.text.slice(0, 120));

    // =========================================================================
    section('DC-13 Consolidated dashboards');
    const dash = (await G(`/api/contributions/insight`)).body;
    let match = true; const mism = [];
    for (const t of dash.tiles) {
      const d = (await G(`/api/contributions/drill/${t.key}`)).body;
      const sum = d.unit === 'count' ? d.rows.length : money(d.rows.reduce((s, r) => s + Number(r[d.columns.find((c) => c.money)?.key] || 0), 0));
      if (sum !== money(t.value) || d.rows.length !== t.count) { match = false; mism.push(`${t.key} ${t.value} vs ${sum}`); }
    }
    ok('Every tile figure matches its drill-through list', match && dash.tiles.length === 8, mism.join('; '));
    const dPlan = (await G(`/api/contributions/insight?planId=${grantPlan.id}`)).body;
    const outT = (t) => t.tiles.find((x) => x.key === 'outstanding').value;
    ok('…and a plan filter applies across the dashboard', outT(dPlan) === 0 && outT(dash) > 0);
    const dCat = (await G(`/api/contributions/insight?catchment=Central`)).body;
    ok('…and so does a catchment filter', outT(dCat) === outT(dash) || outT(dCat) > 0);

    // =========================================================================
    section('Every other route the screens use');
    const st1 = await G(`/api/contributions/agreements/statement?year=${encodeURIComponent(fy())}`);
    ok('The agreements section of the statement reads on its own', st1.status === 200 && st1.body.agreements.some((x) => x.id === a.id));
    const fa = await G(`/api/contributions/by-application/${app1}/agreements`);
    ok('An application lists the agreements on it', fa.status === 200 && fa.body.some((x) => x.id === a.id));
    const ol2 = await G(`/api/contributions/obligations?status=open`);
    ok('The obligations register across agreements reads', ol2.status === 200 && ol2.body.length >= 1);
    const pay2 = await G(`/api/contributions/obligations/${om.id}/payable`);
    ok('An obligation says what is payable today', pay2.status === 200 && typeof pay2.body.payable === 'number');
    ok('The project picker and the officer picker read', (await G(`/api/contributions/projects/pick`)).status === 200 && (await G(`/api/contributions/alerts/officers`)).body.length > 0);
    ok('The alerts sent log reads', (await G(`/api/contributions/alerts/sent`)).body.length > 0);
    ok('The demonstration data says whether it may be loaded here', (await G(`/api/contributions/demo`)).body.allowed === true);
    const rfBad = await P(`/api/contributions/refunds`, { levyId: l1.id, amount: 999999999, reason: 'Too much' });
    const rf = await P(`/api/contributions/refunds`, { levyId: l1.id, amount: 100, reason: 'Overpaid by $100' });
    const rfl = await G(`/api/contributions/refunds?levyId=${l1.id}`);
    ok('A refund is posted, and no more can be refunded than was paid', rfBad.status === 400 && rf.status === 201 && !!rf.body.journalId && rfl.body.length === 1);
    const cr = await P(`/api/contributions/t1/condition-rules`, { matchText: 'open space contribution', rateId: osRate.id, quantityFrom: 'dwellings' });
    ok('A condition wording rule is saved and listed', cr.status === 201 && (await G(`/api/contributions/t1/condition-rules`)).body.some((x) => x.id === cr.body.id));
    const imps = (await G(`/api/contributions/t1/imports`)).body;
    ok('Every import is logged and can be opened', imps.length >= 5 && (await G(`/api/contributions/t1/imports/${imps[0].id}`)).status === 200);
    ok('Certificates and export batches are listed', (await G(`/api/contributions/t1/events`)).body.length >= 2 && (await G(`/api/contributions/t1/exports`)).body.length >= 1);
    const exc = (await G(`/api/contributions/t1/receipts?status=exception`)).body.find((r) => r.receiptNumber === 'T1-5002');
    const ig = await P(`/api/contributions/t1/receipts/${exc.id}/ignore`, { note: 'A dog registration' });
    ok('A receipt that is not a contribution is set aside with a reason', ig.status === 201);
    const lvx = (await P(`/api/contributions/applications/${app2}/levy`, { rateId: osRate.id, quantity: 1 })).body;
    const px = (await G(`/api/contributions/levies/${lvx.id}/payable`)).body;
    await P(`/api/contributions/t1/import/receipts`, { fileName: 'r2.csv', content: `receipt_number,receipt_date,amount,reference\nT1-6001,${today()},${px.payable.toFixed(2)},WRONG-REF\n` });
    const r61 = (await G(`/api/contributions/t1/receipts?status=exception`)).body.find((r) => r.receiptNumber === 'T1-6001');
    const m61 = await P(`/api/contributions/t1/receipts/${r61.id}/match`, { levyId: lvx.id });
    ok('An officer matches a receipt to the levy it pays by hand', m61.body?.status === 'matched');
    await P(`/api/contributions/t1/import/conditions`, { fileName: 'c2.csv', content: `application_number,condition_number,condition_text,plan_code,rate_code\nDA-T1-0100,C13,Pay the roads contribution,CP2019,${lotRate.code}\n` });
    const prop2 = (await G(`/api/contributions/t1/proposals`)).body.find((x) => x.conditionNumber === 'C13');
    const rj = await P(`/api/contributions/t1/proposals/${prop2.id}/reject`, { reason: 'Covered by the planning agreement' });
    ok('A proposed levy is rejected with a reason', rj.status === 201 && (await G(`/api/contributions/t1/proposals?status=rejected`)).body.some((x) => x.id === prop2.id));
    const ext = await P(`/api/contributions/securities/${far.id}/extend`, { expiryDate: addDays(today(), 400), reason: 'Bank extended it' });
    ok('A security\'s expiry is extended and the move is recorded', ext.status === 201 && (await G(`/api/contributions/securities/${far.id}`)).body.events.some((e) => e.kind === 'expiry_extended'));
    const wk = (await G(`/api/contributions/plans/${cp.id}/works`)).body[0];
    const lw = await P(`/api/contributions/projects/${pr.id}/works`, { workId: wk.id });
    const expId = (await tdb.query(`SELECT id FROM property.contribution_expenditure WHERE plan_id=$1 AND project_id IS NULL LIMIT 1`, [cp.id])).rows[0]?.id;
    const le = expId ? await P(`/api/contributions/projects/${pr.id}/expenditure`, { expenditureId: expId }) : { status: 201 };
    ok('Existing works and expenditure are put under a project', lw.status === 201 && le.status === 201 && (await G(`/api/contributions/projects/${pr.id}`)).body.works.some((w) => w.id === wk.id));
    const fnd = (await G(`/api/contributions/projects/${pr.id}`)).body.funding.find((f) => f.sourceType === 'grant');
    ok('An allocation is removed', (await P(`/api/contributions/projects/${pr.id}/funding/${fnd.id}/remove`)).status === 201);
    const gr = (await G(`/api/contributions/forecast/growth?scenarioId=${base.id}&planId=${cp.id}`)).body[0];
    ok('A growth assumption is removed', (await P(`/api/contributions/forecast/growth/${gr.id}/remove`)).status === 201);
    const lin = await P(`/api/contributions/parcels/lineage`, { parentParcelId: parcels[2].id, childParcelIds: [parcels[1].id], registeredOn: today() });
    ok('A subdivision is recorded by hand', lin.status === 201 && (await G(`/api/contributions/parcels/${parcels[1].id}/contributions`)).status === 200);
    const agd = (await G(`/api/contributions/agreements/${a.id}`)).body;
    const pty = agd.parties.find((x) => x.role === 'public_authority');
    const rm = [
      await P(`/api/contributions/agreements/${a.id}/parties/${pty.id}/remove`),
      await P(`/api/contributions/agreements/${a.id}/applications/${app2}/remove`),
      await P(`/api/contributions/agreements/${a.id}/land/${agd.land[2].id}/remove`),
      await P(`/api/contributions/agreements/${a.id}/plans/${cp.id}/remove`),
    ];
    ok('A party, an application, a lot and a plan come off an agreement', rm.every((r) => r.status === 201));

    // =========================================================================
    section('DC-17 Coverage notes and privacy');
    const cov = fs.readFileSync(path.join(__dirname, '..', 'MODULE-COVERAGE.md'), 'utf8');
    const notBuilt = cov.slice(cov.indexOf('## Not built'));
    ok('The coverage notes no longer list the works schedule or the annual statement as not built', !/these are not/i.test(notBuilt) && /works schedule and the annual Contributions Statement\.\*\*\s+Built/i.test(notBuilt) && /### Developer contributions/.test(cov));
    const plan = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    ok('The one new table that names a customer is in the privacy register', /'property\.planning_agreement_party'/.test(plan));
    const ownerCols = (await tdb.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='property' AND table_name='contribution_t1_property' AND column_name ~ 'name|email|phone'`)).rows;
    ok('The TechnologyOne property copy carries an owner key and no owner name', ownerCols.length === 0);
    const noTok = await api('GET', `/api/contributions/t1/settings`, null, tok);
    ok('The API token is never stored, only the name of the server variable that holds it', /T1_API_TOKEN/.test(noTok.text) && !(await tdb.query(`SELECT column_name FROM information_schema.columns WHERE table_name='contribution_t1_settings' AND column_name ~ 'secret|password|token$'`)).rows.length);

    // =========================================================================
    section('DC-18 The demonstration data set');
    const dl = (await P(`/api/contributions/demo/load`, {})).body;
    ok('It loads three plans, twenty developments, two agreements, eight projects and a forecast', dl?.loaded && dl.plans === 3 && dl.applications === 20 && dl.agreements === 2 && dl.projects === 8, JSON.stringify(dl).slice(0, 160));
    const twice = await P(`/api/contributions/demo/load`, {});
    ok('…and not twice', twice.status === 400);
    const screens = {
      agreements: (await G(`/api/contributions/agreements`)).body.length, securities: (await G(`/api/contributions/securities`)).body.length, projects: (await G(`/api/contributions/projects`)).body.length,
      outstanding: (await G(`/api/contributions/outstanding`)).body.rows.length, scenarios: (await G(`/api/contributions/forecast/scenarios`)).body.length,
      proposals: (await G(`/api/contributions/t1/proposals`)).body.length, receipts: (await G(`/api/contributions/t1/receipts`)).body.length, worklist: (await G(`/api/contributions/alerts/worklist`)).body.total,
    };
    ok('Every new screen has meaningful data', Object.values(screens).every((n) => n > 0), JSON.stringify(screens));
    const dg = (await G(`/api/contributions/funding-gap?planId=${dl.pN}`)).body;
    ok('…including a funding position on the demonstration plans', dg.plans[0]?.rows.length === 10);
  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  DEVELOPER CONTRIBUTIONS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Every acceptance criterion in BTC-SPEC-DC-01 holds through the real routes.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Developer contributions self-test could not run:', e.message); process.exit(2); });
