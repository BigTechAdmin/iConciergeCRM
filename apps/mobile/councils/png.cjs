/* =============================================================================
 * LGERP — reading a council's own logo, in plain Node.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 * pwa/icon-render.cjs WRITES a PNG from nothing but a colour, which is the right
 * answer for a council that has given us a colour and no artwork. It is the
 * wrong answer for a council that HAS artwork: a council with a crest does not
 * want the supplier's ring-and-building mark on their residents' home screens,
 * and "send us your logo and we will draw something else" is not a service.
 *
 * So the native asset generator has to be able to READ a PNG as well as write
 * one, and it has to do it under the same rule as everything else in this
 * product: no new npm dependencies. A PNG is a zlib stream and five kinds of
 * per-row filter, and Node has zlib, so this is a couple of hundred lines rather
 * than a package.
 *
 * ---- WHAT IT SUPPORTS -------------------------------------------------------
 * Every non-interlaced PNG: greyscale, truecolour, palette, and both of those
 * with alpha, at bit depths 1/2/4/8/16. That is everything a design agency or a
 * council's own communications team will hand over. Interlaced (Adam7) PNGs are
 * REFUSED rather than mis-decoded, with a message that says what to do about it
 * — a silently scrambled crest on ten thousand phones is a far worse outcome
 * than a build that stops and explains itself.
 *
 * ---- WHY THE RESAMPLER PREMULTIPLIES ----------------------------------------
 * A logo arrives at whatever size its author saved it at and has to land at
 * 1024, 512, 96 and a splash size. Filtering the colour channels of a
 * transparent pixel mixes in whatever colour happens to be stored underneath a
 * zero alpha — usually black, sometimes white — and the result is the classic
 * dark or pale halo around every edge of a logo that looked fine in the file we
 * were sent. Premultiplying before the filter and un-premultiplying after is the
 * whole fix, and it is why this is not four lines of averaging.
 * ===========================================================================*/
'use strict';
const zlib = require('zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Channels per pixel for each PNG colour type. */
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Decode a PNG into `{ width, height, rgba }`, where `rgba` is 8-bit
 * straight (NOT premultiplied) RGBA, row-major.
 *
 * Throws an Error whose message is meant to be shown to whoever supplied the
 * file, not to whoever wrote this code.
 */
function decodePng(buf, label = 'the image') {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) {
    throw new Error(`${label} is not a PNG file. Save it as a PNG — a .jpg renamed to .png is still a JPEG and cannot carry the transparency an app icon needs.`);
  }
  let p = 8, ihdr = null, palette = null, trns = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colour: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    p += 12 + len;                                             // len + type + data + crc
  }
  if (!ihdr) throw new Error(`${label} has no PNG header chunk — the file is truncated or corrupt.`);
  if (ihdr.interlace) {
    throw new Error(`${label} is an INTERLACED (Adam7) PNG, which this generator does not read. Re-export it without interlacing — in most tools that is a checkbox marked "interlaced" or "progressive". Decoding it wrongly would put a scrambled crest on every resident's home screen, so it is refused instead.`);
  }
  if (!CHANNELS[ihdr.colour]) throw new Error(`${label} uses PNG colour type ${ihdr.colour}, which is not a valid one.`);
  if (![1, 2, 4, 8, 16].includes(ihdr.depth)) throw new Error(`${label} uses ${ihdr.depth}-bit samples, which is not a valid PNG bit depth.`);
  if (ihdr.colour === 3 && !palette) throw new Error(`${label} says it is a palette image but carries no palette.`);
  if (!idat.length) throw new Error(`${label} carries no image data.`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = CHANNELS[ihdr.colour];
  const { width: w, height: h, depth } = ihdr;
  const bitsPerPixel = ch * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);                  // filter distance, in bytes
  const stride = Math.ceil((w * bitsPerPixel) / 8);
  if (raw.length < (stride + 1) * h) {
    throw new Error(`${label} is truncated: ${raw.length} bytes of image data where ${(stride + 1) * h} were expected.`);
  }

  /* ---- un-filter, in place, one scanline at a time ------------------------
   * The five filters are all "predict this byte from the one to the left, the
   * one above, or both". Reconstruction has to run in order because each row's
   * predictor reads the row above AFTER that row was reconstructed. */
  const lines = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = lines.subarray(y * stride, (y + 1) * stride);
    const prev = y ? lines.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (ft !== 0) throw new Error(`${label} uses PNG row filter ${ft}, which does not exist. The file is corrupt.`);
      cur[i] = v & 0xff;
    }
  }

  /* ---- widen every sample to 8 bits and expand to RGBA -------------------- */
  const max = (1 << depth) - 1;
  const sample = (row, index) => {
    if (depth === 8) return lines[row * stride + index];
    if (depth === 16) return lines[row * stride + index * 2];  // drop the low byte
    const bit = index * depth;
    const byte = lines[row * stride + (bit >> 3)];
    return (byte >> (8 - depth - (bit & 7))) & max;
  };
  const scale = (v) => (depth === 16 ? v : Math.round((v * 255) / max));

  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const i = x * ch;
      if (ihdr.colour === 3) {
        const idx = sample(y, i);
        rgba[o] = palette[idx * 3] ?? 0;
        rgba[o + 1] = palette[idx * 3 + 1] ?? 0;
        rgba[o + 2] = palette[idx * 3 + 2] ?? 0;
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (ihdr.colour === 0 || ihdr.colour === 4) {
        const g = scale(sample(y, i));
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = ihdr.colour === 4 ? scale(sample(y, i + 1)) : 255;
      } else {
        rgba[o] = scale(sample(y, i));
        rgba[o + 1] = scale(sample(y, i + 1));
        rgba[o + 2] = scale(sample(y, i + 2));
        rgba[o + 3] = ihdr.colour === 6 ? scale(sample(y, i + 3)) : 255;
      }
    }
  }
  return { width: w, height: h, rgba };
}

/**
 * Resample an RGBA image to `dw x dh`, area-averaged and alpha-correct.
 *
 * Supersamples each destination pixel and reads the source bilinearly, so the
 * same code path handles a 3000px crest coming down to 96 and a 400px one going
 * up to 1024. The sample count follows the scale factor, because 4x4 samples
 * across a 30:1 reduction is not enough to avoid aliasing on a thin rule.
 */
function resample(src, sw, sh, dw, dh) {
  const scale = Math.max(sw / dw, sh / dh);
  const ss = Math.max(2, Math.min(8, Math.ceil(scale)));
  const out = Buffer.alloc(dw * dh * 4);
  const n = ss * ss;
  for (let dy = 0; dy < dh; dy++) {
    for (let dx = 0; dx < dw; dx++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          // Centre of this sub-sample, mapped into source pixel coordinates.
          const fx = ((dx + (sx + 0.5) / ss) * sw) / dw - 0.5;
          const fy = ((dy + (sy + 0.5) / ss) * sh) / dh - 0.5;
          const x0 = Math.floor(fx), y0 = Math.floor(fy);
          const tx = fx - x0, ty = fy - y0;
          for (const [ox, oy, wgt] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
            if (wgt <= 0) continue;
            const px = Math.min(sw - 1, Math.max(0, x0 + ox));
            const py = Math.min(sh - 1, Math.max(0, y0 + oy));
            const i = (py * sw + px) * 4;
            const al = src[i + 3] / 255;
            // Premultiplied — see the header. Filtering straight colour here is
            // what puts a halo round every logo.
            r += src[i] * al * wgt; g += src[i + 1] * al * wgt; b += src[i + 2] * al * wgt;
            a += src[i + 3] * wgt;
          }
        }
      }
      // The bilinear weights of each sub-sample sum to 1, so all `n` of them sum
      // to n: dividing by n is the mean. The colour sums are PREMULTIPLIED, so
      // dividing by the mean alpha is what turns them back into a straight RGBA
      // pixel.
      const o = (dy * dw + dx) * 4;
      const am = a / n;                                        // mean alpha, 0..255
      out[o + 3] = Math.round(Math.min(255, am));
      const un = am > 0 ? 255 / am : 0;
      out[o] = Math.round(Math.min(255, (r / n) * un));
      out[o + 1] = Math.round(Math.min(255, (g / n) * un));
      out[o + 2] = Math.round(Math.min(255, (b / n) * un));
    }
  }
  return out;
}

/** A `size x size` RGBA buffer filled with one opaque colour, or transparent. */
function solid(size, rgb) {
  const out = Buffer.alloc(size * size * 4);
  if (!rgb) return out;
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = rgb[0]; out[i * 4 + 1] = rgb[1]; out[i * 4 + 2] = rgb[2]; out[i * 4 + 3] = 255;
  }
  return out;
}

/** Source-over composite of `layer` (lw x lh) onto `dest` (size x size) at x,y. */
function over(dest, size, layer, lw, lh, x, y) {
  for (let ly = 0; ly < lh; ly++) {
    const dy = y + ly;
    if (dy < 0 || dy >= size) continue;
    for (let lx = 0; lx < lw; lx++) {
      const dx = x + lx;
      if (dx < 0 || dx >= size) continue;
      const s = (ly * lw + lx) * 4, d = (dy * size + dx) * 4;
      const sa = layer[s + 3] / 255;
      if (sa <= 0) continue;
      const da = dest[d + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        dest[d + c] = Math.round((layer[s + c] * sa + dest[d + c] * da * (1 - sa)) / oa);
      }
      dest[d + 3] = Math.round(oa * 255);
    }
  }
  return dest;
}

/**
 * Crop an image down to the pixels that actually have ink in them.
 *
 * A council's logo arrives as whatever their design agency exported, and that is
 * almost never tight to the artwork: there is a print bleed on two sides, or the
 * crest sits in the top-left of a canvas sized for a letterhead. Centring the
 * FILE then puts the mark visibly off-centre in the icon — which is exactly what
 * happened the first time this generator ran against a real-shaped file, and is
 * the sort of thing nobody notices until it is on a home screen.
 *
 * So the ink decides, not the canvas. Pixels below `threshold` alpha (2/255 —
 * anything that is not, to the eye, transparent) are treated as margin. An image
 * with no ink at all is returned unchanged; resolve.cjs has already refused one
 * of those with a better message than this function could give.
 */
function trim(img, threshold = 2) {
  const { width: w, height: h, rgba } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] < threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < x0 || y1 < y0) return img;
  const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
  if (nw === w && nh === h) return img;
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    rgba.copy(out, y * nw * 4, ((y + y0) * w + x0) * 4, ((y + y0) * w + x0 + nw) * 4);
  }
  return { width: nw, height: nh, rgba: out };
}

/**
 * Scale a decoded image so that its LONGER side is `box` pixels, and return it
 * with the offsets that centre it inside a `size x size` canvas.
 *
 * Fitting the longer side rather than stretching is the point: a council's
 * wordmark is often twice as wide as it is tall, and the one thing worse than
 * the wrong logo is the right logo squashed.
 */
function fitCentred(img, box, size) {
  const s = box / Math.max(img.width, img.height);
  const w = Math.max(1, Math.round(img.width * s));
  const h = Math.max(1, Math.round(img.height * s));
  return {
    rgba: resample(img.rgba, img.width, img.height, w, h),
    w, h,
    x: Math.round((size - w) / 2),
    y: Math.round((size - h) / 2),
  };
}

/**
 * The alpha-weighted mean colour of an image — "what colour IS this logo".
 *
 * Used to check a supplied logo will actually be visible on the council's brand
 * colour before it goes to ten thousand phones. Weighting by alpha is what makes
 * it mean anything: a white crest on a 90%-transparent canvas averages to
 * near-white weighted, and to near-nothing unweighted.
 */
function meanInk(rgba) {
  let r = 0, g = 0, b = 0, a = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const al = rgba[i + 3] / 255;
    r += rgba[i] * al; g += rgba[i + 1] * al; b += rgba[i + 2] * al; a += al;
  }
  if (a <= 0) return null;                                     // wholly transparent
  return [Math.round(r / a), Math.round(g / a), Math.round(b / a)];
}

/** True when any pixel in the buffer is not fully opaque. */
const hasAlpha = (rgba) => {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
};

/** Flatten onto an opaque background — what the App Store requires of an icon. */
function flatten(rgba, size, rgb) {
  return over(solid(size, rgb), size, rgba, size, size, 0, 0);
}

module.exports = { decodePng, resample, solid, over, trim, fitCentred, meanInk, hasAlpha, flatten };
