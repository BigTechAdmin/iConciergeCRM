import { useEffect, useState } from 'react';
import { api } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * ASSET REGISTER AND FLEET REPORTS (M14)
 * ========================================================================== */
const fyStart = () => { const n = new Date(); return `${n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);
/* readCsvFile, not readAsText: the infrastructure register's export may not be UTF-8. */
const readFile = async (f: File) => (await readCsvFile(f)).text;

export function AssetReportsPanel({ canEdit }: { canEdit: boolean }) {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [kind, setKind] = useState('movement');
  const [rep, setRep] = useState<any>(null);
  const [classId, setClassId] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [imp, setImp] = useState<any>(null);
  const run = async (k = kind, cid = classId) => {
    setErr(null);
    try {
      setRep(k === 'movement' ? await api.assetMovement({ from, to, detail: 'true' }) : k === 'dep' ? await api.assetDepByType({ from, to }) : k === 'forecast' ? await api.assetForecast({ from: to }) : await api.assetRegisterByClass(cid ? { classId: cid } : {}));
    } catch (e: any) { setErr(e.message); setRep(null); }
  };
  useEffect(() => { run().catch(() => undefined); }, [kind]);
  const M = ['opening', 'additions', 'openingLoaded', 'revaluations', 'depreciation', 'impairment', 'disposals', 'closing'];
  const ML: Record<string, string> = { opening: 'Opening', additions: 'Additions', openingLoaded: 'Loaded', revaluations: 'Revaluations', depreciation: 'Depreciation', impairment: 'Impairment', disposals: 'Disposals', closing: 'Closing' };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setRep(null); }}>
          <option value="movement">Movements by asset type</option><option value="dep">Depreciation expense by asset type</option><option value="forecast">Twelve-month depreciation forecast</option><option value="class">Register by class</option></select></label>
        {kind !== 'class' && kind !== 'forecast' && <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        {kind !== 'class' && <label className="lg-label">{kind === 'forecast' ? 'Starting the month of' : 'To'}<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>}
        <button type="button" className="lg-btn" onClick={() => run()}>Run</button>
      </div>
      {rep && kind === 'movement' && <div className="lg-asset-reports__panel-box-box">
        <h3 className="lg-asset-reports__panel-h3">Carrying amount {rep.from} to {rep.to}</h3>
        <table className="lg-table"><thead><tr><th className="lg-th--last">Asset type</th><th className="lg-th--last">Assets</th>{M.map((k) => <th key={k} className="lg-th--last">{ML[k]}</th>)}</tr></thead>
          <tbody>{rep.classes.map((c: any) => <tr key={c.classCode}><td className="lg-td">{c.class}</td><td className="lg-td">{c.assets}</td>{M.map((k) => <td key={k} className="lg-td">{fmtMoney(c[k])}</td>)}</tr>)}
            <tr><td className="lg-td"><strong>Total</strong></td><td className="lg-td"></td>{M.map((k) => <td key={k} className="lg-td"><strong>{fmtMoney(rep.totals[k])}</strong></td>)}</tr></tbody></table>
        <details className="lg-mt-2"><summary>Each asset</summary>
          <table className="lg-table"><thead><tr><th className="lg-th--last">Asset</th><th className="lg-th--last">Type</th>{M.map((k) => <th key={k} className="lg-th--last">{ML[k]}</th>)}</tr></thead>
            <tbody>{(rep.assets || []).map((a: any) => <tr key={a.id}><td className="lg-td">{a.assetNumber} {a.name}</td><td className="lg-td">{a.class}</td>{M.map((k) => <td key={k} className="lg-td">{fmtMoney(a[k])}</td>)}</tr>)}</tbody></table></details>
      </div>}
      {rep && kind === 'dep' && <div className="lg-asset-reports__panel-box-box">
        <table className="lg-table"><thead><tr>{['Asset type', 'Assets', 'Depreciation'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.classCode}><td className="lg-td">{r.class}</td><td className="lg-td">{r.assets}</td><td className="lg-td">{fmtMoney(r.depreciation)}</td></tr>)}
            <tr><td className="lg-td"><strong>Total</strong></td><td className="lg-td"></td><td className="lg-td"><strong>{fmtMoney(rep.total)}</strong></td></tr></tbody></table>
      </div>}
      {rep && kind === 'forecast' && <div className="lg-asset-reports__panel-box-box-2">
        <table className="lg-table"><thead><tr><th className="lg-th--last">Asset type</th>{rep.months.map((m: string) => <th key={m} className="lg-th--last">{m}</th>)}<th className="lg-th--last">Year</th></tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.classCode}><td className="lg-td">{r.class}</td>{r.months.map((v: number, i: number) => <td key={i} className="lg-td">{fmtMoney(v)}</td>)}<td className="lg-td">{fmtMoney(r.total)}</td></tr>)}
            <tr><td className="lg-td"><strong>Total</strong></td>{rep.monthTotals.map((v: number, i: number) => <td key={i} className="lg-td"><strong>{fmtMoney(v)}</strong></td>)}<td className="lg-td"><strong>{fmtMoney(rep.total)}</strong></td></tr></tbody></table>
      </div>}
      {rep && kind === 'class' && <div className="lg-asset-reports__panel-box-box">
        <table className="lg-table"><thead><tr>{['Class', 'Assets', 'Cost', 'Accumulated depreciation', 'Carrying', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.classes.map((c: any) => <tr key={c.id}><td className="lg-td">{c.code} {c.name}</td><td className="lg-td">{c.assets}</td><td className="lg-td">{fmtMoney(c.cost)}</td><td className="lg-td">{fmtMoney(c.accum)}</td><td className="lg-td">{fmtMoney(c.carrying)}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => { setClassId(c.id); run('class', c.id); }}>Assets</button></td></tr>)}</tbody></table>
        {rep.assets && <table className="lg-table lg-mt-2" ><thead><tr>{['Asset', 'Method', 'Rate a year', 'Remaining life (years)', 'Cost', 'Accumulated', 'Carrying'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.assets.map((a: any) => <tr key={a.id}><td className="lg-td">{a.assetNumber} {a.name}</td><td className="lg-td">{String(a.method).replace('_', ' ')}</td><td className="lg-td">{a.rate != null ? `${(Number(a.rate) * 100).toFixed(2)}%` : ''}</td><td className="lg-td">{a.remainingLifeYears ?? ''}</td><td className="lg-td">{fmtMoney(a.cost)}</td><td className="lg-td">{fmtMoney(a.accum)}</td><td className="lg-td">{fmtMoney(a.carrying)}</td></tr>)}</tbody></table>}
      </div>}
      {canEdit && <div className="lg-asset-reports__panel-box-box">
        <h3 className="lg-asset-reports__panel-h3">Import from the infrastructure register</h3>
        <p className="lg-fs-md lg-asset-reports__panel-para">A CSV from Asset Vision or another register, one row per action: add, revalue, depreciate or dispose. Columns: Action, Asset number, Class code, Name, Date, Amount, Fair value, Proceeds, Useful life, Remaining life, Contributed. Each row is posted on its own; a revaluation recognises its gain or loss and depreciates the new value over the remaining life.</p>
        <label className="lg-label">File<input type="file" accept=".csv,text/csv" className="lg-input" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setErr(null); try { setImp(await api.assetImport(await readFile(f))); } catch (x: any) { setErr(x.message); } }} /></label>
        {imp && <><div className="lg-fs-md lg-mt-2">{imp.applied} of {imp.read} rows applied.</div>
          <table className="lg-table lg-mt-2" ><thead><tr>{['Line', 'Action', 'Asset', 'Result'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{imp.results.map((x: any) => <tr key={x.line}><td className="lg-td">{x.line}</td><td className="lg-td">{x.action}</td><td className="lg-td">{x.assetNumber}</td><td className="lg-td">{x.ok ? 'Done: ' : 'Not done: '}{x.detail}</td></tr>)}</tbody></table></>}
      </div>}
    </div>
  );
}

export function FleetReportsPanel() {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [cc, setCc] = useState('');
  const [kind, setKind] = useState('register');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  /* WP10.08: the council's own layouts of the fleet register. */
  const [layouts, setLayouts] = useState<any[]>([]); const [layoutId, setLayoutId] = useState(''); const [design, setDesign] = useState<any>(null);
  const loadLayouts = () => api.plantReport('register/layouts', {}).then(setLayouts).catch(() => undefined);
  useEffect(() => { loadLayouts(); }, []);
  const run = async () => { setErr(null); try { setRep(await api.plantReport(kind, { from, to, ...(cc ? { costCentre: cc } : {}), ...(kind === 'register' && layoutId ? { layoutId } : {}) })); } catch (e: any) { setErr(e.message); setRep(null); } };
  const saveDesign = async () => {
    setErr(null);
    try { const r = await api.plantLayoutSave(design); setDesign(null); await loadLayouts(); setLayoutId(r.id); } catch (e: any) { setErr(e.message); }
  };
  const cell = (c: any, r: any) => { const v = r[c.key]; return v == null ? '' : c.kind === 'money' ? fmtMoney(v) : String(v); };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setRep(null); }}><option value="register">Fleet register</option><option value="cost-categories">Cost categories</option><option value="expenditure-income">Expenditure and income</option></select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="lg-label">Department (cost centre)<input className="lg-input lg-asset-reports__fleet-reports-panel-w-110" value={cc} onChange={(e) => setCc(e.target.value)} /></label>
        {kind === 'register' && <label className="lg-label">Layout<select className="lg-input" value={layoutId} onChange={(e) => setLayoutId(e.target.value)}><option value="">Standard</option>{layouts.map((l) => <option key={l.id} value={l.id}>{l.name}{l.mine ? '' : ` (shared by ${l.owner})`}</option>)}</select></label>}
        <button type="button" className="lg-btn" onClick={run}>Run</button>
        {kind === 'register' && rep?.catalogue && <button type="button" className="lg-btn--ghost" onClick={() => { const mine = layouts.find((l) => l.id === layoutId && l.mine); setDesign(mine ? { id: mine.id, name: mine.name, columns: mine.columns, sortBy: mine.sortBy || '', isShared: mine.isShared } : { name: '', columns: rep.columns.map((c: any) => c.key), sortBy: '', isShared: false }); }}>Design a layout</button>}
      </div>
      {design && rep?.catalogue && <div className="lg-asset-reports__panel-box-box">
        <h3 className="lg-fs-lg lg-text-brand lg-asset-reports__panel-para">Fleet register layout</h3>
        <label className="lg-label">Name<input className="lg-input" value={design.name} onChange={(e) => setDesign({ ...design, name: e.target.value })} /></label>
        <div className="lg-flex lg-wrap lg-gap-3 lg-asset-reports__fleet-reports-panel-box">{rep.catalogue.map((c: any) => <label key={c.key} className="lg-fs-md"><input type="checkbox" checked={design.columns.includes(c.key)} onChange={(e) => setDesign({ ...design, columns: e.target.checked ? [...design.columns, c.key] : design.columns.filter((k: string) => k !== c.key) })} /> {c.label}</label>)}</div>
        <div className="lg-fs-md lg-text-muted">Columns show in the order ticked: {design.columns.map((k: string) => rep.catalogue.find((c: any) => c.key === k)?.label).join(', ')}</div>
        <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2">
          <label className="lg-label">Sorted by<select className="lg-input" value={design.sortBy} onChange={(e) => setDesign({ ...design, sortBy: e.target.value })}><option value="">Plant number</option>{rep.catalogue.map((c: any) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
          <label className="lg-fs-md"><input type="checkbox" checked={design.isShared} onChange={(e) => setDesign({ ...design, isShared: e.target.checked })} /> Share with everyone who runs this report</label>
          <button type="button" className="lg-btn" onClick={saveDesign}>Save layout</button>
          {design.id && <button type="button" className="lg-btn--ghost" onClick={async () => { try { await api.plantLayoutDelete(design.id); setDesign(null); setLayoutId(''); await loadLayouts(); } catch (e: any) { setErr(e.message); } }}>Delete layout</button>}
          <button type="button" className="lg-btn--ghost" onClick={() => setDesign(null)}>Cancel</button>
        </div>
      </div>}
      {rep && kind === 'register' && <div className="lg-asset-reports__panel-box-box-2">
        <table className="lg-table"><thead><tr>{rep.columns.map((c: any) => <th key={c.key} className="lg-th--last">{c.label}</th>)}</tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.id}>{rep.columns.map((c: any) => <td key={c.key} className="lg-td">{cell(c, r)}</td>)}</tr>)}</tbody></table>
      </div>}
      {rep && kind === 'cost-categories' && <div className="lg-asset-reports__panel-box-box">
        <table className="lg-table"><thead><tr>{['Plant', 'Description', 'Department', 'Fuel', 'Depreciation', 'Repairs and maintenance', 'Other', 'Total'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.plantNumber}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.department || ''}</td><td className="lg-td">{fmtMoney(r.fuel)}</td><td className="lg-td">{fmtMoney(r.depreciation)}</td><td className="lg-td">{fmtMoney(r.repairsAndMaintenance)}</td><td className="lg-td">{fmtMoney(r.other)}</td><td className="lg-td">{fmtMoney(r.total)}</td></tr>)}</tbody></table>
      </div>}
      {rep && kind === 'expenditure-income' && <div className="lg-asset-reports__panel-box-box">
        <table className="lg-table"><thead><tr>{['Plant', 'Description', 'Registration', 'Driver', 'Department', 'Expenditure by type', 'Expenditure', 'Income', 'Net'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.plantNumber}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.registration || ''}</td><td className="lg-td">{r.driver || ''}</td><td className="lg-td">{r.department || ''}</td>
            <td className="lg-td">{r.expenditureByType.map((x: any) => `${x.type} ${fmtMoney(x.amount)}`).join('; ')}</td><td className="lg-td">{fmtMoney(r.expenditure)}</td><td className="lg-td">{fmtMoney(r.income)}</td><td className="lg-td">{fmtMoney(r.net)}</td></tr>)}</tbody></table>
        <h3 className="lg-mt-3 lg-asset-reports__panel-h3">By department</h3>
        <table className="lg-table"><thead><tr>{['Department', 'Plant', 'Expenditure', 'Income', 'Net'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rep.byDepartment.map((d: any) => <tr key={d.department}><td className="lg-td">{d.department}</td><td className="lg-td">{d.plant}</td><td className="lg-td">{fmtMoney(d.expenditure)}</td><td className="lg-td">{fmtMoney(d.income)}</td><td className="lg-td">{fmtMoney(d.net)}</td></tr>)}</tbody></table>
      </div>}
    </div>
  );
}
