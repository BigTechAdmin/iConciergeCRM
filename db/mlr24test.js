/* =============================================================================
 * LGERP build 24: the rest of a council's published forms, each in the module
 * that owns its subject, with no new module.
 *
 *   1. Personal information requests (Privacy & Erasure), with the inventory
 *      and a withholding honoured by the determination register.
 *   2. More time for a fire safety statement, or a stay of a penalty notice.
 *   3. The final inspection asked for in the app; a certificate of compliance.
 *   4. Rating category applications; voluntary rebates offered in the app.
 *   5. Bins for a property; nature strip mowing help on a recurring schedule.
 *   6. The new approval types, a home-based food business, the menu, security,
 *      erasure, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr24-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr24test';
const PORT = 4431;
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
  console.log('LGERP 24 self-test, building a throwaway test database…');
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
    const today = plusDays(0);
    const pr = (await tdb.query(`SELECT r.customer_id, r.property_id FROM property.property_role r WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
    const cA = pr.customer_id, propA = pr.property_id;
    if (!(await one(`SELECT 1 x FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2`, [cA, propA]))) await tdb.query(`INSERT INTO property.resident_property_access (customer_id, property_id) VALUES ($1,$2)`, [cA, propA]);
    const cB = (await one(`SELECT id FROM property.customer c WHERE is_active AND id <> $1 ORDER BY created_at LIMIT 1`, [cA])).id;
    const otherProp = (await one(`SELECT id FROM property.property p WHERE NOT EXISTS (SELECT 1 FROM property.resident_property_access a WHERE a.customer_id=$1 AND a.property_id=p.id) ORDER BY created_at LIMIT 1`, [cA])).id;
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'cf.a@example.test', crypt('CfA1!xxx', gen_salt('bf',10)), true, now()), ($2,'cf.b@example.test', crypt('CfB1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('cf.a@example.test', 'CfA1!xxx'), tB = await tok('cf.b@example.test', 'CfB1!xxx');
    ok('Two residents sign in to the app', !!tA && !!tB);
    const RA = (m, p, b) => api(m, p, b, tA), RB = (m, p, b) => api(m, p, b, tB);
    const nameA = (await one(`SELECT full_name FROM property.customer WHERE id=$1`, [cA])).full_name;
    const setRule = async (base, code, amount) => { await PUT(`${base}/rules/${code}`, { amount }); return P(`${base}/rules/${code}/confirm`, {}); };
    const regRows = (b) => (Array.isArray(b) ? b : b?.rows || b?.items || []);

    /* ===================================================================== */
    section('1. Personal information requests');
    ok('A request needs what is asked for', (await RA('POST', '/api/portal/personal-info', { kind: 'access' })).status === 400);
    ok('A correction says what it should be', (await RA('POST', '/api/portal/personal-info', { kind: 'alteration', detail: 'My postal address is wrong' })).status === 400);
    await setRule('/api/personal-info', 'pi_request_days', 20);
    const piA = await RA('POST', '/api/portal/personal-info', { kind: 'access', detail: 'Everything the council holds about me, please.' });
    ok('A resident asks to see their information, with an answer-by date from the council\'s period', piA.status < 300 && /^PI\d+/.test(piA.body.requestNumber) && piA.body.dueOn === plusDays(20), msgOf(piA));
    ok('Nobody else sees or withdraws it', (await RB('GET', '/api/portal/personal-info')).body.length === 0 && (await RB('POST', `/api/portal/personal-info/${piA.body.id}/withdraw`, {})).status === 403);
    const inv = await G(`/api/personal-info/${piA.body.id}/inventory`);
    ok('The officer starts the answer from the council\'s inventory of the person\'s records', inv.status < 300 && Array.isArray(inv.body.items) && inv.body.items.length > 0 && inv.body.draft.startsWith('The council holds'), msgOf(inv));
    ok('…and the answer has to be written before it is sent', (await P(`/api/personal-info/${piA.body.id}/complete`, {})).status === 400);
    await P(`/api/personal-info/${piA.body.id}/start`, {});
    const done1 = await P(`/api/personal-info/${piA.body.id}/complete`, { response: inv.body.draft });
    ok('Answered, the resident reads the answer in the app', done1.body?.status === 'completed' && (await RA('GET', '/api/portal/personal-info')).body.find((r) => r.id === piA.body.id)?.response === inv.body.draft);
    let da = await one(`SELECT a.id, a.application_number, p.formatted_address FROM property.da_application a JOIN property.property p ON p.id=a.property_id WHERE a.determination_date IS NOT NULL ORDER BY a.application_number LIMIT 1`);
    if (!da) {
      const any = await one(`SELECT a.id FROM property.da_application a WHERE a.property_id IS NOT NULL ORDER BY a.application_number LIMIT 1`);
      if (any) { await tdb.query(`UPDATE property.da_application SET determination='approved', determination_date=current_date-10 WHERE id=$1`, [any.id]); da = await one(`SELECT a.id, a.application_number, p.formatted_address FROM property.da_application a JOIN property.property p ON p.id=a.property_id WHERE a.id=$1`, [any.id]); }
    }
    if (da) await tdb.query(`UPDATE property.da_application SET applicant_customer_id=$2 WHERE id=$1`, [da.id, cA]);
    const sup = await RA('POST', '/api/portal/personal-info', { kind: 'suppression', detail: 'My safety is at risk if my address is published.', registers: 'Development consents' });
    const supDone = await P(`/api/personal-info/${sup.body.id}/complete`, { response: 'Your name and address are withheld from the register of development consents.' });
    ok('A withholding granted flags the customer', supDone.body?.status === 'completed' && (await one(`SELECT register_suppressed FROM property.customer WHERE id=$1`, [cA])).register_suppressed === true);
    if (da) {
      const reg = regRows((await G(`/api/planning/register?q=${encodeURIComponent(da.application_number)}`)).body);
      const row = reg.find((r) => r.applicationNumber === da.application_number);
      ok('The determination register withholds the address', !!row && row.propertyAddress === 'Withheld at the applicant\'s request', JSON.stringify(row || reg).slice(0, 200));
      const byAddr = regRows((await G(`/api/planning/register?q=${encodeURIComponent(da.formatted_address.slice(0, 12))}`)).body);
      ok('…and a search by the address does not find it', !byAddr.some((r) => r.applicationNumber === da.application_number));
    } else ok('The sample data has a determined application to check the register with', false);
    ok('The withholding can be lifted, with the reason recorded', (await P(`/api/personal-info/customers/${cA}/suppression`, { on: false, note: 'The person asked for it to be lifted.' })).body?.registerSuppressed === false);
    const dec = await RA('POST', '/api/portal/personal-info', { kind: 'holds', detail: 'Do you hold any camera footage of me?' });
    ok('A decline needs reasons, which the person reads', (await P(`/api/personal-info/${dec.body.id}/decline`, {})).status === 400 && (await P(`/api/personal-info/${dec.body.id}/decline`, { note: 'The council holds no footage.' })).body?.status === 'declined');

    /* ===================================================================== */
    section('2. More time for a fire safety statement, or a stay');
    const fsb = (await one(`INSERT INTO property.fire_safety_building (building_number, name, customer_id, status, property_id) VALUES ('FSB24A','Example Plaza',$1,'active',$2) RETURNING id`, [cA, propA])).id;
    await tdb.query(`UPDATE property.fire_safety_building SET statement_due_on = property.fire_safety_next_due(id) WHERE id=$1`, [fsb]);
    const dueBefore = asYmd((await one(`SELECT statement_due_on FROM property.fire_safety_building WHERE id=$1`, [fsb])).statement_due_on);
    const offence = (await one(`SELECT id FROM property.offence ORDER BY code LIMIT 1`)).id;
    const inf = (await one(`INSERT INTO property.infringement (notice_number, offence_id, offence_at, status, amount, due_date, customer_id) VALUES ('PN24A',$1,now(),'served',1000,current_date+7,$2) RETURNING id`, [offence, cA])).id;
    await tdb.query(`INSERT INTO property.fire_safety_statement (statement_number, building_id, kind, statement_date, infringement_id) VALUES ('FS24A',$1,'annual',current_date-400,$2)`, [fsb, inf]);
    const ft0 = await RA('GET', `/api/portal/fire-safety/${fsb}/time-requests`);
    ok('The owner sees the building\'s live penalty notice', ft0.status < 300 && ft0.body.notices.some((n) => n.id === inf), msgOf(ft0));
    ok('Another resident cannot ask about the building', (await RB('POST', `/api/portal/fire-safety/${fsb}/time-requests`, { kind: 'extension', reason: 'Probing somebody else', untilDate: plusDays(30) })).status === 403);
    ok('A date in the past is refused', (await RA('POST', `/api/portal/fire-safety/${fsb}/time-requests`, { kind: 'extension', reason: 'The certifier is booked out for weeks.', untilDate: plusDays(-1) })).status === 400);
    const ext = await RA('POST', `/api/portal/fire-safety/${fsb}/time-requests`, { kind: 'extension', reason: 'The certifier is booked out for weeks.', works: 'Sprinkler service by an accredited practitioner.', untilDate: plusDays(45) });
    ok('The owner asks for more time', ext.status < 300 && /^FT\d+/.test(ext.body.requestNumber), msgOf(ext));
    ok('Granting waits for the council\'s longest extension', msgOf(await P(`/api/fire-time/${ext.body.id}/grant`, {})).includes('longest extension'));
    await setRule('/api/fire-time', 'fire_extension_max_days', 400);
    const g = await P(`/api/fire-time/${ext.body.id}/grant`, { grantedUntil: plusDays(60) });
    const dueAfter = asYmd((await one(`SELECT statement_due_on FROM property.fire_safety_building WHERE id=$1`, [fsb])).statement_due_on);
    ok('Granted, the statement is due by the date granted (or later)', g.body?.status === 'granted' && dueAfter >= plusDays(60) && dueAfter === (dueBefore > plusDays(60) ? dueBefore : plusDays(60)), `${dueBefore} -> ${dueAfter} ${msgOf(g)}`);
    const stay = await RA('POST', `/api/portal/fire-safety/${fsb}/time-requests`, { kind: 'stay', infringementId: inf, reason: 'The work is under way and finishes next month.', untilDate: plusDays(40) });
    ok('The owner asks for the notice to be stayed', stay.status < 300, msgOf(stay));
    await P(`/api/fire-time/${stay.body.id}/grant`, {});
    ok('Granted, the notice is stayed until the date, with the reason on its history', asYmd((await one(`SELECT stayed_until FROM property.infringement WHERE id=$1`, [inf])).stayed_until) === plusDays(40) && !!(await one(`SELECT 1 x FROM property.infringement_event WHERE infringement_id=$1 AND detail LIKE 'Stayed until%'`, [inf])));
    ok('…and a stayed notice moves to no further stage until then', /i\.stayed_until IS NULL OR i\.stayed_until < current_date/.test(read(path.join(API, 'infringements', 'infringement-stages.service.ts'))));

    /* ===================================================================== */
    section('3. The final inspection and certificate of compliance');
    const rw = (await one(`SELECT id FROM property.permit_type WHERE code='ROAD_WORKS'`)).id;
    const pmA = (await one(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, property_id, description) VALUES ('P24A',$1,'lodged',$2,$3,$4,'New kerb and gutter') RETURNING id`, [rw, cA, nameA, propA])).id;
    ok('The final inspection waits for the approval', (await RA('POST', `/api/portal/permits/${pmA}/final-inspection`, {})).status === 400);
    await tdb.query(`UPDATE property.permit SET status='approved' WHERE id=$1`, [pmA]);
    ok('Another resident cannot ask for it', (await RB('POST', `/api/portal/permits/${pmA}/final-inspection`, {})).status === 404);
    const ask = await RA('POST', `/api/portal/permits/${pmA}/final-inspection`, { preferredDate: plusDays(3), note: 'Side gate' });
    ok('The holder asks for the final inspection in the app', ask.status < 300 && ask.body.state === 'asked', msgOf(ask));
    ok('…once at a time', (await RA('POST', `/api/portal/permits/${pmA}/final-inspection`, {})).status === 400);
    await P(`/api/permit-inspections/${ask.body.id}/book`, { scheduledDate: plusDays(3), officerName: 'Works inspector' });
    ok('A fail needs what has to be fixed', (await P(`/api/permit-inspections/${ask.body.id}/result`, { outcome: 'fail' })).status === 400);
    await P(`/api/permit-inspections/${ask.body.id}/result`, { outcome: 'fail', notes: 'The kerb outlet is not to the specification.' });
    const again = await RA('POST', `/api/portal/permits/${pmA}/final-inspection`, {});
    ok('After a fail the holder asks again', again.status < 300, msgOf(again));
    const pass = await P(`/api/permit-inspections/${again.body.id}/result`, { outcome: 'pass' });
    ok('A pass issues a numbered certificate of compliance', /^CC\d+/.test(pass.body?.certificateNumber || ''), msgOf(pass));
    const mine = (await RA('GET', `/api/portal/permits/${pmA}/inspections`)).body;
    ok('The holder sees both results and the certificate in the app', mine.inspections.length === 2 && mine.inspections.some((i) => i.certificateNumber === pass.body.certificateNumber) && mine.inspections.some((i) => (i.notes || '').includes('kerb outlet')) && mine.canAsk === false);
    const cert = await RA('GET', `/api/portal/permit-inspections/${again.body.id}/certificate`);
    ok('…and can open the certificate; nobody else can', cert.status < 300 && cert.body.html.includes(pass.body.certificateNumber) && (await RB('GET', `/api/portal/permit-inspections/${again.body.id}/certificate`)).status === 403);

    /* ===================================================================== */
    section('4. Rating category and voluntary rebates');
    const residential = (await one(`SELECT id FROM property.rating_category WHERE code='RESIDENTIAL'`)).id;
    const business = (await one(`SELECT id FROM property.rating_category WHERE code='BUSINESS'`)).id;
    let asmt = await one(`SELECT id FROM property.rate_assessment WHERE property_id=$1 AND is_active ORDER BY assessment_number LIMIT 1`, [propA]);
    if (!asmt) asmt = await one(`INSERT INTO property.rate_assessment (assessment_number, property_id, rating_category_id, rateable_value, is_active) VALUES ('A24TEST',$1,$2,500000,true) RETURNING id`, [propA, residential]);
    await tdb.query(`UPDATE property.rate_assessment SET rating_category_id=$2, rebate_id=NULL WHERE id=$1`, [asmt.id, residential]);
    const rcView = (await RA('GET', '/api/portal/rating-category')).body;
    ok('The owner sees their own assessment and the categories', rcView.assessments.some((a) => a.id === asmt.id) && rcView.categories.length >= 2, JSON.stringify(rcView).slice(0, 160));
    ok('Another resident cannot apply on it', (await RB('POST', '/api/portal/rating-category', { assessmentId: asmt.id, requestedCategoryId: business, reasons: 'Probing somebody else\'s assessment here.' })).status === 403);
    const rc = await RA('POST', '/api/portal/rating-category', { assessmentId: asmt.id, requestedCategoryId: business, reasons: 'The whole ground floor is a shop that has traded for years.' });
    ok('The owner applies for a change of category', rc.status < 300 && /^RC\d+/.test(rc.body.referenceNumber), msgOf(rc));
    ok('…once at a time', (await RA('POST', '/api/portal/rating-category', { assessmentId: asmt.id, requestedCategoryId: business, reasons: 'The whole ground floor is a shop that has traded for years.' })).status === 400);
    ok('A decision needs reasons', (await P(`/api/rating-category-apps/${rc.body.id}/decide`, { decision: 'uphold' })).status === 400);
    const up = await P(`/api/rating-category-apps/${rc.body.id}/decide`, { decision: 'uphold', effectiveFrom: plusDays(0), note: 'Inspected: the land is used for business.' });
    ok('Upheld, the assessment\'s category changes', up.body?.status === 'upheld' && (await one(`SELECT rating_category_id FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rating_category_id === business, msgOf(up));
    ok('The application is among the rates disputes too', !!(await one(`SELECT 1 x FROM property.rate_dispute WHERE id=$1 AND dispute_type='rating_category'`, [rc.body.id])));
    const rebates = (await G('/api/rebate-apps/rebates')).body;
    const cshc = rebates.find((r) => r.code === 'SENIORS_HEALTH_CARD'), org = rebates.find((r) => r.code === 'COMMUNITY_ORG');
    ok('A seniors health card rebate and a community organisation subsidy are loaded, switched off', !!cshc && !!org && !cshc.isActive && !org.isActive && !cshc.offeredInApp);
    ok('A rebate that is switched off cannot be offered in the app', (await P(`/api/rebate-apps/rebates/${org.id}`, { offeredInApp: true })).status === 400);
    await tdb.query(`UPDATE property.rate_rebate SET is_active=true, percent=50 WHERE id IN ($1,$2)`, [cshc.id, org.id]);
    await P(`/api/rebate-apps/rebates/${cshc.id}`, { offeredInApp: true });
    const offered = (await RA('GET', '/api/portal/rate-rebates')).body;
    ok('Only the rebates offered in the app are shown to residents', offered.rebates.length === 1 && offered.rebates[0].id === cshc.id && offered.rebates[0].evidenceKind === 'card', JSON.stringify(offered.rebates));
    ok('A rebate not offered in the app cannot be applied for there', (await RA('POST', '/api/portal/rate-rebates', { rebateId: org.id, assessmentId: asmt.id, organisationName: 'Club', organisationPurpose: 'A long enough purpose for the land', declared: true })).status === 400);
    ok('The card is checked', (await RA('POST', '/api/portal/rate-rebates', { rebateId: cshc.id, assessmentId: asmt.id, cardNumber: '12345', cardExpiry: plusDays(300), declared: true })).status === 400);
    const ra = await RA('POST', '/api/portal/rate-rebates', { rebateId: cshc.id, assessmentId: asmt.id, cardNumber: '123 456 789A', cardExpiry: plusDays(300), declared: true });
    ok('A card holder applies', ra.status < 300 && /^RR\d+/.test(ra.body.applicationNumber), msgOf(ra));
    ok('The resident sees the card number masked', (await RA('GET', '/api/portal/rate-rebates')).body.applications[0].cardNumber === '••••••789A');
    const ap = await P(`/api/rebate-apps/${ra.body.id}/decide`, { decision: 'approve' });
    ok('Approved, the rebate goes on the assessment', ap.body?.status === 'approved' && (await one(`SELECT rebate_id FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rebate_id === cshc.id, msgOf(ap));
    const org2 = await P('/api/rebate-apps', { rebateId: org.id, assessmentId: asmt.id, customerId: cA, organisationName: 'Example Workshop', organisationAbn: '12345678901', organisationPurpose: 'A not-for-profit workshop open to the community.', declared: true });
    ok('An assessment carries one rebate: a second is refused at approval', org2.status < 300 && msgOf(await P(`/api/rebate-apps/${org2.body.id}/decide`, { decision: 'approve' })).includes('already has'), msgOf(org2));

    /* ===================================================================== */
    section('5. Bins for a property, and nature strip mowing help');
    const bt = await one(`SELECT id, name FROM property.waste_bin_type WHERE is_active ORDER BY sort_order LIMIT 1`);
    const bv = (await RA('GET', '/api/portal/bin-requests')).body;
    ok('The household sees its properties and the bins it can ask for', bv.properties.some((p) => p.id === propA) && bv.binTypes.length > 0, JSON.stringify(bv).slice(0, 160));
    ok('A property not on the account cannot be chosen', (await RA('POST', '/api/portal/bin-requests', { propertyId: otherProp, kind: 'additional', binTypeId: bt.id })).status === 403);
    ok('There is no extra bin to give back yet', (await RA('POST', '/api/portal/bin-requests', { propertyId: propA, kind: 'return_additional', binTypeId: bt.id })).status === 400);
    const br = await RA('POST', '/api/portal/bin-requests', { propertyId: propA, kind: 'additional', binTypeId: bt.id, quantity: 1, reason: 'Five people in the house.' });
    ok('The household asks for an extra bin', br.status < 300 && /^BR\d+/.test(br.body.requestNumber), msgOf(br));
    ok('Approval waits for the council\'s charges', msgOf(await P(`/api/bin-requests/${br.body.id}/approve`, {})).includes('annual charge'));
    await setRule('/api/bin-requests', 'waste_extra_bin_annual', 120); await setRule('/api/bin-requests', 'waste_bin_delivery_fee', 35);
    const bap = await P(`/api/bin-requests/${br.body.id}/approve`, {});
    ok('Approved, the delivery fee is invoiced and the annual charge recorded', bap.body?.status === 'approved' && bap.body.deliveryFee === 35 && bap.body.annualCharge === 120 && !!bap.body.invoiceId, msgOf(bap));
    await P(`/api/bin-requests/${br.body.id}/deliver`, {});
    ok('Delivered, the property has the extra bin, listed for the rates levy', (await G('/api/bin-requests/levy-list')).body.some((l) => l.propertyId === propA && l.extraQuantity === 1 && l.annualCharge === 120));
    const back = await RA('POST', '/api/portal/bin-requests', { propertyId: propA, kind: 'return_additional', binTypeId: bt.id, quantity: 1 });
    await P(`/api/bin-requests/${back.body.id}/approve`, {}); await P(`/api/bin-requests/${back.body.id}/deliver`, {});
    ok('Given back, the property has no extra bin and nothing for the levy', back.status < 300 && !(await G('/api/bin-requests/levy-list')).body.some((l) => l.propertyId === propA), msgOf(back));
    ok('Nobody else sees the household\'s requests', (await RB('GET', '/api/portal/bin-requests')).body.requests.length === 0);
    ok('Until the council sets a mowing interval, the app says it is not offered', (await RA('GET', '/api/portal/nature-strip')).body.offered === false);
    await setRule('/api/nature-strip', 'nature_strip_interval_days', 21);
    ok('Help is for a household that lives there', (await RA('POST', '/api/portal/nature-strip', { propertyId: propA, reason: 'I use a wheelchair and live alone.' })).status === 400);
    const ns = await RA('POST', '/api/portal/nature-strip', { propertyId: propA, reason: 'I use a wheelchair and live alone.', livesThere: true });
    ok('The household asks for mowing help for the financial year', ns.status < 300 && /^NS\d+/.test(ns.body.requestNumber), msgOf(ns));
    ok('Approval needs the evidence to have been seen', (await P(`/api/nature-strip/${ns.body.id}/approve`, {})).status === 400);
    const nap = await P(`/api/nature-strip/${ns.body.id}/approve`, { evidenceSighted: true, firstMow: plusDays(7) });
    const sched = nap.body?.jobScheduleId ? await one(`SELECT property_id, frequency, interval_days, next_due, ends_on, is_active FROM property.job_schedule WHERE id=$1`, [nap.body.jobScheduleId]) : null;
    ok('Approved, the property is on a recurring mowing schedule until 30 June', nap.body?.status === 'approved' && !!sched && sched.property_id === propA && sched.frequency === 'days' && sched.interval_days === 21 && asYmd(sched.next_due) === plusDays(7) && asYmd(sched.ends_on).endsWith('-06-30'), msgOf(nap));
    const nview = (await RA('GET', '/api/portal/nature-strip')).body.requests[0];
    ok('The resident sees the next mow, never the schedule\'s workings', nview.nextMow === plusDays(7) && !('jobScheduleId' in nview) && !('evidenceSighted' in nview));
    const endNs = await P(`/api/nature-strip/${ns.body.id}/decline`, { note: 'The household has moved.' });
    ok('Ended, the schedule stops', endNs.body?.status === 'ended' && (await one(`SELECT is_active FROM property.job_schedule WHERE id=$1`, [nap.body.jobScheduleId])).is_active === false);

    /* ===================================================================== */
    section('5b. The staff side, end to end');
    const settingsRead = [[await G('/api/personal-info/rules'), 'pi_request_days'], [await G('/api/fire-time/rules'), 'fire_extension_max_days'], [await G('/api/rating-category-apps/rules'), 'rating_category_days'],
      [await G('/api/bin-requests/rules'), 'waste_bin_delivery_fee'], [await G('/api/nature-strip/rules'), 'nature_strip_interval_days']];
    ok('Each module reads only its own settings', settingsRead.every(([r, code]) => Array.isArray(r.body) && r.body.some((x) => x.code === code) && r.body.length <= 2));
    ok('A changed setting must be confirmed again before it is used', (await PUT('/api/personal-info/rules/pi_request_days', { amount: 25 })).body.find((r) => r.code === 'pi_request_days')?.confirmed === false
      && (await P('/api/personal-info/rules/pi_request_days/confirm', {})).body.find((r) => r.code === 'pi_request_days')?.confirmed === true);
    ok('Days are whole numbers', (await PUT('/api/fire-time/rules/fire_extension_max_days', { amount: 1.5 })).status === 400 && (await P('/api/fire-time/rules/fire_extension_max_days/confirm', {})).status < 300);
    ok('A charge can be cents', (await PUT('/api/bin-requests/rules/waste_bin_delivery_fee', { amount: 35.5 })).status < 300 && (await P('/api/bin-requests/rules/waste_bin_delivery_fee/confirm', {})).status < 300);
    ok('…and other settings are confirmed the same way', (await PUT('/api/rating-category-apps/rules/rating_category_days', { amount: 40 })).status < 300 && (await P('/api/rating-category-apps/rules/rating_category_days/confirm', {})).status < 300
      && (await PUT('/api/nature-strip/rules/nature_strip_interval_days', { amount: 21 })).status < 300 && (await P('/api/nature-strip/rules/nature_strip_interval_days/confirm', {})).status < 300);
    const counter = await P('/api/personal-info', { applicantName: 'A person at the counter', kind: 'holds', detail: 'Whether the council holds a complaint about me.' });
    ok('Staff record a request made at the counter, then link it to the customer', counter.status < 300 && (await P(`/api/personal-info/${counter.body.id}/customer`, { customerId: cB })).body?.customerId === cB && (await G(`/api/personal-info/${counter.body.id}`)).body.requestNumber === counter.body.requestNumber);
    ok('…and withdraw it at the person\'s request', (await P(`/api/personal-info/${counter.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const ft2 = await P('/api/fire-time', { buildingId: fsb, kind: 'extension', reason: 'Asked at the counter on behalf of the owner.', untilDate: plusDays(20) });
    ok('Staff record a request for more time, open it, and decline it with reasons', ft2.status < 300 && (await G(`/api/fire-time/${ft2.body.id}`)).body.kind === 'extension' && (await P(`/api/fire-time/${ft2.body.id}/decline`, { note: 'The statement was already overdue last year.' })).body?.status === 'declined', msgOf(ft2));
    const ft3 = await P('/api/fire-time', { buildingId: fsb, kind: 'extension', reason: 'Asked again with the practitioner\'s booking.', untilDate: plusDays(20) });
    ok('…or withdraw one', (await P(`/api/fire-time/${ft3.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const pmB = (await one(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, description) VALUES ('P24B',$1,'approved',$2,'Somebody','Footpath') RETURNING id`, [rw, cB])).id;
    const staffAsk = await P(`/api/permit-inspections/permits/${pmB}`, { preferredDate: plusDays(5) });
    ok('Staff ask for an inspection for a holder without the app, and find it in the list', staffAsk.status < 300 && (await G('/api/permit-inspections')).body.some((i) => i.id === staffAsk.body.id) && (await G(`/api/permit-inspections/${staffAsk.body.id}`)).body.state === 'asked', msgOf(staffAsk));
    ok('A certificate is only for a pass', (await G(`/api/permit-inspections/${staffAsk.body.id}/certificate`)).status === 400 && (await G(`/api/permit-inspections/${again.body.id}/certificate`)).body.certificateNumber === pass.body.certificateNumber);
    const asmtB = await one(`SELECT id FROM property.rate_assessment WHERE is_active AND id <> $1 ORDER BY assessment_number LIMIT 1`, [asmt.id]);
    if (asmtB) {
      const rcStaff = await P('/api/rating-category-apps', { assessmentId: asmtB.id, customerId: cB, requestedCategoryId: business, reasons: 'Lodged at the counter: the land is a working shop.' });
      ok('Staff lodge a category application, list it, open it, and withdraw it', rcStaff.status < 300 && (await G('/api/rating-category-apps')).body.some((d) => d.id === rcStaff.body.id) && (await G(`/api/rating-category-apps/${rcStaff.body.id}`)).body.referenceNumber === rcStaff.body.referenceNumber && (await P(`/api/rating-category-apps/${rcStaff.body.id}/withdraw`, {})).body?.status === 'withdrawn', msgOf(rcStaff));
    } else ok('The sample data has a second assessment', false);
    ok('Staff open and withdraw a rebate application', (await G(`/api/rebate-apps/${org2.body.id}`)).body.applicationNumber === org2.body.applicationNumber && (await P(`/api/rebate-apps/${org2.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    ok('Staff read the bins that can be asked for', (await G('/api/bin-requests/bin-types')).body.length > 0);
    const brS = await P('/api/bin-requests', { propertyId: propA, customerId: cA, kind: 'smaller', binTypeId: bt.id, sizeLitres: 140 });
    ok('Staff open a bin request and decline it with the reason', brS.status < 300 && (await G(`/api/bin-requests/${brS.body.id}`)).body.kindLabel === 'A smaller bin' && (await P(`/api/bin-requests/${brS.body.id}/decline`, { note: 'That size is not available.' })).body?.status === 'declined', msgOf(brS));
    const brW = await P('/api/bin-requests', { propertyId: propA, customerId: cA, kind: 'larger', binTypeId: bt.id, sizeLitres: 360 });
    ok('…or withdraw one', (await P(`/api/bin-requests/${brW.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const nsS = await P('/api/nature-strip', { propertyId: otherProp, applicantName: 'A household at the counter', reason: 'A long-term illness in the household.', livesThere: true });
    ok('Staff record mowing help at the counter, open it, and withdraw it', nsS.status < 300 && (await G(`/api/nature-strip/${nsS.body.id}`)).body.requestNumber === nsS.body.requestNumber && (await P(`/api/nature-strip/${nsS.body.id}/withdraw`, {})).body?.status === 'withdrawn', msgOf(nsS));

    /* ===================================================================== */
    section('6. Approval types, food premises, menu, security, erasure, stamp and wording');
    const types = (await tdb.query(`SELECT code, is_active, default_fee FROM property.permit_type WHERE code IN ('STANDING_PLANT','DRIVEWAY_LINES','PARKLET','SHIPPING_CONTAINER','OUT_OF_HOURS','ROAD_WORKS')`)).rows;
    ok('Six approval types are loaded, switched off with no fee', types.length === 6 && types.every((t2) => !t2.is_active && Number(t2.default_fee) === 0));
    ok('Each asks its own questions', Number((await one(`SELECT count(DISTINCT t.code) n FROM property.permit_type t JOIN property.permit_type_field f ON f.permit_type_id=t.id WHERE t.code IN ('STANDING_PLANT','DRIVEWAY_LINES','PARKLET','SHIPPING_CONTAINER','OUT_OF_HOURS','ROAD_WORKS')`)).n) === 6);
    await tdb.query(`INSERT INTO property.premises (premises_number, trading_name, premises_kind) VALUES ('PR24HOME','Example Home Kitchen','food_home')`);
    ok('A home-based food business is a kind of premises, offered in the app', !!(await one(`SELECT 1 x FROM property.premises WHERE premises_number='PR24HOME'`)) && /'food_home', 'Home-based food business'/.test(read(path.join(MOB, 'screens', 'ResidentApplyScreen.tsx'))));
    ok('A heritage adviser is loaded for appointments, switched off', !!(await one(`SELECT 1 x FROM property.appointment_host WHERE name='Heritage adviser' AND NOT is_active`)));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('No new menu heading: tabs of existing modules, and the menu record knows them', ['poolfire:firetime', 'permits:inspections', 'rates:classreq', 'rates:rebateapps', 'waste:bins', 'jobs:naturestrip'].every((k) => menuRows.some((r) => r.key === k)) && /\['personal', 'Personal Information Requests'\]/.test(read(path.join(WEB, 'PrivacyWorkspace.tsx'))));
    ok('No new resident module: My Account, Waste Bookings, My Properties, the approval and the building carry them', /navigate\('PersonalInfo'\)/.test(read(path.join(MOB, 'screens', 'AccountScreen.tsx'))) && /navigate\('BinChanges'\)/.test(read(path.join(MOB, 'screens', 'WasteBookingsScreen.tsx'))) && /navigate\('NatureStrip'\)/.test(read(path.join(MOB, 'screens', 'PropertiesScreen.tsx'))) && /FinalInspectionPanel/.test(read(path.join(MOB, 'screens', 'PermitDetailScreen.tsx'))) && /FireTimePanel/.test(read(path.join(MOB, 'screens', 'MyFireSafetyDetailScreen.tsx'))));
    ok('The two resident app folders are identical for the new screens', ['PersonalInfoScreen.tsx', 'RatingCategoryScreen.tsx', 'RateRebatesScreen.tsx', 'BinChangesScreen.tsx', 'NatureStripScreen.tsx', 'FireTimePanel.tsx', 'FinalInspectionPanel.tsx', 'FormsKit.tsx'].every((f) => read(path.join(MOB, 'screens', f)) === read(path.join(MOB2, 'screens', f))));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies every new table', ['personal_info_request', 'nature_strip_assistance', 'rate_rebate_application', 'waste_bin_request', 'fire_safety_time_request'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)) && erasure.includes(`'property.waste_property_bin': {`));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives every resident route', ['/api/portal/personal-info/:id/withdraw', '/api/portal/fire-safety/:id/time-requests', '/api/portal/permits/:id/final-inspection', '/api/portal/permit-inspections/:id/certificate', '/api/portal/rating-category/:id/withdraw', '/api/portal/rate-rebates/:id/withdraw', '/api/portal/bin-requests/:id/withdraw', '/api/portal/nature-strip/:id/withdraw'].every((p) => sec.includes(`p: '${p}', how: 'idor'`)));
    const cov = read(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md'));
    ok('The forms coverage record lists the second council\'s forms, with nothing left to build', (cov.match(/\| Done \(24\) \|$/gm) || []).length >= 18 && !/\| (To build|Gap) \|/.test(cov));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-24', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-24'));
    const words = [read(path.join(API, 'council-forms', 'council-forms.service.ts')), read(path.join(WEB, 'CouncilForms.tsx')), ...['PersonalInfoScreen.tsx', 'RatingCategoryScreen.tsx', 'RateRebatesScreen.tsx', 'BinChangesScreen.tsx', 'NatureStripScreen.tsx', 'FireTimePanel.tsx', 'FinalInspectionPanel.tsx'].map((f) => read(path.join(MOB, 'screens', f))),
      read(path.join(__dirname, 'migrations', '0489_council_forms_24.sql')), cov.slice(cov.indexOf('# Checked again')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
    ok('Nothing is named after a council', !/strathfield|woollahra/i.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
