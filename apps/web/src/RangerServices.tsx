import { useEffect, useState } from 'react';
import { api, fetchFirebreakNotice } from './api';
import { fmtDate } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * RANGER SERVICES (WP13.13 to WP13.21; migration 0412), as tabs of Orders &
 * Notices because an inspection and a case are the start of the enforcement
 * path an order is the end of.
 *
 *   RangerInspections   licensed premises on a cycle, the firebreak program,
 *                       results, reinspections, the notice, a penalty notice
 *   ComplianceCases     an alleged breach from report to outcome, with the
 *                       deadlines coming up across cases, orders and visits
 *   BrigadeVolunteers   members, next of kin, credentials and their expiry;
 *                       medical information only for orders.volunteer_medical
 * ========================================================================== */
const openHtml = (html: string) => { const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); };
const KIND: Record<string, string> = { licensed_premises: 'Licensed premises', firebreak: 'Firebreak', ad_hoc: 'Ad hoc' };
const RESULT: Record<string, string> = { compliant: 'Compliant', non_compliant: 'Not compliant', not_inspected: 'Not inspected' };
const CATEGORY: Record<string, string> = { noise: 'Noise', property_maintenance: 'Property maintenance', abandoned_vehicle: 'Abandoned vehicle', illegal_dumping: 'Illegal dumping', fire_hazard: 'Fire hazard', animal_nuisance: 'Animal nuisance', other: 'Other' };
const STATUS: Record<string, string> = { open: 'Open', investigating: 'Investigating', notice_issued: 'Notice issued', resolved: 'Resolved', closed_no_action: 'Closed, no action', escalated: 'Escalated' };

/** Type an address, choose the property. */
function PropertyChooser({ value, onChange }: { value: any; onChange: (p: any) => void }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]);
  const find = async () => { if (q.trim().length < 2) return; try { setHits(await api.searchPropertiesTool(q.trim())); } catch { setHits([]); } };
  return (
    <div>
      {value ? <div className="lg-fs-md">{value.address} <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => onChange(null)}>change</button></div> : <>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <input className="lg-input lg-ranger-services__input-i1" value={q} placeholder="Address or property number" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} />
          <button type="button" className="lg-btn--ghost" onClick={find}>Find</button>
        </div>
        {hits.slice(0, 8).map((h) => <div key={h.id}><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => { onChange(h); setHits([]); }}>{h.address} ({h.propertyNumber})</button></div>)}
      </>}
    </div>
  );
}

// ===========================================================================
// INSPECTIONS
// ===========================================================================
export function RangerInspections({ canEdit, canWork }: { canEdit: boolean; canWork?: boolean }) {
  void canWork;
  const [premises, setPremises] = useState<any[]>([]); const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState<any>({ status: 'due' }); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [pf, setPf] = useState<any>(null); const [sched, setSched] = useState<any>(null); const [prog, setProg] = useState<any>(null);
  const [rec, setRec] = useState<any>(null); const [inf, setInf] = useState<any>(null); const [offences, setOffences] = useState<any[]>([]);
  const load = () => {
    api.rgGet('premises').then(setPremises).catch((e: any) => setErr(e.message));
    const q: Record<string, string> = {}; Object.entries(filter).forEach(([k, v]) => { if (v) q[k] = String(v); });
    api.rgGet('inspections', q).then(setRows).catch((e: any) => setErr(e.message));
  };
  useEffect(load, [filter]);
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(null); setOk(null); try { const r = await fn(); setOk(msg(r)); load(); return r; } catch (e: any) { setErr(e.message); return null; } };
  const savePremises = async () => { if (await run(() => api.rgPost('premises', { ...pf, propertyId: pf.property?.id || pf.propertyId || null }), () => 'Premises saved.')) setPf(null); };
  const schedule = async () => { if (await run(() => api.rgPost('inspections', { ...sched, propertyId: sched.property?.id || null }), (r) => `${r.inspectionNumber} scheduled.`)) setSched(null); };
  const program = async () => { if (await run(() => api.rgPost('firebreaks/program', prog), (r) => `${r.added} propert${r.added === 1 ? 'y' : 'ies'} added to the ${r.season} program${r.skipped ? `, ${r.skipped} already on it` : ''}.`)) setProg(null); };
  const record = async () => { if (await run(() => api.rgPost(`inspections/${rec.id}/result`, rec), (r) => `Result recorded.${r.nextDueOn ? ` Next inspection due ${fmtDate(r.nextDueOn)}.` : ''}${r.reinspection ? ` Reinspection ${r.reinspection.inspectionNumber} scheduled.` : ''}`)) setRec(null); };
  const openInf = async (i: any) => { setInf({ id: i.id, offenceId: '' }); if (!offences.length) api.infOffences({ activeOnly: 'true' }).then(setOffences).catch(() => undefined); };
  const raise = async () => { if (await run(() => api.rgPost(`inspections/${inf.id}/infringement`, { offenceId: inf.offenceId }), (r) => `Penalty notice ${r.noticeNumber} raised as a draft. Review and issue it in Penalty Notices.`)) setInf(null); };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}

      <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Licensed premises</h3>
        <p className="lg-text-muted lg-fs-md lg-ranger-services__heading-spaced">Kennels, catteries and other premises inspected on a cycle. The next inspection falls due from the last one recorded.</p>
        <table className="lg-table"><thead><tr>{['Premises', 'Type', 'Licence', 'Address', 'Cycle', 'Next due', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{premises.map((p) => (
            <tr key={p.id}><td className="lg-td">{p.name}{!p.isActive ? ' (inactive)' : ''}</td><td className="lg-td">{p.premisesType.replace(/_/g, ' ')}</td><td className="lg-td">{p.licenceNumber || ''}</td>
              <td className="lg-td">{p.address || ''}</td><td className="lg-td">{p.cycleMonths} months</td>
              <td className={`lg-td ${(p.overdue) ? 'lg-ranger-services__td-i2--v1a' : ''}`}>{fmtDate(p.nextDueOn)}{p.overdue ? ' (overdue)' : ''}</td>
              <td className="lg-td">{canEdit && <><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => setPf({ ...p, property: p.propertyId ? { id: p.propertyId, address: p.address } : null })}>Edit</button>{' '}
                <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => setSched({ kind: 'licensed_premises', premisesId: p.id, scheduledFor: p.nextDueOn || '' })}>Schedule inspection</button></>}</td></tr>))}
            {!premises.length && <tr><td className="lg-td" colSpan={7}>No licensed premises yet.</td></tr>}</tbody></table>
        {canEdit && !pf && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setPf({ premisesType: 'kennel', cycleMonths: 12 })}>Add premises</button>}
        {pf && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Name<input className="lg-input" value={pf.name || ''} onChange={(e) => setPf({ ...pf, name: e.target.value })} /></label>
          <label className="lg-label">Type<select className="lg-input" value={pf.premisesType} onChange={(e) => setPf({ ...pf, premisesType: e.target.value })}>{['kennel', 'cattery', 'boarding', 'pet_shop', 'animal_establishment', 'other'].map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}</select></label>
          <label className="lg-label">Licence number<input className="lg-input" value={pf.licenceNumber || ''} onChange={(e) => setPf({ ...pf, licenceNumber: e.target.value })} /></label>
          <label className="lg-label">Cycle (months)<input type="number" className="lg-input lg-ranger-services__input-w90" value={pf.cycleMonths} onChange={(e) => setPf({ ...pf, cycleMonths: e.target.value })} /></label>
          <label className="lg-label">Next due<DateInput type="date" className="lg-input" value={pf.nextDueOn || ''} onChange={(e) => setPf({ ...pf, nextDueOn: e.target.value })} /></label>
          <div className="lg-label">Property<PropertyChooser value={pf.property} onChange={(p) => setPf({ ...pf, property: p })} /></div>
          <button type="button" className="lg-btn" onClick={savePremises}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setPf(null)}>Cancel</button>
        </div>}
      </div>

      <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Inspections</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Kind<select className="lg-input" value={filter.kind || ''} onChange={(e) => setFilter({ ...filter, kind: e.target.value })}><option value="">All</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="lg-label">Showing<select className="lg-input" value={filter.status || ''} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="due">To do</option><option value="overdue">Overdue</option><option value="done">Done</option><option value="">All</option></select></label>
          <label className="lg-label">Season<input className="lg-input lg-ranger-services__input-w100" value={filter.season || ''} placeholder="2026/27" onChange={(e) => setFilter({ ...filter, season: e.target.value })} /></label>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setSched({ kind: 'ad_hoc' })}>Schedule an inspection</button>}
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setProg({ season: '' })}>Firebreak program</button>}
        </div>
        {sched && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Kind<select className="lg-input" value={sched.kind} onChange={(e) => setSched({ ...sched, kind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          {sched.kind === 'licensed_premises' && <label className="lg-label">Premises<select className="lg-input" value={sched.premisesId || ''} onChange={(e) => setSched({ ...sched, premisesId: e.target.value })}><option value="">Choose</option>{premises.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          {sched.kind !== 'licensed_premises' && <div className="lg-label">Property<PropertyChooser value={sched.property} onChange={(p) => setSched({ ...sched, property: p })} /></div>}
          {sched.kind === 'firebreak' && <label className="lg-label">Season<input className="lg-input lg-ranger-services__input-w100" value={sched.season || ''} onChange={(e) => setSched({ ...sched, season: e.target.value })} /></label>}
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={sched.scheduledFor || ''} onChange={(e) => setSched({ ...sched, scheduledFor: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={schedule}>Schedule</button><button type="button" className="lg-btn--ghost" onClick={() => setSched(null)}>Cancel</button>
        </div>}
        {prog && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Season<input className="lg-input lg-ranger-services__input-w100" value={prog.season} placeholder="2026/27" onChange={(e) => setProg({ ...prog, season: e.target.value })} /></label>
          <label className="lg-label">Locality (every property whose address contains it)<input className="lg-input" value={prog.locality || ''} onChange={(e) => setProg({ ...prog, locality: e.target.value })} /></label>
          <label className="lg-label">Due by (the fire break order date)<DateInput type="date" className="lg-input" value={prog.scheduledFor || ''} onChange={(e) => setProg({ ...prog, scheduledFor: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={program}>Add to the program</button><button type="button" className="lg-btn--ghost" onClick={() => setProg(null)}>Cancel</button>
        </div>}
        <table className="lg-table lg-mt-2" ><thead><tr>{['Number', 'Kind', 'What', 'Scheduled', 'Result', 'Comply by', 'Links', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{rows.map((i) => (
            <tr key={i.id}><td className="lg-td">{i.inspectionNumber}{i.reinspectionOf ? ' (reinspection)' : ''}</td><td className="lg-td">{KIND[i.kind]}{i.season ? ` ${i.season}` : ''}</td>
              <td className="lg-td">{i.premisesName ? `${i.premisesName}, ` : ''}{i.address || ''}</td>
              <td className={`lg-td ${(i.overdue) ? 'lg-ranger-services__td-i3--v1a' : ''}`}>{fmtDate(i.scheduledFor)}{i.overdue ? ' (overdue)' : ''}</td>
              <td className="lg-td">{i.result ? RESULT[i.result] : ''}{i.findings ? <div className="lg-fs-sm lg-text-muted">{i.findings}</div> : null}</td>
              <td className="lg-td">{fmtDate(i.complyBy)}</td>
              <td className="lg-td">{[i.noticeNumber, i.orderNumber, i.caseNumber].filter(Boolean).join(', ')}</td>
              <td className="lg-td">
                {canEdit && !i.conductedAt && <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => setRec({ id: i.id, result: 'compliant', findings: '', complyBy: '' })}>Record result</button>}
                {i.kind === 'firebreak' && i.result === 'non_compliant' && <> <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => fetchFirebreakNotice(i.id).then(openHtml).catch((e: any) => setErr(e.message))}>Notice</button></>}
                {canEdit && i.result === 'non_compliant' && !i.infringementId && <> <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => openInf(i)}>Penalty notice</button></>}
              </td></tr>))}
            {!rows.length && <tr><td className="lg-td" colSpan={8}>Nothing to show.</td></tr>}</tbody></table>
        {rec && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Result<select className="lg-input" value={rec.result} onChange={(e) => setRec({ ...rec, result: e.target.value })}>{Object.entries(RESULT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="lg-label">What was found<input className="lg-input lg-ranger-services__input-i4" value={rec.findings} onChange={(e) => setRec({ ...rec, findings: e.target.value })} /></label>
          {rec.result === 'non_compliant' && <label className="lg-label">Comply by (a reinspection is scheduled for it)<DateInput type="date" className="lg-input" value={rec.complyBy} onChange={(e) => setRec({ ...rec, complyBy: e.target.value })} /></label>}
          <button type="button" className="lg-btn" onClick={record}>Record</button><button type="button" className="lg-btn--ghost" onClick={() => setRec(null)}>Cancel</button>
        </div>}
        {inf && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Offence<select className="lg-input" value={inf.offenceId} onChange={(e) => setInf({ ...inf, offenceId: e.target.value })}><option value="">Choose</option>{offences.map((o: any) => <option key={o.id} value={o.id}>{o.shortTitle || o.title || o.code}</option>)}</select></label>
          <button type="button" className="lg-btn" onClick={raise}>Raise draft notice</button><button type="button" className="lg-btn--ghost" onClick={() => setInf(null)}>Cancel</button>
        </div>}
      </div>
    </div>
  );
}

// ===========================================================================
// COMPLIANCE CASES
// ===========================================================================
export function ComplianceCases({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [deadlines, setDeadlines] = useState<any[]>([]); const [status, setStatus] = useState('open');
  const [sel, setSel] = useState<any>(null); const [nf, setNf] = useState<any>(null); const [up, setUp] = useState<any>({}); const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [inf, setInf] = useState<any>(null); const [offences, setOffences] = useState<any[]>([]); const [visit, setVisit] = useState('');
  const load = () => {
    api.rgGet('cases', status ? { status } : {}).then(setRows).catch((e: any) => setErr(e.message));
    api.rgGet('deadlines', { days: '14' }).then(setDeadlines).catch(() => undefined);
  };
  useEffect(load, [status]);
  const open = async (id: string) => { setErr(null); try { setSel(await api.rgGet(`cases/${id}`)); setUp({}); } catch (e: any) { setErr(e.message); } };
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(null); setOk(null); try { const r = await fn(); setOk(msg(r)); load(); if (sel) await open(sel.id); return r; } catch (e: any) { setErr(e.message); return null; } };
  const create = async () => { const r = await act(() => api.rgPost('cases', { ...nf, propertyId: nf.property?.id || null }), (x) => `${x.caseNumber} opened.`); if (r) { setNf(null); open(r.id); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      {deadlines.length > 0 && <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded"><h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Deadlines in the next 14 days, and passed</h3>
        <table className="lg-table"><thead><tr>{['Kind', 'Reference', 'Due', 'Detail'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{deadlines.map((d) => <tr key={d.kind + d.id}><td className="lg-td">{d.kind}</td><td className="lg-td">{d.reference}</td><td className={`lg-td ${(d.passed) ? 'lg-ranger-services__td-i5--v1a' : ''}`}>{fmtDate(d.dueDate)}{d.passed ? ' (passed)' : ''}</td><td className="lg-td">{String(d.detail || '').replace(/_/g, ' ')}</td></tr>)}</tbody></table></div>}
      <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Compliance cases</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Showing<select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Open</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="">All</option></select></label>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNf({ category: 'noise' })}>Open a case</button>}
        </div>
        {nf && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Kind<select className="lg-input" value={nf.category} onChange={(e) => setNf({ ...nf, category: e.target.value })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <div className="lg-label">Property<PropertyChooser value={nf.property} onChange={(p) => setNf({ ...nf, property: p })} /></div>
          <label className="lg-label">Or the location<input className="lg-input" value={nf.locationText || ''} onChange={(e) => setNf({ ...nf, locationText: e.target.value })} /></label>
          <label className="lg-label">Who it is about<input className="lg-input" value={nf.subjectName || ''} onChange={(e) => setNf({ ...nf, subjectName: e.target.value })} /></label>
          <label className="lg-label">What is alleged<input className="lg-input lg-ranger-services__input-i6" value={nf.description || ''} onChange={(e) => setNf({ ...nf, description: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={create}>Open</button><button type="button" className="lg-btn--ghost" onClick={() => setNf(null)}>Cancel</button>
        </div>}
        <table className="lg-table lg-mt-2" ><thead><tr>{['Case', 'Kind', 'Where', 'Status', 'Comply by', 'Officer', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{rows.map((k) => (
            <tr key={k.id}><td className="lg-td">{k.caseNumber}</td><td className="lg-td">{CATEGORY[k.category]}</td><td className="lg-td">{k.location || ''}</td><td className="lg-td">{STATUS[k.status]}</td>
              <td className={`lg-td ${(k.deadlinePassed) ? 'lg-ranger-services__td-i7--v1a' : ''}`}>{fmtDate(k.complyBy)}{k.deadlinePassed ? ' (passed)' : ''}</td><td className="lg-td">{k.officer || ''}</td>
              <td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => open(k.id)}>Open</button></td></tr>))}
            {!rows.length && <tr><td className="lg-td" colSpan={7}>No cases.</td></tr>}</tbody></table>
      </div>
      {sel && <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">{sel.caseNumber}: {CATEGORY[sel.category]} ({STATUS[sel.status]})</h3>
        <div className="lg-fs-md">{sel.address || sel.locationText}{sel.subjectName ? `. About ${sel.subjectName}` : ''}{sel.customerName ? ` (${sel.customerName})` : ''}.</div>
        <div className="lg-fs-md lg-mt-1">{sel.description}</div>
        <div className="lg-fs-md lg-text-muted lg-mt-1">{sel.noticeIssuedOn ? `Notice issued ${fmtDate(sel.noticeIssuedOn)}, comply by ${fmtDate(sel.complyBy)}. ` : ''}{sel.noticeNumber ? `Penalty notice ${sel.noticeNumber}. ` : ''}{sel.orderNumber ? `Order ${sel.orderNumber}. ` : ''}{sel.outcome ? `Outcome: ${sel.outcome}` : ''}</div>
        <ol className="lg-fs-md lg-pl-5">{sel.events.map((e: any, n: number) => <li key={n}><b>{String(e.kind).replace(/_/g, ' ')}</b> {new Date(e.at).toLocaleString('en-AU')}{e.officer ? `, ${e.officer}` : ''}{e.detail ? `: ${e.detail}` : ''}</li>)}</ol>
        {sel.inspections.length > 0 && <div className="lg-fs-md">Inspections: {sel.inspections.map((i: any) => `${i.inspectionNumber} ${fmtDate(i.scheduledFor)}${i.result ? ` (${RESULT[i.result]})` : ''}`).join('; ')}</div>}
        {canEdit && <>
          <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
            <label className="lg-label">Move to<select className="lg-input" value={up.status || ''} onChange={(e) => setUp({ ...up, status: e.target.value })}><option value="">No change</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            {up.status === 'notice_issued' && <label className="lg-label">Comply by<DateInput type="date" className="lg-input" value={up.complyBy || ''} onChange={(e) => setUp({ ...up, complyBy: e.target.value })} /></label>}
            {(up.status === 'resolved' || up.status === 'closed_no_action') && <label className="lg-label">How it ended<input className="lg-input" value={up.outcome || ''} onChange={(e) => setUp({ ...up, outcome: e.target.value })} /></label>}
            <label className="lg-label">Note<input className="lg-input" value={up.note || ''} onChange={(e) => setUp({ ...up, note: e.target.value })} /></label>
            <button type="button" className="lg-btn" onClick={() => act(() => api.rgPost(`cases/${sel.id}/update`, up), () => 'Case updated.')}>Save</button>
          </div>
          <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
            <label className="lg-label">Add a note or evidence<input className="lg-input lg-ranger-services__input-i6" value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <button type="button" className="lg-btn--ghost" onClick={async () => { if (await act(() => api.rgPost(`cases/${sel.id}/notes`, { note }), () => 'Note added.')) setNote(''); }}>Add</button>
            <label className="lg-label">Site inspection on<DateInput type="date" className="lg-input" value={visit} onChange={(e) => setVisit(e.target.value)} /></label>
            <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rgPost(`cases/${sel.id}/inspections`, { scheduledFor: visit }), (r) => `${r.inspectionNumber} scheduled.`)}>Schedule</button>
            {!sel.infringementId && <button type="button" className="lg-btn--ghost" onClick={() => { setInf({ offenceId: '' }); if (!offences.length) api.infOffences({ activeOnly: 'true' }).then(setOffences).catch(() => undefined); }}>Penalty notice</button>}
          </div>
          {inf && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
            <label className="lg-label">Offence<select className="lg-input" value={inf.offenceId} onChange={(e) => setInf({ ...inf, offenceId: e.target.value })}><option value="">Choose</option>{offences.map((o: any) => <option key={o.id} value={o.id}>{o.shortTitle || o.title || o.code}</option>)}</select></label>
            <button type="button" className="lg-btn" onClick={async () => { if (await act(() => api.rgPost(`cases/${sel.id}/infringement`, { offenceId: inf.offenceId }), (r) => `Penalty notice ${r.noticeNumber} raised as a draft.`)) setInf(null); }}>Raise draft notice</button>
          </div>}
        </>}
      </div>}
    </div>
  );
}

// ===========================================================================
// VOLUNTEERS
// ===========================================================================
export function BrigadeVolunteers({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [expiring, setExpiring] = useState<any[]>([]); const [search, setSearch] = useState('');
  const [sel, setSel] = useState<any>(null); const [vf, setVf] = useState<any>(null); const [cf, setCf] = useState<any>({}); const [med, setMed] = useState('');
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const load = () => {
    api.rgGet('volunteers', search ? { search } : {}).then(setRows).catch((e: any) => setErr(e.message));
    api.rgGet('volunteers/expiring', { days: '60' }).then(setExpiring).catch(() => undefined);
  };
  useEffect(load, []);
  const open = async (id: string) => { setErr(null); try { const v = await api.rgGet(`volunteers/${id}`); setSel(v); setMed(v.medical || ''); } catch (e: any) { setErr(e.message); } };
  const act = async (fn: () => Promise<any>, msg: string) => { setErr(null); setOk(null); try { const r = await fn(); setOk(msg); load(); if (sel) await open(sel.id); return r || true; } catch (e: any) { setErr(e.message); return null; } };
  const save = async () => { const r = await act(() => api.rgPost('volunteers', vf), 'Member saved.'); if (r) { setVf(null); if (r.id) open(r.id); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      {expiring.length > 0 && <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded"><h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Credentials expired or expiring in 60 days</h3>
        <table className="lg-table"><thead><tr>{['Member', 'Brigade', 'Credential', 'Expires'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{expiring.map((k) => <tr key={k.id}><td className="lg-td">{k.name} ({k.memberNumber})</td><td className="lg-td">{k.brigade}</td><td className="lg-td">{k.kind}</td><td className={`lg-td ${(k.expired) ? 'lg-ranger-services__td-i9--v1a' : ''}`}>{fmtDate(k.expiresOn)}{k.expired ? ' (expired)' : ''}</td></tr>)}</tbody></table></div>}
      <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Brigade members</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Search<input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') load(); }} /></label>
          <button type="button" className="lg-btn--ghost" onClick={load}>Search</button>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setVf({ status: 'active' })}>Add a member</button>}
        </div>
        {vf && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          {[['firstName', 'First name'], ['lastName', 'Last name'], ['brigade', 'Brigade'], ['role', 'Role'], ['phone', 'Phone'], ['email', 'Email'], ['address', 'Address'], ['nextOfKinName', 'Next of kin'], ['nextOfKinRelationship', 'Relationship'], ['nextOfKinPhone', 'Next of kin phone']].map(([k, l]) =>
            <label key={k} className="lg-label">{l}<input className="lg-input" value={vf[k] || ''} onChange={(e) => setVf({ ...vf, [k]: e.target.value })} /></label>)}
          <label className="lg-label">Joined<DateInput type="date" className="lg-input" value={vf.dateJoined || ''} onChange={(e) => setVf({ ...vf, dateJoined: e.target.value })} /></label>
          <label className="lg-label">Status<select className="lg-input" value={vf.status} onChange={(e) => setVf({ ...vf, status: e.target.value })}><option value="active">Active</option><option value="inactive">Inactive</option><option value="resigned">Resigned</option></select></label>
          <button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setVf(null)}>Cancel</button>
        </div>}
        <table className="lg-table lg-mt-2" ><thead><tr>{['Number', 'Name', 'Brigade', 'Role', 'Phone', 'Status', 'Credentials', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{rows.map((v) => (
            <tr key={v.id}><td className="lg-td">{v.memberNumber}</td><td className="lg-td">{v.firstName} {v.lastName}</td><td className="lg-td">{v.brigade}</td><td className="lg-td">{v.role || ''}</td><td className="lg-td">{v.phone || ''}</td><td className="lg-td">{v.status}</td>
              <td className={`lg-td ${(v.expiredCredentials) ? 'lg-ranger-services__td-i10--v1a' : ''}`}>{v.expiredCredentials ? `${v.expiredCredentials} expired` : v.nextExpiry ? `next expires ${fmtDate(v.nextExpiry)}` : ''}</td>
              <td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => open(v.id)}>Open</button></td></tr>))}
            {!rows.length && <tr><td className="lg-td" colSpan={8}>No members.</td></tr>}</tbody></table>
      </div>
      {sel && <div className="lg-p-4 lg-mt-4 lg-ranger-services__box-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">{sel.firstName} {sel.lastName} ({sel.memberNumber}), {sel.brigade}</h3>
        <div className="lg-fs-md">{[sel.role, sel.phone, sel.email, sel.address].filter(Boolean).join(' · ')}</div>
        <div className="lg-fs-md lg-mt-1">Next of kin: {sel.nextOfKinName || 'not recorded'}{sel.nextOfKinRelationship ? ` (${sel.nextOfKinRelationship})` : ''}{sel.nextOfKinPhone ? `, ${sel.nextOfKinPhone}` : ''}</div>
        {canEdit && <button type="button" className="lg-mt-1 lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => setVf({ ...sel })}>Edit details</button>}
        <table className="lg-table lg-mt-2" ><thead><tr>{['Credential', 'Reference', 'Issued', 'Expires', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{sel.credentials.map((k: any) => <tr key={k.id}><td className="lg-td">{k.kind}</td><td className="lg-td">{k.reference || ''}</td><td className="lg-td">{fmtDate(k.issuedOn)}</td><td className={`lg-td ${(k.expired) ? 'lg-ranger-services__td-i11--v1a' : ''}`}>{fmtDate(k.expiresOn)}{k.expired ? ' (expired)' : ''}</td>
            <td className="lg-td">{canEdit && <button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-ranger-services__btn-bg-none-borderless" onClick={() => act(() => api.rgDelete(`volunteers/credentials/${k.id}`), 'Credential removed.')}>Remove</button>}</td></tr>)}</tbody></table>
        {canEdit && <div className="lg-mt-2 lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Credential<input className="lg-input" value={cf.kind || ''} placeholder="Working with children check" onChange={(e) => setCf({ ...cf, kind: e.target.value })} /></label>
          <label className="lg-label">Reference<input className="lg-input" value={cf.reference || ''} onChange={(e) => setCf({ ...cf, reference: e.target.value })} /></label>
          <label className="lg-label">Issued<DateInput type="date" className="lg-input" value={cf.issuedOn || ''} onChange={(e) => setCf({ ...cf, issuedOn: e.target.value })} /></label>
          <label className="lg-label">Expires<DateInput type="date" className="lg-input" value={cf.expiresOn || ''} onChange={(e) => setCf({ ...cf, expiresOn: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" onClick={async () => { if (await act(() => api.rgPost(`volunteers/${sel.id}/credentials`, cf), 'Credential added.')) setCf({}); }}>Add</button>
        </div>}
        <div className="lg-mt-3">
          <h3 className="lg-fs-lg lg-text-brand lg-ranger-services__heading-spaced">Medical information</h3>
          {sel.canSeeMedical ? <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
            <label className="lg-label">Seen only by staff given orders.volunteer_medical<textarea className="lg-input lg-ranger-services__textarea-min-h60 lg-ranger-services__textarea-i12" value={med} onChange={(e) => setMed(e.target.value)} /></label>
            <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rgPost(`volunteers/${sel.id}/medical`, { information: med }), 'Medical information saved.')}>Save</button>
          </div> : <div className="lg-fs-md lg-text-muted">{sel.hasMedical ? 'Medical information is recorded. Seeing it needs orders.volunteer_medical.' : 'None recorded.'}</div>}
        </div>
      </div>}
    </div>
  );
}
