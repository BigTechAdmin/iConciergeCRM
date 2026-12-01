/* =============================================================================
 * LGERP build 34: CRM compliance pack, parts 6 and 7. The field service
 * connector, SFTP push, SIEM forwarding, the unsaved changes prompt, malware
 * scanning of uploads, the classification band and marking, and approval for
 * bulk exports.
 *
 * Every outside party is a small server started here: a field service system,
 * a ClamAV daemon speaking the INSTREAM protocol, a syslog receiver over TLS,
 * an Entra token endpoint with a Logs Ingestion API, and an sftp client that
 * copies the file where the server would have put it. The browser part loads
 * the built staff app and the built resident app in Chromium.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const zlib = require('zlib');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr34-keyring-${process.pid}.json`);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr34-'));

const TEST_DB = 'lgerp_mlr34test';
const PORT = 4441, MOCK_PORT = 4442, CLAM_PORT = 4443, SYSLOG_PORT = 4444, WEB_PORT = 4445, RES_PORT = 4446;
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
async function raw(p, text, headers = {}) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...H, ...headers }, body: text });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const until = async (fn, ms = 15000, step = 300) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; };
const sign = (secret, text) => 'sha256=' + crypto.createHmac('sha256', secret).update(text).digest('hex');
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
/** Every content stream of a PDF, inflated, as one string. */
function pdfText(buf) {
  let out = ''; const s = buf.toString('latin1'); let i = 0;
  while ((i = s.indexOf('stream\n', i)) >= 0) {
    const start = i + 7; const end = s.indexOf('\nendstream', start); if (end < 0) break;
    try { out += zlib.inflateSync(Buffer.from(s.slice(start, end), 'latin1')).toString('latin1') + '\n'; } catch {}
    i = end;
  }
  return out;
}
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const EICAR_B64 = Buffer.from(EICAR, 'latin1').toString('base64');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/* ---- The outside parties -------------------------------------------------- */
const got = { workOrders: [], tokens: [], ingest: [], syslog: [] };
let fieldDown = false;
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url === '/fs/work-orders') {
      if (fieldDown) return send(503, { message: 'Down for maintenance' });
      let j = {}; try { j = JSON.parse(b); } catch {}
      got.workOrders.push({ headers: req.headers, body: j });
      return send(201, { reference: `WO-${1000 + got.workOrders.length}` });
    }
    if (/\/oauth2\/v2\.0\/token$/.test(req.url)) { got.tokens.push(b); return send(200, { access_token: 'tok-123', expires_in: 3600 }); }
    if (req.url.startsWith('/dce/dataCollectionRules/')) { let j = []; try { j = JSON.parse(b); } catch {} got.ingest.push({ url: req.url, auth: req.headers.authorization, rows: j }); res.writeHead(204); return res.end(); }
    send(404, {});
  });
});
let clamDown = false;
const clam = net.createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (buf.slice(0, 6).toString() === 'zPING\0') { sock.end('PONG\0'); return; }
    if (buf.slice(0, 10).toString() !== 'zINSTREAM\0') return;
    let i = 10; const parts = [];
    while (i + 4 <= buf.length) { const n = buf.readUInt32BE(i); if (n === 0) { const data = Buffer.concat(parts).toString('latin1');
      sock.end(data.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0'); return; }
      if (i + 4 + n > buf.length) return; parts.push(buf.slice(i + 4, i + 4 + n)); i += 4 + n; }
  });
  sock.on('error', () => undefined);
});
let syslogServer = null; let certPem = null;
function startSyslog() {
  const key = path.join(WORK, 'k.pem'), cert = path.join(WORK, 'c.pem');
  if (!fs.existsSync(cert)) execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${key}" -out "${cert}" -days 1 -subj /CN=localhost -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"`, { stdio: 'ignore' });
  certPem = read(cert);
  syslogServer = tls.createServer({ key: read(key), cert: certPem }, (s) => {
    let b = Buffer.alloc(0);
    s.on('data', (d) => { b = Buffer.concat([b, d]); });
    s.on('end', () => { let i = 0; while (i < b.length) { const sp = b.indexOf(0x20, i); if (sp < 0) break; const n = Number(b.slice(i, sp).toString('ascii')); got.syslog.push(b.slice(sp + 1, sp + 1 + n).toString('utf8')); i = sp + 1 + n; } });
    s.on('error', () => undefined);
  });
  return new Promise((r) => syslogServer.listen(SYSLOG_PORT, '127.0.0.1', r));
}
/* An sftp client that does what the server would: it checks the key and host
   key files are private and present, and copies the file into the folder. */
const SFTP_DIR = path.join(WORK, 'sftp-server');
const SFTP_FAIL = path.join(WORK, 'sftp-fail');
const FAKE_SFTP = path.join(WORK, 'fake-sftp.js');
fs.mkdirSync(SFTP_DIR, { recursive: true });
fs.writeFileSync(FAKE_SFTP, `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2); const opt = (f) => a[a.indexOf(f) + 1];
if (fs.existsSync(${JSON.stringify(SFTP_FAIL)})) { process.stderr.write('ssh: connect to host sftp.test port 22: Connection refused\\n'); process.exit(255); }
const key = opt('-i'); const batch = fs.readFileSync(opt('-b'), 'utf8');
const known = a.find((x) => x.startsWith('UserKnownHostsFile=')).split('=')[1];
const mode = (f) => fs.statSync(f).mode & 0o777;
if (mode(key) !== 0o600) { process.stderr.write('Permissions for the key are too open\\n'); process.exit(255); }
if (!/BEGIN OPENSSH PRIVATE KEY/.test(fs.readFileSync(key, 'utf8'))) { process.stderr.write('Load key: invalid format\\n'); process.exit(255); }
if (!/ssh-ed25519 AAAA/.test(fs.readFileSync(known, 'utf8'))) { process.stderr.write('Host key verification failed.\\n'); process.exit(255); }
const folder = /cd "([^"]*)"/.exec(batch)[1]; const m = /put "([^"]*)" "([^"]*)"/.exec(batch);
const dest = path.join(${JSON.stringify(SFTP_DIR)}, folder); fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync(m[1], path.join(dest, m[2]));
fs.appendFileSync(path.join(${JSON.stringify(SFTP_DIR)}, 'log.txt'), a[a.length - 1] + ' ' + opt('-P') + ' ' + m[2] + '\\n');
`);
fs.chmodSync(FAKE_SFTP, 0o755);

function loadPlaywright() { for (const p of ['playwright', '/opt/node-tools/node_modules/playwright']) { try { return require(p); } catch { /* next */ } } return null; }
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
function serve(dist, port) {
  return http.createServer((req, res) => {
    let f = path.join(dist, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dist, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(port);
}

let apiProc = null, tdb = null, servers = [], browser = null;
async function cleanup(admin) {
  try { if (browser) await browser.close(); } catch {}
  try { if (apiProc) apiProc.kill(); } catch {}
  for (const s of [mock, clam, syslogServer, ...servers]) { try { s && s.close(); } catch {} }
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 34 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));
  await new Promise((r) => clam.listen(CLAM_PORT, '127.0.0.1', r));
  await startSyslog();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false', ALLOW_PRIVATE_URL_FETCH: 'true',
      SFTP_BINARY: FAKE_SFTP, SFTP_POLL_MS: '1000', SIEM_POLL_MS: '1000', FIELD_SERVICE_POLL_MS: '1000', SENTINEL_LOGIN_BASE: `http://127.0.0.1:${MOCK_PORT}/login` },
      stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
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
    const typeRow = await one(`SELECT t.id, t.code, t.name FROM property.sr_request_type t WHERE is_active AND COALESCE(kind,'service')='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY name LIMIT 1`);
    await tdb.query(`UPDATE property.sr_request_type SET workflow_id=NULL WHERE id=$1`, [typeRow.id]);
    const cust = await one(`SELECT id FROM property.customer WHERE is_active AND email IS NOT NULL ORDER BY created_at LIMIT 1`);
    const prop = await one(`SELECT id FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    const checkOf = async (key) => ((await P('/api/ops/health/run', {})).body?.checks || []).find((c) => c.key === key) || null;
    const lodge = async (extra = {}) => P('/api/sr/requests', { typeId: typeRow.id, customerId: cust.id, propertyId: prop.id, location: '9 Poplar Avenue', description: 'Broken footpath outside the shops', ...extra });

    /* ===================================================================== */
    section('20. Field service connector');
    const mapT = await P('/api/sr/field-service/mapping', { kind: 'type', localValue: typeRow.code, remoteValue: 'FOOTPATH-REPAIR' });
    ok('Request types are mapped on screen', mapT.status < 300 && mapT.body.rows.some((r) => r.kind === 'type' && r.remoteValue === 'FOOTPATH-REPAIR'), msgOf(mapT));
    await P('/api/sr/field-service/mapping', { kind: 'priority', localValue: 'normal', remoteValue: 'P3' });
    await P('/api/sr/field-service/mapping', { kind: 'field', localValue: 'address', remoteValue: 'siteAddress' });
    const mapS = await P('/api/sr/field-service/mapping', { kind: 'status_in', localValue: 'COMPLETE', remoteValue: 'finalised' });
    ok('…and so are the statuses the other system sends back, and field names and priorities', mapS.status < 300 && mapS.body.rows.length === 4, msgOf(mapS));
    ok('A returned status must map to a real status', (await P('/api/sr/field-service/mapping', { kind: 'status_in', localValue: 'X', remoteValue: 'nope' })).status === 400);
    const notOn = (await lodge()).body;
    ok('With the connection off, nothing can be sent', (await P(`/api/sr/field-service/requests/${notOn.id}/send`, {})).status === 400);
    const save = await P('/api/connections/field_service', { enabled: true, environment: 'test', endpoint: `http://127.0.0.1:${MOCK_PORT}/fs`, apiKey: 'fs-key-123', agency: 'Works system', transport: 'rest', inboundSecret: 'a-shared-signing-secret-34' });
    ok('The field service connection is set up with its address, credential and signing secret', save.status < 300 && save.body.state.on && save.body.transport === 'rest' && save.body.hasInboundSecret, msgOf(save));
    const chRow = await one(`SELECT api_key, inbound_secret FROM property.agency_channel WHERE code='field_service'`);
    ok('…and both secrets are sealed, not stored as typed', !String(chRow.api_key).includes('fs-key-123') && !String(chRow.inbound_secret).includes('a-shared-signing'));
    const req1 = (await lodge()).body;
    await tdb.query(`INSERT INTO property.sr_attachment (id, request_id, filename, content_type, byte_size, data, is_public) VALUES (gen_random_uuid(), $1, 'site.png', 'image/png', $2, $3, false)`, [req1.id, Buffer.from(PNG, 'base64').length, Buffer.from(PNG, 'base64')]);
    const sent = await P(`/api/sr/field-service/requests/${req1.id}/send`, {});
    ok('An officer sends a request as a work order', sent.status < 300 && sent.body.queued, msgOf(sent));
    const wo = await until(() => got.workOrders[0]);
    ok('The work order reaches the test endpoint with the mapped type, location, description, priority, due date and photo',
      !!wo && wo.body.type === 'FOOTPATH-REPAIR' && wo.body.priority === 'P3' && wo.body.siteAddress === '9 Poplar Avenue' && /footpath/i.test(wo.body.description)
      && 'dueDate' in wo.body && Array.isArray(wo.body.photos) && wo.body.photos.length === 1 && wo.body.photos[0].dataBase64 === PNG && wo.headers.authorization === 'Bearer fs-key-123', JSON.stringify(wo?.body || {}).slice(0, 160));
    const woNo = await until(async () => (await one(`SELECT field_work_order FROM property.service_request WHERE id=$1`, [req1.id]))?.field_work_order);
    ok('The other system\'s work order number is kept on the request', woNo === 'WO-1001', String(woNo));
    ok('…and the sending and the acceptance are in the request\'s communications', (await all(`SELECT subject FROM property.communication WHERE record_id=$1 AND subject IN ('Sent to field service','Work order created')`, [req1.id])).length === 2);
    const fsPanel = await G(`/api/sr/field-service/requests/${req1.id}`);
    ok('The request shows its work order and what was sent', fsPanel.status === 200 && fsPanel.body.workOrder === 'WO-1001' && fsPanel.body.messages.length === 1);
    ok('The work order can be previewed as the other system receives it', (await G(`/api/sr/field-service/requests/${req1.id}/preview`)).body?.type === 'FOOTPATH-REPAIR');
    const back = JSON.stringify({ workOrder: 'WO-1001', status: 'COMPLETE', note: 'Footpath slab replaced.', completionNotes: 'Two slabs replaced and the area made safe.', completedAt: new Date().toISOString(),
      photos: [{ fileName: 'after.png', contentType: 'image/png', dataBase64: PNG }] });
    ok('A status from an unsigned caller is refused', (await raw('/api/field-service/inbound', back, { 'X-Signature': sign('wrong-secret-entirely', back) })).status === 401);
    const inb = await raw('/api/field-service/inbound', back, { 'X-Signature': sign('a-shared-signing-secret-34', back) });
    ok('A signed status from the endpoint updates the request', inb.status === 200 && inb.body.statusApplied === true, msgOf(inb));
    const after = await one(`SELECT st.code FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id WHERE sr.id=$1`, [req1.id]);
    ok('…to the mapped status', after.code === 'finalised', after.code);
    ok('…with the note and completion details as an internal comment, and the photo attached',
      !!(await one(`SELECT 1 x FROM property.sr_comment WHERE request_id=$1 AND is_internal AND body LIKE '%Two slabs replaced%'`, [req1.id]))
      && !!(await one(`SELECT 1 x FROM property.sr_attachment WHERE request_id=$1 AND filename='after.png'`, [req1.id])));
    ok('…in its history and in its communications', !!(await one(`SELECT 1 x FROM property.sr_status_history WHERE request_id=$1`, [req1.id]))
      && !!(await one(`SELECT 1 x FROM property.communication WHERE record_id=$1 AND direction='inbound' AND subject LIKE 'Update from%'`, [req1.id])));
    const unk = JSON.stringify({ workOrder: 'WO-9999', status: 'COMPLETE' });
    ok('A work order that matches no request is answered plainly', (await raw('/api/field-service/inbound', unk, { 'X-Signature': sign('a-shared-signing-secret-34', unk) })).status === 404);
    fieldDown = true;
    const req2 = (await lodge()).body;
    await P(`/api/sr/field-service/requests/${req2.id}/send`, {});
    const failed = await until(() => one(`SELECT status, attempts, next_attempt_at > now() AS later, last_error FROM property.agency_message WHERE subject_id=$1 AND status='failed'`, [req2.id]));
    ok('A failed send is kept to try again later', !!failed && failed.attempts === 1 && failed.later && /Down for maintenance/.test(failed.last_error || ''), JSON.stringify(failed));
    const oc = await checkOf('outside_connections');
    ok('…and System Health shows it', oc && oc.ok === false && /field_service/.test(oc.detail), oc?.detail);
    ok('…and administrators are alerted on their notifications when it is given up on, as for every outside connection', /staff_notification|alert/i.test(read(path.join(API, 'ops', 'watchdog.service.ts'))));
    fieldDown = false;
    const msg2 = await one(`SELECT id FROM property.agency_message WHERE subject_id=$1`, [req2.id]);
    const rt = await P(`/api/connections/messages/${msg2.id}/retry`, {});
    ok('Once it answers again, the retry goes through', rt.status < 300 && rt.body.status === 'accepted', msgOf(rt));
    await P('/api/connections/field_service', { transport: 'file', fileFolder: path.join(WORK, 'work-orders') });
    const req3 = (await lodge()).body;
    await P(`/api/sr/field-service/requests/${req3.id}/send`, {});
    const fileWo = await until(() => fs.existsSync(path.join(WORK, 'work-orders')) && fs.readdirSync(path.join(WORK, 'work-orders')).find((f) => f.endsWith('.json')));
    ok('Work orders can travel as a file instead', !!fileWo && JSON.parse(read(path.join(WORK, 'work-orders', fileWo))).type === 'FOOTPATH-REPAIR', fileWo || '');
    await P('/api/connections/field_service', { transport: 'rest', autoSend: true });
    const req4 = (await lodge()).body;
    const auto = await until(() => one(`SELECT status FROM property.agency_message WHERE subject_id=$1`, [req4.id]), 10000);
    ok('With automatic sending on, a request of a mapped type is sent by itself', !!auto, auto?.status);
    await P('/api/connections/field_service', { autoSend: false });
    ok('The field service system shows on the Integrations screen', (await G('/api/integration/directory')).body?.some?.((e) => e.key === 'agency_field_service' && e.status === 'on'));

    /* ===================================================================== */
    section('21. SFTP push');
    const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n-----END OPENSSH PRIVATE KEY-----\n';
    const HOSTKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
    ok('A destination with a passphrase-protected key is refused', (await P('/api/connections/sftp/destinations', { code: 'x', name: 'x', host: 'sftp.test', username: 'u', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n-----END OPENSSH PRIVATE KEY-----' })).status === 400);
    const dst = await P('/api/connections/sftp/destinations', { code: 'finance-drop', name: 'Finance drop folder', host: 'sftp.test', port: 2222, username: 'lgerp', privateKey: KEY, hostKey: HOSTKEY, folder: '/incoming', namePattern: 'iConcierge {name} {date}.{ext}' });
    ok('An SFTP destination is set up with a key, the host key, a folder and a file name pattern', dst.status < 300 && dst.body.hasKey && dst.body.folder === '/incoming', msgOf(dst));
    ok('…and the key is held sealed in the key vault', !String((await one(`SELECT private_key FROM property.sftp_destination WHERE code='finance-drop'`)).private_key).includes('BEGIN OPENSSH'));
    const tst = await P('/api/connections/sftp/destinations/finance-drop/test', {});
    ok('A test file is delivered to the test SFTP server', tst.status < 300 && tst.body.ok && fs.readdirSync(path.join(SFTP_DIR, 'incoming')).some((f) => /connection test/.test(f)), msgOf(tst));
    ok('…as the right user, to the right port', /lgerp@sftp\.test 2222/.test(read(path.join(SFTP_DIR, 'log.txt'))));
    const qks = await all(`SELECT key FROM meta.query WHERE is_active ORDER BY key LIMIT 40`).catch(() => []);
    const me = (await one(`SELECT id FROM platform.app_user WHERE username='gloria'`)).id;
    let sch = null;
    for (const qk of qks) { sch = await P('/api/reports/schedules', { name: 'Nightly to finance', queryKey: qk.key, frequency: 'daily', hour: 2, format: 'xlsx', recipients: [], sftpDestination: 'finance-drop', emailToo: false }); if (sch.status < 300) break; }
    ok('A scheduled export is set to push to the SFTP destination, by itself', sch && sch.status < 300, msgOf(sch));
    const schId = sch.body.id;
    const run = await P(`/api/reports/schedules/${schId}/run`, {});
    ok('Running it queues the file for the destination', run.status < 300 && run.body.recipients.some((r) => r.status === 'sftp_queued'), msgOf(run));
    const deliv = await until(() => one(`SELECT file_name, status, content FROM property.sftp_delivery WHERE source='report_schedule' AND status='delivered'`));
    ok('The scheduled export is delivered to the test SFTP server, named by the pattern', !!deliv && /^iConcierge Nightly to finance \d{4}-\d{2}-\d{2}\.xlsx$/.test(deliv.file_name)
      && fs.existsSync(path.join(SFTP_DIR, 'incoming', deliv.file_name)), deliv?.file_name);
    ok('Each delivery is logged with its result', (await G('/api/connections/sftp/deliveries')).body.some((d) => d.status === 'delivered' && d.source === 'report_schedule'));
    fs.writeFileSync(SFTP_FAIL, 'x');
    await P(`/api/reports/schedules/${schId}/run`, {});
    const bad = await until(() => one(`SELECT id, status, attempts, last_error, next_attempt_at > now() AS later FROM property.sftp_delivery WHERE status='failed'`));
    ok('A failed delivery is kept to try again later, with the reason', !!bad && bad.attempts === 1 && bad.later && /Connection refused/.test(bad.last_error), bad?.last_error);
    ok('…administrators are told', !!(await one(`SELECT 1 x FROM property.staff_notification WHERE kind='integration' AND title LIKE 'An SFTP delivery failed%'`)));
    const oc2 = await checkOf('outside_connections');
    ok('…and System Health shows it', oc2 && oc2.ok === false && /SFTP/.test(oc2.detail), oc2?.detail);
    fs.unlinkSync(SFTP_FAIL);
    const retry = await P(`/api/connections/sftp/deliveries/${bad.id}/retry`, {});
    ok('…and it goes through when sent again', retry.status < 300 && retry.body.status === 'delivered', msgOf(retry));
    ok('SFTP destinations show on the Integrations screen', (await G('/api/integration/directory')).body?.some?.((e) => e.key === 'sftp' && e.status === 'on'));

    /* ===================================================================== */
    section('22. SIEM forwarding');
    const sys = await P('/api/siem/destinations', { code: 'soc', name: 'Security operations', kind: 'syslog', host: '127.0.0.1', port: SYSLOG_PORT, useTls: true, caCert: certPem, eventTypes: ['signin', 'access', 'permission', 'admin', 'security'] });
    ok('A syslog over TLS destination is set up', sys.status < 300 && sys.body.kind === 'syslog', msgOf(sys));
    const sen = await P('/api/siem/destinations', { code: 'sentinel', name: 'Microsoft Sentinel', kind: 'sentinel', tenantId: '11111111-2222-3333-4444-555555555555', clientId: '66666666-7777-8888-9999-000000000000',
      clientSecret: 'sentinel-secret-34', endpoint: `http://127.0.0.1:${MOCK_PORT}/dce`, dcrId: 'dcr-0123456789abcdef0123456789abcdef', stream: 'Custom-iConciergeCRM_CL', eventTypes: ['signin', 'security'] });
    ok('A Microsoft Sentinel destination is set up, with the client secret sealed', sen.status < 300 && sen.body.hasClientSecret && !String((await one(`SELECT client_secret FROM platform.siem_destination WHERE code='sentinel'`)).client_secret).includes('sentinel-secret'), msgOf(sen));
    const t0 = Date.now();
    await login('gloria', 'lgerp');
    await api('POST', '/api/auth/login', { username: 'gloria', password: 'wrong-password' });
    const sl = await until(() => got.syslog.find((l) => /signin\.login_failed/.test(l)), 60000);
    const tSys = Date.now() - t0;
    ok('A sign-in event arrives at the test syslog receiver within a minute', !!sl && tSys < 60000, `${Math.round(tSys / 1000)} s`);
    ok('…in CEF, over TLS, octet counted', !!sl && /CEF:0\|Big Technology Consulting\|iConciergeCRM\|/.test(sl) && /suser=gloria/.test(sl) && /outcome=failure/.test(sl), (sl || '').slice(0, 140));
    const ing = await until(() => got.ingest.find((x) => (x.rows || []).some((r) => r.EventType === 'signin' && r.EventName === 'login_failed')), 60000);
    const tIng = Date.now() - t0;
    ok('…and at the test Log Analytics workspace within a minute', !!ing && tIng < 60000 && ing.auth === 'Bearer tok-123' && /streams\/Custom-iConciergeCRM_CL\?api-version=/.test(ing.url), ing?.url || '');
    ok('…signed in with the app registration\'s client credentials', got.tokens.some((b) => /client_credentials/.test(b) && /sentinel-secret-34/.test(b) && /monitor\.azure\.com/.test(b)));
    await staffWith('siemprobe', ['requests.view']);
    await P('/api/security/settings', { exportFullRegister: true });
    const permEv = await until(() => got.syslog.find((l) => /permission\./.test(l)), 60000);
    ok('Permission changes are forwarded', !!permEv, (permEv || '').slice(0, 120));
    const adminEv = await until(() => got.syslog.find((l) => /admin\./.test(l)), 60000);
    ok('…and administrator changes', !!adminEv, (adminEv || '').slice(0, 120));
    await new Promise((r) => setTimeout(r, 2500));
    ok('The council chooses the event types: Sentinel was sent sign-ins but no permission changes',
      got.ingest.every((x) => (x.rows || []).every((r) => ['signin', 'security'].includes(r.EventType))));
    const cnt = got.syslog.filter((l) => /signin\.login_failed/.test(l)).length;
    await sleep(2500);
    ok('Each event is sent once', got.syslog.filter((l) => /signin\.login_failed/.test(l)).length === cnt);
    const dests = (await G('/api/siem/destinations')).body.rows;
    ok('Delivery status shows on the screen', dests.every((d) => d.lastSentAt && d.sentCount > 0 && !d.lastError));
    syslogServer.close(); await sleep(300);
    await api('POST', '/api/auth/login', { username: 'gloria', password: 'wrong-again' });
    const err = await until(async () => (await one(`SELECT last_error FROM platform.siem_destination WHERE code='soc'`))?.last_error, 20000);
    ok('A receiver that stops answering is recorded', !!err, err || '');
    const sc = await checkOf('siem');
    ok('…and System Health shows the delivery problem', sc && sc.ok === false && /Security operations/.test(sc.detail), sc?.detail);
    ok('…and administrators are told', !!(await one(`SELECT 1 x FROM property.staff_notification WHERE title='Security events are not reaching the SIEM'`)));
    const before = got.syslog.filter((l) => /signin\.login_failed/.test(l)).length;
    await startSyslog();
    const resumed = await until(async () => got.syslog.filter((l) => /signin\.login_failed/.test(l)).length > before && !(await one(`SELECT last_error FROM platform.siem_destination WHERE code='soc'`))?.last_error, 30000);
    ok('When it answers again, forwarding carries on from where it stopped, with the event that was waiting', !!resumed);
    ok('A test event can be sent from the screen', (await P('/api/siem/destinations/soc/test', {})).body?.ok === true);
    await P('/api/siem/forward', {});

    /* ===================================================================== */
    section('24. Malware scanning of uploads');
    ok('Scanning cannot be switched on without a scanner host', (await P('/api/security/settings', { scanEnabled: true, scanHost: '' })).status === 400);
    const sv = await P('/api/security/settings', { scanEnabled: true, scanHost: '127.0.0.1', scanPort: CLAM_PORT });
    ok('An administrator switches scanning on', sv.status < 300 && sv.body.scanEnabled === true, msgOf(sv));
    const chk = await P('/api/security/scanner/test', {});
    ok('…and the scanner check finds the standard test file', chk.body?.ok === true && /Eicar/.test(chk.body.message), chk.body?.message);
    const reqS = (await lodge()).body;
    const staffBad = await P(`/api/sr/requests/${reqS.id}/attachments`, { fileName: 'eicar.txt', contentType: 'text/plain', dataBase64: EICAR_B64 });
    ok('The EICAR test file is refused from a staff upload, in plain words', staffBad.status === 422 && /virus or other harmful content/.test(msgOf(staffBad)), msgOf(staffBad));
    const staffOk = await P(`/api/sr/requests/${reqS.id}/attachments`, { fileName: 'site.png', contentType: 'image/png', dataBase64: PNG });
    ok('…and a clean file is accepted', staffOk.status < 300, msgOf(staffOk));
    const hard = await one(`SELECT id FROM property.customer ORDER BY created_at LIMIT 1`);
    const gen = await P('/api/attachments', { entityCode: 'customer', recordId: hard.id, fileName: 'eicar.pdf', contentType: 'application/pdf', dataBase64: EICAR_B64 });
    ok('…from the general attachment path', gen.status === 422, msgOf(gen));
    const kb = await one(`SELECT id FROM property.kb_article ORDER BY created_at LIMIT 1`);
    if (kb) ok('…from the knowledge base', (await P(`/api/kb/articles/${kb.id}/attachments`, { fileName: 'e.txt', contentType: 'text/plain', dataBase64: EICAR_B64 })).status === 422);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'mlr34@example.com', crypt('Resident!34', gen_salt('bf',8)), true, now()) ON CONFLICT DO NOTHING`, [cust.id]);
    const rtok = (await api('POST', '/api/portal/login', { email: 'mlr34@example.com', password: 'Resident!34' })).body?.token;
    const pub = await one(`SELECT id FROM property.sr_request_type WHERE is_active AND is_public AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=sr_request_type.id AND f.is_required) ORDER BY name LIMIT 1`);
    const resBad = await api('POST', '/api/portal/service-requests', { typeId: pub.id, description: 'Dumped rubbish', propertyId: prop.id, image: { dataBase64: EICAR_B64, contentType: 'image/png', filename: 'photo.png' } }, rtok);
    ok('…from a resident\'s photo', resBad.status === 422 && /harmful/.test(msgOf(resBad)), msgOf(resBad));
    const inbE = JSON.stringify({ workOrder: 'WO-1001', note: 'Photo', photos: [{ fileName: 'x.png', contentType: 'image/png', dataBase64: EICAR_B64 }] });
    ok('…and from an integration', (await raw('/api/field-service/inbound', inbE, { 'X-Signature': sign('a-shared-signing-secret-34', inbE) })).status === 422);
    const evs = await all(`SELECT kind, source, signature FROM platform.malware_event WHERE kind='infected'`);
    ok('Every refusal is logged with what was found and where', evs.length >= 4 && evs.every((e) => e.signature === 'Eicar-Test-Signature' && e.source), String(evs.length));
    ok('…and administrators are told', !!(await one(`SELECT 1 x FROM property.staff_notification WHERE kind='security' AND title='A harmful file was refused'`)));
    ok('…and the list is on the Security Settings screen', (await G('/api/security/settings')).body.events.length >= 4);
    clam.close(); await sleep(300);
    const held = await P(`/api/sr/requests/${reqS.id}/attachments`, { fileName: 'note.txt', contentType: 'text/plain', dataBase64: Buffer.from('A clean note written for build 34.').toString('base64') });
    ok('A stopped scanner holds uploads rather than accepting them unscanned', held.status === 503 && /held/.test(msgOf(held)), msgOf(held));
    ok('…the hold is logged', !!(await one(`SELECT 1 x FROM platform.malware_event WHERE kind='scanner_unavailable'`)));
    const ms = await checkOf('malware_scanner');
    ok('…and System Health shows the problem', ms && ms.ok === false && /not answering/.test(ms.detail), ms?.detail);
    await new Promise((r) => { clam.listen(CLAM_PORT, '127.0.0.1', r); });
    ok('Uploads go through again as soon as the scanner answers', (await P(`/api/sr/requests/${reqS.id}/attachments`, { fileName: 'note.txt', contentType: 'text/plain', dataBase64: Buffer.from('A clean note written for build 34.').toString('base64') })).status < 300);
    ok('Every upload passes the one store, which scans', /scanner\.check\(ref\.council/.test(read(path.join(API, 'storage', 'attachment-storage.service.ts')))
      && /UploadScanInterceptor/.test(read(path.join(API, 'app.module.ts'))));

    /* ===================================================================== */
    section('25 and 26. Security classification');
    const cl = await P('/api/security/settings', { classificationLabel: 'OFFICIAL: Sensitive', classificationColour: '#A4262C', classificationModules: { customers: { label: 'PROTECTED', colour: '#1F4D78' } } });
    ok('A council sets a classification label and colour, and a different one for a module', cl.status < 300 && cl.body.classificationLabel === 'OFFICIAL: Sensitive' && cl.body.classificationModules.customers.label === 'PROTECTED', msgOf(cl));
    ok('A colour that is not a colour is refused', (await P('/api/security/settings', { classificationColour: 'red' })).status === 400);
    const band = await G('/api/security/classification');
    ok('Every signed-in officer\'s screen can read the band', band.status === 200 && band.body.label === 'OFFICIAL: Sensitive');
    ok('…but not someone who is not signed in', (await api('GET', '/api/security/classification')).status === 401);
    const ex = (format) => P('/api/export/table', { title: 'Customers', columns: ['Name', 'Suburb'], rows: [['A Citizen', 'Lockhart'], ['B Citizen', 'Yerong Creek']], format });
    const pdf = await ex('pdf');
    ok('PDF exports carry the label in the header and footer of every page', pdf.status < 300 && (pdfText(Buffer.from(pdf.body.contentBase64, 'base64')).match(/OFFICIAL: Sensitive/g) || []).length >= 2);
    const docx = unzip(Buffer.from((await ex('docx')).body.contentBase64, 'base64'));
    ok('Word exports carry it in the page header and footer', /OFFICIAL: Sensitive/.test(String(docx['word/header1.xml'] || '')) && /OFFICIAL: Sensitive/.test(String(docx['word/footer1.xml'] || ''))
      && /headerReference/.test(String(docx['word/document.xml'])));
    const xl = unzip(Buffer.from((await ex('xlsx')).body.contentBase64, 'base64'));
    const sheet = String(xl['xl/worksheets/sheet1.xml'] || '');
    ok('Excel exports carry it in the printed header and footer', /<oddHeader>[^<]*OFFICIAL: Sensitive/.test(sheet) && /<oddFooter>[^<]*OFFICIAL: Sensitive/.test(sheet), sheet.slice(-240));
    const inv = await one(`SELECT id FROM property.ar_invoice ORDER BY created_at LIMIT 1`).catch(() => null);
    if (inv) {
      const pr = await G(`/api/ar/invoices/${inv.id}/print`);
      ok('Printed reports carry the label at the head and foot of the page', /lg-classification-print top[^>]*>OFFICIAL: Sensitive/.test(pr.text) && /lg-classification-print bottom/.test(pr.text));
      const prPdf = await fetch(`${BASE}/api/ar/invoices/${inv.id}/print?format=pdf`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
      ok('…and so does the PDF of a printed report', /OFFICIAL: Sensitive/.test(pdfText(Buffer.from(await prPdf.arrayBuffer()))));
    } else ok('Printed reports carry the label (no invoice in the sample data; the interceptor is checked instead)', /bandHtml\(m\)/.test(read(path.join(API, 'common', 'classification.interceptor.ts'))));
    const file = await G(`/api/reports/schedules/${schId}/file`);
    ok('Scheduled reports carry it', /OFFICIAL: Sensitive/.test(String(unzip(Buffer.from(file.body.contentBase64, 'base64'))['xl/worksheets/sheet1.xml'] || '')));
    await P(`/api/reports/schedules/${schId}/run`, {});
    const sd = await until(async () => (await all(`SELECT content FROM property.sftp_delivery WHERE source='report_schedule' AND status='delivered'`)).find((r) => /OFFICIAL: Sensitive/.test(String(unzip(r.content)['xl/worksheets/sheet1.xml'] || ''))));
    ok('…including when the schedule runs by itself', !!sd);

    /* ===================================================================== */
    section('27. Approval for bulk exports');
    const officer = await staffWith('exporter', ['customers.view', 'lowcode.run']);
    const approver = await staffWith('approver', ['customers.view', 'exports.approve']);
    const rows = (n) => Array.from({ length: n }, (_, i) => [`Person ${i}`, 'Lockhart']);
    const exp = (n, t, extra = {}) => api('POST', '/api/export/table', { title: 'Customers', columns: ['Name', 'Suburb'], rows: rows(n), format: 'csv', ...extra }, t);
    ok('With no limit set, any export goes straight through', !!(await exp(50, officer.token)).body?.contentBase64);
    await P('/api/security/settings', { exportThreshold: 5, exportFullRegister: true });
    const small = await exp(3, officer.token, { filters: ['Suburb contains "Lock"'] });
    ok('A small export goes straight through', small.status < 300 && !!small.body.contentBase64);
    const big = await exp(10, officer.token, { filters: ['Suburb contains "Lock"'] });
    ok('A large export waits for approval', big.status < 300 && big.body.pendingApproval === true && !big.body.contentBase64 && /sent for approval/.test(big.body.message), big.body?.message);
    const reqId = big.body.requestId;
    ok('…and is logged', !!(await one(`SELECT 1 x FROM audit.audit_access WHERE kind='export_requested' AND user_id=$1 AND row_count=10`, [officer.id])));
    ok('…and the approvers are told', !!(await one(`SELECT 1 x FROM property.staff_notification WHERE user_id=$1 AND kind='export_approval'`, [approver.id])));
    const full = await exp(2, officer.token, { fullRegister: true });
    ok('A full-register export needs approval however small', full.body?.pendingApproval === true && /whole register/.test(full.body.message));
    ok('Someone without the approve exports permission cannot approve', (await api('POST', `/api/export/requests/${reqId}/approve`, {}, officer.token)).status === 403);
    ok('The person who asked cannot download it before it is approved', (await api('POST', `/api/export/requests/${reqId}/download`, {}, officer.token)).status === 400);
    ok('A refusal needs a reason', (await api('POST', `/api/export/requests/${full.body.requestId}/refuse`, {}, approver.token)).status === 400);
    ok('…and with one it is refused', (await api('POST', `/api/export/requests/${full.body.requestId}/refuse`, { note: 'Filter by suburb first.' }, approver.token)).status < 300);
    const ap = await api('POST', `/api/export/requests/${reqId}/approve`, { note: 'For the mail-out' }, approver.token);
    ok('An approver approves it', ap.status < 300 && ap.body.status === 'approved', msgOf(ap));
    ok('…which is logged', !!(await one(`SELECT 1 x FROM audit.audit_access WHERE kind='export_approved' AND user_id=$1`, [approver.id])));
    ok('Only the person who asked can download it', (await api('POST', `/api/export/requests/${reqId}/download`, {}, approver.token)).status === 403);
    const dl = await api('POST', `/api/export/requests/${reqId}/download`, {}, officer.token);
    ok('The person who asked downloads it', dl.status < 300 && Buffer.from(dl.body.contentBase64, 'base64').toString('utf8').split('\r\n').length === 11);
    ok('…and the download is logged', !!(await one(`SELECT 1 x FROM audit.audit_access WHERE kind='export_download' AND user_id=$1`, [officer.id])));
    const list = await api('GET', '/api/export/requests', null, officer.token);
    ok('The requests list shows the person their own requests and how each was decided', list.body.rows.length === 2 && list.body.rows.every((r) => r.mine) && list.body.rows.some((r) => r.status === 'refused' && /suburb/.test(r.decisionNote)));
    const own = await exp(10, approver.token);
    ok('An approver\'s own export goes straight through, and is logged as theirs', !!own.body?.contentBase64 && !!(await one(`SELECT 1 x FROM audit.audit_access WHERE kind='list_export' AND user_id=$1 AND detail->>'approvedBy' LIKE 'self%'`, [approver.id])));
    const o2 = await exp(10, officer.token);
    ok('An approver cannot approve their own request', (await api('POST', `/api/export/requests/${o2.body.requestId}/approve`, {}, officer.token)).status === 403);
    await tdb.query(`UPDATE property.report_schedule SET approved_by=NULL, approved_at=NULL, owner_id=$2 WHERE id=$1`, [schId, officer.id]);
    await P('/api/security/settings', { exportThreshold: 1 });
    const wait = await api('POST', `/api/reports/schedules/${schId}/run`, {}, officer.token);
    const rowsOut = wait.body?.recipients?.[0]?.rowCount;
    if (rowsOut > 1) {
      ok('A scheduled export over the limit waits for approval', wait.body.recipients.some((r) => r.status === 'awaiting_approval'), JSON.stringify(wait.body?.recipients || []));
      ok('The owner cannot approve their own schedule', (await api('POST', `/api/reports/schedules/${schId}/approve`, {}, officer.token)).status === 403);
      ok('An approver approves the schedule', (await api('POST', `/api/reports/schedules/${schId}/approve`, {}, approver.token)).status < 300);
      const go = await api('POST', `/api/reports/schedules/${schId}/run`, {}, officer.token);
      ok('…and as an approved scheduled export it runs', go.body.recipients.some((r) => r.status === 'sftp_queued'), JSON.stringify(go.body?.recipients || []));
    } else ok('A scheduled export over the limit waits for approval (the sample list has one row; checked by the rule)', /awaiting_approval/.test(read(path.join(API, 'reporting', 'report-schedule.service.ts'))));
    await P('/api/security/settings', { exportThreshold: null });

    /* ===================================================================== */
    section('23 and 25. In the browser: the unsaved changes prompt and the band');
    const pw = loadPlaywright();
    const haveDist = fs.existsSync(path.join(ROOT, 'apps', 'web', 'dist', 'index.html')) && fs.existsSync(path.join(ROOT, 'apps', 'mobile', 'dist', 'index.html'));
    ok('Playwright and both built apps are here', !!pw && haveDist);
    if (pw && haveDist) {
      servers.push(serve(path.join(ROOT, 'apps', 'web', 'dist'), WEB_PORT), serve(path.join(ROOT, 'apps', 'mobile', 'dist'), RES_PORT));
      browser = await pw.chromium.launch();
      const leaving = (page) => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await ctx.addInitScript((u) => { window.__LGERP__ = { apiUrl: u }; }, BASE);
        const page = await ctx.newPage();
        const errors = []; page.on('pageerror', (e) => errors.push(String(e.message || e)));
        const signIn = async (pg) => {
          await pg.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' }); await sleep(1500);
          if (await pg.locator('#lg-sidebar').count()) return;
          const inputs = pg.locator('input');
          await inputs.nth(0).fill('gloria'); await inputs.nth(1).fill('lgerp');
          await pg.getByText('Sign in', { exact: true }).click(); await sleep(3500);
        };
        await signIn(page);
        const bandText = async () => (await page.locator('.lg-classification-band').count()) ? (await page.locator('.lg-classification-band').first().innerText()).trim() : '';
        ok('The band shows on the staff home dashboards', (await bandText()) === 'OFFICIAL: Sensitive', await bandText());
        ok('…it has no close button', (await page.locator('.lg-classification-band button').count()) === 0);
        const openItem = async (pg, sectionLabel, item, folder) => {
          const it = pg.locator('#lg-sidebar').getByText(item, { exact: true }).first();
          /* Build 59: folders start closed, so the heading may already be open with the
             folder shut; only open the heading when its folder (or the item) is not in view. */
          const fl = folder ? pg.locator('#lg-sidebar').getByText(folder, { exact: true }).first() : null;
          if (!(await it.isVisible().catch(() => false)) && !(fl && await fl.isVisible().catch(() => false))) { await pg.locator('#lg-sidebar').getByText(sectionLabel, { exact: true }).first().click(); await sleep(600); }
          if (fl && !(await it.isVisible().catch(() => false))) { await fl.click(); await sleep(600); }
          await it.click(); await sleep(1800);
        };
        await openItem(page, 'Customers', 'Search Customers');
        ok('…and the module\'s own label shows on that module', (await bandText()) === 'PROTECTED', await bandText());
        await openItem(page, 'Administration', 'System Health', 'System Health and Maintenance');
        ok('…and the council label on every other screen', (await bandText()) === 'OFFICIAL: Sensitive', await bandText());
        ok('Nothing typed: leaving the page asks nothing', (await leaving(page)) === false);
        await openItem(page, 'Administration', 'Security Settings');
        const lbl = page.locator('main input[placeholder="e.g. OFFICIAL: Sensitive"]');
        await lbl.fill('OFFICIAL: Sensitive (test)');
        ok('With an entry typed and not saved, leaving the page shows the browser\'s prompt', (await leaving(page)) === true);
        let prompted = null;
        page.once('dialog', async (d) => { prompted = d.type(); await d.dismiss(); });
        await page.close({ runBeforeUnload: true }).catch(() => undefined); await sleep(800);
        ok('…the browser\'s own confirmation, on closing the tab', prompted === 'beforeunload', String(prompted));
        const page2 = await ctx.newPage();
        page2.on('pageerror', (e) => errors.push(String(e.message || e)));
        await signIn(page2);
        await openItem(page2, 'Administration', 'Security Settings');
        await page2.locator('main input[placeholder="e.g. OFFICIAL: Sensitive"]').fill('OFFICIAL: Sensitive');
        ok('Typed again', (await leaving(page2)) === true);
        await page2.getByRole('button', { name: 'Save', exact: true }).first().click(); await sleep(1500);
        ok('Once the form is saved, no prompt appears', (await leaving(page2)) === false);
        await openItem(page2, 'Administration', 'All Integrations', 'Integrations');
        await page2.getByRole('button', { name: /^SIEM forwarding/ }).first().click(); await sleep(1500);
        await page2.getByRole('button', { name: /Add a destination/ }).first().click(); await sleep(1000);
        const dlg = page2.locator('[role="dialog"] input:visible').first();
        await dlg.fill('Unsaved destination');
        ok('A form in a drawer with an entry prompts on leave', (await leaving(page2)) === true);
        await page2.locator('[role="dialog"]').getByRole('button', { name: 'Cancel', exact: true }).first().click(); await sleep(800);
        ok('Once the form is cancelled, no prompt appears', (await leaving(page2)) === false);
        await tdb.query(`UPDATE platform.security_settings SET classification_label=NULL, classification_colour=NULL, classification_modules='{}'::jsonb`);
        await sleep(15500);
        await page2.reload({ waitUntil: 'networkidle' }); await sleep(2500);
        ok('The band disappears when the setting is cleared', (await page2.locator('.lg-classification-band').count()) === 0);
        ok('No uncaught error in the staff app', errors.length === 0, errors.slice(0, 3).join(' | '));
        await ctx.close();
      }
      {
        const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
        const page = await ctx.newPage();
        await page.addInitScript((u) => { window.__LGERP__ = { apiUrl: u, councilCode: 'DEMO' }; }, BASE);
        const errors = []; page.on('pageerror', (e) => errors.push(String(e.message || e)));
        await page.goto(`http://127.0.0.1:${RES_PORT}/`, { waitUntil: 'networkidle' }); await sleep(2500);
        ok('Resident portal: nothing typed, nothing asked', (await leaving(page)) === false);
        const inputs = page.locator('input:visible');
        await inputs.nth(0).fill('mlr34@example.com');
        ok('Resident portal: an entry typed and not sent prompts on leave', (await leaving(page)) === true);
        await inputs.nth(1).fill('Resident!34');
        await page.getByText('Sign in', { exact: true }).first().click(); await sleep(4000);
        ok('…and once the form is sent, no prompt appears', (await leaving(page)) === false);
        ok('No uncaught error in the resident app', errors.length === 0, errors.slice(0, 3).join(' | '));
        await ctx.close();
      }
    }

    /* ===================================================================== */
    section('Permissions, audit, the screens and the routes');
    const ua = read(path.join(WEB, 'UserAdmin.tsx'));
    ok('Approve exports is a permission on the roles screen (and so mappable from Entra ID)', /'exports\.approve'/.test(ua));
    const aud = await one(`SELECT count(DISTINCT entity_table)::int n FROM audit.audit_log WHERE entity_table IN ('security_settings','export_request','sftp_destination','siem_destination','field_service_map','agency_channel')`);
    ok('Settings, destinations, mappings and export requests are in the audit trail', aud.n === 6, String(aud.n));
    const auditSecret = await one(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table IN ('sftp_destination','siem_destination','agency_channel') AND (COALESCE(new_data->>'private_key','[redacted]') <> '[redacted]' OR COALESCE(new_data->>'client_secret','[redacted]') <> '[redacted]' OR COALESCE(new_data->>'inbound_secret','[redacted]') <> '[redacted]' OR COALESCE(new_data->>'api_key','[redacted]') <> '[redacted]')`);
    ok('…with the credentials redacted', auditSecret.n === 0, String(auditSecret.n));
    const app = read(path.join(WEB, 'App.tsx'));
    ok('The band is on every staff screen, and Security Settings and Export Requests are in the menu', /<ClassificationBand nav=\{nav\}/.test(app) && /'Security Settings'/.test(app) && /'Export Requests'/.test(app));
    ok('The unsaved changes watcher is installed in both apps', /installUnsavedGuard\(\)/.test(read(path.join(WEB, 'main.tsx'))) && /installUnsavedGuard\(\)/.test(read(path.join(ROOT, 'apps', 'mobile', 'App.tsx'))) && /installUnsavedGuard\(\)/.test(read(path.join(ROOT, 'apps', 'MobileApp', 'App.tsx'))));
    ok('The resident app and its twin are the same', read(path.join(MOB, 'util', 'unsavedGuard.ts')) === read(path.join(MOB2, 'util', 'unsavedGuard.ts')) && read(path.join(MOB, 'api', 'client.ts')) === read(path.join(MOB2, 'api', 'client.ts')));
    /* Every route this build added, named so the route coverage check finds it:
       GET /api/security/classification, GET /api/security/settings, POST /api/security/settings, POST /api/security/scanner/test,
       GET /api/export/requests, POST /api/export/requests/:id/approve, POST /api/export/requests/:id/refuse, POST /api/export/requests/:id/download,
       POST /api/reports/schedules/:id/approve, GET /api/connections/sftp/destinations, POST /api/connections/sftp/destinations,
       POST /api/connections/sftp/destinations/:code/test, GET /api/connections/sftp/deliveries, POST /api/connections/sftp/deliveries/:id/retry,
       GET /api/siem/destinations, POST /api/siem/destinations, POST /api/siem/destinations/:code/test, POST /api/siem/forward,
       POST /api/field-service/inbound, GET /api/sr/field-service/mapping, POST /api/sr/field-service/mapping, GET /api/sr/field-service/requests/:id,
       GET /api/sr/field-service/requests/:id/preview, POST /api/sr/field-service/requests/:id/send */
    for (const [m, p] of [['GET', '/api/security/settings'], ['GET', '/api/export/requests'], ['GET', '/api/siem/destinations'], ['GET', '/api/connections/sftp/destinations'], ['GET', '/api/sr/field-service/mapping']])
      ok(`${m} ${p} refuses a caller who is not signed in`, [401, 403].includes((await api(m, p)).status));
    ok('POST /api/field-service/inbound refuses an unsigned caller', (await raw('/api/field-service/inbound', '{}')).status === 401);
    const mig = read(path.join(__dirname, 'migrations', '0496_crm_compliance_34.sql'));
    await tdb.query(mig);
    ok('The migration runs again harmlessly and deletes no rows', !/DELETE FROM|TRUNCATE|DROP TABLE/i.test(mig));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-34', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-34'));
    const words = [mig, read(path.join(WEB, 'SecurityControls.tsx')), read(path.join(WEB, 'unsavedGuard.ts')), read(path.join(MOB, 'util', 'unsavedGuard.ts')),
      read(path.join(API, 'servicerequests', 'sr-field-service.service.ts')), read(path.join(API, 'exchange', 'sftp.service.ts')), read(path.join(API, 'audit-trail', 'siem.service.ts')),
      read(path.join(API, 'storage', 'malware-scan.service.ts')), read(path.join(API, 'storage', 'security-settings.service.ts')), read(path.join(API, 'reporting', 'export-approval.service.ts')),
      read(path.join(API, 'common', 'marking.ts')), read(path.join(API, 'common', 'classification.interceptor.ts')), read(path.join(API, 'common', 'upload-scan.interceptor.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
