/* ============================================================================
 * THE CONTENT TYPES A BROWSER WILL EXECUTE, IN ONE PLACE.
 *
 * Four services accept an uploaded file and each wrote its own rule about what
 * is allowed. Two of them got it right. Two did not, and the two that did not
 * are the two a staff member uses every day:
 *
 *   servicerequests  `c.startsWith('image/') || c.startsWith('text/')` - which is
 *                    true of `image/svg+xml` and of `text/html` - and the
 *                    controller serves the bytes back with the stored content
 *                    type and `Content-Disposition: inline`. Worse, the staff web
 *                    app fetches an attachment and opens it with
 *                    `URL.createObjectURL`, so the document runs at the STAFF
 *                    APP'S OWN ORIGIN, which is where the session token lives.
 *   org              the same rule, on the table holding employment contracts,
 *                    disciplinary records and WHS incident reports.
 *
 * An SVG is not a picture. It is an XML document that may carry `<script>` and
 * `onload=`, and every browser executes it when the file is rendered rather than
 * downloaded. `text/html` needs no explanation.
 *
 * The comment in the resident upload path asserted "the staff attachment service
 * refuses SVG and HTML" - which was true of one of the two services it could have
 * meant. Four copies of a security rule is three opportunities for exactly that.
 * So the rule lives here now, once, and each service states what it additionally
 * ACCEPTS rather than restating what everything must refuse.
 * ==========================================================================*/

/**
 * Strip the parameters and the casing before comparing anything.
 *
 * `IMAGE/SVG+XML; charset=utf-8` is an SVG, and a comparison against the raw
 * header value walks straight past it.
 */
export function bareContentType(ct: string): string {
  return String(ct || '').toLowerCase().split(';')[0].trim();
}

/**
 * True for a type a browser may execute if it is ever rendered rather than
 * downloaded. Refused on upload by every path in this product, whatever else
 * that path allows, and independently of the download headers: a deny list at
 * the door and a forced download on the way out are two defences and this
 * product wants both, because either one can be got wrong on its own.
 */
export function executesInBrowser(ct: string): boolean {
  const c = bareContentType(ct);
  return c === 'text/html'
    || c === 'application/xhtml+xml'
    || c === 'image/svg+xml'
    || c === 'text/xml'
    || c.startsWith('application/xml')
    || c === 'text/javascript'
    || c === 'application/javascript'
    || c === 'application/ecmascript'
    || c === 'image/svg';
}

/**
 * The office and image types every attachment path in this product accepts.
 * `application/octet-stream` is here because a browser sends it for a file it
 * cannot identify, and refusing it would refuse ordinary uploads; it is safe
 * only because nothing serves it back inline.
 */
export function ordinaryAttachmentType(ct: string): boolean {
  const c = bareContentType(ct);
  if (executesInBrowser(c)) return false;
  return /^image\//.test(c)
    || /^text\//.test(c)
    || c === 'application/pdf'
    || c === 'application/msword'
    || c === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || c === 'application/vnd.ms-excel'
    || c === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    || c === 'application/octet-stream';
}

/**
 * The response headers that make a stored file inert however it is opened.
 *
 * `attachment` rather than `inline`, because inline is what turns a stored file
 * into a page at the serving origin. `nosniff` so a mislabelled file is not
 * re-identified as something executable. And a CSP of its own, because the
 * application's CSP does not travel with a `blob:` navigation, which is exactly
 * how the staff app opens an attachment.
 */
export function inertFileHeaders(contentType: string, filename: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  };
}
