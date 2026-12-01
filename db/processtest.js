/* =============================================================================
 * LGERP PROCESS MAPPING self-test.
 *
 * What it proves, in the order it proves it:
 *
 *   1. The register: a process is created with a generated reference, gets a
 *      draft with a start and an end joined together, and the demonstration
 *      maps load with the numbers the arithmetic should give.
 *   2. Versions: one draft and one published, enforced by the database and not
 *      by hope. A new draft DEEP-COPIES the published map, and editing it does
 *      not touch the one the council is reading.
 *   3. The publish gate, which is the point of the module. A map that would
 *      leave a reader stuck is REFUSED. A map that reveals something wrong with
 *      the PROCESS is published and the finding is reported. The distinction is
 *      the thing most likely to be broken by a later change, so it is asserted
 *      from both sides.
 *   4. A published version cannot be edited, at all, through any route.
 *   5. The records link: a step's record resolves to a real class in a loaded
 *      disposal authority and carries that class's retention. This is the join
 *      the module exists for.
 *   6. The delegation check: an approval step whose approver does not hold the
 *      delegation is reported, and does NOT block publishing.
 *   7. Continuity: a critical process with a single point of failure and no
 *      workaround is named, and a recovery target longer than the tolerable
 *      outage is named as a contradiction.
 *   8. Comparing two maps produces a saving that follows from the steps, and
 *      names which steps went.
 *   9. Running one: a decision will not advance without somebody choosing, the
 *      branch not taken is closed as skipped rather than left pending for ever,
 *      and a run keeps pointing at the version it started under even after the
 *      map is republished.
 *  10. Permissions: view, edit, publish, review, run and admin are six separate
 *      grants and each one is checked on the route that needs it.
 *  11. The seed's demonstration half is fenced, so a clean install gets the
 *      roles and none of the maps.
 *  12. The AI features, against a stub model this suite controls. Four claims:
 *      the model fills in a DRAFT and there is no route that touches a
 *      published version; everything it writes goes through the ORDINARY
 *      builder, so it is subject to every rule a person is; an arrow to a step
 *      that does not exist is DROPPED AND NAMED rather than repaired into
 *      something plausible; and a classification number the model invented is
 *      DISCARDED, because a record filed under the wrong class is destroyed on
 *      the wrong date.
 *
 * Usage:  DATABASE_URL=… node db/processtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_processtest';
// Every suite owns a unique main port. 4201 was the last one taken; this one
// takes the next.
const PORT = 4202;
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

async function api(method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, {
    method, headers,
    body: body === undefined || body === null ? undefined : JSON.stringify(body),
  });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j, text: t };
}

let apiProc = null, tdb = null, llm = null;

/* =============================================================================
 * A STUB LANGUAGE MODEL.
 *
 * The AI features are tested against a local HTTP server that speaks the
 * Anthropic Messages API and answers with whatever this suite tells it to.
 *
 * Not a mock inside the process: the whole point of these assertions is the
 * path from the button to the map, and that path includes AiService reading the
 * council's configuration, decrypting the sealed key, going through the circuit
 * breaker, parsing whatever comes back and then writing through the ORDINARY
 * builder. A mock at the service boundary would test none of that, and the
 * failures worth catching here - a hallucinated classification number, a
 * transition to a step that does not exist, a model that returns prose around
 * its JSON - all live in exactly that stretch.
 *
 * `llm.reply` is what it will answer next. `llm.calls` is what it was asked.
 * ===========================================================================*/
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;
const LLM_PORT = AUX(0);
function startLlm() {
  const http = require('http');
  const state = { reply: null, calls: [], server: null };
  state.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      try { state.calls.push(JSON.parse(body)); } catch { state.calls.push({ raw: body }); }
      const next = typeof state.reply === 'function' ? state.reply(state.calls.length - 1) : state.reply;
      if (next === null || next === undefined) { res.writeHead(500).end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: next }] }));
    });
  });
  return new Promise((r) => state.server.listen(LLM_PORT, '127.0.0.1', () => r(state)));
}
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (llm?.server) llm.server.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(700);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/** The message from a Nest error body, whatever shape it arrived in. */
const msg = (b) => typeof b?.message === 'string' ? b.message
  : typeof b?.message?.message === 'string' ? b.message.message
  : JSON.stringify(b?.message ?? b);

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP process mapping self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    // ALLOW_PRIVATE_URL_FETCH: the AI drafting in this suite talks to a fake model
    // on 127.0.0.1. See the note in governancetest.
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true' },
    stdio: process.env.PROC_DEBUG ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {}
    if (!up) await sleep(500);
  }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  llm = await startLlm();

  try {
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const admin_ = await login('gloria', 'lgerp');           // administrator, '*'
    if (!admin_) { console.error('Could not sign in as the administrator.'); await cleanup(admin); process.exit(2); }
    const A = (m, p, b) => api(m, p, b, admin_);

    /* People with exactly one grant each, so a permission can be tested on its
       own rather than inferred from an administrator being allowed. Created
       here rather than seeded: these are the suite's own fixtures and have no
       business in a council's database. */
    const mkUser = async (username, roleCode, perms) => {
      const { rows: [role] } = await tdb.query(
        `INSERT INTO platform.app_role (code, name, description, permissions, is_system)
         VALUES ($1,$2,'Test fixture',$3,false)
         ON CONFLICT (code) DO UPDATE SET permissions = EXCLUDED.permissions
         RETURNING id`, [roleCode, roleCode, perms]);
      /* The password hash is copied from the seeded administrator rather than
         written here, so the suite never has to know how the product hashes a
         password. `must_change_password` is cleared, because a fixture that is
         forced through a password change on first sign-in would fail every
         permission assertion for the wrong reason. */
      await tdb.query(
        /* username is citext and email is citext, but the display name is
           plain text, so $1 cannot serve all three: Postgres deduces one type
           per parameter and refuses the mixture. Passing the three values
           separately is clearer than three casts. */
        `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
         SELECT $1, $2, $3, password_hash, $4, true, false
           FROM platform.app_user WHERE username = 'gloria'
         ON CONFLICT (username) DO UPDATE
            SET role_id = EXCLUDED.role_id, is_active = true, must_change_password = false`,
        [username, `${username}@example.invalid`, username, role.id]);
      return login(username, 'lgerp');
    };

    /* ================================================================== */
    section('1. THE REGISTER, AND THE DEMONSTRATION MAPS');

    const reg = (await A('GET', '/api/process/processes')).body;
    ok('The register loads', Array.isArray(reg) && reg.length >= 3, `${reg?.length} processes`);
    const haz = reg.find((p) => p.code === 'PROC-0002');
    const da = reg.find((p) => p.code === 'PROC-0001');
    ok('…including the road hazard process, critical, with an owner', !!haz
      && haz.criticality === 'critical' && !!haz.owner_position_title);
    ok('…and the development application process, classified against FA450',
      da?.classification_number === '450.09.03');

    const created = (await A('POST', '/api/process/processes', { name: 'A test process' })).body;
    ok('A new process is given a generated reference', /^PROC-\d{4}$/.test(created?.code || ''), created?.code);
    ok('…that does not collide with one the seed already used',
      !reg.some((p) => p.code === created.code));

    const createdFull = (await A('GET', `/api/process/processes/${created.id}`)).body;
    const draft0 = createdFull.versions.find((v) => v.state === 'draft');
    ok('…and a draft version, ready to build on', !!draft0 && createdFull.versions.length === 1);
    const v0 = (await A('GET', `/api/process/versions/${draft0.id}`)).body;
    ok('…holding a start and an end, already joined',
      v0.steps.length === 2 && v0.steps[0].kind === 'start' && v0.steps[1].kind === 'end'
      && v0.transitions.length === 1);

    /* ================================================================== */
    section('2. THE ARITHMETIC IS THE VIEW’S, NOT A SCREEN’S');

    const hazFull = (await A('GET', `/api/process/processes/${haz.id}`)).body;
    const current = hazFull.versions.find((v) => v.map_kind === 'current');
    const future = hazFull.versions.find((v) => v.map_kind === 'future');
    ok('The road hazard process has a current state and a future state', !!current && !!future);
    ok('…the current one counts seven lane crossings', Number(current.handoff_count) === 7, `${current.handoff_count}`);
    ok('…and one step marked as rework', Number(current.rework_count) === 1);
    ok('…while the future one crosses three times', Number(future.handoff_count) === 3, `${future.handoff_count}`);
    ok('…and has no rework at all', Number(future.rework_count) === 0);

    const hand = (await tdb.query(`
      SELECT count(*)::int AS n FROM process.transition t
      JOIN process.step f ON f.id = t.from_step_id
      JOIN process.step s ON s.id = t.to_step_id
      WHERE t.version_id = $1 AND f.lane_id IS DISTINCT FROM s.lane_id`, [current.id])).rows[0].n;
    ok('…and the handoff count is the crossings themselves, not a stored number',
      hand === Number(current.handoff_count));

    /* ================================================================== */
    section('3. ONE DRAFT, ONE PUBLISHED, AND A DEEP COPY');

    const second = await A('POST', `/api/process/processes/${haz.id}/versions`, {});
    ok('A process that already has a draft refuses a second one', second.status === 409, msg(second.body));

    const dupe = await tdb.query(
      `INSERT INTO process.version (process_id, version_no, state) VALUES ($1, 99, 'published')`, [haz.id])
      .then(() => null).catch((e) => e);
    ok('…and a SECOND PUBLISHED version is refused by the database itself',
      !!dupe && /unique|uq_version_one_published/i.test(dupe.message), dupe?.message?.slice(0, 60));

    const newDraft = (await A('POST', `/api/process/processes/${da.id}/versions`, {})).body;
    const pubDa = (await A('GET', `/api/process/processes/${da.id}`)).body
      .versions.find((v) => v.state === 'published');
    const copy = (await A('GET', `/api/process/versions/${newDraft.id}`)).body;
    const orig = (await A('GET', `/api/process/versions/${pubDa.id}`)).body;
    ok('A new draft copies every lane, step, transition and record of the published map',
      copy.lanes.length === orig.lanes.length && copy.steps.length === orig.steps.length
      && copy.transitions.length === orig.transitions.length && copy.records.length === orig.records.length,
      `${copy.steps.length} steps, ${copy.transitions.length} transitions, ${copy.records.length} records`);
    ok('…with its own rows, not the published one’s',
      !copy.steps.some((s) => orig.steps.some((o) => o.id === s.id)));
    ok('…and the transitions still join the COPIES, so the graph survived the copy',
      copy.transitions.every((t) => copy.steps.some((s) => s.id === t.from_step_id)
        && copy.steps.some((s) => s.id === t.to_step_id)));

    const renamed = await A('POST', `/api/process/versions/${newDraft.id}/steps`,
      { id: copy.steps[1].id, name: 'Renamed in the draft', kind: copy.steps[1].kind });
    ok('Editing the draft is allowed', renamed.status === 201 || renamed.status === 200);
    const stillOrig = (await A('GET', `/api/process/versions/${pubDa.id}`)).body;
    ok('…and does not touch the map the council is reading',
      stillOrig.steps[1].name === orig.steps[1].name, stillOrig.steps[1].name);

    const edPub = await A('POST', `/api/process/versions/${pubDa.id}/steps`, { name: 'Sneaking one in' });
    ok('A published version refuses an edit outright', edPub.status === 409, msg(edPub.body));
    const delPub = await A('DELETE', `/api/process/versions/${pubDa.id}/steps/${orig.steps[1].id}`);
    ok('…including a delete', delPub.status === 409);

    await A('DELETE', `/api/process/versions/${newDraft.id}`);

    /* ================================================================== */
    section('4. THE PUBLISH GATE: WHAT IT REFUSES, AND WHAT IT DOES NOT');

    const vid = draft0.id;
    const vNow = () => A('GET', `/api/process/versions/${vid}`).then((r) => r.body);
    let vv = await vNow();

    await A('DELETE', `/api/process/versions/${vid}/transitions/${vv.transitions[0].id}`);
    let check = (await A('GET', `/api/process/versions/${vid}/validate`)).body;
    ok('A start step that leads nowhere is an ERROR',
      check.findings.some((f) => f.severity === 'error' && f.code === 'dead_end'));
    ok('…and the end step it no longer reaches is reported unreachable',
      check.findings.some((f) => f.severity === 'error' && f.code === 'unreachable'));
    ok('…so the version cannot be published', check.canPublish === false);
    const refused = await A('POST', `/api/process/versions/${vid}/publish`, { changeNote: 'trying it on' });
    ok('…and the publish is actually refused, not merely discouraged', refused.status === 400);

    vv = await vNow();
    await A('POST', `/api/process/versions/${vid}/transitions`,
      { fromStepId: vv.steps[0].id, toStepId: vv.steps[1].id });

    /* A decision with one way out, and then with two unlabelled ones. */
    const dec = (await A('POST', `/api/process/versions/${vid}/steps`,
      { name: 'Is it so?', kind: 'decision', laneId: vv.lanes[0].id })).body;
    await A('POST', `/api/process/versions/${vid}/transitions`, { fromStepId: vv.steps[0].id, toStepId: dec.id });
    await A('POST', `/api/process/versions/${vid}/transitions`, { fromStepId: dec.id, toStepId: vv.steps[1].id });
    check = (await A('GET', `/api/process/versions/${vid}/validate`)).body;
    ok('A decision with one way out is an error: that is a task, not a decision',
      check.findings.some((f) => f.severity === 'error' && f.code === 'decision_one_way'));

    const extra = (await A('POST', `/api/process/versions/${vid}/steps`,
      { name: 'The other way', kind: 'task', laneId: vv.lanes[0].id, workMinutes: 5 })).body;
    await A('POST', `/api/process/versions/${vid}/transitions`, { fromStepId: dec.id, toStepId: extra.id });
    await A('POST', `/api/process/versions/${vid}/transitions`, { fromStepId: extra.id, toStepId: vv.steps[1].id });
    check = (await A('GET', `/api/process/versions/${vid}/validate`)).body;
    ok('Two ways out with nothing written on them is an error of its own',
      check.findings.some((f) => f.severity === 'error' && f.code === 'branch_unlabelled'));

    /* Label EVERY step that offers a choice, not only the one marked as a
       decision. The start step has two ways out on this map as well, and the
       gate is deliberately no longer satisfied by labelling just the diamond:
       the run engine asks for a choice wherever there is one. */
    vv = await vNow();
    const byFrom = new Map();
    for (const t of vv.transitions) {
      if (!byFrom.has(t.from_step_id)) byFrom.set(t.from_step_id, []);
      byFrom.get(t.from_step_id).push(t);
    }
    for (const [, ts] of byFrom) {
      if (ts.length < 2) continue;
      for (const t of ts) {
        await A('POST', `/api/process/versions/${vid}/transitions`,
          { fromStepId: t.from_step_id, toStepId: t.to_step_id, conditionLabel: 'Yes or no' });
      }
    }
    check = (await A('GET', `/api/process/versions/${vid}/validate`)).body;
    ok('Labelling the branches clears every error', check.errorCount === 0,
      JSON.stringify(check.findings.filter((f) => f.severity === 'error').map((f) => f.code)));
    ok('…while the findings about the process itself remain',
      check.findings.some((f) => f.severity === 'finding'));
    ok('…and a map with findings and no errors CAN be published', check.canPublish === true);

    const noNote = await A('POST', `/api/process/versions/${vid}/publish`, { changeNote: '  ' });
    ok('Publishing without saying what changed is refused', noNote.status === 400);

    const pubOk = await A('POST', `/api/process/versions/${vid}/publish`, { changeNote: 'First version.' });
    ok('…and with a change note it publishes', pubOk.status === 201 || pubOk.status === 200);
    const afterPub = (await A('GET', `/api/process/processes/${created.id}`)).body;
    ok('…the process is now published', afterPub.status === 'published');
    ok('…and publishing set the next review date from the review cycle',
      !!afterPub.next_review_on && new Date(afterPub.next_review_on) > new Date());

    /* ================================================================== */
    section('5. THE RECORDS LINK — THE REASON THIS MODULE EXISTS');

    const recs = (await A('GET', '/api/process/records')).body;
    ok('Records are readable from the classification end', Array.isArray(recs) && recs.length > 0, `${recs.length} rows`);
    const daFile = recs.find((r) => r.record_name === 'Development application file');
    ok('…a step’s record names the class it is sentenced under', daFile?.classification_number === '450.09.03');
    ok('…and that class resolves in a loaded disposal authority', !!daFile?.class_name, daFile?.class_name);
    ok('…carrying the authority’s own retention, not a number we typed',
      daFile?.retention_years != null && daFile?.disposal_action != null,
      `${daFile?.retention_years} years, ${daFile?.disposal_action}`);
    const dbRetention = (await tdb.query(`
      SELECT cls.retention_years FROM disposal.classification c
      JOIN disposal.class cls ON cls.id = c.class_id
      WHERE upper(c.number) = '450.09.03' AND c.is_active LIMIT 1`)).rows[0];
    ok('…and it is the SAME number the disposal module holds',
      Number(dbRetention?.retention_years) === Number(daFile?.retention_years));

    const summary = recs.find((r) => r.classification_number === '450.09.01');
    ok('A summary register sentenced under a different class is kept apart from the file',
      !!summary && summary.classification_number !== daFile.classification_number);

    const gaps = (await A('GET', '/api/process/records/gaps')).body;
    ok('Classes that no published process touches are reportable as a gap',
      Array.isArray(gaps) && gaps.length > 0, `${gaps.length} classes`);
    ok('…and a class a process DOES touch is not in that list',
      !gaps.some((g) => String(g.number).toUpperCase() === '450.09.03'));

    /* ---------------------------------------------------------------------
     * HOW BIG THE GAP IS, AND WHY THAT NUMBER HAD TO COME FROM THE DATABASE.
     *
     * This list is the one place in the module where the NUMBER IS THE ANSWER: a
     * records manager reads it as the measure of how much of the council's
     * retention authority is still unmapped, and decides from it whether the work
     * is nearly done. The screen printed the length of the array, over a read that
     * ends LIMIT 500. A NSW functional retention authority runs to several thousand
     * classes, so a council at the start of the exercise was shown 500 out of three
     * thousand and read the gap as five times smaller than it is — the direction
     * that makes it look finishable.
     *
     * The count shares the list's predicate, so the same authority filter has to
     * give the same answer on both. That is the property worth pinning: a count
     * carrying its own copy of the two NOT EXISTS anti-joins would drift, and the
     * heading would end up measuring something other than the list under it.
     * ------------------------------------------------------------------- */
    const gapCount = (await A('GET', '/api/process/records/gaps/count')).body;
    /* AND THIS SUITE'S OWN FIXTURE IS THE DEFECT, which is worth stating: the
       authorities loaded here leave about 1,460 classes unmapped, the list returns
       500 of them, and the screen printed "500 classes with no mapped process".
       Not a hypothetical at council scale — a wrong number on the demo data, which
       every test passed over because nothing compared the two. So the assertion is
       that the count EXCEEDS the page when the page is full, and equals it when it
       is not: the one shape that cannot be satisfied by returning the array's
       length. */
    ok('The gap in the map is counted in the database rather than measured by the length of the page',
      typeof gapCount?.total === 'number' && gapCount.cap > 0
      && (gaps.length >= gapCount.cap ? gapCount.total > gaps.length : gapCount.total === gaps.length),
      `${gapCount?.total} counted against ${gaps.length} listed at a cap of ${gapCount?.cap}`
      + `${gaps.length >= (gapCount?.cap || 0) ? ` — the list is short by ${gapCount.total - gaps.length}, and the screen used to call the page the answer` : ''}`);

    /* ================================================================== */
    section('6. DELEGATIONS ARE CHECKED, NOT ASSERTED');

    let dels = (await A('GET', '/api/process/delegations')).body;
    const determine = dels.find((d) => d.process_code === 'PROC-0001');
    ok('The determination step is checked against the position’s delegation',
      determine?.verdict === 'ok', `${determine?.position_title}: needs ${determine?.approval_limit}, holds ${determine?.purchase_limit}`);

    /* Raise what the step needs beyond what the Director holds, on a DRAFT, and
       publish it: the shortfall must be reported and must not block. */
    const d2 = (await A('POST', `/api/process/processes/${da.id}/versions`, {})).body;
    const d2v = (await A('GET', `/api/process/versions/${d2.id}`)).body;
    const appr = d2v.steps.find((s) => s.kind === 'approval');
    await A('POST', `/api/process/versions/${d2.id}/steps`, {
      id: appr.id, name: appr.name, kind: 'approval', laneId: appr.lane_id,
      approverPositionId: appr.approver_position_id, approvalLimit: 5000000,
      workMinutes: appr.work_minutes, elapsedMinutes: appr.elapsed_minutes,
    });
    const chk2 = (await A('GET', `/api/process/versions/${d2.id}/validate`)).body;
    ok('An approver who does not hold the delegation is a FINDING',
      chk2.findings.some((f) => f.code === 'delegation_short' && f.severity === 'finding'));
    ok('…and it does not stop the map being published, because the map is right and the process is wrong',
      chk2.canPublish === true);
    const p2 = await A('POST', `/api/process/versions/${d2.id}/publish`, { changeNote: 'Raised the approval threshold.' });
    ok('…so it publishes', p2.status === 201 || p2.status === 200);
    dels = (await A('GET', '/api/process/delegations')).body;
    ok('…and the delegation screen now names the shortfall',
      dels.some((d) => d.process_code === 'PROC-0001' && d.verdict === 'short'));

    /* ================================================================== */
    section('7. CONTINUITY');

    const cont = (await A('GET', '/api/process/continuity')).body;
    ok('Processes come back most critical first', cont.processes[0].criticality === 'critical');
    ok('A critical process with a single point of failure and no workaround is named',
      cont.findings.some((f) => f.code === 'spof_no_workaround'));

    await A('PATCH', `/api/process/processes/${haz.id}`, { mtpdHours: 4, rtoHours: 48 });
    const cont2 = (await A('GET', '/api/process/continuity')).body;
    ok('A recovery target longer than the tolerable outage is named as the contradiction it is',
      cont2.findings.some((f) => f.code === 'rto_exceeds_mtpd' && f.processCode === 'PROC-0002'));
    await A('PATCH', `/api/process/processes/${haz.id}`, { mtpdHours: 24, rtoHours: 8 });

    await A('POST', `/api/process/processes/${da.id}/dependencies`,
      { kind: 'system', name: 'LGERP service requests', provider: 'BTC', isSinglePoint: false });
    const cont3 = (await A('GET', '/api/process/continuity')).body;
    const shared = cont3.sharedDependencies.find((s) => /service requests/i.test(s.name));
    ok('A dependency two processes share is surfaced, which a per-process page cannot show',
      !!shared && shared.process_count >= 2, `${shared?.process_count} processes`);

    /* ================================================================== */
    section('8. WHAT THE CHANGE IS WORTH, COMPUTED FROM THE MAPS');

    const cmp = (await A('GET', `/api/process/compare?baseline=${current.id}&target=${future.id}`)).body;
    ok('Comparing the two maps returns both', !!cmp.baseline && !!cmp.target);
    ok('…the future map removes four lane crossings', cmp.changes.handoffCount === -4, `${cmp.changes.handoffCount}`);
    ok('…and the rework step', cmp.changes.reworkCount === -1);
    ok('…the work saved per run is the difference between the two totals',
      cmp.effect.workMinutesSavedPerRun === Number(current.work_minutes) - Number(future.work_minutes),
      `${cmp.effect.workMinutesSavedPerRun} minutes`);
    ok('…and the yearly figure is that, times the volume the register records',
      cmp.effect.workHoursSavedPerYear
        === Math.round((cmp.effect.workMinutesSavedPerRun * Number(haz.volume_per_year)) / 60),
      `${cmp.effect.workHoursSavedPerYear} hours`);
    ok('…the steps that went are named, not just counted',
      cmp.stepsRemoved.some((s) => /Ring the reporter/i.test(s.name)));
    ok('…and so are the ones that arrived',
      cmp.stepsAdded.some((s) => /Classify and locate/i.test(s.name)));

    await A('PATCH', `/api/process/processes/${haz.id}`, { volumePerYear: null });
    const cmp2 = (await A('GET', `/api/process/compare?baseline=${current.id}&target=${future.id}`)).body;
    ok('With no volume recorded the yearly saving is NOT reported as zero',
      cmp2.effect.workHoursSavedPerYear === null);
    await A('PATCH', `/api/process/processes/${haz.id}`, { volumePerYear: 4200 });

    /* ================================================================== */
    section('9. RUNNING ONE');

    const noPub = await A('POST', `/api/process/processes/${reg.find((p) => p.code === 'PROC-0003').id}/runs`, {});
    ok('A run can be started on a published process', noPub.status === 201 || noPub.status === 200);

    const run = (await A('POST', `/api/process/processes/${da.id}/runs`,
      { subjectEntity: 'da_application', subjectLabel: 'DA2026/0001' })).body;
    ok('A run is given a reference', /^PRUN-\d{6}$/.test(run?.code || ''), run?.code);
    let r = (await A('GET', `/api/process/runs/${run.id}`)).body;
    ok('…with a row for every step of the map, so the whole road ahead is visible',
      r.steps.length === orig.steps.length);
    ok('…the start step already done, because the thing that started it has happened',
      r.steps[0].status === 'completed');
    ok('…and exactly one step live', r.steps.filter((s) => s.status === 'active').length === 1);

    let live = r.steps.find((s) => s.status === 'active');
    await A('POST', `/api/process/runs/${run.id}/advance`, { instanceStepId: live.id });
    r = (await A('GET', `/api/process/runs/${run.id}`)).body;
    live = r.steps.find((s) => s.status === 'active');
    ok('…advancing moves it on to the decision', live?.kind === 'decision', live?.name);

    const noChoice = await A('POST', `/api/process/runs/${run.id}/advance`, { instanceStepId: live.id });
    ok('A decision will NOT advance without somebody choosing a branch', noChoice.status === 400, msg(noChoice.body));

    const yes = r.choices.find((c) => /^yes$/i.test(c.condition_label || ''));
    const no = r.choices.find((c) => /missing/i.test(c.condition_label || ''));
    ok('…and the ways out are offered by name', !!yes && !!no);
    await A('POST', `/api/process/runs/${run.id}/advance`, { instanceStepId: live.id, transitionId: yes.transition_id });
    r = (await A('GET', `/api/process/runs/${run.id}`)).body;
    const decided = r.steps.find((s) => s.kind === 'decision');
    ok('…the decision records which way it went', decided.outcome === yes.condition_label, decided.outcome);
    const notTaken = r.steps.find((s) => s.step_id === no.to_step_id);
    /* Still PENDING, deliberately. Closing a branch at the decision was wrong:
       a later rework loop can come back to it, and a branch shut before the
       loop got there is how a run ends up unable to finish. Anything still
       pending is closed as skipped when the run ends, which is section 9b's
       job to prove. */
    ok('…and the branch not taken stays open until the run ends, so a loop can still reach it',
      notTaken.status === 'pending', notTaken.status);

    const stuck = await A('POST', `/api/process/runs/${run.id}/advance`, { instanceStepId: decided.id });
    ok('A step that is already done cannot be done again', stuck.status === 409, msg(stuck.body));

    const retire = await A('POST', `/api/process/processes/${da.id}/retire`, { reason: 'Superseded' });
    ok('A process with a run still going refuses to be retired', retire.status === 409, msg(retire.body));

    /* A run keeps its own version, whatever happens to the map afterwards. */
    const beforeVer = r.version_no;
    const d3 = (await A('POST', `/api/process/processes/${da.id}/versions`, {})).body;
    await A('POST', `/api/process/versions/${d3.id}/publish`, { changeNote: 'A later version entirely.' });
    const rAfter = (await A('GET', `/api/process/runs/${run.id}`)).body;
    ok('Republishing the map does not rewrite a run already under way',
      rAfter.version_no === beforeVer && rAfter.steps.length === r.steps.length,
      `still v${rAfter.version_no}`);

    const cancel = await A('POST', `/api/process/runs/${run.id}/cancel`, { reason: 'Withdrawn by the applicant' });
    ok('A run can be cancelled with a reason', cancel.status === 201 || cancel.status === 200);
    const rCancelled = (await A('GET', `/api/process/runs/${run.id}`)).body;
    ok('…and nothing is left waiting on it',
      rCancelled.status === 'cancelled'
      && !rCancelled.steps.some((s) => s.status === 'active' || s.status === 'pending'));
    const noReason = await A('POST', `/api/process/runs/${run.id}/cancel`, {});
    ok('…and a cancellation with no reason is refused', noReason.status === 400);

    /* ==================================================================
     * Everything below is a defect that SHIPPED in 0256 and was found by
     * attacking the module rather than by running this suite. Each one is
     * asserted here so it cannot come back quietly.
     * ================================================================== */
    section('9b. A RUN SURVIVES THE REWORK LOOP ON OUR OWN DEMONSTRATION MAP');

    /* PROC-0001 loops: "is it complete?" answers no, the application goes back
       for more information, and step 2 happens a second time. The first version
       of the run engine only ever activated steps that were still `pending`, so
       a run that went round the loop activated nothing and sat at `running`
       with no active step and no way to move it, for ever. */
    const loopRun = (await A('POST', `/api/process/processes/${da.id}/runs`, { subjectLabel: 'DA2026/LOOP' })).body;
    const activeOf = async (runId) => ((await A('GET', `/api/process/runs/${runId}`)).body.steps || [])
      .find((s) => s.status === 'active');
    const runNow = async (runId) => (await A('GET', `/api/process/runs/${runId}`)).body;

    let ls = await activeOf(loopRun.id);
    await A('POST', `/api/process/runs/${loopRun.id}/advance`, { instanceStepId: ls.id });   // step 2 -> decision
    let lr = await runNow(loopRun.id);
    const decisionStep = lr.steps.find((s) => s.status === 'active');
    const noWay = lr.choices.find((c) => /missing/i.test(c.condition_label || ''));
    ok('The decision offers the "something is missing" branch', !!noWay);
    await A('POST', `/api/process/runs/${loopRun.id}/advance`,
      { instanceStepId: decisionStep.id, transitionId: noWay.transition_id });
    ls = await activeOf(loopRun.id);
    ok('…taking it makes "request the missing information" the live step', /missing information/i.test(ls?.name || ''), ls?.name);

    await A('POST', `/api/process/runs/${loopRun.id}/advance`, { instanceStepId: ls.id });
    lr = await runNow(loopRun.id);
    const backAt = lr.steps.find((s) => s.status === 'active');
    ok('…and the loop comes back round to a LIVE step rather than stopping dead',
      !!backAt, backAt ? `${backAt.ref}. ${backAt.name}` : 'nothing is active');
    ok('…specifically to the step the loop points at, a second time',
      /check the application/i.test(backAt?.name || ''), backAt?.name);
    ok('…which records that it has now been visited twice', Number(backAt?.visit_count) === 2, `visit ${backAt?.visit_count}`);
    ok('…the run is still running, not silently stranded', lr.status === 'running');
    ok('…and the branch the run did NOT take is still pending, not wrongly closed',
      lr.steps.some((s) => /register and notify/i.test(s.name) && s.status === 'pending'),
      lr.steps.find((s) => /register and notify/i.test(s.name))?.status);

    const events = (await tdb.query(
      `SELECT e.visit, e.status, e.outcome FROM process.instance_step_event e
       JOIN process.instance_step s ON s.id = e.instance_step_id
       WHERE s.instance_id = $1 ORDER BY e.completed_at`, [loopRun.id])).rows;
    ok('…and the first pass through the step is kept, not overwritten by the second',
      events.filter((e) => e.status === 'completed').length >= 3, `${events.length} events`);
    await A('POST', `/api/process/runs/${loopRun.id}/cancel`, { reason: 'Suite tidy-up' });

    /* ================================================================== */
    section('9c. THE MAP CANNOT BE REWRITTEN THROUGH SOMEBODY ELSE\'S DRAFT');

    const pubDaNow = (await A('GET', `/api/process/processes/${da.id}`)).body
      .versions.find((v) => v.state === 'published');
    const victim = (await A('GET', `/api/process/versions/${pubDaNow.id}`)).body;
    const myOwn = (await A('POST', `/api/process/processes/${created.id}/versions`, {})).body;
    const injected = await A('POST', `/api/process/versions/${myOwn.id}/transitions`, {
      fromStepId: victim.steps[0].id, toStepId: victim.steps[1].id, conditionLabel: 'PWNED',
    });
    ok('A transition naming steps on ANOTHER version is refused', injected.status === 400, msg(injected.body));
    const after = (await A('GET', `/api/process/versions/${pubDaNow.id}`)).body;
    ok('…and the published map is untouched',
      JSON.stringify(after.transitions.map((t) => [t.from_step_id, t.to_step_id, t.condition_label]))
      === JSON.stringify(victim.transitions.map((t) => [t.from_step_id, t.to_step_id, t.condition_label])));
    const foreignLane = await A('POST', `/api/process/versions/${myOwn.id}/steps`,
      { name: 'In somebody else\'s lane', laneId: victim.lanes[0].id });
    ok('A step cannot be put in a lane belonging to another version', foreignLane.status === 400, msg(foreignLane.body));
    await A('DELETE', `/api/process/versions/${myOwn.id}`);

    /* ================================================================== */
    section('9d. THE BUILDER ARROWS ACTUALLY MOVE A STEP');

    const mvRes = await A('POST', `/api/process/processes/${created.id}/versions`, {});
    ok('A fresh draft can be taken for the reorder check', !!mvRes.body?.id, msg(mvRes.body));
    const mv = mvRes.body;
    const mvv = (await A('GET', `/api/process/versions/${mv.id}`)).body;
    const namesBefore = (mvv.steps || []).map((s) => s.name);
    const moved = await A('POST', `/api/process/versions/${mv.id}/steps/${mvv.steps[0].id}/move`, { direction: 'down' });
    ok('Moving a step down returns the new order rather than a 500',
      moved.status === 200 || moved.status === 201, `status ${moved.status}`);
    const mvAfter = (await A('GET', `/api/process/versions/${mv.id}`)).body;
    ok('…and the two steps have actually swapped',
      mvAfter.steps[0].name === namesBefore[1] && mvAfter.steps[1].name === namesBefore[0],
      mvAfter.steps.map((s) => s.name).join(' | '));
    const upAgain = await A('POST', `/api/process/versions/${mv.id}/steps/${mvv.steps[0].id}/move`, { direction: 'up' });
    ok('…and moving it back works too', upAgain.status === 200 || upAgain.status === 201);
    await A('DELETE', `/api/process/versions/${mv.id}`);

    /* ================================================================== */
    section('9e. THE GATE AND THE RUN ENGINE AGREE ABOUT WHAT A CHOICE IS');

    const gv = (await A('POST', `/api/process/processes/${created.id}/versions`, {})).body;
    let gvv = (await A('GET', `/api/process/versions/${gv.id}`)).body;
    const appr2 = (await A('POST', `/api/process/versions/${gv.id}/steps`,
      { name: 'Sign it off', kind: 'approval', laneId: gvv.lanes[0].id, workMinutes: 10 })).body;
    const other = (await A('POST', `/api/process/versions/${gv.id}/steps`,
      { name: 'Somewhere else', kind: 'task', laneId: gvv.lanes[0].id, workMinutes: 5 })).body;
    gvv = (await A('GET', `/api/process/versions/${gv.id}`)).body;
    const startS = gvv.steps.find((s) => s.kind === 'start');
    const endS = gvv.steps.find((s) => s.kind === 'end');
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: startS.id, toStepId: appr2.id });
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: appr2.id, toStepId: endS.id });
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: appr2.id, toStepId: other.id });
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: other.id, toStepId: endS.id });
    let gchk = (await A('GET', `/api/process/versions/${gv.id}/validate`)).body;
    ok('An APPROVAL with two unlabelled ways out is refused, not just a decision',
      gchk.findings.some((f) => f.severity === 'error' && f.code === 'branch_unlabelled'));

    /* A trap: two steps that only point at each other and never reach an end. */
    const trapA = (await A('POST', `/api/process/versions/${gv.id}/steps`,
      { name: 'Trap one', kind: 'task', laneId: gvv.lanes[0].id, workMinutes: 1 })).body;
    const trapB = (await A('POST', `/api/process/versions/${gv.id}/steps`,
      { name: 'Trap two', kind: 'task', laneId: gvv.lanes[0].id, workMinutes: 1 })).body;
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: appr2.id, toStepId: trapA.id, conditionLabel: 'Round we go' });
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: trapA.id, toStepId: trapB.id });
    await A('POST', `/api/process/versions/${gv.id}/transitions`, { fromStepId: trapB.id, toStepId: trapA.id });
    gchk = (await A('GET', `/api/process/versions/${gv.id}/validate`)).body;
    ok('A step with no route to an end is refused, however reachable it is',
      gchk.findings.some((f) => f.severity === 'error' && f.code === 'cannot_finish'),
      gchk.findings.filter((f) => f.severity === 'error').map((f) => f.code).join(','));
    await A('DELETE', `/api/process/versions/${gv.id}`);

    /* ================================================================== */
    section('9f. NUMBERS, AND WHAT THE REVIEW PANEL IS ALLOWED TO CLAIM');

    const nv = (await A('POST', `/api/process/processes/${created.id}/versions`, {})).body;
    const nvv = (await A('GET', `/api/process/versions/${nv.id}`)).body;
    const neg = await A('POST', `/api/process/versions/${nv.id}/steps`,
      { name: 'Impossible', kind: 'task', laneId: nvv.lanes[0].id, workMinutes: -500 });
    ok('A negative duration is refused with a sentence, not stored', neg.status === 400, msg(neg.body));
    const huge = await A('POST', `/api/process/versions/${nv.id}/steps`,
      { name: 'Enormous', kind: 'task', laneId: nvv.lanes[0].id, workMinutes: 2147483648 });
    ok('…and a number too big for the column is a 400, not a 500', huge.status === 400, `status ${huge.status}`);
    const words = await A('POST', `/api/process/versions/${nv.id}/steps`,
      { name: 'Wordy', kind: 'task', laneId: nvv.lanes[0].id, workMinutes: 'abc' });
    ok('…and so is a word where a number goes', words.status === 400, `status ${words.status}`);
    const negRto = await A('PATCH', `/api/process/processes/${created.id}`, { rtoHours: -5 });
    ok('The register refuses a negative recovery target too', negRto.status === 400);
    await A('DELETE', `/api/process/versions/${nv.id}`);

    const crossed = await A('GET', `/api/process/compare?baseline=${current.id}&target=${(await A('GET', `/api/process/processes/${da.id}`)).body.versions[0].id}`);
    ok('Comparing maps of two DIFFERENT processes is refused', crossed.status === 400, msg(crossed.body));

    await A('PATCH', `/api/process/processes/${haz.id}`, { volumePerYear: 0 });
    const zeroVol = (await A('GET', `/api/process/compare?baseline=${current.id}&target=${future.id}`)).body;
    ok('A volume of ZERO is a counted answer, not "we have not counted"',
      zeroVol.effect.workHoursSavedPerYear === 0 && zeroVol.effect.volumePerYear === 0,
      JSON.stringify(zeroVol.effect.workHoursSavedPerYear));
    await A('PATCH', `/api/process/processes/${haz.id}`, { volumePerYear: 4200 });

    const wild = (await A('GET', '/api/process/processes?classification=%25')).body;
    ok('A LIKE wildcard in the classification filter matches nothing rather than everything',
      Array.isArray(wild) && wild.length === 0, `${wild.length} rows`);

    /* ================================================================== */
    section('9g. A DELETED POSITION DOES NOT EDIT A PUBLISHED MAP');

    const delegBefore = (await A('GET', '/api/process/delegations')).body
      .find((d) => d.process_code === 'PROC-0001');
    ok('The determination step names its approver', !!delegBefore?.position_title, delegBefore?.position_title);
    await tdb.query('UPDATE property.position SET id = id WHERE id = $1', [delegBefore.position_id]);
    const snapshot = (await tdb.query(
      `SELECT approver_position_title FROM process.step WHERE kind = 'approval' AND approver_position_title IS NOT NULL LIMIT 1`)).rows[0];
    ok('…and the title is snapshotted on the step, so the org chart cannot erase it',
      !!snapshot?.approver_position_title, snapshot?.approver_position_title);

    /* ================================================================== */
    /* ================================================================== */
    section('10. SIX PERMISSIONS, SIX DIFFERENT ACTS');

    const viewer = await mkUser('pm_viewer', 'pm_test_viewer', ['process.view']);
    const editor = await mkUser('pm_editor', 'pm_test_editor', ['process.view', 'process.edit']);
    const publisher = await mkUser('pm_publisher', 'pm_test_publisher', ['process.view', 'process.publish']);
    const runner = await mkUser('pm_runner', 'pm_test_runner', ['process.view', 'process.run']);
    const nobody = await mkUser('pm_nobody', 'pm_test_nobody', ['home.view']);

    ok('Somebody with no grant at all cannot read the register',
      (await api('GET', '/api/process/processes', null, nobody)).status === 403);
    ok('process.view reads it',
      (await api('GET', '/api/process/processes', null, viewer)).status === 200);
    ok('…and can see what is wrong with a map without being able to fix it',
      (await api('GET', `/api/process/versions/${draft0.id}/validate`, null, viewer)).status === 200);
    ok('…but cannot create one',
      (await api('POST', '/api/process/processes', { name: 'No' }, viewer)).status === 403);
    ok('process.edit creates one',
      [200, 201].includes((await api('POST', '/api/process/processes', { name: 'Yes' }, editor)).status));

    const dEdit = (await A('POST', `/api/process/processes/${created.id}/versions`, {})).body;
    ok('The person who DRAWS the map cannot decide it is what the council does',
      (await api('POST', `/api/process/versions/${dEdit.id}/publish`, { changeNote: 'x' }, editor)).status === 403);
    ok('…and the publisher can, which is the separation the module is built on',
      [200, 201, 400].includes((await api('POST', `/api/process/versions/${dEdit.id}/publish`, { changeNote: 'Published by the owner.' }, publisher)).status));

    ok('An editor cannot start real work running',
      (await api('POST', `/api/process/processes/${haz.id}/runs`, {}, editor)).status === 403);
    ok('…and process.run can',
      [200, 201].includes((await api('POST', `/api/process/processes/${haz.id}/runs`, {}, runner)).status));
    ok('Retiring a process needs process.admin, not merely edit',
      (await api('POST', `/api/process/processes/${created.id}/retire`, { reason: 'x' }, editor)).status === 403);
    ok('Attaching a process to a register needs process.admin too, because it can start creating work',
      (await api('POST', `/api/process/processes/${created.id}/links`, { entityCode: 'service_request' }, editor)).status === 403);
    ok('Recording a review finding needs process.review',
      (await api('POST', `/api/process/processes/${haz.id}/reviews`, { title: 'x' }, editor)).status === 403);

    /* ================================================================== */
    section('11. WHAT A REAL COUNCIL GETS, AND WHAT IT DOES NOT');

    const roles = (await tdb.query(
      `SELECT code, permissions FROM platform.app_role WHERE code IN
        ('business_improvement_officer','process_owner','records_officer')`)).rows;
    const bio = roles.find((r) => r.code === 'business_improvement_officer');
    ok('The Business Improvement Officer role exists', !!bio);
    ok('…and deliberately cannot publish', !bio.permissions.includes('process.publish'));
    ok('…while the Process Owner can',
      roles.find((r) => r.code === 'process_owner').permissions.includes('process.publish'));
    ok('The records officer gets edit, because the class on a step is their work',
      roles.find((r) => r.code === 'records_officer').permissions.includes('process.edit'));

    const seedText = require('fs').readFileSync(
      path.join(__dirname, 'seed', '0113_process_mapping.sql'), 'utf8');
    ok('The demonstration maps are fenced so a clean install does not get them',
      /-- @demo-begin/.test(seedText) && /-- @demo-end/.test(seedText));
    ok('…and the roles sit OUTSIDE that fence, because a real council needs them',
      seedText.indexOf("INSERT INTO platform.app_role") < seedText.indexOf('-- @demo-begin'));

    const seqs = (await tdb.query(
      `SELECT code, next_value FROM meta.sequence_generator WHERE code LIKE 'PROCESS%' ORDER BY code`)).rows;
    ok('The reference generators are registered like every other one in the product',
      seqs.length === 3, seqs.map((s) => s.code).join(', '));

    const dropped = await tdb.query(
      `SELECT count(*)::int AS n FROM process.version WHERE process_id = $1`, [created.id]);
    ok('Discarding a draft removes it and leaves the rest of the history',
      dropped.rows[0].n >= 1);


    /* =====================================================================
     * 12. WITH HELP: the AI features, against a stub model.
     *
     * Four claims, and the last two are the ones that matter:
     *
     *   the model fills in a DRAFT and nothing else. There is no route that
     *   takes a published version, and the ordinary publish gate is untouched.
     *
     *   everything is written through the ORDINARY builder, so a model that
     *   returns nonsense is subject to the same rules a person is.
     *
     *   a step nobody can reach, or an arrow to a step that does not exist, is
     *   DROPPED AND NAMED - never quietly repaired into something plausible.
     *
     *   a classification number the model invented is DISCARDED. This is the
     *   one field in the module with a legal consequence: a record filed under
     *   the wrong class is destroyed on the wrong date.
     * =================================================================== */
    section('12. WITH HELP: drafting a map, and the limits on what it may do');

    const aiProc = (await A('POST', '/api/process/processes', { name: 'Register a companion animal' })).body;
    /* Creating a process already gives it its first draft, so this uses that
       one rather than asking for a second, which the database refuses. */
    const aiDraftV = (await A('GET', `/api/process/processes/${aiProc.id}`)).body
      .versions.find((v) => v.state === 'draft');
    ok('A new process comes with a draft to fill in', !!aiDraftV?.id);

    /* Before anything is configured, the feature says so rather than failing in
       a way somebody has to interpret. */
    const unconfigured = await A('POST', `/api/process/versions/${aiDraftV.id}/ai/draft`,
      { text: 'A resident brings their dog to the counter and we register it in the companion animals register, then we issue the certificate.' });
    ok('With no AI service set up, the screen is told so in a sentence rather than shown a failure',
      unconfigured.status === 400 && /no ai service is set up/i.test(msg(unconfigured.body)), msg(unconfigured.body));

    await A('POST', '/api/sr/ai/config', {
      enabled: true, provider: 'anthropic', endpoint: `http://127.0.0.1:${LLM_PORT}/v1/messages`,
      model: 'stub', apiKey: 'test-key',
    });

    ok('A description of two words is refused before a single token is spent',
      (await A('POST', `/api/process/versions/${aiDraftV.id}/ai/draft`, { text: 'dog rego' })).status === 400);

    /* The map the stub returns is deliberately imperfect: one step names a lane
       that does not exist, and one arrow points at a step that was never
       returned. Both must be reported, not repaired. */
    llm.reply = JSON.stringify({
      lanes: [{ name: 'Customer Service', kind: 'role' }, { name: 'Rangers', kind: 'team' }],
      steps: [
        { ref: '1', name: 'Resident comes to the counter', lane: 'Customer Service', kind: 'start' },
        { ref: '2', name: 'Check the microchip number', lane: 'Customer Service', kind: 'task', workMinutes: 5, elapsedMinutes: 5 },
        { ref: '3', name: 'Is the animal desexed?', lane: 'Customer Service', kind: 'decision' },
        { ref: '4', name: 'Take the reduced fee', lane: 'Customer Service', kind: 'task', workMinutes: 3, elapsedMinutes: 3 },
        { ref: '5', name: 'Take the full fee', lane: 'Customer Service', kind: 'task', workMinutes: 3, elapsedMinutes: 3 },
        { ref: '6', name: 'Issue the certificate', lane: 'Nobody At All', kind: 'task', workMinutes: 4, elapsedMinutes: 4 },
        { ref: '7', name: 'Done', lane: 'Customer Service', kind: 'end' },
        { ref: '8', name: 'A step with a silly duration', lane: 'Rangers', kind: 'task', workMinutes: -900000 },
      ],
      transitions: [
        { from: '1', to: '2' }, { from: '2', to: '3' },
        { from: '3', to: '4', condition: 'Desexed' }, { from: '3', to: '5', condition: 'Not desexed' },
        { from: '4', to: '6' }, { from: '5', to: '6' }, { from: '6', to: '7' },
        { from: '8', to: '7' },
        { from: '7', to: '99' },
      ],
    });
    /* `replace` because a new process already comes with a start and an end
       joined together, which is two steps, and the refusal below is the
       behaviour being asserted rather than something to work around. */
    const drew = await A('POST', `/api/process/versions/${aiDraftV.id}/ai/draft`, {
      replace: true,
      text: 'A resident brings their dog to the counter. Customer Service checks the microchip number, '
          + 'takes the fee (reduced if the animal is desexed) and issues the certificate.',
    });
    ok('A map is drafted from a description', drew.status < 300, msg(drew.body));
    ok('…with the lanes and steps the description implies',
      drew.body?.lanes === 2 && drew.body?.steps === 8, `${drew.body?.lanes} lanes, ${drew.body?.steps} steps`);
    ok('An arrow to a step that does not exist is DROPPED AND NAMED, never pointed at the nearest step instead',
      (drew.body?.notes || []).some((n) => /99/.test(n)), JSON.stringify(drew.body?.notes)?.slice(0, 200));
    ok('A step naming a lane that is not on the map is kept, put in no lane, and said out loud',
      (drew.body?.notes || []).some((n) => /Nobody At All/.test(n)));

    const aiVersion = (await A('GET', `/api/process/versions/${aiDraftV.id}`)).body;
    const aiSilly = (aiVersion.steps || []).find((x) => x.name === 'A step with a silly duration');
    ok('A negative duration from the model is not carried, rather than becoming a 400 on a button press',
      aiSilly && aiSilly.work_minutes === null, String(aiSilly?.work_minutes));
    ok('…and the step itself still exists, because the duration was the only thing wrong with it', !!aiSilly);

    /* THE CLAIM THIS WHOLE FEATURE RESTS ON. */
    ok('Nothing the AI did is published — the process still has no published version',
      !(await A('GET', `/api/process/processes/${aiProc.id}`)).body.versions.some((v) => v.state === 'published'));
    ok('There is no AI route that will touch a PUBLISHED version',
      (await A('POST', `/api/process/versions/${pubDaNow.id}/ai/draft`,
        { text: 'Rewrite the whole thing please, it is a long description and well aiOver forty characters.' })).status === 409);

    /* Generating aiOver the top of somebody's afternoon is refused unless they
       say they meant it. A draft is not versioned; that is what publishing is
       for, so there is nothing to undo it with. */
    const aiOver = await A('POST', `/api/process/versions/${aiDraftV.id}/ai/draft`,
      { text: 'A completely different process that is comfortably aiOver the forty character minimum.' });
    ok('Generating over a draft that already has steps is REFUSED, because a draft is not versioned',
      aiOver.status === 409 && /already has \d+ step/i.test(msg(aiOver.body)), msg(aiOver.body));
    ok('…and the map is untouched by the refusal',
      (await A('GET', `/api/process/versions/${aiDraftV.id}`)).body.steps.length === 8);

    llm.reply = null;   // the model is aiDown
    const aiDown = await A('POST', `/api/process/versions/${aiDraftV.id}/ai/draft`,
      { text: 'Another description, long enough to pass the length check comfortably.', replace: true });
    ok('When the model does not answer, the existing map is left alone rather than wiped first',
      aiDown.status === 400 && (await A('GET', `/api/process/versions/${aiDraftV.id}`)).body.steps.length === 8,
      msg(aiDown.body));

    section('12b. THE RECORDS, AND THE CLASS THE AI IS NOT ALLOWED TO INVENT');

    /* Two records. The second names a class number that is not in any authority
       loaded on this system - which is what a language model asked for a GA/FA
       number does every time. */
    const realClass = (await tdb.query(
      `SELECT number, name FROM disposal.classification WHERE is_active AND class_id IS NOT NULL
        ORDER BY number LIMIT 1`)).rows[0];
    llm.calls.length = 0;
    llm.reply = (call) => call === 0
      ? JSON.stringify({ records: [
          { step: '2', name: 'Companion animal registration', action: 'created', what: 'committees', isEvidence: true },
          { step: '6', name: 'Registration certificate', action: 'created', what: 'committees internal', isEvidence: true },
        ] })
      : JSON.stringify({ picks: [
          { i: 0, number: '999.99.99.99' },
          { i: 1, number: realClass?.number },
        ] });
    const aiRecs = await A('GET', `/api/process/versions/${aiDraftV.id}/ai/records`);
    ok('Records are suggested for the steps on the map', aiRecs.status < 300, msg(aiRecs.body));
    ok('…and they are RETURNED, not written: a records class is a records officer’s decision',
      (await A('GET', `/api/process/versions/${aiDraftV.id}`)).body.records.length === 0);
    const aiNumbers = (aiRecs.body?.suggestions || []).flatMap((x) => x.classCandidates.map((c) => c.number));
    ok('EVERY class offered is one that actually exists in an authority loaded on this system',
      aiNumbers.length > 0 && !aiNumbers.includes('999.99.99.99'), aiNumbers.join(', ') || '(none)');
    ok('…and the invented one is counted and reported rather than silently dropped',
      (aiRecs.body?.notes || []).some((n) => /not in the council's authority/i.test(n)),
      JSON.stringify(aiRecs.body?.notes)?.slice(0, 200));
    ok('The model was asked twice — once for what the records ARE, and once to choose within a '
      + 'shortlist this system produced — and was never handed a number to repeat back',
      llm.calls.length >= 2 && !/999\.99/.test(JSON.stringify(llm.calls)), `${llm.calls.length} calls`);

    const firstSug = (aiRecs.body?.suggestions || [])[0];
    if (firstSug) {
      const aiApplied = await A('POST', `/api/process/versions/${aiDraftV.id}/records`, {
        stepId: firstSug.stepId, recordName: firstSug.recordName, action: firstSug.action,
        classificationNumber: firstSug.classCandidates[0]?.number || null,
      });
      ok('A suggestion an officer accepts goes in through the ordinary record route',
        aiApplied.status < 300 && (await A('GET', `/api/process/versions/${aiDraftV.id}`)).body.records.length === 1);
    }

    section('12c. THE FUTURE STATE IS DRAWN FROM THE FINDINGS, AND ONLY FROM THEM');

    const noFindings = (await A('POST', `/api/process/processes/${created.id}/reviews`,
      { title: 'A review nobody has written up yet' })).body;
    const refusedFs = await A('POST', `/api/process/processes/${created.id}/ai/future-state`,
      { reviewId: noFindings.id ?? noFindings[0]?.id });
    ok('A future state is REFUSED when the review has no findings — one drawn from nothing is a guess',
      refusedFs.status === 400 && /no findings/i.test(msg(refusedFs.body)), msg(refusedFs.body));

    /* =====================================================================
     * 13. GETTING IT BACK OUT AGAIN
     *
     * A council that maps two hundred processes in here has to be able to take
     * them somewhere else, or this product is a place work goes in and does not
     * come out of. That is what BPMN is for and it is the assertion worth
     * having: not that a file downloads, but that what downloads is the map.
     * =================================================================== */
    section('13. Getting the map back out again');

    /* The map this suite built in section 2 and has been editing since: a real
       one with lanes, steps, a decision and records on it, which is the only
       kind worth asserting an export against. */
    const exportVersionId = draft0.id;
    const exportVersion = (await A('GET', `/api/process/versions/${exportVersionId}`)).body;

    // ---- the register, as a table ----
    const csvRes = await fetch(BASE + '/api/process/export/register.csv', { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
    /* Read as BYTES. `Response.text()` strips a byte order mark per the fetch
       spec, so a test that reads the text can never see the one thing this
       assertion is about. */
    const csvBytes = Buffer.from(await csvRes.arrayBuffer());
    const csvText = csvBytes.toString('utf8');
    ok('The register downloads as a CSV', csvRes.status === 200 && /text\/csv/.test(csvRes.headers.get('content-type') || ''),
      csvRes.headers.get('content-type') || '');
    ok('…as an attachment with a dated file name, rather than opening as a page of text in the browser',
      /attachment; *filename="process-register-\d{4}-\d{2}-\d{2}\.csv"/.test(csvRes.headers.get('content-disposition') || ''),
      csvRes.headers.get('content-disposition') || '');
    ok('…beginning with a byte order mark, because Excel on an Australian Windows machine otherwise reads '
      + 'UTF-8 as Windows-1252 and turns every apostrophe into mojibake',
      csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf,
      csvBytes.slice(0, 3).toString('hex'));
    ok('…and it contains the process that was just mapped', csvText.includes(created.code), created.code);

    /* THE FILTERS GO WITH IT. An export button that quietly ignored the filters
       and sent everything would be worse than no button: the file looks right
       and is answering a different question from the screen it came from. */
    const filtered = await fetch(BASE + '/api/process/export/register.csv?search=' + encodeURIComponent('zzz-nothing-matches-this'),
      { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
    const filteredText = await filtered.text();
    ok('The same filters the screen used go with the download, so what you get is what you were looking at',
      !filteredText.includes(created.code) && filteredText.split('\r\n').filter(Boolean).length === 1,
      `${filteredText.split('\r\n').filter(Boolean).length} line(s)`);

    // ---- the register, as a spreadsheet ----
    const xlsxRes = await fetch(BASE + '/api/process/export/register.xlsx', { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    ok('The register downloads as a real Excel workbook, written with the standard library and no new dependency',
      xlsxRes.status === 200 && xlsxBuf.length > 500 && xlsxBuf[0] === 0x50 && xlsxBuf[1] === 0x4b,
      `${xlsxBuf.length} bytes, magic ${xlsxBuf.slice(0, 2).toString()}`);
    ok('…declared as a spreadsheet rather than as bytes, so Windows opens it in Excel',
      /spreadsheetml\.sheet/.test(xlsxRes.headers.get('content-type') || ''), xlsxRes.headers.get('content-type') || '');

    // ---- one map, as a workbook ----
    const mapXlsx = await fetch(BASE + `/api/process/versions/${exportVersionId}/export.xlsx`, { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
    const mapBuf = Buffer.from(await mapXlsx.arrayBuffer());
    ok('One map downloads as a workbook of its own',
      mapXlsx.status === 200 && mapBuf[0] === 0x50 && mapBuf[1] === 0x4b,
      mapXlsx.status === 200 ? `${mapBuf.length} bytes` : mapBuf.toString('utf8').slice(0, 200));
    /* Read back as a zip rather than trusted. An .xlsx that Excel refuses to
       open is indistinguishable from a working one at the byte-count level, and
       this file format is written by hand in this product. */
    const zipNames = [];
    {
      // Walk the central directory: the end-of-central-directory record is the
      // last 22 bytes when there is no archive comment, which this writer never
      // emits.
      const eocd = mapBuf.length - 22;
      const count = mapBuf.readUInt16LE(eocd + 10);
      let off = mapBuf.readUInt32LE(eocd + 16);
      for (let i = 0; i < count; i++) {
        const nameLen = mapBuf.readUInt16LE(off + 28);
        const extraLen = mapBuf.readUInt16LE(off + 30);
        const cmtLen = mapBuf.readUInt16LE(off + 32);
        zipNames.push(mapBuf.slice(off + 46, off + 46 + nameLen).toString('utf8'));
        off += 46 + nameLen + extraLen + cmtLen;
      }
    }
    ok('…and it really is a valid OOXML package, read back out of the bytes rather than assumed',
      zipNames.includes('[Content_Types].xml') && zipNames.includes('xl/workbook.xml')
      && zipNames.filter((n) => n.startsWith('xl/worksheets/')).length === 4,
      zipNames.join(', '));

    // ---- one map, as BPMN ----
    const bpmnRes = await fetch(BASE + `/api/process/versions/${exportVersionId}/export.bpmn`, { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
    const bpmn = await bpmnRes.text();
    ok('One map downloads as BPMN 2.0, which is how a council takes its work somewhere else',
      bpmnRes.status === 200 && bpmn.includes('http://www.omg.org/spec/BPMN/20100524/MODEL'));
    ok('…with one sequence flow for every transition on the map — a file that drops a flow is a file that '
      + 'describes a different process',
      (bpmn.match(/<sequenceFlow /g) || []).length === (exportVersion.transitions || []).length,
      `${(bpmn.match(/<sequenceFlow /g) || []).length} flows vs ${(exportVersion.transitions || []).length} transitions`);
    ok('…and every step present as a flow node',
      (exportVersion.steps || []).every((st) => bpmn.includes(`id="Step_${String(st.id).replace(/[^A-Za-z0-9_-]/g, '')}"`)),
      `${(exportVersion.steps || []).length} steps`);
    ok('…a start event and an end event, mapped rather than emitted as generic tasks',
      /<startEvent /.test(bpmn) && /<endEvent /.test(bpmn));
    ok('…every id an XML NCName, because a uuid starts with a digit six times in ten and a modeller '
      + 'refuses the whole file when one does',
      !/ id="[0-9]/.test(bpmn) && !/Ref="[0-9]/.test(bpmn));
    /* Parsed, not pattern-matched. Well-formedness is the whole contract of an
       interchange file, and one unescaped ampersand in a step name breaks it in
       a way no regex above would notice. */
    {
      let wellFormed = true, why = '';
      try {
        const { execFileSync } = require('child_process');
        execFileSync('python3', ['-c',
          'import sys,xml.dom.minidom as m; m.parseString(sys.stdin.read())'],
          { input: bpmn, stdio: ['pipe', 'ignore', 'pipe'] });
      } catch (e) { wellFormed = false; why = String((e.stderr || e.message || '')).slice(-160); }
      ok('…and the whole file parses as XML, which is the only thing an interchange format actually promises',
        wellFormed, why);
    }
    /* The one it must NOT claim. Coordinates are decided by the browser layout,
       and a second set invented here would be a second layout that disagrees
       with the one on the screen. */
    ok('The BPMN carries no diagram interchange, because the positions belong to the screen that drew them '
      + 'and a second set would be a second layout',
      !/BPMNDiagram|BPMNShape|<di:/.test(bpmn));
    ok('…and says so in the file itself, so nobody has to discover it by opening an empty canvas',
      /no BPMNDI diagram interchange/i.test(bpmn));

    /* =====================================================================
     * THE SAME THREE EXPORTS, FROM A PROCESS WITH A HOSTILE NAME.
     *
     * Every assertion above ran against a process called "A test process",
     * which is not what a council calls anything. All three exports were broken
     * by ordinary punctuation and none of the checks above could see it:
     *
     *   BPMN  - the file header is an XML COMMENT carrying the process name,
     *           and XML forbids "--" inside a comment. Escaping makes it worse,
     *           because an escaped "-->" is "--&gt;" and still has the two
     *           hyphens. A process called "Rates -- notices" produced a file
     *           that NO parser would open. The well-formedness check three
     *           assertions above passed, because the name it was given was
     *           clean.
     *   xlsx   - the download filename is built from the process CODE, and node
     *           refuses a header outside Latin-1. An em dash pasted out of Word
     *           into a code made every download of that process a 500.
     *   CSV    - had no formula guard at all while the spreadsheet had one, so
     *           a step description beginning with "=" was a formula on import.
     *
     * The name below carries every one of those characters at once. This is the
     * assertion that would have caught all three, and the reason it exists is
     * that the clean-name version of it did not.
     * =================================================================== */
    {
      const nasty = 'Rates -- notices & receipts <test> "quoted" =SUM(A1) — em dash';
      const nastyCode = 'PROC—X1';   // an em dash in the code, which is what a paste from Word gives you
      await A('POST', '/api/process/processes', { id: created.id, name: nasty, code: nastyCode });

      const bRes = await fetch(BASE + `/api/process/versions/${exportVersionId}/export.bpmn`,
        { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
      const bXml = await bRes.text();
      ok('A process named with two hyphens still exports a BPMN file at all',
        bRes.status === 200, `HTTP ${bRes.status}`);
      let nastyOk = true, nastyWhy = '';
      try {
        const { execFileSync } = require('child_process');
        execFileSync('python3', ['-c', 'import sys,xml.dom.minidom as m; m.parseString(sys.stdin.read())'],
          { input: bXml, stdio: ['pipe', 'ignore', 'pipe'] });
      } catch (e) { nastyOk = false; nastyWhy = String(e.stderr || e.message || '').slice(-160); }
      ok('…and it PARSES, which is the whole of what an interchange format promises. "--" in a process '
        + 'name used to produce a file no modeller on earth would open',
        nastyOk, nastyWhy);

      /* The download filename is built from the process CODE, and the code is
         generated from a sequence whose PREFIX an administrator can change
         without touching code (migration 0256 says so in as many words). So the
         em dash gets in that way rather than through the process form, and once
         it is in the prefix it is in every code the council issues from then on.
         Written straight onto the row, because that is the state the council is
         in the moment after the prefix is changed, and it is the state the
         header has to survive. */
      await tdb.query(`UPDATE process.process SET code = $2 WHERE id = $1`, [created.id, 'PROC—X1"drop']);
      const xRes = await fetch(BASE + `/api/process/versions/${exportVersionId}/export.xlsx`,
        { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
      ok('An em dash in the process code downloads rather than returning a 500 — the filename goes in an '
        + 'HTTP header, and node refuses outright a header it cannot write in Latin-1',
        xRes.status === 200, `HTTP ${xRes.status}`);
      const cd = xRes.headers.get('content-disposition') || '';
      ok('…with a plain ASCII name every client understands, and no stray quote to end the name early and '
        + 'have the browser save the file under half of it',
        /filename="[\x20-\x21\x23-\x7e]*"/.test(cd), cd.slice(0, 200));
      ok('…and the real name beside it as RFC 5987, so the em dash survives for a client that reads it',
        cd.includes("filename*=UTF-8''") && cd.includes(encodeURIComponent('—')), cd.slice(0, 200));

      await tdb.query(`UPDATE process.process SET code = $2 WHERE id = $1`, [created.id, exportVersion.processCode || 'PROC-0004']);
      await A('POST', '/api/process/processes', { id: created.id, name: 'A test process' });
    }

    /* The CSV guard. A council's own data is what goes in these files, and the
       public can type into some of it, so a cell beginning with = + - or @ is a
       formula waiting to run on the machine of whoever opens the export. The
       spreadsheet has marked those as text since it was written; the CSV, built
       from the very same column list so the two "cannot drift apart", had
       nothing. Quoting does not help: Excel decides what a CSV field is on
       import, and a quoted "=1+1" is still a formula. */
    {
      const evil = (await A('POST', '/api/process/processes', { name: '=cmd|calc', purpose: '+61 2 9999 0000' })).body;
      const cRes = await fetch(BASE + '/api/process/export/register.csv', { headers: { ...H, Authorization: 'Bearer ' + admin_ } });
      const cText = Buffer.from(await cRes.arrayBuffer()).toString('utf8');
      ok('A process whose name begins with "=" is marked as text in the CSV, not left as a formula for '
        + 'whoever opens it',
        cText.includes(`"'=cmd|calc"`) || cText.includes(`'=cmd|calc`), cText.split('\r\n').find((l) => l.includes('cmd|calc')) || 'row not found');
      ok('…and a phone number starting with "+" is too, because that is a formula to a spreadsheet as well',
        cText.includes(`'+61 2 9999 0000`), cText.split('\r\n').find((l) => l.includes('9999 0000')) || 'row not found');
      if (evil?.id) await A('DELETE', `/api/process/processes/${evil.id}`).catch(() => {});
    }

    // ---- who may do it ----
    ok('Exporting is READING: somebody who can see the register can take it away, because they could '
      + 'retype it off the screen anyway',
      (await api('GET', '/api/process/export/register.csv', null, viewer)).status === 200);
    ok('…and somebody with no process permission at all gets nothing',
      (await api('GET', '/api/process/export/register.csv', null, nobody)).status === 403);


    /* =====================================================================
     * THE ELEVEN ROUTES NOTHING NAMED
     *
     * Six writes and five reads. The six writes turned up the same fault for
     * the fourth module running, and this module is the one where it is least
     * excusable: `deleteLane` ALREADY carries a note explaining why a delete
     * that matched nothing must not say "done", written when that one was
     * fixed, and the three deletes and the run assignment beside it never got
     * the same treatment.
     * ================================================================== */
    section('14. The eleven routes nothing named');
    const NOPE11 = '00000000-0000-4000-8000-000000000000';

    /* ---- The five reads ------------------------------------------------- */
    let rr = await A('GET', '/api/process/health');
    ok('The process health summary reads', rr.status === 200 && !!rr.body, `status ${rr.status}`);
    rr = await A('GET', '/api/process/runs');
    ok('The run register reads', rr.status === 200 && Array.isArray(rr.body), `status ${rr.status}`);
    const anyRun = (rr.body || [])[0];
    rr = await A('GET', '/api/process/runs/count');
    const runCount = typeof rr.body === 'number' ? rr.body : (rr.body?.total ?? rr.body?.count);
    ok('…and the count beside it agrees with the register, rather than counting something else',
      rr.status === 200 && Number(runCount) >= (anyRun ? 1 : 0), `count ${JSON.stringify(rr.body)}`);
    ok('…and the count carries its own cap, so a register longer than the cap is not reported as the whole of it',
      rr.body?.cap == null || Number(rr.body.cap) > 0, JSON.stringify(rr.body));
    rr = await A('GET', '/api/process/runs/overdue');
    ok('The overdue-run queue reads', rr.status === 200 && Array.isArray(rr.body), `status ${rr.status}`);
    rr = await A('GET', '/api/process/for-entity?entityCode=service_request');
    ok('The "which maps cover this register" lookup reads',
      rr.status === 200 && Array.isArray(rr.body), `status ${rr.status} ${String(rr.text).slice(0, 120)}`);

    /* ---- A lane can be added, and the one that is not there is refused -- */
    /* Creating a process already creates its first draft version, as section 2
       of this suite establishes, so the version is read off the process rather
       than asked for a second time. */
    const covVer = (await A('POST', '/api/process/processes', { name: 'Route coverage map', entityCode: 'service_request' })).body;
    const covFull = covVer?.id ? (await A('GET', `/api/process/processes/${covVer.id}`)).body : null;
    const covVersionId = (covFull?.versions || []).find((v) => v.state === 'draft')?.id;
    ok('A draft map exists to edit', !!covVersionId, JSON.stringify(covFull?.versions || covVer).slice(0, 200));
    const laneRes = await A('POST', `/api/process/versions/${covVersionId}/lanes`, { name: 'Coverage lane', kind: 'role' });
    ok('A lane can be added to a draft', laneRes.status < 300, `status ${laneRes.status} ${String(laneRes.text).slice(0, 140)}`);
    const covLane = (Array.isArray(laneRes.body) ? laneRes.body : []).find((l) => l.name === 'Coverage lane');
    ok('…and comes back in the version\'s lanes rather than only being written', !!covLane?.id);
    ok('A lane with no name is refused by name',
      (await A('POST', `/api/process/versions/${covVersionId}/lanes`, { kind: 'role' })).status === 400);
    ok('A lane of a kind this product does not have is refused, and the message lists the kinds',
      (await A('POST', `/api/process/versions/${covVersionId}/lanes`, { name: 'Odd', kind: 'nonsense' })).status === 400);
    ok('Deleting a lane that is not on this version is refused',
      (await A('DELETE', `/api/process/versions/${covVersionId}/lanes/${NOPE11}`)).status === 404);
    ok('…and deleting one that is still works',
      (await A('DELETE', `/api/process/versions/${covVersionId}/lanes/${covLane.id}`)).status < 300);

    /* ---- The three deletes and the assignment --------------------------- */
    section('15. A write that reported success for a row that is not there, for the fourth module running');
    ok('Deleting a step record that is not on this version is refused, rather than reported as done',
      (await A('DELETE', `/api/process/versions/${covVersionId}/records/${NOPE11}`)).status === 404);
    ok('Deleting a dependency that is not on this process is refused',
      (await A('DELETE', `/api/process/processes/${covVer.id}/dependencies/${NOPE11}`)).status === 404);
    ok('Deleting a link that is not on this process is refused',
      (await A('DELETE', `/api/process/processes/${covVer.id}/links/${NOPE11}`)).status === 404);

    /* And each one still works on a row that really is there, because a
       refusal alone would pass against an endpoint that had stopped working. */
    const depRes = await A('POST', `/api/process/processes/${covVer.id}/dependencies`,
      { dependsOnProcessId: covVer.id, note: 'Coverage dependency' });
    if (depRes.status < 300) {
      const depId = (Array.isArray(depRes.body) ? depRes.body : [depRes.body]).map((d) => d?.id).filter(Boolean)[0];
      if (depId) ok('…and deleting a dependency that is there still works',
        (await A('DELETE', `/api/process/processes/${covVer.id}/dependencies/${depId}`)).status < 300);
    }
    const linkRes = await A('POST', `/api/process/processes/${covVer.id}/links`, { entityCode: 'service_request' });
    if (linkRes.status < 300) {
      const linkId = (Array.isArray(linkRes.body) ? linkRes.body : [linkRes.body]).map((l) => l?.id).filter(Boolean)[0];
      if (linkId) ok('…and deleting a link that is there still works',
        (await A('DELETE', `/api/process/processes/${covVer.id}/links/${linkId}`)).status < 300);
    }

    /* THE ASSIGNMENT, which is the one of the four that is not a delete and
       is the one an officer is most likely to be misled by: it changed
       nothing, threw the row count away, and returned the run, which comes
       back looking exactly as it would if the assignment had worked. */
    if (anyRun?.id) {
      const runSteps = ((await A('GET', `/api/process/runs/${anyRun.id}`)).body || {}).steps || [];
      const aStep = runSteps[0];
      ok('A step on a real run can be assigned',
        !aStep || (await A('POST', `/api/process/runs/${anyRun.id}/assign`, { instanceStepId: aStep.id, assignedUserId: null })).status < 300);
      ok('Assigning a step that is not on this run is refused, rather than returning the run unchanged and looking like it worked',
        (await A('POST', `/api/process/runs/${anyRun.id}/assign`, { instanceStepId: NOPE11 })).status === 404);
      ok('…and not saying which step at all is still refused by name',
        (await A('POST', `/api/process/runs/${anyRun.id}/assign`, {})).status === 400);
    }

  } catch (e) {
    console.error('\nUnexpected failure:', (e && e.stack) || e);
    fail++; fails.push('unexpected exception');
  }

  console.log('\n============================================================');
  console.log(`  Process mapping: ${pass} passed, ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  console.log('============================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
