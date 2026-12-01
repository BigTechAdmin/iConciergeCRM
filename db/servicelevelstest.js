/* =============================================================================
 * servicelevelstest.js: availability measured against 99.9 per cent, planned
 * maintenance and the notice it needs to be excluded, and incidents against
 * their response and restoration targets with the root cause report
 * (migration 0336; WF-H1, WF-H2, BR-E12).
 *
 * The API runs with its maintenance tick at one second, so the heartbeat is
 * the real one; the months before today are written as spans directly, so
 * the arithmetic can be checked against figures worked out by hand.
 *
 * Routes this suite names:
 *   GET   /api/ops/response-times
 *   GET   /api/ops/response-times/months
 *   GET   /api/ops/response-times/report
 *   GET   /api/ops/availability
 *   GET   /api/ops/maintenance-windows
 *   POST  /api/ops/maintenance-windows
 *   GET   /api/ops/incidents
 *   POST  /api/ops/incidents
 *   PATCH /api/ops/incidents/:id
 *   GET   /api/ops/incidents/:id/report
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_servicelevelstest';
const PORT = 4185;
const BASE = `http://127.0.0.1:${PORT}`;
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

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP service levels self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'true', MAINTENANCE_INTERVAL_MS: '1000' },
      stdio: process.env.SL_API_LOG ? ['ignore', fs.openSync(process.env.SL_API_LOG, 'w'), fs.openSync(process.env.SL_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const plainRole = (await api('POST', '/api/roles', { name: 'SL plain officer', permissions: ['people.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'sl_plain', password: 'copper-kettle-marigold-4', displayName: 'SL Plain', roleId: plainRole, mustChangePassword: false }, gloria);
    const plain = (await api('POST', '/api/auth/login', { username: 'sl_plain', password: 'copper-kettle-marigold-4' })).body?.token;

    section('1. The heartbeat (WF-H1)');
    let spans = 0;
    for (let i = 0; i < 20 && spans === 0; i++) { await sleep(500); spans = Number(await val(`SELECT count(*) FROM platform.uptime_span`)); }
    ok('A running server records that it is up', spans >= 1, `${spans} span(s)`);
    const s1 = await one(`SELECT id, started_at, last_seen_at, host, build FROM platform.uptime_span ORDER BY id LIMIT 1`);
    /* Build 50: waited for, rather than read once after a fixed pause, so a busy
       machine whose heartbeat lands a little late still shows the span extended. */
    let s2 = null;
    for (let i = 0; i < 40; i++) { await sleep(500); s2 = await one(`SELECT id, last_seen_at FROM platform.uptime_span WHERE id=$1`, [s1.id]); if (new Date(s2.last_seen_at) > new Date(s1.last_seen_at)) break; }
    ok('…and keeps extending one span while it stays up, rather than a row a minute', new Date(s2.last_seen_at) > new Date(s1.last_seen_at)
      && Number(await val(`SELECT count(*) FROM platform.uptime_span`)) === 1);
    ok('…naming the host and the build', /:4185$/.test(s1.host) && !!s1.build, `${s1.host} ${s1.build}`);

    section('2. Twelve months, worked out by hand');
    // Measuring began on the 1st of the month two months ago. The whole of last
    // month was up except a 120-minute outage and a 60-minute planned window told
    // ten days ahead (excluded), and a 30-minute window told one day ahead (counts).
    const t = (await one(`SELECT date_trunc('month', now()) - interval '2 months' AS m2, date_trunc('month', now()) - interval '1 month' AS m1, date_trunc('month', now()) AS m0`));
    const m2 = new Date(t.m2), m1 = new Date(t.m1), m0 = new Date(t.m0);
    const at = (base, hours) => new Date(base.getTime() + hours * 3_600_000);
    await tdb.query(`UPDATE platform.uptime_span SET started_at = $1 WHERE id=$2`, [m0, s1.id]);
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('old:3000','x',$1,$2)`, [m2, at(m1, 100)]);
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('old:3000','x',$1,$2)`, [at(m1, 102), at(m1, 200)]);
    // 'old' is down from hour 200 to hour 203 but a second server covers hour 200-203: no downtime.
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('second:3000','x',$1,$2)`, [at(m1, 199), at(m1, 204)]);
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('old:3000','x',$1,$2)`, [at(m1, 203), at(m1, 300)]);
    // planned window inside the 300-301 gap: told ten days ahead
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('old:3000','x',$1,$2)`, [at(m1, 301), at(m1, 400)]);
    await tdb.query(`INSERT INTO platform.maintenance_window (starts_at, ends_at, reason, notified_at) VALUES ($1,$2,'Upgrade',$3)`, [at(m1, 300), at(m1, 301), at(m1, 300 - 240)]);
    // a 30-minute window told the day before: still counts as downtime
    await tdb.query(`INSERT INTO platform.uptime_span (host, build, started_at, last_seen_at) VALUES ('old:3000','x',$1,$2)`, [at(m1, 400.5), m0]);
    await tdb.query(`INSERT INTO platform.maintenance_window (starts_at, ends_at, reason, notified_at) VALUES ($1,$2,'Late notice',$3)`, [at(m1, 400), at(m1, 400.5), at(m1, 376)]);
    let r = await api('GET', '/api/ops/availability', null, gloria);
    const last = r.body?.months?.find((m) => m.month === m1.toISOString().slice(0, 7));
    const monthMinutes = (m0 - m1) / 60000;
    // Downtime: hour 100 to 102 is 120 minutes, but the span is extended by 90 seconds, so 118.5; the 30-minute late window
    // minus the 90-second extension is 28.5. The second span (199-204) closes the 200-203 gap; the told-in-time hour is taken out.
    const expectDown = Math.round(118.5 + 28.5);
    ok('Last month\'s downtime is the outage and the late-notice window, not the covered gap or the notified window',
      r.status === 200 && last && last.downtimeMinutes === expectDown, JSON.stringify(last));
    const expectPct = Math.floor(((monthMinutes - 60 - (118.5 + 28.5)) / (monthMinutes - 60)) * 100 * 1000) / 1000;
    ok('…its availability is worked out over the month less the notified window', last && Math.abs(last.availability - expectPct) < 0.002, `${last?.availability} vs ${expectPct}`);
    ok('…which misses 99.9 per cent', last && last.met === false && r.body.target === 99.9);
    ok('…and the planned maintenance taken out is shown: the notified hour only', last && last.maintenanceMinutes === 60, `${last?.maintenanceMinutes}`);
    const twoAgo = r.body?.months?.find((m) => m.month === m2.toISOString().slice(0, 7));
    ok('The month before was up throughout: 100 per cent, met', twoAgo && twoAgo.availability === 100 && twoAgo.met === true, JSON.stringify(twoAgo));
    const before = r.body?.months?.filter((m) => m.month < m2.toISOString().slice(0, 7));
    ok('Months before measuring began are not counted as up or down', before.length === 9 && before.every((m) => m.measured === false && m.availability === null));
    ok('Twelve months are reported, and measuring is said to have begun', r.body?.months?.length === 12 && new Date(r.body.measuringSince).getTime() === m2.getTime());
    ok('The outage is listed when it is within ninety days', (r.body?.outages || []).some((o) => o.minutes === 119 || o.minutes === 118), JSON.stringify(r.body?.outages?.slice(0, 3)));
    r = await api('GET', '/api/ops/availability', null, plain);
    ok('An officer without System Health cannot read it', r.status === 403);

    section('3. Planned maintenance needs notice to be excluded');
    const soon = new Date(Date.now() + 3 * 86_400_000), later = new Date(Date.now() + 30 * 86_400_000);
    r = await api('POST', '/api/ops/maintenance-windows', { startsAt: later, endsAt: new Date(later.getTime() + 3_600_000), reason: 'Quarterly upgrade' }, gloria);
    ok('A window a month away, told today, is excluded', r.status < 300 && r.body?.excluded === true, msgOf(r));
    r = await api('POST', '/api/ops/maintenance-windows', { startsAt: soon, endsAt: new Date(soon.getTime() + 3_600_000), reason: 'Urgent patch' }, gloria);
    ok('A window three days away is recorded but counts as downtime, and says so', r.status < 300 && r.body?.excluded === false && /at least 7 days/.test(r.body.note), msgOf(r));
    r = await api('POST', '/api/ops/maintenance-windows', { startsAt: later, endsAt: later, reason: 'x' }, gloria);
    ok('A window must end after it starts', r.status === 400);
    r = await api('POST', '/api/ops/maintenance-windows', { startsAt: later, endsAt: new Date(later.getTime() + 1), reason: 'x', notifiedAt: later }, gloria);
    ok('The council cannot have been told in the future', r.status === 400);
    r = await api('GET', '/api/ops/maintenance-windows', null, gloria);
    ok('Windows list with whether each is excluded', r.status === 200 && r.body?.length === 4 && r.body.some((w) => w.excluded === false));
    ok('…and they are in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='maintenance_window'`)) >= 2);

    section('4. Incidents against their targets (WF-H2, BR-E12)');
    const opened = new Date(Date.now() - 5 * 3_600_000);
    r = await api('POST', '/api/ops/incidents', { priority: 'P1', summary: 'Staff cannot sign in', reportedBy: 'Council IT', openedAt: opened, ownerName: 'BTC support' }, gloria);
    const p1 = r.body;
    ok('A Priority 1 is recorded with a reference', r.status < 300 && /^INC-\d{4}-0001$/.test(p1?.reference || ''), msgOf(r));
    ok('…and, five hours on with no response, both targets are already missed', p1?.responseMet === false && p1?.restoreMet === false);
    r = await api('PATCH', `/api/ops/incidents/${p1.id}`, { respondedAt: new Date(opened.getTime() + 20 * 60000), restoredAt: new Date(opened.getTime() + 3.5 * 3_600_000) }, gloria);
    ok('Responded in 20 minutes and restored in 3.5 hours: both met', r.status < 300 && r.body?.respondMinutes === 20 && r.body?.responseMet === true && r.body?.restoreMinutes === 210 && r.body?.restoreMet === true, msgOf(r));
    r = await api('PATCH', `/api/ops/incidents/${p1.id}`, { close: true }, gloria);
    ok('A Priority 1 cannot be closed without its root cause report', r.status === 400 && /root cause report/.test(msgOf(r)), msgOf(r));
    r = await api('PATCH', `/api/ops/incidents/${p1.id}`, { impact: 'No staff could sign in for 3.5 hours', rootCause: 'The certificate on the reverse proxy expired', resolution: 'Renewed and installed the certificate', prevention: 'Certificate expiry now checked by System Health 30 days ahead', close: true }, gloria);
    ok('With it, the incident closes', r.status < 300 && !!r.body?.closedAt && r.body?.rcaComplete === true, msgOf(r));
    r = await api('PATCH', `/api/ops/incidents/${p1.id}`, { impact: 'changed later' }, gloria);
    ok('A closed incident cannot be edited', r.status === 400);
    const rep = await fetch(`${BASE}/api/ops/incidents/${p1.id}/report`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const text = await rep.text();
    ok('The root cause report is a document with the times, the targets and the four answers', rep.status === 200 && /Root cause report: INC-/.test(text)
      && /20 minutes; target 30 minutes: met/.test(text) && /3\.5 hours; target 4\.0 hours: met/.test(text) && /certificate on the reverse proxy expired/.test(text) && /checked by System Health/.test(text), text.slice(0, 300));
    r = await api('POST', '/api/ops/incidents', { priority: 'P3', summary: 'Report prints with a blank last page' }, gloria);
    ok('A second incident takes the next reference', r.body?.reference?.endsWith('-0002'));
    r = await api('PATCH', `/api/ops/incidents/${r.body.id}`, { respondedAt: 'now', restoredAt: 'now', close: true }, gloria);
    ok('A lower priority closes without a root cause report', r.status < 300 && !!r.body?.closedAt && r.body?.rcaRequired === false, msgOf(r));
    r = await api('POST', '/api/ops/incidents', { priority: 'P9', summary: 'x' }, gloria);
    ok('Priority must be P1 to P4', r.status === 400);
    r = await api('PATCH', `/api/ops/incidents/${p1.id}`, { respondedAt: new Date(opened.getTime() - 60000) }, gloria);
    ok('A time before the incident was reported is refused', r.status === 400);
    r = await api('GET', '/api/ops/incidents', null, gloria);
    ok('Incidents list newest first', r.status === 200 && r.body?.length === 2);
    r = await api('POST', '/api/ops/incidents', { priority: 'P2', summary: 'x' }, plain);
    ok('An officer without System Health cannot record one', r.status === 403);
    ok('Incidents are in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='incident'`)) >= 3);

    section('Response times by the month (WF-H4, BR-E10)');
    for (let i = 0; i < 5; i++) await api('GET', '/api/sr/requests', null, gloria);
    let rt = null;
    for (let i = 0; i < 20; i++) { await sleep(700); rt = await api('GET', '/api/ops/response-times', null, gloria); if ((rt.body?.routes || []).some((x) => x.route === 'SrController.list' && x.count >= 5)) break; }
    ok('Requests are timed and kept by the hour in the council\'s own database', rt?.status === 200 && rt.body.requests > 0
      && rt.body.routes.some((x) => x.route === 'SrController.list' && x.count >= 5), `${rt?.body?.requests} requests`);
    ok('The named transactions are listed whether or not they have been used', rt.body.key.length >= 15 && rt.body.key.some((k) => k.route === 'PortalController.venueCalendar' && /calendar/.test(k.label)));
    const known = [0, 0, 0, 0, 0, 0, 90, 6, 0, 4, 0, 0, 0];
    await tdb.query(`INSERT INTO platform.response_time_hour (hour, host, route, count, errors, total_ms, max_ms, buckets) VALUES ('2026-01-15T03:00:00Z','h1','PortalController.venueCalendar',100,1,52000,4100,$1)`, [known]);
    await tdb.query(`INSERT INTO platform.response_time_hour (hour, host, route, count, errors, total_ms, max_ms, buckets) VALUES ('2026-01-20T03:00:00Z','h2','SrController.list',40,0,200000,9000,$1)`, [[0, 0, 0, 0, 0, 0, 0, 0, 0, 30, 10, 0, 0]]);
    rt = await api('GET', '/api/ops/response-times?month=2026-01', null, gloria);
    const cal = rt.body?.key?.find((k) => k.route === 'PortalController.venueCalendar');
    ok('A month reads its percentiles from the timing buckets', cal?.count === 100 && cal.p50 === 500 && cal.p95 === 1000 && cal.p99 === 5000, JSON.stringify(cal));
    ok('…and says what share was within 3 seconds, and whether the target was met', Math.abs(cal.underTarget - 0.96) < 1e-9 && cal.meetsTarget === true);
    const slow = rt.body.key.find((k) => k.route === 'SrController.list');
    ok('A route whose 95th percentile is over 3 seconds is reported as over', slow?.p95 === 10000 && slow.meetsTarget === false && rt.body.slowRoutes === 1, JSON.stringify(slow));
    ok('Two servers\' hours are added together', rt.body.requests === 140);
    rt = await api('GET', '/api/ops/response-times/months', null, gloria);
    ok('The months with anything recorded are listed, newest first', rt.status === 200 && rt.body.some((m) => m.month === '2026-01') && rt.body[0].month >= '2026-01');
    const rtRep = await fetch(`${BASE}/api/ops/response-times/report?month=2026-01`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const rtext = await rtRep.text();
    ok('The monthly report downloads as a document', rtRep.status === 200 && /LGERP response times 2026-01\.txt/.test(rtRep.headers.get('content-disposition') || '')
      && /Resident portal: venue booking calendar: 100 requests; 95th percentile at or under 1 s; 96\.0% within 3 s/.test(rtext) && /OVER TARGET/.test(rtext), rtext.slice(0, 300));
    ok('A month is written YYYY-MM', (await api('GET', '/api/ops/response-times?month=Jan', null, gloria)).status === 400);
    ok('An officer without System Health cannot read them', (await api('GET', '/api/ops/response-times', null, plain)).status === 403);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  SERVICE LEVELS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
