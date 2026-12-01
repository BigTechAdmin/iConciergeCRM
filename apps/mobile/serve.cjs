/* =============================================================================
 * LGERP Resident app server — serves the pre-built resident app (the ./dist
 * folder) using ONLY Node.js. No Expo, no Metro, no npm install, no build step —
 * nothing to install. This is the reliable way to open the resident app on this
 * computer (it is the same app, just served as a ready-made web build).
 *
 *   node serve.cjs                 → serves on http://localhost:8081
 *   set PORT=8090 & node serve.cjs → serves on the given port
 *
 * The resident app talks to the API at http://localhost:3000 — start that first
 * (double-click Start.bat). Keep this window open while you use the app.
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');

const { claimPort } = require('./port-guard.cjs');

// Reclaim the port if a previous run of this app is still holding it — closing
// the console window does not reliably stop what it started. See port-guard.cjs.
const PORT = claimPort(Number(process.env.PORT || 8081), __dirname, 'resident app');
const ROOT = path.join(__dirname, 'dist');
// The PWA assets — manifest, service worker, icons. Deliberately OUTSIDE `dist`:
// `expo export --output-dir dist` deletes and rewrites that folder every run, so
// anything the installable app needs that lived there would be one export away
// from silently vanishing. See pwa/README.md.
const PWA_DIR = path.join(__dirname, 'pwa');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.ico':  'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
  '.map':  'application/json; charset=utf-8',
  '.txt':  'text/plain; charset=utf-8',
};

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error('\nCould not find the built resident app at:\n  ' + ROOT +
    '\nThis build should already include it. If it is missing, use the latest build zip.\n');
  process.exit(1);
}

/* ---------------------------------------------------------------------------
 * Runtime configuration for the app running in the browser.
 *
 * Both front ends used to have the API address COMPILED IN — `http://localhost:3000`,
 * baked at build time. On the council's own PC that works. On a phone,
 * `localhost` is the phone, so the shipped app could not reach the council's
 * server from anywhere else at all, and changing it meant rebuilding the app
 * with a toolchain the council does not have.
 *
 * So the server tells the page where the API is, from its own environment:
 *
 *   set LGERP_API_URL=https://services.council.nsw.gov.au   (whole address)
 *   set LGERP_API_PORT=3100                                 (just the port)
 *
 * Set neither and the page works it out from the address it was opened at —
 * open it at http://192.168.1.5:8081 and the API is taken to be
 * http://192.168.1.5:3000, which is right on a council network and still right
 * on the machine running both. A page served on 80 or 443 is behind a reverse
 * proxy, and there the API shares the page's origin.
 *
 * One environment variable, no rebuild. That is the whole point.
 * ------------------------------------------------------------------------- */
const RUNTIME_CONFIG = {};
if (process.env.LGERP_API_URL) RUNTIME_CONFIG.apiUrl = String(process.env.LGERP_API_URL).replace(/\/+$/, '');
if (process.env.LGERP_API_PORT) RUNTIME_CONFIG.apiPort = String(process.env.LGERP_API_PORT);
if (process.env.LGERP_COUNCIL) RUNTIME_CONFIG.councilCode = String(process.env.LGERP_COUNCIL);

/* ---------------------------------------------------------------------------
 * WHICH ENVIRONMENT IS THIS — and the band that says so.
 *
 * A RESIDENT WHO HAS BEEN GIVEN A TEST URL MUST KNOW. That is not a courtesy.
 * A test environment is a restored copy of production, so a resident who signs
 * in to one sees their own real rates balance, their own real service requests
 * and their own real correspondence — and then reports a pothole into a database
 * that gets thrown away at the next refresh, and waits for a council that never
 * heard from them. It is also where a council's own staff try the resident
 * experience, and they need to know which of the two they are looking at for the
 * same reason staff need it on their own screens.
 *
 * ---- WHY THE SERVER INJECTS IT RATHER THAN THE APP DRAWING IT --------------
 * The resident app SHIPS PRE-BUILT. A council receives `dist` and this tiny Node
 * server; there is no Expo, no Metro, no npm and no toolchain on the machine. A
 * band drawn inside the React Native bundle would only ever reach a council that
 * could rebuild the bundle, which is none of them. The environment is a
 * DEPLOYMENT fact and this server is the deployment — the same reasoning that
 * puts the API address and the council's colour in `/lgerp-config.js` instead of
 * in the build.
 *
 * So it is plain HTML and inline CSS with no JavaScript of its own: it is on the
 * page before the bundle parses, it survives the bundle failing to load at all,
 * and there is no control of any kind to put it away.
 *
 * The normalisation mirrors apps/api/src/config/environment.ts, asymmetry
 * included: nothing set means production; anything else set is non-production
 * and keeps its own name.
 *
 * ---- AND WHY THE APP THEN TAKES IT OVER ------------------------------------
 * This band is the FIRST paint and the LAST resort, and it is not the whole
 * answer, because there are two things this server cannot know:
 *
 *   * the API may be configured as a test environment while this server was
 *     started without LGERP_ENVIRONMENT, in which case there should be a band
 *     here and this file has no way to know it; and
 *   * this server may have been started from a STALE test setting against a
 *     production API, in which case this band is a lie, and a standing lie on a
 *     real council's app teaches residents to ignore the band that matters.
 *
 * So src/components/EnvironmentBanner.tsx reads the same runtime config, draws
 * the same two sentences from its first render, and then asks the API, which is
 * the authority, and whose production answer clears the band. The moment it has
 * something of its own to say it removes BOTH elements below by id: the band,
 * and the style rule that reserved room for it. The ids exist for that handover
 * and for nothing else, and the wording is kept byte-identical on both sides so
 * the changeover cannot be seen.
 * ------------------------------------------------------------------------- */
let ENVIRONMENT_BANNER_HTML = '';
{
  const raw = String(process.env.LGERP_ENVIRONMENT || '')
    .trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/\s+/g, ' ').slice(0, 32);
  if (raw && !['production', 'prod', 'prd', 'live'].includes(raw)) {
    const label = raw.replace(/(^|[\s_-])([a-z])/g, (m, s, c) => s + c.toUpperCase()).replace(/[_-]/g, ' ').trim();
    RUNTIME_CONFIG.environment = raw;
    RUNTIME_CONFIG.environmentLabel = label;
    RUNTIME_CONFIG.environmentBanner = 'This is the ' + label + ' version of the council app.';
    // `role="alert"`, and the WORDS carrying the whole message rather than the
    // colour: a pink strip says nothing to a screen reader and nothing to
    // somebody who cannot distinguish it (WCAG 1.4.1). White on #a4004b is
    // 7.8:1, comfortably past the 4.5:1 that AA asks for.
    //
    // `position: fixed` with a matching body padding, and `--lg-chrome-top`
    // published for anything below that wants to sit under it, the same hook the
    // staff app's sidebar reads. The 44px is a first-paint ESTIMATE and nothing
    // more: this file cannot measure a browser it is not running in, so a long
    // label or a larger text setting wraps the band and 44px stops being right.
    // The app replaces it with the measured height the moment it takes over.
    //
    // Both elements carry an id so the app can retire them together. Taking the
    // style with the band is not tidiness: it holds `!important`, which would
    // otherwise outrank the app's measured padding and leave a band-sized gap at
    // the top of a production install whose server was started from a stale
    // setting.
    ENVIRONMENT_BANNER_HTML =
      // `box-sizing:border-box` on the body is load-bearing, not tidiness. The
      // exported page sets html/body to height:100%, body to overflow:hidden and
      // #root to height:100% (Expo's own reset, in dist/index.html). Padding a
      // content-box body makes the document a band taller than the window, and
      // the bottom band-height of the app (the offline strip among it) is
      // pushed off the screen and clipped. Border-box insets the app instead.
      '<style id="lg-env-band-style">:root{--lg-chrome-top:44px}'
      + 'body{box-sizing:border-box!important;padding-top:44px!important}'
      + '#lg-env-band{position:fixed;top:0;left:0;right:0;z-index:2147483000;background:#a4004b;color:#fff;'
      + 'font:700 13.5px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;'
      + 'text-align:center;padding:7px 14px;box-shadow:0 1px 0 rgba(0,0,0,.25);'
      + '-webkit-user-select:none;user-select:none}'
      + '#lg-env-band span{font-weight:400}</style>'
      + '<div id="lg-env-band" role="alert" aria-live="assertive" aria-atomic="true" '
      + 'data-lg-environment="' + raw + '">'
      + 'This is the ' + label + ' version of the council app.'
      + '<span> It is a copy used for testing, so anything you do here will not reach the council.</span></div>';
  }
}

/* ---------------------------------------------------------------------------
 * THE COUNCIL'S BRAND — the same channel, widened.
 *
 * A council buys this and wants their own colour, their own name and their own
 * logo on it. They cannot have any of the three by rebuilding, for exactly the
 * reason the API address could not be a build constant: they have a zip, not a
 * toolchain — no Expo, no Metro, no npm and often no internet. So the brand is
 * delivered the way the API address is: at run time.
 *
 * WHERE IT COMES FROM IS DECIDED IN brand-source.cjs, and that file is the one
 * place the precedence is written down. In short: the SERVER first (what the
 * Brand tab of Administration → Council Identity has stored, which is also what
 * every rate notice and email is printed in), then this brand.json, then the
 * built-in default. Read the header of brand-source.cjs before changing any of
 * it — in particular why the fetch does not block listening, and why an unset
 * colour from the server does not outrank the file.
 *
 * What THIS file still owns is the fallback: reading brand.json, validating it
 * in this tree's own terms, and resolving a logo file name against pwa/. Only
 * this tree knows where its own files are.
 *
 *   1. brand.json, in this folder (apps\mobile\), beside serve.cjs:
 *
 *        {
 *          "colour":     "#003b5c",                   the ONE colour
 *          "councilName":"Riverina Shire Council",     sign-in, home, install prompt
 *          "shortName":  "Riverina",                   optional, the home-screen label
 *          "logo":       "logo.png"                    optional, dropped in pwa\
 *        }
 *
 *      Every key is optional; "color" is accepted for "colour". Anything the
 *      file does not say falls through to the next source.
 *
 *   2. LGERP_BRAND_COLOUR / LGERP_BRAND_COLOR, LGERP_COUNCIL_NAME,
 *      LGERP_COUNCIL_SHORT_NAME, LGERP_BRAND_LOGO — the same LGERP_* shape the
 *      API address uses, for a scripted or containerised install.
 *
 *   3. Nothing, and the product's own teal and mark are what ships.
 *
 * This is the SAME contract as apps/web/serve.cjs, key for key, on purpose: a
 * council sets their brand once and both halves of the product follow. Note what
 * is NOT here — the derivation. This server hands over the one colour the council
 * chose and nothing else; the other eight tokens, and the readability correction
 * that may darken an unreadable colour first, are computed in src/brand.ts, which
 * is one file with three byte-identical copies and a check that fails the build
 * when they drift. Re-implementing the colour arithmetic here to pre-derive would
 * make a fourth copy that nothing watches, to save the browser a millisecond.
 *
 * WHERE IT LANDS. Into /lgerp-config.js, which is injected as the first tag in
 * <head> and runs during parse, while the app bundle is a deferred script at the
 * end of <body>. So the colour is in `window.__LGERP__` before the first module
 * of the app evaluates, which is what lets src/theme.ts derive the palette at
 * module scope and every StyleSheet.create() in the app pick it up with no
 * refactor and no flash. It is also why the sign-in screen — a SIGNED-OUT screen,
 * which therefore cannot ask the API for anything — is branded at all.
 * ------------------------------------------------------------------------- */
const BRAND_FILE = path.join(__dirname, 'brand.json');

/**
 * Read brand.json, or explain why we could not and carry on.
 *
 * A council editing this file by hand WILL at some point leave a trailing comma
 * in it, and the one outcome that must never happen is the resident app refusing
 * to start over a decorative setting. Every failure here is a console line and
 * the shipped defaults — never an exit.
 */
function readBrandFile() {
  if (!fs.existsSync(BRAND_FILE)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn('\n  brand.json should contain a single { … } object. Using the default brand.\n');
      return {};
    }
    return parsed;
  } catch (e) {
    console.warn('\n  Could not read brand.json (' + (e && e.message) + ').');
    console.warn('  The resident app is starting with the default brand. Fix the file and restart.\n');
    return {};
  }
}

const brandFile = readBrandFile();
const BRAND_FILE_EXISTS = fs.existsSync(BRAND_FILE);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/* What THIS INSTALL can say about the brand on its own — the fallback, ranked
 * below the server's answer by brand-source.cjs but above the built-in default.
 * Resolved here rather than there because only this tree knows where its own
 * files live and which extensions its pwa route will hand out. */
const FILE_BRAND = {};

// The colour is validated HERE as well as in brand.ts, because a typo should be
// a line in the server window that names the file, not a silent fall back to
// teal that the council spends an afternoon failing to explain.
const wantedColour = str(brandFile.colour) || str(brandFile.color)
  || str(process.env.LGERP_BRAND_COLOUR) || str(process.env.LGERP_BRAND_COLOR);
if (wantedColour && !/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(wantedColour)) {
  console.warn('\n  brand.json: "' + wantedColour + '" is not a colour. Use a six-digit hex value such as #0b5e56.');
  console.warn('  The resident app is starting with the default brand.\n');
} else if (wantedColour) {
  FILE_BRAND.colour = wantedColour.startsWith('#') ? wantedColour : '#' + wantedColour;
}

const fileCouncilName = str(brandFile.councilName) || str(process.env.LGERP_COUNCIL_NAME);
if (fileCouncilName) FILE_BRAND.councilName = fileCouncilName;
const fileShortName = str(brandFile.shortName) || str(process.env.LGERP_COUNCIL_SHORT_NAME);
if (fileShortName) FILE_BRAND.shortName = fileShortName;

/* The logo is a FILE NAME, never a path.
 *
 * It is resolved against the pwa folder — NOT dist — for the same reason
 * everything else PWA-shaped lives there: `expo export --output-dir dist` deletes
 * and rewrites dist on every run, so a logo dropped in there would vanish the
 * next time anybody rebuilt. The pwa route already serves that folder with an
 * extension allowlist and a strict filename check, so a council dropping
 * logo.png into apps\mobile\pwa\ is already being served at /pwa/logo.png; all
 * that was missing was something referencing it.
 *
 * Two things are refused rather than passed on: a name containing a separator
 * (that is a request to fetch something else), and a name that is not on disk.
 * The second matters more than it looks — advertising a missing file puts a
 * broken-image icon on the sign-in screen of every resident, which is worse than
 * the plain badge it replaced. If it is not there, the council has no logo today
 * and the app says nothing about it.
 *
 * This path still works and is still supported. It is the FALLBACK now: a logo
 * uploaded in the Brand screen is served by the API and outranks it, which is
 * what makes "manage the logo" something a council officer can do rather than
 * something that needs a person with access to the install folder. Note that the
 * uploaded one is never an SVG and this one may be — see image-magic.ts for the
 * asymmetry, which is a trust boundary and not an oversight: a file in this
 * folder was put there by whoever administers the server, and an upload arrives
 * over the network from a browser. */
const wantedLogo = str(brandFile.logo) || str(process.env.LGERP_BRAND_LOGO);
if (wantedLogo) {
  if (/[\\/]/.test(wantedLogo) || wantedLogo.startsWith('.')) {
    console.warn('\n  brand.json: "logo" must be just a file name (for example "logo.png"), not a path.\n');
  } else if (!/\.(png|svg|webp)$/i.test(wantedLogo)) {
    console.warn('\n  brand.json: "logo" must be a .png, .svg or .webp image.\n');
  } else if (!fs.existsSync(path.join(PWA_DIR, wantedLogo))) {
    console.warn('\n  brand.json names a logo of "' + wantedLogo + '", but there is no such file in:\n    ' + PWA_DIR);
    console.warn('  Copy the image in there and restart. Starting without a logo.\n');
  } else {
    FILE_BRAND.logo = '/pwa/' + wantedLogo;
  }
}

/* ---------------------------------------------------------------------------
 * HOW A RESIDENT REACHES THE COUNCIL — the same channel again.
 *
 * Seventeen screens in the resident app end a sentence with "contact the
 * council" — every dead end, every empty state, every refusal — and the app
 * contained no phone number, no email address, no street address and no opening
 * hours anywhere at all. So the sentence was an instruction to leave the app
 * and look the council up somewhere else, which for an older resident on a
 * phone is where the journey ends and a call to a switchboard begins.
 *
 * These belong here and not in the bundle for exactly the reasons the colour
 * does: they are the council's, not the supplier's; they change when a service
 * centre moves or a number is renumbered; and a council has a zip and no
 * toolchain, so anything compiled in can only be corrected by us. They ride in
 * `/lgerp-config.js` beside the colour and the name, and
 * src/util/councilContact.ts is what reads them.
 *
 * Deliberately NOT fetched from the API, unlike the brand. `GET /api/brand` is
 * thin by design — a colour, a name, a file name — and its own header says what
 * it must never become: a settings blob on the first-paint path. The council's
 * contact details live in Administration → Council Identity, which is a
 * staff-only endpoint by design, and widening a public route to carry them is a
 * change to the API's shape rather than to this server's. The file is the
 * honest channel until somebody decides otherwise.
 *
 * Every key is optional and an empty one is left out entirely rather than sent
 * as an empty string: the screen's rule is that a detail the council has not
 * given draws nothing at all, and a blank that arrives as "" is a blank the app
 * has to filter out a second time.
 * ------------------------------------------------------------------------- */
{
  const contact = (brandFile.contact && typeof brandFile.contact === 'object' && !Array.isArray(brandFile.contact))
    ? brandFile.contact : {};
  const pick = (key, envName) => str(contact[key]) || str(process.env[envName]);
  const out = {};
  const phone = pick('phone', 'LGERP_COUNCIL_PHONE');
  const email = pick('email', 'LGERP_COUNCIL_EMAIL');
  const address = pick('address', 'LGERP_COUNCIL_ADDRESS');
  const hours = pick('hours', 'LGERP_COUNCIL_HOURS');
  const web = pick('web', 'LGERP_COUNCIL_WEB');
  if (phone) out.phone = phone;
  // Said in the server window rather than shipped to residents: an address a
  // resident cannot email is worse than no address, because they write to it.
  if (email && !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email)) {
    console.warn('\n  brand.json: "' + email + '" does not look like an email address, so it has been left out.');
    console.warn('  Residents are shown only the details that are there; a wrong one is worse than none.\n');
  } else if (email) {
    out.email = email;
  }
  if (address) out.address = address;
  if (hours) out.hours = hours;
  if (web) out.web = web;
  if (Object.keys(out).length) RUNTIME_CONFIG.contact = out;
}

/* ---------------------------------------------------------------------------
 * Which of those sources actually wins — see brand-source.cjs, which holds the
 * precedence, the timeouts and the reasoning for all of it. It never blocks:
 * `start()` is called after listen(), and everything below reads a cached
 * answer synchronously.
 *
 * `applyBrand` is what makes a change reach a RUNNING app without a restart:
 * every brand-derived document this server hands out is regenerated here rather
 * than frozen at module scope, and the generated icons — the one expensive
 * thing — are simply dropped from their cache so the next request re-renders
 * them in the new colour.
 * ------------------------------------------------------------------------- */
const { createBrandSource } = require('./brand-source.cjs');

let COUNCIL_NAME = '';
let COUNCIL_SHORT_NAME = '';

const CONFIG_PATH = '/lgerp-config.js';
let CONFIG_JS = 'window.__LGERP__ = ' + JSON.stringify(RUNTIME_CONFIG) + ';\n';
const CONFIG_TAG = '<script src="' + CONFIG_PATH + '"></script>';

/* ---------------------------------------------------------------------------
 * Progressive Web App: manifest, icons, service worker.
 *
 * Everything below serves files from ./pwa and injects the tags that make the
 * exported app installable. NONE of it touches ./dist, and none of it edits the
 * exported index.html on disk — for exactly the reason the runtime config above
 * is injected rather than written in: `expo export --output-dir dist` deletes
 * and rewrites dist on every run, and the JS bundle's filename is content-hashed
 * so it changes every time. Work written into dist does not survive an export;
 * work done at serve time does.
 * ------------------------------------------------------------------------- */
const SW_PATH = '/sw.js';                       // MUST be at the root: a worker
                                                // served from /pwa/sw.js could
                                                // only control pages under
                                                // /pwa/, i.e. none of the app.
const SW_REGISTER_PATH = '/lgerp-pwa.js';
const MANIFEST_PATH = '/manifest.webmanifest';
const ICON_PREFIX = '/pwa/';                    // no collision with the export's
                                                // /_expo/ and /assets/ folders
/**
 * The colour of the browser chrome around the app.
 *
 * The council's, as TYPED — this server does not derive and does not correct
 * (see the brand block above). That is a deliberate difference from the palette
 * the app itself paints, where brand.ts may darken an unreadable colour: nothing
 * is written on top of the Android status bar or the iOS splash, so there is no
 * readability constraint to enforce, and silently showing a different colour in
 * the chrome from the one the council typed would be the confusing outcome.
 */
let THEME_COLOR = RUNTIME_CONFIG.brandColour || '#0b5e56';   // default: colors.brand

/**
 * Is the PWA actually deliverable from this checkout?
 *
 * If somebody has deleted the pwa folder, injecting a <link rel="manifest"> that
 * 404s is worse than injecting nothing: Chrome reports an installability error,
 * and a council reads it as the app being broken. So the tags go in only when
 * the files behind them exist, and the startup banner says which it is. The
 * product rule here is the same one that governs the offline story generally —
 * never claim a capability that is not there.
 */
const PWA_FILES = {
  sw: path.join(PWA_DIR, 'sw.js'),
  register: path.join(PWA_DIR, 'register.js'),
  manifest: path.join(PWA_DIR, 'manifest.webmanifest'),
};
const PWA_READY = Object.values(PWA_FILES).every((f) => fs.existsSync(f))
  && fs.existsSync(path.join(PWA_DIR, 'icons', 'icon-512.png'));

/* ---------------------------------------------------------------------------
 * The manifest is GENERATED, not served as a static file.
 *
 * The judgement call: a council's NAME is per-tenant configuration, like the API
 * address — not a build constant. The name in the manifest is what a resident
 * sees in the install prompt and under the icon on their home screen, and it is
 * the one string in this whole feature that is different for every council. If
 * it were baked into a static file, changing it would mean editing a file inside
 * the delivered folder — the exact class of change this product has already
 * decided councils must not have to make (see the LGERP_API_URL comment above).
 *
 * So it is built from the same brand.json / environment the block above reads,
 * over the checked-in pwa/manifest.webmanifest as the default shape. Everything
 * that does NOT vary — the icon list, the display mode, the orientation — stays
 * in that file where it can be read and reviewed.
 *
 *   brand.json: { "councilName": "Blacktown City Council" }
 *   or:         set LGERP_COUNCIL_NAME=Blacktown City Council
 *
 * `id` is deliberately NOT derived from the name. The id is how a browser
 * decides whether an installed app is "the same app" — derive it from the name
 * and a council correcting a typo in their own name would orphan every installed
 * copy and offer residents a second, duplicate install. That reasoning is
 * unchanged by the colours below: `theme_color` and `background_color` may move
 * whenever the council likes, precisely because nothing identifies the app by
 * them.
 * ------------------------------------------------------------------------- */

/**
 * A home-screen label from the council's name.
 *
 * `short_name` is what sits under the icon, and Android truncates it at roughly
 * twelve characters — "Blacktown Cit…" is a worse label than something short and
 * true. So: drop the parts every council shares ("City Council", "Shire
 * Council"), keep what identifies this one, and fall back to "Council", which is
 * short, unambiguous on a home screen, and what a resident would call it anyway.
 */
function shortNameFor(fullName) {
  if (!fullName) return 'Council';
  const stripped = fullName.replace(/\b(city|shire|municipal|regional|district|council)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const candidate = stripped || fullName;
  if (candidate.length <= 12) return candidate;
  const first = candidate.split(' ')[0];
  return first.length <= 12 ? first : 'Council';
}

function buildManifest() {
  let base;
  try {
    base = JSON.parse(fs.readFileSync(PWA_FILES.manifest, 'utf8'));
  } catch {
    return null;   // treated as "no manifest"; PWA_READY already covers this
  }
  if (COUNCIL_NAME) {
    base.name = COUNCIL_NAME;
    // An explicit shortName in brand.json wins: shortNameFor() is a good guess
    // and a council knows its own abbreviation better than a regular expression
    // does. This is the same key, meaning the same thing, as in the staff app.
    base.short_name = COUNCIL_SHORT_NAME || shortNameFor(COUNCIL_NAME);
    base.description = `Report a problem, pay your rates, book a venue and track your requests with ${COUNCIL_NAME}.`;
  } else if (COUNCIL_SHORT_NAME) {
    base.short_name = COUNCIL_SHORT_NAME;
  }
  /* The two colours the manifest carries, and what each one actually does:
   *
   *   theme_color      tints the browser/OS chrome around an INSTALLED app —
   *                    the Android status bar, the title bar of a desktop
   *                    install. The <meta name="theme-color"> injected into the
   *                    page governs the same thing while the app is open in a
   *                    tab; the manifest value is what the OS uses before a
   *                    single line of the app has run.
   *   background_color the SPLASH background Android paints from the moment the
   *                    resident taps the icon until the first frame renders.
   *                    Leave it on the supplier's teal and a council on navy
   *                    gets a teal flash on every cold start of their own app.
   *
   * Both are the colour AS TYPED, for the same reason as THEME_COLOR above:
   * nothing is drawn on top of either, so there is no readability rule to
   * enforce, and quietly showing a colour they did not choose would be worse
   * than showing the one they did. */
  if (RUNTIME_CONFIG.brandColour) {
    base.theme_color = RUNTIME_CONFIG.brandColour;
    base.background_color = RUNTIME_CONFIG.brandColour;
  }
  return JSON.stringify(base, null, 2) + '\n';
}
let MANIFEST_JSON = null;
// Safari's home-screen label. Same precedence as the manifest's short_name, so
// an iPhone and an Android phone show the same words under the same icon.
let APP_TITLE = 'Council';

/**
 * The tags that turn the exported page into an installable app.
 *
 * Order matters and is asserted by db/residentmoduletest.js:
 *   1. /lgerp-config.js (above) stays FIRST — the app must know where the API is
 *      before anything else runs.
 *   2. The manifest and theme colour, so a browser can evaluate installability
 *      as early as possible.
 *   3. The iOS tags. Safari does not use the manifest for "Add to Home Screen"
 *      naming or icons; without these an iPhone gets an unnamed, iconless
 *      shortcut that opens in a browser tab.
 *   4. The registration script LAST, deferred — nothing about the app's start-up
 *      may depend on it, because on plain http:// it will do nothing at all.
 *
 * `apple-mobile-web-app-status-bar-style` is `black` on purpose. The prettier
 * option is `black-translucent`, which lets the teal header run up under the
 * clock — but that only looks right if the page also opts into `viewport-fit=cover`
 * AND the safe-area insets come through, and getting that wrong puts the screen
 * title underneath the iOS clock. `black` reserves the bar, gives white status
 * text over the brand teal, and cannot go wrong on a device we cannot test on.
 */
let PWA_TAGS = '';
function buildPwaTags() {
  return [
    `<link rel="manifest" href="${MANIFEST_PATH}">`,
    `<meta name="theme-color" content="${THEME_COLOR}">`,
    `<meta name="mobile-web-app-capable" content="yes">`,
    `<meta name="apple-mobile-web-app-capable" content="yes">`,
    `<meta name="apple-mobile-web-app-status-bar-style" content="black">`,
    `<meta name="apple-mobile-web-app-title" content="${APP_TITLE.replace(/"/g, '&quot;')}">`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${ICON_PREFIX}apple-touch-icon-180.png">`,
    `<link rel="icon" type="image/svg+xml" href="${ICON_PREFIX}icon.svg">`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${ICON_PREFIX}favicon-32.png">`,
    `<link rel="icon" type="image/png" sizes="192x192" href="${ICON_PREFIX}icon-192.png">`,
    `<link rel="shortcut icon" href="/favicon.ico">`,
    `<script src="${SW_REGISTER_PATH}" defer></script>`,
  ].join('\n    ');
}

/**
 * Adopt an effective brand — at start-up, and again whenever the server's answer
 * changes under a running app.
 *
 * Everything brand-derived that this server hands out is rebuilt here: the
 * runtime config the page reads, the manifest the OS installs from, the theme
 * colour and title in <head>, and the generated icons, which are dropped from
 * their cache rather than re-rendered eagerly (two seconds of CPU that should be
 * spent only on the icons a browser actually asks for). Nothing has to be
 * restarted and no page is served stale, because every one of these documents is
 * already `Cache-Control: no-store`.
 */
function applyBrand(b) {
  if (b.colour) RUNTIME_CONFIG.brandColour = b.colour; else delete RUNTIME_CONFIG.brandColour;
  if (b.councilName) RUNTIME_CONFIG.councilName = b.councilName; else delete RUNTIME_CONFIG.councilName;
  if (b.logo) RUNTIME_CONFIG.logo = b.logo; else delete RUNTIME_CONFIG.logo;
  COUNCIL_NAME = b.councilName || '';
  COUNCIL_SHORT_NAME = b.shortName || '';
  CONFIG_JS = 'window.__LGERP__ = ' + JSON.stringify(RUNTIME_CONFIG) + ';\n';
  THEME_COLOR = RUNTIME_CONFIG.brandColour || '#0b5e56';
  MANIFEST_JSON = PWA_READY ? buildManifest() : null;
  APP_TITLE = COUNCIL_SHORT_NAME || (COUNCIL_NAME ? shortNameFor(COUNCIL_NAME) : 'Council');
  PWA_TAGS = buildPwaTags();
  iconCache.clear();
}

const brandSource = createBrandSource({
  env: process.env,
  council: process.env.LGERP_COUNCIL || 'DEMO',
  fallback: FILE_BRAND,
  brandFileExists: BRAND_FILE_EXISTS,
  onChange: (b) => applyBrand(b),
});

/**
 * Insert the config script as the FIRST thing in <head>, so it has already run
 * before the app bundle asks where the API is, then the PWA tags after it.
 * Injecting at serve time rather than editing index.html means the built app is
 * untouched and a rebuild can never quietly drop it.
 */
function withRuntimeConfig(buf) {
  let html = buf.toString('utf8');
  if (html.indexOf(CONFIG_PATH) !== -1) return html;

  /* The environment band, FIRST INSIDE <body>.
   *
   * Source order is the reading order for a screen reader and for a browser with
   * no CSS, so "this is a copy for testing" is the first thing announced rather
   * than something found after the whole app. It is `position: fixed`, so where
   * it sits in the flow makes no visual difference — this is entirely about who
   * hears it and when. Empty string in production, so a real council's app is
   * byte-for-byte what it was. */
  if (ENVIRONMENT_BANNER_HTML) {
    const body = html.match(/<body[^>]*>/i);
    if (body) html = html.replace(body[0], body[0] + '\n    ' + ENVIRONMENT_BANNER_HTML);
    else html = ENVIRONMENT_BANNER_HTML + html;
  }

  // Expo exports `<html lang="en">`. This is an Australian council's app, and
  // the language tag is what a screen reader pronounces the page in and what
  // the browser spell-checks a resident's service-request description against
  // — so "en" gives them American English on both counts. Corrected here
  // rather than in the export for the same reason as everything else in this
  // function: `expo export` rewrites dist and would quietly drop it.
  html = html.replace(/(<html\b[^>]*?)\blang=["']en["']/i, '$1lang="en-AU"');

  const head = html.match(/<head[^>]*>/i);
  if (!head) return CONFIG_TAG + (PWA_READY ? '\n' + PWA_TAGS : '') + html;

  html = html.replace(head[0], head[0] + '\n    ' + CONFIG_TAG);
  if (!PWA_READY) return html;

  // The PWA tags go in AFTER the character-encoding declaration, not before it.
  // The encoding declaration has to be complete within the document's first 1024
  // bytes or the browser stops looking and guesses — and this block is the better
  // part of a kilobyte on its own. Injecting ahead of it worked today and would
  // have quietly broken the first time anybody added a tag here. Everything the
  // PWA needs is still early in <head>, which is all it actually requires.
  const charset = html.match(/<meta\s+charset=[^>]*>/i);
  const anchor = charset ? charset[0] : CONFIG_TAG;
  return html.replace(anchor, anchor + '\n    ' + PWA_TAGS);
}

/**
 * Send a file from ./pwa with an explicit content type and caching rule.
 *
 * `transform` runs over the bytes on the way out. It is how the council's colour
 * reaches files that are STATIC ON DISK and must stay that way — sw.js and
 * icon.svg are both read and reviewed as themselves, and both have to come out
 * of here wearing the council's brand. Same principle as injecting the config
 * script into index.html rather than editing it: transform at serve time, never
 * rewrite the delivered file.
 */
function sendPwaFile(res, file, type, cacheControl, extraHeaders, transform) {
  fs.readFile(file, (e, data) => {
    if (e) return send(res, 404, 'Not found');
    let body = data;
    if (transform) {
      // A failed transform must never turn a working asset into a 404 — the
      // untransformed file is always a valid answer, just in the wrong colour.
      try { body = transform(data); } catch { body = data; }
    }
    res.writeHead(200, Object.assign({ 'Content-Type': type, 'Cache-Control': cacheControl }, extraHeaders || {}));
    res.end(body);
  });
}

/* The only things /pwa/ will ever hand out. An allowlist rather than "whatever
 * TYPES knows about", so the icon route can never be talked into serving the
 * service worker from a second path (which would give it a second, narrower
 * scope) or the generator script. */
const ICON_TYPES = { '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp' };

/* ---------------------------------------------------------------------------
 * THE ICONS, IN THE COUNCIL'S COLOUR.
 *
 * The icon set is generated by pwa/make-icons.py from a hardcoded teal, using
 * Pillow. A council's install has no Python and no Pillow, so once they could
 * choose a colour, the icons were the one brand surface they could not change —
 * and it is not a small one: it is the tile on the resident's home screen, the
 * badge on every push notification and the favicon in every browser tab.
 *
 * Two answers, both used:
 *
 *   1. icon.svg is recoloured by string substitution and served as the PRIMARY
 *      icon. It is already first in the manifest with "sizes":"any", and Chrome,
 *      Edge and Firefox all accept an SVG there. Substitution rather than
 *      re-emission because the SVG was generated from the same constants as the
 *      PNGs, so replacing the fill cannot make it disagree with them.
 *
 *   2. The PNGs are RE-RENDERED IN NODE, by pwa/icon-render.cjs — a port of
 *      make-icons.py with a small PNG and ICO writer, no dependencies. That is
 *      the part that actually closes the hole, because Safari ignores SVG icons
 *      for "Add to Home Screen" and Android wants real PNGs for the maskable
 *      shapes. And it is honest about the constraint rather than working around
 *      it: the council has no Python, but they demonstrably have NODE, because
 *      Node is what is running this file.
 *
 * Rendered in memory and cached in memory, on first request. Not written to
 * disk: a delivered folder may be read-only or on a network share, and a written
 * file is a file that can go stale against brand.json. Rendering all six is
 * roughly two seconds of CPU once per server start, and only for the icons a
 * browser actually asks for.
 *
 * With no brand configured, none of this runs at all and the shipped PNGs are
 * served byte for byte — so the default install is exactly what it was.
 * ------------------------------------------------------------------------- */
let icons = null;
try { icons = require('./pwa/icon-render.cjs'); } catch { icons = null; }
const iconCache = new Map();

// The first adoption. It happens HERE rather than beside createBrandSource
// because applyBrand clears the icon cache, and the cache is declared on the
// line above — everything a brand can affect now exists.
applyBrand(brandSource.get());

/** The brand-coloured bytes for a generated icon, or null to serve the file. */
function brandedIcon(name) {
  if (!icons || !RUNTIME_CONFIG.brandColour) return null;
  if (iconCache.has(name)) return iconCache.get(name);
  let out = null;
  try {
    if (name === 'favicon.ico') out = icons.renderIco(RUNTIME_CONFIG.brandColour);
    else if (icons.canRender(name)) out = icons.renderPng(name, RUNTIME_CONFIG.brandColour);
  } catch {
    out = null;                    // fall back to the shipped teal file
  }
  iconCache.set(name, out);
  return out;
}

/** The shipped SVG with the teal swapped for the council's colour. */
function brandSvg(buf) {
  if (!RUNTIME_CONFIG.brandColour) return buf;
  return Buffer.from(buf.toString('utf8').replace(/#0b5e56/gi, RUNTIME_CONFIG.brandColour), 'utf8');
}

/**
 * The service worker's OFFLINE PAGE carries two colours, inline, in a template
 * string: the heading in the brand, and the body text in #6b7280 — a grey that
 * measures 4.0:1 and is on the list the staff app is not allowed to use as text.
 * This is the last thing a resident sees when they have lost signal, so it is a
 * poor place for text they cannot read and a poor place for another council's
 * colour. Substituted here rather than parameterised in sw.js because sw.js has
 * to stay a valid, readable, standalone worker that the release gate parses.
 */
function brandWorker(buf) {
  return Buffer.from(buf.toString('utf8')
    .replace(/color:#0b5e56/g, 'color:' + (RUNTIME_CONFIG.brandColour || '#0b5e56'))
    .replace(/color:#6b7280/g, 'color:#5f6672'), 'utf8');
}

/* ---------------------------------------------------------------------------
 * Content-Security-Policy.
 *
 * The API sets its own CSP, but a CSP only governs the DOCUMENT it is served
 * with — and the document comes from here, not from the API. Without this the
 * policy would apply to JSON responses nobody renders and to nothing that
 * matters.
 *
 * `script-src 'self'` is the directive doing the work: it is what turns a stored
 * XSS from session theft into an inert string. Both built pages were checked and
 * contain zero inline scripts, so this costs nothing today — the risk is that a
 * future build adds one and it silently stops working, which is why CSP=off
 * exists and why the policy is reported in the startup banner.
 *
 * `connect-src` cannot be 'self'. Behind the secure front door the app and the
 * API share an origin, but plain Start.bat serves this app on its own port and
 * the API on 3000 — a different origin — so a strict connect-src would block
 * every API call the app makes. It is left open by default and can be narrowed
 * with CSP_CONNECT_SRC once a council knows its own hostnames. script-src is
 * unaffected either way, and script-src is the one that stops code running.
 * ------------------------------------------------------------------------- */
/* Build 39 (Changes for Claude version 9): "The Google Maps API Test key is failing even though I
   used a valid key ... Couldn't reach Google Maps". The key was fine: this policy allowed scripts
   from this app only, so the browser refused to load Google's map script at all, and the test
   reported a network failure. Google Maps is the one outside script this product loads, only when
   the council turns Google on in GIS Integration, and these are the origins Google's own
   content-security guide lists for it. Nothing else is added: every other script is still this
   app's own. */
/* Build 40: 'unsafe-eval' as well, as Google's own allowlist for the Maps JavaScript API lists it. */
const GOOGLE_MAPS_SCRIPT = " 'unsafe-eval' https://maps.googleapis.com https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com blob:";
const CSP = [
  "default-src 'self'",
  "script-src 'self'" + GOOGLE_MAPS_SCRIPT,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // See the note in apps/api/src/main.ts: the API is a different origin in the
  // plain Start.bat shape, so a strict img-src blocks every resident photo.
  'img-src ' + (process.env.CSP_IMG_SRC || "'self' data: blob: http: https:"),
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  'connect-src ' + (process.env.CSP_CONNECT_SRC || "'self' http: https:"),
  /* The bank's payment page (BR-14). A card is typed into BPOINT's own page in
     a frame, and BPOINT then sends that frame back to LGERP's server, which is
     a different origin from this app in the plain Start.bat shape. So, like
     connect-src, it is open by default and narrowed with CSP_FRAME_SRC once a
     council knows its hostnames, for example
     "'self' https://www.bpoint.com.au https://lgerp.council.nsw.gov.au". */
  'frame-src ' + (process.env.CSP_FRAME_SRC || "'self' http: https:"),
].join('; ');
const CSP_HEADER = process.env.CSP_REPORT_ONLY === 'true'
  ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
const CSP_ON = process.env.CSP !== 'off';
const SERVE_VERSION = '46';

function send(res, status, body, type) {
  const headers = { 'Content-Type': type || 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
  // Only the document needs a policy; sending it with every image is noise.
  if (CSP_ON && String(type || '').startsWith('text/html')) {
    headers[CSP_HEADER] = CSP;
    /* Build 40 (Changes for Claude version 10): the map showed OpenStreetMap's "Access blocked"
       tiles, and Google Maps would not load. Both services check the address of the page asking:
       OpenStreetMap refuses tile requests that carry no referrer, and a Google key restricted to the
       council's website refuses a page that does not say what it is. 'no-referrer' sent nothing.
       strict-origin-when-cross-origin sends only this site's address (no path, no query) to another
       site, and nothing at all from https to http. */
    headers['Referrer-Policy'] = 'strict-origin-when-cross-origin';
    headers['X-Frame-Options'] = 'DENY';
  }
  /* Build 46 (Changes for Claude version 11): which version of this server answered, so the
     app can tell an outdated serve.cjs (or a second policy added in front of it) apart from a
     key or network problem when Google Maps is blocked. */
  if (String(type || '').startsWith('text/html')) headers['X-LGERP-Serve'] = SERVE_VERSION;
  res.writeHead(status, headers);
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    // strip query string, decode, and normalise to prevent directory traversal
    let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    // Never cached: it is how an operator changes the API address, and a stale
    // copy in someone's browser would point the app at the old one for days.
    if (urlPath === CONFIG_PATH) {
      // Fire-and-forget. It does NOT wait for the API — the response below goes
      // out from the cached answer whatever happens — but it does mean a council
      // officer who saves a new colour and reloads twice sees it, instead of
      // waiting out the background poll. See brand-source.cjs.
      brandSource.kick();
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(CONFIG_JS);
    }

    /* ----- PWA routes, served from ./pwa (never from ./dist) ---------------
     * Handled before the dist lookup so an export can never shadow them, and
     * so /sw.js is answered from the ROOT path — a service worker's scope is
     * the folder it is served from, so a worker at /pwa/sw.js would control
     * nothing. */
    if (PWA_READY) {
      if (urlPath === SW_PATH) {
        // `no-store`, and this one matters more than the others. The browser
        // re-fetches the worker to find out whether it has changed; if that
        // fetch can be answered from the HTTP cache, a council can ship a fix
        // and every installed app keeps running the old worker for up to a day.
        // `Service-Worker-Allowed: /` is belt and braces — the file is already
        // at the root, but it costs nothing and documents the intent.
        return sendPwaFile(res, PWA_FILES.sw, 'text/javascript; charset=utf-8', 'no-store', { 'Service-Worker-Allowed': '/' }, brandWorker);
      }
      if (urlPath === SW_REGISTER_PATH) {
        return sendPwaFile(res, PWA_FILES.register, 'text/javascript; charset=utf-8', 'no-store');
      }
      if (urlPath === MANIFEST_PATH && MANIFEST_JSON) {
        // `application/manifest+json` is the registered type. Chrome will accept
        // application/json, but Safari has historically been fussier, and it is
        // the one browser where the manifest is the only thing standing between
        // a resident and an unnamed home-screen shortcut.
        // `no-cache` (revalidate), not `no-store`: the manifest carries the
        // council's own name from the environment, so a stale copy would keep
        // showing the previous council name after a rename — but it is also part
        // of the offline shell, so it must be storable.
        res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(MANIFEST_JSON);
      }
      if (urlPath === '/favicon.ico') {
        const made = brandedIcon('favicon.ico');
        if (made) {
          res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'public, max-age=86400' });
          return res.end(made);
        }
        return sendPwaFile(res, path.join(PWA_DIR, 'favicon.ico'), 'image/x-icon', 'public, max-age=86400');
      }
      if (urlPath.startsWith(ICON_PREFIX)) {
        // Only a bare filename is accepted — no slashes, so no traversal, and
        // no way to reach anything in ./pwa that is not an icon. This is also
        // the route that serves a council's own logo (brand.json "logo"), which
        // is why the allowlist is by EXTENSION and not by a list of names.
        const name = urlPath.slice(ICON_PREFIX.length);
        if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) return send(res, 404, 'Not found');
        const iconType = ICON_TYPES[path.extname(name).toLowerCase()];
        if (!iconType) return send(res, 404, 'Not found');
        // Re-rendered in the council's colour when we can; the shipped file
        // otherwise. A council LOGO is never touched — it is their artwork.
        const made = brandedIcon(name);
        if (made) {
          res.writeHead(200, { 'Content-Type': iconType, 'Cache-Control': 'public, max-age=86400' });
          return res.end(made);
        }
        const iconFile = fs.existsSync(path.join(PWA_DIR, 'icons', name))
          ? path.join(PWA_DIR, 'icons', name)
          : path.join(PWA_DIR, name);
        if (!fs.existsSync(iconFile)) return send(res, 404, 'Not found');
        return sendPwaFile(res, iconFile, iconType, 'public, max-age=86400',
          null, name === 'icon.svg' ? brandSvg : null);
      }
    }

    if (urlPath === '/') urlPath = '/index.html';
    const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(ROOT, safe);
    if (!filePath.startsWith(ROOT)) return send(res, 403, 'Forbidden');

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        // Single-page app: unknown non-asset paths fall back to index.html
        if (path.extname(safe)) return send(res, 404, 'Not found');
        filePath = path.join(ROOT, 'index.html');
      }
      const type = TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const isHtml = path.extname(filePath).toLowerCase() === '.html';
      fs.readFile(filePath, (e, data) => {
        if (e) return send(res, 500, 'Server error');
        send(res, 200, isHtml ? withRuntimeConfig(data) : data, type);
      });
    });
  } catch {
    send(res, 500, 'Server error');
  }
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    // claimPort should have prevented this; a race is still possible if
    // something grabbed the port in the moment between the check and the listen.
    console.error('\n  Port ' + PORT + ' was taken while the app was starting.');
    console.error('  Try again, or choose a port yourself:  set PORT=8090 & node serve.cjs\n');
    process.exit(1);
  }
  console.error('\n  Could not start the resident app server:', e && e.message, '\n');
  process.exit(1);
});

/**
 * Record the port actually being served, so the launcher opens the right page.
 *
 * The port guard may have moved us off the default when somebody else's program
 * had it, and a launcher that hardcodes the default would then open a browser
 * tab pointing at THEIR program instead of ours. Writing the real answer down
 * beats predicting it. Best-effort: a read-only folder must not stop the server.
 */
const PORT_FILE = path.join(__dirname, '.runtime-port');
try { fs.writeFileSync(PORT_FILE, String(PORT)); } catch { /* not important enough to fail on */ }
const clearPortFile = () => { try { fs.unlinkSync(PORT_FILE); } catch { /* already gone */ } };
process.on('exit', clearPortFile);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => { clearPortFile(); process.exit(0); }); } catch { /* not every signal exists everywhere */ }
}

/**
 * Say — plainly, and without overclaiming — whether the installable/offline part
 * of the app is actually going to work.
 *
 * A browser will only run a service worker in a SECURE CONTEXT: https://, or a
 * host that is literally `localhost`. This server speaks plain http, and the
 * address a resident uses on a council LAN is http://<the machine's IP>:8081 —
 * which is not a secure context. So for most councils, today, there is no
 * offline support and no Android install prompt, and there is nothing this file
 * can do about it beyond being honest.
 *
 * Being honest is the point. A council that believes it has offline support and
 * does not will discover the truth the first time somebody loses signal in front
 * of a resident. A council that knows it does not have it can ask their IT for
 * the one thing that fixes it, which is a TLS front end.
 */
function pwaBanner() {
  if (!PWA_READY) {
    console.log('  Installable app:  NOT available — the apps/mobile/pwa folder is missing or incomplete.');
    console.log('                    The app still works normally. Use the latest build zip to restore it.\n');
    return;
  }
  console.log('  Installable app:  manifest, icons and offline support are being served.');
  console.log('  Offline support:  ACTIVE only at http://localhost:' + PORT + ' (or behind https://).');
  console.log('                    Browsers refuse to run a service worker on a plain http:// address');
  console.log('                    such as http://<this-PC>:' + PORT + ', so a resident opening the app');
  console.log('                    from their phone on your network gets NO offline start-up and');
  console.log('                    Android will not offer to install it. The app itself works normally');
  console.log('                    — it just needs a connection to start. Putting an https:// front end');
  console.log('                    in front of this server is what turns both of those on.\n');
}

/**
 * Say what brand is actually in force, and — when there is none — say how.
 *
 * "The brand did not change" is otherwise indistinguishable from "the brand
 * changed and I cannot see it": a council edits brand.json, restarts, and has no
 * way to tell whether the file was read, whether the colour was rejected as a
 * typo, or whether they are looking at a cached page. One line in the window
 * they already have open answers all three. And a council with no brand.json has
 * never been TOLD the shape of it, so the shape is printed too — the file does
 * not ship, because an empty one beside the server looks like a setting that has
 * been turned off rather than one that has never been used.
 *
 * There is now a FOURTH thing it could be, and it is the one most likely to
 * surprise: the server had an answer and it beat the file. So the banner names
 * which source won each part rather than only naming the file.
 */
function brandBanner() {
  for (const line of brandSource.banner()) console.log(line);
  console.log('         The brand is set in the staff app under Administration → Council Identity → Brand.');
  if (!BRAND_FILE_EXISTS) {
    console.log('  A brand.json next to this file is the offline fallback, used when the server cannot be reached:');
    console.log('    ' + BRAND_FILE);
    console.log('    { "colour": "#003b5c", "councilName": "Riverina Shire Council", "logo": "logo.png" }');
    console.log('    (put the logo image itself in ' + PWA_DIR + ')');
  }
  console.log('');
}

// Bind address. Start-Secure.bat sets HOST=127.0.0.1 so this server is
// reachable only through the secure front door; a proxy you can walk around
// is a suggestion, not a boundary. Unset, it stays on every interface.
server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
  console.log('\n  LGERP Resident app is running.');
  console.log('  Open your browser to:  http://localhost:' + PORT + '\n');
  pwaBanner();
  brandBanner();
  console.log('  (Make sure the main system is running too — double-click Start.bat.)');
  console.log('  (Keep this window open while you use the app.)\n');
  // AFTER listen(), deliberately: nothing about the brand may delay the port
  // opening. The API takes several seconds longer to start than this server
  // does — start-windows.ps1 waits up to sixty for it — and a resident app that
  // is not listening during that window reads as a broken product, while one
  // showing last week's colour for six seconds does not. See brand-source.cjs.
  brandSource.start();
});
