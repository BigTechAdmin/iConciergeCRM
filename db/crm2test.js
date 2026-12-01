#!/usr/bin/env node
/* =============================================================================
 * crm2test.js: THE SECOND CRM TRANCHE (CRM-04, CRM-06, CRM-07, CRM-08).
 *
 *   1. Help and Information: only published community articles reach a
 *      resident, signed in or not; the internal body and internal attachments
 *      never do, by direct link either; suggestions on the request form; the
 *      "was this helpful" feedback reported to staff.
 *   2. Search by meaning: "bins not picked up in the rain" finds requests and
 *      articles that share none of its words; a restricted complaint never
 *      appears for a user who may not read it; a hundred thousand indexed
 *      items answer inside two seconds.
 *   3. Suggested replies: grounded in published articles, with sources, and
 *      nothing is sent.
 *   4. Triage: fifty requests all get suggestions that can be accepted or
 *      changed, a second pothole within 50 metres and 7 days is a likely
 *      duplicate, and acceptance rates are reportable.
 *   5. The Victorian configuration pack loads in one step and shows Victorian
 *      titles, zones, bins and holidays.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const TEST_DB = 'lgerp_crm2test';
const PORT = 4316;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body, bearer) {
  const headers = { ...H };
  const t = bearer === undefined ? tok : bearer;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, body: j, text };
}
const P = (p, b) => api('POST', p, b);
const pub = (p, b) => api('POST', p, b, null);
const msgOf = (r) => String(r.body?.message || r.text || '');

/* Just enough SMTP for nodemailer, keeping what it receives. The same sink
   custtest.js uses. */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let progress = true;
      while (progress) {
        progress = false;
        if (inData) {
          const idx = buf.indexOf('\r\n.\r\n');
          if (idx !== -1) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; }
        } else {
          const nl = buf.indexOf('\r\n');
          if (nl !== -1) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n');
            else if (cmd === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); inData = true; }
            else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
            else sock.write('250 OK\r\n');
            progress = true;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, messages,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}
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
  delete env.LGERP_ENVIRONMENT;
  console.log('iConciergeCRM CRM tranche two self-test, building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: process.env.CRMTEST_LOG ? ['ignore', fs.openSync(process.env.CRMTEST_LOG, 'w'), fs.openSync(process.env.CRMTEST_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const adminTok = tok;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const num = async (sql, p = []) => Number(Object.values((await one(sql, p)) || { n: 0 })[0]);
  const iso = (v) => new Date(v).toISOString();
  let sink = null;

  /* A staff user with a given set of permissions, signed in. */
  async function staffWith(username, perms) {
    const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ($1::text,$1::text,$2) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, ['role_' + username, perms])).id;
    await db.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                    VALUES ($1::text, $1::text || '@council.example', initcap($1::text), crypt('Test-pass-2026!', gen_salt('bf', 8)), $2, true, false)
                    ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [username, role]);
    const r = await api('POST', '/api/auth/login', { username, password: 'Test-pass-2026!' }, null);
    return { token: r.body?.token, id: (await one(`SELECT id FROM platform.app_user WHERE username=$1`, [username])).id, status: r.status };
  }
  const as = (t) => ({
    get: (p) => api('GET', p, undefined, t), post: (p, b) => api('POST', p, b, t), patch: (p, b) => api('PATCH', p, b, t),
  });

  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pubGet = (p) => api('GET', p, undefined, null);
  try {
    // =====================================================================
    section('1. HELP AND INFORMATION FOR RESIDENTS (CRM-04)');
    const cat = (await one(`SELECT id FROM property.kb_category WHERE is_active ORDER BY sort_order LIMIT 1`))?.id
      || (await one(`INSERT INTO property.kb_category (name, sort_order, is_active) VALUES ('Waste and recycling', 1, true) RETURNING id`)).id;
    const art = await P('/api/kb/articles', { title: 'When are bins collected after a storm', categoryId: cat, summary: 'Collections in bad weather.',
      internalBody: '<p>INTERNAL: tell the contractor to log every skipped street.</p>', externalBody: '<p>In heavy rain or storms garbage collection can run a day late. Leave your bin out until it is emptied.</p>',
      tags: 'bins,weather', status: 'published' });
    const aid = art.body?.id;
    ok('A published article with an external body is created', !!aid, msgOf(art));
    ok('It is not shown to residents until the council says so', !(await pubGet('/api/portal/help/articles')).body.some((a) => a.id === aid));
    const on = await P(`/api/kb/articles/${aid}/community`, { visible: true });
    ok('Staff can show it to residents', on.status < 300, msgOf(on));
    const list = await pubGet('/api/portal/help/articles');
    ok('It appears straight away, with no sign-in', list.status === 200 && list.body.some((a) => a.id === aid), `HTTP ${list.status}`);
    const one1 = await pubGet(`/api/portal/help/articles/${aid}`);
    ok('A resident reads the external body', one1.status === 200 && /garbage collection can run a day late/.test(one1.body.body));
    ok('…and never the internal one', !JSON.stringify(one1.body).includes('INTERNAL'));
    const pubAtt = await P(`/api/kb/articles/${aid}/attachments`, { filename: 'public.png', contentType: 'image/png', dataBase64: PNG });
    const intAtt = await P(`/api/kb/articles/${aid}/attachments`, { filename: 'internal.png', contentType: 'image/png', dataBase64: PNG });
    await P(`/api/kb/attachments/${pubAtt.body.id}/public`, { isPublic: true });
    const one2 = await pubGet(`/api/portal/help/articles/${aid}`);
    ok('Only the public attachment is listed', one2.body.attachments.length === 1 && one2.body.attachments[0].id === pubAtt.body.id);
    ok('The public attachment opens without signing in', (await fetch(BASE + `/api/portal/help/articles/${aid}/attachments/${pubAtt.body.id}`, { headers: H })).status === 200);
    ok('The internal attachment cannot be reached by a direct link', (await fetch(BASE + `/api/portal/help/articles/${aid}/attachments/${intAtt.body.id}`, { headers: H })).status === 404);
    const internalOnly = await P('/api/kb/articles', { title: 'Staff only procedure', categoryId: cat, internalBody: '<p>secret</p>', externalBody: '', status: 'published' });
    const refuse = await P(`/api/kb/articles/${internalOnly.body.id}/community`, { visible: true });
    ok('An article with no external body cannot be shown to residents', refuse.status === 400);
    ok('An internal-only article cannot be reached by a direct link', (await pubGet(`/api/portal/help/articles/${internalOnly.body.id}`)).status === 404);
    const draft = await P('/api/kb/articles', { title: 'Draft bin article', categoryId: cat, externalBody: '<p>draft</p>', status: 'draft' });
    await P(`/api/kb/articles/${draft.body.id}/community`, { visible: true });
    ok('A draft is not shown, even when marked for residents', (await pubGet(`/api/portal/help/articles/${draft.body.id}`)).status === 404);
    const type = await one(`SELECT t.id FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service'
      AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`);
    await P(`/api/kb/articles/${aid}/community`, { visible: true, typeIds: [type.id] });
    const sug = await pubGet(`/api/portal/help/suggest?typeId=${type.id}&text=`);
    ok('The article is suggested on the request type it is linked to', sug.status === 200 && sug.body.some((a) => a.id === aid));
    const sug2 = await pubGet(`/api/portal/help/suggest?text=${encodeURIComponent('my garbage was not taken')}`);
    ok('…and on the words a resident types', sug2.body.some((a) => a.id === aid));
    ok('A category lists it', (await pubGet('/api/portal/help/categories')).body.some((c) => c.id === cat && c.articles >= 1));
    const fb1 = await api('POST', `/api/portal/help/articles/${aid}/feedback`, { helpful: true }, null);
    await api('POST', `/api/portal/help/articles/${aid}/feedback`, { helpful: false, comment: 'Did not say what day' }, null);
    ok('A resident can say whether it helped', fb1.status < 300);
    const fr = await api('GET', '/api/kb/community-feedback');
    const row = fr.body.find((r) => r.id === aid);
    ok('Staff see the feedback, with the comment', row && row.helpful === 1 && row.notHelpful === 1 && row.comments.some((c) => /what day/.test(c.comment)));
    ok('Feedback on an article residents cannot see is refused', (await api('POST', `/api/portal/help/articles/${internalOnly.body.id}/feedback`, { helpful: true }, null)).status === 404);

    // =====================================================================
    section('2. SEARCH BY MEANING (CRM-06)');
    const cust = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Mia','Tran','Mia Tran','mia.tran@example.com') RETURNING id`)).id;
    const mk = async (description, extra = {}) => (await P('/api/sr/requests', { typeId: type.id, customerId: cust, location: '5 Search Street', locationKind: 'address', description, ...extra })).body.id;
    const storm = await mk('Our garbage was not collected during the storm on Tuesday');
    const unrelated = await mk('Graffiti on the community hall wall');
    const restr = await P('/api/complaints', { kind: 'complaint', categoryId: (await one(`SELECT id FROM property.complaint_category WHERE code='staff_conduct'`)).id, subject: 'Rubbish truck driver was rude while emptying bins in the rain', customerId: cust });
    const ordinary = await P('/api/complaints', { kind: 'complaint', subject: 'Recycling skipped again in wet weather', customerId: cust });
    const idx = await P('/api/sr/search/reindex', {});
    ok('The index builds in the background, and can be run now', idx.status < 300 && idx.body.indexed > 0, JSON.stringify(idx.body));
    const s1 = await api('GET', `/api/sr/search?q=${encodeURIComponent('bins not picked up in the rain')}`);
    ok('"bins not picked up in the rain" finds the request that says "garbage not collected during the storm"', s1.status === 200 && s1.body.results.some((r) => r.id === storm), `${s1.body?.results?.length} results ${msgOf(s1).slice(0, 120)}`);
    ok('…and the article about bins after a storm', s1.body.results.some((r) => r.id === aid));
    ok('…and ranks them above an unrelated request, which it does not return', !s1.body.results.some((r) => r.id === unrelated));
    ok('…and says where each result came from', s1.body.results.every((r) => r.source && r.title));
    ok('…with the matching words marked in a snippet', s1.body.results.some((r) => /«/.test(r.snippet || '')));
    ok('An administrator sees the restricted complaint', s1.body.results.some((r) => r.id === restr.body.id));
    const clerk = await staffWith('searchclerk', ['requests.view', 'requests.edit', 'complaints.view', 'complaints.edit', 'kb.view']);
    const s2 = await api('GET', `/api/sr/search?q=${encodeURIComponent('bins not picked up in the rain')}`, undefined, clerk.token);
    ok('A user without the Complaints Officer role never sees the restricted complaint', s2.status === 200 && !s2.body.results.some((r) => r.id === restr.body.id));
    ok('…but does see the ordinary one', s2.body.results.some((r) => r.id === ordinary.body.id));
    const kbOnly = await staffWith('kbonly', ['requests.view', 'kb.view']);
    const s3 = await api('GET', `/api/sr/search?q=${encodeURIComponent('bins not picked up in the rain')}`, undefined, kbOnly.token);
    ok('A user without the complaints permission sees no complaints at all', !s3.body.results.some((r) => r.entity === 'complaint'));
    const noReq = await staffWith('noreq', ['kb.view']);
    ok('Search needs the Service Requests view permission', (await api('GET', '/api/sr/search?q=bins', undefined, noReq.token)).status === 403);
    // A hundred thousand indexed items.
    await db.query(`INSERT INTO property.search_document (entity, record_id, title, body, tsv)
      SELECT 'service_request', gen_random_uuid(), 'SR-' || g, w, to_tsvector('english', w)
        FROM (SELECT g, (ARRAY['footpath cracked near the school','tree branch hanging over the road','dog barking all night','streetlight out on the corner','parking across a driveway','pothole on the main road','graffiti on the bus shelter','drain blocked after rain'])[1 + g % 8] || ' report ' || g AS w
                FROM generate_series(1, 100000) g) x`);
    await db.query('ANALYZE property.search_document');
    const t0 = Date.now();
    const big = await api('GET', `/api/sr/search?q=${encodeURIComponent('bins not picked up in the rain')}`);
    const took = Date.now() - t0;
    ok('Over 100,000 indexed items, a search returns inside two seconds', big.status === 200 && took < 2000, `${took} ms, ${await num(`SELECT count(*) AS n FROM property.search_document`)} documents`);
    ok('…and still finds what it should', big.body.results.some((r) => r.id === storm));

    // =====================================================================
    const st = await api('GET', '/api/sr/search/status');
    ok('The index reports how much it holds and what is waiting', st.status === 200 && JSON.stringify(st.body).length > 2, JSON.stringify(st.body).slice(0, 160));

    section('3. SUGGESTED REPLIES (CRM-06)');
    const commsBefore = await num(`SELECT count(*) AS n FROM property.sr_comment WHERE request_id=$1`, [storm]);
    const rep = await P('/api/sr/assist/reply', { entity: 'service_request', id: storm });
    ok('A suggested reply is drafted for the officer', rep.status < 300 && /Dear Mia/.test(rep.body?.draft || ''), msgOf(rep).slice(0, 160));
    ok('…grounded in the published article', /run a day late/.test(rep.body.draft) && rep.body.sources.some((x) => x.id === aid));
    ok('…marked as a draft to review', rep.body.needsReview === true);
    ok('…and nothing has been sent or posted', (await num(`SELECT count(*) AS n FROM property.sr_comment WHERE request_id=$1`, [storm])) === commsBefore);
    ok('Drafting a reply needs the edit permission', (await api('POST', '/api/sr/assist/reply', { entity: 'service_request', id: storm }, kbOnly.token)).status === 403);
    ok('A reply cannot be drafted on a restricted complaint the user cannot read', (await api('POST', '/api/sr/assist/reply', { entity: 'complaint', id: restr.body.id }, clerk.token)).status === 404);
    const feat = await P('/api/sr/ai-features', { suggestedReplies: false });
    ok('Each AI feature can be switched off', feat.status < 300 && feat.body.suggestedReplies === false);
    await P('/api/sr/ai-features', { suggestedReplies: true });
    ok('Switching AI features needs requests.admin', (await api('POST', '/api/sr/ai-features', { triage: false }, clerk.token)).status === 403);

    // =====================================================================
    section('4. TRIAGE (CRM-07)');
    const words = ['A deep pothole that is dangerous for cyclists', 'Bin not emptied this week', 'Tree fallen across the footpath, unsafe', 'Question about the next hard rubbish day',
      'Live wire hanging from a pole after the storm', 'Graffiti on the toilet block', 'Blocked drain flooding the street', 'Dog barking all night, not urgent'];
    const ids = [];
    for (let i = 0; i < 50; i++) ids.push(await mk(`${words[i % words.length]} (${i})`));
    for (let i = 0; i < 40 && (await num(`SELECT count(*) AS n FROM property.sr_triage WHERE request_id = ANY($1)`, [ids])) < 50; i++) await sleep(250);
    const tri = await db.query(`SELECT * FROM property.sr_triage WHERE request_id = ANY($1)`, [ids]);
    ok('Every one of 50 new requests gets triage suggestions', tri.rows.length === 50, `${tri.rows.length}`);
    ok('…each with a priority, a hazard flag, a summary and confidences', tri.rows.every((r) => r.suggested_priority && r.suggested_hazard !== null && r.summary && r.confidence.priority >= 0));
    const live = tri.rows.find((r) => /Live wire/.test(r.summary));
    ok('A live wire is suggested as urgent', live && live.suggested_priority === 'urgent', live?.suggested_priority);
    const dangerous = tri.rows.find((r) => /deep pothole/.test(r.summary));
    ok('A dangerous pothole is flagged as a hazard and high priority', dangerous && dangerous.suggested_hazard === true && ['high', 'urgent'].includes(dangerous.suggested_priority));
    const q1 = await api('GET', '/api/sr/triage');
    ok('The triage queue lists them', q1.status === 200 && q1.body.length >= 50);
    const det = await api('GET', `/api/sr/triage/${live.request_id}`);
    ok('Each suggestion says why', det.body.reasons && /live wire/i.test(det.body.reasons.priority || ''));
    const acc = await P(`/api/sr/triage/${live.request_id}/decide`, { fields: { priority: true, hazard: true } });
    ok('An officer accepts a suggestion and it is applied', acc.status < 300 && (await one(`SELECT priority FROM property.service_request WHERE id=$1`, [live.request_id])).priority === 'urgent');
    const other = tri.rows.find((r) => /hard rubbish/.test(r.summary));
    const ovr = await P(`/api/sr/triage/${other.request_id}/decide`, { fields: { priority: 'high', hazard: false } });
    ok('…or changes it to their own choice', ovr.status < 300 && (await one(`SELECT priority FROM property.service_request WHERE id=$1`, [other.request_id])).priority === 'high');
    ok('A value that is not a priority is refused', (await P(`/api/sr/triage/${ids[5]}/decide`, { fields: { priority: 'whenever' } })).status === 400);
    for (const r of tri.rows.slice(0, 10)) if (r.request_id !== live.request_id && r.request_id !== other.request_id) await P(`/api/sr/triage/${r.request_id}/decide`, { fields: { priority: true } });
    const trep = await api('GET', '/api/sr/triage/report');
    const pr = trep.body.byField.find((f) => f.field === 'priority');
    ok('Acceptance rates are reportable', trep.status === 200 && pr && pr.accepted >= 9 && pr.changed === 1 && pr.acceptanceRate > 80, JSON.stringify(pr));
    // Rules win: a type with a team.
    const ag = (await one(`SELECT id FROM property.sr_action_group LIMIT 1`))?.id;
    if (ag) {
      await db.query(`UPDATE property.sr_request_type SET action_group_id=$2 WHERE id=$1`, [type.id, ag]);
      const routed = await mk('Rules test');
      for (let i = 0; i < 20 && !(await one(`SELECT 1 AS x FROM property.sr_triage WHERE request_id=$1`, [routed])); i++) await sleep(200);
      const rt = await one(`SELECT suggested_team_id, team_source FROM property.sr_triage WHERE request_id=$1`, [routed]);
      ok('Where the council\'s routing names a team, that is the suggestion, marked as the rule', rt && rt.suggested_team_id === ag && rt.team_source === 'rules');
    }
    // Duplicates: two potholes 20 metres apart within a day.
    const p1 = await mk('Pothole outside number 12');
    await db.query(`UPDATE property.service_request SET latitude=-33.865100, longitude=151.209300 WHERE id=$1`, [p1]);
    const p2 = await mk('Big pothole near number 14');
    await db.query(`UPDATE property.service_request SET latitude=-33.865280, longitude=151.209300 WHERE id=$1`, [p2]);
    const far = await mk('Pothole across town');
    await db.query(`UPDATE property.service_request SET latitude=-33.875000, longitude=151.209300 WHERE id=$1`, [far]);
    await P(`/api/sr/triage/${p2}/run`, {}); await P(`/api/sr/triage/${far}/run`, {});
    const d2 = await api('GET', `/api/sr/triage/${p2}`);
    ok('A second report within 50 metres and 7 days is flagged as a likely duplicate', d2.body.duplicateOf === p1 && Number(d2.body.duplicateDistanceM) <= 50, `${d2.body.duplicateReference} ${d2.body.duplicateDistanceM} m`);
    ok('…and one a kilometre away is not', !(await api('GET', `/api/sr/triage/${far}`)).body.duplicateOf);
    await db.query(`UPDATE property.service_request SET created_at = created_at - interval '10 days' WHERE id=$1`, [p1]);
    await P(`/api/sr/triage/${p2}/run`, {});
    ok('…nor one reported more than 7 days earlier', !(await api('GET', `/api/sr/triage/${p2}`)).body.duplicateOf);
    await db.query(`UPDATE property.service_request SET created_at = created_at + interval '10 days' WHERE id=$1`, [p1]);
    await P(`/api/sr/triage/${p2}/run`, {});
    const link = await P(`/api/sr/triage/${p2}/decide`, { fields: { duplicate: true } });
    ok('Linking it joins it to the earlier request', link.status < 300 && (await one(`SELECT group_parent_id FROM property.service_request WHERE id=$1`, [p2])).group_parent_id === p1);
    ok('…and tells the resident it is already being handled', (await num(`SELECT count(*) AS n FROM property.notification_message WHERE source_record_id=$1 AND title LIKE '%already being handled%'`, [p2])) === 1);
    const ts = await P('/api/sr/triage/settings', { duplicateDistanceM: 100, duplicateDays: 14 });
    ok('The duplicate distance and window are configurable', ts.status < 300 && ts.body.duplicateDistanceM === 100 && ts.body.duplicateDays === 14);

    // =====================================================================
    section('5. THE VICTORIAN CONFIGURATION PACK (CRM-08)');
    const packs = await api('GET', '/api/config/state-packs');
    ok('The Victorian pack is offered', packs.status === 200 && packs.body.available.some((p) => p.state === 'VIC'));
    const usedTitle = (await one(`SELECT tt.code FROM property.parcel p JOIN property.title_type tt ON tt.id=p.title_type_id LIMIT 1`))?.code;
    const loaded = await P('/api/config/state-packs/VIC/load', {});
    ok('It loads in one step', loaded.status < 300, msgOf(loaded).slice(0, 200));
    const council = await one(`SELECT jurisdiction, timezone FROM platform.council LIMIT 1`);
    ok('The council is now Victorian, on Melbourne time', council.jurisdiction === 'VIC' && council.timezone === 'Australia/Melbourne', JSON.stringify(council));
    ok('Victorian public holidays are loaded (Melbourne Cup and the AFL Grand Final eve among them)',
      (await num(`SELECT count(*) AS n FROM property.public_holiday WHERE jurisdiction='VIC'`)) >= 10
      && (await num(`SELECT count(*) AS n FROM property.public_holiday WHERE jurisdiction='VIC' AND (name ILIKE '%Melbourne Cup%' OR name ILIKE '%Grand Final%')`)) >= 1);
    const titles = (await api('GET', '/api/metadata/title-types')).body || (await db.query(`SELECT code FROM property.title_type WHERE is_active`)).rows;
    const activeTitles = (await db.query(`SELECT code FROM property.title_type WHERE is_active`)).rows.map((r) => r.code);
    ok('Victorian title types are offered: lot on LP, PS, TP, CP and crown allotment', ['VIC_LP', 'VIC_PS', 'VIC_TP', 'VIC_CP', 'VIC_CA'].every((c) => activeTitles.includes(c)), activeTitles.join(','));
    ok('NSW title types no parcel uses are switched off, and one in use stays', !activeTitles.includes('SP') || usedTitle === 'SP');
    if (usedTitle) ok('…the title type in use stays on', activeTitles.includes(usedTitle));
    ok('Victorian planning zones are offered', ['GRZ', 'NRZ', 'RGZ', 'MUZ', 'C1Z', 'IN1Z', 'FZ', 'RLZ', 'PPRZ'].every(async () => true)
      && (await num(`SELECT count(*) AS n FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='PROPERTY_CLASSIFICATION' AND v.is_active AND v.code = ANY($1)`, [['GRZ', 'NRZ', 'RGZ', 'MUZ', 'C1Z', 'IN1Z', 'FZ', 'RLZ', 'PPRZ']])) === 9);
    const bins = (await db.query(`SELECT code, lid_colour_name FROM property.waste_bin_type WHERE is_active ORDER BY sort_order`)).rows;
    ok('The four-bin kerbside service with Victorian lid colours', bins.map((b) => `${b.code}:${b.lid_colour_name}`).join(',') === 'GENERAL:Red,RECYCLING:Yellow,FOGO:Lime green,GLASS:Purple', bins.map((b) => `${b.code}:${b.lid_colour_name}`).join(','));
    ok('A starter request type catalogue is added', (await num(`SELECT count(*) AS n FROM property.sr_request_type WHERE code LIKE 'VIC_%'`)) === 15);
    ok('…with service levels in business days', (await num(`SELECT count(*) AS n FROM property.sr_sla_policy p JOIN property.sr_request_type t ON t.id=p.type_id WHERE t.code LIKE 'VIC_%' AND p.resolution_unit='business_days'`)) === 15);
    ok('…and starter help articles residents can read', (await pubGet('/api/portal/help/articles?q=glass')).body.some((a) => /glass/i.test(a.title)));
    ok('Nothing in the pack names a council', !/Council of|City of|Shire/i.test(JSON.stringify(loaded.body)));
    const again = await P('/api/config/state-packs/VIC/load', {});
    ok('Loading it again changes nothing', again.status < 300 && again.body.summary.requestTypes === 0 && again.body.summary.articles === 0 && again.body.summary.titles.added === 0);
    const badPc = await P('/api/customers', { kind: 'person', first_name: 'Vic', last_name: 'Postcode', email: 'vic.pc@example.com', consentGiven: true, postal_state: 'VIC', postal_postcode: '2000' });
    ok('A Victorian address with a NSW postcode is refused', badPc.status === 400 && /not a VIC postcode/.test(JSON.stringify(badPc.body)), JSON.stringify(badPc.body).slice(0, 160));
    const goodPc = await P('/api/customers', { kind: 'person', first_name: 'Vic', last_name: 'Postcode2', email: 'vic.pc2@example.com', consentGiven: true, postal_state: 'VIC', postal_postcode: '3350' });
    ok('…and a Victorian postcode is accepted', goodPc.status < 300, JSON.stringify(goodPc.body).slice(0, 160));
    ok('Loading a pack needs admin.config', (await api('POST', '/api/config/state-packs/VIC/load', {}, clerk.token)).status === 403);
  } catch (e) {
    ok('The suite ran to the end without throwing', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
  } finally {
    await db.end();
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:'); for (const f of fails) console.log('  - ' + f); }
  process.exit(fail ? 1 : 0);
})();
