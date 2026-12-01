/* =============================================================================
 * smstest.js: texts sent through the council's SMS provider (migration 0352;
 * M03 BR-E03). A local server speaks the MessageMedia messages API and a
 * generic bearer-key gateway, and records what it is sent.
 *
 * Routes this suite names:
 *   GET   /api/sms/settings
 *   PATCH /api/sms/settings
 *   POST  /api/sms/test
 *   POST  /api/customers/:id/sms
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const TEST_DB = 'lgerp_smstest';
const PORT = 4259;
const SMS_PORT = 4260;
const BASE = `http://127.0.0.1:${PORT}`;
const GW = `http://127.0.0.1:${SMS_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-sms-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

const seen = []; let nextStatus = null;
const gw = http.createServer((rq, res) => {
  let raw = ''; rq.on('data', (c) => (raw += c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(raw); } catch {}
    seen.push({ path: rq.url, auth: rq.headers.authorization, body });
    const st = nextStatus || 202; nextStatus = null;
    res.writeHead(st, { 'Content-Type': 'application/json' });
    /* Build 40: Clickatell's One API answers 202 with each message accepted or not. */
    if (rq.url === '/v1/message') {
      const refuse = String(body?.messages?.[0]?.content || '').includes('REFUSE');
      return res.end(JSON.stringify({ messages: [refuse ? { accepted: false, to: body.messages[0].to, error: { code: 105, description: 'Invalid destination address' } } : { apiMessageId: 'ct-0001', accepted: true, to: body?.messages?.[0]?.to, error: null }], error: null }));
    }
    res.end(JSON.stringify(st < 300 ? (rq.url.startsWith('/v1/messages') ? { messages: [{ message_id: 'mm-0001' }] } : { id: 'gw-0001' }) : { message: 'Rejected' }));
  });
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { gw.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP SMS provider self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => gw.listen(SMS_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const cust = await val(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    await tdb.query(`UPDATE property.customer SET mobile='0412 345 678' WHERE id=$1`, [cust]);

    section('1. Simulator by default');
    let r = await api('GET', '/api/sms/settings', null, gloria);
    ok('Texts start in simulator mode with no provider', r.status === 200 && r.body.mode === 'simulator' && r.body.provider === 'none' && r.body.live === false, JSON.stringify(r.body));
    r = await api('POST', `/api/customers/${cust}/sms`, { body: 'Your bin day has moved.' }, gloria);
    ok('A text from Customer 360 is recorded and not sent', r.status < 300 && r.body.simulated === true && seen.length === 0, msgOf(r));

    section('2. Connecting MessageMedia');
    r = await api('PATCH', '/api/sms/settings', { mode: 'live' }, gloria);
    ok('Texts cannot go live with no provider', r.status === 400);
    r = await api('PATCH', '/api/sms/settings', { provider: 'messagemedia', mode: 'live', username: 'mm-api-key' }, gloria);
    ok('…nor with a provider and no key', r.status === 400 && /key/.test(msgOf(r)));
    r = await api('PATCH', '/api/sms/settings', { provider: 'messagemedia', apiUrl: `${GW}/v1/messages`, username: 'mm-api-key', apiKey: 'mm-secret-77', senderId: 'Demoshire', dataLocation: 'Australia (Sydney)', mode: 'live' }, gloria);
    ok('MessageMedia is connected and texts go live', r.status === 200 && r.body.live === true && r.body.hasKey === true, msgOf(r));
    ok('…the secret is sealed, and never shown', !JSON.stringify(r.body).includes('mm-secret-77') && !String(await val(`SELECT sms_api_key FROM property.messaging_settings WHERE id=1`)).includes('mm-secret-77'));
    ok('…and where it holds data is recorded', r.body.dataLocation === 'Australia (Sydney)');
    r = await api('POST', '/api/sms/test', { to: '0412345678' }, gloria);
    ok('A test text is sent', r.status < 300 && r.body.sent === true && r.body.providerId === 'mm-0001', JSON.stringify(r.body));
    const m = seen[seen.length - 1];
    ok('…to the MessageMedia messages API with Basic authentication', m.path === '/v1/messages' && m.auth === 'Basic ' + Buffer.from('mm-api-key:mm-secret-77').toString('base64'));
    ok('…to the number in international form, from the council\'s sender', m.body.messages[0].destination_number === '+61412345678' && m.body.messages[0].source_number === 'Demoshire');
    seen.length = 0;
    r = await api('POST', `/api/customers/${cust}/sms`, { body: 'Your bin day has moved.' }, gloria);
    ok('A text from Customer 360 now goes out', r.status < 300 && r.body.simulated === false && seen.length === 1 && seen[0].body.messages[0].content === 'Your bin day has moved.', msgOf(r));
    ok('…and the timeline says it was sent', /, sent$/.test(String(await val(`SELECT subject FROM property.communication WHERE record_id=$1 AND kind='sms' ORDER BY created_at DESC LIMIT 1`, [cust]))));
    nextStatus = 401;
    r = await api('POST', `/api/customers/${cust}/sms`, { body: 'Again' }, gloria);
    ok('A provider refusal is reported, not recorded as sent', r.status === 400 && /refused the text \(401\)/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/sms/test', { to: 'not a number' }, gloria);
    ok('A number that is not a mobile is refused', r.body.sent === false && /not a mobile number/.test(r.body.reason || ''));

    section('3. Another gateway');
    r = await api('PATCH', '/api/sms/settings', { provider: 'generic_http', apiUrl: `${GW}/send`, apiKey: 'gw-bearer-9' }, gloria);
    ok('A generic gateway is configured', r.status === 200 && r.body.provider === 'generic_http');
    seen.length = 0;
    r = await api('POST', '/api/sms/test', { to: '+61412345678', text: 'Hello' }, gloria);
    ok('…and sent to with a bearer key and plain JSON', r.body.sent === true && seen[0]?.auth === 'Bearer gw-bearer-9' && seen[0].body.to === '+61412345678' && seen[0].body.text === 'Hello');

    section('3a. Clickatell (build 40)');
    r = await api('PATCH', '/api/sms/settings', { provider: 'clickatell', apiUrl: `${GW}/v1/message`, apiKey: 'ct-one-api-key', senderId: '+61400000001' }, gloria);
    ok('Clickatell is a provider that can be chosen', r.status === 200 && r.body.provider === 'clickatell', msgOf(r));
    seen.length = 0;
    r = await api('POST', '/api/sms/test', { to: '0412345678', text: 'Hello from Clickatell' }, gloria);
    ok('A test text is sent through Clickatell', r.body.sent === true && r.body.providerId === 'ct-0001', JSON.stringify(r.body));
    const ct = seen[seen.length - 1];
    ok('…to the One API with the key as it is, not as a bearer token', ct?.path === '/v1/message' && ct.auth === 'ct-one-api-key');
    ok('…as an SMS, to the number without the plus, from the council\'s number', ct?.body?.messages?.[0]?.channel === 'sms' && ct.body.messages[0].to === '61412345678' && ct.body.messages[0].from === '61400000001' && ct.body.messages[0].content === 'Hello from Clickatell');
    r = await api('POST', '/api/sms/test', { to: '0412345678', text: 'REFUSE this' }, gloria);
    ok('A message Clickatell does not accept is reported, though its answer was 202', r.body.sent === false && /Clickatell refused the text: Invalid destination address/.test(r.body.reason || ''), JSON.stringify(r.body));

    section('4. Who may');
    const role = (await api('POST', '/api/roles', { name: 'SMS clerk', permissions: ['customers.view', 'customers.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'smsclerk', password: 'copper-kettle-marigold-4', displayName: 'smsclerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'smsclerk', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', '/api/sms/settings', null, clerk);
    ok('The provider settings need admin.config', r.status === 403);
    r = await api('PATCH', '/api/sms/settings', { mode: 'simulator' }, gloria);
    ok('Texts go back to the simulator', r.status === 200 && r.body.live === false);
    ok('Every settings change is in the audit trail, without the key', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='messaging_settings'`)) >= 3
      && Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='messaging_settings' AND (COALESCE(new_data::text,'') LIKE '%gw-bearer%' OR COALESCE(new_data::text,'') LIKE '%mm-secret%')`)) === 0);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  SMS PROVIDER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
