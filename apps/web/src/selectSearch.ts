/* =============================================================================
 * SEARCH AS YOU TYPE ON EVERY LONG DROP-DOWN (build 52, Changes v15)
 *
 * Any drop-down in the staff app with more than THRESHOLD choices opens a
 * search box instead of the browser's own list: typing filters the choices by
 * any word in them, the arrow keys move, Enter or a click chooses, Escape puts
 * it back. The choice is made on the drop-down itself (its value, then a change
 * event), so every screen's own handling of the drop-down is unchanged and no
 * screen had to be rewritten for it. A short drop-down keeps the browser's list.
 *
 * It is installed once, for the whole document. It reads the drop-down's
 * options as they are when it opens, so a list that loads later is searched as
 * it is then.
 * ========================================================================== */
const THRESHOLD = 10;
let open: { sel: HTMLSelectElement; box: HTMLDivElement; input: HTMLInputElement; list: HTMLUListElement; items: HTMLOptionElement[]; active: number } | null = null;
let seq = 0;

function big(el: EventTarget | null): el is HTMLSelectElement {
  return el instanceof HTMLSelectElement && !el.multiple && !el.disabled && el.size <= 1 && el.options.length > THRESHOLD && !el.closest('[data-native-select]');
}
function choose(sel: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (setter) setter.call(sel, value); else sel.value = value;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}
function close(restoreFocus = true) {
  if (!open) return;
  const { sel, box } = open;
  box.remove();
  sel.removeAttribute('aria-expanded');
  open = null;
  if (restoreFocus) sel.focus({ preventScroll: true });
}
function render() {
  if (!open) return;
  const q = open.input.value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const all = Array.from(open.sel.options).filter((o) => !o.disabled || o.value === '');
  open.items = words.length ? all.filter((o) => { const t = `${o.text} ${o.value}`.toLowerCase(); return words.every((w) => t.includes(w)); }) : all;
  if (open.active >= open.items.length) open.active = open.items.length - 1;
  if (open.active < 0 && open.items.length) open.active = 0;
  const list = open.list;
  list.textContent = '';
  open.items.slice(0, 300).forEach((o, i) => {
    const li = document.createElement('li');
    li.id = `lg-ss-${seq}-${i}`;
    li.setAttribute('role', 'option');
    li.className = `lg-ss__opt${i === open!.active ? ' lg-ss__opt--on' : ''}${o.value === open!.sel.value ? ' lg-ss__opt--sel' : ''}`;
    li.setAttribute('aria-selected', String(o.value === open!.sel.value));
    li.textContent = o.text || ' ';
    li.addEventListener('mousedown', (e) => { e.preventDefault(); const s = open!.sel; close(); choose(s, o.value); });
    list.appendChild(li);
  });
  if (!open.items.length) { const li = document.createElement('li'); li.className = 'lg-ss__none'; li.textContent = 'Nothing matches.'; list.appendChild(li); }
  if (open.items.length > 300) { const li = document.createElement('li'); li.className = 'lg-ss__none'; li.textContent = `${open.items.length - 300} more: type more to narrow the list.`; list.appendChild(li); }
  open.input.setAttribute('aria-activedescendant', open.active >= 0 ? `lg-ss-${seq}-${open.active}` : '');
  list.querySelector('.lg-ss__opt--on')?.scrollIntoView({ block: 'nearest' });
}
function place() {
  if (!open) return;
  const r = open.sel.getBoundingClientRect();
  const w = Math.max(r.width, 280);
  const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
  const below = window.innerHeight - r.bottom;
  const box = open.box;
  box.style.setProperty('--lg-ss-left', `${left}px`);
  box.style.setProperty('--lg-ss-width', `${w}px`);
  if (below < 260 && r.top > below) { box.style.setProperty('--lg-ss-top', 'auto'); box.style.setProperty('--lg-ss-bottom', `${window.innerHeight - r.top + 2}px`); }
  else { box.style.setProperty('--lg-ss-top', `${r.bottom + 2}px`); box.style.setProperty('--lg-ss-bottom', 'auto'); }
}
function openFor(sel: HTMLSelectElement, initial = '') {
  close(false);
  seq++;
  const box = document.createElement('div');
  box.className = 'lg-ss';
  const input = document.createElement('input');
  input.className = 'lg-ss__input';
  input.type = 'search';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-autocomplete', 'list');
  const label = sel.getAttribute('aria-label') || sel.closest('label')?.childNodes[0]?.textContent?.trim() || 'choices';
  input.setAttribute('aria-label', `Search ${label}`);
  input.placeholder = 'Type to search';
  const list = document.createElement('ul');
  list.className = 'lg-ss__list';
  list.setAttribute('role', 'listbox');
  list.id = `lg-ss-list-${seq}`;
  input.setAttribute('aria-controls', list.id);
  box.append(input, list);
  document.body.appendChild(box);
  sel.setAttribute('aria-expanded', 'true');
  open = { sel, box, input, list, items: [], active: Math.max(0, sel.selectedIndex) };
  input.value = initial;
  place();
  render();
  if (!initial) { const i = open.items.findIndex((o) => o.value === sel.value); if (i >= 0) { open.active = i; render(); } }
  input.addEventListener('input', () => { if (open) { open.active = 0; render(); } });
  input.addEventListener('keydown', (e) => {
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); open.active = Math.min(open.items.length - 1, open.active + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); open.active = Math.max(0, open.active - 1); render(); }
    else if (e.key === 'PageDown') { e.preventDefault(); open.active = Math.min(open.items.length - 1, open.active + 10); render(); }
    else if (e.key === 'PageUp') { e.preventDefault(); open.active = Math.max(0, open.active - 10); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = open.items[open.active]; const s = open.sel; close(); if (o) choose(s, o.value); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') { close(false); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (open && document.activeElement !== open.input) close(false); }, 120));
  input.focus({ preventScroll: true });
}

export function installSelectSearch() {
  if (typeof document === 'undefined' || (window as any).__lgSelectSearch) return;
  (window as any).__lgSelectSearch = true;
  document.addEventListener('mousedown', (e) => {
    if (open && !open.box.contains(e.target as Node) && e.target !== open.sel) close(false);
    if (big(e.target) && e.button === 0) { e.preventDefault(); (e.target as HTMLSelectElement).focus({ preventScroll: true }); openFor(e.target as HTMLSelectElement); }
  }, true);
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!big(t) || open) return;
    if ((e.key === 'ArrowDown' && e.altKey) || e.key === 'Enter' || e.key === ' ' || e.key === 'F4') { e.preventDefault(); openFor(t); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openFor(t, e.key); }
  }, true);
  window.addEventListener('resize', () => close(false));
  window.addEventListener('scroll', (e) => { if (open && !open.box.contains(e.target as Node)) place(); }, true);
}
