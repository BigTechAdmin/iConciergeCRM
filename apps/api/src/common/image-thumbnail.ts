/* =============================================================================
 * Thumbnails for resident photos — without an image library.
 *
 * WHY THIS EXISTS
 * ---------------
 * The resident "My Service Requests" list shows a small square picture on each
 * card. It used to be produced by inlining the stored photo as a base64 data
 * URL, which only happens for images under PORTAL_THUMB_INLINE_MAX_BYTES (128
 * KB) — because inlining a 4 MB phone photo into a list of twenty rows is tens
 * of megabytes of JSON, assembled in the API's memory, on the most-visited
 * screen in the product. Every photo taken on an actual phone is 2–5 MB, so in
 * practice the card had no picture at all.
 *
 * Falling back to the signed photo URL fixes the blank card but not the cost: a
 * list of twenty rows then pulls twenty full-size originals over a resident's
 * mobile data to draw twenty 76-pixel squares. What is actually needed is a
 * small image, made once, at upload time.
 *
 * WHY THERE IS NO DECODER HERE
 * ----------------------------
 * LGERP ships as a zip that installs on a council machine with no internet, and
 * `package.sh` fails the build on any native binding. `sharp`, `jimp` and every
 * other resizer is therefore out — permanently, not just for today. So we do
 * not resize anything. We take a thumbnail the camera already made:
 *
 *   1. EXIF thumbnail. Practically every JPEG a phone or camera produces
 *      carries a complete ~5–20 KB JPEG of itself inside its APP1 segment, put
 *      there so the camera's own gallery can scroll. Lifting it out is byte
 *      parsing — no decoding, no dependency — and it is already exactly the
 *      size a list card wants.
 *   2. Otherwise, if the original is itself already small enough to be a
 *      thumbnail (a screenshot, a stripped or re-encoded image), use it as-is.
 *   3. Otherwise nothing, and the caller falls back to the signed photo URL.
 *
 * SECURITY POSTURE — read this before changing the parser
 * ------------------------------------------------------
 * Every byte this file reads was uploaded by whoever was signed in, and a file
 * is not obliged to be honest about itself. An EXIF block is a little pointer
 * machine: offsets and lengths inside the file that say where to look next. A
 * parser that trusts them will read past the end of the buffer, loop forever on
 * a length of zero, or hand back a "thumbnail" that is really 200 MB of the
 * uploader's choosing. So the rules here are:
 *
 *   • Every offset and length is bounds-checked against the segment it must lie
 *     inside AND the buffer, BEFORE it is used.
 *   • Nothing is recursive, and every loop has an upper bound that does not come
 *     from the file, so a hostile file cannot make us spin.
 *   • Sizes are clamped to what a thumbnail can plausibly be, so a lying length
 *     cannot turn into a large allocation.
 *   • The result must still look like a JPEG (SOI…EOI) before we believe it.
 *   • The whole thing is wrapped in try/catch and every failure — malformed,
 *     truncated, hostile, or merely unusual — returns null, which means "no
 *     thumbnail", which the callers already handle. There is no failure mode
 *     here that is worth an exception: a photo that will not give up a
 *     thumbnail is a photo we serve through its signed URL instead.
 *
 * The explicit bounds checks and the try/catch are deliberately BOTH present.
 * The checks are the contract (and are what make the code readable as safe);
 * the catch is the backstop for the case the checks missed, because "we missed
 * one" must degrade to a missing thumbnail rather than to a 500 on upload.
 * ===========================================================================*/

/** The biggest thing we will ever store as a thumbnail. An EXIF thumbnail is
 *  typically 5–20 KB; anything claiming to be much larger is either not a
 *  thumbnail or is a file trying to make us store a second copy of itself. */
export const MAX_THUMBNAIL_BYTES = 64 * 1024;

/** Below this a "JPEG" cannot be an image at all — it is a header and a lie. */
const MIN_THUMBNAIL_BYTES = 64;

/** Upper bound on JPEG segments we will walk before giving up. A real JPEG has
 *  a handful; the cap exists so that a file crafted to look like an endless
 *  chain of tiny segments costs us a bounded amount of work. */
const MAX_SEGMENTS = 64;

/** Upper bound on IFD entries we will read. The EXIF spec has no such limit,
 *  but a thumbnail IFD has three or four entries; a file claiming thousands is
 *  not describing a thumbnail. The bounds checks would catch it anyway — this
 *  simply refuses earlier and more cheaply. */
const MAX_IFD_ENTRIES = 256;

/** TIFF/EXIF tag numbers we care about, all in the thumbnail IFD (IFD1). */
const TAG_COMPRESSION = 0x0103;          // 6 = the thumbnail is a JPEG
const TAG_THUMB_OFFSET = 0x0201;         // JPEGInterchangeFormat
const TAG_THUMB_LENGTH = 0x0202;         // JPEGInterchangeFormatLength
const COMPRESSION_JPEG = 6;

export interface Thumbnail {
  data: Buffer;
  contentType: string;
  /** Where it came from, recorded on the row so a support question ("why is
   *  this one blurry / missing?") can be answered without guessing. */
  source: 'exif' | 'original' | 'device';
}

/** True when the buffer starts with a JPEG SOI + a marker. We sniff the bytes
 *  rather than believe the declared content type: phones send `image/jpg`,
 *  `image/pjpeg` and occasionally `application/octet-stream` for the same file,
 *  and a declared type is in any case attacker-controlled. */
function isJpeg(buf: Buffer): boolean {
  return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/**
 * Read one unsigned 16/32-bit value in the byte order the TIFF header declared.
 *
 * BOTH orders occur in the wild: Canon and most Android phones write
 * little-endian ("II"), Nikon and plenty of others write big-endian ("MM").
 * Getting this wrong does not fail cleanly — it silently produces enormous
 * offsets — which is exactly why the callers bounds-check every value.
 */
function u16(buf: Buffer, at: number, little: boolean): number {
  return little ? buf.readUInt16LE(at) : buf.readUInt16BE(at);
}
function u32(buf: Buffer, at: number, little: boolean): number {
  return little ? buf.readUInt32LE(at) : buf.readUInt32BE(at);
}

/**
 * Pull the embedded thumbnail out of one APP1 (EXIF) segment.
 *
 * `start`/`end` bound the segment's payload — everything this function reads
 * must lie inside them. Returns the thumbnail's bytes, or null for "this
 * segment has no thumbnail we can use", which includes every malformed case.
 *
 * The structure being walked, for anyone maintaining this without the spec to
 * hand:
 *
 *   "Exif\0\0"            6 bytes
 *   TIFF header           "II"|"MM", 42, offset-of-IFD0   (8 bytes; every
 *                         offset below is measured from the START of this)
 *   IFD0                  count, count×12-byte entries, offset-of-IFD1
 *   IFD1                  count, count×12-byte entries    ← the thumbnail's IFD
 *                         carrying Compression, JPEGInterchangeFormat (the
 *                         thumbnail's offset) and JPEGInterchangeFormatLength.
 */
function thumbnailFromApp1(buf: Buffer, start: number, end: number): Buffer | null {
  // "Exif\0\0" + the 8-byte TIFF header + a 2-byte IFD count is the least a
  // usable segment can hold. Anything shorter cannot be EXIF at all.
  if (end - start < 16) return null;
  if (buf.toString('latin1', start, start + 4) !== 'Exif' || buf[start + 4] !== 0 || buf[start + 5] !== 0) return null;

  // Every offset inside EXIF is relative to the TIFF header, NOT to the file.
  const tiff = start + 6;
  const bom = buf.readUInt16BE(tiff);
  if (bom !== 0x4949 && bom !== 0x4d4d) return null;
  const little = bom === 0x4949;
  if (u16(buf, tiff + 2, little) !== 42) return null;   // the TIFF magic number

  // ---- IFD0 -----------------------------------------------------------------
  const ifd0 = tiff + u32(buf, tiff + 4, little);
  // `ifd0` is a file position derived from a number in the file: check it lands
  // inside this segment and leaves room for the entry count before reading it.
  if (ifd0 < tiff + 8 || ifd0 + 2 > end) return null;
  const count0 = u16(buf, ifd0, little);
  if (count0 > MAX_IFD_ENTRIES) return null;
  // count0 × 12 bytes of entries, then a 4-byte pointer to IFD1. Both must fit.
  const afterIfd0 = ifd0 + 2 + count0 * 12;
  if (afterIfd0 + 4 > end) return null;

  // ---- IFD1 (the thumbnail directory) --------------------------------------
  const ifd1Rel = u32(buf, afterIfd0, little);
  if (!ifd1Rel) return null;                       // no IFD1 → no thumbnail. Common.
  const ifd1 = tiff + ifd1Rel;
  // A file may point IFD1 back at IFD0 to make a naive parser loop. We never
  // follow a chain — we read IFD1 once and stop — but refusing the
  // self-reference outright keeps that property obvious to the next reader.
  if (ifd1 === ifd0 || ifd1 < tiff + 8 || ifd1 + 2 > end) return null;
  const count1 = u16(buf, ifd1, little);
  if (!count1 || count1 > MAX_IFD_ENTRIES) return null;
  const entries = ifd1 + 2;
  if (entries + count1 * 12 > end) return null;

  let thumbRel: number | null = null;
  let thumbLen: number | null = null;
  let compression: number | null = null;

  for (let i = 0; i < count1; i++) {
    const e = entries + i * 12;
    const tag = u16(buf, e, little);
    const type = u16(buf, e + 2, little);
    const count = u32(buf, e + 4, little);
    // Only the single-valued SHORT/LONG forms are meaningful for these three
    // tags, and only those fit in the entry's own 4-byte value slot. Anything
    // else is either a different tag shape or a file trying to send us chasing
    // an out-of-line value; either way it is not a thumbnail pointer.
    if (count !== 1) continue;
    let value: number;
    if (type === 3) value = u16(buf, e + 8, little);        // SHORT
    else if (type === 4) value = u32(buf, e + 8, little);   // LONG
    else continue;
    if (tag === TAG_THUMB_OFFSET) thumbRel = value;
    else if (tag === TAG_THUMB_LENGTH) thumbLen = value;
    else if (tag === TAG_COMPRESSION) compression = value;
  }

  // Compression 1 (and 6-less variants) means an UNCOMPRESSED TIFF strip, not a
  // JPEG. We have no encoder, so there is nothing we could turn it into — and
  // serving raw TIFF strips to a browser as an image would not render. Absent is
  // fine (plenty of writers omit it and mean JPEG); present and not JPEG is a
  // definite no.
  if (compression !== null && compression !== COMPRESSION_JPEG) return null;
  if (thumbRel === null || thumbLen === null) return null;

  // ---- the thumbnail's own bytes -------------------------------------------
  // These two numbers are the most dangerous in the file: they are a pointer and
  // a length, both attacker-chosen, and everything downstream trusts the slice
  // they produce. Clamp the length to what a thumbnail can be, then require the
  // whole range to lie inside the segment (which is itself already inside the
  // buffer). A file claiming a thumbnail that runs past its own APP1 segment, or
  // past the end of the file, is rejected here rather than truncated silently:
  // a partial read is a different picture than the one the file described, and
  // "different picture" is not a thing to guess at with somebody's photograph.
  if (thumbLen < MIN_THUMBNAIL_BYTES || thumbLen > MAX_THUMBNAIL_BYTES) return null;
  const from = tiff + thumbRel;
  const to = from + thumbLen;
  if (thumbRel < 8 || from < tiff || to > end || to > buf.length) return null;

  const thumb = buf.subarray(from, to);
  // Believe it only if it is actually a JPEG. Without this check the "thumbnail"
  // is any 64 KB of the uploader's choosing, stored by us and later served back
  // under an image content type — the same shape of hole as the SVG-as-a-photo
  // one that the hardening pass closed.
  if (!isJpeg(thumb)) return null;
  if (thumb[thumb.length - 2] !== 0xff || thumb[thumb.length - 1] !== 0xd9) return null;   // EOI
  // subarray() is a view onto the multi-megabyte original; copy so storing the
  // thumbnail does not pin the whole photo in memory.
  return Buffer.from(thumb);
}

/**
 * Walk a JPEG's marker segments looking for an EXIF thumbnail.
 *
 * Returns the thumbnail's JPEG bytes, or null. Never throws: see the file
 * header for why every failure is "no thumbnail" rather than an error.
 */
export function extractJpegExifThumbnail(buf: Buffer): Buffer | null {
  try {
    if (!isJpeg(buf)) return null;
    let i = 2;   // past the SOI
    for (let seg = 0; seg < MAX_SEGMENTS; seg++) {
      if (i + 2 > buf.length) return null;
      if (buf[i] !== 0xff) return null;   // out of step with the segment structure
      // A marker may be preceded by any number of 0xFF fill bytes.
      let m = i + 1;
      while (m < buf.length && buf[m] === 0xff) m++;
      if (m >= buf.length) return null;
      const marker = buf[m];
      i = m + 1;

      // Standalone markers carry no length: RSTn, SOI, TEM.
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      // SOS starts the entropy-coded image data, which is not segment-structured
      // and which we will not scan; EOI is the end. EXIF lives before both, so
      // reaching either means there is nothing here for us.
      if (marker === 0xda || marker === 0xd9) return null;

      if (i + 2 > buf.length) return null;
      const len = buf.readUInt16BE(i);
      // The length includes its own two bytes. A length below 2 would leave `i`
      // where it was or move it backwards — the loop would never end. This is
      // the check that turns "hangs forever" into "no thumbnail".
      if (len < 2) return null;
      const segStart = i + 2;
      const segEnd = i + len;
      if (segEnd > buf.length) return null;   // the segment claims to run past the file

      if (marker === 0xe1) {
        const t = thumbnailFromApp1(buf, segStart, segEnd);
        if (t) return t;
        // An APP1 that is not EXIF (XMP, for instance) is normal — keep walking.
      }
      i = segEnd;
    }
    return null;
  } catch {
    // Backstop. Buffer's readers throw RangeError past the end; the checks above
    // are meant to make that unreachable, and if one is ever wrong the result
    // must still be "this photo has no thumbnail", not a failed upload.
    return null;
  }
}

/**
 * Decide what to store as the thumbnail for one uploaded image.
 *
 * `contentType` is only used to label the "use the original" case; whether the
 * bytes are a JPEG is decided by sniffing them, never by what the upload said.
 *
 * Returns null for "no thumbnail" — a large PNG screenshot, a HEIC, a stripped
 * JPEG — and that is a supported outcome, not a failure: the list falls back to
 * the short-lived signed photo URL, which renders correctly and costs bandwidth
 * only for the rows that need it.
 */
/**
 * A preview the resident's own device made, for a photo that carries none.
 *
 * Safari, and every browser, re-encodes a photo taken through a web page's
 * camera button and throws the EXIF block away with the camera's thumbnail in
 * it, so a photo taken in the resident web app had no thumbnail and every card
 * had to pull the full 2 to 5 MB original. The app now draws a small preview on
 * the phone (a canvas, no library) and sends it beside the untouched original.
 *
 * It is believed only as far as it can be checked: it must be a whole JPEG
 * (SOI at the start, EOI at the end), no larger than a thumbnail can be, and it
 * is only ever used when the photo itself gave none. It is the resident's own
 * picture of their own report, shown only to them and to staff, and it is
 * sealed and stored on exactly the same terms as the original.
 */
export function deviceThumbnail(b64: unknown): Thumbnail | null {
  try {
    const s = String(b64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!s || s.length > Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4 + 8) return null;
    const buf = Buffer.from(s, 'base64');
    if (buf.length < 64 || buf.length > MAX_THUMBNAIL_BYTES || !isJpeg(buf)) return null;
    if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) return null;
    return { data: buf, contentType: 'image/jpeg', source: 'device' };
  } catch {
    return null;
  }
}

export function makeThumbnail(buf: Buffer, contentType: string): Thumbnail | null {
  if (!buf || !buf.length) return null;
  const exif = extractJpegExifThumbnail(buf);
  // The extracted bytes are a JPEG (checked), so the type is ours to state
  // rather than the uploader's to declare.
  if (exif) return { data: exif, contentType: 'image/jpeg', source: 'exif' };
  // No EXIF thumbnail, but the original is already thumbnail-sized: a screenshot
  // or a re-encoded image. Storing a second copy of up to 64 KB is a real cost,
  // and it is worth paying — it makes the read path uniform (a row either has a
  // thumbnail or it does not), and it keeps the card working even if the inline
  // cap is later tuned down, which is a read-time setting the upload cannot know.
  if (buf.length <= MAX_THUMBNAIL_BYTES) {
    const ct = String(contentType || '').toLowerCase().split(';')[0].trim() || 'application/octet-stream';
    return { data: Buffer.from(buf), contentType: ct, source: 'original' };
  }
  return null;
}
