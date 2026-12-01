import { apiBaseUrl } from './api';

/* =============================================================================
 * THE COUNCIL THEME IN THE STAFF APP (Styling Migration R2 and R5).
 *
 * The staff app ships with its defaults in styles/tokens.css. The council's
 * published theme (edited under Administration, Council Identity, Appearance)
 * changes any of those values, and arrives from the server, so a change
 * reaches every staff screen with no new build.
 *
 * Order on start-up, the same as the resident app:
 *   1. The last theme this browser received is applied before React renders,
 *      so nothing flashes from the defaults to the council's values.
 *   2. The live theme is fetched in the background. A new version is applied
 *      at the next screen change rather than repainting the screen somebody is
 *      typing into. On a first visit with nothing cached it is applied at once.
 *
 * Values are written as inline custom properties on <html>, beside the brand
 * family that applyBranding() writes, so they outrank tokens.css. Only names
 * that tokens.css declares are accepted, which keeps a theme to values.
 * ===========================================================================*/

const CACHE_KEY = 'lgerp.theme.staff.v1';
type ThemeDoc = { version: number; id: string | null; staff: Record<string, string> };

let applied: Record<string, string> = {};
let pending: ThemeDoc | null = null;
let current: ThemeDoc | null = null;

const SAFE_NAME = /^--lg-[a-z0-9-]+$/;
const SAFE_VALUE = /^[#\w\s.,()%"'-]{1,200}$/;
const PROTECTED = /^--lg-(danger|success|warning|info)(-text|-wash)?$/;

function write(staff: Record<string, string>) {
  const root = document.documentElement;
  for (const name of Object.keys(applied)) if (!(name in staff) && !name.startsWith('--lg-brand')) root.style.removeProperty(name);
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(staff || {})) {
    /* Build 61: status colours keep their meaning; a theme that names one is not applied for it. */
    if (!SAFE_NAME.test(name) || name.startsWith('--lg-brand') || name === '--lg-magenta-700' || PROTECTED.test(name) || !SAFE_VALUE.test(String(value))) continue;
    root.style.setProperty(name, String(value));
    next[name] = String(value);
  }
  applied = next;
}

function read(): ThemeDoc | null {
  try { const raw = localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function save(doc: ThemeDoc) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(doc)); } catch { /* the theme still applies, it just is not remembered */ } }

/** Step 1: the cached theme, before anything renders. */
export function applyCachedTheme(): void {
  const doc = read();
  if (doc && doc.staff && typeof doc.staff === 'object') { write(doc.staff); current = doc; }
}

/** Step 2: the live theme. `immediately` on start-up; otherwise held for the next screen change. */
export async function refreshTheme(opts: { immediately?: boolean } = {}): Promise<void> {
  try {
    const res = await fetch(`${apiBaseUrl()}/api/theme`, { headers: { 'X-Council-Code': councilHeader() }, cache: 'no-store' });
    if (!res.ok) return;
    const doc = await res.json() as ThemeDoc;
    if (!doc || typeof doc.staff !== 'object') return;
    const same = current && current.id === doc.id && JSON.stringify(current.staff) === JSON.stringify(doc.staff);
    save(doc);
    if (same) return;
    if (opts.immediately || !current) { write(doc.staff); current = doc; pending = null; }
    else pending = doc;
  } catch { /* offline: keep what is on the screen */ }
}

/** Called by the app when a different screen is opened. */
export function applyPendingTheme(): void {
  if (!pending) return;
  write(pending.staff); current = pending; pending = null;
}

/** The theme editor's live preview: apply a document now, or put the live one back. */
export function previewStaffTheme(staff: Record<string, string> | null): void {
  if (staff) write(staff); else write(current?.staff || {});
}

/* The council this staff app works for, read the same way api.ts reads it. */
function councilHeader() {
  const c = String(((window as any).__LGERP__ || {}).councilCode || '').trim();
  return /^[A-Za-z0-9_-]{1,40}$/.test(c) ? c : 'DEMO';
}
