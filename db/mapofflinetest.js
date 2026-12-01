/* =============================================================================
 * LGERP self-test — A MAP THAT CANNOT LOAD SAYS SO.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * LGERP installs offline. Setup.bat needs no internet, the dependency trees are
 * vendored, and GO-LIVE.md says so in as many words. The MAP is the documented
 * exception: OpenStreetMap tiles and the Leaflet library both come off the
 * network, and that is a deliberate trade-off — a council with no internet gets
 * no map, and never could.
 *
 * That is not the defect this suite is about.
 *
 * The defect was found by opening the asset drawer in a browser on a machine
 * whose proxy does not allow unpkg.com. Under the words
 *
 *      Location (-30.5122, 151.6655)
 *
 * sat a bordered white rectangle 200 pixels high, containing nothing, for ever.
 * No message, no spinner that stopped, nothing in the interface to look at. The
 * three places that draw a map each injected their own <script> tag with an
 * `onload` handler and NO `onerror`:
 *
 *      s.onload = () => resolve(window.L);
 *      document.head.appendChild(s);
 *
 * so when the request failed, the promise those screens awaited never settled
 * and the render that would have drawn the map never ran. Worse than a crash:
 * an empty box reads as data that has not arrived yet, so the officer waits,
 * then reports "the maps are broken", and nobody thinks to look at the proxy.
 * The venues map is the sharpest case — its empty box sits directly under
 * "Venues and fields plotted from their map coordinates", which turns a network
 * problem into a data problem somebody will go and try to fix in the wrong
 * place.
 *
 * The Google branch of the same component had always done this correctly: an
 * `onerror`, a rejection carrying a sentence an administrator can act on, and a
 * caller that renders it. The free branch simply had never been given the same
 * treatment, and the two copies in Waste and Venues had been written by hand
 * from the broken one.
 *
 * =================== WHAT IS ASSERTED, AND WHAT IT PREVENTS ==================
 *
 *  1. ONE LOADER, EXPORTED. The Leaflet loader lives in MapView.tsx and is
 *     exported. Three hand-written copies is how two of them came to lack an
 *     error path while the third had one.
 *
 *  2. NOBODY ELSE INJECTS LEAFLET. No file outside MapView.tsx builds its own
 *     <script src=…leaflet…>. This is the assertion that stops the regression
 *     from being re-introduced by the next screen that wants a map: copying the
 *     pattern is now impossible, because the pattern is an import.
 *
 *  3. EVERY SCRIPT INJECTION IN THE STAFF APP HAS AN ERROR PATH. Any file that
 *     creates a <script> and sets `onload` must also set `onerror`. Stated
 *     generally on purpose — this is a shape of bug, not one library's bug, and
 *     the next thing loaded from a CDN would fail exactly the same way.
 *
 *  4. THE LOADER IS BOUNDED. A proxy that blackholes a request rather than
 *     resetting it fires neither `onload` nor `onerror`, and a loader with a
 *     perfect `onerror` and no timeout hangs for ever just the same. So the
 *     timeout is asserted, not merely the error handler.
 *
 *  5. THE FAILURE IS CACHED. Rejecting without remembering means a screen that
 *     re-renders queues another wait and another <script> tag every time.
 *
 *  6. THE FAILURE IS ON THE SCREEN. Each of the three map components renders
 *     the shared message when the load fails. An error that only reaches the
 *     console is the same defect wearing a coat: nobody opens the console.
 *
 *  7. THE MESSAGE IS ACTIONABLE. It names what is unreachable and says the rest
 *     of the screen is unaffected — the two facts that turn a support call into
 *     a firewall rule.
 *
 * No database and no server: this is source analysis, so it runs in a second and
 * fails at test time rather than in a council's support queue.
 *
 * Run with:  node mapofflinetest.js
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB_SRC = path.join(ROOT, 'apps/web/src');
const MAPVIEW = path.join(WEB_SRC, 'MapView.tsx');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }

/* ---------------------------------------------------------------------------
 * EVERY BYTE THIS SUITE MEASURES IS CODE, NOT PROSE.
 *
 * This whole file is a source-reading suite: it never starts the API. So every
 * one of its assertions has the property that makes a source check worth
 * nothing if it is read raw — the rule can be satisfied by a sentence
 * describing the rule. MapView.tsx explains at length WHY the loader sets an
 * onerror, rejects, bounds itself with a timeout and remembers that it failed;
 * read raw, `/\.onerror\s*=/` finds that explanation and passes over a loader
 * that has none. And it cuts the other way too: the negative check in section 3
 * is "no injection has an onload without an onerror", counted per file, so a
 * comment that mentions either one moves a count that decides a pass.
 *
 * The stripper is the ONE shared lexer, db/stripcomments.js, not a private pair
 * of regular expressions. A regular expression cannot strip comments because it
 * does not know what a string literal is, and the pair that this file would
 * otherwise have grown is the pair that hid 92 lines of the staff app from
 * every source check in the gate. `read` strips at the point of reading so
 * there is no raw path left in the file to use by accident.
 * ------------------------------------------------------------------------ */
const { code, selfTestProblems } = require('./stripcomments.js');
const read = (f) => (fs.existsSync(f) ? code(fs.readFileSync(f, 'utf8')) : '');

/** Every .ts/.tsx under apps/web/src, so a new screen is covered the day it lands. */
function webFiles(dir = WEB_SRC, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') webFiles(p, out); }
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

console.log('LGERP self-test — a map that cannot load says so\n');

/* The stripper is reported as a check of this suite's own, because every number
   below is measured through it: if it is fooled, none of them mean anything. */
{
  const problems = selfTestProblems();
  ok('the shared comment stripper is not fooled by a comment marker inside a string, a template literal or a regular expression',
    problems.length === 0, problems.join('; ') || 'all synthetic cases pass through both variants');
}

const mapView = read(MAPVIEW);
ok('MapView.tsx exists and is readable', mapView.length > 500, `${mapView.length} bytes`);

// ---------------------------------------------------------------------------
section('1. ONE LOADER, EXPORTED');
// ---------------------------------------------------------------------------
ok('MapView exports ensureLeaflet', /export\s+(async\s+)?function\s+ensureLeaflet\b/.test(mapView));
ok('MapView exports the message the screens show', /export\s+const\s+LEAFLET_UNREACHABLE\b/.test(mapView));

// ---------------------------------------------------------------------------
section('2. NOBODY ELSE INJECTS LEAFLET');
// ---------------------------------------------------------------------------
const all = webFiles();
/* A WALK THAT FOUND NOTHING PASSES EVERY CHECK BELOW AND LOOKS EXACTLY LIKE A
   CLEAN STAFF APP. Both of the scans in this section, and the whole of section
   3, are "this list is empty" — so if apps/web/src moved, or the extension
   filter stopped matching, every one of them would go green having read no
   product source at all. The floor is on the walk rather than on what the walk
   finds: the staff app is 167 flat .ts/.tsx files today, and 100 is a number
   that can only be crossed by the walk itself breaking. */
ok('the staff-app walk actually read apps/web/src',
  all.length >= 100, `${all.length} .ts/.tsx file(s) found`);
const injectors = all.filter((f) => f !== MAPVIEW && /createElement\('script'\)/.test(read(f)) && /leaflet/i.test(read(f)));
ok('no file outside MapView.tsx builds its own Leaflet <script> tag',
  injectors.length === 0,
  injectors.length ? injectors.map(rel).join(', ') : `${all.length} files checked`);

const consumers = all.filter((f) => f !== MAPVIEW && /ensureLeaflet\s*\(/.test(read(f)));
ok('the screens that draw their own Leaflet map use the shared loader',
  consumers.length >= 2, consumers.map(rel).join(', ') || 'none found');

// ---------------------------------------------------------------------------
section('3. EVERY SCRIPT INJECTION IN THE STAFF APP HAS AN ERROR PATH');
// ---------------------------------------------------------------------------
/* Generic on purpose. `onload` without `onerror` on an injected <script> is the
 * shape of the bug, and the next library loaded from a CDN fails identically. */
const noErrorPath = [];
for (const f of all) {
  const src = read(f);
  if (!/createElement\('script'\)/.test(src)) continue;
  // Count per file rather than per tag: a file with two injections and one
  // onerror is still a file with a silent one.
  const onloads = (src.match(/\.onload\s*=/g) || []).length;
  const onerrors = (src.match(/\.onerror\s*=/g) || []).length;
  if (onloads > onerrors) noErrorPath.push(`${rel(f)} (${onloads} onload, ${onerrors} onerror)`);
}
ok('no injected <script> in the staff app has an onload without an onerror',
  noErrorPath.length === 0, noErrorPath.join('; ') || 'checked every script injection');

// ---------------------------------------------------------------------------
section('4. THE LOADER IS BOUNDED, AND 5. REMEMBERS THAT IT FAILED');
// ---------------------------------------------------------------------------
const loader = (mapView.match(/export function ensureLeaflet[\s\S]*?\n}/) || [''])[0];
ok('the Leaflet loader sets an onerror', /\.onerror\s*=/.test(loader));
ok('…and rejects rather than resolving with nothing', /reject\(/.test(loader));
ok('…and is bounded by a timeout, for a proxy that answers neither way',
  /setTimeout\(/.test(loader) && /LEAFLET_LOAD_TIMEOUT_MS/.test(mapView));
ok('…and clears that timeout when the library does arrive', /clearTimeout\(/.test(loader));
ok('…and treats a 200 that is not the library as a failure (captive portals)',
  /if\s*\(window\.L\)\s*resolve/.test(loader) || /window\.L\s*\?\s*resolve/.test(loader));
ok('the failure is remembered, so a re-render does not queue another wait',
  /leafletFailed\s*=\s*true/.test(mapView) && /if\s*\(leafletFailed\)\s*return Promise\.reject/.test(mapView));

// ---------------------------------------------------------------------------
section('6. THE FAILURE IS ON THE SCREEN, NOT IN THE CONSOLE');
// ---------------------------------------------------------------------------
/* The three components that render a Leaflet map. Named individually rather than
 * discovered, because "no component renders a map" would otherwise pass this
 * suite silently — which is the failure mode a discovery-based check has. */
const MAP_SCREENS = [
  ['MapView.tsx', 'the property / asset / service-request location map'],
  ['WasteWorkspace.tsx', 'the waste collection run plan'],
  ['VenueWorkspace.tsx', 'the venues and fields map'],
];
for (const entry of MAP_SCREENS) {
  const [file, what] = entry;
  const src = read(path.join(WEB_SRC, file));
  ok(`${what} tells the user when the map could not load (${file})`,
    /mapFailed/.test(src) && /LEAFLET_UNREACHABLE/.test(src),
    src ? '' : 'FILE NOT FOUND');
  ok(`…and it is rendered, not just held in state (${file})`,
    /\{\s*mapFailed\s*&&/.test(src));
  ok(`…and the empty box can no longer be what the officer is left looking at (${file})`,
    /position:\s*'absolute',\s*inset:\s*0/.test(src) || (() => {
      // Since styling S5 the overlay may be a class: the failure box's classes
      // must give it position: absolute and inset: 0.
      const m = src.match(/\{\s*mapFailed\s*&&\s*\(?\s*<div className="([^"]+)"/); if (!m) return false;
      const dirs = [path.join(WEB_SRC, 'styles'), path.join(WEB_SRC, 'styles/screens')];
      const css = dirs.flatMap((d) => fs.readdirSync(d).filter((n) => n.endsWith('.css')).map((n) => fs.readFileSync(path.join(d, n), 'utf8'))).join('\n');
      const body = m[1].split(/\s+/).map((c) => (css.match(new RegExp(`\\.${c}\\s*\\{([^}]*)\\}`)) || [])[1] || '').join(';');
      return /position:\s*absolute/.test(body) && /inset:\s*0/.test(body);
    })());
}

// ---------------------------------------------------------------------------
section('7. THE MESSAGE IS ACTIONABLE');
// ---------------------------------------------------------------------------
const msg = (mapView.match(/export const LEAFLET_UNREACHABLE\s*=\s*([\s\S]*?);\n/) || ['', ''])[1];
ok('the message names the host a firewall has to allow (the tiles; the library ships inside the app since build 26)', /tile\.openstreetmap\.org/.test(msg) && !/unpkg/.test(msg), msg.slice(0, 120));
ok('…and the tile host, which is the other thing a proxy blocks', /tile\.openstreetmap\.org/.test(msg));
ok('…and says the rest of the screen still works, so nobody reports the whole page as broken',
  /unaffected/i.test(msg));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('  ✅  A map that cannot load says so.');
