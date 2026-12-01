/* =============================================================================
 * LGERP self-test, A RESIDENT CANNOT REACH THE STAFF INTERFACE.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * The rule is absolute and it is the owner's: a resident must never be able to
 * access the staff interface. Not the staff web app, not a staff API route, not
 * a staff screen, not a staff token, not staff data.
 *
 * The API side of that was already strong and stays where it is:
 * db/securitytest.js reads the route manifest the server publishes at startup
 * and drives EVERY route with a resident token and with no token, requiring
 * 401/403/429 unless the route is on a reasoned OPEN_BY_DESIGN list. That
 * assertion is what fails if somebody adds a staff route with no guard.
 *
 * It had a blind spot, and the blind spot was not the server. It was the CLIENT.
 * Every assertion in the suite was an HTTP request to the API, so nothing looked
 * at what the resident app itself contains — and what it contained was a staff
 * login:
 *
 *   apps/mobile/src/api/staff.ts          POST /api/auth/login  ->  a full
 *                                         platform.app_session bearer token
 *   apps/mobile/src/screens/StaffSignInScreen.tsx
 *   apps/mobile/src/screens/FieldDesignerScreen.tsx
 *   AccountScreen                         a "Council staff" link, shown to
 *                                         EVERY signed-in resident, gated by
 *                                         nothing whatever
 *
 * and it persisted the staff token it obtained in this app's own localStorage
 * under `lgerp.staff.token`, where resident sign-out did not clear it. So on a
 * shared counter tablet or a library terminal, the next resident to sign in saw
 * the officer's name, was offered "Design this screen", and could read a live
 * staff bearer token out of browser storage and use it against the whole staff
 * API for the remaining twelve hours of its life. The UI hid the designer behind
 * a permission; the TOKEN was not scoped to anything.
 *
 * The API refused nothing here, because nothing about it was an API defect. A
 * resident holding a genuine staff token is a resident the API is right to
 * serve. The defect was that the resident app could get one.
 *
 * All four files are gone and the field designer stays in the staff web app,
 * where a staff tool belongs. This suite is what stops any of it coming back.
 *
 * ======================== WHY IT READS THE BUNDLE ============================
 *
 * It asserts against apps/mobile/dist, the PREBUILT PWA that is actually
 * delivered and actually served by Start-Resident-App.bat, and not only against
 * apps/mobile/src. Those two have disagreed in this project before: a delivered
 * zip once carried a 543-line install script while the tree it was supposedly
 * built from had 733, both wearing the same build stamp. A source-only check
 * would pass on a tree whose shipped bundle still had the staff login compiled
 * into it, which is the exact failure this suite exists to make impossible.
 *
 * Both are checked. The source check names the file to fix; the bundle check is
 * the one that is true of what the council runs.
 * ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'apps', 'mobile', 'src');
const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');

let pass = 0; let fail = 0; const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  ✓  ${name}${detail ? `   ${detail}` : ''}`); }
  else { fail += 1; fails.push(name); console.log(`  ✗  ${name}${detail ? `   ${detail}` : ''}`); }
}
function section(t) { console.log(`\n${t}`); }
const rel = (p) => path.relative(ROOT, p);

function walk(dir, test) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, test));
    else if (test(e.name)) out.push(p);
  }
  return out;
}

console.log('LGERP resident-boundary self-test — what the resident app can even ask for');

/* ---------------------------------------------------------------------------
 * 1. THE SOURCE HOLDS NO STAFF DOOR
 * ------------------------------------------------------------------------- */
section('1. The resident app’s source holds no staff door');

const srcFiles = walk(SRC, (n) => /\.(ts|tsx)$/.test(n));
ok('The resident app’s source was found, so the checks below are reading something',
  srcFiles.length > 40, `${srcFiles.length} source file(s)`);

/* The four files that were the staff door. Named individually rather than by a
   pattern, because a pattern would go quiet the moment somebody chose a
   different name for the same thing, and the point of naming them is that a
   reader of a failure knows what came back. */
for (const gone of [
  ['apps/mobile/src/api/staff.ts', 'a staff-authenticated API client'],
  ['apps/mobile/src/screens/StaffSignInScreen.tsx', 'a staff sign-in form'],
  ['apps/mobile/src/screens/FieldDesignerScreen.tsx', 'the in-app metadata designer'],
]) {
  ok(`${gone[0]} does not exist — ${gone[1]} has no place in a resident app`,
    !fs.existsSync(path.join(ROOT, gone[0])), fs.existsSync(path.join(ROOT, gone[0])) ? 'IT IS BACK' : 'gone');
}

/* THE GENERAL RULE, not just the four names. Any call the resident app makes
   must be to /api/portal/ (or to the two unauthenticated app-config reads the
   app legitimately needs before anybody signs in). A literal naming any other
   /api/ path is the app preparing to talk to the staff surface, whatever it is
   called and whoever wrote it. */
const ALLOWED_NON_PORTAL = [
  '/api/app/',          // council branding + module switches, pre-sign-in, public by design
  '/api/public/',       // the published public record (meetings, notices)
  '/api/community/rsvp/', // an emailed RSVP token, which is not a session
  /* The password POLICY, and only that one path, spelled in full rather than as
     `/api/auth/` - which would re-admit the staff login this suite exists to keep
     out. The registration screen needs the council's password rules before
     anybody has an account to authenticate with; it is on securitytest's
     OPEN_BY_DESIGN list with that reason, and it returns rules, not anything
     about a person. */
  '/api/auth/password-check',
  /* The council's colour, name and logo: GET only, public by design and on
     securitytest's OPEN_BY_DESIGN list. The app confirms its colour with it after
     start (startup/brandSync.web.ts), because the copy its static server injects
     can be stale. Writing the brand is /api/config/council-brand, a staff route,
     and is not under this path. */
  '/api/brand',
];
const offenders = [];
for (const f of srcFiles) {
  const text = fs.readFileSync(f, 'utf8');
  for (const m of text.matchAll(/['"`](\/api\/[a-z][A-Za-z0-9_\-/${}.:]*)/g)) {
    const p = m[1];
    if (p.startsWith('/api/portal/')) continue;
    if (ALLOWED_NON_PORTAL.some((a) => p.startsWith(a))) continue;
    offenders.push(`${rel(f)}: ${p}`);
  }
}
ok('Every API path named anywhere in the resident app’s source is a resident path, so the app cannot '
  + 'ask the staff surface for anything even if a screen tried',
  offenders.length === 0,
  offenders.length ? `NOT A RESIDENT PATH: ${offenders.slice(0, 8).join(' | ')}${offenders.length > 8 ? ` (+${offenders.length - 8} more)` : ''}` : 'portal paths only');

/* ---------------------------------------------------------------------------
 * 2. ONE CREDENTIAL, AND SIGNING OUT CLEARS IT
 * ------------------------------------------------------------------------- */
section('2. The resident app holds one credential, and signing out clears it');

const authCtxPath = path.join(SRC, 'auth', 'AuthContext.tsx');
const authCtx = fs.existsSync(authCtxPath) ? fs.readFileSync(authCtxPath, 'utf8') : '';
ok('The resident app’s auth context was found', authCtx.length > 500, `${authCtx.length} bytes`);

/* Every persisted key the app can write, read off its own constants. A second
   credential key is how the staff token came to outlive resident sign-out. */
const keyConsts = [...authCtx.matchAll(/const\s+([A-Z0-9_]*KEY)\s*=\s*['"]([^'"]+)['"]/g)]
  .map((m) => ({ name: m[1], value: m[2] }));
ok('The auth context declares exactly ONE persisted credential key, so there is no second identity for '
  + 'a sign-out to forget about',
  keyConsts.length === 1,
  keyConsts.length ? keyConsts.map((k) => `${k.name}=${k.value}`).join(', ') : 'none found');
ok('…and it is the resident’s own portal token',
  keyConsts.length === 1 && /portal/i.test(keyConsts[0].value) && !/staff/i.test(keyConsts[0].value),
  keyConsts.map((k) => k.value).join(', ') || 'none');

/* And sign-out must actually name it. This is the assertion that would have
   caught the shared-device defect directly: `signOut` cleared TOKEN_KEY and
   never touched STAFF_KEY. */
const signOutBody = (() => {
  const i = authCtx.indexOf('const signOut = useCallback');
  if (i < 0) return '';
  const j = authCtx.indexOf('}, [', i);
  return j < 0 ? authCtx.slice(i) : authCtx.slice(i, j);
})();
ok('Signing out clears every persisted credential key the app can write, by name',
  signOutBody.length > 0 && keyConsts.every((k) => signOutBody.includes(k.name)),
  signOutBody.length
    ? (keyConsts.filter((k) => !signOutBody.includes(k.name)).map((k) => `${k.name} NOT CLEARED`).join(', ') || 'all cleared')
    : 'signOut not found');

/* The other half of the same story: nothing restores a second credential at
   launch either. A token that is re-attached on start-up is a token that
   survives more than a sign-out. */
/* SETS, not mentions. Several screens explain in comments why an <Image> cannot
   send an Authorization header, and a check that greps for the word flags those
   and teaches the next reader to ignore this assertion. This looks for an actual
   assignment of a bearer value. */
const headerSetters = srcFiles.filter((f) => {
  const t = fs.readFileSync(f, 'utf8');
  return /Authorization[^\n]{0,12}[:=][^\n]{0,20}Bearer/.test(t);
}).map(rel);
ok('Exactly ONE file in the resident app attaches a bearer token, and it is the shared resident client, so '
  + 'there is no second client carrying a second identity',
  headerSetters.length === 1 && /api\/client\.ts$/.test(headerSetters[0]),
  headerSetters.length ? headerSetters.join(', ') : 'none found')

/* ---------------------------------------------------------------------------
 * 3. A DEEP LINK CANNOT CHOOSE ITS OWN DESTINATION
 * ------------------------------------------------------------------------- */
section('3. A destination arriving from outside the app is checked against an allow-list');

const navPath = path.join(SRC, 'navigation', 'RootNavigator.tsx');
const nav = fs.existsSync(navPath) ? fs.readFileSync(navPath, 'utf8') : '';
ok('The navigator was found', nav.length > 500, `${nav.length} bytes`);
/* `?lgerpPush=` carries a screen NAME from a notification or a URL. It used to
   accept any name the navigator had registered, which while the staff screens
   were registered meant a crafted URL could put a resident on one. */
ok('The push destination is matched against a named allow-list rather than against "a screen that happens '
  + 'to be registered", so adding a screen never widens what a URL can open',
  /PUSH_DESTINATIONS\s*=\s*new Set\(/.test(nav) && /PUSH_DESTINATIONS\.has\(target\)/.test(nav),
  /PUSH_DESTINATIONS/.test(nav) ? 'allow-list present and consulted' : 'NO ALLOW-LIST');
ok('…and neither staff screen is registered in the resident app any more',
  !/StaffSignIn/.test(nav) && !/FieldDesigner/.test(nav),
  'no staff screen in the navigator');

/* ---------------------------------------------------------------------------
 * 4. THE SHIPPED BUNDLE, WHICH IS WHAT THE COUNCIL ACTUALLY RUNS
 * ------------------------------------------------------------------------- */
section('4. The PREBUILT resident PWA says the same thing as the source');

/* EVERY SHIPPED TEXT FILE, NOT ONLY THE JAVASCRIPT.
 *
 * This read `*.js` and nothing else, and a mutation proved what that misses: a
 * staff API path written into `dist/index.html` passed the whole section. The
 * page is not an innocent wrapper. It is where `serve.cjs` injects the council's
 * configuration at serve time, including the API address, and it is served to
 * every resident before a line of the bundle runs. A staff path reaching it
 * through a bad configuration, a stale build or somebody's hand is the same leak
 * as one in the bundle, arriving by a door nothing was watching.
 *
 * So the artefact is read as an artefact: every text file under dist, by
 * extension, with the binary ones left out because a PNG cannot carry a URL the
 * app will call and reading them would only slow this down. */
const SHIPPED_TEXT = /\.(js|mjs|cjs|html|htm|json|css|map|txt|webmanifest)$/i;
const bundles = walk(DIST, (n) => SHIPPED_TEXT.test(n));
ok('The prebuilt resident PWA is present, so this section is reading the artefact and not the intention',
  bundles.length > 0, `${bundles.length} shipped text file(s) under ${rel(DIST)}`);
ok('…and the page itself is among them, not just the JavaScript it loads — a staff path injected into '
  + 'index.html used to pass this whole section',
  bundles.some((b) => /index\.html$/i.test(b)), bundles.map((b) => path.basename(b)).slice(0, 6).join(', '));

if (bundles.length) {
  const all = bundles.map((b) => fs.readFileSync(b, 'utf8')).join('\n');

  /* The staff login endpoint, by path. This is the single most important
     assertion in the file: it is true of the bytes the council serves. */
  for (const [needle, why] of [
    ['/api/auth/login', 'the staff login'],
    ['/api/auth/me', 'the staff identity and permission list'],
    ['/api/metadata/entities/', 'the staff metadata designer'],
    ['lgerp.staff.token', 'a persisted staff bearer token'],
    ['Staff configuration sign-in', 'the staff sign-in screen'],
    ['Design this screen', 'the in-app staff designer'],
  ]) {
    ok(`The shipped resident PWA contains no trace of ${why}`,
      !all.includes(needle), all.includes(needle) ? `FOUND "${needle}" IN THE DELIVERED BUNDLE` : `no "${needle}"`);
  }

  /* And the general rule again, against the bundle. Bundlers keep string
     literals intact, so a path that survives minification is a path the app can
     still call. */
  const bundleOffenders = new Set();
  for (const m of all.matchAll(/["'`](\/api\/[A-Za-z0-9_\-/.]{2,60})/g)) {
    const p = m[1];
    if (p.startsWith('/api/portal/')) continue;
    if (ALLOWED_NON_PORTAL.some((a) => p.startsWith(a))) continue;
    bundleOffenders.add(p);
  }
  ok('Every API path in the shipped resident PWA is a resident path, in every file it ships',
    bundleOffenders.size === 0,
    bundleOffenders.size ? `NOT RESIDENT PATHS: ${[...bundleOffenders].slice(0, 10).join(' | ')}` : 'portal paths only');
}

/* ---------------------------------------------------------------------------
 * 5. THE RESIDENT PWA'S OWN SERVER SERVES ONLY THE PWA
 * ------------------------------------------------------------------------- */
section('5. The resident PWA’s own server is not a way round to anything');

const servePath = path.join(ROOT, 'apps', 'mobile', 'serve.cjs');
const serve = fs.existsSync(servePath) ? fs.readFileSync(servePath, 'utf8') : '';
ok('The resident PWA’s server was found', serve.length > 500, `${serve.length} bytes`);
ok('It proxies nothing: a resident’s browser cannot reach the API or the staff app THROUGH the PWA server',
  serve.length > 0 && !/createProxy|http-proxy|proxyRequest|\bpipe\(\s*res\s*\)/.test(serve)
    && !/target\s*:\s*['"]http/.test(serve),
  'no proxy, no passthrough');
ok('…and it refuses to serve a path that climbs out of the built app',
  /startsWith\(\s*ROOT\s*\)/.test(serve) || /startsWith\(root\)/i.test(serve),
  'containment check present');

console.log(`\n  RESIDENT BOUNDARY RESULT:  ${pass} passed,  ${fail} failed`);
if (fail) {
  console.log('Failed:\n  ' + fails.join('\n  '));
  console.log('\n  A resident app that can ask the staff surface for anything is the one defect in this product'
    + '\n  that has no acceptable severity. Do not lower an assertion in this file to make it pass.');
  process.exit(1);
}
console.log('  ✅  The resident app can ask for nothing but a resident’s own information.');
