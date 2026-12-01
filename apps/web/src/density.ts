/* =============================================================================
 * density.ts: COMPACT OR COMFORTABLE, PER OFFICER (build 56, remediation plan
 * "Density: compact and comfortable modes, persisted per user").
 *
 * Comfortable is the standard layout. Compact makes the boxes, table rows and
 * cards tighter, for an officer who works long registers on a small screen.
 * The choice is kept per signed-in officer on this browser, and applied to the
 * page before it paints (see styles/forms55.css, [data-density="compact"]).
 * ===========================================================================*/
/* Build 61 (design brief 6.1): a third mode, High density, for an officer who works
   long registers on a large screen: smaller boxes and rows than Compact. */
export type Density = 'comfortable' | 'compact' | 'dense';
export const DENSITIES: Array<{ key: Density; label: string }> = [
  { key: 'comfortable', label: 'Comfortable view (more space)' },
  { key: 'compact', label: 'Compact view (more on screen)' },
  { key: 'dense', label: 'High-density view (most on screen)' },
];
const key = (userId: string | null | undefined) => `lgerp.density.${userId || 'anon'}`;
export function readDensity(userId?: string | null): Density {
  try { const v = localStorage.getItem(key(userId)); return v === 'compact' || v === 'dense' ? v : 'comfortable'; } catch { return 'comfortable'; }
}
export function applyDensity(d: Density): void {
  try { document.documentElement.dataset.density = d; } catch { /* no document */ }
}
export function saveDensity(userId: string | null | undefined, d: Density): void {
  try { localStorage.setItem(key(userId), d); } catch { /* storage off: still applied for this visit */ }
  applyDensity(d);
}
