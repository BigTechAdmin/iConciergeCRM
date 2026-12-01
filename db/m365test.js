/* =============================================================================
 * m365test.js: appointments into hosts' Outlook calendars and documents copied
 * to SharePoint, through Microsoft Graph (migration 0354; WP17.15).
 *
 * A local server stands in for Microsoft: the token endpoint, the calendar
 * events API and a SharePoint document library. It records what it is sent,
 * so what is asserted is what would land in the council's tenant.
 *
 * Routes this suite names:
 *   GET   /api/m365/settings
 *   PATCH /api/m365/settings
 *   POST  /api/m365/test
 *   GET   /api/m365/status
 *   POST  /api/appointments/hosts
 *   POST  /api/appointments
 *   POST  /api/appointments/:id/cancel
 *   POST  /api/attachments
 *   POST  /api/attachments/sharepoint-retry
 *   DELETE /api/attachments/:id
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const TEST_DB = 'lgerp_m365test';
const PORT = 4261;
const MS_PORT = 4262;
const BASE = `http://127.0.0.1:${PORT}`;
const MS = `http://127.0.0.1:${MS_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-m365-keyring-${process.pid}.json`);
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

/* ---- Microsoft, as far as LGERP can tell ---------------------------------- */
const seen = []; const events = new Map(); const files = new Map();
let failNext = null; let evSeq = 0, itemSeq = 0;
const ms = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    const raw = Buffer.concat(chunks);
    let body = null; try { body = JSON.parse(raw.toString('utf8')); } catch {}
    const url = decodeURIComponent(rq.url);
    seen.push({ method: rq.method, url, auth: rq.headers.authorization, body, raw, type: rq.headers['content-type'] });
    const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
    if (rq.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url)) return send(200, { access_token: 'graph-token-1', token_type: 'Bearer', expires_in: 3600 });
    if (failNext) { const st = failNext; failNext = null; return send(st, { error: { message: `Mock refused (${st})` } }); }
    let m;
    if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/events$/)) && rq.method === 'POST') { const id = 'ev-' + (++evSeq); events.set(id, { upn: m[1], ...body }); return send(201, { id, ...body }); }
    if ((m = url.match(/^\/v1\.0\/users\/([^/]+)\/events\/([^/]+)$/))) {
      const id = m[2];
      if (!events.has(id)) return send(404, { error: { message: 'Not found' } });
      if (rq.method === 'PATCH') { events.set(id, { ...events.get(id), ...body }); return send(200, { id, ...events.get(id) }); }
      if (rq.method === 'DELETE') { events.delete(id); res.writeHead(204); return res.end(); }
    }
    if ((m = url.match(/^\/v1\.0\/drives\/([^/]+)$/)) && rq.method === 'GET') return send(200, { id: m[1], name: 'Council Records', webUrl: 'https://council.sharepoint.com/sites/records' });
    if ((m = url.match(/^\/v1\.0\/drives\/([^/]+)\/root:\/(.+):\/content$/)) && rq.method === 'PUT') {
      const id = 'item-' + (++itemSeq); files.set(id, { path: m[2], bytes: raw }); return send(201, { id, name: m[2].split('/').pop(), webUrl: `https://council.sharepoint.com/${m[2]}` });
    }
    if ((m = url.match(/^\/v1\.0\/drives\/([^/]+)\/items\/([^/]+)$/)) && rq.method === 'DELETE') { files.delete(m[2]); res.writeHead(204); return res.end(); }
    send(404, { error: { message: 'No such mock route ' + rq.method + ' ' + url } });
  });
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { ms.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Microsoft 365 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => ms.listen(MS_PORT, '127.0.0.1', r));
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
    const custName = await val(`SELECT full_name FROM property.customer WHERE id=$1`, [cust]);
    const prop = await val(`SELECT id FROM property.property ORDER BY 1 LIMIT 1`);

    section('1. Off until the council turns it on');
    let r = await api('GET', '/api/m365/settings', null, gloria);
    ok('Calendars and SharePoint start off', r.status === 200 && r.body.calendarEnabled === false && r.body.sharepointEnabled === false, JSON.stringify(r.body));
    const host = (await api('POST', '/api/appointments/hosts', { name: 'Rates Officer', title: 'Rates', availableDays: [1, 2, 3, 4, 5, 6, 7], availableFrom: '00:00', availableTo: '23:59', minNoticeHours: 0, calendarUpn: 'Rates.Officer@Council.onmicrosoft.com' }, gloria));
    ok('A host is given the Microsoft 365 mailbox their calendar is in', host.status < 300, msgOf(host));
    const hosts = (await api('GET', '/api/appointments/hosts', null, gloria)).body || [];
    ok('…kept in lower case, and shown to staff', hosts.some((h) => h.calendarUpn === 'rates.officer@council.onmicrosoft.com'));
    const portalHosts = (await api('GET', '/api/appointments/hosts?activeOnly=1', null, gloria)).body || [];
    ok('…but not in the list the resident booking screen reads', portalHosts.length > 0 && portalHosts.every((h) => h.calendarUpn === undefined));
    r = await api('POST', '/api/appointments/hosts', { id: host.body.id, name: 'Rates Officer', calendarUpn: 'not an address' }, gloria);
    ok('A mailbox that is not an address is refused', r.status === 400);
    const when = new Date(Date.now() + 7 * 864e5); when.setUTCMinutes(0, 0, 0);
    const end = new Date(when.getTime() + 30 * 60000);
    r = await api('POST', '/api/appointments', { customerId: cust, hostId: host.body.id, subject: 'Rates instalments', notes: 'Wants to discuss hardship', location: 'Front counter', startAt: when.toISOString(), endAt: end.toISOString() }, gloria);
    ok('An appointment is booked', r.status < 300, msgOf(r));
    const appt1 = r.body?.id;
    ok('…and with calendars off, nothing is sent to Microsoft', seen.length === 0);

    section('2. Connecting Microsoft 365');
    await api('PATCH', '/api/email/settings', { provider: 'graph', tenantId: 'council-tenant', clientId: 'lgerp-app', clientSecret: 'graph-secret-31', senderUpn: 'records@council.onmicrosoft.com', graphLoginBase: MS, graphApiBase: `${MS}/v1.0` }, gloria);
    r = await api('PATCH', '/api/m365/settings', { sharepointEnabled: true }, gloria);
    ok('SharePoint cannot be turned on without a library', r.status === 400, msgOf(r));
    r = await api('PATCH', '/api/m365/settings', { sharepointRegisters: ['customer'] }, gloria);
    ok('Documents about a person cannot be copied out of LGERP', r.status === 400 && /erasure/.test(msgOf(r)), msgOf(r));
    r = await api('PATCH', '/api/m365/settings', { calendarEnabled: true, calendarTimeZone: 'Australia/Perth', sharepointEnabled: true, sharepointDriveId: 'b!records-drive', sharepointRoot: 'LGERP Records', sharepointRegisters: 'property, da_application' }, gloria);
    ok('Calendars and a SharePoint library are turned on', r.status === 200 && r.body.calendarEnabled === true && r.body.sharepointEnabled === true && r.body.sharepointRegisters.join() === 'property,da_application', msgOf(r));
    r = await api('POST', '/api/m365/test', {}, gloria);
    ok('The connection test finds the library', r.status === 200 && r.body.graph === true && r.body.drive?.name === 'Council Records', JSON.stringify(r.body));
    ok('…having signed in with the council\'s app registration', seen.some((s) => /council-tenant\/oauth2\/v2\.0\/token$/.test(s.url)) && seen.some((s) => s.auth === 'Bearer graph-token-1'));

    section('3. An appointment goes into the host\'s calendar');
    seen.length = 0;
    r = await api('POST', '/api/appointments', { customerId: cust, hostId: host.body.id, subject: 'Pool certificate', notes: 'Has a medical condition', location: 'Meeting room 2', startAt: end.toISOString(), endAt: new Date(end.getTime() + 30 * 60000).toISOString() }, gloria);
    ok('A second appointment is booked', r.status < 300, msgOf(r));
    const appt2 = r.body?.id;
    const post = seen.find((s) => s.method === 'POST' && /\/events$/.test(s.url));
    ok('…and created in the host\'s Outlook calendar', !!post && post.url === '/v1.0/users/rates.officer@council.onmicrosoft.com/events', JSON.stringify(seen.map((s) => s.method + ' ' + s.url)));
    ok('…with the subject, the number, the time and the place', !!post && /Pool certificate \(/.test(post.body.subject) && post.body.location?.displayName === 'Meeting room 2'
      && new Date(post.body.start.dateTime + 'Z').getTime() === end.getTime() && post.body.start.timeZone === 'UTC');
    ok('…and nothing about the person: not their name, nor the notes', !!post && !JSON.stringify(post.body).includes(String(custName)) && !/medical/.test(JSON.stringify(post.body)));
    const ev2 = await val(`SELECT calendar_event_id FROM property.appointment WHERE id=$1`, [appt2]);
    ok('The event is recorded on the appointment', ev2 === 'ev-1');
    seen.length = 0;
    const later = new Date(end.getTime() + 2 * 3600000);
    r = await api('POST', '/api/appointments', { id: appt2, customerId: cust, hostId: host.body.id, startAt: later.toISOString(), endAt: new Date(later.getTime() + 30 * 60000).toISOString() }, gloria);
    ok('Moving the appointment moves the event, rather than adding another', r.status < 300 && seen.some((s) => s.method === 'PATCH' && s.url.endsWith('/events/ev-1')) && events.size === 1
      && new Date(events.get('ev-1').start.dateTime + 'Z').getTime() === later.getTime(), msgOf(r));
    events.delete('ev-1');
    r = await api('POST', '/api/appointments', { id: appt2, customerId: cust, hostId: host.body.id, startAt: later.toISOString(), endAt: new Date(later.getTime() + 45 * 60000).toISOString() }, gloria);
    ok('An event deleted in Outlook is put back', r.status < 300 && events.size === 1 && (await val(`SELECT calendar_event_id FROM property.appointment WHERE id=$1`, [appt2])) === 'ev-2');
    r = await api('POST', `/api/appointments/${appt2}/cancel`, { reason: 'Customer rang' }, gloria);
    ok('Cancelling it takes it out of the calendar', r.status < 300 && events.size === 0 && (await val(`SELECT calendar_event_id FROM property.appointment WHERE id=$1`, [appt2])) === null, msgOf(r));
    failNext = 403;
    r = await api('POST', '/api/appointments', { id: appt1, customerId: cust, hostId: host.body.id, startAt: when.toISOString(), endAt: new Date(when.getTime() + 20 * 60000).toISOString() }, gloria);
    ok('A refusal from Microsoft does not stop the booking', r.status < 300, msgOf(r));
    ok('…and is recorded against the appointment', /Mock refused \(403\)/.test(String(await val(`SELECT calendar_error FROM property.appointment WHERE id=$1`, [appt1]))));

    section('4. Documents copied to SharePoint');
    seen.length = 0;
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
    r = await api('POST', '/api/attachments', { entityCode: 'property', recordId: prop, fileName: 'Title search: lot 4.txt', contentType: 'text/plain', dataBase64: b64('TITLE SEARCH') }, gloria);
    ok('A document is attached to a property', r.status < 300, msgOf(r));
    const doc1 = r.body?.id;
    const put = seen.find((s) => s.method === 'PUT');
    ok('…and filed in the library, under the register and the record', !!put && put.url.startsWith(`/v1.0/drives/b!records-drive/root:/LGERP Records/property/${prop}/`) && /Title search- lot 4\.txt:\/content$/.test(put.url), put?.url);
    ok('…byte for byte, with its type', !!put && put.raw.toString('utf8') === 'TITLE SEARCH' && put.type === 'text/plain');
    ok('The SharePoint item and link are kept on the attachment', /^item-/.test(String(await val(`SELECT sharepoint_item_id FROM property.attachment WHERE id=$1`, [doc1])))
      && /sharepoint\.com/.test(String(await val(`SELECT sharepoint_url FROM property.attachment WHERE id=$1`, [doc1]))));
    seen.length = 0;
    const custDoc = await api('POST', '/api/attachments', { entityCode: 'customer', recordId: cust, fileName: 'id.txt', contentType: 'text/plain', dataBase64: b64('PERSONAL') }, gloria);
    ok('A document on a register not chosen stays in LGERP alone', custDoc.status < 300 && !seen.some((s) => s.method === 'PUT'), msgOf(custDoc));
    failNext = 503;
    r = await api('POST', '/api/attachments', { entityCode: 'property', recordId: prop, fileName: 'valuation.txt', contentType: 'text/plain', dataBase64: b64('VALUATION') }, gloria);
    ok('SharePoint being down does not stop the upload', r.status < 300, msgOf(r));
    const doc2 = r.body?.id;
    ok('…and the failure is recorded', /503/.test(String(await val(`SELECT sharepoint_error FROM property.attachment WHERE id=$1`, [doc2]))));
    r = await api('GET', '/api/m365/status', null, gloria);
    ok('The status shows what is synced and what failed', r.status === 200 && r.body.sharepoint.filed === 1 && r.body.sharepoint.failed === 1 && r.body.calendar.failed === 1
      && r.body.failures.some((f) => f.kind === 'attachment' && f.id === doc2), JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/attachments/sharepoint-retry', {}, gloria);
    ok('Trying again files it', r.status < 300 && r.body.tried === 1 && r.body.filed === 1 && [...files.values()].some((f) => f.bytes.toString() === 'VALUATION'), JSON.stringify(r.body));
    const item1 = await val(`SELECT sharepoint_item_id FROM property.attachment WHERE id=$1`, [doc1]);
    r = await api('DELETE', `/api/attachments/${doc1}`, null, gloria);
    ok('Removing a document in LGERP removes its SharePoint copy', r.status < 300 && !files.has(item1), msgOf(r));

    section('5. Who may');
    const role = (await api('POST', '/api/roles', { name: 'M365 clerk', permissions: ['appointments.view', 'appointments.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'm365clerk', password: 'copper-kettle-marigold-4', displayName: 'm365clerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'm365clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('The settings need admin.config', (await api('GET', '/api/m365/settings', null, clerk)).status === 403 && (await api('POST', '/api/attachments/sharepoint-retry', {}, clerk)).status === 403);
    ok('Every settings change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='m365_settings'`)) >= 1);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  MICROSOFT 365 RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
