import { STAFF_TOKEN_DEFAULTS } from './staff-tokens.generated';
import { RESIDENT_THEME_DEFAULTS } from './resident-tokens.generated';

/* =============================================================================
 * THE COUNCIL THEME, VERSION 1 (Styling Migration R1, R2 and R5).
 *
 * One document per council styles both apps. It holds only what a council has
 * CHANGED from the shipped defaults:
 *
 *   { schemaVersion: 1,
 *     staff:    { "--lg-ink": "#1f2430", "--lg-fs-md": "13px", … },
 *     resident: { "colors.text": "#1f2430", "radius.md": 12, … } }
 *
 * The staff defaults are the staff app's own tokens.css and the resident
 * defaults are the resident app's theme.defaults.json, both copied here by
 * db/gen-theme-tokens.js, so the allowlist is exactly the set of names the
 * apps actually read. A name not on it is refused, which is how "a theme can
 * set allowlisted properties only" is enforced: there is no property here that
 * could move a layout, hide a field or inject anything, only values.
 *
 * The council's brand colour is NOT in the document. It stays where it has
 * always been, Administration, Council Identity, and both apps derive the brand
 * family from it at runtime exactly as before. The theme carries everything
 * else.
 * ===========================================================================*/

export const THEME_SCHEMA_VERSION = 1;

export type TokenKind = 'colour' | 'fontSize' | 'space' | 'radius' | 'weight' | 'number' | 'shadow' | 'font';

/** What kind of value a staff token takes, from its name. */
export function staffKind(name: string): TokenKind {
  if (/^--lg-fs-/.test(name)) return 'fontSize';
  if (/^--lg-sp-/.test(name)) return 'space';
  if (/^--lg-r-/.test(name)) return 'radius';
  if (/^--lg-shadow-/.test(name)) return 'shadow';
  if (name === '--lg-font') return 'font';
  if (/^--lg-(focus-width|focus-offset|app-max)$/.test(name)) return 'number';
  return 'colour';
}

/** Flatten the resident defaults to "group.key" names. */
export function flatResident(doc: any = RESIDENT_THEME_DEFAULTS): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const walk = (o: any, prefix: string) => {
    for (const [k, v] of Object.entries(o || {})) {
      if (k === 'schemaVersion') continue;
      const name = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') walk(v, name); else out[name] = v as any;
    }
  };
  walk(doc, '');
  return out;
}

export function residentKind(name: string): TokenKind {
  if (/^(colors|tint|status)\./.test(name)) return 'colour';
  if (/^type\.|\.fontSize$/.test(name)) return 'fontSize';
  if (/^radius\.|\.radius$/.test(name)) return 'radius';
  if (/fontWeight$/.test(name)) return 'weight';
  if (/^space\.|padding|borderWidth/.test(name)) return 'space';
  return 'number';
}

export const STAFF_DEFAULTS = STAFF_TOKEN_DEFAULTS;
export const RESIDENT_DEFAULTS = flatResident();

/* RANGES. Wide enough to allow a real choice and narrow enough that no value
   can make a screen unusable: a 4px font, a 200px corner, a page padding that
   pushes a form off the screen. */
const PX = (v: string | number) => (typeof v === 'number' ? v : Number(String(v).replace(/px$/, '')));
const RANGES: Record<TokenKind, { min: number; max: number } | null> = {
  colour: null, fontSize: { min: 10, max: 32 }, space: { min: 0, max: 48 }, radius: { min: 0, max: 999 },
  weight: { min: 300, max: 900 }, number: { min: 0, max: 2400 }, shadow: null, font: null,
};

/* ---- WCAG 2.1 AA, computed rather than remembered ------------------------ */
export function parseColour(v: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(v || '').trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as any;
}
const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (rgb: [number, number, number]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
export function contrast(a: string, b: string): number | null {
  const x = parseColour(a), y = parseColour(b);
  if (!x || !y) return null;
  const [l1, l2] = [lum(x), lum(y)].sort((p, q) => q - p);
  return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
}

/* The pairs a screen actually draws: [foreground, background, minimum, what it is]. */
const STAFF_PAIRS: Array<[string, string, number, string]> = [
  ['--lg-ink', '--lg-surface', 4.5, 'Text on a card'],
  ['--lg-ink', '--lg-page', 4.5, 'Text on the page'],
  ['--lg-mut', '--lg-surface', 4.5, 'Muted text on a card'],
  ['--lg-mut', '--lg-page', 4.5, 'Muted text on the page'],
  ['--lg-mut', '--lg-head-fill', 4.5, 'Column headings on the header band'],
  ['--lg-bd', '--lg-surface', 3, 'Text box and button borders'],
  ['--lg-danger-text', '--lg-danger-wash', 4.5, 'Error message text'],
  ['--lg-danger-text', '--lg-surface', 4.5, 'Required-field and error text on a card'],
  ['--lg-success', '--lg-surface', 4.5, 'Success text on a card'],
  ['--lg-success', '--lg-success-wash', 4.5, 'Success message text'],
  ['--lg-warning-text', '--lg-warning-wash', 4.5, 'Warning message text'],
  ['--lg-warning', '--lg-surface', 4.5, 'Warning text on a card'],
  ['--lg-info', '--lg-surface', 4.5, 'Information text on a card'],
  ['--lg-info', '--lg-info-wash', 4.5, 'Information message text'],
];
const RESIDENT_PAIRS: Array<[string, string, number, string]> = [
  ['colors.text', 'colors.card', 4.5, 'Text on a card'],
  ['colors.text', 'colors.bg', 4.5, 'Text on the page'],
  ['colors.textDim', 'colors.card', 4.5, 'Muted text on a card'],
  ['colors.textDim', 'colors.bg', 4.5, 'Muted text on the page'],
  ['colors.danger', 'colors.dangerBg', 4.5, 'Error message text'],
  ['colors.danger', 'colors.card', 4.5, 'Error text on a card'],
  ['colors.success', 'colors.successBg', 4.5, 'Success message text'],
  ['colors.warn', 'colors.warnBg', 4.5, 'Warning message text'],
  ['tint.blueFg', 'tint.blueBg', 4.5, 'Blue tile'], ['tint.purpleFg', 'tint.purpleBg', 4.5, 'Purple tile'],
  ['tint.greenFg', 'tint.greenBg', 4.5, 'Green tile'], ['tint.redFg', 'tint.redBg', 4.5, 'Red tile'],
  ['tint.tealFg', 'tint.tealBg', 4.5, 'Teal tile'], ['tint.orangeFg', 'tint.orangeBg', 4.5, 'Orange tile'],
  ['tint.yellowFg', 'tint.yellowBg', 4.5, 'Yellow tile'],
  ['status.newFg', 'status.newBg', 4.5, 'Status: received'], ['status.activeFg', 'status.activeBg', 4.5, 'Status: in progress'],
  ['status.finalFg', 'status.finalBg', 4.5, 'Status: finished'], ['status.draftFg', 'status.draftBg', 4.5, 'Status: draft'],
  ['colors.line', 'colors.card', 1, 'Dividers (decoration, no minimum)'],
];

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  contrast: Array<{ app: 'staff' | 'resident'; what: string; fg: string; bg: string; ratio: number | null; min: number; ok: boolean }>;
}

/**
 * Check a theme document: schema, allowlist, value shapes and ranges, and
 * WCAG 2.1 AA contrast for every pair a screen draws (4.5:1 text, 3:1 control
 * borders), measured on the MERGED values, so a change to a background is
 * checked against the text that sits on it even though only one was changed.
 */
/** Settings no theme may change. The environment band (staff --lg-magenta-700,
 *  resident colors.environment) warns that this is a copy of production; it
 *  must stay a colour used nowhere else, whatever the council chooses. */
export const FIXED = new Set(['--lg-magenta-700', 'colors.environment']);
/* Build 61 (design brief 6.7, Theming robustness): the status colours keep their meaning
   in every council. Red is an error and green is done, whatever the council's colour, and
   their text and wash pairs were set for contrast; so a theme cannot change them. Text,
   muted text and borders stay changeable, but only to values that pass WCAG 2.1 AA
   against every surface they sit on (STAFF_PAIRS and RESIDENT_PAIRS below). */
export const PROTECTED_SEMANTIC = new Set([
  '--lg-danger', '--lg-danger-text', '--lg-danger-wash', '--lg-success', '--lg-success-wash',
  '--lg-warning', '--lg-warning-text', '--lg-warning-wash', '--lg-info', '--lg-info-wash',
  'colors.danger', 'colors.dangerBg', 'colors.success', 'colors.successBg', 'colors.warn', 'colors.warnBg',
]);

export function validateTheme(doc: any): ValidationResult {
  const errors: string[] = [];
  if (!doc || typeof doc !== 'object') return { ok: false, errors: ['The theme is not a document.'], contrast: [] };
  if (Number(doc.schemaVersion ?? THEME_SCHEMA_VERSION) !== THEME_SCHEMA_VERSION) errors.push(`This server reads theme schema ${THEME_SCHEMA_VERSION}; the document says ${doc.schemaVersion}.`);
  for (const k of Object.keys(doc)) if (!['schemaVersion', 'staff', 'resident'].includes(k)) errors.push(`"${k}" is not part of a theme.`);
  const check = (app: 'staff' | 'resident', name: string, v: any) => {
    const known = app === 'staff' ? Object.prototype.hasOwnProperty.call(STAFF_DEFAULTS, name) : Object.prototype.hasOwnProperty.call(RESIDENT_DEFAULTS, name);
    const label = `${app === 'staff' ? 'Staff app' : 'Resident app'} ${name}`;
    if (!known) { errors.push(`${label} is not a setting a theme can change.`); return; }
    if (FIXED.has(name)) { errors.push(`${label} is the test-environment warning colour. It is fixed in both apps so it can never be mistaken for the council's own colours, and a theme cannot change it.`); return; }
    if (PROTECTED_SEMANTIC.has(name)) { errors.push(`${label} is a status colour. Status colours are fixed to protect their meaning and their contrast, so a theme cannot change them; only the council colour family and the text, surface and size settings can be changed.`); return; }
    const kind = app === 'staff' ? staffKind(name) : residentKind(name);
    if (kind === 'colour') {
      if (!parseColour(String(v))) errors.push(`${label} must be a colour written #rrggbb (it was "${v}").`);
      return;
    }
    if (kind === 'font') { if (!/^[\w\s",-]{1,200}$/.test(String(v))) errors.push(`${label} is not a list of font names.`); return; }
    if (kind === 'shadow') { if (!/^[\d\s.,()#a-z%-]{1,120}$/i.test(String(v))) errors.push(`${label} is not a shadow.`); return; }
    if (kind === 'weight') { const n = Number(v); if (!(n >= 300 && n <= 900 && n % 100 === 0)) errors.push(`${label} must be a weight from 300 to 900.`); return; }
    const n = PX(v); const r = RANGES[kind];
    if (!Number.isFinite(n)) { errors.push(`${label} must be a number of pixels (it was "${v}").`); return; }
    if (r && (n < r.min || n > r.max)) errors.push(`${label} must be from ${r.min} to ${r.max} pixels (it was ${n}).`);
  };
  for (const [n, v] of Object.entries(doc.staff || {})) check('staff', n, v);
  for (const [n, v] of Object.entries(doc.resident || {})) check('resident', n, v);
  const staff = { ...STAFF_DEFAULTS, ...(doc.staff || {}) } as Record<string, any>;
  const res = { ...RESIDENT_DEFAULTS, ...(doc.resident || {}) } as Record<string, any>;
  const out: ValidationResult['contrast'] = [];
  for (const [fg, bg, min, what] of STAFF_PAIRS) {
    const ratio = contrast(String(staff[fg]), String(staff[bg]));
    const ok = ratio !== null && ratio >= min;
    out.push({ app: 'staff', what, fg, bg, ratio, min, ok });
    if (!ok) errors.push(`Staff app: ${what} measures ${ratio ?? 'unreadable'}:1 and needs ${min}:1 (${fg} on ${bg}).`);
  }
  for (const [fg, bg, min, what] of RESIDENT_PAIRS) {
    const ratio = contrast(String(res[fg]), String(res[bg]));
    const ok = ratio !== null && ratio >= min;
    out.push({ app: 'resident', what, fg, bg, ratio, min, ok });
    if (!ok) errors.push(`Resident app: ${what} measures ${ratio ?? 'unreadable'}:1 and needs ${min}:1 (${fg} on ${bg}).`);
  }
  return { ok: errors.length === 0, errors, contrast: out };
}

/* =============================================================================
 * THE EDITOR'S PLAIN-LANGUAGE ROWS.
 *
 * A council officer does not think in token names. Each row is one thing they
 * would recognise, with the token it sets in each app. Where both apps have the
 * same idea the row sets both, so a change "carries across": that is the
 * default the editor offers. The full list of every token stays available
 * under Advanced for anybody who needs it.
 * ===========================================================================*/
export interface ThemeConcept { key: string; group: string; label: string; help?: string; staff: string[]; resident: string[]; fixed?: boolean }
export const THEME_CONCEPTS: ThemeConcept[] = [
  { key: 'text', group: 'Colours', label: 'Text', staff: ['--lg-ink'], resident: ['colors.text'] },
  { key: 'muted', group: 'Colours', label: 'Muted text (hints, captions)', staff: ['--lg-mut'], resident: ['colors.textDim'] },
  { key: 'border', group: 'Colours', label: 'Text box and button borders', staff: ['--lg-bd'], resident: [] },
  { key: 'line', group: 'Colours', label: 'Dividing lines', staff: ['--lg-line', '--lg-row-rule'], resident: ['colors.line'] },
  { key: 'surface', group: 'Colours', label: 'Cards and panels', staff: ['--lg-surface'], resident: ['colors.card'] },
  { key: 'page', group: 'Colours', label: 'Page background', staff: ['--lg-page'], resident: ['colors.bg'] },
  { key: 'band', group: 'Colours', label: 'Register header band', staff: ['--lg-head-fill'], resident: [] },
  { key: 'accent', group: 'Colours', label: 'Accent (highlights)', staff: [], resident: ['colors.accent'] },
  { key: 'danger', group: 'Status colours', fixed: true, label: 'Errors and alerts', help: 'Never follows the council colour.', staff: ['--lg-danger', '--lg-danger-text'], resident: ['colors.danger'] },
  { key: 'dangerWash', group: 'Status colours', fixed: true, label: 'Error message background', staff: ['--lg-danger-wash'], resident: ['colors.dangerBg'] },
  { key: 'success', group: 'Status colours', fixed: true, label: 'Success', staff: ['--lg-success'], resident: ['colors.success'] },
  { key: 'successWash', group: 'Status colours', fixed: true, label: 'Success message background', staff: ['--lg-success-wash'], resident: ['colors.successBg'] },
  { key: 'warning', group: 'Status colours', fixed: true, label: 'Warnings', staff: ['--lg-warning', '--lg-warning-text'], resident: ['colors.warn'] },
  { key: 'warningWash', group: 'Status colours', fixed: true, label: 'Warning message background', staff: ['--lg-warning-wash'], resident: ['colors.warnBg'] },
  { key: 'info', group: 'Status colours', fixed: true, label: 'Information', staff: ['--lg-info'], resident: [] },
  { key: 'infoWash', group: 'Status colours', fixed: true, label: 'Information message background', staff: ['--lg-info-wash'], resident: [] },
  { key: 'fs-small', group: 'Text sizes', label: 'Small text', staff: ['--lg-fs-xs', '--lg-fs-sm'], resident: ['type.small'] },
  { key: 'fs-body', group: 'Text sizes', label: 'Body text', staff: ['--lg-fs-md', '--lg-fs-base'], resident: ['type.body', 'type.label'] },
  { key: 'fs-heading', group: 'Text sizes', label: 'Headings', staff: ['--lg-fs-lg', '--lg-fs-xl', '--lg-fs-2xl'], resident: ['type.h3', 'type.h2', 'type.h1'] },
  { key: 'r-small', group: 'Corners', label: 'Small corners (buttons, text boxes)', staff: ['--lg-r-sm', '--lg-r-md'], resident: ['radius.sm', 'components.input.radius'] },
  { key: 'r-large', group: 'Corners', label: 'Large corners (cards, panels)', staff: ['--lg-r-lg'], resident: ['radius.md', 'radius.lg', 'components.card.radius'] },
];
