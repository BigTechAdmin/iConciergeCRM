import { useEffect, useRef, useState } from 'react';
import { ExportMenu, wholeServerGrid } from './ExportMenu';
import { api } from './api';
import { PURPLE, fmtDate, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { RowCog } from './RowCog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { AssessmentView } from './AssessmentView';
import { AssessmentForm } from './AssessmentForm';
import { FieldDesigner } from './FieldDesigner';
import { ColumnManager } from './ColumnManager';
import type { MenuAction } from './App';
import { RegisterHead, RegisterScroll, HeadCol } from './GridChrome';
import './styles/screens/batch2.css';

type Col = { code: string; label: string; type: string; filterable: boolean; filterOp: string };

const STATUS_COLOR: Record<string, string> = { active: 'var(--lg-green-750)', inactive: 'var(--lg-amber-750)', proposed: PURPLE, cancelled: 'var(--lg-danger-text)' };

/** Rate Assessments register — search + open the 360° assessment view. */
export function RatesScreen({ action, embedded, onCountChange, canEdit = true }: { action?: MenuAction | null; embedded?: boolean; onCountChange?: (n: number) => void; canEdit?: boolean }) {
  const [data, setData] = useState<{ columns: Col[]; rows: any[]; total: number; page: number; totalPages: number } | null>(null);
  const [showFields, setShowFields] = useState(false);
  const [showCols, setShowCols] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  /* Kept apart from `error`, which is the register's load failure and is worded
     as one. The flash carries the confirmation and the refused cancel or
     reactivate: the confirmation on the one product-wide duration, the refusal
     on none, because a refusal is a message the officer has to act on. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [reload, setReload] = useState(0);
  const [view, setView] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ id: string | null } | null>(null);
  const deb = useRef<ReturnType<typeof setTimeout>>();

  /* Cancelling and reactivating an assessment are WRITES, and both used to be
     bare awaits. A refusal rejected the promise, `done` never ran, and the cog
     menu simply closed: no banner, no reload, nothing said, and the row still
     reading "active". Both now report what the server said. */
  async function onAction(code: string, id: string) {
    if (code === 'view') setView(id);
    else if (code === 'edit') setEdit({ id });
    else if (code === 'cancel' || code === 'reactivate') {
      const status = code === 'cancel' ? 'cancelled' : 'active';
      setFlash(null);
      try {
        const a = await api.assessment(id);
        await api.updateAssessment(id, { ratepayerId: a.ratepayerId, ratingCategoryId: a.ratingCategoryId, rateableValue: a.rateableValue, status, effectiveDate: a.effectiveDate, notes: a.notes });
        done(code === 'cancel' ? 'Assessment cancelled.' : 'Assessment reactivated.');
      } catch (e: any) { setFlash(String(e?.message || e), 'fail'); }
    }
  }

  useEffect(() => {
    clearTimeout(deb.current);
    deb.current = setTimeout(() => {
      api.assessments(filters, page).then((d) => { setData(d); setError(null); onCountChange?.(d.total); }).catch((e) => setError(String(e.message || e)));
    }, 250);
    return () => clearTimeout(deb.current);
  }, [filters, page, reload]);

  useEffect(() => { if (action?.kind === 'fields') setShowFields(true); /* eslint-disable-next-line */ }, [action?.nonce]);

  const setF = (k: string, v: string) => { setPage(1); setFilters((f) => ({ ...f, [k]: v })); };
  const done = (m: string) => { setView(null); setEdit(null); setFlash(m); setReload((k) => k + 1); };

  const columns: Col[] = data?.columns ?? [];
  const isMoney = (c: Col) => c.type === 'money' || c.code === 'balance' || c.code === 'rateable_value';
  /* The columns on this register are configured, not hard-coded, so a date field
     (effective_date out of the box, or any custom one) fell through to the plain
     String(v) below and printed the storage value: 2026-09-26. The API and the
     column filters still work on that ISO value — only the cell changes. */
  const isDate = (c: Col) => c.type === 'date' || c.type === 'datetime';

  const renderCell = (c: Col, r: any) => {
    const v = r[c.code];
    if (c.code === 'assessment_number') return <span className="lg-fw-600 lg-text-brand">{v}</span>;
    if (c.code === 'status') return <span className="lg-fw-600 lg-capitalize lg-rates-screen__span-i1" style={cssVars({ '--lg-rates-screen-i1-color': cssPx(STATUS_COLOR[v] || 'var(--lg-grey-800)') })}>{v}</span>;
    if (isMoney(c)) return v == null || v === '' ? <span className="lg-empty">—</span> : fmtMoney(v);
    if (isDate(c)) return v == null || v === '' ? <span className="lg-empty">—</span> : fmtDate(v);
    return v == null || v === '' ? <span className="lg-empty">—</span> : String(v);
  };

  // The assessment columns in the shape the shared header takes. Each filter
  // control still belongs to this screen (a status picker, a "≥" amount box, a
  // plain text box); how the header is DRAWN belongs to GridChrome.
  const headCols: HeadCol[] = [
    ...columns.map((c): HeadCol => ({
      key: c.code,
      label: c.label,
      align: isMoney(c) ? 'right' : 'left',
      filter: !c.filterable ? undefined : c.code === 'status' ? (
        <select aria-label="Filter by Status" className="lg-filter-input lg-rates-screen__padding-sp-2-sp-2" value={filters.status ?? ''} onChange={(e) => setF('status', e.target.value)}>
          <option value="">All</option>{['active', 'inactive', 'proposed', 'cancelled'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
      ) : (c.filterOp === 'gte' || isMoney(c)) ? (
        <input aria-label={`Filter by ${c.label} — at least`} placeholder="≥" className="lg-filter-input lg-text-right" value={filters[c.code] ?? ''} onChange={(e) => setF(c.code, e.target.value.replace(/[^0-9.]/g, ''))} />
      ) : (
        <input aria-label={`Filter by ${c.label}`} placeholder="Filter…" className="lg-filter-input" value={filters[c.code] ?? ''} onChange={(e) => setF(c.code, e.target.value)} />
      ),
    })),
    { key: '__actions', width: 60, srLabel: 'Assessment actions' },
  ];

  return (
    <div className={embedded ? undefined : 'lg-app'}>
      {!embedded && <ScreenTitleBar {...moduleHeader('Rates', 'Assessments')} />}
      <div className="lg-toolbar">
        {/* Changes for Claude version 8: the create button first, on the left; Export and Columns on the right. */}
        <div>{canEdit && <button className="lg-btn" onClick={() => setEdit({ id: null })}>+ New Assessment</button>}</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
          <ExportMenu get={() => wholeServerGrid('Rate Assessments', (p) => api.assessments(filters, p), filters)} />
          <button className="lg-btn--ghost" onClick={() => setShowCols(true)}>▦ Columns</button>
        </div>
      </div>
      {flashRegion}
      {error && <div className="lg-err lg-rates-screen__margin-sp-3-sp-4" role="alert">Cannot reach API: {error}</div>}

      {/* The header comes from GridChrome, the same code that draws it on every
          other register — this screen used to hand-roll its own copy. */}
      <RegisterScroll>
          <RegisterHead cols={headCols} />
          <tbody>
            {/* ---- HOW AN ASSESSMENT ROW IS OPENED, AND BY WHOM --------------
                The <tr> carried `tabIndex={0}` and its own Enter / Space
                handler. A focusable row is announced as "row" with an EMPTY
                name, because there is nothing on a <tr> to name it with, so Tab
                landed on something with no name, no stated role as a control
                and nothing a voice-control user could say to reach it (WCAG
                4.1.2). `role="button"` on the <tr> is not the way out either:
                the row stops being a row and its cells lose the parent their
                implicit cell roles need, taking "row 4 of 25, column
                Assessment" with them.

                So this follows the precedent DataGrid.tsx already set on every
                other register: the row keeps `role="row"`, the tabIndex goes,
                and the ACTIVATION moves onto a real flush-styled button in the
                first visible cell, named from the cells the officer is reading
                as "Open 10023456, 12 Amarina Ave, Residential". The whole row
                still opens on a mouse click, which is the convenience it
                always was. */}
            {data?.rows.map((r) => {
              const name = columns.map((c) => { const v = r[c.code]; return v == null ? '' : String(v).trim(); }).filter(Boolean).slice(0, 3).join(', ') || 'this assessment';
              const cancelled = r.status === 'cancelled';
              // Only View survives without rates.edit — Edit / Cancel / Reactivate all
              // PATCH the assessment, which the API gates on rates.edit, so offering
              // them to a read-only officer is an offer of a 403.
              const actions = [
                { code: 'view', label: 'View assessment' },
                ...(canEdit ? [
                  { code: 'edit', label: 'Edit assessment' },
                  cancelled ? { code: 'reactivate', label: 'Reactivate' } : { code: 'cancel', label: 'Cancel assessment' },
                ] : []),
              ];
              return (
              <tr key={r.id} className="lg-row lg-pointer" onClick={() => setView(r.id)}>
                {columns.map((c, ci) => (
                  <td key={c.code} className={`lg-td ${(isMoney(c)) ? 'lg-rates-screen__td-i2--v1a' : 'lg-rates-screen__td-i2--v1b'}`}>
                    {ci === 0
                      ? <button type="button" className={`lg-rowopen lg-block lg-rates-screen__row-open-btn ${(isMoney(c)) ? 'lg-rates-screen__button-i3--v1a' : 'lg-rates-screen__button-i3--v1b'}`} aria-label={`Open ${name}`}
                          onClick={(e) => { e.stopPropagation(); setView(r.id); }}
                          >{renderCell(c, r)}</button>
                      : renderCell(c, r)}
                  </td>
                ))}
                <td className="lg-td lg-text-right" onClick={(e) => e.stopPropagation()}>
                  {/* The shared ⋯ menu, not a fifth hand-rolled copy. This one
                      was missed by the earlier sweep only because its trigger
                      is labelled "Assessment actions" rather than "Row
                      actions". It handled Escape and nothing else: no arrow
                      keys, no Home / End, and Escape dropped focus to <body>
                      instead of returning it to the ⋯ button, so the row the
                      officer was on was simply lost. RowCog owns the whole
                      WAI-ARIA menu contract. */}
                  <RowCog label={`Assessment actions for ${name}`}
                    actions={actions.map((a) => ({ label: a.label, onClick: () => onAction(a.code, r.id) }))} />
                </td>
              </tr>
              );
            })}
            {data && data.rows.length === 0 && <tr><td className="lg-td" colSpan={columns.length + 1}>No assessments match your filters.</td></tr>}
          </tbody>
      </RegisterScroll>

      <div className="lg-pager">
        <button className="lg-page-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Prev</button>
        <span>Page {data?.page ?? 1} of {data?.totalPages ?? 1} · {data?.total ?? 0} assessments</span>
        {/* PAGINATION, not a form: "Next" on the last page has nowhere to go, and
            `!data` is the register still being read. Neither is waiting on a field, and
            the page counter beside it says where the reader is. */}
        <button className="lg-page-btn" title="This is the last page, or the register is still loading." disabled={!data || page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next ›</button>
      </div>

      {view && <AssessmentView id={view} onClose={() => setView(null)} onChanged={() => setReload((k) => k + 1)} onEdit={() => { setEdit({ id: view }); setView(null); }} />}
      {edit && <AssessmentForm id={edit.id} onClose={() => setEdit(null)} onSaved={done} />}
      {showFields && <FieldDesigner entity="rate_assessment" onClose={() => setShowFields(false)} onDone={(m) => { setShowFields(false); setFlash(m); }} />}
      {showCols && <ColumnManager viewCode="ALL_ASSESSMENTS" onClose={() => setShowCols(false)} onChanged={() => setReload((k) => k + 1)} />}
    </div>
  );
}
