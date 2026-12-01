import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { Panel } from './RatesFunctions';
import './styles/screens/batch1.css';

const pct = (v: any) => v == null ? '—' : `${Number(v).toFixed(2)}%`;

/** Special Schedule 1 (permissible income) + SPFS (business-activity statements). */
export function StatutorySchedules() {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [ss1, setSs1] = useState<any>(null);
  const [spfs, setSpfs] = useState<any>(null);
  /* Every load here used to end in `.catch(() => {})`, so a refused or broken
     load drew the panel with both tables simply absent. A statutory return that
     silently shows nothing is worse than one that shows an error: the reader
     cannot tell "you may not see this" from "the council levied nothing". */
  const [err, setErr] = useState<string | null>(null);
  const fail = (e: any) => setErr(e?.message || String(e));
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch(fail); }, []);
  useEffect(() => {
    const q = yearId || undefined;
    setErr(null);
    api.stmtSs1(q).then(setSs1).catch((e) => { setSs1(null); fail(e); });
    api.stmtSpfs(q).then(setSpfs).catch((e) => { setSpfs(null); fail(e); });
  }, [yearId]);
  const Row = ({ l, v, bold, sign }: { l: string; v: any; bold?: boolean; sign?: string }) => (
    <tr className={`${((bold)) ? 'lg-statutory-schedule-panels__tr-i4--v1a' : ''}`}><td className="lg-td">{l}</td><td className="lg-td lg-text-right" >{sign || ''}{fmtMoney(v)}</td></tr>
  );
  return (
    <Panel title="Special Schedule 1 & Special Purpose Financial Statements" blurb="Special Schedule 1 reconciles the general rates actually levied to the IPART-permissible general income (last year's permissible income grown by the rate peg and any special variation, plus adjustments). The SPFS present a special-purpose income statement for each declared business activity (Water, Sewer, Domestic Waste) from the fund-tagged ledger, with the National Competition Policy notional income-tax adjustment.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4">
        <select aria-label="Financial year" className="lg-input lg-mb-0 lg-statutory-schedule-panels__select-max-w160" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
      </div>
      {ss1 && (
        <div className="lg-mb-6 lg-statutory-schedule-panels__box-max-w560">
          <div className="lg-group-head">Special Schedule 1 — Permissible income for general rates</div>
          <table className="lg-table"><tbody>
            <Row l="Notional general income (prior year)" v={ss1.notionalPrior} />
            {ss1.valuationAdjustment ? <Row l="Adjustment for valuation changes" v={ss1.valuationAdjustment} sign="+ " /> : null}
            <Row l={`Rate peg (${pct(ss1.ratePegPercent)})`} v={ss1.pegAmount} sign="+ " />
            {ss1.specialVariationAmount ? <Row l={`Special variation (${pct(ss1.specialVariationPct)})`} v={ss1.specialVariationAmount} sign="+ " /> : null}
            {ss1.crownLandAdjustment ? <Row l="Crown land adjustment" v={ss1.crownLandAdjustment} sign="+ " /> : null}
            {ss1.catchUp ? <Row l="Catch-up of unused permissible income" v={ss1.catchUp} sign="+ " /> : null}
            {ss1.excessBroughtForward ? <Row l="Less excess carried forward from last year" v={ss1.excessBroughtForward} sign="− " /> : null}
            {ss1.priorYearAdjustment ? <Row l="Prior year adjustments" v={ss1.priorYearAdjustment} sign="+ " /> : null}
            {ss1.valuationObjections ? <Row l="Less valuation objections claimed last year" v={ss1.valuationObjections} sign="− " /> : null}
            {ss1.expiringVariation ? <Row l="Less expiring special variation" v={ss1.expiringVariation} sign="− " /> : null}
            <Row l="Permissible general income" v={ss1.permissibleIncome} bold />
            <Row l="Actual general rates income" v={ss1.actualGeneralIncome} />
            <tr className={`lg-fw-700 ${(ss1.withinLimit) ? 'lg-statutory-schedule-panels__tr-i1--v1a' : 'lg-statutory-schedule-panels__tr-i1--v1b'}`}><td className="lg-td">Variance {ss1.withinLimit ? '(within permissible)' : '(EXCEEDS permissible — review)'}</td><td className="lg-td lg-text-right" >{fmtMoney(ss1.variance)}</td></tr>
          </tbody></table>
          {ss1.carryForward && (ss1.carryForward.catchUp > 0 || ss1.carryForward.excess > 0) && (
            <div className="lg-fs-md lg-mt-2">{ss1.carryForward.excess > 0 ? `Carry forward to next year: an excess of ${fmtMoney(ss1.carryForward.excess)}, to be deducted.` : `Carry forward to next year: ${fmtMoney(ss1.carryForward.catchUp)} of income not taken, available as a catch-up.`}</div>
          )}
          <PermissibleInputs ss1={ss1} yearId={yearId} onSaved={setSs1} />
        </div>
      )}
      {spfs && (
        <div>
          <div className="lg-group-head">Special Purpose Financial Statements — business activities</div>
          <table className="lg-table">
            <thead><tr>{['Business activity', 'Income', 'Expenses', 'Surplus before tax', 'Notional tax', 'Surplus after tax', 'Return on assets'].map((h) => <th key={h} className={`lg-th--last ${(h === 'Business activity') ? 'lg-statutory-schedule-panels__th-i2--v1a' : 'lg-statutory-schedule-panels__th-i2--v1b'}`}>{h}</th>)}</tr></thead>
            <tbody>{spfs.businesses.map((b: any) => (
              <tr key={b.fund} className={`${(b.hasActivity) ? 'lg-statutory-schedule-panels__tr-i3--v1a' : 'lg-statutory-schedule-panels__tr-i3--v1b'}`}>
                <td className="lg-td">{b.name}{!b.hasActivity && <span className="lg-text-muted lg-fs-xs"> · no activity</span>}</td>
                <td className="lg-td lg-text-right" >{fmtMoney(b.income)}</td>
                <td className="lg-td lg-text-right" >{fmtMoney(b.expenses)}</td>
                <td className="lg-td lg-text-right lg-fw-600" >{fmtMoney(b.surplusBeforeTax)}</td>
                <td className="lg-td lg-text-right" >{fmtMoney(b.notionalIncomeTax)}</td>
                <td className="lg-td lg-text-right" >{fmtMoney(b.surplusAfterTax)}</td>
                <td className="lg-td lg-text-right" >{b.returnOnAssetsPct == null ? '—' : pct(b.returnOnAssetsPct)}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="lg-hint lg-mt-2" >Notional income tax at {pct(spfs.notionalTaxRatePct)} (National Competition Policy). Figures come from the fund-tagged general ledger — activities with no fund-tagged transactions show nil.</div>
        </div>
      )}
    </Panel>
  );
}

/** ML-07: the figures only the council knows, for the full IPART framework. */
function PermissibleInputs({ ss1, yearId, onSaved }: { ss1: any; yearId: string; onSaved: (v: any) => void }) {
  const [f, setF] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const FIELDS: Array<[string, string]> = [
    ['notionalPrior', 'Notional general income, prior year'], ['valuationAdjustment', 'Adjustment for valuation changes'],
    ['specialVariationPct', 'Special variation (%)'], ['crownLandAdjustment', 'Crown land adjustment'], ['catchUp', 'Catch-up from last year'],
    ['excessBroughtForward', 'Excess carried forward from last year'], ['priorYearAdjustment', 'Prior year adjustments'],
    ['valuationObjections', 'Valuation objections claimed last year'], ['expiringVariation', 'Expiring special variation'],
  ];
  const save = async () => { setErr(null); try { onSaved(await api.stmtSavePermissible({ ...f, yearId })); setF(null); } catch (e: any) { setErr(e?.message || String(e)); } };
  if (!f) return <button type="button" className="lg-btn lg-btn--ghost lg-mt-3" onClick={() => setF(Object.fromEntries(FIELDS.map(([k]) => [k, ss1[k] ?? 0])))}>Enter the council's figures for this schedule</button>;
  return (
    <div className="lg-rx-form lg-mt-3">
      {err && <div className="lg-err lg-rx-form__wide" role="alert">{err}</div>}
      {FIELDS.map(([k, l]) => <label key={k} className="lg-label">{l}<input className="lg-input" inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
      <div className="lg-rx-form__wide lg-fs-sm lg-text-muted">Enter amounts as positive figures: the schedule adds or deducts each one. Figures left at nil change nothing.</div>
      <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setF(null)}>Cancel</button></div>
    </div>
  );
}
