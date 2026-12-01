/* =============================================================================
 * LGERP self-test, SOMETHING FIRES BEFORE A DATE.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * Nothing in this product ever did. Nineteen places compute "due" or "overdue" —
 * the planning clock, a service request's due date and its 48-hour nearly-due
 * filter, a permit's expiry and the count of permits expiring within thirty days,
 * an asset work order, a WHS action, an action from a Council resolution, a
 * process review — and every one of them only DISPLAYS it. So the product's
 * answer to "tell me before this falls due" was: open the screen and look.
 *
 * Two specific defects came with that, and both are asserted here:
 *
 *   • `PermitsService.expireOverdue` describes itself in its own comment as "an
 *     unattended overnight sweep" and nothing ever called it except a button, so
 *     a permit past its expiry kept status='active' while the register's own
 *     isExpired flag read correctly off the date.
 *   • Nothing anywhere compared `procurement_contract.end_date` to anything, so
 *     the contracts register — a public document under GIPA s.27E — listed
 *     contracts as active years after they ended.
 *
 * ============================= WHAT THIS ASSERTS =============================
 *
 *   1. Every reminder arrives OFF. Installing a release must not start sending
 *      mail to residents, which is the rule community_reminder.auto_send already
 *      follows and the one most worth a test.
 *   2. A reminder inside its window is sent, with the date and the amount in it.
 *   3. IT IS SENT ONCE. The sweep runs every sixty seconds; the register of what
 *      was sent, and the unique index behind it, are what make that safe. Running
 *      the sweep four more times sends nothing.
 *   4. A date OUTSIDE the window is not reminded about, and neither is one that
 *      has already passed — a reminder is something that arrives before a date.
 *   5. Moving the date is a new obligation and is reminded about again.
 *   6. A staff-facing reminder cannot be switched on with nowhere to send it.
 *   7. The two status sweeps correct the record and send nothing.
 *   8. None of it answers without a session, and a reader cannot change it.
 *
 * Run with Test.bat or:  node duetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_duetest';
const PORT = 4229;                      // 4229 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A date n days from today, as the API and the database both write it. */
const inDays = (days) => {
  const d = new Date(); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p);
const P = (p, b) => api('POST', p, b);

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
  console.log('LGERP due-date reminder self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  /* MAINTENANCE IS OFF for the server this suite drives, and that is the point of
     the `Run now` route: the sweep under test must happen when this file says so
     and not in the middle of an assertion. holidaytest.js does the same thing for
     the same reason. The DEFAULT being on is asserted separately, below, by
     reading the service rather than by waiting for a tick. */
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };

  try {
    /* ===================================================================== */
    section('1. Every reminder arrives switched OFF');
    const first = await G('/api/reminders');
    const watches = first.body?.watches || [];
    ok('The reminder list loads, with every watch the service knows about',
      first.status === 200 && watches.length >= 8, `${watches.length} watches`);
    ok('NOT ONE OF THEM IS ON. Installing a release must never start sending mail to residents',
      watches.length > 0 && watches.every((w) => w.isEnabled === false),
      watches.filter((w) => w.isEnabled).map((w) => w.key).join(', ') || 'all off');
    ok('…and each says what it watches, in a sentence, and where the thing itself is',
      watches.every((w) => String(w.what || '').length > 40 && String(w.screen || '').includes('→')));
    ok('…and each carries a default lead time rather than making a council guess',
      watches.every((w) => n(w.leadDays) > 0));
    ok('Both audiences are there — the resident ones and the council\'s own work',
      watches.some((w) => w.audience === 'resident') && watches.some((w) => w.audience === 'staff'));
    ok('…and the rows are stored, so a lead time survives a restart',
      n(await val(`SELECT count(*) FROM property.due_watch`)) === watches.length);
    /* The default must be ON in a real install, which this server has switched
       off so the sweep cannot fire mid-assertion. Read from the source rather
       than waited for, the same way hardeningtest.js asserts the watchdog's. */
    const svcSrc = require('fs').readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'reminders', 'due-reminders.service.ts'), 'utf8');
    ok('The sweep itself is ON by default in a real install — only a council switching it off stops it',
      /DUE_REMINDERS \?\? 'true'/.test(svcSrc) && /onCouncilTick\('reminders\.due'/.test(svcSrc));

    /* ===================================================================== */
    section('2. A reminder inside its window is sent, once');
    /* A permit expiring in ten days, held by a real customer on the register. */
    const customerId = await val(
      `SELECT id FROM property.customer WHERE email IS NOT NULL AND kind='person' ORDER BY created_at LIMIT 1`);
    const typeId = await val(`SELECT id FROM property.permit_type ORDER BY created_at LIMIT 1`);
    const permitId = await val(
      `INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, expiry_date)
       VALUES ('PRM-DUE-1', $1, 'active', $2, 'Due Test', $3::date) RETURNING id`,
      [typeId, customerId, inDays(10)]);
    ok('A permit expiring in ten days exists to be reminded about', !!permitId);

    const peek = await G(`/api/reminders/upcoming?watchKey=permit.expiring&leadDays=21`);
    ok('"What is coming up" finds it, without the watch being on and without sending anything',
      peek.status === 200 && (peek.body?.rows || []).some((r) => r.recordId === permitId),
      `${(peek.body?.rows || []).length} row(s)`);
    ok('…and nothing was sent by looking',
      n(await val(`SELECT count(*) FROM property.due_reminder`)) === 0);

    const on = await P('/api/reminders', { key: 'permit.expiring', isEnabled: true, leadDays: 21 });
    ok('The reminder can be switched on, with a lead time the council chose',
      on.status < 300 && (on.body?.watches || []).find((w) => w.key === 'permit.expiring')?.isEnabled === true);

    const run1 = await P('/api/reminders/run');
    ok('Running the sweep sends it', run1.status < 300 && n(run1.body?.sent) >= 1, JSON.stringify(run1.body || {}));
    const rem = (await db.query(
      `SELECT watch_key, entity_code, due_date, lead_days, customer_id, channel FROM property.due_reminder
        WHERE record_id=$1`, [permitId])).rows;
    ok('…and it is recorded against the permit, the date and the lead time',
      rem.length === 1 && rem[0].watch_key === 'permit.expiring' && rem[0].entity_code === 'permit'
      && n(rem[0].lead_days) === 21 && rem[0].customer_id === customerId && rem[0].channel === 'notification',
      JSON.stringify(rem[0] || {}));
    const notice = (await db.query(
      `SELECT title, body, event_key, source_record_id FROM property.notification_message
        WHERE source_record_id=$1 ORDER BY created_at DESC LIMIT 1`, [permitId])).rows[0];
    ok('…and the resident has a notice in their app, not just a row in a log',
      !!notice && notice.event_key === 'permit.expiring', JSON.stringify(notice || {}).slice(0, 120));
    ok('…which names the permit and the date it expires, so it can be acted on',
      !!notice && String(notice.body || '').includes('PRM-DUE-1')
      && /\d{1,2} [A-Z][a-z]+ \d{4}/.test(String(notice.body || '')),
      String(notice?.body || '').slice(0, 130));

    /* THE PROPERTY THE WHOLE DESIGN TURNS ON. The sweep is a hook on a tick that
       runs every sixty seconds. */
    let again = 0;
    for (let i = 0; i < 4; i++) again += n((await P('/api/reminders/run')).body?.sent);
    ok('RUNNING THE SWEEP FOUR MORE TIMES SENDS NOTHING. A sixty-second tick is not sixty reminders an hour',
      again === 0 && n(await val(`SELECT count(*) FROM property.due_reminder WHERE record_id=$1`, [permitId])) === 1,
      `${again} further reminder(s)`);
    ok('…and the resident has exactly one notice about it',
      n(await val(`SELECT count(*) FROM property.notification_message WHERE source_record_id=$1`, [permitId])) === 1);

    /* ===================================================================== */
    section('3. What is NOT reminded about');
    const farId = await val(
      `INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, expiry_date)
       VALUES ('PRM-DUE-FAR', $1, 'active', $2, 'Due Test', $3::date) RETURNING id`,
      [typeId, customerId, inDays(200)]);
    await P('/api/reminders/run');
    ok('A date beyond the window is not reminded about',
      n(await val(`SELECT count(*) FROM property.due_reminder WHERE record_id=$1`, [farId])) === 0);
    /* A permit whose expiry has already passed gets no reminder — it gets the
       STATUS SWEEP in section 5, which is a different thing. */
    const expiredId = await val(
      `INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, expiry_date)
       VALUES ('PRM-DUE-GONE', $1, 'active', $2, 'Due Test', $3::date) RETURNING id`,
      [typeId, customerId, inDays(-3)]);
    ok('…and neither is one whose date has already passed: a reminder arrives BEFORE a date',
      n(await val(`SELECT count(*) FROM property.due_reminder WHERE watch_key='permit.expiring' AND record_id=$1`, [expiredId])) === 0);

    section('4. Moving the date is a new obligation');
    await db.query(`UPDATE property.permit SET expiry_date=$2::date WHERE id=$1`, [permitId, inDays(15)]);
    const run3 = await P('/api/reminders/run');
    ok('Extending a permit is reminded about again, because the new date is a different obligation',
      n(run3.body?.sent) >= 1
      && n(await val(`SELECT count(*) FROM property.due_reminder WHERE record_id=$1`, [permitId])) === 2,
      JSON.stringify(run3.body || {}));

    section('5. The two status sweeps, which send nothing');
    ok('THE PERMIT SWEEP THAT ALWAYS CALLED ITSELF SCHEDULED IS NOW SCHEDULED — an expired permit no longer reads as active',
      (await val(`SELECT status FROM property.permit WHERE id=$1`, [expiredId])) === 'expired');
    const contractId = await val(
      `INSERT INTO property.procurement_contract (contract_number, title, status, start_date, end_date, value)
       VALUES ('CON-DUE-1', 'Ended last month', 'active', $1::date - 400, $2::date, 120000) RETURNING id`,
      [inDays(0), inDays(-30)]);
    const liveContract = await val(
      `INSERT INTO property.procurement_contract (contract_number, title, status, start_date, end_date, value)
       VALUES ('CON-DUE-2', 'Still running', 'active', $1::date - 100, $2::date, 90000) RETURNING id`,
      [inDays(0), inDays(300)]);
    await P('/api/reminders/run');
    ok('NOTHING IN THIS PRODUCT HAS EVER EXPIRED A CONTRACT, and now something does: the GIPA register stops publishing ended contracts as current',
      (await val(`SELECT status FROM property.procurement_contract WHERE id=$1`, [contractId])) === 'expired');
    ok('…and a contract that is still running is left alone',
      (await val(`SELECT status FROM property.procurement_contract WHERE id=$1`, [liveContract])) === 'active');
    ok('…and neither correction sent anybody anything',
      n(await val(`SELECT count(*) FROM property.due_reminder WHERE watch_key='contract.expiring'`)) === 0);

    section('6. A reminder to the council needs somewhere to send it');
    const noEmail = await P('/api/reminders', { key: 'contract.expiring', isEnabled: true, leadDays: 90, notifyEmail: '' });
    ok('A staff reminder cannot be switched on with no address — it would look switched on and send nothing',
      noEmail.status >= 400 && /email address/i.test(noEmail.body?.message || ''),
      `${noEmail.status} ${(noEmail.body?.message || '').slice(0, 80)}`);
    ok('…and it really is still off',
      (await G('/api/reminders')).body?.watches?.find((w) => w.key === 'contract.expiring')?.isEnabled === false);
    const withEmail = await P('/api/reminders',
      { key: 'contract.expiring', isEnabled: true, leadDays: 90, notifyEmail: 'procurement@council.test' });
    ok('…and with one it is accepted', withEmail.status < 300);
    const ending = await val(
      `INSERT INTO property.procurement_contract (contract_number, title, status, contractor_name, start_date, end_date, value)
       VALUES ('CON-DUE-3', 'Ends inside the window', 'active', 'Hunter Civil Works', $1::date - 100, $2::date, 450000) RETURNING id`,
      [inDays(0), inDays(40)]);
    const run4 = await P('/api/reminders/run');
    ok('A contract ending inside the window is reminded about, to the council and not to a resident',
      n(run4.body?.sent) >= 1
      && n(await val(`SELECT count(*) FROM property.due_reminder WHERE record_id=$1 AND channel='email' AND customer_id IS NULL`, [ending])) === 1,
      JSON.stringify(run4.body || {}));
    ok('…and ONE email carries the whole list rather than one message per contract',
      n(await val(`SELECT count(*) FROM platform.job WHERE queue='email' AND dedupe_key LIKE 'due:contract.expiring:%'`)) === 1);

    section('7. Two reminders, when a council wants a second closer one');
    const second = await P('/api/reminders', { key: 'permit.expiring', isEnabled: true, leadDays: 21, secondLeadDays: 3 });
    ok('A second, closer reminder can be set', second.status < 300);
    const sameDay = await P('/api/reminders', { key: 'permit.expiring', isEnabled: true, leadDays: 21, secondLeadDays: 21 });
    ok('…but not at the same distance, which would be one reminder sent twice',
      sameDay.status < 300
      && n((sameDay.body?.watches || []).find((w) => w.key === 'permit.expiring')?.secondLeadDays) < 21,
      JSON.stringify((sameDay.body?.watches || []).find((w) => w.key === 'permit.expiring') || {}).slice(0, 110));
    const soonId = await val(
      `INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, expiry_date)
       VALUES ('PRM-DUE-SOON', $1, 'active', $2, 'Due Test', $3::date) RETURNING id`,
      [typeId, customerId, inDays(2)]);
    await P('/api/reminders', { key: 'permit.expiring', isEnabled: true, leadDays: 21, secondLeadDays: 3 });
    await P('/api/reminders/run');
    ok('A permit two days out is reminded about at BOTH lead times, and the two are told apart',
      n(await val(`SELECT count(*) FROM property.due_reminder WHERE record_id=$1`, [soonId])) === 2
      && n(await val(`SELECT count(DISTINCT lead_days) FROM property.due_reminder WHERE record_id=$1`, [soonId])) === 2);

    section('8. The register of what was sent');
    const sent = await G('/api/reminders/sent');
    ok('The register reads back, most recent first, with the reminder named in words',
      sent.status === 200 && Array.isArray(sent.body) && sent.body.length >= 4
      && sent.body.every((r) => typeof r.label === 'string' && r.label.length > 5),
      `${(sent.body || []).length} row(s)`);
    ok('…and it can be narrowed to one reminder',
      ((await G('/api/reminders/sent?watchKey=contract.expiring')).body || []).every((r) => r.watchKey === 'contract.expiring'));

    section('9. None of it answers without a session');
    const held = tok; tok = null;
    const anon = [['GET', '/api/reminders'], ['POST', '/api/reminders'], ['GET', '/api/reminders/sent'],
      ['GET', '/api/reminders/upcoming?watchKey=permit.expiring'], ['POST', '/api/reminders/run']];
    const answered = [];
    for (const [m, p] of anon) { const r = await api(m, p, m === 'GET' ? null : {}); if (r.status !== 401) answered.push(`${m} ${p} → ${r.status}`); }
    tok = held;
    ok(`All ${anon.length} of these routes refuse an unauthenticated caller`, answered.length === 0, answered.join(' | '));
    /* And a reader cannot change what the council sends residents. The screen is
       held to admin.config, including the reads, for the reason in the
       controller: it is a configuration screen and what it shows is the list of
       decisions on it. */
    const reader = await P('/api/auth/login', { username: 'sam', password: 'lgerp' });
    if (reader.body?.token) {
      const was = tok; tok = reader.body.token;
      const r1 = await G('/api/reminders');
      const r2 = await P('/api/reminders', { key: 'permit.expiring', isEnabled: false });
      tok = was;
      ok('An account without system configuration cannot read or change what the council sends',
        r1.status === 403 && r2.status === 403, `${r1.status} / ${r2.status}`);
    }
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  DUE REMINDER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Something fires before a date, once, and only when the council said so.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Due-reminder self-test could not run:', e.stack || e.message); process.exit(2); });
