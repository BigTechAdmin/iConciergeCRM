/* =============================================================================
 * LGERP record-type MAPPING self-test — the decision a council actually makes.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * db/disposaltest.js proves the sentencing machinery. db/authorityloadtest.js
 * proves the published instruments were transcribed correctly. db/recordstest.js
 * proves a stored file is described as a record. All three are green, and none
 * of them touches the thing a records officer in a NSW council actually does:
 *
 *      decide ONCE that a kind of record belongs somewhere —
 *      "a Development Application files at 450.12.01 and is sentenced under
 *       FA450-12.01"; "an Illegal Dumping request is 450.28.03" —
 *      and have every one of them inherit it for ever, with nobody choosing
 *      anything.
 *
 * That decision lives on disposal.type_sentence (migration 0219) and reaches a
 * stored file through disposal.class_for_record (migration 0222). This suite is
 * the one that proves it REACHES one: a mapping nothing acts on is a preference,
 * not a retention rule, and the failure is completely invisible — the screen
 * shows the classification the council chose while every document goes on being
 * sentenced under the register catch-all.
 *
 * ===================== WHAT IS ASSERTED, AND WHAT IT PREVENTS ================
 *
 *  1. A PICKER SOMEBODY WHO DOES NOT KNOW THE ANSWER CAN DRIVE. 1,472
 *     classifications is not a dropdown, and a search over the number and the
 *     name only answers a person who already knows where they are going. The
 *     words a council actually uses — "dumping", "rates notice", "abandoned
 *     vehicle" — are in the SCOPE NOTE and in the PARENT HEADING'S TITLE, and
 *     every one of them returned an empty list. An empty list reads as "the
 *     scheme does not cover this", so the type stays unmapped, and an unmapped
 *     type is a document nothing sentences. Asserted here: the number (exactly,
 *     as a prefix, and typed with a space instead of a dot), the title, the
 *     scope note, the parent heading; the ORDER they come back in; a heading
 *     that is never selectable and never carries a paragraph of warning; and
 *     every selectable row saying what choosing it DOES, including both legs and
 *     the fold of a multi-trigger class.
 *
 * 10. CHOOSING EITHER FIELD SETS THE OTHER, AND THE SEARCH IS ON THE SERVER.
 *     The classification and the schedule are two ends of one join; a screen
 *     that fills in only the half somebody happened to touch leaves the decision
 *     half made and looking finished. Where several places in the scheme file to
 *     one schedule class they are OFFERED rather than guessed between, and where
 *     none does it is said rather than invented. And the scheme is never shipped
 *     to the browser — asserted against the BUILT BUNDLE, not only the source.
 *
 *  2. A MAPPED TYPE SENTENCES A NEWLY CAPTURED DOCUMENT TO THE RIGHT CLASS, end
 *     to end through the real endpoints — request created, photograph attached,
 *     sentencing pass run — with no SQL used to build the fixture.
 *
 *  3. THE SPECIFIC MAPPING BEATS THE REGISTER DEFAULT, and an ENTITY default
 *     beats the register default in turn. Precedence is the whole design; the
 *     wrong order is a document kept for five years that the council decided to
 *     keep for ten, and nothing on any screen says so.
 *
 *  4. AN UNMAPPED TYPE FALLS BACK AND IS COUNTED. "Silently unsentenced" is the
 *     failure that lets a council believe it has finished. A document nothing
 *     can sentence must appear in the unmapped count, not vanish.
 *
 *  5. TWO PARTIAL UNIQUE INDEXES. In PostgreSQL NULL does not collide with
 *     itself, so `UNIQUE (entity_code, type_key)` would accept any number of
 *     register defaults and the lookup would depend on which came back first.
 *     Both indexes are exercised against the DATABASE, not against the service,
 *     because the service is not the thing being tested.
 *
 *  6. A CLASSIFICATION WITH NO RESOLVED SCHEDULE CLASS CANNOT BE USED. Four of
 *     the 1,472 name a schedule class the published export does not contain.
 *     Mapping to one looks like finishing the work and sentences nothing.
 *
 *  7. A HEADING CAN NEVER BE CHOSEN. 429 of the 1,472 resolve to a heading — a
 *     function or an activity carrying no period and authorising nothing.
 *     Refused at the point somebody would choose it, and marked unselectable in
 *     the picker with the reason.
 *
 *  8. CHANGING A MAPPING REPORTS THE RE-SENTENCE COUNT BEFORE IT IS APPLIED, and
 *     a SHORTENING is refused without explicit confirmation — writing NOTHING,
 *     neither the mapping nor a sentence. This is the same rule as a resentence
 *     off a superseded authority and it is asserted to be the same rule.
 *
 *  9. class_for_type AND type_sentence_for AGREE about which mapping wins. The
 *     screen reads one and the sentencing pass reads the other; a disagreement
 *     is a screen that shows a council a classification its records are not
 *     actually sentenced under.
 *
 * Usage:  DATABASE_URL=postgres://…/postgres node db/typemappingtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
/* The ONE comment stripper (db/stripcomments.js) for every read of the staff
   app's source below. A regular expression cannot strip comments because it does
   not know what a string literal is; twenty-three private copies of that mistake
   hid 92 lines of apps/web/src from every source check in the gate, with four
   real defects inside them. This suite reads the staff app in two places and
   both are conclusions drawn from what is and is not present in a file, which is
   the class of check a sentence can satisfy. */
const { code: stripComments } = require('./stripcomments.js');
const os = require('os');

const TEST_DB = 'lgerp_typemaptest';
const PORT = 4189;                       // 4189 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-typemap-'));
const KEYRING = path.join(SCRATCH, 'keyring.json');

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function note(t) { console.log('     · ' + t); }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body, token) {
  const headers = { ...H };
  const t = token === undefined ? tok : token;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);
const DEL = (p, t) => api('DELETE', p, null, t);

/** A small, valid PDF. The bytes do not matter; that a document EXISTS does. */
const PDF_B64 = Buffer.from('%PDF-1.4\nLGERP type mapping self-test\n', 'ascii').toString('base64');

let apiProc = null, tdb = null;
async function stopApi() { try { if (apiProc) apiProc.kill(); } catch {} apiProc = null; await sleep(500); }
async function startApi(env) {
  await stopApi();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      LGERP_SECRET_KEY_FILE: KEYRING,
      // The queue is left alone: every sentencing pass in this suite is run
      // SYNCHRONOUSLY through /api/disposal/sentence/pass, so an assertion is
      // never racing a background worker that may or may not have got there.
      JOB_POLL_MS: '5000',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch {} await sleep(400); }
  return false;
}
async function cleanup(admin) {
  await stopApi();
  try { if (tdb) await tdb.end(); } catch {}
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP record-type mapping self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  tdb = quietPool({ connectionString: testUrl.toString() });
  /* SQL is used for READS, and — in section 5 only — to attack the partial
   * unique indexes directly, because those are a property of the DATABASE and a
   * service that happens to upsert correctly proves nothing about them. No
   * fixture is ever built in SQL: every request, photograph, mapping and
   * sentencing pass below goes through the endpoints a records officer uses. */
  const one = async (sql, p = []) => (await tdb.query(sql, p)).rows[0];
  const all = async (sql, p = []) => (await tdb.query(sql, p)).rows;

  /** The class a document's sentence carries, by the attachment's row id. */
  const sentenceOf = async (attachmentId) => one(
    `SELECT c.class_no, s.state, s.sentence_source
       FROM disposal.record_sentence s
       JOIN disposal.class c ON c.id = s.class_id
      WHERE s.row_id = $1`, [attachmentId]);

  /** Look a classification up by its number — the suite never hard-codes a uuid
   *  and never invents a classification of its own: these are the published
   *  entries a real council picks from. */
  const classification = async (number) => one(
    `SELECT cl.id, cl.number, cl.name, cl.class_id FROM disposal.classification cl WHERE cl.number = $1`, [number]);

  try {
    if (!await startApi(env)) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }

    // Preflight. A 404 here would make every assertion below report the wrong
    // thing — "no mapping was applied" reads as a failing feature when in fact
    // the route is not mounted at all.
    for (const [route, hint] of [['/api/disposal/mapping/overview', 'TypeMappingController in DisposalModule'],
                                 ['/api/disposal/position', 'DisposalModule']]) {
      if ((await G(route)).status === 404) {
        console.error(`\n${route} is not mounted — check ${hint}.\n`);
        await cleanup(admin); process.exit(2);
      }
    }

    /* The published entries this suite maps to. All FA450, all single-trigger,
     * all running from the same date (Completed Date) so that two of them can be
     * ORDERED — `disposal.trigger_set_change` proves an ordering only leg by leg
     * on matching trigger identity, which is exactly the safety property, and a
     * pair with different triggers would come out 'not_comparable' and prove
     * nothing about longer-vs-shorter. */
    const TEN   = '450.09.08';   // FA450-09.08  destroy 10 years after Completed Date
    const SEVEN = '450.09.05';   // FA450-09.05  destroy  7 years after Completed Date
    const FIVE  = '450.01.02';   // FA450-01.02  destroy  5 years after Completed Date
    const ENTITY_DEFAULT = '450.11.05';  // FA450-11.05  destroy 10 years after Completed Date

    // =====================================================================
    section('1. THE PICKER — SEARCHABLE BY SOMEBODY WHO DOES NOT KNOW THE ANSWER');
    // A records officer thinks in numbers on Monday and in words on Tuesday,
    // and on Wednesday they are configuring an "Abandoned Vehicles" request
    // type and do not know that the authority calls it anything at all. The
    // picker that only matched the number and the name answered the first two
    // and returned an EMPTY LIST for the third — which reads as "the scheme
    // does not cover this", so nothing gets mapped, and every other assertion
    // in this suite is about a screen nobody can drive.
    // =====================================================================
    const cls = async (q, limit = 40) =>
      (await G(`/api/disposal/mapping/classifications?q=${encodeURIComponent(q)}&limit=${limit}`)).body || [];

    const byNumber = await cls('450.12');
    ok('A number prefix finds its entries — "450.12" returns 450.12.01',
      byNumber.some((r) => r.number === '450.12.01'), `${byNumber.length} match(es)`);
    ok('…with the number AND the name on every row — either alone is unusable',
      byNumber.every((r) => r.number && r.name));
    ok('…and the EXACT number is first, ahead of the branch beneath it',
      byNumber[0]?.number === '450.12', byNumber[0]?.number);
    ok('…and a number search stays a number search — nothing that merely mentions "450" or "12" is dragged in',
      byNumber.length > 0 && byNumber.every((r) => String(r.number).startsWith('450.12')),
      byNumber.map((r) => r.number).join(' '));
    // "450 12" and "450.12" are the same thing to a person reading a file cover.
    const spaced = await cls('450 12');
    ok('…and a number typed with a space instead of a dot finds the same branch',
      spaced.some((r) => r.number === '450.12.01'), spaced.map((r) => r.number).slice(0, 4).join(' '));

    const byTitle = await cls('tree preservation');
    ok('THE TITLE is searched — "tree preservation" finds 450.12.04 by its own name',
      byTitle.some((r) => r.number === '450.12.04'), byTitle.map((r) => r.number).slice(0, 5).join(' '));
    ok('…and a title match is ranked ahead of a scope-note match',
      byTitle[0]?.number === '450.12.04', `${byTitle[0]?.number} first`);

    /* THE SCOPE NOTE. "dumping" is the word a council uses and it is nowhere in
     * any classification's NAME — it is in the scope note of 450.17.02
     * Inspections and investigations. Before migration 0224 this search returned
     * nothing at all. */
    const byNote = await cls('dumping');
    const dumpingRow = byNote.find((r) => r.number === '450.17.02');
    ok('THE SCOPE NOTE is searched — "dumping" finds 450.17.02, whose name does not contain the word',
      !!dumpingRow && !/dump/i.test(String(dumpingRow.name)),
      byNote.map((r) => r.number).join(' ') || 'NOTHING FOUND');
    const ratesRow = (await cls('rates notice')).find((r) => r.number === '450.20.05');
    ok('…and so is "rates notice", which is likewise only in the note',
      !!ratesRow, ratesRow ? `${ratesRow.number} ${ratesRow.name}` : 'NOTHING FOUND');

    /* THE PARENT HEADING'S TITLE. 450.12.04 has "environmental" neither in its
     * name nor in its scope note; it is under 450.12 ENVIRONMENTAL MANAGEMENT.
     * A search that does not look up the tree finds the one row that CANNOT be
     * chosen and none of the eight that can. */
    const byParent = await cls('environmental');
    const parentHit = byParent.find((r) => r.number === '450.12.04');
    ok('THE PARENT HEADING is searched — "environmental" finds 450.12.04, which says the word nowhere itself',
      !!parentHit && !/environment/i.test(`${parentHit.name} ${parentHit.notes ?? ''}`),
      byParent.map((r) => r.number).slice(0, 6).join(' '));

    /* THE WORDS A COUNCIL PUTS ON A REQUEST TYPE. The picker seeds its own
     * search with the type's name, so two words that never co-occur must still
     * produce candidates to check rather than a blank screen. */
    const seeded = await cls('Abandoned Vehicles');
    ok('A type\'s own name produces candidates to check — "Abandoned Vehicles" is no longer an empty list',
      seeded.length > 0 && seeded.some((r) => r.selectable),
      `${seeded.length} candidate(s), first ${seeded[0]?.number}`);

    ok('A search that matches nothing at all still answers with an empty list rather than an error',
      Array.isArray(await cls('zzzqqxnothinglikethis')));

    // Every row a person can choose has to say what choosing it DOES. A code is
    // not something anybody can check against a legal instrument.
    ok('Every selectable row carries the retention as a sentence, and where it sits in the scheme',
      byNumber.filter((r) => r.selectable).length > 0
      && byNumber.filter((r) => r.selectable).every((r) =>
           /destroy|transfer|retain|required as state archive/i.test(String(r.phrase || ''))
           && Array.isArray(r.path) && r.path.length > 0),
      byNumber.find((r) => r.selectable)?.phrase);

    // A MULTI-TRIGGER CLASS SAYS BOTH LEGS AND THE FOLD. Half of a two-leg class
    // is a destruction date up to eighteen years early.
    const multi = byTitle.find((r) => r.number === '450.12.04');
    ok('A class that runs from two dates prints both legs AND the authority\'s fold',
      !!multi && (multi.legs || []).length > 1
      && /whichever is (later|earlier)/i.test(String(multi.phrase || '')),
      multi?.phrase);
    const single = byNumber.find((r) => r.number === '450.12.03');
    ok('…and a single-trigger class reads as one plain sentence',
      !!single && (single.legs || []).length === 1 && /^Destroy \d+ years after /.test(String(single.phrase || '')),
      single?.phrase);

    // A HEADING IS STRUCTURE, NOT AN ERROR — and never selectable, anywhere.
    const headingRow = byNumber.find((r) => r.number === '450.12');
    ok('A heading appears in the picker, is NOT selectable, and says how many classes are inside it',
      !!headingRow && headingRow.selectable === false && Number(headingRow.classesInside) > 0,
      `${headingRow?.classesInside} classes inside 450.12`);
    ok('…and its explanation is one short line, not a paragraph of warning repeated down the list',
      String(headingRow?.notSelectableBecause || '').length < 80,
      `${String(headingRow?.notSelectableBecause || '').length} chars`);
    const allRows = [byNumber, byTitle, byNote, byParent, seeded].flat();
    ok('…and NOTHING that resolves to a heading is ever returned as selectable, in any of these searches',
      allRows.length > 0 && allRows.every((r) => !(r.selectable && r.isHeading)),
      `${allRows.length} rows checked`);

    const roots = (await G('/api/disposal/mapping/classifications?roots=1&limit=50')).body || [];
    ok('The scheme can be BROWSED as the tree it is — the roots come back with children',
      roots.length > 0 && roots.every((r) => !r.parentNumber) && roots.some((r) => r.hasChildren),
      roots.map((r) => r.number).join(' '));
    ok('…and a root heading counts the classes below it all the way down, not just its own children',
      roots.every((r) => !r.hasChildren || Number(r.classesInside) > 0),
      roots.map((r) => `${r.number}:${r.classesInside}`).join(' '));
    const level = (await G('/api/disposal/mapping/classifications?parent=450.12&limit=50')).body || [];
    ok('…and one level opens into its children',
      level.length > 0 && level.every((r) => r.parentNumber === '450.12'), `${level.length} under 450.12`);

    /* THE PATH FOLLOWS THE AUTHORITY'S OWN PARENT LINKS, NOT THE DOTS. The
     * published export gives 450.10.01's parent as 450.1 — 97 of the 1,472 rows
     * disagree with their own number this way — so a breadcrumb reassembled from
     * the dots drops ELECTIONS, REFERENDA AND POLLS out of every one of them. */
    const elections = await cls('450.10.01');
    ok('An entry whose parent number disagrees with its own still shows its full path',
      (elections[0]?.path || []).map((p) => p.number).join('>') === '450>450.1',
      (elections[0]?.path || []).map((p) => `${p.number} ${p.name}`).join(' › '));

    // =====================================================================
    section('2. EVERY RECORD TYPE IN THE SYSTEM, AND WHAT IS NOT MAPPED YET');
    // The unmapped count is the number a records manager works down to zero.
    // It has to be computed from the same list the screen draws, or it is a
    // statistic about something else.
    // =====================================================================
    const over0 = (await G('/api/disposal/mapping/overview')).body;
    ok('The overview lists every record type in the system, from every register',
      (over0?.registers || []).length >= 3 && over0.totals.types > 0,
      `${over0?.totals?.types} types across ${(over0?.registers || []).length} registers`);
    ok('…and on a fresh install every one of them is UNMAPPED, counted rather than assumed done',
      over0.totals.unmapped === over0.totals.types && over0.totals.mapped === 0,
      `${over0.totals.unmapped} unmapped`);
    ok('…and each unmapped type names what its documents fall back to, rather than just saying "no"',
      (over0.registers || []).every((r) => r.types.every((t) => !t.unmapped || 'fallback' in t)));

    // =====================================================================
    section('2b. THE RECORDS STEP OF "SET UP YOUR COUNCIL"');
    /* -----------------------------------------------------------------------
     * A COUNCIL ON DAY ONE HAS NOTHING MAPPED, AND THAT IS DELIBERATE.
     *
     * `disposal.type_sentence` ships EMPTY because where a council's records
     * file is a filing decision with a legal instrument behind it, and LGERP
     * making it silently would hand a council a retention nobody chose and
     * nobody could account for to an auditor. The consequence is that every
     * document is DESCRIBED AND NOT SENTENCED and the whole disposal half is
     * decoration until a records officer does the work.
     *
     * So the work is a STEP in the cutover wizard, and this section holds it to
     * four things:
     *
     *   • it reports the TRUE unmapped count — the same number the mapping
     *     screen reports, from the same resolution — and the number FALLS as
     *     mappings are made, because a work list that does not move is a work
     *     list nobody finishes;
     *   • it orders the work by WEIGHT, so the type carrying forty thousand
     *     records is not buried under the one carrying two;
     *   • mapping FROM the step is the same API and the same result as mapping
     *     from Administration → Records Mapping — there is one mapping path,
     *     with one shortening gate on it;
     *   • it ships NO MAPPING of its own. A step that quietly seeded a
     *     "sensible default" would be the exact thing 0219 refuses to do.
     * --------------------------------------------------------------------- */
    const shipped = await one(`SELECT count(*)::int AS n FROM disposal.type_sentence`);
    ok('A FRESH INSTALL SHIPS NO MAPPING AT ALL — not a suggestion, not a sensible default',
      shipped.n === 0, `${shipped.n} row(s) in disposal.type_sentence`);

    const cut0 = (await G('/api/disposal/mapping/cutover')).body;
    ok('The step answers in one round trip: the authorities, the work, and the totals',
      !!cut0 && !!cut0.authorities && Array.isArray(cut0.work) && !!cut0.totals);
    ok('…and it reports the TRUE unmapped count — the same number the mapping screen reports',
      cut0.totals.unmapped === over0.totals.unmapped && cut0.totals.types === over0.totals.types,
      `${cut0.totals.unmapped} of ${cut0.totals.types} record types unmapped`);
    ok('…counting the registers that have no record type as work too — one decision each, and they are unmapped as well',
      cut0.totals.rows > cut0.totals.types && cut0.totals.unmappedRows >= cut0.totals.unmapped,
      `${cut0.totals.unmappedRows} of ${cut0.totals.rows} rows of work`);
    ok('…and every row says which register its documents land in, so "unmapped" names something a person can act on',
      cut0.work.every((w) => !!w.entityCode && !!w.registerCode && !!w.typeLabel));

    /* THE AUTHORITIES THE MAPPING DEPENDS ON, CONFIRMED BEFORE THE WORK. A
     * mapping to a class in an authority whose class list is half loaded looks
     * finished and authorises nothing. */
    ok('The step confirms the authorities first — how many are in force, and how many have their classes loaded',
      cut0.authorities.inForce > 0 && cut0.authorities.loaded === cut0.authorities.inForce,
      `${cut0.authorities.loaded} of ${cut0.authorities.inForce} in force and fully loaded`);
    ok('…and says which one is the local-government authority, rather than leaving a screen to match on a string',
      cut0.authorities.list.filter((a) => a.isLocalGovernment).length === 1
      && cut0.authorities.list.find((a) => a.isLocalGovernment)?.number === 'FA450');
    ok('…and reports nothing blocking a disposal while every class list is fully loaded',
      cut0.authorities.disposalBlocked === false && cut0.authorities.blocking.length === 0);

    /* THE ORDER OF THE WORK. Not mapped first — the mapped ones are here to be
     * checked, not worked — then the types leaving the most documents
     * unsentenced, then the types carrying the most records. */
    const weightOrdered = (list) => {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        const ka = [a.unmapped ? 1 : 0, Number(a.unsentencedDocuments || 0), Number(a.records || 0)];
        const kb = [b.unmapped ? 1 : 0, Number(b.unsentencedDocuments || 0), Number(b.records || 0)];
        for (let k = 0; k < 3; k++) {
          if (ka[k] > kb[k]) break;
          if (ka[k] < kb[k]) return `${a.typeLabel} before ${b.typeLabel}`;
        }
      }
      return null;
    };
    ok('THE WORK IS ORDERED BY WEIGHT — not mapped first, then by documents left unsentenced, then by records carried',
      weightOrdered(cut0.work) === null, weightOrdered(cut0.work) || `${cut0.work.length} rows in order`);
    const withRecords = cut0.work.filter((w) => w.unmapped && Number(w.records || 0) > 0);
    ok('…so a type carrying records is offered ahead of one carrying none',
      withRecords.length === 0
      || cut0.work.findIndex((w) => w === withRecords[0])
         < cut0.work.findIndex((w) => w.unmapped && Number(w.records || 0) === 0 && Number(w.unsentencedDocuments || 0) === 0),
      `heaviest: ${withRecords[0]?.typeLabel} (${withRecords[0]?.records} records)`);

    /* ---- MAPPING FROM THE STEP IS MAPPING FROM THE MAPPING SCREEN --------- */
    const stepCls = await classification(TEN);
    const stepTypes = cut0.work.filter((w) => w.entityCode === 'service_request_type' && w.unmapped).slice(0, 4);
    ok('There is unmapped work of one register to do from the step', stepTypes.length === 4);

    const oneSave = await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKeys: [stepTypes[0].typeKey], classificationId: stepCls.id,
    });
    ok('Mapping one type from the step goes through the ONE mapping API and is applied',
      oneSave.status === 201 && oneSave.body?.applied === true, oneSave.body?.message || oneSave.text.slice(0, 120));

    const afterOne = (await G('/api/disposal/mapping/cutover')).body;
    const overAfterOne = (await G('/api/disposal/mapping/overview')).body;
    ok('…and the unmapped count FALLS BY EXACTLY ONE — the number a records officer works down',
      afterOne.totals.unmapped === cut0.totals.unmapped - 1,
      `${cut0.totals.unmapped} → ${afterOne.totals.unmapped}`);
    ok('…and the step and the mapping screen still agree about it — one resolution, not two',
      afterOne.totals.unmapped === overAfterOne.totals.unmapped
      && afterOne.totals.mapped === overAfterOne.totals.mapped);
    const stepRow = afterOne.work.find((w) => w.entityCode === 'service_request_type' && w.typeKey === stepTypes[0].typeKey);
    const screenRow = (await G(`/api/disposal/mapping/type?entity=service_request_type&type=${encodeURIComponent(stepTypes[0].typeKey)}`)).body;
    ok('…and the row on the step carries the SAME mapping the type\'s own screen shows — the same class, the same sentence',
      stepRow?.unmapped === false
      && stepRow?.effective?.classId === screenRow?.effective?.classId
      && stepRow?.effective?.phrase === screenRow?.effective?.phrase,
      `${stepRow?.effective?.classNo} — ${stepRow?.effective?.phrase}`);
    ok('…and that mapped row drops out of the head of the list, because the work is what is left',
      afterOne.work.findIndex((w) => w === stepRow) >= afterOne.totals.unmappedRows - 1);

    /* ---- BULK, WHICH IS NOT A CONVENIENCE -------------------------------- */
    const bulk = await P('/api/disposal/mapping', {
      entityCode: 'service_request_type',
      typeKeys: [stepTypes[1].typeKey, stepTypes[2].typeKey, stepTypes[3].typeKey],
      classificationId: stepCls.id,
    });
    ok('THREE RECORD TYPES CAN BE GIVEN ONE CLASSIFICATION IN ONE SAVE from the step',
      bulk.status === 201 && bulk.body?.applied === true && (bulk.body?.written || []).length === 3,
      `${(bulk.body?.written || []).length} written`);
    const afterBulk = (await G('/api/disposal/mapping/cutover')).body;
    ok('…and the unmapped count falls by three, not by one',
      afterBulk.totals.unmapped === afterOne.totals.unmapped - 3,
      `${afterOne.totals.unmapped} → ${afterBulk.totals.unmapped}`);

    /* ---- AN AUTHORITY THAT IS NOT FULLY LOADED IS REPORTED AS BLOCKING ---- */
    const halfLoaded = await P('/api/disposal/authorities', {
      number: 'FA999', title: 'Test council authority with no classes loaded', kind: 'council', status: 'in_force',
    });
    ok('An authority can be declared before its class list is loaded', halfLoaded.status === 201 && !!halfLoaded.body?.id,
      halfLoaded.body?.id ? 'FA999 declared, no classes' : halfLoaded.text.slice(0, 120));
    const blocked = (await G('/api/disposal/mapping/cutover')).body;
    ok('AN AUTHORITY WHOSE CLASSES ARE NOT LOADED IS REPORTED AS BLOCKING A DISPOSAL, on the step, before any mapping is made',
      blocked.authorities.disposalBlocked === true
      && blocked.authorities.blocking.some((b) => b.number === 'FA999'),
      blocked.authorities.blocking.map((b) => b.number).join(', ') || 'nothing reported');
    ok('…and the reason is a sentence, not a column value',
      String(blocked.authorities.blocking.find((b) => b.number === 'FA999')?.reason || '').length > 40);
    await DEL(`/api/disposal/authorities/${halfLoaded.body.id}`);
    const unblocked = (await G('/api/disposal/mapping/cutover')).body;
    ok('…and it clears when the authority is gone — nothing is remembered that is no longer true',
      unblocked.authorities.disposalBlocked === false);

    /* ---- PUT THE SUITE BACK WHERE IT FOUND IT ---------------------------- */
    // Every mapping this section made is removed, so the sections below start
    // from the same empty table they were written against — and removal is
    // exercised on the way past.
    for (const m of ((await G('/api/disposal/mapping?entity=service_request_type')).body || [])) {
      await DEL(`/api/disposal/mapping/${m.id}`);
    }
    const backToEmpty = (await G('/api/disposal/mapping/cutover')).body;
    ok('Removing those mappings puts the unmapped count back where it started',
      backToEmpty.totals.unmapped === cut0.totals.unmapped,
      `${backToEmpty.totals.unmapped} unmapped`);

    // =====================================================================
    section('3. A MAPPED TYPE SENTENCES A NEWLY CAPTURED DOCUMENT — END TO END');
    // Nothing below is built in SQL. A request type is created through the
    // endpoint a council uses, a request is lodged, a document is attached, the
    // sentencing pass is run, and the sentence is READ.
    // =====================================================================
    const mkType = async (name) => {
      const r = await P('/api/sr/types', { name, isActive: true, locationMode: 'optional' });
      return r.body; // { id, code }
    };
    const lodge = async (typeId, what) => {
      const req = await P('/api/sr/requests', { typeId, description: what, locationText: '9 Poplar Avenue' });
      const att = await P(`/api/sr/requests/${req.body.id}/attachments`,
        { filename: 'evidence.pdf', contentType: 'application/pdf', dataBase64: PDF_B64 });
      return { requestId: req.body.id, attachmentId: att.body?.id, reference: req.body.referenceNumber };
    };
    const sentencePass = () => P('/api/disposal/sentence/pass?limit=500', {});

    const unmappedType = await mkType('Self-test — no mapping of its own');
    const docUnmapped = await lodge(unmappedType.id, 'A report filed against a type nobody has mapped');
    ok('A request type, a request and a document can all be created through the endpoints',
      !!unmappedType.code && !!docUnmapped.attachmentId, `${unmappedType.code} · ${docUnmapped.reference}`);

    // The shipped classification map has a fallback row for every register and
    // NO disposal class on any of them, on purpose: a disposal class is a
    // reference into a legal instrument and LGERP has no business inventing one.
    // So at this point nothing in the system can sentence that document.
    let sp = (await sentencePass()).body;
    let s = await sentenceOf(docUnmapped.attachmentId);
    ok('With no mapping anywhere, the document is NOT sentenced — nothing is guessed at',
      !s, s ? `${s.class_no}` : 'no sentence row');
    let pos = (await G('/api/disposal/position')).body;
    ok('…and it is COUNTED as unmapped rather than silently skipped',
      Number(pos?.sentencing?.unmapped || 0) >= 1,
      `unmapped=${pos?.sentencing?.unmapped} remaining=${pos?.sentencing?.remaining}`);

    // Now give the REGISTER its default classification, exactly as a records
    // manager would on Administration → Records & Classification.
    const five = await classification(FIVE);
    const fiveClassNo = (await one(`SELECT class_no FROM disposal.class WHERE id=$1`, [five.class_id])).class_no;
    await P('/api/records/class-map', {
      registerCode: 'service_request', recordClass: 'Customer service requests',
      disposalClassId: five.class_id, isActive: true,
    });
    await sentencePass();
    s = await sentenceOf(docUnmapped.attachmentId);
    ok('Once the REGISTER has a default, the unmapped type falls back to it and is sentenced',
      s?.class_no === fiveClassNo, `${s?.class_no} (${s?.state})`);

    // The specific decision: this KIND of record files at 450.09.08.
    const mappedType = await mkType('Self-test — mapped to its own classification');
    const ten = await classification(TEN);
    const tenClassNo = (await one(`SELECT class_no FROM disposal.class WHERE id=$1`, [ten.class_id])).class_no;
    const saveA = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: mappedType.code, classificationId: ten.id,
      edrmsRecordType: 'Service Request', edrmsContainer: 'Request {ref}',
    })).body;
    ok('A record type can be mapped to a classification, and the consequence is stated in ENGLISH',
      saveA?.applied === true && /destroy 10 years after/i.test(String(saveA?.consequence || '')),
      saveA?.consequence);

    const docMapped = await lodge(mappedType.id, 'A report filed against a type that IS mapped');
    await sentencePass();
    s = await sentenceOf(docMapped.attachmentId);
    ok('A document captured against a MAPPED type is sentenced to that type\'s class',
      s?.class_no === tenClassNo, `${s?.class_no} (expected ${tenClassNo})`);
    ok('…and the SPECIFIC mapping beat the register default, which says something different',
      s?.class_no !== fiveClassNo, `${s?.class_no} not ${fiveClassNo}`);

    // The other half of "wired into capture": the document's DESCRIPTION must
    // agree with its sentence. A record described under one class and sentenced
    // under another is a council that cannot answer either question.
    const meta = await one(
      `SELECT record_class, disposal_class, external_container FROM platform.record_metadata WHERE row_id=$1`,
      [docMapped.attachmentId]);
    ok('Capture describes the document under the same classification it is sentenced under',
      String(meta?.record_class || '').startsWith(TEN) && meta?.disposal_class === tenClassNo,
      `${meta?.record_class} / ${meta?.disposal_class}`);
    ok('…and the EDRMS container from the mapping is applied, with {ref} replaced',
      meta?.external_container === `Request ${docMapped.reference}`, meta?.external_container);

    // =====================================================================
    section('4. THE ENTITY DEFAULT — WHAT COVERS THE TYPES NOBODY HAS GOT TO');
    // type_key NULL is "everything in this register with no mapping of its own",
    // and it must beat the classification map while LOSING to a type's own
    // mapping. Three levels, and the order is the whole design.
    // =====================================================================
    const entityDefault = await classification(ENTITY_DEFAULT);
    const entClassNo = (await one(`SELECT class_no FROM disposal.class WHERE id=$1`, [entityDefault.class_id])).class_no;
    const saveDef = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: null, classificationId: entityDefault.id,
    })).body;
    ok('A register-wide default mapping can be set with no type key at all',
      saveDef?.applied === true, saveDef?.message);

    s = await sentenceOf(docUnmapped.attachmentId);
    ok('It reaches a type nobody mapped — that document moves off the classification map onto it',
      s?.class_no === entClassNo, `${s?.class_no} (was ${fiveClassNo})`);
    s = await sentenceOf(docMapped.attachmentId);
    ok('…and it does NOT touch a type with a mapping of its own',
      s?.class_no === tenClassNo, s?.class_no);

    const laterType = await mkType('Self-test — created after the default was set');
    const docLater = await lodge(laterType.id, 'A type created after the default existed');
    await sentencePass();
    s = await sentenceOf(docLater.attachmentId);
    ok('A type created AFTER the default still inherits it — that is what a default is for',
      s?.class_no === entClassNo, s?.class_no);

    ok('disposal.class_for_type and disposal.type_sentence_for agree about which mapping wins',
      (await all(
        `SELECT ts.entity_code, ts.type_key
           FROM disposal.type_sentence ts
          WHERE ts.type_key IS NOT NULL
            AND disposal.class_for_type(ts.entity_code, ts.type_key) IS DISTINCT FROM
                (SELECT COALESCE(w.class_id, cl.class_id)
                   FROM disposal.type_sentence w
                   LEFT JOIN disposal.classification cl ON cl.id = w.classification_id
                  WHERE w.id = disposal.type_sentence_for(ts.entity_code, ts.type_key))`)).length === 0);

    // =====================================================================
    section('5. TWO PARTIAL UNIQUE INDEXES, NOT ONE COMPOSITE UNIQUE');
    // In PostgreSQL NULL does not collide with itself. `UNIQUE (entity_code,
    // type_key)` reads like it stops a second register default and does not: it
    // would accept fifteen of them and the lookup would depend on which came
    // back first. Attacked against the DATABASE, because that is where the
    // guarantee has to live — a service that happens to upsert correctly proves
    // nothing about it.
    // =====================================================================
    const defaults = await all(
      `SELECT id FROM disposal.type_sentence WHERE entity_code='service_request_type' AND type_key IS NULL`);
    ok('Setting the register default twice UPDATES the one row rather than adding a second',
      defaults.length === 1, `${defaults.length} default row(s)`);

    let refused = null;
    try {
      await tdb.query(
        `INSERT INTO disposal.type_sentence (entity_code, type_key, classification_id)
         VALUES ('service_request_type', NULL, $1)`, [ten.id]);
    } catch (e) { refused = e; }
    ok('A SECOND default for one entity is refused by the database itself',
      !!refused && String(refused.code) === '23505', refused ? refused.constraint || refused.code : 'IT WAS ACCEPTED');

    refused = null;
    try {
      await tdb.query(
        `INSERT INTO disposal.type_sentence (entity_code, type_key, classification_id)
         VALUES ('service_request_type', $1, $2)`, [mappedType.code, ten.id]);
    } catch (e) { refused = e; }
    ok('A second mapping for the same (entity, type) is refused too',
      !!refused && String(refused.code) === '23505', refused ? refused.constraint || refused.code : 'IT WAS ACCEPTED');

    // =====================================================================
    section('6. WHAT MAY NEVER BE CHOSEN');
    // Both of these LOOK like ordinary entries in the scheme and neither can
    // sentence anything. Refused where somebody would choose them, so the work
    // does not look finished.
    // =====================================================================
    const headingCl = await one(
      `SELECT cl.id, cl.number FROM disposal.classification cl
         JOIN disposal.class c ON c.id = cl.class_id WHERE c.is_heading LIMIT 1`);
    const rHead = await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: laterType.code, classificationId: headingCl.id });
    ok('A classification that resolves to a HEADING is refused, and the message says why',
      rHead.status >= 400 && /heading/i.test(String(rHead.body?.message || '')),
      `${rHead.status} ${String(rHead.body?.message || '').slice(0, 80)}`);

    const headingClass = await one(`SELECT id, class_no FROM disposal.class WHERE is_heading LIMIT 1`);
    const rHead2 = await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: laterType.code, classId: headingClass.id });
    ok('…and it is refused when set as a schedule class DIRECTLY, not only through a classification',
      rHead2.status >= 400 && /heading/i.test(String(rHead2.body?.message || '')), `${rHead2.status}`);

    const orphan = await one(`SELECT id, number, name FROM disposal.classification WHERE class_id IS NULL LIMIT 1`);
    ok('The published schemes really do contain entries with no schedule class — the case is real, not invented',
      !!orphan, orphan ? `${orphan.number} ${orphan.name}` : 'none found');
    if (orphan) {
      const rOrphan = await P('/api/disposal/mapping', {
        entityCode: 'service_request_type', typeKey: laterType.code, classificationId: orphan.id });
      ok('A classification with no resolved schedule class cannot be used to sentence',
        rOrphan.status >= 400 && /schedule/i.test(String(rOrphan.body?.message || '')),
        `${rOrphan.status} ${String(rOrphan.body?.message || '').slice(0, 90)}`);
    }

    const rNothing = await P('/api/disposal/mapping', { entityCode: 'service_request_type', typeKey: laterType.code });
    ok('A mapping that names nothing at all is refused — a row that looks like a decision and is not',
      rNothing.status >= 400, `${rNothing.status}`);
    const rBogus = await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: 'NO_SUCH_TYPE_CODE', classificationId: ten.id });
    ok('A mapping for a record type that does not exist is refused rather than sitting there looking finished',
      rBogus.status >= 400, `${rBogus.status}`);

    // Nothing above wrote anything: the refused type still has the mapping it
    // had. A refusal that half-applied would be worse than one that failed.
    ok('…and none of those refusals left a mapping behind',
      (await all(`SELECT id FROM disposal.type_sentence WHERE type_key = $1`, [laterType.code])).length === 0);

    // =====================================================================
    section('7. CHANGING A MAPPING — THE COUNT FIRST, AND NEVER A SILENT SHORTENING');
    // Changing what a type is mapped to moves a corpus from one class to
    // another exactly as replacing a superseded authority does, and it can
    // shorten a retention in exactly the same way. Same rule, same refusal.
    // =====================================================================
    const seven = await classification(SEVEN);
    const sevenClassNo = (await one(`SELECT class_no FROM disposal.class WHERE id=$1`, [seven.class_id])).class_no;

    const prev = (await P('/api/disposal/mapping/preview', {
      entityCode: 'service_request_type', typeKey: mappedType.code, classificationId: seven.id })).body;
    ok('The preview says how many already-filed documents the change would re-sentence, BEFORE it is applied',
      Number(prev?.totals?.records) === 1, `${prev?.totals?.records} record(s)`);
    ok('…and names the direction: 10 years down to 7 is a SHORTENING',
      prev?.requiresConfirmation === true && prev.groups?.[0]?.retentionChange === 'shorter',
      prev?.groups?.[0]?.reason?.slice(0, 90));
    ok('…and the preview wrote nothing — the mapping and the sentence are untouched',
      (await sentenceOf(docMapped.attachmentId))?.class_no === tenClassNo);

    const refusedSave = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: mappedType.code, classificationId: seven.id })).body;
    ok('Saving a shortening WITHOUT confirmation is refused',
      refusedSave?.applied === false && refusedSave?.requiresConfirmation === true);
    ok('…and NOTHING was written — not the sentence…',
      (await sentenceOf(docMapped.attachmentId))?.class_no === tenClassNo);
    ok('…and not the mapping either, so the screen cannot show a class the records are not on',
      (await one(`SELECT classification_id FROM disposal.type_sentence WHERE entity_code='service_request_type' AND type_key=$1`,
        [mappedType.code]))?.classification_id === ten.id);

    const confirmed = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: mappedType.code, classificationId: seven.id, confirmShorter: true })).body;
    ok('With the confirmation it goes ahead, and says how many records moved',
      confirmed?.applied === true && Number(confirmed?.resentenced) === 1, confirmed?.message);
    s = await sentenceOf(docMapped.attachmentId);
    ok('…the already-filed document is re-sentenced onto the new class, and the trail says so',
      s?.class_no === sevenClassNo && s?.sentence_source === 'resentenced', `${s?.class_no} (${s?.sentence_source})`);
    ok('…and what it was sentenced under before is kept, so the change can be answered for',
      (await one(`SELECT pc.class_no FROM disposal.record_sentence s
                    JOIN disposal.class pc ON pc.id = s.previous_class_id WHERE s.row_id=$1`,
        [docMapped.attachmentId]))?.class_no === tenClassNo);

    const backAgain = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: mappedType.code, classificationId: ten.id })).body;
    ok('A change that keeps records LONGER is applied without anybody being asked',
      backAgain?.applied === true && backAgain.groups?.[0]?.retentionChange === 'longer'
      && (await sentenceOf(docMapped.attachmentId))?.class_no === tenClassNo,
      backAgain?.groups?.[0]?.reason?.slice(0, 80));

    // =====================================================================
    section('8. THE POSITION A RECORDS MANAGER READS');
    // =====================================================================
    const over1 = (await G('/api/disposal/mapping/overview')).body;
    ok('The overview now shows the mapped types as mapped, and the count has moved',
      over1.totals.mapped >= 3 && over1.totals.unmapped < over0.totals.unmapped,
      `${over1.totals.mapped} mapped, ${over1.totals.unmapped} still unmapped`);
    const srReg = (over1.registers || []).find((r) => r.entityCode === 'service_request_type');
    const mappedRow = (srReg?.types || []).find((t) => t.typeKey === mappedType.code);
    const inheritedRow = (srReg?.types || []).find((t) => t.typeKey === laterType.code);
    ok('A type with its own mapping is shown as its own, not as inherited',
      mappedRow && mappedRow.inherited === false && mappedRow.effective?.classificationNumber === TEN,
      mappedRow?.effective?.classificationNumber);
    ok('A type covered by the register default is shown as INHERITED, and is not counted as unmapped',
      inheritedRow && inheritedRow.inherited === true && inheritedRow.unmapped === false,
      inheritedRow?.effective?.classificationNumber);
    ok('Every document in the system now resolves to a class — nothing is left unsentenceable',
      Number(over1.totals.notResolvable) === 0, `${over1.totals.notResolvable} unresolvable`);

    // The panel the Service Request Type screen draws.
    const forType = (await G(`/api/disposal/mapping/type?entity=service_request_type&type=${encodeURIComponent(mappedType.code)}`)).body;
    ok('The type\'s own screen can read its mapping, its register fallback and the sentence in words',
      forType?.mapping?.classificationNumber === TEN && !!forType?.effective?.phrase && !!forType?.registerLabel,
      forType?.effective?.phrase);

    // Removing a mapping must not silently re-sentence anything: un-deciding is
    // not a decision to move a corpus.
    const before = (await sentenceOf(docMapped.attachmentId))?.class_no;
    const removed = (await DEL(`/api/disposal/mapping/${forType.mapping.id}`)).body;
    ok('Removing a mapping leaves the records already sentenced exactly where they are',
      removed?.ok === true && (await sentenceOf(docMapped.attachmentId))?.class_no === before,
      removed?.message?.slice(0, 90));

    // =====================================================================
    section('9. CHOOSING ONE OF THE TWO FIELDS SETS THE OTHER');
    // "Once the retention or the classification is selected then the other
    // should automatically be set as well." They are two ends of ONE join —
    // disposal.classification.class_id, migration 0219 — and the form walks it
    // in both directions. Getting this wrong is a mapping screen where half the
    // decision silently stays unmade, which is a type that looks configured and
    // is not.
    // =====================================================================
    const sched = async (q) =>
      (await G(`/api/disposal/mapping/schedule-classes?q=${encodeURIComponent(q)}&limit=30`)).body || [];
    const forClass = async (id) =>
      (await G(`/api/disposal/mapping/classifications/for-class?classId=${encodeURIComponent(id)}`)).body || [];

    // ---- classification -> schedule --------------------------------------
    const tenRow = (await cls(TEN)).find((r) => r.number === TEN);
    ok('Choosing a CLASSIFICATION carries its schedule class with it, ready to show — no second round trip',
      !!tenRow?.classId && !!tenRow?.classNo && !!tenRow?.phrase,
      `${tenRow?.number} -> ${tenRow?.classNo}`);

    // ---- schedule -> classification, the three real shapes ----------------
    const oneWay = await forClass(ten.class_id);
    ok('Choosing a SCHEDULE sets the classification where exactly one place in the scheme files to it',
      oneWay.length === 1 && oneWay[0].number === TEN,
      oneWay.map((r) => r.number).join(' '));

    // A class NOTHING points at. Real: the shipped GDA authorities carry classes
    // that no business classification scheme in this install references.
    const orphanClass = await one(
      `SELECT c.id, c.class_no FROM disposal.class c
        WHERE c.is_active AND NOT c.is_heading
          AND NOT EXISTS (SELECT 1 FROM disposal.classification cl
                           WHERE cl.class_id = c.id AND cl.is_active) LIMIT 1`);
    ok('The published data really does contain classes no classification points at — the case is real, not invented',
      !!orphanClass, orphanClass?.class_no);
    if (orphanClass) {
      ok('…and for one of those the answer is an honest empty list, not a guessed link',
        (await forClass(orphanClass.id)).length === 0, orphanClass.class_no);
    }

    /* SEVERAL PLACES FILING TO ONE CLASS. The eight schemes shipped here happen
     * to have none, so the case is BUILT — the only SQL fixture in this suite
     * besides the index attack in section 5, and for the same reason: the
     * behaviour under test is a property of the data, and a case that cannot
     * occur in the sample is exactly the case a council hits on its own scheme.
     * A second classification row is pointed at TEN's class and then removed. */
    const twin = await one(
      `INSERT INTO disposal.classification (authority_id, number, name, parent_number, class_id, is_active)
       SELECT cl.authority_id, cl.number || '-SELFTEST', cl.name || ' (self-test twin)',
              cl.parent_number, cl.class_id, true
         FROM disposal.classification cl WHERE cl.id = $1
       RETURNING id, number`, [ten.id]);
    const twoWays = await forClass(ten.class_id);
    ok('Where SEVERAL places file to one schedule class, all of them are offered — none is chosen for the council',
      twoWays.length === 2 && twoWays.some((r) => r.id === twin.id) && twoWays.some((r) => r.number === TEN),
      twoWays.map((r) => r.number).join(' , '));
    ok('…and each candidate arrives with its full path, so a person can tell them apart',
      twoWays.every((r) => Array.isArray(r.path)),
      (twoWays[0]?.path || []).map((p) => p.number).join(' › '));
    await tdb.query(`DELETE FROM disposal.classification WHERE id = $1`, [twin.id]);

    // ---- the schedule itself is searchable, and says which case you are in --
    const schedHits = await sched('tree preservation');
    ok('The retention schedule is searched on the server too — 1,491 classes is not a dropdown either',
      schedHits.some((c) => c.classNo === 'FA450-12.04'),
      schedHits.map((c) => c.classNo).slice(0, 4).join(' '));
    ok('…by its own reference typed whole, which the word search alone cannot reassemble',
      (await sched('FA450-12.04'))[0]?.classNo === 'FA450-12.04');
    ok('…and every row says how many places in the scheme file to it, BEFORE it is chosen',
      schedHits.every((c) => typeof c.classificationCount === 'number'),
      `FA450-12.04 -> ${schedHits.find((c) => c.classNo === 'FA450-12.04')?.classificationCount}`);
    ok('…and a heading is never offered as a schedule class, because saving one is always refused',
      schedHits.every((c) => c.isHeading === false),
      `${schedHits.length} rows`);

    // ---- both halves reach the database identically -----------------------
    // A mapping saved from the schedule side and one saved from the
    // classification side must sentence a record the same way; if they did not,
    // which field a person happened to touch first would change the retention.
    const twinType = await mkType('Self-test — mapped from the schedule side');
    const viaClass = (await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: twinType.code, classificationId: ten.id })).body;
    const viaClassId = await one(
      `SELECT disposal.class_for_type('service_request_type', $1) AS c`, [twinType.code]);
    await DEL(`/api/disposal/mapping/${viaClass.written[0].id}`);
    await P('/api/disposal/mapping', {
      entityCode: 'service_request_type', typeKey: twinType.code, classId: ten.class_id });
    const viaSchedId = await one(
      `SELECT disposal.class_for_type('service_request_type', $1) AS c`, [twinType.code]);
    ok('A type mapped from the schedule side is sentenced under exactly the same class as one mapped from the classification side',
      viaClassId.c && viaClassId.c === viaSchedId.c, `${viaClassId.c}`);

    // =====================================================================
    section('10. THE SEARCH IS ON THE SERVER, AND THE SCHEME IS NOT IN THE BROWSER');
    // 1,472 classifications with their scope notes is a megabyte and a half of
    // legal text. Filtering it in the browser means shipping it there, and a
    // screen that gets slower every time a council loads another authority.
    // =====================================================================
    ok('There is a server endpoint that does the searching, and it answers with matches rather than the whole scheme',
      (await cls('waste', 5)).length > 0 && (await cls('waste', 5)).length <= 5);
    const everything = (await G('/api/disposal/mapping/classifications?limit=500')).body || [];
    ok('…and a call that names no search and no branch gets the TOP OF THE TREE, not 1,472 rows in one response',
      everything.length > 0 && everything.length <= 20 && everything.every((r) => !r.parentNumber),
      `${everything.length} rows: ${everything.map((r) => r.number).join(' ')}`);

    /* The screen no longer holds the picker — the ONE control does (section 11)
     * — so the source check follows it there. What is asserted is unchanged:
     * every query goes to the endpoint and nothing is filtered in the browser. */
    /* Comments out, through db/stripcomments.js. Both directions bite here: the
       NEGATIVE below names the call that was removed, and the sentence recording
       its removal names it too, so raw it fails a screen that is correct; the
       POSITIVES that follow are the three calls the chooser's own header lists
       while explaining what it fetches, so raw they pass over a chooser that
       fetches none of them. */
    const chooserSrc = stripComments(fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'ClassificationChooser.tsx'), 'utf8'));
    const mappingSrc = stripComments(fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'RecordsMapping.tsx'), 'utf8'));
    ok('Both screens were actually read before anything was concluded from their absence',
      chooserSrc.length > 500 && mappingSrc.length > 500,
      `${chooserSrc.length} + ${mappingSrc.length} bytes of code`);
    ok('The mapping screen no longer pulls every disposal class into the browser to fill a dropdown',
      !/api\.disposalClasses\(/.test(mappingSrc) && !/api\.disposalClasses\(/.test(chooserSrc),
      'gone');
    ok('…and nothing is filtered in the browser either — every query goes to the endpoint',
      /api\.classifications\(/.test(chooserSrc) && /api\.scheduleClasses\(/.test(chooserSrc)
      && /api\.classificationScheme\(/.test(chooserSrc));

    /* THE BUILT BUNDLE. The source check above can be satisfied by a screen that
     * fetches the scheme somewhere else and imports it; this is the check that
     * cannot be talked around. Skipped, loudly, when the web app has not been
     * built — release-check.sh builds it before this suite runs. */
    const webDist = path.join(__dirname, '..', 'apps', 'web', 'dist', 'assets');
    const bundles = fs.existsSync(webDist)
      ? fs.readdirSync(webDist).filter((f) => f.endsWith('.js')).map((f) => path.join(webDist, f))
      : [];
    if (!bundles.length) {
      note('The staff web bundle is not built, so the "scheme is not in the browser" check was not run.');
    } else {
      /* THE NEEDLES COME FROM THE DATABASE, not from a list written here. A
       * hard-coded list goes stale the moment an authority is reloaded and then
       * passes for ever without testing anything. Long titles only: "Key
       * records" is a phrase that could honestly appear in a screen's own prose,
       * and a check that fails on a coincidence gets deleted. */
      const titles = (await all(
        `SELECT c.title FROM disposal.class c
          WHERE c.is_active AND length(c.title) > 30 ORDER BY c.class_no LIMIT 40`)).map((r) => r.title);
      const found = [];
      for (const b of bundles) {
        const src = fs.readFileSync(b, 'utf8');
        for (const t of titles) if (src.includes(t)) found.push(`${path.basename(b)}: “${t}”`);
        /* And the numbers. One or two as an EXAMPLE in a placeholder is honest
         * help; a hundred and twenty-two is the authority compiled into the
         * app. The threshold is what separates the two. */
        const nums = new Set(src.match(/\b[A-Z]{2,4}\d{2,3}-\d{2}\.\d{2}\b/g) || []);
        if (nums.size > 5) found.push(`${path.basename(b)}: ${nums.size} class numbers baked in`);
      }
      ok('The built staff bundle does not contain the classification scheme — it is fetched, never embedded',
        found.length === 0, found.slice(0, 3).join('; ') || `${bundles.length} bundle(s), ${titles.length} titles checked`);
    }


    // =====================================================================
    section('11. ONE WAY TO MAP A CLASSIFICATION, AND IT BROWSES BEFORE IT SEARCHES');
    /* ---------------------------------------------------------------------
     * THE COMPLAINT THIS SECTION IS ABOUT, in a records specialist's own words:
     *
     *   "I'm still really struggling to search using these methods that you've
     *    created. Can you simplify the way a user maps a retention or a
     *    classification against an item within a module… It doesn't matter
     *    where you are in the system, the way you map to the
     *    disposal/classification must be the same and clear."
     *
     * Two things were wrong and the second one was dangerous.
     *
     * ONE — free-text search across 1,472 classifications was the PRIMARY way
     * in, and it was confidently wrong. Typing the type's own name on an
     * "Abandoned Vehicles" service request type returned twelve GA 28 › FLEET
     * MANAGEMENT classes — the council's own utes and trucks — each with a "Use
     * this" button. An abandoned vehicle on a street is core local government
     * business and belongs under FA450. A records officer would catch it; the
     * customer-service supervisor who actually configures a request type would
     * not, and every abandoned-vehicle report that council ever takes would be
     * filed under fleet management for ever with nothing complaining.
     *
     * TWO — nothing knew which AUTHORITY was even relevant. FA450 is the local
     * government functional authority; GA 28 is the general authority for the
     * organisation's own administrative records. GA 28 has 1,016 classification
     * entries to FA450's 122, so a word search over the whole scheme is nine
     * parts administrative records by weight before anybody types anything.
     *
     * THREE — four different controls did this one job, so "the same everywhere"
     * was not true and could not be made true by fixing one of them.
     *
     * What is asserted below is the fix, and — for the third — that it STAYS
     * fixed: a second picker appearing anywhere in the staff app fails this
     * suite, which is the only thing that keeps one control being one control a
     * year from now.
     * ------------------------------------------------------------------- */

    /** The picker's search, as a screen would ask it, for a kind of record. */
    const clsFor = async (q, ctx, limit = 20) =>
      (await G(`/api/disposal/mapping/classifications?q=${encodeURIComponent(q)}&limit=${limit}&${ctx}`)).body || [];
    const authOf = (r) => String(r?.classificationAuthority || '');
    const line = (r) => `${authOf(r)} ${r.number} ${r.name}`;

    // ---- THE REGRESSION THAT STARTED THIS -------------------------------
    const av = await clsFor('abandoned vehicles', 'entityCode=service_request_type');
    const firstFa450 = av.findIndex((r) => authOf(r) === 'FA450');
    const firstGa28 = av.findIndex((r) => authOf(r) === 'GA28');
    ok('"abandoned vehicles" on a SERVICE REQUEST TYPE answers with FA450 first, not the council\'s own fleet',
      firstFa450 === 0, av.slice(0, 3).map(line).join(' | ') || 'NOTHING FOUND');
    ok('…and every GA 28 FLEET MANAGEMENT class is ranked BELOW every FA450 class',
      firstGa28 === -1 || (firstFa450 !== -1 && firstFa450 < firstGa28),
      `FA450 at ${firstFa450}, GA28 at ${firstGa28}`);
    ok('…and the fleet classes are still THERE, ranked down rather than hidden — this ranks, it does not decide',
      av.some((r) => authOf(r) === 'GA28' && /FLEET MANAGEMENT/i.test((r.path || []).map((p) => p.name).join(' '))),
      `${av.filter((r) => authOf(r) === 'GA28').length} GA 28 row(s) still offered`);
    ok('…and every result says which AUTHORITY it came out of and the full path to it',
      av.length > 0 && av.every((r) => authOf(r) && Array.isArray(r.path) && r.path.length > 0
                                   && r.classificationAuthorityTitle),
      av[0] ? `${authOf(av[0])} — ${av[0].classificationAuthorityTitle}` : '');
    /* THE FA450 ROWS THIS ANSWERS WITH ARE THEMSELVES LOOSE MATCHES — "abandoned"
     * and "vehicles" do not co-occur anywhere in FA450 — and the server says so
     * in `matchTier` 4. That matters: the control refuses a one-click "Use this"
     * on a tier-4 row and makes the person open the class first. Ranking FA450
     * above the fleet register is the fix; presenting a partial match as an
     * answer would be the same mistake wearing a different authority. */
    ok('…and a row matched on only SOME of the words is MARKED as one, so the fix is not a new confident wrong answer',
      av.filter((r) => authOf(r) === 'FA450').every((r) => Number(r.matchTier) === 4),
      av.filter((r) => authOf(r) === 'FA450').map((r) => `${r.number}:tier${r.matchTier}`).join(' '));
    ok('…and an entry from an authority that does not suit this record says so, on the row',
      av.filter((r) => authOf(r) === 'GA28').every((r) => r.authorityAffinity === 'unlikely'
                                                      && String(r.authorityAffinityReason || '').length > 20),
      av.find((r) => authOf(r) === 'GA28')?.authorityAffinityReason || '');

    // ---- THE MIRROR IMAGE. A personnel record IS a GA 28 record. --------
    const avHr = await clsFor('abandoned vehicles', 'entityCode=hr_employee');
    const hrFa450 = avHr.findIndex((r) => authOf(r) === 'FA450');
    const hrGa28 = avHr.findIndex((r) => authOf(r) === 'GA28');
    ok('The SAME query from a PERSONNEL register ranks GA 28 first — the affinity is not "FA450 always"',
      hrGa28 === 0 && (hrFa450 === -1 || hrGa28 < hrFa450),
      avHr.slice(0, 2).map(line).join(' | '));
    ok('…and it is the same one endpoint answering, keyed on the register rather than on a second code path',
      JSON.stringify((await clsFor('abandoned vehicles', 'register=hr_employee')).map((r) => r.number))
        === JSON.stringify(avHr.map((r) => r.number)));

    /* THE AFFINITY IS DATA, NOT A HARD-CODED ANSWER. The proof is that changing
     * the row changes the ranking: if this were a rule written into the query,
     * flipping FA450 to 'unlikely' for service requests would do nothing at all
     * and a council could never disagree with us about its own scheme. */
    await tdb.query(
      `UPDATE disposal.register_authority_affinity
          SET affinity='unlikely', updated_at=now()
        WHERE register_code IS NULL AND upper(authority_number)='FA450'`);
    const flipped = await clsFor('abandoned vehicles', 'entityCode=service_request_type');
    await tdb.query(
      `UPDATE disposal.register_authority_affinity
          SET affinity='likely', updated_at=now()
        WHERE register_code IS NULL AND upper(authority_number)='FA450'`);
    ok('The ranking comes from the affinity ROWS — changing one changes the order, so a council can disagree',
      authOf(flipped[0]) !== 'FA450' && authOf(av[0]) === 'FA450',
      `with the row: ${authOf(av[0])}; without it: ${authOf(flipped[0])}`);
    const restored = await clsFor('abandoned vehicles', 'entityCode=service_request_type');
    ok('…and putting the row back puts the order back', authOf(restored[0]) === 'FA450', line(restored[0]));

    /* AND NOTHING ELSE MOVED. The affinity must not become a thing that quietly
     * re-answers searches that were already right — a number typed is still a
     * number wanted, and a title match in the relevant authority is still first. */
    const stillNumber = await clsFor('450.12', 'entityCode=service_request_type');
    ok('A number typed is still a number wanted — the affinity does not outrank an exact class number',
      stillNumber[0]?.number === '450.12'
      && stillNumber.every((r) => String(r.number).startsWith('450.12')),
      stillNumber.map((r) => r.number).slice(0, 5).join(' '));
    const stillTitle = await clsFor('tree preservation', 'entityCode=service_request_type');
    ok('…and a title match in the relevant authority is still the first answer',
      stillTitle[0]?.number === '450.12.04', line(stillTitle[0] || {}));

    // ---- BROWSE IS THE PRIMARY PATH -------------------------------------
    const schemeSr = (await G('/api/disposal/mapping/scheme?entityCode=service_request_type')).body || {};
    ok('The picker can open the SCHEME rather than a search box — the authorities, ranked, before anything is typed',
      Array.isArray(schemeSr.authorities) && schemeSr.authorities.length > 1,
      (schemeSr.authorities || []).map((a) => `${a.authority}:${a.authorityAffinity}`).join(' '));
    ok('…and it opens on FA450 for a service request, with a REASON a records manager can read',
      schemeSr.openAt?.authority === 'FA450' && String(schemeSr.openReason || '').length > 30,
      `${schemeSr.openAt?.authority} — ${String(schemeSr.openReason || '').slice(0, 90)}`);
    ok('…and every authority is offered, including the ones it did not open on — it ranks, it does not exclude',
      (schemeSr.authorities || []).some((a) => a.authority === 'GA28'),
      `${(schemeSr.authorities || []).length} authorities`);
    const schemeHr = (await G('/api/disposal/mapping/scheme?entityCode=hr_employee')).body || {};
    ok('…and it opens on GA 28 for a personnel file, from the same endpoint',
      schemeHr.openAt?.authority === 'GA28', `${schemeHr.openAt?.authority}`);

    /* FA450 IS TWENTY-TWO NAMED FUNCTIONS. Anybody can pick from twenty-two
     * named functions; nobody can pick from 1,472 rows of legal text. This is
     * the assertion that the tree is actually shallow enough to browse. */
    const fa450Root = (schemeSr.authorities || []).find((a) => a.authority === 'FA450');
    const functions = (await G(
      `/api/disposal/mapping/classifications?parent=450&authorityId=${fa450Root?.authorityId}&limit=100&entityCode=service_request_type`)).body || [];
    ok('BROWSE — opening FA450 gives its 22 FUNCTIONS, in plain English, not 122 rows of scheme',
      functions.length === 22, `${functions.length} functions: ${functions.slice(0, 4).map((r) => `${r.number} ${r.name}`).join(', ')}…`);
    ok('…and every heading says how many classes are inside it, so a person knows which one is worth opening',
      functions.every((r) => Number.isInteger(Number(r.classesInside))),
      functions.map((r) => `${r.number}:${r.classesInside}`).slice(0, 4).join(' '));
    ok('…and the plain-English tops really are there — LAWS, ENFORCEMENT and WASTE MANAGEMENT among them',
      functions.some((r) => /LAWS, ENFORCEMENT/i.test(r.name)) && functions.some((r) => /WASTE MANAGEMENT/i.test(r.name)),
      functions.filter((r) => /ENFORCEMENT|WASTE/i.test(r.name)).map((r) => r.number).join(' '));

    const enforcement = functions.find((r) => /LAWS, ENFORCEMENT/i.test(r.name));
    const activities = (await G(
      `/api/disposal/mapping/classifications?parent=${encodeURIComponent(enforcement?.number || '450.17')}&limit=100&entityCode=service_request_type`)).body || [];
    ok('…then that function opens into its activities, and those are the rows that can be chosen',
      activities.length > 0 && activities.some((r) => r.selectable),
      activities.map((r) => `${r.number}${r.selectable ? '*' : ''}`).join(' '));
    ok('…each carrying the retention in English before it is chosen, not a code to look up elsewhere',
      activities.filter((r) => r.selectable)
        .every((r) => /destroy|transfer|retain|required as state archive/i.test(String(r.phrase || ''))),
      activities.find((r) => r.selectable)?.phrase);

    // ---- A HEADING IS NEVER SELECTABLE, BY ANY PATH ----------------------
    const authorityLevel = (await G('/api/disposal/mapping/classifications?roots=1&limit=50&entityCode=service_request_type')).body || [];
    ok('The browse opens on the AUTHORITIES, ranked, and FA450 is first for a service request',
      authorityLevel[0]?.classificationAuthority === 'FA450',
      authorityLevel.map((r) => r.classificationAuthority).join(' '));
    const everyBrowseRow = [authorityLevel, functions, activities].flat();
    ok('A HEADING CAN NEVER BE CHOSEN, by any path — not at the authority level, not a function, not an activity',
      everyBrowseRow.length > 0 && everyBrowseRow.every((r) => !(r.selectable && r.isHeading)),
      `${everyBrowseRow.length} browse rows checked`);
    ok('…and it says so in one short line rather than a warning paragraph on every row',
      everyBrowseRow.filter((r) => !r.selectable && r.hasChildren)
        .every((r) => String(r.notSelectableBecause || '').length < 80),
      `longest ${Math.max(0, ...everyBrowseRow.filter((r) => !r.selectable).map((r) => String(r.notSelectableBecause || '').length))} chars`);
    /* The server refuses a heading on SAVE as well, so the rule does not live on
     * one screen — asserted in section 6 against the real endpoint. Repeating it
     * here would be a second copy of an assertion, which is the thing this whole
     * package is about not doing.
     */

    // ---- TWO PARTIAL UNIQUE INDEXES, NOT ONE COMPOSITE UNIQUE ------------
    /* `register_code IS NULL` is the BASELINE row — "FA450 is the local
     * government authority whichever register is asking". In PostgreSQL NULL
     * does not collide with itself, so one composite UNIQUE would police the
     * per-register rows and let the baseline multiply, and
     * `authority_affinity()` would return whichever row came back first. Both
     * indexes are attacked against the DATABASE, because that is where they
     * either exist or do not. */
    const affIdx = await all(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname='disposal' AND tablename='register_authority_affinity'
          AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%WHERE%'`);
    ok('The affinity has TWO partial unique indexes, not one composite UNIQUE',
      affIdx.length === 2, affIdx.map((i) => i.indexname).join(', ') || 'none');
    let dupSpecific = null, dupBaseline = null;
    try {
      /* 'hr_employee' + GA 28 is a row the seed really ships, so this is the
       * duplicate the index has to stop rather than a pair that never collides. */
      await tdb.query(`INSERT INTO disposal.register_authority_affinity (register_code, authority_number, affinity, reason)
                       VALUES ('hr_employee','GA28','likely','a second row for the same register and authority')`);
    } catch (e) { dupSpecific = e.code; }
    try {
      await tdb.query(`INSERT INTO disposal.register_authority_affinity (register_code, authority_number, affinity, reason)
                       VALUES (NULL,'FA450','likely','a second baseline row')`);
    } catch (e) { dupBaseline = e.code; }
    ok('…a second row for the same (register, authority) is refused by the database', dupSpecific === '23505', String(dupSpecific));
    ok('…and a second BASELINE row is refused too — which a composite UNIQUE would have allowed',
      dupBaseline === '23505', String(dupBaseline));
    await tdb.query(`DELETE FROM disposal.register_authority_affinity WHERE reason LIKE 'a second %'`);

    ok('Every affinity row says WHY, in words — an unexplained ranking is indistinguishable from a bug',
      (await one(`SELECT count(*)::int AS n FROM disposal.register_authority_affinity
                   WHERE reason IS NULL OR length(btrim(reason)) < 20`)).n === 0);
    /* GA39 is a superseded authority this product does not carry and must never
     * grow a reference to. Migration 0221 withdrew it; nothing new may name it. */
    ok('The affinity names no superseded authority — GA39 appears nowhere in it',
      (await one(`SELECT count(*)::int AS n FROM disposal.register_authority_affinity
                   WHERE upper(replace(authority_number,' ','')) = 'GA39'`)).n === 0);

    // =====================================================================
    section('12. EXACTLY ONE PICKER, IN EVERY PLACE A CLASSIFICATION IS CHOSEN');
    /* ---------------------------------------------------------------------
     * "It doesn't matter where you are in the system, the way you map to the
     * disposal/classification must be the same and clear."
     *
     * There were four controls doing this job: the picker inside the mapping
     * form, the schedule search beside it, the per-document override's own
     * inline list, and the "which of these files here" chooser. Four orderings,
     * four ideas of what a heading is, and a fix applied to one of them was a
     * fix applied to one of them.
     *
     * This is asserted over the SOURCE, and reading the source rather than the
     * screen is a real limitation — it proves the same component is mounted,
     * not that it looks the same once it is. What it does prevent is the thing
     * that actually happened: a screen quietly growing a picker of its own
     * because the shared one did not quite fit.
     * ------------------------------------------------------------------- */
    const WEBSRC = path.join(__dirname, '..', 'apps', 'web', 'src');
    /* WALKED, NOT LISTED, and comment-stripped at the point of reading.
     *
     * TWO SEPARATE HOLES WERE HERE.
     *
     * The first is the folder. This was `readdirSync(WEBSRC)`, which is the top
     * level and nothing below it. apps/web/src happens to be flat today, so it
     * read all 167 files — but every assertion in this section is of the form
     * "exactly one file does X" or "no file does Y", and the day somebody moves
     * a screen into a subfolder those answers change silently and in the
     * PASSING direction: a second ClassificationChooser in src/records/ is
     * invisible to a listing of the top level, and "exactly one file DEFINES
     * it" goes on saying yes. A hard-coded folder list is the failure this same
     * gate already fixed once in db/residentmoduletest.js's heading scan, where
     * naming screens/ and components/ missed startup/Bootstrap.tsx.
     *
     * The second is the comments. Read raw, /function\s+ClassificationPicker\s*\(/
     * finds the name of a replaced control in the sentence recording that it WAS
     * replaced, so "the four controls it replaced have not come back" fails a
     * staff app that is correct; and in the other direction /api\.classifications\(/
     * finds the call in prose about the call, so "exactly one file talks to the
     * classification endpoints" counts a file that only mentions them. The
     * stripper is the one shared lexer, db/stripcomments.js. */
    const webFiles = [];
    (function walkWeb(dir, prefix) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
          if (e.name === 'node_modules' || e.name === 'dist') continue;
          walkWeb(path.join(dir, e.name), prefix + e.name + '/');
          continue;
        }
        if (/\.tsx?$/.test(e.name)) webFiles.push(prefix + e.name);
      }
    })(WEBSRC, '');
    const srcCache = new Map();
    const srcOf = (f) => {
      if (!srcCache.has(f)) srcCache.set(f, stripComments(fs.readFileSync(path.join(WEBSRC, f), 'utf8')));
      return srcCache.get(f);
    };
    /* And the floor, because nearly every assertion below is a count compared
       against a small number. A walk that read nothing gives `callers.length === 1`
       a false, which fails honestly — but it gives `revived.length === 0` and
       `badProps.length === 0` a true, and those go green over an empty read. */
    ok('The staff-app walk actually read apps/web/src before any of this was counted',
      webFiles.length >= 100, `${webFiles.length} .ts/.tsx file(s) walked`);

    // The classification endpoints may be reached from ONE file and no other.
    const callers = webFiles.filter((f) => f !== 'api.ts'
      && /api\.(classifications|scheduleClasses|classificationScheme)\s*\(/.test(srcOf(f)));
    ok('Exactly one file in the staff app talks to the classification endpoints — the one control',
      callers.length === 1 && callers[0] === 'ClassificationChooser.tsx', callers.join(', ') || 'none');

    const definers = webFiles.filter((f) => /function\s+ClassificationChooser\s*\(/.test(srcOf(f)));
    ok('…and exactly one file DEFINES it',
      definers.length === 1 && definers[0] === 'ClassificationChooser.tsx', definers.join(', ') || 'none');

    const revived = webFiles.filter((f) => /function\s+(ClassificationPicker|SchedulePicker|PickRow)\s*\(/.test(srcOf(f)));
    ok('…and the four controls it replaced have not come back',
      revived.length === 0, revived.join(', ') || 'none');

    /* THE SAME COMPONENT, ON THE SAME PROPS CONTRACT, IN EVERY PLACE. A second
     * picker is not the only way to get four different behaviours — passing a
     * prop the component does not declare, or leaving out the one that makes it
     * a controlled field, gets there too. */
    const chooserFile = srcOf('ClassificationChooser.tsx');
    const declared = new Set(
      (chooserFile.slice(chooserFile.indexOf('export function ClassificationChooser'))
        .match(/^\s*(\w+)\??:/gm) || []).map((m) => m.trim().replace(/\??:$/, '')));
    const usages = [];
    for (const f of webFiles) {
      const src = srcOf(f);
      for (const m of src.matchAll(/<ClassificationChooser\b([\s\S]*?)\/>/g)) usages.push({ file: f, props: m[1] });
    }
    ok('The one control is mounted in every place a classification is chosen — the mapping form and the per-document override',
      usages.length >= 2
      && usages.some((u) => u.file === 'RecordsMapping.tsx')
      && usages.some((u) => u.file === 'RecordSentence.tsx'),
      usages.map((u) => u.file).join(', '));
    const badProps = [];
    for (const u of usages) {
      const names = (u.props.match(/(?:^|\s)([a-zA-Z]\w*)=/g) || []).map((x) => x.trim().replace(/=$/, ''));
      for (const n of names) if (!declared.has(n)) badProps.push(`${u.file}: ${n}`);
      for (const need of ['value', 'onPick']) if (!names.includes(need)) badProps.push(`${u.file}: missing ${need}`);
    }
    ok('…on the SAME props contract everywhere — no screen passing something the control does not declare',
      badProps.length === 0, badProps.join('; ') || `${usages.length} usage(s) checked`);

    /* AND THE PANEL THAT WRAPS IT REACHES EVERY TYPED REGISTER. A control that
     * is identical everywhere but only mounted on two of the four type screens
     * is still two screens where a council cannot do this at all. */
    const panelUsers = webFiles.filter((f) => /<TypeMappingPanel\b/.test(srcOf(f)));
    const mounted = new Set();
    for (const f of panelUsers) {
      /* BOUNDED TO THE TAG. `[\s\S]*?` from the tag name to the first entityCode
         anywhere later means a <TypeMappingPanel> that carries NO entityCode
         silently borrows the next one's, and `mounted` then contains a register
         code no screen actually mounts the panel for — which makes the assertion
         below PASS when it should fail. `[^<>]*?` cannot leave the tag it started
         in, so a panel without an entityCode is simply not counted, which is the
         honest answer and the direction that fails. */
      for (const m of srcOf(f).matchAll(/<TypeMappingPanel[^<>]*?entityCode="([^"]+)"/g)) mounted.add(m[1]);
    }
    ok('The mapping panel is on every typed register\'s own screen — request, application, permit and waste booking types',
      ['service_request_type', 'application_type', 'permit_type', 'waste_booking_type'].every((e) => mounted.has(e)),
      [...mounted].join(', '));
    /* …and the pattern that found them still finds one. A tag-bounded match is
       one JSX reformat away from not matching at all (an entityCode moved onto
       its own line is still inside the tag; a panel wrapped differently might
       not be), and the assertion above would then fail rather than pass — but it
       would read as "a screen lost its panel" instead of "this check lost its
       pattern", and the two get fixed very differently. */
    ok('…and the pattern that counted them still recognises a mounted panel',
      panelUsers.length > 0 && mounted.size >= 4,
      `${panelUsers.length} file(s) mount the panel, ${mounted.size} entity code(s) read off the tags`);

    /* ---------------------------------------------------------------------
     * ONE MAPPING PATH, NOT JUST ONE PICKER.
     *
     * The wizard's Records step is a second PLACE a council maps a record type,
     * and a second place is exactly how a product ends up with two ideas about
     * what shortening a retention means. It is allowed to be a second place; it
     * is not allowed to be a second implementation. So the save endpoint may be
     * reached from ONE file, and every screen that maps anything mounts the form
     * in that file — which is also what keeps the one classification control the
     * one classification control, since that is where it is mounted.
     * ------------------------------------------------------------------- */
    const savers = webFiles.filter((f) => f !== 'api.ts' && /api\.saveTypeMapping\s*\(/.test(srcOf(f)));
    ok('Exactly one file in the staff app saves a mapping — one mapping path, with one shortening gate on it',
      savers.length === 1 && savers[0] === 'RecordsMapping.tsx', savers.join(', ') || 'none');
    const formUsers = webFiles.filter((f) => /<MappingForm\b/.test(srcOf(f)));
    ok('…and the wizard\'s Records step maps through that same form rather than a form of its own',
      formUsers.includes('MigrationRecords.tsx') && formUsers.includes('RecordsMapping.tsx'),
      formUsers.join(', ') || 'none');
    const formDefiners = webFiles.filter((f) => /function\s+MappingForm\s*\(/.test(srcOf(f)));
    ok('…and exactly one file DEFINES it',
      formDefiners.length === 1 && formDefiners[0] === 'RecordsMapping.tsx', formDefiners.join(', ') || 'none');

    /* THE RECORDS STEP'S OWN CHROME. One search, in the register header band —
     * never a second box above it. That is the rule every register in this
     * product follows, and the step is a new register. */
    const stepSrc = srcOf('MigrationRecords.tsx');
    const stepInputs = (stepSrc.match(/<input\b/g) || []).length;
    const stepTicks = (stepSrc.match(/type="checkbox"/g) || []).length;
    ok('The Records step draws ONE search input, and it is the register header\'s own filter row',
      (stepSrc.match(/style=\{S\.filterInput\}|className="lg-filter-input[ "]/g) || []).length === 1 && stepInputs === stepTicks + 1,
      `${stepInputs} input(s), ${stepTicks} of them tick boxes`);
    ok('…and it draws the shared register header rather than a <thead> of its own',
      /<RegisterHead\b/.test(stepSrc) && !/<thead/.test(stepSrc));
    /* Since the inline styles became classes (10 November) a screen's brand
       colours can live in its classes: the class rules count as its source. */
    const ziCss = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'styles', 'screens', 'z-inline.css'), 'utf8');
    const brandByClass = (src) => [...ziCss.matchAll(/\.(lg-[a-z0-9_-]+) \{([^}]*)\}/g)].some((m) => /var\(--lg-brand/.test(m[2]) && src.includes(m[1]));
    const stepBrandHexes = (stepSrc.match(/#0b5e56|#27716a|#eff5f4|#eaf1f1|#e2eceb|#f8fafa/gi) || []);
    ok('…and its brand colour comes from the tokens, never from a literal brand hex',
      stepBrandHexes.length === 0 && (/BRAND_/.test(stepSrc) || brandByClass(stepSrc)), stepBrandHexes.join(' ') || 'tokens only');
    ok('…and it never asks through the browser\'s own confirm dialog',
      !/window\.confirm\s*\(/.test(stepSrc));

    /* THE CHROME. One header row, and nothing above it — the rule every register
     * in this product follows, applied to a control that lives inside a form. */
    ok('The control draws ONE header row and nothing above it — no second search bar, no rule of its own',
      (chooserFile.match(/<input\b/g) || []).length === 1,
      `${(chooserFile.match(/<input\b/g) || []).length} input(s)`);
    /* BRAND COLOUR COMES FROM THE TOKEN, never from the hex behind it. A literal
     * brand hex is a control that stays teal on a council that has rebranded —
     * and it is invisible until that council opens it. */
    const brandHexes = (chooserFile.match(/#0b5e56|#27716a|#eff5f4|#eaf1f1|#e2eceb|#f8fafa/gi) || []);
    ok('…and its brand colour comes from the tokens, never from a literal brand hex',
      brandHexes.length === 0 && (/BRAND_/.test(chooserFile) || brandByClass(chooserFile)), brandHexes.join(' ') || 'tokens only');

  } catch (e) {
    fail++; fails.push('unexpected error');
    console.error('\nUnexpected error:', e && e.stack || e);
  }

  section(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:'); fails.forEach((f) => console.log('  · ' + f)); }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
