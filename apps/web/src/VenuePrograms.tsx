import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import './styles/screens/batch4.css';

/* =============================================================================
 * PROGRAMS (M18 BR-13) AND WHAT THE PUBLIC VENUE VIEW SHOWS (BR-16)
 * ========================================================================== */
const when = (d: any) => (d ? new Date(d).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const iso = (v: string) => (v ? new Date(v).toISOString() : null);
const STATUS: Record<string, string> = { registered: 'Registered', waitlisted: 'Waiting', offered: 'Offered a place', cancelled: 'Cancelled', lapsed: 'Offer lapsed', declined: 'Offer declined' };

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e.message); return null; } };
  return { go, setMsg, show: <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-mb-2 lg-venue-programs__card" role="status">{msg}</div>}</> };
}

export function VenueProgramsPanel({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [rows, setRows] = useState<any[]>([]); const [open, setOpen] = useState<any>(null); const [ed, setEd] = useState<any>(null);
  const [venues, setVenues] = useState<any[]>([]); const [conv, setConv] = useState<any[] | null>(null); const [marks, setMarks] = useState<Record<string, boolean>>({}); const [session, setSession] = useState('');
  const load = () => go(async () => setRows(await api.vpGet('')));
  const openP = (id: string) => go(async () => { const p = await api.vpGet(id); setOpen(p); setSession(p.sessions[0]?.id || ''); setMarks({}); });
  useEffect(() => { load(); api.venues().then(setVenues).catch(() => undefined); }, []);
  return (
    <div>{show}
      <section className="lg-p-4 lg-mt-4 lg-venue-programs__panel-section"><h3 className="lg-fs-lg lg-text-brand lg-venue-programs__panel-heading">Programs</h3>
        <div className="lg-text-muted lg-fs-md">Workshops, classes and school holiday programs. Ages are checked at registration against each child's date of birth on the first session. When a program is full, registrations wait; a place that comes free is offered to the next person with the program's time limit to accept, and the fee is raised when they accept.</div>
        <table className="lg-table"><thead><tr><th className="lg-th">Program</th><th className="lg-th">Ages</th><th className="lg-th">First session</th><th className="lg-th">Places</th><th className="lg-th">Waiting</th><th className="lg-th">Fee</th><th className="lg-th"></th></tr></thead>
          <tbody>{rows.map((p) => <tr key={p.id}><td className="lg-td">{p.name}</td><td className="lg-td">{p.minAge ?? 'any'} to {p.maxAge ?? 'any'}</td><td className="lg-td">{when(p.firstSession)}</td><td className="lg-td">{p.taken} of {p.capacity}</td><td className="lg-td">{p.waitlisted}</td><td className="lg-td">{fmtMoney(p.fee)}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => openP(p.id)}>Open</button></td></tr>)}</tbody></table>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          {canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ name: '', capacity: 10, fee: 0, offerHours: 48, registrationsOpen: true, sessions: [{ startsAt: '', endsAt: '' }] })}>Add a program</button>}
          <button type="button" className="lg-btn--ghost" onClick={() => go(async () => setConv(await api.vpGet('reports/conversion')))}>Waitlist conversion report</button>
        </div>
        {ed && <div className="lg-p-4 lg-mt-4 lg-venue-programs__panel-card"><div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Name<input className="lg-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></label>
          <label className="lg-label">Venue<select className="lg-input" value={ed.venueId || ''} onChange={(e) => setEd({ ...ed, venueId: e.target.value })}><option value="">Not set</option>{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label className="lg-label">Youngest<input type="number" className="lg-input" value={ed.minAge ?? ''} onChange={(e) => setEd({ ...ed, minAge: e.target.value })} /></label>
          <label className="lg-label">Oldest<input type="number" className="lg-input" value={ed.maxAge ?? ''} onChange={(e) => setEd({ ...ed, maxAge: e.target.value })} /></label>
          <label className="lg-label">Places<input type="number" className="lg-input" value={ed.capacity} onChange={(e) => setEd({ ...ed, capacity: e.target.value })} /></label>
          <label className="lg-label">Fee<input type="number" className="lg-input" value={ed.fee} onChange={(e) => setEd({ ...ed, fee: e.target.value })} /></label>
          <label className="lg-label">Hours to accept an offer<input type="number" className="lg-input" value={ed.offerHours} onChange={(e) => setEd({ ...ed, offerHours: e.target.value })} /></label></div>
          <label className="lg-label">Description<textarea className="lg-input" value={ed.description || ''} onChange={(e) => setEd({ ...ed, description: e.target.value })} /></label>
          {ed.sessions.map((s: any, i: number) => <div key={i} className="lg-flex lg-gap-2"><label className="lg-label">Session from<input type="datetime-local" className="lg-input" value={s.startsAt} onChange={(e) => { const n = [...ed.sessions]; n[i] = { ...s, startsAt: e.target.value }; setEd({ ...ed, sessions: n }); }} /></label>
            <label className="lg-label">To<input type="datetime-local" className="lg-input" value={s.endsAt} onChange={(e) => { const n = [...ed.sessions]; n[i] = { ...s, endsAt: e.target.value }; setEd({ ...ed, sessions: n }); }} /></label></div>)}
          <button type="button" className="lg-btn--ghost" onClick={() => setEd({ ...ed, sessions: [...ed.sessions, { startsAt: '', endsAt: '' }] })}>Add a session</button>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vpPost('', { ...ed, venueId: ed.venueId || null, sessions: ed.sessions.filter((s: any) => s.startsAt).map((s: any) => ({ startsAt: iso(s.startsAt), endsAt: iso(s.endsAt) })) }), () => { setEd(null); setMsg('Program saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div></div>}
        {conv && <table className="lg-table lg-mt-3" ><thead><tr><th className="lg-th">Program</th><th className="lg-th">Registered</th><th className="lg-th">Joined the waitlist</th><th className="lg-th">Offers</th><th className="lg-th">Accepted</th><th className="lg-th">Declined</th><th className="lg-th">Lapsed</th><th className="lg-th">Conversion</th><th className="lg-th">Attendances</th></tr></thead>
          <tbody>{conv.map((c) => <tr key={c.id}><td className="lg-td">{c.name}</td><td className="lg-td">{c.registered}</td><td className="lg-td">{c.joinedWaitlist}</td><td className="lg-td">{c.offers}</td><td className="lg-td">{c.accepted}</td><td className="lg-td">{c.declined}</td><td className="lg-td">{c.lapsed}</td><td className="lg-td">{c.conversionPct == null ? '' : `${c.conversionPct}%`}</td><td className="lg-td">{c.attendances}</td></tr>)}</tbody></table>}
      </section>
      {open && <section className="lg-p-4 lg-mt-4 lg-venue-programs__panel-section"><h3 className="lg-fs-lg lg-text-brand lg-venue-programs__panel-heading">{open.name}</h3>
        <div className="lg-text-muted lg-fs-md">{open.capacity} places, ages {open.minAge ?? 'any'} to {open.maxAge ?? 'any'}, {fmtMoney(open.fee)}. {open.sessions.length} sessions.</div>
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEd({ ...open, sessions: open.sessions.map((s: any) => ({ startsAt: s.startsAt.slice(0, 16), endsAt: s.endsAt.slice(0, 16) })) })}>Edit the program</button>}
        <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2"><label className="lg-label">Attendance for<select className="lg-input" value={session} onChange={(e) => { setSession(e.target.value); setMarks({}); }}>{open.sessions.map((s: any) => <option key={s.id} value={s.id}>{when(s.startsAt)}</option>)}</select></label>
          {canEdit && session && <button type="button" className="lg-btn" onClick={() => go(() => api.vpPut(`sessions/${session}/attendance`, { marks: open.registrations.filter((r: any) => r.status === 'registered').map((r: any) => ({ registrationId: r.id, present: !!marks[r.id] })) }), () => { setMsg('Attendance saved.'); openP(open.id); })}>Save attendance</button>}</div>
        <table className="lg-table lg-mt-2" ><thead><tr><th className="lg-th">Participant</th><th className="lg-th">Age at start</th><th className="lg-th">Parent</th><th className="lg-th">Status</th><th className="lg-th">Attended</th><th className="lg-th">Present</th><th className="lg-th"></th></tr></thead>
          <tbody>{open.registrations.map((r: any) => <tr key={r.id}><td className="lg-td">{r.participant}</td><td className="lg-td">{r.ageAtStart}</td><td className="lg-td">{r.parent}</td><td className="lg-td">{STATUS[r.status]}{r.status === 'offered' ? ` until ${when(r.offerExpiresAt)}` : ''}</td><td className="lg-td">{r.attended}</td>
            <td className="lg-td">{r.status === 'registered' && <input type="checkbox" aria-label={`Present: ${r.participant}`} checked={!!marks[r.id]} onChange={(e) => setMarks({ ...marks, [r.id]: e.target.checked })} />}</td>
            <td className="lg-td">{canEdit && ['registered', 'waitlisted', 'offered'].includes(r.status) && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.vpPost(`registrations/${r.id}/cancel`, {}), (x) => { setMsg(x.offeredTo ? 'Cancelled; the place has been offered to the next person waiting.' : 'Cancelled.'); openP(open.id); })}>Cancel</button>}</td></tr>)}</tbody></table>
      </section>}
      <PublicView canConfig={canConfig} />
    </div>
  );
}

function PublicView({ canConfig }: { canConfig: boolean }) {
  const { go, show } = useMsg(); const [rows, setRows] = useState<any[]>([]);
  const load = () => go(async () => setRows(await api.vhGet('public-view')));
  useEffect(() => { load(); }, []);
  return (
    <section className="lg-p-4 lg-mt-4 lg-venue-programs__panel-section">{show}<h3 className="lg-fs-lg lg-text-brand lg-venue-programs__panel-heading">What the public venue view shows</h3>
      <div className="lg-text-muted lg-fs-md">Anybody can browse the venues shown here and see their free and booked times without an account; booking needs one. No hirer is ever named. A venue can be kept off the view, or shown with its name, type and capacity only.</div>
      <table className="lg-table"><thead><tr><th className="lg-th">Venue</th><th className="lg-th">Shown publicly</th><th className="lg-th">With its details</th></tr></thead>
        <tbody>{rows.map((v) => <tr key={v.id}><td className="lg-td">{v.name}</td>
          <td className="lg-td"><input type="checkbox" aria-label={`Shown publicly: ${v.name}`} checked={v.showPublicly} onChange={(e) => canConfig ? go(() => api.vhPut(`public-view/${v.id}`, { showPublicly: e.target.checked }), load) : undefined} /></td>
          <td className="lg-td"><input type="checkbox" aria-label={`With details: ${v.name}`} checked={v.publicDetails} onChange={(e) => canConfig ? go(() => api.vhPut(`public-view/${v.id}`, { publicDetails: e.target.checked }), load) : undefined} /></td></tr>)}</tbody></table>
    </section>
  );
}
