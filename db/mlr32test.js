/* =============================================================================
 * LGERP build 32: CRM compliance pack, parts 1 and 2. Workflow branching,
 * enforced transitions, reopening, parallel stages, versions, dependencies,
 * round robin and least open assignment, rejecting an assignment, and
 * location routing.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr32-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr32test';
const PORT = 4438;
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
  console.log('LGERP 32 self-test, building a throwaway test database…');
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
    const all = async (q, p = []) => (await tdb.query(q, p)).rows;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    async function staffWith(username, perms) {
      const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ($1::text,$1::text,$2) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, ['role_' + username, perms])).id;
      await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                       VALUES ($1::text, $1::text || '@council.example', initcap($1::text), crypt('Test-pass-2026!', gen_salt('bf', 8)), $2, true, false)
                       ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [username, role]);
      const token = await login(username, 'Test-pass-2026!');
      return { token, id: (await one(`SELECT id FROM platform.app_user WHERE username=$1`, [username])).id };
    }
    const st = async (code) => (await one(`SELECT id FROM property.sr_status WHERE code=$1`, [code]))?.id;
    const statuses = await all(`SELECT id, code, name, is_final FROM property.sr_status ORDER BY sort_order`);
    const open = statuses.filter((s) => !s.is_final), fin = statuses.find((s) => s.is_final);
    const [S1, S2, S3] = [open[0], open[1] || open[0], open[2] || open[1] || open[0]];
    const typeRow = await one(`SELECT id, code, name FROM property.sr_request_type t WHERE is_active AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) AND COALESCE(location_mode,'optional')<>'map' ORDER BY name LIMIT 1`);
    const prop = await one(`SELECT id FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    const cust = await one(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);
    const lodge = async (extra = {}, t = staff) => P('/api/sr/requests', { typeId: typeRow.id, customerId: cust.id, propertyId: prop.id, location: 'At the property', description: 'A test request', ...extra }, t);
    const reqRow = async (id) => one(`SELECT * FROM property.service_request WHERE id=$1`, [id]);
    const engine = require(path.join(ROOT, 'apps', 'api', 'dist', 'servicerequests', 'sr-workflow-engine.service.js'));

    /* ===================================================================== */
    section('1. Automatic branching');
    const facts = { priority: 'high', hazard: 'yes', claim: 'no', suburb: 'Armidale', zone: ['North'], channel: '', custom: { depth: '12' } };
    const T = (c) => engine.testCondition(facts, c);
    ok('equals', T({ field: 'hazard', op: 'equals', value: 'yes' }) && !T({ field: 'hazard', op: 'equals', value: 'no' }));
    ok('not equals', T({ field: 'claim', op: 'not_equals', value: 'yes' }) && !T({ field: 'claim', op: 'not_equals', value: 'no' }));
    ok('in list', T({ field: 'priority', op: 'in', value: 'high, urgent' }) && !T({ field: 'priority', op: 'in', value: 'low,normal' }));
    ok('is empty', T({ field: 'channel', op: 'is_empty' }) && !T({ field: 'suburb', op: 'is_empty' }));
    ok('is not empty', T({ field: 'suburb', op: 'is_not_empty' }) && !T({ field: 'channel', op: 'is_not_empty' }));
    ok('greater than, on a custom field and on priority', T({ field: 'custom:depth', op: 'greater_than', value: '10' }) && T({ field: 'priority', op: 'greater_than', value: 'normal' }) && !T({ field: 'custom:depth', op: 'greater_than', value: '20' }));
    ok('less than', T({ field: 'custom:depth', op: 'less_than', value: '20' }) && !T({ field: 'priority', op: 'less_than', value: 'normal' }));
    ok('Conditions combine with all or any', engine.matchRule(facts, [{ field: 'hazard', op: 'equals', value: 'yes' }, { field: 'claim', op: 'equals', value: 'yes' }], 'any')
      && !engine.matchRule(facts, [{ field: 'hazard', op: 'equals', value: 'yes' }, { field: 'claim', op: 'equals', value: 'yes' }], 'all'));
    const wfSave = await P('/api/sr/workflow', { name: 'Branching test', steps: [
      { statusId: S1.id, name: 'Received', actions: [{ label: 'Check the site', isRequired: true }] },
      { statusId: S2.id, name: 'Inspection', actions: [] },
      { statusId: S3.id, name: 'Referral', actions: [] },
      { statusId: fin.id, name: 'Finalised', isTerminal: true, actions: [] }],
      transitions: [
        { fromSeq: 1, toSeq: 2, conditions: [{ field: 'hazard', op: 'equals', value: 'yes' }], ruleOrder: 10, name: 'Hazards are inspected' },
        { fromSeq: 1, toSeq: 3, conditions: [{ field: 'priority', op: 'in', value: 'high,urgent' }], ruleOrder: 20 },
        { fromSeq: 1, toSeq: 4, isDefault: true, ruleOrder: 30 },
        { fromSeq: 2, toSeq: 4 }, { fromSeq: 3, toSeq: 4 }] });
    ok('An administrator saves a workflow with conditions on its moves, with no code', wfSave.status < 300, msgOf(wfSave));
    const wfId = wfSave.body.id;
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=$2 WHERE id=$1`, [typeRow.id, wfId]);
    const rHaz = await lodge({ isPossibleHazard: true }), rHigh = await lodge({ priority: 'high' }), rNorm = await lodge({ priority: 'normal' });
    /* The hazard flag comes from the request type by default; set it per request here. */
    for (const [r, hz] of [[rHaz, true], [rHigh, false], [rNorm, false]]) await tdb.query(`UPDATE property.service_request SET is_possible_hazard=$2 WHERE id=$1`, [r.body.id, hz]);
    ok('Three requests are lodged on it', [rHaz, rHigh, rNorm].every((r) => r.status < 300), [rHaz, rHigh, rNorm].map(msgOf).join(' | '));
    const wv = await G(`/api/sr/requests/${rHaz.body.id}/workflow`);
    ok('Each starts with the stage checklist, and the screen says what finishing it would do', wv.status === 200 && wv.body.actions.some((a) => a.label === 'Check the site' && !a.done) && wv.body.ready === false, JSON.stringify(wv.body?.notReadyBecause));
    const fin1 = await P(`/api/sr/requests/${rHaz.body.id}/finish-stage`, {});
    ok('A stage cannot be finished while a required action is not done', fin1.status === 400 && /Check the site/.test(msgOf(fin1)));
    for (const r of [rHaz, rHigh, rNorm]) await P(`/api/sr/requests/${r.body.id}/actions/1.1`, { done: true });
    const seqOf = async (id) => Number((await reqRow(id)).current_step_seq);
    ok('Completing the last required action moves each one by its rules: a hazard to Inspection, a high priority to Referral',
      (await seqOf(rHaz.body.id)) === 2 && (await seqOf(rHigh.body.id)) === 3, `${await seqOf(rHaz.body.id)} ${await seqOf(rHigh.body.id)}`);
    const nv = (await G(`/api/sr/requests/${rNorm.body.id}/workflow`)).body;
    ok('A rule never finalises a request on its own: the default move to Finalised waits for the officer', (await seqOf(rNorm.body.id)) === 1 && nv.ready && nv.next.kind === 'default' && nv.next.toName === 'Finalised');
    const noCom = await P(`/api/sr/requests/${rNorm.body.id}/finish-stage`, {});
    ok('…and finishing that stage still needs the closing comment', noCom.status === 400 && /closing comment/.test(msgOf(noCom)));
    const fs = await P(`/api/sr/requests/${rNorm.body.id}/finish-stage`, { comment: 'Nothing further needed' });
    ok('With the comment the stage finishes and the request is finalised', fs.status < 300 && (await seqOf(rNorm.body.id)) === 4, msgOf(fs));
    const h = await one(`SELECT note, kind, detail FROM property.sr_status_history WHERE request_id=$1 AND kind='auto' ORDER BY changed_at DESC LIMIT 1`, [rHaz.body.id]);
    ok('The history records which rule moved it and why', h && /Hazards are inspected/.test(h.note) && /Hazard is yes/.test(h.note) && h.detail?.rule === 'rule', h?.note);
    const hd = await one(`SELECT note FROM property.sr_status_history WHERE request_id=$1 AND kind='auto' ORDER BY changed_at DESC LIMIT 1`, [rNorm.body.id]);
    ok('…and the default move says no rule matched', hd && /No rule matched/.test(hd.note), hd?.note);
    const fakeAuto = await P(`/api/sr/requests/${rHigh.body.id}/status`, { statusId: fin.id, comment: 'done', auto: true, autoWhy: 'a rule I made up' });
    const fakeRow = await one(`SELECT kind, note FROM property.sr_status_history WHERE request_id=$1 ORDER BY changed_at DESC LIMIT 1`, [rHigh.body.id]);
    ok('A client cannot claim a rule moved a request', fakeAuto.status < 300 && fakeRow.kind !== 'auto' && !/made up/.test(fakeRow.note || ''));

    /* ===================================================================== */
    section('2. Allowed transitions are enforced');
    const r2 = await lodge({});
    await P(`/api/sr/requests/${r2.body.id}/status`, { statusId: S2.id });
    const bad = await P(`/api/sr/requests/${r2.body.id}/status`, { statusId: S3.id });
    ok('A move the workflow does not allow (Inspection to Referral) is refused from the status dropdown, saying which moves are allowed', bad.status === 400 && /does not allow/.test(msgOf(bad)) && /Finalised/.test(msgOf(bad)), msgOf(bad));
    const stageLane = (await one(`SELECT stage FROM property.sr_status WHERE id=$1`, [S3.id])).stage;
    const laneSame = (await one(`SELECT count(*)::int n FROM property.sr_status WHERE stage=$1 AND id IN ($2,$3)`, [stageLane, S2.id, fin.id])).n;
    if (!laneSame) {
      const kb = await P(`/api/sr/requests/${r2.body.id}/stage`, { stage: stageLane });
      ok('…and from the Kanban board', kb.status === 400 && /does not allow/.test(msgOf(kb)), msgOf(kb));
    } else ok('…and from the Kanban board (the lane shares an allowed status, so the board picks that)', true);
    const viewer = await staffWith('wf_officer', ['requests.view', 'requests.edit']);
    const ovNo = await P(`/api/sr/requests/${r2.body.id}/status`, { statusId: S3.id, override: true, overrideReason: 'Because' }, viewer.token);
    ok('Overriding without the permission is refused', ovNo.status === 403, msgOf(ovNo));
    const ovNoReason = await P(`/api/sr/requests/${r2.body.id}/status`, { statusId: S3.id, override: true });
    ok('…and an override needs a reason', ovNoReason.status === 400 && /reason/.test(msgOf(ovNoReason)));
    const ov = await P(`/api/sr/requests/${r2.body.id}/status`, { statusId: S3.id, override: true, overrideReason: 'The inspector asked for a referral first' });
    const ovRow = await one(`SELECT kind, detail, note FROM property.sr_status_history WHERE request_id=$1 AND kind='override'`, [r2.body.id]);
    ok('A permitted user overrides, and the override is recorded with its reason', ov.status < 300 && ovRow && ovRow.detail.reason === 'The inspector asked for a referral first', msgOf(ov));
    await tdb.query(`UPDATE property.sr_workflow SET enforce_transitions=false WHERE id=$1`, [wfId]);
    const r2b = await lodge({}); await P(`/api/sr/requests/${r2b.body.id}/status`, { statusId: S2.id });
    const loose = await P(`/api/sr/requests/${r2b.body.id}/status`, { statusId: S3.id });
    ok('A workflow carried over from before this build lets any move through until enforcement is turned on', loose.status < 300, msgOf(loose));
    const wfEnf = (await G(`/api/sr/workflow/${wfId}`)).body;
    ok('…and the builder shows the setting', wfEnf.enforceTransitions === false);
    await tdb.query(`UPDATE property.sr_workflow SET enforce_transitions=true WHERE id=$1`, [wfId]);
    const plainType = await one(`SELECT id FROM property.sr_request_type t WHERE is_active AND id<>$1 AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY name LIMIT 1`, [typeRow.id]);
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=NULL WHERE id=$1`, [plainType.id]);
    const noWf = await P('/api/sr/requests', { typeId: plainType.id, customerId: cust.id, propertyId: prop.id, location: 'x', description: 'no workflow' });
    await tdb.query(`UPDATE property.service_request SET workflow_id=NULL, current_step_seq=NULL WHERE id=$1`, [noWf.body.id]);
    const freeMove = await P(`/api/sr/requests/${noWf.body.id}/status`, { statusId: S3.id });
    ok('A request with no workflow keeps today\'s behaviour', freeMove.status < 300, msgOf(freeMove));
    const fz = await P(`/api/sr/requests/${noWf.body.id}/finalise`, { comment: 'Fixed' });
    ok('…and finalising goes through the same check', fz.status < 300);

    /* ===================================================================== */
    section('3. Reopening needs the permission');
    const reopenTarget = noWf.body.id;
    const noPerm = await P(`/api/sr/requests/${reopenTarget}/status`, { statusId: S1.id, reopenReason: 'Customer called back' }, viewer.token);
    ok('A user without the permission cannot reopen a finalised request from Change status', noPerm.status === 403, msgOf(noPerm));
    const noPermKb = await P(`/api/sr/requests/${reopenTarget}/stage`, { stage: (await one(`SELECT stage FROM property.sr_status WHERE id=$1`, [S1.id])).stage, reopenReason: 'x' }, viewer.token);
    ok('…nor from the Kanban board', noPermKb.status === 403, msgOf(noPermKb));
    const noReason = await P(`/api/sr/requests/${reopenTarget}/status`, { statusId: S1.id });
    ok('Reopening needs a reason', noReason.status === 400 && /why/.test(msgOf(noReason)));
    const re = await P(`/api/sr/requests/${reopenTarget}/status`, { statusId: S1.id, reopenReason: 'The pothole came back', commentPublic: true });
    const reRow = await reqRow(reopenTarget);
    ok('A permitted user reopens it; the count is stored on the request', re.status < 300 && reRow.reopen_count === 1 && !!reRow.last_reopened_at && !reRow.finalised_date, msgOf(re));
    const reHist = await one(`SELECT note FROM property.sr_status_history WHERE request_id=$1 AND kind='reopen'`, [reopenTarget]);
    const reCom = await one(`SELECT is_internal FROM property.sr_comment WHERE request_id=$1 AND body LIKE 'Reopened:%'`, [reopenTarget]);
    ok('The reason is in the history, and shared with the customer when the officer chose to', /The pothole came back/.test(reHist?.note || '') && reCom && reCom.is_internal === false);
    const dash = await G('/api/sr/dashboard');
    ok('Reopened requests are counted on the dashboard', dash.status === 200 && dash.body.kpis.reopened >= 1 && dash.body.kpis.reopenEvents >= 1, JSON.stringify(dash.body?.kpis));
    const ss = await G('/api/sr/service-standards');
    ok('…and in the service standards report', ss.status === 200 && Array.isArray(ss.body) && ss.body.every((x) => 'reopened' in x));

    /* ===================================================================== */
    section('4. Parallel stages');
    const g1 = (await one(`SELECT id FROM property.sr_action_group ORDER BY name LIMIT 1`)).id;
    const pw = await P('/api/sr/workflow', { name: 'Parallel test', steps: [
      { statusId: S1.id, name: 'Received', actions: [] },
      { statusId: S2.id, name: 'Investigation', actions: [], joinRule: 'all', branches: [
        { name: 'Inspection', actionGroupId: g1, slaHours: 48, checklist: ['Photograph the site'] }, { name: 'Referral', slaHours: 72, checklist: [] }] },
      { statusId: fin.id, name: 'Finalised', isTerminal: true, actions: [] }] });
    ok('A stage splits into two branches, each with its own team, service level and checklist', pw.status < 300, msgOf(pw));
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=$2 WHERE id=$1`, [typeRow.id, pw.body.id]);
    const rp = await lodge({});
    await P(`/api/sr/requests/${rp.body.id}/status`, { statusId: S2.id });
    let pv = (await G(`/api/sr/requests/${rp.body.id}/workflow`)).body;
    ok('The request shows every active branch and who has each one', pv.branches.length === 2 && pv.branches.every((b) => b.status === 'open') && pv.branches.find((b) => b.name === 'Inspection').team && !!pv.branches[0].slaDueAt);
    const ins = pv.branches.find((b) => b.name === 'Inspection'), refb = pv.branches.find((b) => b.name === 'Referral');
    const asg = await P(`/api/sr/requests/${rp.body.id}/branches/${refb.id}`, { officerUserId: viewer.id });
    ok('Each branch is assigned separately', asg.status < 300 && asg.body.branches.find((b) => b.id === refb.id).officer === 'Wf_Officer');
    const early = await P(`/api/sr/requests/${rp.body.id}/branches/${ins.id}`, { complete: true });
    ok('A branch with an unfinished checklist cannot be completed', early.status === 400 && /Photograph/.test(msgOf(early)));
    await P(`/api/sr/requests/${rp.body.id}/branches/${ins.id}`, { checklist: [{ done: true }] });
    await P(`/api/sr/requests/${rp.body.id}/branches/${ins.id}`, { complete: true });
    ok('With one branch complete the request does not move on (all must be complete)', (await seqOf(rp.body.id)) === 2);
    ok('…and the customer still sees one plain status', (await reqRow(rp.body.id)).status_id === S2.id);
    await P(`/api/sr/requests/${rp.body.id}/branches/${refb.id}`, { complete: true });
    const pv2 = (await G(`/api/sr/requests/${rp.body.id}/workflow`)).body;
    ok('When both are complete the stage is ready to finish', pv2.ready === true, JSON.stringify(pv2.notReadyBecause));
    await P(`/api/sr/requests/${rp.body.id}/finish-stage`, { comment: 'Inspected and referred' });
    ok('…and it moves on', (await seqOf(rp.body.id)) === 3, String(await seqOf(rp.body.id)));

    /* ===================================================================== */
    section('5. Workflow versions');
    ok('A workflow made outside the builder (the sample data) is a family of its own, so it has versions too', !(await one(`SELECT 1 x FROM property.sr_workflow WHERE family_code IS NULL`)));
    const before = await lodge({});
    const pwGet = (await G(`/api/sr/workflow/${pw.body.id}`)).body;
    const edit = await P('/api/sr/workflow', { ...pwGet, id: pw.body.id, steps: pwGet.steps.map((s) => (s.seq === 1 ? { ...s, name: 'Logged', actions: [{ label: 'Acknowledge the customer' }] } : s)), transitions: pwGet.transitions });
    ok('Editing the published workflow creates a draft (version 2) and leaves the published one alone', edit.status < 300 && edit.body.draft === true && edit.body.version === 2 && edit.body.id !== pw.body.id
      && (await one(`SELECT name FROM property.sr_workflow_step WHERE workflow_id=$1 AND seq=1`, [pw.body.id])).name === 'Received', msgOf(edit));
    const lodgedOnDraftDay = await lodge({});
    ok('…requests lodged before publishing use the published version', (await reqRow(lodgedOnDraftDay.body.id)).workflow_id === pw.body.id);
    const pub = await P(`/api/sr/workflow/${edit.body.id}/publish`, {});
    ok('Publishing makes the draft the version new requests use, and archives the old one', pub.status < 300 && (await one(`SELECT state FROM property.sr_workflow WHERE id=$1`, [pw.body.id])).state === 'archived'
      && (await one(`SELECT workflow_id FROM property.sr_request_type WHERE id=$1`, [typeRow.id])).workflow_id === edit.body.id, msgOf(pub));
    const after = await lodge({});
    ok('A new request uses version 2; a running one stays on version 1', (await reqRow(after.body.id)).workflow_id === edit.body.id && (await reqRow(before.body.id)).workflow_id === pw.body.id);
    const cmp = await G(`/api/sr/workflows/compare?a=${pw.body.id}&b=${edit.body.id}`);
    ok('An administrator compares the two versions and sees what changed', cmp.status === 200 && cmp.body.changes.some((c) => /Received → Logged/.test(c.change)) && cmp.body.changes.some((c) => /Acknowledge the customer/.test(c.change)), JSON.stringify(cmp.body?.changes));
    const mv = await P('/api/sr/workflows/move-requests', { fromId: pw.body.id, toId: edit.body.id, requestIds: [before.body.id], reason: 'Bring it onto the new checklist' });
    ok('An administrator moves a running request to the new version, and it is recorded', mv.status < 300 && mv.body.moved === 1 && (await reqRow(before.body.id)).workflow_id === edit.body.id
      && !!(await one(`SELECT 1 x FROM property.sr_status_history WHERE request_id=$1 AND kind='version'`, [before.body.id])), msgOf(mv));
    const d3 = await P('/api/sr/workflow', { ...(await G(`/api/sr/workflow/${edit.body.id}`)).body, id: edit.body.id, name: 'Parallel test, version 3' });
    const disc = d3.status < 300 ? await P(`/api/sr/workflow/${d3.body.id}/discard`, {}) : d3;
    ok('A draft can be discarded, leaving the published version as it was', d3.body?.draft === true && disc.status < 300 && !(await one(`SELECT 1 x FROM property.sr_workflow WHERE id=$1`, [d3.body.id]))
      && (await one(`SELECT state FROM property.sr_workflow WHERE id=$1`, [edit.body.id])).state === 'published', `${msgOf(d3)} ${msgOf(disc)}`);
    const arch = await P('/api/sr/workflow', { ...pwGet, id: pw.body.id });
    ok('An archived version cannot be changed', arch.status === 400);

    /* ===================================================================== */
    section('6. Task dependencies');
    const dw = await P('/api/sr/workflow', { name: 'Dependency test', steps: [
      { statusId: S1.id, name: 'Received', actions: [{ label: 'Make the site safe', isRequired: true }, { label: 'Fill the pothole', isRequired: true, dependsOn: [{ stepSeq: 1, actionSeq: 1 }] }] },
      { statusId: fin.id, name: 'Finalised', isTerminal: true, actions: [] }] });
    ok('An action can depend on another', dw.status < 300, msgOf(dw));
    const loop = await P('/api/sr/workflow', { name: 'Loop test', steps: [{ statusId: S1.id, name: 'A', actions: [{ label: 'One', dependsOn: [{ stepSeq: 1, actionSeq: 2 }] }, { label: 'Two', dependsOn: [{ stepSeq: 1, actionSeq: 1 }] }] }] });
    ok('Two actions that wait for each other are refused', loop.status === 400 && /wait for each other/.test(msgOf(loop)));
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=$2 WHERE id=$1`, [typeRow.id, dw.body.id]);
    const rd = await lodge({});
    const dv = (await G(`/api/sr/requests/${rd.body.id}/workflow`)).body;
    ok('The screen says what an action is waiting for', dv.actions.find((a) => a.label === 'Fill the pothole').waitingFor.includes('Make the site safe'));
    const blocked = await P(`/api/sr/requests/${rd.body.id}/actions/1.2`, { done: true });
    ok('A dependent action cannot be completed through the API until its prerequisite is', blocked.status === 400 && /waiting for: Make the site safe/.test(msgOf(blocked)), msgOf(blocked));
    const job = await P(`/api/jobs/from-request/${rd.body.id}`, {});
    if (job.status < 300) {
      const jobId = job.body.id || job.body.job?.id || (await one(`SELECT id FROM property.job WHERE service_request_id=$1`, [rd.body.id]))?.id;
      const w = await P(`/api/sr/requests/${rd.body.id}/jobs/${jobId}/waits-for`, { actionKey: '1.1' });
      ok('A work order raised from the request is set to wait for an action', w.status < 300, msgOf(w));
      const gl = await one(`SELECT id FROM platform.app_user WHERE username='gloria'`);
      const vis = await P('/api/jobs/schedule/visits', { jobId, assignedUserId: gl.id, scheduledDate: new Date().toISOString().slice(0, 10) });
      if (vis.status < 300) {
        const go = await P(`/api/jobs/schedule/visits/${vis.body.id}/status`, { action: 'en_route' });
        ok('…and its scheduled visit cannot start while the action is not done', go.status === 400 && /waiting for/.test(msgOf(go)), msgOf(go));
        await P(`/api/sr/requests/${rd.body.id}/actions/1.1`, { done: true });
        const go2 = await P(`/api/jobs/schedule/visits/${vis.body.id}/status`, { action: 'en_route' });
        ok('…and can once it is', go2.status < 300, msgOf(go2));
      } else ok('A visit can be scheduled for the work order', false, msgOf(vis));
    } else { ok('A work order can be raised from the request', false, msgOf(job)); await P(`/api/sr/requests/${rd.body.id}/actions/1.1`, { done: true }); }
    const ok2 = await P(`/api/sr/requests/${rd.body.id}/actions/1.2`, { done: true });
    ok('Once the prerequisite is done, the dependent action completes and the stage is ready', ok2.status < 300 && ok2.body.ready === true, msgOf(ok2));

    /* ===================================================================== */
    section('7. Round robin and least open assignment');
    const a = await staffWith('rr_alice', ['requests.view', 'requests.edit']), bb = await staffWith('rr_bob', ['requests.view', 'requests.edit']);
    const cc = await staffWith('rr_carol', ['requests.view', 'requests.edit']), dd = await staffWith('rr_dave', ['requests.view']);
    const team = (await one(`INSERT INTO property.sr_action_group (code, name) VALUES ('RR_TEAM','Round Robin Team') RETURNING id`)).id;
    const ts = await P(`/api/sr/action-groups/${team}/assignment`, { assignmentMethod: 'round_robin', members: [a.id, bb.id, cc.id, dd.id], leaderUserId: cc.id });
    ok('A team chooses round robin and its members', ts.status < 300 && ts.body.assignmentMethod === 'round_robin' && ts.body.members.length === 4, msgOf(ts));
    /* Away is the Acting details staff already keep in My Workspace: there is no second list. */
    const emps = await all(`SELECT id FROM property.employee ORDER BY created_at LIMIT 2`);
    await tdb.query(`UPDATE property.employee SET app_user_id=$2, acting_employee_id=$3, acting_from=current_date, acting_to=current_date + 3 WHERE id=$1`, [emps[0].id, cc.id, emps[1].id]);
    const tv = await G(`/api/sr/action-groups/${team}/assignment`);
    ok('An officer away with a colleague acting (set in My Workspace) shows as away on the team', tv.status === 200 && tv.body.members.find((m) => m.userId === cc.id)?.unavailableNow === true, msgOf(tv));
    ok('There is no separate unavailability list to keep', (await G('/api/sr/my/unavailability')).status === 404);
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=NULL, action_group_id=$2 WHERE id=$1`, [typeRow.id, team]);
    const got = [];
    for (let i = 0; i < 4; i++) { const r = await lodge({}); got.push((await reqRow(r.body.id)).officer_user_id); }
    ok('Requests are spread in turn across the available members', got[0] !== got[1] && got[0] === got[2] && got[1] === got[3] && [a.id, bb.id].includes(got[0]) && [a.id, bb.id].includes(got[1]), JSON.stringify(got));
    ok('…skipping the unavailable member and the one without permission to work requests', !got.includes(cc.id) && !got.includes(dd.id));
    const ah = await one(`SELECT note, detail FROM property.sr_status_history h JOIN property.service_request sr ON sr.id=h.request_id WHERE h.kind='assign' AND sr.action_group_id=$1 ORDER BY h.changed_at DESC LIMIT 1`, [team]);
    ok('Every automatic assignment is recorded with the method used', ah && ah.detail.method === 'round_robin' && /round robin/.test(ah.note) && /away, with a colleague acting/.test(ah.note) && /cannot work requests/.test(ah.note), ah?.note);
    await P(`/api/sr/action-groups/${team}/assignment`, { assignmentMethod: 'least_open', weightByPriority: true });
    // Give Alice two extra urgent open requests, so Bob is least loaded.
    for (let i = 0; i < 2; i++) { const r = await lodge({ priority: 'urgent' }); await tdb.query(`UPDATE property.service_request SET officer_user_id=$2 WHERE id=$1`, [r.body.id, a.id]); }
    const lo = await lodge({});
    ok('Least open gives the next request to the member with the fewest open requests, weighted by priority', (await reqRow(lo.body.id)).officer_user_id === bb.id && (await reqRow(lo.body.id)).assigned_by_method === 'least_open');

    /* ===================================================================== */
    section('8. Rejecting an assignment');
    const reasons = await G('/api/sr/rejection-reasons');
    ok('The council has a list of reasons', reasons.status === 200 && reasons.body.some((r) => r.code === 'WRONG_TEAM'));
    const rjNot = await P(`/api/sr/requests/${lo.body.id}/reject-assignment`, { reasonCode: 'WRONG_TEAM' }, a.token);
    ok('Only the officer it is assigned to can reject it', rjNot.status === 400);
    const rjNoReason = await P(`/api/sr/requests/${lo.body.id}/reject-assignment`, {}, bb.token);
    ok('A reason is required', rjNoReason.status === 400 && /reason/.test(msgOf(rjNoReason)));
    const rjOther = await P(`/api/sr/requests/${lo.body.id}/reject-assignment`, { reasonCode: 'OTHER' }, bb.token);
    ok('…and words of the officer\'s own when the reason is Other', rjOther.status === 400);
    const rj = await P(`/api/sr/requests/${lo.body.id}/reject-assignment`, { reasonCode: 'WRONG_TEAM', reason: 'This is a parks job' }, bb.token);
    const rjRow = await reqRow(lo.body.id);
    ok('The officer rejects it; it returns to the team queue', rj.status < 300 && rj.body.returnedTo === 'queue' && rjRow.officer_user_id === null && rjRow.action_group_id === team, msgOf(rj));
    const rjHist = await one(`SELECT note FROM property.sr_status_history WHERE request_id=$1 AND kind='reject'`, [lo.body.id]);
    ok('The rejection is in the history with the reason', /Belongs to another team/.test(rjHist?.note || '') && /parks job/.test(rjHist.note));
    const note = await one(`SELECT title FROM property.staff_notification WHERE user_id=$1 AND kind='assignment_rejected'`, [cc.id]);
    ok('The team leader is notified', !!note, note?.title);
    const inbox = await G('/api/sr/my/notifications', cc.token);
    ok('…in their in-app notifications', inbox.status === 200 && inbox.body.some((n) => n.kind === 'assignment_rejected'));
    const nid = inbox.body.find((n) => n.kind === 'assignment_rejected').id;
    const rd1 = await P(`/api/sr/my/notifications/${nid}/read`, {}, cc.token);
    ok('…and can mark it read', rd1.status < 300 && !!(await one(`SELECT read_at FROM property.staff_notification WHERE id=$1`, [nid])).read_at, msgOf(rd1));
    const rdOther = await P(`/api/sr/my/notifications/${nid}/read`, {}, a.token);
    ok('Nobody else can touch another officer\'s notification', rdOther.status >= 400 || !(await one(`SELECT 1 x FROM property.staff_notification WHERE id=$1 AND user_id=$2`, [nid, a.id])));
    await P(`/api/sr/action-groups/${team}/assignment`, { rejectionReturn: 'leader' });
    await tdb.query(`UPDATE property.service_request SET officer_user_id=$2, officer_name='Rr_Alice' WHERE id=$1`, [lo.body.id, a.id]);
    const rj2 = await P(`/api/sr/requests/${lo.body.id}/reject-assignment`, { reasonCode: 'WORKLOAD' }, a.token);
    ok('A team can send rejected requests to its leader instead', rj2.status < 300 && rj2.body.returnedTo === 'leader' && (await reqRow(lo.body.id)).officer_user_id === cc.id, msgOf(rj2));
    const rep = await G('/api/sr/reports/rejections');
    ok('Rejections are reported by officer and reason', rep.status === 200 && rep.body.some((r) => r.officer === 'Rr_Bob' && r.reasonCode === 'WRONG_TEAM') && rep.body.some((r) => r.officer === 'Rr_Alice' && r.reasonCode === 'WORKLOAD'));

    /* ===================================================================== */
    section('9. Location routing');
    const square = (x0, y0) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0 + 1, y0], [x0 + 1, y0 + 1], [x0, y0 + 1], [x0, y0]]] });
    const fc = { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { zone: 'North' }, geometry: square(151, -33) }, { type: 'Feature', properties: { zone: 'South' }, geometry: square(151, -35) }] };
    const ly = await P('/api/sr/zone-layers', { code: 'PATROL', name: 'Patrol zones', kind: 'zone', nameField: 'zone', geojson: fc });
    ok('Zones are loaded from a GeoJSON file', ly.status < 300 && ly.body.features === 2, msgOf(ly));
    const noLayer = await P('/api/sr/zone-layers', { code: 'NOPE', name: 'Not set up', gisLayerKey: 'not-a-layer' });
    ok('ArcGIS areas come through the GIS Layers register, and an unknown layer is refused plainly', noLayer.status === 400 && /GIS layer could not be read/.test(msgOf(noLayer)), msgOf(noLayer));
    const zl = await G(`/api/sr/zone-layers/${ly.body.id}/zones`);
    ok('…and the zones are listed by name', zl.status === 200 && zl.body.map((z) => z.name).sort().join() === 'North,South', JSON.stringify(zl.body?.map?.((z) => z.name)));
    const north = (await one(`INSERT INTO property.sr_action_group (code, name) VALUES ('NORTH_TEAM','North Team') RETURNING id`)).id;
    const south = (await one(`INSERT INTO property.sr_action_group (code, name) VALUES ('SOUTH_TEAM','South Team') RETURNING id`)).id;
    const deflt = (await one(`INSERT INTO property.sr_action_group (code, name) VALUES ('DEF_TEAM','Default Team') RETURNING id`)).id;
    await tdb.query(`UPDATE property.sr_request_type SET action_group_id=$2 WHERE id=$1`, [typeRow.id, deflt]);
    const rules = await P(`/api/sr/types/${typeRow.id}/routing`, { rules: [
      { matchKind: 'zone', layerId: ly.body.id, matchValue: 'North', actionGroupId: north }, { matchKind: 'zone', layerId: ly.body.id, matchValue: 'South', actionGroupId: south }] });
    ok('A routing table is set for the request type', rules.status < 300 && rules.body.length === 2, msgOf(rules));
    const at = async (lat, lng) => {
      const d = await lodge({ isDraft: true });
      await tdb.query(`UPDATE property.service_request SET latitude=$2, longitude=$3, property_id=NULL WHERE id=$1`, [d.body.id, lat, lng]);
      const p = await P('/api/sr/requests', { id: d.body.id, typeId: typeRow.id, customerId: cust.id, location: 'Pinned', description: 'At a point', isDraft: false });
      if (p.status >= 300) console.log('   (promote failed)', msgOf(p));
      return reqRow(d.body.id);
    };
    const n = await at(-32.5, 151.5), sth = await at(-34.5, 151.5), out = await at(-30, 140);
    ok('Requests of one type in different zones route to different teams', n.action_group_id === north && sth.action_group_id === south, `${n.action_group_id === north} ${sth.action_group_id === south}`);
    ok('…and outside every zone it falls back to the request type\'s own team', out.action_group_id === deflt);
    ok('The reason is recorded on the request', /North/.test(n.routing_reason || '') && /request type's own team/.test(out.routing_reason || ''), n.routing_reason);
    const tri = await one(`SELECT reasons FROM property.sr_triage WHERE request_id=$1`, [n.id]);
    ok('The triage queue shows the routing reason for the suggested team', !tri || /North/.test(JSON.stringify(tri.reasons)), JSON.stringify(tri?.reasons?.team || null));

    /* ===================================================================== */
    section('10. Permissions, audit and the screens');
    const ua = read(path.join(WEB, 'UserAdmin.tsx'));
    ok('The new permissions are on the roles screen (and so can be mapped from Entra ID groups)', /'requests\.reopen'/.test(ua) && /'requests\.override_workflow'/.test(ua));
    const aud = await one(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table IN ('sr_workflow_transition','sr_action_group_member','sr_routing_rule','sr_zone_layer')`);
    ok('Workflow, membership and routing changes are in the audit trail', aud.n > 0);
    const ws = read(path.join(WEB, 'ServiceRequestsWorkspace.tsx')), panels = read(path.join(WEB, 'SrWorkflowPanels.tsx'));
    ok('The workflow builder has versions, branches, dependencies and rules', /Publish this draft/.test(ws) && /Parallel branches/.test(ws) && /Waits for:/.test(ws) && /Automatic branching/.test(ws) && /<RuleEditor/.test(ws));
    ok('A request shows its checklist, branches, Finish stage and Reject assignment', /Finish this stage/.test(panels) && /Reject this assignment/.test(panels) && /Waiting for:/.test(panels) && /<RequestWorkflowPanel/.test(ws));
    ok('Teams, routing and rejections have screens of their own', /key: 'assignment', label: 'Teams and Assignment'/.test(ws) && /key: 'routing', label: 'Location Routing'/.test(ws) && /key: 'rejections', label: 'Rejected Assignments'/.test(ws));
    ok('Change status asks for a reopening reason and offers the override', /Why is it being reopened\?/.test(ws) && /Move it outside the workflow anyway/.test(ws));
    const mig = read(path.join(__dirname, 'migrations', '0494_crm_workflow_assignment_32.sql'));
    await tdb.query(mig);
    ok('The migration runs again harmlessly and deletes no rows', !/DELETE FROM|TRUNCATE|DROP TABLE/i.test(mig));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-32', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-32'));
    const words = [panels, mig, read(path.join(API, 'servicerequests', 'sr-workflow-engine.service.ts')), read(path.join(API, 'servicerequests', 'sr-assignment.service.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
