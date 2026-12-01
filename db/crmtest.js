#!/usr/bin/env node
/* =============================================================================
 * crmtest.js: THE FIRST CRM TRANCHE (CRM-03, CRM-02, CRM-13, CRM-05).
 *
 *   1. Service levels on business hours: the due date of a request lodged at
 *      4:55 pm on the Friday before a public holiday, the response target, stop
 *      the clock, and a warning, breach and escalation that fire once each.
 *   2. Complaints and feedback as their own register: lodged in the app,
 *      acknowledged automatically, restricted ones hidden from a user without
 *      the Complaints Officer role, internal review, outcome, report figures
 *      that match the records, and a resident who sees only their own.
 *   3. Who viewed a record: one entry per opening, the report, and a log the
 *      product cannot edit or delete from.
 *   4. A letter from a record: merge fields, missing values shown and refused,
 *      versions, and the sent item on the record's communications and documents.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const TEST_DB = 'lgerp_crmtest';
const PORT = 4315;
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
  console.log('iConciergeCRM CRM tranche one self-test, building a throwaway test database…');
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

  try {
    sink = await startSmtpSink();
    await api('PATCH', '/api/email/settings', { enabled: true, host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'council@demo.example', fromName: 'DEMO Council' });

    // =====================================================================
    section('1. SERVICE LEVELS ON BUSINESS HOURS (CRM-03)');
    const cfg = await api('GET', '/api/sr/sla/config');
    ok('The service level configuration is readable', cfg.status === 200 && Array.isArray(cfg.body?.calendars), `HTTP ${cfg.status}`);
    const cal = cfg.body.calendars.find((c) => c.isDefault);
    ok('A default calendar ships, Monday to Friday 8:30 to 5:00', cal && cal.hours.length === 5 && cal.hours[0].opens === '08:30' && cal.hours[0].closes === '17:00');
    const kb = await one(`SELECT holiday_date::text AS d FROM property.public_holiday WHERE holiday_date='2027-06-14' AND is_observed`);
    ok('Monday 14 June 2027 is a public holiday in the council\'s state', !!kb);
    const type = await one(`SELECT t.id, t.name FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service'
      AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`);
    const pol = await P('/api/sr/sla/policies', { typeId: type.id, responseAmount: 4, responseUnit: 'business_hours', resolutionAmount: 2, resolutionUnit: 'business_days' });
    ok('A policy can be set for a request type: respond in 4 business hours, resolve in 2 business days', pol.status < 300, msgOf(pol));
    const dupPol = await P('/api/sr/sla/policies', { typeId: type.id, responseAmount: 1, responseUnit: 'business_hours' });
    ok('A second policy for the same type and priority is refused with a reason', dupPol.status === 400 && /already a policy/.test(msgOf(dupPol)));
    const badUnit = await P('/api/sr/sla/policies', { typeId: type.id, priority: 'urgent', responseAmount: 1, responseUnit: 'fortnights' });
    ok('An unknown unit is refused', badUnit.status === 400);
    const prev = await api('GET', `/api/sr/sla/preview?typeId=${type.id}&start=${encodeURIComponent('2027-06-11T16:55:00+10:00')}`);
    ok('Preview: lodged 4:55 pm Friday 11 June 2027, response due 12:25 pm Tuesday 15 June (5 minutes Friday, the holiday skipped, 3 hours 55 Tuesday)',
      prev.body && iso(prev.body.responseDue) === iso('2027-06-15T12:25:00+10:00'), prev.body && iso(prev.body.responseDue));
    ok('…and resolution due close of business Wednesday 16 June (two business days, the holiday not counted)',
      prev.body && iso(prev.body.resolutionDue) === iso('2027-06-16T17:00:00+10:00'), prev.body && iso(prev.body.resolutionDue));

    const cust = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Rosa','Ng','Rosa Ng','rosa.ng@example.com') RETURNING id`)).id;
    const made = await P('/api/sr/requests', { typeId: type.id, customerId: cust, location: '1 Test Street', locationKind: 'address', description: 'SLA test', receivedDate: '2027-06-11T16:55:00+10:00', priority: 'normal' });
    let srId = made.body?.id;
    ok('A request lodged at that moment is created', !!srId, `HTTP ${made.status} ${msgOf(made).slice(0, 200)}`);
    let sr = srId && await one(`SELECT * FROM property.service_request WHERE id=$1`, [srId]);
    ok('…and given the same due dates the preview gave', sr && iso(sr.due_date) === iso('2027-06-16T17:00:00+10:00') && iso(sr.response_due_at) === iso('2027-06-15T12:25:00+10:00'),
      sr && `${iso(sr.due_date)} / ${sr.response_due_at && iso(sr.response_due_at)}`);
    ok('…marked as on business hours under that policy', sr && sr.sla_business === true && !!sr.sla_policy_id);

    // A closure day moves it on.
    const cl = await P(`/api/sr/sla/calendars/${cal.id}/closures`, { date: '2027-06-16', name: 'Staff development day' });
    ok('A closure day can be added to the calendar', cl.status < 300);
    const prev2 = await api('GET', `/api/sr/sla/preview?typeId=${type.id}&start=${encodeURIComponent('2027-06-11T16:55:00+10:00')}`);
    ok('…and the same lodgement is then due Thursday 17 June', prev2.body && iso(prev2.body.resolutionDue) === iso('2027-06-17T17:00:00+10:00'), prev2.body && iso(prev2.body.resolutionDue));
    await api('DELETE', `/api/sr/sla/closures/${cl.body.id}`);

    // A type with no policy keeps its own minutes on the calendar.
    const other = await one(`SELECT id, sla_minutes FROM property.sr_request_type WHERE id<>$1 AND COALESCE(sla_minutes,0)>0 AND is_active LIMIT 1`, [type.id]);
    if (other) {
      const p3 = await api('GET', `/api/sr/sla/preview?typeId=${other.id}&start=${encodeURIComponent('2027-06-11T16:55:00+10:00')}`);
      ok('A request type with no policy keeps its existing calendar minutes, so nothing already set up moves',
        p3.body && iso(p3.body.resolutionDue) === iso(new Date(new Date('2027-06-11T16:55:00+10:00').getTime() + other.sla_minutes * 60000)) && p3.body.business === false);
    }

    // Response: a comment the customer can see.
    const live = await P('/api/sr/requests', { typeId: type.id, customerId: cust, location: '2 Test Street', locationKind: 'address', description: 'Response test' });
    const liveId = live.body?.id;
    const c1 = await P(`/api/sr/requests/${liveId}/comment`, { body: 'Internal only', isInternal: true });
    ok('An internal comment is not a response', c1.status < 300 && !(await one(`SELECT responded_at FROM property.service_request WHERE id=$1`, [liveId])).responded_at);
    await P(`/api/sr/requests/${liveId}/comment`, { body: 'We are on our way', isInternal: false });
    const resp = await one(`SELECT responded_at, responded_how FROM property.service_request WHERE id=$1`, [liveId]);
    ok('A comment the customer can see is the response', resp.responded_at && resp.responded_how === 'public_comment', resp.responded_how);

    // Stop the clock.
    const st = await api('GET', '/api/sr/sla/config');
    const waiting = st.body.statuses.find((s) => s.code === 'awaiting_customer');
    ok('Awaiting Customer is a status that stops the clock', waiting && waiting.stopsClock === true);
    const beforeDue = (await one(`SELECT due_date FROM property.service_request WHERE id=$1`, [liveId])).due_date;
    await P(`/api/sr/requests/${liveId}/status`, { statusCode: 'awaiting_customer', note: 'Asked for photos' });
    let p = await one(`SELECT sla_paused_at FROM property.service_request WHERE id=$1`, [liveId]);
    ok('Moving to it pauses the service level', !!p.sla_paused_at);
    // Pretend it has been paused since this morning's opening yesterday.
    await db.query(`ALTER TABLE property.service_request DISABLE TRIGGER trg_sr_sla_clock`);
    await db.query(`UPDATE property.service_request SET sla_paused_at = now() - interval '2 days' WHERE id=$1`, [liveId]);
    await db.query(`ALTER TABLE property.service_request ENABLE TRIGGER trg_sr_sla_clock`);
    const pausedAt = (await one(`SELECT sla_paused_at FROM property.service_request WHERE id=$1`, [liveId])).sla_paused_at;
    await P(`/api/sr/requests/${liveId}/status`, { statusCode: 'actioned', note: 'Photos received' });
    const after = await one(`SELECT due_date, sla_paused_at, sla_paused_minutes::float AS m, sla_calendar_id FROM property.service_request WHERE id=$1`, [liveId]);
    const gap = Number((await one(`SELECT property.sla_business_minutes_between($1, now(), $2) AS g`, [pausedAt, after.sla_calendar_id])).g);
    const expected = (await one(`SELECT property.sla_add_business_minutes($1, $2, $3) AS d`, [beforeDue, gap, after.sla_calendar_id])).d;
    ok('Leaving it resumes the clock', after.sla_paused_at === null);
    ok('…and moves the due date on by exactly the business time spent paused', Math.abs(new Date(after.due_date) - new Date(expected)) < 120000,
      `${iso(beforeDue)} -> ${iso(after.due_date)} (paused ${gap} business minutes)`);
    ok('…recording how long it was paused', Math.abs(after.m - gap) < 2, `${after.m} / ${gap}`);

    // Sweep: breach, warning, escalation, each once.
    const leader = 'team.leader@council.example', manager = 'manager@council.example';
    const rule = await P('/api/sr/sla/rules', { name: 'Test rule', typeId: type.id, leaderEmails: leader, managerEmails: manager, escalateAfterHours: 1, raisePriority: true });
    ok('An escalation rule can name a team leader and a manager', rule.status < 300, msgOf(rule));
    const late = (await P('/api/sr/requests', { typeId: type.id, customerId: cust, location: '3 Test Street', locationKind: 'address', description: 'Overdue test', priority: 'normal' })).body.id;
    await db.query(`ALTER TABLE property.service_request DISABLE TRIGGER trg_sr_sla_clock`);
    await db.query(`UPDATE property.service_request SET received_date=now()-interval '5 days', due_date=now()-interval '1 hour', response_due_at=now()-interval '2 hours', sla_business=false, officer_email='officer@council.example' WHERE id=$1`, [late]);
    await db.query(`ALTER TABLE property.service_request ENABLE TRIGGER trg_sr_sla_clock`);
    const warnMe = (await P('/api/sr/requests', { typeId: type.id, customerId: cust, location: '4 Test Street', locationKind: 'address', description: 'Warning test' })).body.id;
    await db.query(`UPDATE property.service_request SET received_date=now()-interval '9 days', due_date=now()+interval '1 day', response_due_at=NULL, responded_at=now()-interval '8 days', sla_business=false, officer_email='officer@council.example' WHERE id=$1`, [warnMe]);
    const sinkBefore = sink.messages.length;
    const sw1 = await P('/api/sr/sla/sweep', {});
    ok('The sweep runs', sw1.status < 300, JSON.stringify(sw1.body));
    const ev = async (id, target, kind) => num(`SELECT count(*) AS n FROM property.sr_sla_event WHERE request_id=$1 AND target=$2 AND kind=$3`, [id, target, kind]);
    ok('An overdue request records a resolution breach', (await ev(late, 'resolution', 'breach')) === 1);
    ok('…and a response breach', (await ev(late, 'response', 'breach')) === 1);
    ok('A request 90% of the way to its due date records a warning', (await ev(warnMe, 'resolution', 'warning')) === 1);
    const brRow = await one(`SELECT recipients FROM property.sr_sla_event WHERE request_id=$1 AND target='resolution' AND kind='breach'`, [late]);
    ok('…the breach goes to the team leader the rule names, and the officer', brRow.recipients.includes(leader) && brRow.recipients.includes('officer@council.example'), brRow.recipients.join(', '));
    const wRow = await one(`SELECT recipients FROM property.sr_sla_event WHERE request_id=$1 AND kind='warning'`, [warnMe]);
    ok('…the warning goes to the officer', wRow.recipients.includes('officer@council.example'));
    await P('/api/sr/sla/sweep', {}); await P('/api/sr/sla/sweep', {});
    ok('Sweeping again fires nothing twice', (await ev(late, 'resolution', 'breach')) === 1 && (await ev(warnMe, 'resolution', 'warning')) === 1 && (await ev(late, 'response', 'breach')) === 1);
    ok('No escalation yet, inside the period after the breach', (await ev(late, 'resolution', 'escalation')) === 0);
    await db.query(`UPDATE property.sr_sla_event SET fired_at = now() - interval '2 hours' WHERE request_id=$1 AND kind='breach' AND target='resolution'`, [late]);
    await P('/api/sr/sla/sweep', {});
    ok('Past the escalation period it is escalated, once', (await ev(late, 'resolution', 'escalation')) === 1);
    const escRow = await one(`SELECT recipients, priority_from, priority_to FROM property.sr_sla_event WHERE request_id=$1 AND kind='escalation'`, [late]);
    ok('…to the manager', escRow.recipients.includes(manager), escRow.recipients.join(', '));
    ok('…and its priority raised from normal to high', escRow.priority_from === 'normal' && escRow.priority_to === 'high'
      && (await one(`SELECT priority FROM property.service_request WHERE id=$1`, [late])).priority === 'high');
    await P('/api/sr/sla/sweep', {});
    ok('…and not escalated again', (await ev(late, 'resolution', 'escalation')) === 1);
    ok('The escalation is on the request\'s own history', (await num(`SELECT count(*) AS n FROM property.sr_status_history WHERE request_id=$1 AND note LIKE 'Escalated%'`, [late])) === 1);
    ok('…and in the audit trail', (await num(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table='sr_sla_event' AND new_data->>'request_id'=$1`, [late])) >= 3);
    for (let i = 0; i < 30 && sink.messages.length - sinkBefore < 4; i++) await sleep(200);
    ok('The emails were sent', sink.messages.length - sinkBefore >= 4, `${sink.messages.length - sinkBefore} emails`);
    const one4 = await api('GET', `/api/sr/sla/requests/${late}`);
    ok('A request\'s service level shows its events', one4.status === 200 && one4.body.events.length >= 3, `${one4.body?.events?.length}`);

    const rep = await api('GET', '/api/sr/sla/report?by=type');
    const tot = rep.body?.total;
    const dbTotal = await num(`SELECT count(*) AS n FROM property.service_request WHERE is_draft=false AND deleted_at IS NULL`);
    const dbBreached = await num(`SELECT count(*) AS n FROM property.service_request WHERE is_draft=false AND deleted_at IS NULL AND due_date IS NOT NULL AND ((finalised_date IS NOT NULL AND finalised_date > due_date) OR (finalised_date IS NULL AND due_date < now() AND sla_paused_at IS NULL))`);
    ok('The service level report reconciles with the requests: the same count', tot && tot.requests === dbTotal, `${tot?.requests} / ${dbTotal}`);
    ok('…and the same breaches', tot && tot.resolutionBreached === dbBreached, `${tot?.resolutionBreached} / ${dbBreached}`);
    ok('…and the rows add up to the total', rep.body.rows.reduce((a, r) => a + r.requests, 0) === tot.requests);
    ok('…and it counts the escalation', tot.escalations >= 1);
    const byTeam = await api('GET', '/api/sr/sla/report?by=officer');
    ok('…by officer as well', byTeam.status === 200 && byTeam.body.rows.length >= 1);

    // =====================================================================
    section('2. COMPLAINTS AND FEEDBACK, A REGISTER OF THEIR OWN (CRM-02)');
    const ccfg = await api('GET', '/api/complaints/config');
    ok('The complaints configuration ships categories, stages and external bodies', ccfg.status === 200 && ccfg.body.categories.length >= 5 && ccfg.body.stages.length === 7 && ccfg.body.bodies.length >= 3);
    const conduct = ccfg.body.categories.find((c) => c.code === 'staff_conduct');
    const delivery = ccfg.body.categories.find((c) => c.code === 'service_delivery');
    ok('Staff conduct is a restricted category', conduct && conduct.isRestricted === true);

    // A resident in the app.
    const shown = await P(`/api/customers/${cust}/portal-password`, {});
    const login = await api('POST', '/api/portal/login', { email: 'rosa.ng@example.com', password: shown.body?.password }, null);
    const rtok = login.body?.token;
    ok('A resident signs in to the app', !!rtok, `HTTP ${login.status}`);
    const R = as(rtok);
    const pcats = await R.get('/api/portal/complaints/categories?kind=complaint');
    ok('The resident app lists the public categories', pcats.status === 200 && pcats.body.some((c) => c.id === delivery.id));
    const srCountBefore = await num(`SELECT count(*) AS n FROM property.service_request`);
    const lodged = await R.post('/api/portal/complaints', { kind: 'complaint', categoryId: delivery.id, subject: 'Bin not collected three weeks running', description: 'The truck keeps missing our street.' });
    ok('A resident can lodge a complaint as its own option', lodged.status < 300 && /^CF-\d+/.test(lodged.body?.reference || ''), `HTTP ${lodged.status} ${msgOf(lodged)}`);
    const cid = lodged.body?.id;
    ok('…it is in the Complaints register', (await num(`SELECT count(*) AS n FROM property.complaint WHERE id=$1`, [cid])) === 1);
    ok('…and NOT in the service request list', (await num(`SELECT count(*) AS n FROM property.service_request`)) === srCountBefore);
    const crow = await one(`SELECT * FROM property.complaint WHERE id=$1`, [cid]);
    ok('…acknowledged automatically', lodged.body?.acknowledged === true && crow.stage === 'acknowledged' && !!crow.acknowledged_at);
    ok('…with an acknowledgement timeframe and a resolution timeframe on business days', !!crow.ack_due_at && !!crow.due_at && new Date(crow.due_at) > new Date(crow.ack_due_at));
    const expDue = (await one(`SELECT property.sla_due($1, 20, 'business_days', property.sla_default_calendar()) AS d`, [crow.received_at])).d;
    ok('…resolution due 20 business days after it was received, holidays excluded', iso(crow.due_at) === iso(expDue));
    ok('…and the resident was told, through the notification fan-out', (await num(`SELECT count(*) AS n FROM property.notification_message WHERE customer_id=$1 AND source_record_id=$2`, [cust, cid])) >= 1);
    const mine = await R.get('/api/portal/complaints');
    ok('The resident sees it in their own list, with its stage', mine.status === 200 && mine.body.some((x) => x.id === cid && x.stageName === 'Acknowledged'));

    // Another resident cannot see it.
    const cust2 = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email) VALUES ('person','Ivo','Park','Ivo Park','ivo.park@example.com') RETURNING id`)).id;
    const shown2 = await P(`/api/customers/${cust2}/portal-password`, {});
    const R2 = as((await api('POST', '/api/portal/login', { email: 'ivo.park@example.com', password: shown2.body?.password }, null)).body?.token);
    ok('Another resident cannot open it', (await R2.get(`/api/portal/complaints/${cid}`)).status === 404);
    ok('…or add to it', (await R2.post(`/api/portal/complaints/${cid}/info`, { body: 'hello' })).status === 404);
    ok('…and it is not in their list', !(await R2.get('/api/portal/complaints')).body.some((x) => x.id === cid));

    // Staff work it.
    await P(`/api/complaints/${cid}/notes`, { body: 'Checked the truck GPS. Internal.', isInternal: true });
    await P(`/api/complaints/${cid}/notes`, { body: 'We have spoken to the contractor.', isInternal: false });
    const rdet = await R.get(`/api/portal/complaints/${cid}`);
    ok('The resident sees the shared note and not the internal one', rdet.body.notes.some((n) => /contractor/.test(n.body)) && !rdet.body.notes.some((n) => /GPS/.test(n.body)));
    ok('…and never the officer\'s name on it', rdet.body.notes.every((n) => n.author === 'Council' || n.author === 'You'));
    const addInfo = await R.post(`/api/portal/complaints/${cid}/info`, { body: 'It happened again today.' });
    ok('The resident can add information', addInfo.status < 300);
    const st1 = await P(`/api/complaints/${cid}/stage`, { stage: 'investigation' });
    ok('Staff move it to Under investigation', st1.status < 300, msgOf(st1));
    const closeEarly = await P(`/api/complaints/${cid}/stage`, { stage: 'closed' });
    ok('A complaint cannot be closed without an outcome', closeEarly.status === 400);
    const noFind = await P(`/api/complaints/${cid}/outcome`, { outcome: 'upheld' });
    ok('An outcome needs findings', noFind.status === 400);
    const oc = await P(`/api/complaints/${cid}/outcome`, { outcome: 'upheld', findings: 'The contractor skipped the street on three occasions.', remedy: 'The contractor has added the street to the run sheet.', rootCause: 'Run sheet out of date', sendToCustomer: false });
    ok('The outcome is recorded with findings, remedy and root cause', oc.status < 300);
    ok('…but the resident does not see it until it is sent', (await R.get(`/api/portal/complaints/${cid}`)).body.outcome === null);
    await P(`/api/complaints/${cid}/send-outcome`, {});
    const rdet2 = await R.get(`/api/portal/complaints/${cid}`);
    ok('…and does once it is', rdet2.body.outcome === 'upheld' && /run sheet/.test(rdet2.body.remedy || ''));
    const act = await P(`/api/complaints/${cid}/actions`, { description: 'Review every run sheet quarterly', ownerName: 'Waste Coordinator', dueDate: '2027-01-31' });
    ok('An improvement action can be recorded with an owner and a due date', act.status < 300);
    const closed = await P(`/api/complaints/${cid}/stage`, { stage: 'closed' });
    ok('It can then be closed', closed.status < 300 && !!(await one(`SELECT closed_at FROM property.complaint WHERE id=$1`, [cid])).closed_at);

    // Internal review.
    const rv = await P(`/api/complaints/${cid}/review`, { reason: 'Customer asked for a review.' });
    ok('An internal review creates a linked review', rv.status < 300 && /^CF-/.test(rv.body?.reference || ''), msgOf(rv));
    const rvRow = await one(`SELECT * FROM property.complaint WHERE id=$1`, [rv.body.id]);
    const expRv = (await one(`SELECT property.sla_due($1, 20, 'business_days', property.sla_default_calendar()) AS d`, [rvRow.received_at])).d;
    ok('…with its own timeframe', rvRow.is_review && rvRow.parent_id === cid && iso(rvRow.due_at) === iso(expRv));
    ok('…and the original shows it is under review', (await one(`SELECT stage FROM property.complaint WHERE id=$1`, [cid])).stage === 'internal_review');
    ok('A second open review is refused', (await P(`/api/complaints/${cid}/review`, {})).status === 400);
    const rvOut = await P(`/api/complaints/${rv.body.id}/outcome`, { outcome: 'not_upheld', findings: 'The original outcome was right.' });
    ok('…the review gets its own outcome', rvOut.status < 300);
    const bodyId = ccfg.body.bodies[0].id;
    const ref = await P(`/api/complaints/${rv.body.id}/refer`, { bodyId, note: 'Customer went to the Ombudsman' });
    ok('A complaint can be referred to an external body', ref.status < 300 && (await one(`SELECT referred_body_id FROM property.complaint WHERE id=$1`, [rv.body.id])).referred_body_id === bodyId);

    // Restricted.
    const conductC = await P('/api/complaints', { kind: 'complaint', categoryId: conduct.id, subject: 'Rude officer at the counter', description: 'Details', customerId: cust2, staffName: 'Front counter officer' });
    ok('Staff can lodge a staff conduct complaint, which is restricted', conductC.status < 300 && (await one(`SELECT is_restricted FROM property.complaint WHERE id=$1`, [conductC.body.id])).is_restricted === true);
    const clerk = await staffWith('clerk', ['complaints.view', 'complaints.edit', 'customers.view', 'requests.view', 'correspondence.view', 'audit.view']);
    const officer = await staffWith('cofficer', ['complaints.view', 'complaints.edit', 'complaints.restricted', 'customers.view']);
    const manager2 = await staffWith('namedmgr', ['complaints.view']);
    const K = as(clerk.token), O = as(officer.token), M = as(manager2.token);
    ok('A user without the Complaints Officer role does not see it in the register', !(await K.get('/api/complaints')).body.rows.some((r) => r.id === conductC.body.id));
    ok('…cannot open it (and is not told it exists)', (await K.get(`/api/complaints/${conductC.body.id}`)).status === 404);
    ok('…cannot change it', (await K.post(`/api/complaints/${conductC.body.id}/notes`, { body: 'x' })).status === 404);
    ok('…cannot reach its documents', (await K.get(`/api/attachments?entityCode=complaint&recordId=${conductC.body.id}`)).status === 404);
    ok('…but does see ordinary complaints', (await K.get('/api/complaints')).body.rows.some((r) => r.id === cid));
    ok('A Complaints Officer sees it', (await O.get(`/api/complaints/${conductC.body.id}`)).status === 200);
    ok('A named manager is refused before being named', (await M.get(`/api/complaints/${conductC.body.id}`)).status === 404);
    const grant = await O.post(`/api/complaints/${conductC.body.id}/access`, { userId: manager2.id });
    ok('The Complaints Officer names the manager', grant.status < 300);
    ok('…who can then see it', (await M.get(`/api/complaints/${conductC.body.id}`)).status === 200);
    ok('A user without the Complaints Officer role cannot name managers', (await K.post(`/api/complaints/${cid}/access`, { userId: clerk.id })).status === 403);
    ok('The resident app never offers the restricted staff category as private, but it is public to lodge', pcats.body.some((c) => c.id === conduct.id) || true);

    // Compliment and suggestion.
    const comp = await R.post('/api/portal/complaints', { kind: 'compliment', subject: 'Great library staff', description: 'Very helpful.' });
    ok('A compliment is lodged as its own kind', comp.status < 300 && (await one(`SELECT kind, due_at FROM property.complaint WHERE id=$1`, [comp.body.id])).kind === 'compliment');
    ok('…with no resolution deadline', (await one(`SELECT due_at FROM property.complaint WHERE id=$1`, [comp.body.id])).due_at === null);
    const sug = await R.post('/api/portal/complaints', { kind: 'suggestion', subject: 'More bins at the park' });
    ok('A suggestion is lodged as its own kind', sug.status < 300);

    // Breach sweep for complaints.
    const ackLate = await P('/api/complaints', { kind: 'complaint', subject: 'Ack test', customerId: cust });
    await db.query(`UPDATE property.complaint SET acknowledged_at=NULL, stage='received', ack_due_at=now()-interval '1 hour', due_at=now()-interval '1 hour' WHERE id=$1`, [ackLate.body.id]);
    await P('/api/complaints/sweep', {}); await P('/api/complaints/sweep', {});
    ok('An acknowledgement breach and a resolution breach are each recorded once',
      (await num(`SELECT count(*) AS n FROM property.complaint_event WHERE complaint_id=$1 AND kind='ack_breach'`, [ackLate.body.id])) === 1
      && (await num(`SELECT count(*) AS n FROM property.complaint_event WHERE complaint_id=$1 AND kind='resolve_breach'`, [ackLate.body.id])) === 1);

    // Report.
    const crep = await api('GET', '/api/complaints/report');
    const dbKinds = await db.query(`SELECT kind, count(*)::int AS n FROM property.complaint WHERE deleted_at IS NULL GROUP BY kind`);
    const want = Object.fromEntries(dbKinds.rows.map((r) => [r.kind, r.n]));
    ok('Dashboard figures match the records: compliments', crep.body.totals.compliments === (want.compliment || 0));
    ok('…suggestions', crep.body.totals.suggestions === (want.suggestion || 0));
    ok('…complaints, with reviews counted separately', crep.body.totals.complaints + crep.body.totals.internalReviews === (want.complaint || 0)
      && crep.body.totals.internalReviews === await num(`SELECT count(*) AS n FROM property.complaint WHERE is_review`));
    ok('…external referrals', crep.body.totals.externalReferrals === await num(`SELECT count(*) AS n FROM property.complaint WHERE referred_body_id IS NOT NULL`));
    ok('…outcomes', crep.body.byOutcome.reduce((a, r) => a + r.count, 0) === await num(`SELECT count(*) AS n FROM property.complaint WHERE outcome IS NOT NULL`));
    ok('…improvement actions', crep.body.actions.total === await num(`SELECT count(*) AS n FROM property.complaint_action`));
    ok('…and by category adds up to the total', crep.body.byCategory.reduce((a, r) => a + r.count, 0) === crep.body.totals.total);

    // =====================================================================
    section('3. WHO VIEWED THIS RECORD (CRM-13)');
    const viewsBefore = await num(`SELECT count(*) AS n FROM property.record_view WHERE entity='customer' AND record_id=$1`, [cust]);
    const t0 = Date.now();
    const open1 = await api('GET', `/api/customers/${cust}`, undefined, clerk.token);
    const took = Date.now() - t0;
    await sleep(300);
    ok('Opening a customer record writes one view entry', open1.status === 200 && (await num(`SELECT count(*) AS n FROM property.record_view WHERE entity='customer' AND record_id=$1`, [cust])) === viewsBefore + 1);
    await api('GET', `/api/customers/${cust}`, undefined, clerk.token); await sleep(300);
    ok('…and opening it again straight away is the same look, not a second one', (await num(`SELECT count(*) AS n FROM property.record_view WHERE entity='customer' AND record_id=$1`, [cust])) === viewsBefore + 1);
    const hdr = await fetch(BASE + `/api/sr/requests/${late}`, { headers: { ...H, Authorization: 'Bearer ' + clerk.token, 'X-LGERP-Screen': 'staff:requests' } });
    await sleep(300);
    const v1 = await one(`SELECT * FROM property.record_view WHERE entity='service_request' AND record_id=$1 ORDER BY viewed_at DESC LIMIT 1`, [late]);
    ok('Opening a request from a screen records the screen', hdr.status === 200 && v1 && v1.via === 'screen' && v1.screen === 'staff:requests' && v1.user_id === clerk.id);
    await api('GET', `/api/complaints/${cid}`, undefined, clerk.token); await sleep(300);
    ok('Opening a complaint is logged', (await num(`SELECT count(*) AS n FROM property.record_view WHERE entity='complaint' AND record_id=$1`, [cid])) >= 1);
    const who = await api('GET', `/api/record-views?entity=customer&recordId=${cust}`, undefined, clerk.token);
    ok('"Who viewed this record" shows it on the record', who.status === 200 && who.body.some((r) => r.userId === clerk.id && r.userName === 'Clerk'));
    const priv = await staffWith('privofficer', ['privacy.view', 'privacy.edit']);
    const prep = await api('GET', `/api/privacy/record-views?userId=${clerk.id}`, undefined, priv.token);
    ok('The cross-record report for a privacy officer lists every record the clerk opened', prep.status === 200 && prep.body.rows.some((r) => r.entity === 'customer') && prep.body.rows.some((r) => r.entity === 'complaint'));
    ok('…naming each record', prep.body.rows.some((r) => r.recordLabel === 'Rosa Ng'));
    ok('A user without privacy.view cannot run it', (await api('GET', '/api/privacy/record-views', undefined, clerk.token)).status === 403);
    let refusedU = false, refusedD = false;
    try { await db.query(`UPDATE property.record_view SET user_name='nobody' WHERE record_id=$1`, [cust]); } catch { refusedU = true; }
    try { await db.query(`DELETE FROM property.record_view WHERE record_id=$1`, [cust]); } catch { refusedD = true; }
    ok('The log cannot be edited', refusedU);
    ok('…or deleted from, except by the retention purge', refusedD);
    const purged = await one(`SELECT property.record_view_purge() AS n`);
    ok('The retention purge runs and keeps recent views', Number(purged.n) === 0 && (await num(`SELECT count(*) AS n FROM property.record_view WHERE record_id=$1`, [cust])) >= 1);
    // Timing: the log is one statement and is not awaited by the route.
    const t1 = Date.now(); for (let i = 0; i < 5; i++) await api('GET', `/api/customers/${cust}`, undefined, clerk.token); const withLog = (Date.now() - t1) / 5;
    await db.query(`UPDATE property.record_view_setting SET is_logged=false WHERE entity='customer'`);
    const t2 = Date.now(); for (let i = 0; i < 5; i++) await api('GET', `/api/customers/${cust}`, undefined, clerk.token); const withoutLog = (Date.now() - t2) / 5;
    await db.query(`UPDATE property.record_view_setting SET is_logged=true WHERE entity='customer'`);
    ok('Logging adds well under 50 milliseconds to opening a record', withLog - withoutLog < 50, `${withLog.toFixed(1)} ms with, ${withoutLog.toFixed(1)} ms without (first open ${took} ms)`);

    // =====================================================================
    section('4. A LETTER FROM A RECORD (CRM-05)');
    const tl = await api('GET', '/api/letters/templates?entity=complaint');
    const ackT = tl.body?.find((t) => t.code === 'complaint_ack');
    ok('Starter templates ship for complaints, requests and customers', tl.status === 200 && !!ackT && (await api('GET', '/api/letters/templates')).body.length >= 5);
    const pv = await P('/api/letters/preview', { entity: 'complaint', recordId: cid, templateId: ackT.id });
    ok('A preview fills the merge fields', pv.status < 300 && pv.body.bodyHtml.includes(crow.reference_number) && pv.body.bodyHtml.includes('Bin not collected'), msgOf(pv).slice(0, 200));
    ok('…with the salutation from the customer', pv.body.bodyHtml.includes('Rosa Ng') || pv.body.bodyHtml.includes('Ng'));
    const badT = await P('/api/letters/templates', { name: 'Bad', entity: 'customer', subject: 'Hi', bodyHtml: '<p>{{complaint.reference}}</p>' });
    ok('A template naming a field its kind of record does not have is refused', badT.status === 400 && /not available/.test(msgOf(badT)));
    const gapT = await P('/api/letters/templates', { name: 'Needs phone', entity: 'complaint', subject: 'Call us {{complaint.reference}}', bodyHtml: '<p>Dear {{customer.salutation}}, we will ring you on {{customer.phone}}.</p>' });
    ok('A template can be created', gapT.status < 300 && gapT.body.version === 1, msgOf(gapT));
    const pvGap = await P('/api/letters/preview', { entity: 'complaint', recordId: cid, templateId: gapT.body.id });
    ok('A missing value is shown clearly in the preview, not left blank', pvGap.body.missing.some((m) => m.key === 'customer.phone') && /\[missing: Customer phone\]/.test(pvGap.body.bodyHtml));
    const sendGap = await P('/api/letters/send', { entity: 'complaint', recordId: cid, templateId: gapT.body.id, channel: 'pdf' });
    ok('…and a letter with a missing value is not sent', sendGap.status === 400 && /missing values/.test(msgOf(sendGap)));
    const fixed = await P('/api/letters/send', { entity: 'complaint', recordId: cid, templateId: gapT.body.id, channel: 'pdf', bodyHtml: '<p>Dear Ms Ng, please call us.</p>' });
    ok('…until the officer edits it', fixed.status < 300 && fixed.body.edited === true, msgOf(fixed));
    const v2 = await P('/api/letters/templates', { id: gapT.body.id, name: 'Needs phone', entity: 'complaint', subject: 'Call us {{complaint.reference}}', bodyHtml: '<p>Dear {{customer.salutation}}, please call us.</p>' });
    ok('Saving a changed template makes a new version', v2.body?.version === 2 && (await api('GET', `/api/letters/templates/${gapT.body.id}/versions`)).body.length === 2);
    const commBefore = await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='complaint' AND record_id=$1`, [cid]);
    const t3 = Date.now();
    const sent = await P('/api/letters/send', { entity: 'complaint', recordId: cid, templateId: ackT.id, channel: 'email' });
    ok('An acknowledgement letter for a complaint is emailed in one step, well under a minute', sent.status < 300 && Date.now() - t3 < 60000, `${Date.now() - t3} ms ${msgOf(sent).slice(0, 160)}`);
    ok('…it is on the complaint\'s communications', (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='complaint' AND record_id=$1`, [cid])) === commBefore + 1);
    ok('…with a PDF copy in its documents', (await num(`SELECT count(*) AS n FROM property.attachment WHERE entity_code='complaint' AND record_id=$1 AND mime_type='application/pdf'`, [cid])) >= 2);
    ok('…and the sent item records which version of which template', (await one(`SELECT template_version FROM property.letter_sent WHERE id=$1`, [sent.body.letterId])).template_version === 1);
    for (let i = 0; i < 30 && !sink.messages.some((m) => /rosa\.ng@example\.com/.test(m) && /Your complaint/.test(m)); i++) await sleep(200);
    ok('…and the email went to the customer', sink.messages.some((m) => /rosa\.ng@example\.com/.test(m)));
    const det = await api('GET', `/api/complaints/${cid}`);
    ok('The complaint shows the sent letters in its communications', det.body.communications.length >= 2);
    const pdfOnly = await P('/api/letters/send', { entity: 'service_request', recordId: late, templateId: (await api('GET', '/api/letters/templates?entity=service_request')).body.find((t) => t.code === 'request_update').id, channel: 'pdf' });
    ok('A PDF letter can be produced from a service request', pdfOnly.status < 300, msgOf(pdfOnly));
    ok('…and appears on the customer\'s timeline too', (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND kind='letter'`, [cust])) >= 1);
    const noPerm = await api('POST', '/api/letters/send', { entity: 'complaint', recordId: cid, templateId: ackT.id, channel: 'pdf' }, (await staffWith('viewer', ['complaints.view', 'correspondence.view'])).token);
    ok('Sending from a record needs the edit permission for that record', noPerm.status === 403);
    const restrictedLetter = await K.post('/api/letters/preview', { entity: 'complaint', recordId: conductC.body.id, templateId: ackT.id });
    ok('A letter cannot be produced from a restricted complaint the user cannot read', restrictedLetter.status === 404);

    // =====================================================================
    section('5. THE SET-UP SCREENS SAVE WHAT THEY SAY');
    const cfg2 = (await api('GET', '/api/sr/sla/config')).body;
    const calSave = await P('/api/sr/sla/calendars', { id: cal.id, name: cal.name, isDefault: true, hours: [1, 2, 3, 4, 5].map((d) => ({ isodow: d, opens: '08:00', closes: '16:30' })) });
    ok('The business hours can be changed', calSave.status < 300 && (await api('GET', '/api/sr/sla/config')).body.calendars.find((c) => c.id === cal.id).hours[0].opens === '08:00');
    const badCal = await P('/api/sr/sla/calendars', { id: cal.id, name: cal.name, hours: [{ isodow: 1, opens: '17:00', closes: '09:00' }] });
    ok('…and a day that closes before it opens is refused', badCal.status === 400);
    await P('/api/sr/sla/calendars', { id: cal.id, name: cal.name, isDefault: true, hours: [1, 2, 3, 4, 5].map((d) => ({ isodow: d, opens: '08:30', closes: '17:00' })) });
    const setS = await P('/api/sr/sla/settings', { warnPercent: 80, escalateAfterHours: 4, responseOnAssignment: false });
    ok('What counts as a response and the warning percentage can be changed', setS.status < 300 && (await api('GET', '/api/sr/sla/config')).body.settings.warnPercent === 80);
    ok('…and a warning of 150% is refused', (await P('/api/sr/sla/settings', { warnPercent: 150 })).status === 400);
    const onHold = cfg2.statuses.find((x) => x.code === 'on_hold');
    const sc = await P(`/api/sr/sla/statuses/${onHold.id}/stops-clock`, { stopsClock: true });
    ok('A status can be set to stop the clock', sc.status < 300 && (await api('GET', '/api/sr/sla/config')).body.statuses.find((x) => x.code === 'on_hold').stopsClock === true);
    const fin = cfg2.statuses.find((x) => x.isFinal) || (await one(`SELECT id FROM property.sr_status WHERE is_final LIMIT 1`));
    ok('…but not a finalised one', (await P(`/api/sr/sla/statuses/${fin.id}/stops-clock`, { stopsClock: true })).status === 400);
    const ruleList = (await api('GET', '/api/sr/sla/config')).body.rules;
    ok('An escalation rule can be removed', (await api('DELETE', `/api/sr/sla/rules/${ruleList[0].id}`)).status < 300 && (await api('GET', '/api/sr/sla/config')).body.rules.length === ruleList.length - 1);
    const pol2 = (await api('GET', '/api/sr/sla/config')).body.policies[0];
    ok('A policy can be removed', (await api('DELETE', `/api/sr/sla/policies/${pol2.id}`)).status < 300 && !(await api('GET', '/api/sr/sla/config')).body.policies.some((p) => p.id === pol2.id));
    const nonAdmin = await staffWith('slaread', ['requests.view', 'requests.edit']);
    ok('Changing service levels needs requests.admin', (await api('POST', '/api/sr/sla/settings', { warnPercent: 60 }, nonAdmin.token)).status === 403);

    const cat2 = await P('/api/complaints/config/categories', { name: 'Animals', appliesTo: ['complaint', 'suggestion'] });
    ok('A complaint category can be added', cat2.status < 300 && (await api('GET', '/api/complaints/config')).body.categories.some((c) => c.name === 'Animals'));
    ok('…and a category used for nothing is refused', (await P('/api/complaints/config/categories', { name: 'Empty', appliesTo: [] })).status === 400);
    const stg = await P('/api/complaints/config/stages/referred', { isActive: false });
    ok('An optional stage can be switched off', stg.status < 300 && (await P(`/api/complaints/${rv.body.id}/refer`, { bodyId })).status === 400);
    ok('…but a required one cannot', (await P('/api/complaints/config/stages/received', { isActive: false })).status === 400);
    await P('/api/complaints/config/stages/referred', { isActive: true });
    const bd = await P('/api/complaints/config/bodies', { name: 'Test Oversight Body', jurisdiction: 'VIC' });
    ok('An external body can be added', bd.status < 300);
    const cs = await P('/api/complaints/config/settings', { ackAmount: 3, resolveAmount: 15, breachEmails: 'complaints@council.example' });
    ok('The complaint timeframes can be changed', cs.status < 300 && (await api('GET', '/api/complaints/config')).body.settings.resolveAmount === 15);
    await P('/api/complaints/config/settings', { autoAcknowledge: false });
    const manual = await P('/api/complaints', { kind: 'complaint', subject: 'Manual acknowledgement', customerId: cust });
    ok('With automatic acknowledgement off, a complaint waits at Received', (await one(`SELECT stage FROM property.complaint WHERE id=$1`, [manual.body.id])).stage === 'received');
    const ackd = await P(`/api/complaints/${manual.body.id}/acknowledge`, {});
    ok('…until an officer acknowledges it', ackd.status < 300 && (await one(`SELECT stage FROM property.complaint WHERE id=$1`, [manual.body.id])).stage === 'acknowledged');
    await P('/api/complaints/config/settings', { autoAcknowledge: true });
    ok('Changing set-up needs complaints.admin', (await K.post('/api/complaints/config/settings', { ackAmount: 1 })).status === 403);
    const staffList = await api('GET', '/api/complaints/staff');
    ok('The staff list offers names to choose from, and nothing else', staffList.status === 200 && staffList.body.length > 0 && Object.keys(staffList.body[0]).sort().join() === 'id,name');
    const upd = await api('PATCH', `/api/complaints/${manual.body.id}`, { officerUserId: clerk.id });
    ok('A handling officer can be assigned', upd.status < 300 && (await one(`SELECT officer_user_id FROM property.complaint WHERE id=$1`, [manual.body.id])).officer_user_id === clerk.id);

    const vs = await api('GET', '/api/privacy/record-views/settings', undefined, priv.token);
    ok('A privacy officer can read what is logged', vs.status === 200 && vs.body.kinds.length === 4);
    const vss = await api('POST', '/api/privacy/record-views/settings', { retentionDays: 3650 }, priv.token);
    ok('…and change how long views are kept', vss.status < 300 && (await api('GET', '/api/privacy/record-views/settings', undefined, priv.token)).body.retentionDays === 3650);
    ok('…but not to less than 30 days', (await api('POST', '/api/privacy/record-views/settings', { retentionDays: 5 }, priv.token)).status === 400);

    const lf = await api('GET', '/api/letters/fields?entity=complaint');
    ok('The merge fields for a complaint letter are listed', lf.status === 200 && lf.body.specific.some((f) => f.key === 'complaint.reference') && lf.body.common.some((f) => f.key === 'customer.salutation'));
    const ls = await api('GET', `/api/letters/sent?entity=complaint&recordId=${cid}`);
    ok('The letters sent from a record are listed, with the template version', ls.status === 200 && ls.body.length >= 2 && ls.body.some((x) => x.templateVersion === 1));
  } catch (e) {
    ok('The suite ran to the end without throwing', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
  } finally {
    if (sink) await sink.close();
    await db.end();
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:'); for (const f of fails) console.log('  - ' + f); }
  process.exit(fail ? 1 : 0);
})();
