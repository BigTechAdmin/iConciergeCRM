/* =============================================================================
 * What ARE these bytes? — image identification by magic number.
 *
 * ---- WHY THIS EXISTS --------------------------------------------------------
 * Everywhere else in this product that accepts a picture, it decides what the
 * picture IS from the `contentType` the client sent (portal.service.ts's
 * SAFE_IMAGE_TYPES) or from the file extension. That is the right check in those
 * places and it is not a sufficient one here, for a reason that is specific to
 * this file's caller:
 *
 *   The council's logo is served INLINE, from the API's own origin, to a page
 *   with NO SESSION — the resident sign-in screen and the staff sign-in screen.
 *
 * `image/svg+xml` is an image only in name: it is an XML document that may carry
 * <script>, and a script served inline from our origin runs with our origin's
 * privileges. That exact defect was found in the resident photo path — an SVG
 * was accepted as a pothole photo and served back inline with its stored content
 * type — and the fix there was an allow-list of real photo formats. An
 * allow-list of DECLARED types is enough when the declaring party is the same
 * party that will be harmed; it is not enough when the bytes are published to
 * every visitor of a signed-out page, because then "the client said image/png"
 * is simply an attacker's sentence about an attacker's file.
 *
 * So this file asks the bytes. `X-Content-Type-Options: nosniff` is the other
 * half of the same rule: we decide the type from the content and then forbid the
 * browser from having a different opinion.
 *
 * ---- WHY SVG IS NOT ON THE LIST ---------------------------------------------
 * A council will ask, because their logo is very often an SVG. The answer is
 * that accepting it safely would need a sanitiser — an XML parser plus an
 * element/attribute allow-list plus a policy on external references, xlink:href,
 * <foreignObject>, CSS url() and event-handler attributes — and every one of
 * those has been a published bypass in some other product's sanitiser. A
 * dependency-free ERP that a council installs offline should not be shipping the
 * fourth attempt at that. A PNG export of the same logo is one menu item away in
 * every tool that produced the SVG, and it is what a rate notice needs anyway.
 *
 * Note the ASYMMETRY with the brand.json fallback, which does still accept
 * `logo: "brand.svg"`. That file is placed on the server's own disk by whoever
 * administers the server, and is served by the static server from the site
 * folder — a different origin from the API and a different trust boundary
 * entirely. An upload arrives over the network from a browser; a file in the
 * install folder arrives from the person who owns the install.
 *
 * ---- SCOPE ------------------------------------------------------------------
 * Deliberately tiny and deliberately dependency-free: four raster formats, read
 * from the first bytes. It is not a decoder and makes no claim that the rest of
 * the file is well-formed — the claim it makes is the one that matters, which is
 * that these bytes are NOT a document a browser would execute.
 * ===========================================================================*/

/** The formats a council logo may be, and what we will call them on the way
 *  back out. The stored type is OURS, derived here — never the uploader's. */
export type ImageKind = { mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; label: string; ext: string };

const ascii = (buf: Buffer, at: number, s: string) =>
  buf.length >= at + s.length && buf.toString('latin1', at, at + s.length) === s;

/**
 * Identify a raster image from its leading bytes, or null for "not one of ours".
 *
 * Null covers every rejection this needs to make and they are deliberately not
 * distinguished: an SVG, a PDF, a ZIP, an HTML page and forty bytes of noise are
 * all "that is not a picture we can use", and the caller says so in one sentence
 * a council officer can act on rather than teaching them our taxonomy.
 */
export function identifyImage(buf: Buffer | null | undefined): ImageKind | null {
  if (!buf || buf.length < 12) return null;

  // PNG — the eight-byte signature, which includes \r\n and ^Z precisely so that
  // a file mangled by an FTP client in text mode fails to match.
  if (buf[0] === 0x89 && ascii(buf, 1, 'PNG\r\n\x1a\n')) return { mime: 'image/png', label: 'PNG', ext: 'png' };

  // JPEG — SOI followed by the first marker. Same test as image-thumbnail.ts's
  // isJpeg(), which sniffs for the same reason: phones declare `image/jpg`,
  // `image/pjpeg` and `application/octet-stream` for identical files.
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', label: 'JPEG', ext: 'jpg' };

  // GIF — both versions in the wild.
  if (ascii(buf, 0, 'GIF87a') || ascii(buf, 0, 'GIF89a')) return { mime: 'image/gif', label: 'GIF', ext: 'gif' };

  // WebP — a RIFF container whose form type is WEBP. Both halves are required:
  // RIFF alone is also WAV and AVI.
  if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WEBP')) return { mime: 'image/webp', label: 'WebP', ext: 'webp' };

  return null;
}

/** The formats named in a sentence, for the message shown on a refusal. */
export const SUPPORTED_IMAGE_LABELS = 'PNG, JPEG, GIF or WebP';
