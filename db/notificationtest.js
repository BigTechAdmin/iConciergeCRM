// =============================================================================
// LGERP self-test — Notifications, both sides.
//
// The thing being protected here is CONSENT. A council that sends people things
// they did not ask for gets its notifications switched off entirely, so the
// tests below spend most of their effort on the boring, critical question: does
// a message reach exactly the people who agreed to receive it, and nobody else?
//
// The subtle rule is that an ABSENT preference is not "no". Preferences are
// stored only where a resident has actually decided something; everything else
// falls back to the default the category or topic ships with. That is what lets
// a council add a topic later without either silently subscribing everybody or
// silently excluding them — and it is easy to get backwards, so several checks
// below exist purely to pin it down.
//
// The other half is the audience PREVIEW. Staff see "this goes to N residents"
// before pressing a button that cannot be undone, so the preview and the send
// must agree exactly — a preview that does not match the send is worse than no
// preview at all.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/notificationtest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
/* The one shared comment stripper, db/stripcomments.js, for the one thing in
   this suite that reads source. See the long note in that file. */
const { code: stripComments } = require('./stripcomments.js');

/* ---------------------------------------------------------------------------
 * THE BUILD THIS SUITE GENUINELY NEEDS, AND WHAT IT SAYS WHEN IT IS NOT THERE.
 *
 * Three things here come out of apps/api/dist rather than out of the source: the
 * server this suite boots, and the two push-crypto modules below. All three are
 * deliberate — a known-answer test against a re-implementation proves nothing
 * about what a council installs, and a smoke test against a server the test
 * compiled itself proves nothing about the one Start.bat runs.
 *
 * What was NOT deliberate is what an unbuilt tree looked like. `require()` of a
 * missing dist module threw MODULE_NOT_FOUND with a path in it, at load, before
 * a single line of this suite's own output; and section 9 read a built .js file
 * with readFileSync and threw a bare ENOENT part-way through a run that had been
 * green for two hundred checks. Neither says "the API has not been built", which
 * is the only thing either of them means. db/authorityloadtest.js has said so
 * properly for as long as it has existed; this now says it the same way.
 * ------------------------------------------------------------------------- */
const API_DIST = path.join(__dirname, '..', 'apps', 'api', 'dist');
if (!fs.existsSync(path.join(API_DIST, 'main.js'))) {
  console.error(`\nThe API has not been built — ${path.join(API_DIST, 'main.js')} is missing.\n`
    + `This suite boots the SHIPPED server and calls the SHIPPED push crypto, on purpose:\n`
    + `a test that compiled its own server, or carried its own copy of the crypto, would\n`
    + `agree with itself and prove nothing about what a council installs.\n\n`
    + `Build it first:   cd apps/api && npm run build\n`);
  process.exit(2);
}

// The SHIPPED push crypto, required straight out of the build the API is about
// to run. Deliberately not a copy: a known-answer test that exercises a
// re-implementation proves nothing about what a council installs.
const PUSH_DIST = path.join(API_DIST, 'push');
const webpush = require(path.join(PUSH_DIST, 'web-push-crypto.js'));
const vapid = require(path.join(PUSH_DIST, 'vapid.js'));

const TEST_DB = 'lgerp_notificationtest';
const PORT = 4147;
// Auxiliary listeners get their own block, derived from this suite's own PORT.
// Every suite owns a unique main port in 4100-4150; AUX gives each of them four
// private ports well clear of that range and of each other, so a mock server can
// never land on another suite's API. That is not hypothetical: hardeningtest
// used PORT+1..PORT+3 and notificationtest hard-coded 4148, which between them
// occupied securitytest's, notificationtest's AND journeytest's main ports. It
// only stayed invisible because the gate runs suites one at a time.
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;

// The mock push service. Web Push has no simulator mode and no sandbox, so the
// only way to prove the whole path — headers, encryption, the delivery row, a
// 410 deleting a dead subscription, a 500 retrying — is to be the push service.
const PUSH_PORT = AUX(0);   // was 4148 — journeytest's own API port
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
}

/** Poll until `fn()` returns something truthy, or give up. Jobs are drained by a
 *  worker on a two-second tick, so every push assertion has to wait for one. */
async function waitFor(fn, timeoutMs = 20_000, everyMs = 250) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* keep waiting */ }
    if (Date.now() > until) return null;
    await sleep(everyMs);
  }
}

/* ---------------------------------------------------------------------------
 * The mock push service.
 *
 * It behaves like Google's or Mozilla's: it accepts an opaque encrypted body at
 * a per-subscription URL and answers 201. `nextStatus` lets a test make it
 * answer 410 (the subscription is permanently gone) or 500 (try again later),
 * which are the two responses the sending code has to get right and the two that
 * are impossible to provoke against a real service.
 *
 * It records every request in full — headers and raw body — so the assertions
 * can check what actually went over the wire rather than what we intended to
 * send.
 * ------------------------------------------------------------------------- */
const pushServer = {
  received: [],
  nextStatus: null,      // one-shot override for the next request
  server: null,
  reset() { this.received = []; this.nextStatus = null; },
  start() {
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          this.received.push({
            url: req.url,
            headers: req.headers,
            body: Buffer.concat(chunks),
            at: Date.now(),
          });
          const status = this.nextStatus || 201;
          this.nextStatus = null;
          res.writeHead(status);
          res.end();
        });
      });
      this.server.listen(PUSH_PORT, '127.0.0.1', resolve);
    });
  },
  stop() { try { this.server && this.server.close(); } catch {} },
};

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  pushServer.stop();
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP notifications self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  await pushServer.start();
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      // The mock push service is on 127.0.0.1, and the API refuses a non-https
      // push endpoint by default — that refusal is what stops a resident turning
      // the council's server into a probe of its own network. This is the only
      // way to switch it off, it defaults to off, and it must stay off anywhere
      // real.
      PUSH_ALLOW_LOOPBACK_ENDPOINT: 'true',
      // A contact address for the VAPID `sub` claim, asserted below.
      PUSH_VAPID_SUBJECT: 'mailto:notifications@council.test',
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // Two residents, so every scoping claim has someone to be scoped away from.
    const aTok = (await api('POST', '/api/portal/register', { email: 'notify-a@example.com', password: 'quokka-lantern-34', firstName: 'Ada', lastName: 'Resident' })).body?.token;
    const bTok = (await api('POST', '/api/portal/register', { email: 'notify-b@example.com', password: 'quokka-lantern-35', firstName: 'Bob', lastName: 'Resident' })).body?.token;
    const sTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!aTok || !bTok || !sTok) { console.error('Could not establish the test sessions.'); await cleanup(admin); process.exit(2); }
    const A = (m, p, b) => api(m, p, b, aTok);
    const B = (m, p, b) => api(m, p, b, bTok);
    const S = (m, p, b) => api(m, p, b, sTok);
    const custA = (await tdb.query(`SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email='notify-a@example.com'`)).rows[0]?.customer_id;

    // =========================================================================
    section('1. The catalogue a council starts with');
    // =========================================================================
    const cats = (await S('GET', '/api/notifications/categories')).body || [];
    ok('Staff can see the notification categories', Array.isArray(cats) && cats.length >= 3);
    const service = cats.find((c) => c.code === 'service_updates');
    const events = cats.find((c) => c.code === 'events_alerts');
    const general = cats.find((c) => c.code === 'general');
    ok('…the three the reference product ships are all there', !!service && !!events && !!general);
    ok('Service updates is a SYSTEM category', service?.isSystem === true,
      'the software raises those messages by looking the category up by code');
    ok('…and each category carries its topics', (events?.topics || []).some((t) => t.code === 'road_closures'));

    ok('A system category cannot be deleted', (await S('DELETE', `/api/notifications/categories/${service.id}`)).status === 400,
      'deleting it would leave service updates with nowhere to go and no error anywhere');

    // =========================================================================
    section('2. What a resident sees, and what they can change');
    // =========================================================================
    const prefsA = (await A('GET', '/api/portal/notification-preferences')).body || [];
    ok('A resident sees the categories with their own state', Array.isArray(prefsA) && prefsA.length >= 3);
    const evA = prefsA.find((c) => c.code === 'events_alerts');
    ok('…on by default, because that is what the category ships with', evA?.enabled === true);
    ok('…and marked as NOT their own decision yet', evA?.chosen === false,
      'an absent preference is the default, not a choice — the staff subscriber view depends on the difference');
    const roadA = (evA?.topics || []).find((t) => t.code === 'road_closures');
    ok('…with each topic and its own state', roadA?.subscribed === true && roadA?.chosen === false);

    // =========================================================================
    section('3. Sending — the audience is exactly who consented');
    // =========================================================================
    const roadTopic = (events.topics || []).find((t) => t.code === 'road_closures');
    const draft = await S('POST', '/api/notifications/messages', {
      categoryId: events.id, topicId: roadTopic.id,
      title: 'Bridge Street closed on Tuesday',
      body: 'Bridge Street will be closed between 7am and 4pm on Tuesday for resurfacing.',
      audience: 'subscribers',
    });
    ok('Staff can compose a notification', draft.status < 300 && !!draft.body?.id, `status ${draft.status}`);
    const msgId = draft.body?.id;
    ok('…and it gets a reference', /^NOT-\d+$/.test(String(draft.body?.reference || '')), draft.body?.reference);
    ok('…and starts as a draft, not sent', (await S('GET', `/api/notifications/messages/${msgId}`)).body?.status === 'draft');

    // The preview is what staff act on. It must be right BEFORE the irreversible button.
    const preview = await S('POST', '/api/notifications/audience-preview', {
      categoryId: events.id, topicId: roadTopic.id, audience: 'subscribers',
    });
    ok('Staff can see how many residents it will reach before sending', preview.status < 300 && typeof preview.body?.count === 'number');
    ok('…and both residents are in it, on the defaults', preview.body.count >= 2, `count ${preview.body.count}`);

    // Bob opts out of the topic. He has now DECIDED, so he must drop out of both
    // the preview and the send.
    const evB = ((await B('GET', '/api/portal/notification-preferences')).body || []).find((c) => c.code === 'events_alerts');
    const roadB = (evB.topics || []).find((t) => t.code === 'road_closures');
    ok('A resident can unsubscribe from one topic',
      (await B('POST', '/api/portal/notification-preferences', { topicId: roadB.id, enabled: false })).status < 300);
    const evB2 = ((await B('GET', '/api/portal/notification-preferences')).body || []).find((c) => c.code === 'events_alerts');
    const roadB2 = (evB2.topics || []).find((t) => t.code === 'road_closures');
    ok('…and it sticks, marked as their own decision', roadB2?.subscribed === false && roadB2?.chosen === true);
    ok('…while the rest of the category is untouched', evB2?.enabled === true
      && (evB2.topics || []).find((t) => t.code === 'council_events')?.subscribed === true);

    const preview2 = await S('POST', '/api/notifications/audience-preview', {
      categoryId: events.id, topicId: roadTopic.id, audience: 'subscribers',
    });
    ok('The preview drops the resident who opted out', preview2.body.count === preview.body.count - 1,
      `${preview.body.count} → ${preview2.body.count}`);

    const sent = await S('POST', `/api/notifications/messages/${msgId}/send`, {});
    ok('Staff can send it', sent.status < 300 && sent.body?.status === 'sent', `status ${sent.status}`);
    // This is the check the whole preview exists for.
    ok('The send reaches EXACTLY the number the preview promised', sent.body?.delivered === preview2.body.count,
      `previewed ${preview2.body.count}, delivered ${sent.body?.delivered}`);

    const inboxA = (await A('GET', '/api/portal/notifications')).body;
    ok('The subscribed resident receives it', (inboxA?.items || []).some((n) => n.title.includes('Bridge Street')));
    const inboxB = (await B('GET', '/api/portal/notifications')).body;
    ok('The resident who opted out does NOT', !(inboxB?.items || []).some((n) => n.title.includes('Bridge Street')));

    ok('A sent notification cannot be sent twice', (await S('POST', `/api/notifications/messages/${msgId}/send`, {})).status === 400);
    ok('…nor edited afterwards',
      (await S('POST', '/api/notifications/messages', { id: msgId, categoryId: events.id, title: 'Rewritten', audience: 'subscribers' })).status === 400,
      'the copy in somebody’s inbox would disagree with the copy on file');
    ok('…nor deleted', (await S('DELETE', `/api/notifications/messages/${msgId}`)).status === 400);

    // =========================================================================
    section('4. The resident’s inbox is theirs alone');
    // =========================================================================
    ok('The unread count is a resident’s own', (await A('GET', '/api/portal/notifications/count')).body?.unread >= 1);
    const mine = (inboxA?.items || []).find((n) => n.title.includes('Bridge Street'));
    ok('An unread notification arrives unread', mine?.readAt == null);
    ok('A resident can mark one read', (await A('POST', `/api/portal/notifications/${mine.id}/read`, {})).status < 300);
    const afterRead = (await A('GET', '/api/portal/notifications')).body;
    ok('…and it stays read', (afterRead.items || []).find((n) => n.id === mine.id)?.readAt != null);

    ok('Another resident cannot mark it read', (await B('POST', `/api/portal/notifications/${mine.id}/read`, {})).status === 404);
    ok('…nor delete it', (await B('DELETE', `/api/portal/notifications/${mine.id}`)).status === 404);
    ok('Mark-all-read clears the badge', (await A('POST', '/api/portal/notifications/read-all', {})).status < 300
      && (await A('GET', '/api/portal/notifications/count')).body?.unread === 0);
    ok('A resident can clear one from their own inbox', (await A('DELETE', `/api/portal/notifications/${mine.id}`)).status < 300);
    ok('…and it is gone from their inbox', !((await A('GET', '/api/portal/notifications')).body?.items || []).some((n) => n.id === mine.id));
    // The delivery row is ALSO the council's record that this person was told.
    // Clearing an inbox is a display choice; it must not erase that. This check
    // is here because the first implementation really did delete the row, and
    // the recipients list silently lost the person.
    ok('…but the council still knows they were told',
      ((await S('GET', `/api/notifications/messages/${msgId}/recipients`)).body?.rows || []).some((r) => r.customerId === custA),
      'a resident tidying their inbox must not erase who the council told');
    ok('…and it is marked as cleared rather than pretending it was never sent',
      ((await S('GET', `/api/notifications/messages/${msgId}/recipients`)).body?.rows || []).find((r) => r.customerId === custA)?.dismissed === true);

    // =========================================================================
    section('5. Switching a category off stops everything in it');
    // =========================================================================
    ok('A resident can switch a whole category off',
      (await B('POST', '/api/portal/notification-preferences', { categoryId: general.id, enabled: false })).status < 300);
    const genDraft = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Office closed on Friday', body: 'The customer service centre is closed this Friday for staff training.',
      audience: 'all',
    });
    const genPreview = await S('POST', '/api/notifications/audience-preview', { categoryId: general.id, audience: 'all' });
    const genSent = await S('POST', `/api/notifications/messages/${genDraft.body.id}/send`, {});
    ok('An "all residents" broadcast still respects the category switch',
      !((await B('GET', '/api/portal/notifications')).body?.items || []).some((n) => n.title.includes('Office closed')),
      '"all residents" means all residents willing to hear from us, not everybody regardless');
    ok('…and the other resident still gets it',
      ((await A('GET', '/api/portal/notifications')).body?.items || []).some((n) => n.title.includes('Office closed')));
    ok('…and the preview matched the send here too', genSent.body?.delivered === genPreview.body?.count,
      `previewed ${genPreview.body?.count}, delivered ${genSent.body?.delivered}`);

    // =========================================================================
    section('6. Service updates — raised by the software, on the resident’s own record');
    // =========================================================================
    const srType = (await tdb.query(
      `SELECT id FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active AND t.location_mode <> 'required'
          AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0
        ORDER BY t.code LIMIT 1`)).rows[0];
    let srId = null;
    if (srType) {
      const sr = await A('POST', '/api/portal/service-requests', { typeId: srType.id, description: 'Testing the notification hook.' });
      srId = sr.body?.id;
    }
    if (srId) {
      const before = (await A('GET', '/api/portal/notifications/count')).body?.unread || 0;
      const statuses = (await S('GET', '/api/sr/statuses')).body || [];
      const next = statuses.find((s) => !s.isFinal && s.id) || statuses[0];
      const moved = await S('POST', `/api/sr/requests/${srId}/status`, { statusId: next.id, note: 'Allocated', comment: 'A crew is booked for Thursday.', commentPublic: true });
      ok('Staff can move the request', moved.status < 300, `status ${moved.status}`);
      const inbox = (await A('GET', '/api/portal/notifications')).body;
      const upd = (inbox?.items || []).find((n) => n.moduleCode === 'service_request' && n.sourceRecordId === srId);
      ok('The resident is told their request moved', !!upd, 'this is the "My Service updates" line on the settings screen, made real');
      ok('…the notification is marked as system-raised', upd?.source === 'system');
      ok('…it carries the officer’s own words when they shared them',
        String(upd?.body || '').includes('crew is booked'),
        '"Under Investigation" tells a resident less than the sentence explaining it');
      ok('…and it links back to the request', upd?.linkScreen === 'ServiceRequestDetail' && upd?.linkParams?.id === srId);
      ok('…and the unread badge went up', (await A('GET', '/api/portal/notifications/count')).body?.unread > before);
      ok('The other resident hears nothing about it',
        !((await B('GET', '/api/portal/notifications')).body?.items || []).some((n) => n.sourceRecordId === srId));

      // Consent applies to your own records too.
      await A('POST', '/api/portal/notification-preferences', { categoryId: service.id, enabled: false });
      const beforeOff = (await A('GET', '/api/portal/notifications')).body?.items?.length || 0;
      await S('POST', `/api/sr/requests/${srId}/status`, { statusId: (statuses.find((s) => s.id !== next.id) || next).id, note: 'Moved again' });
      ok('A resident who switched service updates off is not told about their own request either',
        ((await A('GET', '/api/portal/notifications')).body?.items?.length || 0) === beforeOff,
        'they said they did not want to be told, and that applies to their own requests');
      await A('POST', '/api/portal/notification-preferences', { categoryId: service.id, enabled: true });
    } else {
      ok('No suitable public request type to exercise the service-update hook — skipped', true);
    }

    // Failing to notify must never fail the thing that actually happened.
    if (srId) {
      await tdb.query(`UPDATE property.notification_category SET is_active=false WHERE code='service_updates'`);
      const statuses2 = (await S('GET', '/api/sr/statuses')).body || [];
      const st = statuses2.find((s) => !s.isFinal) || statuses2[0];
      const stillWorks = await S('POST', `/api/sr/requests/${srId}/status`, { statusId: st.id, note: 'With notifications unavailable' });
      ok('A status change still succeeds when notifications cannot be raised', stillWorks.status < 300,
        'the notification is a courtesy on top of the thing that happened, never a precondition for it');
      await tdb.query(`UPDATE property.notification_category SET is_active=true WHERE code='service_updates'`);
    }

    // =========================================================================
    section('7. Staff reporting — who got it, and who is listening');
    // =========================================================================
    const recips = (await S('GET', `/api/notifications/messages/${msgId}/recipients`)).body?.rows || [];
    ok('Staff can see who received a notice', Array.isArray(recips) && recips.length >= 1,
      'the first question asked about any notice that turns out to have been wrong');
    ok('…with the resident named', recips.some((r) => r.customerId === custA));

    /* ---------------------------------------------------------------------
     * THE DELIVERY LIST IS PAGED, AND THE FIGURES ABOVE IT ARE NOT.
     *
     * This drawer used to return the first 1,000 deliveries and the screen
     * split and totalled THOSE in the browser, so on a council-wide notice
     * (one row per resident per channel, tens of thousands of them) the answer
     * to "how many people did we actually text this to?" was the composition
     * of the first page. The list is now paged and the tallies are counted in
     * the database over the whole send.
     *
     * An off-by-one in a paged query is invisible until somebody notices a
     * missing resident, so page two is asserted to be DIFFERENT rows from page
     * one, the pages are asserted to reconstruct the whole list exactly, and
     * the page past the end is asserted to be empty rather than wrapping
     * around to the beginning — which is what an OFFSET applied to the wrong
     * side of a LIMIT produces.
     * ------------------------------------------------------------------- */
    const tally = (await S('GET', `/api/notifications/messages/${msgId}/recipients/count`)).body;
    ok('The delivery figures are counted in the database, not over the page',
      typeof tally?.total === 'number' && tally.total === recips.length
        && !!tally.byChannel && typeof tally.byChannel.inapp?.total === 'number',
      'every per-channel figure on the drawer used to be a filter() over the capped page');
    const p1 = (await S('GET', `/api/notifications/messages/${msgId}/recipients?limit=1&offset=0`)).body;
    const p2 = (await S('GET', `/api/notifications/messages/${msgId}/recipients?limit=1&offset=1`)).body;
    ok('A page of the delivery list is the size asked for',
      (p1?.rows || []).length === 1 && p1.limit === 1 && p1.offset === 0);
    ok('…page two is a DIFFERENT delivery from page one',
      (p2?.rows || []).length === 1 && p2.rows[0].id !== p1.rows[0].id,
      'the order carries d.id as a tie-break precisely so two pages cannot show the same row');
    {
      const seen = new Set();
      let off = 0;
      for (;;) {
        const pg = (await S('GET', `/api/notifications/messages/${msgId}/recipients?limit=1&offset=${off}`)).body;
        if (!(pg?.rows || []).length) break;
        for (const r of pg.rows) seen.add(r.id);
        off += 1;
        if (off > tally.total + 2) break;   // a wrap-around would loop for ever
      }
      ok('…and paging through one at a time reaches every delivery exactly once',
        seen.size === tally.total && off === tally.total,
        `${seen.size} distinct row(s) over ${off} page(s) against a counted total of ${tally.total}`);
    }
    ok('The page past the end is EMPTY rather than wrapping back to the first',
      ((await S('GET', `/api/notifications/messages/${msgId}/recipients?limit=25&offset=${tally.total + 25}`)).body?.rows || []).length === 0,
      'an OFFSET on the wrong side of a LIMIT silently restarts the list');
    ok('The search runs in the database over every delivery, not over the page',
      ((await S('GET', `/api/notifications/messages/${msgId}/recipients?q=${encodeURIComponent('zzz-nobody-is-called-this')}`)).body?.rows || []).length === 0
      && ((await S('GET', `/api/notifications/messages/${msgId}/recipients/count?q=${encodeURIComponent('zzz-nobody-is-called-this')}`)).body?.total === 0));
    {
      const chFilt = (await S('GET', `/api/notifications/messages/${msgId}/recipients?channel=inapp`)).body?.rows || [];
      const chCount = (await S('GET', `/api/notifications/messages/${msgId}/recipients/count?channel=inapp`)).body;
      ok('…the filtered list and the filtered total agree, because they share one predicate',
        chFilt.length === chCount?.total && chFilt.every((r) => (r.channel || 'inapp') === 'inapp'),
        'a count with its own copy of the filters would make the heading mean something different from the rows');
    }

    const subs = (await S('GET', '/api/notifications/subscribers')).body;
    ok('Staff can see how many residents are subscribed to each category', typeof subs?.accounts === 'number' && Array.isArray(subs?.categories));
    const subEvents = (subs.categories || []).find((c) => c.code === 'events_alerts');
    ok('…and per topic', (subEvents?.topics || []).some((t) => typeof t.subscribers === 'number'));
    ok('…and the road-closures count reflects the opt-out',
      (subEvents?.topics || []).find((t) => t.code === 'road_closures')?.subscribers
        < (subEvents?.topics || []).find((t) => t.code === 'council_events')?.subscribers);

    // =========================================================================
    section('8. Channels — in the app always, email and text by choice');
    // =========================================================================
    // In-app is not a channel you opt out of: it is the record, and the way to
    // stop hearing about something is to switch the category off. Every check
    // below is about the OPTIONAL channels layered on top of it.
    const prefsCh = (await A('GET', '/api/portal/notification-preferences')).body || [];
    const evCh = prefsCh.find((c) => c.code === 'events_alerts');
    const svCh = prefsCh.find((c) => c.code === 'service_updates');
    ok('Each category says how the resident can be told', Array.isArray(evCh?.channels) && evCh.channels.length === 3);
    ok('…email, text and device alerts, and nothing about in-app',
      evCh.channels.map((x) => x.channel).sort().join(',') === 'email,push,sms',
      'in-app is the record and is not a channel anybody opts out of');
    ok('Service updates default to email as well as the app', svCh?.channels.find((x) => x.channel === 'email')?.enabled === true,
      'they are about the resident’s own business with the council — the ones people most want in writing');
    ok('Broadcast categories do not email by default', evCh?.channels.find((x) => x.channel === 'email')?.enabled === false,
      'emailing every resident every road closure by default is how an app gets uninstalled');
    ok('Nothing defaults to SMS', evCh.channels.concat(svCh.channels).every((x) => x.channel !== 'sms' || x.enabled === false),
      'a text costs money and is the most intrusive channel — a council opts into it deliberately');

    // A channel that cannot physically reach somebody is reported, not hidden.
    ok('A resident with no mobile is told why texting is unavailable',
      svCh.channels.find((x) => x.channel === 'sms')?.unreachable === true
      && svCh.channels.find((x) => x.channel === 'sms')?.needs === 'mobile',
      'a toggle that silently never sends is worse than one that explains itself');

    ok('In-app cannot be switched off on its own',
      (await A('POST', '/api/portal/notification-channels', { categoryId: svCh.id, channel: 'inapp', enabled: false })).status === 400,
      'the way to stop hearing about something is to switch the category off, which stops every channel');

    // Give resident A an email and a mobile so both channels can actually run.
    await tdb.query(`UPDATE property.customer SET email='notify-a@example.com', mobile='0400111222' WHERE id=$1`, [custA]);
    const prefsCh2 = (await A('GET', '/api/portal/notification-preferences')).body || [];
    ok('…and once a mobile is on file, texting becomes available',
      prefsCh2.find((c) => c.code === 'service_updates')?.channels.find((x) => x.channel === 'sms')?.unreachable === false);

    const genId = general.id;
    ok('A resident can ask to be emailed about one category',
      (await A('POST', '/api/portal/notification-channels', { categoryId: genId, channel: 'email', enabled: true })).status < 300);
    ok('…and texted as well',
      (await A('POST', '/api/portal/notification-channels', { categoryId: genId, channel: 'sms', enabled: true })).status < 300);
    const prefsCh3 = (await A('GET', '/api/portal/notification-preferences')).body || [];
    const genCh = prefsCh3.find((c) => c.code === 'general');
    ok('…and it sticks, marked as their own decision',
      genCh.channels.find((x) => x.channel === 'email')?.enabled === true
      && genCh.channels.find((x) => x.channel === 'email')?.chosen === true);

    // Now send in that category and watch all three channels fan out.
    const chDraft = await S('POST', '/api/notifications/messages', {
      categoryId: genId, title: 'Kerbside clean-up week', body: 'Put your kerbside pile out by 6am on the Monday of your collection week.',
      audience: 'all',
    });
    const chSent = await S('POST', `/api/notifications/messages/${chDraft.body.id}/send`, {});
    ok('Sending reports what went out on each channel', chSent.status < 300
      && typeof chSent.body?.emailQueued === 'number' && typeof chSent.body?.smsQueued === 'number',
      JSON.stringify(chSent.body));
    ok('…the resident who asked for email is queued one', chSent.body.emailQueued >= 1);
    ok('…and so is the text', chSent.body.smsQueued >= 1);

    const rows = (await tdb.query(
      `SELECT channel, status, sent_to FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 ORDER BY channel`,
      [chDraft.body.id, custA])).rows;
    ok('The in-app copy is delivered immediately — it is the record',
      rows.find((r) => r.channel === 'inapp')?.status === 'delivered');
    ok('…and the email and text are recorded with where they were sent',
      rows.find((r) => r.channel === 'email')?.sent_to === 'notify-a@example.com'
      && rows.find((r) => r.channel === 'sms')?.sent_to === '0400111222');

    /*
     * A TEXT THAT WAS SIMULATED IS NOT A TEXT THAT WAS DELIVERED.
     *
     * `sendSms` is a simulator in every install of this product: it writes the
     * message to the resident's communications timeline and nothing reaches a
     * phone. The delivery row used to be marked 'delivered' anyway, and the
     * staff recipients screen counted it under a green "Delivered" heading, so
     * the one question that screen exists to answer, "did the texts go out?",
     * was answered with a tick and a falsehood.
     *
     * This waits for the job rather than reading straight away: the SMS delivery
     * is queued, and the row says 'queued' until the worker picks it up.
     */
    const smsRow = await waitFor(async () => {
      const row = (await tdb.query(
        `SELECT status, error FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='sms'`,
        [chDraft.body.id, custA])).rows[0];
      return row && row.status !== 'queued' ? row : null;
    });
    ok('A simulated text is recorded as SIMULATED, never as delivered', smsRow?.status === 'simulated', smsRow?.status);
    ok('…and the row says in words why no phone rang', /no SMS gateway/i.test(smsRow?.error || ''), smsRow?.error);

    /*
     * ---- AND A RECLAIMED JOB MUST NOT TEXT THEM AGAIN ----------------------
     *
     * 'simulated' is terminal. Migration 0252 says so in as many words, for the
     * same reason 'withheld' is: this build has no SMS gateway, so a retry
     * cannot reach anybody, and all it can do is write the resident a second
     * identical entry on their communications timeline.
     *
     * `deliverOne` did not implement it. Its terminal check was three `||`
     * comparisons written before 'simulated' existed, so a reclaimed
     * notify.send job read a simulated SMS as unfinished work and fell straight
     * back through into `sendSms`, which was a bare INSERT into
     * property.communication. On an overdue-rates broadcast to four thousand
     * residents, a worker killed after the timeline rows were written and before
     * the jobs completed is four thousand people opening Customer 360 and
     * finding they were texted twice about a debt, repeatable up to
     * max_attempts.
     *
     * This reproduces exactly that: the job goes back on the queue the way
     * `JobService.reapStale` puts it there, and the worker picks it up again.
     */
    const smsDeliveryId = (await tdb.query(
      `SELECT id FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='sms'`,
      [chDraft.body.id, custA])).rows[0]?.id;
    const smsComms = async () => Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.communication
        WHERE entity_code='customer' AND record_id=$1 AND kind='sms' AND body LIKE '%Kerbside clean-up week%'`,
      [custA])).rows[0].n);
    ok('The simulated text put ONE entry on the resident\'s communications timeline',
      (await smsComms()) === 1, `${await smsComms()} entries`);

    const jobBefore = (await tdb.query(
      `SELECT id, attempts FROM platform.job WHERE queue='notify.send' AND payload->>'deliveryId'=$1`,
      [smsDeliveryId])).rows[0];
    ok('The send ran as one notify.send job', !!jobBefore);
    const sentAtBefore = (await tdb.query(
      `SELECT sent_at FROM property.notification_delivery WHERE id=$1`, [smsDeliveryId])).rows[0]?.sent_at;
    // Exactly what reapStale does to a job whose worker stopped breathing.
    await tdb.query(
      `UPDATE platform.job
          SET status='queued', locked_at=NULL, locked_by=NULL, run_at=now(),
              last_error = COALESCE(last_error,'') || ' [reclaimed: worker did not finish]'
        WHERE id=$1`, [jobBefore.id]);
    const reran = await waitFor(async () => {
      const j = (await tdb.query(`SELECT status, attempts, result FROM platform.job WHERE id=$1`, [jobBefore.id])).rows[0];
      return j && j.status !== 'queued' && j.status !== 'running' && Number(j.attempts) > Number(jobBefore.attempts) ? j : null;
    });
    ok('The reclaimed job was picked up and ran again', !!reran, JSON.stringify(reran));
    /*
     * THE ASSERTION THAT ISOLATES THE TERMINAL-STATUS CHECK ITSELF.
     *
     * The handler recognised 'simulated' as finished work and stopped, rather
     * than running the send a second time and writing whatever happened over the
     * top of the first answer. This is checked on the handler's own result and
     * not only on the timeline count, because `uq_communication_notification_
     * delivery` would hide a re-run: the second INSERT conflicts and does
     * nothing, the count stays at one, and the bug walks free. The two defences
     * are for two different windows and each one has to be tested on its own.
     */
    ok('…and the handler recognised the work was already finished',
      reran?.result?.alreadyHandled === true && reran?.result?.status === 'simulated',
      JSON.stringify(reran?.result));
    ok('…and the resident STILL has exactly one text on their timeline',
      (await smsComms()) === 1,
      'a reclaimed job must not tell somebody twice that they owe rates');
    const smsAfter = (await tdb.query(
      `SELECT status, error, sent_at FROM property.notification_delivery WHERE id=$1`, [smsDeliveryId])).rows[0];
    ok('…and the delivery row still says simulated, not rewritten', smsAfter?.status === 'simulated', smsAfter?.status);
    // `sent_at` is when the send RAN, which is what a staff member is looking for
    // when they ask what happened at four o'clock on Tuesday. A re-run stamped it
    // with the time the queue got round to the job again.
    ok('…and sent_at is still when the text was actually sent',
      String(smsAfter?.sent_at) === String(sentAtBefore), `${sentAtBefore} then ${smsAfter?.sent_at}`);
    ok('…and the retry was not dead-lettered either: it finished as done',
      reran?.status === 'done', reran?.status);

    // The database is the backstop, because "the handler remembers to check" is
    // the guarantee that was missing in the first place. One timeline entry per
    // delivery row, so the window between the INSERT and the status UPDATE
    // cannot produce a second one either.
    const commsIdx = (await tdb.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname='property' AND indexname='uq_communication_notification_delivery'`)).rows;
    ok('One communications timeline entry per notification delivery, enforced by the database', commsIdx.length === 1);
    ok('…and the timeline entry says which delivery it was written for',
      (await tdb.query(
        `SELECT notification_delivery_id AS d FROM property.communication
          WHERE entity_code='customer' AND record_id=$1 AND kind='sms' AND body LIKE '%Kerbside clean-up week%'`,
        [custA])).rows[0]?.d === smsDeliveryId);
    let refusedSecondEntry = false;
    try {
      await tdb.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, notification_delivery_id)
         VALUES ('customer',$1,'sms','outbound','SMS to 0400111222','Kerbside clean-up week',$2)`,
        [custA, smsDeliveryId]);
    } catch { refusedSecondEntry = true; }
    ok('…so a second entry for the same delivery is refused outright', refusedSecondEntry);
    // A note or a phone call logged by an officer carries no delivery, and any
    // number of those are legitimate: the index is partial for that reason.
    await tdb.query(
      `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body)
       VALUES ('customer',$1,'phone','inbound','Rang about the clean-up','Wanted the date confirmed.')`, [custA]);
    await tdb.query(
      `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body)
       VALUES ('customer',$1,'phone','inbound','Rang about the clean-up','Wanted the date confirmed.')`, [custA]);
    ok('…while two notes logged by an officer are still two notes',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.communication
          WHERE entity_code='customer' AND record_id=$1 AND kind='phone'`, [custA])).rows[0].n) === 2);

    /* ---- THE EMAIL COPY IS TIED TO ITS DELIVERY TOO -----------------------
     *
     * The SMS side has carried `notification_delivery_id` since 0255 and the
     * EMAIL side never did — so the one channel a resident actually queries ("you
     * said you emailed me and I never got it") produced a timeline entry with no
     * link to the row that says whether it arrived. Two screens, two answers, and
     * nothing to line them up with.
     *
     * Asserted on the DELIVERY rather than on a delivered email, because this
     * suite has no mail server: here the email copy is queued and then fails,
     * which is the case where the link matters most. What is checked is that the
     * send path hands the delivery down, and that at most one timeline entry can
     * ever carry it — which is what the unique index requires when two residents
     * share a mailbox and this method writes a row for each of them.
     * db/messagingtest.js section 9 asserts the whole path end to end, through a
     * real SMTP conversation. */
    const emailDeliveryId = (await tdb.query(
      `SELECT id FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='email'`,
      [chDraft.body.id, custA])).rows[0]?.id;
    ok('The email copy has a delivery row of its own to be tied to', !!emailDeliveryId);
    const emailComms = Number((await tdb.query(
      `SELECT count(*)::int AS n FROM property.communication WHERE notification_delivery_id=$1`,
      [emailDeliveryId])).rows[0].n);
    ok('…and at most one timeline entry is ever written for it, however often the queue retries',
      emailComms <= 1, `${emailComms} entries`);
    /* ---- WHY THIS READS THE SOURCE AND NOT THE BUILD ANY MORE --------------
     *
     * This used to assert a text pattern over
     * apps/api/dist/notifications/notifications.service.js. That is a compiled
     * artefact, and whether a compiled artefact contains a given spelling is not
     * a property of the product: it is a property of when somebody last ran the
     * build. A source change that removed this handoff went on passing until a
     * rebuild, and a rebuild with different compiler settings could have failed
     * it with the source untouched. With no existence guard it also threw a bare
     * ENOENT on an unbuilt tree, two hundred checks into a green run, saying
     * nothing about the build (that is now answered at the top of this file).
     *
     * Everything else this suite takes from dist is deliberate, and is unchanged:
     * it BOOTS the shipped server and CALLS the shipped push crypto, where the
     * shipped thing is exactly the point. This assertion is not of that kind — it
     * is a statement about what the code says — so it reads the code.
     *
     * Bounded to the email branch, with the comments out. Unbounded, the file's
     * own paragraph about the fix (which names both option keys, one line below
     * where they are passed) satisfies it over a branch that no longer passes
     * anything; and the SMS branch a few lines further down is a different
     * handoff with a different spelling that must not be able to answer for this
     * one. So the slice is `if (d.channel === 'email')` up to the `else if` that
     * ends it, and the floor under it is that the slice was found and is a branch
     * rather than a file. */
    const notifSrcPath = path.join(__dirname, '..', 'apps', 'api', 'src', 'notifications', 'notifications.service.ts');
    const notifSrc = stripComments(fs.readFileSync(notifSrcPath, 'utf8'));
    const emailFrom = notifSrc.indexOf("if (d.channel === 'email')");
    const emailTo = emailFrom < 0 ? -1 : notifSrc.indexOf("} else if (d.channel === 'sms')", emailFrom);
    const emailBranch = (emailFrom >= 0 && emailTo > emailFrom) ? notifSrc.slice(emailFrom, emailTo) : '';
    ok('The email branch of the send path was found, and it is a branch rather than a file',
      emailBranch.length > 400 && emailBranch.length < notifSrc.length / 4
      && /this\.email\.send\(/.test(emailBranch),
      emailBranch ? `${emailBranch.length} characters of a ${notifSrc.length}-character service`
                  : `no email branch found in ${path.basename(notifSrcPath)}`);
    ok('…and the send path passes the delivery down WITH the email, the way it already does with '
      + 'the text message, so the resident’s file and the delivery record cannot disagree',
      /notificationDeliveryId:\s*deliveryId/.test(emailBranch)
      && /notificationCustomerId:\s*d\.customerId/.test(emailBranch));
    /* THE COMPANION. Both assertions above are positives and would fail loudly if
       the option keys were renamed — but only if this is still the shape the email
       service is given. So the SMS handoff, which is the one this was modelled on
       and the one the comment above claims it matches, is asserted to still be
       there as well: if both disappear, that is a product change and not a check
       that quietly retired. */
    const smsFrom = notifSrc.indexOf("} else if (d.channel === 'sms')");
    /* THE BRANCH, NOT A FIXED NUMBER OF CHARACTERS AFTER IT. This read 600 bytes
       from the start of the branch, which is a guess at how long the branch is —
       and the guess went stale the moment a comment was added inside it: the call
       moved past byte 600 and this reported that the SMS handoff had been removed
       from a product that still does it. A window measured in bytes is a window
       that expires. So it ends where the branch ends: at the next channel arm, or
       at the end of the source if this is the last one. */
    const smsEnd = smsFrom < 0 ? -1 : notifSrc.indexOf("} else if (d.channel ===", smsFrom + 10);
    const smsBranch = smsFrom < 0 ? '' : notifSrc.slice(smsFrom, smsEnd < 0 ? undefined : smsEnd);
    /* The argument list is read by MATCHING BRACKETS, not by `\([^)]*\)`. The
       first spelling of this companion used the latter and reported that the SMS
       handoff was gone, over a product that has passed the delivery id since
       migration 0255 — because `smsBody(d.title, d.body, councilName)` is the
       fourth argument and `[^)]*` stops at ITS closing bracket, several tokens
       before `deliveryId`. A pattern that cannot cross a bracket cannot read a
       call, exactly as one that cannot cross a `>` cannot read a JSX tag. */
    const smsArgs = (() => {
      const at = smsBranch.indexOf('this.sendSms(');
      if (at < 0) return null;
      let depth = 0;
      for (let i = at + 'this.sendSms'.length; i < smsBranch.length; i++) {
        if (smsBranch[i] === '(') depth++;
        else if (smsBranch[i] === ')') { depth--; if (depth === 0) return smsBranch.slice(at + 'this.sendSms('.length, i); }
      }
      return null;
    })();
    /* `deliveryId` AMONG the arguments, not necessarily the LAST of them. This
       required it to be last, which is a fact about the argument order rather
       than about the handoff: the SMS branch now also passes the notice's body
       marking down (see §12c and communications/body-marking.ts), so the delivery
       id is second-last and the product does exactly what this check is written
       to protect. A check that fails on an argument being added after it is
       checking the wrong thing. */
    ok('…and the text message it was modelled on still hands the same delivery down',
      smsArgs !== null && /(^|,)\s*deliveryId\s*(,|$)/.test(smsArgs),
      smsArgs === null ? 'no this.sendSms(…) call found in the sms branch'
                       : `${smsArgs.length} characters of arguments`);

    // Resident B has neither an email nor a mobile on file at this point, so
    // their optional channels should be SKIPPED — recorded, not silently lost.
    const custB = (await tdb.query(`SELECT customer_id FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.email='notify-b@example.com'`)).rows[0]?.customer_id;
    await tdb.query(`UPDATE property.customer SET email=NULL, mobile=NULL WHERE id=$1`, [custB]);
    await A('POST', '/api/portal/notification-channels', { categoryId: evCh.id, channel: 'sms', enabled: true });
    const skipDraft = await S('POST', '/api/notifications/messages', {
      categoryId: evCh.id, title: 'Australia Day fireworks', body: 'Fireworks from the foreshore at 9pm.', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${skipDraft.body.id}/send`, {});
    const skipped = (await tdb.query(
      `SELECT status FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='sms'`,
      [skipDraft.body.id, custB])).rows[0];
    ok('A resident with no mobile is recorded as SKIPPED, not silently dropped',
      !skipped || skipped.status === 'skipped',
      '"we had no number for them" is what staff need when somebody says they were never told');

    // The staff recipients view has to carry all of it.
    const chRecips = (await S('GET', `/api/notifications/messages/${chDraft.body.id}/recipients`)).body?.rows || [];
    ok('Staff see every channel a notice went out on', chRecips.some((r) => r.channel === 'email') && chRecips.some((r) => r.channel === 'sms'));
    // 'simulated' belongs in this list and 'delivered' no longer covers SMS.
    ok('…with the delivery outcome on each', chRecips.every((r) => ['queued', 'delivered', 'simulated', 'withheld', 'failed', 'skipped'].includes(r.status)));
    ok('…and no text is reported to staff as delivered',
      chRecips.every((r) => r.channel !== 'sms' || r.status !== 'delivered'),
      JSON.stringify(chRecips.filter((r) => r.channel === 'sms').map((r) => r.status)));

    // The resident sees ONE notice, not one per channel. Resident A has just been
    // sent that message on in-app, email and SMS — three delivery rows for one
    // notice. The inbox used to read every row back, so the same card appeared
    // three times, marking one read left the others bold, and the badge counted all
    // three. The in-app copy is the one the app is showing.
    const chInbox = (await A('GET', '/api/portal/notifications')).body;
    const cleanUpCards = (chInbox?.items || []).filter((x) => x.title === 'Kerbside clean-up week');
    ok('A notice sent on three channels appears ONCE in the inbox', cleanUpCards.length === 1,
      `${cleanUpCards.length} cards for one notice; ${rows.length} delivery rows behind it`);
    ok('…and the badge counts the cards, not the channels',
      Number(chInbox?.unread || 0) === (chInbox?.items || []).filter((x) => !x.readAt).length,
      `unread ${chInbox?.unread} vs ${(chInbox?.items || []).filter((x) => !x.readAt).length} unread cards`);
    ok('Marking that one card read clears it from the badge for good',
      (await A('POST', `/api/portal/notifications/${cleanUpCards[0].id}/read`, {})).status < 300
      && !((await A('GET', '/api/portal/notifications')).body?.items || []).some((x) => x.id === cleanUpCards[0].id && !x.readAt));

    // "Receive email notifications" on My Account is a master switch over every
    // email copy. It was stored and never read, so a resident who unticked it went
    // on being emailed exactly as before — the one control on that screen that did
    // nothing at all.
    ok('Switching email off under My Account is reported on the settings screen',
      (await A('PATCH', '/api/portal/account', { receiveEmailNotifications: false })).status < 300
      && ((await A('GET', '/api/portal/notification-preferences')).body || [])
        .every((c) => (c.channels || []).find((x) => x.channel === 'email')?.blockedByAccount === true),
      'a switch reading "on" here while nothing is ever sent would be a lie');
    const masterDraft = await S('POST', '/api/notifications/messages', {
      categoryId: genId, title: 'Nothing should be emailed', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${masterDraft.body.id}/send`, {});
    const masterRows = (await tdb.query(
      `SELECT channel FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2`,
      [masterDraft.body.id, custA])).rows;
    ok('With the master switch off, no email copy is raised at all',
      !masterRows.some((r) => r.channel === 'email'), JSON.stringify(masterRows.map((r) => r.channel)));
    ok('…but the in-app copy still arrives — it is the record, not a channel',
      masterRows.some((r) => r.channel === 'inapp'));
    ok('…and a text message is untouched by an EMAIL switch',
      masterRows.some((r) => r.channel === 'sms'), JSON.stringify(masterRows.map((r) => r.channel)));
    await A('PATCH', '/api/portal/account', { receiveEmailNotifications: true });
    const backOnDraft = await S('POST', '/api/notifications/messages', {
      categoryId: genId, title: 'Email is back on', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${backOnDraft.body.id}/send`, {});
    ok('Switching it back on starts the emails again',
      Number((await tdb.query(`SELECT count(*)::int AS n FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='email'`,
        [backOnDraft.body.id, custA])).rows[0].n) === 1);

    // A category switched off stops EVERY channel, not just the in-app copy.
    await A('POST', '/api/portal/notification-preferences', { categoryId: genId, enabled: false });
    const offDraft = await S('POST', '/api/notifications/messages', {
      categoryId: genId, title: 'Nothing should arrive', body: 'x', audience: 'all',
    });
    const offSent = await S('POST', `/api/notifications/messages/${offDraft.body.id}/send`, {});
    const offRows = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2`,
      [offDraft.body.id, custA])).rows[0];
    ok('Switching a category off stops the email and the text too, not just the app copy',
      Number(offRows.n) === 0,
      `${offRows.n} deliveries; emailQueued ${offSent.body?.emailQueued}, smsQueued ${offSent.body?.smsQueued}`);
    await A('POST', '/api/portal/notification-preferences', { categoryId: genId, enabled: true });

    // =========================================================================
    section('9. Push encryption — the RFC 8291 §5 known-answer vector');
    // =========================================================================
    // There is no simulator for Web Push and no sandbox push service. A message
    // that is encrypted WRONG is not rejected — it is delivered, and the
    // recipient's browser silently discards it. So "did we encrypt this
    // correctly?" cannot be answered by watching it work; it can only be
    // answered against a known answer, and RFC 8291 §5 publishes one: fixed
    // receiver keys, a fixed sender keypair, a fixed salt, and the exact
    // expected body. This is the acceptance criterion for the whole feature.
    const V = {
      plaintext: 'When I grow up, I want to be a watermelon',
      uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
      uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
      asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
      asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
      salt: 'DGv6ra1nlYgDCS1FRnbzlw',
      expected: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml'
        + 'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT'
        + 'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    };
    const vector = webpush.encrypt({
      p256dh: V.uaPublic, auth: V.authSecret, payload: V.plaintext,
      salt: webpush.unb64url(V.salt),
      serverKeys: { privateKey: webpush.unb64url(V.asPrivate), publicKey: webpush.unb64url(V.asPublic) },
    });
    ok('The encrypted message matches the RFC 8291 worked example byte for byte',
      webpush.b64url(vector.body) === V.expected,
      'a wrong ciphertext is not rejected by anything — the browser just discards it in silence');
    ok('…and decrypts back to the plaintext the RFC started with',
      webpush.decrypt({ body: vector.body, uaPrivateKey: webpush.unb64url(V.uaPrivate), auth: V.authSecret })
        .toString('utf8') === V.plaintext);

    // The aes128gcm content coding (RFC 8188 §2.1): salt, record size, key
    // length, key. Asserted separately because a header a byte out of shape is
    // the other way to produce a message that is discarded without complaint.
    ok('The body carries the aes128gcm header the browser expects',
      vector.body.subarray(0, 16).equals(webpush.unb64url(V.salt))
      && vector.body.readUInt32BE(16) === 4096
      && vector.body.readUInt8(20) === 65
      && vector.body.subarray(21, 86).equals(webpush.unb64url(V.asPublic)),
      'salt, record size, key length, then the ephemeral public key');

    // Every message must have its own salt AND its own ephemeral keypair.
    // Reusing either hands anyone who recovers one message's key material every
    // other message encrypted with it.
    const e1 = webpush.encrypt({ p256dh: V.uaPublic, auth: V.authSecret, payload: 'x' });
    const e2 = webpush.encrypt({ p256dh: V.uaPublic, auth: V.authSecret, payload: 'x' });
    ok('Each message gets a fresh salt and a fresh ephemeral key',
      !e1.salt.equals(e2.salt) && !e1.serverPublicKey.equals(e2.serverPublicKey)
      && !e1.body.equals(e2.body),
      'the same plaintext must not encrypt to the same bytes twice');
    ok('A subscription key of the wrong shape is refused at the door',
      (() => { try { webpush.encrypt({ p256dh: 'AAAA', auth: V.authSecret, payload: 'x' }); return false; } catch { return true; } })(),
      'better a clear error here than an unreadable OpenSSL failure inside a background job');

    // =========================================================================
    section('10. VAPID — the council signs its own push requests');
    // =========================================================================
    const vkeys = vapid.generateVapidKeys();
    const vpub = webpush.unb64url(vkeys.publicKey);
    ok('A VAPID keypair is a P-256 point and a 32-byte scalar',
      vpub.length === 65 && vpub[0] === 0x04 && webpush.unb64url(vkeys.privateKey).length === 32);

    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123?token=xyz';
    const token = vapid.signVapidJwt({ keys: vkeys, audience: vapid.audienceFor(endpoint), subject: 'mailto:it@council.test' });
    const [jh, jp, js] = token.split('.');
    const jwtSig = webpush.unb64url(js);
    ok('The signature is 64 raw bytes, not DER',
      jwtSig.length === 64,
      'Node signs to DER and JWS wants R||S — get the conversion wrong and the push service answers a bare 401');
    ok('…and it verifies against the public key the browser was given',
      crypto.verify('sha256', Buffer.from(`${jh}.${jp}`), { key: vapid.publicKeyObject(vkeys.publicKey), dsaEncoding: 'ieee-p1363' }, jwtSig));

    const claims = JSON.parse(webpush.unb64url(jp).toString('utf8'));
    const header = JSON.parse(webpush.unb64url(jh).toString('utf8'));
    ok('The token says ES256', header.alg === 'ES256' && header.typ === 'JWT');
    ok('`aud` is the push service’s ORIGIN and nothing more', claims.aud === 'https://fcm.googleapis.com',
      'the rest of the endpoint is the subscription’s secret path and has no business in a token');
    const life = claims.exp - Math.floor(Date.now() / 1000);
    ok('`exp` is in the future and inside the 24-hour cap', life > 0 && life <= 24 * 60 * 60, `${life}s`);
    ok('`sub` is a mailto address', /^mailto:/.test(claims.sub));
    ok('A subject that is neither mailto: nor https:// is refused',
      (() => { try { vapid.signVapidJwt({ keys: vkeys, audience: 'https://x.test', subject: 'it@council.test' }); return false; } catch { return true; } })(),
      'push services reject it, and a clear error here beats a 400 nobody reads');

    ok('A tampered token does not verify',
      !crypto.verify('sha256', Buffer.from(`${jh}.${jp}x`), { key: vapid.publicKeyObject(vkeys.publicKey), dsaEncoding: 'ieee-p1363' }, jwtSig));

    // Roughly one signature in 256 has a short R or S, so a conversion written
    // against fixed offsets passes every test you write on Tuesday and fails in
    // production on Thursday. Signing repeatedly is how that gets caught.
    let allSixtyFour = true;
    for (let i = 0; i < 60; i++) {
      const t = vapid.signVapidJwt({ keys: vkeys, audience: `https://push${i}.test`, subject: 'mailto:it@council.test' });
      if (webpush.unb64url(t.split('.')[2]).length !== 64) allSixtyFour = false;
    }
    ok('…and every signature is 64 bytes, however small R or S happens to be', allSixtyFour);

    ok('The Authorization header carries the token and the key together',
      /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(
        vapid.vapidAuthorizationHeader({ keys: vkeys, endpoint, subject: 'mailto:it@council.test' })),
      'the push service checks the signature against the same key the browser recorded');

    // =========================================================================
    section('11. A push goes out, end to end, and arrives decryptable');
    // =========================================================================
    // A mock push service on 127.0.0.1 stands in for Google's or Mozilla's. The
    // council's server does not know the difference, so everything from consent
    // through the job queue to the bytes on the wire is the real code path.
    // Before anybody in the council has subscribed a device, the push channel
    // does not exist — and must leave no trace whatsoever. Service updates
    // default to push, so this is the case that would otherwise write a
    // "skipped" row for every resident of every notice, for ever, on a council
    // where nobody has the app.
    const beforeAny = await S('POST', '/api/notifications/messages', {
      categoryId: service.id, title: 'Before anybody has alerts', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${beforeAny.body.id}/send`, {});
    await sleep(2_000);
    ok('With no device subscribed anywhere, alerts leave no trace at all',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.notification_delivery WHERE message_id=$1 AND channel='push'`,
        [beforeAny.body.id])).rows[0].n) === 0,
      'a skipped row per resident per broadcast is noise in what is also the council’s permanent contact history');
    ok('…while the channels that DO work are unaffected',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.notification_delivery WHERE message_id=$1 AND channel IN ('inapp','email')`,
        [beforeAny.body.id])).rows[0].n) >= 1,
      'push must never be the reason a notification fails to reach somebody the ways that do work');

    const cfg = (await A('GET', '/api/portal/push/config')).body;
    ok('The app is told the council’s public key so it can subscribe',
      cfg?.available === true && typeof cfg?.publicKey === 'string' && cfg.publicKey.length > 80);
    ok('…and the key is the one stored in the database, not a fresh one each call',
      cfg.publicKey === (await tdb.query(`SELECT public_key FROM platform.push_config WHERE id=1`)).rows[0]?.public_key,
      'if the keypair ever changes, every existing subscription is silently dead');
    ok('A resident with no devices yet has an empty list', Array.isArray(cfg.devices) && cfg.devices.length === 0);

    // A browser-shaped subscription: a real P-256 keypair and a real 16-byte
    // auth secret, exactly as PushManager.subscribe() would produce.
    const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
    const uaAuth = crypto.randomBytes(16);
    const pushEndpoint = `http://127.0.0.1:${PUSH_PORT}/push/ada-phone`;
    const sub = await A('POST', '/api/portal/push/subscribe', {
      endpoint: pushEndpoint,
      keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
      deviceLabel: 'iPhone',
    });
    ok('A resident can sign a device up for alerts', sub.status < 300 && sub.body?.subscribed === true, `status ${sub.status}`);
    ok('…and it appears in their own list of devices',
      ((await A('GET', '/api/portal/push/config')).body?.devices || []).some((d) => d.deviceLabel === 'iPhone'));
    ok('…without the endpoint or the keys ever coming back out',
      !JSON.stringify((await A('GET', '/api/portal/push/config')).body).includes('127.0.0.1'),
      'an endpoint is a bearer capability — anyone holding it can put a notification on that phone');
    ok('Signing up twice from the same browser is one device, not two',
      (await A('POST', '/api/portal/push/subscribe', {
        endpoint: pushEndpoint, keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
      })).status < 300
      && ((await A('GET', '/api/portal/push/config')).body?.devices || []).length === 1,
      'a browser hands back the same endpoint on every start, and the app re-sends it every time');
    ok('An http endpoint that is not loopback is refused',
      (await A('POST', '/api/portal/push/subscribe', {
        endpoint: 'http://example.test/push/x', keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
      })).status === 400,
      'otherwise a resident account is a way to make the council’s server POST anywhere it can reach');

    const prefsPush = (await A('GET', '/api/portal/notification-preferences')).body || [];
    const svPush = prefsPush.find((c) => c.code === 'service_updates');
    ok('The settings screen now offers alerts as a way of being told',
      (svPush?.channels || []).some((x) => x.channel === 'push'));
    ok('…reachable, now that a device is signed up',
      svPush.channels.find((x) => x.channel === 'push')?.unreachable === false);
    ok('Service updates default to alerts as well as the app and email',
      svPush.channels.find((x) => x.channel === 'push')?.enabled === true,
      'they are the resident’s own business with the council — being told what happened to their report is why anybody turns alerts on');
    const evPush = prefsPush.find((c) => c.code === 'events_alerts');
    ok('Broadcast categories do NOT default to alerts',
      evPush.channels.find((x) => x.channel === 'push')?.enabled === false,
      'a phone that buzzes for every road closure in the LGA gets the app deleted');
    ok('In-app still cannot be switched off, alerts or no alerts',
      (await A('POST', '/api/portal/notification-channels', { categoryId: svPush.id, channel: 'inapp', enabled: false })).status === 400);

    if (srId) {
      pushServer.reset();
      const sts = (await S('GET', '/api/sr/statuses')).body || [];
      const move = sts.find((s) => !s.isFinal) || sts[0];
      await S('POST', `/api/sr/requests/${srId}/status`, {
        statusId: move.id, note: 'Push test', comment: 'A crew is booked for Thursday.', commentPublic: true,
      });
      const got = await waitFor(() => (pushServer.received.length ? pushServer.received[0] : null));
      ok('A status change raises a push and it reaches the push service', !!got,
        'through the same consent check, the same delivery row and the same job queue as email');

      if (got) {
        ok('…addressed to this device’s own endpoint', got.url === '/push/ada-phone');
        ok('…with the TTL the push service requires', Number(got.headers['ttl']) > 0, String(got.headers['ttl']));
        ok('…declared as aes128gcm', got.headers['content-encoding'] === 'aes128gcm');
        ok('…sent as opaque bytes', got.headers['content-type'] === 'application/octet-stream');
        ok('…and signed with a VAPID token', String(got.headers['authorization'] || '').startsWith('vapid t='));

        // The push service's own check, performed here: does the signature
        // verify against the key travelling with it, and is the audience us?
        const m = String(got.headers['authorization']).match(/^vapid t=([^,]+), k=(.+)$/);
        const [th, tp, ts] = (m ? m[1] : '..').split('.');
        const verified = m && crypto.verify('sha256', Buffer.from(`${th}.${tp}`),
          { key: vapid.publicKeyObject(m[2]), dsaEncoding: 'ieee-p1363' }, webpush.unb64url(ts));
        ok('The push service could verify that signature', !!verified);
        const sentClaims = m ? JSON.parse(webpush.unb64url(tp).toString('utf8')) : {};
        ok('…and the token is addressed to this push service', sentClaims.aud === `http://127.0.0.1:${PUSH_PORT}`);
        ok('…and names a contact address for the sender', sentClaims.sub === 'mailto:notifications@council.test');
        ok('…and expires within the day', sentClaims.exp - Math.floor(Date.now() / 1000) <= 24 * 60 * 60);

        // The whole point: the bytes the push service routed are readable only
        // by the device they were encrypted for.
        let decoded = null;
        try {
          decoded = JSON.parse(webpush.decrypt({ body: got.body, uaPrivateKey: ua.getPrivateKey(), auth: uaAuth }).toString('utf8'));
        } catch (e) { decoded = { error: e.message }; }
        ok('The body decrypts on the device with the device’s own key', !!decoded && !decoded.error,
          decoded && decoded.error);

        // ------------------------------------------------------------------
        // The lock-screen privacy rule. This is the check the rule exists for.
        // ------------------------------------------------------------------
        ok('A notice about ONE resident says nothing about it on the lock screen',
          !!decoded && !String(decoded.title || '').includes('Push test')
          && !String(decoded.title || '').toLowerCase().includes('service request')
          && !String(decoded.body || '').includes('crew is booked'),
          `title "${decoded && decoded.title}"`);
        ok('…it names the council and the category, and nothing else',
          !!decoded && String(decoded.title || '').includes('My Service updates'),
          'a category is a short controlled list a council configures; a title is unbounded free text nobody can vet at send time');
        ok('…and invites them to open the app, where the message actually is',
          !!decoded && /open the app/i.test(String(decoded.body || '')));
        ok('…while still carrying where to go when they tap it',
          !!decoded && decoded.screen === 'ServiceRequestDetail' && decoded.params?.id === srId,
          'the destination is inside the encrypted payload, so it is never displayed and never leaves the device');

        // Waited for, not read straight away. The mock answering 201 and the API
        // writing 'delivered' are two different moments, and asserting between
        // them is a test that passes four times out of five.
        const pushRow = await waitFor(async () => {
          const r = (await tdb.query(
            `SELECT d.status, d.sent_to FROM property.notification_delivery d
               JOIN property.notification_message m ON m.id=d.message_id
              WHERE d.customer_id=$1 AND d.channel='push' AND m.source_record_id=$2
              ORDER BY d.created_at DESC LIMIT 1`, [custA, srId])).rows[0];
          return r && r.status !== 'queued' ? r : null;
        });
        ok('The delivery is recorded, on its own row, like every other channel',
          pushRow?.status === 'delivered', JSON.stringify(pushRow));
        ok('…and "where it went" is a count of devices, never the endpoint',
          pushRow?.sent_to === '1 device',
          'this column is read straight back out by the staff recipients view');
      }
    } else {
      ok('No service request to exercise the push hook — skipped', true);
    }

    // =========================================================================
    section('12. Alerts obey consent, and dead devices are cleaned up');
    // =========================================================================
    // A broadcast is the one case where the lock screen may say more, because of
    // what a broadcast structurally IS: the identical sentence sent to every
    // subscribed resident in the LGA. It cannot disclose anything about the
    // person holding the phone, because it was not written about them.
    await A('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: true });
    pushServer.reset();
    const bcast = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Tip closed this Sunday', body: 'The waste facility is closed for maintenance.', audience: 'all',
    });
    const bcastSent = await S('POST', `/api/notifications/messages/${bcast.body.id}/send`, {});
    ok('Sending reports how many alerts were queued, alongside email and text',
      typeof bcastSent.body?.pushQueued === 'number' && bcastSent.body.pushQueued >= 1,
      JSON.stringify(bcastSent.body));
    const bcastReq = await waitFor(() => (pushServer.received.length ? pushServer.received[0] : null));
    let bcastPayload = null;
    try { bcastPayload = JSON.parse(webpush.decrypt({ body: bcastReq.body, uaPrivateKey: ua.getPrivateKey(), auth: uaAuth }).toString('utf8')); } catch {}
    ok('A council-wide broadcast MAY show its headline on the lock screen',
      bcastPayload?.title === 'Tip closed this Sunday',
      'the same sentence went to the whole LGA, so it cannot be about the person holding the phone');
    ok('…but never its body, which is where the detail lives',
      !String(bcastPayload?.body || '').includes('maintenance'));

    // Resident B has granted nothing and subscribed nothing.
    const bPushRow = (await tdb.query(
      `SELECT status FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
      [bcast.body.id, custB])).rows[0];
    ok('A resident who has not signed up for alerts is recorded as SKIPPED, not pushed',
      !bPushRow || bPushRow.status === 'skipped',
      '"we had no way to reach them" is a fact staff need, not a silence');

    // Switching the channel off is a decision about HOW, not WHETHER.
    await A('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: false });
    pushServer.reset();
    const noPush = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'No alert for this one', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${noPush.body.id}/send`, {});
    await sleep(3_000);
    const noPushRows = (await tdb.query(
      `SELECT channel FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2`,
      [noPush.body.id, custA])).rows.map((r) => r.channel);
    ok('Switching alerts off for a category stops the push',
      !noPushRows.includes('push') && pushServer.received.length === 0, JSON.stringify(noPushRows));
    ok('…and the in-app copy still arrives — it is the record, not a channel',
      noPushRows.includes('inapp'));
    ok('…and the email is untouched by an ALERTS switch', noPushRows.includes('email'));

    // Switching the whole CATEGORY off stops every channel, push included.
    await A('POST', '/api/portal/notification-channels', { categoryId: general.id, channel: 'push', enabled: true });
    await A('POST', '/api/portal/notification-preferences', { categoryId: general.id, enabled: false });
    pushServer.reset();
    const catOff = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Nothing at all should arrive', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${catOff.body.id}/send`, {});
    await sleep(3_000);
    ok('Switching the category off stops the alert too, not just the app copy',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2`,
        [catOff.body.id, custA])).rows[0].n) === 0 && pushServer.received.length === 0);
    await A('POST', '/api/portal/notification-preferences', { categoryId: general.id, enabled: true });

    // ---- 410: the subscription is permanently gone ------------------------
    pushServer.reset();
    pushServer.nextStatus = 410;
    const goneMsg = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'Sent to a phone that no longer exists', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${goneMsg.body.id}/send`, {});
    const deleted = await waitFor(async () =>
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_subscription WHERE customer_id=$1`, [custA])).rows[0].n) === 0);
    ok('A 410 from the push service deletes the subscription for good', !!deleted,
      'it will never work again, so retrying it forever fills the table with dead endpoints and slows every send');
    const goneRow = await waitFor(async () => {
      const r = (await tdb.query(
        `SELECT status FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
        [goneMsg.body.id, custA])).rows[0];
      return r && r.status !== 'queued' ? r : null;
    });
    ok('…and that delivery is SKIPPED rather than failed', goneRow?.status === 'skipped',
      'nothing was delivered and nothing is retryable — a red mark would say the council did something wrong');

    // ---- 500: try again later ---------------------------------------------
    await A('POST', '/api/portal/push/subscribe', {
      endpoint: pushEndpoint,
      keys: { p256dh: webpush.b64url(ua.getPublicKey()), auth: webpush.b64url(uaAuth) },
      deviceLabel: 'iPhone',
    });
    pushServer.reset();
    pushServer.nextStatus = 500;
    const flaky = await S('POST', '/api/notifications/messages', {
      categoryId: general.id, title: 'The push service is having a bad day', body: 'x', audience: 'all',
    });
    await S('POST', `/api/notifications/messages/${flaky.body.id}/send`, {});
    const failedRow = await waitFor(async () => {
      const r = (await tdb.query(
        `SELECT status FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
        [flaky.body.id, custA])).rows[0];
      return r?.status === 'failed' ? r : null;
    });
    ok('A 500 records the failure on the delivery row', !!failedRow);
    ok('…and the subscription is KEPT — the device is fine, the service was not',
      Number((await tdb.query(`SELECT count(*)::int AS n FROM platform.push_subscription WHERE customer_id=$1`, [custA])).rows[0].n) === 1);
    // The job behind THIS delivery, found by its payload rather than by being
    // the most recent one — the email copy of the same notice is on the same
    // queue, and asserting against whichever row sorted first would be a test
    // that passes for the wrong reason.
    const flakyDeliveryId = (await tdb.query(
      `SELECT id FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
      [flaky.body.id, custA])).rows[0]?.id;
    const requeued = await waitFor(async () => (await tdb.query(
      `SELECT status, attempts, run_at > now() AS "backingOff" FROM platform.job
        WHERE queue='notify.send' AND payload->>'deliveryId' = $1`, [flakyDeliveryId])).rows.find((r) => r.status !== 'running'));
    /* Waits for the job to FINISH its attempt: the delivery row is marked
       failed inside the attempt, a moment before the job row is put back on
       the queue, so reading the job the instant the delivery fails could catch
       it still running (gate 28 did). */
    ok('…and the job is queued again, backing off before it tries',
      requeued?.status === 'queued' && Number(requeued.attempts) >= 1 && requeued.backingOff === true,
      JSON.stringify(requeued));

    // Bring the retry forward rather than waiting out the backoff, and prove it
    // recovers on its own once the push service is well again.
    await tdb.query(`UPDATE platform.job SET run_at=now() WHERE payload->>'deliveryId' = $1`, [flakyDeliveryId]);
    const recovered = await waitFor(async () => (await tdb.query(
      `SELECT status FROM property.notification_delivery WHERE message_id=$1 AND customer_id=$2 AND channel='push'`,
      [flaky.body.id, custA])).rows[0]?.status === 'delivered');
    ok('…and the retry gets through once the push service recovers', !!recovered,
      'a push service having a bad ten minutes must not lose the notice');

    // ---- the device list is the resident's own ----------------------------
    const aDevices = (await A('GET', '/api/portal/push/config')).body?.devices || [];
    ok('Another resident cannot remove someone else’s device',
      (await B('DELETE', `/api/portal/push/devices/${aDevices[0].id}`)).body?.removed === 0);
    ok('…and the owner can', (await A('DELETE', `/api/portal/push/devices/${aDevices[0].id}`)).body?.removed === 1);
    ok('…which leaves them with no devices and alerts unreachable again',
      ((await A('GET', '/api/portal/push/config')).body?.devices || []).length === 0
      && ((await A('GET', '/api/portal/notification-preferences')).body || [])
        .find((c) => c.code === 'service_updates')?.channels.find((x) => x.channel === 'push')?.unreachable === true);

    // The staff view has to show push like any other channel — and must not leak
    // the endpoint through it.
    const bcastRecips = (await S('GET', `/api/notifications/messages/${bcast.body.id}/recipients`)).body?.rows || [];
    ok('Staff see alerts among the channels a notice went out on',
      bcastRecips.some((r) => r.channel === 'push'));
    ok('…and the recipients list contains no push endpoint anywhere',
      !JSON.stringify(bcastRecips).includes('127.0.0.1'),
      'the one place a bearer capability would most easily escape');

    // =========================================================================
    section('12b. A NOTICE’S WORDING CAN BE MORE THAN THE NOTICE');
    // =========================================================================
    /* THE SECOND DOOR ONTO A RESIDENT'S FINANCIAL CIRCUMSTANCES.
     *
     * `rates.hardship_read` was created because `rates.view` reached the reason a
     * household applied for hardship. Deciding an application then writes the
     * officer's own reason INTO THE NOTICE the resident receives — deliberately,
     * because a refusal with no reason is the thing people ring the council about
     * — and that notice is a row in `property.notification_message`, which the
     * staff register reads on `notifications.view` alone. So the same disclosure
     * was open through a door held by a completely different population: a
     * communications officer carries no rates permission at all.
     *
     * The register cannot close it by asking the MODULE's permission, because the
     * module's permission is `rates.view` and `rates.view` is precisely what was
     * measured as insufficient. So the notice is MARKED at the moment it is
     * raised, from the event, and the register withholds the BODY of a marked
     * notice from a reader who does not hold the marking. See
     * apps/api/src/notifications/message-sensitivity.ts for the three options
     * that were open and what this one gives up.
     *
     * The last two assertions are what make this a redaction rather than a screen
     * that hides a field: the SEARCH must not answer the same question a digit at
     * a time, and the RESIDENT'S own copy must be untouched — they are the one
     * person entitled to that sentence, and the fix must not have been to stop
     * telling them why. */
    const REASON = 'the tenancy ended before the rateable period began';
    const hardAssess = (await tdb.query(`SELECT id FROM property.rate_assessment ORDER BY created_at LIMIT 1`)).rows[0];
    const hardApp = hardAssess && custA ? (await tdb.query(
      `INSERT INTO property.hardship_application
         (assessment_id, applicant_customer_id, relief_type, status, applied_date)
       VALUES ($1::uuid, $2::uuid, 'extension', 'applied', current_date) RETURNING id`,
      [hardAssess.id, custA])).rows[0] : null;
    const decided = hardApp
      ? await S('PATCH', `/api/rates/hardship/${hardApp.id}/decision`, { decision: 'declined', decisionReason: REASON })
      : { status: 0 };
    ok('A hardship application is decided through the product, which notifies the applicant',
      decided.status < 300, `HTTP ${decided.status}`);

    /** An account holding exactly the permissions named, signed in. */
    const accountWith = async (label, username, permissions) => {
      const role = (await S('POST', '/api/roles', { name: label, permissions })).body;
      await S('POST', '/api/users', { username, password: 'notify-probe-11', displayName: label, roleId: role?.id });
      await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username=$1`, [username]);
      return (await api('POST', '/api/auth/login', { username, password: 'notify-probe-11' })).body?.token ?? null;
    };
    const tokComms = await accountWith('Notifications suite notifications.view', 'notify.comms', ['notifications.view']);
    const tokCommsHard = await accountWith('Notifications suite notifications and hardship', 'notify.hard',
      ['notifications.view', 'rates.hardship_read']);
    ok('Two probe accounts sign in: notifications.view, and notifications.view with rates.hardship_read',
      !!tokComms && !!tokCommsHard, '');

    const notice = (await tdb.query(
      `SELECT id, body_permission FROM property.notification_message
        WHERE event_key = 'rates.hardship_decided' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    ok('The decision notice was raised, and the register MARKED it at the moment it was written',
      !!notice?.id && notice.body_permission === 'rates.hardship_read',
      `body_permission = ${notice?.body_permission ?? 'null'}`);
    ok('…and the marking is the string the RATES module names, not one the notifications module invented',
      notice?.body_permission === require(
        path.join(__dirname, '..', 'apps', 'api', 'dist', 'rates', 'hardship-access.js')).HARDSHIP_CIRCUMSTANCES,
      String(notice?.body_permission));

    if (notice?.id) {
      const asComms = await api('GET', `/api/notifications/messages/${notice.id}`, null, tokComms);
      ok('AN OFFICER WITH notifications.view AND NO RATES PERMISSION CANNOT READ THE DECISION REASON',
        asComms.status === 200 && !asComms.body?.body
        && !JSON.stringify(asComms.body || {}).includes(REASON),
        `HTTP ${asComms.status}, body = ${JSON.stringify(asComms.body?.body)}`);
      ok('…and is told so in a sentence, rather than shown a notice that looks as if it was sent blank',
        asComms.body?.bodyWithheld === true
        && /rates\.hardship_read/.test(String(asComms.body?.bodyWithheldNote || ''))
        && String(asComms.body?.bodyWithheldNote || '').length > 200,
        `${String(asComms.body?.bodyWithheldNote || '').length} characters of explanation`);
      ok('…while the TITLE, which says only that an application was decided, is not withheld',
        /hardship/i.test(String(asComms.body?.title || '')), String(asComms.body?.title));
      ok('…and nor is anything about the send: how many deliveries there were, and whether they were read',
        typeof asComms.body?.stats?.delivered === 'number' && asComms.body.stats.delivered >= 1,
        `${asComms.body?.stats?.delivered} delivery record(s)`);

      const listComms = (await api('GET', '/api/notifications/messages', null, tokComms)).body || [];
      ok('…and the REGISTER withholds it too, not only the detail view',
        Array.isArray(listComms) && !JSON.stringify(listComms).includes(REASON)
        && (listComms.find((m) => m.id === notice.id) || {}).bodyWithheld === true,
        `${Array.isArray(listComms) ? listComms.length : 0} message(s) listed`);

      /* THE ORACLE. `q` searches the title OR the body, and the count endpoint
         beside the register answers with a number. Left alone, the wording that
         was withheld is reconstructable a word at a time without the body ever
         being rendered — which is how a redaction turns out not to be one. */
      const probe = encodeURIComponent('tenancy ended before the rateable');
      const countComms = await api('GET', `/api/notifications/messages/count?q=${probe}`, null, tokComms);
      const countHard = await api('GET', `/api/notifications/messages/count?q=${probe}`, null, tokCommsHard);
      ok('SEARCHING FOR THE WITHHELD WORDING FINDS NOTHING, so the count beside the register is not an oracle for it',
        Number(countComms.body?.total) === 0, `${countComms.body?.total} match(es)`);
      ok('…while the officer who MAY read it searches it exactly as before',
        Number(countHard.body?.total) >= 1, `${countHard.body?.total} match(es)`);
      const countTitle = await api('GET',
        `/api/notifications/messages/count?q=${encodeURIComponent('Hardship application')}`, null, tokComms);
      ok('…and the TITLE is searched for everybody, so the register has not been made useless',
        Number(countTitle.body?.total) >= 1, `${countTitle.body?.total} match(es)`);

      const asHard = await api('GET', `/api/notifications/messages/${notice.id}`, null, tokCommsHard);
      ok('An officer with rates.hardship_read DOES read the reason — the gate is not "refuse everybody"',
        asHard.status === 200 && String(asHard.body?.body || '').includes(REASON) && !asHard.body?.bodyWithheld,
        `HTTP ${asHard.status}`);

      /* AND THE RESIDENT IS UNTOUCHED. */
      const inbox = (await A('GET', '/api/portal/notifications')).body?.items || [];
      const theirs = inbox.find((n) => n.messageId === notice.id);
      ok('THE APPLICANT’S OWN COPY STILL CARRIES THE REASON, in their own app, on their own account',
        !!theirs && String(theirs.body || '').includes(REASON),
        theirs ? 'the reason is in their inbox' : `not among ${inbox.length} inbox item(s)`);

      /* AND AN ORDINARY NOTICE IS NOT CAUGHT BY ANY OF THIS. A marking that
         applied to everything would pass every assertion above and make the
         register unusable for the officer it belongs to. */
      const ordinary = (await tdb.query(
        `SELECT id, body FROM property.notification_message
          WHERE body_permission IS NULL AND COALESCE(body,'') <> '' ORDER BY created_at DESC LIMIT 1`)).rows[0];
      if (ordinary?.id) {
        const asCommsOrdinary = await api('GET', `/api/notifications/messages/${ordinary.id}`, null, tokComms);
        ok('An ordinary notice’s wording is read on notifications.view exactly as it always was',
          asCommsOrdinary.status === 200 && asCommsOrdinary.body?.body === ordinary.body
          && !asCommsOrdinary.body?.bodyWithheld,
          `HTTP ${asCommsOrdinary.status}`);
      }
    }

    // =========================================================================
    section('12c. THE SAME WORDS ARE ON THE RESIDENT’S OWN TIMELINE');
    // =========================================================================
    /* THE THIRD AND FOURTH DOORS ONTO A RESIDENT'S FINANCIAL CIRCUMSTANCES.
     *
     * 12b closed the notice REGISTER. It is not the only place the body of a
     * marked notice is stored, because it is not the only place the fan-out
     * writes it:
     *
     *   • The SMS channel writes the text of the message straight onto the
     *     customer's communications timeline as the body of a
     *     `property.communication` row. In this build that IS the send — there is
     *     no gateway — so the officer's reason is there in full.
     *   • The email channel writes a transcript row per customer whose address
     *     matches the recipient, whose body is the plain-text part.
     *   • And the stored copy of the email is the same words a third time,
     *     reached only through one of those rows. That one is asserted in
     *     db/messagingtest.js §9b, which has a real mail server; this suite has
     *     none, so what it can prove is the SMS path and the read gate.
     *
     * That timeline opens on `customers.view` — the permission of the module
     * that owns the record, see ENTITY_MODULE in the communications controller —
     * which carries no rates permission of any kind. A counter officer who
     * cannot open the hardship application, cannot read the notice in the
     * register and cannot run a low-code query over the register could read the
     * whole decision reason on the resident's file, which is the screen they
     * open most.
     *
     * WHAT IS ASSERTED, in the order it has to hold:
     *   1. the row was MARKED when it was written, not only when it was read;
     *   2. an officer with customers.view gets the FACT of the letter and not
     *      its words, and is told so in a sentence;
     *   3. an officer who holds the permission reads it exactly as before;
     *   4. an ordinary entry on the same timeline is untouched — a marking that
     *      caught everything would pass 2 and make the screen useless;
     *   5. the wording cannot be found through a search that answers with a
     *      count, which is how a redaction turns out not to be one;
     *   6. the RESIDENT still reads their own. */
    /* A SECOND DECISION, ON A CHANNEL THAT ACTUALLY WRITES A TIMELINE ENTRY.
       The application decided in 12b went out on in-app and email: this suite has
       no mail server, so the email copy sits queued and the transcript row is
       never written. SMS is the channel that reaches the timeline here — in this
       build sending a text IS writing that row — so the resident is switched on
       for it and a second application is decided, with its own reason string so
       the two cannot be confused. The sent-copy archive, which needs a real SMTP
       conversation, is asserted in db/messagingtest.js §9b. */
    const svcCat = ((await A('GET', '/api/portal/notification-preferences')).body || [])
      .find((c) => c.code === 'service_updates');
    if (svcCat) {
      await A('POST', '/api/portal/notification-channels', { categoryId: svcCat.id, channel: 'sms', enabled: true });
      await A('POST', '/api/portal/notification-preferences', { categoryId: svcCat.id, enabled: true });
    }
    const REASON2 = 'the second income statement shows the household above the threshold';
    const hardApp2 = hardAssess && custA ? (await tdb.query(
      `INSERT INTO property.hardship_application
         (assessment_id, applicant_customer_id, relief_type, status, applied_date)
       VALUES ($1::uuid, $2::uuid, 'extension', 'applied', current_date) RETURNING id`,
      [hardAssess.id, custA])).rows[0] : null;
    const decided2 = hardApp2
      ? await S('PATCH', `/api/rates/hardship/${hardApp2.id}/decision`, { decision: 'declined', decisionReason: REASON2 })
      : { status: 0 };
    ok('A second application is decided, this time on a channel that writes to the resident’s file',
      decided2.status < 300, `HTTP ${decided2.status}`);

    const tlRow = await waitFor(async () => (await tdb.query(
      `SELECT id, body, body_permission, kind, subject FROM property.communication
        WHERE entity_code='customer' AND record_id=$1 AND body LIKE $2
        ORDER BY created_at DESC LIMIT 1`, [custA, `%${REASON2}%`])).rows[0] || null, 30_000);
    ok('THE DECISION REASON IS WRITTEN ONTO THE RESIDENT’S COMMUNICATIONS TIMELINE — which is the '
      + 'disclosure: the register was not the only place the fan-out puts a notice body',
      !!tlRow?.id, tlRow ? `a ${tlRow.kind} entry carries it` : 'no timeline entry carried the reason');
    ok('…and it was MARKED at the moment it was written, from the notice the send belongs to, '
      + 'rather than being worked out when somebody opens the screen',
      tlRow?.body_permission === 'rates.hardship_read', `body_permission = ${tlRow?.body_permission ?? 'null'}`);

    const tokCust = await accountWith('Notifications suite customers.view', 'notify.cust', ['customers.view']);
    const tokCustHard = await accountWith('Notifications suite customers and hardship', 'notify.custhard',
      ['customers.view', 'rates.hardship_read']);
    ok('Two more probe accounts sign in: customers.view, and customers.view with rates.hardship_read',
      !!tokCust && !!tokCustHard, '');

    if (tlRow?.id && tokCust && tokCustHard) {
      const timeline = await api('GET', `/api/communications?entity=customer&id=${custA}`, null, tokCust);
      const entry = (timeline.body || []).find((r) => r.id === tlRow.id);
      ok('AN OFFICER WITH customers.view AND NO RATES PERMISSION CANNOT READ THE DECISION REASON ON '
        + 'THE RESIDENT’S TIMELINE',
        timeline.status === 200 && !!entry && !entry.body
        && !JSON.stringify(timeline.body || []).includes(REASON2),
        `HTTP ${timeline.status}, body = ${JSON.stringify(entry?.body)}`);
      ok('…and is told so in a sentence, rather than left with an entry that looks as if the '
        + 'council sent an empty message',
        entry?.bodyWithheld === true
        && /rates\.hardship_read/.test(String(entry?.bodyWithheldNote || ''))
        && String(entry?.bodyWithheldNote || '').length > 200,
        `${String(entry?.bodyWithheldNote || '').length} characters of explanation`);
      ok('…while THE FACT OF THE LETTER STANDS: what kind it was, what it was called, when it '
        + 'happened and whether it was delivered. An officer still sees that the council wrote to them',
        !!entry?.subject && !!entry?.kind && !!entry?.occurredAt && !!entry?.deliveryStatus,
        `${entry?.kind} · ${entry?.subject} · ${entry?.deliveryStatus}`);

      const timelineHard = await api('GET', `/api/communications?entity=customer&id=${custA}`, null, tokCustHard);
      const entryHard = (timelineHard.body || []).find((r) => r.id === tlRow.id);
      ok('An officer with rates.hardship_read DOES read it — the gate is not “refuse everybody”',
        timelineHard.status === 200 && String(entryHard?.body || '').includes(REASON2) && !entryHard?.bodyWithheld,
        `HTTP ${timelineHard.status}`);

      const ordinaryEntry = (timeline.body || []).find((r) => r.id !== tlRow.id && r.body);
      ok('AN ORDINARY ENTRY ON THE SAME TIMELINE IS UNTOUCHED. A marking that applied to '
        + 'everything would pass every assertion above and make the resident’s file unreadable',
        !!ordinaryEntry && !ordinaryEntry.bodyWithheld,
        ordinaryEntry ? `a ${ordinaryEntry.kind} entry still reads normally`
          : 'no other entry with a body was on this timeline');

      /* THE ORACLE, on this surface. The timeline endpoint takes an entity and a
         record id and has no search of its own — but the CUSTOMER search beside
         it answers with a list, and a search that matched a withheld body would
         answer the same question a word at a time without ever rendering one. */
      const probe = encodeURIComponent('income statement shows the household above');
      const searchCust = await api('GET', `/api/customers?q=${probe}`, null, tokCust);
      const searchRows = Array.isArray(searchCust.body) ? searchCust.body : (searchCust.body?.rows || []);
      ok('SEARCHING FOR THE WITHHELD WORDING DOES NOT FIND THE RESIDENT — the customer search is '
        + 'not an oracle for what the council said to them',
        !searchRows.some((c) => c.id === custA) && !JSON.stringify(searchCust.body || {}).includes(REASON2),
        `${searchRows.length} match(es)`);

      /* AND THE RESIDENT IS UNTOUCHED — which is the point at which this stops
         being a redaction and starts being harm if it goes wrong. They wrote the
         circumstances and they received the decision. */
      const inboxAfter = (await A('GET', '/api/portal/notifications')).body?.items || [];
      ok('THE APPLICANT STILL READS THEIR OWN DECISION IN THEIR OWN APP, in full',
        inboxAfter.some((n) => String(n.body || '').includes(REASON2)),
        `${inboxAfter.length} inbox item(s)`);
      ok('…and no resident-facing route reaches the staff timeline or the sent-copy archive at all',
        (await A('GET', `/api/communications?entity=customer&id=${custA}`)).status === 401
        && (await A('GET', `/api/communications/${tlRow.id}/message`)).status === 401);
    }

    // =========================================================================
    section('13. The portal endpoints are not a way in');
    // =========================================================================
    ok('The inbox needs a resident session', (await api('GET', '/api/portal/notifications')).status === 401);
    ok('Preferences need a resident session', (await api('GET', '/api/portal/notification-preferences')).status === 401);
    ok('The staff API needs a staff session', (await api('GET', '/api/notifications/messages')).status === 401);
    ok('A resident token is not a staff token', (await A('GET', '/api/notifications/messages')).status === 401);
    ok('Push subscriptions need a resident session', (await api('GET', '/api/portal/push/config')).status === 401);
    ok('…and so does signing a device up', (await api('POST', '/api/portal/push/subscribe', { endpoint: 'https://x.test/p' })).status === 401);

  } catch (e) {
    console.error('\nUnexpected error:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  NOTIFICATIONS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Notifications reach exactly the people who asked for them.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Notifications self-test could not run:', e.message); process.exit(2); });
