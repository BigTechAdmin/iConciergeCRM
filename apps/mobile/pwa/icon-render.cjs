/* =============================================================================
 * LGERP Resident — the app icon, drawn in the COUNCIL's colour, in plain Node.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 * make-icons.py generates the icon set from `BRAND = (0x0B,0x5E,0x56)` using
 * Pillow. That was fine while the teal was the product's own colour and the
 * icons were cut once by the vendor and checked in. It stopped being fine the
 * moment a council could choose their own colour, because:
 *
 *   * a council's LGERP install is a zip on a Windows PC with no Python, no pip
 *     and often no internet, so make-icons.py is a script they cannot run; and
 *   * the icon is one of the most brand-visible surfaces there is. It is the
 *     tile on the resident's home screen, the badge on every push notification,
 *     and the favicon in every browser tab. A council on navy whose residents
 *     install a teal app has not been branded.
 *
 * The honest answer had to be something a council can actually run. It turns out
 * they already run one thing: Node. serve.cjs IS Node — that is the whole reason
 * the resident app ships as a prebuilt bundle with a tiny static server. So the
 * generator is ported here, dependency-free, and serve.cjs calls it in memory on
 * the first request for each icon. Nothing is written to disk (a delivered
 * folder may be read-only, and a cached PNG is one more thing to go stale), and
 * if anything here throws, serve.cjs falls back to the shipped PNG. A slightly
 * wrong-coloured icon is a much better failure than a 404 where an icon was.
 *
 * ---- THE GEOMETRY IS THE SAME NUMBERS ---------------------------------------
 * Every constant below is copied from make-icons.py, which is still the vendor's
 * tool and still the place the shipped PNGs come from. Two renderers, one shape.
 * The SVG in pwa/icon.svg was emitted from those same numbers, so all three
 * agree — and serve.cjs recolours the SVG by string substitution rather than
 * re-emitting it, so it cannot drift either.
 *
 * ---- ALSO USABLE AS A COMMAND ----------------------------------------------
 *     node pwa/icon-render.cjs "#003b5c"      writes pwa/icons/*.png + favicon
 *
 * which is how a VENDOR cuts a per-council set at packaging time, and how a
 * council with a writable folder can make the files permanent if they prefer.
 * ===========================================================================*/
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

/* ---- geometry, as fractions of the mark's box (from make-icons.py) -------- */
const RING_R = 0.455, RING_W = 0.062;
const BLD_W = 0.30, BLD_H = 0.24, BLD_BOTTOM = 0.235;
const TOWER_W = 0.105, TOWER_EXTRA = 0.085;
const BASE_W = 0.38, BASE_H = 0.045;
const WIFI_R1 = 0.135, WIFI_R2 = 0.225, WIFI_W = 0.052, WIFI_CY = -0.105;
const DOT_R = 0.038;
const GAP = 0.022, WIN = 0.052;

/** Supersample factor. 4 is enough: the mark is all straight edges and circles,
 *  and 16 samples per output pixel puts the antialiasing error below one level
 *  of an 8-bit channel. Pillow uses 8 because LANCZOS resampling is cheap there;
 *  here every sample is a handful of arithmetic ops in JS, and 8 would quadruple
 *  a 512px render for no visible gain. */
const SS = 4;

function parse(hex) {
  const h = String(hex || '').trim().replace('#', '');
  const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}

/* ---- point tests ---------------------------------------------------------- */

const inRect = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;

function inRoundRect(x, y, w, h, r) {
  if (r <= 0) return inRect(x, y, 0, 0, w, h);
  if (x < 0 || y < 0 || x >= w || y >= h) return false;
  const cx = Math.min(Math.max(x, r), w - r);
  const cy = Math.min(Math.max(y, r), h - r);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

const inAnnulus = (x, y, cx, cy, r, w) => {
  const d = Math.hypot(x - cx, y - cy);
  return d >= r - w / 2 && d <= r + w / 2;
};

const inDisc = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

/**
 * The wifi arc: a band of the circle swept from 205° to 335°, with round caps.
 *
 * SVG's y axis points down and so does ours, so the angles carry over from
 * make-icons.py unchanged. The caps are discs at the two endpoints, which is
 * exactly what `stroke-linecap="round"` draws.
 */
function inArc(x, y, cx, cy, r, w) {
  const a0 = (205 * Math.PI) / 180, a1 = (335 * Math.PI) / 180;
  for (const a of [a0, a1]) {
    if (inDisc(x, y, cx + r * Math.cos(a), cy + r * Math.sin(a), w / 2)) return true;
  }
  if (!inAnnulus(x, y, cx, cy, r, w)) return false;
  let ang = Math.atan2(y - cy, x - cx);
  if (ang < 0) ang += 2 * Math.PI;
  return ang >= a0 && ang <= a1;
}

/**
 * Which of the three inks covers this point: 0 nothing, 1 brand, 2 white.
 *
 * Painter's order, same as the Python: tile, then the white mark, then the
 * windows knocked back out in the brand.
 */
function inkAt(x, y, o) {
  if (!inRoundRect(x, y, o.big, o.big, o.radius)) return 0;
  const cx = o.big / 2, cy = o.big / 2, m = o.mark;
  const p = (f) => f * m;

  const bw = p(BLD_W), bh = p(BLD_H), tw = p(TOWER_W), gap = p(GAP);
  const groupW = bw + gap + tw;
  const left = cx - groupW / 2;
  const bottom = cy + p(BLD_BOTTOM);

  if (o.detail) {
    const ww = p(WIN);
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 2; col++) {
        const wx = left + p(0.055) + col * p(0.115);
        const wy = bottom - bh + p(0.048) + row * p(0.098);
        if (inRect(x, y, wx, wy, wx + ww, wy + ww)) return 1;   // brand, knocked out
      }
    }
  }

  if (inAnnulus(x, y, cx, cy, p(RING_R), p(RING_W))) return 2;
  if (inRect(x, y, left, bottom - bh, left + bw, bottom)) return 2;
  if (inRect(x, y, left + bw + gap, bottom - bh - p(TOWER_EXTRA), left + groupW, bottom)) return 2;
  if (inRect(x, y, cx - p(BASE_W) / 2, bottom + p(0.02), cx + p(BASE_W) / 2, bottom + p(0.02) + p(BASE_H))) return 2;

  if (o.detail) {
    const wcy = cy + p(WIFI_CY);
    if (inArc(x, y, cx, wcy, p(WIFI_R1), p(WIFI_W))) return 2;
    if (inArc(x, y, cx, wcy, p(WIFI_R2), p(WIFI_W))) return 2;
    if (inDisc(x, y, cx, wcy, p(DOT_R))) return 2;
  }
  return 1;                                                     // the tile itself
}

/**
 * Render one icon to an RGBA buffer.
 *
 * `opaque` forces alpha to 255 everywhere — iOS does NOT honour transparency in
 * an apple-touch-icon and paints the transparent part BLACK, so the square iOS
 * icons must be flattened rather than merely square.
 *
 * `tile: false` draws the MARK ONLY, on transparency — everything the tile
 * would have covered (including the windows knocked out of the building) comes
 * back as a hole. Nothing on the web needs that, and it is not used by any of
 * the SPECS below, so every shipped PWA icon is byte-identical to before this
 * option existed. It exists for the NATIVE asset set, where the brand colour is
 * a separate layer rather than something we paint: Android's adaptive icon is a
 * transparent foreground over a `backgroundColor` the launcher animates
 * independently, and the splash is an image centred on a `backgroundColor` that
 * fills the whole screen. Painting our own tile into either would put a visible
 * square inside the launcher's circle and a visible square in the middle of the
 * splash. See apps/mobile/councils/make-assets.cjs.
 */
function renderRgba(size, { brand, radiusFrac, markFrac, opaque, tile = true }) {
  const [br, bg, bb] = brand;
  const big = size * SS;
  const o = { big, radius: big * radiusFrac, mark: big * markFrac, detail: size >= 48 };
  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ink = inkAt(px * SS + sx + 0.5, py * SS + sy + 0.5, o);
          if (ink === 1) { if (tile) { r += br; g += bg; b += bb; a += 255; } }
          else if (ink === 2) { r += 255; g += 255; b += 255; a += 255; }
        }
      }
      const i = (py * size + px) * 4;
      // The colour sums cover only the samples that were actually inked, so the
      // average is over `a/255` samples, not over all `n` of them. Dividing by n
      // instead would darken every antialiased edge towards black — the classic
      // halo you get from averaging a transparent pixel's colour channels in.
      out[i] = a ? Math.round((r * 255) / a) : 0;
      out[i + 1] = a ? Math.round((g * 255) / a) : 0;
      out[i + 2] = a ? Math.round((b * 255) / a) : 0;
      out[i + 3] = opaque ? 255 : Math.round(a / n);
    }
  }
  return out;
}

/* ---- PNG ------------------------------------------------------------------
 * A PNG is four chunks and a zlib stream, and Node has zlib. Pulling in an
 * image library to write eight small files would add a dependency to a package
 * whose entire deployment story is "no npm install on the council's machine".
 */
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/* Every icon here is square, so `h` defaults to `w` and every existing call is
 * unchanged. It is a parameter at all because a council's own logo is not
 * square, and the native asset generator writes one out again after scaling. */
function encodePng(rgba, w, h = w) {
  const stride = w * 4;
  const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;                                   // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A multi-size .ico carrying PNG frames — what Windows pins to the taskbar. */
function encodeIco(frames) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(16 * frames.length);
  let offset = 6 + dir.length;
  frames.forEach((f, i) => {
    const o = i * 16;
    dir[o] = f.size >= 256 ? 0 : f.size;                         // 0 means 256
    dir[o + 1] = f.size >= 256 ? 0 : f.size;
    dir[o + 2] = 0; dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(f.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += f.png.length;
  });
  return Buffer.concat([head, dir, ...frames.map((f) => f.png)]);
}

/* ---- the icon set --------------------------------------------------------
 * The shapes and sizes, and the reasoning for each, are make-icons.py's — see
 * its comments. `any` icons are a full-bleed rounded tile with the mark at 62%;
 * `maskable` icons are a plain square with the mark at 56%, so that the mark's
 * corners sit exactly on Android's centre-80% safe circle and no launcher shape
 * can clip them; the apple-touch icon is square and opaque. */
const SPECS = {
  'icon-192.png': { size: 192, radiusFrac: 0.22, markFrac: 0.62 },
  'icon-512.png': { size: 512, radiusFrac: 0.22, markFrac: 0.62 },
  'icon-maskable-192.png': { size: 192, radiusFrac: 0, markFrac: 0.56 },
  'icon-maskable-512.png': { size: 512, radiusFrac: 0, markFrac: 0.56 },
  'apple-touch-icon-180.png': { size: 180, radiusFrac: 0, markFrac: 0.60, opaque: true },
  'favicon-32.png': { size: 32, radiusFrac: 0.22, markFrac: 0.70 },
};

/** True when this file name is one we can generate. */
const canRender = (name) => Object.prototype.hasOwnProperty.call(SPECS, name);

/** Generate one named icon in the given colour. Returns a PNG Buffer. */
function renderPng(name, colour) {
  const spec = SPECS[name];
  const brand = parse(colour);
  if (!spec || !brand) return null;
  return encodePng(renderRgba(spec.size, { ...spec, brand }), spec.size);
}

/** favicon.ico at 16/32/48, the three sizes Windows and old browsers ask for. */
function renderIco(colour) {
  const brand = parse(colour);
  if (!brand) return null;
  return encodeIco([16, 32, 48].map((size) => ({
    size,
    png: encodePng(renderRgba(size, { brand, radiusFrac: 0.22, markFrac: 0.70 }), size),
  })));
}

/**
 * Render an arbitrary spec, for callers that are not serving one of the SPECS
 * above. `apps/mobile/councils/make-assets.cjs` uses it to cut the native asset
 * set, whose sizes and shapes are Apple's and Google's rather than the web's.
 * Returns a PNG Buffer, or null if the colour is not a hex triplet.
 */
function renderSpec(spec) {
  const brand = parse(spec.colour);
  if (!brand) return null;
  return encodePng(renderRgba(spec.size, { ...spec, brand }), spec.size);
}

module.exports = {
  canRender, renderPng, renderIco, SPECS,
  // The primitives, so the native asset generator draws the SAME mark from the
  // SAME code rather than a second copy of the geometry that can drift from it.
  renderSpec, renderRgba, encodePng, parseHex: parse,
};

/* ---- vendor command ------------------------------------------------------- */
if (require.main === module) {
  const colour = process.argv[2] || '#0b5e56';
  if (!parse(colour)) {
    console.error('Usage: node icon-render.cjs "#003b5c"');
    process.exit(2);
  }
  const icons = path.join(__dirname, 'icons');
  fs.mkdirSync(icons, { recursive: true });
  for (const name of Object.keys(SPECS)) {
    fs.writeFileSync(path.join(icons, name), renderPng(name, colour));
    console.log('  wrote icons/' + name);
  }
  fs.writeFileSync(path.join(__dirname, 'favicon.ico'), renderIco(colour));
  console.log('  wrote favicon.ico');
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  fs.writeFileSync(path.join(__dirname, 'icon.svg'), svg.replace(/#0b5e56/gi, colour.toLowerCase()));
  console.log('  wrote icon.svg');
}
