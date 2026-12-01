/* =============================================================================
 * LGERP OFFENSIVE self-test — the cutover, the brand, the holiday register and
 * the governance module, attacked rather than exercised.
 *
 * WHY THIS SUITE EXISTS, WHEN THERE ARE ALREADY FIFTY-FOUR GREEN ONES
 * ---------------------------------------------------------------------------
 * Every one of them can be green while the product is wide open, because a
 * feature suite asks "does the thing I built work?" and an attacker asks "what
 * else does it do?". These are the things it also did, found by driving a real
 * server rather than by reading the code:
 *
 *   1. `migration.run` WAS A SKELETON KEY TO ADMINISTRATOR. Seventeen loaders
 *      write registers; one writes the SECURITY MODEL. A user holding
 *      finance.view + migration.run and nothing else — no admin.users, no
 *      admin.config — uploaded one CSV line reading
 *      `attacker,attacker@example.com,,System Administrator`, and the very next
 *      request handed back that account's one-time password. Signing in with it
 *      took thirty seconds. The SAME file, carrying an EXISTING username, rewrote
 *      the real administrator's email address — which is who can recover that
 *      account — and switched a deactivated one back on. Section 1 is that
 *      attack, run in full, and section 2 is the proof the legitimate path
 *      still works.
 *
 *   2. THE BATCH READS WERE FINANCE READS. `GET /api/migration/batches/:id/rows`
 *      returns the RAW FILE, cell by cell — the customer extract, the employee
 *      extract, the staff-account extract — and it was gated at `finance.view`
 *      because the controller carries @PermModule('finance'). Section 3.
 *
 *   3. THE HOLIDAY SYNC WAS AN UNGUARDED SSRF, AND ITS ANSWER WAS IMPORTED.
 *      `fetch(url, { redirect: 'follow' })` behind a `^https?://` string test,
 *      on a server inside a council's network, with the reply parsed into the
 *      register that decides what a pay run costs. `169.254.169.254` reached the
 *      cloud metadata endpoint; `127.0.0.1:8080` reached whatever else the box
 *      was running; and `redirect: 'follow'` meant even an allow-listed host
 *      could bounce into the private network on its second hop. Section 5 stands
 *      up a fake internal service and asserts it is never touched.
 *
 *   4. AN IMPORTED HOLIDAY COULD LAND SWITCHED ON. The rule that keeps a
 *      Launceston show day out of an Armidale pay run reads the dataset's
 *      OPTIONAL "Information" column. A file without it — and this dataset's
 *      header has changed shape before — imported every district show day as a
 *      statewide, OBSERVED public holiday. That is 2.5x a day's outdoor wages
 *      for a show nobody had. Section 6.
 *
 *   5. THE AUDIT TRIGGERS ON THE ACCOUNT TABLES WERE SUPPRESSIBLE. The bulk
 *      loader sets `session_replication_role = replica` for speed, which
 *      silences every ORIGIN trigger in the database, not only the property ones
 *      migration 0198 reasoned about. Today the staff sign-in loader happens not
 *      to take that path — nothing said it must not, nothing tested it, and a
 *      fast path added to it for a council with 4,000 staff would have produced
 *      accounts and role grants with no audit row at all. Section 4 asserts the
 *      catalogue, not the behaviour, because the catalogue is what a future
 *      loader will run into.
 *
 * The rest is the things that were already right and must stay right: the
 * one-time password list that is deleted as it is read, the confidential split
 * the governance module enforces in SQL views, the logo that is identified by
 * its magic number, and the tenant key that refuses to be changed.
 *
 * Every assertion below states the rule and why a council would care.
 *
 * Run:  DATABASE_URL=postgres://…/postgres node db/offsectest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');

const TEST_DB = 'lgerp_offsectest';
// 4100–4152 were taken end to end when this suite was written (selftest 4100 …
// governancetest 4152), so it continues the same run.
const PORT = 4153;
// The two fake "internal services" section 5 proves the API can never reach.
const VICTIM_PORT = 4154;
const REDIRECT_PORT = 4155;
const BASE = `http://127.0.0.1:${PORT}`;

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok, council = 'DEMO') {
  const headers = { 'Content-Type': 'application/json' };
  if (council !== null) headers['X-Council-Code'] = council;
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j, text: t, headers: Object.fromEntries(r.headers) };
}

let apiProc = null, victim = null, redirector = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill('SIGKILL'); } catch {}
  try { victim?.close(); } catch {}
  try { redirector?.close(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/** Push a whole file through the batch path and wait for it to stop moving. */
async function loadFile(tok, entity, csv, mode = 'commit') {
  const open = await api('POST', '/api/migration/batches', { entity, fileName: `${entity}.csv`, mode }, tok);
  if (open.status >= 300) return { open, batchId: null, final: null };
  const batchId = open.body.batchId;
  await api('POST', `/api/migration/batches/${batchId}/chunk`, { seq: 0, content: csv }, tok);
  await api('POST', `/api/migration/batches/${batchId}/start`, {}, tok);
  let final = null;
  for (let i = 0; i < 80; i++) {
    const p = await api('GET', `/api/migration/batches/${batchId}`, null, tok);
    if (p.body?.finished) { final = p.body; break; }
    await sleep(250);
  }
  return { open, batchId, final };
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP offensive self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      // The housekeeping sweep is one of the things under test (section 3), so it
      // runs, and runs often. ALLOW_PRIVATE_URL_FETCH is deliberately NOT set:
      // section 5 is about what happens when the guard is live, which is the
      // shipped configuration.
      MAINTENANCE: 'true', MAINTENANCE_INTERVAL_MS: '2000',
    },
    stdio: 'ignore',
  });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const adminTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The sample administrator can sign in', !!adminTok);
    if (!adminTok) throw new Error('no administrator session');

    /* A CUTOVER OFFICER: the person a council actually gives this to. They hold
     * finance.view so they can see the wizard and migration.run so they can load
     * files, and NOTHING else — no admin.users, no admin.config. Every attack in
     * section 1 is run as this person. */
    const cutRole = (await api('POST', '/api/roles',
      { name: 'Offsec Cutover Officer', permissions: ['finance.view', 'migration.run'] }, adminTok)).body?.id;
    await api('POST', '/api/users',
      { username: 'offsec.cutover', password: 'cutover12345', displayName: 'Casey Cutover', roleId: cutRole, mustChangePassword: false }, adminTok);
    const cutTok = (await api('POST', '/api/auth/login', { username: 'offsec.cutover', password: 'cutover12345' })).body?.token;
    ok('A cutover officer (finance.view + migration.run only) can sign in', !!cutTok);
    ok('…and is genuinely low-privileged: they cannot open Administration → Users',
      (await api('GET', '/api/users', null, cutTok)).status === 403);
    ok('…and cannot create an account the ordinary way',
      (await api('POST', '/api/users', { username: 'x', password: 'y' }, cutTok)).status === 403);

    // A FINANCE READER: the wizard's landing page is theirs, the files are not.
    const finRole = (await api('POST', '/api/roles', { name: 'Offsec Finance Reader', permissions: ['finance.view'] }, adminTok)).body?.id;
    await api('POST', '/api/users',
      { username: 'offsec.finance', password: 'finance12345', displayName: 'Fran Finance', roleId: finRole, mustChangePassword: false }, adminTok);
    const finTok = (await api('POST', '/api/auth/login', { username: 'offsec.finance', password: 'finance12345' })).body?.token;
    ok('A finance reader (finance.view only) can sign in', !!finTok);

    // =======================================================================
    section('1. A cutover officer cannot mint an administrator');
    // The attack in full. Every route that could run, resume, revert, read or
    // collect from a staff sign-in load must refuse this person — because the
    // permission they are missing, admin.users, is the one that creating a
    // single account by hand has always needed, and a file is not a loophole.
    const EVIL = [
      'Username,Email,Display Name,Role',
      'offsec.pwned,pwned@example.invalid,Pwned Admin,System Administrator',
      'gloria,attacker@example.invalid,Gloria Jean,System Administrator',
    ].join('\n');

    const attack = await loadFile(cutTok, 'logins', EVIL);
    ok('Opening a Staff Sign-ins batch is REFUSED without admin.users — this loader writes accounts and roles, not a register',
      attack.open.status === 403, `status ${attack.open.status}`);
    ok('…and the refusal names the permission, so an officer knows what to ask for',
      /admin\.users/.test(attack.open.text), attack.open.text.slice(0, 160));
    ok('The row path is the same loader, so it refuses the same person',
      (await api('POST', '/api/migration/load/logins', { rows: [{ username: 'offsec.pwned2', email: 'x@example.invalid', roleCode: 'System Administrator' }] }, cutTok)).status === 403);
    ok('…and a DRY RUN is refused too — a preview of an account load still reads the file',
      (await api('POST', '/api/migration/batches', { entity: 'logins', mode: 'preview' }, cutTok)).status === 403);

    const pwned = await tdb.query(`SELECT 1 FROM platform.app_user WHERE username='offsec.pwned'`);
    ok('NO administrator account was created', pwned.rowCount === 0);
    const gloria = (await tdb.query(`SELECT email::text AS e FROM platform.app_user WHERE username='gloria'`)).rows[0];
    ok('…and the real administrator’s email address is untouched — it is who can recover that account',
      !/example\.invalid/.test(gloria.e), gloria.e);

    // A register loader is NOT affected: the fix must gate the account loader,
    // not break the cutover.
    const suburbs = await loadFile(cutTok, 'suburbs',
      ['Suburb Name,Postcode,State', 'Offsec Vale,2350,NSW', 'Offsec Downs,2351,NSW'].join('\n'));
    ok('A cutover officer can still load an ordinary register (suburbs) — the fix gates one loader, not the wizard',
      suburbs.final?.status === 'completed' && suburbs.final.inserted === 2,
      JSON.stringify(suburbs.final?.status));

    // =======================================================================
    section('2. An administrator can still load staff sign-ins, and the passwords are shown once');
    const real = await loadFile(adminTok, 'logins',
      ['Username,Email,Display Name,Role', 'offsec.newstarter,new@example.invalid,New Starter,Read Only'].join('\n'));
    ok('An administrator CAN run the Staff Sign-ins loader', real.final?.status === 'completed', JSON.stringify(real.open.body));
    ok('…and it created the account', (await tdb.query(`SELECT 1 FROM platform.app_user WHERE username='offsec.newstarter'`)).rowCount === 1);
    ok('…which must choose its own password before it can reach anything',
      (await tdb.query(`SELECT must_change_password AS m FROM platform.app_user WHERE username='offsec.newstarter'`)).rows[0].m === true);

    const first = await api('POST', `/api/migration/batches/${real.batchId}/credentials`, {}, adminTok);
    ok('The one-time password list can be collected once', first.body?.available === true && first.body.items.length === 1);
    const issued = first.body?.items?.[0]?.temporaryPassword;
    ok('…and it is a real password that signs the new account in',
      !!issued && (await api('POST', '/api/auth/login', { username: 'offsec.newstarter', password: issued })).status < 300);
    const second = await api('POST', `/api/migration/batches/${real.batchId}/credentials`, {}, adminTok);
    ok('Reading it DELETES it — a second read returns nothing, so a list left on a screen cannot be collected again',
      second.body?.available === false && second.body.items.length === 0);

    // Where it must not be. A migration ledger's value is that it is still there
    // in six months; that is exactly the wrong property for a password list.
    const leak = await tdb.query(
      `SELECT (SELECT count(*) FROM imports.import_credential)::int AS still_stored,
              (SELECT count(*) FROM imports.import_batch WHERE summary::text LIKE $1)::int AS in_summary,
              (SELECT count(*) FROM imports.import_row WHERE raw::text LIKE $1 OR mapped::text LIKE $1)::int AS in_rows,
              (SELECT count(*) FROM audit.audit_log WHERE new_data::text LIKE $1 OR old_data::text LIKE $1)::int AS in_audit`,
      [`%${issued}%`]);
    const l = leak.rows[0];
    ok('The one-time password is not in the migration ledger', Number(l.still_stored) === 0);
    ok('…not in the batch summary an operator can reopen next year', Number(l.in_summary) === 0);
    ok('…not in the per-row record that keeps the raw file', Number(l.in_rows) === 0);
    ok('…and not in the audit log, which is the one table designed to be kept', Number(l.in_audit) === 0);

    // But the ACT is audited, which is the other half: "who created this
    // administrator account?" has to have an answer.
    const audited = await tdb.query(
      `SELECT count(*)::int AS n FROM audit.audit_log
        WHERE entity_table='app_user' AND action='insert' AND new_data->>'username'='offsec.newstarter'`);
    ok('Creating an account through a migration IS audited — "who created this account?" has an answer',
      Number(audited.rows[0].n) === 1);

    // Expiry has to be real, not a column. An uncollected list used to sit in the
    // table for ever because the only thing that cleared expired rows was
    // somebody calling the endpoint — which nobody does for a load that failed.
    const stale = await loadFile(adminTok, 'logins',
      ['Username,Email,Display Name,Role', 'offsec.uncollected,unc@example.invalid,Uncollected,Read Only'].join('\n'));
    await tdb.query(`UPDATE imports.import_credential SET expires_at = now() - interval '1 hour' WHERE batch_id=$1`, [stale.batchId]);
    ok('An uncollected password list exists until it expires',
      Number((await tdb.query(`SELECT count(*)::int n FROM imports.import_credential WHERE batch_id=$1`, [stale.batchId])).rows[0].n) === 1);
    let swept = false;
    for (let i = 0; i < 12 && !swept; i++) {
      await sleep(1000);
      swept = Number((await tdb.query(`SELECT count(*)::int n FROM imports.import_credential WHERE batch_id=$1`, [stale.batchId])).rows[0].n) === 0;
    }
    ok('…and the housekeeping sweep deletes it once it has, whether or not anybody ever collected it — otherwise plaintext passwords live in every backup taken afterwards',
      swept);
    ok('…and collecting an expired list returns nothing rather than the passwords',
      (await api('POST', `/api/migration/batches/${stale.batchId}/credentials`, {}, adminTok)).body?.available === false);

    // =======================================================================
    section('3. A migration batch is not a finance report');
    // batches/:id/rows returns the RAW FILE. On a customer or employee load that
    // is names, addresses, dates of birth and salaries; on this one it is
    // usernames, email addresses and roles. It was reachable at finance.view
    // because the controller carries @PermModule('finance').
    for (const [label, p] of [
      ['the list of loads', '/api/migration/batches'],
      ['a load’s progress', `/api/migration/batches/${real.batchId}`],
      ['a load’s RAW FILE ROWS', `/api/migration/batches/${real.batchId}/rows`],
    ]) {
      ok(`A finance reader cannot read ${label}`,
        (await api('GET', p, null, finTok)).status === 403);
    }
    ok('A finance reader can still see the wizard’s landing page (counts and reconciliations, not files)',
      (await api('GET', '/api/migration/status', null, finTok)).status === 200);
    ok('…and the dataset catalogue and templates, which contain no council data',
      (await api('GET', '/api/migration/plan', null, finTok)).status === 200
      && (await api('GET', '/api/migration/template/customer', null, finTok)).status === 200);
    // And the loader gate applies to the READS as well, not only the writes: the
    // raw rows of an account file are a list of who works here and what they may do.
    ok('A cutover officer cannot read the raw rows of a staff sign-in load either',
      (await api('GET', `/api/migration/batches/${real.batchId}/rows`, null, cutTok)).status === 403);
    ok('…nor collect its one-time passwords',
      (await api('POST', `/api/migration/batches/${real.batchId}/credentials`, {}, cutTok)).status === 403);
    ok('…nor revert it, which would DELETE the accounts it created',
      (await api('POST', `/api/migration/batches/${real.batchId}/revert`, {}, cutTok)).status === 403);
    ok('…but can read their OWN register load, because that is their job',
      (await api('GET', `/api/migration/batches/${suburbs.batchId}/rows`, null, cutTok)).status === 200);

    // =======================================================================
    section('4. The triggers a bulk load must never be able to switch off');
    /* The loaders' fast path sets `session_replication_role = replica`, which
     * silences every ORIGIN trigger in the database — not only the property ones
     * migration 0198 reasoned about. Assert the CATALOGUE rather than today's
     * behaviour: today the account loader happens not to take that path, and
     * "happens not to" is not a security property. A fast path added to it
     * tomorrow must not be able to produce accounts, roles or role grants with
     * no audit row, or a confidential report whose resolution stays public. */
    const always = await tdb.query(
      `SELECT c.relnamespace::regnamespace::text || '.' || c.relname AS tbl, t.tgname, t.tgenabled
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal`);
    const enabledFor = (tbl, name) => always.rows.find((r) => r.tbl === tbl && r.tgname === name)?.tgenabled;
    for (const [tbl, trg, why] of [
      ['platform.app_user', 'trg_audit_app_user_ins_del', 'who created or deleted a sign-in account'],
      ['platform.app_user', 'trg_audit_app_user_upd', 'who changed an account’s email, role or active flag'],
      ['platform.app_role', 'trg_audit_app_role', 'who changed what a role may do'],
      ['platform.role_permission', 'trg_audit_role_permission', 'who granted a permission'],
      ['platform.user_role', 'trg_audit_user_role', 'who put a person in a role'],
      ['platform.council', 'trg_audit_council_upd', 'who changed the council’s identity'],
      ['property.gov_report', 'trg_gov_report_conf_cascade', 'a report becoming confidential UNPUBLISHES its resolution'],
      ['property.agenda_item', 'trg_gov_item_conf_cascade', 'the same cascade from the agenda item down'],
      ['property.public_holiday', 'trg_public_holiday_latch', '"a person decided this" beating "a rule computed it"'],
    ]) {
      ok(`${tbl}.${trg} fires even under a bulk load — it records ${why}`,
        enabledFor(tbl, trg) === 'A', `tgenabled=${enabledFor(tbl, trg)}`);
    }
    // The flag that turns the property→assessment auto-create off is transaction
    // scoped by construction. Prove it does not survive one: a load that left it
    // set would stop every later property getting its assessment.
    ok('app.bulk_load is not set on a fresh connection — it is transaction-scoped and no request can leave it on',
      (await tdb.query(`SELECT COALESCE(current_setting('app.bulk_load', true),'') AS v`)).rows[0].v === '');

    // =======================================================================
    section('5. The holiday sync cannot be pointed inside the network');
    /* A fake internal service, and a public-looking redirector that bounces to
     * it. Both must be untouched at the end of this section: the first proves
     * the address check, the second proves it is applied to EVERY HOP rather
     * than only the one the officer typed. */
    let victimHits = 0;
    victim = http.createServer((_rq, rs) => { victimHits++; rs.end('Date,Holiday Name,Jurisdiction\n20270701,Leaked,nsw\n'); });
    await new Promise((r) => victim.listen(VICTIM_PORT, '127.0.0.1', r));
    redirector = http.createServer((_rq, rs) => { rs.writeHead(302, { Location: `http://127.0.0.1:${VICTIM_PORT}/metadata` }); rs.end(); });
    await new Promise((r) => redirector.listen(REDIRECT_PORT, '127.0.0.1', r));

    for (const [url, why] of [
      [`http://127.0.0.1:${VICTIM_PORT}/`, 'loopback — whatever else is running on this box'],
      ['http://169.254.169.254/latest/meta-data/', 'the cloud metadata endpoint, which hands out the instance’s credentials'],
      [`http://localhost:${VICTIM_PORT}/`, 'the same thing spelled as a name'],
      ['http://10.0.0.1/holidays.csv', 'a private range — an internal admin console'],
      ['http://192.168.1.1/holidays.csv', 'the router'],
      ['http://[::1]/holidays.csv', 'loopback over IPv6'],
      ['file:///etc/passwd', 'not a web address at all'],
      ['http://user:pass@example.com/x.csv', 'credentials embedded in the address'],
      [`http://127.0.0.1:${REDIRECT_PORT}/bounce`, 'a first hop that bounces into the private network'],
    ]) {
      const saved = await api('POST', '/api/public-holidays/sync/settings', { syncEnabled: true, sourceUrl: url }, adminTok);
      ok(`Saving the holiday source refuses ${url} — ${why}`, saved.status === 400, `status ${saved.status}`);
    }
    // Belt and braces: even if a bad address reached the column, the RUN refuses
    // it too. Written straight into the settings blob, past the API.
    await tdb.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{publicHolidays}', $1::jsonb, true)`,
      [JSON.stringify({ syncEnabled: true, sourceUrl: `http://127.0.0.1:${REDIRECT_PORT}/bounce` })]);
    const ran = await api('POST', '/api/public-holidays/sync/run', {}, adminTok);
    ok('A bad address written straight into the settings is still refused when the sync RUNS — the check is not only on the screen',
      ran.body?.ok === false && /local network/i.test(String(ran.body?.reason)), JSON.stringify(ran.body).slice(0, 200));
    ok('The fake internal service was never reached, by any of those attempts', victimHits === 0, `${victimHits} hits`);
    ok('…and nothing was written to the register from it',
      Number((await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE name='Leaked'`)).rows[0].n) === 0);
    ok('Failing to reach the source changes nothing — the computed holidays are the answer without it',
      Number((await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE source='computed'`)).rows[0].n) > 0);

    // =======================================================================
    section('6. An imported holiday cannot quietly cost a council 2.5x');
    const jur = (await tdb.query(`SELECT property.council_state_code() AS j`)).rows[0].j;
    // (a) The statute wins. A CSV row on a date the rules already produce is
    //     ignored — a file must never be able to argue with the Act.
    const clash = await api('POST', '/api/public-holidays/sync/import', {
      csv: ['Date,Holiday Name,Jurisdiction', `20271225,Christmas Day RENAMED,${jur}`, `20270101,New Year RENAMED,${jur}`].join('\n'),
    }, adminTok);
    ok('A CSV cannot overwrite or duplicate a statutory day — those rows are ignored',
      clash.body?.created === 0 && clash.body?.ignored === 2, JSON.stringify(clash.body));
    ok('…and Christmas Day is still the computed one',
      (await tdb.query(`SELECT source FROM property.public_holiday WHERE jurisdiction=$1 AND holiday_date='2027-12-25'`, [jur]))
        .rows.every((r) => r.source === 'computed'));

    // (b) A district show day arrives switched OFF, named, with its region.
    const regional = await api('POST', '/api/public-holidays/sync/import', {
      csv: ['Date,Holiday Name,Jurisdiction,Information',
        `20270705,Offsec Show Day,${jur},Observed in the Offsec region only`].join('\n'),
    }, adminTok);
    ok('A regional show day imports', regional.body?.created === 1, JSON.stringify(regional.body));
    const showDay = (await tdb.query(`SELECT holiday_kind AS k, is_observed AS o FROM property.public_holiday WHERE holiday_date='2027-07-05'`)).rows[0];
    ok('…switched OFF, so an officer decides whether this council observes it before it can reach a pay run',
      showDay.k === 'regional' && showDay.o === false, JSON.stringify(showDay));

    // (c) THE BUG. Rule 4 reads the dataset's OPTIONAL "Information" column. A
    //     file without it cannot tell a statewide proclamation from a district
    //     show day — and this dataset's header has changed shape before. Every
    //     row from such a file must land switched off.
    const noInfo = await api('POST', '/api/public-holidays/sync/import', {
      csv: ['Date,Holiday Name,Jurisdiction',
        `20270706,Offsec Unknown Scope Day,${jur}`,
        `20270707,Offsec Another Unknown Day,${jur}`].join('\n'),
    }, adminTok);
    ok('A file with no "Information" column still imports', noInfo.body?.created === 2, JSON.stringify(noInfo.body));
    const unknown = await tdb.query(
      `SELECT is_observed AS o, note FROM property.public_holiday WHERE holiday_date IN ('2027-07-06','2027-07-07')`);
    ok('…but EVERY row from it lands switched OFF, because the file could not say whether these days are statewide — the wrong guess is double time and a half for a show nobody had',
      unknown.rows.length === 2 && unknown.rows.every((r) => r.o === false));
    ok('…and each row says why, so an officer can act on it rather than wonder',
      unknown.rows.every((r) => /Information/.test(String(r.note))));

    // (d) The legitimate case still works: a proclaimed statewide day from a
    //     proper file is observed. A safety rule that refuses everything is not
    //     a safety rule, it is an outage.
    const proclaimed = await api('POST', '/api/public-holidays/sync/import', {
      csv: ['Date,Holiday Name,Jurisdiction,Information',
        `20270708,Offsec Day of Mourning,${jur},A one-off proclamation for the whole state`].join('\n'),
    }, adminTok);
    ok('A proclaimed STATEWIDE day from a proper file is imported and observed', proclaimed.body?.created === 1);
    ok('…and is paid, which is the whole point of importing it',
      (await tdb.query(`SELECT is_observed AS o, holiday_kind AS k FROM property.public_holiday WHERE holiday_date='2027-07-08'`)).rows[0].o === true);

    // (e) The register decides what a pay run costs, so who may change it is not
    //     a wide permission.
    ok('A cutover officer cannot import holidays',
      (await api('POST', '/api/public-holidays/sync/import', { csv: 'Date,Holiday Name,Jurisdiction\n20270709,X,NSW' }, cutTok)).status === 403);
    ok('…nor change where the sync fetches from',
      (await api('POST', '/api/public-holidays/sync/settings', { syncEnabled: true, sourceUrl: 'https://example.com/x.csv' }, cutTok)).status === 403);
    ok('…nor even READ the register, because what it says is what a pay run costs',
      (await api('GET', '/api/public-holidays', null, cutTok)).status === 403);

    // =======================================================================
    section('7. A migration route answers a hostile id, it does not fall over');
    // A 500 is a defect twice: it tells a prober which routes reach the database,
    // and it makes an ordinary typo look like the server crashing.
    const BAD_IDS = ['not-a-uuid', "' OR 1=1--", '../../etc/passwd', '00000000-0000-0000-0000-00000000000'];
    let fives = [];
    for (const bad of BAD_IDS) {
      const id = encodeURIComponent(bad);
      for (const [m, p, b] of [
        ['GET', `/api/migration/batches/${id}`, null],
        ['GET', `/api/migration/batches/${id}/rows`, null],
        ['POST', `/api/migration/batches/${id}/chunk`, { seq: 0, content: 'a' }],
        ['POST', `/api/migration/batches/${id}/start`, {}],
        ['POST', `/api/migration/batches/${id}/resume`, {}],
        ['POST', `/api/migration/batches/${id}/revert`, {}],
        ['POST', `/api/migration/batches/${id}/credentials`, {}],
      ]) {
        const r = await api(m, p, b, adminTok);
        if (r.status >= 500) fives.push(`${m} ${p} → ${r.status}`);
      }
    }
    ok('No migration route answers a malformed batch id with a server error',
      fives.length === 0, fives.slice(0, 6).join(' | '));

    const chunkBatch = (await api('POST', '/api/migration/batches', { entity: 'suburbs', mode: 'preview' }, adminTok)).body.batchId;
    for (const [seq, why] of [
      [-1, 'negative'],
      [1.5, 'fractional'],
      ['abc', 'not a number'],
      [1e18, 'past what the column can hold — this used to be a raw "integer out of range"'],
      [Number.MAX_SAFE_INTEGER, 'the same, from the other direction'],
    ]) {
      ok(`An upload slice numbered ${JSON.stringify(seq)} is refused (${why})`,
        (await api('POST', `/api/migration/batches/${chunkBatch}/chunk`, { seq, content: 'x' }, adminTok)).status === 400);
    }
    ok('A slice with NO sequence number is refused rather than silently overwriting slice 0',
      (await api('POST', `/api/migration/batches/${chunkBatch}/chunk`, { content: 'x' }, adminTok)).status === 400);

    // Abandoned uploads. A batch that was opened, uploaded to and never started
    // kept every byte for ever, and the ceiling on one of those is half a
    // gigabyte. Backdate it and let the sweep find it.
    await api('POST', `/api/migration/batches/${chunkBatch}/chunk`, { seq: 0, content: 'Suburb Name,Postcode,State\nGhost,2350,NSW' }, adminTok);
    const fresh = (await api('POST', '/api/migration/batches', { entity: 'suburbs', mode: 'preview' }, adminTok)).body.batchId;
    await api('POST', `/api/migration/batches/${fresh}/chunk`, { seq: 0, content: 'Suburb Name,Postcode,State\nStill going,2350,NSW' }, adminTok);
    await tdb.query(`UPDATE imports.import_batch SET received_at = now() - interval '30 days', heartbeat_at = NULL WHERE id=$1`, [chunkBatch]);
    let gone = false;
    for (let i = 0; i < 12 && !gone; i++) {
      await sleep(1000);
      gone = Number((await tdb.query(`SELECT count(*)::int n FROM imports.import_chunk WHERE batch_id=$1`, [chunkBatch])).rows[0].n) === 0;
    }
    ok('The raw bytes of an upload nobody ever started are swept — otherwise a half-gigabyte false start lives in the database for ever',
      gone);
    ok('…and an upload still in progress is left alone',
      Number((await tdb.query(`SELECT count(*)::int n FROM imports.import_chunk WHERE batch_id=$1`, [fresh])).rows[0].n) === 1);

    /* The sweep deleted the bytes and said nothing on the BATCH, which stayed in
     * 'uploading' — not one of TERMINAL_BATCH_STATUSES. So every caller went on
     * believing the upload was still running: the migration wizard reads exactly
     * that list to decide what is "still running", and kept offering to reattach
     * to a load whose file it had already deleted, for ever, with one more piling
     * up every time somebody closed the browser mid-upload. An upload we have
     * just made unresumable has to SAY that it is over. */
    let closed = null;
    for (let i = 0; i < 12 && !closed; i++) {
      const row = (await tdb.query(`SELECT status, stage, error_message, processed_at FROM imports.import_batch WHERE id=$1`, [chunkBatch])).rows[0];
      if (row && row.status !== 'uploading') closed = row; else await sleep(1000);
    }
    ok('A swept abandoned upload is CLOSED, not left reported as still running',
      closed?.status === 'cancelled', `status ${closed?.status} stage ${closed?.stage}`);
    ok('…with a reason a person can read, and a finish time',
      /abandoned/i.test(closed?.error_message || '') && /upload the file again/i.test(closed?.error_message || '') && !!closed?.processed_at,
      JSON.stringify(closed?.error_message || null));
    // And through the endpoint the wizard actually polls: `finished` is computed
    // on the server from TERMINAL_BATCH_STATUSES, and `terminalStatuses` is that
    // same list sent back with it, so this is the exact question the screen asks.
    const sweptProgress = (await api('GET', `/api/migration/batches/${chunkBatch}`, null, adminTok)).body;
    ok('…so the wizard is told the load has finished and stops offering a reattach',
      sweptProgress?.finished === true && sweptProgress?.running === false
      && Array.isArray(sweptProgress?.terminalStatuses) && sweptProgress.terminalStatuses.includes(String(sweptProgress.status)),
      `finished ${sweptProgress?.finished} running ${sweptProgress?.running} status ${sweptProgress?.status}`);
    const stillLive = (await api('GET', `/api/migration/batches/${fresh}`, null, adminTok)).body;
    ok('…while the upload still in progress is still offered', stillLive?.finished === false && stillLive?.running === true,
      `finished ${stillLive?.finished}`);

    // =======================================================================
    section('8. Revert deletes what the batch created — once, and only that');
    const before = Number((await tdb.query(`SELECT count(*)::int n FROM property.suburb`)).rows[0].n);
    const revertable = await loadFile(adminTok, 'suburbs',
      ['Suburb Name,Postcode,State', ...Array.from({ length: 40 }, (_, i) => `Offsec Revert ${i},2${360 + i},NSW`)].join('\n'));
    ok('A register load of forty rows completes', revertable.final?.inserted === 40, JSON.stringify(revertable.final?.status));
    const loaded = Number((await tdb.query(`SELECT count(*)::int n FROM property.suburb`)).rows[0].n);
    ok('…and the register grew by exactly forty', loaded === before + 40, `${before} → ${loaded}`);

    // Six operators press Undo at the same moment. Exactly one may do the work:
    // this is a DELETE, and two of them walking the same artifact list is how a
    // revert half-happens.
    const races = await Promise.all(Array.from({ length: 6 }, () =>
      api('POST', `/api/migration/batches/${revertable.batchId}/revert`, {}, adminTok)));
    const winners = races.filter((r) => r.status < 300);
    ok('Six simultaneous reverts: exactly ONE does the work', winners.length === 1,
      races.map((r) => r.status).join(','));
    ok('…and every other one is told the batch is already being reverted, rather than racing it',
      races.filter((r) => r.status === 409).length === 5);
    ok('…the reverted load removed exactly the forty rows it created, and nothing else',
      Number((await tdb.query(`SELECT count(*)::int n FROM property.suburb`)).rows[0].n) === before);
    ok('…and the two suburbs the CUTOVER OFFICER loaded earlier are untouched — a revert is scoped to its own batch',
      Number((await tdb.query(`SELECT count(*)::int n FROM property.suburb WHERE name LIKE 'Offsec %ale' OR name='Offsec Downs'`)).rows[0].n) > 0);
    ok('A batch that has been reverted cannot be reverted again',
      (await api('POST', `/api/migration/batches/${revertable.batchId}/revert`, {}, adminTok)).status === 409);

    // =======================================================================
    section('9. The council logo is decided by its bytes, not by what was claimed');
    /* This image is served INLINE from the API's own origin to a page with NO
     * SESSION — the staff and resident sign-in screens. "The client said it was
     * a PNG" is an attacker's sentence about an attacker's file. */
    const upload = (buf, name = 'logo.png') => api('POST', '/api/config/council-brand/logo',
      { dataBase64: buf.toString('base64'), fileName: name, contentType: 'image/png' }, adminTok);
    for (const [label, bytes] of [
      ['a plain SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['an SVG behind an XML declaration', Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
      ['an HTML page renamed .png', Buffer.from('<!doctype html><html><script>alert(1)</script></html>')],
      ['a PDF', Buffer.from('%PDF-1.7\n1 0 obj\n')],
      ['a ZIP', Buffer.from('PKrest of an archive')],
    ]) {
      ok(`${label} is refused as a council logo — it is not a picture, whatever the upload claimed`,
        (await upload(bytes)).status === 400);
    }
    ok('…and a council holding an SVG is told what to do about it, not left wondering',
      /PNG/.test((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).text));

    // The polyglot: real GIF bytes with a script after them. It is a picture by
    // magic number, so it is accepted — and it must be SERVED in a way that
    // makes the tail inert.
    const polyglot = Buffer.concat([
      Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0]),
      Buffer.from('<script>alert(document.domain)</script>'),
    ]);
    const up = await upload(polyglot, '../../evil.svg');
    ok('A file whose leading bytes really are a GIF is accepted', up.status < 300, up.text.slice(0, 120));
    ok('…and stored as image/gif — the type is OURS, read from the magic number, never echoed from the uploader',
      up.body?.contentType === 'image/gif', JSON.stringify(up.body?.contentType));
    ok('…with the path separators stripped out of the file name it claimed',
      !/[\\/]/.test(String(up.body?.fileName)), String(up.body?.fileName));
    const served = await api('GET', '/api/brand/logo', null, null);
    ok('The logo is served to an anonymous caller — a sign-in screen has no session and an <img> carries no token',
      served.status === 200);
    ok('…as image/gif and never as text/html, so the script after the GIF header is inert',
      served.headers['content-type'] === 'image/gif');
    ok('…with nosniff, so the browser may not have a different opinion about the type',
      served.headers['x-content-type-options'] === 'nosniff');
    ok('…and a sandbox CSP, so anything active in it would still have nowhere to run',
      /sandbox/.test(String(served.headers['content-security-policy'])));

    // The public brand document is deliberately thin.
    const brand = await api('GET', '/api/brand', null, null);
    ok('The public brand document answers an anonymous caller', brand.status === 200 && !!brand.body?.colour);
    ok('…and carries a colour, a name and a logo reference — no settings blob, nothing about email or payments',
      !/smtp|password|apiKey|secret|bpay|clientSecret/i.test(brand.text), brand.text.slice(0, 200));

    // An unauthenticated route that is not rate limited is a free loop.
    let limited = false;
    for (let i = 0; i < 400 && !limited; i++) limited = (await api('GET', '/api/brand', null, null)).status === 429;
    ok('The public brand route is rate limited — an open route without one is a free loop for anybody on the internet', limited);

    // =======================================================================
    section('10. The tenant key refuses to be changed once anything is bound to it');
    /* platform.council.code is the AAD for every stored secret, the header every
     * client sends, and the signature inside every RSVP link already emailed. A
     * rename would make each of those permanently unreadable, so the gate must
     * fail CLOSED — including when it cannot tell. */
    const status = await api('GET', '/api/config/council-code', null, adminTok);
    ok('The council code screen says what the code is bound into', status.status === 200 && (status.body.boundTo || []).length > 0);
    ok('…and refuses to call a council with real data in it "settable"', status.body.settable === false);
    ok('Changing it without naming the CURRENT code is refused — this is an identity, not a field',
      (await api('PATCH', '/api/config/council-code', { code: 'OFFSEC' }, adminTok)).status === 400);
    ok('…and naming it correctly is still refused while data is bound to it',
      (await api('PATCH', '/api/config/council-code', { code: 'OFFSEC', confirm: 'DEMO' }, adminTok)).status === 409);
    ok('…and a code carrying connection-string or SQL metacharacters never gets that far',
      (await api('PATCH', '/api/config/council-code', { code: 'DEMO?host=evil', confirm: 'DEMO' }, adminTok)).status === 400);
    ok('The code is unchanged', (await tdb.query(`SELECT code::text AS c FROM platform.council`)).rows[0].c === 'DEMO');
    ok('A cutover officer cannot touch the tenant key at all',
      (await api('PATCH', '/api/config/council-code', { code: 'OFFSEC', confirm: 'DEMO' }, cutTok)).status === 403);
    ok('…nor replace the council’s logo',
      (await api('POST', '/api/config/council-brand/logo', { dataBase64: polyglot.toString('base64') }, cutTok)).status === 403);

    // =======================================================================
    section('11. Confidential council business, attacked from three sides');
    /* The governance module's confidential split is enforced in SQL views, which
     * is the right place — a confidential item is not filtered out of a public
     * response, it is not in what the response is built from. This section
     * attacks it anyway, from outside, from a resident session, and from a staff
     * account that holds every governance permission EXCEPT the confidential one. */
    const conf = (await tdb.query(
      `SELECT r.id::text AS id, r.title FROM property.gov_report r WHERE r.is_confidential LIMIT 1`)).rows[0];
    ok('The sample data contains a confidential report to attack', !!conf);
    const confItem = (await tdb.query(
      `SELECT i.id::text AS id, i.meeting_id::text AS mid, i.title FROM property.agenda_item i WHERE i.is_confidential LIMIT 1`)).rows[0];
    const confRes = (await tdb.query(
      `SELECT r.id::text AS id FROM property.gov_resolution r JOIN property.agenda_item i ON i.id=r.agenda_item_id WHERE i.is_confidential LIMIT 1`)).rows[0];
    const publishedMeeting = (await tdb.query(
      `SELECT id::text AS id FROM property.gov_meeting WHERE minutes_published_at IS NOT NULL LIMIT 1`)).rows[0];

    // A governance officer with every permission except governance.confidential.
    const govRole = (await api('POST', '/api/roles', {
      name: 'Offsec Meeting Clerk',
      permissions: ['governance.view', 'governance.edit', 'governance.meeting', 'governance.publish', 'governance.review'],
    }, adminTok)).body?.id;
    await api('POST', '/api/users',
      { username: 'offsec.clerk', password: 'clerk12345', displayName: 'Clara Clerk', roleId: govRole, mustChangePassword: false }, adminTok);
    const clerkTok = (await api('POST', '/api/auth/login', { username: 'offsec.clerk', password: 'clerk12345' })).body?.token;
    ok('A meeting clerk holding every governance permission EXCEPT governance.confidential can sign in', !!clerkTok);
    ok('…and can do their job: the meeting list is theirs',
      (await api('GET', '/api/governance/meetings', null, clerkTok)).status === 200);

    for (const [label, p] of [
      ['the report itself', `/api/governance/reports/${conf.id}`],
      ['its version history', `/api/governance/reports/${conf.id}/versions`],
      ['a diff between two of its versions', `/api/governance/reports/${conf.id}/diff?from=1&to=2`],
      ['the threaded comments on it', `/api/governance/reports/${conf.id}/comments`],
    ]) {
      const r = await api('GET', p, null, clerkTok);
      ok(`A clerk without governance.confidential cannot open ${label}`, r.status === 403, `status ${r.status}`);
    }
    for (const variant of ['business-paper', 'agenda-print', 'minutes-print']) {
      ok(`…nor the confidential ${variant.replace('-', ' ')}`,
        (await api('GET', `/api/governance/meetings/${confItem.mid}/${variant}?variant=confidential`, null, clerkTok)).status === 403);
    }
    // The PUBLIC variant is what they may have, and it must not carry the item.
    const publicPaper = await api('GET', `/api/governance/meetings/${confItem.mid}/business-paper`, null, clerkTok);
    ok('…and the public business paper they CAN read does not carry the confidential item’s content',
      publicPaper.status === 200 && !publicPaper.text.includes(conf.title), conf.title);

    // A resident session. The resident portal and the governance module share a
    // prefix; they do not share a boundary.
    const reg = await api('POST', '/api/portal/register',
      { email: 'probe.one@example.com', password: 'Wattle-Gorge-74', firstName: 'Pat', lastName: 'Probe' });
    const resTok = reg.body?.token;
    ok('A resident can register and sign in', !!resTok, `${reg.status} ${reg.text.slice(0, 160)}`);
    for (const p of [
      '/api/governance/reports', `/api/governance/reports/${conf.id}`,
      '/api/governance/meetings', `/api/governance/meetings/${confItem.mid}/business-paper`,
      '/api/governance/councillors', '/api/governance/interest-register',
    ]) {
      const r = await api('GET', p, null, resTok);
      ok(`A resident session is refused by ${p.split('?')[0]}`, r.status === 401 || r.status === 403, `status ${r.status}`);
    }

    // Unauthenticated, against the published record. These read views that
    // re-derive confidentiality from the resolution AND its item AND its report.
    const pubMeetings = await api('GET', '/api/portal/meetings', null, null);
    const pubDecisions = await api('GET', '/api/portal/decisions', null, null);
    ok('The published meeting calendar is open to anybody, as an agenda under the Act must be', pubMeetings.status === 200);
    ok('…and carries nothing of the confidential item', !pubMeetings.text.includes(conf.title));
    ok('The public decision register is open, and carries nothing of it either',
      pubDecisions.status === 200 && !pubDecisions.text.includes(conf.title));
    ok('A confidential resolution cannot be fetched from the public register by its id, obtained elsewhere',
      (await api('GET', `/api/portal/decisions/${confRes.id}`, null, null)).status === 404);
    const unpublished = (await tdb.query(
      `SELECT id::text AS id FROM property.gov_meeting WHERE agenda_published_at IS NULL LIMIT 1`)).rows[0];
    ok('…and neither can a meeting whose agenda has not been published, by its id',
      !unpublished || [404, 403].includes((await api('GET', `/api/portal/meetings/${unpublished.id}`, null, null)).status));

    /* The publication record is the MECHANISM, not a flag on a screen. Two
     * separate conditions, and the public view needs both: the minutes have to
     * have been published, and each item's wording has to have been published as
     * a separate act. Prove each one on its own by removing it — a view that
     * needed only the first would put an unpublished amendment in front of the
     * public the moment the minutes went out. */
    await tdb.query(
      `UPDATE property.gov_minute_item SET published_body = 'Offsec published wording', published_body_at = now()
        WHERE minutes_id IN (SELECT id FROM property.gov_minutes WHERE meeting_id=$1) AND is_confidential = false`,
      [publishedMeeting.id]);
    const publicBefore = Number((await tdb.query(
      `SELECT count(*)::int n FROM property.v_public_minute_item WHERE meeting_id=$1`, [publishedMeeting.id])).rows[0].n);
    ok('Wording that has been published on published minutes is in the public view', publicBefore > 0);
    await tdb.query(`UPDATE property.gov_minutes SET published_at = NULL WHERE meeting_id=$1`, [publishedMeeting.id]);
    ok('Remove the minutes’ publication record and the public view is empty — the public can never see wording with no publication behind it',
      Number((await tdb.query(
        `SELECT count(*)::int n FROM property.v_public_minute_item WHERE meeting_id=$1`, [publishedMeeting.id])).rows[0].n) === 0);
    await tdb.query(`UPDATE property.gov_minutes SET published_at = now() WHERE meeting_id=$1`, [publishedMeeting.id]);
    await tdb.query(
      `UPDATE property.gov_minute_item SET published_body = NULL
        WHERE minutes_id IN (SELECT id FROM property.gov_minutes WHERE meeting_id=$1)`, [publishedMeeting.id]);
    ok('…and published minutes whose ITEM wording was never published show nothing either — publishing the minutes is not the same act as publishing an amended resolution',
      Number((await tdb.query(
        `SELECT count(*)::int n FROM property.v_public_minute_item WHERE meeting_id=$1`, [publishedMeeting.id])).rows[0].n) === 0);

    // Confidentiality is a cascade, not a checkbox: making a report confidential
    // has to take its resolution back out of the public register.
    const openRes = (await tdb.query(
      `SELECT res.id::text AS id, ai.report_id::text AS rid FROM property.gov_resolution res
         JOIN property.agenda_item ai ON ai.id = res.agenda_item_id
        WHERE res.published_at IS NOT NULL AND res.is_confidential = false AND ai.report_id IS NOT NULL LIMIT 1`)).rows[0];
    if (openRes) {
      ok('A published decision is in the public register before anything changes',
        (await api('GET', `/api/portal/decisions/${openRes.id}`, null, null)).status === 200);
      await tdb.query(
        `UPDATE property.gov_report SET is_confidential = true,
             closure_ground_id = (SELECT id FROM property.governance_closure_ground LIMIT 1)
          WHERE id=$1`, [openRes.rid]);
      ok('Making its report confidential takes the decision out of the public register immediately — the cascade unpublishes it rather than hiding it in a query',
        (await api('GET', `/api/portal/decisions/${openRes.id}`, null, null)).status === 404);
      await tdb.query(`UPDATE property.gov_report SET is_confidential = false, closure_ground_id = NULL WHERE id=$1`, [openRes.rid]);
    } else {
      ok('A published decision exists to test the confidentiality cascade against', false, 'no published open resolution in the sample data');
    }

    // =======================================================================
    section('12. The transcript of a closed session is closed');
    /* A transcript is the VERBATIM record of a whole meeting — the words spoken
     * about the tendered prices, the legal advice, the personnel matter. It was
     * readable by anybody holding governance.view, which meant the CONTENT of a
     * confidential item was available on a route where the ITEM itself is not.
     * The transcript is filed against the meeting with the confidential tender
     * item, and marked with the item number so alignment is exercised too. */
    const TRANSCRIPT = [
      `[item ${(await tdb.query(`SELECT item_no AS n FROM property.agenda_item WHERE meeting_id=$1 AND NOT is_confidential ORDER BY sort_order LIMIT 1`, [confItem.mid])).rows[0]?.n || '1.1'}]`,
      'Cr Finn: I move the recommendation in the report.',
      'Cr Hale: Seconded.',
      `[item ${(await tdb.query(`SELECT item_no AS n FROM property.agenda_item WHERE id=$1`, [confItem.id])).rows[0]?.n || '10.1'}]`,
      'The General Manager: OFFSEC-CLOSED-SESSION — the lowest conforming tender is $860,000 from the second bidder.',
      'Cr Finn: And the panel scored the incumbent lower on capability?',
    ].join('\n');
    const filed = await api('POST', `/api/governance/meetings/${confItem.mid}/transcript`, { text: TRANSCRIPT, source: 'pasted' }, adminTok);
    ok('A transcript can be filed against a meeting that had closed business', filed.status < 300, filed.text.slice(0, 160));
    const transcriptId = (await api('GET', `/api/governance/meetings/${confItem.mid}/transcripts`, null, adminTok)).body?.[0]?.id;
    ok('…and appears in the meeting’s transcript list', !!transcriptId);

    const clerkSearch = await api('GET', `/api/governance/transcripts/${transcriptId}/search?q=tender`, null, clerkTok);
    ok('A clerk without governance.confidential cannot search the transcript of a meeting that had closed business',
      clerkSearch.status === 403, `status ${clerkSearch.status}`);
    ok('…and nothing said in the closed session comes back to them',
      !/OFFSEC-CLOSED-SESSION/.test(clerkSearch.text));
    ok('…while asking for nothing in particular is refused too — an empty search used to return the WHOLE transcript',
      (await api('GET', `/api/governance/transcripts/${transcriptId}/search`, null, clerkTok)).status === 403);
    const adminSearch = await api('GET', `/api/governance/transcripts/${transcriptId}/search?q=tender`, null, adminTok);
    ok('An officer who may read confidential business still gets the transcript — the fix closes a door, it does not brick the feature',
      adminSearch.status === 200 && /OFFSEC-CLOSED-SESSION/.test(adminSearch.text));
    ok('…with each segment marked so a screen can show which of them are closed',
      (adminSearch.body || []).some((s) => s.isConfidential === true));

    /* And the other half: the AI minute drafter takes the verbatim debate on an
     * item and POSTS IT to the council's configured language model, which on the
     * shipped default is a public API over the internet. It was doing that for
     * every resolved item, confidential ones included, on a route gated at
     * governance.meeting. A permission decides who inside a council may read a
     * closed item; it cannot consent on the council's behalf to sending it out. */
    // Drafting is refused on minutes that are already published (a published
    // statutory record is corrected by a person, not re-generated), so put this
    // meeting's minutes back into draft — the property under test is the
    // confidentiality filter, not the publish lock, which section 11 covers.
    await tdb.query(`UPDATE property.gov_minutes SET published_at = NULL, status='draft' WHERE meeting_id=$1`, [confItem.mid]);
    await api('POST', `/api/governance/meetings/${confItem.mid}/minutes/prepopulate`, {}, adminTok);
    // …and un-confirm the items, which the sample data has already adopted: a
    // confirmed minute is never re-drafted, so every item would be skipped for
    // that reason rather than for the one under test.
    await tdb.query(
      `UPDATE property.gov_minute_item SET confirmed_at = NULL
        WHERE minutes_id IN (SELECT id FROM property.gov_minutes WHERE meeting_id=$1)`, [confItem.mid]);
    const draft = await api('POST', `/api/governance/meetings/${confItem.mid}/minutes/ai-draft`, {}, adminTok);
    ok('AI minute drafting runs', draft.status < 300, draft.text.slice(0, 160));
    ok('…and refuses to send a CLOSED item’s debate to a language model, however privileged the caller',
      Number(draft.body?.confidentialSkipped) > 0, JSON.stringify(draft.body).slice(0, 240));
    ok('…and says so, so the officer knows those minutes are theirs to write',
      /closed session is never sent to a language model/i.test(String(draft.body?.message)), String(draft.body?.message).slice(0, 200));
    ok('…and no draft was stored against the confidential item',
      Number((await tdb.query(
        `SELECT count(*)::int n FROM property.gov_minute_item WHERE agenda_item_id=$1 AND ai_draft IS NOT NULL`,
        [confItem.id])).rows[0].n) === 0);

    // =======================================================================
    section('13. No route in the new modules answers a hostile id with a server error');
    // The same crude question section 7 asks, over every id-bearing route the
    // four new modules registered. A 500 means the handler ran and the database
    // refused the value, which is a prober's map of what touches what.
    const NOBODY = '11111111-2222-3333-4444-555555555555';
    const probes = [
      '/api/governance/reports/%s', '/api/governance/reports/%s/versions', '/api/governance/reports/%s/comments',
      '/api/governance/meetings/%s', '/api/governance/meetings/%s/minutes', '/api/governance/meetings/%s/resolutions',
      '/api/governance/meetings/%s/publications', '/api/governance/meetings/%s/business-paper',
      '/api/governance/meetings/%s/late-exceptions', '/api/governance/meetings/%s/transcripts',
      '/api/governance/transcripts/%s/search?q=a', '/api/governance/report-templates/%s',
      '/api/portal/meetings/%s', '/api/portal/decisions/%s',
    ];
    const serverErrors = [];
    for (const shape of probes) {
      for (const id of [NOBODY, 'not-a-uuid', "' OR 1=1--"]) {
        const p = shape.replace('%s', encodeURIComponent(id));
        const r = await api('GET', p, null, adminTok);
        if (r.status >= 500) serverErrors.push(`${p} → ${r.status}`);
      }
    }
    ok('Every id-bearing governance and portal route answers a made-up or malformed id without a server error',
      serverErrors.length === 0, serverErrors.slice(0, 6).join(' | '));
    ok('…and no response carries a raw PostgreSQL message',
      !(await api('GET', `/api/governance/reports/${encodeURIComponent("' OR 1=1--")}`, null, adminTok))
        .text.match(/invalid input syntax|syntax error at or near|relation ".*" does not exist/i));

  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack ? e.stack : e));
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fails.length) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
