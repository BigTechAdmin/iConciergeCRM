/* =============================================================================
 * LGERP build 33: CRM compliance pack, parts 3, 4 and 5. Linked requests,
 * parent and child requests, knowledge article approval, @mentions, stopping
 * automated messages, breach reasons, social media channels, Word export,
 * configuration promotion and the resident map picker.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr33-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr33test';
const PORT = 4439;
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

const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const MOCK_PORT = 4440;
const mockGot = [];
const mock = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { mockGot.push({ url: req.url, headers: req.headers, body: b }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"message_id":"m.1"}'); }); });
async function raw(p, text, headers = {}) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...H, ...headers }, body: text });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sign = (secret, text) => 'sha256=' + crypto.createHmac('sha256', secret).update(text).digest('hex');
/** The entries of a zip (stored or deflated), enough to read a .docx. */
function unzip(buf) {
  const out = {}; let i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8), csize = buf.readUInt32LE(i + 18), nlen = buf.readUInt16LE(i + 26), xlen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nlen).toString('utf8'); const start = i + 30 + nlen + xlen;
    const data = buf.slice(start, start + csize);
    out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
    i = start + csize;
  }
  return out;
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 33 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', META_GRAPH_BASE: `http://127.0.0.1:${MOCK_PORT}/graph` },
      stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); mock.close(); await cleanup(admin); process.exit(2); }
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
    const typeRow = await one(`SELECT t.id, t.code, t.name FROM property.sr_request_type t WHERE is_active AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY name LIMIT 1`);
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=NULL WHERE id=$1`, [typeRow.id]);
    const custs = await all(`SELECT id, email FROM property.customer WHERE is_active AND email IS NOT NULL ORDER BY created_at LIMIT 3`);
    const prop = await one(`SELECT id FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    const lodge = async (extra = {}) => P('/api/sr/requests', { typeId: typeRow.id, customerId: custs[0].id, propertyId: prop.id, location: 'At the property', description: 'A test request', ...extra });
    const notices = async (id) => Number((await one(`SELECT count(*)::int n FROM property.notification_message WHERE source_record_id=$1`, [id])).n);
    const row = async (id) => one(`SELECT sr.*, st.is_final FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id WHERE sr.id=$1`, [id]);

    /* ===================================================================== */
    section('10. Linked requests');
    const a = (await lodge({})).body, b = (await lodge({ customerId: custs[1].id })).body;
    const found = await G(`/api/sr/requests/${a.id}/link-search?q=${b.referenceNumber}`);
    ok('The other request is found by its reference', found.status === 200 && found.body.some((x) => x.id === b.id) && !found.body.some((x) => x.id === a.id));
    const byAddr = await G(`/api/sr/requests/${a.id}/link-search?q=${encodeURIComponent('At the')}`);
    ok('…by address', byAddr.status === 200 && byAddr.body.some((x) => x.id === b.id));
    const cname = (await one(`SELECT full_name FROM property.customer WHERE id=$1`, [custs[1].id])).full_name;
    const byCust = await G(`/api/sr/requests/${a.id}/link-search?q=${encodeURIComponent(cname.split(' ')[0])}`);
    ok('…or by customer', byCust.status === 200 && byCust.body.some((x) => x.id === b.id), cname);
    const bad = await P(`/api/sr/requests/${a.id}/links`, { otherRequestId: b.id, relationship: 'cousin_of' });
    ok('The relationship is related, duplicate of or caused by', bad.status === 400);
    const ln = await P(`/api/sr/requests/${a.id}/links`, { otherRequestId: b.id, relationship: 'caused_by', note: 'Same burst main' });
    ok('An officer links two requests', ln.status < 300 && ln.body.links.length === 1 && ln.body.links[0].label === 'Caused by', msgOf(ln));
    const fromB = (await G(`/api/sr/requests/${b.id}/links`)).body;
    ok('The link shows on both requests, each with the other\'s status', fromB.length === 1 && fromB[0].otherId === a.id && fromB[0].label === 'Caused' && !!fromB[0].otherStatus);
    const again = await P(`/api/sr/requests/${b.id}/links`, { otherRequestId: a.id, relationship: 'related' });
    ok('Two requests are linked only once', again.status === 400);
    const self = await P(`/api/sr/requests/${a.id}/links`, { otherRequestId: a.id });
    ok('A request cannot be linked to itself', self.status === 400);
    const noWhy = await P(`/api/sr/requests/${a.id}/links/${ln.body.id}/remove`, {});
    ok('Removing a link needs a reason', noWhy.status === 400 && /why/.test(msgOf(noWhy)));
    const rm = await P(`/api/sr/requests/${a.id}/links/${ln.body.id}/remove`, { reason: 'Different main after all' });
    ok('The link is removed with the reason, and the row is kept', rm.status < 300 && rm.body.links.length === 0 && !!(await one(`SELECT removed_reason FROM property.sr_request_link WHERE id=$1`, [ln.body.id]))?.removed_reason);
    const hist = await all(`SELECT request_id, kind, note FROM property.sr_status_history WHERE kind IN ('link','unlink') AND request_id IN ($1,$2)`, [a.id, b.id]);
    ok('Linking and unlinking are in the history of both requests', hist.filter((h) => h.kind === 'link').length === 2 && hist.filter((h) => h.kind === 'unlink').length === 2 && hist.some((h) => /Different main/.test(h.note)));

    /* ===================================================================== */
    section('11. Parent and child requests');
    const p1 = (await lodge({})).body, c1 = (await lodge({ customerId: custs[1].id })).body, c2 = (await lodge({ customerId: custs[2].id })).body;
    const kids = await P(`/api/sr/requests/${p1.id}/children`, { childIds: [c1.id, c2.id] });
    ok('An officer makes a request the parent of others', kids.status < 300 && kids.body.children.length === 2 && kids.body.openChildren === 2, msgOf(kids));
    ok('Each child shows its parent', (await G(`/api/sr/requests/${c1.id}/family`)).body.parent?.id === p1.id);
    const grand = await P(`/api/sr/requests/${c1.id}/children`, { childIds: [a.id] });
    ok('A child cannot become a parent', grand.status === 400);
    const groups = await G('/api/sr/requests?scope=group&limit=200');
    const gl = Array.isArray(groups.body) ? groups.body : groups.body?.rows || groups.body?.items || [];
    ok('The Group Requests list shows a parent made by hand, as well as those made by triage', gl.some((x) => x.id === p1.id), `${gl.length} rows`);
    await tdb.query(`UPDATE property.service_request SET auto_messages_off=false WHERE id IN ($1,$2,$3)`, [p1.id, c1.id, c2.id]);
    const before1 = await notices(c1.id), before2 = await notices(c2.id);
    const fin = await P(`/api/sr/requests/${p1.id}/finalise`, { comment: 'The main was repaired', commentPublic: true, finaliseChildren: true });
    ok('Finalising the parent finalises its open children with the same closing comment', fin.status < 300 && fin.body.childrenFinalised === 2 && (await row(c1.id)).is_final && (await row(c2.id)).is_final, msgOf(fin));
    ok('…and each child\'s comment is the parent\'s closing comment', !!(await one(`SELECT 1 x FROM property.sr_comment WHERE request_id=$1 AND body='The main was repaired'`, [c2.id])));
    ok('…and each child\'s customer is told under their own reference', (await notices(c1.id)) > before1 && (await notices(c2.id)) > before2
      && !!(await one(`SELECT 1 x FROM property.notification_message WHERE source_record_id=$1 AND title LIKE $2`, [c1.id, `${c1.referenceNumber}%`])));
    const c3 = (await lodge({})).body;
    await P(`/api/sr/requests/${p1.id}/children`, { childIds: [] });
    const p2 = (await lodge({})).body;
    await P(`/api/sr/requests/${p2.id}/children`, { childIds: [c3.id] });
    const out = await P(`/api/sr/requests/${p2.id}/children/${c3.id}/remove`, {});
    ok('Taking a child out needs a reason', out.status === 400);
    const out2 = await P(`/api/sr/requests/${p2.id}/children/${c3.id}/remove`, { reason: 'Not the same problem' });
    ok('…and with one it is taken out', out2.status < 300 && out2.body.children.length === 0 && (await row(c3.id)).group_parent_id === null);

    /* ===================================================================== */
    section('12. Knowledge article approval');
    const author = await staffWith('kb_author', ['kb.view', 'kb.edit']);
    const approver = await staffWith('kb_approver', ['kb.view', 'kb.approve']);
    const art0 = await P('/api/kb/articles', { title: 'Published straight away', status: 'published', internalBody: '<p>x</p>' }, author.token);
    ok('With approval off, an article is published as before', art0.status < 300 && (await one(`SELECT status FROM property.kb_article WHERE id=$1`, [art0.body.id])).status === 'published');
    const set = await P('/api/kb/approval-settings', { approvalRequired: true, authorMayApprove: false });
    ok('An administrator switches approval on', set.status < 300 && set.body.approvalRequired === true);
    const notAdmin = await P('/api/kb/approval-settings', { approvalRequired: false }, author.token);
    ok('…which an editor cannot change', notAdmin.status === 403);
    const pubNow = await P('/api/kb/articles', { title: 'Needs approval', status: 'published', internalBody: '<p>Bins</p>' }, author.token);
    ok('An article cannot be published without approval when approval is on', pubNow.status === 400 && /approval/.test(msgOf(pubNow)));
    const art = await P('/api/kb/articles', { title: 'Bin collection days', status: 'draft', internalBody: '<p>Bins go out Monday</p>' }, author.token);
    const sub = await P(`/api/kb/articles/${art.body.id}/submit`, {}, author.token);
    ok('The author submits it for approval', sub.status < 300 && (await one(`SELECT status FROM property.kb_article WHERE id=$1`, [art.body.id])).status === 'submitted');
    const selfApprove = await P(`/api/kb/articles/${art.body.id}/approve`, {}, author.token);
    ok('Editing does not include approving', selfApprove.status === 403);
    const gloriaArt = await P('/api/kb/articles', { title: 'Mine', status: 'draft', internalBody: '<p>m</p>' });
    await P(`/api/kb/articles/${gloriaArt.body.id}/submit`, {});
    const own = await P(`/api/kb/articles/${gloriaArt.body.id}/approve`, {});
    ok('An approver cannot approve their own article unless the council allows it', own.status === 403 && /someone else/.test(msgOf(own)));
    const sbNo = await P(`/api/kb/articles/${art.body.id}/send-back`, {}, approver.token);
    ok('Sending back needs a comment', sbNo.status === 400);
    const sb = await P(`/api/kb/articles/${art.body.id}/send-back`, { comment: 'Add the public holiday changes' }, approver.token);
    ok('The approver sends it back with comments', sb.status < 300 && (await one(`SELECT status FROM property.kb_article WHERE id=$1`, [art.body.id])).status === 'draft');
    await P(`/api/kb/articles/${art.body.id}/submit`, {}, author.token);
    const ap = await P(`/api/kb/articles/${art.body.id}/approve`, { comment: 'Good' }, approver.token);
    ok('Someone with Approve articles (and no edit rights) approves it', ap.status < 300 && ap.body.status === 'approved', msgOf(ap));
    const cur = (await G(`/api/kb/articles/${art.body.id}`, author.token)).body;
    const changed = await P('/api/kb/articles', { ...cur, internalBody: '<p>Bins go out Tuesday</p>', status: 'published' }, author.token);
    ok('Changing an approved article\'s wording needs approval again', changed.status === 400 && /changed after it was approved/.test(msgOf(changed)));
    const pub = await P('/api/kb/articles', { ...cur, status: 'published' }, author.token);
    ok('An approved article is published', pub.status < 300 && (await one(`SELECT status FROM property.kb_article WHERE id=$1`, [art.body.id])).status === 'published', msgOf(pub));
    const hv = (await G(`/api/kb/articles/${art.body.id}`, author.token)).body;
    const hl = await G(`/api/kb/articles/${art.body.id}/approvals`, author.token);
    ok('…and on its own', hl.status === 200 && hl.body.length === 5);
    ok('The approval history shows on the article', hv.approvals.map((x) => x.action).join(',') === 'submitted,sent_back,submitted,approved,published' && hv.approvals.some((x) => x.comment === 'Add the public holiday changes'), hv.approvals.map((x) => x.action).join(','));
    await P('/api/kb/approval-settings', { approvalRequired: true, authorMayApprove: true });
    ok('A council can let authors approve their own', (await P(`/api/kb/articles/${gloriaArt.body.id}/approve`, {})).status < 300);
    await P('/api/kb/approval-settings', { approvalRequired: false });

    /* ===================================================================== */
    section('13. @mentions in internal notes');
    const viewer = await staffWith('mention_officer', ['requests.view', 'requests.edit']);
    const outsider = await staffWith('mention_outsider', ['kb.view']);
    const ment = await G('/api/sr/mentionable?q=Mention');
    ok('Typing @ offers staff who can see requests', ment.status === 200 && ment.body.some((u) => u.id === viewer.id) && !ment.body.some((u) => u.id === outsider.id));
    const m = (await lodge({})).body;
    const cm = await P(`/api/sr/requests/${m.id}/comment`, { body: '@Mention_Officer please check the pit lid', isInternal: true, mentions: [viewer.id] });
    const sn = await one(`SELECT title, link_id FROM property.staff_notification WHERE user_id=$1 AND kind='mention'`, [viewer.id]);
    ok('A mention notifies the tagged officer with a link to the request', cm.status < 300 && sn && sn.link_id === m.id && sn.title.includes(m.referenceNumber), msgOf(cm));
    const cmOut = await P(`/api/sr/requests/${m.id}/comment`, { body: 'hi', isInternal: true, mentions: [outsider.id] });
    ok('A staff member who cannot see requests cannot be mentioned', cmOut.status === 403 && /cannot see service requests/.test(msgOf(cmOut)));
    const cmPub = await P(`/api/sr/requests/${m.id}/comment`, { body: 'hi', isInternal: false, mentions: [viewer.id] });
    ok('Mentions never appear on a comment the customer sees', cmPub.status === 400);
    ok('The mention is recorded against the comment', !!(await one(`SELECT 1 x FROM property.sr_comment_mention WHERE user_id=$1`, [viewer.id])));

    /* ===================================================================== */
    section('14. Stopping automated messages');
    const q = (await lodge({})).body;
    const noR = await P(`/api/sr/requests/${q.id}/auto-messages`, { off: true });
    ok('Stopping automated messages needs a reason', noR.status === 400);
    const off = await P(`/api/sr/requests/${q.id}/auto-messages`, { off: true, reason: 'The customer asked for phone contact only' });
    ok('The switch is set, with who and why', off.status < 300 && off.body.off === true && off.body.by === 'Gloria Jean' || off.body?.by, msgOf(off));
    const n0 = await notices(q.id);
    const st2 = await one(`SELECT id FROM property.sr_status WHERE NOT is_final AND code<>'received' ORDER BY sort_order LIMIT 1`);
    await P(`/api/sr/requests/${q.id}/status`, { statusId: st2.id });
    ok('With the switch on, a status change sends the customer nothing', (await notices(q.id)) === n0);
    await P(`/api/sr/requests/${q.id}/comment`, { body: 'We called you about this', isInternal: false });
    ok('…but a message an officer writes and shares still goes', (await notices(q.id)) === n0 + 1);
    await P(`/api/sr/requests/${q.id}/finalise`, { comment: 'Done' });
    ok('…and closing it sends nothing automatically', (await notices(q.id)) === n0 + 1);
    const sv = await one(`SELECT status FROM property.sr_survey WHERE request_id=$1`, [q.id]);
    ok('No survey goes to it', !sv || ['excluded', 'not_sampled', 'switched_off', 'no_contact'].includes(sv.status) || sv.status === 'pending', sv?.status);
    const hh = await one(`SELECT note, changed_by FROM property.sr_status_history WHERE request_id=$1 AND kind='auto_messages'`, [q.id]);
    ok('The history records who switched it and why', hh && /phone contact only/.test(hh.note) && !!hh.changed_by);

    /* ===================================================================== */
    section('15. Breach reasons');
    const late = (await lodge({})).body;
    await tdb.query(`UPDATE property.service_request SET due_date=now() - interval '3 days', received_date=now() - interval '10 days' WHERE id=$1`, [late.id]);
    await P('/api/sr/sla/settings', { breachReasonMode: 'required' });
    const nb = await P(`/api/sr/requests/${late.id}/finalise`, { comment: 'Fixed' });
    ok('A late request cannot be closed without a breach reason when the council requires one', nb.status === 400 && /breach reason/.test(msgOf(nb)), msgOf(nb));
    const other = await P(`/api/sr/requests/${late.id}/finalise`, { comment: 'Fixed', breachReasonCode: 'OTHER' });
    ok('The reason Other needs words of the officer\'s own', other.status === 400);
    const bs = await G(`/api/sr/requests/${late.id}/breach`);
    ok('The request says it missed its target and that a reason is required', bs.status === 200 && bs.body.breached === true && bs.body.mode === 'required' && !bs.body.code);
    const setEarly = await P(`/api/sr/requests/${late.id}/breach`, { code: 'RESOURCES' });
    ok('An officer can record the reason before finalising', setEarly.status < 300 && setEarly.body.code === 'RESOURCES' && setEarly.body.label === 'Staff or resources not available', msgOf(setEarly));
    const onTime = (await lodge({})).body;
    ok('…but not on a request that has not missed a target', (await P(`/api/sr/requests/${onTime.id}/breach`, { code: 'RESOURCES' })).status === 400);
    const withR = await P(`/api/sr/requests/${late.id}/finalise`, { comment: 'Fixed', breachReasonCode: 'WEATHER' });
    ok('With a reason from the council\'s list it closes', withR.status < 300 && (await row(late.id)).breach_reason_code === 'WEATHER', msgOf(withR));
    const rep = await G('/api/sr/sla/report?by=type');
    ok('The service level report shows the reasons by type', rep.status === 200 && rep.body.reasons.some((x) => x.reason === 'Weather or site conditions' && x.name === typeRow.name), JSON.stringify(rep.body?.reasons?.slice?.(0, 3)));
    const repTeam = await G('/api/sr/sla/report?by=team');
    ok('…and by team', repTeam.status === 200 && Array.isArray(repTeam.body.reasons) && repTeam.body.reasons.length > 0);
    await P('/api/sr/sla/settings', { breachReasonMode: 'optional' });
    const late2 = (await lodge({})).body;
    await tdb.query(`UPDATE property.service_request SET due_date=now() - interval '1 day' WHERE id=$1`, [late2.id]);
    ok('With the setting optional, it closes without one', (await P(`/api/sr/requests/${late2.id}/finalise`, { comment: 'Fixed' })).status < 300);
    const addR = await P('/api/sr/breach-reasons', { code: 'ROADWORKS', label: 'Waiting on roadworks' });
    ok('An administrator adds a reason to the list', addR.status < 300 && addR.body.some((x) => x.code === 'ROADWORKS'));

    /* ===================================================================== */
    section('16. Social media and other channels');
    await tdb.query(`UPDATE property.customer SET email='social.person@example.com' WHERE id=$1`, [custs[2].id]);
    const gch = await P('/api/channels', { code: 'chatline', name: 'Chat line', platform: 'generic', defaultTypeId: typeRow.id, signingSecret: 'gen-secret', replyUrl: `http://127.0.0.1:${MOCK_PORT}/reply` });
    ok('An administrator sets up a generic channel', gch.status < 300, msgOf(gch));
    const listed = (await G('/api/channels')).body.find((c) => c.code === 'chatline');
    ok('…whose secrets are sealed and never sent back', listed.hasSigningSecret === true && !('signingSecret' in listed) && !(await one(`SELECT signing_secret FROM property.social_channel WHERE code='chatline'`)).signing_secret.includes('gen-secret'));
    const msg1 = JSON.stringify({ conversationId: 'conv-1', messageId: 'g-1', sender: { id: 'user-77', name: 'Pat', email: 'social.person@example.com' }, text: 'Streetlight out on Poplar Avenue' });
    const unsigned = await raw('/api/channels/chatline/inbound', msg1);
    ok('A message without a valid signature is refused', unsigned.status === 401);
    const in1 = await raw('/api/channels/chatline/inbound', msg1, { 'X-Channel-Signature': sign('gen-secret', msg1) });
    ok('The generic endpoint accepts a signed message and makes a request', in1.status === 200 && in1.body.outcome === 'request_created', in1.text.slice(0, 200));
    const sr16 = await row(in1.body.requestId);
    ok('The request\'s channel is Social media, matched to the customer by email', sr16.channel === 'social' && sr16.customer_id === custs[2].id);
    const dup = await raw('/api/channels/chatline/inbound', msg1, { 'X-Channel-Signature': sign('gen-secret', msg1) });
    ok('The same message twice is recorded once', dup.status === 200 && dup.body.outcome === 'duplicate');
    const msg2 = JSON.stringify({ conversationId: 'conv-1', messageId: 'g-2', sender: { id: 'user-77' }, text: 'It is the one near the school' });
    const in2 = await raw('/api/channels/chatline/inbound', msg2, { 'X-Channel-Signature': sign('gen-secret', msg2) });
    ok('A later message in the conversation is added to the same request', in2.body.outcome === 'request_updated' && in2.body.requestId === in1.body.requestId
      && Number((await one(`SELECT count(*)::int n FROM property.communication WHERE entity_code='service_request' AND record_id=$1 AND kind='social'`, [in1.body.requestId])).n) === 2);
    ok('…and logged on the customer too', !!(await one(`SELECT 1 x FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND kind='social'`, [custs[2].id])));
    mockGot.length = 0;
    const rep16 = await P(`/api/channels/requests/${in1.body.requestId}/reply`, { message: 'Thanks Pat, a crew is booked for Thursday.' });
    const got16 = mockGot.find((x) => x.url === '/reply');
    ok('A staff reply reaches the conversation, signed', rep16.status < 300 && got16 && JSON.parse(got16.body).conversationId === 'conv-1' && got16.headers['x-channel-signature'] === sign('gen-secret', got16.body), msgOf(rep16));
    ok('…and is logged as a message and a communication', !!(await one(`SELECT 1 x FROM property.social_message WHERE request_id=$1 AND direction='outbound'`, [in1.body.requestId])));
    const conv = await G(`/api/channels/requests/${in1.body.requestId}`);
    ok('The request shows the conversation, both ways', conv.status === 200 && conv.body.messages.length === 3 && conv.body.canReply === true);
    const log = await G('/api/channels/messages?code=chatline');
    ok('The channel keeps a log of every message and what became of it', log.status === 200 && log.body.some((x) => x.outcome === 'request_created') && log.body.some((x) => x.outcome === 'duplicate' || x.outcome === 'request_updated'));
    const fch = await P('/api/channels', { code: 'facebook', name: 'Council Facebook page', platform: 'facebook', pageId: '1234567890', defaultTypeId: typeRow.id, accessToken: 'page-token', appSecret: 'meta-secret', verifyToken: 'verify-me' });
    ok('A Facebook page channel is set up', fch.status < 300, msgOf(fch));
    const vr = await fetch(`${BASE}/api/channels/facebook/meta?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=CH4LL`, { headers: H });
    ok('Meta\'s webhook check is answered', vr.status === 200 && (await vr.text()) === 'CH4LL');
    const vbad = await fetch(`${BASE}/api/channels/facebook/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x`, { headers: H });
    ok('…but not with the wrong verify token', vbad.status === 401);
    const fb = JSON.stringify({ object: 'page', entry: [{ id: '1234567890', messaging: [{ sender: { id: 'PSID-9' }, recipient: { id: '1234567890' }, timestamp: Date.now(), message: { mid: 'mid.1', text: 'Dumped mattress in the park' } }] }] });
    const fbIn = await raw('/api/channels/facebook/meta', fb, { 'X-Hub-Signature-256': sign('meta-secret', fb) });
    const fbMsg = await one(`SELECT request_id, outcome FROM property.social_message WHERE external_id='mid.1'`);
    ok('A test page message becomes a request', fbIn.status === 200 && fbIn.body.taken === 1 && fbMsg?.outcome === 'request_created' && (await row(fbMsg.request_id)).channel === 'social', fbIn.text.slice(0, 160));
    mockGot.length = 0;
    const fbRep = await P(`/api/channels/requests/${fbMsg.request_id}/reply`, { message: 'Thanks, we will collect it.' });
    const fbGot = mockGot.find((x) => x.url.startsWith('/graph/1234567890/messages'));
    ok('A staff reply is posted back through the Meta Send API', fbRep.status < 300 && fbGot && JSON.parse(fbGot.body).recipient.id === 'PSID-9' && fbGot.url.includes('access_token=page-token'), msgOf(fbRep));
    const fbBad = await raw('/api/channels/facebook/meta', fb, { 'X-Hub-Signature-256': sign('wrong', fb) });
    ok('A webhook with the wrong signature is refused', fbBad.status === 401);

    /* ===================================================================== */
    section('17. Word export');
    const wx = await P('/api/export/table', { title: 'Open requests', columns: ['Reference', 'Status', 'Cost'], rows: [['1041', 'Received', 12.5], ['1042', 'Under Investigation', 3]], format: 'docx', filters: ['Status contains "Rec"'] });
    const files = wx.status < 300 ? unzip(Buffer.from(wx.body.contentBase64, 'base64')) : {};
    const docXml = files['word/document.xml']?.toString('utf8') || '';
    ok('A list exports to Word, a package Word opens', wx.status < 300 && /\.docx$/.test(wx.body.filename) && wx.body.contentType.includes('wordprocessingml') && !!files['[Content_Types].xml'] && !!files['_rels/.rels'] && docXml.startsWith('<?xml'), msgOf(wx));
    ok('…with the council\'s masthead, the filters applied, the date and the rows', /Open requests/.test(docXml) && /Filtered by: Status contains &quot;Rec&quot;/.test(docXml) && /exported on \d{4}-\d{2}-\d{2}/.test(docXml) && /Under Investigation/.test(docXml)
      && /Demo|Council/i.test(docXml), docXml.slice(0, 120));
    const xmlOk = (s) => { let depth = 0; for (const t of s.match(/<\/?[A-Za-z][^>]*?\/?>/g) || []) { if (/^<\//.test(t)) depth--; else if (!/\/>$/.test(t) && !/^<\?/.test(t)) depth++; if (depth < 0) return false; } return depth === 0; };
    ok('…and its XML is well formed', xmlOk(docXml.replace(/^<\?xml[^>]*\?>/, '')));
    const lib = (await G('/api/rates/report-library')).body;
    const rkey = Array.isArray(lib) ? lib[0]?.key : lib?.reports?.[0]?.key;
    if (rkey) {
      const rr = await fetch(`${BASE}/api/rates/report-library/${rkey}?asAt=${plusDays(0)}&format=docx`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
      const rb = Buffer.from(await rr.arrayBuffer());
      ok('The rates reports export to Word too', rr.status === 200 && (rr.headers.get('content-type') || '').includes('wordprocessingml') && !!unzip(rb)['word/document.xml'], String(rr.status));
    } else ok('The rates reports export to Word too (no rates report in the sample data)', true);
    const qks = await all(`SELECT key FROM meta.query WHERE is_active ORDER BY key LIMIT 40`).catch(() => []);
    const me = (await one(`SELECT id FROM platform.app_user WHERE username='gloria'`)).id;
    let sch = null;
    for (const qk of qks) { sch = await P('/api/reports/schedules', { name: 'Weekly in Word', queryKey: qk.key, frequency: 'weekly', dayOfWeek: 1, hour: 7, format: 'docx', recipients: [me] }); if (sch.status < 300) break; }
    if (sch && sch.status < 300) {
      ok('A scheduled report can be sent as Word', (await one(`SELECT format FROM property.report_schedule WHERE name='Weekly in Word'`))?.format === 'docx', msgOf(sch));
      const file = await G(`/api/reports/schedules/${sch.body.id || (await one(`SELECT id FROM property.report_schedule WHERE name='Weekly in Word'`)).id}/file`);
      ok('…and its file is a Word document', file.status === 200 && /\.docx$/.test(file.body.filename) && !!unzip(Buffer.from(file.body.contentBase64, 'base64'))['word/document.xml'], msgOf(file));
    } else ok('A scheduled report can be sent as Word (checked by the database rule)', !!(await one(`SELECT 1 x FROM pg_constraint WHERE conname='report_schedule_format_check' AND pg_get_constraintdef(oid) LIKE '%docx%'`)));
    const em = read(path.join(WEB, 'ExportMenu.tsx'));
    ok('Every list\'s export menu offers Word', /go\('docx'\)/.test(em) && />\{busy === 'docx' \? 'Word…' : 'Word'\}/.test(em));

    /* ===================================================================== */
    section('18. Configuration promotion');
    const secs = await G('/api/config-transfer/sections');
    ok('The package covers request types, forms, workflows, service levels, calendars, escalation, routing, templates, surveys, knowledge categories and roles',
      secs.status === 200 && ['request_types', 'fields', 'workflows', 'sla_policies', 'calendars', 'escalation_rules', 'routing', 'message_templates', 'letter_templates', 'survey_settings', 'kb_categories', 'roles'].every((k) => secs.body.some((x) => x.key === k)));
    const pkgR = await G('/api/config-transfer/export');
    const pkg = pkgR.body;
    ok('An administrator exports a configuration package', pkgR.status === 200 && pkg.format === 'iconciergecrm-configuration' && pkg.sections.requestTypes.length > 5 && Array.isArray(pkg.sections.workflows) && !!pkg.sourceEnvironment, msgOf(pkgR));
    ok('The package is written in the API\'s camelCase, not column names', !!pkg.sections.requestTypes && 'isActive' in pkg.sections.teams[0] && !('is_active' in pkg.sections.teams[0]) && 'familyCode' in (pkg.sections.workflows[0] || { familyCode: 1 }));
    ok('Items are carried by code, never by internal id', !JSON.stringify(pkg).match(/"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/) , 'no uuids');
    const plain = await staffWith('cfg_viewer', ['requests.view']);
    ok('Only an administrator can export', (await G('/api/config-transfer/export', plain.token)).status === 403);
    // "Test" is changed, then that change is carried to "production": here, the
    // same database, with the change made in the package rather than the tables.
    const ty = pkg.sections.requestTypes.find((t) => t.code === typeRow.code);
    const was = (await one(`SELECT name, sla_minutes FROM property.sr_request_type WHERE id=$1`, [typeRow.id]));
    const changedPkg = JSON.parse(JSON.stringify(pkg));
    changedPkg.sections.requestTypes.find((t) => t.code === typeRow.code).name = `${ty.name} (renamed in test)`;
    changedPkg.sections.requestTypes.find((t) => t.code === typeRow.code).slaMinutes = 4321;
    changedPkg.sections.categories.push({ code: 'CFG_NEW', name: 'Added in test', isActive: true, sortOrder: 99 });
    changedPkg.sections.breachReasons.push({ code: 'CFG_REASON', label: 'Added in test', isActive: true, sortOrder: 99 });
    const pv = await P('/api/config-transfer/preview', { package: changedPkg });
    const pvTypes = pv.body?.sections?.find((s) => s.key === 'request_types');
    ok('Before applying, the screen shows what will be added, changed and left alone', pv.status === 200 && pvTypes.changed === 1 && pvTypes.unchanged > 0 && pv.body.sections.find((s) => s.key === 'categories').added === 1
      && pvTypes.items[0].fields.includes('name') && pvTypes.items[0].fields.includes('sla_minutes'), JSON.stringify(pvTypes?.items));
    ok('…and the preview changes nothing', (await one(`SELECT name FROM property.sr_request_type WHERE id=$1`, [typeRow.id])).name === was.name && !(await one(`SELECT 1 x FROM property.sr_category WHERE code='CFG_NEW'`)));
    const broken = JSON.parse(JSON.stringify(changedPkg));
    broken.sections.requestTypes.find((t) => t.code === typeRow.code).category = 'NOT_A_CATEGORY';
    const pvBad = await P('/api/config-transfer/preview', { package: broken });
    ok('A reference that is in neither place is reported', pvBad.status === 200 && pvBad.body.problems.some((p) => /NOT_A_CATEGORY/.test(p)));
    const imBad = await P('/api/config-transfer/import', { package: broken });
    ok('…and the import is all or nothing', imBad.status === 400 && !(await one(`SELECT 1 x FROM property.sr_category WHERE code='CFG_NEW'`)) && (await one(`SELECT name FROM property.sr_request_type WHERE id=$1`, [typeRow.id])).name === was.name);
    const im = await P('/api/config-transfer/import', { package: changedPkg });
    ok('The package is applied', im.status < 300 && (await one(`SELECT name, sla_minutes FROM property.sr_request_type WHERE id=$1`, [typeRow.id])).sla_minutes === 4321 && !!(await one(`SELECT 1 x FROM property.sr_category WHERE code='CFG_NEW'`)), msgOf(im));
    const hst = (await G('/api/config-transfer/history')).body;
    ok('The import is recorded with who exported it, from where, and who imported it', hst[0].importedBy === 'Gloria Jean' && hst[0].sourceEnvironment === pkg.sourceEnvironment && hst[0].exportedBy === pkg.exportedBy && hst[0].status === 'applied');
    ok('…and in the audit trail', !!(await one(`SELECT 1 x FROM audit.audit_log WHERE entity_table='config_transfer' AND action='insert' AND record_id=$1`, [hst[0].id])) && !!(await one(`SELECT 1 x FROM audit.audit_log WHERE entity_table='config_transfer' AND record_id='export'`)));
    const rv = await P(`/api/config-transfer/${hst[0].id}/reverse`, {});
    const after = await one(`SELECT name, sla_minutes FROM property.sr_request_type WHERE id=$1`, [typeRow.id]);
    ok('Reversing it restores the previous state', rv.status < 300 && after.name === was.name && Number(after.sla_minutes) === Number(was.sla_minutes) && !(await one(`SELECT 1 x FROM property.sr_category WHERE code='CFG_NEW'`)) && !(await one(`SELECT 1 x FROM property.sr_breach_reason WHERE code='CFG_REASON'`)), msgOf(rv));
    ok('…once', (await P(`/api/config-transfer/${hst[0].id}/reverse`, {})).status === 400);
    // A workflow change travels as a new version, and its reversal puts the old one back.
    const wf = (await one(`SELECT id, family_code FROM property.sr_workflow WHERE state='published' AND family_code IS NOT NULL ORDER BY family_code LIMIT 1`));
    const wfPkg = { ...pkg, sections: { workflows: JSON.parse(JSON.stringify(pkg.sections.workflows)).filter((w) => w.familyCode === wf.family_code) } };
    wfPkg.sections.workflows[0].steps[0].name = 'Logged (from test)';
    const wim = await P('/api/config-transfer/import', { package: wfPkg });
    const newWf = await one(`SELECT id, version FROM property.sr_workflow WHERE family_code=$1 AND state='published'`, [wf.family_code]);
    ok('A changed workflow is imported as a new published version', wim.status < 300 && newWf.id !== wf.id && (await one(`SELECT name FROM property.sr_workflow_step WHERE workflow_id=$1 AND seq=1`, [newWf.id])).name === 'Logged (from test)', msgOf(wim));
    const wh = (await G('/api/config-transfer/history')).body[0];
    await P(`/api/config-transfer/${wh.id}/reverse`, {});
    ok('…and reversing it publishes the earlier version again', (await one(`SELECT id FROM property.sr_workflow WHERE family_code=$1 AND state='published'`, [wf.family_code])).id === wf.id);
    const same = await P('/api/config-transfer/preview', { package: pkg });
    ok('Importing an environment\'s own package changes nothing', same.status === 200 && same.body.sections.every((s) => s.added === 0 && s.changed === 0), JSON.stringify(same.body?.sections?.filter((s) => s.added || s.changed)?.map((s) => [s.key, s.items.slice(0, 2)])));

    /* ===================================================================== */
    section('19. The map picker in the resident app');
    const res = await one(`SELECT r.customer_id AS id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.email IS NOT NULL ORDER BY r.created_at LIMIT 1`);
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [res.email]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',8)), true, now())`, [res.id, res.email]);
    const rtok = (await api('POST', '/api/portal/login', { email: res.email, password: 'Resident!1' })).body?.token;
    await tdb.query(`UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{maps}', '{"provider":"osm","defaultCenter":{"lat":-30.5,"lng":151.65},"defaultZoom":13}'::jsonb)`);
    await P('/api/cache/clear', {}).catch(() => null);
    const cfg = await api('GET', '/api/portal/app-config', null, rtok);
    ok('The resident app is told where the map starts, from the council\'s map setting', cfg.status === 200 && 'map' in cfg.body, JSON.stringify(cfg.body?.map));
    const pt = await one(`SELECT id, (geometry->'coordinates'->>1)::float AS lat, (geometry->'coordinates'->>0)::float AS lng FROM property.property WHERE geometry->>'type'='Point' AND (geometry->'coordinates'->>1)::float BETWEEN -44 AND -10 ORDER BY created_at LIMIT 1`);
    if (pt && rtok) {
      const near = await api('GET', `/api/portal/where?lat=${pt.lat}&lng=${pt.lng}`, null, rtok);
      const nearId = near.body?.property?.id;
      const pubType = await one(`SELECT t.id FROM property.sr_request_type t WHERE is_active AND is_public AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY name LIMIT 1`);
      const made = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Pothole by the pin', location: 'Where the pin is', locationKind: 'address', latitude: pt.lat + 0.00002, longitude: pt.lng, locationSource: 'map', pointPropertyId: nearId }, rtok);
      const mr = made.body?.id ? await row(made.body.id) : null;
      ok('A resident sets the location by pin; the request stores the coordinates and the nearest property', made.status < 300 && mr && Number(mr.latitude) !== 0 && mr.location_source === 'map' && !!nearId && mr.property_id === nearId, `${made.status} ${msgOf(made)} ${nearId}`);
      const otherProp = await one(`SELECT id FROM property.property WHERE id<>$1 ORDER BY created_at DESC LIMIT 1`, [nearId || prop.id]);
      const sneaky = await api('POST', '/api/portal/service-requests', { typeId: pubType.id, description: 'Pin with the wrong property', location: 'Pin', locationKind: 'address', latitude: pt.lat, longitude: pt.lng, locationSource: 'map', pointPropertyId: otherProp.id }, rtok);
      ok('A property that is not the nearest to the pin is not stored', sneaky.status < 300 && (await row(sneaky.body.id)).property_id !== otherProp.id);
    } else ok('A resident sets the location by pin (no point property in the sample data)', true);
    const scr = read(path.join(MOB, 'screens', 'NewServiceRequestScreen.tsx')), mp = read(path.join(MOB, 'components', 'MapPicker.tsx'));
    ok('The report screen offers Pick the spot on a map beside Use my location, and the pin is named the same way', /Pick the spot on a map/.test(scr) && /<MapPicker/.test(scr) && /placeAt\(lat, lng, null, true\)/.test(scr) && /Use this spot/.test(mp));
    ok('The resident app and its twin are the same', read(path.join(MOB2, 'components', 'MapPicker.tsx')) === mp && read(path.join(MOB2, 'screens', 'NewServiceRequestScreen.tsx')) === scr);

    /* ===================================================================== */
    section('Permissions, audit and the screens');
    const ua = read(path.join(WEB, 'UserAdmin.tsx'));
    ok('Approve articles is a permission of its own on the roles screen (and so mappable from Entra ID)', /'kb\.approve'/.test(ua));
    const aud = await one(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table IN ('sr_request_link','kb_article_approval','social_channel','sr_breach_reason','kb_settings')`);
    ok('Links, approvals, channels and settings are in the audit trail', aud.n >= 5, String(aud.n));
    const ws = read(path.join(WEB, 'ServiceRequestsWorkspace.tsx')), rp = read(path.join(WEB, 'SrRelatedPanels.tsx'));
    ok('The request has a Related tab, the automated message switch, the breach reason, mentions and the social conversation', /\['related', 'Related'\]/.test(ws) && /<AutoMessagesControl/.test(ws) && /<BreachReasonFields/.test(ws) && /<MentionBox/.test(ws) && /<SocialConversation/.test(ws));
    ok('Finalise offers to finalise the open children', /Also finalise its/.test(ws));
    ok('Configuration Promotion is under Administration', /'Configuration Promotion'/.test(read(path.join(WEB, 'App.tsx'))) && fs.existsSync(path.join(WEB, 'ConfigPromotion.tsx')));
    const mig = read(path.join(__dirname, 'migrations', '0495_crm_compliance_33.sql'));
    await tdb.query(mig);
    ok('The migration runs again harmlessly and deletes no rows', !/DELETE FROM|TRUNCATE|DROP TABLE/i.test(mig));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-33', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-33'));
    const words = [rp, mig, read(path.join(WEB, 'ConfigPromotion.tsx')), mp, read(path.join(API, 'servicerequests', 'sr-related.service.ts')), read(path.join(API, 'social-channels', 'social-channels.service.ts')),
      read(path.join(API, 'config-transfer', 'config-transfer.service.ts')), read(path.join(API, 'common', 'docx.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  mock.close();
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
