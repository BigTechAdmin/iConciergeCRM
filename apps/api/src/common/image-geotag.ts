/* =============================================================================
 * image-geotag.ts — where the photograph was taken.
 *
 * =============================================================================
 * WHY THIS EXISTS
 * =============================================================================
 * A resident photographing a pothole is standing next to it. Their phone already
 * wrote that position into the file. Asking them to type the address afterwards
 * is asking them for something they have already given us, and it is the single
 * biggest reason a report takes two minutes instead of fifteen seconds.
 *
 * So this reads the GPS tags out of the photo, and the request is placed from
 * them. The resident is then SHOWN what was read and can change it, which is not
 * politeness: a photo taken at home and uploaded later would otherwise put a
 * report about a park outside somebody's front door, and the one person who can
 * tell the difference is the person who took it.
 *
 * =============================================================================
 * THIS PARSES HOSTILE BYTES
 * =============================================================================
 * Every number read below came out of a file somebody uploaded, including the
 * offsets this code then uses to read more of the file. That is the whole shape
 * of the risk, and it is handled the same way `image-thumbnail.ts` next door
 * handles it, deliberately in the same style so that a reader who has understood
 * one has understood both:
 *
 *   • every offset is bounds-checked against the segment it must lie inside,
 *     BEFORE it is used, not after;
 *   • the number of segments and of directory entries is capped, so a file built
 *     as an endless chain of tiny structures costs a bounded amount of work;
 *   • nothing is followed recursively — IFD0 and the GPS directory are each read
 *     once;
 *   • every failure is the same failure: null, meaning "this photo does not tell
 *     us where it was taken". A malformed photo must not fail an upload, because
 *     the photo is the evidence and the location is a convenience.
 *
 * It deliberately does NOT use a library. Not because a library would be wrong,
 * but because this product ships with no new dependencies and because an EXIF
 * parser is exactly the kind of code where "it handles everything" means "it has
 * a much larger attack surface than the four tags we want".
 *
 * =============================================================================
 * WHAT IS DELIBERATELY NOT HERE
 * =============================================================================
 * This READS the GPS tags. It does not REMOVE them from the stored photo, and
 * that is worth saying out loud rather than leaving somebody to assume.
 *
 * Every resident photo this product stores keeps whatever its phone wrote into
 * it, which can include the exact position of the person who took it. Once the
 * request carries its own coordinates, that copy inside the image is redundant
 * personal information. Removing it properly means re-writing the file's APP1
 * segment, and a bug there corrupts a resident's evidence, so it belongs in its
 * own change with its own tests rather than being bolted onto the side of this
 * one. Until then: the tags are read, used, and left where they were.
 * ===========================================================================*/

/** Upper bound on JPEG segments walked before giving up. A real JPEG has a
 *  handful; the cap bounds the cost of a file crafted to look like thousands. */
const MAX_SEGMENTS = 64;

/** Upper bound on directory entries read. A GPS directory has four to ten; a
 *  file claiming thousands is not describing where a photograph was taken. */
const MAX_IFD_ENTRIES = 256;

/** The GPSInfo pointer in IFD0, and the tags inside the directory it points at. */
const TAG_GPS_IFD = 0x8825;
const TAG_GPS_LAT_REF = 0x0001;   // 'N' | 'S'
const TAG_GPS_LAT = 0x0002;       // 3 rationals: degrees, minutes, seconds
const TAG_GPS_LNG_REF = 0x0003;   // 'E' | 'W'
const TAG_GPS_LNG = 0x0004;
const TAG_GPS_DATESTAMP = 0x001d; // 'YYYY:MM:DD'
const TAG_GPS_H_ERROR = 0x001f;   // horizontal positioning error, metres

const TYPE_ASCII = 2;
const TYPE_RATIONAL = 5;

export interface PhotoGeotag {
  /** Decimal degrees, south negative. */
  latitude: number;
  /** Decimal degrees, west negative. */
  longitude: number;
  /**
   * The phone's own estimate of how wrong it might be, in metres, when it wrote
   * one. Worth carrying: a fix with a 2 km error is a phone that never saw a
   * satellite, and placing a pothole from it would be worse than asking.
   */
  accuracyMetres: number | null;
  /**
   * The date the photograph was taken, from the GPS clock, as YYYY-MM-DD.
   *
   * Carried because it answers the question an officer actually asks about a
   * report that looks wrong: is this a photograph of today's problem, or one
   * from a holiday two years ago that happened to be in the camera roll.
   */
  takenOn: string | null;
}

function u16(buf: Buffer, at: number, little: boolean): number {
  return little ? buf.readUInt16LE(at) : buf.readUInt16BE(at);
}
function u32(buf: Buffer, at: number, little: boolean): number {
  return little ? buf.readUInt32LE(at) : buf.readUInt32BE(at);
}

function isJpeg(buf: Buffer): boolean {
  return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/**
 * One EXIF RATIONAL: two unsigned 32-bit values, numerator over denominator.
 *
 * A zero denominator is the interesting case and it does occur: some phones
 * write 0/0 for a tag they have no value for rather than omitting the tag. It
 * must read as "no value" and not as a division by zero that becomes Infinity
 * and then a NaN latitude twelve lines later.
 */
function rational(buf: Buffer, at: number, little: boolean, end: number): number | null {
  if (at + 8 > end) return null;
  const num = u32(buf, at, little);
  const den = u32(buf, at + 4, little);
  if (!den) return null;
  return num / den;
}

/** Where one directory entry's value lives: inline in the 4-byte value field
 *  when it fits, otherwise at an offset from the TIFF header. */
function valueAt(entry: number, byteLength: number, tiff: number, buf: Buffer, little: boolean): number {
  return byteLength <= 4 ? entry + 8 : tiff + u32(buf, entry + 8, little);
}

/**
 * Degrees, minutes and seconds into decimal degrees.
 *
 * `ref` decides the sign, and getting that wrong is the error that matters here
 * rather than a rounding one: an Australian photograph read without its 'S'
 * lands in Mongolia, and a report placed there is not a near miss, it is a
 * report nobody can action. So an absent or unrecognised reference is refused
 * rather than assumed, even though every Australian photo is 'S' and 'E'.
 */
function toDecimal(parts: Array<number | null>, ref: string, positive: string, negative: string): number | null {
  const [d, m, s] = parts;
  if (d == null) return null;
  const magnitude = d + (m ?? 0) / 60 + (s ?? 0) / 3600;
  if (!Number.isFinite(magnitude)) return null;
  const r = ref.trim().toUpperCase().charAt(0);
  if (r === positive) return magnitude;
  if (r === negative) return -magnitude;
  return null;
}

/** Read the GPS directory out of one APP1 (EXIF) segment. */
function geotagFromApp1(buf: Buffer, start: number, end: number): PhotoGeotag | null {
  if (end - start < 16) return null;
  if (buf.toString('latin1', start, start + 4) !== 'Exif' || buf[start + 4] !== 0 || buf[start + 5] !== 0) return null;

  // Every offset inside EXIF is measured from the TIFF header, never from the
  // file, which is the mistake that produces a parser that works on one phone.
  const tiff = start + 6;
  const bom = buf.readUInt16BE(tiff);
  if (bom !== 0x4949 && bom !== 0x4d4d) return null;
  const little = bom === 0x4949;
  if (u16(buf, tiff + 2, little) !== 42) return null;

  const ifd0 = tiff + u32(buf, tiff + 4, little);
  if (ifd0 < tiff + 8 || ifd0 + 2 > end) return null;
  const count0 = u16(buf, ifd0, little);
  if (!count0 || count0 > MAX_IFD_ENTRIES) return null;
  const entries0 = ifd0 + 2;
  if (entries0 + count0 * 12 > end) return null;

  // ---- find the GPS directory ----------------------------------------------
  let gpsRel: number | null = null;
  for (let i = 0; i < count0; i++) {
    const e = entries0 + i * 12;
    if (u16(buf, e, little) === TAG_GPS_IFD) { gpsRel = u32(buf, e + 8, little); break; }
  }
  if (!gpsRel) return null;                      // no GPS tags. The common case.
  const gps = tiff + gpsRel;
  /* The self-reference is refused outright. Nothing here follows a chain, so a
     file pointing its GPS directory back at IFD0 could not loop us, but refusing
     it keeps that property obvious to whoever reads this next. */
  if (gps === ifd0 || gps < tiff + 8 || gps + 2 > end) return null;
  const countG = u16(buf, gps, little);
  if (!countG || countG > MAX_IFD_ENTRIES) return null;
  const entriesG = gps + 2;
  if (entriesG + countG * 12 > end) return null;

  // ---- read the tags we want -----------------------------------------------
  let latRef = '', lngRef = '', dateStamp = '';
  let lat: Array<number | null> | null = null;
  let lng: Array<number | null> | null = null;
  let hError: number | null = null;

  for (let i = 0; i < countG; i++) {
    const e = entriesG + i * 12;
    const tag = u16(buf, e, little);
    const type = u16(buf, e + 2, little);
    const n = u32(buf, e + 4, little);
    if (n > MAX_IFD_ENTRIES) continue;            // a count nobody writes

    if ((tag === TAG_GPS_LAT_REF || tag === TAG_GPS_LNG_REF) && type === TYPE_ASCII && n >= 1 && n <= 4) {
      const at = valueAt(e, n, tiff, buf, little);
      if (at < tiff || at + n > end) continue;
      const v = buf.toString('latin1', at, at + n).replace(/\0+$/, '');
      if (tag === TAG_GPS_LAT_REF) latRef = v; else lngRef = v;
      continue;
    }
    if ((tag === TAG_GPS_LAT || tag === TAG_GPS_LNG) && type === TYPE_RATIONAL && n === 3) {
      const at = valueAt(e, n * 8, tiff, buf, little);
      if (at < tiff || at + 24 > end) continue;
      const parts = [rational(buf, at, little, end), rational(buf, at + 8, little, end), rational(buf, at + 16, little, end)];
      if (tag === TAG_GPS_LAT) lat = parts; else lng = parts;
      continue;
    }
    if (tag === TAG_GPS_DATESTAMP && type === TYPE_ASCII && n >= 10 && n <= 20) {
      const at = valueAt(e, n, tiff, buf, little);
      if (at < tiff || at + n > end) continue;
      dateStamp = buf.toString('latin1', at, at + n).replace(/\0+$/, '').trim();
      continue;
    }
    if (tag === TAG_GPS_H_ERROR && type === TYPE_RATIONAL && n === 1) {
      const at = valueAt(e, 8, tiff, buf, little);
      if (at < tiff || at + 8 > end) continue;
      const v = rational(buf, at, little, end);
      if (v != null && v >= 0 && v < 1_000_000) hError = v;
    }
  }

  if (!lat || !lng) return null;
  const latitude = toDecimal(lat, latRef, 'N', 'S');
  const longitude = toDecimal(lng, lngRef, 'E', 'W');
  if (latitude == null || longitude == null) return null;
  /* A photograph with no fix is written by some phones as 0/0, which decodes to
     the Gulf of Guinea. Refused, because "null island" is the classic way a
     geotag feature ends up placing work orders in the Atlantic. */
  if (Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  const takenOn = /^\d{4}:\d{2}:\d{2}$/.test(dateStamp) ? dateStamp.replace(/:/g, '-') : null;
  return {
    latitude: Math.round(latitude * 1e6) / 1e6,
    longitude: Math.round(longitude * 1e6) / 1e6,
    accuracyMetres: hError == null ? null : Math.round(hError * 10) / 10,
    takenOn,
  };
}

/**
 * Where this photograph says it was taken, or null.
 *
 * Null covers every uninteresting case as well as every malformed one: not a
 * JPEG, no EXIF, EXIF with no GPS directory, a GPS directory with no usable
 * fix. All of them mean the same thing to the caller, which is to ask the
 * resident instead.
 */
/** Build 53: an iPhone HEIC (or HEIF, AVIF, TIFF-based RAW) photo keeps the same
 *  EXIF block, "Exif\0\0" then a TIFF header, inside its own container rather
 *  than in a JPEG APP1 segment. The block is found by its signature and read by
 *  the same parser. Only the first few megabytes are searched: metadata sits at
 *  the front of these files. */
function geotagFromContainer(buf: Buffer): PhotoGeotag | null {
  const limit = Math.min(buf.length, 4 * 1024 * 1024);
  const sig = Buffer.from('Exif\0\0', 'latin1');
  let from = 0;
  for (let n = 0; n < 8; n++) {
    const i = buf.indexOf(sig, from);
    if (i < 0 || i >= limit) return null;
    const bom = i + 8 <= buf.length ? buf.readUInt16BE(i + 6) : 0;
    if (bom === 0x4949 || bom === 0x4d4d) { const g = geotagFromApp1(buf, i, Math.min(buf.length, i + 1024 * 1024)); if (g) return g; }
    from = i + 6;
  }
  return null;
}

export function readGeotag(buf: Buffer): PhotoGeotag | null {
  try {
    if (!isJpeg(buf)) return geotagFromContainer(buf);
    let at = 2;
    for (let seg = 0; seg < MAX_SEGMENTS; seg++) {
      // Markers are 0xFF followed by a type. Padding 0xFF bytes between
      // segments are legal, so they are skipped rather than treated as the end.
      while (at < buf.length && buf[at] === 0xff) at++;
      if (at >= buf.length) return null;
      const marker = buf[at];
      at++;
      // Start of scan: the compressed image data begins and there is no further
      // metadata to find. Also the standalone markers, which carry no length.
      if (marker === 0xda || marker === 0xd9) return null;
      if (marker >= 0xd0 && marker <= 0xd7) continue;
      if (at + 2 > buf.length) return null;
      const length = buf.readUInt16BE(at);
      if (length < 2) return null;
      const payload = at + 2;
      const segEnd = at + length;
      if (segEnd > buf.length) return null;
      if (marker === 0xe1) {
        const found = geotagFromApp1(buf, payload, segEnd);
        if (found) return found;
        // Some files carry several APP1 segments (EXIF then XMP). Keep walking.
      }
      at = segEnd;
    }
    return null;
  } catch {
    /* Any read that got past a bounds check it should not have. A photograph
       that crashes the parser must still upload: the picture is the evidence and
       the coordinates are a convenience. */
    return null;
  }
}

/**
 * Is this fix plausible for an Australian council?
 *
 * Not security, and not an attempt to validate the council's own boundary, which
 * this module has no business knowing. It is the cheap check that catches the
 * one everyday mistake: a photograph from a holiday, still in the camera roll,
 * attached to a report about the street outside. A fix in Fiji is not a near
 * miss to be nudged onto the nearest kerb, it is a photograph of something else,
 * and the resident should be asked rather than corrected.
 *
 * The box is generous on purpose: continental Australia plus Tasmania, Norfolk
 * Island and the external territories a NSW council might plausibly deal with.
 */
export function withinAustralia(lat: number, lng: number): boolean {
  return lat >= -44.5 && lat <= -9.0 && lng >= 112.0 && lng <= 169.5;
}
