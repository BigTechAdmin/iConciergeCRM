/* =============================================================================
 * LGERP — THE ONE COMMENT STRIPPER THE SOURCE-READING SUITES SHARE.
 *
 * ========================= WHY THIS FILE EXISTS ==============================
 *
 * Several gate suites do not talk to the database at all: they read the
 * product's own source and assert properties of it. That a screen has no
 * private date or money formatter. That no consequential action asks through the
 * browser's own confirm(). That a live region is mounted BEFORE it has anything
 * to say. That a required field names itself. That a register admits when its
 * load failed. That a tap target has real width and height, because React Native
 * Web's Pressable ignores hitSlop entirely.
 *
 * Every one of those is measured over source with the comments taken out, and it
 * has to be: these files explain themselves at length and those explanations
 * QUOTE the broken code they replaced. A scan that reads comments finds the
 * defect it is looking for written out in prose above the fix and fails a file
 * that is correct — or, worse, finds the fix described in a sentence and passes a
 * file that is broken.
 *
 * So the comment stripper is load-bearing for the numbers those suites report.
 * It used to be two regular expressions, COPIED, and by the time anybody counted
 * there were twenty-two of them in db/residentmoduletest.js alone, eleven of those
 * also carrying a third for JSX comments, plus the one in db/staffnavtest.js. Not
 * one of them knew that a string literal exists.
 *
 * THAT IS WHAT WENT WRONG. A comment opener inside a string opened a comment as
 * far as a regular expression is concerned, and everything up to the next real
 * closer became invisible to every check in the file. The wildcard in
 * `accept="image/*,application/pdf"` on a file picker IS a comment opener. So is
 * the tail of a regular expression that ends in an escaped slash. What that cost:
 *
 *   • in the STAFF app, five sites, 92 lines, every one of them a photo or
 *     attachment upload path (ServiceRequestsWorkspace's IntakeFields, the top of
 *     WasteWorkspace's WasteActivity, the iWasteless photo picker, the venue photo
 *     picker and delete block, and the whole head of Attachments.tsx). Hidden in
 *     there were four real defects: a mandatory intake field marked with a
 *     hand-written asterisk and no aria-required, two photo pickers that were
 *     mouse-only because a hidden file input inside a label is not focusable, and
 *     a FileReader with no onerror on three photo screens, so a photo the browser
 *     could not read did nothing at all and said nothing.
 *   • in the RESIDENT app, apps/mobile/src/util/image.ts, where
 *     `input.accept = 'application/pdf,image/*'` hid 28 lines — the whole of the
 *     web-fallback document picker — plus four single-line tails in apiBase.ts
 *     and ContactScreen.tsx where a regular expression ended in an escaped slash.
 *
 * A gate with a hole in it is worse than a gate with a known gap: every number it
 * reports is quietly wrong and nobody knows by how much.
 *
 * ONE CAPABILITY, ONE PLACE. This codebase asserts that rule about the product
 * (there are checks elsewhere insisting the picker component is not reimplemented
 * per screen) and the gate's own tooling now obeys it too. Twenty-three copies of a
 * helper is twenty-three chances for one to be fixed and twenty-two to stay broken,
 * which is exactly what happened: the lexer below was written once, in
 * db/staffnavtest.js, and twenty-two copies of the broken version went on shipping
 * numbers beside it in db/residentmoduletest.js.
 *
 * ========================== WHAT THIS HANDLES ===============================
 *
 *   • block comments and line comments, which are what it is for;
 *   • single and double quoted string literals, so `accept="image/*"` is data;
 *   • template literals, INCLUDING their `${ }` holes, which are code and so are
 *     stripped in turn. A template's literal TEXT is data, which is why the SQL
 *     comments inside the API's query templates survive: they are not JavaScript
 *     comments;
 *   • regular expression literals, because a pattern ending in an escaped slash
 *     contains the two characters of a line-comment opener and used to eat the
 *     rest of its line. That cost the tail of thirteen lines in the staff app and
 *     four in the resident app.
 *
 * PROVEN, not asserted: every range this removes from all 660 .ts and .tsx files
 * under apps/web/src, apps/api/src and apps/mobile/src is exactly a comment range
 * reported by the TypeScript compiler's own parser, in both directions, with
 * nothing extra and nothing missed — re-run against the resident app when this
 * became the shared copy, because the staff app's constructs are not the resident
 * app's. It also reads all 680 .ts/.tsx/.js/.cjs files of the three apps, the
 * service worker and both static servers among them, without once reaching the
 * loud failure below. That check needs typescript, which these suites will not
 * depend on, so the property is held here by the synthetic cases in `CASES`
 * below, which both suites run, plus named real sites in each suite.
 *
 * ====================== WHAT IT DELIBERATELY DOES NOT =======================
 *
 * IT IS NOT A JSX PARSER, and the one thing that costs is JSX text: in
 * `<p>the council's own words</p>` the apostrophe is prose, not a quote. So a
 * quote only opens a string here when BOTH of these hold, which is what the two
 * guards below are:
 *
 *   • the character before it cannot end an expression (not a letter, digit, `_`,
 *     `$`, `)`, `]` or another quote), because a string literal never follows
 *     one and `council's` always does;
 *   • the closing quote is on the SAME LINE, because a quoted string cannot
 *     span a newline in JavaScript, while prose can.
 *
 * Anything else is read as ordinary text and scanning carries on, so an
 * apostrophe cannot hide the rest of a screen.
 *
 * AND IT FAILS LOUDLY RATHER THAN QUIETLY. Two things throw rather than guess,
 * because both of them are how the old hole did its damage:
 *
 *   • an unterminated block comment, which is a marker that opened and never
 *     closed;
 *   • a comment marker inside something that LOOKS like a string but sits in a
 *     position where JavaScript does not expect a value (after `>` or `}` or a
 *     word, which is where JSX prose lives). Masking that would be guessing, so
 *     it stops the suite and names the file line instead.
 *
 * It also does not decide `/` by grammar: a regular expression is recognised
 * only after one of the handful of characters or keywords that can precede one,
 * and only when it closes on the same line, because `</div>` and
 * `<b>{a}</b> / {b}` are both a `/` after a `>` and neither is a regex.
 *
 * BECAUSE IT THROWS, IT WANTS A WHOLE FILE. Several of the copies it replaces
 * sliced a file first and stripped the fragment — a fetch handler out of sw.js, a
 * <nav> out of App.tsx. A fragment can start inside a template literal or end
 * inside a block comment, and this would then stop the suite over source that is
 * perfectly valid. Strip the whole file, then slice the result; where the slice
 * indices were measured on the raw text, use `codeKeepingLines`, whose output is
 * the same length as its input so every offset and line number still lines up.
 *
 * =========================== THE TWO VARIANTS ===============================
 *
 *   code(src)             — each comment becomes a single space. Shortest output,
 *                           and what every count in db/staffnavtest.js is
 *                           baselined against, so it must not change.
 *   codeKeepingLines(src) — each comment becomes the same number of characters,
 *                           newlines kept, so a failure can name a line number a
 *                           person can go to and a slice taken at a raw offset is
 *                           still the right slice.
 *
 * Both are the SAME lexer with a different replacement, deliberately, so a fix to
 * one is a fix to both. htmlCode() is the odd one out and says so at its own
 * definition.
 *
 * No dependencies. Runs under plain `node`.
 * ===========================================================================*/

const CANNOT_PRECEDE_A_QUOTE = /[A-Za-z0-9_$)\]'"`]/;
/* Where JavaScript expects a VALUE, and so where a quote unambiguously opens a
   string. Used only to decide whether masking a comment marker is a guess. `>`
   and `}` are deliberately absent: they are where JSX prose starts. */
const VALUE_EXPECTED_AFTER = new Set(['=', '(', ',', '[', ':', '?', '+', ';', '&', '|', '!', '{', '\n']);
const REGEX_ALLOWED_AFTER = new Set(['(', ',', '=', '!', ':', '?', '&', '|', '[', '{', ';', '\n']);
const REGEX_ALLOWED_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'case',
  'delete', 'void', 'await', 'yield', 'throw', 'do', 'else']);

function stripPrevChar(src, i) {
  let j = i - 1;
  while (j >= 0 && (src[j] === ' ' || src[j] === '\t')) j--;
  return j < 0 ? '\n' : src[j];
}
function stripPrevWord(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  const e = j + 1;
  while (j >= 0 && /[A-Za-z0-9_$]/.test(src[j])) j--;
  return src.slice(j + 1, e);
}
function stripBail(src, at, why) {
  const line = src.slice(0, at).split('\n').length;
  const a = src.lastIndexOf('\n', at) + 1;
  let b = src.indexOf('\n', at); if (b < 0) b = src.length;
  throw new Error(`code(): ${why}, at line ${line}: ${src.slice(a, b).trim().slice(0, 130)}`);
}
/** Index of the quote closing a same-line string literal that opens at i, or -1. */
function stripQuoteEnd(src, i) {
  const q = src[i];
  if (CANNOT_PRECEDE_A_QUOTE.test(stripPrevChar(src, i))) return -1;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') { j++; continue; }
    if (c === '\n') return -1;
    if (c === q) return j;
  }
  return -1;
}
/** Index of the `/` closing a same-line regular expression literal at i, or -1. */
function stripRegexEnd(src, i) {
  if (!REGEX_ALLOWED_AFTER.has(stripPrevChar(src, i))
    && !REGEX_ALLOWED_AFTER_WORD.has(stripPrevWord(src, i))) return -1;
  if (src[i + 1] === '/' || src[i + 1] === '*') return -1;   // a comment, not a regex
  let inClass = false;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') { j++; continue; }
    if (c === '\n') return -1;
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      let k = j + 1;
      while (k < src.length && /[dgimsuvy]/.test(src[k])) k++;
      return k - 1;
    }
  }
  return -1;
}
/** Index of the `}` closing a `${` hole that opens at `from`. */
function stripHoleEnd(src, from) {
  let depth = 1;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) stripBail(src, i, 'unterminated block comment inside a template hole');
      i = e + 1; continue;
    }
    if (c === '/' && src[i + 1] === '/' && src[i - 1] !== ':') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === "'" || c === '"') { const e = stripQuoteEnd(src, i); if (e >= 0) i = e; continue; }
    if (c === '`') { i = stripTemplateEnd(src, i); continue; }
    if (c === '/') { const e = stripRegexEnd(src, i); if (e >= 0) i = e; continue; }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; if (depth === 0) return i; continue; }
  }
  return stripBail(src, from, 'unterminated ${ } hole in a template literal');
}
/** Index of the backtick closing the template literal that opens at i. */
function stripTemplateEnd(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') { j++; continue; }
    if (c === '`') return j;
    if (c === '$' && src[j + 1] === '{') { j = stripHoleEnd(src, j + 2); continue; }
  }
  return stripBail(src, i, 'unterminated template literal');
}

/* The two replacements, and the only difference between the two variants. Both
   are applied to the WHOLE comment text including its markers. */
const AS_ONE_SPACE = () => ' ';
const AS_BLANKS = (text) => text.replace(/[^\n]/g, ' ');

function lex(src, blank) {
  const n = src.length;
  let out = '';
  for (let i = 0; i < n;) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {              // block comments, JSX comments included
      const end = src.indexOf('*/', i + 2);
      if (end < 0) stripBail(src, i, 'unterminated block comment');
      out += blank(src.slice(i, end + 2)); i = end + 2; continue;
    }
    if (c === '/' && src[i + 1] === '/' && src[i - 1] !== ':') {   // line comments, without eating '://'
      let j = i + 2; while (j < n && src[j] !== '\n') j++;
      out += blank(src.slice(i, j)); i = j; continue;
    }
    if (c === "'" || c === '"') {
      const end = stripQuoteEnd(src, i);
      if (end < 0) { out += c; i++; continue; }         // prose, e.g. the apostrophe in "council's"
      const text = src.slice(i, end + 1);
      if (/\/\*|\/\//.test(text) && !VALUE_EXPECTED_AFTER.has(stripPrevChar(src, i))) {
        stripBail(src, i, 'cannot tell whether a comment marker is inside a string literal or inside JSX prose');
      }
      out += text; i = end + 1; continue;
    }
    if (c === '`') {
      const end = stripTemplateEnd(src, i);
      let body = '';
      for (let j = i + 1; j < end;) {
        if (src[j] === '\\') { body += src.slice(j, j + 2); j += 2; continue; }
        if (src[j] === '$' && src[j + 1] === '{') {      // a hole is code, so strip it in turn
          const h = stripHoleEnd(src, j + 2);
          body += '${' + lex(src.slice(j + 2, h), blank) + '}';
          j = h + 1; continue;
        }
        body += src[j]; j++;
      }
      out += '`' + body + '`'; i = end + 1; continue;
    }
    if (c === '/') {
      const end = stripRegexEnd(src, i);
      if (end >= 0) { out += src.slice(i, end + 1); i = end + 1; continue; }
      out += c; i++; continue;
    }
    out += c; i++;
  }
  return out;
}

/** Code only, each comment collapsed to a single space. */
function code(src) { return lex(String(src == null ? '' : src), AS_ONE_SPACE); }

/**
 * Code only, LENGTH AND LINE NUMBERS PRESERVED: every comment becomes the same
 * number of characters, with its newlines kept. Use this wherever a failure names
 * a line, or wherever an offset was measured on the raw text and the slice has to
 * still be the right slice.
 */
function codeKeepingLines(src) { return lex(String(src == null ? '' : src), AS_BLANKS); }

/**
 * HTML comments, and the CSS comments inside a <style> block.
 *
 * NOT the lexer, and it does not pretend to be: an .html file is not JavaScript,
 * `<!--` has no JavaScript meaning, and the one thing this is used for is
 * apps/web/index.html, where the assertion is that a host name does not appear in
 * the shipped page AT ALL — not even in a note explaining its absence, because
 * vite keeps HTML comments in the built page and a council's security scan greps
 * what ships. There is no string-literal hazard in that file to be blind to, so
 * the honest thing is a small separate function that says what it is rather than
 * a mode flag on something that reads JavaScript.
 */
function htmlCode(src) {
  return String(src == null ? '' : src).replace(/<!--[\s\S]*?-->/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/* ===========================================================================
 * THE SYNTHETIC CASES, WHICH BOTH SUITES RUN.
 *
 * Each case puts a comment marker somewhere that is NOT a comment, and then puts
 * a line of real code between it and the next real comment. The old stripper
 * removed that line, because it read the marker as an opener and ran to the next
 * closer; so the assertion is that the line SURVIVES and the real comment beside
 * it still goes. Checking only that the tail of the file survives would pass
 * against the old stripper, which is why the token sits where it does.
 *
 * The cases cover the STAFF app's constructs (a DOM `accept` attribute, a URL, a
 * pattern ending in an escaped slash) and the RESIDENT app's as well, which are
 * not the same shapes: the resident picker is built in TypeScript rather than
 * written as JSX (`input.accept = '…'`), React Native styles carry no strings at
 * all but the screens are full of apostrophes in `<Text>` prose, and the resident
 * API client builds its base URL out of a template literal whose hole is code.
 *
 * TO SEE THESE FAIL, put back what these suites used to do: one `replace` that
 * struck out everything between a block-comment opener and the next closer, and a
 * second that struck out everything from a line-comment opener to the end of its
 * line, neither of them knowing that a string exists. Several cases go red at
 * once. (That pair cannot be quoted here, because writing the second one out
 * inside a comment would end this comment.)
 * ======================================================================== */
const KEEP = 'THE_STRIPPER_MUST_STILL_SEE_THIS';
const CASES = [
  // --- the staff app's shapes -----------------------------------------------
  ['a block-comment opener inside a double-quoted JSX attribute',
    `<input accept="image/*,application/pdf" />\nconst ${KEEP} = 1;\n/* a real comment */\nconst after = 2;`],
  ['…and inside a single-quoted string',
    `const ACCEPT = 'image/*,application/pdf';\nconst ${KEEP} = 1;\n/* a real comment */\nconst after = 2;`],
  ['a line-comment opener inside a string',
    `const u = 'https://a//b'; const ${KEEP} = 1;\n// a real comment\nconst after = 2;`],
  ['a line-comment opener inside a template literal',
    'const u = `${proto}//${host}/api`; const ' + KEEP + ' = 1;\n// a real comment\nconst after = 2;'],
  ['a line-comment opener inside a regular expression literal',
    `const img = /^image\\//.test(t); const ${KEEP} = 1;\n// a real comment\nconst after = 2;`],
  ['an apostrophe in JSX prose, which is not a string at all',
    `<p>the council's own words</p>\nconst ${KEEP} = 1;\n/* a real comment */\nconst after = 2;`],
  // --- the resident app's shapes, which are different ----------------------
  /* This is the real one, from apps/mobile/src/util/image.ts: the resident
     document picker is not JSX, it assigns `accept` on an input it built, so the
     marker sits after `=` in a plain TypeScript statement rather than inside a
     JSX attribute. It hid 28 lines. */
  ['a block-comment opener assigned to a property, which is the resident document picker',
    `input.accept = 'application/pdf,image/*';\ninput.onchange = () => { const ${KEEP} = 1; };\n/* a real comment */\nconst after = 2;`],
  /* apps/mobile/src/api/apiBase.ts: a pattern that ends in an escaped slash, so
     the two characters of a line-comment opener are the last thing in it. These
     cost only the tail of their own line, which is why they went unnoticed for
     longer than the 28-line one. */
  ['a pattern ending in an escaped slash, which is how the resident API client trims a base URL',
    `const base = raw.replace(/\\/+$/, ''); const ${KEEP} = 1;\n// a real comment\nconst after = 2;`],
  /* React Native prose lives in <Text>, and an apostrophe in it must not open a
     string that then swallows the next real comment. This is the single most
     common construct in the resident app: almost every screen has one. */
  ['an apostrophe in React Native <Text> prose',
    `<Text>Your council's kerbside collection</Text>\nconst ${KEEP} = 1;\n/* a real comment */\nconst after = 2;`],
  /* A template literal in a React Native style or accessibility label whose hole
     contains a division, so there is a `/` where a regex is not allowed. */
  ['a division inside a template hole, which is not a regular expression',
    'const label = `${done}/${total} steps`; const ' + KEEP + ' = 1;\n// a real comment\nconst after = 2;'],
];

/**
 * Run the synthetic cases through BOTH variants and return what went wrong.
 * An empty array means the stripper is not fooled. Exported rather than executed
 * so each suite reports it as one of its own checks.
 */
function selfTestProblems() {
  const problems = [];
  for (const [what, src] of CASES) {
    for (const [name, fn] of [['code', code], ['codeKeepingLines', codeKeepingLines]]) {
      let out;
      try { out = fn(src); } catch (e) { problems.push(`${what}: ${name} threw — ${e.message}`); continue; }
      if (!out.includes(KEEP)) problems.push(`${what}: ${name} swallowed the line of code beside it`);
      else if (/a real comment/.test(out)) problems.push(`${what}: ${name} left the real comment beside it standing`);
    }
    // The line-preserving variant earns its name or it is not usable for a line number.
    let kept;
    try { kept = codeKeepingLines(src); } catch { kept = null; }
    if (kept !== null && kept.length !== src.length) {
      problems.push(`${what}: codeKeepingLines changed the length of the file, so every line number it reports is wrong`);
    }
  }
  return problems;
}

/** Does `code()` throw on this source, with its own error rather than another? */
function throwsLoudly(src) {
  try { code(src); return false; } catch (e) { return /^code\(\):/.test(e.message); }
}

module.exports = {
  code, codeKeepingLines, htmlCode, CASES, KEEP, selfTestProblems, throwsLoudly,
};
