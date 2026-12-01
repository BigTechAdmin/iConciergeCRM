/**
 * Label association, applied to the rendered DOM.
 *
 * ---- The problem -------------------------------------------------------------
 * The staff app contains ~1,200 `<label>` elements and, before this, exactly
 * zero `htmlFor` attributes. Nearly all of them follow the same shape, written
 * out by hand in 121 files and by the shared field wrappers:
 *
 *     <div className="lg-field">
 *       <label className="lg-label">Postcode</label>
 *       <input className="lg-input" … />
 *     </div>
 *
 * That is a label as a SIBLING of its control, with nothing tying them together.
 * Visually it is a labelled field. To the accessibility tree it is a stray run of
 * text next to an unlabelled text box, so a screen reader announces "edit, blank"
 * and the officer has no idea which field they are in. That is WCAG 3.3.2 (Labels
 * or Instructions) and 4.1.2 (Name, Role, Value), and it applies to essentially
 * every form in the product.
 *
 * ---- Why it is fixed here, in the DOM ---------------------------------------
 * This is a deliberate decision and it could look wrong later, so: the honest
 * alternative is to add `htmlFor`/`id` by hand to about 1,200 label/control
 * pairs across 121 files. That is a change with 1,200 opportunities to attach
 * the wrong id, it cannot be verified by the type checker, and the next
 * hand-written field would be unlabelled again the day it is added.
 *
 * The pairing rule the whole codebase already follows — "the label labels the
 * control beside it, inside the same wrapper" — is simple, and applying it once
 * at runtime fixes every field, including ones written tomorrow. What lands in
 * the accessibility tree is a real `for`/`id` association, exactly what an audit
 * tool (or a screen reader) checks for; nothing here is a facade.
 *
 * ---- The rule ----------------------------------------------------------------
 * For each <label> that has no `for` and does not already WRAP a control, take
 * the first form control that follows it inside its own parent element, give
 * that control an id if it has none, and point the label at it. A label that
 * already wraps its control is left alone: that association is implicit and
 * already correct. Radio and checkbox groups written as a wrapping label — the
 * pattern used throughout this app — are therefore untouched.
 *
 * It re-runs on DOM changes (React re-renders, drawers opening) via a
 * MutationObserver, debounced to one pass per frame. The observer stays
 * connected while the pass writes, which is safe because it watches childList
 * only and the pass only ever sets attributes; see the note on
 * startLabelAssociation for why pausing it used to lose whole screens' worth of
 * labels.
 */

import { useId, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

const CONTROL = 'input:not([type="hidden"]), select, textarea';
let seq = 0;

/**
 * THE IDS THAT ARE ALREADY SPOKEN FOR, COLLECTED ONCE PER PASS.
 *
 * Both passes below have to answer the same question about each control they
 * consider: is some OTHER label already pointing at this id? They each used to
 * answer it with `root.querySelector('label[for="' + id + '"]')`, a fresh
 * whole-document query, run once per candidate. On a screen carrying a register
 * and an open drawer that is roughly 1,200 of them in a single pass, and the
 * pass runs on every animation frame in which the DOM changed, which is every
 * frame while somebody is typing into a filter row.
 *
 * One walk of `label[for]` answers it for all of them. The set is mutable
 * because `associate` writes new `for` attributes as it goes and the second
 * pass has to see them, exactly as it did when it was re-querying the document.
 */
function takenForIds(root: ParentNode): Set<string> {
  const taken = new Set<string>();
  for (const l of Array.from(root.querySelectorAll<HTMLLabelElement>('label[for]'))) {
    const v = l.getAttribute('for');
    if (v) taken.add(v);
  }
  return taken;
}

function associate(root: ParentNode, taken: Set<string>): number {
  let changed = 0;
  const labels = root.querySelectorAll<HTMLLabelElement>('label:not([for])');
  for (const label of Array.from(labels)) {
    // Already associated by wrapping its control — implicit labelling, correct.
    if (label.querySelector(CONTROL)) continue;
    const parent = label.parentElement;
    if (!parent) continue;

    // The first control after this label, within the same wrapper. Walking
    // siblings (rather than querying the parent's subtree from the top) is what
    // keeps a two-field row — "BSB" then its input, "Account" then its input —
    // pairing each label with its OWN box instead of both with the first one.
    let control: HTMLElement | null = null;
    for (let node = label.nextElementSibling; node && !control; node = node.nextElementSibling) {
      if (node.tagName === 'LABEL') break;                       // the next field's label: stop
      if (node.matches(CONTROL)) control = node as HTMLElement;
      else control = node.querySelector<HTMLElement>(CONTROL);
      // A wrapper element that contains the NEXT label as well is too broad to
      // trust, so don't reach into it.
      if (control && node.querySelector('label')) control = null;
    }
    // Nothing after it inside the wrapper — try the wrapper's own first control,
    // which covers `<div><label/><div><input/></div></div>` shapes.
    if (!control) {
      const first = parent.querySelector<HTMLElement>(CONTROL);
      if (first && parent.querySelectorAll('label').length === 1) control = first;
    }
    if (!control) continue;

    // Don't override a control that is already labelled some other way.
    if (control.getAttribute('aria-label') || control.getAttribute('aria-labelledby')) continue;
    if (control.id && taken.has(control.id)) continue;

    if (!control.id) control.id = `lg-f${++seq}`;
    label.setAttribute('for', control.id);
    taken.add(control.id);
    changed++;
  }
  return changed;
}

/**
 * Second pass: name the controls that have no <label> ANYWHERE to pair with.
 *
 * ---- What the first pass cannot reach ---------------------------------------
 * Running axe over all 273 staff screens found 175 controls that the label pass
 * legitimately could not fix, because there was no label element in the markup
 * at all. They are two recognisable shapes and one leftover:
 *
 *   • CONTROLS INSIDE A TABLE CELL — the per-column filter row on every register,
 *     and the editable cells in the journal / fee / roster grids. A sighted user
 *     reads these off the column header above them ("Ratepayer", "Debit"). To a
 *     screen reader they were 91 anonymous edit boxes in a row.
 *
 *   • CONTROLS WITH ONLY A PLACEHOLDER — search boxes and "≥" amount filters, 71
 *     of them. A placeholder is not an accessible name, and it disappears the
 *     moment you type, which is a WCAG 3.3.2 problem of its own.
 *
 *   • BARE TOOLBAR SELECTS with neither. Those cannot be fixed from the DOM and
 *     were given real `aria-label`s in their own source files.
 *
 * ---- Why deriving a name here is honest, not a facade ------------------------
 * Nothing here invents text. Every name written by this pass is text the author
 * already wrote and the sighted user is already reading — the column header
 * standing directly above the box, or the placeholder inside it. Putting it in
 * the accessibility tree makes the two views of the page agree; it does not
 * paper over a missing one. Where there is genuinely no text to use, this pass
 * writes nothing, and the control is left visibly failing an audit rather than
 * quietly given a made-up name.
 *
 * Order matters: an explicit label, aria-label or title already on the control
 * always wins, and the column header beats the placeholder, because a header is
 * the field's identity while a placeholder is usually an example of its value.
 */
const NAMEABLE = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea';

function nameFromColumnHeader(el: HTMLElement): string {
  const cell = el.closest('td, th');
  if (!cell) return '';
  const row = cell.parentElement;
  const table = cell.closest('table');
  if (!row || !table) return '';
  // colSpan-aware index: a two-row header (labels then filters) still lines up.
  let index = 0;
  for (const c of Array.from(row.children)) {
    if (c === cell) break;
    index += (c as HTMLTableCellElement).colSpan || 1;
  }
  const headRows = Array.from(table.querySelectorAll('thead tr'));
  for (const hr of headRows) {
    let i = 0;
    for (const h of Array.from(hr.children)) {
      const span = (h as HTMLTableCellElement).colSpan || 1;
      if (i <= index && index < i + span) {
        // Take the header's own text, not any control the header itself holds.
        const clone = h.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('input, select, textarea').forEach((n) => n.remove());
        const t = (clone.textContent || '').replace(/[▲▼↑↓]/g, ' ').replace(/\s+/g, ' ').trim();
        if (t) return t.slice(0, 60);
      }
      i += span;
    }
  }
  return '';
}

/**
 * THE SAME IDEA FOR A GRID THAT IS NOT A `<table>`.
 *
 * The line editors (purchase order lines, requisition lines) are laid out with
 * `display: grid`: one heading strip of `<div>`s, then one `<div>` per line with
 * a control in each column. On screen that is a table with column headings. In
 * the markup there is no `<table>`, no `<th>` and no `<label>`, so the pass above
 * finds nothing and the fields are announced as "edit, blank" three in a row,
 * which is exactly the state an audit measured in the purchase order and
 * requisition dialogs, where the column order was the only thing distinguishing
 * a quantity box from a unit price box.
 *
 * The rule is deliberately narrow, because a wrong name is worse than none:
 *
 *   • the control's row must itself be a grid,
 *   • the heading strip must be an EARLIER SIBLING of that row, also a grid,
 *   • the two must have the same number of children, so column n means column n
 *     in both,
 *   • the columns must LINE UP: same number of tracks, each the same width to
 *     within a couple of pixels. Exact equality of `grid-template-columns` is
 *     too strict to use, because a heading strip usually carries a pixel or two
 *     of horizontal padding that the rows do not, which moves every flexible
 *     track by that much. Measured on the purchase order line editor, the rows
 *     resolve to `222.719px 70px 90px 267.281px 100px 34px` and the heading to
 *     `220.906px 70px 90px 265.094px 100px 34px`,
 *   • and the strip must hold no control of its own, so it is a heading strip
 *     and not another line.
 *
 * Where any of that does not hold this returns nothing and the control is left
 * visibly failing an audit rather than quietly given an invented name. As with
 * the table rule, the text is the author's own and the sighted user is already
 * reading it; nothing here is made up.
 */
function tracks(v: string): number[] | null {
  const out: number[] = [];
  for (const part of v.split(/\s+/)) {
    if (!part) continue;
    const n = parseFloat(part);
    if (!Number.isFinite(n) || !/px$/.test(part)) return null;   // not a resolved track list
    out.push(n);
  }
  return out.length ? out : null;
}

/** Same number of columns, each within 3 pixels: the columns really do line up. */
function columnsLineUp(a: string, b: string): boolean {
  const ta = tracks(a), tb = tracks(b);
  if (!ta || !tb || ta.length !== tb.length) return false;
  return ta.every((v, i) => Math.abs(v - tb[i]) <= 3);
}

function nameFromGridHeader(el: HTMLElement): string {
  // The child of the row that this control sits in: the grid cell itself.
  let cell: HTMLElement | null = el;
  let row: HTMLElement | null = el.parentElement;
  for (let hops = 0; row && hops < 4; hops++) {
    if (getComputedStyle(row).display === 'grid') break;
    cell = row;
    row = row.parentElement;
  }
  if (!row || !cell || getComputedStyle(row).display !== 'grid') return '';
  const cols = getComputedStyle(row).gridTemplateColumns;
  const index = Array.prototype.indexOf.call(row.children, cell);
  if (index < 0) return '';

  let head: Element | null = row.previousElementSibling;
  while (head) {
    const hs = getComputedStyle(head as HTMLElement);
    const sameShape = hs.display === 'grid'
      && head.children.length === row.children.length
      && columnsLineUp(hs.gridTemplateColumns, cols)
      // A strip holding a control of its own is another line, not the headings.
      && !head.querySelector(NAMEABLE);
    if (sameShape) {
      const h = head.children[index];
      const t = h ? (h.textContent || '').replace(/\s+/g, ' ').trim() : '';
      return t ? t.slice(0, 60) : '';
    }
    head = head.previousElementSibling;
  }
  return '';
}

function nameControls(root: ParentNode, taken: Set<string>): number {
  let changed = 0;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(NAMEABLE))) {
    if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) continue;
    if (el.closest('label')) continue;
    if (el.id && taken.has(el.id)) continue;
    if (el.getAttribute('title')) continue;

    const header = nameFromColumnHeader(el) || nameFromGridHeader(el);
    const placeholder = (el as HTMLInputElement).placeholder || '';
    // A one- or two-character placeholder ("≥", "0.00") describes the format, not
    // the field; prefer the header, and use such a placeholder only alongside one.
    const name = header && placeholder && placeholder.length > 2 && !header.includes(placeholder)
      ? `${header} (${placeholder})`
      : header || (placeholder.length > 2 ? placeholder : header || placeholder);
    if (!name) continue;
    el.setAttribute('aria-label', name);
    changed++;
  }
  return changed;
}

/**
 * Keep the document title describing the screen you are actually on.
 *
 * ---- The problem -------------------------------------------------------------
 * LGERP is a single-page app: choosing a menu item swaps the whole content area
 * but never touches <title>, so the browser tab, the window list, the history
 * entry and — the part that matters here — the first thing a screen reader
 * announces after a navigation all said "LGERP — Property" on every one of the
 * 273 screens. On Payroll it did not merely fail to help; it said Property.
 *
 * WCAG 2.4.2 (Page Titled) is Level A and asks for a title that describes the
 * page's topic or purpose. A title that is right for one screen out of 273 and
 * actively wrong for the rest does not meet it.
 *
 * ---- Why it is done here ------------------------------------------------------
 * Each screen's title is already on the screen, as the <h1> in its header, and
 * it is already correct — the shell renders exactly one at a time. Mirroring
 * that into <title> gets every screen right, including screens added later,
 * without a second list of names to keep in step with the first. Nothing is
 * invented: the tab ends up saying what the heading says.
 *
 * ---- Why the breadcrumb is read as well --------------------------------
 * Mirroring the <h1> alone was not enough, because the <h1> names the MODULE,
 * not the screen. Measured across the running app, 292 screens shared 46
 * titles: all 48 Financials screens (General Ledger, Journals, Trial Balance,
 * Year-End Close, BAS/GST, Payment Run and the rest) said "Financials", 32
 * Rates screens said "Rates", 23 said "Service Requests". Three tabs open on
 * Journals, Trial Balance and Year-End Close were three identical tabs, and
 * arriving at a different screen in the same module re-announced the module, so
 * nothing marked the transition at all. A title that is the same on 48 screens
 * does not describe any of them (WCAG 2.4.2, Level A).
 *
 * The screen's own name is already in the header too, as the last segment of
 * the breadcrumb, the one ScreenChrome marks `aria-current="page"`: "Home ›
 * Financials › General Ledger · Journals". So the title is composed from both,
 * screen first, because a browser tab is truncated from the END and a leading
 * "LGERP" or a leading "Financials" is exactly what the three identical tabs
 * had in common. The module and the product (or the council's name, see below)
 * follow it as context.
 *
 * This is done here rather than by passing the screen name into ScreenTitleBar
 * because the header props are built by moduleHeader(), which 74 call sites in
 * 70 files hand the module to. Reading the crumb costs one query per screen and
 * covers all 292, including any screen added tomorrow.
 */
export function startTitleSync(baseOf: string | (() => string) = 'iConciergeCRM') {
  // A function as well as a string, so a council name the API supplies after
  // start (on a host with no serve.cjs) reaches the tab without a reload.
  const baseNow = () => (typeof baseOf === 'function' ? baseOf() : baseOf);
  // `base` is the COUNCIL's name when one is configured — main.tsx passes it in
  // from branding.tsx. The default is the product name, which is right for a
  // council that has not chosen one and for anything calling this in a test.
  if (typeof MutationObserver === 'undefined') return;
  let last = '';
  const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  /** The breadcrumb of the screen on show, as its segments: for Journals,
   *  ["Home", "Financials", "General Ledger · Journals"]. It is read from the
   *  heading's OWN header and nowhere else. A page opened over a register
   *  (Create Customer, Configure Fields) has a header with no breadcrumb in it,
   *  and reaching past that for the register's crumb underneath is how a screen
   *  ends up titled after the one it is covering. No breadcrumb is a perfectly
   *  good answer: the title is then the heading, which is that page's name. */
  const crumbsOf = (h1: Element | null): string[] => {
    const nav = h1?.parentElement?.parentElement?.querySelector('nav[aria-label="Breadcrumb"]');
    return clean(nav?.textContent).split('›').map(clean).filter(Boolean);
  };
  /** The heading of the screen you can actually see. A menu-launched page
   *  (Create Customer, Configure Fields, Import / Export) is an OVERLAY over
   *  the register it was opened from, and both carry an <h1>, so taking the
   *  first one in the document named the covered screen: 13 screens were titled
   *  "Customers", "Property" or "Streets" while showing something else. The
   *  covered screen is marked inert and aria-hidden by useCoveredInert, which
   *  is exactly the test for "not on show", so the first heading that is
   *  neither is the one the person is reading. */
  const headingOnShow = (): Element | null => {
    for (const h of Array.from(document.querySelectorAll('main h1'))) {
      if (!h.closest('[inert]') && !h.closest('[aria-hidden="true"]')) return h;
    }
    return document.querySelector('main h1') || document.querySelector('h1');
  };
  const sync = () => {
    const h1 = headingOnShow();
    const t = clean(h1?.textContent);
    // Sign-in and the brief blank frame before the first screen paints have no
    // heading; leave whatever the document already said rather than blanking it.
    if (!t) return;
    /* THE SCREEN, THEN WHAT IT BELONGS TO, THEN WHOSE SYSTEM IT IS.
     * The breadcrumb is the authority on the first two, so this stays right
     * whichever of them the <h1> happens to carry: today the heading is the
     * module and the crumb is the screen, and if the heading is ever made the
     * screen name (which is what WCAG 2.4.6 asks of it) the composition does
     * not change. "Home" is dropped as a parent because every breadcrumb starts
     * there, and a segment that repeats another is dropped with it, so a module
     * landing screen says "Property, LGERP" rather than "Property, Property". */
    const crumbs = crumbsOf(h1);
    const screen = crumbs.length ? crumbs[crumbs.length - 1] : t;
    const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2] : '';
    const module = parent && parent !== 'Home' ? parent : (crumbs.length ? '' : (t === screen ? '' : t));
    const base = baseNow();
    const title = [screen, module, base].filter((p, i, a) => p && a.indexOf(p) === i).join(', ');
    if (title === last) return;
    last = title;
    document.title = title;
  };
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; sync(); });
  });
  sync();
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

/**
 * Start associating labels with their controls, and keep doing it as the app
 * re-renders. Safe to call once, from the app entry point.
 */
export function startLabelAssociation(target: HTMLElement = document.body) {
  // One walk of the existing `for` attributes serves both passes; see takenForIds.
  const pass = (root: ParentNode) => {
    const taken = takenForIds(root);
    associate(root, taken);
    nameControls(root, taken);
  };
  if (typeof MutationObserver === 'undefined') { pass(target); return; }
  let scheduled = false;
  /* ---- WHY THE OBSERVER IS NO LONGER PAUSED WHILE THE PASS RUNS -------------
   *
   * It used to read `scheduled = false; observer.disconnect(); try { pass() }
   * finally { observer.observe(…) }`, on the reasoning that "setting `for`, `id`
   * and `aria-label` is itself a mutation, and an observer that reacts to its own
   * writes never stops".
   *
   * That reasoning does not apply to THIS observer. It is registered with
   * `{ childList: true, subtree: true }` and nothing else, and `attributes`
   * defaults to false, so the only thing either pass does, which is set
   * attributes on elements that already exist, produces no mutation record at
   * all. Neither pass ever adds or removes a node. The disconnect was therefore
   * protecting against nothing, while costing something real: for the whole
   * duration of the pass (~1,200 controls on a register with a drawer open) the
   * observer was deaf. A drawer finishing its open, a grid painting rows a fetch
   * had just resolved, React committing a second render in the same frame, any
   * of those landing inside that window was never delivered, and with nothing
   * left holding a re-run either, those controls stayed unlabelled until some
   * later, unrelated mutation happened to schedule a pass. On a screen nobody is
   * touching, that is never.
   *
   * Staying connected means such a mutation IS recorded, and `scheduled` is
   * released in the finally, after the pass, so the record it queued schedules
   * the NEXT frame rather than being swallowed by the pass that already missed
   * it. If a future change ever makes a pass insert or remove a node, this is the
   * line that would have to change with it. */
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      try { pass(target); } finally { scheduled = false; }
    });
  });
  pass(target);
  observer.observe(target, { childList: true, subtree: true });
}

/* ============================================================================
 * A SUGGESTION LIST THAT A KEYBOARD CAN USE
 *
 * ---- The problem -------------------------------------------------------------
 * The typeaheads in this app draw their suggestions as a stack of
 * `<div onMouseDown>` inside a box with `overflow-y: auto`. Nothing in that box
 * can take focus and the box itself is not a tab stop, so a keyboard user can
 * type into the text box, watch the suggestions appear, and have no way at all
 * to choose one or even to scroll far enough to read them (WCAG 2.1.1 Keyboard,
 * Level A). Measured in the New venue booking dialog, that was the one place in
 * the product where a scrolling region had no keyboard route into it, and the
 * same markup is written out in several other files.
 *
 * ---- The rule ----------------------------------------------------------------
 * Down and Up move a highlight through the list, Enter takes the highlighted
 * suggestion, Escape dismisses it, and the highlighted option is scrolled into
 * view so the keyboard can reach the end of a list that is longer than its box.
 * The text box is a `combobox` that owns the list by id, each suggestion is an
 * `option` that says whether it is the current one, so a screen reader is told
 * how many there are and which one is highlighted. The mouse path is untouched.
 *
 * ---- Why one hook rather than the same twenty lines in each file --------------
 * Three files had already grown their own copy of this, and the files that had
 * not were exactly the ones still failing. One rule in one place is what stops
 * the next typeahead being written mouse-only.
 * ========================================================================== */

export function useSuggestionKeys<T>(opts: T[], show: boolean, pick: (o: T) => void, dismiss: () => void) {
  const [active, setActive] = useState(-1);
  const listId = useId();
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!show || !opts.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % opts.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? opts.length - 1 : i - 1)); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(opts[active]); setActive(-1); }
    else if (e.key === 'Escape') { e.preventDefault(); dismiss(); setActive(-1); }
  };
  /** Spread onto the text box. */
  const inputProps = {
    role: 'combobox' as const,
    'aria-expanded': show && opts.length > 0,
    'aria-controls': listId,
    'aria-autocomplete': 'list' as const,
    'aria-activedescendant': active >= 0 ? `${listId}-${active}` : undefined,
    onKeyDown,
  };
  /** Spread onto the box the suggestions are drawn in. It needs a name of its
   *  own as well, because what the list is holding differs from one screen to
   *  the next: pass `aria-label` at the call site. */
  const listProps = { id: listId, role: 'listbox' as const };
  /** Spread onto each suggestion. The ref keeps the highlighted one on screen,
   *  which is what makes a list longer than its box reachable at all without a
   *  pointer. */
  const optionProps = (i: number) => ({
    id: `${listId}-${i}`,
    role: 'option' as const,
    'aria-selected': i === active,
    onMouseEnter: () => setActive(i),
    ref: (el: HTMLElement | null) => { if (el && i === active) el.scrollIntoView({ block: 'nearest' }); },
  });
  return { active, setActive, listId, inputProps, listProps, optionProps };
}
