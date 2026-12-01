/* =============================================================================
 * sanitizeRichHtml — a small, allow-list HTML sanitiser for the ONE kind of
 * rich text this product stores: Knowledge Base article bodies.
 *
 * ## Why this file exists (and why it is hand-written)
 * A KB body is authored in a contentEditable box (`document.execCommand`), can be
 * generated from a remote page ("generate from this URL"), and is later rendered
 * back to staff through `dangerouslySetInnerHTML` AND into an `<iframe srcdoc>`
 * (the email preview). An iframe's srcdoc EXECUTES `<script>` in our own origin,
 * and the staff session token lives in localStorage — so an unsanitised body is
 * not a cosmetic bug, it is staff session theft by anyone who can save an article
 * (kb.edit) or poison a page the "generate from URL" feature is pointed at.
 *
 * The delivered zip installs on a council machine that may have no internet, so a
 * dependency in a rendering/security path is a deployment risk we do not take
 * (see the brief's "no new npm dependencies"). This is therefore written as if it
 * were the library, and it follows the two rules that keep hand-rolled sanitisers
 * from being trivially bypassed:
 *
 *   1. ALLOW-LIST, never deny-list. Every tag and every attribute the output may
 *      contain is named here; ANYTHING not named is dropped. A deny-list ("strip
 *      <script>") is how these get bypassed — <svg><style>, <math>, mutation-XSS,
 *      an event handler nobody thought of. We emit a controlled subset and
 *      nothing else, re-serialised from a parse rather than patched in place, so
 *      the output cannot smuggle a construct the input invented.
 *
 *   2. Treat URL attributes as hostile. `href`/`src` values are entity-decoded
 *      and stripped of ALL whitespace/control characters BEFORE the scheme is
 *      checked, because `java&#115;cript:`, `java\tscript:` and `  javascript:`
 *      all mean `javascript:` to a browser. Only http/https/mailto/tel and
 *      genuinely relative URLs survive; `javascript:`, `data:` (an SVG/script
 *      vector), `vbscript:`, `file:` and friends do not.
 *
 * Deliberately dropped, always: every `on*` event handler (in any casing),
 * `style` (carries `expression()` / `url(javascript:)` and is an exfil channel),
 * `srcdoc`, `class`/`id` (not needed and a CSS-injection foothold), and the
 * raw-text elements `<script>`/`<style>` including their CONTENT — the script
 * body must not survive as text either.
 *
 * This is not a general-purpose sanitiser and does not try to be. It is exactly
 * as permissive as a knowledge-base article needs and no more.
 * ===========================================================================*/

/** Tags allowed in the output, mapped to the attributes each may keep. Anything
 *  not listed is removed (its text content is kept, except for RAW_TEXT tags). */
const ALLOWED: Record<string, Set<string>> = {
  // Structure / headings
  h1: s(), h2: s(), h3: s(), h4: s(), h5: s(), h6: s(),
  p: s(), br: s(), hr: s(), div: s(), span: s(), blockquote: s(),
  // Inline emphasis (what execCommand bold/italic/underline produce)
  b: s(), strong: s(), i: s(), em: s(), u: s(), s: s(), strike: s(),
  small: s(), sub: s(), sup: s(), mark: s(), code: s(), pre: s(),
  // Lists
  ul: s(), ol: s('start', 'type'), li: s('value'),
  // Links and images — the only tags allowed to carry a URL
  a: s('href', 'title', 'target', 'rel', 'name'),
  img: s('src', 'alt', 'title', 'width', 'height'),
  // Simple tables (KB articles legitimately use them)
  table: s(), thead: s(), tbody: s(), tfoot: s(), caption: s(),
  tr: s(), th: s('colspan', 'rowspan', 'scope'), td: s('colspan', 'rowspan'),
};
function s(...a: string[]) { return new Set(a); }

/** Void elements — emitted self-closing, never given a close tag. */
const VOID = new Set(['br', 'hr', 'img']);

/** Tags whose CONTENT is raw text and must be dropped wholesale, not kept as
 *  text (or the script/style source would survive the strip). */
const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'xmp', 'iframe', 'noframes']);

/** URL schemes a link/image may use. Everything else — javascript:, data:,
 *  vbscript:, file:, blob:, about: — is refused. Relative and anchor URLs (no
 *  scheme) are allowed, which is what an attachment path (/api/kb/attachments/…)
 *  and an in-page anchor are. */
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

/** A conservative cap so a pathological body cannot turn the sanitiser into a
 *  denial of service. A knowledge-base article is prose, not a megabyte of
 *  markup; anything past this is truncated before parsing. */
const MAX_LEN = 512 * 1024;

/** Decode the HTML entities that matter for URL-scheme smuggling, then the
 *  ampersand last so a literal "&amp;#58;" is not double-decoded into ":". */
function decodeEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_m, d) => cp(parseInt(d, 10)))
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '\t').replace(/&newline;/gi, '\n')
    .replace(/&sol;/gi, '/').replace(/&NewLine;/g, '\n')
    .replace(/&amp;/gi, '&');
}
function cp(n: number): string { try { return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; } }

/** Escape text so it can never open a tag or an entity when placed in HTML. */
function escapeText(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
/** Escape an attribute value for emission inside double quotes. */
function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Is this href/src value safe to keep? Returns the (unescaped) value or null. */
function safeUrl(raw: string): string | null {
  // Decode entities and remove EVERY whitespace/control character anywhere in the
  // string before deciding — browsers ignore those inside a scheme, so a check
  // that does not remove them is a check a "java\tscript:" URL walks straight
  // through.
  const decoded = decodeEntities(raw).replace(/[\u0000-\u0020]+/g, '');
  const low = decoded.toLowerCase();
  if (!low) return null;
  // Relative, absolute-path or anchor URLs carry no scheme and are safe.
  if (low.startsWith('/') || low.startsWith('#') || low.startsWith('./') || low.startsWith('../') || low.startsWith('?')) return raw.trim();
  const m = low.match(/^([a-z][a-z0-9+.-]*):/);
  if (!m) return raw.trim();                 // no scheme → relative, safe
  return SAFE_SCHEMES.has(m[1]) ? raw.trim() : null;
}

interface Attr { name: string; value: string }

/** Parse the attributes of one start tag (everything after the tag name up to
 *  the closing '>'). Handles quoted, single-quoted and unquoted values. */
function parseAttrs(src: string): Attr[] {
  const attrs: Attr[] = [];
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (!m[1]) break;
    const name = m[1].toLowerCase();
    const value = m[3] ?? m[4] ?? m[5] ?? '';
    attrs.push({ name, value });
  }
  return attrs;
}

/** Rebuild the safe attribute string for an allowed tag. */
function cleanAttrs(tag: string, attrs: Attr[]): string {
  const allowed = ALLOWED[tag];
  const out: string[] = [];
  let linkForcedTarget = false;
  for (const a of attrs) {
    // Event handlers and the srcdoc/style/class/id foothold attributes are
    // dropped unconditionally, before the per-tag allow-list even runs, so a new
    // allowed tag can never accidentally re-admit them.
    if (a.name.startsWith('on')) continue;
    if (a.name === 'style' || a.name === 'srcdoc' || a.name === 'class' || a.name === 'id') continue;
    if (!allowed.has(a.name)) continue;
    if (a.name === 'href' || a.name === 'src') {
      const safe = safeUrl(a.value);
      if (safe == null) continue;             // unsafe scheme → drop the attribute
      out.push(`${a.name}="${escapeAttr(safe)}"`);
    } else if (a.name === 'target') {
      // A link that opens a new tab must not hand the opener a window reference.
      out.push('target="_blank"');
      linkForcedTarget = true;
    } else {
      out.push(`${a.name}="${escapeAttr(a.value)}"`);
    }
  }
  if (tag === 'a' && linkForcedTarget) out.push('rel="noopener noreferrer"');
  return out.length ? ' ' + out.join(' ') : '';
}

/**
 * Sanitise a rich-text HTML string to the allow-list above. Returns a string
 * safe to place into innerHTML or an iframe srcdoc. Never throws — on any
 * internal error it returns '' rather than risk emitting the input unchanged.
 */
export function sanitizeRichHtml(input: string | null | undefined): string {
  if (input == null) return '';
  try {
    let src = String(input);
    if (src.length > MAX_LEN) src = src.slice(0, MAX_LEN);
    let out = '';
    let i = 0;
    const openStack: string[] = [];
    while (i < src.length) {
      const lt = src.indexOf('<', i);
      if (lt < 0) { out += escapeText(src.slice(i)); break; }
      if (lt > i) out += escapeText(src.slice(i, lt));

      // Comments and declarations: <!-- … -->, <!doctype …>, <![CDATA[…]]> — all
      // dropped entirely (conditional comments and CDATA are classic bypasses).
      if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? src.length : e + 3; continue; }
      if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) { const e = src.indexOf('>', lt + 1); i = e < 0 ? src.length : e + 1; continue; }

      // A tag. Find its closing '>', skipping '>' that sit inside quoted values.
      const close = findTagEnd(src, lt);
      if (close < 0) { out += escapeText(src.slice(lt)); break; }
      const rawTag = src.slice(lt + 1, close);   // between < and >
      i = close + 1;

      const isEnd = rawTag.startsWith('/');
      const nameMatch = rawTag.replace(/^\//, '').match(/^([a-zA-Z][a-zA-Z0-9]*)/);
      if (!nameMatch) continue;                  // e.g. "< 3" already handled, junk dropped
      const tag = nameMatch[1].toLowerCase();

      if (RAW_TEXT.has(tag)) {
        // Drop the element AND its content up to the matching close tag, so the
        // script/style source never survives as text.
        if (!isEnd) {
          const endRe = new RegExp(`</\\s*${tag}\\s*>`, 'i');
          const rest = src.slice(i);
          const em = rest.match(endRe);
          i += em ? (em.index! + em[0].length) : rest.length;
        }
        continue;
      }

      if (!ALLOWED[tag]) continue;               // disallowed tag → drop markup, keep following text

      if (isEnd) {
        // Emit the close only if it matches something we opened (avoids stray
        // </p> re-balancing the document in a surprising way).
        const idx = openStack.lastIndexOf(tag);
        if (idx >= 0) { out += `</${tag}>`; openStack.splice(idx, 1); }
        continue;
      }

      const attrs = parseAttrs(rawTag.slice(nameMatch.index! + tag.length));
      const attrStr = cleanAttrs(tag, attrs);
      const selfClose = VOID.has(tag) || /\/\s*$/.test(rawTag);
      if (selfClose || VOID.has(tag)) {
        out += `<${tag}${attrStr}>`;             // void elements need no close tag
      } else {
        out += `<${tag}${attrStr}>`;
        openStack.push(tag);
      }
    }
    // Close anything left open, innermost first, so the fragment is balanced.
    for (let k = openStack.length - 1; k >= 0; k--) out += `</${openStack[k]}>`;
    return out;
  } catch {
    return '';
  }
}

/** Find the index of the '>' that ends the tag started at `lt`, ignoring any
 *  '>' inside a quoted attribute value. Returns -1 if the tag is never closed. */
function findTagEnd(src: string, lt: number): number {
  let j = lt + 1;
  let quote = '';
  while (j < src.length) {
    const ch = src[j];
    if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return j;
    j++;
  }
  return -1;
}

/**
 * Build 39: the words of a formatted field, for a place that shows plain text (the resident
 * app, the assistant's reply, an SMS). Paragraphs, line breaks and list items become new lines;
 * a list item starts with "- "; every tag is dropped and the common entities are decoded. Text
 * that was never HTML comes back unchanged.
 */
export function htmlToPlainText(input: string | null | undefined): string {
  if (input == null) return '';
  const s = String(input);
  if (!/<[a-z!/][^>]*>/i.test(s)) return s;
  return s
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n- ')
    .replace(/<\s*\/\s*(p|div|h[1-6]|li|ul|ol|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
