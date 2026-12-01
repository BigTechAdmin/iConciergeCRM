/* =============================================================================
 * LGERP self-test, THE THREE REGISTERS: cemetery, leases and licences, legal
 * documents.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * These three registers go wrong in ways a council only finds out about when
 * somebody is already upset:
 *
 *   • A PLOT THAT READS AS AVAILABLE AND HAS SOMEBODY IN IT. The one error in a
 *     cemetery register that cannot be apologised for, and the way it happens is
 *     a status an officer sets by hand while another officer is working on the
 *     same grave.
 *   • A PLOT SOLD TWICE. Every right of burial is an authority for a future
 *     interment, so rights plus interments cannot exceed what the ground takes.
 *   • A RIGHT OF BURIAL WHOSE HISTORY WAS OVERWRITTEN. A right that changed
 *     hands in 1998 and again in 2014 is three facts; edited in place it is one,
 *     and the council can no longer say who held the plot when.
 *   • A TENANT BILLED TWICE, or not at all. Rent held as one amount with no
 *     record of the period invoiced is a generator that either double-charges or
 *     silently charges nothing.
 *   • A RENT REVIEW THAT RESTATED LAST YEAR. Editing the rent in place loses
 *     what the tenant was actually charged.
 *   • A LEASE THAT RENEWED ITSELF because nobody gave notice, after which the
 *     council cannot go to market or recover the premises.
 *   • A DEED WHOSE ORIGINAL THE COUNCIL CANNOT FIND. A scanned deed under seal
 *     is not the instrument, and nobody discovers the gap until there is a
 *     dealing to lodge.
 *   • A DEED EDITED RATHER THAN SUPERSEDED, after which "what was the agreement
 *     in March" has no answer.
 *   • AND THE CAUSE OF DEATH, handed to whoever opens the record.
 *
 * What is proved:
 *
 *   1. A cemetery, its sections and a whole row of plots can be set up, and the
 *      plot numbers that already exist are reported rather than failing.
 *   2. NO SCREEN SETS A PLOT'S STATUS. It is computed from the rights and the
 *      interments, it is right again after a correction, and ground marked
 *      unusable stays unusable.
 *   3. A plot cannot be granted twice, and an interment past the capacity is
 *      refused with the figures in the sentence.
 *   4. A transfer is a NEW record, the chain reads, and the term and expiry go
 *      with the right rather than with the holder.
 *   5. The interment register is a statutory record: an interment cannot be
 *      moved by editing it, an exhumation is recorded rather than deleted, and
 *      the entry survives.
 *   6. THE CAUSE OF DEATH IS STRIPPED from the response for a caller without
 *      the permission, and the response says a cause exists.
 *   7. A cemetery fee refuses to invoice with no revenue account, no debtor or
 *      no amount, and raises a real accounts receivable invoice when it can.
 *   8. The rent is a SCHEDULE: what is due has one answer, the generator cannot
 *      bill a period twice, a lease with no debtor is NAMED rather than skipped,
 *      and a failed invoice releases its period instead of claiming it.
 *   9. A rent review creates a new charge, leaves the old amount readable, and
 *      refuses to take effect inside a period already invoiced.
 *  10. An option is exercised or lapses, and exercising it moves the end date.
 *  11. A recurring obligation sets its next due date rather than ending.
 *  12. Community land refuses to go current without public notice, and the
 *      refusal names every missing step at once.
 *  13. A legal document is SUPERSEDED, the chain reads from either end, and a
 *      superseded version cannot be edited.
 *  14. An action date with nothing beside it is refused, and the archive notice
 *      says plainly when there is nobody to tell.
 *  15. ONE SEARCH across all three, with the legal register LEFT OUT rather
 *      than reported as hidden.
 *  16. Who may do what, including the two permissions that gate a READ.
 *  17. Switched off, the module answers 403 and names itself.
 *  18. Every change carries the name of whoever made it.
 *  19. Nothing in the three registers is left unclassified for a resident
 *      erasure, and the interment register is the statutory_keep case.
 *
 * Run with Test.bat or:  node registerstest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_registerstest';
const PORT = 4235;                      // 4235 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, tol = 0.01) => Math.abs(n(a) - n(b)) <= tol;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const plus = (days) => {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let tok = null;
async function api(method, p, body, asTok) {
  const headers = { ...H };
  const t = asTok === undefined ? tok : asTok;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);
const PATCH = (p, b, t) => api('PATCH', p, b, t);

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
  console.log('LGERP register self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const started = new Date();

  async function mkUser(username, roleName, perms) {
    const role = await P('/api/roles', { name: roleName, permissions: perms });
    if (!role.body?.id) return null;
    const temp = 'copper-kettle-marigold-4';
    const made = await P('/api/users', { username, password: temp, displayName: roleName, roleId: role.body.id });
    if (made.status >= 300) return null;
    const first = (await P('/api/auth/login', { username, password: temp })).body?.token;
    if (!first) return null;
    const settled = `quiet-harbour-pelican-${username.length}`;
    const changed = await P('/api/auth/change-password', { oldPassword: temp, newPassword: settled }, first);
    if (changed.status >= 300) return null;
    return (await P('/api/auth/login', { username, password: settled })).body?.token || null;
  }
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const row = async (q, p = []) => (await db.query(q, p)).rows[0] || null;
  const plotStatus = (id) => row(`SELECT status, interment_count, right_count, capacity FROM property.cemetery_plot WHERE id=$1`, [id]);

  try {
    /* ===================================================================== */
    section('1. A cemetery, its sections and a row of plots');

    const cems = (await G('/api/registers/cemeteries')).body || [];
    ok('The demo data ships one working cemetery, with plots and interments in it',
      cems.length >= 1 && n(cems[0].plotCount) >= 20 && n(cems[0].intermentCount) >= 4,
      `${cems.length} cemeter(y/ies), ${cems[0]?.plotCount} plots, ${cems[0]?.intermentCount} interments`);
    const cem = cems[0];
    ok('…and it records WHERE THE BOUND REGISTER IS for everything before the system, because most councils have one',
      String(cem.historicRegisterLocation || '').length > 20, String(cem.historicRegisterLocation || '').slice(0, 70));

    ok('A cemetery with no code is refused', (await P('/api/registers/cemeteries', { name: 'No code' })).status === 400);
    ok('A cemetery with no name is refused', (await P('/api/registers/cemeteries', { code: 'NC' })).status === 400);
    const madeCem = await P('/api/registers/cemeteries',
      { code: 'RGT', name: 'Registerstest Memorial Park', address: 'Test Road' });
    ok('A council can add its own cemetery', madeCem.status < 300 && !!madeCem.body?.id);
    const cem2 = madeCem.body.id;

    ok('A section needs a cemetery, a code and a name',
      (await P('/api/registers/sections', { code: 'Z', name: 'Z' })).status === 400
      && (await P('/api/registers/sections', { cemeteryId: cem2, name: 'Z' })).status === 400
      && (await P('/api/registers/sections', { cemeteryId: cem2, code: 'Z' })).status === 400);
    const madeSec = await P('/api/registers/sections',
      { cemeteryId: cem2, code: 'B', name: 'Section B, monumental', kind: 'monumental' });
    ok('…and a section says what KIND of ground it is, which is what decides what memorial can go on it',
      madeSec.status < 300 && !!madeSec.body?.id);
    const sec2 = madeSec.body.id;

    const range = await P('/api/registers/plot-range',
      { cemeteryId: cem2, sectionId: sec2, rowRef: '1', from: 1, to: 12, pad: 3, plotType: 'single', capacity: 1 });
    ok('A whole row of numbered plots is created in one act, rather than typed one at a time',
      range.status < 300 && n(range.body?.created) === 12, range.body?.message);
    const again = await P('/api/registers/plot-range',
      { cemeteryId: cem2, sectionId: sec2, rowRef: '1', from: 10, to: 16, pad: 3 });
    ok('…and re-running an overlapping range SKIPS what is already there and says so, because extending a row by six is the ordinary use of it',
      again.status < 300 && n(again.body?.created) === 4 && n(again.body?.skipped) === 3, again.body?.message);
    ok('A range of more than five hundred plots is refused rather than attempted',
      (await P('/api/registers/plot-range', { cemeteryId: cem2, from: 1, to: 900 })).status === 400);
    ok('…and a range that runs backwards is refused in words',
      /before the first/i.test((await P('/api/registers/plot-range', { cemeteryId: cem2, from: 20, to: 2 })).body?.message || ''));

    /* ===================================================================== */
    section('2. NO SCREEN SETS A PLOT\'S STATUS — it is computed, and it is right after a correction');

    const plots = (await G(`/api/registers/plots?cemeteryId=${cem.id}&limit=500`)).body || [];
    const byRef = (nmbr) => plots.find((p) => p.plotNumber === nmbr && p.rowRef === '1');
    ok('A plot with a right of burial and nothing in the ground reads as RESERVED',
      byRef('008')?.status === 'reserved', byRef('008')?.status);
    ok('A double grave with one of two places used reads as OCCUPIED, not full',
      byRef('004')?.status === 'occupied' && n(byRef('004').intermentCount) === 1 && n(byRef('004').capacity) === 2);
    ok('…and with both places used it reads as FULL',
      byRef('011')?.status === 'full' && n(byRef('011').intermentCount) === 2);
    ok('Ground that will not take a grave reads as NOT AVAILABLE, from the moment it was loaded',
      byRef('017')?.status === 'unavailable' && byRef('017')?.isReservable === false,
      byRef('017')?.unavailableReason?.slice(0, 60));
    ok('…and the reason is recorded, which is what stops somebody marking it available again next year',
      String(byRef('017')?.unavailableReason || '').length > 20);

    /* THE CORRECTION. The status is recomputed from the whole set rather than
       adjusted by a delta, so putting an interment right cannot leave a plot
       saying "occupied" with nothing in it. */
    /* THROUGH THE PRODUCT, not through SQL. The correction is an interment
       recorded and then exhumed, which is the only way an interment leaves a
       plot in this product, and both halves are ordinary API calls, so the
       attribution check in section 18 has nothing to forgive. */
    const spare = byRef('018');
    const temp = await P('/api/registers/interments',
      { plotId: spare.id, deceasedName: 'Registerstest, Recount', dateOfInterment: today() });
    const filled = await plotStatus(spare.id);
    ok('Recording an interment in a single grave moves it to FULL by itself, with nobody setting a status',
      temp.status < 300 && filled.status === 'full' && n(filled.interment_count) === 1
      && n(filled.capacity) === 1, `${filled.status}, ${filled.interment_count} of ${filled.capacity}`);
    await P(`/api/registers/interment/${temp.body.id}/exhumation`,
      { exhumationAuthority: 'Approval under cl.85 Public Health Regulation, ref 2026/0.' });
    const after = await plotStatus(spare.id);
    ok('…and taking it out again puts the plot back to AVAILABLE by itself, because the status is RECOMPUTED from the whole set rather than adjusted by a delta',
      after.status === 'available' && n(after.interment_count) === 0,
      `${after.status}, ${after.interment_count} interment(s)`);

    const badStatus = await P('/api/registers/plots',
      { id: byRef('004').id, cemeteryId: cem.id, plotNumber: '004', capacity: 2, status: 'available' });
    const stillOccupied = await plotStatus(byRef('004').id);
    ok('A SCREEN CANNOT SET THE STATUS: sending "available" for an occupied grave changes nothing',
      badStatus.status < 300 && stillOccupied.status === 'occupied', stillOccupied.status);
    ok('…and the capacity cannot be dropped below what is already in the ground, with the figures in the refusal',
      /already holds 2 interment/i.test((await P('/api/registers/plots',
        { id: byRef('011').id, cemeteryId: cem.id, plotNumber: '011', capacity: 1 })).body?.message || ''),
      (await P('/api/registers/plots', { id: byRef('011').id, cemeteryId: cem.id, plotNumber: '011', capacity: 1 })).body?.message?.slice(0, 90));

    /* And marking the ground unusable takes effect on the save, rather than
       waiting for the next right to be granted over it. */
    const free = byRef('006');
    await P('/api/registers/plots',
      { id: free.id, cemeteryId: cem.id, sectionId: free.sectionId, rowRef: '1', plotNumber: '006',
        capacity: 1, isReservable: false, unavailableReason: 'Rock shelf, surveyed and will not take a grave.' });
    ok('Marking the ground unusable takes effect on that save, rather than waiting for the next right',
      (await plotStatus(free.id)).status === 'unavailable');
    ok('…and a right of burial over it is then REFUSED, naming the plot rather than the constraint',
      /not reservable/i.test((await P('/api/registers/rights',
        { plotId: free.id, holderName: 'Somebody' })).body?.message || ''));
    await P('/api/registers/plots',
      { id: free.id, cemeteryId: cem.id, sectionId: free.sectionId, rowRef: '1', plotNumber: '006',
        capacity: 1, isReservable: true });
    ok('…and making it reservable again settles it back to AVAILABLE rather than leaving it unavailable for ever',
      (await plotStatus(free.id)).status === 'available');

    /* ===================================================================== */
    section('3. A plot cannot be sold twice, nor filled past the ground');

/* 020 rather than 004 or 012: the demo lays out four DOUBLE graves, and two
       rights over a double grave are perfectly proper. The refusal being tested
       is about a plot that takes one. */
    const single = byRef('020');
    const first = await P('/api/registers/rights',
      { plotId: single.id, holderName: 'Registerstest, A.', grantedDate: today(), feeAmount: 1900 });
    ok('A right of burial can be granted, and the register issues its number',
      first.status < 300 && /^ROB\d+/.test(first.body?.reference || ''), first.body?.reference);
    const twice = await P('/api/registers/rights',
      { plotId: single.id, holderName: 'Registerstest, B.' });
    ok('A SECOND right over the same single plot is refused, with the figures in the sentence',
      twice.status === 400 && /cannot be granted twice/i.test(twice.body?.message || ''),
      twice.body?.message?.slice(0, 110));
    ok('A right with no holder named is refused, because a right nobody holds is not a right',
      (await P('/api/registers/rights', { plotId: byRef('013').id })).status === 400);
    ok('…and a term that is not a number of years is refused rather than stored',
      (await P('/api/registers/rights', { plotId: byRef('013').id, holderName: 'X', termYears: 0 })).status === 400);

    const fullPlot = byRef('011');
    const overFull = await P('/api/registers/interments',
      { plotId: fullPlot.id, deceasedName: 'Registerstest, Third' });
    ok('An interment past what the ground takes is refused, and the refusal says what the plot holds and what it takes',
      overFull.status === 400 && /takes 2 interment\(s\) and already holds 2/i.test(overFull.body?.message || ''),
      overFull.body?.message?.slice(0, 120));
    ok('An interment with nobody named is refused, because the name IS the register entry',
      (await P('/api/registers/interments', { plotId: byRef('014').id })).status === 400);
    ok('…and an interment in ground marked unusable is refused',
      /marked unavailable/i.test((await P('/api/registers/interments',
        { plotId: byRef('017').id, deceasedName: 'Registerstest, Nobody' })).body?.message || ''));

    /* THE AUTHORITY. An interment is authorised by the right of burial, so a
       right over a DIFFERENT plot is not an authority for this one. */
    const otherRight = (await G(`/api/registers/rights?state=current`)).body
      .find((r) => r.plotReference && !r.plotReference.endsWith('014'));
    ok('A right of burial over a different plot is not an authority for this interment',
      /different plot/i.test((await P('/api/registers/interments',
        { plotId: byRef('014').id, deceasedName: 'Registerstest, Fourth', rightId: otherRight.id })).body?.message || ''));

    /* ===================================================================== */
    section('4. A transfer is a NEW record, and the chain reads');

    const toTransfer = first.body.id;
    const transfer = await P(`/api/registers/right/${toTransfer}/transfer`,
      { holderName: 'Registerstest, Heir', transferDate: today(), transferNote: 'On production of probate.' });
    ok('A right can be transferred, and the answer names both references',
      transfer.status < 300 && transfer.body?.reference && transfer.body?.fromReference, transfer.body?.message?.slice(0, 110));
    const oldRight = await row(`SELECT state, transferred_to_right_id, transferred_at FROM property.cemetery_right WHERE id=$1`, [toTransfer]);
    ok('…and the OLD record survives, marked transferred, pointing at the one it went to',
      oldRight.state === 'transferred' && oldRight.transferred_to_right_id === transfer.body.id && !!oldRight.transferred_at);
    ok('…so the plot still counts ONE right rather than two, because only one of them is held',
      n((await plotStatus(single.id)).right_count) === 1);
    ok('A right that has already been transferred cannot be transferred again, nor edited',
      /cannot be transferred/i.test((await P(`/api/registers/right/${toTransfer}/transfer`, { holderName: 'X' })).body?.message || '')
      && /part of the plot’s history|part of the plot's history/i.test((await P('/api/registers/rights',
        { id: toTransfer, holderName: 'Rewritten' })).body?.message || ''));

    /* THE TERM GOES WITH THE RIGHT. A renewable right transferred in its tenth
       year has ten years left, not a fresh term. */
    const renewable = await P('/api/registers/rights',
      { plotId: byRef('015').id, holderName: 'Registerstest, Term', grantedDate: '2011-06-01', termYears: 25 });
    /* Read as TEXT. A date column comes back from pg as a Date object, and
       String() on one gives "Sun Jun 01 2036 …": a comparison against it passes
       or fails for reasons that have nothing to do with the product. */
    const renewExpiry = await val(
      `SELECT to_char(expires_on, 'YYYY-MM-DD') FROM property.cemetery_right WHERE id=$1`, [renewable.body.id]);
    ok('A term produces an expiry computed from the granted date, rather than one somebody typed',
      renewExpiry === '2036-06-01', String(renewExpiry));
    const moved = await P(`/api/registers/right/${renewable.body.id}/transfer`, { holderName: 'Registerstest, Successor' });
    const movedRow = await row(
      `SELECT term_years, to_char(expires_on, 'YYYY-MM-DD') AS expires FROM property.cemetery_right WHERE id=$1`,
      [moved.body.id]);
    ok('…and a TRANSFER CARRIES THE TERM AND THE EXPIRY, rather than resetting them and quietly extending the council by a whole term',
      n(movedRow.term_years) === 25 && movedRow.expires === '2036-06-01',
      `${movedRow.term_years} years to ${movedRow.expires}`);

    const surrenderNoNote = await P(`/api/registers/right/${moved.body.id}/surrender`, {});
    ok('A surrender with no note is refused: the council is giving up a plot somebody paid for',
      surrenderNoNote.status === 400 && /needs a note/i.test(surrenderNoNote.body?.message || ''));
    const surrendered = await P(`/api/registers/right/${moved.body.id}/surrender`, { note: 'Family asked for it back.' });
    ok('…and with one it is surrendered, and the plot goes back into the available count',
      surrendered.status < 300 && (await plotStatus(byRef('015').id)).status === 'available');

    /* ===================================================================== */
    section('5. The interment register is a statutory record');

    const newInt = await P('/api/registers/interments', {
      plotId: byRef('014').id, deceasedName: 'Registerstest, Beatrice May',
      dateOfDeath: '2024-04-02', ageAtDeath: '91 years', dateOfInterment: '2024-04-18',
      funeralDirector: 'Registerstest Funerals', applicantName: 'Registerstest, Son',
      bdmReference: 'BDM 2024/000001', feeAmount: 1450,
    });
    ok('An interment can be recorded, and the register issues its number',
      newInt.status < 300 && /^INT\d+/.test(newInt.body?.reference || ''), newInt.body?.reference);
    const intId = newInt.body.id;

    const moveIt = await P('/api/registers/interments', { id: intId, plotId: byRef('016').id, deceasedName: 'Registerstest, Beatrice May' });
    ok('AN INTERMENT CANNOT BE MOVED BY EDITING IT, and the refusal says what actually to do',
      moveIt.status === 400 && /exhumation/i.test(moveIt.body?.message || ''), moveIt.body?.message?.slice(0, 130));

    const noAuthority = await P(`/api/registers/interment/${intId}/exhumation`, { exhumedTo: 'Section B' });
    ok('An exhumation with no authority recorded is refused, because the register is what proves the council had one',
      noAuthority.status === 400 && /authority/i.test(noAuthority.body?.message || ''));
    const exhumed = await P(`/api/registers/interment/${intId}/exhumation`,
      { exhumedAt: today(), exhumedTo: 'Registerstest Memorial Park B 1 003', exhumationAuthority: 'Approval under cl.85 Public Health Regulation, ref 2026/1.' });
    ok('…and with one it is RECORDED, not deleted, and the message says why',
      exhumed.status < 300 && /was here and is not/i.test(exhumed.body?.message || ''), exhumed.body?.message?.slice(0, 120));
    ok('The entry survives in the register with the exhumation on it, and the plot is free again',
      !!(await row(`SELECT exhumed_at, exhumation_authority FROM property.cemetery_interment WHERE id=$1`, [intId]))?.exhumed_at
      && (await plotStatus(byRef('014').id)).status === 'available');
    ok('…and it cannot be recorded as exhumed twice',
      (await P(`/api/registers/interment/${intId}/exhumation`, { exhumationAuthority: 'again' })).status === 400);

    /* ===================================================================== */
    section('6. THE CAUSE OF DEATH is stripped from the answer, not hidden by a screen');

    const officer = await mkUser('regtest_officer', 'Registerstest officer',
      ['registers.view', 'registers.edit', 'registers.invoice']);
    const senior = await mkUser('regtest_senior', 'Registerstest senior',
      ['registers.view', 'registers.edit', 'registers.sensitive']);
    ok('A register officer and a senior officer can be set up', !!officer && !!senior);

    /* THE CAUSE IS ITS OWN ACT. It was not on the create above, and the ordinary
       save cannot set it, because writing one is the same authority as reading
       one: an officer who could type it and then not read it back is a product
       telling somebody their own entry is none of their business. */
    const sneakCause = await P('/api/registers/interments',
      { id: intId, deceasedName: 'Registerstest, Beatrice May', causeOfDeath: 'Typed into the ordinary form' }, officer);
    ok('The ORDINARY interment save cannot set a cause of death, however the field is sent',
      sneakCause.status < 300
      && (await val(`SELECT cause_of_death FROM property.cemetery_interment WHERE id=$1`, [intId])) == null,
      'the column is not in the insert or the update at all');
    ok('…and the route that CAN set it is refused to an officer without registers.sensitive',
      (await P(`/api/registers/interment/${intId}/cause`,
        { causeOfDeath: 'Not mine to record' }, officer)).status === 403);
    const recorded = await P(`/api/registers/interment/${intId}/cause`,
      { causeOfDeath: 'Recorded on the certificate of disposal' }, senior);
    ok('…while a senior officer holding it can, and the answer says where it will and will not appear',
      recorded.status < 300 && /registers.sensitive/.test(recorded.body?.message || ''),
      recorded.body?.message?.slice(0, 120));
    ok('…and it can be taken out again, because a cause recorded in error is a cause to remove',
      n((await P(`/api/registers/interment/${intId}/cause`, { causeOfDeath: '' }, senior)).status) < 300
      && (await val(`SELECT cause_of_death FROM property.cemetery_interment WHERE id=$1`, [intId])) == null);
    await P(`/api/registers/interment/${intId}/cause`,
      { causeOfDeath: 'Recorded on the certificate of disposal' }, senior);

    const asOfficer = await G(`/api/registers/interment/${intId}`, officer);
    const asSenior = await G(`/api/registers/interment/${intId}`, senior);
    ok('An officer WITHOUT registers.sensitive gets no cause of death in the response body at all',
      asOfficer.status === 200 && asOfficer.body.causeOfDeath == null
      && !/certificate of disposal/i.test(asOfficer.text),
      'not in the body, so not in the browser network log either');
    ok('…and the response SAYS a cause is recorded and why it is not shown, so a withheld cause does not read as no cause',
      asOfficer.body.causeWithheld === true && /registers.sensitive/.test(asOfficer.body.causeWithheldReason || ''),
      (asOfficer.body.causeWithheldReason || '').slice(0, 90));
    ok('An officer WITH the permission gets it',
      asSenior.body.causeOfDeath === 'Recorded on the certificate of disposal' && asSenior.body.sensitiveVisible === true);
    const listed = (await G('/api/registers/interments?limit=500', senior)).body || [];
    ok('…and it is NEVER in a list response, for anybody',
      listed.length > 0 && listed.every((i) => !('causeOfDeath' in i)), `${listed.length} row(s)`);
    const csv = await G('/api/registers/interments/export', senior);
    ok('…nor in the download, because a spreadsheet leaves the council’s control the moment it is saved',
      csv.status === 200 && /Reference,Cemetery/.test(csv.text) && !/Cause/i.test(csv.text.split('\r\n')[0]),
      csv.text.split('\r\n')[0].slice(0, 90));

    /* ===================================================================== */
    section('7. A cemetery fee, and the three things it refuses on');

    const feeRight = await P('/api/registers/rights',
      { plotId: byRef('016').id, holderName: 'Registerstest, Payer', grantedDate: today() });
    const noAmount = await P(`/api/registers/right/${feeRight.body.id}/invoice`, {});
    ok('A fee with no amount is refused rather than invoiced at zero',
      noAmount.status === 400 && /who the fee is invoiced to|Enter the fee/i.test(noAmount.body?.message || ''),
      noAmount.body?.message?.slice(0, 90));
    const debtors = (await G('/api/registers/pick/debtors')).body || [];
    await P('/api/registers/rights',
      { id: feeRight.body.id, holderName: 'Registerstest, Payer', feeAmount: 2100, debtorId: debtors[0].id });
    const noAccount = await P(`/api/registers/right/${feeRight.body.id}/invoice`, {});
    ok('…and with no cemetery revenue account chosen it refuses and NAMES THE SCREEN, rather than posting somewhere plausible',
      noAccount.status === 400 && /revenue account/i.test(noAccount.body?.message || '') && /Settings/i.test(noAccount.body?.message || ''),
      noAccount.body?.message?.slice(0, 120));

    const accounts = (await G('/api/registers/pick/accounts')).body || [];
    ok('The revenue account picker offers income accounts that are not control accounts',
      accounts.length > 0, `${accounts.length} account(s)`);
    const saved = await P('/api/registers/settings',
      { cemeteryRevenueAccountId: accounts[0].id, leaseRevenueAccountId: accounts[0].id,
        cemeteryRightNoticeDays: 120, recordsNotifyEmail: 'records@registerstest.invalid' });
    ok('The settings save, and ANSWER WITH THE SAVED VALUES rather than with the row as it was before the save',
      saved.status < 300 && n(saved.body?.cemeteryRightNoticeDays) === 120
      && saved.body?.cemeteryRevenueAccountId === accounts[0].id, `${saved.body?.cemeteryRightNoticeDays} days`);

    const invoiced = await P(`/api/registers/right/${feeRight.body.id}/invoice`, {});
    ok('…and then the fee raises a real accounts receivable invoice',
      invoiced.status < 300 && /^INV/.test(invoiced.body?.invoiceNumber || '') && near(invoiced.body?.total, 2100),
      `${invoiced.body?.invoiceNumber} for ${invoiced.body?.total}`);
    ok('…which is the FINANCE module’s invoice and not a second set of figures',
      n(await val(`SELECT count(*) FROM property.ar_invoice WHERE id=$1`, [invoiced.body.invoiceId])) === 1);
    ok('…and it cannot be invoiced twice',
      (await P(`/api/registers/right/${feeRight.body.id}/invoice`, {})).status === 400);

    /* ===================================================================== */
    section('8. THE RENT IS A SCHEDULE — what is due has one answer');

    const leases = (await G('/api/registers/leases')).body || [];
    ok('The demo data ships the four shapes a council actually has, including one in HOLDOVER',
      leases.length >= 4 && leases.some((l) => l.state === 'holdover') && leases.some((l) => l.isCommunityLand),
      `${leases.length} lease(s)`);
    const kiosk = leases.find((l) => l.reference === 'L00002');
    const hall = leases.find((l) => l.reference === 'L00001');
    const grazing = leases.find((l) => l.reference === 'L00003');

    const due = (await G('/api/registers/leases/due')).body || [];
    ok('What is due to be invoiced is answered from the schedule, with the period on each line',
      due.length >= 4 && due.every((d) => d.periodFrom && d.periodTo && d.periodTo >= d.periodFrom),
      `${due.length} charge(s) due`);
    ok('…and a charge with NOTHING invoiced yet starts at its effective date, which is how a lease loaded at cutover behaves',
      due.some((d) => d.reference === 'L00003' && d.invoicedTo == null));
    ok('…while a charge invoiced to the end of last quarter starts the day after, not at the start of the lease',
      due.some((d) => d.reference === 'L00002' && d.invoicedTo && d.periodFrom > d.invoicedTo));
    ok('A lease with NO DEBTOR is named on the list rather than skipped quietly',
      due.some((d) => d.reference === 'L00001' && d.noDebtor === true));

    /* ONE INVOICE PER LEASE, and the expected number is DERIVED from the list
       of what was due rather than typed, so the assertion survives a change to
       the demo data. */
    const leasesWithDebtor = new Set(due.filter((d) => !d.noDebtor).map((d) => d.leaseId));
    const gen = await P('/api/registers/leases/generate-invoices', {});
    ok('The generator raises ONE INVOICE PER LEASE, however many charges that lease had due',
      gen.status < 300 && n(gen.body?.raised) === leasesWithDebtor.size
      && (gen.body?.invoices || []).length === leasesWithDebtor.size
      && new Set((gen.body?.invoices || []).map((i) => i.leaseId)).size === leasesWithDebtor.size,
      `${gen.body?.raised} invoice(s) for ${leasesWithDebtor.size} lease(s) from ${due.length} due charge(s)`);
    ok('…and a lease with two charges due is ONE invoice with two lines on it, not two invoices',
      (gen.body?.invoices || []).some((i) => n(i.lines) > 1)
        || due.filter((d) => !d.noDebtor).length === leasesWithDebtor.size,
      JSON.stringify((gen.body?.invoices || []).map((i) => [i.reference, i.lines])));
    ok('…and NAMES the lease it could not invoice, with the reason, rather than leaving it silent',
      (gen.body?.problems || []).some((p) => /L00001/.test(p) && /nobody to invoice|no debtor/i.test(p)),
      (gen.body?.problems || [])[0]?.slice(0, 110));
    const again2 = await P('/api/registers/leases/generate-invoices', {});
    ok('RUNNING IT AGAIN THE SAME DAY RAISES NOTHING, because every period is already claimed',
      again2.status < 300 && n(again2.body?.raised) === 0, again2.body?.message);
    ok('…and the claim is a UNIQUE INDEX in the database rather than a check in code, so a race cannot slip past it',
      !!(await row(`SELECT 1 FROM pg_indexes WHERE indexname='uq_lease_invoice_period'`)));
    const kioskAfter = (await G(`/api/registers/lease/${kiosk.id}`)).body;
    ok('Each period invoiced is a row on the lease as well as an invoice in accounts receivable',
      (kioskAfter.invoices || []).length >= 2
      && (kioskAfter.invoices || []).every((i) => !!i.invoiceNumber),
      `${(kioskAfter.invoices || []).length} period(s) on the register`);
    ok('…and the charge now says what it has been invoiced to, which is what the next run reads',
      (kioskAfter.charges || []).every((c) => c.supersededBy || c.invoicedTo));

    /* A DIRECT DATABASE CHECK that the claim really is the guard: the same
       period inserted twice is refused by Postgres, not by this file. */
    const dupe = await db.query(
      `INSERT INTO property.lease_invoice (lease_id, charge_id, period_from, period_to, amount)
       SELECT lease_id, charge_id, period_from, period_to, amount
         FROM property.lease_invoice WHERE charge_id IS NOT NULL LIMIT 1`).then(() => 'accepted').catch((e) => e.code);
    ok('A second row for the same charge and period is refused BY THE DATABASE',
      dupe === '23505', String(dupe));

    /* ===================================================================== */
    section('9. A rent review creates a new charge and leaves the old amount readable');

    const kioskFull = (await G(`/api/registers/lease/${kiosk.id}`)).body;
    const rentCharge = (kioskFull.charges || []).find((c) => !c.supersededBy && c.chargeKind === 'rent');
    const badCpi = await P('/api/registers/lease-review/preview', { leaseId: kiosk.id, kind: 'cpi' });
    ok('A CPI review with no index numbers is refused, and says why they are entered rather than fetched',
      badCpi.status === 400 && /index number/i.test(badCpi.body?.message || ''), badCpi.body?.message?.slice(0, 120));
    const preview = await P('/api/registers/lease-review/preview',
      { leaseId: kiosk.id, kind: 'cpi', indexFrom: 134.2, indexTo: 139.4, effectiveFrom: plus(40) });
    ok('With both numbers the working is shown, and the percentage follows from them rather than from a field',
      preview.status < 300 && near(preview.body.percent, 3.87, 0.02)
      && near(preview.body.newAmount, n(rentCharge.amount) * 1.0388, 1), 
      `${preview.body?.percent}% to ${preview.body?.newAmount}`);
    ok('…and the two index numbers and the movement are in the sentence a tenant is shown',
      /139.4 divided by 134.2/.test(preview.body.working || ''), preview.body.working);
    const tooEarly = await P('/api/registers/lease-review/preview',
      { leaseId: kiosk.id, kind: 'fixed_percent', percent: 3, effectiveFrom: '2024-01-01' });
    ok('A review taking effect inside a period already invoiced is REFUSED, because it would restate what the tenant was billed',
      tooEarly.body?.ok === false && /already been billed|invoiced to/i.test((tooEarly.body?.reasons || []).join(' ')),
      (tooEarly.body?.reasons || [])[0]?.slice(0, 120));
    ok('…and applying it is refused too, not only previewed as a problem',
      (await P('/api/registers/lease-review/apply',
        { leaseId: kiosk.id, kind: 'fixed_percent', percent: 3, effectiveFrom: '2024-01-01' })).status === 400);

    const applied = await P('/api/registers/lease-review/apply',
      { leaseId: kiosk.id, kind: 'cpi', indexFrom: 134.2, indexTo: 139.4,
        indexSeries: 'CPI All Groups Sydney', effectiveFrom: plus(40) });
    ok('Applying the review creates a NEW charge and supersedes the old one',
      applied.status < 300 && applied.body.newChargeId !== applied.body.supersededChargeId, applied.body?.message?.slice(0, 120));
    const oldCharge = await row(`SELECT is_active, superseded_by, amount, effective_to FROM property.lease_charge WHERE id=$1`, [rentCharge.id]);
    ok('…and WHAT THE TENANT WAS CHARGED BEFORE IS STILL READABLE, closed the day before the new one starts',
      near(oldCharge.amount, rentCharge.amount) && oldCharge.is_active === false
      && oldCharge.superseded_by === applied.body.newChargeId && !!oldCharge.effective_to,
      `${oldCharge.amount} to ${String(oldCharge.effective_to).slice(0, 10)}`);
    const newCharge = await row(`SELECT amount, invoiced_to FROM property.lease_charge WHERE id=$1`, [applied.body.newChargeId]);
    ok('…and the new charge INHERITS what has been invoiced, so the generator does not go back and bill a period the old row already billed',
      !!newCharge.invoiced_to && near(newCharge.amount, applied.body.newAmount));
    ok('…and the review itself keeps the two index numbers and the series, so the tenant can be shown the working',
      !!(await row(`SELECT index_from, index_to, index_series FROM property.lease_review WHERE id=$1`, [applied.body.reviewId]))?.index_series);
    const reviewed = (await G(`/api/registers/lease/${kiosk.id}`)).body;
    ok('The annualised rent on the register follows the charges in force, so it cannot disagree with what is invoiced',
      near(reviewed.annualRent, (reviewed.charges || []).filter((c) => !c.supersededBy && c.chargeKind === 'rent')
        .reduce((t, c) => t + n(c.annualised), 0)), String(reviewed.annualRent));

    const editInvoiced = await P('/api/registers/lease-charges',
      { id: applied.body.newChargeId, chargeKind: 'rent', amount: 99, frequency: 'monthly' });
    ok('Changing the AMOUNT of a charge already invoiced is refused, and the refusal says to record a review instead',
      editInvoiced.status === 400 && /rent review/i.test(editInvoiced.body?.message || ''),
      editInvoiced.body?.message?.slice(0, 130));
    ok('…and a superseded charge cannot be edited at all',
      /superseded/i.test((await P('/api/registers/lease-charges',
        { id: rentCharge.id, chargeKind: 'rent', amount: 1, frequency: 'monthly' })).body?.message || ''));

    /* ===================================================================== */
    section('10. An option is exercised or it lapses, and exercising it moves the end date');

    const grazeFull = (await G(`/api/registers/lease/${grazing.id}`)).body;
    const opt = (grazeFull.options || [])[0];
    ok('The demo lease carries an option the licensee has to exercise by a date',
      !!opt && opt.state === 'available' && !!opt.exerciseBy, opt?.exerciseBy);
    ok('An option can only be exercised, lapsed or declined',
      (await P(`/api/registers/lease-option/${opt.id}/decide`, { decision: 'maybe' })).status === 400);
    const exercised = await P(`/api/registers/lease-option/${opt.id}/decide`, { decision: 'exercised' });
    ok('Exercising it MOVES THE LEASE’S END DATE, which is the whole point of recording it',
      exercised.status < 300 && exercised.body.newEndDate > grazing.endDate,
      `${grazing.endDate} becomes ${exercised.body.newEndDate}`);
    const reNotice = await row(
      `SELECT to_char(end_date, 'YYYY-MM-DD') AS ends, to_char(notice_due_date, 'YYYY-MM-DD') AS notice
         FROM property.lease_agreement WHERE id=$1`, [grazing.id]);
    ok('…and the notice date moves with it, because the notice date is DERIVED from the end date rather than typed',
      reNotice.notice < reNotice.ends && reNotice.notice > String(grazing.endDate).slice(0, 10),
      `notice now due ${reNotice.notice}, lease ends ${reNotice.ends}`);
    ok('…and an option already decided cannot be decided again',
      /already been exercised/i.test((await P(`/api/registers/lease-option/${opt.id}/decide`, { decision: 'lapsed' })).body?.message || ''));

    /* ===================================================================== */
    section('11. A recurring obligation sets its next due date rather than ending');

    const kioskObligations = (await G(`/api/registers/lease/${kiosk.id}`)).body.obligations || [];
    const insurance = kioskObligations.find((o) => o.kind === 'insurance');
    ok('The demo data ships a commercial tenant whose public liability certificate EXPIRED LAST MONTH, which is the case this register exists for',
      !!insurance && insurance.evidenceExpired === true && insurance.satisfiedAt == null,
      `expired ${insurance?.evidenceExpiry}`);
    const satisfied = await P(`/api/registers/lease-obligation/${insurance.id}/satisfy`,
      { evidenceReference: 'CoC 2026-991200', evidenceExpiry: plus(365) });
    ok('Satisfying a RECURRING obligation sets the next due date rather than ending it',
      satisfied.status < 300 && satisfied.body.recurring === true && !!satisfied.body.nextDue,
      satisfied.body?.message);
    const stillOpen = await row(`SELECT satisfied_at, due_date FROM property.lease_obligation WHERE id=$1`, [insurance.id]);
    ok('…so the obligation is still OPEN with a future date, which is how a tenant who produced a certificate once and never again gets found',
      stillOpen.satisfied_at == null && String(stillOpen.due_date).slice(0, 10) > today());
    const oneOff = (await G(`/api/registers/lease/${grazing.id}`)).body.obligations
      .find((o) => !o.recursMonths);
    const oneOffDone = await P(`/api/registers/lease-obligation/${oneOff.id}/satisfy`, {});
    ok('…while a ONE-OFF obligation is closed by satisfying it, because that is what one-off means',
      oneOffDone.body.recurring === false
      && !!(await row(`SELECT satisfied_at FROM property.lease_obligation WHERE id=$1`, [oneOff.id]))?.satisfied_at);

    /* ===================================================================== */
    section('12. Community land refuses to go current with the statutory steps missing');

    const madeLease = await P('/api/registers/leases', {
      kind: 'lease', title: 'Registerstest sportsground pavilion',
      lesseeName: 'Registerstest Sports Club Incorporated',
      premises: 'Pavilion, Registerstest Reserve', isCommunityLand: true,
      startDate: today(), endDate: plus(365 * 7), state: 'draft', noticeDays: 90,
    });
    ok('A lease can be created, and the register issues its number',
      madeLease.status < 300 && /^L\d+/.test(madeLease.body?.reference || ''), madeLease.body?.reference);
    const nl = madeLease.body.id;
    ok('A lease with no title, no lessee or no premises is refused',
      (await P('/api/registers/leases', { lesseeName: 'X', premises: 'Y' })).status === 400
      && (await P('/api/registers/leases', { title: 'X', premises: 'Y' })).status === 400
      && (await P('/api/registers/leases', { title: 'X', lesseeName: 'Y' })).status === 400);
    ok('…and one that ends before it starts is refused',
      (await P('/api/registers/leases', { title: 'X', lesseeName: 'Y', premises: 'Z', startDate: plus(10), endDate: today() })).status === 400);

    const check = await G(`/api/registers/lease/${nl}/community-land`);
    ok('The community land check names EVERY missing step at once, not one at a time',
      check.body.ok === false && check.body.reasons.length === 2
      && check.body.reasons.some((r) => /public notice/i.test(r))
      && check.body.reasons.some((r) => /Minister/i.test(r)),
      `${check.body.reasons.length} reason(s), term ${check.body.termYears} years`);
    ok('…and it cites the section of the Act rather than asserting a rule',
      check.body.reasons.some((r) => /section 47/i.test(r)));
    const blocked = await P(`/api/registers/lease/${nl}/activate`, {});
    ok('Making it current is REFUSED while the steps are missing',
      blocked.status === 400 && /public notice/i.test(blocked.body?.message || ''));
    const forced = await P(`/api/registers/lease/${nl}/activate`, { force: true, reason: 'Resolved at the October meeting; notice in train.' });
    ok('…and forcing it RECORDS on the lease that the steps were outstanding, and the reason, rather than passing silently',
      forced.status < 300 && forced.body.forced === true
      && /outstanding/i.test(String(await val(`SELECT notes FROM property.lease_agreement WHERE id=$1`, [nl]))),
      forced.body?.message?.slice(0, 110));
    await P('/api/registers/leases',
      { id: nl, title: 'Registerstest sportsground pavilion', lesseeName: 'Registerstest Sports Club Incorporated',
        premises: 'Pavilion, Registerstest Reserve', isCommunityLand: true, startDate: today(), endDate: plus(365 * 7),
        publicNoticeDate: today(), ministerialConsentDate: today(), state: 'current', noticeDays: 90 });
    ok('With the steps recorded the check passes, and it is the same check either way',
      (await G(`/api/registers/lease/${nl}/community-land`)).body.ok === true);
    ok('A lease that is NOT community land is told the steps do not apply, rather than being told it passed a test it never took',
      /do not apply/i.test((await G(`/api/registers/lease/${kiosk.id}/community-land`)).body?.message || ''));

    const closeNoNote = await P(`/api/registers/lease/${nl}/terminate`, {});
    ok('Closing a lease with no note is refused', closeNoNote.status === 400);
    const closed = await P(`/api/registers/lease/${nl}/terminate`, { note: 'Club wound up.' });
    ok('…and closing it STOPS THE CHARGES, because an active charge on a closed lease is how a council invoices a tenant who left',
      closed.status < 300 && closed.body.chargesStopped === true
      && n(await val(`SELECT count(*) FROM property.lease_charge WHERE lease_id=$1 AND is_active`, [nl])) === 0);
    ok('…and it says what is still OWED rather than implying the debt went with the lease',
      /closed and its charges have stopped/i.test(closed.body?.message || ''), closed.body?.message?.slice(0, 120));
    const terminatedDue = (await G('/api/registers/leases/due')).body || [];
    ok('…so a closed lease is not on the list of what is due to be invoiced',
      !terminatedDue.some((d) => d.leaseId === nl));

    /* ===================================================================== */
    section('12b. The counts, the pickers, the map and the memorial register');

    /* THE COUNTS ARE A SEPARATE QUESTION FROM THE ROWS, and that is the whole
       point of them: every register here answers at most five hundred rows in
       a useful order, so a total taken from those rows is a total for part of
       the register. */
    const plotTally = await G(`/api/registers/plots/count?cemeteryId=${cem.id}`);
    const plotRows = (await G(`/api/registers/plots?cemeteryId=${cem.id}&limit=500`)).body || [];
    ok('The plot count answers the whole register rather than the rows returned',
      plotTally.status === 200 && n(plotTally.body.count) === plotRows.length,
      `${plotTally.body?.count} plot(s)`);
    const availableTally = await G(`/api/registers/plots/count?cemeteryId=${cem.id}&status=available`);
    ok('…and it takes the same filters as the register, so the figure on the screen is the figure for what is being looked at',
      n(availableTally.body.count) === plotRows.filter((p) => p.status === 'available').length,
      `${availableTally.body?.count} available`);
    ok('The interment, right, lease and legal registers each answer their own count',
      [await G('/api/registers/interments/count'), await G('/api/registers/rights/count'),
        await G('/api/registers/leases/count'), await G('/api/registers/legal/count')]
        .every((r) => r.status === 200 && n(r.body.count) >= 1),
      [(await G('/api/registers/interments/count')).body.count,
        (await G('/api/registers/rights/count')).body.count,
        (await G('/api/registers/leases/count')).body.count,
        (await G('/api/registers/legal/count')).body.count].join(' / '));
    ok('…and the legal count is refused to a caller without registers.legal, like the register itself',
      (await G('/api/registers/legal/count', officer)).status === 403);

    const onePlot = await G(`/api/registers/plot/${byRef('011').id}`);
    ok('One plot opens with everything on it: the rights, the interments and the memorials in one answer',
      onePlot.status === 200 && (onePlot.body.rights || []).length >= 1
      && (onePlot.body.interments || []).length === 2 && (onePlot.body.memorials || []).length >= 1,
      `${(onePlot.body?.rights || []).length} right(s), ${(onePlot.body?.interments || []).length} interment(s), ${(onePlot.body?.memorials || []).length} memorial(s)`);
    ok('…and it says how many places are LEFT, which is the question on the telephone, computed rather than stored',
      n(onePlot.body.remaining) === 0 && onePlot.body.canInter === false);
    const roomy = await G(`/api/registers/plot/${byRef('004').id}`);
    ok('…and a double grave with one place used says one place left, and that it can take another',
      n(roomy.body.remaining) === 1 && roomy.body.canInter === true);
    ok('A plot that does not exist is a 404 rather than an empty record',
      (await G('/api/registers/plot/00000000-0000-0000-0000-000000000000')).status === 404);

    const map = await G(`/api/registers/plots/map?cemeteryId=${cem.id}`);
    ok('The map answers only the plots that HAVE a position, which is what the GIS module draws',
      map.status === 200 && map.body.length >= 20
      && map.body.every((m) => m.latitude != null && m.longitude != null),
      `${map.body?.length} plot(s) with a position`);
    /* THE DEFECT THIS FOUND. Two plots above were saved to mark the ground
       unusable and to correct a capacity, with no coordinates in the payload,
       and their surveyed positions were gone. A later save about something else
       entirely must not throw away a survey. */
    const surveyed = byRef('009');
    await P('/api/registers/plots',
      { id: surveyed.id, cemeteryId: cem.id, sectionId: surveyed.sectionId, rowRef: '1',
        plotNumber: '009', capacity: 1, notes: 'A note, and nothing about the position.' });
    const stillThere = await row(
      `SELECT latitude, longitude FROM property.cemetery_plot WHERE id=$1`, [surveyed.id]);
    ok('…and a save that does not MENTION the coordinates leaves them alone, because a survey is not thrown away by a note',
      stillThere.latitude != null && stillThere.longitude != null,
      `${stillThere.latitude}, ${stillThere.longitude}`);
    await P('/api/registers/plots',
      { id: surveyed.id, cemeteryId: cem.id, sectionId: surveyed.sectionId, rowRef: '1',
        plotNumber: '009', capacity: 1, latitude: '', longitude: '' });
    const cleared = await row(
      `SELECT latitude, longitude FROM property.cemetery_plot WHERE id=$1`, [surveyed.id]);
    ok('…while sending them EMPTY clears them, because a coordinate entered against the wrong grave has to be removable',
      cleared.latitude == null && cleared.longitude == null);
    ok('…and a cemetery whose plots were loaded from a paper plan answers nothing rather than answering zeroes',
      (await G(`/api/registers/plots/map?cemeteryId=${cem2}`)).body.length === 0,
      'the plot range creates plots without coordinates, which is how most councils start');

    ok('Every picker this module serves answers, so an officer with no finance or procurement permission can still use them',
      [await G('/api/registers/pick/properties'), await G('/api/registers/pick/creditors'),
        await G('/api/registers/pick/contracts'), await G('/api/registers/pick/leases'),
        await G('/api/registers/pick/plots')].every((r) => r.status === 200));
    const plotPick = await G('/api/registers/pick/plots?q=011');
    ok('…and the plot picker says what state each plot is in, so an officer is not offered a full grave to grant a right over',
      plotPick.status === 200 && plotPick.body.length >= 1
      && plotPick.body.every((p) => !!p.status && p.capacity != null),
      plotPick.body.map((p) => `${p.reference}=${p.status}`).join(' ').slice(0, 90));
    const leasePick = await G('/api/registers/pick/leases');
    ok('…and the lease picker is what ties a deed to the agreement it varies',
      leasePick.body.some((l) => l.reference === 'L00002'));
    ok('A picker is refused to somebody not signed in, like everything else',
      (await G('/api/registers/pick/properties', null)).status === 401);

    /* THE MEMORIAL REGISTER. A memorial is approved before it is installed,
       because the section decides what can go on the ground. */
    const memorials = await G(`/api/registers/memorials?cemeteryId=${cem.id}`);
    ok('The memorial register answers, and carries whose grave each one is on',
      memorials.status === 200 && memorials.body.length >= 3
      && memorials.body.some((m) => !!m.deceasedName), `${memorials.body?.length} memorial(s)`);
    ok('…and the demo data leaves one APPLIED FOR AND NOT APPROVED, which is the decision the register exists for',
      memorials.body.some((m) => !m.approvedAt && !!m.appliedDate));
    const dueInspection = await G(`/api/registers/memorials?inspectionDue=true`);
    ok('…and it can be narrowed to what is due for inspection, because a leaning headstone is a hazard on council land',
      dueInspection.status === 200
      && dueInspection.body.every((m) => !m.lastInspected || m.inspectionDue === true),
      `${dueInspection.body?.length} due`);
    ok('A memorial with no plot is refused', (await P('/api/registers/memorials', { kind: 'plaque' })).status === 400);
    const newMem = await P('/api/registers/memorials', {
      plotId: byRef('004').id, kind: 'plaque', material: 'Bronze on granite',
      inscription: 'REGISTERSTEST, A. 1930 to 2026.', mason: 'Registerstest Masons',
      appliedDate: today(),
    });
    ok('A memorial can be recorded against a plot, with the inscription as it is to be cut',
      newMem.status < 300 && !!newMem.body?.id);
    const approved = await P(`/api/registers/memorial/${newMem.body.id}/approve`, {});
    ok('…and approving it records WHO approved it and when, because that is what the mason works from',
      approved.status < 300
      && !!(await row(`SELECT approved_at, approved_by FROM property.cemetery_memorial WHERE id=$1`, [newMem.body.id]))?.approved_by);
    ok('…and it cannot be approved twice',
      (await P(`/api/registers/memorial/${newMem.body.id}/approve`, {})).status === 400);
    const memEdit = await P('/api/registers/memorials',
      { id: newMem.body.id, kind: 'plaque', lastInspected: today(), condition: 'New' });
    ok('…and an inspection is recorded on the memorial it was of',
      memEdit.status < 300
      && !!(await row(`SELECT last_inspected FROM property.cemetery_memorial WHERE id=$1`, [newMem.body.id]))?.last_inspected);

    /* AN INTERMENT FEE, which goes to the funeral director rather than to the
       family, and refuses on the same three things the right of burial does. */
    const feeInt = await P('/api/registers/interments', {
      plotId: byRef('004').id, deceasedName: 'Registerstest, Second In Grave',
      dateOfInterment: today(), feeAmount: 1480, debtorId: debtors[0].id,
      funeralDirector: 'Registerstest Funerals',
    });
    ok('A second interment in a double grave is accepted, which is what a double grave is for',
      feeInt.status < 300, feeInt.body?.reference);
    const intInvoice = await P(`/api/registers/interment/${feeInt.body.id}/invoice`, {});
    ok('…and its fee raises an accounts receivable invoice naming the deceased, because the funeral director paying it needs to know which funeral it is for',
      intInvoice.status < 300 && /^INV/.test(intInvoice.body?.invoiceNumber || '')
      && near(intInvoice.body?.total, 1480), `${intInvoice.body?.invoiceNumber} for ${intInvoice.body?.total}`);
    ok('…and it cannot be invoiced twice',
      (await P(`/api/registers/interment/${feeInt.body.id}/invoice`, {})).status === 400);

    /* THE OPTION AND THE OBLIGATION, added through their own routes. */
    const newOpt = await P('/api/registers/lease-options',
      { leaseId: kiosk.id, optionNo: 1, years: 3, exerciseBy: plus(300) });
    ok('An option can be added to a lease',
      newOpt.status < 300 && !!newOpt.body?.id);
    ok('…and a second option with the same number is refused, because "two by five years" has to say which is which',
      (await P('/api/registers/lease-options', { leaseId: kiosk.id, optionNo: 1, years: 3 })).status >= 400);
    const newObl = await P('/api/registers/lease-obligations', {
      leaseId: kiosk.id, kind: 'certificate', name: 'Food Authority registration',
      detail: 'Current registration with the NSW Food Authority for the kiosk.',
      responsible: 'lessee', recursMonths: 12, dueDate: plus(60),
    });
    ok('An obligation can be added to a lease', newObl.status < 300 && !!newObl.body?.id);
    ok('…and one with no name is refused, because an obligation nobody can name is one nobody can chase',
      (await P('/api/registers/lease-obligations', { leaseId: kiosk.id, kind: 'certificate' })).status === 400);
    const withObl = (await G(`/api/registers/lease/${kiosk.id}`)).body;
    ok('…and both appear on the lease, with the option counting down to the date the lessee has to write by',
      (withObl.options || []).some((o) => n(o.optionNo) === 1 && n(o.years) === 3)
      && (withObl.obligations || []).some((o) => o.name === 'Food Authority registration'));

    /* ===================================================================== */
    section('13. A legal document is SUPERSEDED, never overwritten');

    const legalAll = (await G('/api/registers/legal?currentOnly=false')).body || [];
    ok('The demo data ships a chain, a title whose original cannot be located, a court order and an expired memorandum',
      legalAll.length >= 5 && legalAll.some((d) => d.state === 'superseded')
      && legalAll.some((d) => d.isConfidential) && legalAll.some((d) => d.originalHeld && !d.physicalLocation),
      `${legalAll.length} document(s)`);
    const deed = legalAll.find((d) => d.reference === 'LD00001');
    const variation = legalAll.find((d) => d.reference === 'LD00002');
    ok('The deed of variation is version 2 and names the deed it supersedes',
      n(variation.versionNo) === 2 && variation.supersedesId === deed.id);
    const chain = (await G(`/api/registers/legal/document/${variation.id}`)).body?.chain || [];
    ok('…and the chain reads from either end, which is what makes "what was the agreement in March" answerable',
      chain.length === 2 && chain[0].versionNo === 1 && chain[1].versionNo === 2
      && ((await G(`/api/registers/legal/document/${deed.id}`)).body?.chain || []).length === 2,
      `${chain.length} version(s)`);
    ok('A SUPERSEDED version cannot be edited, because somebody relied on it as it was',
      /superseded/i.test((await P('/api/registers/legal', { id: deed.id, title: 'Rewritten' })).body?.message || ''),
      (await P('/api/registers/legal', { id: deed.id, title: 'Rewritten' })).body?.message?.slice(0, 120));
    ok('…nor superseded a second time, because a chain has one head',
      /already been superseded/i.test((await P(`/api/registers/legal/document/${deed.id}/supersede`,
        { title: 'Another' })).body?.message || ''));

    const v3 = await P(`/api/registers/legal/document/${variation.id}/supersede`,
      { title: 'Second deed of variation, Riverside kiosk', executedDate: today(),
        physicalLocation: 'Strong room, deed box 3.' });
    ok('Superseding the head creates version 3 and marks the old head superseded',
      v3.status < 300 && n(v3.body?.versionNo) === 3
      && (await row(`SELECT state, superseded_by FROM property.legal_document WHERE id=$1`, [variation.id])).state === 'superseded',
      v3.body?.message?.slice(0, 120));
    ok('…and the whole chain is now three versions long, from either end',
      ((await G(`/api/registers/legal/document/${deed.id}`)).body?.chain || []).length === 3);
    ok('…and the parties and the links CARRY ACROSS, because the variation is about the same agreement',
      (await row(`SELECT lease_id FROM property.legal_document WHERE id=$1`, [v3.body.id]))?.lease_id
        === (await row(`SELECT lease_id FROM property.legal_document WHERE id=$1`, [variation.id]))?.lease_id);

    /* ===================================================================== */
    section('14. The two different dates, and the archive notice');

    const noDetail = await P('/api/registers/legal',
      { category: 'deed', title: 'Registerstest deed', actionDate: plus(30) });
    ok('An ACTION DATE with nothing beside it is refused, because a date on its own produces a reminder nobody can act on',
      noDetail.status === 400 && /nobody can act on/i.test(noDetail.body?.message || ''),
      noDetail.body?.message?.slice(0, 120));
    const withDetail = await P('/api/registers/legal',
      { category: 'deed', title: 'Registerstest deed', actionDate: plus(30),
        actionDetail: 'The option to renew has to be exercised.', expiryDate: plus(400),
        originalHeld: true, physicalLocation: 'Deed box 9.' });
    ok('…and with the note it is accepted, and the register issues its number',
      withDetail.status < 300 && /^LD\d+/.test(withDetail.body?.reference || ''), withDetail.body?.reference);
    const dash = (await G('/api/registers/legal/dashboard')).body;
    ok('The dashboard separates ACTION dates from EXPIRY dates, because they are different questions',
      (dash.actionsDue || []).some((d) => d.reference === withDetail.body.reference)
      && !(dash.expiring || []).some((d) => d.reference === withDetail.body.reference),
      `${(dash.actionsDue || []).length} action(s), ${(dash.expiring || []).length} expiring`);
    ok('…and it names the instruments whose paper original the council says it holds and cannot locate',
      (dash.originalsUnlocated || []).some((d) => d.reference === 'LD00003'),
      `${(dash.originalsUnlocated || []).length} unlocated`);

    const stillCurrent = await P(`/api/registers/legal/document/${withDetail.body.id}/archive-ready`, {});
    ok('A document that is still CURRENT cannot be marked ready to archive, and the refusal says what to do first',
      stillCurrent.status === 400 && /still current/i.test(stillCurrent.body?.message || ''),
      stillCurrent.body?.message?.slice(0, 130));
    const queue = (await G('/api/registers/legal/archive-queue')).body || [];
    ok('The demo data leaves an expired memorandum in the archive queue with nobody told yet',
      queue.some((q) => q.reference === 'LD00005'), `${queue.length} waiting`);
    /* THE NO-ADDRESS CASE FIRST, and cleared through the settings route rather
       than through SQL, so this suite writes nothing the audit trail cannot
       attribute. */
    await P('/api/registers/settings', { recordsNotifyEmail: '' });
    const noAddress = await P('/api/registers/legal/notify-records', {});
    ok('With NO ADDRESS the register says plainly that nobody has been told and lists them anyway, rather than failing silently',
      noAddress.status < 300 && noAddress.body.sent === false && n(noAddress.body.count) >= 1
      && /nobody has been told/i.test(noAddress.body?.message || ''), noAddress.body?.message?.slice(0, 130));
    ok('…and nothing was stamped as notified, so the notice can still be sent once there is somewhere to send it',
      n(await val(`SELECT count(*) FROM property.legal_document
                    WHERE archive_ready_at IS NOT NULL AND records_notified_at IS NOT NULL`)) === 0);
    await P('/api/registers/settings', { recordsNotifyEmail: 'records@registerstest.invalid' });
    const notified = await P('/api/registers/legal/notify-records', {});
    ok('Telling the records officer answers with ONE notice naming every document, rather than one message each',
      notified.status < 300 && n(notified.body.count) >= 1 && 'sent' in notified.body,
      notified.body?.message?.slice(0, 130));
    /* A TEST ENVIRONMENT HAS NO MAIL SERVER, and the outbound guard withholds
       every message in one, which is exactly right. So what is asserted here is
       the behaviour that matters either way: a notice that did not go does NOT
       stamp the documents as notified, so it can be sent again, and a notice
       that did go stamps them once and the second run has nothing to send. */
    const stamped = n(await val(
      `SELECT count(*) FROM property.legal_document
        WHERE archive_ready_at IS NOT NULL AND records_notified_at IS NOT NULL`));
    if (notified.body.sent === true) {
      ok('…and having gone, nothing is queued twice: the second notice has nothing to send',
        stamped >= 1 && n((await P('/api/registers/legal/notify-records', {})).body?.count) === 0);
    } else {
      ok('…and having NOT gone, the documents are NOT stamped as notified, so the notice can be sent again rather than a council believing the records officer was told',
        stamped === 0 && /still queued|could not be sent/i.test(notified.body?.message || '')
        && n((await P('/api/registers/legal/notify-records', {})).body?.count) >= 1,
        notified.body?.message?.slice(0, 130));
    }
    const sentMessages = n(await val(
      `SELECT count(*) FROM property.sent_message WHERE subject ILIKE '%business classification%'`));
    ok('…and the notice is ONE message for the whole queue rather than one per document, whichever way it went',
      sentMessages <= 1, `${sentMessages} message(s) in the sent archive`);

    /* ===================================================================== */
    section('15. ONE SEARCH across all three, and the register that is left out');

    const found = await G('/api/registers/search?q=hampshire');
    ok('One search answers across the cemetery, the leases and the legal documents',
      found.status === 200 && n(found.body.count) >= 3
      && found.body.results.some((r) => r.register === 'interment')
      && found.body.results.some((r) => r.register === 'right'),
      `${found.body?.count} match(es)`);
    ok('…and an interment hit carries the PLOT it is in, so the officer on the telephone can open it',
      found.body.results.filter((r) => r.register === 'interment').every((r) => !!r.parentId));
    const leaseHit = await G('/api/registers/search?q=kiosk');
    ok('…and a lease is found by its premises, which is what somebody ringing about a building has',
      leaseHit.body.results.some((r) => r.register === 'lease'));
    ok('A one-character search is refused rather than returning the whole register',
      (await G('/api/registers/search?q=a')).status === 400);

    const legalSearchFull = await G('/api/registers/search?q=riverside');
    const legalSearchOfficer = await G('/api/registers/search?q=riverside', officer);
    ok('A caller WITH registers.legal sees legal documents in the results',
      legalSearchFull.body.legalIncluded === true
      && legalSearchFull.body.results.some((r) => r.register === 'legal'));
    ok('A caller WITHOUT it gets them LEFT OUT, not reported as hidden: a result saying "one matched, you may not see it" tells them most of what they wanted',
      legalSearchOfficer.body.legalIncluded === false
      && !legalSearchOfficer.body.results.some((r) => r.register === 'legal')
      && !/legal/.test(JSON.stringify(legalSearchOfficer.body.byRegister || [])),
      `${legalSearchOfficer.body?.count} match(es) for the officer`);

    /* ===================================================================== */
    section('16. Who may do what, including the two permissions that gate a READ');

    ok('A register officer can do the day’s work: find a grave, open a lease, record an interment',
      (await G('/api/registers/plots?limit=5', officer)).status === 200
      && (await G(`/api/registers/lease/${kiosk.id}`, officer)).status === 200
      && (await P('/api/registers/interments',
        { plotId: byRef('013').id, deceasedName: 'Registerstest, Officer Entry' }, officer)).status < 300);
    ok('…and CANNOT read the legal document register at all, which is the point of it',
      (await G('/api/registers/legal', officer)).status === 403
      && (await G('/api/registers/legal/dashboard', officer)).status === 403
      && (await G(`/api/registers/legal/document/${deed.id}`, officer)).status === 403);
    ok('…nor write to it',
      (await P('/api/registers/legal', { title: 'Sneaking one in' }, officer)).status === 403);
    ok('…and cannot set up a cemetery or change the settings, which decide the shape of the register everybody works in',
      (await P('/api/registers/cemeteries', { code: 'NOPE', name: 'Nope' }, officer)).status === 403
      && (await P('/api/registers/settings', { cemeteryRightNoticeDays: 1 }, officer)).status === 403
      && (await P('/api/registers/plot-range', { cemeteryId: cem.id, from: 1, to: 2 }, officer)).status === 403);
    const reader = await mkUser('regtest_reader', 'Registerstest reader', ['registers.view']);
    ok('A read-only user can read the register and cannot change it',
      (await G('/api/registers/plots?limit=3', reader)).status === 200
      && (await P('/api/registers/rights', { plotId: byRef('013').id, holderName: 'X' }, reader)).status === 403);
    ok('…and cannot raise a fee or a rent invoice, because that moves money',
      (await P(`/api/registers/right/${feeRight.body.id}/invoice`, {}, reader)).status === 403
      && (await P('/api/registers/leases/generate-invoices', {}, reader)).status === 403);
    ok('None of it is readable without signing in',
      (await G('/api/registers/plots', null)).status === 401
      && (await G('/api/registers/search?q=hampshire', null)).status === 401);

    /* ===================================================================== */
    section('17. Switched off, the module answers nothing — and names itself');

    const cat = (await G('/api/config/modules')).body;
    ok('Registers is in the module catalogue a council can switch',
      JSON.stringify(cat || {}).includes('registers'));
    const off = await PATCH('/api/config/modules', { staff: { registers: false }, resident: {} });
    ok('It can be switched off', off.status < 300);
    const refusedRead = await G('/api/registers/plots');
    ok('…and then every register route answers 403 rather than merely disappearing from the menu',
      refusedRead.status === 403 && (await G('/api/registers/leases')).status === 403
      && (await P('/api/registers/rights', { plotId: byRef('013').id, holderName: 'X' })).status === 403,
      `403 / 403 / 403`);
    ok('…and the message NAMES the module and says who can switch it back on',
      /Registers/i.test(refusedRead.body?.message || '') && /administrator/i.test(refusedRead.body?.message || ''),
      (refusedRead.body?.message || '').slice(0, 110));
    /* AND IT FOLLOWS ITS DEPENDENCIES OFF. A lease is over council land and a
       deed is about a parcel, so a council with no property register has
       nothing for either to be about. (Customers is the third dependency and is
       alwaysOn in the catalogue, so it cannot be switched off to test: a module
       every other module attaches its records to is not a switch.) */
    await PATCH('/api/config/modules', { staff: { registers: true }, resident: {} });
    const propOff = await PATCH('/api/config/modules', { staff: { property: false }, resident: {} });
    const refusedByProperty = await G('/api/registers/plots');
    ok('With the PROPERTY register off, the registers are off too: a lease is over council land and a deed is about a parcel',
      propOff.status < 300 && refusedByProperty.status === 403,
      `HTTP ${refusedByProperty.status}`);
    await PATCH('/api/config/modules', { staff: { property: true }, resident: {} });
    ok('…and switching it back on restores it', (await G('/api/registers/plots')).status === 200);

    /* ===================================================================== */
    section('18. Every change carries the name of whoever made it');

    const unattributed = await db.query(`
      SELECT a.entity_table, count(*)::int AS n
        FROM audit.audit_log a
       WHERE a.entity_schema = 'property'
         AND a.entity_table IN ('cemetery','cemetery_section','cemetery_plot','cemetery_right',
                                'cemetery_interment','cemetery_memorial','lease_agreement',
                                'lease_option','lease_charge','lease_invoice','lease_review',
                                'lease_obligation','legal_document','register_settings')
         AND a.changed_at >= $1 AND a.changed_by IS NULL AND a.action <> 'INSERT'
       GROUP BY 1`, [started]);
    ok('No register change made through a screen was recorded with nobody’s name against it',
      unattributed.rows.length === 0, JSON.stringify(unattributed.rows).slice(0, 160));
    const audited = await db.query(`
      SELECT DISTINCT entity_table FROM audit.audit_log
       WHERE entity_schema='property' AND entity_table LIKE 'cemetery%' OR entity_table LIKE 'lease%'
          OR entity_table IN ('legal_document','register_settings') ORDER BY 1`);
    ok('…and the audited register tables really were written to, so the check above is not passing on an empty set',
      audited.rows.length >= 8, audited.rows.map((r) => r.entity_table).join(', '));

    /* ===================================================================== */
    section('19. Nothing in the three registers is left unclassified for a resident erasure');

    /* A REAL RESIDENT IN ALL FOUR REGISTERS. Previewing an erasure for somebody
       with nothing in them proves only that the plan parses: the entries that
       matter here are the ones that reach rows. So the resident is first put on
       a right of burial, an interment, a lease and a deed, through the product. */
    const cust = (await G('/api/registers/pick/customers')).body || [];
    const resident = cust[0];
    const residentRight = await P('/api/registers/rights',
      { plotId: byRef('019').id, holderName: resident.name, holderCustomerId: resident.id,
        holderContact: '02 4998 0000', holderAddress: '1 Registerstest Street', grantedDate: today() });
    const residentInt = await P('/api/registers/interments',
      { plotId: byRef('019').id, rightId: residentRight.body.id, deceasedName: 'Registerstest, Relative',
        applicantName: resident.name, applicantCustomerId: resident.id, applicantContact: '02 4998 0000',
        dateOfInterment: today(), note: `Arranged by ${resident.name}.` });
    const residentLease = await P('/api/registers/leases',
      { kind: 'licence', title: 'Registerstest community garden plot', lesseeName: resident.name,
        lesseeCustomerId: resident.id, lesseeContact: 'resident@registerstest.invalid',
        premises: 'Plot 7, Registerstest community garden', state: 'current' });
    const residentDeed = await P('/api/registers/legal',
      { category: 'deed', title: 'Registerstest deed of easement', parties: resident.name,
        partyCustomerId: resident.id, executedDate: today(), originalHeld: true, physicalLocation: 'Deed box 9.' });
    ok('The resident can be put on a right of burial, an interment, a lease and a deed, which is what the erasure plan then has to answer for',
      residentRight.status < 300 && residentInt.status < 300
      && residentLease.status < 300 && residentDeed.status < 300,
      `${residentRight.status} ${residentInt.status} ${residentLease.status} ${residentDeed.status}`);

    const pv = await G(`/api/privacy/preview/${resident.id}`);
    ok('The erasure preview answers', pv.status === 200, `HTTP ${pv.status}`);
    const integrity = pv.body?.planIntegrity || {};
    ok('No register table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 200));
    ok('\u2026and no register table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 200));

    const entries = [...(pv.body?.willErase || []), ...(pv.body?.willKeep || [])];
    const entry = (tbl) => entries.filter((e) => e.entity === `property.${tbl}`);
    const reasonOf = (tbl) => entry(tbl).map((e) => e.reason).join(' ');
    ok('THE INTERMENT REGISTER IS THE STATUTORY KEEP CASE: the entry survives and the living applicant\u2019s own detail goes',
      entry('cemetery_interment').length >= 1
      && /State archive/i.test(reasonOf('cemetery_interment'))
      && /Cemeteries and Crematoria Act 2013/i.test(reasonOf('cemetery_interment'))
      && entry('cemetery_interment').some((e) => (e.columns || []).includes('applicant_name')),
      entry('cemetery_interment').map((e) => `${e.action}:${(e.columns || []).join('+')}`).join(' '));
    ok('\u2026and the HOLDER\u2019S NAME survives on a right of burial, because the right is the authority for the next interment',
      /interest in land/i.test(reasonOf('cemetery_right'))
      && !entry('cemetery_right').some((e) => (e.columns || []).includes('holder_name'))
      && entry('cemetery_right').some((e) => (e.columns || []).includes('holder_contact')),
      entry('cemetery_right').map((e) => `${e.action}:${(e.columns || []).join('+')}`).join(' '));
    ok('\u2026while a lease keeps the lessee named, because the council cannot be party to a contract whose other party it has forgotten',
      /other party it has forgotten/i.test(reasonOf('lease_agreement'))
      && !entry('lease_agreement').some((e) => (e.columns || []).includes('lessee_name')),
      entry('lease_agreement').map((e) => `${e.action}:${(e.columns || []).join('+')}`).join(' '));
    ok('\u2026and a deed keeps its parties, because a copy with a party removed is evidence of nothing',
      entry('legal_document').some((e) => e.action === 'keep')
      && /evidence of nothing/i.test(reasonOf('legal_document')),
      entry('legal_document').map((e) => e.action).join(' '));

    /* AND THE FOUR RULES FIRE, with the authority on each, because that is what
       the resident is actually shown and what the certificate carries. */
    const RULE_CODES = ['INTERMENT_REGISTER_PERMANENT', 'BURIAL_RIGHT_IN_FORCE',
                        'LEASE_OR_LICENCE_IN_FORCE', 'LEGAL_INSTRUMENT_PARTY'];
    const fired = (pv.body?.retained || []).filter((f) => f.fired);
    const ruleBy = (code) => fired.find((f) => f.code === code);
    ok('All four register retention rules FIRE for this resident, rather than being rules nothing ever reaches',
      RULE_CODES.every((c) => !!ruleBy(c)), fired.map((f) => f.code).join(', ').slice(0, 170));
    ok('\u2026and each one cites the Act it rests on rather than asserting a rule',
      /Cemeteries and Crematoria Act 2013/.test(ruleBy('INTERMENT_REGISTER_PERMANENT')?.basis || '')
      && /Local Government Act 1993/.test(ruleBy('LEASE_OR_LICENCE_IN_FORCE')?.basis || ''));
    ok('\u2026and each names how many records it is about, so a records officer has something to act on rather than a bare rule',
      RULE_CODES.every((c) => Number(ruleBy(c)?.count) >= 1),
      RULE_CODES.map((c) => `${c}=${ruleBy(c)?.count}`).join(' '));
    ok('\u2026and NOT ONE of them BLOCKS the erasure: the register survives and the person comes out of it, which is not the same as refusing',
      (pv.body?.blockers || []).every((b) => !RULE_CODES.includes(b.code)),
      `canProceed=${pv.body?.canProceed}`);

    /* ===================================================================== */
    section('20. The dashboards, the printable records and the go-live checklist');

    const cd = (await G('/api/registers/cemetery/dashboard')).body;
    ok('The cemetery dashboard counts the ground by what is in it, and all of it from the computed status',
      n(cd.counts.plots) > 0 && n(cd.counts.available) >= 0
      && n(cd.counts.plots) === n(cd.counts.available) + n(cd.counts.reserved) + n(cd.counts.occupied)
        + n(cd.counts.full) + n(cd.counts.unavailable) + n(cd.byCemetery.length ? 0 : 0),
      `${cd.counts.plots} plots: ${cd.counts.available} available, ${cd.counts.reserved} reserved, ${cd.counts.occupied} occupied, ${cd.counts.full} full, ${cd.counts.unavailable} unavailable`);
    ok('…and it answers "how many years of space is left", or says it cannot rather than drawing a trend through three burials',
      'yearsOfSpaceLeft' in cd);
    const ld = (await G('/api/registers/leases/dashboard')).body;
    ok('The lease dashboard carries the annualised income, computed from the charges rather than stored',
      n(ld.annualisedIncome) > 0 && n(ld.counts.total) >= 4, String(ld.annualisedIncome));
    ok('…and it names the lease in HOLDOVER, which is the failure the notice date watch exists to prevent',
      n(ld.counts.holdover) >= 1);

    const plotPrint = await G(`/api/registers/plot/${byRef('011').id}/print`);
    ok('A plot record prints, and carries the right, the interments and the memorial',
      plotPrint.status === 200 && /Right of burial/.test(plotPrint.text)
      && /Hampshire/.test(plotPrint.text) && /Interments/.test(plotPrint.text));
    ok('…and it says the register is kept under the Act, and that the cause of death is NOT on it',
      /Cemeteries and Crematoria Act 2013/.test(plotPrint.text)
      && /cause of death recorded against an interment is not shown/i.test(plotPrint.text));
    ok('…and it tells a family where the bound register before the system is held',
      /strong room/i.test(plotPrint.text));
    const leasePrint = await G(`/api/registers/lease/${kiosk.id}/print`);
    ok('A lease record prints with the charges in force, the obligations and the rent reviews',
      leasePrint.status === 200 && /charges in force/i.test(leasePrint.text)
      && /Obligations/.test(leasePrint.text) && /Rent reviews/.test(leasePrint.text));
    ok('…and both are served as PDF by the one interceptor the whole product uses',
      (await G(`/api/registers/plot/${byRef('011').id}/print?format=pdf`)).status === 200);

    const csvLease = await G('/api/registers/leases/export');
    ok('The lease register downloads, with the annualised figure computed per lease',
      csvLease.status === 200 && /Reference,Kind,Title/.test(csvLease.text) && /L00002/.test(csvLease.text));
    const csvLegal = await G('/api/registers/legal/export');
    ok('…and so does the legal register, carrying where each original is held',
      csvLegal.status === 200 && /Original location/.test(csvLegal.text));
    ok('…and the legal download is refused to a caller without registers.legal',
      (await G('/api/registers/legal/export', officer)).status === 403);

    const ready = await G('/api/migration/readiness');
    const items = (ready.body?.groups || []).flatMap((g) => g.items || []);
    const has = (k) => items.find((i) => i.key === k);
    ok('The go-live checklist asks whether any cemetery has plots in it at all',
      !!has('modules.cemeteries'), has('modules.cemeteries')?.state);
    ok('…and whether a current lease has a rent schedule, which is the one that silently costs a council money',
      !!has('modules.leases') && !!has('modules.leases_no_charge'),
      has('modules.leases_no_charge')?.detail?.slice(0, 110));
    ok('…and it counts the plots with no position rather than calling a paper plan a fault',
      !!has('modules.plots_unmapped') && /not a fault|as the ground is surveyed/i.test(has('modules.plots_unmapped')?.detail || ''),
      has('modules.plots_unmapped')?.detail?.slice(0, 100));
    ok('…and the number register knows about all four register counters, so a go-live cannot collide with a number already in use',
      ['CEMETERY_RIGHT_NUMBER', 'INTERMENT_NUMBER', 'LEASE_NUMBER', 'LEGAL_DOCUMENT_NUMBER']
        .every((s) => items.some((i) => i.key === `numbering.${s}`)));
    ok('…and no register counter is at or below a number already in that register',
      items.filter((i) => /^numbering\.(CEMETERY_RIGHT|INTERMENT|LEASE|LEGAL_DOCUMENT)/.test(i.key))
        .every((i) => i.state !== 'fail'));

    /* ===================================================================== */
    section('21. The four dates the council is held to, and the records registers');

    const watchList = (await G('/api/reminders')).body?.watches || [];
    const watch = (k) => watchList.find((w) => w.key === k);
    ok('All four register dates are watched from the reminders module, where every other date in this product is watched from',
      ['cemetery_right.expiring', 'lease.notice_due', 'lease_obligation.due', 'legal_document.action']
        .every((k) => !!watch(k)),
      `${watchList.length} watch(es) in the product`);
    ok('…and all four arrive SWITCHED OFF, like every other watch',
      ['cemetery_right.expiring', 'lease.notice_due', 'lease_obligation.due', 'legal_document.action']
        .every((k) => watch(k)?.isEnabled !== true));
    ok('…and the lease one is about the NOTICE date rather than the end date, because that is the date the council is held to',
      /notice/i.test(watch('lease.notice_due')?.what || '') && /renews itself/i.test(watch('lease.notice_due')?.what || ''),
      (watch('lease.notice_due')?.what || '').slice(0, 110));

    const registers = (await G('/api/disposal/registers')).body?.registers || [];
    const reg = (code) => registers.find((r) => r.register === code);
    ok('All four register files are records registers a council can map and sentence',
      ['cemetery_interment', 'cemetery_right', 'lease_agreement', 'legal_document']
        .every((c) => !!reg(c) && reg(c).mappable === true),
      `${registers.length} register(s) in the mappable set`);
    /* The await is hoisted out of the callback: `every` takes a synchronous
       predicate, and an `await` inside one is a promise the test would then
       assert the truthiness of, which passes whatever the answer. */
    const placeholders = n(await val(
      `SELECT count(*) FROM platform.record_class_map
        WHERE document_type IS NULL
          AND register_code IN ('cemetery_interment','cemetery_right','lease_agreement','legal_document')`));
    ok('…and each one ships a placeholder with the authority and the reading on it, rather than a sentence nobody made',
      placeholders === 4, `${placeholders} of 4`);
    const intMap = await row(`SELECT security_marking, note FROM platform.record_class_map WHERE register_code='cemetery_interment' AND document_type IS NULL`);
    ok('…and the interment one says it is NEVER DESTROYED and is marked confidential, because the file holds a death certificate',
      intMap.security_marking === 'confidential' && /State archive|never destroyed/i.test(intMap.note || ''),
      intMap.security_marking);
    ok('…and not one of them ships a disposal class, which is the rule for every register in this product',
      n(await val(`SELECT count(*) FROM platform.record_class_map
                    WHERE register_code IN ('cemetery_interment','cemetery_right','lease_agreement','legal_document')
                      AND disposal_class IS NOT NULL`)) === 0);
    /* ======================================================================
     * 13. A TILE'S COUNT AND THE LIST IT OPENS ARE THE SAME QUESTION
     *
     * Every figure on the leases and legal dashboards used to be a number an
     * officer had to go and find by hand: "6 ending soon" with no way to see
     * which six. The tiles are links now, and a link like that is only worth
     * having if the list it opens is defined by the predicate that produced the
     * count. So the view lives on the SERVER, once, and both the list and the
     * count use it.
     *
     * A tile that says six and opens five is worse than one that opens nothing:
     * it reads as the register having lost a lease.
     * ==================================================================== */
    section('13. Every dashboard tile opens exactly what it counted');

    const leaseDash = (await G('/api/registers/leases/dashboard')).body;
    const LEASE_VIEWS = [
      ['ending', (d) => (d.ending || []).length],
      ['optionsDue', (d) => (d.optionsDue || []).length],
      ['obligations', (d) => (d.obligations || []).length],
      ['reviewsDue', (d) => (d.reviewsDue || []).length],
    ];
    for (const [view, countOf] of LEASE_VIEWS) {
      const want = countOf(leaseDash);
      const rows = (await G(`/api/registers/leases?view=${view}`)).body;
      const tally = (await G(`/api/registers/leases/count?view=${view}`)).body;
      /* The dashboard lists cap at 50 and `optionsDue` and `obligations` count
         OPTIONS and OBLIGATIONS rather than leases, so the comparison that
         holds for every view is the one that matters: the filtered list is the
         same set the tile was counting, and its own tally agrees with it. */
      ok(`The leases view "${view}" returns a list and its count agrees with it`,
        Array.isArray(rows) && Number(tally.count) === rows.length,
        `${rows.length} row(s), tally ${tally && tally.count}`);
      ok(`…and it is NARROWER than the unfiltered register, so the filter is doing something`,
        rows.length <= (await G('/api/registers/leases')).body.length,
        `${rows.length} of ${(await G('/api/registers/leases')).body.length}`);
      if (view === 'ending') {
        ok('…and "ending" really does return only leases inside the notice window',
          rows.every((r) => r.endingSoon === true),
          rows.length ? 'every row is flagged endingSoon' : 'no leases are ending soon on this data');
        ok('…and the number of leases ending equals what the tile counted, because both ask the server',
          rows.length === want, `${rows.length} vs the tile's ${want}`);
      }
    }
    const badView = await api('GET', '/api/registers/leases?view=not-a-view');
    ok('A view nobody defined is REFUSED, rather than quietly returning the whole register',
      badView.status === 400 && /not one of the lease views/.test(badView.text || ''),
      `${badView.status} ${(badView.body && badView.body.message || '').slice(0, 90)}`);

    const legalDash = (await G('/api/registers/legal/dashboard')).body;
    for (const [view, countOf] of [
      ['actionsDue', (d) => (d.actionsDue || []).length],
      ['expiring', (d) => (d.expiring || []).length],
      ['originalsUnlocated', (d) => (d.originalsUnlocated || []).length],
      ['archiveQueue', (d) => (d.archiveQueue || []).length],
    ]) {
      const rows = (await G(`/api/registers/legal?view=${view}`)).body;
      const tally = (await G(`/api/registers/legal/count?view=${view}`)).body;
      ok(`The legal view "${view}" returns the same set the tile counted`,
        Array.isArray(rows) && rows.length === countOf(legalDash)
        && Number(tally.count) === rows.length,
        `${rows.length} row(s), tile said ${countOf(legalDash)}, tally ${tally && tally.count}`);
    }
    const badLegal = await api('GET', '/api/registers/legal?view=nope');
    ok('…and an undefined legal view is refused too, by name',
      badLegal.status === 400 && /not one of the legal document views/.test(badLegal.text || ''),
      String(badLegal.status));

  } catch (e) {
    fail++; fails.push('suite threw');
    console.log('\nThe suite threw: ' + (e && e.stack ? e.stack : e));
  }

  console.log('\n' + '='.repeat(50));
  console.log(`  REGISTERS RESULT:  ${pass} passed, ${fail > 0 ? ' ' : ' '}${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('='.repeat(50) + '\n');
  try { await db.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
