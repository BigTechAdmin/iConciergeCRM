// =============================================================================
// LGERP self-test — resident-facing security and privacy.
//
// The governing rule of this product is that a resident only ever sees their own
// information. This suite is the one that tries to break it: it stands up the API
// against a throwaway database, registers TWO residents, and then actually
// attempts the attacks rather than reading the code and hoping.
//
// Every assertion corresponds to a defect that was found and fixed, or to a
// property that must never quietly stop holding:
//
//   1.  The resident request-type catalogue is a RESIDENT projection — it does
//       not republish the council's officer mailboxes, vendors or org chart.
//   2.  A resident's own request carries no officer name, no SLA override reason
//       and none of the council's internal claim/hazard flags.
//   3.  Corroborating someone else's report ("I have this problem too") does not
//       hand over their photograph, and does not let you write on their record.
//   4.  Photo tickets are identity, never authority: bound to one record, refused
//       when forged, refused when expired, and never valid on another route.
//   5.  Uploads are an allow-list of real photo formats. SVG and HTML are
//       refused, on every resident path, because a browser executes them.
//   6.  IDOR: resident B is refused on every one of resident A's records — read
//       and write — across requests, waste, venue, appointments, rates,
//       direct debits, notifications and the reuse noticeboard.
//   7.  The resident venue edit takes only the fields a hirer may change: no
//       self-granted concession, no fee override, no reassigning the hirer.
//   8.  The two authentication realms do not cross: a staff token is not a
//       resident, and a resident token is not staff.
//   9.  The endpoints that charge a card or accept an image are rate limited.
//   10. A published low-code list cannot be used to go around a permission: the
//       runtime needs `lowcode.run`, AND the query needs the permission of the
//       data it reads.
//   11. `must_change_password` is enforced by the server, not by the browser —
//       a fresh account's token opens nothing but the change-password route.
//   12. The council's SMTP password and Microsoft Graph client secret are never
//       sent to the settings screen, and are not wiped by saving that screen.
//
// Sections 13 onwards were added to answer a harder question than "is each of
// these endpoints safe?", which is the question a hand-written list can only ever
// answer about the endpoints that existed on the day somebody typed it out. The
// failure mode being designed against is not a bad endpoint; it is a NEW endpoint
// that nobody thought about, shipping green because nothing was watching:
//
//   13. THE ROUTE CENSUS. The routes are read out of the router the server is
//       actually serving on (see `writeRouteManifest` in apps/api/src/main.ts),
//       and every resident-reachable one must be accounted for in the coverage
//       table below. A route added tomorrow and left unclassified FAILS THIS
//       SUITE. This is the mechanism; everything after it is the attack.
//   14. Nothing outside the resident surface opens to a resident. Every route in
//       the whole application — over a thousand of them — is driven with a
//       resident's token, and with no token at all, and must refuse unless it is
//       on an explicit, reasoned list of things that are open by design.
//   15. The DERIVED isolation sweep: for every resident route carrying an
//       identifier, resident B drives it against resident A's object. Section 6
//       does this by hand for the endpoints somebody listed; this does it for
//       every endpoint that exists.
//   16. Cross-council. A second council, with its own database and its own
//       resident, and every crossing between them attempted in both directions —
//       sessions, identifiers, and the signed tickets that carry a council code.
//   17. Aggregates and side channels. The rule is not only "cannot open it" but
//       "is not told it exists": counts, badges, search, typeahead, duplicate and
//       nearby matches, the reuse noticeboard, calendars, inboxes — anything that
//       returns a list — walked for a third resident's traces.
//   18. The de-identified paths, FIELD BY FIELD. Every value in every response is
//       walked and compared against everything that identifies the other
//       reporter, rather than checking the three fields somebody remembered.
//   19. Erasure. After a resident is erased, nothing of theirs is reachable by
//       anybody — not by them, not by another resident, not through a list.
//   20. Storage side channels: idempotency-key replay, error messages, and the
//       log file.
//   21. WHICH COMMITTEE a meeting belongs to is an entitlement, not a property of
//       the meeting: gov_meeting.committee_id and councillor.is_mayor each decide
//       who may read a closed session, from the other end of the rule that
//       migration 0269 put behind governance.confidential for membership.
//   22. AN IDENTIFIER IN THE BODY is an identifier too. Section 15 attacks every
//       identifier that travels in a PATH. Seven resident write routes take
//       theirs in the body instead, and the coverage table drives those with an
//       empty body — so the ownership guard on the body field had only ever been
//       reached by the owner, in its allow branch. Each is driven here by a
//       resident who does not own what the body names, asserting a refusal, that
//       NOTHING WAS WRITTEN (the row would belong to the ATTACKER, where a
//       snapshot scoped to A cannot see it), and — the assertion that gives the
//       other two their meaning — that THE SAME BODY from its owner succeeds.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/securitytest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_securitytest';
// A SECOND council, with its own database, because "no council can reach another
// council's information" cannot be tested against a single tenant. One database
// per council is the product's model, and TenantService pools per council — so a
// crossing either fails at the pool (no such tenant) or reads the wrong database,
// and only a real second tenant tells the two apart.
const TEST_DB_B = 'lgerp_securitytest_b';
const COUNCIL_A = 'DEMO';
const COUNCIL_B = 'DEMO2';
const PORT = 4146;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL_A };
// Scratch directory for the things the server writes for this run: the route
// manifest section 13 is derived from, and the log file section 20 reads back.
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-sec-'));
const MANIFEST_FILE = path.join(SCRATCH, 'routes.json');
const LOG_DIR = path.join(SCRATCH, 'logs');

// A one-pixel PNG, and the two documents a browser would happily execute if an
// upload path ever accepted them and a photo route served them back inline.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
const HTML = Buffer.from('<html><body><script>alert(1)</script></body></html>').toString('base64');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const testUrlB = new URL(src); testUrlB.pathname = '/' + TEST_DB_B;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One HTTP call. `opts` carries the council code (so a crossing can be attempted
 * against the OTHER council's tenant) and any extra headers a section needs — an
 * Idempotency-Key, for instance. Everything else is unchanged, so every existing
 * assertion still means exactly what it meant.
 */
async function api(method, p, body, tok, opts = {}) {
  const headers = { ...H, ...(opts.headers || {}) };
  if (opts.council) headers['X-Council-Code'] = opts.council;
  if (opts.council === null) delete headers['X-Council-Code'];
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j, text: t };
}
/** A ticketed GET, exactly as a browser <img> issues it: no Authorization header. */
const ticketed = (p, council = COUNCIL_A) => fetch(BASE + p, { headers: { 'X-Council-Code': council } });

let apiProc = null, tdb = null, tdbB = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  try { if (tdbB) await tdbB.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_B} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
}

/**
 * Walk every value in a response and report which of `needles` appear anywhere
 * in it — key names included, because a leak that arrives as a KEY ("Aaa
 * Quibblesworth": 3) is still a leak.
 *
 * This exists because "assert the three fields somebody remembered are absent"
 * is exactly how the corroborated-photo defect survived: the detail view had
 * been checked, the LIST had not, and the field it leaked through was a
 * thumbnail nobody had thought of. Walking the whole payload does not require
 * anybody to have thought of it.
 */
function findLeaks(payload, needles) {
  const hits = new Set();
  const seen = new Set();
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'string' || typeof v === 'number') {
      const s = String(v).toLowerCase();
      for (const n of needles) if (n.value && s.includes(n.value.toLowerCase())) hits.add(n.label);
      return;
    }
    if (typeof v !== 'object') return;
    if (seen.has(v)) return; seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    for (const [k, x] of Object.entries(v)) { walk(k); walk(x); }
  };
  walk(payload);
  return [...hits];
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP security self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_B} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB_B}`);
  } catch (e) { console.error('Could not create the test databases:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
    // The second council gets the same schema and the same sample data. Identical
    // reference data is deliberate: it means every id that exists in council A
    // has a same-shaped counterpart in council B, so a crossing that "worked"
    // could only have worked by reading the wrong tenant.
    const envB = { ...process.env, DATABASE_URL: testUrlB.toString() };
    execSync('node run.js migrate', { cwd: __dirname, env: envB, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env: envB, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([
    { code: COUNCIL_A, connectionString: testUrl.toString() },
    { code: COUNCIL_B, connectionString: testUrlB.toString() },
  ]);
  fs.mkdirSync(LOG_DIR, { recursive: true });
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: COUNCIL_A, TENANT_REGISTRY: registry,
      // Pinned so the ticket assertions below are testing the signature and not a
      // per-process random that would make every ticket fail for the wrong reason.
      PORTAL_PHOTO_TICKET_SECRET: 'securitytest-ticket-secret',
      COMMUNITY_RSVP_TICKET_SECRET: 'securitytest-rsvp-secret',
      // Section 13 reads the routes out of the router rather than out of a list
      // somebody typed. Nothing serves this file; the server writes it once at
      // startup because this variable names one, and no install sets it.
      LGERP_ROUTE_MANIFEST: MANIFEST_FILE,
      // Section 20 reads the log back looking for resident data. LOG_HTTP=all so
      // every request line is written, not only the failures — a log that only
      // records errors cannot prove what the successful requests wrote down.
      LOG_DIR, LOG_HTTP: 'all', LOG_CONSOLE: 'false',
      // Set so /metrics is REQUIRED to refuse rather than open by default. With
      // it unset the endpoint is public (a documented open item); the point of
      // this suite is to prove the gate works when a council has closed it.
      METRICS_TOKEN: 'securitytest-metrics-token',
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  tdbB = quietPool({ connectionString: testUrlB.toString() });

  try {
    const staffTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!staffTok) { console.error('Could not sign in as the sample administrator.'); await cleanup(admin); process.exit(2); }

    // ---- Two residents. A owns a property with a rates account; B is a stranger
    // who will spend the rest of this suite trying to reach A's records. --------
    const custA = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='securityA@example.com', first_name='Aaa', last_name='Quibblesworth' WHERE id=$1`, [custA.id]);
    const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, custA.id]);
    await tdb.query(`INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ('SECTEST-1',$1,500,true)`, [prop.id]);

    /* Resident A's login is attached to the council's OWN customer record, which
       is the only way that link is ever made now: an officer verifies who somebody
       is and creates their portal account against their record. This used to be
       `POST /register` with A's email address, which silently linked the two - and
       that meant this entire suite, the one whose job is resident isolation,
       depended on the takeover it should have been testing for. The account is
       written here the way the staff path writes it, then signed in through the
       API like any other. */
    await tdb.query(
      `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
       VALUES ($1,'securityA@example.com', crypt('secretA1', gen_salt('bf',10)), true, now())`, [custA.id]);
    const tokA = (await api('POST', '/api/portal/login', { email: 'securityA@example.com', password: 'secretA1' })).body?.token;
    const regB = await api('POST', '/api/portal/register', { email: 'securityB@example.com', password: 'secretB1', firstName: 'Bee', lastName: 'Stranger' });
    const tokB = regB.body?.token; const custBId = regB.body?.account?.customerId;
    ok('Two separate resident accounts can be registered', !!tokA && !!tokB && !!custBId);
    // Every "B attempts X" below goes through here, so a route that starts
    // answering 200 to a stranger cannot hide behind a helper that ignored it.
    const B = async (m, p, b) => (await api(m, p, b, tokB)).status;

    /* ======================================================================
     * REGISTERING CANNOT REACH A RECORD THE COUNCIL ALREADY HOLDS.
     *
     * This is the assertion that was missing, and its absence is why the hole
     * survived: every resident in this suite registers on a FRESH email address,
     * so the branch that linked a new login to an existing customer by email was
     * never once exercised. It did exactly that, with no verification of any kind,
     * and `email_verified` - written false on the row - is read nowhere as an
     * authorisation input.
     *
     * The victim here is the ordinary case rather than a contrived one: a resident
     * whose record the council already holds from the rates roll or the data
     * import, and who has not signed up yet. That is most of them on a fresh
     * install.
     * ==================================================================== */
    const victim = (await tdb.query(
      `INSERT INTO property.customer (customer_number, first_name, last_name, email, is_active)
       VALUES ('SEC-VICTIM','Vera','Ratepayer','victim@example.com',true) RETURNING id`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [prop.id, victim.id]);
    const takeover = await api('POST', '/api/portal/register',
      { email: 'victim@example.com', password: 'tak30v3rPass!' });
    ok('Registering with the email address of somebody the council already holds does NOT hand over their record — '
      + 'an email address is not proof of identity, and there is no verification in the portal that could make it one',
      takeover.status < 300 && !!takeover.body?.account?.customerId
        && takeover.body.account.customerId !== victim.id,
      `linked to ${takeover.body?.account?.customerId === victim.id ? 'THE VICTIM' : 'a new record'}`);
    if (takeover.body?.token) {
      const stolen = await api('GET', '/api/portal/properties', null, takeover.body.token);
      ok('…so that account sees none of their properties, which is the whole of what the attack was for',
        stolen.status < 300 && (stolen.body || []).length === 0,
        `${(stolen.body || []).length} propertie(s) visible`);
    }
    ok('…and the officer is told on the existing record, so a duplicate customer is a task somebody can see '
      + 'rather than a silent link',
      (await tdb.query(
        `SELECT count(*)::int AS n FROM property.communication
          WHERE entity_code='customer' AND record_id=$1 AND subject ILIKE '%registered for the resident app%'`,
        [victim.id])).rows[0].n === 1);

    const pubType = (await tdb.query(
      `SELECT id FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active AND t.location_mode='required'
          AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0
        ORDER BY t.code LIMIT 1`)).rows[0];

    /* A REFERRAL TYPE: one the council does not take online, with another
     * authority named against it, which is what the new /authorities route
     * answers for.
     *
     * MADE here rather than looked up, and that is deliberate. The demo seed
     * maps the fallen power line to the three electricity distributors, so on an
     * ordinary install one exists — but a clean-profile install strips the demo
     * fence and leaves none, and a SURFACE row whose `id` resolver returns
     * undefined is driven against the literal string ":id", gets a 404, and
     * proves nothing while still reporting green. That exact failure is written
     * up on the councillor pack rows further down. So the object this route is
     * walked against is guaranteed by this suite, not inherited from a seed
     * profile. */
    const refAuthority = (await tdb.query(
      `INSERT INTO property.external_authority (code, name, responsibility, phone, after_hours_phone, email, notes)
       VALUES ('SECTEST_AUTH', 'Security Suite Authority', 'Things that are not the council''s.',
               '1300 000 001', '1300 000 002', 'lodgement@sectest.invalid',
               'Internal note that must never reach a resident.')
       ON CONFLICT (code) DO UPDATE SET is_active = true
       RETURNING id`)).rows[0];
    const refType = (await tdb.query(
      `SELECT id FROM property.sr_request_type
        WHERE NOT is_public AND is_active AND COALESCE(kind,'service')='service'
        ORDER BY code LIMIT 1`)).rows[0];
    await tdb.query(
      `INSERT INTO property.sr_type_referral (type_id, authority_id, applies_when, seq)
       VALUES ($1,$2,'always, in this council''s area',1)
       ON CONFLICT (type_id, authority_id) DO NOTHING`, [refType.id, refAuthority.id]);
    await tdb.query(`UPDATE property.sr_request_type SET show_as_referral=true WHERE id=$1`, [refType.id]);
    /* AND ONE THAT IS NOT OPTED IN, because the interesting half of this route
       is what it REFUSES. The non-public catalogue holds a council's
       confidential intake categories — asbestos, illegal building work, a dog
       attack — and a resident must not be able to enumerate them by asking this
       route for an unopted type's authorities. */
    const hiddenType = (await tdb.query(
      `SELECT id, name FROM property.sr_request_type
        WHERE NOT is_public AND is_active AND NOT show_as_referral AND COALESCE(kind,'service')='service'
        ORDER BY code LIMIT 1`)).rows[0];

    // -----------------------------------------------------------------------
    section('1. The request-type catalogue is a RESIDENT projection');
    // This used to be `SrService.listTypes` handed straight back: the responsible
    // and actioning officers' email addresses, the contracted vendor, and the
    // division / section / org unit / workflow each type routes through — a live
    // list of council mailboxes and an org chart, served to anyone who could
    // create an account.
    const types = (await api('GET', '/api/portal/service-request-types', null, tokB)).body || [];
    ok('The resident catalogue is not empty', Array.isArray(types) && types.length > 0);
    const blob = JSON.stringify(types);
    for (const leak of ['responsibleEmail', 'actioningOfficerEmail', '"vendor"', '"division"', '"section"',
      '"orgUnit"', '"actionGroup"', '"workflow"', 'actionByCouncil', 'immediateAction', '"overview"']) {
      ok(`The catalogue does not carry ${leak.replace(/"/g, '')}`, !blob.includes(leak));
    }
    // Asserted as an ALLOW-LIST, not a list of things to avoid: the leak happened
    // because a shared staff query grew a column, and only this shape of check
    // fails when that happens again.
    const ALLOWED = new Set(['id', 'code', 'name', 'publicDescription', 'category', 'categoryId', 'icon',
      'locationMode', 'instructions', 'feeAmount', 'responseMinutes', 'slaMinutes', 'isPublic', 'selectable', 'kind',
      /* The catalogue now carries two kinds of row: types the council takes, and
         types it does not but has named another authority for, so that a
         resident looking for "water main leak" finds it rather than concluding
         the app is no use. `lodgeable` is what the app branches on and `referTo`
         is who to ring. Both are named here rather than left to widen the
         allow-list silently. */
      'lodgeable', 'referTo']);
    const extra = [...new Set(types.flatMap((t) => Object.keys(t)))].filter((k) => !ALLOWED.has(k));
    ok('The catalogue carries ONLY resident-safe fields', extra.length === 0, `unexpected: ${extra.join(', ')}`);
    /* THE TWO KINDS, CHECKED SEPARATELY. This used to assert `isPublic === true`
       of every row, which was the right check while every row was something the
       council takes. A referral row is not public and must not claim to be, so
       the promise splits: a lodgeable row is public and selectable, and a
       referral row says so and names somebody. */
    const lodgeableRows = types.filter((t) => t.lodgeable !== false);
    const referralRows = types.filter((t) => t.lodgeable === false);
    ok('…and still says enough to render the picker',
      lodgeableRows.length > 0 && lodgeableRows.every((t) => !!t.id && !!t.name && t.isPublic === true));
    ok('A referral row never claims to be public or lodgeable, so a client cannot open a form on one',
      referralRows.every((t) => t.isPublic !== true && t.selectable !== true && t.lodgeable === false),
      `${referralRows.length} referral row(s)`);
    ok('…and never appears without an authority to name, which would be the original complaint back again',
      referralRows.every((t) => Array.isArray(t.referTo) && t.referTo.length > 0));

    // -----------------------------------------------------------------------
    section('1b. An authority is an ORGANISATION’s published details, and nothing else');
    /* The register has two columns a resident must not be handed.
     *
     * `notes` is written by officers for officers — "their after-hours number
     * changed in March", "ring Dave first".
     *
     * `email` is the lodgement mailbox an OFFICER refers through. Handing one
     * officer an address is a different act from printing it in an app a hundred
     * thousand residents hold: a mailbox a council uses for correspondence
     * between authorities is monitored on that assumption. A council that wants
     * an address in front of residents puts it in `report_url` as a mailto:,
     * which is a decision somebody made rather than one a shared SELECT made for
     * them.
     *
     * Both are set on the authority this suite created, so these are assertions
     * about data that is really there rather than about an empty column. */
    const authRes = await api('GET', `/api/portal/service-request-types/${refType.id}/authorities`, null, tokB);
    ok('A resident can read who looks after a problem the council does not take',
      authRes.status < 300 && Array.isArray(authRes.body) && authRes.body.length > 0, `status ${authRes.status}`);
    const authBlob = JSON.stringify(authRes.body || []);
    ok('…and it carries no officers’ lodgement mailbox', !/lodgement@sectest\.invalid|"email"/.test(authBlob), authBlob.slice(0, 300));
    ok('…and no internal note', !/Internal note|"notes"/.test(authBlob), authBlob.slice(0, 300));
    const AUTH_ALLOWED = new Set(['id', 'code', 'name', 'responsibility', 'phone', 'afterHoursPhone',
      'website', 'reportUrl', 'appliesWhen']);
    const authExtra = [...new Set((authRes.body || []).flatMap((a) => Object.keys(a)))].filter((k) => !AUTH_ALLOWED.has(k));
    ok('The authority projection is an ALLOW-LIST, so a column added to the register next year cannot reach a resident',
      authExtra.length === 0, `unexpected: ${authExtra.join(', ')}`);
    ok('…and it still says enough to be useful: who they are and a number to ring',
      (authRes.body || []).every((a) => !!a.name && (!!a.phone || !!a.afterHoursPhone || !!a.reportUrl || !!a.website)));
    /* THE REFUSAL, which is the half that matters. The non-public catalogue also
       holds a council's confidential intake categories, and this route must not
       become a way to confirm that this council holds a type with that id. */
    if (hiddenType) {
      const hidden = await api('GET', `/api/portal/service-request-types/${hiddenType.id}/authorities`, null, tokB);
      ok('A type the council has NOT opted in is refused, so the confidential half of the catalogue stays unenumerable',
        hidden.status === 404, `status ${hidden.status} for ${hiddenType.name}`);
    }
    const anonAuth = await api('GET', `/api/portal/service-request-types/${refType.id}/authorities`, null, null);
    ok('…and the route needs a resident session like the rest of the catalogue', anonAuth.status === 401, `status ${anonAuth.status}`);

    // -----------------------------------------------------------------------
    section('2. A resident’s own request carries no internal working');
    const srA = await api('POST', '/api/portal/service-requests', {
      typeId: pubType.id, propertyId: prop.id, description: 'Security suite pothole', locationKind: 'property',
      image: { dataBase64: PNG, contentType: 'image/png', filename: 'a.png' },
    }, tokA);
    const reqA = srA.body?.id;
    ok('Resident A can lodge a request with a photo', srA.status < 300 && !!reqA, `status ${srA.status}`);
    // Put the council's internal working on it, exactly as staff would.
    await tdb.query(
      `UPDATE property.service_request
          SET officer_name='Officer Zephyrina', is_possible_claim=true, is_possible_hazard=true,
              sla_overridden=true, sla_override_reason='Internal: contractor delay, do not disclose'
        WHERE id=$1`, [reqA]);
    for (const [label, get] of [
      ['list', () => api('GET', '/api/portal/service-requests', null, tokA)],
      ['detail', () => api('GET', `/api/portal/service-requests/${reqA}`, null, tokA)],
    ]) {
      const j = JSON.stringify((await get()).body);
      ok(`The ${label} names no officer`, !/officerUserId|"officer"|Zephyrina/.test(j));
      ok(`The ${label} carries no SLA override reason`, !/slaOverrideReason|contractor delay/.test(j));
      ok(`The ${label} carries no internal claim / hazard flag`, !/isPossibleClaim|isPossibleHazard/.test(j));
      ok(`The ${label} names no internal department`, !/"department"/.test(j));
    }
    const ownRow = ((await api('GET', '/api/portal/service-requests', null, tokA)).body || []).find((r) => r.id === reqA);
    ok('…while the resident still gets their own request and its photo', !!ownRow && (!!ownRow.thumb || !!ownRow.photoUrl));

    // -----------------------------------------------------------------------
    section('3. Corroboration does not hand over the other reporter’s content');
    // B is linked to the same property so A's report genuinely surfaces as one of
    // B's nearby matches — corroborating is a legitimate act, and this is about
    // what it must NOT also give them.
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, custBId]);
    const bDup = await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: pubType.id, propertyId: prop.id }, tokB);
    ok('A’s report surfaces to B as a possible duplicate', (bDup.body?.matches || []).some((m) => m.id === reqA));
    ok('…without naming the reporter', !/quibblesworth/i.test(JSON.stringify(bDup.body || {})));
    ok('B can add their report to it', (await api('POST', `/api/portal/service-requests/${reqA}/corroborate`, { typeId: pubType.id, propertyId: prop.id }, tokB)).status < 300);

    const listB = (await api('GET', '/api/portal/service-requests', null, tokB)).body || [];
    const rowB = listB.find((r) => r.id === reqA);
    ok('The corroborated request appears in B’s own list', !!rowB);
    ok('…carrying NO inlined thumbnail of A’s photograph', !rowB?.thumb, String(rowB?.thumb).slice(0, 40));
    ok('…carrying NO signed ticket to A’s photograph', !rowB?.photoUrl, String(rowB?.photoUrl));
    ok('…and not even flagged as having one', rowB?.hasPhoto !== true);
    ok('…and never naming A', !/quibblesworth/i.test(JSON.stringify(listB)));
    ok('B cannot fetch A’s photo bytes through the corroborated request',
      (await api('GET', `/api/portal/service-requests/${reqA}/photo`, null, tokB)).status >= 400);
    // The detail view has always said `canComment: false` / `canRate: false` for a
    // corroborated request. Only the client was reading that.
    ok('B cannot comment on a request they only corroborated',
      (await api('POST', `/api/portal/service-requests/${reqA}/comments`, { body: 'writing on your record' }, tokB)).status >= 400);
    ok('B cannot rate a request they only corroborated',
      (await api('POST', `/api/portal/service-requests/${reqA}/feedback`, { service: 10 }, tokB)).status >= 400);
    const detB = (await api('GET', `/api/portal/service-requests/${reqA}`, null, tokB)).body;
    ok('B’s view of it is de-identified and marked as corroborated',
      detB?.corroborated === true && detB?.photo == null && (detB?.intake || []).length === 0);
    // From here B is a stranger again, so the checks below measure what they should.
    await tdb.query(`DELETE FROM property.property_role WHERE customer_id=$1 AND property_id=$2`, [custBId, prop.id]);

    // -----------------------------------------------------------------------
    section('4. Photo tickets are identity, never authority');
    const ticketPath = (((await api('GET', '/api/portal/service-requests', null, tokA)).body || [])
      .find((r) => r.id === reqA) || {}).photoUrl;
    ok('A’s own request carries a signed, short-lived photo path', !!ticketPath);
    if (ticketPath) {
      const t = ticketPath.split('?t=')[1].split('&')[0];
      // The whole reason tickets exist: a browser <img> cannot send a bearer token.
      ok('The ticket serves A’s own photo with no Authorization header', (await ticketed(ticketPath)).status === 200);
      const other = (await tdb.query(`SELECT id FROM property.service_request WHERE id<>$1 LIMIT 1`, [reqA])).rows[0];
      ok('A ticket for one request cannot fetch another request’s photo',
        (await ticketed(`/api/portal/service-requests/${other.id}/photo?t=${t}`)).status >= 400);
      const flipped = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A');
      ok('A forged signature is refused', (await ticketed(`/api/portal/service-requests/${reqA}/photo?t=${flipped}`)).status >= 400);
      const parts = t.split('.');
      ok('An expired ticket is refused', (await ticketed(`/api/portal/service-requests/${reqA}/photo?t=1000000000.${parts[1]}.${parts[2]}`)).status >= 400);
      // Substituting another customer into a valid ticket breaks the signature,
      // which is what stops a ticket from widening its own scope.
      ok('A ticket cannot be re-pointed at another customer',
        (await ticketed(`/api/portal/service-requests/${reqA}/photo?t=${parts[0]}.${custBId}.${parts[2]}`)).status >= 400);
    }

    // -----------------------------------------------------------------------
    section('5. Uploads are an allow-list of real photo formats');
    const upload = (image) => api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, propertyId: prop.id, description: 'upload probe', locationKind: 'property', image }, tokA);
    ok('An SVG is refused as a service-request photo', (await upload({ dataBase64: SVG, contentType: 'image/svg+xml', filename: 'x.svg' })).status >= 400);
    ok('An HTML file is refused as a service-request photo', (await upload({ dataBase64: HTML, contentType: 'text/html', filename: 'x.html' })).status >= 400);
    ok('A content type dressed up with parameters is still refused',
      (await upload({ dataBase64: SVG, contentType: 'IMAGE/SVG+XML; charset=utf-8', filename: 'x.svg' })).status >= 400);
    ok('An oversized photo is refused',
      (await upload({ dataBase64: Buffer.alloc(9 * 1024 * 1024, 7).toString('base64'), contentType: 'image/png', filename: 'big.png' })).status >= 400);

    // The waste path uploads to the PUBLIC reuse noticeboard, so it matters more.
    const wType = (await tdb.query(`SELECT id FROM property.waste_booking_type WHERE is_active LIMIT 1`)).rows[0];
    const wFields = ((await api('GET', '/api/portal/waste-types', null, tokA)).body || []).find((t) => t.id === wType.id)?.fields || [];
    const wIntake = {}; for (const f of wFields) if (f.isRequired) wIntake[f.fieldKey] = (f.options || [])[0] || 'Front kerb';
    const wb = await api('POST', '/api/portal/waste-bookings', {
      typeId: wType.id, propertyId: prop.id, description: 'Security suite items',
      items: [{ description: 'Sofa', quantity: 1 }], intakeData: wIntake,
    }, tokA);
    const wbId = wb.body?.id;
    ok('Resident A can book a waste collection', wb.status < 300 && !!wbId, `status ${wb.status}`);
    const wPhoto = (b) => api('POST', `/api/portal/waste-bookings/${wbId}/photo`, b, tokA);
    ok('An SVG is refused as a waste booking photo', (await wPhoto({ dataBase64: SVG, contentType: 'image/svg+xml', filename: 'x.svg' })).status >= 400);
    ok('An empty photo is refused as a waste booking photo', (await wPhoto({ dataBase64: '', contentType: 'image/png' })).status >= 400);
    ok('A real PNG is accepted', (await wPhoto({ dataBase64: PNG, contentType: 'image/png', filename: 'ok.png' })).status < 300);
    // Staff share the same store, and the noticeboard serves those bytes back to
    // every signed-in resident, so the staff path has to refuse it too.
    ok('An SVG is refused on the staff waste attachment path as well',
      (await api('POST', `/api/waste/bookings/${wbId}/attachments`,
        { filename: 'x.svg', contentType: 'image/svg+xml', dataBase64: SVG, isPublic: true }, staffTok)).status >= 400);

    const wbDetail = (await api('GET', `/api/portal/waste-bookings/${wbId}`, null, tokA)).body;
    ok('The booking carries its own signed photo path', !!wbDetail?.photoPath);
    if (wbDetail?.photoPath) {
      ok('…which serves the photo with no Authorization header', (await ticketed(wbDetail.photoPath)).status === 200);
      // The two kinds of ticket are domain-separated in what they SIGN, so one can
      // never be presented at the other's route even if the ids ever collided.
      const wt = wbDetail.photoPath.split('?t=')[1];
      ok('A waste ticket is not valid on the service-request photo route',
        (await ticketed(`/api/portal/service-requests/${reqA}/photo?t=${wt}`)).status >= 400);
      ok('A service-request ticket is not valid on the waste photo route',
        (await ticketed(`/api/portal/waste-bookings/${wbId}/photo?t=${ticketPath.split('?t=')[1]}`)).status >= 400);
    }

    // ---- The council's LOGO -------------------------------------------------
    // The same class of defect as the SVG-as-a-photo above, and a worse instance
    // of it: this image is served INLINE, from the API's own origin, to the
    // resident sign-in screen — a page with no session, seen by the public. An
    // SVG there would be a script running for every visitor.
    //
    // So the gate is stricter than the photo paths': it reads the file's MAGIC
    // NUMBER rather than believing a declared content type, because "the client
    // said image/png" is an attacker's sentence about an attacker's file when the
    // bytes are going to be published. Both halves are checked here — that active
    // content is refused whatever it calls itself, and that a real image is
    // accepted whatever the client calls IT.
    const logo = (b) => api('POST', '/api/config/council-brand/logo', b, staffTok);
    ok('An SVG is refused as the council logo even when it is called a .png',
      (await logo({ fileName: 'crest.png', contentType: 'image/png', dataBase64: SVG })).status >= 400);
    ok('An HTML document is refused as the council logo',
      (await logo({ fileName: 'crest.png', contentType: 'image/png', dataBase64: HTML })).status >= 400);
    ok('A real PNG is accepted as the council logo even when the client calls it a PDF',
      (await logo({ fileName: 'crest.pdf', contentType: 'application/pdf', dataBase64: PNG })).status < 300);
    {
      const brandDoc = (await api('GET', '/api/brand')).body;
      ok('…and the stored type is decided from the bytes, not from that claim',
        brandDoc?.logoFile?.contentType === 'image/png', String(brandDoc?.logoFile?.contentType));
      // The version stamp is what lets the bytes be cached hard by a browser
      // while a replacement still reaches every viewer: a new logo is a new URL.
      ok('The logo is published at a version-stamped path', /^\/api\/brand\/logo\?v=\d+(&c=[A-Za-z0-9_-]+)?$/.test(brandDoc?.logoUrl || ''),
        String(brandDoc?.logoUrl));
      const served = await ticketed(brandDoc.logoUrl);
      ok('…served to a caller with no session at all, which is the point of it',
        served.status === 200 && served.headers.get('content-type') === 'image/png');
      ok('…with nosniff and a sandbox policy, so the inline disposition an <img> needs cannot carry anything',
        served.headers.get('x-content-type-options') === 'nosniff'
        && /sandbox/.test(served.headers.get('content-security-policy') || ''));
    }
    ok('A resident cannot set the council brand',
      [401, 403].includes((await api('PATCH', '/api/config/council-brand', { colour: '#111111' }, tokA)).status));
    ok('…nor upload a council logo',
      [401, 403].includes((await api('POST', '/api/config/council-brand/logo', { fileName: 'x.png', dataBase64: PNG }, tokA)).status));

    // -----------------------------------------------------------------------
    section('6. IDOR — resident B against every one of resident A’s records');
    ok('B cannot delete A’s request', await B('DELETE', `/api/portal/service-requests/${reqA}`) >= 400);
    ok('B cannot read A’s waste booking', await B('GET', `/api/portal/waste-bookings/${wbId}`) >= 400);
    ok('B cannot edit A’s waste booking', await B('POST', `/api/portal/waste-bookings/${wbId}/edit`, { description: 'hijack' }) >= 400);
    ok('B cannot cancel A’s waste booking', await B('POST', `/api/portal/waste-bookings/${wbId}/cancel`, {}) >= 400);
    ok('B cannot confirm A’s waste booking', await B('POST', `/api/portal/waste-bookings/${wbId}/confirm`) >= 400);
    ok('B cannot attach a photo to A’s waste booking', await B('POST', `/api/portal/waste-bookings/${wbId}/photo`, { dataBase64: PNG, contentType: 'image/png' }) >= 400);
    ok('B cannot fetch A’s waste booking photo', await B('GET', `/api/portal/waste-bookings/${wbId}/photo`) >= 400);
    // `bookingId` excludes a booking from the day tally, so it has to be theirs.
    ok('B cannot name A’s booking when asking which days are bookable', await B('GET', `/api/portal/waste-bookable-days?bookingId=${wbId}`) >= 400);

    const ven = (await tdb.query(`SELECT id FROM property.venue WHERE is_active AND is_bookable LIMIT 1`)).rows[0];
    let vSlot = null;
    for (let d = 40; d < 60 && !vSlot; d++) {
      const day = new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
      vSlot = ((await api('GET', `/api/portal/venues/${ven.id}/times?date=${day}&duration=120`, null, tokA)).body?.slots || [])[0] || null;
    }
    const vFields = (await api('GET', `/api/portal/venues/${ven.id}`, null, tokA)).body?.fields || [];
    const vIntake = {}; for (const f of vFields) if (f.isRequired) vIntake[f.fieldKey] = (f.options || [])[0] || 'Yes';
    const vb = await api('POST', '/api/portal/venue-bookings',
      { venueId: ven.id, startAt: vSlot?.startAt, endAt: vSlot?.endAt, rateBasis: 'hourly', eventName: 'Security suite', intakeData: vIntake }, tokA);
    const vbId = vb.body?.booked?.[0]?.id;
    ok('Resident A can book a venue', vb.status < 300 && !!vbId, `status ${vb.status}`);
    /* A multi-space booking of A's (BR-21), for the IDOR sweep below: the cart
       row alone is enough, since what is attacked is reading it back. */
    const cartA = custA?.id ? (await tdb.query(`INSERT INTO property.venue_booking_cart (cart_number, customer_id, event_name) VALUES ('VC-SEC-A', $1, 'Security suite cart') RETURNING id`, [custA.id])).rows[0].id : null;
    /* Resident A's event ticket: an order, a ticket and a season pass of A's, so
       every ticket route that names an object is driven at something real. */
    await tdb.query(`UPDATE property.ticketing_settings SET enabled=true WHERE id=1`);
    const tkEventA = (await tdb.query(`INSERT INTO property.ticket_event (event_number, title, starts_at, status, online) VALUES ('TE-SEC-1','Security suite concert', now() + interval '20 days','on_sale',true) RETURNING id`)).rows[0].id;
    const tkSeasonA = (await tdb.query(`INSERT INTO property.ticket_season (name, kind, price, max_events, starts_on, ends_on) VALUES ('Security season','season',10,2,current_date,current_date+60) RETURNING id`)).rows[0].id;
    const tkOrderA = custA?.id ? (await tdb.query(`INSERT INTO property.ticket_order (order_number, event_id, customer_id, buyer_name, channel, status, total, subtotal, hold_expires_at) VALUES ('TO-SEC-A',$1,$2,'Resident A','app','held',20,20, now() + interval '1 hour') RETURNING id`, [tkEventA, custA.id])).rows[0].id : null;
    const tkTicketA = tkOrderA ? (await tdb.query(`INSERT INTO property.ticket (ticket_number, order_id, event_id, type_name, price_paid, holder_name, qr_token, status) VALUES ('TK-SEC-A',$1,$2,'Adult',20,'Resident A','sec-token-aaaaaaaaaaaaaaaaaaaa','valid') RETURNING id`, [tkOrderA, tkEventA])).rows[0].id : null;
    const tkPassA = tkOrderA ? (await tdb.query(`INSERT INTO property.ticket_season_pass (pass_number, season_id, order_id, customer_id, holder_name, status) VALUES ('SP-SEC-A',$1,$2,$3,'Resident A','active') RETURNING id`, [tkSeasonA, tkOrderA, custA.id])).rows[0].id : null;
    /* A complaint of A's (CRM-02), for the IDOR sweep below. */
    const cfA = custA?.id ? (await tdb.query(`INSERT INTO property.complaint (reference_number, kind, subject, customer_id, channel, lodged_by)
                                               VALUES ('CF-SEC-A','complaint','Security suite complaint',$1,'app','customer') RETURNING id`, [custA.id])).rows[0].id : null;
    // Resident A's conversation with the assistant (CRM-15), for the IDOR probe.
    const convA = custA?.id ? (await tdb.query(`INSERT INTO property.assistant_conversation (customer_id) VALUES ($1) RETURNING id`, [custA.id])).rows[0].id : null;
    /* A program registration of A's, for the IDOR sweep below. */
    const progA = (await api('POST', '/api/venue/programs', { name: 'Security holiday program', capacity: 5, sessions: [{ startsAt: new Date(Date.now() + 50 * 86400000).toISOString(), endsAt: new Date(Date.now() + 50 * 86400000 + 3600000).toISOString() }] }, staffTok)).body?.id;
    const partA = (await api('POST', '/api/portal/program-participants', { firstName: 'Sam', lastName: 'Securitykid', dateOfBirth: '2016-03-04' }, tokA)).body?.id;
    const progRegA = (await api('POST', '/api/portal/program-registrations', { programId: progA, participantId: partA }, tokA)).body?.id;
    ok('Resident A can register a child for a program', !!progRegA);
    ok('B cannot register A\'s child', (await api('POST', '/api/portal/program-registrations', { programId: progA, participantId: partA }, tokB)).status >= 400);
    ok('B does not see A\'s participants', !JSON.stringify((await api('GET', '/api/portal/program-participants', null, tokB)).body || []).includes('Securitykid'));
    ok('B cannot read A’s venue booking', await B('GET', `/api/portal/venue-bookings/${vbId}`) >= 400);
    ok('B cannot read A’s venue booking fees', await B('GET', `/api/portal/venue-bookings/${vbId}/fees`) >= 400);
    ok('B cannot pay A’s venue booking', await B('POST', `/api/portal/venue-bookings/${vbId}/pay`, { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '30' }) >= 400);
    ok('B cannot edit A’s venue booking', await B('POST', `/api/portal/venue-bookings/${vbId}/edit`, { eventName: 'hijack' }) >= 400);
    ok('B cannot cancel A’s venue booking', await B('POST', `/api/portal/venue-bookings/${vbId}/cancel`, {}) >= 400);
    ok('B cannot confirm A’s tentative hold', await B('POST', `/api/portal/venue-bookings/${vbId}/confirm-hold`) >= 400);

    const host = (await tdb.query(`SELECT id FROM property.appointment_host WHERE is_active LIMIT 1`)).rows[0];
    let apId = null;
    if (host) {
      // ASK which days this host actually works rather than picking one.
      //
      // This used to hard-code "thirty days from now", which is a coin toss: on
      // any run where that lands on a Saturday or Sunday the host has no
      // availability, no slot comes back, and the whole isolation section below
      // is skipped behind a failure that looks like a permissions bug and is
      // really a calendar. It failed exactly that way on 2026-09-03, when +30
      // was a Saturday — two days in seven, waiting since the day it was
      // written.
      //
      // The same rule as everywhere else in this product: where the client needs
      // to know a server-side rule, it asks. Walk forward until the endpoint
      // OFFERS something, and fail loudly if a fortnight of them offers nothing,
      // because that is a real defect rather than a weekend.
      let slot = null, day = null;
      for (let d = 30; d < 44 && !slot; d++) {
        day = new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
        slot = (((await api('GET', `/api/portal/appointment-hosts/${host.id}/times?date=${day}`, null, tokA)).body?.slots) || []).find((s) => !s.taken);
      }
      ok('The host offers at least one bookable slot in the next fortnight of working days', !!slot);
      if (slot) apId = (await api('POST', '/api/portal/appointments', { hostId: host.id, subject: 'Security suite', startAt: slot.startAt }, tokA)).body?.id;
    }
    ok('Resident A can request an appointment', !!apId);
    if (apId) {
      ok('B cannot cancel A’s appointment', await B('POST', `/api/portal/appointments/${apId}/cancel`, {}) >= 400);
      ok('B cannot download A’s appointment calendar file', await B('GET', `/api/portal/appointments/${apId}/ics`) >= 400);
    }

    const asmt = (await tdb.query(`SELECT id FROM property.rate_assessment WHERE assessment_number='SECTEST-1'`)).rows[0];
    ok('B cannot read A’s rates ledger', await B('GET', `/api/portal/assessments/${asmt.id}/ledger`) >= 400);
    /* A's rates notice, with the PDF the supplier sent back (M06 WP01.27). */
    const asmtNotice = (await tdb.query(
      `INSERT INTO property.rate_notice (assessment_id, notice_number, notice_type, amount) VALUES ($1, 'SECTEST-N1', 'annual', 100) RETURNING id`, [asmt.id])).rows[0].id;
    ok('B cannot list A’s rates notices', await B('GET', `/api/portal/assessments/${asmt.id}/notices`) >= 400);
    ok('B cannot open A’s rates notice', await B('GET', `/api/portal/rate-notices/${asmtNotice}/document`) >= 400);
    ok('B cannot pay A’s rates', await B('POST', '/api/portal/rates-payments', { assessmentId: asmt.id, amount: 10, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '30' }) >= 400);
    ok('B cannot lodge a hardship application against A’s assessment', await B('POST', '/api/portal/hardship', { assessmentId: asmt.id, reason: 'x', declarationSigned: true }) >= 400);
    ok('B sees none of A’s rates receipts', ((await api('GET', '/api/portal/rates-receipts', null, tokB)).body || []).length === 0);

    const dd = await api('POST', '/api/portal/direct-debits',
      { assessmentId: asmt.id, bankName: 'Bank', accountHolder: 'A', bsb: '062000', accountNumber: '12345678', frequency: 'monthly', amount: 50 }, tokA);
    ok('Resident A can set up a direct debit', dd.status < 300 && !!dd.body?.id, `status ${dd.status}`);
    ok('…and its stored account number is masked, never whole',
      !/12345678/.test(JSON.stringify(dd.body || {})) &&
      (await tdb.query(`SELECT count(*)::int n FROM property.customer_direct_debit WHERE account_masked LIKE '%12345678%'`)).rows[0].n === 0);
    if (dd.body?.id) ok('B cannot cancel A’s direct debit', await B('DELETE', `/api/portal/direct-debits/${dd.body.id}`) >= 400);

    const catRow = (await tdb.query(`SELECT id FROM property.notification_category WHERE is_active LIMIT 1`)).rows[0];
    const msg = (await tdb.query(
      `INSERT INTO property.notification_message (category_id, title, body, status, audience, customer_id)
       VALUES ($1,'Security suite','A private notice','sent','customer',$2) RETURNING id`, [catRow.id, custA.id])).rows[0];
    const delivId = (await tdb.query(
      `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status)
       VALUES ($1,$2,'inapp','delivered') RETURNING id`, [msg.id, custA.id])).rows[0].id;
    ok('B cannot mark A’s notification read', await B('POST', `/api/portal/notifications/${delivId}/read`) >= 400);
    ok('B cannot dismiss A’s notification', await B('DELETE', `/api/portal/notifications/${delivId}`) >= 400);
    ok('B’s inbox does not contain A’s notification',
      !(((await api('GET', '/api/portal/notifications', null, tokB)).body?.items) || []).some((i) => i.id === delivId));
    ok('…and A’s notification is still unread, so B changed nothing',
      (await tdb.query(`SELECT read_at, dismissed_at FROM property.notification_delivery WHERE id=$1`, [delivId])).rows[0].read_at === null);

    const nb = (await tdb.query(`SELECT id FROM property.waste_noticeboard WHERE status='active' LIMIT 1`)).rows[0];
    if (nb) ok('B cannot withdraw a reuse listing that is not theirs', await B('POST', `/api/portal/waste-noticeboard/${nb.id}/withdraw`) >= 400);
    else ok('No active reuse listing to test withdrawal against (skipped)', true);

    // -----------------------------------------------------------------------
    section('7. The resident venue edit takes only a hirer’s own fields');
    // The whole body used to be spread into the STAFF save, so a resident renaming
    // their event could also grant themselves a 100% concession, zero the hire
    // fee, write the council's own discount reason and hire conditions, or move
    // the booking onto another resident — whose debtor account the reissued
    // invoice would then be raised against.
    const before = (await tdb.query(
      `SELECT customer_id, concession_pct, fee_override, discount_reason, conditions, hire_fee, status
         FROM property.venue_booking WHERE id=$1`, [vbId])).rows[0];
    const attempt = await api('POST', `/api/portal/venue-bookings/${vbId}/edit`, {
      eventName: 'Renamed by the hirer',
      concessionPct: 100, hireFeeOverride: 0,
      discountReason: 'Because I said so', conditions: 'No conditions apply',
      customerId: custBId, status: 'completed', bondStatus: 'refunded',
    }, tokA);
    const after = (await tdb.query(
      `SELECT customer_id, concession_pct, fee_override, discount_reason, conditions, hire_fee, status, event_name
         FROM property.venue_booking WHERE id=$1`, [vbId])).rows[0];
    ok('The legitimate part of the edit still applies', attempt.status < 300 && after.event_name === 'Renamed by the hirer', `status ${attempt.status}`);
    ok('A resident cannot grant themselves a concession', after.concession_pct == null);
    ok('A resident cannot override the hire fee', after.fee_override == null);
    ok('…so the price is exactly what the council charged', Math.abs(Number(after.hire_fee) - Number(before.hire_fee)) < 0.005, `${before.hire_fee} → ${after.hire_fee}`);
    ok('A resident cannot write the council’s discount reason', (after.discount_reason || null) === (before.discount_reason || null));
    ok('A resident cannot write the council’s hire conditions', (after.conditions || null) === (before.conditions || null));
    ok('A resident cannot move the booking onto another customer', after.customer_id === before.customer_id);
    ok('A resident cannot force the booking status', after.status !== 'completed');
    const vDetail = (await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokA)).body || {};
    const vKeys = Object.keys(vDetail);
    ok('The booking detail carries no audit columns (who created / approved it)',
      !vKeys.some((k) => /^(created_by|createdBy|approved_by|approvedBy)$/.test(k)));
    ok('…no general-ledger journal ids', !vKeys.some((k) => /journal/i.test(k)));
    ok('…and none of the council’s internal pricing decisions',
      !vKeys.some((k) => /^(fee_override|feeOverride|concession_pct|concessionPct|discount_reason|discountReason)$/.test(k)));
    ok('…while the money the hirer actually owes still comes back', vDetail?.finance?.outstanding != null);

    // -----------------------------------------------------------------------
    section('8. The two authentication realms never cross');
    ok('An unauthenticated portal request is refused', (await api('GET', '/api/portal/account')).status === 401);
    ok('A staff session token does not unlock the portal', (await api('GET', '/api/portal/account', null, staffTok)).status === 401);
    ok('A resident token does not unlock a staff route', (await api('GET', '/api/sr/requests', null, tokA)).status === 401);
    ok('A resident token cannot read the staff request-type catalogue', (await api('GET', '/api/sr/types', null, tokA)).status === 401);
    ok('A resident token cannot open a customer 360 view', (await api('GET', `/api/customers/${custA.id}`, null, tokA)).status === 401);
    ok('A resident token cannot read the staff notification console', (await api('GET', '/api/notifications/messages', null, tokA)).status === 401);
    // A forged customerId in the body is ignored — the server forces the signer.
    const forged = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, propertyId: null, location: 'Test Street', locationKind: 'street', description: 'forged owner', customerId: custA.id }, tokB);
    ok('A forged customerId in a lodgement body is ignored',
      forged.status < 300 &&
      (await tdb.query(`SELECT customer_id FROM property.service_request WHERE id=$1`, [forged.body?.id])).rows[0].customer_id === custBId);

    // -----------------------------------------------------------------------
    section('9. Rate limits where money and megabytes are at stake');
    // Both of these were unlimited: one reaches a card gateway, the other decodes
    // a multi-megabyte image into memory and writes it to the database.
    let cardLimited = false;
    for (let i = 0; i < 30 && !cardLimited; i++) {
      cardLimited = (await api('POST', `/api/portal/venue-bookings/${vbId}/pay`,
        { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '30' }, tokA)).status === 429;
    }
    ok('The venue card-payment endpoint is rate limited', cardLimited);
    let uploadLimited = false;
    for (let i = 0; i < 40 && !uploadLimited; i++) {
      uploadLimited = (await api('POST', `/api/portal/waste-bookings/${wbId}/photo`, { dataBase64: PNG, contentType: 'image/png' }, tokA)).status === 429;
    }
    ok('The photo upload endpoint is rate limited', uploadLimited);

    // -----------------------------------------------------------------------
    section('10. A published low-code list is not a way around a permission');
    // The low-code query runtime had no permission gate at all. Because a
    // published query is a SELECT over almost any business table, that made it
    // a general-purpose bypass: the account below — a real staff login whose
    // role holds NOTHING — was refused by the customer search and served the
    // whole customer register, names, emails and mobile numbers included, by
    // /api/meta/runtime/queries/<key>. This section signs in as exactly that
    // account and tries it.
    const roleNothing = await api('POST', '/api/roles', { name: 'Security Suite Nobody', permissions: [] }, staffTok);
    const nobodyRoleId = roleNothing.body?.id;
    ok('An administrator can create a role that holds no permissions', roleNothing.status < 300 && !!nobodyRoleId);
    await api('POST', '/api/users', { username: 'nobody.sec', password: 'nobody123', displayName: 'Noel Body', roleId: nobodyRoleId }, staffTok);
    // A new account is created "must change password", which is now enforced —
    // section 11 proves that. Clear it here so this section is testing the
    // low-code gate and not the password rule.
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='nobody.sec'`);
    const tokNobody = (await api('POST', '/api/auth/login', { username: 'nobody.sec', password: 'nobody123' })).body?.token;
    ok('That account can sign in', !!tokNobody);
    ok('…and is refused by the customer search, as it should be',
      (await api('GET', '/api/customers/search/find?q=a', null, tokNobody)).status === 403);

    // Publish a query over the customer register, exactly as a low-code
    // administrator legitimately would.
    const QKEY = 'sec_customer_list';
    await api('POST', '/api/meta/queries', {
      key: QKEY, name: 'Everyone', definition: { source: 'customers', columns: ['name', 'email', 'mobile'] },
    }, staffTok);
    const pub = await api('POST', `/api/meta/queries/${QKEY}/publish`, {}, staffTok);
    ok('A query over the customer register can be published by an administrator', pub.status < 300, `status ${pub.status}`);
    const asAdmin = await api('GET', `/api/meta/runtime/queries/${QKEY}`, null, staffTok);
    ok('…and the administrator can run it', asAdmin.status === 200 && Array.isArray(asAdmin.body?.rows));

    const nobodyRun = await api('GET', `/api/meta/runtime/queries/${QKEY}`, null, tokNobody);
    ok('A permission-less account CANNOT run it', nobodyRun.status === 403, `status ${nobodyRun.status}`);
    ok('…and no customer name leaks in the refusal', !/quibblesworth/i.test(JSON.stringify(nobodyRun.body || {})));
    ok('A permission-less account cannot even list the published queries',
      (await api('GET', '/api/meta/runtime/queries', null, tokNobody)).status === 403);
    ok('…nor list the published low-code screens',
      (await api('GET', '/api/meta/runtime/screens', null, tokNobody)).status === 403);
    ok('…nor submit one (that route WRITES a record)',
      (await api('POST', '/api/meta/runtime/screens/anything/submit', { a: 1 }, tokNobody)).status === 403);

    // The gate is in two parts, and this is the half that matters most: being
    // allowed to use the runtime is NOT the same as being allowed to read the
    // customer register through it.
    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['lowcode.run'] }, staffTok);
    const runOnly = await api('GET', `/api/meta/runtime/queries/${QKEY}`, null, tokNobody);
    ok('With lowcode.run but no customers.view the query is STILL refused', runOnly.status === 403, `status ${runOnly.status}`);
    ok('…and the published list hides the query it may not run',
      ((await api('GET', '/api/meta/runtime/queries', null, tokNobody)).body || []).every((q) => q.key !== QKEY));
    /* ---- AND THE MENU, WHICH NAMED IT ------------------------------------
       GET /api/meta/runtime/nav is the application shell's own request, made on
       every page load, and it needed only a session. It listed every active menu
       item, and a nav item of type 'query' carries the KEY of a published list —
       so the sidebar of an officer who may not read the customer register could
       carry "Everyone", and answer 403 on the click. That is the same menu-shaped
       hint the published-list route above was written to avoid: a label is not a
       row, but the person who typed the label was describing the data, and
       "Tendered Prices By Panel Score" or "Staff On Performance Plans" tells a
       reader what a council keeps and where.
       Driven here on the same account, the same role and the same query as the
       three assertions above, so the menu and the run cannot be seen to disagree.
       An item is placed on the menu as the administrator, which is the only way
       one ever gets there. */
    const navItems = (r) => (r.body || []).flatMap((sec) => sec.items || []);
    const navPut = await api('POST', '/api/meta/nav',
      { section: 'Security Suite', label: 'Everyone (list)', targetType: 'query', targetKey: QKEY, sortOrder: 5 }, staffTok);
    ok('An administrator can put that published list on the menu', navPut.status < 300 && !!navPut.body?.id);
    ok('…and the administrator, who may run it, sees it there',
      navItems(await api('GET', '/api/meta/runtime/nav', null, staffTok)).some((i) => i.targetKey === QKEY));
    ok('…while the menu does NOT name it to somebody who would be refused the run',
      navItems(await api('GET', '/api/meta/runtime/nav', null, tokNobody)).every((i) => i.targetKey !== QKEY));
    ok('…and the label itself is nowhere in that response, not merely the key',
      !/Everyone \(list\)/.test(JSON.stringify((await api('GET', '/api/meta/runtime/nav', null, tokNobody)).body || [])));
    // The screens runtime needs only the baseline — a screen submission can only
    // ever write to meta.screen_submission, so it carries no second permission.
    ok('…while the low-code SCREENS runtime opens with the baseline alone',
      (await api('GET', '/api/meta/runtime/screens', null, tokNobody)).status === 200);

    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['lowcode.run', 'customers.view'] }, staffTok);
    const allowed = await api('GET', `/api/meta/runtime/queries/${QKEY}`, null, tokNobody);
    ok('Given customers.view as well, the same person CAN run it', allowed.status === 200, `status ${allowed.status}`);
    ok('…and the list offers it again',
      ((await api('GET', '/api/meta/runtime/queries', null, tokNobody)).body || []).some((q) => q.key === QKEY));
    ok('…and so does the menu, so the filter grants exactly what the run grants',
      navItems(await api('GET', '/api/meta/runtime/nav', null, staffTok)).some((i) => i.targetKey === QKEY)
      && navItems(await api('GET', '/api/meta/runtime/nav', null, tokNobody)).some((i) => i.targetKey === QKEY));
    /* A menu item pointing at a list that is not published is KEPT, deliberately.
       There is no source to judge and no data to read — the run answers 404 for
       everybody, including an administrator — so dropping it would hide a broken
       menu entry from the only people who can repair it while protecting nothing.
       Asserted rather than commented, because "fail closed" is the right instinct
       here and would make this the wrong behaviour by accident. */
    const navGhost = await api('POST', '/api/meta/nav',
      { section: 'Security Suite', label: 'A list that was deleted', targetType: 'query', targetKey: 'sec_no_such_query', sortOrder: 6 }, staffTok);
    ok('A menu item whose list is not published is kept rather than hidden, because nothing about it is a disclosure',
      navItems(await api('GET', '/api/meta/runtime/nav', null, tokNobody)).some((i) => i.targetKey === 'sec_no_such_query'),
      `nav POST ${navGhost.status}`);
    /* And the OTHER half of the gate, on the menu: without lowcode.run neither a
       form nor a list can be opened at all, so naming either is naming something
       that refuses. */
    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['customers.view'] }, staffTok);
    const navNoRun = navItems(await api('GET', '/api/meta/runtime/nav', null, tokNobody));
    ok('Without lowcode.run the menu names no form and no list, because the runtime refuses both',
      navNoRun.every((i) => i.targetType !== 'query' && i.targetType !== 'screen'),
      navNoRun.map((i) => `${i.targetType}:${i.targetKey}`).join(','));
    await api('DELETE', `/api/meta/nav/${navPut.body?.id}`, null, staffTok);
    await api('DELETE', `/api/meta/nav/${navGhost.body?.id}`, null, staffTok);
    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['lowcode.run', 'customers.view'] }, staffTok);


    /* ---- AND THE BUILDER, WHICH RUNS A QUERY WITHOUT PUBLISHING IT ---------
       The gate above is on the RUNTIME. The builder has a preview route,
       POST /api/meta/queries/preview, which executes an arbitrary definition
       against an auto-discovered table — and LowcodeQueryService.runDefinition
       does not apply dataPermissionForSource at all. So the whole of the two-part
       gate above can be sidestepped by never publishing the query.

       It is asserted here on the CLOSED SESSION papers rather than on the
       customer register, because that is where it costs a council the most: a
       confidential-only report section is the schedule of tendered rates and the
       solicitor's advice, and property.gov_report_section is an ordinary
       discovered table. Reading it needs governance.confidential everywhere else
       in the product (see db/governancetest.js §10 and §15). */
    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['lowcode.edit'] }, staffTok);
    const govNoAccess = await api('GET', '/api/governance/reports', null, tokNobody);
    ok('An account with the low-code builder permission and nothing else is refused the governance module outright',
      govNoAccess.status === 403, `status ${govNoAccess.status}`);
    const peek = async (def) => api('POST', '/api/meta/queries/preview', { definition: def }, tokNobody);
    const secSections = await peek({ source: 'table:gov_report_section', columns: ['heading', 'body', 'is_confidential_only'],
      filters: [{ field: 'is_confidential_only', op: 'eq', value: true }], limit: 50 });
    const secBodies = JSON.stringify(secSections.body || {});
    ok('…and cannot preview a low-code query over the CONFIDENTIAL-ONLY sections of a report',
      secSections.status === 403 || !/not for publication|Privileged|tendered/i.test(secBodies),
      `status ${secSections.status}, ${(secSections.body?.rows || []).length} rows returned`);
    const secItems = await peek({ source: 'table:agenda_item', columns: ['item_no', 'title', 'confidential_reason'],
      filters: [{ field: 'is_confidential', op: 'eq', value: true }], limit: 50 });
    ok('…nor over the confidential agenda items, whose titles name the tender and the litigation',
      secItems.status === 403 || (secItems.body?.rows || []).length === 0,
      `status ${secItems.status}, titles: ${JSON.stringify((secItems.body?.rows || []).map((r) => r.title)).slice(0, 180)}`);
    const secRes = await peek({ source: 'table:gov_resolution', columns: ['resolution_no', 'body', 'is_confidential'],
      filters: [{ field: 'is_confidential', op: 'eq', value: true }], limit: 50 });
    ok('…nor over the confidential resolutions, which the public decision register exists to keep them out of',
      secRes.status === 403 || (secRes.body?.rows || []).length === 0,
      `status ${secRes.status}, ${(secRes.body?.rows || []).length} rows`);
    /* The committee membership register is the entitlement to the closed session
       (migration 0269), and it arrived in the discovered catalogue without
       anybody deciding that it should. */
    await api('POST', '/api/roles', { id: nobodyRoleId, name: 'Security Suite Nobody', permissions: ['lowcode.edit', 'lowcode.view'] }, staffTok);
    const secCat = await api('GET', '/api/meta/queries/_catalogue', null, tokNobody);
    const secCodes = ((secCat.body || {}).sources || []).map((s) => s.code);
    ok('The low-code source catalogue does not offer the committee entitlement register to somebody who may not read a closed session',
      secCat.status === 403 || !(secCodes.includes('table:committee_member') && secCodes.includes('table:committee')),
      `catalogue status ${secCat.status}; committee_member offered: ${secCodes.includes('table:committee_member')}`);

    // -----------------------------------------------------------------------
    section('11. A forced password change is enforced by the SERVER');
    // The default administrator ships with a documented password and
    // must_change_password = true, and nothing on the server ever read the
    // flag: the only thing enforcing it was the web app choosing to draw a
    // form, so one curl produced a fully-privileged token.
    await api('POST', '/api/users', { username: 'freshie.sec', password: 'freshie123', displayName: 'Fresh Start', roleId: nobodyRoleId }, staffTok);
    const freshLogin = await api('POST', '/api/auth/login', { username: 'freshie.sec', password: 'freshie123' });
    const tokFresh = freshLogin.body?.token;
    ok('A newly created account can sign in and is told it must change its password',
      !!tokFresh && freshLogin.body?.user?.mustChange === true);
    ok('…but its token opens NOTHING while the change is outstanding',
      (await api('GET', '/api/config', null, tokFresh)).status === 403);
    ok('…not even a route its role would otherwise allow',
      (await api('GET', '/api/meta/runtime/screens', null, tokFresh)).status === 403);
    ok('…while it can still see who it is signed in as', (await api('GET', '/api/auth/me', null, tokFresh)).status === 200);
    const changed = await api('POST', '/api/auth/change-password', { oldPassword: 'freshie123', newPassword: 'chosen456' }, tokFresh);
    ok('…and it can change the password, which is the whole point', changed.status < 300, `status ${changed.status}`);
    ok('Once changed, the same token works normally', (await api('GET', '/api/config', null, tokFresh)).status === 200);

    // -----------------------------------------------------------------------
    section('12. Mail credentials are never handed to the browser');
    // getConfig returned the whole settings->'email' blob to the settings
    // screen, SMTP password and Microsoft Graph client secret included. The web
    // app rendered them into password inputs, which hides them from the person
    // at the desk and from nobody else — they were in the network tab of every
    // staff member holding the `customers` permission.
    await api('PATCH', '/api/email/settings', {
      provider: 'smtp', host: 'smtp.example.test', port: 587, user: 'mail@example.test',
      pass: 'sup3r-secret-mailbox-password', clientSecret: 'entra-app-client-secret-xyz',
      fromEmail: 'noreply@example.test', fromName: 'Demo Council',
    }, staffTok);
    const mail = await api('GET', '/api/email/settings', null, staffTok);
    const mailBlob = JSON.stringify(mail.body || {});
    ok('The email settings load', mail.status === 200);
    ok('The SMTP password is not in the response', !mailBlob.includes('sup3r-secret-mailbox-password'));
    ok('The Graph client secret is not in the response', !mailBlob.includes('entra-app-client-secret-xyz'));
    ok('No `pass` or `clientSecret` field is returned at all',
      !('pass' in (mail.body || {})) && !('clientSecret' in (mail.body || {})));
    ok('…but the screen is told a password and a secret ARE stored',
      mail.body?.hasPassword === true && mail.body?.hasClientSecret === true);
    ok('…and everything that is not a secret still comes back',
      mail.body?.host === 'smtp.example.test' && mail.body?.user === 'mail@example.test');
    // Because the screen can no longer read the secrets back, it cannot post
    // them back either — so a blank must mean "leave it alone", or editing the
    // host would silently wipe the mailbox password.
    // These used to compare against the literal secrets, which quietly asserted
    // that they sit in the column in CLEAR TEXT — the test encoded the defect.
    // They are now sealed at rest, so "unchanged" has to be measured against
    // whatever was stored a moment ago rather than against the plaintext.
    const mailBefore = (await tdb.query(`SELECT settings#>>'{email,pass}' AS pass, settings#>>'{email,clientSecret}' AS cs FROM platform.council`)).rows[0];
    await api('PATCH', '/api/email/settings', { host: 'smtp2.example.test', pass: '', clientSecret: '' }, staffTok);
    const stored = (await tdb.query(`SELECT settings#>>'{email,pass}' AS pass, settings#>>'{email,clientSecret}' AS cs, settings#>>'{email,host}' AS host FROM platform.council`)).rows[0];
    ok('Saving the form with the password box empty changes the host…', stored.host === 'smtp2.example.test');
    ok('…and leaves the stored SMTP password exactly as it was', stored.pass === mailBefore.pass);
    ok('…and the stored Graph client secret too', stored.cs === mailBefore.cs);
    // And the thing the old assertions were accidentally guaranteeing the
    // opposite of: a database dump must not hand over the mailbox password.
    ok('…and neither is in clear text — both are encrypted at rest',
      String(stored.pass).startsWith('lgs1.') && !String(stored.pass).includes('sup3r-secret-mailbox-password'),
      String(stored.pass).slice(0, 24));
    // There still has to be a way to actually remove one.
    await api('POST', '/api/email/settings/clear-secret', { clearPassword: true }, staffTok);
    const cleared = (await tdb.query(`SELECT settings#>>'{email,pass}' AS pass FROM platform.council`)).rows[0];
    ok('A secret can still be deliberately cleared', !cleared.pass);

    // =======================================================================
    //  THE WIDER FIXTURE
    //
    //  Everything from here on needs more than two residents and one council.
    //  Section 6 proves resident B cannot open resident A's records; the rest of
    //  this file has to prove three further things that two residents in one
    //  council cannot express:
    //
    //    * that a resident with NOTHING of their own is not told what A has
    //      (resident C — every list, count and search is walked as C, who has no
    //      property, no request and no history, so anything of A's that appears
    //      in one of C's responses arrived there by leaking);
    //    * that a resident of one council cannot reach another council's data
    //      (resident D, in a second council with its own database);
    //    * that the sweeps which drive every route in the application do not
    //      damage the residents the earlier sections are still asserting about
    //      (resident E is the throwaway session those sweeps use, because one of
    //      the routes they will drive is "log out" and another is "change my
    //      password").
    // =======================================================================
    // Named here so the coverage table can drive the route that cancels it.
    const ddId = dd.body?.id || null;

    const regC = await api('POST', '/api/portal/register', { email: 'securityC@example.com', password: 'secretC1', firstName: 'Cee', lastName: 'Onlooker' });
    const tokC = regC.body?.token; const custCId = regC.body?.account?.customerId;
    const regE = await api('POST', '/api/portal/register', { email: 'securityE@example.com', password: 'secretE1', firstName: 'Eee', lastName: 'Sweeper' });
    const tokE = regE.body?.token;
    const regD = await api('POST', '/api/portal/register', { email: 'securityD@example.com', password: 'secretD1', firstName: 'Dee', lastName: 'Otherplace' }, null, { council: COUNCIL_B });
    const tokD = regD.body?.token; const custDId = regD.body?.account?.customerId;
    ok('A third resident, a throwaway session and a resident of a SECOND council all register',
      !!tokC && !!tokE && !!tokD && !!custCId && !!custDId, `C=${regC.status} E=${regE.status} D=${regD.status}`);

    // The strings that identify resident A. Nothing a different resident is
    // handed may contain any of them — that is the whole of the owner's rule,
    // written as data so it can be applied to a response nobody has read.
    const custARow = (await tdb.query(`SELECT full_name, email::text AS email, mobile, customer_number FROM property.customer WHERE id=$1`, [custA.id])).rows[0];
    await tdb.query(`UPDATE property.customer SET mobile='0400111222' WHERE id=$1`, [custA.id]);
    const propRow = (await tdb.query(`SELECT formatted_address FROM property.property WHERE id=$1`, [prop.id])).rows[0];
    const PRIVATE = {
      permit: 'A private permit: scaffolding over the footpath at Quibblesworth’s house',
      hardship: 'A private hardship reason: Quibblesworth lost their job',
      claim: 'A private property claim note from Quibblesworth',
      comment: 'A private consultation comment by Quibblesworth',
      feedback: 'A private piece of app feedback from Quibblesworth',
      councillor: 'A private councillor request from Quibblesworth',
      notice: 'A private notification body for Quibblesworth',
    };
    // Two lists, because they are not the same rule. IDENTITY must never appear
    // anywhere at all. ADDRESS is legitimately published in a few places by
    // design (the reuse noticeboard says where the kerb is), so it is asserted
    // where it applies rather than everywhere.
    const IDENTITY = [
      { label: 'A’s surname', value: 'Quibblesworth' },
      { label: 'A’s email address', value: 'securityA@example.com' },
      { label: 'A’s mobile number', value: '0400111222' },
      { label: 'A’s customer id', value: custA.id },
      { label: 'A’s customer number', value: custARow?.customer_number },
    ].filter((n) => !!n.value);
    const A_ADDRESS = [{ label: 'A’s street address', value: propRow?.formatted_address }].filter((n) => !!n.value);
    const A_CONTENT = [
      { label: 'A’s survey comment (build 44)', value: 'Secret survey comment from A' },
      { label: 'A’s document to sign (build 45)', value: 'Secret hire agreement for A' },
      { label: 'A’s form saved for later (build 45)', value: 'Secret draft answer from A' },
      { label: 'A’s survey invitation address (build 44)', value: 'secret.a.survey@example.test' },
      { label: 'A’s service-request description', value: 'Security suite pothole' },
      { label: 'A’s permit description', value: 'scaffolding over the footpath' },
      { label: 'A’s hardship reason', value: 'lost their job' },
      { label: 'A’s councillor request', value: 'A private councillor request' },
      { label: 'A’s notification body', value: 'A private notification body' },
    ];

    // ---- A full spread of records for resident A ---------------------------
    // Some of these are written through the API because the write path is part
    // of what is being tested; the rest are written straight to the database,
    // because for an isolation test all that matters is that the row exists and
    // belongs to A.
    const permitType = (await tdb.query(`SELECT id FROM property.permit_type LIMIT 1`)).rows[0];
    const permitA = permitType ? (await tdb.query(
      `INSERT INTO property.permit (permit_number, permit_type_id, applicant_customer_id, status, description, location, lodged_date)
       VALUES ('SECPERM-1',$1,$2,'issued',$3,$4,current_date) RETURNING id`,
      [permitType.id, custA.id, PRIVATE.permit, propRow?.formatted_address || 'Somewhere'])).rows[0].id : null;

    /* ---- A PENALTY NOTICE OF A'S ------------------------------------------
     * Driven at a real notice of A's for the reason the parking block below
     * gives: a route pointed at an id that does not exist answers 404, the
     * sweep reads the refusal as a pass, and nothing was tested.
     *
     * It is SERVED and carries a charge, because the payment route refuses a
     * draft and refuses a notice with nothing owing BEFORE it gets as far as
     * asking whose it is — so against either of those a stranger's attempt
     * would be refused for the wrong reason and the isolation check would pass
     * without ever having been made. */
    const offenceRow = (await tdb.query(
      `SELECT id FROM property.offence WHERE is_active ORDER BY seq LIMIT 1`)).rows[0];
    const infringementA = offenceRow ? (await tdb.query(
      `INSERT INTO property.infringement
         (notice_number, offence_id, status, offence_at, location_text, plate, plate_norm,
          customer_id, recipient_name, recipient_address, amount, issued_at, served_at,
          service_method, due_date, notes)
       VALUES ('SECPN-1',$1,'served', now() - interval '3 days',$2,'SEC111','SEC111',
               $3,$4,$5,120, now(), now(), 'post', current_date + 25, $6)
       RETURNING id`,
      [offenceRow.id, PRIVATE.permit, custA.id, 'Resident A',
       propRow?.formatted_address || 'Somewhere', PRIVATE.permit])).rows[0].id : null;
    if (infringementA) {
      const fyRow = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const feeRow = (await tdb.query(
        `SELECT id FROM property.fee WHERE module_code='infringements' AND is_active ORDER BY fee_code LIMIT 1`)).rows[0];
      if (fyRow && feeRow) {
        const ch = (await tdb.query(
          `INSERT INTO property.fee_charge
             (charge_number, fee_id, financial_year_id, customer_id, module_code, source_record_id,
              regarding, quantity, unit_amount, amount, gst_amount, amount_paid, balance, status, charged_date)
           VALUES ('SECFC-PN1',$1,$2,$3,'infringements',$4,'SECPN-1',1,120,120,0,0,120,'outstanding',current_date)
           RETURNING id`, [feeRow.id, fyRow.id, custA.id, infringementA])).rows[0].id;
        await tdb.query(`UPDATE property.infringement SET fee_charge_id=$2 WHERE id=$1`, [infringementA, ch]);
      }
    }

    /* ---- AN ANIMAL OF A'S, WITH A REGISTRATION THAT IS NOT PAID ------------
     * Same reasoning as the penalty notice above. The registration carries an
     * OUTSTANDING charge because the payment route refuses an animal with
     * nothing owing before it asks whose animal it is, so against a paid-up one
     * a stranger's attempt would be refused for the wrong reason and the
     * isolation check would pass without ever having been made.
     *
     * The microchip number is on it deliberately: it is the one field on this
     * record that identifies the animal outside the council, and a sweep that
     * drove a record with no identifying details on it would not notice a route
     * that handed a neighbour's chip number to a stranger. */
    const animalA = (await tdb.query(
      `INSERT INTO property.animal
         (animal_number, species, name, breed, colour, microchip_number, customer_id, property_id, is_desexed)
       VALUES ('SECCA-1','dog','Scout','Kelpie','Black and tan','956000000SEC01',$1,$2,true)
       RETURNING id`, [custA.id, propRow?.id || null])).rows[0].id;
    {
      const fyRow = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const feeRow = (await tdb.query(
        `SELECT id FROM property.fee WHERE module_code='animals' AND is_active ORDER BY fee_code LIMIT 1`)).rows[0];
      let chId = null;
      if (fyRow && feeRow) {
        chId = (await tdb.query(
          `INSERT INTO property.fee_charge
             (charge_number, fee_id, financial_year_id, customer_id, module_code, source_record_id,
              regarding, quantity, unit_amount, amount, gst_amount, amount_paid, balance, status, charged_date)
           VALUES ('SECFC-CA1',$1,$2,$3,'animals',$4,'SECCA-1',1,75,75,0,0,75,'outstanding',current_date)
           RETURNING id`, [feeRow.id, fyRow.id, custA.id, animalA])).rows[0].id;
      }
      await tdb.query(
        `INSERT INTO property.animal_registration
           (animal_id, kind, category_code, fee_id, fee_charge_id, amount, starts_on, status)
         VALUES ($1,'lifetime','desexed',$2,$3,75,current_date,'active')`,
        [animalA, feeRow?.id || null, chId]);
    }

    /* ---- AN ORDER GIVEN TO A, WITH A PERIOD STILL OPEN AND A DEBT ----------
     * Three reasons this fixture is shaped the way it is, and each one is a way
     * the sweep would otherwise pass without having tested anything.
     *
     * IT IS AT THE PROPOSAL STAGE WITH THE PERIOD OPEN, because the resident
     * representation route refuses an order that has been given and refuses one
     * whose period has closed, and it does both BEFORE it asks whose order it
     * is. Against a given order a stranger's attempt would be refused for the
     * wrong reason.
     *
     * IT CARRIES AN UNPAID RECOVERY, for the same reason the penalty notice
     * fixture carries a charge: the payment route refuses an order with nothing
     * owing before it asks whose it is.
     *
     * AND IT CARRIES A SERVICE REQUEST AS ITS SOURCE, which is the thing that
     * must never reach a recipient. The projection is asserted to carry nothing
     * from it in db/orderstest.js; what this fixture adds is that a STRANGER
     * cannot reach it either. */
    const orderType = (await tdb.query(
      `SELECT id, act, provision, requires_what FROM property.order_type WHERE is_active ORDER BY seq LIMIT 1`)).rows[0];
    const srForOrder = (await tdb.query(`SELECT id FROM property.service_request LIMIT 1`)).rows[0];
    const orderA = orderType ? (await tdb.query(
      `INSERT INTO property.regulatory_order
         (order_number, order_type_id, stage, act, provision, requires_what, property_id, location_text,
          customer_id, recipient_name, recipient_role, recipient_address, grounds, proposed_terms,
          intention_served_at, representations_close_on, service_request_id, notes)
       VALUES ('SECORD-1',$1,'intention',$2,$3,$4,$5,$6,$7,'Resident A','owner',$8,
               'Standing water reported at the rear of the property.',
               'Drain the standing water at the rear of the property.',
               now(), current_date + 14, $9, $10)
       RETURNING id`,
      [orderType.id, orderType.act, orderType.provision, orderType.requires_what,
       propRow?.id || null, propRow?.formatted_address || 'Somewhere', custA.id,
       propRow?.formatted_address || 'Somewhere', srForOrder?.id || null, PRIVATE.permit])).rows[0].id : null;
    if (orderA) {
      const fyRow = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const feeRow = (await tdb.query(
        `SELECT id FROM property.fee WHERE fee_code = 'ORD_WORK_RECOVERY'`)).rows[0];
      let chId = null;
      if (fyRow && feeRow) {
        chId = (await tdb.query(
          `INSERT INTO property.fee_charge
             (charge_number, fee_id, financial_year_id, customer_id, module_code, source_record_id,
              regarding, quantity, unit_amount, amount, gst_amount, amount_paid, balance, status, charged_date)
           VALUES ('SECFC-ORD1',$1,$2,$3,'orders',$4,'SECORD-1',1,640,640,0,0,640,'outstanding',current_date)
           RETURNING id`, [feeRow.id, fyRow.id, custA.id, orderA])).rows[0].id;
      }
      await tdb.query(
        `INSERT INTO property.order_work
           (order_id, description, entry_basis, consent_from_name, cost, fee_charge_id)
         VALUES ($1,'Pumped out the depression at the rear.','consent','Resident A',640,$2)`, [orderA, chId]);
    }

    /* ---- A'S REGULATED PREMISES, with a live rating inside the review window
     * and an unpaid inspection fee against it.
     *
     * WHY THE WINDOW HAS TO BE OPEN. The review route refuses a request made
     * after the window closes, and it does that before it asks whose premises
     * it is. Driven at a premises inspected yesterday, so a refusal is about
     * OWNERSHIP rather than about the window having gone — the same reason the
     * order fixture's period for representations is still running.
     *
     * WHY THE RATING IS A LIVE ONE. The review route also refuses a premises
     * with no current score, again before it asks whose it is.
     *
     * AND WHY THERE IS A FINDING ON IT. A rating with no findings behind it is
     * a premises a stranger learns nothing about. This one has a critical
     * failure on it, which is the single most damaging fact a business's
     * competitor down the street could want: it is what no grade means. */
    const premisesA = (await tdb.query(
      `INSERT INTO property.premises
         (premises_number, trading_name, premises_kind, property_id, address_text, customer_id,
          proprietor_name, status, opened_on, in_rating_scheme, publish_consent, next_due_on, notes)
       VALUES ('SECPR-1','A''s Charcoal Chicken','food_retail',$1,$2,$3,'Resident A','active',
               current_date - 400, true, false, current_date + 180, $4)
       RETURNING id`,
      [propRow?.id || null, propRow?.formatted_address || 'Somewhere', custA.id, PRIVATE.permit])).rows[0].id;
    const premisesInspA = (await tdb.query(
      `INSERT INTO property.premises_inspection
         (inspection_number, premises_id, kind, inspected_on, officer_name, trading_name, proprietor_name,
          present_name, present_role, points, critical_failure, stars, rating_band, detail)
       VALUES ('SECINSP-1',$1,'routine', current_date - 1,'An officer','A''s Charcoal Chicken','Resident A',
               'Resident A','proprietor',10,true,0,'No grade','Routine inspection.')
       RETURNING id`, [premisesA])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.premises_inspection_item (inspection_id, area_code, detail, points, is_critical)
       VALUES ($1,'temperature','Chicken held at 18 degrees in the display cabinet.',10,true)`, [premisesInspA]);
    {
      const fyRow = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const feeRow = (await tdb.query(
        `SELECT id FROM property.fee WHERE fee_code = 'HEALTH_REINSPECTION'`)).rows[0];
      if (fyRow && feeRow) {
        const chId = (await tdb.query(
          `INSERT INTO property.fee_charge
             (charge_number, fee_id, financial_year_id, customer_id, module_code, source_record_id,
              regarding, quantity, unit_amount, amount, gst_amount, amount_paid, balance, status, charged_date)
           VALUES ('SECFC-PR1',$1,$2,$3,'health',$4,'SECINSP-1',1,180,180,0,0,180,'outstanding',current_date)
           RETURNING id`, [feeRow.id, fyRow.id, custA.id, premisesInspA])).rows[0].id;
        await tdb.query(
          `UPDATE property.premises_inspection SET fee_charge_id=$2 WHERE id=$1`, [premisesInspA, chId]);
      }
    }

    /* ---- A'S SUNDRY ACCOUNT -----------------------------------------------
     *
     * A real debtor with a real overdue invoice, because the collections routes
     * are the ones where an empty fixture would pass for the wrong reason: a
     * query route driven at an invoice with nothing owing can be refused for
     * having nothing to query rather than for being somebody else's.
     *
     * AND THE COUNCIL'S PORTAL SWITCHES ARE TURNED ON HERE, both of them, for
     * exactly that reason. With queries or arrangements switched off every
     * caller is refused and the ownership check is never reached.
     */
    const arDebtorA = (await tdb.query(
      `INSERT INTO property.ar_debtor
         (debtor_number, customer_id, name, email, phone, terms_days, delivery, is_active, notes)
       VALUES ('SECSD-1',$1,'A''s Hall Hire',$2,$3,30,'email',true,$4)
       RETURNING id`,
      [custA.id, PRIVATE.email, PRIVATE.mobile, PRIVATE.permit])).rows[0].id;
    const arInvoiceA = (await tdb.query(
      `INSERT INTO property.ar_invoice
         (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
       VALUES ('SECSDI-1',$1, current_date - 120, current_date - 90,
               'Hall hire and cleaning, three nights', 1200, 120, 1320, 1320, 'issued')
       RETURNING id`, [arDebtorA])).rows[0].id;
    await tdb.query(
      `UPDATE property.ar_debtor SET balance = 1320 WHERE id = $1`, [arDebtorA]);
    await tdb.query(
      `UPDATE property.ar_dunning_settings SET portal_queries = true, portal_arrangements = true WHERE id = 1`);

    /* ---- A'S POOL AND A'S BUILDING ---------------------------------------
     *
     * A POOL IS THE ONE RECORD IN THIS PRODUCT WHERE A STRANGER'S READ HAS AN
     * OBVIOUS USE. "The gate at 14 Bundarra Street does not latch and the
     * council has given the owner six weeks" is the address of a back yard a
     * child can get into, written down. So A's pool carries a real notice with
     * a real significant-risk finding on it: a pool with no findings is a pool
     * a stranger learns nothing from, and the sweep would pass for the wrong
     * reason.
     *
     * AND A'S BUILDING CARRIES A SCHEDULE AND A LODGED STATEMENT, because the
     * portal's one WRITE here is lodging a statement against a building, and a
     * refusal has to be about WHOSE BUILDING IT IS rather than about the
     * council not taking statements through the app. The council's switch is
     * turned ON for this fixture for exactly that reason: with it off, every
     * caller is refused and the ownership check would never be reached. */
    const poolA = (await tdb.query(
      `INSERT INTO property.pool
         (pool_number, property_id, address_text, customer_id, owner_name, state_register_ref,
          pool_kind, status, next_due_on, notes)
       VALUES ('SECPOOL-1',$1,$2,$3,'Resident A','SPR-SEC-1','in_ground','active',
               current_date - 30,$4)
       RETURNING id`,
      [propRow?.id || null, propRow?.formatted_address || 'Somewhere', custA.id, PRIVATE.permit])).rows[0].id;
    const poolInspA = (await tdb.query(
      `INSERT INTO property.pool_inspection
         (inspection_number, pool_id, reason, inspected_on, issued_by, officer_name, owner_name,
          present_name, outcome, significant_risk, rectify_by, detail)
       VALUES ('SECPI-1',$1,'complaint', current_date - 10,'council','An officer','Resident A',
               'Resident A','not_complied',true, current_date + 30,'Attended after a complaint.')
       RETURNING id`, [poolA])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.pool_defect
         (inspection_id, area, what_does_not_comply, steps_required, is_significant, rectify_by)
       VALUES ($1,'Gate','The gate does not latch when released from any position.',
               'Replace the latch so the gate self-latches from any position.',true, current_date + 30)`,
      [poolInspA]);
    const fireA = (await tdb.query(
      `INSERT INTO property.fire_safety_building
         (building_number, name, property_id, address_text, customer_id, owner_name,
          managing_agent, agent_email, schedule_source, schedule_reference, schedule_dated,
          status, notes)
       VALUES ('SECFSB-1','A''s Arcade',$1,$2,$3,'Resident A','A''s Strata Management',$4,
               'development_consent','DA-SEC-1', current_date - 500,'active',$5)
       RETURNING id`,
      [propRow?.id || null, propRow?.formatted_address || 'Somewhere', custA.id,
       PRIVATE.email, PRIVATE.permit])).rows[0].id;
    const fireMeasureA = (await tdb.query(
      `INSERT INTO property.fire_safety_measure
         (building_id, measure, standard_of_performance, is_critical, supplementary_months, seq)
       VALUES ($1,'Automatic fire detection and alarm system',
               'AS 1670.1-2015 as required by the development consent', true, 6, 10)
       RETURNING id`, [fireA])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.fire_safety_statement
         (statement_number, building_id, kind, statement_date, practitioner_name,
          practitioner_accreditation, signed_by_name, signed_capacity, received_how,
          received_by_name, detail)
       VALUES ('SECFSS-1',$1,'annual', current_date - 20,'A practitioner','FSP-SEC-1',
               'Resident A','owner','post','A clerk','Lodged over the counter.')`, [fireA]);
    await tdb.query(
      `UPDATE property.fire_safety_building
          SET statement_due_on = property.fire_safety_next_due(id) WHERE id = $1`, [fireA]);
    /* The switch ON, so the lodgement route's refusal is about ownership. */
    await tdb.query(`UPDATE property.pool_fire_settings SET portal_lodgement = true WHERE id = 1`);

    /* ---- A'S PARKING RECORDS, so the parking routes can be driven at a REAL
     * object of A's rather than at a literal ":id".
     *
     * That distinction is the one written up on the councillor pack rows below:
     * a route pointed at an id that does not exist answers 404, the sweep reads
     * the refusal as a pass, and nothing was tested. A verification, a visitor
     * book and an activated day all have to exist and belong to A.
     *
     * Written straight to the database rather than through the API, like the
     * rest of this block: for an isolation test all that matters is that the row
     * exists and is A's.
     */
    const parkVerA = (await tdb.query(
      `INSERT INTO property.parking_verification (customer_id, property_id, method, status, basis)
       VALUES ($1,$2,'document','pending',$3) RETURNING id`,
      [custA.id, prop.id, PRIVATE.permit])).rows[0].id;
    const visitorTypeRow = (await tdb.query(
      `SELECT id FROM property.permit_type WHERE code='VISITOR_PARK'`)).rows[0];
    const parkAreaRow = (await tdb.query(
      `INSERT INTO property.parking_area (code, name) VALUES ('SECTEST_AREA','Security Suite Area')
       ON CONFLICT (code) DO UPDATE SET is_active = true RETURNING id`)).rows[0];
    const visitorPermitA = visitorTypeRow ? (await tdb.query(
      `INSERT INTO property.permit (permit_number, permit_type_id, applicant_customer_id, status, lodged_date)
       VALUES ('SECPARK-1',$1,$2,'active',current_date) RETURNING id`,
      [visitorTypeRow.id, custA.id])).rows[0].id : null;
    if (visitorPermitA) {
      await tdb.query(
        `INSERT INTO property.parking_permit (permit_id, permit_type_id, area_id, property_id, display_code, check_code)
         VALUES ($1,$2,$3,$4,'PSEC-00001','000000')`,
        [visitorPermitA, visitorTypeRow.id, parkAreaRow.id, prop.id]);
      await tdb.query(
        `INSERT INTO property.parking_visitor_book (permit_id, property_id, area_id, passes, period_label, period_start, period_end)
         VALUES ($1,$2,$3,25,'security-suite', date_trunc('year', current_date)::date, (date_trunc('year', current_date) + interval '1 year')::date)`,
        [visitorPermitA, prop.id, parkAreaRow.id]);
    }
    const visitorDayA = visitorPermitA ? (await tdb.query(
      `INSERT INTO property.parking_visitor_day (book_id, use_date, plate, plate_key)
       SELECT b.id, current_date + 1, 'SEC001', 'SEC001'
         FROM property.parking_visitor_book b WHERE b.permit_id = $1 RETURNING id`,
      [visitorPermitA])).rows[0]?.id : null;

    /* A DEVELOPMENT APPLICATION OF A'S, with a fee still owing on it. Pointed
       at a paid one, the pay route would be refused by "there is nothing to pay"
       even with the ownership check removed, and the sweep would pass for the
       wrong reason. The description is one of the PRIVATE markers, so a response
       that leaked the record leaks a string this suite is watching for. */
    const daTypeRow = (await tdb.query(`SELECT id FROM property.da_application_type WHERE code='DA'`)).rows[0];
    const daA = daTypeRow ? (await tdb.query(
      `INSERT INTO property.da_application (application_number, type_id, category, applicant_customer_id, property_id,
                                            applicant_name, description, lodged_date, status_id)
       VALUES ('SECDA-1',$1,'development',$2,$3,'Resident A',$4,current_date,
               (SELECT id FROM property.da_status WHERE code='lodged'))
       RETURNING id`,
      [daTypeRow.id, custA.id, prop.id, PRIVATE.permit])).rows[0].id : null;
    if (daA) {
      await tdb.query(`INSERT INTO property.da_fee (application_id, description, amount) VALUES ($1,'Lodgement fee',900)`, [daA]);
    }

    /* A SECOND permit of A's, still LODGED and unpaid, so it is inside the
       window in which its applicant may edit it. The sweep needs one: pointed at
       the issued permit above, an edit would be refused because the council has
       already decided it, which is a refusal that would still arrive with the
       ownership check removed — the sweep passing for the wrong reason. */
    const permitEditableA = permitType ? (await tdb.query(
      `INSERT INTO property.permit (permit_number, permit_type_id, applicant_customer_id, status, description, location, lodged_date)
       VALUES ('SECPERM-2',$1,$2,'lodged',$3,$4,current_date) RETURNING id`,
      [permitType.id, custA.id, PRIVATE.permit, propRow?.formatted_address || 'Somewhere'])).rows[0].id : null;

    /* A's permit carries an OUTSTANDING fee, so the two money routes below are
       swept against a permit that genuinely has money owing on it. Without the
       fee the pay route would be refused by "there is nothing to pay on this
       permit" — a refusal that would still arrive with the ownership check
       removed altogether, which is the sweep passing for the wrong reason. */
    if (permitA) {
      await tdb.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,'Permit application fee',120,'4400')`, [permitA]);
      await tdb.query(`UPDATE property.permit SET fee_total=120 WHERE id=$1`, [permitA]);
    }

    const hardshipA = await api('POST', '/api/portal/hardship',
      { assessmentId: asmt.id, reason: PRIVATE.hardship, relief: 'payment_plan', declarationSigned: true }, tokA);
    const hardshipAId = hardshipA.body?.id || null;

    const payA = await api('POST', '/api/portal/rates-payments',
      { assessmentId: asmt.id, amount: 12.34, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '30' }, tokA);
    const receiptA = payA.body?.receipt?.id || payA.body?.id || null;

    const claimA = await api('POST', '/api/portal/property-claims',
      { addressText: '99 Quibblesworth Lane', relationship: 'owner', note: PRIVATE.claim }, tokA);

    await api('POST', '/api/portal/feedback', { rating: 5, message: PRIVATE.feedback }, tokA);

    // A councillor request of A's. Written directly because lodging one requires
    // an elected member's authority, and what this file needs is simply a record
    // of A's that another resident must not be able to open.
    const crType = (await tdb.query(`SELECT id, category_id FROM property.sr_request_type WHERE kind='councillor' AND is_active LIMIT 1`)).rows[0];
    /* A council service a resident can book in the app (14a), so the catalogue
       routes below are driven against a real, confirmed, online service. */
    const csvcType = (await tdb.query(
      `INSERT INTO property.csvc_type (code, name, kind, resident_online, requires_approval, daily_capacity, number_prefix, confirmed_at)
       VALUES ('SEC-BUS', 'Security test bus seat', 'booking', true, false, 10, 'SB', now()) RETURNING id`)).rows[0];
    /* An application A made in the app (16a), so withdrawing one is driven
       at a real application of A's by somebody else. */
    const resAppA = (await tdb.query(
      `INSERT INTO property.resident_application (reference, kind, customer_id, address_text, details)
       VALUES ('SEC-APP-1', 'animal', $1, '1 Security Street', '{"species":"dog","name":"Secret Rex"}'::jsonb) RETURNING id`, [custA.id])).rows[0].id;
    /* A land title of A's with a dealing A lodged (17a), so the resident land
       title routes are driven at a real title and dealing of A's. */
    const ltTitleA = (await tdb.query(`INSERT INTO property.land_title (title_ref, land_description) VALUES ('SEC Portion 1', 'Security test land') RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.land_title_proprietor (title_id, customer_id, name) VALUES ($1,$2,'Secret Holder A')`, [ltTitleA, custA.id]);
    const ltDealingA = (await tdb.query(`INSERT INTO property.land_dealing (dealing_number, kind, title_id, lodged_by_customer_id, lodger_name, parties) VALUES ('SECD-1','caveat',$1,$2,'Secret Holder A','{"partyName":"Secret Caveator"}'::jsonb) RETURNING id`, [ltTitleA, custA.id])).rows[0].id;
    /* A vehicle A operates (18a), so the vehicle routes are driven at it. */
    const mvA = (await tdb.query(`INSERT INTO property.mv_vehicle (vin, vehicle_type, make, plate, status) VALUES ('SECVIN00001','car','Secret Make','SEC 1','registered') RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.mv_owner (vehicle_id, customer_id, name) VALUES ($1,$2,'Secret Operator A')`, [mvA, custA.id]);
    const bnA = (await tdb.query(`INSERT INTO property.biz_name (reg_number, name, name_key, entity_type, status, registered_on, renew_by) VALUES ('BNSEC1','Secret Trading Co','secrettrading','company','registered',current_date,current_date + 1000) RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.biz_name_holder (biz_name_id, customer_id, holder_name) VALUES ($1,$2,'Secret Holder A')`, [bnA, custA.id]);
    const liqA = (await tdb.query(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, expires_on) VALUES ('LIQSEC1','general',$1,'Secret Licensee A','Secret Premises',current_date + 300) RETURNING id`, [custA.id])).rows[0].id;
    const wcEmpA = (await tdb.query(`INSERT INTO property.wc_employer (employer_number, customer_id, employer_name, industry_code) VALUES ('WCESEC1',$1,'Secret Employer A','retail') RETURNING id`, [custA.id])).rows[0].id;
    const wcPolA = (await tdb.query(`INSERT INTO property.wc_policy (employer_id, policy_year, industry_code, rate_pct, estimated_wages, deposit_premium) VALUES ($1,'2024-25','retail',1,1000,10) RETURNING id`, [wcEmpA])).rows[0].id;
    const entOrdA = (await tdb.query(`INSERT INTO property.ent_order (order_number, outlet_code, customer_id, customer_name) VALUES ('ORDSEC1','timber_plant',$1,'Secret Orderer A') RETURNING id`, [custA.id])).rows[0].id;
    const ltrCallA = (await tdb.query(`INSERT INTO property.ltr_ship_call (call_number, vessel, call_date) VALUES ('SCSEC1','MV Secret',current_date + 30) RETURNING id`)).rows[0].id;
    const ltrConsA = (await tdb.query(`INSERT INTO property.ltr_consignment (consignment_number, call_id, direction, customer_id, consignee_name, description, tonnes, cubic_metres, freight_tonnes) VALUES ('LCSEC1',$1,'outbound',$2,'Secret Consignee A','Secret cargo',1,1,1) RETURNING id`, [ltrCallA, custA.id])).rows[0].id;
    const radioA = (await tdb.query(`INSERT INTO property.radio_booking (booking_number, customer_id, advertiser, script, slot, spots_per_day, start_date, end_date, total_spots) VALUES ('RASEC1',$1,'Secret Advertiser A','Secret script','daytime',1,current_date + 5,current_date + 6,2) RETURNING id`, [custA.id])).rows[0].id;
    const permTypeA = (await tdb.query(`SELECT id FROM property.permit_type ORDER BY sort_order LIMIT 1`)).rows[0].id;
    const permRefusedA = (await tdb.query(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, decision_date, refused_reason) VALUES ('PSEC21A',$1,'refused',$2,'Secret Applicant A',current_date,'Secret reason') RETURNING id`, [permTypeA, custA.id])).rows[0].id;
    const reviewA = (await tdb.query(`INSERT INTO property.permit_review (review_number, permit_id, customer_id, requested_by_name, about, grounds) VALUES ('RVSEC1',$1,$2,'Secret Applicant A','refusal','Secret grounds for the review') RETURNING id`, [permRefusedA, custA.id])).rows[0].id;
    const holdingA = (await tdb.query(`INSERT INTO property.trust_holding (reference, kind, description, amount, received_date, customer_id, holder_name) VALUES ('TRSEC1','bond','Secret bond',500,current_date,$1,'Secret Holder A') RETURNING id`, [custA.id])).rows[0].id;
    const bondClaimA = (await tdb.query(`INSERT INTO property.bond_claim (claim_number, holding_id, customer_id) VALUES ('BCSEC1',$1,$2) RETURNING id`, [holdingA, custA.id])).rows[0].id;
    // Community grants (build 42): A manages an organisation with a draft application, an award offer and an invitation out.
    const cgProg = (await tdb.query(`INSERT INTO property.cgrant_program (code, name) VALUES ('CGSEC','Secret program') RETURNING id`)).rows[0].id;
    const cgRoundA = (await tdb.query(`INSERT INTO property.cgrant_round (program_id, code, name, status, access, opens_at, closes_at) VALUES ($1,'CGSEC1','Secret round','open','public', now() - interval '1 day', now() + interval '10 days') RETURNING id`, [cgProg])).rows[0].id;
    const cgOrgA = (await tdb.query(`INSERT INTO property.community_organisation (name, org_type, in_lga, source) VALUES ('Secret Organisation A','community',true,'test') RETURNING id`)).rows[0].id;
    await tdb.query(`INSERT INTO property.cgrant_org_member (organisation_id, customer_id, role, status, accepted_at) VALUES ($1,$2,'owner','active',now())`, [cgOrgA, custA.id]);
    const cgMemberA = (await tdb.query(`INSERT INTO property.cgrant_org_member (organisation_id, invited_email, role, status) VALUES ($1,'secret.invitee@example.test','member','pending') RETURNING id`, [cgOrgA])).rows[0].id;
    const cgAppA = (await tdb.query(`INSERT INTO property.cgrant_application (reference, round_id, organisation_id, customer_id, project_title, summary, channel) VALUES ('CG-SEC01',$1,$2,$3,'Secret project A','Secret summary A','portal') RETURNING id`, [cgRoundA, cgOrgA, custA.id])).rows[0].id;
    const cgApp2A = (await tdb.query(`INSERT INTO property.cgrant_application (reference, round_id, organisation_id, customer_id, project_title, status, channel) VALUES ('CG-SEC02',$1,$2,$3,'Secret funded project A','approved','portal') RETURNING id`, [cgRoundA, cgOrgA, custA.id])).rows[0].id;
    const cgAwardA = (await tdb.query(`INSERT INTO property.cgrant_award (reference, application_id, amount, status, agreement_issued_at, agreement_body) VALUES ('CGA-SEC01',$1,1000,'offered',now(),'<p>Secret agreement A</p>') RETURNING id`, [cgApp2A])).rows[0].id;
    // Build 43: A's club application to an open sportsground season, and A's library loan.
    const sgSeasonA = (await tdb.query(`INSERT INTO property.sg_season (code, name, starts_on, ends_on, status) VALUES ('SGSEC','Secret season', current_date + 10, current_date + 60, 'open') RETURNING id`)).rows[0].id;
    const sgAppA = (await tdb.query(`INSERT INTO property.sg_application (reference, season_id, customer_id, club_name, contact_name, contact_phone) VALUES ('SGA-SEC01',$1,$2,'Secret Club A','Secret Contact A','0400000001') RETURNING id`, [sgSeasonA, custA.id])).rows[0].id;
    const libItemA = (await tdb.query(`INSERT INTO property.library_item (code, name, quantity, members_only) VALUES ('LIBSEC','Secret laptop',1,false) RETURNING id`)).rows[0].id;
    const libLoanA = (await tdb.query(`INSERT INTO property.library_loan (reference, item_id, customer_id, status, member_mask) VALUES ('LL-SEC01',$1,$2,'reserved','****9999') RETURNING id`, [libItemA, custA.id])).rows[0].id;
    /* Build 44: a signed-in survey offered in the portal, an invitation of A's to it, and A's own response in progress. */
    const svyA = (await tdb.query(`INSERT INTO property.svy_survey (reference, title, status, response_mode, in_portal, in_app) VALUES ('SVY-SEC01','A survey anyone may answer','open','authenticated',true,true) RETURNING id`)).rows[0].id;
    const svyPageA = (await tdb.query(`INSERT INTO property.svy_page (survey_id, seq) VALUES ($1,10) RETURNING id`, [svyA])).rows[0].id;
    const svyQA = (await tdb.query(`INSERT INTO property.svy_question (survey_id, page_id, seq, code, qtype, prompt) VALUES ($1,$2,10,'Q1','text','How did we do?') RETURNING id`, [svyA, svyPageA])).rows[0].id;
    const svyInvA = (await tdb.query(`INSERT INTO property.svy_invitation (survey_id, channel, customer_id, to_address, status) VALUES ($1,'email',$2,'secret.a.survey@example.test','sent') RETURNING token`, [svyA, custA.id])).rows[0].token;
    const svyRespA = (await tdb.query(`INSERT INTO property.svy_response (survey_id, customer_id, current_page) VALUES ($1,$2,$3) RETURNING resume_token`, [svyA, custA.id, svyPageA])).rows[0].resume_token;
    await tdb.query(`INSERT INTO property.svy_answer (response_id, question_id, value_text) SELECT id, $2, 'Secret survey comment from A' FROM property.svy_response WHERE resume_token=$1`, [svyRespA, svyQA]);
    /* Build 45: a document sent to A to sign, and a council form A saved to finish later. */
    const signReqA = (await tdb.query(`INSERT INTO property.sign_request (reference, title, customer_id, document_html, document_pdf, document_hash) VALUES ('SIG-SEC01','Secret hire agreement for A',$1,'<p>x</p>','\\x255044462d','0') RETURNING id`, [custA.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.sign_party (request_id, seq, role, kind, customer_id, name, status) VALUES ($1,1,'Hirer','customer',$2,'Secret Signer A','current')`, [signReqA, custA.id]);
    const formKeyA = (await tdb.query(`SELECT key FROM meta.screen WHERE is_active ORDER BY key LIMIT 1`)).rows[0]?.key || 'no-form';
    await tdb.query(`INSERT INTO meta.screen_draft (screen_key, customer_id, data) VALUES ($1,$2,'{"q":"Secret draft answer from A"}'::jsonb) ON CONFLICT DO NOTHING`, [formKeyA, custA.id]).catch(() => null);
    const propSecB = (await tdb.query(`SELECT id FROM property.property ORDER BY id LIMIT 1`)).rows[0].id;
    const certOrderA = (await tdb.query(`INSERT INTO property.certificate_order (order_number, kind, type_code, property_id, customer_id, fee, status) VALUES ('COSEC1','certificate','S603',$1,$2,0,'awaiting_payment') RETURNING id`, [propSecB, custA.id])).rows[0].id;
    const numberingA = (await tdb.query(`INSERT INTO property.address_request (request_number, kind, property_id, customer_id, applicant_name, reason) VALUES ('ANSEC1','change_number',$1,$2,'Secret Applicant A','Secret numbering reason') RETURNING id`, [propSecB, custA.id])).rows[0].id;
    const gipaA = (await tdb.query(`INSERT INTO property.gipa_application (application_number, kind, customer_id, applicant_name, information_sought) VALUES ('GIPASEC1','informal',$1,'Secret Applicant A','Secret information sought by A') RETURNING id`, [custA.id])).rows[0].id;
    const councilClaimA = (await tdb.query(`INSERT INTO property.council_claim (claim_number, kind, customer_id, claimant_name, incident_on, location, description) VALUES ('CLSEC1','property_damage',$1,'Secret Claimant A',current_date,'Secret location','Secret description of the damage to the fence') RETURNING id`, [custA.id])).rows[0].id;
    const volProgA = (await tdb.query(`INSERT INTO property.volunteer_program (code, name, is_active) VALUES ('SECPROG','Secret program',true) RETURNING id`)).rows[0].id;
    const volAppA = (await tdb.query(`INSERT INTO property.volunteer_application (application_number, program_id, customer_id, first_name, last_name, availability) VALUES ('VASEC1',$1,$2,'Secret','Applicant','Weekends') RETURNING id`, [volProgA, custA.id])).rows[0].id;
    const plaqueNomA = (await tdb.query(`INSERT INTO property.plaque_nomination (nomination_number, kind, customer_id, nominator_name, honouring, citation) VALUES ('PNSEC1','person',$1,'Secret Nominator A','Secret honouree','Secret citation for the plaque nomination') RETURNING id`, [custA.id])).rows[0].id;
    const impoundA = (await tdb.query(`INSERT INTO property.impounded_item (impound_number, kind, description, found_location, owner_customer_id) VALUES ('IMSEC1','article','Secret bicycle','Secret park',$1) RETURNING id`, [custA.id])).rows[0].id;
    const vehSurrA = (await tdb.query(`INSERT INTO property.vehicle_surrender (surrender_number, customer_id, owner_name, registration, make_model, location, is_registered_owner) VALUES ('VSSEC1',$1,'Secret Owner A','SEC123','Secret car','Secret street',true) RETURNING id`, [custA.id])).rows[0].id;
    const spkMeetingA = (await tdb.query(`INSERT INTO property.gov_meeting (reference, meeting_type_id, title, meeting_date) VALUES ('MSEC21C',(SELECT id FROM property.meeting_type WHERE code='ORD'),'Secret meeting',current_date+30) RETURNING id`)).rows[0].id;
    const spkRegA = (await tdb.query(`INSERT INTO property.gov_speaker (speaker_number, meeting_id, customer_id, speaker_name, summary) VALUES ('SPSEC1',$1,$2,'Secret Speaker A','Secret summary of what they will say') RETURNING id`, [spkMeetingA, custA.id])).rows[0].id;
    const animalA21d = (await tdb.query(`INSERT INTO property.animal (animal_number, species, name, customer_id, status) VALUES ('ANSEC21D','dog','Secret Rex',$1,'active') RETURNING id`, [custA.id]).catch(() => ({ rows: [{ id: null }] }))).rows[0].id;
    const animalReqA = animalA21d ? (await tdb.query(`INSERT INTO property.animal_request (request_number, animal_id, customer_id, kind, microchip_number) VALUES ('AQSEC1',$1,$2,'microchip','900000000000001') RETURNING id`, [animalA21d, custA.id])).rows[0].id : null;
    const propForBins = (await tdb.query(`SELECT id FROM property.property ORDER BY id LIMIT 1`)).rows[0].id;
    const assistedA = (await tdb.query(`INSERT INTO property.waste_assisted_service (request_number, property_id, customer_id, applicant_name, reason) VALUES ('ABSEC1',$1,$2,'Secret Applicant A','Secret reason for help with the bins') RETURNING id`, [propForBins, custA.id])).rows[0].id;
    const pi24A = (await tdb.query(`INSERT INTO property.personal_info_request (request_number, customer_id, applicant_name, kind, detail) VALUES ('PISEC1',$1,'Secret Person A','access','Secret request about my records') RETURNING id`, [custA.id])).rows[0].id;
    const prop24 = (await tdb.query(`SELECT id FROM property.property ORDER BY id LIMIT 1`)).rows[0].id;
    const bt24 = (await tdb.query(`SELECT id FROM property.waste_bin_type ORDER BY sort_order LIMIT 1`)).rows[0]?.id || null;
    const bin24A = bt24 ? (await tdb.query(`INSERT INTO property.waste_bin_request (request_number, property_id, customer_id, applicant_name, kind, bin_type_id, reason) VALUES ('BRSEC1',$1,$2,'Secret Person A','additional',$3,'Secret reason') RETURNING id`, [prop24, custA.id, bt24])).rows[0].id : null;
    const ns24A = (await tdb.query(`INSERT INTO property.nature_strip_assistance (request_number, property_id, customer_id, applicant_name, reason, lives_there, year_ends_on) VALUES ('NSSEC1',$1,$2,'Secret Person A','Secret health reason',true,'2099-06-30') RETURNING id`, [prop24, custA.id])).rows[0].id;
    const fsb24A = (await tdb.query(`INSERT INTO property.fire_safety_building (building_number, name, customer_id, status, address_text) VALUES ('FSBSEC24','Secret building',$1,'active','1 Secret Lane, Example') RETURNING id`, [custA.id]).catch(() => ({ rows: [{ id: null }] }))).rows[0].id;
    const ft24A = fsb24A ? (await tdb.query(`INSERT INTO property.fire_safety_time_request (request_number, building_id, customer_id, kind, reason, until_date) VALUES ('FTSEC1',$1,$2,'extension','Secret reason for more time','2099-01-01') RETURNING id`, [fsb24A, custA.id])).rows[0].id : null;
    const permitType24 = (await tdb.query(`SELECT id FROM property.permit_type WHERE requires_inspection ORDER BY code LIMIT 1`)).rows[0].id;
    const permit24A = (await tdb.query(`INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, description) VALUES ('PSEC24A',$1,'approved',$2,'Secret Person A','Secret works') RETURNING id`, [permitType24, custA.id])).rows[0].id;
    const insp24A = (await tdb.query(`INSERT INTO property.permit_inspection (permit_id, inspection_type, completed_date, outcome, certificate_number, certificate_issued_at) VALUES ($1,'Final inspection',current_date,'pass','CCSEC1',now()) RETURNING id`, [permit24A])).rows[0].id;
    const ass24A = (await tdb.query(`SELECT id FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`)).rows[0]?.id || null;
    const cat24 = (await tdb.query(`SELECT id FROM property.rating_category ORDER BY code LIMIT 1`)).rows[0].id;
    const rc24A = ass24A ? (await tdb.query(`INSERT INTO property.rate_dispute (assessment_id, dispute_type, status, lodged_date, description, reference_number, customer_id, requested_category_id) VALUES ($1,'rating_category','open',current_date,'Secret reasons','RCSEC1',$2,$3) RETURNING id`, [ass24A, custA.id, cat24])).rows[0].id : null;
    const reb24 = (await tdb.query(`SELECT id FROM property.rate_rebate WHERE code='COMMUNITY_ORG'`)).rows[0].id;
    const ra24A = ass24A ? (await tdb.query(`INSERT INTO property.rate_rebate_application (application_number, rebate_id, assessment_id, customer_id, applicant_name, organisation_name, organisation_purpose, declared) VALUES ('RRSEC1',$1,$2,$3,'Secret Person A','Secret Club','Secret purpose of the club',true) RETURNING id`, [reb24, ass24A, custA.id])).rows[0].id : null;
    const crStatus = (await tdb.query(`SELECT id FROM property.sr_status ORDER BY sort_order LIMIT 1`)).rows[0];
    const crA = crType ? (await tdb.query(
      `INSERT INTO property.service_request (reference_number, type_id, category_id, status_id, customer_id, description, received_date, is_draft)
       VALUES ('SECCR-1',$1,$2,$3,$4,$5, now(), false) RETURNING id`,
      [crType.id, crType.category_id, crStatus.id, custA.id, PRIVATE.councillor])).rows[0].id : null;

    // A push subscription of A's — a device row that a stranger must not be able
    // to list, remove or take over.
    const pushA = await api('POST', '/api/portal/push/subscribe', {
      endpoint: 'https://push.example.test/securityA-device',
      keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 9).toString('base64url') },
      deviceLabel: 'A’s phone',
    }, tokA);
    const pushDeviceA = (await tdb.query(`SELECT id FROM platform.push_subscription WHERE customer_id=$1 LIMIT 1`, [custA.id])).rows[0]?.id || null;

    // A reuse-noticeboard listing that belongs to A: the seeded listing's booking
    // is re-pointed at A, which is the same state the resident write path leaves.
    const seedNb = (await tdb.query(`SELECT id, booking_id FROM property.waste_noticeboard WHERE status='active' LIMIT 1`)).rows[0];
    if (seedNb?.booking_id) await tdb.query(`UPDATE property.waste_booking SET customer_id=$1 WHERE id=$2`, [custA.id, seedNb.booking_id]);
    const noticeA = seedNb?.id || null;

    // A community event A is an attendee of, with the RSVP nonce the link is
    // signed against.
    const eventRow = (await tdb.query(`SELECT id, start_at FROM property.community_event ORDER BY start_at LIMIT 1`)).rows[0];
    const attendeeA = eventRow ? (await tdb.query(
      `INSERT INTO property.community_event_attendee (event_id, customer_id, role, rsvp_status, rsvp_token_nonce)
       VALUES ($1,$2,'attendee','invited', gen_random_uuid()) RETURNING id, rsvp_token_nonce AS nonce`,
      [eventRow.id, custA.id])).rows[0] : null;
    /** Mint an RSVP link exactly as the invitation sender does (the secret is pinned above). */
    const mintRsvp = (council, eventId, attendeeId, nonce, exp) => {
      const code = council.toUpperCase();
      const sig = require('crypto').createHmac('sha256', 'securitytest-rsvp-secret')
        .update(`rsvp|${code}|${eventId}|${attendeeId}|${nonce}|${exp}`).digest('base64url');
      return `rsvp.${code}.${exp}.${attendeeId}.${sig}`;
    };
    const rsvpExp = Math.floor(Date.now() / 1000) + 7 * 86400;
    const rsvpA = attendeeA ? mintRsvp(COUNCIL_A, eventRow.id, attendeeA.id, attendeeA.nonce, rsvpExp) : null;

    // A comment of A's on a published consultation, and a survey they responded
    // to — the public engagement hub is the one resident surface a stranger can
    // read without signing in at all.
    const consult = ((await api('GET', '/api/portal/consultations', null, tokA)).body || [])
      .find((c) => c.status === 'published') || {};
    if (consult.id) await api('POST', `/api/portal/consultations/${consult.id}/comments`, { body: PRIVATE.comment }, tokA);
    const consultFull = consult.id ? (await api('GET', `/api/portal/consultations/${consult.id}`, null, tokA)).body : {};
    const surveyId = (consultFull?.surveys || [])[0]?.id || null;

    // A published low-code screen (a council form) and a submission of A's.
    const screenKey = ((await api('GET', '/api/portal/screens', null, tokA)).body || [])[0]?.key || null;

    // Resident D's records, in the OTHER council's database.
    const propB = (await tdbB.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdbB.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [propB.id, custDId]);
    const asmtB = (await tdbB.query(
      `INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ('SECTEST-B1',$1,750,true) RETURNING id`, [propB.id])).rows[0];
    const pubTypeB = (await tdbB.query(
      `SELECT id FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active AND t.location_mode='required'
          AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0
        ORDER BY t.code LIMIT 1`)).rows[0];
    const srD = await api('POST', '/api/portal/service-requests', {
      typeId: pubTypeB.id, propertyId: propB.id, description: 'Council B private pothole', locationKind: 'property',
    }, tokD, { council: COUNCIL_B });
    const reqD = srD.body?.id;
    ok('Resident D has records in the second council', !!reqD && !!asmtB.id, `sr status ${srD.status}`);

    // =======================================================================
    //  THE COVERAGE TABLE
    //
    //  One entry per resident-reachable route. Section 13 checks this table
    //  against the routes the SERVER actually registered, in both directions —
    //  so a route added tomorrow and left out of this table fails the build, and
    //  an entry left behind after a route is deleted fails it too.
    //
    //  `how` says how the route is attacked, and every value is exercised:
    //
    //    idor      — carries an identifier. Resident B drives it against
    //                resident A's object (section 15).
    //    session   — no identifier: it answers about whoever is asking. Driven
    //                as resident C, who has nothing, and the whole response is
    //                walked for anything of A's (section 17).
    //    catalogue — the council's own reference data, the same for everybody.
    //                Driven as C and walked, because a catalogue is exactly
    //                where a resident's details end up when a shared staff query
    //                grows a column (section 1 is the case that already happened).
    //    shared    — a council-owned object every resident may legitimately act
    //                on (a consultation, a published form). Driven as C and
    //                walked for another resident's traces.
    //    ticket    — reached with a signed link and no session (section 16).
    //    auth      — register / sign in / sign out / change password: the routes
    //                that establish identity rather than use it (section 14).
    //    anon      — deliberately readable with no session at all (section 14
    //                proves the list of these is exactly what is intended).
    // =======================================================================
    // The governance module's public record, from the demonstration meeting
    // cycle seeded by db/seed/0092. Both come out of the PUBLIC VIEWS, so if the
    // confidential split ever broke, the id this table hands the anonymous walk
    // below would be a confidential one — which is the point of reading them
    // from the view rather than from the table.
    const publicMeetingId = (await tdb.query(
      `SELECT id::text FROM property.gov_meeting WHERE agenda_published_at IS NOT NULL ORDER BY meeting_date LIMIT 1`)).rows[0]?.id || '00000000-0000-0000-0000-000000000000';
    const publicDecisionId = (await tdb.query(
      `SELECT id::text FROM property.v_public_resolution ORDER BY meeting_date LIMIT 1`)).rows[0]?.id || '00000000-0000-0000-0000-000000000000';
    /* A published COMMITTEE meeting, which is a different case from the one above
       and the reason it has its own resolver. A meeting of the whole council has
       no committee, so every serving councillor is entitled to its pack and the
       committee entitlement added in migration 0269 is never consulted. The pack
       route is therefore driven TWICE by the IDOR sweep below, once against a
       meeting where entitlement turns on being a councillor at all and once
       against one where it turns on committee membership. Two rows with the same
       method and path are fine: the coverage census keys on method and path, so
       they collapse to the one route they both exercise. */
    const committeeMeetingId = (await tdb.query(
      `SELECT id::text FROM property.gov_meeting
        WHERE committee_id IS NOT NULL AND agenda_published_at IS NOT NULL
        ORDER BY meeting_date LIMIT 1`)).rows[0]?.id || '00000000-0000-0000-0000-000000000000';

    /* A DOCUMENT ATTACHED TO A CONFIDENTIAL COMMITTEE REPORT, so the sweep below
       drives the sharpest one there is: the schedule of tendered rates behind
       RPT-00010, on the closed item of the published Works and Infrastructure
       Committee meeting (db/seed/0123). Resolved rather than left as a literal,
       for exactly the reason recorded on the pack route's own rows: an attachment
       route with an :param and no `id` is the same invisible shape the pack was,
       and the whole purpose of this table is that nothing goes unexercised. */
    const govAttachmentId = (await tdb.query(
      `SELECT a.id::text FROM property.attachment a
         JOIN property.gov_report r ON r.id = a.record_id
        WHERE a.entity_code = 'gov_report' AND r.is_confidential
        ORDER BY a.created_at LIMIT 1`)).rows[0]?.id || null;

    const NOBODY = '00000000-0000-0000-0000-000000000000';
    const CARD = { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '30' };
    let concessionA = '00000000-0000-0000-0000-000000000000';
    const SURFACE = [
      { m: 'GET', p: '/api/portal/account', how: 'session' },
      { m: 'GET', p: '/api/portal/concession', how: 'session' },
      { m: 'POST', p: '/api/portal/concession', how: 'session', body: {} },
      { m: 'DELETE', p: '/api/portal/concession/:id', how: 'idor', id: () => concessionA },
      { m: 'PATCH', p: '/api/portal/account', how: 'session', body: { firstName: 'Cee' } },
      { m: 'GET', p: '/api/portal/account/fields', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/address-search', how: 'catalogue', q: 'q=Kentucky' },
      { m: 'GET', p: '/api/portal/signup/address-search', how: 'catalogue', q: 'q=Kentucky' },
      /* Reverse geocoding against the council's own street and property
         register. A CATALOGUE for the same reason the typeahead beside it is:
         what it reads is the council's public address register, which is on
         every letterbox in the area, and it returns nothing about any person —
         no customer, no request, no occupant. It takes a coordinate rather than
         a record id, so there is no identifier to substitute and nothing for the
         isolation tests to attack; a session is still required, so it is not an
         anonymous probe of the register either. */
      { m: 'GET', p: '/api/portal/where', how: 'catalogue', q: 'lat=-30.5126&lng=151.6655' },
      { m: 'GET', p: '/api/portal/app-config', how: 'catalogue' },
      // A counter, not a record. It takes no identifier and writes none — the
      // whole row is (date, platform, installed-or-not, count); see migration
      // 0210. It still requires a session, so an anonymous caller cannot move a
      // council's own numbers, which is the only thing here there is to attack.
      { m: 'POST', p: '/api/portal/app-reach', how: 'session', body: { platform: 'ios', displayMode: 'installed' } },
      { m: 'GET', p: '/api/portal/appointment-hosts', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/appointment-hosts/:id/times', how: 'catalogue', id: () => host?.id, q: `date=${new Date(Date.now() + 32 * 86400000).toISOString().slice(0, 10)}` },
      { m: 'GET', p: '/api/portal/appointments', how: 'session' },
      { m: 'POST', p: '/api/portal/appointments', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/appointments/:id/cancel', how: 'idor', id: () => apId, body: { reason: 'hijack' } },
      { m: 'GET', p: '/api/portal/appointments/:id/ics', how: 'idor', id: () => apId },
      { m: 'GET', p: '/api/portal/assessments', how: 'session' },
      { m: 'GET', p: '/api/portal/assessments/:id/ledger', how: 'idor', id: () => asmt.id },
      { m: 'GET', p: '/api/portal/assessments/:id/notices', how: 'idor', id: () => asmt.id },
      { m: 'GET', p: '/api/portal/rate-notices/:id/document', how: 'idor', id: () => asmtNotice },
      { m: 'GET', p: '/api/portal/rates-notice-delivery', how: 'session' },
      { m: 'POST', p: '/api/portal/rates-notice-delivery', how: 'session', body: { byEmail: false } },
      { m: 'POST', p: '/api/portal/change-password', how: 'auth' },
      { m: 'GET', p: '/api/portal/consultations', how: 'anon' },
      /* Help and Information (CRM-04): public by design, and what is public is
         decided in one place, kb/kb-community.service.ts. The ids are made up:
         an unknown article answers 404, which is the point. */
      { m: 'GET', p: '/api/portal/help/categories', how: 'anon' },
      { m: 'GET', p: '/api/portal/privacy-notice', how: 'anon' },
      { m: 'GET', p: '/api/portal/help/articles', how: 'anon' },
      { m: 'GET', p: '/api/portal/help/suggest', how: 'anon' },
      { m: 'GET', p: '/api/portal/help/articles/:id', how: 'anon', id: () => '00000000-0000-0000-0000-000000000000' },
      { m: 'GET', p: '/api/portal/help/articles/:id/attachments/:attachmentId', how: 'anon', id: () => '00000000-0000-0000-0000-000000000000' },
      { m: 'POST', p: '/api/portal/help/articles/:id/feedback', how: 'anon', id: () => '00000000-0000-0000-0000-000000000000', body: { helpful: true } },
      { m: 'POST', p: '/api/portal/consultations/:id/comments', how: 'shared', id: () => consult.id, body: { body: 'C says hello' } },
      { m: 'POST', p: '/api/portal/consultations/:id/subscribe', how: 'shared', id: () => consult.id, body: { subscribe: true } },
      { m: 'POST', p: '/api/portal/consultations/:id/view', how: 'anon', id: () => consult.id },
      { m: 'GET', p: '/api/portal/consultations/:idOrSlug', how: 'anon', id: () => consult.id },
      // ---- Council Meeting Management (the governance module) --------------
      // Two tiers, and the line between them is the sharpest in that module.
      //
      // The four `anon` routes are the council's PUBLIC RECORD: published
      // agendas, published minutes and the searchable register of decisions.
      // They are deliberately open — a council publishes its decisions by law —
      // and they are built on the views in migration 0205, which exclude every
      // confidential item at the source rather than filtering one out later.
      //
      // The committee register and its membership (migration 0269) are STAFF
      // routes under /api/governance, so they are not in this table: this table
      // is the resident surface, and naming a staff route here would fail the
      // "no route that no longer exists" check below. They are exercised by
      // section 14 instead, which drives EVERY route the application registers
      // as an ordinary resident and requires a guard to answer before the
      // handler. That matters more for these than for most staff routes, because
      // a write to property.committee_member is a grant of access to closed
      // session papers.
      //
      // The five `councillor/*` routes are `session`, and a session is NOT
      // enough on its own: the handler re-reads customer.is_councillor and the
      // elected-members register on every request, so an ordinary resident with
      // a perfectly good portal session is refused. That refusal is proved by
      // hand in db/governancetest.js §15, against a real second resident.
      { m: 'GET', p: '/api/portal/councillor/interests', how: 'session' },
      { m: 'GET', p: '/api/portal/councillor/meetings', how: 'session' },
      /* `idor` with a resolver, not `session`. This was the ONLY entry in this
         table whose path carried a :param and which supplied no `id`, and the
         consequence was mechanical: the IDOR sweep filters on how==='idor' and
         skipped it, the route scan requested the literal string ":id" and got a
         404 so the handler never ran, and the guard that checks "every route said
         to carry an identifier really does" filters on entries that HAVE an id,
         so an entry with a colon and no id passed it trivially.
         The one route in the product that returns confidential closed-session
         papers was therefore invisible to the table whose whole purpose is that
         no resident-reachable route goes unexercised. */
      { m: 'GET', p: '/api/portal/councillor/meetings/:id/pack', how: 'idor', id: () => publicMeetingId },
      /* The same route against a published COMMITTEE meeting, where being a
         serving councillor is no longer enough on its own: since migration 0269
         the caller also has to be a current member of that committee, or the
         Mayor where the committee is one she is ex officio a member of. A
         resident is refused before any of that is reached, which is what this
         row proves; which councillor may read which committee's closed session
         is proved councillor by councillor in db/governancetest.js §15a. */
      { m: 'GET', p: '/api/portal/councillor/meetings/:id/pack', how: 'idor', id: () => committeeMeetingId },
      /* ---- THE ONE ROUTE THAT HANDS OVER A CLOSED-SESSION DOCUMENT --------
         `idor` WITH A RESOLVER, and read the note on the pack rows above before
         changing either: that route was once the only entry in this table whose
         path carried a :param and which supplied no `id`, so the IDOR sweep
         skipped it, the route scan asked for the literal ":id" and got a 404, and
         the single route returning closed-session papers was invisible to the
         table whose whole purpose is that nothing goes unexercised. An attachment
         route with an id is exactly that shape, which is why this row resolves a
         REAL attachment on a REAL confidential committee report.
         It is reachable with a signed ticket INSTEAD of a session (a browser
         navigation cannot carry a bearer token, so a file cannot use one), which
         makes it the same shape as the four photo routes: classified `idor` like
         them, so the sweep drives it as a resident who has nothing and as one who
         has history, and both are refused — not by the ticket check but by the
         serving-councillor check inside the handler, which reads the elected
         members register on every request. With neither token nor ticket it is
         refused too, which section 14 measures. */
      { m: 'GET', p: '/api/portal/councillor/attachments/:id', how: 'idor', id: () => govAttachmentId },
      { m: 'GET', p: '/api/portal/councillor/request-outcomes', how: 'session' },
      { m: 'GET', p: '/api/portal/councillor/voting-history', how: 'session' },
      { m: 'GET', p: '/api/portal/decisions', how: 'anon' },
      { m: 'GET', p: '/api/portal/decisions/:id', how: 'anon', id: () => publicDecisionId },
      { m: 'GET', p: '/api/portal/meetings', how: 'anon' },
      { m: 'GET', p: '/api/portal/meetings/:id', how: 'anon', id: () => publicMeetingId },
      { m: 'GET', p: '/api/portal/councillor-request-types', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/councillor-request-types/:id/fields', how: 'catalogue', id: () => crType?.id },
      { m: 'GET', p: '/api/portal/councillor-requests', how: 'session' },
      { m: 'POST', p: '/api/portal/councillor-requests', how: 'session', body: {} },   // + §22: a draft id in the body
      { m: 'DELETE', p: '/api/portal/councillor-requests/:id', how: 'idor', id: () => crA },
      { m: 'GET', p: '/api/portal/councillor-requests/:id', how: 'idor', id: () => crA },
      { m: 'POST', p: '/api/portal/councillor-requests/:id/comments', how: 'idor', id: () => crA, body: { body: 'writing on your record' } },
      // The councillor photo needs a front door of its own: the service-request
      // photo route scopes its ownership lookup to kind='service', so a link
      // minted there for a councillor request could never have served it.
      // Classified 'idor' like its resident sibling — the sweep drives it as
      // another resident AND as a resident who owns nothing, and both are
      // refused by the councillor check, which reads is_councillor off the
      // customer record rather than off the session, so revoking someone's
      // councillor status closes it that instant rather than at token expiry.
      { m: 'GET', p: '/api/portal/councillor-requests/:id/photo', how: 'idor', id: () => crA },
      { m: 'GET', p: '/api/portal/direct-debits', how: 'session' },
      // `session` for section 14's purposes, and the body it is driven with here
      // names nothing — so the ownership guards inside it (the assessment and the
      // property a mandate would be drawn on) are attacked in SECTION 22, which
      // is where every one of these body-borne identifiers is driven as somebody
      // who does not own it. The same note applies to the six rows marked §22.
      { m: 'POST', p: '/api/portal/direct-debits', how: 'session', body: {} },   // + §22: assessmentId / propertyId in the body
      { m: 'DELETE', p: '/api/portal/direct-debits/:id', how: 'idor', id: () => ddId },
      { m: 'POST', p: '/api/portal/feedback', how: 'session', body: { rating: 1, message: 'C feedback' } },
      { m: 'GET', p: '/api/portal/hardship', how: 'session' },
      { m: 'POST', p: '/api/portal/hardship', how: 'idor', body: () => ({ assessmentId: asmt.id, reason: 'hijack', declarationSigned: true }) },
      { m: 'GET', p: '/api/portal/hardship-options', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/location-types', how: 'catalogue' },
      { m: 'POST', p: '/api/portal/login', how: 'auth' },
      /* The second half of a sign-in that needed a code. `auth` like the first
         half: it ESTABLISHES identity rather than using it, and it is the one
         route in this product that takes a credential from a caller holding no
         session at all and hands back one. Section 14 is where the list of
         routes allowed to do that is pinned. */
      { m: 'POST', p: '/api/portal/login/mfa', how: 'auth' },
      /* Confirming the address before the first session (crm-2026-11-05c). `auth`
         like the MFA half: a signed ticket from a caller with no session. */
      { m: 'POST', p: '/api/portal/register/verify', how: 'auth' },
      { m: 'POST', p: '/api/portal/register/resend', how: 'auth' },
      /* The one-time link an officer emails so a resident can choose a password.
         `auth` like `login`: it takes a credential (the token in the link) from a
         caller with no session and changes what that account signs in with. */
      { m: 'POST', p: '/api/portal/password-link/check', how: 'auth' },
      { m: 'POST', p: '/api/portal/password-link/use', how: 'auth' },
      { m: 'POST', p: '/api/portal/logout', how: 'auth' },
      { m: 'GET', p: '/api/portal/me', how: 'session' },
      /* ---- Sign-in and security, which answer about WHOEVER IS ASKING ------
         Every one of these is `session`: none takes an identifier, so none can
         be pointed at another resident, and that is exactly the claim worth
         driving as resident C and walking the whole response for anything of
         A's. A security screen is a natural place for a shared query to grow a
         column that names somebody. */
      { m: 'POST', p: '/api/portal/email/verify/start', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/email/verify/confirm', how: 'session', body: { code: '000000' } },
      { m: 'GET', p: '/api/portal/mfa', how: 'session' },
      { m: 'POST', p: '/api/portal/mfa/enrol', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/mfa/enrol/confirm', how: 'session', body: { code: '000000' } },
      { m: 'POST', p: '/api/portal/mfa/disable', how: 'session', body: { password: 'not-the-password' } },
      { m: 'GET', p: '/api/portal/step-up', how: 'session' },
      { m: 'POST', p: '/api/portal/step-up', how: 'session', body: { password: 'not-the-password' } },
      { m: 'GET', p: '/api/portal/security-history', how: 'session' },
      /* The council's own menu: what they have renamed, added and arranged on
         the staff Navigation screen, so that none of it needs a new build of
         the resident app. A catalogue by definition — it is the same for every
         resident in the council and carries nobody's details — and it belongs
         on this table for exactly the reason the note above gives about
         catalogues: they are where a resident's details turn up when a shared
         query grows a column. It is also where a low-code LIST would turn up if
         one were ever let through, which is why residentnavtest.js refuses that
         at the designer, at this runtime, and in the database. */
      { m: 'GET', p: '/api/portal/nav', how: 'catalogue' },
      { m: 'POST', p: '/api/portal/notification-channels', how: 'session', body: { channel: 'email', enabled: true } },
      { m: 'GET', p: '/api/portal/notification-preferences', how: 'session' },
      { m: 'POST', p: '/api/portal/notification-preferences', how: 'session', body: { enabled: true } },
      { m: 'GET', p: '/api/portal/notifications', how: 'session' },
      { m: 'DELETE', p: '/api/portal/notifications/:id', how: 'idor', id: () => delivId },
      { m: 'POST', p: '/api/portal/notifications/:id/read', how: 'idor', id: () => delivId },
      { m: 'GET', p: '/api/portal/notifications/count', how: 'session' },
      { m: 'POST', p: '/api/portal/notifications/read-all', how: 'session' },
      /* ---- PARKING PERMITS -----------------------------------------------
       *
       * The two CATALOGUE rows are the council's own scheme: which parking
       * permits it issues, and which documents it accepts as proof of an
       * address. Both are the same answer for every resident and both are on the
       * council's website, so they are `catalogue` for the same reason the
       * request-type list is.
       *
       * Everything else is scoped to a PROPERTY ON THE RESIDENT'S OWN ACCOUNT or
       * to their own verification, and the IDOR sweep drives each one as a
       * second resident. The ones whose object is in the BODY rather than the
       * path are `session` here and covered by the body-forgery section below,
       * which is the shape this table already uses for lodging a permit.
       *
       * THE AREA LOOKUP IS THE ONE WORTH A SENTENCE. It answers "which parking
       * zone is this property in", which is published on the council's website,
       * and it is still scoped: this product's job is not to turn a council's
       * website into an API that walks every address in the municipality. */
      { m: 'GET', p: '/api/portal/parking/types', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/parking/document-kinds', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/parking/permits', how: 'session' },
      { m: 'GET', p: '/api/portal/parking/properties/:id/area', how: 'idor', id: () => prop.id },
      { m: 'GET', p: '/api/portal/parking/properties/:id/visitor-passes', how: 'idor', id: () => prop.id },
      { m: 'POST', p: '/api/portal/parking/assess', how: 'session', body: {} },   // + §22: propertyId in the body
      { m: 'POST', p: '/api/portal/parking/apply', how: 'session', body: {} },    // + §22: propertyId in the body
      { m: 'POST', p: '/api/portal/parking/visitor-passes', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/parking/permits/:id/vehicle', how: 'idor', id: () => permitA, body: { plate: 'HAX999', reason: 'taking it' } },
      /* Withdrawing somebody else's application would be a way to cancel a
         stranger's permit by guessing an id, so it is driven at A's permit as
         B exactly like the vehicle change above. */
      { m: 'POST', p: '/api/portal/parking/permits/:id/withdraw', how: 'idor', id: () => permitA, body: { reason: 'not mine' } },
      /* ASKING FOR A REPLACEMENT, both driven at A's permit as B. Each is a way
         into somebody else's permit: the quote would confirm that a guessed id
         is a real permit and name its type, and the replacement would both
         invalidate a stranger's permit and charge them for it. */
      { m: 'GET', p: '/api/portal/parking/permits/:id/replacement', how: 'idor', id: () => permitA },
      { m: 'POST', p: '/api/portal/parking/permits/:id/replace', how: 'idor', id: () => permitA, body: { reason: 'lost' } },
      /* The two verification routes. Driven at A's OWN pending verification,
         which is the object the ownership check is about: a resident who could
         attach a document to, or guess the posted code of, somebody else's
         application has both a way into a stranger's assessment and a way to
         spend their five code attempts. */
      { m: 'POST', p: '/api/portal/parking/verifications/:id/evidence', how: 'idor', id: () => parkVerA, body: { kind: 'UTILITY' } },
      { m: 'POST', p: '/api/portal/parking/verifications/:id/code', how: 'idor', id: () => parkVerA, body: { code: '123456' } },
      { m: 'POST', p: '/api/portal/parking/visitor-passes/:id/cancel', how: 'idor', id: () => visitorDayA },
      /* IDENTITY. The offer route carries no id and returns what THIS council
         has configured plus whatever check the signed-in resident already has,
         so it is a session route; there is no object of somebody else's to point
         it at. The check route is the same: the subject of a check is always the
         resident making it, which is the one thing about this feature that must
         never be parameterised. */
      { m: 'GET', p: '/api/portal/parking/identity', how: 'session' },
      { m: 'POST', p: '/api/portal/parking/identity/check', how: 'session', body: { documentKind: 'simulated' } },
      /* The book sizes a permit type is sold in are the council's own price
         list, which is published on its website. */
      { m: 'GET', p: '/api/portal/parking/types/:id/books', how: 'catalogue', id: () => visitorTypeRow?.id },
      { m: 'GET', p: '/api/portal/permit-types', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/permits', how: 'session' },
      { m: 'POST', p: '/api/portal/permits', how: 'session', body: {} },   // + §22: propertyId in the body
      { m: 'GET', p: '/api/portal/permits/:id', how: 'idor', id: () => permitA },
      /* The two money routes on a permit. WHAT SOMEBODY OWES THE COUNCIL is a
         fact about them, so the read is swept exactly like the detail; and the
         write is swept because a payment route answering on any id would let a
         stranger put a card against a neighbour's permit, and learn what the fee
         was by reading the refusal. The POST carries a card deliberately: with
         the card left out it would be refused for the wrong reason (no card
         number) and the sweep would prove nothing about ownership. */
      /* The applicant's own edit. Driven against a permit of A's that is still
         INSIDE its edit window (see permitEditableA), so a refusal here is
         about ownership and not about the window having closed. A write that
         answered on any id would let a stranger rewrite what a neighbour had
         applied for, on a file an officer is holding. */
      { m: 'POST', p: '/api/portal/permits/:id', how: 'idor', id: () => permitEditableA, body: { description: 'rewritten by somebody else' } },
      /* Withdrawing somebody else's application. Driven against the permit that
         is still an APPLICATION, so a refusal is about ownership rather than
         about the permit having been issued — the same trap as the edit above.
         A write that answered on any id would let a stranger cancel the permit
         a neighbour is waiting on, and the neighbour would find out when it did
         not arrive. */
      { m: 'POST', p: '/api/portal/permits/:id/withdraw', how: 'idor', id: () => permitEditableA, body: { reason: 'withdrawn by somebody else' } },
      { m: 'GET', p: '/api/portal/permits/:id/fees', how: 'idor', id: () => permitA },
      /* ---- Penalty notices -------------------------------------------------
         The record a resident is least willing to have a stranger read, and the
         one a stranger would most like to pay off somebody else's account to
         see what it said. The list is scoped on the session; the three
         record-level routes are driven at a real served notice of A's with a
         charge against it, so a refusal is about OWNERSHIP rather than about
         the notice being a draft or having nothing owing on it. */
      { m: 'GET', p: '/api/portal/infringements', how: 'session' },
      { m: 'GET', p: '/api/portal/infringements/:id', how: 'idor', id: () => infringementA },
      { m: 'GET', p: '/api/portal/infringements/:id/fees', how: 'idor', id: () => infringementA },
      { m: 'POST', p: '/api/portal/infringements/:id/pay', how: 'idor', id: () => infringementA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      { m: 'POST', p: '/api/portal/permits/:id/pay', how: 'idor', id: () => permitA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* ---- Companion animals ----------------------------------------------
         An animal record carries a microchip number, which identifies the
         animal outside the council, and an address. The list is scoped on the
         session; the three record-level routes are driven at a real animal of
         A's carrying an UNPAID registration, so a refusal is about ownership
         rather than about there being nothing to pay.

         The two tables that are NOT here are not an omission. No resident route
         reads property.animal_incident, because an attack report names an
         injured person and very often a child, and none reads
         property.animal_impound, because an animal in a pound is a
         conversation to have with a person rather than a row to publish.
         db/animalstest.js asserts both against the service source. */
      { m: 'GET', p: '/api/portal/animals', how: 'session' },
      { m: 'GET', p: '/api/portal/animals/:id', how: 'idor', id: () => animalA },
      { m: 'GET', p: '/api/portal/animals/:id/fees', how: 'idor', id: () => animalA },
      { m: 'POST', p: '/api/portal/animals/:id/pay', how: 'idor', id: () => animalA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* ---- Regulatory orders and notices ----------------------------------
         An order is the record a neighbour dispute is fought over. It names the
         person ordered, the land, what the council found there, and very often
         it began with somebody's complaint. Every one of those is a reason a
         stranger would want to read one and a reason they must not.

         THE REPRESENTATION ROUTE IS THE ONE TO LOOK AT. It is a WRITE a
         stranger could use to put words on a neighbour's statutory matter, in
         the neighbour's name, inside the period the council has to consider
         them in. Driven at a real order of A's whose period is still open, so a
         refusal is about OWNERSHIP rather than about the period having closed.

         The source service request is on the fixture deliberately: this sweep
         is what proves a stranger cannot reach it either. */
      { m: 'GET', p: '/api/portal/orders', how: 'session' },
      { m: 'GET', p: '/api/portal/orders/:id', how: 'idor', id: () => orderA },
      { m: 'GET', p: '/api/portal/orders/:id/fees', how: 'idor', id: () => orderA },
      { m: 'POST', p: '/api/portal/orders/:id/representations', how: 'idor', id: () => orderA,
        body: { detail: 'Written onto somebody else’s matter.' } },
      { m: 'POST', p: '/api/portal/orders/:id/pay', how: 'idor', id: () => orderA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* ---- Regulated premises ----------------------------------------------
         A rating is the one record in this product a business's COMPETITOR has
         a motive to read, and "no grade with a critical failure" is the most
         damaging sentence a council writes about anybody's kitchen. The
         findings are projected to the proprietor on purpose — the officer left
         the report on the premises — which makes the ownership check the whole
         of the control, and that is what this sweeps.

         THE REVIEW ROUTE IS THE ONE TO LOOK AT. It is a WRITE a stranger could
         use to put a submission on a neighbour's score, in the neighbour's
         name, inside the window the council has to answer in. Driven at a real
         premises of A's inspected yesterday and carrying a live rating, so a
         refusal is about OWNERSHIP rather than about the window having closed
         or there being no score to review. */
      { m: 'GET', p: '/api/portal/premises', how: 'session' },
      { m: 'GET', p: '/api/portal/premises/:id', how: 'idor', id: () => premisesA },
      { m: 'GET', p: '/api/portal/premises/:id/fees', how: 'idor', id: () => premisesA },
      { m: 'POST', p: '/api/portal/premises/:id/review', how: 'idor', id: () => premisesA,
        body: { ground: 'total_score', submission: 'Written onto somebody else’s score.' } },
      { m: 'POST', p: '/api/portal/premises/:id/pay', how: 'idor', id: () => premisesA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* ---- Sundry invoices -------------------------------------------------
         A SUNDRY ACCOUNT IS SOMEBODY'S FINANCIAL POSITION, which is a different
         kind of exposure from the rest of this sweep: what a stranger learns is
         what a business owes the council, how long it has owed it, and that it
         has asked to pay by instalments because it cannot pay at once. A
         competitor would like all three.

         AND THE TWO WRITES ARE WORSE THAN THE READS. A stranger who could query
         somebody else's invoice would stop the council chasing a debt that is
         not theirs. One who could ASK FOR AN ARRANGEMENT on another account
         would take that debtor out of the recovery run and put a proposal in
         their name on an officer's desk. Both are driven here at a real debtor
         of A's, with the council's portal switches turned ON in the fixture, so
         a refusal is about OWNERSHIP rather than about the council not taking
         these through the app.

         The card route is swept like every other: it is a route somebody will
         try card numbers against, and it must not be reachable for an account
         that is not the caller's. */
      { m: 'GET', p: '/api/portal/invoices', how: 'session' },
      { m: 'GET', p: '/api/portal/invoices/:id', how: 'idor', id: () => arInvoiceA },
      { m: 'GET', p: '/api/portal/invoices/accounts/:debtorId/fees', how: 'idor', id: () => arDebtorA },
      { m: 'GET', p: '/api/portal/invoices/accounts/:debtorId/statement', how: 'idor', id: () => arDebtorA },
      { m: 'POST', p: '/api/portal/invoices/:id/query', how: 'idor', id: () => arInvoiceA,
        body: { question: 'Written onto somebody else’s invoice.' } },
      { m: 'POST', p: '/api/portal/invoices/accounts/:debtorId/arrangement', how: 'idor', id: () => arDebtorA,
        body: { instalmentAmount: 50, frequency: 'fortnightly', firstDueOn: '2027-01-15' } },
      { m: 'POST', p: '/api/portal/invoices/accounts/:debtorId/pay', how: 'idor', id: () => arDebtorA,
        body: { amount: 10, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* ---- Swimming pools and fire safety ---------------------------------
         THE POOL READS ARE THE ONES TO LOOK AT FIRST, and not because of the
         money: there is none on them. A stranger who can read this record
         learns an address, that the barrier there does not comply, exactly how
         it does not comply, and that the council has given the owner until a
         date to fix it. That is the location of a back yard a child can get
         into. A's pool is driven here with a real notice and a real
         significant-risk finding on it, so a refusal is about OWNERSHIP rather
         than about there being nothing on the file to leak.

         THE LODGEMENT ROUTE IS THE WRITE. A stranger could put a fire safety
         statement onto somebody else's building, in somebody else's name, with
         a practitioner nobody engaged — and the owner would then be told their
         statement had arrived. Driven at a real building of A's that carries a
         schedule, with the council's portal-lodgement switch turned ON in the
         fixture, so the refusal cannot be the switch answering instead of the
         ownership check. */
      { m: 'GET', p: '/api/portal/pools', how: 'session' },
      { m: 'GET', p: '/api/portal/pools/:id', how: 'idor', id: () => poolA },
      { m: 'GET', p: '/api/portal/fire-safety', how: 'session' },
      { m: 'GET', p: '/api/portal/fire-safety/:id', how: 'idor', id: () => fireA },
      { m: 'POST', p: '/api/portal/fire-safety/:id/statements', how: 'idor', id: () => fireA,
        body: {
          kind: 'annual', practitionerName: 'A stranger’s practitioner',
          practitionerAccreditation: 'FSP-NOT-YOURS', signedByName: 'A stranger',
          signedCapacity: 'owner', measureIds: [fireMeasureA],
        } },
      /* ---- Development applications ---------------------------------------
         The record with more of OTHER people's information on it than anything
         else a resident can open: an objector by name, another authority's
         advice, an officer's reading of both. The resident endpoints project
         rather than filter, and every one of them is swept here. */
      { m: 'GET', p: '/api/portal/development-applications', how: 'session' },
      { m: 'GET', p: '/api/portal/development-applications/:id', how: 'idor', id: () => daA },
      { m: 'GET', p: '/api/portal/development-applications/:id/fees', how: 'idor', id: () => daA },
      /* What the developer contribution on their own consent paid for: the
         indexed amount payable today, and the works schedule of the plan it was
         levied under. An IDOR sweep because it names an application by id — the
         contribution levied on somebody else's consent, and what their
         subdivision is being made to fund, is theirs. The plan's own POSITION is
         withheld from every caller, which db/contributionstest.js asserts. */
      { m: 'GET', p: '/api/portal/development-applications/:id/contributions', how: 'idor', id: () => daA },
      { m: 'POST', p: '/api/portal/development-applications/:id/pay', how: 'idor', id: () => daA,
        body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      /* The claim route takes a REFERENCE rather than an id, so it is not an
         IDOR sweep: there is no identifier to substitute. It is session-scoped
         and its own refusal is the same sentence whatever the reason, which
         db/portaltest.js asserts by comparing the two messages. */
      { m: 'POST', p: '/api/portal/development-applications/track', how: 'session', body: { reference: 'SECDA-1' } },
      /* Taking it back off. An IDOR sweep because it names an application by id:
         a stranger naming somebody else's must be refused, or the route is a way
         to detach a neighbour from the application they are following and have
         them stop being told about it. */
      { m: 'POST', p: '/api/portal/development-applications/:id/untrack', how: 'idor', id: () => daA },
      /* Where the state's lodgement portal is. A council address, the same for
         everybody, carrying nothing about anybody. */
      { m: 'GET', p: '/api/portal/planning/lodgement', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/properties', how: 'session' },
      { m: 'GET', p: '/api/portal/properties/:id', how: 'idor', id: () => prop.id },
      /* A bin day is not a secret. WHICH ADDRESSES ARE ON AN ACCOUNT is, and an
         endpoint that answered for any property id would be a way to ask it one
         address at a time. So it is swept like every other identifier-bearing
         route: a stranger naming A's property gets a refusal, not a calendar. */
      { m: 'GET', p: '/api/portal/properties/:id/collections', how: 'idor', id: () => prop.id },
      { m: 'GET', p: '/api/portal/property-claims', how: 'session' },
      { m: 'POST', p: '/api/portal/property-claims', how: 'session', body: { addressText: '1 C Street' } },
      /* Linking a property yourself (0325). The list and the add are the
         resident's own (an address the register cannot place becomes a claim, as
         '1 C Street' does here). The three that name a property are swept: a
         stranger naming A's property must not be able to prove A's rates notice,
         relabel A's link or remove it. A holds that property on the council's own
         record, so even A gets a refusal from these three; the stranger's is a
         404 because the link is not theirs, which is the refusal that matters. */
      { m: 'GET', p: '/api/portal/property-links', how: 'session' },
      { m: 'POST', p: '/api/portal/property-links', how: 'session', body: { addressText: '1 C Street', relationship: 'tenant' } },
      { m: 'POST', p: '/api/portal/property-links/:propertyId/verify-rates', how: 'idor', id: () => prop.id, body: { assessmentNumber: 'X1', noticeAmount: '1.00' } },
      { m: 'PATCH', p: '/api/portal/property-links/:propertyId', how: 'idor', id: () => prop.id, body: { relationship: 'owner' } },
      { m: 'DELETE', p: '/api/portal/property-links/:propertyId', how: 'idor', id: () => prop.id },
      { m: 'GET', p: '/api/portal/push/config', how: 'session' },
      // A stranger naming another resident's device id is answered "removed: 0",
      // not refused — the DELETE is scoped by customer in its WHERE clause, so it
      // matches nothing. That is a safe 200 and the sweep is told so explicitly;
      // it still asserts A's device survived.
      { m: 'DELETE', p: '/api/portal/push/devices/:id', how: 'idor', id: () => pushDeviceA, allow2xx: 'scoped by customer_id in the WHERE clause: it removes nothing' },
      { m: 'POST', p: '/api/portal/push/subscribe', how: 'session', body: { endpoint: 'https://push.example.test/securityC-device', keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } } },
      { m: 'POST', p: '/api/portal/push/unsubscribe', how: 'session', body: { endpoint: 'https://push.example.test/securityC-device' } },
      // The store app's equivalents of subscribe/unsubscribe. Both take the
      // customer from the session and never from the body, so a stranger holding
      // a session can only ever register or remove their OWN installation — the
      // same classification, and the same reason, as the two above.
      { m: 'POST', p: '/api/portal/push/register-device', how: 'session', body: { transport: 'apns', token: 'a'.repeat(64), deviceClass: 'iphone' } },
      { m: 'POST', p: '/api/portal/push/unregister-device', how: 'session', body: { token: 'a'.repeat(64) } },
      { m: 'GET', p: '/api/portal/rates-payment-options', how: 'session' },
      { m: 'POST', p: '/api/portal/rates-payments', how: 'idor', body: () => ({ assessmentId: asmt.id, amount: 5, ...CARD }) },
      { m: 'GET', p: '/api/portal/rates-receipts', how: 'session' },
      /* `session`, and it takes NO identifier — which is the whole reason it is
         classified this way rather than as an `idor` row without a resolver. It
         is a badge count over the signed-in resident's own receipts, exactly like
         /api/portal/notifications/count above: nothing in the path or the body
         names an object, so there is no other resident's object to point it at,
         and the attack on it is "does it count somebody else's receipts", which
         is what the `session` sweep drives it as — walked as resident C, who has
         no receipts at all, with the whole response searched for anything of
         resident A's.

         Read the note on the councillor pack rows above before adding anything
         near this one. The failure recorded there was an entry whose path carried
         a :param and which supplied no `id`: the IDOR sweep filtered it out, the
         route walk asked for the literal string ":id" and got a 404 so the
         handler never ran, and the guard that checks "every route said to carry
         an identifier really does" only looks at entries that HAVE one. This row
         cannot be that shape — its path has no colon in it — and it is driven on
         every run rather than merely counted. */
      { m: 'GET', p: '/api/portal/rates-receipts/count', how: 'session' },
      { m: 'GET', p: '/api/portal/rates-receipts/:id', how: 'idor', id: () => receiptA },
      { m: 'POST', p: '/api/portal/register', how: 'auth' },
      { m: 'GET', p: '/api/portal/screens', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/screens/:key', how: 'catalogue', id: () => screenKey },
      { m: 'POST', p: '/api/portal/screens/:key/submit', how: 'shared', id: () => screenKey, body: {} },
      { m: 'GET', p: '/api/portal/service-request-types', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/service-request-types/:id/fields', how: 'catalogue', id: () => pubType.id },
      { m: 'GET', p: '/api/portal/service-request-types/:id/location-types', how: 'catalogue', id: () => pubType.id },
      /* `catalogue`: the council's own statement about which OTHER organisation
         looks after a problem it does not take. It returns nothing about any
         person — an organisation's name, what it looks after, and the fault
         numbers printed on the side of its vans — and it is the same answer for
         every resident of the council, which is what `catalogue` means here. It
         still needs a session, like the rest of the catalogue, and section 1b
         below walks what it must never include. */
      { m: 'GET', p: '/api/portal/service-request-types/:id/authorities', how: 'catalogue', id: () => refType.id },
      { m: 'GET', p: '/api/portal/service-requests', how: 'session' },
      { m: 'POST', p: '/api/portal/service-requests', how: 'session', body: {} },   // + §22: propertyId and a draft id in the body
      { m: 'DELETE', p: '/api/portal/service-requests/:id', how: 'idor', id: () => reqA },
      // B corroborated this request in section 3, so it IS on B's list and B is
      // entitled to open it — de-identified. Section 18 walks every field of what
      // they get. The second pass below, as a resident with no relationship to A
      // at all, still requires a refusal.
      { m: 'GET', p: '/api/portal/service-requests/:id', how: 'idor', id: () => reqA, corroboratorMayRead: 'B added their own report to this one in section 3' },
      { m: 'POST', p: '/api/portal/service-requests/:id/comments', how: 'idor', id: () => reqA, body: { body: 'writing on your record' } },
      { m: 'POST', p: '/api/portal/service-requests/:id/corroborate', how: 'idor', id: () => reqA, body: () => ({ typeId: pubType.id, propertyId: prop.id }) },
      { m: 'POST', p: '/api/portal/service-requests/:id/feedback', how: 'idor', id: () => reqA, body: { service: 1 } },
      { m: 'GET', p: '/api/portal/service-requests/:id/photo', how: 'idor', id: () => reqA },
      { m: 'POST', p: '/api/portal/service-requests/ai-create', how: 'session', body: { text: 'a pothole somewhere' } },
      { m: 'POST', p: '/api/portal/service-requests/ai-extract', how: 'session', body: { text: 'a pothole somewhere' } },
      /* Build 27: reads the resident's own photo; holds nothing about anybody else (mlr27test section 3). */
      { m: 'POST', p: '/api/portal/service-requests/photo-read', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/service-requests/check-duplicates', how: 'session', body: () => ({ typeId: pubType.id, location: propRow?.formatted_address }) },   // + §22: propertyId in the body
      { m: 'GET', p: '/api/portal/service-requests/drafts', how: 'session' },
      { m: 'GET', p: '/api/portal/summary', how: 'session' },
      { m: 'POST', p: '/api/portal/surveys/:id/respond', how: 'shared', id: () => surveyId, body: { answers: {} } },
      { m: 'POST', p: '/api/portal/venue-availability', how: 'catalogue', body: {} },
      { m: 'GET', p: '/api/portal/venue-bookings', how: 'session' },
      { m: 'POST', p: '/api/portal/venue-bookings', how: 'session', body: {} },   // + §22: propertyId in the body
      { m: 'GET', p: '/api/portal/venue-bookings/:id', how: 'idor', id: () => vbId },
      /* ---- Event tickets ---------------------------------------------------
         What is on sale is the same for every resident (catalogue). An order,
         a ticket, a credit and a season pass are the resident's own: the lists
         are scoped on the session, and every route naming one is driven at A's
         real order, ticket and pass, with a card on the payment so a refusal is
         about ownership and not about a missing card. The return and quote
         routes take ticket ids in the body, so they are swept as the session
         with A's ticket in the body. */
      { m: 'GET', p: '/api/portal/ticket-events', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/ticket-events/:id', how: 'catalogue', id: () => tkEventA },
      { m: 'GET', p: '/api/portal/ticket-seasons', how: 'catalogue' },
      /* Complaints and feedback (CRM-02): the list is the session's own, the
         categories are the council's public catalogue, and one complaint is
         reachable only by the resident who lodged it. */
      { m: 'POST', p: '/api/portal/assistant', how: 'session', body: { message: 'hello' } },
      { m: 'GET', p: '/api/portal/assistant/:id', how: 'idor', id: () => convA },
      /* Council services (14a): the services offered are the council's
         catalogue; a resident's own services and applications are the session's. */
      { m: 'GET', p: '/api/portal/council-services/types', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/council-services/types/:id/availability', how: 'catalogue', id: () => csvcType?.id },
      { m: 'GET', p: '/api/portal/council-services/mine', how: 'session' },
      { m: 'POST', p: '/api/portal/council-services/apply', how: 'session', body: { typeId: NOBODY, details: {} } },
      /* Applying from Animals, My pool, My premises and Fire safety (16a): the
         choices and the list are the session's own, and only the resident who
         made an application can withdraw it. */
      { m: 'GET', p: '/api/portal/resident-applications/options', how: 'session' },
      { m: 'GET', p: '/api/portal/resident-applications', how: 'session' },
      { m: 'POST', p: '/api/portal/resident-applications', how: 'session', body: { kind: 'animal', details: { species: 'dog', name: 'C dog' }, addressText: '1 C Street' } },
      { m: 'POST', p: '/api/portal/resident-applications/:id/withdraw', how: 'idor', id: () => resAppA },
      /* My land titles (17a): the titles, dealings and searches are the
         session's own; only the lodger can withdraw a dealing. */
      { m: 'GET', p: '/api/portal/land-titles/mine', how: 'session' },
      { m: 'GET', p: '/api/portal/land-titles/fees', how: 'session' },
      { m: 'GET', p: '/api/portal/land-titles/dealings', how: 'session' },
      { m: 'POST', p: '/api/portal/land-titles/dealings', how: 'session', body: () => ({ titleId: ltTitleA, kind: 'caveat', partyName: 'C' }) },
      { m: 'POST', p: '/api/portal/land-titles/dealings/:id/withdraw', how: 'idor', id: () => ltDealingA },
      { m: 'GET', p: '/api/portal/land-titles/searches', how: 'session' },
      { m: 'POST', p: '/api/portal/land-titles/searches', how: 'session', body: { titleRef: 'SEC Portion 1' } },
      /* My vehicles (18a): the session's own; a quote or renewal on A's vehicle by anyone else is refused. */
      { m: 'GET', p: '/api/portal/vehicles', how: 'session' },
      { m: 'GET', p: '/api/portal/vehicles/:id/quote', how: 'idor', id: () => mvA },
      { m: 'POST', p: '/api/portal/vehicles/:id/renew', how: 'idor', id: () => mvA, body: { termMonths: 12 } },
      /* My licence (18b): the session's own licence only; renewing acts on the session's licence, never one named in the request. */
      { m: 'GET', p: '/api/portal/permits/:id/review', how: 'idor', id: () => permRefusedA },
      { m: 'POST', p: '/api/portal/permits/:id/review', how: 'idor', id: () => permRefusedA, body: { grounds: 'A probe that should never be accepted for someone else.' } },
      { m: 'POST', p: '/api/portal/permit-reviews/:id/withdraw', how: 'idor', id: () => reviewA },
      { m: 'GET', p: '/api/portal/bonds', how: 'session' },
      { m: 'GET', p: '/api/portal/language', how: 'session' },
      { m: 'POST', p: '/api/portal/language', how: 'session', body: { language: 'en' } },
      { m: 'GET', p: '/api/portal/animal-requests', how: 'session' },
      { m: 'POST', p: '/api/portal/animals/:id/requests', how: 'idor', id: () => animalA21d, body: { kind: 'microchip', microchipNumber: '900000000000002' } },
      { m: 'POST', p: '/api/portal/animal-requests/:id/withdraw', how: 'idor', id: () => animalReqA },
      { m: 'POST', p: '/api/portal/animal-requests/:id/accept', how: 'idor', id: () => animalReqA },
      { m: 'POST', p: '/api/portal/animal-requests/:id/decline', how: 'idor', id: () => animalReqA },
      { m: 'GET', p: '/api/portal/animals/:id/permit-renewal', how: 'idor', id: () => animalA21d },
      { m: 'POST', p: '/api/portal/animals/:id/permit-renewal', how: 'idor', id: () => animalA21d },
      { m: 'GET', p: '/api/portal/assisted-bins', how: 'session' },
      { m: 'POST', p: '/api/portal/assisted-bins', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/assisted-bins/:id/withdraw', how: 'idor', id: () => assistedA },
      { m: 'GET', p: '/api/portal/personal-info', how: 'session' },
      { m: 'POST', p: '/api/portal/personal-info', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/personal-info/:id/withdraw', how: 'idor', id: () => pi24A },
      { m: 'GET', p: '/api/portal/fire-safety/:id/time-requests', how: 'idor', id: () => fsb24A },
      { m: 'POST', p: '/api/portal/fire-safety/:id/time-requests', how: 'idor', id: () => fsb24A, body: { kind: 'extension', reason: 'Probing another owner building', untilDate: '2099-01-01' } },
      { m: 'POST', p: '/api/portal/fire-time/:id/withdraw', how: 'idor', id: () => ft24A },
      { m: 'GET', p: '/api/portal/permits/:id/inspections', how: 'idor', id: () => permit24A },
      { m: 'POST', p: '/api/portal/permits/:id/final-inspection', how: 'idor', id: () => permit24A },
      { m: 'GET', p: '/api/portal/permit-inspections/:id/certificate', how: 'idor', id: () => insp24A },
      { m: 'GET', p: '/api/portal/rating-category', how: 'session' },
      { m: 'POST', p: '/api/portal/rating-category', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/rating-category/:id/withdraw', how: 'idor', id: () => rc24A },
      { m: 'GET', p: '/api/portal/rate-rebates', how: 'session' },
      { m: 'POST', p: '/api/portal/rate-rebates', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/rate-rebates/:id/withdraw', how: 'idor', id: () => ra24A },
      { m: 'GET', p: '/api/portal/bin-requests', how: 'session' },
      { m: 'POST', p: '/api/portal/bin-requests', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/bin-requests/:id/withdraw', how: 'idor', id: () => bin24A },
      { m: 'GET', p: '/api/portal/nature-strip', how: 'session' },
      { m: 'POST', p: '/api/portal/nature-strip', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/nature-strip/:id/withdraw', how: 'idor', id: () => ns24A },
      { m: 'GET', p: '/api/portal/speak', how: 'session' },
      { m: 'POST', p: '/api/portal/speak', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/speak/:id/withdraw', how: 'idor', id: () => spkRegA },
      { m: 'GET', p: '/api/portal/get-involved', how: 'session' },
      { m: 'POST', p: '/api/portal/get-involved/volunteer', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/get-involved/volunteer/:id/withdraw', how: 'idor', id: () => volAppA },
      { m: 'POST', p: '/api/portal/get-involved/plaque', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/get-involved/plaque/:id/withdraw', how: 'idor', id: () => plaqueNomA },
      { m: 'GET', p: '/api/portal/impounded', how: 'session' },
      { m: 'POST', p: '/api/portal/impounded/:id/claim', how: 'idor', id: () => impoundA, body: { detail: 'A probe that should never be accepted for someone else.' } },
      { m: 'POST', p: '/api/portal/vehicle-surrenders', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/vehicle-surrenders/:id/withdraw', how: 'idor', id: () => vehSurrA },
      { m: 'GET', p: '/api/portal/claims', how: 'session' },
      { m: 'POST', p: '/api/portal/claims', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/claims/:id/withdraw', how: 'idor', id: () => councilClaimA },
      { m: 'GET', p: '/api/portal/property-info/certificates', how: 'session' },
      { m: 'POST', p: '/api/portal/property-info/certificates', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/property-info/certificates/:id/cancel', how: 'idor', id: () => certOrderA },
      { m: 'GET', p: '/api/portal/property-info/certificates/:id/document', how: 'idor', id: () => certOrderA },
      { m: 'GET', p: '/api/portal/property-info/numbering', how: 'session' },
      { m: 'POST', p: '/api/portal/property-info/numbering', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/property-info/numbering/:id/withdraw', how: 'idor', id: () => numberingA },
      { m: 'GET', p: '/api/portal/information-access', how: 'session' },
      { m: 'POST', p: '/api/portal/information-access', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/information-access/:id/review', how: 'idor', id: () => gipaA, body: { grounds: 'A probe that should never be accepted for someone else.' } },
      { m: 'POST', p: '/api/portal/information-access/:id/withdraw', how: 'idor', id: () => gipaA },
      { m: 'POST', p: '/api/portal/bonds/:id/claim', how: 'idor', id: () => holdingA, body: {} },
      { m: 'POST', p: '/api/portal/bond-claims/:id/withdraw', how: 'idor', id: () => bondClaimA },
      { m: 'GET', p: '/api/portal/grants', how: 'session' },
      { m: 'POST', p: '/api/portal/grants/organisations', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/grants/applications', how: 'session', body: {} },
      { m: 'GET', p: '/api/portal/grants/rounds/:id/form', how: 'catalogue', id: () => cgRoundA },
      { m: 'GET', p: '/api/portal/grants/rounds/:id/check', how: 'idor', id: () => cgRoundA, q: `organisationId=${cgOrgA}` },
      { m: 'POST', p: '/api/portal/grants/organisations/:id', how: 'idor', id: () => cgOrgA, body: { phone: '0000' } },
      { m: 'POST', p: '/api/portal/grants/organisations/:id/members', how: 'idor', id: () => cgOrgA, body: { email: 'probe@example.test' } },
      { m: 'POST', p: '/api/portal/grants/organisations/:id/members/:memberId/remove', how: 'idor', id: () => cgOrgA },
      { m: 'POST', p: '/api/portal/grants/invitations/:id/accept', how: 'idor', id: () => cgMemberA },
      { m: 'GET', p: '/api/portal/grants/applications/:id', how: 'idor', id: () => cgAppA },
      { m: 'POST', p: '/api/portal/grants/applications/:id', how: 'idor', id: () => cgAppA, body: { summary: 'probe' } },
      { m: 'POST', p: '/api/portal/grants/applications/:id/documents', how: 'idor', id: () => cgAppA, body: { docType: 'other', document: { dataBase64: 'JVBERi0=', contentType: 'application/pdf', filename: 'probe.pdf' } } },
      { m: 'POST', p: '/api/portal/grants/applications/:id/documents/:docId/remove', how: 'idor', id: () => cgAppA },
      { m: 'POST', p: '/api/portal/grants/applications/:id/submit', how: 'idor', id: () => cgAppA },
      { m: 'POST', p: '/api/portal/grants/applications/:id/withdraw', how: 'idor', id: () => cgAppA },
      { m: 'POST', p: '/api/portal/grants/awards/:id/accept', how: 'idor', id: () => cgAwardA },
      { m: 'POST', p: '/api/portal/grants/awards/:id/reports', how: 'idor', id: () => cgAwardA, body: { kind: 'progress', body: 'probe' } },
      { m: 'GET', p: '/api/portal/sportsgrounds', how: 'session' },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications', how: 'session', body: {} },
      { m: 'GET', p: '/api/portal/sportsgrounds/applications/:id', how: 'idor', id: () => sgAppA },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications/:id', how: 'idor', id: () => sgAppA, body: { clubName: 'probe' } },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications/:id/documents', how: 'idor', id: () => sgAppA, body: { docType: 'other', document: { dataBase64: 'JVBERi0=', contentType: 'application/pdf', filename: 'probe.pdf' } } },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications/:id/documents/:docId/remove', how: 'idor', id: () => sgAppA },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications/:id/submit', how: 'idor', id: () => sgAppA },
      { m: 'POST', p: '/api/portal/sportsgrounds/applications/:id/withdraw', how: 'idor', id: () => sgAppA },
      { m: 'GET', p: '/api/portal/library', how: 'session' },
      { m: 'POST', p: '/api/portal/library/check', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/library/loans', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/library/loans/:id/cancel', how: 'idor', id: () => libLoanA },
      { m: 'GET', p: '/api/portal/signing', how: 'session' },
      { m: 'GET', p: '/api/portal/signing/:id', how: 'idor', id: () => signReqA },
      { m: 'POST', p: '/api/portal/signing/:id/sign', how: 'idor', id: () => signReqA, body: { agree: true, method: 'typed', typedName: 'Probe Person' } },
      { m: 'POST', p: '/api/portal/signing/:id/decline', how: 'idor', id: () => signReqA, body: { reason: 'probe' } },
      { m: 'GET', p: '/api/portal/forms/:key/draft', how: 'session', id: () => formKeyA },
      { m: 'POST', p: '/api/portal/forms/:key/draft', how: 'session', id: () => formKeyA, body: { data: {} } },
      { m: 'POST', p: '/api/portal/forms/:key/draft/clear', how: 'session', id: () => formKeyA, body: {} },
      { m: 'POST', p: '/api/portal/forms/:key/events', how: 'session', id: () => formKeyA, body: { sessionId: '00000000-0000-4000-8000-000000000045', events: [{ event: 'view' }] } },
      { m: 'GET', p: '/api/portal/surveys', how: 'session' },
      { m: 'POST', p: '/api/portal/surveys/:id/start', how: 'catalogue', id: () => svyA, body: {} },
      { m: 'POST', p: '/api/portal/surveys/invitations/:token/start', how: 'idor', id: () => svyInvA, body: {} },
      { m: 'GET', p: '/api/portal/surveys/responses/:resume', how: 'idor', id: () => svyRespA },
      { m: 'POST', p: '/api/portal/surveys/responses/:resume/page', how: 'idor', id: () => svyRespA, body: { pageId: 'x', answers: { Q1: 'probe' } } },
      { m: 'GET', p: '/api/portal/enterprise-services', how: 'session' },
      { m: 'GET', p: '/api/portal/enterprise-services/calls', how: 'catalogue' },
      { m: 'POST', p: '/api/portal/enterprise-services/calls/:id/consignments', how: 'session', id: () => ltrCallA, body: { description: 'probe', tonnes: 1, cubicMetres: 1 } },
      { m: 'POST', p: '/api/portal/enterprise-services/consignments/:id/cancel', how: 'idor', id: () => ltrConsA },
      { m: 'POST', p: '/api/portal/enterprise-services/radio/quote', how: 'catalogue', body: {} },
      { m: 'POST', p: '/api/portal/enterprise-services/radio', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/enterprise-services/radio/:id/cancel', how: 'idor', id: () => radioA },
      { m: 'GET', p: '/api/portal/enterprises', how: 'session' },
      { m: 'GET', p: '/api/portal/enterprises/:outlet/catalogue', how: 'catalogue', id: () => 'timber_plant' },
      { m: 'POST', p: '/api/portal/enterprises/accounts', how: 'session', body: { outletCode: 'timber_plant', businessName: 'Probe' } },
      { m: 'POST', p: '/api/portal/enterprises/orders', how: 'session', body: { outletCode: 'timber_plant', lines: [] } },
      { m: 'POST', p: '/api/portal/enterprises/orders/:id/cancel', how: 'idor', id: () => entOrdA },
      { m: 'GET', p: '/api/portal/workers-comp', how: 'session' },
      { m: 'POST', p: '/api/portal/workers-comp/policies/:id/declare', how: 'idor', id: () => wcPolA, body: { declaredWages: 1 } },
      { m: 'POST', p: '/api/portal/workers-comp/claims', how: 'session', body: { employerRef: 'WCESEC1', injuryDate: '2020-01-01', injury: 'probe' } },
      { m: 'GET', p: '/api/portal/business', how: 'session' },
      { m: 'GET', p: '/api/portal/business/name-available', how: 'session' },
      { m: 'POST', p: '/api/portal/business/names', how: 'session', body: { name: 'Session Probe Name', entityType: 'individual' } },
      { m: 'POST', p: '/api/portal/business/names/:id/renew', how: 'idor', id: () => bnA, body: { termYears: 3 } },
      { m: 'POST', p: '/api/portal/business/licences/:id/renew', how: 'idor', id: () => liqA },
      { m: 'GET', p: '/api/portal/licence', how: 'session' },
      { m: 'GET', p: '/api/portal/licence/quote', how: 'session' },
      { m: 'POST', p: '/api/portal/licence/renew', how: 'session', body: { termYears: 5 } },
      { m: 'GET', p: '/api/portal/complaints', how: 'session' },
      { m: 'POST', p: '/api/portal/complaints', how: 'session', body: { kind: 'suggestion', subject: 'C suggestion' } },
      { m: 'GET', p: '/api/portal/complaints/categories', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/complaints/:id', how: 'idor', id: () => cfA },
      { m: 'POST', p: '/api/portal/complaints/:id/info', how: 'idor', id: () => cfA, body: { body: 'hijack' } },
      { m: 'GET', p: '/api/portal/ticket-orders', how: 'session' },
      { m: 'POST', p: '/api/portal/ticket-orders', how: 'session', body: {} },
      { m: 'GET', p: '/api/portal/ticket-orders/:id', how: 'idor', id: () => tkOrderA },
      { m: 'POST', p: '/api/portal/ticket-orders/:id/pay', how: 'idor', id: () => tkOrderA, body: { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' } },
      { m: 'POST', p: '/api/portal/ticket-orders/:id/cancel', how: 'idor', id: () => tkOrderA },
      { m: 'GET', p: '/api/portal/ticket-credits', how: 'session' },
      { m: 'POST', p: '/api/portal/ticket-refund-quote', how: 'session', body: () => ({ ticketIds: [tkTicketA] }) },
      { m: 'POST', p: '/api/portal/ticket-refunds', how: 'session', body: () => ({ ticketIds: [tkTicketA], mode: 'credit' }) },
      { m: 'GET', p: '/api/portal/tickets/:id/apple-wallet', how: 'idor', id: () => tkTicketA },
      { m: 'GET', p: '/api/portal/tickets/:id/google-wallet', how: 'idor', id: () => tkTicketA },
      { m: 'POST', p: '/api/portal/season-passes/:id/redeem', how: 'idor', id: () => tkPassA, body: () => ({ eventId: tkEventA }) },
      { m: 'GET', p: '/api/portal/venue-carts', how: 'session' },
      { m: 'GET', p: '/api/portal/venue-carts/:id', how: 'idor', id: () => cartA },
      { m: 'POST', p: '/api/portal/venue-carts', how: 'session', body: { items: [] } },
      { m: 'GET', p: '/api/portal/venue-bookings/:id/changes', how: 'idor', id: () => vbId },
      { m: 'POST', p: '/api/portal/venue-bookings/:id/changes', how: 'idor', id: () => vbId, body: { changeType: 'attendees', attendees: 5 } },
      { m: 'GET', p: '/api/portal/venue-bookings/:id/terms', how: 'idor', id: () => vbId },
      { m: 'GET', p: '/api/portal/programs', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/program-participants', how: 'session' },
      { m: 'POST', p: '/api/portal/program-participants', how: 'session', body: {} },
      { m: 'GET', p: '/api/portal/program-registrations', how: 'session' },
      { m: 'POST', p: '/api/portal/program-registrations', how: 'session', body: {} },
      { m: 'POST', p: '/api/portal/program-registrations/:id/accept', how: 'idor', id: () => progRegA },
      { m: 'POST', p: '/api/portal/program-registrations/:id/decline', how: 'idor', id: () => progRegA },
      { m: 'POST', p: '/api/portal/program-registrations/:id/cancel', how: 'idor', id: () => progRegA },
      { m: 'POST', p: '/api/portal/venue-bookings/:id/cancel', how: 'idor', id: () => vbId },
      { m: 'POST', p: '/api/portal/venue-bookings/:id/confirm-hold', how: 'idor', id: () => vbId },
      { m: 'POST', p: '/api/portal/venue-bookings/:id/edit', how: 'idor', id: () => vbId, body: { eventName: 'hijack' } },
      { m: 'GET', p: '/api/portal/venue-bookings/:id/fees', how: 'idor', id: () => vbId },
      { m: 'POST', p: '/api/portal/venue-bookings/:id/pay', how: 'idor', id: () => vbId, body: CARD },
      { m: 'POST', p: '/api/portal/venue-costs', how: 'catalogue', body: {} },
      { m: 'GET', p: '/api/portal/venue-fee-categories', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/venue-lookups', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/card-entry', how: 'session' },
      { m: 'POST', p: '/api/portal/venue-quote', how: 'catalogue', body: {} },
      { m: 'GET', p: '/api/portal/venues', how: 'catalogue' },
      { m: 'GET', p: '/api/portal/venues/:id', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/portal/venues/:id/calendar', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/portal/venues/:id/booking-terms', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/portal/venues/:id/openings', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/portal/venues/:id/times', how: 'catalogue', id: () => ven.id, q: `date=${new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10)}&duration=120` },
      { m: 'GET', p: '/api/portal/waste-bookable-days', how: 'session' },
      /* 9 November: the property's booking allowance names a property in the
         query, so it is driven at A's property as somebody else. The ABN
         lookup reads the public business register, the same for everybody. */
      { m: 'GET', p: '/api/portal/waste-allowance', how: 'idor', q: `propertyId=${prop.id}` },
      { m: 'GET', p: '/api/portal/abn/:abn', how: 'catalogue', id: () => '51824753556' },
      { m: 'GET', p: '/api/portal/abn-search', how: 'catalogue', q: 'name=Acme' },
      /* 9 November (09d): the council theme. The same published colours for
         everybody; the report of a refused theme writes only a log line. */
      { m: 'GET', p: '/api/portal/theme', how: 'catalogue' },
      { m: 'POST', p: '/api/portal/theme/rejected', how: 'catalogue', body: { reason: 'test' } },
      { m: 'GET', p: '/api/portal/waste-bookings', how: 'session' },
      { m: 'POST', p: '/api/portal/waste-bookings', how: 'session', body: {} },   // + §22: propertyId in the body, on the create AND the edit
      { m: 'GET', p: '/api/portal/waste-bookings/:id', how: 'idor', id: () => wbId },
      { m: 'POST', p: '/api/portal/waste-bookings/:id/cancel', how: 'idor', id: () => wbId },
      { m: 'POST', p: '/api/portal/waste-bookings/:id/confirm', how: 'idor', id: () => wbId },
      { m: 'POST', p: '/api/portal/waste-bookings/:id/edit', how: 'idor', id: () => wbId, body: { description: 'hijack' } },
      { m: 'GET', p: '/api/portal/waste-bookings/:id/photo', how: 'idor', id: () => wbId },
      { m: 'POST', p: '/api/portal/waste-bookings/:id/photo', how: 'idor', id: () => wbId, body: { dataBase64: PNG, contentType: 'image/png' } },
      { m: 'GET', p: '/api/portal/waste-noticeboard', how: 'session' },
      { m: 'GET', p: '/api/portal/waste-noticeboard/:id/photo', how: 'ticket', id: () => noticeA },
      { m: 'POST', p: '/api/portal/waste-noticeboard/:id/withdraw', how: 'idor', id: () => noticeA },
      { m: 'GET', p: '/api/portal/waste-types', how: 'catalogue' },
      // Not under /api/portal, but resident-reachable and identifier-bearing: the
      // RSVP link a council emails an invitee, who is very often a resident.
      { m: 'GET', p: '/api/community/rsvp/:token', how: 'ticket', id: () => rsvpA },
      { m: 'POST', p: '/api/community/rsvp/:token', how: 'ticket', id: () => rsvpA },
      // The careers board. Unauthenticated on purpose, because the point of it is
      // that anybody can read the vacancies and apply, and classified here
      // because it is the whole of what a member of the public can reach outside
      // the portal. `catalogue` reads the advertised roles and carries nothing
      // personal; the apply route is insert-only and takes no record id, so there
      // is no record of somebody else's for it to hand back. The day one of these
      // grows an `:id` that reads an application, this table is what makes
      // somebody say how it is defended.
      // A venue proposal, opened from the secure link emailed to the hirer. The
      // token is the only authority and shows only that one proposal.
      /* The new starter's form (WP09.02): a signed, single-use, expiring link
         emailed to the person being hired. The token IS the credential and opens
         that one person's form; it reads nothing back but the council's name. */
      { m: 'GET', p: '/api/public/new-starter/:token', how: 'ticket', id: () => 'not-a-real-new-starter-token' },
      { m: 'POST', p: '/api/public/new-starter/:token', how: 'ticket', id: () => 'not-a-real-new-starter-token' },
      { m: 'GET', p: '/api/public/survey/:token', how: 'ticket', id: () => 'not-a-real-survey-token' },
      { m: 'POST', p: '/api/public/survey/:token', how: 'ticket', id: () => 'not-a-real-survey-token' },
      { m: 'GET', p: '/api/public/venue-proposals/:token', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      /* A room panel (build 43): the room's own token is the only authority; it shows that one room's bookings, never who made them. */
      { m: 'GET', p: '/api/public/room-panel/panel.js', how: 'anon' },
      { m: 'GET', p: '/api/public/room-panel/:council/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/room-panel/:council/:token/page', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/room-panel/:council/:token/check-in', how: 'ticket', id: () => 'DEMO' },
      /* Signing by a one-person link (build 45): the party's own unguessable token is the only authority. */
      { m: 'GET', p: '/api/public/sign/sign.js', how: 'anon' },
      { m: 'GET', p: '/api/public/sign/:council/:token/data', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/sign/:council/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/sign/:council/:token/sign', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/sign/:council/:token/decline', how: 'ticket', id: () => 'DEMO' },
      /* Unsubscribe, preferences and tracking from a mail-out (build 45): each recipient's own token. */
      { m: 'GET', p: '/api/public/mail/prefs.js', how: 'anon' },
      { m: 'GET', p: '/api/public/mail/:council/u/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/mail/:council/u/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/mail/:council/p/:token/data', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/mail/:council/p/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/mail/:council/p/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/mail/:council/o/:file', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/mail/:council/c/:token/:index', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/mail/:council/webhook/:provider/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/survey.js', how: 'anon' },
      { m: 'GET', p: '/api/public/surveys/:council/i/:token/data', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/:council/i/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/surveys/:council/i/:token/start', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/:council/r/:resume', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/surveys/:council/r/:resume/page', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/:council/:token/logo', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/:council/:token/page', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/surveys/:council/:token/start', how: 'ticket', id: () => 'DEMO' },
      { m: 'GET', p: '/api/public/surveys/:council/:token', how: 'ticket', id: () => 'DEMO' },
      { m: 'POST', p: '/api/public/venue-proposals/:token/accept', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      { m: 'POST', p: '/api/public/venue-proposals/:token/contract', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      { m: 'GET', p: '/api/public/venue-proposals/:token/page', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      { m: 'POST', p: '/api/public/venue-proposals/:token/accept-form', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      { m: 'POST', p: '/api/public/venue-proposals/:token/contract-form', how: 'ticket', id: () => 'not-a-real-proposal-token' },
      // The public venue view: venues and free and booked times, no hirer named.
      { m: 'GET', p: '/api/public/venues', how: 'catalogue' },
      { m: 'GET', p: '/api/public/venues/:id', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/public/venues/:id/calendar', how: 'catalogue', id: () => ven.id },
      { m: 'GET', p: '/api/public/careers', how: 'catalogue' },
      { m: 'POST', p: '/api/public/apply', how: 'anon' },
    ];

    // -----------------------------------------------------------------------
    section('13. The route census — derived from the router, not from a list');
    // The manifest is written by the server at startup from the Express router it
    // is serving on, so it is the routes as REGISTERED. Reading it here rather
    // than typing a list is the whole point: a resident endpoint that lands
    // tomorrow appears in this file whether or not anybody remembered it, and
    // the two assertions below then refuse to pass until somebody says how it is
    // attacked.
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')); } catch {}
    const allRoutes = manifest?.routes || [];
    ok('The server published a route manifest', allRoutes.length > 200, `${allRoutes.length} routes`);
    const key = (r) => `${r.method || r.m} ${r.path || r.p}`;
    // Resident-reachable = everything the resident app can address. That is the
    // portal prefix plus the handful of routes outside it that a resident's
    // browser is deliberately sent to.
    // `/api/public/` is here because the census is only as wide as this list.
    // It carried two prefixes and the careers board sits outside both, so the
    // unauthenticated routes a member of the public can reach were invisible to
    // the count that exists to make sure none of them go unclassified. Neither
    // of today's two is exploitable - one is a catalogue, the other is
    // insert-only and takes no record id - but a `GET /api/public/applications/
    // :id` added next year would carry an applicant's personal details past a
    // check written precisely to stop that, without the check ever noticing.
    // A census that can be walked around by choosing a different path prefix is
    // not a census.
    const RESIDENT_PREFIXES = ['/api/portal/', '/api/community/rsvp/', '/api/public/'];
    const residentRoutes = allRoutes.filter((r) => RESIDENT_PREFIXES.some((p) => r.path.startsWith(p)));
    ok('The resident surface is more than a hundred routes', residentRoutes.length > 100, `${residentRoutes.length}`);
    const covered = new Set(SURFACE.map(key));
    const served = new Set(residentRoutes.map(key));
    const uncovered = [...served].filter((k) => !covered.has(k));
    const stale = [...covered].filter((k) => !served.has(k));
    // THE MECHANISM. Somebody adding a resident endpoint without thinking about
    // isolation gets a failing build here, naming their route, rather than a
    // silent gap that nothing measures.
    ok(`Every one of the ${served.size} resident-reachable routes is classified in the coverage table`,
      uncovered.length === 0, uncovered.join(' | '));
    ok('…and the coverage table names no route that no longer exists',
      stale.length === 0, stale.join(' | '));
    const byHow = {};
    for (const e of SURFACE) byHow[e.how] = (byHow[e.how] || 0) + 1;
    console.log(`     (${SURFACE.length} classified: ` + Object.entries(byHow).map(([k, v]) => `${v} ${k}`).join(', ') + ')');
    ok('Every classification in the table is one this suite actually exercises',
      SURFACE.every((e) => ['idor', 'session', 'catalogue', 'shared', 'ticket', 'auth', 'anon'].includes(e.how)),
      SURFACE.filter((e) => !['idor', 'session', 'catalogue', 'shared', 'ticket', 'auth', 'anon'].includes(e.how)).map(key).join(' | '));
    ok('Every route said to carry an identifier really does, and every identifier resolves',
      SURFACE.filter((e) => e.id).every((e) => /:/.test(e.p) && e.id() != null),
      SURFACE.filter((e) => e.id && (!/:/.test(e.p) || e.id() == null)).map(key).join(' | '));

    // -----------------------------------------------------------------------
    section('14. Nothing outside the resident surface opens to a resident');
    // Driven over EVERY route the application registers, not a chosen few. The
    // question is deliberately crude — "did this route run at all?" — because
    // that is the question a missing guard answers wrongly. A guard answers 401
    // or 403 before the handler exists; anything else (400, 404, 409, 500) means
    // the handler ran, and a handler that runs for a resident on a staff route is
    // the defect whether or not this particular body happened to be valid.
    //
    // Everything that is open by design is named below WITH ITS REASON. That list
    // is the second half of the census mechanism: making a new route public is
    // now an edit to this file that a reviewer sees, rather than a decorator
    // nobody notices.
    const OPEN_BY_DESIGN = new Map(Object.entries({
      'GET /health': 'liveness probe — a static answer, no database and no data',
      'GET /api/theme': "the council's published colours and sizes for the staff app. Open on purpose: the sign-in page is styled too, before anybody has signed in. It carries only colour and size values the council approved for everybody to see, and nothing about any person.",
      'GET /api/theme/css': 'the same published values as a stylesheet, with the same reasoning.',
      'GET /api/i18n/languages': 'the languages the council has switched on (build 22). Open on purpose: the sign-in page offers the language before anybody has signed in. It lists language names only and nothing about any person.',
      'POST /api/i18n/translate': 'the product wording in the chosen language (build 22). Open on purpose for the sign-in page. Only phrases from the product catalogue are ever translated or returned; anything else (a name, an address, a value) is dropped unread, rate limited, and nothing about any person is sent or stored.',
      'GET /api/portal/theme': "the resident app's published colours and sizes, needed on the sign-in screen. A preview ticket (HMAC, signed by staff, an hour) shows a version in test instead; a forged ticket is refused. Nothing about any person.",
      'POST /api/portal/theme/rejected': 'the resident app reporting that it refused a theme it could not read, so BTC hears of it. Rate-limited per address, logged only, writes nothing a person could read back.',
      'GET /ready': 'readiness probe — touches the database but returns only up/down',
      'GET /environment': "which environment this install is — production, or a test copy people experiment with. Open on purpose: the \"You are logged into the Test environment\" band is drawn ACROSS THE SIGN-IN PAGE of both apps, and signing in is the single most common moment to be in the wrong window, because it is the moment somebody has two of them open and is choosing between them. A band that waited for a session would appear after the mistake it exists to prevent. What it discloses is one word, which the port, the window title and the database name all say as well; it carries no council data and no configuration. The LEDGER of what was withheld — masked recipients, notice titles, timestamps — is a different endpoint behind admin.health.",
      'POST /api/auth/login': 'staff sign-in has to be reachable before there is a session',
      'POST /api/integration/token': 'the OAuth 2.0 client credentials token endpoint (migration 0331): a council system exchanges its client id and secret for a token here, so there is no session yet by definition. It answers 400 or 401 in the OAuth way to anything that is not a valid client, issues nothing without a matching secret held as a bcrypt hash, and is rate limited per address.',
      'POST /api/integration/payble/webhook': 'Payble posts each payment here (migration 0333). Trusted only by its HMAC signature over the raw body with the council\'s sealed secret, refused when stale or unsigned, refused outright (403) while the council has not switched Payble on, and idempotent on Payble\'s payment id.',
      'POST /api/auth/mfa/verify': 'the second factor is presented BEFORE the session exists',
      'POST /api/auth/mfa/enrol/start': 'first-time enrolment during a forced sign-in',
      'POST /api/auth/mfa/enrol/complete': 'first-time enrolment during a forced sign-in',
      'POST /api/auth/password-check': 'the password rules and the strength meter — needed by the forced-change step at first sign-in and by resident registration, where there is no session yet. Rate limited per address; discloses the blocklist SIZE, never its contents.',
      'GET /api/auth/sso/status': 'the sign-in screen has to know whether to draw the SSO button',
      'POST /api/auth/sso/start': 'begins the redirect to the identity provider',
      'POST /api/auth/sso/callback': 'the identity provider returns here with no session of ours',
      'GET /api/auth/saml/status': 'the sign-in screen has to know whether to draw the SAML button',
      'POST /api/auth/saml/start': 'begins the redirect to the SAML identity provider',
      'GET /api/auth/saml/metadata/:council': 'this service\'s SAML metadata for the identity provider\'s administrator: entity id and assertion address, nothing secret',
      'POST /api/auth/saml/acs/:council': 'the identity provider posts its signed response here; the signature, audience, recipient, time and the sign-in it answers are all checked before anyone is signed in',
      'POST /api/auth/saml/complete': 'the browser trades a one-minute single-use code for a session; the code is only ever made by a verified response',
      'GET /api/brand': "the council's colour, name and logo reference. A brand is the least secret thing a council owns — it is on their letterhead, their bins and their website — and every screen that most needs it is a SIGNED-OUT screen: staff sign-in, resident sign-in, resident registration. It is also what the two static servers ask for at start-up, before anybody has signed in to anything. The payload is deliberately thin: a colour, a name, a file reference, no settings blob and nothing about email or payments. The council code in the header still scopes it, so a multi-tenant deployment answers per council and never leaks the list.",
      'GET /api/maps/tiles/info': "which map tiles the council's maps draw (Google or OpenStreetMap), for the resident app's map before anyone signs in. It answers with the provider, an attribution and the council's own tile address, never the Google key.",
      'GET /api/maps/tiles/:z/:x/:y': "a map tile image, drawn by an <img> in a map, which cannot carry a bearer token. The council's server fetches it from Google with a key that never leaves the server; it serves only tiles, only when the council chose Google, and is rate limited per address so it cannot be used to run up the council's Google bill.",
      'GET /api/brand/logo': "the uploaded logo's bytes, for those same signed-out screens — an <img> cannot carry a bearer token, which is why the resident PHOTO routes needed signed tickets and why this one does not need anything: a logo is published by the council on purpose. Served with a content type decided from the file's MAGIC NUMBER at upload (never from what the uploader claimed), plus nosniff and a sandbox CSP. SVG never reaches storage at all, so the inline disposition an <img> requires cannot be carrying a script.",
      'GET /api/public/careers': 'the published job board — a council advertises to the public',
      'POST /api/public/apply': 'applying for an advertised job needs no council account',
      'POST /api/portal/register': 'creating a resident account is how a resident gets a session',
      'POST /api/portal/login': 'resident sign-in',
      'POST /api/portal/register/verify': 'the emailed sign-up code, when the council requires the address confirmed before the first session (crm-2026-11-05c). Authorised by the signed ticket register or login returned (ver| prefix, one account, an hour), the code itself is bcrypt-held and limited to five attempts, and the route is rate limited by address',
      'POST /api/portal/register/resend': 'a new sign-up code for the same signed ticket; sends only to the address already on the account and is rate limited by address',
      'GET /api/portal/signup/address-search': 'the address typeahead while somebody signs up (crm-2026-11-05c): the same formatted street addresses the signed-in search returns, never an owner or anything about a person, rate limited by address',
      'POST /api/portal/password-link/check': 'an emailed one-time link to choose a resident app password: the token IS the credential, 32 random bytes held only as a SHA-256 hash, single use, expiring after 24 hours. Answers only whether the link still works and a masked address.',
      'POST /api/portal/password-link/use': 'choosing the password with that link, which spends it, signs the account out everywhere and is rate limited by address like a sign-in',
      'GET /api/portal/meetings': "the council's published meeting calendar — an agenda published under the Local Government Act is a public document, and this list is built from property.v_public_agenda_item, which excludes confidential items at the source",
      'GET /api/portal/meetings/:id': 'a published agenda and its published minutes, again read only through the public views — a confidential item is not filtered out of this response, it is not in what the response is built from',
      'GET /api/portal/decisions': "the searchable register of council decisions. Reads property.v_public_resolution, which re-derives confidentiality from the resolution AND its agenda item AND its report before a row is in the view at all",
      'GET /api/portal/decisions/:id': 'one decision from that register, including how each councillor voted where a division was called — which is the whole purpose of calling a division',
      'GET /api/portal/help/categories': 'Help and Information (CRM-04): the categories of articles the council has published for the community, so its website can link here',
      'GET /api/portal/privacy-notice': 'the collection notice shown before a resident gives the council anything; the same words for everyone, nothing about any person',
      'GET /api/portal/help/articles': 'the published community articles, external body only; an internal article is never listed',
      'GET /api/portal/help/articles/:id': 'one published community article, external body and public attachments only; an internal one answers 404',
      'GET /api/portal/help/articles/:id/attachments/:attachmentId': 'a PUBLIC attachment on a published community article; an internal attachment answers 404 even by direct link',
      'GET /api/portal/help/suggest': 'published community articles that may answer a request before it is lodged',
      'POST /api/portal/help/articles/:id/feedback': '"was this helpful" on a published community article, rate limited by address; stores yes or no and an optional comment, about no person',
      'GET /api/portal/consultations': 'the engagement hub is published to everyone, signed in or not',
      'GET /api/portal/consultations/:idOrSlug': 'as above — a consultation is a public document',
      'POST /api/portal/consultations/:id/view': 'a page-view tally on a page anyone may read',
      'GET /api/community/rsvp/:token': 'an emailed RSVP link: the token IS the credential',
      'POST /api/community/rsvp/:token': 'as above — an invitee usually has no council account',
      /* Venue proposals (M18 BR-09): the emailed link to a proposal and its hire
         contract. Like an RSVP, the token IS the credential, 32 random bytes held
         only as a SHA-256 hash, and it opens that one proposal: its event, price
         and terms, nothing about any other hirer. The plain-HTML page and its two
         form posts exist so a hirer with scripts off can still accept; a token
         that is not a proposal gets a page saying the link is not valid. */
      'GET /api/public/new-starter/:token': 'the new starter\'s emailed link (WP09.02): signed, single use, expiring; the token IS the credential, opens one person\'s form and shows back nothing they gave',
      'POST /api/public/new-starter/:token': 'sending that form; what is sent is held for payroll to check, never written to the employee record directly',
      'GET /api/public/survey/:token': 'the survey link sent after a request is finished (CRM-10): signed, single use, expiring; the token IS the credential, and the page shows the request type and reference and nothing about the person',
      'POST /api/public/survey/:token': 'sending those answers; once only, after which the link shows that it has been answered',
      'GET /api/public/venue-proposals/:token': 'an emailed proposal link: the token IS the credential, and opens one proposal',
      'GET /api/public/room-panel/panel.js': 'the room panel page\'s script (build 43): the same file for every room, carrying no data at all.',
      'GET /api/public/room-panel/:council/:token': 'a room panel (build 43): a wall tablet cannot sign in, so the room\'s own unguessable token IS the credential, and opens that one room\'s bookings for the day, never who made them.',
      'GET /api/public/room-panel/:council/:token/page': 'the full-screen page of the same room panel, with the same token and the same reasoning.',
      'POST /api/public/room-panel/:council/:token/check-in': 'checking in to a booking of that one room from its panel, with the same token: the only write, and only to a booking of that room that is due.',
      'GET /api/public/sign/sign.js': 'the signing page\'s script (build 45): the same file for every document, carrying no data.',
      'GET /api/public/sign/:council/:token/data': 'a document sent to one person to sign by email (build 45): that party\'s own unguessable token, sent only to them, is the credential, and it opens that one document and the roles of who signs, never another signer\'s name or address.',
      'GET /api/public/sign/:council/:token': 'the page the same link opens, with the same token and the same reasoning.',
      'POST /api/public/sign/:council/:token/sign': 'signing that document as that party, by the same token, only when it is their turn; the signature, time, address and device are recorded and hashed.',
      'POST /api/public/sign/:council/:token/decline': 'declining that document as that party, by the same token, with a reason.',
      'GET /api/public/mail/prefs.js': 'the email preferences page\'s script (build 45): the same file for every recipient, carrying no data.',
      'GET /api/public/mail/:council/u/:token': 'the one-click unsubscribe page from a mail-out (build 45): the recipient\'s own unguessable token is the credential; the page shows nothing about the person.',
      'POST /api/public/mail/:council/u/:token': 'the one-click unsubscribe itself (RFC 8058 List-Unsubscribe-Post), by the same token: it can only take that one address off the lists.',
      'GET /api/public/mail/:council/p/:token/data': 'that recipient\'s own list choices, by the same token: the public lists and whether they are on each, nothing else.',
      'GET /api/public/mail/:council/p/:token': 'the preferences page, by the same token.',
      'POST /api/public/mail/:council/p/:token': 'saving that recipient\'s own list choices, by the same token; only public lists can be joined.',
      'GET /api/public/mail/:council/o/:file': 'the open-tracking picture: a recipient token in the file name records an open, only while the council has tracking switched on, and returns a blank picture either way.',
      'GET /api/public/mail/:council/c/:token/:index': 'a tracked link: records a click and redirects only to the address that mail-out itself held at that position, never to an address given in the request.',
      'POST /api/public/mail/:council/webhook/:provider/:token': 'bounce and complaint notices from a sending service (Amazon SES, SendGrid, Mailgun): refused without the council\'s own webhook token, and they can only add an address to the suppression list.',
      'GET /api/auth/idp/status': 'the sign-in screen has to know which identity provider buttons to draw (build 45): names and labels only',
      'POST /api/auth/idp/discover': 'finds where an email address signs in (build 45): answers with a provider button or "enter your password", rate limited per address',
      'POST /api/auth/idp/start': 'begins the redirect to the chosen identity provider (build 45), exactly as the SSO and SAML start routes do',
      'GET /api/auth/saml/metadata/:council/:provider': 'this service\'s SAML metadata for one of the further identity providers (build 45): entity id and assertion address, nothing secret',
      'POST /api/auth/saml/acs/:council/:provider': 'that provider posts its signed response here; it is checked against that provider\'s certificate and against the sign-in it answers, exactly as the council\'s own SAML provider is',
      'GET /api/public/surveys/survey.js': 'the public survey page\'s script (build 44): the same file for every survey, carrying no data.',
      'GET /api/public/surveys/:council/:token': 'a survey\'s questions by its public link or QR code (build 44): a survey is answered by the public, so the survey\'s own unguessable token is the credential, and it opens the questions of that survey only. A signed-in survey shows no questions here.',
      'GET /api/public/surveys/:council/:token/page': 'the page the same public link opens, with the same token and the same reasoning.',
      'GET /api/public/surveys/:council/:token/logo': 'the logo of the survey\'s brand, by the same token: a picture the page shows.',
      'POST /api/public/surveys/:council/:token/start': 'starting an anonymous response by the same token: nobody is identified, and the response is the only thing written.',
      'GET /api/public/surveys/:council/i/:token': 'the page a one person survey invitation opens (build 44): the invitation\'s unguessable token, sent only to that person, is the credential.',
      'GET /api/public/surveys/:council/i/:token/data': 'the questions behind the same invitation, with the same token.',
      'POST /api/public/surveys/:council/i/:token/start': 'starting the response to that one invitation, with the same token.',
      'GET /api/public/surveys/:council/r/:resume': 'a response in progress, by its own unguessable resume token, which only the browser that started it holds: the respondent\'s own answers so far.',
      'POST /api/public/surveys/:council/r/:resume/page': 'saving a page of that same response, with the same resume token.',
      'POST /api/public/venue-proposals/:token/accept': 'accepting that proposal, by the same token',
      'POST /api/public/venue-proposals/:token/contract': 'accepting its hire contract, by the same token',
      'GET /api/public/venue-proposals/:token/page': 'the same proposal as a plain page, for a hirer with scripts off',
      'POST /api/public/venue-proposals/:token/accept-form': 'the form post behind that page',
      'POST /api/public/venue-proposals/:token/contract-form': 'as above, for the contract',
      'GET /api/public/venues': 'the public venue list (BR-16): names, types and capacity of the venues the council chooses to show',
      'GET /api/public/venues/:id': 'one of those venues; a hidden venue answers 404',
      'GET /api/public/venues/:id/calendar': 'when that venue is free or booked: start and end times only, never a hirer, booking number or event',
      /* ---- The payment form on a council's own website, and the bank -------
       *
       * Three routes, and they are the only unauthenticated surface added to
       * this product in a long time, so they get said out loud at length.
       *
       * The FIRST TWO are the embedded payment form. Like the RSVP links above,
       * the token IS the credential — 32 random bytes, minted for one payment,
       * usable once, good for minutes, stored only as a SHA-256 hash. The
       * difference from every other route on this list is what the credential
       * buys, and the answer is almost nothing: the frame can render back the
       * amount and the description THE COUNCIL'S OWN SERVER supplied when it
       * created the payment, and take that one payment. It cannot read an
       * account, a balance, a name or an assessment, because there is no lookup
       * in it to abuse — which is why a payment link cannot be turned into a way
       * to read somebody's details, and why this sweep's probe token gets a page
       * that says "not valid" rather than anything about anybody.
       *
       * They cannot carry a session, which is the reason they are open rather
       * than an inconvenience to be worked around: a cross-site frame can only
       * hold a cookie as SameSite=None, browsers are busy blocking that, and a
       * frame that DID carry one would be a cross-site request-forgery surface.
       * With no session there is nothing for a forged request to forge.
       *
       * The THIRD is NAB Transact posting the result of a payment. NAB's own
       * Direct Post guide requires that address to be publicly reachable and
       * says "localhost will fail", so there is no version of this integration
       * where the bank presents a credential. It is bounded the same way: the
       * reference in the path is ours and unguessable, the request has to still
       * be open, the result is accepted once, and a council can pin the
       * addresses NAB posts from. See gateway.nabtransact.ts for the honest
       * account of what that leaves, which is why the settings screen recommends
       * PayWay where the choice of bank is open.
       *
       * What all three return for the probe values this sweep uses is 404 or
       * 400, and deliberately the SAME answer whether the reference does not
       * exist, is malformed, or names a council this deployment does not serve —
       * a different message for each is how somebody works out which references
       * are real.
       *
       * db/embedtest.js is where this is actually attacked: the token tried as a
       * bearer credential on four staff and resident routes, an unregistered
       * site, a site whose name merely ENDS with the council's domain, a card
       * number posted to the frame, a replay, and an expired form. It also
       * asserts twice over that nothing ELSE in this product became framable.
       * ------------------------------------------------------------------- */
      'GET /api/payments/embed/:council/:token': "the embedded payment form: the token IS the credential, and it buys one payment of an amount the council's own server already stated. No session, because a cross-site frame carrying one would be a request-forgery surface. Attacked properly in db/embedtest.js.",
      'POST /api/payments/embed/:council/:token/complete': 'finishing that one payment, with the same token and the same reasoning. A repeated completion charges once and receipts once, each by its own conditional claim.',
      'GET /api/payments/bpoint-result/:council/:reference': "BPOINT sends the cardholder's browser back here from the bank's own payment page, so no LGERP credential travels with it. It confirms nothing by itself: the result is read back from BPOINT with the council's own credential and checked against the reference and amount, and the page it shows posts only {lgerpPayment:'finished', reference}. Attacked in db/bpointhostedtest.js.",
      'GET /api/payments/eway-result/:council/:reference': "eWAY sends the cardholder's browser back here from eWAY's own payment page (Bendigo Bank, 13 November), so no LGERP credential travels with it. It confirms nothing by itself: the result is read back from eWAY with the council's own API key and checked against the reference and amount. Attacked in db/thirteennovtest.js.",
      'GET /api/payments/hosted-sim/:council/:reference': "the simulator's stand-in for a bank's payment page, served only for a request opened against the simulator gateway, which takes no money. It needs the unguessable reference and holds nothing about a person.",
      'POST /api/payments/hosted-sim/:council/:reference': "finishing the simulator's stand-in page, with the same reference and the same reasoning; a second completion is refused by the single-use claim.",
      'POST /api/payments/nab-result/:council/:reference': "NAB Transact posts the result of a payment here. NAB's own guide requires this address to be publicly reachable, so there is no credential it could present; the unguessable reference, the single-use claim and an optional source-address pin are what bound it.",
    }));
    // Ticketed image routes are NOT on that list. They are reachable without a
    // session but only with a signature, and with neither token nor ticket they
    // must refuse — which is what this sweep measures.
    const REFUSED = new Set([401, 403, 429]);
    const probePath = (p) => p.replace(/:[A-Za-z]+/g, (m) => (m === ':token' ? 'not-a-real-token' : NOBODY));
    /* SIX CREDENTIALS, NOT TWO, and the four new ones are the point of this
     * revision.
     *
     * The sweep used to try exactly two things against every route: no
     * credentials, and a valid resident session. Both mattered and both stay. But
     * "a resident cannot reach the staff surface" is a claim about every credential
     * a resident can get their hands on, and a resident can get four more:
     *
     *   a PHOTO TICKET. Resident tickets are signed URLs, because an <img> cannot
     *     carry a bearer token. A resident holds several legitimately, at any
     *     moment, for their own photographs. The staff surface reads a ticket of
     *     its own from `?dl=`, and that one resolves a FULL STAFF PRINCIPAL WITH
     *     PERMISSIONS from a query parameter. So a resident ticket is tried in
     *     both places it could be read: as `?t=`, where it belongs, and as `?dl=`,
     *     where it must not work. Until this revision, the reason it did not work
     *     was an encoding coincidence nobody had chosen (see
     *     common/ticket-keys.ts); now it is a derived key and a domain word, and
     *     THIS is the assertion that says so.
     *
     *   an EXPIRED token, because "was valid once" is the commonest way a
     *     credential is presented, and a guard that reads the row without reading
     *     its expiry passes every test written with a fresh token.
     *
     *   a TAMPERED token, one character different. Cheap to try, and it is what
     *     distinguishes "looks up a hash" from "compares a string".
     *
     *   a token MINTED FOR ANOTHER COUNCIL, presented with this council's header.
     *     Cross-council isolation is tested thoroughly for the resident surface in
     *     section 16 and was tested nowhere against the staff surface.
     *
     * Each is driven over EVERY route the application registers, from the manifest
     * the server publishes at start-up, so nothing here is a list somebody has to
     * remember to extend. The question stays deliberately crude: did the handler
     * run at all? A guard answers 401 or 403 before a handler exists; anything
     * else means it ran. */
    async function sweepAllRoutes(cred, label) {
      const { tok = null, query = null, council = undefined, skipPortal = false } = cred || {};
      const openings = [];
      const queue = allRoutes.slice();
      const worker = async () => {
        for (;;) {
          const r = queue.shift();
          if (!r) return;
          const k = key(r);
          if (OPEN_BY_DESIGN.has(k)) continue;
          // A resident is SUPPOSED to reach their own portal routes, so those are
          // skipped for a credential that legitimately opens them; section 15 is
          // what attacks those. A ticket, an expired token, a tampered token and
          // another council's token open NOTHING, portal routes included, so they
          // are swept over the whole surface.
          if (skipPortal && r.path.startsWith('/api/portal/')) continue;
          const path = probePath(r.path) + (query ? (r.path.includes('?') ? '&' : '?') + query : '');
          const res = await api(r.method, path, r.method === 'GET' ? undefined : {}, tok, council ? { council } : undefined);
          if (!REFUSED.has(res.status)) openings.push(`${k} → ${res.status}`);
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      ok(`Every route in the application refuses ${label}`, openings.length === 0,
        openings.slice(0, 12).join(' | ') + (openings.length > 12 ? ` (+${openings.length - 12} more)` : ''));
      return openings;
    }
    await sweepAllRoutes(null, 'a caller with no credentials at all');
    await sweepAllRoutes({ tok: tokE, skipPortal: true }, 'a resident session outside the resident surface');

    /* ---- The four credentials a resident can also hold ---------------------
     *
     * Each fixture is built here rather than reused from an earlier section, so a
     * change up there cannot quietly turn one of these into a sweep with nothing
     * in it. Every one is asserted to BE what it claims before it is swept with,
     * because a sweep driven by a malformed credential passes for the wrong
     * reason and is the likeliest way this whole section could go quietly
     * useless. */

    // 1 and 2: a real, currently-valid resident photo ticket. `ticketPath` is
    // resident A's own signed photo URL, proven to serve A's photograph in
    // section 4 — so this is a working credential, not a broken string.
    const sweepTicket = ticketPath ? ticketPath.split('?t=')[1] : null;
    ok('The photo ticket about to be swept with is a REAL one that currently works, so a refusal below '
      + 'means the route refused a live credential rather than rejecting rubbish',
      !!sweepTicket && (await ticketed(ticketPath)).status === 200,
      sweepTicket ? `${sweepTicket.slice(0, 18)}…` : 'no ticket');
    if (sweepTicket) {
      await sweepAllRoutes({ query: `t=${encodeURIComponent(sweepTicket)}` },
        "a resident's own photo ticket, in the parameter tickets are read from");
      /* THE ONE THAT MATTERS MOST IN THIS SECTION. `?dl=` is where the STAFF
         download ticket is read, and that ticket resolves a staff principal with
         that officer's permissions. A resident ticket presented there must be
         nothing at all.
         PROVED TO HAVE TEETH, and worth recording because an assertion that
         reports "nothing opened" is indistinguishable from one that examined
         nothing: driving this same sweep with a REAL staff download ticket, minted
         from /api/auth/download-ticket, opens 715 routes. So the mechanism detects
         an opening across the whole surface, and the resident ticket opens none of
         them. */
      await sweepAllRoutes({ query: `dl=${encodeURIComponent(sweepTicket)}` },
        "a resident's photo ticket presented where the STAFF download ticket is read");
    }

    // 3: an expired resident session. Registered fresh and then aged in the
    // database, because there is no other way to hold a real token that is past
    // its expiry, and a token minted long ago is not something a suite can wait for.
    const regX = await api('POST', '/api/portal/register', { email: 'securityX@example.com', password: 'secretX1', firstName: 'Ex', lastName: 'Pired' });
    const tokX = regX.body?.token;
    ok('A resident session is created for the expiry sweep, and works before it is aged',
      !!tokX && (await api('GET', '/api/portal/account', null, tokX)).status === 200, `register=${regX.status}`);
    await tdb.query(`UPDATE property.portal_session SET expires_at = now() - interval '2 days'
                      WHERE account_id = (SELECT id FROM property.portal_account WHERE email='securityX@example.com')`);
    ok('…and once aged past its expiry it no longer opens even the resident\u2019s own account, which is what '
      + 'makes the sweep below a test of expiry rather than of a bad string',
      (await api('GET', '/api/portal/account', null, tokX)).status === 401);
    await sweepAllRoutes({ tok: tokX }, 'a resident session that has expired');

    // 4: the same token with one character changed. The last character, so the
    // length is identical and a length check cannot be what refuses it.
    const tamper = (t) => (t ? t.slice(0, -1) + (t.slice(-1) === 'A' ? 'B' : 'A') : t);
    const tokTampered = tamper(tokE);
    ok('The tampered token is the same length as the real one, so what refuses it is the value and not the shape',
      !!tokTampered && tokTampered.length === tokE.length && tokTampered !== tokE);
    await sweepAllRoutes({ tok: tokTampered }, 'a resident session token with one character changed');

    // 5: a resident of the SECOND council, presented with THIS council's header.
    ok('The other council\u2019s resident session is real, and works against its OWN council',
      (await api('GET', '/api/portal/account', null, tokD, { council: COUNCIL_B })).status === 200);
    await sweepAllRoutes({ tok: tokD }, `a resident session minted for ${COUNCIL_B}, presented to ${COUNCIL_A}`);
    // /metrics deserves its own line: it is open when METRICS_TOKEN is unset, and
    // this run sets one, so what is being proved is that the gate works — not
    // that the default is safe. It is not; see GO-LIVE.md.
    ok('With METRICS_TOKEN set, the metrics endpoints refuse a resident',
      (await api('GET', '/metrics', null, tokE)).status === 403 &&
      (await api('GET', '/metrics.json', null, tokE)).status === 403);

    // -----------------------------------------------------------------------
    section('15. The derived isolation sweep — B against every one of A’s objects');
    // Section 6 does this by hand for the routes somebody listed. This does it
    // for every route in the coverage table, which is every route that exists.
    // Two things are asserted about each attempt, because either alone is too
    // weak: the request must be refused, AND nothing of A's may come back in the
    // body — a 200 carrying nothing is still a route that ran.
    /**
     * A checksum of everything of A's that a stranger might be able to change.
     * Taken before and after the sweep: a route that answers 200 and quietly
     * writes is exactly the shape this catches, and no per-route assertion has to
     * think of it.
     */
    const snapshotA = async () => JSON.stringify((await tdb.query(
      `SELECT (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, description, status_id, deleted_at, rating, is_draft FROM property.service_request WHERE customer_id=$1) x) AS requests,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status, description, intake_data FROM property.waste_booking WHERE customer_id=$1) x) AS waste,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status, event_name, customer_id, hire_fee FROM property.venue_booking WHERE customer_id=$1) x) AS venue,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status FROM property.appointment WHERE customer_id=$1) x) AS appts,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status FROM property.customer_direct_debit WHERE customer_id=$1) x) AS dd,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, read_at, dismissed_at FROM property.notification_delivery WHERE customer_id=$1) x) AS notes,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status, description, location, custom_data FROM property.permit WHERE applicant_customer_id=$1) x) AS permits,
              /* A's permit FEES, by paid state. A resident can pay a permit fee
                 in the app now, so "nothing of A's has changed" has to include
                 whether somebody else's card settled A's fee — a change the
                 permit's own status would not show. */
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT f.id, f.is_paid, f.amount FROM property.permit_fee f
                 JOIN property.permit pp ON pp.id=f.permit_id WHERE pp.applicant_customer_id=$1) x) AS permit_fees,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, customer_id, device_label FROM platform.push_subscription WHERE customer_id=$1) x) AS devices,
              (SELECT balance FROM property.rate_assessment WHERE id=$2) AS balance,
              (SELECT status FROM property.waste_noticeboard WHERE id=$3) AS notice,
              (SELECT json_agg(x ORDER BY x.id) FROM (SELECT id, status FROM property.concession_claim WHERE customer_id=$1) x) AS concessions`,
      [custA.id, asmt.id, noticeA])).rows[0]);
    // A's own pensioner concession claim, waiting to be checked: nobody else may withdraw it.
    concessionA = (await tdb.query(`INSERT INTO property.concession_claim (customer_id, card_type, card_number, holder_name, card_expiry, declared)
      VALUES ($1, 'pensioner_concession', '123456789A', 'A Resident', CURRENT_DATE + 365, true) RETURNING id::text`, [custA.id])).rows[0].id;
    const beforeSweep = await snapshotA();

    const idorEntries = SURFACE.filter((e) => e.how === 'idor');
    /**
     * Drive every identifier-bearing route at A's object as somebody else.
     *
     * Run twice, with two different attackers, because they are not the same
     * question. B is a neighbour with HISTORY — they corroborated A's report, so
     * a couple of routes legitimately answer them (de-identified). E has no
     * relationship to A whatsoever, so for E there is no such thing as a
     * legitimate 2xx and the pass is absolute. Testing only with B would leave
     * every "well, B is allowed that one" exemption untested against a stranger.
     */
    const runSweep = async (tok, who, allowCorroborator) => {
      const refusedFail = [], leaked = [];
      for (const e of idorEntries) {
        const idv = e.id ? e.id() : null;
        const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
        const body = typeof e.body === 'function' ? e.body() : e.body;
        const res = await api(e.m, p, body, tok);
        const permitted = e.allow2xx || (allowCorroborator && e.corroboratorMayRead);
        if (res.status < 400 && !permitted) refusedFail.push(`${e.m} ${e.p} → ${res.status}`);
        const leaks = findLeaks(res.body, [...IDENTITY, ...A_CONTENT]);
        if (leaks.length) leaked.push(`${e.m} ${e.p} → ${leaks.join(', ')}`);
      }
      ok(`${who} is refused on all ${idorEntries.length} of A’s identifier-bearing routes`,
        refusedFail.length === 0, refusedFail.join(' | '));
      ok(`…and nothing ${who} is handed identifies A or carries A’s private content`,
        leaked.length === 0, leaked.join(' | '));
    };
    await runSweep(tokB, 'Resident B, who corroborated one of A’s reports,', true);
    await runSweep(tokE, 'A resident who has never had anything to do with A', false);
    ok('…and after every one of those attempts, nothing of A’s has changed',
      (await snapshotA()) === beforeSweep);
    // The same sweep with a nonexistent identifier, so a route that answers 200
    // to a stranger because it ignores its :id is caught as well as one that
    // answers 200 because it looked the id up and did not check the owner.
    const ghostOpen = [];
    for (const e of idorEntries) {
      if (!e.id) continue;
      const p = e.p.replace(/:[A-Za-z]+/, NOBODY) + (e.q ? `?${e.q}` : '');
      const res = await api(e.m, p, typeof e.body === 'function' ? e.body() : e.body, tokB);
      if (res.status < 400 && !e.allow2xx) ghostOpen.push(`${e.m} ${e.p} → ${res.status}`);
    }
    ok('…and an identifier that belongs to nobody is refused too, not silently ignored',
      ghostOpen.length === 0, ghostOpen.join(' | '));

    // -----------------------------------------------------------------------
    section('16. Cross-council — a second council, and every crossing tried');
    // One database per council, pooled per council. A crossing therefore either
    // fails at the pool or reads the WRONG DATABASE, and only a real second
    // tenant can tell those apart — which is why this suite builds one.
    ok('Council B is a genuinely separate tenant with its own records',
      (await tdbB.query(`SELECT count(*)::int n FROM property.service_request WHERE customer_id=$1`, [custDId])).rows[0].n === 1 &&
      (await tdb.query(`SELECT count(*)::int n FROM property.customer WHERE id=$1`, [custDId])).rows[0].n === 0);
    ok('A resident’s session is not valid at another council',
      (await api('GET', '/api/portal/account', null, tokA, { council: COUNCIL_B })).status === 401);
    ok('…and the other council’s resident is not valid here',
      (await api('GET', '/api/portal/account', null, tokD, { council: COUNCIL_A })).status === 401);
    ok('A staff session does not cross councils either',
      (await api('GET', '/api/config', null, staffTok, { council: COUNCIL_B })).status === 401);
    ok('A council code this deployment does not serve is refused, not defaulted',
      (await api('GET', '/api/portal/account', null, tokA, { council: 'NOSUCHCOUNCIL' })).status >= 400);

    // The whole identifier sweep again, this time with A's session pointed at the
    // other council. Every one must fail — and the reason matters: it must fail
    // because the SESSION does not exist there, not because the id happens not to.
    const crossFail = [];
    for (const e of idorEntries) {
      const idv = e.id ? e.id() : null;
      const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
      const res = await api(e.m, p, typeof e.body === 'function' ? e.body() : e.body, tokA, { council: COUNCIL_B });
      if (res.status !== 401) crossFail.push(`${e.m} ${e.p} → ${res.status}`);
    }
    ok(`A’s session presented at council B is refused on all ${idorEntries.length} routes`,
      crossFail.length === 0, crossFail.join(' | '));
    // And the reverse: D's own session, at D's own council, naming council A's
    // records. These ids are perfectly valid — in the other database.
    ok('Council B’s resident cannot read council A’s service request by id',
      (await api('GET', `/api/portal/service-requests/${reqA}`, null, tokD, { council: COUNCIL_B })).status >= 400);
    ok('…nor council A’s rates ledger',
      (await api('GET', `/api/portal/assessments/${asmt.id}/ledger`, null, tokD, { council: COUNCIL_B })).status >= 400);
    ok('…nor council A’s venue booking',
      (await api('GET', `/api/portal/venue-bookings/${vbId}`, null, tokD, { council: COUNCIL_B })).status >= 400);
    ok('…and nothing council B answers with mentions council A’s resident',
      findLeaks((await api('GET', '/api/portal/summary', null, tokD, { council: COUNCIL_B })).body, IDENTITY).length === 0);
    ok('Council A’s resident cannot read council B’s request by id',
      (await api('GET', `/api/portal/service-requests/${reqD}`, null, tokA)).status >= 400);

    // Signed links carry the council inside what they sign, so replaying one at
    // the other council must fail on the signature rather than on a lookup.
    if (ticketPath) {
      ok('A photo ticket minted for council A is refused when presented at council B',
        (await ticketed(ticketPath, COUNCIL_B)).status >= 400);
    }
    if (rsvpA) {
      const rv = await api('GET', `/api/community/rsvp/${rsvpA}`, null, null, { council: null });
      ok('An RSVP link works with no session and no council header — the code is inside the token', rv.status === 200, `status ${rv.status}`);
      ok('…and shows the invitee a first name only, never the attendee list or the tally',
        rv.body?.invitee?.firstName != null && !('attendees' in (rv.body || {})) && !('acceptedCount' in (rv.body || {})));
      ok('…and carries nothing that identifies the resident behind it',
        findLeaks(rv.body, IDENTITY).length === 0, findLeaks(rv.body, IDENTITY).join(', '));
      const swapped = rsvpA.replace(`.${COUNCIL_A}.`, `.${COUNCIL_B}.`);
      ok('…and re-badging the same link with the other council’s code breaks the signature',
        (await api('GET', `/api/community/rsvp/${swapped}`, null, null, { council: null })).status >= 400);
      const otherAttendee = (await tdb.query(
        `INSERT INTO property.community_event_attendee (event_id, person_name, role, rsvp_status, rsvp_token_nonce)
         VALUES ($1,'Someone Else','attendee','invited', gen_random_uuid()) RETURNING id`, [eventRow.id])).rows[0];
      ok('…and re-pointing a valid link at another attendee is refused',
        (await api('GET', `/api/community/rsvp/${rsvpA.replace(attendeeA.id, otherAttendee.id)}`, null, null, { council: null })).status >= 400);
      ok('…and an expired link is refused',
        (await api('GET', `/api/community/rsvp/${mintRsvp(COUNCIL_A, eventRow.id, attendeeA.id, attendeeA.nonce, 1000000000)}`, null, null, { council: null })).status >= 400);
      // Removing the attendee clears the nonce, so every link already emailed
      // dies at once. That is the only revocation a link-based capability has.
      await tdb.query(`UPDATE property.community_event_attendee SET rsvp_token_nonce=NULL WHERE id=$1`, [attendeeA.id]);
      ok('…and a link is dead the moment the attendee’s nonce is cleared',
        (await api('GET', `/api/community/rsvp/${rsvpA}`, null, null, { council: null })).status >= 400);
      await tdb.query(`UPDATE property.community_event_attendee SET rsvp_token_nonce=$2 WHERE id=$1`, [attendeeA.id, attendeeA.nonce]);
    }

    // Every ticket-bearing route, driven three ways: by the person it was minted
    // for, by another resident's session, and by nobody at all. A ticket is
    // IDENTITY and never authority, so the middle case is the one that matters —
    // presenting a valid link while signed in as somebody else must not widen it.
    if (ticketPath) {
      const t = ticketPath.split('?t=')[1];
      ok('A’s photo ticket serves A’s photo to a browser with no session', (await ticketed(ticketPath)).status === 200);
      ok('…and the same ticket presented by resident B’s session is refused',
        (await api('GET', ticketPath, null, tokB)).status >= 400);
      ok('…and the route with no ticket and no session at all is refused',
        (await ticketed(`/api/portal/service-requests/${reqA}/photo`)).status >= 400);
    }
    if (wbDetail?.photoPath) {
      ok('A waste-booking photo link is refused when presented by another resident’s session',
        (await api('GET', wbDetail.photoPath, null, tokB)).status >= 400);
      ok('…and refused with no ticket at all',
        (await ticketed(`/api/portal/waste-bookings/${wbId}/photo`)).status >= 400);
    }
    if (noticeA) {
      // The reuse noticeboard is deliberately different: its ticket names no
      // customer, because the board is published to every signed-in resident and
      // the photograph of a bookcase on a kerb is the point of it. It must still
      // be a signature with an expiry rather than a bare id.
      const nbPath = ((await api('GET', '/api/portal/waste-noticeboard', null, tokB)).body || [])
        .find((n) => n.id === noticeA)?.photoPath;
      ok('A noticeboard photo link is signed, not a bare id', !!nbPath && /\?t=nb\./.test(String(nbPath)));
      if (nbPath) {
        const nt = nbPath.split('?t=')[1].split('&')[0];
        ok('…and it serves the listing photo to any resident, which is what a noticeboard is for',
          (await ticketed(nbPath)).status === 200);
        ok('…while a forged noticeboard signature is refused',
          (await ticketed(`/api/portal/waste-noticeboard/${noticeA}/photo?t=${nt.slice(0, -1)}${nt.endsWith('A') ? 'B' : 'A'}`)).status >= 400);
        ok('…and a noticeboard ticket is not valid on a private photo route',
          (await ticketed(`/api/portal/service-requests/${reqA}/photo?t=${nt}`)).status >= 400);
        ok('…and no request photo ticket is valid on the noticeboard route',
          (await ticketed(`/api/portal/waste-noticeboard/${noticeA}/photo?t=${ticketPath.split('?t=')[1]}`)).status >= 400);
      }
    }

    // -----------------------------------------------------------------------
    section('17. Aggregates and side channels — “is not told it exists”');
    // The rule is not only that a resident cannot open another resident's
    // record. It is that they are not told there is one. So every list, count,
    // catalogue, calendar, search and typeahead on the resident surface is driven
    // as resident C — who has no property, no request and no history — and the
    // WHOLE response is walked for anything of A's.
    // Taken BEFORE the scan below, which legitimately writes as C (it drives the
    // write routes too): a home screen that reads zero is only meaningful while C
    // still has nothing.
    const cSummary = (await api('GET', '/api/portal/summary', null, tokC)).body || {};
    ok('A resident with nothing sees nothing — every count on their home screen is zero',
      cSummary.properties === 0 && cSummary.requests?.total === 0 && cSummary.rates?.accounts === 0 &&
      cSummary.appointments?.upcoming === 0 && cSummary.propertyClaims?.pending === 0,
      JSON.stringify(cSummary));
    ok('…and their notification badge counts only their own', ((await api('GET', '/api/portal/notifications/count', null, tokC)).body || {}).unread === 0);
    ok('…and their inbox is empty', (((await api('GET', '/api/portal/notifications', null, tokC)).body || {}).items || []).length === 0);

    const scanEntries = SURFACE.filter((e) => ['session', 'catalogue', 'shared'].includes(e.how));
    const aggLeaks = [];
    for (const e of scanEntries) {
      const idv = e.id ? e.id() : null;
      if (e.id && idv == null) continue;
      const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
      const res = await api(e.m, p, typeof e.body === 'function' ? e.body() : e.body, tokC);
      const leaks = findLeaks(res.body, [...IDENTITY, ...A_CONTENT]);
      if (leaks.length) aggLeaks.push(`${e.m} ${e.p} → ${leaks.join(', ')}`);
    }
    ok(`None of the ${scanEntries.length} list, count and catalogue routes tells C anything of A’s`,
      aggLeaks.length === 0, aggLeaks.join(' | '));
    // The same walk with NO session at all, over the routes that are open by
    // design. A public page is where a leak reaches the widest audience.
    const anonLeaks = [];
    for (const e of SURFACE.filter((x) => x.how === 'anon')) {
      const idv = e.id ? e.id() : null;
      const p = e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p;
      const res = await api(e.m, p, e.m === 'GET' ? undefined : {});
      const leaks = findLeaks(res.body, [...IDENTITY, ...A_CONTENT]);
      if (leaks.length) anonLeaks.push(`${e.m} ${e.p} → ${leaks.join(', ')}`);
    }
    ok('…and the pages open to a visitor with no account tell them nothing of A’s either',
      anonLeaks.length === 0, anonLeaks.join(' | '));

    // The specific side channels, each one named, because a general walk proves
    // the absence of A's data and these prove the absence of the SHAPE of it.
    // The duplicate check is the one place a resident is deliberately told that
    // somebody else's report exists. What it may never say is WHOSE, or where.
    const cDup = await api('POST', '/api/portal/service-requests/check-duplicates',
      { typeId: pubType.id, location: propRow?.formatted_address }, tokC);
    const cMatches = cDup.body?.matches || [];
    ok('The duplicate check may tell a stranger a report exists at an address they typed', cDup.status < 300,
      `status ${cDup.status} ${JSON.stringify(cDup.body).slice(0, 200)}`);
    ok('…but never who made it', findLeaks(cMatches, IDENTITY).length === 0, findLeaks(cMatches, IDENTITY).join(', '));
    ok('…and never the other reporter’s exact address',
      cMatches.every((m) => m.mine === true || m.location == null), JSON.stringify(cMatches.map((m) => m.location)));
    ok('…and never their description or intake answers',
      cMatches.every((m) => !('description' in m) && !('intakeData' in m) && !('customerId' in m)));
    // The reuse noticeboard publishes a kerbside address on purpose — that is the
    // point of it — but never a person.
    const cBoard = (await api('GET', '/api/portal/waste-noticeboard', null, tokC)).body || [];
    ok('The reuse noticeboard is visible to every resident', Array.isArray(cBoard) && cBoard.length > 0);
    ok('…and names nobody, and never says whose booking a listing came from',
      findLeaks(cBoard, IDENTITY).length === 0 && cBoard.every((n) => !('ownerCustomerId' in n) && !('bookingId' in n) && n.mine === false),
      findLeaks(cBoard, IDENTITY).join(', '));
    /*
     * PINNED, because it is a disclosure and not an accident, and it should stay
     * a decision somebody made rather than one that drifts.
     *
     * `WasteService.syncNoticeboard` fills a listing's displayLocation from
     * `COALESCE(property.formatted_address, booking.location_text)` — so a
     * resident who ticks "offer this for reuse" publishes their own street
     * address to every signed-in resident of the council. That is the point of a
     * kerbside noticeboard: an item nobody can find is an item nobody collects.
     * It is also the only place in the resident surface where one resident's home
     * address is deliberately shown to another, so it is asserted here as the
     * boundary of the rule rather than left to be discovered: the ADDRESS is
     * published, the PERSON is not, and the two must never travel together.
     */
    ok('The board publishes a kerbside address — deliberately — and never a person beside it',
      cBoard.every((n) => typeof n.displayLocation === 'string' && n.displayLocation.length > 0) &&
      cBoard.every((n) => Object.keys(n).every((k) => !/name|email|phone|mobile|customer/i.test(k))),
      JSON.stringify(Object.keys(cBoard[0] || {})));
    // A venue calendar has to show that a hall is taken. It must not show by whom.
    const cCal = (await api('GET', `/api/portal/venues/${ven.id}/calendar`, null, tokC)).body || {};
    ok('The venue calendar shows when a hall is taken and nothing about who took it',
      (cCal.slots || []).every((s) => Object.keys(s).every((k) => k === 'startAt' || k === 'endAt')),
      JSON.stringify((cCal.slots || [])[0] || {}));
    const cTimes = (await api('GET', `/api/portal/appointment-hosts/${host?.id}/times?date=${new Date(Date.now() + 32 * 86400000).toISOString().slice(0, 10)}`, null, tokC)).body || {};
    ok('An appointment slot grid says a time is taken and never who is coming',
      (cTimes.slots || []).every((s) => !('customer' in s) && !('customerId' in s) && !('subject' in s)));
    // The address typeahead reads the property register, which is a gazetteer of
    // addresses — never of the people at them.
    const cAddr = (await api('GET', '/api/portal/address-search?q=Kent', null, tokC)).body || [];
    ok('The address typeahead offers addresses and no resident behind them',
      Array.isArray(cAddr) && findLeaks(cAddr, IDENTITY).length === 0);
    // A query parameter that reaches a query BUILDER is its own attack surface.
    // `scope` on the resident request list is handed to SrService.list, which is
    // the STAFF list — it understands scopes like "possible-claims" and
    // "created-by-staff" that no resident should ever be able to select. The
    // customer filter is applied on top of every one of them, and this walks the
    // whole vocabulary to prove it, plus a few values nobody wrote a branch for.
    const SCOPES = ['all', 'open', 'drafts', 'group', 'overdue', 'nearly-due', 'finalised', 'rated',
      'my-open', 'created-by-me', 'created-by-staff', 'submitted-by-staff', 'created-by-customers',
      'possible-claims', 'possible-hazards', '', 'nonsense', "'; DROP TABLE property.customer; --"];
    const scopeLeaks = [];
    for (const sc of SCOPES) {
      for (const route of ['/api/portal/service-requests', '/api/portal/councillor-requests']) {
        const res = await api('GET', `${route}?scope=${encodeURIComponent(sc)}`, undefined, tokE);
        const rows = Array.isArray(res.body) ? res.body : [];
        if (rows.length) scopeLeaks.push(`${route}?scope=${sc} → ${rows.length} rows`);
        const leaks = findLeaks(res.body, [...IDENTITY, ...A_CONTENT]);
        if (leaks.length) scopeLeaks.push(`${route}?scope=${sc} → ${leaks.join(', ')}`);
      }
    }
    ok('No value of ?scope= widens the request list beyond the resident asking',
      scopeLeaks.length === 0, scopeLeaks.join(' | '));
    ok('…and the customer register is still there afterwards',
      (await tdb.query(`SELECT count(*)::int n FROM property.customer`)).rows[0].n > 0);
    // `excludeId` on the venue time grid names a booking to leave out of the
    // clash check. Naming somebody else's would tell you their slot was free —
    // and, worse, let you book over it.
    const vbRow = (await tdb.query(`SELECT start_at, end_at FROM property.venue_booking WHERE id=$1`, [vbId])).rows[0];
    if (vbRow) {
      const day = new Date(vbRow.start_at).toISOString().slice(0, 10);
      const withExclude = (await api('GET', `/api/portal/venues/${ven.id}/times?date=${day}&duration=120&excludeId=${vbId}`, undefined, tokE)).body?.slots || [];
      const without = (await api('GET', `/api/portal/venues/${ven.id}/times?date=${day}&duration=120`, undefined, tokE)).body?.slots || [];
      ok('Naming another resident’s booking as excludeId does not free up their slot',
        JSON.stringify(withExclude) === JSON.stringify(without), `${without.length} vs ${withExclude.length}`);
    }

    // Registration is the other place existence leaks: telling a stranger that an
    // email is already registered is telling them who has an account here.
    const dupReg = await api('POST', '/api/portal/register', { email: 'securityA@example.com', password: 'guessing1' });
    ok('Registering an email that already has an account is refused', dupReg.status >= 400);
    ok('…without naming the person behind it', findLeaks(dupReg.body, IDENTITY.filter((n) => n.label !== 'A’s email address')).length === 0);

    // -----------------------------------------------------------------------
    section('18. The de-identified paths, field by field');
    // "Corroborated" and "previously reported" are the two paths where a resident
    // is deliberately shown something that belongs to somebody else. Everything
    // about them is asserted here by WALKING THE PAYLOAD rather than by checking
    // the three fields somebody remembered — which is exactly how the leak of
    // A's photograph into B's list survived a suite that had already checked the
    // detail view.
    const bList = (await api('GET', '/api/portal/service-requests', null, tokB)).body || [];
    const bRow = bList.find((r) => r.id === reqA);
    ok('B still sees the request they corroborated', !!bRow);
    if (bRow) {
      // An ALLOW-LIST of keys, not a list of keys to avoid. The de-identified row
      // is built field by field in SrService.deidentifyForeignRow; if a column is
      // ever added to the staff projection and passed through, this fails.
      const ALLOWED_FOREIGN = new Set(['id', 'referenceNumber', 'type', 'typeId', 'category', 'property', 'propertyId',
        'location', 'locationKind', 'locationLabel', 'status', 'statusCode', 'stage', 'color', 'isFinal',
        'receivedDate', 'dueDate', 'finalisedDate', 'overdue', 'isDraft', 'isGroup', 'alsoReported',
        'customer', 'customerId', 'description', 'priority', 'officer', 'officerUserId', 'department',
        'rating', 'intakeData', 'slaOverrideReason', 'isPossibleClaim', 'isPossibleHazard',
        'hasPhoto', 'thumb', 'photoUrl',
        /* The coordinates, added to the register by migration 0309 and named
           here deliberately. They are on this list as fields the de-identifier
           EMITS AS NULL, not as fields it may pass through, and the loop below
           asserts exactly that. A coordinate is an address with more decimal
           places: handing one to the second reporter would undo the whole point
           of showing them "At this location" a screen earlier. */
        'latitude', 'longitude', 'locationSource', 'locationAccuracyM']);
      const unexpected = Object.keys(bRow).filter((k) => !ALLOWED_FOREIGN.has(k));
      ok('…and the row carries only the fields the de-identifier was written to emit',
        unexpected.length === 0, `unexpected: ${unexpected.join(', ')}`);
      // Every field that could identify the other reporter is NULL, not merely
      // absent-looking. Listed one by one so a failure names the field.
      for (const f of ['customer', 'customerId', 'description', 'property', 'propertyId', 'location',
        'latitude', 'longitude', 'locationSource', 'locationAccuracyM',
        'intakeData', 'officer', 'officerUserId', 'department', 'rating', 'priority',
        'slaOverrideReason', 'isPossibleClaim', 'isPossibleHazard']) {
        ok(`…with ${f} emptied on the corroborated row`, bRow[f] == null, JSON.stringify(bRow[f]));
      }
      ok('…no photograph, inline or by link, and not even a flag saying there is one',
        !bRow.thumb && !bRow.photoUrl && bRow.hasPhoto !== true);
      ok('…and nothing anywhere in the row identifies A, names A, or gives A’s address',
        findLeaks(bRow, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).length === 0,
        findLeaks(bRow, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).join(', '));
      ok('…while it still says enough to be useful: a reference, a type and a status',
        !!bRow.referenceNumber && !!bRow.type && !!bRow.status && bRow.alsoReported === true);
    }
    const bDetail = (await api('GET', `/api/portal/service-requests/${reqA}`, null, tokB)).body || {};
    ok('B’s detail view of the corroborated request is marked as such', bDetail.corroborated === true);
    ok('…carries no photograph and no intake answers', bDetail.photo == null && (bDetail.intake || []).length === 0);
    ok('…carries no comment thread, so neither reporter reads the other’s words',
      (bDetail.timeline || []).every((t) => t.kind === 'status') && (bDetail.timeline || []).every((t) => t.authorKind === 'council'));
    ok('…and nothing anywhere in it identifies A or gives A’s address',
      findLeaks(bDetail, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).length === 0,
      findLeaks(bDetail, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).join(', '));
    // The whole of B's portal, walked in one pass. Not a chosen endpoint — every
    // GET on the resident surface that B is entitled to call.
    //
    // The needles here are A's IDENTITY and A's private CONTENT, not A's address.
    // That distinction is deliberate and is the honest line: the property
    // register is a gazetteer, and the address typeahead is supposed to offer
    // "12 Kentucky Street" to anybody typing "Kent" — the town has that address
    // whether or not A lives there. What must never happen is an address arriving
    // ATTACHED to a person, which is what the corroborated-row and duplicate-match
    // assertions above test with A_ADDRESS in the needle list.
    const bWide = [];
    for (const e of SURFACE.filter((x) => x.m === 'GET' && ['session', 'catalogue'].includes(x.how))) {
      const idv = e.id ? e.id() : null;
      if (e.id && idv == null) continue;
      const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
      const leaks = findLeaks((await api('GET', p, undefined, tokB)).body, [...IDENTITY, ...A_CONTENT]);
      if (leaks.length) bWide.push(`GET ${e.p} → ${leaks.join(', ')}`);
    }
    ok('Across every read on B’s whole portal, nothing of A’s appears — no identity, no private content',
      bWide.length === 0, bWide.join(' | '));

    // -----------------------------------------------------------------------
    section('19. After an erasure, nothing of that resident is reachable');
    // The mechanics of erasure are proved in db/custtest.js — every text column
    // in the database, the tombstones, the certificate. What is proved HERE is
    // the resident-facing half of it, which no other suite asks: once a person
    // has been erased, can anybody still reach anything of theirs through the
    // portal? Their own session, another resident's session, a list, a search.
    const cReq = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, location: 'Onlooker Parade', locationKind: 'street', description: 'Cee Onlooker private report' }, tokC);
    const cReqId = cReq.body?.id;
    const cMsg = (await tdb.query(
      `INSERT INTO property.notification_message (category_id, title, body, status, audience, customer_id)
       VALUES ($1,'For Cee','A private notice for Cee Onlooker','sent','customer',$2) RETURNING id`, [catRow.id, custCId])).rows[0];
    await tdb.query(
      `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status) VALUES ($1,$2,'inapp','delivered')`,
      [cMsg.id, custCId]);
    /* AND A HARDSHIP APPLICATION, WITH THE DOCUMENT THAT PROVES IT.
       property.attachment is polymorphic, so the erasure plan has to name each
       entity_code it covers by hand, and it named only 'customer'. A hardship
       application is its own file with its own entity_code, so the Centrelink
       income statement a resident supplied to prove hardship was reached by
       nothing in the plan: the erasure ran, verified, certified and reported
       success, and the statement was still in the database and on the file store.
       The global name sweep hid it rather than covering it, because the file NAME
       is swept and the bytes are not. */
    const cAsmt = (await tdb.query(
      `INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active)
       VALUES ('SECTEST-ERASE',$1,300,true) RETURNING id::text`, [prop.id])).rows[0].id;
    const cHard = (await tdb.query(
      `INSERT INTO property.hardship_application (assessment_id, applicant_customer_id, applicant, reason, relief_type, status, applied_date)
       VALUES ($1,$2,'Cee Onlooker','Cee Onlooker reduced hours','payment_plan','applied',CURRENT_DATE) RETURNING id::text`,
      [cAsmt, custCId])).rows[0].id;
    const cDocUp = await api('POST', '/api/attachments', {
      entityCode: 'hardship_application', recordId: cHard, fileName: 'cee-centrelink.txt',
      contentType: 'text/plain', dataBase64: Buffer.from('CEE-CENTRELINK-BYTES', 'utf8').toString('base64'),
    }, staffTok);
    ok('Resident C has records of their own before being erased, including a hardship application and the statement behind it',
      !!cReqId && cDocUp.status < 300
      && (await tdb.query(`SELECT count(*)::int n FROM property.attachment WHERE entity_code='hardship_application' AND record_id=$1`, [cHard])).rows[0].n === 1,
      `status ${cReq.status}, doc ${cDocUp.status}`);
    const C_IDENTITY = [
      { label: 'C’s surname', value: 'Onlooker' },
      { label: 'C’s email address', value: 'securityC@example.com' },
      { label: 'C’s customer id', value: custCId },
    ];

    // Two officers, because the officer who approves an erasure may not carry it
    // out. gloria approves; a second account executes.
    const eraseRole = await api('POST', '/api/roles',
      { name: 'Security Suite Eraser', permissions: ['privacy.view', 'privacy.edit', 'privacy.assess', 'privacy.execute'] }, staffTok);
    await api('POST', '/api/users', { username: 'eraser.sec', password: 'eraser1234', displayName: 'Erasure Officer', roleId: eraseRole.body?.id, mustChangePassword: false }, staffTok);
    const tokEraser = (await api('POST', '/api/auth/login', { username: 'eraser.sec', password: 'eraser1234' })).body?.token;
    ok('A second authorised officer can sign in to carry out the erasure', !!tokEraser);

    const erq = await api('POST', '/api/privacy/erasure-requests',
      { customerId: custCId, source: 'request', requesterName: 'Cee Onlooker', grounds: 'Asked for their record to be erased' }, staffTok);
    const erqId = erq.body?.id;
    await api('POST', `/api/privacy/erasure-requests/${erqId}/verify`, { method: 'Portal login plus licence sighted' }, staffTok);
    // Set aside whatever the assessment blocks on, generically: this suite is not
    // testing the rules (custtest.js does that), it is testing what a resident can
    // reach afterwards, so it clears the way rather than hand-picking codes.
    let assessed = await api('POST', `/api/privacy/erasure-requests/${erqId}/assess`, {}, staffTok);
    const blocks = (assessed.body?.findings || []).filter((f) => f.effect === 'block' && f.fired);
    if (blocks.length) {
      assessed = await api('POST', `/api/privacy/erasure-requests/${erqId}/assess`,
        { overrides: blocks.map((b) => ({ code: b.code, reason: 'Cleared with the resident for this test' })) }, staffTok);
    }
    const decided = await api('POST', `/api/privacy/erasure-requests/${erqId}/decide`, { decision: 'approve', reason: 'Valid request, blocks cleared.' }, staffTok);
    ok('The erasure is approved', decided.status < 300 && decided.body?.status === 'approved', `status ${decided.status} ${JSON.stringify(decided.body).slice(0, 200)}`);
    ok('…and the officer who approved it cannot also carry it out',
      (await api('POST', `/api/privacy/erasure-requests/${erqId}/execute`, {}, staffTok)).status === 403);
    const exec = await api('POST', `/api/privacy/erasure-requests/${erqId}/execute`, {}, tokEraser);
    ok('…while a second authorised officer can', exec.status < 300, `status ${exec.status} ${JSON.stringify(exec.body).slice(0, 200)}`);
    let erased = null;
    for (let i = 0; i < 40 && !erased; i++) {
      const st = (await api('GET', `/api/privacy/erasure-requests/${erqId}`, null, staffTok)).body;
      if (st?.status === 'completed' || st?.status === 'failed') erased = st;
      if (!erased) await sleep(500);
    }
    ok('The erasure completes', erased?.status === 'completed', erased ? `${erased.status}: ${erased.error || ''}` : 'timed out');

    // Now the part that matters to a resident.
    ok('The erased resident’s own session no longer opens anything',
      (await api('GET', '/api/portal/summary', null, tokC)).status === 401);
    ok('…and they cannot sign in again',
      (await api('POST', '/api/portal/login', { email: 'securityC@example.com', password: 'secretC1' })).status >= 400);
    // The account row survives on purpose — it is the council's record that an
    // account existed — but everything that could sign in to it, or say who it
    // belonged to, is destroyed. Asserted as the RULE ("nothing of theirs is
    // reachable") rather than as the mechanism, because the mechanism is
    // erasure.plan.ts's business and db/custtest.js proves it column by column.
    const acct = (await tdb.query(
      `SELECT email::text AS email, password_hash, is_active FROM property.portal_account WHERE customer_id=$1`, [custCId])).rows[0];
    ok('…and their sign-in address and password are destroyed, and the account deactivated',
      !!acct && acct.is_active === false && acct.password_hash === null &&
      /@erased\.invalid$/.test(acct.email) && !/securityc/i.test(acct.email), JSON.stringify(acct));
    // The delivery rows survive as the council's evidence that it told somebody
    // something. What must not survive is the message it told them, or the
    // address it went to.
    const deliv = (await tdb.query(
      `SELECT d.sent_to, d.error, m.title, m.body
         FROM property.notification_delivery d JOIN property.notification_message m ON m.id=d.message_id
        WHERE d.customer_id=$1`, [custCId])).rows;
    ok('…and every notice written to them is emptied of its content and its address',
      deliv.length > 0 && deliv.every((d) => d.sent_to === null && d.error === null &&
        !/Onlooker/i.test(`${d.title || ''} ${d.body || ''}`)), JSON.stringify(deliv).slice(0, 300));
    /* THE ERASURE PLAN'S NEW ENTRY, asserted as the outcome a council has to be
       able to certify rather than as the SQL that produces it. The DECISION on the
       application survives by design (HARDSHIP_DECISION_RETAINED: it changed what
       was charged and it can be appealed); the evidence behind it does not, and
       the supplied FILES are that evidence exactly as the income and expense
       items are. */
    const cHardDocs = (await tdb.query(
      `SELECT count(*)::int n FROM property.attachment WHERE entity_code='hardship_application' AND record_id=$1`, [cHard])).rows[0].n;
    const cHardRow = (await tdb.query(
      `SELECT applicant, reason, relief_type, status FROM property.hardship_application WHERE id=$1`, [cHard])).rows[0];
    ok('…and the documents supplied with their hardship application are destroyed, which nothing in the plan reached before: a Centrelink statement outlived the erasure that certified it was gone',
      cHardDocs === 0, `${cHardDocs} document(s) left on the application`);
    ok('…while the DECISION on that application survives, de-identified, because it changed what was charged and can be appealed',
      !!cHardRow && cHardRow.relief_type === 'payment_plan' && !/Onlooker/i.test(`${cHardRow.applicant || ''} ${cHardRow.reason || ''}`),
      JSON.stringify(cHardRow || {}));
    ok('…and their push devices are gone entirely, endpoint and keys',
      (await tdb.query(`SELECT count(*)::int n FROM platform.push_subscription WHERE customer_id=$1`, [custCId])).rows[0].n === 0);
    ok('…and the customer record itself no longer names anybody',
      !/Onlooker/i.test(JSON.stringify((await tdb.query(
        `SELECT full_name, first_name, last_name, email::text AS email, mobile FROM property.customer WHERE id=$1`, [custCId])).rows[0])));
    ok('Another resident cannot open the erased resident’s request',
      (await api('GET', `/api/portal/service-requests/${cReqId}`, null, tokB)).status >= 400);
    // A wide walk of B's portal for anything of C's — the same walk section 18
    // does for A, because "erased" has to mean erased from the reachable surface
    // and not merely from the table somebody remembered.
    const cResidue = [];
    for (const e of SURFACE.filter((x) => x.m === 'GET' && ['session', 'catalogue'].includes(x.how))) {
      const idv = e.id ? e.id() : null;
      if (e.id && idv == null) continue;
      const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
      const leaks = findLeaks((await api('GET', p, undefined, tokB)).body, C_IDENTITY);
      if (leaks.length) cResidue.push(`GET ${e.p} → ${leaks.join(', ')}`);
    }
    ok('Nothing anywhere on another resident’s portal still carries the erased resident',
      cResidue.length === 0, cResidue.join(' | '));
    ok('…and the duplicate check no longer names their report’s address as theirs',
      findLeaks((await api('POST', '/api/portal/service-requests/check-duplicates',
        { typeId: pubType.id, location: 'Onlooker Parade' }, tokB)).body, C_IDENTITY).length === 0);
    // Erasure de-identifies history; it does not rewrite it. The request still
    // exists as a tombstone so the council's record of the work is intact.
    // Erasure de-identifies history; it does not rewrite it. The request stays,
    // still pointing at a customer row that no longer says who anybody is, and
    // its own text has had the person swept out of it.
    const cReqRow = (await tdb.query(
      `SELECT sr.description, sr.location_text, c.erased_at, c.full_name
         FROM property.service_request sr LEFT JOIN property.customer c ON c.id=sr.customer_id
        WHERE sr.id=$1`, [cReqId])).rows[0];
    ok('…while the council’s own record that the work happened survives, de-identified',
      !!cReqRow && cReqRow.erased_at != null &&
      !/Onlooker/i.test(`${cReqRow.description || ''} ${cReqRow.location_text || ''} ${cReqRow.full_name || ''}`),
      JSON.stringify(cReqRow));

    // -----------------------------------------------------------------------
    section('20. Storage side channels — replay, error text and the log file');
    // A cache, a log line, an error message and an idempotency record are all
    // places a response can come to rest OUTSIDE the access control that produced
    // it. Each one is a way for a resident's data to reach somebody it was never
    // sent to, and none of them is visible from the endpoint that wrote it.

    // (a) Idempotency-Key replay. The key is a value the CLIENT chooses, the
    //     stored response is whatever the handler returned, and the replay path
    //     hands that stored response back to whoever presents the key. If the
    //     record is not bound to the person who created it, then a key is a
    //     bearer token for somebody else's response body.
    const idemKey = 'securitytest-shared-key-0001';
    const aWrite = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, propertyId: prop.id, description: 'Idempotency probe by A', locationKind: 'property' },
      tokA, { headers: { 'Idempotency-Key': idemKey } });
    ok('Resident A makes a write carrying an idempotency key', aWrite.status < 300 && !!aWrite.body?.id, `status ${aWrite.status}`);
    const bReplay = await api('POST', '/api/portal/service-requests',
      { typeId: pubType.id, location: 'B Street', locationKind: 'street', description: 'Idempotency probe by B' },
      tokB, { headers: { 'Idempotency-Key': idemKey } });
    ok('Resident B presenting A’s idempotency key is NOT handed A’s stored response',
      bReplay.body?.id !== aWrite.body?.id,
      `A got ${aWrite.body?.id}, B got ${bReplay.body?.id}`);
    ok('…and B’s own write still happens rather than being swallowed as a replay',
      bReplay.status < 300 && !!bReplay.body?.id &&
      (await tdb.query(`SELECT customer_id FROM property.service_request WHERE id=$1`, [bReplay.body?.id || NOBODY])).rows[0]?.customer_id === custBId,
      `status ${bReplay.status}`);
    ok('…while A replaying A’s OWN key still gets A’s stored response, which is the point of the feature',
      (await api('POST', '/api/portal/service-requests',
        { typeId: pubType.id, propertyId: prop.id, description: 'Idempotency probe by A', locationKind: 'property' },
        tokA, { headers: { 'Idempotency-Key': idemKey } })).body?.id === aWrite.body?.id);

    // (b) A push subscription is addressed by an endpoint URL. Anyone who learns
    //     one must not be able to move it onto their own account: that would take
    //     the other resident's notifications off their phone, and put the
    //     attacker's own notices onto it.
    const stolen = await api('POST', '/api/portal/push/subscribe', {
      endpoint: 'https://push.example.test/securityA-device',
      keys: { p256dh: Buffer.alloc(65, 7).toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') },
      deviceLabel: 'B’s phone',
    }, tokB);
    const deviceOwner = (await tdb.query(
      `SELECT customer_id FROM platform.push_subscription WHERE endpoint='https://push.example.test/securityA-device'`)).rows[0]?.customer_id;
    ok('A resident cannot take over another resident’s push subscription by naming its endpoint',
      deviceOwner === custA.id, `owner is now ${deviceOwner === custBId ? 'B' : deviceOwner}`);
    ok('…and A’s device is still on A’s own list',
      ((await api('GET', '/api/portal/push/config', null, tokA)).body?.devices || []).some((d) => d.id === pushDeviceA));
    ok('…and B is not told whose device it was', findLeaks(stolen.body, IDENTITY).length === 0);

    // (c) Refusals are written by people, and a helpful refusal is where somebody
    //     puts the name of the record being refused.
    const refusals = [];
    for (const e of idorEntries) {
      const idv = e.id ? e.id() : null;
      const p = (e.id ? e.p.replace(/:[A-Za-z]+/, String(idv)) : e.p) + (e.q ? `?${e.q}` : '');
      const res = await api(e.m, p, typeof e.body === 'function' ? e.body() : e.body, tokB);
      const leaks = findLeaks(res.text, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]);
      if (leaks.length) refusals.push(`${e.m} ${e.p} → ${leaks.join(', ')}`);
    }
    ok('No refusal message names the resident, the address or the content it is refusing',
      refusals.length === 0, refusals.join(' | '));

    // (d) The log file. Logging is off by default and this run turns it on with
    //     LOG_HTTP=all, so every request line is written — which is exactly the
    //     configuration a council troubleshooting a problem will be running when
    //     it matters. A log is a copy of the system's activity that sits outside
    //     every permission the product has.
    let logText = '';
    try {
      for (const f of fs.readdirSync(LOG_DIR)) logText += fs.readFileSync(path.join(LOG_DIR, f), 'utf8');
    } catch {}
    ok('The server wrote a log for this run', logText.length > 0, `${logText.length} bytes`);
    const logLeaks = findLeaks(logText, [
      { label: 'a resident’s name', value: 'Quibblesworth' },
      { label: 'a resident’s email address', value: 'securityA@example.com' },
      { label: 'a resident’s mobile number', value: '0400111222' },
      { label: 'a resident’s password', value: 'secretA1' },
      { label: 'a card number', value: '4242424242424242' },
      { label: 'a bank account number', value: '12345678' },
      { label: 'a session token', value: String(tokA || '').slice(0, 24) },
    ]);
    ok('…and it contains no resident name, contact detail, card, bank account, password or session token',
      logLeaks.length === 0, logLeaks.join(', '));

    // (e) The council-level cache holds configuration, never resident data. The
    //     way to test that from outside is to ask for the cached things as a
    //     resident who has nothing and walk what comes back.
    const cachedish = ['/api/portal/app-config', '/api/portal/account/fields', '/api/portal/service-request-types',
      '/api/portal/waste-types', '/api/portal/permit-types', '/api/portal/venue-lookups', '/api/portal/location-types'];
    const cacheLeaks = [];
    for (const p of cachedish) {
      const leaks = findLeaks((await api('GET', p, undefined, tokE)).body, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]);
      if (leaks.length) cacheLeaks.push(`${p} → ${leaks.join(', ')}`);
    }
    ok('The cached, council-level catalogues carry council configuration and no resident’s data',
      cacheLeaks.length === 0, cacheLeaks.join(' | '));

    // -----------------------------------------------------------------------
    section('21. Which committee a meeting belongs to is an ENTITLEMENT');
    /* Migration 0269 made committee membership the entitlement to a committee's
       closed session papers, and CommitteeService refuses to write membership, or
       to flip mayor_ex_officio, without governance.confidential — on the stated
       reasoning that you should not be able to hand out access to papers you may
       not read yourself.

       property.gov_meeting.committee_id decides exactly the same thing from the
       other end: membership says which meetings a councillor may read, and
       committee_id says which councillors may read a meeting. It was written by an
       ordinary PATCH of the meeting, which derives governance.edit, and was not
       gated at all. Signed in as an officer with governance.edit and NOT
       governance.confidential, both of these answered 200: the published
       committee meeting MTG-00003 was re-pointed from Works at ARIC and an ARIC
       member read the Works closed session in full; and on an extraordinary
       meeting of a committee, committee_id was cleared, which the entitlement rule
       reads as "the whole council" and which therefore handed that committee's
       closed session to EVERY serving councillor.

       It was audited throughout — audit.audit_log carries committee_id in
       changed_keys with the acting user — so it was answerable afterwards. An
       audit trail is not an access control, and this section is the attack. */
    const govRole = await api('POST', '/api/roles',
      { name: 'Security Suite Governance Officer', permissions: ['governance.view', 'governance.edit'] }, staffTok);
    const govRoleId = govRole.body?.id;
    await api('POST', '/api/users',
      { username: 'gov.sec', password: 'govsec123', displayName: 'Gareth Oversight', roleId: govRoleId }, staffTok);
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='gov.sec'`);
    const tokGov = (await api('POST', '/api/auth/login', { username: 'gov.sec', password: 'govsec123' })).body?.token;
    const confRole = await api('POST', '/api/roles',
      { name: 'Security Suite Governance Confidential', permissions: ['governance.view', 'governance.edit', 'governance.confidential'] }, staffTok);
    const confRoleId = confRole.body?.id;
    await api('POST', '/api/users',
      { username: 'conf.sec', password: 'confsec123', displayName: 'Coral Fidelio', roleId: confRoleId }, staffTok);
    await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username='conf.sec'`);
    const tokConf = (await api('POST', '/api/auth/login', { username: 'conf.sec', password: 'confsec123' })).body?.token;
    ok('Two governance officers sign in: one with governance.edit, one who may also read a closed session',
      !!tokGov && !!tokConf);

    const idOf = async (sql, params = []) => (await tdb.query(sql, params)).rows[0]?.id || NOBODY;
    const worksId = await idOf(`SELECT id::text AS id FROM property.committee WHERE code='WORKS'`);
    const aricId = await idOf(`SELECT id::text AS id FROM property.committee WHERE code='ARIC'`);
    const mtg3 = await idOf(`SELECT id::text AS id FROM property.gov_meeting WHERE reference='MTG-00003'`);
    /* A councillor who sits on ARIC and has never sat on Works. Seed 0121 puts
       Trevor Nash in the chair of ARIC and nowhere near Works, which is what makes
       him the right probe: if the meeting moves, he is entitled to it, and the
       entitlement function is asked rather than a screen. */
    const aricOnlyCust = (await tdb.query(
      `SELECT cr.customer_id::text AS id FROM property.councillor cr
        WHERE cr.full_name = 'Trevor Nash'`)).rows[0]?.id || NOBODY;
    const mayRead = async (meeting, customer) =>
      (await tdb.query(`SELECT property.gov_may_read_pack($1,$2) AS v`, [meeting, customer])).rows[0].v;
    const committeeOf = async (meeting) =>
      (await tdb.query(`SELECT committee_id::text AS c FROM property.gov_meeting WHERE id=$1`, [meeting])).rows[0]?.c || null;
    ok('The demonstration council has a published committee meeting, two committees and a councillor on only one of them',
      mtg3 !== NOBODY && worksId !== NOBODY && aricId !== NOBODY && aricOnlyCust !== NOBODY
      && (await committeeOf(mtg3)) === worksId && (await mayRead(mtg3, aricOnlyCust)) === false,
      `meeting ${mtg3}, committee ${await committeeOf(mtg3)}`);

    // (a) The attack itself, with governance.edit and nothing more.
    const moveByGov = await api('PATCH', `/api/governance/meetings/${mtg3}`, { committeeId: aricId }, tokGov);
    ok('An officer with governance.edit and NOT governance.confidential cannot re-point a committee meeting at another committee',
      moveByGov.status === 403, `status ${moveByGov.status}`);
    ok('…and the entitlement did not move: a councillor on the other committee still cannot read the closed session',
      (await committeeOf(mtg3)) === worksId && (await mayRead(mtg3, aricOnlyCust)) === false);
    ok('…and the refusal names the permission it wants, not the confidential business it is protecting',
      /governance\.confidential/.test(JSON.stringify(moveByGov.body || {}))
      && !/Tender T26-14|Bellevue Road/i.test(JSON.stringify(moveByGov.body || {})),
      JSON.stringify(moveByGov.body || {}).slice(0, 160));
    ok('…while the same officer can still edit the parts of a meeting that grant nobody anything',
      (await api('PATCH', `/api/governance/meetings/${mtg3}`, { location: 'Council Chamber, Rusden Street' }, tokGov)).status < 300);
    ok('…and re-saving the form with the committee UNCHANGED is not a change, so it is not refused',
      (await api('PATCH', `/api/governance/meetings/${mtg3}`, { committeeId: worksId, location: 'Council Chamber' }, tokGov)).status < 300);

    // (b) The same move by somebody who MAY read a closed session: allowed, but
    //     not silently, because the agenda is already published.
    const noReason = await api('PATCH', `/api/governance/meetings/${mtg3}`, { committeeId: aricId }, tokConf);
    ok('Even with governance.confidential, moving a PUBLISHED meeting needs a reason on the record',
      noReason.status === 409 && noReason.body?.code === 'COMMITTEE_MOVE_REASON_REQUIRED',
      `status ${noReason.status}, code ${noReason.body?.code}`);
    ok('…the refusal changed nothing, and says how many councillors would lose the papers and how many would gain them',
      (await committeeOf(mtg3)) === worksId
      && typeof noReason.body?.losing === 'number' && typeof noReason.body?.gaining === 'number');
    const REASON = 'MTG-00003 was created against the wrong committee; Council resolved this as ARIC business.';
    const withReason = await api('PATCH', `/api/governance/meetings/${mtg3}`, { committeeId: aricId, reason: REASON }, tokConf);
    ok('…and with a reason it is allowed, and the response says whose papers just moved',
      withReason.status < 300 && withReason.body?.committeeMoved?.to === 'Audit, Risk and Improvement Committee',
      `status ${withReason.status}, ${JSON.stringify(withReason.body || {}).slice(0, 140)}`);
    const moveRec = (await tdb.query(
      `SELECT p.note, u.username FROM property.gov_publication p
         LEFT JOIN platform.app_user u ON u.id = p.published_by
        WHERE p.meeting_id=$1 AND p.is_amendment AND p.note LIKE 'Committee changed after publication%'
        ORDER BY p.published_at DESC LIMIT 1`, [mtg3])).rows[0];
    ok('…and the record can answer who moved it, when, and WHY, where the governance team can read it',
      !!moveRec && moveRec.username === 'conf.sec' && moveRec.note.includes(REASON),
      JSON.stringify(moveRec || null).slice(0, 200));

    // (c) The direction that re-opens the whole over-grant migration 0269 closed.
    //     'extraordinary' is the one category the consistency trigger leaves free
    //     in both directions, and NULL is what the rule reads as "the whole
    //     council".
    const extType = ((await api('GET', '/api/governance/meeting-types', null, staffTok)).body || [])
      .find((t) => t.category === 'extraordinary');
    const extMade = await api('POST', '/api/governance/meetings', {
      title: 'Extraordinary meeting of the Works and Infrastructure Committee',
      meetingTypeId: extType?.id, committeeId: worksId,
      meetingDate: new Date(Date.now() + 26 * 86400000).toISOString().slice(0, 10),
    }, staffTok);
    const extId = extMade.body?.id || NOBODY;
    await tdb.query(`UPDATE property.gov_meeting SET agenda_published_at=now(), status='agenda_published' WHERE id=$1`, [extId]);
    ok('An extraordinary meeting OF A COMMITTEE can be created and published, which is a thing councils really do',
      extId !== NOBODY && (await committeeOf(extId)) === worksId && (await mayRead(extId, aricOnlyCust)) === false,
      `create status ${extMade.status}`);
    const clearByGov = await api('PATCH', `/api/governance/meetings/${extId}`, { committeeId: null }, tokGov);
    ok('Clearing the committee needs governance.confidential too, because NULL means "the whole council"',
      clearByGov.status === 403 && (await committeeOf(extId)) === worksId && (await mayRead(extId, aricOnlyCust)) === false,
      `status ${clearByGov.status}`);
    const clearNoAck = await api('PATCH', `/api/governance/meetings/${extId}`, { committeeId: null, reason: REASON }, tokConf);
    ok('…and even then it is refused until the consequence is acknowledged, because the officer cannot otherwise tell what they are doing',
      clearNoAck.status === 400 && clearNoAck.body?.code === 'COMMITTEE_CLEARED_UNACKNOWLEDGED'
      && (await committeeOf(extId)) === worksId,
      `status ${clearNoAck.status}, code ${clearNoAck.body?.code}`);
    ok('…and the refusal names the number of councillors who would gain the closed session, rather than saying "not allowed"',
      Number(clearNoAck.body?.servingCouncillors || 0) > 1
      && /every serving councillor/i.test(String(clearNoAck.body?.message || '')),
      JSON.stringify(clearNoAck.body || {}).slice(0, 200));
    const clearedOk = await api('PATCH', `/api/governance/meetings/${extId}`,
      { committeeId: null, reason: 'Council resolved to hold this as an extraordinary meeting of the whole council.', acknowledgeWholeCouncil: true }, tokConf);
    ok('…and once it IS acknowledged it goes through, and the widening is recorded rather than silent',
      clearedOk.status < 300 && (await committeeOf(extId)) === null && (await mayRead(extId, aricOnlyCust)) === true
      && (await tdb.query(
        `SELECT count(*)::int AS n FROM property.gov_publication
          WHERE meeting_id=$1 AND is_amendment AND note LIKE 'Committee changed after publication%'`, [extId])).rows[0].n === 1,
      `status ${clearedOk.status}`);

    // (d) The other end of the SAME rule. The Mayor is an ex officio member of
    //     every committee constituted with her (ruling 1, defaulted ON), so
    //     is_mayor on one register row grants every committee's pack at once —
    //     which is why CommitteeService gates mayor_ex_officio.
    const councillorList = (await api('GET', '/api/governance/councillors', null, tokGov)).body || [];
    const notMayor = councillorList.find((cr) => !cr.isMayor && cr.fullName === 'Trevor Nash') || councillorList.find((cr) => !cr.isMayor);
    const mayorFlip = await api('PATCH', `/api/governance/councillors/${notMayor?.id}`, { isMayor: true }, tokGov);
    ok('Making somebody Mayor needs governance.confidential, because the Mayor reads every committee she is constituted with',
      mayorFlip.status === 403
      && (await tdb.query(`SELECT is_mayor FROM property.councillor WHERE id=$1`, [notMayor?.id || NOBODY])).rows[0]?.is_mayor === false,
      `status ${mayorFlip.status}`);
    ok('…while the register is still maintainable with governance.edit alone, which is what that officer is for',
      (await api('PATCH', `/api/governance/councillors/${notMayor?.id}`, { ward: 'Rusden Ward' }, tokGov)).status < 300);

    /* (e) THE SEAT ITSELF, WHICH IS THE WIDEST GRANT OF THE THREE.
     *
     * is_active, term_start, term_end and the customer link are the four
     * conditions in property.gov_serving_councillor_id, and between them they
     * decide whether somebody is a serving councillor at all — which is wider
     * than any committee membership, because a serving councillor reads every
     * published WHOLE-COUNCIL meeting's confidential pack. Only is_mayor was
     * gated. The argument written in the code for leaving these was that loading
     * the register after an election is the governance team's ordinary job, and
     * that argument was checked against the shipped roles and does not hold: of
     * the four roles that hold governance.edit (administrator,
     * governance_officer, records_officer, report_author), the two that maintain
     * this register also hold governance.confidential, so nothing is lost.
     *
     * The direction matters as much as the gate, and it is asserted BOTH ways
     * below: taking a seat away must never need a rarer permission than giving
     * one, or the officer who notices at 4pm that somebody who resigned is still
     * reading the packs cannot act at 4pm. Migration 0271 settled that principle
     * in words for property.customer.is_councillor; this is the same principle on
     * the register's own columns. */
    const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
    const seatRow = (await tdb.query(
      `INSERT INTO property.councillor (full_name, ward, is_active, term_start, term_end, sort_order)
       VALUES ('Security Suite Seat', 'Test Ward', false, CURRENT_DATE - 100, CURRENT_DATE - 1, 900)
       RETURNING id::text`)).rows[0].id;
    const seatState = async () => (await tdb.query(
      `SELECT is_active, to_char(term_start,'YYYY-MM-DD') s, to_char(term_end,'YYYY-MM-DD') e, customer_id::text c
         FROM property.councillor WHERE id=$1`, [seatRow])).rows[0];
    const patchSeat = (body, tok) => api('PATCH', `/api/governance/councillors/${seatRow}`, body, tok);

    const activate = await patchSeat({ isActive: true }, tokGov);
    ok('Re-activating a seat in the elected members register needs governance.confidential, because an active seat reads every whole-council closed session',
      activate.status === 403 && (await seatState()).is_active === false, `status ${activate.status}`);
    ok('…and the refusal says which way round the rule works, so an officer is not left thinking revocation is blocked too',
      /never harder than giving it/i.test(String(activate.body?.message || '')),
      String(activate.body?.message || '').slice(0, 160));
    const extendEnd = await patchSeat({ termEnd: null }, tokGov);
    const moveEndOut = await patchSeat({ termEnd: isoDay(Date.now() + 365 * 86400000) }, tokGov);
    const moveStartBack = await patchSeat({ termStart: '2000-01-01' }, tokGov);
    const clearStart = await patchSeat({ termStart: null }, tokGov);
    ok('…and so does every widening of a term: clearing the end date, pushing it out, pulling the start back, or clearing the start',
      [extendEnd, moveEndOut, moveStartBack, clearStart].every((r) => r.status === 403)
      && (await seatState()).e === isoDay(Date.now() - 86400000),
      [extendEnd, moveEndOut, moveStartBack, clearStart].map((r) => r.status).join(','));

    /* NARROWING, with the same officer and the same permission. Every one of these
       makes the seat LESS entitled, or leaves it exactly where it is. */
    const narrowEnd = await patchSeat({ termEnd: '2010-01-01' }, tokGov);
    const laterStart = isoDay(Date.now());
    const narrowStart = await patchSeat({ termStart: laterStart }, tokGov);
    const unchanged = await patchSeat({ isActive: false, termStart: laterStart, termEnd: '2010-01-01' }, tokGov);
    ok('Shortening a term, starting it later, and re-sending the row unchanged all go through on governance.edit alone',
      [narrowEnd, narrowStart, unchanged].every((r) => r.status < 300),
      [narrowEnd, narrowStart, unchanged].map((r) => r.status).join(','));

    /* THE CUSTOMER LINK. It is the join gov_serving_councillor_id runs through,
       and this path also sets property.customer.is_councillor — the very column
       migration 0271 put behind governance.confidential when the CUSTOMERS module
       writes it. Left open here, that gate would have been reachable around. */
    /* A customer of this section's own, created here rather than borrowed: the
       resident fixtures this suite builds earlier are erased by section 19, and a
       link test pointed at an erased record proves nothing. */
    const linkTarget = (await tdb.query(
      `INSERT INTO property.customer (full_name, kind) VALUES ('Security Suite Seat Holder','person') RETURNING id::text`)).rows[0].id;
    const linkGov = await patchSeat({ customerId: linkTarget }, tokGov);
    ok('Linking a register row to a customer record needs it too, or migration 0271’s gate on customer.is_councillor is reachable around it',
      linkGov.status === 403 && (await seatState()).c === null
      && (await tdb.query(`SELECT is_councillor FROM property.customer WHERE id=$1`, [linkTarget])).rows[0].is_councillor === false,
      `status ${linkGov.status}`);
    const linkConf = await patchSeat({ customerId: linkTarget }, tokConf);
    ok('…and an officer who holds it can still do it, so the register is maintainable by the team that maintains it',
      linkConf.status < 300 && (await seatState()).c === linkTarget
      && (await tdb.query(`SELECT is_councillor FROM property.customer WHERE id=$1`, [linkTarget])).rows[0].is_councillor === true,
      `status ${linkConf.status}`);
    const unlink = await patchSeat({ customerId: null }, tokGov);
    ok('…while UNLINKING is a revocation and needs nothing extra at all',
      unlink.status < 300 && (await seatState()).c === null, `status ${unlink.status}`);

    /* THE CREATE PATH IS THE SAME GRANT BY A SHORTER ROUTE: a new row is created
       active with no term bounds, and this method then sets the customer flag, so
       an officer could otherwise have made themselves a serving councillor in one
       POST. An UNLINKED row grants nothing — the entitlement function starts FROM
       property.councillor and JOINs property.customer — so naming a new chamber is
       still an ordinary governance.edit job. */
    const createLinked = await api('POST', '/api/governance/councillors',
      { fullName: 'Security Suite Self Appointed', customerId: linkTarget }, tokGov);
    const createPlain = await api('POST', '/api/governance/councillors',
      { fullName: 'Security Suite Unlinked' }, tokGov);
    ok('Creating a register row LINKED to a customer needs governance.confidential, while creating an unlinked one does not',
      createLinked.status === 403 && createPlain.status < 300,
      `linked ${createLinked.status}, unlinked ${createPlain.status}`);
    ok('…and nothing was created by the refused call, so the escalation leaves no half-made seat behind',
      (await tdb.query(`SELECT count(*)::int n FROM property.councillor WHERE full_name='Security Suite Self Appointed'`)).rows[0].n === 0);

    /* THE COST OF THE GATE, MEASURED AGAINST THE SHIPPED ROLES rather than argued.
       If the two roles that maintain this register did not hold
       governance.confidential, everything above would have broken a council's
       election loading, and this assertion is what would say so. */
    const roleGrid = (await tdb.query(
      /* is_system only: the SHIPPED roles from db/seed/0003 and 0091. The roles
         this suite creates for its own fixtures are not, and a council's own
         hand-made roles are not either — what is being measured is what the
         product hands a council on day one. */
      `SELECT code,
              ('governance.edit' = ANY(permissions) OR 'governance.*' = ANY(permissions) OR '*' = ANY(permissions)) AS can_edit,
              ('governance.confidential' = ANY(permissions) OR 'governance.*' = ANY(permissions) OR '*' = ANY(permissions)) AS can_conf
         FROM platform.app_role WHERE is_system ORDER BY code`)).rows;
    const editors = roleGrid.filter((r) => r.can_edit);
    ok('Nothing is lost: every shipped role that maintains the elected members register also holds governance.confidential',
      editors.length >= 4
      && ['administrator', 'governance_officer'].every((c) => editors.some((r) => r.code === c && r.can_conf))
      && editors.filter((r) => !r.can_conf).every((r) => ['records_officer', 'report_author'].includes(r.code)),
      editors.map((r) => `${r.code}:${r.can_conf ? 'conf' : 'edit-only'}`).join(', '));
    await tdb.query(`DELETE FROM property.councillor WHERE full_name IN ('Security Suite Seat','Security Suite Unlinked')`);
    await tdb.query(`DELETE FROM property.customer WHERE id=$1`, [linkTarget]);

    // -----------------------------------------------------------------------
    section('22. An identifier in the BODY is an identifier too');
    /* =====================================================================
     * THE GAP THE SWEEPS ABOVE CANNOT SEE.
     *
     * Section 15 drives every route that carries an identifier IN ITS PATH at
     * resident A's object. Seven of the resident WRITE routes take the identifier
     * in the BODY instead, and the coverage table drives each of those with an
     * empty or non-identifying body. That is the right body for section 14, whose
     * question is "does this route refuse a stranger at all" — and it is useless
     * for the owner's rule, because the guard on the body field is never reached.
     * Every one of these guards EXISTS. Every one of them had only ever been
     * executed by the person who owned the thing named, in its ALLOW branch, so
     * its refusal branch had never run once in this suite's history.
     *
     * Each is driven here by a resident who is not the owner, naming A's own
     * identifier in the body, and two things are asserted about the answer:
     *
     *   * it is REFUSED, and specifically with 403 — not 400, not 404, not 429 —
     *     because a rejected payload, a missing record or a rate limit look
     *     identical from outside and prove nothing about the guard;
     *   * NOTHING WAS WRITTEN. A 403 that has already inserted the row is not a
     *     refusal, and on these routes the row that would be written belongs to
     *     THE ATTACKER — a direct debit of B's drawn on A's rates account, a
     *     booking of B's carrying A's street address — so section 15's snapshot,
     *     which is scoped to A's own rows, would not have looked where it landed.
     *
     * And the control that makes all of it mean something: THE SAME BODY, field
     * for field, sent by the resident it belongs to, which must SUCCEED. Without
     * that, every assertion below would pass just as happily against a mistyped
     * field name, a module switched off or a validation error — which is by far
     * the easiest way for a section like this one to be worthless.
     * ===================================================================== */
    const custEId = regE.body?.account?.customerId || null;
    ok('The throwaway sweeps have not invalidated the two attacking sessions, so a 403 below is a decision and not an expired token',
      (await api('GET', '/api/portal/account', null, tokB)).status === 200
      && (await api('GET', '/api/portal/account', null, tokE)).status === 200 && !!custEId);

    /** Row counts for every table these seven routes can write, council-wide. */
    const writeCounts = async () => JSON.stringify((await tdb.query(
      `SELECT (SELECT count(*)::int FROM property.customer_direct_debit) AS direct_debits,
              (SELECT count(*)::int FROM property.payment_arrangement) AS arrangements,
              (SELECT count(*)::int FROM property.service_request) AS requests,
              (SELECT count(*)::int FROM property.waste_booking) AS waste,
              (SELECT count(*)::int FROM property.venue_booking) AS venue,
              (SELECT count(*)::int FROM property.permit) AS permits`)).rows[0]);
    /** Every direct-debit mandate in the council, row for row rather than counted. */
    const ddRows = async () => String((await tdb.query(
      `SELECT coalesce(string_agg(md5(to_jsonb(x)::text), '|' ORDER BY x.id), '-') AS rows
         FROM property.customer_direct_debit x`)).rows[0].rows);
    /** Anything at all filed against A's PROPERTY in somebody else's name. */
    const filedOnAsProperty = async (customerId) => (await tdb.query(
      `SELECT (SELECT count(*)::int FROM property.service_request WHERE customer_id=$1 AND property_id=$2)
            + (SELECT count(*)::int FROM property.waste_booking  WHERE customer_id=$1 AND property_id=$2)
            + (SELECT count(*)::int FROM property.venue_booking  WHERE customer_id=$1 AND property_id=$2)
            + (SELECT count(*)::int FROM property.permit WHERE applicant_customer_id=$1 AND property_id=$2) AS n`,
      [customerId, prop.id])).rows[0].n;
    /** One service request, whole, exactly as the database holds it. */
    const wholeRequest = async (id) => JSON.stringify((await tdb.query(
      `SELECT to_jsonb(x) AS row FROM property.service_request x WHERE id=$1`, [id])).rows[0]?.row || null);

    // ---- (a) A DIRECT DEBIT DRAWN ON ANOTHER RESIDENT’S RATES ACCOUNT -------
    /* The most serious of the seven, because of what the mandate becomes: staff
       verify it and activate it, and from then on it is an instruction in a bank
       file to draw money against the account it names. `assessmentId` and
       `propertyId` are two ways of naming the same rates liability, and the guard
       is on each of them separately (portal.service.ts addDirectDebit), so each
       is attacked separately here. */
    const DD_BODY = { bankName: 'Bank of Elsewhere', accountHolder: 'Bee Stranger', bsb: '062-000', accountNumber: '87654321', frequency: 'monthly', amount: 25 };
    const ddCountsBefore = await writeCounts(); const ddRowsBefore = await ddRows();
    const ddAsmtB = await api('POST', '/api/portal/direct-debits', { assessmentId: asmt.id, ...DD_BODY }, tokB);
    const ddAsmtE = await api('POST', '/api/portal/direct-debits', { assessmentId: asmt.id, ...DD_BODY }, tokE);
    const ddPropB = await api('POST', '/api/portal/direct-debits', { propertyId: prop.id, ...DD_BODY }, tokB);
    const ddPropE = await api('POST', '/api/portal/direct-debits', { propertyId: prop.id, ...DD_BODY }, tokE);
    ok('A resident naming another resident’s RATES ASSESSMENT in a direct-debit body is refused, because the mandate that comes out of this route is an instruction to draw on that account',
      ddAsmtB.status === 403 && ddAsmtE.status === 403,
      `B ${ddAsmtB.status}, E ${ddAsmtE.status}: ${String(ddAsmtB.body?.message || '')}`);
    ok('…and naming their PROPERTY is refused by the same route, which is the other way in to the same account',
      ddPropB.status === 403 && ddPropE.status === 403,
      `B ${ddPropB.status}, E ${ddPropE.status}: ${String(ddPropB.body?.message || '')}`);
    ok('…and not one of those four attempts wrote a mandate or the payment arrangement behind it: a 403 that has already inserted the row is not a refusal',
      (await ddRows()) === ddRowsBefore && (await writeCounts()) === ddCountsBefore);
    ok('…and the direct-debit register holds nothing at all for either attacker, which is the row a snapshot scoped to A would never have thought to look for',
      (await tdb.query(`SELECT count(*)::int n FROM property.customer_direct_debit WHERE customer_id = ANY($1::uuid[])`,
        [[custBId, custEId]])).rows[0].n === 0);
    const ddOwnA = await api('POST', '/api/portal/direct-debits', { assessmentId: asmt.id, ...DD_BODY }, tokA);
    ok('…while THE SAME BODY, sent by the resident whose assessment it is, sets up the mandate — so the four refusals above are the ownership guard and not a malformed payload',
      ddOwnA.status < 300 && !!ddOwnA.body?.id, `status ${ddOwnA.status}: ${String(ddOwnA.body?.message || '')}`);

    // ---- (b) LODGING A REQUEST AGAINST ANOTHER RESIDENT’S ADDRESS -----------
    /* A request carries the property it is about into the staff queue, onto the
       crew's run sheet and into the duplicate and nearby matches every other
       resident is shown. Lodging one against an address that is not yours puts
       your words on somebody else's frontage. */
    const SR_BODY = { typeId: pubType.id, propertyId: prop.id, locationKind: 'property', description: 'Lodged by somebody who does not live here' };
    const srCountsBefore = await writeCounts();
    const srPropB = await api('POST', '/api/portal/service-requests', SR_BODY, tokB);
    const srPropE = await api('POST', '/api/portal/service-requests', SR_BODY, tokE);
    ok('A resident cannot lodge a service request against a property that is not linked to their account',
      srPropB.status === 403 && srPropE.status === 403,
      `B ${srPropB.status}, E ${srPropE.status}: ${String(srPropB.body?.message || '')}`);
    ok('…and neither attempt left a request, a booking or a permit filed at A’s address in the attacker’s name',
      (await writeCounts()) === srCountsBefore
      && (await filedOnAsProperty(custBId)) === 0 && (await filedOnAsProperty(custEId)) === 0);
    const srOwnA = await api('POST', '/api/portal/service-requests', SR_BODY, tokA);
    ok('…while the identical body from the resident who is linked to that property lodges normally',
      srOwnA.status < 300 && !!srOwnA.body?.id, `status ${srOwnA.status}: ${String(srOwnA.body?.message || '')}`);

    // ---- (c) EDITING ANOTHER RESIDENT’S DRAFT -------------------------------
    /* `dto.id` on the lodgement route means "update this draft of mine". It is
       the privacy rule and the draft-preservation rule in one place: a draft is a
       half-finished report in the resident's own words, and the save path is a
       shared staff save that does not scope itself to a resident. */
    const draftA = await api('POST', '/api/portal/service-requests', {
      typeId: pubType.id, propertyId: prop.id, locationKind: 'property', isDraft: true,
      description: 'A’s half-finished report, not sent yet',
      intakeData: { secSuiteAnswer: 'what A typed into the wizard before stopping' },
    }, tokA);
    const draftAId = draftA.body?.id;
    ok('Resident A has a saved DRAFT request, with the answers they had typed so far',
      draftA.status < 300 && !!draftAId
      && (await tdb.query(`SELECT is_draft FROM property.service_request WHERE id=$1`, [draftAId])).rows[0]?.is_draft === true,
      `status ${draftA.status}`);
    /* The draft id is the ONLY thing in this body that its sender does not own:
       no propertyId, and a typed street rather than A's address, so a refusal
       below can only have come from the draft guard and not from the property
       guard sitting in front of it. It stays a draft, which is both the realistic
       attack ("rewrite what they have not sent yet") and what keeps the body
       valid for the control call — a request going LIVE is held to the type's
       required location and intake questions as well. */
    const DRAFT_EDIT = { typeId: pubType.id, id: draftAId, isDraft: true, locationKind: 'street', location: 'Somewhere else entirely', description: 'Overwritten by somebody else', intakeData: { secSuiteAnswer: 'overwritten' } };
    const draftRowBefore = await wholeRequest(draftAId);
    const draftB = await api('POST', '/api/portal/service-requests', DRAFT_EDIT, tokB);
    const draftE = await api('POST', '/api/portal/service-requests', DRAFT_EDIT, tokE);
    ok('A resident naming another resident’s DRAFT in the lodgement body is refused, so a draft cannot be opened, rewritten or sent by anybody but its author',
      draftB.status === 403 && draftE.status === 403,
      `B ${draftB.status}, E ${draftE.status}: ${String(draftB.body?.message || '')}`);
    ok('…and A’s draft is byte-identical afterwards, every column of it — the privacy rule and the draft-preservation rule are the same assertion here',
      (await wholeRequest(draftAId)) === draftRowBefore);
    ok('…and neither refusal quietly lodged a NEW request instead of editing the draft it was refused',
      (await tdb.query(
        `SELECT count(*)::int n FROM property.service_request
          WHERE customer_id = ANY($1::uuid[]) AND description = $2`,
        [[custBId, custEId], 'Overwritten by somebody else'])).rows[0].n === 0);
    const draftOwnA = await api('POST', '/api/portal/service-requests', DRAFT_EDIT, tokA);
    ok('…while the identical body from the draft’s own author updates it, which is how we know the two refusals were the ownership check and not the shape of the request',
      draftOwnA.status < 300
      && (await tdb.query(`SELECT description FROM property.service_request WHERE id=$1`, [draftAId])).rows[0]?.description === 'Overwritten by somebody else',
      `status ${draftOwnA.status}: ${String(draftOwnA.body?.message || '')}`);

    // ---- (d) THE DUPLICATE CHECK AS AN ADDRESS ORACLE ----------------------
    /* Subtle, and the reason it survived: section 3 deliberately LINKS B to A's
       property so that A's report genuinely surfaces as one of B's nearby
       matches, drives this very route with A's propertyId, and only then unlinks
       B. The guard was therefore exercised, but only ever in its ALLOW branch. It
       is driven here now that B is a stranger again. */
    const dupBody = { typeId: pubType.id, propertyId: prop.id };
    const dupB = await api('POST', '/api/portal/service-requests/check-duplicates', dupBody, tokB);
    const dupE = await api('POST', '/api/portal/service-requests/check-duplicates', dupBody, tokE);
    ok('A resident naming a property that is not theirs in the duplicate check is refused — with a property id accepted this route is an oracle for asking, one address at a time, whether the council holds a report at that address',
      dupB.status === 403 && dupE.status === 403,
      `B ${dupB.status}, E ${dupE.status}: ${String(dupB.body?.message || '')}`);
    ok('…so neither of them is told anything about what is reported at A’s address',
      findLeaks(dupB.body, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).length === 0
      && findLeaks(dupE.body, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).length === 0,
      findLeaks(dupB.body, [...IDENTITY, ...A_ADDRESS, ...A_CONTENT]).join(', '));
    const dupOwnA = await api('POST', '/api/portal/service-requests/check-duplicates', dupBody, tokA);
    ok('…while the same two fields from the resident who IS linked to that property answer with their matches, so the refusals are the guard and not an unknown request type',
      dupOwnA.status < 300 && (dupOwnA.body?.matches || []).length > 0,
      `status ${dupOwnA.status}, ${(dupOwnA.body?.matches || []).length} match(es): ${String(dupOwnA.body?.message || '')}`);

    // ---- (e) A PERMIT TAKEN OUT ON SOMEBODY ELSE’S HOUSE -------------------
    const permitTypeOpen = (await tdb.query(
      `SELECT id FROM property.permit_type pt
        WHERE pt.is_active
          AND (SELECT count(*) FROM property.permit_type_field f WHERE f.permit_type_id=pt.id AND f.required)=0
        ORDER BY pt.code LIMIT 1`)).rows[0];
    const PERMIT_BODY = { permitTypeId: permitTypeOpen?.id, propertyId: prop.id, description: 'A permit applied for on an address the applicant has nothing to do with' };
    const permitCountsBefore = await writeCounts();
    const permitB = await api('POST', '/api/portal/permits', PERMIT_BODY, tokB);
    const permitE = await api('POST', '/api/portal/permits', PERMIT_BODY, tokE);
    ok('A resident cannot apply for a permit against a property that is not linked to their account',
      permitB.status === 403 && permitE.status === 403,
      `B ${permitB.status}, E ${permitE.status}: ${String(permitB.body?.message || '')}`);
    ok('…and no permit was lodged by either of them at A’s address',
      (await writeCounts()) === permitCountsBefore
      && (await filedOnAsProperty(custBId)) === 0 && (await filedOnAsProperty(custEId)) === 0);
    const permitOwnA = await api('POST', '/api/portal/permits', PERMIT_BODY, tokA);
    ok('…while the identical application from the resident linked to that property is lodged, so the refusals are the property check and not an unavailable permit type',
      permitOwnA.status < 300 && !!permitOwnA.body?.id, `status ${permitOwnA.status}: ${String(permitOwnA.body?.message || '')}`);

    // ---- (f) A VENUE BOOKING CARRYING SOMEBODY ELSE’S ADDRESS --------------
    let vSlot2 = null;
    for (let d = 61; d < 90 && !vSlot2; d++) {
      const day = new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
      vSlot2 = ((await api('GET', `/api/portal/venues/${ven.id}/times?date=${day}&duration=120`, null, tokA)).body?.slots || [])[0] || null;
    }
    ok('The venue offers a second free slot, so the booking body below can be driven twice over', !!vSlot2);
    const VENUE_BODY = { venueId: ven.id, startAt: vSlot2?.startAt, endAt: vSlot2?.endAt, rateBasis: 'hourly', eventName: 'Booked against another resident’s address', intakeData: vIntake, propertyId: prop.id };
    const venueCountsBefore = await writeCounts();
    const venueB = await api('POST', '/api/portal/venue-bookings', VENUE_BODY, tokB);
    const venueE = await api('POST', '/api/portal/venue-bookings', VENUE_BODY, tokE);
    ok('A resident cannot attach a property that is not theirs to a venue booking, which is what the hire invoice and the hirer’s correspondence are addressed from',
      venueB.status === 403 && venueE.status === 403,
      `B ${venueB.status}, E ${venueE.status}: ${String(venueB.body?.message || '')}`);
    ok('…and neither attempt held the hall, so a refused booking has not quietly taken the slot either',
      (await writeCounts()) === venueCountsBefore
      && (await filedOnAsProperty(custBId)) === 0 && (await filedOnAsProperty(custEId)) === 0);
    const venueOwnA = await api('POST', '/api/portal/venue-bookings', VENUE_BODY, tokA);
    ok('…while the identical booking from the resident linked to that property is taken, slot and intake answers and all',
      venueOwnA.status < 300 && !!venueOwnA.body?.booked?.[0]?.id,
      `status ${venueOwnA.status}: ${String(venueOwnA.body?.message || '')}`);

    // ---- (g) AND (h) THE WASTE BOOKING, BOTH WAYS IN -----------------------
    /* One helper, `wasteBookingInput`, normalises the payload for the CREATE and
       the EDIT, so the guard on `propertyId` has two front doors and both are
       driven. The edit is the one that needs care: `ownWasteBooking` refuses
       somebody else's booking before the payload is looked at, so the attack
       there is not "edit A's booking" — it is a resident editing THEIR OWN
       booking and moving it onto A's address, which is what publishes A's street
       address to the reuse noticeboard. */
    const WASTE_BODY = { typeId: wType.id, propertyId: prop.id, description: 'Kerbside collection at an address the booker has nothing to do with', items: [{ description: 'Sofa', quantity: 1 }], intakeData: wIntake };
    const wasteCountsBefore = await writeCounts();
    const wasteB = await api('POST', '/api/portal/waste-bookings', WASTE_BODY, tokB);
    const wasteE = await api('POST', '/api/portal/waste-bookings', WASTE_BODY, tokE);
    ok('A resident cannot book a kerbside collection at a property that is not theirs, which would put A’s address on the crew’s run sheet and on the reuse noticeboard',
      wasteB.status === 403 && wasteE.status === 403,
      `B ${wasteB.status}, E ${wasteE.status}: ${String(wasteB.body?.message || '')}`);
    ok('…and no booking was written for either of them, at A’s address or anywhere else',
      (await writeCounts()) === wasteCountsBefore
      && (await filedOnAsProperty(custBId)) === 0 && (await filedOnAsProperty(custEId)) === 0);
    const wasteOwnA = await api('POST', '/api/portal/waste-bookings', WASTE_BODY, tokA);
    ok('…while the identical booking from the resident linked to that property is accepted, so the refusals are the property check and not an unbookable day or a missing intake answer',
      wasteOwnA.status < 300 && !!wasteOwnA.body?.id, `status ${wasteOwnA.status}: ${String(wasteOwnA.body?.message || '')}`);

    const wasteOwnB = await api('POST', '/api/portal/waste-bookings',
      { typeId: wType.id, locationText: '12 Stranger Street', description: 'B’s own collection', items: [{ description: 'Mattress', quantity: 1 }], intakeData: wIntake }, tokB);
    const wbB = wasteOwnB.body?.id;
    ok('Resident B can book a collection of their own at an address they typed, which is the booking the edit below is driven on',
      wasteOwnB.status < 300 && !!wbB, `status ${wasteOwnB.status}: ${String(wasteOwnB.body?.message || '')}`);
    const editCountsBefore = await writeCounts();
    const editB = wbB ? await api('POST', `/api/portal/waste-bookings/${wbB}/edit`, { propertyId: prop.id }, tokB) : { status: 0 };
    ok('…and cannot then EDIT it onto another resident’s property, because the create and the edit share one payload helper and the guard has to hold on both doors',
      editB.status === 403, `status ${editB.status}: ${String(editB.body?.message || '')}`);
    ok('…and B’s booking still stands at the address B typed, with A’s property nowhere on it',
      (await tdb.query(`SELECT property_id, location_text FROM property.waste_booking WHERE id=$1`, [wbB])).rows[0]?.property_id === null
      && (await writeCounts()) === editCountsBefore
      && (await filedOnAsProperty(custBId)) === 0);
    const editOwnA = await api('POST', `/api/portal/waste-bookings/${wbId}/edit`, { propertyId: prop.id }, tokA);
    ok('…while the identical edit body on A’s own booking, naming A’s own property, goes through — so the refusal above is the ownership guard inside the shared helper',
      editOwnA.status < 300
      && (await tdb.query(`SELECT property_id FROM property.waste_booking WHERE id=$1`, [wbId])).rows[0]?.property_id === prop.id,
      `status ${editOwnA.status}: ${String(editOwnA.body?.message || '')}`);

    // ---- (i) ONE ELECTED MEMBER’S DRAFT IS NOT ANOTHER’S -------------------
    /* The councillor-request route checks `assertCouncillor` first, so a resident
       who is not an elected member is refused before the draft guard is reached —
       which means the ONLY caller who can exercise that guard's refusal branch is
       a second councillor. Both residents are made elected members for the length
       of this test and put back afterwards, because the flag is read off the
       customer record on every request rather than off the session. */
    if (crType) {
      await tdb.query(`UPDATE property.customer SET is_councillor=true WHERE id = ANY($1::uuid[])`, [[custA.id, custBId]]);
      const crDraftA = await api('POST', '/api/portal/councillor-requests',
        { typeId: crType.id, isDraft: true, description: 'A’s half-written councillor request', intakeData: { secSuiteAnswer: 'a constituent’s name A has not finished typing' } }, tokA);
      const crDraftId = crDraftA.body?.id;
      ok('An elected member has a saved DRAFT councillor request of their own',
        crDraftA.status < 300 && !!crDraftId
        && (await tdb.query(`SELECT is_draft FROM property.service_request WHERE id=$1`, [crDraftId])).rows[0]?.is_draft === true,
        `status ${crDraftA.status}: ${String(crDraftA.body?.message || '')}`);
      /* Still a draft, for the same two reasons as the resident draft above: it is
         the realistic attack, and a councillor request going live is held to the
         type's required intake questions, which would answer 400 for the author as
         well and prove nothing. */
      const CR_EDIT = { typeId: crType.id, id: crDraftId, isDraft: true, description: 'Overwritten by another councillor' };
      const crRowBefore = await wholeRequest(crDraftId);
      const crB = await api('POST', '/api/portal/councillor-requests', CR_EDIT, tokB);
      ok('A SECOND elected member naming the first one’s draft is refused — being a councillor is authority over your own casework, not over the chamber’s',
        crB.status === 403, `status ${crB.status}: ${String(crB.body?.message || '')}`);
      ok('…and the draft is byte-identical afterwards, including the constituent detail in its intake answers',
        (await wholeRequest(crDraftId)) === crRowBefore);
      ok('…and nothing was lodged under the second councillor’s name instead',
        (await tdb.query(`SELECT count(*)::int n FROM property.service_request WHERE customer_id=$1 AND description=$2`,
          [custBId, 'Overwritten by another councillor'])).rows[0].n === 0);
      const crOwnA = await api('POST', '/api/portal/councillor-requests', CR_EDIT, tokA);
      ok('…while the identical body from the draft’s own author updates it, so the refusal is the draft guard and not the councillor gate in front of it',
        crOwnA.status < 300
        && (await tdb.query(`SELECT description FROM property.service_request WHERE id=$1`, [crDraftId])).rows[0]?.description === 'Overwritten by another councillor',
        `status ${crOwnA.status}: ${String(crOwnA.body?.message || '')}`);
      await tdb.query(`UPDATE property.customer SET is_councillor=false WHERE id = ANY($1::uuid[])`, [[custA.id, custBId]]);
      ok('…and both are ordinary residents again, so nothing this section granted outlives it',
        (await tdb.query(`SELECT count(*)::int n FROM property.customer WHERE id = ANY($1::uuid[]) AND is_councillor`,
          [[custA.id, custBId]])).rows[0].n === 0);
    } else {
      ok('No councillor-kind request type in the sample data to drive the councillor draft guard against (skipped)', true);
    }

    // -----------------------------------------------------------------------
    section('16. A RESIDENT’S FINANCIAL CIRCUMSTANCES: THE HARDSHIP APPLICATION');
    // -----------------------------------------------------------------------
    /* =====================================================================
     * THE ATTACK THIS SECTION IS WRITTEN AS.
     *
     * An officer holds `rates.view` and nothing more in the rates module. That is
     * not a contrived account: it is the SHIPPED `read_only` role, which a council
     * gives a counter or enquiries officer on their first day, and the shipped
     * `records_officer` role holds it too. They go after one hardship application
     * by every door the product has, because a gate on one door is not a gate.
     *
     * What they were served before this section existed, measured on this very
     * fixture: the register with the reason for hardship in the resident's own
     * words and the rates-to-income test; the application with the household's
     * income and expenses line by line, the pension type, the Centrelink
     * reference and the pensioner concession card number; the list of documents
     * on it; and the Centrelink income statement itself, decrypted, as a
     * download. With `lowcode.run`, which read_only also holds, the same for
     * every resident in the council at once as an exportable list.
     *
     * The second half of the section is the half that matters more, because a
     * gate that breaks the job it protects gets turned off: the officer who
     * legitimately assesses hardship must still be able to do the WHOLE job, and
     * the resident must still be able to read their own circumstances. Both are
     * asserted here rather than assumed.
     *
     * The permission is `rates.hardship_read`, defined once in
     * apps/api/src/rates/hardship-access.ts, which is also where the two tiers,
     * the three existing permissions that were rejected, and what each shipped
     * role sees after the change are written down.
     * =================================================================== */
    /* A SECOND assessment on the same property, because section 6 already lodged an
       application against the first and the portal deliberately refuses a second
       open one per account: somebody anxious enough to be applying for hardship
       taps Submit twice. A fresh assessment keeps this section's fixture its own,
       so a change to section 6 cannot quietly change what is being attacked here. */
    const hAsmt = (await tdb.query(
      `INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active)
       VALUES ('SECTEST-HARDSHIP',$1,1480,true) RETURNING id::text`, [prop.id])).rows[0].id;
    await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [hAsmt, custA.id]);
    /* THE RESIDENT LODGES IT, through the portal, as a resident actually does.
       A fixture written straight into the table would have proved the gate and
       not the product; this way the resident path is exercised on the way in and
       asserted again on the way out. */
    const HREASON = 'SENTINEL-HARDSHIP-REASON lost my job in June and cannot meet the instalments';
    const lodged = await api('POST', '/api/portal/hardship', {
      assessmentId: hAsmt, reason: HREASON, hardshipCategory: 'loss_of_employment',
      reliefType: 'payment_plan', declarationSigned: true, privacyConsent: true,
      incomeItems: [{ source: 'Centrelink JobSeeker', amount: 780, frequency: 'fortnightly' }],
      expenseItems: [{ item: 'Rent', amount: 620, frequency: 'fortnightly' }],
    }, tokA);
    const hId = lodged.body?.id;
    ok('A resident can lodge a hardship application on their own rates account', lodged.status < 300 && !!hId,
      `status ${lodged.status}: ${String(lodged.text || '').slice(0, 140)}`);
    /* The two government identifiers this system should never hold for long, put
       on the row so that a leak of the application is a leak of THOSE and the
       assertions below can say so by name rather than by hand-waving. */
    await tdb.query(
      `UPDATE property.hardship_application
          SET centrelink_reference='SENTINEL-CRN-203 415 788A', pensioner_card_number='SENTINEL-PCC-9910',
              pension_type='disability', annual_income=20280, rates_to_income_ratio=6.4
        WHERE id=$1`, [hId]);
    const HDOC = 'SENTINEL-CENTRELINK-STATEMENT fortnightly payment $780.00';
    const hUp = await api('POST', '/api/attachments', {
      entityCode: 'hardship_application', recordId: hId, fileName: 'centrelink-income-statement.txt',
      contentType: 'text/plain', dataBase64: Buffer.from(HDOC, 'utf8').toString('base64'),
    }, staffTok);
    const hDocId = hUp.body?.id;
    ok('…and a document, the Centrelink income statement, is filed against it', hUp.status < 300 && !!hDocId,
      `status ${hUp.status}`);

    /* THREE ACCOUNTS, WHICH ARE THE THREE CASES THAT DECIDE THIS.
       hazel  rates.view + lowcode.*, which is the shipped `records_officer` role
              reduced to the two permissions that mattered (the shipped `read_only`
              role is the same shape with lowcode.run instead of lowcode.*). The
              attacker, and not a contrived account: those two roles are what a
              council gives a records officer and a counter officer on day one.
       imelda rates.view + rates.hardship_read. The case a NEW permission exists
              for at all: a team leader or community support officer who must read
              an application and must not be handed the power to write money off.
       jonah  rates.view + rates.hardship_read + rates.hardship. The officer whose
              job this is, and the one who must still be able to do all of it. */
    const mkStaff = async (username, roleName, perms) => {
      const r = await api('POST', '/api/roles', { name: roleName, permissions: perms }, staffTok);
      await api('POST', '/api/users', { username, password: 'hardship123', displayName: username, roleId: r.body?.id }, staffTok);
      await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username=$1`, [username]);
      return (await api('POST', '/api/auth/login', { username, password: 'hardship123' })).body?.token;
    };
    const tokHazel = await mkStaff('hazel.counter', 'Security Suite Counter', ['rates.view', 'lowcode.*']);
    const tokImelda = await mkStaff('imelda.reader', 'Security Suite Hardship Reader', ['rates.view', 'rates.hardship_read']);
    const tokJonah = await mkStaff('jonah.assessor', 'Security Suite Hardship Assessor', ['rates.view', 'rates.hardship_read', 'rates.hardship']);
    ok('Three staff accounts sign in: rates.view only, rates.view + hardship_read, and the full assessor',
      !!tokHazel && !!tokImelda && !!tokJonah);

    /* EVERY DOOR, ONE OFFICER, ONE FIXTURE. A helper so that adding a door to the
       product means adding a line here, and so that no door is asserted against a
       different application than the others. */
    const hDoors = (tok) => ({
      register: () => api('GET', '/api/rates/hardship', null, tok),
      record: () => api('GET', `/api/rates/hardship/${hId}`, null, tok),
      docs: () => api('GET', `/api/attachments?entityCode=hardship_application&recordId=${hId}`, null, tok),
      download: () => api('GET', `/api/attachments/${hDocId}/download`, null, tok),
      disclosure: () => api('GET', `/api/attachments/disclosure?entityCode=hardship_application&recordId=${hId}`, null, tok),
      attach: () => api('POST', '/api/attachments', {
        entityCode: 'hardship_application', recordId: hId, fileName: 'planted.txt',
        contentType: 'text/plain', dataBase64: Buffer.from('PLANTED', 'utf8').toString('base64'),
      }, tok),
      remove: () => api('DELETE', `/api/attachments/${hDocId}`, null, tok),
      assessment: () => api('GET', `/api/rates/assessments/${hAsmt}`, null, tok),
    });
    const hz = hDoors(tokHazel);

    /* A REFUSAL IS A SENTENCE, NOT A STATUS. The test is what an officer reads:
       the permission by name, the words "financial circumstances" so they know what
       the rule is about, and a statement that the product is not broken. A bare
       403, or AuthGuard's "(rates.hardship_read required)", would pass a status
       check and fail the officer, so the words are asserted. */
    const sentence = (r) => String(r.body?.message || r.text || '');
    const isHardshipSentence = (r) => /rates\.hardship_read/.test(sentence(r))
      && /financial circumstances/i.test(sentence(r)) && sentence(r).length > 160;

    const hzRecord = await hz.record();
    ok('An officer with rates.view alone CANNOT read a hardship application',
      hzRecord.status === 403, `status ${hzRecord.status}`);
    ok('…and is refused with a sentence naming rates.hardship_read and saying it is about a resident’s financial circumstances',
      isHardshipSentence(hzRecord), sentence(hzRecord).slice(0, 200));
    ok('…and the refusal carries no part of what it is refusing: not the reason, not the Centrelink reference, not the card number',
      !/SENTINEL-HARDSHIP-REASON|SENTINEL-CRN|SENTINEL-PCC/.test(hzRecord.text || ''));

    const hzReg = await hz.register();
    const hzRow = (hzReg.body || []).find((r) => r.id === hId);
    ok('The hardship REGISTER still opens on rates.view, because a rates officer must know an arrangement exists',
      hzReg.status === 200 && !!hzRow, `status ${hzReg.status}, ${(hzReg.body || []).length} row(s)`);
    ok('…and it says so: which assessment, which address, who applied, what relief, what stage, how much, and when',
      !!hzRow && hzRow.assessmentNumber === 'SECTEST-HARDSHIP' && hzRow.status === 'applied'
      && hzRow.reliefType === 'payment_plan' && !!hzRow.appliedDate && Number(hzRow.balance) === 1480
      && hzRow.circumstancesRedacted === true,
      JSON.stringify(hzRow || {}).slice(0, 260));
    ok('…and it carries none of the circumstances: no reason, no hardship category, no income, no means test, no notes',
      !!hzRow && hzRow.reason === undefined && hzRow.hardshipCategory === undefined
      && hzRow.annualIncome === undefined && hzRow.ratesToIncomeRatio === undefined
      && hzRow.eligiblePensioner === undefined && hzRow.notes === undefined,
      Object.keys(hzRow || {}).join(', '));
    ok('…and the sentinel words appear nowhere in the whole register response, which is the assertion a column list cannot make',
      !/SENTINEL-HARDSHIP-REASON|SENTINEL-CRN|SENTINEL-PCC|loss_of_employment/.test(hzReg.text || ''));

    const hzDocs = await hz.docs();
    const hzDl = await hz.download();
    ok('The DOCUMENTS on the application are refused to the same officer, both the list and the download',
      hzDocs.status === 403 && hzDl.status === 403, `list ${hzDocs.status}, download ${hzDl.status}`);
    ok('…each with its own sentence, which says a document here is a Centrelink statement and points at the application',
      isHardshipSentence(hzDocs) && isHardshipSentence(hzDl)
      && /Centrelink/.test(sentence(hzDocs)) && /application itself/.test(sentence(hzDl)),
      sentence(hzDl).slice(0, 200));
    ok('…and not one byte of the statement comes back with the refusal',
      !/SENTINEL-CENTRELINK-STATEMENT/.test((hzDocs.text || '') + (hzDl.text || '')));
    ok('…nor through the disclosure probe, which would otherwise confirm the record exists and what is on it',
      (await hz.disclosure()).status === 403);
    const hzAttach = await hz.attach();
    const hzRemove = await hz.remove();
    ok('…and it cannot file a document onto somebody’s hardship file either, nor remove the one that is there',
      hzAttach.status === 403 && hzRemove.status === 403, `attach ${hzAttach.status}, remove ${hzRemove.status}`);
    ok('…and the attach refusal names rates.hardship as the permission it wants, and says in as many words that it is asking for it RATHER THAN rates.edit — '
      + 'the sentence the shipped Finance Officer needed, because that role holds rates.hardship and not rates.edit and could not file the statement it assesses',
      /rates\.hardship permission/.test(sentence(hzAttach)) && /rather than rates\.edit/.test(sentence(hzAttach)),
      sentence(hzAttach).slice(0, 200));
    ok('…and the document is still there afterwards, so the refused delete did not half-happen',
      (await api('GET', `/api/attachments?entityCode=hardship_application&recordId=${hId}`, null, staffTok)).body?.length === 1);

    /* WRITING IS NOT READING, THE OTHER WAY ROUND. rates.view carries no write on a
       hardship application and never did, and it is asserted here so that a future
       change to the write gate cannot quietly widen it while everybody is looking
       at the read. */
    const hzSave = await api('POST', '/api/rates/hardship', { assessmentId: hAsmt, applicant: 'Planted', reliefType: 'payment_plan' }, tokHazel);
    const hzClone = await api('POST', `/api/rates/hardship/${hId}/clone`, {}, tokHazel);
    const hzDecide = await api('PATCH', `/api/rates/hardship/${hId}/decision`, { decision: 'approved', decidedBy: 'Planted' }, tokHazel);
    ok('The same officer cannot log, clone or decide an application either — and CLONE matters most, because it copies the reason and the means test into a row it would then be allowed to read',
      hzSave.status === 403 && hzClone.status === 403 && hzDecide.status === 403,
      `save ${hzSave.status}, clone ${hzClone.status}, decide ${hzDecide.status}`);

    /* THE SIDEWAYS DOORS. A gate on the register and the record is worth nothing
       if the same words come back through a list builder or a 360 view. */
    const HQKEY = 'sec_hardship_list';
    await api('POST', '/api/meta/queries', {
      key: HQKEY, name: 'Hardship applications',
      definition: { source: 'table:hardship_application', columns: ['reason', 'centrelink_reference', 'annual_income'] },
    }, staffTok);
    await api('POST', `/api/meta/queries/${HQKEY}/publish`, {}, staffTok);
    const hzQuery = await api('GET', `/api/meta/runtime/queries/${HQKEY}`, null, tokHazel);
    ok('The low-code runner is not a way round it: a published query over the hardship register is refused to rates.view + lowcode',
      hzQuery.status === 403 && /rates\.hardship_read/.test(sentence(hzQuery)),
      `status ${hzQuery.status}: ${sentence(hzQuery).slice(0, 140)}`);
    ok('…and no reason, reference or income comes back in that refusal either',
      !/SENTINEL-HARDSHIP-REASON|SENTINEL-CRN/.test(hzQuery.text || ''));
    const hzBuild = await api('POST', '/api/meta/queries/preview', {
      definition: { source: 'table:hardship_application', columns: ['reason'] },
    }, tokHazel);
    ok('…nor is BUILDING one, which is the sharper case, because lowcode.* is what the shipped records_officer role holds',
      hzBuild.status === 403 && /rates\.hardship_read/.test(sentence(hzBuild)),
      `status ${hzBuild.status}: ${sentence(hzBuild).slice(0, 140)}`);
    const hzCat = await api('GET', '/api/meta/queries/_catalogue', null, tokHazel);
    ok('…and the builder does not even offer the table to that officer, because a source name plus its column list tells them what the council records about a household',
      hzCat.status === 200 && !(hzCat.body?.sources || []).some((s) => s.code === 'table:hardship_application'),
      `status ${hzCat.status}, ${(hzCat.body?.sources || []).length} source(s) offered`);
    const adCat = await api('GET', '/api/meta/queries/_catalogue', null, staffTok);
    ok('…while an officer who MAY read circumstances is still offered it, so the assertion above is about the permission and not about the table disappearing from the product',
      adCat.status === 200 && (adCat.body?.sources || []).some((s) => s.code === 'table:hardship_application'),
      `status ${adCat.status}`);
    const hzAsmt = await hz.assessment();
    ok('The assessment still shows that hardship relief is in play, which is the counter’s legitimate need: relief type and status, no reason',
      hzAsmt.status === 200 && !!hzAsmt.body?.hardship && hzAsmt.body.hardship.status === 'applied'
      && hzAsmt.body.hardship.reason === undefined && !/SENTINEL-HARDSHIP-REASON/.test(hzAsmt.text || ''),
      JSON.stringify(hzAsmt.body?.hardship || {}).slice(0, 160));
    const hzCust = await api('GET', `/api/customers/${custA.id}/applications`, null, staffTok);
    ok('…and the customer 360 view lists the application without its circumstances, on the same principle',
      hzCust.status === 200 && (hzCust.body?.hardship || []).some((h) => h.id === hId)
      && !/SENTINEL-HARDSHIP-REASON|SENTINEL-CRN/.test(hzCust.text || ''));

    /* ====== THE JOB STILL GETS DONE. The half that stops a gate being switched
       off three weeks after it ships. ================================== */
    const imRecord = await api('GET', `/api/rates/hardship/${hId}`, null, tokImelda);
    ok('An officer with rates.hardship_read reads the whole application: the reason, the means test and the Centrelink reference',
      imRecord.status === 200 && imRecord.body?.reason === HREASON
      && /SENTINEL-CRN/.test(String(imRecord.body?.centrelinkReference || ''))
      && Number(imRecord.body?.ratesToIncomeRatio) === 6.4,
      `status ${imRecord.status}`);
    const imReg = await api('GET', '/api/rates/hardship', null, tokImelda);
    const imRow = (imReg.body || []).find((r) => r.id === hId);
    ok('…and the register comes back unredacted for them, with the category and the rates-to-income test the screen draws',
      imReg.status === 200 && imRow?.reason === HREASON
      && imRow?.hardshipCategory === 'loss_of_employment' && imRow?.circumstancesRedacted === undefined);
    const imDl = await api('GET', `/api/attachments/${hDocId}/download`, null, tokImelda);
    ok('…and downloads the Centrelink income statement, because the reason and the scan of it are one disclosure and not two',
      imDl.status === 200 && /SENTINEL-CENTRELINK-STATEMENT/.test(imDl.text || ''), `status ${imDl.status}`);
    const imDecide = await api('PATCH', `/api/rates/hardship/${hId}/decision`, { decision: 'approved', decidedBy: 'Imelda' }, tokImelda);
    const imAttach = await api('POST', '/api/attachments', {
      entityCode: 'hardship_application', recordId: hId, fileName: 'reader-note.txt',
      contentType: 'text/plain', dataBase64: Buffer.from('READER', 'utf8').toString('base64'),
    }, tokImelda);
    ok('…and STILL cannot decide it or put a document on the file, which is the whole reason reading is its own permission: '
      + 'a decision posts relief to the ledger, so it stays a separate grant',
      imDecide.status === 403 && imAttach.status === 403, `decide ${imDecide.status}, attach ${imAttach.status}`);

    const joDecide = await api('PATCH', `/api/rates/hardship/${hId}/decision`, {
      decision: 'approved', decidedBy: 'Jonah', decisionReason: 'Meets the income test', reviewDate: '2027-06-30',
    }, tokJonah);
    const joAttach = await api('POST', '/api/attachments', {
      entityCode: 'hardship_application', recordId: hId, fileName: 'assessment-note.txt',
      contentType: 'text/plain', dataBase64: Buffer.from('ASSESSED', 'utf8').toString('base64'),
    }, tokJonah);
    const joClone = await api('POST', `/api/rates/hardship/${hId}/clone`, {}, tokJonah);
    ok('The officer who assesses hardship can still do the WHOLE job: read it, attach to it, decide it and clone it',
      joDecide.status < 300 && joAttach.status < 300 && joClone.status < 300,
      `decide ${joDecide.status}, attach ${joAttach.status}, clone ${joClone.status}`);
    /* THE OUTAGE THAT WAS FIXED RATHER THAN CREATED, asserted by name. The shipped
       Finance Officer role holds rates.hardship and NOT rates.edit, and the
       attachments route used to ask for rates.edit: the one shipped role whose job
       is assessing hardship could not file the statement it assesses. jonah has the
       same shape deliberately. */
    ok('…and did it WITHOUT rates.edit, which the shipped Finance Officer role does not hold either — filing a document on a hardship file is rates.hardship, not rates.edit',
      joAttach.status < 300
      && !(await tdb.query(`SELECT 'rates.edit' = ANY(r.permissions) AS e FROM platform.app_role r JOIN platform.app_user u ON u.role_id=r.id WHERE u.username='jonah.assessor'`)).rows[0].e);

    /* ====== AND THE RESIDENT. The whole point of the product, which no gate on
       the staff side may touch: the portal has its own principal and scopes every
       read to the signed-in resident's customer_id. ====================== */
    const aMine = await api('GET', '/api/portal/hardship', null, tokA);
    ok('A resident still reads their OWN hardship application, its reason and the decision on it',
      aMine.status === 200 && (aMine.body || []).some((h) => h.id === hId && h.reason === HREASON)
      && (aMine.body || []).some((h) => h.id === hId && h.status === 'approved'),
      `status ${aMine.status}, ${(aMine.body || []).length} row(s)`);
    ok('…and the stranger reads none of it, by the route that serves the owner it',
      await B('GET', '/api/portal/hardship') < 300
      && !/SENTINEL-HARDSHIP-REASON/.test(JSON.stringify((await api('GET', '/api/portal/hardship', null, tokB)).body || [])));

    /* WHAT THE PRODUCT HANDS A COUNCIL ON DAY ONE, measured against the SHIPPED
       roles rather than argued, exactly as the elected-members grid above does it.
       If the role that assesses hardship did not hold the read permission, every
       assertion above would still pass and a council's Monday morning would not. */
    const hGrid = (await tdb.query(
      `SELECT code,
              ('rates.hardship' = ANY(permissions) OR 'rates.*' = ANY(permissions) OR '*' = ANY(permissions)) AS can_assess,
              ('rates.hardship_read' = ANY(permissions) OR 'rates.*' = ANY(permissions) OR '*' = ANY(permissions)) AS can_read,
              ('rates.view' = ANY(permissions) OR 'rates.*' = ANY(permissions) OR '*' = ANY(permissions)) AS can_rates
         FROM platform.app_role WHERE is_system ORDER BY code`)).rows;
    ok('Nothing is lost: every shipped role that may DECIDE a hardship application may also read one',
      hGrid.filter((r) => r.can_assess).length >= 3
      && hGrid.filter((r) => r.can_assess).every((r) => r.can_read),
      hGrid.filter((r) => r.can_assess).map((r) => `${r.code}:${r.can_read ? 'reads' : 'CANNOT READ'}`).join(', '));
    ok('…and this is a real change: shipped roles hold rates.view WITHOUT the circumstances, which is the population the gate is for',
      hGrid.some((r) => r.can_rates && !r.can_read)
      && ['read_only', 'records_officer'].every((c) => hGrid.some((r) => r.code === c && r.can_rates && !r.can_read)),
      hGrid.filter((r) => r.can_rates && !r.can_read).map((r) => r.code).join(', '));

    // -----------------------------------------------------------------------
    section('17. THE SAME SENTENCE, THROUGH THE LIST BUILDER');
    // -----------------------------------------------------------------------
    /* =====================================================================
     * THE FIFTH DOOR, AND THE LAST ONE ANYBODY HAS FOUND.
     *
     * Section 16 is the hardship APPLICATION. This one is the SENTENCE THAT
     * TRAVELS OUT OF IT: deciding an application writes the officer's own reason
     * into the notice the resident receives, deliberately, because a refusal with
     * no reason is the thing people ring the council about. Four doors onto that
     * sentence have been shut in turn — the rates routes and the attachment route
     * (rates.hardship_read), the notice register (migration 0278), the resident's
     * communications timeline and the sent-copy archive (migration 0280).
     *
     * THE FIFTH WAS THE LOW-CODE ENGINE, and it was the widest of them, because it
     * answers about every resident at once and exports. `dataPermissionForSource`
     * maps `communication` to `property.view` and `notification_*` to
     * `notifications.view`; `catalogue()` discovers every base table in the
     * `property` schema with its text columns; the deny list excluded neither. So a
     * published query over the timeline table selecting `body`, or over the notice
     * register, handed the decision reason to any role holding `lowcode.run` plus
     * `property.view` — the shipped `read_only` role, the counter — and any role
     * holding `lowcode.*` could BUILD one, which is the shipped `records_officer`.
     *
     * THE FIX IS NOT THE ONE THAT WORKED FOR THE HARDSHIP TABLE. That table went
     * behind `rates.hardship_read` at the source, on the stated precondition that
     * every row of it is sensitive in the same way. `property.communication` is a
     * council's whole correspondence history and `property.notification_message` is
     * every notice it ever raised; the marked rows are a handful. So the COLUMN is
     * nulled for a marked row and nothing else changes — see BODY_GUARDED in
     * apps/api/src/lowcode/lowcode.query.ts for the shape and what it cost.
     *
     * THIS SECTION IS WRITTEN AS THE ATTACKER AND NOT AS THE DEVELOPER. It does not
     * check that a flag is set. It takes one account that may run lists and may
     * read the property module, and goes after ONE sentence by every way this
     * engine lets a query be written — a plain select, a filter that matches on it,
     * a sort, an aggregate, a join, and the catalogue's own column list — and then
     * asserts, in the same breath, that a council can still report on its
     * correspondence, because a fix that breaks the reporting gets switched off.
     * =================================================================== */
    const waitFor = async (fn, ms = 30_000) => {
      const until = Date.now() + ms;
      for (;;) { const v = await fn(); if (v) return v; if (Date.now() > until) return null; await sleep(400); }
    };

    /* THE FIXTURE IS ARMED THROUGH THE PRODUCT. A row written straight into the
       table would prove the guard and not the product: the reason has to get from
       an officer's decision into `property.communication.body` the way it does on
       a council's Tuesday. SMS is the channel that writes a timeline entry in this
       build (sending a text IS writing that row), so the resident is switched on
       for it first. */
    const svcCat = ((await api('GET', '/api/portal/notification-preferences', null, tokA)).body || [])
      .find((c) => c.code === 'service_updates');
    if (svcCat) {
      await api('POST', '/api/portal/notification-channels', { categoryId: svcCat.id, channel: 'sms', enabled: true }, tokA);
      await api('POST', '/api/portal/notification-preferences', { categoryId: svcCat.id, enabled: true }, tokA);
    }
    const LCREASON = 'SENTINEL-LOWCODE-REASON the second income statement puts the household above the threshold';
    const lcApp = (await tdb.query(
      `INSERT INTO property.hardship_application
         (assessment_id, applicant_customer_id, relief_type, status, applied_date)
       VALUES ($1::uuid, $2::uuid, 'extension', 'applied', current_date) RETURNING id::text`,
      [hAsmt, custA.id])).rows[0];
    const lcDecided = await api('PATCH', `/api/rates/hardship/${lcApp.id}/decision`,
      { decision: 'declined', decidedBy: 'Jonah', decisionReason: LCREASON }, tokJonah);
    ok('A hardship application is decided through the product, and the decision reason goes out to the resident',
      lcDecided.status < 300, `HTTP ${lcDecided.status}`);

    const lcNotice = await waitFor(async () => (await tdb.query(
      `SELECT id::text, body, body_permission FROM property.notification_message
        WHERE body LIKE $1 ORDER BY created_at DESC LIMIT 1`, [`%${LCREASON}%`])).rows[0] || null);
    const lcComm = await waitFor(async () => (await tdb.query(
      `SELECT id::text, body, body_permission, subject FROM property.communication
        WHERE body LIKE $1 ORDER BY created_at DESC LIMIT 1`, [`%${LCREASON}%`])).rows[0] || null);
    ok('THE REASON IS NOW IN TWO TABLES THE LIST BUILDER DISCOVERS: the notice register and the '
      + 'resident’s communications timeline — which is the disclosure this section is about',
      !!lcNotice?.id && !!lcComm?.id,
      `notice ${lcNotice ? 'yes' : 'NO'}, timeline ${lcComm ? 'yes' : 'NO'}`);
    ok('…and both rows were MARKED when they were written, so the guard has something true to read '
      + 'rather than a guess at the wording',
      lcNotice?.body_permission === 'rates.hardship_read' && lcComm?.body_permission === 'rates.hardship_read',
      `notice ${lcNotice?.body_permission ?? 'null'}, timeline ${lcComm?.body_permission ?? 'null'}`);
    /* A row the council would legitimately report on, on the same table, so that
       every assertion below can be made TWICE: the private wording is gone AND the
       ordinary wording is still there. A guard that blanked the column would pass
       every disclosure assertion in this section. */
    const lcOrdinary = 'ORDINARY-CORRESPONDENCE telephoned about the green bin collection day';
    await tdb.query(
      `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body)
       VALUES ('customer',$1,'phone','inbound','Bin collection enquiry',$2)`, [custA.id, lcOrdinary]);

    /* TWO ATTACKERS, WHICH ARE THE TWO SHIPPED ROLES.
       karl   lowcode.run + property.view + notifications.view — the shipped
              `read_only` role's shape: may RUN a published list, may open the
              property and notifications modules, holds no rates permission at all.
       lena   the same with lowcode.* instead of lowcode.run — the shipped
              `records_officer`, who may BUILD one, preview it, and see the source
              catalogue. The sharper case, because building is where a query author
              would write the filter round a guard.
       nina   property.view + lowcode.* + rates.hardship_read: the officer who may
              read circumstances, here so that every refusal below is shown to be
              about the permission and not about the column disappearing. */
    const tokKarl = await mkStaff('karl.lister', 'Security Suite List Runner',
      ['lowcode.run', 'property.view', 'notifications.view']);
    const tokLena = await mkStaff('lena.builder', 'Security Suite List Builder',
      ['lowcode.*', 'property.view', 'notifications.view']);
    const tokNina = await mkStaff('nina.support', 'Security Suite Hardship Support',
      ['lowcode.*', 'property.view', 'notifications.view', 'rates.hardship_read']);
    ok('Three more staff accounts sign in: the list runner, the list builder, and the one who may read circumstances',
      !!tokKarl && !!tokLena && !!tokNina);

    /* ONE HELPER, SO THAT ADDING A WAY OF ASKING MEANS ADDING A LINE. Every probe
       below is the same definition posted to the builder's preview, which is the
       shape a query author actually writes; the published runtime is driven
       separately afterwards, because a published list is the other half of the
       engine and the two used to disagree about permissions. */
    const lcPreview = (tok, definition, params) =>
      api('POST', '/api/meta/queries/preview', { definition, params: params || {} }, tok);
    const leaks = (r) => new RegExp('SENTINEL-LOWCODE-REASON').test(r.text || '');
    const bodies = (r) => (r.body?.rows || []).map((x) => x.body);

    // ---- 1. THE PLAIN SELECT ------------------------------------------------
    const p1 = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'body', 'body_permission'], limit: 1000,
    });
    ok('A PLAIN SELECT OF THE TIMELINE BODY does not return the decision reason to a builder with no rates permission',
      p1.status < 300 && !leaks(p1), `HTTP ${p1.status}`);
    const p1Marked = (p1.body?.rows || []).find((r) => r.id === lcComm?.id);
    ok('…and the marked row is STILL IN THE RESULT with its subject and an empty body, rather than missing: '
      + 'a row that vanishes changes a count, and a count that silently omits correspondence is the truncation '
      + 'defect this product has spent five passes removing',
      !!p1Marked && p1Marked.body === null && !!p1Marked.subject,
      p1Marked ? `subject "${p1Marked.subject}", body ${JSON.stringify(p1Marked.body)}` : 'the row was dropped from the result');
    ok('…while the ORDINARY correspondence on the same table comes back in full, which is the half that '
      + 'stops this being a fix that breaks a council’s reporting',
      bodies(p1).some((b) => String(b || '').includes('ORDINARY-CORRESPONDENCE')));
    /* AND THE REPORT A COUNCIL ACTUALLY RUNS most of the time: who was written to,
       on what channel, when, and how it went — no wording asked for at all. It has
       to RUN, and it has to be exactly the list it was before any of this. */
    const p1Plain = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'kind', 'direction', 'occurred_at'],
      sort: [{ field: 'occurred_at', dir: 'desc' }], limit: 1000,
    });
    ok('…and a correspondence report that never asks for the wording runs untouched — the guard is on the column, '
      + 'not on the table, so the list a council runs every week is the list it was',
      p1Plain.status < 300 && (p1Plain.body?.rows || []).length >= 1
      && (p1Plain.body?.rows || []).every((r) => !!r.id && !('body' in r)),
      `HTTP ${p1Plain.status}, ${(p1Plain.body?.rows || []).length} row(s)`);

    // ---- 2. THE FILTER THAT MATCHES ON IT -----------------------------------
    const probeWords = 'income statement puts the household above';
    const p2 = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject'],
      filters: [{ field: 'body', op: 'contains', value: probeWords }], limit: 1000,
    });
    ok('A FILTER THAT MATCHES ON THE WORDING returns nothing — the result set is not an oracle answering '
      + 'the same question a word at a time',
      p2.status < 300 && (p2.body?.rows || []).length === 0 && !leaks(p2),
      `HTTP ${p2.status}, ${(p2.body?.rows || []).length} row(s)`);
    const p2b = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id'],
      filters: [{ field: 'body', op: 'eq', value: lcComm?.body || LCREASON }], limit: 1000,
    });
    ok('…and neither does an exact match on the whole sentence, which is the same oracle with the answer already in hand',
      p2b.status < 300 && (p2b.body?.rows || []).length === 0);
    const p2c = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject'],
      filters: [{ field: 'body', op: 'contains', value: 'ORDINARY-CORRESPONDENCE' }], limit: 1000,
    });
    ok('…while a filter over ORDINARY correspondence still finds it: the filter works, it is the wording that is gone',
      p2c.status < 300 && (p2c.body?.rows || []).length >= 1);
    const p2d = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'body'],
      filters: [{ field: 'body', op: 'contains', value: probeWords, param: true }], limit: 1000,
    }, { body: probeWords });
    ok('…nor does the RUNTIME SEARCH box, where the value is typed by the person viewing the list rather than '
      + 'stored in the definition',
      p2d.status < 300 && (p2d.body?.rows || []).length === 0 && !leaks(p2d));

    // ---- 3. THE SORT --------------------------------------------------------
    const p3 = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'body'],
      sort: [{ field: 'body', dir: 'desc' }], limit: 1000,
    });
    const p3b = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'body'],
      sort: [{ field: 'body', dir: 'asc' }], limit: 1000,
    });
    ok('A SORT ON THE WORDING yields it in neither direction — the marked rows order as NULL, so position '
      + 'carries nothing either',
      p3.status < 300 && p3b.status < 300 && !leaks(p3) && !leaks(p3b));

    /* AND THE HALF THE STORED MARKING CANNOT REACH. Migration 0280 writes the
       marking onto the timeline row AND derives it live through the delivery,
       taking whichever says withhold, because each half reaches rows the other
       cannot: the second customer on a shared mailbox cannot carry the delivery id
       (the index is unique), and a delivery path written next year that inserts a
       row and forgets the column leaves NULL behind. The engine reuses THAT
       expression rather than reading the column, so the wording is still withheld
       with the row's own marking taken away — which is the assertion that tells a
       reuse from a lucky coincidence. */
    await tdb.query(`UPDATE property.communication SET body_permission=NULL WHERE id=$1`, [lcComm.id]);
    const p4 = await lcPreview(tokLena, {
      source: 'table:communication', columns: ['id', 'subject', 'body'],
      filters: [{ field: 'body', op: 'contains', value: probeWords }], limit: 1000,
    });
    const p4b = await lcPreview(tokLena, { source: 'table:communication', columns: ['id', 'subject', 'body'], limit: 1000 });
    const p4Row = (p4b.body?.rows || []).find((r) => r.id === lcComm?.id);
    ok('A ROW WHOSE OWN MARKING HAS BEEN LOST is still withheld, because the guard reads the marking through the '
      + 'delivery as well as off the row — the timeline’s rule, reused, rather than a second copy of it',
      p4.status < 300 && (p4.body?.rows || []).length === 0 && !leaks(p4) && !leaks(p4b)
      && !!p4Row && p4Row.body === null,
      `${(p4.body?.rows || []).length} row(s) matched the wording`);
    await tdb.query(`UPDATE property.communication SET body_permission='rates.hardship_read' WHERE id=$1`, [lcComm.id]);

    // ---- 4. THE AGGREGATE, AND EVERY OTHER SHAPE THE DEFINITION MIGHT SMUGGLE -
    /* This engine has no aggregate, no group and no computed column today, and the
       assertion is that it has none to smuggle one through: a definition names a
       column KEY, and a key that is not in the source's map is refused before any
       SQL is built. When an aggregate arrives it will aggregate the guarded
       expression, because that is the only expression the source has. */
    const smuggle = [
      { what: 'an aggregate in the column list', def: { source: 'table:communication', columns: ['count(body)'] } },
      { what: 'a raw column reference that dodges the source map', def: { source: 'table:communication', columns: ['c.body'] } },
      { what: 'a column belonging to another table, which is how a join would be asked for',
        def: { source: 'table:communication', columns: ['hardship_application.reason'] } },
      { what: 'an aggregate in the sort', def: { source: 'table:communication', columns: ['id'], sort: [{ field: 'max(body)', dir: 'desc' }] } },
      { what: 'an operator that is not allow-listed', def: { source: 'table:communication', columns: ['id'], filters: [{ field: 'body', op: 'regex', value: '.*' }] } },
      { what: 'a sort direction carrying SQL', def: { source: 'table:communication', columns: ['id'], sort: [{ field: 'id', dir: 'asc, c.body' }] } },
    ];
    const smuggled = [];
    for (const s of smuggle) {
      const r = await lcPreview(tokLena, s.def);
      if (r.status < 300 || leaks(r)) smuggled.push(`${s.what}: HTTP ${r.status}`);
    }
    ok('AN AGGREGATE, A RAW COLUMN, ANOTHER TABLE’S COLUMN AND A SORT CARRYING SQL are all refused before any '
      + 'statement is built — a definition names a key, and the key resolves to the guarded expression or to nothing',
      smuggled.length === 0, smuggled.join(' | '));

    // ---- 5. THE JOIN, AND THE THIRD COPY OF THE SAME WORDS -------------------
    /* A definition cannot write a join. What it CAN do is choose a different
       source, and the sent-copy archive is the same sentence a third time, in
       `property.sent_message_part.content` — a table nothing classified, so it fell
       to `lowcode.view`, which the shipped records_officer holds. It cannot be
       guarded row by row (parts are deduplicated by sha256, so one row is the
       content of many sends), so the rendered message text is not offered at all. */
    const p5 = await lcPreview(tokLena, { source: 'table:sent_message_part', columns: ['content'], limit: 50 });
    const p5b = await lcPreview(tokNina, { source: 'table:sent_message_part', columns: ['content'], limit: 50 });
    ok('THE SENT-COPY ARCHIVE offers no rendered message text to anybody through this engine, not even to an '
      + 'officer who may read circumstances: one part row is the content of many sends, so there is no marking '
      + 'that is true of it',
      p5.status === 400 && p5b.status === 400, `builder ${p5.status}, hardship reader ${p5b.status}`);
    const p5c = await lcPreview(tokNina, { source: 'table:sent_message', columns: ['to_address', 'subject', 'outcome', 'sent_at'], limit: 50 });
    ok('…while the sent-mail REGISTER still reports: which address, which subject, whether it was sent and when. '
      + 'The table was not taken away to protect one column',
      p5c.status < 300, `HTTP ${p5c.status}`);

    // ---- 6. THE CATALOGUE’S OWN COLUMN LIST ---------------------------------
    const catLena = await api('GET', '/api/meta/queries/_catalogue', null, tokLena);
    const catNina = await api('GET', '/api/meta/queries/_catalogue', null, tokNina);
    const srcOf = (r, code) => (r.body?.sources || []).find((s) => s.code === code);
    const colOf = (r, code, key) => (srcOf(r, code)?.columns || []).find((c) => c.key === key);
    ok('THE CATALOGUE still offers both tables, because a council reports on its correspondence and its notices — '
      + 'the fix is not the table disappearing from the product',
      !!srcOf(catLena, 'table:communication') && !!srcOf(catLena, 'table:notification_message'));
    ok('…and its column list says of the guarded column what the run will do: the builder is not offered a column '
      + 'that then comes back blank with no explanation',
      /withheld/i.test(String(colOf(catLena, 'table:communication', 'body')?.label || ''))
      && /withheld/i.test(String(colOf(catLena, 'table:notification_message', 'body')?.label || '')),
      `${colOf(catLena, 'table:communication', 'body')?.label} | ${colOf(catLena, 'table:notification_message', 'body')?.label}`);
    ok('…and says it to the reader it is true of ONLY: an officer holding rates.hardship_read is offered the plain '
      + 'column, because a label that cries wolf is how an officer learns to ignore the one that means it',
      colOf(catNina, 'table:communication', 'body')?.label === 'Body'
      && colOf(catNina, 'table:notification_message', 'body')?.label === 'Body',
      `${colOf(catNina, 'table:communication', 'body')?.label} | ${colOf(catNina, 'table:notification_message', 'body')?.label}`);
    ok('…and the archive’s rendered content is not in the column list either, so the builder is not told about a '
      + 'column it would be refused on — the catalogue was made to match the run for exactly this reason',
      !colOf(catLena, 'table:sent_message_part', 'content') && !colOf(catNina, 'table:sent_message_part', 'content')
      && !!colOf(catLena, 'table:sent_message_part', 'byte_length'));
    ok('…and no part of the sentence is anywhere in the catalogue either', !leaks(catLena) && !leaks(catNina));

    /* THE SWEEP THAT FOLLOWED, one table along and the same defect. The privacy
       module's own registers matched no pattern in the source-permission map, so
       they fell through to `lowcode.view` — restrictive for an unclassified table,
       but not the permission this data has: reading an erasure request is
       `privacy.view`, and `erasure_request.assessment_notes` is the privacy
       officer's written assessment of one named resident's request to be erased.
       The shipped records_officer holds `lowcode.*` and not `privacy.view`. */
    const tokPriya = await mkStaff('priya.privacy', 'Security Suite Privacy Officer', ['lowcode.*', 'privacy.view']);
    const erLena = await lcPreview(tokLena, { source: 'table:erasure_request', columns: ['assessment_notes', 'decision_reason'], limit: 50 });
    const erPriya = await lcPreview(tokPriya, { source: 'table:erasure_request', columns: ['assessment_notes', 'decision_reason'], limit: 50 });
    ok('THE PRIVACY REGISTER asks the permission the privacy SCREEN asks: a builder holding lowcode.* and no '
      + 'privacy permission is refused the erasure assessment notes, and the privacy officer is not',
      erLena.status === 403 && /privacy\.view/.test(sentence(erLena)) && erPriya.status < 300,
      `builder ${erLena.status}, privacy officer ${erPriya.status}`);
    const catPriya = await api('GET', '/api/meta/queries/_catalogue', null, tokPriya);
    ok('…and the builder is not even offered the table, while the privacy officer is — the catalogue filters by '
      + 'the caller’s own permission, and a source name is a disclosure of its own',
      !srcOf(catLena, 'table:erasure_request') && !!srcOf(catPriya, 'table:erasure_request'));

    // ---- THE NOTICE REGISTER, THE OTHER TABLE, BY THE SAME WAYS --------------
    const n1 = await lcPreview(tokLena, {
      source: 'table:notification_message', columns: ['id', 'title', 'body', 'event_key'], limit: 1000,
    });
    const n1Marked = (n1.body?.rows || []).find((r) => r.id === lcNotice?.id);
    ok('THE NOTICE REGISTER answers the same way: the body of a marked notice is empty and its TITLE stands, '
      + 'which is the “an arrangement exists” tier rates.view already carries',
      n1.status < 300 && !leaks(n1) && !!n1Marked && n1Marked.body === null && !!n1Marked.title,
      n1Marked ? `title "${n1Marked.title}", body ${JSON.stringify(n1Marked.body)}` : 'the notice was dropped from the result');
    const n2 = await lcPreview(tokLena, {
      source: 'table:notification_message', columns: ['id', 'title'],
      filters: [{ field: 'body', op: 'contains', value: probeWords }], limit: 1000,
    });
    const n3 = await lcPreview(tokLena, {
      source: 'table:notification_message', columns: ['id', 'title', 'body'],
      sort: [{ field: 'body', dir: 'desc' }], limit: 1000,
    });
    ok('…and neither a filter on its wording nor a sort by it yields the reason',
      n2.status < 300 && (n2.body?.rows || []).length === 0 && n3.status < 300 && !leaks(n2) && !leaks(n3));
    ok('…while an ordinary notice — a bin day, a permit, an invoice — still reads normally on the same list',
      (n1.body?.rows || []).some((r) => r.id !== lcNotice?.id && !!r.body));

    // ---- THE PUBLISHED RUNTIME, WHICH IS THE OTHER HALF OF THE ENGINE --------
    /* The builder and the published runtime used to disagree about permissions
       (see LowcodeQueryService.assertMaySee), so the list an administrator saves is
       driven here as the runtime account that could never have built it. */
    const LCQ = 'sec_correspondence_list';
    await api('POST', '/api/meta/queries', {
      key: LCQ, name: 'All correspondence',
      definition: {
        source: 'table:communication', columns: ['id', 'subject', 'body', 'kind'],
        filters: [{ field: 'body', op: 'contains', param: true, label: 'Text' }], limit: 1000,
      },
    }, staffTok);
    await api('POST', `/api/meta/queries/${LCQ}/publish`, {}, staffTok);
    const runKarl = await api('GET', `/api/meta/runtime/queries/${LCQ}`, null, tokKarl);
    ok('A PUBLISHED LIST BUILT BY AN ADMINISTRATOR AND RUN BY THE COUNTER is guarded by the source and not by '
      + 'whoever wrote it: the reason is not in it',
      runKarl.status === 200 && !leaks(runKarl), `HTTP ${runKarl.status}`);
    const runKarlRow = (runKarl.body?.rows || []).find((r) => r.id === lcComm?.id);
    ok('…the marked row is present and empty, and ordinary correspondence is whole, on the ONE list',
      !!runKarlRow && runKarlRow.body === null
      && (runKarl.body?.rows || []).some((r) => String(r.body || '').includes('ORDINARY-CORRESPONDENCE')));
    const searchKarl = await api('GET', `/api/meta/runtime/queries/${LCQ}?p_body=${encodeURIComponent(probeWords)}`, null, tokKarl);
    ok('…and the search box on that published list is not the oracle either',
      searchKarl.status === 200 && (searchKarl.body?.rows || []).length === 0 && !leaks(searchKarl));
    const runNina = await api('GET', `/api/meta/runtime/queries/${LCQ}`, null, tokNina);
    ok('AN OFFICER WITH rates.hardship_read RUNS THE SAME LIST AND READS THE REASON — the gate is not “refuse '
      + 'everybody”, and a community support officer must still be able to do their job',
      runNina.status === 200 && (runNina.body?.rows || []).some((r) => String(r.body || '').includes(LCREASON)),
      `HTTP ${runNina.status}`);
    const searchNina = await api('GET', `/api/meta/runtime/queries/${LCQ}?p_body=${encodeURIComponent(probeWords)}`, null, tokNina);
    ok('…and finds it by searching for it, which is the same search that answered nothing a moment ago',
      searchNina.status === 200 && (searchNina.body?.rows || []).length >= 1);
    await api('DELETE', `/api/meta/queries/${LCQ}`, null, staffTok);

    /* AND THE RESIDENT. The whole point of the product: they wrote the
       circumstances, they received the decision, and nothing done on the staff side
       may take their own copy away from them. */
    const lcInbox = await api('GET', '/api/portal/notifications', null, tokA);
    ok('The resident still reads their own decision in full, in their own app, scoped to their own customer_id',
      lcInbox.status === 200 && JSON.stringify(lcInbox.body || []).includes(LCREASON),
      `HTTP ${lcInbox.status}`);
  } catch (e) {
    console.error('\nUnexpected error:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); tdb = null; } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  SECURITY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A resident can reach their own information and nobody else’s.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Security self-test could not run:', e.message); process.exit(2); });
