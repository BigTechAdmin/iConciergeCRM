import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, cssVars, cssPx } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * PLANT COMPLIANCE AND SERVICE HISTORY, AND THE ATTRACTIVE ITEMS REGISTER
 * (WP10.14, WP10.21, WP10.23, WP10.17; migration 0408)
 * ========================================================================== */
const KIND_LABEL: Record<string, string> = { registration: 'Registration', inspection: 'Inspection', certification: 'Certification', insurance: 'Insurance' };

export function PlantCompliancePanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [within, setWithin] = useState('60'); const [ins, setIns] = useState<any>(null);
  const [plants, setPlants] = useState<any[]>([]); const [f, setF] = useState<any>({ kind: 'registration' }); const [err, setErr] = useState<string | null>(null);
  const [hist, setHist] = useState<any>(null); const [histFor, setHistFor] = useState('');
  const load = () => { api.plantRecGet('compliance', { current: 'true', ...(within ? { withinDays: within } : {}) }).then(setRows).catch((e: any) => setErr(e.message)); api.plantRecGet('insurance-schedule').then(setIns).catch(() => undefined); };
  useEffect(() => { load(); api.plantList().then((p: any) => setPlants(p || [])).catch(() => undefined); }, [within]);
  const save = async () => { setErr(null); try { await api.plantRecPost('compliance', f); setF({ kind: f.kind }); load(); } catch (e: any) { setErr(e.message); } };
  const renew = (r: any) => setF({ renewId: r.id, kind: r.kind, name: r.name, plantId: r.plantId, reference: r.reference });
  const doRenew = async () => { setErr(null); try { await api.plantRecPost(`compliance/${f.renewId}/renew`, { expiresOn: f.expiresOn, reference: f.reference }); setF({ kind: 'registration' }); load(); } catch (e: any) { setErr(e.message); } };
  const showHist = async (id: string) => { setHistFor(id); try { setHist(await api.plantRecGet(`service-history/${id}`)); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end">
        <label className="lg-label">Expiring within (days)<input type="number" className="lg-input lg-plant-records__w100" value={within} onChange={(e) => setWithin(e.target.value)} /></label>
        <span className="lg-text-muted lg-fs-md">Leave empty to see every current registration, inspection, certification and policy.</span>
      </div>
      <table className="lg-table lg-mt-2" ><thead><tr>{['Plant', 'Kind', 'Name', 'Reference', 'Expires', 'Days left', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-plant-records__plant-compliance-panel-button" onClick={() => showHist(r.plantId)}>{r.plantNumber}</button> {r.plantName}</td><td className="lg-td">{KIND_LABEL[r.kind]}</td><td className="lg-td">{r.name}</td><td className="lg-td">{r.reference || ''}</td>
          <td className="lg-td">{fmtDate(r.expiresOn)}</td><td className="lg-td lg-plant-records__td-i1" style={cssVars({ '--lg-plant-records-i1-color': cssPx(r.daysLeft < 0 ? 'var(--lg-red-600-2)' : r.daysLeft <= 14 ? 'var(--lg-orange-650-3)' : undefined) })}>{r.daysLeft}</td>
          <td className="lg-td">{canEdit && <button type="button" className="lg-btn--ghost" onClick={() => renew(r)}>Renew</button>}</td></tr>)}
          {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>Nothing expiring in that time.</td></tr>}</tbody></table>
      {canEdit && <div className="lg-p-4 lg-mt-4 lg-plant-records__plant-compliance-panel-card">
        <h3 className="lg-fs-lg lg-text-brand lg-plant-records__plant-compliance-panel-heading">{f.renewId ? `Renew ${f.name}` : 'Record a registration, inspection, certification or policy'}</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          {!f.renewId && <><label className="lg-label">Plant<select className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value })}><option value="">Choose</option>{plants.map((p: any) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}</select></label>
            <label className="lg-label">Kind<select className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label">Name<input className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></label></>}
          <label className="lg-label">Reference<input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
          <label className="lg-label">Expires<DateInput type="date" className="lg-input" value={f.expiresOn || ''} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></label>
          {!f.renewId && f.kind === 'insurance' && <><label className="lg-label">Insurer<input className="lg-input" value={f.provider || ''} onChange={(e) => setF({ ...f, provider: e.target.value })} /></label>
            <label className="lg-label">Premium<input type="number" className="lg-input lg-plant-records__w110" value={f.premium || ''} onChange={(e) => setF({ ...f, premium: e.target.value })} /></label>
            <label className="lg-label">Sum insured<input type="number" className="lg-input lg-plant-records__w130" value={f.sumInsured || ''} onChange={(e) => setF({ ...f, sumInsured: e.target.value })} /></label></>}
          <button type="button" className="lg-btn" onClick={f.renewId ? doRenew : save}>{f.renewId ? 'Renew' : 'Save'}</button>
          {f.renewId && <button type="button" className="lg-btn--ghost" onClick={() => setF({ kind: 'registration' })}>Cancel</button>}
        </div>
      </div>}
      {ins && <div className="lg-p-4 lg-mt-4 lg-plant-records__plant-compliance-panel-card"><h3 className="lg-fs-lg lg-text-brand lg-plant-records__plant-compliance-panel-heading">Insurance renewal schedule</h3>
        <div className="lg-fs-md lg-text-muted">{ins.totals.policies} policies, premium {fmtMoney(ins.totals.premium)}, sum insured {fmtMoney(ins.totals.sumInsured)}. {ins.machinesWithoutCurrentCover} machine(s) have no current cover.</div>
        <table className="lg-table lg-mt-2" ><thead><tr>{['Month', 'Policies', 'Premium', 'Sum insured'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{ins.byMonth.map((m: any) => <tr key={m.month}><td className="lg-td">{m.month}</td><td className="lg-td">{m.policies}</td><td className="lg-td">{fmtMoney(m.premium)}</td><td className="lg-td">{fmtMoney(m.sumInsured)}</td></tr>)}</tbody></table></div>}
      {hist && <div className="lg-p-4 lg-mt-4 lg-plant-records__plant-compliance-panel-card"><h3 className="lg-fs-lg lg-text-brand lg-plant-records__plant-compliance-panel-heading">Service history</h3>
        <table className="lg-table"><thead><tr>{['Date', 'Service', 'Reading', 'Cost', 'Job', 'By'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{hist.services.map((x: any) => <tr key={x.id}><td className="lg-td">{fmtDate(x.serviceDate)}</td><td className="lg-td">{x.description || x.regime}</td><td className="lg-td">{x.reading ?? ''}</td><td className="lg-td">{x.cost == null ? '' : fmtMoney(x.cost)}</td><td className="lg-td">{x.jobNumber || ''}</td><td className="lg-td">{x.performedBy || ''}</td></tr>)}
            {!hist.services.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>No services recorded for {histFor ? 'this machine' : ''}.</td></tr>}</tbody></table>
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setHist(null)}>Close</button></div>}
    </div>
  );
}

const ITEM_ACTIONS: Array<[string, string]> = [['issued', 'Issue'], ['returned', 'Return'], ['sighted', 'Sighted'], ['moved', 'Move'], ['lost', 'Report lost'], ['stolen', 'Report stolen'], ['found', 'Found'], ['disposed', 'Dispose']];
export function AttractiveItemsPanel({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null); const [q, setQ] = useState(''); const [since, setSince] = useState(''); const [f, setF] = useState<any>(null); const [sel, setSel] = useState<any>(null);
  const [act, setAct] = useState<any>({ kind: 'sighted' }); const [emps, setEmps] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const load = () => api.attractiveGet('', { ...(q ? { q } : {}), ...(since ? { notSightedSince: since } : {}) }).then(setD).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.orgPeople().then((e: any) => setEmps(e || [])).catch(() => undefined); }, []);
  const open = async (id: string) => { try { setSel(await api.attractiveGet(id)); setAct({ kind: 'sighted' }); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Search<input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <label className="lg-label">Not sighted since<DateInput type="date" className="lg-input" value={since} onChange={(e) => setSince(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={load}>Show</button>
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setF({ category: 'IT' })}>Add an item</button>}
      </div>
      {f && <div className="lg-p-4 lg-mt-4 lg-plant-records__plant-compliance-panel-card"><h3 className="lg-fs-lg lg-text-brand lg-plant-records__plant-compliance-panel-heading">Add an attractive item</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          {[['description', 'Description'], ['category', 'Category'], ['makeModel', 'Make and model'], ['serialNumber', 'Serial number'], ['location', 'Location'], ['cost', 'Cost'], ['purchaseDate', 'Purchased']].map(([k, l]) => <label key={k} className="lg-label">{l}<input type={k === 'purchaseDate' ? 'date' : k === 'cost' ? 'number' : 'text'} className="lg-input" value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
          <label className="lg-label">Issued to<select className="lg-input" value={f.custodianId || ''} onChange={(e) => setF({ ...f, custodianId: e.target.value })}><option value="">Nobody (in store)</option>{emps.map((e: any) => <option key={e.id} value={e.id}>{e.employeeNumber} {e.name}</option>)}</select></label>
          <button type="button" className="lg-btn" onClick={async () => { setErr(null); try { await api.attractivePost('', f); setF(null); load(); } catch (e: any) { setErr(e.message); } }}>Save</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button>
        </div></div>}
      {d && <table className="lg-table lg-mt-2" ><thead><tr>{['Item', 'Description', 'Serial', 'Held by', 'Location', 'Status', 'Last sighted', 'Cost'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.id} className="lg-pointer" onClick={() => open(r.id)}><td className="lg-td">{r.itemNumber}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.serialNumber || ''}</td><td className="lg-td">{r.custodian || ''}</td><td className="lg-td">{r.location || ''}</td><td className="lg-td">{r.status.replace('_', ' ')}</td><td className="lg-td">{r.lastSightedOn ? fmtDate(r.lastSightedOn) : 'Never'}</td><td className="lg-td">{r.cost == null ? '' : fmtMoney(r.cost)}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td" colSpan={7}>{d.totals.items} item(s)</td><td className="lg-td">{fmtMoney(d.totals.cost)}</td></tr></tbody></table>}
      {sel && <div className="lg-p-4 lg-mt-4 lg-plant-records__plant-compliance-panel-card"><h3 className="lg-fs-lg lg-text-brand lg-plant-records__plant-compliance-panel-heading">{sel.itemNumber} {sel.description}</h3>
        <div className="lg-fs-md lg-text-muted">{sel.makeModel || ''} {sel.serialNumber ? `serial ${sel.serialNumber}` : ''}. {sel.custodian ? `Held by ${sel.custodian}.` : 'Not issued.'} {sel.location || ''}</div>
        <ul className="lg-fs-md">{sel.events.map((e: any, i: number) => <li key={i}>{fmtDate(e.at)} {e.kind}{e.detail ? `: ${e.detail}` : ''}</li>)}</ul>
        {canEdit && sel.status !== 'disposed' && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Action<select className="lg-input" value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })}>{ITEM_ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          {act.kind === 'issued' && <label className="lg-label">To<select className="lg-input" value={act.custodianId || ''} onChange={(e) => setAct({ ...act, custodianId: e.target.value })}><option value="">Choose</option>{emps.map((e: any) => <option key={e.id} value={e.id}>{e.employeeNumber} {e.name}</option>)}</select></label>}
          <label className="lg-label">Location<input className="lg-input" value={act.location || ''} onChange={(e) => setAct({ ...act, location: e.target.value })} /></label>
          <label className="lg-label">Detail<input className="lg-input" value={act.detail || ''} onChange={(e) => setAct({ ...act, detail: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={async () => { setErr(null); try { await api.attractivePost(`${sel.id}/events`, act); await open(sel.id); load(); } catch (e: any) { setErr(e.message); } }}>Record</button>
        </div>}
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setSel(null)}>Close</button></div>}
    </div>
  );
}
