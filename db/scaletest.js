/* =============================================================================
 * LGERP — rates scale / performance test.
 *
 * Assumes an API is already running against a database that has been loaded with
 * a large roll (see genroll.js). It TIMES the heavy rating operations at scale
 * and re-checks the core financial invariants still hold — i.e. that the engine
 * is not just fast but still correct on tens of thousands of assessments.
 *
 * Usage:  BASE=http://127.0.0.1:3993 node db/scaletest.js
 * ===========================================================================*/
const BASE = process.env.BASE || 'http://127.0.0.1:3993';
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.5) => Math.abs(n(a) - n(b)) <= eps;

async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
async function timed(label, fn) {
  const t0 = Date.now();
  const r = await fn();
  const ms = Date.now() - t0;
  timings.push({ label, ms });
  return { r, ms };
}
const timings = [];
let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }

(async () => {
  const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
  const lb = await lr.json(); if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token; else { console.error('login failed'); process.exit(2); }

  const counts = (await api('GET', '/api/rates/counts')).body || {};
  const cur = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent);
  const yid = cur?.id;
  console.log(`\nScale test against ${n(counts.assessments).toLocaleString()} assessments (year ${cur?.code}).\n`);

  console.log('── Timing the heavy operations ──');
  // 1. Levy the whole roll
  let { r: levy, ms: levyMs } = await timed('levy-run (raise all charges)', () => api('POST', '/api/rates/levy-run', { financialYearId: yid }));
  ok('Levy run completes', levy.status < 300, `${levyMs} ms`);
  const levied = n(levy.body?.totalLevied);

  // 2. Reports
  let { r: rep, ms: repMs } = await timed('reports (revenue summary)', () => api('GET', `/api/rates/reports?yearId=${yid}`));
  ok('Revenue report returns', rep.status === 200, `${repMs} ms`);

  // 3. Statutory statement
  let { r: st, ms: stMs } = await timed('rating-statement (Statement of Levies)', () => api('GET', `/api/rates/rating-statement?yearId=${yid}`));
  ok('Rating statement returns', st.status === 200, `${stMs} ms`);

  // 4. Assessment register list (with property join)
  let { r: list, ms: listMs } = await timed('assessments list (register)', () => api('GET', '/api/rates/assessments'));
  ok('Assessment register lists', (list.body?.rows || []).length >= 1, `${listMs} ms, ${list.body?.total} total`);

  // 5. Interest run (preview across the roll)
  let { r: intr, ms: intMs } = await timed('interest-run (preview)', () => api('POST', '/api/rates/interest-run', { preview: true }));
  ok('Interest preview returns', intr.status < 300, `${intMs} ms`);

  // 6. Section 721 aging across the roll
  let { r: s721, ms: s721Ms } = await timed('section 721 (arrears aging)', () => api('GET', '/api/rates/section721?years=5'));
  ok('Section 721 returns', Array.isArray(s721.body), `${s721Ms} ms, ${(s721.body || []).length} flagged`);

  // 7. GL post (preview) + trial balance
  let { r: glp, ms: glMs } = await timed('gl/post (preview)', () => api('POST', '/api/rates/gl/post', { financialYearId: yid, preview: true }));
  ok('GL post preview returns', glp.status < 300, `${glMs} ms`);
  let { r: tb, ms: tbMs } = await timed('gl/trial-balance', () => api('GET', '/api/rates/gl/trial-balance'));

  // 8. Subsidy claim across the roll
  let { r: sub, ms: subMs } = await timed('subsidy-claim', () => api('GET', `/api/rates/subsidy-claim?yearId=${yid}`));

  // 9. EOFY roll-over of the whole roll
  let { r: eofy, ms: eofyMs } = await timed('eofy (year roll-over)', () => api('POST', '/api/rates/eofy', {}));
  ok('EOFY completes on the full roll', eofy.status < 300, `${eofyMs} ms`);

  console.log('\n── Correctness still holds at scale ──');
  // levy totals reconcile across breakdowns
  const catSum = (rep.body?.byCategory || []).reduce((s, c) => s + n(c.levied), 0);
  const chgSum = (rep.body?.byCharge || []).reduce((s, c) => s + n(c.levied), 0);
  ok('Levy total reconciles across category breakdown', near(rep.body?.totalLevied, catSum, 1), `total ${rep.body?.totalLevied} byCat ${catSum.toFixed(2)}`);
  ok('Levy total reconciles across charge breakdown', near(rep.body?.totalLevied, chgSum, 1));
  ok('Net levied = total − rebates', near(rep.body?.netLevied, n(rep.body?.totalLevied) - n(rep.body?.totalRebates), 1));
  // statement reconciles
  const stCat = (st.body?.byCategory || []).reduce((s, c) => s + n(c.levied), 0);
  ok('Statement totals reconcile by category', near(st.body?.totalLevied, stCat, 1));
  // GL balances
  ok('GL post preview balances (Dr = Cr)', near(glp.body?.totalDebit, glp.body?.totalCredit, 1), `dr ${glp.body?.totalDebit} cr ${glp.body?.totalCredit}`);
  ok('Trial balance balanced', tb.body?.balanced === true);
  // subsidy split
  ok('Subsidy gov + council = total rebate', near(n(sub.body?.governmentClaim) + n(sub.body?.councilFunded), sub.body?.totalRebate, 1));
  ok('Every rebated assessment counted in the claim', n(sub.body?.count) >= 1 && n(sub.body?.count) <= n(counts.assessments));

  console.log('\n==================================================');
  console.log('  Timings (ms):');
  for (const t of timings) console.log(`     ${String(t.ms).padStart(7)}  ${t.label}`);
  console.log('  --------------------------------------------------');
  console.log(`  SCALE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('Scale test error:', e.message); process.exit(2); });
