import { Platform } from 'react-native';

/* =============================================================================
 * THE BROWSER'S "LEAVE SITE?" PROMPT ON EVERY RESIDENT FORM WITH UNSAVED
 * ENTRIES (build 34, CRM compliance pack item 23).
 *
 * The resident app on the web: closing the tab, refreshing or leaving with
 * something typed and not sent shows the browser's own confirmation. Nothing is
 * asked once the form has been sent (any successful write to the council, see
 * api/client.ts) or once the screen with the entries has been left inside the
 * app (its fields are no longer on the page). Search boxes are not entries.
 * On a phone, as an installed app, there is no tab to close, and this does
 * nothing.
 * ===========================================================================*/
const dirty = new Set<any>();
let installed = false;

function counts(el: any): boolean {
  if (!el || typeof el.closest !== 'function') return false;
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'input') {
    const t = String(el.type || 'text').toLowerCase();
    if (['search', 'button', 'submit', 'reset', 'hidden', 'image', 'file', 'checkbox', 'radio'].includes(t)) return false;
  } else if (tag !== 'textarea' && tag !== 'select') return false;
  if (el.closest('[role="search"], [data-no-unsaved]')) return false;
  const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`;
  return !/search|filter|find/i.test(hint);
}

export function hasUnsaved(): boolean {
  for (const el of Array.from(dirty)) if (!el.isConnected) dirty.delete(el);
  return dirty.size > 0;
}

/** Something was sent to the council: what was typed has been kept. */
export function markSaved() { dirty.clear(); }

export function installUnsavedGuard() {
  if (installed || Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;
  const mark = (e: any) => { if (e.isTrusted && counts(e.target)) dirty.add(e.target); };
  document.addEventListener('input', mark, true);
  document.addEventListener('change', mark, true);
  window.addEventListener('beforeunload', (e: any) => {
    if (!hasUnsaved()) return;
    e.preventDefault();
    e.returnValue = '';
    return '';
  });
}

/** Writes that are not a resident sending a form. */
export const NOT_A_SAVE = /\/(search|preview|lookup|suggest|validate|ai-classify|classify|quote|calculate|address-search)(\/|$|\?)/i;
