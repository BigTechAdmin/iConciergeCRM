/* =============================================================================
 * LGERP rates self-test: RATES RAISED IN A YEAR THAT IS NOT THE CURRENT ONE.
 *
 * An assessment's balance is the current year's charges, the arrears End of
 * financial year carried out of earlier years, and the ledger. Two ways of
 * putting rates where the balance does not look made a levy show on the rates
 * history while the staff balance and the resident app both said $0.00:
 *
 *   1. Raise charges (one assessment) and the Levy Run both accepted an EARLIER
 *      year. The charges were written into a closed year whose arrears had
 *      already been worked out, so nobody owed them.
 *   2. Rating years let an officer tick "current" on another year, or untick it,
 *      which moved the flag and carried nothing forward.
 *
 * This suite proves both are refused with a sentence that names the way
 * through, that the current year still raises onto the balance, and that a
 * later year raises with a note saying when it joins the balance.
 *
 * Throwaway database; your real data is untouched.  node ratesyeartest.js
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_ratesyeartest';
const PORT = 4161;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b) => Math.abs(n(a) - n(b)) <= 0.02;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}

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
  console.log('LGERP rates in a year that is not current: building a throwaway test database…');
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, JOB_WORKER: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const lb = await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json();
  if (!lb?.token) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  H.Authorization = 'Bearer ' + lb.token;

  const pool = quietPool({ connectionString: testUrl.toString() });
  const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
  const bal = async (id) => n((await q(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [id]))[0]?.balance);
  const yearCharges = async (id, yid) => n((await q(`SELECT COALESCE(sum(amount - rebate_amount),0) AS s FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [id, yid]))[0].s);

  try {
    const years = (await api('GET', '/api/rates/years')).body || [];
    const cur = years.find((y) => y.isCurrent);
    const past = years.filter((y) => !y.isCurrent && String(y.endDate).slice(0, 10) < String(cur.startDate).slice(0, 10)).sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)))[0];
    ok('The demo has a current rating year and an earlier one to test with', !!cur && !!past, `${cur?.code} / ${past?.code}`);

    // An assessment with a rating category and NO charges yet (as an officer
    // adding a property mid-year would have), given the category of one that
    // is rated so the configuration exists for it.
    const rated = (await q(`SELECT rating_category_id, rating_zone_id FROM property.rate_assessment ra
                             WHERE rating_category_id IS NOT NULL AND EXISTS (SELECT 1 FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id AND ac.financial_year_id=$1) LIMIT 1`, [cur.id]))[0];
    const fresh = (await q(`SELECT ra.id, ra.assessment_number FROM property.rate_assessment ra
                             WHERE ra.is_active AND NOT EXISTS (SELECT 1 FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id)
                               AND NOT EXISTS (SELECT 1 FROM property.assessment_transaction t WHERE t.assessment_id=ra.id)
                               AND NOT EXISTS (SELECT 1 FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id) LIMIT 1`))[0];
    ok('…and an unrated assessment to raise rates on', !!rated && !!fresh);
    await q(`UPDATE property.rate_assessment SET rating_category_id=$2, rating_zone_id=$3 WHERE id=$1`, [fresh.id, rated.rating_category_id, rated.rating_zone_id]);

    section('1. AN EARLIER YEAR IS REFUSED, WHERE IT WOULD HAVE VANISHED');
    const rp = await api('POST', `/api/rates/assessments/${fresh.id}/raise`, { financialYearId: past.id });
    ok(`Raise charges for ${past.code} (an earlier year) is refused`, rp.status === 400, `HTTP ${rp.status}`);
    ok('…and says why in words: it would be on the history and not on the balance', /history but not on the balance/.test(rp.body?.message || ''), rp.body?.message);
    ok('…and names the way through, Supplementary Rates in the current year', new RegExp(`Supplementary Rates[\\s\\S]*${cur.code.replace('/', '\\/')}`).test(rp.body?.message || ''));
    ok('…and nothing was written into the earlier year', (await yearCharges(fresh.id, past.id)) === 0);
    const lr = await api('POST', '/api/rates/levy-run', { financialYearId: past.id });
    ok(`The Levy Run for ${past.code} is refused the same way`, lr.status === 400 && /Supplementary Rates/.test(lr.body?.message || ''), `HTTP ${lr.status} ${lr.body?.message || ''}`);

    section('2. THE CURRENT YEAR RAISES ONTO THE BALANCE, AND SAYS SO');
    const rc = await api('POST', `/api/rates/assessments/${fresh.id}/raise`, { financialYearId: cur.id });
    ok(`Raise charges for ${cur.code} (current) works`, rc.status === 201 || rc.status === 200, `HTTP ${rc.status} ${JSON.stringify(rc.body).slice(0, 160)}`);
    ok('…the net raised is more than nothing', n(rc.body?.net) > 0, String(rc.body?.net));
    ok('…the response says it is on the balance, and gives the balance', rc.body?.onBalance === true && near(rc.body?.balance, rc.body?.net));
    ok('…the stored balance is the current year\'s net charges (what the staff screen and the resident app read)', near(await bal(fresh.id), await yearCharges(fresh.id, cur.id)), `${await bal(fresh.id)}`);
    const view = await api('GET', `/api/rates/assessments/${fresh.id}`);
    ok('…and the staff assessment view shows that balance', near(view.body?.balance, rc.body?.net), String(view.body?.balance));

    section('3. A LATER YEAR RAISES, AND IS TOLD WHEN IT JOINS THE BALANCE');
    const nextCode = cur.code.replace(/^(\d{4})\/(\d{2})$/, (_, a, b) => `${Number(a) + 1}/${String((Number(b) + 1) % 100).padStart(2, '0')}`);
    let next = years.find((y) => y.code === nextCode);
    if (!next) {
      const s = new Date(cur.endDate); s.setUTCDate(s.getUTCDate() + 1);
      const e = new Date(s); e.setUTCFullYear(e.getUTCFullYear() + 1); e.setUTCDate(e.getUTCDate() - 1);
      const mk = await api('POST', '/api/rates/years', { code: nextCode, startDate: s.toISOString().slice(0, 10), endDate: e.toISOString().slice(0, 10), status: 'future' });
      next = { id: mk.body?.id, code: nextCode };
    }
    await q(`INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible, cap_eligible)
             SELECT $1, rating_category_id, rate_charge_id, rating_zone_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible, cap_eligible
               FROM property.rate_config WHERE financial_year_id=$2 ON CONFLICT DO NOTHING`, [next.id, cur.id]);
    const before = await bal(fresh.id);
    const rf = await api('POST', `/api/rates/assessments/${fresh.id}/raise`, { financialYearId: next.id });
    ok(`Raise charges for ${next.code} (not yet current) works`, rf.status === 201 || rf.status === 200, `HTTP ${rf.status} ${rf.body?.message || ''}`);
    ok('…says it is NOT on the balance yet', rf.body?.onBalance === false);
    ok(`…and says when it will be: when ${next.code} becomes current at End of financial year`, new RegExp(`when ${next.code.replace('/', '\\/')} becomes the current year at End of financial year`).test(rf.body?.note || ''), rf.body?.note);
    ok('…and the balance is unchanged, as the note says', near(await bal(fresh.id), before));

    section('4. RATING YEARS: THE CURRENT YEAR CANNOT BE MOVED BY HAND WHILE IT HOLDS RATES');
    const flagBefore = (await q(`SELECT id FROM property.financial_year WHERE is_current`)).map((r) => r.id).join();
    const balancesBefore = n((await q(`SELECT sum(balance) AS s FROM property.rate_assessment`))[0].s);
    const nx = (await api('GET', '/api/rates/years')).body.find((y) => y.id === next.id);
    const mv = await api('POST', '/api/rates/years', { ...nx, startDate: String(nx.startDate).slice(0, 10), endDate: String(nx.endDate).slice(0, 10), isCurrent: true });
    ok(`Ticking "current" on ${next.code} is refused while ${cur.code} has rates in it`, mv.status === 400, `HTTP ${mv.status}`);
    ok('…and the refusal names End of Financial Year Process as the way to move on', /End of Financial Year Process/.test(mv.body?.message || ''), mv.body?.message);
    const cy = (await api('GET', '/api/rates/years')).body.find((y) => y.id === cur.id);
    const un = await api('POST', '/api/rates/years', { ...cy, startDate: String(cy.startDate).slice(0, 10), endDate: String(cy.endDate).slice(0, 10), isCurrent: false });
    ok(`Unticking "current" on ${cur.code} is refused too`, un.status === 400 && /cannot simply be unticked/.test(un.body?.message || ''), `HTTP ${un.status}`);
    const keep = await api('POST', '/api/rates/years', { ...cy, startDate: String(cy.startDate).slice(0, 10), endDate: String(cy.endDate).slice(0, 10), isCurrent: true, ratePegPercent: cy.ratePegPercent ?? 3.8 });
    ok(`Saving ${cur.code} and leaving it current still works`, keep.status === 201 || keep.status === 200, `HTTP ${keep.status} ${keep.body?.message || ''}`);
    ok('…the current year is still the same one', (await q(`SELECT id FROM property.financial_year WHERE is_current`)).map((r) => r.id).join() === flagBefore);
    ok('…and no balance moved', near(n((await q(`SELECT sum(balance) AS s FROM property.rate_assessment`))[0].s), balancesBefore));

    section('5. THE SCREENS SAY IT AT THE PICKER');
    const fs = require('fs');
    const web = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', f), 'utf8');
    const av = web('AssessmentView.tsx');
    ok('The assessment\'s year picker opens on the current year', /setRaiseYear\(\(v\) => v \|\| cur\.id\)/.test(av));
    ok('…greys out an earlier year and says to use Supplementary Rates', /disabled=\{past\}/.test(av) && /earlier year, use Supplementary Rates/.test(av));
    ok('…and shows what was raised and the balance it left, or the later-year note', /setRaised\(r\?\.note \|\|/.test(av) && /The balance is now/.test(av));
    ok('The Levy Run says, at its picker, when a year other than the current one is chosen', /is not the current year yet\. Its charges join balances/.test(web('RatesFunctions.tsx')));
  } catch (e) {
    ok('The suite ran to the end', false, e?.stack || String(e));
  }

  await pool.end().catch(() => {});
  await cleanup(admin);
  console.log(`\nRATES IN A YEAR THAT IS NOT CURRENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('❗  ' + fail + ' issue(s) found, see above.'); process.exit(1); }
  console.log('✅  Rates raised outside the current year are refused or explained.');
})();
