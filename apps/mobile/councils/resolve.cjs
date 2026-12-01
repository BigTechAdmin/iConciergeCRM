/* =============================================================================
 * LGERP — one app per council: the manifest, the validator, and the resolver.
 *
 * ---- THE DECISION THIS FILE IMPLEMENTS --------------------------------------
 * NATIVE-APP.md left one question open, and it has now been answered: it is ONE
 * APP PER COUNCIL. A resident searching the App Store for their council finds
 * "Armidale Regional Council", under the council's own developer account, in the
 * council's own colour, with the council's own icon. Not "LGERP", and not one
 * app with a council picker on first run.
 *
 * That decision costs something specific and it is worth naming: ONE BUG FIX
 * BECOMES N STORE SUBMISSIONS AND N REVIEWS. The only defence against that is
 * that cutting a council's build must never be a checklist a person follows.
 * Everything that differs between councils lives in ONE JSON file per council in
 * this folder, and everything else is computed. If you find yourself editing
 * app.config.ts to onboard a council, something has gone wrong here.
 *
 * ---- WHERE THE API ADDRESS COMES FROM, AND WHY IT IS THE HARD PART ----------
 * `src/apiBase.ts` resolves the API address when the app RUNS, from the page it
 * was served by. That design exists because the address could not be a build
 * constant. In a native binary it HAS to be one — there is no page host to ask —
 * and that reintroduces the exact trap apiBase.ts was written to escape:
 *
 *     the council changes their domain, or moves to a different provider, and
 *     every resident's app stops working until a NEW BINARY clears review.
 *
 * Three things push back on that, in this order:
 *
 *   1. WHAT IS BAKED IS A NAME, NOT AN ADDRESS. `api.url` on a store build is
 *      required to be `https://` plus a hostname the COUNCIL controls — no IP
 *      address, no port, no `localhost`. DNS is then the indirection: moving
 *      hosts, providers or data centres is a DNS change and a certificate, and
 *      the app never notices. This is enforced below and it is the single most
 *      valuable line in this file, because it converts the common case — "we
 *      have moved the server" — from a store submission into a CNAME.
 *
 *   2. A BOOTSTRAP DOCUMENT. `api.configUrl` names a small JSON document that
 *      the app can re-read its CURRENT api address out of. It is meant to live
 *      on the council's most durable name — usually their main website, NOT the
 *      ERP host — precisely so that it still answers on the day the ERP host is
 *      the thing that changed. Its shape is the same `{ apiUrl, councilCode }`
 *      object `serve.cjs` already injects into the PWA as `window.__LGERP__`, so
 *      there is one contract, not two.
 *
 *   3. A NAMED FAILURE, NEVER A SPINNER. `support.phone` / `support.url` are
 *      baked in so that an app which cannot reach its API can say WHICH council
 *      it is, WHICH address it tried and WHO to ring, instead of spinning. A
 *      resident can read that to a help desk and a help desk can act on it.
 *      A store build is refused below if it has no support contact at all.
 *
 * What is left after all three is the case where a council loses the domain
 * itself with no notice. That one genuinely needs a new build, and NATIVE-RELEASE.md
 * says so rather than pretending otherwise.
 *
 * ---- HOW TO ADD A COUNCIL ---------------------------------------------------
 *     cp TEMPLATE.json ARMIDALE.json     # then fill it in — see README.md
 *     node councils/build.cjs prepare --council ARMIDALE
 *
 * ===========================================================================*/
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const REPO_MOBILE = path.join(DIR, '..');

/** Where generated native assets land. Build output: gitignored, never packaged. */
const BUILD_DIR = path.join(REPO_MOBILE, 'native-build');

/**
 * The product's own colour, copied from src/brand.ts's DEFAULT_BRAND, and the
 * luminance ceiling copied from its MAX_BRAND_LUMINANCE.
 *
 * Copied rather than imported because brand.ts is TypeScript compiled by Metro
 * and this file is plain Node run by the build tooling — the same reason
 * brand.ts is itself copied into three trees. db/nativeapptest.js fails the
 * build if these two values ever stop matching brand.ts, which is the only thing
 * that makes copying safe.
 */
const DEFAULT_BRAND = '#0b5e56';
const MAX_BRAND_LUMINANCE = 0.1833;

/** The one manifest that is not a council: the product's own default build. */
const DEFAULT_CODE = 'DEMO';

/* ---- colour arithmetic (the three lines of brand.ts this file needs) ------ */
const srgbToLin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
function parseHex(hex) {
  let h = String(hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
const relLum = (rgb) => { const [r, g, b] = rgb.map(srgbToLin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const l1 = relLum(a), l2 = relLum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const toHex = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/** Darken towards black, keeping the hue, until the luminance gate passes. */
function correctBrand(rgb) {
  let c = rgb.slice();
  for (let i = 0; i < 60 && relLum(c) > MAX_BRAND_LUMINANCE; i++) c = c.map((v) => v * 0.94);
  return toHex(c);
}

/* ---- the manifest shape ---------------------------------------------------
 * Declared here rather than in a schema file so that the shape and the reason
 * for each field sit in the same place as the code that enforces them. Unknown
 * keys are REFUSED: a manifest is filled in by hand, by a person who will not
 * read this file, and a typo that is silently ignored is a council shipped with
 * the wrong bundle identifier. */
const SHAPE = {
  code: 'string',
  distribution: 'string',
  // Free text, for the operational facts that belong beside the settings rather
  // than in somebody's inbox: who holds the Apple account, when the certificate
  // was last renewed, which contact at the council signs off a release.
  notes: 'string|null',
  council: { name: 'string', shortName: 'string', state: 'string' },
  app: {
    displayName: 'string', storeName: 'string', slug: 'string', scheme: 'string',
    version: 'string', iosBundleIdentifier: 'string', androidPackage: 'string',
  },
  api: { url: 'string', configUrl: 'string|null', councilCode: 'string' },
  brand: { colour: 'string', logo: 'string|null' },
  support: { phone: 'string|null', url: 'string|null', email: 'string|null' },
  store: {
    expoOwner: 'string|null', easProjectId: 'string|null', appleTeamId: 'string|null',
    appStoreConnectAppId: 'string|null', googlePlayServiceAccountKeyPath: 'string|null',
    privacyPolicyUrl: 'string|null',
  },
};

/** Segments an Android package may not use, because they are Java keywords. */
const JAVA_KEYWORDS = new Set(['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while']);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Every council code that has a manifest in this folder, sorted. */
function list() {
  return fs.readdirSync(DIR)
    .filter((f) => /^[A-Z][A-Z0-9_]*\.json$/.test(f) && f !== 'TEMPLATE.json')
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

/** Read and parse one manifest. Throws with the file named if it is not JSON. */
function readManifest(code) {
  const file = path.join(DIR, `${code}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`There is no manifest for council "${code}". Expected ${path.relative(REPO_MOBILE, file)}. The councils with a manifest are: ${list().join(', ') || '(none)'}.`);
  }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw new Error(`${code}.json is not valid JSON: ${e.message}. A trailing comma is the usual cause — JSON does not allow one.`);
  }
  return raw;
}

/* ---- validation -----------------------------------------------------------
 * Errors BLOCK a build. Warnings are printed and counted, because they describe
 * something that will work and should not: a store name that will be truncated
 * on a home screen, a bootstrap document parked on the very host it exists to
 * survive the loss of. */
function validateShape(m, errors, code) {
  const walk = (shape, value, prefix) => {
    for (const key of Object.keys(value || {})) {
      if (!(key in shape)) {
        errors.push(`${code}: unknown field "${prefix}${key}". Manifests refuse fields they do not know, because a typo that is silently ignored ships a council with the wrong setting. The fields here are: ${Object.keys(shape).join(', ')}.`);
      }
    }
    for (const [key, spec] of Object.entries(shape)) {
      const v = (value || {})[key];
      const at = `${prefix}${key}`;
      if (typeof spec === 'object') {
        if (v === undefined || v === null || typeof v !== 'object' || Array.isArray(v)) {
          errors.push(`${code}: "${at}" is missing. It must be an object with: ${Object.keys(spec).join(', ')}.`);
        } else walk(spec, v, `${at}.`);
        continue;
      }
      const nullable = spec.includes('|null');
      if (v === undefined) { errors.push(`${code}: "${at}" is missing.${nullable ? ' Use null if it does not apply yet — leaving it out is not the same as saying "not yet".' : ''}`); continue; }
      if (v === null) { if (!nullable) errors.push(`${code}: "${at}" must have a value; null is not allowed here.`); continue; }
      if (typeof v !== 'string') errors.push(`${code}: "${at}" must be a string (or null), not ${Array.isArray(v) ? 'a list' : typeof v}.`);
    }
  };
  walk(SHAPE, m, '');
}

/**
 * Validate one manifest on its own. Cross-manifest rules (uniqueness) are in
 * validateAll, because they are not properties of a single file.
 */
function validateOne(code, m, { errors, warnings }) {
  validateShape(m, errors, code);
  if (errors.length) return;                                   // shape first; the rest would cascade

  const store = m.distribution === 'store';
  if (!['store', 'internal'].includes(m.distribution)) {
    errors.push(`${code}: "distribution" must be "store" or "internal". "store" means this binary goes to the App Store and Google Play under the council's own developer account, and every rule below applies to it. "internal" is for the product's own default build and for anything that never leaves a test device.`);
    return;
  }
  if (m.code !== code) errors.push(`${code}: the "code" field says "${m.code}" but the file is ${code}.json. They must match — the file name is what selects the council.`);
  if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(m.code)) errors.push(`${code}: "code" must be 2–16 characters of A–Z, 0–9 and underscore, starting with a letter. It is the same council code the API knows.`);

  /* --- identity, and the lengths the stores actually enforce --------------- */
  const dn = m.app.displayName.trim();
  const sn = m.app.storeName.trim();
  if (!dn) errors.push(`${code}: "app.displayName" is empty. It is the name under the icon on the resident's home screen.`);
  if (dn.length > 15) errors.push(`${code}: "app.displayName" is ${dn.length} characters ("${dn}"). iOS shows about 12 before it truncates with an ellipsis, so anything over 15 is a name no resident will ever read in full. Use the short form — "Armidale Council", not "Armidale Regional Council".`);
  else if (store && dn.length > 12) warnings.push(`${code}: "app.displayName" is ${dn.length} characters ("${dn}") and iOS will truncate it on the home screen at about 12. It will still install and work.`);
  if (!sn) errors.push(`${code}: "app.storeName" is empty. It is the title of the App Store and Google Play listing.`);
  if (sn.length > 30) errors.push(`${code}: "app.storeName" is ${sn.length} characters ("${sn}"). Both the App Store and Google Play cap a listing title at 30 and REJECT the submission — which is a rejection discovered after a two-day review rather than here.`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(m.app.slug)) errors.push(`${code}: "app.slug" must be lowercase letters, digits and hyphens (it is the Expo project slug), not "${m.app.slug}".`);
  if (!/^[a-z][a-z0-9.+-]{3,}$/.test(m.app.scheme)) errors.push(`${code}: "app.scheme" must be at least 4 characters of lowercase letters, digits, +, - or . starting with a letter, not "${m.app.scheme}". It is the URL scheme that opens this app from a link, and a short generic one is a scheme another app can claim.`);
  if (!/^\d+\.\d+\.\d+$/.test(m.app.version)) errors.push(`${code}: "app.version" must look like 1.0.0 (three numbers), not "${m.app.version}". Both stores order releases by it.`);

  for (const [field, value] of [['app.iosBundleIdentifier', m.app.iosBundleIdentifier], ['app.androidPackage', m.app.androidPackage]]) {
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/.test(value)) {
      errors.push(`${code}: "${field}" must be at least three dot-separated lowercase segments, each starting with a letter — for example au.gov.nsw.armidale.resident. "${value}" is not. This value CANNOT BE CHANGED after the first submission: it is the identity of the app on every phone that installs it, and a different one is a different app that no existing resident is upgraded to.`);
    }
  }
  const badSegment = m.app.androidPackage.split('.').find((s) => JAVA_KEYWORDS.has(s));
  if (badSegment) errors.push(`${code}: "app.androidPackage" contains the segment "${badSegment}", which is a Java keyword. The Android build fails on it, several minutes into a cloud build, with an error that names a generated file rather than this one.`);

  /* --- the API address: the whole argument in the header, enforced --------- */
  const url = m.api.url.trim();
  if (!url) {
    errors.push(`${code}: "api.url" is empty. A native app has no page host to work its API address out from, so this is the only thing it has.`);
  } else {
    let u = null;
    try { u = new URL(url); } catch { errors.push(`${code}: "api.url" is not a URL: "${url}".`); }
    if (u && store) {
      if (u.protocol !== 'https:') errors.push(`${code}: "api.url" is ${u.protocol}//. A store build must be https: both stores block plaintext traffic by default (App Transport Security on iOS, cleartext-traffic off on Android), so an http:// address does not fail visibly — the requests are simply refused by the operating system.`);
      if (u.port) errors.push(`${code}: "api.url" names a port (:${u.port}). Put the API behind 443 on a name the council controls. A port is a deployment detail baked into a binary that needs a store review to change, and it is exactly the kind of detail that changes.`);
      if (u.hostname === 'localhost' || IPV4.test(u.hostname) || u.hostname.includes(':')) {
        errors.push(`${code}: "api.url" is an IP address or localhost ("${u.hostname}"). Bake a NAME, never an address. A hostname the council controls means moving the server is a DNS change; an IP address in a store binary means a store submission and a two-day review every time anything moves.`);
      } else if (!u.hostname.includes('.')) {
        errors.push(`${code}: "api.url" host "${u.hostname}" is not a fully-qualified name. A resident's phone is not on the council's network and cannot resolve a short name.`);
      }
    }
  }

  const cfg = (m.api.configUrl || '').trim();
  if (store && !cfg) {
    errors.push(`${code}: "api.configUrl" is missing. It is the small JSON document the app re-reads its CURRENT api address from — the one thing that lets this council move their API without a new build clearing store review. If you genuinely do not want one, this is the field to argue about, not to leave blank.`);
  } else if (cfg) {
    let c = null;
    try { c = new URL(cfg); } catch { errors.push(`${code}: "api.configUrl" is not a URL: "${cfg}".`); }
    if (c && store) {
      if (c.protocol !== 'https:') errors.push(`${code}: "api.configUrl" must be https — it can re-point the app at a different server, so it is the last thing that should be readable or rewritable on the wire.`);
      try {
        if (c.hostname === new URL(url).hostname) {
          warnings.push(`${code}: "api.configUrl" is on the same host as "api.url" (${c.hostname}). It exists to survive that host changing, and on the same host it cannot. Put it on the council's most durable name — normally their main website.`);
        }
      } catch { /* api.url already reported */ }
    }
  }
  if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(m.api.councilCode)) errors.push(`${code}: "api.councilCode" must be the council code the API knows (A–Z, 0–9, underscore) — it is sent as the X-Council-Code header on every request.`);

  /* --- the brand colour, against the same gate the product enforces -------- */
  const rgb = parseHex(m.brand.colour);
  if (!rgb) {
    errors.push(`${code}: "brand.colour" is not a colour: "${m.brand.colour}". It must be a six-digit hex triplet such as #5b2338.`);
  } else if (relLum(rgb) > MAX_BRAND_LUMINANCE) {
    errors.push(`${code}: "brand.colour" ${m.brand.colour} is too light to carry white text (relative luminance ${relLum(rgb).toFixed(4)}, ceiling ${MAX_BRAND_LUMINANCE}). It goes straight into the splash screen and the Android adaptive icon background UNCORRECTED — nothing in a platform manifest runs through brand.ts's gate — so a resident would get white-on-pale and the App Store accessibility guidance would be right to object. ${toHex(rgb)} corrected is ${correctBrand(rgb)}; use that, or pick a darker tone of the same hue.`);
  }

  /* --- the council's own name --------------------------------------------- */
  if (store && !m.council.name.trim()) {
    errors.push(`${code}: "council.name" is empty. A store build IS a council — their name is on the sign-in screen, the home screen and the About screen, and "your council" is what a build shows when nobody has said.`);
  }
  if (store && !m.council.shortName.trim()) warnings.push(`${code}: "council.shortName" is empty; the long name will be used everywhere it appears, including places designed for a short one.`);

  /* --- somebody to ring when the address is wrong -------------------------- */
  if (store && !(m.support.phone || m.support.url || m.support.email)) {
    errors.push(`${code}: "support" has no phone, url or email. This is what an app that cannot reach its API puts on the screen instead of a spinner — "we cannot reach Armidale Regional Council at resident.armidale.nsw.gov.au; call 02 6770 3600". Without one, a stale address is an app that silently does nothing and a help desk with nothing to work from.`);
  }
  if (store && !(m.store.privacyPolicyUrl || '').trim()) {
    errors.push(`${code}: "store.privacyPolicyUrl" is missing. Both stores REQUIRE a privacy policy at a publicly reachable URL before they will accept a submission. It is the council's policy at the council's address — see NATIVE-RELEASE.md, which also notes that this is the one genuinely public thing this product needs.`);
  }
  for (const [field, value] of Object.entries(m.store)) {
    if (typeof value === 'string' && /BEGIN [A-Z ]*PRIVATE KEY|"private_key"/.test(value)) {
      errors.push(`${code}: "store.${field}" looks like it contains a private key. These manifests are checked in and packaged. Store the key outside the repository and put its PATH here.`);
    }
  }

  /* --- the logo, if they supplied one -------------------------------------- */
  const logo = (m.brand.logo || '').trim();
  if (logo) {
    if (path.isAbsolute(logo) || logo.split(/[\\/]/).includes('..')) {
      errors.push(`${code}: "brand.logo" must be a path inside this folder, such as "logos/armidale.png", not "${logo}".`);
    } else {
      const file = path.join(DIR, logo);
      if (!fs.existsSync(file)) {
        errors.push(`${code}: "brand.logo" names ${logo}, which is not there. Put the file at apps/mobile/councils/${logo}, or set brand.logo to null and the mark will be generated from brand.colour instead.`);
      } else {
        try {
          const { decodePng, meanInk, hasAlpha } = require('./png.cjs');
          const img = decodePng(fs.readFileSync(file), `${code}: "brand.logo" (${logo})`);
          const min = Math.min(img.width, img.height);
          const ratio = Math.max(img.width, img.height) / min;
          if (min < 256) errors.push(`${code}: "brand.logo" is ${img.width}x${img.height}. The iOS app icon is 1024x1024, so anything under 256 on its shorter side is visibly soft on a phone. Ask the council for the original artwork.`);
          else if (min < 512) warnings.push(`${code}: "brand.logo" is ${img.width}x${img.height}; 512 or more on the shorter side would be sharper at the 1024 iOS icon size.`);
          if (ratio > 3) errors.push(`${code}: "brand.logo" is ${img.width}x${img.height} — ${ratio.toFixed(1)} times wider than it is tall. An app icon is square, and a wordmark that long comes out unreadably small inside one. Ask for the crest or symbol on its own, without the words.`);
          const ink = meanInk(img.rgba);
          if (!ink) {
            errors.push(`${code}: "brand.logo" is entirely transparent — there is nothing in the file to draw.`);
          } else if (rgb) {
            const c = contrast(ink, rgb);
            if (c < 3) errors.push(`${code}: "brand.logo" averages ${toHex(ink)}, which is only ${c.toFixed(2)}:1 against the brand colour ${m.brand.colour} it will sit on. It will be close to invisible on the icon. Ask the council for the REVERSED version of their logo — most have one, usually white — or use a lighter tone of the brand.`);
          }
          if (!hasAlpha(img.rgba)) warnings.push(`${code}: "brand.logo" has no transparency, so it will appear as a solid rectangle inside the icon and inside Android's circular launcher mask rather than as a mark. A PNG with a transparent background is what you want.`);
        } catch (e) {
          errors.push(String(e.message || e));
        }
      }
    }
  }
}

/**
 * Validate every manifest in the folder, including the rules that only exist
 * BETWEEN manifests. A duplicate bundle identifier is the one that matters most:
 * two councils sharing one means the second submission is rejected by Apple, or
 * worse, accepted as an UPDATE that replaces the first council's app.
 */
function validateSet(loaded, errors = [], warnings = []) {
  for (const { code, manifest } of loaded) validateOne(code, manifest, { errors, warnings });
  const UNIQUE = [
    ['code', (m) => m.code, 'the council code'],
    ['app.slug', (m) => m.app && m.app.slug, 'the Expo project slug'],
    ['app.scheme', (m) => m.app && m.app.scheme, 'the URL scheme — two apps claiming one scheme means the phone decides which opens, and it will not be the one you meant'],
    ['app.iosBundleIdentifier', (m) => m.app && m.app.iosBundleIdentifier, 'the iOS bundle identifier — Apple treats a second app with the same one as an UPDATE to the first, which would replace one council\'s app with another\'s'],
    ['app.androidPackage', (m) => m.app && m.app.androidPackage, 'the Android package name — Google Play refuses the second submission outright'],
  ];
  for (const [field, get, why] of UNIQUE) {
    const seen = new Map();
    for (const { code, manifest } of loaded) {
      const v = get(manifest);
      if (!v) continue;
      if (!seen.has(v)) seen.set(v, []);
      seen.get(v).push(code);
    }
    for (const [v, codes2] of seen) {
      if (codes2.length > 1) errors.push(`${codes2.join(' and ')} both use "${field}" = "${v}". It must be unique: it is ${why}.`);
    }
  }

  /* --------------------------------------------------------------------------
   * api.councilCode is unique among STORE manifests only, and the difference is
   * the point rather than a loophole.
   *
   * The five fields above are app IDENTITY: a bundle identifier, a package name,
   * a URL scheme, a slug, a code. Two manifests sharing any of them is a defect
   * whatever the distribution, because Apple reads a repeated bundle identifier
   * as an update that REPLACES the first council's app, Google refuses the second
   * submission outright, and a phone with two apps claiming one scheme picks the
   * wrong one.
   *
   * api.councilCode is not identity, it is the TENANT the app talks to. Two
   * SHIPPED apps pointing at one council's data is a real fault: it means a
   * council's residents were handed two front doors to the same register, and
   * only one of them is the one anybody is maintaining.
   *
   * An INTERNAL build pointing at a tenant that a store build also serves is the
   * ordinary case and not a fault at all. It is how you put a council's own app
   * on a desk, against a laptop, before it goes anywhere near a store: same
   * tenant, its own bundle identifier, its own icon, never submitted. Refusing
   * that forced a person either to invent a tenant the API does not have, or to
   * relax the rule in a hurry with a worse reason than this one.
   * ------------------------------------------------------------------------ */
  const tenants = new Map();
  for (const { code, manifest } of loaded) {
    if (!manifest.api || !manifest.api.councilCode) continue;
    if (manifest.distribution !== 'store') continue;
    const v = manifest.api.councilCode;
    if (!tenants.has(v)) tenants.set(v, []);
    tenants.get(v).push(code);
  }
  for (const [v, codes2] of tenants) {
    if (codes2.length > 1) {
      errors.push(`${codes2.join(' and ')} are both STORE builds and both use "api.councilCode" = "${v}". It must be unique among store builds: it is the X-Council-Code the app sends, so two shipped apps would be two front doors to one council's register. An internal build may share a tenant with a store build, which is what an internal build is for.`);
    }
  }
  const storeCount = loaded.filter((l) => l.manifest.distribution === 'store').length;
  return { errors, warnings, councils: loaded, storeCount };
}

/** Validate every manifest on disk. Separated from validateSet so that a test
 *  can put a deliberately-broken manifest through the SAME rules without
 *  writing a file into a folder the product reads. */
function validateAll(codes = list()) {
  const errors = [], loaded = [];
  for (const code of codes) {
    try { loaded.push({ code, manifest: readManifest(code) }); }
    catch (e) { errors.push(String(e.message || e)); }
  }
  return validateSet(loaded, errors);
}

/* ---- resolution -----------------------------------------------------------
 * What app.config.ts actually spreads into the Expo config. */

/** Which council this build is for. `LGERP_COUNCIL_APP` selects it; DEMO is the
 *  product's own default build, which is what the PWA export is. */
function selectedCode(env = process.env) {
  return (env.LGERP_COUNCIL_APP || '').trim() || DEFAULT_CODE;
}

/** The generated-asset directory for a council. */
const assetDir = (code) => path.join(BUILD_DIR, code, 'assets');

/** The four native assets, by the names make-assets.cjs writes them under. */
const ASSET_FILES = {
  icon: 'icon.png',
  adaptiveIcon: 'adaptive-icon.png',
  splash: 'splash.png',
  notificationIcon: 'notification-icon.png',
};

/* =============================================================================
 * THE PATHS HANDED TO THE CONFIG ARE RELATIVE TO THE PROJECT, NOT ABSOLUTE.
 *
 * `dir` stays absolute, because make-assets.cjs writes files through it and the
 * checks below ask the filesystem whether they are there. What goes INTO the
 * Expo config does not, and the reason is that the config is compiled into a
 * shipped artefact.
 *
 * Absolute here meant the exported resident PWA carried, inside its JavaScript
 * bundle, the full path of the machine that built it:
 *
 *     "icon":"/root/lgerp/apps/mobile/native-build/DEMO/assets/icon.png"
 *
 * Three things are wrong with that and only the first is cosmetic. It tells
 * anybody who opens the bundle how the supplier's build machine is laid out. It
 * is a path that cannot exist on the council's PC, so it is a dead reference
 * either way. And it made the package check that guards the resident app's
 * assets read a native icon as a MISSING EXPORTED ASSET and refuse to build the
 * deliverable, because "…/assets/icon.png" contains "assets/icon.png" and that
 * is exactly the shape of an exported asset reference.
 *
 * Expo resolves a relative config path against the project root, so prebuild
 * still finds the same file for a native build. See package.sh for the other
 * half of this, which is the check learning to tell a path that merely CONTAINS
 * "assets/" from one that starts with it.
 * ===========================================================================*/
function assetsFor(code) {
  const dir = assetDir(code);
  const out = { dir, present: true };
  for (const [key, name] of Object.entries(ASSET_FILES)) {
    const p = path.join(dir, name);
    out[key] = './' + path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/');
    if (!fs.existsSync(p)) out.present = false;
  }
  return out;
}

/**
 * Resolve one council into the values a build needs.
 *
 * The four LGERP_* environment variables that already exist keep working and
 * still WIN over the manifest, because the launchers, the PowerShell and half
 * the documentation set them, and because pointing a development build at a
 * laptop is exactly what they are for. `build.cjs` refuses to prepare a STORE
 * build while any of them is set, so the override cannot silently follow a
 * binary into the App Store.
 */
function resolve(code = selectedCode(), env = process.env) {
  const m = readManifest(code);
  const envColour = (env.LGERP_BRAND_COLOUR || env.LGERP_BRAND_COLOR || '').trim();
  const colour = (/^#[0-9a-fA-F]{6}$/.test(envColour) ? envColour : '') || m.brand.colour;
  const councilName = (env.LGERP_COUNCIL_NAME || '').trim() || (m.council.name || '').trim();
  return {
    code,
    distribution: m.distribution,
    manifest: m,
    name: m.app.displayName,
    storeName: m.app.storeName,
    slug: m.app.slug,
    scheme: m.app.scheme,
    version: m.app.version,
    iosBundleIdentifier: m.app.iosBundleIdentifier,
    androidPackage: m.app.androidPackage,
    colour,
    councilName,
    apiUrl: (env.LGERP_API_URL || '').trim() || m.api.url,
    councilCode: (env.LGERP_COUNCIL || '').trim() || m.api.councilCode,
    configUrl: (m.api.configUrl || '') || null,
    support: m.support,
    store: m.store,
    logo: (m.brand.logo || '') || null,
    assets: assetsFor(code),
  };
}

/**
 * The Expo config fragment for a council — everything the stores and the phone
 * see. app.config.ts spreads this and adds nothing council-specific of its own;
 * db/nativeapptest.js fails the build if it ever does.
 *
 * WHY THE ASSETS ARE CONDITIONAL. `expo export --platform web` — the PWA every
 * council actually runs — must keep producing byte-for-byte what it produces
 * today, and it runs with no council selected, against DEMO, with no generated
 * assets on disk. So the native asset fields are omitted when the files are not
 * there. That would be a silent default-Expo-icon trap for a real council, so a
 * `store` build with missing assets THROWS instead, naming the command to run.
 */
function expoConfig(code = selectedCode(), env = process.env) {
  const r = resolve(code, env);
  if (r.distribution === 'store') {
    /* Validate on the way into a STORE build, not just in the build script.
     * `eas build` evaluates this config on its own worker, where nothing else
     * we wrote is in the loop — so if the only validation lived in build.cjs, a
     * duplicate bundle identifier could still reach Apple by way of somebody
     * running `eas build` directly. It is deliberately NOT run for an internal
     * build: the PWA export goes through this same function, and one council's
     * typo must never be able to stop the product's own web build. */
    const { errors } = validateAll();
    if (errors.length) {
      throw new Error(`The council manifests do not validate, so no store build can be cut:\n\n  - ${errors.join('\n  - ')}\n`);
    }
  }
  if (r.distribution === 'store' && !r.assets.present) {
    throw new Error(`${code} is a store build and its native assets have not been generated. Run:\n\n    node councils/build.cjs prepare --council ${code}\n\nWithout them Expo silently substitutes its own icon and splash, and the first anyone would know is a reviewer looking at a screenshot of somebody else's logo.`);
  }
  /* ===========================================================================
   * WHAT THE PHONE ASKS THE RESIDENT, AND WHAT THE STORES ASK US.
   *
   * None of this matters to the PWA and all of it stops a store build dead.
   *
   * THE CAMERA AND THE PHOTO LIBRARY. The first thing a resident does in this
   * app is photograph a pothole: util/image.ts calls launchCameraAsync and
   * launchImageLibraryAsync, and the intake screen offers the camera FIRST,
   * deliberately, because a resident standing over the pothole should not have
   * to find "Take Photo" inside a picker. On iOS, calling either of those
   * without a usage string in Info.plist does not fail politely — the system
   * kills the process. So the app would install, sign in, and crash on the one
   * action it exists for, and App Review would find it in the first minute.
   *
   * The strings are written for the RESIDENT reading a system alert, not for
   * the reviewer: they say what is taken, who gets it and what else it is used
   * for, in one sentence, and they name the council because an alert that says
   * "Resident" is an alert nobody recognises. Apple rejects a generic string
   * ("This app needs camera access") under guideline 5.1.1.
   *
   * THE MICROPHONE IS REFUSED, EXPLICITLY. expo-image-picker's config plugin
   * writes NSMicrophoneUsageDescription by default, because the same picker can
   * record video. This app never records anything. Passing `false` removes the
   * key, which is worth doing for its own sake and also removes a question at
   * review and a line on the App Store privacy label that we would have to
   * answer "no" to anyway.
   *
   * THE ENCRYPTION DECLARATION. Every single submission to App Store Connect
   * is held until somebody answers "does your app use encryption". This app
   * uses HTTPS and the platform keychain and nothing else, which is the exempt
   * case, and `usesNonExemptEncryption: false` is how that is said once in the
   * build instead of by hand on every release. Getting it wrong in the other
   * direction is a French export declaration and a lot of waiting.
   *
   * ANDROID PERMISSIONS ARE AN ALLOW-LIST. Expo's default is a generous set
   * drawn from everything any installed module might want, and every extra one
   * is a line in the Play Console's Data Safety form and a sentence in the
   * install dialog. These five are the ones this app actually uses. The two
   * blocked ones are the ones expo-image-picker brings along for the video
   * recording we do not do and the legacy storage access we do not need:
   * Android 13 replaced READ_EXTERNAL_STORAGE with READ_MEDIA_IMAGES, and
   * asking for the old one now gets the app flagged rather than permitted.
   * ========================================================================= */
  /* The FULL name, not the short one. This is read in a system alert by
     somebody deciding whether to hand over their camera, and "Armidale" is a
     town while "Armidale Regional Council" is the organisation asking. DEMO
     carries no name on purpose (see its manifest), so the product's own build
     says "the council", which is also the right wording for a development
     build that is not any council's. */
  const who = r.councilName || (r.manifest.council.shortName || '').trim() || 'the council';
  const cameraPermission = `Take a photo of what you are reporting so that ${who} can see it. The photo is attached to your request and is not used for anything else.`;
  const photosPermission = `Choose a photo to attach to a request you are making to ${who}. Only the photo you pick is sent.`;
  const cfg = {
    name: r.name,
    slug: r.slug,
    scheme: r.scheme,
    version: r.version,
    orientation: 'portrait',
    userInterfaceStyle: 'light',
    primaryColor: r.colour,
    splash: { backgroundColor: r.colour, resizeMode: 'contain' },
    assetBundlePatterns: ['**/*'],
    ios: {
      supportsTablet: true,
      bundleIdentifier: r.iosBundleIdentifier,
      config: { usesNonExemptEncryption: false },
      /* Written here as well as handed to the expo-image-picker plugin below.
         The plugin is what prebuild acts on; these are what the config says it
         asked for, and they are what `eas build` shows in its own summary. One
         value, two consumers, exactly as the notification icon is done. */
      infoPlist: {
        NSCameraUsageDescription: cameraPermission,
        NSPhotoLibraryUsageDescription: photosPermission,
      },
    },
    android: {
      package: r.androidPackage,
      adaptiveIcon: { backgroundColor: r.colour },
      permissions: ['android.permission.INTERNET', 'android.permission.CAMERA',
        'android.permission.READ_MEDIA_IMAGES', 'android.permission.POST_NOTIFICATIONS',
        'android.permission.VIBRATE'],
      blockedPermissions: ['android.permission.RECORD_AUDIO',
        'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE'],
    },
    plugins: [
      ['expo-image-picker', { cameraPermission, photosPermission, microphonePermission: false }],
    ],
    extra: {
      apiUrl: r.apiUrl,
      councilCode: r.councilCode,
      // Baked, and overridden at run time by /lgerp-config.js on the web build.
      // The colour is passed through UNCORRECTED — brand.ts's gate runs in
      // theme.ts, so the correction happens in exactly one place.
      //
      // The product's OWN colour is baked as '' rather than as itself, because
      // src/config.ts already falls back to DEFAULT_BRAND: the two values behave
      // identically, and '' is what the web bundle has always contained. Baking
      // #0b5e56 here would change the exported PWA bundle for no behavioural
      // difference at all. db/nativeapptest.js pins this.
      brandColour: r.colour === DEFAULT_BRAND ? '' : r.colour,
      councilName: r.councilName,
    },
  };
  /* The two native-only keys are added only when there is something in them,
   * for the same reason brandColour is: `extra` is the ONE part of this config
   * that is compiled into the JavaScript bundle, so a key added here changes the
   * exported PWA even when its value means nothing. A store build always has
   * both — validateOne refuses one that does not — so nothing is lost by
   * leaving them out of a build that has neither. */
  if (r.configUrl) cfg.extra.configUrl = r.configUrl;
  const support = Object.fromEntries(Object.entries(r.support).filter(([, v]) => v));
  if (Object.keys(support).length) cfg.extra.support = support;
  /* WHICH OF APPLE'S TWO PUSH SERVICES THIS BINARY BELONGS TO.
   *
   * `apsMode` is handed to the expo-notifications config plugin below, which is
   * what writes the `aps-environment` entitlement, and the same decision is
   * baked into `extra` in the vocabulary the council's server speaks
   * ('sandbox' / 'production'; see apps/api/src/push/apns.ts). One value, two
   * consumers: the token the phone is issued cannot disagree with the
   * environment the registration claims, because the entitlement came from the
   * same line. src/startup/nativeNotifications.ts reads it back and says what
   * it falls back to when nothing was baked.
   *
   * Keyed off `distribution` and not off the generated assets, because a store
   * build is exactly the thing that must not go to Apple with a development
   * entitlement, and because DEMO is permanently 'internal' (nativeapptest.js
   * fails the build if it is not), which is what keeps this key out of the four
   * that are compiled into the exported PWA. */
  const apsMode = r.distribution === 'store' ? 'production' : 'development';
  if (r.distribution === 'store') cfg.extra.pushEnvironment = 'production';
  if (r.assets.present) {
    cfg.icon = r.assets.icon;
    cfg.splash.image = r.assets.splash;
    cfg.android.adaptiveIcon.foregroundImage = r.assets.adaptiveIcon;
    /* THE NOTIFICATION ICON, which is the one asset with a visible failure mode
     * if it is generated and then not wired up.
     *
     * Android draws a push notification's small icon as a SILHOUETTE: every
     * non-transparent pixel is repainted in the tint colour, whatever colour it
     * was. With nothing configured it falls back to the app icon, which is a
     * full-colour tile, and the resident gets the well-known white blob in the
     * status bar on every notice the council sends. make-assets.cjs has been
     * drawing the right thing (96px, white, mark only, on transparency) since
     * the asset set was written; this is the line that uses it.
     *
     * `notification` is the config field, and the plugin entry is what makes
     * prebuild act on it: expo-notifications' plugin reads `icon`/`color` from
     * its own props or falls back to this same field, copies the icon into the
     * Android drawable set at every density, writes the tint as a colour
     * resource, and sets the `aps-environment` entitlement on iOS. Both are here
     * so there is one source for the value and one place that consumes it.
     *
     * Conditional on the assets existing for the same reason the icon and splash
     * are: `expo export --platform web` runs against DEMO with nothing
     * generated, and the exported PWA must not move. */
    cfg.notification = { icon: r.assets.notificationIcon, color: r.colour };
    cfg.plugins = [
      ...(Array.isArray(cfg.plugins) ? cfg.plugins : []),
      ['expo-notifications', { icon: r.assets.notificationIcon, color: r.colour, mode: apsMode }],
    ];
  }
  if (r.store.expoOwner) cfg.owner = r.store.expoOwner;
  if (r.store.easProjectId) cfg.extra.eas = { projectId: r.store.easProjectId };
  return cfg;
}

module.exports = {
  DIR, BUILD_DIR, DEFAULT_CODE, DEFAULT_BRAND, MAX_BRAND_LUMINANCE, ASSET_FILES, SHAPE,
  list, readManifest, validateAll, validateSet, validateOne, resolve, expoConfig, selectedCode, assetDir, assetsFor,
  parseHex, relLum, contrast, correctBrand, toHex,
};
