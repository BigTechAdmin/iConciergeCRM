import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { KpiTiles, type KpiTile } from './DashKit';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * THE MOTOR VEHICLE REGISTRY, STAFF SCREENS (build 18a).
 *
 *   Vehicle Registry      every vehicle, its plate, operator and registration;
 *                         open one to inspect, register, transfer or cancel
 *   Registrations Due     current registrations ending in the next 30 days
 *   Number Plates         (Setup and Maintenance) the council's plate stock
 *   Vehicle Fees          (Setup and Maintenance) fees by type and term, the
 *                         transfer and plate fees, and the inspection and
 *                         refund rules, each confirmed before it is used
 * ===========================================================================*/
const TYPES: Array<[string, string]> = [['car', 'Car'], ['motorcycle', 'Motorcycle'], ['light_truck', 'Light truck'], ['heavy_vehicle', 'Heavy vehicle'], ['trailer', 'Trailer'], ['bus', 'Bus'], ['other', 'Other vehicle']];
const VSTATUS: Record<string, [string, string]> = {
  registered: ['Registered', 'var(--lg-success)'], unregistered: ['Unregistered', 'var(--lg-warning)'], suspended: ['Suspended', 'var(--lg-red-550)'],
  cancelled: ['Cancelled', 'var(--lg-grey-550)'], written_off: ['Written off', 'var(--lg-grey-550)'],
};

export function VehicleDashboard({ onGo }: { onGo: (t: string) => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.mvDashboard().then(setD).catch((e: any) => setErr(String(e?.message || e))); }, []);
  if (!d) return <div className="lg-text-muted">{err || 'Loading…'}</div>;
  const tiles: KpiTile[] = [
    { label: 'Registered vehicles', value: d.registered, onClick: () => onGo('vehicles'), severity: 'good' },
    { label: 'Due in 30 days', value: d.dueIn30, onClick: () => onGo('mvdue'), severity: d.dueIn30 > 0 ? 'warn' : undefined },
    { label: 'Unregistered', value: d.unregistered, onClick: () => onGo('vehicles') },
    { label: 'Plates in stock', value: d.platesInStock, onClick: () => onGo('plates') },
    { label: 'Fees and rules not confirmed', value: d.unconfirmedFees, onClick: () => onGo('mvfees'), severity: d.unconfirmedFees > 0 ? 'crit' : 'good' },
  ];
  return <KpiTiles items={tiles} />;
}

export function VehicleRegistry({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null); const [create, setCreate] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.mvVehicles().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'plate', label: 'Plate', render: (r) => r.plate || <span className="lg-text-muted">No plate</span>, value: (r) => r.plate || '' },
    { key: 'typeLabel', label: 'Type' }, { key: 'make', label: 'Make' }, { key: 'model', label: 'Model' }, { key: 'yearBuilt', label: 'Year' }, { key: 'vin', label: 'VIN' },
    { key: 'operator', label: 'Registered operator' },
    { key: 'registeredTo', label: 'Registered until', render: (r) => fmtDate(r.registeredTo) },
    { key: 'lastInspection', label: 'Last inspection', render: (r) => (r.lastInspection === 'pass' ? 'Passed' : r.lastInspection === 'fail' ? 'Failed' : 'None') },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(VSTATUS[r.status] || [r.status])[0]} color={(VSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="mv-vehicles" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Add a vehicle' : undefined} onCreate={canEdit ? () => setCreate(true) : undefined}
      empty={<div className="lg-text-muted">No vehicles on the registry yet.</div>} />
    {create && <VehicleForm onClose={() => setCreate(false)} onSaved={(m, id) => { setCreate(false); setFlash(m); load(); setOpen(id); }} />}
    {open && <VehicleDrawer id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function VehicleForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string, id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<Record<string, string>>({ vehicleType: '' }); const [owner, setOwner] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); try { const r: any = await api.mvCreateVehicle({ ...f, ownerCustomerId: owner?.customerId || null, ownerName: f.ownerName || owner?.customerName || null }); onSaved(`Vehicle ${f.vin} added. Record its inspection, then register it.`, r.id); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Add a vehicle" width={720} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Adding…' : 'Add the vehicle'}</button></>}>
      {form.banner}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label" htmlFor={form.id('vin')}>VIN or chassis number<RequiredMark /></label><input {...form.require('vin', 'VIN', f.vin || '')} className="lg-input" value={f.vin || ''} onChange={(e) => set('vin', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('type')}>Type<RequiredMark /></label><select {...form.require('type', 'Type', f.vehicleType)} className="lg-input" value={f.vehicleType} onChange={(e) => set('vehicleType', e.target.value)}><option value="">Choose…</option>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('make')}>Make<RequiredMark /></label><input {...form.require('make', 'Make', f.make || '')} className="lg-input" value={f.make || ''} onChange={(e) => set('make', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('model')}>Model</label><input id={form.id('model')} className="lg-input" value={f.model || ''} onChange={(e) => set('model', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('year')}>Year built</label><input id={form.id('year')} type="number" className="lg-input" value={f.yearBuilt || ''} onChange={(e) => set('yearBuilt', e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('colour')}>Colour</label><input id={form.id('colour')} className="lg-input" value={f.colour || ''} onChange={(e) => set('colour', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('body')}>Body type</label><input id={form.id('body')} className="lg-input" value={f.bodyType || ''} onChange={(e) => set('bodyType', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('gvm')}>Gross vehicle mass (kg)</label><input id={form.id('gvm')} type="number" className="lg-input" value={f.gvmKg || ''} onChange={(e) => set('gvmKg', e.target.value)} /></div>
      </div>
      <label className="lg-label lg-mt-3">Registered operator (customer record)</label><CustomerTypeahead value={owner} onChange={setOwner} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('oname')}>Or the operator’s name</label><input id={form.id('oname')} className="lg-input" value={f.ownerName || ''} onChange={(e) => set('ownerName', e.target.value)} placeholder={owner?.customerName || ''} />
      <span hidden {...form.require('owner', 'The registered operator', owner?.customerId || f.ownerName || '')} />
    </Drawer>
  );
}

function VehicleDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [v, setV] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<'' | 'inspect' | 'register' | 'transfer' | 'cancel'>(''); const [f, setF] = useState<Record<string, string>>({}); const [to, setTo] = useState<CustomerPick | null>(null);
  const [quote, setQuote] = useState<any>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.mvVehicle(id).then(setV).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (act === 'register') api.mvQuote(id, Number(f.term || 12)).then(setQuote).catch((e: any) => { setQuote(null); form.fail(String(e?.message || e)); }); }, [act, f.term]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, val: string) => setF((p) => ({ ...p, [k]: val }));
  const cur = v?.registrations?.find((r: any) => r.status === 'current');
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setBusy(true); try { const r = await fn(); setFlash(msg(r)); setAct(''); setF({}); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const actions: Record<string, () => Promise<void>> = {
    inspect: () => run(() => api.mvInspect(id, { inspectedOn: f.inspectedOn, inspector: f.inspector, result: f.result, defects: f.defects, odometerKm: f.odometerKm, certificateNumber: f.certificateNumber }), () => `Inspection recorded (${f.result === 'pass' ? 'passed' : 'failed'}).`),
    register: () => run(() => api.mvRegister(id, { termMonths: Number(f.term || 12), plate: f.plate }), () => 'Registered. The fee is on the operator’s account.'),
    transfer: () => run(() => api.mvTransfer(id, { toCustomerId: to?.customerId || null, toName: f.toName || to?.customerName, transferDate: f.transferDate, how: f.how || 'transfer' }), () => 'Transferred to the new registered operator.'),
    cancel: () => run(() => api.mvCancel(cur.id, { cancelledOn: f.cancelledOn, reason: f.reason, returnPlate: f.returnPlate === 'yes', writtenOff: f.writtenOff === 'yes' }), (r) => `Registration cancelled.${r.refund > 0 ? ` A refund of ${fmtMoney(r.refund)} (${r.refundMonths} unused months) is due to the operator.` : ' No refund is due.'}`),
  };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && v && <button className="lg-btn--ghost" onClick={() => setAct('inspect')}>Record an inspection</button>}
    {canEdit && v && !['cancelled', 'written_off'].includes(v.status) && <button className="lg-btn--ghost" onClick={() => setAct('transfer')}>Transfer</button>}
    {canEdit && cur && <button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel registration</button>}
    {canEdit && v && !['cancelled', 'written_off'].includes(v.status) && <button className="lg-btn" onClick={() => setAct('register')}>{cur ? 'Renew' : 'Register'}</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(actions[act], { busy })} className="lg-btn">{busy ? 'Saving…' : { inspect: 'Record it', register: 'Register', transfer: 'Transfer', cancel: 'Cancel the registration' }[act]}</button></>;
  return (
    <Drawer title={v ? `${v.plate || 'No plate'} · ${v.make} ${v.model || ''}` : 'Vehicle'} width={820} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {v && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>VIN</th><td>{v.vin}</td></tr><tr><th>Type</th><td>{v.typeLabel}{v.yearBuilt ? `, built ${v.yearBuilt}` : ''}{v.colour ? `, ${v.colour}` : ''}{v.bodyType ? `, ${v.bodyType}` : ''}{v.gvmKg ? `, GVM ${v.gvmKg} kg` : ''}</td></tr>
          <tr><th>Status</th><td>{(VSTATUS[v.status] || [v.status])[0]}{cur ? `, until ${fmtDate(cur.periodTo)}` : ''}</td></tr>
        </tbody></table>
        <h3>Registered operators</h3>
        <table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Name</th><th>From</th><th>To</th><th>How</th></tr></thead><tbody>{v.owners.map((o: any) => <tr key={o.id} className={o.current ? '' : 'lg-text-muted'}><td>{o.name}</td><td>{fmtDate(o.fromDate)}</td><td>{o.toDate ? fmtDate(o.toDate) : 'Current'}</td><td>{o.how.replace('_', ' ')}</td></tr>)}</tbody></table>
        <h3>Registrations</h3>
        {v.registrations.length === 0 ? <p className="lg-text-muted">Never registered.</p> : <table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>From</th><th>To</th><th>Fee</th><th>Status</th><th>Relied on inspection</th></tr></thead><tbody>{v.registrations.map((r: any) => <tr key={r.id}><td>{fmtDate(r.periodFrom)}</td><td>{fmtDate(r.periodTo)}</td><td>{fmtMoney(r.feeAmount)}{r.invoiceNumber ? ` (${r.invoiceNumber})` : ''}</td><td>{r.status}{r.status === 'cancelled' ? `, ${fmtDate(r.cancelledOn)}${r.refundAmount ? `, refund ${fmtMoney(r.refundAmount)}` : ''}` : ''}{r.renewedInApp ? ' (renewed in the app)' : ''}</td><td>{fmtDate(r.inspectedOn)}</td></tr>)}</tbody></table>}
        <h3>Inspections</h3>
        {v.inspections.length === 0 ? <p className="lg-text-muted">None recorded.</p> : <table className="lg-table lg-table--plain"><thead><tr><th>Date</th><th>Result</th><th>Inspector</th><th>Defects</th></tr></thead><tbody>{v.inspections.map((i: any) => <tr key={i.id}><td>{fmtDate(i.inspectedOn)}</td><td>{i.result === 'pass' ? 'Passed' : 'Failed'}</td><td>{i.inspector}</td><td>{i.defects || ''}</td></tr>)}</tbody></table>}
      </>)}
      {act === 'inspect' && (<>
        <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('on')}>Inspected on<RequiredMark /></label><DateInput {...form.require('on', 'Inspected on', f.inspectedOn || '')} type="date" className="lg-input" value={f.inspectedOn || ''} onChange={(e) => set('inspectedOn', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('res')}>Result<RequiredMark /></label><select {...form.require('res', 'Result', f.result || '')} className="lg-input" value={f.result || ''} onChange={(e) => set('result', e.target.value)}><option value="">Choose…</option><option value="pass">Passed</option><option value="fail">Failed</option></select></div></div>
        <label className="lg-label" htmlFor={form.id('insp')}>Inspector or station<RequiredMark /></label><input {...form.require('insp', 'Inspector', f.inspector || '')} className="lg-input" value={f.inspector || ''} onChange={(e) => set('inspector', e.target.value)} />
        {f.result === 'fail' ? (<><label className="lg-label" htmlFor={form.id('def')}>What has to be fixed<RequiredMark /></label><textarea {...form.require('def', 'What has to be fixed', f.defects || '')} className="lg-input" value={f.defects || ''} onChange={(e) => set('defects', e.target.value)} /></>)
          : (<><label className="lg-label" htmlFor={form.id('def')}>Notes</label><textarea id={form.id('def')} className="lg-input" value={f.defects || ''} onChange={(e) => set('defects', e.target.value)} /></>)}
        <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('odo')}>Odometer (km)</label><input id={form.id('odo')} type="number" className="lg-input" value={f.odometerKm || ''} onChange={(e) => set('odometerKm', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('cert')}>Certificate number</label><input id={form.id('cert')} className="lg-input" value={f.certificateNumber || ''} onChange={(e) => set('certificateNumber', e.target.value)} /></div></div>
      </>)}
      {act === 'register' && (<>
        <label className="lg-label" htmlFor={form.id('term')}>Term</label><select id={form.id('term')} className="lg-input" value={f.term || '12'} onChange={(e) => set('term', e.target.value)}><option value="12">12 months</option><option value="6">6 months</option><option value="3">3 months</option></select>
        {quote && <div className={quote.inspectionOk ? 'lg-banner lg-mt-2' : 'lg-err lg-mt-2'} role="status">{quote.from && `From ${fmtDate(quote.from)} to ${fmtDate(quote.to)}, ${fmtMoney(quote.fee)}. `}{quote.inspectionOk ? `Relies on the inspection passed ${fmtDate(quote.inspectionOn)}.` : quote.inspectionOn ? `The last passed inspection (${fmtDate(quote.inspectionOn)}) is more than ${quote.inspectionDays} days old: record a new inspection first.` : 'There is no passed inspection: record one first.'}</div>}
        {quote?.needsPlate && (<><label className="lg-label lg-mt-2" htmlFor={form.id('plate')}>Number plate from stock<RequiredMark /></label><input {...form.require('plate', 'Number plate', f.plate || '')} className="lg-input" value={f.plate || ''} onChange={(e) => set('plate', e.target.value)} placeholder="For example NI 123" /></>)}
      </>)}
      {act === 'transfer' && (<>
        <label className="lg-label">New registered operator (customer record)</label><CustomerTypeahead value={to} onChange={setTo} placeholder="Search customers…" />
        <label className="lg-label lg-mt-2" htmlFor={form.id('tn')}>Or their name</label><input id={form.id('tn')} className="lg-input" value={f.toName || ''} onChange={(e) => set('toName', e.target.value)} placeholder={to?.customerName || ''} />
        <span hidden {...form.require('to', 'The new registered operator', to?.customerId || f.toName || '')} />
        <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('td')}>From</label><DateInput id={form.id('td')} type="date" className="lg-input" value={f.transferDate || ''} onChange={(e) => set('transferDate', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('how')}>How</label><select id={form.id('how')} className="lg-input" value={f.how || 'transfer'} onChange={(e) => set('how', e.target.value)}><option value="transfer">Sale or gift</option><option value="deceased_estate">Deceased estate</option><option value="court_order">Court order</option></select></div></div>
      </>)}
      {act === 'cancel' && (<>
        <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('co')}>Cancelled from</label><DateInput id={form.id('co')} type="date" className="lg-input" value={f.cancelledOn || ''} onChange={(e) => set('cancelledOn', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('rp')}>Plates handed back</label><select id={form.id('rp')} className="lg-input" value={f.returnPlate || 'no'} onChange={(e) => set('returnPlate', e.target.value)}><option value="no">No</option><option value="yes">Yes</option></select></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('wo')}>Written off</label><select id={form.id('wo')} className="lg-input" value={f.writtenOff || 'no'} onChange={(e) => set('writtenOff', e.target.value)}><option value="no">No</option><option value="yes">Yes</option></select></div></div>
        <label className="lg-label" htmlFor={form.id('why')}>Why<RequiredMark /></label><textarea {...form.require('why', 'Why', f.reason || '')} className="lg-input" value={f.reason || ''} onChange={(e) => set('reason', e.target.value)} />
      </>)}
    </Drawer>
  );
}

export function RegistrationsDue() {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.mvDue(30).then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e))); }, []);
  const cols: GridCol[] = [{ key: 'plate', label: 'Plate' }, { key: 'typeLabel', label: 'Type' }, { key: 'make', label: 'Make' }, { key: 'model', label: 'Model' }, { key: 'operator', label: 'Registered operator' }, { key: 'periodTo', label: 'Registered until', render: (r) => fmtDate(r.periodTo) }];
  return (<><p className="lg-fs-md lg-mt-0">Registrations ending in the next 30 days that have not been renewed, the soonest first. Residents can renew in the app once the vehicle has a current passed inspection.</p>
    <DataGrid gridId="mv-due" columns={cols} rows={rows} error={err} empty={<div className="lg-text-muted">Nothing is due in the next 30 days.</div>} /></>);
}

export function NumberPlates({ canConfig }: { canConfig: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [adding, setAdding] = useState(false);
  const [f, setF] = useState<Record<string, string>>({ kind: 'standard' }); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.mvPlates().then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  async function add() { setBusy(true); try { const r: any = await api.mvAddPlates(f); setFlash(`${r.added} plate${r.added === 1 ? '' : 's'} added to stock${r.alreadyHeld ? `, ${r.alreadyHeld} already held` : ''}.`); setAdding(false); setF({ kind: 'standard' }); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [{ key: 'plate', label: 'Plate' }, { key: 'kind', label: 'Kind' }, { key: 'status', label: 'Status', render: (r) => String(r.status).replace('_', ' ') }, { key: 'vin', label: 'On vehicle (VIN)' }, { key: 'issuedAt', label: 'Issued', render: (r) => fmtDate(r.issuedAt) }];
  return (<>
    {flashRegion}
    <DataGrid gridId="mv-plates" columns={cols} rows={rows} error={err} createLabel={canConfig ? 'Add plates to stock' : undefined} onCreate={canConfig ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No plates in stock. Add the council’s plates before registering a vehicle that has none.</div>} />
    {adding && <Drawer title="Add plates to stock" onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Add</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('kind')}>Kind</label><select id={form.id('kind')} className="lg-input" value={f.kind} onChange={(e) => setF((p) => ({ ...p, kind: e.target.value }))}><option value="standard">Standard</option><option value="personalised">Personalised</option><option value="trade">Trade</option><option value="special">Special</option></select>
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('from')}>A run from</label><input id={form.id('from')} className="lg-input" value={f.from || ''} onChange={(e) => setF((p) => ({ ...p, from: e.target.value }))} placeholder="NI 100" /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('to')}>to</label><input id={form.id('to')} className="lg-input" value={f.to || ''} onChange={(e) => setF((p) => ({ ...p, to: e.target.value }))} placeholder="NI 199" /></div></div>
      <label className="lg-label" htmlFor={form.id('list')}>Or list them, one per line</label><textarea id={form.id('list')} className="lg-input" value={f.plates || ''} onChange={(e) => setF((p) => ({ ...p, plates: e.target.value }))} />
      <span hidden {...form.require('any', 'The plates', (f.from && f.to) || f.plates ? 'y' : '')} />
    </Drawer>}
  </>);
}

export function VehicleFees({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.mvFees().then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const save = async (r: any) => { try { await api.mvSaveFee(r.code, { amount: draft[r.code] }); setFlash(`${r.label} saved. Confirm it before it is used.`); setDraft((d) => { const n = { ...d }; delete n[r.code]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const confirmRow = async (r: any) => { try { await api.mvConfirmFee(r.code); setFlash(`${r.label} confirmed.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const unit = (code: string) => (code === 'inspection_days' ? 'days' : code === 'refund' ? '1 or 0' : '$');
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">The registration fee for each type of vehicle and term, the transfer and plate fees, how many days a passed inspection can be relied on, and whether unused full months are refunded on cancellation. Each is the council’s to set and confirm; changing one clears its confirmation.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Fee or rule</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <span className="lg-flex lg-gap-1 lg-items-center"><input type="number" min={0} step={unit(r.code) === '$' ? '0.01' : '1'} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> {unit(r.code)}</span> : (r.amount == null ? 'Not set' : `${r.amount} ${unit(r.code)}`)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => save(r)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => confirmRow(r)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </>);
}
