/* =============================================================================
 * LGERP self-test, NO NEW HTTP ROUTE ARRIVES WITH NOTHING POINTING AT IT.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * An audit counted the HTTP routes this API declares and then counted how many of
 * them any file in db/ so much as NAMES. The answer was 1,732 routes and 229 of
 * them addressed by nothing at all. This suite's own count, with the matcher
 * described below, is worse: 263, of which 141 are writes.
 *
 * 263 is too many to test properly in one round, and a suite that pretended
 * otherwise would be a worse lie than the gap. So this file does not assert
 * coverage. It asserts that the gap DOES NOT GROW, that it is visible, and that
 * every movement in it is named — the same shape as the budgets in
 * db/staffnavtest.js (TIMER_FILE_BUDGET, CHIP_BUDGET, SAVE_GAP_BUDGET,
 * MUT_LITERAL_BUDGET, CONFIRM_BUDGET), which is the idiom this repo already uses
 * for a debt it has decided to pay down rather than deny.
 *
 * TWO BUDGETS, AND THE SECOND ONE IS THE IMPORTANT ONE. A read-only lookup with
 * nothing pointing at it is a gap. A POST, PUT, PATCH or DELETE with nothing
 * pointing at it is an untested write: it moves a council's money, a resident's
 * record or somebody's employment, and nothing anywhere would notice if it
 * stopped working or started working on the wrong row. If the two counts shared
 * one budget, a new untested write could land inside the slack of a large total
 * and never be mentioned. So mutating routes are counted and budgeted
 * separately, and that number must come down first.
 *
 * ===================== WHAT "ADDRESSED" MEANS, EXACTLY =======================
 *
 * READ THIS BEFORE QUOTING ANY NUMBER OUT OF THIS FILE. It is the one thing about
 * this suite that is easy to get wrong in the direction that flatters us.
 *
 * "Addressed" means SOME FILE IN db/ CONTAINS A PATH THAT MATCHES THIS ROUTE.
 * That is all. It does NOT mean:
 *
 *   • that the route is exercised. The path may appear in a comment-free line
 *     that never runs, in a table of names, in a permission fixture, or in a
 *     branch the suite skips.
 *   • that it is exercised with the RIGHT METHOD. Nothing here reads the HTTP
 *     verb the test uses, because in this repo the verb sits in a helper (`G`,
 *     `P`, `N('PATCH', …)`, a bare `fetch` with an options object) and inferring
 *     it reliably would be a second parser with its own silent failures. So
 *     `POST /api/x/:id/cancel` counts as addressed the moment any file mentions
 *     `/api/x/${id}/cancel`, even if the only test of it is a GET.
 *   • that the assertions over it are worth anything. A path mentioned once in a
 *     smoke check and a path with forty assertions over it are the same here.
 *
 * What it IS good for is exactly one thing, which is the thing it is used for: a
 * route nothing even MENTIONS is certainly untested, so the uncovered set is a
 * lower bound on the untested set, and it can be watched. Every route this file
 * calls covered may still be untested. No route it calls uncovered is tested.
 *
 * ========================= THE MATCHER, AND ITS BIAS =========================
 *
 * A false PASS here is much worse than a false failure: it removes a route from
 * the list and from anybody's attention for ever, silently. A false failure just
 * makes somebody look. So every choice below is the strict one, and the three
 * that matter are the ones a looser matcher gets wrong:
 *
 *   1. SEGMENT COUNTS MUST BE EQUAL. `/api/rates/years/:id` is NOT addressed by
 *      a test naming `/api/rates/years`. Prefix matching would have made most of
 *      this API "covered" by a handful of register paths.
 *   2. A VARIABLE TEST SEGMENT (`${id}`, a bare number, a UUID) MATCHES ONLY A
 *      `:param` ROUTE SEGMENT, never a literal one. The loose reading is what
 *      made `POST /api/disposal/classes/describe` look addressed, because
 *      disposalintegrationtest.js names `/api/disposal/classes/${CBLOCK.id}` and
 *      a wildcard was allowed to stand in for the literal word `describe`. It is
 *      also what made `GET /api/certificates/property/:pid` look addressed by
 *      `/api/certificates/${id}/content`. Thirty-six routes moved on this rule
 *      alone, and every one of them checked by hand was genuinely unmentioned.
 *   3. A `:param` ROUTE SEGMENT DOES NOT SWALLOW A SIBLING ROUTE'S NAME. The
 *      tests name `/api/investments/report`, and `report` is its own route; a
 *      matcher that let `:id` stand for it reported `GET /api/investments/:id`
 *      as addressed by a test that has never asked for one investment. Same for
 *      `/api/range/devices/heartbeat` against `DELETE /api/range/devices/:id`
 *      and `/api/finance/journals/batch` against `GET /api/finance/journals/:id`.
 *      So a literal in a param position matches unless it is a literal segment
 *      some OTHER route declares at that same position under the same prefix.
 *
 * Section 2 asserts all of that on named cases in BOTH directions, including the
 * three real false passes above, so the bias is a tested property of this file
 * rather than a claim in this comment.
 *
 * WHY THIS NUMBER IS NOT THE AUDIT'S 229. The route count agrees exactly, 1,732.
 * The uncovered count does not, and the difference is entirely rules 2 and 3:
 * with both relaxed this file reports 220, with rule 2 alone 256, with both 263.
 * 229 sits inside that band, so the audit's matcher was in the loose family with
 * slightly different normalisation. The strict number is the one budgeted here
 * because every case in the loose→strict delta that was checked by hand was a
 * real false pass, and a ratchet set on a flattering number ratchets nothing.
 *
 * ==================== HOW TO WORK WITH THIS, AS A READER =====================
 *
 * The list of currently-uncovered routes is COMMITTED, at
 * db/routecoverage-uncovered.txt, sorted. That file is why this suite can tell
 * you WHICH route is new instead of handing you "264 > 263" and a morning of
 * re-running the audit by hand. The list is data, not a second budget: the
 * budgets are the two constants below.
 *
 *   • A NEW UNCOVERED ROUTE — you added a route, or you deleted the last test
 *     that named one. Section 4 prints it. Either write something that addresses
 *     it (best), or add it to the list and raise nothing: the budgets do not go
 *     up. That is the whole point of a ratchet.
 *   • A ROUTE YOU HAVE COVERED — section 4 prints it as FIXED and the suite goes
 *     red ON PURPOSE. Delete its line from the list, lower the budget(s) by what
 *     you fixed, and the gate is green at a number that is true. An improvement
 *     that leaves the budget alone is how a ratchet quietly stops meaning
 *     anything, so it is made impossible here.
 *
 * NEVER RAISE A BUDGET. If you are about to, you are adding an untested write to
 * a system that runs rates, payroll and a resident's personal record.
 *
 * Source analysis only: no database, no server, so it runs in under a second and
 * fails at test time rather than in a council's support queue.
 *
 * Run with:  node routecoveragetest.js
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

/* ======================= THE RATCHET. LOWER, NEVER RAISE. ==================== */
/* Routes no file in db/ names at all. Measured 2026-09-29 at 263 of 1,732;
 * lowered to 236 on 2026-09-30 when db/ratestest.js took on the twenty-two
 * rates routes nothing was driving (nineteen of them writes) — see section 19
 * there, and the Valuer General loader defect that covering them found. Then by
 * cluster: 225 (resident modules), 198 (the property register), 173 (finance),
 * and 157 on 2026-10-05 when db/govroutestest.js took on the sixteen governance
 * routes — see the withdrawn-summary and resolve-comment defects that covering
 * them found.
 *
 * Lowered to 81 on 2026-10-22, on a sweep that went at the list from the other
 * end: not by cluster but by WHAT THE WRITE DOES. Six of the ten were the
 * routes that take a security control OFF — the list of who holds a second
 * factor, turning your own factor off, replacing the recovery codes, requiring
 * a factor of a whole role, breaking a federated link, and deactivating an
 * account (db/authtest.js section 21). All six worked and none was driven,
 * which is the worst shape a hole in a suite this size can take: nothing would
 * have said a word if one of them had stopped auditing, started accepting a
 * read-only session, or begun handing the seed back. The other four were
 * lodging a draft permit, cancelling an issued one, taking a condition off and
 * withdrawing an erasure request (db/permittest.js 13b, db/custtest.js 28).
 *
 * Lowered to 47 on 2026-10-24, when the WRITES went to nil. All twenty-seven
 * remaining mutating routes were covered in one pass, spread across fourteen
 * suites: the rates posting rules and the sale-of-land withdrawal, the venue
 * lookups and the hours copy, the kerbside change and the bin off a service,
 * the timesheet day and the review goal, the list rename and the grid columns,
 * the appointment host, the class description and the queued sentencing pass,
 * the grant state, the map provider, the certificate notations and the emailed
 * certificate, the two Australia Post validations, the paper behind an
 * approval, the EDRMS backlog, the saved-list rollback, the two document
 * template routes, and a note taken off a customer's file.
 *
 * Three real defects fell out of covering them, which is the argument for this
 * ratchet in one line: copying a venue's opening hours from a source with none
 * DELETED the target's week and left the venue unbookable with no undo; a
 * document could be filed against an approval that did not exist, leaving a
 * sensitive file invisible on every screen and out of reach of an erasure; and
 * a public-holiday collection change could not be taken back.
 *
 * NIL, as of 2026-10-24. The remaining forty-seven reads went in one pass
 * across sixteen suites, and the list file is empty. Two more defects fell out
 * of those: the ABA direct debit file's descriptive record was 110 characters
 * where every record in the format is 120, which a bank rejects without saying
 * why; and the comments on a SOFT-DELETED service request were still served,
 * which was the one place a deleted request stayed readable and the comments
 * are what carry what the council said about a resident.
 *
 * This budget stays at nil. Both numbers below are now floors rather than
 * ceilings: a route arrives with its test, or it does not arrive. */
const UNCOVERED_BUDGET = 0;
/* Of those, the POST / PUT / PATCH / DELETE ones: writes nothing points at.
 *
 * NIL, as of 2026-10-24. Every mutating route in this product is named by at
 * least one suite in db/. This budget stays at nil: a new write arrives with
 * its test, or it does not arrive. */
const UNCOVERED_MUTATING_BUDGET = 0;
/* ============================================================================ */

const ROOT = path.join(__dirname, '..');
const API = path.join(ROOT, 'apps/api/src');
const LIST_FILE = path.join(__dirname, 'routecoverage-uncovered.txt');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walk(dir, re, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, re, out); }
    else if (re.test(e.name)) out.push(p);
  }
  return out;
}

/* Comments come out of BOTH sides before anything is counted, through the one
   shared stripper (db/stripcomments.js, and the argument for it being shared is
   at the top of that file). It matters in both directions here. On the API side,
   a route decorator written out inside a comment above the fix that replaced it
   would be counted as a route that does not exist. On the db/ side — and this is
   the direction that flatters us — the suites in this repo explain themselves at
   length and those explanations QUOTE the paths they discuss, so a scan that
   read comments would report a route as addressed on the strength of a sentence
   about it. Every path counted below is a path in code. */
const { code } = require('./stripcomments.js');

console.log('LGERP self-test, no new HTTP route arrives with nothing pointing at it\n');

// ---------------------------------------------------------------------------
section('1. EVERY ROUTE THE API DECLARES, READ OFF THE DECORATORS');
// ---------------------------------------------------------------------------
/* Read from apps/api/src rather than listed here, because a list would go stale
 * the first time somebody added a controller and the suite would then be
 * ratcheting a number about last month's API.
 *
 * Scanned over every .ts that carries an @Controller, not only *.controller.ts.
 * That is not tidiness: GET /health is declared by a HealthController written
 * INSIDE apps/api/src/app.module.ts, and a scan restricted to *.controller.ts
 * misses it and reports 1,731. That one route is the whole difference between
 * this file's route count and the audit's. */
const HTTP_DECORATOR = /@(Get|Post|Put|Patch|Delete|All|Options|Head)\(([^)]*)\)/g;
const routes = [];
const computedPaths = [];   // a decorator whose path is not a plain literal
const unattached = [];      // a route decorator with no @Controller above it
const unreadable = [];      // a decorator shape this parser could not take apart
const controllerFiles = [];

/** A decorator argument as a plain string, or null if it is anything else. */
function literalArg(s) {
  if (s === '') return '';                                  // @Get() → the prefix itself
  const q = s.match(/^'([^']*)'$/) || s.match(/^"([^"]*)"$/) || s.match(/^`([^`${]*)`$/);
  return q ? q[1] : null;
}

for (const f of walk(API, /\.ts$/)) {
  const src = code(fs.readFileSync(f, 'utf8'));
  if (!/@Controller\(/.test(src)) continue;
  controllerFiles.push(rel(f));
  /* One file may hold more than one controller class — eight do, auth/mfa,
     auth/secrets, auth/sso, auth/auth, governance-portal, lowcode.query,
     lowcode.nav and recruitment — so the prefix for a route is the LAST
     @Controller declared above it, not the first in the file. */
  const prefixes = [...src.matchAll(/@Controller\(([^)]*)\)/g)].map((m) => ({ at: m.index, arg: m[1].trim() }));
  for (const m of src.matchAll(HTTP_DECORATOR)) {
    let owner = null;
    for (const c of prefixes) { if (c.at < m.index) owner = c; else break; }
    if (!owner) { unattached.push(`${rel(f)}: ${m[0]}`); continue; }
    const prefix = literalArg(owner.arg);
    const sub = literalArg(m[2].trim());
    if (prefix === null || sub === null) {
      /* The audit said every decorator path in this API is a literal string.
         It is true today and it is not assumed: a computed path is COUNTED and
         NAMED here rather than dropped, because a route quietly missing from the
         enumeration is a route quietly missing from the budget. */
      computedPaths.push(`${rel(f)}: @${m[1]}(${m[2].trim()}) under @Controller(${owner.arg})`);
      continue;
    }
    routes.push({
      method: m[1].toUpperCase(),
      path: '/' + [...prefix.split('/'), ...sub.split('/')].filter(Boolean).join('/'),
      file: rel(f),
    });
  }
}

/* CANNOT PASS VACUOUSLY. The parser above reads a decorator with a regular
   expression that stops at the first `)`, so a shape it cannot take apart would
   simply not appear in `routes` and the budget would silently describe a smaller
   API. So the routes it produced are reconciled against a DUMB count of the
   decorator keywords in the same files: every @Get in a controller file must
   have ended up in exactly one of the four buckets. */
let rawDecorators = 0;
for (const f of controllerFiles) {
  const src = code(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  rawDecorators += (src.match(/@(?:Get|Post|Put|Patch|Delete|All|Options|Head)\s*\(/g) || []).length;
}
const accounted = routes.length + computedPaths.length + unattached.length;
for (const f of controllerFiles) {
  const src = code(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const dumb = (src.match(/@(?:Get|Post|Put|Patch|Delete|All|Options|Head)\s*\(/g) || []).length;
  const mine = routes.filter((r) => r.file === f).length
    + computedPaths.filter((s) => s.startsWith(f + ':')).length
    + unattached.filter((s) => s.startsWith(f + ':')).length;
  if (dumb !== mine) unreadable.push(`${f}: ${dumb} decorators, ${mine} parsed`);
}

ok('every .ts carrying an @Controller is read, including the one that is not a *.controller.ts file',
  controllerFiles.length >= 88 && controllerFiles.includes('apps/api/src/app.module.ts'),
  `${controllerFiles.length} files with controllers`);
ok('…and every route decorator in them is accounted for, so a shape this parser cannot read fails here '
  + 'instead of vanishing out of the budget',
  unreadable.length === 0 && accounted === rawDecorators,
  unreadable.length ? unreadable.join('; ') : `${accounted} of ${rawDecorators} decorators parsed`);
ok('…and no route decorator sits outside a controller class',
  unattached.length === 0, unattached.join('; ') || 'none');
/* Not an assumption: if a computed path ever appears this goes red WITH the
   file and the expression, and whoever added it decides how it should be
   counted rather than finding out later that it never was. */
ok('…and every decorator path is a literal string, so no route is enumerated by guesswork',
  computedPaths.length === 0,
  computedPaths.length
    ? `${computedPaths.length} computed path(s): ${computedPaths.join('; ')} — decide how each should be counted, `
      + 'and do not let it be dropped'
    : 'all literal');
/* A FLOOR, not a pin. The audit counted 1,732 and this parser agrees exactly, so
   that is the floor: an API only grows, and a count that has FALLEN below it
   means either that routes were deleted (in which case lower the floor
   deliberately and say why) or that this parser has stopped seeing some of them,
   which would shrink the denominator and quietly flatter every number below.
   Pinning it at 1,732 would instead fail this suite every time somebody added a
   route, which is not the thing being guarded and would teach people to edit the
   number without reading it. */
ok('the API still declares at least the number of routes the audit counted, so the budgets below are measured over '
  + 'the whole API rather than over whatever this parser could still see',
  routes.length >= 1732,
  `${routes.length} routes across ${new Set(routes.map((r) => r.file)).size} controller files`
    + (routes.length >= 1732 ? ", the audit's figure being 1732 and this parser's too"
      : " — BELOW the audit's 1732: find out whether routes were deleted or whether the enumeration above has "
        + 'stopped reading some of them'));

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
ok('…and a sensible share of them are writes, so the mutating budget below is counting something',
  routes.filter((r) => MUTATING.has(r.method)).length > 400,
  `${routes.filter((r) => MUTATING.has(r.method)).length} POST/PUT/PATCH/DELETE`);

/* The literal segment names any route declares at each position under each
   prefix. Rule 3 of the matcher needs this: it is how `report` in
   /api/investments/report is known to be a route of its own rather than an id
   somebody happened to type. */
const SIBLING_LITERALS = new Map();
for (const r of routes) {
  const segs = r.path.split('/').filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].startsWith(':') || segs[i] === '*') continue;
    const under = segs.slice(0, i).join('/');
    if (!SIBLING_LITERALS.has(under)) SIBLING_LITERALS.set(under, new Set());
    SIBLING_LITERALS.get(under).add(segs[i]);
  }
}
const ROUTE_ROOTS = new Set(routes.map((r) => r.path.split('/').filter(Boolean)[0]));

// ---------------------------------------------------------------------------
section('2. THE MATCHER, ASSERTED IN BOTH DIRECTIONS BEFORE IT IS TRUSTED');
// ---------------------------------------------------------------------------
/* A path-shaped token anywhere in the code of a db/ file, normalised. Tokens are
 * scanned out of the source TEXT rather than out of parsed string literals on
 * purpose: a `${...}` inside a template literal, a path built by `+`, a path
 * inside a regular expression and a path in an options object all read the same
 * way, and there is no string-boundary lexer to be wrong about. The filter that
 * keeps this from picking up arithmetic is the first segment: it has to be a root
 * some route actually declares (api, health, ready, metrics, metrics.json,
 * environment). */
const VARIABLE = '\u0000';   // a test segment that stands for a value, not a name
const TOKEN = /\/(?:\$\{[^}\n]{0,160}\}|[A-Za-z0-9_.@*:%-]+)(?:\/(?:\$\{[^}\n]{0,160}\}|[A-Za-z0-9_.@*:%-]+))*\/?/g;

function testPathsIn(src) {
  const out = [];
  /* Origins go first, so `http://localhost:3000/health` is the same path as
     `BASE + '/health'`. Query strings and fragments are not in the token's
     character class, so they end the token by themselves. */
  const text = src.replace(/https?:\/\/[A-Za-z0-9_.:@-]*/g, '');
  for (const m of text.matchAll(TOKEN)) {
    let t = m[0];
    /* A TRAILING SLASH IS A VALUE, NOT A PATH. `'/api/sr/workflow/' + id` names
       /api/sr/workflow/<something>, so it is credited to the :id route and NOT
       to the bare three-segment register path, which it never asks for. */
    const openEnded = t.endsWith('/');
    if (openEnded) t = t.slice(0, -1);
    const segs = t.split('/').filter((x) => x !== '');
    if (!segs.length || !ROUTE_ROOTS.has(segs[0])) continue;
    const norm = segs.map((s) => (/\$\{|^\d+$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(s) ? VARIABLE : s));
    if (openEnded) norm.push(VARIABLE);
    out.push(norm);
  }
  return out;
}

/** Does a test path address a route path? The three strict rules, in order. */
function addresses(routeSegs, testSegs) {
  if (routeSegs.length !== testSegs.length) return false;          // rule 1
  for (let i = 0; i < routeSegs.length; i++) {
    const r = routeSegs[i], t = testSegs[i];
    const isParam = r.startsWith(':') || r === '*';
    if (t === VARIABLE) { if (!isParam) return false; continue; }   // rule 2
    if (isParam) {
      const sibs = SIBLING_LITERALS.get(routeSegs.slice(0, i).join('/'));
      if (sibs && sibs.has(t)) return false;                        // rule 3
      continue;
    }
    if (r !== t) return false;
  }
  return true;
}

/* The cases. The `test` side is a SOURCE SNIPPET, run through the real
   extractor, so normalisation (origins, query strings, trailing slashes,
   template holes) is exercised rather than restated. Three of the `false` cases
   are the real false passes a looser matcher produced in this repo, named with
   the file that produced them. */
const MATCHER_CASES = [
  // --- must match
  ['/api/fees/fees', "await G('/api/fees/fees')", true, 'the plain case'],
  ['/api/fees/fees/:id/amount', 'await P(`/api/fees/fees/${feeId}/amount`, {})', true,
    'a ${} hole in a :param position is what most of this repo looks like'],
  ['/api/rates/assessments/:id', "await G('/api/rates/assessments/1')", true, 'a bare number is a value'],
  ['/api/properties/:id', "await G(`/api/properties/${p.id}?include=owners`)", true, 'the query string is not part of the path'],
  ['/health', "await fetch(BASE + '/health')", true, 'the route with no /api prefix, reached by concatenation'],
  ['/api/sr/workflow/:id', "await P('/api/sr/workflow/' + wfId, {})", true, 'a trailing slash is a value'],
  ['/api/sr/requests/:id', "await G('/api/sr/requests/SR-000123')", true,
    'a literal that is NOT a sibling route name is an identifier, and does address the :id route'],
  // --- must NOT match
  ['/api/rates/years/:id', "await G('/api/rates/years')", false,
    'rule 1: a shorter path is not a prefix match. Loosen this and most of the API becomes "covered"'],
  ['/api/sr/workflow', "await P('/api/sr/workflow/' + wfId, {})", false,
    'the other half of the trailing slash: the bare register path was never asked for'],
  ['/api/disposal/classes/describe', 'await P(`/api/disposal/classes/${CBLOCK.id}`, {})', false,
    'rule 2, and a REAL false pass: db/disposalintegrationtest.js named an id, not the word describe'],
  ['/api/certificates/property/:pid', 'await G(`/api/certificates/${cert.id}/content`)', false,
    'rule 2 again: a value cannot stand in for the literal word "property"'],
  ['/api/investments/:id', "await G('/api/investments/report')", false,
    'rule 3, and a REAL false pass: `report` is its own route, so :id must not swallow it'],
  ['/api/range/devices/:id', "await P('/api/range/devices/heartbeat', {})", false,
    'rule 3: db/rangetest.js posts a heartbeat and has never deleted a device'],
  ['/api/finance/journals/:id', "await P('/api/finance/journals/batch', {})", false,
    'rule 3: a batch post is not a read of one journal'],
  ['/api/ap/bills/count', 'await G(`/api/ap/bills/${billId}`)', false,
    'rule 2 on the /count family: register-cap counts are real routes and nothing names them'],
];
const badCases = [];
for (const [routePath, snippet, want, why] of MATCHER_CASES) {
  const rsegs = routePath.split('/').filter(Boolean);
  const got = testPathsIn(snippet).some((t) => addresses(rsegs, t));
  if (got !== want) badCases.push(`${want ? 'should' : 'should NOT'} match: ${routePath} vs ${snippet} (${why})`);
}
ok('the matcher agrees with every hand-checked case, in both directions, including the three false passes a '
  + 'looser matcher really produced in this repo',
  badCases.length === 0,
  badCases.length ? badCases.join(' | ')
    : `${MATCHER_CASES.length} cases: ${MATCHER_CASES.filter((c) => c[2]).length} must match, `
      + `${MATCHER_CASES.filter((c) => !c[2]).length} must not`);
ok('…and the extractor really does pull a path out of each of those snippets, so the "must not match" half '
  + 'cannot be passing because nothing was extracted at all',
  MATCHER_CASES.every(([, snippet]) => testPathsIn(snippet).length > 0),
  MATCHER_CASES.filter(([, s]) => !testPathsIn(s).length).map(([, s]) => s).join('; ') || 'all 15 snippets yield a path');

// ---------------------------------------------------------------------------
section('3. EVERY PATH ANY FILE IN db/ NAMES');
// ---------------------------------------------------------------------------
/* EVERY .js under db/, not only the *test*.js ones. That is deliberate and it
   costs nothing: every URL-shaped string in db/ today lives in a *test*.js file,
   so restricting the scan changes neither count, and scanning the lot means a
   path named by a helper, a seed generator or a fixture is still a path this API
   is known to be asked for. It does mean a THROWAWAY left in db/ can contribute:
   db/_probe_tmp.js was sitting here when the budget was set, and was checked —
   it addresses nothing that a real suite does not also address, so deleting it
   moves neither number. If a leftover ever does contribute, deleting it makes the
   count RISE and section 4 names the routes, which is the right way round: you
   find out from a named route rather than from a number. */
const suiteFiles = walk(__dirname, /\.js$/);
const testPaths = new Map();      // normalised path -> files that name it
const stripFailed = [];
for (const f of suiteFiles) {
  if (path.resolve(f) === path.resolve(__filename)) continue;   // this file quotes paths in prose and cases
  let src;
  try { src = code(fs.readFileSync(f, 'utf8')); } catch (e) { stripFailed.push(`${rel(f)}: ${e.message}`); continue; }
  for (const segs of testPathsIn(src)) {
    const key = segs.join('/');
    if (!testPaths.has(key)) testPaths.set(key, new Set());
    testPaths.get(key).add(rel(f));
  }
}
ok('the comment stripper reads every suite file, so none of them is silently contributing nothing',
  stripFailed.length === 0, stripFailed.join('; ') || `${suiteFiles.length} files in db/`);
ok('…and they name a plausible number of distinct API paths, so a broken extractor cannot pass this suite by '
  + 'finding nothing and calling everything uncovered',
  testPaths.size > 1000, `${testPaths.size} distinct paths named`);

/* An extractor that broke would take the whole budget with it, so a handful of
   paths that are certainly named are asserted BY NAME, with the file. If one of
   these goes red, the extractor is broken and nothing else in this file means
   anything — fix it before touching a budget. */
const ANCHORS = [
  ['/api/properties', 'db/selftest.js'],
  ['/api/rates/assessments', 'db/ratestest.js'],
  ['/api/sr/requests', 'db/srtest.js'],
  ['/api/portal/service-requests', 'db/portaltest.js'],
  ['/health', 'db/authtest.js'],
];
const lostAnchors = ANCHORS.filter(([p, f]) => !(testPaths.get(p.replace(/^\//, '')) || new Set()).has(f));
ok('…and the paths that are certainly named are still found, in the files that name them',
  lostAnchors.length === 0,
  lostAnchors.length ? lostAnchors.map(([p, f]) => `${p} not found in ${f}`).join('; ')
    : ANCHORS.map(([p]) => p).join(', '));

const byLength = new Map();
for (const [key, files] of testPaths) {
  const segs = key.split('/');
  if (!byLength.has(segs.length)) byLength.set(segs.length, []);
  byLength.get(segs.length).push({ segs, files, key });
}
function addressedBy(routePath) {
  const rsegs = routePath.split('/').filter(Boolean);
  for (const cand of byLength.get(rsegs.length) || []) if (addresses(rsegs, cand.segs)) return cand;
  return null;
}

const uncovered = [];
for (const r of routes) if (!addressedBy(r.path)) uncovered.push(r);
const uncoveredKeys = uncovered.map((r) => `${r.method} ${r.path}`).sort();
const mutatingKeys = uncoveredKeys.filter((k) => MUTATING.has(k.split(' ')[0]));

// ---------------------------------------------------------------------------
section('4. THE COMMITTED LIST SAYS WHICH ROUTE MOVED, AND WHICH WAY');
// ---------------------------------------------------------------------------
/* This is the section that makes the ratchet usable. A budget on its own answers
 * "264 > 263" and leaves the reader to re-derive the difference by hand, which
 * is how a ratchet turns into a number people raise. The committed list turns
 * the same event into a named route. */
const listed = fs.existsSync(LIST_FILE)
  ? fs.readFileSync(LIST_FILE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  : null;
/* THE FILE HAS TO EXIST. It no longer has to have anything in it: as of
 * 2026-10-24 every route this product registers is named by something in db/,
 * so the list is EMPTY and that is the state to hold. What is still required is
 * the file itself, because without it this suite cannot say which route moved
 * and the budget below goes back to being a number people raise. */
ok(`the committed list of uncovered routes exists at ${rel(LIST_FILE)}`,
  listed !== null,
  listed === null ? 'missing — this suite cannot say what changed without it' : `${listed.length} routes listed`);

let newlyUncovered = [], nowCovered = [];
if (listed) {
  const listedSet = new Set(listed);
  const nowSet = new Set(uncoveredKeys);
  newlyUncovered = uncoveredKeys.filter((k) => !listedSet.has(k));
  nowCovered = listed.filter((k) => !nowSet.has(k));
  const sortedCopy = [...listed].sort();
  ok('…and it is sorted and free of duplicates, so a diff against it is readable',
    listedSet.size === listed.length && listed.every((l, i) => l === sortedCopy[i]),
    listedSet.size === listed.length ? '' : 'duplicate lines in the list');

  const newMut = newlyUncovered.filter((k) => MUTATING.has(k.split(' ')[0]));
  ok('NO ROUTE HAS BECOME UNCOVERED since the list was last refreshed',
    newlyUncovered.length === 0,
    newlyUncovered.length
      ? `${newlyUncovered.length} route(s) nothing in db/ names any more`
        + (newMut.length ? `, ${newMut.length} of them WRITES` : '')
        + ':\n       ' + newlyUncovered.map((k) => (MUTATING.has(k.split(' ')[0]) ? '(write) ' : '        ') + k).join('\n       ')
        + '\n     Write something in db/ that addresses each one. If you genuinely cannot yet, add the line(s) to '
        + `${rel(LIST_FILE)} — and do NOT raise either budget in ${path.basename(__filename)}.`
      : `${uncoveredKeys.length} uncovered routes, all of them already on the list`);

  ok('…and every route on the list is still uncovered, so a route you have covered is not still counted against you',
    nowCovered.length === 0,
    nowCovered.length
      ? `THIS IS GOOD NEWS AND IT IS STILL A FAILURE, on purpose. ${nowCovered.length} route(s) on the list are now `
        + `addressed by something in db/:\n       ${nowCovered.join('\n       ')}\n`
        + `     Delete those ${nowCovered.length} line(s) from ${rel(LIST_FILE)}, then lower UNCOVERED_BUDGET to `
        + `${uncoveredKeys.length}`
        + (nowCovered.some((k) => MUTATING.has(k.split(' ')[0]))
          ? ` and UNCOVERED_MUTATING_BUDGET to ${mutatingKeys.length}` : '')
        + '. A ratchet that is not lowered when the work lands stops measuring anything.'
      : '');
}

// ---------------------------------------------------------------------------
section('5. THE TWO BUDGETS');
// ---------------------------------------------------------------------------
/* Asserted with `===` rather than `<=`, and the two directions get different
 * messages. Over budget is a regression. UNDER budget is somebody's good work
 * that nobody has banked, and if it passed silently the budget would keep
 * describing a debt that has already been paid — which is the state every stale
 * ratchet is in. */
ok('the number of routes nothing in db/ names has not grown',
  uncoveredKeys.length === UNCOVERED_BUDGET,
  uncoveredKeys.length > UNCOVERED_BUDGET
    ? `${uncoveredKeys.length} uncovered, budget ${UNCOVERED_BUDGET}. `
      /* Which of the two things went wrong decides where the reader should look,
         and guessing wrong costs them the morning this file exists to save. If
         the list named routes, the API moved. If it did not, the list and the
         count agree and it is the BUDGET that is below the truth — which happens
         when somebody lowers it without refreshing the list, and is not a
         regression in the product at all. */
      + (newlyUncovered.length
        ? `The ${newlyUncovered.length} route(s) that moved are named in section 4 above. `
          + 'Address them, or list them — do NOT raise UNCOVERED_BUDGET.'
        : `Nothing has become uncovered: ${rel(LIST_FILE)} matches the ${uncoveredKeys.length} routes found, so no `
          + `route moved and the budget itself is below the true count. Either set UNCOVERED_BUDGET back to `
          + `${uncoveredKeys.length}, or cover ${uncoveredKeys.length - UNCOVERED_BUDGET} more route(s) to earn the `
          + 'lower one.')
    : uncoveredKeys.length < UNCOVERED_BUDGET
      ? `${uncoveredKeys.length} uncovered, budget ${UNCOVERED_BUDGET}: ${UNCOVERED_BUDGET - uncoveredKeys.length} `
        + `fewer than when the budget was set. Lower UNCOVERED_BUDGET to ${uncoveredKeys.length} and refresh `
        + `${rel(LIST_FILE)}.`
      : `${uncoveredKeys.length} of a budget of ${UNCOVERED_BUDGET}, out of ${routes.length} routes `
        + `(${(100 * (routes.length - uncoveredKeys.length) / routes.length).toFixed(1)}% named by something)`);

ok('…and the number of WRITES nothing in db/ names has not grown, which is the more important of the two',
  mutatingKeys.length === UNCOVERED_MUTATING_BUDGET,
  mutatingKeys.length > UNCOVERED_MUTATING_BUDGET
    /* The writes that are NEW — the ones not already on the committed list — are
       what this names, because that is the sentence somebody has to act on. A
       breach with no new write in it means the budget was lowered below the
       truth rather than that a write regressed, and it says so instead. */
    ? `${mutatingKeys.length} uncovered POST/PUT/PATCH/DELETE routes, budget ${UNCOVERED_MUTATING_BUDGET}. `
      + (newlyUncovered.filter((k) => MUTATING.has(k.split(' ')[0])).length
        ? 'These writes are addressed by nothing in db/ and are not on the list:\n       '
          + newlyUncovered.filter((k) => MUTATING.has(k.split(' ')[0])).join('\n       ')
          + '\n     An untested write moves a council\'s money, a resident\'s record or somebody\'s employment, and '
          + 'nothing anywhere would notice if it broke. Test it. Do NOT raise UNCOVERED_MUTATING_BUDGET.'
        : `No write has become uncovered — ${rel(LIST_FILE)} matches what was found, so the budget itself is below `
          + `the true count. Either set UNCOVERED_MUTATING_BUDGET back to ${mutatingKeys.length}, or cover `
          + `${mutatingKeys.length - UNCOVERED_MUTATING_BUDGET} more write(s) to earn the lower one.`)
    : mutatingKeys.length < UNCOVERED_MUTATING_BUDGET
      ? `${mutatingKeys.length} uncovered writes, budget ${UNCOVERED_MUTATING_BUDGET}: `
        + `${UNCOVERED_MUTATING_BUDGET - mutatingKeys.length} fewer. Lower UNCOVERED_MUTATING_BUDGET to `
        + `${mutatingKeys.length} and refresh ${rel(LIST_FILE)}.`
      : `${mutatingKeys.length} of a budget of ${UNCOVERED_MUTATING_BUDGET}, out of `
        + `${routes.filter((r) => MUTATING.has(r.method)).length} writes`);

/* A budget is only a ratchet if it is the true number. Both of the checks above
   are `===`, so this last one just states the arithmetic out loud for whoever is
   reading the log rather than the file. */
console.log(`\n  ${uncoveredKeys.length} of ${routes.length} routes are named by nothing in db/`
  + ` (${mutatingKeys.length} of them writes).`
  + ' "Named" is not "tested" — see the header of this file before quoting either number.');

/* Refresh the committed list with:
 *     node -e "require('./db/routecoveragetest.js')"   — no; it exits.
 * Easier: run this suite, read the named routes out of section 4, and edit
 * db/routecoverage-uncovered.txt by hand. It is deliberately a hand-edited file:
 * a list a tool rewrites for you is a list nobody reads, and the point of it is
 * that somebody looks at the route that moved. */
if (process.env.ROUTE_COVERAGE_PRINT_LIST) {
  console.log('\n--- current uncovered routes (ROUTE_COVERAGE_PRINT_LIST) ---');
  for (const k of uncoveredKeys) console.log(k);
}

console.log(`\n  ROUTE COVERAGE RESULT:  ${pass} passed,  ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('  ✅  No new HTTP route arrived with nothing pointing at it.');
