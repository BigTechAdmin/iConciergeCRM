/* =============================================================================
 * LGERP website server — serves the pre-built website (the ./dist folder) using
 * only Node.js. No npm packages, no vite, no build step — nothing to install.
 *
 *   node serve.cjs           → serves on http://localhost:5173
 *   set PORT=8080 & node serve.cjs   → serves on the given port
 *
 * The website talks to the API at http://localhost:3000 (start that too).
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');

const { claimPort } = require('./port-guard.cjs');

// Reclaim the port if a previous run of the website is still holding it — see
// port-guard.cjs. Same trap as the resident app: closing the window that
// started it does not reliably stop it.
const PORT = claimPort(Number(process.env.PORT || 5173), __dirname, 'website');
const ROOT = path.join(__dirname, 'dist');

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
  console.error('\nCould not find the built website at:\n  ' + ROOT +
    '\nThis build should already include it. If it is missing, run Setup again.\n');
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
 * WHICH ENVIRONMENT IS THIS — production, or a copy people experiment with?
 *
 * The API is the authority and the banner asks it (GET /environment). This is
 * here so the band is on the page at the FIRST PAINT rather than a second later:
 * a cold API takes a moment to answer, and "the window that has not said Test
 * yet" is indistinguishable from production for exactly as long as that takes.
 * The banner starts from this value and upgrades to the API's.
 *
 * The rule is mirrored from apps/api/src/config/environment.ts, asymmetry
 * included: NOTHING SET means production — every install that exists today has
 * no LGERP_ENVIRONMENT and every one of them is real — and anything set that is
 * not a production word is non-production and keeps its own name. Guessing
 * "production" on a typo is the guess that leaves a test window unmarked.
 * ------------------------------------------------------------------------- */
{
  const raw = String(process.env.LGERP_ENVIRONMENT || '')
    .trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/\s+/g, ' ').slice(0, 32);
  if (raw && !['production', 'prod', 'prd', 'live'].includes(raw)) {
    const label = raw.replace(/(^|[\s_-])([a-z])/g, (m, s, c) => s + c.toUpperCase()).replace(/[_-]/g, ' ').trim();
    RUNTIME_CONFIG.environment = raw;
    RUNTIME_CONFIG.environmentLabel = label;
    RUNTIME_CONFIG.environmentBanner = 'You are logged into the ' + label + ' environment';
  }
}

/* ---------------------------------------------------------------------------
 * THE COUNCIL'S BRAND — the same channel, widened.
 *
 * A council buys this and wants their own colour and their own name on it. They
 * cannot have either by rebuilding, for exactly the reason the API address could
 * not be a build constant: they have a zip, not a toolchain. So the brand is
 * delivered the way the API address is — at run time.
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
 * in this tree's own terms, and resolving a logo file name against the site this
 * server publishes. Only this tree knows where its own files are.
 *
 *   1. brand.json, in this folder, beside Start.bat:
 *
 *        {
 *          "colour":     "#003b5c",                   the ONE colour
 *          "councilName":"Riverina Shire Council",     sign-in, menu, browser tab
 *          "shortName":  "Riverina",                   optional, for the narrow menu
 *          "logo":       "logo.png"                    optional, dropped in dist/
 *        }
 *
 *      Every key is optional; "color" is accepted for "colour". Anything the
 *      file does not say falls through to the next source.
 *
 *   2. LGERP_BRAND_COLOUR / LGERP_BRAND_COLOR, LGERP_COUNCIL_NAME,
 *      LGERP_COUNCIL_SHORT_NAME, LGERP_BRAND_LOGO — matching the LGERP_* shape
 *      the API address already uses, for a scripted or containerised install.
 *
 *   3. Nothing, and the product's own teal and name are what ships.
 *
 * Note what is NOT here: the derivation. serve.cjs hands over the ONE colour the
 * council chose and nothing else. The other eight tokens, and the readability
 * correction that may darken the colour first, are computed in brand.ts — one
 * file, three byte-identical copies, a check that fails the build when they
 * drift. Reimplementing 120 lines of colour arithmetic here so the server could
 * pre-derive would make a fourth copy that nothing watches, to save the browser
 * a millisecond. See branding.tsx for where it happens and why that is early
 * enough that nothing flashes.
 * ------------------------------------------------------------------------- */
const BRAND_FILE = path.join(__dirname, 'brand.json');

/**
 * Read brand.json, or explain why we could not and carry on.
 *
 * A council editing this file by hand WILL at some point leave a trailing comma
 * in it, and the one outcome that must never happen is the website refusing to
 * start over a decorative setting. Every failure here is a console line and the
 * shipped defaults — never an exit.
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
    console.warn('  The website is starting with the default brand. Fix the file and restart.\n');
    return {};
  }
}

const brandFile = readBrandFile();
const BRAND_FILE_EXISTS = fs.existsSync(BRAND_FILE);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/* What THIS INSTALL can say about the brand on its own — the fallback, ranked
 * below the server's answer by brand-source.cjs but above the built-in default.
 * Resolved here rather than there because only this tree knows where its own
 * files live and what its own site publishes. */
const FILE_BRAND = {};

// The colour is validated HERE as well as in brand.ts, because a typo should be
// a line in the server window that names the file, not a silent fall back to
// teal that the council spends an afternoon failing to explain.
const wantedColour = str(brandFile.colour) || str(brandFile.color)
  || str(process.env.LGERP_BRAND_COLOUR) || str(process.env.LGERP_BRAND_COLOR);
if (wantedColour && !/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(wantedColour)) {
  console.warn('\n  brand.json: "' + wantedColour + '" is not a colour. Use a six-digit hex value such as #0b5e56.');
  console.warn('  The website is starting with the default brand.\n');
} else if (wantedColour) {
  FILE_BRAND.colour = wantedColour.startsWith('#') ? wantedColour : '#' + wantedColour;
}

const councilName = str(brandFile.councilName) || str(process.env.LGERP_COUNCIL_NAME);
if (councilName) FILE_BRAND.councilName = councilName;
const councilShortName = str(brandFile.shortName) || str(process.env.LGERP_COUNCIL_SHORT_NAME);
if (councilShortName) FILE_BRAND.shortName = councilShortName;

/* The logo is a FILE NAME, never a path.
 *
 * It is resolved against the served site (dist/), which this server already
 * publishes — so "logo.png" means dist/logo.png at /logo.png, with no code
 * change and no upload screen. Two things are refused rather than passed on:
 * a name containing a separator (that is a request to fetch something else,
 * and the same traversal this server already normalises away for every other
 * request), and a name that is not actually on disk. The second matters more
 * than it looks: advertising a missing file puts a broken-image icon on the
 * sign-in screen of every staff member, which is worse than the plain header
 * it replaced. If it is not there, the council simply has no logo today.
 *
 * This path still works and is still supported. It is the FALLBACK now: a logo
 * uploaded in the Brand screen is served by the API and outranks it, which is
 * what makes "manage the logo" something a council officer can do rather than
 * something that needs a person with access to the install folder. */
const wantedLogo = str(brandFile.logo) || str(process.env.LGERP_BRAND_LOGO);
if (wantedLogo) {
  if (/[\\/]/.test(wantedLogo) || wantedLogo.startsWith('.')) {
    console.warn('\n  brand.json: "logo" must be just a file name (for example "logo.png"), not a path.\n');
  } else if (!fs.existsSync(path.join(ROOT, wantedLogo))) {
    console.warn('\n  brand.json names a logo of "' + wantedLogo + '", but there is no such file in:\n    ' + ROOT);
    console.warn('  Copy the image in there and restart. Starting without a logo.\n');
  } else {
    FILE_BRAND.logo = wantedLogo;
  }
}

/* ---------------------------------------------------------------------------
 * Which of those sources actually wins — see brand-source.cjs, which holds the
 * precedence, the timeouts and the reasoning for all of it. It never blocks:
 * `start()` is called after listen(), and everything below reads a cached
 * answer synchronously.
 * ------------------------------------------------------------------------- */
const { createBrandSource } = require('./brand-source.cjs');

const CONFIG_PATH = '/lgerp-config.js';
const CONFIG_TAG = '<script src="' + CONFIG_PATH + '"></script>';
const MANIFEST_PATH = '/manifest.webmanifest';

/** A logo reference as the page should use it: an absolute URL from the API
 *  passes through, a bare file name from brand.json becomes a path on this
 *  site. */
const logoHref = (logo) => (!logo ? null : /^https?:\/\//i.test(logo) || logo.startsWith('/') ? logo : '/' + logo);

let CONFIG_JS = '';
let MANIFEST_JSON = '';

/* ---------------------------------------------------------------------------
 * The web app manifest, generated for the same reason and from the same brand.
 *
 * A static manifest in the build would name the PRODUCT, so a council that
 * installs the staff app to the desktop or pins it to the taskbar gets a tile
 * called "LGERP" — the one place the council's own name matters most and the
 * one place a runtime CSS variable cannot reach, because the browser fetches
 * this document itself. Generating it here is the only way it can carry their
 * name without a rebuild.
 *
 * `theme_color` is the colour AS TYPED, uncorrected — this server does not do
 * the derivation (see above). The page's own <meta name="theme-color">, which
 * branding.tsx sets from the derived tokens, is what governs the browser chrome
 * while the app is open; this value only tints the install/splash surface.
 * ------------------------------------------------------------------------- */
function rebuild(brand) {
  const cfg = { ...RUNTIME_CONFIG };
  if (brand.colour) cfg.brandColour = brand.colour;
  if (brand.councilName) cfg.councilName = brand.councilName;
  if (brand.shortName) cfg.councilShortName = brand.shortName;
  if (brand.logo) cfg.logo = brand.logo;
  CONFIG_JS = 'window.__LGERP__ = ' + JSON.stringify(cfg) + ';\n';
  const icon = logoHref(brand.logo);
  MANIFEST_JSON = JSON.stringify({
    name: cfg.councilName || 'LGERP',
    short_name: cfg.councilShortName || cfg.councilName || 'LGERP',
    description: 'Local government ERP — staff',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: cfg.brandColour || '#0b5e56',
    icons: [{ src: icon || '/favicon.svg', sizes: 'any', type: icon ? undefined : 'image/svg+xml' }]
      .map((i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined))),
  }, null, 2) + '\n';
}

const brandSource = createBrandSource({
  env: process.env,
  council: process.env.LGERP_COUNCIL || 'DEMO',
  fallback: FILE_BRAND,
  brandFileExists: BRAND_FILE_EXISTS,
  // Both documents this rebuilds are already served `Cache-Control: no-store`,
  // so a change reaches the next page load with nothing to invalidate.
  onChange: (b) => rebuild(b),
});
rebuild(brandSource.get());

/**
 * Insert the config script as the FIRST thing in <head>, so it has already run
 * before the app bundle asks where the API is. Injecting at serve time rather
 * than editing index.html means the built app is untouched and a rebuild can
 * never quietly drop it.
 */
function withRuntimeConfig(buf) {
  const html = buf.toString('utf8');
  if (html.indexOf(CONFIG_PATH) !== -1) return html;
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + '\n    ' + CONFIG_TAG);
  return CONFIG_TAG + html;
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
  // No third-party origins for the product's own styling (Google Maps, when turned on, loads its own; see GOOGLE_MAPS_SCRIPT). Inter used to come from Google — a stylesheet from
  // fonts.googleapis.com and the font files from fonts.gstatic.com — and both
  // had to be allowed here for it to load at all. The font is vendored into the
  // build now (see index.html), so the allowances are not merely unused: leaving
  // them would keep a door open onto two origins this product no longer talks
  // to, and a NSW council's procurement is entitled to be told there are none.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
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
    // Generated, and never cached, for the same reason as the config above: it
    // carries the council's name and colour, and a stale copy pinned to a
    // taskbar would keep showing the old one long after brand.json changed.
    if (urlPath === MANIFEST_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(MANIFEST_JSON);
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

/* Bind address. THE STAFF WEBSITE DEFAULTS TO LOOPBACK, and that is the
 * important word in this file.
 *
 * It used to default to '0.0.0.0', with only Start-Secure.bat setting
 * HOST=127.0.0.1. On the plain documented Start.bat path that put the STAFF
 * SIGN-IN PAGE on every interface of the council's PC, so anybody on the
 * corporate LAN or the guest wifi could load it. They still needed a staff
 * password, and the API rate-limits and locks out, so it was exposure rather
 * than access. It is still the wrong default: the standing rule on this product
 * is that a resident must never reach the staff interface, and "they would need
 * a password" is an argument about how hard it is, not about whether they can
 * knock.
 *
 * The staff app is used ON the council's PC, so loopback costs that use nothing.
 * A council that genuinely wants it on the LAN (a second officer's desk, a
 * terminal server) sets HOST explicitly, which is the right way round: the
 * wide-open case is now a decision somebody takes rather than what happens when
 * nobody thinks about it.
 *
 * NOT changed for the API, deliberately, and the difference is the point. The
 * resident PWA is meant to be opened from a resident's phone on the LAN, so the
 * API has to be reachable from it; what protects the API is that every one of
 * its routes refuses a resident token, which db/securitytest.js drives route by
 * route from the server's own manifest. The staff WEBSITE has no such reason. */
server.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  const b = brandSource.get();
  console.log('\n  ' + (b.councilName || 'LGERP') + ' website is running.');
  console.log('  Open your browser to:  http://localhost:' + PORT);
  // Printed because "the brand did not change" is otherwise indistinguishable
  // from "the server is the one you started an hour ago" — the same stale-server
  // confusion that has explained most of this product's "it is not working" —
  // and now also from "the server has an answer and it beat your file". The
  // banner names the winner of each part for exactly that reason.
  for (const line of brandSource.banner()) console.log(line);
  console.log('         The brand is set in the staff app under Administration → Council Identity → Brand.');
  // No brand.json means nobody has been TOLD the shape of it. Printing it here
  // costs four lines in a window that is open anyway and saves the one support
  // call this whole feature would otherwise generate.
  if (!BRAND_FILE_EXISTS) {
    console.log('  A brand.json next to this server is the offline fallback, used when the server cannot be reached:');
    console.log('    ' + BRAND_FILE);
    console.log('    { "colour": "#003b5c", "councilName": "Riverina Shire Council", "shortName": "Riverina" }');
    console.log('  Add "logo": "logo.png" after copying the image into ' + ROOT + '. Restart to apply.');
  }
  console.log('');
  console.log('  (Keep this window open. The server must also be running.)\n');
  // AFTER listen(), deliberately: nothing about the brand may delay the port
  // opening. See the header of brand-source.cjs.
  brandSource.start();
});
