import { ReactNode, isValidElement, useEffect, useMemo, useRef, useState } from 'react';
import { ExportMenu } from './ExportMenu';
import { cssVars } from './ui';
import { RegisterHead, RegisterScroll, HeadCol, alignClass } from './GridChrome';
import { RowCog } from './RowCog';
import { api } from './api';
import { useConfirm } from './Dialog';
import './styles/screens/batch4.css';

export type GridCol = {
  key: string;
  label: string;
  align?: 'left' | 'right';
  render?: (row: any) => any;      // custom cell content (defaults to row[key])
  value?: (row: any) => any;       // value used for filtering/sorting (defaults to row[key])
  defaultHidden?: boolean;
  filter?: boolean;                // show a filter box for this column (default true)
  /** The control for this column's filter cell, supplied by the SCREEN instead
   *  of the grid's own text box — see `serverFiltered` below. Anything that fits
   *  a header cell: a text box, a <select>, a from/to date pair. Ignored unless
   *  the grid is `serverFiltered`, because on a client-filtered grid the row is
   *  the grid's own and a screen-supplied control would not be wired to it. */
  filterCell?: ReactNode;
  width?: number;
};
/** One predefined filter above a register: its label and which rows it keeps. */
export type QuickFilter = { key: string; label: string; test: (row: any) => boolean };
const humanise = (v: string) => { const t = v.replace(/[_-]+/g, ' ').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; };
/** The predefined filters a register gets without asking: one for each value of its Status column,
 *  when it has between two and eight of them. */
export function statusQuickFilters(columns: GridCol[], rows: any[]): QuickFilter[] | null {
  const sc = columns.find((c) => /^(status|state|stage)$/i.test(c.key) || /^status$/i.test(c.label || ''));
  if (!sc) return null;
  const labelOf = (row: any): string => {
    const raw = cellVal(sc, row);
    if (sc.render) { const t = cellText(sc.render(row)).trim(); if (t) return t; }
    return raw == null ? '' : humanise(String(raw));
  };
  const seen = new Map<string, number>();
  for (const r of rows) { const l = labelOf(r); if (l) seen.set(l, (seen.get(l) || 0) + 1); }
  if (seen.size < 2 || seen.size > 8) return null;
  return [...seen.keys()].sort((a, b) => a.localeCompare(b)).map((l) => ({ key: l, label: l, test: (row: any) => labelOf(row) === l }));
}
export type GridAction = { label: string; onClick: (row: any) => void; hide?: (row: any) => boolean; danger?: boolean };

/**
 * TICKING ROWS AND ACTING ON THEM: the grid's own capability, not a screen's.
 *
 * The EDRMS drop folder hand-rolled this: a `picked` record, a select-all in a
 * header cell, a per-row tick box, and a bulk bar squeezed into `toolbarExtra`.
 * It got the important things right and they are all kept below. A SECOND
 * hand-rolled copy on Manage Request Types would have been the third selection
 * behaviour in the product, and "the same thing works the same way everywhere"
 * is the rule this codebase is held to, so the behaviour lives here once and
 * both screens ask for it.
 *
 * The screen owns the ids, because the screen is what acts on them and what has
 * to clear them afterwards. The grid owns everything that can go wrong: which
 * rows a select-all covers, what each tick box is called, and the rule below
 * about a tick whose row has scrolled out of the filter.
 */
export type GridSelection = {
  /** The ids currently ticked, newest state from the screen. */
  selected: string[];
  onChange: (ids: string[]) => void;
  /** A row's identity. Defaults to `row.id`, which every register already has. */
  idOf?: (row: any) => string;
  /** Names this row in its tick box's accessible name, e.g. "Pothole". A tick
   *  box announced as "unlabelled check box, check box, check box" is no use to
   *  anybody, and on a register every one of them looks identical. */
  rowLabel: (row: any) => string;
  /** WHY this row cannot be ticked, as a full sentence, or null when it can be.
   *  The sentence becomes the disabled tick box's accessible name, so the
   *  refusal is readable where the control is rather than after a click. */
  disabled?: (row: any) => string | null;
  /** What one row is called, and what several are called. Used in the select-all
   *  name and in the running count. */
  noun: string;
  nounPlural: string;
  /** The screen's bulk controls, drawn in the action bar beside the count. */
  bar?: (selected: string[]) => ReactNode;
};

/* Build 51 (Changes v14): the rows on a page are the officer's choice, kept per register. */
const PAGE_SIZES = [10, 25, 50, 100, 250];
const DEFAULT_PAGE_SIZE = 25;
const cellVal = (c: GridCol, row: any) => (c.value ? c.value(row) : row[c.key]);

/* ---- A CELL THAT HOLDS ITS OWN CONTROL IS NEVER WRAPPED IN THE ROW-OPEN BUTTON
 *
 * The row-open button (see the long note further down) is drawn around the FIRST
 * visible column's content. Records Mapping renders its bulk-select tick box as
 * that first column, and the result was measured in a browser: 25 rows of
 *
 *     <button class="lg-rowopen" aria-label="Open Abandoned Vehicles, 1, Not mapped">
 *       <input type="checkbox" aria-label="Select Abandoned Vehicles for bulk mapping">
 *     </button>
 *
 * A control inside a control. axe reported `nested-interactive` on 25 nodes and
 * `target-size` on 50. The 18x18 tick box sits inside the 32x24 button, so
 * neither can meet the spacing exception (WCAG 4.1.2 Name, Role, Value, Level A,
 * and 2.5.8 Target Size (Minimum), AA). Both controls could still be reached and
 * used; what was broken was the RELATIONSHIP assistive technology is given.
 *
 * Records Mapping now asks the grid for `selection` like every other register,
 * which puts the tick box in its own leading cell, and that alone closes the
 * measured defect. This is the guard that stops the same shape coming back on a
 * register nobody has audited yet: the row-open button goes around the first
 * visible cell that does NOT hold a control of its own, and if every cell does,
 * no row-open button is drawn at all rather than one wrapping a control.
 *
 * It reads the ReactNode a column's `render` produced, so it sees the intrinsic
 * elements a cell is built from. A cell whose control is hidden inside a custom
 * component is opaque to it, which is why the whole set of registers is swept in
 * a browser rather than trusted to this function. */

const CONTROL_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea']);
function holdsControl(node: ReactNode): boolean {
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return false;
  if (Array.isArray(node)) return node.some(holdsControl);
  if (!isValidElement(node)) return false;
  const type: any = (node as any).type;
  const props: any = (node as any).props || {};
  if (typeof type === 'string' && CONTROL_TAGS.has(type)) return true;
  if (props.role === 'button' || props.role === 'link' || props.role === 'checkbox') return true;
  if (typeof props.tabIndex === 'number' && props.tabIndex >= 0) return true;
  return holdsControl(props.children);
}

/**
 * Shared register/list grid for in-memory data — the same chrome as the
 * metadata EntityGrid (filter header, ▦ Columns button, per-row cog menu,
 * pager) so every list screen across the system looks and behaves the same.
 *
 * ONE SEARCH AFFORDANCE PER SCREEN
 * ---------------------------------------------------------------------------
 * The column-filter row below the headers IS this product's search. It is on
 * every register, so it is the one searching behaviour staff have to learn, and
 * because it is per-column it says exactly what it is searching. A screen must
 * therefore NOT put a second free-text "search this list" box above the grid:
 * two boxes stacked on top of each other are two things to learn, two places to
 * look, and they disagree about what is being searched — which is precisely the
 * defect this rule was written to close on Community Engagement's Participants
 * and Event Search screens.
 *
 * A screen may still carry a toolbar of SCOPE controls — a checkbox, a select —
 * where those change what is FETCHED and the client-side filter row genuinely
 * cannot do the job. That is a different thing from a search box, and it is what
 * Permits, Contributions, Fees, Appointments and Property already do.
 *
 * A register too large to load and filter in the browser searches in the
 * DATABASE — and the answer to that is NOT a second box above the grid, and no
 * longer "switch the filter row off" either. It is `serverFiltered`: the screen
 * supplies the control for each filter cell (`GridCol.filterCell`) and wires it
 * to its own query, so the row staff already know how to use IS the server
 * search. Same band, same place to type, and it tells the truth about the whole
 * dataset rather than about the page that happened to come back. Event Search is
 * the screen this exists for; RatesScreen does the same thing by hand.
 */
/* =============================================================================
 * THE EMPTY STATE IS THE SCREEN.
 *
 * On a council's first day almost every register in this product is empty, so
 * for the first weeks the empty state IS the screen - it is what the product
 * says about itself at the exact moment it is being judged. Most of them said
 * "No data." or "No debtors.", which tells a reader something they can already
 * see and nothing they need.
 *
 * Two lines, and both have a job:
 *
 *   WHAT a row in this list actually is, in the council's own words rather
 *   than the table's. "Debtor" is a column heading; "somebody who owes the
 *   council money on an invoice" is an answer.
 *
 *   HOW the first one gets here. This is the half that was always missing and
 *   the half somebody is standing on the screen wanting. It names the screen
 *   or the event that creates a row - including when that is another module,
 *   which is precisely the case nobody can guess.
 *
 * Deliberately NOT a picture, a big heading or a call-to-action button. The
 * create button, where there is one, is already in the toolbar directly above
 * this text; a second one inside the table would be two buttons doing one
 * thing, and the one in the toolbar is the one that stays there once there are
 * rows.
 *
 * ---- WHY `how` IS A ReactNode AND NOT A string -------------------------------
 * The second half of the sentence NAMES A DESTINATION on nine of the seventy-four
 * empty states in the product: "Report one under People & Payroll, WHS Report",
 * "Add them under Master Venues & Fields", "load them in bulk under
 * Administration, Set Up Your Council". Every one of those is telling an officer
 * to navigate somewhere from memory while they are standing on a screen that
 * could simply take them there — and the reason none of them did is not that
 * nobody thought of it. It is that `how` was typed `string`, so a control inside
 * an empty state was STRUCTURALLY IMPOSSIBLE. The type was the decision.
 *
 * `ReactNode` is backward compatible in the strictest sense — a string IS a
 * ReactNode — so the other sixty-five call sites are untouched and the sentence
 * stays the sentence. The destination's own name becomes the control, using
 * `EmptyStateLink` below; the explanation is not replaced by a button, it grows
 * one, because the explaining is the half of this that already works.
 * ===========================================================================*/
export function emptyState(what: string, how: ReactNode) {
  return (
    <div className="lg-text-left lg-data-grid__box">
      <div className="lg-fs-base lg-fw-700 lg-text-ink lg-mb-1">{what}</div>
      <div className="lg-fs-md lg-text-muted lg-data-grid__text">{how}</div>
    </div>
  );
}

/**
 * The destination named in an empty state, as a control that goes there.
 *
 * Used INLINE, in place of the words that already named the screen, so the
 * sentence reads exactly as it did:
 *
 *   emptyState('No venues yet.', <>A venue is a hall, field or facility the
 *     council hires out. Add them under <EmptyStateLink onGo={…}>Master Venues
 *     &amp; Fields</EmptyStateLink>, with their hours and their fees, …</>)
 *
 * Three things it is careful about, all of them things a raw <a href> gets
 * wrong here:
 *
 *   • IT IS A BUTTON. This app is a single page with no router; an anchor with
 *     an href would reload the whole application and lose the officer's place.
 *     The one navigation mechanism is the one the breadcrumb already uses —
 *     ScreenNav.openModule for another module, the screen's own tab setter
 *     within one — and `onGo` is whichever of those the caller has.
 *
 *   • IT SAYS WHERE IT GOES. The accessible name is "Open <destination>",
 *     because a screen-reader user listing the controls on the page hears the
 *     names out of the sentence that contained them. `aria-label` rather than
 *     visually-hidden text so the visible words are unchanged.
 *
 *   • NO PERMISSION, NO CONTROL. `onGo` of null renders the words as plain
 *     text. An empty state is read on a council's first day, by whoever happens
 *     to be on the screen, and offering a button that answers 403 is worse than
 *     offering nothing: the sentence at least remains true, and somebody with
 *     the permission can still act on it.
 */
export function EmptyStateLink({ onGo, children, label }: {
  /** What to do, or null when this officer cannot open the destination. */
  onGo: (() => void) | null;
  /** The destination's name, exactly as the sentence already wrote it. */
  children: ReactNode;
  /** Overrides the accessible name where the visible words are not a whole
   *  destination on their own (e.g. "All Applications" → "Open the All
   *  Applications register"). */
  label?: string;
}) {
  const name = label || (typeof children === 'string' ? `Open ${children}` : undefined);
  if (!onGo) return <>{children}</>;
  return (
    <button type="button" onClick={onGo} aria-label={name}
      className="lg-p-0 lg-m-0 lg-text-brand lg-fw-600 lg-pointer lg-data-grid__empty-state-link-button">{children}</button>
  );
}

/* The text a cell will actually show, taken out of the node tree.
 *
 * Concatenated with NO separator, deliberately: this is compared against the
 * cell's own `textContent` by the measurement sweep, and a tooltip that does
 * not contain the text it claims to be the whole of is not a tooltip anybody
 * should trust. Whitespace is collapsed because the browser collapses it. */
/**
 * A shortened cell always says what it hid. cellText() reads the text off the
 * React tree, which cannot see inside a component (a chip, a star rating, a
 * date with a "due" badge), so for those the tooltip came up short and the
 * cell clipped text with no way to read the rest. After every render, and
 * whenever the table is resized, any cell that is actually cut off is given
 * the text the person can see, read from the page itself.
 */
export function useCellTooltips(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const fill = () => {
      for (const td of Array.from(el.querySelectorAll<HTMLElement>('td.lg-cellreg'))) {
        if (td.scrollWidth <= td.clientWidth + 1) continue;
        const seen = (td.innerText || td.textContent || '').replace(/\s+/g, ' ').trim();
        if (seen && !(td.title || '').replace(/\s+/g, ' ').includes(seen)) td.title = seen;
      }
    };
    fill();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fill());
    ro.observe(el);
    return () => ro.disconnect();
  });
}

export function cellText(node: any): string {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n === null || n === undefined || typeof n === 'boolean') return;
    if (typeof n === 'string' || typeof n === 'number') { out.push(String(n)); return; }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.props && n.props.children !== undefined) walk(n.props.children);
  };
  walk(node);
  return out.join('').replace(/\s+/g, ' ').trim();
}

export function DataGrid({ gridId, columns, rows: rowsIn, actions, onRowClick, createLabel, onCreate, toolbarExtra, empty, error, onFilteredChange, serverFiltered = false, selection, quickFilters }: {
  gridId: string;
  columns: GridCol[];
  rows: any[];
  actions?: GridAction[];
  onRowClick?: (row: any) => void;
  createLabel?: string;
  onCreate?: () => void;
  toolbarExtra?: any;
  empty?: string | ReactNode;
  /** The load FAILED. A grid that cannot be told this renders a refused or
   *  broken load exactly like a genuinely empty register, which is how a 403 or
   *  a half-started server comes to read as "No appointments yet." Pass the
   *  server's message and it is announced instead of the empty row.
   *
   *  ==================== WHY THIS IS REQUIRED AND NOT OPTIONAL ===============
   *
   *  It was optional, and forty-eight of the hundred and four registers in this
   *  product therefore did not pass it. That is not negligence by forty-eight
   *  authors; it is what an optional property MEANS. Nobody passes a thing they
   *  are not asked for, and nothing looks wrong on screen when they do not: the
   *  register draws its carefully written empty state, which is a sentence an
   *  officer ACTS ON BY DOING NOTHING. "No purchase orders yet." "No property
   *  claims waiting." "No permits match this view." Every one of those was, on a
   *  refused or failed read, a falsehood the product stated with confidence.
   *
   *  Making it required moves the question from the author's memory to the
   *  compiler. A new register cannot be written without somebody answering "what
   *  does this say when the server refuses?", and the answer `null` has to be
   *  typed deliberately, beside a comment saying why this one cannot fail. That
   *  is the whole mechanism: not a rule anybody has to remember, but a thing
   *  that does not build.
   *
   *  Pass `null` ONLY where the rows are derived in the browser from data the
   *  screen already holds, so there is no read of their own that could fail. */
  error: string | null;
  /** Opt in to ticking rows and acting on the ticked ones. See GridSelection. */
  selection?: GridSelection;
  /** Notified with the rows currently matching the column filters + sort, so a
   *  parent can act on exactly what's on screen (e.g. a bulk action). */
  onFilteredChange?: (rows: any[]) => void;
  /** The filter row belongs to the SCREEN and runs on the server. Each column
   *  draws whatever `GridCol.filterCell` it supplies (nothing, for a column the
   *  query cannot constrain) and the grid does no client-side filtering of its
   *  own — so a cell never quietly filters the capped page that came back and
   *  reports "nothing matches" about records that do. */
  serverFiltered?: boolean;
  /** The predefined filters above the register (Changes for Claude version 8): "All (n)" and one
   *  button for each kind of record, as on Search Bookings. Left out, a register with a Status
   *  column gets one button for each status it holds. `false` for a screen that draws its own. */
  quickFilters?: QuickFilter[] | false;
}) {
  /* Build 53 (Changes v16): rows deleted from this grid leave it at once. */
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => (gone.size ? (rowsIn || []).filter((r: any) => !gone.has(String(r?.id ?? ''))) : rowsIn), [rowsIn, gone]);
  const recActs = useRecordActions(gridId);
  const confirm = useConfirm();
  const [recMsg, setRecMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  useCellTooltips(bodyRef);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [showCols, setShowCols] = useState(false);
  const [colsBtn, setColsBtn] = useState<{ top: number; left: number } | null>(null);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [pageSize, setPageSize] = useState<number>(() => { try { const n = Number(JSON.parse(localStorage.getItem(`grid:${gridId}`) || '{}').pageSize); return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE; } catch { return DEFAULT_PAGE_SIZE; } });
  const [pageInput, setPageInput] = useState<string>('');
  const [viewing, setViewing] = useState<any | null>(null);

  // column visibility + order (persisted per grid)
  const storeKey = `grid:${gridId}`;
  const defaultHidden = () => columns.filter((c) => c.defaultHidden).map((c) => c.key);
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(storeKey) || '{}');
      if (!s.hidden) return new Set(defaultHidden());
      // ---- A column ADDED since this user last saved their choices ----------
      // `hidden` is the complete list of what they switched OFF, so a column
      // that did not exist when they saved is absent from it and was therefore
      // shown — ignoring its `defaultHidden`. That is the wrong default twice
      // over: a returning user gets a column they never asked for, and on a
      // screen like Participants the new column was hidden by default for a
      // reason (a resident's real name is deliberately not on show).
      //
      // So remember WHICH columns the saved preference was expressed over.
      // Anything outside that set is new to this user and follows its own
      // default; everything they actually chose is left exactly as they left it.
      // Older saves have no `known` list, but `order` was always written with
      // every column key of the day, so it serves as one.
      const known: string[] = s.known || s.order || [];
      const h = new Set<string>(s.hidden);
      for (const c of columns) if (c.defaultHidden && !known.includes(c.key)) h.add(c.key);
      return h;
    } catch { return new Set(defaultHidden()); }
  });
  const [order, setOrder] = useState<string[]>(() => {
    try { const s = JSON.parse(localStorage.getItem(storeKey) || '{}'); const o = s.order as string[] | undefined; if (o && o.length) return [...o.filter((k) => columns.some((c) => c.key === k)), ...columns.filter((c) => !o.includes(c.key)).map((c) => c.key)]; }
    catch { /* ignore */ }
    return columns.map((c) => c.key);
  });
  // `columns` is rebuilt inline by almost every caller, so it has a fresh
  // identity on every render — depend on the KEYS, not the array, or this writes
  // to localStorage on every keystroke anywhere on the screen.
  const knownSig = columns.map((c) => c.key).join(' ');   // keys are identifiers, so a space is a safe separator
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify({ hidden: [...hidden], order, known: knownSig.split(' '), pageSize })); } catch { /* ignore */ } }, [hidden, order, storeKey, knownSig, pageSize]);

  const visibleCols = order.map((k) => columns.find((c) => c.key === k)).filter((c): c is GridCol => !!c && !hidden.has(c.key));

  // ---- Reset paging when the DATA changes, not when a new ARRAY appears ------
  // This used to be `useEffect(() => setPage(1), [rows, filters])`, and the
  // `rows` half of that was a paging-killer. Half the callers build the array
  // inline — `rows={all.filter(…)}` in Payment Transactions,
  // `rows={(rows ?? []).slice().sort(…)}` in the lookup registers — so a brand
  // new array object arrives on EVERY render. Clicking "Next ›" sets page state,
  // React re-renders, a fresh array lands, the effect fires and the page snapped
  // straight back to 1: Property Attributes (49 values) could never show rows
  // 26–49, and Payment Transactions was stuck on its first 25 for good.
  //
  // What actually matters is whether the ROWS changed, so compare the element
  // references instead of the array reference. `filter`/`slice`/`sort` all keep
  // the same row objects, so a rebuilt-but-identical list compares equal and
  // paging survives; a genuine reload (new objects from the API) or a different
  // subset (a tile filter switched) compares unequal and correctly returns you
  // to page 1. It is a reference walk, not a deep compare, so it stays cheap on
  // a long register.
  const prevRows = useRef<any[]>(rows);
  useEffect(() => {
    const a = prevRows.current;
    const unchanged = a.length === rows.length && a.every((r, i) => r === rows[i]);
    prevRows.current = rows;
    if (!unchanged) setPage(1);
  }, [rows]);
  useEffect(() => { setPage(1); }, [filters]);

  /* The predefined filters (Changes for Claude version 8). A screen's own, or one per status. */
  const [quickKey, setQuickKey] = useState('');
  const quick = useMemo<QuickFilter[] | null>(() => {
    if (quickFilters === false) return null;
    if (quickFilters && quickFilters.length) return quickFilters.filter((q) => q.key !== '');
    if (serverFiltered) return null;
    return statusQuickFilters(columns, rows);
  }, [quickFilters, serverFiltered, columns, rows]);
  useEffect(() => { if (quickKey && quick && !quick.some((q) => q.key === quickKey)) setQuickKey(''); }, [quick, quickKey]);
  useEffect(() => { setPage(1); }, [quickKey]);
  const filtered = useMemo(() => {
    // On a server-filtered grid `filters` is never written to, so this reduces
    // to a copy — the narrowing has already happened in the database.
    const qf = quick && quickKey ? quick.find((q) => q.key === quickKey) : null;
    let out = (qf ? rows.filter(qf.test) : rows).filter((row) => Object.entries(filters).every(([k, v]) => {
      if (!v) return true;
      const c = columns.find((x) => x.key === k); if (!c) return true;
      return String(cellVal(c, row) ?? '').toLowerCase().includes(v.toLowerCase());
    }));
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      if (c) out = [...out].sort((a, b) => {
        const av = cellVal(c, a), bv = cellVal(c, b);
        const an = Number(av), bn = Number(bv);
        const cmp = (!isNaN(an) && !isNaN(bn) && av !== '' && bv !== '') ? an - bn : String(av ?? '').localeCompare(String(bv ?? ''));
        return cmp * sort.dir;
      });
    }
    return out;
  }, [rows, filters, sort, columns, quick, quickKey]);
  // Notify the parent of the on-screen rows, but ONLY when the set actually
  // changes. `filtered` gets a fresh identity every render (its memo depends on
  // the inline `columns` array), so guarding by a content signature is what keeps
  // a parent that calls setState in onFilteredChange from looping forever.
  const filteredSig = useRef<string>('\u0000');
  useEffect(() => {
    if (!onFilteredChange) return;
    /* THE SIGNATURE IS CHEAP, BECAUSE THIS RUNS ON EVERY RENDER.
       It built a string by mapping every filtered row and joining with a pipe.
       On a register of forty thousand that is a forty-thousand element map and
       roughly a megabyte and a half of string, ON EVERY KEYSTROKE IN A FILTER
       BOX, purely to decide whether anything had changed.
       Length plus the first and last identifiers answers the same question for
       this purpose: `filtered` is derived deterministically from rows, filters
       and sort, so two different filtered sets of the same length with the same
       ends are not reachable from a keystroke. The ref still guards the loop the
       original comment is about. */
    const sig = filtered.length === 0
      ? '0'
      : `${filtered.length}|${filtered[0]?.id ?? ''}|${filtered[filtered.length - 1]?.id ?? ''}`;
    if (sig !== filteredSig.current) { filteredSig.current = sig; onFilteredChange(filtered); }
  }); // eslint-disable-line

  // ---- Selection ------------------------------------------------------------
  const rowId = selection?.idOf ?? ((row: any) => String(row?.id ?? ''));
  const selected = selection?.selected ?? [];
  const selSet = useMemo(() => new Set(selected), [selected]);

  /* A TICK CAN ONLY EVER BE ON A ROW THE FILTERS STILL SHOW.
   *
   * Selection deliberately survives PAGING: an officer who ticks four types on
   * page one, pages to page two and ticks two more has looked at all six and
   * chosen each of them, and making them act a page at a time would be the slow
   * screen Gloria asked us to fix. It deliberately does NOT survive a row
   * leaving the filter. Typing in a filter box is how a register goes from
   * forty rows to three, and a bulk action that then changed the forty while
   * the officer was looking at the three is the way this feature ruins
   * somebody's afternoon. So the moment a ticked row is no longer in the
   * filtered set its tick is dropped, the count above the grid falls, and
   * everything left in the selection is reachable by paging.
   *
   * Guarded on the count so this cannot loop: `filtered` is a fresh array on
   * every render, and calling the screen's onChange unconditionally would set
   * state on every render for ever.
   */
  useEffect(() => {
    if (!selection || !selected.length) return;
    /* Only when a tick could actually have been orphaned. This built a Set over
       every filtered row on EVERY RENDER, which on a large register with a
       selection active is an O(register) tax per keystroke. The set is only
       needed when something is ticked, which is already guarded above, and only
       has to be rebuilt when the filtered set could have changed - which is what
       the signature above already tracks. */
    const visible = new Set(filtered.map(rowId));
    const keep = selected.filter((id) => visible.has(id));
    if (keep.length !== selected.length) selection.onChange(keep);
  }, [filteredSig.current, selected.length]);  // eslint-disable-line react-hooks/exhaustive-deps

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  // If the list shrinks under you (a row deleted while you're on the last page)
  // you'd otherwise be left staring at an empty table with no way back.
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPageInput(String(page)); }, [page]);
  const goPage = (n: number) => setPage(Math.min(totalPages, Math.max(1, Math.round(n) || 1)));
  /* Build 51 (Changes v14): every row can be VIEWED, whatever the screen offers
     besides: the whole record as the register holds it, read-only. Editing and
     deleting stay the screen's own actions, offered only to those whose role
     allows them. */
  /* Build 53 (Changes v16): View, Edit and Delete wherever they make sense. A
     listed register (see the API's record-rules.ts) also offers Edit, which opens
     the record where it is changed, and Delete, each only to a role allowed to.
     A register whose screen already offers them keeps its own. */
  const openAct = actions?.find((a) => /^(open|edit|manage|details)\b/i.test(a.label));
  const hasEdit = !!actions?.some((a) => /^edit\b/i.test(a.label));
  const hasDelete = !!actions?.some((a) => /^(delete|remove)\b/i.test(a.label));
  const editAction: GridAction[] = recActs?.edit && !hasEdit && (openAct || onRowClick)
    ? [{ label: 'Edit', onClick: (row: any) => (openAct ? openAct.onClick(row) : onRowClick!(row)) }] : [];
  const deleteAction: GridAction[] = recActs?.delete && !hasDelete && !selection?.idOf ? [{
    label: 'Delete', danger: true, hide: (row: any) => !row?.id,
    onClick: async (row: any) => {
      const name = rowTitle(columns, row);
      const ok = await confirm.ask({ title: `Delete ${name ? `"${name}"` : 'this record'}?`, consequence: 'It is removed from this register. If other records still use it, it is switched off instead, or you are told what uses it. The audit trail keeps who deleted it and when.', confirmLabel: 'Delete', cancelLabel: 'Keep it', danger: true });
      if (ok === null) return;
      try {
        const r: any = await api.gridRecordDelete(gridId, String(row.id));
        setRecMsg({ text: r?.message || 'Deleted.' });
        if (r?.deleted) setGone((g) => new Set(g).add(String(row.id)));
      } catch (e: any) { setRecMsg({ text: e?.message || String(e), bad: true }); }
    },
  }] : [];
  const openIdx = openAct && actions ? actions.indexOf(openAct) + 1 : (actions || []).length;
  const allActions: GridAction[] = [
    ...(actions?.some((a) => /^(view|open)\b/i.test(a.label)) ? [] : [{ label: 'View', onClick: (row: any) => setViewing(row) }]),
    ...(actions || []).slice(0, openIdx),
    ...editAction,
    ...(actions || []).slice(openIdx),
    ...deleteAction,
  ];
  const colSpan = visibleCols.length + (selection ? 1 : 0) + 1;

  /* SELECT ALL MEANS THIS PAGE, and the tick box says so.
   *
   * Not "everything matching the filter": twenty-five rows are what an officer
   * can actually read before deciding, and a select-all that silently reached
   * across four pages would be the hidden-selection failure wearing a friendlier
   * hat. Rows the action cannot apply to are left out, exactly as the EDRMS
   * queue left out a document the records system already holds. */
  const pageSelectableIds = selection ? pageRows.filter((r) => !selection.disabled?.(r)).map(rowId) : [];
  const allPageSelected = pageSelectableIds.length > 0 && pageSelectableIds.every((id) => selSet.has(id));
  function toggleSelectPage(on: boolean) {
    if (!selection) return;
    const others = selected.filter((id) => !pageSelectableIds.includes(id));
    selection.onChange(on ? [...others, ...pageSelectableIds] : others);
  }
  function toggleRow(id: string, on: boolean) {
    if (!selection) return;
    selection.onChange(on ? [...selected.filter((x) => x !== id), id] : selected.filter((x) => x !== id));
  }

  function toggleSort(key: string) { setSort((s) => s?.key === key ? (s.dir === 1 ? { key, dir: -1 } : null) : { key, dir: 1 }); }

  /* WHAT A ROW IS CALLED, AND WHY IT IS NOT AN aria-label ANY MORE.
   *
   * A row is named from the first few visible cells as the officer reads them,
   * for example "Open 1037, Jean Gloria, 1 Amarina Ave", so the control has
   * something a voice-control user can say and a screen-reader user hears which
   * record they are about to open.
   *
   * That whole name used to be an `aria-label`, which REPLACES the button's own
   * text. On most registers the first cell holds one value and the two read the
   * same, so nothing showed. On a register whose first cell is a card it does
   * not: measured on Meetings & Agendas, the row read
   *
   *     "Ordinary Council Meeting — September 2026 MTG-00002 · Ordinary Council
   *      Meeting · Council Chambers, 135 Rusden Street"
   *
   * and was NAMED "Open MTG-00002 Ordinary Council Meeting — September 2026,
   * 2026-09-16, agenda_draft". The name added a date and a workflow state the
   * officer cannot see and dropped most of what they can, so somebody speaking
   * what is in front of them matched nothing. WCAG 2.5.3 Label in Name (A).
   *
   * So the cell's own content NAMES the button, exactly as it is rendered, and
   * the two things the content does not say are added as text that is present
   * for assistive technology and clipped on screen: the verb in front, and the
   * context from the OTHER cells behind. The name then CONTAINS the visible text
   * in the same order, which is what 2.5.3 asks, and on the ordinary registers
   * it is word for word the name they had before.
   *
   * The RAW cell value is used for the context rather than the rendered node,
   * because a cell may render a chip or a coloured span and the context has to
   * be text. */
  function rowContext(row: any, skip: number) {
    const parts: string[] = [];
    visibleCols.forEach((c, i) => {
      if (i === skip || parts.length >= 2) return;
      const v = cellVal(c, row);
      const s = v == null ? '' : String(v).trim();
      if (s) parts.push(s);
    });
    return parts.join(', ');
  }

  // What the shared header needs: the visible columns, plus the trailing
  // control column when the grid has a row-action cog. The header itself — how
  // many rows it has, which row closes the band, where the filter row pins — is
  // GridChrome's business, not this grid's.
  const headCols: HeadCol[] = [
    // The select-all sits in the LABEL row, not the filter row. The EDRMS copy
    // put it in a filter cell, which it could because that grid's filter cells
    // are the screen's own. Here it would mean a grid with no filters at all
    // growing an otherwise-empty second header row, and an empty band under the
    // column labels reads as a search that has stopped working.
    ...(selection ? [{
      key: '__select',
      width: 42,
      label: (
        <input type="checkbox" checked={allPageSelected} disabled={!pageSelectableIds.length}
          aria-label={!pageSelectableIds.length
            ? `There is no ${selection.noun} on this page that can be selected`
            : allPageSelected
              ? `Clear the ${pageSelectableIds.length} selected ${pageSelectableIds.length === 1 ? selection.noun : selection.nounPlural} on this page`
              : `Select all ${pageSelectableIds.length} ${pageSelectableIds.length === 1 ? selection.noun : selection.nounPlural} on this page`}
          onChange={(e) => toggleSelectPage(e.target.checked)} />
      ),
    } as HeadCol] : []),
    ...visibleCols.map((c): HeadCol => ({
      key: c.key,
      label: c.label,
      align: c.align,
      // `width` was declared on GridCol and read by nobody, so the ~30 callers
      // that set one had been sizing nothing at all. It belongs on the header
      // cell, which is what a table sizes a column from.
      width: c.width,
      onSort: () => toggleSort(c.key),
      sortDir: sort?.key === c.key ? (sort.dir === 1 ? 'asc' : 'desc') : null,
      filter: serverFiltered
        ? c.filterCell
        : c.filter !== false
          ? <input aria-label={`Filter by ${c.label}`} placeholder="Filter…" value={filters[c.key] ?? ''} onChange={(e) => setFilters((f) => ({ ...f, [c.key]: e.target.value }))} className="lg-filter-input lg-fs-md" />
          : undefined,
    })),
    { key: '__actions', width: 62, srLabel: 'Row actions', stickyRight: true } as HeadCol,
  ];
  // The filter row is drawn when there is at least one control to put in it —
  // rather than because a screen remembered to ask for it. An all-empty second
  // row reads as a search that has stopped working (it can happen on a
  // server-filtered grid if every column the query CAN constrain is hidden), so
  // in that case the band closes on the label row instead.
  const anyFilterCell = headCols.some((h) => h.filter != null);
  const exportCols = columns.filter((c) => !c.key.startsWith('__') && String(c.label || '').trim() !== '');
  const exportCell = (c: GridCol, row: any) => {
    const v = c.value ? c.value(row) : c.render ? cellText(c.render(row)) : row[c.key];
    return v == null ? null : typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? cellText(v) : String(v);
  };
  function moveCol(key: string, dir: -1 | 1) { setOrder((o) => { const i = o.indexOf(key); const j = i + dir; if (j < 0 || j >= o.length) return o; const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n; }); }

  return (
    <div>
      {recMsg && <div role={recMsg.bad ? 'alert' : 'status'} className={recMsg.bad ? 'lg-err lg-mb-2' : 'lg-ok lg-mb-2'}>{recMsg.text} <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setRecMsg(null)}>Dismiss</button></div>}
      {quick && quick.length > 0 && (
        <div data-noprint="" role="group" aria-label="Predefined filters" className="lg-flex lg-wrap lg-gap-2 lg-mb-3 lg-quick-filters">
          <button type="button" className={quickKey === '' ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={quickKey === ''} onClick={() => setQuickKey('')}>All ({rows.length})</button>
          {quick.map((q) => (
            <button key={q.key} type="button" className={quickKey === q.key ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={quickKey === q.key} onClick={() => setQuickKey(q.key)}>{q.label} ({rows.filter(q.test).length})</button>
          ))}
        </div>
      )}
      <div data-noprint="" className="lg-flex lg-justify-between lg-items-center lg-gap-2 lg-mb-3">
        <div className="lg-flex lg-gap-2 lg-items-center">{onCreate && <button className="lg-btn" onClick={onCreate}>+ {createLabel || 'Create'}</button>}{toolbarExtra}</div>
        <span className="lg-flex lg-items-center lg-gap-3 lg-wrap">
        {/* EXCEL, PDF OR CSV (11 November): exactly what is on screen, the
            columns shown and the rows as filtered, in that order. */}
        <ExportMenu get={() => ({
          title: (typeof document !== 'undefined' ? (document.title || '').split(',')[0].trim() : '') || gridId,
          columns: visibleCols.map((c) => c.label),
          rows: filtered.map((row: any) => visibleCols.map((c) => exportCell(c, row))),
          /* Changes for Claude version 8: Excel and CSV carry EVERY column the register has, the ones
             put away with Columns as well, so an export never leaves a field behind. Word and PDF
             print what is on screen. */
          allColumns: exportCols.map((c) => c.label),
          allRows: filtered.map((row: any) => exportCols.map((c) => exportCell(c, row))),
          filters: Object.entries(filters).filter(([, v]) => String(v || '').trim()).map(([k, v]) => `${columns.find((c) => c.key === k)?.label || k} contains "${String(v).trim()}"`),
          /* Build 34 (item 27): every row of the register, with nothing filtered. */
          fullRegister: !serverFiltered && rows.length > 0 && filtered.length === rows.length && !Object.values(filters).some((v) => String(v || '').trim()),
        })} />
        <button className="lg-btn--ghost lg-inline-flex lg-items-center lg-gap-2" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setColsBtn({ top: r.bottom + 4, left: Math.max(8, r.right - 240) }); setShowCols((v) => !v); }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>Columns</button>
        </span>
      </div>
      {/* ---- The bulk action bar ------------------------------------------
          Drawn WHENEVER the grid is selectable, including when nothing is
          ticked. A live region that is added to the page at the same moment as
          its first message is commonly not announced at all, so the region has
          to already be there and saying "nothing is selected" before the first
          tick changes it. It also means the bar does not appear and disappear
          under the officer's pointer, moving the grid up and down the page. */}
      {selection && (
        <div role="group" aria-label={`Bulk actions for the selected ${selection.nounPlural}`}
          className="lg-flex lg-wrap lg-gap-3 lg-items-center lg-mb-3 lg-data-grid__card">
          <span role="status" aria-live="polite" className="lg-fs-md lg-text-muted">
            {selected.length
              ? `${selected.length} of ${filtered.length} ${selected.length === 1 ? selection.noun : selection.nounPlural} selected.`
              : `No ${selection.nounPlural} are selected.`}
          </span>
          {selection.bar?.(selected)}
          {/* LEFT DEAD DELIBERATELY: what this is waiting for is a TICK in the register
              below, not a field. There is nothing to type and nowhere to put a cursor, and
              the row of tick boxes it acts on is the whole grid in front of the officer. */}
          <button type="button" className="lg-btn--ghost lg-ml-auto" title="Select at least one row." disabled={!selected.length} onClick={() => selection.onChange([])}>Clear the selection</button>
        </div>
      )}
      {/* Bounded scroll region so a long list scrolls here with its column
          headers pinned (position:sticky) — the header row never scrolls away.
          The scroll box, the table and the <thead> all come from GridChrome, so
          this grid, EntityGrid and the two metadata registers draw byte-identical
          chrome and a change to it is one change. */}
      <RegisterScroll>
          <RegisterHead filters={anyFilterCell} cols={headCols} />
          <tbody ref={bodyRef}>
            {/* OPENING A ROW IS A BUTTON IN THE ROW, NOT THE ROW ITSELF.
                ------------------------------------------------------------
                The row used to carry `tabIndex={0}` and an Enter handler. It
                worked, and nothing said so: measured in the accessibility tree
                on Service Requests Search, 375 elements came back as role `row`
                with an EMPTY computed name and `focusable: true`. Tab landed on
                something announced as "row", with no name and no indication it
                could be activated at all, and a voice-control user had nothing
                to say to reach it.

                `role="button"` on the <tr> is the other way out, and this file
                already refused it, rightly: the row stops being a row, and its
                cells lose the parent their implicit cell roles need, so the
                "row 4 of 25, column Customer" context that makes a register
                navigable goes with it. That decision stands.

                So the row keeps `role="row"` and the ACTIVATION moves onto a
                real button in the first cell, named from the cells the officer
                reads, such as "Open 1037, Jean Gloria, 1 Amarina Ave". It is a
                button, so it announces as one, it is in the tab order on its own terms,
                Enter and Space work for free, and its name is something that can
                be spoken. The whole row still opens on a mouse click, which is
                the convenience it always was. */}
            {pageRows.map((row, i) => (
              /* Build 61: a ticked row is shaded as well as ticked (design61.css); the row's
                 action menu and its own controls are exactly as they were. */
              <tr key={row.id ?? i} className={`${onRowClick ? 'lg-row lg-rowclick lg-pointer' : 'lg-row'}${selection && selSet.has(rowId(row)) ? ' lg-row--selected' : ''}`}
                onClick={onRowClick ? () => onRowClick(row) : undefined}>
                {selection && (() => {
                  const id = rowId(row);
                  const why = selection.disabled?.(row) ?? null;
                  return (
                    /* The click never reaches the row. On a register whose rows
                       open a drawer, ticking a box would otherwise open the very
                       record the officer was trying to pick out of a list. */
                    <td className="lg-td lg-data-grid__w42" onClick={(e) => e.stopPropagation()}>
                      {why
                        /* Not selectable, and the tick box SAYS WHY rather than
                           letting the server refuse a click that should never
                           have been offered. */
                        ? <input type="checkbox" disabled checked={false} readOnly aria-label={why} />
                        : <input type="checkbox" checked={selSet.has(id)}
                            aria-label={`Select ${selection.rowLabel(row)}`}
                            onChange={(e) => toggleRow(id, e.target.checked)} />}
                    </td>
                  );
                })()}
                {(() => {
                  const contents = visibleCols.map((c) => (c.render ? c.render(row) : (row[c.key] ?? '')));
                  // The first cell that is safe to make a button of. See holdsControl.
                  const openIdx = onRowClick ? contents.findIndex((x) => !holdsControl(x)) : -1;
                  return visibleCols.map((c, ci) => {
                  const content = contents[ci];
                  /* ---- THE WHOLE VALUE IS IN THE TOOLTIP -------------------
                     which is what makes a one-line cell a SHORTENING rather
                     than a hole. The first version only did it for a cell
                     whose content was a bare string, and the measurement sweep
                     found the consequence: on four screens, cells rendering
                     anything else — a fragment, a span, a two-line block — were
                     cut off with no ellipsis, no tooltip and no way to read the
                     rest. Eighteen of them.

                     So the text is taken from the node tree instead, and it is
                     taken EXACTLY as the browser will concatenate it, because
                     the tooltip has to contain the cell's own text for the
                     shortening to be honest (and for the sweep to be able to
                     tell the two apart). The open-row cell also carries the
                     two spoken-only pieces the button puts inside itself, so
                     its tooltip is built the same way its text is. */
                  const openCtx = onRowClick && ci === openIdx ? rowContext(row, ci) : null;
                  const body = cellText(content);
                  const tip = onRowClick && ci === openIdx
                    ? `Open ${body}${openCtx ? `, ${openCtx}` : ''}`
                    : body;
                  return (
                    <td key={c.key} className={`lg-cellreg lg-td--reg${alignClass(c.align)}${c.align === 'right' ? ' lg-tabular' : ''}`} title={tip.length > 24 ? tip : undefined}>
                      {onRowClick && ci === openIdx
                        ? <button type="button" className={`lg-rowopen lg-block lg-data-grid__button lg-rowopen--${c.align === 'right' ? 'right' : 'left'}`}
                            onClick={(e) => { e.stopPropagation(); onRowClick(row); }}>
                            <span className="lg-p-0 lg-nowrap lg-data-grid__layer">Open </span>{content}{openCtx ? <span className="lg-p-0 lg-nowrap lg-data-grid__layer">{`, ${openCtx}`}</span> : null}
                          </button>
                        : content}
                    </td>
                  );
                  });
                })()}
                {allActions.length ? (
                  <td className="lg-td lg-text-right lg-data-grid__cell lg-sticky-right" onClick={(e) => e.stopPropagation()}>
                    {/* The shared ⋯ menu, not a fourth copy of one. RowCog owns the
                        whole WAI-ARIA menu keyboard contract: arrows wrap, Home /
                        End jump to the ends, Tab dismisses, Escape closes AND puts
                        focus back on the ⋯ button so the row is not lost. This grid
                        used to hand-roll a menu that handled Escape and nothing
                        else, and dropped focus to <body> on the way out. */}
                    <RowCog actions={allActions.filter((a) => !a.hide?.(row)).map((a) => ({
                      label: a.label, danger: a.danger, onClick: () => a.onClick(row),
                    }))} />
                  </td>
                ) : null}
              </tr>
            ))}
            {/* Without a filter row there are no filters to blame, so the default
                message must not tell staff to widen ones that aren't on screen. */}
            {!filtered.length && (error
              ? <tr><td colSpan={colSpan || 1} role="alert" className="lg-empty lg-p-5 lg-text-danger" >{error}</td></tr>
              /* A node, not only a string, so a screen can say what the list
                 holds AND how the first row gets there. See emptyState below
                 for why that is worth widening the prop for. A plain string
                 still renders exactly as it always did. */
              : <tr><td colSpan={colSpan || 1} className={typeof empty === 'string' || empty == null ? 'lg-empty lg-p-5' : 'lg-p-0'}>
                  {empty || (anyFilterCell ? 'Nothing matches your filters.' : 'Nothing to show.')}
                </td></tr>)}
          </tbody>
      </RegisterScroll>

      {showCols && colsBtn && (
        <>
          <div className="lg-data-grid__layer-2" onClick={() => setShowCols(false)} />
          <div role="group" aria-label="Choose columns"
            onKeyDown={(e) => { if (e.key === 'Escape') setShowCols(false); }}
            className="lg-data-grid__layer-3 lg-at" style={cssVars({ '--lg-at-top': `${colsBtn.top}px`, '--lg-at-left': `${colsBtn.left}px` })}>
            <div className="lg-fs-xs lg-uppercase lg-text-muted lg-fw-700 lg-data-grid__text-2">Columns</div>
            {/* The checkbox is wrapped BY its label so the column name is the
                control's accessible name (and its click target) without needing
                a generated id — the tick box alone announced as "unlabelled". */}
            {order.map((k) => { const c = columns.find((x) => x.key === k); if (!c) return null; return (
              <div key={k} className="lg-flex lg-items-center lg-gap-2 lg-data-grid__box-2">
                <label className="lg-flex-1 lg-fs-md lg-flex lg-items-center lg-gap-2 lg-pointer">
                  <input type="checkbox" checked={!hidden.has(k)} onChange={(e) => setHidden((h) => { const n = new Set(h); if (e.target.checked) n.delete(k); else n.add(k); return n; })} />
                  <span className="lg-flex-1">{c.label}</span>
                </label>
                <button className="lg-btn--sm lg-data-grid__button-2" aria-label={`Move ${c.label} earlier`} title={`Move ${c.label} earlier`} onClick={() => moveCol(k, -1)}>↑</button>
                <button className="lg-btn--sm lg-data-grid__button-2" aria-label={`Move ${c.label} later`} title={`Move ${c.label} later`} onClick={() => moveCol(k, 1)}>↓</button>
              </div>
            ); })}
          </div>
        </>
      )}

      {/* THE PAGER (build 51, Changes v14): pinned to the bottom of the screen,
          with the first, previous, next and last pages, a page number to go
          straight to, and how many rows a page holds. */}
      <nav data-noprint="" aria-label="Pages of this register" className="lg-gridpager">
        <label className="lg-gridpager__size">Rows per page
          <select aria-label="Rows per page" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span className="lg-gridpager__count">{filtered.length.toLocaleString('en-AU')} record{filtered.length === 1 ? '' : 's'}</span>
        <span className="lg-gridpager__nav">
          <button className="lg-page-btn" disabled={page <= 1} onClick={() => goPage(1)} aria-label="First page" title="First page">« First</button>
          <button className="lg-page-btn" disabled={page <= 1} onClick={() => goPage(page - 1)} aria-label="Prev, previous page" title="Previous page">‹ Prev</button>
          <span className="lg-gridpager__page">Page
            <input aria-label={`Page number, 1 to ${totalPages}`} inputMode="numeric" value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter') goPage(Number(pageInput)); }}
              onBlur={() => goPage(Number(pageInput))} />
            of {totalPages}</span>
          <button className="lg-page-btn" disabled={page >= totalPages} onClick={() => goPage(page + 1)} aria-label="Next page" title="Next page">Next ›</button>
          <button className="lg-page-btn" disabled={page >= totalPages} onClick={() => goPage(totalPages)} aria-label="Last page" title="Last page">Last »</button>
        </span>
      </nav>
      {viewing && <RecordView columns={columns} row={viewing} onClose={() => setViewing(null)} />}
      {confirm.node}
    </div>
  );
}

/* ---- VIEW A RECORD (build 51, Changes v14) -------------------------------
   Every column the register has, the ones put away with Columns included, as
   the register shows them. Read-only: nothing here changes the record. */
function RecordView({ columns, row, onClose }: { columns: GridCol[]; row: any; onClose: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('keydown', k); try { prev?.focus(); } catch { /* gone */ } };
  }, [onClose]);
  const shown = columns.filter((c) => !c.key.startsWith('__') && String(c.label || '').trim() !== '');
  return (
    <div className="lg-recview__scrim" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="The record" tabIndex={-1} className="lg-recview" onClick={(e) => e.stopPropagation()}>
        <div className="lg-recview__head"><h2 className="lg-recview__title">{cellText(shown[0] ? (shown[0].render ? shown[0].render(row) : row[shown[0].key]) : 'Record') || 'Record'}</h2>
          <button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button></div>
        <dl className="lg-recview__list">
          {shown.map((c) => {
            const v = c.render ? c.render(row) : row[c.key];
            const t = cellText(v);
            return <div key={c.key} className="lg-recview__item"><dt>{c.label}</dt><dd>{t === '' ? <span className="lg-text-muted">Not recorded</span> : (isValidElement(v) ? v : t)}</dd></div>;
          })}
        </dl>
      </div>
    </div>
  );
}

/* Build 53: which listed registers this officer may edit and delete in, asked
   once and kept for a minute, so a hundred grids do not ask a hundred times. */
let recActsCache: { at: number; p: Promise<Record<string, { edit: boolean; delete: boolean }>> } | null = null;
function useRecordActions(gridId: string): { edit: boolean; delete: boolean } | null {
  const [v, setV] = useState<{ edit: boolean; delete: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    if (!recActsCache || Date.now() - recActsCache.at > 60_000) recActsCache = { at: Date.now(), p: api.gridRecordActions().then((list) => Object.fromEntries((list || []).map((x) => [x.grid, { edit: x.edit, delete: x.delete }]))).catch(() => ({})) };
    recActsCache.p.then((m) => { if (live) setV(m[gridId] || null); });
    return () => { live = false; };
  }, [gridId]);
  return v;
}
/** A few words that name a row, for "Delete …?": its first text column. */
function rowTitle(columns: GridCol[], row: any): string {
  for (const c of columns) {
    if (c.key.startsWith('__')) continue;
    const v = row?.[c.key];
    if (typeof v === 'string' && v.trim() && v.length < 80) return v.trim();
  }
  return '';
}
