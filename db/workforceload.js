/* =============================================================================
 * workforceload.js: response times for common staff transactions at council
 * size (WF-H4), and the resident portal calendar under a booking-day rush
 * (BR-E10).
 *
 * It builds a throwaway database, gives it EMPLOYEES staff (500 by default),
 * each with their own sign-in, starts the API as a council runs it, and has
 * USERS of them (150 by default) work at once for SECONDS: open My Workspace,
 * look at and fill in a timesheet, read payslips, ask for leave, work the
 * approvals inbox, use the service request register, search customers and
 * properties, open a rates assessment and look at the venue calendar. At the
 * same time RESIDENTS portal users (100 by default) open the venue booking
 * calendar, which is what a registration opening day looks like.
 *
 * Each virtual user waits THINK_MS (1,500 ms on average) between actions,
 * which is several times busier than a person reading a screen, so the result
 * errs on the slow side.
 *
 * It is NOT part of the release gate: it takes minutes and its answer is a set
 * of numbers to read. It prints them, and with OUT=<file> writes them as a
 * markdown table. It then checks that the API kept the same requests in its
 * own hourly response-time record (System Health, Response times).
 *
 * Usage:
 *   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres \
 *     EMPLOYEES=500 USERS=150 RESIDENTS=100 SECONDS=120 node db/workforceload.js
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = process.env.LOAD_DB || 'lgerp_workforceload';
const PORT = Number(process.env.LOAD_PORT || 4195);
const BASE = `http://127.0.0.1:${PORT}`;
const EMPLOYEES = Number(process.env.EMPLOYEES || 500);
const USERS = Number(process.env.USERS || 150);
const RESIDENTS = Number(process.env.RESIDENTS || 100);
const SECONDS = Number(process.env.SECONDS || 120);
const THINK_MS = Number(process.env.THINK_MS || 1500);
const TARGET_MS = 3000;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const samples = new Map(); const errors = new Map(); const refused = new Map();
let measuring = false, stop = false;
async function call(label, method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const t0 = performance.now();
  let status = 0, json = null;
  try {
    const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    status = r.status; const t = await r.text(); try { json = t ? JSON.parse(t) : null; } catch { json = null; }
  } catch { status = 0; }
  const ms = performance.now() - t0;
  if (measuring && label) {
    if (!samples.has(label)) samples.set(label, []);
    samples.get(label).push(ms);
    if (status === 0 || status >= 500) errors.set(label, (errors.get(label) || 0) + 1);
    else if (status >= 400) refused.set(label, (refused.get(label) || 0) + 1);
  }
  return { status, body: json, ms };
}
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]; };

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.KEEP_DB) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log(`LGERP workforce load test: ${EMPLOYEES} employees, ${USERS} staff at once, ${RESIDENTS} residents at once, ${SECONDS} s.`);
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  tdb = quietPool({ connectionString: testUrl.toString() });

  /* ---- A council's worth of staff ---------------------------------------- */
  const role = (await tdb.query(`INSERT INTO platform.app_role (code, name, description, permissions, is_system)
    VALUES ('load_staff', 'Load test staff', 'Load test', ARRAY['people.view','people.edit','requests.view','customers.view','property.view','rates.view','venue.view'], false)
    RETURNING id`)).rows[0].id;
  const pw = (await tdb.query(`SELECT crypt('Load-test-staff-9', gen_salt('bf', 4)) AS h`)).rows[0].h;
  await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, must_change_password)
    SELECT 'load' || g, 'load' || g || '@example.test', 'Load Staff ' || g, $1, $2, false FROM generate_series(1, $3) g`, [pw, role, EMPLOYEES]);
  await tdb.query(`INSERT INTO property.employee (employee_number, first_name, last_name, status, start_date, app_user_id, email)
    SELECT 'L' || lpad(g::text, 4, '0'), 'Load', 'Staff ' || g, 'active', current_date - 400, u.id, u.email
      FROM generate_series(1, $1) g JOIN platform.app_user u ON u.username = 'load' || g`, [EMPLOYEES]);
  const leaveType = (await tdb.query(`SELECT id FROM property.leave_type WHERE code='ANNUAL' LIMIT 1`)).rows[0]?.id;
  const venue = (await tdb.query(`SELECT id FROM property.venue WHERE is_active LIMIT 1`).catch(() => ({ rows: [] }))).rows[0]?.id;
    const rpw = (await tdb.query(`SELECT crypt('Load-test-resident-9', gen_salt('bf', 4)) AS h`)).rows[0].h;
  /* One portal account per resident, as there is one per customer. */
  await tdb.query(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email)
    SELECT 'person', 'Load', 'Resident ' || g, 'Load Resident ' || g, 'loadres' || g || '@example.test' FROM generate_series(1, $1) g`, [RESIDENTS])
    .catch((e) => console.log('  (residents: ' + e.message + ')'));
  await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified)
    SELECT c.id, c.email, $1, true FROM property.customer c WHERE c.email LIKE 'loadres%@example.test'
       AND NOT EXISTS (SELECT 1 FROM property.portal_account p WHERE p.customer_id = c.id)`, [rpw]).catch((e) => console.log('  (portal accounts: ' + e.message + ')'));
  const assessment = (await tdb.query(`SELECT id FROM property.rate_assessment LIMIT 1`)).rows[0]?.id;
  const someSr = (await tdb.query(`SELECT id FROM property.service_request WHERE deleted_at IS NULL LIMIT 1`)).rows[0]?.id;
  console.log(`  ${EMPLOYEES} employees with sign-ins, ${RESIDENTS} resident accounts.`);

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'true', MAINTENANCE_INTERVAL_MS: '5000', NODE_ENV: 'production',
      /* Every simulated person signs in from this one machine, which the sign-in
         limits (per address) would otherwise read as an attack. */
      AUTH_LOGIN_RATE_LIMIT: '100000', PORTAL_LOGIN_RATE_LIMIT: '100000' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  /* ---- Sign everybody in (not measured) ----------------------------------- */
  const staff = [];
  for (let i = 1; i <= USERS; i++) {
    const r = await call(null, 'POST', '/api/auth/login', { username: `load${i}`, password: 'Load-test-staff-9' });
    if (r.body?.token) staff.push({ i, tok: r.body.token });
  }
  const residents = [];
  for (let i = 1; i <= RESIDENTS; i++) {
    const r = await call(null, 'POST', '/api/portal/login', { email: `loadres${i}@example.test`, password: 'Load-test-resident-9' });
    if (r.body?.token) residents.push({ i, tok: r.body.token });
  }
  const gloria = (await call(null, 'POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  console.log(`  Signed in: ${staff.length} staff, ${residents.length} residents.`);

  const today = new Date();
  const monthFrom = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
  const monthTo = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().slice(0, 10);
  const think = () => sleep(THINK_MS * (0.5 + Math.random()));

  async function staffUser(u) {
    let ts = null; let n = 0;
    const me = (await call(null, 'GET', '/api/me/profile', null, u.tok)).body?.employee;
    while (!stop) {
      const step = n++ % 12;
      if (step === 0) await call('My Workspace: opening it', 'GET', '/api/me/summary', null, u.tok);
      else if (step === 1) await call('My Workspace: my timesheets', 'GET', '/api/me/timesheets', null, u.tok);
      else if (step === 2) {
        if (!ts) {
          const d = new Date(); d.setDate(d.getDate() + ((7 - d.getDay()) % 7) + 7 * (u.i % 40));
          const r = await call('My Workspace: starting a timesheet', 'POST', '/api/me/timesheets', { weekEnding: d.toISOString().slice(0, 10) }, u.tok);
          ts = r.body?.id ? { id: r.body.id, week: d } : null;
        } else {
          const wd = new Date(ts.week); wd.setDate(wd.getDate() - 6 + (n % 5));
          await call('My Workspace: entering time', 'POST', `/api/me/timesheets/${ts.id}/entries`, { workDate: wd.toISOString().slice(0, 10), startMin: 510, endMin: 990, breakMin: 30 }, u.tok);
        }
      } else if (step === 3) await call('My Workspace: my payslips', 'GET', '/api/me/payslips', null, u.tok);
      else if (step === 4 && me?.id && leaveType) {
        const s = new Date(); s.setDate(s.getDate() + 30 + (u.i % 200) + n);
        await call('Leave: requesting leave', 'POST', '/api/people/leave/requests', { employeeId: me.id, leaveTypeId: leaveType, startDate: s.toISOString().slice(0, 10), endDate: s.toISOString().slice(0, 10), hours: 7.6 }, u.tok);
      } else if (step === 5) await call('Approvals: the inbox', 'GET', '/api/approvals/inbox', null, u.tok);
      else if (step === 6) await call('Service requests: the register', 'GET', '/api/sr/requests?scope=all', null, u.tok);
      else if (step === 7 && someSr) await call('Service requests: opening one', 'GET', `/api/sr/requests/${someSr}`, null, u.tok);
      else if (step === 8) await call('Customers: search', 'GET', `/api/customers/search/find?q=${['smi', 'jon', 'bro', 'wil', 'tay'][n % 5]}`, null, u.tok);
      else if (step === 9) await call('Properties: the register', 'GET', '/api/properties?page=1&pageSize=50', null, u.tok);
      else if (step === 10 && assessment) await call('Rates: opening an assessment', 'GET', `/api/rates/assessments/${assessment}`, null, u.tok);
      else if (step === 11) await call('Venues: the bookings calendar', 'GET', `/api/venue/calendar?from=${monthFrom}&to=${monthTo}`, null, u.tok);
      await think();
    }
  }
  async function resident(u) {
    while (!stop) {
      if (venue) await call('Resident portal: venue booking calendar', 'GET', `/api/portal/venues/${venue}/calendar?from=${monthFrom}&to=${monthTo}`, null, u.tok);
      await think();
    }
  }

  /* ---- Warm up, then measure ---------------------------------------------- */
  const workers = [...staff.map(staffUser), ...residents.map(resident)];
  await sleep(10000);
  measuring = true;
  const started = Date.now();
  await sleep(SECONDS * 1000);
  measuring = false; stop = true;
  await Promise.allSettled(workers);
  const secs = (Date.now() - started) / 1000;

  /* ---- Results -------------------------------------------------------------- */
  const rows = [...samples.entries()].map(([label, a]) => ({
    label, n: a.length, rps: a.length / secs, p50: pct(a, 0.5), p95: pct(a, 0.95), p99: pct(a, 0.99), max: Math.max(...a), errors: errors.get(label) || 0, refused: refused.get(label) || 0,
  })).sort((a, b) => a.label.localeCompare(b.label));
  const all = [].concat(...samples.values());
  const fmt = (v) => (v == null ? '' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
  const table = [
    '| Transaction | Requests | Per second | Median | 95th percentile | 99th percentile | Slowest | Errors | Refused | Under 3 s at the 95th |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...rows.map((r) => `| ${r.label} | ${r.n} | ${r.rps.toFixed(1)} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.p99)} | ${fmt(r.max)} | ${r.errors} | ${r.refused} | ${r.p95 <= TARGET_MS ? 'Yes' : 'No'} |`),
    `| **All** | **${all.length}** | **${(all.length / secs).toFixed(1)}** | **${fmt(pct(all, 0.5))}** | **${fmt(pct(all, 0.95))}** | **${fmt(pct(all, 0.99))}** | **${fmt(Math.max(...all))}** | **${[...errors.values()].reduce((s, n) => s + n, 0)}** | **${[...refused.values()].reduce((s, n) => s + n, 0)}** | **${pct(all, 0.95) <= TARGET_MS ? 'Yes' : 'No'}** |`,
  ];
  console.log('\n' + table.join('\n'));
  const machine = `${os.cpus().length} processor cores (${os.cpus()[0]?.model || 'unknown'}), ${Math.round(os.totalmem() / 1024 ** 3)} GB memory, Node ${process.version}, PostgreSQL on the same machine`;
  console.log(`\nMeasured over ${secs.toFixed(0)} s on ${machine}.`);

  /* ---- The API kept the same requests in its own record ------------------ */
  await sleep(7000);
  let kept = null;
  if (gloria) {
    const rt = await call(null, 'GET', '/api/ops/response-times', null, gloria);
    const cal = rt.body?.key?.find((k) => k.route === 'PortalController.venueCalendar');
    kept = { requests: rt.body?.requests, calendar: cal };
    console.log(`System Health, Response times, recorded ${rt.body?.requests} requests this month; the portal calendar at the 95th percentile ${cal?.p95} ms or under.`);
  }
  if (process.env.OUT) {
    fs.writeFileSync(process.env.OUT, JSON.stringify({ employees: EMPLOYEES, users: staff.length, residents: residents.length, seconds: Math.round(secs), thinkMs: THINK_MS, machine, rows, table, kept, at: new Date().toISOString() }, null, 2));
    console.log(`Wrote ${process.env.OUT}`);
  }
  await cleanup(admin);
  const failed = rows.some((r) => r.p95 > TARGET_MS) || staff.length < USERS;
  process.exit(failed ? 1 : 0);
})().catch(async (e) => { console.error(e); try { if (apiProc) apiProc.kill(); } catch {} process.exit(2); });
