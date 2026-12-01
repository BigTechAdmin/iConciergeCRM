import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { MUT, fmtDateTime, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { CustomerTypeahead } from './CustomerTypeahead';
import { useCustomerOpener, CustomerNameLink, customerNameLink } from './CustomerDrawers';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import type { MenuAction } from './App';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';
import './styles/screens/appointments-calendar.css';

/* Customer Appointments (Concierge) — book an appointment for a customer with a
 * council host (Mayor, Deputy Mayor, an officer …). A list view and a month
 * calendar, with a double-booking guard on each host. */

export const APPOINTMENT_TABS: Array<{ key: string; label: string }> = [
  { key: 'list', label: 'Customer Appointments' },
  { key: 'calendar', label: 'Appointments Calendar' },
  { key: 'hosts', label: 'Manage Hosts' },
];

const TIME_OPTS = (() => { const o: string[] = []; for (let h = 0; h < 24; h++) for (const m of [0, 30]) o.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`); return o; })();
const pad = (n: number) => String(n).padStart(2, '0');
const isoFrom = (date: string, time: string) => date && time ? new Date(`${date}T${time}:00`).toISOString() : '';
const datePart = (iso?: string) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timePart = (iso?: string) => { if (!iso) return '10:00'; const d = new Date(iso); return `${pad(d.getHours())}:${pad(Math.floor(d.getMinutes() / 30) * 30)}`; };
/* Was `toLocaleString(undefined, …)`, which is the WORKSTATION's locale: the
   same appointment read "Fri, 05 Sep 2026" on one desk and "ven. 05 sept. 2026"
   on the next, and a machine set to US English turned a numeric date around
   entirely. One format for the whole product now — see fmtDateTime in ui.ts. */
const fmtDT = (iso?: string) => fmtDateTime(iso);
const fmtT = (iso?: string) => { if (!iso) return ''; const x = new Date(iso); return isNaN(x.getTime()) ? '' : `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
const STATUS_COLOR: Record<string, string> = {
  pending_confirmation: 'var(--lg-orange-650)', confirmed: 'var(--lg-info)', checked_in: 'var(--lg-teal-750-2)', checked_out: 'var(--lg-success)',
  cancelled: MUT, no_show: 'var(--lg-danger)',
  // legacy aliases (older rows) so they still render with a sensible colour
  scheduled: 'var(--lg-orange-650)', completed: 'var(--lg-success)',
};
const STATUS_LABEL: Record<string, string> = {
  pending_confirmation: 'Pending confirmation', confirmed: 'Confirmed', checked_in: 'Checked in', checked_out: 'Checked out',
  cancelled: 'Cancelled', no_show: 'No show', scheduled: 'Pending confirmation', completed: 'Checked out',
};
const TERMINAL = ['cancelled', 'checked_out', 'completed'];
// A host's working days, as ISO weekdays (1=Mon … 7=Sun) — the same shape the API
// stores and the resident app reads, so the three agree by construction.
const DAY_OPTS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
const hostDays = (v: any): number[] => (Array.isArray(v) ? v : String(v ?? '1,2,3,4,5').split(','))
  .map((x: any) => Number(String(x).trim())).filter((n: number) => n >= 1 && n <= 7);
/* `background: c + '22'` is a TRANSLUCENT fill: the chip is only a pale tint
   while what is behind it is white, and the text is the status colour at full
   strength on its own 13% wash, which is where the two narrowest contrast
   margins in the product were measured (4.495:1 and 4.496:1, both under the
   4.5:1 the standard asks for). chipColors() in ui.ts composites the tint over
   white, giving an OPAQUE background so a drawer header cannot show through, and
   darkens the text until it clears the threshold against it. Same appearance on
   a white surface, readable everywhere else. */
function Badge({ status }: { status: string }) {
  const c = STATUS_COLOR[status] || MUT;
  // Same colour, same shape, drawn by the shared chip. `borderRadius: 999` and
  // the kit's 20 are the same pill at this height, so nothing moves.
  return <StatusChip label={STATUS_LABEL[status] || (status || '').replace('_', ' ')} color={c} />;
}

export function AppointmentsWorkspace({ tab = 'list', action, canEdit = true }: { tab?: string; action?: MenuAction | null; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => { setT(tab); }, [tab]);
  const label = APPOINTMENT_TABS.find((x) => x.key === t)?.label || 'Appointments';
  /* ONE customer drawer for the module, threaded to the register's Customer
     column and to the appointment itself. Null without customers.view, and the
     name then stays the plain text it was.
     The month calendar is deliberately NOT given it: each of its rows is already
     a <button> that opens the appointment, and a button inside a button is
     invalid HTML with no defined keyboard behaviour. The calendar's read does
     not return a customerId either. */
  const { openCustomer, customerDrawer } = useCustomerOpener();
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Appointments', label)} />
      {customerDrawer}
      <div className="lg-p-5">
        {t === 'list' && <AppointmentList canEdit={canEdit} action={action} onOpenCustomer={openCustomer} />}
        {t === 'calendar' && <AppointmentCalendar canEdit={canEdit} />}
        {t === 'hosts' && <ManageHosts canEdit={canEdit} />}
      </div>
    </div>
  );
}

// ---- List -------------------------------------------------------------------
function AppointmentList({ canEdit, action, onOpenCustomer }: { canEdit: boolean; action?: MenuAction | null; onOpenCustomer: ((id: string) => void) | null }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [edit, setEdit] = useState<{ id?: string; customerId?: string; customerName?: string } | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  /* NOTHING ON THIS SCREEN USED TO FAIL OUT LOUD.
   *
   * The load read `.catch(() => setRows([]))`, so a refused or broken request
   * drew the grid's own "No appointments yet.", a sentence about the council's
   * diary, not about the request, and the most misleading thing this screen could
   * say on the morning somebody's booking has gone missing. Every lifecycle
   * action beneath it was worse: `setStat` swallowed the error and refreshed,
   * `act` swallowed it behind a comment claiming it was "surfaced elsewhere"
   * (it was not, the drawer that does surface it is a different component), and
   * Cancel swallowed it and did not even refresh, so Confirm, Check in, Check out,
   * No show and Cancel all failed by leaving the row exactly as it was. The
   * officer presses the button, the list does not change, and there is nothing
   * anywhere to read.
   *
   * So: one error state, announced in a role="alert" strip, and handed to the
   * grid as `error` so an empty list says why it is empty. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.appointments({ status: status || undefined })
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e.message || 'Could not load the appointments.'); });
  }, [status, reload]);
  /* The register returns 1,000 appointments ORDERED BY START DATE DESCENDING and
     the grid filters THOSE in the browser. There is no date range on this screen
     at all: it opens on every appointment ever made, which for a counter booking
     twenty a day passes the cap inside three months. Descending order then keeps
     the furthest FUTURE bookings and drops the past, so an officer checking
     whether a resident attended a meeting last year was shown next month's diary
     and told there was no such appointment.
     The count follows the status buttons above, because those refetch from the
     database rather than filtering the page, so the two numbers always describe
     the same set. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    api.appointmentsCount({ status: status || undefined }).then(setCount).catch(() => setCount(countUnavailable()));
  }, [status, reload]);
  // Opened from the customer action menu → start a new appointment pre-linked.
  useEffect(() => { if (action?.kind === 'create') setEdit({ customerId: action.id, customerName: action.name }); /* eslint-disable-next-line */ }, [action?.nonce]);
  const refresh = () => setReload((k) => k + 1);
  /** Every lifecycle action goes through here: it clears the last error, runs,
   *  shows the message if it fails, and reloads either way so the list agrees
   *  with the server whichever way it went. */
  async function act(fn: () => Promise<any>) {
    setErr(null);
    try { await fn(); } catch (e: any) { setErr(e.message || 'That did not work.'); }
    refresh();
  }
  const setStat = (r: any, s: string) => act(() => api.setAppointmentStatus(r.id, { status: s }));
  // Right-hand cog actions follow the appointment lifecycle: Pending confirmation
  // → Confirm → Check in → Check out (plus Cancel / No show). Each option only
  // shows when it's a valid next step for that appointment's status.
  const actions = [
    { label: 'View', onClick: (r: any) => setView(r.id) },
    { label: 'Edit', onClick: (r: any) => setEdit({ id: r.id, customerId: r.customerId, customerName: r.customer }), hide: (r: any) => !canEdit || TERMINAL.includes(r.status) },
    { label: 'Confirm', onClick: (r: any) => act(() => api.confirmAppointment(r.id)), hide: (r: any) => !canEdit || r.status !== 'pending_confirmation' },
    { label: 'Check in', onClick: (r: any) => act(() => api.checkinAppointment(r.id)), hide: (r: any) => !canEdit || !['pending_confirmation', 'confirmed'].includes(r.status) },
    { label: 'Check out', onClick: (r: any) => act(() => api.checkoutAppointment(r.id)), hide: (r: any) => !canEdit || r.status !== 'checked_in' },
    { label: 'No show', onClick: (r: any) => setStat(r, 'no_show'), hide: (r: any) => !canEdit || !['pending_confirmation', 'confirmed'].includes(r.status) },
    { label: 'Cancel', onClick: async (r: any) => { const reason = await confirm.ask({
      title: 'Cancel this appointment?',
      /* Said because it is what the resident experiences: cancelling notifies
         them, and anything written here is the sentence they read. A browser
         prompt could not say that, so nobody knew the box mattered. */
      consequence: 'The resident is told the appointment is cancelled, and anything written below is the reason they are given. The time goes back into the officer\u2019s availability.',
      confirmLabel: 'Cancel the appointment', cancelLabel: 'Keep it', danger: true,
      reason: { label: 'Reason (optional)', required: false, placeholder: 'The officer is unavailable that morning' },
    }); if (reason !== null) act(() => api.cancelAppointment(r.id, { reason: reason || 'Cancelled' })); }, hide: (r: any) => !canEdit || TERMINAL.includes(r.status), danger: true },
  ];
  const cols: GridCol[] = [
    { key: 'appointmentNumber', label: 'Reference', width: 80 },
    { key: 'customer', label: 'Customer', render: (r) => customerNameLink({ id: r.customerId, name: r.customer, onOpen: onOpenCustomer }), value: (r) => r.customer || '' },
    { key: 'host', label: 'With' },
    { key: 'subject', label: 'Subject' },
    { key: 'startAt', label: 'When', render: (r) => fmtDT(r.startAt), value: (r) => r.startAt },
    { key: 'endAt', label: 'Ends', render: (r) => fmtT(r.endAt), value: (r) => r.endAt },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} />, value: (r) => r.status },
  ];
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3 lg-wrap">
        {[['', 'All'], ['pending_confirmation', 'Pending'], ['confirmed', 'Confirmed'], ['checked_in', 'Checked in'], ['checked_out', 'Checked out'], ['cancelled', 'Cancelled'], ['no_show', 'No show']].map(([k, l]) => (
          <button key={k} type="button" className={`${(status === k ? 'lg-btn' : 'lg-btn--ghost')} lg-appointments-workspace__button-i1`} aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>
        ))}
        {/* Was "{rows.length} appointments", which on a register capped at 1,000
            is the cap wearing a total's clothes. RegisterCountLine says "showing
            X of Y" when the two differ and the plain count when they do not. */}
        <div className="lg-ml-auto"><RegisterCountLine shown={rows.length} count={count} noun="appointments" /></div>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <CappedRegisterNotice shown={rows.length} count={count} noun="appointments"
        advice={<>These are the 1,000 furthest ahead in the diary, so a past appointment is the one most likely to be missing. The status buttons above fetch from the database and do narrow the whole register. For a particular day or month use <b>Appointments Calendar</b>, and for one resident's history open them from their customer record.</>} />
      <DataGrid gridId="appointments" columns={cols} rows={rows} actions={actions}
        createLabel={canEdit ? 'Create an Appointment' : undefined} onCreate={canEdit ? () => setEdit({}) : undefined}
        onRowClick={(r) => setView(r.id)} empty={emptyState('No appointments yet.', 'An appointment is a resident booking time with a named officer. Residents book through the app under Appointments; staff can also book one here on a resident\'s behalf.')} error={err} />
      {edit && <AppointmentForm initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setReload((k) => k + 1); }} />}
      {view && <AppointmentView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={() => setReload((k) => k + 1)} onEdit={(a) => { setView(null); setEdit({ id: a.id, customerId: a.customerId, customerName: a.customer }); }} onOpenCustomer={onOpenCustomer} />}
      {confirm.node}
    </div>
  );
}

// ---- Calendar (month agenda) ------------------------------------------------
/* ---- THE APPOINTMENTS CALENDAR (build 27, Gloria, 19 November: "the
   appointments calendar should be an actual calendar view"). Day, Week and
   Month, with Week first; the agenda it used to be is kept as List. Each
   appointment is drawn in its time on the day, coloured by its status, and an
   empty slot is pressed to book an appointment at that time. The filters are
   the same as the list's. */
type CalView = 'day' | 'week' | 'month' | 'list';
const CAL_START_HOUR = 7, CAL_END_HOUR = 19, CAL_HOUR_PX = 64;
const ymdOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mondayOf = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const STATUS_WORD: Record<string, string> = { pending_confirmation: 'Pending', confirmed: 'Confirmed', checked_in: 'Checked in', checked_out: 'Checked out', cancelled: 'Cancelled', no_show: 'No show', completed: 'Completed' };

function AppointmentCalendar({ canEdit }: { canEdit: boolean }) {
  const [view, setViewState] = useState<CalView>(() => { try { const v = localStorage.getItem('lg.appt.view'); return (v === 'day' || v === 'month' || v === 'list' || v === 'week') ? v : 'week'; } catch { return 'week'; } });
  const setView = (v: CalView) => { setViewState(v); try { localStorage.setItem('lg.appt.view', v); } catch { /* private window */ } };
  const [day, setDay] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); });
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [hosts, setHosts] = useState<any[]>([]);
  const [hostFilter, setHostFilter] = useState(''); const [statusFilter, setStatusFilter] = useState('active'); const [qText, setQText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.appointmentHosts().then(setHosts).catch((e: any) => setErr(e.message || 'Could not load the list of hosts.')); }, []);
  // The days on screen.
  const days: Date[] = useMemo(() => {
    if (view === 'day') return [day];
    if (view === 'week') { const m = mondayOf(day); return Array.from({ length: 7 }, (_, i) => addDays(m, i)); }
    const first = new Date(day.getFullYear(), day.getMonth(), 1); const start = mondayOf(first);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [view, day]);
  const from = days.length ? days[0].toISOString() : ''; const to = days.length ? addDays(days[days.length - 1], 1).toISOString() : '';
  useEffect(() => {
    if (view === 'list') return;
    api.appointments({ from, to }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || 'Could not load these days.'); });
  }, [from, to, reload, view]);
  const shown = useMemo(() => {
    const q = qText.trim().toLowerCase();
    return rows.filter((a) => {
      if (hostFilter && a.hostId !== hostFilter) return false;
      if (statusFilter === 'active' && (TERMINAL.includes(a.status) || a.status === 'no_show')) return false;
      if (statusFilter && statusFilter !== 'active' && statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (q && !`${a.customer || ''} ${a.host || ''} ${a.subject || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, hostFilter, statusFilter, qText]);
  const byDay = useMemo(() => { const m = new Map<string, any[]>(); for (const a of [...shown].sort((x, y) => (x.startAt < y.startAt ? -1 : 1))) { const k = datePart(a.startAt); if (!m.has(k)) m.set(k, []); m.get(k)!.push(a); } return m; }, [shown]);
  const step = (n: number) => setDay((d) => view === 'month' ? new Date(d.getFullYear(), d.getMonth() + n, 1) : addDays(d, view === 'week' ? 7 * n : n));
  const title = view === 'day' ? day.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : view === 'week' ? `Week of ${days[0].toLocaleDateString('en-AU', { day: 'numeric', month: 'long' })} to ${days[6].toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}`
      : day.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  // The hours drawn: the working day, stretched to fit an earlier or later appointment.
  const minutes = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
  const startHour = Math.min(CAL_START_HOUR, ...shown.map((a) => Math.floor(minutes(a.startAt) / 60)));
  const endHour = Math.max(CAL_END_HOUR, ...shown.map((a) => Math.ceil(Math.max(minutes(a.endAt || a.startAt), minutes(a.startAt) + 15) / 60)));
  const hours = Array.from({ length: Math.max(1, endHour - startHour) }, (_, i) => startHour + i);
  const book = (d: Date, hour?: number) => { if (!canEdit) return; setEdit({ date: ymdOf(d), time: hour != null ? `${pad(hour)}:00` : undefined }); };
  // Side by side when two appointments overlap on the same day.
  const lanes = (list: any[]) => {
    const out: Array<{ a: any; lane: number; of: number }> = []; const ends: number[] = [];
    for (const a of list) { const s = minutes(a.startAt); let lane = ends.findIndex((e) => e <= s); if (lane < 0) { lane = ends.length; ends.push(0); } ends[lane] = Math.max(s + 15, minutes(a.endAt || a.startAt)); out.push({ a, lane, of: 0 }); }
    return out.map((x) => ({ ...x, of: ends.length }));
  };
  const todayKey = ymdOf(new Date());
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
        <div className="lg-flex lg-gap-1" role="group" aria-label="Calendar view">
          {/* Build 39 (Changes for Claude version 9): Day, Week, Month and Agenda. */}
          {(['day', 'week', 'month', 'list'] as CalView[]).map((v) => <button key={v} type="button" className={view === v ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'list' ? 'Agenda' : v[0].toUpperCase() + v.slice(1)}</button>)}
        </div>
        {view !== 'list' && <>
          <button className="lg-btn--ghost" aria-label="Previous" onClick={() => step(-1)}>‹</button>
          <button className="lg-btn--ghost" onClick={() => { const d = new Date(); setDay(new Date(d.getFullYear(), d.getMonth(), d.getDate())); }}>Today</button>
          <button className="lg-btn--ghost" aria-label="Next" onClick={() => step(1)}>›</button>
          <div className="lg-fw-700 lg-fs-lg lg-text-brand">{title}</div>
        </>}
        <div className="lg-ml-auto" />
        {canEdit && view !== 'list' && <button className="lg-btn" onClick={() => setEdit({})}>Create an Appointment</button>}
      </div>
      {view === 'list' ? <AppointmentAgenda canEdit={canEdit} /> : <>
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
          <input className="lg-input lg-m-0 lg-appointments-workspace__input-max-w220" placeholder="Search customer, host or subject…" value={qText} onChange={(e) => setQText(e.target.value)} aria-label="Search customer, host or subject" />
          <select aria-label="Filter by host" className="lg-input lg-m-0 lg-appointments-workspace__select-max-w190" value={hostFilter} onChange={(e) => setHostFilter(e.target.value)}>
            <option value="">All hosts</option>{hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
          <select aria-label="Filter by appointment status" className="lg-input lg-m-0 lg-appointments-workspace__select-max-w160" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="active">Active only</option><option value="all">All statuses</option><option value="pending_confirmation">Pending</option><option value="confirmed">Confirmed</option>
            <option value="checked_in">Checked in</option><option value="checked_out">Checked out</option><option value="cancelled">Cancelled</option><option value="no_show">No show</option>
          </select>
          <span className="lg-appt-cal__key" aria-label="Colour key">
            {['pending_confirmation', 'confirmed', 'checked_in', 'cancelled'].map((s) => <span key={s} className="lg-appt-cal__keyitem"><span className={`lg-appt-cal__swatch lg-appt-cal__event--${s}`} />{STATUS_WORD[s]}</span>)}
          </span>
          <span className="lg-fs-md lg-text-muted lg-ml-auto">{shown.length} appointment{shown.length === 1 ? '' : 's'} shown</span>
        </div>
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {view === 'month' ? (
          <div className="lg-appt-cal__month" role="grid" aria-label={`Appointments in ${title}`}>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => <div key={w} className="lg-appt-cal__dow" role="columnheader">{w}</div>)}
            {days.map((d) => {
              const k = ymdOf(d); const list = byDay.get(k) || []; const inMonth = d.getMonth() === day.getMonth();
              return (
                <div key={k} role="gridcell" className={`lg-appt-cal__cell ${inMonth ? '' : 'lg-appt-cal__cell--out'} ${k === todayKey ? 'lg-appt-cal__cell--today' : ''}`}>
                  <div className="lg-flex lg-justify-between lg-items-center">
                    <button type="button" className="lg-appt-cal__daynum" onClick={() => { setDay(d); setView('day'); }} aria-label={`Open ${d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}`}>{d.getDate()}</button>
                    {canEdit && <button type="button" className="lg-appt-cal__add" title="New appointment on this day" aria-label={`New appointment on ${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long' })}`} onClick={() => book(d)}>+</button>}
                  </div>
                  {list.slice(0, 3).map((a) => <button key={a.id} type="button" className={`lg-appt-cal__chip lg-appt-cal__event--${a.status}`} onClick={() => setOpen(a.id)} title={`${fmtT(a.startAt)} ${a.customer || ''} with ${a.host || ''} (${STATUS_WORD[a.status] || a.status})`}>{fmtT(a.startAt)} {a.customer || a.subject || 'Appointment'}</button>)}
                  {list.length > 3 && <button type="button" className="lg-appt-cal__more" onClick={() => { setDay(d); setView('day'); }}>+{list.length - 3} more</button>}
                </div>
              );
            })}
          </div>
        ) : (
          <div className={`lg-appt-cal__grid lg-appt-cal__grid--${view}`} style={cssVars({ '--lg-appt-hours': hours.length, '--lg-appt-hour-px': cssPx(`${CAL_HOUR_PX}px`) })}>
            <div className="lg-appt-cal__corner" />
            {days.map((d) => <div key={ymdOf(d)} className={`lg-appt-cal__colhead ${ymdOf(d) === todayKey ? 'lg-appt-cal__colhead--today' : ''}`}>{d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}</div>)}
            <div className="lg-appt-cal__times">{hours.map((h) => <div key={h} className="lg-appt-cal__time">{`${pad(h)}:00`}</div>)}</div>
            {days.map((d) => {
              const k = ymdOf(d);
              return (
                <div key={k} className="lg-appt-cal__col" aria-label={d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}>
                  {hours.map((h) => <button key={h} type="button" className="lg-appt-cal__slot" tabIndex={canEdit ? 0 : -1} aria-label={canEdit ? `Book at ${pad(h)}:00 on ${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long' })}` : `${pad(h)}:00`} onClick={() => book(d, h)} />)}
                  {lanes(byDay.get(k) || []).map(({ a, lane, of }) => {
                    const top = ((minutes(a.startAt) - startHour * 60) / 60) * CAL_HOUR_PX;
                    const height = Math.max(22, ((Math.max(minutes(a.endAt || a.startAt), minutes(a.startAt) + 15) - minutes(a.startAt)) / 60) * CAL_HOUR_PX - 2);
                    return (
                      <button key={a.id} type="button" onClick={() => setOpen(a.id)} className={`lg-appt-cal__event lg-appt-cal__event--${a.status}`}
                        style={cssVars({ '--lg-appt-top': cssPx(`${top}px`), '--lg-appt-h': cssPx(`${height}px`), '--lg-appt-left': cssPx(`${(lane / of) * 100}%`), '--lg-appt-w': cssPx(`${100 / of}%`) })}
                        title={`${fmtT(a.startAt)} to ${fmtT(a.endAt)} · ${a.customer || ''} with ${a.host || ''}${a.subject ? ` · ${a.subject}` : ''} (${STATUS_WORD[a.status] || a.status})`}>
                        {height < 40
                          ? <span className="lg-appt-cal__ename" title={`${fmtT(a.startAt)} ${a.customer || 'Appointment'}`}>{fmtT(a.startAt)} {a.customer || 'Appointment'}</span>
                          : <><span className="lg-appt-cal__etime">{fmtT(a.startAt)} to {fmtT(a.endAt)}</span><span className="lg-appt-cal__ename" title={a.customer || 'Appointment'}>{a.customer || 'Appointment'}</span></>}
                        {height > 56 && <span className="lg-appt-cal__esub" title={`with ${a.host || 'no host'}${a.subject ? ` · ${a.subject}` : ''}`}>with {a.host || 'no host'}{a.subject ? ` · ${a.subject}` : ''}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        {!err && shown.length === 0 && <div className="lg-text-muted lg-mt-3">{rows.length === 0 ? `No appointments in this ${view}.` : 'No appointments match these filters.'}{canEdit ? ' Press an empty time to book one.' : ''}</div>}
      </>}
      {edit && <AppointmentForm initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setReload((k) => k + 1); }} />}
      {open && <AppointmentView id={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={() => setReload((k) => k + 1)} onEdit={(a) => { setOpen(null); setEdit({ id: a.id, customerId: a.customerId, customerName: a.customer }); }} />}
    </div>
  );
}

/* The agenda the calendar used to be, kept as its List view. */
/* Build 39: the Agenda, appointments listed day by day: those coming up, those past, both, or one
   month. Upcoming and past cover 60 days either side of today. */
type AgendaRange = 'upcoming' | 'past' | 'both' | 'month';
function AppointmentAgenda({ canEdit }: { canEdit: boolean }) {
  const [range, setRange] = useState<AgendaRange>('upcoming');
  const [anchor, setAnchor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [hosts, setHosts] = useState<any[]>([]);
  const [hostFilter, setHostFilter] = useState(''); const [statusFilter, setStatusFilter] = useState('active'); const [qText, setQText] = useState('');
  // Same rule as the list: a month that could not be loaded is not an empty month.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.appointmentHosts().then(setHosts)
      .catch((e: any) => setErr(e.message || 'Could not load the list of hosts.'));
  }, []);
  const today0 = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); })();
  const from = (range === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth(), 1)
    : range === 'upcoming' ? today0 : new Date(today0.getTime() - 60 * 86400000)).toISOString();
  const to = (range === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1)
    : range === 'past' ? new Date(today0.getTime() + 86400000) : new Date(today0.getTime() + 61 * 86400000)).toISOString();
  useEffect(() => {
    api.appointments({ from, to })
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e.message || 'Could not load this month.'); });
  }, [from, to, reload]);
  const filtered = useMemo(() => {
    const q = qText.trim().toLowerCase();
    return rows.filter((a) => {
      if (hostFilter && a.hostId !== hostFilter) return false;
      if (statusFilter === 'active' && TERMINAL.includes(a.status)) return false;
      if (statusFilter === 'active' && a.status === 'no_show') return false;
      if (statusFilter && statusFilter !== 'active' && statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (q && !`${a.customer || ''} ${a.host || ''} ${a.subject || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, hostFilter, statusFilter, qText]);
  const byDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const a of [...filtered].sort((x, y) => (x.startAt < y.startAt ? -1 : 1))) { const d = datePart(a.startAt); if (!m.has(d)) m.set(d, []); m.get(d)!.push(a); }
    return m;
  }, [filtered]);
  const pastFirst = range === 'past';
  /* A month NAME, which none of the four shared helpers produces — fmtDate would
     give 01/09/2026 where this wants "September 2026". The locale is pinned to
     en-AU rather than left to the workstation, which is the actual defect the
     shared helpers exist to stop. Same for the day heading below. */
  const monthLabel = anchor.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  const days = Array.from(byDay.keys()).sort();
  if (pastFirst) days.reverse();   // the most recent first when looking back
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <div className="lg-flex lg-gap-1" role="group" aria-label="Which appointments">
          {([['upcoming', 'Upcoming'], ['past', 'Past'], ['both', 'Past and upcoming'], ['month', 'A month']] as Array<[AgendaRange, string]>).map(([k, l]) => (
            <button key={k} type="button" className={range === k ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={range === k} onClick={() => setRange(k)}>{l}</button>
          ))}
        </div>
        {range === 'month' && <>
        <button className="lg-btn--ghost" onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1))}>← Prev</button>
        <div className="lg-fw-700 lg-fs-lg lg-text-brand lg-text-center lg-appointments-workspace__div-i2">{monthLabel}</div>
        <button className="lg-btn--ghost" onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1))}>Next →</button>
        <button className="lg-btn--ghost" onClick={() => { const d = new Date(); setAnchor(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
        </>}
        {range !== 'month' && <div className="lg-fw-700 lg-fs-lg lg-text-brand">{range === 'upcoming' ? 'The next 60 days' : range === 'past' ? 'The last 60 days' : '60 days either side of today'}</div>}
        <div className="lg-ml-auto" />
        {canEdit && <button className="lg-btn" onClick={() => setEdit({})}>Create an Appointment</button>}
      </div>
      {/* Filters — keep the agenda readable when a month has many appointments. */}
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
        <input className="lg-input lg-m-0 lg-appointments-workspace__input-max-w220" placeholder="Search customer, host or subject…" value={qText} onChange={(e) => setQText(e.target.value)} />
        <select aria-label="Filter by host" className="lg-input lg-m-0 lg-appointments-workspace__select-max-w190" value={hostFilter} onChange={(e) => setHostFilter(e.target.value)}>
          <option value="">All hosts</option>
          {hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
        <select aria-label="Filter by appointment status" className="lg-input lg-m-0 lg-appointments-workspace__select-max-w160" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="active">Active only</option>
          <option value="all">All statuses</option>
          <option value="pending_confirmation">Pending</option>
          <option value="confirmed">Confirmed</option>
          <option value="checked_in">Checked in</option>
          <option value="checked_out">Checked out</option>
          <option value="cancelled">Cancelled</option>
          <option value="no_show">No show</option>
        </select>
        <span className="lg-fs-md lg-text-muted lg-ml-auto">{filtered.length} appointment{filtered.length === 1 ? '' : 's'} shown</span>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {days.length === 0 ? <div className="lg-text-muted lg-appointments-workspace__box-padded">{err ? '' : rows.length === 0 ? (range === 'month' ? 'No appointments this month.' : range === 'past' ? 'No appointments in the last 60 days.' : range === 'upcoming' ? 'No appointments in the next 60 days.' : 'No appointments in these 120 days.') : 'No appointments match these filters.'}</div> : (
        <div className="lg-flex lg-col lg-gap-4">
          {days.map((d) => (
            <div key={d}>
              <div className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
                <div className="lg-fw-700 lg-fs-base lg-appointments-workspace__box-blue-750">{new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'long', day: '2-digit', month: 'long' })}</div>
                {canEdit && <button className="lg-btn--ghost lg-fs-sm lg-appointments-workspace__btn-padded" title="New appointment on this day" onClick={() => setEdit({ date: d })}>+ Add</button>}
              </div>
              <div className="lg-flex lg-col lg-gap-2">
                {byDay.get(d)!.map((a) => (
                  <button key={a.id} onClick={() => setView(a.id)} className={`lg-flex lg-items-center lg-gap-3 lg-w-full lg-text-left lg-pointer lg-appointments-workspace__btn-bordered-rounded ${(a.status === 'cancelled') ? 'lg-appointments-workspace__button-i3--v1a' : 'lg-appointments-workspace__button-i3--v1b'}`}>
                    <span className="lg-tabular lg-fw-700 lg-text-brand lg-shrink-0 lg-appointments-workspace__text-w120">{fmtT(a.startAt)}–{fmtT(a.endAt)}</span>
                    <span className="lg-flex-1"><b>{a.customer || '—'}</b> with {a.host || '—'}{a.subject ? ` · ${a.subject}` : ''}</span>
                    <Badge status={a.status} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && <AppointmentForm initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setReload((k) => k + 1); }} />}
      {view && <AppointmentView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={() => setReload((k) => k + 1)} onEdit={(a) => { setView(null); setEdit({ id: a.id, customerId: a.customerId, customerName: a.customer }); }} />}
    </div>
  );
}

// ---- Create / edit form -----------------------------------------------------
function AppointmentForm({ initial, onClose, onSaved }: { initial: { id?: string; customerId?: string; customerName?: string; date?: string; time?: string }; onClose: () => void; onSaved: () => void }) {
  const isEdit = !!initial.id;
  const today = new Date(); const d0 = initial.date || `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const [hosts, setHosts] = useState<any[]>([]);
  /* An empty slot on the calendar books at its own time (27). */
  const t0 = /^\d{2}:\d{2}$/.test(initial.time || '') ? initial.time! : '10:00';
  const t1 = (() => { const [h, m] = t0.split(':').map(Number); const e = h * 60 + m + 30; return `${pad(Math.floor(e / 60) % 24)}:${pad(e % 60)}`; })();
  const [f, setF] = useState<any>({ customerId: initial.customerId, customerName: initial.customerName, startDate: d0, startTime: t0, endDate: d0, endTime: t1 });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [clashConfirm, setClashConfirm] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // The host list IS the form: without it there is nobody to book with, so a
  // failure here has to be readable rather than an empty dropdown.
  useEffect(() => {
    api.appointmentHosts(true).then(setHosts)
      .catch((e: any) => setErr(e.message || 'Could not load the list of hosts.'));
  }, []);
  useEffect(() => {
    if (!initial.id) return;
    api.appointment(initial.id).then((a) => setF({ id: a.id, customerId: a.customerId, customerName: a.customer, hostId: a.hostId, subject: a.subject, notes: a.notes, location: a.location,
      startDate: datePart(a.startAt), startTime: timePart(a.startAt), endDate: datePart(a.endAt), endTime: timePart(a.endAt) })).catch(() => setErr('Could not load the appointment.'));
  }, [initial.id]);
  // Keep the end date in step when the start date moves (same-day default).
  useEffect(() => { setF((p: any) => (p.endDate < p.startDate ? { ...p, endDate: p.startDate } : p)); }, [f.startDate]);

  // What the host actually has free that day, asked of the API rather than assumed.
  // Staff keep the free time fields (a counter booking is sometimes out of hours, and
  // the clash override exists for the rest), but they should be able to SEE the
  // diary they are booking into, and click a free time instead of guessing one.
  const [dayTimes, setDayTimes] = useState<any | null>(null);
  useEffect(() => {
    if (!f.hostId || !f.startDate) { setDayTimes(null); return; }
    let live = true;
    const mins = Math.max(15, Math.round((new Date(isoFrom(f.endDate || f.startDate, f.endTime)).getTime() - new Date(isoFrom(f.startDate, f.startTime)).getTime()) / 60000) || 30);
    /* The only deliberate swallow left in this file, and it is not a bare one:
       this is the "what is free that day" helper beside the time fields, which is
       an aid and not the booking. When it cannot be fetched the panel is simply
       not drawn (`dayTimes === null`) and the officer types the time, exactly as
       they did before the helper existed. Turning a failed convenience into a
       red banner over a form that still works would train people to ignore the
       banner. */
    api.appointmentHostTimes(f.hostId, f.startDate, mins)
      .then((r) => { if (live) setDayTimes(r); })
      .catch(() => { if (live) setDayTimes(null); });
    return () => { live = false; };
  }, [f.hostId, f.startDate, f.startTime, f.endTime, f.endDate]);

  const startAt = isoFrom(f.startDate, f.startTime), endAt = isoFrom(f.endDate || f.startDate, f.endTime);
  const validTime = startAt && endAt && new Date(endAt) > new Date(startAt);
  const canSave = !busy && f.customerId && f.hostId && validTime;

  async function save(override = false) {
    setBusy(true); setErr(null);
    try {
      await api.saveAppointment({ id: f.id, customerId: f.customerId, hostId: f.hostId, subject: f.subject || null, notes: f.notes || null, location: f.location || null, startAt, endAt, override });
      onSaved();
    } catch (e: any) {
      const m = e.message || 'Could not save';
      if (/clash/i.test(m) && !override) { setErr(m); setClashConfirm(true); }
      else { setErr(m); }
    } finally { setBusy(false); }
  }

  return (
    <Drawer title={isEdit ? 'Edit appointment' : 'Create an appointment'} width={560} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {clashConfirm
          ? <button className="lg-btn lg-appointments-workspace__btn-bg-orange-650" disabled={busy} onClick={() => save(true)}>Book anyway (override clash)</button>
          : <button className="lg-btn" disabled={!canSave} onClick={() => save(false)}>{busy ? 'Saving…' : isEdit ? 'Save changes' : 'Create'}</button>}
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label">Customer <span className="lg-req">*</span></label>
      <CustomerTypeahead value={f.customerId ? { customerId: f.customerId, label: f.customerName || 'Selected customer' } : null}
        onChange={(v) => setF((p: any) => ({ ...p, customerId: v?.customerId, customerName: (v as any)?.customerName || v?.label }))}
        placeholder="Search customers by name, ID, email or mobile…" />
      <div className="lg-appointments-workspace__box-h8" />
      <label className="lg-label">With <span className="lg-req">*</span></label>
      <select className="lg-input" value={f.hostId || ''} onChange={(e) => { set('hostId', e.target.value); setClashConfirm(false); }}>
        <option value="">Select who the appointment is with…</option>
        {hosts.map((h) => <option key={h.id} value={h.id}>{h.name}{h.title ? ` — ${h.title}` : ''}</option>)}
      </select>
      <div className="lg-flex lg-gap-3 lg-mt-1">
        <div className="lg-appointments-workspace__div-i4"><label className="lg-label">Start date <span className="lg-req">*</span></label><DateInput type="date" className="lg-input" value={f.startDate || ''} onChange={(e) => { set('startDate', e.target.value); setClashConfirm(false); }} /></div>
        <div className="lg-flex-1"><label className="lg-label">Start <span className="lg-req">*</span></label><select className="lg-input" value={f.startTime} onChange={(e) => { set('startTime', e.target.value); setClashConfirm(false); }}>{TIME_OPTS.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">End <span className="lg-req">*</span></label><select className="lg-input" value={f.endTime} onChange={(e) => { set('endTime', e.target.value); setClashConfirm(false); }}>{TIME_OPTS.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
      </div>
      {f.endDate && f.endDate !== f.startDate && <div className="lg-hint">Ends {f.endDate}</div>}
      {!validTime && (startAt && endAt) && <div className="lg-hint lg-appointments-workspace__box-orange-650">The end time must be after the start time.</div>}
      {/* The host's own diary for that day. Taken slots are shown as taken rather
          than hidden, because staff need to know a time is spoken for before they
          override the clash for a walk-in. */}
      {dayTimes && (
        <div className="lg-appointments-workspace__box-bg-brand-wash-bordered">
          <div className="lg-fs-md lg-appointments-workspace__box-blue-750">
            {dayTimes.slots?.length
              ? <>Free times for {dayTimes.host} on this day ({dayTimes.availableFrom}–{dayTimes.availableTo}):</>
              : (dayTimes.reason || 'No times available that day.')}
          </div>
          {!!dayTimes.slots?.length && (
            <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
              {dayTimes.slots.map((s: any) => s.taken
                ? <span key={s.startAt} className="lg-text-muted lg-fs-sm lg-appointments-workspace__text-bg-grey-50-rounded">{s.start}</span>
                : <button key={s.startAt} type="button" onClick={() => { set('startTime', s.start); set('endTime', s.end); setClashConfirm(false); }}
                  className={`lg-fs-sm lg-pointer lg-fw-600 lg-appointments-workspace__btn-bordered-rounded-2 ${(f.startTime === s.start) ? 'lg-appointments-workspace__button-i5--v1a' : 'lg-appointments-workspace__button-i5--v1b'}`}>{s.start}</button>)}
            </div>
          )}
        </div>
      )}
      <label className="lg-label">Subject</label>
      <input className="lg-input" value={f.subject || ''} onChange={(e) => set('subject', e.target.value)} placeholder="e.g. Meet the Mayor about the community grant" />
      <label className="lg-label">Location</label>
      <input className="lg-input" value={f.location || ''} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Mayor's office, Town Hall" />
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-appointments-workspace__textarea-min-h60" value={f.notes || ''} onChange={(e) => set('notes', e.target.value)} />
    </Drawer>
  );
}

// ---- View -------------------------------------------------------------------
function AppointmentView({ id, canEdit, onClose, onChanged, onEdit, onOpenCustomer }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; onEdit: (a: any) => void; onOpenCustomer?: ((id: string) => void) | null }) {
  const confirm = useConfirm();
  const [a, setA] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // A drawer that cannot load its appointment used to sit on "Loading…" for ever.
  const load = () => api.appointment(id).then((r) => { setA(r); setErr(null); })
    .catch((e: any) => setErr(e.message || 'Could not load this appointment.'));
  useEffect(() => { load(); }, [id]);
  async function act(fn: () => Promise<any>) { setBusy(true); setErr(null); try { await fn(); load(); onChanged(); } catch (e: any) { setErr(e.message || 'Something went wrong'); } finally { setBusy(false); } }
  if (!a) return (
    <Drawer title="Appointment" onClose={onClose}>
      {err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>
  );
  const s = a.status;
  const notTerminal = !TERMINAL.includes(s);
  const Row = ({ k, v }: { k: string; v: any }) => <div className="lg-flex lg-gap-3 lg-fs-base lg-appointments-workspace__box-padded-2"><div className="lg-text-muted lg-appointments-workspace__text-w120">{k}</div><div className="lg-flex-1 lg-fw-500">{v ?? '—'}</div></div>;
  return (
    <Drawer title={`Appointment ${a.appointmentNumber || ''}`} subtitle={<span className="lg-ml-2"><Badge status={a.status} /></span>} width={560} onClose={onClose}
      footer={canEdit ? <div className="lg-flex lg-gap-2 lg-wrap">
        {s === 'pending_confirmation' && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.confirmAppointment(id))}>Confirm</button>}
        {['pending_confirmation', 'confirmed'].includes(s) && <button className="lg-btn lg-appointments-workspace__btn-bg-brand" disabled={busy} onClick={() => act(() => api.checkinAppointment(id))}>Check in</button>}
        {s === 'checked_in' && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.checkoutAppointment(id))}>Check out</button>}
        {notTerminal && <button className="lg-btn--ghost" disabled={busy} onClick={() => onEdit(a)}>Edit</button>}
        {['pending_confirmation', 'confirmed'].includes(s) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.setAppointmentStatus(id, { status: 'no_show' }))}>No show</button>}
        {notTerminal && <button className="lg-btn--ghost lg-appointments-workspace__btn-red-550" disabled={busy} onClick={async () => { const r = await confirm.ask({
      title: 'Cancel this appointment?',
      /* Said because it is what the resident experiences: cancelling notifies
         them, and anything written here is the sentence they read. A browser
         prompt could not say that, so nobody knew the box mattered. */
      consequence: 'The resident is told the appointment is cancelled, and anything written below is the reason they are given. The time goes back into the officer\u2019s availability.',
      confirmLabel: 'Cancel the appointment', cancelLabel: 'Keep it', danger: true,
      reason: { label: 'Reason (optional)', required: false, placeholder: 'The officer is unavailable that morning' },
    }); if (r !== null) act(() => api.cancelAppointment(id, { reason: r || 'Cancelled' })); }}>Cancel</button>}
      </div> : undefined}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Row k="Customer" v={<CustomerNameLink id={a.customerId} name={a.customer} onOpen={onOpenCustomer || null} />} />
      <Row k="With" v={a.host ? <>{a.host}{a.hostTitle ? <span className="lg-text-muted"> — {a.hostTitle}</span> : ''}</> : '—'} />
      <Row k="When" v={fmtDT(a.startAt)} />
      <Row k="Until" v={fmtDT(a.endAt)} />
      <Row k="Subject" v={a.subject} />
      <Row k="Location" v={a.location} />
      <Row k="Notes" v={a.notes} />
      {a.confirmedAt && <Row k="Confirmed" v={fmtDT(a.confirmedAt)} />}
      {a.checkedInAt && <Row k="Checked in" v={fmtDT(a.checkedInAt)} />}
      {a.checkedOutAt && <Row k="Checked out" v={fmtDT(a.checkedOutAt)} />}
      {a.status === 'cancelled' && a.cancelReason && <Row k="Cancel reason" v={a.cancelReason} />}
      {confirm.node}
    </Drawer>
  );
}

// ---- Manage hosts -----------------------------------------------------------
function ManageHosts({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const hostForm = useDialogForm();
  const [reload, setReload] = useState(0);
  const [delFor, setDelFor] = useState<any | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.appointmentHosts()
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e.message || 'Could not load the hosts.'); });
  }, [reload]);
  async function save() {
    setErr(null);
    try { await api.saveAppointmentHost(edit); setEdit(null); setReload((k) => k + 1); }
    catch (e: any) { setErr(e.message || 'Could not save host.'); }
  }
  async function doDelete() {
    if (!delFor) return; setBusy(true); setErr(null);
    try { await api.deleteAppointmentHost(delFor.id); setDelFor(null); setReload((k) => k + 1); }
    catch (e: any) { setErr(e.message || 'Could not delete host.'); } finally { setBusy(false); }
  }
  return (
    <div className="lg-appointments-workspace__box-max-w640">
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Who appointments can be booked with — the Mayor, councillors, senior officers, and so on.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ isActive: true, sortOrder: 100 })}>+ Add host</button>}
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr className="lg-text-left lg-text-muted lg-fs-md"><th className="lg-appointments-workspace__head-padded">Name</th><th className="lg-appointments-workspace__head-padded">Title</th><th className="lg-appointments-workspace__head-padded">Active</th><th /></tr></thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id} className="lg-appointments-workspace__row-rule-top">
              <td className="lg-fw-600 lg-p-2">{h.name}</td>
              <td className="lg-text-muted lg-p-2">{h.title || '—'}</td>
              <td className="lg-p-2">{h.isActive ? 'Yes' : 'No'}</td>
              <td className="lg-text-right lg-nowrap lg-p-2">{canEdit && <><button className="lg-btn--ghost lg-fs-md lg-appointments-workspace__btn-padded-2" onClick={() => { setErr(null); setEdit({ ...h }); }}>Edit</button> <button className="lg-btn--ghost lg-fs-md lg-appointments-workspace__btn-red-550-padded" onClick={() => { setErr(null); setDelFor(h); }}>Delete</button></>}</td>
            </tr>
          ))}
          {rows.length === 0 && (err
            ? <tr><td colSpan={4} role="alert" className="lg-p-3 lg-text-danger">{err}</td></tr>
            : <tr><td colSpan={4} className="lg-p-3 lg-text-muted">No hosts configured.</td></tr>)}
        </tbody>
      </table>
      {err && !edit && !delFor && <div className="lg-err lg-mt-3" role="alert">{err}</div>}
      {edit && (
        <Drawer title={edit.id ? 'Edit host' : 'Add host'} width={440} onClose={() => setEdit(null)}
          footer={<><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>{hostForm.whyDisabled}<button {...hostForm.saveButton(save)} className="lg-btn">Save</button></>}>
          {hostForm.banner}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <label className="lg-label" htmlFor={hostForm.id('name')}>Name <RequiredMark /></label>
          <input {...hostForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name || ''} onChange={(e) => setEdit((s: any) => ({ ...s, name: e.target.value }))} placeholder="e.g. Mayor, or a councillor / officer name" />
          <label className="lg-label">Title / office</label>
          <input className="lg-input" value={edit.title || ''} onChange={(e) => setEdit((s: any) => ({ ...s, title: e.target.value }))} placeholder="e.g. Office of the Mayor" />
          <div className="lg-flex lg-gap-3">
            <div className="lg-appointments-workspace__text-w120"><label className="lg-label">Sort order</label><input type="number" className="lg-input" value={edit.sortOrder ?? 100} onChange={(e) => setEdit((s: any) => ({ ...s, sortOrder: Number(e.target.value) }))} /></div>
            <div className="lg-flex-1"><label className="lg-label">Active</label><label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit((s: any) => ({ ...s, isActive: e.target.checked }))} /> Available for booking</label></div>
          </div>
          <div className="lg-hint lg-mt-2" >Sort order sets the position in the host dropdown when booking — lower numbers appear first (e.g. 10 before 100). Hosts with the same number are then listed alphabetically.</div>

          {/* When this person can actually be seen. These settings ARE the times the
              resident app offers — it asks for them rather than showing a list of
              its own, which is how it used to offer Sundays and refuse them. */}
          <div className="lg-mt-4 lg-pt-3 lg-appointments-workspace__row-rule-top">
            <div className="lg-fw-700 lg-fs-md lg-appointments-workspace__box-blue-750">When they can be seen</div>
            <div className="lg-hint lg-mt-1" >These are the only times the resident app offers, and the only times it will accept.</div>
            <label className="lg-label">Days</label>
            <div className="lg-flex lg-gap-2 lg-wrap">
              {DAY_OPTS.map(([iso, lbl]) => {
                const days = hostDays(edit.availableDays);
                const on = days.includes(iso);
                return (
                  <button key={iso} type="button"
                    onClick={() => setEdit((s: any) => ({ ...s, availableDays: (on ? days.filter((d) => d !== iso) : [...days, iso].sort((a, b) => a - b)).join(',') }))}
                    className={`lg-pointer lg-fs-md lg-fw-600 lg-appointments-workspace__btn-bordered-rounded-3 ${(on) ? 'lg-appointments-workspace__button-i6--v1a' : 'lg-appointments-workspace__button-i6--v1b'}`}>{lbl}</button>
                );
              })}
            </div>
            <div className="lg-flex lg-gap-3 lg-mt-1">
              <div className="lg-flex-1"><label className="lg-label">From</label><input type="time" className="lg-input" value={edit.availableFrom || '09:00'} onChange={(e) => setEdit((s: any) => ({ ...s, availableFrom: e.target.value }))} /></div>
              <div className="lg-flex-1"><label className="lg-label">To</label><input type="time" className="lg-input" value={edit.availableTo || '17:00'} onChange={(e) => setEdit((s: any) => ({ ...s, availableTo: e.target.value }))} /></div>
              <div className="lg-flex-1"><label className="lg-label">Slot length (min)</label><input type="number" min={5} max={120} step={5} className="lg-input" value={edit.slotMinutes ?? 30} onChange={(e) => setEdit((s: any) => ({ ...s, slotMinutes: e.target.value }))} /></div>
              <div className="lg-flex-1"><label className="lg-label">Notice (hours)</label><input type="number" min={0} step={1} className="lg-input" value={edit.minNoticeHours ?? 24} onChange={(e) => setEdit((s: any) => ({ ...s, minNoticeHours: e.target.value }))} /></div>
            </div>
            <div className="lg-mt-2">
              <label className="lg-label" htmlFor="host-calendar">Outlook calendar (Microsoft 365 email address)</label>
              <input id="host-calendar" type="email" className="lg-input" value={edit.calendarUpn ?? ''} onChange={(e) => setEdit((s: any) => ({ ...s, calendarUpn: e.target.value }))} placeholder="officer@council.nsw.gov.au" />
              <div className="lg-hint lg-mt-1" >When calendars are turned on in Settings, this host's appointments are added to this calendar: the subject, time and place only, never who it is with.</div>
            </div>
          </div>
        </Drawer>
      )}
      {delFor && (
        <Drawer title="Delete host" width={440} onClose={() => setDelFor(null)}
          footer={<><button className="lg-btn--ghost" onClick={() => setDelFor(null)}>Cancel</button><button className="lg-btn lg-appointments-workspace__btn-bg-red-550" disabled={busy} onClick={doDelete}>{busy ? 'Deleting…' : 'Delete host'}</button></>}>
          {err && <div className="lg-err" role="alert">{err}</div>}
          <p className="lg-fs-base lg-appointments-workspace__para-lh1_6">Delete <b>{delFor.name}</b>? If this host has any appointments on record, deletion is blocked — deactivate them instead so their history is kept.</p>
        </Drawer>
      )}
    </div>
  );
}
