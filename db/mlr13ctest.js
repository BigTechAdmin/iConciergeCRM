/* =============================================================================
 * LGERP: the Market Leadership Requirements, second delivery (build 13c).
 *
 *   1. Integrated Planning and Reporting (ML-26): the CSP, Delivery Program and
 *      Operational Plan as one traced tree, measures, progress per period, a
 *      closed period that does not change, the report and its spreadsheet, and
 *      who may build the plans.
 *   2. Field inspections offline (ML-27): the work list follows the officer's
 *      permissions, a building or ranger capture files into its record once
 *      however often it is sent, food, pool and fire safety captures wait for
 *      the office with their photographs, a refused capture keeps its reason,
 *      and a resident cannot reach any of it.
 *   3. The contact centre (ML-28): Genesys Cloud and Microsoft Teams Phone
 *      events open a call like CXone's.
 *   4. Power BI (ML-29): the Power Query script and the incremental feed.
 *   5. Ask iConcierge, the menu and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr13c-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr13ctest';
const PORT = 4393;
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


let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Market Leadership 13c self-test, building a throwaway test database…');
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
    const nadia = await login('nadia', 'lgerp');
    const mai = await login('mai', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);

    /* ===================================================================== */
    section('1. Integrated Planning and Reporting (ML-26)');
    {
      const csp = await P('/api/ipr/plans', { kind: 'csp', title: 'Our Shire 2035', startsYear: 2025, endsYear: 2035, status: 'adopted', adoptedOn: '2025-06-24', adoptedResolution: '2025/112' });
      ok('A Community Strategic Plan is added', csp.status < 300 && !!csp.body?.id, msgOf(csp));
      const noDate = await P('/api/ipr/plans', { kind: 'csp', title: 'x', startsYear: 2025, endsYear: 2035, status: 'adopted' });
      ok('An adopted plan without its adoption date is refused in a sentence', noDate.status === 400 && /date the council adopted/.test(msgOf(noDate)));
      const out1 = await P(`/api/ipr/plans/${csp.body.id}/items`, { level: 'outcome', code: '1', title: 'A connected community' });
      const str1 = await P(`/api/ipr/plans/${csp.body.id}/items`, { level: 'strategy', code: '1.1', title: 'Safe roads and footpaths', parentId: out1.body?.id });
      ok('An outcome and a strategy under it', out1.status < 300 && str1.status < 300, msgOf(str1));
      const orphan = await P(`/api/ipr/plans/${csp.body.id}/items`, { level: 'strategy', code: '1.2', title: 'Orphan' });
      ok('A strategy with no outcome is refused, saying why', orphan.status === 400 && /traced to the outcome/.test(msgOf(orphan)), msgOf(orphan));
      const wrongPlan = await P(`/api/ipr/plans/${csp.body.id}/items`, { level: 'action', code: '9', title: 'x', parentId: str1.body?.id });
      ok('An action cannot be put in the strategic plan', wrongPlan.status === 400 && /holds outcomes and strategies/.test(msgOf(wrongPlan)));
      const dup = await P(`/api/ipr/plans/${csp.body.id}/items`, { level: 'outcome', code: '1', title: 'Again' });
      ok('A code used twice in a plan is refused', dup.status === 409 && /already used/.test(msgOf(dup)));

      const dp = await P('/api/ipr/plans', { kind: 'delivery', title: 'Delivery Program 2025 to 2029', startsYear: 2025, endsYear: 2029 });
      const act = await P(`/api/ipr/plans/${dp.body.id}/items`, { level: 'activity', code: 'DP1.1.1', title: 'Renew local roads', parentId: str1.body?.id });
      ok('A principal activity serves a strategy in the CSP', act.status < 300, msgOf(act));
      const parents = await G('/api/ipr/parents/activity');
      ok('…and the strategies are offered as what it can sit under', parents.status === 200 && parents.body.some((x) => x.id === str1.body.id));
      const op = await P('/api/ipr/plans', { kind: 'operational', title: 'Operational Plan 2026/27', startsYear: 2026, endsYear: 2026 });
      const badParent = await P(`/api/ipr/plans/${op.body.id}/items`, { level: 'action', code: 'OP1', title: 'x', parentId: str1.body?.id });
      ok('An action under a strategy (skipping the activity) is refused', badParent.status === 400 && /not under a strategy/.test(msgOf(badParent)), msgOf(badParent));
      const a1 = await P(`/api/ipr/plans/${op.body.id}/items`, { level: 'action', code: 'OP1.1', title: 'Reseal 12 km of rural road', parentId: act.body.id, responsiblePosition: 'Manager Roads', dueOn: '2027-05-31', budget: '$1,250,000' });
      const a2 = await P(`/api/ipr/plans/${op.body.id}/items`, { level: 'action', code: 'OP1.2', title: 'Footpath audit', parentId: act.body.id });
      ok('Two actions under the activity, the budget read from "$1,250,000"', a1.status < 300 && a2.status < 300 && Number((await one(`SELECT budget FROM property.ipr_item WHERE id=$1`, [a1.body.id])).budget) === 1250000);
      const m1 = await P(`/api/ipr/items/${a1.body.id}/measures`, { name: 'Kilometres resealed', unit: 'km', target: 12, direction: 'at_least' });
      const m2 = await P(`/api/ipr/items/${a1.body.id}/measures`, { name: 'Cost per km', unit: '$', target: 110000, direction: 'at_most', lgprfCode: 'R3' });
      ok('Measures with targets, one carrying its LGPRF code', m1.status < 300 && m2.status < 300);
      const plan = await G(`/api/ipr/plans/${op.body.id}`);
      ok('The plan reads back with its tree and measures', plan.status === 200 && plan.body.items.length === 2 && plan.body.items[0].measures.length === 2 && plan.body.items[0].parentCode === 'DP1.1.1');
      const pe = await P(`/api/ipr/plans/${op.body.id}/periods`, { label: 'July to December 2026', kind: 'six_monthly', startsOn: '2026-07-01', endsOn: '2026-12-31' });
      ok('A six-monthly reporting period', pe.status < 300, msgOf(pe));
      const risk = await PUT(`/api/ipr/periods/${pe.body.id}/progress/${a1.body.id}`, { status: 'at_risk', percentComplete: 40 });
      ok('At risk with no reason is refused: the council reads the reason', risk.status === 400 && /Say why/.test(msgOf(risk)));
      const g1 = await PUT(`/api/ipr/periods/${pe.body.id}/progress/${a1.body.id}`, { status: 'at_risk', percentComplete: 40, comment: 'Wet weather delayed the contractor.' });
      ok('…and accepted with one', g1.status < 300, msgOf(g1));
      const ac1 = await PUT(`/api/ipr/periods/${pe.body.id}/actuals/${m1.body.id}`, { actual: 5 });
      const ac2 = await PUT(`/api/ipr/periods/${pe.body.id}/actuals/${m2.body.id}`, { actual: 98000 });
      ok('Measure results for the period', ac1.status < 300 && ac2.status < 300);
      const early = await P(`/api/ipr/periods/${pe.body.id}/close`);
      ok('The period cannot close while an action has no progress', early.status === 409 && /1 action\(s\) have no progress/.test(msgOf(early)), msgOf(early));
      const g2 = await PUT(`/api/ipr/periods/${pe.body.id}/progress/${a2.body.id}`, { status: 'completed', percentComplete: 30 });
      ok('Completed means 100 per cent, whatever was typed', g2.status < 300 && g2.body.percentComplete === 100);
      const rep = await G(`/api/ipr/plans/${op.body.id}/periods/${pe.body.id}/report`);
      const r1 = rep.body?.rows?.find((r) => r.code === 'OP1.1');
      ok('The report traces each action to its activity, strategy and outcome', !!r1 && r1.activity === 'DP1.1.1 Renew local roads' && r1.strategy === '1.1 Safe roads and footpaths' && r1.outcome === '1 A connected community', JSON.stringify(r1 && { a: r1.activity, s: r1.strategy, o: r1.outcome }));
      ok('…with each measure met or not against its direction', r1 && r1.measures.find((m) => m.name === 'Kilometres resealed').met === false && r1.measures.find((m) => m.name === 'Cost per km').met === true);
      ok('…and the summary counts', rep.body.summary.at_risk === 1 && rep.body.summary.completed === 1 && rep.body.measuresMet === 1 && rep.body.measuresNotMet === 1);
      const csv = await G(`/api/ipr/plans/${op.body.id}/periods/${pe.body.id}/report?format=csv`);
      ok('The progress report downloads as a spreadsheet', csv.status === 200 && /^Outcome,Strategy,Principal activity/.test(csv.body?.csv || '') && /Wet weather delayed the contractor\./.test(csv.body.csv) && /\.csv$/.test(csv.body.fileName));
      const cl = await P(`/api/ipr/periods/${pe.body.id}/close`);
      ok('With every action reported, the period closes', cl.status < 300 && cl.body.closed === true, msgOf(cl));
      const after = await PUT(`/api/ipr/periods/${pe.body.id}/progress/${a1.body.id}`, { status: 'on_track', percentComplete: 60 });
      ok('A closed period is the record that went to the council and does not change', after.status === 409 && /closed/.test(msgOf(after)));
      const del = await api('DELETE', `/api/ipr/items/${a1.body.id}`, null, staff);
      ok('An action with reported progress cannot be deleted', del.status === 409 && /discontinued/.test(msgOf(del)));
      const delAct = await api('DELETE', `/api/ipr/items/${act.body.id}`, null, staff);
      ok('An activity with actions under it cannot be deleted', delAct.status === 409);
      const vic = await P('/api/ipr/plans', { kind: 'council_plan', title: 'Council Plan 2025 to 2029', startsYear: 2025, endsYear: 2029 });
      ok('The Victorian Council Plan is a kind of plan too', vic.status < 300);
      // Who may.
      const nv = await G('/api/ipr/plans', nadia);
      const np = await P('/api/ipr/plans', { kind: 'csp', title: 'Nadia', startsYear: 2025, endsYear: 2035 }, nadia);
      ok('A governance officer reads the plans', nv.status === 200 && nv.body.length >= 4, `${nv.status}`);
      ok('…but building them needs governance.plan', np.status === 403, `${np.status}`);
      const acc = await G('/api/governance/my-access', staff);
      ok('The Council Meetings screen is told whether the officer may plan', acc.body?.plan === true);
    }

    /* ===================================================================== */
    section('2. Field inspections offline (ML-27)');
    {
      const app = await one(`SELECT id FROM property.da_application ORDER BY created_at LIMIT 1`);
      const insp = await one(`INSERT INTO property.da_inspection (application_id, inspection_type, scheduled_date) VALUES ($1,'frame', current_date + 2) RETURNING id`, [app.id]);
      const rng = await one(`INSERT INTO property.ranger_inspection (inspection_number, kind, scheduled_for) VALUES ('RI-FIELD-1','ad_hoc', current_date) RETURNING id`);
      const prem = await one(`SELECT id FROM property.premises LIMIT 1`);
      const wl = await G('/api/field/worklist');
      ok('The work list carries the building and ranger inspections due', wl.status === 200 && wl.body.items.some((i) => i.recordId === insp.id && i.module === 'building') && wl.body.items.some((i) => i.recordId === rng.id && i.module === 'ranger'), msgOf(wl));
      ok('…and the results each kind can record', Array.isArray(wl.body.results?.building) && Array.isArray(wl.body.results?.pool));
      const wlNadia = await G('/api/field/worklist', nadia);
      ok('An officer with no field permission is refused', wlNadia.status === 403, `${wlNadia.status}`);

      const capB = { clientId: 'dev1-0000001', module: 'building', recordId: insp.id, capturedAt: '2026-11-12T23:10:00Z', lat: -35.2, lng: 147.3, result: 'pass', notes: 'Frame as approved.', photos: [{ name: 'frame.png', dataUrl: PNG }] };
      const s1 = await P('/api/field/sync', { captures: [capB] });
      ok('A building capture is filed into its inspection', s1.status === 200 && s1.body.results[0].status === 'filed', JSON.stringify(s1.body));
      const di = await one(`SELECT completed_date::text AS d, outcome, notes FROM property.da_inspection WHERE id=$1`, [insp.id]);
      ok('…the inspection carries the result, the day it was captured and the notes', di.outcome === 'pass' && di.d === '2026-11-12' && di.notes === 'Frame as approved.', JSON.stringify(di));
      const s2 = await P('/api/field/sync', { captures: [capB] });
      ok('The same capture sent again (the connection dropped) lands once', s2.body.results[0].duplicate === true && Number((await one(`SELECT count(*) AS n FROM property.field_capture WHERE client_id='dev1-0000001'`)).n) === 1);

      const capR = { clientId: 'dev1-0000002', module: 'ranger', recordId: rng.id, result: 'non_compliant' };
      const s3 = await P('/api/field/sync', { captures: [capR] });
      ok('A non compliant ranger result with nothing written is refused, as in the office, and kept with the reason', s3.body.results[0].status === 'rejected' && /Say what was found/.test(s3.body.results[0].error));
      const kept = await one(`SELECT status, error FROM property.field_capture WHERE client_id='dev1-0000002'`);
      ok('…nothing is lost: the capture is on file as refused', kept?.status === 'rejected');
      const s4 = await P('/api/field/sync', { captures: [{ ...capR, clientId: 'dev1-0000003', notes: 'Gate unlatched, kennel unclean.', answers: { complyBy: '2026-12-01' } }] });
      const ri = await one(`SELECT result, findings, comply_by::text AS c FROM property.ranger_inspection WHERE id=$1`, [rng.id]);
      ok('With its findings, the ranger result is filed with the comply by date', s4.body.results[0].status === 'filed' && ri.result === 'non_compliant' && ri.c === '2026-12-01', JSON.stringify(ri));

      const capH = { clientId: 'dev1-0000004', module: 'health', recordId: prem.id, result: 'inspected', notes: 'Cool room at 7 degrees.', photos: [{ name: 'a.png', dataUrl: PNG }, { name: 'b.png', dataUrl: PNG }] };
      const s5 = await P('/api/field/sync', { captures: [capH, { clientId: 'dev1-0000005', module: 'health', recordId: prem.id, photos: [{ dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }] }, { clientId: 'x', module: 'health', recordId: prem.id }] });
      ok('A food premises visit waits for the office', s5.body.results[0].status === 'received');
      ok('…a "photograph" that is not an image is refused', s5.body.results[1].status === 'rejected' && /JPEG, PNG or WebP/.test(s5.body.results[1].error));
      ok('…and a capture without the device id is refused', s5.body.results[2].status === 'rejected');
      const waiting = await G('/api/field/captures?status=received');
      const w = waiting.body?.find((x) => x.clientId === 'dev1-0000004');
      ok('Field Captures lists it with its two photographs', !!w && w.photos === 2 && w.module === 'health');
      const ph = await fetch(`${BASE}/api/field/captures/${w.id}/photos/1`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
      ok('A photograph opens as the image, not cached', ph.status === 200 && ph.headers.get('content-type') === 'image/png' && /no-store/.test(ph.headers.get('cache-control') || ''));
      const mf = await P(`/api/field/captures/${w.id}/filed`);
      ok('The office marks it finished', mf.status < 300 && (await one(`SELECT status FROM property.field_capture WHERE id=$1`, [w.id])).status === 'filed');
      const mf2 = await P(`/api/field/captures/${w.id}/filed`);
      ok('…once', mf2.status === 404);

      // A role that may capture but not record building inspections.
      await tdb.query(`INSERT INTO platform.app_role (code, name, description, permissions, is_system)
         VALUES ('field_ranger_only','field_ranger_only','Built by db/mlr13ctest.js',ARRAY['field.view','orders.view','orders.edit']::text[],false) ON CONFLICT (code) DO NOTHING`);
      await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
         SELECT 'fieldr', 'fieldr@demo.nsw.gov.au'::citext, 'Field Ranger', crypt('lgerp', gen_salt('bf',10)), r.id, true, false
           FROM platform.app_role r WHERE r.code='field_ranger_only' ON CONFLICT (username) DO NOTHING`);
      const fr = await login('fieldr', 'lgerp');
      if (fr) {
        const iv = await G('/api/ipr/plans', fr);
        ok('An officer with no Council Meetings permission cannot read the plans', iv.status === 403, `${iv.status}`);
        const wf = await G('/api/field/worklist', fr);
        ok('A ranger only sees ranger work on the list', wf.status === 200 && wf.body.items.every((i) => i.module === 'ranger'), JSON.stringify(wf.body?.items?.map((i) => i.module)));
        const insp2 = await one(`INSERT INTO property.da_inspection (application_id, inspection_type, scheduled_date) VALUES ($1,'final', current_date) RETURNING id`, [app.id]);
        const sf = await P('/api/field/sync', { captures: [{ clientId: 'dev2-0000001', module: 'building', recordId: insp2.id, result: 'pass' }] }, fr);
        ok('…and cannot record a building inspection from the field either', sf.body?.results?.[0]?.status === 'rejected' && /planning\.edit/.test(sf.body.results[0].error) && !(await one(`SELECT completed_date FROM property.da_inspection WHERE id=$1`, [insp2.id])).completed_date, JSON.stringify(sf.body));
      } else {
        ok('A ranger only role can be set up for the check', false, 'could not create the role or user');
      }

      const res = (await api('POST', '/api/portal/login', { email: 'parent@example.test', password: 'Parent1!x' })).body?.token;
      if (res) {
        const rw = await G('/api/field/captures', res);
        const rp = await fetch(`${BASE}/api/field/captures/${w.id}/photos/0`, { headers: { ...H, Authorization: 'Bearer ' + res } });
        ok('A resident cannot reach field captures or their photographs', rw.status >= 401 && rw.status <= 403 && rp.status >= 401 && rp.status <= 403, `${rw.status} ${rp.status}`);
      }
      const anon = await fetch(`${BASE}/api/field/captures/${w.id}/photos/0`, { headers: H });
      ok('Nor can anyone not signed in', anon.status === 401, `${anon.status}`);
    }

    /* ===================================================================== */
    section('3. The contact centre: Genesys Cloud and Microsoft Teams Phone (ML-28)');
    {
      const cfg = await G('/api/cc/config');
      ok('The platforms offered include Genesys Cloud and Teams Phone', cfg.status === 200 && ['nice_cxone', 'genesys_cloud', 'teams_phone'].every((p) => cfg.body.providers.includes(p)), JSON.stringify(cfg.body?.providers));
      const sign = (b) => 'sha256=' + crypto.createHmac('sha256', 'cc-hook-secret').update(JSON.stringify(b)).digest('hex');
      const post = (b) => api('POST', '/api/cc/events', b, null, { 'X-CC-Signature': sign(b) });
      const save = await P('/api/cc/config', { provider: 'genesys_cloud', isEnabled: true, region: 'mypurecloud.com.au', clientId: 'gc-client', clientSecret: 'gc-secret', webhookSecret: 'cc-hook-secret' });
      ok('Genesys Cloud is chosen and saved', save.status < 300 && save.body?.provider === 'genesys_cloud', msgOf(save));
      const g = { topicName: 'v2.detail.events.conversation.abc.customer.start', eventBody: { conversationId: 'gc-conv-1', direction: 'inbound', ani: 'tel:+61412345678', dnis: 'tel:+61269000000', queueName: 'Customer Service', eventTime: new Date().toISOString() } };
      const r1 = await post(g);
      const call = await one(`SELECT provider, direction, ani, status FROM property.cc_call WHERE contact_id='gc-conv-1'`);
      ok('A Genesys conversation event opens a call', r1.status < 300 && call?.provider === 'genesys_cloud' && call.ani === '+61412345678', `${r1.status} ${msgOf(r1)} ${JSON.stringify(call)}`);
      const r2 = await post({ topicName: 'v2.detail.events.conversation.abc.user.start', eventBody: { conversationId: 'gc-conv-1', userId: 'agent-1', userName: 'Pat Agent' } });
      ok('…answered by the agent', r2.status < 300 && (await one(`SELECT status FROM property.cc_call WHERE contact_id='gc-conv-1'`)).status === 'connected');
      const bad = await api('POST', '/api/cc/events', g, null, { 'X-CC-Signature': 'sha256=00' });
      ok('An unsigned event is refused', bad.status === 401);
      await P('/api/cc/config', { provider: 'teams_phone', isEnabled: true, businessUnit: '00000000-0000-0000-0000-000000000000' });
      const t = { value: [{ changeType: 'created', resourceData: { id: 'teams-call-1', state: 'incoming', direction: 'incoming', source: { identity: { phone: { id: '+61400111222' } } }, targets: [{ identity: { user: { id: 'u1', displayName: 'Sam Agent' } } }] } }] };
      const r3 = await post(t);
      const tc = await one(`SELECT provider, ani FROM property.cc_call WHERE contact_id='teams-call-1'`);
      ok('A Microsoft Graph call notification opens a call', r3.status < 300 && tc?.provider === 'teams_phone' && tc.ani === '+61400111222', `${r3.status} ${msgOf(r3)} ${JSON.stringify(tc)}`);
      const tt = await P('/api/cc/config/test');
      // This machine has no internet, so the Microsoft address cannot even be looked up: either way the test went to Microsoft Entra, not anywhere else.
      ok('Testing Teams asks Microsoft Entra, and says what happened in a sentence', (tt.status < 300 && tt.body.ok === false && /Entra/.test(tt.body.note || '')) || (tt.status === 400 && /could not be resolved/.test(msgOf(tt))), `${tt.status} ${JSON.stringify(tt.body)}`);
    }

    /* ===================================================================== */
    section('4. Power BI and the data warehouse feed (ML-29)');
    {
      await P('/api/integration/reporting/rebuild');
      const pq = await G('/api/integration/reporting/powerbi.pq');
      ok('The Power Query script has one query per reporting view', pq.status === 200 && /section iConciergeCRM;/.test(pq.body.script) && /PostgreSQL\.Database\(ServerName, DatabaseName\)/.test(pq.body.script) && pq.body.views > 5 && (pq.body.script.match(/Schema = "reporting"/g) || []).length === pq.body.views, `${pq.status} ${pq.body?.views}`);
      const file = await fetch(`${BASE}/api/integration/reporting/powerbi.pq?format=file`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
      ok('…and downloads as a .pq file', file.status === 200 && /attachment; filename="iconciergecrm-reporting\.pq"/.test(file.headers.get('content-disposition') || ''));
      const views = (await G('/api/integration/reporting')).body || [];
      let target = null;
      for (const v of views) {
        const cols = v.columns || [];
        if (!v.built || !cols.includes('id') || !(cols.includes('updated_at') || cols.includes('created_at'))) continue;
        const n = Number((await one(`SELECT count(*) AS n FROM reporting.${v.view}`)).n);
        if (n >= 3) { target = v.view; break; }
      }
      ok('A reporting view with an id and a time stamp is found to page', !!target, String(target));
      if (target) {
        const p1 = await G(`/api/integration/reporting/${target}/feed?limit=2`);
        ok('The feed gives a page and the key to resume from', p1.status === 200 && p1.body.count === 2 && p1.body.more === true && !!p1.body.nextAfter, msgOf(p1));
        const p2 = await G(`/api/integration/reporting/${target}/feed?limit=2&after=${encodeURIComponent(p1.body.nextAfter)}`);
        const ids1 = p1.body.rows.map((r) => String(r.id)), ids2 = (p2.body?.rows || []).map((r) => String(r.id));
        ok('…the next page carries on with no row twice', p2.status === 200 && ids2.length > 0 && !ids2.some((x) => ids1.includes(x)));
        const fut = await G(`/api/integration/reporting/${target}/feed?since=2999-01-01T00:00:00Z`);
        ok('Nothing changed since a time in the future', fut.status === 200 && fut.body.count === 0 && fut.body.more === false);
      }
      const bad = await G('/api/integration/reporting/pg_user;drop/feed');
      const none = await G('/api/integration/reporting/not_a_view/feed');
      ok('A name that is not a reporting view is refused, and never reaches the SQL', bad.status === 400 || bad.status === 404);
      ok('…and an unknown view says where the list is', none.status === 404 && /GET \/api\/integration\/reporting/.test(msgOf(none)));
      const m = await G('/api/integration/reporting/powerbi.pq', mai);
      ok('Only an administrator downloads the script', m.status === 403);
    }

    /* ===================================================================== */
    section('5. Ask iConcierge, the menu and the wording');
    {
      const screens = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
      const where = (b) => { const s = screens.find((x) => x.key === b?.screenKey); return s ? `${s.section} > ${s.label}` : null; };
      for (const [m, want] of [
        ['six monthly progress report on the operational plan', 'Council Meetings > Integrated Planning & Reporting'],
        ['set up the community strategic plan', 'Council Meetings > Integrated Planning & Reporting'],
        ['inspect a pool offline on my tablet', 'Field Inspections > Field Inspections'],
        ['finish the field captures waiting in the office', 'Field Inspections > Field Captures'],
        ['connect genesys to the contact centre', 'Service Requests > Contact Centre'],
        ['set up power bi', 'Administration > API Clients & Webhooks']]) {
        const r = await P('/api/assistant/staff/plan', { message: m, screens });
        ok(`"${m}" goes to ${want}`, where(r.body) === want, String(where(r.body)));
      }
      const mods = read(path.join(WEB, 'Modules.ts'));
      ok('Field Inspections is a menu heading of its own, on field.view', /key: 'field', menu: 'Field Inspections'/.test(mods) && /perm: \['field\.view'\]/.test(mods));
      ok('Integrated Planning & Reporting is a Council Meetings screen', /key: 'ipr', label: 'Integrated Planning & Reporting'/.test(read(path.join(WEB, 'GovernanceWorkspace.tsx'))));
      const ua = read(path.join(WEB, 'UserAdmin.tsx'));
      ok('The new permissions can be given on a role', ua.includes("['governance.plan',") && ua.includes("{ key: 'field', label:"));
      const css = read(path.join(WEB, 'styles', 'components.css'));
      const mine = css.slice(css.indexOf('/* Integrated Planning and Reporting (13c)'));
      ok('The new styles use the council\'s colours, not fixed ones', mine.length > 100 && !/#[0-9a-f]{3,8}\b|rgb\(/i.test(mine));
      const files = [
        path.join(API, 'ipr', 'ipr.service.ts'), path.join(API, 'field', 'field.service.ts'), path.join(API, 'integration', 'powerbi.service.ts'),
        path.join(WEB, 'IntegratedPlanning.tsx'), path.join(WEB, 'FieldInspections.tsx'),
        path.join(ROOT, 'db', 'migrations', '0470_integrated_planning_13c.sql'),
      ];
      const dashes = files.filter((f) => /[–—]/.test(read(f)));
      ok('No long dashes in what was written for this build', !dashes.length, dashes.join(', '));
      const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
      const cov = read(path.join(ROOT, 'MODULE-COVERAGE.md'));
      ok(`The coverage record names this build (${ver}) and the new work`, cov.includes(`This record matches build ${ver}.`) && /Integrated Planning and Reporting \(since build crm-2026-11-13c\)/.test(cov) && /Genesys Cloud and Microsoft\s+Teams Phone/.test(cov));
    }
  } catch (e) {
    fail++; fails.push('unexpected error'); console.log('  ✗  unexpected error: ' + (e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed: ' + fails.join('; '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
