/* =============================================================================
 * LGERP build 21a: activities on public land and roads, reviews of
 * determination, and bond refund claims (from the review of a council's forms).
 *
 *   1. The new approval types are loaded switched off, with their questions and
 *      wording, and a council switches one on and a resident applies for it.
 *   2. Reviews of determination: the period and fee confirmed, only the
 *      applicant's own decision, once at a time, decided by another officer.
 *   3. Bond refund claims: only the resident's own bonds, no bank details, the
 *      refund raised through the Trust Register's own flow.
 *   4. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr21a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr21atest';
const PORT = 4425;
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
  console.log('LGERP 21a self-test, building a throwaway test database…');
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
    const today = plusDays(0);
    const NEW = ['AMUSEMENT_DEVICE','TEMP_STRUCTURE','CLOTHING_BIN','GROUND_ANCHOR','CTMP','OPEN_SPACE_ACCESS','VERGE_GARDEN','ENCROACHMENT','GREYWATER','WATERCRAFT_STORAGE','HORIZ_BANNER','ROAD_LEASE','LEGAL_TRANSACTION','TREE_COUNCIL_SOLAR','TREE_COUNCIL_VIEW','EVENT_BINS','OTHER_ACTIVITY'];
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'pr.a@example.test', crypt('PrA1!xxx', gen_salt('bf',10)), true, now()), ($2,'pr.b@example.test', crypt('PrB1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('pr.a@example.test', 'PrA1!xxx'), tB = await tok('pr.b@example.test', 'PrB1!xxx');

    /* ===================================================================== */
    section('1. The new approval types');
    const types = (await G('/api/permits/types')).body;
    const mine = types.filter((t) => NEW.includes(t.code));
    ok('Every new approval type is loaded, switched off, with no fee asserted', mine.length === NEW.length && mine.every((t) => t.isActive === false && Number(t.defaultFee) === 0), mine.map((t) => t.code).join());
    const verge = mine.find((t) => t.code === 'VERGE_GARDEN');
    const vf = (await G(`/api/permits/types/${verge.id}/fields`)).body;
    ok('Each asks its own questions (a verge garden asks the area, the plants, the clear path and the dial before you dig reference)', vf.length === 4 && vf.some((f) => f.code === 'clear_path' && f.required));
    ok('Each says in its own words what it is, with its legislation', /Roads Act/.test(verge.statutoryReference || '') && mine.find((t) => t.code === 'GROUND_ANCHOR').requiresProperty === true);
    const offered = (await api('GET', '/api/portal/permit-types', null, tA)).body;
    ok('A switched-off type is not offered in the app', !offered.some((t) => t.name === verge.name));
    const on = await P('/api/permits/types', { ...verge, isActive: true, defaultFee: 85 });
    ok('A council switches one on with its fee', on.status < 300);
    const offered2 = (await api('GET', '/api/portal/permit-types', null, tA)).body;
    const vt = offered2.find((t) => t.id === verge.id);
    ok('…and then it is offered in the app, asking its own questions and not a place (the verge outside the property)', !!vt && vt.fee === 85 && vt.asksLocation === false && (vt.fields || []).length >= 4, JSON.stringify(vt || {}).slice(0, 200));
    const prop = (await one(`SELECT id FROM property.property ORDER BY created_at LIMIT 1`)).id;
    await tdb.query(`INSERT INTO property.customer_property_link (customer_id, property_id, relationship, is_verified) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [cA, prop]).catch(() => {});
    const myProps = (await api('GET', '/api/portal/properties', null, tA)).body || [];
    const propId = (myProps[0] && (myProps[0].id || myProps[0].propertyId)) || prop;
    const noAnswers = await api('POST', '/api/portal/permits', { permitTypeId: verge.id, propertyId: propId, description: 'Native grasses' }, tA);
    ok('The required answers are asked for', noAnswers.status === 400 && /Please complete/.test(msgOf(noAnswers)), msgOf(noAnswers));
    const app = await api('POST', '/api/portal/permits', { permitTypeId: verge.id, propertyId: propId, description: 'Native grasses and lomandra', customData: { area: 6, plants: 'Lomandra, native grasses', clear_path: true, dial_before_you_dig: 'BYDA-12345' } }, tA);
    ok('A resident applies for a verge garden in the app', app.status < 300 && !!app.body?.permitNumber, msgOf(app));
    const P1 = app.body.id;

    /* ===================================================================== */
    section('2. Reviews of determination');
    const ref = await P(`/api/permits/${P1}/refuse`, { reason: 'The garden would block sight lines at the driveway.' });
    ok('The application is refused with a reason', ref.status < 300);
    const r0 = await api('GET', `/api/portal/permits/${P1}/review`, null, tA);
    ok('Until the council confirms its review period, no review is offered, and the app says why', r0.status === 200 && r0.body.canReview === false && /review period/.test(r0.body.reason || ''), JSON.stringify(r0.body));
    ok('The review rules are listed, none confirmed', (await G('/api/permit-reviews/rules')).body.every((r) => !r.confirmed));
    ok('A review period is whole days', (await PUT('/api/permit-reviews/rules/review_days', { amount: 2.5 })).status === 400);
    for (const [k, a] of [['review_days', 28], ['review_fee', 0]]) { await PUT(`/api/permit-reviews/rules/${k}`, { amount: a }); await P(`/api/permit-reviews/rules/${k}/confirm`, {}); }
    const r1 = await api('GET', `/api/portal/permits/${P1}/review`, null, tA);
    ok('Then the applicant is offered a review of the refusal, with the days left', r1.body.canReview === true && r1.body.about === 'refusal' && r1.body.daysLeft === 28 && r1.body.fee === 0, JSON.stringify(r1.body));
    ok('Nobody else is', (await api('GET', `/api/portal/permits/${P1}/review`, null, tB)).status === 403 && (await api('POST', `/api/portal/permits/${P1}/review`, { grounds: 'Somebody else trying to ask for a review of this.' }, tB)).status === 403);
    ok('Grounds are a few sentences', (await api('POST', `/api/portal/permits/${P1}/review`, { grounds: 'No.' }, tA)).status === 400);
    const rq = await api('POST', `/api/portal/permits/${P1}/review`, { grounds: 'The plants are under 50 centimetres and the driveway sight line is kept clear on both sides.' }, tA);
    ok('The applicant asks for a review in the app', rq.status < 300 && /^RV\d+$/.test(rq.body.reviewNumber) && rq.body.status === 'lodged', msgOf(rq));
    ok('…once at a time', (await api('POST', `/api/portal/permits/${P1}/review`, { grounds: 'A second request while the first is still open.' }, tA)).status === 400);
    const list = await G('/api/permit-reviews?status=lodged');
    const RV = list.body.find((x) => x.permitId === P1);
    ok('Staff see it with the original reason for refusal', !!RV && RV.lodgedInApp === true && /sight lines/.test(RV.refusedReason || ''));
    const staffId = (await one(`SELECT id FROM platform.app_user WHERE lower(username)='gloria'`)).id;
    await tdb.query(`UPDATE property.permit_review SET original_decider=$2 WHERE id=$1`, [RV.id, staffId]);
    const same = await P(`/api/permit-reviews/${RV.id}/decide`, { outcome: 'upheld', note: 'Upheld.' });
    ok('The officer who made the original decision does not decide the review', same.status === 403, msgOf(same));
    await tdb.query(`UPDATE property.permit_review SET original_decider=NULL WHERE id=$1`, [RV.id]);
    ok('A refusal is not varied', (await P(`/api/permit-reviews/${RV.id}/decide`, { outcome: 'varied', note: 'x' })).status === 400);
    ok('Reasons are given', (await P(`/api/permit-reviews/${RV.id}/decide`, { outcome: 'overturned' })).status === 400);
    const ov = await P(`/api/permit-reviews/${RV.id}/decide`, { outcome: 'overturned', note: 'Site visit confirmed the sight line is kept clear.' });
    ok('Overturned, the application goes back for assessment', ov.status < 300 && ov.body.status === 'overturned' && (await one(`SELECT status, refused_reason FROM property.permit WHERE id=$1`, [P1])).status === 'under_review', msgOf(ov));
    ok('The approval\'s history records the review', ((await G(`/api/permits/${P1}/history`)).body || []).some((e) => /Review of determination/.test(e.eventType || e.event_type || '')));
    const rA = await api('GET', `/api/portal/permits/${P1}/review`, null, tA);
    ok('The applicant sees the outcome and the reasons', rA.body.review.status === 'overturned' && /sight line/.test(rA.body.review.decisionNote));
    await P(`/api/permits/${P1}/issue`, {});
    await P(`/api/permits/${P1}/conditions`, { text: 'Plants no higher than 50 centimetres within 2 metres of the driveway.' });
    const rc = await api('GET', `/api/portal/permits/${P1}/review`, null, tA);
    ok('An approval with conditions can have its conditions reviewed', rc.body.canReview === true && rc.body.about === 'conditions', JSON.stringify(rc.body));
    await PUT('/api/permit-reviews/rules/review_fee', { amount: 120 }); await P('/api/permit-reviews/rules/review_fee/confirm', {});
    const rq2 = await api('POST', `/api/portal/permits/${P1}/review`, { grounds: 'Two metres is more than the driveway splay needs; one metre keeps the sight line.' }, tA);
    ok('With a review fee confirmed, the fee is invoiced to the applicant', rq2.status < 300 && !!rq2.body.invoiceNumber, msgOf(rq2));
    ok('The officer who issued it is recorded as the original decider, so cannot decide this review', (await P(`/api/permit-reviews/${rq2.body.id}/decide`, { outcome: 'upheld', note: 'x' })).status === 403);
    await tdb.query(`UPDATE property.permit_review SET original_decider=NULL WHERE id=$1`, [rq2.body.id]);
    ok('Conditions are not overturned', (await P(`/api/permit-reviews/${rq2.body.id}/decide`, { outcome: 'overturned', note: 'x' })).status === 400);
    const vr = await P(`/api/permit-reviews/${rq2.body.id}/decide`, { outcome: 'varied', note: 'Condition varied to 1 metre from the driveway.' });
    ok('Conditions are varied with what changed recorded', vr.status < 300 && vr.body.status === 'varied');
    const rqS = await P(`/api/permit-reviews/permits/${P1}`, { grounds: 'Lodged at the counter and then withdrawn by staff at the applicant\'s request.' });
    ok('Staff withdraw a review at the applicant\'s request', rqS.status < 300 && (await P(`/api/permit-reviews/${rqS.body.id}/withdraw`, {})).body.status === 'withdrawn', msgOf(rqS));
    const rq3 = await P(`/api/permit-reviews/permits/${P1}`, { grounds: 'A staff-lodged review on behalf of the applicant at the counter.' });
    const wd = await api('POST', `/api/portal/permit-reviews/${rq3.body.id}/withdraw`, {}, tA), wdB = await api('POST', `/api/portal/permit-reviews/${rq3.body.id}/withdraw`, {}, tB);
    ok('A review lodged at the counter is withdrawn by the applicant, not by anyone else', rq3.status < 300 && wdB.status === 403 && wd.status < 300 && wd.body.status === 'withdrawn');
    await tdb.query(`UPDATE property.permit SET decision_date = current_date - 40 WHERE id=$1`, [P1]);
    const late = await api('GET', `/api/portal/permits/${P1}/review`, null, tA);
    ok('After the review period, no review is offered, and the app says so', late.body.canReview === false && /days to ask for a review have passed/.test(late.body.reason || ''), JSON.stringify(late.body));

    /* ===================================================================== */
    section('3. Bond refund claims');
    const hold = async (ref, kind, desc, amt, cust) => (await one(`INSERT INTO property.trust_holding (reference, kind, description, amount, received_date, customer_id) VALUES ($1,$2,$3,$4,current_date,$5) RETURNING id`, [ref, kind, desc, amt, cust]));
    const hA = await hold('TR21A1', 'bond', 'Footpath restoration bond, 9 Poplar Avenue', 1500, cA), hC = await hold('TR21A2', 'bond', 'Someone else\'s bond', 900, cC), hU = await hold('TR21A3', 'unclaimed', 'Unclaimed money', 50, cA);
    ok('Holdings are on the trust register', !!hA?.id && !!hC?.id && !!hU?.id, JSON.stringify(hA).slice(0, 120));
    const bA = await api('GET', '/api/portal/bonds', null, tA);
    ok('A resident sees the bonds the council holds for them, not unclaimed money, and not anyone else\'s', bA.status === 200 && bA.body.bonds.length === 1 && bA.body.bonds[0].balance === 1500 && !JSON.stringify(bA.body).includes('Someone else'));
    ok('A resident cannot claim someone else\'s bond', (await api('POST', `/api/portal/bonds/${hC.id}/claim`, {}, tA)).status === 403);
    ok('…and the works finished date is not in the future', (await api('POST', `/api/portal/bonds/${hA.id}/claim`, { worksCompletedOn: plusDays(3) }, tA)).status === 400);
    const cl = await api('POST', `/api/portal/bonds/${hA.id}/claim`, { worksCompletedOn: plusDays(-2), note: 'Footpath relaid, photos available', bsb: '062000', account: '12345678' }, tA);
    ok('The resident claims it back, and no bank details are taken', cl.status < 300 && /^BC\d+$/.test(cl.body.claimNumber) && !JSON.stringify(await one(`SELECT * FROM property.bond_claim WHERE id=$1`, [cl.body.id])).includes('12345678'), msgOf(cl));
    ok('…once at a time', (await api('POST', `/api/portal/bonds/${hA.id}/claim`, {}, tA)).status === 400);
    const C1 = cl.body.id;
    const sc = (await G('/api/bond-claims')).body.find((x) => x.id === C1);
    ok('Staff see the claim with the resident\'s number to call back', !!sc && sc.lodgedInApp === true && sc.balance === 1500);
    const ins = await P(`/api/bond-claims/${C1}/inspection`, { inspectionOn: plusDays(2) });
    ok('An inspection is booked', ins.status < 300 && ins.body.status === 'inspecting');
    ok('The resident sees it booked, and cannot withdraw it now', (await api('GET', '/api/portal/bonds', null, tA)).body.claims[0].status === 'inspecting' && (await api('POST', `/api/portal/bond-claims/${C1}/withdraw`, {}, tA)).status === 400);
    const noCred = await P(`/api/bond-claims/${C1}/refund`, {});
    ok('A refund is not raised without a creditor (the payee is never typed in)', noCred.status === 400);
    const part = await P(`/api/bond-claims/${C1}/refund`, { creditorId: '00000000-0000-0000-0000-000000000000', amount: 1000 });
    ok('A part refund says why', part.status === 400 && /part of the bond/.test(msgOf(part)));
    const cred = await P('/api/ap/creditors', { name: custs[0].full_name, bankBsb: '062000', bankAccount: '12345678', bankAccountName: custs[0].full_name });
    const credId = cred.body?.id;
    await tdb.query(`UPDATE property.ap_creditor SET customer_id=$2, bank_bsb='062000', bank_account='12345678' WHERE id=$1`, [credId, cA]);
    const rf = await P(`/api/bond-claims/${C1}/refund`, { creditorId: credId, amount: 1300, note: 'Two pavers cracked; $200 kept to replace them.' });
    ok('The refund is raised through the Trust Register\'s own refund flow, waiting for the bank details to be confirmed', rf.status < 300 && rf.body.status === 'refund_raised' && rf.body.refundStatus === 'requested' && rf.body.refundAmount === 1300, msgOf(rf));
    const mA = await api('GET', '/api/portal/bonds', null, tA);
    ok('The resident sees the refund on its way, the amount and why part was kept', mA.body.claims[0].status === 'refund_raised' && mA.body.claims[0].refundAmount === 1300 && /pavers/.test(mA.body.claims[0].decisionNote));
    const hA2 = await hold('TR21A4', 'deposit', 'Hall key deposit', 100, cA);
    const cl2 = await api('POST', `/api/portal/bonds/${hA2.id}/claim`, {}, tA);
    ok('Declining needs the reason', (await P(`/api/bond-claims/${cl2.body.id}/decline`, {})).status === 400);
    const dc = await P(`/api/bond-claims/${cl2.body.id}/decline`, { note: 'The key has not been returned yet.' });
    ok('A declined claim says why, and the resident can claim again', dc.status < 300 && dc.body.status === 'declined' && (await api('POST', `/api/portal/bonds/${hA2.id}/claim`, {}, tA)).status < 300);
    ok('The dashboard counts what is waiting', (await G('/api/permit-reviews/dashboard')).body.typesSwitchedOff === NEW.length - 1);
    ok('One claim opens', (await G(`/api/bond-claims/${C1}`)).body.claimNumber === cl.body.claimNumber && (await G(`/api/permit-reviews/${RV.id}`)).body.reviewNumber === RV.reviewNumber);
    ok('Staff can lodge a claim and a review at the counter', (await P(`/api/bond-claims/holdings/${hC.id}`, { note: 'At the counter' })).status < 300 && (await G(`/api/permit-reviews/permits/${P1}/reviewable`)).status === 200);
    const audited = await one(`SELECT count(*)::int AS n FROM audit.audit_log WHERE entity_table IN ('permit_review','bond_claim','permit_review_rule') AND changed_by IS NOT NULL`);
    ok('Staff changes are attributed in the audit log', audited.n > 3);
    ok('Nobody signed out sees anything', [401, 403].includes((await api('GET', '/api/portal/bonds')).status));

    /* ===================================================================== */
    section('4. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'permit-reviews', 'permit-reviews.controller.ts'));
    ok('Deciding a review needs permits.edit; the review rules need configuration; bond claims sit with receivables', /@RequirePermission\('permits\.edit'\) @Post\(':id\/decide'\)/.test(ctl) && /@RequirePermission\('admin\.config'\) @Put\('rules\/:code'\)/.test(ctl) && /@PermScope\('receivables'\)/.test(ctl));
    const svc = read(path.join(API, 'permit-reviews', 'permit-reviews.service.ts'));
    ok('A refund goes through the Trust Register, not around it', /this\.trust\.requestRefund/.test(svc) && !/INSERT INTO property\.trust_refund/.test(svc));
    const pw = read(path.join(WEB, 'PermitsWorkspace.tsx')), aw = read(path.join(WEB, 'ArWorkspace.tsx'));
    ok('The menu has Reviews of Determination and Bond Refund Claims', /label: 'Reviews of Determination'/.test(pw) && /label: 'Bond Refund Claims'/.test(aw));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['permits:reviews', 'ar:bondclaims'].every((k) => menuRows.some((r) => r.key === k)));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the reviews and claims', ['permit_review', 'bond_claim'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes', /p: '\/api\/portal\/permits\/:id\/review', how: 'idor'/.test(sec) && /p: '\/api\/portal\/bonds\/:id\/claim', how: 'idor'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app offers a review on the approval and bonds from My invoices (${path.basename(path.dirname(dir))})`, /PermitReviewPanel/.test(read(path.join(dir, 'screens', 'PermitDetailScreen.tsx'))) && /navigate\('MyBonds'\)/.test(read(path.join(dir, 'screens', 'MyInvoicesScreen.tsx'))));
    ok('The two resident app folders are identical for the new screens', read(path.join(MOB, 'screens', 'MyBondsScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyBondsScreen.tsx')) && read(path.join(MOB, 'screens', 'PermitReviewPanel.tsx')) === read(path.join(MOB2, 'screens', 'PermitReviewPanel.tsx')));
    ok('The coverage of a council\'s published forms is written down', fs.existsSync(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-21a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('public land, reviews and bonds: build crm-2026-11-21a'));
    const words = [read(path.join(WEB, 'PermitReviews.tsx')), read(path.join(MOB, 'screens', 'MyBondsScreen.tsx')), read(path.join(MOB, 'screens', 'PermitReviewPanel.tsx')), svc, read(path.join(__dirname, 'migrations', '0483_public_land_reviews_bonds_21a.sql')), read(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
