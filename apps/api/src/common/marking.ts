import { AsyncLocalStorage } from 'node:async_hooks';

/* =============================================================================
 * THE SECURITY CLASSIFICATION ON EVERY EXPORT (build 34, CRM compliance pack
 * item 26).
 *
 * A council sets a label such as OFFICIAL: Sensitive in Administration, Security
 * settings. The label has to be printed in the header and footer of every PDF,
 * Word and Excel file the product makes, every printed report and every
 * scheduled report.
 *
 * There are dozens of places that build a file, and more will be written. So
 * the label is not passed to each of them. The request interceptor
 * (ops/classification.interceptor.ts) and the scheduled report runner put the
 * council's marking here for the life of the work, and the three builders in
 * common/ (pdf.ts, docx.ts, xlsx.ts) read it when they write the page header and
 * footer. A file written next year by a route nobody has thought of yet is
 * marked the day it exists, which is the property that matters.
 * ===========================================================================*/
export type Marking = { label: string; colour: string | null };
const store = new AsyncLocalStorage<Marking | null>();

/** The marking for the work in hand, or null when the council has not set one. */
export function currentMarking(): Marking | null {
  const m = store.getStore();
  return m && m.label ? m : null;
}

/** Run some work with a marking in force. */
export function withMarking<T>(m: Marking | null, fn: () => T): T {
  return store.run(m && m.label ? m : null, fn);
}

/** The colour as six hex digits (no hash), or the default dark red. */
export function markingHex(m: Marking | null | undefined): string {
  const c = String(m?.colour || '').replace(/^#/, '');
  return /^[0-9A-Fa-f]{6}$/.test(c) ? c.toUpperCase() : 'A4262C';
}

/** The colour as PDF fill numbers ("r g b"). */
export function markingRgb(m: Marking | null | undefined): string {
  const h = markingHex(m);
  return [0, 2, 4].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
}
