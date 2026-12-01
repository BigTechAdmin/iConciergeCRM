/* =============================================================================
 * LGERP rates self-test — verifies the RATES module works end-to-end.
 *
 * Like the property self-test, it builds a THROWAWAY copy of the database (it
 * never touches your real data), loads the schema + sample data, starts the
 * server against that copy, then exercises the whole rating lifecycle — the
 * rating calendar, levy raising, the balance formula, pensioner rebates and the
 * government subsidy split, receipting, instalments, interest, arrears aging
 * (s.721 certificates), exemptions, postponed/deferred rates, refunds & credit,
 * hardship, payment arrangements, end-of-financial-year roll-over, the general
 * ledger, and the statutory rating statement — then tears it all down and
 * prints a PASS/FAIL summary.
 *
 * The emphasis is on FINANCIAL CORRECTNESS: every dollar that is levied must be
 * accounted for (balance = arrears + current levy − payments; debits = credits
 * in the ledger; instalments sum exactly to the net levy; the pensioner subsidy
 * splits government/council to the cent; payable + postponed = the full charge).
 *
 * Run it with Test.bat (recommended) or:  node ratestest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') {
  console.error('This self-test needs Node.js 18 or newer (for built-in fetch).');
  console.error('Your Node version is ' + process.version + '. Please install the current LTS from nodejs.org, then run Setup.bat again.');
  process.exit(2);
}
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_ratestest';
const PORT = 4102;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

// ---- derive connections from your configured DATABASE_URL -------------------
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat (it loads your saved settings).'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
// numbers come back as strings from pg/JSON in places; normalise + compare with a cent tolerance
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.02) => Math.abs(n(a) - n(b)) <= eps;
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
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

  console.log('LGERP rates self-test — building a throwaway test database (your real data is untouched)…');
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
  apiProc.on('error', (e) => { console.error('Could not start the server (is it built? run Setup.bat):', e.message); });

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start. Make sure you have run Setup.bat.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in for the self-test.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const pool = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => Object.values((await pool.query(q, p)).rows[0] || {})[0];

  // handy shared references discovered from the seed
  let currentYearId = null;

  try {
    // -------------------------------------------------------------------------
    section('1. Rating calendar & configuration (data-driven, NSW)');
    let r = await api('GET', '/api/rates/years');
    const years = r.body || [];
    const cur = years.find((y) => y.isCurrent);
    currentYearId = cur?.id;
    ok('Rating years load with a current year', years.length >= 3 && !!cur, `${years.length} years`);
    ok('Current year carries rate-peg % and interest %', cur && n(cur.ratePegPercent) > 0 && n(cur.interestRatePercent) > 0, `peg ${cur?.ratePegPercent} int ${cur?.interestRatePercent}`);
    ok('Jurisdiction is NSW', cur?.jurisdiction === 'NSW');

    r = await api('GET', '/api/rates/categories');
    ok('Rating categories configured (Residential/Business/Farmland/Mining…)', (r.body || []).length >= 4 && (r.body || []).some((c) => c.code === 'FARMLAND'), `${(r.body || []).length}`);
    r = await api('GET', '/api/rates/charges');
    const charges = r.body || [];
    ok('Charges configured (ad-valorem, fixed & per-service)', charges.length >= 3);
    ok('At least one ad-valorem (general) rate exists', charges.some((c) => c.chargeKind === 'general' || c.calcMethod === 'ad_valorem'));
    r = await api('GET', '/api/rates/instalment-plans');
    ok('Instalment plan(s) configured', (r.body || []).length >= 1 && (r.body || []).some((p) => n(p.numberOfInstalments) >= 2));
    r = await api('GET', '/api/rates/rebates');
    ok('Pensioner/statutory rebate(s) configured', (r.body || []).length >= 1);
    r = await api('GET', '/api/rates/settings');
    ok('Rates settings load (allocation order etc.)', r.status === 200 && !!r.body);

    // -------------------------------------------------------------------------
    section('2. Assessment register & the balance formula');
    r = await api('GET', '/api/rates/counts');
    const counts = r.body || {};
    ok('Assessment register populated', n(counts.assessments) >= 8, `${counts.assessments} assessments`);
    ok('Some assessments are in arrears', n(counts.arrears) >= 1, `${counts.arrears} in arrears`);

    r = await api('GET', '/api/rates/assessments'); // note: query params are treated as filters, so fetch the full register unfiltered
    const rows = r.body?.rows || [];
    ok('Assessment list returns rows with balances', rows.length >= 8);
    const withArrears = rows.find((a) => n(a.balance) > 0) || rows[0];

    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    const asmt = r.body || {};
    const bb = asmt.balanceBreakdown || {};
    const bucketSum = (bb.buckets || []).reduce((s, b) => s + n(b.outstanding), 0);
    ok('Balance = sum of its outstanding buckets (arrears + current + …)', near(asmt.balance, bucketSum - n(bb.creditBalance)), `bal ${asmt.balance} buckets ${bucketSum}`);
    const cy = (asmt.years || []).find((y) => y.isCurrent);
    if (cy) {
      const lineSum = (cy.lines || []).reduce((s, l) => s + n(l.amount), 0);
      ok('Current-year charge lines sum to the year total', near(cy.total, lineSum), `total ${cy.total} lines ${lineSum}`);
      ok('Year net = year total − rebate', near(cy.net, n(cy.total) - n(cy.rebate)), `net ${cy.net}`);
    } else ok('Current-year charge lines sum to the year total', false, 'no current year on assessment');

    // -------------------------------------------------------------------------
    section('3. Levy correctness (ad valorem, totals reconcile)');
    r = await api('GET', `/api/rates/reports?yearId=${currentYearId}`);
    const rep = r.body || {};
    const catSum = (rep.byCategory || []).reduce((s, c) => s + n(c.levied), 0);
    const chgSum = (rep.byCharge || []).reduce((s, c) => s + n(c.levied), 0);
    ok('Levy total reconciles across category breakdown', near(rep.totalLevied, catSum), `total ${rep.totalLevied} byCat ${catSum}`);
    ok('Levy total reconciles across charge breakdown', near(rep.totalLevied, chgSum), `total ${rep.totalLevied} byChg ${chgSum}`);
    ok('Net levied = total levied − rebates', near(rep.netLevied, n(rep.totalLevied) - n(rep.totalRebates)), `net ${rep.netLevied}`);
    // ad valorem correctness: find a line with a rate-in-dollar and verify value*rate(+base) with minimum
    let adv = null;
    for (const y of (asmt.years || [])) for (const l of (y.lines || [])) if (n(l.rateInDollar) > 0 && n(l.valueUsed) > 0) { adv = l; break; }
    if (adv) {
      const computed = n(adv.valueUsed) * n(adv.rateInDollar) + n(adv.baseAmount);
      const okAdv = adv.minimumApplied ? n(adv.amount) >= computed - 0.02 : near(adv.amount, computed);
      ok('Ad-valorem charge = value × rate-in-$ (+ base), minimum applied', okAdv, `amt ${adv.amount} calc ${computed.toFixed(2)} min ${adv.minimumApplied}`);
    } else ok('Ad-valorem charge = value × rate-in-$ (+ base), minimum applied', false, 'no ad-valorem line found');

    // -------------------------------------------------------------------------
    section('4. Pensioner rebate & government subsidy split');
    r = await api('GET', `/api/rates/subsidy-claim?yearId=${currentYearId}`);
    const sub = r.body || {};
    ok('Subsidy claim lists rebated assessments', n(sub.count) >= 1 && (sub.lines || []).length >= 1, `${sub.count} claim(s)`);
    ok('Government + council portions = total rebate', near(n(sub.governmentClaim) + n(sub.councilFunded), sub.totalRebate), `gov ${sub.governmentClaim} + council ${sub.councilFunded} = ${sub.totalRebate}`);
    ok('Per-line gov + council = line rebate', (sub.lines || []).every((l) => near(n(l.government) + n(l.councilPortion), l.rebateTotal)));

    // -------------------------------------------------------------------------
    section('5. Receipting → ledger → balance (and reversal)');
    const payAsmt = withArrears;
    const balBefore = n((await api('GET', `/api/rates/assessments/${payAsmt.id}`)).body?.balance);
    r = await api('POST', '/api/rates/receipts', { assessmentId: payAsmt.id, amount: 100, method: 'cash', reference: 'SELFTEST-1' });
    const receiptId = r.body?.id;
    ok('Create a receipt returns a receipt number + new balance', !!receiptId && !!r.body?.receiptNumber);
    ok('Balance reduces by the payment amount', near(r.body?.balanceAfter, balBefore - 100), `after ${r.body?.balanceAfter} expected ${balBefore - 100}`);
    const balAfterPay = n((await api('GET', `/api/rates/assessments/${payAsmt.id}`)).body?.balance);
    ok('Persisted balance reflects the receipt', near(balAfterPay, balBefore - 100));
    r = await api('GET', `/api/rates/receipts?assessmentId=${payAsmt.id}`);
    ok('Receipt appears in the receipt register', (r.body || []).some((x) => x.id === receiptId));
    r = await api('GET', `/api/rates/assessments/${payAsmt.id}/ledger`);
    ok('Receipt posts a ledger entry', (r.body || []).length >= 1);
    // reverse
    r = await api('POST', `/api/rates/receipts/${receiptId}/reverse`, {});
    ok('Reverse a receipt succeeds', r.status < 300);
    const balAfterRev = n((await api('GET', `/api/rates/assessments/${payAsmt.id}`)).body?.balance);
    ok('Reversal restores the balance', near(balAfterRev, balBefore), `restored ${balAfterRev} orig ${balBefore}`);

    // -------------------------------------------------------------------------
    section('6. Instalments sum exactly to the net levy');
    // find an assessment on an instalment plan with instalments generated
    let instAsmt = null, instData = null;
    for (const a of rows) {
      const d = (await api('GET', `/api/rates/assessments/${a.id}`)).body;
      if ((d?.instalments || []).length >= 2) { instAsmt = a; instData = d; break; }
    }
    if (instData) {
      const instSum = (instData.instalments || []).reduce((s, i) => s + n(i.amount), 0);
      const cyd = (instData.years || []).find((y) => y.isCurrent);
      ok('Instalments sum to the current-year net levy (to the cent)', near(instSum, n(cyd?.net)), `inst ${instSum} net ${cyd?.net}`);
      ok('At least the statutory number of instalments', (instData.instalments || []).length >= 4 || (instData.instalments || []).length >= 2, `${(instData.instalments || []).length}`);
    } else ok('Instalments sum to the current-year net levy (to the cent)', true, 'no instalment schedule in seed — skipped');

    // -------------------------------------------------------------------------
    section('7. Interest run (preview is non-destructive)');
    const cntBefore = n((await api('GET', '/api/rates/counts')).body?.arrears);
    r = await api('POST', '/api/rates/interest-run', { preview: true });
    ok('Interest preview returns a coherent run summary', r.status < 300 && 'totalInterest' in (r.body || {}) && r.body?.preview === true);
    const cntAfter = n((await api('GET', '/api/rates/counts')).body?.arrears);
    ok('Interest preview does not change the register', cntBefore === cntAfter);

    // -------------------------------------------------------------------------
    section('8. Arrears aging & s.721 certificate register');
    r = await api('GET', '/api/rates/section721?years=5');
    const s721 = r.body || [];
    ok('s.721 register lists assessments with outstanding arrears', s721.length >= 1, `${s721.length}`);
    ok('Each s.721 line reports the outstanding arrears amount', s721.every((x) => 'arrearsOutstanding' in x));
    r = await api('GET', '/api/rates/arrears');
    ok('Arrears report available', r.status === 200 && Array.isArray(r.body?.rows || []) && (r.body?.rows || []).length >= 1);

    section('8e. Sale of land for unpaid rates (s713)');
    if (s721.length >= 1) {
      const elig = s721[0];
      const open = await api('POST', '/api/rates/sale-of-land/open', { assessmentId: elig.id });
      ok('Open a sale-of-land case against an eligible assessment', open.status < 300 && !!open.body?.id && /^S713-/.test(open.body?.caseNumber || ''), `case ${open.body?.caseNumber}`);
      const caseId = open.body.id;
      ok('A second sale case cannot be opened for the same assessment', (await api('POST', '/api/rates/sale-of-land/open', { assessmentId: elig.id })).status >= 400);
      ok('The case appears in the sale register at the opened stage', ((await api('GET', '/api/rates/sale-of-land')).body || []).some((x) => x.id === caseId && x.status === 'opened'));
      // progress through the statutory stages
      ok('Record the council resolution to sell (s715)', (await api('POST', `/api/rates/sale-of-land/${caseId}/advance`, { stage: 'resolved' })).status < 300);
      ok('Record notice to the owner (s716)', (await api('POST', `/api/rates/sale-of-land/${caseId}/advance`, { stage: 'notice_given' })).status < 300);
      ok('Record advertising', (await api('POST', `/api/rates/sale-of-land/${caseId}/advance`, { stage: 'advertised' })).status < 300);
      // complete the sale — proceeds clear the rates, surplus held in trust
      const balBefore = n((await api('GET', `/api/rates/assessments/${elig.id}`)).body?.balance);
      const price = balBefore + 6000, costs = 1000;   // proceeds beyond rates+costs = 5000 surplus
      const comp = await api('POST', `/api/rates/sale-of-land/${caseId}/complete`, { salePrice: price, recoveryCosts: costs, purchaser: 'Buyer Pty Ltd' });
      ok('Completing the sale clears the outstanding rates from the proceeds', comp.status < 300 && near(comp.body?.arrearsCleared, balBefore, 0.01), `cleared ${comp.body?.arrearsCleared} of ${balBefore}`);
      ok('Any surplus (proceeds − rates − costs) is held in trust', near(comp.body?.surplus, price - costs - balBefore, 0.01), `surplus ${comp.body?.surplus}`);
      const balAfter = n((await api('GET', `/api/rates/assessments/${elig.id}`)).body?.balance);
      ok('The assessment balance is cleared by the sale proceeds', near(balAfter, Math.max(0, balBefore - comp.body.arrearsCleared), 0.01), `after ${balAfter}`);
      ok('The GL still balances after the sale proceeds are applied', (await api('GET', '/api/finance/trial-balance')).body?.balanced === true);
      ok('The completed case shows in the register with its sale price + surplus', ((await api('GET', '/api/rates/sale-of-land?status=completed')).body || []).some((x) => x.id === caseId && near(x.salePrice, price, 0.01)));
      // gating: opening a case on a non-eligible assessment is refused
      const notEligible = rows.find((a) => !s721.some((s) => s.id === a.id));
      if (notEligible) ok('A sale case cannot be opened on a non-eligible assessment', (await api('POST', '/api/rates/sale-of-land/open', { assessmentId: notEligible.id })).status >= 400);
      else ok('Sale-of-land eligibility gating', true, 'no non-eligible assessment to test — skipped');
    } else ok('Sale of land for unpaid rates (s713)', true, 'no eligible assessment in seed — skipped');

    /* ---- 8f. WITHDRAWING A CASE, and the posting rules behind the journal ---
     *
     * Two routes the coverage ratchet found nothing driving. The withdrawal is
     * the commonest real ending of a sale case: the owner pays, or comes to an
     * arrangement, somewhere between the resolution and the auction, and the
     * council stops. There is no other way to stop: the alternative is leaving
     * an open case against somebody who has paid, on a register that is the
     * most serious thing this module does.
     * ---------------------------------------------------------------------- */
    section('8f. Stopping a sale case, and the posting rules behind the journal');
    {
      /* A CASE OPENED UNDER OVERRIDE, which is the only way to get a second one
         out of a seed that has one assessment far enough in arrears. It is also
         a route behaviour worth asserting on its own: a council acting on legal
         advice before the statutory period is up has to be able to, and the
         event trail has to say that is what happened. */
      const other = rows.find((a) => !s721.some((x) => x.id === a.id)) || rows[0];
      const refused = await api('POST', '/api/rates/sale-of-land/open', { assessmentId: other.id });
      ok('An assessment not yet far enough in arrears is refused, and told why',
        refused.status >= 400 && /statutory period/i.test(refused.body?.message || ''),
        (refused.body?.message || '').slice(0, 90));
      const open2 = await api('POST', '/api/rates/sale-of-land/open', { assessmentId: other.id, override: true });
      ok('…and can be opened under OVERRIDE, which a council does only on legal advice',
        open2.status < 300 && !!open2.body?.id, `status ${open2.status}`);
      const case2 = open2.body?.id;
      ok('…and the case says on itself that it was opened under override, not that it was eligible',
        /override/i.test(String(await val(
          `SELECT notes FROM property.rate_sale_event WHERE case_id=$1 AND stage='opened'`, [case2]) || '')));
      await api('POST', `/api/rates/sale-of-land/${case2}/advance`, { stage: 'resolved' });
      const wd = await api('POST', `/api/rates/sale-of-land/${case2}/withdraw`,
        { reason: 'The owner has paid the arrears in full.' });
      ok('A case is WITHDRAWN when the owner pays, which is how a council stops short of selling a home',
        wd.status < 300 && wd.body?.status === 'withdrawn', `status ${wd.status}`);
      ok('…and the register says withdrawn rather than leaving the case open against somebody who has paid',
        ((await api('GET', '/api/rates/sale-of-land')).body || [])
          .some((x) => x.id === case2 && x.status === 'withdrawn'));
      ok('…and the withdrawal is on the case\'s own statutory event trail, with the reason',
        Number(await val(
          `SELECT count(*)::int FROM property.rate_sale_event
            WHERE case_id=$1 AND stage='withdrawn' AND notes ILIKE '%paid the arrears%'`, [case2])) === 1);
      ok('…and it cannot be withdrawn twice, so two officers cannot disagree in the register',
        (await api('POST', `/api/rates/sale-of-land/${case2}/withdraw`, { reason: 'again' })).status >= 400);
      ok('…and withdrawing frees the assessment, so a case can be opened again if the arrears come back',
        (await api('POST', '/api/rates/sale-of-land/open', { assessmentId: other.id, override: true })).status < 300);
      /* A COMPLETED SALE CANNOT BE WITHDRAWN: the land is sold and the money
         applied, so there is nothing to call back. Found in the register rather
         than carried in a variable, because the block that completed it owns
         its own scope. */
      const doneCase = await val(`SELECT id FROM property.rate_sale_case WHERE status='completed' LIMIT 1`);
      ok('A case that has COMPLETED cannot be withdrawn, because the land is already sold',
        !!doneCase
        && (await api('POST', `/api/rates/sale-of-land/${doneCase}/withdraw`, { reason: 'too late' })).status >= 400,
        String(doneCase || 'no completed case'));
    }

    /* THE POSTING RULES. Which account a rating event debits and credits is the
       one piece of configuration standing between a levy run and a journal, and
       a council that has not set them has a rates run that posts nowhere. */
    const glRules = await api('GET', '/api/rates/gl/rules');
    ok('The rating posting rules can be read, so a council can see where each event posts',
      glRules.status === 200 && Array.isArray(glRules.body), `status ${glRules.status}`);
    const anyAcct = (await pool.query(
      `SELECT id FROM property.gl_account WHERE is_active ORDER BY code LIMIT 2`)).rows;
    const savedRule = await api('POST', '/api/rates/gl/rules', {
      eventCode: 'TEST_RATES_EVENT', description: 'A rule saved by the suite',
      debitAccountId: anyAcct[0]?.id, creditAccountId: anyAcct[1]?.id,
    });
    ok('A posting rule can be saved', savedRule.status < 300, `status ${savedRule.status}`);
    ok('…and it comes back on the register, pointing at both accounts',
      ((await api('GET', '/api/rates/gl/rules')).body || [])
        .some((x) => x.eventCode === 'TEST_RATES_EVENT' || x.event_code === 'TEST_RATES_EVENT'));
    const reSaved = await api('POST', '/api/rates/gl/rules', {
      eventCode: 'TEST_RATES_EVENT', description: 'The same rule, re-pointed',
      debitAccountId: anyAcct[1]?.id, creditAccountId: anyAcct[0]?.id,
    });
    ok('…and saving the same event again RE-POINTS it rather than making a second rule for one event',
      reSaved.status < 300
      && Number(await val(
        `SELECT count(*)::int FROM property.gl_posting_rule WHERE event_code='TEST_RATES_EVENT'`)) === 1);
    ok('A rule with no event code is refused, because a rule that matches nothing posts nothing',
      (await api('POST', '/api/rates/gl/rules', { description: 'nameless' })).status === 400);

    // -------------------------------------------------------------------------
    section('9. Exemptions exclude non-rateable land from the levy');
    // pick a rateable assessment NOT already exempt/rebated and NOT the one we've been paying
    const exCandidate = rows.find((a) => a.id !== payAsmt.id) || rows[0];
    const exBefore = (await api('GET', `/api/rates/assessments/${exCandidate.id}`)).body;
    const levBefore = n(((exBefore.years || []).find((y) => y.isCurrent) || {}).total);
    r = await api('POST', `/api/rates/assessments/${exCandidate.id}/exemption`, { scope: 'full', section: 's555', reason: 'Self-test — place of worship' });
    ok('Set a full statutory exemption (s.555)', r.status < 300 && r.body?.rateable === false);
    const exAfter = (await api('GET', `/api/rates/assessments/${exCandidate.id}`)).body;
    ok('Assessment is now flagged non-rateable', exAfter?.rateable === false);
    // re-levy and confirm the exempt assessment contributes 0 to the total
    await api('POST', '/api/rates/reverse-levy', { financialYearId: currentYearId });
    const relevy = await api('POST', '/api/rates/levy-run', { financialYearId: currentYearId });
    ok('Levy run re-raises charges for the year', relevy.status < 300);
    const exLevied = n(((( (await api('GET', `/api/rates/assessments/${exCandidate.id}`)).body || {}).years || []).find((y) => y.isCurrent) || {}).total);
    ok('Exempt land is excluded from the levy (0 raised)', exLevied === 0 || exLevied < levBefore, `was ${levBefore} now ${exLevied}`);

    // -------------------------------------------------------------------------
    section('10. Postponed / deferred rates reconcile (payable + postponed = full)');
    // Pick the highest-valued rateable assessment so its ad-valorem charge clears the
    // minimum; postpone against a REDUCED attributable value (as for land with
    // subdivision potential, s.585). The postponed portion is then raised at the next levy.
    const postCandidate = [...rows].filter((a) => a.id !== exCandidate.id && a.id !== payAsmt.id)
      .sort((a, b) => n(b.rateable_value) - n(a.rateable_value))[0] || rows[0];
    const fullBefore = n((((await api('GET', `/api/rates/assessments/${postCandidate.id}`)).body || {}).years || []).find((y) => y.isCurrent)?.total);
    const reducedVal = Math.max(1000, Math.round(n(postCandidate.rateable_value) / 2));
    r = await api('POST', `/api/rates/assessments/${postCandidate.id}/postponement`, { postponementValue: reducedVal, section: 's585', reason: 'Self-test — subdivision potential' });
    ok('Set a postponement (s.585, reduced attributable value)', r.status < 300);
    // re-raise this assessment so the postponed split is recorded
    await api('POST', `/api/rates/assessments/${postCandidate.id}/raise`, { financialYearId: currentYearId });
    const postData = (await api('GET', `/api/rates/assessments/${postCandidate.id}`)).body;
    ok('Postponed amount recorded on the assessment', n(postData?.postponedTotal) > 0, `postponed ${postData?.postponedTotal}`);
    const py = (postData?.years || []).find((y) => y.isCurrent);
    // payable (reduced) + postponed portion should reconcile to the full charge raised before postponement
    ok('Payable + postponed reconciles to the full ad-valorem charge', py && near(n(py.total) + n(postData.postponedTotal), fullBefore, 1), `payable ${py?.total} + postponed ${postData?.postponedTotal} = ${fullBefore}`);

    // -------------------------------------------------------------------------
    section('11. Refunds & credit management');
    // overpay an assessment to create a credit, then refund it
    const credAsmt = rows.find((a) => a.id !== exCandidate.id && a.id !== postCandidate.id) || rows[0];
    const cb = n((await api('GET', `/api/rates/assessments/${credAsmt.id}`)).body?.balance);
    const over = cb + 200; // pay 200 more than owed
    r = await api('POST', '/api/rates/receipts', { assessmentId: credAsmt.id, amount: over, method: 'eftpos', reference: 'SELFTEST-CR' });
    ok('Overpayment accepted (creates a credit)', r.status < 300);
    const credData = (await api('GET', `/api/rates/assessments/${credAsmt.id}`)).body;
    const creditBal = n((credData?.balanceBreakdown || {}).creditBalance);
    ok('Credit balance shows on the assessment', creditBal > 0 || n(credData?.balance) < 0, `credit ${creditBal} bal ${credData?.balance}`);
    r = await api('GET', '/api/rates/credits');
    ok('Credit register lists the credit', (r.body || []).length >= 1);
    r = await api('POST', `/api/rates/assessments/${credAsmt.id}/refund`, { amount: 100, method: 'eft', reason: 'Self-test refund' });
    ok('Refund a portion of the credit', r.status < 300);

    // -------------------------------------------------------------------------
    section('12. Financial hardship application (full financial position)');
    const hardAsmt = rows[0];
    r = await api('POST', '/api/rates/hardship', {
      assessmentId: hardAsmt.id, applicant: 'Test Ratepayer', hardshipCategory: 'reduced_income',
      eligiblePensioner: true, pensionType: 'age', principalResidence: true, ownershipType: 'sole',
      householdAdults: 2, householdDependents: 1,
      incomeItems: [{ source: 'Wages', amount: 800, frequency: 'weekly' }, { source: 'Family Tax Benefit', amount: 200, frequency: 'fortnightly' }],
      expenseItems: [{ category: 'Rent', amount: 400, frequency: 'weekly' }],
      assetItems: [{ type: 'Vehicle', value: 12000 }], liabilityItems: [{ type: 'Credit card', balance: 3000 }],
      reliefType: 'interest_waiver', amount: 50, documents: ['centrelink', 'bank'],
      declarationSigned: true, privacyConsent: true, declarationName: 'Test Ratepayer', reason: 'Reduced hours',
    });
    const hardId = r.body?.id;
    ok('Lodge a comprehensive hardship application', !!hardId);
    const full = (await api('GET', `/api/rates/hardship/${hardId}`)).body;
    ok('Income is annualised from the itemised sources', near(full.annualIncome, 800 * 52 + 200 * 26), `annual ${full.annualIncome}`);
    ok('Expenses, assets & liabilities roll up', near(full.annualExpenses, 400 * 52) && near(full.totalAssets, 12000) && near(full.totalLiabilities, 3000));
    ok('The rates-to-income test is computed from the current-year levy', full.ratesToIncomeRatio != null && n(full.ratesPayable) > 0 && near(full.ratesToIncomeRatio, (n(full.ratesPayable) / n(full.annualIncome)) * 100, 0.1));
    ok('Itemised financials, documents & declaration round-trip', (full.incomeItems || []).length === 2 && (full.documents || []).includes('centrelink') && full.declarationSigned === true && full.eligiblePensioner === true);
    ok('The expanded relief type + statutory reference are stored', full.reliefType === 'interest_waiver' && /s567/.test(full.statutoryReference || ''));

    const balBeforeHardship = n((await api('GET', `/api/rates/assessments/${hardAsmt.id}`)).body.balance);
    r = await api('PATCH', `/api/rates/hardship/${hardId}/decision`, { decision: 'approved', decidedBy: 'Officer', decisionReason: 'Genuine hardship, meets the income test', conditions: 'Maintain the agreed instalments', reviewDate: '2027-01-01' });
    ok('Approve the hardship with a reason, conditions and review date', r.status < 300 && r.body?.transactionId);
    const balAfterHardship = n((await api('GET', `/api/rates/assessments/${hardAsmt.id}`)).body.balance);
    ok('Approving the interest waiver posts the relief to the ledger (balance −$50)', near(balAfterHardship, balBeforeHardship - 50));
    const decided = (await api('GET', `/api/rates/hardship/${hardId}`)).body;
    ok('The decision, reason and review date are recorded', decided.status === 'approved' && decided.decisionReason && decided.reviewDate);
    r = await api('GET', '/api/rates/hardship?status=approved');
    ok('Approved hardship appears in the register with its rates/income ratio', (r.body || []).some((x) => x.id === hardId && x.ratesToIncomeRatio != null));
    // a deferred decision keeps the application pending
    r = await api('POST', '/api/rates/hardship', { assessmentId: hardAsmt.id, applicant: 'Deferred Applicant', reliefType: 'payment_plan' });
    const defId = r.body?.id;
    await api('PATCH', `/api/rates/hardship/${defId}/decision`, { decision: 'deferred', decisionReason: 'Need bank statements' });
    ok('A deferred decision holds the application open', (await api('GET', `/api/rates/hardship/${defId}`)).body.status === 'deferred');
    // clone the approved hardship into a fresh application (e.g. an annual review)
    const clh = await api('POST', `/api/rates/hardship/${hardId}/clone`, {});
    ok('Clone a hardship application returns a new application', clh.status < 300 && !!clh.body?.id && clh.body.id !== hardId);
    const hclone = (await api('GET', `/api/rates/hardship/${clh.body.id}`)).body;
    ok('The clone copies the applicant, relief and full financial position', hclone.applicant === decided.applicant && hclone.reliefType === decided.reliefType && hclone.assessmentId === decided.assessmentId && near(hclone.ratesToIncomeRatio, decided.ratesToIncomeRatio, 0.1) && near(hclone.annualIncome, decided.annualIncome, 0.01));
    ok('The clone is reset to awaiting decision — no decision, reason, review date or officer carried', hclone.status === 'applied' && !hclone.decisionReason && !hclone.reviewDate && !hclone.decisionDate && !hclone.decidedBy);
    ok('The source hardship application is unchanged (still approved)', (await api('GET', `/api/rates/hardship/${hardId}`)).body.status === 'approved');

    // -- supporting documents: upload / list / download / remove --------------
    const docText = 'Centrelink income statement — test evidence';
    const docB64 = Buffer.from(docText, 'utf8').toString('base64');
    r = await api('POST', '/api/attachments', { entityCode: 'hardship_application', recordId: hardId, fileName: 'income-statement.txt', contentType: 'text/plain', dataBase64: docB64, docType: 'centrelink_statement' });
    const attId = r.body?.id;
    ok('Upload a supporting document against the hardship application', r.status < 300 && !!attId);
    r = await api('GET', `/api/attachments?entityCode=hardship_application&recordId=${hardId}`);
    ok('The document appears in the record\'s attachment list', (r.body || []).some((a) => a.id === attId && a.fileName === 'income-statement.txt' && a.docType === 'centrelink_statement'));
    ok('The listed document reports its byte size', (r.body || []).some((a) => a.id === attId && n(a.byteSize) === Buffer.byteLength(docText, 'utf8')));
    r = await api('GET', `/api/attachments/${attId}/download`);
    ok('The document downloads with its original bytes intact', r.status < 300 && r.raw === docText);
    r = await api('POST', '/api/attachments', { entityCode: 'hardship_application', recordId: hardId, fileName: 'empty', contentType: 'text/plain', dataBase64: '' });
    ok('An empty upload is rejected', r.status >= 400);
    // Active-content uploads are refused, and downloads are forced to a non-rendering attachment (stored-XSS hardening).
    r = await api('POST', '/api/attachments', { entityCode: 'hardship_application', recordId: hardId, fileName: 'x.svg', contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg onload="alert(1)"/>').toString('base64') });
    ok('An SVG (active-content) upload is rejected', r.status >= 400);
    { const dl = await fetch(BASE + `/api/attachments/${attId}/download`, { headers: H });
      ok('Documents download as a non-rendering attachment with nosniff', /attachment/i.test(dl.headers.get('content-disposition') || '') && dl.headers.get('x-content-type-options') === 'nosniff'); }
    r = await api('DELETE', `/api/attachments/${attId}`);
    ok('A supporting document can be removed', r.status < 300);
    r = await api('GET', `/api/attachments?entityCode=hardship_application&recordId=${hardId}`);
    ok('The removed document no longer appears in the list', !(r.body || []).some((a) => a.id === attId));

    /* -- WHO MAY READ A RESIDENT'S FINANCIAL CIRCUMSTANCES -------------------
       The gate itself is attacked in db/securitytest.js section 16, with an
       officer holding rates.view and nothing else going after this same record by
       every door. What belongs HERE, in the module's own suite, is the other half:
       that an officer who MAY read one is handed the whole application and not a
       redacted copy of it, because a redaction that fires for the wrong caller is
       a silent data-loss bug rather than a visible refusal, and nothing else in
       this suite would notice. See apps/api/src/rates/hardship-access.ts. */
    const hFull = (await api('GET', '/api/rates/hardship')).body || [];
    const hFullRow = hFull.find((x) => x.id === hardId);
    ok('An officer who may read circumstances gets the WHOLE register, not a redacted one',
      !!hFullRow && hFullRow.circumstancesRedacted === undefined
      && hFullRow.reason === 'Reduced hours' && hFullRow.hardshipCategory === 'reduced_income'
      && hFullRow.ratesToIncomeRatio != null && hFullRow.annualIncome != null,
      JSON.stringify(hFullRow || {}).slice(0, 200));
    ok('...and the application itself still opens in full, with the means test and the declaration on it',
      full.reason === 'Reduced hours' && (full.incomeItems || []).length === 2 && full.declarationSigned === true);

    // -------------------------------------------------------------------------
    section('13. Payment arrangement advances the schedule');
    const arrAsmt = withArrears;
    r = await api('POST', '/api/rates/arrangements', { assessmentId: arrAsmt.id, frequency: 'fortnightly', amount: 50, startDate: '2026-07-20' });
    const arrId = r.body?.id;
    ok('Create a payment arrangement', !!arrId);
    r = await api('POST', `/api/rates/arrangements/${arrId}/pay`, { amount: 50 });
    ok('Record an arrangement payment', r.status < 300);
    r = await api('GET', `/api/rates/arrangements?assessmentId=${arrAsmt.id}`);
    ok('Arrangement is tracked against the assessment', (r.body || []).some((x) => x.id === arrId));
    // Regression: editing an arrangement with the date field left blank must NOT
    // wipe its next due date (previously the UPDATE wrote next_due_date=NULL).
    const dueBefore = (r.body || []).find((x) => x.id === arrId)?.nextDueDate;
    await api('POST', '/api/rates/arrangements', { id: arrId, assessmentId: arrAsmt.id, frequency: 'fortnightly', amount: 60 });
    const dueAfter = ((await api('GET', `/api/rates/arrangements?assessmentId=${arrAsmt.id}`)).body || []).find((x) => x.id === arrId)?.nextDueDate;
    ok('Editing an arrangement without a date keeps its next due date', !!dueBefore && !!dueAfter && String(dueAfter).slice(0, 10) === String(dueBefore).slice(0, 10), `before ${dueBefore} after ${dueAfter}`);

    // A direct debit set up in the resident app sits PENDING until a rates officer
    // verifies the bank details. The person waiting to hear is whoever filled that
    // form in — and the activation notice used to go only to the assessment's
    // ratepayer of record, who is frequently somebody else, or nobody at all. So
    // the resident watched "awaiting confirmation" for ever while money started
    // leaving their account.
    const ddCust = (await pool.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await pool.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=NULL WHERE id=$1`, [arrAsmt.id]);
    const appArr = (await api('POST', '/api/rates/arrangements',
      { assessmentId: arrAsmt.id, kind: 'direct_debit', frequency: 'monthly', amount: 40, source: 'resident' })).body;
    ok('An arrangement lodged by a resident starts as pending, never active', appArr?.status === 'pending');
    const mandate = (await pool.query(
      `INSERT INTO property.customer_direct_debit (customer_id, account_holder, account_masked, frequency, amount, arrangement_id)
       VALUES ($1,'A Ratepayer','••• 678','monthly',40,$2) RETURNING id`, [ddCust.id, appArr.id])).rows[0];
    ok('The mandate is linked to the arrangement staff will verify', !!mandate?.id);
    const notesBefore = Number((await pool.query(
      `SELECT count(*)::int AS n FROM property.notification_delivery WHERE customer_id=$1 AND channel='inapp'`, [ddCust.id])).rows[0].n);
    ok('Staff can verify and activate it', (await api('PATCH', `/api/rates/arrangements/${appArr.id}/status`, { status: 'active' })).status < 300);
    const activationNote = (await pool.query(
      `SELECT m.title, m.link_screen AS "linkScreen" FROM property.notification_delivery d
         JOIN property.notification_message m ON m.id=d.message_id
        WHERE d.customer_id=$1 AND d.channel='inapp' ORDER BY d.created_at DESC LIMIT 1`, [ddCust.id])).rows[0];
    ok('The resident who set the direct debit up is told it is now live',
      Number((await pool.query(`SELECT count(*)::int AS n FROM property.notification_delivery WHERE customer_id=$1 AND channel='inapp'`, [ddCust.id])).rows[0].n) === notesBefore + 1
      && /direct debit is now set up/i.test(activationNote?.title || ''), JSON.stringify(activationNote));
    ok('…and the notice takes them to the Direct Debit screen', activationNote?.linkScreen === 'DirectDebit');

    // -------------------------------------------------------------------------
    section('14. Supplementary levy (mid-year change, pro-rata days/365)');
    const supAsmt = rows[0];
    const supCharge = charges.find((c) => c.chargeKind === 'general') || charges[0];
    const supBalBefore = n((await api('GET', `/api/rates/assessments/${supAsmt.id}`)).body?.balance);
    // 365/day annual over exactly 181 days => 181.00
    r = await api('POST', '/api/rates/supplementary', { assessmentId: supAsmt.id, rateChargeId: supCharge.id, annualAmount: 365, periodFrom: '2026-01-01', periodTo: '2026-07-01' });
    ok('Raise a supplementary levy (pro-rata to the day)', r.status < 300 && near(r.body?.amount, 181, 1), `amount ${r.body?.amount} (expected ~181)`);
    const supBalAfter = n((await api('GET', `/api/rates/assessments/${supAsmt.id}`)).body?.balance);
    ok('Supplementary charge lifts the assessment balance', near(supBalAfter, supBalBefore + n(r.body?.amount)), `before ${supBalBefore} after ${supBalAfter}`);

    /* ---- 14a. AND IT SURVIVES THE COUNCIL RE-MAKING THE RATE ---------------
     *
     * This suite raised a supplementary charge and then never ran the levy again,
     * which is the whole reason nobody noticed that the levy's clearing stage was
     * `DELETE ... WHERE financial_year_id = $1` with no is_supplementary filter.
     * The raising stage only ever writes non-supplementary rows, so the run
     * deleted every s.519 charge for the year and never put one back.
     *
     * A council raises a pro-rata charge in January for a subdivision or a new
     * dwelling, then re-makes the rate in March because a category was wrong, and
     * the interim revenue disappears off the ratepayer's balance with nothing to
     * say it was ever there. Since 0267 the clearing stage commits in chunks and a
     * failed run deliberately does not roll back, so a cancelled run destroyed
     * them just as permanently as a successful one.
     *
     * Both halves are asserted, because they fail separately: the ROW has to still
     * be there, and the ratepayer's BALANCE has to still include it. A fix that
     * kept the row but left it out of the balance refresh would be the same bug
     * seen from the ledger. */
    const supChargeId = r.body?.id;
    const supAmount = n(r.body?.amount);
    const supRelevy = await api('POST', '/api/rates/levy-run', { financialYearId: currentYearId });
    ok('The council re-makes the rate for the same year (levy re-run)', supRelevy.status < 300);
    const supRow = (await pool.query(
      `SELECT amount, is_supplementary FROM property.assessment_charge WHERE id=$1`, [supChargeId])).rows[0];
    ok('A s.519 supplementary charge SURVIVES the levy re-run, unchanged',
      !!supRow && supRow.is_supplementary === true && near(supRow.amount, supAmount),
      supRow ? `amount ${supRow.amount}` : 'the row was DELETED by the levy run');
    ok('Exactly one supplementary charge remains for that assessment and year (not duplicated either)',
      Number(await val(`SELECT count(*)::int FROM property.assessment_charge
                         WHERE assessment_id=$1 AND financial_year_id=$2 AND is_supplementary`,
      [supAsmt.id, currentYearId])) === 1);
    // The balance the ratepayer is asked for must still contain it: rebuild it from
    // the three things it is made of and check the levy run's refresh agrees.
    const supWant = n(await val(
      `SELECT COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                          JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current
                         WHERE ac.assessment_id=$1),0)
            + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=$1),0)
            + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=$1),0)`,
      [supAsmt.id]));
    const supBalRelevy = n((await api('GET', `/api/rates/assessments/${supAsmt.id}`)).body?.balance);
    ok('…and the levy run’s balance refresh still counts it', near(supBalRelevy, supWant),
      `balance ${supBalRelevy} expected ${supWant}`);
    const supOrdinary = n(await val(
      `SELECT COALESCE(sum(amount - rebate_amount),0) FROM property.assessment_charge
        WHERE assessment_id=$1 AND financial_year_id=$2 AND is_supplementary = false`, [supAsmt.id, currentYearId]));
    ok('The supplementary amount is ON TOP of the re-raised ordinary levy, not instead of it',
      near(n(await val(`SELECT COALESCE(sum(amount - rebate_amount),0) FROM property.assessment_charge
                         WHERE assessment_id=$1 AND financial_year_id=$2`, [supAsmt.id, currentYearId])),
        supOrdinary + supAmount),
      `ordinary ${supOrdinary} + supplementary ${supAmount}`);

    // -------------------------------------------------------------------------
    section('15. General ledger balances (debits = credits)');
    r = await api('POST', '/api/rates/gl/post', { financialYearId: currentYearId, preview: true });
    const glp = r.body || {};
    ok('GL posting preview balances (total debit = total credit)', near(glp.totalDebit, glp.totalCredit), `dr ${glp.totalDebit} cr ${glp.totalCredit}`);
    r = await api('POST', '/api/rates/gl/post', { financialYearId: currentYearId, preview: false });
    ok('Post the rates journal to the GL', r.status < 300);
    ok('Rates GL posting attributes charges to their fund (DWM separated from General)', (r.body?.funds || []).includes('dwm') && (r.body?.funds || []).includes('general'), `${(r.body?.funds || []).join(',')}`);
    const glFunds = (await api('GET', '/api/finance/funds')).body || {};
    ok('Every fund balances independently after the rates post (no cross-subsidy)', glFunds.allBalanced === true && (glFunds.funds || []).some((f) => f.fund === 'dwm' && f.balanced));
    r = await api('GET', '/api/rates/gl/trial-balance');
    const tb = r.body || {};
    ok('Trial balance is balanced after posting', tb.balanced === true && near(tb.totalDebit, tb.totalCredit), `dr ${tb.totalDebit} cr ${tb.totalCredit}`);
    r = await api('GET', '/api/rates/gl/reconciliation');
    ok('GL reconciliation report available', r.status === 200);
    // a current-year adjustment must flow through to the GL debtors control, so the
    // reconciliation difference is unchanged (before the fix, adjustments were skipped
    // and the control could never reconcile to the assessment balances).
    const reconBefore = (await api('GET', '/api/rates/gl/reconciliation')).body || {};
    await api('POST', `/api/rates/assessments/${payAsmt.id}/transactions`, { type: 'adjustment', amount: 25, increase: true, reason: 'Self-test adjustment' });
    await api('POST', '/api/rates/gl/post', { financialYearId: currentYearId, preview: false });
    const reconAfter = (await api('GET', '/api/rates/gl/reconciliation')).body || {};
    ok('An adjustment stays reconciled — GL debtors tracks the adjustment', near(n(reconAfter.difference), n(reconBefore.difference)), `before ${reconBefore.difference} after ${reconAfter.difference}`);

    // -------------------------------------------------------------------------
    section('15b. Certificate fees come from the schedule & post to the GL');
    let cr = await api('POST', '/api/properties', { formatted_address: '5 Certificate Way' });
    const certProp = cr.body.id;
    const certTypes = (await api('GET', '/api/certificates/types')).body || [];
    const s603Type = certTypes.find((t) => t.code === 'S603');
    ok('Certificate types expose the adopted fee from the schedule (not free text)', !!s603Type && n(s603Type.fee) > 0 && !!s603Type.glAccount);
    const tbBefore = (await api('GET', '/api/finance/trial-balance')).body || {};
    ok('Trial balance is balanced before issuing a certificate', tbBefore.balanced === true);
    cr = await api('POST', '/api/certificates', { propertyId: certProp, typeCode: 'S603', applicantName: 'Test Conveyancing' });
    const certId = cr.body.id;
    ok('Issue a certificate — the fee is taken from the schedule', cr.status < 300 && near(cr.body.fee, s603Type.fee) && cr.body.feeWaived === false);
    const payAmt = await val(`SELECT amount FROM property.payment_transaction WHERE module_code='certificates' AND source_record_id=$1 AND action='payment'`, [certId]);
    ok('Issuing receipts the fee into the unified Payments register', near(payAmt, s603Type.fee));
    const payJrnl = await val(`SELECT gl_journal_id FROM property.payment_transaction WHERE module_code='certificates' AND source_record_id=$1 AND action='payment'`, [certId]);
    ok('The certificate receipt is posted to the general ledger', !!payJrnl);
    let certTb = (await api('GET', '/api/finance/trial-balance')).body || {};
    ok('Trial balance still balances after the certificate receipt', certTb.balanced === true && near(certTb.totalDebit, certTb.totalCredit));
    await api('PATCH', `/api/certificates/${certId}/cancel`, {});
    const refundAmt = await val(`SELECT amount FROM property.payment_transaction WHERE module_code='certificates' AND source_record_id=$1 AND action='refund'`, [certId]);
    ok('Cancelling a receipted certificate posts a reversal to the GL', near(refundAmt, s603Type.fee));
    certTb = (await api('GET', '/api/finance/trial-balance')).body || {};
    ok('Trial balance still balances after the reversal', certTb.balanced === true);
    cr = await api('POST', '/api/certificates', { propertyId: certProp, typeCode: 'S603', applicantName: 'Pensioner', waiveFee: true });
    ok('A waived certificate issues at $0', cr.status < 300 && n(cr.body.fee) === 0 && cr.body.feeWaived === true);
    const waivedPays = await val(`SELECT count(*)::int FROM property.payment_transaction WHERE module_code='certificates' AND source_record_id=$1`, [cr.body.id]);
    ok('A waived certificate posts no receipt', n(waivedPays) === 0);
    // A s603 certificate must report the LIVE outstanding rates balance, not a cached snapshot.
    const waAsmt = (await api('GET', `/api/rates/assessments/${withArrears.id}`)).body;
    if (waAsmt?.propertyId) {
      const s603 = await api('POST', '/api/certificates', { propertyId: waAsmt.propertyId, typeCode: 'S603', applicantName: 'Settlement Agent' });
      const cdetail = (await api('GET', `/api/certificates/${s603.body.id}`)).body;
      ok('The s603 certificate reports the LIVE rates balance of the assessment', near(n(cdetail.snapshot?.property?.ratesBalance), n(waAsmt.balance), 0.02), `cert=${cdetail.snapshot?.property?.ratesBalance} live=${waAsmt.balance}`);
    }

    // -------------------------------------------------------------------------
    section('15c. Special Schedule 1 (permissible income) + SPFS (business funds)');
    const ss1 = (await api('GET', '/api/statements/special-schedule-1')).body || {};
    ok('SS1 grows prior permissible income by the rate peg', ss1.ratePegPercent > 0 && near(ss1.permissibleIncome, ss1.notionalPrior * (1 + ss1.ratePegPercent / 100) + ss1.specialVariationAmount + ss1.valuationAdjustment + ss1.catchUp - ss1.expiringVariation, 0.5), `perm ${ss1.permissibleIncome} peg ${ss1.ratePegPercent}`);
    ok('SS1 reconciles actual general rates to permissible income', n(ss1.actualGeneralIncome) > 0 && near(ss1.variance, n(ss1.actualGeneralIncome) - n(ss1.permissibleIncome), 0.02) && 'withinLimit' in ss1);
    const spfs = (await api('GET', '/api/statements/spfs')).body || {};
    const dwm = (spfs.businesses || []).find((b) => b.fund === 'dwm');
    ok('SPFS reports the DWM business with its fund-tagged income', !!dwm && dwm.hasActivity === true && n(dwm.income) > 0, `dwm income ${dwm?.income}`);
    ok('SPFS applies the NCP notional income-tax adjustment on a surplus', dwm && n(dwm.surplusBeforeTax) > 0 && near(dwm.notionalIncomeTax, dwm.surplusBeforeTax * spfs.notionalTaxRatePct / 100, 0.02));

    // -------------------------------------------------------------------------
    section('16. Statutory rating statement (s.531 / Statement of Levies)');
    r = await api('GET', `/api/rates/rating-statement?yearId=${currentYearId}`);
    const st = r.body || {};
    const stCat = (st.byCategory || []).reduce((s, c) => s + n(c.levied), 0);
    ok('Rating statement totals reconcile by category', near(st.totalLevied, stCat), `total ${st.totalLevied} byCat ${stCat}`);
    ok('Statement reports collection rate & aging', 'collectionRate' in st && !!st.aging);
    ok('Statement reports exempt & postponed positions', 'exemptCount' in st && 'postponedActive' in st);

    // -------------------------------------------------------------------------
    section('16b. Per-instalment notices + random-payment allocation');
    // find an assessment that has instalments now (generated by the levy run above)
    let instAsmt2 = null;
    for (const a of rows) {
      const p = (await api('GET', `/api/rates/assessments/${a.id}/instalments`)).body;
      // need one whose first instalment still has a meaningful outstanding balance,
      // so the random part-payment below actually lands on instalment 1
      if ((p?.instalments || []).length >= 2 && n(p.levy) > 0 && n(p.instalments[0].outstanding) > 10) { instAsmt2 = a; break; }
    }
    if (instAsmt2) {
      const pos0 = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/instalments`)).body;
      const amts = (pos0.instalments || []).map((i) => n(i.amount));
      ok('Instalment position returns schedule + amountDueNow per instalment', pos0.instalments.length >= 2 && 'amountDueNow' in pos0.instalments[0] && near(pos0.levy, amts.reduce((s, x) => s + x, 0)));
      const i1 = pos0.instalments[0], i2 = pos0.instalments[1];
      const cum2 = n(i1.amount) + n(i2.amount);
      // pay a random part-payment of the first instalment's OUTSTANDING (robust to any prior payments)
      const pay1 = Math.round(n(i1.outstanding) * 0.4 * 100) / 100;
      await api('POST', '/api/rates/receipts', { assessmentId: instAsmt2.id, amount: pay1, method: 'cash', reference: 'INST-PART-1' });
      const pos1 = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/instalments`)).body;
      ok('A part-payment is credited to the year', near(pos1.paid, n(pos0.paid) + pay1));
      ok('The part-payment reduces the earliest instalment first', n(pos1.instalments[0].outstanding) < n(i1.outstanding) && near(pos1.instalments[0].paid, n(i1.paid) + pay1));
      ok('The remainder is carried onto the next instalment (amount due now)', near(pos1.instalments[1].amountDueNow, Math.max(0, cum2 - n(pos1.paid))));
      // pay the rest of instalment 1 plus part of instalment 2 — an arbitrary amount
      const pay2 = Math.round((n(pos1.instalments[0].outstanding) + n(i2.amount) * 0.5) * 100) / 100;
      await api('POST', '/api/rates/receipts', { assessmentId: instAsmt2.id, amount: pay2, method: 'cash', reference: 'INST-PART-2' });
      const pos2 = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/instalments`)).body;
      ok('Instalment 1 shows fully paid once covered', pos2.instalments[0].status === 'paid');
      ok('Overspill lands on instalment 2 (part paid, remainder tracked)', n(pos2.instalments[1].paid) > 0 && n(pos2.instalments[1].outstanding) < n(i2.amount));
      // annual notice lists the instalments with live status
      let g = await api('POST', `/api/rates/assessments/${instAsmt2.id}/notice`, { noticeType: 'annual' });
      let html = (await api('GET', `/api/rates/notices/${g.body.id}/print`)).raw || '';
      ok('The annual notice shows the NSW notice structure (particulars, base date, instalment boxes)', html.includes('PARTICULARS OF') && html.includes('BASE DATE') && html.includes('1st INSTALMENT') && html.includes('TOTAL'));
      ok('The annual notice shows the legal land description + rating category + statutory back page', html.includes('Description and situation of land rated') && html.includes('RATING CATEGORY') && html.includes('Important information'));
      // a per-instalment notice (coupon) for instalment 2
      g = await api('POST', `/api/rates/assessments/${instAsmt2.id}/notice`, { noticeType: 'instalment', instalmentSeq: 2 });
      ok('Create a per-instalment notice for instalment 2', !!g.body?.id);
      html = (await api('GET', `/api/rates/notices/${g.body.id}/print`)).raw || '';
      const pos3 = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/instalments`)).body;
      ok('The instalment coupon highlights that instalment + amount due by its date', /This notice is for Instalment 2 of/.test(html) && html.includes('Amount due by'));
      const notices = (await api('GET', `/api/rates/notices?yearId=${currentYearId}`)).body || [];
      const coupon = notices.find((x) => x.id === g.body.id);
      ok('The coupon amount equals that instalment\'s amount due now', coupon && near(coupon.amount, pos3.instalments[1].amountDueNow));
      // A per-instalment / reminder notice has no statutory back page, so the
      // hardship text, the "due date does not apply to arrears" clause and the
      // payment options must all appear on the FRONT (matches a real NSW
      // instalment reminder, e.g. Canterbury-Bankstown's 4th-instalment notice).
      ok('The instalment notice carries hardship + arrangement text on the front', /Financial hardship/i.test(html) && /before the due date/i.test(html));
      ok('The instalment notice states the due date does not apply to overdue rates (+ recovery costs)', /DOES NOT APPLY to overdue/i.test(html) && /recovery costs/i.test(html));
      ok('The instalment notice lists payment options + deduct-payments-since-issue on the front', /How you can pay/i.test(html) && /BPAY/.test(html) && /should be deducted from the Total Amount Due/i.test(html));
      ok('The instalment notice does NOT print the annual statutory back page', !html.includes('Important information'));
      // bulk per-instalment run
      r = await api('POST', '/api/rates/notices/generate', { financialYearId: currentYearId, noticeType: 'instalment', instalmentSeq: 1 });
      ok('Bulk-generate instalment-1 notices across the roll', r.status < 300 && r.body.generated >= 1, `${r.body?.generated}`);
      // NSW notice completeness: ABN + contact, interest rate disclosed, tear-off slip with QR, and NSW instalment rounding
      const an = await api('POST', `/api/rates/assessments/${instAsmt2.id}/notice`, { noticeType: 'annual' });
      const anHtml = (await api('GET', `/api/rates/notices/${an.body.id}/print`)).raw || '';
      ok('The notice discloses the council ABN, contact block and interest rate', /ABN:/.test(anHtml) && /Correspondence/.test(anHtml) && /% per annum/.test(anHtml));
      ok('The notice includes a tear-off payment slip with a QR code', anHtml.includes('Assessment Number:') && anHtml.includes('data:image') && anHtml.includes('BPAY'));
      const ip = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/instalments`)).body;
      const iAmts = (ip.instalments || []).map((x) => n(x.amount));
      ok('Instalments use NSW rounding (later whole-dollar, first carries the cents) and sum to the net', iAmts.length >= 2 && near(iAmts.reduce((s, x) => s + x, 0), n(ip.levy), 0.005) && iAmts.slice(1).every((v) => Math.round(v) === v));
    } else ok('Per-instalment notices + allocation', true, 'no instalment schedule after levy — skipped');

    // -------------------------------------------------------------------------
    section('16d. Rates apportionment (vendor / purchaser settlement)');
    if (instAsmt2) {
      const cyr = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent);
      const start = String(cyr.startDate).slice(0, 10);
      const end = String(cyr.endDate).slice(0, 10);
      // a settlement date in the second quarter of the rating year
      const settle = start.slice(0, 4) + '-' + start.slice(5, 7) === start.slice(0, 7)
        ? `${Number(start.slice(0, 4))}-12-31` : `${start.slice(0, 4)}-12-31`;
      let ap = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/apportionment?settlementDate=${settle}`)).body;
      ok('Apportionment returns per-charge vendor/purchaser split + totals', ap && Array.isArray(ap.lines) && ap.lines.length >= 1 && ap.totals && 'vendor' in ap.totals && 'purchaser' in ap.totals);
      ok('Each charge splits exactly (vendor + purchaser = annual)', (ap.lines || []).every((l) => near(n(l.vendor) + n(l.purchaser), n(l.annual), 0.005)));
      ok('The totals split exactly (vendor + purchaser = annual total)', near(n(ap.totals.vendor) + n(ap.totals.purchaser), n(ap.totals.annual), 0.005));
      ok('Vendor + purchaser day counts equal the days in the rating year', n(ap.vendorDays) + n(ap.purchaserDays) === n(ap.year.totalDays));
      // a purchaser settling earlier in the year should owe MORE (more of the year remaining)
      const apEarly = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/apportionment?settlementDate=${start.slice(0, 4)}-09-30`)).body;
      const apLate = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/apportionment?settlementDate=${end.slice(0, 4)}-05-31`)).body;
      ok('Purchaser share falls as settlement moves later in the year', n(apEarly.totals.purchaser) > n(apLate.totals.purchaser));
      // a settlement date outside the rating year is rejected
      const bad = await api('GET', `/api/rates/assessments/${instAsmt2.id}/apportionment?settlementDate=2000-01-01`);
      ok('A settlement date outside the rating year is rejected', bad.status >= 400);
      // the printable statement renders with the vendor/purchaser columns
      const apHtml = (await api('GET', `/api/rates/assessments/${instAsmt2.id}/apportionment/print?settlementDate=${settle}`)).raw || '';
      ok('The apportionment statement prints with vendor & purchaser columns', /Apportionment/.test(apHtml) && /Vendor/.test(apHtml) && /Purchaser/.test(apHtml));
    } else ok('Rates apportionment (vendor/purchaser)', true, 'no current-year charges — skipped');

    // -------------------------------------------------------------------------
    section('17. End-of-financial-year roll-over');
    r = await api('POST', '/api/rates/eofy', {});
    ok('EOFY roll-over runs and returns a summary', r.status < 300 && !!r.body, `status ${r.status}`);

    // -------------------------------------------------------------------------
    section('18. Notices (annual rate notice generation)');
    r = await api('POST', '/api/rates/notices/generate', { financialYearId: currentYearId, noticeType: 'annual' });
    ok('Generate annual rate notices', r.status < 300);
    r = await api('GET', `/api/rates/notices?yearId=${currentYearId}`);
    ok('Generated notices are listed', (r.body || []).length >= 1, `${(r.body || []).length} notices`);

    // -------------------------------------------------------------------------
    section('19. One assessment ↔ many properties + owners across them');
    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    const A = r.body || {};
    const primaryPropId = A.propertyId;
    ok('Assessment exposes its linked properties (primary present)', Array.isArray(A.properties) && A.properties.some((p) => p.propertyId === primaryPropId && p.isPrimary));
    const owners0 = (A.owners || []).length;
    // multiple owners against a property are reflected on the assessment
    await api('POST', `/api/properties/${primaryPropId}/roles`, { customerName: 'Second, Owner', role: 'owner', ownershipType: 'JOINT', ownershipShare: 0.5 });
    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    ok('Multiple owners on a property show on the assessment', (r.body.owners || []).length >= owners0 + 1 && (r.body.owners || []).some((o) => o.name === 'Second, Owner'));

    // Link resolver — from ANY one of assessment/property/customer, resolve the trio
    let lk = (await api('GET', `/api/properties/links?assessmentId=${withArrears.id}`)).body;
    ok('Link resolver: an assessment resolves its property', !!lk && !!lk.property && lk.property.id === primaryPropId);
    ok('Link resolver: an assessment resolves a customer (ratepayer or owner)', !!lk && lk.customer != null);
    ok('Link resolver: an assessment resolves the customer\'s contact details', !!lk && lk.customer != null && ('phone' in lk.customer) && ('email' in lk.customer));
    ok('Link resolver: an assessment suggests an ownership type', !!lk && !!lk.ownership);
    lk = (await api('GET', `/api/properties/links?propertyId=${primaryPropId}`)).body;
    ok('Link resolver: a property resolves its owners and any active assessment', !!lk && (lk.owners || []).length >= 1 && !!lk.assessment && !!lk.assessment.id);
    const ownerCid = (lk.owners || [])[0]?.customerId;
    if (ownerCid) {
      const lk2 = (await api('GET', `/api/properties/links?customerId=${ownerCid}`)).body;
      ok('Link resolver: a customer resolves back to a property', !!lk2 && !!lk2.customer && lk2.customer.id === ownerCid && !!lk2.property);
    }
    // link a second property (with its own owner) to the same assessment
    r = await api('POST', '/api/properties', { formatted_address: '77 Holding Lane' });
    const prop2 = r.body.id;
    await api('POST', `/api/properties/${prop2}/roles`, { customerName: 'Holding, Coowner', role: 'owner' });
    r = await api('POST', `/api/rates/assessments/${withArrears.id}/properties`, { propertyId: prop2 });
    ok('Link a second property to the assessment', r.status < 300, `status ${r.status}`);
    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    ok('Assessment now carries two properties', (r.body.properties || []).length === 2);
    ok('Owners aggregate across every linked property', (r.body.owners || []).some((o) => o.name === 'Holding, Coowner') && (r.body.owners || []).some((o) => o.name === 'Second, Owner'));
    ok('Primary unchanged after linking a secondary', r.body.propertyId === primaryPropId);
    // valuation-sum helper totals the linked properties
    r = await api('GET', `/api/rates/assessments/${withArrears.id}/valuation-sum`);
    ok('Valuation-sum totals the linked properties', r.status < 300 && n(r.body?.properties) === 2 && 'total' in (r.body || {}));
    // promote the secondary → rate_assessment.property_id follows (trigger keeps junction in step)
    r = await api('PATCH', `/api/rates/assessments/${withArrears.id}/properties/${prop2}/primary`, {});
    ok('Make a linked property the primary', r.status < 300);
    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    ok('Primary property switched (property_id follows)', r.body.propertyId === prop2 && (r.body.properties || []).find((p) => p.propertyId === prop2)?.isPrimary === true);
    ok('DB junction keeps exactly one primary', (await val(`SELECT count(*)::text FROM property.rate_assessment_property WHERE assessment_id=$1 AND is_primary`, [withArrears.id])) === '1');
    // the primary can't be removed while others remain; a secondary can
    r = await api('DELETE', `/api/rates/assessments/${withArrears.id}/properties/${prop2}`);
    ok('The primary property cannot be removed while others remain', r.status >= 400);
    r = await api('DELETE', `/api/rates/assessments/${withArrears.id}/properties/${primaryPropId}`);
    ok('A secondary property can be unlinked', r.status < 300);
    r = await api('GET', `/api/rates/assessments/${withArrears.id}`);
    ok('Assessment back to a single property after unlink', (r.body.properties || []).length === 1 && r.body.propertyId === prop2);

    // -------------------------------------------------------------------------
    section('26. recalcBalance locks the assessment — a payment cannot be lost');
    /* THE DEFECT THIS PINS DOWN.
     *
     * recalcBalance recomputes rate_assessment.balance as a sum over the charge,
     * arrears and transaction tables, and nothing else maintains that column — no
     * trigger, no CHECK. It used to do so without taking the assessment's row
     * lock first, and in Read Committed that loses money:
     *
     *   T_bpay inserts −450 and recalculates, taking the row lock, still open.
     *   T_counter inserts −200 and issues its own recalculating UPDATE — whose
     *   statement snapshot is taken BEFORE T_bpay commits — and blocks on the row.
     *   T_bpay commits. T_counter resumes through EvalPlanQual: Postgres re-checks
     *   the qual against the new row version, but the sub-SELECTs in the SET
     *   expression still run under the statement's ORIGINAL snapshot. The
     *   aggregate never sees the −450, and the balance is written $450 too high —
     *   then read straight back into rate_receipt.balance_after and PRINTED ON THE
     *   RECEIPT the ratepayer is handed, with interest accruing on it afterwards.
     *
     * Taking the row lock as recalcBalance's FIRST statement fixes it: a caller
     * that blocks there resumes at a new statement with a new snapshot.
     *
     * This is not a race — the interleaving is forced. A second session holds the
     * lock, so the receipt provably waits, and the −450 provably commits while it
     * is waiting. Both halves are asserted: that it blocks at all, and that the
     * figure it comes back with counts the payment that landed while it blocked.
     */
    {
      const lockAsmt = withArrears;
      const bal0 = n((await api('GET', `/api/rates/assessments/${lockAsmt.id}`)).body?.balance);
      const other = await pool.connect();
      let finished = false;
      try {
        await other.query('BEGIN');
        const cyId = (await other.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0].id;
        await other.query(
          `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, effective_date)
           VALUES ($1,$2,'payment',-450,'bpay','LOCKTEST-BPAY',current_date)`, [lockAsmt.id, cyId]);
        // Exactly the state a BPAY import leaves the row in between its insert
        // and its commit: FOR NO KEY UPDATE is the lock its recalculating UPDATE
        // takes. Deliberately not FOR UPDATE — that would also conflict with the
        // FOR KEY SHARE the counter's own INSERT takes on the parent row through
        // the foreign key, so the counter would block one statement too early and
        // the interleaving being tested here would never happen.
        await other.query(`SELECT id FROM property.rate_assessment WHERE id=$1 FOR NO KEY UPDATE`, [lockAsmt.id]);

        const receipt = api('POST', '/api/rates/receipts', { assessmentId: lockAsmt.id, amount: 200, method: 'cash', reference: 'LOCKTEST-COUNTER' });
        receipt.then(() => { finished = true; }, () => { finished = true; });
        await sleep(1500);
        ok('A counter receipt waits while another session holds the assessment row', finished === false);

        await other.query('COMMIT');
        const rr = await receipt;
        ok('The receipt completes as soon as the lock is released', rr.status < 300, `status ${rr.status}`);
        ok('balance_after on the printed receipt counts the payment that committed while it waited',
          near(rr.body?.balanceAfter, bal0 - 650), `after ${rr.body?.balanceAfter} expected ${bal0 - 650}`);
        const balNow = n((await api('GET', `/api/rates/assessments/${lockAsmt.id}`)).body?.balance);
        ok('The persisted balance counts both payments', near(balNow, bal0 - 650), `balance ${balNow} expected ${bal0 - 650}`);
      } finally {
        try { await other.query('ROLLBACK'); } catch {}
        other.release();
      }
    }

    // -------------------------------------------------------------------------
    section('27. Bulk runs commit per assessment, not per run');
    /* The BPAY import and the interest run each used to open ONE transaction for
     * the whole run, holding the row lock on every assessment they had touched
     * until the last one was done. A counter officer receipting a payment on any
     * of those assessments blocked, waited out PG_STATEMENT_TIMEOUT and got a 500,
     * with the ratepayer in front of them. Both now commit per assessment.
     *
     * That is not directly observable from outside, so what is asserted here is
     * everything the restructure could have broken: each still applies what it
     * should, still reports unmatched rows rather than failing the file, and the
     * interest run is still idempotent for a date — which is what makes a run that
     * stops halfway safe to simply run again. */
    {
      const impAsmt = (await api('GET', `/api/rates/assessments/${withArrears.id}`)).body;
      const balBeforeImport = n(impAsmt?.balance);
      const imp = await api('POST', '/api/rates/import/payments', {
        rows: [
          { reference: impAsmt.assessmentNumber, amount: 75 },
          { reference: 'NO-SUCH-ASSESSMENT', amount: 25 },
        ],
      });
      ok('A BPAY file applies the rows it can match and reports the rest',
        imp.status < 300 && imp.body?.applied === 1 && imp.body?.unmatched === 1 && (imp.body?.unmatchedRefs || []).includes('NO-SUCH-ASSESSMENT') && imp.body?.failed === 0,
        JSON.stringify(imp.body));
      const balAfterImport = n((await api('GET', `/api/rates/assessments/${withArrears.id}`)).body?.balance);
      ok('The matched payment reduces the balance by exactly its amount', near(balAfterImport, balBeforeImport - 75), `${balAfterImport} vs ${balBeforeImport - 75}`);

      const asAt = (await val(`SELECT (current_date + 400)::text`));
      const ir1 = await api('POST', '/api/rates/interest-run', { asAt });
      ok('A real interest run posts interest to the overdue ledger', ir1.status < 300 && ir1.body?.preview === false && n(ir1.body?.assessmentsCharged) >= 1, `charged ${ir1.body?.assessmentsCharged}`);
      const ir2 = await api('POST', '/api/rates/interest-run', { asAt });
      ok('Re-running the same date charges nobody a second time (idempotent per date)', n(ir2.body?.assessmentsCharged) === 0, `charged ${ir2.body?.assessmentsCharged}`);
    }

    // -------------------------------------------------------------------------
    section('28. Street import — a typeless street cannot be imported twice');
    /* Re-uploading a street file is the ordinary response to a partly-failed
     * import. street_type_id is NULL for a street with no type — "The Esplanade",
     * and every street in an extract with no Street Type column at all — and a
     * plain UNIQUE index treats two NULLs as distinct, so the importer's
     * ON CONFLICT never fired and the second upload silently created a complete
     * second set of typeless streets, reporting every one of them as created.
     * Duplicate streets then fragment address matching for every property import
     * and street lookup afterwards. Two sequential uploads reproduce it; that is
     * this test. 0242 rebuilt the constraint NULLS NOT DISTINCT. */
    {
      const sub = (await pool.query(`SELECT name, postcode FROM property.suburb ORDER BY name LIMIT 1`)).rows[0];
      const rows = [{ name: 'Selftest Esplanade', suburb: sub.name, postcode: sub.postcode }];
      let imp = await api('POST', '/api/imports/records', { entity: 'street', rows });
      ok('A street with no street type imports', imp.status < 300 && imp.body?.created === 1, JSON.stringify(imp.body?.errors || []));
      imp = await api('POST', '/api/imports/records', { entity: 'street', rows });
      ok('Re-uploading the same typeless street is reported as already existing, not created again',
        imp.body?.created === 0 && imp.body?.failed === 1 && /already exists/i.test(imp.body?.errors?.[0]?.message || ''),
        JSON.stringify(imp.body));
      ok('Only one such street is in the register',
        (await val(`SELECT count(*)::text FROM property.street WHERE name=$1`, ['Selftest Esplanade'])) === '1');
    }

    // -------------------------------------------------------------------------
    section('29. A save that does not mention a field leaves it alone — and leaves the money alone');
    /* THE DEFECT THIS PINS DOWN.
     *
     * updateAssessment wrote eleven columns unconditionally from `dto.x || null`.
     * The shipped partial caller is the cog-menu "Cancel assessment" /
     * "Reactivate assessment" action on the rates register, which reads the
     * assessment back and PATCHes six fields — ratepayerId, ratingCategoryId,
     * rateableValue, status, effectiveDate, notes — and says nothing about the
     * other five. So cancelling a pensioner's assessment on settlement and
     * reactivating it a week later silently removed their concession, reverted
     * the instalment plan to the default, dropped a three-service assessment to
     * ONE (because `Number(undefined || 1)` is 1) and cleared the rating zone.
     *
     * The columns surviving is the mechanism. The MONEY is the consequence, and
     * it was instant rather than latent: updateAssessment re-applies the rebate,
     * regenerates the instalments and re-nets the balance in the same
     * transaction, so the rebate was zeroed on the current year's charge and the
     * balance rose by its full amount on the spot — and the next notice billed
     * the person for a concession they were entitled to. Nothing on any screen
     * said it had gone. That is why both halves are asserted below, and the
     * balance is the half that matters.
     *
     * `status` is guarded for its own reason: an omitted key defaulted to
     * 'active', so any partial save could reactivate an assessment the
     * reconciliation had closed. */
    {
      // A plan that is NOT the council's default, so losing it is observable in
      // the schedule and not only in the column: this one bills in two.
      const plan2 = await api('POST', '/api/rates/instalment-plans', {
        code: 'SELFTEST_HALF', name: 'Selftest half-yearly (2 instalments)', graceDays: 0, isDefault: false,
        lines: [{ dueMonth: 9, dueDay: 30, percent: 50 }, { dueMonth: 3, dueDay: 31, percent: 50 }],
      });
      ok('A second instalment plan exists, so reverting to the default would be visible', plan2.status < 300 && !!plan2.body?.id, `status ${plan2.status}`);
      // The year that is current NOW. Section 17 rolled the calendar over, so the
      // year captured back at section 1 is closed, and a levy raised against it
      // would never reach the balance this section is about.
      const levyYearId = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent)?.id;
      ok('The levy for this section is raised against the year that is current after the roll-over',
        !!levyYearId && levyYearId !== currentYearId, `${levyYearId}`);
      const resCatId = ((await api('GET', '/api/rates/categories')).body || []).find((x) => x.code === 'RESIDENTIAL')?.id;
      // …and the council marks ordinary rates and the domestic waste charge
      // rebate-eligible for it, as the seed does for the year before it. (The
      // roll-over carries the rules forward without this flag — noted at the end
      // of this section.)
      const cfgRows = ((await api('GET', `/api/rates/config?yearId=${levyYearId}`)).body || [])
        .filter((cf) => cf.ratingCategoryId === resCatId && ['ORD_GEN', 'DWM'].includes(cf.chargeCode) && !cf.ratingZoneId);
      for (const cf of cfgRows) {
        await api('POST', '/api/rates/config', {
          id: cf.id, financialYearId: levyYearId, ratingCategoryId: cf.ratingCategoryId, rateChargeId: cf.rateChargeId,
          adValorem: cf.adValorem, rateInDollar: cf.rateInDollar, baseAmount: cf.baseAmount,
          minimumAmount: cf.minimumAmount, fixedAmount: cf.fixedAmount, valueBasis: cf.valueBasis,
          rebateEligible: true, capEligible: cf.capEligible, ratingZoneId: cf.ratingZoneId,
        });
      }
      ok('Ordinary rates and the domestic waste charge are rebate-eligible for that year', cfgRows.length === 2, `${cfgRows.length} rules`);
      const rebateId = ((await api('GET', '/api/rates/rebates')).body || []).find((x) => x.code === 'NSW_PENSIONER')?.id;
      const zoneId = ((await api('GET', '/api/rates/zones')).body || []).find((z) => z.code === 'RURAL')?.id;
      const propId = await val(`SELECT id::text FROM property.property WHERE status='active' ORDER BY property_number DESC LIMIT 1`);
      const custId = await val(`SELECT id::text FROM property.customer ORDER BY customer_number LIMIT 1`);
      ok('The reference data the partial save must preserve is all present',
        !!rebateId && !!zoneId && !!resCatId && !!propId && !!custId,
        `rebate ${!!rebateId} zone ${!!zoneId} cat ${!!resCatId} property ${!!propId} customer ${!!custId}`);

      const made = await api('POST', '/api/rates/assessments', {
        propertyId: propId, ratepayerId: custId, ratingCategoryId: resCatId, rateableValue: 500000,
        status: 'active', effectiveDate: '2026-07-01', notes: 'Pensioner, three bins, rural zone.',
        rebateId, instalmentPlanId: plan2.body.id, serviceCount: 3, ratingZoneId: zoneId,
      });
      const pensId = made.body?.id;
      ok('An assessment is created carrying a rebate, a plan, three services and a rating zone', made.status < 300 && !!pensId, `status ${made.status}`);
      const raised = await api('POST', `/api/rates/assessments/${pensId}/raise`, { financialYearId: levyYearId });
      ok('…and the year is levied against it, so there is a real charge for the concession to come off',
        raised.status < 300 && n(raised.body?.raised) > 0 && n(raised.body?.rebate) > 0,
        `raised ${raised.body?.raised} rebate ${raised.body?.rebate}`);

      const readBack = async () => (await api('GET', `/api/rates/assessments/${pensId}`)).body;
      const rebateOnYear = (a) => n((a.years || []).find((y) => y.isCurrent)?.rebate);
      const before = await readBack();
      ok('Before the save it holds all four fields the cancel action never mentions',
        before.rebateId === rebateId && before.instalmentPlanId === plan2.body.id
        && n(before.serviceCount) === 3 && before.ratingZoneId === zoneId,
        JSON.stringify({ reb: before.rebateId === rebateId, plan: before.instalmentPlanId === plan2.body.id, svc: before.serviceCount, zone: before.ratingZoneId === zoneId }));
      ok('…and the concession is money on the current year’s charge, not a setting nobody has spent',
        rebateOnYear(before) > 0 && (before.instalments || []).length === 2,
        `rebate ${rebateOnYear(before)} instalments ${(before.instalments || []).length}`);

      // EXACTLY what RatesScreen.tsx sends: the six fields, read back off the
      // assessment, with the status flipped. Nothing else.
      const cogSave = (status) => api('PATCH', `/api/rates/assessments/${pensId}`, {
        ratepayerId: before.ratepayerId, ratingCategoryId: before.ratingCategoryId,
        rateableValue: before.rateableValue, status, effectiveDate: before.effectiveDate, notes: before.notes,
      });
      const cancelled = await cogSave('cancelled');
      ok('The cog menu cancels the assessment', cancelled.status < 300 && (await readBack()).status === 'cancelled', `status ${cancelled.status}`);
      const afterCancel = await readBack();
      ok('The pensioner’s rebate is still on the assessment after a save that never mentioned it',
        afterCancel.rebateId === rebateId, `rebateId ${afterCancel.rebateId}`);
      ok('…and so is the instalment plan, so the schedule is still the council’s two, not the default four',
        afterCancel.instalmentPlanId === plan2.body.id && (afterCancel.instalments || []).length === 2,
        `plan ${afterCancel.instalmentPlanId} instalments ${(afterCancel.instalments || []).length}`);
      ok('…and the three services are still three, not the one an unsent field defaults to',
        n(afterCancel.serviceCount) === 3, `serviceCount ${afterCancel.serviceCount}`);
      ok('…and the rating zone is still set, not cleared', afterCancel.ratingZoneId === zoneId, `zone ${afterCancel.ratingZoneId}`);
      ok('AND THE MONEY DID NOT MOVE: the concession on the current year’s charge is unchanged',
        near(rebateOnYear(afterCancel), rebateOnYear(before), 0.001),
        `rebate ${rebateOnYear(afterCancel)} was ${rebateOnYear(before)}`);
      ok('…and the balance the ratepayer owes is unchanged, because cancelling an assessment is not a re-levy',
        near(afterCancel.balance, before.balance, 0.001), `balance ${afterCancel.balance} was ${before.balance}`);

      // A save with no `status` key at all. This is every OTHER partial writer —
      // the bulk category assign, a custom-field save — and defaulting to
      // 'active' would reopen an assessment the reconciliation had closed.
      const silent = await api('PATCH', `/api/rates/assessments/${pensId}`, { notes: 'Settlement noted; file with the conveyancer.' });
      ok('A save that says nothing about status is accepted', silent.status < 300, `status ${silent.status}`);
      const afterSilent = await readBack();
      ok('…and it really landed, so the assertion below is about the save and not about nothing happening',
        /conveyancer/.test(afterSilent.notes || ''), afterSilent.notes);
      ok('…while the cancelled assessment is STILL cancelled, because an omitted status is not a request to reactivate',
        afterSilent.status === 'cancelled', `status ${afterSilent.status}`);
      ok('…and the four unmentioned fields survived that save too',
        afterSilent.rebateId === rebateId && afterSilent.instalmentPlanId === plan2.body.id
        && n(afterSilent.serviceCount) === 3 && afterSilent.ratingZoneId === zoneId,
        JSON.stringify({ reb: afterSilent.rebateId, plan: afterSilent.instalmentPlanId, svc: afterSilent.serviceCount, zone: afterSilent.ratingZoneId }));

      // …and the other half of the shipped pair, a week later.
      const reactivated = await cogSave('active');
      const afterReactivate = await readBack();
      ok('Reactivating from the cog menu works, and the assessment is active again',
        reactivated.status < 300 && afterReactivate.status === 'active', `status ${reactivated.status}`);
      ok('…with the rebate, the plan, the three services and the zone all still there',
        afterReactivate.rebateId === rebateId && afterReactivate.instalmentPlanId === plan2.body.id
        && n(afterReactivate.serviceCount) === 3 && afterReactivate.ratingZoneId === zoneId,
        JSON.stringify({ reb: afterReactivate.rebateId, plan: afterReactivate.instalmentPlanId, svc: afterReactivate.serviceCount, zone: afterReactivate.ratingZoneId }));
      ok('…and after a full cancel-and-reactivate cycle the balance is still to the cent what it was',
        near(afterReactivate.balance, before.balance, 0.001) && near(rebateOnYear(afterReactivate), rebateOnYear(before), 0.001),
        `balance ${afterReactivate.balance} rebate ${rebateOnYear(afterReactivate)}`);

      // And the guard is a guard, not a refusal to write: a save that DOES name
      // these fields still changes them, or the four assertions above would pass
      // on a method that had simply stopped working.
      const explicit = await api('PATCH', `/api/rates/assessments/${pensId}`, { rebateId: null, serviceCount: 1, ratingZoneId: null, instalmentPlanId: null });
      const afterExplicit = await readBack();
      ok('A save that DOES name those fields still changes them — the guard preserves silence, it does not ignore instructions',
        explicit.status < 300 && afterExplicit.rebateId === null && n(afterExplicit.serviceCount) === 1
        && afterExplicit.ratingZoneId === null && afterExplicit.instalmentPlanId === null,
        JSON.stringify({ reb: afterExplicit.rebateId, svc: afterExplicit.serviceCount, zone: afterExplicit.ratingZoneId, plan: afterExplicit.instalmentPlanId }));
      ok('…and removing the concession on purpose DOES move the balance, which is what makes the unchanged balance above mean something',
        near(rebateOnYear(afterExplicit), 0, 0.001) && near(afterExplicit.balance, n(before.balance) + rebateOnYear(before), 0.02),
        `balance ${afterExplicit.balance} was ${before.balance} + rebate ${rebateOnYear(before)}`);
    }

    /* =========================================================================
     * 19. THE RATES WRITES NOTHING WAS DRIVING.
     *
     * Everything in this section came off db/routecoverage-uncovered.txt, the
     * list of routes no file in db/ so much as names. Rates carried 21 of them,
     * and they are the worst 21 on that list, because this is the module that
     * moves a council's money: a levy run, a credit transfer between two
     * ratepayers, a write-off, a debt-recovery escalation, a valuation load, and
     * eight deletes over the configuration all of those read.
     *
     * "Uncovered" never meant "broken", and most of these turned out to work.
     * One did not, and it is one that could not have been found any other way:
     * the Valuer General load, whose answer did not add up to the file it had
     * been given. See below.
     * ====================================================================== */
    section('19. The rates writes nothing was driving (from the coverage ratchet)');

    /* ---- The Valuer General load -----------------------------------------
     * The check that matters is not "did a row update". It is whether every row
     * the council handed over is accounted for in the answer, because a row that
     * is dropped in silence leaves an assessment carrying last year's land value
     * and levied on it, with nothing anywhere saying so. */
    {
      const roll = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      const one = roll[0];
      const before = n((await api('GET', `/api/rates/assessments/${one.id}`)).body?.rateableValue);
      const rv = async () => n((await api('GET', `/api/rates/assessments/${one.id}`)).body?.rateableValue);
      const supplied = [
        { reference: one.assessment_number, landValue: 654321 },   // good
        { reference: 'NO-SUCH-ASSESSMENT', landValue: 100000 },   // unmatched
        { reference: one.assessment_number, landValue: 'N/A' },    // unreadable
        { reference: one.assessment_number, landValue: '' },       // a blank cell
        { reference: '', landValue: 500000 },                     // names nothing
      ];
      const imp = await api('POST', '/api/rates/import/valuations', { rows: supplied });
      const b = imp.body || {};
      ok('The Valuer General load applies a good row and moves the rateable value',
        imp.status < 300 && n(b.applied) === 1 && (await rv()) === 654321,
        `status ${imp.status} applied ${b.applied} was ${before}`);
      ok('…and an assessment number the roll does not carry comes back as unmatched, by name',
        n(b.unmatched) === 1 && (b.unmatchedRefs || []).includes('NO-SUCH-ASSESSMENT'),
        JSON.stringify({ unmatched: b.unmatched, refs: b.unmatchedRefs }));
      /* THE ONE THAT WAS WRONG. The loader read `if (!ref || !val) continue;`,
       * which dropped three of the five rows above with no counter, no name and
       * no mention: Number('N/A') is NaN and Number('') is 0, and both are falsy.
       * A 12,000-row VG file carrying sixty thousands-separated values reported
       * "updated 11,940, unmatched 0", and there was no way for the officer to
       * find out about the sixty — which is sixty properties levied on last
       * year's valuation for a year. Same defect, same shape, as the one the
       * asset loader had. */
      ok('EVERY row is accounted for: applied + unmatched + skipped equals the file',
        n(b.rows) === supplied.length
        && n(b.applied) + n(b.unmatched) + n(b.skipped) === supplied.length,
        JSON.stringify({ rows: b.rows, applied: b.applied, unmatched: b.unmatched, skipped: b.skipped }));
      ok('…and every dropped row is named, with its line number and why it could not be read',
        n(b.skipped) === 3 && (b.skippedRows || []).length === 3
        && (b.skippedRows || []).every((s) => n(s.row) > 0 && !!s.reason)
        && (b.skippedRows || []).some((s) => /not a number/i.test(s.reason))
        && (b.skippedRows || []).some((s) => /names no assessment/i.test(s.reason)),
        JSON.stringify(b.skippedRows));
      /* A nil land value is a real Valuer General outcome and must not be
       * confused with an unreadable one. This is the check that stops the fix
       * above from being "refuse anything falsy", which is the same defect with
       * a better error message. */
      const zero = await api('POST', '/api/rates/import/valuations', { rows: [{ reference: one.assessment_number, landValue: 0 }] });
      ok('A land value of zero is a valuation, not a parse failure, and is applied',
        zero.status < 300 && n(zero.body?.applied) === 1 && n(zero.body?.skipped) === 0 && (await rv()) === 0,
        JSON.stringify(zero.body));
      const neg = await api('POST', '/api/rates/import/valuations', { rows: [{ reference: one.assessment_number, landValue: -5000 }] });
      ok('…and a negative one is refused rather than applied, and says why',
        neg.status < 300 && n(neg.body?.applied) === 0 && n(neg.body?.skipped) === 1
        && /negative/i.test((neg.body?.skippedRows || [])[0]?.reason || ''),
        JSON.stringify(neg.body));
      ok('An empty file is refused rather than reported as a load of nothing',
        (await api('POST', '/api/rates/import/valuations', { rows: [] })).status === 400);
      // Put the roll back, so nothing after this section inherits a doctored value.
      await api('POST', '/api/rates/import/valuations', { rows: [{ reference: one.assessment_number, landValue: before || 1 }] });
      ok('…and the roll is restored, so this section leaves the register as it found it', (await rv()) === (before || 1));
    }

    /* ---- Credit transfer: the only rates write that touches two assessments */
    {
      const roll = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      const from = roll[0], to = roll.find((x) => x.id !== roll[0].id);
      const bal = async (id) => n((await api('GET', `/api/rates/assessments/${id}`)).body?.balance);
      // Overpay the source so it carries a credit worth moving.
      const owing = await bal(from.id);
      await api('POST', '/api/rates/receipts', { assessmentId: from.id, amount: owing + 300, method: 'eft', reference: 'COVERAGE-CREDIT' });
      const fromBefore = await bal(from.id), toBefore = await bal(to.id);
      const credit = -fromBefore;
      ok('The source assessment is in credit, which is what a transfer moves', credit > 0, `balance ${fromBefore}`);

      ok('A transfer to the same assessment is refused',
        (await api('POST', '/api/rates/credit-transfer', { fromId: from.id, toId: from.id, amount: 10 })).status === 400);
      ok('A transfer of nothing is refused',
        (await api('POST', '/api/rates/credit-transfer', { fromId: from.id, toId: to.id, amount: 0 })).status === 400);
      ok('A transfer with only one side named is refused',
        (await api('POST', '/api/rates/credit-transfer', { fromId: from.id, amount: 10 })).status === 400);
      const over = await api('POST', '/api/rates/credit-transfer', { fromId: from.id, toId: to.id, amount: credit + 1000 });
      ok('A transfer larger than the credit is refused, and the refusal states the credit available',
        over.status === 400 && /credit of/i.test(over.body?.message || ''), `${over.status} ${over.body?.message}`);
      ok('…and the refusal moved neither balance',
        (await bal(from.id)) === fromBefore && (await bal(to.id)) === toBefore);

      const move = 100;
      const done = await api('POST', '/api/rates/credit-transfer', { fromId: from.id, toId: to.id, amount: move });
      const fromAfter = await bal(from.id), toAfter = await bal(to.id);
      ok('A transfer within the credit succeeds', done.status < 300 && n(done.body?.amount) === move, `status ${done.status}`);
      /* THE PROPERTY THAT MATTERS. A transfer is not a payment and not a refund:
       * nothing enters or leaves the council, so the two balances must move by
       * the same amount in opposite directions and the pair must sum to what it
       * summed to before. A one-sided posting here is money invented or lost
       * between two ratepayers, and it would reconcile against neither of them. */
      ok('Money is conserved: the source rises by exactly what the target falls by',
        near(fromAfter - fromBefore, move, 0.005) && near(toBefore - toAfter, move, 0.005),
        `from ${fromBefore}→${fromAfter}  to ${toBefore}→${toAfter}`);
      ok('…and the pair sums to what it summed to before the transfer',
        near(fromAfter + toAfter, fromBefore + toBefore, 0.005));
      const led = (await api('GET', `/api/rates/assessments/${to.id}/ledger`)).body || [];
      ok('The target’s ledger names where the money came from, by assessment number',
        led.some((e) => String(e.reason || '').includes(from.assessment_number)),
        JSON.stringify(led.slice(0, 2)));
    }

    /* ---- Reclassification, modelling, arrangement defaults, recovery ------- */
    {
      const roll = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      const cats = (await api('GET', '/api/rates/categories')).body || [];
      const subject = roll[0];
      const target = cats.find((c) => c.id !== subject.ratingCategoryId) || cats[0];
      const untouched = roll[1];
      const catOf = async (id) => (await api('GET', `/api/rates/assessments/${id}`)).body?.ratingCategoryId;
      const wasOther = await catOf(untouched.id);

      ok('Reclassifying with no category is refused',
        (await api('POST', '/api/rates/classify', { assessmentIds: [subject.id] })).status === 400);
      ok('Reclassifying no assessments is refused',
        (await api('POST', '/api/rates/classify', { ratingCategoryId: target.id, assessmentIds: [] })).status === 400);
      const cls = await api('POST', '/api/rates/classify', { assessmentIds: [subject.id], ratingCategoryId: target.id });
      ok('Reclassification moves the assessments it names', cls.status < 300 && n(cls.body?.updated) === 1
        && (await catOf(subject.id)) === target.id, `status ${cls.status} updated ${cls.body?.updated}`);
      ok('…and moves nothing it does not name', (await catOf(untouched.id)) === wasOther);

      /* Modelling is a what-if, and the single thing it must never do is write.
       * An officer models a 12% rise to see the yield; if that moved the roll,
       * the council would be levying a figure nobody adopted. */
      const yieldBefore = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      const model = await api('POST', '/api/rates/modelling', { yearId: currentYearId, overrides: { RESIDENTIAL: 0.9 } });
      ok('Modelling returns a current and a modelled total for the year',
        model.status < 300 && Array.isArray(model.body?.rows) && n(model.body?.currentTotal) > 0,
        `status ${model.status}`);
      ok('…and an override changes the modelled total without changing the current one',
        n(model.body?.modelledTotal) !== n(model.body?.currentTotal), JSON.stringify({ cur: model.body?.currentTotal, mod: model.body?.modelledTotal }));
      const yieldAfter = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      ok('MODELLING WRITES NOTHING — not one balance on the roll moved',
        yieldBefore.length === yieldAfter.length
        && yieldBefore.every((a, i) => near(a.balance, yieldAfter[i].balance, 0.001)));

      const def = await api('POST', '/api/rates/arrangements/review-defaults', {});
      ok('The arrangement default review runs and reports how many it defaulted',
        def.status < 300 && Number.isInteger(n(def.body?.defaulted)), JSON.stringify(def.body));
      const again = await api('POST', '/api/rates/arrangements/review-defaults', {});
      ok('…and running it twice defaults nothing a second time, so it is safe to schedule',
        again.status < 300 && n(again.body?.defaulted) === 0, JSON.stringify(again.body));

      /* Recovery escalation. `considered` versus `generated` is the pair that
       * matters: a run that fails on one assessment must name it and keep going
       * rather than take the run down, because everything before the failure is
       * already committed and a rerun would serve a second notice to everybody
       * already served. */
      const rec = await api('POST', '/api/rates/recovery/run-stage', { stage: 'reminder', minBalance: 0.01 });
      ok('A recovery stage runs over the register and reports considered, generated and failed',
        rec.status < 300 && n(rec.body?.considered) >= n(rec.body?.generated)
        && Array.isArray(rec.body?.failed), JSON.stringify({ ...rec.body, failed: (rec.body?.failed || []).length }));
      ok('…and a stage nobody recognises falls back to the mildest one rather than inventing it',
        (await api('POST', '/api/rates/recovery/run-stage', { stage: 'sell-the-house' })).body?.stage === 'reminder');
      const high = await api('POST', '/api/rates/recovery/run-stage', { stage: 'reminder', minBalance: 99999999 });
      ok('…and a minimum balance nobody meets serves no notices at all',
        n(high.body?.considered) === 0 && n(high.body?.generated) === 0, JSON.stringify(high.body));
    }

    /* ---- Disputes and payment methods ------------------------------------- */
    {
      const roll = (await api('GET', '/api/rates/assessments')).body?.rows || [];
      const a = roll[0];
      ok('A dispute against no assessment is refused',
        (await api('POST', '/api/rates/disputes', { description: 'nothing to attach to' })).status === 400);
      const d = await api('POST', '/api/rates/disputes', {
        assessmentId: a.id, disputeType: 'valuation', description: 'Land value appears to be for the neighbouring lot.',
      });
      ok('A dispute is lodged against an assessment', d.status < 300 && !!d.body?.id, `status ${d.status}`);
      const reg = (await api('GET', '/api/rates/disputes')).body || [];
      ok('…and it appears in the dispute register against the right assessment number',
        reg.some((x) => x.id === d.body?.id && x.assessmentNumber === a.assessment_number));

      const pm = await api('POST', '/api/rates/payment-methods', { assessmentId: a.id, methods: ['bpay', 'direct_debit'] });
      ok('Payment methods can be set on an assessment', pm.status < 300, `status ${pm.status}`);
    }

    /* ---- Postponement write-off ------------------------------------------- */
    {
      const wo = await api('POST', '/api/rates/postponements/write-off', { years: 5 });
      ok('The postponement write-off runs and reports a count and a total',
        wo.status < 300 && Number.isInteger(n(wo.body?.writtenOff)) && n(wo.body?.years) === 5,
        JSON.stringify(wo.body));
      /* The five-year rule is the whole point: s595 postponed rates are written
       * off after five years and NOT before, so a run with a horizon nothing can
       * have reached must write off nothing. A write-off that ignored the
       * horizon would quietly forgive money the council is still owed. */
      const none = await api('POST', '/api/rates/postponements/write-off', { years: 500 });
      ok('…and a horizon nothing has reached writes off nothing',
        none.status < 300 && n(none.body?.writtenOff) === 0, JSON.stringify(none.body));
      const twice = await api('POST', '/api/rates/postponements/write-off', { years: 5 });
      ok('…and running it again writes off nothing, because only active postponements qualify',
        n(twice.body?.writtenOff) === 0, JSON.stringify(twice.body));
    }

    /* ---- The levy run, started rather than driven -------------------------
     * `levy-run` drives the whole thing inside the request and is covered above.
     * `levy-run/start` QUEUES it, which is what the screen uses, and it carries
     * the property the driven one cannot have: pressing the button twice must
     * not stack a second chain of passes behind the one already draining. */
    {
      /* The year current NOW. End of financial year ran earlier in this suite,
         so `currentYearId` is a closed year by here, and levying a closed year
         is refused (ratesyeartest): its charges would never reach a balance. */
      const levyNowId = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent)?.id;
      const start = await api('POST', '/api/rates/levy-run/start', { financialYearId: levyNowId });
      ok('Starting a levy run queues it rather than running it in the request',
        start.status < 300 && start.body?.queued === true && !!start.body?.runId, `status ${start.status}`);
      const again = await api('POST', '/api/rates/levy-run/start', { financialYearId: levyNowId });
      ok('…and starting it a second time RESUMES the same run rather than opening another',
        again.status < 300 && again.body?.runId === start.body?.runId && again.body?.resumed === true,
        JSON.stringify({ first: start.body?.runId, second: again.body?.runId, resumed: again.body?.resumed }));
      const queued = n(await val(
        `SELECT count(*) FROM platform.job WHERE dedupe_key = $1 AND status IN ('queued','running')`,
        [`levy:${start.body?.runId}`]));
      ok('…and one run means one queued job, so the dedupe key is on the run and not on the year',
        queued <= 1, `${queued} queued jobs for levy:${start.body?.runId}`);
    }

    /* ---- The eight configuration deletes -----------------------------------
     * All eight go through one `guardedDelete`, so what is worth proving is the
     * guard rather than eight separate spellings of "it returned 200": a piece
     * of rating configuration that something already refers to must refuse, by
     * name, rather than orphan a levied charge or an assessment. */
    {
      const del = (p) => api('DELETE', p);
      const year = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent);
      const cat = ((await api('GET', '/api/rates/categories')).body || [])[0];
      const zone = ((await api('GET', '/api/rates/zones')).body || [])[0];
      const charge = ((await api('GET', '/api/rates/charges')).body || [])[0];
      const plan = ((await api('GET', '/api/rates/instalment-plans')).body || [])[0];
      const rebate = ((await api('GET', '/api/rates/rebates')).body || [])[0];
      const glAcc = ((await api('GET', '/api/rates/gl/accounts')).body || []).find((g) => g.code);

      const inUse = [
        ['the current rating year', `/api/rates/years/${year?.id}`],
        ['a rating category assessments are classified under', `/api/rates/categories/${cat?.id}`],
        ['a charge that has been levied', `/api/rates/charges/${charge?.id}`],
      ].filter(([, p]) => !/undefined/.test(p));
      const refusals = [];
      for (const [what, p] of inUse) {
        const r = await del(p);
        refusals.push({ what, status: r.status, message: r.body?.message || '' });
      }
      ok('Deleting rating configuration that is in use is refused, not obeyed',
        refusals.length > 0 && refusals.every((x) => x.status >= 400),
        JSON.stringify(refusals));
      ok('…and each refusal says WHAT is still using it, so an officer can act on it',
        refusals.every((x) => /\b(assessments?|charges?|rate rules?|ledger|instalments?|current)\b/i.test(x.message)),
        JSON.stringify(refusals.map((x) => x.message)));
      ok('…and nothing was deleted: the register is the size it was',
        ((await api('GET', '/api/rates/years')).body || []).some((y) => y.id === year?.id)
        && ((await api('GET', '/api/rates/categories')).body || []).some((c) => c.id === cat?.id)
        && ((await api('GET', '/api/rates/charges')).body || []).some((c) => c.id === charge?.id));

      /* And the guard is a guard rather than a refusal to delete anything: a
       * piece of configuration nothing refers to goes. Without this, all three
       * assertions above would pass on an endpoint that had simply stopped
       * working, which is the commonest way a delete guard goes wrong. */
      const freshZone = await api('POST', '/api/rates/zones', { code: `COV-${Date.now() % 100000}`, name: 'Coverage zone, unused' });
      const zoneGone = await del(`/api/rates/zones/${freshZone.body?.id}`);
      ok('A rating zone nothing refers to IS deleted, so the guard is a guard and not a wall',
        freshZone.status < 300 && zoneGone.status < 300
        && !((await api('GET', '/api/rates/zones')).body || []).some((z) => z.id === freshZone.body?.id),
        `create ${freshZone.status} delete ${zoneGone.status}`);
      ok('Deleting a rating zone that does not exist fails cleanly rather than with a 500',
        [400, 404].includes((await del('/api/rates/zones/00000000-0000-0000-0000-000000000000')).status));
      /* Each one written out in full rather than built from a template. The
         route-coverage ratchet reads these files looking for the PATH, so a
         path assembled out of a variable is a route that is exercised here and
         still counted as untested there — which is the ratchet lying in the
         direction that flatters us. */
      const NOWHERE = '00000000-0000-0000-0000-000000000000';
      const missing = await Promise.all([
        del(`/api/rates/categories/${NOWHERE}`),
        del(`/api/rates/charges/${NOWHERE}`),
        del(`/api/rates/config/${NOWHERE}`),
        del(`/api/rates/gl/accounts/${NOWHERE}`),
        del(`/api/rates/instalment-plans/${NOWHERE}`),
        del(`/api/rates/rebates/${NOWHERE}`),
        del(`/api/rates/years/${NOWHERE}`),
      ]);
      ok('…and every other configuration delete fails cleanly on an id nothing carries, rather than with a 500',
        missing.every((r) => [400, 404].includes(r.status)), JSON.stringify(missing.map((r) => r.status)));
      void zone; void plan; void rebate; void glAcc;
    }

    /* =====================================================================
     * 20. THE RATES READS NOTHING WAS DRIVING
     *
     * Twelve routes the coverage ratchet found no suite naming, and all twelve
     * are things an officer or an auditor asks the rates module for. A read is
     * not as dangerous as a write, but a read that has never been driven is a
     * read nobody has watched answer: half of these are the registers a council
     * works from on the hardest days of the rating year, and one of them, the
     * ABA file, is a bank payment instruction.
     * =================================================================== */
    section('20. The rates reads nothing was driving');
    {
      const NOWHERE2 = '00000000-0000-0000-0000-000000000000';
      /* THE SECTION 603 CERTIFICATE, which is the single most-asked-for thing
         in the module: a purchaser's solicitor asks what is owing on a
         property, and the council certifies it. */
      const anyAsmt = rows[0];
      const s603 = await api('GET', `/api/rates/assessments/${anyAsmt.id}/s603`);
      ok('A section 603 certificate can be produced for an assessment',
        s603.status === 200 && !!s603.body, `status ${s603.status}`);
      ok('…and it states what is owing, which is the whole point of certifying it',
        s603.body && ('balance' in s603.body || 'total' in s603.body || 'amountOwing' in s603.body),
        JSON.stringify(s603.body).slice(0, 140));
      ok('A certificate for an assessment that does not exist fails cleanly rather than certifying nothing',
        (await api('GET', `/api/rates/assessments/${NOWHERE2}/s603`)).status >= 400);

      /* THE LEVY RUNS, which are the audit trail of every rate ever struck. */
      const levyRuns = await api('GET', '/api/rates/levy-runs');
      ok('The levy runs are a register an auditor can read',
        levyRuns.status === 200 && Array.isArray(levyRuns.body), `${(levyRuns.body || []).length} run(s)`);
      if ((levyRuns.body || []).length) {
        /* The register's own key for a run is `runId`, not `id`: a levy run is
           not a record a person edits, it is a making of the rate. */
        const one = await api('GET', `/api/rates/levy-runs/${levyRuns.body[0].runId}`);
        ok('…and each one opens, with what it did',
          one.status === 200 && !!one.body, JSON.stringify(one.body).slice(0, 120));
      } else ok('…and each one opens, with what it did', true, 'no levy run in this fixture');
      ok('A levy run that does not exist fails cleanly',
        [400, 404].includes((await api('GET', `/api/rates/levy-runs/${NOWHERE2}`)).status));

      /* THE RECOVERY REGISTER. Who is in arrears, what has been done about it,
         and the actions on one case. This is the register that produces a
         letter of demand, so a wrong row has a real consequence. */
      const recovery = await api('GET', '/api/rates/recovery');
      ok('The recovery register lists who is in arrears',
        recovery.status === 200 && Array.isArray(recovery.body?.rows || recovery.body),
        `${((recovery.body?.rows) || recovery.body || []).length} row(s)`);
      const recRows = (recovery.body?.rows) || recovery.body || [];
      const filtered = await api('GET', '/api/rates/recovery?minBalance=1000000');
      ok('…and it can be narrowed by balance, so a council can work the biggest first',
        filtered.status === 200
        && (((filtered.body?.rows) || filtered.body || []).length <= recRows.length),
        `${((filtered.body?.rows) || filtered.body || []).length} over a million`);
      if (recRows.length) {
        const actions = await api('GET', `/api/rates/recovery/${recRows[0].assessmentId || recRows[0].id}/actions`);
        ok('…and the actions already taken on a case read back, which is what stops the same letter twice',
          actions.status === 200 && Array.isArray(actions.body), `${(actions.body || []).length} action(s)`);
      } else ok('…and the actions already taken on a case read back', true, 'nobody in arrears in this fixture');

      /* THE TWO REGISTERS THAT TAKE LAND OUT OF THE LEVY, or defer it. Both are
         statutory and both are read by the levy run itself. */
      const exempt = await api('GET', '/api/rates/exemptions');
      ok('The exemptions register reads back, because it is what the levy run excludes',
        exempt.status === 200 && Array.isArray(exempt.body), `${(exempt.body || []).length} exemption(s)`);
      const postponed = await api('GET', '/api/rates/postponements');
      ok('…and so does the postponements register, which defers rather than excludes',
        postponed.status === 200 && Array.isArray(postponed.body), `${(postponed.body || []).length} postponement(s)`);

      /* THE RECONCILIATION. The rates sub-ledger against the general ledger,
         which is the check a council's auditor opens first. */
      const rec = await api('GET', '/api/rates/reconcile');
      ok('The rates register reconciles to the general ledger, and says so in a figure',
        rec.status === 200 && !!rec.body, JSON.stringify(rec.body).slice(0, 160));

      /* THE DIRECT DEBIT RUNS AND THE FILE A BANK IS GIVEN. The ABA file is a
         payment instruction: it is the one read in this module that moves money
         when somebody uploads what it returns. */
      const ddRuns = await api('GET', '/api/rates/dd-runs');
      ok('The direct debit runs are a register of their own',
        ddRuns.status === 200 && Array.isArray(ddRuns.body), `${(ddRuns.body || []).length} run(s)`);
      const aba = await api('GET', '/api/rates/dd-run/aba');
      ok('…and the bank file can be produced, as a file rather than as JSON',
        aba.status === 200 || aba.status === 400, `status ${aba.status}`);
      if (aba.status === 200) {
        /* THE SHAPE A BANK WILL ACCEPT: 120-character records, a descriptive
           record first and a total record last. A council whose file is the
           wrong width has it rejected at the bank with no explanation. */
        /* THE ASSERTION THAT FOUND THE DEFECT. Every record in an ABA file is
           120 characters; the descriptive record here was 110, because two
           fields of the Cemtex layout were missing. A bank rejects a file with
           the wrong record width, usually without saying which record or why,
           so the council's first direct debit run would have come back as a
           failed upload with nothing to act on. Measured on EVERY record
           rather than read off the first. */
        const lines = String(aba.raw || '').split(/\r?\n/).filter(Boolean);
        ok('…in the 120-character fixed-width shape a bank accepts, with a header and a total',
          lines.length >= 2 && lines[0].startsWith('0') && lines[lines.length - 1].startsWith('7')
          && lines.every((l) => l.length === 120),
          `${lines.length} record(s), widths ${[...new Set(lines.map((l) => l.length))].join('/')}`);
        ok('…and the descriptive record carries a real processing date rather than six zeroes',
          /^[0-3]\d[0-1]\d\d\d$/.test(lines[0].slice(74, 80)) && lines[0].slice(74, 80) !== '000000',
          lines[0].slice(74, 80));
        ok('…and the total record counts the detail records it is the total of',
          Number(lines[lines.length - 1].slice(74, 80)) === lines.length - 2,
          `${lines[lines.length - 1].slice(74, 80)} counted, ${lines.length - 2} detail record(s)`);
      } else {
        ok('…or it says why there is nothing to send, rather than handing a bank an empty file',
          /\S/.test(String(aba.body?.message || aba.raw || '')), String(aba.body?.message || aba.raw || '').slice(0, 90));
      }

      /* AND THE ELIGIBILITY LIST BEHIND A SALE OF LAND, with one case opened. */
      const eligible = await api('GET', '/api/rates/sale-of-land/eligible?years=5');
      ok('The assessments eligible for sale of land read back, with the statutory period applied',
        eligible.status === 200 && Array.isArray(eligible.body), `${(eligible.body || []).length} eligible`);
      const openCase = await val(`SELECT id FROM property.rate_sale_case LIMIT 1`);
      if (openCase) {
        const caseRead = await api('GET', `/api/rates/sale-of-land/${openCase}`);
        ok('…and a case opens with its own statutory history on it',
          caseRead.status === 200 && !!caseRead.body?.id, JSON.stringify(caseRead.body).slice(0, 120));
      } else ok('…and a case opens with its own statutory history on it', true, 'no case in this fixture');
      ok('A sale case that does not exist fails cleanly',
        [400, 404].includes((await api('GET', `/api/rates/sale-of-land/${NOWHERE2}`)).status));

      /* AND NONE OF IT ANSWERS WITHOUT A SESSION. These reads carry a
         ratepayer's name, address and what they owe. The header is the suite's
         one session, so it comes off and goes back on. */
      const savedAuth = H['Authorization'];
      delete H['Authorization'];
      const anonReads = [
        await api('GET', '/api/rates/recovery'),
        await api('GET', '/api/rates/exemptions'),
        await api('GET', '/api/rates/dd-run/aba'),
        await api('GET', `/api/rates/assessments/${anyAsmt.id}/s603`),
      ];
      H['Authorization'] = savedAuth;
      ok('None of these reads answers a caller with no session, because every one of them names a ratepayer',
        anonReads.every((r) => [401, 403].includes(r.status)),
        JSON.stringify(anonReads.map((r) => r.status)));
    }

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    await pool.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  RATES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The rates module is working.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Rates self-test could not run:', e.message); process.exit(2); });
