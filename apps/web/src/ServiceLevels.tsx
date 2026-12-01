import { ReactNode, useEffect, useState } from 'react';
import { api, downloadIncidentReport, downloadResponseTimesReport } from './api';
import { fmtDateTime, StatusChip } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * System Health: service levels (migration 0336).
 *
 *   Availability         WF-H1: twelve months, measured, against 99.9 per cent
 *   Planned maintenance  the only thing availability excludes, and only with notice
 *   Incidents            WF-H2, BR-E12: response and restoration against targets,
 *                        and the root cause report a Priority 1 cannot close without
 * ===========================================================================*/
const MUT = 'var(--lg-grey-550)';
const Chip = ({ ok, yes, no }: { ok: boolean | null; yes: string; no: string }) => ok === null
  ? <span className="lg-fs-sm lg-text-muted">open</span>
  : <StatusChip tone={ok ? 'good' : 'bad'} label={ok ? yes : no} />;
const Wrap = ({ label, children }: { label: string; children: ReactNode }) => <div role="region" aria-label={label} tabIndex={0} className="lg-service-levels__overflow-x-auto">{children}</div>;
const mins = (n: number | null) => (n == null ? '' : n < 120 ? `${n} min` : `${(n / 60).toFixed(1)} h`);

export function AvailabilityPanel() {
  const [d, setD] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.availability().then((x) => { setD(x); setErr(null); }).catch((e: any) => setErr(e.message || String(e))); }, []);
  return (<>
    <div className="lg-group-head lg-mt-6" >Availability</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {d && <>
      <div className="lg-fs-md lg-text-muted lg-mb-3 lg-service-levels__max-width-900px">
        Measured by iConciergeCRM itself: every running server records each minute that it is up, and any time no server was up is downtime.
        The target is {d.target} per cent each month. Only planned maintenance the council was told about at least {d.noticeDays} days ahead is taken out.
        {d.measuringSince ? ` Measuring since ${fmtDateTime(d.measuringSince)}.` : ' Nothing has been measured yet; it starts when the server next runs its checks.'}
      </div>
      <Wrap label="Availability by month">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last" scope="col">Month</th><th className="lg-th--last" scope="col">Availability</th><th className="lg-th--last" scope="col">Downtime</th><th className="lg-th--last" scope="col">Planned maintenance</th><th className="lg-th--last" scope="col">Target</th></tr></thead>
          <tbody>{d.months.filter((m: any) => m.measured).reverse().map((m: any) => (
            <tr key={m.month}>
              <td className="lg-td">{m.month}</td>
              <td className="lg-td"><b className="lg-text-brand">{m.availability == null ? '' : `${m.availability.toFixed(3)}%`}</b></td>
              <td className="lg-td">{m.downtimeMinutes} min</td>
              <td className="lg-td">{m.maintenanceMinutes ? `${m.maintenanceMinutes} min` : ''}</td>
              <td className="lg-td"><Chip ok={m.met} yes="Met" no="Missed" /></td>
            </tr>
          ))}
          {d.monthsMeasured === 0 && <tr><td className="lg-td" colSpan={5}><span className="lg-text-muted lg-italic">No month measured yet.</span></td></tr>}
          </tbody>
        </table>
      </Wrap>
      {d.outages.length > 0 && <>
        <div className="lg-fs-md lg-fw-600 lg-service-levels__margin-sp-3-0-sp-2">Outages in the last 90 days</div>
        <Wrap label="Outages">
          <table className="lg-table">
            <thead><tr><th className="lg-th--last" scope="col">From</th><th className="lg-th--last" scope="col">To</th><th className="lg-th--last" scope="col">Length</th></tr></thead>
            <tbody>{d.outages.map((o: any, i: number) => <tr key={i}><td className="lg-td">{fmtDateTime(o.from)}</td><td className="lg-td">{fmtDateTime(o.to)}</td><td className="lg-td">{mins(o.minutes)}</td></tr>)}</tbody>
          </table>
        </Wrap>
      </>}
    </>}
  </>);
}

export function MaintenancePanel() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = () => api.maintenanceWindows().then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, []);
  async function save() {
    try { const r = await api.addMaintenanceWindow(form); setNote(r.note); setForm(null); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value });
  return (<>
    <div className="lg-group-head lg-mt-6" >Planned maintenance</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {note && <div className="lg-banner lg-mb-3" role="status">{note}</div>}
    {!form && <button type="button" className="lg-btn--ghost lg-mb-3" onClick={() => setForm({ notifiedAt: new Date().toISOString().slice(0, 16) })}>Record planned maintenance</button>}
    {form && (
      <div className="lg-p-3 lg-mb-3 lg-service-levels__maintenance-panel-card">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Starts<input type="datetime-local" className="lg-input" value={form.startsAt || ''} onChange={set('startsAt')} /></label>
          <label className="lg-label">Ends<input type="datetime-local" className="lg-input" value={form.endsAt || ''} onChange={set('endsAt')} /></label>
          <label className="lg-label">Council told<input type="datetime-local" className="lg-input" value={form.notifiedAt || ''} onChange={set('notifiedAt')} /></label>
        </div>
        <label className="lg-label lg-block" >What it is for<input className="lg-input lg-w-full" value={form.reason || ''} onChange={set('reason')} /></label>
        <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button></div>
      </div>
    )}
    {rows.length > 0 && (
      <Wrap label="Planned maintenance">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last" scope="col">Starts</th><th className="lg-th--last" scope="col">Ends</th><th className="lg-th--last" scope="col">Why</th><th className="lg-th--last" scope="col">Council told</th><th className="lg-th--last" scope="col">Availability</th></tr></thead>
          <tbody>{rows.map((w) => (
            <tr key={w.id}><td className="lg-td">{fmtDateTime(w.startsAt)}</td><td className="lg-td">{fmtDateTime(w.endsAt)}</td><td className="lg-td">{w.reason}</td><td className="lg-td">{fmtDateTime(w.notifiedAt)}</td>
              <td className="lg-td"><Chip ok={w.excluded} yes="Excluded" no="Counts as downtime" /></td></tr>
          ))}</tbody>
        </table>
      </Wrap>
    )}
  </>);
}

export function IncidentsPanel() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const load = () => api.incidents().then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, []);
  async function raise() { try { await api.openIncident(open); setOpen(null); load(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function update(close = false) {
    try { await api.updateIncident(edit.id, { ...edit, close }); setEdit(null); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  const setO = (k: string) => (e: any) => setOpen({ ...open, [k]: e.target.value });
  const setE = (k: string) => (e: any) => setEdit({ ...edit, [k]: e.target.value });
  return (<>
    <div className="lg-group-head lg-mt-6" >Incidents</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <div className="lg-fs-md lg-text-muted lg-mb-3 lg-service-levels__max-width-900px">
      Priority 1 (the system down for the council): respond within 30 minutes and restore within 4 hours, with a root cause report.
      Priority 2: 1 hour and 8 hours. Priority 3: 4 hours and 3 days. Priority 4: 1 day. A Priority 1 cannot be closed without its root cause report.
    </div>
    {!open && <button type="button" className="lg-btn--ghost lg-mb-3" onClick={() => setOpen({ priority: 'P1' })}>Record an incident</button>}
    {open && (
      <div className="lg-p-3 lg-mb-3 lg-service-levels__maintenance-panel-card">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Priority<select className="lg-input" value={open.priority} onChange={setO('priority')}><option>P1</option><option>P2</option><option>P3</option><option>P4</option></select></label>
          <label className="lg-label">Reported<input type="datetime-local" className="lg-input" value={open.openedAt || ''} onChange={setO('openedAt')} /></label>
          <label className="lg-label">Reported by<input className="lg-input" value={open.reportedBy || ''} onChange={setO('reportedBy')} /></label>
          <label className="lg-label">Owner<input className="lg-input" value={open.ownerName || ''} onChange={setO('ownerName')} /></label>
        </div>
        <label className="lg-label lg-block" >What is wrong<input className="lg-input lg-w-full" value={open.summary || ''} onChange={setO('summary')} /></label>
        <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={raise}>Record</button><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Cancel</button></div>
      </div>
    )}
    {edit && (
      <div className="lg-p-3 lg-mb-3 lg-service-levels__maintenance-panel-card">
        <div className="lg-fw-700 lg-mb-2">{edit.reference}: {edit.summary}</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-2">
          {!edit.respondedAt && <button type="button" className="lg-btn--ghost" onClick={() => setEdit({ ...edit, respondedAt: 'now' })}>Responded now</button>}
          {!edit.restoredAt && <button type="button" className="lg-btn--ghost" onClick={() => setEdit({ ...edit, restoredAt: 'now' })}>Restored now</button>}
        </div>
        {(['impact', 'rootCause', 'resolution', 'prevention'] as const).map((k) => (
          <label key={k} className="lg-label lg-block" >{({ impact: 'Impact', rootCause: 'Root cause', resolution: 'What restored service', prevention: 'What will stop it happening again' } as any)[k]}
            <textarea className="lg-input lg-w-full lg-service-levels__min-height-50px" value={edit[k] || ''} onChange={setE(k)} /></label>
        ))}
        <div className="lg-flex lg-gap-2">
          <button type="button" className="lg-btn" onClick={() => update(false)}>Save</button>
          <button type="button" className="lg-btn--ghost" onClick={() => update(true)}>Save and close</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
        </div>
      </div>
    )}
    {rows.length > 0 && (
      <Wrap label="Incidents">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last" scope="col">Incident</th><th className="lg-th--last" scope="col">Priority</th><th className="lg-th--last" scope="col">Reported</th><th className="lg-th--last" scope="col">Response</th><th className="lg-th--last" scope="col">Restoration</th><th className="lg-th--last" scope="col">Report</th></tr></thead>
          <tbody>{rows.map((i) => (
            <tr key={i.id}>
              <td className="lg-td"><b className="lg-text-brand">{i.reference}</b> {i.summary}{i.closedAt ? ' (closed)' : ''}</td>
              <td className="lg-td">{i.priority}</td>
              <td className="lg-td lg-nowrap" >{fmtDateTime(i.openedAt)}</td>
              <td className="lg-td">{mins(i.respondMinutes)} <Chip ok={i.responseMet} yes="Met" no="Missed" /></td>
              <td className="lg-td">{i.target.restore == null ? '' : <>{mins(i.restoreMinutes)} <Chip ok={i.restoreMet} yes="Met" no="Missed" /></>}</td>
              <td className="lg-td">
                {!i.closedAt && <button type="button" className="lg-btn--ghost lg-fs-sm lg-mr-2 lg-service-levels__padding-sp-1-sp-3" onClick={() => setEdit({ ...i })}>Update</button>}
                <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-levels__padding-sp-1-sp-3" onClick={() => downloadIncidentReport(i.id, i.reference).catch((e: any) => setErr(e.message || String(e)))}>Root cause report</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </Wrap>
    )}
  </>);
}

/* ---- Response times by the month (WF-H4, BR-E10) -------------------------
   Every request is timed and the timings are kept by the hour, so this is a
   month of real use, not a test. The named transactions come first, the
   slowest routes after them. A percentile is read from timing buckets, so it
   is shown as "at or under" the bucket it falls in. */
const msText = (v: number | null) => (v == null ? '' : v > 30000 ? 'over 30 s' : v >= 1000 ? `≤ ${v / 1000} s` : `≤ ${v} ms`);
export function ResponseTimesPanel() {
  const [months, setMonths] = useState<any[]>([]);
  const [month, setMonth] = useState<string>('');
  const [d, setD] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.responseTimeMonths().then(setMonths).catch(() => setMonths([])); }, []);
  useEffect(() => { api.responseTimes(month || undefined).then((x) => { setD(x); setErr(null); }).catch((e: any) => setErr(e.message || String(e))); }, [month]);
  return (<>
    <div className="lg-group-head lg-mt-6" >Response times</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {d && <>
      <div className="lg-fs-md lg-text-muted lg-mb-3 lg-service-levels__max-width-900px">
        Every request this council's staff and residents make is timed. The target is the 95th percentile at or under {d.targetMs / 1000} seconds.
        {' '}{d.requests ? `${Number(d.requests).toLocaleString('en-AU')} requests measured in ${d.month}.` : `Nothing measured in ${d.month} yet.`}
      </div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
        {months.length > 0 && <>
          <label htmlFor="rt-month" className="lg-fs-md lg-text-muted">Month</label>
          <select id="rt-month" className="lg-input lg-m-0 lg-service-levels__width-140px" value={month || d.month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => <option key={m.month} value={m.month}>{m.month}</option>)}
          </select>
        </>}
        {d.requests > 0 && <button type="button" className="lg-btn--ghost" onClick={() => downloadResponseTimesReport(d.month).catch((e) => setErr(e.message || String(e)))}>Monthly report</button>}
      </div>
      <Wrap label="Response times for named transactions">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last" scope="col">Transaction</th><th className="lg-th--last" scope="col">Requests</th><th className="lg-th--last" scope="col">Median</th><th className="lg-th--last" scope="col">95th percentile</th><th className="lg-th--last" scope="col">Within 3 s</th><th className="lg-th--last" scope="col">Target</th></tr></thead>
          <tbody>{d.key.map((k: any) => (
            <tr key={k.route}>
              <td className="lg-td">{k.label}</td>
              <td className="lg-td">{k.count ? k.count.toLocaleString('en-AU') : <span className="lg-text-muted">none yet</span>}</td>
              <td className="lg-td">{msText(k.p50)}</td>
              <td className="lg-td"><b className="lg-text-brand">{msText(k.p95)}</b></td>
              <td className="lg-td">{k.underTarget == null ? '' : `${(k.underTarget * 100).toFixed(1)}%`}</td>
              <td className="lg-td">{k.meetsTarget == null ? '' : <Chip ok={k.meetsTarget} yes="Met" no="Over" />}</td>
            </tr>
          ))}</tbody>
        </table>
      </Wrap>
      {d.routes.length > 0 && <>
        <div className="lg-fs-md lg-fw-600 lg-service-levels__margin-sp-3-0-sp-2">Slowest routes this month</div>
        <Wrap label="Slowest routes">
          <table className="lg-table">
            <thead><tr><th className="lg-th--last" scope="col">Route</th><th className="lg-th--last" scope="col">Requests</th><th className="lg-th--last" scope="col">95th percentile</th><th className="lg-th--last" scope="col">Slowest</th></tr></thead>
            <tbody>{d.routes.slice(0, 10).map((x: any) => <tr key={x.route}><td className="lg-td"><code>{x.route}</code></td><td className="lg-td">{x.count.toLocaleString('en-AU')}</td><td className="lg-td">{msText(x.p95)}</td><td className="lg-td">{x.maxMs} ms</td></tr>)}</tbody>
          </table>
        </Wrap>
      </>}
    </>}
  </>);
}
