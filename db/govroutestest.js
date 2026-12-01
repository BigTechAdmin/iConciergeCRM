/* =============================================================================
 * LGERP governance, THE PARTS NOTHING WAS WATCHING — and what a councillor
 * is actually entitled to read in the app.
 *
 * db/governancetest.js drives the governance module hard across fifteen
 * sections. This file is deliberately NOT a second copy of that. It covers the
 * sixteen governance routes the route-coverage ratchet listed as addressed by
 * nothing in db/ at all, five of them writes — and, because the two questions
 * turned out to be the same question, what reaches a serving councillor's phone.
 *
 * WHAT CAME OUT OF LOOKING:
 *
 *   1. WITHDRAWING AN AGENDA ITEM DESTROYED ITS SUMMARY. The withdrawal reason
 *      was written over the item's own description — the one printed on the
 *      business paper that had already gone out — so the agenda's history then
 *      read "Withdrawn at the General Manager's request" where it used to say
 *      what the item was about.
 *
 *   2. ANY OFFICER WITH `governance.view` COULD RESOLVE A REVIEW COMMENT ON ANY
 *      REPORT, including one they have no access to and cannot read a word of.
 *      `addComment` tests access carefully; `resolveComment` tested nothing. A
 *      review comment is a reviewer's objection on the record.
 *
 *   3. An action could be LINKED TO A RECORD THAT DOES NOT EXIST, and to an
 *      action that does not exist, because property.gov_link carries no foreign
 *      key on either end — it points at six different registers.
 *
 *   4. Removing a contributor who was not there answered `{ ok: true }`.
 *
 *   5. AND FOR THE COUNCILLOR: the pack went silent about minutes that were not
 *      published yet, never said whether published minutes had been CONFIRMED —
 *      which is the difference between a draft record and the record — and
 *      carried none of the attendance, the declarations of interest, or the
 *      actions arising, all of which were already in the database and already on
 *      the staff screens.
 *
 * Run with Test.bat or:  node govroutestest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_govroutes';
const PORT = 4208;                      // 4208 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null, rtok = null;
async function api(method, p, body, token) {
  const headers = { ...H }; const t = token === undefined ? tok : token;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p) => api('GET', p);
const P = (p, b) => api('POST', p, b);
const DEL = (p) => api('DELETE', p);
const RG = (p) => api('GET', p, null, rtok);
const raw = async (p) => {
  const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } });
  return { status: r.status, text: await r.text() };
};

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
  console.log('LGERP governance-routes self-test — building a throwaway test database…');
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
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const GHOST = '00000000-0000-0000-0000-0000000000ff';

  try {
    /* ===================================================================== */
    section('1. What this officer may do, and what the module is configured to do');
    const access = (await G('/api/governance/my-access')).body;
    ok('The screen is told what this officer may do, rather than hiding controls and finding out on save',
      !!access && access.view === true && 'edit' in access && 'authorise' in access,
      JSON.stringify(access).slice(0, 120));
    const me = (await G('/api/governance/me')).body;
    ok('…and who the server thinks they are, which is what every report decision is made against',
      !!me && ('employeeId' in me || 'userId' in me || 'name' in me), JSON.stringify(me).slice(0, 120));
    const settings = (await G('/api/governance/settings')).body;
    ok('The module\'s own settings load, so a screen is not guessing the council\'s rules',
      !!settings && typeof settings === 'object' && Object.keys(settings).length > 0,
      Object.keys(settings || {}).slice(0, 8).join(', '));

    section('2. Every register says how big it really is');
    for (const [what, p] of [
      ['meetings', '/api/governance/meetings/count'],
      ['reports', '/api/governance/reports/count'],
      ['actions', '/api/governance/actions/count'],
      ['the interests register', '/api/governance/interest-register/count'],
    ]) {
      const c = (await G(p)).body;
      ok(`The ${what} register reports its true total and the ceiling the list applies`,
        typeof c?.total === 'number' && typeof c?.cap === 'number' && c.cap > 0, JSON.stringify(c));
    }
    const actionCount = (await G('/api/governance/actions/count')).body;
    ok('…and the actions count says how many are OVERDUE, which is the number a council asks for',
      typeof actionCount?.overdue === 'number', JSON.stringify(actionCount));
    const mine = (await G('/api/governance/my-actions/count')).body;
    ok('An officer\'s own outstanding actions are counted separately from the whole register',
      typeof mine?.total === 'number' && mine.total <= actionCount.total, JSON.stringify(mine));

    /* ===================================================================== */
    section('3. The agenda and the minutes, printable');
    const meetingId = await val(`SELECT id FROM property.gov_meeting WHERE agenda_published_at IS NOT NULL ORDER BY meeting_date DESC LIMIT 1`);
    const agendaHtml = await raw(`/api/governance/meetings/${meetingId}/agenda-print`);
    ok('The agenda prints as a business paper',
      agendaHtml.status === 200 && /<table|<h1|<h2/i.test(agendaHtml.text) && agendaHtml.text.length > 400,
      `${agendaHtml.status}, ${agendaHtml.text.length} bytes`);
    ok('…carrying the council\'s own name rather than a bare list',
      /council/i.test(agendaHtml.text));
    const minutesMeeting = await val(`SELECT id FROM property.gov_meeting WHERE minutes_published_at IS NOT NULL LIMIT 1`);
    const minutesHtml = await raw(`/api/governance/meetings/${minutesMeeting}/minutes-print`);
    ok('The minutes print too', minutesHtml.status === 200 && minutesHtml.text.length > 400,
      `${minutesHtml.status}, ${minutesHtml.text.length} bytes`);
    /* TWO VARIANTS FROM ONE ROUTE, and the default is the PUBLIC one — which is
       the right way round: the copy that goes out by accident should be the one
       that is safe to go out. The officer's copy is asked for by name and is
       gated on the confidential permission. */
    const closedMinutes = await raw(`/api/governance/meetings/${minutesMeeting}/minutes-print?variant=confidential`);
    const closedTitle = String(await val(
      `SELECT mi.title FROM property.gov_minute_item mi JOIN property.gov_minutes mn ON mn.id=mi.minutes_id
        WHERE mn.meeting_id=$1 AND mi.is_confidential LIMIT 1`, [minutesMeeting]) || '');
    ok('The officer\'s copy, asked for by name, carries the CLOSED items',
      closedMinutes.status === 200 && !!closedTitle && closedMinutes.text.includes(closedTitle),
      `${closedMinutes.status}, looking for "${closedTitle.slice(0, 40)}"`);
    ok('…and the DEFAULT copy does not, so the one that goes out by accident is the safe one',
      !!closedTitle && !minutesHtml.text.includes(closedTitle));

    /* ===================================================================== */
    section('4. Withdrawing an item used to destroy what the item was about');
    const draftMeeting = await val(`SELECT id FROM property.gov_meeting WHERE minutes_published_at IS NULL ORDER BY meeting_date DESC LIMIT 1`);
    const SUMMARY = 'A development application for 9 Poplar Avenue, reported to council for determination.';
    const itemId = await val(
      `INSERT INTO property.agenda_item (meeting_id, section_code, item_no, sort_order, title, summary, status)
       VALUES ($1, 'report', '9.9', 999, 'Test item for withdrawal', $2, 'not_reached') RETURNING id`,
      [draftMeeting, SUMMARY]);
    const REASON = 'Withdrawn at the General Manager\'s request pending further legal advice.';
    const removed = await DEL(`/api/governance/items/${itemId}?reason=${encodeURIComponent(REASON)}`);
    ok('An item can be withdrawn from an agenda that has not been minuted', removed.status < 300, JSON.stringify(removed.body));
    ok('THE ITEM STILL SAYS WHAT IT WAS ABOUT. The reason used to be written over the summary',
      (await val(`SELECT summary FROM property.agenda_item WHERE id=$1`, [itemId])) === SUMMARY,
      String(await val(`SELECT summary FROM property.agenda_item WHERE id=$1`, [itemId])).slice(0, 70));
    ok('…and the reason is kept, in its own right, with when it happened',
      (await val(`SELECT withdrawn_reason FROM property.agenda_item WHERE id=$1`, [itemId])) === REASON
      && (await val(`SELECT withdrawn_at IS NOT NULL FROM property.agenda_item WHERE id=$1`, [itemId])) === true);
    ok('…and the item is withdrawn', (await val(`SELECT status FROM property.agenda_item WHERE id=$1`, [itemId])) === 'withdrawn');
    ok('Withdrawing it twice is refused rather than reported as done',
      (await DEL(`/api/governance/items/${itemId}`)).status === 400);
    ok('An item that is not there is a 404', (await DEL(`/api/governance/items/${GHOST}`)).status === 404);

    /* The agenda of a minuted meeting is part of a record the council has
       issued. Pulling an item out of it is rewriting history. */
    const mintedItem = await val(
      `SELECT ai.id FROM property.agenda_item ai JOIN property.gov_meeting m ON m.id=ai.meeting_id
        WHERE m.minutes_published_at IS NOT NULL AND ai.status <> 'withdrawn' LIMIT 1`);
    const afterMinutes = await DEL(`/api/governance/items/${mintedItem}`);
    ok('AN ITEM CANNOT BE WITHDRAWN AFTER THE MINUTES ARE PUBLISHED, and the refusal says what to do instead',
      afterMinutes.status === 400 && /minutes.*have been published/i.test(afterMinutes.body?.message || '')
      && /correct the minutes/i.test(afterMinutes.body?.message || ''),
      (afterMinutes.body?.message || '').slice(0, 100));

    section('4b. A recording mark against an item');
    const liveItem = await val(
      `SELECT id FROM property.agenda_item WHERE meeting_id=$1 AND status <> 'withdrawn' LIMIT 1`, [draftMeeting]);
    ok('An officer can mark where an item starts in the recording',
      (await P(`/api/governance/items/${liveItem}/recording-mark`, { offsetSeconds: 1265 })).status < 300
      && n(await val(`SELECT recording_offset_seconds FROM property.agenda_item WHERE id=$1`, [liveItem])) === 1265);
    ok('…and a negative offset is refused, because there is no before the start',
      (await P(`/api/governance/items/${liveItem}/recording-mark`, { offsetSeconds: -5 })).status === 400);
    ok('…and marking an item that is not there is a 404',
      (await P(`/api/governance/items/${GHOST}/recording-mark`, { offsetSeconds: 10 })).status === 404);

    /* ===================================================================== */
    section('5. A review comment is a reviewer\'s objection on the record');
    const reportId = await val(`SELECT id FROM property.gov_report ORDER BY created_at LIMIT 1`);
    const sectionId = await val(`SELECT id FROM property.gov_report_section WHERE report_id=$1 ORDER BY sort_order LIMIT 1`, [reportId]);
    const comment = await P(`/api/governance/reports/${reportId}/comments`,
      { sectionId, body: 'The costings in this section do not agree with the attached quote.' });
    ok('A comment can be left on a section of a report', comment.status < 300 && !!comment.body?.id, JSON.stringify(comment.body).slice(0, 90));
    const resolved = await P(`/api/governance/comments/${comment.body.id}/resolve`);
    ok('…and resolved by somebody who has access to that report', resolved.status < 300
      && (await val(`SELECT status FROM property.gov_report_comment WHERE id=$1`, [comment.body.id])) === 'resolved');
    ok('…and resolving it twice is refused', (await P(`/api/governance/comments/${comment.body.id}/resolve`)).status === 400);
    ok('A comment that is not there is a 404, rather than "ok" about nothing',
      (await P(`/api/governance/comments/${GHOST}/resolve`)).status === 404);

    /* THE ONE THAT MATTERED. The route carries governance.view and the method
       used to check nothing else, so any officer with the module open could
       silence a reviewer on a report they cannot read. */
    /* A role that carries governance.view and NOTHING that would give this
       person a part in the report — which is the whole point: the route's own
       permission check passes and the report-level one has to be what refuses. */
    const govRoleId = await val(
      `SELECT id FROM platform.app_role
        WHERE 'governance.view' = ANY(permissions) AND NOT ('*' = ANY(permissions))
        ORDER BY array_length(permissions, 1) LIMIT 1`);
    const stranger = await P('/api/users', {
      username: 'govstranger', displayName: 'Olivia Stranger',
      password: 'Bright-Harbour-74', roleId: govRoleId,
    });
    let stok = null;
    const confReport = await val(`SELECT id FROM property.gov_report WHERE is_confidential ORDER BY created_at LIMIT 1`);
    /* AND a staff profile, because a governance write is attributed to an
       EMPLOYEE and `requireEmployee` refuses an unlinked sign-in first. Without
       this the check would pass for the wrong reason — the attribution gate
       rather than the report gate — and would keep passing if the report gate
       were removed tomorrow. The profile is chosen to have no part in this
       report: not its author, not an invited contributor, and not holding a
       position named as an approver on it, which are the three relationships
       property.gov_report_may_read lets through ahead of confidentiality. */
    const strangerEmp = await val(
      `SELECT e.id FROM property.employee e
        WHERE e.status <> 'terminated' AND e.app_user_id IS NULL
          AND e.id <> (SELECT author_employee_id FROM property.gov_report WHERE id=$1)
          AND NOT EXISTS (SELECT 1 FROM property.gov_report_contributor k
                           WHERE k.report_id=$1 AND k.employee_id=e.id)
          AND NOT EXISTS (SELECT 1 FROM property.gov_report_approval a
                           WHERE a.report_id=$1
                             AND (a.decided_by_employee_id=e.id OR a.approver_position_id=e.position_id))
        ORDER BY e.created_at LIMIT 1`, [confReport]);
    if (stranger.status < 300 && strangerEmp) {
      await db.query(`UPDATE property.employee SET app_user_id=$2 WHERE id=$1`, [strangerEmp, stranger.body?.id]);
    }
    if (stranger.status < 300) {
      // An administrator-set password must be changed on first sign-in, so the
      // session is taken the way the product intends rather than around it.
      const first = await P('/api/auth/login', { username: 'govstranger', password: 'Bright-Harbour-74' });
      stok = first.body?.token;
      const changed = await api('POST', '/api/auth/change-password',
        { oldPassword: 'Bright-Harbour-74', newPassword: 'Quiet-Meadow-Lane-81' }, stok);
      if (changed.status < 300) {
        stok = (await P('/api/auth/login', { username: 'govstranger', password: 'Quiet-Meadow-Lane-81' })).body?.token;
      } else {
        console.log(`    (change-password answered ${changed.status} ${(changed.body?.message || '').slice(0, 60)})`);
      }
    }
    if (stok && confReport && strangerEmp) {
      const confSection = await val(`SELECT id FROM property.gov_report_section WHERE report_id=$1 LIMIT 1`, [confReport]);
      const confComment = await val(
        `INSERT INTO property.gov_report_comment (report_id, section_id, body, status, author_employee_id)
         SELECT $2, $1, 'This recommendation needs the risk assessment attached.', 'open',
                (SELECT id FROM property.employee LIMIT 1) RETURNING id`, [confSection, confReport]);
      const hijack = await api('POST', `/api/governance/comments/${confComment}/resolve`, {}, stok);
      ok('AN OFFICER WITH NO ACCESS TO A REPORT CANNOT RESOLVE A COMMENT ON IT',
        hijack.status === 403 && /access to this report|cannot resolve a comment/i.test(hijack.body?.message || ''),
        `${hijack.status} ${(hijack.body?.message || '').slice(0, 70)}`);
      ok('…and the comment is still open, so the objection was not silenced',
        (await val(`SELECT status FROM property.gov_report_comment WHERE id=$1`, [confComment])) === 'open');
    } else {
      ok('AN OFFICER WITH NO ACCESS TO A REPORT CANNOT RESOLVE A COMMENT ON IT', false,
        `could not build the fixture (user ${stranger.status}, confidential report ${!!confReport}, unrelated staff profile ${!!strangerEmp})`);
    }

    section('5b. Taking a contributor off a report');
    /* A report still being WRITTEN. An authorised one is locked, which is a
       different rule and is governancetest.js's section 8. */
    const draftReport = await val(`SELECT id FROM property.gov_report WHERE status='draft' ORDER BY created_at LIMIT 1`);
    const draftSection = await val(`SELECT id FROM property.gov_report_section WHERE report_id=$1 ORDER BY sort_order LIMIT 1`, [draftReport]);
    const empId = await val(
      `SELECT id FROM property.employee
        WHERE id IS DISTINCT FROM (SELECT author_employee_id FROM property.gov_report WHERE id=$1) LIMIT 1`, [draftReport]);
    const contributor = await P(`/api/governance/reports/${draftReport}/contributors`, { employeeId: empId, sectionIds: [draftSection] });
    ok('A contributor can be invited onto a section of a report', contributor.status < 300, JSON.stringify(contributor.body).slice(0, 80));
    const contribId = await val(`SELECT id FROM property.gov_report_contributor WHERE report_id=$1 ORDER BY invited_at DESC LIMIT 1`, [draftReport]);
    ok('…and removed', (await DEL(`/api/governance/reports/${draftReport}/contributors/${contribId}`)).status < 300
      && (await val(`SELECT count(*) FROM property.gov_report_contributor WHERE id=$1`, [contribId])) === '0');
    ok('…and removing one who is no longer there is refused rather than reported as done',
      (await DEL(`/api/governance/reports/${draftReport}/contributors/${GHOST}`)).status === 404);

    /* ===================================================================== */
    section('6. An action links to a record that exists, or to nothing');
    const actionId = await val(`SELECT id FROM property.gov_action ORDER BY created_at LIMIT 1`);
    const custId = await val(`SELECT id FROM property.customer LIMIT 1`);
    const linked = await P(`/api/governance/actions/${actionId}/links`, { entityCode: 'customer', recordId: custId, note: 'The complainant.' });
    ok('An action can be linked to a customer', linked.status < 300
      && n(await val(`SELECT count(*) FROM property.gov_link WHERE source_kind='action' AND source_id=$1`, [actionId])) >= 1);
    ok('…and linking the same pair again is not a second link',
      (await P(`/api/governance/actions/${actionId}/links`, { entityCode: 'customer', recordId: custId })).status < 300
      && n(await val(`SELECT count(*) FROM property.gov_link WHERE source_kind='action' AND source_id=$1 AND record_id=$2`, [actionId, custId])) === 1);
    const ghostRecord = await P(`/api/governance/actions/${actionId}/links`, { entityCode: 'customer', recordId: GHOST });
    ok('A LINK TO A RECORD THAT DOES NOT EXIST IS REFUSED — gov_link carries no foreign key to stop it',
      ghostRecord.status === 404 && /no customer with that reference/i.test(ghostRecord.body?.message || ''),
      (ghostRecord.body?.message || '').slice(0, 80));
    ok('…and so is a link from an action that does not exist',
      (await P(`/api/governance/actions/${GHOST}/links`, { entityCode: 'customer', recordId: custId })).status === 404);
    ok('…and a kind of record an action cannot be linked to is refused by name',
      (await P(`/api/governance/actions/${actionId}/links`, { entityCode: 'employee', recordId: empId })).status === 400);

    section('6b. A report template gains a section');
    const templateId = await val(`SELECT id FROM property.report_template LIMIT 1`);
    const sec = await P(`/api/governance/report-templates/${templateId}/sections`,
      { code: 'climate_risk', heading: 'Climate risk', guidance: 'What this proposal does to the council\'s exposure.', sortOrder: 95 });
    ok('A council can add a section to its own report template', sec.status < 300 && !!sec.body?.id);
    ok('…and saving the same code again edits it rather than making a second one',
      (await P(`/api/governance/report-templates/${templateId}/sections`, { code: 'climate_risk', heading: 'Climate risk and resilience', sortOrder: 95 })).status < 300
      && n(await val(`SELECT count(*) FROM property.report_template_section WHERE template_id=$1 AND code='climate_risk'`, [templateId])) === 1
      && (await val(`SELECT heading FROM property.report_template_section WHERE template_id=$1 AND code='climate_risk'`, [templateId])) === 'Climate risk and resilience');
    ok('…and a section with no heading is refused',
      (await P(`/api/governance/report-templates/${templateId}/sections`, { code: 'nothing' })).status === 400);

    /* ===================================================================== */
    section('7. WHAT A SERVING COUNCILLOR READS IN THE APP');
    /* The seeded councillor customer is made a serving elected member here, the
       way the governance team would, so the entitlement is real rather than
       asserted. */
    await db.query(
      `INSERT INTO property.councillor (customer_id, full_name, ward, term_start, term_end, is_active)
       SELECT c.id, c.full_name, 'Central', current_date - 400, current_date + 700, true
         FROM property.customer c
        WHERE c.customer_number='CUST-CR-001'
          AND NOT EXISTS (SELECT 1 FROM property.councillor x WHERE x.customer_id=c.id)`);
    rtok = (await P('/api/portal/login', { email: 'councillor@demo.nsw.gov.au', password: 'councillor' })).body?.token;
    ok('A councillor signs in to the resident app with their ordinary portal account', !!rtok);

    const meetings = (await RG('/api/portal/councillor/meetings')).body || [];
    ok('Their meetings list loads, with every meeting the council has held or listed',
      Array.isArray(meetings) && meetings.length > 0, `${meetings.length} meeting(s)`);
    ok('…each saying whether they get the full pack or the public agenda, and why not when not',
      meetings.every((m) => (m.packScope === 'full' || m.packScope === 'public')
        && (m.packScope === 'full' ? m.confidentialWithheldReason === null : typeof m.confidentialWithheldReason === 'string')));

    const minuted = meetings.find((m) => m.minutesPublishedAt);
    const pack = (await RG(`/api/portal/councillor/meetings/${minuted.id}/pack`)).body;
    ok('The pack of a meeting they are entitled to carries the closed items', pack.packScope === 'full'
      && (pack.items || []).some((i) => i.isConfidential));
    ok('…and the minutes, including the closed ones', (pack.minutes || []).length > 0
      && (pack.minutes || []).some((mi) => mi.isConfidential));

    /* THE DISTINCTION THAT WAS MISSING. Minutes are published days after the
       meeting and CONFIRMED at the next one, and until then they are a draft the
       body may still amend. The pack showed them under one heading. */
    ok('THE PACK SAYS WHETHER THE MINUTES HAVE BEEN CONFIRMED, which is the difference between a draft and the record',
      pack.minutesStatus === 'published_unconfirmed' && /NOT yet confirmed/.test(pack.minutesNote || '')
      && 'minutesConfirmedAt' in pack, `${pack.minutesStatus}: ${(pack.minutesNote || '').slice(0, 60)}`);

    const notMinuted = meetings.find((m) => m.agendaPublishedAt && !m.minutesPublishedAt);
    if (notMinuted) {
      const p2 = (await RG(`/api/portal/councillor/meetings/${notMinuted.id}/pack`)).body;
      ok('A MEETING WITH NO MINUTES YET SAYS SO, rather than simply not having a minutes section',
        p2.minutesStatus === 'not_published' && typeof p2.minutesNote === 'string' && p2.minutesNote.length > 30,
        p2.minutesNote);
    } else { ok('A MEETING WITH NO MINUTES YET SAYS SO', false, 'no such meeting in the seed'); }

    ok('THE PACK CARRIES THE ATTENDANCE — who was there, who sent apologies',
      (pack.attendance || []).length > 0 && pack.attendance.every((a) => !!a.name && !!a.status && !!a.office),
      `${(pack.attendance || []).length} member(s): ` + (pack.attendance || []).slice(0, 2).map((a) => `${a.name} ${a.status}`).join(', '));
    ok('THE PACK CARRIES THE INTERESTS DECLARED AT THE MEETING, and what the member did about them',
      (pack.declarations || []).length > 0
      && pack.declarations.every((d) => !!d.councillorName && !!d.interestKind),
      JSON.stringify((pack.declarations || [])[0] || {}).slice(0, 110));
    ok('THE PACK CARRIES THE ACTIONS ARISING, so a councillor can see whether what was resolved is being done',
      (pack.actions || []).length > 0
      && pack.actions.every((a) => !!a.title && !!a.status && 'isOverdue' in a),
      `${(pack.actions || []).length} action(s), ` + (pack.actions || []).filter((a) => a.isOverdue).length + ' overdue');
    ok('…naming the OFFICER carrying each one out, because a councillor is not being handed a task',
      (pack.actions || []).some((a) => !!a.assignedTo));

    section('7b. …and none of it leaks to somebody who is not entitled');
    /* The same councillor, on a committee they do not sit on. */
    const publicMeeting = meetings.find((m) => m.packScope === 'public' && m.agendaPublishedAt);
    if (publicMeeting) {
      const pp = (await RG(`/api/portal/councillor/meetings/${publicMeeting.id}/pack`)).body;
      ok('A meeting they are NOT a member of serves the public agenda and says why',
        pp.packScope === 'public' && pp.confidentialWithheld === true
        && typeof pp.confidentialWithheldReason === 'string' && pp.confidentialWithheldReason.length > 20,
        (pp.confidentialWithheldReason || '').slice(0, 80));
      ok('…with no confidential item in it', (pp.items || []).every((i) => !i.isConfidential));
      ok('…and the attendance still shown, because who was in the room is published with every set of minutes',
        Array.isArray(pp.attendance));
      ok('…while a declaration against a CLOSED item is not, because it would name the item',
        (pp.declarations || []).every((d) => !d.itemNo
          || (pp.items || []).some((i) => i.itemNo === d.itemNo)));
      ok('…and an action arising from a CLOSED resolution is not',
        (pp.actions || []).every((a) => a.isConfidential === false));
    } else { ok('A meeting they are NOT a member of serves the public agenda and says why', false, 'no such meeting in the seed'); }

    const plainResident = (await P('/api/portal/login', { email: 'resident@demo.nsw.gov.au', password: 'resident' })).body?.token;
    if (plainResident) {
      const refused = await api('GET', '/api/portal/councillor/meetings', null, plainResident);
      ok('An ordinary resident is refused the councillor surface by the SERVER, not by a hidden menu',
        refused.status === 403 || refused.status === 404, `${refused.status}`);
    } else {
      ok('An ordinary resident is refused the councillor surface by the SERVER, not by a hidden menu',
        (await api('GET', '/api/portal/councillor/meetings', null, null)).status === 401, 'no seeded plain resident — checked anonymously');
    }
    ok('…and so is a caller with no session at all',
      (await api('GET', '/api/portal/councillor/meetings', null, null)).status === 401);

    section('7c. The councillor\'s other three doors still answer');
    ok('Their own voting history', Array.isArray((await RG('/api/portal/councillor/voting-history')).body));
    ok('Their own declared interests', Array.isArray((await RG('/api/portal/councillor/interests')).body));
    ok('What became of their own requests', Array.isArray((await RG('/api/portal/councillor/request-outcomes')).body));

    /* ===================================================================== */
    section('7d. A SEAT THAT CANNOT REACH ITS OWN PAPERS SAYS SO — to the officer, and to the member');
    /* THE ONE SHE HIT. An officer publishes an agenda, adds themselves to the
       elected members register, opens the resident app and there is NOTHING
       there: no section, no message, no clue. Four conditions decide whether a
       seat reads its own pack, and the easiest to miss is the customer link —
       one field at the bottom of the drawer, warned about in a flash message
       that is gone a moment later. The resident app then cannot help, and must
       not: an account that is not flagged as a councillor is never told the
       section exists, because telling them would be the hint this product
       refuses to give. So the officer's own register is the only place it can
       appear, and before migration 0288 it did not appear anywhere at all. */
    const seatCust = await val(`SELECT id FROM property.customer WHERE customer_number='CUST-CR-001'`);

    // A seat with no customer link: inert, and the register has to say so.
    const bare = await P('/api/governance/councillors', { fullName: 'Unlinked Seat Test', ward: 'West' });
    const reg1 = (await G('/api/governance/councillors?includeFormer=true')).body || [];
    const bareRow = reg1.find((r) => r.id === bare.body?.id);
    ok('A seat saved with NO customer link is reported as unreachable on the register, not left looking normal',
      bareRow?.portalState === 'no_customer' && /not linked to a sign-in/i.test(bareRow?.portalNote || ''),
      `${bareRow?.portalState} · ${(bareRow?.portalNote || '').slice(0, 60)}`);
    ok('…and a seat that IS linked and serving reads as reachable, so the column is not a badge on every row',
      (reg1.find((r) => r.customerId === seatCust) || {}).portalState === 'ok'
      && (reg1.find((r) => r.customerId === seatCust) || {}).portalNote === null);

    /* THE FOUR REFUSALS ARE FOUR DIFFERENT SENTENCES. One sentence used to serve
       all of them — "ask the governance team to add you to the elected members
       register" — and it was true for exactly one. The other three are already
       ON the register, so it sent them to the governance team with the wrong
       question, and the app prints the server's sentence where the menu entry
       would have been, so it is the only thing they read about it. */
    const crId = await val(`SELECT id FROM property.councillor WHERE customer_id=$1`, [seatCust]);
    const refusalFor = async () => {
      const r = await RG('/api/portal/councillor/meetings');
      return { status: r.status, message: r.body?.message || '' };
    };
    const restore = async () => db.query(
      `UPDATE property.councillor SET is_active=true, term_start=current_date - 400, term_end=current_date + 700 WHERE id=$1`, [crId]);

    await db.query(`UPDATE property.councillor SET term_start=current_date + 30 WHERE id=$1`, [crId]);
    const notYet = await refusalFor();
    ok('A term that has NOT STARTED says the term has not started, and when the papers will appear',
      notYet.status === 403 && /term has not started/i.test(notYet.message) && !/add you to the elected/i.test(notYet.message),
      notYet.message.slice(0, 90));
    await restore();

    await db.query(`UPDATE property.councillor SET term_end=current_date - 1 WHERE id=$1`, [crId]);
    const ended = await refusalFor();
    ok('A term that has ENDED says the term has ended, rather than telling a four-year member to get themselves added to a register they are on',
      ended.status === 403 && /term .* has ended/i.test(ended.message) && !/add you to the elected/i.test(ended.message),
      ended.message.slice(0, 90));
    await restore();

    await db.query(`UPDATE property.councillor SET is_active=false WHERE id=$1`, [crId]);
    const stood = await refusalFor();
    ok('A seat marked NOT SERVING says that, and says who can put it back',
      stood.status === 403 && /not serving/i.test(stood.message) && /make the seat active again/i.test(stood.message),
      stood.message.slice(0, 90));
    await restore();

    await db.query(`UPDATE property.customer SET is_councillor=false WHERE id=$1`, [seatCust]);
    const unflag = await refusalFor();
    ok('A seat whose CUSTOMER FLAG has been cleared says the link is broken — the one nobody would ever guess',
      unflag.status === 403 && /not marked as an elected/i.test(unflag.message) && /re-link/i.test(unflag.message),
      unflag.message.slice(0, 90));
    const reg2 = (await G('/api/governance/councillors?includeFormer=true')).body || [];
    ok('…and the officer sees the same break on the register, phrased as something they can fix',
      (reg2.find((r) => r.id === crId) || {}).portalState === 'not_flagged'
      && /re-link the seat/i.test((reg2.find((r) => r.id === crId) || {}).portalNote || ''));
    await db.query(`UPDATE property.customer SET is_councillor=true WHERE id=$1`, [seatCust]);

    // And back to normal, because every later assertion depends on it.
    ok('Putting the seat right restores the papers, so none of the above is a one-way door',
      (await RG('/api/portal/councillor/meetings')).status === 200);

    /* AND THE SILENCE STAYS SILENT. The whole point of the register column is
       that the resident app cannot be the one to explain this — so a plain
       resident must still be refused in a way that reveals nothing about a
       section that was never theirs, and in particular must not be handed one of
       the four sentences above, each of which admits the surface exists. */
    const plainTok = (await P('/api/portal/register', {
      email: 'gov.plain@example.com', password: 'Lantern-Glass-3912', fullName: 'Plain Resident',
    })).body?.token;
    const plain = await api('GET', '/api/portal/councillor/meetings', null, plainTok);
    ok('An ordinary resident is still refused without being told a term, a seat or a register exists for them',
      plain.status === 403 && /for serving councillors/i.test(plain.body?.message || '')
      && !/your (seat|term)/i.test(plain.body?.message || ''),
      (plain.body?.message || '').slice(0, 90));

    /* ===================================================================== */
    section('8. None of the staff routes answer without a staff session');
    const anon = [
      ['GET', '/api/governance/me'], ['GET', '/api/governance/my-access'], ['GET', '/api/governance/settings'],
      ['GET', '/api/governance/meetings/count'], ['GET', '/api/governance/reports/count'],
      ['GET', '/api/governance/actions/count'], ['GET', '/api/governance/my-actions/count'],
      ['GET', '/api/governance/interest-register/count'],
      ['GET', `/api/governance/meetings/${meetingId}/agenda-print`],
      ['GET', `/api/governance/meetings/${minutesMeeting}/minutes-print`],
      ['DELETE', `/api/governance/items/${GHOST}`],
      ['DELETE', `/api/governance/reports/${reportId}/contributors/${GHOST}`],
      ['POST', `/api/governance/items/${GHOST}/recording-mark`],
      ['POST', `/api/governance/comments/${GHOST}/resolve`],
      ['POST', `/api/governance/actions/${GHOST}/links`],
      ['POST', `/api/governance/report-templates/${templateId}/sections`],
    ];
    const held = tok; tok = null;
    const answered = [];
    for (const [m, p] of anon) { const r = await api(m, p, m === 'GET' ? null : {}); if (r.status !== 401) answered.push(`${m} ${p} → ${r.status}`); }
    tok = held;
    ok(`All ${anon.length} of these routes refuse an unauthenticated caller`, answered.length === 0, answered.join(' | '));
    ok('…and a RESIDENT session is not a staff session either',
      (await api('GET', '/api/governance/settings', null, rtok)).status === 401);
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  GOVERNANCE ROUTES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The governance module behaves, and a councillor reads what they are entitled to.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Governance-routes self-test could not run:', e.stack || e.message); process.exit(2); });
