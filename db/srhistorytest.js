/* =============================================================================
 * LGERP self-test — THE SERVICE REQUEST HISTORY, LOADED.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * The service request register is the largest a council holds — between forty
 * thousand and a quarter of a million rows, open and closed — and it was the
 * biggest dataset in the product with no way in. With no loader for it the only
 * honest answer was that the history stays in the old system, which means
 * keeping the old system, which means the cutover never finishes.
 *
 * Six things in it are the kind that are invisible until long after go-live, and
 * each one has a section here:
 *
 *   1. THE SEARCH. search_text is a derived column maintained by a trigger
 *      (migration 0265), and that trigger was an ORIGIN trigger. The bulk loader
 *      runs under `session_replication_role = replica`, which turns ORIGIN
 *      triggers off — so every migrated request would have been written with
 *      search_text NULL and a council's whole history would have been invisible
 *      to the one search their staff use all day. The register would have listed
 *      them. The search box would have found none of them. Migration 0292 marks
 *      it ENABLE ALWAYS, and section 3 is what holds that.
 *
 *   2. THE COUNTER. Request references are minted as BARE NUMBERS starting at
 *      1000. A council whose legacy references are numeric loads request 48201
 *      and then, in two or three years, the counter reaches 48201 and the unique
 *      index refuses a resident's brand-new request for no reason anybody can
 *      see. Section 4.
 *
 *   3. A NOTE WITH NO IDENTITY. property.sr_comment deliberately has no unique
 *      constraint — two officers can leave the same note on the same day and
 *      both are real — so every re-run of a corrected notes file during a
 *      rehearsal would have added a second copy of every note. Section 6.
 *
 *   4. THE CONTRADICTIONS. Closed before it was received; open and carrying a
 *      date closed. Those are refused, by name, because whichever way they were
 *      read a report would be wrong. Everything else loads and is SAID.
 *      Section 2.
 *
 *   5. THE BACKLOG. An open request arrives as work still to do, on the
 *      dashboards and in the overdue figures, and it has to carry a workflow so
 *      it can be finished here. A closed one must NOT, or the screens invite
 *      somebody to advance a request that finished four years ago. Section 5.
 *
 *   6. THE RESIDENT. A request whose customer could not be matched loads against
 *      its location and belongs to nobody, which means no resident sees it. That
 *      is the safe direction and it is also a thing a council has to be TOLD, in
 *      a number, before they commit. Section 7.
 *
 * Run:  node srhistorytest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_srhistory';
const PORT = 4225;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);
/** The row-at-a-time door: same loaders, one transaction, an answer when done. */
const load = (entity, rows, preview = false) => P('/api/migration/load/' + entity, { rows, preview });

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

/** The batch door — upload the CSV, start it, poll to a terminal status. */
async function runBatch(entity, text, { mode = 'commit' } = {}) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  const r = await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content: text });
  if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 600; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return p;
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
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
  console.log('LGERP service request history self-test — building a throwaway test database…');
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
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const val = async (sql, p = []) => { const r = await one(sql, p); return r ? Object.values(r)[0] : null; };
  const num = async (sql, p = []) => Number(await val(sql, p));

  try {
    /* ===================================================================== */
    section('1. THE DATASET IS IN THE WIZARD, IN THE RIGHT PLACE');
    const plan = (await G('/api/migration/plan')).body;
    const keys = (plan.steps || []).map((s) => s.key);
    ok('The service request history is a step a council can see', keys.includes('requests'),
      `${keys.length} step(s): ${keys.join(' → ')}`);
    ok('…and the notes are a second step, because a request has many notes and an extract comes out that way',
      keys.includes('request_notes'));
    ok('The notes come AFTER the requests, so every note has a request to belong to',
      keys.indexOf('requests') < keys.indexOf('request_notes'));
    ok('…and the history comes after customers, so a request can be joined to the resident who reported it',
      keys.indexOf('customer') < keys.indexOf('requests'));

    /* THE SHIPPED TEMPLATE'S OWN WORKED EXAMPLE HAS TO LOAD. The first thing a
       council does is download it and fill it in, and a template whose example
       row is refused teaches them the file format is wrong when it is ours. */
    const templ = (await G('/api/migration/template/requests')).text;
    ok('The downloadable template names every column the loader reads',
      /Request Reference/.test(templ) && /Date Received/.test(templ) && /Loaded From/.test(templ),
      templ.split('\n')[0].slice(0, 90));
    const templAnalysis = (await P('/api/migration/analyse', { entity: 'requests', sample: templ })).body;
    const unmatched = (templAnalysis.valueMapping || [])
      .flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
    ok('…and every lookup value in its own worked example is one this council would accept',
      unmatched.length === 0, unmatched.join(', ') || 'all matched');

    /* ===================================================================== */
    section('2. WHAT IS REFUSED, AND WHAT IS ONLY SAID');
    const typeCode = await val(`SELECT code FROM property.sr_request_type ORDER BY code LIMIT 1`);
    const openStatus = await val(`SELECT code FROM property.sr_status WHERE NOT is_final ORDER BY sort_order LIMIT 1`);
    const closedStatus = await val(`SELECT code FROM property.sr_status WHERE is_final ORDER BY sort_order LIMIT 1`);
    const cnum = await val(`SELECT customer_number FROM property.customer ORDER BY customer_number LIMIT 1`);
    const pnum = await val(`SELECT property_number FROM property.property ORDER BY property_number LIMIT 1`);
    ok('The demonstration council has the catalogue a history load needs', !!typeCode && !!openStatus && !!closedStatus,
      `type ${typeCode}, open ${openStatus}, closed ${closedStatus}`);

    const base = { requestType: typeCode, status: openStatus, description: 'Probe', receivedDate: '01/07/2024' };
    const backwards = await load('requests', [{ ...base, referenceNumber: 'ZZ-BACK', status: closedStatus, finalisedDate: '01/06/2024' }], true);
    ok('A request closed BEFORE it was received is refused, and the refusal says what it would have done to the averages',
      /closed before it was reported/i.test(backwards.body?.errors?.[0]?.message || ''),
      (backwards.body?.errors?.[0]?.message || '').slice(0, 120));

    const openAndClosed = await load('requests', [{ ...base, referenceNumber: 'ZZ-BOTH', finalisedDate: '05/07/2024' }], true);
    ok('A request that is open AND carries a date closed is refused — it would be in the backlog and in the completions at once',
      /not a closed status/i.test(openAndClosed.body?.errors?.[0]?.message || ''),
      (openAndClosed.body?.errors?.[0]?.message || '').slice(0, 120));

    const noDate = await load('requests', [{ ...base, referenceNumber: 'ZZ-NODATE' }, { ...base, referenceNumber: 'ZZ-NODATE2', receivedDate: '' }], true);
    ok('A request with no date received is refused, because every report counts requests by the month they arrived',
      (noDate.body?.errors || []).some((e) => /Date Received is required/i.test(e.message || '')),
      (noDate.body?.errors?.[0]?.message || '').slice(0, 110));

    const noRef = await load('requests', [{ ...base, description: 'No reference' }], true);
    ok('A request with no reference is refused — it is what the resident quotes and what a re-load matches on',
      /Request Reference is required/i.test(noRef.body?.errors?.[0]?.message || ''));

    const badType = await load('requests', [{ ...base, referenceNumber: 'ZZ-TYPE', requestType: 'Not A Real Type' }], true);
    ok('A request type this council does not have is refused by NAMING the ones it does',
      /is not one of ours/.test(badType.body?.errors?.[0]?.message || '')
      && /in total/.test(badType.body?.errors?.[0]?.message || ''),
      (badType.body?.errors?.[0]?.message || '').slice(0, 110));

    const badRating = await load('requests', [{ ...base, referenceNumber: 'ZZ-RATE', rating: '9' }], true);
    ok('A satisfaction rating outside 1 to 5 is refused', /not one of 1 to 5/.test(badRating.body?.errors?.[0]?.message || ''));

    const badCust = await load('requests', [{ ...base, referenceNumber: 'ZZ-CUST', customerNumber: 'NOSUCH' }], true);
    ok('A customer number that is not in the register is refused, and the refusal says what to do instead',
      /is not in the register/.test(badCust.body?.errors?.[0]?.message || '')
      && /leave the column blank/.test(badCust.body?.errors?.[0]?.message || ''),
      (badCust.body?.errors?.[0]?.message || '').slice(0, 120));

    /* ===================================================================== */
    section('3. A REAL HISTORY, THROUGH THE BATCH DOOR THE WIZARD USES');
    const HEADER = ['Request Reference', 'Request Type', 'Status', 'Description', 'Date Received',
                    'Date Closed', 'Customer Number', 'Property Number', 'Location', 'Priority',
                    'Lodged By', 'Officer', 'Satisfaction Rating', 'Loaded From'];
    const history = csv(HEADER, [
      // A closed request, joined to a resident and a property, with everything.
      ['CRM-2019-004182', typeCode, closedStatus, 'Large pothole in the westbound lane opposite the school',
       '14/08/2019', '22/08/2019', cnum, pnum, '', 'high', 'customer', 'A Officer', '4', 'Civica Authority'],
      // An OPEN request: the council's backlog arriving as work to do.
      ['CRM-2024-000911', typeCode, openStatus, 'Tree limb overhanging the footpath',
       '03/02/2024', '', cnum, '', '', 'normal', 'customer', 'B Officer', '', 'Civica Authority'],
      // Closed, with NO date closed. Loads, and is counted on the summary.
      ['CRM-2021-002050', typeCode, closedStatus, 'Illegal dumping at the reserve gate',
       '11/11/2021', '', '', '', 'reserve gate, Markham Street', 'low', 'staff', '', '', 'Civica Authority'],
      // Nobody's request: no customer at all, a place in words.
      ['CRM-2020-001177', typeCode, closedStatus, 'Street light out',
       '01/03/2020', '09/03/2020', '', '', 'roundabout at Beardy and Dangar', 'normal', 'staff', '', '', 'Civica Authority'],
      // A NUMERIC reference, which is what makes the counter a problem.
      ['48201', typeCode, closedStatus, 'Blocked stormwater pit',
       '20/05/2022', '27/05/2022', '', pnum, '', 'urgent', 'customer', 'C Officer', '5', 'Civica Authority'],
    ]);
    const batch = await runBatch('requests', history);
    ok('The history loads through upload → start → worker → poll', batch.status === 'completed',
      `${batch.status}: ${batch.summary?.inserted ?? batch.inserted ?? '?'} in`);
    ok('…and every row of it is in the register',
      await num(`SELECT count(*) FROM property.service_request WHERE migrated_from IS NOT NULL`) === 5);

    const loaded = await one(
      `SELECT sr.reference_number AS ref, sr.search_text, sr.migrated_from,
              to_char(sr.received_date, 'YYYY-MM-DD') AS received,
              to_char(sr.finalised_date, 'YYYY-MM-DD') AS finalised,
              sr.priority, sr.lodged_by, sr.officer_name, sr.rating, sr.customer_id, sr.property_id,
              st.is_final, sr.workflow_id, sr.is_draft, sr.deleted_at
         FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id
        WHERE sr.reference_number='CRM-2019-004182'`);
    ok('THE REFERENCE IS THEIRS, kept exactly as supplied — it is on the letters they sent',
      loaded?.ref === 'CRM-2019-004182');
    ok('…and the record says which system it came out of, so a 2019 complaint does not read as raised on cutover day',
      loaded?.migrated_from === 'Civica Authority');
    ok('…with the dates, the priority, the channel, the officer and the rating all as the file gave them',
      loaded?.received === '2019-08-14' && loaded?.finalised === '2019-08-22'
      && loaded?.priority === 'high' && loaded?.lodged_by === 'customer'
      && loaded?.officer_name === 'A Officer' && Number(loaded?.rating) === 4,
      `${loaded?.received} → ${loaded?.finalised}, ${loaded?.priority}, ${loaded?.lodged_by}`);
    ok('…joined to the resident who reported it and to the property it is about',
      !!loaded?.customer_id && !!loaded?.property_id);
    ok('…and it is a live register row, not a draft and not soft-deleted',
      loaded?.is_draft === false && loaded?.deleted_at === null);

    /* ---- THE ONE THAT WOULD HAVE BEEN INVISIBLE --------------------------
       search_text is composed by a BEFORE trigger. The bulk path suppresses
       ORIGIN triggers, so before migration 0292 marked this one ENABLE ALWAYS
       every migrated request would have carried NULL here — listed in the
       register and findable by nothing. */
    ok('EVERY migrated request has its search column composed, which the bulk path would otherwise have skipped',
      await num(`SELECT count(*) FROM property.service_request WHERE migrated_from IS NOT NULL AND search_text IS NULL`) === 0);
    ok('…and it carries the things staff actually search by: the reference, the words, the customer and the type',
      /CRM-2019-004182/.test(loaded?.search_text || '') && /pothole/i.test(loaded?.search_text || ''),
      (loaded?.search_text || '').slice(0, 90));
    const found = (await G('/api/sr/requests?q=' + encodeURIComponent('CRM-2019-004182'))).body;
    const rows = Array.isArray(found) ? found : (found?.rows || found?.items || []);
    ok('…so the register search an officer uses all day finds a migrated request by its old reference',
      rows.some((x) => x.referenceNumber === 'CRM-2019-004182' || x.reference === 'CRM-2019-004182'),
      `${rows.length} hit(s)`);

    /* ---- THE TIMELINE IS NOT LEFT EMPTY ------------------------------- */
    const hist = await one(
      `SELECT h.note, to_char(h.changed_at, 'YYYY-MM-DD') AS at FROM property.sr_status_history h
         JOIN property.service_request sr ON sr.id=h.request_id
        WHERE sr.reference_number='CRM-2019-004182'`);
    ok('A migrated request opens with a history entry rather than with none at all',
      !!hist && /Loaded from Civica Authority/.test(hist.note || ''), (hist?.note || '').slice(0, 90));
    ok('…and it is dated when the request closed, not when the load ran',
      hist?.at === '2019-08-22', hist?.at);

    /* ===================================================================== */
    section('4. THE COUNTER MOVES PAST THEIR NUMBERS');
    const next = await num(`SELECT next_value FROM meta.sequence_generator WHERE code='SR_REFERENCE'`);
    ok('A numeric legacy reference pushes the generator past itself, so a request raised in three years cannot collide with one of these',
      next > 48201, `next reference would be ${next}`);
    /* A type with nothing required of its own: this check is about the
       reference COUNTER, and a refusal for a missing number plate would be the
       product's own completeness rules rather than the thing being tested. */
    const simpleType = await val(
      `SELECT t.id FROM property.sr_request_type t
        WHERE t.is_active AND COALESCE(t.location_mode,'optional') <> 'required'
          AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)
        ORDER BY t.code LIMIT 1`);
    const minted = await P('/api/sr/requests', {
      typeId: simpleType,
      description: 'A request raised in LGERP after the history was loaded',
      /* `location`, which is what the create route asks for — the POTHOLE type
         requires one, and that check is the product's own and nothing to do
         with this suite. */
      location: 'Depot yard, Markham Street',
    });
    ok('…and a brand-new request is accepted rather than refused by the unique index',
      minted.status < 300 && !!minted.body?.id, minted.body?.referenceNumber || minted.body?.message);
    ok('…carrying no migrated-from, because it is this council\'s own record and not somebody else\'s',
      (await val(`SELECT migrated_from FROM property.service_request WHERE id=$1`, [minted.body.id])) === null);

    /* ===================================================================== */
    section('5. THE BACKLOG ARRIVES AS WORK, AND THE CLOSED HISTORY DOES NOT');
    const open = await one(
      `SELECT sr.workflow_id, sr.current_step_seq, sr.due_date FROM property.service_request sr
        WHERE sr.reference_number='CRM-2024-000911'`);
    ok('An OPEN migrated request is given its type\'s workflow, so the council can finish it in this product',
      !!open?.workflow_id && Number(open?.current_step_seq) >= 1,
      `workflow set, step ${open?.current_step_seq}`);
    const closed = await one(
      `SELECT workflow_id FROM property.service_request WHERE reference_number='CRM-2019-004182'`);
    ok('…and a CLOSED one is NOT, because the screens must not invite somebody to advance a request that finished in 2019',
      closed?.workflow_id === null);
    ok('A due date nobody supplied is worked out from the date received and the type\'s own target',
      !!open?.due_date, String(open?.due_date).slice(0, 10));

    const checks = batch.summary?.checks || [];
    const backlog = checks.find((c) => c.key === 'requests.backlog');
    ok('The summary states the backlog this load creates, which is the figure a general manager asks about first',
      !!backlog && /not in a closed status/.test(backlog.detail || ''), (backlog?.detail || '').slice(0, 110));
    ok('…and it is the right number: one of the five is open', backlog?.count === 1, String(backlog?.count));

    const noClose = checks.find((c) => c.key === 'requests.closedNoDate');
    ok('A closed request with no date closed is loaded and SAID, not refused — a council does not choose what their old system recorded',
      noClose?.state === 'warn' && noClose?.count === 1
      && /counted nowhere/.test(noClose.detail || ''), (noClose?.detail || '').slice(0, 110));

    const derived = checks.find((c) => c.key === 'requests.dueDerived');
    ok('A due date this product worked out is declared as ours rather than passed off as their history',
      derived?.state === 'warn' && /this product’s arithmetic|this product's arithmetic/.test(derived.detail || ''),
      (derived?.detail || '').slice(0, 110));

    const span = checks.find((c) => c.key === 'requests.span');
    ok('…and the summary says how far back the history goes, by the date that actually happened first rather than the one that sorts first as text',
      !!span && /2019-08-14/.test(span.detail || ''),
      (span?.detail || '').slice(0, 90));

    /* ===================================================================== */
    section('6. A RE-RUN IS A CORRECTION, NOT A SECOND COPY');
    const again = await runBatch('requests', history);
    ok('Re-loading the same file matches every row instead of duplicating it',
      await num(`SELECT count(*) FROM property.service_request WHERE migrated_from IS NOT NULL`) === 5,
      `${again.summary?.updated ?? '?'} updated, ${again.summary?.inserted ?? '?'} inserted`);

    /* Case. A council's extract is rarely consistent about the case of its own
       references, and a reference that matched nothing would insert and then hit
       the unique index — a failure in the middle of a load rather than a
       correction of the row already there. */
    const mixedCase = await runBatch('requests', csv(['Request Reference', 'Request Type', 'Status', 'Description', 'Date Received'],
      [['crm-2019-004182', typeCode, closedStatus, 'The same request, lower case', '14/08/2019']]));
    ok('A reference whose case differs from the one already loaded is the SAME request, not a second one',
      mixedCase.status === 'completed'
      && await num(`SELECT count(*) FROM property.service_request WHERE lower(reference_number)='crm-2019-004182'`) === 1,
      `${mixedCase.summary?.updated ?? '?'} updated`);

    /* ===================================================================== */
    section('7. THE NOTES — the half that answers the question');
    const NOTE_HEADER = ['Request Reference', 'Date', 'Note', 'Author', 'Visible To Resident'];
    const notes = csv(NOTE_HEADER, [
      ['CRM-2019-004182', '16/08/2019', 'Attended site, measured 400mm x 60mm. Temporary patch applied.', 'A Officer', 'N'],
      ['CRM-2019-004182', '22/08/2019', 'Permanent repair completed. Resident advised by telephone.', 'A Officer', 'Y'],
      ['CRM-2019-004182', '16/08/2019', 'Second note, same day, different text — both are real.', 'B Officer', ''],
      ['CRM-2024-000911', '04/02/2024', 'Referred to the arborist for assessment.', 'B Officer', ''],
    ]);
    const noteBatch = await runBatch('request_notes', notes);
    ok('The notes load against the requests they belong to', noteBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.sr_comment WHERE legacy_key IS NOT NULL`) === 4,
      `${noteBatch.status}, ${noteBatch.summary?.inserted ?? '?'} in`);
    ok('…including two notes on the same request on the same day, because two officers genuinely can do that',
      await num(`SELECT count(*) FROM property.sr_comment c JOIN property.service_request sr ON sr.id=c.request_id
                  WHERE sr.reference_number='CRM-2019-004182' AND c.created_at::date='2019-08-16'`) === 2);

    const noteAgain = await runBatch('request_notes', notes);
    ok('RE-RUNNING the notes file adds nothing — the thing sr_comment had no key for',
      noteAgain.status === 'completed'
      && await num(`SELECT count(*) FROM property.sr_comment WHERE legacy_key IS NOT NULL`) === 4,
      `${noteAgain.summary?.updated ?? '?'} updated, ${noteAgain.summary?.inserted ?? '?'} inserted`);

    ok('A note with the column left blank is INTERNAL, because the other way publishes a council\'s note history to its residents',
      (await val(`SELECT is_internal FROM property.sr_comment WHERE body LIKE 'Referred to the arborist%'`)) === true);
    ok('…and a note the file marks visible is the one, and the only one, a resident will see',
      (await val(`SELECT is_internal FROM property.sr_comment WHERE body LIKE 'Permanent repair completed%'`)) === false
      && await num(`SELECT count(*) FROM property.sr_comment WHERE legacy_key IS NOT NULL AND NOT is_internal`) === 1);
    ok('The author is kept as text, because an officer who has left the council still wrote the note',
      (await val(`SELECT author_name FROM property.sr_comment WHERE body LIKE 'Attended site%'`)) === 'A Officer');

    const noteChecks = noteBatch.summary?.checks || [];
    const visibility = noteChecks.find((c) => c.key === 'notes.visibility');
    ok('The summary says how many notes will be PUBLISHED to residents, which is the one thing here that cannot be put back quietly',
      visibility?.state === 'warn' && visibility?.count === 1, (visibility?.detail || '').slice(0, 110));

    const emptyNote = await load('request_notes', [{ referenceNumber: 'CRM-2019-004182', noteDate: '01/01/2020', body: '' }], true);
    ok('An empty note is refused — it is a row that says nothing happened',
      /Note is required/i.test(emptyNote.body?.errors?.[0]?.message || ''));
    const orphan = await load('request_notes', [{ referenceNumber: 'NO-SUCH-REQUEST', noteDate: '01/01/2020', body: 'x' }], true);
    ok('A note on a request that was never loaded is refused, naming what to load first',
      /load the Service Request History before the notes/i.test(orphan.body?.errors?.[0]?.message || ''),
      (orphan.body?.errors?.[0]?.message || '').slice(0, 110));
    const undated = await load('request_notes', [{ referenceNumber: 'CRM-2019-004182', body: 'x' }], true);
    ok('A note with no date is refused, because the date is part of what stops a re-run duplicating it',
      /would add another copy/i.test(undated.body?.errors?.[0]?.message || ''),
      (undated.body?.errors?.[0]?.message || '').slice(0, 110));

    /* ===================================================================== */
    section('8. THE RESIDENT — a request that belongs to nobody belongs to nobody');
    ok('A request whose customer was not given is loaded against its location and joined to no resident',
      (await val(`SELECT customer_id FROM property.service_request WHERE reference_number='CRM-2020-001177'`)) === null
      && (await val(`SELECT location_text FROM property.service_request WHERE reference_number='CRM-2020-001177'`))
         === 'roundabout at Beardy and Dangar');
    /* The portal scopes every read to the signed-in resident's customer_id —
       db/portaltest.js and db/residentboundarytest.js are what hold that. So a
       request with no customer is visible to no resident at all, which is the
       safe direction; what matters here is that a council is TOLD how many, in a
       number, before they commit. */
    const noCust = checks.find((c) => c.key === 'requests.noCustomer');
    ok('…and the summary says how many, because a resident who reported one will be told the council has no record of it',
      noCust?.count === 3 && /no resident will see them/i.test(noCust.detail || ''),
      (noCust?.detail || '').slice(0, 110));
    ok('A request that WAS joined to a resident carries that resident and nobody else',
      await num(`SELECT count(DISTINCT customer_id) FROM property.service_request
                  WHERE migrated_from IS NOT NULL AND customer_id IS NOT NULL`) === 1);

    /* ===================================================================== */
    section('9. A DOCUMENT CAN NOW BE FILED AGAINST A REQUEST');
    const docAnalysis = (await P('/api/migration/analyse', { entity: 'documents', sample: 'File Path,Record Type,Record Number\na.pdf,request,CRM-2019-004182\n' })).body;
    const rt = (docAnalysis.valueMapping || []).find((v) => v.field === 'recordType');
    ok('The scanned-document index accepts "request" as a thing a file belongs to, alongside property, assessment and customer',
      (rt?.ours || []).some((o) => o.value === 'request')
      && (rt?.values || []).every((v) => v.matched),
      (rt?.ours || []).map((o) => o.value).join(', '));

    /* ===================================================================== */
    section('10. REVERT — the load can be taken back out');
    const third = await runBatch('requests', csv(['Request Reference', 'Request Type', 'Status', 'Description', 'Date Received', 'Loaded From'],
      [['CRM-2018-000001', typeCode, closedStatus, 'An older complaint', '02/02/2018', 'Civica Authority']]));
    ok('A further request loads', third.status === 'completed'
      && await num(`SELECT count(*) FROM property.service_request WHERE reference_number='CRM-2018-000001'`) === 1);
    const reverted = await P(`/api/migration/batches/${third.batchId || third.id}/revert`, {});
    ok('Reverting the batch takes the request back out', reverted.status < 300
      && await num(`SELECT count(*) FROM property.service_request WHERE reference_number='CRM-2018-000001'`) === 0,
      reverted.body?.message || reverted.text?.slice(0, 80));
    ok('…and takes its history entry with it, rather than leaving a timeline for a request that is gone',
      await num(`SELECT count(*) FROM property.sr_status_history h
                  LEFT JOIN property.service_request sr ON sr.id=h.request_id WHERE sr.id IS NULL`) === 0);
    ok('…and leaves the rest of the history exactly where it was',
      await num(`SELECT count(*) FROM property.service_request WHERE migrated_from IS NOT NULL`) === 5);

    section('11. None of it answers without a session');
    for (const p of ['/api/migration/plan', '/api/migration/template/requests']) {
      const saved = tok; tok = null;
      const r = await G(p);
      tok = saved;
      ok(`GET ${p} refuses an unauthenticated caller`, r.status === 401, String(r.status));
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log('\n==================================================');
  console.log(`  SERVICE REQUEST HISTORY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join('; '));
  else console.log('  ✅  A council can bring its whole service request history across, and its notes with it.');
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
