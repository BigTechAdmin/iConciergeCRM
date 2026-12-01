/* =============================================================================
 * LGERP — load test.
 *
 * Everything else in db/ proves LGERP is CORRECT. This measures whether it is
 * fast enough, at the size and concurrency the council actually has, against a
 * database loaded with realistic volume. It is deliberately NOT part of the
 * release gate: it takes minutes, it needs a big database, and its answer is a
 * set of numbers to read rather than a pass/fail on a code change.
 *
 * The mix matters more than the totals. 400 staff and 100,000 residents do not
 * produce one workload, they produce two very different ones, and the staff side
 * is the heavier per user:
 *
 *   staff   register grids (customers, properties), service-request lists and
 *           detail, address typeahead — every one of them a filtered read over
 *           the largest tables in the system
 *   resident "my requests", "my properties", account, address typeahead — small
 *           per call, but from a much larger population
 *
 * Usage:
 *   1. Build a loaded database (throwaway):
 *        createdb lgerp_loadtest
 *        DATABASE_URL=postgres://…/lgerp_loadtest node db/run.js migrate
 *        DATABASE_URL=postgres://…/lgerp_loadtest node db/run.js seed
 *        DATABASE_URL=postgres://…/lgerp_loadtest node db/genroll.js 100000
 *        DATABASE_URL=postgres://…/lgerp_loadtest node db/genresidents.js 100000 250000
 *   2. Start the API against it (a normal production start, not the dev server).
 *   3. Run:
 *        BASE=http://127.0.0.1:3000 STAFF=40 RESIDENTS=120 SECONDS=60 node db/loadtest.js
 *
 * STAFF/RESIDENTS are CONCURRENT REQUEST STREAMS, not seats. A council with 400
 * staff logged in does not produce 400 simultaneous requests — people read the
 * screen between clicks. Start from the request rate you measure in production
 * (or estimate at roughly one request per user per 10–20 seconds of active use)
 * and set these to match; 40 staff streams is already a busy 400-seat council.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const COUNCIL = process.env.LGERP_COUNCIL || 'DEMO';
const STAFF = Number(process.env.STAFF || 20);
const RESIDENTS = Number(process.env.RESIDENTS || 60);
const SECONDS = Number(process.env.SECONDS || 30);
const WARMUP = Number(process.env.WARMUP_SECONDS || 5);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL };

const samples = new Map();          // label -> number[] of durations in ms
const errors = new Map();           // label -> count
let stop = false;

function record(label, ms, bad) {
  let arr = samples.get(label);
  if (!arr) { arr = []; samples.set(label, arr); }
  arr.push(ms);
  if (bad) errors.set(label, (errors.get(label) ?? 0) + 1);
}

async function call(label, path, tok, init = {}) {
  const t0 = Date.now();
  let bad = false;
  try {
    const r = await fetch(BASE + path, {
      ...init,
      headers: { ...H, ...(tok ? { Authorization: 'Bearer ' + tok } : {}), ...(init.headers || {}) },
    });
    // Drain the body: a response whose body is never read is not a completed
    // request, and leaving them undrained understates latency dramatically.
    await r.arrayBuffer();
    bad = !r.ok;
  } catch {
    bad = true;
  }
  record(label, Date.now() - t0, bad);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

/** One staff member, looping through a realistic screen sequence. */
async function staffStream(tok, seed) {
  const suburbs = ['ken', 'pop', 'bri', 'geo', 'wal'];
  while (!stop) {
    const s = suburbs[seed % suburbs.length];
    await call('staff: customer register (filtered)', `/api/grid/ALL_CUSTOMERS?page=1&pageSize=25&f_full_name=${s}`, tok);
    if (stop) break;
    await call('staff: property register', `/api/grid/ALL_PROPERTIES?page=${1 + (seed % 5)}&pageSize=25`, tok);
    if (stop) break;
    await call('staff: service request list', '/api/sr/requests?scope=all&limit=50', tok);
    if (stop) break;
    await call('staff: address typeahead', `/api/sr/location-search?kind=address&q=${s}`, tok);
    if (stop) break;
    await call('staff: my open requests', '/api/sr/requests?scope=my-open&limit=50', tok);
    /* ML-40 (13e): the rating register at council size. */
    await call('staff: assessment register (filtered)', `/api/rates/assessments?page=1&address=${s}`, tok);
    await call('staff: assessment by number', `/api/rates/assessments?page=1&assessment_number=LT${String(1 + (seed * 7919) % 150000).padStart(6, '0').slice(0, 4)}`, tok);
    seed++;
  }
}

/** One resident, looping through the resident app's screens. */
async function residentStream(tok, seed) {
  const frags = ['ken', 'pop', 'bri', 'geo', 'wal'];
  while (!stop) {
    await call('resident: my requests', '/api/portal/service-requests', tok);
    if (stop) break;
    await call('resident: my properties', '/api/portal/properties', tok);
    if (stop) break;
    await call('resident: account', '/api/portal/me', tok);
    if (stop) break;
    await call('resident: address typeahead', `/api/portal/address-search?q=${frags[seed % frags.length]}`, tok);
    seed++;
  }
}

(async () => {
  console.log(`LGERP load test — ${BASE}`);
  console.log(`  ${STAFF} staff streams, ${RESIDENTS} resident streams, ${SECONDS}s (after ${WARMUP}s warm-up)\n`);

  // Sanity: is anything actually there? Measuring an empty database is the most
  // common way a load test produces reassuring nonsense.
  const health = await fetch(BASE + '/health').then((r) => r.json()).catch(() => null);
  if (!health) { console.error(`No API at ${BASE}. Start it first.`); process.exit(2); }
  console.log(`  build ${health.build}`);

  const login = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: H, body: JSON.stringify({ username: process.env.STAFF_USER || 'gloria', password: process.env.STAFF_PASS || 'lgerp' }),
  }).then((r) => r.json()).catch(() => null);
  const staffTok = login?.token;
  if (!staffTok) { console.error('Could not sign in as a staff user — set STAFF_USER / STAFF_PASS.'); process.exit(2); }

  const counts = await fetch(BASE + '/api/grid/ALL_CUSTOMERS?page=1&pageSize=1', { headers: { ...H, Authorization: 'Bearer ' + staffTok } })
    .then((r) => r.json()).catch(() => null);
  console.log(`  customers in database: ${(counts?.total ?? 0).toLocaleString()}`);
  if ((counts?.total ?? 0) < 1000) {
    console.log('  ⚠  This database is small. Load-test numbers from a demo-sized database are not meaningful —');
    console.log('     see the header of this file for how to generate a realistic one.\n');
  }

  // Resident sessions. genresidents.js gives every generated account the same
  // password; fall back to a single registration if none are present.
  const residentTokens = [];
  for (let i = 0; i < Math.min(RESIDENTS, 25); i++) {
    const r = await fetch(BASE + '/api/portal/login', {
      method: 'POST', headers: H,
      body: JSON.stringify({ email: `resident.lt.${i * 2}@example.test`, password: 'LoadTest1' }),
    }).then((x) => x.json()).catch(() => null);
    if (r?.token) residentTokens.push(r.token);
  }
  if (!residentTokens.length) {
    const reg = await fetch(BASE + '/api/portal/register', {
      method: 'POST', headers: H,
      body: JSON.stringify({ email: `loadtest-${Date.now()}@example.test`, password: 'LoadTest1', name: 'Load Test' }),
    }).then((x) => x.json()).catch(() => null);
    if (reg?.token) residentTokens.push(reg.token);
  }
  console.log(`  resident sessions: ${residentTokens.length}\n`);

  const streams = [];
  for (let i = 0; i < STAFF; i++) streams.push(staffStream(staffTok, i));
  for (let i = 0; i < RESIDENTS; i++) {
    if (!residentTokens.length) break;
    streams.push(residentStream(residentTokens[i % residentTokens.length], i));
  }

  /* ---- Watch the pool WHILE the load runs, not after ----------------------
   *
   * This used to read /metrics.json once, at the end, after `stop = true` and
   * after every stream had drained — which is precisely the moment the pool is
   * idle again. It therefore printed "20 connections, 20 idle, 0 waiting" on
   * every run and never once fired the "requests were queueing" warning it
   * exists to give, no matter how saturated the run had been.
   *
   * Measured after this change, on the very same run that reported 0 waiting at
   * the end: 40 concurrent streams put the pool at 20/20 checked out with up to
   * 18 requests queueing for a connection, for 86% of the run. The RUNBOOK tells
   * an operator to look at pool saturation FIRST; the harness was quietly telling
   * them there was none.
   *
   * Sampled once a second, on the same endpoint an operator would scrape, so the
   * cost is one small request per second and the numbers are the ones Prometheus
   * would have recorded. */
  const poolSamples = [];
  const metricsUrl = `${BASE}/metrics.json${process.env.METRICS_TOKEN ? `?token=${process.env.METRICS_TOKEN}` : ''}`;
  const samplePool = async () => {
    try {
      const m = await fetch(metricsUrl, { headers: H }).then((r) => r.json());
      for (const p of m.pools || []) poolSamples.push(p);
    } catch { /* the API is too busy to answer: that is itself a measurement */ }
  };
  const poolTimer = setInterval(() => { void samplePool(); }, 1000);

  // Discard the warm-up: the first requests pay for cold caches, empty plan
  // caches and a pool that has not opened its connections yet, and including
  // them makes the p99 a measure of start-up rather than of steady state.
  await new Promise((r) => setTimeout(r, WARMUP * 1000));
  samples.clear(); errors.clear();
  poolSamples.length = 0;
  const measuredFrom = Date.now();

  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  stop = true;
  clearInterval(poolTimer);
  await Promise.all(streams);
  const elapsed = (Date.now() - measuredFrom) / 1000;

  const rows = [...samples.entries()].map(([label, arr]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    return {
      label,
      n: arr.length,
      rps: arr.length / elapsed,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted[sorted.length - 1] ?? 0,
      errors: errors.get(label) ?? 0,
    };
  }).sort((a, b) => b.p95 - a.p95);

  const totalN = rows.reduce((s, r) => s + r.n, 0);
  const totalErr = rows.reduce((s, r) => s + r.errors, 0);

  console.log('Endpoint                                      n      rps     p50     p95     p99     max   errors');
  console.log('-------------------------------------------------------------------------------------------------');
  for (const r of rows) {
    console.log(
      r.label.padEnd(42) +
      String(r.n).padStart(7) +
      r.rps.toFixed(1).padStart(9) +
      String(r.p50).padStart(8) +
      String(r.p95).padStart(8) +
      String(r.p99).padStart(8) +
      String(r.max).padStart(8) +
      String(r.errors).padStart(9));
  }
  console.log('-------------------------------------------------------------------------------------------------');
  console.log(`TOTAL ${totalN} requests in ${elapsed.toFixed(1)}s = ${(totalN / elapsed).toFixed(1)} req/s, ${totalErr} errors\n`);

  // The server's own view — DURING the run, from the samples above.
  if (poolSamples.length) {
    const byCouncil = new Map();
    for (const p of poolSamples) {
      let a = byCouncil.get(p.council);
      if (!a) { a = []; byCouncil.set(p.council, a); }
      a.push(p);
    }
    console.log('Server-side, sampled once a second DURING the measured window:');
    for (const [council, ps] of byCouncil) {
      const maxTotal = Math.max(...ps.map((p) => p.total));
      const minIdle = Math.min(...ps.map((p) => p.idle));
      const maxWait = Math.max(...ps.map((p) => p.waiting));
      const waited = ps.filter((p) => p.waiting > 0).length;
      console.log(`  pool ${council}: peak ${maxTotal} connections, lowest idle ${minIdle}, peak ${maxWait} waiting`
        + `  (queueing in ${waited}/${ps.length} samples = ${((waited / ps.length) * 100).toFixed(0)}% of the run)`);
    }
    if (poolSamples.some((p) => p.waiting > 0)) {
      console.log('  ⚠  Requests were queueing for a database connection.');
      console.log('     Check whether PostgreSQL is actually busy before enlarging the pool:');
      console.log("       select count(*) filter (where state='active') from pg_stat_activity;");
      console.log('     If Postgres is mostly idle while the pool is full, the app tier is the bottleneck');
      console.log('     (connections held across a saturated event loop) and more connections will not help —');
      console.log('     add app-tier cores or instances. See SCALING.md §"Reading pool saturation honestly".');
    }
  }
  const metrics = await fetch(BASE + `/metrics.json${process.env.METRICS_TOKEN ? `?token=${process.env.METRICS_TOKEN}` : ''}`, { headers: H })
    .then((r) => r.json()).catch(() => null);
  if (metrics) {
    for (const c of metrics.caches || []) console.log(`  cache ${c.namespace}: ${c.entries} entries`);
    const q = (metrics.jobs?.queues || []).flatMap((x) => x.queues || []);
    if (q.length) console.log(`  job queue: ${q.map((x) => `${x.queue}/${x.status}=${x.n}`).join(', ')}`);
  }

  /* ML-40 (13e): the numbers as a file too, for loadtest150k.js to judge against its targets. */
  if (process.env.JSON_OUT) {
    require('fs').writeFileSync(process.env.JSON_OUT, JSON.stringify({ build: health.build, customers: counts?.total ?? 0, staff: STAFF, residents: RESIDENTS,
      seconds: SECONDS, elapsed, totalN, totalErr, rows }, null, 2));
  }
  process.exit(totalErr > totalN * 0.01 ? 1 : 0);   // >1% errors is a failed run
})().catch((e) => { console.error('Load test could not run:', e.message); process.exit(2); });
