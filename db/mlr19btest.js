/* =============================================================================
 * LGERP build 19b: workers compensation.
 *
 *   1. Industry rates for each policy year and the council's figures, confirmed.
 *   2. Employers, and policy years: the deposit premium on estimated wages, the
 *      minimum premium, and declaring the actual wages after the year ends with
 *      the adjustment invoiced or credited.
 *   3. Claims against the policy for the year of injury, late claims, decisions,
 *      payments only on an accepted claim, and closing.
 *   4. The resident's side: an employer's own policies and declaring wages; a
 *      worker's own claims and lodging one; employers never listed, and an
 *      employer never sees the injury or the payments.
 *   5. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr19b-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr19btest';
const PORT = 4422;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 19b self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);



    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
    const [cA, cB, cC] = custs.map((r) => r.id);
    const nameOf = Object.fromEntries(custs.map((r) => [r.id, r.full_name]));
    const today = plusDays(0);
    const yearOf = (iso) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); const s = m >= 7 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
    const THIS = yearOf(today), s0 = +THIS.slice(0, 4), LAST = `${s0 - 1}-${String(s0 % 100).padStart(2, '0')}`;
    const inLast = `${s0}-03-10`;   // a date in last year's policy year, more than 30 days ago
    const invTotal = async (cust) => Number((await one(`SELECT coalesce(sum(i.total),0) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cust])).n);
    const credits = async (cust) => Number((await one(`SELECT count(*)::int AS n FROM property.ar_transaction t JOIN property.ar_debtor d ON d.id = t.debtor_id WHERE d.customer_id=$1 AND t.txn_type='credit'`, [cust])).n);

    /* ===================================================================== */
    section('1. Rates and figures the council confirms');
    const r0 = await G(`/api/workers-comp/rates?year=${LAST}`);
    ok('Every industry is listed for the year, none rated', r0.status === 200 && r0.body.length === 9 && r0.body.every((r) => r.ratePct == null && !r.confirmed));
    ok('A policy year is written like 2026-27', (await G('/api/workers-comp/rates?year=2026')).status === 400 && (await G('/api/workers-comp/rates?year=2026-28')).status === 400);
    ok('A rate is 0 to 50 per cent', (await PUT(`/api/workers-comp/rates/${LAST}/retail`, { ratePct: 60 })).status === 400);
    ok('A rate is set before it is confirmed', (await P(`/api/workers-comp/rates/${LAST}/retail/confirm`, {})).status === 400);
    for (const [y, i, pct] of [[LAST, 'retail', 1.5], [LAST, 'construction', 4], [THIS, 'retail', 1.8], [THIS, 'construction', 4.2]]) { await PUT(`/api/workers-comp/rates/${y}/${i}`, { ratePct: pct }); await P(`/api/workers-comp/rates/${y}/${i}/confirm`, {}); }
    ok('Rates are kept for each year separately', (await G(`/api/workers-comp/rates?year=${LAST}`)).body.find((r) => r.industryCode === 'retail').ratePct === 1.5 && (await G(`/api/workers-comp/rates?year=${THIS}`)).body.find((r) => r.industryCode === 'retail').ratePct === 1.8);
    await PUT(`/api/workers-comp/rates/${THIS}/construction`, { ratePct: 4.5 });
    ok('Changing a confirmed rate clears the confirmation', (await G(`/api/workers-comp/rates?year=${THIS}`)).body.find((r) => r.industryCode === 'construction').confirmed === false);
    ok('The industries and the council\'s figures are listed, none confirmed', (await G('/api/workers-comp/industries')).body.length === 9 && (await G('/api/workers-comp/settings')).body.every((x) => !x.confirmed));
    ok('Days are whole numbers', (await PUT('/api/workers-comp/settings/claim_days', { amount: 2.5 })).status === 400);

    /* ===================================================================== */
    section('2. Employers and policy years');
    ok('An employer needs an industry', (await P('/api/workers-comp/employers', { employerName: 'X' })).status === 400);
    ok('An ABN is 11 digits', (await P('/api/workers-comp/employers', { employerName: 'X', industryCode: 'retail', abn: '123' })).status === 400);
    const eA = await P('/api/workers-comp/employers', { customerId: cA, employerName: 'Pine Store', industryCode: 'retail', abn: '51 824 753 556' });
    ok('An employer is registered with its own number', eA.status < 300 && /^WCE\d+$/.test(eA.body.employerNumber) && eA.body.abn === '51824753556' && eA.body.status === 'registered', msgOf(eA));
    const A = eA.body.id;
    ok('…not twice with the same ABN', (await P('/api/workers-comp/employers', { employerName: 'Pine Store again', industryCode: 'retail', abn: '51824753556' })).status === 400);
    const eB = await P('/api/workers-comp/employers', { customerId: cB, industryCode: 'construction' });
    ok('An employer named from the customer record', eB.status < 300 && eB.body.employerName === nameOf[cB]);
    const B = eB.body.id;
    const noMin = await P(`/api/workers-comp/employers/${A}/policies`, { policyYear: LAST, estimatedWages: 200000 });
    ok('No policy until the council confirms the minimum premium', noMin.status === 400 && /minimum premium/.test(msgOf(noMin)), msgOf(noMin));
    for (const [c, a] of [['min_premium', 500], ['declare_days', 60], ['claim_days', 30]]) { await PUT(`/api/workers-comp/settings/${c}`, { amount: a }); await P(`/api/workers-comp/settings/${c}/confirm`, {}); }
    const noRate = await P(`/api/workers-comp/employers/${B}/policies`, { policyYear: THIS, estimatedWages: 100000 });
    ok('No policy where the year\'s rate for the industry is not confirmed', noRate.status === 400 && /rate for building and construction/.test(msgOf(noRate)), msgOf(noRate));
    await P(`/api/workers-comp/rates/${THIS}/construction/confirm`, {});
    const inv0 = await invTotal(cA);
    const pA = await P(`/api/workers-comp/employers/${A}/policies`, { policyYear: LAST, estimatedWages: 200000, estimatedWorkers: 4 });
    ok('The deposit premium is the estimated wages times the rate (1.5% of 200,000 is 3,000), invoiced to the employer', pA.status < 300 && pA.body.depositPremium === 3000 && pA.body.ratePct === 1.5 && (await invTotal(cA)) === inv0 + 3000, msgOf(pA));
    ok('…once for each year', (await P(`/api/workers-comp/employers/${A}/policies`, { policyYear: LAST, estimatedWages: 1 })).status === 400);
    const pB = await P(`/api/workers-comp/employers/${B}/policies`, { estimatedWages: 5000 });
    ok('A small payroll pays the minimum premium; the year defaults to this one', pB.status < 300 && pB.body.depositPremium === 500 && pB.body.policyYear === THIS);
    const pA2 = await P(`/api/workers-comp/employers/${A}/policies`, { policyYear: THIS, estimatedWages: 100000 });
    ok('This year uses this year\'s rate', pA2.status < 300 && pA2.body.depositPremium === 1800);
    const early = await P(`/api/workers-comp/policies/${pA2.body.id}/declare`, { declaredWages: 90000 });
    ok('Wages are not declared before the year ends', early.status === 400 && /once the year ends/.test(msgOf(early)));
    const lastEnd = `${s0}-06-30`;
    const emp = await G(`/api/workers-comp/employers/${A}`);
    const last = emp.body.policies.find((p) => p.policyYear === LAST);
    ok('A year that has ended can be declared, by the council\'s number of days after it ends', last.canDeclare === true && last.yearEnds === lastEnd && last.declareBy === plusDaysFrom(lastEnd, 60));
    const due = await G('/api/workers-comp/due');
    ok('It is listed as due', due.status === 200 && due.body.length === 1 && due.body[0].policyId === pA.body.id);
    const inv1 = await invTotal(cA);
    const dec = await P(`/api/workers-comp/policies/${pA.body.id}/declare`, { declaredWages: 260000, declaredWorkers: 5 });
    ok('Declaring higher wages adjusts the premium (3,900) and invoices the 900 more', dec.status < 300 && dec.body.finalPremium === 3900 && dec.body.adjustment === 900 && dec.body.status === 'adjusted' && (await invTotal(cA)) === inv1 + 900 && /^Invoice /.test(dec.body.adjustmentRef), msgOf(dec));
    ok('…once', (await P(`/api/workers-comp/policies/${pA.body.id}/declare`, { declaredWages: 1 })).status === 400);
    const pBl = await P(`/api/workers-comp/employers/${B}/policies`, { policyYear: LAST, estimatedWages: 100000 });
    ok('Last year\'s construction rate gives 4,000', pBl.status < 300 && pBl.body.depositPremium === 4000);
    const cr0 = await credits(cB);
    const decB = await P(`/api/workers-comp/policies/${pBl.body.id}/declare`, { declaredWages: 60000 });
    ok('Declaring lower wages credits the overpayment (2,400 premium, 1,600 back)', decB.status < 300 && decB.body.finalPremium === 2400 && decB.body.adjustment === -1600 && (await credits(cB)) === cr0 + 1 && /^Credit /.test(decB.body.adjustmentRef), msgOf(decB));
    ok('Nothing is due any more', (await G('/api/workers-comp/due')).body.length === 0);

    /* ===================================================================== */
    section('3. Claims');
    const futC = await P('/api/workers-comp/claims', { employerId: A, workerName: 'Sam Worker', injuryDate: plusDays(1), injury: 'x' });
    ok('An injury is not dated in the future', futC.status === 400);
    const noPol = await P('/api/workers-comp/claims', { employerId: A, workerName: 'Sam Worker', injuryDate: `${s0 - 3}-08-01`, injury: 'Back strain' });
    ok('A claim needs a policy covering the date of injury', noPol.status === 400 && /no policy for/.test(msgOf(noPol)));
    const lateNo = await P('/api/workers-comp/claims', { employerId: A, workerName: 'Sam Worker', injuryDate: inLast, injury: 'Back strain lifting stock' });
    ok('A claim lodged after the council\'s 30 days says why', lateNo.status === 400 && /more than 30 days ago/.test(msgOf(lateNo)), msgOf(lateNo));
    const cl = await P('/api/workers-comp/claims', { employerId: A, workerCustomerId: cC, injuryDate: inLast, injury: 'Back strain lifting stock', lateReason: 'Thought it would heal' });
    ok('A late claim is lodged with its reason, against last year\'s policy', cl.status < 300 && /^WCC\d+$/.test(cl.body.claimNumber) && cl.body.policyYear === LAST && cl.body.workerName === nameOf[cC] && cl.body.status === 'lodged', msgOf(cl));
    const C1 = cl.body.id;
    ok('No payment on a claim not yet accepted', (await P(`/api/workers-comp/claims/${C1}/payments`, { kind: 'medical', amount: 100 })).status === 400);
    ok('Declining needs a reason', (await P(`/api/workers-comp/claims/${C1}/decide`, { decision: 'decline' })).status === 400);
    const acc = await P(`/api/workers-comp/claims/${C1}/decide`, { decision: 'accept' });
    ok('An officer accepts it', acc.status < 300 && acc.body.status === 'accepted' && acc.body.decidedOn === today);
    ok('…once', (await P(`/api/workers-comp/claims/${C1}/decide`, { decision: 'decline', note: 'x' })).status === 400);
    ok('A weekly payment gives its period', (await P(`/api/workers-comp/claims/${C1}/payments`, { kind: 'weekly', amount: 800 })).status === 400);
    ok('…which does not start before the injury', (await P(`/api/workers-comp/claims/${C1}/payments`, { kind: 'weekly', amount: 800, periodFrom: plusDaysFrom(inLast, -3), periodTo: plusDaysFrom(inLast, 4) })).status === 400);
    await P(`/api/workers-comp/claims/${C1}/payments`, { kind: 'weekly', amount: 800, periodFrom: inLast, periodTo: plusDaysFrom(inLast, 6), reference: 'EFT1' });
    const pay2 = await P(`/api/workers-comp/claims/${C1}/payments`, { kind: 'medical', amount: 245.5, payee: 'Island Physio' });
    ok('Payments are recorded and totalled; the payee defaults to the worker', pay2.status < 300 && pay2.body.payments.length === 2 && pay2.body.paid === 1045.5 && pay2.body.payments[0].payee === nameOf[cC] && pay2.body.payments[1].payee === 'Island Physio');
    const cl2 = await P('/api/workers-comp/claims', { employerId: B, workerName: 'Jo Builder', injuryDate: plusDays(-2), injury: 'Cut hand on saw' });
    ok('A recent claim needs no reason', cl2.status < 300 && cl2.body.policyYear === THIS && cl2.body.lateReason === null);
    const dcl = await P(`/api/workers-comp/claims/${cl2.body.id}/decide`, { decision: 'decline', note: 'Injury happened off site, outside work hours' });
    ok('A declined claim records why', dcl.status < 300 && dcl.body.status === 'declined' && /off site/.test(dcl.body.decisionNote));
    ok('Closing needs a reason, and only an accepted claim is closed', (await P(`/api/workers-comp/claims/${C1}/close`, {})).status === 400 && (await P(`/api/workers-comp/claims/${cl2.body.id}/close`, { note: 'x' })).status === 400);
    const dash = await G('/api/workers-comp/dashboard');
    ok('The dashboard counts employers and claims', dash.status === 200 && dash.body.employers === 2 && dash.body.claimsOpen === 1 && dash.body.claimsWaiting === 0 && dash.body.unconfirmedSettings === 0, JSON.stringify(dash.body));
    ok('The claims list and filter work', (await G('/api/workers-comp/claims')).body.length === 2 && (await G('/api/workers-comp/claims?status=declined')).body.length === 1);
    const ces = await P(`/api/workers-comp/employers/${B}/status`, { status: 'ceased' });
    const ces2 = await P(`/api/workers-comp/employers/${B}/status`, { status: 'ceased', note: 'Business sold' });
    ok('Ceasing an employer needs a reason, then no new policy year opens', ces.status === 400 && ces2.status < 300 && ces2.body.status === 'ceased' && (await P(`/api/workers-comp/employers/${B}/policies`, { policyYear: `${s0 + 1}-${String((s0 + 2) % 100).padStart(2, '0')}`, estimatedWages: 1 })).status === 400);

    /* ===================================================================== */
    section('4. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'wc.a@example.test', crypt('WcA1!xxx', gen_salt('bf',10)), true, now()), ($2,'wc.b@example.test', crypt('WcB1!xxx', gen_salt('bf',10)), true, now()), ($3,'wc.c@example.test', crypt('WcC1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB, cC]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('wc.a@example.test', 'WcA1!xxx'), tB = await tok('wc.b@example.test', 'WcB1!xxx'), tC = await tok('wc.c@example.test', 'WcC1!xxx');
    const mA = await api('GET', '/api/portal/workers-comp', null, tA);
    ok('An employer sees their registration and both policy years', mA.status === 200 && mA.body.employers.length === 1 && mA.body.employers[0].policies.length === 2 && mA.body.claims.length === 0);
    const seen = mA.body.employers[0].claims;
    ok('…and who has claimed and where it stands, but never the injury or the payments', seen.length === 1 && seen[0].workerName === nameOf[cC] && seen[0].status === 'accepted' && !JSON.stringify(mA.body).includes('Back strain') && !JSON.stringify(mA.body).includes('1045') && !JSON.stringify(mA.body).includes('Physio'));
    const mC = await api('GET', '/api/portal/workers-comp', null, tC);
    ok('The worker sees their own claim, the injury and the payments', mC.status === 200 && mC.body.employers.length === 0 && mC.body.claims.length === 1 && mC.body.claims[0].paid === 1045.5 && mC.body.claims[0].payments.length === 2 && mC.body.claims[0].injury === 'Back strain lifting stock');
    const thisPolA = mA.body.employers[0].policies.find((p) => p.policyYear === THIS);
    const dOther = await api('POST', `/api/portal/workers-comp/policies/${thisPolA.id}/declare`, { declaredWages: 1 }, tB);
    ok('Nobody declares wages on another employer\'s policy', dOther.status === 403);
    const dEarly = await api('POST', `/api/portal/workers-comp/policies/${thisPolA.id}/declare`, { declaredWages: 90000 }, tA);
    ok('…and the employer not before the year ends', dEarly.status === 400);
    await tdb.query(`UPDATE property.wc_policy SET status='open', declared_wages=NULL, declared_workers=NULL, declared_on=NULL, final_premium=NULL, adjustment=NULL, adjustment_ref=NULL WHERE id=$1`, [pA.body.id]);
    const dA = await api('POST', `/api/portal/workers-comp/policies/${pA.body.id}/declare`, { declaredWages: 200000 }, tA);
    ok('The employer declares in the app; wages as estimated mean no adjustment', dA.status < 300 && dA.body.adjustment === 0 && dA.body.finalPremium === 3000 && Object.keys(dA.body).sort().join() === 'adjustment,finalPremium,policyYear', msgOf(dA));
    ok('…recorded as declared in the app', (await one(`SELECT declared_in_app FROM property.wc_policy WHERE id=$1`, [pA.body.id])).declared_in_app === true);
    const bad = await api('POST', '/api/portal/workers-comp/claims', { employerRef: '99999999999', injuryDate: plusDays(-1), injury: 'Twisted ankle' }, tB);
    ok('A worker names the employer by ABN or number; an unknown one is refused without listing any', bad.status === 400 && /No employer in the scheme/.test(msgOf(bad)));
    const byId = await api('POST', '/api/portal/workers-comp/claims', { employerId: A, injuryDate: plusDays(-1), injury: 'Twisted ankle' }, tB);
    ok('…and an employer id in the body is not taken', byId.status === 400);
    const wc = await api('POST', '/api/portal/workers-comp/claims', { employerRef: eA.body.employerNumber.toLowerCase(), injuryDate: plusDays(-1), injury: 'Twisted ankle on the loading dock', workerCustomerId: cC }, tB);
    ok('A worker lodges a claim by the employer number, as themselves whatever the body says', wc.status < 300 && wc.body.status === 'lodged' && (await one(`SELECT worker_customer_id, lodged_in_app FROM property.wc_claim WHERE id=$1`, [wc.body.id])).worker_customer_id === cB, msgOf(wc));
    const wc2 = await api('POST', '/api/portal/workers-comp/claims', { employerRef: '51824753556', injuryDate: inLast, injury: 'Old injury' }, tB);
    ok('…or by ABN, and a late one still needs its reason', wc2.status === 400 && /more than 30 days/.test(msgOf(wc2)));
    const mB = await api('GET', '/api/portal/workers-comp', null, tB);
    ok('The worker\'s claim shows in their app; they also see their own (ceased) employer record', mB.body.claims.length === 1 && mB.body.claims[0].status === 'lodged' && mB.body.employers.length === 1 && mB.body.employers[0].status === 'ceased');
    ok('Staff see it as lodged in the app', (await G(`/api/workers-comp/claims/${wc.body.id}`)).body.lodgedInApp === true);
    ok('Nobody signed out sees anything', [401, 403].includes((await api('GET', '/api/portal/workers-comp')).status));
    const audited = await one(`SELECT count(*)::int AS n FROM audit.audit_log WHERE entity_table IN ('wc_employer','wc_policy','wc_claim','wc_payment') AND changed_by IS NOT NULL`);
    ok('Staff changes are attributed in the audit log', audited.n > 5);

    /* ===================================================================== */
    section('5. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'workers-comp', 'workers-comp.controller.ts'));
    ok('Deciding and closing a claim and ceasing an employer need the register permission; rates and figures need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\('claims\/:id\/decide'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\('claims\/:id\/close'\)/.test(ctl) && /@RequirePermission\('councilsvc\.register'\) @Post\('employers\/:id\/status'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('rates\/:year\/:industry'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('settings\/:code'\)/.test(ctl));
    const portalCtl = code(path.join(API, 'portal', 'portal.controller.ts'));
    ok('The resident routes take the customer from the session and list no employers', /lodgeMyClaim[\s\S]{0,400}residentCustomerId: me/.test(portalCtl) && !/workers-comp\/employers/.test(portalCtl));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has the employers, claims and declarations due, and the rates under Setup and Maintenance', /label: 'Workers Comp Employers'/.test(ws) && /label: 'Workers Comp Claims'/.test(ws) && /label: 'Wage Declarations Due'/.test(ws) && /label: 'Workers Comp Rates'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:wcemployers', 'councilsvc:wcclaims', 'councilsvc:wcdue', 'councilsvc:wcrates'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic employer registration is gone from the pack, and named where it is handled', !/NIRC-WORKCOMP/.test(pack) && /Workers Comp Employers/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the scheme', ['wc_employer', 'wc_claim'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident workers compensation routes', /p: '\/api\/portal\/workers-comp', how: 'session'/.test(sec) && /p: '\/api\/portal\/workers-comp\/policies\/:id\/declare', how: 'idor'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has Workers compensation, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyWorkersComp'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyWorkersCompScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyWorkersCompScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyWorkersCompScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-19b', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('workers compensation: build crm-2026-11-19b'));
    const words = [read(path.join(WEB, 'WorkersComp.tsx')), read(path.join(MOB, 'screens', 'MyWorkersCompScreen.tsx')), read(path.join(API, 'workers-comp', 'workers-comp.service.ts')), read(path.join(__dirname, 'migrations', '0480_workers_compensation_19b.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
