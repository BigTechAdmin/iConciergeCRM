import { useEffect, useState } from 'react';
import { api, fetchStatutory } from './api';
import { fmtMoney, cssVars, cssPx } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * STATUTORY AND MANAGEMENT REPORTS, AND FINANCE DASHBOARDS (M20)
 * Every figure drills down to its transactions.
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);
const fyStart = () => { const n = new Date(); return `${n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1}-07-01`; };
const REPORTS: Array<[string, string]> = [['list-of-payments', 'List of payments (r. 13)'], ['creditor-payments', 'Creditors payment listing'], ['sfa', 'Statement of Financial Activity'], ['nature-type', 'Income and expenditure by nature and type'],
  ['function-activity', 'By function and activity'], ['assets-by-function', 'Assets by function'], ['reserves', 'Reserves movements'], ['program', 'Program income and expenditure'], ['interest', 'Interest received by account']];
const openBlob = (b: Blob) => { const u = URL.createObjectURL(b); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); };
const saveBlob = (b: Blob, n: string) => { const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = n; a.click(); URL.revokeObjectURL(u); };

function Drill({ q, onClose }: { q: Record<string, string>; onClose: () => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stGet('drill', q).then(setD).catch((e: any) => setErr(e.message)); }, [JSON.stringify(q)]);
  return (
    <section className="lg-statutory-reports__drill-box-section">
      <h3 className="lg-statutory-reports__drill-h3">Transactions behind the figure</h3>{err && <div className="lg-err" role="alert">{err}</div>}
      {d && <table className="lg-table"><thead><tr><th className="lg-th">Date</th><th className="lg-th">Journal</th><th className="lg-th">Narration</th><th className="lg-th">Account</th><th className="lg-th">Cost centre</th><th className="lg-th">Debit</th><th className="lg-th">Credit</th></tr></thead>
        <tbody>{d.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.date}</td><td className="lg-td">{r.journal}</td><td className="lg-td">{r.narration}</td><td className="lg-td">{r.account} {r.accountName}</td><td className="lg-td">{r.costCentre}</td><td className="lg-td">{r.debit ? fmtMoney(r.debit) : ''}</td><td className="lg-td">{r.credit ? fmtMoney(r.credit) : ''}</td></tr>)}
          {!d.rows.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>No transactions.</td></tr>}</tbody></table>}
      <button type="button" className="lg-btn--ghost lg-mt-2" onClick={onClose}>Close</button>
    </section>
  );
}

export function StatutoryReportsPanel({ canEdit }: { canEdit: boolean }) {
  const [kind, setKind] = useState('sfa');
  const [from, setFrom] = useState(fyStart()); const [to, setTo] = useState(today()); const [period, setPeriod] = useState('');
  const [cc, setCc] = useState(''); const [prog, setProg] = useState('');
  const [rep, setRep] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [drill, setDrill] = useState<any>(null);
  const [set, setSet] = useState<any>(null);
  useEffect(() => { api.stGet('settings').then(setSet).catch(() => undefined); }, []);
  const q = (): Record<string, string> => ({ from, to, ...(period ? { period } : {}), ...(kind === 'program' ? (cc ? { costCentreId: cc } : prog ? { waProgram: prog } : {}) : {}) });
  const run = async () => { setErr(null); setDrill(null); try { setRep(await api.stGet(kind, q())); } catch (e: any) { setErr(e.message); setRep(null); } };
  useEffect(() => { setRep(null); if (kind !== 'program') run(); }, [kind]);
  const d = (extra: Record<string, string>) => setDrill({ from: kind === 'sfa' && rep ? rep.from : from, to: kind === 'sfa' && rep ? rep.to : to, ...extra });
  const L = (l: any) => <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-statutory-reports__l-btn" onClick={() => d(l.accounts?.length ? { accountIds: l.accounts.join(',') } : { nature: l.code })}>{l.label}</button>;
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {set?.unclassifiedAccounts > 0 && <div className="lg-mb-2 lg-statutory-reports__panel-panel">{set.unclassifiedAccounts} income or expense accounts have no nature or type, so they are left out of the statutory statements. Classify them under Reporting Classifications.</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}>{REPORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {kind === 'sfa' ? <label className="lg-label">To the end of month (1 = July)<input type="number" className="lg-input" value={period} onChange={(e) => setPeriod(e.target.value)} /></label> : kind !== 'reserves' && <>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
        {kind === 'program' && set && <><label className="lg-label">Cost centre (and those under it)<select className="lg-input" value={cc} onChange={(e) => { setCc(e.target.value); setProg(''); }}><option value="">Choose</option>{set.costCentres.map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></label>
          <label className="lg-label">or WA program<select className="lg-input" value={prog} onChange={(e) => { setProg(e.target.value); setCc(''); }}><option value="">Choose</option>{set.programs.map((p: any) => <option key={p.code} value={p.code}>{p.label}</option>)}</select></label></>}
        <button type="button" className="lg-btn" onClick={run}>Run</button>
        {kind === 'list-of-payments' && <><button type="button" className="lg-btn--ghost" onClick={() => fetchStatutory('list-of-payments.html', q()).then(openBlob).catch((e: any) => setErr(e.message))}>Print for Council</button><button type="button" className="lg-btn--ghost" onClick={() => fetchStatutory('list-of-payments.csv', q()).then((b) => saveBlob(b, `list-of-payments-${to}.csv`)).catch((e: any) => setErr(e.message))}>Export CSV</button></>}
        {kind === 'sfa' && <button type="button" className="lg-btn--ghost" onClick={() => fetchStatutory('sfa.html', q()).then(openBlob).catch((e: any) => setErr(e.message))}>Print</button>}
      </div>
      {rep && kind === 'list-of-payments' && rep.sections.map((s: any) => <section key={s.key} className="lg-statutory-reports__panel-box-section"><h3 className="lg-statutory-reports__drill-h3">{s.title}: {fmtMoney(s.total)}</h3>
        <table className="lg-table"><tbody>{s.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.date}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{r.payee || r.cardholder}</td><td className="lg-td">{[r.description, r.invoices && `Invoices ${r.invoices}`, r.cardholder && r.payee && `Cardholder ${r.cardholder}`].filter(Boolean).join('. ')}</td><td className="lg-td">{fmtMoney(r.amount)}</td></tr>)}</tbody></table></section>)}
      {rep && kind === 'list-of-payments' && <div className="lg-fw-700 lg-mt-2">Total of all payments {fmtMoney(rep.total)}</div>}
      {rep && kind === 'creditor-payments' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Creditor</th><th className="lg-th">Payments</th><th className="lg-th">Total</th><th className="lg-th">Detail</th></tr></thead>
        <tbody>{rep.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.creditorNumber} {r.name}</td><td className="lg-td">{r.payments}</td><td className="lg-td">{fmtMoney(r.total)}</td><td className="lg-td lg-fs-sm" >{r.detail.map((x: any) => `${String(x.date).slice(0, 10)} ${x.reference} ${fmtMoney(x.amount)}`).join('; ')}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td">Total</td><td className="lg-td">{rep.payments}</td><td className="lg-td">{fmtMoney(rep.total)}</td><td className="lg-td"></td></tr></tbody></table></section>}
      {rep && kind === 'sfa' && <section className="lg-statutory-reports__panel-box-section"><h3 className="lg-statutory-reports__drill-h3">{rep.financialYear}, to {rep.to}</h3>
        <table className="lg-table"><thead><tr><th className="lg-th"></th><th className="lg-th">Annual budget</th><th className="lg-th">YTD budget</th><th className="lg-th">YTD actual</th><th className="lg-th">Variance</th><th className="lg-th">%</th><th className="lg-th"></th></tr></thead>
          <tbody>{[['Revenue', rep.operating.revenue], ['Expenditure', rep.operating.expenditure], ['Non-cash amounts excluded', rep.operating.nonCash]].map(([t, rows]: any) => [<tr key={t}><td className="lg-td lg-fw-700" colSpan={7}>{t}</td></tr>, ...rows.map((l: any) => <tr key={t + l.code}><td className="lg-td">{L(l)}</td><td className="lg-td">{fmtMoney(l.annualBudget)}</td><td className="lg-td">{fmtMoney(l.ytdBudget)}</td><td className="lg-td">{fmtMoney(l.ytdActual)}</td><td className="lg-td">{fmtMoney(l.variance)}</td><td className="lg-td">{l.variancePct == null ? '' : `${l.variancePct}%`}</td><td className="lg-td lg-fw-700 lg-statutory-reports__panel-cell">{l.material ? 'Material' : ''}</td></tr>)])}
            <tr className="lg-fw-700"><td className="lg-td">Operating activities</td><td className="lg-td">{fmtMoney(rep.operating.totals.annualBudget)}</td><td className="lg-td">{fmtMoney(rep.operating.totals.ytdBudget)}</td><td className="lg-td">{fmtMoney(rep.operating.totals.ytdActual)}</td><td className="lg-td" colSpan={3}></td></tr>
            <tr><td className="lg-td">Investing activities</td><td className="lg-td" colSpan={2}></td><td className="lg-td">{fmtMoney(rep.investing.net)}</td><td className="lg-td" colSpan={3}></td></tr>
            <tr><td className="lg-td">Financing activities</td><td className="lg-td" colSpan={2}></td><td className="lg-td">{fmtMoney(rep.financing.net)}</td><td className="lg-td" colSpan={3}></td></tr>
            <tr className="lg-fw-700"><td className="lg-td">Surplus or deficit to date</td><td className="lg-td" colSpan={2}></td><td className="lg-td">{fmtMoney(rep.closingSurplus)}</td><td className="lg-td" colSpan={3}></td></tr></tbody></table></section>}
      {rep && kind === 'nature-type' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th"></th><th className="lg-th">Actual</th><th className="lg-th">Budget</th><th className="lg-th">Prior year</th></tr></thead>
        <tbody>{rep.rows.map((l: any) => <tr key={l.code}><td className="lg-td">{L(l)}</td><td className="lg-td">{fmtMoney(l.actual)}</td><td className="lg-td">{fmtMoney(l.budget)}</td><td className="lg-td">{fmtMoney(l.priorYear)}</td></tr>)}
          {[['Operating result', 'operating'], ['Net result', 'net']].map(([t, k]) => <tr key={k} className="lg-fw-700"><td className="lg-td">{t}</td><td className="lg-td">{fmtMoney(rep.totals.actual[k])}</td><td className="lg-td">{fmtMoney(rep.totals.budget[k])}</td><td className="lg-td">{fmtMoney(rep.totals.priorYear[k])}</td></tr>)}</tbody></table></section>}
      {rep && kind === 'function-activity' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Program</th><th className="lg-th">Operating income</th><th className="lg-th">Operating expenditure</th><th className="lg-th">Capital income</th><th className="lg-th">Capital expenditure</th><th className="lg-th">Assets</th></tr></thead>
        <tbody>{rep.rows.map((r: any) => <tr key={r.program}><td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-statutory-reports__l-btn" onClick={() => d({ program: r.program })}>{r.label}</button></td><td className="lg-td">{fmtMoney(r.operatingIncome)}</td><td className="lg-td">{fmtMoney(r.operatingExpenditure)}</td><td className="lg-td">{fmtMoney(r.capitalIncome)}</td><td className="lg-td">{fmtMoney(r.capitalExpenditure)}</td><td className="lg-td">{fmtMoney(r.assets)}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td">Total</td>{['operatingIncome', 'operatingExpenditure', 'capitalIncome', 'capitalExpenditure', 'assets'].map((k) => <td key={k} className="lg-td">{fmtMoney(rep.totals[k])}</td>)}</tr></tbody></table></section>}
      {rep && kind === 'assets-by-function' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Program</th><th className="lg-th">Class</th><th className="lg-th">Carrying amount</th><th className="lg-th">Depreciation</th></tr></thead>
        <tbody>{rep.byProgram.map((p: any) => [<tr key={p.program} className="lg-fw-700"><td className="lg-td">{p.label}</td><td className="lg-td"></td><td className="lg-td">{fmtMoney(p.carryingAmount)}</td><td className="lg-td">{fmtMoney(p.depreciation)}</td></tr>, ...p.classes.map((c: any) => <tr key={p.program + c.class}><td className="lg-td"></td><td className="lg-td">{c.class}</td><td className="lg-td">{fmtMoney(c.carryingAmount)}</td><td className="lg-td">{fmtMoney(c.depreciation)}</td></tr>)])}</tbody></table></section>}
      {rep && kind === 'reserves' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Reserve</th><th className="lg-th"></th><th className="lg-th">Opening</th><th className="lg-th">Transfers to</th><th className="lg-th">Transfers from</th><th className="lg-th">Closing</th></tr></thead>
        <tbody>{rep.rows.map((r: any) => ['actual', 'budget', 'priorYear'].map((k, i) => <tr key={r.id + k}><td className="lg-td">{i === 0 ? `${r.code} ${r.name}` : ''}</td><td className="lg-td">{({ actual: 'Actual', budget: 'Budget', priorYear: 'Prior year' } as any)[k]}</td><td className="lg-td">{fmtMoney(r[k].opening)}</td><td className="lg-td">{fmtMoney(r[k].transfersTo)}</td><td className="lg-td">{fmtMoney(r[k].transfersFrom)}</td><td className="lg-td">{fmtMoney(r[k].closing)}</td></tr>))}</tbody></table></section>}
      {rep && kind === 'program' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Actual</th><th className="lg-th">Budget for the period</th></tr></thead>
        <tbody>{rep.rows.map((r: any) => <tr key={r.accountId}><td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-statutory-reports__l-btn" onClick={() => d({ accountIds: r.accountId, ...(cc ? { costCentreId: cc } : {}) })}>{r.code} {r.name}</button></td><td className="lg-td">{fmtMoney(r.actual)}</td><td className="lg-td">{fmtMoney(r.budgetPeriod)}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td">Income {fmtMoney(rep.income)}, expenditure {fmtMoney(rep.expenditure)}</td><td className="lg-td">{fmtMoney(rep.net)}</td><td className="lg-td"></td></tr></tbody></table></section>}
      {rep && kind === 'interest' && <section className="lg-statutory-reports__panel-box-section"><table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Interest received</th></tr></thead>
        <tbody>{rep.rows.map((r: any) => <tr key={r.accountId}><td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-statutory-reports__l-btn" onClick={() => d({ accountIds: r.accountId })}>{r.code} {r.name}</button></td><td className="lg-td">{fmtMoney(r.amount)}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td">Total</td><td className="lg-td">{fmtMoney(rep.total)}</td></tr></tbody></table></section>}
      {drill && <Drill q={drill} onClose={() => setDrill(null)} />}
      {canEdit && set && <Classifications set={set} onSaved={setSet} />}
    </div>
  );
}

function Classifications({ set, onSaved }: { set: any; onSaved: (s: any) => void }) {
  const [open, setOpen] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [acc, setAcc] = useState<Record<string, string>>({}); const [cc, setCc] = useState<Record<string, string>>({});
  const [pct, setPct] = useState(String(set.materialVariancePercent)); const [amt, setAmt] = useState(String(set.materialVarianceAmount));
  const save = () => api.stPut('settings', { materialVariancePercent: Number(pct), materialVarianceAmount: Number(amt), accounts: Object.entries(acc).map(([id, waNature]) => ({ id, waNature })), costCentres: Object.entries(cc).map(([id, waProgram]) => ({ id, waProgram })) }).then((s: any) => { onSaved(s); setOpen(false); }).catch((e: any) => setErr(e.message));
  if (!open) return <button type="button" className="lg-btn--ghost lg-mt-4" onClick={() => setOpen(true)}>Reporting classifications and thresholds</button>;
  return (
    <section className="lg-statutory-reports__panel-box-section"><h3 className="lg-statutory-reports__drill-h3">Reporting classifications</h3>{err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2"><label className="lg-label">Material variance %<input type="number" className="lg-input" value={pct} onChange={(e) => setPct(e.target.value)} /></label><label className="lg-label">and at least $<input type="number" className="lg-input" value={amt} onChange={(e) => setAmt(e.target.value)} /></label></div>
      <table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Nature or type</th></tr></thead><tbody>{set.accounts.map((a: any) => <tr key={a.id}><td className="lg-td">{a.code} {a.name}</td><td className="lg-td"><select className="lg-input" value={acc[a.id] ?? a.waNature ?? ''} onChange={(e) => setAcc({ ...acc, [a.id]: e.target.value })}><option value="">Not classified</option>{set.natures.map((n: any) => <option key={n.code} value={n.code}>{n.label}</option>)}</select></td></tr>)}</tbody></table>
      <table className="lg-table lg-mt-3" ><thead><tr><th className="lg-th">Cost centre</th><th className="lg-th">WA program</th></tr></thead><tbody>{set.costCentres.map((c: any) => <tr key={c.id}><td className="lg-td">{c.code} {c.name}</td><td className="lg-td"><select className="lg-input" value={cc[c.id] ?? c.waProgram ?? ''} onChange={(e) => setCc({ ...cc, [c.id]: e.target.value })}><option value="">Not assigned</option>{set.programs.map((p: any) => <option key={p.code} value={p.code}>{p.label}</option>)}</select></td></tr>)}</tbody></table>
      <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setOpen(false)}>Cancel</button></div>
    </section>
  );
}

export function FinanceDashboardsPanel() {
  const [list, setList] = useState<any[]>([]); const [measures, setMeasures] = useState<any[]>([]); const [sel, setSel] = useState(''); const [d, setD] = useState<any>(null);
  const [ed, setEd] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [drill, setDrill] = useState<any>(null);
  const load = () => api.stGet('dashboards').then((l: any[]) => { setList(l); if (!sel && l[0]) setSel(l[0].id); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.stGet('measures').then(setMeasures).catch(() => undefined); }, []);
  useEffect(() => { if (sel) api.stGet(`dashboards/${sel}`).then(setD).catch((e: any) => setErr(e.message)); }, [sel]);
  const mine = list.find((x) => x.id === sel)?.mine;
  return (
    <div>{err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Dashboard<select className="lg-input" value={sel} onChange={(e) => setSel(e.target.value)}>{list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.mine ? '' : ` (shared by ${x.owner})`}</option>)}</select></label>
        <button type="button" className="lg-btn--ghost" onClick={() => setEd({ name: '', isShared: false, tiles: [{ measure: measures[0]?.code || '', chart: 'number' }] })}>Build a dashboard</button>
        {mine && d && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ id: d.id, name: d.name, isShared: list.find((x) => x.id === sel)?.isShared, tiles: d.tiles.map((t: any) => ({ measure: t.code, label: t.label, chart: t.chart })) })}>Change it</button>}
      </div>
      {ed && <section className="lg-statutory-reports__panel-box-section"><label className="lg-label">Name<input className="lg-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></label>
        {ed.tiles.map((t: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Measure<select className="lg-input" value={t.measure} onChange={(e) => { const n = [...ed.tiles]; n[i] = { ...t, measure: e.target.value }; setEd({ ...ed, tiles: n }); }}>{measures.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select></label>
          <label className="lg-label">Label<input className="lg-input" value={t.label || ''} onChange={(e) => { const n = [...ed.tiles]; n[i] = { ...t, label: e.target.value }; setEd({ ...ed, tiles: n }); }} /></label>
          <label className="lg-label">Show<select className="lg-input" value={t.chart} onChange={(e) => { const n = [...ed.tiles]; n[i] = { ...t, chart: e.target.value }; setEd({ ...ed, tiles: n }); }}><option value="number">The figure</option><option value="monthly">Month by month</option></select></label>
          <button type="button" className="lg-btn--ghost lg-statutory-reports__finance-dashboards-panel-btn" onClick={() => setEd({ ...ed, tiles: ed.tiles.filter((_: any, j: number) => j !== i) })}>Remove</button></div>)}
        <button type="button" className="lg-btn--ghost" onClick={() => setEd({ ...ed, tiles: [...ed.tiles, { measure: measures[0]?.code || '', chart: 'number' }] })}>Add a tile</button>
        <label className="lg-label lg-gap-2 lg-items-center lg-statutory-reports__label-i1"><input type="checkbox" checked={!!ed.isShared} onChange={(e) => setEd({ ...ed, isShared: e.target.checked })} /> Share with other finance officers</label>
        <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={() => api.stPost('dashboards', ed).then((r: any) => { setEd(null); load(); setSel(r.id); api.stGet(`dashboards/${r.id}`).then(setD); }).catch((e: any) => setErr(e.message))}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div></section>}
      {d && <div className="lg-grid lg-gap-3 lg-mt-4 lg-statutory-reports__div-i2">
        {d.tiles.map((t: any, i: number) => <button key={i} type="button" onClick={() => setDrill(t.drill)} className="lg-text-left lg-p-4 lg-pointer lg-statutory-reports__finance-dashboards-panel-btn-2">
          <div className="lg-text-muted lg-fs-sm">{t.label}</div><div className="lg-fs-2xl lg-fw-700 lg-text-brand">{fmtMoney(t.value)}</div>
          {t.chart === 'monthly' && t.monthly.length > 0 && <div className="lg-flex lg-items-end lg-gap-1 lg-mt-2 lg-statutory-reports__finance-dashboards-panel-h-40" aria-label={`${t.label} month by month`}>{(() => { const mx = Math.max(...t.monthly.map((m: any) => Math.abs(m.value)), 1); return t.monthly.map((m: any) => <div key={m.month} title={`${m.month}: ${fmtMoney(m.value)}`} className="lg-flex-1 lg-statutory-reports__finance-dashboards-panel-box lg-statutory-reports__div-i3" style={cssVars({ '--lg-statutory-reports-i3-height': cssPx(`${Math.max(4, Math.abs(m.value) / mx * 40)}px`) })} />); })()}</div>}
          <div className="lg-fs-xs lg-text-muted lg-mt-2">Select to see the transactions</div></button>)}
      </div>}
      {drill && <Drill q={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}
