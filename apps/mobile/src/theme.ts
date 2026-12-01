import React from 'react';
import { StyleSheet, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';
import { deriveBrand, MUTED_TEXT } from './brand';
import DEFAULTS from './theme.defaults.json';
import { BRAND_COLOUR } from './config';

/* =============================================================================
 * The app's design tokens.
 *
 * ---- THE BRAND IS RESOLVED WHEN THIS MODULE EVALUATES -----------------------
 * The teal used to be written here as a constant, which meant a council could
 * only change it by rebuilding — and a council has a zip, not a toolchain. Now
 * the ONE colour they chose arrives at run time (config.ts → apiBase.ts →
 * `window.__LGERP__`, written by serve.cjs out of brand.json) and the other
 * eight tokens are derived from it by brand.ts, the file all three trees share.
 *
 * That this works at all rests on WHEN it happens, and the timing is not luck:
 *
 *   * serve.cjs injects `<script src="/lgerp-config.js">` as the FIRST tag in
 *     <head>. It is not deferred, so it executes during parse.
 *   * The Expo bundle is `<script defer>` at the end of <body>, so it cannot
 *     execute until the document has finished parsing.
 *   * Therefore `window.__LGERP__` exists before the first module of the bundle
 *     is evaluated — including this one.
 *
 * So `colors` is already the council's palette by the time anything reads it.
 * The 56 `StyleSheet.create()` calls in this app all run at module scope, which
 * sounds like the thing that makes runtime theming impossible and is in fact the
 * thing that makes it free: module scope is AFTER the config script and BEFORE
 * the first render. All 966 `colors.*` references across 60 files follow the
 * council with no refactor, no context, no re-render and no flash of the
 * supplier's teal.
 *
 * (config.ts already relies on precisely this for API_URL. Same mechanism, same
 * guarantee — see the long note in apiBase.ts.)
 *
 * ---- WHAT A COUNCIL CANNOT TOUCH --------------------------------------------
 * Only the brand family is theirs. The neutrals below and the semantic colours
 * (danger red, success green, warning amber, the status pills, the icon tints)
 * are FIXED, because they carry meaning and they carry the accessibility
 * guarantee — a council whose brand is red does not get a product where success
 * is red. brand.ts's header sets out that split in full.
 * ===========================================================================*/

/** The nine brand tokens, derived once from the council's single colour. */
const B = deriveBrand(BRAND_COLOUR);

/* =============================================================================
 * THE THEME IS LIVE NOW (Styling Migration R1 and R2).
 *
 * Everything below starts from theme.defaults.json, the one place the resident
 * app's default colours, sizes and corners are written, and the council's
 * published theme (Administration, Council Identity, Appearance, in the staff
 * app) changes any of them with no new build or store release.
 *
 * The objects keep their names and shapes (colors, tint, radius, type, shadow)
 * so the hundred and more screens that read them did not have to change what
 * they read. A theme is applied by changing these objects IN PLACE and then
 * telling every mounted screen, through ThemeContext, that the generation has
 * moved on. Styles made with makeStyles() are rebuilt for the new generation
 * the next time each screen renders. See ThemeProvider below for when that is.
 * ===========================================================================*/
const D: any = DEFAULTS;

const NAMED_COLORS = {
  brand: B.brand,
  /** A lighter brand shade for secondary emphasis. */
  brandLight: B.brandLight,
  /** The faintest brand-tinted fill — panels, the forgotten-password box. */
  brandDim: B.brandEdge,
  /** Hover / pressed states for brand surfaces, for the screens that want them. */
  brandHover: B.brandHover,
  brandActive: B.brandActive,
  /** Progressively stronger tints of the brand over white — see brand.ts. */
  brandWash: B.brandWash,
  brandTint: B.brandTint,
  brandChip: B.brandChip,
  accent: D.colors.accent as string,
  bg: D.colors.bg as string,
  card: D.colors.card as string,
  text: D.colors.text as string,
  /** Muted text. The same token the readability gate measures (MUTED_TEXT). */
  textDim: MUTED_TEXT,
  line: D.colors.line as string,
  disabledText: D.colors.disabledText as string,
  danger: D.colors.danger as string,
  dangerBg: D.colors.dangerBg as string,
  success: D.colors.success as string,
  successBg: D.colors.successBg as string,
  warn: D.colors.warn as string,
  warnBg: D.colors.warnBg as string,
  white: D.colors.white as string,
  black: D.colors.black as string,
  onBrand: B.brandOn,
  /** Secondary text on a brand surface. */
  onBrandSubtle: 'rgba(255,255,255,0.86)',
};
/* Every colour in theme.defaults.json is a theme setting, so a colour added
   there is one at once; the named ones above are the brand family and the
   ones with a doc comment. */
export const colors: typeof NAMED_COLORS & Record<string, string> = { ...(D.colors as Record<string, string>), ...NAMED_COLORS };

export const radius = { sm: D.radius.sm as number, md: D.radius.md as number, lg: D.radius.lg as number, pill: 999 };

/** The 4-point spacing scale: spacing(4) is 16. The unit is part of the theme. */
let SPACE_UNIT: number = D.space.unit;
export const spacing = (n: number) => n * SPACE_UNIT;

export const type = {
  h1: { fontSize: D.type.h1 as number, fontWeight: '700' as const },
  h2: { fontSize: D.type.h2 as number, fontWeight: '700' as const },
  h3: { fontSize: D.type.h3 as number, fontWeight: '700' as const },
  body: { fontSize: D.type.body as number, fontWeight: '400' as const },
  label: { fontSize: D.type.label as number, fontWeight: '600' as const },
  small: { fontSize: D.type.small as number, fontWeight: '400' as const },
};

export const shadow = {
  card: {
    shadowColor: D.colors.black as string,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
};

/** Tinted tiles (home screen, menus): a pale fill with a readable foreground. */
export const tint = {
  blue: { bg: D.tint.blueBg as string, fg: D.tint.blueFg as string },
  purple: { bg: D.tint.purpleBg as string, fg: D.tint.purpleFg as string },
  green: { bg: D.tint.greenBg as string, fg: D.tint.greenFg as string },
  red: { bg: D.tint.redBg as string, fg: D.tint.redFg as string },
  teal: { bg: D.tint.tealBg as string, fg: D.tint.tealFg as string },
  orange: { bg: D.tint.orangeBg as string, fg: D.tint.orangeFg as string },
  yellow: { bg: D.tint.yellowBg as string, fg: D.tint.yellowFg as string },
};

/** Status pill colours: { new, active, final, draft, issued, ok, pending, refused }.
 *  Built from the "xxxBg"/"xxxFg" pairs in theme.defaults.json. */
export const status: Record<string, { bg: string; fg: string }> = (() => {
  const out: Record<string, { bg: string; fg: string }> = {};
  for (const [k, v] of Object.entries(D.status as Record<string, string>)) {
    const fam = k.replace(/(Bg|Fg)$/, ''); const part = k.endsWith('Bg') ? 'bg' : 'fg';
    out[fam] = out[fam] || { bg: 'transparent', fg: D.colors.text };
    (out[fam] as any)[part] = v;
  }
  return out;
})();

/** Per-component settings a theme may change (Design decision: allowlisted
 *  properties only: colours, borders, corners, padding, sizes, weights). */
export const components = JSON.parse(JSON.stringify(D.components)) as {
  button: { radius: number; fontWeight: string; paddingV: number };
  input: { radius: number; borderWidth: number };
  card: { radius: number; padding: number };
  listRow: { paddingV: number };
  chip: { radius: number };
  header: { fontSize: number };
  tabBar: { fontSize: number };
};

const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
export function statusPill(sr: { status?: string | null; statusCode?: string | null; stage?: string | null; isFinal?: boolean; finalisedDate?: string | null; isDraft?: boolean }) {
  const label = titleCase(sr.status || 'Received');
  const probe = `${sr.stage || ''} ${sr.statusCode || ''} ${sr.status || ''}`.toLowerCase();
  let tone: 'new' | 'active' | 'final' | 'draft';
  if (sr.isDraft) tone = 'draft';
  else if (sr.isFinal || sr.finalisedDate || /final|complete|closed|resolved/.test(probe)) tone = 'final';
  else if (/action|progress|assign|investigat|open|work/.test(probe)) tone = 'active';
  else tone = 'new';
  const map = status;
  return { label: sr.isDraft ? 'Draft' : label, ...map[tone] };
}

/* =============================================================================
 * APPLYING A THEME, AND THE STYLES THAT FOLLOW IT.
 * ===========================================================================*/

/** The theme schema this build of the app reads. Sent to the server, which
 *  answers with the newest published theme this app understands. */
export const THEME_SCHEMA = 1;

const PRISTINE = JSON.parse(JSON.stringify({ colors, radius, type: Object.fromEntries(Object.entries(type).map(([k, v]) => [k, v.fontSize])), tint, status, components, unit: SPACE_UNIT }));

let generation = 0;
const listeners = new Set<(g: number) => void>();
let appliedOverrides: Record<string, string | number> = {};

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;

/**
 * Check a theme the server sent before using any of it. Anything unreadable
 * means the whole theme is refused and the last good one stays: a resident
 * never sees a half-applied or broken screen.
 */
export function checkResidentTheme(over: any): string | null {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return 'not an object';
  for (const [name, v] of Object.entries(over)) {
    const [group, key, sub] = name.split('.');
    if (['colors', 'tint', 'status'].includes(group)) {
      if (typeof v !== 'string' || !HEX.test(v)) return `${name} is not a colour`;
      const known = group === 'colors' ? key in colors : group === 'tint' ? `${key}` in (DEFAULTS as any).tint : `${key}` in (DEFAULTS as any).status;
      if (!known) return `${name} is not a setting`;
    } else if (group === 'radius' || group === 'type' || group === 'space') {
      const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 999) return `${name} is out of range`;
      if (group === 'type' && (n < 10 || n > 32)) return `${name} is out of range`;
    } else if (group === 'components') {
      if (!(key in components) || !sub || !(sub in (components as any)[key])) return `${name} is not a setting`;
      if (sub === 'fontWeight') { if (!/^[3-9]00$/.test(String(v))) return `${name} is not a weight`; }
      else { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 999) return `${name} is out of range`; }
    } else return `${name} is not a setting`;
  }
  return null;
}

/** Change the theme objects in place, then move the generation on. */
export function applyResidentTheme(over: Record<string, string | number>): void {
  // Start from the shipped values every time, so a setting the council has
  // since removed goes back to its default rather than sticking.
  Object.assign(colors, PRISTINE.colors);
  Object.assign(radius, PRISTINE.radius);
  for (const [k, n] of Object.entries(PRISTINE.type)) (type as any)[k].fontSize = n;
  for (const k of Object.keys(tint)) Object.assign((tint as any)[k], PRISTINE.tint[k]);
  for (const k of Object.keys(status)) Object.assign((status as any)[k], PRISTINE.status[k]);
  for (const k of Object.keys(components)) Object.assign((components as any)[k], PRISTINE.components[k]);
  SPACE_UNIT = PRISTINE.unit;
  for (const [name, v] of Object.entries(over || {})) {
    const [group, key, sub] = name.split('.');
    // The environment band's colour is fixed: it must never look like the council's own.
    if (group === 'colors' && key === 'environment') continue;
    if (group === 'colors') (colors as any)[key] = v;
    else if (group === 'tint') { const fam = key.replace(/(Bg|Fg)$/, ''); const part = key.endsWith('Bg') ? 'bg' : 'fg'; if ((tint as any)[fam]) (tint as any)[fam][part] = v; }
    else if (group === 'status') { const fam = key.replace(/(Bg|Fg)$/, ''); const part = key.endsWith('Bg') ? 'bg' : 'fg'; if ((status as any)[fam]) (status as any)[fam][part] = v; }
    else if (group === 'radius') (radius as any)[key] = Number(v);
    else if (group === 'type' && (type as any)[key]) (type as any)[key].fontSize = Number(v);
    else if (group === 'space' && key === 'unit') SPACE_UNIT = Number(v);
    else if (group === 'components' && (components as any)[key]) (components as any)[key][sub] = sub === 'fontWeight' ? String(v) : Number(v);
  }
  shadow.card.shadowColor = colors.black;
  appliedOverrides = { ...(over || {}) };
  generation += 1;
  listeners.forEach((fn) => fn(generation));
}

export const ThemeContext = React.createContext(0);
/** The current theme generation. A screen that reads it re-renders when the theme changes. */
export function useThemeGeneration(): number { return React.useContext(ThemeContext); }

/**
 * Styles that follow the theme. Write
 *   const useStyles = makeStyles(() => ({ card: { backgroundColor: colors.card } }));
 * at module scope, where StyleSheet.create used to be, and
 *   const styles = useStyles();
 * at the top of each component that uses them. The factory reads the theme
 * objects above, and is run again (once, not per component) whenever the
 * theme changes.
 */
type NamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle | ImageStyle };
/**
 * A text size that follows the council theme. Screens were written in plain
 * pixels (15, 13, 12…); fs(13) is that size scaled by however much the council
 * has made body text larger or smaller, so the Body text setting in the theme
 * editor reaches every line of text in the app, not only the few written as
 * type.body. Call it inside a makeStyles factory or a render, never at module
 * scope, so it is worked out again when the theme changes.
 */
export function fs(px: number): number {
  const ratio = (type.body.fontSize as number) / (D.type.body as number);
  return Math.round(px * ratio * 2) / 2;
}

export function makeStyles<T extends NamedStyles<T> | NamedStyles<any>>(factory: () => T & NamedStyles<any>): () => T {
  let made: T | null = null; let madeFor = -1;
  return function useStyles(): T {
    const g = React.useContext(ThemeContext);
    if (!made || madeFor !== g) { made = StyleSheet.create(factory()) as T; madeFor = g; }
    return made as T;
  };
}

/* ---- Where the theme comes from ---------------------------------------- */
const CACHE_KEY = `lgerp.theme.resident.v${THEME_SCHEMA}`;
let pending: Record<string, string | number> | null = null;
let currentId: string | null = null;
let previewing = false;
export function isPreviewingTheme(): boolean { return previewing; }

function readCacheSync(): { id: string | null; resident: Record<string, any> } | null {
  try {
    const g: any = globalThis as any;
    if (g.localStorage) { const raw = g.localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) : null; }
  } catch { /* nothing cached */ }
  return null;
}

/* On the web build the cache is read synchronously, here, as this module is
   first imported, so the very first frame already wears the council's theme. */
(() => {
  const c = readCacheSync();
  if (c && !checkResidentTheme(c.resident)) { applyResidentTheme(c.resident); currentId = c.id; generation = 0; }
})();

/** Apply a theme that arrived in the background, at the next screen change. */
export function applyPendingResidentTheme(): void {
  if (!pending) return;
  applyResidentTheme(pending); pending = null;
}

function previewTicketFromUrl(): string | null {
  try {
    const g: any = globalThis as any;
    const q = g.location?.search ? new URLSearchParams(g.location.search) : null;
    return q?.get('themePreview') || null;
  } catch { return null; }
}

async function reportBadTheme(apiUrl: string, council: string, why: string) {
  try {
    await fetch(`${apiUrl}/api/portal/theme/rejected`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': council }, body: JSON.stringify({ reason: why.slice(0, 200) }) });
  } catch { /* the log is best-effort; the last good theme is already on screen */ }
}

/**
 * Fetch the live theme. With nothing on screen yet it is applied at once;
 * otherwise it waits for the next screen change. A preview link (from the
 * staff theme editor) applies the in-test theme straight away and is never cached.
 */
export async function refreshResidentTheme(opts: { apiUrl: string; council: string; appVersion: string; storeSet?: (k: string, v: string) => Promise<void> }): Promise<void> {
  const ticket = previewTicketFromUrl();
  try {
    const res = await fetch(`${opts.apiUrl}/api/portal/theme${ticket ? `?preview=${encodeURIComponent(ticket)}` : ''}`, {
      headers: { 'X-Council-Code': opts.council, 'X-App-Version': opts.appVersion, 'X-Theme-Schema': String(THEME_SCHEMA) },
    });
    if (!res.ok) return;
    const doc = await res.json();
    if (Number(doc?.schemaVersion) > THEME_SCHEMA) { void reportBadTheme(opts.apiUrl, opts.council, `schema ${doc?.schemaVersion} is newer than this app`); return; }
    const bad = checkResidentTheme(doc?.resident || {});
    if (bad) { void reportBadTheme(opts.apiUrl, opts.council, bad); return; }
    if (ticket) { previewing = true; applyResidentTheme(doc.resident || {}); return; }
    const same = currentId === (doc.id ?? null) && JSON.stringify(appliedOverrides) === JSON.stringify(doc.resident || {});
    const save = JSON.stringify({ id: doc.id ?? null, resident: doc.resident || {} });
    try { const g: any = globalThis as any; if (g.localStorage) g.localStorage.setItem(CACHE_KEY, save); else if (opts.storeSet) await opts.storeSet(CACHE_KEY, save); } catch { /* not remembered, still applied */ }
    if (same) return;
    currentId = doc.id ?? null;
    if (generation === 0 && !Object.keys(appliedOverrides).length) applyResidentTheme(doc.resident || {});
    else pending = doc.resident || {};
  } catch { /* offline: the cached or bundled theme stays */ }
}

/** Native start-up: read the cached theme (asynchronous storage) before the first screen. */
export async function loadCachedResidentTheme(storeGet: (k: string) => Promise<string | null>): Promise<void> {
  if (readCacheSync()) return; // web: already applied
  try {
    const raw = await storeGet(CACHE_KEY);
    const c = raw ? JSON.parse(raw) : null;
    if (c && !checkResidentTheme(c.resident)) { applyResidentTheme(c.resident); currentId = c.id; }
  } catch { /* bundled defaults */ }
}

/** Subscribe to theme changes (ThemeProvider uses this). */
export function onThemeChange(fn: (g: number) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function themeGeneration(): number { return generation; }
