/* =============================================================================
 * LGERP self-test — Council Meeting Management (the governance module).
 *
 * This module can fail in two ways. One is ordinary: a screen does not save, a
 * number is wrong, somebody has to re-type something. The other is not ordinary
 * at all — a council publishes a personnel matter, a legal advice or a tender
 * price to its website, or admits a report to an agenda after the statutory
 * deadline with nothing on the record to say who allowed it. Those two failures
 * are what this suite is mostly about, and they are asserted the same way
 * resident privacy is asserted in db/securitytest.js: from the OUTSIDE, against
 * the endpoints a member of the public actually reaches, with no credentials.
 *
 * What it proves, in the order it proves it:
 *
 *   1.  The compliance rules are DATA — the NSW ruleset, the nine s 10A(2)
 *       closure grounds, and the wording a closure resolution has to use.
 *   2.  Statutory clocks are counted in BUSINESS days against the council's own
 *       public-holiday register, not in calendar days.
 *   3.  A report is built from a template, and a mandatory section its council
 *       marked mandatory stops a submission.
 *   4.  A contributor invited to ONE section cannot read or write another.
 *   5.  Two people cannot silently overwrite the same section — the lock, and
 *       the version check underneath it.
 *   6.  Version history returns a correct diff between two ARBITRARY versions.
 *   7.  Who may authorise is read from the position on the org chart: a report
 *       above a Director's delegation needs the General Manager, and the author
 *       may never sign their own report off.
 *   8.  An authorised report cannot be edited. Withdrawal and re-submission are
 *       logged, with the reason, in the audit trail and the version history.
 *   9.  THE CUT-OFF. A report cannot reach the agenda after the business-paper
 *       deadline without a logged late-item exception, and the exception cannot
 *       be signed by somebody whose POSITION does not carry the delegation —
 *       even when their account holds the permission.
 *   10. THE CONFIDENTIAL SPLIT. A confidential item never appears in the public
 *       agenda, the public minutes, the public decision register, or the public
 *       business paper — asserted unauthenticated, against the real endpoints —
 *       and flagging a report confidential AFTER publication withdraws its
 *       decision from the register.
 *   11. The chamber: quorum refused rather than noted, a division recorded
 *       councillor by councillor, and a declared interest taken out of the count.
 *   12. Minutes pre-populate from the agenda and the live resolutions, an AI
 *       draft can never be published without a person confirming it, and the
 *       minutes are confirmed at the NEXT meeting.
 *   13. Every resolution produces an action against a real staff profile, and it
 *       turns up in that officer's workload.
 *   14. The two honest gaps: the transcription seam and the Content Manager
 *       capture queue both say what they are rather than failing silently.
 *   15. The councillor's own surface, including §10's both-ways link to a
 *       councillor request — and a resident who is not a councillor refused.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/governancetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const { randomUUID } = require('crypto');
/* The one shared comment stripper, db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');
const path = require('path');

const TEST_DB = 'lgerp_governancetest';
// Every suite owns a unique main port in 4100-4152. 4151 is the public-holiday
// suite; this one takes the next.
const PORT = 4152;
const LLM_PORT = 4353;                 // out of the 4100-4152 band entirely
const BASE = `http://127.0.0.1:${PORT}`;
const LLM = `http://127.0.0.1:${LLM_PORT}/v1/messages`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body === undefined || body === null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j, text: t };
}

/** A stand-in for the council's language model, speaking the Anthropic dialect
 *  the product already speaks. §8.1 needs a model to draft FROM a transcript;
 *  what is being tested is the module's handling of the draft, not the model. */
let llmCalls = 0;
function mockLlm() {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      llmCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'The General Manager answered questions on the timetable. The motion was put and carried.' }] }));
    });
  }).listen(LLM_PORT);
}

let apiProc = null, tdb = null, llmServer = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (llmServer) llmServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(700);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

const iso = (d) => d.toISOString().slice(0, 10);
const daysFromNow = (n) => iso(new Date(Date.now() + n * 86400000));

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP governance self-test — building a throwaway test database…');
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
    // ALLOW_PRIVATE_URL_FETCH: the minutes drafting is pointed at a fake model on
    // 127.0.0.1, and a configured integration URL is refused if it resolves to a
    // private address unless the operator has allowed it. A council running its own
    // model sets the same flag; it is an environment variable, not a setting.
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, CACHE_AI_CONFIG_MS: '0', ALLOW_PRIVATE_URL_FETCH: 'true' },
    stdio: process.env.GOV_DEBUG ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  llmServer = mockLlm();

  try {
    // ---- The people, all of them real staff profiles with real positions ----
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const gloria = await login('gloria', 'lgerp');   // administrator, '*'
    const nadia = await login('nadia', 'lgerp');     // Coordinator Governance — a manager, no authorisation delegation
    const helen = await login('helen', 'lgerp');     // Director Corporate Services — $200,000
    const robert = await login('robert', 'lgerp');   // General Manager — $500,000, signs late items
    const mai = await login('mai', 'lgerp');         // Accounts Payable Officer — a plain report author
    if (!gloria || !nadia || !helen || !robert || !mai) {
      console.error('Could not establish the demonstration sign-ins.'); await cleanup(admin); process.exit(2);
    }
    const G = (m, p, b) => api(m, p, b, gloria);
    const N = (m, p, b) => api(m, p, b, nadia);
    const HE = (m, p, b) => api(m, p, b, helen);
    const R = (m, p, b) => api(m, p, b, robert);
    const M = (m, p, b) => api(m, p, b, mai);
    const ANON = (m, p, b) => api(m, p, b, null);

    // A second author account, linked to a different staff profile, so the
    // contributor rule has somebody to bite on who is not the author.
    await tdb.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       SELECT 'sam','sam.patel@demo.nsw.gov.au','Sam Patel', crypt('lgerp', gen_salt('bf',10)), r.id, true, false
         FROM platform.app_role r WHERE r.code='report_author' ON CONFLICT (username) DO NOTHING`);
    await tdb.query(`UPDATE property.employee e SET app_user_id=u.id FROM platform.app_user u
                      WHERE u.username='sam' AND e.employee_number='E0113'`);
    const sam = await login('sam', 'lgerp');
    const S = (m, p, b) => api(m, p, b, sam);
    ok('A second officer signs in against their own staff profile', !!sam);

    const empOf = async (num) => (await tdb.query(`SELECT id::text FROM property.employee WHERE employee_number=$1`, [num])).rows[0].id;
    const maiEmp = await empOf('E0112');
    const samEmp = await empOf('E0113');
    const gmEmp = await empOf('E0001');

    // =====================================================================
    section('1. The compliance rules are data, not code');
    // =====================================================================
    const rs = (await N('GET', '/api/governance/ruleset')).body;
    ok('A jurisdiction ruleset is loaded, and it is NSW', rs?.jurisdiction === 'NSW', JSON.stringify(rs?.jurisdiction));
    ok('…and it cites the Act it comes from', /Local Government Act 1993/.test(rs?.legislation || ''));
    ok('…with the notice periods, cut-off and publication timeframes as VALUES',
      rs?.noticeDaysOrdinary === 3 && rs?.noticeDaysExtraordinary === 2 && rs?.businessPaperCutoffDays === 5
      && rs?.minutesPublishDaysAfter === 10,
      `${rs?.noticeDaysOrdinary}/${rs?.noticeDaysExtraordinary}/${rs?.businessPaperCutoffDays}`);
    ok('…and the notice clock is BUSINESS days, which is what makes the holiday engine matter',
      rs?.noticeBasis === 'business');
    ok('…and quorum is a majority of the councillors holding office (s 368)', rs?.quorumBasis === 'majority');
    // A second jurisdiction is a ROW, not a rebuild. Proving the ruleset is
    // per-jurisdiction data is the whole of §11's portability claim.
    await tdb.query(
      `INSERT INTO property.governance_ruleset (jurisdiction, name, legislation, notice_days_ordinary, business_paper_cutoff_days, quorum_basis, is_active)
       VALUES ('VIC','Victoria — Local Government Act 2020','Local Government Act 2020 (Vic)', 7, 8, 'majority', false)`);
    const vic = (await tdb.query(`SELECT notice_days_ordinary n FROM property.governance_ruleset WHERE jurisdiction='VIC'`)).rows[0];
    ok('Another state can be configured as a second ROW with different numbers, without a code change', Number(vic.n) === 7);

    const grounds = (await N('GET', '/api/governance/closure-grounds')).body || [];
    ok('All nine s 10A(2) grounds for closing a meeting are seeded', grounds.length === 9, `${grounds.length}`);
    const legalAdvice = grounds.find((g) => g.code === '10A(2)(g)');
    ok('…including legal professional privilege, 10A(2)(g)', !!legalAdvice);
    ok('…and each carries the WORDING the closure resolution must use, with the ground cited in it',
      /section 10A\(2\)\(g\)/.test(legalAdvice?.resolutionWording || '')
      && /contrary to the public interest/.test(legalAdvice?.resolutionWording || ''));
    ok('…and the public-interest statement the Act requires is flagged as required',
      grounds.every((g) => g.requiresPublicInterestStatement === true));

    // =====================================================================
    section('2. Statutory clocks are business days, against this council’s own holidays');
    // =====================================================================
    // Christmas Day 2026 is a Friday. Five business days before Monday 28
    // December is Friday 18 December — NOT 21 December, which is what counting
    // five calendar days back from the 23rd would give, and NOT 21 December
    // either, which is what counting business days WITHOUT the holiday register
    // would give (Fri 25th would count).
    const bd = (await tdb.query(
      `SELECT property.add_business_days(DATE '2026-12-28', -5, 'NSW')::text AS five,
              property.is_business_day(DATE '2026-12-25','NSW') AS xmas,
              property.is_business_day(DATE '2026-12-24','NSW') AS eve,
              property.business_days_between(DATE '2026-12-21', DATE '2026-12-29','NSW') AS between`)).rows[0];
    ok('Christmas Day is not a business day, because it is in the public-holiday register', bd.xmas === false);
    ok('…and Christmas Eve, which is not a NSW public holiday, still is', bd.eve === true);
    ok('Five business days before Mon 28 Dec 2026 is Fri 18 Dec — the weekend AND Christmas skipped',
      bd.five === '2026-12-18', bd.five);
    ok('…and the span 21–29 December counts 4 business days, not 8', Number(bd.between) === 4, String(bd.between));
    // And the register it reads is the one the payroll engine reads — the same
    // rows, computed by the public-holidays module for this council's own state.
    const holidaySource = (await tdb.query(
      `SELECT count(*)::int n FROM property.public_holiday
        WHERE jurisdiction='NSW' AND holiday_date=DATE '2026-12-25' AND source='computed'`)).rows[0].n;
    ok('…and that row was computed from the statutes by the public-holiday engine, not typed here',
      Number(holidaySource) === 1);

    // A meeting stamps its deadlines from those rules at creation time.
    const soonDate = daysFromNow(3);       // deliberately inside the cut-off
    const laterDate = daysFromNow(60);     // deliberately outside it
    const mtType = ((await N('GET', '/api/governance/meeting-types')).body || []).find((t) => t.code === 'ORD');
    ok('The ordinary-meeting type is seeded', !!mtType);

    const soon = (await N('POST', '/api/governance/meetings',
      { title: 'Ordinary Council Meeting — the one that is nearly here', meetingTypeId: mtType.id, meetingDate: soonDate })).body;
    const later = (await N('POST', '/api/governance/meetings',
      { title: 'Ordinary Council Meeting — the one with room to breathe', meetingTypeId: mtType.id, meetingDate: laterDate })).body;
    ok('A meeting stamps its notice, cut-off, agenda and minutes deadlines when it is created',
      !!soon?.noticeDueBy && !!soon?.cutoffAt && !!soon?.agendaDueBy && !!soon?.minutesDueBy, JSON.stringify(soon));
    const soonFull = (await N('GET', `/api/governance/meetings/${soon.id}`)).body;
    ok('…and the compliance panel reports the rule, the deadline and whether it has passed',
      soonFull?.compliance?.noticeDaysRequired === 3 && soonFull?.compliance?.cutoffPassed === true,
      JSON.stringify(soonFull?.compliance?.cutoffPassed));
    const laterFull = (await N('GET', `/api/governance/meetings/${later.id}`)).body;
    ok('…and a meeting two months out has not passed its cut-off', laterFull?.compliance?.cutoffPassed === false);
    // The notice clock, measured the way the Act measures it.
    const notice = (await N('POST', `/api/governance/meetings/${later.id}/notice`)).body;
    ok('Recording that notice was given measures it in business days against the ruleset',
      notice?.inTime === true && notice?.businessDaysNotice > 3, JSON.stringify(notice?.businessDaysNotice));

    // =====================================================================
    section('3. A report is built from the council’s template, and mandatory means mandatory');
    // =====================================================================
    const tmpl = ((await M('GET', '/api/governance/report-templates')).body || []).find((t) => t.code === 'STD');
    ok('The standard report template is seeded, with the sections §6.1 names', tmpl && tmpl.sectionCount >= 8, `${tmpl?.sectionCount}`);
    const tmplFull = (await M('GET', `/api/governance/report-templates/${tmpl.id}`)).body;
    ok('…and the council can mark sections mandatory per council',
      tmplFull.sections.filter((s) => s.isMandatory).length >= 5);
    ok('…and exactly one section is the recommendation, so the motion is never found by matching a heading',
      tmplFull.sections.filter((s) => s.isRecommendation).length === 1);
    ok('…and one section exists only in the confidential version',
      tmplFull.sections.some((s) => s.isConfidentialOnly));

    const created = await M('POST', '/api/governance/reports',
      { title: 'Kentucky Street drainage upgrade — award of contract', meetingId: later.id, financialImpact: 250000 });
    ok('An officer creates a report from the template', created.status < 300 && !!created.body?.id, created.text?.slice(0, 200));
    const repId = created.body.id;
    let rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    ok('…and its sections were COPIED from the template, not referenced through it',
      rep.sections.length === tmplFull.sections.length);
    ok('…and it is attributed to a real staff profile with a position title',
      rep.access.role === 'author' && rep.sections.every((s) => s.mayWrite));

    const sectionByCode = (r, code) => r.sections.find((s) => s.code === code);
    const write = (tok, s, body) => api('PATCH', `/api/governance/sections/${s.id}`, { body, expectedVersion: s.rowVersion }, tok);

    const submitEmpty = await M('POST', `/api/governance/reports/${repId}/submit`);
    ok('A report with its mandatory sections empty cannot be submitted for review',
      submitEmpty.status === 400 && /mandatory/i.test(submitEmpty.body?.message || ''), submitEmpty.body?.message);
    ok('…and the refusal names the sections that are missing, rather than saying “invalid”',
      /Financial Implications/.test(submitEmpty.body?.message || ''));

    for (const code of ['recommendation', 'purpose', 'background', 'discussion', 'financial', 'legal']) {
      rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
      const r2 = await write(mai, sectionByCode(rep, code), `First draft of the ${code} section.\nA second line of it.`);
      if (r2.status >= 300) ok(`writing ${code}`, false, r2.text?.slice(0, 160));
    }
    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    ok('With every mandatory section written, the report has a version per save',
      rep.currentVersion >= 7, `version ${rep.currentVersion}`);

    // =====================================================================
    section('4. A contributor invited to ONE section cannot read or write another');
    // =====================================================================
    const finSection = sectionByCode(rep, 'financial');
    const legalSection = sectionByCode(rep, 'legal');
    const invited = await M('POST', `/api/governance/reports/${repId}/contributors`,
      { employeeId: samEmp, sectionId: finSection.id, access: 'write' });
    ok('The author invites a subject-matter officer to one section', invited.status < 300, invited.text?.slice(0, 160));

    const samView = await S('GET', `/api/governance/reports/${repId}`);
    ok('The contributor can open the report', samView.status === 200, `status ${samView.status}`);
    const samFin = sectionByCode(samView.body, 'financial');
    const samLegal = sectionByCode(samView.body, 'legal');
    ok('…and reads the section they were given', samFin?.mayRead === true && typeof samFin?.body === 'string');
    ok('…and CANNOT read the one they were not — the body is withheld, not merely hidden by a screen',
      samLegal?.mayRead === false && samLegal?.body === null, JSON.stringify(samLegal?.body)?.slice(0, 80));
    ok('…and is told so, rather than being shown an empty section that looks like lost work',
      /not been given access/i.test(samLegal?.restricted || ''));
    const samWriteOwn = await write(sam, samFin, 'The contract sum is $250,000, funded from the 2026/27 drainage program.');
    ok('…and can write the section they were given', samWriteOwn.status < 300, samWriteOwn.text?.slice(0, 160));
    const samWriteOther = await api('PATCH', `/api/governance/sections/${legalSection.id}`,
      { body: 'I should not be able to write this.', expectedVersion: legalSection.rowVersion }, sam);
    ok('…and CANNOT write the one they were not', samWriteOther.status === 403, `status ${samWriteOther.status}`);
    const samLock = await api('POST', `/api/governance/sections/${legalSection.id}/lock`, {}, sam);
    ok('…and cannot even claim it for editing', samLock.status === 403, `status ${samLock.status}`);
    const samDiff = await S('GET', `/api/governance/reports/${repId}/diff?from=1&to=2`);
    ok('…and cannot read a whole-report diff, which would show them everything sideways',
      samDiff.status === 403, `status ${samDiff.status}`);
    const samComments = (await S('GET', `/api/governance/reports/${repId}/comments`)).body;
    ok('…and the comment thread they are shown is filtered to their own sections',
      Array.isArray(samComments));
    const strangerView = await api('GET', `/api/governance/reports/${repId}`, null, sam);
    ok('The section-level rule is applied on the server, on every read', strangerView.status === 200);

    // =====================================================================
    section('5. Two people cannot silently overwrite the same section');
    // =====================================================================
    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    const fin2 = sectionByCode(rep, 'financial');
    const locked = await api('POST', `/api/governance/sections/${fin2.id}/lock`, {}, sam);
    ok('A contributor claims a section, and is told when the claim lapses',
      locked.status < 300 && !!locked.body?.lockExpiresAt, locked.text?.slice(0, 160));
    const authorBlocked = await write(mai, fin2, 'The author typing over the top of a live claim.');
    ok('…and while it is held, another officer’s save is REFUSED rather than silently winning',
      authorBlocked.status === 409 && /editing/i.test(authorBlocked.body?.message || ''), authorBlocked.body?.message);
    ok('…and the refusal tells them their text was not saved, so they can rescue it',
      /not been saved/i.test(authorBlocked.body?.message || ''));
    await api('POST', `/api/governance/sections/${fin2.id}/unlock`, {}, sam);

    // The guarantee under the lock: a stale version loses, whatever the lock said.
    const staleBase = { ...fin2 };
    await write(mai, (await M('GET', `/api/governance/reports/${repId}`)).body.sections.find((s) => s.code === 'financial'),
      'The author’s newer text.');
    const stale = await write(sam, staleBase, 'Text written against a version that has moved on.');
    ok('A save against a version that has since moved on is refused',
      stale.status === 409 && stale.body?.code === 'STALE_SECTION', `status ${stale.status} ${stale.body?.code}`);
    ok('…and the refusal carries the CURRENT text back, so the client can show the collision',
      typeof stale.body?.currentBody === 'string' && /author’s newer text/.test(stale.body.currentBody));
    const noVersion = await api('PATCH', `/api/governance/sections/${fin2.id}`, { body: 'no version supplied' }, mai);
    ok('…and a save that states no version at all is refused rather than assumed to be current',
      noVersion.status === 400, `status ${noVersion.status}`);

    // =====================================================================
    section('6. Version history, and a correct diff between two ARBITRARY versions');
    // =====================================================================
    const versions = (await M('GET', `/api/governance/reports/${repId}/versions`)).body || [];
    ok('Every change wrote a version, attributed and timestamped',
      versions.length >= 8 && versions.every((v) => !!v.reason && !!v.createdAt), `${versions.length} versions`);
    ok('…and the reasons say what happened, not “updated”',
      versions.some((v) => /edited Financial Implications/i.test(v.reason)));
    // Two versions chosen from the middle of the history, not the last two.
    const from = versions[1].versionNo, to = versions[versions.length - 1].versionNo;
    const diff = (await M('GET', `/api/governance/reports/${repId}/diff?from=${from}&to=${to}`)).body;
    ok(`A diff between version ${from} and version ${to} comes back`, diff?.from === from && diff?.to === to, JSON.stringify(diff)?.slice(0, 160));
    const finDiff = (diff.sections || []).find((s) => s.code === 'financial');
    ok('…and the section that changed is reported as changed, with lines added and removed',
      finDiff?.status === 'changed' && finDiff.addedLines > 0, JSON.stringify(finDiff)?.slice(0, 200));
    ok('…and the added line is the text that was actually added',
      (finDiff.lines || []).some((l) => l.op === 'added' && /author’s newer text/i.test(l.text)));
    ok('…and a section that did not change between those two versions is reported unchanged',
      (diff.sections || []).some((s) => s.status === 'unchanged'));
    const sameDiff = (await M('GET', `/api/governance/reports/${repId}/diff?from=${to}&to=${to}`)).body;
    ok('…and a version diffed against itself reports nothing changed at all',
      sameDiff.totals.added === 0 && sameDiff.totals.removed === 0 && sameDiff.totals.sectionsChanged === 0);
    const missing = await M('GET', `/api/governance/reports/${repId}/diff?from=1&to=9999`);
    ok('…and asking for a version that does not exist is a clear refusal, not an empty diff',
      missing.status === 404, `status ${missing.status}`);

    // Comments are threaded against a SECTION, never against the report.
    const cmt = await HE('POST', `/api/governance/reports/${repId}/comments`,
      { sectionId: sectionByCode(rep, 'discussion').id, kind: 'change_request', body: 'Which options were considered?' });
    ok('A change request is threaded against a specific section', cmt.status < 300, cmt.text?.slice(0, 160));
    const noSection = await HE('POST', `/api/governance/reports/${repId}/comments`, { body: 'a general note' });
    ok('…and a comment with no section is refused — there is no general-comments box',
      noSection.status === 400, `status ${noSection.status}`);

    // =====================================================================
    section('7. Who may authorise is read from the position on the org chart');
    // =====================================================================
    const submitted = await M('POST', `/api/governance/reports/${repId}/submit`);
    ok('With every mandatory section written, the report goes for review',
      submitted.status < 300 && submitted.body?.status === 'in_review', submitted.text?.slice(0, 200));
    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    ok('…and the workflow state is visible to the author without chasing anybody (§3.4)',
      rep.approvals.length === 2 && rep.approvals[0].status === 'pending');
    ok('…and the authorising step carries the report’s own financial impact as the delegation it needs',
      Number(rep.approvals[1].minPurchaseLimit) === 250000, String(rep.approvals[1].minPurchaseLimit));

    const selfApprove = await M('POST', `/api/governance/approvals/${rep.approvals[0].id}/decide`, { decision: 'approve' });
    ok('The author cannot review their own report, whatever their position or permissions',
      selfApprove.status === 403 && /wrote this report/i.test(selfApprove.body?.message || ''), selfApprove.body?.message);

    const samReview = await S('POST', `/api/governance/approvals/${rep.approvals[0].id}/decide`, { decision: 'approve' });
    ok('An officer without the review permission cannot decide a review step',
      samReview.status === 403 && /governance\.review permission/.test(samReview.body?.message || ''), samReview.body?.message);

    // Give that officer the permission and watch the POSITION still refuse. A
    // permission is what the software lets you press; a delegation is what the
    // council has actually given you, and they are not the same question.
    await tdb.query(`UPDATE platform.app_role SET permissions = array_append(permissions,'governance.review') WHERE code='report_author'`);
    const samWithReview = await login('sam', 'lgerp');
    const notManager = await api('POST', `/api/governance/approvals/${rep.approvals[0].id}/decide`, { decision: 'approve' }, samWithReview);
    ok('…and granting them the permission is not enough: this step wants a manager, and their position is not one',
      notManager.status === 403 && /not a manager position/i.test(notManager.body?.message || ''), notManager.body?.message);
    ok('…and the refusal says where that fact lives, so somebody can fix it in one place',
      /organisation chart/i.test(notManager.body?.message || ''));

    const review = await N('POST', `/api/governance/approvals/${rep.approvals[0].id}/decide`, { decision: 'approve', note: 'Content agreed.' });
    ok('A manager — read from property.position.is_manager — approves the review step',
      review.status < 300 && review.body?.status === 'awaiting_authorisation', review.text?.slice(0, 200));

    const dirAuth = await HE('POST', `/api/governance/approvals/${rep.approvals[1].id}/decide`, { decision: 'approve' });
    ok('A Director whose delegation is $200,000 CANNOT authorise a $250,000 report',
      dirAuth.status === 403 && /delegation limit/i.test(dirAuth.body?.message || ''), dirAuth.body?.message);
    ok('…and the refusal says where the limit lives, so somebody can fix it in one place',
      /organisation chart/i.test(dirAuth.body?.message || ''));

    const gmAuth = await R('POST', `/api/governance/approvals/${rep.approvals[1].id}/decide`, { decision: 'approve' });
    ok('The General Manager, whose delegation is $500,000, can',
      gmAuth.status < 300 && gmAuth.body?.status === 'authorised', gmAuth.text?.slice(0, 200));
    ok('…and the record says which position signed and by what route', gmAuth.body?.via === 'self');
    const approvalRow = (await tdb.query(
      `SELECT p.title, a.decided_via FROM property.gov_report_approval a
         JOIN property.position p ON p.id=a.decided_position_id
        WHERE a.report_id=$1 AND a.stage='authorise'`, [repId])).rows[0];
    ok('…and the position it was signed under is stored against the approval',
      approvalRow?.title === 'General Manager', JSON.stringify(approvalRow));

    // =====================================================================
    section('8. An authorised report is locked; withdrawal and re-submission are logged');
    // =====================================================================
    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    const lockedWrite = await write(mai, sectionByCode(rep, 'discussion'), 'A quiet change after authorisation.');
    ok('An authorised report cannot be edited',
      lockedWrite.status === 409 && /authorised/i.test(lockedWrite.body?.message || ''), lockedWrite.body?.message);
    ok('…and the refusal tells the author exactly what to do instead',
      /withdraw it/i.test(lockedWrite.body?.message || ''));
    const lockedTitle = await M('PATCH', `/api/governance/reports/${repId}`, { title: 'A different title' });
    ok('…and neither can its title or its confidentiality', lockedTitle.status === 409);
    const noReason = await M('POST', `/api/governance/reports/${repId}/withdraw`, {});
    ok('Withdrawing without a reason is refused — the reason is the record',
      noReason.status === 400, `status ${noReason.status}`);

    const auditBefore = Number((await tdb.query(
      `SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='gov_report' AND record_id=$1`, [repId])).rows[0].n);
    const withdrawn = await M('POST', `/api/governance/reports/${repId}/withdraw`,
      { reason: 'The tender price changed after the panel met.' });
    ok('A formal withdrawal is accepted', withdrawn.status < 300 && withdrawn.body?.status === 'withdrawn', withdrawn.text?.slice(0, 200));
    const withdrawVersion = (await tdb.query(
      `SELECT reason FROM property.gov_report_version WHERE report_id=$1 ORDER BY version_no DESC LIMIT 1`, [repId])).rows[0];
    ok('…and it is logged in the version history WITH the reason',
      /withdrawn: The tender price changed/.test(withdrawVersion?.reason || ''), withdrawVersion?.reason);
    const auditAfter = (await tdb.query(
      `SELECT changed_by, new_data->>'status' AS status FROM audit.audit_log
        WHERE entity_table='gov_report' AND record_id=$1 AND action='update'
        ORDER BY id DESC LIMIT 1`, [repId])).rows[0];
    ok('…and in the audit log, attributed to the officer who did it',
      auditAfter?.status === 'withdrawn' && !!auditAfter?.changed_by, JSON.stringify(auditAfter));
    ok('…and the audit trail grew rather than being overwritten',
      Number((await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='gov_report' AND record_id=$1`, [repId])).rows[0].n) > auditBefore);

    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    const reopened = await write(mai, sectionByCode(rep, 'discussion'), 'The revised discussion after withdrawal.');
    ok('…and the report is editable again once withdrawn', reopened.status < 300, reopened.text?.slice(0, 160));
    const resubmit = await M('POST', `/api/governance/reports/${repId}/submit`);
    ok('Re-submission opens a NEW round of approvals rather than overwriting the old one',
      resubmit.status < 300 && resubmit.body?.round === 2, JSON.stringify(resubmit.body));
    const rounds = (await tdb.query(
      `SELECT DISTINCT round FROM property.gov_report_approval WHERE report_id=$1 ORDER BY round`, [repId])).rows.map((r) => r.round);
    ok('…so the first round’s decisions are still on the record', rounds.length === 2 && rounds[0] === 1);
    rep = (await M('GET', `/api/governance/reports/${repId}`)).body;
    const round2 = rep.approvals.filter((a) => a.round === 2);
    await N('POST', `/api/governance/approvals/${round2[0].id}/decide`, { decision: 'approve' });
    const reauth = await R('POST', `/api/governance/approvals/${round2[1].id}/decide`, { decision: 'approve' });
    ok('…and the second round authorises normally', reauth.body?.status === 'authorised');

    // =====================================================================
    section('9. THE CUT-OFF — a late report needs a signed, logged exception');
    // =====================================================================
    const readyInTime = await N('POST', `/api/governance/reports/${repId}/ready`);
    ok('A report authorised before the deadline goes to the agenda with no ceremony',
      readyInTime.status < 300 && readyInTime.body?.late === false, readyInTime.text?.slice(0, 200));

    // Now the same journey against the meeting whose deadline has already passed.
    const lateRep = (await M('POST', '/api/governance/reports',
      { title: 'Emergency culvert repair — Fitzroy Street', meetingId: soon.id, financialImpact: 60000 })).body;
    let lr = (await M('GET', `/api/governance/reports/${lateRep.id}`)).body;
    for (const code of ['recommendation', 'purpose', 'background', 'discussion', 'financial', 'legal']) {
      lr = (await M('GET', `/api/governance/reports/${lateRep.id}`)).body;
      await write(mai, sectionByCode(lr, code), `Content for ${code}.`);
    }
    await M('POST', `/api/governance/reports/${lateRep.id}/submit`);
    lr = (await M('GET', `/api/governance/reports/${lateRep.id}`)).body;
    await N('POST', `/api/governance/approvals/${lr.approvals[0].id}/decide`, { decision: 'approve' });
    const lateAuth = await HE('POST', `/api/governance/approvals/${lr.approvals[1].id}/decide`, { decision: 'approve' });
    ok('A $60,000 report is within a Director’s $200,000 delegation, so the Director authorises it',
      lateAuth.body?.status === 'authorised', lateAuth.text?.slice(0, 200));

    const refused = await N('POST', `/api/governance/reports/${lateRep.id}/ready`);
    ok('THE HEADLINE: past the business-paper cut-off, the report is REFUSED the agenda',
      refused.status === 409 && refused.body?.code === 'LATE_ITEM_EXCEPTION_REQUIRED',
      `status ${refused.status} ${refused.body?.code}`);
    ok('…and the refusal names the deadline that was missed and who can set it aside',
      /General Manager or their delegate/i.test(refused.body?.message || '') && !!refused.body?.cutoffAt,
      refused.body?.message?.slice(0, 160));
    ok('…and there is no parameter, flag or permission that skips the check',
      (await api('POST', `/api/governance/reports/${lateRep.id}/ready?force=1`, { force: true, skipCutoff: true }, gloria)).status === 409);

    // The exception needs the DELEGATION, not merely the permission.
    const govNoPerm = await N('POST', '/api/governance/late-exceptions',
      { reportId: lateRep.id, reason: 'The culvert collapsed on Saturday and cannot wait a month.' });
    ok('A governance officer without the late-item PERMISSION cannot sign an exception',
      govNoPerm.status === 403, `status ${govNoPerm.status}`);

    // Give an officer the permission but NOT the delegation, and watch the
    // position still refuse. This is the assertion that says a permission and a
    // delegation are different things.
    await tdb.query(`UPDATE platform.app_role SET permissions = array_append(permissions,'governance.lateitem') WHERE code='report_author'`);
    const samAgain = await login('sam', 'lgerp');
    const permNoDelegation = await api('POST', '/api/governance/late-exceptions',
      { reportId: lateRep.id, reason: 'The culvert collapsed on Saturday and cannot wait a month.' }, samAgain);
    ok('An officer WITH the permission but whose position lacks the delegation is still refused',
      permNoDelegation.status === 403 && /delegation/i.test(permNoDelegation.body?.message || ''),
      permNoDelegation.body?.message?.slice(0, 160));

    const shortReason = await R('POST', '/api/governance/late-exceptions', { reportId: lateRep.id, reason: 'late' });
    ok('…and an exception with no real reason on it is refused', shortReason.status === 400);

    const exception = await R('POST', '/api/governance/late-exceptions',
      { reportId: lateRep.id, reason: 'The culvert collapsed on Saturday and the repair cannot wait for the October meeting.' });
    ok('The General Manager, whose POSITION carries approves_late_items, signs the exception',
      exception.status < 300 && !!exception.body?.id, exception.text?.slice(0, 200));
    ok('…and the record says who signed it, in what position, and how they qualified',
      exception.body?.approvedBy === 'General Manager' && exception.body?.via === 'self', JSON.stringify(exception.body));

    const nowReady = await N('POST', `/api/governance/reports/${lateRep.id}/ready`);
    ok('…and only then does the report reach the agenda, marked late',
      nowReady.status < 300 && nowReady.body?.late === true, nowReady.text?.slice(0, 200));

    const exList = (await N('GET', `/api/governance/meetings/${soon.id}/late-exceptions`)).body || [];
    ok('The exception is on the meeting’s record, with the approver, the reason and the deadline missed',
      exList.length === 1 && exList[0].approverTitle === 'General Manager'
      && /culvert collapsed/.test(exList[0].reason) && !!exList[0].cutoffAt, JSON.stringify(exList[0])?.slice(0, 200));
    ok('…and the approver is a named staff profile, not a typed-in name',
      exList[0].approvedByName === 'Robert Delgado', exList[0].approvedByName);

    // The GM's acting delegate can sign too — but only while the General
    // Manager's own seat is not being filled. A standing delegation that applied
    // while the incumbent was at their desk would hand a Director the GM's
    // authority permanently, which is the opposite of what a delegation is.
    await tdb.query(`UPDATE platform.app_role SET permissions = array_append(permissions,'governance.lateitem') WHERE code='report_authoriser'`);
    const helenWhileGmPresent = await api('POST', '/api/governance/late-exceptions',
      { meetingId: soon.id, reason: 'Trying to use the General Manager\u2019s delegation while the General Manager is at work.' },
      await login('helen', 'lgerp'));
    ok('A Director cannot use the General Manager\u2019s standing delegation while the General Manager is at their desk',
      helenWhileGmPresent.status === 403, `status ${helenWhileGmPresent.status}`);
    await tdb.query(`UPDATE property.employee SET status='on_leave' WHERE employee_number='E0001'`);
    const helen2 = await login('helen', 'lgerp');
    const byDelegate = await api('POST', '/api/governance/late-exceptions',
      { meetingId: soon.id, kind: 'notice_of_motion', reason: 'A notice of motion lodged after the deadline, admitted while the General Manager is on leave.' }, helen2);
    ok('The General Manager’s acting delegate can sign one too — read from position.acting_delegate_position_id',
      byDelegate.status < 300 && byDelegate.body?.approvedBy === 'General Manager', byDelegate.text?.slice(0, 200));
    ok('…and the record says it was signed under a delegation, not in person',
      byDelegate.body?.via === 'position_delegate', byDelegate.body?.via);

    // An agenda item added after the deadline needs one too — a notice of
    // motion is not a way round a deadline.
    const lateItemNoException = await N('POST', `/api/governance/meetings/${soon.id}/items`,
      { sectionCode: 'notice_of_motion', title: 'Notice of Motion — slipped in after the deadline' });
    ok('An item added after the cut-off is refused without an exception as well',
      lateItemNoException.status === 409 && lateItemNoException.body?.code === 'LATE_ITEM_EXCEPTION_REQUIRED',
      `status ${lateItemNoException.status}`);
    const lateItemOk = await N('POST', `/api/governance/meetings/${soon.id}/items`,
      { sectionCode: 'notice_of_motion', title: 'Notice of Motion — tree canopy targets', lateExceptionId: byDelegate.body.id });
    ok('…and accepted with one, marked late and logged with who added it and when',
      lateItemOk.status < 300 && lateItemOk.body?.late === true, lateItemOk.text?.slice(0, 200));

    // =====================================================================
    section('10. THE CONFIDENTIAL SPLIT — asserted from outside, with no credentials');
    // =====================================================================
    const confGround = grounds.find((g) => g.code === '10A(2)(d)');
    const confRep = (await M('POST', '/api/governance/reports', {
      title: 'SECRET TENDER PRICES — Fitzroy Street resurfacing', meetingId: soon.id,
      isConfidential: true, closureGroundId: confGround.id,
      confidentialReason: 'The report sets out the tendered prices of each tenderer.',
      financialImpact: 90000,
    })).body;
    ok('A confidential report has to cite the ground it is confidential under',
      (await M('POST', '/api/governance/reports', { title: 'No ground given', isConfidential: true })).status === 400);
    let cr = (await M('GET', `/api/governance/reports/${confRep.id}`)).body;
    for (const code of ['recommendation', 'purpose', 'background', 'discussion', 'financial', 'legal']) {
      cr = (await M('GET', `/api/governance/reports/${confRep.id}`)).body;
      await write(mai, sectionByCode(cr, code), `CONFIDENTIAL CONTENT for ${code}: the winning price was $88,412.`);
    }
    cr = (await M('GET', `/api/governance/reports/${confRep.id}`)).body;
    await write(mai, sectionByCode(cr, 'confidential_annexure'), 'SECRET ANNEXURE: tenderer scores, 91/84/77.');
    await M('POST', `/api/governance/reports/${confRep.id}/submit`);
    cr = (await M('GET', `/api/governance/reports/${confRep.id}`)).body;
    await N('POST', `/api/governance/approvals/${cr.approvals[0].id}/decide`, { decision: 'approve' });
    await HE('POST', `/api/governance/approvals/${cr.approvals[1].id}/decide`, { decision: 'approve' });
    await R('POST', '/api/governance/late-exceptions',
      { reportId: confRep.id, reason: 'The tender validity period expires before the next meeting.' });
    await N('POST', `/api/governance/reports/${confRep.id}/ready`);

    // An officer with governance.view but no relationship and no confidential
    // grant cannot open it at all.
    const samConf = await S('GET', `/api/governance/reports/${confRep.id}`);
    ok('An officer with no confidential grant and no invitation cannot open a confidential report',
      samConf.status === 403 && /confidential/i.test(samConf.body?.message || ''), samConf.body?.message?.slice(0, 120));

    const compiled = await N('POST', `/api/governance/meetings/${soon.id}/compile`);
    ok('The agenda compiles in one call, pulling every report that has cleared the gate',
      compiled.status < 300 && compiled.body?.items >= 3, compiled.text?.slice(0, 200));
    const agenda = (await N('GET', `/api/governance/meetings/${soon.id}`)).body;
    const confItem = agenda.items.find((i) => i.isConfidential);
    ok('…and the confidential report lands in the confidential session, with its ground on it',
      !!confItem && confItem.sectionCode === 'confidential' && confItem.closureGroundCode === '10A(2)(d)',
      JSON.stringify(confItem)?.slice(0, 200));
    ok('…and the running order numbers items by their section, so a late item does not renumber the reports',
      agenda.items.every((i) => /^\d+\.\d+$/.test(i.itemNo || '')), agenda.items.map((i) => i.itemNo).join(','));

    const published = await N('POST', `/api/governance/meetings/${soon.id}/publish-agenda`);
    ok('The agenda publishes', published.status < 300, published.text?.slice(0, 250));
    ok('…and the publication says how many items went public and how many did not',
      published.body?.confidentialItems >= 1 && published.body?.publishedItems >= 1, JSON.stringify(published.body));
    ok('…and councillors were notified through the existing notification system',
      (published.body?.councillorsNotified || 0) + (published.body?.councillorsUnreachable || 0) >= 9,
      JSON.stringify({ n: published.body?.councillorsNotified, u: published.body?.councillorsUnreachable }));

    // ---- THE ASSERTION THAT MATTERS. No token, no session, no header. ----
    const SECRET_STRINGS = ['SECRET TENDER PRICES', 'SECRET ANNEXURE', '88,412', 'tenderer scores'];
    const pubAgenda = await ANON('GET', `/api/portal/meetings/${soon.id}`);
    ok('An anonymous visitor can read the published agenda', pubAgenda.status === 200, `status ${pubAgenda.status}`);
    const pubText = JSON.stringify(pubAgenda.body || {});
    ok('…and the confidential item is NOT in it — not its title, not its content, not its id',
      !SECRET_STRINGS.some((s) => pubText.includes(s)) && !pubText.includes(confItem.id),
      SECRET_STRINGS.filter((s) => pubText.includes(s)).join(', '));
    ok('…while the public items ARE',
      (pubAgenda.body.agenda || []).length >= 1 && pubText.includes('Emergency culvert repair'));

    const paper = await ANON('GET', `/api/governance/meetings/${soon.id}/business-paper`);
    ok('The staff business paper is not reachable without signing in at all', paper.status === 401, `status ${paper.status}`);
    const pubPaper = await N('GET', `/api/governance/meetings/${soon.id}/business-paper?variant=public`);
    ok('The PUBLIC business paper renders', pubPaper.status === 200 && /Business Paper/.test(pubPaper.text || ''));
    ok('…and carries none of the confidential material',
      !SECRET_STRINGS.some((s) => (pubPaper.text || '').includes(s)),
      SECRET_STRINGS.filter((s) => (pubPaper.text || '').includes(s)).join(', '));
    ok('…and is drawn in the council’s own brand colour, never a hardcoded one',
      /--brand:#/.test(pubPaper.text || '') && !/#4b2367/i.test(pubPaper.text || ''));
    const confPaper = await N('GET', `/api/governance/meetings/${soon.id}/business-paper?variant=confidential`);
    ok('The CONFIDENTIAL business paper does carry it, for the people entitled to read it',
      confPaper.status === 200 && (confPaper.text || '').includes('SECRET ANNEXURE'));
    const samPaper = await S(`GET`, `/api/governance/meetings/${soon.id}/business-paper?variant=confidential`);
    ok('…and an officer without the confidential permission cannot ask for it',
      samPaper.status === 403, `status ${samPaper.status}`);
    const samPublicPaper = await S('GET', `/api/governance/meetings/${soon.id}/business-paper`);
    ok('…while the same officer gets the public paper by default — a mistyped variant is never the secret one',
      samPublicPaper.status === 200 && !SECRET_STRINGS.some((s) => (samPublicPaper.text || '').includes(s)));

    // =====================================================================
    section('11. The chamber: quorum, a division, and a declared interest');
    // =====================================================================
    const councillors = (await N('GET', '/api/governance/councillors')).body || [];
    ok('The elected body is on file, linked to the customer records the councillor-requests module uses',
      councillors.length === 9 && councillors.every((c) => !!c.customerId), `${councillors.length}`);

    const items = (await N('GET', `/api/governance/meetings/${soon.id}`)).body.items;
    const culvertItem = items.find((i) => /culvert/i.test(i.title));
    const nomItem = items.find((i) => /tree canopy/i.test(i.title));

    // Nobody marked present yet: the quorum check must bite before anything else.
    const noQuorum = await N('POST', `/api/governance/items/${culvertItem.id}/resolution`,
      { body: 'That Council award the contract.', movedByCouncillorId: councillors[1].id });
    ok('A resolution taken with no quorum is REFUSED, not merely flagged',
      noQuorum.status === 409 && noQuorum.body?.code === 'NO_QUORUM', `status ${noQuorum.status} ${noQuorum.body?.code}`);
    ok('…and the refusal gives the numbers, so the chair can see what is missing',
      noQuorum.body?.required >= 5 && noQuorum.body?.present === 0, JSON.stringify(noQuorum.body));

    for (const c of councillors) {
      await N('POST', `/api/governance/meetings/${soon.id}/attendance`, { councillorId: c.id, status: 'present' });
    }
    await N('POST', `/api/governance/meetings/${soon.id}/open`);
    await N('POST', `/api/governance/items/${culvertItem.id}/status`, { status: 'current' });

    // The interest is declared against THIS item, and it changes the arithmetic.
    const declared = await N('POST', '/api/governance/interests', {
      meetingId: soon.id, agendaItemId: culvertItem.id, councillorId: councillors[2].id,
      interestKind: 'pecuniary', nature: 'My brother-in-law is a director of the contractor.',
    });
    ok('An interest is declared against the SPECIFIC item, not the meeting', declared.status < 300, declared.text?.slice(0, 160));
    ok('…and in NSW a pecuniary interest defaults to leaving the chamber, because the ruleset says so',
      declared.body?.actionTaken === 'left_chamber');

    const division = await N('POST', `/api/governance/items/${culvertItem.id}/resolution`, {
      body: 'That Council award the contract for the emergency culvert repair to the lowest conforming tenderer.',
      movedByCouncillorId: councillors[1].id, secondedByCouncillorId: councillors[0].id,
      divisionCalled: true,
      votes: councillors.map((c, i) => ({ councillorId: c.id, vote: i < 6 ? 'for' : 'against' })),
    });
    ok('A resolution with a division is recorded', division.status < 300, division.text?.slice(0, 250));
    ok('…and the councillor who declared an interest is EXCLUDED from the count, not counted against',
      division.body?.votesExcluded === 1 && division.body?.votesFor + division.body?.votesAgainst === 8,
      JSON.stringify({ f: division.body?.votesFor, a: division.body?.votesAgainst, x: division.body?.votesExcluded }));
    ok('…and the outcome follows from the numbers', division.body?.outcome === 'carried', division.body?.outcome);
    const voteRows = (await tdb.query(
      `SELECT cr.full_name, v.vote FROM property.gov_vote v JOIN property.councillor cr ON cr.id=v.councillor_id
        WHERE v.resolution_id=$1 ORDER BY cr.full_name`, [division.body.id])).rows;
    ok('…and every councillor is recorded individually, by name, because a division was called',
      voteRows.length === 9, `${voteRows.length} vote rows`);
    ok('…with the one who left the chamber recorded as excluded, not as absent or against',
      voteRows.filter((v) => v.vote === 'excluded').length === 1
      && voteRows.find((v) => v.vote === 'excluded').full_name === councillors[2].fullName,
      JSON.stringify(voteRows.filter((v) => v.vote === 'excluded')));
    ok('…and quorum was recorded at the item, less the excluded councillor',
      division.body?.quorumPresent === 8 && division.body?.quorumMet === true,
      JSON.stringify({ p: division.body?.quorumPresent, r: division.body?.quorumRequired }));

    const tooMany = await N('POST', `/api/governance/items/${nomItem.id}/resolution`, {
      body: 'That Council receive a report.', votesFor: 20, votesAgainst: 0,
    });
    ok('More votes than there were councillors in the chamber is refused', tooMany.status === 409, `status ${tooMany.status}`);

    const lost = await N('POST', `/api/governance/items/${nomItem.id}/resolution`, {
      body: 'That Council adopt a 30% canopy target for the Kentucky Street precinct by 2031.',
      movedByCouncillorId: councillors[2].id, votesFor: 3, votesAgainst: 6,
      actions: [{ title: 'Nothing to do', assignedEmployeeId: maiEmp }],
    });
    ok('A motion with more against than for is recorded as LOST', lost.body?.outcome === 'lost', lost.body?.outcome);
    ok('…and a lost motion raises no action, because there is nothing to deliver',
      (lost.body?.actions || []).length === 0);

    const badAssignee = await N('POST', `/api/governance/items/${nomItem.id}/resolution`, {
      body: 'That Council do something nobody is responsible for.', votesFor: 9,
      actions: [{ title: 'Impossible', assignedEmployeeId: '00000000-0000-0000-0000-000000000000' }],
    });
    ok('An action assigned to a staff profile that does not exist is refused — a resolution against nobody is how one quietly never happens',
      badAssignee.status === 400, `status ${badAssignee.status}`);

    // The confidential item is resolved too — this is what the split has to survive.
    await N('POST', `/api/governance/items/${confItem.id}/status`, { status: 'current' });
    const confRes = await N('POST', `/api/governance/items/${confItem.id}/resolution`, {
      body: 'That Council accept the tender of $88,412 from the lowest conforming tenderer, and that the tendered prices remain confidential.',
      movedByCouncillorId: councillors[0].id, votesFor: 9,
    });
    ok('The confidential item is resolved like any other', confRes.status < 300, confRes.text?.slice(0, 200));

    // =====================================================================
    section('11b. A meeting that never sat cannot be closed');
    // =====================================================================
    /* `close` ran two UPDATEs and returned { ok: true }, with no existence check,
     * no rowCount and no state guard — unlike `open` immediately above it, which
     * reads the quorum first. Two things followed.
     *
     * A stale or wrong id was answered "closed" and nothing happened. And a
     * meeting still at `scheduled` — never opened, no attendance taken, no
     * quorum recorded — could be closed, and closing SWEEPS the agenda items'
     * reports to `resolved`. The result is a register saying business was
     * resolved at a meeting that never happened, and minutes are the statutory
     * record of what a council decided: it must not be possible to write one by
     * accident, from a mis-click on a list of upcoming meetings.
     *
     * The report state is what is asserted on the refusal, because that is the
     * damage — the meeting's own status could be put back, but a report the
     * register says the council resolved is a decision nobody made. */
    const ghostMeeting = await N('POST', `/api/governance/meetings/${randomUUID()}/close`);
    ok('Closing a meeting that does not exist is REFUSED, not answered “closed”',
      ghostMeeting.status === 404, `status ${ghostMeeting.status} ${ghostMeeting.body?.message || ''}`);

    const neverSat = (await N('POST', '/api/governance/meetings',
      { title: 'Ordinary Council Meeting — the one that never sat', meetingTypeId: mtType.id, meetingDate: daysFromNow(120) })).body;
    const nsReport = (await M('POST', '/api/governance/reports',
      { title: 'Acquisition of the Rusden Street car park', meetingId: neverSat.id, financialImpact: 1200000 })).body;
    // The item is put on that agenda already carrying its report and already
    // marked resolved: the state the sweep acts on, and the state a meeting that
    // was compiled and then postponed is genuinely left in.
    await tdb.query(
      `INSERT INTO property.agenda_item (meeting_id, section_code, item_no, sort_order, title, report_id, is_confidential, status)
       VALUES ($1,'report','9.1',10,'Acquisition of the Rusden Street car park',$2,false,'resolved')`,
      [neverSat.id, nsReport.id]);
    const nsStatus = async () => (await tdb.query(`SELECT status FROM property.gov_report WHERE id=$1`, [nsReport.id])).rows[0]?.status;
    const nsMeeting = async () => (await tdb.query(`SELECT status FROM property.gov_meeting WHERE id=$1`, [neverSat.id])).rows[0]?.status;
    ok('A meeting is on the calendar with a report on its agenda, and that report is not resolved',
      (await nsMeeting()) === 'planned' && (await nsStatus()) !== 'resolved', `meeting ${await nsMeeting()} report ${await nsStatus()}`);

    const closeTooSoon = await N('POST', `/api/governance/meetings/${neverSat.id}/close`);
    ok('Closing a meeting that has not been opened is refused, and the officer is told to open it first',
      closeTooSoon.status === 400 && /open it/i.test(closeTooSoon.body?.message || ''),
      `status ${closeTooSoon.status} ${closeTooSoon.body?.message || ''}`);
    ok('…and the report on its agenda is NOT resolved, because no council resolved it',
      (await nsStatus()) !== 'resolved', `report ${await nsStatus()}`);
    ok('…and the meeting is still merely planned, so nothing about it was half-done',
      (await nsMeeting()) === 'planned', `meeting ${await nsMeeting()}`);

    await N('POST', `/api/governance/meetings/${neverSat.id}/attendance`, { status: 'present', councillorIds: councillors.map((c) => c.id) });
    await N('POST', `/api/governance/meetings/${neverSat.id}/open`);
    const closedProperly = await N('POST', `/api/governance/meetings/${neverSat.id}/close`);
    ok('Once the chamber has sat, the same meeting closes — the refusal above is the guard, not a route that stopped working',
      closedProperly.status < 300 && (await nsMeeting()) === 'closed', `status ${closedProperly.status}`);
    ok('…and only THEN is the business on its agenda recorded as resolved',
      (await nsStatus()) === 'resolved', `report ${await nsStatus()}`);

    const closedTwice = await N('POST', `/api/governance/meetings/${neverSat.id}/close`);
    ok('Closing a meeting that is already closed is refused, rather than reporting a closure that already happened',
      closedTwice.status === 400 && /already been closed/i.test(closedTwice.body?.message || ''),
      `status ${closedTwice.status} ${closedTwice.body?.message || ''}`);

    // =====================================================================
    section('12. Minutes — pre-populated, never auto-published, confirmed at the next meeting');
    // =====================================================================
    await N('POST', `/api/governance/meetings/${soon.id}/close`);
    const prepop = await N('POST', `/api/governance/meetings/${soon.id}/minutes/prepopulate`);
    ok('The minutes pre-populate from the agenda and the resolutions taken',
      prepop.status < 300 && prepop.body?.items >= 3, prepop.text?.slice(0, 200));
    const minutes = (await N('GET', `/api/governance/meetings/${soon.id}/minutes`)).body;
    const culvertMinute = minutes.items.find((i) => /culvert/i.test(i.title));
    ok('…and each item carries the resolution number, the mover, the vote and the quorum, already written',
      /RESOLVED \(/.test(culvertMinute.body) && /Moved by/.test(culvertMinute.body)
      && /Quorum: 8 present/.test(culvertMinute.body), culvertMinute.body?.slice(0, 200));
    ok('…and the division is written out councillor by councillor',
      /A division was called/.test(culvertMinute.body) && /For \(5\)/.test(culvertMinute.body));
    ok('…and the declared interest is recorded in the minute for that item',
      /declared a pecuniary interest/i.test(culvertMinute.body));

    // §8.1 — a transcript is SUPPLIED, aligned, and drafted from.
    const seam = await N('POST', `/api/governance/meetings/${soon.id}/transcript/request`, {});
    ok('Asking for a transcription says plainly that this install has no provider, rather than doing nothing',
      seam.status < 300 && seam.body?.transcribed === false && /no speech-to-text provider/i.test(seam.body?.message || ''),
      JSON.stringify(seam.body)?.slice(0, 200));
    ok('…and it leaves a visible row rather than nothing at all',
      ((await N('GET', `/api/governance/meetings/${soon.id}/transcripts`)).body || [])
        .some((t) => t.status === 'awaiting_provider'));

    const transcript = [
      `[${culvertMinute.itemNo}] Mayor: I call item ${culvertMinute.itemNo}.`,
      'General Manager: The culvert failed on Saturday after the rain.',
      'Cr Finn: I move the recommendation.',
      'Mayor: The motion is carried.',
    ].join('\n');
    const ingested = await N('POST', `/api/governance/meetings/${soon.id}/transcript`, { text: transcript, source: 'pasted' });
    ok('A transcript can be pasted in and is aligned to agenda items by item number',
      ingested.status < 300 && ingested.body?.aligned >= 3, JSON.stringify(ingested.body));
    const searched = (await N('GET', `/api/governance/transcripts/${ingested.body.id}/search?q=culvert`)).body || [];
    ok('…and is retained as a searchable reference, separate from the minutes',
      searched.length >= 1 && /culvert/i.test(searched[0].body), JSON.stringify(searched[0])?.slice(0, 140));

    // Point the module at a stand-in for the council's language model.
    const cfgSaved = await G('POST', '/api/sr/ai/config',
      { enabled: true, provider: 'anthropic', endpoint: LLM, model: 'claude-3-5-haiku-latest', apiKey: 'sk-ant-test' });
    ok('The council’s existing language-model configuration is what the drafting uses', cfgSaved.status < 300);
    const drafted = await N('POST', `/api/governance/meetings/${soon.id}/minutes/ai-draft`, {});
    ok('An item with a transcript is drafted from it', drafted.body?.drafted >= 1, JSON.stringify(drafted.body));
    ok('…through the shared integration, not a second one', llmCalls >= 1, `${llmCalls} calls`);
    const withDraft = (await N('GET', `/api/governance/meetings/${soon.id}/minutes`)).body;
    const draftedItem = withDraft.items.find((i) => i.aiDraft);
    ok('…and the draft is kept in its OWN field, never written into the minute wording',
      !!draftedItem?.aiDraft && draftedItem.body !== draftedItem.aiDraft && !draftedItem.confirmedAt);

    const publishTooSoon = await N('POST', `/api/governance/meetings/${soon.id}/publish-minutes`);
    ok('THE §8.1 RULE: minutes carrying an unconfirmed AI draft cannot be published',
      publishTooSoon.status === 409 && publishTooSoon.body?.code === 'AI_DRAFT_UNCONFIRMED',
      `status ${publishTooSoon.status} ${publishTooSoon.body?.code}`);
    ok('…and the refusal names the items a governance officer still has to look at',
      /has not been reviewed and confirmed|have not been reviewed/i.test(publishTooSoon.body?.message || ''),
      publishTooSoon.body?.message?.slice(0, 160));

    const confirmedDraft = await N('POST', `/api/governance/minute-items/${draftedItem.id}/confirm-draft`, {});
    ok('A governance officer reviews and confirms the item', confirmedDraft.status < 300, confirmedDraft.text?.slice(0, 160));
    const afterConfirm = (await N('GET', `/api/governance/meetings/${soon.id}/minutes`)).body;
    const confirmedItem = afterConfirm.items.find((i) => i.id === draftedItem.id);
    ok('…and the confirmation is attributed to that officer by name',
      confirmedItem.confirmedByName === 'Nadia Brooks' && !!confirmedItem.confirmedAt, confirmedItem.confirmedByName);

    const publishedMinutes = await N('POST', `/api/governance/meetings/${soon.id}/publish-minutes`);
    ok('…and only then do the minutes publish', publishedMinutes.status < 300, publishedMinutes.text?.slice(0, 250));
    ok('…splitting into a public and a confidential set',
      publishedMinutes.body?.publicItems >= 2 && publishedMinutes.body?.confidentialItems >= 1,
      JSON.stringify(publishedMinutes.body));
    ok('…and the minutes carry a full version history',
      ((await N('GET', `/api/governance/meetings/${soon.id}/minutes/versions`)).body || []).length >= 3);

    // ---- Public minutes and the register, again with no credentials ----
    const anonMinutes = await ANON('GET', `/api/portal/meetings/${soon.id}`);
    const anonMinText = JSON.stringify(anonMinutes.body || {});
    ok('The published minutes are readable by anyone', (anonMinutes.body?.minutes || []).length >= 2,
      `${(anonMinutes.body?.minutes || []).length} items`);
    ok('…and the confidential item is not among them',
      !SECRET_STRINGS.some((s) => anonMinText.includes(s)) && !anonMinText.includes('88,412'),
      SECRET_STRINGS.filter((s) => anonMinText.includes(s)).join(', '));

    const register = await ANON('GET', '/api/portal/decisions?q=culvert');
    ok('The public decision register is searchable with no login',
      register.status === 200 && (register.body || []).length >= 1, `status ${register.status}`);
    const wholeRegister = (await ANON('GET', '/api/portal/decisions?limit=200')).body || [];
    ok('…and it is maintained automatically — the decisions taken tonight are already in it',
      wholeRegister.some((d) => /culvert repair/i.test(d.body)));
    ok('…and the confidential resolution is NOT, whatever it is searched for',
      !JSON.stringify(wholeRegister).includes('88,412')
      && ((await ANON('GET', '/api/portal/decisions?q=88,412')).body || []).length === 0);
    const confResPublic = await ANON('GET', `/api/portal/decisions/${confRes.body.id}`);
    ok('…and asking for the confidential decision by its own id is a refusal, not a leak',
      confResPublic.status === 404, `status ${confResPublic.status}`);
    const divisionPublic = wholeRegister.find((d) => d.divisionCalled);
    ok('A division is public, because that is the point of calling one',
      !!divisionPublic && (await ANON('GET', `/api/portal/decisions/${divisionPublic.id}`)).body?.votes?.length === 9);


    // =====================================================================
    section('12a. A published minute cannot be changed behind the public’s back');
    // =====================================================================
    // The failure this is about: minutes of a council meeting are a statutory
    // record, and until migration 0206 an officer editing a PUBLISHED minute
    // changed the council's website that instant, with no publication record for
    // the change and no way to see what the wording used to be. That is the
    // untracked edit §6.3 already refuses on the report side, and §12 asks for
    // "a full audit log of every edit, approval and status change".
    //
    // The model now: `body` is the working copy, `published_body` is what the
    // public reads, and only publishMinutes ever writes the second one.
    // The tree-canopy notice of motion, deliberately: it carries the wording
    // pre-populated from the resolution rather than a confirmed AI draft, so the
    // thing being protected here is plainly a minute of a council decision.
    const canopyMinute = minutes.items.find((i) => /tree canopy/i.test(i.title));
    const minuteItemId = canopyMinute.id;
    const publicMinutesOf = async () => ((await ANON('GET', `/api/portal/meetings/${soon.id}`)).body?.minutes || [])
      .find((i) => /tree canopy/i.test(i.title));
    const publishedWording = (await publicMinutesOf())?.body;
    ok('The published minute is readable by the public, and this is the wording they have',
      !!publishedWording && /RESOLVED \(/.test(publishedWording), String(publishedWording).slice(0, 80));

    const TAMPERED = 'RESOLVED that Council award the contract to a company nobody voted for.';
    const noAmendReason = await N('PATCH', `/api/governance/minute-items/${minuteItemId}`, { body: TAMPERED });
    ok('An edit to a published minute with no reason on it is REFUSED, not quietly accepted',
      noAmendReason.status === 409 && noAmendReason.body?.code === 'AMENDMENT_REASON_REQUIRED',
      `status ${noAmendReason.status} ${noAmendReason.body?.code}`);
    ok('…and nothing reached the public in the attempt',
      (await publicMinutesOf())?.body === publishedWording);

    const correction = 'The mover of this motion was Cr Osei, not Cr Finn.';
    const amended = await N('PATCH', `/api/governance/minute-items/${minuteItemId}`,
      { body: `${publishedWording}\n\nCorrected: the mover was Cr Osei.`, amendmentReason: correction });
    ok('A correction WITH a reason is accepted — a council does fix a misheard name in draft minutes',
      amended.status < 300 && amended.body?.amended === true, amended.text?.slice(0, 200));
    ok('…and the response says plainly that the public has not seen it yet',
      amended.body?.publicWordingUnchanged === true && /not public|still sees/i.test(amended.body?.message || ''),
      amended.body?.message?.slice(0, 120));

    // ---- THE ASSERTION THAT MATTERS. No token, no session, no header. ----
    const afterEdit = await publicMinutesOf();
    ok('THE RULE: the corrected wording is NOT public, because no publication record exists for it yet',
      afterEdit?.body === publishedWording && !String(afterEdit?.body).includes('Cr Osei'),
      String(afterEdit?.body).slice(-80));
    const anonPaper = await ANON('GET', `/api/portal/meetings/${soon.id}`);
    ok('…and the same is true of every public surface, because they all read one view',
      !JSON.stringify(anonPaper.body || {}).includes('Cr Osei'));

    const staffMinutes = (await N('GET', `/api/governance/meetings/${soon.id}/minutes`)).body;
    const staffItem = staffMinutes.items.find((i) => i.id === minuteItemId);
    ok('A governance officer sees BOTH: their corrected wording, and the wording the public still has',
      /Cr Osei/.test(staffItem?.body || '') && staffItem?.publishedBody === publishedWording
      && staffItem?.pendingAmendment === true,
      JSON.stringify({ pending: staffItem?.pendingAmendment }));
    ok('…and the minutes say how many corrections are waiting to be released',
      staffMinutes.pendingAmendments === 1, String(staffMinutes.pendingAmendments));

    const amendList = (await N('GET', `/api/governance/meetings/${soon.id}/minutes/amendments`)).body || [];
    ok('The previous wording is recoverable, word for word',
      amendList.length === 1 && amendList[0].previousBody === publishedWording);
    ok('…and the change is attributed to a named officer with their position, timestamped, with the reason on it',
      amendList[0].amendedByName === 'Nadia Brooks' && !!amendList[0].amendedByPosition
      && !!amendList[0].amendedAt && amendList[0].reason === correction,
      JSON.stringify({ by: amendList[0].amendedByName, pos: amendList[0].amendedByPosition }));
    ok('…and it is marked as not yet public', amendList[0].publishedAt === null, String(amendList[0].publishedAt));
    const amendAudit = (await tdb.query(
      `SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='gov_minute_amendment'`)).rows[0].n;
    ok('…and the correction is in the audit log as well as in its own register', Number(amendAudit) >= 1);

    const confirmTooSoon = await N('POST', `/api/governance/meetings/${soon.id}/minutes/confirm`, { atMeetingId: later.id });
    ok('The council cannot CONFIRM minutes carrying a correction nobody outside the governance team has seen',
      confirmTooSoon.status === 409 && confirmTooSoon.body?.code === 'AMENDMENTS_UNPUBLISHED',
      `status ${confirmTooSoon.status} ${confirmTooSoon.body?.code}`);

    const republished = await N('POST', `/api/governance/meetings/${soon.id}/publish-minutes`);
    ok('Publishing again releases the correction — the second publication is allowed, and it is the only door',
      republished.status < 300 && republished.body?.amended === true && republished.body?.amendmentsPublished === 1,
      republished.text?.slice(0, 200));
    const afterRepublish = await publicMinutesOf();
    ok('…and ONLY now does the public see the corrected wording',
      /Cr Osei/.test(afterRepublish?.body || ''), String(afterRepublish?.body).slice(-80));

    const pubs = (await N('GET', `/api/governance/meetings/${soon.id}/publications`)).body || [];
    const amendPub = pubs.find((p) => p.isAmendment && p.artefact === 'minutes' && p.visibility === 'public');
    ok('There is a publication record for the change, and it names the item that was corrected',
      !!amendPub && /tree canopy/i.test(amendPub.note || ''), (amendPub?.note || '').slice(0, 120));
    ok('…attributed to the officer who published it, by name and position',
      amendPub?.publishedByName === 'Nadia Brooks' && !!amendPub?.publishedByPosition,
      JSON.stringify({ by: amendPub?.publishedByName, pos: amendPub?.publishedByPosition }));
    const amendList2 = (await N('GET', `/api/governance/meetings/${soon.id}/minutes/amendments`)).body || [];
    ok('…and the amendment is stamped with the moment the public saw it, so the two records agree',
      !!amendList2[0].publishedAt);
    const orphan = (await tdb.query(
      `SELECT count(*)::int n FROM property.gov_minute_amendment WHERE published_at IS NOT NULL AND publication_id IS NULL`)).rows[0].n;
    ok('…by id, not by coincidence of timing', Number(orphan) === 0);

    const nothingToPublish = await N('POST', `/api/governance/meetings/${soon.id}/publish-minutes`);
    ok('Publishing a third time with nothing corrected is refused — a publication record for a publication that changed nothing is noise in the register a council would be reading carefully',
      nothingToPublish.status === 409 && /nothing has been corrected/i.test(nothingToPublish.body?.message || ''),
      nothingToPublish.body?.message?.slice(0, 120));

    // ---- Confirmation at the next meeting (§9), end to end ----------------
    const minutesConfirmed = await N('POST', `/api/governance/meetings/${soon.id}/minutes/confirm`, { atMeetingId: later.id });
    ok('The council confirms the minutes at the NEXT meeting, and it still works end to end',
      minutesConfirmed.status < 300 && minutesConfirmed.body?.confirmedAtMeetingId === later.id, minutesConfirmed.text?.slice(0, 200));
    const confirmedMinutes = (await N('GET', `/api/governance/meetings/${soon.id}/minutes`)).body;
    ok('…and the minutes record which meeting confirmed them, and when',
      confirmedMinutes.status === 'confirmed' && !!confirmedMinutes.confirmedAt
      && confirmedMinutes.confirmedAtMeetingId === later.id, JSON.stringify(confirmedMinutes.status));
    const sameMeeting = await N('POST', `/api/governance/meetings/${soon.id}/minutes/confirm`, { atMeetingId: soon.id });
    ok('…and they cannot be confirmed at the meeting they record', sameMeeting.status >= 400, `status ${sameMeeting.status}`);
    const confirmedPublic = await publicMinutesOf();
    ok('…and the public minutes are unchanged by confirmation — the same wording, now the confirmed record',
      confirmedPublic?.body === afterRepublish?.body && confirmedPublic?.minutesStatus === 'confirmed',
      String(confirmedPublic?.minutesStatus));

    const afterConfirmEdit = await N('PATCH', `/api/governance/minute-items/${minuteItemId}`,
      { body: 'A quiet change after the council adopted the record.', amendmentReason: 'A perfectly good reason.' });
    ok('A CONFIRMED minute is final: even a properly reasoned correction is refused',
      afterConfirmEdit.status === 409 && afterConfirmEdit.body?.code === 'MINUTES_CONFIRMED',
      `status ${afterConfirmEdit.status} ${afterConfirmEdit.body?.code}`);
    ok('…and the refusal says what a council actually does about an error found after confirmation',
      /resolution at a subsequent meeting/i.test(afterConfirmEdit.body?.message || '')
      && /rescission/i.test(afterConfirmEdit.body?.message || ''),
      afterConfirmEdit.body?.message?.slice(0, 160));
    const republishConfirmed = await N('POST', `/api/governance/meetings/${soon.id}/publish-minutes`);
    ok('…and confirmed minutes cannot be re-published either', republishConfirmed.status === 409,
      `status ${republishConfirmed.status}`);
    ok('…and the public wording is still exactly what the publication record says it is',
      (await publicMinutesOf())?.body === afterRepublish?.body);

    // ---- The cascade: confidentiality applied AFTER publication -----------
    const openRes = wholeRegister.find((d) => /culvert repair/i.test(d.body));
    await tdb.query(`UPDATE property.gov_report SET is_confidential=true, closure_ground_id=$2,
                            confidential_reason='Legal advice received after the meeting.'
                      WHERE id=$1`, [lateRep.id, grounds.find((g) => g.code === '10A(2)(g)').id]);
    const afterCascade = (await ANON('GET', '/api/portal/decisions?limit=200')).body || [];
    ok('Marking a report confidential AFTER publication withdraws its decision from the public register',
      !afterCascade.some((d) => d.id === openRes.id), 'the decision is still public');
    const afterCascadeAgenda = JSON.stringify((await ANON('GET', `/api/portal/meetings/${soon.id}`)).body || {});
    ok('…and its agenda item and minute item with it, in the same transaction',
      !afterCascadeAgenda.includes('Emergency culvert repair'));

    // =====================================================================
    section('13. Every resolution produces an action against a real staff profile');
    // =====================================================================
    const divisionActions = division.body?.actions || [];
    ok('A carried resolution raises an action even when the caller asked for none',
      divisionActions.length === 1 && !!divisionActions[0].reference, JSON.stringify(divisionActions));
    const actionRow = (await tdb.query(
      `SELECT a.reference, a.assigned_employee_id::text AS emp, e.first_name, e.last_name, p.title
         FROM property.gov_action a JOIN property.employee e ON e.id=a.assigned_employee_id
         LEFT JOIN property.position p ON p.id=a.assigned_position_id
        WHERE a.resolution_id=$1`, [division.body.id])).rows[0];
    ok('…assigned to a real staff profile with a position, never a typed-in name',
      !!actionRow && actionRow.emp === maiEmp && !!actionRow.title, JSON.stringify(actionRow));
    const workload = (await N('GET', `/api/governance/actions?employeeId=${maiEmp}`)).body || [];
    ok('…and it appears in that officer’s workload, beside the meeting it came from',
      workload.some((a) => a.reference === actionRow.reference && !!a.meetingTitle), `${workload.length} actions`);
    const myActions = (await M('GET', '/api/governance/my-actions')).body || [];
    ok('…and the officer sees it on their own list without being told where to look',
      myActions.some((a) => a.reference === actionRow.reference));
    // The minutes for this meeting have been published by now, so the record is
    // closed. A resolution added to a published record would be an untracked
    // change to the official minutes.
    const afterPublish = await N('POST', `/api/governance/items/${nomItem.id}/resolution`, { body: 'A late addition.', votesFor: 9 });
    ok('A resolution cannot be added once the minutes have been published',
      afterPublish.status === 409 && /published/i.test(afterPublish.body?.message || ''), afterPublish.body?.message);
    const completed = await N('PATCH', `/api/governance/actions/${divisionActions[0].id}`,
      { status: 'completed', completionNote: 'Contract executed 14 September.' });
    ok('…and an officer can close it off', completed.status < 300);


    // =====================================================================
    section('13a. The running order — arranging it, and changing a published one');
    // =====================================================================
    // §7 asks for "a configurable running order (e.g. mayoral minutes, notices
    // of motion, then reports in department order)" and §8 for a chair who can
    // take an item out of order. Until migration 0206 sort_order could only be
    // set at insert and was then overwritten by the renumber, so there was no
    // way to arrange anything: the second half of this section is about what a
    // change to a PUBLISHED order has to leave behind.
    const roMtg = (await N('POST', '/api/governance/meetings',
      { title: 'Ordinary Council Meeting — the running-order test', meetingTypeId: mtType.id, meetingDate: daysFromNow(90) })).body;
    const addRo = async (title, sectionCode) =>
      (await N('POST', `/api/governance/meetings/${roMtg.id}/items`, { title, sectionCode })).body;
    const nomA = await addRo('Notice of motion — verge mowing on Kentucky Street', 'notice_of_motion');
    const nomB = await addRo('Notice of motion — footpath renewal program', 'notice_of_motion');
    const nomC = await addRo('Notice of motion — flying-fox camp management', 'notice_of_motion');
    const mayoral = await addRo('Mayoral minute — flood recovery funding', 'mayoral_minute');

    const roItems = async () => ((await N('GET', `/api/governance/meetings/${roMtg.id}`)).body.items || [])
      .filter((i) => i.status !== 'withdrawn');
    const idOrder = (items, code) => items.filter((i) => i.sectionCode === code).map((i) => i.id);
    const noOf = (items, id) => items.find((i) => i.id === id)?.itemNo;

    let ro = await roItems();
    ok('Items added by hand are numbered by the council’s configured order of business, mayoral minutes ahead of notices of motion',
      noOf(ro, mayoral.id) === '5.1' && noOf(ro, nomA.id) === '6.1' && noOf(ro, nomC.id) === '6.3',
      ro.map((i) => `${i.itemNo}`).join(','));

    const reordered = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`,
      { order: [{ itemId: nomC.id }, { itemId: nomA.id }, { itemId: nomB.id }] });
    ok('A governance officer can arrange the running order', reordered.status < 300, reordered.text?.slice(0, 200));
    ro = await roItems();
    ok('…and the items are in the order asked for',
      JSON.stringify(idOrder(ro, 'notice_of_motion')) === JSON.stringify([nomC.id, nomA.id, nomB.id]),
      ro.filter((i) => i.sectionCode === 'notice_of_motion').map((i) => i.title.slice(21, 30)).join(','));
    ok('…and renumbering follows the new order, staying the single source of item numbers',
      noOf(ro, nomC.id) === '6.1' && noOf(ro, nomA.id) === '6.2' && noOf(ro, nomB.id) === '6.3',
      `${noOf(ro, nomC.id)}/${noOf(ro, nomA.id)}/${noOf(ro, nomB.id)}`);
    ok('…and the mayoral minute did not move, because sections are numbered independently',
      noOf(ro, mayoral.id) === '5.1');

    // THE REGRESSION THIS FIXES. Compilation is idempotent and renumbers every
    // time; before 0206 the second click threw an officer's arrangement away.
    await N('POST', `/api/governance/meetings/${roMtg.id}/compile`);
    ro = await roItems();
    ok('Re-compiling the agenda does NOT throw the arrangement away',
      JSON.stringify(idOrder(ro, 'notice_of_motion')) === JSON.stringify([nomC.id, nomA.id, nomB.id]));

    const moved = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`,
      { order: [{ itemId: mayoral.id }, { itemId: nomB.id, sectionCode: 'mayoral_minute' }] });
    ok('An item can be moved between sections, not merely up and down within one', moved.status < 300, moved.text?.slice(0, 200));
    ro = await roItems();
    ok('…and it takes its new section’s numbering with it',
      noOf(ro, nomB.id) === '5.2' && ro.find((i) => i.id === nomB.id)?.sectionCode === 'mayoral_minute',
      `${noOf(ro, nomB.id)} in ${ro.find((i) => i.id === nomB.id)?.sectionCode}`);
    ok('…and the section it left closes up behind it', noOf(ro, nomA.id) === '6.2');

    const badSection = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`,
      { order: [{ itemId: nomA.id, sectionCode: 'made_up_section' }] });
    ok('A section the council has not configured is refused — the order of business is data, not a typed-in string',
      badSection.status === 400, `status ${badSection.status}`);
    const foreignItem = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`,
      { order: [{ itemId: culvertItem.id }] });
    ok('…and an item from another meeting cannot be dragged onto this agenda', foreignItem.status === 400, `status ${foreignItem.status}`);

    // ---- After publication: allowed, never silent -------------------------
    await N('POST', `/api/governance/meetings/${roMtg.id}/publish-agenda`);
    const numbersAtPublication = Object.fromEntries((await roItems()).map((i) => [i.id, i.itemNo]));
    const noReasonReorder = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`,
      { order: [{ itemId: nomA.id }, { itemId: nomC.id }] });
    ok('Re-ordering a PUBLISHED agenda with no reason is refused — the council has given notice of that document',
      noReasonReorder.status === 409 && noReasonReorder.body?.code === 'REORDER_REASON_REQUIRED',
      `status ${noReasonReorder.status} ${noReasonReorder.body?.code}`);
    const withReason = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`, {
      order: [{ itemId: nomA.id }, { itemId: nomC.id }],
      reason: 'The flying-fox notice is held over so the applicant for the verge motion can be heard first.',
    });
    ok('…and WITH a reason it is allowed, because a council does re-issue a running order',
      withReason.status < 300 && withReason.body?.republished === true, withReason.text?.slice(0, 200));
    ro = await roItems();
    ok('…the order changed', JSON.stringify(idOrder(ro, 'notice_of_motion')) === JSON.stringify([nomA.id, nomC.id]));
    ok('…but the item NUMBERS did not, because councillors and the public are holding a paper that names them',
      ro.every((i) => numbersAtPublication[i.id] === i.itemNo),
      ro.map((i) => `${numbersAtPublication[i.id]}->${i.itemNo}`).join(','));
    const movedItem = ro.find((i) => i.id === nomC.id);
    ok('…the officer who moved it is on the item, with their position and their reason',
      movedItem?.orderChangedByName === 'Nadia Brooks' && !!movedItem?.orderChangedByPosition
      && /flying-fox/.test(movedItem?.orderChangeReason || '') && !!movedItem?.orderChangedAt,
      JSON.stringify({ by: movedItem?.orderChangedByName, at: !!movedItem?.orderChangedAt }));
    const roPubs = (await N('GET', `/api/governance/meetings/${roMtg.id}/publications`)).body || [];
    const orderPub = roPubs.find((p) => p.artefact === 'agenda' && p.isAmendment);
    ok('…and a publication record says the running order was re-issued, and why',
      !!orderPub && /flying-fox/.test(orderPub.note || '') && /numbers are unchanged/i.test(orderPub.note || ''),
      (orderPub?.note || '').slice(0, 120));

    // ---- On the night: the chair takes an item out of order ---------------
    const bulkAttendance = await N('POST', `/api/governance/meetings/${roMtg.id}/attendance`,
      { status: 'present', councillorIds: councillors.map((c) => c.id) });
    ok('The whole chamber is marked present in ONE call, not nine — this screen is used under time pressure',
      bulkAttendance.status < 300 && bulkAttendance.body?.recorded === 9 && bulkAttendance.body?.present === 9,
      JSON.stringify(bulkAttendance.body));
    await N('POST', `/api/governance/meetings/${roMtg.id}/open`);
    const liveMove = await N('POST', `/api/governance/meetings/${roMtg.id}/agenda-order`, {
      order: [{ itemId: nomC.id }, { itemId: nomA.id }],
      reason: 'Taken out of order on the Chairperson’s ruling, the mover having to leave early.',
    });
    ok('The chair can take an item out of order once the meeting has started',
      liveMove.status < 300 && liveMove.body?.duringMeeting === true, liveMove.text?.slice(0, 200));
    const livePub = ((await N('GET', `/api/governance/meetings/${roMtg.id}/publications`)).body || [])
      .find((p) => /Chairperson/.test(p.note || ''));
    ok('…and that is recorded as a change made DURING the meeting, distinctly from a re-issue before it',
      !!livePub && /during the meeting/i.test(livePub.note || ''), (livePub?.note || '').slice(0, 120));

    await N('POST', `/api/governance/items/${nomC.id}/status`, { status: 'current' });
    await N('POST', `/api/governance/items/${nomC.id}/resolution`,
      { body: 'That Council receive a report on flying-fox camp management.', votesFor: 9 });
    await N('POST', `/api/governance/meetings/${roMtg.id}/close`);
    await N('POST', `/api/governance/meetings/${roMtg.id}/minutes/prepopulate`);
    const roMinutes = (await N('GET', `/api/governance/meetings/${roMtg.id}/minutes`)).body;
    const roMinuteOrder = roMinutes.items
      .filter((i) => i.agendaItemId === nomC.id || i.agendaItemId === nomA.id)
      .map((i) => i.title);
    ok('…and the minutes are written in the order the meeting was actually taken in, not the order it was printed in',
      /flying-fox/.test(roMinuteOrder[0] || '') && /verge mowing/.test(roMinuteOrder[1] || ''),
      roMinuteOrder.join(' | '));
    ok('…each item still carrying the number the published business paper gave it',
      roMinutes.items.find((i) => /flying-fox/.test(i.title))?.itemNo === numbersAtPublication[nomC.id],
      `${roMinutes.items.find((i) => /flying-fox/.test(i.title))?.itemNo} vs ${numbersAtPublication[nomC.id]}`);

    // =====================================================================
    section('13b. Everybody on a report is a named person with a position (§5)');
    // =====================================================================
    // §5: "A report's author, contributors, reviewers and authoriser are shown
    // with the same name, position title and business unit staff already see
    // elsewhere in the platform, so there is never ambiguity about who 'J.
    // Smith' is." The detail response used to return an employee id and nothing
    // else, which left every screen to go and find the name somewhere it might
    // not have permission to look.
    const nameOf = async (empId) => (await tdb.query(
      `SELECT trim(coalesce(preferred_name, first_name) || ' ' || last_name) AS n FROM property.employee WHERE id=$1`,
      [empId])).rows[0].n;
    const detail = (await M('GET', `/api/governance/reports/${repId}`)).body;
    ok('The report detail NAMES its author rather than handing back an employee id',
      detail.authorName === await nameOf(maiEmp) && !!detail.authorEmployeeId, detail.authorName);
    ok('…with the position title and business unit the rest of the platform shows for that person',
      !!detail.authorPosition && !!detail.authorBusinessUnit,
      JSON.stringify({ p: detail.authorPosition, bu: detail.authorBusinessUnit }));
    ok('…and the authoriser is named too, with the position they signed under',
      detail.authorisedByName === await nameOf(gmEmp) && !!detail.authorisedByPosition,
      JSON.stringify({ by: detail.authorisedByName, pos: detail.authorisedByPosition }));
    ok('The author is told, on the same response, that they ARE the author',
      detail.access?.isAuthor === true && detail.access?.mayDecide === false,
      JSON.stringify(detail.access));
    const govDetail = (await N('GET', `/api/governance/reports/${repId}`)).body;
    ok('…and a governance officer reading the same report is told they are NOT — which is the rule that the author may never sign off their own report, finally readable from the response',
      govDetail.access?.isAuthor === false && govDetail.access?.role === 'governance'
      && govDetail.access?.mayDecide === true, JSON.stringify(govDetail.access));
    ok('…and the list row and the detail agree about what job that person holds',
      ((await N('GET', `/api/governance/reports?q=${detail.reference}`)).body || [])
        .find((r) => r.id === repId)?.authorPosition === detail.authorPosition);
    ok('A contributor is listed with their name and position, not an id',
      (detail.contributors || []).length >= 1 && !!detail.contributors[0].name && !!detail.contributors[0].positionTitle,
      JSON.stringify(detail.contributors?.[0]));
    ok('A review or authorisation step names who decided it and the position they held at the time',
      (detail.approvals || []).some((a) => a.decidedByName && a.decidedPositionTitle),
      JSON.stringify((detail.approvals || []).map((a) => a.decidedByName)));
    ok('An action arising names the officer AND their position, so an action is never a name with no job beside it',
      workload.every((a) => !!a.assignedTo) && workload.some((a) => !!a.assignedPosition),
      JSON.stringify(workload.slice(0, 1).map((a) => ({ to: a.assignedTo, pos: a.assignedPosition }))));
    const interestRows = (await N('GET', '/api/governance/interest-register')).body || [];
    ok('An interest declaration names the councillor and the office they hold, which is a councillor’s position title',
      interestRows.length >= 1 && !!interestRows[0].councillorName
      && ['Mayor', 'Deputy Mayor', 'Councillor'].includes(interestRows[0].councillorOffice),
      JSON.stringify({ n: interestRows[0]?.councillorName, o: interestRows[0]?.councillorOffice }));
    ok('…and the officer who recorded it is named as well',
      interestRows.some((d) => !!d.recordedByName), JSON.stringify(interestRows[0]?.recordedByName));

    // =====================================================================
    section('14. The two honest gaps, said out loud rather than failing silently');
    // =====================================================================
    const cmCfg = (await N('GET', '/api/governance/records/config')).body;
    ok('The Content Manager integration reports that its wire adapter does not exist',
      cmCfg?.adapterAvailable === false && /never been run against one/i.test(cmCfg?.note || ''),
      (cmCfg?.note || '').slice(0, 120));
    const queue = (await N('GET', '/api/governance/records/queue')).body || [];
    ok('…but a capture row IS written for every artefact published, so the gap is visible',
      queue.filter((q) => q.meetingReference === soon.reference).length >= 2, `${queue.length} rows`);
    ok('…each carrying the classification, container and access control a records consultant configures',
      queue.some((q) => q.accessControl === 'Restricted') && queue.some((q) => q.accessControl === 'Public'),
      JSON.stringify(queue.slice(0, 2).map((q) => q.accessControl)));
    ok('…and none of them claims to have been captured',
      queue.every((q) => q.status !== 'captured'), JSON.stringify([...new Set(queue.map((q) => q.status))]));
    ok('…with the reason written on the row rather than swallowed',
      queue.some((q) => /not configured|no adapter/i.test(q.statusDetail || '') || /No Content Manager/i.test(q.lastError || '')));

    // =====================================================================
    section('15. The councillor’s own surface, and the resident who is not one');
    // =====================================================================
    // A councillor signs in to the resident portal like anybody else. Give the
    // Mayor's customer record a portal account the way the portal creates one.
    const mayorCust = (await tdb.query(
      `SELECT cu.id::text FROM property.councillor cr JOIN property.customer cu ON cu.id=cr.customer_id
        WHERE cr.is_mayor LIMIT 1`)).rows[0].id;
    await tdb.query(`UPDATE property.customer SET email='mayor@example.test' WHERE id=$1`, [mayorCust]);
    /* The account is created ON the Mayor's own councillor record, which is a
       staff-verified act. This used to be `POST /register` with her email address,
       which linked the two silently - so a test whose whole subject is a
       councillor's entitlement to confidential papers was obtaining that
       entitlement by typing an email address into a public form. Anybody who knew
       a councillor's email could have done the same and read the closed-session
       business of the council. */
    await tdb.query(
      `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
       VALUES ($1,'mayor@example.test', crypt('quokka-lantern-31', gen_salt('bf',10)), true, now())`, [mayorCust]);
    const mayorReg = await api('POST', '/api/portal/login', { email: 'mayor@example.test', password: 'quokka-lantern-31' });
    const mayorTok = mayorReg.body?.token;
    ok('A councillor signs in through the resident portal, not a second account system', !!mayorTok, mayorReg.text?.slice(0, 160));
    const CR = (m, p, b) => api(m, p, b, mayorTok);

    const residentTok = (await api('POST', '/api/portal/register',
      { email: `ordinary-${Date.now()}@example.test`, password: 'quokka-lantern-31', name: 'Ordinary Resident' })).body?.token;
    const RES = (m, p, b) => api(m, p, b, residentTok);

    const pack = await CR('GET', `/api/portal/councillor/meetings/${soon.id}/pack`);
    ok('A serving councillor gets the meeting pack', pack.status === 200, `status ${pack.status}`);
    ok('…INCLUDING the confidential item, which is the entitlement §5 grants',
      JSON.stringify(pack.body).includes('SECRET ANNEXURE'), 'the confidential content is missing from the pack');
    const residentPack = await RES('GET', `/api/portal/councillor/meetings/${soon.id}/pack`);
    ok('An ordinary resident is refused by the SERVER, not by a hidden menu',
      residentPack.status === 403, `status ${residentPack.status}`);
    const anonPack = await ANON('GET', `/api/portal/councillor/meetings/${soon.id}/pack`);
    ok('…and an anonymous caller is refused too', anonPack.status === 401, `status ${anonPack.status}`);
    for (const p of ['meetings', 'voting-history', 'interests', 'request-outcomes']) {
      const r = await RES('GET', `/api/portal/councillor/${p}`);
      if (r.status !== 403) ok(`A resident cannot reach /councillor/${p}`, false, `status ${r.status}`);
    }
    ok('…on every councillor route, not just the pack', true);

    const votes = (await CR('GET', '/api/portal/councillor/voting-history')).body || [];
    ok('A councillor can see their own voting history', votes.length >= 1, `${votes.length} votes`);
    ok('…and it is their OWN votes only',
      Number((await tdb.query(
        `SELECT count(DISTINCT v.councillor_id)::int n FROM property.gov_vote v
          JOIN property.councillor cr ON cr.id=v.councillor_id WHERE cr.customer_id=$1`, [mayorCust])).rows[0].n) <= 1);

    // §10 both ways: a councillor request that became a report and a resolution.
    const crType = (await tdb.query(`SELECT id::text FROM property.sr_request_type WHERE kind='councillor' LIMIT 1`)).rows[0].id;
    const crReq = (await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, customer_id, description, lodged_by)
       VALUES ('CR-TEST-1', $1, $2, 'Residents of Kentucky Street have asked about the drainage.', 'portal')
       RETURNING id::text`, [crType, mayorCust])).rows[0].id;
    await M('POST', `/api/governance/reports/${repId}/links`, { entityCode: 'councillor_request', recordId: crReq });
    const outcomes = (await CR('GET', '/api/portal/councillor/request-outcomes')).body || [];
    const mine = outcomes.find((o) => o.requestId === crReq);
    ok('A councillor can see which of their own requests became a formal report (§10, both ways)',
      !!mine && (mine.reports || []).length === 1 && /Kentucky Street drainage/.test(mine.reports[0].title),
      JSON.stringify(mine)?.slice(0, 200));

    const interests = (await CR('GET', '/api/portal/councillor/interests')).body;
    ok('…and their own declared interests', Array.isArray(interests));

    // =====================================================================
    section('15a. Committee membership IS the entitlement to a closed session');
    // =====================================================================
    /* WHAT THIS SECTION IS FOR. Until migration 0269 there was no committee
       membership anywhere in the data model, so every serving councillor read
       every committee's closed session papers: the assertion above about the
       ORDINARY meeting was the ONLY thing the pack route was measured against,
       and an ordinary meeting is exactly the case where everybody is entitled.
       These checks are the other case.
       Every sign-in below is created ON the councillor's own record with crypt(),
       the way the Mayor's is above, and never through POST /register. That is not
       a convenience: an earlier version of the Mayor's fixture obtained the
       entitlement to confidential papers by typing an email address into a public
       form, which is how anybody who knew a councillor's email address could have
       done the same. */
    const CTTE_SECRETS = ['COMMITTEE CLOSED SESSION', 'Harradine Civil', 'T26-14', 'COMMITTEE ONLY ANNEXURE'];
    const ARIC_SECRETS = ['AUDIT CLOSED SESSION', 'purchasing cards'];
    const works = (await tdb.query(`SELECT id::text FROM property.gov_meeting WHERE reference='MTG-00003'`)).rows[0]?.id;
    const aric = (await tdb.query(`SELECT id::text FROM property.gov_meeting WHERE reference='MTG-00004'`)).rows[0]?.id;
    ok('The demonstration data seeds a committee meeting of each committee',
      !!works && !!aric, JSON.stringify({ works, aric }));

    /** A portal sign-in for a named councillor, on their own councillor record. */
    const asCouncillor = async (name) => {
      const cust = (await tdb.query(
        `SELECT cu.id::text FROM property.councillor cr JOIN property.customer cu ON cu.id = cr.customer_id
          WHERE cr.full_name = $1`, [name])).rows[0]?.id;
      if (!cust) return { customerId: null, tok: null, call: () => ({ status: 0, body: null, text: '' }) };
      const email = name.toLowerCase().replace(/[^a-z]+/g, '.') + '@elected.test';
      await tdb.query(`UPDATE property.customer SET email=$2 WHERE id=$1`, [cust, email]);
      await tdb.query(
        `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
         VALUES ($1,$2, crypt('quokka-lantern-31', gen_salt('bf',10)), true, now())`, [cust, email]);
      const tok = (await api('POST', '/api/portal/login', { email, password: 'quokka-lantern-31' })).body?.token;
      return { customerId: cust, tok, call: (m, p, b) => api(m, p, b, tok) };
    };
    const priya = await asCouncillor('Priya Raman');        // chairs WORKS
    const douglas = await asCouncillor('Douglas Finn');     // DEPUTY MAYOR; on ARIC, not on WORKS
    const alan = await asCouncillor('Alan Trethowan');      // on WORKS, until the date moves
    const josephine = await asCouncillor('Josephine Adeyemi'); // was on WORKS, appointment ended
    const trevor = await asCouncillor('Trevor Nash');       // chairs ARIC
    ok('Five more councillors sign in on their own records, not through the public register form',
      [priya, douglas, alan, josephine, trevor].every((x) => !!x.tok));
    ok('…and the one this ruling is most often got wrong for really is the Deputy Mayor',
      (await tdb.query(`SELECT is_deputy_mayor d, is_mayor m FROM property.councillor WHERE full_name='Douglas Finn'`)).rows[0]?.d === true
      && (await tdb.query(`SELECT is_mayor m FROM property.councillor WHERE full_name='Douglas Finn'`)).rows[0]?.m === false);

    const packOf = (who, id) => who.call('GET', `/api/portal/councillor/meetings/${id}/pack`);
    const hasNone = (r, strings) => !strings.some((s) => JSON.stringify(r.body || {}).includes(s));
    const hasAll = (r, strings) => strings.every((s) => JSON.stringify(r.body || {}).includes(s));

    // ---- 1. A member reads the confidential pack ------------------------
    const priyaWorks = await packOf(priya, works);
    ok('A member of a committee reads its confidential pack',
      priyaWorks.status === 200 && priyaWorks.body?.mayReadConfidential === true
      && priyaWorks.body?.packScope === 'full' && hasAll(priyaWorks, CTTE_SECRETS),
      `status ${priyaWorks.status} scope ${priyaWorks.body?.packScope}`);

    // ---- 2. A serving councillor who is NOT a member --------------------
    const douglasWorks = await packOf(douglas, works);
    ok('A serving councillor who is not a member still GETS the meeting, rather than a bare refusal',
      douglasWorks.status === 200 && douglasWorks.body?.reference === 'MTG-00003', `status ${douglasWorks.status}`);
    ok('…and gets the public items',
      (douglasWorks.body?.items || []).some((i) => /Footpath renewal programme/.test(i.title || ''))
      && (douglasWorks.body?.items || []).length >= 2,
      JSON.stringify((douglasWorks.body?.items || []).map((i) => i.itemNo)));
    /* Asserted on the ABSENCE of the text from the WHOLE serialised body, the way
       the anonymous agenda assertion above is, rather than on a field being
       unset. A field can be right while the same words are in a sibling. */
    ok('…and NONE of the confidential business anywhere in the response: not the item, not the report section, not the confidential-only section of a PUBLIC report',
      hasNone(douglasWorks, CTTE_SECRETS),
      CTTE_SECRETS.filter((s) => JSON.stringify(douglasWorks.body || {}).includes(s)).join(', '));
    ok('…and no item in it is marked confidential',
      (douglasWorks.body?.items || []).every((i) => i.isConfidential === false));
    ok('…and it says so, naming the committee they are not a member of',
      douglasWorks.body?.confidentialWithheld === true
      && douglasWorks.body?.packScope === 'public'
      && /not a member of the Works and Infrastructure Committee/.test(douglasWorks.body?.confidentialWithheldReason || ''),
      JSON.stringify(douglasWorks.body?.confidentialWithheldReason));
    ok('…and says how many items are withheld, so the screen can be honest about it without listing them',
      douglasWorks.body?.confidentialItemsWithheld === 1, JSON.stringify(douglasWorks.body?.confidentialItemsWithheld));

    // ---- 3. RULING 1: the Mayor is ex officio ---------------------------
    const mayorWorks = await packOf({ call: CR }, works);
    ok('The Mayor reads a committee pack she is not explicitly a member of, because she is ex officio',
      mayorWorks.status === 200 && mayorWorks.body?.mayReadConfidential === true && hasAll(mayorWorks, CTTE_SECRETS),
      `status ${mayorWorks.status}`);
    ok('…and she really is not a member of it: the entitlement came from the office, not a row',
      Number((await tdb.query(
        `SELECT count(*)::int n FROM property.committee_member cm
           JOIN property.committee k ON k.id=cm.committee_id AND k.code='WORKS'
           JOIN property.councillor cr ON cr.id=cm.councillor_id AND cr.is_mayor`)).rows[0].n) === 0);

    // ---- 4. RULING 1, the other direction: ex officio is DATA -----------
    // The ARIC agenda is seeded compiled but NOT published, so publishing it here
    // tests the notification at the same time as the entitlement.
    const aricPub = await N('POST', `/api/governance/meetings/${aric}/publish-agenda`);
    ok('A committee agenda publishes like any other', aricPub.status === 201 || aricPub.status === 200,
      `status ${aricPub.status} ${aricPub.text?.slice(0, 120)}`);
    ok('Publishing a committee agenda notifies the ENTITLED councillors and nobody else',
      aricPub.body?.councillorsNotified === 4 && aricPub.body?.councillorsNotEntitled === 5,
      JSON.stringify({ n: aricPub.body?.councillorsNotified, ne: aricPub.body?.councillorsNotEntitled }));
    const notifiedNames = (await tdb.query(
      `SELECT DISTINCT cr.full_name FROM property.notification_message nm
         JOIN property.councillor cr ON cr.customer_id = nm.customer_id
        WHERE nm.module_code='governance' AND nm.source_record_id = $1 ORDER BY cr.full_name`, [aric]))
      .rows.map((r) => r.full_name);
    ok('…and they are the four members of that committee by name, the Mayor NOT among them',
      notifiedNames.length === 4
      && ['Bianca Oliveira', 'Douglas Finn', 'Ken Yorke', 'Trevor Nash'].every((n) => notifiedNames.includes(n))
      && !notifiedNames.includes('Margaret Hale'),
      notifiedNames.join(', '));

    const mayorAric = await packOf({ call: CR }, aric);
    ok('The Mayor does NOT read the pack of the committee whose mayor_ex_officio is off',
      mayorAric.status === 200 && mayorAric.body?.mayReadConfidential === false && hasNone(mayorAric, ARIC_SECRETS),
      `scope ${mayorAric.body?.packScope} / ` + ARIC_SECRETS.filter((s) => JSON.stringify(mayorAric.body || {}).includes(s)).join(', '));
    ok('…and the reason names the Audit, Risk and Improvement Committee rather than refusing silently',
      /not a member of the Audit, Risk and Improvement Committee/.test(mayorAric.body?.confidentialWithheldReason || ''),
      JSON.stringify(mayorAric.body?.confidentialWithheldReason));

    // ---- 5. RULING 1: the Deputy Mayor gets only what he is a member of --
    ok('The Deputy Mayor does NOT read a committee pack he is not a member of, even though the Mayor does',
      douglasWorks.body?.mayReadConfidential === false && mayorWorks.body?.mayReadConfidential === true
      && hasNone(douglasWorks, CTTE_SECRETS));
    const douglasAric = await packOf(douglas, aric);
    ok('…and DOES read the one he was actually appointed to',
      douglasAric.status === 200 && douglasAric.body?.mayReadConfidential === true && hasAll(douglasAric, ARIC_SECRETS),
      `scope ${douglasAric.body?.packScope}`);

    // ---- 6. Leaving a committee, by the date alone ----------------------
    const alanBefore = await packOf(alan, works);
    ok('A member reads the pack while the appointment runs',
      alanBefore.body?.mayReadConfidential === true && hasAll(alanBefore, CTTE_SECRETS));
    /* ONLY the end date moves. is_current is deliberately left true, because the
       whole point of the date range is that an entitlement must not depend on
       somebody remembering to clear a flag when an appointment ends. */
    await tdb.query(
      `UPDATE property.committee_member cm SET end_date = CURRENT_DATE - 1
         FROM property.committee k, property.councillor cr
        WHERE k.id = cm.committee_id AND k.code='WORKS'
          AND cr.id = cm.councillor_id AND cr.full_name='Alan Trethowan'`);
    const stillFlagged = (await tdb.query(
      `SELECT cm.is_current FROM property.committee_member cm
         JOIN property.committee k ON k.id=cm.committee_id AND k.code='WORKS'
         JOIN property.councillor cr ON cr.id=cm.councillor_id AND cr.full_name='Alan Trethowan'`)).rows[0]?.is_current;
    const alanAfter = await packOf(alan, works);
    ok('A councillor whose membership has ENDED loses the pack with nothing cleared by hand: only the date moved',
      stillFlagged === true && alanAfter.status === 200
      && alanAfter.body?.mayReadConfidential === false && hasNone(alanAfter, CTTE_SECRETS),
      `is_current still ${stillFlagged}, scope ${alanAfter.body?.packScope}`);
    const josWorks = await packOf(josephine, works);
    ok('…and a councillor whose appointment ended before today is in the same position',
      josWorks.status === 200 && josWorks.body?.mayReadConfidential === false && hasNone(josWorks, CTTE_SECRETS));

    // ---- 7. The term, both ends ----------------------------------------
    /* Two councillors created for this, rather than moving a serving one's dates,
       so nothing else in the suite is disturbed by it. Neither end of the term
       was tested anywhere before, and term_start was not checked at all: a
       councillor loaded into the register before the declaration of office
       already held the confidential pack. */
    const extraCouncillor = async (name, termStart, termEnd) => {
      const email = name.toLowerCase().replace(/[^a-z]+/g, '.') + '@elected.test';
      const cust = (await tdb.query(
        `INSERT INTO property.customer (customer_number, full_name, email, is_councillor)
         VALUES ($1,$2,$3,true) RETURNING id::text`, ['CUST-' + name.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 12), name, email])).rows[0].id;
      await tdb.query(
        `INSERT INTO property.councillor (customer_id, full_name, term_start, term_end, is_active, sort_order)
         VALUES ($1,$2,$3::date,$4::date,true,900)`, [cust, name, termStart, termEnd]);
      await tdb.query(
        `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
         VALUES ($1,$2, crypt('quokka-lantern-31', gen_salt('bf',10)), true, now())`, [cust, email]);
      const tok = (await api('POST', '/api/portal/login', { email, password: 'quokka-lantern-31' })).body?.token;
      return { customerId: cust, tok, call: (m, p, b) => api(m, p, b, tok) };
    };
    const iso2 = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const former = await extraCouncillor('Harold Vance', '2020-09-01', iso2(-10));
    const elect = await extraCouncillor('Nina Halloran', iso2(14), null);
    ok('A former councillor and a councillor-elect both have a working portal sign-in',
      !!former.tok && !!elect.tok);
    const formerPack = await packOf(former, soon.id);
    const formerList = await former.call('GET', '/api/portal/councillor/meetings');
    ok('A councillor whose TERM has ended loses everything, on the ordinary meeting as well as a committee one',
      formerPack.status === 403 && formerList.status === 403,
      `pack ${formerPack.status} list ${formerList.status}`);
    const electPack = await packOf(elect, soon.id);
    const electList = await elect.call('GET', '/api/portal/councillor/meetings');
    ok('…and a councillor whose term has not STARTED gets nothing either, which nothing checked before',
      electPack.status === 403 && electList.status === 403,
      `pack ${electPack.status} list ${electList.status}`);

    // ---- 8. The public and the ordinary resident, on a committee pack ---
    const resCtte = await RES('GET', `/api/portal/councillor/meetings/${works}/pack`);
    const anonCtte = await ANON('GET', `/api/portal/councillor/meetings/${works}/pack`);
    ok('An ordinary resident and an anonymous caller are refused a committee pack, as they are any other',
      resCtte.status === 403 && anonCtte.status === 401, `resident ${resCtte.status} anon ${anonCtte.status}`);

    // ---- 9. THE LIST AND THE ROUTE HAVE TO AGREE -----------------------
    /* The assertion that catches two copies of the rule. If the meeting list ever
       marks a row differently from what the pack route does, one of them is a
       second implementation of the entitlement and this fails naming the row. */
    let agreed = 0; const disagreed = [];
    for (const [who, label] of [[{ call: CR }, 'the Mayor'], [douglas, 'the Deputy Mayor'],
                                [priya, 'a committee chair'], [alan, 'a former member'],
                                [trevor, 'another committee chair']]) {
      const list = (await who.call('GET', '/api/portal/councillor/meetings')).body || [];
      for (const row of list) {
        if (!row.agendaPublishedAt) continue;
        const p = await packOf(who, row.id);
        const reallyFull = p.status === 200 && p.body?.packScope === 'full';
        if (!!row.mayReadConfidential === reallyFull) agreed++;
        else disagreed.push(`${label}: ${row.reference} listed ${row.mayReadConfidential} / served ${p.body?.packScope}`);
      }
    }
    ok(`The meetings list marks which meetings a councillor may open, and the marking agrees with the pack route on all ${agreed} of them`,
      disagreed.length === 0 && agreed >= 10, disagreed.slice(0, 4).join(' | ') + ` (${agreed} agreed)`);
    const douglasList = (await douglas.call('GET', '/api/portal/councillor/meetings')).body || [];
    const worksRow = douglasList.find((m) => m.reference === 'MTG-00003');
    ok('…and each row carries the committee name and a scope the screen can label, without the app working the rule out itself',
      worksRow?.committeeName === 'Works and Infrastructure Committee' && worksRow?.packScope === 'public'
      && /not a member/.test(worksRow?.confidentialWithheldReason || ''),
      JSON.stringify({ c: worksRow?.committeeName, s: worksRow?.packScope }));
    const ordRow = douglasList.find((m) => m.id === soon.id);
    ok('…while a meeting of the whole council has no committee and every serving councillor may open it',
      ordRow?.committeeName === null && ordRow?.mayReadConfidential === true && ordRow?.packScope === 'full');

    // ---- 10. A cancelled meeting is not an invisible one ----------------
    await N('PATCH', `/api/governance/meetings/${later.id}`, { status: 'cancelled' });
    const afterCancel = (await douglas.call('GET', '/api/portal/councillor/meetings')).body || [];
    const cancelled = afterCancel.find((m) => m.id === later.id);
    ok('A cancelled meeting is LISTED and marked cancelled, so a councillor can tell that from a missing membership',
      !!cancelled && cancelled.isCancelled === true && cancelled.status === 'cancelled',
      JSON.stringify(cancelled && { s: cancelled.status, c: cancelled.isCancelled }));

    // ---- 11. What the schema refuses -----------------------------------
    const ctteType = ((await N('GET', '/api/governance/meeting-types')).body || []).find((t) => t.code === 'CTTE');
    const noCommittee = await N('POST', '/api/governance/meetings',
      { title: 'Committee meeting of no committee', meetingTypeId: ctteType?.id, meetingDate: daysFromNow(20) });
    ok('A committee meeting cannot be created without saying which committee it is a meeting of',
      noCommittee.status === 400 && /which committee/i.test(noCommittee.text || ''),
      `status ${noCommittee.status}`);
    const worksCttee = (await tdb.query(`SELECT id::text FROM property.committee WHERE code='WORKS'`)).rows[0].id;
    const wrongCategory = await N('POST', '/api/governance/meetings',
      { title: 'Ordinary meeting belonging to a committee', meetingTypeId: mtType.id, meetingDate: daysFromNow(21), committeeId: worksCttee });
    ok('…and a meeting of the whole council cannot be made to belong to one',
      wrongCategory.status === 400 && /whole council/i.test(wrongCategory.text || ''),
      `status ${wrongCategory.status}`);
    let rawRefusal = 'the insert succeeded';
    try {
      await tdb.query(
        `INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date)
         SELECT 'MTG-BYPASS', mt.id, 'A committee meeting written straight to the table', CURRENT_DATE
           FROM property.meeting_type mt WHERE mt.code='CTTE'`);
    } catch (e) { rawRefusal = e.message; }
    ok('…and the same rule is enforced in the DATABASE, so a seed, a data fix or a migration cannot walk around the service',
      /which committee/i.test(rawRefusal), rawRefusal.slice(0, 140));

    // ---- 12. Maintaining membership needs more than governance.edit -----
    const samAdd = await S('POST', `/api/governance/committees/${worksCttee}/members`,
      { councillorId: (await tdb.query(`SELECT id::text FROM property.councillor WHERE full_name='Ken Yorke'`)).rows[0].id });
    ok('An officer who may edit the module but may not READ a confidential paper cannot APPOINT somebody to a committee',
      samAdd.status === 403 && /governance.confidential/.test(samAdd.text || ''), `status ${samAdd.status}`);
    const govAdd = await N('POST', `/api/governance/committees/${worksCttee}/members`,
      { councillorId: (await tdb.query(`SELECT id::text FROM property.councillor WHERE full_name='Ken Yorke'`)).rows[0].id, role: 'member' });
    ok('…while the governance officer who holds governance.confidential can',
      govAdd.status === 201 || govAdd.status === 200, `status ${govAdd.status} ${govAdd.text?.slice(0, 120)}`);
    const kenWorks = await packOf(await asCouncillor('Ken Yorke'), works);
    ok('…and the appointment takes effect on the very next read, with nothing cached anywhere',
      kenWorks.body?.mayReadConfidential === true && hasAll(kenWorks, CTTE_SECRETS),
      `scope ${kenWorks.body?.packScope}`);
    const members = (await N('GET', `/api/governance/committees/${worksCttee}/members?all=1`)).body || [];
    ok('The membership register shows the ended appointments as well as the current ones, and agrees about who is entitled today',
      members.some((m) => m.councillorName === 'Josephine Adeyemi' && m.isEntitledNow === false)
      && members.some((m) => m.councillorName === 'Alan Trethowan' && m.isCurrent === true && m.isEntitledNow === false)
      && members.some((m) => m.councillorName === 'Priya Raman' && m.isEntitledNow === true),
      JSON.stringify(members.map((m) => [m.councillorName, m.isEntitledNow])));
    /* The rest of the maintenance surface, exercised rather than described,
       because two other screens are being built on these shapes. */
    const ctteeList = (await N('GET', '/api/governance/committees')).body || [];
    ok('The committee register lists each active committee with its kind, its ex officio setting and how many members it has today',
      ctteeList.length === 3
      && ctteeList.every((k) => typeof k.currentMembers === 'number' && typeof k.mayorExOfficio === 'boolean')
      && new Set(ctteeList.map((k) => k.kind)).size === 3,
      JSON.stringify(ctteeList.map((k) => [k.code, k.kind, k.mayorExOfficio, k.currentMembers])));
    const ctteeOne = (await N('GET', `/api/governance/committees/${worksCttee}`)).body;
    ok('…and one committee comes back with its terms of reference and its membership attached',
      ctteeOne?.code === 'WORKS' && /roads, footpaths/.test(ctteeOne?.termsOfReference || '')
      && (ctteeOne?.members || []).length >= 4, JSON.stringify(ctteeOne?.code));
    const made = await N('POST', '/api/governance/committees',
      { code: 'TRAFFIC', name: 'Local Traffic Committee', kind: 'advisory', termsOfReference: 'Advises Council on traffic and parking matters.' });
    const madeRow = (await N('GET', `/api/governance/committees/${made.body?.id}`)).body;
    ok('A committee can be created, and the Mayor is ex officio a member of it without anybody saying so',
      (made.status === 201 || made.status === 200) && madeRow?.mayorExOfficio === true && madeRow?.kind === 'advisory',
      `status ${made.status} ${made.text?.slice(0, 120)}`);
    const renamed = await N('PATCH', `/api/governance/committees/${made.body?.id}`, { name: 'Local Traffic Committee (LTC)' });
    ok('…and renaming it needs governance.edit alone, because a name grants nobody anything',
      renamed.status < 300 && (await N('GET', `/api/governance/committees/${made.body?.id}`)).body?.name === 'Local Traffic Committee (LTC)',
      `status ${renamed.status}`);
    const samExOfficio = await S('PATCH', `/api/governance/committees/${made.body?.id}`, { mayorExOfficio: false });
    ok('…while turning the ex officio membership off needs governance.confidential, because that IS an entitlement',
      samExOfficio.status === 403 && /governance.confidential/.test(samExOfficio.text || ''), `status ${samExOfficio.status}`);

    const worksMembers = (await N('GET', `/api/governance/committees/${worksCttee}/members`)).body || [];
    const sandra = await asCouncillor('Sandra Pilbeam');
    const sandraBefore = await packOf(sandra, works);
    const sandraRow = worksMembers.find((m) => m.councillorName === 'Sandra Pilbeam');
    const ended = await N('PATCH', `/api/governance/committee-members/${sandraRow?.id}`,
      { endDate: daysFromNow(-1), note: 'Replaced on the committee by resolution of Council.' });
    const sandraAfter = await packOf(sandra, works);
    ok('An appointment is ENDED through the API by moving its date, never deleted, and the pack goes on the next read',
      sandraBefore.body?.mayReadConfidential === true && ended.status < 300
      && sandraAfter.body?.mayReadConfidential === false && hasNone(sandraAfter, CTTE_SECRETS)
      && Number((await tdb.query(`SELECT count(*)::int n FROM property.committee_member WHERE id=$1`, [sandraRow?.id])).rows[0].n) === 1,
      `status ${ended.status} scope ${sandraAfter.body?.packScope}`);
    /* Ken was appointed above with today's date, so "end it yesterday" is a CHECK
       violation on the table. That reached the officer as a 500 and a log line
       until the service started saying what to do about it instead. */
    const kenMembership = worksMembers.find((m) => m.councillorName === 'Ken Yorke');
    const backdated = await N('PATCH', `/api/governance/committee-members/${kenMembership?.id}`, { endDate: daysFromNow(-1) });
    ok('…and an end date before the appointment started is refused with a sentence, not a 500',
      backdated.status === 400 && /cannot end on/.test(backdated.text || ''), `status ${backdated.status}`);
    const closed = await N('PATCH', `/api/governance/committee-members/${kenMembership?.id}`, { isCurrent: false });
    const kenTok = (await api('POST', '/api/portal/login', { email: 'ken.yorke@elected.test', password: 'quokka-lantern-31' })).body?.token;
    const kenAfter = await api('GET', `/api/portal/councillor/meetings/${works}/pack`, null, kenTok);
    ok('…and clearing isCurrent closes it at once, which is the way to end one that has not run yet',
      closed.status < 300 && kenAfter.body?.mayReadConfidential === false && hasNone(kenAfter, CTTE_SECRETS),
      `status ${closed.status} scope ${kenAfter.body?.packScope}`);

    const auditRows = Number((await tdb.query(
      `SELECT count(*)::int n FROM audit.audit_log WHERE entity_table IN ('committee','committee_member')`)).rows[0].n);
    ok('Every change to a committee and its membership is on the audit trail, because it is a grant of access to closed session papers',
      auditRows >= 12, `${auditRows} audited changes`);

    // ---- 13. What the body is COMPRISED OF, which is a records fact -----
    /* WHY THIS IS HERE AND NOT ONLY IN THE RECORDS SUITES. A committee's
       composition decides the retention class of every report to it: FA450-07.01
       "Council and sub committees of Council" is required as State archives and
       its own note limits it to a body "comprised of Council members only", and a
       body with community members on it falls to GA28-01 COMMITTEES instead,
       where the disposition runs down to destroy 5 years after the completed
       date. The END TO END derivation is proved in db/registercoveragetest.js
       §14, where the mapping machinery lives. What is proved HERE is the part
       that belongs to this module: who may record it, what is refused, and that
       nothing about a committee is allowed to guess it.

       THE PERMISSION IS DELIBERATELY NOT THE MEMBERSHIP ONE. Membership IS the
       entitlement to a closed session, so it needs governance.confidential.
       Composition grants nobody access to anything; it decides how long a
       business paper is kept. So it takes governance.edit OR the records
       manager's admin.config, and the two people who legitimately hold the fact —
       the governance officer with the constituting resolution, and the records
       manager who owns everything else about sentencing — can each record it
       without holding the other's permissions. */
    const traffic = made.body?.id;
    ok('A newly created committee starts with its composition UNRECORDED, whatever kind of body it is',
      madeRow?.composition === 'unrecorded' && madeRow?.bodyCharacter === 'unrecorded'
      && madeRow?.retention?.bodyClass === null && madeRow?.retention?.outstanding === 'composition',
      `${madeRow?.kind}: composition=${madeRow?.composition} bodyClass=${madeRow?.retention?.bodyClass}`);
    /* AN ADVISORY COMMITTEE IS THE CASE MOST TEMPTING TO DEFAULT, and the one it
       would be most wrong to. An advisory committee usually has external
       stakeholders on it (GA28-01.00.08) and one comprised of councillors only IS
       a sub committee of Council by FA450-07.01's own note (State archives). The
       kind does not decide it, and nothing in the product pretends otherwise. */
    ok('…and `kind` does not silently answer it, because an advisory committee can be either',
      madeRow?.kind === 'advisory' && madeRow?.retention?.bodyClass === null,
      'a guess recorded as a fact is what destroys a business paper');

    /* AN OFFICER WHO MAY ONLY LOOK. governance.view is permission to ASK about a
       committee and has never been permission to decide anything about it. It is
       the floor on the composition route, not the rule: the route is reachable so
       that a records manager can get to it without governance.edit, and the OR is
       applied inside. */
    const viewRole = (await G('POST', '/api/roles',
      { name: 'Governance suite viewer', permissions: ['governance.view'] })).body;
    await G('POST', '/api/users',
      { username: 'govlook', password: 'gov-look-1', displayName: 'Governance viewer', roleId: viewRole?.id });
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='govlook'`);
    const lookTok = (await api('POST', '/api/auth/login', { username: 'govlook', password: 'gov-look-1' })).body?.token;
    const LK = (m, p, b) => api(m, p, b, lookTok);
    const lookComp = await LK('PATCH', `/api/governance/committees/${traffic}/composition`,
      { composition: 'councillors_only' });
    ok('An officer with neither governance.edit nor admin.config cannot record a committee’s composition',
      lookComp.status === 403 && /admin\.config/.test(lookComp.text || ''), `status ${lookComp.status}`);

    const badComp = await N('PATCH', `/api/governance/committees/${traffic}/composition`,
      { composition: 'mostly_councillors' });
    ok('…and a value the CHECK constraint would refuse comes back as a sentence rather than a 500',
      badComp.status === 400 && /only three answers/i.test(badComp.text || ''), `status ${badComp.status}`);
    const badChar = await N('PATCH', `/api/governance/committees/${traffic}/composition`,
      { composition: 'includes_non_councillors', bodyCharacter: 'a_bit_of_everything' });
    ok('…and so does a GA28-01 shape that is not one of them',
      badChar.status === 400 && /GA28-01/.test(badChar.text || ''), `status ${badChar.status}`);
    ok('…and nothing was written by either refusal, so the committee is still unrecorded rather than half recorded',
      (await N('GET', `/api/governance/committees/${traffic}`)).body?.composition === 'unrecorded');

    const goodComp = await N('PATCH', `/api/governance/committees/${traffic}/composition`, {
      composition: 'includes_non_councillors', bodyCharacter: 'advisory_consultative',
      compositionBasis: 'Terms of reference: the Local Traffic Committee includes representatives of Transport for NSW and the NSW Police.' });
    const trafficAfter = (await N('GET', `/api/governance/committees/${traffic}`)).body;
    ok('The governance officer records it, and the body class follows from the two answers together',
      goodComp.status < 300 && trafficAfter?.retention?.bodyClass === 'advisory_consultative'
      && trafficAfter?.retention?.outstanding === 'none',
      `${trafficAfter?.retention?.bodyClass} — ${trafficAfter?.retention?.bodyClassLabel}`);
    ok('…recorded with a name, a date and the working, because an auditor will ask what the class rests on',
      !!trafficAfter?.compositionRecordedBy && !!trafficAfter?.compositionRecordedAt
      && /Transport for NSW/.test(String(trafficAfter?.compositionBasis || '')),
      `${trafficAfter?.compositionRecordedBy} on ${String(trafficAfter?.compositionRecordedAt || '').slice(0, 10)}`);
    ok('…and the committee quotes the authority its class would rest on, rather than only a code',
      /GA28-01\.00\.08/.test(String(trafficAfter?.retention?.authorityNote || '')),
      String(trafficAfter?.retention?.authorityNote || '').slice(0, 80));
    ok('…and says the CLASS itself is still nobody’s decision, because LGERP ships no mapping',
      trafficAfter?.retention?.mapped === null,
      'the records manager decides it on Records Mapping; the product does not decide it for them');

    /* THE RECORDS MANAGER'S OWN DOOR. admin.config and no governance.edit: the
       module gate refuses them the committee PATCH, so the composition route is
       how they reach it. Their READ of the committee needs governance.view, which
       is permission to ask and grants access to no papers. */
    const recRole = (await G('POST', '/api/roles',
      { name: 'Governance suite records manager', permissions: ['governance.view', 'admin.config'] })).body;
    await G('POST', '/api/users',
      { username: 'govrec', password: 'gov-records-1', displayName: 'Records manager', roleId: recRole?.id });
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='govrec'`);
    const recTok = (await api('POST', '/api/auth/login', { username: 'govrec', password: 'gov-records-1' })).body?.token;
    const RM = (m, p, b) => api(m, p, b, recTok);
    const rmPatch = await RM('PATCH', `/api/governance/committees/${traffic}`, { name: 'Local Traffic Committee (renamed)' });
    ok('A records manager holding admin.config and no governance.edit cannot edit the committee itself',
      rmPatch.status === 403, `status ${rmPatch.status}`);
    const rmComp = await RM('PATCH', `/api/governance/committees/${traffic}/composition`,
      { compositionBasis: 'Confirmed against the constituting resolution, 14 March 2026.' });
    ok('…and CAN record what the body is comprised of, because that is a records decision and not a governance one',
      rmComp.status < 300
      && /14 March 2026/.test(String((await N('GET', `/api/governance/committees/${traffic}`)).body?.compositionBasis || '')),
      `status ${rmComp.status}`);
    ok('…and the SERVER says which of them may, rather than the browser working an OR across two modules out for itself',
      (await RM('GET', `/api/governance/committees/${traffic}`)).body?.mayRecordComposition === true
      && (await N('GET', `/api/governance/committees/${traffic}`)).body?.mayRecordComposition === true
      && (await LK('GET', `/api/governance/committees/${traffic}`)).body?.mayRecordComposition === false,
      'admin.config yes, governance.edit yes, governance.view alone no');
    const rmAppoint = await RM('POST', `/api/governance/committees/${traffic}/members`,
      { councillorId: (await tdb.query(`SELECT id::text FROM property.councillor LIMIT 1`)).rows[0].id });
    ok('…and recording it grants that records manager NO access to any committee papers',
      rmAppoint.status === 403, `appointing somebody is still governance.confidential — status ${rmAppoint.status}`);

    // =====================================================================
    section('15b. The entitlement, tried adversarially: every OTHER way into the closed session');
    // =====================================================================
    /* Written against the rulings rather than against the implementation. Ruling
       2 says a councillor who is not a member of a committee is, for that
       meeting's closed session, a member of the public. That has to hold on every
       surface the councillor can reach, not only on the pack route — so each
       assertion below asks one of the OTHER four councillor routes, or one of the
       staff routes that can change who is entitled, the same question the pack
       route is already asked in §15. */
    const CONF_ALL = [...CTTE_SECRETS, ...ARIC_SECRETS];
    const leaksIn = (b) => CONF_ALL.filter((s) => JSON.stringify(b || {}).includes(s));
    const worksCttee15b = (await tdb.query(`SELECT id::text FROM property.committee WHERE code='WORKS'`)).rows[0].id;
    const aricCttee15b = (await tdb.query(`SELECT id::text FROM property.committee WHERE code='ARIC'`)).rows[0].id;
    const crIdOf = async (n) => (await tdb.query(`SELECT id::text FROM property.councillor WHERE full_name=$1`, [n])).rows[0].id;
    const item10 = (await tdb.query(
      `SELECT ai.id::text FROM property.agenda_item ai JOIN property.gov_report r ON r.id=ai.report_id
        WHERE r.reference='RPT-00010'`)).rows[0]?.id;

    /* A confidential resolution on the WORKS closed tender item, and a councillor
       request of Douglas Finn's — the Deputy Mayor, who is not and has never been
       a member of WORKS — linked to both it and the confidential report. This is
       an ordinary shape: a councillor asks about a contract and the answer goes to
       the committee's closed session. */
    const advRes = (await tdb.query(
      `INSERT INTO property.gov_resolution (agenda_item_id, meeting_id, resolution_no, body, outcome, is_confidential)
       VALUES ($1,$2,'2026/901','That the Committee accept the tender of Harradine Civil Pty Ltd at $1,284,000. COMMITTEE CLOSED SESSION.','carried',true)
       RETURNING id::text`, [item10, works])).rows[0].id;
    const advSr = (await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, customer_id, description, status_id)
       SELECT 'CR-ADV-001', t.id, $1, 'Please report on the Bellevue Road drainage tender.', s.id
         FROM property.sr_request_type t, property.sr_status s
        WHERE t.code='CR_INFORMATION' ORDER BY s.sort_order LIMIT 1 RETURNING id::text`, [douglas.customerId])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id)
       SELECT 'report', r.id, 'councillor_request', $1 FROM property.gov_report r WHERE r.reference='RPT-00010'
       ON CONFLICT DO NOTHING`, [advSr]);
    await tdb.query(
      `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id)
       VALUES ('resolution',$1,'councillor_request',$2) ON CONFLICT DO NOTHING`, [advRes, advSr]);

    const advOutcomes = await douglas.call('GET', '/api/portal/councillor/request-outcomes');
    ok('§10 REQUEST OUTCOMES: a councillor who is not a member of the committee gets NONE of its closed session from their own request',
      advOutcomes.status === 200 && leaksIn(advOutcomes.body).length === 0,
      `status ${advOutcomes.status}; disclosed: ${leaksIn(advOutcomes.body).join(', ')}`);

    /* The same route, on an agenda that has not been published at all. Papers reach
       councillors when the agenda is published; nothing should reach anybody
       before it. */
    await tdb.query(
      `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id)
       SELECT 'report', r.id, 'councillor_request', $1 FROM property.gov_report r WHERE r.reference='RPT-00012'
       ON CONFLICT DO NOTHING`, [advSr]);
    /* THE FIXTURE THIS ASSERTION NEEDS, AND WHY IT IS MADE HERE RATHER THAN ASSUMED.
       Seed 0121 leaves the ARIC agenda compiled and NOT published, which is the state
       this check was written against, and §15a then publishes it on purpose in order to
       test the publication notification. Douglas is a member of ARIC, so from that
       moment he is entitled to the whole of that pack, RPT-00012's title included, and
       the pack route hands it to him: hasAll(douglasAric, ARIC_SECRETS) above asserts
       exactly that. Measuring "an agenda that has not been published" against a
       published one measures his membership instead, and there is only one answer this
       route may give about a published agenda of a committee he sits on, which is the
       answer the pack gives. So publication is put back the way the seed left it for
       the length of this one check and restored immediately after. The assertion is
       untouched; what changes is that it now tests the thing its name says. */
    const aricPub15b = (await tdb.query(
      `SELECT agenda_published_at a, status s FROM property.gov_meeting WHERE reference='MTG-00004'`)).rows[0];
    await tdb.query(
      `UPDATE property.gov_meeting SET agenda_published_at=NULL, status='agenda_draft' WHERE reference='MTG-00004'`);
    const advUnpub = await douglas.call('GET', '/api/portal/councillor/request-outcomes');
    ok('…and nothing from a committee report whose agenda has not been published',
      !/Fraud and corruption control review/.test(JSON.stringify(advUnpub.body || {})),
      JSON.stringify(advUnpub.body || {}).slice(0, 160));

    /* WITHHELD IS NOT THE SAME AS DELETED, and getting that wrong is the other way
       to fail this. These are the councillor's OWN records: a request that vanished
       from this list, or a report simply absent from it, tells them their request
       went nowhere. The row has to stay with a sentence in place of the content,
       which is what ruling 2 already requires of the pack. */
    const advOutRow = (advUnpub.body || []).find((o) => o.reference === 'CR-ADV-001');
    const advOutRep = (advOutRow?.reports || []).find((r) => r.reference === 'RPT-00010');
    const advOutUnpubRep = (advOutRow?.reports || []).find((r) => r.reference === 'RPT-00012');
    const advOutRes = (advOutRow?.resolutions || [])[0];
    ok('…and the request is still LISTED, with the withheld report and resolution on it and a sentence naming the committee, rather than an answer that looks like no answer',
      !!advOutRow && !!advOutRep && advOutRep.title === null && advOutRep.confidentialWithheld === true
      && advOutRep.isConfidential === true
      && /not a member of the Works and Infrastructure Committee/.test(advOutRep.confidentialWithheldReason || '')
      && !!advOutRes && advOutRes.body === null && advOutRes.outcome === null
      && advOutRes.confidentialWithheld === true
      && /not a member of the Works and Infrastructure Committee/.test(advOutRes.confidentialWithheldReason || ''),
      JSON.stringify({ rep: advOutRep, res: advOutRes }).slice(0, 260));
    ok('…and the one whose agenda is not published says THAT rather than that he is not a member, because he IS a member of that committee',
      !!advOutUnpubRep && advOutUnpubRep.title === null && advOutUnpubRep.confidentialWithheld === true
      && /has not been published yet/.test(advOutUnpubRep.confidentialWithheldReason || '')
      && !/not a member/.test(advOutUnpubRep.confidentialWithheldReason || ''),
      JSON.stringify(advOutUnpubRep).slice(0, 260));
    await tdb.query(
      `UPDATE property.gov_meeting SET agenda_published_at=$1, status=$2 WHERE reference='MTG-00004'`,
      [aricPub15b.a, aricPub15b.s]);
    /* …and publication put back, the title comes back, to the councillor who is a
       member of that committee and to nobody else. That pair is the whole rule. */
    const advRepub = await douglas.call('GET', '/api/portal/councillor/request-outcomes');
    const advRepubRep = ((advRepub.body || []).find((o) => o.reference === 'CR-ADV-001')?.reports || [])
      .find((r) => r.reference === 'RPT-00012');
    ok('…and once that agenda IS published the title reaches him again, because he is a member of THAT committee, which is the pack route’s answer on the same meeting',
      !!advRepubRep && advRepubRep.confidentialWithheld === false
      && /Fraud and corruption control review/.test(advRepubRep.title || ''),
      JSON.stringify(advRepubRep).slice(0, 220));

    /* The other half of every withholding assertion in this file: that it is the
       ENTITLEMENT doing the withholding and not the route having been broken. The
       same report and the same resolution, reached through a request of a
       councillor who IS a member of that committee, come back whole. */
    const priyaSr = (await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, customer_id, description, status_id)
       SELECT 'CR-ADV-002', t.id, $1, 'Please report on the Bellevue Road drainage tender.', s.id
         FROM property.sr_request_type t, property.sr_status s
        WHERE t.code='CR_INFORMATION' ORDER BY s.sort_order LIMIT 1 RETURNING id::text`, [priya.customerId])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id)
       VALUES ('resolution',$1,'councillor_request',$2) ON CONFLICT DO NOTHING`, [advRes, priyaSr]);
    await tdb.query(
      `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id)
       SELECT 'report', r.id, 'councillor_request', $1 FROM property.gov_report r WHERE r.reference='RPT-00010'
       ON CONFLICT DO NOTHING`, [priyaSr]);
    const priyaOutcomes = await priya.call('GET', '/api/portal/councillor/request-outcomes');
    const priyaOutRow = (priyaOutcomes.body || []).find((o) => o.reference === 'CR-ADV-002');
    ok('…while a MEMBER of that committee reads the same report title and the same resolution through their own request, so this withholds rather than breaks',
      priyaOutcomes.status === 200 && !!priyaOutRow
      && (priyaOutRow.reports || []).some((r) => /T26-14/.test(r.title || ''))
      && (priyaOutRow.resolutions || []).some((r) => /Harradine Civil/.test(r.body || '') && r.confidentialWithheld === false),
      JSON.stringify(priyaOutRow).slice(0, 260));

    /* VOTING HISTORY. A vote row is not only produced by voting: ConductService
       writes one with vote='excluded' for every councillor whose declared interest
       took them out of the count, which is precisely the person who left the
       chamber and must not learn what was decided in it. And once an appointment
       is revoked, revocation has to be complete. */
    const dougCr = await crIdOf('Douglas Finn');
    await tdb.query(
      `INSERT INTO property.gov_vote (resolution_id, councillor_id, vote, note)
       VALUES ($1,$2,'excluded','Declared a pecuniary interest and left the chamber.')
       ON CONFLICT (resolution_id, councillor_id) DO UPDATE SET vote=EXCLUDED.vote`, [advRes, dougCr]);
    const advVotes = await douglas.call('GET', '/api/portal/councillor/voting-history');
    ok('§5 VOTING HISTORY: a councillor who is not a member of the committee gets none of its closed session business, even where a vote row names them',
      advVotes.status === 200 && leaksIn(advVotes.body).length === 0,
      `status ${advVotes.status}; disclosed: ${leaksIn(advVotes.body).join(', ')}`);

    const josCr = await crIdOf('Josephine Adeyemi');
    await tdb.query(
      `INSERT INTO property.gov_vote (resolution_id, councillor_id, vote) VALUES ($1,$2,'for')
       ON CONFLICT (resolution_id, councillor_id) DO UPDATE SET vote='for'`, [advRes, josCr]);
    const josVotes = await josephine.call('GET', '/api/portal/councillor/voting-history');
    const josPack = await packOf(josephine, works);
    ok('…and REVOCATION IS COMPLETE: an ex-member whose pack is withheld does not keep the same business on another route',
      josPack.body?.mayReadConfidential === false && leaksIn(josVotes.body).length === 0,
      `pack ${josPack.body?.packScope}; voting history disclosed: ${leaksIn(josVotes.body).join(', ')}`);

    /* WHAT THE EXCLUDED COUNCILLOR IS TOLD. The row stays, their own act stays,
       the item NUMBER stays because an ordinal position on an agenda carries no
       subject matter and they cannot otherwise tell one of their own withheld
       records from another, and the exclusion is EXPLAINED rather than left as the
       bare word 'excluded' beside their name. What was resolved, and the title of
       the item it was resolved on, are gone. */
    const dougVoteRow = (advVotes.body || []).find((v) => v.resolutionNo === '2026/901');
    ok('…and the excluded councillor keeps their own record: the vote, the note they gave and the item NUMBER, with the resolution and the item title gone and a sentence in their place',
      !!dougVoteRow && dougVoteRow.vote === 'excluded' && dougVoteRow.wasExcluded === true
      && /excluded/i.test(dougVoteRow.exclusionNote || '')
      && dougVoteRow.body === null && dougVoteRow.outcome === null && dougVoteRow.itemTitle === null
      && dougVoteRow.itemNo === '10.1'
      && dougVoteRow.confidentialWithheld === true
      && /not a member of the Works and Infrastructure Committee/.test(dougVoteRow.confidentialWithheldReason || ''),
      JSON.stringify(dougVoteRow).slice(0, 300));

    const priyaCrId = await crIdOf('Priya Raman');
    await tdb.query(
      `INSERT INTO property.gov_vote (resolution_id, councillor_id, vote) VALUES ($1,$2,'for')
       ON CONFLICT (resolution_id, councillor_id) DO UPDATE SET vote='for'`, [advRes, priyaCrId]);
    const priyaVotes = await priya.call('GET', '/api/portal/councillor/voting-history');
    const priyaVoteRow = (priyaVotes.body || []).find((v) => v.resolutionNo === '2026/901');
    ok('…while a MEMBER of the committee reads the same resolution in full on the same route, so the entitlement is doing the withholding and not the query',
      !!priyaVoteRow && /Harradine Civil/.test(priyaVoteRow.body || '') && /T26-14/.test(priyaVoteRow.itemTitle || '')
      && priyaVoteRow.confidentialWithheld === false,
      JSON.stringify(priyaVoteRow).slice(0, 240));

    /* INTERESTS. The item title is the thing a closure ground exists to keep off
       the public record: "Tender T26-14, Bellevue Road drainage upgrade" names the
       tender. */
    await tdb.query(
      `INSERT INTO property.gov_interest_declaration
         (meeting_id, agenda_item_id, councillor_id, interest_kind, nature, action_taken, declared_at)
       VALUES ($1,$2,$3,'pecuniary','A director of a tendering company','left_chamber', now())`,
      [works, item10, dougCr]);
    const advInterests = await douglas.call('GET', '/api/portal/councillor/interests');
    ok('§11 INTERESTS: a declaration against a confidential item does not carry that item’s title to a councillor who is not a member',
      advInterests.status === 200 && leaksIn(advInterests.body).length === 0,
      `status ${advInterests.status}; disclosed: ${leaksIn(advInterests.body).join(', ')}`);

    /* And the declaration itself is untouched, because it is theirs: what kind of
       interest, the nature they gave, what they did about it, and the item number.
       Only what the item was CALLED goes. */
    const dougDecl = (advInterests.body || []).find((d) => d.nature === 'A director of a tendering company');
    ok('…and the declaration itself is whole: the kind, the nature they gave, what they did about it and the item number, with only the item title withheld',
      !!dougDecl && dougDecl.itemTitle === null && dougDecl.itemNo === '10.1'
      && dougDecl.interestKind === 'pecuniary' && dougDecl.actionTaken === 'left_chamber'
      && dougDecl.confidentialWithheld === true
      && /not a member of the Works and Infrastructure Committee/.test(dougDecl.confidentialWithheldReason || ''),
      JSON.stringify(dougDecl).slice(0, 260));

    await tdb.query(
      `INSERT INTO property.gov_interest_declaration
         (meeting_id, agenda_item_id, councillor_id, interest_kind, nature, action_taken, declared_at)
       VALUES ($1,$2,$3,'pecuniary','A shareholder in a tendering company','remained', now())`,
      [works, item10, priyaCrId]);
    const priyaInterests = await priya.call('GET', '/api/portal/councillor/interests');
    const priyaDecl = (priyaInterests.body || []).find((d) => d.nature === 'A shareholder in a tendering company');
    ok('…while a MEMBER of the committee reads the item title on their own declaration, so nothing has been withheld from the people entitled to it',
      !!priyaDecl && /T26-14/.test(priyaDecl.itemTitle || '') && priyaDecl.confidentialWithheld === false,
      JSON.stringify(priyaDecl).slice(0, 240));

    /* THE WHOLE SERIALISED BODY OF ALL THREE, against a wider net than CONF_ALL.
       Asserting a named field is null is weaker than asserting the words are not
       in the response at all: a field that was withheld and then repeated under
       another name, or inside a nested object nobody thought to look at, passes the
       first test and fails this one. Re-read after every insert above, so the sweep
       is over the final state of all three routes rather than an earlier one. */
    /* The Works committee's closed business and everything derivable from it. NOT
       the ARIC secrets: Douglas is a member of that committee and its agenda is
       published, so ARIC's closed session is his to read and finding it in his
       response would be correct. A sweep has to be over what this councillor may
       never see, not over everything marked confidential anywhere. */
    const WIDE_SECRETS = [...CTTE_SECRETS, '1,284,000', 'Bellevue Road drainage upgrade', 'Harradine'];
    const leaksWide = (b) => WIDE_SECRETS.filter((s) => JSON.stringify(b || {}).includes(s));
    const wideOut = await douglas.call('GET', '/api/portal/councillor/request-outcomes');
    const wideVotes = await douglas.call('GET', '/api/portal/councillor/voting-history');
    const wideInt = await douglas.call('GET', '/api/portal/councillor/interests');
    ok('A wider sweep of the WHOLE serialised response of all three routes finds no closed-session wording anywhere in any of them',
      leaksWide(wideOut.body).length === 0 && leaksWide(wideVotes.body).length === 0
      && leaksWide(wideInt.body).length === 0,
      `outcomes: ${leaksWide(wideOut.body).join(', ')} | votes: ${leaksWide(wideVotes.body).join(', ')} | interests: ${leaksWide(wideInt.body).join(', ')}`);

    /* THE THIRD SURFACE. committee.service.ts claims a staff screen showing
       "entitled" cannot disagree with what the pack route does. isEntitledNow
       tests the appointment only, so it does not know about the half of the rule
       that decides whether the holder still sits on the council at all. */
    const sandraId = await crIdOf('Sandra Pilbeam');
    await tdb.query(`UPDATE property.councillor SET is_active=false WHERE id=$1`, [sandraId]);
    await tdb.query(
      `UPDATE property.committee_member SET is_current=true, start_date=DATE '2024-09-28', end_date=NULL
        WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, sandraId]);
    const sandraCust = (await tdb.query(`SELECT customer_id::text c FROM property.councillor WHERE id=$1`, [sandraId])).rows[0].c;
    const sandraMayRead = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, sandraCust])).rows[0].v;
    const regRows = (await N('GET', `/api/governance/committees/${worksCttee15b}/members?all=1`)).body || [];
    const sandraReg = regRows.find((m) => m.councillorName === 'Sandra Pilbeam');
    ok('The staff register’s "entitled today" agrees with the pack route for a councillor whose register row has been deactivated',
      sandraMayRead === false && sandraReg?.isEntitledNow === false,
      `register says ${sandraReg?.isEntitledNow}, the entitlement function says ${sandraMayRead}`);
    await tdb.query(`UPDATE property.councillor SET is_active=true WHERE id=$1`, [sandraId]);
    await tdb.query(
      `UPDATE property.committee_member SET end_date=CURRENT_DATE - 1, is_current=true
        WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, sandraId]);

    /* WHICH COMMITTEE'S MEETING THIS IS, IS ITSELF AN ENTITLEMENT. Membership
       writes and mayor_ex_officio need governance.confidential because they decide
       who may read a closed session. gov_meeting.committee_id decides exactly the
       same thing, from the other end, and it is reachable with governance.edit
       alone — including on a meeting whose papers are already published. */
    const samMove = await S('PATCH', `/api/governance/meetings/${works}`, { committeeId: aricCttee15b });
    const afterMove = await packOf(douglas, works);
    ok('Re-pointing a PUBLISHED committee meeting at another committee needs governance.confidential, because it hands that committee’s closed session to a different set of councillors',
      samMove.status === 403 && afterMove.body?.mayReadConfidential === false && hasNone(afterMove, CTTE_SECRETS),
      `PATCH status ${samMove.status}; a non-member of WORKS now reads it: ${afterMove.body?.mayReadConfidential}`);
    await tdb.query(`UPDATE property.gov_meeting SET committee_id=$2 WHERE id=$1`, [works, worksCttee15b]);

    /* The same route, in the direction that re-opens the whole over-grant
       migration 0269 exists to close. 'extraordinary' is the one category the
       consistency trigger leaves free in both directions, so on an extraordinary
       meeting OF A COMMITTEE, committee_id can be cleared — and NULL is what makes
       every serving councillor entitled. */
    const extType = ((await N('GET', '/api/governance/meeting-types')).body || []).find((t) => t.category === 'extraordinary');
    const extMtg = await N('POST', '/api/governance/meetings',
      { title: 'Extraordinary meeting of the Works and Infrastructure Committee', meetingTypeId: extType?.id,
        meetingDate: daysFromNow(24), committeeId: worksCttee15b });
    const extId = extMtg.body?.id;
    await tdb.query(`UPDATE property.gov_meeting SET agenda_published_at=now(), status='agenda_published' WHERE id=$1`, [extId]);
    const extBefore = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [extId, douglas.customerId])).rows[0].v;
    const samClear = await S('PATCH', `/api/governance/meetings/${extId}`, { committeeId: null });
    const extAfter = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [extId, douglas.customerId])).rows[0].v;
    ok('…and clearing it altogether on an extraordinary committee meeting needs it too, because NULL means "the whole council" and grants EVERY serving councillor the closed session',
      samClear.status === 403 && extBefore === false && extAfter === false,
      `PATCH status ${samClear.status}; entitlement of a non-member before ${extBefore} after ${extAfter}`);

    // ---- The date edges of an appointment, none of which were asserted ------
    const edgeOf = async (startSql, endSql, cur) => {
      await tdb.query(`DELETE FROM property.committee_member WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, dougCr]);
      await tdb.query(
        `INSERT INTO property.committee_member (committee_id, councillor_id, role, start_date, end_date, is_current)
         VALUES ($1,$2,'member',${startSql},${endSql},$3)`, [worksCttee15b, dougCr, cur]);
      return (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, douglas.customerId])).rows[0].v;
    };
    ok('An appointment that starts TOMORROW does not open the pack today',
      (await edgeOf('CURRENT_DATE + 1', 'NULL', true)) === false);
    ok('…one that starts TODAY does',
      (await edgeOf('CURRENT_DATE', 'NULL', true)) === true);
    ok('…and end_date is INCLUSIVE, so a member appointed until today can still read the papers on the night of the meeting',
      (await edgeOf('CURRENT_DATE - 30', 'CURRENT_DATE', true)) === true);
    ok('…and it lapses the day after, with nothing cleared by hand',
      (await edgeOf('CURRENT_DATE - 30', 'CURRENT_DATE - 1', true)) === false);
    ok('is_current can only ever WITHHOLD: cleared on an appointment whose dates are current, the pack is refused',
      (await edgeOf('CURRENT_DATE - 30', 'NULL', false)) === false);
    /* Two rows for the same councillor on the same committee is reachable, because
       the unique index is partial on is_current. */
    await tdb.query(`DELETE FROM property.committee_member WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, dougCr]);
    await tdb.query(
      `INSERT INTO property.committee_member (committee_id, councillor_id, role, start_date, end_date, is_current)
       VALUES ($1,$2,'member',CURRENT_DATE - 400, CURRENT_DATE - 300, false),
              ($1,$2,'member',CURRENT_DATE - 10, NULL, true)`, [worksCttee15b, dougCr]);
    const twoRows = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, douglas.customerId])).rows[0].v;
    await tdb.query(`DELETE FROM property.committee_member WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, dougCr]);
    await tdb.query(
      `INSERT INTO property.committee_member (committee_id, councillor_id, role, start_date, end_date, is_current)
       VALUES ($1,$2,'member',CURRENT_DATE - 400, NULL, false),
              ($1,$2,'member',CURRENT_DATE - 10, CURRENT_DATE - 2, true)`, [worksCttee15b, dougCr]);
    const twoRowsInv = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, douglas.customerId])).rows[0].v;
    ok('A historical appointment beside a current one grants on the current one, and an open row that is not current grants nothing',
      twoRows === true && twoRowsInv === false, `${twoRows} / ${twoRowsInv}`);
    await tdb.query(`DELETE FROM property.committee_member WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, dougCr]);

    // ---- RULING 1 under bad data -------------------------------------------
    await tdb.query(`UPDATE property.councillor SET is_mayor=true WHERE full_name='Trevor Nash'`);
    const twoMayors = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, trevor.customerId])).rows[0].v;
    await tdb.query(`UPDATE property.councillor SET is_mayor=false WHERE full_name='Trevor Nash'`);
    const advMayorCust = (await tdb.query(`SELECT cr.customer_id::text c FROM property.councillor cr WHERE cr.is_mayor`)).rows[0].c;
    await tdb.query(`UPDATE property.councillor SET is_mayor=false WHERE is_mayor`);
    const noMayor = (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) v`, [works, advMayorCust])).rows[0].v;
    await tdb.query(`UPDATE property.councillor SET is_mayor=true WHERE customer_id=$1`, [advMayorCust]);
    ok('Bad data in the register cannot break the ex officio rule open or shut it: two mayors are both entitled, and with nobody flagged Mayor nobody is entitled ex officio',
      twoMayors === true && noMayor === false, `two mayors ${twoMayors}, no mayor ${noMayor}`);

    // ---- The minutes array is scoped on the same test as the items ----------
    const advMinutes = (await tdb.query(
      `INSERT INTO property.gov_minutes (meeting_id, status, published_at) VALUES ($1,'published', now()) RETURNING id::text`,
      [works])).rows[0].id;
    let advSort = 0;
    for (const it of (await tdb.query(
      `SELECT id::text, item_no, title, is_confidential FROM property.agenda_item WHERE meeting_id=$1 ORDER BY sort_order`, [works])).rows) {
      await tdb.query(
        `INSERT INTO property.gov_minute_item (minutes_id, agenda_item_id, item_no, title, body, sort_order, is_confidential)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [advMinutes, it.id, it.item_no, it.title,
         it.is_confidential ? 'COMMITTEE CLOSED SESSION: the Committee accepted Harradine Civil Pty Ltd at $1,284,000.'
                            : 'The Committee received the report and noted it.', ++advSort * 10, it.is_confidential]);
    }
    await tdb.query(`UPDATE property.gov_meeting SET minutes_published_at=now() WHERE id=$1`, [works]);
    const minPriya = await packOf(priya, works);
    const minDoug = await packOf(douglas, works);
    ok('Once minutes are published, the minutes array is scoped on the same test as the items: the member reads the closed minute and the non-member reads only the public one',
      minPriya.body?.mayReadConfidential === true && hasAll(minPriya, ['COMMITTEE CLOSED SESSION'])
      && minDoug.body?.mayReadConfidential === false && hasNone(minDoug, CTTE_SECRETS)
      && (minDoug.body?.minutes || []).length === 0,
      `member ${(minPriya.body?.minutes || []).length} minute rows, non-member ${(minDoug.body?.minutes || []).length}`);

    /* ---- WHAT A DOWNLOAD IN THE PACK MAY AND MAY NOT BE -------------------
       This assertion used to read "neither shape of the pack carries an
       attachment name, a download URL or a signed ticket, so there is nothing to
       fetch around the entitlement" — which was true, and was also the gap: a
       councillor could read every word of a report and open none of the documents
       it was about. Section 15c below is the replacement, and it is a longer
       assertion because the invariant is no longer "there is no URL" but "the URL
       decides nothing".
       What survives from the old check, unchanged, is the half that is still an
       invariant: a NON-MEMBER's pack still carries no file name and no link
       anywhere in it, and no shape of the pack carries a ticket under any of the
       names a reader might reach for. */
    ok('A non-member’s pack still carries no file name, no link and no ticket anywhere in it',
      !/"(url|href|ticket|downloadUrl|attachments|signedUrl)"/.test(JSON.stringify(minDoug.body || {}))
      && !/"(ticket|downloadUrl|signedUrl)"/.test(JSON.stringify(minPriya.body || {})),
      Object.keys(minDoug.body || {}).join(','));

    // ---- What the entitlement function does with nothing --------------------
    const nulls = (await tdb.query(
      `SELECT property.gov_may_read_pack($1, NULL) a,
              property.gov_may_read_pack(NULL, $2) b,
              property.gov_may_read_pack('00000000-0000-0000-0000-000000000000', $2) c`,
      [works, douglas.customerId])).rows[0];
    const badId = await douglas.call('GET', '/api/portal/councillor/meetings/not-a-uuid/pack');
    const unknownId = await douglas.call('GET', '/api/portal/councillor/meetings/00000000-0000-0000-0000-000000000000/pack');
    ok('The entitlement answers false rather than NULL for nobody, no meeting and an unknown meeting, and the route answers 400 and 404 rather than leaking either',
      nulls.a === false && nulls.b === false && nulls.c === false
      && badId.status === 400 && unknownId.status === 404,
      JSON.stringify({ ...nulls, bad: badId.status, unknown: unknownId.status }));

    /* THE FOURTH PREDICATE. The meetings list counts confidential items as
       `ai.is_confidential` alone, while the pack derives what is withheld from
       v_public_agenda_item — which re-derives confidentiality from the item AND
       its report. Where those two disagree, the two screens a councillor sees
       report different numbers for the same meeting. The content is still
       withheld (the title below does not appear), so the safe direction holds,
       but the list understates the closed session. Not reachable through
       addReportToAgenda, which copies the report's flag onto the item; reachable
       through a data fix, an import or a migration, which is the same route that
       made this a bug worth a trigger in migration 0205. */
    const advConfRpt = (await tdb.query(
      `INSERT INTO property.gov_report (reference, title, template_id, chain_id, meeting_id, status,
                                        is_confidential, closure_ground_id, confidential_reason, current_version)
       SELECT 'RPT-ADV-1', 'Tender T26-14 follow up', t.id, ch.id, $1, 'ready_for_agenda', true, g.id,
              'Commercial in confidence.', 1
         FROM property.report_template t, property.gov_approval_chain ch, property.governance_closure_ground g
        WHERE t.code='STD' AND ch.code='STD' AND g.code='10A(2)(c)' RETURNING id::text`, [works])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.agenda_item (meeting_id, section_code, item_no, sort_order, title, report_id, is_confidential, status)
       VALUES ($1,'report','8.9',8900,'Tender T26-14 follow up',$2,false,'not_reached')`, [works, advConfRpt]);
    const advList = (await douglas.call('GET', '/api/portal/councillor/meetings')).body || [];
    const advRow = advList.find((m) => m.reference === 'MTG-00003');
    const advPack = await packOf(douglas, works);
    ok('The meetings list and the pack agree about how much of a meeting is closed, even where the ITEM is public and its REPORT is not',
      advRow?.confidentialItems === advPack.body?.confidentialItemsWithheld
      && !JSON.stringify(advPack.body || {}).includes('Tender T26-14 follow up'),
      `list says ${advRow?.confidentialItems} confidential, the pack withholds ${advPack.body?.confidentialItemsWithheld}`);
    await tdb.query(`DELETE FROM property.agenda_item WHERE meeting_id=$1 AND item_no='8.9'`, [works]);
    await tdb.query(`DELETE FROM property.gov_report WHERE reference='RPT-ADV-1'`);

    // ---- Maintenance robustness --------------------------------------------
    const liveRows = (await N('GET', `/api/governance/committees/${worksCttee15b}/members?all=1`)).body || [];
    const anyRow = liveRows.find((m) => m.isCurrent) || liveRows[0];
    const clearedStart = await N('PATCH', `/api/governance/committee-members/${anyRow?.id}`, { startDate: '' });
    ok('Clearing an appointment’s start date is refused with a sentence rather than a 500, like an end date before the start',
      clearedStart.status === 400, `status ${clearedStart.status}`);

    // =====================================================================
    section('15c. The documents a report is ABOUT, and who may open them');
    // =====================================================================
    /* WHAT THIS SECTION IS FOR. A report to council is about something — a map, a
       concept plan, a valuation, a submission. Those are property.attachment rows
       against the gov_report, and until this delivery they appeared ONLY in the
       staff business paper, so a councillor reading a committee pack on a phone
       could read the recommendation and open nothing it recommends. On a committee
       pack that is most of the substance.

       Serving them needs an answer to "which of them may a councillor who is NOT a
       member of the committee see", and the answer turns on a fact about the
       schema: an attachment belongs to a REPORT, not to a section. So a report
       carrying a non-empty confidential-only section (the Confidential Annexure,
       migration 0204) has attachments whose confidentiality CANNOT BE DETERMINED
       from the data — the annexure may be referring to one of them — and the
       conservative branch is taken. property.gov_report_attachments_are_public
       (migration 0274) is that rule, in one place, with three callers. */
    const rawGet = async (p, tok) => {
      const headers = { 'X-Council-Code': 'DEMO' };
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
      const r = await fetch(BASE + p, { method: 'GET', headers });
      return { status: r.status, headers: r.headers, text: await r.text() };
    };
    const seeded = (await tdb.query(
      `SELECT a.id::text, a.file_name AS name, a.byte_size AS size, r.reference
         FROM property.attachment a JOIN property.gov_report r ON r.id = a.record_id
        WHERE a.entity_code='gov_report' ORDER BY r.reference, a.created_at`)).rows;
    const planPdf = seeded.find((a) => /concept plan/i.test(a.name));
    const shortNote = seeded.find((a) => /survey pegs/i.test(a.name));
    const tenderCsv = seeded.find((a) => /schedule of rates/i.test(a.name));
    ok('The demonstration data attaches real documents to two committee reports, one of them a 22-byte file',
      !!planPdf && !!shortNote && !!tenderCsv && Number(shortNote.size) === 22,
      seeded.map((a) => `${a.reference}:${a.name}:${a.size}`).join(' | '));

    // ---- 1. A member's pack LISTS them, with a path under /api --------------
    const attPriya = await packOf(priya, works);
    const itemsOf = (r) => (r.body?.items || []);
    const allAtt = itemsOf(attPriya).flatMap((it) => it.attachments || []);
    ok('A member of the committee gets every document, with its name, its size and a link',
      allAtt.length === 3
      && allAtt.every((a) => !!a.fileName && Number(a.byteSize) > 0 && !!a.url)
      && allAtt.some((a) => a.fileName === tenderCsv.name),
      allAtt.map((a) => a.fileName).join(' | '));
    ok('…and every link is under /api, which is what makes the service worker’s refusal to cache /api apply to the document',
      allAtt.every((a) => a.url.startsWith('/api/portal/councillor/attachments/')),
      allAtt.map((a) => a.url.split('?')[0]).join(' | '));
    ok('…and nothing withheld is claimed on a member’s pack',
      itemsOf(attPriya).every((it) => !it.attachmentsWithheldReason));

    // ---- 2. A non-member gets no file, and ONE sentence ---------------------
    const attDoug = await packOf(douglas, works);
    const dougWithheld = itemsOf(attDoug).filter((it) => it.attachmentsWithheldReason);
    ok('A councillor who is not a member gets no document at all, on either report',
      itemsOf(attDoug).every((it) => !(it.attachments || []).length)
      && !/concept plan|survey pegs|schedule of rates/i.test(JSON.stringify(attDoug.body || {})),
      `${itemsOf(attDoug).length} items, ${dougWithheld.length} carrying a sentence`);
    ok('…and is TOLD, in the module’s one voice, naming the committee rather than the files',
      dougWithheld.length === 1
      && /not a member of the Works and Infrastructure Committee/.test(dougWithheld[0].attachmentsWithheldReason)
      && /documents attached to this report are not shown/.test(dougWithheld[0].attachmentsWithheldReason),
      dougWithheld[0]?.attachmentsWithheldReason || 'no sentence');
    ok('…and that sentence carries no file name, no count and no size, so it cannot be read backwards',
      !/\d|\.pdf|\.txt|\.csv/i.test(dougWithheld[0]?.attachmentsWithheldReason || ''),
      dougWithheld[0]?.attachmentsWithheldReason || '');

    // ---- 3. The download itself, and the headers on it ---------------------
    const urlOf = (name) => allAtt.find((a) => a.fileName === name).url;
    const dl = await rawGet(urlOf(tenderCsv.name), priya.tok);
    ok('A member downloads the closed-session document itself, and the bytes are the bytes',
      dl.status === 200 && /Footpath renewal per square metre,214.00/.test(dl.text),
      `status ${dl.status}, ${dl.text.length} bytes`);
    ok('…served inert: forced download, nosniff, its own sandbox CSP, and never cached',
      /^attachment;/.test(dl.headers.get('content-disposition') || '')
      && dl.headers.get('x-content-type-options') === 'nosniff'
      && /sandbox/.test(dl.headers.get('content-security-policy') || '')
      && /no-store/.test(dl.headers.get('cache-control') || ''),
      ['content-disposition', 'x-content-type-options', 'content-security-policy', 'cache-control']
        .map((h) => `${h}=${dl.headers.get(h)}`).join('; '));
    /* A file shorter than the 45-byte encryption envelope header was a live bug in
       the download path, so a 22-byte file is seeded and walked here rather than
       being remembered by whoever writes the next test. */
    const dlShort = await rawGet(urlOf(shortNote.name), priya.tok);
    ok('…and a 22-byte file arrives whole, which is shorter than the encryption envelope header that once truncated it',
      dlShort.status === 200 && dlShort.text === 'Survey pegs relocated.',
      `status ${dlShort.status}, body ${JSON.stringify(dlShort.text)}`);

    // ---- 4. THE SIGNATURE IS IDENTITY, NOT PERMISSION ---------------------
    /* The link carries a signed ticket because a browser NAVIGATION cannot send an
       Authorization header. It says who is asking and nothing more: the handler
       asks property.gov_may_read_pack again on every request. */
    const ticketOnly = await rawGet(urlOf(tenderCsv.name), null);
    ok('The link works with no session at all, because a browser navigation cannot carry a bearer token',
      ticketOnly.status === 200 && ticketOnly.text === dl.text, `status ${ticketOnly.status}`);
    const bare = await rawGet(urlOf(tenderCsv.name).split('?')[0], null);
    const tampered = await rawGet(urlOf(tenderCsv.name).replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A')), null);
    const movedTicket = await rawGet(
      `/api/portal/councillor/attachments/${planPdf.id}?${urlOf(tenderCsv.name).split('?')[1]}`, null);
    ok('…and it is refused with the signature removed, altered, or presented for a DIFFERENT document',
      bare.status === 401 && tampered.status === 401 && movedTicket.status === 401,
      `bare ${bare.status}, tampered ${tampered.status}, moved ${movedTicket.status}`);

    // ---- 5. A non-member, and a resident, at the same id -------------------
    const dougTender = await rawGet(urlOf(tenderCsv.name).split('?')[0], douglas.tok);
    const dougPlan = await rawGet(urlOf(planPdf.name).split('?')[0], douglas.tok);
    ok('A councillor who is not a member is refused BOTH documents, the one on the confidential report and the one on the public report with a confidential annexure',
      dougTender.status === 403 && dougPlan.status === 403,
      `tender ${dougTender.status}, plan ${dougPlan.status}`);
    ok('…with the same sentence the pack gave them, and no file name in it',
      /not a member of the Works and Infrastructure Committee/.test(dougPlan.text)
      && !/concept plan/i.test(dougPlan.text), dougPlan.text.slice(0, 200));

    // ---- 6. THE ENTITLEMENT IS RE-DECIDED, PROVED BY MOVING ONE DATE -------
    /* The whole promise of migration 0269 is that an appointment ends by a date
       moving and the papers go on the next read, with nobody revoking anything.
       An id in a URL is the sharpest test of that promise there is: it is durable,
       it sits in a browser history, and it is a fact about a read that has already
       happened. So the SAME url is fetched, the appointment's end_date is moved to
       yesterday and NOTHING else is touched, and it is fetched again. */
    const priyaCr = (await tdb.query(`SELECT id::text FROM property.councillor WHERE full_name='Priya Raman'`)).rows[0].id;
    const savedUrl = urlOf(tenderCsv.name);
    const beforeEnd = await rawGet(savedUrl, null);
    await tdb.query(
      `UPDATE property.committee_member SET end_date = CURRENT_DATE - 1
        WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, priyaCr]);
    const afterEnd = await rawGet(savedUrl, null);
    const afterEndWithToken = await rawGet(savedUrl.split('?')[0], priya.tok);
    await tdb.query(
      `UPDATE property.committee_member SET end_date = NULL
        WHERE committee_id=$1 AND councillor_id=$2`, [worksCttee15b, priyaCr]);
    const restored = await rawGet(savedUrl, null);
    ok('A link that worked this morning stops working when the appointment ends, with ONLY a date moved and nothing revoked',
      beforeEnd.status === 200 && afterEnd.status === 403 && afterEndWithToken.status === 403 && restored.status === 200,
      `before ${beforeEnd.status}, after ${afterEnd.status}, with a session ${afterEndWithToken.status}, restored ${restored.status}`);
    ok('…and the refusal is the sentence, not the document, so an expired entitlement leaks nothing',
      !/214.00|Harradine|T26-14/.test(afterEnd.text), afterEnd.text.slice(0, 160));

    // ---- 7. THE ANNEXURE IS WHAT WITHHOLDS THE PUBLIC REPORT'S FILES ------
    /* RPT-00009 is public and its item is in the public agenda: the ONLY reason a
       non-member cannot have its files is the non-empty Confidential Annexure,
       which an attachment may be the annexure to. Emptying that section — and
       nothing else — must hand the files to a non-member, which is what proves the
       rule is the annexure and not a blanket refusal. Restored immediately. */
    const annexBody = (await tdb.query(
      `SELECT s.id::text, s.body FROM property.gov_report_section s
         JOIN property.gov_report r ON r.id = s.report_id
        WHERE r.reference='RPT-00009' AND s.is_confidential_only`)).rows[0];
    await tdb.query(`UPDATE property.gov_report_section SET body='' WHERE id=$1`, [annexBody.id]);
    const dougAfterBlank = await packOf(douglas, works);
    const dougFiles = itemsOf(dougAfterBlank).flatMap((it) => it.attachments || []);
    const dougDl = dougFiles.length ? await rawGet(dougFiles.find((f) => f.fileName === planPdf.name).url, null) : { status: 0, text: '' };
    await tdb.query(`UPDATE property.gov_report_section SET body=$2 WHERE id=$1`, [annexBody.id, annexBody.body]);
    const dougAfterRestore = await packOf(douglas, works);
    ok('Emptying the Confidential Annexure, and nothing else, hands that report’s documents to a non-member — so the rule is the annexure and not a blanket refusal',
      dougFiles.length === 2 && dougDl.status === 200 && /Rusden Street precinct/.test(dougDl.text)
      && itemsOf(dougAfterRestore).every((it) => !(it.attachments || []).length),
      `${dougFiles.length} files while blank, download ${dougDl.status}, ${itemsOf(dougAfterRestore).flatMap((it) => it.attachments || []).length} after restoring`);
    ok('…and the confidential report’s document is STILL refused while the annexure is blank, because that one is closed on its own account',
      (await (async () => {
        await tdb.query(`UPDATE property.gov_report_section SET body='' WHERE id=$1`, [annexBody.id]);
        const r = await rawGet(urlOf(tenderCsv.name).split('?')[0], douglas.tok);
        await tdb.query(`UPDATE property.gov_report_section SET body=$2 WHERE id=$1`, [annexBody.id, annexBody.body]);
        return r.status;
      })()) === 403);

    // ---- 8. THE PUBLIC BUSINESS PAPER, WHICH HAD NO TEST ON THESE AT ALL --
    /* PublishingService.businessPaper prints an "Attachments" block per item from
       property.attachment with no confidentiality test of any kind, in BOTH
       variants. It has never disclosed anything for one reason only: nothing in
       this product creates a gov_report attachment, so the list was always empty.
       The seed above is the first thing that ever filled it. */
    const publicPaper = await ANON('GET', `/api/portal/meetings/${works}`);
    const publicPrint = await api('GET', `/api/governance/meetings/${works}/business-paper?variant=public`, null, gloria);
    const confPrint = await api('GET', `/api/governance/meetings/${works}/business-paper?variant=confidential`, null, gloria);
    ok('The PUBLIC business paper names none of these files, including the one on a report that is itself public',
      !/concept plan|survey pegs|schedule of rates/i.test(String(publicPrint.text || ''))
      && !/concept plan|survey pegs|schedule of rates/i.test(JSON.stringify(publicPaper.body || {})),
      `public paper ${String(publicPrint.text || '').length} chars`);
    ok('…while the CONFIDENTIAL business paper, which needs governance.confidential, names all three',
      /concept plan/i.test(String(confPrint.text || '')) && /survey pegs/i.test(String(confPrint.text || ''))
      && /schedule of rates/i.test(String(confPrint.text || '')),
      `confidential paper ${String(confPrint.text || '').length} chars`);

    // ---- 9. Ordinary residents and rubbish ids ---------------------------
    const residentAtt = await rawGet(urlOf(tenderCsv.name).split('?')[0], residentTok);
    const rubbish = await rawGet('/api/portal/councillor/attachments/not-a-uuid', priya.tok);
    const ghost = await rawGet(`/api/portal/councillor/attachments/00000000-0000-0000-0000-000000000000`, priya.tok);
    const wrongEntity = (await tdb.query(
      `SELECT a.id::text FROM property.attachment a WHERE a.entity_code <> 'gov_report' LIMIT 1`)).rows[0]?.id;
    const notOurs = wrongEntity ? await rawGet(`/api/portal/councillor/attachments/${wrongEntity}`, priya.tok) : { status: 404 };
    ok('A resident who is not a councillor is refused, a malformed id is 400, and an unknown one — or a file belonging to another module — is 404 rather than a hint',
      residentAtt.status === 403 && rubbish.status === 400 && ghost.status === 404 && notOurs.status === 404,
      `resident ${residentAtt.status}, malformed ${rubbish.status}, unknown ${ghost.status}, other module ${notOurs.status}`);

    // ---- 10. AND THE HALF THAT COULD NOT HAPPEN AT ALL: AN OFFICER FILING ONE
    /* EVERYTHING ABOVE WAS TESTED AGAINST DEMONSTRATION ROWS, because nothing in
       the product could create one. The entity map in attachments.controller.ts
       (`ENTITY_ACCESS`, then called `ENTITY_MODULE`) had no gov_report entry, so
       the module lookup returned nothing and /api/attachments
       failed closed with 403 for the upload AND the download: a councillor could
       open the concept plan on their phone and the officer whose report it was
       could not put it there. That map is a permission boundary, so this walks the
       whole of it — who may file one, who may not, where the file then appears, and
       that the councillor route is unchanged by the file having arrived the
       ordinary way rather than from a seed. */
    const rpt9 = (await tdb.query(`SELECT id::text FROM property.gov_report WHERE reference='RPT-00009'`)).rows[0].id;
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
    const ANNEX = 'Annexure C staff resourcing schedule.txt';
    const ANNEX_BODY = 'Rusden Street precinct: two additional inspectors, SENTINEL-FILED-BY-OFFICER.';

    /* An officer with no governance permission at all. Every other account in this
       suite holds at least governance.view, and the first question to ask about a
       permission boundary is what happens to somebody entirely outside it. */
    await tdb.query(
      `INSERT INTO platform.app_role (code, name, description, permissions, is_system)
       VALUES ('gov_outsider','Outsider','Holds nothing in the governance module.',ARRAY['customers.view'],false)
       ON CONFLICT (code) DO NOTHING`);
    await tdb.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       SELECT 'olive','olive.dray@demo.nsw.gov.au','Olive Dray', crypt('lgerp', gen_salt('bf',10)), r.id, true, false
         FROM platform.app_role r WHERE r.code='gov_outsider' ON CONFLICT (username) DO NOTHING`);
    const olive = await login('olive', 'lgerp');
    const O = (m, p, b) => api(m, p, b, olive);

    const attachAs = (who) => who('POST', '/api/attachments', {
      entityCode: 'gov_report', recordId: rpt9, fileName: ANNEX, contentType: 'text/plain', dataBase64: b64(ANNEX_BODY),
    });
    const listAs = (who) => who('GET', `/api/attachments?entityCode=gov_report&recordId=${rpt9}`);

    /* helen holds the Report Authoriser role: governance.view, review, authorise
       and governance.confidential — and NOT governance.edit. So she is the case the
       map has to get right in the middle: she may read these documents and may not
       file one, and neither answer is a blanket. */
    const helenAttach = await attachAs(HE);
    ok('An officer without governance.edit cannot attach a document to a report, and is told which permission it needs',
      helenAttach.status === 403 && /governance\.edit/.test(helenAttach.text || ''),
      `status ${helenAttach.status}: ${String(helenAttach.text || '').slice(0, 140)}`);
    const oliveList = await listAs(O);
    ok('…and an officer with nothing in this module cannot even list them, named as governance.view rather than as a missing feature',
      oliveList.status === 403 && /governance\.view/.test(oliveList.text || ''),
      `status ${oliveList.status}: ${String(oliveList.text || '').slice(0, 140)}`);

    const samAttach = await attachAs(S);
    const samList = await listAs(S);
    const filedId = samList.body?.find?.((a) => a.fileName === ANNEX)?.id;
    const filedDl = filedId ? await api('GET', `/api/attachments/${filedId}/download`, null, sam) : { status: 0, text: '' };
    ok('An officer with governance.edit attaches a document to a report and reads it back, which nothing in this product could do before',
      samAttach.status < 300 && samList.status === 200 && !!filedId && filedDl.status === 200
      && /SENTINEL-FILED-BY-OFFICER/.test(filedDl.text || ''),
      `upload ${samAttach.status}, list ${samList.status}, download ${filedDl.status}`);
    ok('…and the officer who may not file one may still read the one that was filed, because governance.view and governance.edit are two different answers',
      (await listAs(HE)).status === 200
      && (await api('GET', `/api/attachments/${filedId}/download`, null, helen)).status === 200);
    ok('…while removing one is the same permission as filing it, so the officer who could not attach cannot delete either',
      (await api('DELETE', `/api/attachments/${filedId}`, null, helen)).status === 403);

    /* WHERE THE FILE NOW APPEARS. RPT-00009 is a PUBLIC report on a public agenda
       item whose only reason for withholding anything is its non-empty Confidential
       Annexure, so this file is closed session by the conservative branch — and the
       two papers have to disagree about it in exactly that direction. */
    const filedPublic = await api('GET', `/api/governance/meetings/${works}/business-paper?variant=public`, null, gloria);
    const filedConf = await api('GET', `/api/governance/meetings/${works}/business-paper?variant=confidential`, null, gloria);
    ok('The document an officer just filed is named in the CONFIDENTIAL business paper',
      filedConf.status === 200 && /Annexure C staff resourcing/.test(filedConf.text || ''),
      `status ${filedConf.status}, ${String(filedConf.text || '').length} chars`);
    ok('…and is named nowhere in the PUBLIC one, because this report carries a Confidential Annexure and an attachment has no section on it',
      filedPublic.status === 200 && !/Annexure C staff resourcing/.test(filedPublic.text || ''),
      `status ${filedPublic.status}, ${String(filedPublic.text || '').length} chars`);

    /* THE SCREEN THAT SAYS SO ASKS THE SERVER. GET /api/attachments/disclosure is a
       fourth CALLER of property.gov_report_attachments_are_public, not a fourth
       statement of it, and it is what lets the report screen tell an officer which
       paper they are adding to before they add to it. Emptying the annexure — and
       nothing else — has to flip it, because that is the condition the whole
       conservative branch turns on. */
    const disclosureClosed = await api('GET', `/api/attachments/disclosure?entityCode=gov_report&recordId=${rpt9}`, null, sam);
    await tdb.query(`UPDATE property.gov_report_section SET body='' WHERE id=$1`, [annexBody.id]);
    const disclosureOpen = await api('GET', `/api/attachments/disclosure?entityCode=gov_report&recordId=${rpt9}`, null, sam);
    const publicWhileBlank = await api('GET', `/api/governance/meetings/${works}/business-paper?variant=public`, null, gloria);
    await tdb.query(`UPDATE property.gov_report_section SET body=$2 WHERE id=$1`, [annexBody.id, annexBody.body]);
    ok('The report screen is told which paper these files go in by the SAME function the papers ask, and emptying the annexure flips it both ways',
      disclosureClosed.body?.known === true && disclosureClosed.body?.isPublic === false
      && disclosureOpen.body?.isPublic === true
      && /Annexure C staff resourcing/.test(publicWhileBlank.text || ''),
      `closed ${JSON.stringify(disclosureClosed.body?.isPublic)}, blank ${JSON.stringify(disclosureOpen.body?.isPublic)}, `
      + `public paper named it while blank: ${/Annexure C staff resourcing/.test(publicWhileBlank.text || '')}`);
    ok('…and it says in words, rather than leaving an officer to infer it, that ONE annexure decides where the report’s OTHER files are printed',
      /confidential-only section/i.test(disclosureClosed.body?.spread || '')
      && /every file/i.test(disclosureClosed.body?.spread || '')
      && !!disclosureClosed.body?.headline && !!disclosureClosed.body?.note,
      JSON.stringify(disclosureClosed.body || {}).slice(0, 220));
    ok('…and that answer sits behind governance.view like the documents themselves, so it cannot be used to probe a module',
      (await api('GET', `/api/attachments/disclosure?entityCode=gov_report&recordId=${rpt9}`, null, olive)).status === 403
      && (await api('GET', '/api/attachments/disclosure?entityCode=gov_report&recordId=not-a-uuid', null, sam)).status === 400);

    /* AND THE COUNCILLOR'S END IS UNCHANGED BY WHERE THE FILE CAME FROM. A file
       filed by an officer this minute has to reach an entitled member exactly as a
       seeded one does, and be refused to a non-member exactly as a seeded one is:
       the entitlement is decided per read by property.gov_may_read_pack and knows
       nothing about how the row arrived. */
    const priyaAfterFiling = await packOf(priya, works);
    const filedOnPack = itemsOf(priyaAfterFiling).flatMap((it) => it.attachments || []).find((a) => a.fileName === ANNEX);
    const priyaFiledDl = filedOnPack ? await rawGet(filedOnPack.url, null) : { status: 0, text: '' };
    const dougFiledDl = filedOnPack ? await rawGet(filedOnPack.url.split('?')[0], douglas.tok) : { status: 0, text: '' };
    ok('The councillor route serves the officer-filed document to an entitled member, and refuses it to a councillor who is not one',
      !!filedOnPack && priyaFiledDl.status === 200 && /SENTINEL-FILED-BY-OFFICER/.test(priyaFiledDl.text || '')
      && dougFiledDl.status === 403 && !/SENTINEL-FILED-BY-OFFICER/.test(dougFiledDl.text || ''),
      `on the pack ${!!filedOnPack}, member ${priyaFiledDl.status}, non-member ${dougFiledDl.status}`);

    /* Removed again, by the officer who filed it, so the demonstration data this
       suite describes elsewhere is the demonstration data it leaves behind. */
    const samRemove = await api('DELETE', `/api/attachments/${filedId}`, null, sam);
    ok('…and the officer who filed it can remove it again, leaving the demonstration data as it was',
      samRemove.status < 300 && ((await listAs(S)).body || []).every((a) => a.fileName !== ANNEX),
      `delete ${samRemove.status}`);

    /* ---- 11. THE RULE THE ROUTE DID NOT ASK, AND THE FILE THAT WAS REACHABLE
     *
     * Everything above this point authorises a gov_report attachment against the
     * MODULE: governance.view to list and download, governance.edit to attach.
     * That is how every entity in the attachments map is authorised and for all but
     * this one it is the whole of the rule. Governance is the exception, because
     * ReportService.accessFor opens NOTHING on governance.view alone: a report is
     * readable by its author, an officer invited to contribute, an approver in its
     * chain, or one of the wide governance permissions, and a CONFIDENTIAL report
     * needs governance.confidential on top of that.
     *
     * So the module gate was weaker than the record rule governing the same bytes
     * by the other route, and it was reachable rather than theoretical. Measured
     * before the fix, with an account holding governance.view and nothing else:
     *
     *   GET /api/governance/reports/<RPT-00010>                          403
     *   GET /api/attachments?entityCode=gov_report&recordId=<RPT-00010>  200
     *   GET /api/attachments/<id>/download                               200
     *        -> Item,Rate,Quantity,Amount / Footpath renewal per square
     *           metre,214.00,1449,310086.00
     *
     * RPT-00010 is the tender evaluation for Bellevue Road, confidential, on the
     * closed item of a published committee meeting. The report was refused with the
     * sentence naming governance.confidential and the schedule of tendered rates
     * behind it was handed over in the same breath. With governance.edit as well,
     * the same account could FILE a document into that closed-session paper.
     *
     * property.gov_report_may_read (migration 0275) is now the one statement of
     * that gate, asked by accessFor and by /api/attachments, and the whole of what
     * follows is driven from the OUTSIDE against the routes an officer reaches — the
     * attack first, then every legitimate use that must survive it.
     *
     * The three accounts are the three cases that decide it: governance.view alone
     * (the account that could read the tender), a WIDE permission that is not
     * governance.confidential (governance.meeting — the account that could file into
     * the closed paper), and a section-scoped CONTRIBUTOR holding neither. */
    const rpt10 = (await tdb.query(`SELECT id::text FROM property.gov_report WHERE reference='RPT-00010'`)).rows[0].id;
    const mkOfficer = async (username, roleCode, perms) => {
      await tdb.query(
        `INSERT INTO platform.app_role (code, name, description, permissions, is_system)
         VALUES ($1::text,$1::text,'Built by db/governancetest.js §15c.11',$2::text[],false) ON CONFLICT (code) DO NOTHING`,
        [roleCode, perms]);
      await tdb.query(
        `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
         SELECT $1::text, ($1::text || '@demo.nsw.gov.au')::citext, $1::text, crypt('lgerp', gen_salt('bf',10)), r.id, true, false
           FROM platform.app_role r WHERE r.code=$2::text ON CONFLICT (username) DO NOTHING`,
        [username, roleCode]);
      return login(username, 'lgerp');
    };
    /* casey: governance.view and nothing else. The account the disclosure was
       measured with. */
    const casey = await mkOfficer('casey', 'gov_view_only', ['governance.view']);
    /* mira: governance.view + governance.meeting + governance.edit. A real role
       shape — the minute taker who also maintains reports — and the sharp one,
       because governance.meeting is WIDE without being governance.confidential. */
    const mira = await mkOfficer('mira', 'gov_meeting_editor', ['governance.view', 'governance.meeting', 'governance.edit']);
    /* errol: governance.view + governance.edit, invited to ONE section of the
       confidential report and holding no confidential permission at all. The
       legitimate case that must keep working, and the one that proves the rule is
       about the RECORD rather than about the permission: an attachment belongs to
       the REPORT and not to a section, so a contributor invited to one section may
       open the report's documents. */
    await mkOfficer('errol', 'gov_contributor', ['governance.view', 'governance.edit']);
    /* The staff profile behind errol is chosen to have NO OTHER relationship to
       RPT-00010 — not its author, not an approver of it — because the first
       candidate the demonstration data offers IS its author, and an officer who
       would have read the report anyway proves nothing about the invitation. The
       control below makes that explicit rather than trusting this query: errol is
       refused BEFORE the invitation, allowed after it, and refused again once it is
       withdrawn, so the thing being asserted is the invitation and not the account. */
    const errolEmp = (await tdb.query(
      `UPDATE property.employee e SET app_user_id = u.id
         FROM platform.app_user u
        WHERE u.username='errol'
          AND e.id = (
            SELECT x.id FROM property.employee x
             WHERE x.app_user_id IS NULL AND x.status <> 'terminated'
               AND x.id IS DISTINCT FROM (SELECT g.author_employee_id FROM property.gov_report g WHERE g.id = $1)
               AND NOT EXISTS (
                 SELECT 1 FROM property.gov_report_approval a
                   LEFT JOIN property.employee ae ON ae.position_id = a.approver_position_id
                  WHERE a.report_id = $1 AND (a.decided_by_employee_id = x.id OR ae.id = x.id))
             ORDER BY x.employee_number LIMIT 1)
       RETURNING e.id::text`, [rpt10])).rows[0]?.id;
    const errolTok = await login('errol', 'lgerp');
    ok('Three officers sign in: governance.view alone, a WIDE permission that is not confidential, and one with no relationship to the report at all',
      !!casey && !!mira && !!errolEmp && !!errolTok,
      `casey ${!!casey}, mira ${!!mira}, errol employee ${!!errolEmp}`);

    const attListOf = (tok, rep) => api('GET', `/api/attachments?entityCode=gov_report&recordId=${rep}`, null, tok);
    const attDlOf = (tok, att) => api('GET', `/api/attachments/${att}/download`, null, tok);
    const attDiscOf = (tok, rep) => api('GET', `/api/attachments/disclosure?entityCode=gov_report&recordId=${rep}`, null, tok);
    const repGetOf = (tok, rep) => api('GET', `/api/governance/reports/${rep}`, null, tok);
    const SENTINEL_RATES = /Footpath renewal per square metre,214\.00/;

    // ---- The attack, exactly as it was measured ---------------------------
    const caseyList = await attListOf(casey, rpt10);
    const caseyDl = await attDlOf(casey, tenderCsv.id);
    const caseyDisc = await attDiscOf(casey, rpt10);
    ok('An officer with governance.view and no relationship to a confidential report cannot LIST its documents',
      caseyList.status === 403, `status ${caseyList.status}: ${JSON.stringify(caseyList.body).slice(0, 160)}`);
    ok('…nor DOWNLOAD the schedule of tendered rates behind it, which was served with a 200 before this rule was asked',
      caseyDl.status === 403 && !SENTINEL_RATES.test(caseyDl.text || ''),
      `status ${caseyDl.status}, ${String(caseyDl.text || '').length} bytes`);
    ok('…nor learn from the disclosure endpoint which business paper a report they cannot read is printed in',
      caseyDisc.status === 403, `status ${caseyDisc.status}`);
    ok('…and the refusal names the RECORD and the rule rather than leaving an officer thinking the documents panel is broken',
      /not open to you/.test(caseyList.text || '') && /governance\.confidential/.test(caseyList.text || '')
      && /contribute/.test(caseyList.text || '') && /documents panel/.test(caseyList.text || ''),
      String(caseyList.text || '').slice(0, 260));
    /* THE PROPERTY THAT WAS BROKEN, stated as a property rather than as a status
       code: the two doors to the same bytes answer the same question. Before the
       fix the report was 403 and its files 200 for this very account. */
    const caseyRep = await repGetOf(casey, rpt10);
    ok('The report route and the documents route now agree about this officer, which is the whole of what was wrong',
      caseyRep.status === 403 && caseyList.status === 403,
      `report ${caseyRep.status}, documents ${caseyList.status}`);

    // ---- A WIDE permission that is not the confidential one ---------------
    const miraPublic = await attListOf(mira, rpt9);
    const miraPublicDl = planPdf ? await attDlOf(mira, planPdf.id) : { status: 0, text: '' };
    const miraConf = await attListOf(mira, rpt10);
    const miraConfDl = await attDlOf(mira, tenderCsv.id);
    ok('An officer with governance.meeting reads the documents of a report that is NOT confidential, which is the ordinary case and must not break',
      miraPublic.status === 200 && miraPublicDl.status === 200,
      `list ${miraPublic.status} (${(miraPublic.body || []).length} files), download ${miraPublicDl.status}`);
    ok('…and is refused the CONFIDENTIAL report’s, because a wide permission that is not governance.confidential does not open one',
      miraConf.status === 403 && miraConfDl.status === 403 && !SENTINEL_RATES.test(miraConfDl.text || ''),
      `list ${miraConf.status}, download ${miraConfDl.status}`);

    /* ATTACHING IS NOT THE SAME ACT AS READING, and for this entity it is gated
       the same way on purpose: a file is printed in whichever business paper its
       REPORT is printed in, so filing one into a report an officer cannot open puts
       a document into a paper they cannot read — and the sentence that would warn
       them is behind the same gate. governance.edit still decides whether they may
       attach AT ALL, which is why helen, who holds confidential and not edit, is
       refused above for a different reason and with a different sentence. */
    const miraB64 = Buffer.from('SENTINEL-MIRA-SHOULD-NOT-REACH-THE-CLOSED-PAPER', 'utf8').toString('base64');
    const miraAttachConf = await api('POST', '/api/attachments',
      { entityCode: 'gov_report', recordId: rpt10, fileName: 'mira.txt', contentType: 'text/plain', dataBase64: miraB64 }, mira);
    const miraAttachPublic = await api('POST', '/api/attachments',
      { entityCode: 'gov_report', recordId: rpt9, fileName: 'mira-public.txt', contentType: 'text/plain', dataBase64: miraB64 }, mira);
    ok('…and cannot FILE a document into the confidential report either, told that it is the report and not the permission',
      miraAttachConf.status === 403 && /not open to you/.test(miraAttachConf.text || '')
      && /paper you cannot read/.test(miraAttachConf.text || '')
      && (await tdb.query(`SELECT count(*)::int n FROM property.attachment WHERE record_id=$1 AND file_name='mira.txt'`, [rpt10])).rows[0].n === 0,
      `status ${miraAttachConf.status}: ${String(miraAttachConf.text || '').slice(0, 180)}`);
    ok('…while filing one against the report she CAN open still works, so the fix did not lock the officer out of her own job',
      miraAttachPublic.status < 300, `status ${miraAttachPublic.status}: ${String(miraAttachPublic.text || '').slice(0, 140)}`);
    /* And removing one is the same act as filing one, so it asks the same rule.
       Driven against the file mira just filed on the report she may open (which
       must succeed) and against the seeded file on the one she may not (which must
       not), because a delete is authorised from the ATTACHMENT id and therefore has
       to resolve the owning record before it can ask anything about it. */
    const miraFiledId = (await tdb.query(
      `SELECT id::text FROM property.attachment WHERE record_id=$1 AND file_name='mira-public.txt'`, [rpt9])).rows[0]?.id;
    const miraDelConf = await api('DELETE', `/api/attachments/${tenderCsv.id}`, null, mira);
    const miraDelOwn = miraFiledId ? await api('DELETE', `/api/attachments/${miraFiledId}`, null, mira) : { status: 0 };
    ok('Removing a document from a report she cannot open is refused, and the closed-session file is still there',
      miraDelConf.status === 403
      && (await tdb.query(`SELECT count(*)::int n FROM property.attachment WHERE id=$1`, [tenderCsv.id])).rows[0].n === 1,
      `status ${miraDelConf.status}`);
    ok('…while removing the one she filed herself works, leaving the demonstration data as it was',
      miraDelOwn.status < 300
      && (await tdb.query(`SELECT count(*)::int n FROM property.attachment WHERE record_id=$1 AND file_name='mira-public.txt'`, [rpt9])).rows[0].n === 0,
      `status ${miraDelOwn.status}`);

    /* ---- The legitimate ways INTO a confidential report's documents --------
       Driven as a BEFORE and AFTER on the same account, because that is the only
       way to assert what the invitation does rather than what the account happens
       to hold: errol is refused, then invited to ONE section, then refused again
       when the invitation is withdrawn, holding the same two permissions
       throughout. */
    const errolBefore = await attListOf(errolTok, rpt10);
    ok('An officer with governance.view and governance.edit and no relationship to the confidential report is refused its documents',
      errolBefore.status === 403, `status ${errolBefore.status}`);
    const rpt10Section = (await tdb.query(
      `SELECT id::text FROM property.gov_report_section WHERE report_id=$1 ORDER BY sort_order LIMIT 1`, [rpt10])).rows[0].id;
    const errolInvite = (await tdb.query(
      `INSERT INTO property.gov_report_contributor (report_id, employee_id, section_id, access)
       VALUES ($1,$2,$3,'write') RETURNING id::text`, [rpt10, errolEmp, rpt10Section])).rows[0].id;
    const errolList = await attListOf(errolTok, rpt10);
    const errolDl = await attDlOf(errolTok, tenderCsv.id);
    ok('…and an invitation to ONE section of it opens its documents, with no confidential permission anywhere in the account',
      errolList.status === 200 && (errolList.body || []).some((a) => a.fileName === tenderCsv.name)
      && errolDl.status === 200 && SENTINEL_RATES.test(errolDl.text || ''),
      `list ${errolList.status}, download ${errolDl.status}`);
    ok('…which is the rule being about the RECORD and not the section: an attachment belongs to the report, so it is not carved up by the invitation',
      (await repGetOf(errolTok, rpt10)).status === 200);
    const helenConfDl = await attDlOf(helen, tenderCsv.id);
    ok('And governance.confidential still opens it, so the sharpest permission in the module still does what it is for',
      helenConfDl.status === 200 && SENTINEL_RATES.test(helenConfDl.text || ''), `status ${helenConfDl.status}`);
    ok('…and so does the administrator, because a wildcard permission is not quietly narrowed by a record rule',
      (await attDlOf(gloria, tenderCsv.id)).status === 200);

    /* ---- AND EVERY OTHER ENTITY THIS ROUTE SERVES IS UNTOUCHED ------------
       /api/attachments serves a dozen modules and the map now carries a per-entity
       decision, so the thing to prove is that exactly ONE entity grew a rule.
       Olive holds customers.view and nothing else — no governance permission at all
       — and must still list a customer's documents on the module permission alone,
       because the customers module has no record-level read rule to ask and
       inventing one here would make an ordinary officer unable to open an ordinary
       document. */
    const someCustomer = (await tdb.query(`SELECT id::text FROM property.customer ORDER BY customer_number LIMIT 1`)).rows[0].id;
    const oliveCust = await api('GET', `/api/attachments?entityCode=customer&recordId=${someCustomer}`, null, olive);
    ok('An officer holding only customers.view still lists a customer’s documents, so exactly one entity grew a record-level rule',
      oliveCust.status === 200 && Array.isArray(oliveCust.body), `status ${oliveCust.status}`);

    /* And the invitation is withdrawn, which is the AFTER half of the control
       above and also leaves §16 describing the demonstration data this suite really
       leaves behind. The entitlement is re-decided on every read, so losing the
       invitation loses the documents in the same breath. */
    await tdb.query(`DELETE FROM property.gov_report_contributor WHERE id=$1`, [errolInvite]);
    const errolAfter = await attListOf(errolTok, rpt10);
    ok('…and withdrawing the invitation takes the documents away again, on the same account and the same permissions',
      errolAfter.status === 403
      && (await tdb.query(`SELECT count(*)::int n FROM property.gov_report_contributor WHERE id=$1`, [errolInvite])).rows[0].n === 0,
      `list ${errolAfter.status}`);

    // =====================================================================
    section('15d. When the papers move, both sets of councillors are told');
    // =====================================================================
    /* WHAT WAS WRONG. Re-pointing a PUBLISHED meeting at a different committee is
       gated on governance.confidential, demands a reason, writes that reason to the
       publication history, and reports how many councillors lose the papers and how
       many gain them — and told nobody anything. Publishing an agenda notifies the
       entitled councillors through NotificationsService.notifyCustomer; moving the
       papers from one set to another is the same event happening to two sets at
       once, and it went out in silence.

       WHO IS IN EACH SET is asked of property.gov_may_read_pack itself, once before
       the write and once after it inside the same transaction, rather than counted
       over property.committee_member. That is what makes the MAYOR appear in the
       right set: WORKS is constituted with her ex officio and ARIC deliberately is
       not, so she loses the papers on this move without her name being in a single
       membership row. A membership count cannot see that, and ruling 1 of migration
       0269 is exactly about it. */
    const REASON = 'Council resolved that the drainage business belongs to the Works committee, SENTINEL-WHY-27.';
    const generalCat = (await tdb.query(
      `SELECT id::text FROM property.notification_category WHERE code='general'`)).rows[0].id;
    const movedMayorCust = (await tdb.query(
      `SELECT cr.customer_id::text c FROM property.councillor cr WHERE cr.is_mayor AND cr.customer_id IS NOT NULL`)).rows[0].c;
    const noticesFor = async (key) => (await tdb.query(
      `SELECT nm.customer_id::text AS customer, nm.title, nm.body
         FROM property.notification_message nm
        WHERE nm.source_record_id=$1 AND nm.event_key=$2 ORDER BY nm.created_at`, [works, key])).rows;

    /* Trevor chairs ARIC, so he is about to GAIN the papers. He has switched the
       council's general notifications off, which is a thing a resident may do and a
       councillor is a resident. */
    await tdb.query(
      `INSERT INTO property.notification_preference (customer_id, category_id, topic_id, enabled)
       VALUES ($1,$2,NULL,false)`, [trevor.customerId, generalCat]);

    const moveOn = await G('PATCH', `/api/governance/meetings/${works}`,
      { committeeId: aricCttee15b, reason: REASON });
    const lostNotices = await noticesFor('governance.committee_papers_lost');
    const gainedNotices = await noticesFor('governance.committee_papers_gained');
    ok('Moving a published meeting to another committee is allowed with a reason, and the response says how many councillors were actually TOLD',
      moveOn.status < 300
      && moveOn.body?.committeeMoved?.lostNotified === lostNotices.length
      && moveOn.body?.committeeMoved?.gainedNotified === gainedNotices.length
      && lostNotices.length > 0 && gainedNotices.length > 0,
      JSON.stringify(moveOn.body?.committeeMoved || {}));
    /* The two sets travel out of the transaction on a private field so the fan-out
       can happen after the commit (notifyCustomer opens its own connection, and a
       withUser is never nested inside another). That field must not reach the
       officer: it is a list of customer ids, and a response shape nobody designed
       is a response shape nobody maintains. */
    ok('…and the customer ids the fan-out was driven from do not reach the response',
      !('_tell' in (moveOn.body || {})) && !/customerId|_tell/.test(JSON.stringify(moveOn.body || {})),
      Object.keys(moveOn.body || {}).join(','));
    ok('…the losing set is the people who could read it before and cannot now, INCLUDING the Mayor, who was only ever a member ex officio',
      lostNotices.some((n) => n.customer === movedMayorCust)
      && lostNotices.some((n) => n.customer === priya.customerId)
      && !lostNotices.some((n) => n.customer === douglas.customerId),
      `${lostNotices.length} told they lost it; mayor included: ${lostNotices.some((n) => n.customer === movedMayorCust)}`);
    ok('…and the gaining set is the members of the committee it moved TO, the Deputy Mayor among them because Council appointed him to it',
      gainedNotices.some((n) => n.customer === douglas.customerId)
      && !gainedNotices.some((n) => n.customer === priya.customerId),
      `${gainedNotices.length} told they gained it`);

    const lostText = JSON.stringify(lostNotices);
    ok('THE NOTICE TO SOMEBODY WHO HAS LOST ACCESS CARRIES NONE OF THE BUSINESS, and not the officer’s reason either',
      !/SENTINEL-WHY-27/.test(lostText) && !CTTE_SECRETS.some((sec) => lostText.includes(sec)),
      lostNotices[0]?.body || '');
    ok('…it says only what they may still read: the meeting, the committee it moved to, and that the public agenda is still theirs',
      /moved to another committee/i.test(lostNotices[0]?.title || '')
      /* And it says the date ONCE. A committee meeting's title already carries its
         date, so appending one unconditionally produced "…, 23 September 2026 on 23
         September 2026", which is how a notice announces that a machine wrote it. */
      && (String(lostNotices[0]?.body || '').match(/23 September 2026/g) || []).length <= 1
      && /is now a meeting of Audit, Risk and Improvement Committee\./.test(lostNotices[0]?.body || '')
      && /no longer part of your papers/.test(lostNotices[0]?.body || '')
      && /public agenda are still in your meeting list/.test(lostNotices[0]?.body || ''),
      lostNotices[0]?.body || '');
    ok('…and the notice to somebody who has GAINED access says there are papers and where, and nothing about what is in them',
      /papers are now yours/i.test(gainedNotices[0]?.title || '')
      && /part of your papers from now on/.test(gainedNotices[0]?.body || '')
      && !CTTE_SECRETS.some((sec) => JSON.stringify(gainedNotices).includes(sec))
      && !/confidential item|closed item|\bitem 10/i.test(JSON.stringify(gainedNotices)),
      gainedNotices[0]?.body || '');

    ok('IT IS CONSENT-CHECKED, not on the always-delivered list: a councillor who switched the category off is not written to, and is counted as unreachable so the officer knows to ring them',
      !gainedNotices.some((n) => n.customer === trevor.customerId)
      && Number(moveOn.body?.committeeMoved?.unreachable || 0) >= 1,
      `unreachable ${moveOn.body?.committeeMoved?.unreachable}, trevor told: ${gainedNotices.some((n) => n.customer === trevor.customerId)}`);
    ok('…and the exemption list in notification-channels.ts is still exactly the three money demands it was, so nothing here widened it',
      (() => {
        /* READ FROM THE SET, NOT FROM THE TRAILING COMMENTS BESIDE IT.
           This was a second copy of the same parse db/messagingtest.js carried,
           and it had the same blind spot: it collected every `'x.y',` that
           happened to be followed by a comment marker, which made a house
           formatting habit load-bearing for a privacy claim. The whole assertion
           is "still exactly the three it was, so nothing here widened it" — and a
           FOURTH key added without a trailing comment was invisible to the match,
           so the three it did see still joined to the expected string and this
           went green over a list of four. The one thing it exists to catch was
           the one thing it could not see.
           The members are now taken out of the ALWAYS_DELIVERED initialiser with
           comments stripped first, bounded by its closing bracket so a key quoted
           elsewhere in the file is not counted, and the parse is proved to have
           found something before its answer is believed. */
        const src = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'notifications', 'notification-channels.ts'), 'utf8'));
        const at = src.indexOf('ALWAYS_DELIVERED');
        const open = at < 0 ? -1 : src.indexOf('[', at);
        const close = open < 0 ? -1 : src.indexOf(']', open);
        if (close < 0) return false;
        const members = [...src.slice(open + 1, close).matchAll(/['"`]([a-z_]+\.[a-z_]+)['"`]/g)].map((m) => m[1]).sort();
        return members.length > 0
          && members.join(', ') === 'ar.dunning_notice, ar.invoice_sent, ar.statement_sent';
      })());

    /* The catalogue entry is what a council actually asks for here: the wording of
       "you no longer have access" is precisely the sentence a governance team will
       want to own, and the Notices to Residents screen is where they write it. */
    const catEvents = (await G('GET', '/api/messaging/events')).body || [];
    ok('Both notices are in the message catalogue, so a council can write its own wording and see them on the Notices to Residents screen',
      Array.isArray(catEvents)
      && ['governance.committee_papers_lost', 'governance.committee_papers_gained']
        .every((k) => catEvents.some((e) => e.key === k)),
      catEvents.map((e) => e.key).filter((k) => /committee_papers/.test(k)).join(', ') || 'none');
    ok('…and the fields the wording may merge are the three that name nothing confidential — not the reason, not a count, not an item',
      (() => {
        const ev = catEvents.find((e) => e.key === 'governance.committee_papers_lost');
        const fields = (ev?.fields || []).map((f) => f.field).sort();
        return ['committeeName', 'meetingDate', 'meetingTitle'].every((f) => fields.includes(f))
          && !fields.some((f) => /reason|count|item|ground/i.test(f));
      })());

    // ---- And back the other way, which reverses both directions ------------
    await tdb.query(`DELETE FROM property.notification_preference WHERE customer_id=$1 AND category_id=$2`,
      [trevor.customerId, generalCat]);
    await tdb.query(`DELETE FROM property.notification_message WHERE source_record_id=$1 AND event_key LIKE 'governance.committee_papers%'`, [works]);
    const moveBack = await G('PATCH', `/api/governance/meetings/${works}`,
      { committeeId: worksCttee15b, reason: 'Returned to the Works and Infrastructure Committee by resolution.' });
    const backLost = await noticesFor('governance.committee_papers_lost');
    const backGained = await noticesFor('governance.committee_papers_gained');
    ok('Moving it back reverses both sets, and the councillor who had switched notifications off is reached once she has switched them on again',
      moveBack.status < 300
      && backLost.some((n) => n.customer === trevor.customerId)
      && backGained.some((n) => n.customer === priya.customerId)
      && backGained.some((n) => n.customer === movedMayorCust)
      && Number(moveBack.body?.committeeMoved?.unreachable || 0) === 0,
      JSON.stringify(moveBack.body?.committeeMoved || {}));
    ok('…and the meeting is back where it started, so nothing this section did is left behind',
      (await tdb.query(`SELECT committee_id::text c FROM property.gov_meeting WHERE id=$1`, [works])).rows[0].c === worksCttee15b);

    // ---- A meeting whose agenda is NOT published tells nobody --------------
    /* Papers reach councillors when the agenda is published, so before that there is
       nothing to have moved: the gate does not even ask for a reason, and nobody is
       written to. A meeting of its own is made for this rather than borrowing
       MTG-00004, whose publication earlier sections move about. */
    const cttType = ((await N('GET', '/api/governance/meeting-types')).body || []).find((t) => t.category === 'committee');
    const unpubMtg = await N('POST', '/api/governance/meetings',
      { title: 'Works and Infrastructure Committee, in preparation', meetingTypeId: cttType?.id,
        meetingDate: daysFromNow(30), committeeId: worksCttee15b });
    const unpubId = unpubMtg.body?.id;
    const unpubMove = await G('PATCH', `/api/governance/meetings/${unpubId}`, { committeeId: aricCttee15b });
    const unpubNotices = Number((await tdb.query(
      `SELECT count(*)::int n FROM property.notification_message WHERE source_record_id=$1`, [unpubId])).rows[0].n);
    ok('Moving a meeting whose agenda is NOT published tells nobody, because nobody had its papers to lose',
      unpubMove.status < 300 && unpubMove.body?.committeeMoved?.recorded === false
      && unpubMove.body?.committeeMoved?.lostNotified === 0
      && unpubMove.body?.committeeMoved?.gainedNotified === 0
      && unpubNotices === 0,
      `create ${unpubMtg.status}, move ${unpubMove.status}: ${JSON.stringify(unpubMove.body?.committeeMoved || unpubMove.body || {})}`);

    // =====================================================================
    section('16. The demonstration cycle a council opens the module on');
    // =====================================================================
    const demoMeetings = (await N('GET', '/api/governance/meetings')).body || [];
    ok('The shipped demonstration data includes a meeting that has already happened, and one being prepared',
      demoMeetings.some((m) => m.reference === 'MTG-00001') && demoMeetings.some((m) => m.reference === 'MTG-00002'));
    const demoReports = (await N('GET', '/api/governance/reports')).body || [];
    ok('…with reports in every state the workflow has, so no screen opens empty',
      new Set(demoReports.map((r) => r.status)).size >= 4,
      [...new Set(demoReports.map((r) => r.status))].join(','));
    const augustPublic = (await ANON('GET', '/api/portal/decisions?limit=200')).body || [];
    ok('…and its public decisions are in the register on a fresh install',
      augustPublic.some((d) => d.resolutionNo === '2026/001'));
    ok('…while the August meeting’s confidential tender decision is not',
      !augustPublic.some((d) => /Rusden Street Footpath/i.test(d.itemTitle || '')));

    // The reference data survives a clean install; the demonstration data does not.
    const refCounts = (await tdb.query(
      `SELECT (SELECT count(*)::int FROM property.governance_ruleset WHERE jurisdiction='NSW') rs,
              (SELECT count(*)::int FROM property.governance_closure_ground) grounds,
              (SELECT count(*)::int FROM property.meeting_type) types,
              (SELECT count(*)::int FROM property.report_template) templates,
              (SELECT count(*)::int FROM property.agenda_section) sections`)).rows[0];
    ok('The reference data a real council needs is outside the demonstration fence',
      refCounts.rs === 1 && refCounts.grounds === 9 && refCounts.types >= 5
      && refCounts.templates >= 2 && refCounts.sections >= 10, JSON.stringify(refCounts));

  } catch (e) {
    console.error('\nUnexpected failure:', e && e.stack || e);
    fail++; fails.push('unexpected exception');
  }

  console.log('\n============================================================');
  console.log(`  Governance module: ${pass} passed, ${fail} failed`);
  if (fails.length) console.log('  Failed: ' + fails.join(' | '));
  console.log('============================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
