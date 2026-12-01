import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
import './styles/screens/batch6.css';

/* =============================================================================
 * POOL VEHICLES (WP10.22): any member of staff books one from My Workspace;
 * the fleet officer sees every booking under Plant and Fleet.
 * ========================================================================== */
const pad = (n: number) => String(n).padStart(2, '0');
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-AU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS: Record<string, string> = { booked: 'Booked', out: 'Out', returned: 'Returned', cancelled: 'Cancelled' };

export function MyPoolVehicles() {
  const start = new Date(Date.now() + 3600000); start.setMinutes(0, 0, 0);
  const [from, setFrom] = useState(localInput(start));
  const [to, setTo] = useState(localInput(new Date(start.getTime() + 3 * 3600000)));
  const [avail, setAvail] = useState<any[] | null>(null);
  const [mine, setMine] = useState<any[]>([]);
  const [purpose, setPurpose] = useState('');
  const [destination, setDestination] = useState('');
  const [odo, setOdo] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const loadMine = () => api.mePoolBookings().then(setMine).catch((e: any) => setErr(e.message));
  useEffect(() => { loadMine(); }, []);
  const find = async () => {
    try { const r = await api.mePoolAvailable(new Date(from).toISOString(), new Date(to).toISOString()); setAvail(r.vehicles); setErr(null); } catch (e: any) { setErr(e.message); }
  };
  const book = async (v: any) => {
    if (!purpose.trim()) { setErr('Say what the vehicle is needed for.'); return; }
    try {
      const r = await api.mePoolBook({ plantId: v.id, startsAt: new Date(from).toISOString(), endsAt: new Date(to).toISOString(), purpose, destination });
      setFlash(`${r.bookingNumber}: ${v.plantNumber} ${v.name} is booked for you.`); setPurpose(''); setDestination(''); setErr(null); find(); loadMine();
    } catch (e: any) { setErr(e.message); }
  };
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { try { const r = await fn(); setFlash(msg(r)); setErr(null); loadMine(); } catch (e: any) { setErr(e.message); } };
  return (
    <div className="lg-pool-vehicles__my-pool-vehicles-col">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <section aria-labelledby="pv-find" className="lg-p-4 lg-mb-4 lg-pool-vehicles__my-pool-vehicles-section">
        <h2 id="pv-find" className="lg-fs-lg lg-text-brand lg-pool-vehicles__my-pool-vehicles-heading">Book a pool vehicle</h2>
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
          <label className="lg-label">From<input type="datetime-local" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="lg-label">Until<input type="datetime-local" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="lg-label lg-flex-1" >What it is for<input className="lg-input" value={purpose} onChange={(e) => setPurpose(e.target.value)} /></label>
          <label className="lg-label lg-flex-1" >Where to<input className="lg-input" value={destination} onChange={(e) => setDestination(e.target.value)} /></label>
          <button className="lg-btn--ghost" onClick={find}>Show the vehicles</button>
        </div>
        {avail && (
          <table className="lg-table lg-mt-3" ><thead><tr>{['Vehicle', 'Registration', 'Depot', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
            <tbody>{avail.map((v) => (
              <tr key={v.id}><td className="lg-td">{v.plantNumber} {v.name}</td><td className="lg-td">{v.registration || ''}</td><td className="lg-td">{v.depot || ''}</td>
                <td className="lg-td">{v.free ? <button className="lg-btn" onClick={() => book(v)}>Book</button> : <span className="lg-text-muted">Booked for some of that time</span>}</td></tr>
            ))}
              {!avail.length && <tr><td colSpan={4} className="lg-empty">No pool vehicles are set up. The fleet officer marks a vehicle as a pool vehicle under Plant and Fleet.</td></tr>}</tbody>
          </table>
        )}
      </section>
      <h2 className="lg-fs-lg lg-text-brand lg-pool-vehicles__my-pool-vehicles-heading">My bookings</h2>
      <table className="lg-table"><thead><tr>{['Reference', 'Vehicle', 'From', 'Until', 'For', 'Status', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{mine.map((b) => (
          <tr key={b.id}>
            <td className="lg-td">{b.bookingNumber}</td><td className="lg-td">{b.plantNumber} {b.vehicle}</td><td className="lg-td">{when(b.startsAt)}</td><td className="lg-td">{when(b.endsAt)}</td>
            <td className="lg-td">{b.purpose}{b.destination ? `, ${b.destination}` : ''}</td><td className="lg-td">{STATUS[b.status]}{b.kilometres != null ? `, ${b.kilometres} km` : ''}</td>
            <td className="lg-td">{(b.status === 'booked' || b.status === 'out') && <span className="lg-flex lg-gap-1 lg-items-center">
              <input className="lg-input lg-pool-vehicles__my-pool-vehicles-input" inputMode="numeric" aria-label={`Odometer for ${b.bookingNumber}`} placeholder="Odometer" value={odo[b.id] || ''} onChange={(e) => setOdo({ ...odo, [b.id]: e.target.value })} />
              {b.status === 'booked' && <button className="lg-btn--ghost" onClick={() => act(() => api.mePoolAction(b.id, 'collect', { odometer: Number(odo[b.id]) }), () => 'Collected.')}>Collected</button>}
              {b.status === 'out' && <button className="lg-btn--ghost" onClick={() => act(() => api.mePoolAction(b.id, 'return', { odometer: Number(odo[b.id]) }), (r) => `Returned${r.kilometres != null ? `, ${r.kilometres} km` : ''}.`)}>Returned</button>}
              {b.status === 'booked' && <button className="lg-btn--ghost" onClick={() => act(() => api.mePoolAction(b.id, 'cancel', {}), () => 'Cancelled.')}>Cancel</button>}
            </span>}</td>
          </tr>
        ))}
          {!mine.length && <tr><td colSpan={7} className="lg-empty">You have no pool vehicle bookings. Choose a time above to see what is free.</td></tr>}</tbody>
      </table>
    </div>
  );
}

export function FleetPoolBookings() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.poolFleetBookings().then(setRows).catch((e: any) => setErr(e.message)); }, []);
  return (
    <div className="lg-mt-6">
      <h2 className="lg-fs-lg lg-text-brand lg-pool-vehicles__my-pool-vehicles-heading">Pool vehicle bookings</h2>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table"><thead><tr>{['Reference', 'Vehicle', 'Booked by', 'From', 'Until', 'For', 'Status', 'Kilometres'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((b) => (
          <tr key={b.id}><td className="lg-td">{b.bookingNumber}</td><td className="lg-td">{b.plantNumber} {b.vehicle}</td><td className="lg-td">{b.bookedBy || ''}</td>
            <td className="lg-td">{when(b.startsAt)}</td><td className="lg-td">{when(b.endsAt)}</td><td className="lg-td">{b.purpose}{b.destination ? `, ${b.destination}` : ''}</td>
            <td className="lg-td">{STATUS[b.status]}</td><td className="lg-td">{b.kilometres ?? ''}</td></tr>
        ))}
          {!rows.length && <tr><td colSpan={8} className="lg-empty">No pool vehicles have been booked. Mark a vehicle as a pool vehicle on its record and staff can book it from My Workspace.</td></tr>}</tbody>
      </table>
    </div>
  );
}
