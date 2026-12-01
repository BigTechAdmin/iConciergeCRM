/* =============================================================================
 * LGERP MESSAGE TEMPLATES self-test.
 *
 * Builds a throwaway database and proves the thing a council is actually being
 * promised: that it can change what its notices say, that changing them cannot
 * break them, and that not changing them changes nothing.
 *
 * The five claims this suite exists to hold:
 *
 *   1. EVERY EVENT IN THE CATALOGUE IS WIRED. An event a staff member can write
 *      wording for, preview and save, but which no code ever passes, is worse
 *      than a missing one: they will never find out that no resident sees it.
 *
 *   2. A TEMPLATE IS A FALLBACK, NEVER A REQUIREMENT. A council that configures
 *      nothing keeps exactly the emails it gets today. An upgrade that silently
 *      stops a notice going out is the failure this whole feature could cause.
 *
 *   3. THE PREVIEW IS THE SEND. Both go through one renderer, so a preview
 *      cannot agree with the email until the day it stops agreeing.
 *
 *   4. A RESIDENT IS TOLD ONCE. Waste lodgement used to send two emails and
 *      appointment confirmation used to send two, one of each bypassing the
 *      resident's own notification preferences entirely.
 *
 *   5. A SERVICE REQUEST IS ACKNOWLEDGED. Until this build, a resident who
 *      reported a pothole in the app was told nothing at all until an officer
 *      happened to move the status.
 *
 *   6. THE LETTERHEAD IS EMBEDDED, NEVER FETCHED. The council's crest travels
 *      inside the message as an attachment the HTML points at with `cid:`.
 *      Nothing in a notice this product sends reaches out to a server when it
 *      is opened - not for the logo, not for a font, not for a pixel. A linked
 *      image would be broken for every resident (this product is never
 *      reachable from the internet) and would be a read receipt nobody asked
 *      for.
 *
 * Run with Test.bat or:  node messagingtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
/* THE ONE COMMENT STRIPPER, db/stripcomments.js, rather than the private pair of
   regular expressions that used to sit at each of the source scans below.
   A regular expression cannot strip comments, because it does not know what a
   string literal is: `accept="image/*"` is a comment opener to it, and so is the
   tail of a pattern that ends in an escaped slash. Twenty-three copies of that
   pair hid 92 lines of the staff app and 141 of the resident app from every
   source check in the gate, with four real defects sitting inside them.

   The pair that used to live here was worse than most in one specific way: its
   line-comment half was anchored to the start of a line, so it only ever removed
   a comment that STARTED a line and left every trailing one standing — and this
   file walks the whole of apps/api/src, where a comment after code on the same
   line is the common shape. See the long note in db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');

/* ---------------------------------------------------------------------------
 * A THROWAWAY SMTP SERVER, so section 9 can assert against what was actually put
 * on the wire rather than against what this product SAYS it put on the wire.
 *
 * That is the whole point of it. The claim the sent-copy feature makes is "this
 * is the message the resident received", and the only way to test that claim is
 * to compare the stored copy against the bytes a mail server was handed. Copied
 * in shape from db/custtest.js, which has had one of these since the email
 * auto-capture went in.
 * ------------------------------------------------------------------------- */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let progress = true;
      while (progress) {
        progress = false;
        if (inData) {
          const idx = buf.indexOf('\r\n.\r\n');
          if (idx !== -1) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; }
        } else {
          const nl = buf.indexOf('\r\n');
          if (nl !== -1) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n');
            else if (cmd === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); inData = true; }
            else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
            else sock.write('250 OK\r\n');
            progress = true;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      messages,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

/**
 * Pull one MIME part back out of a captured message and decode it to the string
 * the sender handed the transport.
 *
 * Needed because the comparison that matters is not "does the stored copy look
 * like the email". It is byte for byte, and the raw DATA block is not the body:
 * nodemailer encodes an HTML part as quoted-printable (or base64 when the
 * content is mostly non-ASCII), folds it at 76 characters, dot-stuffs any line
 * beginning with a full stop (RFC 5321 §4.5.2), and canonicalises every line
 * ending to CRLF (RFC 5321 §2.3.8 — a bare LF may not appear on the wire). Undo
 * exactly those four things and what is left is the string that was passed in.
 *
 * THE FOURTH ONE IS WHY `fidelity` EXISTS. The archive holds what the transport
 * was HANDED, and this product hands it strings with Unix line endings; the mail
 * server rewrites them on the way out, along with assembling the headers, the
 * boundaries and the transfer encoding. That is a real difference between the
 * stored copy and the file the mail server built, it is small and it is not
 * nothing, and the staff screen says so in a sentence rather than implying a
 * fidelity the archive does not have. This function undoes the canonicalisation
 * for the comparison instead of pretending it did not happen.
 */
function mimePart(raw, contentType) {
  const blocks = String(raw).split(/\r\n--[^\r\n]+\r\n/);
  for (const b of blocks) {
    const split = b.indexOf('\r\n\r\n');
    if (split < 0) continue;
    const head = b.slice(0, split);
    if (!new RegExp(`Content-Type:\\s*${contentType}`, 'i').test(head)) continue;
    let body = b.slice(split + 4).replace(/\r\n--[^\r\n]*--\s*$/, '');
    const enc = (head.match(/Content-Transfer-Encoding:\s*([\w-]+)/i) || [])[1] || '7bit';
    body = body.replace(/\r\n\.\./g, '\r\n.');
    const unCanonicalise = (s) => s.replace(/\r\n/g, '\n');
    if (/base64/i.test(enc)) return unCanonicalise(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'));
    if (/quoted-printable/i.test(enc)) {
      const unfolded = body.replace(/=\r\n/g, '');
      const bytes = [];
      for (let i = 0; i < unfolded.length; i++) {
        if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
          bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16)); i += 2;
        } else bytes.push(unfolded.charCodeAt(i));
      }
      return unCanonicalise(Buffer.from(bytes).toString('utf8'));
    }
    return unCanonicalise(body);
  }
  return null;
}

/** Wait for a condition, or give up. Used for the job queue, which sends on a
 *  background tick rather than on the request that raised the notice. */
async function until(fn, ms = 20000, step = 250) {
  const stop = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > stop) return null;
    await new Promise((r) => setTimeout(r, step));
  }
}

const TEST_DB = 'lgerp_msgtest';
const PORT = 4203;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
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
  console.log('LGERP Message Templates self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  /* MAINTENANCE_INTERVAL_MS and SENT_MESSAGE_RETENTION_DAYS are here for section
     9's retention assertion, and only for that. The archive retention runs on the
     maintenance tick, which is once a minute with a seven-year horizon in a real
     install — neither of which a test can wait for. A five-second tick and a
     one-day horizon exercise the SAME sweep, on the same timer, through the same
     hook: what is shortened is the clock, not the code path. */
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      MAINTENANCE_INTERVAL_MS: '5000', SENT_MESSAGE_RETENTION_DAYS: '1',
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
  const q = async (sql, args = []) => (await tdb.query(sql, args)).rows;

  try {
    /* =======================================================================
     * 0. ACCESS
     * ===================================================================== */
    section('0. Who may write the council’s wording');
    ok('Unauthenticated access to the catalogue is refused', (await api('GET', '/api/messaging/events')).status === 401);
    const roleCols = await q(
      `SELECT code FROM platform.app_role WHERE 'messaging.view' = ANY(permissions) ORDER BY code`);
    ok('The role editor’s module list can actually grant this — roles carry messaging.view',
      roleCols.length >= 3, roleCols.map((r) => r.code).join(', '));
    ok('…and messaging.send is NOT handed out with it: a test goes to a real mailbox '
      + 'through the council’s real account, so it is a send',
      (await q(`SELECT 1 FROM platform.app_role WHERE 'messaging.send' = ANY(permissions)`)).length === 0);

    /* =======================================================================
     * 1. THE CATALOGUE, AND THE CLAIM THAT EVERY EVENT IN IT IS WIRED
     * ===================================================================== */
    section('1. The catalogue, and the promise that every event in it is real');
    const cat = (await G('/api/messaging/events')).body || [];
    ok('The catalogue lists the events a resident is told about', cat.length >= 20, `${cat.length} events`);
    ok('Every event says, in plain words, what causes it — "service_request.status_changed" '
      + 'tells a staff member nothing about when their resident will get this',
      cat.every((e) => e.description && e.description.length > 20));
    ok('Every event offers at least one field of its own beyond the global ones',
      cat.every((e) => (e.fields || []).filter((f) => f.event_key).length >= 1));

    /* The coverage claim, asserted against the COMPILED SERVER rather than the
       source: a key that is only in a comment does not count, and a key the
       build dropped is exactly the failure this is looking for. */
    let bundleFiles = 0;
    const bundle = (() => {
      const dir = path.join(__dirname, '..', 'apps', 'api', 'dist');
      if (!fs.existsSync(dir)) return '';
      let out = '';
      const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory()) walk(p);
        else if (f.name.endsWith('.js')) { bundleFiles++; out += fs.readFileSync(p, 'utf8'); }
      } };
      walk(dir); return out;
    })();
    /* THIS ONE ASSERTION READS A BUILT ARTEFACT, AND IT SAYS SO.
       That is deliberate and right — the question is whether a catalogue key
       survives into the code that actually ships, which source cannot answer —
       but it carries the hazard every built-artefact check carries: its answer
       depends on whether somebody rebuilt. Unbuilt, `bundle` is empty, EVERY key
       is reported unwired and the check fails loudly, which is the correct
       direction; what it must not do is fail with a bare ENOENT from readdirSync
       that names no cause. So the walk is guarded and the state of the build is
       asserted first, in its own words. release-check.sh builds the API before
       this suite runs; run standalone against an unbuilt tree, this is the line
       that tells you why. */
    ok('The compiled API this coverage claim is measured against has actually been built',
      bundleFiles >= 200,
      bundleFiles ? `${bundleFiles} compiled .js file(s)`
                  : 'apps/api/dist is missing or empty — build the API (cd apps/api && npm run build) before believing the next line');
    const unwired = cat.map((e) => e.key).filter((k) => !bundle.includes(k));
    ok('EVERY event in the catalogue is passed by the code that sends — no staff member can '
      + 'write wording nobody will ever receive', unwired.length === 0, unwired.join(', ') || 'all wired');

    /* =====================================================================
     * THE OTHER DIRECTION, AND THE ONE THAT WAS MISSING.
     *
     * The assertion above proves every event in the catalogue is wired. It
     * cannot prove the reverse, and the reverse is what was wrong: thirteen
     * emails were reaching residents with their wording written into the code,
     * where no council could change a word - a rates receipt, a hardship
     * decision, an overdue-account demand - while the screen above them called
     * itself "every notice your council sends a resident".
     *
     * A send site cannot be classified by a machine: whether the recipient is a
     * resident or an officer is a fact about the product, not about the code.
     * So it is DECLARED. Every module in the API that can put an email on the
     * wire itself is named below with who receives it, and a new one fails this
     * until somebody says.
     *
     * That is the same shape as the read-only registers in staffnavtest: the
     * check cannot decide, so it insists that a person has.
     *
     * A module is found by whether it takes EmailService, not by whether it
     * writes `this.email.send(`. The first version of this check looked for the
     * property name and missed `email.controller.ts`, which calls the same
     * service through `this.svc`. A check that can be evaded by renaming a
     * constructor parameter is decoration. Taking the dependency is the thing
     * that confers the ability, so taking the dependency is what is counted -
     * which is also why waste, appointments and venue each had theirs REMOVED
     * rather than merely left unused.
     * =================================================================== */
    {
      const SEND_SITES = {
        // ---- resident-facing, and therefore catalogued -------------------
        'kb/kb.service.ts': 'resident',
        'ar/ar.service.ts': 'resident',
        /* Build 58 (Changes v18): a counter receipt emailed to the person who paid. */
        'cashier/counter-receipts.service.ts': 'resident',
        'certificates/certificates.service.ts': 'resident',
        'documents/documents.service.ts': 'resident',
        'notifications/notifications.service.ts': 'resident',
        /* The six-digit code that confirms a resident's email address, and the
           code that confirms a change of the address they sign in with. The
           council words the email around it; the code itself is appended by the
           service when the wording does not place it, so a template saved
           without {code} cannot send a confirmation with nothing to confirm. */
        'portal/portal-identity.service.ts': 'resident',
        /* The one-time link an officer emails so a resident can choose their
           app password (catalogue event portal_account.password_link). The link
           is appended when the council's wording does not place it, for the
           same reason as the code above. */
        'portal-password/password-link.service.ts': 'resident',
        // CRM-02: acknowledgements and outcomes go to the resident through the
        // notification fan-out (catalogued as complaint.*); the breach emails
        // and the "customer added information" email go to staff.
        'complaints/complaints.service.ts': 'resident',
        'servicerequests/survey.service.ts': 'staff',
        // DC-14: developer contributions alerts go to the responsible officer
        // (staff_user email) only, never to a developer or a resident.
        'contributions/dc-alerts.service.ts': 'staff',
        // CRM-05: a letter from a record, to the customer, worded by a council
        // template the officer chose and previewed.
        'letters/letters.service.ts': 'composed-by-the-officer',
        /* CRM-09: a reply an officer writes on a request, sent from the shared
           mailbox the customer wrote to. Reading the mailbox sends nothing. */
        'inbound-email/inbound-email.service.ts': 'composed-by-the-officer',
        // CRM-03: warnings, breaches and escalations, to officers, team
        // leaders and managers only.
        'servicerequests/sla.service.ts': 'staff',
        // IT Service Management (build 41): IT staff and the council's own staff as requesters and approvers.
        'itsm/itsm.service.ts': 'staff',
        'itsm/itsm-provision.service.ts': 'staff',
        'community-grants/cgrant-assess.service.ts': 'staff',
        'fleet/fleet.service.ts': 'staff',
        'rooms/rooms.service.ts': 'staff',
        /* Build 32: the team leader told that an officer rejected an assignment. */
        'servicerequests/sr-assignment.service.ts': 'staff',
        // The officer writes every word of these, so a template would govern
        // nothing. They are sends, and they are declared, and they are not
        // catalogue entries.
        'community/event-management.service.ts': 'composed-by-the-officer',
        /* Build 44: a live email mail-out (the officer writes the body; the job
           sends it in the sub-brand's livery), and a survey invitation (the
           officer's survey title and introduction with the person's own link).
           CommunityService takes EmailService only so the job module can reach it. */
        'community/campaign-delivery.service.ts': 'composed-by-the-officer',
        'community/community.service.ts': 'composed-by-the-officer',
        'surveys/surveys.service.ts': 'composed-by-the-officer',
        /* Build 45: a newsletter test goes to the seed list the officer keeps, and is the officer's own mail-out. */
        'community/marketing.service.ts': 'composed-by-the-officer',
        /* Build 45: a signing link goes to a person the officer named as a party to a
           document (a hirer with no app account, a contractor). It carries only the
           document's title and the link; the document is the officer's. A resident
           with an account is told through the notification fan-out instead. */
        'signing/signing.service.ts': 'document-signer',
        // ---- staff, and deliberately not catalogued ----------------------
        'ops/watchdog.service.ts': 'staff',
        /* crm-2026-11-05c: the customer settings take EmailService only to ask
           canSend(), so the "residents must confirm their email" switch is
           refused while the council cannot send email. Nothing here sends.
           Declared so the dependency is still counted, as the note above asks. */
        'customers/customers.service.ts': 'asks-only-whether-email-can-be-sent',
        // The offer letter and the new starter's link go to a candidate, not a
        // resident, in words the officer chose (the letter) or a fixed sentence.
        'recruitment/new-starter.service.ts': 'staff',
        /* Microsoft 365 (WP17.15): it holds the email service for its Graph
           connection, and sends no email. What it writes is an appointment into a
           council host's own Outlook calendar and a document into the council's
           SharePoint library, never anything to a resident. */
        'm365/m365.service.ts': 'staff',
  /* The due-date reminders (migration 0299). Its RESIDENT reminders go through
     notifications.service.ts — the one fan-out, which consults the resident's
     preferences and leaves a copy in their app — and are catalogue events
     (permit.expiring, ar.invoice_due, rates.instalment_due, seeded in
     db/seed/0136). What it emails ITSELF is the staff digest: one message per
     watch per day to the address the council put on the watch row, because staff
     have no inbox in this product. So this is a staff site, and the resident
     wording lives where every other resident wording does. */
  'reminders/due-reminders.service.ts': 'staff',
        'messaging/message-template.service.ts': 'staff',
        /* Scheduled reports (BR-22): a saved list sent to named members of
           staff, run with each recipient's own permissions. Staff only. */
        'reporting/report-schedule.service.ts': 'staff',
        'email/email.controller.ts': 'staff',
  /* The plant commissioning notice (F231): "P00012 has been added to the plant
     register and needs a fuel card, a toll tag and roadside assistance". It
     goes to the one address a council types into Plant and Fleet settings,
     which is procurement or stores, so it is a staff site and no resident ever
     sees it. No address set means no notice rather than an invented recipient,
     which is why this is not a catalogue event either. */
  'plant/plant.service.ts': 'staff',
  /* The records officer notice: "this contract has closed and its file can be
     archived". It goes to the one address a council types into Contracts
     settings, which is the records team, so it is a staff site and no resident
     ever sees it. No address set means no notice AND the contract says so,
     rather than an invented recipient, which is why this is not a catalogue
     event either. Everything else in contract management that fires before a
     date goes through the reminders watches above rather than from here. */
  'contracts/contracts.service.ts': 'staff',
  'registers/registers.service.ts': 'staff',
  /* The approvals engine (migration 0327): an approver told a request has
     arrived, reached its second step, been resubmitted, escalated or is
     coming due, and the requester told it was approved, declined or returned.
     Every recipient is a member of staff found on the organisation chart,
     so it is a staff site and no resident ever receives it. */
  'org/approvals.service.ts': 'staff',
  /* ---- A THIRD KIND OF RECIPIENT, which is why this value is its own -------
   *
   * The referral send emails ANOTHER ORGANISATION: the water utility, the
   * electricity distributor, Transport for NSW. Not a resident and not council
   * staff, so neither existing label is true of it, and calling it 'staff' to
   * make this list pass would be a lie recorded in the one place somebody looks
   * to find out who this product writes to.
   *
   * NOT A CATALOGUE ENTRY, and the reason is the event-management one above read
   * from the other end. A catalogue event exists so a council can word what a
   * RESIDENT receives. Nobody is wording this for a resident: it is a report of
   * a defect going to the organisation that owns the asset, and the only wording
   * decisions in it are which of the reporter's details to include, which are
   * ticks on the send screen rather than template text. The body is composed
   * from the request and stored verbatim as the evidence of what was disclosed,
   * so a template that could change it afterwards would make that evidence
   * unreliable.
   *
   * The RESIDENT'S side of a send does go through the catalogue: they are told
   * it was sent on, and what was shared, through the one notification fan-out. */
  'servicerequests/referral.service.ts': 'another-authority',
  /* ---- SUPPLIERS, a fourth kind of recipient ------------------------------
   * Remittance advice after a payment run (WP05.20) and a request for quote
   * (WP05.13) go to a SUPPLIER's accounts or sales address: not a resident,
   * not staff and not another authority. The document is the remittance or
   * the RFQ itself, rendered from the payment or the request, so there is no
   * resident wording to catalogue. */
  /* Payslips emailed to the employee (WP08.17): staff, and the payslip is the
     document itself, rendered from the pay run. */
  'payroll/payroll-reports.service.ts': 'staff',
  'ap/ap-extras.service.ts': 'supplier',
  'procurement/procurement-lifecycle.service.ts': 'supplier',
  /* Build 46 (demo C4, C5): an approved purchase order to the supplier's orders
     address, and the prompt to a requisitioner to receipt it. */
  'procurement/po-documents.service.ts': 'supplier',
      };
      /* The email module is the postbox itself rather than somewhere that
         decides to write to a resident, and the module file is only wiring. */
      const NOT_A_SEND_SITE = new Set(['email/email.service.ts', 'email/email.module.ts']);

      const SRC = path.join(__dirname, '..', 'apps', 'api', 'src');
      const found = new Set();
      let scanned = 0;
      const walkSrc = (d) => {
        for (const f of fs.readdirSync(d, { withFileTypes: true })) {
          const fp = path.join(d, f.name);
          if (f.isDirectory()) { walkSrc(fp); continue; }
          if (!f.name.endsWith('.ts')) continue;
          const rel = path.relative(SRC, fp).replace(/\\/g, '/');
          if (NOT_A_SEND_SITE.has(rel)) continue;
          scanned++;
          const code = stripComments(fs.readFileSync(fp, 'utf8'));
          if (/\bEmailService\b/.test(code)) found.add(rel);
        }
      };
      walkSrc(SRC);
      /* A WALK THAT FINDS NOTHING REPORTS ZERO UNDECLARED SEND SITES AND READS
         EXACTLY LIKE SUCCESS. Both assertions below are "this set is empty", so
         a walk that stopped resolving apps/api/src — a move, a rename, a
         `continue` that swallowed everything — would turn this section green
         while testing nothing at all. The floor is what stops that, and it is
         the whole API rather than a guess: there are well over three hundred .ts
         files under apps/api/src, so 200 is a floor that only trips when the
         walk itself has broken. */
      ok('…and the walk that proves it actually read the API',
        scanned >= 200 && found.size >= 3,
        `${scanned} .ts file(s) walked, ${found.size} send site(s) found`);

      const undeclared = [...found].filter((f) => !(f in SEND_SITES));
      ok('Every place in the API that can email somebody is declared as resident-facing or staff-facing',
        undeclared.length === 0,
        undeclared.length
          ? `${undeclared.join(', ')} — say who receives it in SEND_SITES in this file, and if it is a resident, give it a catalogue entry`
          : `${found.size} send sites, all declared`);

      /* And the other way round, because a declaration list rots silently:
         a module that has GIVEN UP the ability to send must leave the list, or
         the next reader is told a module composes emails when it no longer
         does, and believes the list on the day it matters. */
      const stale = Object.keys(SEND_SITES).filter((f) => !found.has(f));
      ok('…and nothing is declared that no longer sends, so the list cannot quietly go out of date',
        stale.length === 0,
        stale.length ? `${stale.join(', ')} no longer takes EmailService — take it out of SEND_SITES` : 'no stale entries');

      /* And the claim that matters: everything declared resident-facing can
         have its wording written by a council. */
      const catalogued = new Set(cat.map((e) => e.key));
      /* TWO WAYS A SEND SITE CAN BE COUNCIL-EDITABLE, and both are read from
         CODE with the comments taken out.

         READ RAW, THIS CHECK WAS BEING MET BY A SENTENCE. notifications.service.ts
         names no catalogue key at all in its code — it is the dispatcher, and the
         key arrives as a parameter — but its prose mentions `service_request.finalised`
         while explaining the fan-out, and `service_request.finalised` is a real
         catalogue event, so the raw scan found it, called the file catalogued and
         moved on. The check claimed "every resident-facing send site names a
         catalogue event" and what it actually proved was "…or talks about one".
         That is the defect the shared stripper exists to prevent, sitting in the
         check rather than in the product.

         With comments out, the honest answer for that file is not that it is
         broken but that it is catalogued a DIFFERENT and stronger way: it passes
         the caller's event key straight to the template renderer, so every one of
         the twenty-five catalogue events can have its wording written, not just
         one named here. So the second shape is recognised explicitly rather than
         the assertion being loosened to let the file through — and it is pinned
         to `templates.render` taking an event key, so a dispatcher that stopped
         rendering through the catalogue would fail this again. */
      const namesAnEvent = (code) =>
        [...code.matchAll(/['"`]([a-z_]+\.[a-z_]+)['"`]/g)].map((m) => m[1]).some((k) => catalogued.has(k));
      const rendersAnyEvent = (code) => /templates\s*\.\s*render\s*\(\s*\w+\s*,\s*[\w.?]*[eE]ventKey\b/.test(code);
      const residentSites = [...found].filter((f) => SEND_SITES[f] === 'resident');
      const silent = residentSites.filter((f) => {
        const code = stripComments(fs.readFileSync(path.join(SRC, f), 'utf8'));
        return !namesAnEvent(code) && !rendersAnyEvent(code);
      });
      ok('…and every resident-facing one names a catalogue event, or renders whichever event it is handed, so a council can write its wording',
        residentSites.length > 0 && silent.length === 0,
        silent.length ? `${silent.join(', ')} sends a resident an email nobody can edit`
                      : `${residentSites.length} resident-facing site(s), all catalogued`);
      /* AND THE SECOND SHAPE IS NOT A FREE PASS. It is only true while some file
         really does render by event key; if `templates.render` is renamed or
         stops taking one, the pattern above silently stops matching and the
         first shape would then have to carry every site on its own — which is
         how an exemption turns into a hole. This is the companion assertion that
         says the pattern still matches a known example. */
      ok('…and the "renders whichever event it is handed" shape still matches the dispatcher it was written for',
        rendersAnyEvent(stripComments(
          fs.readFileSync(path.join(SRC, 'notifications', 'notifications.service.ts'), 'utf8'))),
        'notifications.service.ts renders the caller\'s event key through the catalogue');

      /* =====================================================================
       * THE MESSAGES A RESIDENT CANNOT SWITCH OFF.
       *
       * There are three and there is a reason for each. The list is asserted
       * here rather than merely commented, because a fourth arriving quietly is
       * how a product ends up with an unsubscribe button that does not work.
       * If this fails, the question is not "update the test", it is "should a
       * resident be unable to switch this off", and somebody has to answer it.
       * =================================================================== */
      /* READ FROM THE SET ITSELF, NOT FROM THE TRAILING COMMENTS BESIDE IT.
       *
       * This used to collect every `'x.y',` that happened to be followed by a
       * `//`, which made a house formatting habit load-bearing for a privacy
       * claim: the whole assertion is "these three AND NO OTHERS", and a fourth
       * key added WITHOUT a trailing comment was invisible to the match, so the
       * three it did see still joined to the expected string and the check went
       * green over a list of four. The one thing this exists to catch was the
       * one thing it could not see.
       *
       * So the members are taken out of the ALWAYS_DELIVERED initialiser, with
       * comments stripped first — a key named in the prose above the set is not
       * a member of it — and the slice is bounded by the closing `])` so a key
       * quoted further down the file is not counted either. */
      const chanCode = stripComments(
        fs.readFileSync(path.join(SRC, 'notifications', 'notification-channels.ts'), 'utf8'));
      const alwaysAt = chanCode.indexOf('ALWAYS_DELIVERED');
      const alwaysBody = alwaysAt < 0 ? '' : (() => {
        const open = chanCode.indexOf('[', alwaysAt);
        const close = chanCode.indexOf(']', open);
        return open < 0 || close < 0 ? '' : chanCode.slice(open + 1, close);
      })();
      const declaredAlways = [...alwaysBody.matchAll(/['"`]([a-z_]+\.[a-z_]+)['"`]/g)].map((m) => m[1]).sort();
      /* AND THE PARSE IS PROVED BEFORE IT IS BELIEVED. If ALWAYS_DELIVERED is
       * renamed or stops being an array literal, `alwaysBody` is empty,
       * `declaredAlways` is empty, and "these three and no others" would fail
       * loudly rather than pass — but the failure would read as a privacy
       * regression rather than as this suite having lost the file. This says
       * which it is. */
      ok('The always-delivered set was actually located and parsed out of notification-channels.ts',
        alwaysAt >= 0 && declaredAlways.length > 0,
        alwaysAt < 0 ? 'ALWAYS_DELIVERED is not in the file under that name — this check has lost its subject'
                     : `${declaredAlways.length} member(s) parsed`);
      ok('The messages a resident cannot switch off are these three, and no others',
        declaredAlways.join(', ') === 'ar.dunning_notice, ar.invoice_sent, ar.statement_sent',
        declaredAlways.join(', ') || 'none declared');
      ok('…and every one of them is a real catalogue event, so a council can still write what it says',
        declaredAlways.length > 0 && declaredAlways.every((k) => catalogued.has(k)),
        declaredAlways.filter((k) => !catalogued.has(k)).join(', ') || 'all in the catalogue');
    }

    const topicless = await q(
      `SELECT e.key FROM platform.message_event e
        WHERE e.topic_code IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM property.notification_topic t WHERE t.code = e.topic_code)`);
    ok('Every event sits in a notification topic the resident can actually see and switch off',
      topicless.length === 0, topicless.map((r) => r.key).join(', '));

    const globals = await q(`SELECT field FROM platform.message_field WHERE event_key IS NULL ORDER BY field`);
    ok('The only fields offered on EVERY event are ones something fills in',
      globals.map((g) => g.field).join(',') === 'councilName,customerName,today',
      globals.map((g) => g.field).join(','));

    /* =======================================================================
     * …AND THE RENDERER ITSELF CAN FILL EVERY ONE OF THEM.
     *
     * "Offered on every event" and "resolves on every event" are two different
     * claims, and the product shipped with the first one true and the second
     * one false. `customerName` was filled in by `notifyCustomer`, which was
     * right for the notifications and wrong for the five messages that render
     * straight from the template service: an invoice, a statement, an overdue
     * notice, a certificate and a generated document.
     *
     * A council that wrote "Dear {{customerName}}," saw a name in the staff
     * preview, because the preview injects a sample one, saw a name again in
     * the test send for the same reason, and every resident received "Dear ,".
     *
     * Checked against the DEFAULTS IN THE RENDERER rather than against a sent
     * message, because the renderer is the only place that is true of every
     * event at once. A caller that knows the real value still overrides it.
     * ===================================================================== */
    {
      const tsrc = fs.readFileSync(
        path.join(__dirname, '..', 'apps', 'api', 'src', 'messaging', 'message-template.service.ts'), 'utf8');
      const body = (tsrc.split('const vals: Record<string, any> = {')[1] || '').split('};')[0];
      const missing = globals.map((g) => g.field).filter((f) => !new RegExp(`(^|[\\s,{])${f}\\s*[,:]`).test(body));
      ok('EVERY field offered on every event can be filled in by the renderer itself, so a message that '
        + 'does not go through the notification fan-out is addressed too',
        missing.length === 0,
        missing.length
          ? `${missing.join(', ')} has no default in renderWith, so it comes out blank on an invoice, a statement, an overdue notice, a certificate and a document`
          : 'councilName, customerName and today all have a default');
    }

    /* =======================================================================
     * A FIELD THAT IS NOT ALWAYS SUPPLIED SAYS SO.
     *
     * Several events offer a field the code fills in only sometimes: a hardship
     * refusal with no typed reason, an arrangement with no per-payment figure, a
     * rates receipt paid by somebody who is not the ratepayer. The wording built
     * into the product guards every one with a conditional. A council's own
     * wording cannot, because nothing told the author - so "Reason:
     * {{decisionReason}}" arrived as "Reason:" on the most carefully read email a
     * rates office sends.
     *
     * The declaration is in seed 0120 and the two checks are: every marked field
     * carries the sentence saying WHEN it is blank, and the ones the API supplies
     * conditionally are all marked. The second is what stops the list rotting.
     * ===================================================================== */
    {
      const marked = await q(
        `SELECT event_key, field, blank_when FROM platform.message_field
          WHERE always_present = false ORDER BY event_key, field`);
      ok('The fields a council cannot rely on are marked as such, rather than looking like every other field',
        marked.length > 0, `${marked.length} marked`);
      ok('…and each one says WHEN it comes out blank, because "may be blank" tells the person writing it nothing',
        marked.every((m) => (m.blank_when || '').trim().length > 20),
        marked.filter((m) => (m.blank_when || '').trim().length <= 20).map((m) => `${m.event_key}.${m.field}`).join(', ') || 'all explained');

      /* And the direction that rots. A merge value written as a ternary ending in
         an empty string is the code saying out loud "sometimes there is nothing
         here"; if the catalogue does not agree, the author is not being told. */
      const SRC = path.join(__dirname, '..', 'apps', 'api', 'src');
      const conditional = new Set();
      let walked = 0;
      const walkC = (d) => {
        for (const f of fs.readdirSync(d, { withFileTypes: true })) {
          const fp = path.join(d, f.name);
          if (f.isDirectory()) { walkC(fp); continue; }
          if (!f.name.endsWith('.ts')) continue;
          walked++;
          const code = stripComments(fs.readFileSync(fp, 'utf8'));
          for (const m of code.matchAll(/(\w+):\s*[^,;{}]*\?[^,;{}]*:\s*''/g)) conditional.add(m[1]);
        }
      };
      walkC(SRC);
      /* THE COUNT THAT WOULD READ ZERO. `unmarked` below is a subtraction from
         `conditional`, so a walk that read nothing produces an empty set, an
         empty `unmarked` and a green check that has tested nothing. The floor
         is on the walk, not on the finding: how many ternaries the API happens
         to contain is a number that moves, but how many files it has is not. */
      ok('…and the walk that proves it actually read the API',
        walked >= 200 && conditional.size > 0,
        `${walked} .ts file(s) walked, ${conditional.size} conditional merge value(s)`);
      const markedFields = new Set(marked.map((m) => m.field));
      const declaredFields = new Set((await q(`SELECT DISTINCT field FROM platform.message_field`)).map((r) => r.field));
      const unmarked = [...conditional].filter((f) => declaredFields.has(f) && !markedFields.has(f));
      ok('…and every merge value the API supplies conditionally is one of them, so the list cannot go quietly out of date',
        unmarked.length === 0,
        unmarked.length
          ? `${unmarked.join(', ')} is passed as a ternary ending in an empty string somewhere in the API but is not marked as sometimes blank — mark it in seed 0120 with the sentence saying when`
          : `${conditional.size} conditional merge value(s) in the API, all accounted for`);
    }

    /* =======================================================================
     * 2. WRITING WORDING
     * ===================================================================== */
    section('2. Writing the wording');
    const noSubject = await P('/api/messaging/templates', { eventKey: 'service_request.raised', blocks: [{ type: 'paragraph', text: 'Hi' }] });
    ok('Wording with no subject line is refused — an email cannot be sent without one', noSubject.status === 400);
    const noBody = await P('/api/messaging/templates', { eventKey: 'service_request.raised', subject: 'Hi', blocks: [] });
    ok('…and wording that says nothing is refused too', noBody.status === 400);
    ok('An event that is not in the catalogue is refused rather than stored',
      (await P('/api/messaging/templates', { eventKey: 'made.up', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }] })).status === 404);

    const raised = await P('/api/messaging/templates', {
      eventKey: 'service_request.raised',
      name: 'We have your report',
      subject: 'We have your {{typeName}} report — {{reference}}',
      blocks: [
        { type: 'banner', title: 'Thanks, we have it', eyebrow: 'Customer service' },
        { type: 'paragraph', text: 'Hi {{customerName}},' },
        { type: 'paragraph', text: 'Your report is with the right team.' },
        { type: 'list', items: ['We inspect within two working days', 'You will hear from us when it changes'] },
        { type: 'details', rows: [
          { label: 'Reference', value: '{{reference}}' },
          { label: 'Location', value: '{{location}}' },
          { label: 'Not a field', value: '{{nonsense}}' },
        ] },
        { type: 'note', text: 'Please do not reply to this message.' },
      ],
      shortText: '{{reference}} received.',
    });
    ok('Wording with a subject and blocks saves', raised.status < 300, raised.body?.message || '');
    const rid = raised.body?.id;
    ok('A staff member is TOLD about a field this event does not offer, at the point they can '
      + 'still fix it — it would otherwise just come out blank',
      (raised.body?.unknownFields || []).includes('nonsense'), JSON.stringify(raised.body?.unknownFields));

    const second = await P('/api/messaging/templates', { eventKey: 'service_request.raised', subject: 'Another', blocks: [{ type: 'paragraph', text: 'x' }] });
    ok('A SECOND active wording for the same event is refused in a sentence, not as a constraint violation',
      second.status === 400 && /already wording/i.test(second.body?.message || ''), second.body?.message);

    const junk = await P('/api/messaging/templates', {
      id: rid, eventKey: 'service_request.raised', subject: 'Keep', blocks: [
        { type: 'paragraph', text: 'Real' },
        { type: 'script', text: 'alert(1)' },
        { type: 'paragraph', text: '   ' },
      ],
    });
    const kept = (junk.body?.blocks || []);
    ok('A block type the renderer does not know is dropped rather than stored',
      kept.length === 1 && kept[0].type === 'paragraph', JSON.stringify(kept));

    /* =======================================================================
     * 3. THE PREVIEW IS THE SEND
     * ===================================================================== */
    section('3. What they see before they save is what the resident gets');
    await P('/api/messaging/templates', {
      id: rid, eventKey: 'service_request.raised',
      subject: 'We have your {{typeName}} report — {{reference}}',
      blocks: [
        { type: 'banner', title: 'Thanks, we have it', eyebrow: 'Customer service' },
        { type: 'paragraph', text: 'Hi {{customerName}}, your report is with the right team.' },
        { type: 'details', rows: [
          { label: 'Reference', value: '{{reference}}' },
          { label: 'Collection', value: '{{collectionDate}}' },
        ] },
        { type: 'note', text: 'Please do not reply to this message.' },
      ],
      shortText: '{{reference}} received.',
    });
    const prev = (await P('/api/messaging/preview', { id: rid })).body;
    ok('The preview fills the merge fields from the event’s own example values',
      /SR-004218/.test(prev.subject) && /Pothole/.test(prev.subject), prev.subject);
    ok('…and resolves customerName, which is offered on every event',
      /Gloria Jean/.test(prev.html));
    ok('A DETAIL ROW whose value did not resolve is left out entirely — "Collection:" followed by '
      + 'nothing tells a resident less than not mentioning it',
      /Reference/.test(prev.html) && !/Collection/.test(prev.html));
    ok('The plain-text alternative is built from the same blocks, not scraped out of the HTML',
      /your report is with the right team/i.test(prev.text) && !/<p/.test(prev.text));
    ok('The short form for a text message and a lock screen is rendered too',
      prev.shortText === 'SR-004218 received.', prev.shortText);
    ok('No web font, no image and no tracking pixel reaches a resident’s inbox',
      !/<img/i.test(prev.html) && !/fonts\.googleapis/i.test(prev.html) && !/<script/i.test(prev.html));

    const unsaved = (await P('/api/messaging/preview', { id: rid, subject: 'Edited but not saved {{reference}}' })).body;
    ok('An UNSAVED edit previews — a preview that shows the last saved version is one nobody trusts twice',
      /Edited but not saved SR-004218/.test(unsaved.subject), unsaved.subject);
    const stored = (await q(`SELECT subject FROM platform.message_template WHERE id = $1`, [rid]))[0];
    ok('…and previewing it did not save it', !/Edited but not saved/.test(stored.subject), stored.subject);

    /* =======================================================================
     * 4. A SERVICE REQUEST IS ACKNOWLEDGED, AND THE WORDING IS USED
     * ===================================================================== */
    section('4. The acknowledgement a resident never used to get');
    const custRes = await P('/api/customers', {
      first_name: 'Ada', last_name: 'Nwosu', email: 'ada@example.test', consentGiven: true,
    });
    const cust = custRes.body;
    ok('A customer to tell', !!cust?.id);
    /* A type with no required intake questions, so this suite is about the
       acknowledgement rather than about filling in somebody's vehicle registration. */
    const type = (await q(
      `SELECT t.id, t.name FROM property.sr_request_type t
        WHERE t.is_active AND t.location_mode <> 'none'
          AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id = t.id AND f.is_required)
        ORDER BY t.name LIMIT 1`))[0];
    ok('A request type to lodge against', !!type?.id, type?.name);
    const srRes = await P('/api/sr/requests', {
      typeId: type.id, customerId: cust.id, location: '9 Poplar Avenue', locationKind: 'address',
      description: 'Pothole outside the shops', lodgedBy: 'customer',
    });
    const sr = srRes.body;
    ok('A request is lodged', !!sr?.id, srRes.text?.slice(0, 250));

    const ack = (await q(
      `SELECT event_key, merge, title FROM property.notification_message
        WHERE source_record_id = $1 ORDER BY created_at`, [sr.id]));
    ok('LODGING A REQUEST NOW ACKNOWLEDGES IT. Until this build the resident was told nothing at '
      + 'all until an officer happened to move the status', ack.length === 1, `${ack.length} notices`);
    ok('…under the catalogue key a council can write wording for',
      ack[0]?.event_key === 'service_request.raised', ack[0]?.event_key);
    ok('…carrying the values that wording merges in, captured when it happened',
      ack[0]?.merge?.reference === sr.referenceNumber && ack[0]?.merge?.customerName === 'Ada Nwosu',
      JSON.stringify(ack[0]?.merge));

    const draft = (await P('/api/sr/requests', {
      typeId: type.id, customerId: cust.id, location: '11 Poplar Avenue', locationKind: 'address',
      description: 'Still thinking', isDraft: true, lodgedBy: 'customer',
    })).body;
    ok('A DRAFT is not acknowledged — "we have your report" is not true of something not yet lodged',
      (await q(`SELECT 1 FROM property.notification_message WHERE source_record_id = $1`, [draft.id])).length === 0);
    await P('/api/sr/requests', { id: draft.id, typeId: type.id, customerId: cust.id, location: '11 Poplar Avenue', locationKind: 'address', description: 'Send it', isDraft: false, lodgedBy: 'customer' });
    ok('…and submitting that draft acknowledges it once, at the moment the council has it',
      (await q(`SELECT 1 FROM property.notification_message WHERE source_record_id = $1 AND event_key = 'service_request.raised'`, [draft.id])).length === 1);

    const anon = (await P('/api/sr/requests', { typeId: type.id, isAnonymous: true, location: '13 Poplar Avenue', locationKind: 'address', description: 'Anonymous report' })).body;
    ok('An ANONYMOUS report has nobody to tell, and nothing is raised',
      (await q(`SELECT 1 FROM property.notification_message WHERE source_record_id = $1`, [anon.id])).length === 0);

    section('5. Moving it along, and closing it, are two different messages');
    const statuses = (await G('/api/sr/statuses')).body || [];
    const mid = statuses.find((s) => !s.isFinal && s.code !== 'received' && s.isOpen);
    const fin = statuses.find((s) => s.isFinal);
    await P(`/api/sr/requests/${sr.id}/status`, { statusId: mid.id, comment: 'A crew will inspect this week.', commentPublic: true });
    await P(`/api/sr/requests/${sr.id}/status`, { statusId: fin.id, comment: 'The pothole was repaired.', commentPublic: true });
    const flow = await q(
      `SELECT event_key, merge FROM property.notification_message
        WHERE source_record_id = $1 ORDER BY created_at`, [sr.id]);
    ok('A status change and a finalisation are SEPARATE events — the last message is the one a '
      + 'resident reads most carefully, so a council can word it on its own',
      flow.map((f) => f.event_key).join(' → ')
        === 'service_request.raised → service_request.status_changed → service_request.finalised',
      flow.map((f) => f.event_key).join(' → '));
    ok('The status change names what it moved FROM, which is what makes it readable',
      flow[1]?.merge?.previousStatus && flow[1].merge.previousStatus !== flow[1].merge.status,
      `${flow[1]?.merge?.previousStatus} → ${flow[1]?.merge?.status}`);
    ok('The officer’s own shared words travel with it, under both the names a template might use',
      flow[2]?.merge?.outcome === 'The pothole was repaired.' && flow[2]?.merge?.officerNote === 'The pothole was repaired.');

    /* =======================================================================
     * 6. ONE MESSAGE PER THING THAT HAPPENED
     * ===================================================================== */
    section('6. A resident is told once');
    /* Same reasoning as the request type above: a booking type with no required
       intake questions, so the assertion is about the notice rather than about
       answering "where will items be placed?". */
    const wtype = (await q(
      `SELECT t.id, t.name FROM property.waste_booking_type t
        WHERE t.is_active
          AND NOT EXISTS (SELECT 1 FROM property.waste_booking_type_field f WHERE f.type_id = t.id AND f.is_required)
        ORDER BY t.sort_order, t.name LIMIT 1`))[0];
    const booking = (await P('/api/waste/bookings', {
      typeId: wtype.id, customerId: cust.id, locationText: '9 Poplar Avenue',
      items: [{ description: 'Mattress', quantity: 1 }],
    })).body;
    ok('A waste booking is lodged', !!booking?.id, JSON.stringify(booking)?.slice(0, 250));
    const wnotes = await q(
      `SELECT event_key FROM property.notification_message WHERE source_record_id = $1`, [booking.id]);
    ok('LODGING A WASTE BOOKING SENDS ONE MESSAGE, NOT TWO. It used to send the confirmation twice, '
      + 'and one of the two never asked whether the resident wanted waste notices at all',
      wnotes.length === 1 && wnotes[0].event_key === 'waste_booking.lodged',
      wnotes.map((w) => w.event_key).join(', '));
    const direct = await q(
      `SELECT count(*)::int AS n FROM property.communication
        WHERE entity_code = 'customer' AND record_id = $1 AND subject LIKE 'Waste booking%'`, [cust.id]);
    ok('…and it is still on the customer’s file, which is what that second path was really for',
      direct[0].n === 1, String(direct[0].n));

    /* Consent is the point. Switch waste collections off and nothing is raised —
       including by the path that used to email regardless. */
    const wasteCat = (await q(
      `SELECT c.id FROM property.notification_category c WHERE c.code = 'service_updates'`))[0];
    const wasteTopic = (await q(
      `SELECT t.id FROM property.notification_topic t WHERE t.code = 'waste_collections'`))[0];
    await tdb.query(
      `INSERT INTO property.notification_preference (customer_id, category_id, topic_id, enabled)
       VALUES ($1,$2,$3,false)
       ON CONFLICT (customer_id, topic_id) WHERE topic_id IS NOT NULL DO UPDATE SET enabled = false`,
      [cust.id, wasteCat.id, wasteTopic.id]);
    const booking2 = (await P('/api/waste/bookings', {
      typeId: wtype.id, customerId: cust.id, locationText: '9 Poplar Avenue',
      items: [{ description: 'Sofa', quantity: 1 }],
    })).body;
    ok('A resident who has switched waste notices OFF is not told — by any path, including the '
      + 'one that used to send directly',
      (await q(`SELECT 1 FROM property.notification_message WHERE source_record_id = $1`, [booking2.id])).length === 0);

    section('6b. Confirming an appointment: one message, and it still carries the invite');
    const host = (await P('/api/appointments/hosts', { name: 'Development advice', isActive: true })).body;
    const start = new Date(Date.now() + 3 * 86400000);
    start.setUTCHours(1, 0, 0, 0);   // 11am Sydney, comfortably inside any host's hours
    const appt = (await P('/api/appointments', {
      hostId: host.id, customerId: cust.id, subject: 'Development advice',
      startAt: start.toISOString(), endAt: new Date(start.getTime() + 30 * 60000).toISOString(),
      location: 'Customer service centre',
    })).body;
    ok('An appointment is booked', !!appt?.id, JSON.stringify(appt)?.slice(0, 200));
    await P(`/api/appointments/${appt.id}/confirm`, {});
    const anotes = await q(
      `SELECT event_key, attachments FROM property.notification_message
        WHERE source_record_id = $1 AND event_key = 'appointment.confirmed'`, [appt.id]);
    ok('CONFIRMING AN APPOINTMENT SENDS ONE MESSAGE, NOT TWO. It used to send the confirmation '
      + 'twice, and the one carrying the calendar invite never checked consent at all',
      anotes.length === 1, `${anotes.length} notices`);
    const ics = anotes[0]?.attachments?.[0];
    ok('…and the calendar invite survived the change: it travels with the notice now, so a '
      + 'council writing its own wording cannot accidentally drop it',
      !!ics && /BEGIN:VCALENDAR/.test(ics.content) && ics.contentType === 'text/calendar',
      ics?.filename);

    /* =======================================================================
     * 7. A TEMPLATE IS A FALLBACK, NEVER A REQUIREMENT
     * ===================================================================== */
    section('7. A council that writes nothing keeps exactly what it has today');
    const noTpl = await P('/api/messaging/preview', { eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }] });
    ok('An event with no wording of its own previews fine (there is always something to render)', noTpl.status < 300);
    const wired = await q(
      `SELECT count(*)::int AS n FROM property.notification_message WHERE event_key IS NOT NULL`);
    ok('Notices carry their event key whether or not a council has written wording for it — so '
      + 'writing wording LATER changes the next notice, not a redeployment', wired[0].n >= 4, String(wired[0].n));
    const untouched = await q(
      `SELECT count(*)::int AS n FROM platform.message_template WHERE is_active`);
    ok('…and exactly one event has wording on this install: the one this suite wrote',
      untouched[0].n === 1, String(untouched[0].n));

    /* =======================================================================
     * 7b. THE LETTERHEAD: the crest above and the contact block below.
     *
     * The claim worth holding here is not that it renders. It is that the crest
     * is EMBEDDED IN THE MESSAGE and never fetched from anywhere:
     *
     *   this product is never reachable from the internet, so a linked image
     *   would be a broken image for every resident;
     *
     *   an externally fetched image is a read receipt whether or not anybody
     *   meant it to be - it tells the host who opened the email and when. The
     *   0259 header already refused a tracking pixel for the same reason, and
     *   an <img> pointing at a server is the same thing with a picture on it.
     * ===================================================================== */
    section('7b. The council’s letterhead');

    const lh0 = (await G('/api/messaging/letterhead')).body;
    ok('A council that has set nothing gets the email it gets today: the band, and no contact block',
      lh0?.headerStyle === 'band' && lh0?.footerEnabled === false, JSON.stringify(lh0)?.slice(0, 120));

    ok('A header style that is not one of the three is refused in a sentence',
      (await P('/api/messaging/letterhead', { headerStyle: 'rainbow' })).status === 400);
    const tooTall = await P('/api/messaging/letterhead', { headerStyle: 'logo', logoHeight: 900 });
    ok('A logo taller than the first screen of a phone is refused before the CHECK constraint sees it',
      tooTall.status === 400 && /pixels/i.test(tooTall.body?.message || ''), tooTall.body?.message || '');
    ok('A contact email that is not an address is refused — it becomes a link every resident can tap',
      (await P('/api/messaging/letterhead', { headerStyle: 'band', footerEnabled: true, footerEmail: 'not-an-address' })).status === 400);

    /* ---- the contact block ---- */
    await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerName: 'Demo Regional Council',
      footerAddress: '12 Civic Place, Elizabeth Hills NSW 2171',
      footerPhone: '02 9821 9222',
      footerEmail: 'council@demo.nsw.gov.au',
      footerWeb: 'demo.nsw.gov.au',
      footerExtra: 'Customer service 8.30am to 4.30pm, Monday to Friday',
    });
    const withFooter = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body;
    ok('The contact details reach the bottom of the email', /Civic Place/.test(withFooter.html));
    ok('…the phone number is a link a resident can tap rather than a number to copy out',
      /href="tel:0298219222"/.test(withFooter.html), (withFooter.html.match(/href="tel:[^"]*"/) || [''])[0]);
    ok('…and so is the address they can reply to',
      /href="mailto:council@demo\.nsw\.gov\.au"/.test(withFooter.html));
    ok('…the website is linked with a scheme even though nobody typed one',
      /href="https:\/\/demo\.nsw\.gov\.au"/.test(withFooter.html));

    /* ---- the links along the bottom ----
       The strip every council site has: the Facebook page, "View on a map", the
       payments portal. Label and address, not five named social fields, so a
       council that wants Bluesky and a council that wants "Report an outage"
       are both served without this table ever being altered again. */
    const withLinks = await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerName: 'Demo Regional Council', footerPhone: '02 9821 9222',
      footerLinks: [
        { label: 'Facebook', url: 'https://facebook.com/democouncil' },
        // Typed the way a person pastes it out of a browser bar. Repaired
        // rather than refused: a missing scheme is not a mistake worth a
        // rejection message.
        { label: 'View on a map', url: 'maps.example.gov.au/civic-place' },
        // Somebody pressed "Add a link" and changed their mind. Dropped.
        { label: '', url: '' },
      ],
    });
    ok('A council can put its own labelled links at the bottom of every email',
      withLinks.status < 400 && (withLinks.body?.footerLinks || []).length === 2,
      JSON.stringify(withLinks.body?.footerLinks || []));
    ok('…a web address pasted without a scheme is repaired rather than refused, because that is how it '
      + 'comes out of a browser bar',
      (withLinks.body?.footerLinks || []).some((l) => l.url === 'https://maps.example.gov.au/civic-place'));
    const linkedHtml = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body.html;
    ok('…and they reach the bottom of the email as WORDS',
      /facebook\.com\/democouncil/.test(linkedHtml) && />Facebook</.test(linkedHtml));
    /* The rule the whole design turns on. An icon is an image; an image in an
       email is either an attachment on every message this council sends or a
       fetch from somebody's server the moment a resident opens it, which is a
       read receipt nobody asked for. 0259 refused a tracking pixel and 0260
       refused a hosted crest for the same reason. */
    ok('…and NOT as icons: the footer adds no image and no external fetch, which is the same rule that '
      + 'refused a tracking pixel and a hosted crest',
      !/<img[^>]*facebook/i.test(linkedHtml) && !/src="https?:\/\//.test(linkedHtml));

    /* A link a resident is invited to tap, in an email from their council, is
       the last place a scheme should be taken on trust. */
    const evilScheme = await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerLinks: [{ label: 'Pay now', url: 'javascript:alert(1)' }],
    });
    ok('A link that is not an ordinary web address is refused, and the refusal names which one',
      evilScheme.status === 400 && /Pay now/.test(evilScheme.body?.message || ''), evilScheme.body?.message || '');
    const halfLink = await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerLinks: [{ label: 'Facebook', url: '' }, { label: '', url: 'https://example.gov.au' }],
    });
    ok('…and a link with only one half filled in is refused rather than published as a dead word',
      halfLink.status === 400, halfLink.body?.message || '');
    const tooMany = await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerLinks: Array.from({ length: 9 }, (_, i) => ({ label: `L${i}`, url: 'https://example.gov.au' })),
    });
    ok('…and nine links is refused, because the strip is read at the bottom of an email on a phone',
      tooMany.status === 400, tooMany.body?.message || '');
    /* The database is the last line, not the first. The API is not the only way
       in and this column is read on every outbound email. */
    let dbRefused = false;
    try {
      await tdb.query(`UPDATE platform.email_letterhead SET footer_links = '[{"label":"x","url":"ftp://nope"}]'::jsonb WHERE id = 1`);
    } catch { dbRefused = true; }
    ok('…and the database refuses one written straight into the column, because the API is not the only way in',
      dbRefused);

    /* An empty field is LEFT OUT, not printed as a blank line — the same rule
       the detail table keeps for a merge field that did not resolve. */
    await P('/api/messaging/letterhead', {
      headerStyle: 'band', logoHeight: 44, footerEnabled: true,
      footerName: 'Demo Regional Council', footerPhone: '02 9821 9222',
    });
    const sparse = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body;
    ok('A contact detail the council has not filled in is left out, never printed as a blank line',
      /9821 9222/.test(sparse.html) && !/mailto:/.test(sparse.html) && !/Civic Place/.test(sparse.html));

    /* Switched on and entirely empty would draw a rule with nothing under it. */
    await P('/api/messaging/letterhead', { headerStyle: 'band', logoHeight: 44, footerEnabled: true });
    const emptyBlock = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body;
    ok('Switched on with nothing in it draws no block at all, rather than a rule with a name under it',
      !/border-top[^"]*"[^>]*>\s*<div style="color:#1f2430;font-weight:700"/.test(emptyBlock.html));

    /* ---- the crest ---- */
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64');
    await P('/api/config/council-brand/logo', { fileName: 'crest.png', dataBase64: png.toString('base64') });
    await P('/api/messaging/letterhead', { headerStyle: 'logo', logoHeight: 52, footerEnabled: false });

    const shown = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body;
    ok('THE CREST IS NEVER FETCHED FROM A SERVER. Nothing in a notice this product sends reaches out '
      + 'when it is opened — not for the logo, not for a font, not for a pixel',
      !/<img[^>]+src="https?:/i.test(shown.html) && !/fonts\.googleapis/.test(shown.html),
      (shown.html.match(/<img[^>]*>/) || ['(no image)'])[0].slice(0, 120));
    ok('On the staff preview it is a data URI, because a cid resolves to nothing inside an iframe',
      /<img[^>]+src="data:image\/png;base64,/.test(shown.html));
    ok('…and it carries the council’s name as alt text, so a client that blocks images still says who sent it',
      /alt="[^"]+"/.test(shown.html) && !/alt=""/.test(shown.html));
    ok('The band is drawn as well as the crest, so a blocked image never leaves a white page',
      shown.html.includes('font-weight:700'));

    /* THE SENT COPY IS THE cid, NOT THE DATA URI. A test send that quietly
       rendered something different from a real notice would defeat the one
       feature whose whole job is "see what your residents actually get". */
    const sentHtml = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }], inline: false,
    })).body;
    ok('Rendered for SENDING, the crest is a cid pointing at an attachment the message carries',
      /<img[^>]+src="cid:lgerp-council-logo"/.test(sentHtml.html),
      (sentHtml.html.match(/<img[^>]*src="[^"]*"/) || [''])[0].slice(0, 90));

    /* 'logo' chosen with no logo uploaded must not leave a white space where a
       crest was meant to be. */
    await api('DELETE', '/api/config/council-brand/logo', null, tok);
    const noCrest = (await P('/api/messaging/preview', {
      eventKey: 'waste_booking.collected', subject: 'x', blocks: [{ type: 'paragraph', text: 'y' }],
    })).body;
    ok('“Use our logo” with no logo uploaded falls back to the band rather than an empty header',
      !/<img/.test(noCrest.html) && /font-weight:700/.test(noCrest.html));

    await P('/api/messaging/letterhead', { headerStyle: 'band', logoHeight: 44, footerEnabled: false });

    /* =======================================================================
     * 8. DELETING WORDING PUTS THE BUILT-IN WORDING BACK
     * ===================================================================== */
    section('8. Taking the wording away is safe');
    ok('Wording can be deleted', (await api('DELETE', `/api/messaging/templates/${rid}`, null, tok)).status < 300);
    const after = ((await G('/api/messaging/events')).body || []).find((e) => e.key === 'service_request.raised');
    ok('…and the event goes back to the wording built into the product rather than to silence',
      !after.template_id);
    ok('Deleting wording does not touch the notices it already produced — they are what was sent',
      (await q(`SELECT 1 FROM property.notification_message WHERE event_key = 'service_request.raised'`)).length >= 2);

    /* =======================================================================
     * 9. THE SENT COPY — THE MESSAGE, NOT A DESCRIPTION OF IT
     *
     * The claim the council actually made: "the communications against a
     * customer were not storing a copy of the email that the customer received,
     * we need to be able to view the actual email that went to the customer not
     * just a transcript of what was sent."
     *
     * Everything above this point proves that the PREVIEW is the send. That is a
     * claim about two pieces of code agreeing today. This section proves
     * something different and stronger: that what a resident received in March is
     * still readable in March next year, after the wording has been rewritten and
     * the letterhead changed — which is the only version of the question a
     * council is ever asked on the telephone.
     *
     * So every assertion here is made against a REAL SEND through a real SMTP
     * conversation, and the central one compares the stored copy with the bytes
     * the mail server was handed, character for character.
     * ===================================================================== */
    section('9. The sent copy — the message the resident actually received');

    const sink = await startSmtpSink();
    await api('PATCH', '/api/email/settings', {
      enabled: true, provider: 'smtp', host: '127.0.0.1', port: sink.port, secure: false,
      fromEmail: 'council@demo.nsw.gov.au', fromName: 'Demonstration Shire Council',
    }, tok);

    /* Wording for the event this section sends, so the archive has a template to
       name. Section 8 deleted the one the earlier sections used, which is the
       point: a council's wording is editable and the sent copy has to outlive it. */
    const tplId = (await P('/api/messaging/templates', {
      eventKey: 'service_request.raised',
      name: 'Report received (archive test)',
      subject: 'We have your report {{reference}}',
      blocks: [
        { type: 'paragraph', text: 'Dear {{customerName}}, thank you for telling us about this.' },
        { type: 'details', rows: [{ label: 'Reference', value: '{{reference}}' }] },
      ],
    })).body?.id;
    ok('There is wording for the event this section sends', !!tplId);

    const marta = (await P('/api/customers', {
      first_name: 'Marta', last_name: 'Quill', email: 'marta.quill@example.test', consentGiven: true,
    })).body;
    ok('A resident to write to', !!marta?.id);

    const before = sink.messages.length;
    const sr9 = (await P('/api/sr/requests', {
      typeId: type.id, customerId: marta.id, location: '4 Kestrel Street', locationKind: 'address',
      description: 'The streetlight outside is out', lodgedBy: 'customer',
    })).body;
    ok('A request is lodged, which is what raises the notice', !!sr9?.id);

    /* The message ADDRESSED TO HER, not "whatever reached the sink last". Earlier
       sections queued notices for another resident that had nowhere to go until
       this section configured a mail server, so the sink receives a backlog the
       moment it opens and the last arrival is very often somebody else's. */
    const wire = await until(async () => (sink.messages.slice(before)
      .find((m) => /^To: marta\.quill@example\.test\s*$/m.test(m)) || null));
    ok('THE EMAIL ACTUALLY WENT. A real SMTP conversation, with a real DATA block',
      !!wire, wire ? `${wire.length} bytes on the wire` : 'nothing reached the sink');

    const commRow = await until(async () => (await api('GET', `/api/communications?entity=customer&id=${marta.id}`, null, tok))
      .body?.find((c) => c.kind === 'email' && c.direction === 'outbound') || null);
    ok('The email is on the resident’s own file', !!commRow, JSON.stringify(commRow || {}).slice(0, 160));
    ok('…and the timeline says there is a copy to open, rather than leaving an officer to guess',
      commRow?.hasSentCopy === true);

    const copy = (await api('GET', `/api/communications/${commRow.id}/message`, null, tok)).body;
    ok('AN OFFICER CAN OPEN THE MESSAGE. Not the template, not a transcript: the message',
      !!copy?.id && typeof copy?.html === 'string' && copy.html.length > 200,
      `${(copy?.html || '').length} characters`);

    /* THE ASSERTION THIS WHOLE FEATURE EXISTS FOR. */
    const wireHtml = mimePart(wire || '', 'text/html');

    ok('THE STORED COPY IS BYTE FOR BYTE WHAT THE MAIL SERVER WAS HANDED — the DATA block '
      + 'taken off the wire, its transfer encoding, folding, dot-stuffing and CRLF '
      + 'canonicalisation undone, is character for character the stored body. Not a re-render, '
      + 'not a reconstruction, not the template as it reads today',
      !!wireHtml && wireHtml === copy.html,
      !wireHtml ? 'no text/html part was found on the wire'
        : wireHtml === copy.html ? `${wireHtml.length} characters, identical`
          : `wire ${wireHtml.length} vs stored ${(copy.html || '').length}`);
    const wireText = mimePart(wire || '', 'text/plain');
    ok('…and so is the plain-text alternative part, which is what a resident on an old '
      + 'mail client actually read', !!wireText && wireText === copy.text,
      wireText === copy.text ? `${(wireText || '').length} characters` : `wire ${(wireText || '').length} vs stored ${(copy.text || '').length}`);

    ok('The subject stored is the subject sent', copy.subject === 'We have your report ' + sr9.referenceNumber,
      `${copy.subject}`);
    ok('The recipient stored is the address it was ADDRESSED TO, not one re-derived from the '
      + 'customer record afterwards', copy.toAddress === 'marta.quill@example.test', copy.toAddress);
    ok('…and so is the sender, which is what a resident quotes back when they ring',
      copy.fromEmail === 'council@demo.nsw.gov.au' && copy.fromName === 'Demonstration Shire Council');
    ok('The archive records WHEN it left and that the mail server took it',
      copy.outcome === 'sent' && !!copy.sentAt, `${copy.outcome} ${copy.sentAt}`);
    ok('…and the transport’s own Message-ID, which is the only thing that finds this message '
      + 'in the council’s mail logs, where a bounce actually lands',
      /^<.+>$/.test(copy.messageId || ''), copy.messageId);

    ok('THE WORDING THAT PRODUCED IT IS NAMED, with the version — a template is edited in place, '
      + 'so the name alone does not say which words were merged',
      copy.templateName === 'Report received (archive test)' && !!copy.templateUpdatedAt,
      `${copy.templateName} @ ${copy.templateUpdatedAt}`);

    ok('IT SAYS WHAT IT IS. The screen is told, in a sentence, that this is the message as it was '
      + 'handed to the mail server and not the raw file the mail server built from it',
      copy.fidelity === 'parts' && /handed to the mail server/i.test(copy.fidelityNote || ''),
      (copy.fidelityNote || '').slice(0, 60));

    /* THE COPY AND THE OUTCOME ARE ONE READ. Two screens, two answers, is the
       thing a resident rings up about. */
    ok('The delivery outcome is readable BESIDE the copy rather than on another screen',
      copy.deliveryStatus === 'delivered' && copy.deliveryChannel === 'email', copy.deliveryStatus);
    /* RE-READ, rather than reusing the row captured before the message was sent.
     * `commRow` above is fetched as soon as the communication EXISTS, which is
     * earlier than the delivery outcome lands on it: the send is a queued job,
     * and the status is written when the mail server takes the message. So the
     * captured row can still say `queued` while the copy read a moment later
     * says `delivered`, and this assertion failed on a loaded machine while
     * passing every time the suite was run on its own — a false red, which is
     * the worst kind, because it teaches people to re-run the gate rather than
     * read it.
     * It is also the more honest assertion: what matters is what an officer
     * opening the file NOW sees, not what the row said while the job was still
     * in flight. `until` is the same settle the rest of this suite uses. */
    const commRowNow = await until(async () => (await api('GET', `/api/communications?entity=customer&id=${marta.id}`, null, tok))
      .body?.find?.((r) => r.id === commRow.id && r.deliveryStatus === 'delivered'));
    ok('…and the timeline row carries it too, so an officer scanning the file can see at a glance '
      + 'which messages arrived', commRowNow?.deliveryStatus === 'delivered', commRowNow?.deliveryStatus ?? 'never settled');

    /* -------------------------------------------------------------------
     * THE WORDING CHANGES AND THE SENT COPY DOES NOT. This is the whole
     * argument for keeping the bytes rather than the ingredients.
     * ----------------------------------------------------------------- */
    await P('/api/messaging/templates', {
      id: tplId, eventKey: 'service_request.raised', name: 'Report received (rewritten)',
      subject: 'Completely different words now',
      blocks: [{ type: 'paragraph', text: 'Nothing like what was sent.' }],
    });
    const afterEdit = (await api('GET', `/api/communications/${commRow.id}/message`, null, tok)).body;
    ok('REWRITING THE WORDING DOES NOT REWRITE WHAT WAS SENT. Re-rendering the template today '
      + 'reproduces what would be sent today, which is why the bytes are kept',
      afterEdit.html === copy.html && afterEdit.subject === copy.subject);

    /* -------------------------------------------------------------------
     * WHAT TRAVELLED WITH IT. The council's crest rides inside the message as
     * an attachment the HTML points at with cid: (migration 0260), so it is the
     * one attachment every notice has, and the archive has to keep it.
     * ----------------------------------------------------------------- */
    const crestPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await P('/api/config/council-brand/logo', { fileName: 'crest.png', dataBase64: crestPng });
    await P('/api/messaging/letterhead', { headerStyle: 'logo', logoHeight: 44, footerEnabled: false });
    const beforeCrest = sink.messages.length;
    const sr9b = (await P('/api/sr/requests', {
      typeId: type.id, customerId: marta.id, location: '6 Kestrel Street', locationKind: 'address',
      description: 'And the one next to it', lodgedBy: 'customer',
    })).body;
    await until(async () => (sink.messages.length > beforeCrest ? true : null));
    const crestCopyId = await until(async () => {
      const rows = (await api('GET', `/api/communications?entity=customer&id=${marta.id}`, null, tok)).body || [];
      const r = rows.filter((c) => c.kind === 'email' && c.hasSentCopy).find((c) => c.id !== commRow.id);
      return r?.id || null;
    });
    const crestCopy = crestCopyId
      ? (await api('GET', `/api/communications/${crestCopyId}/message`, null, tok)).body : null;
    ok('A second notice went out with the council’s crest', !!crestCopy && !!sr9b?.id);
    const crest = (crestCopy?.attachments || []).find((a) => a.cid);
    ok('THE ATTACHMENT IS KEPT, BYTES AND ALL — not a reference to a file that is regenerated on '
      + 'demand, because a statement attached in March shows the balance as it stood in March',
      !!crest && crest.held === true && crest.byteLength > 0 && !!crest.sha256,
      JSON.stringify(crest || {}));
    ok('…and it is marked as travelling INSIDE the message, so the screen can say why a cid: image '
      + 'does not display outside a mail client rather than looking broken',
      /^cid:/.test(`cid:${crest?.cid || ''}`) && !!crest?.cid);
    const attBytes = await api('GET', `/api/communications/${crestCopyId}/message/attachments/${crest.id}`, null, tok);
    ok('An officer can save the attachment, and it comes back inert — never rendered at this app’s '
      + 'own origin, which is where the session token lives',
      attBytes.status < 300, `status ${attBytes.status}`);

    /* =======================================================================
     * 9b. THE SENT COPY IS THE SAME WORDS A THIRD TIME
     * ===================================================================== */
    section('9b. A stored copy this reader may not read');
    /* WHY THIS IS HERE AND NOT IN db/notificationtest.js.
     *
     * Deciding a rates hardship application writes the officer's own reason into
     * the notice the resident receives, and that reason is a household's
     * financial circumstances. `rates.hardship_read` governs it in the rates
     * module; migration 0278 closed the notice REGISTER, which read it on
     * notifications.view; migration 0280 closed the resident's own TIMELINE,
     * which read it on customers.view. The third store is this one — the rendered
     * email, kept byte for byte by migration 0276 and opened by the "Sent copy"
     * button on that same timeline.
     *
     * Proving it needs a real SMTP conversation, because a copy is only archived
     * when a message is actually handed to a transport. This section has a mail
     * server and notificationtest does not, which is the whole reason the
     * assertion lives here; §12c of that suite holds the timeline half.
     *
     * AND THE ARCHIVE CARRIES NO MARKING OF ITS OWN. It derives one from the
     * communication row it hangs off, because the only read of it starts there —
     * so what is really being asserted below is that the derivation reaches, and
     * that the download route refuses independently of the screen. */
    const hardAssessM = (await q(`SELECT id FROM property.rate_assessment ORDER BY created_at LIMIT 1`))[0];
    const REASON_M = 'the mortgage arrears you listed are held against another property';
    const hardCust = (await P('/api/customers', {
      first_name: 'Dessie', last_name: 'Oakhurst', email: 'dessie.oakhurst@example.test', consentGiven: true,
    })).body;
    const hardAppM = hardAssessM && hardCust?.id ? (await q(
      `INSERT INTO property.hardship_application
         (assessment_id, applicant_customer_id, relief_type, status, applied_date)
       VALUES ($1::uuid, $2::uuid, 'extension', 'applied', current_date) RETURNING id`,
      [hardAssessM.id, hardCust.id]))[0] : null;
    const decidedM = hardAppM
      ? await api('PATCH', `/api/rates/hardship/${hardAppM.id}/decision`,
          { decision: 'declined', decisionReason: REASON_M }, tok)
      : { status: 0 };
    ok('A hardship application is decided, and the refusal letter goes out by email',
      decidedM.status < 300, `HTTP ${decidedM.status}`);

    const hardComm = await until(async () => {
      const rows = (await api('GET', `/api/communications?entity=customer&id=${hardCust.id}`, null, tok)).body || [];
      return rows.find((c) => c.kind === 'email' && c.hasSentCopy) || null;
    }, 30000);
    ok('The letter is on the resident’s file with a stored copy to open', !!hardComm?.id,
      hardComm ? `${hardComm.subject}` : 'no archived email reached the file');

    if (hardComm?.id) {
      const asAdmin = (await api('GET', `/api/communications/${hardComm.id}/message`, null, tok)).body;
      ok('THE DECISION REASON IS IN THE STORED COPY — which is the disclosure: a screen that hides '
        + 'the timeline body and not the message behind it has hidden nothing',
        String(asAdmin?.html || '').includes(REASON_M) || String(asAdmin?.text || '').includes(REASON_M),
        `${(asAdmin?.html || '').length} characters of stored body`);

      const mkProbe = async (label, username, permissions) => {
        const role = (await P('/api/roles', { name: label, permissions })).body;
        await P('/api/users', { username, password: 'archive-probe-11', displayName: label, roleId: role?.id });
        await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username=$1`, [username]);
        return (await api('POST', '/api/auth/login', { username, password: 'archive-probe-11' })).body?.token || null;
      };
      const custTok = await mkProbe('Archive probe customers.view', 'msg.cust', ['customers.view']);
      const hardTok = await mkProbe('Archive probe customers and hardship', 'msg.custhard',
        ['customers.view', 'rates.hardship_read']);
      ok('Two probe accounts sign in: customers.view, and customers.view with rates.hardship_read',
        !!custTok && !!hardTok);

      const copyCust = await api('GET', `/api/communications/${hardComm.id}/message`, null, custTok);
      ok('AN OFFICER WITH customers.view AND NO RATES PERMISSION CANNOT OPEN THE WORDS OF THE '
        + 'STORED COPY', copyCust.status === 200 && !copyCust.body?.html && !copyCust.body?.text
        && !JSON.stringify(copyCust.body || {}).includes(REASON_M),
        `HTTP ${copyCust.status}`);
      ok('…and is told so in a sentence, rather than shown an empty frame that reads as a message '
        + 'the council sent blank',
        copyCust.body?.bodyWithheld === true
        && /rates\.hardship_read/.test(String(copyCust.body?.bodyWithheldNote || '')),
        String(copyCust.body?.bodyWithheldNote || '').slice(0, 60));
      ok('…while EVERYTHING ABOUT THE SEND STANDS: who it went to, who it came from, its subject, '
        + 'when it left and whether the mail server took it',
        copyCust.body?.toAddress === 'dessie.oakhurst@example.test' && !!copyCust.body?.subject
        && copyCust.body?.outcome === 'sent' && !!copyCust.body?.sentAt,
        `${copyCust.body?.outcome} to ${copyCust.body?.toAddress}`);

      /* THE BYTES, WHICH ARE THE SAME DISCLOSURE IN A DIFFERENT CONTAINER. The
         crest is the attachment every notice carries; a future marked notice
         could carry a statement of account instead, and the route has to refuse
         on the marking rather than on the screen not drawing a button. */
      const hardAtt = (copyCust.body?.attachments || [])[0];
      ok('The attachment MANIFEST still stands — the council can say what travelled with it',
        !!hardAtt?.id && !!hardAtt?.byteLength, JSON.stringify(hardAtt || {}).slice(0, 90));
      ok('…and it is marked as not this reader’s to open, in the same words',
        !!hardAtt?.withheldReason && /rates\.hardship_read/.test(String(hardAtt.withheldReason)));
      const attRefused = hardAtt
        ? await api('GET', `/api/communications/${hardComm.id}/message/attachments/${hardAtt.id}`, null, custTok)
        : { status: 0 };
      ok('THE DOWNLOAD ROUTE REFUSES IT SERVER-SIDE, because a button the screen does not draw is '
        + 'not a permission check', attRefused.status === 403, `HTTP ${attRefused.status}`);

      const copyHard = await api('GET', `/api/communications/${hardComm.id}/message`, null, hardTok);
      ok('An officer with rates.hardship_read READS THE STORED COPY exactly as before — the gate is '
        + 'not “refuse everybody”',
        copyHard.status === 200 && !copyHard.body?.bodyWithheld
        && (String(copyHard.body?.html || '') + String(copyHard.body?.text || '')).includes(REASON_M),
        `HTTP ${copyHard.status}`);
      const attAllowed = hardAtt
        ? await api('GET', `/api/communications/${hardComm.id}/message/attachments/${hardAtt.id}`, null, hardTok)
        : { status: 0 };
      ok('…and can save what travelled with it', attAllowed.status < 300, `HTTP ${attAllowed.status}`);

      /* AN ORDINARY LETTER IS UNTOUCHED. A marking that caught everything would
         pass every assertion above and leave the archive unreadable for the
         officer it was built for. */
      const ordinaryCopy = await api('GET', `/api/communications/${commRow.id}/message`, null, custTok);
      ok('AN ORDINARY STORED COPY IS READ ON customers.view EXACTLY AS IT ALWAYS WAS',
        ordinaryCopy.status === 200 && !ordinaryCopy.body?.bodyWithheld
        && typeof ordinaryCopy.body?.html === 'string' && ordinaryCopy.body.html.length > 200,
        `HTTP ${ordinaryCopy.status}, ${(ordinaryCopy.body?.html || '').length} characters`);
    }

    /* ONE COPY OF A SHARED BODY. The volume decision, asserted rather than
       assumed. `/api/email/test` sends a fixed sentence, so sending it three
       times is three messages whose bodies are identical to the byte — which is
       exactly the shape of a council-wide notice with no merge field in it, and
       the case that decides whether a 40,000-recipient send costs 15 MB or
       108 MB. */
    const NEEDLE = 'Your email settings are working';
    const partsBefore = Number((await q(
      `SELECT count(*)::int AS n FROM property.sent_message_part WHERE content LIKE $1`, [`%${NEEDLE}%`]))[0].n);
    for (let i = 0; i < 3; i++) await P('/api/email/test', { to: 'marta.quill@example.test' });
    const partsAfter = Number((await q(
      `SELECT count(*)::int AS n FROM property.sent_message_part WHERE content LIKE $1`, [`%${NEEDLE}%`]))[0].n);
    const msgsAfter = Number((await q(
      `SELECT count(*)::int AS n FROM property.sent_message m JOIN property.sent_message_part p ON p.id = m.html_part_id
        WHERE p.content LIKE $1`, [`%${NEEDLE}%`]))[0].n);
    ok('IDENTICAL BODIES ARE STORED ONCE AND SHARED. Three messages, three archive rows, ONE body — '
      + 'which on a 40,000-recipient broadcast is the difference between 15 MB and 108 MB, measured',
      partsBefore === 0 && partsAfter === 1 && msgsAfter === 3,
      `${partsAfter} stored body for ${msgsAfter} messages`);

    /* -------------------------------------------------------------------
     * A FAILED SEND IS A DIFFERENT THING FROM A DELIVERED ONE, and a resident
     * asks about both. With the sink closed there is nothing listening on the
     * port, so the send fails the way a council's mail server failing fails.
     * ----------------------------------------------------------------- */
    await sink.close();
    const failedSr = (await P('/api/sr/requests', {
      typeId: type.id, customerId: marta.id, location: '8 Kestrel Street', locationKind: 'address',
      description: 'A third one', lodgedBy: 'customer',
    })).body;
    const failedRow = await until(async () => (await q(
      `SELECT id, outcome, error, sent_at, subject, to_address FROM property.sent_message
        WHERE outcome = 'failed' ORDER BY attempted_at DESC LIMIT 1`))[0] || null, 30000);
    ok('A SEND THAT FAILED IS ARCHIVED TOO, with what the mail server said — "you told me you '
      + 'emailed me and I never got it" is only answerable if the council kept what it tried to send',
      !!failedRow && !!failedRow.error, failedRow ? String(failedRow.error).slice(0, 70) : 'nothing recorded');
    ok('…and it is DISTINGUISHABLE from a delivered one: no sent_at, and an outcome that says so',
      failedRow?.outcome === 'failed' && failedRow?.sent_at === null && !!failedSr?.id);
    ok('…while the message it tried to send is still there to read', !!failedRow?.subject);
    const failedBody = Number((await q(
      `SELECT count(*)::int AS n FROM property.sent_message m JOIN property.sent_message_part p ON p.id = m.html_part_id
        WHERE m.id = $1`, [failedRow.id]))[0].n);
    ok('…including its body, which is the part somebody will want to re-send', failedBody === 1);

    /* -------------------------------------------------------------------
     * IT DOES NOT LIVE FOR EVER. A council's outgoing correspondence is a
     * record, and a new table that grows without a decision attached to it is
     * the defect this product exists to make impossible.
     * ----------------------------------------------------------------- */
    await tdb.query(`UPDATE property.sent_message SET attempted_at = now() - interval '30 days' WHERE id = $1`, [failedRow.id]);
    const disposed = await until(async () => (await q(
      `SELECT disposed_at, subject, to_address, html_part_id FROM property.sent_message WHERE id = $1`,
      [failedRow.id]))[0]?.disposed_at ? (await q(
      `SELECT disposed_at, subject, to_address, html_part_id FROM property.sent_message WHERE id = $1`,
      [failedRow.id]))[0] : null, 30000);
    ok('A STORED EMAIL BODY IS NOT KEPT FOR EVER BY ACCIDENT. Past its horizon the archive is '
      + 'disposed of on the ordinary maintenance tick, in bounded batches, like the audit log and '
      + 'the delivery rows before it', !!disposed, disposed ? String(disposed.disposed_at) : 'not disposed');
    ok('…and disposal means the body, the subject and the recipient are GONE, not nulled out of '
      + 'the screen while sitting in the table',
      disposed?.subject === null && disposed?.to_address === null && disposed?.html_part_id === null);
    ok('…while a stub says it happened, so the screen can tell "disposed of under the retention" '
      + 'apart from "this build never kept a copy"',
      Number((await q(`SELECT count(*)::int AS n FROM property.sent_message WHERE id = $1`, [failedRow.id]))[0].n) === 1);

    /* -------------------------------------------------------------------
     * AN ERASURE REACHES IT. This is the one that decides whether the feature
     * may ship at all: the archive is the full text of correspondence with a
     * named resident, and a council that cannot destroy it cannot honour a
     * request under the PPIP Act.
     * ----------------------------------------------------------------- */
    const storedBodies = await q(
      `SELECT m.id, p.content FROM property.communication c
         JOIN property.sent_message m ON m.id = c.sent_message_id
         JOIN property.sent_message_part p ON p.id = m.html_part_id
        WHERE c.entity_code = 'customer' AND c.record_id = $1`, [marta.id]);
    ok('Before the erasure, the resident’s own name is in a stored body — which is the whole '
      + 'reason this has to be reachable',
      storedBodies.length >= 1 && storedBodies.some((s) => /Marta Quill/.test(s.content)),
      `${storedBodies.length} bodies`);

    const roles = (await G('/api/roles')).body || [];
    const poRole = roles.find((x) => x.code === 'privacy_officer');
    const rmRole = roles.find((x) => x.code === 'records_manager');
    const signIn = async (u, pw) => (await api('POST', '/api/auth/login', { username: u, password: pw })).body?.token || null;
    const makeUser = async (u, roleId) => {
      await P('/api/users', { username: u, displayName: u, roleId, password: 'initial-pw-1' });
      const t1 = await signIn(u, 'initial-pw-1');
      await api('POST', '/api/auth/change-password', { oldPassword: 'initial-pw-1', newPassword: 'settled-pw-2' }, t1);
      return signIn(u, 'settled-pw-2');
    };
    const poTok = await makeUser('msg_privacy_officer', poRole.id);
    const rmTok = await makeUser('msg_records_manager', rmRole.id);
    // Nothing of this resident's is still open, so the assessment has nothing to
    // stop it — this section is about the archive, not about the blocking rules.
    await tdb.query(`UPDATE property.service_request SET finalised_date = now(), status_id =
                       (SELECT id FROM property.sr_status WHERE is_final ORDER BY sort_order LIMIT 1)
                      WHERE customer_id = $1`, [marta.id]);
    /* Build 62: let the mail queue drain first. A message queued earlier in this suite
       can still be waiting in platform.job when the suite runs beside others; sent
       after the officer's preview, it made the preview a row or more short of what was
       erased (sent_message 5/6, then 5/8). The suite's database is its own, so an
       empty email queue means nothing addressed to her is still on its way. */
    await until(async () => Number((await tdb.query(
      `SELECT count(*) FROM platform.job WHERE queue = 'email' AND status IN ('queued','running')`)).rows[0].count) === 0,
      120000, 500);
    await new Promise((r) => setTimeout(r, 1500));
    const erReq = (await api('POST', '/api/privacy/erasure-requests', {
      customerId: marta.id, source: 'request', requesterName: 'Marta Quill',
      requesterRelation: 'self', identityEvidence: 'NSW driver licence sighted at the counter',
      grounds: 'Please remove my details.',
    }, poTok)).body?.id;
    await api('POST', `/api/privacy/erasure-requests/${erReq}/verify`, { method: 'NSW driver licence sighted in person' }, poTok);
    const assess = await api('POST', `/api/privacy/erasure-requests/${erReq}/assess`, { notes: 'Nothing outstanding.' }, poTok);
    ok('THE ERASURE PLAN NAMES THE SENT COPIES. A decision a records officer reads before '
      + 'authorising an irreversible act has to say what is about to be destroyed',
      (assess.body?.willErase || []).some((e) => e.entity === 'property.sent_message' && e.rows > 0)
      && (assess.body?.willErase || []).some((e) => e.entity === 'property.sent_message_part' && e.rows > 0),
      (assess.body?.willErase || []).filter((e) => /sent_message/.test(e.entity)).map((e) => `${e.entity}(${e.rows})`).join(', '));
    ok('…and it can proceed', assess.body?.canProceed === true,
      JSON.stringify((assess.body?.blockers || []).map((b) => b.code)));
    await api('POST', `/api/privacy/erasure-requests/${erReq}/decide`, { decision: 'approve', reason: 'Valid request.' }, poTok);
    await api('POST', `/api/privacy/erasure-requests/${erReq}/execute`, {}, rmTok);
    const erDone = await until(async () => {
      const st = (await api('GET', `/api/privacy/erasure-requests/${erReq}`, null, rmTok)).body;
      return ['completed', 'failed'].includes(st?.status) ? st : null;
    }, 90000, 1000);
    ok('The erasure completes', erDone?.status === 'completed', erDone ? `${erDone.status}: ${erDone.error || ''}` : 'timed out');
    /* The property that made the ordering of those three plan entries a design
       decision rather than a tidiness one. A `where` that is answered differently
       once an earlier entry has run previews as one number and deletes another —
       which is a records officer authorising an irreversible act against a
       description of it that was wrong. */
    const previewVsResult = await q(
      `SELECT p.entity, p.rows_affected AS previewed, r.rows_affected AS actual
         FROM property.erasure_target p
         JOIN property.erasure_target r ON r.request_id = p.request_id AND r.seq = p.seq AND r.phase = 'result'
        WHERE p.request_id = $1 AND p.phase = 'preview' AND p.entity LIKE 'property.sent_message%'
        ORDER BY p.seq`, [erReq]);
    ok('WHAT THE OFFICER WAS SHOWN IS WHAT WAS DESTROYED. Each sent-copy entry counted the same '
      + 'rows before and after, which is only true because none of the three navigates through '
      + 'another',
      previewVsResult.length === 3 && previewVsResult.every((r) => Number(r.previewed) === Number(r.actual)),
      previewVsResult.map((r) => `${r.entity.replace('property.', '')} ${r.previewed}/${r.actual}`).join(', '));
    ok('AN ERASURE REACHES THE STORED EMAIL BODY. Nothing in the archive still names the resident',
      Number((await q(`SELECT count(*)::int AS n FROM property.sent_message_part WHERE content ILIKE '%Marta Quill%'`))[0].n) === 0);
    /* WHEN THIS ONE FAILS IT HAS TO SAY WHAT SURVIVED. The plan reaches sent
       copies through property.communication scoped to the CUSTOMER, so a send
       filed against some other entity is a copy the erasure never sees, and a
       bare "expected 0" leaves nobody able to tell which. */
    const survivors = await q(
      `SELECT m.id, m.subject, m.to_address,
              (SELECT string_agg(DISTINCT c.entity_code, ',') FROM property.communication c
                WHERE c.sent_message_id = m.id) AS filed_against
         FROM property.sent_message m
        WHERE m.to_address ILIKE '%marta.quill%'`);
    ok('…and the sent copies themselves are gone, not merely unlinked',
      survivors.length === 0,
      survivors.length
        ? survivors.map((r) => `"${r.subject}" filed against ${r.filed_against || 'NOTHING'}`).join(' | ')
        : 'nothing addressed to her is left in the archive');
    ok('THE POST-ERASURE SWEEP CAN SEE INSIDE A STORED BODY, which is why it is a text column and '
      + 'never a compressed one: a certificate that says "nothing remains" over a table the search '
      + 'could not read is worse than no certificate',
      (erDone?.result?.verification?.remaining || []).every((r) => !/sent_message/.test(r.entity))
      && Number(erDone?.result?.verification?.scannedColumns || 0) > 100,
      `${erDone?.result?.verification?.scannedColumns} columns scanned`);
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  MESSAGE TEMPLATES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  A council can change what its notices say, and cannot break them.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Message Templates self-test could not run:', e.message); process.exit(2); });
