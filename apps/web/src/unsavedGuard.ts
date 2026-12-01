/* =============================================================================
 * THE BROWSER'S "LEAVE SITE?" PROMPT ON EVERY FORM WITH UNSAVED ENTRIES
 * (build 34, CRM compliance pack item 23).
 *
 * Closing the tab, refreshing or leaving the page with something typed and not
 * saved shows the browser's own confirmation. Nothing is asked once the form
 * has been saved or cancelled.
 *
 * WHY ONE WATCHER AND NOT A HOOK IN EACH FORM. There are hundreds of forms, and
 * the next one written would be the one without the hook. So this watches the
 * whole page instead:
 *   - an entry typed into a field in a form, a dialog or a drawer marks that
 *     field as unsaved (search boxes and list filters are not entries);
 *   - a successful save to the server (any write that is not a search, a
 *     preview, a test or an export; see api.ts) clears every mark, because the
 *     entries have been kept;
 *   - a field that is no longer on the page (the dialog was cancelled or closed
 *     after saving) no longer counts;
 *   - submitting a form clears it.
 * useDiscardGuard (Dialog.tsx) still asks inside the app when a dialog with
 * entries is closed; this is the same protection for leaving the page itself.
 * ===========================================================================*/
const dirty = new Set<Element>();
let installed = false;

const SCOPE = 'form, [role="dialog"], [role="alertdialog"], dialog, [data-unsaved-guard], .lg-drawer';
function counts(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.closest('[data-no-unsaved], [role="search"], [role="toolbar"], .lg-toolbar, .lg-filterrow, .lg-pager, .lg-sidebar, .lg-open-tabs, .lg-grid-filters')) return false;
  if (/(^|\s)lg-(filter-input|event-search)/.test(el.className || '')) return false;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    if (['search', 'button', 'submit', 'reset', 'hidden', 'image', 'file'].includes(t)) return false;
    if (el.getAttribute('role') === 'combobox' && !el.closest(SCOPE)) return false;
  } else if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLSelectElement) && !el.isContentEditable) return false;
  if (el.closest(SCOPE)) return true;
  /* A form laid out on the page rather than in a dialog: any entry field in the
     main area, unless it reads as a search or a filter. */
  const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('name') || ''}`;
  return !!el.closest('main') && !/search|filter|find|jump to|go to/i.test(hint);
}

/** Is anything typed and not saved still on the page? */
export function hasUnsaved(): boolean {
  for (const el of Array.from(dirty)) if (!el.isConnected) dirty.delete(el);
  return dirty.size > 0;
}

/** A save reached the server: what was typed has been kept. */
export function markSaved() { dirty.clear(); }

export function installUnsavedGuard() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const mark = (e: Event) => { if (e.isTrusted && counts(e.target)) dirty.add(e.target as Element); };
  document.addEventListener('input', mark, true);
  document.addEventListener('change', mark, true);
  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement | null;
    for (const el of Array.from(dirty)) if (f && f.contains(el)) dirty.delete(el);
  }, true);
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsaved()) return;
    e.preventDefault();
    /* Older browsers need returnValue set; every current browser shows its own wording. */
    e.returnValue = '';
    return '';
  });
}

/** Writes that are not saves: they leave what is typed unsaved. */
export const NOT_A_SAVE = /\/(export|search|preview|test|lookup|suggest|validate|ai|ask|classify|draft-text|link-search|quote|calculate)(\/|$|\?)/i;
