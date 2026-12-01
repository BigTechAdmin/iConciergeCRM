/* =============================================================================
 * LGERP data-migration self-test — proves a legacy council roll can be brought
 * into LGERP and RECONCILES to the cent.
 *
 * It builds a throwaway database, runs the migration loader against the sample
 * legacy export (sample-migration/roll.csv), then checks:
 *   • the migrated totals equal the old system's control totals — per category
 *     and overall — for assessment count, land value and opening balances;
 *   • every assessment has an owner and an address, and pensioners carried their
 *     concession across;
 *   • the new year's levy then runs correctly on the migrated roll, with each
 *     ratepayer's balance = opening balance brought forward + new levy.
 *
 * It also checks something about the migration FILES themselves, before any of
 * the above: that a migration whose header says "Idempotent" can actually be run
 * a second time. Migrations here are forward-only and tracked by filename, so
 * run.js never applies one twice and the claim is never tested in normal use.
 * An operator rehearsing an upgrade against a restored copy does test it, with
 * `psql -f`, and 0251 is why this check exists: it claimed idempotence, read a
 * column and then dropped it, and the second pass died half way through with the
 * status vocabulary widened back out to the wide form the migration exists to
 * abolish. A claim in a comment that nothing checks is not a claim.
 *
 * Run it with Test.bat (recommended) or:  node migrationtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { migrateRoll, parseCsv } = require('./migrate-roll');

const TEST_DB = 'lgerp_migrationtest';
const PORT = 4105;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROLL = path.join(__dirname, '..', 'sample-migration', 'roll.csv');
const CONTROL = path.join(__dirname, '..', 'sample-migration', 'control-totals.csv');
const CAT_MAP = { Residential: 'Residential', Business: 'Business', Farmland: 'Farmland', Mining: 'Mining', Mixed: 'Mixed Development' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------------------
 * Section 0 support: re-runnability, checked rather than claimed.
 *
 * Every migration whose header carries the word "Idempotent" on a line of its
 * own is applied a SECOND time against a database that is already fully
 * migrated, inside a transaction that is then rolled back, so the check proves
 * the file survives a second pass without changing anything for the sections
 * that follow. It runs BEFORE the seed on purpose: re-applying an old migration
 * on top of demonstration data written by a later one is not a state any upgrade
 * produces, and testing it would only teach the suite to be flaky.
 *
 * 0251 and 0252 are then applied a second time FOR REAL and the constraints they
 * leave behind are inspected, because "it did not raise an error" is a weaker
 * property than "it left the database in the narrow, validated state it
 * promised". A half-applied 0251 raised no error until its eighth statement.
 * ------------------------------------------------------------------------- */
const MIG_DIR = path.join(__dirname, 'migrations');
const CLAIMS_IDEMPOTENT = /^--[ \t]*Idempotent/m;
const MUST_BE_RERUNNABLE = ['0251_stp_honest_lodgement.sql', '0252_simulated_sms_delivery.sql'];

async function checkRerunnableMigrations(url) {
  const pool = quietPool({ connectionString: url });
  try {
    const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    const claiming = files.filter((f) => CLAIMS_IDEMPOTENT.test(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')));
    ok('Migrations that claim to be idempotent were found', claiming.length > 0, `${claiming.length} of ${files.length} files`);
    for (const f of MUST_BE_RERUNNABLE) ok(`${f} still claims idempotence in its header`, claiming.includes(f));

    const broken = [];
    for (const f of claiming) {
      const sql = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      await pool.query('BEGIN');
      try { await pool.query(sql); } catch (e) { broken.push(`${f}: ${e.message}`); }
      await pool.query('ROLLBACK').catch(() => {});
    }
    ok('Every migration whose header says "Idempotent" survives a second run', broken.length === 0, broken.join(' | '));

    // Now for real, committed, the way `psql -f` would do it on a rehearsal.
    for (const f of MUST_BE_RERUNNABLE) {
      try { await pool.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); ok(`${f} re-applies cleanly for real`, true); }
      catch (e) { ok(`${f} re-applies cleanly for real`, false, e.message); }
    }

    const def = async (name) => (await pool.query(
      `SELECT convalidated, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [name])).rows[0];

    // 0251: the narrow vocabulary, not the wide one the widening step passes through.
    const status = await def('stp_event_status_chk');
    ok('A second run leaves stp_event_status_chk in place', !!status);
    ok('…and NARROW: "lodged" is not legal again', !!status && !/'lodged'/.test(status.d), status?.d);
    ok('…and validated, so the rows are genuinely checked', status?.convalidated === true);
    const receipt = await def('stp_event_receipt_chk');
    ok('A second run leaves stp_event_receipt_chk in place', !!receipt);
    ok('…and validated', receipt?.convalidated === true);
    const cols = (await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='property' AND table_name='stp_pay_event'`)).rows.map((r) => r.column_name);
    ok('A second run does not bring submission_id back', !cols.includes('submission_id'));

    // The constraint is not just present, it bites: a fabricated lodgement is refused.
    await pool.query('BEGIN');
    let refused = false;
    try {
      await pool.query(`INSERT INTO property.stp_pay_event (financial_year, pay_date, payer_abn, payer_branch, bms_id, status)
                        VALUES ('2025-26', '2025-07-04', '12345678901', '001', 'RERUN-CHECK', 'lodged')`);
    } catch { refused = true; }
    await pool.query('ROLLBACK').catch(() => {});
    ok('After a second run the database still refuses a "lodged" pay event', refused);

    // 0252: the widened delivery vocabulary, validated rather than left NOT VALID.
    const nd = await def('notification_delivery_status_chk');
    ok('A second run leaves notification_delivery_status_chk in place', !!nd);
    ok('…and it still knows the word "simulated"', !!nd && /'simulated'/.test(nd.d), nd?.d);
    ok('…and it is validated, not left permanently NOT VALID', nd?.convalidated === true);
  } finally {
    await pool.end().catch(() => {});
  }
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
  console.log('LGERP data-migration self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema load failed:', e.message); await cleanup(admin); process.exit(2); }

  section('0. A migration that says it is idempotent really can be run twice');
  try { await checkRerunnableMigrations(testUrl.toString()); }
  catch (e) { ok('The re-runnability check completes', false, e.message); }

  try {
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const pool = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => Object.values((await pool.query(q, p)).rows[0] || {})[0];

  try {
    section('1. Run the migration');
    if (!fs.existsSync(ROLL)) { console.error('Sample roll not found — run: node sample-migration/make-sample.js'); await cleanup(admin); process.exit(2); }
    const res = await migrateRoll(pool, ROLL);
    ok('Migration loads the legacy roll', res.assessments > 0, `${res.assessments} assessments in ${(res.ms / 1000).toFixed(1)}s`);
    ok('No rows dropped for an unknown category', res.unmatchedCat === 0);

    section('2. Reconcile to the old system’s control totals (to the cent)');
    const control = parseCsv(fs.readFileSync(CONTROL, 'utf8'));
    for (const row of control) {
      const isTotal = row.RatingCategory === 'TOTAL';
      const catName = isTotal ? null : (CAT_MAP[row.RatingCategory] || row.RatingCategory);
      const where = isTotal ? `` : `AND rc.name = $1`;
      const params = isTotal ? [] : [catName];
      const r = (await pool.query(
        `SELECT count(*)::int AS n, COALESCE(sum(ra.rateable_value),0) AS lv, COALESCE(sum(ra.balance),0) AS arr
           FROM property.rate_assessment ra JOIN property.rating_category rc ON rc.id=ra.rating_category_id
          WHERE ra.assessment_number LIKE 'BSC%' ${where}`, params)).rows[0];
      const label = isTotal ? 'TOTAL' : row.RatingCategory;
      ok(`${label}: assessment count matches`, Number(r.n) === Number(row.Assessments), `${r.n} vs ${row.Assessments}`);
      ok(`${label}: land value matches`, near(r.lv, row.TotalLandValue), `${Number(r.lv).toFixed(2)} vs ${row.TotalLandValue}`);
      ok(`${label}: opening balances match`, near(r.arr, row.TotalOpeningArrears), `${Number(r.arr).toFixed(2)} vs ${row.TotalOpeningArrears}`);
    }

    section('3. Data integrity after migration');
    const asmtCount = Number(await val(`SELECT count(*) FROM property.rate_assessment WHERE assessment_number LIKE 'BSC%'`));
    ok('Every assessment has an owner (owner role)', Number(await val(
      `SELECT count(*) FROM property.rate_assessment ra WHERE ra.assessment_number LIKE 'BSC%'
         AND EXISTS (SELECT 1 FROM property.property_role r WHERE r.property_id=ra.property_id AND r.role='owner' AND r.is_current)`)) === asmtCount);
    ok('Every assessment has a property address', Number(await val(
      `SELECT count(*) FROM property.rate_assessment ra JOIN property.property p ON p.id=ra.property_id
        WHERE ra.assessment_number LIKE 'BSC%' AND COALESCE(p.formatted_address,'') <> ''`)) === asmtCount);
    ok('Every assessment has a rating category', Number(await val(
      `SELECT count(*) FROM property.rate_assessment WHERE assessment_number LIKE 'BSC%' AND rating_category_id IS NULL`)) === 0);
    const pensioners = Number(await val(`SELECT count(*) FROM property.rate_assessment WHERE assessment_number LIKE 'BSC%' AND rebate_id IS NOT NULL`));
    ok('Pensioner concessions carried across', pensioners > 0, `${pensioners} rebated`);
    ok('Owners created (one per assessment)', Number(await val(`SELECT count(*) FROM property.customer WHERE customer_number LIKE 'MIGC%'`)) === asmtCount);

    section('4. The new year’s levy runs on the migrated roll');
    // start the API and sign in
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) { ok('API starts for the levy step', false, 'server did not start'); throw new Error('no api'); }
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json(); if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;

    const yid = ((await api('GET', '/api/rates/years')).body || []).find((y) => y.isCurrent)?.id;
    // pick a migrated assessment with an opening balance to spot-check the maths
    const spot = (await pool.query(`SELECT id, assessment_number, balance FROM property.rate_assessment WHERE assessment_number LIKE 'BSC%' AND balance > 0 ORDER BY assessment_number LIMIT 1`)).rows[0];
    const openingBalance = n(spot.balance);
    const levy = await api('POST', '/api/rates/levy-run', { financialYearId: yid });
    ok('Levy runs on the migrated roll', levy.status < 300 && n(levy.body?.assessmentsProcessed) >= asmtCount, `${levy.body?.assessmentsProcessed} processed`);
    // the spot assessment's new balance should be its opening balance + this year's net levy
    const after = (await api('GET', `/api/rates/assessments/${spot.id}`)).body;
    const curNet = n(((after?.years || []).find((y) => y.isCurrent) || {}).net);
    ok('Balance = opening balance brought forward + new levy', near(after?.balance, openingBalance + curNet, 0.02),
      `${n(after?.balance).toFixed(2)} vs ${(openingBalance + curNet).toFixed(2)} (opening ${openingBalance.toFixed(2)} + levy ${curNet.toFixed(2)})`);
    // and the revenue report reconciles across categories at this scale
    const rep = (await api('GET', `/api/rates/reports?yearId=${yid}`)).body || {};
    const catSum = (rep.byCategory || []).reduce((s, c) => s + n(c.levied), 0);
    ok('Levy total reconciles across categories on the migrated roll', near(rep.totalLevied, catSum, 1), `total ${rep.totalLevied}`);
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    await pool.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  MIGRATION RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The legacy roll migrates and reconciles to the cent.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Migration self-test could not run:', e.message); process.exit(2); });
