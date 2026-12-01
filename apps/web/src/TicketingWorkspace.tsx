import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { PURPLE, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { ScreenTabs } from './ScreenTabs';
import { useConfirm } from './Dialog';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * TICKETING (BR-T0 to BR-T9), under Venues & Fields.
 * ========================================================================== */
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const localInput = (v?: string | null) => { if (!v) return ''; const d = new Date(v); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const STATUS: Record<string, string> = { draft: 'Draft', on_sale: 'On sale', sales_closed: 'Sales closed', cancelled: 'Cancelled', completed: 'Completed' };
const TABS = [
  { key: 'events', label: 'Events' }, { key: 'sell', label: 'Box Office' }, { key: 'checkin', label: 'Check-in' }, { key: 'refunds', label: 'Orders and Refunds' },
  { key: 'seasons', label: 'Seasons and Bundles' }, { key: 'seats', label: 'Seat Maps' }, { key: 'settings', label: 'Settings' },
];

async function openPrint(ticketIds: string[], width: 58 | 80) {
  const html = await api.tkPrint({ ticketIds, width });
  const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000);
}
function download(name: string, base64: string, type: string) {
  const bin = atob(base64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const u = URL.createObjectURL(new Blob([b], { type })); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
}

export function TicketingWorkspace({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { setFlash, flashRegion } = useFlash();
  const panels: Record<string, () => JSX.Element> = {
    events: () => <Events canEdit={canEdit} flash={setFlash} />, sell: () => <BoxOffice canEdit={canEdit} flash={setFlash} />, checkin: () => <CheckIn />,
    refunds: () => <Refunds canEdit={canEdit} flash={setFlash} />, seasons: () => <Seasons canEdit={canEdit} flash={setFlash} />,
    seats: () => <SeatMaps canConfig={canConfig} flash={setFlash} />, settings: () => <TicketingSettings canConfig={canConfig} flash={setFlash} />,
  };
  return (
    <div>
      {flashRegion}
      <ScreenTabs remember="venue.ticketing" tabs={TABS.map((t) => ({ ...t, render: panels[t.key] }))} />
    </div>
  );
}

function useEvents() {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const load = () => api.tkEvents().then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  return { rows, err, load };
}

/* ---- Events, types, early-bird prices ---------------------------------------- */
function Events({ canEdit, flash }: { canEdit: boolean; flash: (m: string) => void }) {
  const { rows, err, load } = useEvents();
  const { ask, node: confirmNode } = useConfirm();
  const [edit, setEdit] = useState<any | null>(null);
  const [report, setReport] = useState<any | null>(null);
  const [e2, setE2] = useState<string | null>(null);
  const [maps, setMaps] = useState<any[]>([]); const [pols, setPols] = useState<any[]>([]);
  useEffect(() => { api.tkSeatMaps().then(setMaps).catch(() => setMaps([])); api.tkPolicies().then(setPols).catch(() => setPols([])); }, []);
  const blank = { title: '', venueName: '', startsAt: '', capacity: '', online: true, seatMapId: '', refundPolicyId: '', salesOpenAt: '', salesCloseAt: '', types: [{ name: 'Adult', price: '', capacity: '', admits: 1, windows: [] }] };
  async function save() {
    setE2(null);
    try {
      const dto = { ...edit, startsAt: edit.startsAt ? new Date(edit.startsAt).toISOString() : '', salesOpenAt: edit.salesOpenAt ? new Date(edit.salesOpenAt).toISOString() : null, salesCloseAt: edit.salesCloseAt ? new Date(edit.salesCloseAt).toISOString() : null, seatMapId: edit.seatMapId || null, refundPolicyId: edit.refundPolicyId || null,
        types: edit.types.map((t: any) => ({ ...t, price: Number(t.price), windows: (t.windows || []).map((w: any) => ({ ...w, price: Number(w.price), startsAt: new Date(w.startsAt).toISOString(), endsAt: new Date(w.endsAt).toISOString() })) })) };
      const r = await api.tkSaveEvent(dto); flash(`${r.eventNumber} saved.`); setEdit(null); load();
    } catch (x: any) { setE2(x.message); }
  }
  async function open(id: string) { const e = await api.tkEvent(id); setEdit({ ...e, startsAt: localInput(e.startsAt), salesOpenAt: localInput(e.salesOpenAt), salesCloseAt: localInput(e.salesCloseAt), seatMapId: e.seatMapId || '', refundPolicyId: e.refundPolicyId || '', types: e.types.map((t: any) => ({ ...t, windows: (t.windows || []).map((w: any) => ({ ...w, startsAt: localInput(w.startsAt), endsAt: localInput(w.endsAt) })) })) }); }
  const setType = (i: number, patch: any) => setEdit({ ...edit, types: edit.types.map((t: any, j: number) => (j === i ? { ...t, ...patch } : t)) });
  return (
    <div>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && !edit && <button className="lg-btn lg-mb-3" onClick={() => setEdit(blank)}>New event</button>}
      {edit && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">{edit.id ? `Edit ${edit.eventNumber}` : 'New ticketed event'}</h3>
        {e2 && <div className="lg-err" role="alert">{e2}</div>}
        <div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label lg-flex-2" >Title<input className="lg-input" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >Venue<input className="lg-input" value={edit.venueName || ''} onChange={(e) => setEdit({ ...edit, venueName: e.target.value })} /></label>
          <label className="lg-label">Starts<input type="datetime-local" className="lg-input" value={edit.startsAt} onChange={(e) => setEdit({ ...edit, startsAt: e.target.value })} /></label>
          <label className="lg-label">Capacity (people)<input className="lg-input lg-ticketing-workspace__events-w-100" inputMode="numeric" value={edit.capacity ?? ''} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} /></label>
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
          <label className="lg-label">Seating<select className="lg-input" value={edit.seatMapId} onChange={(e) => setEdit({ ...edit, seatMapId: e.target.value })}><option value="">General admission</option>{maps.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.seats} seats)</option>)}</select></label>
          <label className="lg-label">Refund policy<select className="lg-input" value={edit.refundPolicyId} onChange={(e) => setEdit({ ...edit, refundPolicyId: e.target.value })}><option value="">The council&rsquo;s default</option>{pols.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label className="lg-label">Online sales open<input type="datetime-local" className="lg-input" value={edit.salesOpenAt || ''} onChange={(e) => setEdit({ ...edit, salesOpenAt: e.target.value })} /></label>
          <label className="lg-label">Online sales close<input type="datetime-local" className="lg-input" value={edit.salesCloseAt || ''} onChange={(e) => setEdit({ ...edit, salesCloseAt: e.target.value })} /></label>
          <label className="lg-fs-md lg-ticketing-workspace__events-label"><input type="checkbox" checked={edit.online !== false} onChange={(e) => setEdit({ ...edit, online: e.target.checked })} /> Sold online and in the resident app</label>
        </div>
        <div className="lg-fw-600 lg-fs-md lg-ticketing-workspace__events-box">Ticket types</div>
        {edit.types.map((t: any, i: number) => (
          <div key={i} className="lg-p-2 lg-mb-2 lg-ticketing-workspace__events-box-2">
            <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
              <label className="lg-label">Name<input className="lg-input" value={t.name} onChange={(e) => setType(i, { name: e.target.value })} /></label>
              <label className="lg-label">Price (incl. GST)<input className="lg-input lg-ticketing-workspace__events-w-100" inputMode="decimal" value={t.price} onChange={(e) => setType(i, { price: e.target.value })} /></label>
              <label className="lg-label">How many<input className="lg-input lg-ticketing-workspace__events-w-90" inputMode="numeric" value={t.capacity ?? ''} onChange={(e) => setType(i, { capacity: e.target.value })} /></label>
              <label className="lg-label">Admits<input className="lg-input lg-ticketing-workspace__events-w-70" inputMode="numeric" value={t.admits ?? 1} onChange={(e) => setType(i, { admits: e.target.value })} /></label>
              <label className="lg-fs-md"><input type="checkbox" checked={!!t.needsConcession} onChange={(e) => setType(i, { needsConcession: e.target.checked })} /> Proof of concession</label>
              <button className="lg-btn--ghost" onClick={() => setType(i, { windows: [...(t.windows || []), { label: 'Early bird', price: '', startsAt: localInput(new Date().toISOString()), endsAt: '', quantityLimit: '' }] })}>Add an early-bird price</button>
            </div>
            {(t.windows || []).map((w: any, k: number) => {
              const setW = (patch: any) => setType(i, { windows: t.windows.map((x: any, j: number) => (j === k ? { ...x, ...patch } : x)) });
              return <div key={k} className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2 lg-pl-3">
                <label className="lg-label">Label<input className="lg-input" value={w.label} onChange={(e) => setW({ label: e.target.value })} /></label>
                <label className="lg-label">Price<input className="lg-input lg-ticketing-workspace__events-w-90" inputMode="decimal" value={w.price} onChange={(e) => setW({ price: e.target.value })} /></label>
                <label className="lg-label">From<input type="datetime-local" className="lg-input" value={w.startsAt} onChange={(e) => setW({ startsAt: e.target.value })} /></label>
                <label className="lg-label">Until<input type="datetime-local" className="lg-input" value={w.endsAt} onChange={(e) => setW({ endsAt: e.target.value })} /></label>
                <label className="lg-label">First how many<input className="lg-input lg-ticketing-workspace__events-w-90" inputMode="numeric" value={w.quantityLimit ?? ''} onChange={(e) => setW({ quantityLimit: e.target.value })} /></label>
              </div>;
            })}
          </div>
        ))}
        <div className="lg-flex lg-gap-2">
          <button className="lg-btn--ghost" onClick={() => setEdit({ ...edit, types: [...edit.types, { name: '', price: '', admits: 1, windows: [] }] })}>Add a ticket type</button>
          <button className="lg-btn" onClick={save}>Save</button><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
        </div>
      </div>}
      {report && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">{report.event.title}: sales</h3>
        <table className="lg-table"><thead><tr>{['Ticket', 'Sold', 'Early bird', 'Arrived', 'Returned', 'Net'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{report.byType.map((x: any) => <tr key={x.type}><td className="lg-td">{x.type}</td><td className="lg-td">{x.sold}</td><td className="lg-td">{x.earlyBird}</td><td className="lg-td">{x.checkedIn}</td><td className="lg-td">{x.returned}</td><td className="lg-td">{fmtMoney(x.net)}</td></tr>)}</tbody></table>
        <table className="lg-table lg-mt-2" ><thead><tr>{['Channel', 'Orders', 'Tickets', 'Net'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{report.byChannel.map((x: any) => <tr key={x.channel}><td className="lg-td">{x.channel}</td><td className="lg-td">{x.orders}</td><td className="lg-td">{x.tickets}</td><td className="lg-td">{fmtMoney(x.net)}</td></tr>)}</tbody></table>
        <button className="lg-btn--ghost lg-mt-2" onClick={() => setReport(null)}>Close</button>
      </div>}
      <table className="lg-table"><thead><tr>{['Event', 'When', 'Venue', 'Status', 'Sold', 'Arrived', 'Takings', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((e) => (
          <tr key={e.id}><td className="lg-td">{e.eventNumber} {e.title}{e.seated ? ' (seated)' : ''}</td><td className="lg-td">{when(e.startsAt)}</td><td className="lg-td">{e.venue || ''}</td><td className="lg-td">{STATUS[e.status]}</td>
            <td className="lg-td">{e.sold}{e.capacity ? ` of ${e.capacity}` : ''}</td><td className="lg-td">{e.checkedIn}</td><td className="lg-td">{fmtMoney(e.revenue)}</td>
            <td className="lg-td"><span className="lg-flex lg-gap-1 lg-wrap">
              {canEdit && <button className="lg-btn--ghost" onClick={() => open(e.id)}>Edit</button>}
              <button className="lg-btn--ghost" onClick={() => api.tkReport(e.id).then(setReport)}>Sales</button>
              {canEdit && e.status === 'draft' && <button className="lg-btn--ghost" onClick={() => api.tkSetStatus(e.id, 'on_sale').then(() => { flash('On sale.'); load(); }).catch((x: any) => flash(x.message))}>Put on sale</button>}
              {canEdit && e.status === 'on_sale' && <button className="lg-btn--ghost" onClick={() => api.tkSetStatus(e.id, 'sales_closed').then(() => { flash('Online sales closed; the door can still sell.'); load(); })}>Close sales</button>}
              {canEdit && ['on_sale', 'sales_closed', 'draft'].includes(e.status) && <button className="lg-btn--ghost" onClick={async () => { if (await ask({ title: `Cancel ${e.title}?`, consequence: 'Every ticket sold for it is refunded in full, back to how it was paid, whatever the refund policy says.', confirmLabel: 'Cancel the event and refund' })) api.tkSetStatus(e.id, 'cancelled').then((r: any) => { flash(`Cancelled; ${r.refunded} ticket(s) refunded in full.`); load(); }); }}>Cancel event</button>}
            </span></td></tr>))}
          {!rows.length && <tr><td colSpan={8} className="lg-empty">No ticketed events yet. Make one with its ticket types, then put it on sale.</td></tr>}</tbody>
      </table>
    </div>
  );
}

/* ---- Box office ------------------------------------------------------------------ */
function BoxOffice({ canEdit, flash }: { canEdit: boolean; flash: (m: string) => void }) {
  const { rows } = useEvents();
  const [evId, setEvId] = useState(''); const [ev, setEv] = useState<any | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({}); const [seats, setSeats] = useState<string[]>([]); const [seatType, setSeatType] = useState('');
  const [buyer, setBuyer] = useState({ name: '', email: '', phone: '' }); const [channel, setChannel] = useState('counter'); const [method, setMethod] = useState('cash');
  const [order, setOrder] = useState<any | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setEv(null); setSeats([]); setQty({}); if (evId) api.tkEvent(evId).then((e) => { setEv(e); setSeatType(e.types[0]?.id || ''); }).catch((x: any) => setErr(x.message)); }, [evId]);
  async function hold() {
    setErr(null);
    try {
      const items = ev.seatMapId ? [{ ticketTypeId: seatType, seatIds: seats }] : Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([k, v]) => ({ ticketTypeId: k, quantity: Number(v) }));
      setOrder(await api.tkCreateOrder({ eventId: ev.id, channel, buyerName: buyer.name || null, buyerEmail: buyer.email || null, buyerPhone: buyer.phone || null, items }));
    } catch (x: any) { setErr(x.message); }
  }
  async function pay() {
    setErr(null);
    try { const r = await api.tkPay(order.id, { method }); setOrder(r); flash(`${r.orderNumber} paid: ${r.tickets.length} ticket(s).`); api.tkEvent(ev.id).then(setEv); }
    catch (x: any) { setErr(x.message); }
  }
  const onSale = rows.filter((e) => ['on_sale', 'sales_closed'].includes(e.status));
  return (
    <div className="lg-ticketing-workspace__events-card">
      <h3 className="lg-ticketing-workspace__events-h3">Sell tickets</h3>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label lg-flex-1" >Event<select className="lg-input" value={evId} onChange={(e) => { setEvId(e.target.value); setOrder(null); }}><option value="">Choose…</option>{onSale.map((e) => <option key={e.id} value={e.id}>{e.title}, {when(e.startsAt)}</option>)}</select></label>
        <label className="lg-label">Sold by<select className="lg-input" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="counter">Counter</option><option value="phone">Phone</option><option value="door">At the door</option></select></label>
      </div>
      {ev && !order && <>
        {ev.seatMapId ? <SeatPicker seats={ev.seats} chosen={seats} onToggle={(id) => setSeats(seats.includes(id) ? seats.filter((x) => x !== id) : [...seats, id])} types={ev.types} type={seatType} onType={setSeatType} />
          : <table className="lg-table lg-mt-3" ><thead><tr>{['Ticket', 'Price now', 'Left', 'How many'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
            <tbody>{ev.types.filter((t: any) => t.isActive).map((t: any) => <tr key={t.id}><td className="lg-td">{t.name}{t.admits > 1 ? ` (admits ${t.admits})` : ''}{t.needsConcession ? ', check the concession card' : ''}</td>
              <td className="lg-td">{fmtMoney(t.priceNow)}{t.priceLabel ? ` (${t.priceLabel})` : ''}</td><td className="lg-td">{t.remaining ?? ''}</td>
              <td className="lg-td"><input className="lg-input lg-ticketing-workspace__events-w-70" inputMode="numeric" aria-label={`How many ${t.name}`} value={qty[t.id] || ''} onChange={(e) => setQty({ ...qty, [t.id]: e.target.value })} /></td></tr>)}</tbody></table>}
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Buyer&rsquo;s name<input className="lg-input" value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} /></label>
          <label className="lg-label">Email<input className="lg-input" value={buyer.email} onChange={(e) => setBuyer({ ...buyer, email: e.target.value })} /></label>
          <label className="lg-label">Phone<input className="lg-input" value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: e.target.value })} /></label>
          {canEdit && <button className="lg-btn" onClick={hold}>Hold the tickets</button>}
        </div>
      </>}
      {order && <div className="lg-mt-3">
        <div className="lg-fs-base lg-fw-600">{order.orderNumber}: {fmtMoney(order.total)} {order.status === 'held' ? `(held until ${new Date(order.holdExpiresAt).toLocaleTimeString('en-AU')})` : ''}</div>
        <ul className="lg-fs-md">{order.tickets.map((t: any) => <li key={t.id}>{t.type}{t.seat ? `, ${t.seat}` : ''}: {fmtMoney(t.price)}</li>)}</ul>
        {order.status === 'held' ? <div className="lg-flex lg-gap-2 lg-items-end">
          <label className="lg-label">Paid by<select className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Cash</option><option value="eftpos">EFTPOS</option><option value="card">Card</option><option value="cheque">Cheque</option></select></label>
          <button className="lg-btn" onClick={pay}>Take payment</button>
          <button className="lg-btn--ghost" onClick={() => api.tkCancel(order.id).then(() => { setOrder(null); flash('Cancelled; the tickets are back on sale.'); })}>Cancel</button>
        </div> : <div className="lg-flex lg-gap-2">
          <button className="lg-btn" onClick={() => openPrint(order.tickets.map((t: any) => t.id), 80)}>Print (80 mm)</button>
          <button className="lg-btn--ghost" onClick={() => openPrint(order.tickets.map((t: any) => t.id), 58)}>Print (58 mm)</button>
          <button className="lg-btn--ghost" onClick={() => { setOrder(null); setQty({}); setSeats([]); }}>Next sale</button>
        </div>}
      </div>}
    </div>
  );
}

function SeatPicker({ seats, chosen, onToggle, types, type, onType }: { seats: any[]; chosen: string[]; onToggle: (id: string) => void; types: any[]; type: string; onType: (t: string) => void }) {
  const rows = Array.from(new Set(seats.map((s) => `${s.section}|${s.row}`)));
  return (
    <div className="lg-mt-3">
      <label className="lg-label">Ticket type for these seats<select className="lg-input lg-ticketing-workspace__seat-picker-select" value={type} onChange={(e) => onType(e.target.value)}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}, {fmtMoney(t.priceNow)}</option>)}</select></label>
      <div className="lg-text-center lg-fs-sm lg-text-muted lg-ticketing-workspace__seat-picker-box">Stage</div>
      {rows.map((rk) => { const [section, row] = rk.split('|'); return (
        <div key={rk} className="lg-flex lg-gap-1 lg-items-center lg-justify-center lg-mb-1">
          <span className="lg-fs-sm lg-text-muted lg-text-right lg-ticketing-workspace__events-w-90">{section} {row}</span>
          {seats.filter((s) => s.section === section && s.row === row).map((s) => {
            const avail = s.status ? s.status === 'available' : s.available; const on = chosen.includes(s.id); const taken = !avail && !on;
            return <button key={s.id} type="button" title={taken ? 'Already sold or held' : undefined} disabled={taken} aria-pressed={on} aria-label={`${section} row ${row} seat ${s.number}${s.kind !== 'standard' ? `, ${s.kind}` : ''}${avail ? '' : ', taken'}`}
              onClick={() => onToggle(s.id)} className={`lg-fs-xs lg-ticketing-workspace__seat-picker-btn lg-ticketing-workspace__button-i1 ${(avail) ? 'lg-ticketing-workspace__button-i1--v1a' : 'lg-ticketing-workspace__button-i1--v1b'} ${(on) ? 'lg-ticketing-workspace__button-i1--v2a' : 'lg-ticketing-workspace__button-i1--v2b'}`} style={cssVars({ '--lg-ticketing-workspace-i1-background': cssPx(on ? PURPLE : !avail ? 'var(--lg-grey-100)' : s.kind === 'accessible' ? 'var(--lg-blue-50-2)' : 'var(--lg-white)') })}>{s.number}</button>;
          })}
        </div>); })}
      <div className="lg-fs-sm lg-text-muted lg-text-center">{chosen.length} seat(s) chosen. Blue seats are accessible; grey are taken.</div>
    </div>
  );
}

/* ---- Check-in --------------------------------------------------------------------- */
function CheckIn() {
  const { rows } = useEvents();
  const [evId, setEvId] = useState(''); const [code, setCode] = useState(''); const [last, setLast] = useState<any | null>(null);
  const [list, setList] = useState<any[]>([]); const [camera, setCamera] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const loadList = () => evId && api.tkAttendees(evId).then(setList).catch(() => setList([]));
  useEffect(() => { loadList(); }, [evId]);
  async function check(c: string, method = 'scan') { if (!c) return; const r = await api.tkCheckIn({ eventId: evId, code: c, method }); setLast(r); setCode(''); loadList(); }
  useEffect(() => {
    if (!camera) return;
    const BD = (window as any).BarcodeDetector; if (!BD) { setLast({ ok: false, reason: 'This browser cannot read QR codes from the camera. Use a scanner that types into the box, or type the code.' }); setCamera(false); return; }
    let stream: MediaStream | null = null; let stop = false; const det = new BD({ formats: ['qr_code'] });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => { stream = s; if (video.current) { video.current.srcObject = s; video.current.play(); }
      const tick = async () => { if (stop || !video.current) return; try { const found = await det.detect(video.current); if (found[0]?.rawValue) await check(found[0].rawValue, 'scan'); } catch { /* next frame */ } setTimeout(tick, 600); }; tick(); }).catch(() => setCamera(false));
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [camera, evId]);
  const on = rows.filter((e) => ['on_sale', 'sales_closed', 'completed'].includes(e.status));
  return (
    <div className="lg-ticketing-workspace__events-card">
      <h3 className="lg-ticketing-workspace__events-h3">Check people in</h3>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label lg-flex-1" >Event<select className="lg-input" value={evId} onChange={(e) => setEvId(e.target.value)}><option value="">Choose…</option>{on.map((e) => <option key={e.id} value={e.id}>{e.title}, {when(e.startsAt)}</option>)}</select></label>
        {evId && <label className="lg-label lg-flex-1" >Scan or type the ticket code<input autoFocus className="lg-input" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') check(code.trim(), 'paper'); }} /></label>}
        {evId && <button className="lg-btn--ghost" onClick={() => setCamera(!camera)}>{camera ? 'Stop the camera' : 'Use the camera'}</button>}
      </div>
      {camera && <video ref={video} muted playsInline className="lg-w-full lg-mt-2 lg-ticketing-workspace__check-in-video" />}
      {last && <div role="status" className={`lg-mt-3 lg-p-3 lg-fs-lg lg-fw-600 lg-ticketing-workspace__check-in-box ${(last.ok) ? 'lg-ticketing-workspace__div-i2--v1a' : 'lg-ticketing-workspace__div-i2--v1b'}`}>
        {last.ok ? `In: ${last.type}${last.seat ? `, ${last.seat}` : ''}${last.admits > 1 ? `, admits ${last.admits}` : ''}${last.holder ? `, ${last.holder}` : ''}` : `Not admitted: ${last.reason}`}</div>}
      {evId && <table className="lg-table lg-mt-3" ><thead><tr>{['Name', 'Ticket', 'Seat', 'Order', 'Arrived', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{list.map((a) => <tr key={a.id}><td className="lg-td">{a.holder || a.buyer || ''}</td><td className="lg-td">{a.ticketNumber} {a.type}{a.admits > 1 ? ` (${a.admits})` : ''}</td><td className="lg-td">{a.seat || ''}</td><td className="lg-td">{a.orderNumber}</td>
          <td className="lg-td">{a.checkedInAt ? new Date(a.checkedInAt).toLocaleTimeString('en-AU') : ''}</td>
          <td className="lg-td">{a.status === 'valid' && <button className="lg-btn--ghost" onClick={() => api.tkCheckIn({ eventId: evId, ticketId: a.id, method: 'list' }).then((r: any) => { setLast(r); loadList(); })}>Check in</button>}</td></tr>)}
          {!list.length && <tr><td colSpan={6} className="lg-empty">No tickets sold for this event yet.</td></tr>}</tbody></table>}
    </div>
  );
}

/* ---- Orders, refunds and credits ------------------------------------------------- */
function Refunds({ canEdit, flash }: { canEdit: boolean; flash: (m: string) => void }) {
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [o, setO] = useState<any | null>(null);
  const [pick, setPick] = useState<string[]>([]); const [quote, setQuote] = useState<any | null>(null); const [pct, setPct] = useState(''); const [reason, setReason] = useState(''); const [err, setErr] = useState<string | null>(null);
  const search = () => api.tkOrders({ q }).then(setRows).catch((x: any) => setErr(x.message));
  useEffect(() => { search(); }, []);
  const open = (id: string) => api.tkOrder(id).then((r) => { setO(r); setPick([]); setQuote(null); });
  useEffect(() => { setQuote(null); if (pick.length) api.tkRefundQuote(pick).then(setQuote).catch((x: any) => setErr(x.message)); }, [pick.join('|')]);
  async function go(mode: 'refund' | 'credit') {
    setErr(null);
    try { const r = await api.tkRefund({ ticketIds: pick, mode, overridePct: pct === '' ? undefined : Number(pct), reason }); flash(mode === 'refund' ? `Refunded ${fmtMoney(r.amount)} (${r.pct}%${r.adminFee ? `, less ${fmtMoney(r.adminFee)} fee` : ''}).` : `Credit of ${fmtMoney(r.amount)} on the customer's record.`); open(o.id); search(); }
    catch (x: any) { setErr(x.message); }
  }
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-mb-2"><input className="lg-input lg-ticketing-workspace__refunds-max-w-320" aria-label="Find an order by number, name or email" placeholder="Order number, name or email" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(); }} /><button className="lg-btn--ghost" onClick={search}>Find</button></div>
      {o && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">{o.orderNumber}: {o.event} ({o.status})</h3>
        <div className="lg-fs-md lg-text-muted">{o.buyerName || ''} {o.buyerEmail || ''} · {o.channel} · {fmtMoney(o.total)}{o.creditUsed ? `, ${fmtMoney(o.creditUsed)} paid by credit` : ''}</div>
        <table className="lg-table lg-mt-2" ><thead><tr>{['', 'Ticket', 'Type', 'Seat', 'Price', 'Status', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{o.tickets.map((t: any) => <tr key={t.id}><td className="lg-td">{t.status === 'valid' && <input type="checkbox" aria-label={`Choose ${t.ticketNumber}`} checked={pick.includes(t.id)} onChange={(e) => setPick(e.target.checked ? [...pick, t.id] : pick.filter((x) => x !== t.id))} />}</td>
            <td className="lg-td">{t.ticketNumber}</td><td className="lg-td">{t.type}</td><td className="lg-td">{t.seat || ''}</td><td className="lg-td">{fmtMoney(t.price)}</td><td className="lg-td">{t.status}{t.refunded ? `, ${fmtMoney(t.refunded)} back` : ''}</td>
            <td className="lg-td">{['valid', 'checked_in'].includes(t.status) && <span className="lg-flex lg-gap-1"><button className="lg-btn--ghost" onClick={() => openPrint([t.id], 80)}>Print</button>
              <button className="lg-btn--ghost" onClick={() => api.tkApple(t.id).then((r: any) => download(r.fileName, r.contentBase64, r.contentType)).catch((x: any) => setErr(x.message))}>Apple Wallet</button>
              <button className="lg-btn--ghost" onClick={() => api.tkGoogle(t.id).then((r: any) => window.open(r.url, '_blank')).catch((x: any) => setErr(x.message))}>Google Wallet</button></span>}</td></tr>)}</tbody></table>
        {quote && canEdit && <div className="lg-mt-3 lg-fs-md">
          <div>{quote.daysBefore} days before the event, the policy gives back {quote.pct}% ({fmtMoney(quote.refund)} as a refund{quote.adminFee ? ` after a ${fmtMoney(quote.adminFee)} fee` : ''}{quote.allowCredit ? `, or ${fmtMoney(quote.credit)} as a credit` : ''}).</div>
          <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2 lg-wrap">
            <label className="lg-label">Override the percentage<input className="lg-input lg-ticketing-workspace__events-w-90" inputMode="numeric" value={pct} onChange={(e) => setPct(e.target.value)} placeholder={String(quote.pct)} /></label>
            <label className="lg-label lg-flex-1" >Reason<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <button className="lg-btn" onClick={() => go('refund')}>Refund</button>
            {o.customerId && <button className="lg-btn--ghost" onClick={() => go('credit')}>Give a credit</button>}
          </div>
        </div>}
      </div>}
      <table className="lg-table"><thead><tr>{['Order', 'Event', 'Buyer', 'Channel', 'Tickets', 'Total', 'Status'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="lg-pointer" onClick={() => open(r.id)}><td className="lg-td">{r.orderNumber}</td><td className="lg-td">{r.event}</td><td className="lg-td">{r.buyerName || ''}</td><td className="lg-td">{r.channel}</td><td className="lg-td">{r.tickets}</td><td className="lg-td">{fmtMoney(r.total)}</td><td className="lg-td">{r.status}</td></tr>)}
          {!rows.length && <tr><td colSpan={7} className="lg-empty">No orders match.</td></tr>}</tbody></table>
    </div>
  );
}

/* ---- Seasons and bundles ------------------------------------------------------------ */
function Seasons({ canEdit, flash }: { canEdit: boolean; flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]); const { rows: events } = useEvents();
  const [f, setF] = useState<any>({ name: '', kind: 'bundle', price: '', eventIds: [], maxEvents: '', startsOn: '', endsOn: '' }); const [err, setErr] = useState<string | null>(null);
  const load = () => api.tkSeasons().then(setRows).catch((x: any) => setErr(x.message));
  useEffect(() => { load(); }, []);
  async function save() { setErr(null); try { await api.tkSaveSeason({ ...f, price: Number(f.price), maxEvents: f.maxEvents ? Number(f.maxEvents) : null }); flash(`${f.name} saved.`); setF({ ...f, name: '', price: '' }); load(); } catch (x: any) { setErr(x.message); } }
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">New season or bundle</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Name<input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="lg-label">Kind<select className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="bundle">Bundle: these events</option><option value="season">Season pass: any N events</option></select></label>
          <label className="lg-label">Price<input className="lg-input lg-ticketing-workspace__events-w-100" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></label>
          {f.kind === 'season' && <><label className="lg-label">Events it covers<input className="lg-input lg-ticketing-workspace__seasons-w-80" inputMode="numeric" value={f.maxEvents} onChange={(e) => setF({ ...f, maxEvents: e.target.value })} /></label>
            <label className="lg-label">From<DateInput type="date" className="lg-input" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></label>
            <label className="lg-label">To<DateInput type="date" className="lg-input" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></label></>}
        </div>
        {f.kind === 'bundle' && <div className="lg-mt-2 lg-fs-md">{events.filter((e) => !e.seated && ['on_sale', 'draft'].includes(e.status)).map((e) => <label key={e.id} className="lg-block"><input type="checkbox" checked={f.eventIds.includes(e.id)} onChange={(x) => setF({ ...f, eventIds: x.target.checked ? [...f.eventIds, e.id] : f.eventIds.filter((i: string) => i !== e.id) })} /> {e.title}, {when(e.startsAt)}</label>)}</div>}
        <button className="lg-btn lg-mt-2" onClick={save}>Save</button>
      </div>}
      <table className="lg-table"><thead><tr>{['Name', 'Kind', 'Price', 'Covers', 'Sold'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((s) => <tr key={s.id}><td className="lg-td">{s.name}</td><td className="lg-td">{s.kind === 'bundle' ? 'Bundle' : 'Season pass'}</td><td className="lg-td">{fmtMoney(s.price)}</td><td className="lg-td">{s.kind === 'bundle' ? `${s.eventIds.length} events` : `${s.maxEvents} events${s.startsOn ? `, ${s.startsOn} to ${s.endsOn}` : ''}`}</td><td className="lg-td">{s.sold}</td></tr>)}
          {!rows.length && <tr><td colSpan={5} className="lg-empty">No seasons or bundles yet.</td></tr>}</tbody></table>
    </div>
  );
}

/* ---- Seat maps ---------------------------------------------------------------------- */
function SeatMaps({ canConfig, flash }: { canConfig: boolean; flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]); const [name, setName] = useState(''); const [spec, setSpec] = useState('Stalls,A,20,1 2\nStalls,B,20\nStalls,C,20'); const [err, setErr] = useState<string | null>(null);
  const load = () => api.tkSeatMaps().then(setRows).catch((x: any) => setErr(x.message));
  useEffect(() => { load(); }, []);
  async function save() {
    setErr(null);
    const parsed = spec.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((p) => p.length >= 3).map(([section, row, seats, accessible]) => ({ section, row, seats: Number(seats), accessible: (accessible || '').split(/\s+/).filter(Boolean).map(Number) }));
    try { const r = await api.tkSaveSeatMap({ name, rows: parsed }); flash(`${name}: ${r.seats} seats.`); setName(''); load(); } catch (x: any) { setErr(x.message); }
  }
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canConfig && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">New seat map</h3>
        <label className="lg-label">Name<input className="lg-input lg-ticketing-workspace__seat-maps-max-w-360" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="lg-label">One row a line: section, row, number of seats, then the accessible seat numbers<textarea className="lg-input lg-ticketing-workspace__seat-maps-textarea" value={spec} onChange={(e) => setSpec(e.target.value)} /></label>
        <button className="lg-btn" onClick={save}>Make the seat map</button>
      </div>}
      <table className="lg-table"><thead><tr>{['Seat map', 'Seats'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((m) => <tr key={m.id}><td className="lg-td">{m.name}</td><td className="lg-td">{m.seats}</td></tr>)}{!rows.length && <tr><td colSpan={2} className="lg-empty">No seat maps yet. Events without one are general admission.</td></tr>}</tbody></table>
    </div>
  );
}

/* ---- Settings: switch, policies, wallets, the external platform -------------------- */
/** `part`: 'module' is the ticketing screen's own settings (switched on, the
 *  revenue account, refund policies); 'integrations' is the two outside systems
 *  (Apple and Google Wallet, another ticketing platform), shown in
 *  Administration, Integrations (10 November). */
export function TicketingSettings({ canConfig, flash, part = 'module' }: { canConfig: boolean; flash: (m: string) => void; part?: 'module' | 'integrations' }) {
  const [s, setS] = useState<any | null>(null); const [pols, setPols] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const [apple, setApple] = useState(''); const [google, setGoogle] = useState(''); const [ext, setExt] = useState<any>({}); const [extKey, setExtKey] = useState(''); const [ext2, setExt2] = useState<any[]>([]); const [held, setHeld] = useState<any | null>(null);
  const [np, setNp] = useState<any>({ name: '', rules: '14:100, 2:50, 0:0', adminFee: '', allowCredit: true });
  const load = () => { api.tkSettings().then((r) => { setS(r); setExt({ ...r.external, fieldMap: JSON.stringify(r.external.fieldMap, null, 1) }); }).catch((x: any) => setErr(x.message)); api.tkPolicies().then(setPols); api.tkExternal().then(setExt2).catch(() => setExt2([])); api.tkCreditsHeld().then(setHeld).catch(() => setHeld(null)); };
  useEffect(() => { load(); }, []);
  const save = async (dto: any, msg: string) => { setErr(null); try { await api.tkSaveSettings(dto); flash(msg); load(); } catch (x: any) { setErr(x.message); } };
  if (!s) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {part === 'module' && <><div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">Ticketing</h3>
        <label className="lg-fs-md"><input type="checkbox" disabled={!canConfig} checked={s.enabled} onChange={(e) => save({ enabled: e.target.checked }, e.target.checked ? 'Ticketing is on.' : 'Ticketing is off.')} /> Switched on</label>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Revenue account<input className="lg-input lg-ticketing-workspace__settings-w-120" defaultValue={s.revenueAccountCode} onBlur={(e) => canConfig && save({ revenueAccountCode: e.target.value }, 'Saved.')} /></label>
          <label className="lg-label">Hold for (minutes)<input className="lg-input lg-ticketing-workspace__events-w-90" defaultValue={s.holdMinutes} onBlur={(e) => canConfig && save({ holdMinutes: Number(e.target.value) }, 'Saved.')} /></label>
          <label className="lg-label">Most tickets in one online order<input className="lg-input lg-ticketing-workspace__events-w-90" defaultValue={s.maxPerOrder} onBlur={(e) => canConfig && save({ maxPerOrder: Number(e.target.value) }, 'Saved.')} /></label>
        </div>
        {held && <div className="lg-fs-md lg-text-muted lg-mt-2">Credits customers hold: {fmtMoney(held.held)} across {held.credits} credit(s){held.expired ? `, ${fmtMoney(held.expired)} of it past its expiry` : ''}. Finance carries this as owed until each credit is used or expires.</div>}
      </div>
      <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">Refund policies</h3>
        <table className="lg-table"><thead><tr>{['Policy', 'Gives back', 'Fee', 'Credit instead'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{pols.map((p) => <tr key={p.id}><td className="lg-td">{p.name}{p.isDefault ? ' (default)' : ''}</td><td className="lg-td">{p.rules.map((r: any) => `${r.refundPct}% from ${r.daysBefore} days before`).join('; ')}</td><td className="lg-td">{fmtMoney(p.adminFee)}</td><td className="lg-td">{p.allowCredit ? `Yes, for ${p.creditMonths} months` : 'No'}</td></tr>)}</tbody></table>
        {canConfig && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Name<input className="lg-input" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} /></label>
          <label className="lg-label">Days before : percentage<input className="lg-input" value={np.rules} onChange={(e) => setNp({ ...np, rules: e.target.value })} /></label>
          <label className="lg-label">Admin fee<input className="lg-input lg-ticketing-workspace__events-w-90" value={np.adminFee} onChange={(e) => setNp({ ...np, adminFee: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={np.allowCredit} onChange={(e) => setNp({ ...np, allowCredit: e.target.checked })} /> A credit can be taken instead</label>
          <button className="lg-btn--ghost" onClick={() => api.tkSavePolicy({ name: np.name, adminFee: Number(np.adminFee || 0), allowCredit: np.allowCredit, rules: np.rules.split(',').map((x: string) => { const [d, p] = x.split(':'); return { daysBefore: Number(d), refundPct: Number(p) }; }) }).then(() => { flash('Policy saved.'); load(); }).catch((x: any) => setErr(x.message))}>Add the policy</button>
        </div>}
      </div>
      <IntegrationPointer integration="ticketing" name="Wallet passes and another ticketing platform" /></>}
      {part === 'integrations' && canConfig && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">Wallet passes</h3>
        <div className="lg-fs-md lg-text-muted lg-mb-2">Apple Wallet: {s.appleReady ? 'set up' : 'not set up'}. Google Wallet: {s.googleReady ? 'set up' : 'not set up'}. Both come from the council&rsquo;s own Apple developer and Google Wallet accounts; the certificate and the key are sealed and never shown again.</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Apple pass type id<input className="lg-input" defaultValue={s.applePassTypeId} onBlur={(e) => save({ applePassTypeId: e.target.value }, 'Saved.')} /></label>
          <label className="lg-label">Apple team id<input className="lg-input" defaultValue={s.appleTeamId} onBlur={(e) => save({ appleTeamId: e.target.value }, 'Saved.')} /></label>
          <label className="lg-label lg-flex-1" >Pass certificate and key (PEM)<textarea className="lg-input lg-fs-xs lg-ticketing-workspace__settings-textarea" value={apple} onChange={(e) => setApple(e.target.value)} /></label>
          <button className="lg-btn--ghost" onClick={() => save({ appleCertificate: apple }, 'Apple certificate loaded.').then(() => setApple(''))}>Load</button>
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Google issuer id<input className="lg-input" defaultValue={s.googleIssuerId} onBlur={(e) => save({ googleIssuerId: e.target.value }, 'Saved.')} /></label>
          <label className="lg-label lg-flex-1" >Service account key (JSON)<textarea className="lg-input lg-fs-xs lg-ticketing-workspace__settings-textarea" value={google} onChange={(e) => setGoogle(e.target.value)} /></label>
          <button className="lg-btn--ghost" onClick={() => save({ googleServiceAccount: google }, 'Google service account loaded.').then(() => setGoogle(''))}>Load</button>
        </div>
      </div>}
      {part === 'integrations' && <div className="lg-ticketing-workspace__events-card">
        <h3 className="lg-ticketing-workspace__events-h3">Another ticketing platform</h3>
        <div className="lg-fs-md lg-text-muted lg-mb-2">For events sold through another platform (Humanitix, TryBooking, TicketSearch or similar): its events and sales are pulled in and buyers matched to customer records by email. The field names come from the platform&rsquo;s API documentation.{s.external.lastSync ? ` Last synced ${new Date(s.external.lastSync).toLocaleString('en-AU')}.` : ''}</div>
        {canConfig && <><div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Platform<input className="lg-input" value={ext.platform || ''} onChange={(e) => setExt({ ...ext, platform: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >API address<input className="lg-input" value={ext.baseUrl || ''} onChange={(e) => setExt({ ...ext, baseUrl: e.target.value })} /></label>
          <label className="lg-label">Events path<input className="lg-input" value={ext.eventsPath || ''} onChange={(e) => setExt({ ...ext, eventsPath: e.target.value })} /></label>
          <label className="lg-label">Sales path<input className="lg-input" value={ext.salesPath || ''} onChange={(e) => setExt({ ...ext, salesPath: e.target.value })} /></label>
          <label className="lg-label">Key{ext.hasSecret ? ' (stored)' : ''}<PasswordInput type="password" autoComplete="new-password" className="lg-input" value={extKey} onChange={(e) => setExtKey(e.target.value)} /></label>
        </div>
          <label className="lg-label">Field names (JSON)<textarea className="lg-input lg-fs-xs lg-ticketing-workspace__settings-textarea-2" value={ext.fieldMap || ''} onChange={(e) => setExt({ ...ext, fieldMap: e.target.value })} /></label>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn--ghost" onClick={() => { let fm: any; try { fm = JSON.parse(ext.fieldMap || '{}'); } catch { setErr('The field names are not valid JSON.'); return; } save({ external: { platform: ext.platform, baseUrl: ext.baseUrl, eventsPath: ext.eventsPath, salesPath: ext.salesPath, authType: ext.authType, authHeader: ext.authHeader, fieldMap: fm, ...(extKey ? { secret: extKey } : {}) } }, 'Saved.').then(() => setExtKey('')); }}>Save</button>
            <button className="lg-btn" onClick={() => api.tkExternalSync().then((r: any) => { flash(`${r.platform}: ${r.events} events, ${r.sales} sales, ${r.matchedToCustomers} matched to customers.`); load(); }).catch((x: any) => setErr(x.message))}>Sync now</button>
          </div></>}
        {!!ext2.length && <table className="lg-table lg-mt-2" ><thead><tr>{['Platform', 'Event', 'When', 'Tickets', 'Takings', 'Customers'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{ext2.map((x) => <tr key={`${x.platform}${x.externalId}`}><td className="lg-td">{x.platform}</td><td className="lg-td">{x.title}</td><td className="lg-td">{when(x.startsAt)}</td><td className="lg-td">{x.tickets}</td><td className="lg-td">{fmtMoney(x.gross)}</td><td className="lg-td">{x.customers}</td></tr>)}</tbody></table>}
      </div>}
    </div>
  );
}
