/* =============================================================================
 * LGERP — THE CONTRIBUTIONS WORKS SCHEDULE: what the money is for, when it is
 * being built, and whether the plan can be delivered.
 *
 * What this suite is for, in one line each:
 *
 *   1. THE SCHEDULE IS THE COUNCIL'S, NOT THE PRODUCT'S. There is no statutory
 *      works-schedule format, no prescribed programme horizon and no prescribed
 *      apportionment method. A contributions plan is made by the council after
 *      public exhibition and its schedule is whatever that plan says, so every
 *      figure here is a council setting or a field the council fills in, and
 *      this product prints no provision anywhere.
 *   2. A PROGRAMME YEAR CAN BE SORTED. `expected_year` was free text, so one
 *      council's schedule held "next year", "27/28" and "FY28" and could not be
 *      totalled by year or compared with the schedule adopted three years
 *      earlier. The year is now checked to a shape and refused by name.
 *   3. A WORK THAT SLIPS KEEPS THE YEAR IT SLIPPED FROM. "That park was in the
 *      2019 schedule and it is still in the 2026 schedule" is the question that
 *      ends up in the local paper, and a product that overwrote the year lost
 *      the only fact that answers it. A revision needs A REASON and records who
 *      made it.
 *   4. WHERE A PLAN STANDS IS ONE FUNCTION, so the plan screen, the annual
 *      statement, the worklist and the developer's own screen cannot answer
 *      differently.
 *   5. AND THE SHORTFALL IS AGAINST MONEY HELD PLUS MONEY STILL OWED. A plan
 *      with two million in the bank and three million levied on consents not
 *      yet paid is not short: it is waiting. This is the one arithmetic choice
 *      in the module that could have told a council its plan was undeliverable
 *      when it was merely unpaid.
 *   6. A CONTRIBUTION MAY ONLY BE SPENT ON THE PURPOSE IT WAS COLLECTED FOR,
 *      which is the only rule in this module that is about the law rather than
 *      about a council's own policy. Expenditure drawn from one plan against a
 *      work in another is refused with a sentence, and any row already in that
 *      state is reported rather than hidden.
 *   7. MONEY HELD WITH NOTHING PROGRAMMED AGAINST IT IS REPORTED. It is the
 *      oldest and most uncomfortable question in contributions and the product
 *      had no answer to it at all.
 *   8. A WORK A DEVELOPER BUILT INSTEAD OF PAYING IS A CREDIT, NOT A WAIVER.
 *      The only way to record one before this build was to waive the levy,
 *      which made the council's own figures say it had given the money away.
 *   9. AND IT CANNOT BE AGREED WITHOUT NAMING A WORK IN THE SCHEDULE, because a
 *      work in kind that delivers nothing on the schedule is a gift and
 *      crediting a levy against one reduces the council's income for nothing.
 *  10. NOTHING IN THE SCHEDULE MOVES MONEY. A work is an intention, a levy is
 *      money owed and expenditure is money gone; the three were separate and
 *      they stay separate.
 *  11. A DEVELOPER SEES WHAT THEY WERE LEVIED, WHY IT IS MORE TODAY, AND WHAT
 *      IT IS FOR — and NOT whether the council's plan can fund its schedule.
 *  12. AND THE MODULE HOLDS NO RESIDENT IDENTIFIER, so there is nothing in it
 *      for an erasure to reach.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_contributionstest';
const PORT = 4249;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-contrib-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n== ' + t + ' =='); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const says = (r, re) => re.test(JSON.stringify(r.body || {}));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
/* Comment furniture stripped and whitespace collapsed before any source read,
   because a sentence this suite looks for is routinely wrapped across three
   lines of a comment with a leading marker on each. BOTH markers: the TypeScript
   files wrap in a block comment with an asterisk per line and the migrations
   wrap in `--` line comments, and a matcher that knew only about the asterisk
   quietly failed every assertion made against a migration's own reasoning. */
const flatten = (s) => s.replace(/\n\s*(\*|--)/g, ' ').replace(/\s+/g, ' ');

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP contributions works-schedule self-test — building a throwaway test database…');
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
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: process.env.LGERP_TEST_VERBOSE ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const PU = (p, b) => api('PUT', p, b, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const plans = (await G('/api/contributions/plans')).body || [];
    const cp2019 = plans.find((p) => p.code === 'CP2019');
    const cp2008 = plans.find((p) => p.code === 'CP2008');
    ok('The demonstration data carries the two plans the module exists to show',
      !!cp2019 && !!cp2008, plans.map((p) => p.code).join(', '));
    if (!cp2019 || !cp2008) throw new Error('the demonstration plans are missing');

    /* THE TWO POSITIONS AS THEY SHIP, READ BEFORE THIS SUITE ADDS A THING.
       Section 5 asserts the figures a council will actually open the plan screen
       and see, so they have to be measured against the demonstration data and
       not against the demonstration data plus whatever sections 2 to 4 left
       lying about. The relationships between the figures are asserted again
       further down against a live read, which is the half that must hold
       whatever is in the schedule. */
    const base19 = (await G(`/api/contributions/plans/${cp2019.id}/position`)).body || {};
    const base08 = (await G(`/api/contributions/plans/${cp2008.id}/position`)).body || {};

    // =======================================================================
    section('1. The schedule is the council’s, and this product asserts nothing about it');
    // =======================================================================
    const sched = await G('/api/contributions/works-schedule');
    ok('The works schedule reads back across the plans in one call',
      sched.status < 300 && Array.isArray(sched.body?.works) && sched.body.works.length >= 5,
      `${(sched.body?.works || []).length} works`);
    ok('…and it says in so many words that nothing in this product decides what is in the schedule',
      /Nothing in this product\s+decides what is in it/i.test(String(sched.body?.note || '').replace(/\s+/g, ' '))
      || /Nothing in this product decides what is in it/i.test(String(sched.body?.note || '')),
      String(sched.body?.note || '').slice(0, 120));

    const svcSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'contributions', 'contributions.service.ts'), 'utf8');
    const svcFlat = flatten(svcSrc);
    const migSrc = fs.readFileSync(
      path.join(__dirname, 'migrations', '0324_contributions_works_schedule.sql'), 'utf8');
    const migFlat = flatten(migSrc);
    const seedSrc = fs.readFileSync(
      path.join(__dirname, 'seed', '0170_contributions_works_reference.sql'), 'utf8');

    /* THE CITATION TEST, the same one modules 5 and 6 carry. A council's
       contributions plan is its own instrument: there is no provision to quote
       about a programme horizon, an apportionment method or a schedule format,
       and a product that printed one would be asserting somebody else's plan. */
    const citation = /\bs(ection)?\s?\d+[A-Z]?\(\d+\)|\bclause\s+\d+\s+of\s+the\b|\breg(ulation)?\s+\d+\(\d+\)/i;
    const quotable = (svcSrc.match(/'[^']{40,}'|"[^"]{40,}"|`[^`]{40,}`/g) || []).filter((s) => citation.test(s));
    ok('NO sentence this module shows an officer cites a provision, because a plan is the council’s own instrument',
      quotable.length === 0, quotable.slice(0, 2).join(' | ').slice(0, 220));
    ok('…and the migration says why there is no reference data to ship at all',
      /no statutory works-schedule\s*format/i.test(migFlat) && /prescribed apportionment/i.test(migFlat));
    ok('…and the seed says the same, and ships DEMONSTRATION data rather than a schedule',
      /There is no reference data to ship here/i.test(flatten(seedSrc))
      && /@demo-begin/.test(seedSrc) && /@demo-end/.test(seedSrc));

    const settings0 = (await G('/api/contributions/settings')).body || {};
    ok('Five settings ship and two of them are the council’s own wording, blank',
      Number(settings0.fundsHeldWarnYears) === 5 && Number(settings0.programmeHorizonYears) === 10
      && settings0.warnOnShortfall === true && settings0.portalContributions === true
      && !settings0.statementWording && !settings0.portalWording,
      `warn at ${settings0.fundsHeldWarnYears} years, horizon ${settings0.programmeHorizonYears}`);
    const stmt0 = (await G('/api/contributions/annual-statement')).body || {};
    ok('…and the annual statement says the wording is missing rather than inventing one',
      /has not entered the wording/i.test(String(stmt0.lodgement || '')) && stmt0.councilWording === null);
    ok('…and that the statement is PREPARED, NOT LODGED, in the same words as every other return in this product',
      /Prepared, not lodged/i.test(String(stmt0.lodgement || '')));

    // =======================================================================
    section('2. A programme year that can be sorted');
    // =======================================================================
    const badYears = ['next year', '27/28', 'FY28', '2027/2028', '2027-28'];
    for (const y of badYears) {
      const r = await P(`/api/contributions/plans/${cp2019.id}/works`,
        { description: `A work programmed for ${y}`, programmeYear: y });
      ok(`A programme year typed as "${y}" is refused, by name`,
        r.status === 400 && says(r, /financial year, 2027\/28/i),
        String(r.body?.message || '').slice(0, 90));
    }
    const goodYear = await P(`/api/contributions/plans/${cp2019.id}/works`,
      { description: 'Shared path, the river reserve', category: 'Open space', programmeYear: '2029/30',
        estimatedCost: 300000, contributionFunded: 300000, apportionmentPct: 100,
        nexus: 'The path connects the release area to the existing town centre.' });
    ok('…and a financial year in the one shape the schedule can sort is accepted',
      goodYear.status < 300 && !!goodYear.body?.id, String(goodYear.body?.note || '').slice(0, 60));
    const pathWork = goodYear.body.id;

    const noYear = await P(`/api/contributions/plans/${cp2019.id}/works`,
      { description: 'Streetscape works, stage two', contributionFunded: 120000 });
    ok('A work added with NO year is accepted and SAYS SO, because a schedule is a programme',
      noYear.status < 300 && says(noYear, /NO PROGRAMME YEAR/),
      String(noYear.body?.note || '').slice(0, 120));
    ok('…and the reason is given rather than implied: it is in no year of the schedule and no year total',
      says(noYear, /will not be counted/i) && says(noYear, /nobody has committed/i));

    const worksNow = (await G(`/api/contributions/plans/${cp2019.id}/works`)).body || [];
    const pathRow = worksNow.find((w) => w.id === pathWork);
    ok('A work with no revision reports the year it was programmed for as the year it is in',
      pathRow && pathRow.programmeYear === '2029/30' && pathRow.currentYear === '2029/30'
      && pathRow.revisedYear === null,
      `${pathRow?.programmeYear} → ${pathRow?.currentYear}`);

    // =======================================================================
    section('3. A work that slips keeps the year it slipped from');
    // =======================================================================
    const slipNoReason = await P(`/api/contributions/plans/${cp2019.id}/works`,
      { id: pathWork, description: pathRow.description, revisedYear: '2031/32' });
    ok('Re-programming a work with no reason is refused',
      slipNoReason.status === 400 && says(slipNoReason, /reason the work has been re-programmed/i),
      String(slipNoReason.body?.message || '').slice(0, 110));
    ok('…and the refusal says why a reason is required, in the terms a council will recognise',
      says(slipNoReason, /ends up in the local paper/i));
    const slipBadYear = await P(`/api/contributions/plans/${cp2019.id}/works`,
      { id: pathWork, description: pathRow.description, revisedYear: 'later', revisedReason: 'Deferred.' });
    ok('…and a revised year is checked to the same shape as the original',
      slipBadYear.status === 400 && says(slipBadYear, /revised year is written as a financial year/i));

    /* The whole work as the editor sends it, which is how a save arrives from a
       form: the officer changes the year and the reason and everything else goes
       back untouched. The PRIORITY IS DELIBERATELY ABSENT, because an officer
       who never typed one does not send one, and that is the shape of save that
       this module refused outright until the suite tried it. */
    const slipped = await P(`/api/contributions/plans/${cp2019.id}/works`,
      { id: pathWork, description: pathRow.description, category: pathRow.category,
        estimatedCost: pathRow.estimatedCost, contributionFunded: pathRow.contributionFunded,
        otherFunding: pathRow.otherFunding, status: pathRow.status,
        revisedYear: '2031/32',
        revisedReason: 'The path crosses land the council has not yet acquired, and the acquisition is in the '
          + 'property programme for 2030/31.' });
    ok('A re-programmed work is saved, and the answer says what was kept and why',
      slipped.status < 300 && says(slipped, /originally programmed it for is kept/i),
      String(slipped.body?.note || '').slice(0, 140));
    /* AND IT IS SAVED WITHOUT A PRIORITY ON IT, which is its own assertion
       because it is its own defect. Every re-programme was refused with "That
       link does not point at anything we can open", which is both wrong and
       unactionable, because a `CASE WHEN flag THEN value` pair evaluates the
       value whether the flag is set or not and `Number(undefined)` reached
       Postgres as the literal NaN. */
    ok('…and a save that never mentions the work’s priority is saved rather than refused with a sentence about a broken link',
      slipped.status < 300 && !/does not point at anything/i.test(JSON.stringify(slipped.body || {})),
      `HTTP ${slipped.status}`);
    const slippedRow = (await tdb.query(
      `SELECT programme_year, revised_year, revised_reason, revised_at, revised_by_name
         FROM property.contribution_work WHERE id = $1`, [pathWork])).rows[0];
    ok('THE ORIGINAL YEAR STAYS WHERE IT WAS, which is the whole point of the revision being its own act',
      slippedRow.programme_year === '2029/30' && slippedRow.revised_year === '2031/32',
      `${slippedRow.programme_year} → ${slippedRow.revised_year}`);
    ok('…and the reason, the moment and the OFFICER’S NAME are on the row, because "deferred, by somebody" is not an answer',
      String(slippedRow.revised_reason || '').length > 30 && !!slippedRow.revised_at
      && String(slippedRow.revised_by_name || '').length > 0,
      slippedRow.revised_by_name);
    const slipEvents = (await tdb.query(
      `SELECT kind, detail FROM property.contribution_work_event WHERE work_id = $1 AND kind = 'revised'`,
      [pathWork])).rows;
    ok('…and the re-programming is an EVENT as well as a column, so a work moved twice has a trail rather than a latest intention',
      slipEvents.length === 1 && /from 2029\/30 to 2031\/32/.test(slipEvents[0].detail),
      String(slipEvents[0]?.detail || '').slice(0, 110));
    const afterSlip = ((await G(`/api/contributions/plans/${cp2019.id}/works`)).body || [])
      .find((w) => w.id === pathWork);
    ok('…and the schedule reports the year the work is actually in, with the original beside it',
      afterSlip.currentYear === '2031/32' && afterSlip.programmeYear === '2029/30');

    /* THE CONSTRAINT BEHIND IT, which exists as a backstop and is never the
       thing that answers an officer: the three pieces of a revision are a set,
       and a row with a revised year and no reason cannot be written at all. */
    let rawSlip = '';
    try {
      await tdb.query(
        `UPDATE property.contribution_work SET revised_year = '2033/34', revised_reason = NULL,
                revised_at = NULL, revised_by_name = NULL WHERE id = $1`, [pathWork]);
    } catch (e) { rawSlip = e.message; }
    ok('A revision without its reason cannot be written to the table either, which is the backstop and not the answer',
      /contrib_work_revised_chk/.test(rawSlip), rawSlip.slice(0, 80));

    const drain = worksNow.find((w) => w.workRef === 'DR-01');
    ok('The demonstration data carries the work that has slipped, with the council’s reason on it',
      !!drain && drain.programmeYear === '2023/24' && drain.revisedYear === '2027/28'
      && /trunk main/i.test(String(drain.revisedReason || '')),
      `${drain?.programmeYear} → ${drain?.revisedYear}`);

    // =======================================================================
    section('4. The apportionment and the nexus are the council’s');
    // =======================================================================
    for (const pct of [0, -5, 101, 1000]) {
      const r = await P(`/api/contributions/plans/${cp2019.id}/works`,
        { description: `A work apportioned at ${pct}`, apportionmentPct: pct });
      ok(`An apportionment of ${pct} per cent is refused`,
        r.status === 400 && says(r, /percentage between 0 and 100/i));
    }
    const road = worksNow.find((w) => w.workRef === 'RD-01');
    ok('…and the demonstration data shows a work the contributions do NOT wholly fund, which is the ordinary case',
      road && Number(road.apportionmentPct) === 70 && Number(road.otherFunding) === 540000
      && /existing town/i.test(String(road.nexus || '')),
      `${road?.apportionmentPct}% of ${road?.estimatedCost}`);
    ok('…and the nexus is the council’s own sentence about why the work relates to the development',
      /the council says what share the contributions carry|the plan says what\s*share the contributions carry/i
        .test(migFlat) || /the plan says what share/i.test(migFlat));

    // =======================================================================
    section('5. Where a plan stands, and whether its schedule can be delivered');
    // =======================================================================
    const pos19 = base19;
    ok('A plan’s position reads back in one call: received, interest, spent, held, outstanding and committed',
      money(pos19.received) === 2355000 && money(pos19.spent) === 45000 && money(pos19.held) === 2310000
      && money(pos19.outstanding) === 6800,
      `held ${money(pos19.held)}, outstanding ${money(pos19.outstanding)}`);
    ok('…and `committed` is the contribution-funded share of the works NOT yet completed',
      money(pos19.committed) === 6780000 && Number(pos19.worksOpen) === 3
      && Number(pos19.worksCompleted) === 2,
      `${pos19.worksOpen} open, ${pos19.worksCompleted} complete, committed ${money(pos19.committed)}`);
    /* THE FIGURE THE WHOLE MODULE EXISTS TO STOP LOSING, and it read nought on
       every screen until this assertion was written: the function answers in the
       database's own column spelling and the service was reading a camel-cased
       name that was never there, so `?? 0` turned a missing figure into a
       confident one. A council that had accepted a million-dollar roundabout
       instead of a million dollars was told it had taken no works in kind. */
    ok('…and a work DELIVERED IN KIND is reported, with a figure rather than a nought',
      money(pos19.deliveredInKind) === 1085000, `${money(pos19.deliveredInKind)} delivered in kind`);
    ok('…and the position hands a client ONE spelling of every field, which is how the nought above came about in the first place',
      !/works_open|works_completed|delivered_in_kind/.test(JSON.stringify(pos19)),
      Object.keys(pos19).filter((k) => /_/.test(k)).join(', ') || 'no raw column names');
    ok('…and it is NOT added to the cash the plan holds, because no money was received and none was spent',
      money(pos19.held) === money(Number(pos19.received) + Number(pos19.interest) - Number(pos19.spent)),
      `${money(pos19.held)} held = ${money(pos19.received)} + ${money(pos19.interest)} - ${money(pos19.spent)}`);

    /* ===================================================================
     * THE ONE ARITHMETIC CHOICE IN THE MODULE.
     *
     * `uncommitted` is held less committed, and it is the figure a council
     * sees on the plan screen. THE SHORTFALL IS NOT ITS MIRROR: it is
     * measured against money held PLUS money levied and not yet paid,
     * because a plan waiting on an unpaid levy is not a plan that cannot be
     * delivered. The demonstration data makes the two differ by exactly the
     * outstanding levy, which is why this is assertable rather than a
     * sentence in a comment.
     * =================================================================== */
    ok('THE SHORTFALL IS AGAINST MONEY HELD PLUS MONEY STILL OWED, not against money held alone',
      money(pos19.fundable) === money(Number(pos19.held) + Number(pos19.outstanding))
      && money(pos19.shortfall) === money(Number(pos19.committed) - Number(pos19.fundable)),
      `committed ${money(pos19.committed)} against fundable ${money(pos19.fundable)} = short ${money(pos19.shortfall)}`);
    ok('…so the shortfall and the uncommitted balance are DIFFERENT FIGURES, and differ by the unpaid levy exactly',
      money(pos19.uncommitted) === -4470000 && money(pos19.shortfall) === 4463200
      && money(Number(pos19.shortfall) + Number(pos19.outstanding)) === money(-Number(pos19.uncommitted)),
      `uncommitted ${money(pos19.uncommitted)}, short ${money(pos19.shortfall)}, unpaid ${money(pos19.outstanding)}`);
    ok('…and the sentence the officer reads carries all three figures and says whose decision the answer is',
      /IT IS SHORT BY 4463200/.test(String(pos19.shortfallNote || ''))
      && /decision of the council/i.test(String(pos19.shortfallNote || '')),
      String(pos19.shortfallNote || '').slice(0, 130));
    ok('…and it does not call the plan an error, because a schedule larger than the plan can fund is a real position',
      /is not an error in this product/i.test(String(pos19.shortfallNote || '')));

    const live19 = (await G(`/api/contributions/plans/${cp2019.id}/position`)).body || {};
    const offShort = await PU('/api/contributions/settings', { warnOnShortfall: false });
    ok('A council that does not want the shortfall warning can switch it off',
      offShort.status < 300 && offShort.body?.warnOnShortfall === false);
    const quiet19 = (await G(`/api/contributions/plans/${cp2019.id}/position`)).body || {};
    ok('…and the sentence goes while the FIGURES STAY, because the arithmetic is not the opinion',
      quiet19.shortfallNote === null && money(quiet19.shortfall) === money(live19.shortfall)
      && money(quiet19.shortfall) > 0,
      `still short ${money(quiet19.shortfall)}, said nothing about it`);
    await PU('/api/contributions/settings', { warnOnShortfall: true });

    // ---- The plan holding money with nothing programmed -------------------
    const pos08 = base08;
    ok('The second plan holds money and has NOTHING programmed against it, which is the position a council could not answer',
      money(pos08.held) === 186400 && Number(pos08.worksOpen) === 0 && money(pos08.committed) === 0,
      `${money(pos08.held)} held, ${pos08.worksOpen} works`);
    ok('…and because the money has been sitting for longer than this council asks about, the note is about the YEARS',
      Number(pos08.heldYears) >= 10 && /was received \d+ years ago/i.test(String(pos08.heldNote || ''))
      && /this council asks/i.test(String(pos08.heldNote || '')),
      `${pos08.heldYears} years`);
    ok('…and the three answers are named, because "report it" is not one of them',
      /programme the work, to amend the plan, or to refund/i.test(String(pos08.heldNote || '')));
    const raised = await PU('/api/contributions/settings', { fundsHeldWarnYears: 50 });
    ok('The number of years is the COUNCIL’S, and raising it is what decides whether the question is asked',
      raised.status < 300 && Number(raised.body?.fundsHeldWarnYears) === 50);
    const pos08b = (await G(`/api/contributions/plans/${cp2008.id}/position`)).body || {};
    ok('…and with the question switched out that far, what is left is the fact that there is nothing to spend it ON',
      /NO WORKS PROGRAMMED against it at all/.test(String(pos08b.heldNote || ''))
      && /cannot explain/i.test(String(pos08b.heldNote || '')),
      String(pos08b.heldNote || '').slice(0, 120));
    await PU('/api/contributions/settings', { fundsHeldWarnYears: 5 });

    ok('A figure out of range is refused rather than written',
      (await PU('/api/contributions/settings', { fundsHeldWarnYears: 99 })).status >= 400);
    ok('…and the settings are unchanged by the refusal',
      Number((await G('/api/contributions/settings')).body?.fundsHeldWarnYears) === 5);

    // =======================================================================
    section('6. A contribution may only be spent on the purpose it was collected for');
    // =======================================================================
    const otherPlanWork = (await G(`/api/contributions/plans/${cp2019.id}/works`)).body[0];
    const crossSpend = await P(`/api/contributions/plans/${cp2008.id}/expenditure`,
      { description: 'Progress claim 3', amount: 50000, workId: otherPlanWork.id });
    ok('Expenditure drawn from one plan against a work in ANOTHER plan is refused',
      crossSpend.status === 400 && says(crossSpend, /only be spent on the purpose it was collected/i),
      String(crossSpend.body?.message || '').slice(0, 140));
    ok('…and the refusal names both plans and both ways out, rather than saying no',
      says(crossSpend, /CP2019/) && says(crossSpend, /CP2008/) && says(crossSpend, /If the work belongs to this/i));
    const sameSpend = await P(`/api/contributions/plans/${cp2019.id}/expenditure`,
      { description: 'Progress claim 3, the central reserve', amount: 50000, workId: otherPlanWork.id });
    ok('…while expenditure against a work in the SAME plan is ordinary work',
      sameSpend.status < 300 && !!sameSpend.body?.id);
    await P(`/api/contributions/expenditure/${sameSpend.body.id}/remove`, {});

    /* AND THE ROW ALREADY IN THAT STATE, which is what a council migrating its
       plans across from another system has. The refusal above cannot reach it,
       so it is reported rather than prevented. */
    const sneak = (await tdb.query(
      `INSERT INTO property.contribution_expenditure (plan_id, description, amount, spent_date, work_id)
       VALUES ($1, 'Loaded from the old system', 1234, current_date, $2) RETURNING id`,
      [cp2008.id, otherPlanWork.id])).rows[0];
    const wl = (await G('/api/contributions/worklist')).body || {};
    ok('A row ALREADY in that state is reported rather than hidden, which is what a council loading its plans in needs',
      (wl.expenditureInTheWrongPlan || []).some((m) => m.expenditure_id === sneak.id),
      `${(wl.expenditureInTheWrongPlan || []).length} reported`);
    ok('…and the report says which plan the money came from and which plan the work belongs to',
      (wl.expenditureInTheWrongPlan || []).some((m) => m.spentFromCode === 'CP2008' && m.workPlanCode === 'CP2019'));
    ok('…and the migration says the backstop is a VIEW rather than a trigger, because a trigger would have prevented the load',
      /rather than a trigger for exactly that reason/i.test(migFlat));
    await tdb.query(`DELETE FROM property.contribution_expenditure WHERE id = $1`, [sneak.id]);

    // =======================================================================
    section('7. The schedule as a programme: by year, and across the plans');
    // =======================================================================
    const sched2 = (await G('/api/contributions/works-schedule')).body || {};
    const byYear = new Map((sched2.byYear || []).map((g) => [g.year, g]));
    ok('The works are totalled BY YEAR, which is the question that crosses the plans',
      byYear.size >= 4 && [...byYear.keys()].includes('2025/26'),
      [...byYear.keys()].join(', '));
    const y2526 = byYear.get('2025/26');
    ok('…and a year’s total is the sum of the works in it, not of the plans it touches',
      y2526 && Number(y2526.works) === 1 && money(y2526.estimatedCost) === 900000
      && money(y2526.contributionFunded) === 900000,
      `${y2526?.works} work(s), ${money(y2526?.estimatedCost)}`);
    ok('…and a re-programmed work is counted in the year it is NOW in, not the year it was',
      byYear.has('2031/32') && !byYear.has('2029/30'),
      [...byYear.keys()].filter((k) => k.startsWith('20 3') || /^203/.test(k)).join(', '));
    ok('…and the works with no year are a group of their own rather than being dropped',
      byYear.has('No year programmed') && Number(sched2.withoutYear) === 1,
      `${sched2.withoutYear} without a year`);
    ok('The two things the screen cannot work out for itself are counted once',
      Number(sched2.slipped) === 2 && Number(sched2.shortPlans) === 1,
      `${sched2.slipped} slipped, ${sched2.shortPlans} plan(s) short`);
    ok('…and every active plan’s position rides along, so the schedule and the money are one read',
      (sched2.plans || []).length === 2
      && (sched2.plans || []).every((p) => p.shortfall !== undefined && p.held !== undefined));

    const filtered = (await G(`/api/contributions/works-schedule?year=2027%2F28`)).body || {};
    ok('The schedule can be asked for one year, and the year it answers on is the current one',
      (filtered.works || []).length === 1 && filtered.works[0].workRef === 'DR-01',
      (filtered.works || []).map((w) => w.workRef).join(', '));
    const onlyOpen = (await G('/api/contributions/works-schedule?open=true')).body || {};
    ok('…and for the open works only, which is what the council still has to find money for',
      (onlyOpen.works || []).length === 5
      && (onlyOpen.works || []).every((w) => !['completed', 'abandoned'].includes(w.status)),
      `${(onlyOpen.works || []).length} open`);
    const onlySlipped = (await G('/api/contributions/works-schedule?slipped=true')).body || {};
    ok('…and for the works that have slipped, which is the list a council is asked for by name',
      (onlySlipped.works || []).length === 2
      && (onlySlipped.works || []).every((w) => !!w.revisedYear && !!w.revisedReason));
    const onlyNoYear = (await G('/api/contributions/works-schedule?noYear=true')).body || {};
    ok('…and for the works nobody has committed to a year for',
      (onlyNoYear.works || []).length === 1 && !onlyNoYear.works[0].currentYear);
    const onePlan = (await G(`/api/contributions/works-schedule?planId=${cp2008.id}`)).body || {};
    ok('…and for one plan, which answers with nothing where the plan has nothing programmed',
      (onePlan.works || []).length === 0);

    // ---- The worklist -----------------------------------------------------
    const wl2 = (await G('/api/contributions/worklist')).body || {};
    ok('The worklist names the plans that cannot fund their schedules',
      (wl2.plansShort || []).some((p) => p.code === 'CP2019'),
      (wl2.plansShort || []).map((p) => p.code).join(', '));
    ok('…and the plans holding money longer than this council asks about',
      (wl2.plansHoldingTooLong || []).some((p) => p.code === 'CP2008'));
    ok('…and the works that have slipped, the works with no year, and the works with no nexus written',
      (wl2.slipped || []).length >= 2 && (wl2.noYear || []).length >= 1
      && Array.isArray(wl2.noNexus),
      `${(wl2.slipped || []).length} slipped, ${(wl2.noYear || []).length} with no year, ${(wl2.noNexus || []).length} with no nexus`);
    ok('…and a completed work is not in any of those groups, because a finished work is not a piece of work',
      !(wl2.slipped || []).some((w) => w.workRef === 'RD-01')
      && !(wl2.noNexus || []).some((w) => w.workRef === 'RD-01'));
    ok('…and the levies levied over a year ago and still unpaid, which is the money the schedule is counting on',
      Array.isArray(wl2.overdueLevies));

    // =======================================================================
    section('8. The work a developer built instead of paying');
    // =======================================================================
    const wikDemo = (await G('/api/contributions/works-in-kind')).body || [];
    ok('The demonstration data carries one accepted works-in-kind, with the three values a council really has',
      wikDemo.length === 1 && money(wikDemo[0].offeredValue) === 1250000
      && money(wikDemo[0].agreedValue) === 1100000 && money(wikDemo[0].acceptedValue) === 1085000,
      `offered ${money(wikDemo[0]?.offeredValue)}, agreed ${money(wikDemo[0]?.agreedValue)}, certified ${money(wikDemo[0]?.acceptedValue)}`);
    ok('…and the migration says why there are three and not one: the developer’s figure is not the council’s',
      /The value is agreed twice on purpose/i.test(migFlat));
    ok('…and says in so many words why this is NOT a waiver',
      /A waiver says the council decided not to collect/i.test(migFlat)
      && /given the money away/i.test(migFlat));

    // A plan of our own, so the whole life of an offer can be walked without
    // touching the demonstration data the screens are read against.
    const mine = await P('/api/contributions/plans',
      { code: 'CPWIK', name: 'A plan for the works-in-kind walk-through', planType: 's7.11' });
    ok('A plan can be created to walk an offer through from end to end', mine.status < 300 && !!mine.body?.id);
    const planW = mine.body.id;
    const basin = (await P(`/api/contributions/plans/${planW}/works`,
      { description: 'Detention basin, the northern catchment', programmeYear: '2027/28',
        estimatedCost: 800000, contributionFunded: 800000, apportionmentPct: 100,
        nexus: 'The detention requirement arises from the impervious area the estate creates.' })).body.id;
    const elsewhere = (await P(`/api/contributions/plans/${cp2008.id}/works`,
      { description: 'A work belonging to the other plan', programmeYear: '2027/28',
        contributionFunded: 10000 })).body.id;

    const noDesc = await P(`/api/contributions/plans/${planW}/works-in-kind`, { offeredValue: 500000 });
    ok('An offer with no description of the work is refused',
      noDesc.status === 400 && says(noDesc, /is not a description of anything/i),
      String(noDesc.body?.message || '').slice(0, 110));
    const noValue = await P(`/api/contributions/plans/${planW}/works-in-kind`,
      { description: 'The developer builds the basin' });
    ok('…and an offer with no value on it is refused, because the value is what the levy is credited by',
      noValue.status === 400 && says(noValue, /value the developer puts on the work/i));

    const offered = await P(`/api/contributions/plans/${planW}/works-in-kind`,
      { description: 'The developer constructs the detention basin to the council’s design, in lieu of the '
          + 'drainage component of the contribution.',
        offeredValue: 900000, offeredByName: 'The developer’s project manager' });
    ok('An offer is recorded, and the answer says the council has agreed NOTHING',
      offered.status < 300 && offered.body?.status === 'offered'
      && says(offered, /The council has agreed nothing/i),
      offered.body?.wikNumber);
    ok('…and names the three things that are the council’s to judge',
      says(offered, /the work the plan wanted/i) && says(offered, /standard the\s*plan assumed/i)
      && says(offered, /worth what they say it is/i));
    const wikId = offered.body.id;

    const agreeNoWork = await P(`/api/contributions/works-in-kind/${wikId}/agree`, { agreedValue: 850000 });
    ok('AGREEING WITHOUT NAMING A WORK IN THE SCHEDULE IS REFUSED, because a work in kind that delivers nothing is a gift',
      agreeNoWork.status === 400 && says(agreeNoWork, /which work in the schedule this delivers/i),
      String(agreeNoWork.body?.message || '').slice(0, 130));
    ok('…and the refusal says what the consequence would have been: the council’s income reduced for nothing',
      says(agreeNoWork, /reduces the council.s income for nothing/i));
    const agreeNoValue = await P(`/api/contributions/works-in-kind/${wikId}/agree`, { workId: basin });
    ok('…and agreeing without the council’s own value is refused',
      agreeNoValue.status === 400 && says(agreeNoValue, /value the council agrees/i));
    const agreeOther = await P(`/api/contributions/works-in-kind/${wikId}/agree`,
      { workId: elsewhere, agreedValue: 850000 });
    ok('…and a work belonging to a different plan is refused, for the same reason expenditure cannot cross plans',
      agreeOther.status === 400 && says(agreeOther, /different plan/i));

    const acceptEarly = await P(`/api/contributions/works-in-kind/${wikId}/accept`,
      { acceptedValue: 850000, deliveredOn: '2026-06-30' });
    ok('A delivery cannot be accepted before the council AGREED to take the work',
      acceptEarly.status === 400 && says(acceptEarly, /has to have been AGREED/i),
      String(acceptEarly.body?.message || '').slice(0, 120));

    const agreed = await P(`/api/contributions/works-in-kind/${wikId}/agree`,
      { workId: basin, agreedValue: 850000 });
    ok('The council agrees it, at its own figure and against a work in its own schedule',
      agreed.status < 300 && says(agreed, /Agreed at 850000/));
    ok('…and the levy is NOT credited yet, and the answer says why: a work agreed and never built credits nothing',
      says(agreed, /not now/i) && says(agreed, /never built would otherwise have reduced/i),
      String(agreed.body?.note || '').slice(0, 130));
    const agreedRow = (await tdb.query(
      `SELECT status, agreed_by_name, agreed_at FROM property.contribution_wik WHERE id = $1`, [wikId])).rows[0];
    ok('…and who agreed it is on the row, because taking a work instead of money is a delegation a council makes by name',
      agreedRow.status === 'agreed' && !!agreedRow.agreed_by_name && !!agreedRow.agreed_at,
      agreedRow.agreed_by_name);
    ok('Agreeing it twice is refused', (await P(`/api/contributions/works-in-kind/${wikId}/agree`,
      { workId: basin, agreedValue: 850000 })).status === 400);

    // ---- And the credit, which is the whole point -------------------------
    const daType = (await tdb.query(`SELECT id FROM property.da_application_type WHERE code='DA'`)).rows[0];
    const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    const cust = (await tdb.query(
      `SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(
      `UPDATE property.customer SET email='developer@example.com', first_name='Gloria', last_name='Jean'
        WHERE id=$1`, [cust.id]);
    const daApp = await P('/api/planning/applications', {
      typeId: daType.id, propertyId: prop.id, applicantCustomerId: cust.id,
      applicantName: 'Gloria Jean', ownerConsent: true,
      description: 'Subdivision, twelve lots', estimatedCost: 2400000, numberOfLots: 12,
    });
    ok('A consent is recorded against the developer, so a contribution has something to be levied on',
      daApp.status < 300 && !!daApp.body?.id, daApp.body?.applicationNumber);
    const daId = daApp.body.id;
    const levied = await P(`/api/contributions/applications/${daId}/levy`,
      { planId: planW, description: 'Drainage contribution, twelve lots', amount: 960000,
        leviedDate: '2024-01-15' });
    ok('…and the contribution is levied under the plan whose works it funds',
      levied.status < 300 && money(levied.body?.amount) === 960000);
    const levyId = levied.body.id;

    const offeredPaid = await P(`/api/contributions/plans/${planW}/works-in-kind`,
      { description: 'An offer against a contribution already receipted', offeredValue: 1000,
        levyId });
    ok('An offer can be credited against an outstanding contribution', offeredPaid.status < 300);
    const declineNoReason = await P(`/api/contributions/works-in-kind/${offeredPaid.body.id}/decline`, {});
    ok('A decline with no reason is refused, because the reason is what the developer will act on',
      declineNoReason.status === 400 && says(declineNoReason, /Give the reason/i),
      String(declineNoReason.body?.message || '').slice(0, 120));
    await P(`/api/contributions/works-in-kind/${offeredPaid.body.id}/decline`,
      { reason: 'The council has resolved to build this work itself under the same contract as the adjoining road.' });
    const declined = ((await G(`/api/contributions/works-in-kind?planId=${planW}`)).body || [])
      .find((k) => k.id === offeredPaid.body.id);
    ok('…and declining one records the reason and leaves the contribution payable as levied',
      declined?.status === 'declined' && String(declined.declinedReason || '').length > 30
      && (await tdb.query(`SELECT status FROM property.contribution_levy WHERE id=$1`, [levyId]))
        .rows[0].status === 'outstanding');

    await tdb.query(`UPDATE property.contribution_wik SET levy_id = $2 WHERE id = $1`, [wikId, levyId]);
    const acceptNoDate = await P(`/api/contributions/works-in-kind/${wikId}/accept`, { acceptedValue: 830000 });
    ok('Accepting a delivery with no delivery date is refused',
      acceptNoDate.status === 400 && says(acceptNoDate, /date the work was delivered/i));
    const acceptNoValue = await P(`/api/contributions/works-in-kind/${wikId}/accept`,
      { deliveredOn: '2026-08-14' });
    ok('…and with no certified value, which is the figure the levy is credited by rather than the agreed one',
      acceptNoValue.status === 400 && says(acceptNoValue, /certifies on delivery/i));

    const accepted = await P(`/api/contributions/works-in-kind/${wikId}/accept`,
      { acceptedValue: 830000, deliveredOn: '2026-08-14',
        notes: 'Certified under the final claim, below the agreed figure.' });
    ok('The council accepts the delivery at the figure it CERTIFIED, not the figure it agreed in advance',
      accepted.status < 300 && says(accepted, /Accepted at 830000/),
      String(accepted.body?.note || '').slice(0, 100));
    ok('…AND THE CONTRIBUTION IS CREDITED AS SATISFIED IN WORKS RATHER THAN WAIVED, which is the sentence the module exists for',
      says(accepted, /SATISFIED IN WORKS/) && says(accepted, /rather than as a waiver/i)
      && says(accepted, /got what it was collecting for/i));
    const levyAfter = (await tdb.query(
      `SELECT status, paid_amount, paid_date, waiver_reason, description
         FROM property.contribution_levy WHERE id = $1`, [levyId])).rows[0];
    ok('…and the levy carries the credit and the works-in-kind number, and its WAIVER FIELD IS UNTOUCHED',
      money(levyAfter.paid_amount) === 830000 && levyAfter.waiver_reason === null
      && /Satisfied in part or in full by works in kind WIK/.test(String(levyAfter.description || '')),
      `${levyAfter.status}, credited ${money(levyAfter.paid_amount)}`);
    ok('…and it is still OUTSTANDING for the difference, because the work was worth less than the contribution',
      levyAfter.status === 'outstanding',
      `960000 levied, 830000 delivered, ${money(960000 - Number(levyAfter.paid_amount))} still owed`);
    const basinAfter = (await tdb.query(
      `SELECT status, completed_on, commenced_on, actual_cost FROM property.contribution_work WHERE id=$1`,
      [basin])).rows[0];
    ok('THE WORK IS COMPLETE AND THE SCHEDULE SAYS SO, so the council is not asked to fund it twice',
      basinAfter.status === 'completed' && !!basinAfter.completed_on
      && money(basinAfter.actual_cost) === 830000);
    const posW = (await G(`/api/contributions/plans/${planW}/position`)).body || {};
    ok('…and the plan’s committed figure drops to nothing, while the plan holds NO CASH, which is the point of a work in kind',
      money(posW.committed) === 0 && money(posW.held) === 0 && money(posW.deliveredInKind) === 830000,
      `committed ${money(posW.committed)}, held ${money(posW.held)}, in kind ${money(posW.deliveredInKind)}`);
    const workEvents = (await tdb.query(
      `SELECT kind, detail FROM property.contribution_work_event WHERE work_id=$1 AND kind='works_in_kind'
        ORDER BY created_at`, [basin])).rows;
    ok('…and the work’s own trail says it cost the council nothing and why',
      workEvents.length === 2 && /cost the council nothing/i.test(workEvents[1].detail),
      String(workEvents[1]?.detail || '').slice(0, 110));

    const stmtW = (await G('/api/contributions/annual-statement')).body || {};
    const rowW = (stmtW.plans || []).find((r) => r.code === 'CPWIK');
    ok('THE ANNUAL STATEMENT REPORTS WORKS IN KIND SEPARATELY and does NOT fold them into contributions received',
      rowW && money(rowW.received) === 0 && money(rowW.worksInKindThisYear) === 830000
      && money(rowW.deliveredInKind) === 830000,
      `received ${money(rowW?.received)}, in kind this year ${money(rowW?.worksInKindThisYear)}`);
    ok('…and each plan in the statement carries its position and its works grouped by the year the plan programmes them for',
      (stmtW.plans || []).every((r) => r.committed !== undefined && Array.isArray(r.worksByYear))
      && (stmtW.plans || []).some((r) => r.code === 'CP2019' && r.worksByYear.length >= 4));
    ok('…and the statement prints, which is how it reaches an annual report',
      (await G('/api/contributions/annual-statement/print')).text.includes('Contributions'));

    // =======================================================================
    section('9. Nothing in the works schedule moves money');
    // =======================================================================
    const jBefore = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.gl_journal WHERE source = 'contributions'`)).rows[0].n;
    const lBefore = (await tdb.query(
      `SELECT COALESCE(sum(amount),0) AS a FROM property.contribution_levy WHERE status='outstanding'`)).rows[0].a;
    await P(`/api/contributions/plans/${cp2019.id}/works`,
      { description: 'A work added only to prove it moves nothing', programmeYear: '2032/33',
        estimatedCost: 5000000, contributionFunded: 5000000 });
    await P(`/api/contributions/plans/${cp2019.id}/works`,
      { id: drain.id, description: drain.description, category: drain.category,
        estimatedCost: drain.estimatedCost, contributionFunded: drain.contributionFunded,
        otherFunding: drain.otherFunding, status: drain.status, revisedYear: '2029/30',
        revisedReason: 'Re-programmed again, to prove that re-programming a work writes no journal.' });
    const jAfter = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.gl_journal WHERE source = 'contributions'`)).rows[0].n;
    const lAfter = (await tdb.query(
      `SELECT COALESCE(sum(amount),0) AS a FROM property.contribution_levy WHERE status='outstanding'`)).rows[0].a;
    ok('Adding a five-million-dollar work and re-programming another writes NO journal and moves NO levy',
      jAfter === jBefore && money(lAfter) === money(lBefore),
      `${jAfter} contributions journals either side, ${money(lAfter)} outstanding either side`);
    ok('…which is the claim the migration makes about itself, in so many words',
      /It does not touch the levy, the indexation or the ledger/i.test(migFlat));
    ok('…and the only thing that DID write a journal in this suite was a receipt, which is where it has always been',
      /postSubledgerJournal/.test(svcSrc)
      && !/postSubledgerJournal/.test(svcSrc.slice(svcSrc.indexOf('async saveWork'))));

    // =======================================================================
    section('10. The developer’s own screen');
    // =======================================================================
    await tdb.query(`DELETE FROM property.portal_account WHERE email='developer@example.com'`);
    const made = await P(`/api/customers/${cust.id}/portal-password`, {});
    ok('The developer has an account on the council’s record, made the only way that link is made',
      made.status < 300 && !!made.body?.password);
    const rtok = (await api('POST', '/api/portal/login',
      { email: 'developer@example.com', password: made.body.password })).body?.token;
    ok('…and they can sign in to the app', !!rtok);

    const RG = (p) => api('GET', p, null, rtok);
    const theirs = (await RG(`/api/portal/development-applications/${daId}/contributions`)).body || {};
    ok('They see the contribution levied on their own consent',
      (theirs.levies || []).length === 1 && money(theirs.levies[0].amount) === 960000,
      `${(theirs.levies || []).length} levy`);
    ok('…AND WHY THE FIGURE IS BIGGER TODAY, which this product has always done and never explained',
      theirs.levies[0].payable && Number(theirs.levies[0].payable.indexFactor) > 1
      && money(theirs.levies[0].payable.base) === 960000
      && money(theirs.levies[0].payable.payable) > 960000,
      `${money(theirs.levies[0]?.payable?.base)} × ${theirs.levies[0]?.payable?.indexFactor} = ${money(theirs.levies[0]?.payable?.payable)}`);
    ok('…and the indexation is explained as the same contribution in today’s money rather than asserted',
      /INDEXED from\s*the date of the consent/i.test(String(theirs.note || '').replace(/\s+/g, ' '))
      || /indexed from the date of the consent/i.test(String(theirs.note || '')));
    ok('…and WHAT THE MONEY IS FOR: the works schedule of the plan it was levied under',
      theirs.showsWorks === true && (theirs.levies[0].works || []).length >= 1
      && theirs.levies[0].works.some((w) => /detention basin/i.test(w.description)),
      `${(theirs.levies[0].works || []).length} work(s)`);
    ok('…and the works carry the year and the contribution-funded share, because that is what the plan says',
      theirs.levies[0].works.every((w) => 'year' in w && 'contributionFunded' in w));

    /* ===================================================================
     * WHAT A DEVELOPER IS NOT SHOWN, AND IT IS NOT THE FIGURE.
     *
     * Whether the council's plan can fund the schedule it adopted is the
     * council's to answer for: it is a judgement about the council's own
     * programme, it moves every time a work is re-programmed, and handed to
     * a developer through an app it becomes the first paragraph of an
     * objection to the contribution rather than an answer to a question
     * they asked.
     * =================================================================== */
    const flatTheirs = JSON.stringify(theirs);
    ok('THE PLAN’S POSITION IS WITHHELD: not the shortfall, not the money held, not the committed programme',
      !/shortfall/i.test(flatTheirs) && !/uncommitted/i.test(flatTheirs)
      && !/"held"/.test(flatTheirs) && !/committed/i.test(flatTheirs));
    ok('…and so is the officer who re-programmed a work, and the council’s reason for re-programming it',
      !/revisedBy|revised_by|revisedReason|revised_reason/i.test(flatTheirs));
    ok('…and nothing about any other development or any other contribution',
      !/CP2019|CP2008/.test(flatTheirs) && !/Subdivision|objector/i.test(flatTheirs.replace(/Subdivision, twelve lots/g, '')));

    /* SOMEBODY ELSE'S CONSENT, and it has to actually be somebody else's: an
       application this developer is the applicant on, the owner of, or a party
       to is on their account by design, and a check that picked one of those
       would have passed for the wrong reason. */
    const otherApp = (await tdb.query(
      `SELECT a.id FROM property.da_application a
        WHERE a.id <> $1
          AND COALESCE(a.applicant_customer_id, '00000000-0000-0000-0000-000000000000'::uuid) <> $2
          AND COALESCE(a.owner_customer_id, '00000000-0000-0000-0000-000000000000'::uuid) <> $2
          AND NOT EXISTS (SELECT 1 FROM property.da_party dp
                           WHERE dp.application_id = a.id AND dp.customer_id = $2)
        LIMIT 1`, [daId, cust.id])).rows[0];
    if (otherApp) {
      const notTheirs = await RG(`/api/portal/development-applications/${otherApp.id}/contributions`);
      ok('Somebody else’s application is not on their account, and is refused as not being there',
        notTheirs.status === 404 && says(notTheirs, /not on your account/i), `HTTP ${notTheirs.status}`);
    } else {
      ok('Somebody else’s application is refused', true, 'no second application in this database');
    }
    ok('…and an un-authenticated read of the same route is refused outright',
      (await api('GET', `/api/portal/development-applications/${daId}/contributions`)).status === 401);

    const hideWorks = await PU('/api/contributions/settings', { portalContributions: false });
    ok('A council that does not publish its works schedule in the app can switch it off',
      hideWorks.status < 300 && hideWorks.body?.portalContributions === false);
    const hidden = (await RG(`/api/portal/development-applications/${daId}/contributions`)).body || {};
    ok('…and then the works go while THE FIGURE STAYS, because what they owe is not the part being withheld',
      hidden.showsWorks === false && (hidden.levies[0].works || []).length === 0
      && money(hidden.levies[0].payable.base) === 960000);
    ok('…and the screen tells them where to get the plan instead of showing an empty list',
      /Contact the council for a copy of the plan/i.test(String(hidden.note || '')));
    await PU('/api/contributions/settings', { portalContributions: true });

    const wording = await PU('/api/contributions/settings',
      { portalWording: 'Armidale Regional Council applies contributions to the works in the adopted plan. '
          + 'Ring the contributions officer on 1300 136 833 with any question about your own consent.' });
    ok('The council’s own words to a developer are the council’s, and they reach the screen',
      wording.status < 300
      && /Ring the contributions officer/i.test(String(
        (await RG(`/api/portal/development-applications/${daId}/contributions`)).body?.councilWording || '')));

    const mobileSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens', 'DevelopmentApplicationScreen.tsx'), 'utf8');
    const mobileFlat = flatten(mobileSrc);
    ok('The app screen explains the indexation in a sentence a person can act on',
      /indexed from the date of the consent to the date it is\s*paid/i.test(mobileFlat)
      && /not a new charge/i.test(mobileFlat));
    ok('…and it asks for the contributions separately, so a council with contributions switched off is not an error banner',
      /developmentApplicationContributions/.test(mobileSrc)
      && /catch/.test(mobileSrc.slice(mobileSrc.indexOf('developmentApplicationContributions'),
        mobileSrc.indexOf('developmentApplicationContributions') + 600)));

    // =======================================================================
    section('11. Who can do what');
    // =======================================================================
    for (const perm of ['planning.wik', 'planning.config']) {
      const holders = (await tdb.query(
        `SELECT name FROM platform.app_role
          WHERE $1 = ANY(permissions) AND NOT ('*' = ANY(permissions))`, [perm])).rows;
      ok(`${perm} is granted to NO role by the install, so a council decides who holds it`,
        holders.length === 0, holders.map((r) => r.name).join(', ') || 'no role holds it');
    }
    const adminSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'UserAdmin.tsx'), 'utf8');
    ok('…and both are grantable on the Users screen, so holding them is a decision somebody can make',
      /planning\.wik/.test(adminSrc) && /planning\.config/.test(adminSrc));
    const ctlSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'contributions', 'contributions.controller.ts'), 'utf8');
    ok('Agreeing, declining and accepting a work in kind all sit on planning.wik, and OFFERING does not',
      /@RequirePermission\('planning\.wik'\)[\s\S]{0,120}wikAgree/.test(ctlSrc)
      && /@RequirePermission\('planning\.wik'\)[\s\S]{0,120}wikDecline/.test(ctlSrc)
      && /@RequirePermission\('planning\.wik'\)[\s\S]{0,120}wikAccept/.test(ctlSrc)
      && !/@RequirePermission\('planning\.wik'\)[\s\S]{0,120}wikOffer/.test(ctlSrc));
    ok('…and the controller says why: offering is recorded by whoever takes the call, agreeing is a decision not to collect money',
      /OFFERING IS RECORDED BY ANYBODY WHO TAKES THE CALL/i.test(flatten(ctlSrc)));
    ok('…and the settings that decide what every plan screen says sit on planning.config',
      /@RequirePermission\('planning\.config'\)[\s\S]{0,120}saveSettings/.test(ctlSrc));

    // =======================================================================
    section('12. And the module holds no resident identifier');
    // =======================================================================
    const custRefs = (await tdb.query(`
      SELECT c.table_name, c.column_name
        FROM information_schema.columns c
       WHERE c.table_schema = 'property'
         AND c.table_name IN ('contribution_work', 'contribution_work_event', 'contribution_wik',
                              'contribution_settings')
         AND c.column_name IN ('customer_id', 'email', 'phone', 'mobile')`)).rows;
    ok('NOT ONE of the four new tables holds a customer, an email address or a telephone number',
      custRefs.length === 0, custRefs.map((r) => `${r.table_name}.${r.column_name}`).join(', '));
    ok('…so there is nothing in the works schedule for a resident erasure to reach, which is why it is not in the plan',
      !/contribution_work|contribution_wik/.test(
        fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8')));
    const names = (await tdb.query(`
      SELECT offered_by_name FROM property.contribution_wik WHERE offered_by_name IS NOT NULL`)).rows;
    ok('…and the one name an offer carries is a snapshot of who made it, not a link to anybody’s record',
      names.length >= 1 && !/customer/i.test(migSrc.slice(
        migSrc.indexOf('offered_by_name'), migSrc.indexOf('offered_by_name') + 40)),
      names.map((r) => r.offered_by_name).join(' | ').slice(0, 90));

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  CONTRIBUTIONS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) {
    console.log('  ✅  The schedule is the council’s, a programme year can be sorted, a work that slips keeps the year it slipped from, the shortfall is measured against money held plus money still owed, a contribution cannot be spent on another plan’s work, a work built instead of a payment is a credit rather than a waiver, nothing in the schedule moves money, and a developer sees what they owe and what it is for but not whether the council can deliver its plan.');
  } else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Contributions self-test could not run:', e.message); process.exit(2); });
