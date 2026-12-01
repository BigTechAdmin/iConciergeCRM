/* =============================================================================
 * staffpushtest.js: push notifications to staff devices for approvals, returns
 * and reminders (migration 0351; M01 WF-E7).
 *
 * A local server stands in for a browser's push service and records what it is
 * sent; the suite decrypts each message with the browser's own keys, so what
 * is asserted is what a staff member's device would show.
 *
 * Routes this suite names:
 *   GET    /api/staff-push/config
 *   POST   /api/staff-push/subscribe
 *   GET    /api/staff-push/devices
 *   POST   /api/staff-push/test
 *   POST   /api/staff-push/unsubscribe
 *   DELETE /api/staff-push/devices/:id
 *   POST   /api/approvals
 *   POST   /api/approvals/:id/return
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const TEST_DB = 'lgerp_staffpushtest';
const PORT = 4257;
const PUSH_PORT = 4258;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const webpush = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'push', 'web-push-crypto.js'));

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

const received = []; let nextStatus = null;
const pushServer = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => { received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(nextStatus || 201); nextStatus = null; res.end(); });
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { pushServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP staff push self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => pushServer.listen(PUSH_PORT, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false',
      PUSH_ALLOW_LOOPBACK_ENDPOINT: 'true', PUSH_VAPID_SUBJECT: 'mailto:notifications@council.test' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    /* Angela, Manager Finance, approves Sam's leave. */
    const role = (await api('POST', '/api/roles', { name: 'Push officer', permissions: ['people.view', 'people.edit'] }, gloria)).body?.id;
    const mk = async (username, empNo) => {
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id FROM platform.app_user WHERE username=$1`, [username]);
      await tdb.query(`UPDATE property.employee SET app_user_id=$1, email=$3 WHERE employee_number=$2`, [uid, empNo, `${username}@council.test`]);
      return { uid, tok: (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token };
    };
    const angela = await mk('push_angela', 'E0100');
    const sam = await mk('push_sam', 'E0113');
    ok('Two officers sign in, linked to their staff profiles', !!angela.tok && !!sam.tok);

    section('1. Turning notifications on for a browser');
    let r = await api('GET', '/api/staff-push/config', null, angela.tok);
    ok('The staff app is given the council\'s push key', r.status === 200 && r.body.enabled === true && typeof r.body.publicKey === 'string' && r.body.publicKey.length > 60, msgOf(r));
    const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
    const auth = crypto.randomBytes(16);
    const sub = { endpoint: `http://127.0.0.1:${PUSH_PORT}/push/angela`, keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(auth) }, deviceLabel: 'Work laptop' };
    r = await api('POST', '/api/staff-push/subscribe', { ...sub, keys: { p256dh: 'short', auth: sub.keys.auth } }, angela.tok);
    ok('A malformed key is refused', r.status === 400);
    r = await api('POST', '/api/staff-push/subscribe', sub, angela.tok);
    ok('Angela turns notifications on for her laptop', r.status < 300 && r.body.subscribed === true, msgOf(r));
    r = await api('GET', '/api/staff-push/devices', null, angela.tok);
    ok('…and sees it listed', r.status === 200 && r.body.length === 1 && r.body[0].deviceLabel === 'Work laptop');
    r = await api('GET', '/api/staff-push/devices', null, sam.tok);
    ok('Sam does not see Angela\'s device', r.status === 200 && r.body.length === 0);
    r = await api('POST', '/api/staff-push/subscribe', { ...sub, keys: { ...sub.keys, p256dh: webpush.b64url(crypto.createECDH('prime256v1').generateKeys()) } }, sam.tok);
    ok('Sam cannot take Angela\'s device by knowing its address', r.status === 400 && /different staff member/.test(msgOf(r)));
    r = await api('GET', '/api/staff-push/config', null, null);
    ok('Nobody signed out can reach it', r.status === 401);

    section('2. A test notice');
    received.length = 0;
    r = await api('POST', '/api/staff-push/test', {}, angela.tok);
    ok('A test notice is delivered', r.status < 300 && r.body.delivered === 1, JSON.stringify(r.body));
    const decrypt = (m) => JSON.parse(webpush.decrypt({ body: m.body, uaPrivateKey: ua.getPrivateKey(), auth }).toString('utf8'));
    const t = received[0] && decrypt(received[0]);
    ok('…encrypted for Angela\'s browser alone, and it says what it is', t && /notifications are on/i.test(t.title), JSON.stringify(t));
    ok('…signed with the council\'s VAPID key', /^vapid t=/.test(received[0]?.headers?.authorization || ''));

    section('3. An approval waiting reaches the approver\'s device');
    received.length = 0;
    const SAM = await val(`SELECT id::text FROM property.employee WHERE employee_number='E0113'`);
    const lv = await api('POST', '/api/approvals', { kind: 'leave', title: 'Annual leave, Sam', requesterEmployeeId: SAM }, sam.tok);
    ok('Sam raises leave, routed to Manager Finance', lv.status < 300, msgOf(lv));
    for (let i = 0; i < 20 && !received.length; i++) await sleep(250);
    const n = received[0] && decrypt(received[0]);
    ok('Angela\'s laptop is told an approval is waiting', !!n && n.screen === 'approvals', JSON.stringify(n));
    ok('…by its subject line, and nothing more on the lock screen', !!n && /Open Approvals/.test(n.body) && !/Sam.*leave.*\d{4}-\d{2}-\d{2}/.test(n.body));
    received.length = 0;
    r = await api('POST', `/api/approvals/${lv.body.id}/return`, { note: 'Please add the dates.' }, angela.tok);
    ok('Angela returns it to Sam', r.status < 300, msgOf(r));
    for (let i = 0; i < 12 && !received.length; i++) await sleep(250);
    ok('Sam has no device turned on, so nothing is pushed to anybody', received.length === 0);

    section('4. A device that has gone, and turning off');
    nextStatus = 410;
    r = await api('POST', '/api/staff-push/test', {}, angela.tok);
    ok('A device the push service says is gone is removed', r.body.removed === 1 && Number(await val(`SELECT count(*) FROM platform.staff_push_subscription`)) === 0, JSON.stringify(r.body));
    await api('POST', '/api/staff-push/subscribe', sub, angela.tok);
    r = await api('POST', '/api/staff-push/unsubscribe', { endpoint: sub.endpoint }, sam.tok);
    ok('Sam cannot turn off Angela\'s device', r.body.removed === 0);
    const id = (await api('GET', '/api/staff-push/devices', null, angela.tok)).body[0].id;
    r = await api('DELETE', `/api/staff-push/devices/${id}`, null, sam.tok);
    ok('…nor remove it from her list', r.body.removed === 0);
    r = await api('POST', '/api/staff-push/unsubscribe', { endpoint: sub.endpoint }, angela.tok);
    ok('Angela turns notifications off', r.body.removed === 1);
    ok('No resident subscription was ever touched', Number(await val(`SELECT count(*) FROM platform.push_subscription`)) === 0);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  STAFF PUSH RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
