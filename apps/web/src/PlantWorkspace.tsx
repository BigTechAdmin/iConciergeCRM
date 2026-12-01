import { FleetPoolBookings } from './PoolVehicles';
import { PlantBasisPanel } from './Build46';
import { FleetDriversKeys } from './Bookings43';
import { Drawer } from './Drawer';
import { FleetReportsPanel } from './AssetReports';
import { PlantCompliancePanel } from './PlantRecords';
import { useEffect, useId, useState } from 'react';
import { Explainer } from './ScreenTabs';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * PLANT AND FLEET — the staff screens.
 *
 * The module is built around one idea the screens have to carry through: THE
 * COST OF A MACHINE IS THE GENERAL LEDGER. Every plant item has a maintenance
 * job of its own, a repair or a tank of fuel is an expense coded to that job,
 * and the charge-out takes that cost back out again as the machine is booked to
 * work. So "what has this grader cost us" is a job costing answer and "what have
 * we recovered for it" is this module's, and the two are shown side by side
 * rather than reconciled by hand.
 *
 * FOUR THINGS ARE DELIBERATE AND WORTH SAYING ONCE.
 *
 * 1. NOTHING IS RECOVERED AT A GUESSED RATE. A machine with no rate effective on
 *    the day it was used is NAMED and left unposted, both on the timesheet
 *    recovery and on the dashboard, because a plausible wrong charge on a works
 *    job is worse than a refusal somebody can act on.
 *
 * 2. THE SERVICE FORECAST HAS THREE ANSWERS, not two: due, not due, and CANNOT
 *    BE TOLD. A regime with no last service recorded is not a machine that is
 *    fine, and showing it as not due would be the product asserting something
 *    nobody said.
 *
 * 3. HIRED PLANT IS HERE AND IS NOT AN ASSET. It gets a plant number, a
 *    charge-out rate and a service regime, and the asset link is refused on it
 *    by a database constraint rather than by a convention.
 *
 * 4. THE FUEL TAX CREDIT NAMES WHAT IT COULD NOT VALUE. Litres with no
 *    eligibility code, and eligible litres with no published rate on the day,
 *    are listed rather than quietly left out: this number goes onto a business
 *    activity statement.
 * ===========================================================================*/

export const PLANT_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'register', label: 'Register' },
  { key: 'service', label: 'Services Due' },
  { key: 'timesheets', label: 'Timesheet Costing' },
  { key: 'chargeouts', label: 'Charge-outs' },
  { key: 'fuel', label: 'Fuel' },
  { key: 'ftc', label: 'Fuel Tax Credits' },
  { key: 'performance', label: 'Fleet Performance' },
  { key: 'reports', label: 'Fleet Reports' },
  { key: 'compliance', label: 'Registration, Inspections & Insurance' },
  /* Build 43: who may drive, keys and Outlook for pool vehicles. */
  { key: 'fleetdrivers', label: 'Pool Vehicle Drivers & Keys' },
  { key: 'disposal', label: 'Disposals' },
  { key: 'config', label: 'Groups & Eligibility Codes' },
  { key: 'settings', label: 'Plant and Fleet Settings' },
];


const STATUS: Record<string, { c: string; l: string }> = {
  commissioning: { c: 'var(--lg-warning)', l: 'Being commissioned' },
  active: { c: 'var(--lg-success)', l: 'In service' },
  workshop: { c: 'var(--lg-warning)', l: 'In the workshop' },
  decommissioned: { c: 'var(--lg-red-550)', l: 'Decommissioned' },
  disposed: { c: MUT, l: 'Disposed of' },
};
const USAGE_STATE: Record<string, { c: string; l: string }> = {
  recorded: { c: 'var(--lg-warning)', l: 'Not posted' }, posted: { c: 'var(--lg-success)', l: 'Posted' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
const FTC_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, lodged: { c: 'var(--lg-success)', l: 'Lodged' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
const TOOL_STATE: Record<string, { c: string; l: string }> = {
  present: { c: 'var(--lg-success)', l: 'Present' }, missing: { c: 'var(--lg-red-550)', l: 'Missing' },
  damaged: { c: 'var(--lg-warning)', l: 'Damaged' }, retired: { c: MUT, l: 'Retired' },
};
const DISPOSAL_METHODS: Array<[string, string]> = [
  ['auction', 'Auction'], ['tender', 'Tender'], ['trade_in', 'Trade in'], ['private_sale', 'Private sale'],
  ['scrap', 'Scrapped'], ['transfer', 'Transferred'], ['written_off', 'Written off'],
];
const FUEL_SOURCES: Array<[string, string]> = [
  ['bowser', 'Council bowser'], ['card', 'Fuel card'], ['supplier', 'Supplier delivery'],
  ['stores', 'From stores'], ['transfer', 'Transferred from another machine'],
];
const unit = (basis: string) => (basis === 'kilometres' ? 'km' : 'hours');
function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}
const n1 = (v: any) => (v == null ? '' : Number(v).toLocaleString('en-AU', { maximumFractionDigits: 1 }));

export function PlantWorkspace({ tab = 'dashboard', canEdit = true, canRates = true, canRecover = true, onNavTab }:
{ tab?: string; canEdit?: boolean; canRates?: boolean; canRecover?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const label = PLANT_TABS.find((x) => x.key === t)?.label || 'Plant and Fleet';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Plant and Fleet', label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={go} />}
        {t === 'register' && <Register canEdit={canEdit} canRates={canRates} canRecover={canRecover} />}
        {t === 'service' && <ServiceDue canEdit={canEdit} />}
        {t === 'timesheets' && <Timesheets canEdit={canEdit} canRecover={canRecover} />}
        {t === 'chargeouts' && <ChargeOuts canEdit={canEdit} canRecover={canRecover} />}
        {t === 'fuel' && <Fuel canEdit={canEdit} />}
        {t === 'ftc' && <FuelTaxCredits canRecover={canRecover} />}
        {t === 'performance' && <><Performance /><FleetPoolBookings /></>}
        {t === 'reports' && <FleetReportsPanel />}
        {t === 'compliance' && <PlantCompliancePanel canEdit={canEdit} />}
        {t === 'fleetdrivers' && <FleetDriversKeys canConfig={canRates} />}
        {t === 'disposal' && <Disposals canRates={canRates} />}
        {t === 'config' && <Config canRates={canRates} />}
        {t === 'settings' && <Settings canRates={canRates} />}
      </div>
    </div>
  );
}

/* ---- Dashboard ----------------------------------------------------------- */
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.plantDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Plant and Fleet" blurb="The council's own machines and the ones it hires: what each costs to run, what it is charged out at, when it is next due for a service, what fuel went into it, and what the council can claim back on that fuel.">
      {err && <div className="lg-err" role="alert">The plant summary could not be loaded, so no figures are shown. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          {/* THE THING THAT SILENTLY SHORTENS EVERY WORKS COST, FIRST. */}
          {d.withoutRate > 0 && (
            <div className="lg-err lg-plant-workspace__dashboard-band" role="alert">
              <strong>{d.withoutRate} machine{d.withoutRate === 1 ? '' : 's'} in service with no charge-out rate effective today.</strong>{' '}
              The recovery will not invent a rate: those lines are left unposted and the machine is named, so the works costs
              on every job they worked on are short by the whole charge-out.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('register')}>Open the register</button>
            </div>
          )}
          {d.serviceUnknown > 0 && (
            <div className="lg-err lg-plant-workspace__dashboard-band" role="alert">
              {d.serviceUnknown} service regime{d.serviceUnknown === 1 ? '' : 's'} cannot be forecast because no last service
              has been recorded against {d.serviceUnknown === 1 ? 'it' : 'them'}. That is not a machine that is fine.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('service')}>Open the service list</button>
            </div>
          )}
          <KpiTiles items={[
            { label: 'In service', value: d.active, context: `${d.workshop} in the workshop, ${d.decommissioned} decommissioned`, onClick: () => go('register') },
            { label: 'Hired', value: d.hired, context: 'not on the asset register, and must not be', onClick: () => go('register') },
            { label: 'Services due', value: d.serviceDue, severity: d.serviceDue > 0 ? 'warn' : 'good', onClick: () => go('service') },
            { label: 'Charge-outs not posted', value: d.unpostedRecoveries, context: fmtMoney(d.unpostedAmount), severity: d.unpostedRecoveries > 0 ? 'warn' : 'good', onClick: () => go('chargeouts') },
            { label: 'No charge-out rate', value: d.withoutRate, severity: d.withoutRate > 0 ? 'crit' : 'good', onClick: () => go('register') },
            { label: 'Litres this year', value: n1(d.litresThisYear), context: d.fuelWithoutFtcCode ? `${d.fuelWithoutFtcCode} issue(s) with no eligibility code` : 'every issue coded', severity: d.fuelWithoutFtcCode > 0 ? 'warn' : 'good', onClick: () => go('ftc') },
            { label: 'Owned with no fixed asset', value: d.ownedWithoutAsset, severity: d.ownedWithoutAsset > 0 ? 'info' : 'good', onClick: () => go('register') },
            { label: 'Disposals waiting on the asset register', value: d.assetActionsPending, severity: d.assetActionsPending > 0 ? 'warn' : 'good', onClick: () => go('disposal') },
          ]} />
          <DashCard title="Where recovery is furthest behind cost" sub="the machines a plant officer looks at first">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Plant</th><th className="lg-th--last">Group</th>
                <th className="lg-text-right lg-th--last lg-plant-workspace__th">Cost</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Recovered</th>
                <th className="lg-text-right lg-th--last lg-plant-workspace__th">Recovery</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Units</th>
                <th className="lg-text-right lg-th--last lg-plant-workspace__th">Cost a unit</th>
              </tr></thead>
              <tbody>
                {(d.worstRecovery || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-plant-workspace__td">{r.plantNumber} {r.name}</td>
                    <td className="lg-plant-workspace__td">{r.groupName || ''}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(r.cost)}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(r.recovery)}</td>
                    <td className="lg-plant-workspace__td-r">{r.recoveryRate == null ? '' : `${Number(r.recoveryRate).toFixed(0)}%`}</td>
                    <td className="lg-plant-workspace__td-r">{n1(r.units)} {unit(r.basis)}</td>
                    <td className="lg-plant-workspace__td-r">{r.costPerUnit == null ? '' : fmtMoney(r.costPerUnit)}</td>
                  </tr>
                ))}
                {!(d.worstRecovery || []).length && <tr><td colSpan={7} className="lg-empty">No machine has had anything posted to its maintenance job yet, so there is no cost to compare a recovery against. The cost arrives the moment a repair or a tank of fuel is coded to the machine's job.</td></tr>}
              </tbody>
            </table>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

/* ---- The register -------------------------------------------------------- */
function Register({ canEdit, canRates, canRecover }: { canEdit: boolean; canRates: boolean; canRecover: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [groupId, setGroupId] = useState('');
  const [status, setStatus] = useState('');
  const [hiredOnly, setHiredOnly] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{ hired: number; active: number; withoutAsset: number }>>(null);
  const load = () => {
    api.plantList({ q, groupId, status, hiredOnly }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.plantCount({ groupId, status }).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [q, groupId, status, hiredOnly]);
  useEffect(() => { api.plantGroups().then(setGroups).catch(() => setGroups([])); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'plantNumber', label: 'Reference' },
    { key: 'name', label: 'What it is' },
    { key: 'registration', label: 'Registration' },
    { key: 'groupName', label: 'Group' },
    { key: 'make', label: 'Make', defaultHidden: true },
    { key: 'model', label: 'Model', defaultHidden: true },
    { key: 'chargingBasis', label: 'Charged by', render: (r) => (r.chargingBasis === 'kilometres' ? 'Kilometre' : 'Hour') },
    { key: 'rate', label: 'Rate today', align: 'right', render: (r) => (r.rate == null ? <span className="lg-empty">none set</span> : fmtMoney(r.rate)) },
    { key: 'meter', label: 'Meter', align: 'right', render: (r) => (r.meter == null ? '' : `${n1(r.meter)}${r.meterDate ? '' : ''}`) },
    { key: 'meterDate', label: 'Last read', render: (r) => (r.meterDate ? fmtDate(r.meterDate) : <span className="lg-empty">never</span>) },
    { key: 'assetNumber', label: 'Asset', render: (r) => (r.isHired ? <span className="lg-hint">hired, no asset</span> : (r.assetNumber || <span className="lg-empty">none</span>)) },
    { key: 'depot', label: 'Depot', defaultHidden: true },
    { key: 'status', label: 'Status', render: (r) => chip(STATUS, r.status) },
  ];
  return (
    <Panel title="The plant register" blurb="Every machine the council runs, owned or hired. Each one gets a maintenance job of its own when it is created, so what it costs to keep on the road is a general ledger figure rather than one this module keeps. Hired plant belongs here too, with its hire rate as its charge-out rate and no fixed asset behind it.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-plant-workspace__div-i1"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plant number, name, registration, make or model" /></div>
        <div><label className="lg-label">Group</label><select className="lg-input" value={groupId} onChange={(e) => setGroupId(e.target.value)}><option value="">Every group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
        <div><label className="lg-label">Status</label><select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}</select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={hiredOnly} onChange={(e) => setHiredOnly(e.target.checked)} /> Hired only
        </label>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-plant-workspace__color-blue-750">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>In service: <b>{read ? read.active : COUNT_UNREAD}</b></span>
          <span>Hired: <b>{read ? read.hired : COUNT_UNREAD}</b></span>
          <span>Owned with no asset: <b>{read ? read.withoutAsset : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="plant items"
        advice={<>To find one machine, search by its plant number, its registration or its make — the search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="plant-register" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.plantGet(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        onCreate={canEdit ? () => setEdit({ chargingBasis: 'hours', status: 'active' }) : undefined}
        createLabel="New plant item"
        actions={[{ label: 'Open', onClick: (r) => api.plantGet(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('No plant in the register.', 'A machine has to be in the register before a timesheet can book an operator to it, before a service can fall due on it and before fuel can be issued against it. Set the groups up first under Groups & Eligibility Codes: a group carries the charging basis a machine inherits.')} />
      {open && <PlantDrawer plant={open} canEdit={canEdit} canRates={canRates} canRecover={canRecover}
        onClose={() => setOpen(null)}
        onChanged={() => { api.plantGet(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onEdit={() => { setEdit(open); setOpen(null); }} />}
      {edit && <PlantEditor plant={edit} groups={groups} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}

function PlantDrawer({ plant, canEdit, canRates, canRecover, onClose, onChanged, onEdit }:
{ plant: any; canEdit: boolean; canRates: boolean; canRecover: boolean; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [rate, setRate] = useState<any | null>(null);
  const [reading, setReading] = useState<any | null>(null);
  const [regime, setRegime] = useState<any | null>(null);
  const [tool, setTool] = useState<any | null>(null);
  const [audit, setAudit] = useState(false);
  const [disposal, setDisposal] = useState(false);
  const lt = plant.lifetime || {};
  const decommission = async () => {
    const r = await confirm.ask({
      title: `Take ${plant.plantNumber} off the road?`,
      consequence: 'It stops being charged out and stops being offered on a timesheet, its service triggers stop, and any charge-out against it that has not been posted is cancelled. The decommissioning checklist from settings is created against the record so somebody can work through it. The machine is not disposed of and can be brought back.',
      confirmLabel: 'Decommission',
    });
    if (r === null) return;
    try { const res = await api.plantStartDecommission(plant.id, {}); setFlash(`Decommissioned. ${res.tasksCreated} checklist task(s) created, ${res.unpostedCancelled} unposted charge-out(s) cancelled.`); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const reactivate = async () => {
    const r = await confirm.ask({
      title: `Bring ${plant.plantNumber} back into service?`,
      consequence: 'It can be booked to a job again and its service regimes resume. The reason is kept on the record, because a machine that went off the road and came back needs it.',
      confirmLabel: 'Bring it back',
      reason: { label: 'Why is it coming back?', required: true },
    });
    if (r === null) return;
    try { await api.plantReactivate(plant.id, { reason: r }); setFlash('Back in service.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const service = async (rg: any) => {
    const r = await confirm.ask({
      title: `Record a service against "${rg.name}"?`,
      consequence: 'The regime resets from today and from the machine\'s latest meter reading, which is what the next due date and the next due reading are computed from.',
      confirmLabel: 'Record the service',
    });
    if (r === null) return;
    try { await api.plantRecordService(rg.id, {}); setFlash('Service recorded.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const task = async (t: any) => {
    try { await api.plantCompleteTask(t.id, { isDone: !t.isDone }); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-plant-workspace__plant-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{plant.plantNumber} {plant.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-plant-workspace__opacity-09">
              {[plant.make, plant.model].filter(Boolean).join(' ') || 'make and model not recorded'}
              {plant.registration ? ` · ${plant.registration}` : ''}
              {plant.groupName ? ` · ${plant.groupName}` : ''}
              {plant.isHired ? ' · HIRED' : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(STATUS, plant.status)}</div>
            <div><div className="lg-hint">Charged by the</div><div>{plant.chargingBasis === 'kilometres' ? 'kilometre' : 'hour'}</div></div>
            <div><div className="lg-hint">Lifetime cost</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(lt.lifetimeCost)}</div></div>
            <div><div className="lg-hint">Lifetime recovery</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(lt.lifetimeRecovery)}</div></div>
            <div><div className="lg-hint">Net</div><div className={`lg-fs-xl lg-fw-700 ${(Number(lt.lifetimeNet) < 0) ? 'lg-plant-workspace__div-i2--v1a' : 'lg-plant-workspace__div-i2--v1b'}`}>{fmtMoney(lt.lifetimeNet)}</div></div>
            <div><div className="lg-hint">Cost a {plant.chargingBasis === 'kilometres' ? 'kilometre' : 'hour'}</div><div>{lt.costPerUnit == null ? <span className="lg-empty">no units recovered yet</span> : fmtMoney(lt.costPerUnit)}</div></div>
            <div><div className="lg-hint">Litres a {plant.chargingBasis === 'kilometres' ? 'kilometre' : 'hour'}</div><div>{lt.litresPerUnit == null ? '' : n1(lt.litresPerUnit)}</div></div>
          </div>
          <PlantBasisPanel plantId={plant.id} canEdit={canRates} />
          <div className="lg-hint lg-mb-4" >
            Cost is the general ledger on this machine's own maintenance job
            {plant.maintenanceJobNumber ? ` (${plant.maintenanceJobNumber})` : ''}; recovery is what has been charged out to
            other jobs. Fuel appears as litres here and as money in the ledger, once, so nothing is counted twice.
          </div>
          <PlantTransactions plantId={plant.id} />
          {canEdit && (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-plant-workspace__margin-sp-3-0">
              <input type="checkbox" checked={plant.isPoolVehicle === true}
                onChange={(e) => api.poolSetVehicle(plant.id, e.target.checked).then(() => onChanged()).catch(() => onChanged())} />
              A pool vehicle that staff can book from My Workspace
            </label>
          )}

          {plant.isHired ? (
            <Section title="Hire">
              <div className="lg-grid lg-gap-3 lg-plant-workspace__div-i3">
                <div><div className="lg-hint">Supplier</div><div>{plant.hireSupplier || <span className="lg-empty">not recorded</span>}</div></div>
                <div><div className="lg-hint">Agreement</div><div>{plant.hireAgreementRef || <span className="lg-empty">not recorded</span>}</div></div>
                <div><div className="lg-hint">Hire rate</div><div>{plant.hireRate == null ? <span className="lg-empty">not recorded</span> : fmtMoney(plant.hireRate)}</div></div>
                <div><div className="lg-hint">Period</div><div>{plant.hireFrom ? fmtDate(plant.hireFrom) : ''}{plant.hireTo ? ` to ${fmtDate(plant.hireTo)}` : ''}</div></div>
              </div>
              <div className="lg-hint lg-mt-2" >
                Hired plant is not a fixed asset: it has no acquisition cost and no written-down value, and an asset record
                for it would appear in the asset register and in Special Schedule 7. The database refuses the link.
              </div>
            </Section>
          ) : (
            <Section title="The fixed asset behind it">
              {plant.assetNumber ? (
                <div className="lg-grid lg-gap-3 lg-plant-workspace__div-i3">
                  <div><div className="lg-hint">Asset</div><div>{plant.assetNumber} {plant.assetName}</div></div>
                  <div><div className="lg-hint">Status</div><div className="lg-capitalize">{plant.assetStatus}</div></div>
                  <div><div className="lg-hint">Acquisition cost</div><div>{fmtMoney(plant.assetCost)}</div></div>
                  <div><div className="lg-hint">Written-down value</div><div>{fmtMoney(plant.writtenDownValue)}</div></div>
                </div>
              ) : (
                <div className="lg-empty">
                  No fixed asset is linked, so depreciation and written-down value for this machine are not being reported
                  anywhere. Link it on the asset register side, or on this record, if the council owns it.
                </div>
              )}
            </Section>
          )}

          <Section title="Charge-out rates">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Per {plant.chargingBasis === 'kilometres' ? 'km' : 'hour'}</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Standing a day</th><th className="lg-th--last">Income account</th><th className="lg-th--last">Note</th></tr></thead>
              <tbody>
                {(plant.rates || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-plant-workspace__td">{fmtDate(r.effectiveFrom)}</td>
                    <td className="lg-plant-workspace__td">{r.effectiveTo ? fmtDate(r.effectiveTo) : <b>current</b>}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(r.ratePerUnit)}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(r.standingPerDay)}</td>
                    <td className="lg-plant-workspace__td">{r.recoveryAccountCode || <span className="lg-hint">the group's</span>}</td>
                    <td className="lg-plant-workspace__td">{r.note || ''}</td>
                  </tr>
                ))}
                {!(plant.rates || []).length && <tr><td colSpan={6} className="lg-empty">No rate has ever been set, so nothing can be recovered for this machine. The recovery names it and leaves the line unposted rather than guessing.</td></tr>}
              </tbody>
            </table>
            {canRates && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setRate({ plantId: plant.id, effectiveFrom: new Date().toISOString().slice(0, 10) })}>Set a new rate</button></div>}
          </Section>

          <Section title="Meter readings">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Read on</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Reading</th><th className="lg-th--last">Where it came from</th><th className="lg-th--last">Note</th></tr></thead>
              <tbody>
                {(plant.meters || []).slice(0, 10).map((m: any) => (
                  <tr key={m.id}>
                    <td className="lg-plant-workspace__td">{fmtDate(m.readingDate)}</td>
                    <td className="lg-plant-workspace__td-r">{n1(m.reading)}</td>
                    <td className="lg-capitalize lg-plant-workspace__td">{m.source}</td>
                    <td className="lg-plant-workspace__td">{m.note || ''}</td>
                  </tr>
                ))}
                {!(plant.meters || []).length && <tr><td colSpan={4} className="lg-empty">No reading recorded, so no service interval measured in hours or kilometres can be computed.</td></tr>}
              </tbody>
            </table>
            {canEdit && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setReading({ plantId: plant.id, readingDate: new Date().toISOString().slice(0, 10) })}>Record a reading</button></div>}
          </Section>

          <Section title="Services">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Regime</th><th className="lg-th--last">Every</th><th className="lg-th--last">Last done</th>
                <th className="lg-th--last">Next due</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">To go</th><th className="lg-th--last">State</th><th className="lg-th--last" />
              </tr></thead>
              <tbody>
                {(plant.serviceDue || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-plant-workspace__td">{r.name}</td>
                    <td className="lg-plant-workspace__td">{[r.intervalDays ? `${r.intervalDays} days` : null, r.intervalUnits ? `${n1(r.intervalUnits)} ${unit(r.basis)}` : null].filter(Boolean).join(' or ')}</td>
                    <td className="lg-plant-workspace__td">{r.lastServiceDate ? fmtDate(r.lastServiceDate) : <span className="lg-empty">never recorded</span>}</td>
                    <td className="lg-plant-workspace__td">{r.dueDate ? fmtDate(r.dueDate) : ''}{r.dueReading != null ? <div className="lg-hint">or at {n1(r.dueReading)}</div> : null}</td>
                    <td className="lg-plant-workspace__td-r">{[r.daysToGo != null ? `${r.daysToGo} days` : null, r.unitsToGo != null ? `${n1(r.unitsToGo)} ${unit(r.basis)}` : null].filter(Boolean).join(', ')}</td>
                    <td className="lg-plant-workspace__td">{r.unknown ? <StatusChip label="Cannot be told" color={MUT} /> : r.overdue ? <StatusChip label="Overdue" color="var(--lg-red-550)" /> : r.due ? <StatusChip label="Due" color="var(--lg-warning)" /> : <StatusChip label="Not due" color="var(--lg-success)" />}</td>
                    <td className="lg-text-right lg-nowrap lg-plant-workspace__td">
                      {canEdit && <>
                        <button className="lg-btn--sm" onClick={() => service(r)}>Serviced</button>{' '}
                        <button className="lg-btn--sm" onClick={() => setRegime(r)}>Edit</button>
                      </>}
                    </td>
                  </tr>
                ))}
                {!(plant.serviceDue || []).length && <tr><td colSpan={7} className="lg-empty">No service regime on this machine, so nothing will ever fall due for it.</td></tr>}
              </tbody>
            </table>
            {canEdit && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setRegime({ plantId: plant.id, leadDays: 14, leadUnits: 25 })}>Add a regime</button></div>}
          </Section>

          <Section title="Tools and equipment on it">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Tool</th><th className="lg-th--last">Serial</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">How many</th><th className="lg-th--last">State</th><th className="lg-th--last">Last audited</th><th className="lg-th--last" /></tr></thead>
              <tbody>
                {(plant.tools || []).map((t: any) => (
                  <tr key={t.id}>
                    <td className="lg-plant-workspace__td">{t.name}</td><td className="lg-plant-workspace__td">{t.serialNumber || ''}</td>
                    <td className="lg-plant-workspace__td-r">{n1(t.quantity)}</td>
                    <td className="lg-plant-workspace__td">{chip(TOOL_STATE, t.status)}</td>
                    <td className="lg-plant-workspace__td">{t.lastAuditedDate ? `${fmtDate(t.lastAuditedDate)}${t.lastAuditedBy ? ` by ${t.lastAuditedBy}` : ''}` : <span className="lg-empty">never</span>}</td>
                    <td className="lg-text-right lg-plant-workspace__td">{canEdit && <button className="lg-btn--sm" onClick={() => setTool(t)}>Edit</button>}</td>
                  </tr>
                ))}
                {!(plant.tools || []).length && <tr><td colSpan={6} className="lg-empty">Nothing recorded against this machine. The tools register is what makes a periodic audit possible, and what the decommissioning checklist asks to be returned to the store.</td></tr>}
              </tbody>
            </table>
            {canEdit && (
              <div className="lg-mt-2 lg-flex lg-gap-2">
                <button className="lg-btn--sm" onClick={() => setTool({ plantId: plant.id, quantity: 1, status: 'present' })}>Add a tool</button>
                {!!(plant.tools || []).length && <button className="lg-btn--sm" onClick={() => setAudit(true)}>Do an audit</button>}
              </div>
            )}
          </Section>

          <Section title="Charge-outs">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Job</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Units</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Rate</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Amount</th><th className="lg-th--last">Operator</th><th className="lg-th--last">State</th></tr></thead>
              <tbody>
                {(plant.usage || []).slice(0, 15).map((u: any) => (
                  <tr key={u.id}>
                    <td className="lg-plant-workspace__td">{fmtDate(u.usageDate)}</td>
                    <td className="lg-plant-workspace__td">{u.jobNumber ? `${u.jobNumber} ${u.jobName}` : <span className="lg-empty">no job</span>}</td>
                    <td className="lg-plant-workspace__td-r">{n1(u.units)} {unit(u.basis)}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(u.ratePerUnit)}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(u.amount)}</td>
                    <td className="lg-plant-workspace__td">{u.operator || ''}</td>
                    <td className="lg-plant-workspace__td">{chip(USAGE_STATE, u.state)}</td>
                  </tr>
                ))}
                {!(plant.usage || []).length && <tr><td colSpan={7} className="lg-empty">This machine has not been charged out to anything.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Fuel">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Issued</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Litres</th><th className="lg-th--last">Fuel</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Value</th><th className="lg-th--last">Source</th><th className="lg-th--last">Docket</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Meter</th></tr></thead>
              <tbody>
                {(plant.fuel || []).slice(0, 12).map((x: any) => (
                  <tr key={x.id}>
                    <td className="lg-plant-workspace__td">{fmtDate(x.issueDate)}</td>
                    <td className="lg-plant-workspace__td-r">{n1(x.litres)}</td>
                    <td className="lg-plant-workspace__td">{x.fuelType || ''}</td>
                    <td className="lg-plant-workspace__td-r">{fmtMoney(x.costAmount)}</td>
                    <td className="lg-capitalize lg-plant-workspace__td">{x.source}</td>
                    <td className="lg-plant-workspace__td">{x.docketRef || ''}</td>
                    <td className="lg-plant-workspace__td-r">{x.meterReading == null ? '' : n1(x.meterReading)}</td>
                  </tr>
                ))}
                {!(plant.fuel || []).length && <tr><td colSpan={7} className="lg-empty">No fuel recorded against this machine, so there is nothing to claim a fuel tax credit on and no litres a kilometre to report.</td></tr>}
              </tbody>
            </table>
            <div className="lg-hint lg-mt-2" >
              Eligibility code: {plant.ftcCode ? `${plant.ftcCode} ${plant.ftcName}${plant.ftcEligible ? '' : ' (no credit claimable)'}` : 'none set, so every litre issued to this machine is reported as unclassified on a claim'}.
            </div>
          </Section>

          {!!(plant.tasks || []).length && (
            <Section title="Decommissioning checklist">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">#</th><th className="lg-th--last">Task</th><th className="lg-th--last">Done</th><th className="lg-th--last" /></tr></thead>
                <tbody>
                  {plant.tasks.map((t: any) => (
                    <tr key={t.id}>
                      <td className="lg-plant-workspace__td">{t.seq}</td>
                      <td className="lg-plant-workspace__td">{t.task}</td>
                      <td className="lg-plant-workspace__td">{t.isDone ? `${fmtDateTime(t.doneAt)}${t.doneBy ? ` by ${t.doneBy}` : ''}` : <span className="lg-empty">not done</span>}</td>
                      <td className="lg-text-right lg-plant-workspace__td">{canEdit && <button className="lg-btn--sm" onClick={() => task(t)}>{t.isDone ? 'Undo' : 'Mark done'}</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {!!(plant.disposal || []).length && (
            <Section title="Disposal">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">How</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Price</th><th className="lg-th--last">Purchaser</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Asset register</th></tr></thead>
                <tbody>
                  {plant.disposal.map((x: any) => (
                    <tr key={x.id}>
                      <td className="lg-plant-workspace__td">{fmtDate(x.disposalDate)}</td>
                      <td className="lg-plant-workspace__td">{DISPOSAL_METHODS.find(([k]) => k === x.method)?.[1] || x.method}</td>
                      <td className="lg-plant-workspace__td-r">{fmtMoney(x.salePrice)}</td>
                      <td className="lg-plant-workspace__td">{x.purchaser || ''}</td>
                      <td className="lg-plant-workspace__td">{x.reference || ''}</td>
                      <td className="lg-plant-workspace__td">{x.assetAction === 'done' ? `Done ${fmtDateTime(x.assetActionedAt)}` : x.assetAction === 'pending' ? <StatusChip label="Waiting" color="var(--lg-warning)" /> : <span className="lg-hint">not applicable</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          <Section title="Who and where">
            <div className="lg-grid lg-gap-3 lg-plant-workspace__div-i3">
              <div><div className="lg-hint">Depot</div><div>{plant.depot || <span className="lg-empty">not recorded</span>}</div></div>
              <div><div className="lg-hint">Responsible officer</div><div>{plant.responsibleOfficer || <span className="lg-empty">nobody named</span>}</div></div>
              <div><div className="lg-hint">Operator must hold</div><div>{plant.operatorClassification || <span className="lg-empty">not recorded</span>}</div></div>
              <div><div className="lg-hint">Cost centre</div><div>{plant.costCentreCode || <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Serial and year</div><div>{[plant.serialNumber, plant.yearBuilt].filter(Boolean).join(' · ') || <span className="lg-empty">not recorded</span>}</div></div>
              <div><div className="lg-hint">Commissioned</div><div>{plant.commissionedDate ? fmtDate(plant.commissionedDate) : ''}{plant.decommissionedDate ? ` · off the road ${fmtDate(plant.decommissionedDate)}` : ''}</div></div>
            </div>
            {plant.notes && <div className="lg-mt-3"><div className="lg-hint">Notes</div><div className="lg-pre-wrap">{plant.notes}</div></div>}
          </Section>

          <div className="lg-flex lg-gap-2 lg-wrap">
            {canEdit && <button className="lg-btn" onClick={onEdit}>Edit</button>}
            {canEdit && plant.status !== 'disposed' && plant.status !== 'decommissioned' && <button className="lg-btn--ghost" onClick={decommission}>Take it off the road</button>}
            {canEdit && plant.status === 'decommissioned' && <button className="lg-btn--ghost" onClick={reactivate}>Bring it back into service</button>}
            {canRates && plant.status !== 'disposed' && <button className="lg-btn--ghost" onClick={() => setDisposal(true)}>Record a disposal</button>}
          </div>
        </div>
      </div>
      {rate && <RateEditor rate={rate} basis={plant.chargingBasis} onClose={() => setRate(null)} onSaved={() => { setRate(null); setFlash('Rate saved.'); onChanged(); }} />}
      {reading && <ReadingEditor reading={reading} onClose={() => setReading(null)} onSaved={() => { setReading(null); setFlash('Reading recorded.'); onChanged(); }} />}
      {regime && <RegimeEditor regime={regime} plantId={plant.id} onClose={() => setRegime(null)} onSaved={() => { setRegime(null); setFlash('Saved.'); onChanged(); }} />}
      {tool && <ToolEditor tool={tool} plantId={plant.id} onClose={() => setTool(null)} onSaved={() => { setTool(null); onChanged(); }} />}
      {audit && <AuditDialog plant={plant} onClose={() => setAudit(false)} onDone={(m) => { setAudit(false); setFlash(m); onChanged(); }} />}
      {disposal && <DisposalDialog plant={plant} onClose={() => setDisposal(false)} onDone={() => { setDisposal(false); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-plant-workspace__margin-sp-2-0-sp-1">{title}</div>
      {children}
    </div>
  );
}

/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, width = 560, onClose, children, foot, guided }: { title: string; width?: number; onClose: () => void; children: any; foot: any; guided?: boolean }) {
  return <Drawer title={title} width={Math.max(width, 560)} onClose={onClose} footer={foot} guided={guided}>{children}</Drawer>;
}

function PlantEditor({ plant, groups, onClose, onSaved }: { plant: any; groups: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...plant });
  const [codes, setCodes] = useState<any[]>([]);
  const [centres, setCentres] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.plantFtcCodes().then(setCodes).catch(() => setCodes([]));
    api.jobCostCentres().then(setCentres).catch(() => setCentres([]));
  }, []);
  async function save() { try { await api.plantSave(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  const group = groups.find((g) => g.id === f.groupId);
  return (
    <Modal title={plant.id ? `${plant.plantNumber} ${plant.name}` : 'New plant item'} width={700} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!plant.id && (
        <div className="lg-hint lg-mb-3" >
          Saving this creates a MAINTENANCE JOB for the machine as well, so a repair, a part or a tank of fuel can be coded to
          it and "what has this machine cost us" becomes a general ledger figure. If an address is set in settings, the
          commissioning notice goes out so the fuel card, the toll tag and the insurance get arranged.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>What it is<RequiredMark /></label>
          <input {...form.require('name', 'What it is', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="Grader, Caterpillar 12M" />
        </div>
        <div className="lg-flex-1"><label className="lg-label">Registration</label><input className="lg-input" value={f.registration || ''} onChange={(e) => setF({ ...f, registration: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Group</label>
          <select className="lg-input" value={f.groupId || ''}
            onChange={(e) => {
              const g = groups.find((x) => x.id === e.target.value);
              setF({ ...f, groupId: e.target.value, chargingBasis: g?.defaultBasis || f.chargingBasis });
            }}>
            <option value="">No group</option>
            {groups.filter((g) => g.isActive !== false).map((g) => <option key={g.id} value={g.id}>{g.code} {g.name}</option>)}
          </select>
          {group && <div className="lg-hint">Charged by the {group.defaultBasis === 'kilometres' ? 'kilometre' : 'hour'} by default, and recovered to {group.recoveryAccountCode || 'no account yet'}.</div>}
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Charged by the</label>
          <select className="lg-input" value={f.chargingBasis || 'hours'} onChange={(e) => setF({ ...f, chargingBasis: e.target.value })}>
            <option value="hours">Hour</option><option value="kilometres">Kilometre</option>
          </select>
          <div className="lg-hint">One basis per machine: a machine charged on both would need two meters and two rates, which is two machines.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Make</label><input className="lg-input" value={f.make || ''} onChange={(e) => setF({ ...f, make: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Model</label><input className="lg-input" value={f.model || ''} onChange={(e) => setF({ ...f, model: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Year</label><input type="number" className="lg-input" value={f.yearBuilt ?? ''} onChange={(e) => setF({ ...f, yearBuilt: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Serial number</label><input className="lg-input" value={f.serialNumber || ''} onChange={(e) => setF({ ...f, serialNumber: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Fuel</label><input className="lg-input" value={f.fuelType || ''} onChange={(e) => setF({ ...f, fuelType: e.target.value })} placeholder="diesel" /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Depot</label><input className="lg-input" value={f.depot || ''} onChange={(e) => setF({ ...f, depot: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Responsible officer</label><input className="lg-input" value={f.responsibleOfficer || ''} onChange={(e) => setF({ ...f, responsibleOfficer: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Operator must hold</label>
          <input className="lg-input" value={f.operatorClassification || ''} onChange={(e) => setF({ ...f, operatorClassification: e.target.value })} placeholder="Plant Operator Grade 4" />
          <div className="lg-hint">The award level a timesheet's higher-duties calculation is worked out from. Captured on the costing line at the time, so it stays explainable after this is changed.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Fuel tax credit eligibility</label>
          <select className="lg-input" value={f.ftcCodeId || ''} onChange={(e) => setF({ ...f, ftcCodeId: e.target.value })}>
            <option value="">None</option>
            {codes.filter((c) => c.isActive !== false).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}{c.isEligible ? '' : ' (no credit)'}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Cost centre</label>
          <select className="lg-input" value={f.costCentreId || ''} onChange={(e) => setF({ ...f, costCentreId: e.target.value })}>
            <option value="">None</option>
            {centres.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
          </select>
        </div>
        {!plant.id && (
          <div className="lg-flex-1">
            <label className="lg-label">Opening meter reading</label>
            <input type="number" step="0.1" className="lg-input" value={f.openingMeter ?? ''} onChange={(e) => setF({ ...f, openingMeter: e.target.value })} />
            <div className="lg-hint">A machine commissioned with hours on it needs them recorded, or its first service interval is computed from zero.</div>
          </div>
        )}
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-plant-workspace__margin-sp-3-0">
        <input type="checkbox" checked={f.isHired === true} onChange={(e) => setF({ ...f, isHired: e.target.checked, assetId: e.target.checked ? '' : f.assetId })} />
        This machine is HIRED, not owned
      </label>
      {f.isHired && (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-2"><label className="lg-label">Hire supplier</label><input className="lg-input" value={f.hireSupplier || ''} onChange={(e) => setF({ ...f, hireSupplier: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">Agreement</label><input className="lg-input" value={f.hireAgreementRef || ''} onChange={(e) => setF({ ...f, hireAgreementRef: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Hire rate</label><input type="number" step="0.01" className="lg-input" value={f.hireRate ?? ''} onChange={(e) => setF({ ...f, hireRate: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={(f.hireFrom || '').slice(0, 10)} onChange={(e) => setF({ ...f, hireFrom: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={(f.hireTo || '').slice(0, 10)} onChange={(e) => setF({ ...f, hireTo: e.target.value })} /></div>
          </div>
          <div className="lg-hint">Hired plant cannot carry a fixed asset link, and the database refuses one: it has no acquisition cost and no written-down value, and an asset record for it would appear in Special Schedule 7.</div>
        </>
      )}
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-plant-workspace__min-height-50px" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-plant-workspace__min-height-50px" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      {plant.id && <div className="lg-hint">The status is not changed here: taking a machine off the road and disposing of it are their own acts, with a checklist and a record behind them, and a dropdown on this form would skip both.</div>}
    </Modal>
  );
}

function RateEditor({ rate, basis, onClose, onSaved }: { rate: any; basis: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...rate });
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.jobAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  async function save() { try { await api.plantSaveRate(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="A new charge-out rate" onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        A new rate CLOSES the current one the day before it starts, rather than replacing it. A recovery posted last quarter
        has to stay explainable at the rate it was charged, which is why rates are a history rather than a column.
      </div>
      <label className="lg-label" htmlFor={form.id('effectiveFrom')}>Takes effect from<RequiredMark /></label>
      <DateInput {...form.require('effectiveFrom', 'Takes effect from', f.effectiveFrom)} type="date" className="lg-input"
        value={(f.effectiveFrom || '').slice(0, 10)} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('ratePerUnit')}>Per {basis === 'kilometres' ? 'kilometre' : 'hour'}<RequiredMark /></label>
          <input {...form.require('ratePerUnit', `Per ${basis === 'kilometres' ? 'kilometre' : 'hour'}`, f.ratePerUnit)}
            type="number" step="0.001" className="lg-input" value={f.ratePerUnit ?? ''} onChange={(e) => setF({ ...f, ratePerUnit: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Standing charge a day</label>
          <input type="number" step="0.01" className="lg-input" value={f.standingPerDay ?? ''} onChange={(e) => setF({ ...f, standingPerDay: e.target.value })} />
          <div className="lg-hint">Where a council charges one for having the machine on site at all.</div>
        </div>
      </div>
      <label className="lg-label">Income account the recovery credits</label>
      <select className="lg-input" value={f.recoveryAccountId || ''} onChange={(e) => setF({ ...f, recoveryAccountId: e.target.value })}>
        <option value="">Use the plant group's account</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
      </select>
      <div className="lg-hint">Set this where the machine is hired out to somebody who is NOT the council: that is real income, and it must not share an account with an internal recovery.</div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function ReadingEditor({ reading, onClose, onSaved }: { reading: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...reading, source: 'manual' });
  const [err, setErr] = useState<string | null>(null);
  const [offerOverride, setOfferOverride] = useState(false);
  async function save() {
    try { await api.plantAddMeterReading(f); onSaved(); }
    catch (e: any) {
      setErr(e.message);
      /* The one refusal with a legitimate answer: the reading really did fall,
         because the meter was replaced or the last one was keyed wrongly. The
         override appears only after the refusal, so it is a decision rather than
         a box somebody ticks out of habit. */
      if (/below the/.test(String(e.message))) setOfferOverride(true);
    }
  }
  return (
    <Modal title="Record a meter reading" onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('readingDate')}>Read on<RequiredMark /></label>
      <DateInput {...form.require('readingDate', 'Read on', f.readingDate)} type="date" className="lg-input"
        value={(f.readingDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, readingDate: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('reading')}>What the meter read<RequiredMark /></label>
      <input {...form.require('reading', 'What the meter read', f.reading)} type="number" step="0.1" className="lg-input"
        value={f.reading ?? ''} onChange={(e) => setF({ ...f, reading: e.target.value })} />
      <label className="lg-label">Where it came from</label>
      <select className="lg-input" value={f.source || 'manual'} onChange={(e) => setF({ ...f, source: e.target.value })}>
        <option value="manual">Read by hand</option><option value="service">At a service</option>
        <option value="fuel">Off a fuel docket</option><option value="timesheet">Off a timesheet</option><option value="import">Imported</option>
      </select>
      {offerOverride && (
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-mt-3" >
          <input type="checkbox" checked={f.allowDecrease === true} onChange={(e) => setF({ ...f, allowDecrease: e.target.checked })} />
          The reading really is lower: the meter was replaced, or the last reading was keyed wrongly
        </label>
      )}
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function RegimeEditor({ regime, plantId, onClose, onSaved }: { regime: any; plantId: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...regime, plantId });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.plantSaveRegime(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={regime.id ? regime.name : 'A new service regime'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="250 hour service" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Every, in days</label><input type="number" className="lg-input" value={f.intervalDays ?? ''} onChange={(e) => setF({ ...f, intervalDays: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Every, in hours or kilometres</label><input type="number" step="0.1" className="lg-input" value={f.intervalUnits ?? ''} onChange={(e) => setF({ ...f, intervalUnits: e.target.value })} /></div>
      </div>
      <div className="lg-hint">One of the two is enough, and both is how a manufacturer usually writes it: every 250 hours or every six months, whichever comes first. A regime with neither can never fall due, so it is refused.</div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">Last done</label><DateInput type="date" className="lg-input" value={(f.lastServiceDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, lastServiceDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Meter at the last service</label><input type="number" step="0.1" className="lg-input" value={f.lastServiceReading ?? ''} onChange={(e) => setF({ ...f, lastServiceReading: e.target.value })} /></div>
      </div>
      <div className="lg-hint">Without these the forecast cannot compute anything, and it reports the regime as "cannot be told" rather than as not due.</div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">Warn this many days ahead</label><input type="number" className="lg-input" value={f.leadDays ?? 14} onChange={(e) => setF({ ...f, leadDays: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">And this many hours or kilometres ahead</label><input type="number" step="0.1" className="lg-input" value={f.leadUnits ?? 25} onChange={(e) => setF({ ...f, leadUnits: e.target.value })} /></div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-mt-3" >
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
      </label>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function ToolEditor({ tool, plantId, onClose, onSaved }: { tool: any; plantId: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...tool, plantId });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.plantSaveTool(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={tool.id ? tool.name : 'A tool on this machine'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('name')}>What it is<RequiredMark /></label>
      <input {...form.require('name', 'What it is', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Serial number</label><input className="lg-input" value={f.serialNumber || ''} onChange={(e) => setF({ ...f, serialNumber: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">How many</label><input type="number" step="1" className="lg-input" value={f.quantity ?? 1} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
      </div>
      <label className="lg-label">State</label>
      <select className="lg-input" value={f.status || 'present'} onChange={(e) => setF({ ...f, status: e.target.value })}>
        {Object.entries(TOOL_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
      </select>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function AuditDialog({ plant, onClose, onDone }: { plant: any; onClose: () => void; onDone: (msg: string) => void }) {
  const form = useDialogForm();
  const [by, setBy] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [state, setState] = useState<Record<string, string>>(
    Object.fromEntries((plant.tools || []).filter((t: any) => t.status !== 'retired').map((t: any) => [t.id, 'present'])));
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const r = await api.plantAuditTools(plant.id, {
        auditedBy: by, auditedDate: date,
        tools: Object.entries(state).map(([id, status]) => ({ id, status })),
      });
      onDone(`${r.checked} tool(s) audited, ${r.missingOrDamaged} missing or damaged.`);
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Tools audit, ${plant.plantNumber}`} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record the audit</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('auditedBy')}>Who did it<RequiredMark /></label>
          <input {...form.require('auditedBy', 'Who did it', by)} className="lg-input" value={by} onChange={(e) => setBy(e.target.value)} />
          <div className="lg-hint">A tools audit with nobody's name on it is not an audit.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('auditedDate')}>When<RequiredMark /></label>
          <DateInput {...form.require('auditedDate', 'When', date)} type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <table className="lg-w-full lg-collapse lg-mt-3">
        <thead><tr><th className="lg-th--last">Tool</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">How many</th><th className="lg-th--last">Found</th></tr></thead>
        <tbody>
          {(plant.tools || []).filter((t: any) => t.status !== 'retired').map((t: any) => (
            <tr key={t.id}>
              <td className="lg-plant-workspace__td">{t.name}{t.serialNumber ? <div className="lg-hint">{t.serialNumber}</div> : null}</td>
              <td className="lg-plant-workspace__td-r">{n1(t.quantity)}</td>
              <td className="lg-plant-workspace__td">
                <select className="lg-input" value={state[t.id] || 'present'} onChange={(e) => setState({ ...state, [t.id]: e.target.value })}>
                  <option value="present">Present</option><option value="missing">Missing</option>
                  <option value="damaged">Damaged</option><option value="retired">Retired</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function DisposalDialog({ plant, onClose, onDone }: { plant: any; onClose: () => void; onDone: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ disposalDate: new Date().toISOString().slice(0, 10) });
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<any>(null);
  async function save() {
    try { const r = await api.plantRecordDisposal(plant.id, f); setDone(r); onDone(); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Record the disposal of ${plant.plantNumber}`} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Close</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {done ? (
        <div className="lg-err lg-plant-workspace__disposal-dialog-band" role="status">
          Recorded. The machine is disposed of, its service regimes are switched off and any unposted charge-out is cancelled.
          {done.assetAction === 'pending'
            ? ' The fixed asset behind it still has to be written off in the asset register, which is where the gain or loss on disposal is posted. It is on the Disposals list until somebody marks it done.'
            : ' There is no fixed asset behind it, so the asset register has nothing to do.'}
          {done.outstandingTasks > 0 ? ` ${done.outstandingTasks} decommissioning task(s) are still outstanding, and they stay on the record.` : ''}
        </div>
      ) : (
        <>
          <div className="lg-hint lg-mb-3" >
            This records the SALE. It does not write the fixed asset off: the asset module posts the gain or loss on disposal
            and keeps Special Schedule 7 right, and doing it from here would be a second implementation of a journal that
            already exists.
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1">
              <label className="lg-label" htmlFor={form.id('method')}>How it was disposed of<RequiredMark /></label>
              <select {...form.require('method', 'How it was disposed of', f.method)} className="lg-input" value={f.method || ''} onChange={(e) => setF({ ...f, method: e.target.value })}>
                <option value="">Choose one</option>
                {DISPOSAL_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div className="lg-flex-1">
              <label className="lg-label" htmlFor={form.id('disposalDate')}>When<RequiredMark /></label>
              <DateInput {...form.require('disposalDate', 'When', f.disposalDate)} type="date" className="lg-input" value={f.disposalDate || ''} onChange={(e) => setF({ ...f, disposalDate: e.target.value })} />
            </div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Price</label><input type="number" step="0.01" className="lg-input" value={f.salePrice ?? ''} onChange={(e) => setF({ ...f, salePrice: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">Purchaser</label><input className="lg-input" value={f.purchaser || ''} onChange={(e) => setF({ ...f, purchaser: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">Reference</label><input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
          </div>
          <label className="lg-label">Note</label>
          <textarea className="lg-input lg-plant-workspace__min-height-50px" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <div className="lg-hint">A machine recorded as scrapped or written off with money against it needs a note explaining the proceeds, because the two statements disagree on the face of it.</div>
        </>
      )}
    </Modal>
  );
}

/* ---- Services due -------------------------------------------------------- */
function ServiceDue({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [lead, setLead] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.plantServiceDue({ leadDays: lead === '' ? undefined : Number(lead) })
    .then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, [lead]);
  const service = async (rg: any) => {
    const r = await confirm.ask({
      title: `Record a service against ${rg.plantNumber}, "${rg.name}"?`,
      consequence: 'The regime resets from today and from the machine\'s latest meter reading, which is what the next due date and the next due reading are computed from.',
      confirmLabel: 'Record the service',
    });
    if (r === null) return;
    try { await api.plantRecordService(rg.id, {}); setFlash('Service recorded.'); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const render = (rows: any[], empty: string) => (
    <table className="lg-w-full lg-collapse">
      <thead><tr>
        <th className="lg-th--last">Plant</th><th className="lg-th--last">Regime</th><th className="lg-th--last">Every</th><th className="lg-th--last">Last done</th>
        <th className="lg-th--last">Next due</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">To go</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Meter</th><th className="lg-th--last" />
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="lg-plant-workspace__td">{r.plantNumber} {r.plantName}</td>
            <td className="lg-plant-workspace__td">{r.name}</td>
            <td className="lg-plant-workspace__td">{[r.intervalDays ? `${r.intervalDays} days` : null, r.intervalUnits ? `${n1(r.intervalUnits)} ${unit(r.basis)}` : null].filter(Boolean).join(' or ')}</td>
            <td className="lg-plant-workspace__td">{r.lastServiceDate ? fmtDate(r.lastServiceDate) : <span className="lg-empty">never recorded</span>}</td>
            <td className="lg-plant-workspace__td">{r.dueDate ? fmtDate(r.dueDate) : ''}{r.dueReading != null ? <div className="lg-hint">or at {n1(r.dueReading)}</div> : null}</td>
            <td className={`lg-plant-workspace__td-r ${(r.overdue) ? 'lg-plant-workspace__td-i7--v1a' : ''}`}>
              {[r.daysToGo != null ? `${r.daysToGo} days` : null, r.unitsToGo != null ? `${n1(r.unitsToGo)} ${unit(r.basis)}` : null].filter(Boolean).join(', ')}
            </td>
            <td className="lg-plant-workspace__td-r">{r.meter == null ? <span className="lg-empty">no reading</span> : n1(r.meter)}</td>
            <td className="lg-text-right lg-plant-workspace__td">{canEdit && <button className="lg-btn--sm" onClick={() => service(r)}>Serviced</button>}</td>
          </tr>
        ))}
        {!rows.length && <tr><td colSpan={8} className="lg-empty">{empty}</td></tr>}
      </tbody>
    </table>
  );
  return (
    <Panel title="Services due" blurb="A regime falls due on either measure, which is how a manufacturer writes it: every 250 hours or every six months, whichever comes first. The due date and the due reading are computed rather than stored, because a stored next due is wrong the moment the machine is used again. A decommissioned or disposed machine is not here at all.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-mb-3">
        <label className="lg-label">Look ahead, in days</label>
        <input type="number" className="lg-input lg-plant-workspace__width-140px" value={lead} onChange={(e) => setLead(e.target.value)} placeholder={String(d?.leadDays ?? 14)} />
        <div className="lg-hint">Each regime can also carry its own lead time, which wins over this.</div>
      </div>
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-2-0">Due or overdue</div>
      {render((d?.due || []), 'Nothing is due inside the lead time.')}
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-5-0-sp-2">Cannot be told</div>
      <div className="lg-hint lg-mb-2" >
        A regime with no last service recorded, or none measured against a meter reading, cannot be forecast. That is not a
        machine that is fine, and reporting it as not due would be the product asserting something nobody said.
      </div>
      {render((d?.unknown || []), 'Every regime has enough recorded against it to be forecast.')}
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-5-0-sp-2">Every regime</div>
      {render((d?.regimes || []), 'No service regime on any machine, so nothing will ever fall due.')}
      {confirm.node}
    </Panel>
  );
}

/* ---- Timesheet costing --------------------------------------------------- */
function Timesheets({ canEdit, canRecover }: { canEdit: boolean; canRecover: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const load = () => api.plantTimesheets().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'weekEnding', label: 'Week ending', render: (r) => fmtDate(r.weekEnding) },
    { key: 'employeeNumber', label: 'Reference' },
    { key: 'employeeName', label: 'Who' },
    { key: 'status', label: 'Timesheet', render: (r) => <span className="lg-capitalize">{String(r.status).replace('_', ' ')}</span> },
    { key: 'costLines', label: 'Costing lines', align: 'right' },
    { key: 'plantLines', label: 'With plant', align: 'right' },
    { key: 'recoveredLines', label: 'Already posted', align: 'right' },
  ];
  return (
    <Panel title="Timesheet costing" blurb="A day's clocking is split across the jobs and the machines it was spent on, which is what makes a works cost real: one operator can run a grader for six hours and spend eight on the job, and the product does not insist the two match. Posting it writes two journals, one for the plant and one for the labour, because the source of a journal is what tells a job report which is which.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="plant-timesheets" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.plantTimesheetCosts(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        actions={[{ label: 'Open', onClick: (r) => api.plantTimesheetCosts(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('No timesheets in the last eight weeks.', 'A timesheet is entered by the employee or by an officer in People and Payroll. The costing lines on it are what charge an hour of labour and an hour of plant to a job.')} />
      {open && <TimesheetDrawer sheet={open} canEdit={canEdit} canRecover={canRecover} onClose={() => setOpen(null)}
        onChanged={() => { api.plantTimesheetCosts(open.id).then(setOpen).catch(() => setOpen(null)); load(); }} />}
    </Panel>
  );
}

function TimesheetDrawer({ sheet, canEdit, canRecover, onClose, onChanged }:
{ sheet: any; canEdit: boolean; canRecover: boolean; onClose: () => void; onChanged: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [line, setLine] = useState<any | null>(null);
  const [pre, setPre] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const h = sheet.hours || {};
  const preview = () => api.plantRecoveryPreview(sheet.id).then(setPre).catch((e: any) => { setPre(null); setErr(e.message); });
  const post = async () => {
    const r = await confirm.ask({
      title: `Post the recoveries for ${sheet.employeeNumber}, week ending ${fmtDate(sheet.weekEnding)}?`,
      consequence: 'Two journals are written: one for the plant charge-outs with the source "plant", and one for the labour with the source "labour", because the source is what tells a job report which is which. Lines that cannot be costed are left alone and named, rather than failing the whole run.',
      confirmLabel: 'Post them',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.plantRecoverTimesheet(sheet.id);
      setFlash(`${res.recoveries} plant charge-out(s) and ${res.labourLines} labour line(s) posted. ${res.plantJournalNumber ? `Plant journal ${res.plantJournalNumber}. ` : ''}${res.labourJournalNumber ? `Labour journal ${res.labourJournalNumber}.` : ''}`);
      setPre(null);
      onChanged();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const del = async (c: any) => {
    const r = await confirm.ask({
      title: 'Remove this costing line?',
      consequence: 'The hours and the plant units on it stop being charged to the job. A line a recovery has already been posted from cannot be removed: the recovery would be left explaining something that is no longer there.',
      confirmLabel: 'Remove it', danger: true,
    });
    if (r === null) return;
    try { await api.plantDeleteTimesheetCost(c.id); onChanged(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-plant-workspace__timesheet-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{sheet.employeeNumber} {sheet.employeeName}</div>
            <div className="lg-fs-sm lg-fw-400 lg-plant-workspace__opacity-09">
              Week ending {fmtDate(sheet.weekEnding)} · {sheet.status}
              {sheet.grade ? ` · grade ${sheet.grade} step ${sheet.step}` : ' · no position grade on file'}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4">
            <div><div className="lg-hint">Clocked</div><div className="lg-fs-xl lg-fw-700">{n1(h.clocked)} hours</div></div>
            <div><div className="lg-hint">Costed to jobs</div><div className="lg-fs-xl lg-fw-700">{n1(h.costed)} hours</div></div>
            <div><div className="lg-hint">Not coded</div><div className={`lg-fs-xl lg-fw-700 ${(Number(h.difference) > 0) ? 'lg-plant-workspace__div-i8--v1a' : 'lg-plant-workspace__div-i8--v1b'}`}>{n1(h.difference)} hours</div></div>
          </div>
          <div className="lg-hint lg-mb-4" >
            A difference is reported rather than refused. An operator who worked eight hours and ran the grader for six has six
            plant hours and eight labour hours, and a product that insisted the two match would be wrong about one of them.
            What is worth saying is when the COSTED hours do not add up to the clocked ones, because that is work nobody coded.
          </div>

          {(sheet.entries || []).map((en: any) => (
            <Section key={en.id} title={`${fmtDate(en.workDate)}${en.isAbsent ? ' — absent' : ''}`}>
              <table className="lg-w-full lg-collapse">
                <thead><tr>
                  <th className="lg-th--last">Job</th><th className="lg-th--last">Activity</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Hours</th>
                  <th className="lg-th--last">Plant</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Units</th><th className="lg-th--last">Classification</th>
                  <th className="lg-th--last">Recovered</th><th className="lg-th--last" />
                </tr></thead>
                <tbody>
                  {(en.costs || []).map((c: any) => (
                    <tr key={c.id}>
                      <td className="lg-plant-workspace__td">{c.jobNumber ? `${c.jobNumber} ${c.jobName}` : <span className="lg-empty">no job, so nothing can be charged</span>}</td>
                      <td className="lg-plant-workspace__td">{c.activityCode || ''}</td>
                      <td className="lg-plant-workspace__td-r">{n1(c.hours)}</td>
                      <td className="lg-plant-workspace__td">{c.plantNumber ? `${c.plantNumber} ${c.plantName}` : ''}</td>
                      <td className="lg-plant-workspace__td-r">{c.plantUnits ? `${n1(c.plantUnits)} ${unit(c.basis)}` : ''}</td>
                      <td className="lg-plant-workspace__td">{c.operatorClassification || ''}</td>
                      <td className="lg-plant-workspace__td">{c.recovered ? <StatusChip label="Posted" color="var(--lg-success)" /> : <span className="lg-hint">not yet</span>}</td>
                      <td className="lg-text-right lg-nowrap lg-plant-workspace__td">
                        {canEdit && !c.recovered && <>
                          <button className="lg-btn--sm" onClick={() => setLine({ ...c, timesheetEntryId: en.id })}>Edit</button>{' '}
                          <button className="lg-btn--sm" onClick={() => del(c)}>Remove</button>
                        </>}
                      </td>
                    </tr>
                  ))}
                  {!(en.costs || []).length && <tr><td colSpan={8} className="lg-empty">Nothing coded on this day.</td></tr>}
                </tbody>
              </table>
              {canEdit && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setLine({ timesheetEntryId: en.id })}>Code this day to a job</button></div>}
            </Section>
          ))}
          {!(sheet.entries || []).length && <div className="lg-empty">No days on this timesheet.</div>}

          <Section title="The recovery">
            <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
              <button className="lg-btn--ghost" onClick={preview}>Work out what would post</button>
              {canRecover && <button className="lg-btn" disabled={busy} onClick={post}>Post the recoveries</button>}
            </div>
            {pre && (
              <>
                <div className="lg-hint lg-mb-2" >
                  Labour rate {pre.labourRate == null ? 'cannot be worked out: no award rate is on file for this grade and step' : `${fmtMoney(pre.labourRate)} an hour, which is the award rate plus ${pre.onCostPercent}% on-costs`}.
                </div>
                <table className="lg-w-full lg-collapse">
                  <thead><tr><th className="lg-th--last">What</th><th className="lg-th--last">Job</th><th className="lg-th--last">Date</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Units or hours</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Rate</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Amount</th></tr></thead>
                  <tbody>
                    {(pre.plantRecoveries || []).map((r: any, i: number) => (
                      <tr key={`p${i}`}>
                        <td className="lg-plant-workspace__td">{r.plantNumber}</td><td className="lg-plant-workspace__td">{r.jobNumber}</td><td className="lg-plant-workspace__td">{fmtDate(r.usageDate)}</td>
                        <td className="lg-plant-workspace__td-r">{n1(r.units)} {unit(r.basis)}</td><td className="lg-plant-workspace__td-r">{fmtMoney(r.ratePerUnit)}</td><td className="lg-plant-workspace__td-r">{fmtMoney(r.amount)}</td>
                      </tr>
                    ))}
                    {(pre.labourCosts || []).map((r: any, i: number) => (
                      <tr key={`l${i}`}>
                        <td className="lg-plant-workspace__td">Labour</td><td className="lg-plant-workspace__td">{r.jobNumber}</td><td className="lg-plant-workspace__td">{fmtDate(r.workDate)}</td>
                        <td className="lg-plant-workspace__td-r">{n1(r.hours)} hours</td><td className="lg-plant-workspace__td-r">{fmtMoney(r.rate)}</td><td className="lg-plant-workspace__td-r">{fmtMoney(r.amount)}</td>
                      </tr>
                    ))}
                    {!(pre.plantRecoveries || []).length && !(pre.labourCosts || []).length && <tr><td colSpan={6} className="lg-empty">Nothing on this timesheet can be costed yet.</td></tr>}
                  </tbody>
                </table>
                <div className="lg-flex lg-gap-6 lg-mt-3 lg-fs-md">
                  <span>Plant: <b>{fmtMoney(pre.totals.plant)}</b></span>
                  <span>Labour: <b>{fmtMoney(pre.totals.labour)}</b></span>
                </div>
                {!!(pre.skipped || []).length && (
                  <div className="lg-err lg-mt-3 lg-plant-workspace__dashboard-band" role="alert">
                    <strong>These will not be posted, and nothing is guessed in their place.</strong>
                    <ul className="lg-plant-workspace__margin-sp-2-0-0-sp-5">
                      {pre.skipped.map((s: any, i: number) => <li key={i}>{s.what}: {s.why}.</li>)}
                    </ul>
                  </div>
                )}
              </>
            )}
          </Section>
        </div>
      </div>
      {line && <CostLineEditor line={line} onClose={() => setLine(null)} onSaved={() => { setLine(null); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function CostLineEditor({ line, onClose, onSaved }: { line: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...line });
  const [jobs, setJobs] = useState<any[]>([]);
  const [plant, setPlant] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobList({ status: 'open' }).then(setJobs).catch(() => setJobs([]));
    api.plantList({ status: 'active' }).then(setPlant).catch(() => setPlant([]));
    api.jobCodes('activity').then(setCodes).catch(() => setCodes([]));
  }, []);
  const machine = plant.find((p) => p.id === f.plantId);
  async function save() { try { await api.plantSaveTimesheetCost(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={line.id ? 'This costing line' : 'Code the day to a job'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('jobId')}>Job<RequiredMark /></label>
      <select {...form.require('jobId', 'Job', f.jobId)} className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
        <option value="">Choose a job</option>
        {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
      </select>
      <label className="lg-label">Activity</label>
      <select className="lg-input" value={f.activityCodeId || ''} onChange={(e) => setF({ ...f, activityCodeId: e.target.value })}>
        <option value="">None</option>
        {codes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Hours of labour</label>
          <input type="number" step="0.25" className="lg-input" value={f.hours ?? ''} onChange={(e) => setF({ ...f, hours: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label">Plant used</label>
          <select className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value, operatorClassification: plant.find((p) => p.id === e.target.value)?.operatorClassification || f.operatorClassification })}>
            <option value="">None</option>
            {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">{machine ? (machine.chargingBasis === 'kilometres' ? 'Kilometres' : 'Machine hours') : 'Plant units'}</label>
          <input type="number" step="0.1" className="lg-input" value={f.plantUnits ?? ''} onChange={(e) => setF({ ...f, plantUnits: e.target.value })} />
        </div>
      </div>
      <div className="lg-hint">One of the two is enough. A line that books neither hours nor plant use charges nothing, and is refused.</div>
      <label className="lg-label">Classification the operator held</label>
      <input className="lg-input" value={f.operatorClassification || ''} onChange={(e) => setF({ ...f, operatorClassification: e.target.value })} />
      <div className="lg-hint">Taken from the machine when one is chosen, and kept on this line, so a higher-duties calculation stays explainable after the plant record is edited.</div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

/* ---- Hand-entered charge-outs -------------------------------------------- */
function ChargeOuts({ canEdit, canRecover }: { canEdit: boolean; canRecover: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [state, setState] = useState('recorded');
  const [err, setErr] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.plantUsage({ state: state || undefined }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [state]);
  const unposted = rows.filter((r) => r.state === 'recorded');
  const post = async () => {
    const r = await confirm.ask({
      title: `Post ${unposted.length} charge-out${unposted.length === 1 ? '' : 's'}?`,
      consequence: `One journal is written for the batch: each job debited with what the machine cost it, and the plant recovery account credited. Anything that cannot be posted is left alone and named: a decommissioned machine, a job with no expense account, a rate with no income account behind it.`,
      confirmLabel: 'Post the batch',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.plantPostUsage({ ids: unposted.map((x) => x.id) });
      setFlash(`${res.posted} posted for ${fmtMoney(res.amount)} in batch ${res.batch}, journal ${res.journalNumber}.${(res.skipped || []).length ? ` ${res.skipped.length} left: ${res.skipped.map((s: any) => `${s.what} (${s.why})`).join('; ')}.` : ''}`);
      load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const cancel = async (row: any) => {
    const r = await confirm.ask({
      title: `Cancel the charge-out of ${row.plantNumber} on ${fmtDate(row.usageDate)}?`,
      consequence: row.state === 'posted'
        ? 'The journal is REVERSED rather than deleted, which brings the job\'s cost back down the way the ledger takes anything back. The reversal carries the job on its lines.'
        : 'The charge-out is marked cancelled with the reason on it. Nothing has been posted, so there is nothing to reverse.',
      confirmLabel: 'Cancel it', danger: true,
      reason: { label: 'Why', required: true },
    });
    if (r === null) return;
    try {
      const res = await api.plantCancelUsage(row.id, { reason: r });
      setFlash(res.reversalJournal ? `Cancelled, reversed by journal ${res.reversalJournal}.` : 'Cancelled.');
      load();
    } catch (e: any) { setErr(e.message); }
  };
  const cols: GridCol[] = [
    { key: 'usageDate', label: 'Date', render: (r) => fmtDate(r.usageDate) },
    { key: 'plantNumber', label: 'Plant', render: (r) => `${r.plantNumber} ${r.plantName}` },
    { key: 'jobNumber', label: 'Job', render: (r) => (r.jobNumber ? `${r.jobNumber} ${r.jobName}` : <span className="lg-empty">no job</span>) },
    { key: 'units', label: 'Units', align: 'right', render: (r) => `${n1(r.units)} ${unit(r.basis)}` },
    { key: 'ratePerUnit', label: 'Rate', align: 'right', render: (r) => fmtMoney(r.ratePerUnit) },
    { key: 'standingAmount', label: 'Standing', align: 'right', render: (r) => fmtMoney(r.standingAmount) },
    { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount) },
    { key: 'operator', label: 'Operator' },
    { key: 'batch', label: 'Batch' },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'state', label: 'State', render: (r) => chip(USAGE_STATE, r.state) },
  ];
  return (
    <Panel title="Charge-outs" blurb="What the council's machines have been charged to its own jobs. Most of this arrives from a timesheet; this screen is for a machine that ran without one behind it, and for posting and cancelling. Nothing is charged at a guessed rate: a machine with no rate effective on the day is refused outright here rather than posted at something plausible.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div>
          <label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Everything</option><option value="recorded">Not posted</option>
            <option value="posted">Posted</option><option value="cancelled">Cancelled</option>
          </select>
        </div>
        {canRecover && !!unposted.length && <button className="lg-btn" disabled={busy} onClick={post}>Post {unposted.length} charge-out{unposted.length === 1 ? '' : 's'}</button>}
      </div>
      <DataGrid gridId="plant-chargeouts" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setAdd(true) : undefined}
        createLabel="Record a charge-out"
        actions={canRecover ? [{ label: 'Cancel', danger: true, onClick: cancel, hide: (r) => r.state === 'cancelled' }] : []}
        empty={emptyState('No charge-outs.', 'A charge-out arrives from a timesheet with plant on it, or is entered here for a machine that ran without one. It is what moves the cost of running the machine onto the job it worked on.')} />
      {add && <UsageEditor onClose={() => setAdd(false)} onSaved={() => { setAdd(false); setFlash('Recorded, and waiting to be posted.'); load(); }} />}
      {confirm.node}
    </Panel>
  );
}

function UsageEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ usageDate: new Date().toISOString().slice(0, 10) });
  const [jobs, setJobs] = useState<any[]>([]);
  const [plant, setPlant] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobList({ status: 'open' }).then(setJobs).catch(() => setJobs([]));
    api.plantList({ status: 'active' }).then(setPlant).catch(() => setPlant([]));
  }, []);
  const machine = plant.find((p) => p.id === f.plantId);
  async function save() { try { await api.plantAddUsage(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="Record a charge-out" onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('plantId')}>Plant<RequiredMark /></label>
      <select {...form.require('plantId', 'Plant', f.plantId)} className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value })}>
        <option value="">Choose a machine</option>
        {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}{p.rate == null ? ' — no rate set' : ''}</option>)}
      </select>
      {machine && machine.rate == null && (
        <div className="lg-err lg-plant-workspace__dashboard-band" role="alert">
          {machine.plantNumber} has no charge-out rate effective today, so this will be refused. Set the rate on the machine
          first: nothing is recovered at a guessed rate.
        </div>
      )}
      <label className="lg-label" htmlFor={form.id('jobId')}>Job it is charged to<RequiredMark /></label>
      <select {...form.require('jobId', 'Job it is charged to', f.jobId)} className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
        <option value="">Choose a job</option>
        {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('usageDate')}>Date<RequiredMark /></label>
          <DateInput {...form.require('usageDate', 'Date', f.usageDate)} type="date" className="lg-input" value={f.usageDate || ''} onChange={(e) => setF({ ...f, usageDate: e.target.value })} />
          <div className="lg-hint">The rate that applied on this date is the rate it is charged at.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('units')}>{machine ? (machine.chargingBasis === 'kilometres' ? 'Kilometres' : 'Hours') : 'Hours or kilometres'}<RequiredMark /></label>
          <input {...form.require('units', 'Hours or kilometres', f.units)} type="number" step="0.1" className="lg-input" value={f.units ?? ''} onChange={(e) => setF({ ...f, units: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

/* ---- Fuel ---------------------------------------------------------------- */
function Fuel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.plantFuel({ from: from || undefined, to: to || undefined })
    .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [from, to]);
  const litres = rows.reduce((t, r) => t + Number(r.litres || 0), 0);
  const uncoded = rows.filter((r) => !r.ftcCode).length;
  const cols: GridCol[] = [
    { key: 'issueDate', label: 'Issued', render: (r) => fmtDate(r.issueDate) },
    { key: 'plantNumber', label: 'Plant', render: (r) => `${r.plantNumber} ${r.plantName}` },
    { key: 'litres', label: 'Litres', align: 'right', render: (r) => n1(r.litres) },
    { key: 'fuelType', label: 'Fuel' },
    { key: 'costAmount', label: 'Value', align: 'right', render: (r) => fmtMoney(r.costAmount) },
    { key: 'source', label: 'Source', render: (r) => (FUEL_SOURCES.find(([k]) => k === r.source)?.[1] || r.source) },
    { key: 'docketRef', label: 'Docket' },
    { key: 'meterReading', label: 'Meter', align: 'right', render: (r) => (r.meterReading == null ? '' : n1(r.meterReading)) },
    { key: 'ftcCode', label: 'Eligibility', render: (r) => (r.ftcCode ? `${r.ftcCode}${r.ftcEligible ? '' : ' (no credit)'}` : <span className="lg-empty">not coded</span>) },
  ];
  return (
    <Panel title="Fuel" blurb="Every issue of fuel to a machine, with the eligibility code that applied at the time. The litres are what a fuel tax credit is computed from and what makes litres a kilometre a real figure; the MONEY is in the general ledger where the invoice put it, so nothing is counted twice.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-plant-workspace__color-blue-750">
        <span>Issues shown: <b>{rows.length}</b></span>
        <span>Litres: <b>{n1(litres)}</b></span>
        <span>With no eligibility code: <b>{uncoded}</b></span>
      </div>
      <DataGrid gridId="plant-fuel" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setAdd(true) : undefined}
        createLabel="Record a fuel issue"
        empty={emptyState('No fuel recorded.', 'A fuel issue is a drum, a bowser fill or a card transaction against one machine. Without them there is no fuel tax credit to claim and no litres a kilometre to report.')} />
      {add && <FuelEditor onClose={() => setAdd(false)} onSaved={() => { setAdd(false); setFlash('Recorded.'); load(); }} />}
    </Panel>
  );
}

function FuelEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ issueDate: new Date().toISOString().slice(0, 10), source: 'bowser' });
  const [plant, setPlant] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.plantList({}).then(setPlant).catch(() => setPlant([]));
    api.plantFtcCodes().then(setCodes).catch(() => setCodes([]));
  }, []);
  async function save() { try { await api.plantAddFuel(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="Record a fuel issue" onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('plantId')}>Plant<RequiredMark /></label>
      <select {...form.require('plantId', 'Plant', f.plantId)} className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value })}>
        <option value="">Choose a machine</option>
        {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('issueDate')}>Issued on<RequiredMark /></label>
          <DateInput {...form.require('issueDate', 'Issued on', f.issueDate)} type="date" className="lg-input" value={f.issueDate || ''} onChange={(e) => setF({ ...f, issueDate: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('litres')}>Litres<RequiredMark /></label>
          <input {...form.require('litres', 'Litres', f.litres)} type="number" step="0.1" className="lg-input" value={f.litres ?? ''} onChange={(e) => setF({ ...f, litres: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Fuel</label><input className="lg-input" value={f.fuelType || ''} onChange={(e) => setF({ ...f, fuelType: e.target.value })} placeholder="diesel" /></div>
        <div className="lg-flex-1"><label className="lg-label">Value</label><input type="number" step="0.01" className="lg-input" value={f.costAmount ?? ''} onChange={(e) => setF({ ...f, costAmount: e.target.value })} /></div>
      </div>
      <div className="lg-hint">The value is for reporting litres against money on this screen. The EXPENSE is in the ledger where the supplier's invoice put it, so this does not post anything.</div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1">
          <label className="lg-label">Source</label>
          <select className="lg-input" value={f.source || 'bowser'} onChange={(e) => setF({ ...f, source: e.target.value })}>
            {FUEL_SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Docket</label><input className="lg-input" value={f.docketRef || ''} onChange={(e) => setF({ ...f, docketRef: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Meter when filled</label>
          <input type="number" step="0.1" className="lg-input" value={f.meterReading ?? ''} onChange={(e) => setF({ ...f, meterReading: e.target.value })} />
          <div className="lg-hint">Recorded as a meter reading too, which is the cheapest reading a council ever collects.</div>
        </div>
      </div>
      <label className="lg-label">Eligibility code</label>
      <select className="lg-input" value={f.ftcCodeId || ''} onChange={(e) => setF({ ...f, ftcCodeId: e.target.value })}>
        <option value="">The machine's own code</option>
        {codes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}{c.isEligible ? '' : ' (no credit)'}</option>)}
      </select>
      <div className="lg-hint">Captured on the issue, not looked up later: a machine's code can change and a claim already lodged has to stay explainable.</div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

/* ---- Fuel tax credits ---------------------------------------------------- */
function FuelTaxCredits({ canRecover }: { canRecover: boolean }) {
  const [claims, setClaims] = useState<any[]>([]);
  const [pre, setPre] = useState<any>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.plantFtcClaims().then((r) => { setClaims(r); setErr(null); }).catch((e: any) => { setClaims([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const work = () => {
    setErr(null);
    if (!from || !to) { setErr('A claim needs the period it covers. Set both dates, then work it out.'); return; }
    api.plantFtcPreview(from, to).then(setPre).catch((e: any) => { setPre(null); setErr(e.message); });
  };
  const keep = async () => {
    setBusy(true);
    try { await api.plantSaveFtcClaim({ periodFrom: from, periodTo: to }); setFlash('Saved as a draft claim.'); load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const lodge = async (row: any) => {
    const r = await confirm.ask({
      title: `Mark the claim for ${fmtDate(row.periodFrom)} to ${fmtDate(row.periodTo)} as lodged?`,
      consequence: `This records that ${fmtMoney(row.claimAmount)} went onto a business activity statement, and the claim stops being editable. Its working is kept so the figure can be substantiated if it is ever asked about.`,
      confirmLabel: 'Mark it lodged',
      reason: { label: 'Activity statement reference', required: false },
    });
    if (r === null) return;
    try { await api.plantLodgeFtcClaim(row.id, { basReference: r || null }); setFlash('Lodged.'); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const cols: GridCol[] = [
    { key: 'periodFrom', label: 'Period', render: (r) => `${fmtDate(r.periodFrom)} to ${fmtDate(r.periodTo)}` },
    { key: 'state', label: 'State', render: (r) => chip(FTC_STATE, r.state) },
    { key: 'totalLitres', label: 'Litres', align: 'right', render: (r) => n1(r.totalLitres) },
    { key: 'eligibleLitres', label: 'Eligible litres', align: 'right', render: (r) => n1(r.eligibleLitres) },
    { key: 'claimAmount', label: 'Credit', align: 'right', render: (r) => fmtMoney(r.claimAmount) },
    { key: 'lodgedAt', label: 'Lodged', render: (r) => (r.lodgedAt ? `${fmtDateTime(r.lodgedAt)}${r.lodgedBy ? ` by ${r.lodgedBy}` : ''}` : '') },
    { key: 'basReference', label: 'Statement' },
  ];
  return (
    <Panel title="Fuel tax credits" blurb="Litres by machine by eligibility code, each valued at the rate that applied on the day the fuel was issued. That is why the rate is effective dated: a quarter that straddles a rate change is claimed at both rates, and that is the ordinary case every February and August rather than an exception.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">Period from</label><DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="lg-label">Period to</label><DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <button className="lg-btn--ghost" onClick={work}>Work out the entitlement</button>
        {canRecover && pre && <button className="lg-btn" disabled={busy} onClick={keep}>Save it as a draft claim</button>}
      </div>
      {pre && (
        <div className="lg-mb-5">
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-plant-workspace__color-blue-750">
            <span>Litres issued: <b>{n1(pre.totalLitres)}</b></span>
            <span>Eligible litres valued: <b>{n1(pre.eligibleLitres)}</b></span>
            <span>Credit: <b>{fmtMoney(pre.claimAmount)}</b></span>
          </div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Plant</th><th className="lg-th--last">Code</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Litres</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Cents a litre</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Credit</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Issues</th></tr></thead>
            <tbody>
              {(pre.lines || []).map((l: any, i: number) => (
                <tr key={i}>
                  <td className="lg-plant-workspace__td">{l.plantNumber} {l.plantName}</td>
                  <td className="lg-plant-workspace__td">{l.ftcCode} {l.ftcName}</td>
                  <td className="lg-plant-workspace__td-r">{n1(l.litres)}</td>
                  <td className="lg-plant-workspace__td-r">{Number(l.centsPerLitre).toFixed(3)}</td>
                  <td className="lg-plant-workspace__td-r">{fmtMoney(l.amount)}</td>
                  <td className="lg-plant-workspace__td-r">{l.issues}</td>
                </tr>
              ))}
              {!(pre.lines || []).length && <tr><td colSpan={6} className="lg-empty">Nothing in this period can be valued. Everything that could not be is listed below rather than left out.</td></tr>}
            </tbody>
          </table>
          {!!(pre.unclassified || []).length && (
            <div className="lg-err lg-mt-3 lg-plant-workspace__dashboard-band" role="alert">
              <strong>{n1(pre.unclassifiedLitres)} litres have no eligibility code</strong> and are not in the figure above.
              Set the code on each machine, or on the fuel issue: the claim is only accurate if what it cannot account for is
              named instead of silently excluded.
              <ul className="lg-plant-workspace__margin-sp-2-0-0-sp-5">
                {pre.unclassified.slice(0, 12).map((u: any, i: number) => <li key={i}>{u.plantNumber}, {fmtDate(u.issueDate)}, {n1(u.litres)} litres</li>)}
              </ul>
            </div>
          )}
          {!!(pre.withoutRate || []).length && (
            <div className="lg-err lg-mt-3 lg-plant-workspace__dashboard-band" role="alert">
              <strong>{n1(pre.withoutRateLitres)} eligible litres have no published rate for the day they were issued</strong>{' '}
              and are not in the figure above. The rate is the council's own figure, typed from the ATO's table, and nothing
              here invents one: a rate shipped by a software vendor is a number nobody checked that goes straight onto a
              business activity statement. Enter it under Groups &amp; Eligibility Codes.
              <ul className="lg-plant-workspace__margin-sp-2-0-0-sp-5">
                {pre.withoutRate.slice(0, 12).map((u: any, i: number) => <li key={i}>{u.plantNumber}, {u.ftcCode}, {fmtDate(u.issueDate)}, {n1(u.litres)} litres</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-2-0">Claims</div>
      <DataGrid gridId="plant-ftc-claims" rows={claims} error={err} columns={cols}
        actions={[
          { label: 'Download the working', onClick: (r) => { window.location.href = api.plantFtcClaimCsvUrl(r.id); } },
          ...(canRecover ? [{ label: 'Mark lodged', onClick: lodge, hide: (r: any) => r.state !== 'draft' }] : []),
        ]}
        empty={emptyState('No claims yet.', 'Work out the entitlement for a period above and save it as a draft. The draft keeps its working, which is what substantiates the figure if the claim is ever asked about.')} />
      {confirm.node}
    </Panel>
  );
}

/* ---- Fleet performance --------------------------------------------------- */
function Performance() {
  const [rows, setRows] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [groupId, setGroupId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.plantGroups().then(setGroups).catch(() => setGroups([])); }, []);
  useEffect(() => {
    api.plantPerformance({ from: from || undefined, to: to || undefined, groupId: groupId || undefined })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  }, [from, to, groupId]);
  const tot = rows.reduce((t, r) => ({ cost: t.cost + Number(r.cost || 0), recovery: t.recovery + Number(r.recovery || 0) }), { cost: 0, recovery: 0 });
  return (
    <Panel title="Fleet performance" blurb="What each machine cost against what was recovered for it, per hour and per kilometre, with the litres that went into it. Cost is the general ledger on the machine's own maintenance job; recovery is what has been charged out. A machine recovering well under its cost is either charged out too cheaply or not used enough, and this is the screen where that argument starts.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div><label className="lg-label">Group</label><select className="lg-input" value={groupId} onChange={(e) => setGroupId(e.target.value)}><option value="">Every group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
      </div>
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-plant-workspace__color-blue-750">
        <span>Machines: <b>{rows.length}</b></span>
        <span>Cost: <b>{fmtMoney(tot.cost)}</b></span>
        <span>Recovered: <b>{fmtMoney(tot.recovery)}</b></span>
        <span>Net: <b>{fmtMoney(tot.recovery - tot.cost)}</b></span>
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr>
          <th className="lg-th--last">Plant</th><th className="lg-th--last">Group</th><th className="lg-th--last">Status</th>
          <th className="lg-text-right lg-th--last lg-plant-workspace__th">Cost</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Recovered</th>
          <th className="lg-text-right lg-th--last lg-plant-workspace__th">Net</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Recovery</th>
          <th className="lg-text-right lg-th--last lg-plant-workspace__th">Units</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Cost a unit</th>
          <th className="lg-text-right lg-th--last lg-plant-workspace__th">Litres</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Litres a unit</th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-plant-workspace__td">{r.plantNumber} {r.name}</td>
              <td className="lg-plant-workspace__td">{r.groupName || ''}</td>
              <td className="lg-plant-workspace__td">{chip(STATUS, r.status)}</td>
              <td className="lg-plant-workspace__td-r">{fmtMoney(r.cost)}</td>
              <td className="lg-plant-workspace__td-r">{fmtMoney(r.recovery)}</td>
              <td className={`lg-plant-workspace__td-r ${(Number(r.net) < 0) ? 'lg-plant-workspace__td-i9--v1a' : ''}`}>{fmtMoney(r.net)}</td>
              <td className="lg-plant-workspace__td-r">{r.recoveryRate == null ? <span className="lg-empty">no cost</span> : `${Number(r.recoveryRate).toFixed(0)}%`}</td>
              <td className="lg-plant-workspace__td-r">{n1(r.units)} {unit(r.basis)}</td>
              <td className="lg-plant-workspace__td-r">{r.costPerUnit == null ? '' : fmtMoney(r.costPerUnit)}</td>
              <td className="lg-plant-workspace__td-r">{n1(r.litres)}</td>
              <td className="lg-plant-workspace__td-r">{r.litresPerUnit == null ? '' : n1(r.litresPerUnit)}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={11} className="lg-empty">{err ? 'The comparison could not be read.' : 'No plant in the register, or none that is not disposed of.'}</td></tr>}
        </tbody>
      </table>
    </Panel>
  );
}

/* ---- Disposals ----------------------------------------------------------- */
function Disposals({ canRates }: { canRates: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.plantAssetActions().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const done = async (row: any) => {
    const r = await confirm.ask({
      title: `Has ${row.assetNumber || 'the asset'} been written off in the asset register?`,
      consequence: 'This records the hand-off as complete, with your name on it. It does NOT write the asset off: the asset module posts the gain or loss on disposal and keeps Special Schedule 7 right, and doing it from here would be a second implementation of a journal that already exists.',
      confirmLabel: 'Yes, it is done',
      reason: { label: 'Note', required: false },
    });
    if (r === null) return;
    try { await api.plantMarkAssetActioned(row.id, { note: r || null }); setFlash('Marked done.'); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const cols: GridCol[] = [
    { key: 'disposalDate', label: 'Disposed', render: (r) => fmtDate(r.disposalDate) },
    { key: 'plantNumber', label: 'Plant', render: (r) => `${r.plantNumber} ${r.plantName}` },
    { key: 'method', label: 'How', render: (r) => (DISPOSAL_METHODS.find(([k]) => k === r.method)?.[1] || r.method) },
    { key: 'salePrice', label: 'Price', align: 'right', render: (r) => fmtMoney(r.salePrice) },
    { key: 'assetNumber', label: 'Asset' },
    { key: 'assetStatus', label: 'Asset status', render: (r) => <span className="lg-capitalize">{r.assetStatus || ''}</span> },
    { key: 'writtenDownValue', label: 'Written-down value', align: 'right', render: (r) => fmtMoney(r.writtenDownValue) },
  ];
  return (
    <Panel title="Disposals waiting on the asset register" blurb="A machine the council has sold, and the fixed asset behind it that still has to be written off. The hand-off is a state on the disposal rather than an assumption that somebody did it, and on hired plant or a machine with no asset it starts as not applicable, which is a different thing from nobody having got to it.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="plant-asset-actions" rows={rows} error={err} columns={cols}
        actions={canRates ? [{ label: 'Mark the asset register done', onClick: done }] : []}
        empty={emptyState('Nothing waiting.', 'Every disposal with a fixed asset behind it has been handed off to the asset register, or the machines disposed of had no asset to write off. A disposal is recorded on the plant record itself.')} />
      {confirm.node}
    </Panel>
  );
}

/* ---- Groups and eligibility codes ---------------------------------------- */
function Config({ canRates }: { canRates: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [group, setGroup] = useState<any | null>(null);
  const [code, setCode] = useState<any | null>(null);
  const [rate, setRate] = useState<any | null>(null);
  const load = () => {
    api.plantGroups().then((r) => { setGroups(r); setErr(null); }).catch((e: any) => { setGroups([]); setErr(e.message); });
    api.plantFtcCodes().then(setCodes).catch(() => setCodes([]));
  };
  useEffect(() => { load(); }, []);
  const groupCols: GridCol[] = [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'defaultBasis', label: 'Charged by', render: (r) => (r.defaultBasis === 'kilometres' ? 'Kilometre' : 'Hour') },
    { key: 'elementCode', label: 'Cost element' },
    { key: 'recoveryAccountCode', label: 'Recovery credits', render: (r) => (r.recoveryAccountCode || <span className="lg-empty">none, so a charge-out on a machine with no account on its rate is refused</span>) },
    { key: 'expenseAccountCode', label: 'Costs collect in' },
    { key: 'plant', label: 'Machines', align: 'right' },
    { key: 'isActive', label: 'Active', render: (r) => (r.isActive ? 'Yes' : 'No') },
  ];
  const codeCols: GridCol[] = [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'isEligible', label: 'Credit claimable', render: (r) => (r.isEligible ? 'Yes' : 'No') },
    { key: 'rates', label: 'Rate now', align: 'right', render: (r) => {
      const open = (r.rates || []).find((x: any) => !x.effectiveTo);
      return open ? `${Number(open.centsPerLitre).toFixed(3)}c` : <span className="lg-empty">no rate, so these litres cannot be valued</span>;
    } },
    { key: 'plant', label: 'Machines', align: 'right' },
    { key: 'isActive', label: 'Active', render: (r) => (r.isActive ? 'Yes' : 'No') },
  ];
  return (
    <Panel title="Groups and eligibility codes" blurb="A plant group carries the charging basis and the accounts a machine inherits. A fuel tax credit code is an ATO eligibility category, and its RATE is effective dated because the ATO changes it twice a year and a claim already lodged has to stay computed at its own rate.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-1-0-sp-2">Plant groups</div>
      <DataGrid gridId="plant-groups" rows={groups} error={err} columns={groupCols}
        onRowClick={canRates ? (r) => setGroup(r) : undefined}
        onCreate={canRates ? () => setGroup({ defaultBasis: 'hours', isActive: true, sortOrder: 100 }) : undefined}
        createLabel="New group"
        actions={canRates ? [{ label: 'Edit', onClick: (r) => setGroup(r) }] : []}
        empty={emptyState('No plant groups.', 'A group is how a council divides its fleet: heavy plant, trucks, light vehicles, small plant, attachments. It carries the charging basis and the accounts a machine inherits.')} />
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-sp-5-0-sp-2">Fuel tax credit eligibility codes</div>
      <DataGrid gridId="plant-ftc-codes" rows={codes} error={err} columns={codeCols}
        onRowClick={canRates ? (r) => setCode(r) : undefined}
        onCreate={canRates ? () => setCode({ isEligible: true, isActive: true }) : undefined}
        createLabel="New eligibility code"
        actions={canRates ? [
          { label: 'Edit', onClick: (r) => setCode(r) },
          { label: 'New rate', onClick: (r) => setRate({ ftcCodeId: r.id, code: r.code, effectiveFrom: new Date().toISOString().slice(0, 10) }) },
        ] : []}
        empty={emptyState('No eligibility codes.', 'A code is an ATO category: a heavy vehicle on a public road, plant off road, auxiliary equipment on a heavy vehicle. A use that earns no credit still gets a code, so the decision is recorded against the machine rather than left blank.')} />
      {!!codes.length && (
        <div className="lg-mt-5">
          <div className="lg-fw-700 lg-text-brand lg-fs-base lg-plant-workspace__margin-0-0-sp-2">Rate history</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-text-right lg-th--last lg-plant-workspace__th">Cents a litre</th><th className="lg-th--last">Note</th></tr></thead>
            <tbody>
              {codes.flatMap((c) => (c.rates || []).map((r: any) => (
                <tr key={r.id}>
                  <td className="lg-plant-workspace__td">{c.code}</td>
                  <td className="lg-plant-workspace__td">{fmtDate(r.effectiveFrom)}</td>
                  <td className="lg-plant-workspace__td">{r.effectiveTo ? fmtDate(r.effectiveTo) : <b>current</b>}</td>
                  <td className="lg-plant-workspace__td-r">{Number(r.centsPerLitre).toFixed(3)}</td>
                  <td className="lg-plant-workspace__td">{r.note || ''}</td>
                </tr>
              )))}
              {!codes.some((c) => (c.rates || []).length) && (
                <tr><td colSpan={5} className="lg-empty">
                  No rate has been entered for any code, so no fuel tax credit can be computed. Nothing is seeded here on
                  purpose: a tax rate shipped by a software vendor is a figure nobody checked that goes straight onto a
                  business activity statement, and it is wrong every February and every August. Take them from the ATO's
                  published table.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {group && <GroupEditor group={group} onClose={() => setGroup(null)} onSaved={() => { setGroup(null); load(); }} />}
      {code && <FtcCodeEditor code={code} onClose={() => setCode(null)} onSaved={() => { setCode(null); load(); }} />}
      {rate && <FtcRateEditor rate={rate} onClose={() => setRate(null)} onSaved={() => { setRate(null); load(); }} />}
    </Panel>
  );
}

function GroupEditor({ group, onClose, onSaved }: { group: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...group });
  const [accounts, setAccounts] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobAccounts().then(setAccounts).catch(() => setAccounts([]));
    api.jobCodes('element').then(setCodes).catch(() => setCodes([]));
  }, []);
  async function save() { try { await api.plantSaveGroup(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={group.id ? `${group.code} ${group.name}` : 'New plant group'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-plant-workspace__min-height-50px" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Charged by the</label>
          <select className="lg-input" value={f.defaultBasis || 'hours'} onChange={(e) => setF({ ...f, defaultBasis: e.target.value })}>
            <option value="hours">Hour</option><option value="kilometres">Kilometre</option>
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Cost element</label>
          <select className="lg-input" value={f.defaultElementCodeId || ''} onChange={(e) => setF({ ...f, defaultElementCodeId: e.target.value })}>
            <option value="">None</option>
            {codes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
          </select>
        </div>
      </div>
      <label className="lg-label">Account a charge-out credits</label>
      <select className="lg-input" value={f.recoveryAccountId || ''} onChange={(e) => setF({ ...f, recoveryAccountId: e.target.value })}>
        <option value="">None</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
      </select>
      <div className="lg-hint">
        In a recovery model this is the same account the machine's own running costs are debited to, which is exactly why it
        nets to nothing over a year: the fuel and the repairs go in, the jobs that used the machine take them out, and what is
        left at 30 June is the plant the council ran and did not charge to anything.
      </div>
      <label className="lg-label">Account the machine's own costs collect in</label>
      <select className="lg-input" value={f.expenseAccountId || ''} onChange={(e) => setF({ ...f, expenseAccountId: e.target.value })}>
        <option value="">None</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3 lg-items-end lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">Order</label><input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
        </label>
      </div>
    </Modal>
  );
}

function FtcCodeEditor({ code, onClose, onSaved }: { code: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...code });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.plantSaveFtcCode(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={code.id ? `${code.code} ${code.name}` : 'New eligibility code'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="In the words the ATO uses for it" />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-plant-workspace__min-height-60px" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-4 lg-mt-3 lg-wrap">
        <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
          <input type="checkbox" checked={f.isEligible !== false} onChange={(e) => setF({ ...f, isEligible: e.target.checked })} /> A credit is claimable on this use
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
          <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
        </label>
      </div>
      <div className="lg-hint">A use that earns no credit still needs a code, so "this machine earns nothing" is a decision recorded against the machine rather than a blank that looks like nobody got to it.</div>
    </Modal>
  );
}

function FtcRateEditor({ rate, onClose, onSaved }: { rate: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...rate });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.plantSaveFtcRate(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`A new rate for ${rate.code}`} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        Taken from the ATO's published table, which changes every February and every August. A new rate CLOSES the current one
        the day before it starts, so a claim for last quarter stays computed at last quarter's rate rather than being silently
        restated.
      </div>
      <label className="lg-label" htmlFor={form.id('effectiveFrom')}>Takes effect from<RequiredMark /></label>
      <DateInput {...form.require('effectiveFrom', 'Takes effect from', f.effectiveFrom)} type="date" className="lg-input"
        value={(f.effectiveFrom || '').slice(0, 10)} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('centsPerLitre')}>Cents a litre<RequiredMark /></label>
      <input {...form.require('centsPerLitre', 'Cents a litre', f.centsPerLitre)} type="number" step="0.001" className="lg-input"
        value={f.centsPerLitre ?? ''} onChange={(e) => setF({ ...f, centsPerLitre: e.target.value })} />
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="The ATO table this came from" />
    </Modal>
  );
}

/* ---- Settings ------------------------------------------------------------ */
function Settings({ canRates }: { canRates: boolean }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({});
  const [checklist, setChecklist] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => {
    api.plantSettings().then((s) => { setF(s); setChecklist((s.decommissionChecklist || []).join('\n')); })
      .catch((e: any) => setErr(e.message));
  }, []);
  async function save() {
    try {
      const saved = await api.plantSaveSettings({
        ...f,
        decommissionChecklist: checklist.split('\n').map((x) => x.trim()).filter(Boolean),
      });
      setF(saved); setChecklist((saved.decommissionChecklist || []).join('\n')); setFlash('Saved.');
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Panel title="Plant and fleet settings" blurb="Where the commissioning notice goes, how far ahead the service list looks, and the checklist a decommissioning starts with.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-flex lg-col lg-gap-3 lg-plant-workspace__max-width-680px">
        <div>
          <label className="lg-label">Commissioning notice goes to</label>
          <input className="lg-input" value={f.commissioningNotifyEmail || ''} onChange={(e) => setF({ ...f, commissioningNotifyEmail: e.target.value })}
            placeholder="stores@council.nsw.gov.au" />
          <Explainer summary="What this notice is for, and why an empty address is the default">
            A newly commissioned machine still needs a fuel card, a toll tag, insurance and roadside assistance, and a council's
            stores and procurement team has no inbox in this product. An EMPTY address means the notice is not sent, which is
            the honest default: a product that invented an address would send a council's mail to nobody and report that it had
            told them.
          </Explainer>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Look ahead for services, in days</label>
            <input type="number" className="lg-input" value={f.serviceDueLeadDays ?? ''} onChange={(e) => setF({ ...f, serviceDueLeadDays: e.target.value })} />
            <div className="lg-hint">Each regime can carry its own lead time, which wins over this.</div>
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Litres an hour worth a second look</label>
            <input type="number" step="0.1" className="lg-input" value={f.fuelWatchLitresPerHour ?? ''} onChange={(e) => setF({ ...f, fuelWatchLitresPerHour: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="lg-label">Decommissioning checklist</label>
          <textarea className="lg-input lg-plant-workspace__settings-input" value={checklist} onChange={(e) => setChecklist(e.target.value)} />
          <div className="lg-hint">
            One task a line, in the order they should be done. A machine's checklist is created from this ONCE, when it is
            taken off the road, so changing this does not rewrite a checklist somebody is already working through.
          </div>
        </div>
        {f.updatedAt && <div className="lg-hint">Last changed {fmtDateTime(f.updatedAt)}.</div>}
        {canRates && <div>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
      </div>
    </Panel>
  );
}

/* WP10.20: the transactions behind a machine's cost, recovery and fuel figures. */
function PlantTransactions({ plantId }: { plantId: string }) {
  const [kind, setKind] = useState(''); const [tx, setTx] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const show = async (k: string) => { setKind(k); setErr(null); try { setTx(await api.plantTransactions(plantId, { kind: k })); } catch (e: any) { setErr(e.message); } };
  return (
    <div className="lg-mb-4">
      <div className="lg-flex lg-gap-2">
        {[['cost', 'Cost transactions'], ['recovery', 'Recovery transactions'], ['fuel', 'Fuel issues']].map(([k, l]) => <button key={k} type="button" className={kind === k ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => (kind === k ? (setKind(''), setTx(null)) : show(k))}>{l}</button>)}
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {tx && kind === 'cost' && <table className="lg-table lg-mt-2" ><thead><tr>{['Date', 'Journal', 'From', 'Description', 'Account', 'Job', 'Amount'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{tx.cost.map((r: any) => <tr key={r.id}><td className="lg-td">{fmtDate(r.date)}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{r.source}</td><td className="lg-td">{r.description || ''}</td><td className="lg-td">{r.account}</td><td className="lg-td">{r.job}</td><td className="lg-td">{fmtMoney(r.amount)}</td></tr>)}
          <tr><td className="lg-td" colSpan={6}><b>Total</b></td><td className="lg-td"><b>{fmtMoney(tx.costTotal)}</b></td></tr></tbody></table>}
      {tx && kind === 'recovery' && <table className="lg-table lg-mt-2" ><thead><tr>{['Date', 'Job', 'Units', 'Rate', 'Amount', 'Operator', 'Journal'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{tx.recovery.map((r: any) => <tr key={r.id}><td className="lg-td">{fmtDate(r.date)}</td><td className="lg-td">{r.job}</td><td className="lg-td">{r.units} {r.basis}</td><td className="lg-td">{fmtMoney(r.rate)}</td><td className="lg-td">{fmtMoney(r.amount)}</td><td className="lg-td">{r.employee || ''}</td><td className="lg-td">{r.reference || ''}</td></tr>)}
          <tr><td className="lg-td" colSpan={4}><b>Total</b></td><td className="lg-td"><b>{fmtMoney(tx.recoveryTotal)}</b></td><td className="lg-td" colSpan={2}></td></tr></tbody></table>}
      {tx && kind === 'fuel' && <table className="lg-table lg-mt-2" ><thead><tr>{['Date', 'Litres'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{tx.fuel.map((r: any) => <tr key={r.id}><td className="lg-td">{fmtDate(r.date)}</td><td className="lg-td">{r.litres}</td></tr>)}<tr><td className="lg-td"><b>Total</b></td><td className="lg-td"><b>{tx.litresTotal}</b></td></tr></tbody></table>}
    </div>
  );
}
