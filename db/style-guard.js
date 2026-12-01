#!/usr/bin/env node
/* =============================================================================
 * THE STYLING GUARD (Styling Migration S6 and R6).
 *
 * Keeps both apps themeable by refusing the two things that would quietly
 * undo it:
 *
 *   1. A hard-coded colour (#rgb / #rrggbb) anywhere in either app's code,
 *      outside the files whose job is to hold colours:
 *        staff     apps/web/src/styles/tokens.css, brand.ts, branding.tsx,
 *                  ThemeEditor.tsx (the colour picker's starting value)
 *        resident  apps/mobile/src/theme.defaults.json, theme.ts, brand.ts
 *      A colour goes in as a token (staff var(--lg-...), resident colors.x),
 *      so the council theme can change it.
 *
 *   2. Inline styling (Gloria, 10 November: "no more inline styling").
 *      Staff app: every property is set by a class. The one thing allowed in
 *      a style attribute is a value worked out while the screen runs (a bar's
 *      length, a colour saved as data, a position measured on the page),
 *      handed to a class as a CSS custom property through cssVars() in ui.ts.
 *      So the guard refuses, with a ceiling of 0:
 *        - a style attribute that is not cssVars(...) (style={{ }}, style={x}),
 *        - a style property in createElement that is not cssVars(...),
 *        - writing el.style.<property> (only setProperty('--lg-...') is allowed),
 *        - a style="..." attribute inside HTML the app writes (print sheets,
 *          map markers): those documents carry their own <style> block.
 *      Resident app: no inline style objects (style={{ }}); every style comes
 *      from a makeStyles sheet.
 *
 *   node db/style-guard.js            check (exit 1 on a breach)
 *   node db/style-guard.js --update   lower the inline ceilings to today's counts
 *
 * Comments are ignored, so explaining an old colour in a comment is fine.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'style-baseline.json');
const HEX = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;

const APPS = [
  { key: 'staff', dir: 'apps/web/src', allow: ['brand.ts', 'branding.tsx', 'ThemeEditor.tsx'], inline: 'staff' },
  { key: 'resident', dir: 'apps/mobile/src', allow: ['brand.ts', 'theme.ts'], inline: /style=\{\{/g },
];

/** Blank out comments but keep line breaks, so line numbers still match.
 *  Block comments anywhere; line comments when they start a line or follow
 *  whitespace or code punctuation (not a URL's "//"). */
function stripComments(src) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, (m, pre) => pre + ' '.repeat(m.length - pre.length));
}

function files(dir) {
  const out = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.(tsx?|jsx?)$/.test(f)) out.push(p); } };
  walk(path.join(ROOT, dir));
  return out;
}

/** The balanced {...} or (...) expression starting at src[i]. */
function balanced(src, i) {
  const open = src[i], close = open === '{' ? '}' : ')';
  let d = 0;
  for (let j = i; j < src.length && j < i + 4000; j++) {
    if (src[j] === open) d++; else if (src[j] === close) { d--; if (d === 0) return src.slice(i, j + 1); }
  }
  return src.slice(i, i + 200);
}
/** Staff inline styling, as a list of "file:line  text" for every breach. */
function staffInline(code, rel) {
  const out = [];
  const at = (idx) => `${rel}:${code.slice(0, idx).split('\n').length}  ${code.slice(idx, idx + 110).split('\n')[0].trim()}`;
  const allowed = (expr) => /cssVars\(/.test(expr) && !/^\{\s*\{/.test(expr);
  for (const m of code.matchAll(/\bstyle\s*=\s*\{/g)) {
    const expr = balanced(code, m.index + m[0].length - 1);
    if (!allowed(expr)) out.push(at(m.index));
  }
  // createElement('x', { ..., style: ... })
  for (const m of code.matchAll(/createElement\(/g)) {
    const call = balanced(code, m.index + m[0].length - 1);
    const sm = /[{,]\s*style\s*:\s*/.exec(call);
    if (sm && !/^cssVars\(/.test(call.slice(sm.index + sm[0].length))) out.push(at(m.index));
  }
  // The two theme appliers write the council's tokens (custom properties only) onto <html>.
  const applier = /(^|\/)(theme\.ts|branding\.tsx)$/.test(rel);
  for (const m of code.matchAll(/\.style\.(?!setProperty\(\s*['`]--|removeProperty\(\s*['`]--|getPropertyValue\()[a-zA-Z]+/g)) {
    if (applier && /^\.style\.(setProperty|removeProperty)$/.test(m[0])) continue;
    out.push(at(m.index));
  }
  for (const m of code.matchAll(/\bstyle="/g)) out.push(at(m.index));
  return out;
}
function scan() {
  const res = {};
  for (const app of APPS) {
    const hex = []; let inline = 0; const inlineAt = [];
    for (const p of files(app.dir)) {
      const code = stripComments(fs.readFileSync(p, 'utf8'));
      if (app.inline === 'staff') { const b = staffInline(code, path.relative(ROOT, p)); inline += b.length; inlineAt.push(...b); }
      else inline += (code.match(app.inline) || []).length;
      if (app.allow.includes(path.basename(p))) continue;
      code.split('\n').forEach((line, i) => {
        // HTML character references (&#123;) and URL fragments are not colours.
        const l = line.replace(/&#x?[0-9a-fA-F]+;/g, '').replace(/https?:\/\/\S+/g, '').replace(/href=["'`]#[^"'`]*/g, '');
        if (HEX.test(l)) hex.push(`${path.relative(ROOT, p)}:${i + 1}  ${line.trim().slice(0, 140)}`);
        HEX.lastIndex = 0;
      });
    }
    res[app.key] = { hex, inline, inlineAt };
  }
  return res;
}

module.exports = { scan, stripComments, staffInline, BASELINE };

if (require.main === module) {
  const res = scan();
  let base = {}; try { base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { /* first run */ }
  if (process.argv.includes('--update')) {
    const next = {}; for (const k of Object.keys(res)) next[k] = { inlineCeiling: res[k].inline };
    fs.writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
    console.log('Inline ceilings set:', Object.entries(next).map(([k, v]) => `${k} ${v.inlineCeiling}`).join(', '));
    process.exit(0);
  }
  let bad = 0;
  for (const [k, r] of Object.entries(res)) {
    const ceiling = base[k]?.inlineCeiling;
    console.log(`${k === 'staff' ? 'Staff app   ' : 'Resident app'}  hard-coded colours: ${r.hex.length}   inline style blocks: ${r.inline}${ceiling != null ? ` (ceiling ${ceiling})` : ''}`);
    if (r.hex.length) { bad++; console.log('  A colour must be a token. Found:\n    ' + r.hex.slice(0, 20).join('\n    ') + (r.hex.length > 20 ? `\n    …and ${r.hex.length - 20} more` : '')); }
    if (ceiling != null && r.inline > ceiling) { bad++; console.log(`  ${r.inline - ceiling} more inline style(s) than allowed. Use a class from STYLING.md; a value worked out while the screen runs goes in through cssVars().`); if (r.inlineAt?.length) console.log('    ' + r.inlineAt.slice(0, 20).join('\n    ')); }
    if (process.argv.includes('--list') && r.inlineAt?.length) console.log('    ' + r.inlineAt.join('\n    '));
  }
  if (bad) { console.log('\nSTYLING GUARD: FAILED'); process.exit(1); }
  console.log('STYLING GUARD: OK');
}
