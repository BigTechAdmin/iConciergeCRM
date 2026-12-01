import { ReactNode, useEffect, useRef } from 'react';
import { cssVars } from './ui';
import './styles/screens/batch4.css';

/* ===========================================================================
 * THE REGISTER HEADER — drawn in exactly one place.
 *
 * ---- Why this file exists --------------------------------------------------
 * The product had four separate pieces of code drawing the same thing. DataGrid
 * drew a header + filter row; EntityGrid drew a near-identical copy for its
 * server-paged data; PropertyScreen and RatesScreen hand-rolled a third and a
 * fourth. They agreed on nothing in particular: two of them pinned the filter
 * row at a literal `top: 31`, one relied on a `top: 30px` CSS rule, one pinned
 * nothing at all; the filter cells were `#fbfbfc` in two of them and `#fff` in
 * another; and a fix applied to one of them was a fix applied to one of them.
 *
 * A shared TOKEN is not enough to stop that, because the mistake is not in the
 * colours — it is in the STRUCTURE: how many rows the header has, which row
 * closes it, and how far down the second row is pinned. So the structure is the
 * component. A screen supplies its columns and the control that goes in each
 * filter cell; it does not get to decide what the header looks like, and a
 * fifth family cannot appear by someone writing another <thead>.
 *
 * ---- The sticky offset, and why it is measured -----------------------------
 * Both header rows are `position: sticky` so they survive a long register being
 * scrolled. The label row pins at 0; the filter row has to pin at exactly the
 * height of the label row above it. That height was written down as `31` — and
 * it was wrong, because sortable column labels are real <button>s carrying
 * `.lg-sortbtn { min-height: 24px }` for WCAG 2.5.8, which makes the label row
 * 43px. So on every sortable register, the moment you scrolled, the filter row
 * rode 12px UP over the column labels: it clipped their descenders and covered
 * the rule between them, and the register looked broken exactly when someone
 * was using it hardest.
 *
 * A different literal would have been wrong too. The row's height depends on
 * the font, on browser zoom, on whether the columns are sortable, and on a label
 * long enough to wrap. So it is MEASURED: a ResizeObserver on the label <tr>
 * writes its real height into `--lg-head-h` on the <thead>, and the filter cells
 * pin at `var(--lg-head-h)`. Custom properties inherit, so the cells read it
 * from their own header without anything having to thread a ref through the
 * table. It re-measures on zoom, on a font change and on a re-layout, and there
 * is no pixel constant left to go stale.
 * ========================================================================= */

/* The filter row pins under the label row: lg-grid-filter-th in components.css
   uses var(--lg-head-h, 43px). 43px is the fallback for the first paint and for
   a browser with no ResizeObserver: the height of a sortable label row at the
   default font. The measured height replaces it on the first layout. */
/** The alignment class for a column ('left' is the cell's own default). */
export const alignClass = (a?: string) => (a === 'right' ? ' lg-text-right' : a === 'center' ? ' lg-text-center' : ' lg-text-left');

export type HeadCol = {
  // React key + the column's identity.
  key: string;
  // What the label row shows. Omit for a control column (the cog).
  label?: ReactNode;
  // Announced name for a column whose label is deliberately blank.
  srLabel?: string;
  align?: 'left' | 'right' | 'center';
  width?: number;
  // Sorting: omit `onSort` for a column that cannot be sorted. `sortDir` is the
  // direction it is CURRENTLY sorted, or null/undefined for neither.
  onSort?: () => void;
  sortDir?: 'asc' | 'desc' | null;
  // The control drawn in this column's filter cell — an <input>, a <select>, or
  // nothing at all for a column that cannot be filtered.
  filter?: ReactNode;
  /* ---- PINNED TO THE RIGHT EDGE -----------------------------------------
     For the row-actions column, and only for it. A register with a dozen
     columns scrolls sideways, and the ⋯ menu is the only way to reach Edit,
     Open and Delete: a register whose actions scroll off the right is a
     register where half the officer's work is behind a horizontal scrollbar
     they did not know was there. Pinned, it is always under the pointer. */
  stickyRight?: boolean;
};

/**
 * The register header: the column-label row, and the filter row beneath it.
 *
 * `filters={false}` — a header with no filter row at all — drops the second row
 * and moves the closing rule up onto the label row, so the band still closes on
 * exactly one rule. The degenerate case is handled here, once, rather than being
 * a decision each screen makes and half of them get wrong.
 *
 * It is not a product decision about whether a register may be filtered. It used
 * to be used that way — Event Search passed it to say "my search is the
 * server's" — and that reading is gone: a register that searches in the database
 * now puts its OWN controls in these cells (DataGrid's `serverFiltered`), so the
 * row staff know is the search either way. What is left is the honest structural
 * case: there is nothing to draw in the second row, so there is no second row.
 * DataGrid decides that by looking at its cells, not by being told.
 */
export function RegisterHead({ cols, filters = true }: { cols: HeadCol[]; filters?: boolean }) {
  const labelRow = useRef<HTMLTableRowElement>(null);

  // Measure the label row and publish its height to the filter cells. Written
  // onto the <thead> (the cells' own ancestor) so a custom property is all that
  // travels, and re-run by the observer on zoom / font / layout changes.
  useEffect(() => {
    const row = labelRow.current;
    const host = row?.parentElement as HTMLElement | null;
    if (!row || !host) return;
    const apply = () => host.style.setProperty('--lg-head-h', `${row.getBoundingClientRect().height}px`);
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(apply);
    ro.observe(row);
    return () => ro.disconnect();
  }, []);

  return (
    <thead>
      <tr ref={labelRow}>
        {cols.map((c) => (
          <th key={c.key}
            aria-sort={c.onSort ? (c.sortDir === 'asc' ? 'ascending' : c.sortDir === 'desc' ? 'descending' : 'none') : undefined}
            className={`lg-nowrap ${filters ? 'lg-th' : 'lg-th--last'} lg-grid-th${alignClass(c.align)}${c.stickyRight ? ' lg-sticky-right' : ''}${c.width != null ? ' lg-grid-th--w' : ''}`}
            style={c.width != null ? cssVars({ '--lg-col-w': typeof c.width === 'number' ? `${c.width}px` : String(c.width) }) : undefined}>
            {/* Sorting is a real <button> inside the <th>, and the <th> carries
                aria-sort. A bare `<th onClick>` is not focusable, not operable
                by keyboard and announces nothing about the current order, so a
                screen-reader user could neither sort a register nor tell how one
                was already sorted (WCAG 2.1.1 / 4.1.2). */}
            {c.onSort
              ? <button type="button" className={`lg-sortbtn${c.align === 'right' ? ' lg-sortbtn--end' : c.align === 'center' ? ' lg-sortbtn--center' : ''}`} onClick={c.onSort}
                  /* ---- The name has to say what it DOES, not just where it is
                     `title` becomes a DESCRIPTION, and a description is the one
                     channel screen readers disagree about: NVDA and JAWS report
                     it only in certain modes and certain settings, and nothing
                     reports it to a voice-control user, who can say only what is
                     on screen. Measured in the accessibility tree of a register,
                     the accessible NAME of every sort control was the bare
                     column label — "Action, button", "Item, button" — so what a
                     user reliably hears never mentioned sorting at all. The name
                     now leads with the verb and still CONTAINS the visible
                     label, which is what 2.5.3 Label in Name requires so that
                     saying "Action" still activates it. The current direction
                     stays on the <th> as `aria-sort`, where a table reader looks
                     for it. */
                  aria-label={typeof c.label === 'string' ? `Sort by ${c.label}` : undefined}
                  title={typeof c.label === 'string' ? `Sort by ${c.label}` : 'Sort by this column'}>
                  {c.label}<span aria-hidden="true">{c.sortDir === 'asc' ? ' ▲' : c.sortDir === 'desc' ? ' ▼' : ''}</span>
                </button>
              : c.label}
            {c.srLabel && <span className="lg-p-0 lg-nowrap lg-grid-chrome__register-head-layer">{c.srLabel}</span>}
          </th>
        ))}
      </tr>
      {/* A row with nothing in ANY of its cells is omitted entirely rather than
          drawn empty: a blank band under the column labels reads as a search
          that has stopped working. Individual empty cells are fine and expected
          — they say "this column cannot be narrowed", next to ones that can. */}
      {filters && (
        <tr className="lg-filterrow">
          {cols.map((c) => (
            <th key={c.key} className={`lg-filter-th lg-grid-filter-th${c.stickyRight ? ' lg-sticky-right' : ''}`}>{c.filter}</th>
          ))}
        </tr>
      )}
    </thead>
  );
}

/**
 * The register's scroll box and its table. The box owns the vertical scroll (so
 * the header can pin inside it) and the horizontal scroll (so a wide register
 * never widens the page — WCAG 1.4.10). `border-collapse: separate` is not
 * cosmetic: with `collapse`, a sticky header's own borders are collapsed away
 * with the cell and the closing rule disappears the moment you scroll.
 */
/* ---- ONE SCROLLBAR EACH WAY (build 51, Changes v14) ---------------------
   A register FITS the window: its scroll box is as tall as the space from its
   top edge to the pager at the bottom of the screen, so the page itself does
   not scroll as well and there is one vertical and one horizontal scrollbar,
   both the register's, each shown only when there is something to scroll.
   The screen heading stays pinned above, and the pager below. Measured on
   every layout and resize; a register in a drawer or a dialog keeps the
   drawer's own scrolling, and a register too low on a long screen keeps a
   usable minimum height rather than shrinking to a sliver. */
export function useFitHeight(ref: { current: HTMLElement | null }, reserve: number, enabled = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || typeof window === 'undefined') return;
    if (el.closest('[role="dialog"], .lg-drawer, .lg-drawer__panel, .lg-modal')) return;
    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = el.getBoundingClientRect().top + window.scrollY;
        const h = Math.max(320, Math.floor(window.innerHeight - top - reserve));
        el.style.setProperty('--lg-grid-maxh', `${h}px`);
        el.classList.add('lg-gridwrap--fit');
      });
    };
    apply();
    window.addEventListener('resize', apply);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    ro?.observe(document.body);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', apply); ro?.disconnect(); };
  }, [ref, reserve, enabled]);
}

export function RegisterScroll({ children, minWidth, className, fit = true, reserve = 120 }: { children: ReactNode; minWidth?: number; className?: string; fit?: boolean; reserve?: number }) {
  const box = useRef<HTMLDivElement | null>(null);
  useFitHeight(box, reserve, fit);
  return (
    <div ref={box} className={`lg-gridwrap${className ? ' ' + className : ''}`}>
      <table className="lg-w-full lg-fs-base lg-grid-chrome__register-scroll-table lg-grid-table" style={minWidth ? cssVars({ '--lg-table-minw': `${minWidth}px` }) : undefined}>
        {children}
      </table>
    </div>
  );
}
