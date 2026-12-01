import { useEffect, useState } from 'react';
import { api } from './api';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * LEAVE: TEAM CALENDAR, COUNCIL LEAVE TYPES, EVIDENCE AND AMENDMENTS (M12)
 * ========================================================================== */
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const hm = (m: any) => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function useAct(load: () => Promise<void>) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  return { act, busy, banner: <>{msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}{err && <div className="lg-err" role="alert">{err}</div>}</> };
}

/** WF-D4: who is away, day by day, for a part of the organisation. */
export function LeaveCalendar() {
  const [units, setUnits] = useState<any[]>([]);
  const [unit, setUnit] = useState('');
  const [from, setFrom] = useState(today());
  const [cal, setCal] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const to = addDays(from, 27);
  useEffect(() => { api.orgUnits().then(setUnits).catch(() => undefined); }, []);
  useEffect(() => { setErr(null); api.leaveCalendar({ orgUnitId: unit, from, to }).then(setCal).catch((e: any) => setErr(e.message)); }, [unit, from]);
  const days = Array.from({ length: 28 }, (_, i) => addDays(from, i));
  const on = (l: any, d: string) => l.startDate <= d && l.endDate >= d;
  return (
    <div className="lg-leave-extras__leave-calendar-box-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Part of the organisation<select className="lg-input" value={unit} onChange={(e) => setUnit(e.target.value)}><option value="">Everyone</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <span className="lg-fs-md">Four weeks to {to}. Solid is approved, outlined is waiting for approval.</span>
      </div>
      {cal && (cal.people.length === 0 ? <p className="lg-fs-md">Nobody has leave in these four weeks.</p> :
        <div className="lg-mt-3 lg-leave-extras__leave-calendar-scroll">
          <table className="lg-table lg-fs-sm" ><thead><tr><th className="lg-th--last">Employee</th>{days.map((d) => <th key={d} className="lg-th--last lg-text-center lg-leave-extras__leave-calendar-head-cell" title={d}>{d.slice(8)}</th>)}</tr></thead>
            <tbody>{cal.people.map((p: any) => <tr key={p.employeeId}><td className="lg-td">{p.name}<div className="lg-fs-xs lg-text-muted">{p.unit || ''}</div></td>
              {days.map((d) => { const l = p.leave.find((x: any) => on(x, d)); return <td key={d} className="lg-p-0" title={l ? `${l.leaveType} ${l.status}${l.startTime != null ? ` ${hm(l.startTime)} to ${hm(l.endTime)}` : ''}` : undefined}>
                {l && <div aria-label={`${l.leaveType}, ${l.status}`} className={`lg-leave-extras__leave-calendar-box ${(l.status === 'submitted') ? 'lg-leave-extras__div-i1--v1a' : 'lg-leave-extras__div-i1--v1b'} ${(l.startTime != null) ? 'lg-leave-extras__div-i1--v2a' : 'lg-leave-extras__div-i1--v2b'}`} />}</td>; })}</tr>)}
              <tr><td className="lg-td">Away</td>{days.map((d) => <td key={d} className="lg-text-center">{cal.awayByDay[d] || ''}</td>)}</tr></tbody></table>
        </div>)}
    </div>
  );
}

/** WF-B12: a council's own leave types. */
export function LeaveTypesPanel({ canApprove }: { canApprove: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>({ code: '', name: '', annualHours: '', minServiceMonths: '', certificateAfterDays: '', eligible: [] as string[], paid: true });
  const load = async () => setTypes(await api.leaveTypes());
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const ET: Array<[string, string]> = [['full_time', 'Full time'], ['part_time', 'Part time'], ['casual', 'Casual'], ['fixed_term', 'Fixed term'], ['trainee', 'Trainee']];
  return (
    <div className="lg-leave-extras__leave-calendar-box-box">
      {banner}
      <table className="lg-table"><thead><tr>{['Code', 'Leave type', 'Hours a year', 'Paid', 'Certificate after (days)', 'For', 'Minimum service (months)', 'Set by'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{types.map((t) => <tr key={t.id}><td className="lg-td">{t.code}</td><td className="lg-td">{t.name}</td><td className="lg-td">{t.annualHours}</td><td className="lg-td">{t.paid ? 'Yes' : 'No'}</td><td className="lg-td">{t.certificateAfterDays ?? ''}</td>
          <td className="lg-td">{(t.eligibleEmploymentTypes || []).map((x: string) => x.replace('_', ' ')).join(', ') || 'Everyone'}</td><td className="lg-td">{t.minServiceMonths || ''}</td><td className="lg-td">{t.councilDefined ? 'Council' : 'Award'}</td></tr>)}</tbody></table>
      {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
        <label className="lg-label">Code<input className="lg-input lg-leave-extras__leave-types-panel-w-110" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
        <label className="lg-label">Name<input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="lg-label">Hours a year<input type="number" className="lg-input lg-leave-extras__leave-types-panel-w-90" value={f.annualHours} onChange={(e) => setF({ ...f, annualHours: e.target.value })} /></label>
        <label className="lg-label">Certificate after (days)<input type="number" className="lg-input lg-leave-extras__leave-types-panel-w-90" value={f.certificateAfterDays} onChange={(e) => setF({ ...f, certificateAfterDays: e.target.value })} /></label>
        <label className="lg-label">Minimum service (months)<input type="number" className="lg-input lg-leave-extras__leave-types-panel-w-90" value={f.minServiceMonths} onChange={(e) => setF({ ...f, minServiceMonths: e.target.value })} /></label>
        <fieldset className="lg-p-0 lg-fs-md lg-leave-extras__leave-types-panel-fieldset"><legend>For</legend>{ET.map(([k, l]) => <label key={k} className="lg-mr-2"><input type="checkbox" checked={f.eligible.includes(k)} onChange={(e) => setF({ ...f, eligible: e.target.checked ? [...f.eligible, k] : f.eligible.filter((x: string) => x !== k) })} /> {l}</label>)}</fieldset>
        <label className="lg-fs-md"><input type="checkbox" checked={f.paid} onChange={(e) => setF({ ...f, paid: e.target.checked })} /> Paid</label>
        <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.leaveSaveType({ code: f.code, name: f.name, annualHours: Number(f.annualHours || 0), certificateAfterDays: f.certificateAfterDays, minServiceMonths: Number(f.minServiceMonths || 0), eligibleEmploymentTypes: f.eligible, paid: f.paid }), (x) => `${x.code} saved.`)}>Save leave type</button>
      </div>}
    </div>
  );
}

/** WF-D2 and WF-D3: evidence on a request, and amending approved leave. */
export function LeaveRequestFile({ canEdit }: { canEdit: boolean }) {
  const [list, setList] = useState<any[]>([]);
  const [id, setId] = useState('');
  const [ev, setEv] = useState<any[]>([]);
  const [am, setAm] = useState<any[]>([]);
  const [f, setF] = useState<any>({ startDate: '', endDate: '', hours: '', reason: '' });
  const load = async () => { setList((await api.leaveRequests({})).filter((r: any) => ['submitted', 'approved', 'taken'].includes(r.status))); if (id) { setEv(await api.leaveEvidence(id)); setAm(await api.leaveAmendments(id)); } };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, [id]);
  const cur = list.find((r) => r.id === id);
  return (
    <div className="lg-leave-extras__leave-calendar-box-box">
      {banner}
      <label className="lg-label lg-leave-extras__leave-request-file-max-w-520">Leave request<select className="lg-input" value={id} onChange={(e) => { setId(e.target.value); const r = list.find((x) => x.id === e.target.value); if (r) setF({ startDate: String(r.startDate).slice(0, 10), endDate: String(r.endDate).slice(0, 10), hours: r.hours, reason: '' }); }}>
        <option value="">Choose…</option>{list.map((r) => <option key={r.id} value={r.id}>{r.reference} {r.employeeName} {r.leaveTypeName} {String(r.startDate).slice(0, 10)} ({r.status})</option>)}</select></label>
      {cur && <>
        <h3 className="lg-mt-3 lg-leave-extras__leave-request-file-h3">Evidence</h3>
        {ev.length === 0 ? <p className="lg-fs-md">No evidence attached.</p> : <ul className="lg-fs-md">{ev.map((d) => <li key={d.id}>{d.filename}</li>)}</ul>}
        {canEdit && <label className="lg-label">Attach a certificate or other evidence<input type="file" className="lg-input" disabled={busy} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(r.error); r.readAsDataURL(file); }); await act(() => api.leaveAddEvidence(id, { filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64: b64 }), () => 'Evidence attached.'); }} /></label>}
        <h3 className="lg-mt-3 lg-leave-extras__leave-request-file-h3">Amend</h3>
        <p className="lg-fs-md lg-leave-extras__leave-request-file-para">Changing approved leave puts its hours back and sends it for approval again. What it was and why it changed are kept.</p>
        {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
          <label className="lg-label">Hours<input type="number" className="lg-input lg-leave-extras__leave-types-panel-w-90" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></label>
          <label className="lg-label">Reason<input className="lg-input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.leaveAmend(id, { ...f, hours: Number(f.hours) }), (x) => x.hoursReturned ? `${x.hoursReturned} hours back on the balance; the change is waiting for approval.` : 'Changed; waiting for approval.')}>Amend</button>
        </div>}
        {am.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['When', 'Was', 'Now', 'Reason', 'By'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{am.map((a, i) => <tr key={i}><td className="lg-td">{String(a.amendedAt).slice(0, 10)}</td><td className="lg-td">{a.before.startDate} to {a.before.endDate}, {a.before.hours} h</td><td className="lg-td">{a.after.startDate} to {a.after.endDate}, {a.after.hours} h</td><td className="lg-td">{a.reason}</td><td className="lg-td">{a.amendedBy || ''}</td></tr>)}</tbody></table>}
      </>}
    </div>
  );
}
