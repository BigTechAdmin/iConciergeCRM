import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * COUNCIL ENTERPRISE SERVICES, STAFF SCREENS (build 20b).
 *
 *   Lighterage              ship calls and the cargo landed or shipped on them,
 *                           charged by the freight tonne when the call is done
 *   Airport Movements       landings and departures, charged on departure
 *   Radio Advertising       bookings, script approval, and the day's schedule
 *   Enterprise Rates        (Setup and Maintenance) the rates for all three
 * ===========================================================================*/
const CALL: Record<string, [string, string]> = { scheduled: ['Scheduled', 'var(--lg-warning)'], working: ['Being worked', 'var(--lg-success)'], completed: ['Completed', 'var(--lg-grey-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'] };
const CONS: Record<string, string> = { booked: 'Booked', handled: 'Handled', short_shipped: 'Short shipped', cancelled: 'Cancelled' };
const AIR: Record<string, [string, string]> = { on_ground: ['On the ground', 'var(--lg-warning)'], departed: ['Departed', 'var(--lg-grey-550)'], charged: ['Charged', 'var(--lg-success)'] };
const RAD: Record<string, [string, string]> = { requested: ['Waiting for approval', 'var(--lg-warning)'], approved: ['Approved', 'var(--lg-success)'], declined: ['Declined', 'var(--lg-red-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'] };
const SLOTS: Array<[string, string]> = [['breakfast', 'Breakfast (6am to 9am)'], ['daytime', 'Daytime (9am to 3pm)'], ['drive', 'Drive (3pm to 6pm)']];
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function Lighterage({ canEdit }: { canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.esCalls().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  async function add() { setBusy(true); try { const r: any = await api.esSchedule(f); setFlash(`Ship call ${r.callNumber} scheduled.`); setAdding(false); setF({}); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'callNumber', label: 'Reference' }, { key: 'vessel', label: 'Vessel' }, { key: 'callDate', label: 'Worked on', render: (r) => fmtDate(r.callDate) }, { key: 'landingPlace', label: 'Landing place' },
    { key: 'consignments', label: 'Consignments', align: 'right' }, { key: 'freightTonnes', label: 'Freight tonnes', align: 'right' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(CALL[r.status] || [r.status])[0]} color={(CALL[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="es-calls" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Schedule a ship call' : undefined} onCreate={canEdit ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No ship calls yet.</div>} />
    {adding && <Drawer title="Schedule a ship call" width={560} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Schedule</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('v')}>Vessel<RequiredMark /></label><input {...form.require('v', 'Vessel', f.vessel || '')} className="lg-input" value={f.vessel || ''} onChange={(e) => setF((p) => ({ ...p, vessel: e.target.value }))} />
      <label className="lg-label" htmlFor={form.id('d')}>Day it is worked<RequiredMark /></label><DateInput {...form.require('d', 'Day', f.callDate || '')} type="date" className="lg-input" value={f.callDate || ''} onChange={(e) => setF((p) => ({ ...p, callDate: e.target.value }))} />
      <label className="lg-label" htmlFor={form.id('l')}>Landing place</label><input id={form.id('l')} className="lg-input" value={f.landingPlace || ''} onChange={(e) => setF((p) => ({ ...p, landingPlace: e.target.value }))} placeholder="For example Kingston or Cascade" />
    </Drawer>}
    {open && <CallDrawer id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function CallDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [c, setC] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({ direction: '' }); const [cust, setCust] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.esCall(id).then(setC).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: string) => { setBusy(true); try { await fn(); setFlash(msg); setAct(''); setF({ direction: '' }); setCust(null); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    add: () => run(() => api.esConsign(id, { ...f, customerId: cust?.customerId || null, consigneeName: f.consigneeName || cust?.customerName, dangerous: f.dangerous === 'yes' }), 'Consignment added.'),
    cancel: () => run(() => api.esCallStatus(id, { status: 'cancelled', note: f.note }), 'Ship call cancelled, with its bookings.'),
  };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && c?.status === 'scheduled' && <><button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel the call…</button><button className="lg-btn--ghost" onClick={() => run(() => api.esCallStatus(id, { status: 'working' }), 'The ship is being worked.')}>Being worked</button></>}
    {canEdit && ['scheduled', 'working'].includes(c?.status) && <><button className="lg-btn--ghost" onClick={() => setAct('add')}>Add a consignment</button><button className="lg-btn" onClick={() => run(() => api.esComplete(id), 'Completed. Each consignment handled is charged.')}>Complete and charge</button></>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{act === 'add' ? 'Add' : 'Cancel the call'}</button></>;
  return (<Drawer title={c ? `${c.vessel} · ${fmtDate(c.callDate)}` : 'Ship call'} width={900} onClose={onClose} footer={footer}>
    {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
    {c && !act && <><p>{(CALL[c.status] || [c.status])[0]}{c.statusNote ? `: ${c.statusNote}` : ''}{c.landingPlace ? `, at ${c.landingPlace}` : ''}</p>
      {c.consignments.length === 0 ? <p className="lg-text-muted">No cargo booked yet.</p> : <table className="lg-table lg-table--plain"><thead><tr><th>Consignment</th><th>Way</th><th>Consignee</th><th>Cargo</th><th>Tonnes</th><th>Cubic metres</th><th>Freight tonnes</th><th>Status</th><th>Charge</th><th></th></tr></thead>
        <tbody>{c.consignments.map((x: any) => <tr key={x.id}><td>{x.consignmentNumber}</td><td>{x.direction === 'inbound' ? 'In' : 'Out'}</td><td>{x.consigneeName}</td><td>{x.description}{x.dangerous ? ' (dangerous goods)' : ''}{x.bookedInApp ? ' (booked in the app)' : ''}</td><td>{x.tonnes}</td><td>{x.cubicMetres}</td><td>{x.freightTonnes}</td><td>{CONS[x.status] || x.status}</td><td>{x.charge == null ? '' : `${fmtMoney(x.charge)}${x.invoiceNumber ? ` (${x.invoiceNumber})` : ''}`}</td>
          <td>{canEdit && x.status === 'booked' && c.status !== 'completed' && <button type="button" className="lg-linklike" onClick={() => run(() => api.esConsignStatus(x.id, { status: 'short_shipped' }), 'Marked short shipped. It is not charged.')}>Short shipped</button>}</td></tr>)}</tbody></table>}</>}
    {act === 'add' && <><label className="lg-label" htmlFor={form.id('dir')}>Coming in or going out<RequiredMark /></label><select {...form.require('dir', 'Direction', f.direction)} className="lg-input" value={f.direction} onChange={(e) => set('direction', e.target.value)}><option value="">Choose…</option><option value="inbound">Landed (coming in)</option><option value="outbound">Shipped (going out)</option></select>
      <label className="lg-label">Consignee (customer record)</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('cn')}>Or the consignee’s name</label><input id={form.id('cn')} className="lg-input" value={f.consigneeName || ''} onChange={(e) => set('consigneeName', e.target.value)} /><span hidden {...form.require('who', 'The consignee', cust?.customerId || f.consigneeName || '')} />
      <label className="lg-label" htmlFor={form.id('d')}>Cargo<RequiredMark /></label><input {...form.require('d', 'Cargo', f.description || '')} className="lg-input" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('t')}>Tonnes<RequiredMark /></label><input {...form.require('t', 'Tonnes', f.tonnes || '')} type="number" min={0} step="0.001" className="lg-input" value={f.tonnes || ''} onChange={(e) => set('tonnes', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('m')}>Cubic metres<RequiredMark /></label><input {...form.require('m', 'Cubic metres', f.cubicMetres || '')} type="number" min={0} step="0.001" className="lg-input" value={f.cubicMetres || ''} onChange={(e) => set('cubicMetres', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('dg')}>Dangerous goods</label><select id={form.id('dg')} className="lg-input" value={f.dangerous || 'no'} onChange={(e) => set('dangerous', e.target.value)}><option value="no">No</option><option value="yes">Yes</option></select></div></div>
      <p className="lg-text-muted">It is charged on the greater of the tonnes and the cubic metres.</p></>}
    {act === 'cancel' && <><label className="lg-label" htmlFor={form.id('n')}>Why<RequiredMark /></label><textarea {...form.require('n', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
  </Drawer>);
}

export function AirportMovements({ canEdit }: { canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'' | 'land' | 'depart'>(''); const [sel, setSel] = useState<any>(null); const [f, setF] = useState<Record<string, string>>({}); const [cust, setCust] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.esMovements().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function save() {
    setBusy(true);
    try {
      if (mode === 'land') { const r: any = await api.esLand({ ...f, customerId: cust?.customerId || null, operatorName: f.operatorName || cust?.customerName }); setFlash(`${r.registration} landed (${r.movementNumber}).`); }
      else { const r: any = await api.esDepart(sel.id, { departedOn: f.departedOn || null }); setFlash(`${r.registration} departed. Landing ${fmtMoney(r.landingCharge)}${r.parkingCharge ? `, parking ${fmtMoney(r.parkingCharge)}` : ''}${r.invoiceNumber ? `, invoice ${r.invoiceNumber}` : ''}.`); }
      setMode(''); setF({}); setCust(null); load();
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  const cols: GridCol[] = [
    { key: 'movementNumber', label: 'Reference' }, { key: 'registration', label: 'Aircraft' }, { key: 'operatorName', label: 'Operator' }, { key: 'landedOn', label: 'Landed', render: (r) => fmtDate(r.landedOn) },
    { key: 'departedOn', label: 'Departed', render: (r) => fmtDate(r.departedOn) }, { key: 'mtowKg', label: 'MTOW (kg)', align: 'right' },
    { key: 'charges', label: 'Charges', align: 'right', render: (r) => (r.landingCharge == null ? '' : fmtMoney(r.landingCharge + (r.parkingCharge || 0))), value: (r) => (r.landingCharge || 0) + (r.parkingCharge || 0) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(AIR[r.status] || [r.status])[0]} color={(AIR[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="es-air" columns={cols} rows={rows} error={err} actions={canEdit ? [{ label: 'Record departure', onClick: (r) => { if (r.status === 'on_ground') { setSel(r); setF({}); setMode('depart'); } } }] : []}
      createLabel={canEdit ? 'Record a landing' : undefined} onCreate={canEdit ? () => { setF({}); setCust(null); setMode('land'); } : undefined} empty={<div className="lg-text-muted">No aircraft movements yet.</div>} />
    {mode && <Drawer title={mode === 'land' ? 'Record a landing' : `Departure of ${sel?.registration}`} width={600} onClose={() => setMode('')} footer={<><button className="lg-btn--ghost" onClick={() => setMode('')}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{mode === 'land' ? 'Record' : 'Record and charge'}</button></>}>
      {form.banner}
      {mode === 'land' ? <><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('r')}>Registration<RequiredMark /></label><input {...form.require('r', 'Registration', f.registration || '')} className="lg-input" value={f.registration || ''} onChange={(e) => set('registration', e.target.value)} placeholder="VH-ABC" /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('t')}>Aircraft type</label><input id={form.id('t')} className="lg-input" value={f.aircraftType || ''} onChange={(e) => set('aircraftType', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('w')}>MTOW (kg)<RequiredMark /></label><input {...form.require('w', 'MTOW', f.mtowKg || '')} type="number" min={1} className="lg-input" value={f.mtowKg || ''} onChange={(e) => set('mtowKg', e.target.value)} /></div></div>
        <label className="lg-label">Operator (customer record)</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" />
        <label className="lg-label lg-mt-2" htmlFor={form.id('o')}>Or the operator’s name</label><input id={form.id('o')} className="lg-input" value={f.operatorName || ''} onChange={(e) => set('operatorName', e.target.value)} /><span hidden {...form.require('op', 'The operator', cust?.customerId || f.operatorName || '')} />
        <label className="lg-label" htmlFor={form.id('d')}>Landed on</label><DateInput id={form.id('d')} type="date" className="lg-input" value={f.landedOn || ''} onChange={(e) => set('landedOn', e.target.value)} /></>
        : <><p>Landed {fmtDate(sel?.landedOn)}, {sel?.mtowKg} kg. The landing is charged on the weight, and parking for days beyond the council’s free period.</p>
          <label className="lg-label" htmlFor={form.id('dd')}>Departed on (today if left blank)</label><DateInput id={form.id('dd')} type="date" className="lg-input" value={f.departedOn || ''} onChange={(e) => set('departedOn', e.target.value)} /></>}
    </Drawer>}
  </>);
}

export function RadioAdvertising({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ slot: '', spotsPerDay: '2' }); const [cust, setCust] = useState<CustomerPick | null>(null); const [quote, setQuote] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [day, setDay] = useState(todayStr()); const [sched, setSched] = useState<any>(null); const [note, setNote] = useState(''); const [act, setAct] = useState('');
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => { api.esRadio().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); }); api.esRadioSchedule(day).then(setSched).catch(() => setSched(null)); };
  useEffect(() => { load(); }, [day]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  useEffect(() => { if (!adding || !f.slot || !f.startDate || !f.endDate) { setQuote(null); return; } api.esRadioQuote(f).then(setQuote).catch((e: any) => setQuote({ error: String(e?.message || e) })); }, [adding, f.slot, f.spotsPerDay, f.startDate, f.endDate]); // eslint-disable-line react-hooks/exhaustive-deps
  async function add() { setBusy(true); try { const r: any = await api.esRadioBook({ ...f, customerId: cust?.customerId || null }); setFlash(`Booking ${r.bookingNumber} taken, ${fmtMoney(r.charge)}. It is charged once the script is approved.`); setAdding(false); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  async function decide(decision: string) { setBusy(true); try { await api.esRadioDecide(open.id, { decision, note }); setFlash(decision === 'approve' ? 'Approved and charged.' : 'Declined. The advertiser is told why.'); setOpen(null); setAct(''); setNote(''); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'bookingNumber', label: 'Reference' }, { key: 'advertiser', label: 'Advertiser' }, { key: 'slotLabel', label: 'Slot' }, { key: 'startDate', label: 'From', render: (r) => fmtDate(r.startDate) }, { key: 'endDate', label: 'To', render: (r) => fmtDate(r.endDate) },
    { key: 'totalSpots', label: 'Spots', align: 'right' }, { key: 'charge', label: 'Charge', align: 'right', render: (r) => fmtMoney(r.charge) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(RAD[r.status] || [r.status])[0]} color={(RAD[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="es-radio" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => { setOpen(r); setAct(''); setNote(''); } }]} onRowClick={(r) => { setOpen(r); setAct(''); setNote(''); }}
      createLabel={canEdit ? 'Take a booking' : undefined} onCreate={canEdit ? () => { setF({ slot: '', spotsPerDay: '2' }); setCust(null); setAdding(true); } : undefined} empty={<div className="lg-text-muted">No radio bookings yet.</div>} />
    <h3 className="lg-mt-4">Spots to read</h3>
    <label className="lg-label" htmlFor="es-day">Day</label><DateInput id="es-day" type="date" className="lg-input" value={day} onChange={(e) => setDay(e.target.value)} />
    {sched && <table className="lg-table lg-table--plain lg-mt-2"><thead><tr><th>Slot</th><th>Advertiser</th><th>Spots</th><th>Script</th></tr></thead><tbody>{sched.slots.flatMap((s: any) => (s.spots.length ? s.spots : [null]).map((x: any, i: number) => <tr key={`${s.slot}-${i}`}><td>{i === 0 ? s.label : ''}</td><td>{x?.advertiser || <span className="lg-text-muted">None</span>}</td><td>{x?.spotsPerDay || ''}</td><td>{x?.script || ''}</td></tr>))}</tbody></table>}
    {adding && <Drawer title="Take a radio booking" width={680} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Take the booking</button></>}>
      {form.banner}
      <label className="lg-label">Advertiser<RequiredMark /></label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" /><span hidden {...form.require('c', 'Advertiser', cust?.customerId || '')} />
      <div className="lg-flex lg-gap-3"><div className="lg-flex-2"><label className="lg-label" htmlFor={form.id('s')}>Slot<RequiredMark /></label><select {...form.require('s', 'Slot', f.slot)} className="lg-input" value={f.slot} onChange={(e) => set('slot', e.target.value)}><option value="">Choose…</option>{SLOTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('n')}>Spots a day</label><input id={form.id('n')} type="number" min={1} max={12} className="lg-input" value={f.spotsPerDay} onChange={(e) => set('spotsPerDay', e.target.value)} /></div></div>
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('a')}>First day<RequiredMark /></label><DateInput {...form.require('a', 'First day', f.startDate || '')} type="date" className="lg-input" value={f.startDate || ''} onChange={(e) => set('startDate', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('b')}>Last day<RequiredMark /></label><DateInput {...form.require('b', 'Last day', f.endDate || '')} type="date" className="lg-input" value={f.endDate || ''} onChange={(e) => set('endDate', e.target.value)} /></div></div>
      {quote && (quote.error ? <div className="lg-err lg-mt-2" role="alert">{quote.error}</div> : <p className="lg-mt-2"><strong>{quote.totalSpots} spots at {fmtMoney(quote.rate)} = {fmtMoney(quote.charge)}</strong> (plus GST)</p>)}
      <label className="lg-label" htmlFor={form.id('sc')}>Script, as it is to be read<RequiredMark /></label><textarea {...form.require('sc', 'Script', f.script || '')} className="lg-input" rows={5} value={f.script || ''} onChange={(e) => set('script', e.target.value)} />
    </Drawer>}
    {open && <Drawer title={`Booking ${open.bookingNumber} · ${open.advertiser}`} width={640} onClose={() => setOpen(null)}
      footer={!act ? <><button className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button>{canRegister && open.status === 'requested' && <><button className="lg-btn--ghost" onClick={() => setAct('decline')}>Decline…</button><button className="lg-btn" onClick={() => decide('approve')}>Approve and charge</button></>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(() => decide('decline'), { busy })} className="lg-btn">Decline</button></>}>
      {form.banner}
      {!act ? <><table className="lg-table lg-table--plain lg-mb-3"><tbody><tr><th>Status</th><td>{(RAD[open.status] || [open.status])[0]}{open.statusNote ? `: ${open.statusNote}` : ''}{open.bookedInApp ? ' (booked in the resident app)' : ''}</td></tr><tr><th>Slot</th><td>{open.slotLabel}, {open.spotsPerDay} a day</td></tr>
        <tr><th>Dates</th><td>{fmtDate(open.startDate)} to {fmtDate(open.endDate)}</td></tr><tr><th>Charge</th><td>{open.totalSpots} spots, {fmtMoney(open.charge)}{open.invoiceNumber ? ` (invoice ${open.invoiceNumber})` : ''}</td></tr></tbody></table>
        <h3>Script</h3><p>{open.script}</p></> : <><label className="lg-label" htmlFor={form.id('dn')}>Why<RequiredMark /></label><textarea {...form.require('dn', 'Why', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
    </Drawer>}
  </>);
}

export function EnterpriseRates({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.esRates().then(setRows).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, msg: string, k: string) => { try { await fn(); setFlash(msg); setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">Rates for cargo handling, the airport and radio advertising, before GST. Each is the council’s to set and confirm.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Rate or rule</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} step="0.01" className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> : (r.amount == null ? 'Not set' : r.amount)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.esSaveRate(r.code, { amount: draft[r.code] }), `${r.label} saved. Confirm it before it is used.`, r.code)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.esConfirmRate(r.code), `${r.label} confirmed.`, r.code)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </>);
}
