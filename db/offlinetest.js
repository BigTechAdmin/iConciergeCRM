/* =============================================================================
 * LGERP self-test — Offline-safe writes (server idempotency).
 * Builds a THROWAWAY database, starts the server, and proves the data-integrity
 * guarantee behind offline mode: a mutating request replayed with the same
 * Idempotency-Key executes ONCE. A flaky link (or the device outbox retrying a
 * queued write) can therefore never double-post. Also proves a different key is
 * a different action, and a deterministic 4xx is remembered (not retried into a
 * different outcome).
 *
 * Run:  node offlinetest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_offlinetest';
const PORT = 4142;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, extraHeaders = {}) {
  const r = await fetch(BASE + p, { method, headers: { ...H, ...extraHeaders }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t, replay: r.headers.get('idempotent-replay') };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const daniel = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0500'`)).rows[0].id;
    const shiftDto = { employeeId: daniel, workDate: '2026-09-14', startMin: 420, endMin: 900, breakMin: 30, role: 'Offline test', location: 'Depot' };
    const countShifts = async () => (await tdb.query(`SELECT count(*)::int n FROM property.roster_shift WHERE work_date='2026-09-14' AND role='Offline test'`)).rows[0].n;

    // ---------------------------------------------------------------------
    section('1. A replayed write executes exactly once');
    const KEY = 'idem-11111111-2222-3333-4444-555555555555';
    let r1 = await api('POST', '/api/roster/shifts', shiftDto, { 'Idempotency-Key': KEY });
    ok('First submission ok', (r1.status === 200 || r1.status === 201) && r1.body?.id, `status ${r1.status}`);
    const firstId = r1.body?.id;
    ok('First is not flagged a replay', r1.replay !== 'true', `replay=${r1.replay}`);
    ok('One shift exists', (await countShifts()) === 1, `got ${await countShifts()}`);

    // replay the SAME key several times (simulating the outbox retrying a write
    // whose response was lost on a flaky link)
    let replays = [];
    for (let i = 0; i < 3; i++) replays.push(await api('POST', '/api/roster/shifts', shiftDto, { 'Idempotency-Key': KEY }));
    ok('Every replay returns the SAME id', replays.every((r) => r.body?.id === firstId), JSON.stringify(replays.map((r) => r.body?.id)));
    ok('Replays are flagged Idempotent-Replay', replays.every((r) => r.replay === 'true'), JSON.stringify(replays.map((r) => r.replay)));
    ok('STILL only one shift in the DB (no double-post)', (await countShifts()) === 1, `got ${await countShifts()}`);
    // The stored key is NAMESPACED to the caller, not the bare header value.
    // An idempotency record hands its stored response body back to whoever
    // presents the key, so under the bare key a key was a bearer token for
    // somebody else's response — one resident presenting another's key was given
    // their record back, and their own write silently never ran. The lookup is
    // therefore by suffix, and the namespace itself is asserted below.
    const keyRow = (await tdb.query(
      `SELECT key, status, response_status AS rs FROM platform.idempotency_key WHERE key LIKE '%|' || $1`, [KEY])).rows[0];
    ok('Key recorded as completed', keyRow?.status === 'completed', JSON.stringify(keyRow));
    ok('…and stored against the person who made the call, never the bare key alone',
      /^u:[0-9a-f-]{36}\|/.test(String(keyRow?.key || '')) &&
      (await tdb.query(`SELECT count(*)::int n FROM platform.idempotency_key WHERE key=$1`, [KEY])).rows[0].n === 0,
      String(keyRow?.key));

    // ---------------------------------------------------------------------
    section('2. A different key is a different action');
    const r2 = await api('POST', '/api/roster/shifts', shiftDto, { 'Idempotency-Key': 'idem-99999999-8888-7777-6666-555555555555' });
    ok('Second key creates a new shift', r2.body?.id && r2.body.id !== firstId, `id ${r2.body?.id}`);
    ok('Now two shifts exist', (await countShifts()) === 2, `got ${await countShifts()}`);

    // ---------------------------------------------------------------------
    section('3. A write with NO key is unaffected (legacy behaviour)');
    const before = await countShifts();
    const r3 = await api('POST', '/api/roster/shifts', shiftDto);   // no key
    ok('Keyless write still works', (r3.status === 200 || r3.status === 201) && r3.body?.id);
    ok('Keyless writes are not deduped', (await countShifts()) === before + 1, `got ${await countShifts()}`);
    ok('No idempotency row was written for a keyless call',
      (await tdb.query(`SELECT count(*)::int n FROM platform.idempotency_key`)).rows[0].n === 2, 'expected 2 keyed rows');

    // ---------------------------------------------------------------------
    section('4. A deterministic rejection (4xx) is remembered, not retried into success');
    const BADKEY = 'idem-bad00000-0000-0000-0000-000000000000';
    const bad = { employeeId: daniel, workDate: '2026-09-15', startMin: 900, endMin: 500 };  // finish before start
    const b1 = await api('POST', '/api/roster/shifts', bad, { 'Idempotency-Key': BADKEY });
    ok('Invalid shift is rejected 400', b1.status === 400, `status ${b1.status}`);
    const b2 = await api('POST', '/api/roster/shifts', bad, { 'Idempotency-Key': BADKEY });
    ok('Replay of the rejection returns 400 again (stored)', b2.status === 400 && b2.replay === 'true', `status ${b2.status} replay ${b2.replay}`);

    // ---------------------------------------------------------------------
    section('5. DELETE is idempotent too');
    const delKey = 'idem-del00000-1111-2222-3333-444444444444';
    const d1 = await api('DELETE', `/api/roster/shifts/${firstId}`, undefined, { 'Idempotency-Key': delKey });
    ok('Delete ok', d1.status === 200, `status ${d1.status}`);
    const d2 = await api('DELETE', `/api/roster/shifts/${firstId}`, undefined, { 'Idempotency-Key': delKey });
    ok('Replayed delete returns the stored success (not a 404)', d2.status === 200 && d2.replay === 'true', `status ${d2.status} replay ${d2.replay}`);

    section('6. THE KEY IS MARKED DONE BEFORE THE CLIENT IS TOLD IT IS DONE');
    /* Every assertion above is a RACE unless the completion write is sequenced
     * into the response. It was written with rxjs `tap`, whose callback may be
     * declared async but is never awaited, so the response went back to the
     * client while the row still said 'processing'. An offline outbox replays
     * the instant the link returns, which is exactly that window, and the
     * replay was answered 409 on a write that had in fact finished. The release
     * gate caught it under load and it passed standalone, which is what a race
     * looks like.
     *
     * Timing cannot assert this reliably, so the shape is asserted instead: the
     * interceptor must sequence the completion into the stream, never fire it
     * from a tap. */
    /* Comments out, through the ONE shared lexer (db/stripcomments.js). The
       long note above is exactly the hazard: it describes the completion write
       and the tap() it must not be fired from, in the words the patterns below
       look for, and the interceptor's own header does the same. Read raw,
       `completionInsideTap` can be set by the prose explaining that it is not,
       and the check fails a correct interceptor; `hasCompletionWrite` can be set
       by prose alone, and the check passes over one that never writes. */
    const interceptorSrc = require('./stripcomments.js').code(require('fs').readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'common', 'idempotency.interceptor.ts'), 'utf8'));
    const hasCompletionWrite = /status='completed', response_status/.test(interceptorSrc);
    const completionInsideTap = /tap\(\s*\{[\s\S]*?status='completed'/.test(interceptorSrc);
    ok('The completion write is sequenced into the response, not fired from a tap',
      hasCompletionWrite && !completionInsideTap && /concatMap\(/.test(interceptorSrc),
      completionInsideTap ? 'the completion write is inside a tap() again' : 'concatMap');

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  OFFLINE-SAFE WRITES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Replayed writes are deduped — no double-posting.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
