import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { readCsvFile } from './csv-encoding.mjs';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * THE LANDGATE VALUATION ROLL AND VALUATION REVIEWS (M06 WP01.15, WP01.24,
 * WP01.16, WP01.09)
 *
 * Stage a roll and read its reconciliation and change report before anything
 * changes; apply it, raising the interim rates; and review one assessment's
 * value or category, with the interim it raises.
 * ========================================================================== */
/* readCsvFile decides the character set (UTF-8, UTF-16 or Windows-1252) instead of assuming UTF-8. */
const fileText = async (f: File): Promise<string> => (await readCsvFile(f)).text;
const STATUS: Record<string, string> = { changed: 'Changed', unchanged: 'Unchanged', first: 'First valuation', unmatched: 'Not matched' };

export function ValuationRollPanel({ canStage, canApply }: { canStage: boolean; canApply: boolean }) {
  const [imports, setImports] = useState<any[]>([]);
  const [rep, setRep] = useState<any>(null);
  const [filter, setFilter] = useState('');
  const [eff, setEff] = useState('');
  const [reviews, setReviews] = useState<any>(null);
  const [rv, setRv] = useState<any>({ assessmentNumber: '', effectiveDate: '', basis: 'grv', value: '', reason: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setImports(await api.valuationImports()); setReviews(await api.valuationReviews()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const open = async (id: string, st = '') => { try { setFilter(st); setRep({ ...(await api.valuationRollReport(id, st || undefined)), id }); } catch (e: any) { setErr(e.message || String(e)); } };
  return (
    <div className="lg-p-4 lg-mt-5 lg-valuation-roll__panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-valuation-roll__panel-heading">Landgate valuation roll</h3>
      <div className="lg-hint lg-mb-3" >The roll is matched by Landgate valuation number (or assessment number) and compared with each property's current GRV and UV before anything changes. Applying records the new valuations and can raise the interim rates from the date of valuation, back-rated into earlier years where the date is in one.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canStage && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
          <label className="lg-label">Date of valuation<DateInput type="date" className="lg-input" value={eff} onChange={(e) => setEff(e.target.value)} /></label>
          <label className="lg-label">Roll file (CSV with a header row)<input type="file" accept=".csv,.txt,text/csv" disabled={busy} onChange={async (e) => { const f = e.target.files?.[0]; e.currentTarget.value = ''; if (!f) return; const r = await act(async () => api.stageValuationRoll({ fileName: f.name, effectiveDate: eff, content: await fileText(f) }), (x) => `Staged: ${x.changed} changed, ${x.unchanged} unchanged, ${x.first} first valuations, ${x.unmatched} not matched. Nothing has changed yet.`); if (r) open(r.importId); }} /></label>
        </div>
      )}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Imported</th><th className="lg-th--last">File</th><th className="lg-th--last">Valuation date</th><th className="lg-th--last">Status</th><th className="lg-th--last lg-text-right" >Changed</th><th className="lg-th--last lg-text-right" >Not matched</th><th className="lg-th--last lg-text-right" >Interims</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {imports.map((i) => <tr key={i.id}><td className="lg-td">{fmtDate(i.importedAt)}</td><td className="lg-td">{i.fileName}</td><td className="lg-td">{fmtDate(i.effectiveDate)}</td><td className="lg-td lg-capitalize" >{i.status}</td><td className="lg-td lg-text-right" >{i.changed}</td><td className="lg-td lg-text-right" >{i.unmatched}</td><td className="lg-td lg-text-right" >{i.interimTotal != null ? fmtMoney(i.interimTotal) : ''}</td>
            <td className="lg-td lg-nowrap" ><button type="button" className="lg-btn--ghost" onClick={() => open(i.id)}>Report</button>
              {canApply && i.status === 'staged' && <> <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.applyValuationRoll(i.id, { raiseInterims: true, issueNotices: true }), (r) => `${r.valuationsRecorded} valuations recorded; ${r.interims} interim rates raised, ${fmtMoney(r.interimTotal)} in all.${r.failed.length ? ` ${r.failed.length} could not be raised.` : ''}`)}>Apply, with interims</button> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.discardValuationRoll(i.id), () => 'Discarded.')}>Discard</button></>}</td></tr>)}
          {imports.length === 0 && <tr><td className="lg-td" colSpan={8}>No valuation roll has been imported yet.</td></tr>}
        </tbody>
      </table>
      {rep && (
        <div className="lg-mt-3">
          <table className="lg-table">
            <caption className="lg-text-left lg-fs-md lg-fw-600 lg-valuation-roll__panel-caption">Valuation change report, by rating category (changes over {rep.threshold}% counted)</caption>
            <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last">Basis</th><th className="lg-th--last lg-text-right" >Lines</th><th className="lg-th--last lg-text-right" >Changed</th><th className="lg-th--last lg-text-right" >Old total</th><th className="lg-th--last lg-text-right" >New total</th><th className="lg-th--last lg-text-right" >Over {rep.threshold}%</th></tr></thead>
            <tbody>{rep.byCategory.map((c: any, i: number) => <tr key={i}><td className="lg-td">{c.category}</td><td className="lg-td lg-uppercase" >{c.basis}</td><td className="lg-td lg-text-right" >{c.lines}</td><td className="lg-td lg-text-right" >{c.changed}</td><td className="lg-td lg-text-right" >{fmtMoney(c.oldTotal)}</td><td className="lg-td lg-text-right" >{fmtMoney(c.newTotal)}</td><td className="lg-td lg-text-right" >{c.overThreshold}</td></tr>)}</tbody>
          </table>
          <label className="lg-label lg-mt-2 lg-valuation-roll__panel-label">Show<select className="lg-input" value={filter} onChange={(e) => open(rep.id, e.target.value)}><option value="">Every line</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <table className="lg-table">
            <thead><tr><th className="lg-th--last">Valuation no.</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Address</th><th className="lg-th--last">Basis</th><th className="lg-th--last lg-text-right" >Old</th><th className="lg-th--last lg-text-right" >New</th><th className="lg-th--last lg-text-right" >Change</th><th className="lg-th--last">Status</th></tr></thead>
            <tbody>{rep.lines.map((l: any) => <tr key={l.lineNo}><td className="lg-td">{l.valuationNumber}</td><td className="lg-td">{l.assessmentNumber}</td><td className="lg-td">{l.address}</td><td className="lg-td lg-uppercase" >{l.basis}</td><td className="lg-td lg-text-right" >{l.oldValue != null ? fmtMoney(l.oldValue) : ''}</td><td className="lg-td lg-text-right" >{fmtMoney(l.newValue)}</td><td className="lg-td lg-text-right" >{l.changePct != null ? `${l.changePct}%` : ''}</td><td className="lg-td">{STATUS[l.status]}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <h3 className="lg-fs-base lg-text-brand lg-valuation-roll__panel-heading-2">Valuation review</h3>
      <div className="lg-hint lg-mb-2" >A new value for one assessment, and a new rating category where it changes (rural land subdivided onto GRV, say), from a date. The interim is raised and an interim notice issued.</div>
      {canApply && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
          <label className="lg-label">Assessment number<input className="lg-input" value={rv.assessmentNumber} onChange={(e) => setRv({ ...rv, assessmentNumber: e.target.value })} /></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={rv.effectiveDate} onChange={(e) => setRv({ ...rv, effectiveDate: e.target.value })} /></label>
          <label className="lg-label">Basis<select className="lg-input" value={rv.basis} onChange={(e) => setRv({ ...rv, basis: e.target.value })}><option value="grv">GRV</option><option value="uv">UV</option></select></label>
          <label className="lg-label">New value<input inputMode="decimal" className="lg-input" value={rv.value} onChange={(e) => setRv({ ...rv, value: e.target.value })} /></label>
          <label className="lg-label">Reason<input className="lg-input lg-valuation-roll__input-i1" value={rv.reason} onChange={(e) => setRv({ ...rv, reason: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(async () => {
            const found = await api.assessments({ assessment_number: rv.assessmentNumber });
            const id = (found.rows || []).find((x: any) => x.assessment_number === rv.assessmentNumber)?.id;
            if (!id) throw new Error(`No assessment ${rv.assessmentNumber} was found.`);
            return api.valuationReview(id, rv);
          }, (r) => `Reviewed. Interim ${fmtMoney(r.total)}${r.noticeId ? ', notice issued' : ''}.`)}>Review it</button>
        </div>
      )}
      {reviews && reviews.rows.length > 0 && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-valuation-roll__panel-caption">Reviews: {reviews.rows.length}, of which {reviews.uvToGrv} from UV to GRV; interims {fmtMoney(reviews.interimTotal)}</caption>
          <thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">From</th><th className="lg-th--last">Category</th><th className="lg-th--last">Basis</th><th className="lg-th--last lg-text-right" >Value</th><th className="lg-th--last lg-text-right" >Interim</th><th className="lg-th--last">Notice</th></tr></thead>
          <tbody>{reviews.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.assessmentNumber}<div className="lg-fs-sm lg-text-muted">{r.address}</div></td><td className="lg-td">{fmtDate(r.effectiveDate)}</td><td className="lg-td">{r.fromCategory === r.toCategory ? r.toCategory : `${r.fromCategory} to ${r.toCategory}`}</td><td className="lg-td lg-uppercase" >{r.fromBasis && r.fromBasis !== r.toBasis ? `${r.fromBasis} to ${r.toBasis}` : r.toBasis}</td><td className="lg-td lg-text-right" >{fmtMoney(r.newValue)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.interimTotal)}</td><td className="lg-td">{r.noticeNumber || ''}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}
