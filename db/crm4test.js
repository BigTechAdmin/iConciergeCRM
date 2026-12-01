#!/usr/bin/env node
/* =============================================================================
 * crm4test.js: THE SURVEY AFTER A REQUEST (CRM-10), OUTBOUND WEBHOOKS AND SAML
 * 2.0 SINGLE SIGN ON (CRM-16), EMAIL IN (CRM-09), VICTORIAN PRIVACY (CRM-12)
 * AND THE ASSISTANT (CRM-15).
 *
 *   Surveys: a finalised request triggers exactly one survey, even finalised
 *   twice; the link opens with no sign in and works once; a forged or changed
 *   link is refused; a low score becomes a follow up for the team leader;
 *   excluded types and sampling are honoured; results reach the request,
 *   the customer and the report by type, team and officer.
 *
 *   Webhooks: a subscribed endpoint receives a signed event within ten seconds
 *   of a status change, and is tried again after a failure; the payload names
 *   no resident; the delivery log shows every attempt.
 *
 *   SAML: a test identity provider (a key and certificate made for the run)
 *   signs a response; staff sign in through it, roles follow groups; a changed
 *   response, a wrapped signature, the wrong audience, an expired one, one
 *   that answers no sign-in here, and a replay are all refused.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const TEST_DB = 'lgerp_crm4test';
const PORT = 4318;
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
const read = (p) => { try { return require('fs').readFileSync(require('path').join(__dirname, '..', p), 'utf8'); } catch { return ''; } };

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
  console.log('iConciergeCRM CRM surveys, webhooks and SAML self-test, building a throwaway test database…');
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
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_PUBLIC_URL: BASE, WEBHOOK_POLL_MS: '1000' }, stdio: process.env.CRMTEST_LOG ? ['ignore', fs.openSync(process.env.CRMTEST_LOG, 'w'), fs.openSync(process.env.CRMTEST_LOG, 'a')] : 'ignore' });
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

  const http = require('http');
  const os = require('os');
  const zlib = require('zlib');
  try {
    // =========================================================================
    section('1. A FINISHED REQUEST GETS EXACTLY ONE SURVEY');
    const typeId = (await one(`SELECT t.id FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service'
                                 AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`)).id;
    const leader = (await one(`INSERT INTO platform.app_user (username, email, display_name, password_hash, is_active, must_change_password)
                                VALUES ('team.leader','team.leader@council.example','Terry Leader', crypt('Test-pass-2026!', gen_salt('bf', 8)), true, false) RETURNING id`)).id;
    const team = (await one(`INSERT INTO property.sr_action_group (code, name, email) VALUES ('SURVEY_TEAM','Survey Team','survey.team@council.example') RETURNING id`)).id;
    const cust = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Mia','Hart','Mia Hart','mia.hart@example.com') RETURNING id`)).id;
    const lodge = async (desc) => {
      const r = await P('/api/sr/requests', { typeId, customerId: cust, location: '4 Survey Street', locationKind: 'address', description: desc });
      if (r.status >= 300) throw new Error('lodge: ' + msgOf(r));
      await db.query(`UPDATE property.service_request SET action_group_id=$2 WHERE id=$1`, [r.body.id, team]);
      return r.body.id;
    };
    const finalise = (id) => P(`/api/sr/requests/${id}/status`, { statusCode: 'finalised', comment: 'Repaired by the crew.' });
    const sr1 = await lodge('A broken footpath outside number 4');
    ok('No survey is decided while the request is open', (await num(`SELECT count(*) AS n FROM property.sr_survey WHERE request_id=$1`, [sr1])) === 0);
    const fin = await finalise(sr1);
    ok('Finalising the request decides its survey', fin.status < 300 && (await num(`SELECT count(*) AS n FROM property.sr_survey WHERE request_id=$1`, [sr1])) === 1, msgOf(fin));
    await P(`/api/sr/requests/${sr1}/status`, { statusCode: 'investigation', note: 'Reopened' });
    await finalise(sr1);
    ok('…and finalising it again does not make a second one', (await num(`SELECT count(*) AS n FROM property.sr_survey WHERE request_id=$1`, [sr1])) === 1);
    const s1 = await one(`SELECT * FROM property.sr_survey WHERE request_id=$1`, [sr1]);
    ok('…waiting to be sent, against the team that handled it', s1.status === 'pending' && s1.action_group_id === team && s1.customer_id === cust);
    const sweep = await P('/api/sr/surveys/sweep', {});
    const s1b = await one(`SELECT * FROM property.sr_survey WHERE request_id=$1`, [sr1]);
    ok('The sweep sends it, once', sweep.status < 300 && s1b.status === 'sent' && !!s1b.nonce && !!s1b.expires_at, msgOf(sweep));
    await P('/api/sr/surveys/sweep', {});
    const notes = await db.query(`SELECT body FROM property.notification_message WHERE event_key='service_request.survey' AND source_record_id=$1`, [sr1]);
    ok('…as one notice to the customer, which reaches their email and SMS by their own choices', notes.rows.length === 1);
    const link = (/(https?:\/\/\S+\/api\/public\/survey\/(\S+))/.exec(notes.rows[0]?.body || '') || []);
    const token = link[2];
    ok('…carrying a signed link', !!token && /^srv\.DEMO\.\d+\.[0-9a-f-]{36}\.[\w-]+$/.test(token), token);

    section('2. THE LINK OPENS WITH NO SIGN IN, AND WORKS ONCE');
    const page = await fetch(`${BASE}/api/public/survey/${token}`);
    const html = await page.text();
    ok('The page opens with no sign in', page.status === 200 && /How did we go/.test(html) && /satisfaction/.test(html));
    ok('…and shows nothing about the person but the request', !/Mia|Hart|mia\.hart|Survey Street/.test(html));
    const forged = token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    ok('A link with a changed signature is refused', /not valid/.test(await (await fetch(`${BASE}/api/public/survey/${forged}`)).text()));
    const parts = token.split('.');
    const later = [parts[0], parts[1], String(Number(parts[2]) + 86400 * 30), parts[3], parts[4]].join('.');
    ok('…and so is one with its expiry pushed out', /not valid/.test(await (await fetch(`${BASE}/api/public/survey/${later}`)).text()));
    const form = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Council-Code': 'DEMO' }, body: new URLSearchParams(o).toString() });
    const missing = await (await fetch(`${BASE}/api/public/survey/${token}`, form({ comments: 'hello' }))).text();
    ok('A required question left out is asked again, and nothing is kept', /Please answer/.test(missing) && (await one(`SELECT status FROM property.sr_survey WHERE id=$1`, [s1.id])).status === 'sent');
    const sent = await (await fetch(`${BASE}/api/public/survey/${token}`, form({ satisfaction: '5', timeliness: '4', ease: '5', comments: 'Quick and friendly.' }))).text();
    ok('The answers are kept against the request', /Thank you/.test(sent));
    const s1c = await one(`SELECT * FROM property.sr_survey WHERE id=$1`, [s1.id]);
    ok('…with the score', s1c.status === 'responded' && Number(s1c.score) === 4.7 && s1c.answers.comments === 'Quick and friendly.' && !s1c.is_low, JSON.stringify(s1c.answers));
    ok('…and the link is spent: it now says the survey has been answered', /already been answered/.test(await (await fetch(`${BASE}/api/public/survey/${token}`)).text()));
    await fetch(`${BASE}/api/public/survey/${token}`, form({ satisfaction: '1' }));
    ok('…and answering again changes nothing', Number((await one(`SELECT score FROM property.sr_survey WHERE id=$1`, [s1.id])).score) === 4.7);
    ok('The headline rating also reaches the ratings screen', (await one(`SELECT rating FROM property.service_request WHERE id=$1`, [sr1])).rating === 5);

    const scfg = await api('GET', '/api/sr/surveys/config');
    ok('The survey settings list the questions, request types and teams', scfg.status === 200 && scfg.body.questions.length >= 4 && scfg.body.maxQuestions === 5);
    const slist = await api('GET', '/api/sr/surveys?status=responded');
    ok('The results list shows the answered survey', slist.status === 200 && slist.body.rows.some((x) => x.requestId === sr1));

    section('3. A LOW SCORE BECOMES A FOLLOW UP FOR THE TEAM LEADER');
    ok('Setting the team leader', (await P(`/api/sr/surveys/teams/${team}/leader`, { leaderUserId: leader })).status < 300);
    const sr2 = await lodge('Rubbish dumped in the lane');
    await finalise(sr2);
    await P(`/api/sr/surveys/requests/${sr2}/send`, {});
    const body2 = (await one(`SELECT body FROM property.notification_message WHERE event_key='service_request.survey' AND source_record_id=$1`, [sr2])).body;
    const token2 = /\/api\/public\/survey\/(\S+)/.exec(body2)[1];
    await fetch(`${BASE}/api/public/survey/${token2}`, form({ satisfaction: '1', timeliness: '2', ease: '2', comments: 'Took weeks.' }));
    const s2 = await one(`SELECT * FROM property.sr_survey WHERE request_id=$1`, [sr2]);
    ok('A low score is marked low', s2.is_low === true && Number(s2.score) === 1.7);
    const f = await one(`SELECT * FROM property.sr_survey_followup WHERE survey_id=$1`, [s2.id]);
    ok('…and creates a follow up for the team leader, with a due date', !!f && f.assignee_user_id === leader && f.status === 'open' && new Date(f.due_at) > new Date());
    ok('…and the leader is emailed', (await num(`SELECT count(*) AS n FROM platform.job WHERE queue='email' AND dedupe_key=$1 AND payload->'msg'->>'to'='team.leader@council.example'`, ['survey-followup:' + f.id])) === 1);
    const fl = await api('GET', '/api/sr/surveys/followups');
    ok('The follow up is listed', fl.status === 200 && fl.body.some((x) => x.id === f.id && x.assignee === 'Terry Leader'));
    ok('Closing it needs a note of what was done', (await P(`/api/sr/surveys/followups/${f.id}/done`, {})).status === 400);
    ok('…and with one it is done', (await P(`/api/sr/surveys/followups/${f.id}/done`, { note: 'Called Mia and apologised.' })).status < 300
      && (await one(`SELECT status FROM property.sr_survey_followup WHERE id=$1`, [f.id])).status === 'done');

    section('4. SAMPLING, EXCLUSIONS, RESULTS AND REPORTS');
    ok('A sensitive request type can be left out', (await P(`/api/sr/surveys/types/${typeId}`, { isExcluded: true })).status < 300);
    const sr3 = await lodge('Left out');
    await finalise(sr3);
    const s3 = await one(`SELECT status, reason FROM property.sr_survey WHERE request_id=$1`, [sr3]);
    ok('…and its finished requests are not surveyed, with the reason kept', s3.status === 'excluded' && /left out/i.test(s3.reason));
    await P(`/api/sr/surveys/types/${typeId}`, { isExcluded: false, samplePercent: 0 });
    const sr4 = await lodge('Sampled out');
    await finalise(sr4);
    ok('A sample of 0 per cent surveys none of that type', (await one(`SELECT status FROM property.sr_survey WHERE request_id=$1`, [sr4])).status === 'not_sampled');
    await P(`/api/sr/surveys/types/${typeId}`, { isExcluded: false, samplePercent: null });
    ok('At most five questions', (await P('/api/sr/surveys/questions', { label: 'Q5', kind: 'yesno' })).status < 300
      && (await P('/api/sr/surveys/questions', { label: 'Q6', kind: 'yesno' })).status === 400);
    const onReq = await api('GET', `/api/sr/surveys/requests/${sr2}`);
    ok('The result is on the request', onReq.body.survey.score === 1.7 && onReq.body.followup.status === 'done' && onReq.body.labels.satisfaction);
    const onCust = await api('GET', `/api/sr/surveys/customers/${cust}`);
    ok('…and on the customer', onCust.body.length === 2);
    const rep = await api('GET', '/api/sr/surveys/report');
    ok('The report counts sent, answered, the average and low scores', rep.body.total.sent === 2 && rep.body.total.responded === 2 && rep.body.total.low === 1 && rep.body.total.responseRatePercent === 100, JSON.stringify(rep.body.total));
    ok('…by type, team and officer', rep.body.byTeam.some((t) => t.name === 'Survey Team' && t.responded === 2) && rep.body.byType.length >= 1 && rep.body.byOfficer.length >= 1);
    ok('Changing the questions needs requests.admin', await (async () => {
      await staffWith('survey.clerk', ['requests.view', 'requests.edit']);
      const t = (await api('POST', '/api/auth/login', { username: 'survey.clerk', password: 'Test-pass-2026!' }, null)).body?.token;
      return (await api('POST', '/api/sr/surveys/settings', { samplePercent: 10 }, t)).status === 403 && (await api('GET', '/api/sr/surveys/report', undefined, t)).status === 200;
    })());

    // =========================================================================
    section('5. OUTBOUND WEBHOOKS');
    const got = []; let failNext = 0; let failFor = null;
    const hook = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
        got.push({ at: Date.now(), headers: req.headers, body: b });
        if (failNext > 0 && (!failFor || req.headers['x-iconcierge-event'] === failFor)) { failNext--; if (!failNext) failFor = null; res.writeHead(500); res.end('down'); return; }
        res.writeHead(204); res.end();
      });
    });
    await new Promise((r) => hook.listen(0, '127.0.0.1', r));
    const hookUrl = `http://127.0.0.1:${hook.address().port}/hook`;
    ok('A subscription needs a known event', (await P('/api/integrations/webhooks', { name: 'X', url: hookUrl, events: ['request.exploded'] })).status === 400);
    const sub = await P('/api/integrations/webhooks', { name: 'Asset system', url: hookUrl, events: ['request.created', 'request.status_changed', 'request.finalised', 'complaint.created', 'customer.updated'] });
    ok('A subscription is made, and its secret shown once', sub.status < 300 && /^whsec_/.test(sub.body.secret || '') && sub.body.hasSecret === true, msgOf(sub));
    const secret = sub.body.secret;
    ok('…and never again', !JSON.stringify((await api('GET', '/api/integrations/webhooks')).body).includes(secret));
    ok('…sealed in the database', (await one(`SELECT secret FROM property.webhook_subscription WHERE id=$1`, [sub.body.id])).secret !== secret);
    ok('…and the change audited without it', (await one(`SELECT new_data FROM audit.audit_log WHERE entity_table='webhook_subscription' ORDER BY changed_at DESC LIMIT 1`)).new_data.secret === '(replaced)');
    const sr5 = await lodge('A fallen tree');
    got.length = 0;
    const t0 = Date.now();
    await P(`/api/sr/requests/${sr5}/status`, { statusCode: 'investigation', note: 'Crew sent' });
    const waitFor = async (pred, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const x = got.find(pred); if (x) return x; await sleep(200); } return null; };
    const evt = await waitFor((x) => x.headers['x-iconcierge-event'] === 'request.status_changed');
    ok('The subscribed endpoint receives the status change within ten seconds', !!evt && evt.at - t0 < 10000, evt ? `${evt.at - t0} ms` : 'nothing arrived');
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(`${evt?.headers['x-iconcierge-timestamp']}.${evt?.body}`).digest('hex');
    ok('…signed with the subscription\'s secret over the timestamp and the body', evt && evt.headers['x-iconcierge-signature'] === sig);
    const payload = JSON.parse(evt?.body || '{}');
    ok('…saying what changed', payload.event === 'request.status_changed' && payload.recordId === sr5 && payload.data.status === 'investigation' && payload.data.previousStatus === 'received' && !!payload.data.reference, JSON.stringify(payload.data));
    ok('…and naming no resident', !/Mia|Hart|mia\.hart|Survey Street|fallen tree/i.test(evt?.body || ''));
    failNext = 1; failFor = 'request.finalised';
    got.length = 0;
    const t1 = Date.now();
    await finalise(sr5);
    const first = await waitFor((x) => x.headers['x-iconcierge-event'] === 'request.finalised');
    const dId = first?.headers['x-iconcierge-delivery'];
    /* The endpoint answers before the server writes down what it said, so wait
       for the row rather than reading it the instant the 500 goes back. */
    let logged = null;
    for (let i = 0; i < 40 && !(logged && logged.last_status === 500); i++) { logged = await one(`SELECT status, attempts, last_status FROM property.webhook_delivery WHERE id=$1`, [dId]); if (!(logged && logged.last_status === 500)) await sleep(100); }
    ok('A failure is logged and tried again later', !!first && logged?.last_status === 500 && logged.status === 'failed', JSON.stringify(logged));
    await db.query(`UPDATE property.webhook_delivery SET next_attempt_at=now() WHERE id=$1`, [dId]);
    const retry = await waitFor((x) => x.headers['x-iconcierge-event'] === 'request.finalised' && x !== first, 25000);
    const dRow = await one(`SELECT status, attempts FROM property.webhook_delivery WHERE id=$1`, [dId]);
    ok('…and the retry, with the same delivery id, is delivered', !!retry && retry.headers['x-iconcierge-delivery'] === dId && dRow.status === 'delivered' && dRow.attempts === 2, JSON.stringify(dRow));
    ok('The first failure waits ten seconds before the retry (back off)', await (async () => {
      failNext = 1; failFor = 'request.status_changed'; got.length = 0;
      await P(`/api/sr/requests/${sr5}/status`, { statusCode: 'investigation', note: 'Reopened', reopenReason: 'Reopened in the self-test' });
      const x = await waitFor((g) => g.headers['x-iconcierge-event'] === 'request.status_changed');
      await sleep(400);
      const r = await one(`SELECT status, extract(epoch FROM next_attempt_at - last_attempt_at)::int AS wait FROM property.webhook_delivery WHERE id=$1`, [x?.headers['x-iconcierge-delivery']]);
      return r && r.status === 'failed' && r.wait >= 9 && r.wait <= 11;
    })());
    got.length = 0;
    await db.query(`UPDATE property.customer SET email='mia.new@example.com' WHERE id=$1`, [cust]);
    const cu = await waitFor((x) => x.headers['x-iconcierge-event'] === 'customer.updated');
    ok('A customer update names the fields that changed, never their values', !!cu && JSON.parse(cu.body).data.changedFields.includes('email') && !/mia\.new/.test(cu.body));
    const log = await api('GET', `/api/integrations/webhooks/deliveries?subscriptionId=${sub.body.id}`);
    ok('The delivery log shows each attempt and its answer', log.status === 200 && log.body.some((d) => d.status === 'delivered') && log.body.some((d) => d.lastStatus === 500 || d.attempts > 1));
    const ping = await P(`/api/integrations/webhooks/${sub.body.id}/ping`, {});
    ok('A test event can be sent from the screen', ping.status < 300 && ping.body.status === 'delivered', JSON.stringify(ping.body));
    ok('Webhooks are an administrator\'s setting', await (async () => {
      const t = (await api('POST', '/api/auth/login', { username: 'survey.clerk', password: 'Test-pass-2026!' }, null)).body?.token;
      return (await api('GET', '/api/integrations/webhooks', undefined, t)).status === 403;
    })());
    const failed = (await one(`SELECT id FROM property.webhook_delivery WHERE subscription_id=$1 AND status='failed' LIMIT 1`, [sub.body.id]));
    if (failed) {
      const rd = await P(`/api/integrations/webhooks/deliveries/${failed.id}/redeliver`, {});
      ok('A failed delivery can be tried again from the log', rd.status < 300 && rd.body.status === 'delivered', msgOf(rd));
    }
    const sub2 = await P('/api/integrations/webhooks', { name: 'Old system', url: hookUrl, events: ['complaint.created'] });
    ok('A subscription can be removed', (await api('DELETE', `/api/integrations/webhooks/${sub2.body.id}`)).status < 300
      && !(await api('GET', '/api/integrations/webhooks')).body.subscriptions.some((x) => x.id === sub2.body.id));
    await P('/api/integrations/webhooks', { id: sub.body.id, isActive: false });
    hook.close();

    // =========================================================================
    section('6. SAML 2.0 SINGLE SIGN ON');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samlidp-'));
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${dir}/idp.key" -out "${dir}/idp.crt" -days 2 -subj "/CN=Test IdP"`, { stdio: 'ignore' });
    const idpKey = fs.readFileSync(`${dir}/idp.key`, 'utf8');
    const idpCert = fs.readFileSync(`${dir}/idp.crt`, 'utf8');
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${dir}/evil.key" -out "${dir}/evil.crt" -days 2 -subj "/CN=Evil"`, { stdio: 'ignore' });
    const evilKey = fs.readFileSync(`${dir}/evil.key`, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });
    const IDP = 'https://idp.example.test/saml';
    const SP = 'urn:iconciergecrm:demo';
    const ACS = `${BASE}/api/auth/saml/acs/DEMO`;
    const cfg = await P('/api/admin/saml/config', { enabled: true, providerName: 'Council SAML', idpEntityId: IDP, idpSsoUrl: 'https://idp.example.test/sso',
      idpCertificate: idpCert, spEntityId: SP, acsUrl: ACS, appUrl: 'http://127.0.0.1:5173/', groupsAttribute: 'groups' });
    ok('The identity provider is configured, its certificate read', cfg.status < 300 && cfg.body.ready === true && /Test IdP/.test(cfg.body.certificates[0]?.subject || ''), msgOf(cfg));
    ok('The sign-in page is told to offer it', (await api('GET', '/api/auth/saml/status', undefined, null)).body.providerName === 'Council SAML');
    const md = await (await fetch(`${BASE}/api/auth/saml/metadata/DEMO`)).text();
    ok('This service\'s metadata names its entity id and assertion address', md.includes(`entityID="${SP}"`) && md.includes(ACS));
    // A staff member, a group that gives a role, and group sync switched on.
    const roleId = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ('saml_officers','SAML Officers',$1) RETURNING id`, [['requests.view']])).id;
    await db.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, is_active, must_change_password) VALUES ('sam.l','sam.l@council.example','Sam L', crypt('Test-pass-2026!', gen_salt('bf', 8)), true, false)`);
    await db.query(`INSERT INTO platform.sso_group_role (group_id, group_name, role_id) VALUES ('crm-officers','CRM officers',$1)`, [roleId]);
    await db.query(`UPDATE platform.sso_config SET group_sync=true, group_claim='groups', no_group_action='keep' WHERE id=1`);

    const start = async () => {
      const s = await api('POST', '/api/auth/saml/start', {}, null);
      const u = new URL(s.body.redirectUrl);
      const reqXml = zlib.inflateRawSync(Buffer.from(u.searchParams.get('SAMLRequest'), 'base64')).toString('utf8');
      return { id: /ID="([^"]+)"/.exec(reqXml)[1], reqXml, relay: u.searchParams.get('RelayState') };
    };
    const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
    /* The assertion written in its exclusive canonical form, so the bytes the
       test IdP digests are the canonical bytes; the document form differs (the
       saml namespace is declared on the Response instead, and the signature
       sits inside), which is what the server's canonicaliser has to undo. */
    const DS = 'http://www.w3.org/2000/09/xmldsig#';
    const EXC = 'http://www.w3.org/2001/10/xml-exc-c14n#';
    const SAML = 'urn:oasis:names:tc:SAML:2.0:assertion';
    const SAMLP = 'urn:oasis:names:tc:SAML:2.0:protocol';
    function response(o = {}) {
      const now = Date.now();
      const aid = o.assertionId || '_a' + crypto.randomBytes(8).toString('hex');
      const inner = `<saml:Issuer>${o.issuer || IDP}</saml:Issuer>__SIG__<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${o.nameId || 'sam.l@council.example'}</saml:NameID>`
        + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${o.inResponseTo}" NotOnOrAfter="${iso(o.expired ? now - 600000 : now + 300000)}" Recipient="${o.recipient || ACS}"></saml:SubjectConfirmationData></saml:SubjectConfirmation></saml:Subject>`
        + `<saml:Conditions NotBefore="${iso(now - 60000)}" NotOnOrAfter="${iso(o.expired ? now - 600000 : now + 300000)}"><saml:AudienceRestriction><saml:Audience>${o.audience || SP}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
        + `<saml:AuthnStatement AuthnInstant="${iso(now)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
        + `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>sam.l@council.example</saml:AttributeValue></saml:Attribute>`
        + `<saml:Attribute Name="displayName"><saml:AttributeValue>Sam L &amp; Co</saml:AttributeValue></saml:Attribute>`
        + `<saml:Attribute Name="groups"><saml:AttributeValue__XS__ xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">crm-officers</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>`;
      const attrs = `ID="${aid}" IssueInstant="${iso(now)}" Version="2.0"`;
      /* Exclusive canonicalisation leaves out a namespace that only appears inside
         an attribute VALUE (xs in xsi:type="xs:string"), so the canonical form
         has no xmlns:xs while the document does: exactly what a real IdP's
         signature covers. */
      const canonical = `<saml:Assertion xmlns:saml="${SAML}" ${attrs}>${inner.replace('__SIG__', '').replace('__XS__', '')}</saml:Assertion>`;
      const digest = crypto.createHash('sha256').update(canonical).digest('base64');
      const signedInfo = `<ds:SignedInfo xmlns:ds="${DS}"><ds:CanonicalizationMethod Algorithm="${EXC}"></ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>`
        + `<ds:Reference URI="#${aid}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform><ds:Transform Algorithm="${EXC}"></ds:Transform></ds:Transforms>`
        + `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
      const value = crypto.sign('sha256', Buffer.from(signedInfo), o.key || idpKey).toString('base64');
      const sigEl = `<ds:Signature xmlns:ds="${DS}">${signedInfo.replace(` xmlns:ds="${DS}"`, '')}<ds:SignatureValue>${value.replace(/(.{64})/g, '$1\n')}</ds:SignatureValue></ds:Signature>`;
      let assertion = `<saml:Assertion ${attrs}>${inner.replace('__SIG__', sigEl).replace('__XS__', ' xmlns:xs="http://www.w3.org/2001/XMLSchema"')}</saml:Assertion>`;
      if (o.tamper) assertion = assertion.replace('crm-officers', 'administrators');
      let extra = '';
      if (o.wrap) extra = assertion.replace(aid, '_evil').replace('sam.l@council.example</saml:NameID>', 'boss@council.example</saml:NameID>');
      const doc = `<?xml version="1.0" encoding="UTF-8"?>\n<samlp:Response xmlns:samlp="${SAMLP}" xmlns:saml="${SAML}" ID="_r${crypto.randomBytes(6).toString('hex')}" Version="2.0" IssueInstant="${iso(now)}" Destination="${ACS}" InResponseTo="${o.inResponseTo}">`
        + `<saml:Issuer>${IDP}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>\n  ${extra}${assertion}</samlp:Response>`;
      return Buffer.from(doc).toString('base64');
    }
    const post = (b64) => fetch(ACS, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ SAMLResponse: b64, RelayState: 'DEMO' }).toString(), redirect: 'manual' });
    const codeOf = (html) => { const m = /#saml=([^&"]+)/.exec(html); return m ? decodeURIComponent(m[1]) : null; };

    const r1 = await start();
    ok('Signing in starts with a request the identity provider is sent to', /^_/.test(r1.id) && r1.reqXml.includes(`AssertionConsumerServiceURL="${ACS}"`) && r1.relay === 'DEMO');
    const okResp = response({ inResponseTo: r1.id });
    const acs1 = await post(okResp);
    const html1 = await acs1.text();
    const code1 = codeOf(html1);
    ok('A response signed by the identity provider is accepted', acs1.status === 200 && !!code1, `${acs1.status} ${(html1.split('<body>')[1] || html1).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
    const done = await api('POST', '/api/auth/saml/complete', { code: code1 }, null);
    ok('…and the browser trades its code for a session as the matched staff member', done.status < 300 && !!done.body.token && done.body.user.username === 'sam.l', msgOf(done));
    const who = await one(`SELECT u.external_idp, u.external_subject, r.code FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id WHERE u.username='sam.l'`);
    ok('…linked to the identity provider, with the role its group gives', who.external_idp === IDP && who.external_subject === 'sam.l@council.example' && who.code === 'saml_officers', JSON.stringify(who));
    ok('The code works once', (await api('POST', '/api/auth/saml/complete', { code: code1 }, null)).status === 401);
    ok('The same response cannot be replayed', (await post(okResp)).status === 401);
    const refused = async (label, o) => {
      const r = await start();
      const res = await post(response({ inResponseTo: r.id, ...o }));
      const t = await res.text();
      ok(label, res.status === 401 && !codeOf(t), t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160));
    };
    await refused('A response changed after it was signed is refused', { tamper: true });
    await refused('A wrapped signature (a second, unsigned assertion) is refused', { wrap: true });
    await refused('A response signed by another key is refused', { key: evilKey });
    await refused('A response meant for another service is refused', { audience: 'urn:somebody-else' });
    await refused('A response meant for another address is refused', { recipient: 'https://elsewhere.example/acs' });
    await refused('An expired response is refused', { expired: true });
    await refused('A response from another identity provider is refused', { issuer: 'https://evil.example/idp' });
    const stray = await post(response({ inResponseTo: '_never_started_here' }));
    ok('A response that answers no sign-in started here is refused', stray.status === 401);
    const dtd = Buffer.from(`<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><samlp:Response xmlns:samlp="${SAMLP}">&x;</samlp:Response>`).toString('base64');
    ok('A response with a DOCTYPE is refused before anything is read', (await post(dtd)).status === 401);
    ok('Configuring SAML needs admin.config', await (async () => {
      const t = (await api('POST', '/api/auth/login', { username: 'survey.clerk', password: 'Test-pass-2026!' }, null)).body?.token;
      return (await api('GET', '/api/admin/saml/config', undefined, t)).status === 403;
    })());

    // =========================================================================
    section('7. EMAIL IN: SHARED MAILBOXES TO REQUESTS (CRM-09)');
    const inbox = new Map();          // mailbox -> array of unread messages
    const graphSeen = [];
    const files = new Map();          // message id -> attachments
    const graph = http.createServer((rq, res) => {
      let b = ''; rq.on('data', (c) => (b += c)); rq.on('end', () => {
        const url = decodeURIComponent(rq.url);
        let body = null; try { body = JSON.parse(b); } catch {}
        graphSeen.push({ method: rq.method, url, body });
        const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
        let m;
        if (rq.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url)) return send(200, { access_token: 'graph-token', expires_in: 3600 });
        if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/mailFolders\/inbox\/messages/)) && rq.method === 'GET') return send(200, { value: (inbox.get(m[1].toLowerCase()) || []).filter((x) => !x.isRead) });
        if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/messages\/([^/]+)\/attachments$/))) return send(200, { value: files.get(m[2]) || [] });
        if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/messages\/([^/]+)$/)) && rq.method === 'PATCH') {
          for (const x of inbox.get(m[1].toLowerCase()) || []) if (x.id === m[2]) x.isRead = !!body?.isRead;
          return send(200, {});
        }
        if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/sendMail$/)) && rq.method === 'POST') return send(202, null);
        send(404, { error: { message: 'No such mock route ' + rq.method + ' ' + url } });
      });
    });
    await new Promise((r) => graph.listen(0, '127.0.0.1', r));
    const G = `http://127.0.0.1:${graph.address().port}`;
    ok('Microsoft 365 is connected for the test', (await api('PATCH', '/api/email/settings', { provider: 'graph', tenantId: 't1', clientId: 'c1', clientSecret: 's1', senderUpn: 'noreply@council.example', fromEmail: 'noreply@council.example', graphLoginBase: G, graphApiBase: `${G}/v1.0` })).status < 300);
    ok('The email in settings list the request types an email can start as', (await api('GET', '/api/sr/email-in/config')).body?.types?.length > 0);
    const anyType = (await one(`SELECT t.id FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service' AND COALESCE(t.location_mode,'optional') <> 'required'
                                  AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`)).id;
    const needsLoc = await one(`SELECT id FROM property.sr_request_type WHERE is_active AND location_mode='required' LIMIT 1`);
    if (needsLoc) ok('A mailbox cannot start mail as a type that needs a location', (await P('/api/sr/email-in/mailboxes', { address: 'x@council.example', defaultTypeId: needsLoc.id })).status === 400);
    ok('A requests mailbox is added', (await P('/api/sr/email-in/mailboxes', { address: 'requests@council.example', purpose: 'requests', defaultTypeId: anyType })).status < 300);
    ok('…and a complaints mailbox', (await P('/api/sr/email-in/mailboxes', { address: 'complaints@council.example', purpose: 'complaints' })).status < 300);
    await P('/api/sr/email-in/settings', { maxAttachmentMb: 1, loopLimitPerHour: 3 });
    let seq = 0;
    const mail = (box, o) => {
      const id = 'm' + (++seq);
      const msg = { id, internetMessageId: o.mid || `<${id}@mail.example>`, subject: o.subject, isRead: false, receivedDateTime: new Date(Date.now() + seq * 1000).toISOString(),
        from: { emailAddress: { address: o.from || 'jo.citizen@example.com', name: o.name ?? 'Jo Citizen' } },
        body: { contentType: 'html', content: o.html || '<p>Hello</p>' }, hasAttachments: !!o.files, internetMessageHeaders: o.headers || [] };
      if (o.files) files.set(id, o.files);
      if (!inbox.has(box)) inbox.set(box, []);
      inbox.get(box).push(msg);
      return msg;
    };
    const b64 = (n, ch = 'x') => Buffer.alloc(n, ch).toString('base64');
    const before = await num(`SELECT count(*) AS n FROM property.service_request`);
    mail('requests@council.example', { subject: 'Streetlight out on Elm Road', html: '<p>The streetlight outside 12 Elm Road has been out for a week.</p><p>Thanks<br>Jo</p><div>-----Original Message-----<br>From: someone</div>',
      files: [
        { '@odata.type': '#microsoft.graph.fileAttachment', name: 'photo.jpg', contentType: 'image/jpeg', size: 300, contentBytes: b64(300) },
        { '@odata.type': '#microsoft.graph.fileAttachment', name: 'invoice.exe', contentType: 'application/octet-stream', size: 100, contentBytes: b64(100) },
        { '@odata.type': '#microsoft.graph.fileAttachment', name: 'plans.pdf', contentType: 'application/pdf', size: 1600000, contentBytes: b64(1600000) },
      ] });
    mail('requests@council.example', { subject: 'Out of office', from: 'away@example.com', headers: [{ name: 'Auto-Submitted', value: 'auto-replied' }] });
    mail('requests@council.example', { subject: 'Automatic reply: your request', from: 'away2@example.com' });
    const tPoll = Date.now();
    const polled = await P('/api/sr/email-in/poll', {});
    ok('Reading the mailbox answers', polled.status < 300 && polled.body.mailboxes.some((m) => m.address === 'requests@council.example' && m.read === 3), JSON.stringify(polled.body));
    ok('An email to the mailbox creates one request (well inside two minutes)', (await num(`SELECT count(*) AS n FROM property.service_request`)) === before + 1 && Date.now() - tPoll < 120000);
    const inRow = await one(`SELECT * FROM property.inbound_email WHERE subject='Streetlight out on Elm Road'`);
    const newReq = await one(`SELECT sr.*, c.email AS cemail, c.full_name FROM property.service_request sr JOIN property.customer c ON c.id=sr.customer_id WHERE sr.id=$1`, [inRow.request_id]);
    ok('…for the sender, matched or added to the customer register', newReq.cemail === 'jo.citizen@example.com' && newReq.full_name === 'Jo Citizen' && newReq.channel === 'email');
    ok('…with the email\'s own words, not the quoted earlier message', /out for a week/.test(newReq.description) && !/Original Message/.test(newReq.description));
    ok('…filing the photo, and refusing the program and the oversized file', inRow.attachments_kept === 1 && inRow.attachments_refused.length === 2
      && inRow.attachments_refused.some((a) => /blocked/i.test(a.why)) && inRow.attachments_refused.some((a) => /Larger than 1 MB/.test(a.why)), JSON.stringify(inRow.attachments_refused));
    ok('…and logged as a communication on the request and the customer', (await num(`SELECT count(*) AS n FROM property.communication WHERE kind='email' AND direction='inbound' AND ((entity_code='service_request' AND record_id=$1) OR (entity_code='customer' AND record_id=$2))`, [newReq.id, newReq.customer_id])) === 2);
    ok('Out of office and automatic replies make no request', (await num(`SELECT count(*) AS n FROM property.inbound_email WHERE outcome='auto_reply'`)) === 2);
    ok('Every email read is marked read in the mailbox', inbox.get('requests@council.example').every((x) => x.isRead));
    await P('/api/sr/email-in/poll', {});
    ok('…so reading again makes nothing new', (await num(`SELECT count(*) AS n FROM property.service_request`)) === before + 1);
    const refTag = /^SR-/i.test(newReq.reference_number) ? newReq.reference_number : `SR-${newReq.reference_number}`;
    mail('requests@council.example', { subject: `RE: [${refTag}] Streetlight out on Elm Road`, html: '<p>It is still out tonight.</p>' });
    await P('/api/sr/email-in/poll', {});
    ok('A reply with the reference in the subject is added to that request, not a new one', (await num(`SELECT count(*) AS n FROM property.service_request`)) === before + 1
      && (await one(`SELECT outcome, request_id FROM property.inbound_email WHERE subject LIKE 'RE:%'`)).request_id === newReq.id
      && (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='service_request' AND record_id=$1 AND body LIKE '%still out tonight%'`, [newReq.id])) === 1);
    graphSeen.length = 0;
    const rep2 = await P(`/api/sr/email-in/requests/${newReq.id}/reply`, { message: 'A crew will fix it on Thursday.' });
    const sentMail = graphSeen.find((x) => x.method === 'POST' && /sendMail$/.test(x.url));
    ok('A staff reply goes from the shared mailbox, with the reference in the subject', rep2.status < 300 && sentMail && /users\/requests@council\.example\/sendMail/.test(sentMail.url)
      && sentMail.body.message.subject.includes(`[${refTag}]`) && sentMail.body.message.toRecipients[0].emailAddress.address === 'jo.citizen@example.com', msgOf(rep2));
    ok('…and is threaded on the request', (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='service_request' AND record_id=$1 AND direction='outbound' AND kind='email'`, [newReq.id])) === 1);
    const dup = mail('requests@council.example', { subject: 'Same email twice', mid: '<same@mail.example>' });
    await P('/api/sr/email-in/poll', {});
    dup.isRead = false; dup.id = 'again';
    await P('/api/sr/email-in/poll', {});
    ok('The same email delivered twice makes one request', (await num(`SELECT count(*) AS n FROM property.inbound_email WHERE internet_message_id='<same@mail.example>'`)) === 1);
    mail('requests@council.example', { subject: 'From ourselves', from: 'complaints@council.example', name: 'Complaints' });
    for (let i = 0; i < 4; i++) mail('requests@council.example', { subject: `Spam ${i}`, from: 'loop@example.com', name: 'Robot' });
    await P('/api/sr/email-in/poll', {});
    ok('Mail from the council\'s own mailboxes is a loop, not a request', (await one(`SELECT outcome FROM property.inbound_email WHERE subject='From ourselves'`)).outcome === 'loop');
    ok('…and so is a sender over the hourly limit', (await num(`SELECT count(*) AS n FROM property.inbound_email WHERE from_address='loop@example.com' AND outcome='loop'`)) === 1
      && (await num(`SELECT count(*) AS n FROM property.inbound_email WHERE from_address='loop@example.com' AND outcome='request_created'`)) === 3);
    mail('complaints@council.example', { subject: 'Rude staff at the counter', from: 'pat@example.com', name: 'Pat Jones', html: '<p>I was spoken to rudely.</p>' });
    await P('/api/sr/email-in/poll', {});
    const cRow = await one(`SELECT c.channel, c.subject, c.customer_id FROM property.inbound_email e JOIN property.complaint c ON c.id=e.complaint_id WHERE e.subject='Rude staff at the counter'`);
    ok('An email to the complaints mailbox becomes a complaint, by email', !!cRow && cRow.channel === 'email' && !!cRow.customer_id);
    const elog = await api('GET', '/api/sr/email-in/log');
    ok('The log shows what became of every email', elog.status === 200 && ['request_created', 'request_updated', 'auto_reply', 'loop', 'complaint_created'].every((o) => elog.body.some((x) => x.outcome === o)));
    ok('Setting up mailboxes needs requests.admin', await (async () => {
      const t = (await api('POST', '/api/auth/login', { username: 'survey.clerk', password: 'Test-pass-2026!' }, null)).body?.token;
      return (await api('POST', '/api/sr/email-in/mailboxes', { address: 'z@council.example' }, t)).status === 403 && (await api('GET', '/api/sr/email-in/log', undefined, t)).status === 200;
    })());
    graph.close();

    // =========================================================================
    section('8. VICTORIA: PRIVACY INCIDENTS AND COLLECTION NOTICES (CRM-12)');
    const nswNotice = (await api('GET', '/api/portal/privacy-notice?context=request', undefined, null)).body;
    ok('A resident is shown a collection notice with no sign in', !!nswNotice?.body && nswNotice.isDefault === true);
    ok('Changing the council to Victoria', (await api('PATCH', '/api/config/council-identity', { jurisdiction: 'VIC' })).status < 300);
    const vic = (await api('GET', '/api/portal/privacy-notice?context=registration', undefined, null)).body;
    ok('…the default notice names the Victorian privacy law and the Health Records Act', /Privacy and Data Protection Act 2014 \(Vic\)/.test(vic.body) && /Health Records Act 2001 \(Vic\)/.test(vic.body), vic.body);
    const opts = (await api('GET', '/api/privacy/breaches/options')).body;
    ok('…and a breach is recorded as a Victorian privacy incident, to be notified to OVIC', opts.defaultScheme === 'vic_ovic'
      && opts.schemes.some((x) => x.key === 'vic_ovic' && /Office of the Victorian Information Commissioner/.test(x.commissioner)));
    const br = await P('/api/privacy/breaches', { title: 'Complaint letter sent to the wrong address', description: 'One letter.', kinds: ['Name', 'Address'], individualsAffected: 1, suspectedAt: 'now' });
    ok('…which the register accepts', br.status < 300 && br.body.scheme === 'vic_ovic', msgOf(br));
    // Checked 4 November 2026 against OVIC: voluntary for councils, as soon as
    // reasonably possible; 30 days only for Part 4 functions; TFNs are federal.
    const vo = opts.schemes.find((x) => x.key === 'vic_ovic');
    ok('The Victorian scheme is shown as voluntary, not as a legal 30 day duty',
      vo?.mandatory === false && /no mandatory breach notification for councils/.test(vo.note) && /voluntary/.test(vo.note) && /council's own practice/.test(vo.note));
    ok('…and says when it is mandatory: a council acting as a public entity under Part 4',
      /Part 4/.test(vo.note) && /Committee of Management/.test(vo.note) && /no later than 30 days/.test(vo.note));
    ok('…while the NSW and WA schemes stay mandatory', opts.schemes.filter((x) => x.key !== 'vic_ovic').every((x) => x.mandatory === true));
    ok('The record carries the note, so the officer sees it after recording', br.body.schemeMandatory === false && /voluntary/.test(br.body.schemeNote || '') && br.body.alsoCommonwealth === null);
    const tfn = await P('/api/privacy/breaches', { title: 'Payroll export emailed outside the council', kinds: ['Name', 'Tax file number'], individualsAffected: 12, suspectedAt: 'now' });
    ok('A breach of tax file numbers says the Commonwealth scheme also applies, mandatory in Victoria too',
      tfn.status < 300 && /Notifiable Data Breaches/.test(tfn.body.alsoCommonwealth || '') && /Australian Information Commissioner/.test(tfn.body.alsoCommonwealth) && /Victoria included/.test(tfn.body.alsoCommonwealth), msgOf(tfn));
    const stmt = tfn.status < 300 ? await api('GET', `/api/privacy/breaches/${tfn.body.id}/statement`) : null;
    ok('…and the statement for OVIC says notifying is voluntary under the Act, and repeats the Commonwealth duty',
      !!stmt && /voluntary under this Act/.test(stmt.text) && /Also: Tax file numbers are involved/.test(stmt.text));
    const brUi = read('apps/web/src/PrivacyBreaches.tsx');
    ok('The register screen no longer tells a Victorian council the 30 days are the law',
      /opts\?\.defaultScheme === 'vic_ovic'/.test(brUi) && /Victoria has no mandatory scheme for councils/.test(brUi) && /tfnNote/.test(brUi));
    ok('The Victorian privacy guide carries the corrected statement and its sources',
      /voluntary but strongly encouraged/.test(read('docs/LGERP-privacy-victoria.md')) && /section 84\(2\)\(a\)|Section 84\(2\)\(a\)/.test(read('docs/LGERP-privacy-victoria.md'))
      && !/asks to be told of an information security or privacy incident on its incident notification form, as soon as practical and no later than 30 days/.test(read('docs/LGERP-privacy-victoria.md')));
    const nl = await api('GET', '/api/privacy/notices');
    ok('Staff see each notice with the state default beside it', nl.status === 200 && nl.body.state === 'VIC' && nl.body.notices.length === 3 && nl.body.notices.every((n) => /Victoria|Vic\)/.test(n.defaultBody)));
    ok('A council writes its own notice', (await P('/api/privacy/notices/complaint', { body: 'Our own words about complaints.' })).status < 300
      && (await api('GET', '/api/portal/privacy-notice?context=complaint', undefined, null)).body.body === 'Our own words about complaints.');
    ok('…and clearing it goes back to the state default', (await P('/api/privacy/notices/complaint', { body: '' })).status < 300
      && /Privacy and Data Protection Act/.test((await api('GET', '/api/portal/privacy-notice?context=complaint', undefined, null)).body.body));
    ok('Writing a notice needs privacy.edit', await (async () => {
      const t = (await api('POST', '/api/auth/login', { username: 'survey.clerk', password: 'Test-pass-2026!' }, null)).body?.token;
      return (await api('POST', '/api/privacy/notices/request', { body: 'x' }, t)).status === 403;
    })());
    await api('PATCH', '/api/config/council-identity', { jurisdiction: 'NSW' });

    // =========================================================================
    section('9. THE ASSISTANT (CRM-15)');
    const as = (t) => ({ get: (p) => api('GET', p, undefined, t), post: (p, b) => api('POST', p, b, t) });
    const rcust = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Rae','Quinn','Rae Quinn','rae.quinn@example.com') RETURNING id`)).id;
    const pw = await P(`/api/customers/${rcust}/portal-password`, {});
    const R = as((await api('POST', '/api/portal/login', { email: 'rae.quinn@example.com', password: pw.body?.password }, null)).body?.token);
    ok('Signing in is needed to use the assistant', (await api('POST', '/api/portal/assistant', { message: 'hello' }, null)).status === 401);
    // A glass bin on a serviced property, and the resident linked to it.
    const svc = await one(`SELECT ps.property_id, ps.service_type_id FROM property.waste_property_service ps JOIN property.waste_zone z ON z.id=ps.zone_id AND z.is_active LIMIT 1`);
    const glass = (await one(`INSERT INTO property.waste_bin_type SELECT (jsonb_populate_record(NULL::property.waste_bin_type, to_jsonb(b) || jsonb_build_object('id', gen_random_uuid(), 'code','GLASS','short_name','Glass','name','Purple lid glass','lid_colour_name','Purple'))).* FROM property.waste_bin_type b WHERE code='RECYCLING' RETURNING id`)).id;
    await db.query(`INSERT INTO property.waste_service_bin SELECT (jsonb_populate_record(NULL::property.waste_service_bin, to_jsonb(sb) || jsonb_build_object('id', gen_random_uuid(), 'bin_type_id', $2::text, 'sort_order', 90))).* FROM property.waste_service_bin sb WHERE sb.service_type_id=$1 LIMIT 1`, [svc.service_type_id, glass]);
    await db.query(`INSERT INTO property.property_role SELECT (jsonb_populate_record(NULL::property.property_role, to_jsonb(r) || jsonb_build_object('id', gen_random_uuid(), 'customer_id', $1::text, 'property_id', $2::text, 'role', 'occupier', 'is_current', true))).* FROM property.property_role r LIMIT 1`, [rcust, svc.property_id]);
    const cal = await R.get(`/api/portal/properties/${svc.property_id}/collections`);
    const nextGlass = (cal.body?.next || []).find((n) => n.code === 'GLASS');
    const longDate = (iso) => new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
    const b1 = await R.post('/api/portal/assistant', { message: 'When is my glass bin collected?' });
    ok('A resident asks when their glass bin is collected and gets the right day for their property', b1.status < 300 && !!nextGlass && b1.body.intent === 'bins'
      && b1.body.reply.includes(longDate(nextGlass.date)) && /glass/i.test(b1.body.reply) && /Purple/.test(b1.body.reply), b1.body?.reply || msgOf(b1));
    ok('…labelled as automated, and saying what it answered from', b1.body.automated === true && b1.body.sources.some((x) => x.kind === 'property'));
    const conv = b1.body.conversationId;
    const p1 = await R.post('/api/portal/assistant', { conversationId: conv, message: 'There is a big pothole outside 9 Poplar Avenue' });
    ok('Reporting a pothole in chat is read by the same intake as Report a Problem, and confirmed first', p1.status < 300 && p1.body.intent === 'request_confirm' && /pothole/i.test(p1.body.reply) && /Poplar/i.test(p1.body.reply), p1.body?.reply || msgOf(p1));
    const srBefore = await num(`SELECT count(*) AS n FROM property.service_request WHERE customer_id=$1`, [rcust]);
    ok('…nothing is lodged until the resident says yes', srBefore === 0);
    const p2 = await R.post('/api/portal/assistant', { conversationId: conv, message: 'yes please' });
    const made = await one(`SELECT sr.id, sr.reference_number, t.name FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.customer_id=$1`, [rcust]);
    ok('…and then it is lodged in their name and they get the request number', p2.status < 300 && p2.body.intent === 'request_lodged' && !!made && p2.body.request?.id === made.id
      && p2.body.reply.includes(String(made.reference_number)) && /pothole/i.test(made.name), p2.body?.reply || msgOf(p2));
    const money = await R.post('/api/portal/assistant', { conversationId: conv, message: 'How much do I owe on my rates?' });
    ok('Rates and balances are never discussed in chat', money.body.intent === 'rates_refused' && !/\$\d/.test(money.body.reply));
    ok('…and its button opens the Rates screen rather than sending the words back (9 November)', (money.body.actions || []).some((x) => x.screen === 'PayRates')
      && !(money.body.suggestions || []).some((x) => /^open /i.test(x)), JSON.stringify(money.body.actions));
    const pay = await R.post('/api/portal/assistant', { conversationId: conv, message: 'pay my rates' });
    ok('"Pay my rates" offers the Pay Rates screen, with no amount in the chat', pay.body.intent === 'rates_pay_redirect' && (pay.body.actions || [])[0]?.screen === 'PayRates'
      && !/\$\d/.test(pay.body.reply), JSON.stringify(pay.body));
    ok('A reply only ever offers screens from the fixed list', [money, pay].every((x) => (x.body.actions || []).every((a) => ['PayRates', 'Properties', 'HelpArticle'].includes(a.screen))));
    const art = (await db.query(`SELECT id, title FROM property.kb_article WHERE status='published' AND COALESCE(external_body,'') <> '' ORDER BY title`)).rows
      .find((a) => !/bin|collect|rubbish|garbage|recycl|glass|waste|rate|pay|owe|person|human/i.test(a.title));
    if (art) {
      await db.query(`UPDATE property.kb_article SET community_visible=true WHERE id=$1`, [art.id]);
      const q = await R.post('/api/portal/assistant', { conversationId: conv, message: `What should I know about ${art.title}?` });
      ok('A question is answered from a published help article, which it names', q.body.intent === 'article' && q.body.sources.some((x) => x.id === art.id) && q.body.reply.includes(art.title), q.body?.reply);
    }
    const none = await R.post('/api/portal/assistant', { conversationId: conv, message: 'Who will win the football this weekend?' });
    ok('With nothing in council content to answer from, it says so and offers a person', none.body.intent === 'unknown' && /talk to a person/i.test(none.body.reply));
    const h = await R.post('/api/portal/assistant', { conversationId: conv, message: 'Can I talk to a person please' });
    ok('"Talk to a person" hands the conversation to customer service', h.body.intent === 'handoff');
    const ho = await api('GET', '/api/sr/assistant/handoffs');
    const mineHo = (ho.body || []).find((x) => x.id === conv);
    ok('…where staff see the whole conversation', !!mineHo && mineHo.customerName === 'Rae Quinn' && mineHo.messages.length >= 10);
    ok('…and mark it handled with what was done', (await P(`/api/sr/assistant/handoffs/${conv}/handled`, { note: 'Rang Rae back.' })).status < 300
      && !(await api('GET', '/api/sr/assistant/handoffs')).body.some((x) => x.id === conv));
    ok('Every message both ways is logged, with what was understood', (await num(`SELECT count(*) AS n FROM property.assistant_message WHERE conversation_id=$1`, [conv])) >= 12
      && (await num(`SELECT count(*) AS n FROM property.assistant_message WHERE conversation_id=$1 AND role='assistant' AND intent IS NOT NULL`, [conv])) >= 6);
    const other = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Ola','West','Ola West','ola.west@example.com') RETURNING id`)).id;
    const pw2 = await P(`/api/customers/${other}/portal-password`, {});
    const R2 = as((await api('POST', '/api/portal/login', { email: 'ola.west@example.com', password: pw2.body?.password }, null)).body?.token);
    ok('Another resident cannot read the conversation', (await R2.get(`/api/portal/assistant/${conv}`)).status === 404 && (await R.get(`/api/portal/assistant/${conv}`)).status === 200);
    const nb = await R2.post('/api/portal/assistant', { message: 'When is my bin collected?' });
    ok('…and a resident with no property is told to add one, never shown somebody else\'s', nb.body.intent === 'bins_no_property');
    const sum = await api('GET', `/api/sr/assistant/customers/${rcust}/summary`);
    ok('Staff see a summary of a customer\'s history and open items', sum.status === 200 && /Rae Quinn has 1 request/.test(sum.body.summary) && sum.body.open.length === 1, sum.body?.summary);
    ok('The council can switch the assistant off', (await P('/api/sr/ai-features', { residentAssistant: false })).status < 300
      && (await R.post('/api/portal/assistant', { message: 'hello' })).status === 403);
    await P('/api/sr/ai-features', { residentAssistant: true });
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
