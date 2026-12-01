import { useEffect, useState } from 'react';
import { api, downloadRatesReport } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * RATES REPORTS AS AT ANY DATE (M06 WP01.14, WP01.21, WP01.26)
 *
 * Choose a report and a day (today or earlier), read it here, and download the
 * same figures as Excel, PDF or CSV. The revenue budget for each rating
 * category is set here too, by someone with rates configuration.
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);

export function RatesReportLibrary({ canConfig }: { canConfig: boolean }) {
  const [cat, setCat] = useState<any[]>([]);
  const [key, setKey] = useState('balances');
  const [asAt, setAsAt] = useState(today());
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [years, setYears] = useState<any[]>([]);
  const [budgetYear, setBudgetYear] = useState('');
  const [budget, setBudget] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { api.ratesReportCatalogue().then(setCat).catch((e: any) => setErr(e.message || String(e))); if (canConfig) api.rateYears().then((y: any[]) => { setYears(y); const c = y.find((x) => x.isCurrent) || y[0]; if (c) setBudgetYear(c.id); }).catch(() => {}); }, []);
  const runIt = async () => { setBusy(true); setErr(null); try { setRep(await api.ratesReport(key, asAt)); } catch (e: any) { setRep(null); setErr(e.message || String(e)); } finally { setBusy(false); } };
  const dl = async (f: 'xlsx' | 'docx' | 'pdf' | 'csv') => { setErr(null); try { await downloadRatesReport(key, asAt, f, cat.find((c) => c.key === key)?.title || 'Rates report'); } catch (e: any) { setErr(e.message || String(e)); } };
  const show = (v: any, kind: string) => (v == null || v === '' ? '' : kind === 'money' ? fmtMoney(v) : String(v));
  const about = cat.find((c) => c.key === key)?.about;
  return (
    <div className="lg-p-4 lg-mt-5 lg-rates-report-library__box-bordered-rounded">
      <h3 className="lg-fs-lg lg-text-brand lg-rates-report-library__heading-spaced">Rates reports</h3>
      <div className="lg-hint lg-mb-3" >Every report can be run as at today or any earlier day, read the ledger as it stood then, and be downloaded as Excel, Word, PDF or CSV.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <label className="lg-label">Report<select className="lg-input" value={key} onChange={(e) => { setKey(e.target.value); setRep(null); }}>{cat.map((c) => <option key={c.key} value={c.key}>{c.title}</option>)}</select></label>
        <label className="lg-label">As at<DateInput type="date" className="lg-input" value={asAt} max={today()} onChange={(e) => setAsAt(e.target.value)} /></label>
        <button type="button" className="lg-btn" disabled={busy} onClick={runIt}>{busy ? 'Running…' : 'Run'}</button>
        <button type="button" className="lg-btn--ghost" onClick={() => dl('xlsx')}>Excel</button>
        <button type="button" className="lg-btn--ghost" onClick={() => dl('docx')}>Word</button>
        <button type="button" className="lg-btn--ghost" onClick={() => dl('pdf')}>PDF</button>
        <button type="button" className="lg-btn--ghost" onClick={() => dl('csv')}>CSV</button>
      </div>
      {about && <div className="lg-hint lg-mt-2" >{about}</div>}
      {rep && (
        <div className="lg-mt-3 lg-rates-report-library__box-scroll">
          <div className="lg-fs-md lg-fw-600 lg-mb-2">{rep.title}: {rep.subtitle}</div>
          <table className="lg-table">
            <thead><tr>{rep.columns.map((c: any, i: number) => <th key={i} className={`lg-th--last ${(c.kind === 'money' || c.kind === 'int') ? 'lg-rates-report-library__th-i1--v1a' : 'lg-rates-report-library__th-i1--v1b'}`}>{c.header}</th>)}</tr></thead>
            <tbody>
              {rep.rows.slice(0, 500).map((r: any[], i: number) => <tr key={i}>{r.map((v, j) => <td key={j} className={`lg-td ${(rep.columns[j].kind === 'money' || rep.columns[j].kind === 'int') ? 'lg-rates-report-library__td-i2--v1a' : 'lg-rates-report-library__td-i2--v1b'}`}>{show(v, rep.columns[j].kind)}</td>)}</tr>)}
              {rep.totals && <tr>{rep.totals.map((v: any, j: number) => <td key={j} className={`lg-td lg-fw-700 ${(rep.columns[j].kind === 'money' || rep.columns[j].kind === 'int') ? 'lg-rates-report-library__td-i3--v1a' : 'lg-rates-report-library__td-i3--v1b'}`}>{show(v, rep.columns[j].kind)}</td>)}</tr>}
              {rep.rows.length === 0 && <tr><td className="lg-td" colSpan={rep.columns.length}>Nothing to report as at {rep.asAt}.</td></tr>}
            </tbody>
          </table>
          {rep.rows.length > 500 && <div className="lg-hint">The first 500 of {rep.rows.length} rows are shown here; the downloads carry every row.</div>}
          {rep.notes.map((n: string, i: number) => <div key={i} className="lg-hint lg-mt-1" >{n}</div>)}
        </div>
      )}
      {canConfig && (
        <div className="lg-mt-4">
          <div className="lg-fs-md lg-fw-600 lg-mb-2">Rate revenue budget, for the revenue report</div>
          <div className="lg-flex lg-gap-3 lg-items-end lg-wrap">
            <label className="lg-label">Financial year<select className="lg-input" value={budgetYear} onChange={(e) => { setBudgetYear(e.target.value); setBudget(null); }}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
            <button type="button" className="lg-btn--ghost" onClick={async () => { try { setBudget((await api.ratesRevenueBudget(budgetYear)).map((b: any) => ({ ...b, budgetAmount: b.budgetAmount ?? '' }))); } catch (e: any) { setErr(e.message || String(e)); } }}>Edit the budget</button>
          </div>
          {budget && (
            <div className="lg-mt-2">
              {budget.map((b, i) => <label key={b.ratingCategoryId} className="lg-label lg-rates-report-library__label-max-w320">{b.category} ($)<input className="lg-input" inputMode="decimal" value={b.budgetAmount} onChange={(e) => { const n = budget.slice(); n[i] = { ...b, budgetAmount: e.target.value }; setBudget(n); }} /></label>)}
              <button type="button" className="lg-btn" onClick={async () => { try { const r = await api.saveRatesRevenueBudget({ yearId: budgetYear, lines: budget }); setMsg(`Budget saved for ${r.saved} categories.`); setBudget(null); } catch (e: any) { setErr(e.message || String(e)); } }}>Save the budget</button>
            </div>
          )}
          {msg && <div role="status" className="lg-mt-2 lg-fs-md">{msg}</div>}
        </div>
      )}
    </div>
  );
}
