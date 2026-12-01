#!/usr/bin/env node
/* =============================================================================
 * crm3test.js: THE CONTACT CENTRE (CRM-01), against a replay of NICE CXone's
 * contact events.
 *
 *   An inbound call pops the matching customer inside two seconds; several
 *   matches give a pick list and none offers a new customer; each call writes
 *   exactly one Communication even when its events arrive twice; a request
 *   raised from a call shows the call; an unsigned or wrongly signed event is
 *   refused; the settings are per council and audited; the report counts
 *   calls by queue and agent, calls with requests, and first contact
 *   resolution.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const TEST_DB = 'lgerp_crm3test';
const PORT = 4317;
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
  console.log('iConciergeCRM CRM contact centre self-test, building a throwaway test database…');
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

  const SECRET = 'replay-signing-secret-for-the-test';
  const signed = async (body, secret = SECRET) => {
    const raw = JSON.stringify(body);
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const r = await fetch(BASE + '/api/cc/events', { method: 'POST', headers: { ...H, 'X-CC-Signature': sig }, body: raw });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
    return { status: r.status, body: j, text: t };
  };
  const ev = (contactId, Status, extra = {}) => ({ ContactId: contactId, Status, ANI: '+61 412 345 678', DNIS: '1300000000', AgentId: '4401', AgentName: 'Pat Agent', SkillName: 'Customer Service', ...extra });
  try {
    section('1. THE CONNECTION, PER COUNCIL AND AUDITED');
    const off = await signed(ev('C-0', 'Incoming'));
    ok('With the connection off, events are refused', off.status === 403);
    const save = await P('/api/cc/config', { provider: 'replay', isEnabled: true, webhookSecret: SECRET, region: 'au1', businessUnit: '4600001', queues: [] });
    ok('The connection is configured', save.status < 300 && save.body.isEnabled === true && save.body.hasWebhookSecret === true, msgOf(save));
    ok('…and the secret is never handed back', !JSON.stringify(save.body).includes(SECRET));
    const stored = await one(`SELECT webhook_secret FROM property.cc_config WHERE id=1`);
    ok('…and is sealed in the database, not stored as typed', stored.webhook_secret && stored.webhook_secret !== SECRET);
    const aud = await one(`SELECT new_data FROM audit.audit_log WHERE entity_table='cc_config' ORDER BY changed_at DESC LIMIT 1`);
    ok('…and the change is audited without the secret', aud && aud.new_data.webhookSecret === '(replaced)' && aud.new_data.region === 'au1');
    ok('Testing the connection answers', (await P('/api/cc/config/test', {})).body?.ok === true);
    const clerk = await (async () => {
      const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ('cc_agent','cc_agent',$1) RETURNING id`, [['requests.view', 'requests.edit', 'customers.view']])).id;
      await db.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                      VALUES ('pat.agent','pat.agent@council.example','Pat Agent', crypt('Test-pass-2026!', gen_salt('bf', 8)), $1, true, false)`, [role]);
      return (await api('POST', '/api/auth/login', { username: 'pat.agent', password: 'Test-pass-2026!' }, null)).body?.token;
    })();
    ok('Changing the connection needs requests.admin', (await api('POST', '/api/cc/config', { region: 'x' }, clerk)).status === 403);

    section('2. AN INBOUND CALL POPS THE CUSTOMER');
    const cust = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email, mobile) VALUES ('person','Lena','Ross','Lena Ross','lena.ross@example.com','0412 345 678') RETURNING id`)).id;
    const bad = await signed(ev('C-1', 'Incoming'), 'not-the-secret');
    ok('An event signed with the wrong secret is refused', bad.status === 401);
    const unsigned = await fetch(BASE + '/api/cc/events', { method: 'POST', headers: H, body: JSON.stringify(ev('C-1', 'Incoming')) });
    ok('…and an unsigned one', unsigned.status === 401);
    const t0 = Date.now();
    const started = await signed(ev('C-1', 'Incoming'));
    const pop = await api('GET', `/api/cc/pop?ani=${encodeURIComponent('+61412345678')}&contactId=C-1`, undefined, clerk);
    const took = Date.now() - t0;
    ok('An inbound call pops the matching customer inside two seconds', started.status === 200 && pop.status === 200 && pop.body.match === 'one' && pop.body.call.customerId === cust && took < 2000, `${took} ms, ${pop.body?.match}`);
    ok('…matching +61 412 345 678 to 0412 345 678', pop.body.matches[0]?.id === cust);
    const shared = await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, phone) VALUES ('person','Sam','Lee','Sam Lee','(02) 9555 1234') RETURNING id`);
    await db.query(`INSERT INTO property.customer (kind, first_name, last_name, full_name, phone) VALUES ('person','Jo','Lee','Jo Lee','02 9555 1234')`);
    const many = await api('GET', `/api/cc/pop?ani=0295551234&contactId=C-2`, undefined, clerk);
    ok('A number two customers share gives a short pick list', many.body.match === 'many' && many.body.matches.length === 2 && !many.body.call.customerId);
    const pick = await api('POST', `/api/cc/calls/${many.body.call.id}/customer`, { customerId: shared.id }, clerk);
    ok('…and the agent picks one', pick.status < 300 && pick.body.customerId === shared.id);
    const none = await api('GET', `/api/cc/pop?ani=0299998888&contactId=C-3`, undefined, clerk);
    ok('An unknown number offers search or a new customer', none.body.match === 'none' && none.body.matches.length === 0);

    section('3. ONE CALL, ONE COMMUNICATION');
    await signed(ev('C-1', 'Active'));
    const callId = pop.body.call.id;
    const made = await api('POST', `/api/cc/calls/${callId}/request`, { typeId: (await one(`SELECT t.id FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) LIMIT 1`)).id, description: 'Caller reports a fallen branch', location: '3 Call Street', locationKind: 'address' }, clerk);
    ok('A service request is raised from the call in one step', made.status < 300 && !!made.body.requestId, msgOf(made).slice(0, 160));
    const sr = await one(`SELECT channel, customer_id FROM property.service_request WHERE id=$1`, [made.body.requestId]);
    ok('…with the caller as its customer and Phone as its channel', sr.customer_id === cust && sr.channel === 'phone');
    const other = (await P('/api/sr/requests', { typeId: (await one(`SELECT type_id FROM property.service_request WHERE id=$1`, [made.body.requestId])).type_id, customerId: cust, location: '9 Other St', locationKind: 'address', description: 'Earlier request' })).body.id;
    const link = await api('POST', `/api/cc/calls/${callId}/link`, { requestId: other }, clerk);
    ok('The call can be linked to an existing request too', link.status < 300 && link.body.requests.length === 2);
    await api('POST', `/api/cc/calls/${callId}/wrap-up`, { note: 'Advised a crew will attend.' }, clerk);
    await signed(ev('C-1', 'Disconnected', { RecordingId: 'REC-77' }));
    await signed(ev('C-1', 'Disconnected', { RecordingId: 'REC-77' }));
    const comms = await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND kind='phone'`, [cust]);
    ok('The call ending twice writes exactly one Communication on the customer', comms === 1, `${comms}`);
    const c1 = await one(`SELECT * FROM property.communication WHERE entity_code='customer' AND record_id=$1 AND kind='phone'`, [cust]);
    ok('…carrying the contact id, agent, queue, length and recording', /C-1/.test(c1.body) && /Pat Agent/.test(c1.body) && /REC-77/.test(c1.body) && /Customer Service/.test(c1.subject) && /Wrap-up: Advised/.test(c1.body), c1.body);
    ok('The request raised on the call shows the call in its communications', (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='service_request' AND record_id=$1 AND kind='phone'`, [made.body.requestId])) === 1);
    const detail = await api('GET', `/api/sr/requests/${made.body.requestId}`);
    ok('…on the request screen', (detail.body.communications || []).some((m) => m.kind === 'phone'));
    ok('…and so does the linked one', (await num(`SELECT count(*) AS n FROM property.communication WHERE entity_code='service_request' AND record_id=$1 AND kind='phone'`, [other])) === 1);
    const callRow = await one(`SELECT status, duration_s, recording_ref FROM property.cc_call WHERE id=$1`, [callId]);
    ok('The call is ended once, with its length', callRow.status === 'ended' && callRow.duration_s >= 0 && callRow.recording_ref === 'REC-77');
    ok('There is one call row however many events arrived', (await num(`SELECT count(*) AS n FROM property.cc_call WHERE contact_id='C-1'`)) === 1);

    const list = await api('GET', '/api/cc/calls', undefined, clerk);
    ok('The calls list shows the call', list.status === 200 && list.body.some((x) => x.id === callId));
    ok('…and opens it, with its requests', (await api('GET', `/api/cc/calls/${callId}`, undefined, clerk)).body?.requests?.length === 2);
    const dial = await api('POST', '/api/cc/dial', { number: '0412 345 678' }, clerk);
    ok('Click to dial goes through the platform adapter', dial.status < 300 && /0412345678/.test(JSON.stringify(dial.body)), msgOf(dial));

    section('4. THE REPORT');
    await signed(ev('C-4', 'Incoming', { ANI: '0400000001', SkillName: 'Rates' }));
    await signed(ev('C-4', 'Disconnected', { ANI: '0400000001', SkillName: 'Rates' }));
    await api('POST', `/api/cc/calls/${many.body.call.id}/end`, {}, clerk);
    const rep = await api('GET', '/api/cc/report');
    ok('Calls by queue and by agent', rep.status === 200 && rep.body.byQueue.some((q) => q.name === 'Customer Service') && rep.body.byQueue.some((q) => q.name === 'Rates') && rep.body.byAgent.some((a) => a.name === 'Pat Agent'));
    ok('…calls with requests', rep.body.total.withRequests === 1);
    ok('…and first contact resolution, counting a call with no request as resolved', rep.body.total.firstContactResolved >= 2 && rep.body.total.firstContactResolvedPercent > 0, JSON.stringify(rep.body.total));
    ok('Queues the council does not listen to are ignored', (await P('/api/cc/config', { queues: ['Customer Service'] })).status < 300
      && (await signed(ev('C-9', 'Incoming', { SkillName: 'Parking' }))).body?.ignored === true);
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
