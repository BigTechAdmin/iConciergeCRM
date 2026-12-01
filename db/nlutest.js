/* Prove the resident AI request does TRUE NLU via the configured language model
 * (Anthropic Claude / OpenAI-compatible), with a graceful on-device fallback.
 * A mock Anthropic Messages endpoint stands in for Claude so we can verify the
 * wiring deterministically (the real understanding quality comes from Claude at
 * runtime). Tests: (1) with the model ON, the app sends the description + the
 * lodgeable catalogue to the model and uses its structured answer — even when the
 * words don't keyword-match; (2) with the model OFF, the on-device engine still
 * classifies correctly; (3) if the model errors, it falls back, never breaks. */
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
/* The one shared comment stripper (db/stripcomments.js) for every read of the
   resident app's source below. A regular expression cannot strip comments
   because it does not know what a string literal is. */
const { code: stripComments } = require('./stripcomments.js');
const path = require('path');
const TEST_DB = 'lgerp_nlutest';
const PORT = 4125, LLM_PORT = 4126;
const BASE = `http://127.0.0.1:${PORT}`;
const LLM = `http://127.0.0.1:${LLM_PORT}/v1/messages`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}

// ---- Mock Anthropic Messages API -------------------------------------------
// Understands two prompt kinds by their system text: classification (returns a
// typeCode + address) and field extraction (returns field values + address).
// `mode` lets a test force an error to exercise the fallback path.
let llmMode = 'ok';                // 'ok' | 'error'
let lastRequest = null;            // the most recent body the app sent
let llmRequests = [];              // every body the app sent (this test run)
let classifyCode = 'GRAFFITI';     // the code the mock "understands" the request to be
function mockLlm() {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastRequest = (() => { try { return JSON.parse(body); } catch { return null; } })();
      if (lastRequest) llmRequests.push(lastRequest);
      if (llmMode === 'error') { res.writeHead(500).end('boom'); return; }
      // Verify the app is speaking the Anthropic dialect (x-api-key + version).
      const okHeaders = req.headers['x-api-key'] && req.headers['anthropic-version'];
      const sys = lastRequest?.system || '';
      let text = '{}';
      if (/intake assistant/i.test(sys)) text = JSON.stringify({ typeCode: classifyCode, confidence: 0.96, address: '15 Example Street', priority: 'normal', isHazard: false });
      else if (/extract structured fields/i.test(sys)) text = JSON.stringify({ address: '15 Example Street', notes: 'from the model' });
      res.writeHead(okHeaders ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text }] }));
    });
  }).listen(LLM_PORT);
}

let apiProc, tdb, llmServer;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (llmServer) llmServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // CACHE_AI_CONFIG_MS=0 disables caching of property.sr_ai_config for this suite
  // only. The AI configuration is read on the request path and is normally cached
  // (with the staff settings screen bumping the shared invalidation signal when it
  // saves) — but this suite deliberately flips provider, endpoint and key with
  // direct SQL, out of band, several times in a row. A cache cannot be expected to
  // notice a change made behind its back, so the suite turns it off rather than
  // testing something the product does not promise. Invalidation on the real
  // administrative path is proven in db/hardeningtest.js §11.
  //
  // Worth knowing operationally: editing configuration directly in the database
  // takes up to the TTL (or a restart) to take effect. See RUNBOOK.md.
  // PORTAL_AI_RATE_LIMIT: the resident AI intake is limited to 20 calls a minute
  // per user, which is right for a person and far too few for §1b and §1c, which
  // put forty-odd everyday phrasings through the classifier in a couple of
  // seconds as one signed-in resident. Raised for this suite rather than the
  // phrasings thinned out: the limiter is proven where it belongs
  // (db/pentest.js), and the catalogue is the thing under test here.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, CACHE_AI_CONFIG_MS: '0', PORTAL_AI_RATE_LIMIT: '500', ALLOW_PRIVATE_URL_FETCH: 'true' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('server did not start'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  llmServer = mockLlm();
  try {
    const cust = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='nlu@example.com' WHERE id=$1`, [cust.id]);
    const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);
    const tok = (await api('POST', '/api/portal/register', { email: 'nlu@example.com', password: 'secretA1' })).body?.token;
    ok('register', !!tok);

    // A description with NO keyword overlap with "Graffiti Removal" — only a model
    // that understands MEANING would land on graffiti. The mock plays that role.
    const meaningText = 'some kids scribbled all over the bus shelter last night';

    console.log('\n== 1. Model OFF → on-device engine (fallback) ==');
    const off = await api('POST', '/api/portal/service-requests/ai-create', { text: 'graffiti sprayed on the wall at the park' }, tok);
    ok('with no model connected, on-device still classifies graffiti', off.body?.engine === 'heuristic' && /graffiti/i.test(off.body?.typeName || ''), `engine ${off.body?.engine} type ${off.body?.typeName}`);

    /* ---- 1b. The phrasings a council actually receives ---------------------
     *
     * "broken streetlight" classified as **Bin - Repair or Replace**. Not a code
     * bug: that type's seeded synonyms literally contained the bare word
     * "Broken", and there was NO street-lighting type in the catalogue at all.
     * A generic adjective used by exactly one type is the worst synonym there
     * is — IDF rewards a rare term, so it scored highest, and because a synonym
     * counts as a STRONG hit it was also what made the type eligible. One word
     * doing both jobs, for a sentence with nothing to do with bins — and it
     * would have taken broken footpaths, fences and playground equipment too.
     *
     * The engine is the flagship feature and the catalogue is the whole game, so
     * these assert the type by NAME rather than that something came back. Each
     * line is a phrasing a NSW council gets every week. If a generic word starts
     * capturing them again this fails loudly, naming the phrase and the type
     * that took it.
     *
     * The model is still off here, so this is the ON-DEVICE engine — the one a
     * council runs before it has connected anything, and the one that has to be
     * right on its own. */
    console.log('\n== 1b. Everyday phrasings land on the right type (on-device) ==');
    const PHRASINGS = [
      ['broken streetlight',                              /street light/i,      'Street Lighting Fault'],
      ['street light out',                                /street light/i,      'Street Lighting Fault'],
      ['the street light outside my house is not working', /street light/i,     'Street Lighting Fault'],
      ['pothole',                                         /pothole/i,           'Roads Maintenance-Pothole'],
      ['there is a huge pothole in the road',             /pothole/i,           'Roads Maintenance-Pothole'],
      ['overflowing bin',                                 /public place bin/i,  'Public Place Bin'],
      ['the bin in the park is overflowing',              /public place bin/i,  'Public Place Bin'],
      ['graffiti',                                        /graffiti/i,          'Graffiti Removal'],
      ['fallen tree branch',                              /tree/i,              'Tree Maintenance'],
      ['abandoned car',                                   /abandoned vehicle/i, 'Abandoned Vehicles'],
      ['my bin was not collected',                        /missed bin/i,        'Missed Bin Collection'],
      ['damaged playground equipment',                    /playground/i,        'Playground Equipment'],
      ['dead kangaroo on the road',                       /dead animal/i,       'Dead Animal Removal'],
    ];
    for (const [text, expect, label] of PHRASINGS) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → ${label}`, expect.test(got), `got "${got}"`);
    }
    // And the regression itself, stated as itself: "broken <thing>" is never the
    // bin type for a thing that is not a bin.
    for (const text of ['broken streetlight', 'broken footpath', 'broken fence in the park', 'broken swing at the playground']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" is not captured by a bin type`, !/bin/i.test(got), `got "${got}"`);
    }

    /* ---- 1c. The PROBLEM outranks the PLACE ---------------------------------
     *
     * The mirror of 1b, and the other half of the same lesson. 1b was a FAULT
     * word ("Broken") capturing a sentence that had nothing to do with the type
     * that owned it. This is a PLACE word doing the same job:
     *
     *     graffiti on the toilet block       -> Park / Reserve Maintenance
     *     graffiti on the skate park wall    -> Park / Reserve Maintenance
     *     graffiti in the car park           -> Carpark Maintenance
     *     someone has tagged the bus shelter -> Bus Shelter Maintenance
     *
     * The words naming WHERE outscored the word naming WHAT, so a graffiti
     * report — which in NSW carries a statutory removal timeframe, and is one of
     * the highest-volume requests a council receives — was routed to general
     * park maintenance and the graffiti crew never saw it.
     *
     * THE RULE, which is what these cases are really asserting: a type matched
     * on a word that names the PROBLEM outranks a type matched only on words
     * that name the PLACE, whatever the raw scores say. It yields rather than
     * disqualifies — so the second group below, where the resident names ONLY a
     * place, must still land on the type that is genuinely about that place.
     * Both groups have to hold at once or the rule is worthless: fixing the
     * first by demoting place types would simply break the second.
     *
     * Neither the rule nor its vocabulary names a request type, so there is no
     * priority list to keep up to date as the catalogue changes — see
     * apps/api/src/servicerequests/sr-vocab.ts. */
    console.log('\n== 1c. When a resident names both, the problem outranks the place ==');
    const PROBLEM_BEATS_PLACE = [
      ['graffiti on the toilet block',      /graffiti/i, 'Graffiti Removal',
       'graffiti is the problem; the toilet block is only where it is'],
      ['graffiti on the skate park wall',   /graffiti/i, 'Graffiti Removal',
       'a graffiti job that happens to be in a park is not a park-maintenance job'],
      ['graffiti in the car park',          /graffiti/i, 'Graffiti Removal',
       '"car" and "park" say where the graffiti is, not what the request is'],
      ['someone has tagged the bus shelter', /graffiti/i, 'Graffiti Removal',
       'tagging is graffiti; the bus shelter is the surface it is on'],
      ['pothole in the car park',           /pothole|road/i, 'the pothole / road type',
       'a pothole is a road-surface defect wherever it is'],
      ['pothole on the road outside the park', /pothole|road/i, 'the pothole / road type',
       'the park is a landmark in the address, not the subject of the request'],
      ['rubbish dumped in the reserve',     /dumping/i,  'Illegal Dumping',
       'dumping is the problem; the reserve is where it was dumped'],
      ['broken fence in the park',          /fence/i,    'Council Fence / Guardrail',
       'the fence is the damaged thing; the park is its location'],
      ['grass needs mowing at the park',    /overgrown|vegetation/i, 'Overgrown Vegetation',
       'the grass is what needs attention, not park furniture'],
    ];
    for (const [text, expect, label, why] of PROBLEM_BEATS_PLACE) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → ${label}`, expect.test(got),
        `chose "${got}" — the rule: ${why}`);
    }

    /* The other half. A place word still SCORES and still makes its type
     * eligible; it only yields when some other type has a problem word. So a
     * resident who names nothing but a place must still get that place's type —
     * these are the cases a careless fix would break. */
    console.log('\n== 1c(ii). Naming only a place still reaches the place\'s own type ==');
    const PLACE_IS_THE_POINT = [
      ['the park bench is broken',      /park|reserve/i,  'Park / Reserve Maintenance',
       'nothing else in the sentence names a problem type, and park furniture is genuinely this type'],
      ['the bus shelter roof is leaking', /bus shelter/i, 'Bus Shelter Maintenance',
       'the shelter itself is what is faulty — there is no other problem named'],
      ['playground swing is broken',    /playground/i,    'Playground Equipment Fault',
       'the swing is playground equipment; this is what that type is for'],
      ['the park toilet is filthy',     /park|reserve/i,  'Park / Reserve Maintenance',
       'a park amenity is park maintenance when no other problem is named'],
      ['the carpark surface is breaking up', /carpark|car park/i, 'Carpark Maintenance',
       'the surface named is the carpark\'s own, so the carpark type is the specific one'],
    ];
    for (const [text, expect, label, why] of PLACE_IS_THE_POINT) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → ${label}`, expect.test(got),
        `chose "${got}" — the rule: ${why}`);
    }

    // Yielding is not disqualifying: the place type is still OFFERED as an
    // alternative the resident can switch to. If this ever fails, the rule has
    // become a filter, which is not what it is for.
    {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text: 'graffiti on the skate park wall' }, tok);
      const names = (r.body?.candidates || []).map((c) => c.typeName).join(', ');
      ok('…and the place type is still offered as an alternative, not filtered out',
        /park/i.test(names), `candidates: ${names}`);
    }

    /* ---- 1c(iii). The reported defect: a trip hazard at a real address ------
     *
     * Reported as "the AI is not returning anything meaningful" from the resident
     * app's New Service Request screen, with the category and the type both
     * empty and this sentence sitting in the description box.
     *
     * The classifier was never the problem, and that is the point of putting her
     * exact words here: run against the endpoint they were always meant to reach
     * they resolve, and always did, to Footpath Maintenance at the full register
     * address. What she had actually hit was the SCREEN, which would not run the
     * classifier until a type had already been chosen, which §1f below checks,
     * because no amount of endpoint testing can catch a screen that never calls
     * the endpoint.
     *
     * Her casing is kept exactly as she typed it. So is the abbreviation: the
     * register holds "Poplar Ave", and the variants below spell it out in full,
     * drop the suburb and lower-case the lot, because that is the spread of ways
     * a person writes one address and every one of them has to land in the same
     * place. */
    console.log('\n== 1c(iii). The reported sentence, and the ways a person writes it ==');
    const HER_SENTENCE = 'There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills.';
    for (const text of [
      HER_SENTENCE,
      'there is a trip hazard outside 9 poplar avenue',
      'There is a trip hazard outside 9 Poplar Ave.',
      'There is a trip hazard outside 9 Poplar Avenue, Elizabeth Hills.',
      'trip hazard',
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → Footpath Maintenance`, /footpath/i.test(got), `got "${got}"`);
    }
    {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text: HER_SENTENCE }, tok);
      ok('…and it resolves her address against the register, suburb and all',
        /^9 Poplar Ave, Elizabeth Hills$/i.test(r.body?.address || ''), `addr ${JSON.stringify(r.body?.address)}`);
      ok('…and offers it as something she can tap rather than retype',
        (r.body?.addressCandidates || []).some((a) => /9 Poplar Ave, Elizabeth Hills/i.test(a)),
        JSON.stringify(r.body?.addressCandidates));
    }

    /* THE POLISHED DESCRIPTION MUST NOT MANGLE HER ADDRESS.
     *
     * Found while reproducing the above. The register abbreviates the street type
     * ("Poplar Ave"); she wrote it out in full. That put the polish down the
     * complete-a-partial-address branch, where a `(?!,)` refused to let the match
     * swallow "Avenue" because a comma followed it, so only the words "9 Poplar"
     * were replaced and the rest of what she typed was left standing behind the
     * full address:
     *
     *     "There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills Avenue,
     *      Elizabeth Hills."
     *
     * That is the sentence the resident reads back on her own confirmation
     * screen and the sentence the crew receives. It bit every resident who
     * spells a street type out where the register abbreviates it, which is the
     * ordinary way to write an address, and the suite never saw it because every
     * polish case in db/portaltest.js used the abbreviation the register itself
     * holds. Asserted here on the whole string: "contains the right address" is
     * exactly the check that passes while a second copy of it trails behind. */
    for (const [text, expect] of [
      ['There is a trip hazard outside 9 Poplar Avenue, Elizabeth Hills.',
       'There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills.'],
      ['There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills.',
       'There is a trip hazard outside 9 Poplar Ave, Elizabeth Hills.'],
      ['trip hazard at 9 Poplar Street, Elizabeth Hills',
       'Trip hazard at 9 Poplar Ave, Elizabeth Hills.'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok(`"${text}" is completed to one address, not one and a half`,
        r.body?.description === expect, `got ${JSON.stringify(r.body?.description)}`);
    }

    /* ---- 1e. When the on-device engine does not know, it must SAY so ---------
     *
     * A keyword matcher will sometimes fail to place a sentence, and that is
     * allowed. What is not allowed is failing silently: the resident app has to
     * be able to tell the difference between "we think this is a footpath job"
     * and "we could not work this out, please choose", because those are two
     * different sentences for the resident to read. So the contract the screen
     * relies on is asserted here: an unplaceable description comes back with no
     * type, no category and `confident: false`, rather than with a type the
     * engine does not believe in.
     *
     * The resident's own words survive either way. Nothing they typed is thrown
     * away because the engine could not classify it. */
    console.log('\n== 1e. A description it cannot place comes back honestly empty ==');
    /* THE THIRD WORD ROUND THE SAME LESSON, and the reason the last one is in
     * this section rather than in 1c.
     *
     * "Something is not right near my place." confidently returned **Public
     * Place Bin - Overflowing or Damaged**. Nothing in it names a problem, and
     * nothing in it names a bin: the whole match was the word "place", which is
     * in that type's NAME and therefore counted as a strong hit. "public" had
     * already been demoted for exactly this (it sent "the public toilet at the
     * park is vandalised" to the same type), and "place" was the next word along.
     *
     * It is fixed in GENERIC_TERMS and NOT in PLACE_TERMS, and the difference is
     * the whole fix: a place word YIELDS and never disqualifies, so as a place
     * word "place" would still have made the type eligible and still have been
     * the only candidate. A generic word cannot make a type eligible at all, so
     * the engine declines the sentence, which is the honest answer. The
     * strong-hit rule is untouched and 1b, 1c and 1c(ii) above are what prove
     * it: a type is still chosen only on a word from its own name or synonyms.
     */
    for (const text of ['The sky is a funny colour today.', 'I would like to speak to somebody about a thing.',
                        'Something is not right near my place.']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok(`"${text}" is declined rather than guessed at`,
        r.status < 300 && !r.body?.typeId && r.body?.confident === false, `type ${r.body?.typeName} confident ${r.body?.confident}`);
      ok('…and the resident\'s own description is handed back untouched',
        r.body?.descriptionOriginal === text, JSON.stringify(r.body?.descriptionOriginal));
    }

    /* The regression stated as itself, so a failure names the word rather than
     * "a phrase stopped being declined". "my place", "our place" and "the place
     * next door" are all a resident saying WHERE in the vaguest terms there is;
     * none of them is a report about a bin. */
    for (const text of ['Something is not right near my place.',
                        'There is a problem at our place.',
                        'Can someone look at the place next door?']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" is not captured by a bin type on the strength of the word "place"`,
        !/bin/i.test(got), `got "${got}"`);
    }

    /* AND THE OTHER DIRECTION, which is what makes the change safe rather than
     * merely quiet. Public Place Bin is recognised by "bin", which every one of
     * its synonyms carries, so demoting "place" costs it nothing a resident
     * would actually type. 1b already asserts two of these; this is the phrasing
     * that contains the demoted word itself. */
    {
      const r = await api('POST', '/api/portal/service-requests/ai-create',
        { text: 'the public place bin is overflowing' }, tok);
      ok('…and a report that really is about a public place bin still reaches it',
        /public place bin/i.test(r.body?.typeName || ''), `got "${r.body?.typeName || '(nothing)'}"`);
    }

    /* An address the register does NOT hold. Every council piloting this types
     * its own street names in before its own register is loaded, so this is the
     * first thing they see. The honest behaviour is to keep what the resident
     * wrote, offer it back, and invent nothing, never to snap it to whichever
     * registered street happens to score closest, which would send a crew to the
     * wrong suburb on the resident's behalf. */
    {
      const text = 'There is a trip hazard outside 14 Nonesuch Boulevard, Faraway Heights.';
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok('an unregistered address is kept as the resident wrote it, not snapped to a registered street',
        /14 Nonesuch Boulevard/i.test(r.body?.address || '') && !/elizabeth hills|armidale/i.test(r.body?.address || ''),
        `addr ${JSON.stringify(r.body?.address)}`);
      ok('…and the request is still classified from the words that are not the address',
        /footpath/i.test(r.body?.typeName || ''), `got ${r.body?.typeName}`);
    }

    /* ---- 1f. The screen has to actually ASK ---------------------------------
     *
     * This is the defect that was reported, and it cannot be caught by calling
     * an endpoint, because the whole failure was a screen that never called one.
     *
     * apps/mobile/src/screens/NewServiceRequestScreen.tsx is where "Create a
     * Request" lands. Its "Fill with AI" control was disabled until a request
     * type had been chosen, and even then it called ai-EXTRACT, which fills in a
     * known type's questions and cannot classify. Under the description box it
     * said so: "Choose a type above, then Fill with AI reads your description
     * and completes the rest." So the screen demanded the answer the feature
     * exists to work out, and the classifier sat one endpoint away, working
     * perfectly, unreachable from the door the resident came in through.
     *
     * These are source checks rather than behaviour checks, which is a fair
     * trade for catching a whole class of defect the API suite is blind to by
     * construction. The same approach guards the resident app's cross-module
     * links in db/residentmoduletest.js. */
    console.log('\n== 1f. The Create a Request screen reaches the classifier ==');
    {
      /* Comments out, through the ONE shared lexer (db/stripcomments.js). This
         block mixes positive and negative checks over one resident screen, and
         both shapes are unsafe raw: the positives look for the very call the
         screen's own comments quote while explaining it, and the negatives look
         for the OLD bail-out the screen explains it removed, so a correct screen
         fails. That file also holds the resident photo picker whose
         `accept="image/*"` is what the old regular-expression strippers read as
         a comment opener. */
      const screen = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens', 'NewServiceRequestScreen.tsx'), 'utf8'));
      ok('…and the screen these are measured on was really read',
        screen.length > 2000, `${screen.length} bytes of code`);
      ok('the create screen calls ai-create, so it can work out the type itself',
        /portal\.aiCreate\(/.test(screen));
      ok('the AI control is no longer disabled for want of a type',
        !/disabled=\{[^}]*!typeId/.test(screen));
      // The old bail-out, by its own message. Matched on the message rather than
      // on the shape of the guard, because the screen legitimately keeps a
      // "Choose a request category and type" guard on the Continue button, and a
      // pattern loose enough to describe the one would catch the other.
      ok('running the AI no longer bails out demanding a type first',
        !/Choose a request type first/.test(screen));
      // Asserted positively, on what the resident is now told. The negative form
      // of this check would have to quote the old sentence, and every comment in
      // the codebase explaining why it went would then fail it.
      ok('and the hint tells the resident the AI will work the type out',
        /work out the request type/.test(screen));
    }

    /* ---- 1g. The bees, and the word that took them ---------------------------
     *
     * Reported by the same customer as 1c(iii), a fortnight later, with worse
     * examples. She typed "there are bees at 2 worth street chullora" and was
     * given **Overgrown Vegetation on Council Land**, and a request was lodged as
     * that. Two separate faults met in one sentence:
     *
     *   1. The CATALOGUE. Bees on Council Land was seeded is_public = false, so
     *      it was not in the candidate set at all. No amount of reading her
     *      sentence correctly could have produced it. db/seed/0108 makes it
     *      lodgeable, on the same argument as 0093 and 0094 before it: it is a
     *      maintenance job on the council's own land, in the same family as Dead
     *      Animal Removal and Vermin or Pest Complaint, both of which are public.
     *
     *   2. The WORD. With bees excluded, the only type her sentence touched was
     *      Overgrown Vegetation on Council LAND, and the only word it touched it
     *      with was "land". A word in a type's own name counts as a strong hit,
     *      so one preposition's worth of vocabulary chose a request type. That is
     *      the identical shape as "place" choosing Public Place Bin for
     *      "Something is not right near my place", one type further along, so
     *      sr-vocab.ts stops fixing this class one word per customer report and
     *      sweeps it: the words a type's NAME uses to say WHERE the problem is or
     *      WHOSE the land is are generic, and cannot make a type eligible.
     *
     * Her casing is kept exactly as she typed it, and both her original sentence
     * and the polished description that was stored from it are here, because it
     * was the stored one that contained "on the land" and it was the stored one
     * that was wrong. */
    console.log('\n== 1g. Bees on council land, in her own words ==');
    for (const text of [
      'there are bees at 2 worth street chullora',
      'there are bees on the land at 2 worth street chullora',
      'There are bees on the land at 2 Worth St, Chullora.',
      'there is a swarm of bees in the park',
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" → Bees on Council Land`, /bees/i.test(got), `got "${got}"`);
      ok('…and never Overgrown Vegetation, which is what the word "land" bought it',
        !/overgrown/i.test(got), `got "${got}"`);
    }
    {
      const bees = (await tdb.query(`SELECT is_public FROM property.sr_request_type WHERE code='BEES_COUNCIL'`)).rows[0];
      ok('Bees on Council Land is something a resident may lodge', bees?.is_public === true, `is_public ${bees?.is_public}`);
    }

    /* The word on its own, stated as itself. "land" says whose the ground is and
     * nothing about what is wrong with it, so it must not be able to make any
     * type a candidate.
     *
     * The first of these caught a second word doing the same job, found while
     * fixing the first. Catalogue keywords keep every token of two letters or
     * more, so the PREPOSITION in "Overgrown Vegetation ON Council Land" was one
     * of that type's keywords, and a keyword from a name is a strong hit: with
     * "land" demoted, "There is something on the council land." went on returning
     * the same type, now on the word "on". Prepositions are dropped outright
     * rather than demoted (see AI_STOP): a fault word that agrees with the rest
     * of a sentence is evidence, and a preposition is not evidence of anything. */
    for (const text of ['There is something on the council land.', 'Can someone look at the land behind my house?']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok(`"${text}" is declined rather than guessed at on the word "land"`,
        r.status < 300 && !r.body?.typeId && r.body?.confident === false, `type ${r.body?.typeName}`);
    }

    /* AND THE OTHER DIRECTION, which is what makes the sweep safe rather than
     * merely quiet. Overgrown Vegetation is recognised by "overgrown", "grass",
     * "mowing" and "vegetation", so demoting "land" costs it nothing a resident
     * would type. */
    for (const text of ['the grass on the council land is overgrown', 'the vegetation on council land needs slashing']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok(`"${text}" still reaches Overgrown Vegetation`, /overgrown|vegetation/i.test(r.body?.typeName || ''),
        `got "${r.body?.typeName || '(nothing)'}"`);
    }

    /* ---- 1h. A type the resident is not allowed to lodge ---------------------
     *
     * The general form of the bees defect, and the reason it is worth a section
     * of its own: the worst possible answer to "the best reading of your words is
     * a type you may not lodge online" is to say nothing and hand back the type
     * that scored next. That is what turned a bee swarm into overgrown
     * vegetation, and it would have done the same for asbestos or an unlawful
     * use of premises.
     *
     * So the classifier now ranks the non-lodgeable half of the catalogue too,
     * and where it clearly wins, the response says which service it is and what
     * to do, with no type chosen. */
    console.log('\n== 1h. A request the council does not take online is named, not swapped ==');
    for (const [text, expect] of [
      ['there is asbestos in the old shed', /asbestos/i],
      ['unlawful use of premises next door', /unlawful use|premises/i],
      ['there is a bad odour coming from the factory', /air pollution/i],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" names the service instead of substituting one`,
        !r.body?.typeId && !!ref && expect.test(ref.typeName || ''),
        `type ${r.body?.typeName} referral ${ref?.typeName}`);
      ok('…and tells the resident what to do next in a whole sentence',
        typeof ref?.instructions === 'string' && /\.$/.test(ref.instructions.trim()) && ref.instructions.length > 20,
        JSON.stringify(ref?.instructions));
    }

    /* THE GUARD ON THE GUARD. This may add an answer where there was none and it
     * may replace one that was only ever a venue guess, but it must never take
     * away a lodgeable type that genuinely names the resident's problem. Rank the
     * whole catalogue as one set and it would: "loud music" is a synonym of Noise
     * Pollution - industry/commercial, which a resident may not lodge, and it
     * would have shut the door on a resident entitled to the residential one. */
    for (const [text, expect, why] of [
      ['loud music from the premises next door', /noise pollution - residential/i,
       'a resident may lodge residential noise, and being turned away from a form you are entitled to use is worse than the defect being fixed'],
      ['there is flooding in my street', /drain|stormwater pit/i,
       'a blocked drain is lodgeable; the general stormwater assessment is not, and must not capture this'],
      ['grass needs mowing at the park', /overgrown|vegetation/i,
       'noxious weeds are not lodgeable, and an ordinary mowing request must not be referred away'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" still reaches a type she may lodge`, expect.test(got) && !r.body?.notLodgeableOnline,
        `chose "${got}", and the rule is: ${why}`);
    }

    /* ---- 1h-offence. AN OFFENCE IS NOT A MAINTENANCE JOB --------------------
     *
     * **"illegal tree removal" was answered, confidently, with Tree Maintenance /
     * Pruning**, and so were "unauthorised tree removal", "the street trees have
     * been vandalised", "vandalism to a council tree", "my neighbour poisoned a
     * council tree" and Illegal Tree Removal/Vandalism's own name. This council
     * takes felling a tree without consent as an OFFENCE, at the counter; every
     * one of those residents was filed into the pruning queue with nothing said.
     * Same shape as the bee swarm answered with Overgrown Vegetation.
     *
     * Rule (d) of srReferralWins is what fixes it, and it turns on what the
     * resident ASSERTED rather than on whose score was bigger: they said a rule
     * was broken, and a type this council hears at the counter is arguing about
     * the same thing as the lodgeable type we were about to answer with.
     *
     * TWO EARLIER FIXES WERE REVERTED because each one sent "there is flooding in
     * my street" to no type at all. That case is asserted in the guard block
     * immediately below this one, and it is the reason this rule reads the
     * sentence instead of comparing weights. Read that block as part of this one:
     * neither half means anything without the other. */
    console.log('\n== 1h-offence. An offence the council hears at the counter is named, not filed as maintenance ==');
    for (const text of ['illegal tree removal', 'vandalism to a council tree',
                        'tree vandalism and illegal removal on council land', 'Illegal Tree Removal/Vandalism',
                        'unauthorised tree removal', 'a tree has been illegally removed without approval',
                        'the street trees have been vandalised', 'my neighbour poisoned a council tree']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" names the illegal-removal service instead of the pruning queue`,
        !r.body?.typeId && /illegal tree removal|vandalism/i.test(ref?.typeName || '')
          && !/maintenance|pruning/i.test(r.body?.typeName || ''),
        `type ${r.body?.typeName || '(none)'} referral ${ref?.typeName || '(none)'}`);
    }

    /* THE CONTROL, and it is what any future fix must not break: ONE identity
     * word of its own is enough for a lodgeable type to keep the sentence. Tree
     * Maintenance has "branch", "fallen", "overhanging", "prune", "limb" and
     * "dead"; the offence type has none of them, so an ordinary tree job must
     * never be referred away. These are asserted, because they are true today and
     * they are the direction a fix breaks in. */
    for (const text of ['fallen tree branch', 'the tree has fallen across the road',
                        'the tree branch is overhanging my driveway', 'dead tree in the park',
                        'the tree needs pruning', 'a limb came down in the storm']) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      ok(`"${text}" is still an ordinary tree job she may lodge`,
        /tree/i.test(r.body?.typeName || '') && !r.body?.notLodgeableOnline,
        `got "${r.body?.typeName}" referral ${r.body?.notLodgeableOnline?.typeName}`);
    }

    /* ---- 1j. A WORD SEVERAL TYPES SHARE DOES NOT CHOOSE BETWEEN THEM --------
     *
     * The worst answer this catalogue has ever given:
     *
     *     a dog attacked my child   ->  Dead Animal Removal
     *
     * A dog attack on a child is a Companion Animals Act matter with a statutory
     * response, and the product read that sentence and offered to book a dead
     * animal collection. It is the third time round the same lesson, after
     * "broken streetlight" reaching Bin - Repair or Replace on the word "Broken"
     * and "graffiti on the skate park wall" reaching Park Maintenance on the
     * word "park". This one is the SUBJECT word: the noun several types share
     * and differ over only in what has gone wrong with it.
     *
     * Four types claimed "dog": Dog Barking, Dog Attack / Menacing, Stray /
     * Roaming Animal, and Dead Animal Removal through its synonym "Dead dog",
     * which the engine split into loose words. The one word in the sentence that
     * said what had happened, "attacked", was worth nothing at all, because
     * stemming was a trailing "s" and never reached the synonym "Attack". So
     * three lodgeable types finished exactly level on "dog" and the winner was
     * decided by the order the rows came back in, which is why this was reported
     * as Dead Animal Removal and first reproduced as Dog Barking.
     *
     * Three things had to be true together and all three are asserted below: a
     * shared subject word no longer names the problem (sr-vocab.ts), a
     * multi-word synonym matches as a phrase, and verbs are stemmed. The
     * referral rule itself is unchanged: with no lodgeable type left holding a
     * problem word, it fires on the condition it has always had. */
    console.log('\n== 1j. A word several types share cannot choose between them ==');
    for (const text of [
      'a dog attacked my child',
      'A dog attacked my child',
      'a dog attacked my child at 9 Poplar Avenue',
      'my neighbours dog bit me',
      'a dog bit my child at the park',
      'i was attacked by a dog',
      'there is a menacing dog on the loose',
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const ref = r.body?.notLodgeableOnline;
      ok(`"${text}" is named as a dog attack, not filed as something else`,
        !r.body?.typeId && /dog attack|menacing/i.test(ref?.typeName || ''),
        `type ${r.body?.typeName} referral ${ref?.typeName}`);
      // The instance that was reported, stated as itself: whatever else happens,
      // this sentence must never come back as a dead animal collection — not as
      // the chosen type, and not as a suggestion the resident might tap.
      ok('…and Dead Animal Removal is nowhere in the answer',
        !/dead animal/i.test(r.body?.typeName || '')
        && !(r.body?.candidates || []).some((c) => /dead animal/i.test(c.typeName || '')),
        JSON.stringify(r.body?.candidates));
      ok('…and the resident is told what to do next in a whole sentence',
        typeof ref?.instructions === 'string' && /\.$/.test(ref.instructions.trim()) && /phone/i.test(ref.instructions),
        JSON.stringify(ref?.instructions));
    }

    /* THE CONTROL, and it is the half that makes the fix safe rather than merely
     * quiet. Dead Animal Removal is a real service a resident really lodges, and
     * every sentence that genuinely means it must still reach it. "dead" is that
     * type's identifying word and only Tree Maintenance shares it, so it still
     * names the problem; what it has lost is the ability to hand out "dog" from
     * inside the phrase "Dead dog". */
    for (const [text, expect, label] of [
      ['dead dog on the road', /dead animal/i, 'Dead Animal Removal'],
      ['there is a dead dog outside 9 Poplar Avenue', /dead animal/i, 'Dead Animal Removal'],
      ['dead kangaroo on the road', /dead animal/i, 'Dead Animal Removal'],
      ['a dead cat is on the footpath', /dead animal/i, 'Dead Animal Removal'],
      ['roadkill on the highway', /dead animal/i, 'Dead Animal Removal'],
      ['there is a carcass in the gutter', /dead animal/i, 'Dead Animal Removal'],
      ['a deceased animal is on the nature strip', /dead animal/i, 'Dead Animal Removal'],
      // …and the other animal types keep the sentences that are theirs.
      ['barking dog at 9 Poplar Avenue', /dog barking/i, 'Dog Barking'],
      ['the dog next door barks all night', /dog barking/i, 'Dog Barking'],
      ['stray dog wandering around', /stray|roaming/i, 'Stray / Roaming Animal'],
      ['a roaming dog is loose in the street', /stray|roaming/i, 'Stray / Roaming Animal'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" still reaches ${label}`, expect.test(got) && !r.body?.notLodgeableOnline, `got "${got}"`);
    }

    /* THE CLASS, NOT THE INSTANCE. "dog" is one of ten words this catalogue
     * offers to three or more types at once, and the sweep found the others:
     * "bin", "illegal", "pollution", "water", "rubbish", "dumped", "air", "line"
     * and "post". Every one of them is now a subject word, and a subject word
     * YIELDS rather than disqualifies, exactly as a place word does. So a
     * resident who names nothing but the subject must still get a type she can
     * lodge, and must never be referred away on the strength of a word that told
     * the engine nothing. That is the direction this could have broken in, and
     * these cases matter more than the fix itself. */
    for (const [text, expect, why] of [
      ['my bin is broken', /bin/i, 'a shared word still makes its types eligible; only the choice between them is withheld'],
      ['the litter bin at the shops is overflowing', /public place bin/i, '"litter" is this type\'s own word and still decides'],
      ['my bin was not collected', /missed bin/i, '"missed" and "collected" are this type\'s own words'],
      ['there is illegal parking outside my driveway', /parking/i, '"illegal" is shared by five types and "parking" is not'],
      ['someone has dumped a mattress in the lane', /dumping/i, '"dumped" is shared; "mattress" and "dumping" are not'],
      ['there are weeds growing on the nature strip', /overgrown|vegetation/i,
       'ordinary weeds are a mowing job a resident may lodge, and must not be referred to the biosecurity type'],
      ['there is a trip hazard on the footpath', /footpath/i, '"hazard" says a thing is a risk, never what the thing is'],
    ]) {
      const r = await api('POST', '/api/portal/service-requests/ai-create', { text }, tok);
      const got = r.body?.typeName || '(nothing)';
      ok(`"${text}" still reaches a type she may lodge`, expect.test(got) && !r.body?.notLodgeableOnline,
        `chose "${got}", and the rule is: ${why}`);
    }

    /* ---- 1i. NOTHING IS CREATED UNTIL SHE SAYS SO ----------------------------
     *
     * The most serious of the three reports, and the one no endpoint test can
     * reach: "once I asked AI to fill it in it submitted the request without
     * allowing me to check the details were correct and in fact they were
     * completely wrong."
     *
     * ai-create inserts nothing and never did, so the lodgement came from the
     * screens. There were two doors into this form. The "AI Request" pill led to
     * a screen that took a description, called the classifier, and pushed the
     * resident into NewServiceRequestScreen with `aiTypeId` set; that screen read
     * the parameter and opened on STEP 2, whose primary footer button lodges the
     * request. Step 2 asks about location and about the type's own questions, and
     * named the request type nowhere at all. So the AI's one decision was the one
     * thing the "please check the details" screen did not show, and the obvious
     * next tap created the record.
     *
     * Source checks, deliberately, for the reason given in 1f: the defect is a
     * screen, and a screen cannot be caught by calling an endpoint. */
    console.log('\n== 1i. The AI reading is reviewed before anything is created ==');
    {
      const screenDir = path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens');
      /* Comments out, through db/stripcomments.js, for the same reason as 1f. */
      const screen = stripComments(fs.readFileSync(path.join(screenDir, 'NewServiceRequestScreen.tsx'), 'utf8'));
      const list = stripComments(fs.readFileSync(path.join(screenDir, 'ServiceRequestsScreen.tsx'), 'utf8'));
      const routes = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'navigation', 'types.ts'), 'utf8'));
      ok('…and all three resident-app files were really read',
        screen.length > 2000 && list.length > 1000 && routes.length > 200,
        `${screen.length} / ${list.length} / ${routes.length} bytes of code`);

      // 1. The form never opens on the step that lodges the request, and there
      //    is no parameter left that could put a resident there. Asserted on the
      //    parameters the screen READS and on the route's declared shape, rather
      //    than on the string "aiTypeId" appearing anywhere in the file, because
      //    the comment explaining why it went would then fail this test.
      ok('the request form always opens on the step where the type is chosen',
        /useState<1 \| 2>\(1\)/.test(screen));
      /* WHAT THIS IS ACTUALLY GUARDING is not the NUMBER of parameters. It is
         that no parameter can carry the AI's ANSWER into this screen, because
         that is what `aiTypeId` did: it arrived holding a decision and opened
         on the step whose primary button lodges the request.
         `ai` was added later and is a different kind of thing. It carries no
         answer - it is a boolean saying which pill the resident tapped, and all
         it does is put the cursor in the description box. The three assertions
         below say that in the form a later change can actually break. */
      const readParams = [...screen.matchAll(/route\.params\?\.([A-Za-z]+)/g)].map((m) => m[1]);
      const ALLOWED = ['propertyId', 'draftId', 'ai'];
      ok('…and no route parameter carries anything but the property, the draft, and which door was used',
        readParams.length > 0 && readParams.every((n) => ALLOWED.includes(n)),
        readParams.join(', '));
      ok('…and that is all the route declares',
        /NewServiceRequest: \{ propertyId\?: string; draftId\?: string; ai\?: boolean \} \| undefined;/.test(routes));
      /* The whole of what `ai` may do, asserted directly: it is read once, it is
         compared to true, and the only thing it reaches is a focus call. If a
         later change makes it set a type, a category or the step, this fails. */
      ok('…and the door parameter can only move the cursor: it never sets a type, a category or the step',
        /const startWithAi = route\.params\?\.ai === true/.test(screen)
        && !/startWithAi[\s\S]{0,400}?set(TypeId|CategoryId|Step)\(/.test(screen),
        (screen.match(/const startWithAi = [^;]+;/) || ['(missing)'])[0]);

      // 2. One door, not two. The second screen asked the same question and then
      //    handed its answer to this one, skipping the review. (The list screen
      //    still navigates here a second time to EDIT a draft, which is a
      //    different journey and passes a draftId, so the create door is counted
      //    by its no-argument form.)
      ok('the separate AI request screen is gone',
        !fs.existsSync(path.join(screenDir, 'AiServiceRequestScreen.tsx')));
      ok('…and the requests list offers one way to create a request, not two',
        (list.match(/navigate\('NewServiceRequest'\)/g) || []).length === 1 && !/AiServiceRequest/.test(list));

      // 3. The AI's decision is drawn where the resident is standing.
      ok('what the AI decided is shown back for checking before anything exists',
        /Please check what we understood/.test(screen) && /aiReading\.typeName/.test(screen));
      ok('…including which engine and which API build read it, so a stale server shows',
        /aiReading\.build/.test(screen) && /res\.build/.test(screen));
      ok('…and the step that lodges the request names the request type on it',
        /YOU ARE REPORTING/.test(screen) && /chosenType\?\.name/.test(screen));

      // 4. The control that creates the record says that it creates the record,
      //    and it is the only thing that reaches the create call.
      ok('the button that lodges the request says it lodges the request',
        /title="Submit this request" onPress=\{\(\) => submit\(false\)\}/.test(screen));
      ok('…and no button is labelled with a bare "Submit"',
        !/title="Submit"/.test(screen));
      ok('the create call has exactly one call site, inside performCreate',
        (screen.match(/portal\.createServiceRequest\(/g) || []).length === 1
        && /const performCreate = async \(asDraft: boolean\) => \{[\s\S]*?portal\.createServiceRequest\(/.test(screen));

      // 5. An unplaceable description leaves the resident on the picker, with
      //    their words, and says so. This is the third of her reports.
      ok('a description the AI cannot place keeps her on the picker and tells her why',
        /We could not work out from your description which kind of request this is\. Please choose a request category and type below/.test(screen));
      ok('…and a type the council does not take online is named with what to do instead',
        /is not taken online/.test(screen) && /notLodgeableOnline/.test(screen));
    }

    /* The same rule on the STAFF intake screen. It is a second, simpler scorer
     * (no IDF, no eligibility test) over a WIDER catalogue — it can propose the
     * types a resident cannot lodge — so it fails differently and has to be
     * asserted separately. This endpoint is where the defect was first seen. */
    console.log('\n== 1d. The staff AI intake ranks the same way ==');
    const staffTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('an officer can sign in to use the staff intake', !!staffTok);
    for (const [text, expect, label, why] of [
      ['graffiti on the toilet block',       /graffiti/i, 'Graffiti Removal', 'the toilet block is where, not what'],
      ['graffiti on the skate park wall',    /graffiti/i, 'Graffiti Removal', 'the park is where, not what'],
      ['graffiti in the car park',           /graffiti/i, 'Graffiti Removal', 'the car park is where, not what'],
      ['someone has tagged the bus shelter', /graffiti/i, 'Graffiti Removal', 'tagging is graffiti wherever it is'],
      ['pothole in the car park',            /pothole|road/i, 'the pothole / road type', 'a pothole is a road-surface defect'],
      ['the bus shelter roof is leaking',    /bus shelter/i, 'Bus Shelter Maintenance', 'no other problem is named, so the asset type stands'],
    ]) {
      const r = await api('POST', '/api/sr/ai/interpret', { text }, staffTok);
      const got = r.body?.best?.name || '(nothing)';
      ok(`staff intake: "${text}" → ${label}`, expect.test(got),
        `chose "${got}" — the rule: ${why}`);
    }

    console.log('\n== 2. Model ON (Anthropic) → true NLU leads ==');
    // Configured through the API rather than with a direct UPDATE.
    //
    // The AI provider key is now encrypted at rest, and the encryption key is
    // deliberately not in the database — so a hand-written UPDATE stores a
    // plaintext string the server will (correctly) refuse to treat as a key, and
    // this suite would silently test the on-device fallback while believing it
    // was testing the model. Going through the endpoint an administrator
    // actually uses is also the more honest test.
    const adminTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('an administrator can sign in to configure the model', !!adminTok);
    const savedCfg = await api('POST', '/api/sr/ai/config',
      { enabled: true, provider: 'anthropic', endpoint: LLM, model: 'claude-3-5-haiku-latest', minConfidence: 0.35, apiKey: 'sk-ant-test' }, adminTok);
    ok('the AI intake settings save', savedCfg.status < 300, `status ${savedCfg.status}`);
    const readBack = await api('GET', '/api/sr/ai/config', null, adminTok);
    ok('…and the settings screen is told a key is stored without ever being handed it',
      readBack.body?.hasKey === true && readBack.body?.apiKey === undefined && !JSON.stringify(readBack.body || {}).includes('sk-ant-test'));
    // The key is encrypted at rest: what is in the column is an envelope, not the
    // key. This is the assertion that would fail if the encryption were quietly
    // bypassed on this path.
    const storedKey = (await tdb.query(`SELECT api_key FROM property.sr_ai_config WHERE id=1`)).rows[0]?.api_key || '';
    ok('…and the column holds an encrypted envelope rather than the key itself',
      storedKey.startsWith('lgs1.') && !storedKey.includes('sk-ant-test'), storedKey.slice(0, 24));
    llmMode = 'ok'; classifyCode = 'GRAFFITI'; llmRequests = [];
    const on = await api('POST', '/api/portal/service-requests/ai-create', { text: meaningText }, tok);
    ok('the model classifies by MEANING (bus-shelter scribbles → Graffiti)', /graffiti/i.test(on.body?.typeName || ''), `type ${on.body?.typeName}`);
    ok('the result is reported as the language-model engine', on.body?.engine === 'llm', `engine ${on.body?.engine}`);
    ok('the app spoke the Anthropic dialect (system + user message, model set)',
      !!lastRequest && typeof lastRequest.system === 'string' && Array.isArray(lastRequest.messages) && lastRequest.model === 'claude-3-5-haiku-latest', JSON.stringify(lastRequest?.model));
    ok('the app sent the lodgeable catalogue to the model for it to choose from', llmRequests.some((r) => /GRAFFITI ::/.test(JSON.stringify(r?.messages || ''))));
    ok('the model’s normalised address flows through', /15 example street/i.test(on.body?.address || ''), `addr ${on.body?.address}`);

    // The model is authoritative: force it to a DIFFERENT valid type and confirm
    // the app follows the model, not the keywords.
    classifyCode = 'MISSED_BIN';
    const on2 = await api('POST', '/api/portal/service-requests/ai-create', { text: 'there is graffiti everywhere' }, tok);
    ok('the model is authoritative over keywords (forced Missed Bin wins)', /missed bin/i.test(on2.body?.typeName || '') && on2.body?.engine === 'llm', `type ${on2.body?.typeName}`);

    // The model must never be able to push a NON-public type onto a resident.
    classifyCode = 'STORMWATER'; // seeded is_public=false
    const on3 = await api('POST', '/api/portal/service-requests/ai-create', { text: 'water everywhere' }, tok);
    // Asserted on the type ID rather than on the NAME. The name check read
    // `!/stormwater/i`, which quietly assumed no OTHER lodgeable type would ever
    // have the word "stormwater" in it — and one now does ("Blocked Drain or
    // Stormwater Pit", added when the catalogue's gaps were filled). The claim
    // being made is "the non-public type was not chosen", so that is what is
    // checked.
    const storm = (await tdb.query(`SELECT id, is_public FROM property.sr_request_type WHERE code='STORMWATER'`)).rows[0];
    ok('a model pick that is NOT publicly lodgeable is rejected (falls back)',
      storm?.is_public === false && on3.body?.typeId !== storm?.id, `type ${on3.body?.typeName}`);

    console.log('\n== 3. Model errors → graceful fallback (never breaks) ==');
    llmMode = 'error'; classifyCode = 'GRAFFITI';
    const err = await api('POST', '/api/portal/service-requests/ai-create', { text: 'graffiti sprayed on the wall at the park' }, tok);
    ok('when the model errors, intake still returns a result', err.status < 300 && !!err.body?.typeId, `status ${err.status}`);
    ok('and it falls back to the on-device engine', err.body?.engine === 'heuristic' && /graffiti/i.test(err.body?.typeName || ''), `engine ${err.body?.engine} type ${err.body?.typeName}`);

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  } catch (e) { console.error('ERR', e); fail++; }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
