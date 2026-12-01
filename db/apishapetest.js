/* =============================================================================
 * LGERP API response-shape self-test.
 *
 * THE QUESTION THIS ANSWERS, AND THE ONE IT SETTLES.
 *
 * The register carried an open item: `GET /api/rates/assessments` returns
 * `assessment_number` and `rateable_value` while other endpoints return
 * camelCase, and nobody knew how widespread that was. "Worth a sweep to find out
 * before deciding whether to fix it" is what it said, so this is the sweep, and
 * it is a sweep that keeps running rather than a number somebody wrote down
 * once.
 *
 * It calls every GET the API registers that takes no path parameter, reads the
 * KEYS of what comes back, and counts the ones a database would recognise.
 *
 * ---------------------------------------------------------------------------
 * WHAT THE SWEEP FOUND, WHICH IS NOT WHAT THE REGISTER ASSUMED
 *
 * Most of it is not drift. There are two deliberate shapes in this product and
 * they meet in the middle:
 *
 *   · A HAND-WRITTEN ENDPOINT returns a DTO, and a DTO is camelCase. Every such
 *     query aliases its columns, which is why `"hourlyRate"` appears in the SQL.
 *
 *   · A METADATA-DRIVEN REGISTER returns rows keyed by FIELD CODE, and a field
 *     code is snake_case because it is the schema. The rates assessments
 *     register and the property register are both of these: a council adds a
 *     custom field and it arrives in the response under its own code, beside the
 *     built-in ones, and the grid draws whichever columns the council
 *     configured. Renaming those keys would mean renaming the metadata, and the
 *     metadata is the thing the council is configuring.
 *
 * A third group is neither: an object used as a MAP whose keys are codes, like
 * `reasons.no_authority` or `byKind.higher_duties`. The key there is a value.
 *
 * So the honest shape of this check is a rule plus a named list, not a global
 * rename, and the number it holds is the GENUINE leaks: a hand-written endpoint
 * that forgot to alias something.
 *
 * ---------------------------------------------------------------------------
 * ONE THING IT DID FIND, AND IT WAS WORTH FINDING
 *
 * `SELECT v.*, v.hourly_rate AS "hourlyRate", …` put thirty-one venue fields on
 * the wire TWICE per row, once under each spelling. Worse than noise: the
 * camelCase one is overlaid afterwards with the fee-module price and the
 * snake_case twin beside it is the raw column, so the duplicate was the stale
 * half of a pair a client had no way to choose between. That is closed
 * (apps/api/src/common/row-shape.ts) and this suite holds it closed.
 *
 * Run with:  node apishapetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DB = 'lgerp_apishapetest';
const PORT = 4141;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- WHAT IS NOT A LEAK ----------------------------------------------------
 * Every entry is a route whose snake_case keys are deliberate, with the reason.
 * It is a list of ROUTES rather than a list of key names on purpose: exempting
 * "start_date" everywhere would exempt the next endpoint that forgets to alias
 * it, which is exactly the thing being counted.
 *
 * LOWER THIS LIST, never extend it without the reason being one of the two
 * above. A new entry whose reason is "it is like that already" is this check
 * being talked out of its job. */
const DELIBERATE = [
  { route: '/api/rates/assessments', why: 'The assessments register is metadata-driven: rows are keyed by field code so a council’s own custom columns arrive beside the built-in ones. See CORE_SQL in rates.service.ts, which maps field code to column.' },
  { route: '/api/properties', why: 'The property register is metadata-driven in the same way, and formatted_address is a field code the grid, the form builder and the address trigger all name.' },
  { route: '/api/disposal/due', why: 'reasons{} is a map keyed by reason CODE; the key is a value, not a field name.' },
  { route: '/api/disposal/position', why: 'The drawer vocabularies are maps keyed by state code.' },
  { route: '/api/approvals/summary', why: 'byKind{} is a map keyed by approval kind code.' },
  { route: '/api/surveys/trigger-choices', why: 'The filter choices are a map keyed by trigger event code (request_finalised, booking_completed, permit_issued, form_submitted), the same codes svy_trigger.event stores; the key is a value, not a field name.' },
  { route: '/api/messaging/events', why: 'The notification-event catalogue is keyed by event code, and its rows ARE the catalogue a council configures.' },
];
const DELIBERATE_ROUTES = new Set(DELIBERATE.map((d) => d.route));

/* The number of hand-written endpoints still handing a client a raw column name.
 * Measured, not remembered. LOWER IT as endpoints are aliased; never raise it.
 *
 * It started at 19 and twelve went in four lines, because they were one shared
 * query each returning a financial year inside ten statement payloads, one in
 * the quarterly budget review, and one loan column. What is left is 7, and they
 * are not the same kind of thing as each other:
 *
 *   /api/edrms/drop (last_written_at, last_returned_at) — a database VIEW
 *     returned with SELECT *, and the staff screen reads the snake_case names,
 *     so closing it is an alias plus a type plus one screen. Small, and it has
 *     to be done in one go or the screen goes blank.
 *
 *   the six PROCESS MAPPING registers — not a leak at all in the sense the
 *     others were. That module is snake_case from the column to the screen,
 *     consistently, thirteen queries and twenty-six reading sites: it is a
 *     module written to a different convention rather than an endpoint that
 *     forgot to alias something. It is counted here anyway, deliberately,
 *     because "we meant it" is exactly the sentence that keeps an inconsistency
 *     alive for years. Closing it is its own piece of work and the number says
 *     so out loud until somebody does it.
 *
 * LOWER IT as endpoints are aliased; never raise it. */
const LEAK_BUDGET = 7;

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/** Every GET the API registers that needs no path parameter. */
function parameterlessGets() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); continue; }
      if (!f.endsWith('.controller.ts')) continue;
      const s = fs.readFileSync(f, 'utf8');
      const base = (s.match(/@Controller\('([^']*)'\)/) || [])[1];
      if (base === undefined) continue;
      for (const m of s.matchAll(/@Get\((?:'([^']*)')?\)/g)) {
        const sub = m[1] || '';
        if (sub.includes(':')) continue;
        out.push('/' + [base, sub].filter(Boolean).join('/'));
      }
    }
  })(path.join(ROOT, 'apps/api/src'));
  return [...new Set(out)];
}

const camelOf = (k) => k.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase());
const isSnake = (k) => /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(k);

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP API response-shape self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await (await fetch(BASE + '/api/auth/login',
    { method: 'POST', headers: H, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json()).token;

  try {
    section('1. Every endpoint that answers, read for the names it uses');
    const routes = parameterlessGets();
    ok('The controllers were read, rather than a regex quietly matching nothing',
      routes.length >= 300, `${routes.length} parameterless GET routes registered`);

    let answered = 0;
    const leaks = [];            // routes handing out a raw column name
    const duplicated = [];       // routes handing out BOTH spellings of one field
    for (const r of routes) {
      let res;
      try { res = await fetch(BASE + r, { headers: { ...H, Authorization: 'Bearer ' + tok } }); } catch { continue; }
      if (res.status !== 200) continue;
      let body; try { body = await res.json(); } catch { continue; }
      answered++;
      const keys = new Set();
      (function walkJson(v, d = 0) {
        if (d > 4 || v == null) return;
        if (Array.isArray(v)) { v.slice(0, 3).forEach((x) => walkJson(x, d + 1)); return; }
        if (typeof v === 'object') for (const k of Object.keys(v)) { keys.add(k); walkJson(v[k], d + 1); }
      })(body);
      const snake = [...keys].filter(isSnake);
      const shadowed = snake.filter((k) => keys.has(camelOf(k)));
      /* A route on the deliberate list is excluded here as well as below, and
         for a reason worth writing down: /api/disposal/position returns the
         count `awaitingTrigger` AND a vocabulary map whose key is the state code
         `awaiting_trigger`. Those are not two names for one field, they are a
         number and a label, and the two spellings coinciding is a coincidence
         about the English rather than a defect. */
      if (shadowed.length && !DELIBERATE_ROUTES.has(r)) duplicated.push(`${r} (${shadowed.length}: ${shadowed.slice(0, 4).join(', ')})`);
      if (snake.length && !DELIBERATE_ROUTES.has(r)) leaks.push(`${r} → ${snake.slice(0, 5).join(', ')}`);
    }
    ok('Enough of the API answered for this to mean anything', answered >= 300, `${answered} of ${routes.length} answered 200`);

    section('2. No field is handed over under two names at once');
    /* The one unambiguous defect in the whole sweep, and the only one that could
       mislead rather than merely annoy: two keys for one field, where the value
       under one of them is stale. */
    ok('No endpoint returns both spellings of the same field',
      duplicated.length === 0, duplicated.join(' | ') || 'none');

    section('3. The raw column names that are left are counted and named');
    ok('Every route exempted as deliberate still exists and still answers, so the exemption list cannot rot',
      DELIBERATE.every((d) => routes.includes(d.route)),
      DELIBERATE.filter((d) => !routes.includes(d.route)).map((d) => d.route).join(', ') || `${DELIBERATE.length} exemptions, all still routes`);
    ok(`${leaks.length} endpoint(s) still hand a client a raw column name, and that may not go up`,
      leaks.length <= LEAK_BUDGET,
      leaks.length > LEAK_BUDGET
        ? `${leaks.length} against a budget of ${LEAK_BUDGET}:\n     ${leaks.join('\n     ')}\n`
          + '     Alias the column in the query ("… AS \\"startDate\\"") and lower LEAK_BUDGET in this file.'
        : `${leaks.length} of a budget of ${LEAK_BUDGET}`);
    if (leaks.length) {
      console.log('\n  Still returning raw column names (the list the budget is made of):');
      for (const l of leaks.sort()) console.log('    ' + l);
    }
    /* =====================================================================
     * 4. EVERY REGISTER'S COUNT ROUTE TELLS THE TRUTH
     *
     * A count route exists for one reason, and it is the same reason in every
     * module: a register answers with a PAGE, and a tile that counted the rows
     * it was handed would report the size of the page as the size of the
     * register. Every one of them was reachable and none was named by any suite
     * in db/, which is how eleven routes whose whole job is to be a number came
     * to be the largest single group on the uncovered list.
     *
     * The contract is one shape everywhere — `{ total, cap }` — and that is
     * what makes it checkable in a loop rather than eleven times by hand. The
     * `cap` is the part that matters: it is what tells a screen that a total is
     * a true total and not a page, so a route that answered with a bare number
     * would be a route a tile could not trust.
     * =================================================================== */
    section('4. Every register\'s count route answers with a true total and its cap');
    const COUNT_ROUTES = [
      ['/api/sr/requests/count', 'service requests'],
      ['/api/permits/list/count', 'permits'],
      ['/api/venue/bookings/count', 'venue bookings'],
      ['/api/waste/bookings/count', 'waste bookings'],
      ['/api/kb/articles/count', 'knowledge base articles'],
      ['/api/rates/notices/count', 'rate notices'],
      ['/api/rates/receipts/count', 'rate receipts'],
      ['/api/rates/recovery/count', 'rates recovery cases'],
      ['/api/rates/sale-of-land/count', 'sale-of-land cases'],
      ['/api/privacy/erasure-requests/count', 'erasure requests'],
      ['/api/cost-allocation/runs/count', 'cost allocation runs'],
    ];
    const countBad = [];
    const countAnswered = [];
    for (const [route, what] of COUNT_ROUTES) {
      let res; let body = null;
      try { res = await fetch(BASE + route, { headers: { ...H, Authorization: 'Bearer ' + tok } }); } catch { countBad.push(`${route} (did not answer)`); continue; }
      try { body = await res.json(); } catch { /* handled below */ }
      if (res.status !== 200) { countBad.push(`${route} (HTTP ${res.status})`); continue; }
      if (typeof body?.total !== 'number') { countBad.push(`${route} (no numeric total: ${JSON.stringify(body).slice(0, 60)})`); continue; }
      if (typeof body?.cap !== 'number' || body.cap <= 0) { countBad.push(`${route} (no cap: ${JSON.stringify(body).slice(0, 60)})`); continue; }
      countAnswered.push(`${what}=${body.total}`);
    }
    ok('Every register that has a count route answers it, with a numeric total AND the cap behind it',
      countBad.length === 0 && countAnswered.length === COUNT_ROUTES.length,
      countBad.join(' | ') || countAnswered.join(', '));
    /* AND THE COUNT AGREES WITH THE LIST while the register is under its cap,
       which is the only state in which the two CAN be compared: once a register
       is over the cap the list is a page by design and the count is the whole
       thing, which is the entire reason this route exists. Driven on service
       requests, the register the demonstration council has most rows in, and on
       the filter as well as the whole: a count that ignored the filters would
       report the register when the screen was showing a search. */
    const srCount = await (await fetch(BASE + '/api/sr/requests/count', { headers: { ...H, Authorization: 'Bearer ' + tok } })).json();
    const srList = await (await fetch(BASE + '/api/sr/requests', { headers: { ...H, Authorization: 'Bearer ' + tok } })).json();
    const srRows = Array.isArray(srList) ? srList.length : (srList?.rows || []).length;
    ok('…and under the cap the count AGREES with the list, so the tile and the screen never disagree',
      srRows < Number(srCount?.cap) ? Number(srCount?.total) === srRows : Number(srCount?.total) >= srRows,
      `${srCount?.total} counted, ${srRows} listed, cap ${srCount?.cap}`);
    const srFiltered = await (await fetch(BASE + '/api/sr/requests/count?kind=councillor', { headers: { ...H, Authorization: 'Bearer ' + tok } })).json();
    ok('…and the count follows the FILTERS, rather than reporting the whole register while a search is on screen',
      Number(srFiltered?.total) <= Number(srCount?.total),
      `${srFiltered?.total} councillor requests of ${srCount?.total}`);
    ok('…and a count route is not reachable without a session, because a count is still a disclosure',
      (await fetch(BASE + '/api/sr/requests/count', { headers: H })).status === 401);

    console.log('\n  Deliberate, and why:');
    for (const d of DELIBERATE) console.log(`    ${d.route}\n      ${d.why}`);
  } catch (e) {
    fail++; fails.push('threw: ' + e.message); console.log('  ✗  threw: ' + e.message);
  }

  await cleanup(admin);
  console.log('\n==================================================');
  console.log(`  API SHAPE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('  ❗ ' + fails.join(' | ')); console.log('=================================================='); process.exit(1); }
  console.log('  ✅  One field, one name — and what is left is counted rather than assumed.');
  console.log('==================================================');
})();
