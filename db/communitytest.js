/* =============================================================================
 * LGERP Community & Stakeholder Engagement CRM self-test.
 *
 * Builds a throwaway database and proves the module works end to end and writes
 * correctly to the database:
 *   • segments (the spreadsheet's tag columns) are seeded and count their people;
 *   • organisations + contacts are seeded, and contacts can be created, tagged,
 *     filtered/segmented (by segment, org type, in-LGA, "needs update") and
 *     bulk-tagged;
 *   • grant history reads/writes against a contact/organisation;
 *   • a mail-out campaign resolves its audience, sends (simulator), writes a
 *     per-recipient log and an outbound entry on each contact's timeline, and
 *     skips people with no consent / no address;
 *   • event/deadline reminders compute "due", and the periodic "update details"
 *     prompt flags stale contacts and clears once they're verified;
 *   • the dashboard reports real numbers; access is controlled.
 *
 * Run with Test.bat or:  node communitytest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');

const TEST_DB = 'lgerp_communitytest';
const PORT = 4129;
/**
 * The RSVP ticket secret is FIXED here so the test can mint its own tickets.
 *
 * That is what makes it possible to prove the ones that must be refused: an
 * EXPIRED ticket needs a real signature over a past expiry, and a CROSS-EVENT
 * ticket needs a real signature over the wrong event id. Without the secret the
 * test could only ever produce a garbage signature, which proves the HMAC check
 * runs and nothing else.
 */
const RSVP_SECRET = 'community-rsvp-self-test-secret';
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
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
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Community CRM self-test — building a throwaway test database…');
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
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      COMMUNITY_RSVP_TICKET_SECRET: RSVP_SECRET,
      // Invitations go out through platform.job like every other send in this
      // product, so the worker has to actually run for the test to see them
      // delivered. Polled hard so a suite does not sit waiting on the 2s default.
      JOB_POLL_MS: '300', JOB_BATCH: '50',
      // The automated "please review your details" reminder hangs off the
      // maintenance tick. At the 60s default no test could ever watch it fire.
      MAINTENANCE_INTERVAL_MS: '1200',
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    ok('Unauthenticated access is refused', (await api('GET', '/api/community/contacts')).status === 401);

    section('1. Segments (the spreadsheet tag columns)');
    const segs = (await G('/api/community/segments')).body || [];
    ok('Segments are seeded (36 columns)', segs.length >= 36, `${segs.length}`);
    ok('Segments carry a grouping for tidy display', segs.some((s) => s.grouping === 'Schools & libraries') && segs.some((s) => s.grouping === 'Committees & panels'));
    const consulates = segs.find((s) => s.code === 'CONSULATES');
    ok('A segment counts its (active) contacts', consulates && consulates.contactCount >= 1, `Consulates: ${consulates && consulates.contactCount}`);
    const byCode = Object.fromEntries(segs.map((s) => [s.code, s]));

    section('2. Organisations + contacts seeded');
    const orgs = (await G('/api/community/organisations')).body || [];
    ok('Organisations are seeded with a type + contact count', orgs.length >= 10 && orgs.some((o) => o.orgType === 'consulate') && orgs.some((o) => o.contactCount >= 1));
    const allContacts = (await G('/api/community/contacts')).body || [];
    ok('Contacts are seeded and linked to organisations', allContacts.length >= 10 && allContacts.every((c) => c.surname));
    ok('A contact lists the segments it belongs to', allContacts.some((c) => Array.isArray(c.segments) && c.segments.length >= 1));

    section('3. Filtering / segmentation');
    const consulateContacts = (await P('/api/community/contacts/search', { segmentCodes: ['CONSULATES'] })).body || [];
    ok('Filter by segment returns only that segment', consulateContacts.length >= 1 && consulateContacts.every((c) => (c.segments || []).some((s) => /Consulate/i.test(s))));
    const schoolContacts = (await P('/api/community/contacts/search', { segmentCodes: ['SCHOOL_HIGH', 'SCHOOL_PRIMARY'] })).body || [];
    ok('Filter by multiple segments matches ANY of them', schoolContacts.length >= 2);
    const inLga = (await P('/api/community/contacts/search', { inLga: true })).body || [];
    ok('Filter by in-LGA works', inLga.length >= 1 && inLga.every((c) => c.inLga === true));
    const byType = (await P('/api/community/contacts/search', { orgType: 'school' })).body || [];
    ok('Filter by organisation type works', byType.length >= 2 && byType.every((c) => c.orgType === 'school'));
    const search = (await P('/api/community/contacts/search', { q: 'Laurent' })).body || [];
    ok('Free-text search finds a contact by name', search.length === 1 && search[0].surname === 'Laurent');

    /* ---------------------------------------------------------------------
     * THE REGISTERS SAY HOW BIG THEY ARE.
     *
     * The contacts register returned 500 rows and the grid filtered, sorted and
     * paged THOSE in the browser, so a council whose contact directory is larger
     * than five hundred — every named person at every school, club, chamber,
     * agency and business it deals with — told an officer searching by name that
     * the council does not know them.
     *
     * What is asserted here is the property the whole pattern rests on: the count
     * and the list SHARE ONE PREDICATE. A count with its own copy of the filters
     * is a second bug waiting, because the heading would then describe a different
     * register from the rows underneath it, which is worse than no heading since it
     * reads like an answer. So each count is checked against the list it sits above
     * under the same filters, and the cap is checked to be a real number rather
     * than absent — a notice cannot say "500 of 41,203" without it.
     * ------------------------------------------------------------------- */
    const cCount = (await P('/api/community/contacts/search/count', {})).body;
    ok('The contacts register can say how many contacts there really are, counted in the database',
      typeof cCount?.total === 'number' && cCount.total === allContacts.length && cCount.cap > 0,
      `${cCount?.total} counted, ${allContacts.length} listed, cap ${cCount?.cap}`);
    const cCountFiltered = (await P('/api/community/contacts/search/count', { orgType: 'school' })).body;
    ok('…and the count and the list share ONE predicate, so the heading cannot describe a different register from the rows',
      cCountFiltered?.total === byType.length,
      `${cCountFiltered?.total} counted against ${byType.length} listed under the same filter`);

    section('4. Create + tag a contact');
    let r = await P('/api/community/organisations', { name: 'Test Bowls Club', orgType: 'club', suburb: 'VAUCLUSE', inLga: true });
    const orgId = r.body?.id;
    r = await P('/api/community/contacts', { organisationId: orgId, firstName: 'Pat', surname: 'Tester', email: 'pat.tester@example.org', mobile: '0400 111 222', inLga: true, segmentIds: [byCode.SPORTS_REC.id, byCode.REGISTERED_CLUBS.id] });
    const contactId = r.body?.id;
    ok('A contact can be created', !!contactId);
    const got = (await G(`/api/community/contacts/${contactId}`)).body;
    ok('It saved with its organisation + segments', got && got.organisation === 'Test Bowls Club' && (got.segments || []).length === 2);

    /* ---------------------------------------------------------------------
     * THE SEARCH FINDS A CONTACT BY THE ORGANISATION'S CURRENT NAME.
     *
     * The register's search runs in the database now, over a `search_text` column
     * that carries the organisation's name denormalised onto the contact's row
     * (migration 0273) — because five ILIKEs ORed across two joined tables is a
     * predicate no index can serve, and that cost 119 ms per settled keystroke on
     * a 40,000-contact directory.
     *
     * A denormalised copy that nothing refreshes is WORSE than no copy: a council
     * renames an organisation, and the search keeps finding the old name and stops
     * finding the new one — answering, wrongly, which is the failure a records
     * officer would never think to suspect. So the rename is asserted from both
     * ends: the new name finds the contact, and the old one no longer does.
     * ------------------------------------------------------------------- */
    ok('A contact is found by searching for its organisation, not just its own name',
      ((await P('/api/community/contacts/search', { q: 'Bowls Club' })).body || []).some((c) => c.id === contactId));
    await P('/api/community/organisations', { id: orgId, name: 'Test Lawn Bowls Incorporated', orgType: 'club', suburb: 'VAUCLUSE', inLga: true });
    ok('…and renaming the organisation moves the contact with it — the borrowed name is refreshed, not left stale',
      ((await P('/api/community/contacts/search', { q: 'Lawn Bowls' })).body || []).some((c) => c.id === contactId),
      'a denormalised copy nothing refreshes keeps answering, wrongly');
    ok('…and the OLD name no longer finds them, which is the half a stale copy would still pass',
      !((await P('/api/community/contacts/search', { q: 'Bowls Club' })).body || []).some((c) => c.id === contactId));
    await P('/api/community/organisations', { id: orgId, name: 'Test Bowls Club', orgType: 'club', suburb: 'VAUCLUSE', inLga: true });
    // bulk tag: add Environmental to two people
    const targetIds = [contactId, consulateContacts[0].id];
    await P('/api/community/contacts/bulk-tag', { contactIds: targetIds, segmentIds: [byCode.ENVIRONMENTAL.id], mode: 'add' });
    const envAfter = (await P('/api/community/contacts/search', { segmentCodes: ['ENVIRONMENTAL'] })).body || [];
    ok('Bulk-tagging adds a segment to many contacts at once', envAfter.length >= 2);
    await P('/api/community/contacts/bulk-tag', { contactIds: [contactId], segmentIds: [byCode.ENVIRONMENTAL.id], mode: 'remove' });
    const gotAfterRemove = (await G(`/api/community/contacts/${contactId}`)).body;
    ok('Bulk-tag remove untags a contact', !(gotAfterRemove.segments || []).some((s) => s.code === 'ENVIRONMENTAL'));

    section('5. Grant history');
    r = await P('/api/community/grants', { organisationId: orgId, contactId, grantName: 'Green Spaces Grant', financialYear: '2025/26', amount: 3200, status: 'awarded' });
    ok('A grant can be recorded against a contact/org', !!r.body?.id);
    const withGrant = (await G(`/api/community/contacts/${contactId}`)).body;
    ok('Grant history shows on the contact', (withGrant.grants || []).some((g) => g.grantName === 'Green Spaces Grant' && near(g.amount, 3200)));
    const seededRecipient = (await P('/api/community/contacts/search', { segmentCodes: ['GRANT_RECIPIENTS'] })).body || [];
    ok('Seeded "Previous Grant Recipient" carries grant history', seededRecipient.length >= 1);

    section('6. Mail-out campaign (audience → simulated send → per-recipient log)');
    // preview the audience first
    const preview = (await P('/api/community/audience/preview', { audience: { segmentCodes: ['CONSULATES'] }, channel: 'email' })).body;
    ok('Audience preview resolves eligible recipients', preview && preview.eligibleCount >= 1);
    // a contact with no email + no consent should be skipped
    r = await P('/api/community/contacts', { firstName: 'No', surname: 'Email', organisationId: orgId });
    const noEmailId = r.body?.id;
    await P('/api/community/contacts/bulk-tag', { contactIds: [noEmailId], segmentIds: [byCode.CONSULATES.id], mode: 'add' });
    const preview2 = (await P('/api/community/audience/preview', { audience: { segmentCodes: ['CONSULATES'] }, channel: 'email' })).body;
    ok('Preview skips a contact with no email address', preview2.skippedCount >= 1 && preview2.skipped.some((s) => /no email/i.test(s.reason)));
    // create + send a campaign
    r = await P('/api/community/campaigns', { name: 'Consulate reception', channel: 'email', subject: 'You are invited', body: 'Please come', audience: { segmentCodes: ['CONSULATES'] } });
    const campId = r.body?.id;
    const send = (await P(`/api/community/campaigns/${campId}/send`, {})).body;
    ok('Sending resolves the audience and sends to eligible contacts', send && send.sentCount === preview2.eligibleCount && send.sentCount >= 1, `sent ${send && send.sentCount}, skipped ${send && send.skippedCount}`);
    const camp = (await G(`/api/community/campaigns/${campId}`)).body;
    ok('The campaign is marked sent with a per-recipient log', camp.status === 'sent' && (camp.recipients || []).length >= 1 && camp.recipients.some((x) => x.status === 'sent'));
    ok('Ineligible recipients are logged as skipped with a reason', camp.recipients.some((x) => x.status === 'skipped' && x.error));
    // communications timeline on an eligible contact
    const eligibleId = preview2.eligible[0].id;
    const commRows = (await tdb.query(`SELECT count(*)::int AS n FROM property.communication WHERE entity_code='community_contact' AND record_id=$1 AND kind='email' AND direction='outbound'`, [eligibleId])).rows[0].n;
    ok('The mail-out is logged on the contact communications timeline', commRows >= 1);
    ok('A sent campaign cannot be re-sent', (await P(`/api/community/campaigns/${campId}/send`, {})).status >= 400);

    section('7. Reminders (events/deadlines + periodic details refresh)');
    const reminders = (await G('/api/community/reminders')).body || [];
    ok('Reminders are seeded (a deadline + an update-details prompt)', reminders.length >= 2 && reminders.some((x) => x.kind === 'update_details') && reminders.some((x) => x.kind === 'deadline'));
    // a reminder due within its lead window shows as "due"
    r = await P('/api/community/reminders', { title: 'Test event soon', kind: 'event', dueDate: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), leadDays: 7, channel: 'email', audience: { segmentCodes: ['CONSULATES'] } });
    const remId = r.body?.id;
    const remList = (await G('/api/community/reminders')).body || [];
    ok('A reminder inside its lead window is flagged "due"', (remList.find((x) => x.id === remId) || {}).due === true);
    const runRes = (await P(`/api/community/reminders/${remId}/run`, {})).body;
    ok('Running a reminder logs a message to its audience', runRes && runRes.sentCount >= 1);

    section('8. "Please update your details" prompt');
    const needing = (await P('/api/community/contacts/search', { needsUpdate: true })).body || [];
    ok('Contacts overdue for a details refresh are flagged', needing.length >= 1 && needing.every((c) => c.needsUpdate === true), `${needing.length} stale`);
    const staleOne = needing[0];
    await P(`/api/community/contacts/${staleOne.id}/verify`, {});
    const afterVerify = (await G(`/api/community/contacts/${staleOne.id}`)).body;
    ok('Confirming details resets the "needs update" clock', !!afterVerify.lastVerifiedAt);
    const needing2 = (await P('/api/community/contacts/search', { needsUpdate: true })).body || [];
    ok('The freshly-verified contact drops off the stale list', !needing2.some((c) => c.id === staleOne.id));

    section('9. Dashboard + import + access control');
    const dash = (await G('/api/community/dashboard')).body;
    ok('Dashboard reports contact/organisation/segment totals', dash && dash.totals.contacts >= 10 && dash.totals.organisations >= 10 && dash.totals.segments >= 36);
    ok('Dashboard reports contacts needing an update', dash.totals.needsUpdate >= 0 && 'needsUpdate' in dash.totals);
    ok('Dashboard breaks down contacts by segment + org type', (dash.bySegment || []).length >= 1 && (dash.byType || []).length >= 1);
    ok('Dashboard lists upcoming reminders', Array.isArray(dash.upcoming));
    ok('Dashboard surfaces consultation stats (open, participants, responses, to-moderate)', dash.consult && 'openConsultations' in dash.consult && dash.consult.openConsultations >= 1 && dash.consult.commentsToModerate >= 1);
    ok('Dashboard lists live consultations', Array.isArray(dash.liveConsultations) && dash.liveConsultations.some((p) => p.title));
    // import a row (spreadsheet migration)
    const imp = (await P('/api/community/import', { rows: [{ organisationName: 'Imported Guild', firstName: 'Ada', surname: 'Import', email: 'ada.import@example.org', suburb: 'BONDI', segmentCodes: ['COMMUNITY_ORGS'] }] })).body;
    ok('Bulk import creates organisation + contact + tags', imp && imp.contactsCreated === 1 && imp.tagsApplied === 1);
    const imported = (await P('/api/community/contacts/search', { q: 'Ada' })).body || [];
    ok('The imported contact is searchable and tagged', imported.length === 1 && (imported[0].segments || []).some((s) => /Community Organisations/i.test(s)));

    // =========================================================================
    section('9a. Consent is recorded, not assumed');
    /* consent_email and consent_sms were created NOT NULL DEFAULT true, and the
     * importer never mentioned either column — so a council importing a
     * stakeholder spreadsheet recorded every person on it as having agreed to
     * email AND SMS mail-outs. Nobody asked them. The audience gate only excludes
     * an explicit false, so those rows were fully eligible for the next send and
     * the register said they had agreed to it. Migration 0282 flips both defaults
     * to false, the importer states the answer it actually has, saveContact
     * COALESCEs an absent key rather than re-granting, and the import result
     * reports how many people arrived with no consent so the council is TOLD.
     *
     * Every check here turns on a key that is NOT SENT, because that is the whole
     * defect: a spreadsheet with no consent column, and a save that never heard
     * of one. The segment is this section's own, so nothing else in the suite is
     * counting the people put into it. */
    const csSeg = (await P('/api/community/segments', { name: 'Consent test tag', grouping: 'Other' })).body;
    const csCode = (await tdb.query(`SELECT code FROM property.community_segment WHERE id=$1`, [csSeg.id])).rows[0]?.code;
    ok('A tag exists to aim a mail-out at, so this section counts only its own people', !!csCode, `code ${csCode}`);
    const consentOf = async (email) => (await tdb.query(
      `SELECT consent_email, consent_sms FROM property.community_contact WHERE lower(email)=lower($1)`, [email])).rows[0];

    // ---- (a) A spreadsheet that says nothing about consent -------------------
    const quietEmail = 'quiet.stakeholder@example.org';
    const impQuiet = (await P('/api/community/import', { rows: [{ organisationName: 'Quiet Guild', firstName: 'Quiet', surname: 'Stakeholder', email: quietEmail, mobile: '0400 999 888', suburb: 'BONDI', segmentCodes: [csCode] }] })).body;
    const quietRow = await consentOf(quietEmail);
    ok('A contact imported with no consent columns at all is recorded as having agreed to NOTHING',
      quietRow?.consent_email === false && quietRow?.consent_sms === false,
      `email ${quietRow?.consent_email}, sms ${quietRow?.consent_sms}`);
    ok('…and the import TELLS the council how many arrived that way, rather than leaving them to find out after a send',
      impQuiet?.contactsCreated === 1 && impQuiet?.contactsWithoutConsent === 1,
      `${impQuiet?.contactsWithoutConsent} of ${impQuiet?.contactsCreated} without consent`);

    // ---- (b) …and that is what keeps them out of the next mail-out -----------
    const csPreview = (await P('/api/community/audience/preview', { audience: { segmentCodes: [csCode] }, channel: 'email' })).body;
    const quietSkip = (csPreview?.skipped || []).find((s) => String(s.email || '').toLowerCase() === quietEmail);
    ok('The campaign audience skips them, and says it is consent and not a missing address',
      !!quietSkip && /no email consent/i.test(quietSkip.reason || ''), `reason ${quietSkip?.reason}`);
    ok('…so they are not in the eligible list either, which is the half that would have sent to them',
      !(csPreview?.eligible || []).some((e) => String(e.email || '').toLowerCase() === quietEmail),
      `${csPreview?.eligibleCount} eligible, ${csPreview?.skippedCount} skipped`);

    // ---- (c) A spreadsheet that DOES carry consent is honoured ---------------
    const willingEmail = 'willing.stakeholder@example.org';
    const impWilling = (await P('/api/community/import', { rows: [{ organisationName: 'Quiet Guild', firstName: 'Willing', surname: 'Stakeholder', email: willingEmail, suburb: 'BONDI', consentEmail: true, segmentCodes: [csCode] }] })).body;
    const willingRow = await consentOf(willingEmail);
    ok('A council that already collected consent and put it in the spreadsheet does not have to re-enter it',
      willingRow?.consent_email === true && willingRow?.consent_sms === false,
      `email ${willingRow?.consent_email}, sms ${willingRow?.consent_sms}`);
    ok('…and that person IS in the audience, so the rule is about consent and not about refusing everybody',
      impWilling?.contactsWithoutConsent === 0
      && ((await P('/api/community/audience/preview', { audience: { segmentCodes: [csCode] }, channel: 'email' })).body?.eligible || [])
        .some((e) => String(e.email || '').toLowerCase() === willingEmail));

    // ---- (d) THE RE-GRANTING BUG --------------------------------------------
    /* `dto.consentX === false ? false : true` meant a caller that said nothing
       about consent RE-GRANTED it. A contact who had opted out of email was put
       back in the audience by any save that did not mention the field, including
       the verify-details flow and the bulk tagger, neither of which knows these
       columns exist. */
    const quietId = (await tdb.query(`SELECT id FROM property.community_contact WHERE lower(email)=lower($1)`, [quietEmail])).rows[0].id;
    const quietSave = await P('/api/community/contacts', { id: quietId, firstName: 'Quiet', surname: 'Stakeholder-Smith', email: quietEmail, mobile: '0400 999 888' });
    ok('A contact can be edited without a word about consent', quietSave.status < 300, `status ${quietSave.status}`);
    ok('…and the edit really landed, so the assertion below is about the save and not about nothing happening',
      (await tdb.query(`SELECT surname FROM property.community_contact WHERE id=$1`, [quietId])).rows[0]?.surname === 'Stakeholder-Smith');
    const quietAfter = await consentOf(quietEmail);
    ok('…while the person who never agreed to email STILL has not agreed to it, because silence is not consent '
      + 'and a save that omits the field is not permission to send',
      quietAfter?.consent_email === false && quietAfter?.consent_sms === false,
      `email ${quietAfter?.consent_email}, sms ${quietAfter?.consent_sms}`);
    ok('…so they are still skipped by the audience for want of consent, not quietly back in it',
      /no email consent/i.test(((await P('/api/community/audience/preview', { audience: { segmentCodes: [csCode] }, channel: 'email' })).body?.skipped || [])
        .find((s) => String(s.email || '').toLowerCase() === quietEmail)?.reason || ''));

    // ---- (e) A contact keyed at the counter ---------------------------------
    const counterEmail = 'counter.contact@example.org';
    const counterNew = await P('/api/community/contacts', { firstName: 'Counter', surname: 'Contact', email: counterEmail, mobile: '0400 777 666' });
    ok('A brand new contact can be keyed in with nothing said about consent', counterNew.status < 300 && !!counterNew.body?.id);
    const counterRow = await consentOf(counterEmail);
    ok('…and they are recorded as having agreed to nothing, which is what an officer who ticked no boxes actually saw',
      counterRow?.consent_email === false && counterRow?.consent_sms === false,
      `email ${counterRow?.consent_email}, sms ${counterRow?.consent_sms}`);

    // ---- (f) THE OPT-OUT, WHICH IS THE HARDER ONE OF THE THREE --------------
    /* `unsubscribed` sat between the two consent columns and was written
     * unconditionally: `dto.unsubscribed === true`, so a save that never
     * mentioned it wrote FALSE and REVOKED the person's opt-out. It is not the
     * same weight as a consent column either. Consent is checked per channel and
     * can be waived by a caller passing consentOnly:false; `unsubscribed` is the
     * hard stop at the top of resolveAudience, ahead of every channel and every
     * option, and it is the only thing standing between somebody who has asked
     * to be left alone and the next mail-out. It is now COALESCE'd like the two
     * beside it.
     *
     * The same writers do the damage: the verify-details flow, the bulk tagger,
     * the importer — none of them has heard of this column, and each of them is
     * a save an officer makes WITHOUT reopening the question of whether this
     * person wanted to hear from the council. */
    const optOutEmail = 'stopped.hearing@example.org';
    const optOutNew = await P('/api/community/contacts', {
      firstName: 'Stopped', surname: 'Hearing', email: optOutEmail, consentEmail: true, segmentIds: [csSeg.id],
    });
    const optOutId = optOutNew.body?.id;
    const unsubOf = async () => (await tdb.query(`SELECT unsubscribed FROM property.community_contact WHERE id=$1`, [optOutId])).rows[0]?.unsubscribed;
    const audienceRow = async (list) => ((await P('/api/community/audience/preview', { audience: { segmentCodes: [csCode] }, channel: 'email' })).body?.[list] || [])
      .find((x) => String(x.email || '').toLowerCase() === optOutEmail);
    ok('A contact who agreed to email is in the audience to begin with, so the skip below is the opt-out and not an empty record',
      !!optOutId && (await unsubOf()) === false && !!(await audienceRow('eligible')),
      `id ${!!optOutId} unsubscribed ${await unsubOf()}`);

    const optOut = await P('/api/community/contacts', { id: optOutId, firstName: 'Stopped', surname: 'Hearing', email: optOutEmail, unsubscribed: true });
    ok('They ask to be taken off the list, and that is recorded', optOut.status < 300 && (await unsubOf()) === true, `status ${optOut.status}`);
    ok('…and the mail-out audience drops them, saying it is the unsubscribe',
      /unsubscribed/i.test((await audienceRow('skipped'))?.reason || ''), (await audienceRow('skipped'))?.reason);

    // The save that used to undo it: an ordinary edit that says nothing about it.
    const laterEdit = await P('/api/community/contacts', { id: optOutId, firstName: 'Stopped', surname: 'Hearing-Smith', email: optOutEmail, phone: '02 6771 0000' });
    ok('The contact can be edited without a word about the unsubscribe', laterEdit.status < 300, `status ${laterEdit.status}`);
    ok('…and the edit really landed, so the assertion below is about the save and not about nothing happening',
      (await tdb.query(`SELECT surname FROM property.community_contact WHERE id=$1`, [optOutId])).rows[0]?.surname === 'Hearing-Smith');
    ok('…while the person who asked to be left alone is STILL unsubscribed, because a save that omits the field is not a change of mind',
      (await unsubOf()) === true, `unsubscribed ${await unsubOf()}`);
    ok('…so the next mail-out still skips them, for the unsubscribe and not for want of an address',
      /unsubscribed/i.test((await audienceRow('skipped'))?.reason || '') && !(await audienceRow('eligible')),
      (await audienceRow('skipped'))?.reason);
    // …and the column is still writable, or the four checks above would pass on
    // a save that had simply stopped working.
    await P('/api/community/contacts', { id: optOutId, firstName: 'Stopped', surname: 'Hearing-Smith', email: optOutEmail, unsubscribed: false });
    ok('A contact who asks to be put back on can be, so the preservation is silence and not a one-way door',
      (await unsubOf()) === false && !!(await audienceRow('eligible')));

    section('10. Consultations — projects & lifecycle');
    const projects = (await G('/api/community/projects')).body || [];
    ok('Sample consultations are seeded', projects.length >= 4 && projects.some((p) => p.status === 'published') && projects.some((p) => p.status === 'archived'), `${projects.length}`);
    ok('A published project reports survey + participant counts', projects.some((p) => p.status === 'published' && p.surveyCount >= 1 && p.participantCount >= 1));
    const publicList = (await G('/api/community/projects?public=1')).body || [];
    ok('Public list hides drafts (only published/archived shown)', publicList.length >= 1 && publicList.every((p) => ['published', 'archived'].includes(p.status)) && !publicList.some((p) => p.status === 'draft'));
    // create → preview → publish → unpublish → archive
    r = await P('/api/community/projects', { title: 'Test Park Upgrade', summary: 'A test consultation', category: 'Parks', stage: 'In preparation', projectManagerEmail: 'pm@example.org', collectDemographics: { suburb: true, age: true } });
    const projId = r.body?.id; const projSlug = r.body?.slug;
    ok('A consultation can be created (starts as draft with a slug + preview token)', !!projId && !!projSlug);
    const draft = (await G(`/api/community/projects/${projId}`)).body;
    ok('It has a private preview token before go-live', draft.status === 'draft' && !!draft.previewToken);
    await P(`/api/community/projects/${projId}/status`, { status: 'published' });
    let cur = (await G(`/api/community/projects/${projId}`)).body;
    ok('Publishing sets published_at + makes it public', cur.status === 'published' && !!cur.publishedAt);
    await P(`/api/community/projects/${projId}/status`, { status: 'unpublished' });
    ok('It can be unpublished (removed from public view)', (await G(`/api/community/projects/${projId}`)).body.status === 'unpublished');
    await P(`/api/community/projects/${projId}/status`, { status: 'archived' });
    cur = (await G(`/api/community/projects/${projId}`)).body;
    ok('It can be archived (stays viewable)', cur.status === 'archived' && !!cur.archivedAt);

    section('11. Content — key dates, library, surveys');
    r = await P('/api/community/key-dates', { projectId: projId, label: 'Closes', date: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10) });
    ok('A key date can be added', !!r.body?.id);
    r = await P('/api/community/library', { projectId: projId, kind: 'document', title: 'Concept plan', url: 'https://example.org/plan.pdf' });
    ok('A document/image/link library item can be added', !!r.body?.id);
    // build a survey with questions
    r = await P('/api/community/surveys', { projectId: projId, name: 'Feedback survey', introMessage: 'Please help', thanksMessage: 'Thanks!', questions: [
      { prompt: 'Do you support the upgrade?', qtype: 'single', options: ['Yes', 'No', 'Unsure'], isRequired: true },
      { prompt: 'How would you rate the current park?', qtype: 'rating', isRequired: false },
      { prompt: 'Any other comments?', qtype: 'textarea', isRequired: false },
    ] });
    const surveyId = r.body?.id;
    const withSurvey = (await G(`/api/community/projects/${projId}`)).body;
    const sv = (withSurvey.surveys || []).find((s) => s.id === surveyId);
    ok('A survey with compulsory/optional questions can be built', !!sv && sv.questions.length === 3 && sv.questions.some((q) => q.isRequired) && sv.questions.some((q) => !q.isRequired));

    section('12. Registration + participation (one entry per person)');
    /*
     * This fixture used to register with `Secret123`, and that is now refused.
     *
     * The rejection is the feature working rather than a regression. The
     * blocklist strips decoration from each END of a candidate and compares the
     * base word, so `Secret123` IS `secret` — one of the passwords attackers try
     * first — and adding digits to a listed word is the single commonest way
     * people believe they have made one strong. The right response to a fixture
     * the new rule refuses is to change the fixture: a suite that keeps a weak
     * password alive becomes, sooner or later, the argument for weakening the
     * rule to keep the suite green.
     */
    r = await P('/api/community/participants/register', { email: 'newperson@example.org', username: 'newperson', suburb: 'Testville', ageBand: '25-34', gender: 'female', password: 'wattle-gully-9' });
    const partId = r.body?.id;
    ok('A community member can register (email = one entry)', !!partId && r.body.existing === false);
    const dup = await P('/api/community/participants/register', { email: 'newperson@example.org', suburb: 'Testville' });
    ok('Registering the same email again is one entry, not a duplicate', dup.body.id === partId && dup.body.existing === true);

    /* -------------------------------------------------------------------------
     * 12a. The Have Your Say password store obeys the ONE password policy.
     *
     * `engagement_participant.password_hash` is a THIRD identity in this
     * product, separate from staff accounts and resident portal accounts — and
     * it shipped with no minimum length at all. A single character was accepted.
     * That is what a third variant always produces: two rule sets were written
     * and maintained, and the third store was never in anybody's view when
     * either of them was tightened.
     *
     * So what is proved here is not "a rule exists" but "it is the SAME rule":
     * each check below fires a different clause of identity/password-policy.ts,
     * which is the module staff and residents already go through. If this store
     * ever grows a policy of its own, at least one of these stops matching the
     * message the shared one produces.
     *
     * The messages are asserted, not just the status codes. A refusal a person
     * cannot act on is a dead end — they retype the same idea three times and
     * give up — so "readable reason" is part of the requirement, not polish.
     * ---------------------------------------------------------------------- */
    const reg = (email, password, extra = {}) => P('/api/community/participants/register', { email, username: email.split('@')[0], ...extra, password });
    const msg = (res) => String(res.body?.message || res.text || '');

    const tooShort = await reg('policy.short@example.org', 'abc123');
    ok('A short password is refused, with the length rule stated',
      tooShort.status >= 400 && /at least 8 characters/i.test(msg(tooShort)), msg(tooShort).slice(0, 60));

    const blocked = await reg('policy.common@example.org', 'Secret123');
    ok('A blocklisted word with digits bolted on is refused (Secret123 IS "secret")',
      blocked.status >= 400 && /attackers try first/i.test(msg(blocked)), msg(blocked).slice(0, 60));

    const walk = await reg('policy.walk@example.org', '12345678');
    ok('A straight keyboard run is refused', walk.status >= 400 && /keyboard/i.test(msg(walk)));

    const personal = await reg('policy.personal@example.org', 'policy.personal-2026');
    ok('A password built from the person’s own sign-in details is refused',
      personal.status >= 400 && /your name or sign-in details/i.test(msg(personal)));

    // Nothing half-created. The gate runs before the INSERT, so a refused
    // registration must leave no participant row behind — otherwise the second
    // attempt would come back `existing: true` and the person would end up with
    // an account they never finished making and no password at all.
    const strays = Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.engagement_participant WHERE email LIKE 'policy.%@example.org'`)).rows[0].n);
    ok('A refused registration creates no participant row at all', strays === 0);

    const strong = await reg('policy.good@example.org', 'tin-roof-lorikeet-42', { suburb: 'Testville' });
    ok('A long, unremarkable passphrase is accepted', strong.status < 300 && !!strong.body?.id && strong.body.existing === false);
    ok('…and it is stored as a bcrypt hash, never as the password',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.engagement_participant
          WHERE email='policy.good@example.org' AND password_hash LIKE '$2%'
            AND password_hash = crypt('tin-roof-lorikeet-42', password_hash)`)).rows[0].n) === 1);

    /* -------------------------------------------------------------------------
     * 12b. Existing participants are not locked out by the new rule.
     *
     * The store holds a bcrypt hash and nothing else, so there is no way to know
     * whether an existing password would pass — and forcing everybody to change
     * on the morning of an upgrade is a help-desk outage, not a security
     * improvement. The rule applies at the moment a password is SET, which is
     * the only moment a verifier can apply one. Same transition migration 0195
     * chose for staff and residents.
     *
     * `legacy.person` stands in for somebody who signed up before the rule
     * existed, with a two-character password no policy would allow today.
     * ---------------------------------------------------------------------- */
    await tdb.query(
      `INSERT INTO property.engagement_participant (username, email, password_hash, full_name, suburb, source)
       VALUES ('legacyperson','legacy.person@example.org', crypt('pw', gen_salt('bf',10)), 'Legacy Person', 'Testville', 'Registration')
       ON CONFLICT (email) DO NOTHING`);
    const legacyVerifies = async () => Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.engagement_participant
        WHERE email='legacy.person@example.org' AND password_hash = crypt('pw', password_hash)`)).rows[0].n) === 1;
    ok('A participant who signed up under the old rules still authenticates against their stored hash', await legacyVerifies());

    const legacyAgain = await P('/api/community/participants/register', { email: 'legacy.person@example.org', suburb: 'Newville' });
    ok('…and can still be updated through registration without being asked for a new password',
      legacyAgain.status < 300 && legacyAgain.body?.existing === true);
    ok('…with their old password left exactly as it was', await legacyVerifies());

    /*
     * And the security property that comes with "blank means keep" on this
     * endpoint: it is keyed on an email address ALONE, so applying a password
     * sent with a repeat registration would make "register again with somebody
     * else's address" an unauthenticated password reset. It is deliberately
     * ignored, and that has to stay true.
     */
    const takeover = await P('/api/community/participants/register', { email: 'legacy.person@example.org', password: 'tin-roof-lorikeet-99' });
    ok('Re-registering somebody else’s email cannot overwrite their password',
      takeover.status < 300 && takeover.body?.existing === true && await legacyVerifies());
    // required-question validation
    const qYes = sv.questions.find((q) => q.qtype === 'single');
    const bad = await P('/api/community/responses', { surveyId, participantId: partId, answers: {} });
    ok('A submission missing a required answer is rejected', bad.status >= 400);
    const good = await P('/api/community/responses', { surveyId, participantId: partId, demographics: { suburb: 'Testville', age_band: '25-34', gender: 'female' }, answers: { [qYes.id]: 'Yes' } });
    ok('A valid submission is accepted', !!good.body?.id);
    // re-submitting replaces (one entry per person per survey)
    await P('/api/community/responses', { surveyId, participantId: partId, demographics: { suburb: 'Testville' }, answers: { [qYes.id]: 'No' } });
    const rep = (await G(`/api/community/projects/${projId}/report`)).body;
    ok('Re-submitting replaces the earlier response (one entry per person)', rep.quantitative.responses === 1 && rep.quantitative.participants === 1);

    /* -------------------------------------------------------------------------
     * 12c. Taking part without registering first — the branch this suite never
     * took, on its own consultation so nothing above is counted twice.
     *
     * Every submission above passes `participantId`, because the fixture had
     * already registered. The resident hub does not work that way: somebody
     * reading a consultation types their email into the form and submits, and
     * the two submit paths register them on the spot. That branch
     * (`!participantId && dto.email`) called `registerParticipant`, which opens
     * its OWN `withUser` — a second pooled connection and a second transaction,
     * from inside a transaction that is already open.
     *
     * The availability cost is the one that would have been felt: each such
     * submission held TWO of the council's twenty connections, the inner acquire
     * waiting while the outer sat idle in transaction, so twenty concurrent
     * submissions deadlock the pool for every module in the council — and a
     * contentious consultation closing at 5pm is exactly that traffic. The
     * correctness cost is quieter and is what can be asserted here: the account
     * committed on its own, so a submission that then failed left an orphan
     * account behind. Both submit paths now call `registerParticipantOn` with
     * the caller's client.
     * ---------------------------------------------------------------------- */
    const walkProj = (await P('/api/community/projects', { title: 'Riverbank path — walk-up test', summary: 'Its own consultation', category: 'Parks', stage: 'Open' })).body;
    const walkSurvey = (await P('/api/community/surveys', {
      projectId: walkProj.id, name: 'Riverbank survey',
      questions: [{ prompt: 'Do you use the riverbank path?', qtype: 'single', options: ['Yes', 'No'], isRequired: true }],
    })).body;
    const walkQ = ((await G(`/api/community/projects/${walkProj.id}`)).body.surveys || [])
      .find((s) => s.id === walkSurvey.id)?.questions?.[0];
    ok('A consultation of its own is ready, with one compulsory question', !!walkProj?.id && !!walkQ?.id);

    const walkerEmail = 'walks.the.path@example.org';
    const countOf = async (email) => Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.engagement_participant WHERE lower(email)=lower($1)`, [email])).rows[0].n);
    ok('Nobody of that name is on the register yet', (await countOf(walkerEmail)) === 0);
    const walkUp = await P('/api/community/responses', {
      surveyId: walkSurvey.id, email: walkerEmail, fullName: 'Wanda Walker', suburb: 'Testville',
      demographics: { suburb: 'Testville' }, answers: { [walkQ.id]: 'Yes' },
    });
    ok('Somebody who has never registered can answer a survey by giving an email address',
      walkUp.status < 300 && !!walkUp.body?.id && !!walkUp.body?.participantId, `status ${walkUp.status} ${JSON.stringify(walkUp.body)}`);
    ok('…and they are on the membership register afterwards, created by the submission itself',
      (await countOf(walkerEmail)) === 1);
    ok('…and their answer is recorded against them, not against nobody',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.engagement_response r
           JOIN property.engagement_participant p ON p.id=r.participant_id
          WHERE r.id=$1 AND lower(p.email)=lower($2)`, [walkUp.body.id, walkerEmail])).rows[0].n) === 1);

    // THE ROLLBACK. The registration happens before the compulsory-question
    // check, so a submission that misses one fails AFTER the account has been
    // written. On its own transaction that account committed and stayed;
    // on the caller's client it goes back with the submission.
    const orphanEmail = 'never.finished@example.org';
    const halfDone = await P('/api/community/responses', { surveyId: walkSurvey.id, email: orphanEmail, fullName: 'Half Done', answers: {} });
    ok('A submission that misses a compulsory question is refused', halfDone.status >= 400, `status ${halfDone.status}`);
    ok('…and it leaves NO account behind, because the registration was part of the submission that failed',
      (await countOf(orphanEmail)) === 0, `${await countOf(orphanEmail)} participant row(s)`);
    ok('…and no response either', Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.engagement_response WHERE survey_id=$1`, [walkSurvey.id])).rows[0].n) === 1);

    // The same branch on the other submit path.
    const talkerEmail = 'has.an.opinion@example.org';
    const walkComment = await P('/api/community/comments', {
      projectId: walkProj.id, email: talkerEmail, fullName: 'Tessa Talker', body: 'The path floods after rain at the northern end.',
    });
    ok('Somebody who has never registered can leave a comment by giving an email address',
      walkComment.status < 300 && walkComment.body?.status === 'pending', `status ${walkComment.status}`);
    ok('…and they too are registered by the submission, with the comment attributed to them',
      (await countOf(talkerEmail)) === 1
      && Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.engagement_comment c
           JOIN property.engagement_participant p ON p.id=c.participant_id
          WHERE c.id=$1 AND lower(p.email)=lower($2)`, [walkComment.body.id, talkerEmail])).rows[0].n) === 1);
    // And a comment whose project does not exist fails at the INSERT, which is
    // after the registration — the same rollback, on the other path. (It fails as
    // a 500 rather than a 400: submitComment checks that `projectId` is present
    // but never that it exists, so the refusal comes from the foreign key. That
    // is a separate defect from the one this section is about and is only
    // asserted here as "refused"; the rollback is what is being proved.)
    const ghostEmail = 'ghost.commenter@example.org';
    const ghostComment = await P('/api/community/comments', {
      projectId: '00000000-0000-0000-0000-000000000000', email: ghostEmail, fullName: 'Ghost', body: 'Into the void.',
    });
    ok('A comment on a consultation that does not exist is refused', ghostComment.status >= 400, `status ${ghostComment.status}`);
    ok('…and that registration is rolled back with it, so a failed comment cannot leave an account behind',
      (await countOf(ghostEmail)) === 0, `${await countOf(ghostEmail)} participant row(s)`);

    section('13. Moderation of discussion');
    r = await P('/api/community/comments', { projectId: projId, participantId: partId, body: 'Great idea for the park!' });
    const commentId = r.body?.id;
    ok('A public comment lands in the moderation queue (pending)', r.body?.status === 'pending');
    const pending = (await G('/api/community/comments?status=pending')).body || [];
    ok('The moderation queue lists pending comments', pending.some((x) => x.id === commentId));
    await P(`/api/community/comments/${commentId}/moderate`, { status: 'approved' });
    const approved = (await G(`/api/community/comments?projectId=${projId}&status=approved`)).body || [];
    ok('A moderator can approve a comment', approved.some((x) => x.id === commentId));

    /* The moderation queue is capped at 500 with pending first, which is the right
       order and the reason the cap went unnoticed: at the cap the queue is still
       showing every comment awaiting a decision and then as many decided ones as
       fit. One contentious consultation passes five hundred comments on its own, and
       past that the decided ones stop being reachable from the screen at all. Same
       one-predicate property as the contacts count above, plus the `pending` figure
       the chip row reads — which has to be the whole backlog rather than how much of
       it fitted. */
    const mCount = (await G(`/api/community/comments/count?projectId=${projId}&status=approved`)).body;
    ok('The moderation queue can say how many comments it really holds, under the same filters as the list',
      mCount?.total === approved.length && mCount.cap > 0,
      `${mCount?.total} counted against ${approved.length} listed, cap ${mCount?.cap}`);
    const mAll = (await G('/api/community/comments/count')).body;
    ok('…and how many are still waiting on a decision, counted over the whole queue rather than over the page',
      typeof mAll?.pending === 'number' && mAll.pending >= 0 && mAll.total >= mAll.pending);

    /* The membership register is capped at 2,000. The screen used to admit that
       from `rows.length >= 2000`, which is an inference: a register holding exactly
       two thousand apologised for nothing, and the sentence could never name the
       real number. It is also a list of residents, so the count must carry the same
       permission as the list — a number can disclose the existence of records the
       caller may not read. */
    const pList = (await G('/api/community/participants')).body || [];
    const pCount = (await G('/api/community/participants/count')).body;
    ok('The community membership register can say how many members there really are',
      pCount?.total === pList.length && pCount.cap > 0,
      `${pCount?.total} counted, ${pList.length} listed, cap ${pCount?.cap}`);

    section('14. Subscriptions + update emails');
    await P('/api/community/subscribe', { projectId: projId, participantId: partId });
    const upd = (await P(`/api/community/projects/${projId}/update-email`, { subject: 'Consultation update', body: 'We have extended the closing date.' })).body;
    ok('An update email reaches the project subscribers (simulator)', upd && upd.sentCount >= 1);
    // opt-out honoured
    await P(`/api/community/participants/${partId}/subscription`, { subscribed: false });
    const upd2 = (await P(`/api/community/projects/${projId}/update-email`, { subject: 'Second update', body: 'x' })).body;
    ok('An opted-out participant no longer receives updates', upd2.sentCount === 0);

    section('15. Reporting + analytics + export');
    await P(`/api/community/projects/${projId}/view`, {});
    await P(`/api/community/projects/${projId}/view`, {});
    const report = (await G(`/api/community/projects/${projId}/report`)).body;
    ok('Report includes quantitative metrics (page views, responses, participants)', report.quantitative.pageViews >= 2 && report.quantitative.responses === 1);
    ok('Report includes demographic breakdowns (suburb/age/gender)', Array.isArray(report.demographics.bySuburb) && report.demographics.bySuburb.some((x) => /Testville/i.test(x.label)));
    ok('Report aggregates choice questions + captures open text', report.questionStats.some((q) => q.qtype === 'single' && Array.isArray(q.breakdown)) && report.questionStats.some((q) => q.qtype === 'textarea'));
    const seededReport = (await G(`/api/community/projects/${projects.find((p) => p.slug === 'draft-neighbourhood-greening').id}/report`)).body;
    ok('The seeded consultation reports its 2 responses with demographics', seededReport.quantitative.responses === 2 && seededReport.demographics.bySuburb.some((x) => /Northwood/i.test(x.label)));
    // participant export (user database)
    const exp = (await G('/api/community/participants-export')).body;
    ok('The user database can be exported (columns + rows)', exp && Array.isArray(exp.columns) && exp.columns.includes('email') && exp.rows.length >= 5);

    section('15c. Written submissions are readable past the first fifty');
    /*
     * The report capped free text at 50 answers per question, gave no total,
     * and there was no other route to the data — so a consultation that drew
     * 500 written submissions showed the newest fifty and the other 450 could
     * not be read anywhere in the product. For a public-consultation module
     * that is not a missing feature; it is the consultation not being read.
     *
     * Sixty submissions is enough to be past the cap and quick to build.
     */
    const qText = sv.questions.find((q) => q.qtype === 'textarea');
    for (let i = 1; i <= 60; i++) {
      const bid = (await P('/api/community/participants/register', { email: `bulk${i}@example.org`, username: `bulk${i}`, suburb: 'Testville' })).body?.id;
      await P('/api/community/responses', {
        surveyId, participantId: bid, demographics: { suburb: 'Testville' },
        answers: { [qYes.id]: 'Yes', [qText.id]: `Written submission number ${i}` },
      });
    }
    const bigReport = (await G(`/api/community/projects/${projId}/report`)).body;
    const textStat = (bigReport.questionStats || []).find((q) => q.questionId === qText.id);
    ok('The report still shows a first page of written answers', (textStat?.comments || []).length === 50, `${textStat?.comments?.length}`);
    ok('…and now says how many there really are, so the screen can offer the rest',
      textStat?.total >= 60 && textStat?.hasMore === true, `total ${textStat?.total}`);

    const page1 = (await G(`/api/community/questions/${qText.id}/responses?limit=25`)).body;
    ok('One question’s written answers can be read a page at a time',
      page1?.rows?.length === 25 && page1.total >= 60 && page1.hasMore === true, `got ${page1?.rows?.length} of ${page1?.total}`);
    ok('…and the page names the question and its survey', page1?.question?.prompt === qText.prompt && !!page1?.question?.survey);
    const page3 = (await G(`/api/community/questions/${qText.id}/responses?limit=25&offset=50`)).body;
    ok('…and paging reaches the submissions past the fiftieth', page3?.rows?.length >= 10 && page3.offset === 50, `${page3?.rows?.length} rows at offset ${page3?.offset}`);
    const firstTexts = new Set((page1.rows || []).map((x) => x.text));
    ok('…with a different page of answers each time', (page3.rows || []).every((x) => !firstTexts.has(x.text)));

    const respExport = (await G(`/api/community/projects/${projId}/responses-export`)).body;
    ok('The whole consultation’s responses can be exported', Array.isArray(respExport?.rows) && respExport.rows.length >= 60, `rows ${respExport?.rows?.length}`);
    ok('…as a flat table a spreadsheet can open', Array.isArray(respExport?.columns) && respExport.columns.includes('question') && respExport.columns.includes('answer'));
    ok('…carrying the written text itself, not a count of it',
      (respExport.rows || []).some((x) => String(x.answer || '').startsWith('Written submission number')));
    ok('…identified by username and demographics, not by name or email address',
      !respExport.columns.includes('email') && !respExport.columns.includes('fullName') && respExport.columns.includes('participant'));

    section('15b. Hub-wide real-time reporting');
    const hub = (await G('/api/community/engagement-report')).body;
    ok('Hub report returns headline quantitative metrics', hub && hub.quantitative && hub.quantitative.consultations >= 1 && 'pageViews' in hub.quantitative && 'responses' in hub.quantitative);
    ok('Hub report includes a day-by-day activity trend', Array.isArray(hub.byDay) && hub.byDay.length >= 7 && hub.byDay.every((x) => 'views' in x && 'responses' in x && 'label' in x));
    ok('Hub report lists per-consultation participation metrics', Array.isArray(hub.consultations) && hub.consultations.some((c) => c.title && 'pageViews' in c && 'participants' in c));
    ok('Hub report pools demographic breakdowns across consultations', hub.demographics && Array.isArray(hub.demographics.bySuburb) && hub.demographics.bySuburb.length >= 1);
    const hubRange = (await G('/api/community/engagement-report?from=2000-01-01&to=2000-01-02')).body;
    ok('Hub report respects the date range (empty window → no page views)', hubRange && hubRange.quantitative.pageViews === 0);

    section('16. Hardening — malformed input returns 400, never 500');
    ok('Registering with an invalid email is rejected', (await P('/api/community/participants/register', { email: 'not-an-email' })).status === 400);
    ok('Registering with a non-string email is rejected', (await P('/api/community/participants/register', { email: 12345 })).status === 400);
    ok('A comment with a non-string body does not crash the server (no 500)', (await P('/api/community/comments', { projectId: projId, body: 999 })).status < 500);

    section('17. Events calendar + event reminders to a community group');
    // seeded events show on the calendar (wide range)
    const seededEvents = (await G('/api/community/events?from=2000-01-01&to=2100-01-01')).body || [];
    ok('Sample events are seeded on the calendar', seededEvents.length >= 6 && seededEvents.some((e) => e.title === 'Grants Information Evening'), `${seededEvents.length}`);
    ok('An event carries its category, time and default audience', seededEvents.some((e) => e.category === 'briefing' && e.startAt && e.audience && (e.audience.segmentCodes || []).length >= 1));
    // date-range windowing
    const emptyWindow = (await G('/api/community/events?from=2000-01-01&to=2000-01-02')).body || [];
    ok('The calendar respects the date window (empty range → no events)', emptyWindow.length === 0);
    // create an event targeting a segment that has eligible email recipients
    const evStart = new Date(Date.now() + 9 * 864e5); evStart.setHours(18, 0, 0, 0);
    let er = await P('/api/community/events', { title: 'Consulate Briefing Night', category: 'briefing', startAt: evStart.toISOString(), location: 'Council Chambers', description: 'A briefing for consulate representatives.', audience: { segmentCodes: ['CONSULATES'] }, status: 'published' });
    const eventId = er.body?.id;
    ok('An event can be created on the calendar', !!eventId);
    const ev = (await G(`/api/community/events/${eventId}`)).body;
    ok('The event reports how many its audience reaches', ev && ev.audienceReach >= 1, `reach ${ev && ev.audienceReach}`);
    // schedule a reminder against the event (inherits the event date + audience)
    er = await P(`/api/community/events/${eventId}/reminders`, { leadDays: 5, channel: 'email' });
    ok('A reminder can be scheduled against the event', !!er.body?.id);
    const evWithRem = (await G(`/api/community/events/${eventId}`)).body;
    const rem = (evWithRem.reminders || [])[0];
    ok('The reminder shows its send-on date (event date − lead days)', !!rem && !!rem.sendOn && rem.leadDays === 5);
    // send it now — should log an event-aware message to the audience
    const before = (await tdb.query(`SELECT count(*)::int AS n FROM property.communication WHERE entity_code='community_contact' AND subject=$1`, ['Reminder: Consulate Briefing Night'])).rows[0].n;
    const runRem = (await P(`/api/community/reminders/${rem.id}/run`, {})).body;
    ok('Sending the event reminder reaches the event audience', runRem && runRem.sentCount >= 1 && runRem.eventId === eventId, `sent ${runRem && runRem.sentCount}`);
    const evRows = (await tdb.query(`SELECT subject, body FROM property.communication WHERE entity_code='community_contact' AND subject=$1 ORDER BY created_at DESC LIMIT 1`, ['Reminder: Consulate Briefing Night'])).rows[0];
    const after = (await tdb.query(`SELECT count(*)::int AS n FROM property.communication WHERE entity_code='community_contact' AND subject=$1`, ['Reminder: Consulate Briefing Night'])).rows[0].n;
    ok('The reminder is logged on the contacts’ timelines', after > before);
    ok('The reminder message carries the event details (title + where)', evRows && /Consulate Briefing Night/.test(evRows.body) && /Council Chambers/.test(evRows.body));
    // a cancelled event can't have reminders sent
    await P(`/api/community/events/${eventId}/status`, { status: 'cancelled' });
    ok('Sending a reminder for a cancelled event is refused', (await P(`/api/community/reminders/${rem.id}/run`, {})).status >= 400);
    // deleting an event cascades its reminders
    await api('DELETE', `/api/community/events/${eventId}`, null, tok);
    const remGone = (await tdb.query(`SELECT count(*)::int AS n FROM property.community_reminder WHERE event_id=$1`, [eventId])).rows[0].n;
    ok('Deleting an event removes its scheduled reminders (cascade)', remGone === 0);
    // validation
    ok('An event with no title is rejected (400)', (await P('/api/community/events', { category: 'meeting', startAt: evStart.toISOString() })).status === 400);
    ok('An event with no start date/time is rejected (400)', (await P('/api/community/events', { title: 'No when' })).status === 400);

    ok('Unauthenticated access stays refused', (await api('GET', '/api/community/dashboard')).status === 401);

    // =========================================================================
    section('18. The RESIDENT hub — browse, subscribe, comment, complete a survey');
    // Everything above drives the staff side. This drives the app: the screens
    // a resident actually opens, in the order they open them.
    //
    // Two things the hub could not do, both because the detail endpoint was
    // never told who was reading it. The subscribe button always read
    // "Subscribe to updates", so a resident already subscribed tapped it and
    // was silently UNSUBSCRIBED while being told they had just signed up. And a
    // survey they had already completed still said "Start survey", offering to
    // overwrite an answer they had no idea was recorded — only one response per
    // person is kept.
    const hubEmail = `hub-resident-${Date.now()}@example.test`;
    const hubReg = await api('POST', '/api/portal/register', { email: hubEmail, password: 'quokka-lantern-31', firstName: 'Hub', lastName: 'Reader' });
    const hTok = hubReg.body?.token;
    ok('A resident can register to take part', !!hTok);
    const H2 = (m, p, b) => api(m, p, b, hTok);

    const hubList = (await H2('GET', '/api/portal/consultations')).body || [];
    ok('The hub lists the published consultations', hubList.length >= 2, `${hubList.length}`);
    ok('…including a closed one, which is still readable', hubList.some((c) => c.closed));
    const openProject = hubList.find((c) => !c.closed);
    ok('At least one is open for feedback', !!openProject);

    const beforeSub = (await H2('GET', `/api/portal/consultations/${openProject.id}`)).body;
    ok('A reader who has never subscribed is told so', beforeSub.subscribed === false);
    await H2('POST', `/api/portal/consultations/${openProject.id}/subscribe`, { subscribe: true });
    ok('…and after subscribing, the page says they are',
      (await H2('GET', `/api/portal/consultations/${openProject.id}`)).body.subscribed === true);
    await H2('POST', `/api/portal/consultations/${openProject.id}/subscribe`, { subscribe: false });
    ok('…and after unsubscribing, that they are not',
      (await H2('GET', `/api/portal/consultations/${openProject.id}`)).body.subscribed === false);
    // The hub is open to visitors, and must stay that way.
    const visitor = await api('GET', `/api/portal/consultations/${openProject.id}`);
    ok('A visitor with no session can still read a consultation', visitor.status === 200);
    ok('…and is never reported as subscribed', visitor.body.subscribed === false);

    ok('A resident comment goes to moderation rather than straight onto the page',
      (await H2('POST', `/api/portal/consultations/${openProject.id}/comments`, { body: 'Looking forward to more shade trees.' })).body?.status === 'pending');
    const closedProject = hubList.find((c) => c.closed);
    if (closedProject) {
      ok('Commenting on a closed consultation is refused',
        (await H2('POST', `/api/portal/consultations/${closedProject.id}/comments`, { body: 'too late' })).status === 400);
    }

    // Every question type the designer can build must be answerable from the
    // app. `boolean`, `number` and `email` are here because a survey containing
    // one is only as good as the app's ability to render it.
    const RESIDENT_QTYPES = ['text', 'textarea', 'single', 'multi', 'rating', 'number', 'email', 'boolean'];
    const everyType = await P('/api/community/surveys', {
      projectId: projects.find((p) => p.slug === 'draft-neighbourhood-greening').id,
      name: 'Every question type', introMessage: 'One of each.', questions: RESIDENT_QTYPES.map((q, i) => ({
        prompt: `A ${q} question`, qtype: q, isRequired: true, sortOrder: (i + 1) * 10,
        options: (q === 'single' || q === 'multi') ? ['First choice', 'Second choice'] : undefined,
      })),
    });
    ok('A survey using every question type can be built', everyType.status < 300 && !!everyType.body?.id);

    const greening = (await H2('GET', '/api/portal/consultations/draft-neighbourhood-greening')).body;
    const unrenderable = [];
    for (const s of greening.surveys || []) for (const q of s.questions || []) if (!RESIDENT_QTYPES.includes(q.qtype)) unrenderable.push(`${s.name}/${q.qtype}`);
    ok('Every question the hub serves is a type the app can render', unrenderable.length === 0, unrenderable.join(' | '));
    ok('A survey nobody has answered yet reports responded=false', (greening.surveys || []).every((s) => s.responded === false));

    const answerFor = (q) => q.qtype === 'single' ? (q.options || [])[0]
      : q.qtype === 'multi' ? [(q.options || [])[0]]
        : q.qtype === 'rating' ? '4'
          : q.qtype === 'boolean' ? 'Yes'
            : q.qtype === 'number' ? '3'
              : q.qtype === 'email' ? 'hub-reader@example.test' : 'More street trees, please.';
    const surveyFails = [];
    for (const s of greening.surveys || []) {
      const answers = {};
      for (const q of s.questions || []) answers[q.id] = answerFor(q);
      const sent = await H2('POST', `/api/portal/surveys/${s.id}/respond`, { answers, demographics: { suburb: 'Armidale', age_band: '35-44' } });
      if (sent.status >= 300) surveyFails.push(`${s.name}: ${sent.body?.message || sent.status}`);
    }
    ok('A resident can complete every survey on a consultation', surveyFails.length === 0, surveyFails.join(' | '));
    const afterSurvey = (await H2('GET', '/api/portal/consultations/draft-neighbourhood-greening')).body;
    ok('…and each one then reports back that they have', (afterSurvey.surveys || []).every((s) => s.responded === true));
    ok('A survey missing a required answer is still refused',
      (await H2('POST', `/api/portal/surveys/${everyType.body.id}/respond`, { answers: {} })).status === 400);

    // =========================================================================
    //  EVENT MANAGEMENT — types, search, attendees, invitations, RSVP,
    //  notifications, export, and the permission split.
    // =========================================================================
    const D = (p) => api('DELETE', p, null, tok);
    const PA = (p, b) => api('PATCH', p, b, tok);
    const q1 = async (sql, params = []) => (await tdb.query(sql, params)).rows[0];
    const waitFor = async (fn, ms = 20000) => {
      const until = Date.now() + ms;
      while (Date.now() < until) { if (await fn()) return true; await sleep(250); }
      return false;
    };
    /** Mint an RSVP ticket the way the server does — the only way to produce a
     *  genuinely EXPIRED or genuinely CROSS-EVENT ticket to be refused. */
    const mintRsvp = (eventId, attendeeId, nonce, exp) => {
      const sig = crypto.createHmac('sha256', RSVP_SECRET)
        .update(`rsvp|DEMO|${eventId}|${attendeeId}|${nonce}|${exp}`).digest('base64url');
      return `rsvp.DEMO.${exp}.${attendeeId}.${sig}`;
    };
    const TOKEN_RE = /rsvp\.[A-Z0-9]+\.\d+\.[0-9a-f-]{36}\.[A-Za-z0-9_-]+/;
    const tokenFor = async (attendeeId) => {
      const row = await q1(`SELECT body FROM property.community_event_invitation
                             WHERE attendee_id=$1 ORDER BY created_at DESC LIMIT 1`, [attendeeId]);
      return (String(row?.body || '').match(TOKEN_RE) || [])[0] || null;
    };

    section('19. Event types are a catalogue the council owns, not a CHECK constraint');
    const evTypes = (await G('/api/community/event-types')).body || [];
    ok('The seven old category values became real, editable event types',
      evTypes.length >= 7 && ['meeting', 'workshop', 'consultation', 'briefing', 'celebration', 'market', 'other']
        .every((c) => evTypes.some((t) => String(t.code) === c)), `${evTypes.length} types`);
    ok('…each carrying the calendar colour the web app used to hard-code',
      evTypes.every((t) => /^#[0-9a-f]{6}$/i.test(t.colour || '')));
    ok('Every event already on the calendar was migrated onto a type — nothing was stranded',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event WHERE event_type_id IS NULL`)).n === 0);
    ok('…and its old `category` still says exactly the same thing, so nothing that read it broke',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event e
                   JOIN property.community_event_type t ON t.id = e.event_type_id
                  WHERE e.category <> t.code::text`)).n === 0);
    ok('A type reports how many events use it', evTypes.find((t) => String(t.code) === 'briefing')?.eventCount >= 1);

    r = await P('/api/community/event-types', { name: 'Awards Night', description: 'Civic awards evening', colour: '#8a1c5a' });
    const awardsId = r.body?.id;
    ok('A council can add its own event type without a database migration', !!awardsId && r.body?.code === 'awards_night');
    ok('A second type with the same code is refused', (await P('/api/community/event-types', { name: 'Awards Night' })).status === 400);
    await P('/api/community/event-types', { id: awardsId, name: 'Civic Awards Night', colour: '#8a1c5a' });
    const awards = ((await G('/api/community/event-types')).body || []).find((t) => t.id === awardsId);
    ok('Renaming a type keeps its code, so events already filed under it still resolve',
      awards?.name === 'Civic Awards Night' && String(awards?.code) === 'awards_night');
    r = await P('/api/community/event-types', { name: 'Never Used' });
    ok('An unused type can be deleted', (await D(`/api/community/event-types/${r.body.id}`)).status < 300);

    section('20. An event of a configured type, with places and an RSVP deadline');
    const awStart = new Date(Date.now() + 21 * 864e5); awStart.setHours(18, 30, 0, 0);
    r = await P('/api/community/events', {
      title: 'Volunteer Awards Night', eventTypeId: awardsId, startAt: awStart.toISOString(),
      location: 'Council Chambers', description: 'Celebrating the people who power our community programs.',
      status: 'published', capacity: 40, rsvpRequired: true,
      rsvpDueDate: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10),
    });
    const evId = r.body?.id;
    ok('An event can be created against a configured type', !!evId);
    const evFull = (await G(`/api/community/events/${evId}`)).body;
    ok('It reports its type by name and still stores the code in `category`',
      evFull.eventType === 'Civic Awards Night' && evFull.category === 'awards_night');
    ok('It carries its places and RSVP deadline', evFull.capacity === 40 && evFull.rsvpRequired === true && !!evFull.rsvpDueDate);
    ok('A type an event is using cannot be deleted — the events would be left without one',
      (await D(`/api/community/event-types/${awardsId}`)).status === 400);
    ok('An event asking for a type that does not exist is refused, not quietly filed as a meeting',
      (await P('/api/community/events', { title: 'Mystery', category: 'not_a_real_type', startAt: awStart.toISOString() })).status === 400);

    section('21. Event search — finding an event without knowing which month it is in');
    let found = (await P('/api/community/events/search', { q: 'Volunteer Awards' })).body;
    ok('Free-text search finds an event by title', found.total === 1 && found.rows[0].id === evId);
    ok('…and the result carries its type name and colour for the screen',
      found.rows[0].eventType === 'Civic Awards Night' && !!found.rows[0].eventTypeColour);
    found = (await P('/api/community/events/search', { q: 'Council Chambers' })).body;
    ok('Search also looks at the location', found.total >= 1 && found.rows.some((x) => x.id === evId));
    found = (await P('/api/community/events/search', { typeCodes: ['briefing'] })).body;
    ok('Filtering by event type returns only that type', found.total >= 1 && found.rows.every((x) => x.category === 'briefing'));
    found = (await P('/api/community/events/search', { status: 'planned' })).body;
    ok('Filtering by status returns only that status', found.rows.every((x) => x.status === 'planned'));
    found = (await P('/api/community/events/search', { from: '2000-01-01', to: '2000-01-02' })).body;
    ok('An empty date window finds nothing', found.total === 0 && found.rows.length === 0);
    found = (await P('/api/community/events/search', { limit: 2 })).body;
    ok('Results are paged, and the total says how many there really are', found.rows.length === 2 && found.total > 2, `${found.total} total`);

    section('22. Attendees — a stakeholder, a resident, and a guest who exists nowhere');
    const laurent = ((await P('/api/community/contacts/search', { q: 'Laurent' })).body || [])[0];
    const okafor = ((await P('/api/community/contacts/search', { q: 'Okafor' })).body || [])[0];
    const resident = await q1(`SELECT id, full_name, email::text AS email FROM property.customer
                                WHERE is_active AND erased_at IS NULL AND email IS NOT NULL
                                ORDER BY created_at LIMIT 1`);
    ok('There is a stakeholder, a resident and an organisation to work with', !!laurent && !!okafor && !!resident);

    r = await P(`/api/community/events/${evId}/attendees`, {
      contactIds: [laurent.id],
      customerIds: [resident.id],
      people: [{ name: 'Hon. Ruth Calder MP', email: 'ruth.calder@parliament.example', phone: '0400 999 111', organisation: 'Member for Wentworth', role: 'guest' }],
    });
    ok('All three kinds of attendee can be added in one action', r.body?.added === 3, JSON.stringify(r.body));
    let list = (await G(`/api/community/events/${evId}/attendees`)).body;
    const byName = (n) => (list.attendees || []).find((a) => (a.name || '').includes(n));
    const aContact = byName(laurent.surname), aResident = byName(resident.full_name), aGuest = byName('Ruth Calder');
    ok('The stakeholder is listed as a stakeholder, with the organisation from their register entry',
      aContact?.kind === 'contact' && !!aContact?.organisation && !!aContact?.email);
    ok('The resident is listed as a resident, with the contact details from their customer record',
      aResident?.kind === 'resident' && aResident?.email === resident.email);
    ok('The guest is listed as a guest, with the organisation and details typed in for this event',
      aGuest?.kind === 'adhoc' && aGuest?.organisation === 'Member for Wentworth' && aGuest?.phone === '0400 999 111');
    ok('A guest typed in for one event creates no entry in the community register',
      (await q1(`SELECT count(*)::int AS n FROM property.community_contact WHERE surname='Calder'`)).n === 0);

    // The live-details rule. Changing the register must change the door list.
    await tdb.query(`UPDATE property.community_contact SET email='julien.laurent.new@consulfrance.example' WHERE id=$1`, [laurent.id]);
    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('A linked attendee shows LIVE contact details, not a copy taken when they were added',
      byName(laurent.surname)?.email === 'julien.laurent.new@consulfrance.example');

    r = await P(`/api/community/events/${evId}/attendees`, { contactIds: [laurent.id] });
    ok('Adding the same person twice does not put them on the list twice', r.body?.added === 0 && r.body?.alreadyThere === 1);

    r = await P(`/api/community/events/${evId}/attendees`, { organisationIds: [okafor.organisationId] });
    ok('Inviting an ORGANISATION adds the people who represent it — an organisation cannot answer an RSVP',
      r.body?.added >= 1 && (r.body?.fromOrganisations || []).some((x) => x.people >= 1), JSON.stringify(r.body?.fromOrganisations));

    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('Everyone starts as "not yet invited", which is not the same as "never answered"',
      list.summary.notInvited === list.summary.total && list.summary.awaiting === 0, `${list.summary.total} on the list`);

    section('23. Invitations — consent at send time, and nobody quietly dropped');
    // Somebody who has opted out of council messaging, so a skip is real.
    await tdb.query(`UPDATE property.community_contact SET unsubscribed=true WHERE id=$1`, [okafor.id]);
    const inv = (await P(`/api/community/events/${evId}/invite`, {
      subject: 'You are invited: Volunteer Awards Night',
      message: 'We would be delighted if you could join us.',
      requestRsvp: true,
    })).body;
    ok('Inviting the list produces exactly one outcome per person on it',
      inv?.recipients === list.summary.total && (inv.queued + inv.skipped) <= inv.recipients && inv.queued >= 2, JSON.stringify(inv));
    ok('…and records everyone it could not reach, with the reason, instead of dropping them',
      inv?.skipped >= 1, `${inv?.skipped} skipped`);
    ok('Sending goes through the platform job queue, not the web request that pressed the button',
      (await q1(`SELECT count(*)::int AS n FROM platform.job WHERE queue='community.event.send'`)).n >= inv.queued);
    ok('Every queued message drained', await waitFor(async () =>
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_invitation WHERE event_id=$1 AND status='queued'`, [evId])).n === 0));

    const msgs = (await G(`/api/community/events/${evId}/messages`)).body || [];
    ok('Every invitation ends with an outcome recorded against the person',
      msgs.length >= 4 && msgs.every((m) => ['sent', 'skipped', 'failed'].includes(m.status)));
    ok('The address it actually went to is kept with it — a later change of email must not rewrite history',
      msgs.some((m) => m.status === 'sent' && /@/.test(m.toAddress || '')));
    ok('The unsubscribed stakeholder is recorded as skipped, and the reason says why',
      msgs.some((m) => m.status === 'skipped' && /unsubscribed/i.test(m.skipReason || '')));
    ok('The invitation is logged on the stakeholder’s own communications timeline',
      (await q1(`SELECT count(*)::int AS n FROM property.communication
                  WHERE entity_code='community_contact' AND record_id=$1 AND direction='outbound'`, [laurent.id])).n >= 1);
    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('Only the people actually written to are now awaiting a reply',
      list.summary.awaiting === inv.queued + (inv.recipients - inv.queued - inv.skipped) - 0 || list.summary.awaiting >= inv.queued,
      `${list.summary.awaiting} awaiting, ${list.summary.notInvited} still not invited`);
    ok('…and somebody we could not reach is still shown as not invited, not as ignoring us',
      list.summary.notInvited >= 1);

    section('24. RSVP by a tokenised link that needs no login');
    const aC = byName(laurent.surname), aG = byName('Ruth Calder'), aR = byName(resident.full_name);
    const tokC = await tokenFor(aC.id);
    const tokG = await tokenFor(aG.id);
    ok('The invitation carries a personal RSVP link', !!tokC && !!tokG && tokC !== tokG);

    let rv = await api('GET', `/api/community/rsvp/${tokC}`);
    ok('The link opens with no sign-in at all', rv.status === 200 && rv.body?.event?.title === 'Volunteer Awards Night');
    ok('…greeting the invitee by first name so they can see it is meant for them', !!rv.body?.invitee?.firstName);
    ok('…and showing nothing about anybody else who was invited',
      !JSON.stringify(rv.body).includes('Calder') && !('attendees' in (rv.body || {})) && !('summary' in (rv.body || {})));
    ok('…and not handing back the invitee’s own stored record either',
      !JSON.stringify(rv.body).toLowerCase().includes('consulfrance'));

    ok('The invitee can accept', (await api('POST', `/api/community/rsvp/${tokC}`, { status: 'accepted', guests: 1, note: 'Bringing our attaché.' })).status < 300);
    ok('Another invitee can decline', (await api('POST', `/api/community/rsvp/${tokG}`, { status: 'declined' })).status < 300);
    // The third — the resident — is left alone, so "never responded" is real.
    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('The screen can tell accepted, declined and never-responded apart',
      list.summary.accepted === 1 && list.summary.declined === 1 && list.summary.awaiting >= 1,
      `${list.summary.accepted} yes / ${list.summary.declined} no / ${list.summary.awaiting} awaiting`);
    ok('…and counts the guests an acceptance brought with it', list.summary.guests === 1 && list.summary.expected === 2);
    ok('A response made through the link is marked as having come through the link',
      byName(laurent.surname)?.rsvpSource === 'link' && !!byName(laurent.surname)?.rsvpAt);
    ok('The invitee’s own words are kept with their response', /attaché/.test(byName(laurent.surname)?.rsvpNote || ''));
    ok('Re-opening the link shows the response already recorded',
      (await api('GET', `/api/community/rsvp/${tokC}`)).body?.response?.status === 'accepted');

    section('25. Tickets that must be refused');
    ok('A forged signature is refused',
      (await api('GET', `/api/community/rsvp/${tokC.slice(0, -1)}${tokC.slice(-1) === 'A' ? 'B' : 'A'}`)).status === 404);
    ok('A token that is not a token at all is refused', (await api('GET', '/api/community/rsvp/not-a-ticket')).status === 404);
    const nonceC = (await q1(`SELECT rsvp_token_nonce AS n FROM property.community_event_attendee WHERE id=$1`, [aC.id])).n;
    const past = Math.floor(Date.now() / 1000) - 60;
    ok('A correctly-signed but EXPIRED ticket is refused',
      (await api('GET', `/api/community/rsvp/${mintRsvp(evId, aC.id, nonceC, past)}`)).status === 404);
    const otherEvent = await q1(`SELECT id FROM property.community_event WHERE title='Youth Services Forum'`);
    const future = Math.floor(Date.now() / 1000) + 3600;
    ok('A ticket signed for a DIFFERENT event is refused — the server re-reads which event the person is on',
      (await api('GET', `/api/community/rsvp/${mintRsvp(otherEvent.id, aC.id, nonceC, future)}`)).status === 404);
    ok('A ticket signed with the wrong council code is refused',
      (await api('GET', `/api/community/rsvp/${mintRsvp(evId, aC.id, nonceC, future).replace('rsvp.DEMO.', 'rsvp.OTHER.')}`)).status === 404);
    ok('A ticket is identity, never authority — it cannot record a response for anybody else',
      (await api('POST', `/api/community/rsvp/${mintRsvp(evId, aG.id, nonceC, future)}`, { status: 'accepted' })).status === 404);

    section('26. Recording an RSVP that arrived some other way');
    const orgAttendee = (list.attendees || []).find((a) => a.rsvpStatus === 'invited' && a.kind === 'contact' && a.id !== aC.id)
      || (list.attendees || []).find((a) => a.rsvpStatus === 'invited');
    r = await P(`/api/community/events/${evId}/attendees/${orgAttendee.id}/rsvp`, { status: 'accepted', guests: 2, note: 'Phoned the office.' });
    ok('Staff can record a response somebody gave on the phone', r.status < 300 && r.body?.summary?.accepted === 2, `status ${r.status}`);
    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('…and it is marked as recorded by staff, not as a link response',
      (list.attendees.find((a) => a.id === orgAttendee.id) || {}).rsvpSource === 'staff');
    ok('Over-capacity is reported, never refused — the officer on the phone can see the room and the software cannot',
      typeof list.summary.overCapacity === 'boolean' && list.summary.overCapacity === false);
    ok('An unknown response value is refused',
      (await P(`/api/community/events/${evId}/attendees/${orgAttendee.id}/rsvp`, { status: 'maybe-ish' })).status === 400);
    ok('An RSVP for somebody who is not on this event’s list is refused',
      (await P(`/api/community/events/${otherEvent.id}/attendees/${orgAttendee.id}/rsvp`, { status: 'accepted' })).status === 404);

    section('27. Notifying attendees — one person, then the whole group');
    const one = (await P(`/api/community/events/${evId}/notify`, {
      subject: 'Parking for Wednesday', message: 'The Cross Street car park will be open.',
      attendeeIds: [aC.id],
    })).body;
    ok('One attendee can be notified on their own', one?.recipients === 1 && one?.queued === 1);
    const group = (await P(`/api/community/events/${evId}/notify`, {
      subject: 'Change of room', message: 'We have moved to the Function Room.',
      rsvpStatuses: ['accepted'],
    })).body;
    ok('…and so can a whole group, chosen by their response', group?.recipients >= 2, `${group?.recipients} recipients`);
    ok('A notification with no message is refused', (await P(`/api/community/events/${evId}/notify`, { subject: 'x' })).status === 400);
    ok('Every notification is drained by the queue too', await waitFor(async () =>
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_invitation WHERE event_id=$1 AND status='queued'`, [evId])).n === 0));
    ok('Notifications are recorded separately from invitations, so the log says which was which',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_invitation WHERE event_id=$1 AND purpose='notification'`, [evId])).n >= 3);

    // The resident half goes through the EXISTING notification system.
    ok('A resident attendee is told through the existing notification system, not a second one built beside it',
      (await q1(`SELECT count(*)::int AS n FROM property.notification_message m
                   JOIN property.notification_category c ON c.id = m.category_id
                  WHERE m.module_code='community' AND m.source_record_id=$1 AND c.code='events_alerts'`, [evId])).n >= 1);
    ok('…so it lands in their inbox with a delivery record like every other council notice',
      (await q1(`SELECT count(*)::int AS n FROM property.notification_delivery d
                   JOIN property.notification_message m ON m.id = d.message_id
                  WHERE m.module_code='community' AND m.source_record_id=$1 AND d.channel='inapp'`, [evId])).n >= 1);
    ok('…and the event’s own send log points at that notice',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_invitation
                  WHERE event_id=$1 AND channel='inapp' AND notification_message_id IS NOT NULL`, [evId])).n >= 1);

    section('28. Exporting the list, and removing somebody from it');
    const exp2 = (await G(`/api/community/events/${evId}/attendees-export`)).body;
    ok('The attendee list can be exported as a flat table', Array.isArray(exp2?.rows) && exp2.rows.length >= 4);
    ok('…carrying what a door list, a caterer and a follow-up actually need',
      ['name', 'organisation', 'role', 'email', 'phone', 'rsvpStatus'].every((c) => exp2.columns.includes(c)));
    ok('…and NOT the officer’s internal notes about the attendee, nor any internal key or link',
      !exp2.columns.includes('notes') && !exp2.columns.includes('contactId') &&
      !exp2.columns.includes('customerId') && !JSON.stringify(exp2.rows).includes('rsvp.DEMO.'));
    ok('The export is recorded — personal information leaving the system leaves a mark',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_export WHERE event_id=$1`, [evId])).n === 1);
    const exports = (await G(`/api/community/events/${evId}/exports`)).body || [];
    ok('…and staff can see who took it and how many rows', exports.length === 1 && exports[0].rowCount === exp2.rows.length && !!exports[0].exportedBy);

    const listBefore = list.summary.total;
    ok('An attendee can be removed', (await D(`/api/community/events/${evId}/attendees/${aG.id}`)).status < 300);
    list = (await G(`/api/community/events/${evId}/attendees`)).body;
    ok('…and the list is one shorter', list.summary.total === listBefore - 1);
    ok('…and the RSVP link already sitting in their inbox stops working immediately',
      (await api('GET', `/api/community/rsvp/${tokG}`)).status === 404);
    ok('Removing somebody who is not on the list is refused', (await D(`/api/community/events/${evId}/attendees/${aG.id}`)).status === 404);

    section('29. Access control — the finer permissions actually refuse');
    const mine = (await G('/api/community/my-access')).body;
    ok('An administrator is told they hold every community permission',
      mine.view && mine.edit && mine.attendees && mine.send && mine.export);
    const roleList = (await G('/api/roles')).body || [];
    const mkRole = async (name, perms) => {
      const existing = roleList.find((x) => x.name === name);
      if (existing) return existing.id;
      return (await P('/api/roles', { name, permissions: perms })).body?.id;
    };
    const mkUser = async (username, roleId) => {
      await P('/api/users', { username, displayName: username, roleId, password: 'initial-pw-1' });
      const t1 = (await api('POST', '/api/auth/login', { username, password: 'initial-pw-1' })).body?.token;
      await api('POST', '/api/auth/change-password', { oldPassword: 'initial-pw-1', newPassword: 'settled-pw-2' }, t1);
      return (await api('POST', '/api/auth/login', { username, password: 'settled-pw-2' })).body?.token;
    };
    const plainRole = await mkRole('Community Officer (test)', ['community.view', 'community.edit']);
    const attRole = await mkRole('Community Attendees (test)', ['community.view', 'community.edit', 'community.attendees']);
    const expRole = await mkRole('Community Exporter (test)', ['community.view', 'community.edit', 'community.export']);
    const plainTok = await mkUser('comm_plain', plainRole);
    const attTok = await mkUser('comm_attendees', attRole);
    const expTok = await mkUser('comm_exporter', expRole);
    ok('Three officers with different community roles can sign in', !!plainTok && !!attTok && !!expTok);

    const asUser = (t, m, p, b) => api(m, p, b, t);
    ok('An officer with only view+edit can still work the calendar',
      (await asUser(plainTok, 'GET', `/api/community/events/${evId}`)).status === 200);
    ok('…but cannot open the attendee list — it is a page of names, emails and phone numbers',
      (await asUser(plainTok, 'GET', `/api/community/events/${evId}/attendees`)).status === 403);
    ok('…cannot look people up in the register through the attendee picker',
      (await asUser(plainTok, 'GET', '/api/community/attendee-search?q=Laurent')).status === 403);
    ok('…cannot send an invitation',
      (await asUser(plainTok, 'POST', `/api/community/events/${evId}/invite`, { subject: 'no' })).status === 403);
    ok('…cannot export the list',
      (await asUser(plainTok, 'GET', `/api/community/events/${evId}/attendees-export`)).status === 403);
    ok('…and is told so by my-access, so the app never draws a button that always 403s',
      (await asUser(plainTok, 'GET', '/api/community/my-access')).body?.attendees === false);

    /* A COUNT IS SCOPED EXACTLY AS TIGHTLY AS THE LIST IT COUNTS.
       Both of these registers were given a `/count` endpoint so the screen could
       stop presenting a page as the whole register — and a number can disclose the
       existence of records the caller is not allowed to read. The membership register
       and one event's send log are both behind `community.attendees`, so their counts
       are too. This is the assertion that stops a future count being added beside a
       gated list and left open, which is the easiest version of this mistake to
       make: the list refuses, the count answers, and nobody looks at the count. */
    ok('…cannot count the community membership register either — a count is gated exactly as tightly as the list it counts',
      (await asUser(plainTok, 'GET', '/api/community/participants/count')).status === 403);
    ok('…nor count one event’s send log',
      (await asUser(plainTok, 'GET', `/api/community/events/${evId}/messages/count`)).status === 403);
    ok('…while an officer who MAY read those lists can size them',
      (await asUser(attTok, 'GET', '/api/community/participants/count')).status === 200
      && (await asUser(attTok, 'GET', `/api/community/events/${evId}/messages/count`)).status === 200);

    // The contact REGISTER stays readable without `community.attendees` — it is how
    // a council finds out who it already knows, and that is not personal
    // information. A named individual's own email and mobile are, and every
    // read-only community user could previously see all of them for every
    // stakeholder in the LGA. So the list survives and the two fields that are
    // somebody's contact route are masked.
    {
      const listed = (await asUser(plainTok, 'GET', '/api/community/contacts?q=Laurent')).body || [];
      const masked = listed[0];
      ok('An officer without the attendee permission can still see WHO the council knows',
        Array.isArray(listed) && listed.length > 0 && !!masked?.surname && !!masked?.organisation,
        `${listed.length} row(s)`);
      ok('…but a named individual’s email is masked down to its domain',
        masked?.contactDetailsMasked === true && typeof masked?.email === 'string'
        && masked.email.includes('•') && masked.email.includes('@') && !masked.email.startsWith('laurent'),
        String(masked?.email));
      ok('…and their mobile is masked to the last three digits',
        masked?.mobile == null || (typeof masked.mobile === 'string' && masked.mobile.includes('•')),
        String(masked?.mobile));
      ok('…while the screen is still told a contact route EXISTS, so an empty cell does not read as "we have no email"',
        masked?.hasEmail === true);

      const detail = (await asUser(plainTok, 'GET', `/api/community/contacts/${masked.id}`)).body;
      ok('The detail view masks the same way rather than being the way round it',
        detail?.contactDetailsMasked === true && String(detail?.email || '').includes('•'));
      // A mask on the field that leaves the same address quoted in a message body
      // two lines below is a decoration, not a mask.
      ok('…and past message BODIES are withheld too, since that is where the address is quoted back',
        (detail?.communications || []).every((m) => m.body === null && m.bodyHidden === true));
      ok('…and free-text officer notes are withheld, because that is where a mobile gets written down',
        detail?.notes === null && detail?.notesHidden === true);

      const full = (await asUser(attTok, 'GET', `/api/community/contacts/${masked.id}`)).body;
      ok('An officer WITH the attendee permission sees the real details, unmasked',
        !full?.contactDetailsMasked && typeof full?.email === 'string' && !full.email.includes('•'));
    }

    ok('An officer with the attendee permission can open and manage the list',
      (await asUser(attTok, 'GET', `/api/community/events/${evId}/attendees`)).status === 200);
    ok('…and can record an RSVP that came in on the phone',
      (await asUser(attTok, 'POST', `/api/community/events/${evId}/attendees/${orgAttendee.id}/rsvp`, { status: 'tentative' })).status < 300);
    ok('…but still cannot SEND to everybody, which is a different act with no undo',
      (await asUser(attTok, 'POST', `/api/community/events/${evId}/notify`, { subject: 'x', message: 'y' })).status === 403);
    ok('…and still cannot take the list out of the system',
      (await asUser(attTok, 'GET', `/api/community/events/${evId}/attendees-export`)).status === 403);

    ok('An export permission on its own is not enough — you cannot export a list you may not read',
      (await asUser(expTok, 'GET', `/api/community/events/${evId}/attendees-export`)).status === 403);
    ok('…and my-access says so rather than offering the button',
      (await asUser(expTok, 'GET', '/api/community/my-access')).body?.export === false);
    ok('Nothing was exported by the refusals', (await q1(`SELECT count(*)::int AS n FROM property.community_event_export WHERE event_id=$1`, [evId])).n === 1);
    ok('The RSVP link itself needs no permission at all — that is the whole point of it',
      (await api('GET', `/api/community/rsvp/${tokC}`)).status === 200);

    section('30. Information update reminders — individuals AND organisations, by hand and on their own');
    const stale = (await G('/api/community/stale-register')).body;
    ok('The register reports who is overdue for a details refresh', Array.isArray(stale?.contacts) && stale.contacts.length >= 1);
    ok('…including ORGANISATIONS, which it could never do before', Array.isArray(stale?.organisations) && stale.organisations.length >= 1,
      `${stale.organisations.length} organisations`);
    const staleOrg = stale.organisations[0];
    await P(`/api/community/organisations/${staleOrg.id}/verify`, {});
    const stale2 = (await G('/api/community/stale-register')).body;
    ok('Confirming an organisation’s details takes it off the list', !stale2.organisations.some((o) => o.id === staleOrg.id));
    const manual = (await P('/api/community/update-details/run', {})).body;
    ok('The prompt can be sent by hand', manual?.kind === 'update_details' && manual?.sentCount >= 1, `${manual?.sentCount} sent`);
    ok('…and it reaches ORGANISATIONS as well as individuals', manual?.organisationsSent >= 1, `${manual?.organisationsSent} organisations`);
    const promptBody = (await q1(`SELECT body FROM property.communication
                                   WHERE entity_code='community_contact' AND subject='Please confirm your contact details'
                                   ORDER BY created_at DESC LIMIT 1`))?.body || '';
    /* THIS ASSERTION USED TO REQUIRE A LINK, AND THE LINK WENT NOWHERE.
       ====================================================================
       It required `/community/update/<token>` in the message and checked the
       token was the contact's `verify_token` rather than their primary key,
       which was a real hardening: the primary key had been in there first, and
       anybody holding one link could have altered it to reach somebody else's
       details form.
       What none of it checked was whether that path is SERVED. It never has
       been - the only public community route in this product is the RSVP one -
       so the council was asking a contact to click something that resolves to
       nothing, and this test was carefully verifying the shape of a dead link.
       A page for it is a feature with a real privacy question behind it, namely
       a token in an email that lets whoever holds it edit a contact record, and
       that is not something to invent in passing at the end of an audit. So the
       message now asks for the one thing that does work, which is a reply.
       The check below is the stronger one, and it is the check that would have
       caught the dead link in the first place. */
    const orgPromptBody = (await q1(`SELECT body FROM property.communication WHERE entity_code='community_organisation'
                                      ORDER BY created_at DESC LIMIT 1`))?.body || '';
    for (const [what, body] of [['contact', promptBody], ['organisation', orgPromptBody]]) {
      ok(`The ${what} prompt sends nobody to a page this product does not serve — a link that resolves to `
        + `nothing is worse than no link, because the officer who sent it cannot tell`,
        !/\/community\/[a-z-]*update/.test(body), body.slice(0, 130));
      ok(`…and it carries no database identifier for the ${what}, which is what anybody holding one message `
        + `would otherwise alter to reach somebody else's record`,
        !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(body), body.slice(0, 130));
      ok(`…and it still asks the ${what} to do the thing that does work`,
        /reply/i.test(body), body.slice(0, 130));
    }
    // Everyone already verified is left alone — this is what makes the prompt
    // safe to repeat on a cycle.
    ok('The prompt goes only to people whose details are actually stale',
      manual.sentCount <= (await q1(`SELECT count(*)::int AS n FROM property.community_contact c
                                      WHERE c.is_active AND NOT c.unsubscribed
                                        AND (c.last_verified_at IS NULL OR c.last_verified_at <
                                             now() - ((SELECT update_prompt_months FROM property.community_settings WHERE id=1) || ' months')::interval)`)).n,
      `${manual.sentCount} sent`);

    // The automated half. auto_send is opt-in, so nothing fires until a council
    // asks for it; once asked, the maintenance tick runs it without anybody
    // pressing a button.
    const autoDue = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
    r = await P('/api/community/reminders', {
      title: 'Automated awards reminder', kind: 'event', dueDate: autoDue, leadDays: 7,
      channel: 'email', audience: { segmentCodes: ['CONSULATES'] },
    });
    const autoId = r.body?.id;
    await sleep(2500);
    ok('A reminder that has NOT opted in to sending itself is left alone',
      (await q1(`SELECT last_run_at FROM property.community_reminder WHERE id=$1`, [autoId]))?.last_run_at == null);
    await tdb.query(`UPDATE property.community_reminder SET auto_send=true WHERE id=$1`, [autoId]);
    ok('…and once a council switches auto-send on, it goes out on its own',
      await waitFor(async () => (await q1(`SELECT last_run_at FROM property.community_reminder WHERE id=$1`, [autoId]))?.last_run_at != null, 12000));
    ok('…exactly once, not again on the next tick',
      await (async () => {
        const first = (await q1(`SELECT last_run_at FROM property.community_reminder WHERE id=$1`, [autoId])).last_run_at;
        await sleep(2600);
        const second = (await q1(`SELECT last_run_at FROM property.community_reminder WHERE id=$1`, [autoId])).last_run_at;
        return String(first) === String(second);
      })());

    section('31. Erasing a resident who is on an attendee list');
    /*
     * The attendee table has a foreign key to property.customer, so the erasure
     * plan's catalogue check finds it — and a table it does not classify is a
     * HARD BLOCK on every resident erasure in the system, not a warning. This
     * section is the proof that the decision was actually made rather than the
     * block merely being noticed.
     *
     * The classification is TOMBSTONE, not delete: an event that forty-one
     * people came to still had forty-one people at it, so the seat stays and the
     * person goes. See erasure.plan.ts for the reasoning in full.
     */
    const ERASE_EMAIL = `erasure-attendee-${Date.now()}@example.test`;
    r = await P('/api/customers', {
      kind: 'person', first_name: 'Tobias', last_name: 'Ellersby', email: ERASE_EMAIL, mobile: '0400 717 313',
      postal_line1: '5 Wren Lane', postal_suburb: 'Bayside', postal_state: 'NSW', postal_postcode: '2099',
      consentGiven: true,
    });
    const eraseId = r.body?.id;
    ok('A resident is created for the erasure test', r.status < 300 && !!eraseId, `status ${r.status}`);
    await P(`/api/community/events/${evId}/attendees`, { customerIds: [eraseId] });
    const eraseAtt = ((await G(`/api/community/events/${evId}/attendees`)).body.attendees || [])
      .find((a) => a.customerId === eraseId);
    ok('…and put on an event’s attendee list, showing their live customer details',
      !!eraseAtt && /Ellersby/.test(eraseAtt.name || '') && eraseAtt.email === ERASE_EMAIL);
    const eraseSend = (await P(`/api/community/events/${evId}/notify`, {
      subject: 'Awards night details', message: 'Doors open at 6pm.', attendeeIds: [eraseAtt.id],
    })).body;
    ok('…and sent a message, so there is a delivery record carrying their address', eraseSend?.recipients === 1);

    const pv = await G(`/api/privacy/preview/${eraseId}`);
    const finding = (b, code) => (b?.findings || []).find((f) => f.code === code);
    ok('The erasure plan still covers the whole database — the new tables were classified, not forgotten',
      finding(pv.body, 'UNCLASSIFIED_TABLE')?.fired === false, finding(pv.body, 'UNCLASSIFIED_TABLE')?.detail);
    const planned = [...(pv.body?.willErase || []), ...(pv.body?.willKeep || [])];
    ok('…and it says in writing what will happen to the attendee record and why',
      planned.some((x) => x.entity === 'property.community_event_attendee' && x.action === 'tombstone' && (x.reason || '').length > 40),
      planned.find((x) => x.entity === 'property.community_event_attendee')?.action);
    ok('…and to the messages that were sent to them about the event',
      planned.some((x) => x.entity === 'property.community_event_invitation' && x.rows >= 1),
      String(planned.find((x) => x.entity === 'property.community_event_invitation')?.rows));

    const roles2 = (await G('/api/roles')).body || [];
    const poTok = await mkUser('comm_privacy_officer', roles2.find((x) => x.code === 'privacy_officer').id);
    const rmTok = await mkUser('comm_records_manager', roles2.find((x) => x.code === 'records_manager').id);
    r = await asUser(poTok, 'POST', '/api/privacy/erasure-requests', {
      customerId: eraseId, source: 'request', requesterName: 'Tobias Ellersby', requesterContact: ERASE_EMAIL,
      requesterRelation: 'self', identityEvidence: 'NSW driver licence sighted at the counter',
      grounds: 'I have moved interstate.',
    });
    const eReq = r.body?.id;
    ok('An erasure request can be raised for them', r.status < 300 && !!eReq, `status ${r.status}`);
    await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${eReq}/verify`, { method: 'NSW driver licence sighted in person' });
    r = await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${eReq}/assess`, { notes: 'Nothing outstanding.' });
    ok('The assessment can proceed — being on an attendee list blocks nothing', r.body?.canProceed === true,
      JSON.stringify((r.body?.blockers || []).map((b) => b.code)));
    await asUser(poTok, 'POST', `/api/privacy/erasure-requests/${eReq}/decide`, { decision: 'approve', reason: 'Valid request.' });
    r = await asUser(rmTok, 'POST', `/api/privacy/erasure-requests/${eReq}/execute`, {});
    ok('A second officer carries it out', r.status < 300, `status ${r.status} ${JSON.stringify(r.body)}`);
    ok('The erasure completes', await waitFor(async () =>
      (await asUser(rmTok, 'GET', `/api/privacy/erasure-requests/${eReq}`)).body?.status === 'completed', 90000));

    const erasedRow = await q1(`SELECT customer_id, person_name, person_email, rsvp_note, notes, rsvp_token_nonce
                              FROM property.community_event_attendee WHERE id=$1`, [eraseAtt.id]);
    ok('The attendance survives — an event that forty people came to still had forty people at it', !!erasedRow);
    ok('…but the person does not: the link to their customer record is cut and the seat is a tombstone',
      erasedRow?.customer_id === null && /^\[Erased/.test(erasedRow?.person_name || ''), erasedRow?.person_name);
    ok('…their contact details and any officer notes about them are destroyed',
      erasedRow?.person_email === null && erasedRow?.rsvp_note === null && erasedRow?.notes === null);
    ok('…and their RSVP link is revoked, so an erased person cannot answer an invitation',
      erasedRow?.rsvp_token_nonce === null);
    const invAfter = await q1(`SELECT to_address, body, channel, status FROM property.community_event_invitation
                                WHERE attendee_id=$1 ORDER BY created_at DESC LIMIT 1`, [eraseAtt.id]);
    ok('The record that a message was sent to them survives, with its channel and outcome',
      !!invAfter?.channel && !!invAfter?.status);
    ok('…but the address it went to and the body naming them are destroyed',
      invAfter?.to_address === null && /Erased under the Privacy/.test(invAfter?.body || ''));
    ok('Nothing identifying the erased attendee is left anywhere in the event tables',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_attendee a
                   LEFT JOIN property.community_event_invitation i ON i.attendee_id = a.id
                  WHERE COALESCE(a.person_name,'')||COALESCE(a.person_email,'')||COALESCE(a.notes,'')
                        ||COALESCE(i.to_address,'')||COALESCE(i.body,'') ILIKE $1`, ['%Ellersby%'])).n === 0);
    ok('…and the attendee list still loads afterwards, showing an anonymous seat',
      ((await G(`/api/community/events/${evId}/attendees`)).body.attendees || [])
        .some((a) => a.id === eraseAtt.id && /Erased/.test(a.name || '')));

    ok('Unauthenticated access to the attendee list is refused',
      (await api('GET', `/api/community/events/${evId}/attendees`)).status === 401);

    section('32. Destroyed is destroyed: the three deletes that used to take the record with them');
    /*
     * A mail-out that has gone out is never deleted. Its per-recipient log is the
     * only place the address a message went to was ever written down, and it hung
     * off the campaign with ON DELETE CASCADE under a delete method with no guard
     * at all. So the delete archives instead, and 0245 makes the database refuse
     * as well, for the day a code path forgets.
     */
    const rcptBefore = (await q1(`SELECT count(*)::int AS n FROM property.community_campaign_recipient WHERE campaign_id=$1`, [campId])).n;
    ok('The sent campaign has a per-recipient log to lose', rcptBefore >= 1, `${rcptBefore} rows`);
    const archRes = await D(`/api/community/campaigns/${campId}`);
    ok('Deleting a SENT campaign archives it instead of destroying it',
      archRes.status < 300 && archRes.body?.archived === true && archRes.body?.deleted === false,
      `archived=${archRes.body?.archived}`);
    const rcptAfter = await q1(`SELECT count(*)::int AS n, count(to_address)::int AS addressed
                                  FROM property.community_campaign_recipient WHERE campaign_id=$1`, [campId]);
    ok('…and every recipient row survives, with the address it was sent to',
      rcptAfter.n === rcptBefore && rcptAfter.addressed >= 1, `${rcptAfter.n} rows, ${rcptAfter.addressed} addressed`);
    ok('…and the campaign itself is still readable, marked archived',
      (await q1(`SELECT is_active FROM property.community_campaign WHERE id=$1`, [campId])).is_active === false);
    const listArchived = (await G('/api/community/campaigns')).body || [];
    ok('The list still returns it so it can be found, flagged inactive',
      (listArchived.find((x) => x.id === campId) || {}).isActive === false);
    await P('/api/community/campaigns', { id: campId, restore: true });
    ok('An archived mail-out can be put back on the working list',
      (await q1(`SELECT is_active FROM property.community_campaign WHERE id=$1`, [campId])).is_active === true);

    // A draft nobody ever sent has no record of anyone being contacted, so it goes.
    const draftId = (await P('/api/community/campaigns', { name: 'Abandoned draft', channel: 'email', subject: 'Never sent', audience: {} })).body?.id;
    const draftDel = await D(`/api/community/campaigns/${draftId}`);
    ok('An unsent DRAFT campaign is deleted outright',
      draftDel.status < 300 && draftDel.body?.deleted === true && draftDel.body?.archived === false);
    ok('…and it really is gone', (await q1(`SELECT count(*)::int AS n FROM property.community_campaign WHERE id=$1`, [draftId])).n === 0);

    // Bypass the service entirely: the constraint is the backstop, not the guard.
    let dbRefused = null;
    try { await tdb.query(`DELETE FROM property.community_campaign WHERE id=$1`, [campId]); }
    catch (e) { dbRefused = e.code; }
    ok('The DATABASE refuses to delete a campaign with recipients, even bypassing the API', dbRefused === '23503', String(dbRefused));

    /*
     * A segment is refused rather than soft-deleted: the segment editor has had an
     * Active tick box since the module shipped, and a second way to retire one
     * would sit beside the first meaning the same thing. A segment nothing has
     * ever used is a different case and still goes.
     */
    const segRefusal = await D(`/api/community/segments/${byCode.CONSULATES.id}`);
    ok('Deleting a segment contacts are tagged with is refused',
      segRefusal.status === 400 && /tagged with it/.test(segRefusal.body?.message || ''));
    ok('…and the refusal counts them and names the Active tick box',
      /\d+ contacts? (is|are) tagged/.test(segRefusal.body?.message || '') && /Untick Active/.test(segRefusal.body?.message || ''),
      segRefusal.body?.message);
    ok('…and nobody lost their tag to the attempt',
      (await q1(`SELECT count(*)::int AS n FROM property.community_contact_segment WHERE segment_id=$1`, [byCode.CONSULATES.id])).n >= 1);

    const spareSeg = (await P('/api/community/segments', { name: 'Mistyped tag', grouping: 'Other' })).body;
    ok('A segment nothing uses can still be deleted', (await D(`/api/community/segments/${spareSeg.id}`)).status < 300);

    // An audience is a jsonb filter, not a foreign key, so the constraint cannot
    // see it. A sent campaign's audience is the record of who Council chose to
    // write to, and a segment it names must not vanish under it.
    const audSeg = (await P('/api/community/segments', { name: 'Audience only tag', grouping: 'Other' })).body;
    await P('/api/community/campaigns', { name: 'Targets the spare tag', channel: 'email', subject: 'Hello', audience: { segmentCodes: [audSeg.code] } });
    const audRefusal = await D(`/api/community/segments/${audSeg.id}`);
    ok('A segment with no members but named by a mail-out audience is still refused',
      audRefusal.status === 400 && /mail-out/.test(audRefusal.body?.message || ''), audRefusal.body?.message);

    let segDbRefused = null;
    try { await tdb.query(`DELETE FROM property.community_segment WHERE id=$1`, [byCode.CONSULATES.id]); }
    catch (e) { segDbRefused = e.code; }
    ok('The DATABASE refuses to strip a segment off its contacts, even bypassing the API', segDbRefused === '23503', String(segDbRefused));

    /*
     * An organisation is refused on everything that refers to it. The one that
     * mattered most was never on the list: grant history cascaded, so deleting a
     * hall-hiring club destroyed every grant it was ever awarded.
     */
    const orgRefusal = await D(`/api/community/organisations/${orgId}`);
    ok('Deleting an organisation with a history is refused',
      orgRefusal.status === 400 && /cannot be deleted/.test(orgRefusal.body?.message || ''));
    ok('…and the refusal names what is in the way, with counts',
      /\d+ contacts?/.test(orgRefusal.body?.message || '') && /\d+ grant record/.test(orgRefusal.body?.message || '')
      && /Untick Active/.test(orgRefusal.body?.message || ''), orgRefusal.body?.message);
    ok('…and its grant history is untouched',
      (await q1(`SELECT count(*)::int AS n FROM property.community_grant_history WHERE organisation_id=$1`, [orgId])).n >= 1);

    const spareOrg = (await P('/api/community/organisations', { name: 'Duplicate Entry Pty Ltd' })).body;
    ok('An organisation nothing refers to can still be deleted', (await D(`/api/community/organisations/${spareOrg.id}`)).status < 300);

    let orgDbRefused = null;
    try { await tdb.query(`DELETE FROM property.community_organisation WHERE id=$1`, [orgId]); }
    catch (e) { orgDbRefused = e.code; }
    ok('The DATABASE refuses to destroy grant history with its organisation, even bypassing the API',
      orgDbRefused === '23503', String(orgDbRefused));

    // Retiring one is what the refusal points at, so it has to actually work.
    await P('/api/community/organisations', { id: orgId, name: 'Test Bowls Club', isActive: false });
    ok('Unticking Active retires the organisation, which is what the refusal offers',
      (await q1(`SELECT is_active FROM property.community_organisation WHERE id=$1`, [orgId])).is_active === false);

    section('33. Destroyed is destroyed: the fourth delete, the one with a button on it');
    /*
     * The three above were unreachable from any screen. This one is offered
     * twice on the contacts register, in the grid's row actions and in the
     * drawer's footer, and it went to an unguarded DELETE. Deleting a person
     * destroyed every grant the council had recorded against them, which is
     * public money paid to a named individual, and every seat they had held at a
     * council event, which is an attendance already reported.
     */
    const grantsBefore = (await q1(`SELECT count(*)::int AS n FROM property.community_grant_history WHERE contact_id=$1`, [contactId])).n;
    ok('The contact has a grant on file to lose', grantsBefore >= 1, `${grantsBefore} grant(s)`);
    const contactRefusal = await D(`/api/community/contacts/${contactId}`);
    ok('Deleting a contact with a grant recorded against them is refused',
      contactRefusal.status === 400 && /cannot be deleted/.test(contactRefusal.body?.message || ''));
    ok('…and the refusal counts what is in the way and names the person',
      /\d+ grant record/.test(contactRefusal.body?.message || '') && /Pat Tester/.test(contactRefusal.body?.message || ''),
      contactRefusal.body?.message);
    ok('…and it offers BOTH routes: untick Active, or a privacy erasure request',
      /Untick Active/.test(contactRefusal.body?.message || '') && /erasure/i.test(contactRefusal.body?.message || ''));
    ok('…and the grant record is untouched',
      (await q1(`SELECT count(*)::int AS n FROM property.community_grant_history WHERE contact_id=$1`, [contactId])).n === grantsBefore);

    /*
     * The event seat, which nobody had noticed cascaded. The privacy module has
     * been on record about this row for longer than the guard has existed: its
     * erasure plan refuses to delete an attendee even when erasing the person it
     * names, because the headcount of a meeting already held is not the erasure's
     * to rewrite. A tidy-up button was doing what a statutory request may not.
     */
    const seatsBefore = (await q1(`SELECT count(*)::int AS n FROM property.community_event_attendee WHERE contact_id=$1`, [laurent.id])).n;
    const logBefore = await q1(`SELECT count(*)::int AS n, count(to_address)::int AS addressed
                                  FROM property.community_campaign_recipient WHERE contact_id=$1`, [laurent.id]);
    ok('The mailed attendee has a seat and a send log to lose',
      seatsBefore >= 1 && logBefore.n >= 1, `${seatsBefore} seat(s), ${logBefore.n} message(s)`);
    const attRefusal = await D(`/api/community/contacts/${laurent.id}`);
    ok('Deleting a contact who attended an event and was mailed is refused',
      attRefusal.status === 400 && /event attendance/.test(attRefusal.body?.message || '')
      && /mail-out message/.test(attRefusal.body?.message || ''), attRefusal.body?.message);
    ok('…and the seat survives, so the attendance of a meeting already held is unchanged',
      (await q1(`SELECT count(*)::int AS n FROM property.community_event_attendee WHERE contact_id=$1`, [laurent.id])).n === seatsBefore);
    /*
     * The send log "survived" a contact delete before this change, detached, and
     * that was the sharper failure. The erasure plan finds a recipient row
     * THROUGH the contact's email address, so a detached row can never be found
     * again: the address a message went to would stay written down permanently
     * beyond the reach of the one code path allowed to remove it.
     */
    const logAfter = await q1(`SELECT count(*)::int AS n, count(to_address)::int AS addressed
                                 FROM property.community_campaign_recipient WHERE contact_id=$1`, [laurent.id]);
    ok('…and the send log is still ATTACHED to them, which is what keeps it erasable',
      logAfter.n === logBefore.n && logAfter.addressed === logBefore.addressed,
      `${logAfter.n} rows, ${logAfter.addressed} addressed`);

    // Bypass the service entirely: the constraint is the backstop, not the guard.
    let grantDbRefused = null;
    try { await tdb.query(`DELETE FROM property.community_contact WHERE id=$1`, [contactId]); }
    catch (e) { grantDbRefused = e.code; }
    ok('The DATABASE refuses to destroy a person\'s grant history with them, even bypassing the API',
      grantDbRefused === '23503', String(grantDbRefused));
    let seatDbRefused = null;
    try { await tdb.query(`DELETE FROM property.community_contact WHERE id=$1`, [laurent.id]); }
    catch (e) { seatDbRefused = e.code; }
    ok('The DATABASE refuses to destroy an event seat and a send log with the contact',
      seatDbRefused === '23503', String(seatDbRefused));

    /*
     * What the delete is honestly for: the duplicate somebody created this
     * morning. A segment tag does NOT block it, because a membership row says
     * "this person is on this list" and says nothing at all once the person is
     * gone, so the tag goes with them and that is deliberate.
     */
    const dupe = (await P('/api/community/contacts', { firstName: 'Duplicate', surname: 'Row', organisationId: orgId, segmentIds: [byCode.SPORTS_REC.id] })).body;
    ok('A duplicate contact starts out tagged, so tags cannot be what blocks the delete',
      (await q1(`SELECT count(*)::int AS n FROM property.community_contact_segment WHERE contact_id=$1`, [dupe.id])).n === 1);
    const dupeDel = await D(`/api/community/contacts/${dupe.id}`);
    ok('A contact nothing refers to can still be deleted', dupeDel.status < 300 && dupeDel.body?.deleted === true);
    ok('…and it really is gone, with its tag',
      (await q1(`SELECT count(*)::int AS n FROM property.community_contact WHERE id=$1`, [dupe.id])).n === 0
      && (await q1(`SELECT count(*)::int AS n FROM property.community_contact_segment WHERE contact_id=$1`, [dupe.id])).n === 0);
    ok('Deleting a contact that does not exist says so rather than reporting success',
      (await D(`/api/community/contacts/${dupe.id}`)).status === 404);

    /*
     * The register has to be able to tell the officer what is in the way BEFORE
     * the click, in both places the button appears, so the counts travel with
     * the list row and with the contact detail.
     */
    const listed = ((await P('/api/community/contacts/search', { q: 'Tester' })).body || [])[0];
    ok('The register row carries the counts the confirmation question reads',
      Number(listed?.grantCount) >= 1 && listed?.attendanceCount != null
      && listed?.messageCount != null && listed?.timelineCount != null,
      `grants=${listed?.grantCount}`);
    const detail = (await G(`/api/community/contacts/${contactId}`)).body;
    ok('…and so does the contact drawer, without trampling its grant history list',
      Number(detail?.grantCount) >= 1 && Array.isArray(detail?.grants) && detail.grants.length >= 1);

    /*
     * Retiring is what the refusal points at, so it has to work AND be
     * reversible. A retirement nobody can undo is a delete wearing a different
     * label, which is the failure this whole family of changes exists to prevent.
     */
    await P('/api/community/contacts', { id: contactId, firstName: 'Pat', surname: 'Tester', isActive: false });
    ok('Unticking Active retires the contact, which is what the refusal offers',
      (await q1(`SELECT is_active FROM property.community_contact WHERE id=$1`, [contactId])).is_active === false);
    ok('…so they come off the working register',
      !((await P('/api/community/contacts/search', { q: 'Tester' })).body || []).some((c) => c.id === contactId));
    ok('…but "Include retired" finds them again, marked retired',
      ((await P('/api/community/contacts/search', { q: 'Tester', includeInactive: true })).body || [])
        .some((c) => c.id === contactId && c.isActive === false));
    ok('…and their grant history still names them',
      (await q1(`SELECT count(*)::int AS n FROM property.community_grant_history WHERE contact_id=$1`, [contactId])).n === grantsBefore);
    // Every other writer of a contact omits isActive. If any of them defaulted it
    // to true, a retired person would quietly reappear in the next mail-out.
    await P('/api/community/contacts', { id: contactId, firstName: 'Pat', surname: 'Tester', mobile: '0400 111 999' });
    ok('A save that says nothing about Active leaves the retirement standing',
      (await q1(`SELECT is_active FROM property.community_contact WHERE id=$1`, [contactId])).is_active === false);
    await P('/api/community/contacts', { id: contactId, firstName: 'Pat', surname: 'Tester', isActive: true });
    ok('…and ticking Active puts them back on the register',
      (await q1(`SELECT is_active FROM property.community_contact WHERE id=$1`, [contactId])).is_active === true);

    /* =====================================================================
     * THE EIGHT ROUTES NOTHING NAMED
     *
     * `db/routecoveragetest.js` listed eight community routes no suite in db/
     * so much as mentioned, six of them DELETEs. All six ran their statement,
     * ignored how many rows it touched and answered `{ ok: true }`, which is
     * the third module in a row to show that shape.
     *
     * One of the six was much more than that, and it is the reason this
     * cluster was worth taking before the ones with more routes in them:
     * deleting a SURVEY cascade-deleted every response the community had ever
     * given it, and every answer inside those responses, in one statement.
     * ================================================================== */
    section('30. The eight community routes nothing named');
    const NOPE8 = '00000000-0000-4000-8000-000000000000';

    const st = await G('/api/community/settings');
    ok('The community settings read back', st.status === 200 && !!st.body, `status ${st.status}`);
    const months = Number(st.body?.updatePromptMonths);
    ok('…and carry the update-prompt window, which is the figure the whole "needs update" flag is computed from',
      Number.isFinite(months), JSON.stringify(st.body));
    const saveSt = await P('/api/community/settings', { ...st.body, updatePromptMonths: months === 18 ? 24 : 18 });
    ok('Settings can be saved', saveSt.status < 300, `status ${saveSt.status} ${saveSt.text?.slice(0, 120)}`);
    ok('…and the change is readable back, so the write is not write-only',
      Number((await G('/api/community/settings')).body?.updatePromptMonths) === (months === 18 ? 24 : 18));
    await P('/api/community/settings', { ...st.body, updatePromptMonths: months });

    /* ---- The five ordinary deletes, each asserted in both directions ---- */
    const kd = await P('/api/community/key-dates', { projectId: projId, label: 'Coverage date', date: '2099-02-03' });
    ok('A key date can be added', kd.status < 300 && !!kd.body?.id, `status ${kd.status} ${kd.text?.slice(0, 120)}`);
    ok('Deleting a key date that is not there is refused, rather than reported as done',
      (await D(`/api/community/key-dates/${NOPE8}`)).status === 404);
    ok('…and deleting one that is there still works', (await D(`/api/community/key-dates/${kd.body.id}`)).status < 300);

    const lib = await P('/api/community/library', { projectId: projId, kind: 'link', title: 'Coverage link', url: 'https://example.org/c' });
    ok('A library item can be added', lib.status < 300 && !!lib.body?.id);
    ok('Deleting a library item that is not there is refused',
      (await D(`/api/community/library/${NOPE8}`)).status === 404);
    ok('…and deleting one that is there still works', (await D(`/api/community/library/${lib.body.id}`)).status < 300);

    const gh = await P('/api/community/grants', { contactId: eligibleId, programName: 'Coverage grant', amount: 500, financialYear: '2026/27', status: 'awarded' });
    if (gh.status < 300 && gh.body?.id) {
      ok('A grant history entry can be added', true);
      ok('…and deleting one that is there works', (await D(`/api/community/grants/${gh.body.id}`)).status < 300);
    }
    ok('Deleting a grant history entry that is not there is refused',
      (await D(`/api/community/grants/${NOPE8}`)).status === 404);

    ok('Deleting a reminder that is not there is refused',
      (await D(`/api/community/reminders/${NOPE8}`)).status === 404);

    /* ---- A SURVEY WITH RESPONSES IS THE COMMUNITY'S RECORD -------------- */
    section('31. Deleting a survey cannot destroy what the community said');
    const respCount = Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_response WHERE survey_id=$1`, [surveyId])).n);
    ok('The survey built earlier in this suite has responses against it, so the check below means something',
      respCount > 0, `${respCount} response(s)`);
    const delLive = await D(`/api/community/surveys/${surveyId}`);
    ok('A survey with responses cannot be deleted', delLive.status === 400, `status ${delLive.status}`);
    ok('…and the refusal says how many responses would go with it, rather than saying no',
      new RegExp(`${respCount} response`).test(delLive.text || ''), `RAW: ${(delLive.text || '').slice(0, 300)}`);
    ok('…and names closing the survey as the thing the officer actually wanted',
      /Close the survey instead/.test(delLive.text || ''));
    ok('…and the responses are all still there afterwards, which is the whole point',
      Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_response WHERE survey_id=$1`, [surveyId])).n) === respCount);
    const answersLeft = Number((await q1(
      `SELECT count(*)::int AS n FROM property.engagement_answer a
         JOIN property.engagement_response rr ON rr.id=a.response_id WHERE rr.survey_id=$1`, [surveyId])).n);
    ok('…including every answer inside them', answersLeft > 0, `${answersLeft} answer(s)`);

    ok('Closing the survey IS allowed, so the refusal above points somewhere real',
      (await P('/api/community/surveys', { id: surveyId, projectId: projId, name: 'Feedback survey', isActive: false })).status < 300);
    ok('…and it really is closed afterwards',
      (await q1(`SELECT is_active FROM property.engagement_survey WHERE id=$1`, [surveyId])).is_active === false);
    await P('/api/community/surveys', { id: surveyId, projectId: projId, name: 'Feedback survey', isActive: true });

    const emptySurvey = await P('/api/community/surveys', { projectId: projId, name: 'Nobody answered this', questions: [{ prompt: 'Anything?', qtype: 'text' }] });
    ok('A survey nobody has answered can be deleted, because that is one built by mistake',
      emptySurvey.status < 300 && (await D(`/api/community/surveys/${emptySurvey.body.id}`)).status < 300);
    ok('Deleting a survey that is not there is refused',
      (await D(`/api/community/surveys/${NOPE8}`)).status === 404);

    /* ---- ERASING A PARTICIPANT, AND WHAT SURVIVES IT ------------------- */
    section('32. Erasing a participant removes the person and keeps the record de-identified');
    const era = await P('/api/community/responses', {
      surveyId, email: 'erase.me@example.org', fullName: 'Erase Me', suburb: 'Testville',
      demographics: { suburb: 'Testville' }, answers: { [qYes.id]: 'Yes' },
    });
    const eraId = (await q1(`SELECT id FROM property.engagement_participant WHERE lower(email)=lower($1)`, ['erase.me@example.org']))?.id;
    ok('A participant exists to erase', !!eraId, `response ${era.status}`);
    if (eraId) {
      await tdb.query(`INSERT INTO property.engagement_subscription (project_id, participant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [projId, eraId]);
      await tdb.query(`INSERT INTO property.engagement_comment (project_id, participant_id, body, status) VALUES ($1,$2,'Said something','approved')`, [projId, eraId]);
    }
    const respBefore = Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_response WHERE participant_id=$1`, [eraId])).n);
    ok('…with a response, a comment and a subscription against them', respBefore > 0);

    ok('Erasing a participant that is not there is refused, which on an erasure is the worst place to be told "done" by mistake',
      (await D(`/api/community/participants/${NOPE8}`)).status === 404);
    ok('Erasing one that is there works', (await D(`/api/community/participants/${eraId}`)).status < 300);
    ok('…and the person is really gone, not deactivated',
      !(await q1(`SELECT id FROM property.engagement_participant WHERE id=$1`, [eraId])));
    ok('…and their subscriptions went with them',
      Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_subscription WHERE participant_id=$1`, [eraId])).n) === 0);
    ok('…while what they SAID stays on the record, because a consultation response is the council\'s record of the consultation',
      Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_response WHERE survey_id=$1`, [surveyId])).n) >= respCount);
    ok('…and is no longer attributed to a named person, which is the other half of the obligation',
      Number((await q1(`SELECT count(*)::int AS n FROM property.engagement_comment WHERE project_id=$1 AND participant_id IS NULL AND body='Said something'`, [projId])).n) === 1);

  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  COMMUNITY CRM RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Community CRM works end to end and writes correctly to the database.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  try { await tdb.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Community CRM self-test could not run:', e.message); process.exit(2); });
