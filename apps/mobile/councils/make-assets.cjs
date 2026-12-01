/* =============================================================================
 * LGERP — the native asset set, cut per council, in plain Node.
 *
 * ---- WHY THIS EXISTS AT ALL -------------------------------------------------
 * One app per council means N icons, N adaptive icons and N splash screens, and
 * "open the design tool and export four sizes" is a step a person does, which
 * means it is a step a person does WRONGLY on the tenth council at five o'clock
 * on a Friday. Everything here is computed from the council's manifest, so the
 * assets cannot disagree with the colour the app paints or the logo the council
 * sent, and re-cutting them is free.
 *
 * pwa/icon-render.cjs already draws the mark from a colour, dependency-free, and
 * this is its native counterpart: same geometry, same renderer, Apple's and
 * Google's sizes instead of the web's. png.cjs adds the other half — READING a
 * PNG — so a council that has artwork gets their artwork.
 *
 * ---- THE FOUR FILES, AND WHY EACH IS SHAPED THE WAY IT IS -------------------
 *
 *   icon.png  1024x1024, FULLY OPAQUE, no rounding.
 *       Apple rejects an app icon containing an alpha channel, and rounds the
 *       corners itself — an icon that arrives pre-rounded gets rounded twice and
 *       ends up with pale corners. So this one is flattened onto the brand
 *       colour and drawn square. Expo derives every smaller iOS size from it.
 *
 *   adaptive-icon.png  1024x1024, TRANSPARENT, mark only.
 *       Android's adaptive icon is two layers: this foreground over a
 *       `backgroundColor` the launcher scales and animates independently. The
 *       foreground must therefore carry NO background of its own, or the council
 *       gets a square sitting inside the launcher's circle. Android also only
 *       guarantees the centre 66% survives the mask, so the mark is drawn at 45%
 *       of the canvas — well inside it, on every launcher shape there is.
 *
 *   splash.png  1024x1024, TRANSPARENT, mark only.
 *       app.config.ts sets `splash.resizeMode: 'contain'` over the brand colour,
 *       so this is composited onto a full-screen field of the council's colour.
 *       Again: no tile of our own, or there is a visible square in the middle of
 *       the launch screen on every device whose aspect ratio is not 1:1.
 *
 *   notification-icon.png  96x96, TRANSPARENT, mark only, white.
 *       Android draws a push notification's small icon as a SILHOUETTE: every
 *       non-transparent pixel is painted in the system's tint colour regardless
 *       of what colour it was. A full-colour icon here is the well-known "white
 *       blob in the status bar". Generated now, wired up by whoever lands native
 *       push — this file only draws it.
 *
 * ---- WHAT A COUNCIL WHO SENT ONLY A COLOUR GETS -----------------------------
 * The product's own mark — the ring, the building and the wifi arc — rendered in
 * THEIR colour, at each of the four shapes above. It is not a placeholder to be
 * replaced later: it is a real, consistent, correctly-masked icon set, and it is
 * what most councils will ship with.
 *
 * ---- WHAT A COUNCIL WHO SENT A LOGO GETS ------------------------------------
 * Their logo, scaled by its LONGER side (never stretched), centred, at the same
 * four shapes. resolve.cjs has already refused it if it is too small, too wide
 * or too close in colour to the brand it will sit on.
 *
 * Usage:  node councils/make-assets.cjs ARMIDALE [--out DIR]
 * ===========================================================================*/
'use strict';
const fs = require('fs');
const path = require('path');
const icons = require('../pwa/icon-render.cjs');
const { decodePng, solid, over, trim, fitCentred, flatten } = require('./png.cjs');
const councils = require('./resolve.cjs');

/** Sizes. The iOS/Android sources are 1024 because that is what both stores ask
 *  for and every smaller size is derived from it by the platform tooling. */
const ICON = 1024;
const NOTIFICATION = 96;

/**
 * How much of the canvas the mark occupies, per file.
 *
 * `icon` at 0.60 matches the apple-touch-icon in pwa/icon-render.cjs, which is
 * the same job on the same square. `adaptive` and `splash` are smaller because
 * neither is a full-bleed tile: Android masks the foreground down to its centre
 * 66%, and a splash mark that fills its own canvas looks enormous on a phone.
 */
const MARK = { icon: 0.60, adaptive: 0.52, splash: 0.42, notification: 0.62 };

/**
 * How much of its `markFrac` box the generated mark actually spans: the ring's
 * radius is 0.455 of it, so the mark is 0.91 wide. A supplied logo is fitted to
 * the same span rather than to the box, or every council with artwork would get
 * a mark visibly smaller than every council without one.
 */
const RING_SPAN = 0.91;

/** Read and decode the council's logo once, or null when they sent none. */
function loadLogo(resolved) {
  if (!resolved.logo) return null;
  const file = path.join(councils.DIR, resolved.logo);
  // Trimmed to its ink here, once, so every one of the four files below
  // centres the ARTWORK rather than the canvas the council exported it on.
  return trim(decodePng(fs.readFileSync(file), `${resolved.code}: brand.logo (${resolved.logo})`));
}

/** The mark, drawn on transparency at `size`, either from the logo or generated. */
function markLayer(size, markFrac, colour, logo) {
  if (logo) {
    const fitted = fitCentred(logo, Math.round(size * markFrac * RING_SPAN), size);
    return over(solid(size, null), size, fitted.rgba, fitted.w, fitted.h, fitted.x, fitted.y);
  }
  // `tile: false` is the mark on its own — see pwa/icon-render.cjs.
  return icons.renderRgba(size, { brand: icons.parseHex(colour), radiusFrac: 0, markFrac, tile: false });
}

/**
 * Cut the whole set for one council. Returns the files written.
 *
 * Everything is rewritten every time rather than skipped when present: these are
 * build outputs, the manifest they come from changes, and a stale icon that
 * survives a colour change is precisely the bug this whole folder exists to make
 * impossible.
 */
function generate(code, outDir = councils.assetDir(code)) {
  const r = councils.resolve(code, {});                        // manifest only — never the shell's env
  const rgb = icons.parseHex(r.colour);
  if (!rgb) throw new Error(`${code}: brand.colour "${r.colour}" is not a hex colour.`);
  const logo = loadLogo(r);
  fs.mkdirSync(outDir, { recursive: true });

  const written = [];
  const write = (name, rgba, w, h = w) => {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, icons.encodePng(rgba, w, h));
    written.push({ name, file, width: w, height: h, bytes: fs.statSync(file).size });
  };

  // iOS / store icon: mark over the brand colour, then FLATTENED. Apple rejects
  // an alpha channel outright, and "rejected" here means after the upload, from
  // App Store Connect, by email, hours later.
  write('icon.png', flatten(over(solid(ICON, rgb), ICON, markLayer(ICON, MARK.icon, r.colour, logo), ICON, ICON, 0, 0), ICON, rgb), ICON);

  // Android adaptive foreground and the splash: mark only, on transparency.
  write('adaptive-icon.png', markLayer(ICON, MARK.adaptive, r.colour, logo), ICON);
  write('splash.png', markLayer(ICON, MARK.splash, r.colour, logo), ICON);

  // The Android notification silhouette. Drawn from the GENERATED mark even when
  // the council supplied a logo: Android throws away the colour and keeps only
  // the shape, and a detailed crest reduced to a 24dp silhouette is a smudge.
  write('notification-icon.png',
    icons.renderRgba(NOTIFICATION, { brand: [255, 255, 255], radiusFrac: 0, markFrac: MARK.notification, tile: false }),
    NOTIFICATION);

  // A record of what these were cut from, so a folder of PNGs on somebody's disk
  // can still answer "which council, which colour, which build".
  const stamp = {
    council: code,
    generatedAt: new Date().toISOString(),
    brandColour: r.colour,
    logo: r.logo,
    source: r.logo ? 'the council’s supplied logo' : 'generated from the brand colour',
    files: written.map((w) => ({ name: w.name, width: w.width, height: w.height, bytes: w.bytes })),
  };
  fs.writeFileSync(path.join(outDir, 'assets.json'), JSON.stringify(stamp, null, 2) + '\n');
  return { outDir, written, stamp };
}

module.exports = { generate, MARK, ICON, NOTIFICATION, markLayer };

/* ---- command -------------------------------------------------------------- */
if (require.main === module) {
  const args = process.argv.slice(2);
  const code = args.find((a) => !a.startsWith('--'));
  const outFlag = args.indexOf('--out');
  if (!code) {
    console.error('Usage: node councils/make-assets.cjs <COUNCIL> [--out DIR]');
    console.error('Councils with a manifest: ' + councils.list().join(', '));
    process.exit(2);
  }
  try {
    const { outDir, written, stamp } = generate(code, outFlag > -1 ? args[outFlag + 1] : undefined);
    console.log(`${code}: ${stamp.source}, brand ${stamp.brandColour}`);
    for (const w of written) console.log(`  wrote ${path.relative(process.cwd(), w.file)}  ${w.width}x${w.height}  ${(w.bytes / 1024).toFixed(1)} kB`);
    console.log(`  ${path.relative(process.cwd(), outDir)}`);
  } catch (e) {
    console.error('\n' + String(e.message || e) + '\n');
    process.exit(1);
  }
}
