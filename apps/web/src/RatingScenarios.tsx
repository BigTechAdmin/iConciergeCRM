import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch4.css';

/* =============================================================================
 * RATING SCENARIOS (M06 WP01.05, WP01.06)
 *
 * Saved scenarios of the rating configuration, each worked out assessment by
 * assessment against the live configuration: the yield by category and charge,
 * the minimums it catches, how many ratepayers go up by how much, how the yield
 * moves as one variable moves, and the years ahead for the long-term plan. The
 * chosen one is applied to a year's configuration for billing.
 * ========================================================================== */
const BASES: [string, string][] = [['', 'Rateable value'], ['grv', 'GRV'], ['uv', 'UV'], ['land_value', 'Land value'], ['site_value', 'Site value'], ['civ', 'Capital improved value']];

export function RatingScenariosPanel({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [list, setList] = useState<any[]>([]);
  const [years, setYears] = useState<any[]>([]);
  const [sel, setSel] = useState<any>(null);
  const [res, setRes] = useState<any>(null);
  const [sens, setSens] = useState<any>(null);
  const [proj, setProj] = useState<any>(null);
  const [name, setName] = useState('');
  const [yearId, setYearId] = useState('');
  const [fromYearId, setFromYearId] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadList = () => api.scenarios().then(setList).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { loadList(); api.rateYears().then((y: any[]) => { setYears(y); const cur = y.find((x) => x.isCurrent) || y[0]; if (cur) { setYearId(cur.id); setFromYearId(cur.id); } }).catch(() => undefined); }, []);
  const open = async (id: string) => {
    setErr(null); setSens(null); setProj(null);
    try { const s = await api.scenario(id); setSel(s); setRes(await api.scenarioResults(id)); } catch (e: any) { setErr(e.message || String(e)); }
  };
  const run = async (fn: () => Promise<any>, ok?: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); if (ok) setMsg(ok(r)); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  const setLine = (i: number, k: string, v: any) => setSel((s: any) => ({ ...s, lines: s.lines.map((l: any, j: number) => (j === i ? { ...l, [k]: v, _dirty: true } : l)) }));
  const save = async () => {
    const r = await run(() => api.saveScenario(sel.id, { name: sel.name, valuationGrowthPct: sel.valuationGrowthPct, yearlyIncreasePct: sel.yearlyIncreasePct, assessmentGrowthPct: sel.assessmentGrowthPct, projectionYears: sel.projectionYears,
      lines: sel.lines.filter((l: any) => l._dirty).map((l: any) => ({ id: l.id, valueBasis: l.valueBasis ?? '', rateInDollar: l.rateInDollar, minimumAmount: l.minimumAmount, baseAmount: l.baseAmount, fixedAmount: l.fixedAmount })) }), () => 'Saved and worked out again.');
    if (r) { await open(sel.id); loadList(); }
  };
  const readOnly = !canEdit || sel?.status === 'applied';
  return (
    <div className="lg-p-4 lg-mt-5 lg-rating-scenarios__panel-card">
      <h3 className="lg-fs-lg lg-text-brand lg-rating-scenarios__panel-heading">Rating scenarios</h3>
      <div className="lg-hint lg-mb-3" >Each scenario is worked out assessment by assessment, as the levy would, on GRV, UV or the rateable value as each line says, with minimums applied where they are higher. Apply the chosen one to a year not yet levied and it becomes that year's rating configuration.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mb-3">
          <label className="lg-label">New scenario<input className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: 4% increase, minimum $1,250" /></label>
          <label className="lg-label">For the year<select className="lg-input" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
          <label className="lg-label">Starting from the configuration of<select className="lg-input" value={fromYearId} onChange={(e) => setFromYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await run(() => api.newScenario({ name, financialYearId: yearId, fromYearId }), () => 'Scenario made.'); if (r) { setName(''); await loadList(); open(r.id); } }}>Make the scenario</button>
        </div>
      )}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Scenario</th><th className="lg-th--last">Year</th><th className="lg-th--last">Status</th><th className="lg-th--last">Changed</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {list.map((s) => <tr key={s.id}><td className="lg-td lg-fw-600" >{s.name}</td><td className="lg-td">{s.yearCode}</td><td className="lg-td lg-capitalize" >{s.status}</td><td className="lg-td">{fmtDate(s.updatedAt)}</td>
            <td className="lg-td lg-nowrap" ><button type="button" className="lg-btn--ghost" onClick={() => open(s.id)}>Open</button>{canEdit && <> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await run(() => api.newScenario({ name: `${s.name} (copy)`, copyOf: s.id })); if (r) { await loadList(); open(r.id); } }}>Copy</button></>}{canEdit && s.status === 'draft' && <> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { await run(() => api.archiveScenario(s.id), () => 'Put away.'); loadList(); if (sel?.id === s.id) { setSel(null); setRes(null); } }}>Put away</button></>}</td></tr>)}
          {list.length === 0 && <tr><td className="lg-td" colSpan={5}>No scenario has been made yet.</td></tr>}
        </tbody>
      </table>
      {sel && (
        <div className="lg-mt-4">
          <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
            <label className="lg-label">Name<input className="lg-input" value={sel.name} readOnly={readOnly} onChange={(e) => setSel({ ...sel, name: e.target.value })} /></label>
            <label className="lg-label">Valuation growth %<input inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={sel.valuationGrowthPct} readOnly={readOnly} onChange={(e) => setSel({ ...sel, valuationGrowthPct: e.target.value })} /></label>
            <label className="lg-label">Yearly rate increase %<input inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={sel.yearlyIncreasePct} readOnly={readOnly} onChange={(e) => setSel({ ...sel, yearlyIncreasePct: e.target.value })} /></label>
            <label className="lg-label">Assessment growth %<input inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={sel.assessmentGrowthPct} readOnly={readOnly} onChange={(e) => setSel({ ...sel, assessmentGrowthPct: e.target.value })} /></label>
            <label className="lg-label">Years to project<input inputMode="numeric" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={sel.projectionYears} readOnly={readOnly} onChange={(e) => setSel({ ...sel, projectionYears: e.target.value })} /></label>
          </div>
          <table className="lg-table lg-mt-2" >
            <caption className="lg-text-left lg-fs-md lg-fw-600 lg-rating-scenarios__panel-caption">{sel.name}, {sel.yearCode}{sel.status === 'applied' ? `, applied ${fmtDate(sel.appliedAt)}` : ''}</caption>
            <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last">Charge</th><th className="lg-th--last">Valued on</th><th className="lg-th--last">Rate in $</th><th className="lg-th--last">Minimum</th><th className="lg-th--last">Base</th><th className="lg-th--last">Fixed</th></tr></thead>
            <tbody>{sel.lines.map((l: any, i: number) => {
              const lbl = `${l.categoryName}, ${l.chargeName}${l.zoneName ? `, ${l.zoneName}` : ''}`;
              return (<tr key={l.id}><td className="lg-td">{l.categoryName}{l.zoneName ? <div className="lg-fs-sm lg-text-muted">{l.zoneName}</div> : null}</td><td className="lg-td">{l.chargeName}</td>
                <td className="lg-td"><select aria-label={`${lbl}, valued on`} className="lg-input lg-mb-0" value={l.valueBasis || ''} disabled={readOnly} onChange={(e) => setLine(i, 'valueBasis', e.target.value)}>{BASES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td className="lg-td"><input aria-label={`${lbl}, rate in the dollar`} inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={l.rateInDollar ?? ''} readOnly={readOnly} onChange={(e) => setLine(i, 'rateInDollar', e.target.value)} /></td>
                <td className="lg-td"><input aria-label={`${lbl}, minimum`} inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={l.minimumAmount ?? ''} readOnly={readOnly} onChange={(e) => setLine(i, 'minimumAmount', e.target.value)} /></td>
                <td className="lg-td"><input aria-label={`${lbl}, base amount`} inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={l.baseAmount ?? ''} readOnly={readOnly} onChange={(e) => setLine(i, 'baseAmount', e.target.value)} /></td>
                <td className="lg-td"><input aria-label={`${lbl}, fixed charge`} inputMode="decimal" className="lg-input lg-mb-0 lg-rating-scenarios__w96" value={l.fixedAmount ?? ''} readOnly={readOnly} onChange={(e) => setLine(i, 'fixedAmount', e.target.value)} /></td></tr>);
            })}</tbody>
          </table>
          <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
            {!readOnly && <button type="button" className="lg-btn" disabled={busy} onClick={save}>Save and work it out</button>}
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => run(async () => { const [a, b, c] = await Promise.all([api.scenarioSensitivity(sel.id, 'rate'), api.scenarioSensitivity(sel.id, 'minimum'), api.scenarioSensitivity(sel.id, 'valuation')]); setSens({ rate: a, minimum: b, valuation: c }); })}>Sensitivity</button>
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => run(async () => setProj(await api.scenarioProjection(sel.id)))}>Years ahead</button>
            {canConfig && sel.status === 'draft' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await run(() => api.applyScenario(sel.id), (x) => `Applied: ${x.applied} lines are now the ${x.yearCode} rating configuration.`); if (r) { open(sel.id); loadList(); } }}>Apply to {sel.yearCode} billing</button>}
          </div>
          {res && (
            <>
              <p className="lg-fs-md lg-rating-scenarios__panel-para">{res.assessments} assessments. Current yield <b>{fmtMoney(res.currentTotal)}</b>, modelled <b>{fmtMoney(res.modelledTotal)}</b>, a change of <b>{fmtMoney(res.change)}</b>{res.changePct != null ? ` (${res.changePct}%)` : ''}. Rates go down for {res.distribution.down}, stay the same for {res.distribution.same}, rise up to 5% for {res.distribution.upTo5}, 5 to 10% for {res.distribution.upTo10} and more than 10% for {res.distribution.over10}.</p>
              <table className="lg-table">
                <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last">Charge</th><th className="lg-th--last lg-text-right" >Assessments</th><th className="lg-th--last lg-text-right" >On minimum</th><th className="lg-th--last lg-text-right" >Current</th><th className="lg-th--last lg-text-right" >Modelled</th><th className="lg-th--last lg-text-right" >Change</th></tr></thead>
                <tbody>{res.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.categoryName}</td><td className="lg-td">{r.chargeName}</td><td className="lg-td lg-text-right" >{r.assessments}</td><td className="lg-td lg-text-right" >{r.atMinimum}</td><td className="lg-td lg-text-right" >{fmtMoney(r.currentYield)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.modelledYield)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.change)}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {sens && (
            <table className="lg-table lg-mt-3" >
              <caption className="lg-text-left lg-fs-md lg-fw-600 lg-rating-scenarios__panel-caption">Sensitivity: the yield as each one moves</caption>
              <thead><tr><th className="lg-th--last">Change</th><th className="lg-th--last lg-text-right" >Rate in the dollar</th><th className="lg-th--last lg-text-right" >Minimums</th><th className="lg-th--last lg-text-right" >Valuations</th></tr></thead>
              <tbody>{sens.rate.steps.map((st: any, i: number) => <tr key={st.step}><td className="lg-td">{st.step > 0 ? '+' : ''}{st.step}%</td><td className="lg-td lg-text-right" >{fmtMoney(st.yield)}</td><td className="lg-td lg-text-right" >{fmtMoney(sens.minimum.steps[i]?.yield)}</td><td className="lg-td lg-text-right" >{fmtMoney(sens.valuation.steps[i]?.yield)}</td></tr>)}</tbody>
            </table>
          )}
          {proj && (
            <table className="lg-table lg-mt-3" >
              <caption className="lg-text-left lg-fs-md lg-fw-600 lg-rating-scenarios__panel-caption">Years ahead, at {proj.assumptions.yearlyIncreasePct}% a year and {proj.assumptions.assessmentGrowthPct}% more assessments</caption>
              <thead><tr><th className="lg-th--last">Year</th><th className="lg-th--last lg-text-right" >Rate yield</th></tr></thead>
              <tbody>{proj.years.map((y: any) => <tr key={y.year}><td className="lg-td">{y.year}</td><td className="lg-td lg-text-right" >{fmtMoney(y.yield)}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
