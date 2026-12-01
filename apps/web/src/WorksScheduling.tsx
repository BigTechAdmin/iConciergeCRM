import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { brandHex, fmtDate, useFlash, StatusChip } from './ui';
import { ensureLeaflet, watchTiles, osmTileUrl, osmAttribution } from './MapView';
import './styles/screens/works-map.css';

/* =============================================================================
 * WORKS SCHEDULING AND MY JOBS (Job Costing, build 23).
 *
 *   WorksScheduling  a board of officers and crews by day, with the open work
 *                    that has nothing scheduled beside it; scheduling, moving
 *                    and cancelling visits; a warning when an officer is booked
 *                    twice; the day's visits on a map; the crews
 *   MyJobs           the field officer's day on a phone: their own and their
 *                    crew's visits on a map and in a list, in time order, with
 *                    directions, moved on the way, on site, paused, completed
 *                    or could not be done
 *
 * The map is OpenStreetMap (or Google, as the council has set it). Where the
 * internet map cannot be reached, the visits are drawn on a plain plan of the
 * area instead, so the order and spread of the day can still be seen.
 * ===========================================================================*/
const ST: Record<string, [string, string]> = {
  scheduled: ['Scheduled', 'var(--lg-grey-550)'], en_route: ['On the way', 'var(--lg-warning)'], on_site: ['On site', 'var(--lg-warning)'], paused: ['Paused', 'var(--lg-warning)'],
  completed: ['Completed', 'var(--lg-success)'], unable: ['Could not be done', 'var(--lg-red-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'],
};
const PRI: Record<string, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };
const chip = (s: string) => <StatusChip label={(ST[s] || [s])[0]} color={(ST[s] || ['', 'var(--lg-grey-550)'])[1]} />;
const err = (e: any) => String(e?.message || e);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s: string, n: number) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const dayName = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
const tokenColour = (name: string) => { try { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (v) return v; } catch { /* no document */ } return brandHex(); };
const STATUS_TOKEN: Record<string, string> = { completed: '--lg-success', unable: '--lg-red-550', cancelled: '--lg-grey-550', en_route: '--lg-warning', on_site: '--lg-warning', paused: '--lg-warning' };

export type MapPoint = { id: string; lat: number | null; lng: number | null; label: string; status: string; seq?: number };

/** The visits on a map. Falls back to a plain plan when the map cannot load. */
export function JobsMap({ points, onPick, tall = false, route = true }: { points: MapPoint[]; onPick?: (id: string) => void; tall?: boolean; route?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const layer = useRef<any>(null);
  const [failed, setFailed] = useState(false);
  const located = points.filter((p) => p.lat != null && p.lng != null) as Array<MapPoint & { lat: number; lng: number }>;
  useEffect(() => {
    let cancelled = false;
    ensureLeaflet().then((L) => {
      if (cancelled || !el.current) return;
      if (!map.current) {
        map.current = L.map(el.current).setView([-33.87, 151.21], 11);
        watchTiles(L.tileLayer(osmTileUrl(), { attribution: osmAttribution(), maxZoom: 19 }).addTo(map.current), () => { if (!cancelled) setFailed(true); });
      }
      if (layer.current) layer.current.remove();
      layer.current = L.layerGroup().addTo(map.current);
      for (const p of located) {
        const colour = tokenColour(STATUS_TOKEN[p.status] || '--lg-brand');
        const m = L.circleMarker([p.lat, p.lng], { radius: 9, color: colour, fillColor: colour, fillOpacity: 0.85, weight: 2 }).addTo(layer.current);
        m.bindTooltip(`${p.seq != null ? p.seq + '. ' : ''}${p.label}`, { permanent: located.length <= 12, direction: 'top' });
        if (onPick) m.on('click', () => onPick(p.id));
      }
      if (located.length) map.current.fitBounds(located.map((p) => [p.lat, p.lng]), { padding: [30, 30], maxZoom: 16 });
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(located.map((p) => [p.id, p.lat, p.lng, p.status, p.seq]))]);
  const cls = `lg-works-map ${tall ? 'lg-works-map--tall' : ''}`;
  if (failed) return <PlainPlan points={located} onPick={onPick} className={cls} route={route} />;
  return (<div>
    <div ref={el} className={cls} role="img" aria-label={`Map of ${located.length} visit${located.length === 1 ? '' : 's'}`} />
    {points.length > located.length && <div className="lg-fs-xs lg-text-muted lg-mt-1">{points.length - located.length} visit{points.length - located.length === 1 ? ' has' : 's have'} no location yet: set one on the visit, or give the job an asset, request or property.</div>}
  </div>);
}

/** A plain plan of where the visits are, relative to each other, for when the
 *  internet map cannot be reached. North is up. */
function PlainPlan({ points, onPick, className, route }: { points: Array<MapPoint & { lat: number; lng: number }>; onPick?: (id: string) => void; className: string; route: boolean }) {
  if (!points.length) return <div className={`${className} lg-works-map--empty`}><span className="lg-text-muted">No visits with a location to show.</span></div>;
  const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = Math.max(maxLat - minLat, 0.002), spanLng = Math.max(maxLng - minLng, 0.002);
  const midLat = (minLat + maxLat) / 2, midLng = (minLng + maxLng) / 2;
  const x = (lng: number) => 300 + ((lng - midLng) / spanLng) * 480, y = (lat: number) => 150 - ((lat - midLat) / spanLat) * 220;
  const right = (lng: number) => x(lng) > 360;
  const km = Math.round(spanLng * 111 * Math.cos((minLat * Math.PI) / 180) * 10) / 10;
  const ordered = [...points].filter((p) => p.seq != null).sort((a, b) => (a.seq! - b.seq!));
  return (
    <div className={`${className} lg-works-map--plan`}>
      <svg viewBox="0 0 600 300" className="lg-works-map__svg" role="img" aria-label={`Plan of ${points.length} visits; the map could not be loaded`}>
        <rect x="1" y="1" width="598" height="298" className="lg-works-map__frame" />
        {route && ordered.length > 1 && <polyline className="lg-works-map__route" points={ordered.map((p) => `${x(p.lng)},${y(p.lat)}`).join(' ')} />}
        {points.map((p) => (
          <g key={p.id} className={`lg-works-map__pin lg-works-map__pin--${p.status}`} onClick={() => onPick?.(p.id)} role={onPick ? 'button' : undefined} aria-label={p.label}>
            <circle cx={x(p.lng)} cy={y(p.lat)} r="11" />
            <text x={x(p.lng)} y={y(p.lat) + 4} textAnchor="middle" className="lg-works-map__pin-text">{p.seq ?? ''}</text>
            <text x={right(p.lng) ? x(p.lng) - 15 : x(p.lng) + 15} y={y(p.lat) + 4} textAnchor={right(p.lng) ? 'end' : 'start'} className="lg-works-map__label">{p.label.length > 30 ? p.label.slice(0, 29) + '…' : p.label}</text>
          </g>
        ))}
        <text x="560" y="24" textAnchor="middle" className="lg-works-map__label">N ↑</text>
        <text x="40" y="292" className="lg-works-map__label">About {km} km across</text>
      </svg>
      <div className="lg-fs-xs lg-text-muted lg-mt-1">The street map could not be loaded (it needs the internet), so the visits are shown on a plain plan.</div>
    </div>
  );
}

// ---- the board ----------------------------------------------------------------------
export function WorksScheduling({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [from, setFrom] = useState(ymd(new Date()));
  const [board, setBoard] = useState<any>(null); const [unsched, setUnsched] = useState<any[]>([]); const [e, setE] = useState<string | null>(null);
  const [open, setOpen] = useState<any>(null); const [scheduling, setScheduling] = useState<any>(null); const [mapDay, setMapDay] = useState<string | null>(null); const [crewsOpen, setCrewsOpen] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => Promise.all([api.wsBoard(from, addDays(from, 6)), api.wsUnscheduled()]).then(([b, u]) => { setE(null); setBoard(b); setUnsched(u); }).catch((x) => setE(err(x)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from]);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const rows = useMemo(() => {
    const m = new Map<string, { key: string; label: string; visits: any[] }>();
    for (const v of board?.visits || []) {
      const k = v.assignedUserId ? `u:${v.assignedUserId}` : `c:${v.crewId}`;
      if (!m.has(k)) m.set(k, { key: k, label: v.assignedUserId ? `${v.assignedTo}${v.crewName ? ` (${v.crewName})` : ''}` : `${v.crewName} (crew)`, visits: [] });
      m.get(k)!.visits.push(v);
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [board]);
  const dayVisits = (board?.visits || []).filter((v: any) => v.scheduledDate === mapDay);
  return (<>
    <p className="lg-fs-md lg-mt-0">Schedule visits to do the work on jobs and work orders: who goes, the day, the time and how long it takes. Officers see their visits in My Jobs, on a map, and move them through the day from their phone.</p>
    {flashRegion}{e && <div className="lg-err lg-mb-3" role="alert">{e}</div>}
    {!!board?.clashes?.length && <div className="lg-err lg-mb-3" role="alert">{board.clashes.map((c: any) => `${c.assignedTo} is booked for ${c.visits.join(' and ')} at overlapping times on ${fmtDate(c.date)}.`).join(' ')}</div>}
    <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-wrap">
      <button className="lg-btn--ghost lg-btn--sm" onClick={() => setFrom(addDays(from, -7))}>Previous week</button>
      <DateInput type="date" className="lg-input lg-m-0" aria-label="Week starting" value={from} onChange={(ev) => ev.target.value && setFrom(ev.target.value)} />
      <button className="lg-btn--ghost lg-btn--sm" onClick={() => setFrom(addDays(from, 7))}>Next week</button>
      <button className="lg-btn--ghost lg-btn--sm" onClick={() => setFrom(ymd(new Date()))}>This week</button>
      {canConfig && <button className="lg-btn--ghost lg-btn--sm" onClick={() => setCrewsOpen(true)}>Crews…</button>}
    </div>
    <div className="lg-works-board">
      <table className="lg-table lg-works-board__grid"><thead><tr><th>Officer or crew</th>{days.map((d) => <th key={d}><button className="lg-btn--ghost lg-btn--sm" onClick={() => setMapDay(mapDay === d ? null : d)} aria-pressed={mapDay === d}>{dayName(d)}</button></th>)}</tr></thead>
        <tbody>
          {rows.map((r) => <tr key={r.key}><th scope="row">{r.label}</th>{days.map((d) => <td key={d}>{r.visits.filter((v) => v.scheduledDate === d).map((v) => (
            <button key={v.id} className={`lg-works-board__visit lg-works-board__visit--${v.status}`} onClick={() => setOpen(v)}>
              <span className="lg-fw-700">{v.startTime || 'Any time'}</span> {v.jobNumber}<span className="lg-block lg-fs-xs">{v.jobName}</span><span className="lg-block lg-fs-xs">{(ST[v.status] || [v.status])[0]}{v.priority !== 'normal' ? ` · ${PRI[v.priority]}` : ''}</span>
            </button>))}</td>)}</tr>)}
          {!rows.length && <tr><td colSpan={8} className="lg-text-muted">Nothing scheduled this week.</td></tr>}
        </tbody></table>
    </div>
    {mapDay && <div className="lg-mt-4"><h3 className="lg-mt-0">Visits on {dayName(mapDay)}</h3><JobsMap tall route={false} points={dayVisits.map((v: any, i: number) => ({ id: v.id, lat: v.lat, lng: v.lng, label: `${v.startTime || ''} ${v.jobNumber} ${v.assignedTo || v.crewName}`.trim(), status: v.status, seq: i + 1 }))} onPick={(id) => setOpen(dayVisits.find((v: any) => v.id === id))} /></div>}
    <h3>Open work with nothing scheduled ({unsched.length})</h3>
    <table className="lg-table lg-table--plain"><thead><tr><th>Reference</th><th>Job or work order</th><th>Where</th><th>Responsible</th><th></th></tr></thead>
      <tbody>{unsched.map((j) => <tr key={j.id}><td>{j.jobNumber}</td><td>{j.name}{j.requestNumber ? <div className="lg-fs-xs lg-text-muted">From request {j.requestNumber}</div> : null}</td><td>{j.where || ''}{j.lastVisit ? <div className="lg-fs-xs lg-text-muted">Last visit {j.lastVisit.visitNumber} {(ST[j.lastVisit.status] || [j.lastVisit.status])[0].toLowerCase()} on {fmtDate(j.lastVisit.date)}: close the job if the work is finished</div> : null}</td><td>{j.responsibleOfficer || ''}</td><td>{canEdit && <button className="lg-btn" onClick={() => setScheduling(j)}>Schedule…</button>}</td></tr>)}
        {!unsched.length && <tr><td colSpan={5} className="lg-text-muted">Every open job has a visit scheduled.</td></tr>}</tbody></table>
    {scheduling && <VisitForm job={scheduling} onClose={(msg) => { setScheduling(null); if (msg) setFlash(msg); load(); }} />}
    {open && <VisitDrawer visit={open} canEdit={canEdit} onClose={(msg) => { setOpen(null); if (msg) setFlash(msg); load(); }} />}
    {crewsOpen && <CrewsDrawer onClose={() => { setCrewsOpen(false); load(); }} />}
  </>);
}

function useWho() {
  const [users, setUsers] = useState<any[]>([]); const [crews, setCrews] = useState<any[]>([]);
  useEffect(() => { api.wsUsers().then(setUsers).catch(() => setUsers([])); api.wsCrews().then(setCrews).catch(() => setCrews([])); }, []);
  return { users, crews };
}

function VisitForm({ job, visit, onClose }: { job?: any; visit?: any; onClose: (msg?: string) => void }) {
  const form = useDialogForm();
  const { users, crews } = useWho();
  const [f, setF] = useState<Record<string, any>>(visit ? { assignedUserId: visit.assignedUserId || '', crewId: visit.crewId || '', scheduledDate: visit.scheduledDate, startTime: visit.startTime || '', durationMinutes: visit.durationMinutes, priority: visit.priority, instructions: visit.instructions || '' } : { scheduledDate: ymd(new Date()), durationMinutes: 60, priority: 'normal' });
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, assignedUserId: f.assignedUserId || null, crewId: f.crewId || null, durationMinutes: Number(f.durationMinutes) };
      const r: any = visit ? await api.wsReschedule(visit.id, body) : await api.wsSchedule({ jobId: job.id, ...body });
      onClose(`${r.visitNumber} ${visit ? 'moved' : 'scheduled'} for ${fmtDate(r.scheduledDate)}${r.startTime ? ` at ${r.startTime}` : ''}.${r.clashes?.length ? ' Note: that officer is already booked at an overlapping time.' : ''}`);
    } catch (x) { form.fail(err(x)); } finally { setBusy(false); }
  };
  return (
    <Drawer title={visit ? `Move visit ${visit.visitNumber}` : `Schedule ${job.jobNumber}`} width={620} onClose={() => onClose()}
      footer={<><button className="lg-btn--ghost" onClick={() => onClose()}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{visit ? 'Move' : 'Schedule'}</button></>}>
      {form.banner}
      {job && <p className="lg-mt-0"><b>{job.name}</b>{job.where ? <span className="lg-block lg-text-muted">{job.where}</span> : null}</p>}
      <label className="lg-label" htmlFor={form.id('u')}>Officer</label>
      <select id={form.id('u')} className="lg-input" value={f.assignedUserId || ''} onChange={(e) => set('assignedUserId', e.target.value)}><option value="">No officer (crew only)</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      <label className="lg-label" htmlFor={form.id('c')}>Crew</label>
      <select id={form.id('c')} className="lg-input" value={f.crewId || ''} onChange={(e) => set('crewId', e.target.value)}><option value="">No crew</option>{crews.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <label className="lg-label" htmlFor={form.id('d')}>Day<RequiredMark /></label><DateInput {...form.require('d', 'Day', f.scheduledDate || '')} type="date" className="lg-input" value={f.scheduledDate || ''} onChange={(e) => set('scheduledDate', e.target.value)} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('t')}>Start time</label><input id={form.id('t')} type="time" className="lg-input" value={f.startTime || ''} onChange={(e) => set('startTime', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('m')}>Minutes it takes</label><input id={form.id('m')} type="number" min={5} max={1440} step={5} className="lg-input" value={f.durationMinutes} onChange={(e) => set('durationMinutes', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('p')}>Priority</label><select id={form.id('p')} className="lg-input" value={f.priority} onChange={(e) => set('priority', e.target.value)}>{Object.entries(PRI).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      <label className="lg-label" htmlFor={form.id('i')}>Instructions for the crew</label><textarea id={form.id('i')} className="lg-input" rows={3} value={f.instructions || ''} onChange={(e) => set('instructions', e.target.value)} />
    </Drawer>
  );
}

function VisitDrawer({ visit, canEdit, onClose }: { visit: any; canEdit: boolean; onClose: (msg?: string) => void }) {
  const form = useDialogForm();
  const [mode, setMode] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const open = ['scheduled', 'en_route', 'on_site', 'paused'].includes(visit.status);
  if (mode === 'move') return <VisitForm visit={visit} onClose={onClose} />;
  const cancel = async () => { setBusy(true); try { await api.wsCancel(visit.id, { note }); onClose(`${visit.visitNumber} cancelled.`); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  return (
    <Drawer title={`Visit ${visit.visitNumber} · ${visit.jobNumber}`} width={620} onClose={() => onClose()}
      footer={mode === 'cancel' ? <><button className="lg-btn--ghost" onClick={() => setMode('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(cancel, { busy })} className="lg-btn">Cancel the visit</button></>
        : <><button className="lg-btn--ghost" onClick={() => onClose()}>Close</button>{canEdit && open && <button className="lg-btn--ghost" onClick={() => setMode('cancel')}>Cancel…</button>}{canEdit && ['scheduled', 'paused'].includes(visit.status) && <button className="lg-btn" onClick={() => setMode('move')}>Move or reassign…</button>}</>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Job</th><td>{visit.jobNumber} {visit.jobName}</td></tr><tr><th>Where</th><td>{visit.where || (visit.pointFrom === 'visit' ? `The point set on the visit (${visit.lat.toFixed(5)}, ${visit.lng.toFixed(5)})` : 'No location')}{visit.pointFrom ? <span className="lg-block lg-fs-xs lg-text-muted">Placed from the {visit.pointFrom}</span> : null}</td></tr>
        <tr><th>Who</th><td>{[visit.assignedTo, visit.crewName && `${visit.crewName} crew`].filter(Boolean).join(', ')}</td></tr>
        <tr><th>When</th><td>{fmtDate(visit.scheduledDate)} {visit.startTime || 'any time'}, {visit.durationMinutes} minutes · {PRI[visit.priority]}</td></tr>
        {visit.instructions && <tr><th>Instructions</th><td>{visit.instructions}</td></tr>}
        <tr><th>Status</th><td>{chip(visit.status)}{visit.minutesOnSite ? ` ${visit.minutesOnSite} minutes on site` : ''}{visit.outcomeNote ? <div>{visit.outcomeNote}</div> : null}</td></tr>
      </tbody></table>
      {visit.lat != null && <JobsMap points={[{ id: visit.id, lat: visit.lat, lng: visit.lng, label: visit.jobNumber, status: visit.status }]} />}
      {mode === 'cancel' && <><label className="lg-label" htmlFor={form.id('n')}>Why<RequiredMark /></label><textarea {...form.require('n', 'Why', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
    </Drawer>
  );
}

function CrewsDrawer({ onClose }: { onClose: () => void }) {
  const form = useDialogForm();
  const { users, crews: initial } = useWho();
  const [crews, setCrews] = useState<any[]>([]); const [edit, setEdit] = useState<any>(null); const [busy, setBusy] = useState(false);
  useEffect(() => setCrews(initial), [initial]);
  const save = async () => { setBusy(true); try { setCrews(await api.wsSaveCrew(edit)); setEdit(null); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  return (
    <Drawer title="Crews" width={640} onClose={onClose}
      footer={edit ? <><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Back</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Save the crew</button></> : <><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={() => setEdit({ name: '', memberIds: [], isActive: true })}>New crew…</button></>}>
      {form.banner}
      {!edit && <table className="lg-table lg-table--plain"><thead><tr><th>Crew</th><th>Leader</th><th>Members</th><th></th></tr></thead>
        <tbody>{crews.map((c) => <tr key={c.id}><td>{c.name}{!c.isActive ? ' (not active)' : ''}</td><td>{c.leader || ''}</td><td>{(c.members || []).map((m: any) => m.name).join(', ')}</td><td><button className="lg-btn--ghost lg-btn--sm" onClick={() => setEdit({ id: c.id, name: c.name, leaderUserId: c.leaderUserId || '', isActive: c.isActive, memberIds: (c.members || []).map((m: any) => m.id) })}>Edit</button></td></tr>)}</tbody></table>}
      {edit && <>
        <label className="lg-label" htmlFor={form.id('n')}>Name<RequiredMark /></label><input {...form.require('n', 'Name', edit.name)} className="lg-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        <label className="lg-label" htmlFor={form.id('l')}>Leader</label><select id={form.id('l')} className="lg-input" value={edit.leaderUserId || ''} onChange={(e) => setEdit({ ...edit, leaderUserId: e.target.value })}><option value="">None</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <fieldset className="lg-mt-3"><legend className="lg-label">Members</legend>{users.map((u) => <label key={u.id} className="lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={edit.memberIds.includes(u.id)} onChange={(e) => setEdit({ ...edit, memberIds: e.target.checked ? [...edit.memberIds, u.id] : edit.memberIds.filter((x: string) => x !== u.id) })} /> {u.name}</label>)}</fieldset>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
      </>}
    </Drawer>
  );
}

// ---- my jobs (phone) ------------------------------------------------------------------
const where = () => new Promise<any>((res) => { if (!navigator.geolocation) return res(null); navigator.geolocation.getCurrentPosition((p) => res({ latitude: p.coords.latitude, longitude: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 10000 }); });

export function MyJobs() {
  const [date, setDate] = useState(ymd(new Date()));
  const [data, setData] = useState<any>(null); const [e, setE] = useState<string | null>(null); const [busy, setBusy] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<{ v: any; action: 'complete' | 'unable' } | null>(null); const [note, setNote] = useState('');
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.wsMy(date).then((r) => { setE(null); setData(r); }).catch((x) => setE(err(x)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [date]);
  const act = async (v: any, action: string, body: any = {}) => {
    setBusy(v.id);
    try { const pos = ['complete', 'unable'].includes(action) ? await where() : null; await api.wsStatus(v.id, { action, ...body, ...(pos || {}) }); setFlash(`${v.visitNumber}: ${action === 'en_route' ? 'on the way' : action === 'arrive' ? 'on site' : action === 'pause' ? 'paused' : action === 'complete' ? 'completed' : 'recorded as not done'}.`); setFinishing(null); setNote(''); load(); }
    catch (x) { setE(err(x)); } finally { setBusy(null); }
  };
  const visits = data?.visits || [];
  const directions = (v: any) => (v.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${v.lat},${v.lng}` : null);
  return (<div className="lg-my-jobs">
    {flashRegion}{e && <div className="lg-err lg-mb-3" role="alert">{e}</div>}
    <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-wrap">
      <button className="lg-btn--ghost lg-btn--sm" onClick={() => setDate(addDays(date, -1))}>Previous day</button>
      <b>{dayName(date)}</b>
      <button className="lg-btn--ghost lg-btn--sm" onClick={() => setDate(addDays(date, 1))}>Next day</button>
      {date !== ymd(new Date()) && <button className="lg-btn--ghost lg-btn--sm" onClick={() => setDate(ymd(new Date()))}>Today</button>}
    </div>
    <JobsMap tall points={visits.map((v: any, i: number) => ({ id: v.id, lat: v.lat, lng: v.lng, label: `${v.startTime || ''} ${v.jobName}`.trim(), status: v.status, seq: i + 1 }))} onPick={(id) => document.getElementById(`visit-${id}`)?.scrollIntoView({ behavior: 'smooth' })} />
    {!visits.length && data && <p className="lg-text-muted">Nothing scheduled for you or your crew on this day.</p>}
    {visits.map((v: any, i: number) => (
      <div key={v.id} id={`visit-${v.id}`} className="lg-my-jobs__card">
        <div className="lg-flex lg-justify-between lg-items-center lg-gap-2"><b>{i + 1}. {v.startTime || 'Any time'} · {v.jobName}</b>{chip(v.status)}</div>
        <div className="lg-fs-md">{v.where || (v.pointFrom === 'visit' ? 'At the point on the map' : 'No location given')}</div>
        <div className="lg-fs-sm lg-text-muted">{v.visitNumber} · {v.jobNumber}{v.crewName ? ` · ${v.crewName} crew` : ''} · {v.durationMinutes} minutes{v.priority !== 'normal' ? ` · ${PRI[v.priority]}` : ''}{v.carriedOver ? ` · carried over from ${dayName(v.scheduledDate)}` : ''}</div>
        {v.instructions && <div className="lg-fs-md lg-mt-1">{v.instructions}</div>}
        {v.outcomeNote && <div className="lg-fs-md lg-mt-1">{v.outcomeNote}</div>}
        <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
          {directions(v) && <a className="lg-btn--ghost lg-btn--sm" href={directions(v)!} target="_blank" rel="noopener noreferrer">Directions</a>}
          {['scheduled', 'paused'].includes(v.status) && <button className="lg-btn--ghost lg-btn--sm" disabled={busy === v.id} onClick={() => act(v, 'en_route')}>On my way</button>}
          {['scheduled', 'en_route', 'paused'].includes(v.status) && <button className="lg-btn" disabled={busy === v.id} onClick={() => act(v, 'arrive')}>Arrived</button>}
          {v.status === 'on_site' && <button className="lg-btn--ghost lg-btn--sm" disabled={busy === v.id} onClick={() => act(v, 'pause')}>Pause</button>}
          {['on_site', 'paused'].includes(v.status) && <button className="lg-btn" onClick={() => { setNote(''); setFinishing({ v, action: 'complete' }); }}>Complete…</button>}
          {['scheduled', 'en_route', 'on_site', 'paused'].includes(v.status) && <button className="lg-btn--ghost lg-btn--sm" onClick={() => { setNote(''); setFinishing({ v, action: 'unable' }); }}>Could not do it…</button>}
        </div>
        {finishing && finishing.v.id === v.id && <div className="lg-mt-2">
          <label className="lg-label" htmlFor={`n-${v.id}`}>{finishing!.action === 'complete' ? 'What was done (goes on the job’s field records)' : 'Why it could not be done'}{finishing!.action === 'unable' && <RequiredMark />}</label>
          <textarea id={`n-${v.id}`} className="lg-input" rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} />
          <div className="lg-flex lg-gap-2 lg-mt-2"><button className="lg-btn--ghost lg-btn--sm" onClick={() => setFinishing(null)}>Back</button><button className="lg-btn" disabled={busy === v.id || (finishing!.action === 'unable' && !note.trim())} onClick={() => act(v, finishing!.action, { note })}>{finishing!.action === 'complete' ? 'Complete' : 'Record it'}</button></div>
        </div>}
      </div>
    ))}
    <p className="lg-fs-xs lg-text-muted lg-mt-3">Photographs go on the job from Field Records.</p>
  </div>);
}
