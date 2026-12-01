#!/usr/bin/env node
/* =============================================================================
 * Build 41: IT Service Management (ITSM-01 to ITSM-07), and the Export Requests
 * reach (CRM Compliance Pack item 27, re-verified).
 *
 * A throwaway database, the API started on it, and stand-ins for Microsoft
 * Configuration Manager's AdminService and for Microsoft Graph (Entra and
 * Intune). Every /api/itsm and /api/me/it route is called here.
 *
 *  1. The source: migration rules, the menu, the role editor, My Workspace,
 *     the global search and the documents.
 *  2. Records: self service incidents, routing, priority, assignment, the
 *     service level clock, comments, moves, reopen, major incidents, links.
 *  3. Knowledge: suggestions, use as solution, reuse of a closed incident.
 *  4. The catalogue: questions, approvals by rule, acting cover, rejection,
 *     staged fulfilment, licences, and installation by hand, SCCM and Intune.
 *  5. Problems, changes, the CAB, the change calendar and releases.
 *  6. The CMDB: classes, lifecycle, relationships, impact, import, fixed assets.
 *  7. Service levels, auto close, warranty alerts, the dashboard and search.
 *  8. Settings: teams, categories, routing rules, triggers, statuses.
 *  9. Privacy: a requester sees only their own records and never an internal note.
 * 10. Export Requests from My Workspace, without the Reporting permissions.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr41';
const PORT = 5541, SCCM_PORT = 5542, MS_PORT = 5543;
const BASE = `http://127.0.0.1:${PORT}`;
const SCCM = `http://127.0.0.1:${SCCM_PORT}`;
const MS = `http://127.0.0.1:${MS_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr41-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

/* ---- 1. THE SOURCE ------------------------------------------------------- */
section('1. The source');
const mig = read('db/migrations/0503_itsm_41.sql');
ok('0503 drops no table or column and deletes nothing', !/\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i.test(mig));
ok('IT teams are rows of the one team register, kept apart by a domain', /ALTER TABLE property\.sr_action_group ADD COLUMN IF NOT EXISTS domain/.test(mig)
  && /ag\.domain = 'requests'/.test(read('apps/api/src/servicerequests/sr.service.ts')) && /g\.domain = 'requests'/.test(read('apps/api/src/servicerequests/survey.service.ts')));
ok('…and are given work by the same assignment rules (leave and acting cover skipped)', /this\.assignment\.eligibleMembers\(c, groupId, \[\], 'itsm\.edit'\)/.test(read('apps/api/src/itsm/itsm.service.ts')));
ok('Service levels use the council\'s business hours calendar', /property\.sla_due\(/.test(read('apps/api/src/itsm/itsm.service.ts')) && /sla_business_minutes_between/.test(read('apps/api/src/itsm/itsm.service.ts')));
ok('Breach reasons are the council\'s one list and one setting', /sr_breach_reason/.test(read('apps/api/src/itsm/itsm.service.ts')) && /breach_reason_mode/.test(read('apps/api/src/itsm/itsm.service.ts')));
ok('Catalogue questions are Form Builder forms, submitted by the Form Builder', /this\.lowcode\.submit\(council, item\.form_key/.test(read('apps/api/src/itsm/itsm.service.ts')));
ok('IT records are in the global search, for staff who can see them', /e === 'itsm_record' \? can\('itsm\.view'\)/.test(read('apps/api/src/search/search.service.ts')) && /'itsm_record'/.test(mig));
const app = read('apps/web/src/App.tsx');
ok('IT Service Management is on the menu, built from the workspace\'s own tab list', /\.\.\.ITSM_TABS\.map\(/.test(app) && /nav === 'itsm' && <ItsmWorkspace/.test(app));
ok('…and in the module table', /key: 'itsm', menu: 'IT Service Management'/.test(read('apps/web/src/Modules.ts')));
ok('The role editor offers IT Service Management and its own acts', /key: 'itsm', label: 'IT Service Management', extras: \[\['itsm\.change'/.test(read('apps/web/src/UserAdmin.tsx')));
const ss = read('apps/web/src/SelfServiceWorkspace.tsx');
ok('My Workspace has IT Help and My Export Requests', /key: 'it', label: 'IT Help'/.test(ss) && /key: 'exports', label: 'My Export Requests'/.test(ss) && /<ExportRequestsScreen embedded \/>/.test(ss));
ok('Catalogue answers go through the Form Builder\'s own form, submitted as part of the order', /onSubmit\?: \(data: Record<string, any>\) => Promise<void>/.test(read('apps/web/src/DynamicForm.tsx')) && /onSubmit=\{\(answers\) => send\(answers\)\}/.test(read('apps/web/src/ItsmSelfService.tsx')));
ok('The SCCM password or token is sealed like every other credential', /secrets\.seal\(this\.tenant, council, ITSM_SCCM_SECRET\(council\)/.test(read('apps/api/src/itsm/itsm-config.service.ts')) && /SECRET_SLOTS\.push/.test(read('apps/api/src/itsm/itsm-secret.ts')));
ok('Installation requests pass the outbound gate, as their own channel', /outboundGateFor\(council, 'itsm-provision'/.test(read('apps/api/src/itsm/itsm-provision.service.ts')) && /'itsm-provision':/.test(read('apps/api/src/common/outbound-guard.ts')));
const docs = ['MODULE-COVERAGE.md', 'WHATS-NEW.md', 'SYSTEM-STATUS.md', 'docs/manuals/itsm.md'].map((f) => { try { return read(f); } catch { return ''; } });
ok('MODULE-COVERAGE, WHATS-NEW and SYSTEM-STATUS describe IT Service Management, and it has a manual', docs.every((d) => /IT Service Management/.test(d)), docs.map((d, i) => (d ? '' : ['MODULE-COVERAGE', 'WHATS-NEW', 'SYSTEM-STATUS', 'manual'][i])).filter(Boolean).join(', '));
ok('…with no dashes in the manual', !/[–—]/.test(docs[3]));

/* ---- Stand-ins ----------------------------------------------------------- */
const sccmSeen = []; let sccmFail = 0; let sccmStatus = 1;
const sccm = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    const url = decodeURIComponent(rq.url);
    sccmSeen.push({ method: rq.method, url, auth: rq.headers.authorization, body });
    const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
    if (rq.headers.authorization !== 'Basic ' + Buffer.from('COUNCIL\\svc-lgerp:sccm-pass-41').toString('base64')) return send(401, {});
    if (sccmFail > 0) { sccmFail--; return send(500, { error: 'Stand-in refused' }); }
    if (/^\/AdminService\/wmi\/SMS_Site$/.test(url)) return send(200, { value: [{ SiteCode: 'CNL' }] });
    if (/^\/AdminService\/wmi\/SMS_R_System\?\$filter=Name eq 'LT-0042'$/.test(url)) return send(200, { value: [{ ResourceId: 16777301, Name: 'LT-0042' }] });
    if (/^\/AdminService\/wmi\/SMS_R_System/.test(url)) return send(200, { value: [] });
    if (rq.method === 'POST' && /^\/AdminService\/wmi\/SMS_Collection\('CNL00055'\)\/AdminService\.AddMembershipRule$/.test(url)) return send(200, { ReturnValue: 0 });
    if (/^\/AdminService\/wmi\/SMS_AppDeploymentAssetDetails/.test(url)) return send(200, { value: [{ MachineName: 'LT-0042', AppName: 'Visio', AppStatusType: sccmStatus }] });
    send(404, { error: 'No such stand-in route ' + url });
  });
});
const msSeen = [];
const ms = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    const url = decodeURIComponent(rq.url);
    msSeen.push({ method: rq.method, url, body });
    const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
    if (rq.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url)) return send(200, { access_token: 'graph-token-41', token_type: 'Bearer', expires_in: 3600 });
    if (/^\/v1\.0\/devices\?\$filter=deviceId eq 'entra-777'/.test(url)) return send(200, { value: [{ id: 'dirobj-777', displayName: 'LT-0077' }] });
    if (rq.method === 'POST' && /^\/v1\.0\/groups\/grp-project\/members\/\$ref$/.test(url)) { res.writeHead(204); return res.end(); }
    if (/^\/beta\/deviceAppManagement\/mobileApps\/app-project\/deviceStatuses$/.test(url)) return send(200, { value: [{ deviceId: 'entra-777', deviceName: 'LT-0077', installState: 'installed' }] });
    if (/^\/v1\.0\/deviceAppManagement\/mobileApps/.test(url)) return send(200, { value: [] });
    send(404, { error: { message: 'No such stand-in route ' + url } });
  });
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { sccm.close(); ms.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => sccm.listen(SCCM_PORT, '127.0.0.1', r));
  await new Promise((r) => ms.listen(MS_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };

  try {
    // People: gloria administers; mai becomes an IT agent; nadia is an ordinary officer whose line manager is helen; robert can act for helen.
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{itsm.view,itsm.edit}'::text[] WHERE code='report_author'`);
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{itsm.view,itsm.cab}'::text[] WHERE code='report_authoriser'`);
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    const gloria = await login('gloria'), mai = await login('mai'), nadia = await login('nadia'), helen = await login('helen'), robert = await login('robert');
    ok('Everybody signs in', [gloria, mai, nadia, helen, robert].every(Boolean));
    const uid = async (u) => val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
    const MAI = await uid('mai'), NADIA = await uid('nadia'), HELEN = await uid('helen'), ROBERT = await uid('robert'), GLORIA = await uid('gloria');

    /* ---- 2. RECORDS ---------------------------------------------------- */
    section('2. Records');
    let r = await api('GET', '/api/itsm/lookups', null, gloria);
    ok('The lists load: three IT teams, the categories and the statuses', r.status === 200 && r.body.teams.length === 3 && r.body.categories.length >= 8 && r.body.statuses.some((s) => s.recordType === 'change'), msg(r));
    const desk = r.body.teams.find((t) => /Service Desk/.test(t.name)), infra = r.body.teams.find((t) => /Infrastructure/.test(t.name));
    const catHardware = r.body.categories.find((c) => c.code === 'HARDWARE'), catNetwork = r.body.categories.find((c) => c.code === 'NETWORK');
    r = await api('GET', '/api/itsm/teams', null, gloria);
    ok('IT teams are listed on their own, not on the council\'s request team list', r.status === 200 && r.body.length === 3 && !(await api('GET', '/api/sr/action-groups', null, gloria)).body.some((g) => /Service Desk/.test(g.name)));
    r = await api('POST', `/api/itsm/teams/${desk.id}/members`, { members: [MAI], assignmentMethod: 'least_open', leaderUserId: GLORIA }, gloria);
    ok('A member, a leader and the method are set through the one team settings', r.status < 300 && r.body.members.some((m) => m.userId === MAI) && r.body.assignmentMethod === 'least_open', msg(r));
    r = await api('GET', `/api/itsm/teams/${desk.id}`, null, gloria);
    ok('…and read back', r.status === 200 && r.body.leaderUserId === GLORIA);
    r = await api('POST', `/api/itsm/teams/${desk.id}/members`, { members: [] }, mai);
    ok('Only an IT administrator changes a team', r.status === 403);
    const newTeam = await api('POST', '/api/itsm/teams', { name: 'Field IT' }, gloria);
    ok('An IT administrator adds a team', newTeam.status < 300 && newTeam.body.name === 'Field IT', msg(newTeam));
    r = await api('DELETE', `/api/itsm/teams/${newTeam.body.id}`, null, gloria);
    ok('…and removes one with no open work', r.status < 300);

    r = await api('POST', '/api/me/it/incidents', { title: 'Outlook keeps crashing', description: 'Since this morning Outlook closes when I open the calendar.', impact: 3, urgency: 1, categoryId: catHardware.id }, nadia);
    ok('An ordinary officer logs an incident from My Workspace', r.status < 300 && /^INC-\d{5}$/.test(r.body.reference), msg(r));
    const inc1 = r.body;
    ok('…its priority comes from the matrix (low impact, high urgency: P3)', inc1.priority === 3);
    ok('…it went to the category\'s team and was given to the member with the fewest open', inc1.groupId === desk.id && inc1.assigneeUserId === MAI, `${inc1.group} ${inc1.assignee}`);
    ok('…with response and resolution targets from the service level policy', !!inc1.responseDue && !!inc1.resolutionDue);
    ok('…and it is marked as logged by self service', (await val(`SELECT channel FROM property.itsm_record WHERE id=$1`, [inc1.id])) === 'self_service');
    r = await api('POST', '/api/me/it/incidents', { title: 'x', recordType: 'change' }, nadia);
    ok('A requester cannot raise a change from My Workspace', r.status < 300 && r.body.recordType === 'incident');
    const incX = r.body;
    r = await api('GET', '/api/itsm/records', null, nadia);
    ok('A requester cannot read the IT team\'s lists', r.status === 403);
    r = await api('GET', '/api/me/it/records', null, nadia);
    ok('…but sees their own', r.status === 200 && r.body.some((x) => x.id === inc1.id));

    r = await api('POST', `/api/itsm/records/${inc1.id}/comments`, { body: 'Checked the event log. Calendar add-in suspected.', isInternal: true, mentions: [GLORIA] }, mai);
    ok('An agent writes an internal note and mentions a colleague', r.status < 300 && r.body.comments.some((c) => c.isInternal));
    ok('…and the colleague is told', (await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_kind='itsm_record' AND link_id=$2`, [GLORIA, inc1.id])) >= 1);
    r = await api('POST', `/api/itsm/records/${inc1.id}/comments`, { body: 'x', isInternal: true, mentions: [NADIA] }, mai);
    ok('Only staff who can see IT records can be mentioned', r.status === 400);
    r = await api('POST', `/api/itsm/records/${inc1.id}/comments`, { body: 'Could you restart Outlook in safe mode and tell me what happens?', isInternal: false }, mai);
    ok('An agent replies to the requester', r.status < 300);
    r = await api('GET', `/api/me/it/records/${inc1.id}`, null, nadia);
    ok('The requester sees the reply and never the internal note', r.status === 200 && r.body.comments.length === 1 && r.body.comments.every((c) => !c.isInternal), JSON.stringify(r.body.comments));
    ok('…and the first public reply counted as the response', !!(await val(`SELECT responded_at FROM property.itsm_record WHERE id=$1`, [inc1.id])));

    r = await api('POST', `/api/itsm/records/${inc1.id}/status`, { status: 'closed' }, mai);
    ok('A move the workflow does not allow is refused, saying which moves are allowed', r.status === 400 && /can move to/.test(msg(r)), msg(r));
    r = await api('POST', `/api/itsm/records/${inc1.id}/status`, { status: 'awaiting_user', note: 'Waiting for safe mode result' }, mai);
    ok('Awaiting the user pauses the clock', r.status < 300 && !!(await val(`SELECT paused_at FROM property.itsm_record WHERE id=$1`, [inc1.id])), msg(r));
    await tdb.query(`UPDATE property.itsm_record SET paused_at = now() - interval '5 days' WHERE id=$1`, [inc1.id]);
    const dueBefore = await val(`SELECT resolution_due FROM property.itsm_record WHERE id=$1`, [inc1.id]);
    r = await api('POST', `/api/me/it/records/${inc1.id}/comments`, { body: 'In safe mode it works.' }, nadia);
    ok('The requester replies and the record goes back to work', r.status < 300 && (await val(`SELECT status_code FROM property.itsm_record WHERE id=$1`, [inc1.id])) === 'in_progress', msg(r));
    const dueAfter = await val(`SELECT resolution_due FROM property.itsm_record WHERE id=$1`, [inc1.id]);
    ok('…and the resolution target moved on by the time it was paused', new Date(dueAfter) > new Date(dueBefore), `${dueBefore} to ${dueAfter}`);
    r = await api('POST', `/api/itsm/records/${inc1.id}/status`, { status: 'resolved' }, mai);
    ok('Resolving needs the resolution written', r.status === 400 && /resolved/.test(msg(r)));
    r = await api('POST', `/api/itsm/records/${inc1.id}/status`, { status: 'resolved', resolutionNotes: 'Removed the faulty calendar add-in.' }, mai);
    ok('Resolved, with notes', r.status < 300 && r.body.statusLabel === 'Resolved', msg(r));
    ok('…and the requester is told', (await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_id=$2`, [NADIA, inc1.id])) >= 1);
    r = await api('POST', `/api/itsm/records/${inc1.id}/reopen`, { reason: 'Back again' }, mai);
    ok('Reopening needs its own permission', r.status === 403);
    r = await api('POST', `/api/itsm/records/${inc1.id}/reopen`, {}, gloria);
    ok('…and a reason', r.status === 400);
    r = await api('POST', `/api/itsm/records/${inc1.id}/reopen`, { reason: 'Crashing again after the update' }, gloria);
    ok('Reopened, and the reopen counted', r.status < 300 && r.body.reopenCount === 1 && r.body.status === 'in_progress', msg(r));
    r = await api('POST', `/api/itsm/records/${inc1.id}/status`, { status: 'closed', override: true }, gloria);
    ok('An administrator can move outside the allowed moves only with a reason', r.status === 400 && /why/i.test(msg(r)));
    r = await api('POST', `/api/itsm/records/${incX.id}/status`, { status: 'closed', override: true, overrideReason: 'Logged by mistake', resolutionNotes: 'Logged by mistake' }, gloria);
    ok('…and with one it moves, and the history says so', r.status < 300 && r.body.history.some((h) => /outside the allowed moves/.test(h.note)), msg(r));
    r = await api('POST', `/api/itsm/records/${inc1.id}`, { priority: 1 }, mai);
    ok('Setting the priority by hand needs a reason', r.status === 400);
    r = await api('POST', `/api/itsm/records/${inc1.id}`, { priority: 2, priorityReason: 'Affects the Mayor\'s office' }, mai);
    ok('…and moves the targets', r.status < 300 && r.body.priority === 2);
    r = await api('POST', `/api/itsm/records/${inc1.id}/assign`, { groupId: infra.id }, mai);
    ok('Reassigning to another team clears the person', r.status < 300 && r.body.groupId === infra.id && !r.body.assigneeUserId, msg(r));
    r = await api('POST', `/api/itsm/records/${inc1.id}/assign`, { groupId: desk.id, assigneeUserId: MAI }, gloria);
    ok('…and an agent is named by hand', r.status < 300 && r.body.assigneeUserId === MAI);
    r = await api('POST', `/api/itsm/records/${inc1.id}/time`, { minutes: 45, note: 'Diagnosis' }, mai);
    ok('Time is recorded against the record', r.status < 300 && r.body.effortMinutes === 45);
    r = await api('POST', `/api/itsm/records/${inc1.id}/tasks`, { title: 'Check the add-in on other machines' }, mai);
    ok('A task is added', r.status < 300 && r.body.tasks.length === 1);
    r = await api('POST', `/api/itsm/records/${inc1.id}/tasks/${r.body.tasks[0].id}`, { status: 'done' }, mai);
    ok('…and done', r.status < 300 && r.body.tasks[0].status === 'done');
    r = await api('POST', `/api/itsm/records/${inc1.id}/watch`, { on: true }, gloria);
    ok('A colleague watches the record', r.status < 300 && r.body.watchers.some((w) => w.userId === GLORIA));

    // Major incident
    const major = (await api('POST', '/api/itsm/records', { recordType: 'incident', title: 'Email is down for everybody', impact: 1, urgency: 1, isMajor: true }, mai)).body;
    ok('A major incident is raised at P1', major.priority === 1 && major.isMajor);
    const child = (await api('POST', '/api/me/it/incidents', { title: 'Cannot send email', impact: 3, urgency: 2 }, nadia)).body;
    r = await api('POST', `/api/itsm/records/${child.id}`, { parentId: major.id }, mai);
    ok('A requester\'s incident is linked to it', r.status < 300 && r.body.parentId === major.id);
    r = await api('POST', `/api/itsm/records/${major.id}/status`, { status: 'resolved', resolutionNotes: 'Mail relay certificate renewed.' }, mai);
    ok('Resolving the major incident resolves the linked ones', r.status < 300 && (await val(`SELECT status_code FROM property.itsm_record WHERE id=$1`, [child.id])) === 'resolved', msg(r));
    r = await api('GET', `/api/me/it/records/${child.id}`, null, nadia);
    ok('…and each requester is told under their own reference', r.body.resolutionNotes.includes(major.reference) && (await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_id=$2 AND title LIKE '%resolved%'`, [NADIA, child.id])) >= 1);

    // Links
    const prob = (await api('POST', '/api/itsm/records', { recordType: 'problem', title: 'Calendar add-in crashes Outlook', workaround: 'Disable the add-in' }, mai)).body;
    ok('A problem is raised', /^PRB-/.test(prob.reference));
    r = await api('POST', `/api/itsm/records/${inc1.id}/links`, { otherId: prob.id, relationship: 'caused_by' }, mai);
    ok('An incident is linked to the problem that caused it', r.status < 300 && r.body.links.some((l) => l.otherId === prob.id && l.label === 'Caused by problem'));
    r = await api('POST', `/api/itsm/records/${prob.id}/links`, { otherId: inc1.id, relationship: 'caused_by' }, mai);
    ok('…a link that makes no sense the other way round is refused', r.status === 400);
    const linkId = (await api('GET', `/api/itsm/records/${prob.id}`, null, mai)).body.links[0].id;
    ok('…the problem shows it from its side', !!linkId);
    r = await api('POST', `/api/itsm/records/${prob.id}/links/${linkId}/remove`, {}, mai);
    ok('Removing a link needs a reason', r.status === 400);
    r = await api('POST', `/api/itsm/records/${prob.id}/links/${linkId}/remove`, { reason: 'Linked in error' }, mai);
    ok('…and is kept in the history', r.status < 300 && r.body.links.length === 0 && r.body.history.some((h) => /Link removed/.test(h.note)));
    await api('POST', `/api/itsm/records/${prob.id}/status`, { status: 'investigating' }, mai);
    r = await api('POST', `/api/itsm/records/${prob.id}/status`, { status: 'known_error' }, mai);
    ok('A problem can be a known error, with its workaround', r.status < 300 && r.body.knownError === true, msg(r));

    /* ---- 3. KNOWLEDGE -------------------------------------------------- */
    section('3. Knowledge');
    const kbCat = await val(`SELECT id FROM property.kb_category WHERE is_it LIMIT 1`);
    const art = await val(`INSERT INTO property.kb_article (title, summary, external_body, status, category_id, article_type, article_number)
                             VALUES ('Outlook crashes when opening the calendar', 'Disable the calendar add-in, then restart Outlook.', '<p>Open File, Options, Add-ins.</p>', 'published', $1, 'solution', 'KB-IT-1') RETURNING id`, [kbCat]);
    r = await api('GET', '/api/me/it/suggest?q=' + encodeURIComponent('outlook crashing calendar'), null, nadia);
    ok('While a requester types, published IT articles are suggested', r.status === 200 && r.body.some((a) => a.id === art), msg(r));
    r = await api('GET', '/api/itsm/knowledge/suggest?q=' + encodeURIComponent('outlook calendar'), null, mai);
    ok('…and to the agent on the record', r.status === 200 && r.body.some((a) => a.id === art));
    r = await api('POST', `/api/itsm/records/${inc1.id}/knowledge`, { articleId: art, asSolution: true }, mai);
    ok('An article is used as the solution, and its reuse counted', r.status < 300 && r.body.knowledge.some((k) => k.usedAsSolution) && (await val(`SELECT reuse_count FROM property.kb_article WHERE id=$1`, [art])) === 1, msg(r));
    const inc2 = (await api('POST', '/api/itsm/records', { recordType: 'incident', title: 'Outlook crash on reception PC', impact: 3, urgency: 3 }, mai)).body;
    r = await api('POST', `/api/itsm/records/${inc2.id}/reuse`, { sourceId: child.id }, mai);
    ok('A resolved incident\'s solution is reused', r.status < 300 && r.body.resolutionNotes.includes('Solution from'), msg(r));
    r = await api('GET', `/api/itsm/records/${child.id}/reuse-count`, null, mai);
    ok('…and the reuse is counted against it', r.status === 200 && r.body.count === 1);
    r = await api('POST', `/api/itsm/records/${inc2.id}/reuse`, { sourceId: inc2.id }, mai);
    ok('Only a resolved record can be reused', r.status === 400);

    /* ---- 4. CATALOGUE -------------------------------------------------- */
    section('4. The catalogue');
    r = await api('GET', '/api/me/it/catalogue', null, nadia);
    ok('Every officer sees the catalogue', r.status === 200 && r.body.items.length >= 3 && r.body.services.length >= 3, msg(r));
    const items = Object.fromEntries(r.body.items.map((i) => [i.code, i]));
    // A Form Builder form for the laptop item.
    const screenId = await val(`INSERT INTO meta.screen (key, name, screen_type, is_active) VALUES ('it_laptop_q', 'Laptop questions', 'form', true) RETURNING id`).catch(() => null);
    let formOk = false;
    if (screenId) {
      const layout = { type: 'screen', children: [{ type: 'checkbox', key: 'docking', label: 'Do you need a docking station?' }, { type: 'text', key: 'reason', label: 'Why', required: true }] };
      await tdb.query(`INSERT INTO meta.screen_version (screen_id, version, layout, rules, state) VALUES ($1, 1, $2::jsonb, '[]'::jsonb, 'published')`, [screenId, JSON.stringify(layout)]).then(() => { formOk = true; }).catch(() => undefined);
    }
    if (formOk) await api('POST', '/api/itsm/config/items', { id: items.NEW_LAPTOP.id, formKey: 'it_laptop_q' }, gloria);
    r = await api('GET', `/api/me/it/catalogue/${items.NEW_LAPTOP.id}/form`, null, nadia);
    ok('An item\'s questions are read without the Forms permission', r.status === 200 && (!formOk || (r.body && r.body.key === 'it_laptop_q')), msg(r));
    r = await api('POST', '/api/me/it/orders', { itemId: items.NEW_LAPTOP.id, note: 'Mine is five years old', answers: { docking: true, reason: 'Battery fails' } }, nadia);
    ok('A laptop is ordered', r.status < 300 && /^REQ-/.test(r.body.reference), msg(r));
    const ord = r.body;
    ok('…its answers are stored by the Form Builder', !formOk || !!(await val(`SELECT form_submission_id FROM property.itsm_record WHERE id=$1`, [ord.id])));
    ok('…it waits for the line manager, worked out from the organisation chart', ord.status === 'awaiting_approval' && ord.approvals.length === 1 && ord.approvals[0].approverUserId === HELEN && ord.approvals[0].status === 'pending', JSON.stringify(ord.approvals));
    r = await api('GET', '/api/me/it/approvals', null, helen);
    ok('The approval is in the line manager\'s My Workspace', r.status === 200 && r.body.some((a) => a.recordId === ord.id));
    r = await api('GET', `/api/me/it/records/${ord.id}`, null, helen);
    ok('…who can open the request they are asked to approve', r.status === 200 && r.body.id === ord.id);
    r = await api('GET', `/api/me/it/records/${inc1.id}`, null, helen);
    ok('…and nobody else\'s', r.status === 404);
    // Acting cover: robert acts for helen today.
    const robEmp = await val(`SELECT id FROM property.employee WHERE app_user_id=$1`, [ROBERT]);
    await tdb.query(`UPDATE property.employee SET acting_employee_id=$1, acting_from=current_date, acting_to=current_date + 7 WHERE app_user_id=$2`, [robEmp, HELEN]);
    r = await api('GET', '/api/me/it/approvals', null, robert);
    ok('While helen is away, the approval is offered to the colleague acting for her', r.status === 200 && r.body.some((a) => a.recordId === ord.id && a.actingFor === true));
    r = await api('POST', `/api/me/it/approvals/${ord.approvals[0].id}`, { decision: 'approved' }, mai);
    ok('Nobody else can decide it', r.status === 403);
    r = await api('POST', `/api/me/it/approvals/${ord.approvals[0].id}`, { decision: 'approved' }, robert);
    ok('The acting colleague approves', r.status < 300 && r.body.approvalState === 'approved', msg(r));
    let full = (await api('GET', `/api/itsm/records/${ord.id}`, null, mai)).body;
    ok('…the history says he approved acting for helen', full.history.some((h) => /acting for/.test(h.note)));
    ok('…and fulfilment starts: stage 1 open, later stages waiting', full.status === 'assigned' && full.tasks.filter((t) => t.stage === 1).every((t) => t.status === 'open') && full.tasks.filter((t) => t.stage > 1).every((t) => t.status === 'waiting'), JSON.stringify(full.tasks.map((t) => [t.stage, t.status])));
    r = await api('POST', `/api/itsm/records/${ord.id}/tasks/${full.tasks.find((t) => t.stage === 2).id}`, { status: 'done' }, mai);
    ok('A waiting task cannot be done before the stage before it', r.status === 400);
    for (const st of [1, 2, 3]) {
      full = (await api('GET', `/api/itsm/records/${ord.id}`, null, mai)).body;
      for (const t of full.tasks.filter((x) => x.stage === st)) await api('POST', `/api/itsm/records/${ord.id}/tasks/${t.id}`, { status: 'done' }, mai);
      if (st === 1) { const after = (await api('GET', `/api/itsm/records/${ord.id}`, null, mai)).body; ok('Stage 2 opens when stage 1 is done, its two tasks side by side', after.tasks.filter((t) => t.stage === 2).every((t) => t.status === 'open')); }
    }
    full = (await api('GET', `/api/itsm/records/${ord.id}`, null, mai)).body;
    ok('When every task is done the request is fulfilled', full.status === 'fulfilled', full.status);
    await tdb.query(`UPDATE property.employee SET acting_employee_id=NULL, acting_from=NULL, acting_to=NULL WHERE app_user_id=$1`, [HELEN]);

    r = await api('POST', '/api/me/it/orders', { itemId: items.SYSTEM_ACCESS.id, note: 'Need the planning share' }, nadia);
    const acc = r.body;
    r = await api('POST', `/api/me/it/approvals/${acc.approvals[0].id}`, { decision: 'rejected' }, helen);
    ok('Rejecting needs a reason', r.status === 400);
    r = await api('POST', `/api/me/it/approvals/${acc.approvals[0].id}`, { decision: 'rejected', note: 'Use the team share instead' }, helen);
    ok('Rejected, with the reason', r.status < 300 && r.body.approvalState === 'rejected' && (await val(`SELECT status_code FROM property.itsm_record WHERE id=$1`, [acc.id])) === 'rejected', msg(r));
    const acc2 = (await api('POST', '/api/me/it/orders', { itemId: items.SYSTEM_ACCESS.id }, nadia)).body;
    r = await api('POST', `/api/me/it/records/${acc2.id}/cancel`, { reason: 'No longer needed' }, nadia);
    ok('A requester cancels their own order before work starts', r.status < 300 && r.body.status === 'cancelled', msg(r));
    r = await api('POST', `/api/me/it/records/${ord.id}/cancel`, {}, nadia);
    ok('…but not one that is finished', r.status === 400);

    // Software: a laptop for nadia, a licence with one seat, Visio with SCCM details.
    const laptopCls = (await api('GET', '/api/itsm/lookups', null, gloria)).body.classes.find((c) => c.code === 'LAPTOP');
    const licCls = (await api('GET', '/api/itsm/lookups', null, gloria)).body.classes.find((c) => c.code === 'LICENCE');
    r = await api('POST', '/api/itsm/cmdb', { name: 'Nadia laptop', classId: laptopCls.id, serialNumber: 'SN-0042', deviceName: 'LT-0042', assignedUserId: NADIA, status: 'deployed', warrantyExpires: new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10) }, gloria);
    ok('An IT asset manager adds a laptop for the officer', r.status < 300 && /^CI-/.test(r.body.ci_number), msg(r));
    const lt = r.body;
    await api('POST', `/api/itsm/cmdb/${lt.id}/status`, { status: 'deployed' }, gloria);
    const lic = (await api('POST', '/api/itsm/cmdb', { name: 'Visio licences', classId: licCls.id, licenceEntitlements: 1, ownerUserId: ROBERT }, gloria)).body;
    r = await api('POST', '/api/itsm/config/software', { code: 'VISIO', name: 'Visio', publisher: 'Microsoft', licenceCiId: lic.id, ownerUserId: ROBERT, sccmCollectionId: 'CNL00055', sccmAppName: 'Visio' }, gloria);
    ok('A software title is added with its licence and SCCM collection', r.status < 300, msg(r));
    const visio = r.body.id;
    r = await api('GET', '/api/me/it/devices', null, nadia);
    ok('The officer sees their own devices to choose from', r.status === 200 && r.body.some((d) => d.id === lt.id));
    r = await api('POST', '/api/me/it/orders', { itemId: items.SOFTWARE_REQUEST.id, softwareId: visio }, nadia);
    ok('Software needs one of the officer\'s own devices', r.status === 400);
    r = await api('POST', '/api/me/it/orders', { itemId: items.SOFTWARE_REQUEST.id, softwareId: visio, deviceCiId: lt.id }, nadia);
    ok('Visio is ordered for the laptop', r.status < 300, msg(r));
    const sw1 = r.body;
    ok('…two approval steps: the line manager, then the licence owner', sw1.approvals.length === 2 && sw1.approvals[0].approverUserId === HELEN && sw1.approvals[0].status === 'pending' && sw1.approvals[1].approverUserId === ROBERT && sw1.approvals[1].status === 'waiting', JSON.stringify(sw1.approvals.map((a) => [a.step, a.status])));
    await api('POST', `/api/me/it/approvals/${sw1.approvals[0].id}`, { decision: 'approved' }, helen);
    r = await api('GET', '/api/me/it/approvals', null, robert);
    ok('…the licence owner is asked once the first step is approved', r.body.some((a) => a.recordId === sw1.id));
    r = await api('POST', `/api/me/it/approvals/${sw1.approvals[1].id}`, { decision: 'approved' }, robert);
    full = (await api('GET', `/api/itsm/records/${sw1.id}`, null, gloria)).body;
    ok('With installation by hand, IT is given a task to install it', full.provisioning[0].status === 'manual' && full.tasks.some((t) => /Install the software/.test(t.title)), JSON.stringify(full.provisioning));
    r = await api('GET', '/api/me/it/catalogue', null, nadia);
    ok('The one licence now shows as in use', r.body.software.find((s) => s.id === visio).available === 0);
    r = await api('POST', '/api/me/it/orders', { itemId: items.SOFTWARE_REQUEST.id, softwareId: visio, deviceCiId: lt.id }, nadia);
    ok('A second order is refused while no licence is free', r.status === 400 && /licences/.test(msg(r)), msg(r));

    // SCCM
    r = await api('POST', '/api/itsm/settings', { provisioningMode: 'sccm', sccmBaseUrl: SCCM, sccmAuth: 'basic', sccmUsername: 'COUNCIL\\svc-lgerp', sccmSecret: 'sccm-pass-41' }, gloria);
    ok('An administrator switches installation to SCCM', r.status < 300 && r.body.provisioningMode === 'sccm' && r.body.sccmSecretSet === true && !('sccmSecret' in r.body), msg(r));
    ok('…and the password is stored sealed, not as typed', (await val(`SELECT sccm_secret FROM property.itsm_settings WHERE id=1`)) !== 'sccm-pass-41');
    r = await api('POST', '/api/itsm/settings', { provisioningMode: 'sccm' }, mai);
    ok('Only an administrator changes the IT settings', r.status === 403);
    r = await api('POST', '/api/itsm/provisioning/test', {}, gloria);
    ok('Test the connection reaches the SMS Provider', r.status < 300 && r.body.ok === true && /CNL/.test(r.body.message), msg(r));
    const prov1 = full.provisioning[0].id;
    sccmFail = 1;
    r = await api('POST', `/api/itsm/provisioning/${prov1}/retry`, {}, mai);
    ok('A failure is retried later rather than lost', r.status < 300 && (await val(`SELECT attempts FROM property.itsm_provision WHERE id=$1`, [prov1])) === 1 && !!(await val(`SELECT next_try_at FROM property.itsm_provision WHERE id=$1`, [prov1])), msg(r));
    await tdb.query(`UPDATE property.itsm_provision SET next_try_at = now() - interval '1 minute' WHERE id=$1`, [prov1]);
    r = await api('POST', '/api/itsm/provisioning/run', {}, gloria);
    ok('The device is added to the software\'s collection in SCCM', sccmSeen.some((x) => x.method === 'POST' && /AddMembershipRule/.test(x.url) && x.body?.collectionRule?.ResourceID === 16777301), JSON.stringify(r.body));
    await tdb.query(`UPDATE property.itsm_provision SET next_try_at = now() - interval '1 minute' WHERE id=$1`, [prov1]);
    r = await api('POST', '/api/itsm/provisioning/run', {}, gloria);
    ok('…and SCCM\'s status is followed until it reports installed', (await val(`SELECT status FROM property.itsm_provision WHERE id=$1`, [prov1])) === 'installed', JSON.stringify(r.body) + ' ' + (await val(`SELECT status || ' ' || COALESCE(last_error,'') FROM property.itsm_provision WHERE id=$1`, [prov1])) + ' ' + JSON.stringify(sccmSeen.slice(-2)));
    ok('…recorded in the CMDB against the licence', (await val(`SELECT count(*)::int FROM property.itsm_ci_relation WHERE from_ci_id=$1 AND to_ci_id=$2 AND kind='installed_on'`, [lic.id, lt.id])) === 1);
    r = await api('GET', '/api/itsm/provisioning', null, mai);
    ok('The installations screen lists it', r.status === 200 && r.body.some((p) => p.id === prov1 && p.status === 'installed'));

    // Intune
    await api('PATCH', '/api/email/settings', { provider: 'graph', tenantId: 'council-tenant', clientId: 'lgerp-app', clientSecret: 'graph-secret-41', senderUpn: 'it@council.onmicrosoft.com', graphLoginBase: MS, graphApiBase: `${MS}/v1.0` }, gloria);
    await api('POST', '/api/itsm/settings', { provisioningMode: 'intune' }, gloria);
    const lt2 = (await api('POST', '/api/itsm/cmdb', { name: 'Nadia second laptop', classId: laptopCls.id, serialNumber: 'SN-0077', deviceName: 'LT-0077', entraDeviceId: 'entra-777', assignedUserId: NADIA, status: 'deployed' }, gloria)).body;
    const proj = (await api('POST', '/api/itsm/config/software', { code: 'PROJECT', name: 'Project', intuneAppId: 'app-project', intuneGroupId: 'grp-project', ownerUserId: ROBERT }, gloria)).body.id;
    const sw2 = (await api('POST', '/api/me/it/orders', { itemId: items.SOFTWARE_REQUEST.id, softwareId: proj, deviceCiId: lt2.id }, nadia)).body;
    for (const a of sw2.approvals) await api('POST', `/api/me/it/approvals/${a.id}`, { decision: 'approved' }, a.approverUserId === HELEN ? helen : robert);
    const prov2 = await val(`SELECT id FROM property.itsm_provision WHERE record_id=$1`, [sw2.id]);
    ok('With Intune on, the approved order is queued for Intune', (await val(`SELECT target FROM property.itsm_provision WHERE id=$1`, [prov2])) === 'intune');
    await api('POST', '/api/itsm/provisioning/run', {}, gloria);
    ok('The device is found in Entra and added to the app\'s group', msSeen.some((x) => x.method === 'POST' && /\/groups\/grp-project\/members\/\$ref/.test(x.url) && /dirobj-777/.test(x.body?.['@odata.id'] || '')));
    await tdb.query(`UPDATE property.itsm_provision SET next_try_at = now() - interval '1 minute' WHERE id=$1`, [prov2]);
    await api('POST', '/api/itsm/provisioning/run', {}, gloria);
    ok('…and Intune\'s install status (Graph beta) reports it installed', (await val(`SELECT status FROM property.itsm_provision WHERE id=$1`, [prov2])) === 'installed' && msSeen.some((x) => /^\/beta\/deviceAppManagement/.test(x.url)));
    await api('POST', '/api/itsm/settings', { provisioningMode: 'manual' }, gloria);

    /* ---- 5. CHANGES ---------------------------------------------------- */
    section('5. Problems, changes and releases');
    r = await api('POST', '/api/itsm/records', { recordType: 'change', title: 'Patch the mail relay' }, mai);
    ok('Raising a change needs the change manager permission', r.status === 403);
    const chg = (await api('POST', '/api/itsm/records', { recordType: 'change', title: 'Patch the mail relay', changeType: 'normal', risk: 'medium', backoutPlan: 'Restore the snapshot' }, gloria)).body;
    ok('A change is raised in draft', /^CHG-/.test(chg.reference) && chg.status === 'draft');
    await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'assessment' }, gloria);
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'approved' }, gloria);
    ok('A normal change is not approved without the CAB', r.status === 400 && /CAB/.test(msg(r)), msg(r));
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'cab' }, gloria);
    full = (await api('GET', `/api/itsm/records/${chg.id}`, null, gloria)).body;
    ok('Sending it to the CAB asks every CAB member', r.status < 300 && full.approvals.some((a) => a.rule === 'cab' && a.status === 'pending'), msg(r));
    ok('…but not the change manager who raised it', !full.approvals.some((a) => a.approverUserId === GLORIA));
    r = await api('GET', '/api/itsm/approvals/mine', null, helen);
    ok('…in their approvals', r.status === 200 && r.body.some((a) => a.recordId === chg.id));
    const cabRow = full.approvals.find((x) => x.status === 'pending' && x.approverUserId === HELEN);
    r = await api('POST', `/api/itsm/approvals/${cabRow.id}`, { decision: 'approved' }, mai);
    ok('Nobody but the CAB member decides their CAB approval', r.status === 403);
    r = await api('POST', `/api/itsm/approvals/${cabRow.id}`, { decision: 'approved' }, helen);
    ok('…and a CAB member without the IT edit permission decides from My Workspace instead', r.status === 403);
    for (const a of full.approvals.filter((x) => x.status === 'pending' && x.approverUserId === HELEN)) r = await api('POST', `/api/me/it/approvals/${a.id}`, { decision: 'approved' }, helen);
    full = (await api('GET', `/api/itsm/records/${chg.id}`, null, gloria)).body;
    ok('When the CAB approves, the change is approved', full.status === 'approved', `${full.status} ${JSON.stringify(full.approvals.map((a) => a.status))}`);
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'scheduled' }, gloria);
    ok('A change is not scheduled without a window', r.status === 400 && /window/.test(msg(r)));
    const ws = new Date(Date.now() + 3 * 864e5); ws.setUTCHours(10, 0, 0, 0); const we = new Date(ws.getTime() + 2 * 3600e3);
    await api('POST', `/api/itsm/records/${chg.id}`, { windowStart: ws.toISOString(), windowEnd: we.toISOString() }, gloria);
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'scheduled' }, gloria);
    ok('…and is with one', r.status < 300 && r.body.status === 'scheduled', msg(r));
    const chg2 = (await api('POST', '/api/itsm/records', { recordType: 'change', title: 'Firewall rule update', changeType: 'standard', windowStart: new Date(ws.getTime() + 3600e3).toISOString(), windowEnd: new Date(we.getTime() + 3600e3).toISOString() }, gloria)).body;
    r = await api('GET', `/api/itsm/change-clashes?start=${encodeURIComponent(new Date(ws.getTime() + 1800e3).toISOString())}&end=${encodeURIComponent(we.toISOString())}`, null, gloria);
    ok('A proposed window that overlaps another change is flagged before saving', r.status === 200 && r.body.some((x) => x.id === chg.id) && r.body.some((x) => x.id === chg2.id));
    r = await api('GET', '/api/itsm/change-calendar', null, mai);
    ok('The change calendar shows both, each flagged as clashing', r.status === 200 && r.body.changes.find((c) => c.id === chg.id)?.clashes.some((x) => x.id === chg2.id));
    r = await api('POST', `/api/itsm/records/${chg2.id}/status`, { status: 'cab' }, gloria);
    ok('A standard change does not go to the CAB', r.status === 400);
    await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'implementing' }, gloria);
    await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'review' }, gloria);
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'closed' }, gloria);
    ok('A change is not closed without the review outcome', r.status === 400 && /review/.test(msg(r)));
    await api('POST', `/api/itsm/records/${chg.id}`, { pirOutcome: 'successful', pirNotes: 'Patched with no outage' }, gloria);
    r = await api('POST', `/api/itsm/records/${chg.id}/status`, { status: 'closed' }, gloria);
    ok('…and is with it', r.status < 300 && r.body.status === 'closed', msg(r));
    const rel = (await api('POST', '/api/itsm/records', { recordType: 'release', title: 'November maintenance release', plannedStart: ws.toISOString().slice(0, 10) }, gloria)).body;
    r = await api('POST', `/api/itsm/records/${chg.id}/links`, { otherId: rel.id, relationship: 'released_in' }, gloria);
    ok('A change is included in a release', r.status < 300 && r.body.releaseId === rel.id, msg(r));
    r = await api('POST', `/api/itsm/records/${inc1.id}/links`, { otherId: chg.id, relationship: 'fixed_by' }, mai);
    ok('An incident is linked to the change that fixed it', r.status < 300);

    /* ---- 6. CMDB ------------------------------------------------------- */
    section('6. The CMDB');
    const lk = (await api('GET', '/api/itsm/lookups', null, gloria)).body;
    const cls = (code) => lk.classes.find((c) => c.code === code).id;
    const srv = (await api('POST', '/api/itsm/cmdb', { name: 'Mail server', classId: cls('SERVER'), serialNumber: 'SRV-1', criticality: 'critical' }, gloria)).body;
    const appCi = (await api('POST', '/api/itsm/cmdb', { name: 'Exchange', classId: cls('APP') }, gloria)).body;
    const svcCi = (await api('POST', '/api/itsm/cmdb', { name: 'Email service', classId: cls('SERVICE') }, gloria)).body;
    r = await api('POST', '/api/itsm/cmdb', { name: 'x', classId: cls('LAPTOP') }, mai);
    ok('Only an IT asset manager changes the CMDB', r.status === 403);
    r = await api('POST', '/api/itsm/cmdb', { name: 'Dup', classId: cls('LAPTOP'), serialNumber: 'sn-0042' }, gloria);
    ok('A serial number is unique, whatever its case', r.status === 400 && /serial/.test(msg(r)));
    r = await api('POST', `/api/itsm/cmdb/${appCi.id}/relations`, { kind: 'runs_on', otherId: srv.id }, gloria);
    ok('Exchange runs on the mail server', r.status < 300 && r.body.relations.some((x) => x.otherId === srv.id && x.label === 'Runs on'));
    await api('POST', `/api/itsm/cmdb/${svcCi.id}/relations`, { kind: 'depends_on', otherId: appCi.id }, gloria);
    r = await api('POST', `/api/itsm/cmdb/${srv.id}/relations`, { kind: 'depends_on', otherId: svcCi.id }, gloria);
    ok('A dependency that loops back is refused', r.status === 400 && /loop/.test(msg(r)));
    await api('POST', '/api/itsm/config/services', { id: lk.services.find((s) => s.name).id, ciId: svcCi.id }, gloria);
    r = await api('GET', `/api/itsm/cmdb/${srv.id}/graph`, null, mai);
    ok('The dependency map shows the server, Exchange and the service', r.status === 200 && r.body.nodes.length >= 3 && r.body.edges.length >= 2);
    r = await api('GET', `/api/itsm/cmdb/${srv.id}/impact`, null, mai);
    ok('If the server fails: Exchange and the email service are affected, and the catalogue service built on it', r.status === 200 && r.body.affected.some((a) => a.id === appCi.id) && r.body.affected.some((a) => a.id === svcCi.id) && r.body.services.length === 1, JSON.stringify(r.body).slice(0, 300));
    await api('POST', `/api/itsm/cmdb/${srv.id}/status`, { status: 'deployed' }, gloria);
    r = await api('POST', `/api/itsm/cmdb/${srv.id}/status`, { status: 'retired', note: 'Replaced' }, gloria);
    ok('Retiring something others depend on asks for confirmation', r.status === 400 && /Confirm/.test(msg(r)));
    r = await api('POST', `/api/itsm/cmdb/${srv.id}/status`, { status: 'retired', note: 'Replaced', confirmDependants: true }, gloria);
    ok('…and goes ahead when confirmed', r.status < 300 && r.body.status === 'retired');
    r = await api('POST', `/api/itsm/cmdb/${srv.id}/status`, { status: 'deployed' }, gloria);
    ok('A lifecycle move that makes no sense is refused', r.status === 400);
    const relId = (await api('GET', `/api/itsm/cmdb/${appCi.id}`, null, mai)).body.relations[0].id;
    r = await api('POST', `/api/itsm/cmdb/${appCi.id}/relations/${relId}/remove`, {}, gloria);
    ok('A relationship is removed, and the history keeps it', r.status < 300 && r.body.events.some((e) => /Relationship removed/.test(e.note || '')));
    r = await api('GET', `/api/itsm/cmdb/${lic.id}`, null, mai);
    ok('A licence shows its entitlements against what is installed', r.status === 200 && r.body.licence.entitlements === 1 && r.body.licence.used >= 1);
    const asset = await val(`SELECT id FROM property.asset WHERE NOT EXISTS (SELECT 1 FROM property.itsm_ci WHERE fixed_asset_id=asset.id) ORDER BY asset_number LIMIT 1`);
    r = await api('GET', '/api/itsm/cmdb/fixed-assets', null, mai);
    ok('Fixed assets not yet linked are offered', r.status === 200 && r.body.some((a) => a.id === asset));
    r = await api('POST', '/api/itsm/cmdb/from-fixed-asset', { fixedAssetId: asset, classId: cls('DESKTOP') }, gloria);
    ok('A configuration item is made from a fixed asset, keeping the link', r.status < 300 && r.body.fixed_asset_id === asset && !!r.body.fixed_asset_number, msg(r));
    r = await api('POST', '/api/itsm/cmdb/from-fixed-asset', { fixedAssetId: asset, classId: cls('DESKTOP') }, gloria);
    ok('…once', r.status === 400);
    // Import: SCCM layout, Intune layout, 3,000 rows.
    const sccmCsv = 'Name,Serial Number,Manufacturer,Model,Primary User(s),Chassis Type\r\nLT-1001,SN-1001,Dell,Latitude 5440,mai@council.example,Laptop\r\nWS-2001,SN-2001,HP,EliteDesk,unknown.person@council.example,Desktop\r\n';
    r = await api('POST', '/api/itsm/cmdb/import', { csv: sccmCsv, source: 'sccm' }, gloria);
    ok('An SCCM export is previewed and nothing changes', r.status < 300 && r.body.dryRun === true && r.body.added === 2 && !(await val(`SELECT 1 FROM property.itsm_ci WHERE serial_number='SN-1001'`)), msg(r));
    r = await api('POST', '/api/itsm/cmdb/import', { csv: sccmCsv, source: 'sccm', dryRun: false }, gloria);
    ok('…then imported, the class taken from the chassis and the person matched where they can be', r.status < 300 && r.body.added === 2 && r.body.unmatchedUsers.includes('unknown.person@council.example')
      && (await val(`SELECT k.code FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id WHERE serial_number='SN-2001'`)) === 'DESKTOP', JSON.stringify(r.body).slice(0, 300));
    const intuneCsv = 'Device name,Serial number,Manufacturer,Model,Primary user UPN,Azure AD Device ID,OS\r\nLT-1001,SN-1001,Dell,Latitude 5440,mai@council.example,aad-1001,Windows\r\nIPH-9,SN-9,Apple,iPhone 15,,aad-9,iOS\r\n';
    r = await api('POST', '/api/itsm/cmdb/import', { csv: intuneCsv, source: 'intune', dryRun: false }, gloria);
    ok('An Intune export updates by serial number and adds the rest', r.status < 300 && r.body.updated === 1 && r.body.added === 1 && (await val(`SELECT entra_device_id FROM property.itsm_ci WHERE serial_number='SN-1001'`)) === 'aad-1001'
      && (await val(`SELECT k.code FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id WHERE serial_number='SN-9'`)) === 'MOBILE', JSON.stringify(r.body).slice(0, 300));
    let big = 'Name,Serial Number,Manufacturer,Model\r\n';
    for (let i = 0; i < 3000; i++) big += `PC-${i},BULK-${i},Lenovo,ThinkCentre\r\n`;
    const t0 = Date.now();
    r = await api('POST', '/api/itsm/cmdb/import', { csv: big, source: 'sccm', classId: cls('DESKTOP'), dryRun: false }, gloria);
    ok(`3,000 assets import in one go (${Math.round((Date.now() - t0) / 1000)} seconds)`, r.status < 300 && r.body.added === 3000, msg(r));
    r = await api('GET', '/api/itsm/cmdb?search=BULK-29', null, mai);
    ok('…and are found by serial number', r.status === 200 && r.body.length >= 1);
    r = await api('GET', '/api/itsm/cmdb/export', null, mai);
    ok('The register exports as CSV', r.status === 200 && /^CI number,Name,Class/.test(r.text) && r.text.split('\r\n').length > 3000);

    /* ---- 7. SERVICE LEVELS, DASHBOARD, SEARCH -------------------------- */
    section('7. Service levels, the dashboard and search');
    const late = (await api('POST', '/api/me/it/incidents', { title: 'Printer on level 2 jammed', impact: 2, urgency: 2 }, nadia)).body;
    await tdb.query(`UPDATE property.itsm_record SET created_at = now() - interval '3 days', response_due = now() - interval '1 hour', resolution_due = now() - interval '10 minutes' WHERE id=$1`, [late.id]);
    r = await api('POST', '/api/itsm/sweep', {}, gloria);
    ok('The sweep marks missed targets', r.status < 300 && r.body.breaches >= 2 && (await val(`SELECT resolution_breached AND response_breached FROM property.itsm_record WHERE id=$1`, [late.id])) === true, JSON.stringify(r.body));
    ok('…and tells the team leader', (await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_id=$2 AND title LIKE '%missed%'`, [GLORIA, late.id])) >= 1);
    r = await api('POST', '/api/itsm/sweep', {}, gloria);
    ok('…once, not on every sweep', r.body.breaches === 0);
    ok('A warranty ending within 30 days is flagged to the IT asset managers once', (await val(`SELECT count(*)::int FROM property.itsm_ci_event WHERE ci_id=$1 AND kind='warranty_alert'`, [lt.id])) === 1);
    await tdb.query(`UPDATE property.sr_sla_settings SET breach_reason_mode='required'`);
    r = await api('POST', `/api/itsm/records/${late.id}/status`, { status: 'resolved', resolutionNotes: 'Cleared the jam' }, mai);
    ok('With breach reasons required, a missed record needs one before it is resolved', r.status === 400 && /breach reason/.test(msg(r)), msg(r));
    const reason = await val(`SELECT code FROM property.sr_breach_reason WHERE is_active ORDER BY sort_order LIMIT 1`);
    r = await api('POST', `/api/itsm/records/${late.id}/status`, { status: 'resolved', resolutionNotes: 'Cleared the jam', breachReasonCode: reason }, mai);
    ok('…from the council\'s one list', r.status < 300 && r.body.breachReasonCode === reason, msg(r));
    await tdb.query(`UPDATE property.sr_sla_settings SET breach_reason_mode='optional'`);
    await tdb.query(`UPDATE property.itsm_record SET resolved_at = now() - interval '6 days' WHERE id=$1`, [late.id]);
    r = await api('POST', '/api/itsm/sweep', {}, gloria);
    ok('A record resolved longer ago than the council allows closes itself', r.body.closed >= 1 && (await val(`SELECT status_code FROM property.itsm_record WHERE id=$1`, [late.id])) === 'closed');
    r = await api('GET', '/api/itsm/dashboard', null, mai);
    ok('The dashboard loads with every tile', r.status === 200 && ['openIncidents', 'byPriority', 'byGroup', 'ageing', 'slaCompliance', 'breaches', 'trend', 'firstContact', 'reopenRate', 'topCategories', 'changes', 'changeSuccess', 'effortByGroup', 'effortByPerson', 'demand', 'assets', 'warrantyExpiring'].every((k) => k in r.body), Object.keys(r.body || {}).join(','));
    const d = r.body;
    let agree = true;
    for (const t of [d.openIncidents, ...d.byPriority, ...d.byGroup.map((g) => ({ count: g.n, filter: g.filter })), ...d.ageing]) {
      const c = await api('GET', '/api/itsm/records/count?' + new URLSearchParams(t.filter).toString(), null, mai);
      if (c.body.count !== t.count) { agree = false; console.log('     tile', JSON.stringify(t), 'list', c.body.count); }
    }
    ok('Every tile\'s figure is the number its list shows', agree);
    ok('Missed service levels are counted by reason', d.breaches.some((b) => b.code === reason));
    ok('Changes are counted by status and their success rate is the review outcomes', d.changes.some((x) => x.code === 'closed' && x.n >= 1) && d.changeSuccess.pct === 100);
    ok('Effort is summed by team and person', d.effortByPerson.some((x) => x.minutes >= 45));
    r = await api('GET', '/api/itsm/dashboard', null, nadia);
    ok('The dashboard needs the IT view permission', r.status === 403);
    r = await api('POST', '/api/sr/search/reindex', {}, gloria);
    ok('The search index takes the IT records in', r.status < 300 && r.body.indexed >= 1, msg(r));
    r = await api('GET', '/api/sr/search?q=' + encodeURIComponent('outlook crashing') + '&entity=itsm_record', null, gloria);
    ok('IT records are found in the global search', r.status === 200 && r.body.results.some((x) => x.entity === 'itsm_record' && x.id === inc1.id), msg(r));
    r = await api('GET', '/api/sr/search?q=' + encodeURIComponent('outlook crashing'), null, helen);
    ok('…but not by staff who cannot see IT records', r.status !== 200 || !r.body.results.some((x) => x.entity === 'itsm_record'));
    r = await api('GET', '/api/itsm/records?recordType=incident&breached=true', null, mai);
    ok('The list filters the same way the tiles do', r.status === 200 && r.body.some((x) => x.id === late.id));

    /* ---- 8. SETTINGS --------------------------------------------------- */
    section('8. Settings');
    r = await api('GET', '/api/itsm/settings', null, mai);
    ok('The settings say which installation mode is in use', r.status === 200 && /Manual/.test(r.body.provisioningModeLabel));
    r = await api('POST', '/api/itsm/settings', { priorityMatrix: { '1-1': 1 } }, gloria);
    ok('A priority matrix with a gap is refused', r.status === 400);
    r = await api('POST', '/api/itsm/settings', { priorityMatrix: { '1-1': 1, '1-2': 1, '1-3': 2, '2-1': 2, '2-2': 3, '2-3': 3, '3-1': 3, '3-2': 4, '3-3': 4 }, autoCloseDays: 3, cabRule: 'any' }, gloria);
    ok('The matrix, auto close and CAB rule are saved', r.status < 300 && r.body.priorityMatrix['1-2'] === 1 && r.body.autoCloseDays === 3 && r.body.cabRule === 'any');
    for (const k of ['categories', 'statuses', 'transitions', 'slaPolicies', 'routingRules', 'triggers', 'ciClasses', 'services', 'items', 'software', 'supplierSlas']) {
      r = await api('GET', `/api/itsm/config/${k}`, null, mai);
      if (r.status !== 200) ok(`The ${k} settings list loads`, false, msg(r));
    }
    ok('Every settings list loads', true);
    const cat = (await api('POST', '/api/itsm/config/categories', { code: 'WIFI', name: 'Wi-Fi', recordType: 'incident', groupId: desk.id }, gloria)).body;
    r = await api('POST', '/api/itsm/config/routingRules', { sortOrder: 1, categoryId: cat.id, toGroupId: infra.id, setPriority: 2 }, gloria);
    ok('A routing rule is added', r.status < 300, msg(r));
    r = await api('POST', '/api/itsm/config/triggers', { name: 'P1 tells the lead', field: 'priority', op: 'equals', value: '1', action: 'add_task', actionValue: 'Call the vendor' }, gloria);
    ok('A trigger is added', r.status < 300, msg(r));
    r = await api('POST', '/api/me/it/incidents', { title: 'Wi-Fi drops in the chamber', categoryId: cat.id, impact: 3, urgency: 3 }, nadia);
    ok('The routing rule sends a matching incident to its team, with its priority', r.status < 300 && r.body.groupId === infra.id && r.body.priority === 2, `${r.body?.group} P${r.body?.priority}`);
    r = await api('POST', '/api/itsm/records', { recordType: 'incident', title: 'Core switch down', impact: 1, urgency: 1 }, mai);
    ok('The trigger runs when its field changes to its value', r.status < 300 && r.body.tasks.some((t) => t.title === 'Call the vendor'), JSON.stringify(r.body?.tasks));
    r = await api('POST', '/api/itsm/config/transitions', { recordType: 'incident', fromCode: 'new', toCode: 'nonsense' }, gloria);
    ok('A move to a status that does not exist is refused', r.status === 400);
    r = await api('POST', '/api/itsm/config/statuses', { recordType: 'incident', code: 'on_hold', label: 'On hold', pausesClock: true, sortOrder: 45 }, gloria);
    const st = r.body.id;
    r = await api('POST', '/api/itsm/config/transitions', { recordType: 'incident', fromCode: 'in_progress', toCode: 'on_hold' }, gloria);
    ok('An administrator adds a status and the move into it', r.status < 300 && !!st, msg(r));
    r = await api('POST', '/api/itsm/config/ciClasses', { code: 'DOCK', name: 'Docking station', kind: 'hardware', attributes: [{ key: 'ports', label: 'Ports', type: 'number' }] }, gloria);
    ok('A class is added with its own fields', r.status < 300, msg(r));
    r = await api('POST', '/api/itsm/cmdb', { name: 'Dock 1', classId: r.body.id, attributes: { ports: 'many' } }, gloria);
    ok('…and a value that does not fit the field is refused', r.status === 400 && /number/.test(msg(r)));
    r = await api('POST', '/api/itsm/config/supplierSlas', { supplierId: await val(`SELECT id FROM property.ap_creditor LIMIT 1`), responseHours: 4, resolutionHours: 24 }, gloria);
    ok('A supplier service level is recorded', r.status < 300, msg(r));
    r = await api('POST', '/api/itsm/config/slaPolicies', { recordType: 'incident', priority: 7 }, gloria);
    ok('A target for a priority that does not exist is refused', r.status === 400);
    r = await api('DELETE', `/api/itsm/config/categories/${catHardware.id}`, null, gloria);
    ok('A category records use is switched off rather than removed', r.status < 300 && r.body.switchedOff === true);
    r = await api('DELETE', `/api/itsm/config/statuses/${st}`, null, gloria);
    ok('An unused status is removed, with its moves', r.status < 300 && r.body.removed === true && !(await val(`SELECT 1 FROM property.itsm_transition WHERE to_code='on_hold'`)));
    r = await api('POST', '/api/itsm/config/categories', { code: 'X', name: 'X' }, mai);
    ok('Only an administrator changes the settings', r.status === 403);
    r = await api('GET', '/api/itsm/config/nonsense', null, mai);
    ok('An unknown settings list is not found', r.status === 404);

    /* ---- 9. PRIVACY ---------------------------------------------------- */
    section('9. Privacy');
    r = await api('GET', `/api/me/it/records/${major.id}`, null, nadia);
    ok('A requester cannot open somebody else\'s record', r.status === 404);
    r = await api('POST', `/api/me/it/records/${major.id}/comments`, { body: 'hello' }, nadia);
    ok('…or comment on it', r.status === 404);
    r = await api('GET', `/api/itsm/records/${inc1.id}`, null, nadia);
    ok('…or reach the IT team\'s view of their own', r.status === 403);
    r = await api('GET', `/api/me/it/records/${inc1.id}`, null, nadia);
    ok('Their own record never carries the internal notes, history or time', r.status === 200 && r.body.comments.every((c) => !c.isInternal) && r.body.history.length === 0 && r.body.time.length === 0);

    /* ---- 10. EXPORT REQUESTS ------------------------------------------- */
    section('10. Export Requests');
    r = await api('GET', '/api/export/requests', null, nadia);
    ok('An officer without the Reporting permissions reads their own export requests (My Workspace)', r.status === 200 && Array.isArray(r.body.rows) && r.body.approver === false, msg(r));
  } catch (e) {
    ok('The IT Service Management check ran to the end', false, String(e && e.stack || e));
  } finally {
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
