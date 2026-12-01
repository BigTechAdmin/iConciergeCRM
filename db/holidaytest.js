/* =============================================================================
 * LGERP Public Holidays self-test — the statutory rules, the register, and the
 * pay run that depends on both.
 *
 * WHY THIS SUITE IS WORTH ITS LENGTH
 * ---------------------------------------------------------------------------
 * Seed db/seed/0066_award_rules.sql pays 2.5x for work on a public holiday under
 * cl. 22 of the Local Government (State) Award, and apps/api/src/payroll reads
 * property.public_holiday to decide which hours get it. So every date in here is
 * money: a holiday we fail to generate underpays an outdoor crew, and one we
 * invent overpays. This is also exactly the kind of code that looks right and is
 * wrong for one state in one year, because the substitution rules differ between
 * states AND between holidays within one state.
 *
 * So the rule tests are not "the engine agrees with itself". Every expected list
 * below was taken from the JURISDICTION'S OWN published list and is written out
 * in full, so a rule change that quietly drops or moves a day fails here rather
 * than in a pay run:
 *
 *   NSW  2026, 2027  — nsw.gov.au/about-nsw/public-holidays
 *   VIC  2022, 2025, 2026, 2027, 2028 — business.vic.gov.au public-holidays
 *   QLD  2026, 2027  — qld.gov.au/recreation/travel/holidays/public
 *   SA   2026, 2027  — safework.sa.gov.au "Public Holidays 2025-2028"
 *   WA   2026, 2027  — wa.gov.au public-holidays-western-australia
 *   TAS  2026        — the published Tasmanian statewide list
 *   NT   2026, 2027  — nt.gov.au/nt-public-holidays
 *   ACT  2026, 2027  — the ACT Government "ACT PUBLIC HOLIDAYS" sheets
 *   Easter 2020-2035 — the published Gregorian Easter dates
 *
 * The years are chosen for the cases where the rules diverge, which is where the
 * bugs live:
 *   • 2026 — Boxing Day on a SATURDAY, and Anzac Day on a SATURDAY.
 *   • 2027 — Christmas AND Boxing Day on a weekend (the two-substitute case),
 *            and Anzac Day on a SUNDAY.
 *   • 2025 — Australia Day on a SUNDAY.
 *   • 2022 — New Year's Day on a SATURDAY, and Christmas on a Sunday with Boxing
 *            Day already holding the Monday.
 *   • 2028 — New Year's Day on a Saturday again, from the other direction.
 *
 * Proclaimed days are deliberately NOT expected: the Ekka, the Perth and Adelaide
 * shows, Tasmania's district holidays, the NT show days, Victoria's AFL Grand
 * Final Friday and its 2022 National Day of Mourning. No rule produces them and
 * the engine must not invent them — see the sections below that assert their
 * absence.
 *
 * Run:  node holidaytest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const dns = require('dns').promises;

const TEST_DB = 'lgerp_holidaytest';
// 4100-4150 were already taken end to end when this suite was written
// (selftest 4100 … pentest 4150), so it continues the same run.
const PORT = 4151;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 0.02) => Math.abs(Number(a) - Number(b)) <= tol;

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

/* ---------------------------------------------------------------------------
 * THE PUBLISHED LISTS.
 *
 * `MM-DD` only — the year is the key. Every entry was copied from the
 * jurisdiction's own page (cited at the top of this file). Days that the
 * jurisdiction publishes but no rule can produce are listed in EXCLUDED with the
 * reason, so "why is that not here?" is answered where somebody will look.
 * ------------------------------------------------------------------------- */
const PUBLISHED = {
  NSW: {
    2026: ['01-01', '01-26', '04-03', '04-04', '04-05', '04-06', '04-25', '04-27', '06-08', '08-03', '10-05', '12-25', '12-26', '12-28'],
    2027: ['01-01', '01-26', '03-26', '03-27', '03-28', '03-29', '04-25', '04-26', '06-14', '08-02', '10-04', '12-25', '12-26', '12-27', '12-28'],
  },
  VIC: {
    2022: ['01-01', '01-03', '01-26', '03-14', '04-15', '04-16', '04-17', '04-18', '04-25', '06-13', '11-01', '12-25', '12-26', '12-27'],
    2025: ['01-01', '01-27', '03-10', '04-18', '04-19', '04-20', '04-21', '04-25', '06-09', '11-04', '12-25', '12-26'],
    2026: ['01-01', '01-26', '03-09', '04-03', '04-04', '04-05', '04-06', '04-25', '06-08', '11-03', '12-25', '12-26', '12-28'],
    2027: ['01-01', '01-26', '03-08', '03-26', '03-27', '03-28', '03-29', '04-25', '06-14', '11-02', '12-25', '12-26', '12-27', '12-28'],
    2028: ['01-01', '01-03', '01-26', '03-13', '04-14', '04-15', '04-16', '04-17', '04-25', '06-12', '11-07', '12-25', '12-26'],
  },
  QLD: {
    2026: ['01-01', '01-26', '04-03', '04-04', '04-05', '04-06', '04-25', '05-04', '10-05', '12-24', '12-25', '12-26', '12-28'],
    2027: ['01-01', '01-26', '03-26', '03-27', '03-28', '03-29', '04-26', '05-03', '10-04', '12-24', '12-25', '12-26', '12-27', '12-28'],
  },
  SA: {
    2026: ['01-01', '01-26', '03-09', '04-03', '04-04', '04-05', '04-06', '04-25', '06-08', '10-05', '12-24', '12-25', '12-26', '12-28', '12-31'],
    2027: ['01-01', '01-26', '03-08', '03-26', '03-27', '03-28', '03-29', '04-25', '06-14', '10-04', '12-24', '12-25', '12-26', '12-27', '12-28', '12-31'],
  },
  WA: {
    2026: ['01-01', '01-26', '03-02', '04-03', '04-05', '04-06', '04-25', '04-27', '06-01', '09-28', '12-25', '12-26', '12-28'],
    2027: ['01-01', '01-26', '03-01', '03-26', '03-28', '03-29', '04-25', '04-26', '06-07', '09-27', '12-25', '12-26', '12-27', '12-28'],
  },
  TAS: {
    2026: ['01-01', '01-26', '03-09', '04-03', '04-06', '04-07', '04-25', '06-08', '12-25', '12-26', '12-28'],
  },
  NT: {
    2026: ['01-01', '01-26', '04-03', '04-04', '04-05', '04-06', '04-25', '05-04', '06-08', '08-03', '12-24', '12-25', '12-26', '12-28', '12-31'],
    2027: ['01-01', '01-26', '03-26', '03-27', '03-28', '03-29', '04-26', '05-03', '06-14', '08-02', '12-24', '12-25', '12-26', '12-27', '12-28', '12-31'],
  },
  ACT: {
    2026: ['01-01', '01-26', '03-09', '04-03', '04-04', '04-05', '04-06', '04-25', '04-27', '06-01', '06-08', '08-03', '10-05', '12-25', '12-26', '12-28'],
    2027: ['01-01', '01-26', '03-08', '03-26', '03-27', '03-28', '03-29', '04-25', '04-26', '05-31', '06-14', '08-02', '10-04', '12-25', '12-26', '12-27', '12-28'],
  },
};

/** Published days the engine must NOT produce, because nothing computes them. */
const EXCLUDED = [
  ['VIC', 2022, '09-22', 'the National Day of Mourning — a one-off proclamation'],
  ['VIC', 2022, '09-23', 'the Friday before the AFL Grand Final — the fixture decides it'],
  ['VIC', 2026, '09-25', 'the Friday before the AFL Grand Final'],
  ['QLD', 2026, '08-12', 'the Royal Queensland Show (Ekka) — Brisbane only, gazetted annually'],
  ['NT', 2026, '07-24', 'Darwin Show Day — regional, gazetted'],
  ['TAS', 2026, '11-02', 'Recreation Day — northern Tasmania only'],
  ['TAS', 2026, '02-09', 'the Royal Hobart Regatta — southern Tasmania only'],
];

/** Published Gregorian Easter Sundays. The classic off-by-one. */
const EASTER = {
  2020: '04-12', 2021: '04-04', 2022: '04-17', 2023: '04-09', 2024: '03-31', 2025: '04-20',
  2026: '04-05', 2027: '03-28', 2028: '04-16', 2029: '04-01', 2030: '04-21', 2031: '04-13',
  2032: '03-28', 2033: '04-17', 2034: '04-09', 2035: '03-25',
};

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP Public Holidays self-test — building a throwaway test database…');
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
  // MAINTENANCE=false so the scheduled recompute cannot fire in the middle of an
  // assertion about what a manual recompute did. The scheduling itself is checked
  // separately, from the queue.
  apiProc = spawn('node', [mainJs], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
    stdio: 'ignore',
  });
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
  const rules = require(path.join(dbDir, '..', 'apps', 'api', 'dist', 'public-holidays', 'holiday-rules.js'));

  try {
    // =======================================================================
    section('1. Easter — the classic off-by-one');
    // Four public holidays hang off Easter Sunday in most states (five in
    // Tasmania, counting Easter Tuesday). One day out moves all of them.
    for (const [y, md] of Object.entries(EASTER)) {
      const got = rules.easterSunday(Number(y)).toISOString().slice(0, 10);
      ok(`Easter Sunday ${y} is ${y}-${md}`, got === `${y}-${md}`, `got ${got}`);
    }
    {
      const nsw = rules.holidaysFor('NSW', 2026);
      const on = (d) => nsw.filter((h) => h.date === d).map((h) => h.name);
      ok('Good Friday is Easter Sunday minus two', on('2026-04-03').includes('Good Friday'));
      ok('Easter Saturday is Easter Sunday minus one', on('2026-04-04').includes('Easter Saturday'));
      ok('Easter Monday is Easter Sunday plus one', on('2026-04-06').includes('Easter Monday'));
      const tas = rules.holidaysFor('TAS', 2026);
      ok('Tasmania alone has Easter Tuesday, Easter Sunday plus two',
        tas.some((h) => h.date === '2026-04-07' && h.name === 'Easter Tuesday'),
        tas.filter((h) => h.date.startsWith('2026-04')).map((h) => h.date + ' ' + h.name).join(', '));
    }

    // =======================================================================
    section('2. Every jurisdiction, against its own published list');
    // The whole list, not a spot check: a rule that drops a day, adds one, or
    // moves one by a day all fail here.
    for (const [state, byYear] of Object.entries(PUBLISHED)) {
      for (const [year, expected] of Object.entries(byYear)) {
        const got = rules.holidaysFor(state, Number(year)).map((h) => h.date.slice(5)).sort();
        const want = [...expected].sort();
        const missing = want.filter((d) => !got.includes(d));
        const extra = got.filter((d) => !want.includes(d));
        ok(`${state} ${year} matches the published list exactly (${want.length} days)`,
          missing.length === 0 && extra.length === 0,
          `missing ${JSON.stringify(missing)} extra ${JSON.stringify(extra)}`);
      }
    }
    for (const [state, year, md, why] of EXCLUDED) {
      const got = rules.holidaysFor(state, year).map((h) => h.date.slice(5));
      ok(`${state} ${year} does NOT invent ${md} — ${why}`, !got.includes(md));
    }

    // =======================================================================
    section('3. Where the states diverge — the four Anzac Day rules');
    // This is the single most-often-wrong rule in Australian holiday code, and
    // there are four different answers across the eight jurisdictions.
    const has = (s, y, d) => rules.holidaysFor(s, y).some((h) => h.date === `${y}-${d}`);
    ok('NSW keeps Saturday 25 April 2026 AND adds Monday 27 April', has('NSW', 2026, '04-25') && has('NSW', 2026, '04-27'));
    ok('NSW keeps Sunday 25 April 2027 AND adds Monday 26 April', has('NSW', 2027, '04-25') && has('NSW', 2027, '04-26'));
    ok('WA does the same on a Saturday (2026: 25 and 27 April)', has('WA', 2026, '04-25') && has('WA', 2026, '04-27'));
    ok('ACT does the same on a Sunday (2027: 25 and 26 April)', has('ACT', 2027, '04-25') && has('ACT', 2027, '04-26'));
    ok('QLD REPLACES a Sunday Anzac Day — 2027 is Monday 26 April and NOT Sunday the 25th',
      has('QLD', 2027, '04-26') && !has('QLD', 2027, '04-25'));
    ok('…but QLD leaves a SATURDAY Anzac Day alone — 2026 is 25 April with no Monday',
      has('QLD', 2026, '04-25') && !has('QLD', 2026, '04-27'));
    ok('NT follows the Queensland shape on a Sunday (2027: Monday 26 April only)',
      has('NT', 2027, '04-26') && !has('NT', 2027, '04-25'));
    ok('VIC never substitutes Anzac Day — 2026 Saturday 25 April stands alone',
      has('VIC', 2026, '04-25') && !has('VIC', 2026, '04-27'));
    ok('SA never substitutes Anzac Day — 2027 Sunday 25 April stands alone',
      has('SA', 2027, '04-25') && !has('SA', 2027, '04-26'));
    ok('TAS never substitutes Anzac Day — 2026 Saturday 25 April stands alone',
      has('TAS', 2026, '04-25') && !has('TAS', 2026, '04-27'));

    section('4. Where the states diverge — Australia Day is REPLACED, New Year is ADDED');
    // Both rules live in the same statute in NSW and behave in opposite ways.
    // nsw.gov.au: of Australia Day, "there will be no public holiday on that
    // day"; of New Year's/Christmas/Boxing Day, "an ADDITIONAL public holiday".
    for (const s of rules.STATES) {
      ok(`${s}: a Sunday Australia Day (2025) is observed on Monday 27 January and the Sunday is NOT a holiday`,
        has(s, 2025, '01-27') && !has(s, 2025, '01-26'));
      ok(`${s}: a Saturday New Year's Day (2028) keeps 1 January AND adds Monday 3 January`,
        has(s, 2028, '01-01') && has(s, 2028, '01-03'));
    }

    section('5. Where the states diverge — Christmas and Boxing Day on a weekend');
    for (const s of rules.STATES) {
      ok(`${s} 2027: Christmas Saturday 25th, Boxing/Proclamation Sunday 26th, and BOTH substitutes (Mon 27, Tue 28)`,
        has(s, 2027, '12-25') && has(s, 2027, '12-26') && has(s, 2027, '12-27') && has(s, 2027, '12-28'));
      ok(`${s} 2026: Boxing Day on a Saturday skips the Sunday and lands on Monday 28 December, with no 27th`,
        has(s, 2026, '12-26') && has(s, 2026, '12-28') && !has(s, 2026, '12-27'));
    }
    ok('VIC 2022: Christmas fell on a Sunday with Boxing Day already holding the Monday, so the substitute is Tuesday 27th',
      has('VIC', 2022, '12-25') && has('VIC', 2022, '12-26') && has('VIC', 2022, '12-27') && !has('VIC', 2022, '12-28'));
    ok('South Australia calls 26 December Proclamation Day, not Boxing Day',
      rules.holidaysFor('SA', 2026).some((h) => h.date === '2026-12-26' && h.name === 'Proclamation Day'));

    section('6. Where the states diverge — the rest');
    ok('WA has NO Easter Saturday (three Easter days, not four)',
      !has('WA', 2026, '04-04') && has('WA', 2026, '04-03') && has('WA', 2026, '04-05') && has('WA', 2026, '04-06'));
    ok('Tasmania has neither Easter Saturday nor Easter Sunday',
      !has('TAS', 2026, '04-04') && !has('TAS', 2026, '04-05'));
    ok("Queensland's King's Birthday is the first Monday in OCTOBER, not June",
      has('QLD', 2026, '10-05') && !has('QLD', 2026, '06-08'));
    ok("Western Australia has no June King's Birthday either — it has WA Day on the first Monday in June",
      rules.holidaysFor('WA', 2026).some((h) => h.date === '2026-06-01' && h.name === 'Western Australia Day'));
    ok("Queensland's Labour Day is the first Monday in MAY", has('QLD', 2026, '05-04') && !has('QLD', 2026, '10-04'));
    ok("Western Australia's Labour Day is the first Monday in MARCH", has('WA', 2026, '03-02'));
    ok('Victoria has Melbourne Cup Day on the first Tuesday in November', has('VIC', 2026, '11-03'));
    ok('…and nobody else does', !has('NSW', 2026, '11-03') && !has('SA', 2026, '11-03'));
    ok("ACT Reconciliation Day is the first Monday on or after 27 May — 1 June 2026, 31 May 2027",
      has('ACT', 2026, '06-01') && has('ACT', 2027, '05-31'));
    ok('The Northern Territory has May Day and Picnic Day', has('NT', 2026, '05-04') && has('NT', 2026, '08-03'));

    section('7. Kinds — a bank holiday and a part-day holiday are NOT public holidays');
    // The reason the schema has holiday_kind at all. Paying 2.5x for the August
    // bank holiday, or for the whole of Christmas Eve, is money out the door.
    {
      const nsw26 = rules.holidaysFor('NSW', 2026);
      const bank = nsw26.find((h) => h.date === '2026-08-03');
      ok("The NSW bank holiday is generated, and is kind 'bank'", bank && bank.kind === 'bank', JSON.stringify(bank));
      ok('…and its note says it is not paid at the public-holiday rate', /not paid at the public-holiday rate/.test(bank?.note || ''));
      const sa = rules.holidaysFor('SA', 2026).find((h) => h.date === '2026-12-24');
      ok("South Australia's Christmas Eve is kind 'part_day' and starts at 19:00", sa && sa.kind === 'part_day' && sa.startsAtTime === '19:00', JSON.stringify(sa));
      const qld = rules.holidaysFor('QLD', 2026).find((h) => h.date === '2026-12-24');
      ok("Queensland's Christmas Eve starts at 18:00, not 19:00", qld && qld.startsAtTime === '18:00', JSON.stringify(qld));
      const tue = rules.holidaysFor('TAS', 2026).find((h) => h.date === '2026-04-07');
      ok("Tasmania's Easter Tuesday is restricted, not a general public holiday", tue && tue.kind === 'bank', JSON.stringify(tue));
      const wa = rules.holidaysFor('WA', 2026).find((h) => h.ruleCode === 'wa.kings_birthday');
      ok("WA's King's Birthday is flagged as needing confirmation — it is proclaimed, not legislated",
        wa && wa.needsConfirmation === true, JSON.stringify(wa));
      ok('…and it says why, naming the 2024 exception', /2024/.test(wa?.note || '') && /Gazette/i.test(wa?.note || ''));
      ok('Nothing else in NSW 2026 is flagged for confirmation', nsw26.filter((h) => h.needsConfirmation).length === 0);
    }

    section('8. Rule codes are stable identities, not dates');
    {
      const nsw = rules.holidaysFor('NSW', 2027);
      const codes = nsw.map((h) => h.ruleCode);
      ok('Every generated day carries a rule code', codes.every((c) => /^nsw\.[a-z_]+(\.additional)?$/.test(c)), codes.join(','));
      ok('Rule codes are unique within a state-year', new Set(codes).size === codes.length, codes.join(','));
      ok('An additional day has its own code, so it is a second row and not a clash',
        codes.includes('nsw.christmas_day') && codes.includes('nsw.christmas_day.additional'));
      ok('A REPLACED day reuses the base code — one row, moved',
        rules.holidaysFor('NSW', 2025).filter((h) => h.ruleCode === 'nsw.australia_day').length === 1);
    }

    section('9. How far ahead we generate');
    {
      const w = rules.yearWindow(new Date('2026-11-15T00:00:00Z'));
      ok('The window is one year back and three forward — five years', w.length === 5 && w[0] === 2025 && w[4] === 2029, JSON.stringify(w));
      ok('Somebody building next year’s roster in November has next year’s holidays', w.includes(2027));
      ok('And the year just gone, for a corrected timesheet or a back-paid shift', w.includes(2025));
    }

    // =======================================================================
    section('10. The seed has not drifted from the rules');
    // The shipped register is GENERATED from the engine. If somebody edits a date
    // in the seed by hand, or changes a rule and forgets to regenerate, the two
    // disagree and a fresh install ships dates the recompute would immediately
    // change. This is the check that stops that being invisible.
    {
      const sql = fs.readFileSync(path.join(dbDir, 'seed', '0090_public_holidays.sql'), 'utf8');
      const seeded = new Set();
      const re = /\('NSW',\s*DATE\s*'(\d{4}-\d{2}-\d{2})',\s*'((?:[^']|'')*)',\s*'([a-z_]+)',\s*'([a-z0-9_.]+)'/g;
      let m; const years = new Set();
      while ((m = re.exec(sql))) { seeded.add(`${m[1]}|${m[4]}`); years.add(Number(m[1].slice(0, 4))); }
      ok('The seed contains NSW rows for a run of years', seeded.size > 90 && years.size >= 6, `${seeded.size} rows across ${years.size} years`);
      const engine = new Set();
      for (const y of years) for (const h of rules.holidaysFor('NSW', y)) engine.add(`${h.date}|${h.ruleCode}`);
      const onlySeed = [...seeded].filter((k) => !engine.has(k));
      const onlyEngine = [...engine].filter((k) => !seeded.has(k));
      ok('Every seeded row is one the rules engine produces', onlySeed.length === 0, onlySeed.slice(0, 5).join(', '));
      ok('…and the seed is not missing any of them', onlyEngine.length === 0, onlyEngine.slice(0, 5).join(', '));
    }

    // =======================================================================
    section('11. The schema — jurisdiction, and the uniqueness that replaced UNIQUE(holiday_date)');
    {
      const dateUnique = (await tdb.query(
        `SELECT count(*)::int AS n FROM pg_constraint con
           JOIN pg_class rel ON rel.oid = con.conrelid
           JOIN pg_namespace ns ON ns.oid = rel.relnamespace
          WHERE ns.nspname='property' AND rel.relname='public_holiday' AND con.contype='u'
            AND array_length(con.conkey,1)=1`)).rows[0].n;
      ok('The global UNIQUE(holiday_date) is gone — two states share almost every date', dateUnique === 0, `${dateUnique} single-column unique constraints remain`);
      const idx = (await tdb.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname='property' AND tablename='public_holiday'`)).rows.map((r) => r.indexname);
      ok('There are TWO partial unique indexes, not one composite constraint',
        idx.includes('ux_public_holiday_rule') && idx.includes('ux_public_holiday_manual'), idx.join(', '));
      // WHY two: rule_code is NULL on every hand-entered row, and a NULL does not
      // collide with itself in a composite UNIQUE in PostgreSQL — the same lesson
      // notification_preference taught this codebase.
      const partial = (await tdb.query(
        `SELECT indexdef FROM pg_indexes WHERE schemaname='property' AND tablename='public_holiday' AND indexname='ux_public_holiday_rule'`)).rows[0].indexdef;
      ok('The rule index is partial — WHERE rule_code IS NOT NULL', /WHERE \(rule_code IS NOT NULL\)/.test(partial), partial);

      // The behaviour that a single composite UNIQUE would NOT have given us.
      await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source) VALUES ('NSW', DATE '2026-09-18', 'Armidale Show Day', 'manual')`);
      let refused = false;
      try { await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source) VALUES ('NSW', DATE '2026-09-18', 'armidale show day', 'manual')`); }
      catch { refused = true; }
      ok('A second hand-entered holiday with the SAME name on the same date is refused (a NULL rule_code would not have collided)', refused);
      await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source) VALUES ('NSW', DATE '2026-09-18', 'Something else entirely', 'manual')`);
      const two = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE holiday_date=DATE '2026-09-18'`)).rows[0].n;
      ok('…but a DIFFERENTLY named one on the same date is allowed', two === 2, `got ${two}`);
      await tdb.query(`DELETE FROM property.public_holiday WHERE holiday_date=DATE '2026-09-18'`);
    }

    section('12. A clean install already has this year’s holidays');
    {
      const n = (await tdb.query(
        `SELECT count(*)::int n FROM property.public_holiday
          WHERE jurisdiction='NSW' AND date_part('year', holiday_date)=date_part('year', current_date)`)).rows[0].n;
      ok('The seeded register covers the current year', n >= 11, `${n} rows`);
      const src = (await tdb.query(`SELECT DISTINCT source FROM property.public_holiday`)).rows.map((r) => r.source);
      ok("…and every seeded row is source='computed', so the recompute owns them", src.length === 1 && src[0] === 'computed', src.join(','));
      const edited = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE manually_edited`)).rows[0].n;
      ok('…and none of them is latched as hand-edited', edited === 0, `${edited} latched`);
    }

    // =======================================================================
    section('13. The API — the council’s own state, taken from its identity');
    let r = await api('GET', '/api/public-holidays?year=2026');
    ok('The register loads', r.status === 200, `status ${r.status}`);
    ok('It defaults to the council’s own jurisdiction, NSW — nobody is asked twice',
      r.body?.jurisdiction === 'NSW' && r.body?.councilJurisdiction === 'NSW', JSON.stringify(r.body?.jurisdiction));
    ok('It offers all eight states and territories', (r.body?.jurisdictions || []).length === 8);
    {
      const dates = (r.body?.rows || []).map((x) => x.holidayDate);
      ok('A NSW council gets the NSW list', dates.includes('2026-04-27') && dates.includes('2026-10-05'), dates.join(','));
      ok('…and NOT Victoria’s Melbourne Cup', !dates.includes('2026-11-03'));
      ok('…nor Victoria’s March Labour Day', !dates.includes('2026-03-09'));
      ok('…nor Queensland’s May Labour Day', !dates.includes('2026-05-04'));
      const bank = (r.body?.rows || []).find((x) => x.holidayDate === '2026-08-03');
      ok('The bank holiday is in the register, visible and not counted as paid', bank && bank.holidayKind === 'bank');
      ok('The summary separates "days in the year" from "days paid at the public-holiday rate"',
        r.body?.summary?.total > r.body?.summary?.paidAtHolidayRate,
        `${r.body?.summary?.total} vs ${r.body?.summary?.paidAtHolidayRate}`);
    }
    r = await api('GET', '/api/public-holidays/preview?jurisdiction=VIC&year=2026');
    ok('The preview can show another state without writing anything', r.status === 200 && r.body?.rows?.some((x) => x.date === '2026-11-03'));
    ok('…and the preview really did not write', (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='VIC'`)).rows[0].n === 0);

    // =======================================================================
    section('14. Recompute — idempotent, and two states share a date');
    r = await api('POST', '/api/public-holidays/recompute', {});
    ok('A recompute of the council’s own state runs', r.status === 200 || r.status === 201, `status ${r.status}`);
    const firstRun = r.body;
    ok('It reports the window it generated', Array.isArray(firstRun?.years) && firstRun.years.length === 5, JSON.stringify(firstRun?.years));
    const countAfterFirst = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='NSW'`)).rows[0].n;
    r = await api('POST', '/api/public-holidays/recompute', {});
    const countAfterSecond = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='NSW'`)).rows[0].n;
    ok('Running it again adds nothing — it is idempotent', countAfterSecond === countAfterFirst, `${countAfterFirst} then ${countAfterSecond}`);
    ok('…and inserts nothing the second time round', r.body?.inserted === 0, `inserted ${r.body?.inserted}`);

    r = await api('POST', '/api/public-holidays/recompute', { jurisdiction: 'VIC' });
    ok('A second state can be generated alongside the first', (r.status === 200 || r.status === 201) && r.body?.inserted > 0, `inserted ${r.body?.inserted}`);
    {
      const shared = (await tdb.query(
        `SELECT jurisdiction FROM property.public_holiday WHERE holiday_date = DATE '2026-12-25' ORDER BY jurisdiction`)).rows.map((x) => x.jurisdiction);
      ok('NSW and Victoria BOTH have a row for Christmas Day 2026 — the old UNIQUE(holiday_date) made this impossible',
        shared.length === 2 && shared[0] === 'NSW' && shared[1] === 'VIC', shared.join(','));
      const cup = (await tdb.query(`SELECT jurisdiction FROM property.public_holiday WHERE holiday_date=DATE '2026-11-03'`)).rows.map((x) => x.jurisdiction);
      ok('Melbourne Cup Day exists for Victoria and for nobody else', cup.length === 1 && cup[0] === 'VIC', cup.join(','));
      const nswCount = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='NSW'`)).rows[0].n;
      ok('Generating Victoria did not touch a single NSW row', nswCount === countAfterFirst, `${countAfterFirst} then ${nswCount}`);
    }

    // =======================================================================
    section('15. A hand-edited row is never overwritten — the property most likely to be got wrong');
    let editedId, addedId, suppressedId;
    {
      // (a) Edit a COMPUTED row.
      const kb = (await tdb.query(`SELECT id FROM property.public_holiday WHERE jurisdiction='NSW' AND rule_code='nsw.kings_birthday' AND holiday_date=DATE '2026-06-08'`)).rows[0];
      editedId = kb.id;
      r = await api('POST', '/api/public-holidays', { id: editedId, holidayDate: '2026-06-08', name: "King's Birthday (our own name for it)", jurisdiction: 'NSW' });
      ok('A computed row can be renamed', r.status === 200 || r.status === 201, `status ${r.status}`);
      const latched = (await tdb.query(`SELECT manually_edited, name FROM property.public_holiday WHERE id=$1`, [editedId])).rows[0];
      ok('…and the database latches it as hand-edited, by trigger rather than by the service remembering', latched.manually_edited === true);

      // (b) Add one by hand.
      r = await api('POST', '/api/public-holidays', { holidayDate: '2026-09-22', name: 'National Day of Mourning', jurisdiction: 'NSW', note: 'Proclaimed' });
      ok('A proclaimed one-off can be added by hand — always available, no configuration needed', r.status === 200 || r.status === 201, r.raw);
      addedId = r.body?.id;

      // (c) Suppress a computed row.
      const ny = (await tdb.query(`SELECT id FROM property.public_holiday WHERE jurisdiction='NSW' AND rule_code='nsw.new_year' AND holiday_date=DATE '2026-01-01'`)).rows[0];
      suppressedId = ny.id;
      r = await api('POST', `/api/public-holidays/${suppressedId}/observed`, { isObserved: false });
      ok('A computed day can be suppressed without being deleted', (r.status === 200 || r.status === 201) && r.body?.isObserved === false, r.raw);

      // Now recompute, twice, and check all three survived untouched.
      await api('POST', '/api/public-holidays/recompute', {});
      const after = await api('POST', '/api/public-holidays/recompute', {});
      const e = (await tdb.query(`SELECT name, holiday_date::text d FROM property.public_holiday WHERE id=$1`, [editedId])).rows[0];
      ok('The hand-edited name SURVIVES a recompute — the rules do not put their own name back',
        e && e.name === "King's Birthday (our own name for it)", JSON.stringify(e));
      const a = (await tdb.query(`SELECT name FROM property.public_holiday WHERE id=$1`, [addedId])).rows[0];
      ok('The hand-added holiday survives a recompute', a && a.name === 'National Day of Mourning');
      const s = (await tdb.query(`SELECT is_observed FROM property.public_holiday WHERE id=$1`, [suppressedId])).rows[0];
      ok('The suppressed day stays suppressed — it does not "keep coming back"', s && s.is_observed === false);
      ok('The recompute reports how many rules it left alone because somebody owned them', after.body?.skipped >= 1, `skipped ${after.body?.skipped}`);
      const dupes = (await tdb.query(
        `SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='NSW' AND holiday_date=DATE '2026-06-08'`)).rows[0].n;
      ok('…and it did NOT add a second, statutory King’s Birthday beside the edited one', dupes === 1, `${dupes} rows on 2026-06-08`);
    }

    section('16. What the recompute IS allowed to do, and how a hand edit is undone');
    {
      // THE LATCH CANNOT BE CLEARED BY WRITING TO IT. An UPDATE that tries to set
      // manually_edited back to false is itself an update from outside a
      // recompute, so the trigger latches the row again on the way past. That is
      // the point, and it is worth asserting: if a plain UPDATE could clear the
      // flag, so could any future service that forgot the rule.
      await tdb.query(`UPDATE property.public_holiday SET manually_edited=false WHERE id=$1`, [editedId]);
      const stillLatched = (await tdb.query(`SELECT manually_edited FROM property.public_holiday WHERE id=$1`, [editedId])).rows[0];
      ok('The hand-edit latch cannot be cleared by simply writing false to it', stillLatched.manually_edited === true);

      // So the way to give a day back to the rules is to DELETE it, which is
      // exactly what the screen's Delete action warns will happen ("the next
      // recompute will simply put it back").
      await api('DELETE', `/api/public-holidays/${editedId}`);
      r = await api('POST', '/api/public-holidays/recompute', {});
      const restored = (await tdb.query(`SELECT name, manually_edited FROM property.public_holiday WHERE rule_code='nsw.kings_birthday' AND date_part('year',holiday_date)=2026`)).rows;
      ok('Deleting a hand-edited day hands it back to the rules, which restore the statutory one',
        restored.length === 1 && restored[0].name === "King's Birthday" && restored[0].manually_edited === false, JSON.stringify(restored));

      // And a computed row nobody has touched is refreshed to what the rules say.
      await tdb.query(`DELETE FROM property.public_holiday WHERE rule_code='nsw.good_friday' AND date_part('year',holiday_date)=2026`);
      await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source, rule_code) VALUES ('NSW', DATE '2026-04-03', 'wrong', 'computed', 'nsw.good_friday')`);
      r = await api('POST', '/api/public-holidays/recompute', {});
      const gf = (await tdb.query(`SELECT name FROM property.public_holiday WHERE rule_code='nsw.good_friday' AND date_part('year',holiday_date)=2026`)).rows[0];
      ok('An untouched computed row IS refreshed back to what the rules say', gf?.name === 'Good Friday', JSON.stringify(gf));
      // A stale computed row for a rule that no longer produces that date is removed.
      await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source, rule_code) VALUES ('NSW', DATE '2026-07-14', 'A rule that moved', 'computed', 'nsw.labour_day')`);
      r = await api('POST', '/api/public-holidays/recompute', {});
      const stale = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE holiday_date=DATE '2026-07-14'`)).rows[0].n;
      ok('A computed row the rules no longer produce is tidied away, leaving no orphan', stale === 0, `${stale} left`);
    }

    section('17. The scheduled recompute goes on the job queue that already exists');
    {
      const queues = (await tdb.query(`SELECT to_regclass('platform.job') IS NOT NULL AS e`)).rows[0].e;
      ok('platform.job exists and is what the schedule uses — no second mechanism', queues === true);
      // Enqueue the way the maintenance tick does, twice, and prove the dedupe key
      // means "at most one recompute a day" rather than one a minute.
      const today = new Date().toISOString().slice(0, 10);
      for (let i = 0; i < 3; i++) {
        await tdb.query(
          `INSERT INTO platform.job (queue, payload, dedupe_key) VALUES ('holidays.recompute','{}'::jsonb,$1) ON CONFLICT DO NOTHING`,
          [`holidays.recompute:DEMO:${today}`]);
      }
      const n = (await tdb.query(`SELECT count(*)::int n FROM platform.job WHERE queue='holidays.recompute'`)).rows[0].n;
      ok('Three ticks in a row produce ONE queued recompute, not three', n === 1, `${n} jobs`);
      await tdb.query(`DELETE FROM platform.job WHERE queue='holidays.recompute'`);
    }

    // =======================================================================
    section('18. END TO END — a shift on a COMPUTED holiday is paid at the award rate');
    // The whole point of the feature. Daniel Cross, Grade 5 step 3 ($38.10/h),
    // works Monday 5 October 2026 — Labour Day, which nobody typed in: the rules
    // engine generated it from "the first Monday in October". cl. 22 pays two and
    // a half times.
    //
    // October and not, say, the King's Birthday in June, because the seeded
    // award (db/seed/0066_award_rules.sql) is effective from 1 July 2026. A pay
    // run for a period before that finds no award_rule row at all and silently
    // falls back to the hard-coded constants in payroll.service.ts — which have
    // the right multiplier but no clause, so the payslip would cite "Award"
    // rather than "cl. 22". Testing on a date the award actually covers is what
    // lets this suite assert the clause as well as the money.
    {
      const emp = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0500'`)).rows[0];
      const mk = async (weekEnding, entries) => {
        const ts = (await tdb.query(
          `INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,$2,'approved')
           ON CONFLICT (employee_id, week_ending) DO UPDATE SET status='approved' RETURNING id`, [emp.id, weekEnding])).rows[0];
        for (const [d, s, e] of entries) {
          await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,$2,$3,$4,0)`, [ts.id, d, s, e]);
        }
        return ts.id;
      };
      // Mon 5 October 2026 (Labour Day, computed) + Tue 6 October, 8h each.
      await mk('2026-10-11', [['2026-10-05', 480, 960], ['2026-10-06', 480, 960]]);
      r = await api('POST', '/api/payroll/runs', { periodStart: '2026-10-05', periodEnd: '2026-10-11' });
      ok('A pay run covering that week is created', (r.status === 200 || r.status === 201) && r.body?.id, r.raw);
      const runId = r.body.id;
      r = await api('GET', `/api/payroll/runs/${runId}`);
      const slip = (r.body?.payslips || []).find((p) => p.name === 'Daniel Cross');
      ok('Daniel has a payslip for the week', !!slip, JSON.stringify((r.body?.payslips || []).map((p) => p.name)));
      ok('The award interpreter counted 8 PUBLIC-HOLIDAY hours from a day nobody typed in',
        near(slip?.hours?.publicHoliday, 8), `got ${slip?.hours?.publicHoliday}`);
      ok('…and 8 ordinary hours for the Tuesday', near(slip?.hours?.ordinary, 8), `got ${slip?.hours?.ordinary}`);
      const ph = (slip?.lines || []).find((l) => l.description === 'Public holiday');
      ok('There is a "Public holiday" line on the payslip', !!ph, JSON.stringify((slip?.lines || []).map((l) => l.description)));
      ok('It is paid at 2.5x — $95.25 an hour on a $38.10 base', near(ph?.rate, 38.10 * 2.5), `got ${ph?.rate}`);
      ok('8 hours x $38.10 x 2.5 = $762.00', near(ph?.amount, 762.00, 0.05), `got ${ph?.amount}`);
      ok('…and it cites the award clause (cl. 22)', /cl\. 22/.test(ph?.awardClause || ''), ph?.awardClause);

      // The row that must NOT be paid at that rate.
      await mk('2026-08-09', [['2026-08-03', 480, 960]]);   // Monday 3 August 2026 — the NSW BANK holiday
      r = await api('POST', '/api/payroll/runs', { periodStart: '2026-08-03', periodEnd: '2026-08-09' });
      const bankRun = r.body.id;
      r = await api('GET', `/api/payroll/runs/${bankRun}`);
      const bslip = (r.body?.payslips || []).find((p) => p.name === 'Daniel Cross');
      ok('A shift on the AUGUST BANK HOLIDAY is not public-holiday work',
        near(bslip?.hours?.publicHoliday, 0), `got ${bslip?.hours?.publicHoliday}`);
      ok('…it is ordinary time, as the award says', near(bslip?.hours?.ordinary, 8), `got ${bslip?.hours?.ordinary}`);
      ok('…and there is no 2.5x line on that payslip', !(bslip?.lines || []).some((l) => l.description === 'Public holiday'));

      // Suppression reaches the pay run.
      const labour = (await tdb.query(`SELECT id FROM property.public_holiday WHERE jurisdiction='NSW' AND rule_code='nsw.labour_day' AND holiday_date=DATE '2026-10-05'`)).rows[0];
      await api('POST', `/api/public-holidays/${labour.id}/observed`, { isObserved: false });
      r = await api('GET', `/api/payroll/runs/${runId}`);
      const after = (r.body?.payslips || []).find((p) => p.name === 'Daniel Cross');
      ok('Suppressing a day stops it being paid at the public-holiday rate',
        near(after?.hours?.publicHoliday, 0), `got ${after?.hours?.publicHoliday}`);
      await api('POST', `/api/public-holidays/${labour.id}/observed`, { isObserved: true });
      r = await api('GET', `/api/payroll/runs/${runId}`);
      ok('…and restoring it pays it again', near((r.body?.payslips || []).find((p) => p.name === 'Daniel Cross')?.hours?.publicHoliday, 8));

      // A holiday belonging to ANOTHER state must not reach this council's pay run.
      await tdb.query(`INSERT INTO property.public_holiday (jurisdiction, holiday_date, name, source) VALUES ('VIC', DATE '2026-10-06', 'A Victorian holiday', 'manual') ON CONFLICT DO NOTHING`);
      r = await api('GET', `/api/payroll/runs/${runId}`);
      ok('A Victorian public holiday does NOT get paid at 2.5x by a NSW council',
        near((r.body?.payslips || []).find((p) => p.name === 'Daniel Cross')?.hours?.ordinary, 8),
        `ordinary ${(r.body?.payslips || []).find((p) => p.name === 'Daniel Cross')?.hours?.ordinary}`);
      await tdb.query(`DELETE FROM property.public_holiday WHERE jurisdiction='VIC' AND holiday_date=DATE '2026-10-06'`);
    }

    // =======================================================================
    section('19. The migration readiness checklist reads the right rows');
    r = await api('GET', '/api/migration/readiness');
    {
      const items = (r.body?.items || r.body?.groups?.flatMap((g) => g.items) || []);
      const hol = items.find((i) => i.key === 'calendar.holidays');
      ok('The readiness checklist finds public holidays for this year', hol && hol.state === 'ok', JSON.stringify(hol));
    }

    // =======================================================================
    section('20. The optional import — for the days no rule can produce');
    {
      let s = await api('GET', '/api/public-holidays/sync/settings');
      ok('The sync is OFF by default — nothing reaches the network unasked', s.body?.syncEnabled === false, JSON.stringify(s.body));
      s = await api('POST', '/api/public-holidays/sync/run');
      ok('Asking it to run while it is off changes nothing and says why', s.body?.ok === false && /switched off/i.test(s.body?.reason || ''), JSON.stringify(s.body));

      // The path that works with no internet at all: a downloaded file.
      const csv = [
        'Date,Holiday Name,Information,More Information,Jurisdiction',
        '20260812,Royal Queensland Show,Observed in the Brisbane area only,,qld',
        '20260925,Friday before the AFL Grand Final,,,vic',
        '20261225,Christmas Day,,,nsw',
        '20260101,New Year Day,,,national',
      ].join('\n');
      r = await api('POST', '/api/public-holidays/sync/import', { csv });
      ok('A pasted CSV imports', r.status === 200 || r.status === 201, r.raw);
      ok('The AFL Grand Final Friday — which no rule produces — is created', r.body?.created >= 1, JSON.stringify(r.body));
      ok('Christmas Day is IGNORED, because the statutes already produced it and a CSV does not get to argue',
        r.body?.ignored >= 1, JSON.stringify(r.body));
      const ekka = (await tdb.query(`SELECT holiday_kind, is_observed, region, source FROM property.public_holiday WHERE holiday_date=DATE '2026-08-12' AND jurisdiction='QLD'`)).rows[0];
      ok('A REGIONAL day arrives switched off, so it cannot reach a pay run until somebody decides',
        ekka && ekka.is_observed === false && ekka.holiday_kind === 'regional', JSON.stringify(ekka));
      ok('…and it records where it came from and which region', ekka?.source === 'imported' && /Brisbane/i.test(ekka?.region || ''), JSON.stringify(ekka));
      const afl = (await tdb.query(`SELECT is_observed, holiday_kind FROM property.public_holiday WHERE holiday_date=DATE '2026-09-25' AND jurisdiction='VIC'`)).rows[0];
      ok('A STATEWIDE proclaimed day arrives observed — it is a public holiday for everyone in that state',
        afl && afl.is_observed === true && afl.holiday_kind === 'public', JSON.stringify(afl));
      ok('A row for a jurisdiction we do not recognise is skipped, not an error',
        (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE holiday_date=DATE '2026-01-01' AND source='imported'`)).rows[0].n === 0);

      r = await api('POST', '/api/public-holidays/sync/import', { csv });
      ok('Importing the same file twice creates nothing new', r.body?.created === 0, JSON.stringify(r.body));

      r = await api('POST', '/api/public-holidays/sync/import', { csv: 'nonsense,columns\n1,2' });
      ok('A file with the wrong columns is refused with a readable reason, and imports nothing',
        r.status === 400 && /date/i.test(JSON.stringify(r.body)), r.raw);

      // An import must never disturb what the rules computed.
      const xmas = (await tdb.query(`SELECT source, rule_code FROM property.public_holiday WHERE jurisdiction='NSW' AND holiday_date=DATE '2026-12-25'`)).rows;
      ok('Christmas Day is still ONE computed row after two imports', xmas.length === 1 && xmas[0].source === 'computed', JSON.stringify(xmas));

      /* THE OPTIONAL FETCH.
       *
       * This used to switch the sync on with `http://127.0.0.1:9/…` and check
       * that an unreachable address left the register alone. That address is no
       * longer allowed to be typed at all: the sync used to be a bare
       * `fetch(url, { redirect: 'follow' })` behind a `^https?://` test, which
       * on a server inside a council's network is an SSRF whose reply is PARSED
       * INTO THIS REGISTER — see db/offsectest.js, which stands up a fake
       * internal service and proves it is never reached. So what is asserted
       * here is the same PROPERTY from the other end: pointing the sync
       * somewhere it may not go changes nothing, and the register is already
       * correct without it. */
      const before = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday`)).rows[0].n;
      s = await api('POST', '/api/public-holidays/sync/settings', { syncEnabled: true, sourceUrl: 'http://127.0.0.1:9/nothing-here.csv' });
      ok('An address inside the local network is refused when the sync is switched on — the reply would be imported into the register a pay run reads',
        s.status === 400 && /local network/i.test(JSON.stringify(s.body)), JSON.stringify(s.body));
      ok('…and the sync is still switched off, so nothing will be fetched',
        (await api('GET', '/api/public-holidays/sync/settings')).body?.syncEnabled === false);
      s = await api('POST', '/api/public-holidays/sync/run');
      ok('Running a sync that is switched off fails into "keep what we computed", with a reason',
        s.body?.ok === false && /switched off|Nothing was changed/.test(s.body?.reason || ''), JSON.stringify(s.body));
      ok('…and really changed nothing', (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday`)).rows[0].n === before);
      /* ---- AND A PUBLIC ADDRESS IS ACCEPTED, WHERE THERE IS A PUBLIC NETWORK
         The guard above refuses an address inside the local network, and the
         other half of that promise is that an ordinary public one still works,
         because a council that can reach the internet should keep the option.

         The product decides which of the two an address is by RESOLVING it, so
         this assertion depends on the machine running it having public DNS. On
         a council's PC it does. In an isolated build container it does not, and
         there the product returns "that web address could not be resolved" —
         which is the product being right about the input it was given, not a
         regression, and failing the build for it would be the build reporting
         on its own network.

         So the network is asked first, with the same lookup the product makes.
         Where it answers, the assertion is the one above. Where it does not,
         what is asserted instead is the part that is still provable and is the
         part that matters: the refusal distinguishes "cannot be resolved" from
         "inside the local network", so the SSRF guard has not quietly become a
         blanket refusal that passes this suite by refusing everything. */
      let publicDns = true;
      try { await dns.lookup('data.gov.au'); } catch { publicDns = false; }
      s = await api('POST', '/api/public-holidays/sync/settings', { syncEnabled: true, sourceUrl: 'https://data.gov.au/data/dataset/australian-holidays-machine-readable-dataset' });
      if (publicDns) {
        ok('A public address IS accepted, so a council that can reach the internet still has the option',
          s.status < 300 && s.body?.syncEnabled === true, JSON.stringify(s.body));
      } else {
        ok('A public address is refused for the right reason on a machine with no public DNS, rather than by the local-network rule, so the guard has not become a blanket refusal',
          s.status === 400 && /could not be resolved/i.test(JSON.stringify(s.body)) && !/local network/i.test(JSON.stringify(s.body)),
          `this build container cannot resolve public DNS; the server said ${JSON.stringify(s.body)}`);
      }
      await api('POST', '/api/public-holidays/sync/settings', { syncEnabled: false });
    }

    // =======================================================================
    section('21. Changing the council’s state moves the register with it');
    {
      await tdb.query(`UPDATE platform.council SET jurisdiction='VIC'`);
      r = await api('GET', '/api/public-holidays?year=2026');
      ok('The register now defaults to Victoria, taken from Council Identity — not from a second setting',
        r.body?.jurisdiction === 'VIC' && r.body?.councilJurisdiction === 'VIC', JSON.stringify(r.body?.jurisdiction));
      const dates = (r.body?.rows || []).map((x) => x.holidayDate);
      ok('…and shows Melbourne Cup Day', dates.includes('2026-11-03'));
      ok('…and no longer shows the NSW August bank holiday', !dates.includes('2026-08-03'));
      const nswStill = (await tdb.query(`SELECT count(*)::int n FROM property.public_holiday WHERE jurisdiction='NSW'`)).rows[0].n;
      ok('The NSW rows are still there — nothing is destroyed by changing state', nswStill > 10, `${nswStill} rows`);
      await tdb.query(`UPDATE platform.council SET jurisdiction='NSW'`);
    }

    section('22. The jurisdiction column is free text, and everything that reads it copes');
    // Council Identity validates platform.council.jurisdiction only as
    // ^[A-Za-z ]{2,40}$, so a real council may have typed the state's full name.
    // A bare string comparison against 'NSW' would then match nothing, and a pay
    // run would silently find no public holidays at all — the loudest possible
    // failure arriving as silence.
    {
      const codes = await tdb.query(
        `SELECT property.state_code('New South Wales') a, property.state_code('victoria') b,
                property.state_code('QLD') c, property.state_code('Northern Territory') d,
                property.state_code('Freedonia') e, property.state_code(NULL) f`);
      const c = codes.rows[0];
      ok('A full state name normalises to its code', c.a === 'NSW' && c.b === 'VIC' && c.d === 'NT');
      ok('…a code stays a code', c.c === 'QLD');
      ok('…and anything unrecognised or missing falls back to the shipped default rather than to nothing',
        c.e === 'NSW' && c.f === 'NSW');

      await tdb.query(`UPDATE platform.council SET jurisdiction='New South Wales'`);
      const owned = (await tdb.query(`SELECT property.council_state_code() AS j`)).rows[0].j;
      ok('The council’s own state resolves through the same function', owned === 'NSW', owned);
      r = await api('GET', '/api/public-holidays?year=2026');
      ok('The register still knows this is a NSW council when the column says "New South Wales"',
        r.body?.councilJurisdiction === 'NSW', JSON.stringify(r.body?.councilJurisdiction));
      r = await api('GET', `/api/payroll/runs`);
      const lrun = (r.body || []).find((x) => x.periodStart === '2026-10-05');
      r = await api('GET', `/api/payroll/runs/${lrun.id}`);
      ok('…and the pay run still pays the public holiday, rather than silently finding none',
        near((r.body?.payslips || []).find((p) => p.name === 'Daniel Cross')?.hours?.publicHoliday, 8),
        `got ${(r.body?.payslips || []).find((p) => p.name === 'Daniel Cross')?.hours?.publicHoliday}`);
      await tdb.query(`UPDATE platform.council SET jurisdiction='NSW'`);
    }

    section('23. Access control');
    {
      const noAuth = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
      const rr = await fetch(BASE + '/api/public-holidays', { headers: noAuth });
      ok('The register is not readable without signing in — it decides what a pay run costs', rr.status === 401 || rr.status === 403, `status ${rr.status}`);
      const rw = await fetch(BASE + '/api/public-holidays/recompute', { method: 'POST', headers: noAuth, body: '{}' });
      ok('…and neither is a recompute', rw.status === 401 || rw.status === 403, `status ${rw.status}`);
    }

  } catch (e) {
    fail++; fails.push('unexpected error'); console.error('\n  ✗  Unexpected error:', e && e.stack || e);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n============================================================`);
  console.log(`  Public Holidays:  ${pass} passed, ${fail} failed`);
  if (fail) console.log('  Failures:\n   - ' + fails.join('\n   - '));
  else console.log('  ✅  The statutory rules, the register and the pay run agree.');
  console.log('============================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
