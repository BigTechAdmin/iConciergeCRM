import { useEffect, useRef, useState } from 'react';
import { api, GridResponse, RowAction } from './api';
import { MUT } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { RegisterHead, RegisterScroll, HeadCol } from './GridChrome';
import { ColumnManager } from './ColumnManager';
import { allowedRowActions } from './permissions';
import { RowCog } from './RowCog';
import { cellText, useCellTooltips } from './DataGrid';
import { ExportMenu, wholeServerGrid } from './ExportMenu';
import './styles/screens/batch6.css';

/** Generic register/list grid — filter headers + cog menu + create + export +
 *  column manager. Used by Streets, Suburbs, Customers (and any future module list). */
export function EntityGrid({ viewCode, createLabel, onCreate, onAction, reloadKey, permModule, can }: {
  viewCode: string; createLabel?: string; onCreate?: () => void;
  onAction: (code: string, id: string) => void; reloadKey?: number;
  /** The permission module that owns this register ('property', 'customers', …).
   *  Used to work out which row actions this user may actually perform. */
  permModule?: string;
  /** The signed-in user's permission test. Omitted (in a context that has no
   *  user, e.g. a test harness) every action is shown, which is the old
   *  behaviour — the server still refuses anything they may not do. */
  can?: (perm: string) => boolean;
}) {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  useCellTooltips(bodyRef);
  const [data, setData] = useState<GridResponse | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [showCols, setShowCols] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `loading` exists because the first paint used to be an EMPTY table under the
  // words "Page 1 of 1 · 0 records" — which on a fresh install reads as "this
  // register is empty" when in fact the request is still in flight. It starts
  // true so the very first render already says "Loading…".
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const debounce = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => { setFilters({}); setPage(1); setSort(null); setData(null); setLoading(true); }, [viewCode]);
  useEffect(() => {
    clearTimeout(debounce.current);
    setLoading(true);
    debounce.current = setTimeout(() => {
      api.gridView(viewCode, filters, page, sort)
        .then((d) => { setData(d); setError(null); })
        .catch((e) => setError(String(e.message || e)))
        .finally(() => setLoading(false));
    }, 200);
    return () => clearTimeout(debounce.current);
  }, [viewCode, filters, page, sort, tick, reloadKey]);

  // Click a column to sort ascending, again for descending, again to clear.
  // Changing the sort restarts at page 1 — otherwise you'd land on page 7 of a
  // completely different ordering.
  function toggleSort(key: string) {
    setPage(1);
    setSort((s) => (s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));
  }

  const cols = data?.columns ?? [];
  // Row actions come from the metadata and used to be shown to everyone, so a
  // Read Only user was offered Edit / Delete / Create Customer and every one of
  // them 403'd. Filter to what this user can actually do. (`can` absent = show
  // everything, the previous behaviour.)
  const rawActions: RowAction[] = data?.view.rowActions ?? [];
  const actions = can && permModule ? allowedRowActions(rawActions, permModule, can) : rawActions;
  const anyFilter = Object.values(filters).some((v) => v);

  // The metadata columns, plus the trailing cog column, in the shape the shared
  // header takes. Everything about how the header is DRAWN — the band, the one
  // closing rule, where the filter row pins — belongs to GridChrome.
  const headCols: HeadCol[] = [
    ...cols.map((c): HeadCol => ({
      key: c.code,
      label: c.label,
      onSort: c.sortable ? () => toggleSort(c.code) : undefined,
      sortDir: sort?.key === c.code ? sort.dir : null,
      filter: c.filterable
        ? <input aria-label={`Filter by ${c.label}`} placeholder="Filter…" className="lg-filter-input" value={filters[c.code] ?? ''}
            onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, [c.code]: e.target.value })); }} />
        : undefined,
    })),
    { key: '__actions', width: 80, srLabel: 'Row actions' },
  ];

  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...(data ? moduleHeader(data.view.name) : { title: '…' })} count={data ? `${data.total} record${data.total === 1 ? '' : 's'}` : undefined} />
      <div className="lg-toolbar">
        <div>{onCreate && <button className="lg-btn" onClick={onCreate}>+ {createLabel || 'Create'}</button>}</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
          {/* Changes for Claude version 8: Export on every search screen, as on Search Bookings. The
              whole filtered register, every page, not just the page on screen. */}
          <ExportMenu get={() => wholeServerGrid(data?.view.name || viewCode, (p) => api.gridView(viewCode, filters, p, sort), filters)} />
          {/* Import/Export and Configure fields now live in the left-hand menu. */}
          <button className="lg-btn--ghost" onClick={() => setShowCols(true)}>▦ Columns</button>
        </div>
      </div>
      {error && <div className="lg-err lg-entity-grid__block" role="alert">{error}</div>}
      {/* Bounded scroll region with pinned (position:sticky) column headers so
          the header row stays visible while a long list scrolls. Scroll box,
          table and <thead> all come from GridChrome — this register and the
          in-memory DataGrid draw the same chrome from the same code. */}
      <RegisterScroll>
          <RegisterHead cols={headCols} />
          <tbody ref={bodyRef}>
            {data?.rows.map((row) => (
              <tr key={row.id} className="lg-row">
                {/* listEmptyText, never emptyText. emptyText is the prompt in an
                    empty FORM control, and printing it into a register cell put
                    an italic "Select…" in the Title column of every customer
                    row, and would have put "name@example.com" in the EMAIL
                    column of a customer who has no email address. See migration
                    0258. A field with no list text prints nothing, which is
                    what a blank cell in a register has always meant. */}
                {cols.map((c) => {
                  const v = row[c.code];
                  const plain = cellText(v);
                  /* One line, shortened with an ellipsis, with the whole value in
                     the cell's tooltip. The same rule as DataGrid, because these
                     two draw the same register to an officer and a difference
                     between them is a difference nobody chose. */
                  return (
                    <td key={c.code} className="lg-cellreg lg-td--reg" title={plain.length > 24 ? plain : undefined}>
                      {v ?? <span className="lg-empty">{(c as any).listEmptyText ?? ''}</span>}
                    </td>
                  );
                })}
                <td className="lg-td lg-text-right" >
                  {/* The shared ⋯ menu. This register used to hand-roll its own
                      copy, which handled Escape and nothing else: the arrow keys
                      fell through to the page, the page scrolled, the menu's own
                      scroll listener closed it, and focus was left on <body>, so
                      the officer lost the row and the next Tab started from the
                      skip link. RowCog owns the whole WAI-ARIA menu contract. */}
                  {actions.length > 0 && (
                    <RowCog actions={actions.map((a) => ({ label: a.label, onClick: () => onAction(a.code, row.id) }))} />
                  )}
                </td>
              </tr>
            ))}
            {/* The empty state used to be a flat "Nothing matches your filters."
                even with no filter set — so on a fresh install every register
                told staff their (non-existent) filters had excluded everything.
                Say which of the three situations this actually is. */}
            {loading && !data && <tr><td className="lg-td lg-text-muted" colSpan={cols.length + 1}>Loading…</td></tr>}
            {data && data.rows.length === 0 && (
              <tr><td className="lg-td lg-text-muted" colSpan={cols.length + 1}>
                {anyFilter
                  ? 'No records match your filters — clear or widen them to see more.'
                  : `Nothing here yet.${onCreate ? ` Use “${createLabel || 'Create'}” above to add the first record.` : ''}`}
              </td></tr>
            )}
          </tbody>
      </RegisterScroll>
      <div className="lg-pager">
        <button className="lg-page-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Prev</button>
        <span>{loading && !data ? 'Loading…' : <>Page {data?.page ?? 1} of {data?.totalPages ?? 1} · {data?.total ?? 0} records</>}</span>
        {/* PAGINATION, not a form: "Next" on the last page has nowhere to go, and
            `!data` is the register still being read. Neither is waiting on a field, and
            the page counter beside it says where the reader is. */}
        <button className="lg-page-btn" title="Still loading, or you are on the last page." disabled={!data || page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next ›</button>
      </div>
      {showCols && <ColumnManager viewCode={viewCode} onClose={() => setShowCols(false)} onChanged={() => setTick((t) => t + 1)} />}
    </div>
  );
}
