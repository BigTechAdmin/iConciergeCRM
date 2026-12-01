import { CSSProperties, Fragment, ReactElement, ReactNode, createElement, useCallback, useEffect, useRef, useState } from 'react';
import { MUTED_TEXT, BRAND_FALLBACK } from './brand';

/* ---- The brand: a CSS variable, not a compile-time constant -----------------
 * These four names are what the product actually paints with — 688 style
 * properties across ~97 files resolve through them — and `S` below is a plain
 * object built once, when this module is imported. So a JavaScript value here
 * could only ever be the colour the zip was BUILT with, and a council receives
 * a prebuilt zip with no toolchain and no internet.
 *
 * A CSS custom property is late-bound: the browser resolves `var()` at paint,
 * every time, against whatever `:root` currently says. Putting the reference in
 * the constant therefore converts all 688 sites at once, and keeps working when
 * the value changes after this module was evaluated — which is exactly what
 * happens: `applyBranding()` in branding.tsx writes the council's derived tokens
 * onto `:root` before React renders anything (see main.tsx).
 *
 * The fallbacks are the shipped teal, so the app is still right with the config
 * script missing, JavaScript broken, or a plain `vite dev`.
 *
 * The one thing a `var()` string cannot do is arithmetic. Three kinds of place
 * need a REAL hex — Leaflet writes its colours as SVG *attributes*, `chipColors`
 * reads channels, and the print sheets open a document with no `:root` of ours —
 * and those call `brandHex()` at the bottom of this file instead.
 *
 * `PURPLE`/`PURPLE_LT` are kept as aliases so the ~40 files that import them
 * keep working; the value is teal (an accent on a white UI). */
export const BRAND = 'var(--lg-brand)';
export const BRAND_LT = 'var(--lg-brand-light)';
export const PURPLE = BRAND;
export const PURPLE_LT = BRAND_LT;
/** The brand-derived surface tints, for the same reason and in the same shape.
 *  WASH = panel fills, TINT = row hover and banners, CHIP = chip fills,
 *  EDGE = hairlines on brand surfaces. All nine tokens are derived from the
 *  council's ONE colour in brand.ts; nothing here is chosen separately. */
export const BRAND_WASH = 'var(--lg-brand-wash)';
export const BRAND_TINT = 'var(--lg-brand-tint)';
export const BRAND_CHIP = 'var(--lg-brand-chip)';
export const BRAND_EDGE = 'var(--lg-brand-edge)';
// Neutral palette — white surfaces, teal as the accent, not the surface colour.
// INK = primary text, MUT = muted text, BD = hairline border.
//
// ---- Why these two greys are darker than they look like they "should" -------
// A NSW council buys software against an accessibility obligation (WCAG 2.1 AA),
// and the two failures that ran right through this UI were both in these tokens:
//
//   • MUT was #6b7280, and the derived greys around it were lighter still —
//     column headers at #8a909a on the #fbfbfc header fill measured 3.11:1, hint
//     text at #888 measured 3.54:1 and empty-cell text at #bbb measured 1.92:1.
//     All three are SMALL text (10.5–13px), so all three needed 4.5:1 and none
//     of them had it. MUT is now #5f6672 — 5.78:1 on white, and still ≥5.2:1 on
//     the tinted row/panel fills (#eef5f4, #f7faf9, #fbfbfc) it also lands on —
//     and the three offenders below all use it instead of their own paler grey.
//
//   • BD was #e6e8ec (1.23:1) and the input/button borders were #ccc (1.61:1).
//     WCAG 1.4.11 asks 3:1 for the boundary of a user-interface component, which
//     is exactly what a text-box border is: it is the only thing telling you
//     where the field is. BD is now #8a9099 (3.22:1) and is the single border
//     token for inputs, ghost buttons, pagers and menus.
//
// BD deliberately does NOT darken the row separator inside a table body (that
// stays #f0f1f3 on S.td): a row rule is decoration, not a control boundary, and
// darkening every rule to 3:1 would turn a dense register into graph paper.
/* ---- THE NEUTRALS ARE CSS CUSTOM PROPERTIES NOW (Styling Migration S1) -------
 * Each constant below is a reference to its token in src/styles/tokens.css,
 * with the same value as its fallback, so the ~245 files that import them
 * compile and paint exactly as before, and changing the token changes every
 * screen. Anything that has to do arithmetic on one of these (chipColors,
 * contrast) goes through parseHex, which reads a var() back off :root. An SVG
 * presentation attribute cannot take a var(), so those few places set the
 * colour through style instead. */
export const INK = 'var(--lg-ink)';
/* THE MUTED GREY IS NOT CHOSEN HERE ANY MORE, AND WAS NOT SAFE WHILE IT WAS.
 *
 * This app's own grey was #5f6672, and the resident app had a second one, and
 * the readability gate measured a third. That was found and closed on the
 * resident side: brand.ts now exports ONE token, chosen against the worst brand
 * a council can get past the brand gate rather than against the supplier's
 * teal, and the gate measures the value the product renders.
 *
 * The staff app was left on its own literal, and the arithmetic says why that
 * mattered. brandEdge is the brand at 12% over white, so the darkest fill any
 * admissible brand can put on the screen is black at 12%, near #e0e0e0. On that
 * fill #5f6672 measures 4.38:1 and small text needs 4.5:1. It passes on the
 * shipped teal (4.80), which is exactly what made it easy to leave: the
 * supplier's own instance was never the one at risk. A council that chooses a
 * navy or a near-black — and a navy is the commoner choice — was relying on the
 * brand screen's refusal rather than on a grey that follows its brand.
 *
 * #5c626e clears it: 4.64 on that worst fill, 6.13 on white, 5.65 on the app
 * background. db/residentmoduletest.js computes all three rather than
 * remembering them, and now asserts that this app points here rather than
 * carrying a fourth copy. */
export const MUT = `var(--lg-mut, ${MUTED_TEXT})`;
export const BD = 'var(--lg-bd)';
// Inter — a clean, highly legible UI typeface (great for dense tables and
// dashboard figures). Loaded in index.html with a system fallback stack.
export const FONT = 'var(--lg-font, "Inter", "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif)';

/* ===========================================================================
 * THE REGISTER HEADER — one quiet band, closed by ONE rule.
 *
 * Every register in the product draws the same block at the top of its table:
 * a row of column labels, and under it a row of filter boxes. It used to be
 * drawn with a rule under EVERY edge — under the toolbar above it, under the
 * labels, under the filters, and a paler `box-shadow` rule painted on top of
 * the header cells by index.html for good measure. On Properties, Rates and
 * Assets that shadow landed on the same edge as a real border and produced a
 * visible 2px double line. Four rules stacked in 90 vertical pixels, and the
 * one thing they were all trying to say — "the header stops here, the data
 * starts" — was the one thing they stopped saying.
 *
 * The rule, which every register now follows without deciding anything:
 *
 *   • The label row and the filter row are ONE band (`background: #fbfbfc`).
 *     The label sits close to its own filter box so the two read as one
 *     control: this column, and the box that searches it.
 *   • Exactly ONE hairline closes the band, and it is the LAST row's. With a
 *     filter row that is `filterTh`; without one it is `thLastInHeader`.
 *   • Nothing is drawn above the band. The toolbar's separation from it is the
 *     12px of white plus the band's own fill — `toolbar` therefore carries no
 *     border, and a toolbar that sits above ordinary content instead of a
 *     register uses `toolbarRuled`.
 *   • The pager owns nothing: no band, no rule. It is below the data, and the
 *     data's last row separator has already ended the table.
 *
 * `th` deliberately has NO bottom border, because in the shape it is for there
 * is a filter row underneath it to draw one. A plain table with a single header
 * row wants `lg-th--last`. GridChrome picks between them for you, and the
 * static check in db/residentmoduletest.js holds the split in place.
 * ========================================================================= */
/**
 * THE ONE WAY A SCREEN PASSES A VALUE WORKED OUT WHILE IT RUNS (10 November).
 *
 * There is no inline styling in the staff app: every property a screen paints
 * with is set by a class in the stylesheets, so the council theme and the
 * stylesheets can never be overruled by a style written into a screen. A value
 * that only exists while the screen runs (a bar's length from a figure, a
 * colour an administrator chose for a category, where a menu has to open) is
 * handed to the class as a CSS custom property:
 *
 *   <div className="lg-bar" style={cssVars({ '--lg-bar-w': `${pct}%` })} />
 *   .lg-bar { width: var(--lg-bar-w); }
 *
 * Only --lg-* names are accepted, so this cannot be used to set a property
 * directly. db/style-guard.js refuses any other style= in the staff app.
 */
/** A length for cssVars: a number is pixels, as React's style prop treated it. */
export function cssPx(v: string | number | null | undefined): string | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  return typeof v === 'number' ? `${v}px` : v;
}
export function cssVars(vars: Record<`--lg-${string}`, string | number | null | undefined>): CSSProperties {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) if (v !== null && v !== undefined && v !== '') out[k] = typeof v === 'number' ? String(v) : v;
  return out as CSSProperties;
}

/* The style objects that used to live here (S.app, S.btn, S.input, S.th and
   the rest) are now classes in styles/components.css, one per old key, with
   the same names in kebab case (lg-app, lg-btn, lg-input, lg-th, lg-th--last,
   lg-filter-th, lg-toolbar). See STYLING.md. */

/* ===========================================================================
 * Readable status chips, whatever colour the colour came from.
 *
 * ---- The problem this solves -----------------------------------------------
 * A status chip is drawn as `background: c + '22', color: c` — the same colour
 * at 13% over white, behind itself at full strength. That makes a chip's
 * readability a property of one value, and it means a colour that is perfectly
 * legible on white can be unreadable inside its own chip.
 *
 * The hard part is that many of these colours are NOT in this codebase. A
 * council configures the colour of each development-application status, permit
 * type and service-request stage in the product's own admin screens, and the
 * value arrives from the API. Auditing the demo database found chips at 1.94:1
 * (amber on its own amber tint) — text a sighted user with normal vision has to
 * lean in for. Fixing the seed data would fix the demonstration and leave every
 * real council free to configure something worse on day one.
 *
 * ---- The rule -----------------------------------------------------------
 * The chip keeps the HUE the administrator chose and darkens it only as far as
 * it must to clear 4.5:1 against its own tint. An administrator who picks a
 * pale yellow still gets a yellow chip; they get one that can be read. Nothing
 * is silently substituted — the colour is recognisably theirs.
 *
 * This is the one place chips are built, so a chip is readable everywhere by
 * construction rather than by 40 authors remembering to check.
 * ========================================================================= */
function srgbToLin(v: number) { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
function parseHex(hex: string): [number, number, number] | null {
  /* A token reference, `var(--name, #fallback)`: what :root says now, else the
     fallback. The neutrals in this file and the brand are references, and a
     chip handed one of them must still be able to work out a readable pair. */
  const v = /^\s*var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)\s*$/.exec(hex || '');
  if (v) {
    let live = '';
    try { live = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue(v[1]).trim() : ''; } catch { live = ''; }
    return (live && parseHex(live)) || (v[2] ? parseHex(v[2].trim()) : null);
  }
  let h = (hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
const relLum = (rgb: [number, number, number]) => {
  const [r, g, b] = rgb.map(srgbToLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const x = relLum(a), y = relLum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** An 8-bit channel triple, which is the only thing a browser can actually paint. */
const quantise = (rgb: [number, number, number]): [number, number, number] =>
  rgb.map((v) => Math.max(0, Math.min(255, Math.round(v)))) as [number, number, number];
const toHex = (rgb: [number, number, number]) => '#' + quantise(rgb).map((v) => v.toString(16).padStart(2, '0')).join('');
/** The chip's fill: the colour composited over white at 13% (the '22' suffix). */
const overWhite = (rgb: [number, number, number], alpha: number): [number, number, number] =>
  rgb.map((v) => v * alpha + 255 * (1 - alpha)) as [number, number, number];

/* ---- WHY THIS AIMS ABOVE 4.5, AND MEASURES WHAT IS PAINTED -----------------
 * Two mistakes turned this function's guarantee into a near miss, and a browser
 * audit found the result at 4.496:1 on the blue "In progress", "Sent" and
 * "Scheduled" chips and 4.495:1 on the amber "outstanding" and "Submitted".
 *
 *   1. The loop below tested `fg` and its tint as CONTINUOUS values, while
 *      `toHex` then rounded every channel to an integer. Rounding moves each
 *      channel by up to half a level, which is enough to drop a pair that
 *      measured 4.502 in here to 4.496 on the screen. The test now runs on the
 *      quantised triples, the exact bytes the browser is handed, so what is
 *      checked here is what is painted.
 *
 *   2. It aimed at exactly 4.5, so a pass was decided by the third decimal
 *      place, and an earlier report rounded 4.496 to "4.50:1, meets the
 *      requirement". A threshold with no margin is not a threshold. It now aims
 *      at 4.62, about 2.5% clear, which costs one 6% darkening step at most and
 *      leaves the hue where the administrator put it.
 * -------------------------------------------------------------------------*/
const CHIP_TARGET = 4.62;

/**
 * Turn any status colour into a `{ background, color }` pair that is readable.
 * Falls back to the muted-text token when the value is missing or unparseable
 * (a council can leave the colour blank, and some legacy rows carry names).
 */
export function chipColors(color?: string | null): { background: string; color: string } {
  const rgb = parseHex(color || '') || parseHex(MUT) || parseHex(MUTED_TEXT)!;
  const alpha = 0.1333;                       // the '22' suffix, as a fraction
  let fg = rgb;
  // Scale towards black in small steps. Multiplying keeps the ratios between the
  // channels, so the hue is preserved and only the lightness moves.
  for (let i = 0; i < 60; i++) {
    const fgQ = quantise(fg);
    const bgQ = quantise(overWhite(fg, alpha));
    if (contrast(fgQ, bgQ) >= CHIP_TARGET && contrast(fgQ, [255, 255, 255]) >= CHIP_TARGET) break;
    fg = fg.map((v) => v * 0.94) as [number, number, number];
  }
  return { background: toHex(overWhite(fg, alpha)), color: toHex(fg) };
}

/* ===========================================================================
 * brandHex() — the escape hatch for the three places `var()` cannot reach.
 *
 * `BRAND` is a `var()` reference precisely because CSS resolves it late. Three
 * kinds of consumer are not CSS at the moment they need the value:
 *
 *   • LEAFLET. `L.circleMarker({ color })` and `L.polyline({ color })` end up as
 *     `setAttribute('stroke', …)` on an SVG path. A presentation ATTRIBUTE is
 *     not a stylesheet declaration, and handing it the literal text
 *     "var(--lg-brand)" paints nothing at all — the property maps and drops.
 *   • THE PRINT SHEETS. `openPrint()` writes a whole new document into a new
 *     window. That document has its own :root, and ours is not in it.
 *   • ANY COLOUR ARITHMETIC — `chipColors()` and the `c + '22'` chip fills read
 *     channels out of the string.
 *
 * So those ask for the resolved value instead. Reading it back off :root is the
 * honest way round: it returns whatever the council actually configured, not a
 * second copy of the default that would silently stay teal.
 * ========================================================================= */
export type BrandVar =
  | '--lg-brand' | '--lg-brand-on' | '--lg-brand-hover' | '--lg-brand-active'
  | '--lg-brand-light' | '--lg-brand-wash' | '--lg-brand-tint'
  | '--lg-brand-chip' | '--lg-brand-edge';

/** Fallbacks are the shipped teal's derived tokens, kept in brand.ts. */

/**
 * The council's brand as a real `#rrggbb`, read from :root at call time.
 *
 * Call time, not module time: this module is evaluated when the bundle loads,
 * and a value captured then would be stale for anything the branding applied
 * afterwards. Server-rendered contexts have no document, so it falls back.
 */
export function brandHex(name: BrandVar = '--lg-brand'): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(v)) return v;
  } catch { /* no document (SSR, tests) — fall through */ }
  return BRAND_FALLBACK[name];
}

/**
 * Any colour token as a real `#rrggbb`, read from :root at call time, for the
 * few places that cannot take var(): a map library drawing SVG attributes, a
 * value saved as data (a new category's starting colour). The council theme
 * still decides it, because the theme writes the token.
 */
export function tokenHex(name: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(v)) return v;
  } catch { /* no document */ }
  return brandHex();
}

/* ============================================================================
 * HOW THIS PRODUCT WRITES A DATE, A TIME AND AN AMOUNT. ONCE.
 *
 * There were forty private date helpers across thirty-five files and
 * twenty-nine money helpers across twenty-seven. The shared kit standardised how
 * things LOOK and never standardised how they are WRITTEN, so thirty authors
 * each answered "how do I show a date" privately and the answers disagreed. An
 * officer moving between two screens saw two conventions for the same fact.
 *
 * Three of those disagreements were defects rather than drift:
 *
 *   Seven screens called toLocaleString() or toLocaleDateString() with NO
 *   locale, which means the WORKSTATION's locale. On a machine set to US
 *   English, 5 September renders as 9/5/2026. On an Australian council's
 *   register, 01/05 and 05/01 are both real dates and there is nothing on the
 *   screen to say which one you are looking at.
 *
 *   Three screens - all of them salary and pay screens - used
 *   toLocaleString() with no fraction digits, so $95,000.50 printed as
 *   $95,000.5 and $1,234.567 printed in full.
 *
 *   One screen put the minus inside the dollar sign and the rest put it
 *   outside, so the same credit note read -$450.00 in Payments and $-450.00 in
 *   Accounts Receivable.
 *
 * The implementation is deliberately string arithmetic rather than a formatter
 * for the date: a value that arrives as YYYY-MM-DD is reordered, full stop. It
 * cannot be moved by a regional setting, by a timezone, or by a Date constructor
 * reading an ISO string as UTC midnight and rendering it as the previous evening.
 * ==========================================================================*/

/** dd/mm/yyyy, or an em dash when there is nothing. Never the browser's idea. */
export function fmtDate(v: any): string {
  const s = String(v ?? '').trim();
  if (!s) return '—';
  const iso = s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso.split('-').reverse().join('/');
  const d = new Date(s);
  if (isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** dd/mm/yyyy HH:mm, 24 hour. A timestamp always carries its year: without one,
 *  a booking from last September is indistinguishable from this September. */
export function fmtDateTime(v: any): string {
  const s = String(v ?? '').trim();
  if (!s) return '—';
  const d = new Date(s);
  if (isNaN(d.getTime())) return fmtDate(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** $1,234.56, -$1,234.56, and an em dash for nothing recorded. */
export function fmtMoney(v: any): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const body = Math.abs(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}$${body}`;
}

/** Whole dollars, for a dashboard tile where the cents are noise. Same rules. */
export function fmtMoneyRounded(v: any): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const body = Math.round(Math.abs(n)).toLocaleString('en-AU');
  return `${n < 0 ? '-' : ''}$${body}`;
}

/* ============================================================================
 * "THAT SAVED." ONE ANSWER, ONE DURATION, AND IT GOES AWAY.
 *
 * The same census that found forty private date helpers found the same drift in
 * the green confirmation strip, and this one is worse because the drift is
 * BEHAVIOUR rather than appearance. Counted across the staff app:
 *
 *   • SIX different names for the same piece of state — `banner`, `msg`,
 *     `flash`, `note`, `saved`, `toast` — so an author reading a neighbouring
 *     screen for the pattern found a different one each time.
 *
 *   • NINE different auto-dismiss durations: 3000, 3500, 4000, 4500, 5000,
 *     6000, 7000, 8000 and 9000 milliseconds. Nobody chose nine numbers; nine
 *     people each chose one, and none of them was wrong on its own screen.
 *
 *   • TWENTY-FOUR screens where the confirmation has NO timer at all. It is set
 *     and never cleared, so it sits there until the component unmounts. An
 *     officer keying ten supplier bills in Accounts Payable ends up reading
 *     "Bill APB-0031 posted to the ledger." while they are part-way through
 *     APB-0037 — a sentence that is true about something they did a minute ago
 *     and false about the screen in front of them. A confirmation that outlives
 *     its action stops being a confirmation and becomes furniture.
 *
 *   • A timer that survived the screen. `setTimeout(() => setBanner(null), n)`
 *     with no cleanup calls setState on an unmounted component if the officer
 *     leaves within the window — harmless in React 18, but it also means the
 *     message genuinely can outlive the screen it describes when the same
 *     component is remounted. The cleanup below is on unmount, unconditionally.
 *
 * ---- WHY 6000, DELIBERATELY -------------------------------------------------
 * These confirmations are sentences, not words: the ones already written run
 * about 15 to 25 words ("Booking created — the hirer will be notified (a
 * confirmation is emailed when council email is set up, and recorded in their
 * Communications)."). At a comfortable 200 words a minute, 20 words is six
 * seconds of reading, and an officer has to NOTICE the strip before they start.
 * So anything under about five seconds is a message some people never finish.
 *
 * Upwards, the bound is the next action. A save on these screens is a click, a
 * drawer closing and a grid reloading — three to five seconds of work — so a
 * confirmation living much past six seconds is still on screen during the NEXT
 * save, which is precisely the Accounts Payable failure above. Six seconds is
 * the largest number that cannot describe an action three actions ago, and it
 * is also the value the plurality of the timed screens had already picked, so
 * converting a screen to this hook changes what almost none of them do.
 *
 * ---- WHY THE REGION IS RENDERED EMPTY ---------------------------------------
 * `role="status"` is a live region, and a live region is only live if it was in
 * the accessibility tree BEFORE its contents changed. Half the hand-rolled
 * banners are written `{banner && <div role="status">{banner}</div>}`, which
 * inserts the region and its text in the same commit: the screen reader sees a
 * new node rather than a changed one, and on several combinations announces
 * nothing at all. Both regions below are therefore always mounted and empty
 * until there is something to say. They occupy no space when empty.
 *
 * A FAILURE DOES NOT AUTO-DISMISS, and that is the one deliberate asymmetry.
 * The duration is chosen for a message the officer may ignore, because the work
 * is done; a failure is a message they have to act on, and timing out an error
 * before it has been read loses the only account of what went wrong. It is
 * cleared by the next flash, or by setFlash(null).
 * ==========================================================================*/

/** One duration, for the whole product. See the note above for why six seconds. */
export const FLASH_MS = 6000;

/** 'ok' is a confirmation (green, role="status"); 'fail' is a failure (red,
 *  role="alert", and it stays until something replaces it). */
export type FlashTone = 'ok' | 'fail';

export type FlashApi = {
  /** The message currently shown, or null. */
  flash: string | null;
  /** Which kind the current message is. */
  tone: FlashTone;
  /** Show a message, or clear it with null. Replaces whatever is up, and
   *  restarts the timer, so two saves in a row do not leave the first one's
   *  clock running against the second one's sentence. */
  setFlash: (message: string | null, tone?: FlashTone) => void;
  /** Render this ONCE, wherever the banner belongs on the screen. It is the
   *  live region; it must be in the tree before there is a message. */
  flashRegion: ReactElement;
};

/**
 * The shared confirmation. Replaces a private `banner` state, a private
 * `setTimeout` and a hand-written `<div role="status">` on any screen that
 * has them.
 *
 *   const { setFlash, flashRegion } = useFlash({ marginBottom: 12 });
 *   …
 *   {flashRegion}
 *   … setFlash('Booking updated.')  /  setFlash(e.message, 'fail')
 *
 * `className` is added to the lg-banner / lg-err classes so a screen can place the strip
 * where it already sits (`{ margin: '12px 16px' }`, `{ marginBottom: 12 }`)
 * without reaching for its own element.
 */
/** `className`: classes for the strip, placing it where the screen needs it (lg-mb-3, lg-m-3 and so on). */
export function useFlash(className?: string): FlashApi {
  const [state, setState] = useState<{ text: string; tone: FlashTone } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  // On unmount, unconditionally. This is the half the twenty-four hand-rolled
  // banners are missing, and it is what makes "a message cannot outlive the
  // screen" true rather than merely usual.
  useEffect(() => stop, []);

  const setFlash = useCallback((message: string | null, tone: FlashTone = 'ok') => {
    stop();
    if (!message) { setState(null); return; }
    setState({ text: message, tone });
    if (tone === 'ok') timer.current = setTimeout(() => { timer.current = null; setState(null); }, FLASH_MS);
  }, []);

  const ok = state && state.tone === 'ok' ? state.text : null;
  const fail = state && state.tone === 'fail' ? state.text : null;
  const flashRegion = createElement(
    Fragment,
    null,
    createElement('div', { key: 'ok', role: 'status', 'aria-live': 'polite' },
      ok ? createElement('div', { className: `lg-banner${className ? ' ' + className : ''}` }, ok) : null),
    createElement('div', { key: 'fail', role: 'alert' },
      fail ? createElement('div', { className: `lg-err${className ? ' ' + className : ''}` }, fail) : null),
  );
  return { flash: state ? state.text : null, tone: state ? state.tone : 'ok', setFlash, flashRegion };
}

/* ============================================================================
 * THE STATUS CHIP, WITH SIX MEANINGS INSTEAD OF TWENTY-NINE COLOURS.
 *
 * `chipColors()` above is the careful half and it stays exactly as it is: it
 * decides how a chip is PAINTED so that it can be read. What it never decided
 * is which colour a status gets, and that question was answered privately about
 * a hundred times. Counted across the staff app: chip, badge, pill and tag
 * builders in fifty-nine files, on ten different corner radii, and in the
 * colour literals they hand each other NINE distinct reds (#a12a1e, #be382b,
 * #c82020, #a0301f, #a0342b, #8f2a20, #9a3412, #991b1b, #7f1d1d), NINE distinct
 * ambers (#826700, #8a5a10, #aa4f09, #7a5600, #985b00, #945f06, #8a5200,
 * #8a5a00, #816637) and three greens.
 *
 * Nine reds is not nine meanings. "Declined", "Refused", "Failed", "Overdue"
 * and "No show" are the SAME thing to the officer reading the register — this
 * one went wrong — and they were three different reds on four screens, which
 * teaches a reader that the shade carries information when it does not.
 *
 * ---- WHY THIS IS NOT A NEW PALETTE -----------------------------------------
 * Every value below is one that is already on the screen, chosen as the
 * dominant member of its family rather than invented:
 *
 *   neutral   MUT           the muted-text token — already the colour of
 *                           "Cancelled" and "Lapsed" in Venue and Concierge.
 *   progress  #1e5eeb       already "Confirmed" / "Scheduled" / "Sent".
 *   waiting   #aa4f09       already "Pending confirmation" / "Requested".
 *   good      #117937       already "Approved" / "Checked out" / "Completed".
 *   warning   #826700       already the "needs attention, not yet failed" amber
 *                           (the offline indicator, the AR reminder stage).
 *   bad       #be382b       already "No show" and the form-error red.
 *
 * So converting a private chip to this one changes its colour only where that
 * chip had picked a different shade of a colour it already meant, which is the
 * whole point. The shape is the same as well: radius 20, 2px/9px, 11.5px, 700 —
 * the shape eighteen of the private chips already use, including the Badge in
 * Venue, Waste and Concierge.
 *
 * The colours are still run through chipColors(), so the readability guarantee
 * is unchanged and a council-configured colour passed as `color` gets exactly
 * the treatment it does today.
 * ==========================================================================*/

/** What a status MEANS, which is the thing a colour should be chosen from. */
export type StatusTone = 'neutral' | 'progress' | 'waiting' | 'good' | 'warning' | 'bad';

/** The one colour per meaning. Each is the dominant existing literal for that
 *  family — see the note above — so nothing changes colour unnecessarily. */
export const TONE_HEX: Record<StatusTone, string> = {
  neutral: MUT,
  progress: 'var(--lg-info)',
  waiting: 'var(--lg-orange-650)',
  good: 'var(--lg-success)',
  warning: 'var(--lg-amber-750)',
  bad: 'var(--lg-danger)',
};

/* The words, grouped by what they mean rather than by which module said them.
 * Matched against the status with underscores, hyphens and spaces flattened, so
 * 'pending_confirmation', 'pending-confirmation' and 'Pending confirmation' are
 * one entry. Longest-first inside a tone, because 'not_started' must not be
 * read as 'started'. */
const TONE_WORDS: Array<[StatusTone, string[]]> = [
  ['bad', ['no_show', 'not_lodged', 'writtenoff', 'written_off', 'declined', 'rejected', 'refused', 'failed', 'failure', 'overdue',
    'expired', 'breach', 'invalid', 'error', 'void', 'unpaid', 'arrears', 'abandoned', 'terminated', 'unsuccessful',
    /* 'defaulted', not 'default': a defaulted payment arrangement is a failure
       the officer has to chase, while "default" on its own is the word for the
       template or the plan a council ships with, and that must not draw red. */
    'defaulted']],
  ['warning', ['at_risk', 'due_soon', 'partial', 'partially_paid', 'superseded', 'amended', 'on_notice', 'late', 'warning',
    'attention', 'disputed', 'exception', 'unmapped', 'unmatched', 'serious', 'critical', 'blocked',
    'not_configured', 'unconfigured', 'degraded', 'stale', 'deferred']],
  ['good', ['approved', 'accepted', 'granted', 'completed', 'complete', 'finalised', 'finalized', 'closed_resolved', 'resolved',
    'paid', 'passed', 'issued', 'published', 'active', 'current', 'collected', 'checked_out', 'reconciled', 'determined',
    'posted', 'success', 'succeeded', 'available', 'compliant', 'verified', 'adopted', 'awarded', 'funded']],
  ['progress', ['in_progress', 'inprogress', 'progress', 'under_assessment', 'assessing', 'processing', 'running', 'started',
    'confirmed', 'scheduled', 'sent', 'dispatched', 'allocated', 'assigned', 'checked_in', 'open', 'working', 'building',
    'investigating', 'shortlisted', 'interviewing', 'screening', 'programmed',
    /* An erasure that is running in the background — Privacy drew it #1a4f8a,
       which is this tone's blue at a different mix. */
    'executing']],
  ['waiting', ['pending_confirmation', 'pending', 'awaiting', 'requested', 'submitted', 'lodged', 'on_hold', 'hold', 'held',
    'queued', 'for_review', 'in_review', 'review', 'unassigned', 'outstanding', 'reminder', 'tentative', 'proposed', 'applied',
    'reported', 'notified', 'advertised', 'on_exhibition', 'exhibition', 'raised',
    /* Assessed, and therefore waiting on somebody to DECIDE — not the same as
       'under_assessment' above, which is the work being done and is progress.
       Privacy drew it #816637, an amber, and this tone is the amber. */
    'assessed']],
  ['neutral', ['not_started', 'cancelled', 'canceled', 'withdrawn', 'lapsed', 'draft', 'archived', 'inactive', 'closed',
    'none', 'n_a', 'unknown', 'exempt', 'not_applicable', 'retired', 'disposed', 'minor', 'informational', 'ordinary',
    /* A work on a contributions works programme that has not started, and a
       levy the council has forgiven. Both were #636976, which is this token at
       a hair's difference. Neither is good news or bad news. */
    'planned', 'waived']],
];

/**
 * Which meaning a status word carries. Exported because a screen converting its
 * private chip often has a status the table below does not know, and the honest
 * thing is then to pass `tone` explicitly rather than to widen this list with a
 * word that means something different in another module.
 *
 * Falls back to 'neutral', which is the safe direction: an unrecognised status
 * draws in the muted token rather than claiming to be good or bad.
 */
export function statusTone(status?: string | null): StatusTone {
  const s = String(status ?? '').toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z_]/g, '');
  if (!s) return 'neutral';
  for (const [tone, words] of TONE_WORDS) for (const w of words) if (s === w || s.includes(w)) return tone;
  return 'neutral';
}

/** The chip's geometry, character for character the shape the Venue, Waste and
 *  Concierge badges already draw (and eighteen others besides), so converting a
 *  private chip to this one moves nothing on the screen. Deliberately no
 *  `display` and no `lineHeight`: none of those chips set either, and setting
 *  them here would change the vertical metrics of every chip in the product for
 *  no reason anybody asked for. */
/* The chip's shape is the lg-status-chip class in components.css. */

/**
 * A status chip. Give it the status and, if the word is not one `statusTone`
 * knows, the meaning:
 *
 *   <StatusChip status={r.status} />
 *   <StatusChip status={r.status} label="Pending confirmation" tone="waiting" />
 *   <StatusChip label={t.name} color={t.colour} />      // council-configured
 *
 * `label` defaults to the status with its underscores opened out and its first
 * letter capitalised, which is what most of the private chips did by hand.
 * `color` is the escape hatch for a colour an administrator configured in the
 * product's own admin screens: it wins over `tone`, and it goes through
 * chipColors() exactly as it does today.
 */
export function StatusChip({ status, label, tone, color, title, className }: {
  status?: string | null;
  label?: ReactNode;
  tone?: StatusTone;
  /** An administrator-configured colour. Wins over `tone`. */
  color?: string | null;
  title?: string;
  className?: string;
}): ReactElement {
  const hex = color || TONE_HEX[tone || statusTone(status)];
  const text = label !== undefined && label !== null
    ? label
    : (() => {
      const s = String(status ?? '').replace(/_/g, ' ').trim();
      return s ? s.charAt(0).toUpperCase() + s.slice(1) : '—';
    })();
  // The colours are worked out from the tone (or the administrator's colour) so
  // the text always reads on its own tint; they reach the class as variables.
  const c = chipColors(hex);
  return createElement('span', { className: `lg-status-chip${className ? ' ' + className : ''}`, style: cssVars({ '--lg-chip-bg': c.background, '--lg-chip-fg': c.color }), title }, text);
}

/* ============================================================================
 * "RECONCILED / OUT OF BALANCE", ONCE INSTEAD OF THREE TIMES.
 *
 * `reconBadge` was copied CHARACTER FOR CHARACTER into three workspaces —
 * ApWorkspace, ArWorkspace and AssetsWorkspace — each with its own radius 12,
 * its own 12px text and its own #256029 / #a03 pair, neither of which is the
 * green or the red anything else on those screens uses. It asks the one
 * question a subledger dashboard exists to answer, so it belongs here.
 *
 * It is not a `status` chip: there is no status word, only a boolean, so it
 * takes the tone directly. The ✓ and ✗ are kept because they were already there
 * and they are the part a reader sees first at a glance across three dashboards.
 * ==========================================================================*/
export function ReconBadge({ ok }: { ok: boolean }): ReactElement {
  return StatusChip({
    label: ok ? '✓ Reconciled' : '✗ Out of balance',
    tone: ok ? 'good' : 'bad',
  });
}

/* ============================================================================
 * A PRINTABLE SHEET, IN ITS OWN WINDOW. ONE OF THEM.
 *
 * Lifted out of VenueWorkspace.tsx when the waste navigation plan needed the
 * same thing: a run a driver can carry. Two copies of a print window is two
 * answers to "did the pop-up get blocked", and the second copy is always the
 * one that forgets to say so.
 *
 * This is the one branded surface in the staff app that CANNOT read the CSS
 * variables. `window.open('')` gives a brand-new document with its own :root,
 * and ours is not in it, so `var(--lg-brand)` written into this stylesheet
 * resolves to nothing and the sheet prints with no heading colour at all.
 * `brandHex()` reads the resolved value out of the app's :root and inlines it,
 * so the printed sheet carries the council's colour too — which matters most
 * here, because these are the pages that leave the building.
 *
 * RETURNS THE REFUSAL RATHER THAN ALERTING IT. A blocked pop-up is the one
 * failure here a person can actually fix, so the sentence has to reach the
 * screen they are looking at: an alert box is outside the page and a screen
 * reader never sees it. `null` means the sheet opened.
 */
export function openPrintSheet(title: string, bodyHtml: string): string | null {
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) return 'Your browser blocked the print window. Allow pop-ups for this site and try again.';
  const brand = brandHex(), edge = brandHex('--lg-brand-edge'), wash = brandHex('--lg-brand-wash');
  w.document.write(`<!doctype html><html><head><title>${title}</title><style>${tokenRootCss()}
    body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:var(--lg-blue-850);padding:32px;max-width:720px;margin:0 auto}
    h1{color:${brand};font-size:20px;border-bottom:2px solid ${edge};padding-bottom:8px}
    table{width:100%;border-collapse:collapse;margin-top:10px;font-size:13px}
    th,td{border:1px solid var(--lg-line);padding:7px 10px;text-align:left}
    th{background:${wash};color:var(--lg-ink)}
    .hdr{display:flex;justify-content:space-between;font-size:14px;margin:10px 0}
    .note{color:var(--lg-blue-550);font-size:11px;margin-top:2px}
    .tot td{background:${wash}}
    ul{font-size:13.5px}
    .r{text-align:right}.c{text-align:center}.b{font-weight:700}.w40{width:40px}.w80{width:80px}.w90{width:90px}
  </style></head><body>${bodyHtml}<script>window.onload=function(){setTimeout(function(){window.print()},250)}</script></body></html>`);
  w.document.close();
  return null;
}


/* ===========================================================================
 * alpha(): a colour at a given opacity, for a token as much as for a hex.
 *
 * The app used to write `${colour}22` for a translucent fill, which only works
 * when `colour` is a literal #rrggbb. Every colour is a token reference now
 * (Styling Migration S3), and `var(--lg-red-600)22` paints nothing. color-mix
 * resolves the token first, so this works for both.
 * ========================================================================= */
export function alpha(colour: string, a: number | string): string {
  const n = typeof a === 'string' ? parseInt(a, 16) / 255 : a;
  const pct = Math.round(Math.max(0, Math.min(1, n)) * 100);
  return `color-mix(in srgb, ${colour} ${pct}%, transparent)`;
}

/**
 * Every --lg-* custom property as the page has it now, as a `:root { … }` rule.
 *
 * A print sheet is a document of its own, written into a new window, and our
 * stylesheet is not in it, so a token reference there would resolve to
 * nothing. Writing the live values into its <head> carries the council's
 * theme, edits included, onto paper.
 */
export function tokenRootCss(): string {
  if (typeof document === 'undefined') return '';
  const out: string[] = [];
  try {
    const cs = getComputedStyle(document.documentElement);
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | null = null;
      try { rules = sheet.cssRules; } catch { rules = null; }
      for (const r of Array.from(rules || [])) {
        const st = (r as CSSStyleRule).style;
        if (!st) continue;
        for (let i = 0; i < st.length; i++) {
          const name = st[i];
          if (name.startsWith('--lg-') && !out.some((x) => x.startsWith(name + ':'))) out.push(`${name}:${cs.getPropertyValue(name).trim()}`);
        }
      }
    }
    const inline = document.documentElement.style;
    for (let i = 0; i < inline.length; i++) {
      const name = inline[i];
      if (name.startsWith('--lg-') && !out.some((x) => x.startsWith(name + ':'))) out.push(`${name}:${cs.getPropertyValue(name).trim()}`);
    }
  } catch { /* a print sheet without the theme is still a print sheet */ }
  return out.length ? `:root{${out.join(';')}}` : '';
}
