import { useEffect, useId, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api } from './api';
import { BRAND, fmtDate, fmtDateTime, fmtMoney, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { RangeDashboard, Coaching, Programs, Households, Vouchers, Closures, Devices, Notifications, Payments } from './RangePhase2';
import { useConfirm, useDialog, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTabs } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

// ---- helpers ---------------------------------------------------------------
const pad2 = (n: number) => String(n).padStart(2, '0');
const minToTime = (m: any) => m == null ? '' : `${pad2(Math.floor(Number(m) / 60) % 24)}:${pad2(Number(m) % 60)}`;
const timeToMin = (s: string) => { if (!s) return null; const [h, mm] = s.split(':').map(Number); return h * 60 + (mm || 0); };
function isoAddDays(iso: string, d: number) { const dt = new Date(iso + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() + d); return dt.toISOString().slice(0, 10); }
function todayIso() { return new Date().toISOString().slice(0, 10); }
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/* This day strip printed "Tuesday 9/9" — no year at all, so a day paged back to
   last September was indistinguishable from this September. The weekday word is
   a day name and stays; the date is now dd/mm/yyyy from the shared formatter,
   which is string arithmetic and cannot move the day. */
function fmtDay(iso: string) { const d = new Date(iso + 'T00:00:00Z'); return `${DOW[d.getUTCDay()]} ${fmtDate(iso)}`; }
/* KEPT FOR RangePhase2.tsx, WHICH IMPORTS IT, AND FOR NOTHING ELSE HERE.
 * Every chip this file draws is the shared one now. RangePhase2 has ten call
 * sites of its own, each reading a [fg, bg] pair out of its own state table, and
 * converting those is a change to that file rather than this one. */
/* A small status chip in two colours: spread it onto the element,
   <span {...chip(fg, bg)}>. The shape is the lg-range-chip class; the colours
   are custom properties. */
function chip(fg: string, bg: string, extraClass?: string) { return { className: `lg-range-chip${extraClass ? ' ' + extraClass : ''}`, style: cssVars({ '--lg-chip-fg': fg, '--lg-chip-bg': bg }) }; }

/* Only the LABELS are kept: every one of these five words is already in
 * statusTone's map, at the tone this screen had picked by hand (booked in
 * progress, checked in good, completed good, no-show bad, cancelled neutral).
 * "No-show" was one of the nine reds; it is the one red now. */
const STATUS_LABEL: Record<string, string> = {
  booked: 'Booked', checked_in: 'Checked in', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled',
};
function bookingChip(s: string) { return <StatusChip status={s} label={STATUS_LABEL[s] || STATUS_LABEL.booked} />; }
/* A BAY's state. "Maintenance" is not a word statusTone can be asked about — it
 * is neither good nor bad, it is a bay you cannot book today — so it is named. */
const BAY_STATE: Record<string, [StatusTone, string]> = {
  in_service: ['good', 'In service'], out_of_service: ['bad', 'Out of service'], maintenance: ['warning', 'Maintenance'],
};

const RANGE_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'board', label: 'Bay Board' },
  { key: 'bookings', label: 'Bookings' },
  { key: 'coaching', label: 'Coaching' },
  { key: 'programs', label: 'Programs' },
  { key: 'households', label: 'Households' },
  { key: 'vouchers', label: 'Vouchers' },
  { key: 'payments', label: 'Payments' },
  { key: 'closures', label: 'Closures' },
  { key: 'balls', label: 'Ball Accounts' },
  { key: 'bays', label: 'Bays' },
  { key: 'products', label: 'Products' },
  { key: 'devices', label: 'Devices' },
  { key: 'notifications', label: 'Notifications' },
  { key: 'config', label: 'Configuration' },
];

export function RangeWorkspace({ tab = 'board', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  /* CONTROLLED, because the dashboard's own tiles navigate between the panels —
     `onNavTab` is what makes "6 bays occupied" open the Bay Board — and a strip
     holding its own selection would have been left pointing at the dashboard
     while another panel was on the screen. */
  const rangePanel = (key: string) => {
    if (key === 'board') return <BayBoard canEdit={canEdit} />;
    if (key === 'bookings') return <Bookings canEdit={canEdit} />;
    if (key === 'coaching') return <Coaching canEdit={canEdit} />;
    if (key === 'programs') return <Programs canEdit={canEdit} />;
    if (key === 'households') return <Households canEdit={canEdit} />;
    if (key === 'vouchers') return <Vouchers canEdit={canEdit} />;
    if (key === 'payments') return <Payments canEdit={canEdit} />;
    if (key === 'closures') return <Closures canEdit={canEdit} />;
    if (key === 'bays') return <Bays canEdit={canEdit} />;
    if (key === 'products') return <Products canEdit={canEdit} />;
    if (key === 'balls') return <BallAccounts canEdit={canEdit} />;
    if (key === 'devices') return <Devices canEdit={canEdit} />;
    if (key === 'notifications') return <Notifications canEdit={canEdit} />;
    if (key === 'config') return <RangeConfig canEdit={canEdit} />;
    return <RangeDashboard canEdit={canEdit} onNavTab={setT} />;
  };
  useEffect(() => setT(tab), [tab]);
  /* ---- THE HEADING IS THE SCREEN, NOT THE VENUE -----------------------------
   * All fifteen Driving Range rows on the menu open this one component, and the
   * heading was the fixed string 'Hudson Park', so heading navigation answered
   * the same three syllables on every one of them: Bay Board, Bookings,
   * Coaching, Vouchers and the rest were indistinguishable from each other to
   * anyone reading by headings. That is WCAG 2.4.6 Headings and Labels (AA) on
   * the one element a screen-reader user lands on first.
   *
   * The tab's own name is what the menu row promised and what the person is
   * looking at, so that is the heading, and RANGE_TABS is the single list both
   * the heading and the tab strip below read from, so the two cannot drift.
   *
   * Hudson Park has not been dropped: it is the chip beside the heading, which
   * is where "which range am I on" belongs. It is beside the h1 rather than
   * inside it, so it is still read out, just not as the screen's name. */
  const label = (RANGE_TABS.find((x) => x.key === t) || RANGE_TABS[0]).label;
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Driving Range', label)} count="Hudson Park" />
      <div className="lg-p-5">
        {/* The shared tab strip. It replaces a row of plain buttons that had
            been given justifyContent of its own because S.toolbarRuled is
            space-between: with sixteen tabs the strip wrapped to two rows and
            Configuration was flung 1,170px to the right edge, reading as an
            unrelated control. ScreenTabs wraps left-aligned, so that fix is
            now in the one place rather than in this screen's style. */}
        <ScreenTabs remember="range" value={t} onChange={setT}
          tabs={RANGE_TABS.map((x) => ({ key: x.key, label: x.label, render: () => rangePanel(x.key) }))} />
      </div>
    </div>
  );
}

// ---- Customer picker (typeahead) -------------------------------------------
function CustomerPicker({ value, onPick }: { value?: { id: string; name: string } | null; onPick: (c: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [open, setOpen] = useState(false);
  const tm = useRef<any>(null);
  // Deliberately silent: this fires on every keystroke and the next one retries,
  // so a banner here would flash on and off while somebody is typing a name.
  useEffect(() => { if (!q || q.length < 2) { setRows([]); return; } clearTimeout(tm.current); tm.current = setTimeout(() => api.searchCustomers(q).then((r) => { setRows(r); setOpen(true); }).catch(() => {}), 200); }, [q]);
  if (value) return <div className="lg-flex lg-items-center lg-gap-2"><StatusChip label={value.name} tone="progress" /><button className="lg-btn--sm" onClick={() => onPick(null)}>change</button></div>;
  return (
    <div className="lg-range-workspace__position-relative">
      <input className="lg-input" placeholder="Search customer by name or email…" value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => rows.length && setOpen(true)} />
      {open && rows.length > 0 && (
        <FloatList className="lg-range-workspace__floatlist-i6" maxHeight={220}>
          {/* Each suggestion was a `<div onClick>`, so the customer could only
              be chosen with a mouse. WCAG 2.1.1 Keyboard, Level A. */}
          {rows.map((r) => <button type="button" key={r.id} className="lg-block lg-w-full lg-text-left lg-pointer lg-fs-md lg-range-workspace__customer-picker-btn" onClick={() => { onPick({ id: r.id, name: r.name }); setOpen(false); setQ(''); }}>{r.name}<span className="lg-text-muted lg-ml-2 lg-fs-sm">{r.email}</span></button>)}
        </FloatList>
      )}
    </div>
  );
}

// =============================================================== BAY BOARD
function BayBoard({ canEdit }: { canEdit: boolean }) {
  const [date, setDate] = useState(todayIso());
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<{ bayId?: string } | null>(null);
  const [moving, setMoving] = useState<any | null>(null);
  const load = () => api.rangeBoard(date).then(setData).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [date]);
  async function act(fn: () => Promise<any>, m: string) { setBusy(true); setErr(null); try { await fn(); setMsg(m); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  const s = data?.summary || {};
  return (
    <div>
      <div className="lg-toolbar lg-p-0 lg-mb-3 lg-range-workspace__bay-board-panel">
        <div className="lg-flex lg-items-center lg-gap-2">
          {/* The two arrows are a single chevron each, so the glyph WAS the
              button's whole accessible name: a screen reader read "single left
              pointing angle quotation mark, button". WCAG 4.1.2 Name, Role,
              Value, Level A. */}
          <button className="lg-btn--ghost" aria-label="Previous day" title="Previous day" onClick={() => setDate((d) => isoAddDays(d, -1))}>‹</button>
          <DateInput type="date" aria-label="Day to show" className="lg-input" wrapClassName="lg-date-input--fill lg-range-workspace__dateinput-wrap-i11" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="lg-btn--ghost" aria-label="Next day" title="Next day" onClick={() => setDate((d) => isoAddDays(d, 1))}>›</button>
          <button className="lg-btn--ghost" onClick={() => setDate(todayIso())}>Today</button>
          <div className="lg-fw-700 lg-ml-2">{fmtDay(date)}</div>
        </div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setCreating({})}>+ New booking</button>}
      </div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        <Tile label="Bays in service" value={`${s.inService ?? 0}/${s.bays ?? 0}`} />
        <Tile label="Booked" value={s.booked ?? 0} />
        <Tile label="Checked in" value={s.checkedIn ?? 0} accent="var(--lg-teal-750)" />
        <Tile label="No-shows" value={s.noShow ?? 0} accent={s.noShow ? 'var(--lg-red-650)' : undefined} />
        <Tile label="Completed" value={s.completed ?? 0} />
      </div>
      {!data ? <div className="lg-text-muted">Loading…</div> : (
        <div className="lg-grid lg-gap-3 lg-range-workspace__div-i1">
          {data.bays.map((bay: any) => {
            const [, bg] = BAY_STATE[bay.status] || BAY_STATE.in_service;
            const outOfService = bay.status !== 'in_service';
            return (
              <div key={bay.id} className={`lg-p-3 lg-range-workspace__bay-board-card lg-range-workspace__div-i2 ${(outOfService) ? 'lg-range-workspace__div-i2--v1a' : 'lg-range-workspace__div-i2--v1b'}`} style={cssVars({ '--lg-range-workspace-i2-background': cssPx(bg) })}>
                <div className="lg-flex lg-items-center lg-justify-between">
                  <div className="lg-fw-800 lg-fs-lg">Bay {bay.bayNumber}</div>
                  <div className="lg-flex lg-gap-1">
                    {bay.covered && <StatusChip title="Covered" label="C" tone="neutral" />}
                    {bay.coachingBay && <StatusChip title="Coaching bay" label="Coach" tone="warning" />}
                    {bay.accessible && <StatusChip title="Accessible" label="♿" tone="progress" />}
                  </div>
                </div>
                {outOfService && <div className="lg-mt-1"><StatusChip label={BAY_STATE[bay.status][1]} tone={BAY_STATE[bay.status][0]} /></div>}
                <div className="lg-mt-2 lg-flex lg-col lg-gap-2">
                  {bay.bookings.length === 0 && <div className="lg-fs-sm lg-text-muted">—{canEdit && !outOfService && <button className="lg-btn--sm lg-ml-2 lg-range-workspace__padding-sp-1-sp-2" onClick={() => setCreating({ bayId: bay.id })}>book</button>}</div>}
                  {bay.bookings.map((bk: any) => (
                    <div key={bk.id} className="lg-range-workspace__bay-board-card-2">
                      <div className="lg-flex lg-items-center lg-justify-between lg-gap-2">
                        <div className="lg-fw-600 lg-fs-md">{minToTime(bk.startMin)}–{minToTime(bk.endMin)}</div>
                        {bookingChip(bk.status)}
                      </div>
                      <div className="lg-fs-sm lg-range-workspace__color-blue-750">{bk.customerName || 'Walk-up'} · {bk.balls} balls{bk.band === 'peak' ? ' · peak' : ''}{bk.assistance ? ' · ⚑ assist' : ''}</div>
                      {canEdit && (
                        <div className="lg-flex lg-gap-1 lg-mt-1 lg-wrap">
                          {bk.status === 'booked' && <button className="lg-range-workspace__mini" disabled={busy} onClick={() => act(() => api.rangeCheckIn(bk.id), 'Checked in.')}>Check in</button>}
                          {bk.status === 'booked' && <button className="lg-range-workspace__mini-2" disabled={busy} onClick={() => act(() => api.rangeNoShow(bk.id), 'Marked no-show.')}>No-show</button>}
                          {bk.status === 'checked_in' && <button className="lg-range-workspace__mini" disabled={busy} onClick={() => act(() => api.rangeComplete(bk.id), 'Session completed.')}>Complete</button>}
                          {(bk.status === 'booked' || bk.status === 'checked_in') && <button className="lg-range-workspace__mini" onClick={() => setMoving(bk)}>Move</button>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {creating && <BookingModal date={date} presetBayId={creating.bayId} onClose={() => setCreating(null)} onSaved={() => { setCreating(null); setMsg('Booking created.'); load(); }} />}
      {moving && <MoveModal booking={moving} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); setMsg('Session moved.'); load(); }} />}
    </div>
  );
}
const mini: any = { background: 'var(--lg-white)', border: '1px solid var(--lg-grey-150-2)', borderRadius: 6, padding: '3px 8px', cursor: 'pointer', fontSize: 11.5, fontWeight: 700, color: BRAND };

/* ---- Every modal in this file is a real dialog now -------------------------
   These five panels (move a session, new booking, bay editor, product editor,
   ball account) were plain divs over a backdrop: no role="dialog", no
   aria-modal, no initial focus, no focus trap, no Escape and no focus restore.
   Nothing announced that a dialog had opened, focus stayed on the board behind
   it, Tab walked out into content the overlay was covering, and there was no
   keyboard way to dismiss any of them. WCAG 4.1.2 and 2.1.1, both Level A.
   `useDialog` in Dialog.tsx is the one place that behaviour lives, and
   Drawer.tsx is the reference for wiring it. */
function MoveModal({ booking, onClose, onMoved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [bays, setBays] = useState<any[]>([]); const [bayId, setBayId] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  // The list of bays to move to. Swallowed before, so a failed load left the
  // select empty and "Move" permanently disabled with nothing said about why.
  useEffect(() => { api.rangeBays().then((b) => setBays(b.filter((x: any) => x.status === 'in_service'))).catch((e: any) => setErr(String(e.message || e))); }, []);
  const form = useDialogForm();
  async function go() { if (!bayId) return; setBusy(true); setErr(null); try { await api.rangeMove(booking.id, bayId); onMoved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-workspace__move-modal-box" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-workspace__move-modal-h2">Move session</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body">{err && <div className="lg-err" role="alert">{err}</div>}
        {form.banner}
        <div className="lg-field"><label className="lg-label" htmlFor={form.id('bayId')}>Move to bay<RequiredMark /></label>
          <select {...form.require('bayId', 'Move to bay', bayId)} className="lg-input" value={bayId} onChange={(e) => setBayId(e.target.value)}><option value="">— Select —</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>
        <div className="lg-fs-sm lg-text-muted">The customer's remaining ball entitlement follows them to the new bay.</div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(go, { busy })} className="lg-btn">Move</button></div>
    </div></div>
  );
}

function BookingModal({ date, presetBayId, onClose, onSaved }: { date: string; presetBayId?: string; onClose: () => void; onSaved: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [bays, setBays] = useState<any[]>([]); const [products, setProducts] = useState<any[]>([]);
  const [cust, setCust] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState<any>({ bayId: presetBayId || '', bookingDate: date, startTime: '18:00', durationMin: 60, productId: '', fromBalance: false, assistance: false, note: '' });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  // Both pickers were swallowed: a failed load left "Choose a bay" and "Choose a
  // bucket" with no options and the officer with no idea the lists had failed
  // rather than being empty.
  useEffect(() => { api.rangeBays().then((b) => setBays(b.filter((x: any) => x.status === 'in_service'))).catch((e: any) => setErr(String(e.message || e))); api.rangeProducts().then((p) => setProducts(p.filter((x: any) => x.productType === 'bucket' || x.productType === 'kids_club'))).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() {
    setErr(null);
    if (!f.bayId) { setErr('Choose a bay.'); return; }
    setBusy(true);
    try { await api.rangeCreateBooking({ customerId: cust?.id, bayId: f.bayId, bookingDate: f.bookingDate, startMin: timeToMin(f.startTime), durationMin: Number(f.durationMin), productId: f.productId || undefined, fromBalance: !!f.fromBalance, assistance: !!f.assistance, note: f.note || undefined }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-workspace__booking-modal-box" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-workspace__move-modal-h2">New booking</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body">
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Customer <span className="lg-text-muted lg-fw-400">(leave blank for a walk-up)</span></label><CustomerPicker value={cust} onPick={setCust} /></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Bay</label><select className="lg-input" value={f.bayId} onChange={(e) => set('bayId', e.target.value)}><option value="">— Select —</option>{bays.map((b) => <option key={b.id} value={b.id}>Bay {b.bayNumber}</option>)}</select></div>
          <div className="lg-field lg-range-workspace__width-120px"><label className="lg-block lg-range-workspace__lbl">Date</label><DateInput type="date" className="lg-input" value={f.bookingDate} onChange={(e) => set('bookingDate', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Start</label><input type="time" className="lg-input" value={f.startTime} onChange={(e) => set('startTime', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Duration</label><select className="lg-input" value={f.durationMin} onChange={(e) => set('durationMin', e.target.value)}><option value={30}>30 min</option><option value={60}>60 min</option><option value={90}>90 min</option></select></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Balls / product</label>
          <select className="lg-input" value={f.productId} onChange={(e) => set('productId', e.target.value)}><option value="">— Select a bucket —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.balls} balls · {fmtMoney(p.price)}</option>)}</select></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2"><input type="checkbox" checked={f.fromBalance} onChange={(e) => set('fromBalance', e.target.checked)} /> Draw these balls from the customer's prepaid balance</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2"><input type="checkbox" checked={f.assistance} onChange={(e) => set('assistance', e.target.checked)} /> Customer requires assistance on arrival</label>
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Note</label><input className="lg-input" value={f.note} onChange={(e) => set('note', e.target.value)} /></div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className={`lg-btn ${(busy) ? 'lg-range-workspace__button-i3--v1a' : 'lg-range-workspace__button-i3--v1b'}`} disabled={busy} onClick={save}>Create booking</button></div>
    </div></div>
  );
}

// =============================================================== BOOKINGS
function Bookings({ canEdit }: { canEdit: boolean }) {
  const [date, setDate] = useState(''); const [status, setStatus] = useState(''); const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const load = () => api.rangeBookings({ date: date || undefined, status: status || undefined, q: q || undefined }).then(setRows).catch((e) => setErr(String(e.message || e)));
  // All three controls are server-side and all three now apply as you change
  // them. They did not before: the date and the status re-ran on change while the
  // text beside them sat waiting for Enter — three controls in one row, two of
  // them live and one of them not, which is the "two different search behaviours
  // on one screen" complaint in miniature. The text is debounced so a booking
  // register is not queried per letter.
  useEffect(() => { const h = setTimeout(load, 300); return () => clearTimeout(h); /* eslint-disable-next-line */ }, [date, status, q]);
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
        <DateInput type="date" aria-label="Day to show" className="lg-input" wrapClassName="lg-date-input--fill lg-range-workspace__dateinput-wrap-i12" value={date} onChange={(e) => setDate(e.target.value)} />
        <select aria-label="Filter by booking status" className="lg-input lg-mb-0 lg-range-workspace__width-160px" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['booked', 'checked_in', 'completed', 'no_show', 'cancelled'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s] || s}</option>)}</select>
        <input className="lg-input lg-mb-0 lg-flex-1 lg-range-workspace__input-i4" aria-label="Search bookings by reference or customer" placeholder="Search reference or customer…" value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit && <button className="lg-btn" onClick={() => setCreating(true)}>+ New booking</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <Empty text="No bookings match." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Date</th><th className="lg-th--last">Time</th><th className="lg-th--last">Bay</th><th className="lg-th--last">Customer</th><th className="lg-th--last">Balls</th><th className="lg-th--last">Band</th><th className="lg-th--last lg-text-right" >Price</th><th className="lg-th--last">Status</th></tr></thead>
          <tbody>{rows.map((b) => (
            <tr key={b.id}>
              <td className="lg-td lg-fw-600" >{b.reference}</td>
              <td className="lg-td">{b.bookingDate}</td>
              <td className="lg-td">{minToTime(b.startMin)}–{minToTime(b.endMin)}</td>
              <td className="lg-td">{b.bayNumber != null ? `Bay ${b.bayNumber}` : '—'}</td>
              <td className="lg-td">{b.customerName || 'Walk-up'}</td>
              <td className="lg-td lg-tabular" >{b.balls}{b.fromBalance ? ' (credit)' : ''}</td>
              <td className="lg-td">{b.band === 'peak' ? <StatusChip label="Peak" tone="warning" /> : <StatusChip label="Off-peak" tone="neutral" />}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(b.price)}</td>
              <td className="lg-td">{bookingChip(b.status)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {creating && <BookingModal date={todayIso()} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}
    </div>
  );
}

// =============================================================== BAYS
function Bays({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const [err, setErr] = useState<string | null>(null);
  const load = () => api.rangeBays().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Every hitting position, its attributes and its in-service status.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ status: 'in_service', floodlit: true })}>+ Add bay</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Bay</th><th className="lg-th--last">Attributes</th><th className="lg-th--last">Target</th><th className="lg-th--last">Dispenser</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((b) => (
            <tr key={b.id}>
              <td className="lg-td lg-fw-700" >Bay {b.bayNumber}</td>
              <td className="lg-td"><span className="lg-inline-flex lg-gap-1 lg-wrap">{b.covered && <StatusChip label="Covered" tone="neutral" />}{b.floodlit && <StatusChip label="Floodlit" tone="neutral" />}{b.accessible && <StatusChip label="Accessible" tone="progress" />}{b.coachingBay && <StatusChip label="Coaching" tone="warning" />}{b.leftHanded && <StatusChip label="LH" tone="neutral" />}</span></td>
              <td className="lg-td">{b.targetOrientation || '—'}</td>
              <td className="lg-td lg-text-muted lg-fs-sm lg-range-workspace__font-family-monospace">{b.dispenserId || '—'}</td>
              <td className="lg-td"><StatusChip label={BAY_STATE[b.status][1]} tone={BAY_STATE[b.status][0]} /></td>
              <td className="lg-td lg-text-right" >{canEdit && <button className="lg-btn--ghost" onClick={() => setEdit(b)}>Edit</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <BayEditor bay={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function BayEditor({ bay, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...bay }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const cbx = (k: string, l: string) => <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2"><input type="checkbox" checked={!!f[k]} onChange={(e) => set(k, e.target.checked)} /> {l}</label>;
  const { ask, node: confirmNode } = useConfirm();
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveBay(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }

  /* "Out of service" is the answer for a bay that exists and is unavailable, and
   * it is one line above this in the Status select. Delete is here for the one
   * case that leaves behind: a bay keyed in error, bay 21 typed for bay 12, which
   * would otherwise sit on the board for ever and hold its bay number against the
   * real one being created. `deleteBlockedBy` comes down with the bay and carries
   * the server's own reason, so a bay anything refers to shows that reason in
   * place of a button that would be refused after the click. */
  async function remove() {
    const answer = await ask({
      title: `Delete Bay ${bay.bayNumber}?`,
      consequence: `Nothing refers to this bay: no booking, lesson, closure, ball ledger movement, coach availability window or device. It is removed entirely and bay number ${bay.bayNumber} becomes free to use again.\n\nIf the bay exists but is unavailable, close this and set its status to "Out of service" instead. This cannot be undone.`,
      confirmLabel: `Delete Bay ${bay.bayNumber}`, danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.rangeDeleteBay(bay.id); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }

  return (<>
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-workspace__bay-editor-box" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-workspace__move-modal-h2">{f.id ? `Edit Bay ${f.bayNumber}` : 'Add bay'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body">{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-range-workspace__width-120px"><label className="lg-block lg-range-workspace__lbl">Bay number</label><input type="number" className="lg-input" value={f.bayNumber || ''} onChange={(e) => set('bayNumber', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Target orientation</label><input className="lg-input" value={f.targetOrientation || ''} onChange={(e) => set('targetOrientation', e.target.value)} placeholder="e.g. North" /></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Dispenser ID</label><input className="lg-input" value={f.dispenserId || ''} onChange={(e) => set('dispenserId', e.target.value)} /></div>
        {cbx('covered', 'Covered')}{cbx('floodlit', 'Floodlit')}{cbx('accessible', 'Accessible')}{cbx('coachingBay', 'Coaching bay')}{cbx('leftHanded', 'Left-handed friendly')}
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Status</label><select className="lg-input" value={f.status || 'in_service'} onChange={(e) => set('status', e.target.value)}><option value="in_service">In service</option><option value="out_of_service">Out of service</option><option value="maintenance">Maintenance</option></select>
          <div className="lg-hint">Out of service takes the bay off the board and refuses new bookings, while everything already recorded against it stays readable. That is the right answer for a bay that exists but is unavailable.</div></div>

        {f.id && (
          <div className="lg-mt-5 lg-pt-4 lg-range-workspace__border-top-1px-solid-page">
            <div className="lg-mb-2 lg-block lg-range-workspace__lbl">Remove this bay</div>
            {bay.deleteBlockedBy
              ? <p className="lg-fs-md lg-text-muted lg-m-0 lg-range-workspace__line-height-16">{bay.deleteBlockedBy}</p>
              : <>
                  <p className="lg-fs-md lg-text-muted lg-range-workspace__bay-editor-p">Nothing refers to this bay, so it can be deleted outright. Use this only for a bay keyed in error.</p>
                  <button className="lg-range-workspace__danger-btn" disabled={busy} onClick={remove}>Delete Bay {bay.bayNumber}</button>
                </>}
          </div>
        )}
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save bay</button></div>
    </div></div>
    {confirmNode}
  </>);
}

// =============================================================== PRODUCTS
function Products({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [edit, setEdit] = useState<any | null>(null); const [err, setErr] = useState<string | null>(null);
  const load = () => api.rangeProducts().then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const TYPE: Record<string, string> = { bucket: 'Bucket', value_card: 'Value card', hire: 'Club hire', kids_club: 'Kids Club', package: 'Package' };
  return (
    <div>
      <div className="lg-flex lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Buckets, prepaid value cards, club hire and Kids Club — the range product catalogue and prices.</div>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setEdit({ productType: 'bucket', gstTreatment: 'gst_free', isActive: true })}>+ Add product</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Product</th><th className="lg-th--last">Type</th><th className="lg-th--last">Balls</th><th className="lg-th--last lg-text-right" >Price</th><th className="lg-th--last">GST</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}>
              {/* "Retired" is said in words. It used to be carried by a 10% opacity
                  drop, which is no signal at all to most readers and none to a
                  screen reader, and it is now the only way a product leaves sale. */}
              <td className="lg-td lg-fw-600" >{p.name}{p.isActive === false && <StatusChip label="Retired" tone="neutral" className="lg-ml-2" />}<div className="lg-fs-sm lg-text-muted">{p.description || ''}</div></td>
              <td className="lg-td">{TYPE[p.productType] || p.productType}</td>
              <td className="lg-td lg-tabular" >{p.balls || '—'}</td>
              <td className="lg-td lg-text-right lg-tabular" >{fmtMoney(p.price)}</td>
              <td className="lg-td">{p.gstTreatment === 'gst' ? 'GST' : 'GST-free'}</td>
              <td className="lg-td lg-text-right" >{canEdit && <button className="lg-btn--ghost" onClick={() => setEdit(p)}>Edit</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <ProductEditor product={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function ProductEditor({ product, onClose, onSaved }: any) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>({ ...product }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.rangeSaveProduct(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-workspace__bay-editor-box" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-workspace__move-modal-h2">{f.id ? 'Edit product' : 'Add product'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body">{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Name</label><input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Type</label><select className="lg-input" value={f.productType} onChange={(e) => set('productType', e.target.value)}><option value="bucket">Bucket</option><option value="value_card">Value card</option><option value="hire">Club hire</option><option value="kids_club">Kids Club</option><option value="package">Package</option></select></div>
          <div className="lg-field lg-range-workspace__width-110px"><label className="lg-block lg-range-workspace__lbl">Balls</label><input type="number" className="lg-input" value={f.balls ?? 0} onChange={(e) => set('balls', e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">Price</label><input type="number" step="0.01" className="lg-input" value={f.price ?? 0} onChange={(e) => set('price', e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-block lg-range-workspace__lbl">GST</label><select className="lg-input" value={f.gstTreatment} onChange={(e) => set('gstTreatment', e.target.value)}><option value="gst_free">GST-free</option><option value="gst">GST</option></select></div>
        </div>
        <div className="lg-field"><label className="lg-block lg-range-workspace__lbl">Description</label><input className="lg-input" value={f.description || ''} onChange={(e) => set('description', e.target.value)} /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active (offered at the counter)</label>
        {/* This tick is how a product leaves the fee schedule, and it is the only
            way. There is no delete: a product is named by every booking it was
            sold on and every voucher issued against it. */}
        <div className="lg-hint">Untick to retire the product. It stops being offered at the counter, and every booking it was sold on and every voucher issued against it stays readable.</div>
      </div>
      <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save product</button></div>
    </div></div>
  );
}

// =============================================================== BALL ACCOUNTS
function BallAccounts({ canEdit }: { canEdit: boolean }) {
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [openId, setOpenId] = useState<string | null>(null);
  const [liab, setLiab] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const load = () => api.rangeBallAccounts(q || undefined).then(setRows).catch((e) => setErr(String(e.message || e)));
  // The three liability tiles. Swallowed before, so a failure showed em dashes
  // that read as "no prepaid balls outstanding" rather than "not loaded".
  useEffect(() => { api.rangeLiability().then(setLiab).catch((e: any) => setErr(String(e.message || e))); }, []);
  // Server search, applying as you type (debounced), and the Search button that
  // used to sit beside it is gone — see the same change on Bookings above.
  useEffect(() => { const h = setTimeout(load, 300); return () => clearTimeout(h); /* eslint-disable-next-line */ }, [q]);
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        <Tile label="Prepaid balls outstanding" value={liab ? Number(liab.balls).toLocaleString() : '—'} />
        <Tile label="Estimated liability" value={liab ? fmtMoney(liab.estimatedValue) : '—'} accent="var(--lg-amber-750)" />
        <Tile label="Accounts with credit" value={liab?.accounts ?? '—'} />
      </div>
      <div className="lg-flex lg-gap-2 lg-mb-3">
        <input className="lg-input lg-mb-0 lg-flex-1" aria-label="Search ball accounts by customer" placeholder="Search customer…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {rows.length === 0 ? <Empty text="No ball accounts. A value-card purchase opens an account." /> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Customer</th><th className="lg-th--last">Email</th><th className="lg-th--last lg-text-right" >Balance</th><th className="lg-th--last">Expires</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((a) => (
            <tr key={a.customerId}>
              <td className="lg-td lg-fw-600" >{a.customerName}</td>
              <td className="lg-td lg-text-muted" >{a.email}</td>
              <td className="lg-td lg-text-right lg-fw-700 lg-tabular" >{Number(a.balance).toLocaleString()} balls</td>
              <td className="lg-td">{a.expiresOn || '—'}</td>
              <td className="lg-td lg-text-right" ><button className="lg-btn--ghost" onClick={() => setOpenId(a.customerId)}>Open</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {openId && <AccountPanel customerId={openId} canEdit={canEdit} onClose={() => setOpenId(null)} onChanged={() => { load(); api.rangeLiability().then(setLiab).catch((e: any) => setErr(String(e.message || e))); }} />}
    </div>
  );
}
function AccountPanel({ customerId, canEdit, onClose, onChanged }: { customerId: string; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [acc, setAcc] = useState<any>(null); const [products, setProducts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [vc, setVc] = useState(''); const [adj, setAdj] = useState(''); const [reason, setReason] = useState('');
  const vcForm = useDialogForm();
  const load = () => api.rangeBallAccount(customerId).then(setAcc).catch((e) => setErr(String(e.message || e)));
  // The value cards you can sell. Swallowed before, so a failure left "Sell"
  // disabled with an empty dropdown and no explanation at the counter.
  useEffect(() => { load(); api.rangeProducts().then((p) => setProducts(p.filter((x: any) => x.productType === 'value_card'))).catch((e: any) => setErr(String(e.message || e))); /* eslint-disable-next-line */ }, [customerId]);
  /* Why a ball-account balance moved. None of these seven is a status word, so
     the tone is named: money in is good, money out is the red it already was,
     and the four bookkeeping reasons are neither. */
  const REASON: Record<string, StatusTone> = {
    value_card: 'good', purchase: 'good', dispense: 'bad', adjustment: 'warning',
    expiry: 'neutral', reversal: 'neutral', transfer: 'neutral',
  };
  async function buy() { if (!vc) return; setBusy(true); setErr(null); try { await api.rangeBuyValueCard({ customerId, productId: vc }); setMsg('Value card credited.'); setVc(''); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  async function adjust() { const q = Number(adj); if (!q || !reason.trim()) { setErr('Enter a quantity and a reason.'); return; } setBusy(true); setErr(null); try { await api.rangeAdjustBalance({ customerId, quantity: q, detail: reason.trim() }); setMsg('Balance adjusted.'); setAdj(''); setReason(''); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div className="lg-overlay" onClick={onClose}><div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-drawer lg-range-workspace__account-panel-box" onClick={(e) => e.stopPropagation()}>
      <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-range-workspace__move-modal-h2">Ball account{acc ? ` — ${acc.customer.fullName}` : ''}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
      <div className="lg-drawer-body">
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
        {!acc ? <div className="lg-text-muted">Loading…</div> : (<>
          <div className="lg-flex lg-gap-4 lg-items-baseline lg-mb-4">
            <div><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-range-workspace__letter-spacing-06em">Balance</div><div className="lg-fw-800 lg-text-brand lg-range-workspace__font-size-fs-2xl">{Number(acc.balance).toLocaleString()} <span className="lg-fs-base lg-text-muted">balls</span></div></div>
            {acc.expiresOn && <div className="lg-fs-md lg-text-muted">Expires {acc.expiresOn}</div>}
          </div>
          {canEdit && (
            <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
              <div className="lg-p-3 lg-range-workspace__account-panel-card lg-range-workspace__div-i5">
                <label className="lg-block lg-range-workspace__lbl" htmlFor={vcForm.id('vc')}>Sell a value card<RequiredMark /></label>
                <div className="lg-flex lg-gap-2"><select {...vcForm.require('vc', 'The value card to sell', vc)} className="lg-input lg-mb-0" value={vc} onChange={(e) => setVc(e.target.value)}><option value="">— Select —</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · +{p.balls}</option>)}</select><button {...vcForm.saveButton(buy, { busy })} className="lg-btn">Sell</button></div>
                {vcForm.whyDisabled}
                {vcForm.banner}
              </div>
              <div className="lg-p-3 lg-range-workspace__account-panel-card lg-range-workspace__div-i5">
                <label className="lg-block lg-range-workspace__lbl">Adjust balance (± balls, reason required)</label>
                <div className="lg-flex lg-gap-2"><input type="number" className="lg-input lg-mb-0 lg-range-workspace__width-90px" placeholder="±balls" value={adj} onChange={(e) => setAdj(e.target.value)} /><input className="lg-input lg-mb-0 lg-flex-1" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /><button className="lg-btn" disabled={busy} onClick={adjust}>Apply</button></div>
              </div>
            </div>
          )}
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-range-workspace__letter-spacing-06em">Statement (append-only ledger)</div>
          <table className="lg-w-full lg-fs-md">
            <thead><tr><th className="lg-th--last lg-range-workspace__padding-sp-2-sp-2">When</th><th className="lg-th--last lg-range-workspace__padding-sp-2-sp-2">Reason</th><th className="lg-th--last lg-range-workspace__padding-sp-2-sp-2">Detail</th><th className="lg-th--last lg-text-right lg-range-workspace__padding-sp-2-sp-2">Change</th><th className="lg-th--last lg-text-right lg-range-workspace__padding-sp-2-sp-2">Balance</th></tr></thead>
            <tbody>{(acc.movements || []).map((m: any, i: number) => { const tone = REASON[m.reason] || REASON.adjustment; return (
              <tr key={i}><td className="lg-text-muted lg-nowrap lg-range-workspace__padding-sp-2-sp-2">{fmtDateTime(m.createdAt)}</td>
                <td className="lg-range-workspace__padding-sp-2-sp-2"><StatusChip label={m.reason} tone={tone} /></td>
                <td className="lg-range-workspace__padding-sp-2-sp-2">{m.detail || ''}{m.bookingRef ? ` (${m.bookingRef})` : ''}</td>
                <td className={`lg-text-right lg-fw-700 lg-tabular lg-range-workspace__padding-sp-2-sp-2 ${(m.quantity < 0) ? 'lg-range-workspace__td-i7--v1a' : 'lg-range-workspace__td-i7--v1b'}`}>{m.quantity > 0 ? '+' : ''}{m.quantity}</td>
                <td className="lg-text-right lg-tabular lg-range-workspace__padding-sp-2-sp-2">{Number(m.balanceAfter).toLocaleString()}</td></tr>
            ); })}</tbody>
          </table>
        </>)}
      </div>
    </div></div>
  );
}

// =============================================================== CONFIG
function RangeConfig({ canEdit }: { canEdit: boolean }) {
  const [cfg, setCfg] = useState<any>(null); const [hours, setHours] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const load = () => api.rangeConfig().then((r) => { setCfg(r.config); setHours(r.hours); }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const set = (k: string, v: any) => setCfg((p: any) => ({ ...p, [k]: v }));
  async function saveCfg() { setBusy(true); setErr(null); try { await api.rangeSaveConfig(cfg); setMsg('Rules saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  async function saveHour(h: any) { setBusy(true); setErr(null); try { await api.rangeSaveHours(h); setMsg('Trading hours saved.'); load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  const num = (k: string, l: string) => <div className="lg-field lg-mb-3" ><label className="lg-block lg-range-workspace__lbl">{l}</label><input type="number" className="lg-input" value={cfg?.[k] ?? ''} disabled={!canEdit} onChange={(e) => set(k, e.target.value)} /></div>;
  if (!cfg) return <div className="lg-text-muted">Loading…</div>;
  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-fw-700 lg-text-brand lg-mb-2">Booking rules</div>
      <div className="lg-grid lg-gap-3 lg-range-workspace__max-width-900px lg-range-workspace__div-i8">
        {num('bookingWindowDays', 'Booking window opens (days ahead)')}
        {num('minLeadMin', 'Minimum lead time (min)')}
        {num('checkoutHoldMin', 'Checkout hold on a bay (min)')}
        {num('earlyCheckinMin', 'Early check-in allowed (min)')}
        {num('noShowGraceMin', 'No-show grace (min)')}
        {num('maxConcurrent', 'Max concurrent bookings / customer')}
        {num('maxBaysPerTxn', 'Max bays per transaction')}
        {num('walkupHoldPct', 'Walk-up bays held back at peak (%)')}
        {num('peakSurchargePct', 'Peak surcharge (%) — 0 = balls-only pricing')}
        {num('valueCardExpiryMonths', 'Value-card credit expiry (months)')}
        <div className="lg-field lg-mb-3" ><label className="lg-block lg-range-workspace__lbl">Booking reference prefix</label><input className="lg-input" value={cfg.refPrefix || 'HP'} disabled={!canEdit} onChange={(e) => set('refPrefix', e.target.value)} /></div>
      </div>
      {canEdit && <button className="lg-btn lg-mt-2 lg-mb-6" disabled={busy} onClick={saveCfg}>Save booking rules</button>}

      <div className="lg-fw-700 lg-text-brand lg-mb-2">Trading hours & peak bands</div>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Day</th><th className="lg-th--last">Open</th><th className="lg-th--last">Close</th><th className="lg-th--last">Peak from</th><th className="lg-th--last">Peak to</th><th className="lg-th--last">Closed</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>{hours.map((h) => <HourRow key={h.weekday} h={h} canEdit={canEdit} busy={busy} onSave={saveHour} />)}</tbody>
      </table>
      <div className="lg-fs-sm lg-text-muted lg-mt-2">A trading day runs past midnight (close time may be after 24:00). Peak bands are a demand-management tool; with peak surcharge at 0% the range charges for balls only, as at present.</div>
    </div>
  );
}
function HourRow({ h, canEdit, busy, onSave }: any) {
  const [o, setO] = useState(minToTime(h.openMin)); const [c, setC] = useState(h.closeMin != null ? `${pad2(Math.floor(h.closeMin / 60))}:${pad2(h.closeMin % 60)}` : '');
  const [ps, setPs] = useState(minToTime(h.peakStartMin)); const [pe, setPe] = useState(minToTime(h.peakEndMin)); const [closed, setClosed] = useState(!!h.closed);
  const DOWN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const closeToMin = (s: string) => { if (!s) return null; const [hh, mm] = s.split(':').map(Number); let v = hh * 60 + (mm || 0); if (v < 360) v += 1440; return v; };
  return (
    <tr>
      <td className="lg-td lg-fw-600" >{DOWN[h.weekday]}</td>
      <td className="lg-td"><input type="time" className="lg-input lg-mb-0 lg-range-workspace__hour-row-input" value={o} disabled={!canEdit || closed} onChange={(e) => setO(e.target.value)} /></td>
      <td className="lg-td"><input type="time" className="lg-input lg-mb-0 lg-range-workspace__hour-row-input" value={c} disabled={!canEdit || closed} onChange={(e) => setC(e.target.value)} /></td>
      <td className="lg-td"><input type="time" className="lg-input lg-mb-0 lg-range-workspace__hour-row-input" value={ps} disabled={!canEdit || closed} onChange={(e) => setPs(e.target.value)} /></td>
      <td className="lg-td"><input type="time" className="lg-input lg-mb-0 lg-range-workspace__hour-row-input" value={pe} disabled={!canEdit || closed} onChange={(e) => setPe(e.target.value)} /></td>
      <td className="lg-td"><input type="checkbox" checked={closed} disabled={!canEdit} onChange={(e) => setClosed(e.target.checked)} /></td>
      {canEdit && <td className="lg-td lg-text-right" ><button className="lg-btn--ghost" disabled={busy} onClick={() => onSave({ weekday: h.weekday, closed, openMin: timeToMin(o), closeMin: closeToMin(c), peakStartMin: timeToMin(ps), peakEndMin: timeToMin(pe) })}>Save</button></td>}
    </tr>
  );
}

// ---- shared ----------------------------------------------------------------
function Tile({ label, value, accent }: { label: string; value: any; accent?: string }) {
  return <div className="lg-range-workspace__tile-card lg-range-workspace__div-i9"><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-range-workspace__letter-spacing-06em">{label}</div><div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-tabular lg-range-workspace__div-i10" style={cssVars({ '--lg-range-workspace-i10-color': cssPx(accent || BRAND) })}>{value}</div></div>;
}
function Empty({ text }: { text: string }) { return <div className="lg-p-7 lg-text-center lg-text-muted lg-italic">{text}</div>; }

// re-exported so the phase-2 tabs (RangePhase2.tsx) share exactly these helpers
export { chip, minToTime, timeToMin, todayIso, isoAddDays, fmtDay, pad2, DOW, mini, CustomerPicker, Tile, Empty };
