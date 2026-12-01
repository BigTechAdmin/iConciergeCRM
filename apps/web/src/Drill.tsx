import { useCallback, useEffect, useState } from 'react';
import { Drawer } from './Drawer';
import { fmtDate, fmtMoney } from './ui';
import { drillInto, downloadDrillCsv } from './api';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * DRILL-DOWN PANEL (WP18.01, WP18.06)
 *
 * Any figure on a dashboard that names a `drill` opens this: the rows that make
 * the figure up, over a date range the officer can change, with the total they
 * add up to, a CSV of every row and, where there is one, a way into the screen
 * where those records are worked on.
 *
 * The rows and the total come from one query on the server, so the total shown
 * here is the sum of the rows shown here. If it ever differs from the figure on
 * the tile, the tile is the one that is wrong, and this is how somebody finds
 * out.
 * ========================================================================== */

export type DrillSpec = {
  measure: string;
  params?: Record<string, string>;
  from?: string;
  to?: string;
  /** Overrides the measure's own name in the panel header. */
  title?: string;
};

function query(spec: DrillSpec, from: string, to: string, page: number): Record<string, string> {
  const q: Record<string, string> = { ...(spec.params || {}) };
  if (from) q.from = from;
  if (to) q.to = to;
  if (page) q.page = String(page);
  return q;
}

function cell(v: any, kind?: string) {
  if (v == null || v === '') return '';
  if (kind === 'money') return fmtMoney(v);
  if (kind === 'date') return fmtDate(v);
  if (kind === 'int') return Number(v).toLocaleString('en-AU');
  return String(v);
}

export function DrillPanel({ spec, onClose, onOpen }: { spec: DrillSpec; onClose: () => void; onOpen?: () => void }) {
  const [from, setFrom] = useState(spec.from || '');
  const [to, setTo] = useState(spec.to || '');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setBusy(true);
    drillInto(spec.measure, query(spec, from, to, page))
      .then((d) => { setData(d); setErr(null); })
      .catch((e: any) => { setData(null); setErr(e?.message || String(e)); })
      .finally(() => setBusy(false));
  }, [spec, from, to, page]);
  useEffect(() => { load(); }, [load]);

  const title = spec.title || data?.label || 'Transactions';
  const money = data?.kind === 'money';
  const exportCsv = () => downloadDrillCsv(spec.measure, query(spec, from, to, 0), `${spec.measure.replace(/\./g, '-')}.csv`).catch((e) => setErr(e?.message || String(e)));

  return (
    <Drawer title={title} subtitle="The records behind this figure" width={980} onClose={onClose} dismissOnBackdrop
      footer={
        <div className="lg-flex lg-gap-2 lg-justify-end lg-wrap">
          {data && data.count > 0 && <button type="button" className="lg-btn--ghost" onClick={exportCsv}>Download every row (CSV)</button>}
          {onOpen && <button type="button" className="lg-btn" onClick={() => { onClose(); onOpen(); }}>Open where these are worked on</button>}
          <button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>
        </div>
      }>
      {(data?.dated ?? true) && (
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
          <label className="lg-fs-sm lg-text-muted" htmlFor="drill-from">From</label>
          <DateInput id="drill-from" type="date" className="lg-input lg-drill__dateinput-i3" wrapClassName="lg-date-input--fill lg-drill__dateinput-wrap-i3" value={from} onChange={(e) => { setPage(0); setFrom(e.target.value); }} />
          <label className="lg-fs-sm lg-text-muted" htmlFor="drill-to">To</label>
          <DateInput id="drill-to" type="date" className="lg-input lg-drill__dateinput-i3" wrapClassName="lg-date-input--fill lg-drill__dateinput-wrap-i4" value={to} onChange={(e) => { setPage(0); setTo(e.target.value); }} />
          {(from || to) && <button type="button" className="lg-btn--ghost lg-fs-sm lg-drill__padding-sp-1-sp-3" onClick={() => { setPage(0); setFrom(''); setTo(''); }}>Any date</button>}
        </div>
      )}
      {err && <div role="alert" className="lg-fs-md lg-mb-3 lg-drill__color-red-600">{err}</div>}
      {data && (
        <div aria-live="polite" className="lg-flex lg-gap-6 lg-items-baseline lg-mb-3 lg-wrap">
          <div><span className="lg-fs-2xl lg-fw-800 lg-text-ink">{money ? fmtMoney(data.total) : Number(data.count).toLocaleString('en-AU')}</span>
            <span className="lg-fs-sm lg-text-muted lg-ml-2">{money ? 'total of the rows below' : 'records'}</span></div>
          {money && <div className="lg-fs-md lg-text-muted">{Number(data.count).toLocaleString('en-AU')} row{data.count === 1 ? '' : 's'}</div>}
          {busy && <div className="lg-fs-sm lg-text-muted">Loading</div>}
        </div>
      )}
      {data && data.count === 0 && <div className="lg-text-muted lg-fs-md">Nothing makes up this figure for the dates chosen.</div>}
      {data && data.count > 0 && (
        <div className="lg-drill__drill-panel-card">
          <table className="lg-w-full lg-collapse lg-fs-md">
            <caption className="lg-drill__drill-panel-layer">{title}</caption>
            <thead>
              <tr>{data.columns.map((c: any) => (
                <th key={c.key} scope="col" className={`lg-fw-700 lg-nowrap lg-drill__drill-panel-head ${(c.kind === 'money') ? 'lg-drill__th-i1--v1a' : 'lg-drill__th-i1--v1b'}`}>{c.label}</th>
              ))}</tr>
            </thead>
            <tbody>
              {data.rows.map((r: any, i: number) => (
                <tr key={i} className="lg-drill__border-bottom-1px-solid-grey-50-4">
                  {data.columns.map((c: any) => (
                    <td key={c.key} className={`lg-drill__padding-sp-2-sp-3 ${(c.kind === 'money') ? 'lg-drill__td-i2--v1a' : 'lg-drill__td-i2--v1b'} ${(c.kind === 'money' || c.kind === 'date') ? 'lg-drill__td-i2--v2a' : ''}`}>{cell(r[c.key], c.kind)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="lg-flex lg-gap-2 lg-items-center lg-justify-end lg-mt-3">
          {page > 0 && <button type="button" className="lg-btn--ghost" onClick={() => setPage(page - 1)}>Previous</button>}
          <span className="lg-fs-sm lg-text-muted">Page {page + 1} of {data.pages}</span>
          {page + 1 < data.pages && <button type="button" className="lg-btn--ghost" onClick={() => setPage(page + 1)}>Next</button>}
        </div>
      )}
    </Drawer>
  );
}

/** One drill panel per dashboard: `open(spec, onOpen)` from any tile. */
export function useDrill() {
  const [cur, setCur] = useState<{ spec: DrillSpec; onOpen?: () => void } | null>(null);
  const open = useCallback((spec: DrillSpec, onOpen?: () => void) => setCur({ spec, onOpen }), []);
  const panel = cur ? <DrillPanel spec={cur.spec} onOpen={cur.onOpen} onClose={() => setCur(null)} /> : null;
  return { open, panel };
}
