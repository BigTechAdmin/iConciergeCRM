import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch1.css';

/* =============================================================================
 * THE WA EMERGENCY SERVICES LEVY (M06 WP01.07, WP01.19, WP01.25)
 *
 * DFES's categories and figures for the year, the levy report by category,
 * and each quarter's remittance to DFES with the ESL payable carried.
 * ========================================================================== */
export function EslPanel({ canConfig, canRemit }: { canConfig: boolean; canRemit: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [cats, setCats] = useState<any>(null);
  const [rep, setRep] = useState<any>(null);
  const [rem, setRem] = useState<any>(null);
  const [f, setF] = useState<any>({ code: '', name: '', grvRate: '', grvMinimum: '', grvMaximum: '', uvFixed: '', uvMiningFixed: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (y: string) => { try { setCats(await api.eslCategories(y)); setRep(await api.eslLevyReport(y)); setRem(await api.eslRemittances(y)); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { api.rateYears().then((ys: any[]) => { setYears(ys); const cur = ys.find((x) => x.isCurrent) || ys[0]; if (cur) { setYearId(cur.id); load(cur.id); } }).catch(() => undefined); }, []);
  const act = async (fn: () => Promise<any>, ok: string) => { setBusy(true); setErr(null); setMsg(null); try { await fn(); setMsg(ok); await load(yearId); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  return (
    <div className="lg-p-4 lg-mt-5 lg-esl-panel__box-bordered-rounded">
      <h3 className="lg-fs-lg lg-text-brand lg-esl-panel__heading-spaced">Emergency Services Levy</h3>
      <div className="lg-hint lg-mb-3" >The levy raises the ESL on the ESL charge from each property's ESL category: the category's rate on GRV between its minimum and maximum, or its fixed charge for land rated on UV (the mining figure for land in the mining class). Add the ESL charge to each rating category's configuration for the year so the levy raises it.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label lg-esl-panel__label-max-w200">Year<select className="lg-input" value={yearId} onChange={(e) => { setYearId(e.target.value); load(e.target.value); }}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
      {cats && (
        <table className="lg-table">
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-esl-panel__caption-padded">Categories, {cats.yearCode}. {cats.withoutCategory} rateable properties have no category and raise no ESL.</caption>
          <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last lg-text-right" >Rate on GRV</th><th className="lg-th--last lg-text-right" >Minimum</th><th className="lg-th--last lg-text-right" >Maximum</th><th className="lg-th--last lg-text-right" >UV rural</th><th className="lg-th--last lg-text-right" >UV mining</th><th className="lg-th--last lg-text-right" >Properties</th></tr></thead>
          <tbody>
            {cats.categories.map((c: any) => <tr key={c.id}><td className="lg-td">{c.code} · {c.name}</td><td className="lg-td lg-text-right" >{c.grvRate ?? ''}</td><td className="lg-td lg-text-right" >{c.grvMinimum != null ? fmtMoney(c.grvMinimum) : ''}</td><td className="lg-td lg-text-right" >{c.grvMaximum != null ? fmtMoney(c.grvMaximum) : ''}</td><td className="lg-td lg-text-right" >{c.uvFixed != null ? fmtMoney(c.uvFixed) : ''}</td><td className="lg-td lg-text-right" >{c.uvMiningFixed != null ? fmtMoney(c.uvMiningFixed) : ''}</td><td className="lg-td lg-text-right" >{c.assessments}</td></tr>)}
            {cats.categories.length === 0 && <tr><td className="lg-td" colSpan={7}>No ESL categories have been entered for this year.</td></tr>}
          </tbody>
        </table>
      )}
      {canConfig && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Code<input className="lg-input lg-esl-panel__input-w60-spaced" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input lg-esl-panel__input-w200-spaced" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="lg-label">Rate on GRV<input inputMode="decimal" className="lg-input lg-esl-panel__input-w100-spaced" value={f.grvRate} onChange={(e) => setF({ ...f, grvRate: e.target.value })} /></label>
          <label className="lg-label">Minimum<input inputMode="decimal" className="lg-input lg-esl-panel__input-w100-spaced" value={f.grvMinimum} onChange={(e) => setF({ ...f, grvMinimum: e.target.value })} /></label>
          <label className="lg-label">Maximum<input inputMode="decimal" className="lg-input lg-esl-panel__input-w100-spaced" value={f.grvMaximum} onChange={(e) => setF({ ...f, grvMaximum: e.target.value })} /></label>
          <label className="lg-label">UV rural<input inputMode="decimal" className="lg-input lg-esl-panel__input-w100-spaced" value={f.uvFixed} onChange={(e) => setF({ ...f, uvFixed: e.target.value })} /></label>
          <label className="lg-label">UV mining<input inputMode="decimal" className="lg-input lg-esl-panel__input-w100-spaced" value={f.uvMiningFixed} onChange={(e) => setF({ ...f, uvMiningFixed: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.saveEslCategory({ ...f, financialYearId: yearId }), `Category ${f.code} saved.`)}>Save the category</button>
        </div>
      )}
      {rep && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-esl-panel__caption-padded">ESL levy report, {rep.yearCode}</caption>
          <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last">Basis</th><th className="lg-th--last lg-text-right" >Properties</th><th className="lg-th--last lg-text-right" >GRV</th><th className="lg-th--last lg-text-right" >At minimum</th><th className="lg-th--last lg-text-right" >At maximum</th><th className="lg-th--last lg-text-right" >Raised</th><th className="lg-th--last lg-text-right" >Concessions</th><th className="lg-th--last lg-text-right" >Net</th></tr></thead>
          <tbody>
            {rep.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.category}</td><td className="lg-td lg-uppercase" >{r.basis}</td><td className="lg-td lg-text-right" >{r.assessments}</td><td className="lg-td lg-text-right" >{r.basis === 'grv' ? fmtMoney(r.grvTotal) : ''}</td><td className="lg-td lg-text-right" >{r.atMinimum}</td><td className="lg-td lg-text-right" >{r.atMaximum}</td><td className="lg-td lg-text-right" >{fmtMoney(r.raised)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.concessions)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.net)}</td></tr>)}
            {rep.rows.length === 0 && <tr><td className="lg-td" colSpan={9}>No ESL has been raised for this year.</td></tr>}
          </tbody>
        </table>
      )}
      {rem && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-esl-panel__caption-padded">Remittances to DFES. ESL payable now: {fmtMoney(rem.eslPayable)}</caption>
          <thead><tr><th className="lg-th--last">Quarter</th><th className="lg-th--last lg-text-right" >Raised</th><th className="lg-th--last lg-text-right" >Concessions</th><th className="lg-th--last lg-text-right" >Payable</th><th className="lg-th--last">Remitted</th><th className="lg-th--last lg-text-right" >Carried</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rem.quarters.map((q: any) => <tr key={q.quarter}><td className="lg-td">Q{q.quarter} <span className="lg-fs-sm lg-text-muted">{fmtDate(q.from)} to {fmtDate(q.to)}</span></td><td className="lg-td lg-text-right" >{fmtMoney(q.raised)}</td><td className="lg-td lg-text-right" >{fmtMoney(q.concessions)}</td><td className="lg-td lg-text-right" >{fmtMoney(q.payable)}</td><td className="lg-td">{q.remittedOn ? `${fmtMoney(q.remitted)} on ${fmtDate(q.remittedOn)}${q.reference ? `, ${q.reference}` : ''}` : 'Not yet'}</td><td className="lg-td lg-text-right" >{fmtMoney(q.payableCarried)}</td>
            <td className="lg-td">{canRemit && !q.remittedOn && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.remitEsl({ financialYearId: yearId, quarter: q.quarter, early: true }), `Quarter ${q.quarter} recorded as remitted.`)}>Record payment</button>}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

/* The WA instalment administration fee and interest for the year (M06 WP01.10):
   raised for every assessment on a plan that carries either, after the levy. */
export function InstalmentChargesPanel({ canRun }: { canRun: boolean }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!canRun) return null;
  return (
    <div className="lg-p-4 lg-mt-5 lg-esl-panel__box-bordered-rounded">
      <h3 className="lg-fs-lg lg-text-brand lg-esl-panel__heading-spaced">Instalment fee and interest</h3>
      <div className="lg-hint lg-mb-2" >For each assessment on an instalment plan with a fee or an interest rate (set on the plan under Rates setup): the fee on each instalment after the first, and interest on what is left after each due date. Running it again replaces what it raised before.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <button type="button" className="lg-btn" disabled={busy} onClick={async () => { setBusy(true); setErr(null); setMsg(null); try { const r = await api.raiseInstalmentCharges(); setMsg(`${r.assessments} assessments: ${fmtMoney(r.feesTotal)} in fees and ${fmtMoney(r.interestTotal)} in instalment interest.`); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }}>{busy ? 'Working…' : 'Raise instalment fees and interest'}</button>
      <span className="lg-fs-md lg-text-muted lg-ml-2">For the current year.</span>
    </div>
  );
}
